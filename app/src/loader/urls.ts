// How the app names the data files it fetches. Shared by the loader and the service worker, so
// keep it free of imports.

/** The fields of a manifest file entry that name it. */
export type FileRef = { path: string; sha256: string };

/**
 * The URL of a data file: the manifest-relative path plus `?v=<first 16 hex of its sha256>`.
 * The files change per build under the same name, so the version makes the URL itself say which
 * content it holds: the service worker can cache a data file forever by URL (cache-first), and a
 * new build is simply a different URL. Servers ignore the query.
 */
export function dataFileUrl(manifestUrl: string, file: FileRef): string {
  const url = new URL(file.path, manifestUrl);
  url.searchParams.set('v', file.sha256.slice(0, 16));
  return url.href;
}
