# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Hikers in Israel without a car, who want a day hike they can reach by public transport and get home from on the same day. The app started as a personal tool for its owner. Design work now serves any such hiker (confirmed 2026-12-17), which goes further than TECH_DESIGN.md §1, where it is "just the owner for now".

They use it in two situations:

- **Planning ahead:** the evening before or earlier, at home, comparing several hikes and choosing one at leisure.
- **The morning of the hike:** just before leaving, checking the leave time and the first ride.

On-the-trail use, such as checking the last ride home while hiking, is not a main situation for now.

## Product Purpose

Given a date, the earliest time you can leave, the most time you'll spend on transport each way, and a range for hiking time, it lists the marked trail sections you can reach by bus or train and still get home from, ranked by hiking time against travel time. Each result shows the leave time, where the hike starts, distance and climb, the estimated hiking time, the last ride home, the return time, and a "last bus" warning when the margin is under 60 minutes. The detail view shows a map and step-by-step legs: walk → ride → hike → ride → home.

It works when a hiker can trust a result: the trip is real, the ride home exists, and the times match the timetable.

## Positioning

Journey planners like Moovit and Google Maps answer "how do I get to X?". Trail Transit answers "where can I hike today and still get home?". It starts from where you are and your time budget, and finds the trail, including hikes that start and end at different points because a different bus picks you up at the far end. A hike only appears if there's a ride home you can still catch after hiking at your estimated pace.

## Operating Context

- Mobile first, used on a phone. Installable as an app (PWA), and works offline with the data already saved on the device.
- Location from the device (geolocation), or a city or point picked by hand.
- Users check results against Moovit or Google Maps and the official timetables before they leave. The app is for planning and does not replace them.
- Saved on the device only (localStorage): walking pace, a saved home, favourite hikes.

## Capabilities and Constraints

- Static site on GitHub Pages, with no server. All search (RAPTOR) runs in the browser in a Web Worker.
- Data is built ahead of time, one file per day for 14 days, from the Ministry of Transport GTFS feed, OpenStreetMap hiking routes and SRTM elevation. The build date is shown, since the schedule can change after a build.
- Hiking time is an estimate (Naismith's rule, with a personal pace setting). Desert trails can be slower than estimated.
- Fridays: the margin counts against the last ride before Shabbat.
- 83% of OSM trails have no name. Generated names must be clearly marked as generated.
- No live alerts about heat, flash floods, closures or military zones.
- Terms: a **hike** is one result; a **section** is a stretch of a marked trail that starts and ends near a stop; a **leg** is one step of the trip (walk, ride, hike); the **last bus** warning flags a margin under 60 minutes.
- Full product and technical design: `../TECH_DESIGN.md`.

## Brand Commitments

- Name: Trail Transit (the same in Hebrew: "אודות Trail Transit").
- English and Hebrew from day one, with proper right-to-left layout for Hebrew. English is the language checked first; Hebrew must work fully.
- Voice in the current copy: plain, factual, short (for example "Before you go", "No connection: working with the data saved on this device.").
- Existing assets: app icons in `app/icons/` (`icon.svg`, `icon-maskable.svg`), theme colour `#2f7d4f`.

## Evidence on Hand

- Real data: the full GTFS timetable, about 1,700 OSM hiking routes (about 10,700 km) and SRTM elevation, built locally into `dist/data`. A small sample for development comes from `pnpm --filter @trail-transit/shared sample-data <dir>`.
- Required credits, shown in the About sheet: © OpenStreetMap contributors (ODbL), the Ministry of Transport, SRTM, OpenTopoMap.
- There are no testimonials, user numbers or press. Don't make any up.

## Product Principles

1. **Only show trips that work.** A hike with no ride home doesn't appear. Margins, last rides and Shabbat cut-offs are stated plainly, not hidden.
2. **Be honest about uncertainty.** Hiking times are estimates, names may be generated, and the schedule may change. Say so where it matters, and point to the disclaimer.
3. **Answer the planning question first.** When to leave, what you'll hike, when you'll be home: these lead, and the detail comes after.
4. **Both languages are first class.** Every screen works in Hebrew, right to left, as well as in English.
5. **Light and self-contained.** No server and no accounts. Personal data stays on the device, and the app keeps working offline.
