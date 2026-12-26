/** Keeps the newest posts of the account on the site. */
import type { PluginContext } from "emdash";
import { accountsOf, InstagramError, isFacebook, locked, newest, picture, renewed, RENEW_AFTER, shortcode, type Account } from "../../src/instagram.ts";

/** Fills four columns and three without a gap. */
export const KEEP = 12;
/** Cloudflare stops a run after 30 calls, and one photo takes three of them. */
const PER_RUN = 3;
/** Longer than EmDash lets a run last. */
const LOCK_FOR = 60_000;
const DAY = 86_400_000;

export interface Post {
	/** The part of the post's address that names it. */
	code: string;
	link: string;
	caption: string;
	timestamp: number;
	video: boolean;
	/** The photo's copy in the media library, and the name of its file. */
	media: string;
	file: string;
}

/** Everything the plugin remembers, in one value: calls are few. */
export interface State {
	account?: Account;
	/** The accounts behind a token, until the owner has chosen one. */
	choose?: Account[];
	/** Newest first. */
	posts: Post[];
	/** Photos no longer in the feed that are still to be deleted. */
	trash: string[];
	/** Posts whose photo could not be copied. They come after the others at the next check. */
	failed: string[];
	/** There are posts or photos the last run had no calls left for. */
	left?: boolean;
	lastSync?: number;
	lastTry?: number;
	renewed?: number;
	/** "reconnect": the token is no longer accepted. "retry": a passing failure. */
	problem?: "reconnect" | "retry";
	message?: string;
}

export interface Ctx extends Pick<PluginContext, "kv" | "settings" | "log"> {
	http: NonNullable<PluginContext["http"]>;
	media: Required<Pick<NonNullable<PluginContext["media"]>, "upload" | "delete">>;
	cron: NonNullable<PluginContext["cron"]>;
}

export type Result = { state: State; error?: string };

export const getState = async (ctx: Pick<Ctx, "kv">): Promise<State> => ({ posts: [], trash: [], failed: [], ...(await ctx.kv.get<State>("state")) });
const setState = (ctx: Ctx, state: State) => ctx.kv.set("state", state);

const reason = (error: unknown) => (error instanceof Error ? error.message : "unknown");

async function copy(ctx: Ctx, src: string, code: string) {
	const res = await ctx.http.fetch(src);
	const type = res.headers.get("content-type")?.split(";")[0] ?? "";
	if (!res.ok || !/^image\/(jpeg|png|webp|avif|gif)$/.test(type)) throw new Error(`the photo's server answered ${res.status} ${type}`);
	const { mediaId, storageKey } = await ctx.media.upload(`instagram-${code}.${type.slice(6).replace("jpeg", "jpg")}`, type, await res.arrayBuffer());
	return { media: mediaId, file: storageKey };
}

/** Deletes a few of the photos that are no longer in the feed. */
async function sweep(ctx: Ctx, state: State, count: number) {
	const now = state.trash.splice(0, count);
	for (const id of now) await ctx.media.delete(id);
}

async function pull(ctx: Ctx, state: State, token: string) {
	state.left = false;
	const answer = await newest(ctx, token, state.account?.id, KEEP);
	const live = (answer.data ?? []).flatMap((m) => {
		const code = shortcode(m.permalink);
		const timestamp = Date.parse(m.timestamp ?? "");
		const src = picture(m);
		return code && src && !Number.isNaN(timestamp) ? [{ code, src, timestamp, link: m.permalink!, caption: m.caption ?? "", video: m.media_type === "VIDEO" }] : [];
	});
	// An empty answer is not trusted: it would clear the whole feed over one bad reply.
	if (!live.length && state.posts.length) return;

	const posts = new Map(state.posts.map((p) => [p.code, p]));
	/** The newest first, and only what is still on Instagram. */
	const arrange = () => live.flatMap(({ src: _, ...post }) => {
		const known = posts.get(post.code);
		return known ? [{ ...known, ...post }] : [];
	}).sort((a, b) => b.timestamp - a.timestamp);

	const missing = live.filter((p) => !posts.has(p.code));
	const before = new Set(state.failed);
	missing.sort((a, b) => Number(before.has(a.code)) - Number(before.has(b.code)));
	const tried = missing.splice(0, PER_RUN);
	state.failed = state.failed.filter((code) => missing.some((p) => p.code === code));
	for (const { src, ...post } of tried) {
		try {
			posts.set(post.code, { ...post, ...(await copy(ctx, src, post.code)) });
			// Saved one by one: a run can be stopped at any moment, and a photo nobody remembers would stay for good.
			state.posts = [...posts.values()];
			await setState(ctx, state);
		} catch (error) {
			state.failed.push(post.code);
			ctx.log.warn("A photo could not be copied", { post: post.code, reason: reason(error) });
		}
	}

	state.posts = arrange();
	const kept = new Set(state.posts.map((p) => p.media));
	for (const { media } of posts.values()) if (!kept.has(media)) state.trash.push(media);
	if (state.trash.length) {
		// Out of the feed first, then deleted.
		await setState(ctx, state);
		await sweep(ctx, state, PER_RUN);
	}
	// Photos that failed before wait for the next hour.
	state.left = state.trash.length > 0 || missing.some((p) => !before.has(p.code));
}

async function run(ctx: Ctx, state: State, token: string): Promise<Result> {
	const now = Date.now();
	state.lastTry = now;
	try {
		if (now - (state.renewed ?? 0) > RENEW_AFTER) {
			// A token that cannot be renewed today still works, so only a refused one stops the run.
			const fresh = await renewed(ctx, token).catch((error) => {
				if (error instanceof InstagramError && error.reconnect) throw error;
				ctx.log.warn("The token could not be renewed yet");
			});
			if (fresh) {
				await ctx.settings.set("token", fresh);
				token = fresh;
				state.renewed = now;
			}
		}
		await pull(ctx, state, token);
		state.lastSync = now;
		state.problem = state.message = undefined;
	} catch (error) {
		const known = error instanceof InstagramError;
		if (!known) ctx.log.error("The feed could not be updated", { reason: reason(error) });
		state.problem = known && error.reconnect ? "reconnect" : "retry";
		state.message = known ? error.message : "The posts could not be saved on the site.";
		state.left = false;
	}
	await setState(ctx, state);
	// Each time under a new name, because EmDash removes a finished job by its name.
	if (state.left) await ctx.cron.schedule(`more-${now}`, { schedule: new Date(now + 5000).toISOString() });
	return { state };
}

const BUSY = "The feed is being updated right now. Try again in a minute.";

async function alone(ctx: Ctx, work: (state: State) => Promise<Result>): Promise<Result> {
	return (await locked(ctx, async () => work(await getState(ctx)), LOCK_FOR)) ?? { state: await getState(ctx), error: BUSY };
}

export const sync = (ctx: Ctx) =>
	alone(ctx, async (state) => {
		const token = await ctx.settings.get<string>("token");
		return token && state.account ? run(ctx, state, token) : { state };
	});

export async function runScheduled(ctx: Ctx) {
	const { problem, lastTry = 0 } = await getState(ctx);
	// Nothing changes until the owner connects again, so ask once a day only.
	if (problem === "reconnect" && Date.now() - lastTry < DAY) return;
	await sync(ctx);
}

/** The token on its own, or the whole address it came in. */
export const tokenIn = (text: unknown) => {
	if (typeof text !== "string") return null;
	const token = text.match(/access_(?:graph_)?token=([^&\s]+)/)?.[1] ?? text.trim();
	return /^[\w.-]{20,2000}$/.test(token) ? token : null;
};

async function use(ctx: Ctx, state: State, token: string, account: Account) {
	state.account = { id: account.id, username: account.username };
	state.choose = undefined;
	// The token is new, so it cannot be renewed yet.
	state.renewed = Date.now();
	// Every site asks at its own minute, not all of them on the hour.
	await ctx.cron.schedule("sync", { schedule: `${Math.floor(Math.random() * 60)} * * * *` });
	return run(ctx, state, token);
}

export const connect = (ctx: Ctx, input: unknown) =>
	alone(ctx, async (state) => {
		const token = tokenIn(input);
		if (!token) return { state, error: "That is not an access token. Copy all of it and try again." };
		let found: Account[];
		try {
			found = await accountsOf(ctx, token);
		} catch (error) {
			const refused = error instanceof InstagramError && error.reconnect;
			return { state, error: refused ? "This token was not accepted. Get a new one and try again." : reason(error) };
		}
		if (!found.length)
			return {
				state,
				error: isFacebook(token)
					? "No Instagram account was found behind this Facebook login. The account has to be linked to a Facebook Page you manage, and both have to be ticked when Facebook asks."
					: "Instagram did not say which account this is.",
			};
		try {
			await ctx.settings.set("token", token);
		} catch {
			return { state, error: "The token cannot be stored safely: this site has no EMDASH_ENCRYPTION_KEY." };
		}
		const same = found.find((a) => a.username === state.account?.username);
		if (same || found.length === 1) return use(ctx, state, token, same ?? found[0]);
		state.account = undefined;
		state.choose = found;
		await setState(ctx, state);
		return { state };
	});

export const choose = (ctx: Ctx, id: unknown) =>
	alone(ctx, async (state) => {
		const account = state.choose?.find((a) => a.id === id);
		const token = await ctx.settings.get<string>("token");
		return account && token ? use(ctx, state, token, account) : { state, error: "Connect again to choose an account." };
	});

/** Ends the connection and deletes the photos, which are of no use without the feed. */
export const disconnect = (ctx: Ctx) =>
	alone(ctx, async (state) => {
		await ctx.cron.cancel("sync");
		await ctx.settings.delete("token");
		const empty: State = { posts: [], trash: [...state.trash, ...state.posts.map((p) => p.media)], failed: [] };
		await setState(ctx, empty);
		await sweep(ctx, empty, KEEP);
		await setState(ctx, empty);
		return { state: empty };
	});
