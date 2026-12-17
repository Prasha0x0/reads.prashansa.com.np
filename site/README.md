# Pustak site

The static site of Pustak. It is self-contained: the "Deploy to Cloudflare" button copies only this folder. Everything the site needs, including the model files in `public/models/`, is inside it.

- Framework: Astro (static output), plain TypeScript, Web Workers. No backend.
- Hosting: Cloudflare Workers with static assets only (`wrangler.jsonc`). There is no Worker script.
- Model files: they are not in git. `models.lock.json` lists them (URL in a GitHub Release, size, sha256). `npm run build` downloads them into `public/models/` and checks each sha256 first (`scripts/fetch-models.mjs`). The Python package in the repo root makes them (`uv run pustak export-site`). The binary formats are in `../docs/ARTIFACTS.md`.

## Run it

You need Node 26 and npm.

```sh
npm ci
npm run dev       # development server
npm run verify    # type check, build, security headers, internal link check
npm run preview   # serve dist/ as Cloudflare serves it
```

## Deploy your own copy

Use the "Deploy to Cloudflare" button in the main README, or:

```sh
npm ci
npm run build
npx wrangler deploy                      # a workers.dev URL
npx wrangler deploy --domain <your.domain>   # a custom domain on a zone in your account
```

To use your own model files, run the export step of the repo with your models, publish them (for example as release assets of your copy), and point `models.lock.json` at them.
