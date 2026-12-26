import type { PluginDescriptor } from "emdash";
import { version } from "../package.json" with { type: "json" };

export interface InstagramOptions {
	/** How many of the newest posts to keep on the site. 24 if not set. */
	keep?: number;
	/** Name of the hidden list the posts are kept in. "instagram_posts" if not set. */
	collection?: string;
}

/** Register in astro.config.mjs: `emdash({ plugins: [instagram()] })`. */
export default function instagram(options: InstagramOptions = {}): PluginDescriptor<InstagramOptions> {
	return {
		id: "instagram",
		displayName: "Instagram",
		description: "Shows the newest posts of an Instagram account on the site.",
		version,
		format: "native",
		entrypoint: "emdash-plugin-instagram/plugin",
		adminEntry: "emdash-plugin-instagram/admin",
		componentsEntry: "emdash-plugin-instagram/astro",
		options,
	};
}
