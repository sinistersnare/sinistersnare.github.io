import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type {
  DayRouteFeature,
  DayStats,
  MergedRouteGeoJSON,
  RoutePoint,
  RouteSource,
} from "./lib/types.ts";
import {
  METERS_TO_FEET,
  METERS_TO_MILES,
  buildElevationProfile,
  computeSvgBBox,
  createAlbersContiguousUS,
  simplifyTrack,
  trackDistanceMeters,
  trackElevationStatsMeters,
} from "./lib/geo.ts";
import { parseTrackFile } from "./ingest-gpx.ts";

export interface RouteDayDescriptor {
  id: string;
  day_number: number;
  date: string;
  title: string;
  location: string;
  source: RouteSource;
  /** Filename inside tracksDir (defaults to `${id}.gpx`, with `${id}.tcx` fallback) */
  track_file?: string;
  /** Legacy alias for track_file */
  gpx_file?: string;
  tcx_file?: string;
}

interface RawGeoJSONFeature {
  type: "Feature";
  properties?: Record<string, unknown>;
  geometry: {
    type: "LineString" | "MultiLineString";
    coordinates: unknown;
  };
}

function extractLineCoords(feature: RawGeoJSONFeature): RoutePoint[] {
  const pts: RoutePoint[] = [];
  const pushCoord = (c: number[]) => {
    if (c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])) {
      const pt: RoutePoint = { lon: c[0], lat: c[1] };
      if (c.length >= 3 && Number.isFinite(c[2])) pt.ele = c[2];
      pts.push(pt);
    }
  };

  if (feature.geometry.type === "LineString") {
    for (const c of feature.geometry.coordinates as number[][]) pushCoord(c);
  } else if (feature.geometry.type === "MultiLineString") {
    for (const seg of feature.geometry.coordinates as number[][][]) {
      for (const c of seg) pushCoord(c);
    }
  }
  return pts;
}

export interface MergeRouteOptions {
  days: RouteDayDescriptor[];
  reconstructedGeojsonPath?: string;
  tracksDir?: string;
  /** Legacy alias for tracksDir */
  tcxDir?: string;
  outPath: string;
  toleranceDeg?: number;
  svgWidth?: number;
  svgHeight?: number;
}

/**
 * Merges reconstructed early-route GeoJSON segments + recorded RideWithGPS .tcx tracks
 * into a single simplified GeoJSON FeatureCollection with cumulative stats & SVG bounds.
 */
export function mergeRoute(options: MergeRouteOptions): MergedRouteGeoJSON {
  const toleranceDeg = options.toleranceDeg ?? 0.0008;
  const svgWidth = options.svgWidth ?? 960;
  const svgHeight = options.svgHeight ?? 580;
  const projection = createAlbersContiguousUS(svgWidth, svgHeight);

  // Load reconstructed early route GeoJSON if provided
  const reconstructedByDay = new Map<string, RoutePoint[]>();
  let singleReconstructedLine: RoutePoint[] | null = null;

  if (
    options.reconstructedGeojsonPath &&
    existsSync(options.reconstructedGeojsonPath)
  ) {
    const raw = JSON.parse(
      readFileSync(options.reconstructedGeojsonPath, "utf8")
    );
    const features: RawGeoJSONFeature[] =
      raw.type === "FeatureCollection"
        ? raw.features
        : raw.type === "Feature"
          ? [raw]
          : [];

    for (const feat of features) {
      const dayId =
        typeof feat.properties?.day_id === "string"
          ? feat.properties.day_id
          : undefined;
      const pts = extractLineCoords(feat);
      if (dayId && pts.length > 0) {
        reconstructedByDay.set(dayId, pts);
      } else if (pts.length > 0 && !singleReconstructedLine) {
        singleReconstructedLine = pts;
      }
    }
  }

  // If only a single continuous traced LineString was provided, split it evenly across reconstructed days
  const reconstructedDays = options.days.filter(
    (d) => d.source === "reconstructed" && !reconstructedByDay.has(d.id)
  );
  if (singleReconstructedLine && reconstructedDays.length > 0) {
    const n = reconstructedDays.length;
    const totalPts = singleReconstructedLine.length;
    for (let i = 0; i < n; i++) {
      const startIdx = Math.floor((i * (totalPts - 1)) / n);
      const endIdx = Math.floor(((i + 1) * (totalPts - 1)) / n);
      reconstructedByDay.set(
        reconstructedDays[i].id,
        singleReconstructedLine.slice(startIdx, endIdx + 1)
      );
    }
  }

  let cumulativeMi = 0;
  let totalElevationGainFt = 0;
  let recordedMi = 0;
  let reconstructedMi = 0;

  const features: DayRouteFeature[] = [];

  for (const day of options.days) {
    let rawPoints: RoutePoint[] = [];
    let simplifiedPoints: RoutePoint[] = [];
    let distanceMi = 0;
    let distanceKm = 0;
    let elevationGainFt = 0;
    let elevationGainM = 0;
    let elevationMinFt = 0;
    let elevationMaxFt = 0;
    let movingTimeMin: number | undefined;

    const tracksDir = options.tracksDir ?? options.tcxDir;
    if (day.source === "recorded" && tracksDir) {
      const explicitFile = day.track_file ?? day.gpx_file ?? day.tcx_file;
      let trackPath: string;
      if (explicitFile) {
        trackPath = path.join(tracksDir, explicitFile);
      } else {
        const gpxCandidate = path.join(tracksDir, `${day.id}.gpx`);
        const tcxCandidate = path.join(tracksDir, `${day.id}.tcx`);
        trackPath = existsSync(gpxCandidate) ? gpxCandidate : tcxCandidate;
      }
      if (!existsSync(trackPath)) {
        throw new Error(`Missing GPX/TCX track file for ${day.id}: ${trackPath}`);
      }
      const parsed = parseTrackFile(trackPath, toleranceDeg);
      simplifiedPoints = parsed.points;
      rawPoints = parsed.points;
      distanceMi = parsed.distanceMi;
      distanceKm = parsed.distanceKm;
      elevationGainFt = parsed.elevationGainFt;
      elevationGainM = parsed.elevationGainM;
      elevationMinFt = parsed.elevationMinFt;
      elevationMaxFt = parsed.elevationMaxFt;
      movingTimeMin = parsed.movingTimeMin;
    } else {
      const traced = reconstructedByDay.get(day.id);
      if (!traced || traced.length < 2) {
        throw new Error(
          `Missing reconstructed route coordinates for ${day.id}`
        );
      }
      rawPoints = traced;
      const distM = trackDistanceMeters(rawPoints);
      const { gainM, minM, maxM } = trackElevationStatsMeters(rawPoints);
      simplifiedPoints = simplifyTrack(rawPoints, toleranceDeg);
      distanceMi = Number((distM * METERS_TO_MILES).toFixed(1));
      distanceKm = Number((distM / 1000).toFixed(1));
      elevationGainFt = Math.round(gainM * METERS_TO_FEET);
      elevationGainM = Math.round(gainM);
      elevationMinFt = Math.round(minM * METERS_TO_FEET);
      elevationMaxFt = Math.round(maxM * METERS_TO_FEET);
    }

    const cumStart = Number(cumulativeMi.toFixed(1));
    cumulativeMi += distanceMi;
    const cumEnd = Number(cumulativeMi.toFixed(1));
    totalElevationGainFt += elevationGainFt;
    if (day.source === "recorded") recordedMi += distanceMi;
    else reconstructedMi += distanceMi;

    const projected = simplifiedPoints.map((p) =>
      projection.project(p.lon, p.lat)
    );
    const svg_bbox = computeSvgBBox(projected);
    const midPt = projected[Math.floor(projected.length / 2)] ?? [0, 0];

    const stats: DayStats = {
      distance_mi: distanceMi,
      distance_km: distanceKm,
      elevation_gain_ft: elevationGainFt,
      elevation_gain_m: elevationGainM,
      elevation_min_ft: elevationMinFt,
      elevation_max_ft: elevationMaxFt,
      cumulative_mi_start: cumStart,
      cumulative_mi_end: cumEnd,
      ...(movingTimeMin !== undefined ? { moving_time_min: movingTimeMin } : {}),
    };

    const coordinates: ([number, number] | [number, number, number])[] =
      simplifiedPoints.map((p) => {
        const lon = Number(p.lon.toFixed(5));
        const lat = Number(p.lat.toFixed(5));
        return typeof p.ele === "number"
          ? [lon, lat, Number(p.ele.toFixed(1))]
          : [lon, lat];
      });

    features.push({
      type: "Feature",
      properties: {
        day_id: day.id,
        day_number: day.day_number,
        date: day.date,
        title: day.title,
        location: day.location,
        source: day.source,
        stats,
        svg_bbox,
        svg_pin: midPt,
        elevation_profile: buildElevationProfile(rawPoints, cumStart, 24),
      },
      geometry: {
        type: "LineString",
        coordinates,
      },
    });
  }

  const merged: MergedRouteGeoJSON = {
    type: "FeatureCollection",
    metadata: {
      generated_at: new Date().toISOString(),
      total_distance_mi: Number(cumulativeMi.toFixed(1)),
      total_distance_km: Number((cumulativeMi / 0.621371192).toFixed(1)),
      total_elevation_gain_ft: totalElevationGainFt,
      recorded_distance_mi: Number(recordedMi.toFixed(1)),
      reconstructed_distance_mi: Number(reconstructedMi.toFixed(1)),
      day_count: features.length,
      svg_viewbox: [0, 0, svgWidth, svgHeight],
    },
    features,
  };

  mkdirSync(path.dirname(options.outPath), { recursive: true });
  writeFileSync(options.outPath, JSON.stringify(merged, null, 2) + "\n");
  return merged;
}
