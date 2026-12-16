// `meta.json.gz`: names for stops and routes, shared by all days (DESIGN §4, step 2).
//
// Gzipped UTF-8 JSON of a {@link Meta} object. Indexing is the contract:
// - `meta.stops[s]` describes stop number s of the shared stop numbering, the same numbers as
//   in every timetable (`tt.stopCount === meta.stops.length`) and in trails.bin.
// - `meta.routes[r]` describes route r, the value in `tt.tripRoute` (`tt.routeCount ===
//   meta.routes.length`). Route numbering is shared by all days too.
// - `meta.routes[r].agency` indexes `meta.agencies`.
//
// Optional fields are left out of the JSON when unknown (never null or ""). English names are
// optional: the MVP ships Hebrew only.
import { utf8Decode, utf8Encode } from './gzip.ts';
import { arr, FormatError, int, num, obj, optStr, str } from './validate.ts';

export const META_VERSION = 1;

export type MetaStop = {
  /** GTFS stop_code: the number on the sign. "" if none. */
  code: string;
  /** Hebrew name (GTFS stop_name). */
  name: string;
  /** English name from translations.txt. */
  nameEn?: string;
  /** Hebrew city (from stop_desc, or from translations/nearby stops for train stations). "" if unknown. */
  city: string;
  cityEn?: string;
  /** WGS84 degrees, rounded to 5 decimals. Same as the timetable's stopLat/stopLon. */
  lat: number;
  lon: number;
};

export type MetaRoute = {
  /** GTFS route_short_name: the line number. "" for trains. */
  shortName: string;
  /** GTFS route_long_name (Hebrew). For trains this is the display name. */
  longName: string;
  longNameEn?: string;
  /** Index into meta.agencies. */
  agency: number;
  /** GTFS route_type: 2 rail, 3 bus, 0 tram/light rail, 1 metro, 715 demand-responsive, ... */
  type: number;
};

export type MetaAgency = {
  /** GTFS agency_id. */
  id: string;
  /** Hebrew name (GTFS agency_name). */
  name: string;
  nameEn?: string;
};

export type Meta = {
  version: typeof META_VERSION;
  stops: MetaStop[];
  routes: MetaRoute[];
  agencies: MetaAgency[];
};

/** The name to show for a route: the line number, or the long name for trains. */
export function routeDisplayName(route: MetaRoute): string {
  return route.shortName !== '' ? route.shortName : route.longName;
}

/** JSON bytes (not gzipped). */
export function encodeMeta(meta: Meta): Uint8Array {
  return utf8Encode(JSON.stringify(meta));
}

/** Parse and check meta JSON bytes (already gunzipped). */
export function decodeMeta(bytes: Uint8Array): Meta {
  return parseMeta(JSON.parse(utf8Decode(bytes)));
}

function withOpt<T extends object>(o: T, key: string, v: string | undefined): T {
  return v === undefined ? o : { ...o, [key]: v };
}

/** Check a parsed meta object's shape and cross-references. Throws FormatError. */
export function parseMeta(json: unknown): Meta {
  const m = obj(json, 'meta');
  if (m.version !== META_VERSION)
    throw new FormatError(
      `meta.version: expected ${String(META_VERSION)}, got ${String(m.version)}`,
    );
  const agencies = arr(m.agencies, 'meta.agencies').map((a, i) => {
    const p = `meta.agencies[${String(i)}]`;
    const o = obj(a, p);
    return withOpt<MetaAgency>(
      { id: str(o.id, `${p}.id`), name: str(o.name, `${p}.name`) },
      'nameEn',
      optStr(o.nameEn, `${p}.nameEn`),
    );
  });
  const routes = arr(m.routes, 'meta.routes').map((r, i) => {
    const p = `meta.routes[${String(i)}]`;
    const o = obj(r, p);
    const agency = int(o.agency, `${p}.agency`);
    if (agency >= agencies.length)
      throw new FormatError(`${p}.agency: no agency ${String(agency)}`);
    return withOpt<MetaRoute>(
      {
        shortName: str(o.shortName, `${p}.shortName`),
        longName: str(o.longName, `${p}.longName`),
        agency,
        type: int(o.type, `${p}.type`),
      },
      'longNameEn',
      optStr(o.longNameEn, `${p}.longNameEn`),
    );
  });
  const stops = arr(m.stops, 'meta.stops').map((s, i) => {
    const p = `meta.stops[${String(i)}]`;
    const o = obj(s, p);
    let stop: MetaStop = {
      code: str(o.code, `${p}.code`),
      name: str(o.name, `${p}.name`),
      city: str(o.city, `${p}.city`),
      lat: num(o.lat, `${p}.lat`),
      lon: num(o.lon, `${p}.lon`),
    };
    stop = withOpt(stop, 'nameEn', optStr(o.nameEn, `${p}.nameEn`));
    stop = withOpt(stop, 'cityEn', optStr(o.cityEn, `${p}.cityEn`));
    return stop;
  });
  return { version: META_VERSION, stops, routes, agencies };
}
