import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";

export interface ProcessedAudioResult {
  src: string;
  duration_sec: number;
  duration_label: string;
}

function formatDuration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const mins = Math.floor(s / 60);
  const rem = s % 60;
  return `${mins}:${String(rem).padStart(2, "0")}`;
}

/**
 * Transcodes voice memos (.wav, .m4a, .ogg, .mp3) to lightweight mono 64kbps MP3
 * using `ffmpeg` and extracts exact duration with `ffprobe`.
 */
export function processAudio(
  inputPath: string,
  outMediaRoot: string,
  relativeKey: string,
  force = false
): ProcessedAudioResult {
  const cleanRel = relativeKey.endsWith(".mp3")
    ? relativeKey
    : `${relativeKey.replace(/\.[^.]+$/, "")}.mp3`;
  const absOut = path.join(outMediaRoot, cleanRel);
  mkdirSync(path.dirname(absOut), { recursive: true });

  const upToDate =
    !force &&
    existsSync(absOut) &&
    statSync(absOut).mtimeMs >= statSync(inputPath).mtimeMs;

  if (!upToDate) {
    execFileSync(
      "ffmpeg",
      [
        "-y",
        "-loglevel",
        "error",
        "-i",
        inputPath,
        "-ac",
        "1",
        "-ar",
        "44100",
        "-b:a",
        "64k",
        "-map_metadata",
        "-1",
        absOut,
      ],
      { stdio: "inherit" }
    );
  }

  const probeOut = execFileSync(
    "ffprobe",
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      absOut,
    ],
    { encoding: "utf8" }
  ).trim();
  const durationSec = Number.parseFloat(probeOut) || 0;

  return {
    src: cleanRel,
    duration_sec: Number(durationSec.toFixed(1)),
    duration_label: formatDuration(durationSec),
  };
}
