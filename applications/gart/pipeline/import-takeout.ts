import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

const MEDIA_EXTS = new Set([
  ".jpg",
  ".jpeg",
  ".png",
  ".heic",
  ".webp",
  ".mp4",
  ".mov",
  ".m4v",
]);

export interface TakeoutMediaMeta {
  caption?: string;
  taken_ts?: number;
  lat?: number;
  lon?: number;
}

interface RawTakeoutJson {
  title?: string;
  description?: string;
  photoTakenTime?: { timestamp?: string };
  geoData?: { latitude?: number; longitude?: number };
  geoDataExif?: { latitude?: number; longitude?: number };
}

function walkFiles(dir: string, out: string[] = []): string[] {
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".")) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFiles(full, out);
    else out.push(full);
  }
  return out;
}

function main() {
  const stagedRoot =
    process.argv[2] ?? path.join(REPO_ROOT, "applications/gart/local/raw/media");
  const outMetaPath = path.join(REPO_ROOT, "applications/gart/data/takeout-metadata.json");

  if (!existsSync(stagedRoot)) {
    throw new Error(`Directory not found: ${stagedRoot}`);
  }

  const allFiles = walkFiles(stagedRoot);
  const mediaFiles: string[] = [];
  const jsonFiles: string[] = [];
  const junkFiles: string[] = [];

  for (const f of allFiles) {
    const ext = path.extname(f).toLowerCase();
    if (MEDIA_EXTS.has(ext)) mediaFiles.push(f);
    else if (ext === ".json") jsonFiles.push(f);
    else junkFiles.push(f);
  }

  // Index media files by exact basename and lowercase basename
  const mediaByName = new Map<string, string>();
  const mediaByLower = new Map<string, string>();
  for (const mf of mediaFiles) {
    const base = path.basename(mf);
    mediaByName.set(base, mf);
    mediaByLower.set(base.toLowerCase(), mf);
  }

  // Extract metadata from all Takeout JSON sidecars
  const metaByFilename: Record<string, TakeoutMediaMeta> = {};
  let matchedJson = 0;
  let captionsFound = 0;
  let gpsFound = 0;
  let unmatchedCaptions = 0;

  for (const jf of jsonFiles) {
    const base = path.basename(jf);
    if (base === "metadata.json") continue;
    let parsed: RawTakeoutJson;
    try {
      parsed = JSON.parse(readFileSync(jf, "utf8")) as RawTakeoutJson;
    } catch {
      continue;
    }

    // Match to actual media filename via title, or stripping .supplemental-metadata.json / .json
    const candidates: string[] = [];
    if (parsed.title) candidates.push(parsed.title);
    candidates.push(base.replace(/\.supplemental-metadata\.json$/i, ""));
    candidates.push(base.replace(/\.json$/i, ""));

    let matchedName: string | undefined;
    for (const c of candidates) {
      if (mediaByName.has(c)) {
        matchedName = c;
        break;
      }
      const low = mediaByLower.get(c.toLowerCase());
      if (low) {
        matchedName = path.basename(low);
        break;
      }
    }

    // Fallback for Takeout 46-char truncated JSON filenames: prefix match
    if (!matchedName) {
      const prefix = base
        .replace(/\.supplemental-metadata\.json$/i, "")
        .replace(/\.supplem.*$/i, "")
        .replace(/\.json$/i, "");
      if (prefix.length >= 16) {
        for (const name of mediaByName.keys()) {
          if (name.startsWith(prefix)) {
            matchedName = name;
            break;
          }
        }
      }
    }

    const caption =
      typeof parsed.description === "string" ? parsed.description.trim() : "";

    if (!matchedName) {
      if (caption) unmatchedCaptions++;
      continue;
    }

    matchedJson++;
    const ts = Number.parseInt(parsed.photoTakenTime?.timestamp ?? "", 10);
    const geo =
      parsed.geoData && (parsed.geoData.latitude || parsed.geoData.longitude)
        ? parsed.geoData
        : parsed.geoDataExif &&
            (parsed.geoDataExif.latitude || parsed.geoDataExif.longitude)
          ? parsed.geoDataExif
          : undefined;

    const entry: TakeoutMediaMeta = {};
    if (caption) {
      entry.caption = caption;
      captionsFound++;
    }
    if (Number.isFinite(ts) && ts > 0) {
      entry.taken_ts = ts;
    }
    if (geo && Number.isFinite(geo.latitude) && Number.isFinite(geo.longitude)) {
      entry.lat = Number(geo.latitude!.toFixed(6));
      entry.lon = Number(geo.longitude!.toFixed(6));
      gpsFound++;
    }
    metaByFilename[matchedName] = entry;
  }

  // Sort keys cleanly and save committed metadata JSON
  const sortedMeta: Record<string, TakeoutMediaMeta> = {};
  for (const k of Object.keys(metaByFilename).sort()) {
    sortedMeta[k] = metaByFilename[k];
  }
  mkdirSync(path.dirname(outMetaPath), { recursive: true });
  writeFileSync(outMetaPath, JSON.stringify(sortedMeta, null, 2) + "\n");

  // Flatten all media files directly into staged-media/
  let moved = 0;
  for (const mf of mediaFiles) {
    const dest = path.join(stagedRoot, path.basename(mf));
    if (path.resolve(mf) === path.resolve(dest)) continue;
    renameSync(mf, dest);
    moved++;
  }

  // Delete JSON sidecars, redundant .MP motion-photo snippets, and nested Takeout* folders
  for (const f of [...jsonFiles, ...junkFiles]) {
    if (existsSync(f)) rmSync(f, { force: true });
  }
  for (const ent of readdirSync(stagedRoot, { withFileTypes: true })) {
    if (ent.isDirectory()) {
      rmSync(path.join(stagedRoot, ent.name), { recursive: true, force: true });
    }
  }

  const finalCount = readdirSync(stagedRoot).filter(
    (f) => !f.startsWith(".") && statSync(path.join(stagedRoot, f)).isFile()
  ).length;

  console.log(
    `[import-takeout] Done!\n` +
      `  Flattened media files : ${finalCount} (${moved} moved to staged-media/ root)\n` +
      `  Removed sidecars/junk : ${jsonFiles.length} JSON + ${junkFiles.length} non-media (.MP etc.) + Takeout folders\n` +
      `  Matched JSON metadata : ${matchedJson}\n` +
      `  Captions extracted    : ${captionsFound} (unmatched captions: ${unmatchedCaptions})\n` +
      `  GPS coords extracted  : ${gpsFound}\n` +
      `  Saved metadata        : ${path.relative(REPO_ROOT, outMetaPath)}`
  );
}

main();
