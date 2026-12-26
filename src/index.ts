import { fileURLToPath } from "node:url";
import type { PluginDescriptor } from "emdash";

export interface InstagramOptions {
	/** How many of the newest posts to keep on the site. */
	keep?: number;
}

const here = (file: string) => fileURLToPath(new URL(file, import.meta.url));

/** Register in astro.config.mjs: `emdash({ plugins: [instagram()] })`. The site needs the hidden list described in feed.ts. */
export default function instagram(options: InstagramOptions = {}): PluginDescriptor<InstagramOptions> {
	return {
		id: "instagram",
		displayName: "Instagram",
		description: "Shows the newest posts of an Instagram account on the site.",
		version: "0.1.0",
		entrypoint: here("./plugin.ts"),
		adminEntry: here("./admin.tsx"),
		componentsEntry: here("./components.ts"),
		options,
	};
}
