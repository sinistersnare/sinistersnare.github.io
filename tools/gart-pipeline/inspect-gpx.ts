import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  METERS_TO_FEET,
  METERS_TO_MILES,
  haversineMeters,
  trackDistanceMeters,
  trackElevationStatsMeters,
} from "./lib/geo.ts";
import type { RoutePoint } from "./lib/types.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const STATE_ABBR: Record<string, string> = {
  Alabama: "AL", Arizona: "AZ", Arkansas: "AR", California: "CA",
  Colorado: "CO", Connecticut: "CT", Delaware: "DE", "District of Columbia": "DC",
  Florida: "FL", Georgia: "GA", Idaho: "ID", Illinois: "IL", Indiana: "IN",
  Iowa: "IA", Kansas: "KS", Kentucky: "KY", Louisiana: "LA", Maine: "ME",
  Maryland: "MD", Massachusetts: "MA", Michigan: "MI", Minnesota: "MN",
  Mississippi: "MS", Missouri: "MO", Montana: "MT", Nebraska: "NE",
  Nevada: "NV", "New Hampshire": "NH", "New Jersey": "NJ", "New Mexico": "NM",
  "New York": "NY", "North Carolina": "NC", "North Dakota": "ND", Ohio: "OH",
  Oklahoma: "OK", Oregon: "OR", Pennsylvania: "PA", "Rhode Island": "RI",
  "South Carolina": "SC", "South Dakota": "SD", Tennessee: "TN", Texas: "TX",
  Utah: "UT", Vermont: "VT", Virginia: "VA", Washington: "WA",
  "West Virginia": "WV", Wisconsin: "WI", Wyoming: "WY",
};

interface StatePoly {
  code: string;
  rings: number[][][];
}

function loadStatePolygons(): StatePoly[] {
  const doc = JSON.parse(
    readFileSync(path.join(__dirname, "basemaps/us-states.geojson"), "utf8")
  );
  const out: StatePoly[] = [];
  for (const f of doc.features) {
    const code = STATE_ABBR[f.properties.name];
    if (!code) continue;
    const rings: number[][][] =
      f.geometry.type === "Polygon"
        ? [f.geometry.coordinates[0]]
        : f.geometry.coordinates.map((p: number[][][]) => p[0]);
    out.push({ code, rings });
  }
  return out;
}

function pointInRing(lon: number, lat: number, ring: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const intersect =
      yi > lat !== yj > lat &&
      lon < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function lookupState(lon: number, lat: number, states: StatePoly[]): string {
  for (const st of states) {
    for (const ring of st.rings) {
      if (pointInRing(lon, lat, ring)) return st.code;
    }
  }
  return "??";
}

function extractRawGpx(xml: string): { name: string; points: RoutePoint[] } {
  const nameMatch = /<trk>[\s\S]*?<name>([^<]+)<\/name>/i.exec(xml) ??
    /<metadata>[\s\S]*?<name>([^<]+)<\/name>/i.exec(xml);
  const name = nameMatch ? nameMatch[1].trim() : "";

  const points: RoutePoint[] = [];
  const ptRegex = /<trkpt\b([^>]*?)(?:>([\s\S]*?)<\/trkpt>|\/>)/gi;
  let match: RegExpExecArray | null;
  while ((match = ptRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const body = match[2] ?? "";
    const latM = /\blat=["']([^"']+)["']/i.exec(attrs);
    const lonM = /\blon=["']([^"']+)["']/i.exec(attrs);
    if (!latM || !lonM) continue;
    const lat = Number.parseFloat(latM[1]);
    const lon = Number.parseFloat(lonM[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const pt: RoutePoint = { lon, lat };
    const eleM = /<ele>([^<]+)<\/ele>/i.exec(body);
    if (eleM) {
      const ele = Number.parseFloat(eleM[1]);
      if (Number.isFinite(ele)) pt.ele = ele;
    }
    const timeM = /<time>([^<]+)<\/time>/i.exec(body);
    if (timeM) pt.time = timeM[1].trim();
    points.push(pt);
  }
  return { name, points };
}

/** Approximate US local date (YYYY-MM-DD) from UTC ISO string + longitude. */
function localDateFromUtc(iso: string, lon: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  // Rough US timezone offset by longitude (-5 EST, -6 CST, -7 MST, -8 PST)
  const offsetHours =
    lon > -85 ? -5 : lon > -102 ? -6 : lon > -115 ? -7 : -8;
  const local = new Date(ms + offsetHours * 3600_000);
  return local.toISOString().slice(0, 10);
}

const dir =
  process.argv[2] ?? path.resolve(__dirname, "../../gart-local/raw/gpx-recorded");
const states = loadStatePolygons();
const files = readdirSync(dir)
  .filter((f) => f.toLowerCase().endsWith(".gpx"))
  .sort();

interface TrackInfo {
  file: string;
  name: string;
  pointCount: number;
  startTime: string;
  endTime: string;
  startMs: number;
  endMs: number;
  localDate: string;
  distMi: number;
  gainFt: number;
  start: [number, number];
  end: [number, number];
  startState: string;
  endState: string;
}

const tracks: TrackInfo[] = [];

for (const file of files) {
  const xml = readFileSync(path.join(dir, file), "utf8");
  const { name, points } = extractRawGpx(xml);
  if (points.length === 0) {
    console.log(`EMPTY GPX: ${file}`);
    continue;
  }
  const first = points[0];
  const last = points[points.length - 1];
  const startTime = points.find((p) => p.time)?.time ?? "";
  const endTime = [...points].reverse().find((p) => p.time)?.time ?? "";
  const distMi = Number((trackDistanceMeters(points) * METERS_TO_MILES).toFixed(1));
  const { gainM } = trackElevationStatsMeters(points);

  tracks.push({
    file,
    name: name || file,
    pointCount: points.length,
    startTime,
    endTime,
    startMs: startTime ? Date.parse(startTime) : 0,
    endMs: endTime ? Date.parse(endTime) : 0,
    localDate: startTime ? localDateFromUtc(startTime, first.lon) : "no-time",
    distMi,
    gainFt: Math.round(gainM * METERS_TO_FEET),
    start: [first.lat, first.lon],
    end: [last.lat, last.lon],
    startState: lookupState(first.lon, first.lat, states),
    endState: lookupState(last.lon, last.lat, states),
  });
}

tracks.sort((a, b) => a.startMs - b.startMs);

console.log(`Found ${tracks.length} GPX tracks (sorted chronologically by <time>):\n`);
console.log(
  `#  | Date       | St    | Dist  | Climb  | Pts   | GapPrev | File`
);
console.log(
  `---+------------+-------+-------+--------+-------+---------+------------------------------------------------`
);

const gaps: Array<{
  afterIdx: number;
  prev: TrackInfo;
  next: TrackInfo;
  gapMi: number;
  dayDiff: number;
}> = [];
const sameDay: Array<[TrackInfo, TrackInfo]> = [];
const overlaps: Array<[TrackInfo, TrackInfo]> = [];
const capped: TrackInfo[] = [];

let totalMi = 0;

for (let i = 0; i < tracks.length; i++) {
  const t = tracks[i];
  totalMi += t.distMi;
  if (t.pointCount >= 9990) capped.push(t);

  let gapStr = "  START";
  if (i > 0) {
    const prev = tracks[i - 1];
    const gapMi = Number(
      (
        haversineMeters(prev.end[1], prev.end[0], t.start[1], t.start[0]) *
        METERS_TO_MILES
      ).toFixed(1)
    );
    gapStr = `${gapMi.toFixed(1).padStart(5)}mi`;
    const dayDiff = Math.round(
      (Date.parse(t.localDate) - Date.parse(prev.localDate)) / 86400_000
    );
    if (gapMi >= 2.0) {
      gaps.push({ afterIdx: i, prev, next: t, gapMi, dayDiff });
      gapStr += "!";
    }
    if (t.localDate === prev.localDate) {
      sameDay.push([prev, t]);
    }
    if (t.startMs > 0 && prev.endMs > 0 && t.startMs < prev.endMs - 60_000) {
      overlaps.push([prev, t]);
    }
  }

  const st =
    t.startState === t.endState
      ? ` ${t.startState}  `
      : `${t.startState}>${t.endState}`;
  console.log(
    `${String(i + 1).padStart(2)} | ${t.localDate} | ${st} | ${t.distMi
      .toFixed(1)
      .padStart(5)} | ${String(t.gainFt).padStart(5)}f | ${String(
      t.pointCount
    ).padStart(5)} | ${gapStr.padStart(7)} | ${t.file}`
  );
}

console.log(`\nTotal recorded distance across ${tracks.length} files: ${totalMi.toFixed(1)} mi`);
console.log(`First track start: (${tracks[0].start[0].toFixed(4)}, ${tracks[0].start[1].toFixed(4)}) [${tracks[0].startState}] on ${tracks[0].localDate}`);
console.log(`Last track end   : (${tracks[tracks.length - 1].end[0].toFixed(4)}, ${tracks[tracks.length - 1].end[1].toFixed(4)}) [${tracks[tracks.length - 1].endState}] on ${tracks[tracks.length - 1].localDate}`);

console.log(`\n=== 10,000-point cap check (${capped.length} tracks >= 9,990 pts) ===`);
for (const c of capped) {
  const idx = tracks.indexOf(c);
  const next = tracks[idx + 1];
  const nextGap = next
    ? (
        haversineMeters(c.end[1], c.end[0], next.start[1], next.start[0]) *
        METERS_TO_MILES
      ).toFixed(1) + " mi to next start"
    : "last track";
  console.log(`  #${idx + 1} ${c.file} (${c.pointCount} pts, ${c.distMi} mi) -> ${nextGap}`);
}

console.log(`\n=== Same-day multiple files (${sameDay.length}) ===`);
for (const [a, b] of sameDay) {
  const overlap = b.startMs < a.endMs - 60_000 ? " [TIME OVERLAP / POSSIBLE DUPLICATE!]" : "";
  console.log(`  ${a.localDate}: ${a.file} (${a.distMi} mi) + ${b.file} (${b.distMi} mi)${overlap}`);
}

console.log(`\n=== Spatial Gaps >= 2.0 mi (${gaps.length}) ===`);
for (const g of gaps) {
  console.log(
    `  After #${g.afterIdx} (${g.prev.localDate} ${g.prev.file}) -> #${g.afterIdx + 1} (${g.next.localDate} ${g.next.file}):\n` +
    `    Gap = ${g.gapMi} mi straight-line (${g.dayDiff} calendar days)\n` +
    `    From (${g.prev.end[0].toFixed(5)}, ${g.prev.end[1].toFixed(5)}) [${g.prev.endState}] -> To (${g.next.start[0].toFixed(5)}, ${g.next.start[1].toFixed(5)}) [${g.next.startState}]`
  );
}
