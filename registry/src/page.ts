/** The Instagram page in the admin. */
import type { BlockInteraction, BlockResponse } from "@emdash-cms/blocks/server";
import { embed } from "./embed.ts";
import { choose, connect, disconnect, getState, sync, type Ctx, type Result, type State } from "./feed.ts";

type Block = BlockResponse["blocks"][number];

const signIn = (page: string, params: Record<string, string>) => ({ kind: "external" as const, url: `${page}?${new URLSearchParams({ ...params, response_type: "code" })}` });
/** WPZOOM's Meta apps, the same as in the WordPress plugin. After signing in, wpzoom.com shows the token. */
const FACEBOOK = signIn("https://www.facebook.com/dialog/oauth", {
	client_id: "990903199151440",
	redirect_uri: "https://www.wpzoom.com/graph-auth/",
	// business_management is what makes Facebook list Pages that belong to a business.
	scope: "instagram_basic,pages_show_list,business_management",
});
const INSTAGRAM = signIn("https://www.instagram.com/oauth/authorize", {
	client_id: "843146171317648",
	enable_fb_login: "0",
	redirect_uri: "https://wpzoom.com/instagram-business-auth/",
	scope: "instagram_business_basic",
});

function ago(time: number) {
	const minutes = Math.floor((Date.now() - time) / 60_000);
	if (minutes < 1) return "just now";
	const [n, unit] = minutes < 60 ? [minutes, "minute"] : minutes < 1440 ? [Math.floor(minutes / 60), "hour"] : [Math.floor(minutes / 1440), "day"];
	return `${n} ${unit}${n === 1 ? "" : "s"} ago`;
}

const signInBlocks = (): Block[] => [
	{
		type: "actions",
		elements: [
			{ type: "link", label: "Get a token with Facebook", target: FACEBOOK, appearance: "primary" },
			{ type: "link", label: "Get a token with Instagram", target: INSTAGRAM, appearance: "primary" },
		],
	},
	{ type: "context", text: "Use Facebook if you manage the account through a Facebook Page. Use Instagram if you have the account's own login. The site shows the same posts either way." },
	{ type: "section", text: "Sign in, copy the access token you get, and paste it here." },
	{
		type: "form",
		fields: [{ type: "secret_input", action_id: "token", label: "Access token" }],
		submit: { label: "Connect", action_id: "connect" },
	},
];

function connected(plugin: string, state: State): Block[] {
	const { account, posts, problem, message, lastSync, left } = state;
	const username = account!.username;
	const blocks: Block[] = [
		{
			type: "section",
			text: `Connected to @${username}. New posts are added within the hour.`,
			accessory: {
				type: "button",
				action_id: "disconnect",
				label: "Disconnect",
				confirm: { title: `Disconnect @${username}?`, text: "The photos are deleted from this site and the feed disappears from your pages.", confirm: "Disconnect", deny: "Cancel", style: "danger" },
			},
		},
	];
	if (problem) blocks.push({ type: "banner", variant: problem === "reconnect" ? "error" : "alert", title: message, description: problem === "retry" ? "The next check is within the hour. The photos you have stay on the site." : "The photos you have stay on the site." });
	if (problem === "reconnect") return [...blocks, ...signInBlocks()];

	const count = `${posts.length} photo${posts.length === 1 ? "" : "s"} on the site`;
	blocks.push(
		{ type: "context", text: left ? `${count}. The others are being copied, which takes about a minute.` : `${count}.${lastSync ? ` Last checked ${ago(lastSync)}.` : ""}` },
		{ type: "actions", elements: [{ type: "button", action_id: "sync", label: left ? "Refresh" : "Check for new posts" }] },
		{ type: "header", text: "Add the feed to a page" },
		{ type: "section", text: "Open a saved page or post, open the menu with the three dots at the top and choose Add Instagram feed. EmDash shows the code it adds. Choose Apply changes, then publish. The feed is added at the end, and you can drag it to another place." },
		{ type: "context", text: "On a site you run with astro dev the photos stay hidden. They show once the site is built." },
		{
			type: "accordion",
			label: "Add it by hand",
			blocks: [
				{ type: "section", text: "For any other content type: add an HTML block, turn on Isolated and paste this code." },
				{ type: "code", code: embed(plugin, username) },
			],
		},
	);
	return blocks;
}

function draw(plugin: string, { state, error }: Result, done?: string): BlockResponse {
	const blocks: Block[] = [{ type: "header", text: "Instagram" }];
	if (state.account) blocks.push(...connected(plugin, state));
	else if (state.choose)
		blocks.push(
			{ type: "section", text: "Which account should the site show?" },
			...state.choose.map((a): Block => ({ type: "section", text: a.name && a.name !== a.username ? `@${a.username}, ${a.name}` : `@${a.username}`, accessory: { type: "button", action_id: "choose", label: "Show this one", value: a.id } })),
			{ type: "actions", elements: [{ type: "button", action_id: "disconnect", label: "Cancel" }] },
		);
	else
		blocks.push(
			{ type: "section", text: "Connect an Instagram account and its newest posts appear on your site. New posts are added within the hour." },
			{ type: "section", text: "The account has to be a Business or Creator account. You can switch for free in the Instagram app, under Settings, Account type and tools." },
			...signInBlocks(),
		);
	const message = error ?? done;
	return { blocks, ...(message && { toast: { message, type: error ? ("error" as const) : ("success" as const) } }) };
}

export async function page(ctx: Ctx, plugin: string, input: unknown): Promise<BlockResponse> {
	const event = (input ?? {}) as BlockInteraction;
	if (event.type === "form_submit" && event.action_id === "connect") {
		const result = await connect(ctx, event.values.token);
		return draw(plugin, result, result.state.account && `Connected to @${result.state.account.username}`);
	}
	if (event.type === "block_action") {
		if (event.action_id === "choose") return draw(plugin, await choose(ctx, event.value));
		if (event.action_id === "disconnect") return draw(plugin, await disconnect(ctx));
		if (event.action_id === "sync") {
			const result = await sync(ctx);
			return draw(plugin, result, result.state.problem || result.state.left ? undefined : "The feed is up to date");
		}
	}
	return draw(plugin, { state: await getState(ctx) });
}
