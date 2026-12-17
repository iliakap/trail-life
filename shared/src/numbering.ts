// The shared stop numbering (TECH_DESIGN §4) and its id.
//
// One build run numbers every stop used on any of its days, once:
// - Stop number s is the index of the stop's GTFS stop_id in the list of those stop_ids sorted
//   with compareStopIds(). Fixed order, so the same input gives the same numbers.
// - The numbering id is the first 8 bytes of SHA-256 over that sorted list joined with "\n",
//   as 16 lowercase hex digits (stopNumberingId()).
// - The id is stored in every file that uses stop numbers: each timetable header, meta.json,
//   trails.bin and manifest.json. Files with different ids must never be used together
//   (checkDataset() in dataset.ts checks this). A rebuild with a changed stop list gets a new
//   id, which invalidates cached files that use the old numbering.
// - The trail build takes stop numbers and coordinates from the meta.json.gz of the same build
//   run, and copies meta.numbering into trails.bin.
import { sha256Hex, utf8Encode } from './gzip.ts';

/** A numbering id: 16 lowercase hex digits. */
export type NumberingId = string;

export const NUMBERING_ID_PATTERN = /^[0-9a-f]{16}$/;

/** Order of stop_ids in the numbering: numerically when both are digit strings, else by code unit. */
export function compareStopIds(a: string, b: string): number {
  const da = /^\d+$/.test(a);
  const db = /^\d+$/.test(b);
  if (da && db && a.length !== b.length) return a.length - b.length;
  if (da !== db) return da ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

/** The numbering id of stop_ids that are already in numbering order. */
export async function stopNumberingId(sortedStopIds: readonly string[]): Promise<NumberingId> {
  for (let i = 1; i < sortedStopIds.length; i++)
    if (compareStopIds(sortedStopIds[i - 1] ?? '', sortedStopIds[i] ?? '') >= 0)
      throw new Error(`stop ids not sorted/unique at ${String(i)}`);
  const hex = await sha256Hex(utf8Encode(sortedStopIds.join('\n')));
  return hex.slice(0, 16);
}
