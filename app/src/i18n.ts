// A tiny translation helper. English only for now; add a dictionary and a locale switch for
// Hebrew later (components only ever call t()).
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
  'error.retry': 'Try again',
  'footer.disclaimer':
    'For planning only: check schedules and trail conditions before you go. No live alerts.',
  'footer.credits': '© OpenStreetMap contributors · Data: Israel Ministry of Transport',
  'footer.built': 'Data built {date}',
} as const;

export type MessageKey = keyof typeof en;

/** Translate `key`, replacing `{name}` placeholders from `vars`. */
export function t(key: MessageKey, vars: Record<string, string | number> = {}): string {
  return en[key].replace(/\{(\w+)\}/g, (m, name: string) => String(vars[name] ?? m));
}
