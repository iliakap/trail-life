# trail-transit

Plan a trail hike you can reach and leave by public transport in Israel: the build step turns the Ministry of Transport GTFS feed and OpenStreetMap trail data into static files, and a static PWA runs RAPTOR in the browser to find journeys. See [TECH_DESIGN.md](TECH_DESIGN.md) for the full design and the build plan.

## Prerequisites

- [mise](https://mise.jdx.dev/), which installs the pinned Node and pnpm from `.mise.toml` (run `mise trust && mise install` once).

## Getting started

```sh
pnpm i && pnpm check
```

`pnpm check` runs typecheck, lint, Prettier check and tests for all packages. One test (`shared/src/spike-data.test.ts`) checks RAPTOR against the spike's real data for 2026-12-15; it runs when `.cache/out/20261215.bin` and `.meta.json` exist (or a folder given in `SPIKE_DATA_DIR`) and is skipped otherwise.

`pnpm --filter @trail-transit/shared sample-data <dir>` writes a small, consistent sample of the data files (manifest, meta, two days, trails) for app development. `pnpm format` rewrites files with Prettier. `spike/` is reference code and is excluded from everything.

### Trying it on a phone (HTTPS dev server)

Browsers only offer `navigator.geolocation` in a secure context, so `http://<laptop-ip>:5173` won't give "Use my location" on a phone. `pnpm dev:https` serves the dev server over HTTPS with a self-signed certificate (`@vitejs/plugin-basic-ssl`; plain `pnpm dev` stays HTTP, and `/data/` is served either way):

```sh
pnpm build:data && pnpm dev:https
```

1. Vite prints the addresses, e.g. `Network: https://192.168.0.115:5173/` (if 5173 is taken it picks the next port: use the printed one).
2. Open that `https://<ip>:5173` URL on the phone, on the same Wi-Fi.
3. Accept the certificate warning once (Chrome Android: "Advanced" then "Proceed to ... (unsafe)").
4. The laptop's firewall must allow inbound TCP 5173 from the LAN. With `ufw` active: `sudo ufw allow from 192.168.0.0/24 to any port 5173 proto tcp` (adjust the subnet; remove it later with `sudo ufw delete allow from 192.168.0.0/24 to any port 5173 proto tcp`). With `firewalld`: `sudo firewall-cmd --add-rich-rule='rule family=ipv4 source address=192.168.0.0/24 port port=5173 protocol=tcp accept'` (temporary, until reload). Only open the port like this on a trusted home network.

### Dev scripts for the search

On built data (`dist/data`, or `TRAIL_DATA_DIR`):

- `node app/scripts/search-bench.ts [YYYY-MM-DD] [lat,lon] [--oracle]`: search timings and counts per transport-limit mode, the top 10, and a "home by" sweep.
- `app/scripts/browser-check.mjs`: the app in headless Chrome against the dev server (geolocation, dates, stale searches, timings, CPU ×4, 360 px), saving each search to compare with Node via `node app/scripts/browser-compare.ts <file>...`. It needs puppeteer-core, which is not a repo dependency: install it in a scratch folder (`npm install --prefix /tmp/pptr puppeteer-core`) and see the script's header for the commands.

## Deploy

```sh
pnpm deploy:site            # check, build data (14 days) and app, publish
pnpm deploy:site --dry-run  # everything except the push; the site is left in dist/site
```

(`pnpm deploy` is a built-in pnpm command, hence `deploy:site`.) Options: `--days N` (default 14), `--skip-check`, `--skip-data` (reuse `dist/data`), `--dry-run` (still runs the check and the data build, which downloads over the network unless the cache is fresh), `--allow-dirty` (by default a dirty working tree is refused), `--remote <name|url|absolute path>` (default `origin`). The deployed commit and `version.txt` carry the source commit hash, with `-dirty` if applicable. The script (`scripts/deploy.mjs`) runs `pnpm check`, `pnpm build:data`, `pnpm build:app`, assembles `dist/site` (app, `data/`, `.nojekyll`, `404.html`) and force-pushes it to the `gh-pages` branch as a single orphan commit, so the branch is replaced on every deploy and the repo does not grow. Nothing generated is committed to `main`. Downloads in `.cache/` are reused when fresh. It prints the Pages URL at the end (`https://<user>.github.io/<repo>/`).

One-time setup on GitHub: Settings, Pages, Source: "Deploy from a branch", branch `gh-pages`, folder `/ (root)`. The push needs GitHub auth on this machine (for example `gh auth login`, or an SSH key for the remote).
