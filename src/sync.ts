import type { PluginContext, StorageCollection } from "emdash";
import { collection, isOthers, newestFirst, othersMessage, opens, pick, type Slide } from "./feed.ts";

const INSTAGRAM = "https://graph.instagram.com";
const FACEBOOK = "https://graph.facebook.com/v21.0";
/** Only the owner of the Facebook app can renew its tokens, so wpzoom.com does it, as for the WordPress plugin. */
const FACEBOOK_RENEW = "https://www.wpzoom.com/graph-auth/";
const FIELDS = "id,media_type,media_url,thumbnail_url,permalink,caption,timestamp,children{media_type,media_url,thumbnail_url}";
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Both kinds of token last 60 days. */
const RENEW_AFTER = 7 * DAY;
/** A run stops starting on posts well before its lock ends, so two runs never overlap. */
const RUN_FOR = 5 * 60_000;
const LOCK_FOR = 10 * 60_000;
const REQUEST_FOR = 30_000;
/** When someone is waiting: the Instagram page asks again until everything is copied. */
export const SHORT_RUN = 40_000;
/** All photos and videos of one post together. */
const FILES_FOR = 150_000;
const FILE_MAX = 80 * 1024 * 1024;
/** EmDash refuses an answer over 8 MB to a plugin, so bigger files come in parts. */
const PART = 7 * 1024 * 1024;
/** The last of these tries saves whatever it can get. The Instagram page runs several rounds in a few
 *  minutes, so a try counts once an hour: trouble that passes must not cost a post its video. */
const TRIES = 5;
const TRY_EVERY = 50 * 60_000;

export interface Config {
	keep: number;
}

/** What the plugin remembers about each post it has put on the site. */
interface Post {
	entry: string;
	media?: string;
	timestamp: number;
	/** Was on the site before the plugin, so the plugin never removes it. */
	adopted?: boolean;
	/** The caption, album photos and videos are saved, or there is nothing more to get. */
	complete?: boolean;
	tries?: number;
	/** When the last try was counted. */
	tried?: number;
	/** The files saved for the pop-up. */
	files?: string[];
}

export interface Account {
	id: string;
	username: string;
	name?: string;
	/** Address of the profile picture. It expires, so it is for choosing an account only. */
	picture?: string;
}

/** Facebook's tokens all start with these letters, and Instagram's never do. */
const isFacebook = (token: string) => token.startsWith("EAA");

interface State {
	lastSync?: number;
	lastTry?: number;
	renewed?: number;
	/** "reconnect": the token is no longer accepted. "retry": a passing failure. */
	problem?: "reconnect" | "retry";
	message?: string;
}

type Content = NonNullable<PluginContext["content"]>;
type Files = NonNullable<PluginContext["media"]>;

export interface Ctx extends Pick<PluginContext, "kv" | "settings" | "log" | "cron"> {
	content: Required<Pick<Content, "get" | "list" | "create" | "update" | "delete" | "getVersioned" | "publish" | "unpublish">>;
	media: Required<Pick<Files, "get" | "upload" | "delete">>;
	http: NonNullable<PluginContext["http"]>;
	schema: Pick<NonNullable<PluginContext["schema"]>, "listCollections" | "getCollection">;
	storage: { posts: StorageCollection<Post> };
}

interface Media {
	id: string;
	media_type?: string;
	media_url?: string;
	thumbnail_url?: string;
	permalink?: string;
	caption?: string;
	timestamp?: string;
	children?: { data?: Media[] };
}

class InstagramError extends Error {
	reconnect: boolean;
	constructor(message: string, reconnect = false) {
		super(message);
		this.reconnect = reconnect;
	}
}

/** Error messages never carry the address, because the token is part of it. */
async function api<T>(ctx: Ctx, address: string, token: string, params: Record<string, string>): Promise<T> {
	const facebook = isFacebook(token);
	const who = facebook ? "Facebook" : "Instagram";
	const query = new URLSearchParams({ ...params, access_token: token }).toString();
	const signal = AbortSignal.timeout(REQUEST_FOR);
	let res: Response;
	try {
		// wpzoom.com takes the token in the body, which keeps it out of addresses and logs.
		res = await (address === FACEBOOK_RENEW
			? ctx.http.fetch(address, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: query, signal })
			: ctx.http.fetch(`${address}?${query}`, { signal }));
	} catch {
		throw new InstagramError(`${who} could not be reached.`);
	}
	const body = (await res.json().catch(() => null)) as (T & { error?: { code?: number; error_subcode?: number } }) | null;
	if (res.ok && body && !body.error) return body;
	const { code = 0, error_subcode } = body?.error ?? {};
	// 190: the token expired or was withdrawn. The others are Facebook's for a login that ended,
	// a permission that was taken away, and an account no longer linked to the Page.
	const refused = code === 190 || (facebook && (code === 102 || code === 10 || (code >= 200 && code < 300) || (code === 100 && error_subcode === 33)));
	if (refused) throw new InstagramError(`${who} no longer accepts the connection. Connect the account again.`, true);
	throw new InstagramError(`${who} answered with an error (${code || res.status}).`);
}

/** The Instagram accounts a token gives access to: its own, or those linked to the person's Facebook Pages. */
async function accountsOf(ctx: Ctx, token: string): Promise<Account[]> {
	if (!isFacebook(token)) {
		const me = await api<{ user_id?: string; id?: string; username?: string }>(ctx, `${INSTAGRAM}/me`, token, { fields: "user_id,username" });
		const id = String(me.user_id ?? me.id ?? "");
		return id && me.username ? [{ id, username: me.username }] : [];
	}
	type Pages = { data?: Array<{ instagram_business_account?: Account & { profile_picture_url?: string } }>; paging?: { next?: string; cursors?: { after?: string } } };
	const found = new Map<string, Account>();
	let after: string | undefined;
	do {
		const page: Pages = await api<Pages>(ctx, `${FACEBOOK}/me/accounts`, token, { fields: "instagram_business_account{id,username,name,profile_picture_url}", limit: "100", ...(after && { after }) });
		for (const { instagram_business_account: a } of page.data ?? []) if (a?.id && a.username) found.set(a.id, { id: a.id, username: a.username, name: a.name, picture: a.profile_picture_url });
		const next = page.paging?.next ? page.paging.cursors?.after : undefined;
		after = next === after ? undefined : next;
	} while (after);
	return [...found.values()];
}

/** The part of a post's address that names it, whichever form the address has. */
export const shortcode = (link: unknown) => (typeof link === "string" ? link.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)/)?.[1] : undefined);

const CODE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
/** The second Instagram counts from in its post numbers. */
const EPOCH = 1_314_220_021;
/** Newer posts get a higher number. Read from the shortcode, as the importer does for the
 *  photos it copies; codes of another length (before 2016) go by the post's date instead. */
export const position = (code: string, timestamp: number) =>
	code.length === 11
		? Number(([...code].reduce((n, ch) => n * 64n + BigInt(CODE.indexOf(ch)), 0n) >> 23n) / 1000n)
		: Math.floor(timestamp / 1000) - EPOCH;

/** A video has a cover, a carousel shows its first photo. */
export const picture = (m: Media): string | undefined => {
	if (m.media_type === "VIDEO") return m.thumbnail_url;
	return m.media_url && m.media_type !== "CAROUSEL_ALBUM" ? m.media_url : (m.children?.data?.map(picture).find(Boolean) ?? m.thumbnail_url ?? m.media_url);
};

const titleOf = (caption?: string) => [...(caption ?? "").replace(/\s+/g, " ").trim()].slice(0, 90).join("").trim() || "Instagram";

const getState = async (ctx: Ctx) => (await ctx.kv.get<State>("state")) ?? {};

async function records(ctx: Ctx) {
	const all: Array<{ id: string; data: Post }> = [];
	let cursor: string | undefined;
	do {
		const page = await ctx.storage.posts.query({ limit: 100, cursor });
		all.push(...page.items);
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
	return all;
}

async function* entriesOf(ctx: Ctx, slug: string) {
	let cursor: string | undefined;
	do {
		const page = await ctx.content.list(slug, { limit: 100, cursor });
		yield* page.items;
		cursor = page.hasMore ? page.cursor : undefined;
	} while (cursor);
}

/** Entries that already show an Instagram post, by its shortcode. */
async function existing(ctx: Ctx) {
	const found = new Map<string, string>();
	for await (const item of entriesOf(ctx, collection())) {
		const code = shortcode(item.data.link);
		if (code) found.set(code, item.id);
	}
	return found;
}

/** The owner can pick these photos for any page, and EmDash deletes a file without checking. */
async function usedElsewhere(ctx: Ctx, media: string) {
	for (const { slug } of await ctx.schema.listCollections())
		for await (const item of entriesOf(ctx, slug)) if (JSON.stringify(item.data).includes(media)) return true;
	return false;
}

async function remove(ctx: Ctx, id: string, post: Post) {
	if (!post.adopted) {
		// Someone may have deleted the whole list.
		if (await ctx.schema.getCollection(collection())) await ctx.content.delete(collection(), post.entry);
		for (const file of [post.media, ...(post.files ?? [])]) if (file && !(await usedElsewhere(ctx, file))) await ctx.media.delete(file);
	}
	await ctx.storage.posts.delete(id);
}

/** Copies a file to the site. Null when it is something else than asked for, or too big. */
async function copy(ctx: Ctx, src: string, name: string, kinds: RegExp, signal: AbortSignal) {
	const parts: ArrayBuffer[] = [];
	let type = "";
	let size = 0;
	let total = Infinity;
	while (size < total) {
		const res = await ctx.http.fetch(src, { headers: { Range: `bytes=${size}-${size + PART - 1}` }, signal });
		if (!res.ok) {
			await res.body?.cancel();
			throw new Error(`the file's server answered ${res.status}`);
		}
		type ||= res.headers.get("content-type")?.split(";")[0] ?? "";
		// "bytes 0-99/1234". A server that does not do parts answers 200 with the whole file.
		const range = res.headers.get("content-range")?.match(/^bytes (\d+)-\d+\/(\d+)$/);
		if (res.status === 206 ? Number(range?.[1] ?? -1) !== size : size > 0) {
			await res.body?.cancel();
			throw new Error("the file's server sent another part than asked for");
		}
		if (!kinds.test(type) || Number(range?.[2] ?? 0) > FILE_MAX) {
			await res.body?.cancel();
			return null;
		}
		const part = await res.arrayBuffer();
		if (!part.byteLength) throw new Error("the file's server sent an empty part");
		parts.push(part);
		size += part.byteLength;
		total = range ? Number(range[2]) : size;
	}
	const filename = `${name}.${type.split("/")[1].replace("jpeg", "jpg").replace("quicktime", "mov")}`;
	const { mediaId, storageKey } = await ctx.media.upload(filename, type, await new Blob(parts).arrayBuffer());
	return { id: mediaId, type, filename, storageKey };
}

async function copyPhoto(ctx: Ctx, src: string, name: string, alt: string, signal: AbortSignal) {
	const file = await copy(ctx, src, name, /^image\/(jpeg|png|webp|avif|gif)$/, signal);
	if (!file) return null;
	const size = await ctx.media.get(file.id);
	return { provider: "local", id: file.id, alt, width: size?.width ?? undefined, height: size?.height ?? undefined, mimeType: file.type, filename: file.filename, meta: { storageKey: file.storageKey } };
}

async function add(ctx: Ctx, m: Media, code: string, timestamp: number) {
	const src = picture(m);
	if (!src) throw new Error("no photo");
	const title = titleOf(m.caption);
	const photo = await copyPhoto(ctx, src, `instagram-${code}`, title, AbortSignal.timeout(REQUEST_FOR));
	if (!photo) throw new Error("photo could not be downloaded");
	const post: Post = { entry: "", media: photo.id, timestamp };
	let entry: string | undefined;
	try {
		const created = await ctx.content.create(collection(), {
			title,
			photo,
			link: m.permalink,
			position: position(code, timestamp),
		});
		entry = created.id;
		const versioned = await ctx.content.getVersioned(collection(), entry);
		if (!versioned) throw new Error("entry missing after it was created");
		await ctx.content.publish(collection(), entry, { _rev: versioned._rev });
		post.entry = entry;
		await ctx.storage.posts.put(code, post);
		return post;
	} catch (error) {
		// Leave nothing half made: the next run tries this post again.
		if (entry) await ctx.content.delete(collection(), entry).catch(() => {});
		await ctx.media.delete(photo.id).catch(() => {});
		throw error;
	}
}

/** Adds what the pop-up shows: the whole caption, every photo of an album, and the videos. */
async function complete(ctx: Ctx, m: Media, code: string, post: Post) {
	const entry = await ctx.content.get(collection(), post.entry);
	const cover = entry?.data.photo as Slide["photo"] | undefined;
	const counts = Date.now() - (post.tried ?? 0) > TRY_EVERY;
	const tries = (post.tries ?? 0) + (counts ? 1 : 0);
	const last = counts && tries >= TRIES;
	// A last try saves what it can get. A video without a file is then one to watch on Instagram.
	const get = <T>(file: Promise<T>) => (last ? file.catch(() => null) : file);
	// With slides: an earlier run saved them and stopped after that.
	let slides = entry?.data.slides as Slide[] | null | undefined;
	const copied: string[] = [];
	const files = () => (slides ?? []).flatMap((s) => [s.photo.id, s.video?.id]).filter((id): id is string => !!id && id !== cover?.id);
	try {
		// No entry: the owner deleted it.
		if (entry && !slides) {
			const signal = AbortSignal.timeout(FILES_FOR);
			const alt = String(entry.data.title ?? "");
			const found: Slide[] = [];
			for (const [i, part] of (m.children?.data?.length ? m.children.data : [m]).entries()) {
				const name = `instagram-${code}-${i + 1}`;
				const src = picture(part);
				if (!src) continue;
				// The post's own photo is on the site already. One that was there before the plugin may be small or cropped.
				const own = found.length || post.adopted ? await get(copyPhoto(ctx, src, name, alt, signal)) : null;
				if (own) copied.push(own.id);
				const photo = own ?? (found.length ? null : cover);
				if (!photo) continue;
				if (part.media_type !== "VIDEO") {
					found.push({ photo });
					continue;
				}
				// Instagram gives no file for a video with music it has no rights to share.
				const video = part.media_url ? await get(copy(ctx, part.media_url, name, /^video\/(mp4|quicktime)$/, signal)) : null;
				if (video) copied.push(video.id);
				found.push({ photo, video: video && { id: video.id, storageKey: video.storageKey } });
			}
			await ctx.content.update(collection(), post.entry, { caption: m.caption ?? "", slides: found });
			slides = found;
		}
		// On a site that keeps revisions the change is a draft until it is published.
		// Asked again, because the owner may have hidden the post in the meantime.
		if (entry?.status === "published") {
			const versioned = await ctx.content.getVersioned(collection(), post.entry);
			if (versioned?.item.status === "published") await ctx.content.publish(collection(), post.entry, { _rev: versioned._rev });
		}
	} catch (error) {
		// Once the entry shows the files they stay, whatever went wrong after that.
		if (!slides) for (const file of copied) await ctx.media.delete(file).catch(() => {});
		await ctx.storage.posts.put(code, { ...post, files: files(), tries, tried: counts ? Date.now() : post.tried, complete: last });
		throw error;
	}
	await ctx.storage.posts.put(code, { ...post, files: files(), tries: undefined, tried: undefined, complete: true });
}

/** Bring the site in line with the account's newest posts. */
async function pull(ctx: Ctx, config: Config, token: string, time: number) {
	const until = Date.now() + time;
	const account = await ctx.kv.get<Account>("account");
	const from = isFacebook(token) ? `${FACEBOOK}/${account?.id}/media` : `${INSTAGRAM}/me/media`;
	const answer = await api<{ data?: Media[]; paging?: { next?: string } }>(ctx, from, token, { fields: FIELDS, limit: String(config.keep) });
	// Known by the code in their address, which stays the same whichever way the account is connected.
	const posts = (answer.data ?? []).flatMap((m) => {
		const code = shortcode(m.permalink);
		const timestamp = Date.parse(m.timestamp ?? "");
		return code && !Number.isNaN(timestamp) ? [{ m, code, timestamp }] : [];
	});
	const known = new Map((await records(ctx)).map((r) => [r.id, r.data]));
	const onSite = await existing(ctx);
	// The first version kept its records under Meta's long number for the post. Move those over.
	const byEntry = new Map([...known].filter(([id]) => /^\d{15,}$/.test(id)).map(([id, post]) => [post.entry, id]));
	for (const { m, code } of posts) {
		const old = known.has(m.id) ? m.id : byEntry.get(onSite.get(code) ?? "");
		const post = old && known.get(old);
		if (!post) continue;
		if (!known.has(code)) await ctx.storage.posts.put(code, post);
		await ctx.storage.posts.delete(old);
		known.set(code, known.get(code) ?? post);
		known.delete(old);
	}
	let added = 0;
	let failed = 0;
	/** Posts there was no time for. */
	let left = 0;

	// Oldest first, so a run that stops half way leaves no gap.
	for (const { m, code, timestamp } of [...posts].reverse()) {
		// A post the owner hid or deleted on the site is still known, and stays that way.
		if (known.has(code)) continue;
		const entry = onSite.get(code);
		try {
			if (entry) {
				const post: Post = { entry, timestamp, adopted: true };
				await ctx.storage.posts.put(code, post);
				known.set(code, post);
			} else if (Date.now() > until) left++;
			else {
				known.set(code, await add(ctx, m, code, timestamp));
				added++;
			}
		} catch (error) {
			failed++;
			ctx.log.warn("A post could not be added", { post: code, reason: error instanceof Error ? error.message : "unknown" });
		}
	}

	// Posts deleted on Instagram leave the site too. An empty answer is not
	// trusted: it would clear the whole feed over one bad reply.
	let removed = 0;
	if (posts.length) {
		const live = new Set(posts.map((p) => p.code));
		const oldest = answer.paging?.next ? Math.min(...posts.map((p) => p.timestamp)) : -Infinity;
		for (const [id, post] of known) {
			if (live.has(id) || post.adopted) continue;
			if (post.timestamp <= oldest) {
				// Pushed out by newer posts. One the owner hid is kept on record, so it cannot come back.
				const item = await ctx.content.get(collection(), post.entry);
				if (item?.status !== "published") continue;
			}
			await remove(ctx, id, post);
			removed++;
		}
	}

	// The newest first, because those are on the page. A site without the fields has no pop-up.
	const fields = (await ctx.schema.getCollection(collection()))?.fields.map((f) => f.slug) ?? [];
	if (fields.includes("caption") && fields.includes("slides"))
		for (const { m, code } of posts) {
			const post = known.get(code);
			if (!post || post.complete) continue;
			if (Date.now() > until) {
				left++;
				continue;
			}
			try {
				await complete(ctx, m, code, post);
			} catch (error) {
				ctx.log.warn("The album or video of a post could not be copied yet", { post: code, reason: error instanceof Error ? error.message : "unknown" });
			}
		}
	return { added, removed, failed, left };
}

/** Only one run at a time, or two of them would add the same post twice. */
async function locked<T>(ctx: Ctx, work: () => Promise<T>): Promise<T | null> {
	const held = await ctx.kv.getVersioned<number>("lock");
	if (held && held.value > Date.now()) return null;
	const mine = await ctx.kv.compareAndSet("lock", held?.revision ?? null, Date.now() + LOCK_FOR);
	if (!mine.applied) return null;
	try {
		return await work();
	} finally {
		await ctx.kv.compareAndDelete("lock", mine.revision);
	}
}

async function run(ctx: Ctx, config: Config, token: string, time: number) {
	const state = await getState(ctx);
	const now = Date.now();
	try {
		if (now - (state.renewed ?? 0) > RENEW_AFTER) {
			// A token that cannot be renewed today still works, so only a refused one stops the run.
			const renewal = isFacebook(token)
				? api<{ access_token?: string }>(ctx, FACEBOOK_RENEW, token, {})
				: api<{ access_token?: string }>(ctx, `${INSTAGRAM}/refresh_access_token`, token, { grant_type: "ig_refresh_token" });
			const fresh = await renewal.catch((error) => {
				if (error instanceof InstagramError && error.reconnect) throw error;
				ctx.log.warn("The token could not be renewed yet");
				return null;
			});
			if (fresh?.access_token) {
				await ctx.settings.set("token", fresh.access_token);
				token = fresh.access_token;
				state.renewed = now;
				await ctx.kv.set("state", state);
			}
		}
		const result = await pull(ctx, config, token, time);
		await ctx.kv.set("state", { renewed: state.renewed, lastSync: now, lastTry: now } satisfies State);
		return { ok: true as const, ...result };
	} catch (error) {
		const reconnect = error instanceof InstagramError && error.reconnect;
		const message = error instanceof InstagramError ? error.message : "The posts could not be saved on the site.";
		if (!(error instanceof InstagramError)) ctx.log.error("Sync failed", { reason: error instanceof Error ? error.message : "unknown" });
		await ctx.kv.set("state", { ...state, lastTry: now, problem: reconnect ? "reconnect" : "retry", message } satisfies State);
		return { ok: false as const, message };
	}
}

const BUSY = { ok: false as const, message: "The posts are being updated right now. Try again in a minute." };
const NOT_CONNECTED = { ok: false as const, message: "No Instagram account is connected." };

/** The refusal, when the name of the plugin's list belongs to a list of the site's own. */
async function refusal(ctx: Ctx) {
	const list = await ctx.schema.getCollection(collection());
	return list && isOthers(list.fields.map((f) => f.slug)) ? { ok: false as const, message: othersMessage() } : null;
}

export async function sync(ctx: Ctx, config: Config, time = RUN_FOR) {
	return (
		(await locked(ctx, async () => {
			const token = await ctx.settings.get<string>("token");
			return token ? ((await refusal(ctx)) ?? run(ctx, config, token, time)) : NOT_CONNECTED;
		})) ?? BUSY
	);
}

export async function runScheduled(ctx: Ctx, config: Config) {
	const state = await getState(ctx);
	// Nothing changes until the owner connects again, so ask once a day only.
	if (state.problem === "reconnect" && Date.now() - (state.lastTry ?? 0) < DAY) return;
	await sync(ctx, config);
}

export async function connect(ctx: Ctx, config: Config, input: unknown, time = RUN_FOR) {
	const { token, account: chosen } = (input ?? {}) as { token?: unknown; account?: unknown };
	if (typeof token !== "string" || !/^[\w.-]{20,2000}$/.test(token)) return { ok: false as const, message: "That is not an Instagram access token." };

	const done = await locked(ctx, async () => {
		const refused = await refusal(ctx);
		if (refused) return refused;
		let found: Account[];
		try {
			found = await accountsOf(ctx, token);
		} catch (error) {
			const refused = error instanceof InstagramError && error.reconnect;
			return { ok: false as const, message: refused ? "This token was not accepted. Get a new one and try again." : error instanceof Error ? error.message : "Instagram could not be reached." };
		}
		if (!found.length)
			return {
				ok: false as const,
				message: isFacebook(token)
					? "No Instagram account was found behind this Facebook login. The account has to be linked to a Facebook Page you manage, and both have to be ticked when Facebook asks."
					: "Instagram did not say which account this is.",
			};

		const before = await ctx.kv.get<Account>("account");
		const same = (a: Account) => a.id === before?.id || a.username === before?.username;
		const connected = before && !!(await ctx.settings.get<string>("token").catch(() => null));
		if (connected && !found.some(same)) return { ok: false as const, message: `This site is connected to @${before.username}. Disconnect it before you connect another account.` };

		const account = connected ? found.find(same) : found.length === 1 ? found[0] : found.find((a) => a.id === chosen);
		if (!account) return { ok: true as const, choose: found };

		try {
			await ctx.settings.set("token", token);
		} catch {
			return { ok: false as const, message: "The connection cannot be stored safely: this site has no EMDASH_ENCRYPTION_KEY." };
		}
		// The owner kept the posts of the account before this one, so they are theirs now.
		if (!same(account)) for (const r of await records(ctx)) await ctx.storage.posts.delete(r.id);
		await ctx.kv.set("account", { id: account.id, username: account.username, name: account.name } satisfies Account);
		// The feed's button on the site leads to this account.
		await ctx.settings.set("username", account.username);
		// The token is new, so it cannot be renewed yet.
		await ctx.kv.set("state", { renewed: Date.now() } satisfies State);
		// Every site asks at its own minute, not all of them on the hour.
		await ctx.cron?.schedule("sync", { schedule: `${Math.floor(Math.random() * 60)} * * * *` });
		return run(ctx, config, token, time);
	});
	return done ?? BUSY;
}

/** Asked right before the list is made. If there was one before, its posts went with it, and as long as they are remembered they would not come back. */
export async function forget(ctx: Ctx) {
	const done = await locked(ctx, async () => {
		if (!(await ctx.schema.getCollection(collection()))) for (const r of await records(ctx)) await remove(ctx, r.id, r.data);
		return { ok: true as const };
	});
	return done ?? BUSY;
}

export async function disconnect(ctx: Ctx, input: unknown) {
	const done = await locked(ctx, async () => {
		await ctx.cron?.cancel("sync");
		await ctx.settings.delete("token");
		await ctx.kv.delete("state");
		let removed = 0;
		if ((input as { removePhotos?: unknown } | null)?.removePhotos === true) {
			for (const r of await records(ctx)) {
				if (!r.data.adopted) removed++;
				await remove(ctx, r.id, r.data);
			}
			await ctx.kv.delete("account");
			await ctx.settings.delete("username");
		}
		return { ok: true as const, removed };
	});
	return done ?? BUSY;
}

/** The settings of the feed. Anything out of range becomes the usual. */
export async function save(ctx: Ctx, config: Config, input: unknown) {
	const { columns, posts, click } = (input ?? {}) as { columns?: unknown; posts?: unknown; click?: unknown };
	await ctx.settings.set("columns", pick("columns", columns));
	await ctx.settings.set("posts", Math.min(pick("posts", posts), config.keep));
	await ctx.settings.set("click", opens(click));
	return { ok: true as const };
}

/** Take one post out of the feed, or put it back. It stays known, so a later run leaves it alone. */
export async function hide(ctx: Ctx, input: unknown) {
	const { id, hidden } = (input ?? {}) as { id?: unknown; hidden?: unknown };
	const refused = await refusal(ctx);
	if (refused) return refused;
	const found = typeof id === "string" ? await ctx.content.getVersioned(collection(), id) : null;
	if (!found || typeof hidden !== "boolean") return { ok: false as const, message: "This post is no longer on the site." };
	if ((found.item.status === "published") === hidden) await ctx.content[hidden ? "unpublish" : "publish"](collection(), found.item.id, { _rev: found._rev });
	return { ok: true as const };
}

/** Every post on the site, hidden ones too, for the thumbnails on the Instagram page. */
async function feedOf(ctx: Ctx) {
	const feed = [];
	for await (const { id, status, data } of entriesOf(ctx, collection())) {
		const photo = data.photo as { src?: string; meta?: { storageKey?: string } } | null;
		feed.push({ id, title: String(data.title ?? ""), file: photo?.meta?.storageKey ?? null, src: photo?.src ?? null, hidden: status !== "published", position: data.position as number | null });
	}
	return feed.sort(newestFirst);
}

export async function status(ctx: Ctx, config: Config) {
	const token = await ctx.settings.get<string>("token").catch(() => null);
	const list = await ctx.schema.getCollection(collection());
	const own = list && !isOthers(list.fields.map((f) => f.slug));
	const [account, state, feed, columns, posts, click] = await Promise.all([ctx.kv.get<Account>("account"), getState(ctx), own ? feedOf(ctx) : [], ctx.settings.get("columns"), ctx.settings.get("posts"), ctx.settings.get("click")]);
	return {
		/** The hidden list, and the fields it has. Null: the site does not have the list yet. */
		list: { slug: collection(), fields: list?.fields.map((f) => f.slug) ?? null },
		connected: !!token,
		via: token && isFacebook(token) ? ("facebook" as const) : ("instagram" as const),
		username: account?.username ?? null,
		lastSync: state.lastSync ?? null,
		problem: state.problem ?? null,
		message: state.message ?? null,
		feed,
		columns: pick("columns", columns),
		posts: Math.min(pick("posts", posts), config.keep),
		click: opens(click),
		keep: config.keep,
	};
}
