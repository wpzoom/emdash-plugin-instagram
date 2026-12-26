**Which accounts work?**

Business and Creator accounts. You can switch for free in the Instagram app, under Settings, Account type and tools.

**Facebook or Instagram?**

Use Facebook if you manage the account through a Facebook Page. Use Instagram if you have the account's own login. The feed is the same.

**Does the token expire?**

Tokens last 60 days. The plugin renews yours every week. If you change your password or remove the permission, the Instagram page asks you to connect again.

**How do I show fewer photos, or more columns?**

Open the HTML block. `photos = 12` is the number of photos, and `repeat(4, 1fr)` is the number of columns. The plugin keeps 12 photos.

**Can I use the photos on other pages?**

Upload your own copy. The plugin deletes its photos when newer posts take their place, or when you disconnect.

**The feed is empty on my page.**

Check that **Isolated** is on in the HTML block. On a site you run with `astro dev` the photos stay hidden, because the dev server refuses them. They show once the site is built. A strict content security policy can also block the feed.

**The lines between the photos are white on my dark site.**

Add this to the styles of your site: `.emdash-html-block { color-scheme: light; }`

**I connected another account.**

The photos change by themselves. The link still leads to the first account, so remove the block and add the feed again.

**Can my own template use the posts?**

Yes. `/_emdash/api/plugins/<plugin id>/feed` answers with the links, captions, dates and photos as JSON. The plugin id is in the code on the Instagram page.
