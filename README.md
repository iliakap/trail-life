# trail-transit

Plan a trail hike you can reach and leave by public transport in Israel: the build step turns the Ministry of Transport GTFS feed and OpenStreetMap trail data into static files, and a static PWA runs RAPTOR in the browser to find journeys. See [DESIGN.md](DESIGN.md) for the full design and the build plan.

## Prerequisites

- [mise](https://mise.jdx.dev/), which installs the pinned Node and pnpm from `.mise.toml` (run `mise trust && mise install` once).

## Getting started

```sh
pnpm i && pnpm check
```

`pnpm check` runs typecheck, lint, Prettier check and tests for all packages. One test (`shared/src/spike-data.test.ts`) checks RAPTOR against the spike's real data for 2026-12-15; it runs when `.cache/out/20261215.bin` and `.meta.json` exist (or a folder given in `SPIKE_DATA_DIR`) and is skipped otherwise.

`pnpm --filter @trail-transit/shared sample-data <dir>` writes a small, consistent sample of the data files (manifest, meta, two days, trails) for app development. `pnpm format` rewrites files with Prettier. `spike/` is reference code and is excluded from everything.

### Dev scripts for the search

On built data (`dist/data`, or `TRAIL_DATA_DIR`):

- `node app/scripts/search-bench.ts [YYYY-MM-DD] [lat,lon] [--oracle]`: search timings and counts per transport-limit mode, the top 10, and a "home by" sweep.
- `app/scripts/browser-check.mjs`: the app in headless Chrome against the dev server (geolocation, dates, stale searches, timings, CPU ×4, 360 px), saving each search to compare with Node via `node app/scripts/browser-compare.ts <file>...`. It needs puppeteer-core, which is not a repo dependency: install it in a scratch folder (`npm install --prefix /tmp/pptr puppeteer-core`) and see the script's header for the commands.
