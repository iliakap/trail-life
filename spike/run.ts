// usage: node run.ts <out dir> <YYYYMMDD>
import { readFileSync } from "node:fs";
import { decode } from "./format.ts";
import { backward, buildIndex, forward, journey, stopsNear, UNREACHED_BWD, UNREACHED_FWD, type Leg, type Result } from "./raptor.ts";

const [outDir, date] = process.argv.slice(2);
const bin = readFileSync(`${outDir}/${date}.bin`);
const meta = JSON.parse(readFileSync(`${outDir}/${date}.meta.json`, "utf8")) as {
  stops: { code: string; name: string; city: string }[];
  routes: { name: string; agency: string; type: number; longName: string }[];
};

let t = performance.now();
const tt = decode(new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength));
const ix = buildIndex(tt);
console.log(`decode + index: ${(performance.now() - t).toFixed(0)} ms, ${ix.footTo.length} walking transfers`);

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const name = (s: number) => `${meta.stops[s].name} (${meta.stops[s].city})`;

// Origin: Azrieli, Tel Aviv. Leave at 08:00, be back by 23:00.
const home = { lat: 32.0745, lon: 34.7918 };
const near = stopsNear(ix, home.lat, home.lon, 1000);
const access = near.map((n) => ({ stop: n.stop, time: 8 * 60 + n.minutes }));
const egress = near.map((n) => ({ stop: n.stop, time: 23 * 60 - n.minutes }));
console.log(`${near.length} stops within 1 km of the origin`);

function bench(label: string, f: () => Result) {
  const ms: number[] = [];
  let r!: Result;
  for (let i = 0; i < 10; i++) {
    const s = performance.now();
    r = f();
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  console.log(`${label}: median ${ms[5].toFixed(0)} ms (min ${ms[0].toFixed(0)}, max ${ms[9].toFixed(0)})`);
  return r;
}
const out = bench("forward  (leave 08:00)", () => forward(ix, access));
const back = bench("backward (home by 23:00)", () => backward(ix, egress));

const reachedOut = out.best.filter((x) => x !== UNREACHED_FWD).length;
const reachedBack = back.best.filter((x) => x !== UNREACHED_BWD).length;
console.log(`reachable stops: ${reachedOut}/${tt.stopCount} going out, ${reachedBack}/${tt.stopCount} have a way home`);

function describe(legs: Leg[], dir: "fwd" | "bwd", start: number) {
  let at = start;
  for (const l of legs) {
    if (l.kind === "ride") {
      const base = tt.patternStopStart[l.pattern];
      const from = tt.patternStops[base + l.fromPos], to = tt.patternStops[base + l.toPos];
      const tBase = tt.tripTimeStart[l.trip];
      const r = meta.routes[tt.tripRoute[l.trip]];
      console.log(`    ${hhmm(tt.times[tBase + l.fromPos])} line ${r.name} (agency ${r.agency}) from ${name(from)}`);
      console.log(`    ${hhmm(tt.times[tBase + l.toPos])}   arrive ${name(to)}`);
      at = to;
    } else if (l.kind === "walk") {
      console.log(`    walk ${l.minutes} min ${dir === "fwd" ? `to ${name(at === l.from ? at : at)}` : `to ${name(l.from)}`}`);
    }
  }
}

const places = ["קרית שמונה", "ירושלים", "באר שבע", "מצפה רמון", "אילת", "מגדל העמק"];
for (const city of places) {
  const stops = meta.stops.map((s, i) => (s.city === city ? i : -1)).filter((i) => i >= 0);
  if (stops.length === 0) { console.log(`\n${city}: no stops with that city name`); continue; }
  const first = stops.reduce((a, b) => (out.best[b] < out.best[a] ? b : a));
  const last = stops.reduce((a, b) => (back.best[b] > back.best[a] ? b : a));
  console.log(`\n${city}`);
  if (out.best[first] === UNREACHED_FWD) console.log("  unreachable going out");
  else {
    console.log(`  earliest arrival ${hhmm(out.best[first])} at ${name(first)}`);
    describe(journey(tt, out, first, "fwd"), "fwd", -1);
  }
  if (back.best[last] === UNREACHED_BWD) console.log("  no way home");
  else {
    console.log(`  latest departure home ${hhmm(back.best[last])} from ${name(last)}`);
    describe(journey(tt, back, last, "bwd"), "bwd", last);
  }
}
