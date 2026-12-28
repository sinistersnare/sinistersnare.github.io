import { execFile } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

export interface SupernoteIndexItem {
  page: number;
  file: string;
  date: string;
  status: "keep" | "text-only";
  page_label: string;
  src?: string;
  width?: number;
  height?: number;
  alt: string;
  transcript: string;
  continues_paragraph?: boolean;
}

export interface SupernoteIntroAsset {
  src: string;
  width: number;
  height: number;
  alt: string;
}

export interface SupernoteIndex {
  generated_at: string;
  total_kept_pngs: number;
  total_text_only: number;
  total_dropped: number;
  intro?: SupernoteIntroAsset;
  by_date: Record<string, SupernoteIndexItem[]>;
}

interface ParsedMdPage {
  page: number;
  file: string;
  date: string | null;
  kind: string;
  status: "keep" | "text-only" | "drop";
  transcript: string;
  continues_paragraph: boolean;
}

/** Parses `applications/gart/data/supernote-transcripts.md` into structured page entries. */
function parseTranscriptsMarkdown(md: string): ParsedMdPage[] {
  const sections = md.split(/(?=^## Page \d+\s+—\s+)/m).slice(1);
  const pages: ParsedMdPage[] = [];

  for (const sec of sections) {
    const headerM = /^## Page (\d+)\s+—\s+([^\r\n]+)/.exec(sec);
    if (!headerM) continue;
    const page = Number.parseInt(headerM[1], 10);
    const file = headerM[2].trim();

    const dateM = /^- \*\*Date:\*\*\s*(\d{4}-\d{2}-\d{2}|UNASSIGNED)/m.exec(sec);
    const date = dateM && dateM[1] !== "UNASSIGNED" ? dateM[1] : null;

    const kindM = /^- \*\*Kind:\*\*\s*([^\r\n]+)/m.exec(sec);
    const kind = kindM ? kindM[1].trim() : "daily_log";

    const statusM = /^- \*\*Status:\*\*\s*(keep|text-only|drop)/im.exec(sec);
    const status = (statusM ? statusM[1].toLowerCase() : "keep") as
      | "keep"
      | "text-only"
      | "drop";

    const paraM = /^- \*\*Paragraph:\*\*\s*continue\b/im.exec(sec);
    const continues_paragraph = Boolean(paraM);

    // Body starts after the metadata bullet block (first blank line after `- **...`)
    const lines = sec.split(/\r?\n/);
    let bodyStart = 1;
    while (bodyStart < lines.length && (lines[bodyStart].startsWith("- **") || lines[bodyStart].trim() === "")) {
      bodyStart++;
    }
    // Trim trailing horizontal rule `---` and anchor `<a id=...>` from next section
    const bodyLines: string[] = [];
    for (let i = bodyStart; i < lines.length; i++) {
      const l = lines[i];
      if (l.trim() === "---" || l.trim().startsWith("<a id=\"page-")) break;
      bodyLines.push(l);
    }
    const transcript = bodyLines.join("\n").trim();

    pages.push({ page, file, date, kind, status, transcript, continues_paragraph });
  }

  return pages;
}

function isUpToDate(src: string, dst: string): boolean {
  if (!existsSync(dst)) return false;
  const st = statSync(dst);
  return st.size > 0 && st.mtimeMs >= statSync(src).mtimeMs;
}

async function convertSupernotePngAsync(
  inputPath: string,
  outMediaRoot: string,
  relKey: string,
  inkHex = "#1b2229",
  maxWidth = 1200,
  crop?: string
): Promise<{ src: string; width: number; height: number }> {
  const absOut = path.join(outMediaRoot, relKey);
  mkdirSync(path.dirname(absOut), { recursive: true });

  if (!isUpToDate(inputPath, absOut)) {
    const args: string[] = [
      inputPath,
      "-background",
      "white",
      "-alpha",
      "remove",
      "-alpha",
      "off",
    ];
    if (crop) {
      args.push("-crop", crop, "+repage");
    }
    args.push(
      "-resize",
      `${maxWidth}x>`,
      "-colorspace",
      "Gray",
      "-level",
      "12%,92%",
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
      absOut
    );
    await execFileAsync("magick", args);
  }

  const { stdout } = await execFileAsync("magick", [
    "identify",
    "-format",
    "%w %h",
    absOut,
  ]);
  const [wStr, hStr] = stdout.trim().split(/\s+/);
  return {
    src: relKey,
    width: Number.parseInt(wStr, 10) || 1200,
    height: Number.parseInt(hStr, 10) || 1600,
  };
}

async function runPool<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, idx: number) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const run = async () => {
    while (true) {
      const i = next++;
      if (i >= items.length) break;
      results[i] = await worker(items[i], i);
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, () => run())
  );
  return results;
}

async function main() {
  const mdPath =
    process.argv[2] ?? path.join(REPO_ROOT, "applications/gart/data/supernote-transcripts.md");
  const pngSrcDir =
    process.argv[3] ?? path.join(REPO_ROOT, "applications/gart/local/raw/supernote-png");
  const outMediaRoot =
    process.argv[4] ?? path.join(REPO_ROOT, "applications/gart/local/r2-out");
  const outIndexPath = path.join(REPO_ROOT, "applications/gart/data/generated/supernote-index.json");

  if (!existsSync(mdPath)) {
    throw new Error(`Transcript markdown not found: ${mdPath}`);
  }

  const parsed = parseTranscriptsMarkdown(readFileSync(mdPath, "utf8"));
  const keptPngPages = parsed.filter((p) => p.status === "keep" && p.date);
  const textOnlyPages = parsed.filter((p) => p.status === "text-only" && p.date);
  const droppedCount = parsed.length - keptPngPages.length - textOnlyPages.length;

  const concurrency = Math.min(6, Math.max(2, os.cpus().length));
  console.log(
    `[import-supernote] Processing ${keptPngPages.length} Supernote PNGs (x${concurrency}) + ${textOnlyPages.length} text-only (${droppedCount} dropped)...`
  );

  let done = 0;
  const converted = await runPool(keptPngPages, concurrency, async (p) => {
    const inPath = path.join(pngSrcDir, p.file);
    if (!existsSync(inPath)) {
      throw new Error(`Missing Supernote PNG: ${inPath}`);
    }
    const relKey = `notes/gart-page-${String(p.page).padStart(3, "0")}.png`;
    const res = await convertSupernotePngAsync(inPath, outMediaRoot, relKey);
    done++;
    if (done % 25 === 0 || done === keptPngPages.length) {
      console.log(`[import-supernote] Converted: ${done}/${keptPngPages.length}`);
    }
    return { p, res };
  });

  const byDate: Record<string, SupernoteIndexItem[]> = {};
  const addItem = (item: SupernoteIndexItem) => {
    if (!byDate[item.date]) byDate[item.date] = [];
    byDate[item.date].push(item);
  };

  for (const { p, res } of converted) {
    addItem({
      page: p.page,
      file: p.file,
      date: p.date!,
      status: "keep",
      page_label: `Notebook p. ${p.page}`,
      src: res.src,
      width: res.width,
      height: res.height,
      alt: `Handwritten Supernote journal page ${p.page} (${p.date})`,
      transcript: p.transcript,
      ...(p.continues_paragraph ? { continues_paragraph: true } : {}),
    });
  }

  for (const p of textOnlyPages) {
    addItem({
      page: p.page,
      file: p.file,
      date: p.date!,
      status: "text-only",
      page_label: `Notebook p. ${p.page}`,
      alt: `Journal entry from page ${p.page} (${p.date})`,
      transcript: p.transcript,
      ...(p.continues_paragraph ? { continues_paragraph: true } : {}),
    });
  }

  const sortedByDate: Record<string, SupernoteIndexItem[]> = {};
  for (const d of Object.keys(byDate).sort()) {
    sortedByDate[d] = byDate[d].sort((a, b) => a.page - b.page);
  }

  // Optional handwritten introduction sheet (cropped to written portion)
  let introAsset: SupernoteIntroAsset | undefined;
  const introPngPath = path.join(pngSrcDir, "GART_Introduction.png");
  if (existsSync(introPngPath)) {
    const res = await convertSupernotePngAsync(
      introPngPath,
      outMediaRoot,
      "notes/gart-intro.png",
      "#1b2229",
      1200,
      "1404x970+0+0"
    );
    introAsset = {
      src: res.src,
      width: res.width,
      height: res.height,
      alt: "Handwritten Supernote introduction page",
    };
  }

  const index: SupernoteIndex = {
    generated_at: new Date().toISOString(),
    total_kept_pngs: keptPngPages.length,
    total_text_only: textOnlyPages.length,
    total_dropped: droppedCount,
    ...(introAsset ? { intro: introAsset } : {}),
    by_date: sortedByDate,
  };

  mkdirSync(path.dirname(outIndexPath), { recursive: true });
  writeFileSync(outIndexPath, JSON.stringify(index, null, 2) + "\n");

  console.log(
    `[import-supernote] Done! Indexed ${index.total_kept_pngs} transparent PNGs + ${index.total_text_only} text-only across ${Object.keys(sortedByDate).length} dates -> ${path.relative(REPO_ROOT, outIndexPath)}`
  );
}

main().catch((err) => {
  console.error("[import-supernote] FAILED:", err);
  process.exit(1);
});
