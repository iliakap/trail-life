// A tiny translation helper: English and Hebrew dictionaries, the current language (browser
// default, switchable, remembered in localStorage) and locale-aware formatting. Components only
// call t() / tp(), and re-render on a change through useLang().
import { useSyncExternalStore } from 'react';

export type Lang = 'en' | 'he';

const en = {
  'app.title': 'Trail Transit',
  'app.tagline': 'Hikes you can reach by public transport and get home from the same day.',
  'date.label': 'Date',
  'status.manifest': 'Reading the data manifest…',
  'status.loading': 'Loading {stage}…',
  'status.ready': 'Data loaded for {date}',
  'status.dayOnly': 'Only the day file was fetched; stops, routes and trails were reused.',
  'stage.meta': 'stop and route names',
  'stage.trails': 'trails',
  'stage.day': 'timetable',
  'stage.check': 'consistency check',
  'stage.index': 'lookup tables',
  'summary.title': 'Loaded data',
  'summary.stops': 'Stops',
  'summary.routes': 'Routes',
  'summary.patterns': 'Patterns',
  'summary.trips': 'Trips',
  'summary.pieces': 'Trail pieces',
  'summary.accessPoints': 'Access points',
  'summary.sections': 'Trail sections',
  'summary.downloaded': 'Downloaded',
  'summary.time': 'Time',
  'summary.noTrails': 'No trail data in this build yet.',
  'error.title': 'Could not load the data',
  'error.network': 'Network problem: {message}',
  'error.hash': 'A data file does not match its checksum: {message}',
  'error.format': 'A data file is damaged or in an unsupported format: {message}',
  'error.consistency': 'The data files come from different builds: {message}',
  'error.unknown': 'Unexpected error: {message}',
  'error.cancelled': 'Cancelled: {message}',
  'error.search': 'The search failed: {message}',
  'location.label': 'Starting point',
  'location.useMine': 'Use my location',
  'location.locating': 'Finding your location…',
  'location.using': 'Using your location (within about {m} m).',
  'location.denied': 'Location permission was refused. Pick a city instead.',
  'location.unavailable': 'Location is not available on this device. Pick a city instead.',
  'location.failed': 'Could not find your location. Pick a city instead.',
  'location.city': 'Or pick a city',
  'location.choose': 'Choose a city…',
  'form.departure': 'Leave from',
  'form.homeBy': 'Home by',
  'form.homeByAny': 'Any time',
  'form.midnight': 'Midnight',
  'form.transport': 'Most transport time each way',
  'form.hikeMin': 'Hike at least',
  'form.hikeMax': 'Hike at most',
  'form.search': 'Find hikes',
  'form.searching': 'Searching…',
  'form.needOrigin': 'Choose a starting point first.',
  'form.departurePast': '{time} has already passed today: searching from now ({now}).',
  'pace.label': 'My pace',
  'pace.brisk': 'Brisk',
  'pace.average': 'Average',
  'pace.relaxed': 'Relaxed',
  'pace.faster': '{name}: hikes take {p}% less time than the standard estimate',
  'pace.slower': '{name}: hikes take {p}% more time than the standard estimate',
  'pace.standard': '{name}: the standard estimate (4 km/h plus climb)',
  'home.name': 'Home',
  'home.save': 'Save this place as home',
  'home.saved': 'Saved on this device only.',
  'home.rename': 'Name of home',
  'home.clear': 'Forget home',
  'home.using': 'Starting from {name}.',
  'fav.title': 'Favourites',
  'fav.add': 'Add to favourites',
  'fav.remove': 'Remove from favourites',
  'fav.empty': 'No favourites yet. Tap the star on a hike to keep it here.',
  'fav.open': 'Find {name} with the current start and date',
  'fav.needOrigin': 'Choose a starting point first, then tap a favourite to look it up.',
  'fav.checking': 'Looking up {name}…',
  'fav.unreachable':
    'Not reachable with these settings: {name}. Try more transport time, a wider hiking range, a later home-by time, a slower pace or another day.',
  'fav.gone': '{name} is not in this version of the data any more. You can remove it.',
  'results.title.one': '1 hike',
  'results.title.other': '{n} hikes',
  'results.meta': 'Searched in {ms} ms; {trails} trails fit, the best stretch of each shown.',
  'results.empty': 'No hikes fit.',
  'results.checkRuns': 'Check this runs: Shabbat ends ≈ {time}',
  'results.checkRunsStarts': 'Check this runs: Shabbat starts ≈ {time}',
  'results.emptyTry':
    'Try leaving earlier, allowing more transport time, a wider hiking range or a later home-by time.',
  'results.relaxTransport.one': '1 hike would fit with up to {d} of transport each way.',
  'results.relaxTransport.other': '{n} hikes would fit with up to {d} of transport each way.',
  'results.relaxHikeRange.one': '1 hike would fit hiking {min} to {max}.',
  'results.relaxHikeRange.other': '{n} hikes would fit hiking {min} to {max}.',
  'results.relaxHomeBy.one': '1 hike would fit coming home as late as {time}.',
  'results.relaxHomeBy.other': '{n} hikes would fit coming home as late as {time}.',
  'results.relaxDeparture.one': '1 hike would fit leaving at {time}.',
  'results.relaxDeparture.other': '{n} hikes would fit leaving at {time}.',
  'results.relaxNone': 'None of these alone would help: nothing fits even then.',
  'results.saturday':
    'Saturday: public transport mostly doesn’t run until Shabbat ends in the evening.',
  'results.noStops': 'There are no bus or train stops within 1 km of the starting point.',
  'results.generated': 'generated name',
  'results.climb': '+{m} m',
  'results.hike': '≈ {d} hike incl. walks to/from the trail (est.)',
  'results.loop': 'loop',
  'results.lap': '{km} lap',
  'results.leave': 'Leave {time}',
  'results.trailStart': 'on the trail {time}',
  'results.lastRide': 'Last ride home {time}',
  'results.untilLastRide': '{d} until the last ride',
  'results.homeAfterHike': 'Home ≈ {time} if you leave right after the hike',
  'results.margin': '{d} to spare',
  'results.lines': 'Lines: {out} · back {back}',
  'results.walkOnly': 'walk',
  'results.train': 'Train',
  'results.lastBus': 'Last bus {time}: under an hour to spare.',
  'results.lastBusShabbat': 'Last bus before Shabbat {time}: under an hour to spare.',
  'results.openDetails': 'Map and legs',
  'results.moreOptions.one': '+1 more option on this trail',
  'results.moreOptions.other': '+{n} more options on this trail',
  'results.option':
    '{km}, +{m} m, ≈ {d} (est.) · {from} {arrow} {to} · leave {leave} · last ride {last}',
  'detail.back': 'Back to results',
  'detail.times': 'Leave home {leave}; the last ride home is at {last}.',
  'detail.openIn': 'Open the transit legs in Google Maps',
  'detail.googleOut': 'Way there: home to {stop}',
  'detail.googleBack': 'Way back: {stop} to home',
  'detail.linkNote': 'Google Maps picks its own departure time: check it matches the times above.',
  'detail.others': 'Other stretches of this trail',
  'map.label': 'Map of the hike',
  'map.loading': 'Loading the map…',
  'map.failed': 'The map could not be prepared.',
  'map.unsupported': 'The map needs WebGL, which this browser does not offer.',
  'map.start': 'Start',
  'map.end': 'End',
  'map.stop': 'Stop',
  'map.walk': 'Walk',
  'map.transit': 'Transit',
  'legs.out': 'Getting there',
  'legs.afterHike': 'Earliest way home, leaving right after the hike',
  'legs.lastRide': 'Last ride home',
  'legs.wayHome': 'Way home (also the last ride)',
  'legs.stopCode': '{name} [{code}]',
  'legs.line': 'Line {line}',
  'legs.ride': '{line} ({agency}) from {from} at {dep} to {to} at {arr}',
  'legs.rideNoAgency': '{line} from {from} at {dep} to {to} at {arr}',
  'legs.walkToStop': 'Walk {d} to {stop}',
  'legs.walkToTrail': 'Walk {d} ({km}) to the trail',
  'legs.walkFromTrail': 'Walk {d} ({km}) from the trail to {stop}',
  'legs.walkHome': 'Walk {d} home, arriving {time}',
  'legs.home': 'Home at {time}',
  'legs.hike': 'Hike {km}, +{m} m, est. {d} ({from} – {to})',
  'time.nextDay': '{time} (next day)',
  'duration.min': '{m} min',
  'duration.h': '{h} h',
  'duration.hMin': '{h} h {m} min',
  'distance.km': '{km} km',
  'error.retry': 'Try again',
  'lang.switchTo': 'עברית',
  'lang.switchLabel': 'Switch the language to Hebrew',
  'about.open': 'About',
  'about.title': 'About Trail Transit',
  'about.close': 'Close',
  'about.disclaimerTitle': 'Before you go',
  'about.disclaimer':
    'Trail Transit is for planning only. Check the schedules and the trail conditions before you leave, and use your own judgement.',
  'about.noAlerts':
    'The app has no live alerts: it does not warn about heat, flash floods, closed trails or firing zones. Timetables can change after the data was built.',
  'about.privacyTitle': 'Stays on your device',
  'about.privacy':
    'Your saved home place, favourites and pace are stored only in this browser, on this device. They never leave it: nothing about you is sent to any server.',
  'about.creditsTitle': 'Data and credits',
  'about.osm': 'OpenStreetMap contributors',
  'about.osmDesc': 'trails, names and map data, under the Open Database License',
  'about.mot': 'Israel Ministry of Transport',
  'about.motDesc': 'public transport timetables (GTFS)',
  'about.srtm': 'SRTM',
  'about.srtmDesc': 'elevation data, used for climb and hiking time',
  'about.otm': 'OpenTopoMap',
  'about.otmDesc': 'map tiles (CC-BY-SA)',
  'about.builtTitle': 'This copy',
  'about.dataBuilt': 'Data built: {date}',
  'about.version': 'App version: {version}',
  'about.versionUnknown': 'unknown',
  'update.notice': 'A new version is available.',
  'update.reload': 'Reload',
  'offline.badge': 'Offline',
  'offline.title': 'No connection: working with the data saved on this device.',
  'offline.noDay':
    'You are offline, and the timetable for {date} is not saved on this device. Pick a day you opened before, or reconnect.',
  'offline.noManifest':
    'You are offline, and the app has not saved its data yet. Connect once and load a day; after that it works offline.',
  'footer.disclaimer':
    'For planning only: check schedules and trail conditions before you go. No live alerts.',
  'footer.credits': '© OpenStreetMap contributors · Data: Israel Ministry of Transport',
  'footer.about': 'About, credits and disclaimer',
  'footer.built': 'Data built {date}',
  'chips.from': 'from',
  'chips.myLocation': 'my location',
  'chips.leave': 'leave {time}',
  'chips.homeBy': 'home by {time}',
  'chips.homeAny': 'home any time',
  'chips.transport': '≤ {d} each way',
  'chips.hike': 'hike {min}–{max}',
  'chips.pace': '{name} pace',
  'chips.edit': 'Edit',
  'chips.editLabel': 'Edit the search',
  'results.sortNote': 'Best hiking for the travel time',
  'results.lastBusShort': 'Last bus: under an hour spare',
  'results.lastBusShabbatShort': 'Last bus before Shabbat',
  'results.hikeNote': 'incl. walks to/from the trail (est.)',
  'results.back': 'back',
  'results.backWalk': 'back: walk',
  'times.leave': 'Leave',
  'times.home': 'Home',
  'times.lastRide': 'Last ride',
  'legs.rideBody': '{agency} · from {from} to {to}, arriving {arr}',
  'legs.rideBodyNoAgency': 'From {from} to {to}, arriving {arr}',
  'profile.title': 'Elevation profile',
  'profile.note': 'Height above the lowest point (est.)',
  'profile.m': '{m} m',
  'profile.label': 'Elevation profile: up to {m} m above the lowest point, over {km}',
  'pane.start': 'Set your day and find a hike you can reach by bus or train.',
  'browse.title': 'Map of the hikes found',
  'browse.label': 'Map of the hikes found: move it to search that area',
  'browse.regions': 'Regions',
  'browse.inArea.one': '1 trail in this area',
  'browse.inArea.other': '{n} trails in this area',
  'browse.showAll': 'Show all',
  'browse.showMap': 'Show map',
  'browse.hideMap': 'Hide map',
  'browse.travel': '{out} there · {back} back',
  'browse.open': 'Open',
  'browse.close': 'Close',
  'browse.showInList': 'Show in list',
  'browse.origin': 'Starting point',
  'results.emptyArea': 'No hikes in this area within {d} each way.',
  'region.all': 'All Israel',
  'region.north': 'Galilee & Golan',
  'region.carmel': 'Carmel & Coast',
  'region.center': 'Center',
  'region.jerusalem': 'Jerusalem Hills',
  'region.judean': 'Judean Desert & Dead Sea',
  'region.negev': 'Negev',
  'region.arava': 'Arava & Eilat',
} as const;

export type MessageKey = keyof typeof en;

const he: Record<MessageKey, string> & Record<string, string> = {
  'app.title': 'Trail Transit',
  'app.tagline': 'טיולים שאפשר להגיע אליהם בתחבורה ציבורית ולחזור מהם באותו יום.',
  'date.label': 'תאריך',
  'status.manifest': 'קוראים את רשימת הנתונים…',
  'status.loading': 'טוענים {stage}…',
  'status.ready': 'הנתונים נטענו ל-{date}',
  'status.dayOnly': 'רק קובץ היום הורד; התחנות, הקווים והשבילים נשארו מהטעינה הקודמת.',
  'stage.meta': 'שמות תחנות וקווים',
  'stage.trails': 'שבילים',
  'stage.day': 'לוח זמנים',
  'stage.check': 'בדיקת עקביות',
  'stage.index': 'טבלאות חיפוש',
  'summary.title': 'הנתונים שנטענו',
  'summary.stops': 'תחנות',
  'summary.routes': 'קווים',
  'summary.patterns': 'מסלולי קו',
  'summary.trips': 'נסיעות',
  'summary.pieces': 'שבילים רציפים',
  'summary.accessPoints': 'נקודות גישה',
  'summary.sections': 'מקטעים אפשריים לטיול',
  'summary.downloaded': 'הורדו',
  'summary.time': 'זמן',
  'summary.noTrails': 'עדיין אין נתוני שבילים בגרסה הזאת.',
  'error.title': 'לא ניתן לטעון את הנתונים',
  'error.network': 'בעיית רשת: {message}',
  'error.hash': 'קובץ נתונים אינו תואם לסכום הביקורת שלו: {message}',
  'error.format': 'קובץ נתונים פגום או בפורמט שאינו נתמך: {message}',
  'error.consistency': 'קובצי הנתונים הם מגרסאות שונות: {message}',
  'error.unknown': 'שגיאה לא צפויה: {message}',
  'error.cancelled': 'בוטל: {message}',
  'error.search': 'החיפוש נכשל: {message}',
  'location.label': 'נקודת מוצא',
  'location.useMine': 'המיקום שלי',
  'location.locating': 'מאתרים את המיקום…',
  'location.using': 'משתמשים במיקום שלך (בטווח של כ-{m} מ׳).',
  'location.denied': 'ההרשאה למיקום נדחתה. בחרו עיר.',
  'location.unavailable': 'המיקום אינו זמין במכשיר הזה. בחרו עיר.',
  'location.failed': 'לא הצלחנו לאתר את המיקום. בחרו עיר.',
  'location.city': 'או בחרו עיר',
  'location.choose': 'בחירת עיר…',
  'form.departure': 'יציאה מ-',
  'form.homeBy': 'חזרה עד',
  'form.homeByAny': 'בכל שעה',
  'form.midnight': 'חצות',
  'form.transport': 'זמן נסיעה מרבי לכל כיוון',
  'form.hikeMin': 'הליכה לפחות',
  'form.hikeMax': 'הליכה לכל היותר',
  'form.search': 'חיפוש טיולים',
  'form.searching': 'מחפשים…',
  'form.needOrigin': 'קודם בוחרים נקודת מוצא.',
  'form.departurePast': 'השעה {time} כבר עברה היום: מחפשים מעכשיו ({now}).',
  'pace.label': 'הקצב שלי',
  'pace.brisk': 'מהיר',
  'pace.average': 'ממוצע',
  'pace.relaxed': 'רגוע',
  'pace.faster': '{name}: הטיולים אורכים {p}% פחות זמן מההערכה הרגילה',
  'pace.slower': '{name}: הטיולים אורכים {p}% יותר זמן מההערכה הרגילה',
  'pace.standard': '{name}: ההערכה הרגילה (4 קמ״ש ועוד העלייה)',
  'home.name': 'בית',
  'home.save': 'שמירת המקום הזה כבית',
  'home.saved': 'נשמר במכשיר הזה בלבד.',
  'home.rename': 'שם הבית',
  'home.clear': 'הסרת הבית',
  'home.using': 'נקודת המוצא: {name}.',
  'fav.title': 'מועדפים',
  'fav.add': 'הוספה למועדפים',
  'fav.remove': 'הסרה מהמועדפים',
  'fav.empty': 'עדיין אין מועדפים. מסמנים טיול בכוכב כדי לשמור אותו כאן.',
  'fav.open': 'חיפוש {name} עם נקודת המוצא והתאריך הנוכחיים',
  'fav.needOrigin': 'קודם בוחרים נקודת מוצא, ואז לוחצים על מועדף כדי לחפש אותו.',
  'fav.checking': 'מחפשים את {name}…',
  'fav.unreachable':
    'הטיול {name} לא מתאים להגדרות האלה. אפשר לנסות זמן נסיעה ארוך יותר, טווח הליכה רחב יותר, חזרה מאוחרת יותר, קצב איטי יותר או יום אחר.',
  'fav.gone': 'הטיול {name} כבר לא נמצא בגרסה הזאת של הנתונים. אפשר להסיר אותו מהרשימה.',
  'results.title.one': 'טיול אחד',
  'results.title.other': '{n} טיולים',
  'results.meta':
    'החיפוש ארך {ms} אלפיות שנייה; {trails} שבילים מתאימים, ומוצג הקטע הטוב ביותר של כל אחד.',
  'results.empty': 'לא נמצאו טיולים מתאימים.',
  'results.checkRuns': 'כדאי לוודא שיש תחבורה: השבת מסתיימת בערך ב-{time}',
  'results.checkRunsStarts': 'כדאי לוודא שיש תחבורה: השבת נכנסת בערך ב-{time}',
  'results.emptyTry':
    'אפשר לנסות לצאת מוקדם יותר, לאפשר יותר זמן נסיעה, טווח הליכה רחב יותר או שעת חזרה מאוחרת יותר.',
  'results.relaxTransport.one': 'טיול אחד היה מתאים עם עד {d} נסיעה לכל כיוון.',
  'results.relaxTransport.other': '{n} טיולים היו מתאימים עם עד {d} נסיעה לכל כיוון.',
  'results.relaxHikeRange.one': 'טיול אחד היה מתאים עם הליכה של {min} עד {max}.',
  'results.relaxHikeRange.other': '{n} טיולים היו מתאימים עם הליכה של {min} עד {max}.',
  'results.relaxHomeBy.one': 'טיול אחד היה מתאים אם חוזרים הביתה עד {time}.',
  'results.relaxHomeBy.other': '{n} טיולים היו מתאימים אם חוזרים הביתה עד {time}.',
  'results.relaxDeparture.one': 'טיול אחד היה מתאים ביציאה ב-{time}.',
  'results.relaxDeparture.other': '{n} טיולים היו מתאימים ביציאה ב-{time}.',
  'results.relaxNone': 'שינוי אחד בלבד לא יעזור: גם אז שום דבר לא מתאים.',
  'results.saturday': 'שבת: התחבורה הציבורית ברובה לא פועלת עד צאת השבת בערב.',
  'results.noStops': 'אין תחנות אוטובוס או רכבת במרחק של עד קילומטר מנקודת המוצא.',
  'results.generated': 'שם שנוצר אוטומטית',
  'results.climb': 'עלייה של {m} מ׳',
  'results.hike': 'זמן הליכה משוער: {d} (כולל ההליכה אל השביל וממנו)',
  'results.loop': 'מסלול מעגלי',
  'results.lap': 'הקפה של {km}',
  'results.leave': 'יציאה {time}',
  'results.trailStart': 'בשביל ב-{time}',
  'results.lastRide': 'נסיעה אחרונה הביתה {time}',
  'results.untilLastRide': '{d} עד הנסיעה האחרונה',
  'results.homeAfterHike': 'בבית בערך ב-{time} אם יוצאים מיד בתום הטיול',
  'results.margin': 'מרווח של {d}',
  'results.lines': 'קווים: {out} · חזרה {back}',
  'results.walkOnly': 'הליכה',
  'results.train': 'רכבת',
  'results.lastBus': 'האוטובוס האחרון ב-{time}: פחות משעה של מרווח.',
  'results.lastBusShabbat': 'האוטובוס האחרון לפני שבת ב-{time}: פחות משעה של מרווח.',
  'results.openDetails': 'מפה ופרטי הדרך',
  'results.moreOptions.one': 'עוד אפשרות אחת בשביל הזה',
  'results.moreOptions.two': 'עוד שתי אפשרויות בשביל הזה',
  'results.moreOptions.other': 'עוד {n} אפשרויות בשביל הזה',
  'results.option':
    '{km}, עלייה של {m} מ׳, כ-{d} (משוער) · {from} {arrow} {to} · יציאה {leave} · נסיעה אחרונה {last}',
  'detail.back': 'חזרה לתוצאות',
  'detail.times': 'יציאה מהבית {leave}; הנסיעה האחרונה הביתה ב-{last}.',
  'detail.openIn': 'פתיחת קטעי התחבורה הציבורית ב-Google Maps',
  'detail.googleOut': 'הדרך לשם: מהבית אל {stop}',
  'detail.googleBack': 'הדרך חזרה: מ-{stop} אל הבית',
  'detail.linkNote': 'Google Maps בוחר שעת יציאה בעצמו: כדאי לבדוק שהיא תואמת לשעות שלמעלה.',
  'detail.others': 'קטעים אחרים של השביל הזה',
  'map.label': 'מפת הטיול',
  'map.loading': 'טוענים את המפה…',
  'map.failed': 'לא ניתן היה להכין את המפה.',
  'map.unsupported': 'המפה דורשת WebGL, שהדפדפן הזה לא מספק.',
  'map.start': 'התחלה',
  'map.end': 'סוף',
  'map.stop': 'תחנה',
  'map.walk': 'הליכה',
  'map.transit': 'תחבורה ציבורית',
  'legs.out': 'הדרך לשם',
  'legs.afterHike': 'הדרך הביתה המוקדמת ביותר, ביציאה מיד בתום הטיול',
  'legs.lastRide': 'הנסיעה האחרונה הביתה',
  'legs.wayHome': 'הדרך הביתה (גם הנסיעה האחרונה)',
  'legs.stopCode': '{name} [{code}]',
  'legs.line': 'קו {line}',
  'legs.ride': '{line} ({agency}) מ{from} ב-{dep} אל {to} ב-{arr}',
  'legs.rideNoAgency': '{line} מ{from} ב-{dep} אל {to} ב-{arr}',
  'legs.walkToStop': 'הליכה של {d} אל {stop}',
  'legs.walkToTrail': 'הליכה של {d} ({km}) אל השביל',
  'legs.walkFromTrail': 'הליכה של {d} ({km}) מהשביל אל {stop}',
  'legs.walkHome': 'הליכה של {d} הביתה, הגעה ב-{time}',
  'legs.home': 'בבית ב-{time}',
  'legs.hike': 'הליכה של {km}, עלייה של {m} מ׳, כ-{d} (משוער) ({from} – {to})',
  'time.nextDay': '{time} (למחרת)',
  'duration.min': '{m} דק׳',
  'duration.h': '{h} ש׳',
  'duration.hMin': '{h} ש׳ {m} דק׳',
  'distance.km': '{km} ק״מ',
  'error.retry': 'נסו שוב',
  'lang.switchTo': 'English',
  'lang.switchLabel': 'החלפת השפה לאנגלית',
  'about.open': 'אודות',
  'about.title': 'אודות Trail Transit',
  'about.close': 'סגירה',
  'about.disclaimerTitle': 'לפני שיוצאים',
  'about.disclaimer':
    'Trail Transit נועד לתכנון בלבד. בדקו את לוחות הזמנים ואת מצב השבילים לפני היציאה, והשתמשו בשיקול דעת משלכם.',
  'about.noAlerts':
    'באפליקציה אין התראות בזמן אמת: היא לא מזהירה מפני חום, שיטפונות פתאומיים, שבילים סגורים או שטחי אש. לוחות הזמנים עשויים להשתנות אחרי בניית הנתונים.',
  'about.privacyTitle': 'נשאר במכשיר שלכם',
  'about.privacy':
    'מקום הבית שנשמר, המועדפים והקצב נשמרים בדפדפן הזה בלבד, במכשיר הזה. הם לא יוצאים ממנו: שום מידע עליכם לא נשלח לשום שרת.',
  'about.creditsTitle': 'נתונים וקרדיטים',
  'about.osm': 'תורמי OpenStreetMap',
  'about.osmDesc': 'שבילים, שמות ונתוני מפה, ברישיון Open Database License',
  'about.mot': 'משרד התחבורה',
  'about.motDesc': 'לוחות זמנים של התחבורה הציבורית (GTFS)',
  'about.srtm': 'SRTM',
  'about.srtmDesc': 'נתוני גובה, לחישוב העלייה וזמן ההליכה',
  'about.otm': 'OpenTopoMap',
  'about.otmDesc': 'אריחי המפה (CC-BY-SA)',
  'about.builtTitle': 'הגרסה הזאת',
  'about.dataBuilt': 'הנתונים נבנו ב-{date}',
  'about.version': 'גרסת האפליקציה: {version}',
  'about.versionUnknown': 'לא ידועה',
  'update.notice': 'יצאה גרסה חדשה.',
  'update.reload': 'טעינה מחדש',
  'offline.badge': 'לא מחובר',
  'offline.title': 'אין חיבור: עובדים עם הנתונים ששמורים במכשיר.',
  'offline.noDay':
    'אין חיבור, ולוח הזמנים של {date} לא שמור במכשיר. בחרו יום שפתחתם בעבר, או התחברו מחדש.',
  'offline.noManifest':
    'אין חיבור, והאפליקציה עדיין לא שמרה את הנתונים. התחברו פעם אחת וטענו יום; מאותו רגע היא עובדת גם בלי חיבור.',
  'footer.disclaimer':
    'לתכנון בלבד: בדקו לוחות זמנים ומצב שבילים לפני היציאה. אין התראות בזמן אמת.',
  'footer.credits': '© תורמי OpenStreetMap · נתונים: משרד התחבורה',
  'footer.about': 'אודות, קרדיטים והבהרות',
  'footer.built': 'הנתונים נבנו ב-{date}',
  'chips.from': 'מוצא:',
  'chips.myLocation': 'המיקום שלי',
  'chips.leave': 'יציאה {time}',
  'chips.homeBy': 'חזרה עד {time}',
  'chips.homeAny': 'חזרה בכל שעה',
  'chips.transport': 'עד {d} נסיעה לכל כיוון',
  'chips.hike': 'הליכה {min}–{max}',
  'chips.pace': 'קצב {name}',
  'chips.edit': 'עריכה',
  'chips.editLabel': 'עריכת החיפוש',
  'results.sortNote': 'הכי הרבה הליכה ביחס לזמן הנסיעה',
  'results.lastBusShort': 'האוטובוס האחרון: פחות משעה של מרווח',
  'results.lastBusShabbatShort': 'האוטובוס האחרון לפני שבת',
  'results.hikeNote': 'כולל ההליכה אל השביל וממנו (משוער)',
  'results.back': 'חזרה',
  'results.backWalk': 'חזרה: הליכה',
  'times.leave': 'יציאה',
  'times.home': 'בבית',
  'times.lastRide': 'נסיעה אחרונה',
  'legs.rideBody': '{agency} · מ{from} אל {to}, הגעה ב-{arr}',
  'legs.rideBodyNoAgency': 'מ{from} אל {to}, הגעה ב-{arr}',
  'profile.title': 'פרופיל גובה',
  'profile.note': 'גובה מעל הנקודה הנמוכה ביותר (משוער)',
  'profile.m': '{m} מ׳',
  'profile.label': 'פרופיל גובה: עד {m} מ׳ מעל הנקודה הנמוכה ביותר, לאורך {km}',
  'pane.start': 'בוחרים יום ומוצאים טיול שאפשר להגיע אליו באוטובוס או ברכבת.',
  'browse.title': 'מפת הטיולים שנמצאו',
  'browse.label': 'מפת הטיולים שנמצאו: הזזת המפה מחפשת באזור המוצג',
  'browse.regions': 'אזורים',
  'browse.inArea.one': 'שביל אחד באזור הזה',
  'browse.inArea.two': 'שני שבילים באזור הזה',
  'browse.inArea.other': '{n} שבילים באזור הזה',
  'browse.showAll': 'הצגת הכול',
  'browse.showMap': 'הצגת המפה',
  'browse.hideMap': 'הסתרת המפה',
  'browse.travel': '{out} הלוך · {back} חזור',
  'browse.open': 'פתיחה',
  'browse.close': 'סגירה',
  'browse.showInList': 'הצגה ברשימה',
  'browse.origin': 'נקודת המוצא',
  'results.emptyArea': 'אין טיולים באזור הזה במרחק של עד {d} נסיעה לכל כיוון.',
  'region.all': 'כל הארץ',
  'region.north': 'גליל וגולן',
  'region.carmel': 'כרמל וחוף',
  'region.center': 'מרכז',
  'region.jerusalem': 'הרי ירושלים',
  'region.judean': 'מדבר יהודה וים המלח',
  'region.negev': 'נגב',
  'region.arava': 'ערבה ואילת',
};

const dictionaries: Record<Lang, Record<string, string>> = { en, he };

const STORAGE_KEY = 'trail-transit.lang';

/** Hebrew if the browser's first language is Hebrew ("he", "iw", "he-IL"), else English. */
export function detectLang(languages: readonly string[] | undefined): Lang {
  const first = languages?.[0]?.toLowerCase() ?? '';
  return /^(he|iw)(-|_|$)/.test(first) ? 'he' : 'en';
}

function storedLang(): Lang | undefined {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return v === 'en' || v === 'he' ? v : undefined;
  } catch {
    return undefined;
  }
}

function initialLang(): Lang {
  const nav = typeof navigator === 'undefined' ? undefined : navigator;
  return storedLang() ?? detectLang(nav?.languages.length ? nav.languages : [nav?.language ?? '']);
}

let current: Lang = initialLang();
const listeners = new Set<() => void>();

/** Keep `<html lang dir>` in step with the language (no-op outside a browser). */
function applyToDocument(lang: Lang): void {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  document.title = dictionaries[lang]['app.title'] ?? 'Trail Transit';
}
applyToDocument(current);

export function getLang(): Lang {
  return current;
}

/** Switch the language by hand; the choice is remembered. */
export function setLang(lang: Lang): void {
  if (lang === current) return;
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {
    // storage unavailable (private mode): the choice lasts until the page closes
  }
  applyToDocument(lang);
  for (const l of listeners) l();
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

/** The current language; the component re-renders when it changes. */
export function useLang(): Lang {
  return useSyncExternalStore(subscribe, getLang, getLang);
}

/** The BCP 47 locale for Intl (numbers, weekdays). */
export function locale(lang: Lang = current): string {
  return lang;
}

export const isRtl = (lang: Lang = current): boolean => lang === 'he';

/** An arrow that points along the reading direction: "→" in English, "←" in Hebrew. */
export function arrow(): string {
  return current === 'he' ? '←' : '→';
}

/** A number in the current locale, with at most `digits` decimals (always that many when `fixed`). */
export function num(n: number, digits = 0, fixed = false): string {
  return new Intl.NumberFormat(locale(), {
    minimumFractionDigits: fixed ? digits : 0,
    maximumFractionDigits: digits,
  }).format(n);
}

/** The Intl plural category of `n` in `lang` ("one", "two", "other", ...). */
export function pluralCategory(n: number, lang: Lang = current): Intl.LDMLPluralRule {
  return new Intl.PluralRules(locale(lang)).select(n);
}

function fill(text: string, vars: Record<string, string | number>): string {
  return text.replace(/\{(\w+)\}/g, (m, name: string) => String(vars[name] ?? m));
}

/** Translate `key`, replacing `{name}` placeholders from `vars`. */
export function t(key: MessageKey, vars: Record<string, string | number> = {}): string {
  return fill(dictionaries[current][key] ?? en[key], vars);
}

/** The base of every `<base>.other` key: the keys with plural forms. */
export type PluralKey = {
  [K in MessageKey]: K extends `${infer B}.other` ? B : never;
}[MessageKey];

/**
 * Translate a plural: `<base>.<category>` for `n` in the current language ("one", "two" in
 * Hebrew...), falling back to `<base>.other`. `{n}` is filled in with `n` unless given.
 */
export function tp(base: PluralKey, n: number, vars: Record<string, string | number> = {}): string {
  const dict = dictionaries[current];
  const text =
    dict[`${base}.${pluralCategory(n)}`] ??
    dict[`${base}.other`] ??
    en[`${base}.other` as MessageKey];
  return fill(text, { n: num(n), ...vars });
}

/** For tests: every key of the English dictionary, and the Hebrew dictionary. */
export const dictionariesForTest = { en, he };
