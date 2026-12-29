// The plugin against a stand-in for Instagram and for the CMS.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { newestFirst, pick, useCollection } from "../src/feed.ts";
import { picture, shortcode } from "../src/instagram.ts";
import { connect, disconnect, forget, hide, position, runScheduled, save, status, sync } from "../src/sync.ts";

const config = { keep: 5 };
const TOKEN = "IGTESTtoken0123456789abcdef";
const FB = "EAATESTtoken0123456789abcdef";
const DAY = 86_400_000;
const code = (n) => `Dg${"ABCDEFGHIJKLMNOPQRSTUVWXYZ"[n]}o7l2u8rA`;
const post = (n, extra = {}) => ({
	id: `1785000000000000${n}`, media_type: "IMAGE", media_url: `https://scontent.cdninstagram.com/${n}.jpg`, caption: `Post ${n}`,
	permalink: `https://www.instagram.com/p/${code(n)}/`, timestamp: new Date(1_790_000_000_000 + n * DAY).toISOString(), ...extra,
});

/** A video as Instagram's file server sends it: the part that was asked for, and the full size. */
function part(init) {
	const size = insta.size ?? 1;
	const [from, to] = init.headers.Range.match(/\d+/g).map(Number);
	const end = Math.min(to, size - 1);
	assert.ok(end - from < 8 * 1024 * 1024, "EmDash refuses more");
	return new Response(new Uint8Array(end - from + 1).fill(from ? 3 : 2), { status: 206, headers: { "content-type": "video/mp4", "content-range": `bytes ${from}-${end}/${size}` } });
}

/** The next hourly check. */
const nextHour = () => {
	for (const r of records.values()) if (r.tried) r.tried -= 3_600_000;
	return sync(ctx, config);
};

let insta, fields, ctx, pages, entries, media, kv, secrets, records, cron, asked, logged;
beforeEach(() => {
	insta = { posts: [post(1), post(2), post(3)], more: false, me: { user_id: "1", username: "salon" }, pages: [{ id: "p0" }, { id: "p1", instagram_business_account: { id: "1", username: "salon", name: "Salon", profile_picture_url: "https://scontent.cdninstagram.com/salon.jpg" } }], error: null, brokenPhoto: null, hold: null };
	fields = ["title", "photo", "link", "position", "caption", "slides"].map((slug) => ({ slug }));
	pages = []; entries = new Map(); media = new Map(); kv = new Map(); secrets = new Map(); records = new Map(); cron = new Map(); asked = []; logged = [];
	let id = 0;
	const revisions = new Map();
	const json = (body, code = 200) => new Response(JSON.stringify(body), { status: code });
	ctx = {
		http: {
			async fetch(url, init) {
				assert.ok(init.signal, "every request has a time limit");
				asked.push(url);
				const u = new URL(url);
				const token = u.searchParams.get("access_token");
				if (u.hostname === "www.wpzoom.com") {
					assert.deepEqual([url, init.method], ["https://www.wpzoom.com/graph-auth/", "POST"]);
					assert.match(new URLSearchParams(init.body).get("access_token"), /^EAA/);
				}
				if (u.hostname === "www.wpzoom.com") return json(insta.error ? { error: "Can't get long lived token" } : { access_token: `${FB}renewed`, expires_in: 5_184_000 });
				if (u.hostname === "graph.facebook.com") assert.ok(token.startsWith("EAA"));
				else if (u.hostname === "graph.instagram.com") assert.ok(token.startsWith("IG"));
				else return u.pathname === insta.brokenPhoto ? new Response("gone", { status: insta.brokenWith ?? 404 }) : u.pathname.endsWith(".mp4") ? part(init) : new Response(new Uint8Array([1]), { headers: { "content-type": "image/jpeg" } });
				if (insta.hold) await insta.hold;
				if (insta.error === "down") throw new Error(`connect failed ${url}`);
				if (insta.error) return json({ error: { code: insta.error, error_subcode: insta.subcode, message: url } }, 400);
				if (u.pathname === "/me") return json(insta.me);
				if (u.pathname === "/v21.0/me/accounts") {
					const from = Number(u.searchParams.get("after") ?? 0);
					return json({ data: insta.pages.slice(from, from + 2), paging: insta.pages.length > from + 2 ? { next: "https://graph.facebook.com/next", cursors: { after: String(from + 2) } } : {} });
				}
				assert.match(u.pathname, u.hostname === "graph.facebook.com" ? /^\/v21\.0\/\d+\/media$/ : /^\/(me\/media|refresh_access_token)$/);
				if (u.pathname === "/refresh_access_token") return json({ access_token: `${TOKEN}renewed`, expires_in: 5_184_000 });
				const limit = Number(u.searchParams.get("limit"));
				const newest = [...insta.posts].sort((a, b) => b.timestamp.localeCompare(a.timestamp));
				return json({ data: newest.slice(0, limit), paging: newest.length > limit ? { next: "https://graph.instagram.com/next" } : {} });
			},
		},
		media: {
			async upload(filename) { const mediaId = `m${++id}`; media.set(mediaId, { filename, width: 720, height: 1280 }); return { mediaId, storageKey: `${mediaId}.jpg`, url: "" }; },
			get: async (key) => media.get(key) ?? null,
			delete: async (key) => media.delete(key),
		},
		content: {
			async create(_c, data) { const item = { id: `e${++id}`, status: "draft", data, _rev: "1" }; entries.set(item.id, item); return item; },
			get: async (_c, key) => entries.get(key) ?? null,
			getVersioned: async (_c, key) => (entries.has(key) ? { item: entries.get(key), _rev: entries.get(key)._rev } : null),
			async publish(_c, key, { _rev }) { const item = entries.get(key); assert.equal(_rev, item._rev); item.status = "published"; return item; },
			async unpublish(_c, key, { _rev }) { const item = entries.get(key); assert.equal(_rev, item._rev); item.status = "draft"; return item; },
			list: async (c) => ({ items: c === "pages" ? pages : [...entries.values()], hasMore: false }),
			update: async (_c, key, data) => Object.assign(entries.get(key).data, data) && entries.get(key),
			delete: async (_c, key) => entries.delete(key),
		},
		kv: {
			get: async (key) => structuredClone(kv.get(key)) ?? null,
			set: async (key, value) => void kv.set(key, structuredClone(value)),
			delete: async (key) => kv.delete(key),
			getVersioned: async (key) => (kv.has(key) ? { value: kv.get(key), revision: revisions.get(key) } : null),
			async compareAndSet(key, expected, value) {
				if ((kv.has(key) ? revisions.get(key) : null) !== expected) return { applied: false };
				const revision = `r${++id}`; kv.set(key, value); revisions.set(key, revision); return { applied: true, revision };
			},
			async compareAndDelete(key, expected) { return { applied: revisions.get(key) === expected && kv.delete(key) }; },
		},
		settings: { get: async (key) => secrets.get(key) ?? null, set: async (key, value) => void secrets.set(key, value), delete: async (key) => secrets.delete(key) },
		storage: { posts: { query: async () => ({ items: [...records].map(([key, data]) => ({ id: key, data })), hasMore: false }), put: async (key, data) => void records.set(key, data), delete: async (key) => records.delete(key) } },
		schema: { listCollections: async () => [{ slug: "pages" }, { slug: "instagram_posts" }], getCollection: async () => ({ fields }) },
		cron: { schedule: async (name, o) => void cron.set(name, o.schedule), cancel: async (name) => cron.delete(name) },
		log: { warn: (...a) => logged.push(a), error: (...a) => logged.push(a), info() {}, debug() {} },
	};
});
const start = () => connect(ctx, config, { token: TOKEN });
const titles = () => [...entries.values()].sort((a, b) => b.data.position - a.data.position).map((e) => e.data.title);
const byTitle = (title) => [...entries.values()].find((e) => e.data.title === title);

test("connecting copies the newest posts, published and in order", async () => {
	assert.deepEqual(await start(), { ok: true, added: 3, removed: 0, failed: 0, left: 0 });
	assert.deepEqual(titles(), ["Post 3", "Post 2", "Post 1"]);
	const e = byTitle("Post 3");
	assert.equal(e.status, "published");
	assert.equal(e.data.link, post(3).permalink);
	assert.equal(e.data.photo.width, 720);
	assert.match(cron.get("sync"), /^\d{1,2} \* \* \* \*$/);
	assert.equal((await status(ctx, config)).username, "salon");
});

test("a second run adds nothing, a new post is added", async () => {
	await start();
	assert.deepEqual(await sync(ctx, config), { ok: true, added: 0, removed: 0, failed: 0, left: 0 });
	insta.posts.push(post(4));
	assert.equal((await sync(ctx, config)).added, 1);
	assert.ok(byTitle("Post 4"));
});

test("copies already on the site are taken over, not doubled, and never removed", async () => {
	entries.set("old", { id: "old", status: "published", data: { title: "Mine", link: `https://www.instagram.com/reel/${code(2)}/`, position: 1 } });
	assert.equal((await start()).added, 2);
	insta.posts = insta.posts.filter((p) => p.id !== post(2).id);
	await sync(ctx, config);
	assert.ok(entries.has("old"));
	await disconnect(ctx, { removePhotos: true });
	assert.deepEqual([...entries.keys()], ["old"]);
	assert.deepEqual([...media.keys()], [entries.get("old").data.slides[0].photo.id], "its photo for the pop-up stays with it");
});

test("what the owner retitles, hides or deletes stays that way", async () => {
	await start();
	byTitle("Post 1").data.title = "Better";
	byTitle("Post 2").status = "draft";
	entries.delete(byTitle("Post 3").id);
	await sync(ctx, config);
	assert.equal(entries.size, 2);
	assert.ok(byTitle("Better"));
	assert.equal(byTitle("Post 2").status, "draft");
});

test("a post deleted on Instagram leaves the site, with its photo", async () => {
	await start();
	insta.posts = insta.posts.filter((p) => p.id !== post(2).id);
	assert.equal((await sync(ctx, config)).removed, 1);
	assert.equal(byTitle("Post 2"), undefined);
	assert.equal(media.size, 2);
});

test("only the newest posts are kept", async () => {
	await start();
	insta.posts.push(post(4), post(5), post(6), post(7));
	await sync(ctx, config);
	assert.equal(entries.size, config.keep);
	assert.equal(byTitle("Post 1"), undefined);
});

test("an error or an empty answer never clears the feed", async () => {
	await start();
	const all = insta.posts;
	insta.posts = [];
	await sync(ctx, config);
	insta.posts = all;
	for (const error of [4, "down"]) {
		insta.error = error;
		assert.equal((await sync(ctx, config)).ok, false);
	}
	assert.equal(entries.size, 3);
	assert.equal((await status(ctx, config)).problem, "retry");
	insta.error = null;
	await sync(ctx, config);
	assert.equal((await status(ctx, config)).problem, null);
});

test("a withdrawn connection asks to reconnect and is retried once a day only", async () => {
	await start();
	insta.error = 190;
	await sync(ctx, config);
	assert.equal((await status(ctx, config)).problem, "reconnect");
	const before = asked.length;
	await runScheduled(ctx, config);
	assert.equal(asked.length, before);
	kv.set("state", { ...kv.get("state"), lastTry: Date.now() - 2 * DAY });
	await runScheduled(ctx, config);
	assert.ok(asked.length > before);
	assert.equal(entries.size, 3);
});

test("the token is renewed after a week, and a failed renewal does not stop the feed", async () => {
	await start();
	await sync(ctx, config);
	assert.ok(!asked.some((u) => u.includes("refresh_access_token")));
	kv.set("state", { ...kv.get("state"), renewed: Date.now() - 8 * DAY });
	await runScheduled(ctx, config);
	assert.equal(secrets.get("token"), `${TOKEN}renewed`);
	assert.ok(Date.now() - kv.get("state").renewed < 5000);
});

test("a photo that fails is tried again and leaves nothing half made", async () => {
	insta.brokenPhoto = "/2.jpg";
	assert.deepEqual(await start(), { ok: true, added: 2, removed: 0, failed: 1, left: 0 });
	assert.equal(media.size, 2);
	insta.brokenPhoto = null;
	const publish = ctx.content.publish;
	ctx.content.publish = async () => { throw new Error("no"); };
	assert.equal((await sync(ctx, config)).failed, 1);
	assert.deepEqual([entries.size, media.size, records.size], [2, 2, 2]);
	ctx.content.publish = publish;
	assert.equal((await sync(ctx, config)).added, 1);
});

test("two runs at once do not add a post twice", async () => {
	await start();
	insta.posts.push(post(4));
	let release;
	insta.hold = new Promise((r) => { release = r; });
	const first = sync(ctx, config);
	const second = await sync(ctx, config);
	assert.equal(second.ok, false);
	release();
	assert.equal((await first).added, 1);
	assert.equal(entries.size, 4);
});

test("another account is refused while one is connected, and never costs the owner posts", async () => {
	await start();
	insta.me = { user_id: "2", username: "other" };
	insta.posts = [post(9)];
	const refused = await connect(ctx, config, { token: `${TOKEN}other` });
	assert.match(refused.message, /connected to @salon\. Disconnect it/);
	assert.equal(secrets.get("token"), TOKEN);
	await disconnect(ctx, {});
	assert.equal((await start()).added, 1);
	await sync(ctx, config);
	assert.deepEqual(titles(), ["Post 9", "Post 3", "Post 2", "Post 1"]);
	assert.equal(media.size, 4);
});

const viaFacebook = (account) => connect(ctx, config, { token: FB, account });

test("a Facebook login with one Instagram account connects at once and renews through wpzoom.com", async () => {
	assert.deepEqual(await viaFacebook(), { ok: true, added: 3, removed: 0, failed: 0, left: 0 });
	assert.ok(asked.some((u) => u.startsWith("https://graph.facebook.com/v21.0/1/media?")));
	assert.equal((await status(ctx, config)).via, "facebook");
	assert.ok(!JSON.stringify([...kv]).includes("salon.jpg"), "the picture's address expires, so it is not kept");
	kv.set("state", { ...kv.get("state"), renewed: Date.now() - 8 * DAY });
	await runScheduled(ctx, config);
	assert.equal(secrets.get("token"), `${FB}renewed`);
});

test("a Facebook login with several accounts asks which one, across all its Pages", async () => {
	insta.pages.push({ id: "p2" }, { id: "p3", instagram_business_account: { id: "7", username: "cafe" } });
	const asks = await viaFacebook();
	assert.deepEqual(asks.choose.map((a) => a.username), ["salon", "cafe"]);
	assert.deepEqual(asks.choose.map((a) => a.picture), ["https://scontent.cdninstagram.com/salon.jpg", undefined]);
	assert.deepEqual([secrets.size, entries.size, cron.size], [0, 0, 0]);
	assert.ok((await viaFacebook("99")).choose);
	assert.equal((await viaFacebook("7")).added, 3);
	assert.equal((await status(ctx, config)).username, "cafe");
	// Connecting again picks the same account without asking.
	assert.equal((await viaFacebook()).added, 0);
	assert.equal((await status(ctx, config)).username, "cafe");
	insta.pages = insta.pages.slice(0, 2);
	assert.match((await viaFacebook()).message, /connected to @cafe\. Disconnect it/);
	insta.pages = [{ id: "p0" }];
	assert.match((await viaFacebook()).message, /linked to a Facebook Page/);
});

test("changing between Instagram and Facebook neither doubles nor removes posts", async () => {
	await start();
	entries.delete(byTitle("Post 2").id);
	// Meta may number the same posts differently for its two apps.
	insta.posts = insta.posts.map((p) => ({ ...p, id: `fb-${p.id}` }));
	assert.deepEqual(await viaFacebook(), { ok: true, added: 0, removed: 0, failed: 0, left: 0 });
	await disconnect(ctx, {});
	assert.deepEqual(await start(), { ok: true, added: 0, removed: 0, failed: 0, left: 0 });
	assert.deepEqual(titles(), ["Post 3", "Post 1"]);
});

test("records of the first version are carried over, whichever way the account is connected", async () => {
	for (const again of [start, viaFacebook]) {
		if (again === viaFacebook) insta.posts = insta.posts.map((p) => ({ ...p, id: `fb-${p.id}` }));
		else {
			await start();
			byTitle("Post 1").status = "draft";
		}
		const now = [...records];
		records.clear();
		now.forEach(([, post], i) => records.set(`1785000000000000${i + 1}`, post));
		assert.deepEqual(await again(), { ok: true, added: 0, removed: 0, failed: 0, left: 0 });
		assert.deepEqual([...records].sort(), now.sort());
		assert.deepEqual([entries.size, media.size, byTitle("Post 1").status], [3, 3, "draft"]);
	}
});

test("a move of old records that stopped half way costs no post", async () => {
	await start();
	const [key, kept] = [...records][0];
	records.set(post(1).id, kept);
	assert.deepEqual(await sync(ctx, config), { ok: true, added: 0, removed: 0, failed: 0, left: 0 });
	assert.deepEqual([records.size, records.get(key), entries.size, media.size], [3, kept, 3, 3]);
});

test("a changed link on the site does not bring the post back twice", async () => {
	await start();
	byTitle("Post 1").data.link = post(4).permalink;
	insta.posts.push(post(4));
	assert.deepEqual(await sync(ctx, config), { ok: true, added: 0, removed: 0, failed: 0, left: 0 });
	assert.equal(entries.size, 3);
});

test("a permission taken away on Facebook asks to reconnect", async () => {
	await viaFacebook();
	for (const [code, subcode] of [[10], [200], [100, 33], [190]]) {
		Object.assign(insta, { error: code, subcode });
		await sync(ctx, config);
		assert.equal((await status(ctx, config)).problem, "reconnect");
	}
	Object.assign(insta, { error: 100, subcode: undefined });
	await sync(ctx, config);
	assert.equal((await status(ctx, config)).problem, "retry");
	assert.equal(entries.size, 3);
	assert.ok(!JSON.stringify([logged, await status(ctx, config), [...kv]]).includes(FB));
});

test("a photo the owner also uses on a page is kept", async () => {
	await start();
	const used = byTitle("Post 1").data.photo.id;
	pages.push({ id: "home", data: { sections: [{ image: { id: used } }] } });
	insta.posts = [post(3)];
	assert.equal((await sync(ctx, config)).removed, 2);
	assert.ok(media.has(used));
	assert.equal(media.size, 2);
});

test("a run that takes too long stops adding, and the next one finishes", async (t) => {
	t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
	const upload = ctx.media.upload;
	ctx.media.upload = (...a) => { t.mock.timers.tick(6 * 60_000); return upload(...a); };
	assert.deepEqual(await start(), { ok: true, added: 1, removed: 0, failed: 0, left: 3 });
	ctx.media.upload = upload;
	assert.equal((await sync(ctx, config)).added, 2);
});

test("a wrong token changes nothing, and the token is never logged or shown", async () => {
	assert.equal((await connect(ctx, config, { token: "x" })).ok, false);
	assert.equal((await connect(ctx, config, null)).ok, false);
	insta.error = 190;
	const refused = await start();
	assert.equal(refused.ok, false);
	assert.equal(secrets.size, 0);
	insta.error = null;
	insta.brokenPhoto = "/1.jpg";
	await start();
	insta.error = "down";
	const failed = await sync(ctx, config);
	const seen = JSON.stringify([refused, failed, logged, await status(ctx, config), [...kv]]);
	assert.ok(!seen.includes(TOKEN));
});

test("disconnecting forgets the token and can keep the posts", async () => {
	await start();
	await disconnect(ctx, {});
	assert.ok(!secrets.has("token"));
	assert.equal(secrets.get("username"), "salon", "the feed stays, so its button does too");
	assert.equal(cron.size, 0);
	assert.equal(entries.size, 3);
	assert.equal((await sync(ctx, config)).ok, false);
	assert.equal((await start()).added, 0);
});

test("a post is hidden and shown again on the Instagram page, and a run leaves it alone", async () => {
	await start();
	const { id } = byTitle("Post 2");
	const shown = async () => (await status(ctx, config)).feed.map((p) => [p.title, p.hidden]);
	assert.deepEqual(await hide(ctx, { id, hidden: true }), { ok: true });
	assert.deepEqual(await hide(ctx, { id, hidden: true }), { ok: true });
	await sync(ctx, config);
	assert.deepEqual(await shown(), [["Post 3", false], ["Post 2", true], ["Post 1", false]]);
	await hide(ctx, { id, hidden: false });
	assert.deepEqual(await shown(), [["Post 3", false], ["Post 2", false], ["Post 1", false]]);
	assert.equal((await hide(ctx, { id: "gone", hidden: true })).ok, false);
	assert.equal((await hide(ctx, { id })).ok, false);
	assert.equal((await status(ctx, config)).feed[0].file, byTitle("Post 3").data.photo.meta.storageKey);
});

test("the feed's settings are kept, and never out of range", async () => {
	const settings = async () => { const { columns, posts } = await status(ctx, config); return [columns, posts]; };
	assert.deepEqual(await settings(), [3, 5]);
	await save(ctx, config, { columns: "4", posts: "2" });
	assert.deepEqual(await settings(), [4, 2]);
	await save(ctx, config, { columns: 40, posts: 99 });
	assert.deepEqual(await settings(), [3, 5]);
	await save(ctx, config, null);
	assert.deepEqual(await settings(), [3, 5]);
	assert.equal((await status(ctx, config)).click, "popup");
	await save(ctx, config, { click: "instagram" });
	assert.equal((await status(ctx, config)).click, "instagram");
});

test("one place on the site can ask for something else than the settings", () => {
	assert.equal(pick("columns", "4", 3), 4);
	for (const nothing of ["Same as the Instagram page", "same", "", null, undefined, 0, "x"]) assert.equal(pick("columns", nothing, 5), 5);
	assert.equal(pick("posts", null, undefined), 9);
	assert.deepEqual([{ position: 1 }, { position: 3 }, {}, { position: 2 }].sort(newestFirst).map((p) => p.position), [undefined, 3, 2, 1]);
});

const CDN = "https://scontent.cdninstagram.com";
const video = (n) => ({ media_type: "VIDEO", media_url: `${CDN}/${n}.mp4`, thumbnail_url: `${CDN}/${n}-cover.jpg` });
const album = (...parts) => ({ media_type: "CAROUSEL_ALBUM", children: { data: parts } });

test("the pop-up gets the whole caption, every photo of an album and the videos", async () => {
	const long = `${"word ".repeat(60)}\n\n#tag`;
	insta.posts = [post(1, { caption: long }), post(2, video("v")), post(3, album({ media_type: "IMAGE", media_url: `${CDN}/a.jpg` }, video("b")))];
	await start();
	const one = byTitle(long.slice(0, 90).trim());
	assert.equal(one.data.caption, long);
	assert.deepEqual(one.data.slides, [{ photo: one.data.photo }]);
	const two = byTitle("Post 2").data;
	assert.equal(two.slides.length, 1);
	assert.equal(two.slides[0].photo, two.photo, "the cover is not saved twice");
	assert.match(media.get(two.slides[0].video.id).filename, /\.mp4$/);
	const three = byTitle("Post 3");
	assert.deepEqual(three.data.slides.map((s) => !!s.video), [false, true]);
	assert.equal(three.status, "published");
	assert.equal(media.size, 6);
	const before = asked.length;
	await sync(ctx, config);
	assert.equal(asked.length, before + 1, "nothing is copied again");
	insta.posts = [post(1)];
	await sync(ctx, config);
	assert.equal(media.size, 1, "a post's files go with it");
});

test("a video Instagram keeps to itself, or a huge one, is marked and not asked for again", async () => {
	insta.posts = [post(1, { ...video("x"), media_url: undefined })];
	await start();
	assert.equal(byTitle("Post 1").data.slides[0].video, null);
	insta.size = 40 * 1024 * 1024 + 1;
	insta.posts.push(post(2, video("y")));
	await sync(ctx, config);
	assert.equal(byTitle("Post 2").data.slides[0].video, null);
	const before = asked.length;
	await sync(ctx, config);
	assert.equal(asked.length, before + 1);
});

test("a file that fails is tried again a few times, and leaves nothing behind", async () => {
	insta.posts = [post(1, album({ media_type: "IMAGE", media_url: `${CDN}/a.jpg` }, { media_type: "IMAGE", media_url: `${CDN}/b.jpg` }, { media_type: "IMAGE", media_url: `${CDN}/c.jpg` }))];
	Object.assign(insta, { brokenPhoto: "/c.jpg", brokenWith: 503 });
	assert.equal((await start()).added, 1, "the post itself is on the site");
	assert.deepEqual([media.size, byTitle("Post 1").data.slides], [1, undefined]);
	insta.brokenPhoto = null;
	await sync(ctx, config);
	assert.equal(byTitle("Post 1").data.slides.length, 3);
	insta.posts.push(post(2, album({ media_type: "IMAGE", media_url: `${CDN}/a.jpg` }, { media_type: "IMAGE", media_url: `${CDN}/c.jpg` })));
	insta.brokenPhoto = "/c.jpg";
	for (let i = 0; i < 8; i++) await sync(ctx, config);
	assert.equal(byTitle("Post 2").data.slides, undefined, "rounds in one hour are one try");
	for (let i = 0; i < 3; i++) await nextHour();
	assert.equal(byTitle("Post 2").data.slides, undefined);
	await nextHour();
	const { caption, slides } = byTitle("Post 2").data;
	assert.deepEqual([caption, slides.length], ["Post 2", 1], "the last try saves what it can get");
	const before = asked.length;
	await sync(ctx, config);
	assert.equal(asked.length, before + 1, "it stops asking");
});

test("a video over EmDash's limit comes in parts and is put together whole", async () => {
	insta.size = 15 * 1024 * 1024;
	insta.posts = [post(1, video("v"))];
	let saved;
	const { upload } = ctx.media;
	ctx.media.upload = async (name, type, bytes) => { if (type === "video/mp4") saved = new Uint8Array(bytes); return upload(name, type, bytes); };
	await start();
	const first = 7 * 1024 * 1024;
	assert.deepEqual([saved.length, saved[0], saved[first - 1], saved[first], saved.at(-1)], [insta.size, 2, 2, 3, 3]);
	assert.equal(asked.filter((u) => u.endsWith("/v.mp4")).length, 3);
});

test("a video whose server sends more than it said is not saved", async () => {
	insta.size = 15 * 1024 * 1024;
	insta.posts = [post(1, video("v"))];
	const { fetch } = ctx.http;
	ctx.http.fetch = async (url, init) => {
		const res = await fetch(url, init);
		if (!url.endsWith("/v.mp4") || init.headers.Range.startsWith("bytes=0-")) return res;
		return new Response(new Uint8Array(9 * 1024 * 1024), { status: 206, headers: res.headers });
	};
	await start();
	assert.equal(byTitle("Post 1").data.slides, undefined);
	assert.equal(media.size, 1, "only the cover");
	assert.match(JSON.stringify(logged), /sent more than it said/);
});

test("a refused video is asked for again, and after the last try is one to watch on Instagram", async () => {
	insta.posts = [post(1, video("v"))];
	Object.assign(insta, { brokenPhoto: "/v.mp4", brokenWith: 403 });
	await start();
	assert.equal(byTitle("Post 1").data.slides, undefined);
	insta.brokenPhoto = null;
	await sync(ctx, config);
	assert.ok(byTitle("Post 1").data.slides[0].video);
	insta.posts.push(post(2, video("w")));
	insta.brokenPhoto = "/w.mp4";
	for (let i = 0; i < 5; i++) await nextHour();
	assert.equal(byTitle("Post 2").data.slides[0].video, null);
});

test("files the entry already shows stay when publishing fails, and still go with the post", async () => {
	insta.posts = [post(1, video("v")), post(2)];
	const { publish, update } = ctx.content;
	let saved = false;
	ctx.content.update = async (...a) => { saved = true; return update(...a); };
	ctx.content.publish = async (...a) => { if (saved) throw new Error("conflict"); return publish(...a); };
	await start();
	const id = byTitle("Post 1").data.slides[0].video.id;
	assert.ok(media.has(id));
	Object.assign(ctx.content, { publish, update });
	await sync(ctx, config);
	assert.ok(media.has(id));
	assert.ok([...records.values()].every((r) => r.complete));
	insta.posts = [post(2)];
	await sync(ctx, config);
	assert.ok(!media.has(id));
});

test("a post hidden while its video is copied stays hidden, and one the owner deleted stays gone", async () => {
	insta.posts = [post(1, video("v"))];
	const { update } = ctx.content;
	ctx.content.update = async (c, id, data) => { entries.get(id).status = "draft"; return update(c, id, data); };
	await start();
	assert.equal(byTitle("Post 1").status, "draft");
	assert.equal(byTitle("Post 1").data.slides.length, 1);
	entries.clear();
	for (const [key, r] of records) records.set(key, { ...r, complete: undefined });
	await sync(ctx, config);
	assert.equal(entries.size, 0);
});

test("posts from before the plugin get their own copy, and a site without the fields works as before", async () => {
	entries.set("old", { id: "old", status: "published", _rev: "1", data: { title: "Mine", photo: { id: "small" }, link: post(2).permalink, position: 5 } });
	await start();
	const { data } = entries.get("old");
	assert.deepEqual([data.title, data.photo.id, data.caption], ["Mine", "small", "Post 2"]);
	assert.notEqual(data.slides[0].photo.id, "small");
	fields = fields.slice(0, 4);
	insta.posts.push(post(4, video("v")));
	assert.deepEqual(await sync(ctx, config), { ok: true, added: 1, removed: 0, failed: 0, left: 0 });
	assert.equal(byTitle("Post 4").data.slides, undefined);
});

test("a short run says how many posts are left", async () => {
	insta.posts = [post(1, video("v")), post(2, video("w"))];
	assert.equal((await connect(ctx, config, { token: TOKEN }, -1)).left, 2);
	assert.deepEqual(await sync(ctx, config), { ok: true, added: 2, removed: 0, failed: 0, left: 0 });
});

test("post addresses, covers and dates", () => {
	for (const path of ["p", "reel", "reels", "tv", "salon/reel"]) assert.equal(shortcode(`https://www.instagram.com/${path}/DgMo7l2u8rA/?x=1`), "DgMo7l2u8rA");
	assert.equal(shortcode("https://example.com/p/DgMo7l2u8rA/"), undefined);
	assert.equal(position("DgMo7l2u8rA", 0), 481460450);
	assert.equal(position("DgMo7l2u8rA", 0), position("short", (481460450 + 1_314_220_021) * 1000));
	assert.ok(position("3XCUzoGLhX", Date.parse("2015-06-01")) < position("DgMo7l2u8rA", 0));
	assert.equal(picture({ media_type: "VIDEO", media_url: "v.mp4", thumbnail_url: "t.jpg" }), "t.jpg");
	assert.equal(picture({ media_type: "CAROUSEL_ALBUM", media_url: "a.jpg", children: { data: [{ media_type: "VIDEO", media_url: "v.mp4", thumbnail_url: "c.jpg" }] } }), "c.jpg");
	assert.equal(picture({ media_type: "VIDEO", media_url: "v.mp4" }), undefined);
});

test("before the hidden list exists, the Instagram page opens and says so", async () => {
	ctx.schema.getCollection = async () => null;
	ctx.content.list = async () => { throw new Error("no such table"); };
	const { list, feed, connected } = await status(ctx, config);
	assert.deepEqual([list, feed, connected], [{ slug: "instagram_posts", fields: null }, [], false]);
});

test("the site can name the list itself, and every copy of the code uses that name", async () => {
	const { collection } = await import("../src/feed.ts?another-copy");
	useCollection("photos");
	assert.equal(collection(), "photos");
	assert.equal((await status(ctx, config)).list.slug, "photos");
	useCollection();
	assert.equal(collection(), "instagram_posts");
});

test("after someone deleted the whole list, disconnecting works and connecting brings the posts back", async () => {
	await start();
	const schema = ctx.schema.getCollection;
	const files = media.size;
	entries.clear();
	ctx.schema.getCollection = async () => null;
	ctx.content.delete = async () => { throw new Error("no such table"); };
	assert.deepEqual(await disconnect(ctx, { removePhotos: true }), { ok: true, removed: 3 });
	assert.deepEqual([files > 0, media.size, records.size], [true, 0, 0]);

	ctx.schema.getCollection = schema;
	await start();
	entries.clear();
	assert.equal((await connect(ctx, config, { token: TOKEN })).added, 0);
	ctx.schema.getCollection = async () => null;
	kv.set("lock", Date.now() + 60_000);
	assert.equal((await forget(ctx)).ok, false);
	kv.delete("lock");
	assert.equal((await forget(ctx)).ok, true);
	ctx.schema.getCollection = schema;
	assert.equal((await connect(ctx, config, { token: TOKEN })).added, 3);
	assert.equal((await forget(ctx)).ok, true);
	assert.equal(records.size, 3);
});

test("a list of the site's own with the same name is left alone", async () => {
	await start();
	const before = [entries.size, media.size, records.size];
	fields = ["title", "content", "excerpt"].map((slug) => ({ slug }));
	const [id] = entries.keys();
	assert.deepEqual((await status(ctx, config)).feed, []);
	for (const answer of [await connect(ctx, config, { token: TOKEN }), await sync(ctx, config), await hide(ctx, { id, hidden: true })]) {
		assert.equal(answer.ok, false);
		assert.match(answer.message, /for something else/);
	}
	assert.deepEqual([entries.size, media.size, records.size], before);
	assert.equal(entries.get(id).status, "published");

	// One with everything the plugin needs is fine, whatever else it has.
	fields = ["title", "photo", "link", "position", "caption", "slides", "note"].map((slug) => ({ slug }));
	assert.equal((await sync(ctx, config)).ok, true);
});
