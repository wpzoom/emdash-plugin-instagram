# Instagram feed for EmDash

A native EmDash plugin, published as the npm package `emdash-plugin-instagram`. What it does and how a site uses it is in `README.md`.

## Build and test

- `npm install`, then `npm test`, `npm run typecheck`, `npm run build`.
- `npm pack` runs all three and makes the same file that goes to npm. Install that file in a fresh EmDash site (`npm create emdash`) to check a change. A linked folder brings a second copy of EmDash and React and does not work.
- After installing a new file with the same version number, uninstall first, or npm keeps the old one. Restart the site: the server part is loaded once.

## How it is put together

- `src/index.ts` and `src/plugin.ts` (with `sync.ts`) are built into `dist`. `src/admin` and `src/astro` go out as source, because the site compiles them.
- So a site has two copies of `src/feed.ts`. The name of the list is kept on `globalThis` for that reason.
- Only the admin page can create the hidden list, through EmDash's own address for it. The server part has read access to lists only.
- `@cloudflare/kumo` in `peerDependencies` has to be the exact version EmDash's admin pins. Check it at every EmDash update.
- Signing in and renewing Facebook tokens go through wpzoom.com and WPZOOM's Meta apps, the same ones as the WordPress plugin Instagram Widget.

## Release

1. Raise `version` in `package.json` and `package-lock.json` (`npm version <x.y.z> --no-git-tag-version`), and add a short entry to `CHANGELOG.md`. Nothing else holds the number.
2. `npm pack`, and test the file in a fresh site.
3. Commit on `main`, then stop. Pavel pushes and runs `npm publish`.

## The registry version

plugins.emdashcms.com takes sandboxed plugins only, so `registry/` holds a simpler plugin for it, "Instagram Feed", with its own `package.json`, version and lockfile. It is not part of the npm package.

- `src/instagram.ts` is shared by both. After a change there, run the tests of both.
- In `registry/`: `npm install`, then `npm run validate`, `npm run typecheck`, `npm test` and `npm run bundle`. The tests run the built plugin in EmDash's sandbox.
- One run may make 30 calls on Cloudflare. That is why it copies 3 photos at a time and goes on in a scheduled job. A test counts the calls.
- An installed plugin's id is not `instagram-feed`, so addresses use `ctx.plugin.id`.
- The feed is an isolated HTML block (`src/embed.ts`), because a sandboxed plugin cannot bring its own block. The code is copied into the page, so a change to it reaches only feeds added later. The `photo` address must keep working for the old ones.
- `astro dev` refuses the photos (403 for requests from an isolated frame). Check the feed on a built site: `astro build`, then `node dist/server/entry.mjs`.
- To try it in a fresh Node site: install the file from `npm pack`, then set `sandboxed: [plugin]` and `sandboxRunner: "@emdash-cms/sandbox-workerd/sandbox"` in the `emdash()` options.
- The listing's icon and screenshots are in `registry/listing/` and named in `emdash-plugin.jsonc`. They belong to a release, so changing one needs a new version. No customer photos: the screenshots use stock photos and a made-up account.
- A release does not change the listing's texts (name, description, keywords, the files in `registry/listing/`). After editing those, Pavel also runs `npx emdash-plugin update-package` in `registry/`, which shows the changes, and again with `--yes`.
- Release: set the same new version in `package.json`, commit and stop. Pavel runs `npm run login -- <handle>` once and `npm run release`. `publisher` in `emdash-plugin.jsonc` is `wpzoom.com`, WPZOOM's Bluesky account. He signs in with that one, and the first release fixes it.
