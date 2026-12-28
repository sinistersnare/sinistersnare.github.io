import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

/**
 * Parses one or more TOML files in a single fast call using Python 3's built-in `tomllib`
 * (100% TOML 1.0 compliant, zero npm dependencies).
 */
export function loadTomlFiles<T = Record<string, unknown>>(
  filePaths: string[]
): Map<string, T> {
  const existing = filePaths.filter((p) => existsSync(p));
  const result = new Map<string, T>();
  if (existing.length === 0) return result;

  const pyScript = `
import json, sys, tomllib
out = {}
for p in sys.argv[1:]:
    with open(p, "rb") as f:
        out[p] = tomllib.load(f)
print(json.dumps(out, default=str))
`;

  const stdout = execFileSync("python3", ["-c", pyScript, ...existing], {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout) as Record<string, T>;
  for (const [k, v] of Object.entries(parsed)) {
    result.set(k, v);
  }
  return result;
}

export function loadTomlDirectory<T = Record<string, unknown>>(
  dirPath: string
): Map<string, T> {
  if (!existsSync(dirPath)) return new Map();
  const files = readdirSync(dirPath)
    .filter((f) => f.endsWith(".toml") && !f.startsWith("_"))
    .sort()
    .map((f) => path.join(dirPath, f));
  return loadTomlFiles<T>(files);
}

function escapeTomlBasic(s: string): string {
  return s
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\n", "\\n");
}

function formatTomlMultiline(s: string): string {
  const safe = s.replaceAll('"""', '\\"\\"\\"');
  return `"""\n${safe}\n"""`;
}

export interface DayTomlScaffold {
  date: string;
  dateDisplay: string;
  dayNumber: number;
  title: string;
  location: string;
  sourceLabel: string;
  gpxFiles: string[];
  distanceMi: number;
}

/**
 * Writes a clean, human-friendly starter TOML file for a riding day.
 * Only called when the file does not yet exist (never overwrites user edits!).
 */
export function writeStarterDayToml(
  outPath: string,
  info: DayTomlScaffold
): void {
  if (existsSync(outPath)) return;
  mkdirSync(path.dirname(outPath), { recursive: true });

  const fileList = info.gpxFiles.join(", ");
  const content = `# ${info.dateDisplay} — ${info.sourceLabel} (${info.distanceMi} mi)
# Track source: ${fileList}
# Edit any field below; re-running the GPX pipeline will NEVER overwrite this file.

title = "${escapeTomlBasic(info.title)}"
location = "${escapeTomlBasic(info.location)}"
# camp = ""
# weather = ""
# summary = "" # Leave commented to auto-generate from route distance & elevation

[[blocks]]
type = "prose"
text = ${formatTomlMultiline(
    `Track log (${fileList}). Replace this placeholder with your daily notes, Supernote handwriting pages, phone logs, or photos.`
  )}
`;
  writeFileSync(outPath, content, "utf8");
}

/** Writes a starter TOML file for a rest/zero day that has photos/videos (never overwrites!). */
export function writeStarterRestDayToml(
  outPath: string,
  info: {
    date: string;
    dateDisplay: string;
    title: string;
    location: string;
    state: string;
    photoCount: number;
    videoCount: number;
  }
): void {
  if (existsSync(outPath)) return;
  mkdirSync(path.dirname(outPath), { recursive: true });

  const mediaNote = [
    info.photoCount > 0 ? `${info.photoCount} photo${info.photoCount === 1 ? "" : "s"}` : "",
    info.videoCount > 0 ? `${info.videoCount} video${info.videoCount === 1 ? "" : "s"}` : "",
  ]
    .filter(Boolean)
    .join(", ");

  const content = `# ${info.dateDisplay} — Zero / Rest Day (${mediaNote})
# Auto-created because media was captured on this date.
# Edit freely; re-running the pipeline will NEVER overwrite this file.
# Set \`draft = true\` to hide this rest day from the chronicle.

rest_day = true
title = "${escapeTomlBasic(info.title)}"
location = "${escapeTomlBasic(info.location)}"
state = "${escapeTomlBasic(info.state)}"
# camp = ""
# weather = ""
# summary = ""
# exclude_media = []

[[blocks]]
type = "prose"
text = ${formatTomlMultiline(
    `Zero day in ${info.location}. Replace this placeholder with your rest-day notes.`
  )}
`;
  writeFileSync(outPath, content, "utf8");
}

/** Writes a ready-to-copy rest-day / zero-day template (`_TEMPLATE-rest-day.toml`). */
export function writeRestDayTemplate(dirPath: string): void {
  mkdirSync(dirPath, { recursive: true });
  const tplPath = path.join(dirPath, "_TEMPLATE-rest-day.toml");
  const content = `# Copy this file to YYYY-MM-DD.toml (e.g. 2026-09-16.toml for Pittsburgh rest day)
# to add a zero-mile rest day to the chronicle and map!
#
# By default, a rest day automatically pins to the end point of the previous riding day.
# Optionally set \`coords = [lat, lon]\` to pin a specific neighborhood or landmark.
# Set \`draft = true\` if you want to keep notes in progress without publishing them yet.

rest_day = true
title = "Rest Day in Pittsburgh"
location = "Pittsburgh, PA"
# state = "PA"                 # Optional (auto-detected from coords if omitted)
# coords = [40.4406, -79.9959] # Optional [lat, lon] override
# camp = "Hostel / Friend's place"
# weather = "72°F · Sunny"
# summary = "Zero miles on the bike—laundry, bike shop tune-up, and exploring the city."

[[blocks]]
type = "prose"
text = """
Write about your rest day here.
"""

# Example ASCII phone note:
# [[blocks]]
# type = "phone_note"
# heading = "PHONE LOG // 19:30"
# timestamp = "2026-09-16 19:30 EDT"
# text = """
# > 10:00  Coffee + new rear brake pads
# > 14:00  Walked across the Clemente Bridge
# """

# Example Supernote handwritten note (drop raw PNG into applications/gart/local/raw/supernote-png/):
# [[blocks]]
# type = "handwriting"
#   [[blocks.pages]]
#   raw_file = "2026-09-16-p1.png"
#   alt = "Handwritten Supernote journal page from Pittsburgh rest day"
#   page_label = "Supernote · Page 1"
#   transcript = """
#   Full searchable transcript of the handwritten page.
#   """

# Example photo (drop raw photo into applications/gart/local/raw/media/):
# [[blocks]]
# type = "photo"
# layout = "wide"
#   [blocks.image]
#   raw_file = "IMG_1234.jpg"
#   alt = "View of downtown Pittsburgh bridges"
#   caption = "Rest day view across the Allegheny."
`;
  writeFileSync(tplPath, content, "utf8");
}

/** Writes the top-level editable GART metadata file (`applications/gart/data/meta.toml`) if missing. */
export function writeStarterMetaToml(metaPath: string): void {
  if (existsSync(metaPath)) return;
  mkdirSync(path.dirname(metaPath), { recursive: true });
  const content = `# Top-level masthead copy for the tour chronicle.
# Edit freely; re-running the GPX pipeline will NEVER overwrite this file.

title = "Cross-Country Bicycle Tour"
subtitle = "Potomac to Pacific — Field Dossier & Hypermedia Route Chronicle"
route_name = "North Potomac, MD → San Diego, CA"
media_base_url = "./media"

intro = """
A coast-to-coast bicycle tour chronicle combining retroactively traced C&O/GAP and trail miles (blue dashed), non-bike vehicle transit (green dashed), and recorded RideWithGPS tracks (solid terracotta) all the way to the Pacific in San Diego.
"""
`;
  writeFileSync(metaPath, content, "utf8");
}
