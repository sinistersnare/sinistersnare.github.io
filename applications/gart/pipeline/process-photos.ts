import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";

export interface ProcessedPhotoResult {
  src_webp_800: string;
  src_jpg_800: string;
  src_webp_1600?: string;
  src_jpg_1600?: string;
  width: number;
  height: number;
  orientation: "landscape" | "portrait" | "square" | "wide";
}

function getDimensions(filePath: string): { width: number; height: number } {
  const out = execFileSync(
    "magick",
    ["identify", "-auto-orient", "-format", "%w %h", filePath],
    { encoding: "utf8" }
  ).trim();
  const [wStr, hStr] = out.split(/\s+/);
  return {
    width: Number.parseInt(wStr, 10),
    height: Number.parseInt(hStr, 10),
  };
}

function isUpToDate(src: string, dst: string): boolean {
  if (!existsSync(dst)) return false;
  return statSync(dst).mtimeMs >= statSync(src).mtimeMs;
}

/**
 * Generates responsive WebP + progressive JPEG variants (800w and optional 1600w)
 * using ImageMagick (`magick`), strips EXIF metadata, and reports exact aspect dimensions.
 */
export function processPhoto(
  inputPath: string,
  outMediaRoot: string,
  relativeKey: string,
  force = false
): ProcessedPhotoResult {
  const cleanKey = relativeKey.replace(/\.[^.]+$/, "");
  const outDir = path.join(outMediaRoot, path.dirname(cleanKey));
  mkdirSync(outDir, { recursive: true });

  const { width: origW } = getDimensions(inputPath);

  const relWebp800 = `${cleanKey}-800.webp`;
  const relJpg800 = `${cleanKey}-800.jpg`;
  const absWebp800 = path.join(outMediaRoot, relWebp800);
  const absJpg800 = path.join(outMediaRoot, relJpg800);

  if (force || !isUpToDate(inputPath, absWebp800)) {
    execFileSync("magick", [
      inputPath,
      "-auto-orient",
      "-strip",
      "-resize",
      "800x800>",
      "-quality",
      "80",
      "-define",
      "webp:method=6",
      absWebp800,
    ]);
  }

  if (force || !isUpToDate(inputPath, absJpg800)) {
    execFileSync("magick", [
      inputPath,
      "-auto-orient",
      "-strip",
      "-resize",
      "800x800>",
      "-interlace",
      "Plane",
      "-quality",
      "82",
      absJpg800,
    ]);
  }

  let relWebp1600: string | undefined;
  let relJpg1600: string | undefined;
  if (origW > 950) {
    relWebp1600 = `${cleanKey}-1600.webp`;
    relJpg1600 = `${cleanKey}-1600.jpg`;
    const absWebp1600 = path.join(outMediaRoot, relWebp1600);
    const absJpg1600 = path.join(outMediaRoot, relJpg1600);

    if (force || !isUpToDate(inputPath, absWebp1600)) {
      execFileSync("magick", [
        inputPath,
        "-auto-orient",
        "-strip",
        "-resize",
        "1600x1600>",
        "-quality",
        "82",
        "-define",
        "webp:method=6",
        absWebp1600,
      ]);
    }
    if (force || !isUpToDate(inputPath, absJpg1600)) {
      execFileSync("magick", [
        inputPath,
        "-auto-orient",
        "-strip",
        "-resize",
        "1600x1600>",
        "-interlace",
        "Plane",
        "-quality",
        "82",
        absJpg1600,
      ]);
    }
  }

  const finalDims = getDimensions(absJpg800);
  const ratio = finalDims.width / Math.max(1, finalDims.height);
  const orientation: ProcessedPhotoResult["orientation"] =
    ratio >= 1.65
      ? "wide"
      : ratio >= 1.12
        ? "landscape"
        : ratio <= 0.88
          ? "portrait"
          : "square";

  return {
    src_webp_800: relWebp800,
    src_jpg_800: relJpg800,
    ...(relWebp1600 ? { src_webp_1600: relWebp1600 } : {}),
    ...(relJpg1600 ? { src_jpg_1600: relJpg1600 } : {}),
    width: finalDims.width,
    height: finalDims.height,
    orientation,
  };
}
