import { definePlugin } from "emdash";
import { version } from "../package.json" with { type: "json" };
import { COLUMNS, useCollection } from "./feed.ts";
import type { InstagramOptions } from "./index.ts";
import { connect, disconnect, forget, hide, runScheduled, save, SHORT_RUN, status, sync, type Ctx } from "./sync.ts";

export function createPlugin(options: InstagramOptions = {}) {
	const config = { keep: options.keep ?? 24 };
	useCollection(options.collection);

	return definePlugin({
		id: "instagram",
		version,
		capabilities: ["content:read", "content:write", "content:publish", "media:read", "media:write", "network:request", "schema:read"],
		// The account's posts, the page that renews Facebook's tokens, and the two networks photos come from.
		allowedHosts: ["graph.instagram.com", "graph.facebook.com", "www.wpzoom.com", "*.cdninstagram.com", "*.fbcdn.net"],
		storage: { posts: { indexes: ["timestamp"] } },
		hooks: {
			cron: {
				// The default is five seconds, too short to download photos and videos.
				timeout: 8 * 60_000,
				handler: async (_event, ctx) => {
					await runScheduled(ctx as unknown as Ctx, config);
				},
			},
		},
		routes: {
			status: { methods: ["GET"], handler: (ctx) => status(ctx as unknown as Ctx, config) },
			connect: { methods: ["POST"], handler: (ctx) => connect(ctx as unknown as Ctx, config, ctx.input, SHORT_RUN) },
			sync: { methods: ["POST"], handler: (ctx) => sync(ctx as unknown as Ctx, config, SHORT_RUN) },
			disconnect: { methods: ["POST"], handler: (ctx) => disconnect(ctx as unknown as Ctx, ctx.input) },
			forget: { methods: ["POST"], handler: (ctx) => forget(ctx as unknown as Ctx) },
			save: { methods: ["POST"], handler: (ctx) => save(ctx as unknown as Ctx, config, ctx.input) },
			hide: { methods: ["POST"], handler: (ctx) => hide(ctx as unknown as Ctx, ctx.input) },
		},
		admin: {
			entry: "emdash-plugin-instagram/admin",
			// "secret" is what makes EmDash store the token encrypted.
			settingsSchema: {
				token: { type: "secret", label: "Access token", description: "Filled in when you connect an account. Leave it alone." },
			},
			portableTextBlocks: [
				{
					type: "instagramFeed",
					label: "Instagram feed",
					icon: "image",
					category: "Media",
					description: "The newest posts of the connected account",
					fields: [
						// Chosen beforehand, because EmDash does not insert a block with every field empty.
						{ type: "select", action_id: "columns", label: "Columns", initial_value: "same", options: [{ label: "Same as the Instagram page", value: "same" }, ...COLUMNS.map((n) => ({ label: String(n), value: String(n) }))] },
						{ type: "number_input", action_id: "posts", label: "Number of posts (empty: same as the Instagram page)", min: 1, max: config.keep },
						{ type: "text_input", action_id: "button", label: "Text of the button to Instagram (empty: no button)" },
						{ type: "text_input", action_id: "more", label: "Text of the Load More button (empty: no button)" },
					],
				},
			],
			pages: [{ path: "/", label: "Instagram", icon: "instagram-logo" }],
		},
	});
}
