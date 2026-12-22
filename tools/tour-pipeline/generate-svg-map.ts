import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { MergedRouteGeoJSON } from "./lib/types.ts";
import { createAlbersContiguousUS, pointsToSvgPath } from "./lib/geo.ts";

const EXCLUDED_STATES = new Set(["Alaska", "Hawaii", "Puerto Rico"]);

const STATE_ABBR: Record<string, { code: string; label?: [number, number] }> = {
  Alabama: { code: "AL" },
  Arizona: { code: "AZ" },
  Arkansas: { code: "AR" },
  California: { code: "CA" },
  Colorado: { code: "CO" },
  Connecticut: { code: "CT" },
  Delaware: { code: "DE" },
  Florida: { code: "FL", label: [-81.7, 28.4] },
  Georgia: { code: "GA" },
  Idaho: { code: "ID", label: [-114.6, 44.3] },
  Illinois: { code: "IL" },
  Indiana: { code: "IN" },
  Iowa: { code: "IA" },
  Kansas: { code: "KS" },
  Kentucky: { code: "KY" },
  Louisiana: { code: "LA", label: [-92.4, 31.1] },
  Maine: { code: "ME" },
  Maryland: { code: "MD" },
  Massachusetts: { code: "MA" },
  Michigan: { code: "MI", label: [-84.7, 43.8] },
  Minnesota: { code: "MN" },
  Mississippi: { code: "MS" },
  Missouri: { code: "MO" },
  Montana: { code: "MT" },
  Nebraska: { code: "NE" },
  Nevada: { code: "NV" },
  "New Hampshire": { code: "NH" },
  "New Jersey": { code: "NJ" },
  "New Mexico": { code: "NM" },
  "New York": { code: "NY" },
  "North Carolina": { code: "NC" },
  "North Dakota": { code: "ND" },
  Ohio: { code: "OH" },
  Oklahoma: { code: "OK" },
  Oregon: { code: "OR" },
  Pennsylvania: { code: "PA" },
  "Rhode Island": { code: "RI" },
  "South Carolina": { code: "SC" },
  "South Dakota": { code: "SD" },
  Tennessee: { code: "TN" },
  Texas: { code: "TX", label: [-99.4, 31.4] },
  Utah: { code: "UT" },
  Vermont: { code: "VT" },
  Virginia: { code: "VA", label: [-78.8, 37.5] },
  Washington: { code: "WA" },
  "West Virginia": { code: "WV" },
  Wisconsin: { code: "WI" },
  Wyoming: { code: "WY" },
};

const SKIP_TINY_LABELS = new Set([
  "District of Columbia",
  "Rhode Island",
  "Delaware",
  "Connecticut",
  "Maryland",
  "Massachusetts",
  "New Jersey",
  "New Hampshire",
  "Vermont",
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

function ringCentroid(ring: number[][]): [number, number] {
  let sx = 0;
  let sy = 0;
  for (const pt of ring) {
    sx += pt[0];
    sy += pt[1];
  }
  return [sx / ring.length, sy / ring.length];
}

export interface GenerateSvgMapOptions {
  usStatesGeojsonPath: string;
  route: MergedRouteGeoJSON;
  outSvgPath: string;
}

/**
 * Generates the build-time inline cartographic SVG map (`templates/partials/tour-map.svg`).
 * 100% functional without JavaScript: includes clickable `<a href="#day-XX">` pins,
 * dashed reconstructed early route, solid recorded GPS tracks, state outlines, and graticule.
 * Also carries `data-*` attributes so `<tour-map>` can smoothly zoom/pan and highlight active days.
 */
export function generateSvgMap(options: GenerateSvgMapOptions): string {
  const [vbX, vbY, width, height] = options.route.metadata.svg_viewbox;
  const proj = createAlbersContiguousUS(width, height);

  const statesDoc = JSON.parse(
    readFileSync(options.usStatesGeojsonPath, "utf8")
  ) as { features: StateFeature[] };

  // 1. Graticule lines (subtle topo atlas grid)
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

  // 2. Contiguous US states + labels
  const statePaths: string[] = [];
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
        const projectedRing = ring.map(([lon, lat]) => proj.project(lon, lat));
        dParts.push(pointsToSvgPath(projectedRing, true));
      }
    }

    const meta = STATE_ABBR[name];
    statePaths.push(
      `<path class="map-state" data-state="${escapeXml(meta?.code ?? name)}" d="${dParts.join(" ")}" />`
    );

    if (meta && !SKIP_TINY_LABELS.has(name) && largestRing.length > 0) {
      const [clon, clat] = meta.label ?? ringCentroid(largestRing);
      const [lx, ly] = proj.project(clon, clat);
      stateLabels.push(
        `<text class="map-state-label" x="${lx}" y="${ly}">${escapeXml(meta.code)}</text>`
      );
    }
  }

  // 3. Route segments (background casing + foreground dashed/solid + wide hit targets)
  const routeCasing: string[] = [];
  const routeLines: string[] = [];
  const routePins: string[] = [];

  const features = options.route.features;
  const denseMode = features.length > 24;
  const pinR = denseMode ? 2.7 : 4.2;
  const haloR = denseMode ? 6.5 : 9;
  const pinnedDays = new Set<string>();

  for (const feat of features) {
    const { day_id, day_number, title, location, source, stats, svg_bbox, svg_pin } =
      feat.properties;

    const lineArrays =
      feat.geometry.type === "MultiLineString"
        ? feat.geometry.coordinates
        : [feat.geometry.coordinates];
    const d = lineArrays
      .map((seg) =>
        pointsToSvgPath(seg.map(([lon, lat]) => proj.project(lon, lat)))
      )
      .filter(Boolean)
      .join(" ");

    const bboxAttr = svg_bbox.join(" ");
    const label = `Day ${day_number}: ${title} (${location}, ${stats.distance_mi} mi)`;

    routeCasing.push(
      `<path class="route-casing route-casing--${source}" data-day="${day_id}" d="${d}" />`
    );
    routeLines.push(
      `<a class="route-seg-link" href="#${day_id}" data-day="${day_id}" data-source="${source}" data-bbox="${bboxAttr}" aria-label="${escapeXml(label)}">` +
        `<path class="route-hit" d="${d}" />` +
        `<path id="seg-${day_id}-${source}" class="route-line route-line--${source}" data-day="${day_id}" d="${d}" />` +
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
          `<text class="map-pin-num" x="${px}" y="${Number((py - (denseMode ? 6.5 : 8.5)).toFixed(1))}">${day_number}</text>` +
          `<title>${escapeXml(label)}</title>` +
          `</a>`
      );
    }
  }

  // Start & Finish endpoint markers
  const firstFeat = features[0];
  const lastFeat = features[features.length - 1];
  let endpointMarkup = "";
  if (firstFeat && lastFeat) {
    const firstCoord =
      firstFeat.geometry.type === "MultiLineString"
        ? firstFeat.geometry.coordinates[0][0]
        : firstFeat.geometry.coordinates[0];
    const lastLine =
      lastFeat.geometry.type === "MultiLineString"
        ? lastFeat.geometry.coordinates[lastFeat.geometry.coordinates.length - 1]
        : lastFeat.geometry.coordinates;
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
  class="tour-map-svg${denseMode ? " tour-map-svg--dense" : ""}"
  viewBox="${vbX} ${vbY} ${width} ${height}"
  width="${width}"
  height="${height}"
  role="img"
  aria-labelledby="tour-map-title tour-map-desc"
  data-viewbox="${vbX} ${vbY} ${width} ${height}"
>
  <title id="tour-map-title">Cross-Country Bicycle Tour Route Map</title>
  <desc id="tour-map-desc">Interactive topographic map of the route across the United States showing reconstructed early trail segments as a dashed line and recorded GPS segments as a solid line. Select any numbered marker to jump to that day's chronicle entry.</desc>
  <defs>
    <pattern id="map-paper-grain" width="24" height="24" patternUnits="userSpaceOnUse">
      <circle cx="3" cy="5" r="0.55" fill="currentColor" opacity="0.06" />
      <circle cx="15" cy="14" r="0.45" fill="currentColor" opacity="0.05" />
      <circle cx="21" cy="3" r="0.5" fill="currentColor" opacity="0.04" />
    </pattern>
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
    <g class="map-state-labels" aria-hidden="true">
      ${stateLabels.join("\n      ")}
    </g>
    <g class="map-route-casings" aria-hidden="true">
      ${routeCasing.join("\n      ")}
    </g>
    <g class="map-route-segments">
      ${routeLines.join("\n      ")}
    </g>
    ${endpointMarkup}
    <g class="map-pins">
      ${routePins.join("\n      ")}
    </g>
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
