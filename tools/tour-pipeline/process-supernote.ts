import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";

export interface ProcessedSupernoteResult {
  src: string;
  width: number;
  height: number;
}

/**
 * Converts a Supernote e-ink PNG export (dark ink on white background) into a crisp
 * transparent monochrome PNG so the handwritten ink sits directly on the page surface.
 *
 * Technique:
 *  1. Resize cleanly to max 1200px wide & flatten onto white (in case source has partial bg).
 *  2. Convert to grayscale and snap off-white paper (>90%) to white and dark ink (<12%) to black.
 *  3. Invert luminance to create an anti-aliased alpha mask (white paper -> 0% alpha, black ink -> 100% alpha).
 *  4. Fill RGB channels with archival graphite/ink color (#1b2229) and apply the alpha mask.
 */
export function processSupernotePng(
  inputPath: string,
  outMediaRoot: string,
  relativeKey: string,
  options?: { inkHex?: string; maxWidth?: number; force?: boolean }
): ProcessedSupernoteResult {
  const inkHex = options?.inkHex ?? "#1b2229";
  const maxWidth = options?.maxWidth ?? 1200;
  const force = options?.force ?? false;

  const cleanRel = relativeKey.endsWith(".png")
    ? relativeKey
    : `${relativeKey.replace(/\.[^.]+$/, "")}.png`;
  const absOut = path.join(outMediaRoot, cleanRel);
  mkdirSync(path.dirname(absOut), { recursive: true });

  const upToDate =
    !force &&
    existsSync(absOut) &&
    statSync(absOut).mtimeMs >= statSync(inputPath).mtimeMs;

  if (!upToDate) {
    execFileSync("magick", [
      inputPath,
      "-background",
      "white",
      "-alpha",
      "remove",
      "-alpha",
      "off",
      "-resize",
      `${maxWidth}x>`,
      "-colorspace",
      "Gray",
      "-level",
      "12%,90%",
      "-negate",
      "(",
      "+clone",
      "-fill",
      inkHex,
      "-colorize",
      "100",
      ")",
      "+swap",
      "-alpha",
      "off",
      "-compose",
      "CopyOpacity",
      "-composite",
      "-strip",
      "-define",
      "png:compression-level=9",
      absOut,
    ]);
  }

  const out = execFileSync(
    "magick",
    ["identify", "-format", "%w %h", absOut],
    { encoding: "utf8" }
  ).trim();
  const [wStr, hStr] = out.split(/\s+/);

  return {
    src: cleanRel,
    width: Number.parseInt(wStr, 10),
    height: Number.parseInt(hStr, 10),
  };
}
