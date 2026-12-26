import type { ContentEditorActionInvocation, ContentEditorActionResponse } from "@emdash-cms/blocks/server";
import { pluginResponse, type SandboxedPlugin } from "emdash/plugin";
import { embed, photoAt, publicFeed } from "./embed.ts";
import { disconnect, getState, runScheduled, type Ctx } from "./feed.ts";
import { page } from "./page.ts";

const failed = (message: string): ContentEditorActionResponse => ({ toast: { message, type: "error" } });

const plugin: SandboxedPlugin = {
	hooks: {
		cron: {
			// The default is five seconds, too short to download photos.
			timeout: 30_000,
			handler: async (_event, ctx) => {
				await runScheduled(ctx as unknown as Ctx);
			},
		},
		"plugin:uninstall": async (event, ctx) => {
			if (!event.deleteData) return;
			// An update may be running. There is no later chance to delete the photos, so wait for it.
			for (let tries = 0; (await disconnect(ctx as unknown as Ctx)).error && tries < 3; tries++) await new Promise((resolve) => setTimeout(resolve, 5000));
		},
	},
	routes: {
		admin: { handler: (route, ctx) => page(ctx as unknown as Ctx, ctx.plugin.id, route.input) },

		/** The photo at a place in the feed: ?n=1 is the newest. */
		photo: {
			public: true,
			methods: ["GET"],
			response: "raw",
			handler: async (route, ctx) => {
				const location = photoAt(await getState(ctx), route.request.url);
				return pluginResponse(location ? { status: 302, headers: { location } } : { status: 404 });
			},
		},

		feed: {
			public: true,
			methods: ["GET"],
			cacheControl: "public, max-age=300",
			handler: async (_route, ctx) => publicFeed(await getState(ctx)),
		},

		/** "Add Instagram feed" in the editor. The change is the editor's to save, like any other. */
		"add-feed": {
			methods: ["POST"],
			request: { body: "json" },
			handler: async (route, ctx): Promise<ContentEditorActionResponse> => {
				const { account } = await getState(ctx);
				if (!account) return { ...failed("Connect an Instagram account first."), navigate: { kind: "plugin-page", path: "/instagram" } };
				const { draft } = route.input as ContentEditorActionInvocation;
				const field = draft?.fieldDefinitions.find((f) => f.slug === "content");
				if (field?.type !== "portableText") return failed("The feed cannot be added here. Use the code on the Instagram page.");
				const content = (draft?.fields.content ?? []) as unknown[];
				const html = embed(ctx.plugin.id, account.username);
				return {
					patch: {
						type: "editor-draft-patch",
						operations: [{ op: "set", field: "content", value: [...content, { _type: "htmlBlock", _key: crypto.randomUUID().slice(0, 8), html, isolated: true }] }],
					},
				};
			},
		},
	},
};

export default plugin;
