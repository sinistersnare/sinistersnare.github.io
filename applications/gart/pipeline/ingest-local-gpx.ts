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
  DayGalleryItem,
  DayMediaGallery,
  DayRouteFeature,
  DaySource,
  DayStats,
  HandwritingAsset,
  ImageAsset,
  MergedRouteGeoJSON,
  RoutePoint,
  RouteSource,
} from "./lib/types.ts";
import {
  loadTomlDirectory,
  loadTomlFiles,
  writeRestDayTemplate,
  writeStarterDayToml,
  writeStarterMetaToml,
  writeStarterRestDayToml,
} from "./lib/toml.ts";
import type { DayMediaItem, MediaIndex } from "./process-gart-media.ts";
import type { SupernoteIndex, SupernoteIndexItem } from "./import-supernote.ts";
import { processPhoto } from "./process-photos.ts";
import { processSupernotePng } from "./process-supernote.ts";
import { processAudio } from "./process-audio.ts";
import { generateSvgMap } from "./generate-svg-map.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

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

function formatDateShort(isoDate: string): string {
  const [, m, d] = isoDate.split("-").map(Number);
  if (!m || !d) return isoDate;
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${months[m - 1]} ${d}`;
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
  source?: "reconstructed" | "transit";
  order?: number;
  start_time?: string;
  clip_at_recorded_overlap?: boolean;
  clip_recorded_file?: string;
  clip_start?: [number, number];
  clip_end?: [number, number];
}

interface TrackPiece {
  file: string;
  title: string;
  source: RouteSource;
  order?: number;
  points: RoutePoint[];
  startMs: number;
  date: string;
  clipAtRecordedOverlap?: boolean;
  clipRecordedFile?: string;
}

interface TourMetaToml {
  title?: string;
  subtitle?: string;
  route_name?: string;
  media_base_url?: string;
  intro?: string;
}

interface DayEditorialToml {
  draft?: boolean;
  rest_day?: boolean;
  title?: string;
  location?: string;
  state?: string;
  states?: string[];
  coords?: [number, number]; // [lat, lon]
  camp?: string;
  weather?: string;
  summary?: string;
  hide_route_note?: boolean;
  exclude_media?: string[];
  media_captions?: Record<string, string>;
  blocks?: Record<string, unknown>[];
}

function formatTimeDisplay(hhmmss: string): string {
  const [hStr, mStr] = hhmmss.split(":");
  const h = Number(hStr);
  if (!Number.isFinite(h) || !mStr) return hhmmss;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 || 12;
  return `${h12}:${mStr} ${suffix}`;
}

interface TakeoutCoordMeta {
  lat?: number;
  lon?: number;
}

function buildDayMediaGallery(
  rawItems: DayMediaItem[] | undefined,
  dayNumber: number,
  dateDisplay: string,
  editorial?: DayEditorialToml,
  takeoutMeta?: Record<string, TakeoutCoordMeta>,
  projection?: ReturnType<typeof createAlbersContiguousUS>
): DayMediaGallery | undefined {
  if (!rawItems || rawItems.length === 0) return undefined;
  const excluded = new Set(editorial?.exclude_media ?? []);
  const captions = editorial?.media_captions ?? {};
  const items: DayGalleryItem[] = [];
  let photoCount = 0;
  let videoCount = 0;

  for (const item of rawItems) {
    if (excluded.has(item.filename) || excluded.has(item.id)) continue;
    const timeDisplay = formatTimeDisplay(item.time);
    const caption = captions[item.filename] ?? captions[item.id] ?? item.caption;
    const coord = takeoutMeta?.[item.filename];
    let mapCoords: { map_x: number; map_y: number } | undefined;
    if (
      projection &&
      coord &&
      typeof coord.lat === "number" &&
      typeof coord.lon === "number" &&
      Number.isFinite(coord.lat) &&
      Number.isFinite(coord.lon)
    ) {
      const [mx, my] = projection.project(coord.lon, coord.lat);
      if (Number.isFinite(mx) && Number.isFinite(my)) {
        mapCoords = { map_x: mx, map_y: my };
      }
    }
    if (item.kind === "photo") {
      photoCount++;
      items.push({
        kind: "photo",
        id: item.id,
        filename: item.filename,
        time: item.time,
        time_display: timeDisplay,
        thumb: item.thumb,
        src_webp_800: item.src_webp_800,
        src_jpg_800: item.src_jpg_800,
        ...(item.src_webp_1600 ? { src_webp_1600: item.src_webp_1600 } : {}),
        width: item.width,
        height: item.height,
        alt: caption ?? `Field photo from ${dateDisplay} (${timeDisplay})`,
        ...(caption ? { caption } : {}),
        ...(mapCoords ?? {}),
      });
    } else {
      videoCount++;
      items.push({
        kind: "video",
        id: item.id,
        filename: item.filename,
        time: item.time,
        time_display: timeDisplay,
        thumb: item.thumb,
        poster: item.poster,
        src_mp4: item.src_mp4,
        width: item.width,
        height: item.height,
        duration_sec: item.duration_sec,
        duration_label: item.duration_label,
        ...(caption ? { caption } : {}),
        ...(mapCoords ?? {}),
      });
    }
  }

  if (items.length === 0) return undefined;
  const previews = items.slice(0, 4);
  return {
    photo_count: photoCount,
    video_count: videoCount,
    total_count: items.length,
    overflow_count: Math.max(0, items.length - previews.length),
    hero_index: 0,
    previews,
    items,
  };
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
    startIdx = findClosestPointIndex(points, clipStart[0], clipStart[1]).idx;
  }
  if (clipEnd) {
    endIdx = findClosestPointIndex(points, clipEnd[0], clipEnd[1]).idx;
  }
  if (endIdx < startIdx) {
    return points.slice(endIdx, startIdx + 1).reverse();
  }
  return points.slice(startIdx, endIdx + 1);
}

function clipTrackAtPoint(points: RoutePoint[], target: RoutePoint): RoutePoint[] {
  const { idx, distMi } = findClosestPointIndex(points, target.lat, target.lon);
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

/** Resolves TOML editorial blocks, automatically processing any `raw_file` media references. */
function resolveEditorialBlocks(
  rawBlocks: Record<string, unknown>[],
  dayId: string,
  localDir: string,
  mediaOutDir: string
): DayBlock[] {
  const photosDir = path.join(localDir, "photos");
  const supernoteDir = path.join(localDir, "supernote");
  const audioDir = path.join(localDir, "audio");

  const resolveImage = (spec: Record<string, unknown>): ImageAsset => {
    if (typeof spec.raw_file === "string") {
      const inPath = path.isAbsolute(spec.raw_file)
        ? spec.raw_file
        : path.join(photosDir, spec.raw_file);
      const base = path.basename(spec.raw_file, path.extname(spec.raw_file));
      const key = typeof spec.key === "string" ? spec.key : `photos/${dayId}-${base}`;
      const processed = processPhoto(inPath, mediaOutDir, key, false);
      return {
        ...processed,
        alt: String(spec.alt ?? ""),
        ...(typeof spec.caption === "string" ? { caption: spec.caption } : {}),
      };
    }
    return spec as unknown as ImageAsset;
  };

  const out: DayBlock[] = [];
  for (const b of rawBlocks) {
    const type = String(b.type ?? "");
    if (type === "prose" && typeof b.text === "string") {
      out.push({ type: "prose", text: b.text.trim() });
    } else if (type === "pullquote" && typeof b.text === "string") {
      out.push({
        type: "pullquote",
        text: b.text.trim(),
        ...(typeof b.attribution === "string" ? { attribution: b.attribution } : {}),
      });
    } else if (type === "field_note" && typeof b.text === "string") {
      out.push({
        type: "field_note",
        label: String(b.label ?? "Field Note"),
        text: b.text.trim(),
      });
    } else if (type === "phone_note" && typeof b.text === "string") {
      out.push({
        type: "phone_note",
        ...(typeof b.heading === "string" ? { heading: b.heading } : {}),
        ...(typeof b.timestamp === "string" ? { timestamp: b.timestamp } : {}),
        text: b.text.replace(/^\n+|\n+$/g, ""),
      });
    } else if (type === "photo" && b.image && typeof b.image === "object") {
      out.push({
        type: "photo",
        ...(b.layout === "wide" || b.layout === "inline" || b.layout === "inset"
          ? { layout: b.layout }
          : {}),
        image: resolveImage(b.image as Record<string, unknown>),
      });
    } else if (type === "photo_grid" && Array.isArray(b.images)) {
      const images = (b.images as Record<string, unknown>[]).map(resolveImage);
      out.push({
        type: "photo_grid",
        columns: b.columns === 3 ? 3 : 2,
        images,
      });
    } else if (type === "handwriting" && Array.isArray(b.pages)) {
      const pages: HandwritingAsset[] = (b.pages as Record<string, unknown>[]).map(
        (pg) => {
          const transcript = String(pg.transcript ?? "").trim();
          if (!transcript) {
            throw new Error(
              `Missing required transcript for handwriting page in ${dayId}`
            );
          }
          if (typeof pg.raw_file === "string") {
            const inPath = path.isAbsolute(pg.raw_file)
              ? pg.raw_file
              : path.join(supernoteDir, pg.raw_file);
            const base = path.basename(pg.raw_file, path.extname(pg.raw_file));
            const key =
              typeof pg.key === "string" ? pg.key : `notes/${dayId}-${base}.png`;
            const processed = processSupernotePng(inPath, mediaOutDir, key);
            return {
              ...processed,
              alt: String(pg.alt ?? `Handwritten field note (${dayId})`),
              ...(typeof pg.page_label === "string"
                ? { page_label: pg.page_label }
                : {}),
              transcript,
            };
          }
          return { ...(pg as unknown as HandwritingAsset), transcript };
        }
      );
      out.push({ type: "handwriting", pages });
    } else if (type === "audio" && b.audio && typeof b.audio === "object") {
      const a = b.audio as Record<string, unknown>;
      const transcript = String(a.transcript ?? "").trim();
      if (!transcript) {
        throw new Error(`Missing required transcript for audio clip in ${dayId}`);
      }
      if (typeof a.raw_file === "string") {
        const inPath = path.isAbsolute(a.raw_file)
          ? a.raw_file
          : path.join(audioDir, a.raw_file);
        const base = path.basename(a.raw_file, path.extname(a.raw_file));
        const key =
          typeof a.key === "string" ? a.key : `audio/${dayId}-${base}.mp3`;
        const processed = processAudio(inPath, mediaOutDir, key);
        out.push({
          type: "audio",
          audio: {
            ...processed,
            title: String(a.title ?? "Voice Memo"),
            transcript,
          },
        });
      } else {
        out.push({ type: "audio", audio: a as unknown as DayBlock & { type: "audio" }["audio"] } as DayBlock);
      }
    }
  }
  return out;
}

function isPlaceholderProse(block: DayBlock): boolean {
  if (block.type !== "prose") return false;
  return (
    block.text.includes("Replace this placeholder with your") ||
    block.text.includes("Replace this placeholder with your rest-day notes")
  );
}

function joinHandwritingTranscripts(pages: HandwritingAsset[]): string {
  let out = "";
  for (const pg of pages) {
    const t = pg.transcript.trim();
    if (!t) continue;
    if (!out) {
      out = t;
    } else if (pg.continues_paragraph) {
      out += " " + t;
    } else {
      out += "\n\n" + t;
    }
  }
  return out;
}

function appendSupernoteBlocks(
  blocks: DayBlock[],
  items: SupernoteIndexItem[]
): void {
  if (!items || items.length === 0) return;
  const pngPages: HandwritingAsset[] = [];
  for (const it of items) {
    if (it.status === "keep" && it.src && it.width && it.height) {
      pngPages.push({
        src: it.src,
        width: it.width,
        height: it.height,
        alt: it.alt,
        page_label: it.page_label,
        transcript: it.transcript,
        ...(it.continues_paragraph ? { continues_paragraph: true } : {}),
      });
    } else if (it.status === "text-only" && it.transcript.trim()) {
      for (const para of it.transcript.split(/\n{2,}/)) {
        const t = para.trim();
        if (t) blocks.push({ type: "prose", text: t });
      }
    }
  }
  if (pngPages.length > 0) {
    blocks.push({
      type: "handwriting",
      pages: pngPages,
      transcript: joinHandwritingTranscripts(pngPages),
    });
  }
}

function main() {
  const localDir =
    process.argv[2] ?? path.join(REPO_ROOT, "applications/gart/local/raw/gpx-recorded");
  const reconstructedDir = path.join(REPO_ROOT, "applications/gart/local/raw/gpx-reconstructed");
  const manifestPath = path.join(REPO_ROOT, "applications/gart/data/reconstructed-manifest.json");
  const toleranceDeg = Number(process.argv[3] ?? 0.0005);
  const svgWidth = 960;
  const svgHeight = 580;

  const daysTomlDir = path.join(REPO_ROOT, "applications/gart/data/days");
  const metaTomlPath = path.join(REPO_ROOT, "applications/gart/data/meta.toml");
  const mediaIndexPath = path.join(REPO_ROOT, "applications/gart/data/generated/media-index.json");
  const supernoteIndexPath = path.join(REPO_ROOT, "applications/gart/data/generated/supernote-index.json");
  const takeoutMetaPath = path.join(REPO_ROOT, "applications/gart/data/takeout-metadata.json");
  const mediaOutDir = path.join(REPO_ROOT, "static/gart-assets/media");

  writeStarterMetaToml(metaTomlPath);
  writeRestDayTemplate(daysTomlDir);

  const metaMap = loadTomlFiles<TourMetaToml>([metaTomlPath]);
  const metaCfg = metaMap.get(metaTomlPath) ?? {};

  const mediaIndex: MediaIndex | null = existsSync(mediaIndexPath)
    ? (JSON.parse(readFileSync(mediaIndexPath, "utf8")) as MediaIndex)
    : null;
  const supernoteIndex: SupernoteIndex | null = existsSync(supernoteIndexPath)
    ? (JSON.parse(readFileSync(supernoteIndexPath, "utf8")) as SupernoteIndex)
    : null;
  const takeoutMeta: Record<string, TakeoutCoordMeta> = existsSync(takeoutMetaPath)
    ? (JSON.parse(readFileSync(takeoutMetaPath, "utf8")) as Record<string, TakeoutCoordMeta>)
    : {};

  // Load all existing per-day editorial TOML files keyed by YYYY-MM-DD filename
  const editorialByDate = new Map<string, DayEditorialToml>();
  for (const [absPath, parsed] of loadTomlDirectory<DayEditorialToml>(daysTomlDir)) {
    const base = path.basename(absPath, ".toml");
    if (/^\d{4}-\d{2}-\d{2}$/.test(base)) {
      editorialByDate.set(base, parsed);
    }
  }

  const states = loadStatePolygons();
  const projection = createAlbersContiguousUS(svgWidth, svgHeight);

  const tracksByDate = new Map<string, TrackPiece[]>();
  const addPiece = (piece: TrackPiece) => {
    const list = tracksByDate.get(piece.date) ?? [];
    list.push(piece);
    tracksByDate.set(piece.date, list);
  };

  // 1. Load reconstructed / transit tracks from manifest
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
        source: entry.source ?? "reconstructed",
        order: entry.order,
        points,
        startMs: Date.parse(
          entry.start_time ??
            (entry.source === "transit"
              ? `${entry.date}T23:00:00Z`
              : `${entry.date}T08:00:00Z`)
        ),
        date: entry.date,
        clipAtRecordedOverlap: entry.clip_at_recorded_overlap,
        clipRecordedFile: entry.clip_recorded_file,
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

  // 3. Union of all riding dates + any zero/rest-day TOML files + rest dates with media or Supernote logs
  const allDatesSet = new Set<string>(tracksByDate.keys());
  if (mediaIndex) {
    for (const [date, items] of Object.entries(mediaIndex.by_date)) {
      if (tracksByDate.has(date) || items.length === 0) continue;
      const existingEd = editorialByDate.get(date);
      if (existingEd?.draft) continue;
      allDatesSet.add(date);
    }
  }
  if (supernoteIndex) {
    for (const [date, items] of Object.entries(supernoteIndex.by_date)) {
      if (tracksByDate.has(date) || items.length === 0) continue;
      const existingEd = editorialByDate.get(date);
      if (existingEd?.draft) continue;
      allDatesSet.add(date);
    }
  }
  for (const [date, ed] of editorialByDate.entries()) {
    if (tracksByDate.has(date)) continue;
    if (ed.draft) continue;
    const hasContent =
      Boolean(ed.title && ed.title.trim()) ||
      (Array.isArray(ed.blocks) && ed.blocks.length > 0);
    if (hasContent) {
      allDatesSet.add(date);
    }
  }

  const sortedDates = Array.from(allDatesSet).sort();

  let cumulativeMi = 0;
  let totalElevationGainFt = 0;
  let totalRecordedMi = 0;
  let totalReconstructedMi = 0;
  let totalTransitMi = 0;
  let ridingDayCount = 0;
  let restDayCount = 0;
  let totalGalleryPhotos = 0;
  let totalGalleryVideos = 0;
  let scaffoldedTomlCount = 0;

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
    const dayId = date;
    const dateShort = formatDateShort(date);
    const editorial = editorialByDate.get(date);
    const pieces = tracksByDate.get(date);

    // ---------- CASE A: Zero Day / Rest Day (no GPX track, has editorial TOML or media) ----------
    if (!pieces || pieces.length === 0) {
      restDayCount++;
      const ed: DayEditorialToml = editorial ?? {};
      let anchorLon = prevEndPt?.lon ?? -77.2485;
      let anchorLat = prevEndPt?.lat ?? 39.127;
      if (
        Array.isArray(ed.coords) &&
        ed.coords.length === 2 &&
        Number.isFinite(ed.coords[0]) &&
        Number.isFinite(ed.coords[1])
      ) {
        anchorLat = ed.coords[0];
        anchorLon = ed.coords[1];
      }

      const st = ed.state?.trim() || lookupState(anchorLon, anchorLat, states);
      if (!seenStates.has(st)) {
        seenStates.add(st);
        statesCrossed.push(st);
      }

      const [px, py] = projection.project(anchorLon, anchorLat);
      const svg_bbox: [number, number, number, number] = [px, py, 1, 1];

      const stats: DayStats = {
        distance_mi: 0,
        distance_km: 0,
        elevation_gain_ft: 0,
        elevation_gain_m: 0,
        elevation_min_ft: 0,
        elevation_max_ft: 0,
        cumulative_mi_start: cumulativeMi,
        cumulative_mi_end: cumulativeMi,
      };

      const media = buildDayMediaGallery(
        mediaIndex?.by_date[date],
        dayNum,
        formatDateDisplay(date),
        ed,
        takeoutMeta,
        projection
      );
      if (media) {
        totalGalleryPhotos += media.photo_count;
        totalGalleryVideos += media.video_count;
      }

      const title = ed.title?.trim() || `Rest Day (${st})`;
      const location = ed.location?.trim() || st;

      // Auto-scaffold zero-day TOML file non-destructively when triggered by media
      const restTomlPath = path.join(daysTomlDir, `${date}.toml`);
      if (!existsSync(restTomlPath)) {
        writeStarterRestDayToml(restTomlPath, {
          date,
          dateDisplay: formatDateDisplay(date),
          title,
          location,
          state: st,
          photoCount: media?.photo_count ?? 0,
          videoCount: media?.video_count ?? 0,
        });
        scaffoldedTomlCount++;
      }

      const summary = ed.summary?.trim() || "";
      const blocks: DayBlock[] = [];
      const snItems = supernoteIndex?.by_date[date] ?? [];
      appendSupernoteBlocks(blocks, snItems);

      const rawEdBlocks = Array.isArray(ed.blocks)
        ? resolveEditorialBlocks(ed.blocks, dayId, localDir, mediaOutDir)
        : [];
      for (const b of rawEdBlocks) {
        if (isPlaceholderProse(b)) continue;
        blocks.push(b);
      }

      features.push({
        type: "Feature",
        properties: {
          day_id: dayId,
          day_number: dayNum,
          date,
          date_short: dateShort,
          title,
          location,
          source: "rest",
          stats,
          svg_bbox,
          svg_pin: [px, py],
          elevation_profile: [],
        },
        geometry: {
          type: "Point",
          coordinates: [Number(anchorLon.toFixed(5)), Number(anchorLat.toFixed(5))],
        },
      });

      chronicleDays.push({
        id: dayId,
        day_number: dayNum,
        date,
        date_display: formatDateDisplay(date),
        date_short: dateShort,
        title,
        location,
        state: st,
        states: [st],
        source: "rest",
        ...(ed.camp ? { camp: ed.camp } : {}),
        ...(ed.weather ? { weather: ed.weather } : {}),
        summary,
        stats,
        ...(media ? { media } : {}),
        blocks,
      });
      continue;
    }

    // ---------- CASE B: Riding / Transit Day ----------
    ridingDayCount++;

    const defaultRank: Record<RouteSource, number> = {
      reconstructed: 0,
      recorded: 10,
      transit: 20,
    };
    pieces.sort((a, b) => {
      const ra = a.order ?? defaultRank[a.source];
      const rb = b.order ?? defaultRank[b.source];
      if (ra !== rb) return ra - rb;
      return a.startMs - b.startMs;
    });

    const reconstructedPieces = pieces.filter((p) => p.source === "reconstructed");
    const recordedPieces = pieces.filter((p) => p.source === "recorded");
    const transitPieces = pieces.filter((p) => p.source === "transit");

    if (reconstructedPieces.length > 0 && recordedPieces.length > 0) {
      const firstRecPt = recordedPieces[0].points[0];
      for (const rp of reconstructedPieces) {
        if (rp.clipAtRecordedOverlap) {
          rp.points = clipTrackAtPoint(rp.points, firstRecPt);
        }
      }
    }

    // Clip a recorded track whose recorder stayed on during a car/transit ride
    for (const piece of pieces) {
      if (!piece.clipRecordedFile || piece.points.length === 0) continue;
      const targetStart = piece.points[0];
      for (const rec of recordedPieces) {
        if (rec.file === piece.clipRecordedFile) {
          rec.points = clipTrackAtPoint(rec.points, targetStart);
        }
      }
    }

    const allOrderedPieces = pieces;
    const allRawPts = allOrderedPieces.flatMap((p) => p.points);

    let recDistM = 0;
    let reconDistM = 0;
    let transitDistM = 0;
    let gainM = 0;
    let minM = Infinity;
    let maxM = -Infinity;
    let movingSec = 0;

    for (const p of allOrderedPieces) {
      const d = trackDistanceMeters(p.points);
      if (p.source === "transit") {
        transitDistM += d;
        continue;
      }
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

    const editorialStates =
      Array.isArray(editorial?.states) && editorial.states.length > 0
        ? editorial.states.map((s) => String(s).trim()).filter(Boolean)
        : editorial?.state?.trim()
          ? [editorial.state.trim()]
          : [startState, endState];

    for (const st of editorialStates) {
      if (!seenStates.has(st)) {
        seenStates.add(st);
        statesCrossed.push(st);
      }
    }

    const reconMi = Number((reconDistM * METERS_TO_MILES).toFixed(1));
    const recMi = Number((recDistM * METERS_TO_MILES).toFixed(1));
    const transitMi = Number((transitDistM * METERS_TO_MILES).toFixed(1));
    const distanceMi = Number((reconMi + recMi + transitMi).toFixed(1));
    const distanceKm = Number((distanceMi / 0.621371192).toFixed(1));
    const elevationGainFt = Math.round(gainM * METERS_TO_FEET);
    const elevationGainM = Math.round(gainM);
    const elevationMinFt = Math.round((Number.isFinite(minM) ? minM : 0) * METERS_TO_FEET);
    const elevationMaxFt = Math.round((Number.isFinite(maxM) ? maxM : 0) * METERS_TO_FEET);

    const cumStart = Number(cumulativeMi.toFixed(1));
    cumulativeMi = Number((cumulativeMi + distanceMi).toFixed(1));
    const cumEnd = cumulativeMi;
    totalElevationGainFt += elevationGainFt;
    totalRecordedMi = Number((totalRecordedMi + recMi).toFixed(1));
    totalReconstructedMi = Number((totalReconstructedMi + reconMi).toFixed(1));
    totalTransitMi = Number((totalTransitMi + transitMi).toFixed(1));

    const sourceGroups: Array<{
      source: RouteSource;
      simp: RoutePoint[][];
      raw: RoutePoint[];
      offsetMi: number;
    }> = [];
    let runningOffset = cumStart;
    const sourceOrder = Array.from(new Set(allOrderedPieces.map((p) => p.source)));
    const consecutiveRuns: Array<{ source: RouteSource; pieces: TrackPiece[] }> = [];
    for (const p of allOrderedPieces) {
      const prevRun = consecutiveRuns[consecutiveRuns.length - 1];
      if (prevRun && prevRun.source === p.source) {
        prevRun.pieces.push(p);
      } else {
        consecutiveRuns.push({ source: p.source, pieces: [p] });
      }
    }
    for (const run of consecutiveRuns) {
      const simp = mergeContinuousSegments(
        run.pieces.map((p) => p.points),
        toleranceDeg
      );
      if (simp.length === 0) continue;
      const runDistM = run.pieces.reduce(
        (sum, p) => sum + trackDistanceMeters(p.points),
        0
      );
      const runMi = Number((runDistM * METERS_TO_MILES).toFixed(1));
      sourceGroups.push({
        source: run.source,
        simp,
        raw: run.pieces.flatMap((p) => p.points),
        offsetMi: runningOffset,
      });
      runningOffset = Number((runningOffset + runMi).toFixed(1));
    }

    const flatAllSimp = sourceGroups.flatMap((g) => g.simp.flat());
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

    const autoTitles = Array.from(new Set(allOrderedPieces.map((p) => p.title)));
    const autoTitle =
      transitPieces.length > 0
        ? transitPieces[0].title
        : reconstructedPieces.length > 0 && recordedPieces.length > 0
          ? reconstructedPieces[0].title
          : autoTitles.join(" + ");
    const autoLocation =
      startState === endState ? startState : `${startState} → ${endState}`;

    const daySources: RouteSource[] = sourceOrder;
    const dayPrimarySource: DaySource =
      daySources.length > 1 ? "mixed" : (daySources[0] ?? "recorded");

    // Non-destructively scaffold applications/gart/data/days/YYYY-MM-DD.toml if it doesn't exist yet
    const dayTomlPath = path.join(daysTomlDir, `${date}.toml`);
    if (!existsSync(dayTomlPath)) {
      writeStarterDayToml(dayTomlPath, {
        date,
        dateDisplay: formatDateDisplay(date),
        dayNumber: dayNum,
        title: autoTitle,
        location: autoLocation,
        sourceLabel: dayPrimarySource,
        gpxFiles: allOrderedPieces.map((p) => p.file),
        distanceMi,
      });
      scaffoldedTomlCount++;
    }

    const title = editorial?.title?.trim() || autoTitle;
    const location = editorial?.location?.trim() || autoLocation;
    const state =
      editorial?.state?.trim() ||
      editorialStates[editorialStates.length - 1] ||
      endState;

    for (const grp of sourceGroups) {
      features.push({
        type: "Feature",
        properties: {
          day_id: dayId,
          day_number: dayNum,
          date,
          date_short: dateShort,
          title,
          location,
          source: grp.source,
          stats,
          svg_bbox,
          svg_pin: midPt,
          elevation_profile: buildElevationProfile(
            grp.raw,
            grp.offsetMi,
            sourceGroups.length > 1 ? 12 : 18
          ),
        },
        geometry: toGeoJsonGeometry(grp.simp),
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

    const snItems = supernoteIndex?.by_date[date] ?? [];
    appendSupernoteBlocks(blocks, snItems);

    if (editorial && Array.isArray(editorial.blocks)) {
      const resolvedEd = resolveEditorialBlocks(
        editorial.blocks,
        dayId,
        localDir,
        mediaOutDir
      );
      for (const b of resolvedEd) {
        if (isPlaceholderProse(b)) continue;
        blocks.push(b);
      }
    }

    const breakdownParts: string[] = [];
    for (const src of sourceOrder) {
      if (src === "reconstructed" && reconMi > 0 && sourceOrder.length > 1)
        breakdownParts.push(`${reconMi} mi reconstructed`);
      if (src === "recorded" && recMi > 0 && sourceOrder.length > 1)
        breakdownParts.push(`${recMi} mi biked GPS`);
      if (src === "transit" && transitMi > 0)
        breakdownParts.push(`${transitMi} mi non-bike transit`);
    }
    const breakdownSuffix =
      breakdownParts.length > 1 ? ` (${breakdownParts.join(" + ")})` : "";

    const media = buildDayMediaGallery(
      mediaIndex?.by_date[date],
      dayNum,
      formatDateDisplay(date),
      editorial,
      takeoutMeta,
      projection
    );
    if (media) {
      totalGalleryPhotos += media.photo_count;
      totalGalleryVideos += media.video_count;
    }

    chronicleDays.push({
      id: dayId,
      day_number: dayNum,
      date,
      date_display: formatDateDisplay(date),
      date_short: dateShort,
      title,
      location,
      state,
      states: Array.from(new Set(editorialStates)),
      source: dayPrimarySource,
      sources: daySources,
      ...(editorial?.camp ? { camp: editorial.camp } : {}),
      ...(editorial?.weather ? { weather: editorial.weather } : {}),
      summary: editorial?.summary?.trim() || "",
      stats,
      ...(media ? { media } : {}),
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
  const transitMiRounded = Number(totalTransitMi.toFixed(1));

  const mergedRoute: MergedRouteGeoJSON = {
    type: "FeatureCollection",
    metadata: {
      generated_at: new Date().toISOString(),
      total_distance_mi: totalDistMi,
      total_distance_km: totalDistKm,
      total_elevation_gain_ft: totalElevationGainFt,
      recorded_distance_mi: recordedMiRounded,
      reconstructed_distance_mi: reconstructedMiRounded,
      ...(transitMiRounded > 0 ? { transit_distance_mi: transitMiRounded } : {}),
      day_count: chronicleDays.length,
      ...(restDayCount > 0 ? { rest_day_count: restDayCount } : {}),
      svg_viewbox: [0, 0, svgWidth, svgHeight],
    },
    features,
  };

  const routeOutPath = path.join(REPO_ROOT, "static/gart-assets/data/route.geojson");
  const detailOutPath = path.join(REPO_ROOT, "static/gart-assets/data/atlas-detail.json");
  const chronicleOutPath = path.join(REPO_ROOT, "applications/gart/data/generated/chronicle.json");
  const svgOutPath = path.join(REPO_ROOT, "templates/partials/gart-map.svg");

  mkdirSync(path.dirname(routeOutPath), { recursive: true });
  writeFileSync(routeOutPath, JSON.stringify(mergedRoute, null, 2) + "\n");

  const stateAnchors = statesCrossed.map((code) => {
    const startsIn = chronicleDays.find(
      (d) =>
        d.location.split(" → ")[0].trim() === code ||
        (d.state === code && !d.location.includes("→"))
    );
    const fallback = chronicleDays.find(
      (d) => d.state === code || d.location.includes(code)
    );
    const chosen = startsIn ?? fallback ?? chronicleDays[0];
    return {
      code,
      day_id: chosen.id,
      date_short: chosen.date_short,
    };
  });

  const doc: ChronicleDocument = {
    title: metaCfg.title?.trim() || "Cross-Country Bicycle Tour",
    subtitle:
      metaCfg.subtitle?.trim() ||
      "Potomac to Pacific — Field Dossier & Hypermedia Route Chronicle",
    route_name: (metaCfg.route_name ?? "").trim(),
    date_range: `${formatDateDisplay(chronicleDays[0].date)} – ${formatDateDisplay(chronicleDays[chronicleDays.length - 1].date)}`,
    media_base_url: metaCfg.media_base_url?.trim() || "./media",
    intro:
      metaCfg.intro?.trim() ||
      "A coast-to-coast bicycle tour chronicle combining retroactively traced C&O/GAP and trail miles (blue dashed), non-bike vehicle transit (green dashed), and recorded RideWithGPS tracks (solid terracotta) all the way to the Pacific in San Diego.",
    ...(supernoteIndex?.intro ? { intro_handwriting: supernoteIndex.intro } : {}),
    totals: {
      days: chronicleDays.length,
      riding_days: ridingDayCount,
      rest_days: restDayCount,
      ...(totalGalleryPhotos > 0 ? { total_photos: totalGalleryPhotos } : {}),
      ...(totalGalleryVideos > 0 ? { total_videos: totalGalleryVideos } : {}),
      distance_mi: totalDistMi,
      distance_km: totalDistKm,
      elevation_gain_ft: totalElevationGainFt,
      recorded_distance_mi: recordedMiRounded,
      reconstructed_distance_mi: reconstructedMiRounded,
      ...(transitMiRounded > 0 ? { transit_distance_mi: transitMiRounded } : {}),
      states_crossed: statesCrossed,
      state_anchors: stateAnchors,
    },
    days: chronicleDays,
  };

  mkdirSync(path.dirname(chronicleOutPath), { recursive: true });
  writeFileSync(chronicleOutPath, JSON.stringify(doc, null, 2) + "\n");

  generateSvgMap({
    usStatesGeojsonPath: path.join(__dirname, "basemaps/us-states.geojson"),
    route: mergedRoute,
    outSvgPath: svgOutPath,
    outDetailJsonPath: detailOutPath,
  });

  console.log(
    `[ingest-local-gpx] Built live route (${reconstructedFileCount} reconstructed/transit + ${recordedFileCount} recorded GPX -> ${ridingDayCount} riding days + ${restDayCount} zero/rest days):\n` +
      `  Total Distance : ${totalDistMi} mi (${reconstructedMiRounded} mi reconstructed + ${recordedMiRounded} mi recorded + ${transitMiRounded} mi transit)\n` +
      `  Total Climbing : +${totalElevationGainFt.toLocaleString()} ft\n` +
      `  States Crossed : ${statesCrossed.join(" → ")}\n` +
      `  Day TOML files : ${daysTomlDir} (${scaffoldedTomlCount} newly created, existing untouched)\n` +
      `  Remaining Gaps (>=5 mi): ${remainingGaps.length}`
  );
  for (const g of remainingGaps) {
    console.log(`    - ${g}`);
  }
}

main();
