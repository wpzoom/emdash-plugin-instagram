import { Banner } from "@cloudflare/kumo/components/banner";
import { Button } from "@cloudflare/kumo/components/button";
import { Checkbox } from "@cloudflare/kumo/components/checkbox";
import { Input } from "@cloudflare/kumo/components/input";
import { Loader } from "@cloudflare/kumo/components/loader";
import { Select } from "@cloudflare/kumo/components/select";
import { apiFetch, parseApiResponse } from "emdash/plugin-utils";
import { useEffect, useRef, useState } from "react";
import { COLUMNS, FIELDS, isOthers, LIST } from "../feed.ts";

type Via = "instagram" | "facebook";

/** WPZOOM's two apps at Meta. People sign in there, and wpzoom.com hands the token back to this page. */
const SIGN_IN: Record<Via, { page: string; params: Record<string, string> }> = {
	instagram: {
		page: "https://www.instagram.com/oauth/authorize",
		params: { client_id: "843146171317648", enable_fb_login: "0", redirect_uri: "https://wpzoom.com/instagram-business-auth/", scope: "instagram_business_basic" },
	},
	facebook: {
		page: "https://www.facebook.com/dialog/oauth",
		// business_management is what makes Facebook list Pages that belong to a business.
		params: { client_id: "990903199151440", redirect_uri: "https://www.wpzoom.com/graph-auth/", scope: "instagram_basic,pages_show_list,business_management" },
	},
};
const NONCE = "emdash-instagram-connect";

interface Post {
	id: string;
	title: string;
	/** Name of the picture's file on this site, or the full address of one kept elsewhere. */
	file: string | null;
	src: string | null;
	hidden: boolean;
}
interface Status {
	/** Fields are null when the site does not have the list yet. */
	list: { slug: string; fields: string[] | null };
	connected: boolean;
	via: Via;
	username: string | null;
	lastSync: number | null;
	problem: "reconnect" | "retry" | null;
	message: string | null;
	feed: Post[];
	columns: number;
	posts: number;
	click: "popup" | "instagram";
	/** How many posts the site keeps, so also the most a feed can show. */
	keep: number;
}
interface Account {
	id: string;
	username: string;
	name?: string;
	picture?: string;
}
interface Result {
	ok: boolean;
	/** The Facebook login has several accounts, and the owner has to pick one. */
	choose?: Account[];
	message?: string;
	added?: number;
	removed?: number;
	failed?: number;
	/** Posts whose album or video is still to be copied. */
	left?: number;
}

const api = () => `${location.pathname.split("/_emdash/")[0]}/_emdash/api`;

async function call<T>(route: string, body?: unknown): Promise<T> {
	const res = await apiFetch(`${api()}/plugins/instagram/${route}`, {
		...(body !== undefined && { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
	});
	return parseApiResponse<T>(res, "The site did not answer. Try again.");
}

/** Makes the hidden list for the posts, or adds what it lacks. */
async function prepareList() {
	const { slug, fields } = (await call<Status>("status")).list;
	const post = async (path: string, body: unknown) =>
		parseApiResponse(
			await apiFetch(`${api()}/schema/collections${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
			"The list for the posts could not be created. Ask an administrator of the site to connect the account.",
		);
	const missing = FIELDS.filter((f) => !fields?.includes(f.slug));
	// Nothing is added to a list of the site's own. The server says why when it is asked to connect.
	if (fields && isOthers(fields)) return;
	if (!fields) {
		const { ok, message } = await call<Result>("forget", {});
		if (!ok) throw new Error(message);
		await post("", { slug, ...LIST });
	}
	// One after the other, because each one changes the same table.
	for (const field of missing) await post(`/${slug}/fields`, field);
}

function signInUrl(via: Via, state?: string) {
	const { page, params } = SIGN_IN[via];
	return `${page}?${new URLSearchParams({ ...params, response_type: "code", ...(state && { state }) })}`;
}

function startSignIn(via: Via) {
	// The answer is accepted only with the code this browser made up, so nobody
	// can connect their own account here by sending the owner a prepared link.
	const nonce = `n${crypto.randomUUID()}`;
	sessionStorage.setItem(NONCE, nonce);
	const back = `${location.origin}${location.pathname}?connect=${nonce}`;
	location.assign(signInUrl(via, btoa(encodeURIComponent(back))));
}

/** Reads the token out of the address, once, and takes it out of the browser's history. */
function takeAnswer(): { token?: string; error?: string } | null {
	const hash = new URLSearchParams(location.hash.slice(1));
	const token = hash.get("access_token") ?? hash.get("access_graph_token");
	if (!token) return null;
	const nonce = new URLSearchParams(location.search).get("connect");
	const expected = sessionStorage.getItem(NONCE);
	sessionStorage.removeItem(NONCE);
	history.replaceState(history.state, "", location.pathname);
	if (!expected || nonce !== expected) return { error: "This sign-in was not started from this page. Start again below." };
	return { token };
}

const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function summary({ added = 0, removed = 0, failed = 0 }: Result) {
	const parts = [
		added && `${count(added, "new post", "new posts")} added.`,
		removed && `${count(removed, "old post", "old posts")} removed.`,
		failed && `${count(failed, "post", "posts")} could not be copied. The site tries again within the hour.`,
	].filter(Boolean);
	return parts.join(" ") || "No new posts.";
}

const row = { display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" } as const;
const stack = { display: "grid", gap: 20, justifyItems: "start" } as const;

function Avatar({ account }: { account: Account }) {
	const [broken, setBroken] = useState(false);
	return (
		<span aria-hidden style={{ width: 48, height: 48, flex: "none", borderRadius: "50%", overflow: "hidden", display: "grid", placeItems: "center", fontSize: 18, background: "var(--color-kumo-fill)" }}>
			{account.picture && !broken ? (
				<img src={account.picture} alt="" referrerPolicy="no-referrer" onError={() => setBroken(true)} style={{ width: "100%", height: "100%", objectFit: "cover" }} />
			) : (
				(account.name || account.username).charAt(0).toUpperCase()
			)}
		</span>
	);
}

/** The accounts of a Facebook login, to pick one from. */
function Accounts({ accounts, picked, onPick }: { accounts: Account[]; picked?: string; onPick: (id: string) => void }) {
	return (
		<ul style={{ display: "grid", gap: 8, width: "100%", maxWidth: 440, margin: 0, padding: 0, listStyle: "none" }}>
			{accounts.map((a) => (
				<li key={a.id}>
					<Button
						disabled={!!picked}
						onClick={() => onPick(a.id)}
						style={{ width: "100%", height: "auto", padding: 12, gap: 14, justifyContent: "flex-start", textAlign: "start", ...(picked === a.id && { opacity: 1 }) }}
					>
						<Avatar account={a} />
						<span style={{ flex: 1, minWidth: 0, display: "grid", gap: 2 }}>
							<span style={{ fontSize: 15, fontWeight: 600, overflowWrap: "anywhere", whiteSpace: "normal" }}>{a.name || `@${a.username}`}</span>
							{a.name && <span style={{ fontWeight: 400, color: "var(--text-color-kumo-subtle)", overflowWrap: "anywhere", whiteSpace: "normal" }}>@{a.username}</span>}
						</span>
						{picked === a.id && <Loader size="sm" />}
					</Button>
				</li>
			))}
		</ul>
	);
}

const CLICK = { popup: "Opens it on the site", instagram: "Opens Instagram" };

/** How the feed looks on the site, the same for every place that does not ask for something else. */
function Settings({ status, onSaved, onError }: { status: Status; onSaved: () => void; onError: (error: unknown) => void }) {
	const [columns, setColumns] = useState(String(status.columns));
	const [posts, setPosts] = useState(String(status.posts));
	const [click, setClick] = useState(status.click);
	const [saving, setSaving] = useState(false);
	const changed = columns !== String(status.columns) || posts !== String(status.posts) || click !== status.click;
	return (
		<form
			style={{ ...row, alignItems: "end", gap: 12 }}
			onSubmit={async (event) => {
				event.preventDefault();
				setSaving(true);
				try {
					await call("save", { columns, posts, click });
					onSaved();
				} catch (error) {
					onError(error);
				} finally {
					setSaving(false);
				}
			}}
		>
			<Select label="Columns" value={columns} onValueChange={(value) => value && setColumns(value)} items={Object.fromEntries(COLUMNS.map((n) => [String(n), String(n)]))}>
				{COLUMNS.map((n) => <Select.Option key={n} value={String(n)}>{n}</Select.Option>)}
			</Select>
			<Input label="Number of posts" type="number" required min={1} max={status.keep} value={posts} onChange={(event) => setPosts(event.target.value)} />
			<Select label="A click on a post" value={click} onValueChange={(value) => value && setClick(value)} items={CLICK}>
				{Object.entries(CLICK).map(([value, label]) => <Select.Option key={value} value={value}>{label}</Select.Option>)}
			</Select>
			<Button type="submit" variant="primary" loading={saving} disabled={!changed || saving}>Save</Button>
		</form>
	);
}

function Thumbnail({ post, onHide }: { post: Post; onHide: (hidden: boolean) => Promise<void> }) {
	const [saving, setSaving] = useState(false);
	const src = post.src ?? (post.file && `${api()}/media/file/${encodeURIComponent(post.file)}`);
	return (
		<li style={{ display: "grid", gap: 6 }}>
			{src && <img src={src} alt={post.title} title={post.title} loading="lazy" style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 6, opacity: post.hidden ? 0.25 : 1 }} />}
			<Button
				size="sm"
				variant={post.hidden ? "primary" : "secondary"}
				aria-label={`${post.hidden ? "Show" : "Hide"}: ${post.title}`}
				loading={saving}
				disabled={saving}
				style={{ width: "100%", justifyContent: "center" }}
				onClick={async () => {
					setSaving(true);
					await onHide(!post.hidden);
					setSaving(false);
				}}
			>
				{post.hidden ? "Show" : "Hide"}
			</Button>
		</li>
	);
}

function InstagramPage() {
	const [status, setStatus] = useState<Status | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const [note, setNote] = useState<{ error: boolean; text: string } | null>(null);
	const [token, setToken] = useState("");
	const [left, setLeft] = useState(0);
	const [choice, setChoice] = useState<{ token: string; accounts: Account[]; picked?: string } | null>(null);
	const [leaving, setLeaving] = useState(false);
	const [removePhotos, setRemovePhotos] = useState(false);
	const started = useRef(false);

	const fail = (error: unknown) => setNote({ error: true, text: error instanceof Error ? error.message : "Something went wrong. Try again." });
	const refresh = () => call<Status>("status").then(setStatus).catch(fail);

	async function run(name: string, body: unknown, done: (r: Result) => string) {
		setBusy(name);
		setNote(null);
		try {
			if (name === "connect") await prepareList();
			const result = await call<Result>(name, body);
			setChoice(null);
			if (result.choose) return setChoice({ token: (body as { token: string }).token, accounts: result.choose });
			setNote({ error: !result.ok, text: result.ok ? done(result) : (result.message ?? "Something went wrong. Try again.") });
			if (result.ok) {
				setToken("");
				setLeaving(false);
				if (result.left) await finish(result.left);
			}
		} catch (error) {
			fail(error);
			setChoice((c) => c && { ...c, picked: undefined });
		} finally {
			await refresh();
			setBusy(null);
		}
	}

	/** Videos take a while, so they are copied in rounds. Whatever is left when the page is closed, the hourly check copies. */
	async function finish(todo: number) {
		await refresh();
		try {
			while (todo) {
				setLeft(todo);
				const { ok, left: rest = 0 } = await call<Result>("sync", {});
				if (!ok || rest >= todo) break;
				todo = rest;
			}
		} finally {
			setLeft(0);
		}
	}

	const connect = (value: string, account?: string) => run("connect", { token: value, account }, (r) => `Connected. ${summary(r)}`);

	useEffect(() => {
		if (started.current) return;
		started.current = true;
		const answer = takeAnswer();
		if (answer?.token) void connect(answer.token);
		else {
			if (answer?.error) setNote({ error: true, text: answer.error });
			void refresh();
		}
	}, []);

	return (
		<div style={{ ...stack, maxWidth: 800 }}>
			<h1 style={{ fontSize: 24, fontWeight: 600 }}>Instagram</h1>
			{note && <Banner variant={note.error ? "error" : "default"} description={note.text} role="status" />}
			{busy === "connect" && !left && <p>Connecting and copying the newest posts. This can take a minute.</p>}
			{left > 0 && <p role="status">Copying albums and videos, {count(left, "post", "posts")} to go. You can leave this page; the site does the rest within the hour.</p>}
			{choice && (
				<>
					{!choice.picked && <p>Which account should the site show?</p>}
					<Accounts
						accounts={choice.accounts}
						picked={choice.picked}
						onPick={(id) => {
							setChoice({ ...choice, picked: id });
							void connect(choice.token, id);
						}}
					/>
					{!choice.picked && <Button variant="ghost" onClick={() => setChoice(null)}>Cancel</Button>}
				</>
			)}
			{!status && !note && !busy && <p>Loading</p>}

			{status && !status.connected && !choice && busy !== "connect" && (
				<>
					<p>Connect an Instagram account and its newest posts appear in the Instagram feed on the site. New posts are added within the hour.</p>
					<p>The account has to be a Business or Creator account. You can switch for free in the Instagram app, under Settings, Account type and tools.</p>
					<div style={row}>
						<Button variant="primary" onClick={() => startSignIn("facebook")}>Connect with Facebook</Button>
						<Button variant="primary" onClick={() => startSignIn("instagram")}>Connect with Instagram</Button>
					</div>
					<p>Use Facebook if you manage the account through a Facebook Page. Use Instagram if you have the account's own login. The site shows the same posts either way.</p>
					<details>
						<summary style={{ cursor: "pointer" }}>Connect with a token instead</summary>
						<div style={{ ...stack, gap: 12, marginTop: 12 }}>
							<p>
								Use this if you are not brought back here. Get a token with{" "}
								<a href={signInUrl("facebook")} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>Facebook</a> or{" "}
								<a href={signInUrl("instagram")} target="_blank" rel="noreferrer" style={{ textDecoration: "underline" }}>Instagram</a>, copy it and paste it below.
							</p>
							<form
								style={row}
								onSubmit={(event) => {
									event.preventDefault();
									void connect(token.trim());
								}}
							>
								<Input type="password" autoComplete="off" aria-label="Access token" value={token} onChange={(event) => setToken(event.target.value)} />
								<Button type="submit" disabled={!token.trim() || !!busy}>Connect</Button>
							</form>
						</div>
					</details>
				</>
			)}

			{status?.connected && (
				<>
					{status.problem && (
						<Banner
							variant={status.problem === "reconnect" ? "error" : "alert"}
							title={status.problem === "reconnect" ? "Connect the account again" : "The last check did not work"}
							description={
								status.problem === "reconnect"
									? `${status.via === "facebook" ? "Facebook" : "Instagram"} no longer accepts the connection. The posts already on the site stay.`
									: `${status.message ?? ""} The posts already on the site stay, and the site tries again within the hour.`
							}
						/>
					)}
					<div>
						<p>
							Connected to{" "}
							<a href={`https://www.instagram.com/${status.username}/`} target="_blank" rel="noreferrer" style={{ fontWeight: 600, textDecoration: "underline" }}>@{status.username}</a>{" "}
							through {status.via === "facebook" ? "Facebook" : "Instagram"}
						</p>
						<p>{status.lastSync ? `Last checked ${when(status.lastSync)}.` : "Not checked yet."}</p>
						{status.problem !== "reconnect" && <p>The connection renews itself every week.{status.via === "facebook" && " Facebook may still ask you to connect again from time to time."}</p>}
					</div>
					<div style={row}>
						{status.problem === "reconnect" ? (
							<Button variant="primary" onClick={() => startSignIn(status.via)}>Connect again</Button>
						) : (
							<Button variant="primary" loading={busy === "sync"} disabled={!!busy} onClick={() => run("sync", {}, summary)}>Check now</Button>
						)}
						{!leaving && <Button disabled={!!busy} onClick={() => setLeaving(true)}>Disconnect</Button>}
					</div>
					{leaving && (
						<div style={{ ...stack, gap: 12 }}>
							<p>The site stops adding new posts and forgets the connection.</p>
							<Checkbox
								label="Also remove the posts this plugin added"
								checked={removePhotos}
								onCheckedChange={(checked) => setRemovePhotos(checked === true)}
							/>
							<div style={row}>
								<Button
									variant="destructive"
									loading={busy === "disconnect"}
									disabled={!!busy}
									onClick={() => run("disconnect", { removePhotos }, () => (removePhotos ? "Disconnected. The posts this plugin added were removed." : "Disconnected. The posts stay on the site."))}
								>
									Disconnect
								</Button>
								<Button disabled={!!busy} onClick={() => setLeaving(false)}>Cancel</Button>
							</div>
						</div>
					)}
				</>
			)}

			{!!status?.feed.length && (
				<>
					<div style={{ ...stack, gap: 12, marginTop: 12 }}>
						<h2 style={{ fontSize: 18, fontWeight: 600 }}>Feed</h2>
						<Settings
							status={status}
							onSaved={() => {
								setNote({ error: false, text: "Saved." });
								void refresh();
							}}
							onError={fail}
						/>
						<p>To show the feed, type / in a text or in a Content Block widget and choose Instagram feed.</p>
					</div>
					<div style={{ ...stack, gap: 12, width: "100%", marginTop: 12 }}>
						<h2 style={{ fontSize: 18, fontWeight: 600 }}>Posts</h2>
						<p>Newest first. The site shows the first {status.posts} that are not hidden.</p>
						<ul style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(116px, 1fr))", gap: 14, width: "100%", margin: 0, padding: 0, listStyle: "none" }}>
							{status.feed.map((post) => (
								<Thumbnail
									key={post.id}
									post={post}
									onHide={async (hidden) => {
										setNote(null);
										try {
											const result = await call<Result>("hide", { id: post.id, hidden });
											if (!result.ok) setNote({ error: true, text: result.message ?? "Something went wrong. Try again." });
										} catch (error) {
											fail(error);
										}
										await refresh();
									}}
								/>
							))}
						</ul>
					</div>
				</>
			)}
		</div>
	);
}

export const pages = { "/": InstagramPage };
