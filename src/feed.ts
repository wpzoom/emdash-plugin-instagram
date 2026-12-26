/** What the plugin's server, its admin page and the site's grid agree on. */

/** The hidden list the posts are kept in. A plugin's server part cannot create a list, so its admin page does, when an account is connected. */
export const LIST = {
	label: "Instagram posts",
	labelSingular: "Instagram post",
	description: "Kept by the Instagram plugin. Not in the menu: the posts are managed on the Instagram page.",
	icon: "instagram-logo",
	hidden: true,
	routable: false,
	supports: ["drafts"],
};
export const FIELDS = [
	{ slug: "title", label: "Title", type: "string", required: true, searchable: true },
	{ slug: "photo", label: "Photo", type: "image", required: true },
	{ slug: "link", label: "Link", type: "url" },
	{ slug: "position", label: "Position", type: "integer", indexed: true },
	{ slug: "caption", label: "Caption", type: "text" },
	{ slug: "slides", label: "Photos and videos", type: "json" },
];

/** A site loads two copies of this file, one built for the server and one as the feed's source, so the list's name is kept outside both. */
const NAME = Symbol.for("emdash-plugin-instagram.collection");
const shared = globalThis as { [NAME]?: string };
export const useCollection = (slug?: string) => void (shared[NAME] = slug);
/** The name of the list on this site. */
export const collection = () => shared[NAME] ?? "instagram_posts";
/** A list that lacks some of the plugin's fields and has others of its own is somebody else's, and stays as it is. */
export const isOthers = (fields: string[]) => FIELDS.some((f) => !fields.includes(f.slug)) && fields.some((slug) => !FIELDS.some((f) => f.slug === slug));
export const othersMessage = () => `This site already uses a list named "${collection()}" for something else. Give the plugin another name with its option "collection".`;
export const COLUMNS = [2, 3, 4, 5, 6];

const RULES = { columns: { min: 2, max: 6, usual: 3 }, posts: { min: 1, max: 100, usual: 9 } };

/** The first usable number: what one place asks for, then the Instagram page's setting, then the usual. */
export const pick = (name: keyof typeof RULES, ...wishes: unknown[]) => {
	const { min, max, usual } = RULES[name];
	return wishes.map((w) => (w === "" || w === null ? NaN : Number(w))).find((n) => Number.isInteger(n) && n >= min && n <= max) ?? usual;
};

/** Newest first. A photo without a position was just added, so it goes to the front. */
export const newestFirst = (a: { position?: number | null }, b: { position?: number | null }) => {
	const [x, y] = [a.position ?? Number.MAX_SAFE_INTEGER, b.position ?? Number.MAX_SAFE_INTEGER];
	return y - x;
};

/** What a click on a post does. */
export const opens = (click: unknown) => (click === "instagram" ? "instagram" : "popup");

/** One photo or video of a post, as saved in the entry. */
export interface Slide {
	photo: { id: string; src?: string; width?: number; height?: number; meta?: { storageKey?: string } };
	/** Null: a video Instagram gave no file for. */
	video?: { id: string; storageKey: string } | null;
}

/** One post as the pop-up in the browser gets it. */
export interface Shown {
	id: string;
	link: string;
	caption: string;
	slides: Array<{ src: string; width?: number; height?: number; video?: string | null }>;
}

const sent = new WeakMap<object, Set<string>>();
/** True the first time a post comes by on a page. Several feeds on it share one copy of the details. */
export function firstOnPage(page: object, id: string) {
	const seen = sent.get(page) ?? new Set();
	sent.set(page, seen);
	return !seen.has(id) && !!seen.add(id);
}
