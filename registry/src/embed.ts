import { KEEP, type State } from "./feed.ts";

const MEDIA = "/_emdash/api/media/file/";

/**
 * The HTML of the feed, for an HTML block with "Isolated" on. A plugin from the registry cannot bring
 * a block of its own. The photos are asked for by their place in the feed, so the block always shows
 * the newest ones and the page it is on never has to be changed.
 */
export const embed = (plugin: string, username: string) => `<style>
  a { display: grid; grid-template-columns: repeat(4, 1fr); gap: 4px; }
  img { display: block; width: 100%; aspect-ratio: 1; object-fit: cover; }
  @media (max-width: 480px) { a { grid-template-columns: repeat(3, 1fr); } }
</style>
<a href="https://www.instagram.com/${username}/" target="_blank" rel="noopener" aria-label="@${username} on Instagram"></a>
<script>
  const photos = ${KEEP};
  const feed = document.querySelector("a");
  for (let n = 1; n <= photos; n++) {
    const photo = new Image();
    const src = "/_emdash/api/plugins/${plugin}/photo?n=" + n;
    photo.alt = "";
    photo.loading = "lazy";
    // Not every site can make a smaller copy. Then the photo comes in full size.
    photo.onerror = () => {
      photo.onerror = () => photo.remove();
      photo.src = src;
    };
    photo.src = src + "&small";
    feed.append(photo);
  }
</script>`;

/** Where the photo at a place in the feed is. The small one is made by the site itself. */
export function photoAt(state: State, address: string) {
	const { searchParams } = new URL(address, "http://site");
	const file = state.posts[Number(searchParams.get("n")) - 1]?.file;
	if (!file) return null;
	return searchParams.has("small") ? `/_image?${new URLSearchParams({ href: MEDIA + file, w: "640", f: "webp" })}` : MEDIA + file;
}

/** For a template that draws the feed itself. */
export const publicFeed = ({ account, posts }: State) => ({
	username: account?.username ?? null,
	posts: posts.map((p) => ({ link: p.link, caption: p.caption, date: new Date(p.timestamp).toISOString(), video: p.video, photo: MEDIA + p.file })),
});
