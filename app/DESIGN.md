---
name: Trail Transit
description: Day hikes in Israel you can reach by bus or train and still get home from.
colors:
  page: '#f3f4f6'
  surface: '#ffffff'
  surface-2: '#f9fafb'
  ink: '#111827'
  ink-2: '#4b5563'
  ink-3: '#626a75'
  ink-faint: '#9ca3af'
  line: '#e5e7eb'
  line-strong: '#d1d5db'
  trail-green: '#2f7d4f'
  trail-green-hover: '#286b44'
  trail-green-active: '#225a39'
  trail-green-wash: '#e8f3ec'
  bus-teal: '#1f6f8b'
  train-slate: '#374151'
  amber: '#92400e'
  amber-wash: '#fef3c7'
  red: '#b3261e'
  red-wash: '#fdecea'
  ground: '#edf1ea'
typography:
  headline:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '1.25rem'
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: '-0.01em'
  title:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '1.0625rem'
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: '-0.01em'
  section:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '0.9375rem'
    fontWeight: 700
    lineHeight: 1.4
  figure:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '1rem'
    fontWeight: 600
    lineHeight: 1.4
    fontFeature: "'tnum'"
  body:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '0.9375rem'
    fontWeight: 400
    lineHeight: 1.4
  body-sm:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '0.875rem'
    fontWeight: 400
    lineHeight: 1.4
  label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '0.8125rem'
    fontWeight: 600
    lineHeight: 1.3
  caption:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '0.75rem'
    fontWeight: 400
    lineHeight: 1.4
  data-label:
    fontFamily: "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif"
    fontSize: '0.6875rem'
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: '0.04em'
rounded:
  swatch: '2px'
  pill: '7px'
  sm: '8px'
  control: '10px'
  card: '12px'
  sheet: '16px'
  full: '999px'
spacing:
  xs: '4px'
  sm: '8px'
  md: '12px'
  lg: '16px'
  xl: '20px'
components:
  button-primary:
    backgroundColor: '{colors.trail-green}'
    textColor: '{colors.surface}'
    rounded: '{rounded.control}'
    padding: '10px 16px'
    height: '48px'
    width: '100%'
  button-primary-hover:
    backgroundColor: '{colors.trail-green-hover}'
  button-primary-active:
    backgroundColor: '{colors.trail-green-active}'
  button-primary-disabled:
    backgroundColor: '{colors.line}'
    textColor: '{colors.ink-3}'
  button-secondary:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    padding: '10px 16px'
    height: '44px'
  button-secondary-hover:
    backgroundColor: '{colors.surface-2}'
  text-button:
    textColor: '{colors.ink-2}'
    rounded: '{rounded.sm}'
    padding: '6px 8px'
    height: '36px'
  text-button-hover:
    backgroundColor: '{colors.page}'
    textColor: '{colors.ink}'
  input:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.ink}'
    typography: '{typography.body}'
    rounded: '{rounded.control}'
    padding: '0 12px'
    height: '44px'
  choice-selected:
    backgroundColor: '{colors.trail-green-wash}'
    textColor: '{colors.ink}'
    rounded: '{rounded.control}'
    height: '44px'
  card:
    backgroundColor: '{colors.surface}'
    rounded: '{rounded.card}'
    padding: '14px'
  chipbar:
    backgroundColor: '{colors.page}'
    textColor: '{colors.ink-2}'
    typography: '{typography.label}'
    rounded: '14px'
    padding: '10px 10px 10px 14px'
  edit-button:
    backgroundColor: '{colors.surface}'
    textColor: '{colors.trail-green}'
    rounded: '{rounded.control}'
    padding: '8px 12px'
    height: '36px'
  edit-button-hover:
    backgroundColor: '{colors.trail-green-wash}'
  line-pill-bus:
    backgroundColor: '{colors.bus-teal}'
    textColor: '{colors.surface}'
    typography: '{typography.label}'
    rounded: '{rounded.pill}'
    padding: '3px 8px'
  line-pill-train:
    backgroundColor: '{colors.train-slate}'
    textColor: '{colors.surface}'
    typography: '{typography.label}'
    rounded: '{rounded.pill}'
    padding: '3px 8px'
  warning-pill:
    backgroundColor: '{colors.amber-wash}'
    textColor: '{colors.amber}'
    typography: '{typography.caption}'
    rounded: '{rounded.full}'
    padding: '3px 9px 3px 7px'
  tag:
    backgroundColor: '{colors.page}'
    textColor: '{colors.ink-2}'
    typography: '{typography.caption}'
    rounded: '{rounded.full}'
    padding: '1px 7px'
  trail-thumb:
    backgroundColor: '{colors.ground}'
    rounded: '{rounded.control}'
    size: '76px'
  star:
    textColor: '{colors.ink-faint}'
    rounded: '{rounded.full}'
    size: '40px'
  star-on:
    textColor: '{colors.trail-green}'
---

# Design System: Trail Transit

## Overview

**Creative North Star: "The Trailhead Timetable"**

A familiar journey planner finished to the level of a good route app: light-grey page, white rounded cards, one green. Every result card answers two questions before anything else: what is the hike, and does it fit my day. The trail leads (its real shape as a thumbnail, its blaze colour beside its name, distance, climb and hiking time), then the day's timeline (walk, line pills, hike, lines back), then the three numbers that decide the trip: when to leave, when you're home, and the last ride.

The system is deliberately quiet so the data can be read at a glance on a phone the evening before or the morning of. It has one accent, one type family, one icon stroke, one card shape and one shadow. It refuses the transit-app look of saturated blue and glossy gradients, and the outdoor-brand look of hero photography and adventure styling. Colour comes from what the data is (the trail's blaze, the bus or train, a Shabbat warning), never from decoration.

Hebrew is first class: the layout is written in logical properties and mirrors completely, directional icons flip, and the map, elevation chart and kilometre axis stay left-to-right because they are geography, not text.

**Key Characteristics:**

- Grey page (`page`), white cards (`card` radius 12px) with one soft ambient shadow.
- A single green (`trail-green`) for primary actions, selection, the hike and the favourite star.
- Line numbers in filled pills: teal for buses, slate for trains.
- Amber is reserved for time risk (last bus, Shabbat cut-off).
- System sans with tabular figures for every time and distance.
- Inline SVG icons on a 24-unit grid at one stroke weight (1.75).

## Colors

A neutral grey-and-white ground with one green accent, plus a small set of meaning-bound colours for transport modes, risk and the trails themselves.

### Primary

- **Trail Green** (#2f7d4f): primary buttons, links, focus rings, selected choices, the selected-card ring, the hike icon and hike step dot, the starred star, the elevation line, the pace slider fill, the end marker on map and thumbnail. Also the PWA theme colour. Hover darkens to **Trail Green Hover** (#286b44), press to **Trail Green Active** (#225a39).
- **Green Wash** (#e8f3ec): the fill behind a selected choice (starting point, city) and the hover of green text buttons (Edit, Back).

### Secondary

- **Bus Teal** (#1f6f8b): bus line-number pills and ride step dots in the timeline.
- **Train Slate** (#374151): train pills.

### Tertiary

- **Amber** (#92400e) on **Amber Wash** (#fef3c7): the last-bus and Shabbat warning pills, the offline badge, a late "Last ride" figure, and warning hints.
- **Red** (#b3261e) on **Red Wash** (#fdecea): load and search errors only.
- **Trail blazes** (from `colours.ts`: red #d32f2f, blue #1565c0, green #2e7d32, black #212121, orange #ef6c00, yellow #f9a825, white #ffffff, purple #7b1fa2, brown #6d4c41; unknown #e65100): data, not palette. They colour only the trail itself: the name swatch, the thumbnail line and the map line, each with a white or dark casing so light blazes still read.

### Neutral

- **Page Grey** (#f3f4f6): the page background, the chip bar's inner fill, tags, hover of text buttons.
- **Surface** (#ffffff) and **Surface 2** (#f9fafb): cards and controls; Surface 2 is the hover and press fill of rows and secondary buttons.
- **Ink** (#111827), **Ink 2** (#4b5563), **Ink 3** (#626a75): primary text, secondary text (facts, hints), and tertiary text (sub-lines, placeholders, data labels). Ink 3 holds 5:1 on Page Grey and 5.5:1 on white.
- **Ink Faint** (#9ca3af): non-text only: control hover borders, the idle star, leg-row chevrons, walk step dots, row chevrons. In the build this is a raw literal, not yet a custom property.
- **Line** (#e5e7eb) and **Line Strong** (#d1d5db): hairline dividers inside cards and the timeline rail; control borders.
- **Ground** (#edf1ea): the pale land tone behind a trail thumbnail.

### Named Rules

**The One Green Rule.** Green means "act here, this is selected, or this is the hike". If something is green and is none of those, it is wrong.

**The Data Owns Colour Rule.** Every hue other than green and the neutrals is bound to a meaning: teal is a bus, slate is a train, amber is time risk, red is an error, and blaze colours are the trail. None is used as decoration.

## Typography

**Font:** the system sans stack (-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Noto Sans Hebrew', Arial, sans-serif). The app is an offline PWA and fetches no fonts; the system face keeps it fast and reads natively in both scripts. All times and distances use tabular figures (`.num`, `time`, the detail view and the times block).

### Hierarchy

The scale steps at about 1.125 (12, 13, 14, 15, 17, 20 px).

- **Headline** (700, 1.25rem, 1.3, -0.01em): the detail view's trail name and the About sheet title.
- **Title** (650, 1.0625rem, 1.3, -0.01em): a result card's trail name; the same size at 700 for the brand, the results count and empty-state titles.
- **Section** (700, 0.9375rem): card and section titles (Elevation profile, Favourites, timeline groups).
- **Figure** (600, 1rem, tabular): the Leave / Home / Last ride values.
- **Body** (400, 0.9375rem, 1.4): base text and form controls.
- **Body small** (400, 0.875rem): trail facts, timeline steps, notices, About text (line-height 1.5).
- **Label** (600, 0.8125rem, 1.3): form labels, line pills; at 400 for hints and the chip-bar summary.
- **Caption** (400, 0.75rem): sub-lines under facts, legends, footer, tags and warning pills (600).
- **Data label** (600, 0.6875rem, 0.04em, uppercase): only the column labels of the times block (Leave, Home, Last ride); at normal case for the elevation chart's axis values.

**The Tabular Time Rule.** Any clock time, duration, distance or climb is set with tabular figures so columns of cards line up.

## Layout

Mobile first. One column of cards with 12px page padding and 12px gaps (10px between result cards); card padding is 14px for result cards and 16px for form, detail, timeline and link cards. Spacing moves in steps of 4 (4, 8, 12, 16, 20), with 6, 10 and 14 used for tight inner gaps.

- **Header:** white, 10px 16px, a 28px green app mark, the name, then the language switch and About as text buttons. Content is capped at 1440px.
- **Before a search:** a single form card; rows are two-column grids (date row 1.3fr / 1fr). Controls and choices are 44px tall, the primary button 48px and full width.
- **After a search:** the form collapses into a chip bar (a summary line in a Page Grey rounded strip with a white Edit button), then the browse map (below 900px), then "N hikes · Sorted by best fit", then cards.
- **Browse map:** a row of region chips (scrolling sideways on a phone, wrapping on a wide screen), a "N trails in this area · Show all" line while an area is set, and the map (card radius and shadow, left-to-right in Hebrew). Below 900px it is a strip 40% of the screen tall above the list, with a Hide map / Show map text button at the end of the chip row; two fingers move it so the page still scrolls. From 900px it fills the pane beside the list whenever no detail is open.
- **Result card anatomy:** a 76px trail thumbnail at the start, name with blaze swatch, facts, sub-line; a leg row; a hairline; a three-column times block; optional warning pills. The star sits in the top end corner (6px inset). Two cards fit on a 390×844 screen.
- **Detail:** a stacked column (gap 12px): back link, title card with times, the map (18rem tall), legend, elevation profile (120px chart), timeline of legs, links, other options.
- **Breakpoints:** below 600px the About dialog becomes a bottom sheet. From 900px the main area becomes a grid of a 440px list and the detail (or the browse map) beside it, sticky and independently scrolling; there the detail title card drops its card chrome, back link and times (they are on the highlighted card) and the map grows to 24rem.
- All direction-sensitive spacing uses logical properties; RTL overrides exist only where padding is asymmetric.

## Elevation & Depth

Flat cards on a grey page, lifted by one soft ambient shadow. Depth says "this is a card", never "this is special". Interaction deepens the shadow slightly; selection is a green ring, not a bigger shadow.

**Shadow Vocabulary**

- **card** (`0 1px 2px rgb(17 24 39 / 0.06), 0 2px 8px rgb(17 24 39 / 0.06)`): every card, the map, the wide-screen chip bar.
- **card-hover** (`0 1px 2px rgb(17 24 39 / 0.08), 0 4px 14px rgb(17 24 39 / 0.1)`): a result card under the pointer.
- **selected-ring** (`0 0 0 2px #2f7d4f`, stacked on card): the result shown in the detail pane.
- **raised-control** (`0 1px 2px rgb(17 24 39 / 0.08)`): the Edit button sitting in the grey chip bar.
- **knob** (`0 1px 3px rgb(17 24 39 / 0.2)`): the pace slider thumb; map markers use `0 1px 3px rgb(17 24 39 / 0.35)`.
- **sheet** (`0 10px 40px rgb(17 24 39 / 0.25)`, over a `rgb(17 24 39 / 0.45)` backdrop): the About dialog only.

**The One Lift Rule.** A surface has the card shadow or none. Nothing gets a hard offset shadow, a glow, or a bigger shadow to look important.

## Shapes

Soft, consistent rounding by size: 12px for cards and the map, 10px for controls, buttons, thumbnails and warning boxes, 8px for small hit targets (text buttons, list rows, the app mark), 7px for line pills, fully round for tags, warning pills, the star and markers, 16px for the About sheet (top corners only as a bottom sheet). The blaze swatch is a 14×6px bar at 2px.

Borders are hairlines: Line between sections inside a card, Line Strong around controls. Thumbnails clip to their radius. Map markers are circles with a 2px white (end) or ink (start) border, lettered A and B.

## Components

### Buttons

Plain and solid; the green is earned by the one main action per view.

- **Primary** ("Find hikes", About's close): full width, 48px, Trail Green with white 1rem/600 text, 10px radius. Hover darkens, press darkens further and nudges down 1px, disabled goes Line grey with Ink 3 text.
- **Secondary** (Google Maps links, retry): white, 1px Line Strong border, Ink text; hover border goes Ink Faint over Surface 2. Small variant is 34px, 0.8125rem.
- **Text button** (header actions, Use my location, Set home): no fill, Ink 2 (or green, 600, for in-form actions), 8px radius; hover fills Page Grey.
- **Back** and **Edit**: green 600 text with an icon; hover fills Green Wash. Edit is a white raised chip inside the grey chip bar.
- **Focus** everywhere: a 2px Trail Green outline at 2px offset (1px on inputs, which also turn their border green).

### Inputs and choices

44px controls, white, 1px Line Strong border, 10px radius, 12px inline padding; native selects get a 16px chevron at the end. The starting-point choices (my location, a city) are segment buttons with a green icon; the one in use is tinted Green Wash with a green border, and a chosen city select gets the same treatment. The pace slider is a 6px track filled green up to the value with a white, green-ringed thumb, and the fill direction flips in RTL.

### Chip bar

The collapsed search: a 14px-rounded Page Grey strip on a white band under the header, summary text in Ink 2 with key values bold in Ink, and the Edit button at the end. From 900px it becomes a white card with the card shadow.

### Result card (signature)

The card described under Layout. The thumbnail draws the section's real geometry in its blaze colour over Ground with a casing, a white start dot ringed in Ink and a green end dot (omitted for loops). The leg row reads walk icon, chevrons, line pills, the green hike icon, then "back" with return pills pushed to the end in caption size. The times block uses Data label over Figure, with a caption line under each; a late last ride turns amber. Hover deepens the shadow; press fills Surface 2; the detail-pane selection adds the green ring.

### Browse map

Pins are plain dots at each hike's start trailhead in the start marker's look (white, 2px Ink ring). The card under the pointer turns its pin into a larger dot in the trail's blaze colour with its casing; a tapped pin is the blaze colour inside a 3px green selection ring, and its card gets the selected ring. The starting point is an Ink dot ringed in white. A tapped pin opens a preview card over the map (bottom on a phone, top left beside the list): swatch and name, km and hiking time, travel there and back with a teal bus icon, and a green Open button. Region chips are round white pills with a Line Strong border; the chip in use takes the selected-choice look (Green Wash, green border). While a new area is searched, the old list stays, dimmed.

### Line pills and warning pills

Line numbers in filled 7px-radius pills with a mode icon (teal bus, slate train, white text, 600, tabular). Last-bus and Shabbat warnings are amber fully round pills with a warning icon. A generated trail name is italic with a round grey "generated" tag.

### Star

A 40px round icon button: Ink Faint when off, green when saved; hover fills Page Grey, press scales to 0.92.

### Timeline

A three-column grid (time, rail, text). 12px dots on a 2px Line rail: grey for walking, teal for rides, green for the hike (the hike step is 600). Groups (out, back) are separated by a hairline.

### Elevation profile

A 120px chart: a 2px green line over a 16% green area, dashed Line Strong gridlines at the top and bottom, the climb and 0 m labelled at the start, kilometres along the bottom. It stays left-to-right in Hebrew.

### Loading, empty and error

Skeleton cards repeat the result card's shape with a gentle shimmer. Empty states are a card with a 28px green icon, a Title-weight heading and a short list of suggestions. Errors are a card with a red icon, bold Ink heading and a secondary retry button. The offline state is an amber badge in the header.

### Icons

One inline SVG set (`icons.tsx`) on a 24-unit grid: 18px default, stroke currentColor at 1.75, round caps and joins. Directional icons carry `.flip` and mirror in RTL. They are always paired with text, which carries the meaning.

## Do's and Don'ts

### Do:

- **Do** keep Trail Green (#2f7d4f) for actions, selection, the hike and the saved star, and nothing else.
- **Do** colour a trail only with its blaze colour (from `colours.ts`), with a casing so white and yellow blazes show.
- **Do** put bus numbers in Bus Teal (#1f6f8b) pills and trains in Train Slate (#374151) pills.
- **Do** use Amber (#92400e on #fef3c7) only for time risk: the last bus, the Shabbat cut-off, a late last ride, offline.
- **Do** set every time, duration, distance and climb in tabular figures.
- **Do** use the card shadow and 12px radius for every card, and the green 2px ring for selection.
- **Do** write spacing and alignment in logical properties so Hebrew mirrors without overrides; keep map, chart and km axis left-to-right.
- **Do** use the shared inline icon set at its single stroke weight (1.75), each icon beside a text label.
- **Do** keep controls at 44px or taller and the primary action at 48px.
- **Do** let transitions only ease state changes (160ms, cubic-bezier(0.16, 1, 0.3, 1)) and switch them off under reduced motion.

### Don't:

- **Don't** use saturated transit blue, glossy gradients or a blue primary; that is the journey-planner look this app refuses.
- **Don't** add hero photography, adventure styling or outdoor-brand display type.
- **Don't** introduce a second accent colour, or use teal, amber or a blaze colour decoratively.
- **Don't** fetch web fonts or third-party assets at runtime; the app must work offline.
- **Don't** add uppercase tracked labels above headings; the uppercase Data label belongs only to the Leave / Home / Last ride columns.
- **Don't** use hard offset shadows, glows or stacked heavy shadows to signal importance.
- **Don't** use emoji or glyph characters as icons.
