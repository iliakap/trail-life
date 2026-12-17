---
version: 1
slug: 'src-ui-app-tsx'
primary_target: 'src/ui/App.tsx'
related_targets: ['src/ui/Results.tsx', 'src/ui/Detail.tsx', 'src/ui/SearchForm.tsx']
---

# Surface brief: Trail Transit app (search, results, detail)

Scope: the whole app UI in app/src/ui (search form, results list, detail view, favourites, About sheet, footer, load/error/offline states), English and Hebrew (RTL).
Mode: Operate.
Audience and job: see PRODUCT.md. Planning ahead at home and the morning of, on a phone. Each result leads with the trail itself and the day's timeline.
Constraints: keep every feature, all copy keys and behaviour; layout may change (user approved rearranging). Must not look like Moovit (blue, glossy) or an outdoor brand (hero photos, adventure gloss). Offline PWA: no runtime font or asset fetches from third parties.
Craft bar: Komoot (user-named reference): route stats, elevation profiles, map-led detail, clean cards.

## Direction contract

THESIS: A familiar journey-planner done at Komoot's finish level, where each card answers "what is the hike, and does it fit my day?" at a glance. It refuses the incumbent unstyled form dump, and it refuses the Moovit look of transit blue and gloss.

OWN-WORLD: A light-grey page (#f3f4f6) with white rounded cards (12px radius, soft offset shadow) and ink #111827 / #4b5563. One green, #2f7d4f, is used for primary actions, selection and the hike. Line numbers sit in filled teal pills, train in dark grey. The Shabbat/last-bus state is an amber pill. Each trail has a small swatch in its blaze colour. Type is the system sans stack with tabular figures, and icons are inline SVG at a single stroke weight.

STORY: Users set the date, the starting point, times and pace, then search. The form collapses into a summary bar with Edit. They scan the cards (trail, stats, leg row, leave/home/last ride) and star favourites. Tapping a card opens the detail view, with the map, an elevation profile, the timeline of legs and links to Google Maps. Hebrew mirrors the whole layout.

FIRST VIEWPORT: Before a search: a white header (green app mark, name, עברית, About), then a single form card with the Find hikes button inside the first 844px. After a search: the header, the summary chip bar with Edit, then "N hikes · Sorted by best fit", and cards with a trail thumbnail on the left (an SVG drawn from the real piece geometry), name, stats, leg row and the three-column times block. Two cards fit on a 390x844 screen.

FORM: The category standard ("The usual"), chosen by the user on the decision page from the canon card; seed:0aa8edf7535361d8. Composition follows .impeccable/mocks/decision/canon.html.

FINISH: "unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance"
