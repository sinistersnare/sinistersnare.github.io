import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { TakeoutMediaMeta } from "./import-takeout.ts";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../..");

export interface DayPhotoItem {
  kind: "photo";
  id: string;
  filename: string;
  date: string;
  time: string;
  thumb: string;
  src_webp_800: string;
  src_jpg_800: string;
  src_webp_1600?: string;
  width: number;
  height: number;
  caption?: string;
}

export interface DayVideoItem {
  kind: "video";
  id: string;
  filename: string;
  date: string;
  time: string;
  thumb: string;
  poster: string;
  src_mp4: string;
  width: number;
  height: number;
  duration_sec: number;
  duration_label: string;
  caption?: string;
}

export type DayMediaItem = DayPhotoItem | DayVideoItem;

export interface MediaIndex {
  generated_at: string;
  source_dir: string;
  staged_dir: string;
  total_photos: number;
  total_videos: number;
  by_date: Record<string, DayMediaItem[]>;
}

const IMAGE_EXTS = new Set([".jpg", ".jpeg", ".png", ".heic", ".webp"]);
const VIDEO_EXTS = new Set([".mp4", ".mov", ".m4v"]);

function slugify(name: string): string {
  return name
    .replace(/\.[^.]+$/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function formatDuration(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
}

function isUpToDate(src: string, dst: string): boolean {
  if (!existsSync(dst)) return false;
  const st = statSync(dst);
  return st.size > 0 && st.mtimeMs >= statSync(src).mtimeMs;
}

function localDateTimeFromTakeout(
  takenTsSec: number,
  lon?: number
): { date: string; time: string } {
  // US DST ended Nov 1, 2026 (2026-11-01T07:00:00Z approx). AZ does not observe DST.
  const ms = takenTsSec * 1000;
  const isDst = ms < Date.parse("2026-11-01T08:00:00Z");
  const stdOffset =
    typeof lon !== "number"
      ? -6
      : lon > -85
        ? -5
        : lon > -102
          ? -6
          : lon > -115
            ? -7
            : -8;
  // Arizona (-114.8..-109.0) stays MST (-7) year-round
  const isAz = typeof lon === "number" && lon <= -109 && lon >= -114.8;
  const offset = isDst && !isAz ? stdOffset + 1 : stdOffset;
  const local = new Date(ms + offset * 3600_000);
  return {
    date: local.toISOString().slice(0, 10),
    time: local.toISOString().slice(11, 19),
  };
}

function extractDateTime(
  filePath: string,
  filename: string,
  takeout?: TakeoutMediaMeta
): { date: string; time: string } {
  // 1. Prefer Google Takeout photoTakenTime when available (accurate even for friend-sent photos!)
  if (takeout?.taken_ts && takeout.taken_ts > 0) {
    return localDateTimeFromTakeout(takeout.taken_ts, takeout.lon);
  }

  // 2. YYYYMMDD_HHMMSS or YYYYMMDDHHMMSS in filename
  const dtMatch =
    /(202[4-7])(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])[_-]?([01]\d|2[0-3])([0-5]\d)([0-5]\d)/.exec(
      filename
    );
  if (dtMatch) {
    return {
      date: `${dtMatch[1]}-${dtMatch[2]}-${dtMatch[3]}`,
      time: `${dtMatch[4]}:${dtMatch[5]}:${dtMatch[6]}`,
    };
  }
  const dMatch = /(202[4-7])(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/.exec(
    filename
  );
  if (dMatch) {
    return { date: `${dMatch[1]}-${dMatch[2]}-${dMatch[3]}`, time: "12:00:00" };
  }

  // 3. EXIF DateTimeOriginal fallback via ImageMagick
  try {
    const out = execFileSync(
      "magick",
      ["identify", "-format", "%[EXIF:DateTimeOriginal]", filePath],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }
    ).trim();
    const exifM = /(\d{4}):(\d{2}):(\d{2})\s+(\d{2}):(\d{2}):(\d{2})/.exec(out);
    if (exifM) {
      return {
        date: `${exifM[1]}-${exifM[2]}-${exifM[3]}`,
        time: `${exifM[4]}:${exifM[5]}:${exifM[6]}`,
      };
    }
  } catch {
    // ignore
  }

  // 4. File mtime fallback
  const mtime = statSync(filePath).mtime;
  return {
    date: mtime.toISOString().slice(0, 10),
    time: mtime.toISOString().slice(11, 19),
  };
}

async function getImageDims(
  filePath: string
): Promise<{ width: number; height: number }> {
  const { stdout } = await execFileAsync("magick", [
    "identify",
    "-auto-orient",
    "-format",
    "%w %h",
    `${filePath}[0]`,
  ]);
  const [wStr, hStr] = stdout.trim().split(/\s+/);
  return {
    width: Number.parseInt(wStr, 10) || 800,
    height: Number.parseInt(hStr, 10) || 600,
  };
}

async function processOnePhoto(
  inputPath: string,
  filename: string,
  date: string,
  time: string,
  stagedRoot: string,
  caption?: string
): Promise<DayPhotoItem> {
  const slug = slugify(filename);
  const relDir = `photos/${date}`;
  const absDir = path.join(stagedRoot, relDir);
  mkdirSync(absDir, { recursive: true });

  const relThumb = `${relDir}/${slug}-thumb.webp`;
  const relWebp800 = `${relDir}/${slug}-800.webp`;
  const relJpg800 = `${relDir}/${slug}-800.jpg`;
  const relWebp1600 = `${relDir}/${slug}-1600.webp`;

  const absThumb = path.join(stagedRoot, relThumb);
  const absWebp800 = path.join(stagedRoot, relWebp800);
  const absJpg800 = path.join(stagedRoot, relJpg800);
  const absWebp1600 = path.join(stagedRoot, relWebp1600);

  const orig = await getImageDims(inputPath);
  const needs1600 = Math.max(orig.width, orig.height) > 950;

  // Generate all variants in a single ImageMagick invocation (reads/decodes source only once!)
  const allFresh =
    isUpToDate(inputPath, absThumb) &&
    isUpToDate(inputPath, absWebp800) &&
    isUpToDate(inputPath, absJpg800) &&
    (!needs1600 || isUpToDate(inputPath, absWebp1600));

  if (!allFresh) {
    const args: string[] = [
      `${inputPath}[0]`,
      "-auto-orient",
      "-strip",
      // 160x160 square contact-sheet micro-thumb (~3-4 KB)
      "(",
      "+clone",
      "-thumbnail",
      "160x160^",
      "-gravity",
      "center",
      "-extent",
      "160x160",
      "-quality",
      "74",
      "-write",
      absThumb,
      "+delete",
      ")",
    ];

    if (needs1600) {
      args.push(
        "(",
        "+clone",
        "-resize",
        "1600x1600>",
        "-quality",
        "80",
        "-write",
        absWebp1600,
        "+delete",
        ")"
      );
    }

    args.push(
      "(",
      "+clone",
      "-resize",
      "800x800>",
      "-quality",
      "78",
      "-write",
      absWebp800,
      "+delete",
      ")",
      "-resize",
      "800x800>",
      "-interlace",
      "Plane",
      "-quality",
      "80",
      absJpg800
    );

    await execFileAsync("magick", args);
  }

  const finalDims = await getImageDims(absJpg800);

  return {
    kind: "photo",
    id: `${date}-${slug}`,
    filename,
    date,
    time,
    thumb: relThumb,
    src_webp_800: relWebp800,
    src_jpg_800: relJpg800,
    ...(needs1600 ? { src_webp_1600: relWebp1600 } : {}),
    width: finalDims.width,
    height: finalDims.height,
    ...(caption ? { caption } : {}),
  };
}

async function probeVideo(
  filePath: string
): Promise<{ width: number; height: number; duration: number }> {
  const { stdout } = await execFileAsync("ffprobe", [
    "-v",
    "error",
    "-select_streams",
    "v:0",
    "-show_entries",
    "stream=width,height:stream_tags=rotate:format=duration",
    "-of",
    "json",
    filePath,
  ]);
  const info = JSON.parse(stdout);
  const stream = info.streams?.[0] ?? {};
  const rotate = Number(stream.tags?.rotate ?? 0);
  let width = Number(stream.width) || 1280;
  let height = Number(stream.height) || 720;
  if (Math.abs(rotate) === 90 || Math.abs(rotate) === 270) {
    [width, height] = [height, width];
  }
  const duration = Number.parseFloat(info.format?.duration ?? "0") || 0;
  return { width, height, duration };
}

async function processOneVideo(
  inputPath: string,
  filename: string,
  date: string,
  time: string,
  stagedRoot: string,
  caption?: string
): Promise<DayVideoItem> {
  const slug = slugify(filename);
  const relDir = `videos/${date}`;
  const absDir = path.join(stagedRoot, relDir);
  mkdirSync(absDir, { recursive: true });

  const relMp4 = `${relDir}/${slug}.mp4`;
  const relPoster = `${relDir}/${slug}-poster.webp`;
  const relThumb = `${relDir}/${slug}-thumb.webp`;

  const absMp4 = path.join(stagedRoot, relMp4);
  const absPoster = path.join(stagedRoot, relPoster);
  const absThumb = path.join(stagedRoot, relThumb);

  if (!isUpToDate(inputPath, absMp4)) {
    await execFileAsync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-i",
      inputPath,
      "-vf",
      "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
      "-c:v",
      "libx264",
      "-preset",
      "fast",
      "-crf",
      "26",
      "-pix_fmt",
      "yuv420p",
      "-movflags",
      "+faststart",
      "-c:a",
      "aac",
      "-b:a",
      "96k",
      "-ac",
      "2",
      "-map_metadata",
      "-1",
      absMp4,
    ]);
  }

  if (!isUpToDate(inputPath, absPoster) || !isUpToDate(inputPath, absThumb)) {
    const tmpFrame = `${absPoster}.jpg`;
    await execFileAsync("ffmpeg", [
      "-y",
      "-loglevel",
      "error",
      "-ss",
      "0.5",
      "-i",
      absMp4,
      "-frames:v",
      "1",
      "-q:v",
      "3",
      tmpFrame,
    ]).catch(async () => {
      // Fallback to frame 0 for ultra-short clips
      await execFileAsync("ffmpeg", [
        "-y",
        "-loglevel",
        "error",
        "-i",
        absMp4,
        "-frames:v",
        "1",
        "-q:v",
        "3",
        tmpFrame,
      ]);
    });

    await execFileAsync("magick", [
      tmpFrame,
      "-strip",
      "(",
      "+clone",
      "-thumbnail",
      "160x160^",
      "-gravity",
      "center",
      "-extent",
      "160x160",
      "-quality",
      "74",
      "-write",
      absThumb,
      "+delete",
      ")",
      "-resize",
      "800x800>",
      "-quality",
      "78",
      absPoster,
    ]);
    // Clean up temporary frame
    await execFileAsync("rm", ["-f", tmpFrame]);
  }

  const probed = await probeVideo(absMp4);

  return {
    kind: "video",
    id: `${date}-${slug}`,
    filename,
    date,
    time,
    thumb: relThumb,
    poster: relPoster,
    src_mp4: relMp4,
    width: probed.width,
    height: probed.height,
    duration_sec: Number(probed.duration.toFixed(1)),
    duration_label: formatDuration(probed.duration),
    ...(caption ? { caption } : {}),
  };
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIdx = 0;
  const runWorker = async () => {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) break;
      results[idx] = await worker(items[idx], idx);
    }
  };
  const workers = Array.from(
    { length: Math.min(concurrency, items.length) },
    () => runWorker()
  );
  await Promise.all(workers);
  return results;
}

async function main() {
  const defaultSrc = existsSync(path.join(__dirname, "photos_from_gart"))
    ? path.join(__dirname, "photos_from_gart")
    : path.join(__dirname, "staged-media");
  const srcDir = process.argv[2] ?? defaultSrc;
  const stagedRoot = process.argv[3] ?? path.join(__dirname, "r2-media");
  const outIndexPath = path.join(REPO_ROOT, "data/tour/media-index.json");
  const takeoutMetaPath = path.join(REPO_ROOT, "data/tour/takeout-metadata.json");
  const takeoutMeta: Record<string, TakeoutMediaMeta> = existsSync(takeoutMetaPath)
    ? (JSON.parse(readFileSync(takeoutMetaPath, "utf8")) as Record<string, TakeoutMediaMeta>)
    : {};

  if (!existsSync(srcDir)) {
    throw new Error(`Media source directory not found: ${srcDir}`);
  }
  mkdirSync(stagedRoot, { recursive: true });

  const entries = readdirSync(srcDir)
    .filter((f) => !f.startsWith("."))
    .sort();

  interface PendingJob {
    kind: "photo" | "video";
    fullPath: string;
    filename: string;
    date: string;
    time: string;
    caption?: string;
  }

  const photoJobs: PendingJob[] = [];
  const videoJobs: PendingJob[] = [];

  for (const filename of entries) {
    const fullPath = path.join(srcDir, filename);
    if (!statSync(fullPath).isFile()) continue;
    const ext = path.extname(filename).toLowerCase();
    if (!IMAGE_EXTS.has(ext) && !VIDEO_EXTS.has(ext)) continue;
    const tmeta = takeoutMeta[filename];
    const { date, time } = extractDateTime(fullPath, filename, tmeta);
    const job: PendingJob = {
      kind: VIDEO_EXTS.has(ext) ? "video" : "photo",
      fullPath,
      filename,
      date,
      time,
      caption: tmeta?.caption,
    };
    if (job.kind === "video") videoJobs.push(job);
    else photoJobs.push(job);
  }

  const cpuCount = Math.max(2, os.cpus().length);
  const photoConcurrency = Math.min(6, cpuCount);
  const videoConcurrency = Math.min(3, Math.max(2, Math.floor(cpuCount / 2)));

  console.log(
    `[gart-media] Processing ${photoJobs.length} photos (x${photoConcurrency}) and ${videoJobs.length} videos (x${videoConcurrency}) -> ${path.relative(REPO_ROOT, stagedRoot)}`
  );

  let photosDone = 0;
  const photoResults = await runPool(
    photoJobs,
    photoConcurrency,
    async (job) => {
      const res = await processOnePhoto(
        job.fullPath,
        job.filename,
        job.date,
        job.time,
        stagedRoot,
        job.caption
      );
      photosDone++;
      if (photosDone % 100 === 0 || photosDone === photoJobs.length) {
        console.log(`[gart-media] Photos: ${photosDone}/${photoJobs.length}`);
      }
      return res;
    }
  );

  let videosDone = 0;
  const videoResults = await runPool(
    videoJobs,
    videoConcurrency,
    async (job) => {
      const res = await processOneVideo(
        job.fullPath,
        job.filename,
        job.date,
        job.time,
        stagedRoot,
        job.caption
      );
      videosDone++;
      if (videosDone % 10 === 0 || videosDone === videoJobs.length) {
        console.log(`[gart-media] Videos: ${videosDone}/${videoJobs.length}`);
      }
      return res;
    }
  );

  const byDate: Record<string, DayMediaItem[]> = {};
  for (const item of [...photoResults, ...videoResults]) {
    if (!byDate[item.date]) byDate[item.date] = [];
    byDate[item.date].push(item);
  }

  for (const date of Object.keys(byDate)) {
    byDate[date].sort((a, b) =>
      `${a.time}-${a.filename}`.localeCompare(`${b.time}-${b.filename}`)
    );
  }

  const sortedByDate: Record<string, DayMediaItem[]> = {};
  for (const date of Object.keys(byDate).sort()) {
    sortedByDate[date] = byDate[date];
  }

  const index: MediaIndex = {
    generated_at: new Date().toISOString(),
    source_dir: path.relative(REPO_ROOT, srcDir),
    staged_dir: path.relative(REPO_ROOT, stagedRoot),
    total_photos: photoResults.length,
    total_videos: videoResults.length,
    by_date: sortedByDate,
  };

  mkdirSync(path.dirname(outIndexPath), { recursive: true });
  writeFileSync(outIndexPath, JSON.stringify(index, null, 2) + "\n");

  console.log(
    `[gart-media] Complete! Indexed ${index.total_photos} photos + ${index.total_videos} videos across ${Object.keys(sortedByDate).length} dates -> ${path.relative(REPO_ROOT, outIndexPath)}`
  );
}

main().catch((err) => {
  console.error("[gart-media] FAILED:", err);
  process.exit(1);
});
