# Trail Transit: design

A personal web app for finding hikes in Israel that you can reach by public transport and get home from on the same day. It runs entirely in the browser and is hosted on GitHub Pages. A build process prepares all the data ahead of time, so there is no server.

Status: design settled, both test spikes passed (2026-12-14). No production code yet. The spike code is in `spike/`.

---

## 1. What the app does

- **Inputs:** a date, the earliest time you can leave, the most time you'll spend on transport each way, and a range for hiking time. Your location comes from the device (geolocation), or you can pick a point on the map.
- **Output:** hikes you can reach by public transport, ranked. A hike can start and end at different points, because a bus can pick you up at the other end.
- **A hike only appears if there's a ride home** you can catch after hiking at your estimated pace.
- **For each result:** leave time, start of the hike, distance and climb, estimated hiking time, last ride home, return time, and a "last bus" warning when the margin is small.
- **Detail view:** a map with the trail, the stops and the walks to and from them, plus step-by-step legs: walk → bus 405 → walk → hike → walk → bus → home.

### Who it's for

Just the owner for now. The app is public on GitHub Pages, so it shows a disclaimer: the data is for planning only, check schedules and trail conditions before you go, and there are no live alerts about heat, flash floods, closures or military zones.

---

## 2. Settled decisions

| #        | Decision                                                                                                                                                                                                                                     |
| -------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1       | A trip is a same-day round trip. A hike can start and end at different points. A hike only counts if there's a ride home you can still catch after it.                                                                                       |
| Q2 / Q16 | Trails come from OpenStreetMap's marked hiking routes. Each route is cut into **sections** that start and end at points within 2 km walk of a stop and fit within the hiking time. Version 1 doesn't combine different trails into one hike. |
| Q4       | Inputs: date, earliest departure, the most transport time each way, and a hiking-time range. Location from geolocation.                                                                                                                      |
| Q5       | Mobile-first and installable as an app. English and Hebrew from day one, with proper right-to-left layout for Hebrew.                                                                                                                        |
| Q6       | Single user for now, with a disclaimer and data credits.                                                                                                                                                                                     |
| Q10      | Hiking time uses **Naismith's rule**: 4 km/h plus 1 minute for every 10 m of climbing. Climbing comes from free SRTM elevation data. (A personal speed factor was offered and declined for v1, but is easy to add.)                          |
| Q11      | The walks between stops and the trail **count as hiking time**, capped at **2 km** at each end.                                                                                                                                              |
| Q12      | **Everything runs locally for now**: the data is built on the laptop with one command, and deploying is a local script. _A weekly GitHub Actions run was the original plan; it is **on hold** (§9, "On hold")._                              |
| Q17      | Hikes that need you to hike faster than your estimated pace are dropped. A "last bus at HH:MM" warning appears when the margin is under **60 minutes**. On Fridays, the margin counts against the last ride before Shabbat.                  |
| Q18      | Routing uses **RAPTOR in the browser** (in a Web Worker), with our own implementation. The central-bus-station idea was dropped in favour of RAPTOR.                                                                                         |
| Q19      | The timetable comes from the **Ministry of Transport's GTFS file**, not from Stride (see §3).                                                                                                                                                |
| Q20      | Data is built for **14 days ahead**, one file per day. The build output is deployed straight to GitHub Pages and **not committed to `main`**, so the repo history doesn't grow every week.                                                   |
| Q21      | Map: **MapLibre** with free OpenStreetMap-based tiles that show terrain and trails (for example OpenTopoMap). No offline maps in v1.                                                                                                         |
| Q22      | Results are a list ranked by hiking value against travel time. Tapping one opens a map and step-by-step legs. More filters later.                                                                                                            |
| Q23      | One repo with `build/` (Node + TypeScript), `app/` (Vite + React + TypeScript) and a shared module for the data formats and RAPTOR.                                                                                                          |

---

## 3. Data sources (facts verified 2026-12-14)

### Public transport timetable: Ministry of Transport GTFS

- `https://gtfs.mot.gov.il/gtfsfiles/israel-public-transportation.zip`: 139 MB zipped, 769 MB unzipped, updated daily.
- It covers **about 30 days ahead**: the 2026-12-13 file's `calendar.txt` runs to 2027-01-13. Holidays come as their own short-lived services, so real dates are handled correctly.
- Files: `agency`, `calendar` (no `calendar_dates`), `routes`, `trips`, `stop_times` (9.6M rows), `stops` (35k), `shapes`, `translations`, `fare_*`. **There's no `transfers.txt`**, so walking transfers between stops are worked out from stop locations.
- In the feed, `arrival_time == departure_time` at every stop, so one time per stop is enough.
- Trains (agency 2) have no `route_short_name`, and train stops have no city in `stop_desc`. Display names come from `route_long_name` and `translations.txt`.
- It downloads fine from Israel. **Not yet tested from GitHub's build machines**, which run outside Israel. That only matters once scheduled builds come off hold; for now the build runs locally (Q12).
- Licence: the Ministry's open data. Credit it in the app.

### Why Stride (Hasadna Open Bus) isn't used

- `https://open-bus-stride-api.hasadna.org.il`. Browsers can call it directly (it allows requests from any site).
- Its GTFS data is a **daily snapshot of the schedule up to today only**. Checked on 2026-12-14: there were 6,475 routes for that day and **0 for any later date**, and 0 trips starting after today.
- It has no journey-planning endpoint. Downloading 4M+ scheduled stops a day through its paged API would take thousands of requests.
- It could still be useful later: the real-time SIRI data could be used to rate how reliable a line is (how often the last bus actually ran).

### Trails: OpenStreetMap

- Marked hiking trails are `route=hiking` relations. In the Israel area (2026-12-14): **1,727 relations, about 10,700 km**. Almost all are from Israel's Trails Committee (`operator=itc`, with `osmc:symbol` colour tags).
- **Only 298 have a name.** For the rest we generate names (see §6.3).
- Long-distance trails are present in full. The Israel National Trail (2,484 ways) and the **Golani Trail**, a 1,200 km national trail from Eilat to Mount Hermon run by Friends of Golani, are both there. The Golani Trail is real, not bad data.
- **Use Geofabrik, not the Overpass query server, for the build.** `https://download.geofabrik.de/asia/israel-and-palestine-latest.osm.pbf` is 122 MB, updated daily, and has no query limits. It covers the West Bank and the Golan Heights too, so trails there are included.
- **About Overpass** (`overpass-api.de`): during the spike, about half of the requests failed with `502 … All query workers are busy and the request queue is full`. That error is about the whole server's load, not a per-IP limit: a per-IP limit returns `429`, the first request failed before any others had been sent, and the status page itself returned 502 at the same time a tiny query succeeded. The public backup servers (`overpass.private.coffee`, `overpass.kumi.systems`) were broken on their side, with their database missing. Overpass is fine for one-off exploration, but it shouldn't be in the build.
- Licence: ODbL. The app must show "© OpenStreetMap contributors".

### Elevation: SRTM 1 arc-second (about 30 m)

- `https://s3.amazonaws.com/elevation-tiles-prod/skadi/N{lat}/N{lat}E{lon}.hgt.gz`. Israel needs 10 tiles (N29–N33 × E034–E035), about 260 MB unzipped. It rarely changes, so it can be cached between builds.

---

## 4. Architecture

```
            local run on the laptop (GitHub Actions: on hold)
┌────────────────────────────────────────────────────────────┐
│ build/                                                     │
│  1. download GTFS (MOT)  ─┐                                │
│  2. download OSM extract ─┼─► 3. timetables (one per day)  │
│  3. SRTM tiles (cached)  ─┘   4. trails + sections         │
│                               5. stops/routes metadata     │
│                               6. manifest.json             │
└──────────────────────────────┬─────────────────────────────┘
                               ▼  local script deploys to GitHub Pages (gh-pages branch, not main)
┌────────────────────────────────────────────────────────────┐
│ app/ (static PWA)                                          │
│  main thread: React UI, MapLibre, i18n                     │
│  Web Worker:  loads the day's timetable + trails,          │
│               RAPTOR forward + backward, checks sections   │
└────────────────────────────────────────────────────────────┘
          shared/: data formats, RAPTOR, geo helpers (used by both)
```

### Files the build produces (served under `data/`)

| File                 | Contents                                                                                 | Size (measured)                              |
| -------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------- |
| `manifest.json`      | build time, source versions, the list of available dates, file names with content hashes | tiny                                         |
| `tt-YYYYMMDD.bin.gz` | one day's timetable, binary (§5.1)                                                       | **3.6 MB** gzip                              |
| `meta.json.gz`       | stop names and codes (EN/HE), route names and agencies, shared by all days               | **about 0.5 MB** gzip                        |
| `trails.bin.gz`      | trail pieces (geometry), sections, access points, names (§5.2)                           | geometry **0.27 MB** gzip, plus the sections |
| `shapes.bin.gz`      | route shapes for the detail map: one polyline per consecutive stop pair (§5.3)           | **0.93 MB** gzip for 14 days                 |

Stop numbering must be the same in every day file and in `meta.json` and `trails.bin`. So the build numbers **all stops used on any of the 14 days** once, and each day's file uses that numbering, even for stops with no service that day.

The app downloads `manifest.json`, `meta`, `trails`, and only the timetable for the date you picked; `shapes` only when a detail view first opens. All of them are cached by the service worker. Files are gzipped ahead of time and unpacked with `DecompressionStream('gzip')`, because GitHub Pages doesn't reliably compress binary files. Brotli would make the timetable 2.2 MB instead of 3.6 MB, but browsers can't reliably unpack it yet.

**Service worker (`app/src/sw/sw.ts`, built by `vite-plugin-pwa` in injectManifest mode).** The app shell is precached by Workbox. `manifest.json` and `version.txt` are network-first (4 s timeout, last answer as the fallback). The loader asks for each data file as `<file>?v=<first 16 hex of its sha256>`, so a new build is a new URL: data files are cache-first by URL, only the ones the app actually fetched (the days the user opened) are stored, and every fresh manifest evicts entries it no longer names. Map tiles (OpenTopoMap) get a runtime cache of at most 300 tiles and 7 days, never precached. On the very first visit the app waits (at most 4 s) for the worker to take control before fetching data, so that first load is cached too.

---

## 5. Data formats

### 5.1 Timetable (`shared/timetable.ts`, prototyped in `spike/format.ts`)

- **Pattern:** a group of trips with the same stops, in the same order, with the same pickup and drop-off rules, that **never overtake each other**. Because they never overtake, the right trip at any stop can be found by binary search. The build splits any group where trips overtake. In the spike, nothing needed splitting (5,854 patterns).
- **Times:** `Uint16`, minutes after midnight of the service day. They can go past 1440, because trips keep their service day after midnight. Rounded to the nearest minute.
- **Layout:** a small header followed by typed arrays, with one table of offsets per kind of data:
  - `stopLat/stopLon` (Float32)
  - `patternStopStart`, `patternStops`, `patternStopFlags` (NO_PICKUP=1, NO_DROPOFF=2)
  - `patternTripStart`, `tripTimeStart`, `tripRoute`, `times`
- Not shipped and worked out when the file loads (about 70 ms): the list of patterns at each stop, and walking transfers to stops within 500 m. Walking time is straight-line distance × 1.3 at 75 m/min.
- Possible later saving: store each trip's start time plus a stop-time profile shared by the whole pattern, instead of every time.

### 5.2 Trails (`shared/trails.ts`)

- **Piece:** a continuous line built by joining one OSM relation's ways end to end (gaps under 30 m are bridged). It stores the relation id, the name (or a generated one, §6.3), the colour from `osmc:symbol`, the network, a point every 50 m with its distance along the trail, and the cumulative climb in **both** directions.
- **Access point:** for each stop within 2 km walk of the piece (straight line × 1.3), the point on the piece closest to it. Points are thinned so there's at most one per 500 m stretch, keeping the closest stop. _(Improvement: keep every stop near an access point, so any of them can be used for boarding.)_
- **Section:** (piece, start access point, end access point, direction) with the trail length, climb, walking distance at both ends, total walking distance, and Naismith minutes. Sections are 3–25 km of trail. Both directions are stored, because the climb differs.

---

### 5.3 Route shapes (`shared/shapes.ts`, built by `build/shapes.ts`)

- **Keyed by stop pair, not by pattern.** Pattern ids differ between day files, but the road between two consecutive stops doesn't. The file has one polyline per ordered pair of consecutive stops (a, b) that some trip of the built days rides, in the shared stop numbering. A ride from pattern position i to j is the pairs (s_i, s_i+1) … (s_j-1, s_j) joined: no per-stop offsets, no per-day mapping file, one file for all days. Many lines share a street's stop pairs, which is most of the deduplication.
- **Matching:** per distinct (shape_id, stop sequence), each stop's candidates are the local minima of its distance to the shape within 150 m; a Viterbi pass picks candidates that never go back along the shape with the least total distance (loop lines, a stop served twice). Each pair's cut is simplified (Douglas–Peucker, 10 m) and quantized to 1e-5° (delta + varint). A pair two trips drive differently gets the polyline of the most trip-days; a cut more than 4× the straight line (+1.5 km) is dropped.
- **Fallback:** a pair with no polyline (no shape in the feed, or the stops are far from it) is drawn straight. Israel Railways trips have **no `shape_id`** in the MOT feed, so trains are straight.
- Measured on 14 days from 2026-12-17: 50,903 pairs, 0.93 MB gzip; 95.0% of patterns fully along shapes, 3.6% partly; a stop is a median 5.0 m (p95 5.5 m) from its point on the shape; the step takes about 7 s of the build.

## 6. Algorithms

### 6.1 One search

1. **Find the stops near you:** stops within 1 km of the origin, with walking times.
2. **Forward RAPTOR** from those stops at the departure time, with up to 4 rides. Gives `earliest[s]`, the earliest arrival at every stop.
3. **Backward RAPTOR** to those stops, with a deadline of "home by". Gives `latest[s]`, the latest departure from every stop.
4. **Check every section:**
   `start = earliest[section.from.stop]`
   `end = latest[section.to.stop]`
   `margin = end − (start + hikeMinutes)`
   Keep the section if `margin ≥ 0`, both travel legs are within the transport limit, and the hiking time is in the chosen range.
5. **Group, rank** (§6.4) and **flag** the results (margin under 60 minutes; Fridays).
6. **Rebuild the journeys** only for the results that are shown. RAPTOR keeps a label for each number of rides, so the app can offer the option with fewer changes when it's only a few minutes slower.

**Map area.** The results map's visible box is a filter (`SearchParams.area`): a section is kept only if its start access point is inside, before step 5 picks each trail's best section and its other options. So a long trail shows up wherever its sections start, as its best section there. The favourite lookup (`focus`) ignores the area; the empty state's suggestions count trails in it. Steps 1–4 don't depend on the area, so the search keeps them per loaded day and a rerun that changes only the area (or the result limit, or the focus) reuses them: on the country's data a full search takes about 200–300 ms in Node and an area rerun 1–6 ms (the first rerun with no results also works out the suggestions once, about 140 ms).

Measured in Node on the spike data: forward **about 20 ms**, backward **about 20 ms**, checking all 27,400 sections **3 ms**.

### 6.2 RAPTOR details

- Rounds: 1 = first ride. Changing vehicles needs **2 minutes** (no extra time is added for the first ride). One walking transfer is allowed after each ride.
- Pickup and drop-off rules are respected (some stops are drop-off only or pickup only).
- **Backward RAPTOR** mirrors the forward one: scan patterns from the end, pick the latest trip that arrives in time, and take the latest departure.
- The search is for one service day only. Trips running past midnight on the same service day are fine. Travel across two service days isn't supported in v1.

### 6.3 Generated trail names

Unnamed pieces get a **generated** name, stored with `nameGenerated: true`. The UI always marks it, for example by showing it in italics with a "generated name" tag, so nobody takes it for an official name.

Recipe, in order of preference:

1. `"<Colour> trail · <feature>"`, where the feature is the nearest named stream or valley (`waterway=stream|river|wadi`, `natural=valley`) that runs along the piece: within 300 m for at least 30% of its length. Example: _Red trail · Nahal Kziv (generated name)_.
2. Otherwise the nearest named peak or viewpoint (`natural=peak`, `tourism=viewpoint`) within 1 km.
3. Otherwise the nearest settlement (`place=village|town|city|kibbutz|moshav`): _Blue trail near Tzur Hadassah (generated name)_.
4. Otherwise `"<Colour> trail #<ref>"`.

Both Hebrew and English versions are made, from the feature's `name:he` and `name:en` (falling back to `name`).

### 6.4 Ranking and grouping

- **Problem:** in the spike, ranking by hiking time ÷ travel time put trails through cities first (the top result was the Israel National Trail through north Tel Aviv). Long trails also produce thousands of near-identical sections.
- **Nature score** (worked out in the build): the share of a section's trail length outside built-up land in OSM. Built-up land is `landuse=residential|commercial|industrial|retail`, plus settlement `place` polygons except where they are green land (forest, farmland, orchards, scrub, nature reserves, protected areas and the like; city parks and lawns stay built-up). A built-up `landuse` polygon over 5 km² is treated like a place polygon: some towns are tagged with one such polygon over the whole municipality, forests and valleys included. Sections under 50% nature are left out by default.
- **Score (first version):**
  `score = natureShare × min(1, hikeMinutes / desiredHikeMinutes) × hikeMinutes / (hikeMinutes + travelOut + travelBack)`
  To be tuned against real use.
- **Grouping:** at most one result per (piece, 10 km stretch of trail), showing the best-scoring section. The detail view can show other sections in the same group.

### 6.5 Hiking time

`minutes = 15 × km(trail + walks to and from stops) + climb_m / 10`. Climb is summed with 3 m hysteresis on a profile sampled every 50 m, to smooth out noise in the elevation data (3 m rather than 5 m: it matched the published climbs of the known hikes better). Only climbing counts; descent doesn't (plain Naismith's rule).

---

## 7. Spike results (2026-12-14)

### Timetable (`spike/build-day.ts`, `spike/run.ts`), Tuesday 2026-12-15

|                                                     |                                                   |
| --------------------------------------------------- | ------------------------------------------------- |
| Active services / trips / routes                    | 13,735 / 123,964 / 6,478                          |
| Scheduled stops (4,507,564) / stops in use (30,771) |                                                   |
| Patterns                                            | 5,854 (none needed splitting)                     |
| Timetable file                                      | 10.7 MB raw · **3.6 MB gzip** · 2.2 MB brotli     |
| Metadata                                            | 3.3 MB raw · 0.5 MB gzip                          |
| Build time for one day                              | about 28 s (mostly reading `stop_times.txt`)      |
| Prep after loading                                  | 70 ms (456k walking transfers)                    |
| Forward / backward RAPTOR from Azrieli, Tel Aviv    | **about 20 ms / about 20 ms**                     |
| Stops reached                                       | 30,754 / 30,771 going out; 30,750 have a way home |

Sample journeys looked right. Kiryat Shmona: direct bus 845, 08:08 → 10:40. Mitzpe Ramon: train to Be'er Sheva, then bus 64, arriving 11:09; last bus back 19:17. Eilat: arrive 13:18, leave by 18:15. One flaw: Be'er Sheva was reached with 3 rides at 09:43, when one ride arriving a little later is probably better. §6.1 step 6 handles this.

### Trails (`spike/trails.ts`)

|                                                          |                                                                                        |
| -------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Relations / length                                       | 1,727 / 10,695 km                                                                      |
| Join into one piece                                      | 1,566 (91%). 232 breaks overall. 89% of each relation's length is in its longest piece |
| Pieces ≥ 1 km                                            | 1,478                                                                                  |
| Pieces with ≥ 2 access points                            | **713** (most of the rest are in the desert, with no transport)                        |
| Directed sections, 3–25 km                               | **27,426**. Under 3 h: 11,302; 3–6 h: 11,711; over 6 h: 4,413                          |
| Geometry at 100 m detail                                 | 0.85 MB raw · **0.27 MB gzip**                                                         |
| Feasible 3–6 h hikes from Tel Aviv, Tuesday, 08:00–23:00 | **11,522** sections on 73 different pieces                                             |

Sample results that looked right: Jerusalem Trail (20.8 km, +441 m), Haifa Wadis Trail (18.7 km, +760 m), Nahal Kisalon (arrive 08:54, last ride home 22:10), Sanhedrin Trail, Megiddo Trail, Sea Trail.

---

## 8. Risks and open issues

| Issue                                                                      | Status / plan                                                                                          |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| Can GitHub's build machines (outside Israel) download the Ministry's file? | Doesn't matter for now: builds run locally (step 8). Check it before taking scheduled builds off hold. |
| Overpass is unreliable                                                     | Build from the Geofabrik extract (§3).                                                                 |
| Unnamed trails (83%)                                                       | Generated names (§6.3).                                                                                |
| Trails through cities rank first; near-duplicate sections                  | Nature score and grouping (§6.4).                                                                      |
| Trips with too many changes when a simpler one is nearly as fast           | Use the per-ride-count labels (§6.1 step 6).                                                           |
| Stop numbers must match across days                                        | One shared numbering for all 14 days (§4).                                                             |
| Trains have no line number or city                                         | Use `route_long_name` and `translations.txt`.                                                          |
| Access point thinning keeps only one stop per 500 m                        | Keep every nearby stop (§5.2).                                                                         |
| The schedule changes after a build                                         | Rebuild locally about once a week + 14 days ahead; show the build date; disclaimer.                    |
| Elevation noise in canyons and on cliffs                                   | 3 m hysteresis, checked against known hikes (build/test/known-hikes.json).                             |
| Hiking time is an estimate; desert trails are slow                         | Show it as an estimate. Personal speed factor later.                                                   |

---

## 9. Implementation plan

Each step ends in a working state. "DoD" is the definition of done: the checks that must pass before the step counts as finished.

### 🏁 MVP milestone: the first end-to-end flow

**The MVP is the first point where you can open the app on your phone, use your location, search, and see real hikes you can reach by transport.** It's reached part way through the plan: it takes the minimum of steps 0–6 and leaves the rest for afterwards. Each step below is tagged:

- **[MVP]**: the whole step is needed.
- **[MVP-lite]**: only the part listed under "MVP cut" is needed before the MVP; the rest of the step comes after.
- **[post-MVP]**: comes after the MVP.

| Step                     | MVP cut                                                                                                                                                                                                                                                |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 0 Repo                   | All of it.                                                                                                                                                                                                                                             |
| 1 Shared format + RAPTOR | All of it except the "fewer rides" option. The unit tests stay: everything else trusts this code.                                                                                                                                                      |
| 2 Timetable build        | **The next 3 days** instead of 14, the shared stop numbering, and `meta` with Hebrew names only. No translations, no check that two builds produce identical files.                                                                                    |
| 3 Trail build            | Pieces, access points, sections, elevation and Naismith time. **Names:** the OSM name, otherwise a plain fallback `"<Colour> trail #<ref>"` marked as generated. **No** nature score, no name made from nearby features, no check against known hikes. |
| 4 App shell              | Vite + React + the data loader + the Web Worker. English only. No installable app, no offline use. A one-line disclaimer.                                                                                                                              |
| 5 Search                 | The form plus geolocation, then RAPTOR and checking every section, all in the worker. Map picking falls back to a city dropdown.                                                                                                                       |
| 6 Results list           | Ranked by hiking time ÷ travel time, **one result per trail piece**, cards with times, distance, climb, lines and the "last bus" warning. Tapping a card expands the leg list as plain text. No map (the browse map came after, step 6).               |
| 7 Detail view            | Not in the MVP. The expanded leg list stands in for it.                                                                                                                                                                                                |
| 8 Deploy                 | Not in the MVP. It runs locally with `pnpm dev` on the laptop and is opened on the phone over the local network (`vite --host`). The data is built locally.                                                                                            |

**MVP DoD**

- From a fresh clone: `pnpm build:data && pnpm dev` produces the data and serves the app, with no manual steps in between.
- On a phone on the same Wi-Fi: allow location, pick tomorrow, leave at 08:00, transport ≤ 2 h each way, hiking 3–6 h → see a ranked list in ≤ 3 s after the data loads.
- Every result's legs hang together: walk → ride(s) → hike → ride(s) → home. Times only go forward, and the return arrives by the "home by" time.
- Spot check: for 3 results picked at random, the transit legs match what Google Maps or Moovit shows for the same date and time (within a few minutes).
- Generated names are visibly marked.

**After the MVP**, in this order:

1. Deploy (step 8), so it can be used away from home Wi-Fi.
2. Detail view with a map (step 7).
3. Better ranking: the nature score and grouping (step 6).
4. Names made from nearby features and the check against known hikes (step 3).
5. 14 days of data (step 2).
6. Hebrew and right-to-left layout, installable app, offline use (step 4).
7. Polish (step 9).

### Parallel work and model choice

Subagents can do the work. Each one starts cold, reads this document and the code, works in its **own git worktree** (`isolation: worktree`), and reports back. Their branches are reviewed against the step's DoD and merged by the main session. Running lanes in parallel saves time, not tokens. The real limit is how many branches you can review at once.

**Up to the MVP**

| Phase | Work                                                                                                                            | Parallel?                                                         | Model                               | Why this model                                                                                           |
| ----- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------- |
| 1     | Step 0: repo setup                                                                                                              | No. It's small and everything depends on it                       | **Sonnet 5.5**, or the main session | Routine scaffolding                                                                                      |
| 2     | Step 1: shared format, RAPTOR, **and the types for `meta`, `manifest` and `trails`**                                            | No. This fixes the shared formats, so the lanes can't drift apart | **Opus 5.5, main session**          | The base everything builds on. The main session already has the spike code and every decision in context |
| 2b    | Review of step 1 before the lanes start (a fresh subagent, not the session that wrote it)                                       | No                                                                | **Opus 5.5**                        | A mistake here spreads into every lane, so this is where extra care pays off most                        |
| 3     | **Lane A:** step 2, MVP cut (3 days of timetables + `meta`)                                                                     | ✅ in parallel with B and C                                       | **Sonnet 5.5**                      | Well specified; the spike already shows how                                                              |
| 3     | **Lane B:** step 3, MVP cut (sections, simple name fallback). Uses the spike's stop data in `.cache/out` until lane A is merged | ✅                                                                | **Opus 5.5**                        | Messy data that needs judgment (gaps, loops, cleanup rules). The lane most likely to go wrong            |
| 3     | **Lane C:** step 4, MVP cut (Vite, React, loader, worker). Uses a small generated sample of the data                            | ✅                                                                | **Sonnet 5.5**                      | Standard front-end setup                                                                                 |
| 4     | Merge A, then B, then C, checking each against its DoD; run on real data                                                        | No                                                                | **Opus 5.5, main session**          | Needs the whole picture                                                                                  |
| 5     | Steps 5 → 6, MVP cut (search, then results)                                                                                     | No. Both change the same app code, and step 5 needs real data     | **Opus 5.5**                        | Where correctness bugs would hide: times, margins, Fridays, rebuilt journeys                             |
|       | **🏁 MVP**                                                                                                                      |                                                                   |                                     |                                                                                                          |

**After the MVP**

| Work                                                                                      | Parallel?                                      | Model                                                |
| ----------------------------------------------------------------------------------------- | ---------------------------------------------- | ---------------------------------------------------- |
| Step 8: deploy script (`pnpm deploy`)                                                     | ✅ only touches `scripts/`                     | **Haiku 5.5** or Sonnet 5.5                          |
| Data improvements: 14 days (step 2), nature score and names from nearby features (step 3) | ✅ only touches `build/`                       | **Sonnet 5.5** (Opus 5.5 if the results need tuning) |
| Step 7: detail view with a map                                                            | ✅ only touches the results UI in `app/`       | **Sonnet 5.5**                                       |
| Rest of step 4: Hebrew, right-to-left layout, installable app, offline                    | ❌ on its own, because it changes every screen | **Sonnet 5.5**                                       |
| Step 9: polish                                                                            | Per item                                       | Per item                                             |

**Other rules**

- Read-only code searches and lookups use **Haiku 5.5**.
- **Fable 5.2 isn't used.** When a problem stays stuck, the main session (Opus 5.5) takes it over.
- Every subagent gets the same instruction: _"Read `TECH_DESIGN.md`. Do step N (the MVP cut, if before the MVP). You're done when every item in that step's DoD passes. Don't change `shared/` without flagging it in your report."_
- Relative cost, per million tokens in and out: Haiku 5.5 $0.10 / $0.50 · Sonnet 5.5 $2 / $10 · Opus 5.5 $4 / $20. In Claude Code this mostly shows up as how fast the plan's limits are used, not as a bill.

### Step 0: Set up the repo [MVP]

- `git init`. Install Node and pnpm through mise (pinned in `.mise.toml`).
- pnpm workspace with `shared/`, `build/`, `app/`. Strict TypeScript, Vitest, ESLint and Prettier.
- `.gitignore`: `.cache/`, `dist/`, `data/` output. Keep `spike/` as reference code, outside the workspace.
- One local command, `pnpm check`, runs typecheck, lint and tests. There's no CI for now (see "On hold").

**DoD**

- `pnpm i && pnpm check` passes on a fresh clone.
- `TECH_DESIGN.md` is committed.

### Step 1: Shared timetable format and RAPTOR [MVP-lite]

- Move `spike/format.ts` and `spike/raptor.ts` into `shared/` and clean them up: one shared index type, no module-level state, typed journey legs. Use the rewritten `journey()` from the spike.
- Add pickup and drop-off rules, a configurable transfer time, and per-ride-count results (Pareto on arrival time × number of rides).
- Add a test helper that builds a tiny timetable from a GTFS-like description written in the test.

**DoD**

- Unit tests cover:
  - a direct ride
  - one transfer, with the transfer time respected
  - a walking transfer
  - a no-pickup or no-drop-off stop that is never used for boarding or alighting
  - a trip running past midnight
  - picking the earliest trip by binary search
  - backward RAPTOR matching forward on a symmetric case
  - fewer rides chosen when it's within N minutes
  - an encode/decode round trip
- Run against the spike's 2026-12-15 data, the results match the spike for the 6 sample destinations.

### Step 2: Timetable build [MVP-lite]

- `build/src/gtfs.ts`: download (with retries and a check on the file), unzip, and stream `stop_times`.
- One shared stop numbering across all 14 days. Write `tt-YYYYMMDD.bin.gz` for each of the next 14 days.
- `meta.json.gz`: stops (code, Hebrew name, English name from `translations.txt`, city), routes (short name or, for trains, a long name; agency name; type).
- `manifest.json` with the dates, content hashes and source timestamps.
- Command: `pnpm build:data --days 14 --out dist/data`.

**DoD**

- One command produces 14 day files, `meta` and `manifest`, starting from an empty `.cache`.
- Each day file is ≤ 5 MB gzip. The whole run takes ≤ 10 minutes on a laptop.
- A test checks every day file for the right stop count and for trips that never overtake within a pattern.
- Trains show a readable name and city.
- Re-running with the same input gives identical files (same hashes).

### Step 3: Trail build [MVP-lite]

- `build/src/osm.ts`: download the Geofabrik `.osm.pbf` and read the `route=hiking` relations with their way geometry. Also read the features used for naming (streams, valleys, peaks, viewpoints, settlements) and the built-up land-use areas.
- Join ways into pieces, sample every 50 m, add elevation (SRTM, cached), find access points (keeping all stops near each point), cut sections, and calculate Naismith time and the nature score.
- Generate names (§6.3) with the `nameGenerated` flag, in Hebrew and English.
- Write `trails.bin.gz`.

**DoD**

- Counts are within ±5% of the spike: about 1,700 relations, about 1,480 pieces, ≥ 700 pieces with access points.
- **Every** piece has a name. Every generated name has `nameGenerated: true`, and a test enforces it.
- A check against 5 well-known hikes (for example Nahal Kziv, Nahal Amud, Nahal Kisalon, a Jerusalem Trail section, Nahal David): distance within ±10% and climb within ±25% of published figures. The list and the reference figures are kept in `build/test/known-hikes.json`.
- `trails.bin.gz` is ≤ 2 MB.
- The build doesn't use Overpass.

### Step 4: App shell [MVP-lite]

- Vite + React + TypeScript, installable as an app (`vite-plugin-pwa`), with a service worker that caches the app and the data files.
- Translations in English and Hebrew; the Hebrew layout is right-to-left. The language follows the browser and can be switched by hand.
- A data loader: `manifest` → `meta` + `trails` + the day file, unpacked with `DecompressionStream`, then moved into the Web Worker without copying.
- Disclaimer and data credits in an "About" sheet, plus the data build date.

**DoD**

- Installable on Android Chrome (passes Lighthouse's install checks).
- After one load, reopening with no network shows the shell and the cached day.
- Switching language flips the whole layout right-to-left with no broken layout on a 360 px wide screen.
- The About sheet credits OSM (ODbL) and the Ministry of Transport and shows the build date.

### Step 5: Search [MVP-lite]

- A form: date (only dates in the manifest), departure time, the most transport time each way, and a hiking-time range. Location from geolocation, or by tapping the map.
- The worker runs forward and backward RAPTOR and checks every section (§6.1), returning the ranked, grouped results.

**DoD**

- On a mid-range phone, a search takes ≤ 1 s once the data is loaded, and the screen never freezes.
- A test runs the same inputs in Node and in the worker and gets identical results.
- With location permission refused, the app falls back to picking on the map.
- Choosing a date that isn't in the manifest isn't possible.

### Step 6: Results list [MVP-lite]

- Ranking and grouping (§6.4), and the one-with-fewer-changes option (§6.1 step 6).
- Each result card: name (generated names marked), distance, climb, hiking time, leave time, last ride home, return time, the lines used, the nature share. A warning appears when the margin is under 60 minutes, labelled "before Shabbat" on Fridays.
- Empty state with suggestions (leave earlier, allow more transport time, widen the hiking-time range).
- A browse map once a search has run (`app/src/ui/Browse.tsx`, `BrowseMap.tsx`, logic in `browse.ts`): beside the list from 900 px (where no detail is open), else a collapsible strip above it (40% of the screen, shown by default, the choice kept in localStorage). A plain dot at each result's start trailhead (`SearchHit.startLat/startLon`) and a marker for the starting point; hovering a card highlights its pin, tapping a pin highlights the card and opens a small preview card with an Open button. It opens on the whole country. Moving it by hand (400 ms after it stops) or a region chip (seven presets plus All Israel) searches again with `SearchParams.area` = the visible box, or no area when the whole country is in view; the area stays through new searches, and the empty state and its suggestions respect it. A status line reads "N trails in this area · Show all". The map's place and area live in the list's history entry (`history.state.browse`), so Back from a detail restores them; they are not kept across a reload or put in the URL. An answer for a superseded request is dropped (App's search counter).

**DoD**

- From Tel Aviv on a weekday at 08:00, hiking 3–6 h, the top 10 contain no section with a nature share under 50%, and at most one result per trail stretch.
- A Friday search shows the before-Shabbat warning where it applies. A Saturday search before the end of Shabbat returns only what actually runs.
- Generated names are visibly marked in both languages.

### Step 7: Detail view [post-MVP]

- MapLibre with a terrain and trail map style: the section line, start and end markers, the stops, the walks to and from them (dashed), and the transit legs along their route shapes (§5.3; straight where there is none, walks always straight and dashed).
- The leg list: walk → line N (operator) from X at HH:MM → … → hike (km, +m, h) → … → home HH:MM.
- Other sections from the same group.
- A link to open the transit legs in Google Maps or Moovit.

**DoD**

- Every leg in the list matches the rebuilt RAPTOR journey: times are consistent and each leg starts where the previous one ended (a unit test checks this).
- The map fits the whole hike. Map credits are shown.
- Works in both languages.

### Step 8: Deploy [post-MVP]

- `pnpm deploy`: runs `pnpm check`, builds the data (step 2 + step 3) and the app locally, then pushes the result to the `gh-pages` branch. Nothing generated is committed to `main`.
- The downloads in `.cache/` (GTFS, OSM extract, SRTM) are reused when they're fresh enough, so a weekly re-run is quick.

**DoD**

- One command, `pnpm deploy`, publishes a working site at the Pages URL with data dated the same day.
- The `gh-pages` branch is replaced on each deploy instead of adding history, so the repo size doesn't grow with each data build.
- Re-running on the same day with fresh downloads in `.cache/` takes ≤ 15 minutes.

### On hold: CI and scheduled builds

Not part of the plan for now; everything runs locally. Kept here so it can be picked up later:

- `ci.yml`: typecheck, lint and tests on every push.
- `data.yml`: a weekly scheduled build plus a manual trigger that builds the data and the app and deploys to Pages, with caches for `.cache/dem` and the pnpm store.
- Before relying on it, check that GitHub's build machines (outside Israel) can download the Ministry's GTFS file.

### Step 9: Polish (as needed) [post-MVP]

- A personal speed factor (Q10, option c), "home" as a saved place, and favourites.
- Transit legs drawn along the real route shapes.
- Smaller timetable files (§5.1).
- Rating line reliability from Stride's real-time data.

**DoD:** decided per item when it's taken on.
