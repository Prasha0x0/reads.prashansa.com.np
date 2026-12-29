# Pustak site

Pustak serves static pages. The browser reads the catalogue and keeps library files on the device. The site folder contains the files for an independent Cloudflare deployment.

## Build

Use Node 26. Run these commands in `site/`. For the first setup, run `npm install --package-lock-only` and commit the lock file. Then install the locked packages and build the site.

```sh
npm ci
npm run build
```

The build reads `models.lock.json`. It downloads missing or changed files into `public/models/` and checks each SHA-256 digest. A lock with no release builds the site shell. Astro writes the pages to `dist/`. The build writes the CSP to `dist/_headers` and the source commit to `dist/build.json`. For a copy outside Git, set `BUILD_COMMIT` to the full source commit. Git archives carry it in `source-revision`.

Use `npm run dev` to edit the site. Use `npm run preview` to serve the last build with Cloudflare's local server.

## Test

```sh
npm run models
npm test
npm run verify
npx playwright install chromium
npm run test:e2e
```

The unit tests use a local HTTP server. The verification command checks types, builds the site and checks local links and anchors. The browser tests start their own server. Close any preview that uses port 8787 before you run them.

## Deploy

Build and test the site first. To publish a copy in your Cloudflare account, run `npm run deploy` from this folder. Use the address that Wrangler reports.

For Workers Builds, set the root directory to `site`, the build command to `npm run build` and the deploy command to `npx wrangler deploy`. For the project owner's domain, use `npx wrangler deploy --domain reads.prashansa.com.np --domain pustak.prashansa.com.np` after the owner approves the first deployment.

## Change the model files

1. In the full project, run `uv run pustak export-site` with the trained models. See `docs/ARTIFACTS.md` in the project root for the file layouts.
2. Publish the exported manifest and its files as release assets. Keep the paths inside the manifest relative to `public/models/`.
3. Run `uv run pustak export-site --lock-only --release TAG` from the project root. Replace `TAG` with the release tag. For a fork, check that each URL points to the fork's release.
4. In `site/`, run `npm run models`. To check the local copies without a download, run `npm run models -- --offline`.
5. Run `npm run verify` and the browser tests. Commit `models.lock.json`. Keep the model files out of git.

For a local export, use `uv run pustak export-site --into site/public/models` from the project root. Rebuild the site after you add a manifest. The opening loads its map after the first paint on supported GPUs. The picks tool loads ranking data when the reader interacts.

## Credits

Open Library supplies book data and cover images. The Internet Archive asserts no new rights over the data and asks contributors to use CC0. Wikidata uses CC0. Book covers belong to their publishers and artists. The goodbooks-10k ratings sample by Zygmunt Zajac uses CC BY-SA 4.0. Wikipedia summaries, when shown, use CC BY-SA 4.0 and link to the article. The Manrope font licence is in `src/assets/fonts/OFL.txt`.
