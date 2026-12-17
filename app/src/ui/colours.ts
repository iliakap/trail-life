// Trail blaze colours: the map line, the result thumbnails and the name swatches share them. Kept
// out of MapView.tsx so the main bundle doesn't pull MapLibre in.

export const COLOURS: Record<string, string> = {
  red: '#d32f2f',
  blue: '#1565c0',
  green: '#2e7d32',
  black: '#212121',
  orange: '#ef6c00',
  yellow: '#f9a825',
  white: '#ffffff',
  purple: '#7b1fa2',
  brown: '#6d4c41',
};

/** The line colour for a trail's marking colour, and an outline that stands out against it. */
export function trailColours(colour: string): { line: string; outline: string } {
  const line = COLOURS[colour] ?? '#e65100';
  const light = colour === 'white' || colour === 'yellow';
  return { line, outline: light ? '#333333' : '#ffffff' };
}
