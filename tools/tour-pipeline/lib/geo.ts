import type { RoutePoint } from "./types.ts";

const DEG_TO_RAD = Math.PI / 180;
const EARTH_RADIUS_M = 6_371_008.8;
export const METERS_TO_MILES = 0.000621371192;
export const METERS_TO_FEET = 3.2808399;

/** Haversine distance in meters between two [lon, lat] points. */
export function haversineMeters(
  lon1: number,
  lat1: number,
  lon2: number,
  lat2: number
): number {
  const dLat = (lat2 - lat1) * DEG_TO_RAD;
  const dLon = (lon2 - lon1) * DEG_TO_RAD;
  const rLat1 = lat1 * DEG_TO_RAD;
  const rLat2 = lat2 * DEG_TO_RAD;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rLat1) * Math.cos(rLat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Total polyline distance in meters. */
export function trackDistanceMeters(points: RoutePoint[]): number {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += haversineMeters(
      points[i - 1].lon,
      points[i - 1].lat,
      points[i].lon,
      points[i].lat
    );
  }
  return total;
}

/**
 * Computes smoothed elevation gain/min/max in meters.
 * Applies a 3-point moving average and a 2.5m hysteresis threshold to suppress GPS altimeter jitter.
 */
export function trackElevationStatsMeters(points: RoutePoint[]): {
  gainM: number;
  minM: number;
  maxM: number;
} {
  const elevations = points
    .map((p) => p.ele)
    .filter((e): e is number => typeof e === "number" && Number.isFinite(e));

  if (elevations.length === 0) {
    return { gainM: 0, minM: 0, maxM: 0 };
  }

  const smoothed = elevations.map((val, idx) => {
    const prev = elevations[Math.max(0, idx - 1)];
    const next = elevations[Math.min(elevations.length - 1, idx + 1)];
    return (prev + val + next) / 3;
  });

  let gainM = 0;
  let minM = smoothed[0];
  let maxM = smoothed[0];
  let anchor = smoothed[0];
  const deadbandM = 2.5;

  for (let i = 1; i < smoothed.length; i++) {
    const e = smoothed[i];
    if (e < minM) minM = e;
    if (e > maxM) maxM = e;
    const diff = e - anchor;
    if (diff >= deadbandM) {
      gainM += diff;
      anchor = e;
    } else if (diff <= -deadbandM) {
      anchor = e;
    }
  }

  return { gainM, minM, maxM };
}

/** Downsamples a track's [cumulativeDistanceMi, elevationFt] profile to at most `maxSamples` points. */
export function buildElevationProfile(
  points: RoutePoint[],
  cumMiOffset: number,
  maxSamples = 28
): [number, number][] {
  if (points.length === 0) return [];

  const raw: [number, number][] = [];
  let cumM = 0;
  for (let i = 0; i < points.length; i++) {
    if (i > 0) {
      cumM += haversineMeters(
        points[i - 1].lon,
        points[i - 1].lat,
        points[i].lon,
        points[i].lat
      );
    }
    const eleFt = Math.round((points[i].ele ?? 0) * METERS_TO_FEET);
    const mi = Number((cumMiOffset + cumM * METERS_TO_MILES).toFixed(2));
    raw.push([mi, eleFt]);
  }

  if (raw.length <= maxSamples) return raw;

  const sampled: [number, number][] = [];
  const step = (raw.length - 1) / (maxSamples - 1);
  for (let i = 0; i < maxSamples; i++) {
    const idx = Math.round(i * step);
    sampled.push(raw[idx]);
  }
  return sampled;
}

/** Perpendicular squared distance in lon/lat space for Douglas-Peucker. */
function sqSegDist(p: RoutePoint, a: RoutePoint, b: RoutePoint): number {
  let x = a.lon;
  let y = a.lat;
  let dx = b.lon - x;
  let dy = b.lat - y;

  if (dx !== 0 || dy !== 0) {
    const t = ((p.lon - x) * dx + (p.lat - y) * dy) / (dx * dx + dy * dy);
    if (t > 1) {
      x = b.lon;
      y = b.lat;
    } else if (t > 0) {
      x += dx * t;
      y += dy * t;
    }
  }

  dx = p.lon - x;
  dy = p.lat - y;
  return dx * dx + dy * dy;
}

/**
 * Iterative Douglas-Peucker line simplification.
 * Preserves first/last points and optional elevation values.
 * @param toleranceDeg Tolerance in degrees (0.0008° ≈ 70–90m).
 */
export function simplifyTrack(
  points: RoutePoint[],
  toleranceDeg = 0.0008
): RoutePoint[] {
  if (points.length <= 2) return points;

  const sqTol = toleranceDeg * toleranceDeg;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;

  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length > 0) {
    const [first, last] = stack.pop()!;
    let maxSqDist = 0;
    let index = first;

    for (let i = first + 1; i < last; i++) {
      const sqDist = sqSegDist(points[i], points[first], points[last]);
      if (sqDist > maxSqDist) {
        index = i;
        maxSqDist = sqDist;
      }
    }

    if (maxSqDist > sqTol) {
      keep[index] = 1;
      if (index - first > 1) stack.push([first, index]);
      if (last - index > 1) stack.push([index, last]);
    }
  }

  const out: RoutePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) out.push(points[i]);
  }
  return out;
}

/**
 * Albers Equal-Area Conic projection tuned for the contiguous 48 US states.
 * Standard USGS parallels: 29.5°N and 45.5°N, central meridian 96°W, origin 38.7°N.
 */
export interface AlbersProjection {
  width: number;
  height: number;
  project(lon: number, lat: number): [number, number];
}

export function createAlbersContiguousUS(
  width = 960,
  height = 580
): AlbersProjection {
  const phi1 = 29.5 * DEG_TO_RAD;
  const phi2 = 45.5 * DEG_TO_RAD;
  const phi0 = 38.7 * DEG_TO_RAD;
  const lambda0 = -96.0 * DEG_TO_RAD;

  const n = 0.5 * (Math.sin(phi1) + Math.sin(phi2));
  const C = Math.cos(phi1) ** 2 + 2 * n * Math.sin(phi1);
  const rho0 = Math.sqrt(C - 2 * n * Math.sin(phi0)) / n;

  // Scale tuned so contiguous US spans ~880x500 inside a 960x580 canvas with comfortable margins
  const scale = width * 1.18;
  const tx = width * 0.5;
  const ty = height * 0.51;

  return {
    width,
    height,
    project(lon: number, lat: number): [number, number] {
      const phi = lat * DEG_TO_RAD;
      const lambda = lon * DEG_TO_RAD;
      const theta = n * (lambda - lambda0);
      const rho = Math.sqrt(Math.max(0, C - 2 * n * Math.sin(phi))) / n;
      const x = rho * Math.sin(theta) * scale + tx;
      const y = -(rho0 - rho * Math.cos(theta)) * scale + ty;
      return [Number(x.toFixed(2)), Number(y.toFixed(2))];
    },
  };
}

/** Converts a list of projected [x, y] points to a compact SVG path string. */
export function pointsToSvgPath(
  pts: [number, number][],
  close = false
): string {
  if (pts.length === 0) return "";
  const parts: string[] = [`M${pts[0][0]},${pts[0][1]}`];
  for (let i = 1; i < pts.length; i++) {
    parts.push(`L${pts[i][0]},${pts[i][1]}`);
  }
  if (close) parts.push("Z");
  return parts.join("");
}

/** Computes [minX, minY, width, height] for a set of projected points. */
export function computeSvgBBox(
  pts: [number, number][]
): [number, number, number, number] {
  if (pts.length === 0) return [0, 0, 0, 0];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  return [
    Number(minX.toFixed(1)),
    Number(minY.toFixed(1)),
    Number(Math.max(1, maxX - minX).toFixed(1)),
    Number(Math.max(1, maxY - minY).toFixed(1)),
  ];
}
