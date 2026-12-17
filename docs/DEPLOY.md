# Deploy your own copy

Pustak serves static files from `site/dist/`. A copy can use the published models without building the Python package. Use Node.js 26 for a local build.

## Deploy to Cloudflare

Select [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site). Choose your Cloudflare account and connect the repository for your copy. The button copies only the contents of `site/`. That directory includes the pages, package lock, model lock and Wrangler configuration. The build downloads the model files from the release in the lock.

A failed button run can leave a repository with only the README and the Wrangler configuration. That copy lacks the site source. To recover, get a fresh copy of the full Pustak repository and use the manual procedure below. [Cloudflare issue 70](https://github.com/cloudflare/developer-platform/issues/70)

## Manual deployment

Start in the root of the full repository. Run this command and sign in to Cloudflare if prompted.

```sh
cd site && npm ci && npm run build && npx wrangler deploy
```

The build checks the model downloads, builds the pages and writes the service worker and response headers. Open the address that Wrangler reports. Search for a book and select it to check that your copy can load the catalogue and show picks. A lock with no release builds only the site shell.

To attach a custom domain, run the following command from `site/`. Replace `books.example.org` with a domain in your Cloudflare account. Keep the domain out of the shared Wrangler configuration.

```sh
npx wrangler deploy --domain books.example.org
```

## Workers Builds

Connect the full repository to Workers Builds. Use these settings.

| Setting | Value |
| --- | --- |
| Root directory | `site` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |

For a button copy with `package.json` at the repository root, use that root as the build directory. To deploy to a custom domain on each build, add `--domain` and your domain to the deploy command.

## Use your own model files

1. From the full project root, run `uv run pustak export-site` with your trained models. The output is in `artifacts/site-models/`.
2. Create a GitHub Release in your repository. Upload the manifest and every part it lists, including any files kept for the previous release. Preserve the file bytes. In each release asset name, replace `/` in its model-relative path with `__`.
3. Run `uv run pustak export-site --lock-only --release <tag>` from the project root. Replace `<tag>` with your release tag. Check that each URL in `site/models.lock.json` points to an asset in your release.
4. Commit `site/models.lock.json`. The build downloads the files into `site/public/models/`. It reuses local files that match their SHA-256 digest. Keep the model files out of Git. Keep the release available for as long as a deployment uses its lock.
5. Run `npm run verify` in `site/`. From the full project root, run `uv run pustak check-site` against the build. Deploy the checked build.

See [Site file format](ARTIFACTS.md) for the manifest, release lock and asset names.

## Size limits

Cloudflare static assets on the Free plan allow up to 25 MiB per file and 20,000 files per deployed version. Pustak applies these limits to each build.

| Pustak check | Limit |
| --- | --- |
| Each file in `site/dist/` | Below 25 MiB |
| Each model part, including its header | At most 20 MiB |
| Files in `site/dist/` | At most 15,000 |
| Total size of `site/dist/` | At most 300,000,000 bytes |

The check also rejects tracked model files and the settings `route`, `routes`, `custom_domain` and `run_worker_first` in the site configuration.
