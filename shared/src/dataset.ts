// Cross-file consistency of one data build: manifest, meta, trails and a day's timetable must
// share one stop numbering (numbering.ts) and one route table. The loader calls checkDataset()
// after unpacking and refuses to search when it returns problems (e.g. a cached day file from
// an older build next to a newer meta).
import type { Manifest } from './manifest.ts';
import type { Meta } from './meta.ts';
import type { Timetable } from './timetable.ts';
import { dateNumberToIso } from './time.ts';
import type { Shapes } from './shapes.ts';
import type { Trails } from './trails.ts';

/** Problems with using these files together; empty when they agree. Any but the manifest may be left out. */
export function checkDataset(
  manifest: Manifest,
  meta?: Meta,
  trails?: Trails,
  day?: Timetable,
  shapes?: Shapes,
): string[] {
  const problems: string[] = [];
  const numbering = (what: string, id: string) => {
    if (id !== manifest.numbering)
      problems.push(`${what} uses stop numbering ${id}, manifest has ${manifest.numbering}`);
  };
  const stops = (what: string, n: number) => {
    if (n !== manifest.stopCount)
      problems.push(`${what} has ${String(n)} stops, manifest has ${String(manifest.stopCount)}`);
  };
  const routes = (what: string, n: number) => {
    if (n !== manifest.routeCount)
      problems.push(`${what} has ${String(n)} routes, manifest has ${String(manifest.routeCount)}`);
  };
  if (meta) {
    numbering('meta', meta.numbering);
    stops('meta', meta.stops.length);
    routes('meta', meta.routes.length);
  }
  if (trails) {
    numbering('trails', trails.numbering);
    stops('trails', trails.stopCount);
  }
  if (shapes) {
    numbering('shapes', shapes.numbering);
    stops('shapes', shapes.stopCount);
  }
  if (day) {
    const iso = dateNumberToIso(day.date);
    numbering(`timetable ${iso}`, day.numbering);
    stops(`timetable ${iso}`, day.stopCount);
    routes(`timetable ${iso}`, day.routeCount);
    if (!manifest.days.some((d) => d.date === iso))
      problems.push(`timetable ${iso} is not one of the manifest's days`);
  }
  return problems;
}
