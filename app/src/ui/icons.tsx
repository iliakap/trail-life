// The app's icons: one inline-SVG set on a 24-unit grid, all drawn with the same stroke. They
// take the text colour (currentColor) and are hidden from screen readers: the button or text
// next to each one carries the meaning.

const PATHS = {
  walk: (
    <>
      <circle cx="13" cy="4" r="2" />
      <path d="M9 21l2.5-6.5L14 17v4M11.5 14.5L12 9l-3 2v3M12 9l3 3h3" />
    </>
  ),
  bus: (
    <>
      <rect x="5" y="3" width="14" height="15" rx="3" />
      <path d="M5 11h14M8 21v-3M16 21v-3" />
    </>
  ),
  train: (
    <>
      <rect x="6" y="3" width="12" height="14" rx="3" />
      <path d="M6 11h12M9 21l1.5-4M15 21l-1.5-4" />
    </>
  ),
  hike: <path d="M3 20l6-10 4 6 3-4 5 8z" />,
  star: <path d="M12 3.5l2.6 5.3 5.9.9-4.25 4.1 1 5.8L12 16.9l-5.25 2.7 1-5.8L3.5 9.7l5.9-.9z" />,
  edit: <path d="M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4" />,
  warning: (
    <>
      <path d="M12 4l9 16H3z" />
      <path d="M12 10v4M12 17h.01" />
    </>
  ),
  chevron: <path d="M9 6l6 6-6 6" />,
  chevronDown: <path d="M6 9l6 6 6-6" />,
  back: <path d="M19 12H5M11 6l-6 6 6 6" />,
  location: (
    <>
      <path d="M12 21s-7-6.2-7-11.5a7 7 0 0114 0C19 14.8 12 21 12 21z" />
      <circle cx="12" cy="9.5" r="2.5" />
    </>
  ),
  clock: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  ret: (
    <>
      <path d="M9 14L4 9l5-5" />
      <path d="M4 9h10a6 6 0 010 12h-3" />
    </>
  ),
  external: <path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 01-1 1H5a1 1 0 01-1-1V7a1 1 0 011-1h5" />,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  offline: (
    <>
      <path d="M4 4l16 16" />
      <path d="M8.5 13.5a5 5 0 016-.6M5 10a10 10 0 014.2-2.3M14.5 7.6A10 10 0 0119 10M12 18h.01" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  map: <path d="M9 4.5L3.5 6.5v13L9 17.5l6 2 5.5-2v-13L15 6.5zM9 4.5v13M15 6.5v13" />,
} as const;

export type IconName = keyof typeof PATHS;

/** Icons that point along the reading direction, mirrored in right-to-left text. */
const DIRECTIONAL: ReadonlySet<IconName> = new Set(['chevron', 'back', 'ret', 'walk']);

export function Icon({
  name,
  className,
  filled = false,
}: {
  name: IconName;
  className?: string;
  /** Fill the shape (a starred star). */
  filled?: boolean;
}) {
  const cls = ['icon', DIRECTIONAL.has(name) ? 'flip' : '', className ?? '']
    .filter((c) => c !== '')
    .join(' ');
  return (
    <svg
      className={cls}
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}
