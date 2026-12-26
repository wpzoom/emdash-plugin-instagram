/** The Load More button. The posts are on the page already, out of sight, so their photos load only now. */
document.addEventListener("click", (event) => {
	const button = (event.target as Element).closest<HTMLElement>(".instagram-feed__more");
	if (!button) return;
	const waiting = [...button.closest(".instagram-feed")!.querySelectorAll<HTMLElement>(".instagram-feed__post[hidden]")];
	const next = waiting.slice(0, Number(button.dataset.step));
	for (const post of next) post.hidden = false;
	// The button may be gone in a moment, and the keyboard should go on with the new posts.
	next[0]?.querySelector("a")?.focus({ preventScroll: true });
	if (next.length === waiting.length) button.remove();
});
