# Deploy your own copy

Pustak serves static files from `site/dist/`, including `/shelves/`, `/list/` and `/read/`. To use the published model files, choose one of the deployment procedures below. Both procedures use `site/models.lock.json` to select the model release. If the lock has no release, the build creates the pages without the catalogue or recommendations. The reader needs a release with edition files.

## Deploy to Cloudflare

Button deployment verification is pending. If the copy lacks `package.json` or the site sources, use the [full repository procedure](#deploy-from-your-computer).

1. Select [Deploy to Cloudflare](https://deploy.workers.cloudflare.com/?url=https://github.com/Prasha0x0/reads.prashansa.com.np/tree/main/site).
2. Sign in to Cloudflare and select the account for your Worker.
3. Connect your Git provider and create a repository for your copy. Check that its root contains the contents of `site/`, including `package.json` and the site sources.
4. Start the deployment. Wait for the build and deployment to finish.
5. Open the Worker address that Cloudflare shows. If the lock names a release, search for a book and select it. Check that recommendations appear.

A copy that contains only a README and the Wrangler configuration is incomplete. See [Cloudflare issue 70](https://github.com/cloudflare/developer-platform/issues/70).

## Deploy from your computer

Use Node.js 26. Start in the root of the full Pustak repository.

1. Open the site directory.

   ```sh
   cd site
   ```

2. Install the dependencies from the package lock.

   ```sh
   npm ci
   ```

3. Build the site. The build checks the release downloads, builds the pages, and writes the service worker and response headers.

   ```sh
   npm run build
   ```

4. After the build succeeds, deploy the files in `dist/`. Sign in to the Cloudflare account for your Worker if Wrangler prompts you.

   ```sh
   npx wrangler deploy
   ```

5. Open the address that Wrangler shows. If the lock names a release, select a book and check the picks. Try a mood search. Copy a link with **Share a list** and open it. Save a book to Want to read and check **My shelves**. If the release includes an edition, open it from its book page. With browser storage available, disconnect and reopen the same reader link.

## Attach a custom domain

1. Choose a hostname in an active DNS zone in the same Cloudflare account as your Worker.
2. From the directory that contains `wrangler.jsonc` and the built `dist/`, run the command below. Replace `YOUR_HOSTNAME` with the full hostname.

   ```sh
   npx wrangler deploy --domain YOUR_HOSTNAME
   ```

3. Open the hostname in a browser and check that the site loads.

Keep your hostname out of the shared Wrangler configuration. For automatic deployments, include the same `--domain` option and hostname in the Workers Builds deploy command.

## Configure Workers Builds

To deploy after a Git push, connect your repository to Workers Builds. Set the build environment variable `NODE_VERSION` to `26`. Use these settings.

| Setting | Full Pustak repository | Repository from the deploy button |
| --- | --- | --- |
| Root directory | `site` | Repository root |
| Build command | `npm run build` | `npm run build` |
| Deploy command | `npx wrangler deploy` | `npx wrangler deploy` |

## Use your own model files

1. Prepare your trained models on the build host. To include the `q3` mood student, prepare the shared mood vectors and follow the [query evaluation procedure](EVALUATION.md#tune-and-measure). From the full project root, run `uv run pustak export-site`. Find the files in `artifacts/site-models/`. For a shared mood export, check `mood.variant`, `mood.pca_dims` and `mood.files` in the manifest.
2. Create a GitHub Release in your repository. Upload the manifest and every part it lists. Include the mood files under `shared/query/` and any files listed in `previous`. For the reader, include each edition file that `reader.books` lists under `shared/reader/`. Keep its bytes intact so they match the SHA-256 digest. In each asset name, replace each `/` in the model-relative path with `__`.
3. The `RELEASES` constant in [`src/pustak/export.py`](../src/pustak/export.py) points to the upstream repository. To use a release in a fork, change that constant to use the fork's owner and repository. Keep the release download path.
4. Run `uv run pustak export-site --lock-only --release TAG`. Replace `TAG` with your release tag. Open `site/models.lock.json`. Check the manifest URL and a part URL before building. Both must have the form `https://github.com/OWNER/REPO/releases/download/TAG/ASSET`. Check the owner, repository, tag and uploaded asset names.
5. Commit `site/models.lock.json` and the fork's exporter setting. Keep the model files out of Git. The build downloads the release files into `site/public/models/`. It reuses local files that match their SHA-256 digest. The deployed site serves edition files from `/models/shared/reader/` on your domain. Keep the release available while a deployment uses its lock.
6. In `site/`, run `npm ci` and then `npm run verify`. From the project root, run `uv run pustak check-site`. After both checks pass, return to `site/` and run `npx wrangler deploy`.

See [Site file format](ARTIFACTS.md) for the manifest, release lock, and asset names.

## Size limits

Cloudflare static assets on the Free plan allow up to 25 MiB per file and 20,000 files per deployed version. Pustak checks these limits before release.

| Pustak check | Limit |
| --- | --- |
| Each file in `site/dist/` | Below 25 MiB |
| Each model part, including its header | At most 20 MiB |
| Files in `site/dist/` | At most 15,000 |
| Total size of `site/dist/` | At most 300,000,000 bytes |

The check also rejects tracked model files and the settings `route`, `routes`, `custom_domain`, and `run_worker_first` in the site configuration.
