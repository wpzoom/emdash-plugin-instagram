# Instagram feed for EmDash

Shows the newest posts of an Instagram account on an [EmDash](https://emdashcms.com) site. Posts are copied to the site, so visitors load nothing from Instagram.

Needs EmDash 1.8 or newer, and an Instagram Business or Creator account.

## What it does

- Connect with Facebook or Instagram from the site's admin. No Meta developer app is needed.
- A feed in any text or Content Block widget: type `/` and choose Instagram feed. Columns, number of posts, a button to the account and a Load More button can be set for each feed.
- A click opens the post on the site, with the whole caption, every photo of an album and the video. A setting sends people to Instagram instead.
- New posts are added within the hour. Posts deleted on Instagram are removed.
- Each post can be hidden from the feed.

## Install

```bash
npm install emdash-plugin-instagram
```

Add it to `astro.config.mjs`:

```js
import instagram from "emdash-plugin-instagram";

export default defineConfig({
	integrations: [
		emdash({
			// ...the site's own settings
			plugins: [instagram()],
		}),
	],
});
```

The access token is stored encrypted, so the site needs an `EMDASH_ENCRYPTION_KEY`. Make one with `npx emdash secrets generate` and put it in the site's environment.

Restart or deploy the site, open Instagram in the admin and connect the account. An administrator has to do this the first time, because connecting also creates the hidden list the posts are kept in.

## Options

| Option | Default | |
| --- | --- | --- |
| `keep` | `24` | How many of the newest posts to keep on the site, up to 100. |
| `collection` | `"instagram_posts"` | Name of the hidden list the posts are kept in. Choose it before connecting. |

## In a template

```astro
---
import { Feed } from "emdash-plugin-instagram/astro";
---

<Feed columns={4} posts={8} button="Follow us" more="Load more" moreClass="btn" />
```

Every prop is optional. Without `columns` and `posts` the feed follows the Instagram page in the admin. Without `button` and `more` there are no buttons. `moreClass` puts the site's own class on the Load More button.

## What it connects to

EmDash's one-click registry takes sandboxed plugins only. This one is a native plugin, installed with npm, because it brings its own admin page and feed. A simpler version for the registry is in the `registry` folder. Native plugins run with the same access as the site itself.

| Host | Why |
| --- | --- |
| `graph.instagram.com`, `graph.facebook.com` | The account and its posts. |
| `*.cdninstagram.com`, `*.fbcdn.net` | The photos and videos. |
| `www.wpzoom.com` | Renewing a Facebook connection. |

Signing in uses WPZOOM's apps at Meta. Meta sends the person to a page on wpzoom.com, which passes the access token to the site. If the account was connected with Facebook, the site also sends its token to wpzoom.com once a week to have it renewed. Only the owner of the Meta app can do that.

| Permission | Why |
| --- | --- |
| `content:read`, `content:write`, `content:publish` | To add, hide and remove posts in the hidden list. Before a file is deleted, the plugin checks that nothing else on the site uses it. |
| `media:read`, `media:write` | To save and delete the photos and videos. |
| `network:request` | For the hosts above. |
| `schema:read` | To find the hidden list, and the other lists for that check. |

## Good to know

- Tested on Node.js with SQLite. Not tested on Cloudflare Workers yet.
- Videos over 40 MB are not copied.
- Instagram gives no file for some videos, usually ones with licensed music. Those show their cover, and a click plays them on Instagram.
- The first copy of videos can take a few minutes. The page can be closed; the hourly check does the rest.
- If Instagram is down or refuses the connection, the posts on the site stay.
- Disconnecting can remove the copied posts, or leave them.

## Development

```bash
npm install
npm test
npm run typecheck
npm run build
```

`src/index.ts` and `src/plugin.ts` are built into `dist`. The admin page and the feed are published as source, because the site compiles them. The version is read from `package.json`. EmDash pins `@cloudflare/kumo` to one exact version, and the one in `peerDependencies` has to match it.

This plugin is made by [WPZOOM](https://www.wpzoom.com). It is not affiliated with Instagram, Meta or Cloudflare.
