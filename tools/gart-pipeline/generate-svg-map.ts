import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MergedRouteGeoJSON, RoutePoint } from "./lib/types.ts";
import {
  createAlbersContiguousUS,
  pointsToSvgPath,
  simplifyTrack,
} from "./lib/geo.ts";

const EXCLUDED_STATES = new Set(["Alaska", "Hawaii", "Puerto Rico"]);

const STATE_ABBR: Record<string, { code: string; label?: [number, number] }> = {
  Alabama: { code: "AL" }, Arizona: { code: "AZ" }, Arkansas: { code: "AR" },
  California: { code: "CA" }, Colorado: { code: "CO" }, Connecticut: { code: "CT" },
  Delaware: { code: "DE" }, Florida: { code: "FL", label: [-81.7, 28.4] },
  Georgia: { code: "GA" }, Idaho: { code: "ID", label: [-114.6, 44.3] },
  Illinois: { code: "IL" }, Indiana: { code: "IN" }, Iowa: { code: "IA" },
  Kansas: { code: "KS" }, Kentucky: { code: "KY" }, Louisiana: { code: "LA", label: [-92.4, 31.1] },
  Maine: { code: "ME" }, Maryland: { code: "MD" }, Massachusetts: { code: "MA" },
  Michigan: { code: "MI", label: [-84.7, 43.8] }, Minnesota: { code: "MN" },
  Mississippi: { code: "MS" }, Missouri: { code: "MO" }, Montana: { code: "MT" },
  Nebraska: { code: "NE" }, Nevada: { code: "NV" }, "New Hampshire": { code: "NH" },
  "New Jersey": { code: "NJ" }, "New Mexico": { code: "NM" }, "New York": { code: "NY" },
  "North Carolina": { code: "NC" }, "North Dakota": { code: "ND" }, Ohio: { code: "OH" },
  Oklahoma: { code: "OK" }, Oregon: { code: "OR" }, Pennsylvania: { code: "PA" },
  "Rhode Island": { code: "RI" }, "South Carolina": { code: "SC" },
  "South Dakota": { code: "SD" }, Tennessee: { code: "TN" }, Texas: { code: "TX", label: [-99.4, 31.4] },
  Utah: { code: "UT" }, Vermont: { code: "VT" }, Virginia: { code: "VA", label: [-78.8, 37.5] },
  Washington: { code: "WA" }, "West Virginia": { code: "WV" },
  Wisconsin: { code: "WI" }, Wyoming: { code: "WY" },
};

const SKIP_TINY_LABELS = new Set([
  "District of Columbia", "Rhode Island", "Delaware", "Connecticut",
  "Maryland", "Massachusetts", "New Jersey", "New Hampshire", "Vermont",
]);

function escapeXml(str: string): string {
  return str
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

interface StateFeature {
  properties: { name: string };
  geometry:
    | { type: "Polygon"; coordinates: number[][][] }
    | { type: "MultiPolygon"; coordinates: number[][][][] };
}

interface RiverFeature {
  properties: { name: string; scalerank: number; tier: "major" | "local" };
  geometry:
    | { type: "LineString"; coordinates: number[][] }
    | { type: "MultiLineString"; coordinates: number[][][] };
}

interface LakeFeature {
  properties: { name: string; scalerank: number; tier: "major" | "local" };
  geometry:
    | { type: "Polygon"; coordinates: number[][][] }
    | { type: "MultiPolygon"; coordinates: number[][][][] };
}

interface PlaceFeature {
  properties: { name: string; scalerank: number; pop: number };
  geometry: { type: "Point"; coordinates: [number, number] };
}

function ringCentroid(ring: number[][]): [number, number] {
  let sx = 0;
  let sy = 0;
  for (const pt of ring) {
    sx += pt[0];
    sy += pt[1];
  }
  return [sx / ring.length, sy / ring.length];
}

function simplifyCoordRing(
  coords: number[][],
  tolDeg: number
): [number, number][] {
  if (coords.length <= 2) return coords.map(([lon, lat]) => [lon, lat]);
  const rpts: RoutePoint[] = coords.map(([lon, lat]) => ({ lon, lat }));
  const simp = simplifyTrack(rpts, tolDeg);
  return simp.map((p) => [p.lon, p.lat]);
}

export interface GenerateSvgMapOptions {
  usStatesGeojsonPath: string;
  usRiversGeojsonPath?: string;
  usLakesGeojsonPath?: string;
  usPlacesGeojsonPath?: string;
  route: MergedRouteGeoJSON;
  outSvgPath: string;
  /** Optional progressive detail bundle (all little rivers, lakes, towns) loaded by JS */
  outDetailJsonPath?: string;
}

/**
 * Generates:
 *  1. Build-time inline cartographic SVG (`templates/partials/gart-map.svg`) with states,
 *     major rivers & lakes, dashed reconstructed + green transit + solid recorded tracks,
 *     and clickable `<a href="#day-XX">` pins (100% functional under `noscript`).
 *  2. Optional frozen detail layer (`static/gart-assets/data/atlas-detail.json`) with all 1,500+
 *     tributaries, 500+ inland lakes, and 670+ US towns that smoothly fade in on zoom.
 */
export function generateSvgMap(options: GenerateSvgMapOptions): string {
  const [vbX, vbY, width, height] = options.route.metadata.svg_viewbox;
  const proj = createAlbersContiguousUS(width, height);

  const statesDoc = JSON.parse(
    readFileSync(options.usStatesGeojsonPath, "utf8")
  ) as { features: StateFeature[] };

  // 1. Graticule lines
  const gratPaths: string[] = [];
  for (let lat = 25; lat <= 50; lat += 5) {
    const pts: [number, number][] = [];
    for (let lon = -128; lon <= -64; lon += 2) {
      pts.push(proj.project(lon, lat));
    }
    gratPaths.push(`<path d="${pointsToSvgPath(pts)}" />`);
  }
  for (let lon = -125; lon <= -65; lon += 10) {
    const pts: [number, number][] = [];
    for (let lat = 24; lat <= 50; lat += 1.5) {
      pts.push(proj.project(lon, lat));
    }
    gratPaths.push(`<path d="${pointsToSvgPath(pts)}" />`);
  }

  // 2. Contiguous US states + clip path + labels
  const statePaths: string[] = [];
  const stateClipUses: string[] = [];
  const stateLabels: string[] = [];

  for (const feat of statesDoc.features) {
    const name = feat.properties.name;
    if (EXCLUDED_STATES.has(name)) continue;

    const polygons =
      feat.geometry.type === "Polygon"
        ? [feat.geometry.coordinates]
        : feat.geometry.coordinates;

    const dParts: string[] = [];
    let largestRing: number[][] = [];

    for (const poly of polygons) {
      for (let r = 0; r < poly.length; r++) {
        const ring = poly[r];
        if (r === 0 && ring.length > largestRing.length) {
          largestRing = ring;
        }
        const simplified = simplifyCoordRing(ring, 0.005);
        if (simplified.length < 3) continue;
        const projectedRing = simplified.map(([lon, lat]) => proj.project(lon, lat));
        dParts.push(pointsToSvgPath(projectedRing, true));
      }
    }

    const meta = STATE_ABBR[name];
    const stateCode = meta?.code ?? name;
    const stateId = `map-state-${stateCode.replace(/[^A-Za-z0-9_-]+/g, "-")}`;
    statePaths.push(
      `<path id="${escapeXml(stateId)}" class="map-state" data-state="${escapeXml(stateCode)}" d="${dParts.join(" ")}" />`
    );
    stateClipUses.push(`<use href="#${escapeXml(stateId)}" />`);

    if (meta && !SKIP_TINY_LABELS.has(name) && largestRing.length > 0) {
      const [clon, clat] = meta.label ?? ringCentroid(largestRing);
      const [lx, ly] = proj.project(clon, clat);
      stateLabels.push(
        `<text class="map-state-label" x="${lx}" y="${ly}">${escapeXml(meta.code)}</text>`
      );
    }
  }

  // 3. Hydrography (Inline Major Rivers & Lakes + Frozen Detail Bundle for little creeks/lakes/towns)
  const majorLakesSvg: string[] = [];
  const majorRiversSvg: string[] = [];

  const detailRiversMid: string[] = [];
  const detailRiversFine: string[] = [];
  const detailLakesMid: string[] = [];
  const detailLakesFine: string[] = [];
  const detailPlaces: Array<{ n: string; x: number; y: number; t: 1 | 2 | 3 }> = [];

  const dataDir = path.dirname(options.usStatesGeojsonPath);
  const lakesPath =
    options.usLakesGeojsonPath ?? path.join(dataDir, "us-lakes.geojson");
  const riversPath =
    options.usRiversGeojsonPath ?? path.join(dataDir, "us-rivers.geojson");
  const placesPath =
    options.usPlacesGeojsonPath ?? path.join(dataDir, "us-places.geojson");

  if (existsSync(lakesPath)) {
    const lakesDoc = JSON.parse(readFileSync(lakesPath, "utf8")) as {
      features: LakeFeature[];
    };
    for (const feat of lakesDoc.features) {
      const rank = feat.properties.scalerank;
      const isMajor = feat.properties.tier === "major" && rank <= 5;
      const tol = isMajor ? 0.015 : 0.008;
      const polygons =
        feat.geometry.type === "Polygon"
          ? [feat.geometry.coordinates]
          : feat.geometry.coordinates;

      const dParts: string[] = [];
      for (const poly of polygons) {
        for (const ring of poly) {
          const simp = simplifyCoordRing(ring, tol);
          if (simp.length < 3) continue;
          const pts = simp.map(([lon, lat]) => proj.project(lon, lat));
          dParts.push(pointsToSvgPath(pts, true));
        }
      }
      if (dParts.length === 0) continue;
      const d = dParts.join(" ");
      if (isMajor) {
        majorLakesSvg.push(`<path class="map-lake map-lake--major" d="${d}" />`);
      } else if (rank <= 8) {
        detailLakesMid.push(d);
      } else {
        detailLakesFine.push(d);
      }
    }
  }

  if (existsSync(riversPath)) {
    const riversDoc = JSON.parse(readFileSync(riversPath, "utf8")) as {
      features: RiverFeature[];
    };
    for (const feat of riversDoc.features) {
      const rank = feat.properties.scalerank;
      const isMajor = feat.properties.tier === "major" && rank <= 5;
      const tol = isMajor ? 0.018 : rank <= 8 ? 0.012 : 0.008;
      const lines =
        feat.geometry.type === "LineString"
          ? [feat.geometry.coordinates]
          : feat.geometry.coordinates;

      const dParts: string[] = [];
      for (const line of lines) {
        const simp = simplifyCoordRing(line, tol);
        if (simp.length < 2) continue;
        const pts = simp.map(([lon, lat]) => proj.project(lon, lat));
        dParts.push(pointsToSvgPath(pts, false));
      }
      if (dParts.length === 0) continue;
      const d = dParts.join(" ");
      if (isMajor) {
        majorRiversSvg.push(`<path class="map-river map-river--major" d="${d}" />`);
      } else if (feat.properties.tier === "major" || rank <= 8) {
        detailRiversMid.push(d);
      } else {
        detailRiversFine.push(d);
      }
    }
  }

  if (existsSync(placesPath)) {
    const placesDoc = JSON.parse(readFileSync(placesPath, "utf8")) as {
      features: PlaceFeature[];
    };
    for (const feat of placesDoc.features) {
      const [lon, lat] = feat.geometry.coordinates;
      const [x, y] = proj.project(lon, lat);
      const r = feat.properties.scalerank;
      const t: 1 | 2 | 3 = r <= 3 ? 1 : r <= 6 ? 2 : 3;
      detailPlaces.push({ n: feat.properties.name, x, y, t });
    }
  }

  if (options.outDetailJsonPath) {
    mkdirSync(path.dirname(options.outDetailJsonPath), { recursive: true });
    writeFileSync(
      options.outDetailJsonPath,
      JSON.stringify({
        lakes_mid: detailLakesMid.join(" "),
        lakes_fine: detailLakesFine.join(" "),
        rivers_mid: detailRiversMid.join(" "),
        rivers_fine: detailRiversFine.join(" "),
        places: detailPlaces,
      })
    );
  }

  // 4. Route segments (background casing + foreground dashed/solid/transit + wide hit targets)
  const routeCasing: string[] = [];
  const routeLines: string[] = [];
  const routePins: string[] = [];
  const restTethers: string[] = [];

  const features = options.route.features;
  const denseMode = features.length > 24;
  const pinR = denseMode ? 2.7 : 4.2;
  const haloR = denseMode ? 6.5 : 9;
  const pinnedDays = new Set<string>();
  const segIdCounts = new Map<string, number>();

  // Separate Point (zero/rest day) features so overlapping rest days in the same city
  // fan out cleanly with a delicate leader tether back to the exact city point.
  const restFeatures = features.filter((f) => f.geometry.type === "Point");
  const lineFeatures = features.filter((f) => f.geometry.type !== "Point");

  for (const feat of lineFeatures) {
    const { day_id, date, date_short, title, location, source, svg_bbox, svg_pin } =
      feat.properties;

    const lineArrays =
      feat.geometry.type === "MultiLineString"
        ? feat.geometry.coordinates
        : [feat.geometry.coordinates as ([number, number] | [number, number, number])[]];
    const d = lineArrays
      .map((seg) =>
        pointsToSvgPath(seg.map(([lon, lat]) => proj.project(lon, lat)))
      )
      .filter(Boolean)
      .join(" ");

    const bboxAttr = svg_bbox.join(" ");
    const dateLabel = date_short ?? date;
    const label = `${dateLabel} · ${location}`;
    const segKey = `${day_id}-${source}`;
    const segIdx = (segIdCounts.get(segKey) ?? 0) + 1;
    segIdCounts.set(segKey, segIdx);
    const segId = segIdx === 1 ? `seg-${segKey}` : `seg-${segKey}-${segIdx}`;

    routeCasing.push(
      `<path class="route-casing route-casing--${source}" data-day="${day_id}" d="${d}" />`
    );
    routeLines.push(
      `<a class="route-seg-link" href="#${day_id}" data-day="${day_id}" data-source="${source}" data-bbox="${bboxAttr}" aria-label="${escapeXml(label)}">` +
        `<path class="route-hit" d="${d}" />` +
        `<path id="${segId}" class="route-line route-line--${source}" data-day="${day_id}" d="${d}" />` +
        `<title>${escapeXml(label)}</title>` +
        `</a>`
    );

    if (!pinnedDays.has(day_id)) {
      pinnedDays.add(day_id);
      const [px, py] = svg_pin;
      routePins.push(
        `<a class="map-pin map-pin--${source}" href="#${day_id}" data-day="${day_id}" data-source="${source}" data-bbox="${bboxAttr}" aria-label="${escapeXml(label)}">` +
          `<circle class="map-pin-halo" cx="${px}" cy="${py}" r="${haloR}" />` +
          `<circle class="map-pin-dot" cx="${px}" cy="${py}" r="${pinR}" />` +
          `<title>${escapeXml(label)}</title>` +
          `</a>`
      );
    }
  }

  // Cluster overlapping rest days (within 5 SVG units) and fan them smoothly around the stop anchor
  interface RestCluster {
    ax: number;
    ay: number;
    items: typeof restFeatures;
  }
  const clusters: RestCluster[] = [];
  for (const rf of restFeatures) {
    const [ax, ay] = rf.properties.svg_pin;
    let found = clusters.find((c) => Math.hypot(c.ax - ax, c.ay - ay) < 5.0);
    if (!found) {
      found = { ax, ay, items: [] };
      clusters.push(found);
    }
    found.items.push(rf);
  }

  for (const cluster of clusters) {
    const count = cluster.items.length;
    for (let idx = 0; idx < count; idx++) {
      const rf = cluster.items[idx];
      const { day_id, date, date_short, title, location, svg_bbox } = rf.properties;
      const bboxAttr = svg_bbox.join(" ");
      const dateLabel = date_short ?? date;
      const label = `${dateLabel} · ${location} (Rest day)`;

      // Offset slightly north/northeast; when multiple rest days share one city, fan them in a tidy arc
      let px = cluster.ax;
      let py = cluster.ay;
      if (count === 1) {
        px = Number((cluster.ax + 4.5).toFixed(2));
        py = Number((cluster.ay - 6.0).toFixed(2));
      } else {
        const radius = Math.min(14, 7.5 + count * 1.1);
        const startAngle = -Math.PI * 0.85;
        const endAngle = -Math.PI * 0.15;
        const angle =
          startAngle + ((endAngle - startAngle) * idx) / Math.max(1, count - 1);
        px = Number((cluster.ax + Math.cos(angle) * radius).toFixed(2));
        py = Number((cluster.ay + Math.sin(angle) * radius).toFixed(2));
      }

      restTethers.push(
        `<line class="map-rest-tether" data-day="${day_id}" x1="${cluster.ax}" y1="${cluster.ay}" x2="${px}" y2="${py}" />`
      );

      const r = denseMode ? 3.2 : 4.5;
      const diamondPts = [
        `${px},${Number((py - r).toFixed(2))}`,
        `${Number((px + r).toFixed(2))},${py}`,
        `${px},${Number((py + r).toFixed(2))}`,
        `${Number((px - r).toFixed(2))},${py}`,
      ].join(" ");
      routePins.push(
        `<a class="map-pin map-pin--rest" href="#${day_id}" data-day="${day_id}" data-source="rest" data-bbox="${bboxAttr}" aria-label="${escapeXml(label)}">` +
          `<circle class="map-pin-halo" cx="${px}" cy="${py}" r="${haloR}" />` +
          `<polygon class="map-pin-diamond" points="${diamondPts}" />` +
          `<title>${escapeXml(label)}</title>` +
          `</a>`
      );
    }
  }

  // Start & Finish endpoint markers (from first/last riding line feature)
  const firstFeat = lineFeatures[0];
  const lastFeat = lineFeatures[lineFeatures.length - 1];
  let endpointMarkup = "";
  if (firstFeat && lastFeat) {
    const firstCoord =
      firstFeat.geometry.type === "MultiLineString"
        ? firstFeat.geometry.coordinates[0][0]
        : (firstFeat.geometry.coordinates as ([number, number] | [number, number, number])[])[0];
    const lastLine =
      lastFeat.geometry.type === "MultiLineString"
        ? lastFeat.geometry.coordinates[lastFeat.geometry.coordinates.length - 1]
        : (lastFeat.geometry.coordinates as ([number, number] | [number, number, number])[]);
    const lastCoord = lastLine[lastLine.length - 1];
    const [sx, sy] = proj.project(firstCoord[0], firstCoord[1]);
    const [ex, ey] = proj.project(lastCoord[0], lastCoord[1]);
    endpointMarkup = `
      <g class="map-endpoints" aria-hidden="true">
        <g transform="translate(${sx}, ${sy})">
          <circle r="5.5" class="map-endpoint map-endpoint--start" />
          <text x="10" y="-8" class="map-endpoint-label">START</text>
        </g>
        <g transform="translate(${ex}, ${ey})">
          <circle r="5.5" class="map-endpoint map-endpoint--finish" />
          <text x="10" y="14" class="map-endpoint-label">FINISH</text>
        </g>
      </g>`;
  }

  const svg = `<svg
  class="gart-map-svg${denseMode ? " gart-map-svg--dense" : ""}"
  viewBox="${vbX} ${vbY} ${width} ${height}"
  width="${width}"
  height="${height}"
  role="img"
  aria-labelledby="gart-map-title gart-map-desc"
  data-viewbox="${vbX} ${vbY} ${width} ${height}"
>
  <title id="gart-map-title">Great American Road Trip Route Map</title>
  <desc id="gart-map-desc">Interactive topographic map of the route across the United States showing reconstructed early trail segments as a dashed blue line, non-bike vehicle transit as a dashed green line, and recorded GPS bike tracks as a solid terracotta line. Select any marker to jump to that day's chronicle entry.</desc>
  <defs>
    <pattern id="map-paper-grain" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="3" cy="5" r="0.55" fill="currentColor" opacity="0.06" />
      <circle cx="15" cy="14" r="0.45" fill="currentColor" opacity="0.05" />
      <circle cx="21" cy="3" r="0.5" fill="currentColor" opacity="0.04" />
    </pattern>
    <clipPath id="us-land-clip">
      ${stateClipUses.join("\n      ")}
    </clipPath>
  </defs>
  <rect class="map-ocean" x="${vbX}" y="${vbY}" width="${width}" height="${height}" />
  <rect x="${vbX}" y="${vbY}" width="${width}" height="${height}" fill="url(#map-paper-grain)" pointer-events="none" />

  <g class="map-viewport" data-map-viewport>
    <g class="map-graticule" aria-hidden="true">
      ${gratPaths.join("\n      ")}
    </g>
    <g class="map-states" aria-hidden="true">
      ${statePaths.join("\n      ")}
    </g>
    <g class="map-hydro-major" clip-path="url(#us-land-clip)" aria-hidden="true">
      ${majorLakesSvg.join("\n      ")}
      ${majorRiversSvg.join("\n      ")}
    </g>
    <g class="map-hydro-detail" data-map-detail-hydro clip-path="url(#us-land-clip)" aria-hidden="true"></g>
    <g class="map-state-labels" aria-hidden="true">
      ${stateLabels.join("\n      ")}
    </g>
    <g class="map-places-detail" data-map-detail-places aria-hidden="true"></g>
    <g class="map-route-casings" aria-hidden="true">
      ${routeCasing.join("\n      ")}
    </g>
    <g class="map-route-segments">
      ${routeLines.join("\n      ")}
    </g>
    ${endpointMarkup}
    <g class="map-rest-tethers" aria-hidden="true">
      ${restTethers.join("\n      ")}
    </g>
    <g class="map-pins">
      ${routePins.join("\n      ")}
    </g>
    <g class="map-photo-pins" data-map-photo-pins></g>
  </g>

  <g class="map-chrome" aria-hidden="true">
    <g class="map-compass" transform="translate(54, 514)">
      <circle r="18" class="compass-ring" />
      <path d="M0,-14 L3.5,0 L0,-3.5 L-3.5,0 Z" class="compass-north" />
      <path d="M0,14 L3.5,0 L0,3.5 L-3.5,0 Z" class="compass-south" />
      <text x="0" y="-21" text-anchor="middle" class="compass-label">N</text>
    </g>
    <g class="map-scale" transform="translate(94, 526)">
      <line x1="0" y1="0" x2="96" y2="0" class="scale-bar" />
      <line x1="0" y1="-4" x2="0" y2="4" class="scale-tick" />
      <line x1="48" y1="-3" x2="48" y2="3" class="scale-tick" />
      <line x1="96" y1="-4" x2="96" y2="4" class="scale-tick" />
      <text x="0" y="-7" class="scale-text">0</text>
      <text x="96" y="-7" text-anchor="end" class="scale-text">~400 mi</text>
    </g>
  </g>
</svg>
`;

  mkdirSync(path.dirname(options.outSvgPath), { recursive: true });
  writeFileSync(options.outSvgPath, svg);
  return svg;
}
