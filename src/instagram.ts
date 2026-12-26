/** Instagram's side, shared by both versions of the plugin: this package and the one in registry/. */
const INSTAGRAM = "https://graph.instagram.com";
const FACEBOOK = "https://graph.facebook.com/v21.0";
/** Only the owner of the Facebook app can renew its tokens, so wpzoom.com does it, as for the WordPress plugin. */
const FACEBOOK_RENEW = "https://www.wpzoom.com/graph-auth/";

const FIELDS = "id,media_type,media_url,thumbnail_url,permalink,caption,timestamp,children{media_type,media_url,thumbnail_url}";
const DAY = 86_400_000;
/** Both kinds of token last 60 days. */
export const RENEW_AFTER = 7 * DAY;
export const REQUEST_FOR = 30_000;

/** The parts of EmDash's plugin context that are used here. */
export interface Http {
	http: { fetch(url: string, init?: RequestInit): Promise<Response> };
}
export interface Lock {
	kv: {
		getVersioned<T>(key: string): Promise<{ value: T; revision: string } | null>;
		compareAndSet(key: string, expected: string | null, value: unknown): Promise<{ applied: true; revision: string } | { applied: false }>;
		compareAndDelete(key: string, expected: string): Promise<unknown>;
	};
}

export interface Account {
	id: string;
	username: string;
	name?: string;
	/** Address of the profile picture. It expires, so it is for choosing an account only. */
	picture?: string;
}

/** Facebook's tokens all start with these letters, and Instagram's never do. */
export const isFacebook = (token: string) => token.startsWith("EAA");

export interface Media {
	id: string;
	media_type?: string;
	media_url?: string;
	thumbnail_url?: string;
	permalink?: string;
	caption?: string;
	timestamp?: string;
	children?: { data?: Media[] };
}

export class InstagramError extends Error {
	reconnect: boolean;
	constructor(message: string, reconnect = false) {
		super(message);
		this.reconnect = reconnect;
	}
}

/** Error messages never carry the address, because the token is part of it. */
async function api<T>(ctx: Http, address: string, token: string, params: Record<string, string>): Promise<T> {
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
export async function accountsOf(ctx: Http, token: string): Promise<Account[]> {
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

/** The account's newest posts. */
export const newest = (ctx: Http, token: string, account: string | undefined, limit: number) =>
	api<{ data?: Media[]; paging?: { next?: string } }>(ctx, isFacebook(token) ? `${FACEBOOK}/${account}/media` : `${INSTAGRAM}/me/media`, token, { fields: FIELDS, limit: String(limit) });

/** The same token with another 60 days on it. */
export async function renewed(ctx: Http, token: string) {
	const { access_token } = await (isFacebook(token)
		? api<{ access_token?: string }>(ctx, FACEBOOK_RENEW, token, {})
		: api<{ access_token?: string }>(ctx, `${INSTAGRAM}/refresh_access_token`, token, { grant_type: "ig_refresh_token" }));
	return access_token;
}

/** The part of a post's address that names it, whichever form the address has. */
export const shortcode = (link: unknown) => (typeof link === "string" ? link.match(/instagram\.com\/(?:[\w.]+\/)?(?:p|reels?|tv)\/([\w-]+)/)?.[1] : undefined);

/** A video has a cover, a carousel shows its first photo. */
export const picture = (m: Media): string | undefined => {
	if (m.media_type === "VIDEO") return m.thumbnail_url;
	return m.media_url && m.media_type !== "CAROUSEL_ALBUM" ? m.media_url : (m.children?.data?.map(picture).find(Boolean) ?? m.thumbnail_url ?? m.media_url);
};

const LOCK_FOR = 10 * 60_000;
/** Only one run at a time, or two of them would add the same post twice. */
export async function locked<T>(ctx: Lock, work: () => Promise<T>, time = LOCK_FOR): Promise<T | null> {
	const held = await ctx.kv.getVersioned<number>("lock");
	if (held && held.value > Date.now()) return null;
	const mine = await ctx.kv.compareAndSet("lock", held?.revision ?? null, Date.now() + time);
	if (!mine.applied) return null;
	try {
		return await work();
	} finally {
		await ctx.kv.compareAndDelete("lock", mine.revision);
	}
}
