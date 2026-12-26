/** The pop-up a post opens in. Loaded once per page, whatever the number of feeds. */
import type { Shown } from "../feed.ts";

const WORDS = {
	en: { close: "Close", next: "Next post", previous: "Previous post", forward: "Next photo", back: "Previous photo", view: "View on Instagram", watch: "Watch on Instagram", post: "Instagram post" },
	ro: { close: "Închide", next: "Postarea următoare", previous: "Postarea anterioară", forward: "Fotografia următoare", back: "Fotografia anterioară", view: "Vezi pe Instagram", watch: "Vezi videoclipul pe Instagram", post: "Postare Instagram" },
};
const words = WORDS[document.documentElement.lang.slice(0, 2) as keyof typeof WORDS] ?? WORDS.en;

const ARROW = "M9 4l8 8-8 8";
const CROSS = "M4 4l16 16M20 4L4 20";
const PLAY = "M7 4v16l13-8z";
const SVG = "http://www.w3.org/2000/svg";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, name = "", props: Partial<HTMLElementTagNameMap[K]> = {}) {
	const node = Object.assign(document.createElement(tag), props);
	if (name) node.className = `instagram-lightbox__${name}`;
	return node;
}
function icon(path: string, filled = false) {
	const svg = document.createElementNS(SVG, "svg");
	for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: "24", height: "24", fill: filled ? "currentColor" : "none", stroke: filled ? "none" : "currentColor", "stroke-width": "2", "aria-hidden": "true" })) svg.setAttribute(k, v);
	svg.append(document.createElementNS(SVG, "path"));
	svg.firstElementChild!.setAttribute("d", path);
	return svg;
}
function button(name: string, label: string, path: string, onclick: () => void) {
	const node = el("button", name, { type: "button", ariaLabel: label, onclick });
	node.append(icon(path));
	return node;
}
const outside = (href: string) => ({ href, target: "_blank", rel: "noopener noreferrer" });

/** Every post on the page, from the data each feed leaves next to its grid. */
const known = new Map<string, Shown>();
for (const data of document.querySelectorAll(".instagram-feed__data")) for (const post of JSON.parse(data.textContent!) as Shown[]) known.set(post.id, post);

let order: string[] = [];
let at = 0;

// The pop-up itself takes the focus: on a video, the arrow keys would move through the video.
const dialog = el("dialog", "", { tabIndex: -1 });
dialog.className = "instagram-lightbox";
const box = el("div", "box");
const media = el("div", "media");
const text = el("div", "text");
const previous = button("previous", words.previous, ARROW, () => open(at - 1));
const next = button("next", words.next, ARROW, () => open(at + 1));
box.append(media, text);
dialog.append(box, previous, next, button("close", words.close, CROSS, () => dialog.close()));
document.body.append(dialog);

let strip: HTMLElement | null = null;
/** Which photo of an album is in view. */
const index = () => (strip ? Math.round(Math.abs(strip.scrollLeft) / strip.clientWidth) : 0);
function slideTo(i: number) {
	strip?.scrollTo({ left: i * strip.clientWidth, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
}
/** Only the video in view plays. */
function play() {
	strip?.querySelectorAll("li").forEach((li, i) => {
		const video = li.querySelector("video");
		if (!video) return;
		if (i === index()) void video.play().catch(() => {});
		else video.pause();
	});
}

function slide(post: Shown, { src, width, height, video }: Shown["slides"][number], i: number) {
	const li = el("li");
	const photo = () => el("img", "", { src, alt: i ? "" : post.caption.slice(0, 120), decoding: "async", loading: i > 1 ? "lazy" : "eager", ...(width && height && { width, height }) });
	if (video) li.append(el("video", "", { src: video, poster: src, controls: true, loop: true, playsInline: true, preload: "none" }));
	else if (video === null) {
		const link = el("a", "watch", { ...outside(post.link), ariaLabel: words.watch });
		link.append(photo(), icon(PLAY, true));
		li.append(link);
	} else li.append(photo());
	return li;
}

/** A button that goes away or cannot be used any more loses the focus, and with it the keyboard. */
function keepFocus() {
	const now = document.activeElement;
	if (!now || !dialog.contains(now) || now.matches(":disabled, [hidden]")) dialog.focus();
}

function open(i: number) {
	const post = known.get(order[i]);
	if (!post) return;
	at = i;
	previous.disabled = i === 0;
	next.disabled = i === order.length - 1;
	previous.hidden = next.hidden = order.length < 2;
	dialog.ariaLabel = post.caption.slice(0, 80) || words.post;

	const { width = 1, height = 1 } = post.slides[0];
	// Between Instagram's tallest and widest.
	box.style.setProperty("--ratio", String(Math.min(1.91, Math.max(9 / 16, width / height))));
	strip = el("ul", "strip");
	strip.append(...post.slides.map((s, n) => slide(post, s, n)));
	media.replaceChildren(strip);
	if (post.slides.length > 1) {
		const back = button("back", words.back, ARROW, () => slideTo(index() - 1));
		const forward = button("forward", words.forward, ARROW, () => slideTo(index() + 1));
		const dots = el("div", "dots", { ariaHidden: "true" });
		dots.append(...post.slides.map(() => el("span")));
		const mark = () => {
			const n = index();
			back.hidden = n === 0;
			forward.hidden = n === post.slides.length - 1;
			keepFocus();
			[...dots.children].forEach((dot, k) => dot.toggleAttribute("data-on", k === n));
		};
		let shown = 0;
		strip.addEventListener("scroll", () => {
			mark();
			if (index() !== shown) (shown = index()), play();
		}, { passive: true });
		media.append(back, forward, dots);
		// The first photo is in view before the browser has laid the strip out.
		back.hidden = true;
		dots.firstElementChild!.toggleAttribute("data-on", true);
	}

	const account = dialog.dataset.account;
	text.replaceChildren(
		...(account ? [el("a", "account", { ...outside(`https://www.instagram.com/${account}/`), textContent: `@${account}` })] : []),
		...(post.caption ? [el("p", "caption", { textContent: post.caption })] : []),
		el("a", "view", { ...outside(post.link), textContent: words.view }),
	);
	text.scrollTop = box.scrollTop = 0;
	if (!dialog.open) {
		dialog.showModal();
		dialog.focus();
	} else keepFocus();
	play();
}

document.addEventListener("click", (event) => {
	const link = (event.target as Element).closest<HTMLAnchorElement>("a[data-instagram-post]");
	if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
	const feed = link.closest<HTMLElement>(".instagram-feed")!;
	order = [...feed.querySelectorAll<HTMLElement>("[data-instagram-post]")].map((a) => a.dataset.instagramPost!);
	const i = order.indexOf(link.dataset.instagramPost!);
	if (!known.has(order[i])) return;
	event.preventDefault();
	dialog.dataset.account = feed.dataset.account ?? "";
	open(i);
});
dialog.addEventListener("click", (event) => {
	if (event.target === dialog) dialog.close();
});
dialog.addEventListener("keydown", (event) => {
	const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
	// In a video the arrows move through the video.
	if (!step || (event.target as Element).tagName === "VIDEO") return;
	event.preventDefault();
	const photo = index() + step;
	if (photo >= 0 && photo < (strip?.children.length ?? 0)) slideTo(photo);
	else open(at + step);
});
// Stops the sound and the download.
dialog.addEventListener("close", () => {
	media.querySelectorAll("video").forEach((video) => {
		video.pause();
		video.removeAttribute("src");
		video.load();
	});
	media.replaceChildren();
	strip = null;
});
