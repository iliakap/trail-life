# trail-transit

Plan a trail hike you can reach and leave by public transport in Israel: the build step turns the Ministry of Transport GTFS feed and OpenStreetMap trail data into static files, and a static PWA runs RAPTOR in the browser to find journeys. See [DESIGN.md](DESIGN.md) for the full design and the build plan.

## Prerequisites

- [mise](https://mise.jdx.dev/), which installs the pinned Node and pnpm from `.mise.toml` (run `mise trust && mise install` once).

## Getting started

```sh
pnpm i && pnpm check
```

`pnpm check` runs typecheck, lint, Prettier check and tests for all packages. `pnpm format` rewrites files with Prettier. `spike/` is reference code and is excluded from everything.
