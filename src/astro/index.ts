// @ts-ignore: plain TypeScript does not know .astro files, Astro does
import Feed from "./Feed.astro";
// @ts-ignore
import FeedBlock from "./FeedBlock.astro";

export { Feed };

/** EmDash draws these inside any text on the site. */
export const blockComponents = { instagramFeed: FeedBlock };
