// Piece names and colours from a relation's tags (DESIGN §6.3, MVP cut of step 3).
//
// - name: OSM `name`, else `name:he`, else `name:en` (all real names, not generated).
// - nameEn: OSM `name:en` when present; otherwise left out and the UI falls back to `name`.
// - With none of them: fallbackTrailName(colour, ref) in both languages, both flagged as
//   generated. No names made from nearby features yet (post-MVP).
import { fallbackTrailName, type TrailPiece } from '@trail-transit/shared';

type Tags = Readonly<Record<string, string | undefined>>;

/**
 * The trail-marking colour: the waycolor (first field) of `osmc:symbol`, else the `colour`
 * tag, lower-cased; "" when neither is set.
 */
export function trailColour(tags: Tags): string {
  const fromSymbol = (tags['osmc:symbol'] ?? '').split(':')[0]?.trim().toLowerCase() ?? '';
  if (fromSymbol !== '') return fromSymbol;
  return (tags.colour ?? '').trim().toLowerCase();
}

const tag = (tags: Tags, key: string): string | undefined => {
  const v = tags[key]?.trim();
  return v === undefined || v === '' ? undefined : v;
};

export type PieceNames = Pick<TrailPiece, 'name' | 'nameGenerated' | 'nameEnGenerated'> & {
  nameEn?: string;
};

/** Is `name` of the form fallbackTrailName() makes for this colour (any ref)? */
function isFallbackForm(name: string, base: string): boolean {
  return name === base || name.startsWith(`${base} #`);
}

/**
 * Check every piece's names: non-empty, and generated exactly when it has the fallback form
 * (MVP: the only generated names). Returns a list of problems, empty when fine.
 */
export function namingProblems(pieces: readonly TrailPiece[]): string[] {
  const problems: string[] = [];
  pieces.forEach((p, i) => {
    const where = `piece ${String(i)} (relation ${String(p.relationId)})`;
    if (p.name.trim() === '') problems.push(`${where}: empty name`);
    const base = fallbackTrailName(p.colour, '');
    const looksGenerated = isFallbackForm(p.name, base.name);
    if (p.nameGenerated !== looksGenerated)
      problems.push(`${where}: "${p.name}" has nameGenerated=${String(p.nameGenerated)}`);
    if (p.nameGenerated && !(p.nameEn !== undefined && p.nameEnGenerated))
      problems.push(`${where}: generated name without a generated English name`);
    if (p.nameEn !== undefined) {
      const enLooksGenerated = isFallbackForm(p.nameEn, base.nameEn);
      if (p.nameEnGenerated !== enLooksGenerated)
        problems.push(`${where}: "${p.nameEn}" has nameEnGenerated=${String(p.nameEnGenerated)}`);
    }
  });
  return problems;
}

export function pieceNames(tags: Tags): PieceNames {
  const name = tag(tags, 'name') ?? tag(tags, 'name:he') ?? tag(tags, 'name:en');
  const nameEn = tag(tags, 'name:en');
  if (name !== undefined) {
    return nameEn === undefined
      ? { name, nameGenerated: false, nameEnGenerated: false }
      : { name, nameGenerated: false, nameEn, nameEnGenerated: false };
  }
  const fallback = fallbackTrailName(trailColour(tags), tag(tags, 'ref') ?? '');
  return {
    name: fallback.name,
    nameGenerated: true,
    nameEn: fallback.nameEn,
    nameEnGenerated: true,
  };
}
