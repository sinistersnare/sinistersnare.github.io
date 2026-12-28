#!/usr/bin/env node
/**
 * Runs any TypeScript file under applications/gart/pipeline/ on ANY Node 18+ version
 * by stripping/bundling with the repo's already-installed `esbuild` (~6ms).
 * Places the temporary .mjs alongside the source script so `import.meta.url`
 * resolves identically to running the .ts file directly.
 */
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "../../..");
const esbuildBin = path.join(repoRoot, "node_modules/.bin/esbuild");

const [scriptArg, ...restArgs] = process.argv.slice(2);
if (!scriptArg) {
  console.error("Usage: node applications/gart/pipeline/run-ts.mjs <script.ts> [...args]");
  process.exit(1);
}

const absScript = path.isAbsolute(scriptArg)
  ? scriptArg
  : path.resolve(process.cwd(), scriptArg);

const tmpOut = path.join(
  path.dirname(absScript),
  `.tmp-${path.basename(absScript, ".ts")}-${process.pid}.mjs`
);

try {
  execFileSync(
    esbuildBin,
    [absScript, "--bundle", "--platform=node", "--format=esm", `--outfile=${tmpOut}`],
    { stdio: "inherit" }
  );
  execFileSync(process.execPath, [tmpOut, ...restArgs], { stdio: "inherit" });
} finally {
  rmSync(tmpOut, { force: true });
}
