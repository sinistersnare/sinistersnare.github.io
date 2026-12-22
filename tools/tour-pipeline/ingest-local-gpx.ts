import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  METERS_TO_FEET,
  METERS_TO_MILES,
  buildElevationProfile,
  computeSvgBBox,
  createAlbersContiguousUS,
  haversineMeters,
  simplifyTrack,
  trackDistanceMeters,
  trackElevationStatsMeters,
} from "./lib/geo.ts";
import type {
  ChronicleDay,
  ChronicleDocument,
  DayBlock,
  DayRouteFeature,
  DayStats,
  MergedRouteGeoJSON,
  RoutePoint,
  RouteSource,
} from "./lib/types.ts";
import { generateSvgMap } from "./generate-svg-map.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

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
    readFileSync(path.join(__dirname, "data/us-states.geojson"), "utf8")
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
  let bestCode = "US";
  let bestDist = Infinity;
  for (const st of states) {
    for (const ring of st.rings) {
      for (const [rlon, rlat] of ring) {
        const d = (lon - rlon) ** 2 + (lat - rlat) ** 2;
        if (d < bestDist) {
          bestDist = d;
          bestCode = st.code;
        }
      }
    }
  }
  return bestCode;
}

function extractPointsFromTrackFile(filePath: string): { name: string; points: RoutePoint[] } {
  const raw = readFileSync(filePath, "utf8");
  const ext = path.extname(filePath).toLowerCase();

  if (ext === ".geojson" || ext === ".json") {
    const j = JSON.parse(raw);
    const feats =
      j.type === "FeatureCollection"
        ? j.features
        : j.type === "Feature"
          ? [j]
          : [{ geometry: j }];
    const points: RoutePoint[] = [];
    for (const feat of feats) {
      const geom = feat.geometry;
      if (!geom) continue;
      const push = (c: number[]) => {
        if (c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
          points.push({
            lon: c[0],
            lat: c[1],
            ...(Number.isFinite(c[2]) ? { ele: c[2] } : {}),
          });
        }
      };
      if (geom.type === "LineString") {
        for (const c of geom.coordinates as number[][]) push(c);
      } else if (geom.type === "MultiLineString") {
        for (const seg of geom.coordinates as number[][][]) {
          for (const c of seg) push(c);
        }
      }
    }
    return { name: "", points };
  }

  const nameMatch =
    /<trk>[\s\S]*?<name>([^<]+)<\/name>/i.exec(raw) ??
    /<metadata>[\s\S]*?<name>([^<]+)<\/name>/i.exec(raw);
  const name = nameMatch
    ? nameMatch[1]
        .replaceAll("&gt;", ">")
        .replaceAll("&lt;", "<")
        .replaceAll("&amp;", "&")
        .replaceAll("&quot;", '"')
        .trim()
    : "";

  const extractTag = (tag: "trkpt" | "rtept") => {
    const pts: RoutePoint[] = [];
    const ptRegex = new RegExp(
      `<${tag}\\b([^>]*?)(?:>([\\s\\S]*?)<\\/${tag}>|\\/>)`,
      "gi"
    );
    let match: RegExpExecArray | null;
    while ((match = ptRegex.exec(raw)) !== null) {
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
      pts.push(pt);
    }
    return pts;
  };

  let points = extractTag("trkpt");
  if (points.length === 0) points = extractTag("rtept");
  return { name, points };
}

function localDateFromUtc(iso: string, lon: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "unknown";
  const offsetHours =
    lon > -85 ? -5 : lon > -102 ? -6 : lon > -115 ? -7 : -8;
  return new Date(ms + offsetHours * 3600_000).toISOString().slice(0, 10);
}

function formatDateDisplay(isoDate: string): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  if (!y || !m || !d) return isoDate;
  const months = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  return `${months[m - 1]} ${d}, ${y}`;
}

function cleanTrackTitle(rawName: string, fileName: string): string {
  let s = rawName || fileName.replace(/\.(gpx|geojson)$/i, "");
  s = s
    .replace(/\(\d+\)$/g, "")
    .replace(/_on_\d{1,2}_\d{1,2}_\d{2,4}.*$/i, "")
    .replace(/\s+on\s+\d{1,2}\/\d{1,2}\/\d{2,4}.*$/i, "")
    .replaceAll("_", " ")
    .replace(/\s*-+>\s*/g, " → ")
    .replace(/\s*-\s+/g, " → ")
    .replace(/\s+-\s*/g, " → ")
    .replace(/\s{2,}/g, " ")
    .trim();
  return s || fileName.replace(/\.(gpx|geojson)$/i, "");
}

interface ReconstructedManifestEntry {
  date: string;
  file: string;
  title?: string;
  clip_at_recorded_overlap?: boolean;
  /** Optional [lat, lon] to slice start of a longer planned route to an exact gap boundary */
  clip_start?: [number, number];
  /** Optional [lat, lon] to slice end of a longer planned route to an exact gap boundary */
  clip_end?: [number, number];
}

interface TrackPiece {
  file: string;
  title: string;
  source: RouteSource;
  points: RoutePoint[];
  startMs: number;
  date: string;
  clipAtRecordedOverlap?: boolean;
}

function computeMovingSeconds(points: RoutePoint[]): number {
  let movingSec = 0;
  for (let i = 1; i < points.length; i++) {
    const t0 = points[i - 1].time ? Date.parse(points[i - 1].time!) : NaN;
    const t1 = points[i].time ? Date.parse(points[i].time!) : NaN;
    if (Number.isFinite(t0) && Number.isFinite(t1)) {
      const dt = (t1 - t0) / 1000;
      if (dt > 0 && dt <= 300) movingSec += dt;
    }
  }
  return movingSec;
}

function findClosestPointIndex(
  points: RoutePoint[],
  targetLat: number,
  targetLon: number
): { idx: number; distMi: number } {
  let bestIdx = 0;
  let bestDistM = Infinity;
  for (let i = 0; i < points.length; i++) {
    const d = haversineMeters(points[i].lon, points[i].lat, targetLon, targetLat);
    if (d < bestDistM) {
      bestDistM = d;
      bestIdx = i;
    }
  }
  return { idx: bestIdx, distMi: bestDistM * METERS_TO_MILES };
}

function sliceTrackByAnchors(
  points: RoutePoint[],
  clipStart?: [number, number],
  clipEnd?: [number, number]
): RoutePoint[] {
  let startIdx = 0;
  let endIdx = points.length - 1;
  if (clipStart) {
    const res = findClosestPointIndex(points, clipStart[0], clipStart[1]);
    startIdx = res.idx;
  }
  if (clipEnd) {
    const res = findClosestPointIndex(points, clipEnd[0], clipEnd[1]);
    endIdx = res.idx;
  }
  if (endIdx < startIdx) {
    return points.slice(endIdx, startIdx + 1).reverse();
  }
  return points.slice(startIdx, endIdx + 1);
}

function clipTrackAtPoint(points: RoutePoint[], target: RoutePoint): RoutePoint[] {
  const { idx, distMi } = findClosestPointIndex(points, target.lat, target.lon);
  // Only clip if the join point is within 1 mile and leaves a meaningful prefix
  if (distMi <= 1.0 && idx >= 2) {
    return points.slice(0, idx + 1);
  }
  return points;
}

function mergeContinuousSegments(
  segments: RoutePoint[][],
  toleranceDeg: number
): RoutePoint[][] {
  const out: RoutePoint[][] = [];
  for (const rawSeg of segments) {
    const simp = simplifyTrack(rawSeg, toleranceDeg);
    if (simp.length < 2) continue;
    const prev = out[out.length - 1];
    if (prev && prev.length > 0) {
      const prevLast = prev[prev.length - 1];
      const gapMi =
        haversineMeters(prevLast.lon, prevLast.lat, simp[0].lon, simp[0].lat) *
        METERS_TO_MILES;
      if (gapMi < 0.25) {
        prev.push(...simp.slice(1));
        continue;
      }
    }
    out.push(simp);
  }
  return out;
}

function toGeoJsonGeometry(
  segments: RoutePoint[][]
): DayRouteFeature["geometry"] {
  const toCoord = (p: RoutePoint): [number, number] | [number, number, number] => {
    const lon = Number(p.lon.toFixed(5));
    const lat = Number(p.lat.toFixed(5));
    return typeof p.ele === "number"
      ? [lon, lat, Number(p.ele.toFixed(1))]
      : [lon, lat];
  };
  return segments.length === 1
    ? { type: "LineString", coordinates: segments[0].map(toCoord) }
    : { type: "MultiLineString", coordinates: segments.map((s) => s.map(toCoord)) };
}

function main() {
  const localDir = process.argv[2] ?? path.join(__dirname, "local");
  const reconstructedDir = path.join(__dirname, "reconstructed");
  const manifestPath = path.join(__dirname, "reconstructed-manifest.json");
  const toleranceDeg = Number(process.argv[3] ?? 0.0005);
  const svgWidth = 960;
  const svgHeight = 580;

  const states = loadStatePolygons();
  const projection = createAlbersContiguousUS(svgWidth, svgHeight);

  const byDate = new Map<string, TrackPiece[]>();
  const addPiece = (piece: TrackPiece) => {
    const list = byDate.get(piece.date) ?? [];
    list.push(piece);
    byDate.set(piece.date, list);
  };

  // 1. Load reconstructed tracks from manifest
  let reconstructedFileCount = 0;
  if (existsSync(manifestPath) && existsSync(reconstructedDir)) {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
      entries: ReconstructedManifestEntry[];
    };
    for (const entry of manifest.entries) {
      const fullPath = path.join(reconstructedDir, entry.file);
      if (!existsSync(fullPath)) {
        throw new Error(`Missing reconstructed file in manifest: ${fullPath}`);
      }
      const { name, points: rawPoints } = extractPointsFromTrackFile(fullPath);
      const points =
        entry.clip_start || entry.clip_end
          ? sliceTrackByAnchors(rawPoints, entry.clip_start, entry.clip_end)
          : rawPoints;
      if (points.length < 2) continue;
      reconstructedFileCount++;
      addPiece({
        file: entry.file,
        title: entry.title ?? cleanTrackTitle(name, entry.file),
        source: "reconstructed",
        points,
        startMs: Date.parse(`${entry.date}T08:00:00Z`),
        date: entry.date,
        clipAtRecordedOverlap: entry.clip_at_recorded_overlap,
      });
    }
  }

  // 2. Load recorded GPX tracks from local/
  let recordedFileCount = 0;
  if (existsSync(localDir)) {
    const gpxFiles = readdirSync(localDir)
      .filter((f) => f.toLowerCase().endsWith(".gpx"))
      .sort();

    for (const file of gpxFiles) {
      const { name, points } = extractPointsFromTrackFile(path.join(localDir, file));
      if (points.length < 2) continue;
      recordedFileCount++;
      const firstTime = points.find((p) => p.time)?.time ?? "";
      const startMs = firstTime ? Date.parse(firstTime) : 0;
      const date = firstTime
        ? localDateFromUtc(firstTime, points[0].lon)
        : "unknown";
      addPiece({
        file,
        title: cleanTrackTitle(name, file),
        source: "recorded",
        points,
        startMs,
        date,
      });
    }
  }

  const sortedDates = Array.from(byDate.keys()).sort();

  let cumulativeMi = 0;
  let totalElevationGainFt = 0;
  let totalRecordedMi = 0;
  let totalReconstructedMi = 0;

  const statesCrossed: string[] = [];
  const seenStates = new Set<string>();

  const features: DayRouteFeature[] = [];
  const chronicleDays: ChronicleDay[] = [];
  const remainingGaps: string[] = [];

  let prevEndPt: RoutePoint | null = null;
  let prevEndState = "";
  let prevDate = "";

  for (let i = 0; i < sortedDates.length; i++) {
    const date = sortedDates[i];
    const dayNum = i + 1;
    const dayId = `day-${String(dayNum).padStart(2, "0")}`;

    const pieces = byDate.get(date)!;
    // Order reconstructed before recorded within the same day, and sort recorded by timestamp
    pieces.sort((a, b) => {
      if (a.source !== b.source) return a.source === "reconstructed" ? -1 : 1;
      return a.startMs - b.startMs;
    });

    const reconstructedPieces = pieces.filter((p) => p.source === "reconstructed");
    const recordedPieces = pieces.filter((p) => p.source === "recorded");

    // If a day has both reconstructed and recorded (e.g., Sep 20), clip overlap cleanly
    if (reconstructedPieces.length > 0 && recordedPieces.length > 0) {
      const firstRecPt = recordedPieces[0].points[0];
      for (const rp of reconstructedPieces) {
        if (rp.clipAtRecordedOverlap) {
          rp.points = clipTrackAtPoint(rp.points, firstRecPt);
        }
      }
    }

    const allOrderedPieces = [...reconstructedPieces, ...recordedPieces];
    const allRawPts = allOrderedPieces.flatMap((p) => p.points);

    let distM = 0;
    let recDistM = 0;
    let reconDistM = 0;
    let gainM = 0;
    let minM = Infinity;
    let maxM = -Infinity;
    let movingSec = 0;

    for (const p of allOrderedPieces) {
      const d = trackDistanceMeters(p.points);
      distM += d;
      if (p.source === "recorded") recDistM += d;
      else reconDistM += d;

      const ele = trackElevationStatsMeters(p.points);
      gainM += ele.gainM;
      if (ele.minM < minM) minM = ele.minM;
      if (ele.maxM > maxM) maxM = ele.maxM;
      movingSec += computeMovingSeconds(p.points);
    }

    const firstPt = allRawPts[0];
    const lastPt = allRawPts[allRawPts.length - 1];
    const startState = lookupState(firstPt.lon, firstPt.lat, states);
    const endState = lookupState(lastPt.lon, lastPt.lat, states);

    for (const st of [startState, endState]) {
      if (!seenStates.has(st)) {
        seenStates.add(st);
        statesCrossed.push(st);
      }
    }

    const distanceMi = Number((distM * METERS_TO_MILES).toFixed(1));
    const distanceKm = Number((distM / 1000).toFixed(1));
    const elevationGainFt = Math.round(gainM * METERS_TO_FEET);
    const elevationGainM = Math.round(gainM);
    const elevationMinFt = Math.round((Number.isFinite(minM) ? minM : 0) * METERS_TO_FEET);
    const elevationMaxFt = Math.round((Number.isFinite(maxM) ? maxM : 0) * METERS_TO_FEET);

    const cumStart = Number(cumulativeMi.toFixed(1));
    cumulativeMi += distanceMi;
    const cumEnd = Number(cumulativeMi.toFixed(1));
    totalElevationGainFt += elevationGainFt;
    totalRecordedMi += recDistM * METERS_TO_MILES;
    totalReconstructedMi += reconDistM * METERS_TO_MILES;

    const reconSimp = mergeContinuousSegments(
      reconstructedPieces.map((p) => p.points),
      toleranceDeg
    );
    const recSimp = mergeContinuousSegments(
      recordedPieces.map((p) => p.points),
      toleranceDeg
    );

    const flatAllSimp = [...reconSimp.flat(), ...recSimp.flat()];
    const projectedAll = flatAllSimp.map((p) => projection.project(p.lon, p.lat));
    const svg_bbox = computeSvgBBox(projectedAll);
    const midPt = projectedAll[Math.floor(projectedAll.length / 2)] ?? [0, 0];

    const stats: DayStats = {
      distance_mi: distanceMi,
      distance_km: distanceKm,
      elevation_gain_ft: elevationGainFt,
      elevation_gain_m: elevationGainM,
      elevation_min_ft: elevationMinFt,
      elevation_max_ft: elevationMaxFt,
      cumulative_mi_start: cumStart,
      cumulative_mi_end: cumEnd,
      ...(movingSec > 60 ? { moving_time_min: Math.round(movingSec / 60) } : {}),
    };

    const titles = Array.from(new Set(allOrderedPieces.map((p) => p.title)));
    const title =
      reconstructedPieces.length > 0 && recordedPieces.length > 0
        ? reconstructedPieces[0].title
        : titles.join(" + ");
    const location =
      startState === endState ? startState : `${startState} → ${endState}`;

    const dayPrimarySource: RouteSource =
      recordedPieces.length > 0 && reconstructedPieces.length === 0
        ? "recorded"
        : "reconstructed";

    // Emit separate dashed/solid GeoJSON features when a day spans both reconstructed & recorded!
    if (reconSimp.length > 0 && recSimp.length > 0) {
      const reconMi = Number((reconDistM * METERS_TO_MILES).toFixed(1));
      features.push({
        type: "Feature",
        properties: {
          day_id: dayId,
          day_number: dayNum,
          date,
          title,
          location,
          source: "reconstructed",
          stats,
          svg_bbox,
          svg_pin: midPt,
          elevation_profile: buildElevationProfile(
            reconstructedPieces.flatMap((p) => p.points),
            cumStart,
            14
          ),
        },
        geometry: toGeoJsonGeometry(reconSimp),
      });
      features.push({
        type: "Feature",
        properties: {
          day_id: dayId,
          day_number: dayNum,
          date,
          title,
          location,
          source: "recorded",
          stats,
          svg_bbox,
          svg_pin: midPt,
          elevation_profile: buildElevationProfile(
            recordedPieces.flatMap((p) => p.points),
            Number((cumStart + reconMi).toFixed(1)),
            8
          ),
        },
        geometry: toGeoJsonGeometry(recSimp),
      });
    } else {
      const segs = recSimp.length > 0 ? recSimp : reconSimp;
      features.push({
        type: "Feature",
        properties: {
          day_id: dayId,
          day_number: dayNum,
          date,
          title,
          location,
          source: dayPrimarySource,
          stats,
          svg_bbox,
          svg_pin: midPt,
          elevation_profile: buildElevationProfile(allRawPts, cumStart, 18),
        },
        geometry: toGeoJsonGeometry(segs),
      });
    }

    const blocks: DayBlock[] = [];

    if (prevEndPt) {
      const gapMi = Number(
        (
          haversineMeters(prevEndPt.lon, prevEndPt.lat, firstPt.lon, firstPt.lat) *
          METERS_TO_MILES
        ).toFixed(1)
      );
      if (gapMi >= 5.0) {
        remainingGaps.push(
          `Before Day ${dayNum} (${date} ${title}): ${gapMi} mi from (${prevEndPt.lat.toFixed(4)}, ${prevEndPt.lon.toFixed(4)}) [${prevEndState}] -> (${firstPt.lat.toFixed(4)}, ${firstPt.lon.toFixed(4)}) [${startState}]`
        );
        blocks.push({
          type: "field_note",
          label: `Unrecorded Route Gap (${gapMi} mi straight-line)`,
          text:
            `Missing GPS segment between ${formatDateDisplay(prevDate)} (${prevEndPt.lat.toFixed(4)}, ${prevEndPt.lon.toFixed(4)} [${prevEndState}]) ` +
            `and this ride's start (${firstPt.lat.toFixed(4)}, ${firstPt.lon.toFixed(4)} [${startState}]).`,
        });
      }
    }

    if (reconstructedPieces.length > 0 && recordedPieces.length > 0) {
      blocks.push({
        type: "field_note",
        label: "Reconstructed → Recorded GPS Transition",
        text: `First ${(reconDistM * METERS_TO_MILES).toFixed(1)} mi traced as reconstructed route (dashed), seamlessly joining the recorded ${(recDistM * METERS_TO_MILES).toFixed(1)} mi RideWithGPS track (solid) into Turkey Hollow.`,
      });
    } else if (dayPrimarySource === "reconstructed") {
      blocks.push({
        type: "prose",
        text: `Reconstructed approximate trail route (${reconstructedPieces.map((p) => p.file).join(", ")}). Photos, Supernote handwritten pages, and phone notes for this day can be attached in the chronicle manifest.`,
      });
    } else if (recordedPieces.length > 1) {
      blocks.push({
        type: "prose",
        text: `Merged ${recordedPieces.length} same-day GPX recordings: ${recordedPieces
          .map((f) => `${f.file} (${(trackDistanceMeters(f.points) * METERS_TO_MILES).toFixed(1)} mi)`)
          .join(", ")}.`,
      });
    } else {
      blocks.push({
        type: "prose",
        text: `Recorded GPX track (${recordedPieces[0].file}). Photos, Supernote handwritten pages, and phone notes for this day can be attached in the chronicle manifest.`,
      });
    }

    chronicleDays.push({
      id: dayId,
      day_number: dayNum,
      date,
      date_display: formatDateDisplay(date),
      title,
      location,
      state: endState,
      source: dayPrimarySource,
      summary: `${distanceMi} miles across ${location} (+${elevationGainFt.toLocaleString()} ft climbing, max elevation ${elevationMaxFt.toLocaleString()} ft).`,
      stats,
      blocks,
    });

    prevEndPt = lastPt;
    prevEndState = endState;
    prevDate = date;
  }

  const totalDistMi = Number(cumulativeMi.toFixed(1));
  const totalDistKm = Number((cumulativeMi / 0.621371192).toFixed(1));
  const recordedMiRounded = Number(totalRecordedMi.toFixed(1));
  const reconstructedMiRounded = Number(totalReconstructedMi.toFixed(1));

  const mergedRoute: MergedRouteGeoJSON = {
    type: "FeatureCollection",
    metadata: {
      generated_at: new Date().toISOString(),
      total_distance_mi: totalDistMi,
      total_distance_km: totalDistKm,
      total_elevation_gain_ft: totalElevationGainFt,
      recorded_distance_mi: recordedMiRounded,
      reconstructed_distance_mi: reconstructedMiRounded,
      day_count: chronicleDays.length,
      svg_viewbox: [0, 0, svgWidth, svgHeight],
    },
    features,
  };

  const routeOutPath = path.join(REPO_ROOT, "static/tour/data/route.geojson");
  const chronicleOutPath = path.join(REPO_ROOT, "data/tour/chronicle.json");
  const svgOutPath = path.join(REPO_ROOT, "templates/partials/tour-map.svg");

  mkdirSync(path.dirname(routeOutPath), { recursive: true });
  writeFileSync(routeOutPath, JSON.stringify(mergedRoute, null, 2) + "\n");

  const doc: ChronicleDocument = {
    title: "Cross-Country Bicycle Tour",
    subtitle: "Potomac to Pacific — Field Dossier & Hypermedia Route Chronicle",
    route_name: "North Potomac, MD → San Diego, CA",
    date_range: `${formatDateDisplay(chronicleDays[0].date)} – ${formatDateDisplay(chronicleDays[chronicleDays.length - 1].date)}`,
    media_base_url: "./media",
    intro:
      "A coast-to-coast bicycle tour chronicle combining retroactively traced C&O/GAP and Ohio trail miles (dashed) with recorded RideWithGPS tracks (solid) all the way to the Pacific in San Diego.",
    totals: {
      days: chronicleDays.length,
      distance_mi: totalDistMi,
      distance_km: totalDistKm,
      elevation_gain_ft: totalElevationGainFt,
      recorded_distance_mi: recordedMiRounded,
      reconstructed_distance_mi: reconstructedMiRounded,
      states_crossed: statesCrossed,
    },
    days: chronicleDays,
  };

  mkdirSync(path.dirname(chronicleOutPath), { recursive: true });
  writeFileSync(chronicleOutPath, JSON.stringify(doc, null, 2) + "\n");

  generateSvgMap({
    usStatesGeojsonPath: path.join(__dirname, "data/us-states.geojson"),
    route: mergedRoute,
    outSvgPath: svgOutPath,
  });

  console.log(
    `[ingest-local-gpx] Built live route (${reconstructedFileCount} reconstructed + ${recordedFileCount} recorded GPX -> ${chronicleDays.length} riding days):\n` +
      `  Total Distance : ${totalDistMi} mi (${reconstructedMiRounded} mi reconstructed + ${recordedMiRounded} mi recorded)\n` +
      `  Total Climbing : +${totalElevationGainFt.toLocaleString()} ft\n` +
      `  States Crossed : ${statesCrossed.join(" → ")}\n` +
      `  Remaining Gaps (>=5 mi): ${remainingGaps.length}`
  );
  for (const g of remainingGaps) {
    console.log(`    - ${g}`);
  }
}

main();
