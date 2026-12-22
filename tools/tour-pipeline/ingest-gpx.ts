import { readFileSync } from "node:fs";
import path from "node:path";
import type { RoutePoint } from "./lib/types.ts";
import {
  METERS_TO_FEET,
  METERS_TO_MILES,
  simplifyTrack,
  trackDistanceMeters,
  trackElevationStatsMeters,
} from "./lib/geo.ts";
import { parseTcxString } from "./ingest-tcx.ts";

export interface ParsedTrack {
  rawPointCount: number;
  simplifiedPointCount: number;
  points: RoutePoint[];
  date?: string;
  distanceMi: number;
  distanceKm: number;
  elevationGainFt: number;
  elevationGainM: number;
  elevationMinFt: number;
  elevationMaxFt: number;
  movingTimeMin?: number;
}

function summarizeTrackPoints(
  points: RoutePoint[],
  toleranceDeg: number
): ParsedTrack {
  const distM = trackDistanceMeters(points);
  const { gainM, minM, maxM } = trackElevationStatsMeters(points);

  let movingSec = 0;
  for (let i = 1; i < points.length; i++) {
    const t0 = points[i - 1].time ? Date.parse(points[i - 1].time!) : NaN;
    const t1 = points[i].time ? Date.parse(points[i].time!) : NaN;
    if (Number.isFinite(t0) && Number.isFinite(t1)) {
      const dt = (t1 - t0) / 1000;
      if (dt > 0 && dt <= 300) movingSec += dt;
    }
  }

  const firstTime = points.find((p) => p.time)?.time;
  const date = firstTime ? firstTime.slice(0, 10) : undefined;
  const simplified = simplifyTrack(points, toleranceDeg);

  return {
    rawPointCount: points.length,
    simplifiedPointCount: simplified.length,
    points: simplified,
    date,
    distanceMi: Number((distM * METERS_TO_MILES).toFixed(1)),
    distanceKm: Number((distM / 1000).toFixed(1)),
    elevationGainFt: Math.round(gainM * METERS_TO_FEET),
    elevationGainM: Math.round(gainM),
    elevationMinFt: Math.round(minM * METERS_TO_FEET),
    elevationMaxFt: Math.round(maxM * METERS_TO_FEET),
    movingTimeMin: movingSec > 60 ? Math.round(movingSec / 60) : undefined,
  };
}

function extractGpxPoints(xml: string, tagName: "trkpt" | "rtept"): RoutePoint[] {
  const points: RoutePoint[] = [];
  // Handles both <trkpt ...>...</trkpt> and self-closing <trkpt .../>
  const ptRegex = new RegExp(
    `<${tagName}\\b([^>]*?)(?:>([\\s\\S]*?)<\\/${tagName}>|\\/>)`,
    "gi"
  );
  let match: RegExpExecArray | null;

  while ((match = ptRegex.exec(xml)) !== null) {
    const attrs = match[1];
    const body = match[2] ?? "";

    const latMatch = /\blat=["']([^"']+)["']/i.exec(attrs);
    const lonMatch = /\blon=["']([^"']+)["']/i.exec(attrs);
    if (!latMatch || !lonMatch) continue;

    const lat = Number.parseFloat(latMatch[1].trim());
    const lon = Number.parseFloat(lonMatch[1].trim());
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const pt: RoutePoint = { lon, lat };
    const eleMatch = /<ele>([^<]+)<\/ele>/i.exec(body);
    if (eleMatch) {
      const ele = Number.parseFloat(eleMatch[1].trim());
      if (Number.isFinite(ele)) pt.ele = ele;
    }
    const timeMatch = /<time>([^<]+)<\/time>/i.exec(body);
    if (timeMatch) {
      pt.time = timeMatch[1].trim();
    }
    points.push(pt);
  }
  return points;
}

/**
 * Parses a standard GPX 1.0/1.1 XML string (RideWithGPS, Garmin, Strava, BRouter).
 * Reads `<trkpt>` tracks first, falling back to `<rtept>` routes if no trackpoints exist.
 */
export function parseGpxString(
  xml: string,
  toleranceDeg = 0.0008
): ParsedTrack {
  let points = extractGpxPoints(xml, "trkpt");
  if (points.length === 0) {
    points = extractGpxPoints(xml, "rtept");
  }
  return summarizeTrackPoints(points, toleranceDeg);
}

export function parseGpxFile(
  filePath: string,
  toleranceDeg = 0.0008
): ParsedTrack {
  const xml = readFileSync(filePath, "utf8");
  return parseGpxString(xml, toleranceDeg);
}

/** Auto-detects `.gpx` (primary) or `.tcx` (fallback) by file extension or XML root. */
export function parseTrackFile(
  filePath: string,
  toleranceDeg = 0.0008
): ParsedTrack {
  const ext = path.extname(filePath).toLowerCase();
  const xml = readFileSync(filePath, "utf8");
  if (ext === ".tcx" || /<TrainingCenterDatabase\b/i.test(xml)) {
    return parseTcxString(xml, toleranceDeg);
  }
  return parseGpxString(xml, toleranceDeg);
}
