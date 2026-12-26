// The built plugin in EmDash's sandbox, against a stand-in for Instagram.
import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { afterEach, beforeEach, expect, test } from "vitest";
import { disconnect, sync, tokenIn, type Ctx, type State } from "../src/feed.ts";
import plugin from "../src/plugin.ts";

const TOKEN = "IGTESTtoken0123456789abcdef";
const FB = "EAATESTtoken0123456789abcdef";
const PAGE = "/instagram";
const FIELDS = "id,media_type,media_url,thumbnail_url,permalink,caption,timestamp,children{media_type,media_url,thumbnail_url}";
const MINUTE = 60_000;

const code = (n: number) => `Dg${String.fromCharCode(65 + n)}o7l2u8rA`;
const photo = (n: number) => `https://scontent.cdninstagram.com/${n}.jpg`;
const post = (n: number, extra = {}) => ({ id: String(n), media_type: "IMAGE", media_url: photo(n), caption: `Post ${n}`, permalink: `https://www.instagram.com/p/${code(n)}/`, timestamp: new Date(1_790_000_000_000 + n * 86_400_000).toISOString(), ...extra });
/** Posts from the newest down to the oldest. */
const posts = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, i) => post(from - i));

/** The key a site encrypts secrets with, a new one for every run. */
const KEY = `emdash_enc_v1_${btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replaceAll("+", "-").replaceAll("/", "_").replace("=", "")}`;

declare const process: { env: Record<string, string | undefined> };
let host: PluginRuntimeTestHost;
beforeEach(async () => {
	process.env.EMDASH_ENCRYPTION_KEY = KEY;
	host = await createPluginRuntimeTestHost();
});
afterEach(() => host.dispose());

const at = (address: string, params: Record<string, string>) => `${address}?${new URLSearchParams(params)}`;
const answer = (address: string, params: Record<string, string>, body: unknown, status = 200) => host.http.respond(at(address, params), Response.json(body, { status }));
const image = (n: number, status = 200) => host.http.respond(photo(n), new Response(new Uint8Array([n]), { status, headers: { "content-type": "image/jpeg" } }));
const list = (data: unknown[], token = TOKEN, address = "https://graph.instagram.com/me/media") => answer(address, { fields: FIELDS, limit: "12", access_token: token }, { data });
const me = (body: unknown = { user_id: "1", username: "salon" }, status = 200) => answer("https://graph.instagram.com/me", { fields: "user_id,username", access_token: TOKEN }, body, status);
const connect = (token = TOKEN) => host.admin.submit(PAGE, "connect", { token });
const state = async () => (await host.inspect.kv.get<State>("state"))!;
const captions = async () => (await state()).posts.map((p) => p.caption);
const text = (answer: unknown) => JSON.stringify(answer);

/** Runs the jobs that copy the photos there was no room for. */
async function finish() {
	for (let i = 0; i < 6 && (await state()).left; i++) {
		host.scheduled.setTime(new Date(Date.now() + MINUTE));
		await host.scheduled.run();
	}
}

/** Connects an account whose posts are all copied. */
async function connected(data = posts(3, 1)) {
	await me();
	for (let i = 0; i < Math.ceil(data.length / 3); i++) await list(data);
	for (const p of data) await image(Number(p.id));
	const answer = await connect();
	await finish();
	return answer;
}

test("connecting copies the newest posts a few at a time, the newest first", async () => {
	await me();
	for (let i = 0; i < 4; i++) await list(posts(12, 1));
	for (let n = 1; n <= 12; n++) await image(n);
	const answer = await connect();
	expect(text(answer)).toContain("Connected to @salon");
	expect(text(answer)).toContain("3 photos on the site. The others are being copied");
	expect(await captions()).toEqual(["Post 12", "Post 11", "Post 10"]);
	await finish();
	expect(await captions()).toEqual(posts(12, 1).map((p) => p.caption));
	expect((await host.inspect.scheduledTasks()).map((t) => t.name)).toEqual(["sync"]);
	expect(text(await host.admin.loadPage(PAGE))).toContain("12 photos on the site. Last checked just now.");
});

test("the token is stored encrypted and never shown", async () => {
	const answer = await connected();
	expect(text(answer)).not.toContain(TOKEN);
	expect(text(await host.inspect.settings.raw("token"))).not.toContain(TOKEN);
	expect(text(await state())).not.toContain(TOKEN);
});

test("a photo is asked for by its place in the feed", async () => {
	await connected();
	const { file } = (await state()).posts[1];
	const get = async (query: string) => host.actions.routes.request("photo", { method: "GET", url: `https://plugin.test/photo${query}` });
	const full = await get("?n=2");
	expect([full.status, full.headers.get("location")]).toEqual([302, `/_emdash/api/media/file/${file}`]);
	expect((await get("?n=2&small")).headers.get("location")).toBe(`/_image?href=${encodeURIComponent(`/_emdash/api/media/file/${file}`)}&w=640&f=webp`);
	for (const query of ["", "?n=0", "?n=4", "?n=x", "?n=1.5", "?n=-1"]) expect((await get(query)).status).toBe(404);
});

test("templates can read the posts", async () => {
	await connected([post(2, { media_type: "VIDEO", media_url: undefined, thumbnail_url: photo(2) }), post(1)]);
	const response = await host.actions.routes.request("feed", { method: "GET" });
	expect(response.headers.get("cache-control")).toBe("public, max-age=300");
	const { data } = (await response.json()) as { data: { username: string; posts: unknown[] } };
	expect(data.username).toBe("salon");
	expect(data.posts).toEqual((await state()).posts.map((p, i) => ({ link: `https://www.instagram.com/p/${code(2 - i)}/`, caption: `Post ${2 - i}`, date: post(2 - i).timestamp, video: i === 0, photo: `/_emdash/api/media/file/${p.file}` })));
});

test("a new post comes first, and what left the feed is deleted", async () => {
	await connected();
	const old = (await state()).posts;
	await list([post(4), post(3), post(1, { caption: "Edited" })]);
	await image(4);
	await host.admin.act(PAGE, "sync");
	expect(await captions()).toEqual(["Post 4", "Post 3", "Edited"]);
	expect((await host.inspect.media(old[1].media)).success).toBe(false);
	expect((await host.inspect.media(old[0].media)).success).toBe(true);
	expect((await state()).trash).toEqual([]);
});

test("an empty answer does not clear the feed", async () => {
	await connected();
	await list([]);
	await host.admin.act(PAGE, "sync");
	expect((await state()).posts).toHaveLength(3);
});

test("photos that cannot be copied do not hold up the others", async () => {
	await me();
	for (let i = 0; i < 3; i++) await list(posts(6, 1));
	for (const n of [6, 5, 4]) await image(n, 500);
	for (const n of [3, 2, 1]) await image(n);
	await connect();
	await finish();
	expect(await captions()).toEqual(["Post 3", "Post 2", "Post 1"]);
	expect((await state()).left).toBe(false);
	await list(posts(6, 1));
	for (const n of [6, 5, 4]) await image(n);
	await host.admin.act(PAGE, "sync");
	expect(await captions()).toEqual(posts(6, 1).map((p) => p.caption));
});

test("a token that is no longer accepted asks for a new one and keeps the photos", async () => {
	await connected();
	await answer("https://graph.instagram.com/me/media", { fields: FIELDS, limit: "12", access_token: TOKEN }, { error: { code: 190 } }, 400);
	const page = text(await host.admin.act(PAGE, "sync"));
	expect(page).toContain("Instagram no longer accepts the connection");
	expect(page).toContain("Get a token with Facebook");
	expect((await state()).posts).toHaveLength(3);
	await me();
	await list(posts(3, 1));
	expect(text(await connect())).toContain("Last checked just now");
});

test("wrong tokens are refused and nothing is stored", async () => {
	expect((await connect("hello")).toast?.type).toBe("error");
	await me({ error: { code: 190 } }, 400);
	expect((await connect()).toast?.message).toBe("This token was not accepted. Get a new one and try again.");
	expect(await host.inspect.settings.raw("token")).toBeNull();
	expect(tokenIn(`https://wpzoom.com/instagram-business-auth/#access_token=${TOKEN}&request_type=x`)).toBe(TOKEN);
	expect(tokenIn(` ${FB}\n`)).toBe(FB);
});

test("a site without an encryption key is told so", async () => {
	delete process.env.EMDASH_ENCRYPTION_KEY;
	await host.restart();
	await me();
	expect((await connect()).toast?.message).toContain("this site has no EMDASH_ENCRYPTION_KEY");
});

test("with several accounts behind a Facebook login the owner chooses one", async () => {
	const page = (id: string, username: string) => ({ instagram_business_account: { id, username, name: username.toUpperCase() } });
	await answer("https://graph.facebook.com/v21.0/me/accounts", { fields: "instagram_business_account{id,username,name,profile_picture_url}", limit: "100", access_token: FB }, { data: [page("1", "salon"), {}, page("2", "barber")] });
	const asked = text(await connect(FB));
	expect(asked).toContain("@salon, SALON");
	expect(asked).toContain("@barber, BARBER");
	await list([post(1)], FB, "https://graph.facebook.com/v21.0/2/media");
	await image(1);
	expect(text(await host.admin.act(PAGE, "choose", { value: "2" }))).toContain("Connected to @barber");
	expect(await captions()).toEqual(["Post 1"]);
});

test("another account does not show the photos of the one before", async () => {
	await connected();
	const before = (await state()).posts;
	await answer("https://graph.instagram.com/me/media", { fields: FIELDS, limit: "12", access_token: TOKEN }, { error: { code: 190 } }, 400);
	await host.admin.act(PAGE, "sync");
	await me({ user_id: "2", username: "shop" });
	await list([]);
	expect(text(await connect())).toContain("Connected to @shop");
	expect((await state()).posts).toEqual([]);
	for (const { media } of before) expect((await host.inspect.media(media)).success).toBe(false);
});

test("disconnecting deletes the token, the photos and the hourly check", async () => {
	await connected();
	const [{ media }] = (await state()).posts;
	expect(text(await host.admin.act(PAGE, "disconnect"))).toContain("Get a token with Instagram");
	expect(await host.inspect.settings.raw("token")).toBeNull();
	expect((await host.inspect.media(media)).success).toBe(false);
	expect(await host.inspect.scheduledTasks()).toEqual([]);
	expect(await state()).toEqual({ posts: [], trash: [], failed: [] });
});

test("the editor button adds the feed after what is on the page", async () => {
	await host.fixtures.collection({ slug: "pages", label: "Pages", fields: [{ slug: "content", label: "Content", type: "portableText" }] });
	const { id } = await host.fixtures.content("pages", { slug: "home", data: { content: [] } });
	const written = [{ _type: "block", _key: "a", children: [{ _type: "span", _key: "b", text: "Hello" }] }];
	const press = async () => host.admin.invokeEditorAction("add-feed", "pages", id, { draft: await host.admin.captureEditorDraft("pages", id, { content: written }) });
	const refused = await press();
	expect(refused.toast?.message).toBe("Connect an Instagram account first.");
	expect(refused.patch).toBeUndefined();
	await connected();
	const [operation] = (await press()).patch!.operations as Array<{ value: Array<Record<string, unknown>> }>;
	expect(operation.value[0]).toEqual(written[0]);
	expect(operation.value[1]).toMatchObject({ _type: "htmlBlock", isolated: true });
	expect(operation.value[1].html).toContain("/_emdash/api/plugins/instagram-feed/photo?n=");
	expect(operation.value[1].html).toContain("https://www.instagram.com/salon/");
	expect(operation.value).toHaveLength(2);
});

/** The parts of EmDash the plugin uses, for what the real ones cannot be made to do. */
function standIn(state: Partial<State>, photoAnswer: (n: number) => Promise<Response> | Response = () => new Response("x", { headers: { "content-type": "image/jpeg" } })) {
	const kv = new Map<string, unknown>([["state", { account: { id: "1", username: "salon" }, posts: [], trash: [], failed: [], renewed: Date.now(), ...state }]]);
	const seen = { calls: 0, asked: [] as number[], deleted: [] as string[], jobs: [] as Array<{ schedule: string }>, broken: "", locked: false };
	const count = <T extends object>(target: T): T => new Proxy(target, { get: (t, key) => (...args: unknown[]) => (seen.calls++, (t as Record<PropertyKey, (...a: unknown[]) => unknown>)[key](...args)) });
	const ctx = {
		kv: count({
			get: async (key: string) => structuredClone(kv.get(key)),
			set: async (key: string, value: unknown) => kv.set(key, structuredClone(value)),
			getVersioned: async () => (seen.locked ? { value: Date.now() + MINUTE, revision: "r" } : null),
			compareAndSet: async () => ({ applied: true, revision: "r" }),
			compareAndDelete: async () => ({}),
		}),
		settings: count({
			get: async () => {
				if (seen.broken === "token") throw new Error("cannot be decrypted");
				return TOKEN;
			},
			set: async () => {},
			delete: async () => {},
		}),
		cron: count({ schedule: async (_name: string, job: { schedule: string }) => seen.jobs.push(job), cancel: async () => {} }),
		media: count({
			upload: async (name: string) => ({ mediaId: name, storageKey: name }),
			delete: async (id: string) => {
				if (seen.broken === id) throw new Error("storage is down");
				return seen.deleted.push(id);
			},
		}),
		http: count({
			fetch: async (url: string) => {
				if (url.includes("refresh")) return Response.json({ access_token: `${TOKEN}new` });
				if (url.includes("graph")) return Response.json({ data: posts(12, 1) });
				const n = Number(url.match(/(\d+)\.jpg/)![1]);
				seen.asked.push(n);
				return photoAnswer(n);
			},
		}),
		log: { warn() {}, error() {} },
	};
	return { ctx: ctx as unknown as Ctx, seen, saved: () => kv.get("state") as State };
}
const old = (count: number) => Array.from({ length: count }, (_, i) => ({ code: `old${i}`, link: "", caption: "", timestamp: i, video: false, media: `m${i}`, file: `${i}.jpg` }));

test("the fullest run stays under Cloudflare's 30 calls", async () => {
	const { ctx, seen } = standIn({ posts: old(12), renewed: 0 });
	const { state } = await sync(ctx);
	expect(state.left).toBe(true);
	expect(state.posts).toHaveLength(3);
	expect(state.trash).toHaveLength(9);
	expect(seen.calls).toBeLessThanOrEqual(25);
});

test("the next run is planned from the end of this one", async () => {
	const { ctx, seen } = standIn({}, async () => {
		await new Promise((resolve) => setTimeout(resolve, 300));
		return new Response("x", { headers: { "content-type": "image/jpeg" } });
	});
	await sync(ctx);
	expect(Date.parse(seen.jobs[0].schedule) - Date.now()).toBeGreaterThan(4500);
});

test("posts that failed take turns, and all are tried again once copying works", async () => {
	let works = (_n: number) => false;
	const { ctx, seen, saved } = standIn({}, (n) => new Response("x", { status: works(n) ? 200 : 500, headers: { "content-type": "image/jpeg" } }));
	for (let i = 0; i < 4; i++) await sync(ctx);
	expect(seen.asked).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
	expect(saved().left).toBe(false);
	works = (n) => n < 10;
	await sync(ctx);
	expect(saved().left).toBe(false);
	await sync(ctx);
	expect(saved().left).toBe(true);
	for (let i = 0; i < 6 && saved().left; i++) await sync(ctx);
	expect(saved().posts).toHaveLength(9);
	expect(saved().left).toBe(false);
});

test("a photo that never arrives does not hold up the others", { timeout: 15_000 }, async () => {
	const { ctx, saved } = standIn({}, (n) => (n === 12 ? new Promise<Response>(() => {}) : new Response("x", { headers: { "content-type": "image/jpeg" } })));
	await sync(ctx);
	expect(saved().failed).toEqual([code(12)]);
	expect(saved().posts.map((p) => p.code)).toEqual([code(11), code(10)]);
});

test("a photo that cannot be deleted is not forgotten", async () => {
	const { ctx, seen, saved } = standIn({ trash: ["a", "b", "c"] });
	seen.broken = "b";
	await sync(ctx);
	expect([seen.deleted, saved().trash, saved().problem]).toEqual([["a"], ["b", "c"], undefined]);
	seen.broken = "";
	await sync(ctx);
	expect(saved().trash).toEqual([]);
});

test("a token that cannot be read asks for a new one", async () => {
	const { ctx, seen, saved } = standIn({ posts: old(2) });
	seen.broken = "token";
	expect((await sync(ctx)).state.problem).toBe("reconnect");
	expect(saved().posts).toHaveLength(2);
});

test("disconnecting deletes every photo, in as many runs as it takes", async () => {
	const { ctx, seen, saved } = standIn({ posts: old(12), trash: old(12).map((p) => `t${p.media}`) });
	await disconnect(ctx);
	expect(seen.calls).toBeLessThanOrEqual(30);
	expect(seen.jobs).toHaveLength(1);
	await sync(ctx);
	expect(new Set(seen.deleted).size).toBe(24);
	expect(saved().trash).toEqual([]);
});

test("uninstalling waits for a running update, and deletes the photos", { timeout: 15_000 }, async () => {
	const { ctx, seen } = standIn({ posts: old(12) });
	const hook = (plugin.hooks as unknown as Record<string, (event: unknown, ctx: unknown) => Promise<void>>)["plugin:uninstall"];
	seen.locked = true;
	await hook({ deleteData: false }, ctx);
	expect(seen.calls).toBe(0);
	setTimeout(() => (seen.locked = false), 1000);
	await hook({ deleteData: true }, ctx);
	expect(seen.deleted).toHaveLength(12);
	expect(seen.calls).toBeLessThanOrEqual(30);
});
