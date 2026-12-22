import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPipeline } from "./run-pipeline.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_DIR = path.join(__dirname, "fixtures");
const RAW_DIR = path.join(FIXTURES_DIR, "raw");
const GPX_DIR = path.join(RAW_DIR, "gpx");
const PHOTOS_DIR = path.join(RAW_DIR, "photos");
const SUPERNOTE_DIR = path.join(RAW_DIR, "supernote");
const AUDIO_DIR = path.join(RAW_DIR, "audio");

/** Interpolates a dense noisy polyline between control waypoints [lon, lat, eleM]. */
function densifyTrack(
  waypoints: [number, number, number][],
  stepsPerSegment = 28,
  wiggleDeg = 0.018
): [number, number, number][] {
  const pts: [number, number, number][] = [];
  for (let i = 0; i < waypoints.length - 1; i++) {
    const [lon0, lat0, ele0] = waypoints[i];
    const [lon1, lat1, ele1] = waypoints[i + 1];
    for (let s = 0; s < stepsPerSegment; s++) {
      const t = s / stepsPerSegment;
      // Smooth sine-based road curvature
      const curve = Math.sin(t * Math.PI) * Math.sin((i + 1) * 2.1 + t * 5.2);
      const lon = lon0 + (lon1 - lon0) * t + curve * wiggleDeg * 0.4;
      const lat = lat0 + (lat1 - lat0) * t + curve * wiggleDeg;
      const ele =
        ele0 +
        (ele1 - ele0) * t +
        Math.sin(t * Math.PI * 3) * 45 +
        Math.sin(t * Math.PI * 11) * 8;
      pts.push([lon, lat, Math.max(2, ele)]);
    }
  }
  pts.push(waypoints[waypoints.length - 1]);
  return pts;
}

/** Emits a valid RideWithGPS / standard GPX 1.1 XML string. */
function buildGpxXml(
  name: string,
  dateIso: string,
  points: [number, number, number][]
): string {
  const startMs = Date.parse(`${dateIso}T07:15:00Z`);
  let xml = `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="tour-pipeline-fixtures" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata>
    <name>${name}</name>
    <time>${dateIso}T07:15:00Z</time>
  </metadata>
  <trk>
    <name>${name}</name>
    <trkseg>\n`;

  for (let i = 0; i < points.length; i++) {
    const [lon, lat, ele] = points[i];
    const ts = new Date(startMs + i * 95_000).toISOString();
    xml += `      <trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><ele>${ele.toFixed(1)}</ele><time>${ts}</time></trkpt>\n`;
  }

  xml += `    </trkseg>
  </trk>
</gpx>\n`;
  return xml;
}

interface PhotoScene {
  file: string;
  width: number;
  height: number;
  skyTop: string;
  skyBottom: string;
  sunColor: string;
  sunX: number;
  sunY: number;
  ridge1: string;
  ridge2: string;
  ground: string;
  accent: string;
  label: string;
}

/** Renders an atmospheric minimalist poster/photo placeholder via SVG -> ImageMagick JPEG. */
function generateSamplePhoto(scene: PhotoScene): void {
  const { width: w, height: h } = scene;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${scene.skyTop}"/>
      <stop offset="100%" stop-color="${scene.skyBottom}"/>
    </linearGradient>
    <radialGradient id="sun" cx="50%" cy="50%" r="50%">
      <stop offset="0%" stop-color="${scene.sunColor}" stop-opacity="0.95"/>
      <stop offset="65%" stop-color="${scene.sunColor}" stop-opacity="0.25"/>
      <stop offset="100%" stop-color="${scene.sunColor}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#sky)"/>
  <circle cx="${Math.round(w * scene.sunX)}" cy="${Math.round(h * scene.sunY)}" r="${Math.round(Math.min(w, h) * 0.22)}" fill="url(#sun)"/>
  <path d="M0,${Math.round(h * 0.62)} Q${Math.round(w * 0.18)},${Math.round(h * 0.36)} ${Math.round(w * 0.36)},${Math.round(h * 0.54)} T${Math.round(w * 0.72)},${Math.round(h * 0.44)} T${w},${Math.round(h * 0.56)} L${w},${h} L0,${h} Z" fill="${scene.ridge1}"/>
  <path d="M0,${Math.round(h * 0.72)} Q${Math.round(w * 0.25)},${Math.round(h * 0.54)} ${Math.round(w * 0.52)},${Math.round(h * 0.67)} T${w},${Math.round(h * 0.62)} L${w},${h} L0,${h} Z" fill="${scene.ridge2}"/>
  <path d="M0,${Math.round(h * 0.8)} Q${Math.round(w * 0.45)},${Math.round(h * 0.75)} ${w},${Math.round(h * 0.82)} L${w},${h} L0,${h} Z" fill="${scene.ground}"/>
  <path d="M${Math.round(w * 0.46)},${h} Q${Math.round(w * 0.51)},${Math.round(h * 0.88)} ${Math.round(w * 0.56)},${Math.round(h * 0.79)}" fill="none" stroke="${scene.accent}" stroke-width="${Math.max(4, Math.round(w * 0.008))}" stroke-linecap="round" opacity="0.8"/>
  <rect x="${Math.round(w * 0.035)}" y="${Math.round(h * 0.04)}" width="${Math.round(w * 0.93)}" height="${Math.round(h * 0.92)}" fill="none" stroke="#ffffff" stroke-opacity="0.18" stroke-width="2"/>
  <text x="${Math.round(w * 0.06)}" y="${Math.round(h * 0.92)}" font-family="Courier New, monospace" font-size="${Math.round(Math.min(w, h) * 0.032)}" fill="#ffffff" fill-opacity="0.72" letter-spacing="2">${scene.label.replaceAll("&", "&amp;")}</text>
</svg>`;

  const tmpSvg = path.join(PHOTOS_DIR, `${scene.file}.svg`);
  const outJpg = path.join(PHOTOS_DIR, scene.file);
  writeFileSync(tmpSvg, svg);
  execFileSync("magick", [tmpSvg, "-quality", "92", outJpg]);
}

interface SupernotePageSpec {
  file: string;
  header: string;
  lines: string[];
  doodle: "wheel" | "mountain" | "tent" | "checklist" | "wave";
}

/** Generates a white-paper black-ink Supernote-like PNG export (to test transparent ink conversion). */
function generateSupernoteSample(spec: SupernotePageSpec): void {
  const w = 1000;
  const h = 1280;
  const lineSvg = spec.lines
    .map((line, i) => {
      const y = 210 + i * 74;
      const tilt = ((i % 3) - 1) * 0.35;
      const escaped = line
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;");
      return `<text x="86" y="${y}" transform="rotate(${tilt} 86 ${y})" font-family="Georgia, serif" font-style="italic" font-size="33" fill="#121212">${escaped}</text>`;
    })
    .join("\n  ");

  const doodles: Record<SupernotePageSpec["doodle"], string> = {
    wheel: `<g transform="translate(760, 1020)" fill="none" stroke="#141414" stroke-width="3.2" stroke-linecap="round">
      <circle r="76"/><circle r="11"/>
      <line x1="-76" y1="0" x2="76" y2="0"/><line x1="0" y1="-76" x2="0" y2="76"/>
      <line x1="-54" y1="-54" x2="54" y2="54"/><line x1="54" y1="-54" x2="-54" y2="54"/>
    </g>`,
    mountain: `<g transform="translate(560, 990)" fill="none" stroke="#141414" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M0,120 L85,20 L145,88 L225,-12 L330,120"/>
      <path d="M56,55 L85,72 L114,52" stroke-width="2.2"/>
      <path d="M192,28 L225,46 L256,26" stroke-width="2.2"/>
      <path d="M-20,124 Q165,112 350,126" stroke-dasharray="7 6" stroke-width="2"/>
    </g>`,
    tent: `<g transform="translate(650, 1010)" fill="none" stroke="#141414" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M0,95 L95,-20 L190,95 Z"/>
      <path d="M95,-20 L70,95"/><path d="M95,-20 L125,95"/>
      <path d="M-40,98 Q95,92 230,100" stroke-width="2"/>
    </g>`,
    checklist: `<g transform="translate(650, 960)" fill="none" stroke="#141414" stroke-width="3" stroke-linecap="round">
      <rect x="0" y="0" width="24" height="24"/><path d="M5,13 L11,19 L21,5"/>
      <line x1="40" y1="14" x2="210" y2="12"/>
      <rect x="0" y="48" width="24" height="24"/><path d="M5,61 L11,67 L21,53"/>
      <line x1="40" y1="62" x2="195" y2="60"/>
      <rect x="0" y="96" width="24" height="24"/>
      <line x1="40" y1="110" x2="225" y2="108"/>
    </g>`,
    wave: `<g transform="translate(560, 1030)" fill="none" stroke="#141414" stroke-width="3.2" stroke-linecap="round">
      <path d="M0,20 Q45,-18 90,20 T180,20 T270,20 T360,20"/>
      <path d="M20,56 Q65,24 110,56 T200,56 T290,56" stroke-width="2.2"/>
      <circle cx="310" cy="-35" r="24"/>
    </g>`,
  };

  const escapedHeader = spec.header
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <rect width="${w}" height="${h}" fill="#fbfbfa"/>
  <path d="M72,126 Q490,118 920,128" fill="none" stroke="#181818" stroke-width="2.6" stroke-linecap="round"/>
  <text x="82" y="102" font-family="Georgia, serif" font-weight="bold" font-size="38" fill="#101010">${escapedHeader}</text>
  ${lineSvg}
  ${doodles[spec.doodle]}
</svg>`;

  const tmpSvg = path.join(SUPERNOTE_DIR, `${spec.file}.svg`);
  const outPng = path.join(SUPERNOTE_DIR, spec.file);
  writeFileSync(tmpSvg, svg);
  execFileSync("magick", [tmpSvg, outPng]);
}

/** Generates a gentle 3-second synthetic ambient voice-memo placeholder WAV via ffmpeg. */
function generateSampleAudio(filename: string, freqHz: number): void {
  const outWav = path.join(AUDIO_DIR, filename);
  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-loglevel",
      "error",
      "-f",
      "lavfi",
      "-i",
      `sine=frequency=${freqHz}:duration=3.2`,
      "-af",
      "volume=0.08,afade=t=in:st=0:d=0.4,afade=t=out:st=2.5:d=0.7",
      outWav,
    ],
    { stdio: "inherit" }
  );
}

function main() {
  mkdirSync(GPX_DIR, { recursive: true });
  mkdirSync(PHOTOS_DIR, { recursive: true });
  mkdirSync(SUPERNOTE_DIR, { recursive: true });
  mkdirSync(AUDIO_DIR, { recursive: true });

  console.log("[fixtures] Generating synthetic cross-country tour raw inputs...");

  // 1. Reconstructed early route GeoJSON (Days 1-3: Astoria OR -> Eugene OR -> Sisters OR)
  const earlySegments: { day_id: string; waypoints: [number, number, number][] }[] = [
    {
      day_id: "day-01",
      waypoints: [
        [-123.8313, 46.1879, 8], // Astoria, OR
        [-123.9226, 45.8918, 22], // Cannon Beach
        [-123.844, 45.4562, 14], // Tillamook
      ],
    },
    {
      day_id: "day-02",
      waypoints: [
        [-123.844, 45.4562, 14],
        [-123.42, 45.12, 185], // Coast Range
        [-123.262, 44.5646, 72], // Corvallis, OR
      ],
    },
    {
      day_id: "day-03",
      waypoints: [
        [-123.262, 44.5646, 72],
        [-123.0868, 44.0521, 130], // Eugene, OR
        [-122.21, 44.175, 480], // McKenzie Bridge foothills
      ],
    },
  ];

  const reconstructedGeoJSON = {
    type: "FeatureCollection",
    features: earlySegments.map((seg) => ({
      type: "Feature",
      properties: { day_id: seg.day_id, note: "Traced via BRouter-web" },
      geometry: {
        type: "LineString",
        coordinates: densifyTrack(seg.waypoints, 18, 0.012),
      },
    })),
  };
  writeFileSync(
    path.join(RAW_DIR, "reconstructed-early.geojson"),
    JSON.stringify(reconstructedGeoJSON, null, 2) + "\n"
  );

  // 2. Recorded RideWithGPS .gpx files (Days 4-12 spanning OR -> VA)
  const recordedSegments: {
    id: string;
    date: string;
    waypoints: [number, number, number][];
  }[] = [
    {
      id: "day-04",
      date: "2025-06-14",
      waypoints: [
        [-122.21, 44.175, 480],
        [-121.81, 44.26, 1623], // McKenzie Pass
        [-120.84, 44.3, 940], // Prineville
        [-118.95, 44.41, 1080], // John Day, OR
      ],
    },
    {
      id: "day-05",
      date: "2025-06-21",
      waypoints: [
        [-118.95, 44.41, 1080],
        [-117.15, 44.85, 810], // Baker / Hells Canyon edge
        [-116.12, 45.92, 1040], // Grangeville, ID
        [-114.58, 46.63, 1595], // Lolo Pass
        [-113.994, 46.8721, 978], // Missoula, MT
      ],
    },
    {
      id: "day-06",
      date: "2025-06-29",
      waypoints: [
        [-113.994, 46.8721, 978],
        [-113.95, 45.69, 2207], // Chief Joseph Pass
        [-112.64, 45.22, 1554], // Dillon, MT
        [-111.1, 44.66, 2032], // West Yellowstone
      ],
    },
    {
      id: "day-07",
      date: "2025-07-06",
      waypoints: [
        [-111.1, 44.66, 2032],
        [-110.07, 43.75, 2944], // Togwotee Pass, WY
        [-108.73, 42.83, 1633], // Lander, WY
        [-107.23, 41.79, 2080], // Rawlins, WY
      ],
    },
    {
      id: "day-08",
      date: "2025-07-15",
      waypoints: [
        [-107.23, 41.79, 2080],
        [-106.06, 39.36, 3518], // Hoosier Pass, CO (11,542 ft!)
        [-104.61, 38.25, 1430], // Pueblo, CO
        [-101.75, 38.48, 1080], // Tribune, KS
      ],
    },
    {
      id: "day-09",
      date: "2025-07-23",
      waypoints: [
        [-101.75, 38.48, 1080],
        [-99.18, 38.18, 610], // Larned, KS
        [-97.34, 38.04, 440], // Newton, KS
        [-94.71, 37.41, 290], // Pittsburg, KS
      ],
    },
    {
      id: "day-10",
      date: "2025-08-01",
      waypoints: [
        [-94.71, 37.41, 290],
        [-92.57, 37.42, 410], // Ozarks, MO
        [-90.42, 37.78, 285], // Farmington, MO
        [-88.95, 37.55, 130], // Southern IL
      ],
    },
    {
      id: "day-11",
      date: "2025-08-10",
      waypoints: [
        [-88.95, 37.55, 130],
        [-86.1, 37.18, 215], // Mammoth Cave, KY
        [-83.7, 37.38, 340], // Eastern KY
        [-80.41, 37.23, 645], // Christiansburg / Blue Ridge, VA
      ],
    },
    {
      id: "day-12",
      date: "2025-08-18",
      waypoints: [
        [-80.41, 37.23, 645],
        [-78.89, 38.03, 580], // Afton Mountain
        [-78.48, 38.03, 180], // Charlottesville, VA
        [-76.5097, 37.2388, 6], // Yorktown, VA (Atlantic!)
      ],
    },
  ];

  for (const seg of recordedSegments) {
    const dense = densifyTrack(seg.waypoints, 24, 0.03);
    writeFileSync(
      path.join(GPX_DIR, `${seg.id}.gpx`),
      buildGpxXml(seg.id, seg.date, dense)
    );
  }

  // 3. Sample photos (varied aspect ratios)
  const scenes: PhotoScene[] = [
    {
      file: "day-01-pacific.jpg",
      width: 1400,
      height: 820,
      skyTop: "#6a8699",
      skyBottom: "#d8cbb8",
      sunColor: "#fff4d9",
      sunX: 0.28,
      sunY: 0.36,
      ridge1: "#496170",
      ridge2: "#314957",
      ground: "#243540",
      accent: "#d6b888",
      label: "ASTORIA, OR // PACIFIC FOG",
    },
    {
      file: "day-02-coast-range.jpg",
      width: 1200,
      height: 900,
      skyTop: "#4d6b5e",
      skyBottom: "#c5d1c0",
      sunColor: "#f7f3dc",
      sunX: 0.7,
      sunY: 0.28,
      ridge1: "#395447",
      ridge2: "#263d33",
      ground: "#1d2e26",
      accent: "#b59d78",
      label: "COAST RANGE // GRAVEL CLIMB",
    },
    {
      file: "day-03-bridge.jpg",
      width: 900,
      height: 1120,
      skyTop: "#527082",
      skyBottom: "#cbd4d1",
      sunColor: "#fff8e8",
      sunX: 0.55,
      sunY: 0.22,
      ridge1: "#465e53",
      ridge2: "#2f443c",
      ground: "#25302a",
      accent: "#cf9f68",
      label: "MCKENZIE RIVER // CAMP 03",
    },
    {
      file: "day-03-chain.jpg",
      width: 1000,
      height: 1000,
      skyTop: "#6f6454",
      skyBottom: "#d6c8b2",
      sunColor: "#ffe9bc",
      sunX: 0.78,
      sunY: 0.3,
      ridge1: "#574e42",
      ridge2: "#3e372f",
      ground: "#29241e",
      accent: "#c97449",
      label: "DRIVETRAIN // FIRST LUBE",
    },
    {
      file: "day-05-lolo.jpg",
      width: 1440,
      height: 810,
      skyTop: "#365378",
      skyBottom: "#c4d6e3",
      sunColor: "#ffffff",
      sunX: 0.62,
      sunY: 0.24,
      ridge1: "#4f687a",
      ridge2: "#2e4652",
      ground: "#223438",
      accent: "#e2c897",
      label: "LOLO PASS // ID-MT BORDER",
    },
    {
      file: "day-06-bitterroot.jpg",
      width: 1200,
      height: 900,
      skyTop: "#5c708a",
      skyBottom: "#e5c5a3",
      sunColor: "#ffe1ad",
      sunX: 0.22,
      sunY: 0.34,
      ridge1: "#635b6b",
      ridge2: "#403c4d",
      ground: "#2a2733",
      accent: "#d6a46d",
      label: "CHIEF JOSEPH PASS // 7,241 FT",
    },
    {
      file: "day-06-camp.jpg",
      width: 1000,
      height: 1000,
      skyTop: "#2b3d54",
      skyBottom: "#8a6d62",
      sunColor: "#f7b267",
      sunX: 0.8,
      sunY: 0.48,
      ridge1: "#3c3b4a",
      ridge2: "#272733",
      ground: "#1c1c24",
      accent: "#e89c5a",
      label: "BIG HOLE VALLEY // DUSK",
    },
    {
      file: "day-06-stove.jpg",
      width: 900,
      height: 1120,
      skyTop: "#5b6c5d",
      skyBottom: "#d8d1be",
      sunColor: "#fff4d1",
      sunX: 0.4,
      sunY: 0.26,
      ridge1: "#505c4d",
      ridge2: "#353f34",
      ground: "#232a22",
      accent: "#d47d4a",
      label: "MORNING OATS // 5:40 AM",
    },
    {
      file: "day-07-togwotee.jpg",
      width: 1400,
      height: 860,
      skyTop: "#2c4c73",
      skyBottom: "#b8cee0",
      sunColor: "#fffce6",
      sunX: 0.35,
      sunY: 0.25,
      ridge1: "#566a82",
      ridge2: "#344659",
      ground: "#26332c",
      accent: "#e0c28b",
      label: "TOGWOTEE PASS // CONTINENTAL DIVIDE",
    },
    {
      file: "day-08-hoosier.jpg",
      width: 1400,
      height: 800,
      skyTop: "#223c66",
      skyBottom: "#9db8d4",
      sunColor: "#fffdf0",
      sunX: 0.72,
      sunY: 0.2,
      ridge1: "#5f6e80",
      ridge2: "#3c4a59",
      ground: "#2b343d",
      accent: "#f2d6a2",
      label: "HOOSIER PASS // 11,542 FT",
    },
    {
      file: "day-09-kansas.jpg",
      width: 1500,
      height: 760,
      skyTop: "#4e6d8f",
      skyBottom: "#f0c987",
      sunColor: "#fff0b3",
      sunX: 0.5,
      sunY: 0.62,
      ridge1: "#b08a56",
      ridge2: "#8c693c",
      ground: "#614729",
      accent: "#e6c38c",
      label: "FLINT HILLS, KS // HEADWIND",
    },
    {
      file: "day-10-ozarks-a.jpg",
      width: 1200,
      height: 900,
      skyTop: "#4b6e66",
      skyBottom: "#d6d8c5",
      sunColor: "#faf4d7",
      sunX: 0.3,
      sunY: 0.3,
      ridge1: "#3e594d",
      ridge2: "#294035",
      ground: "#1d2e26",
      accent: "#c49c6e",
      label: "OZARK ROLLERS // 14% GRADE",
    },
    {
      file: "day-10-ozarks-b.jpg",
      width: 1200,
      height: 900,
      skyTop: "#6d5f4f",
      skyBottom: "#e3c59e",
      sunColor: "#ffdca8",
      sunX: 0.74,
      sunY: 0.42,
      ridge1: "#4d4c3e",
      ridge2: "#33362b",
      ground: "#22241d",
      accent: "#d68454",
      label: "COUNTRY STORE // COLD SODA",
    },
    {
      file: "day-11-blueridge.jpg",
      width: 1400,
      height: 850,
      skyTop: "#3c5473",
      skyBottom: "#b8c7d9",
      sunColor: "#fff6dc",
      sunX: 0.64,
      sunY: 0.28,
      ridge1: "#4c627d",
      ridge2: "#334761",
      ground: "#213042",
      accent: "#d1b386",
      label: "BLUE RIDGE // VIRGINIA HAZE",
    },
    {
      file: "day-12-yorktown.jpg",
      width: 1440,
      height: 820,
      skyTop: "#3d6b82",
      skyBottom: "#f2cfa0",
      sunColor: "#fff2cc",
      sunX: 0.5,
      sunY: 0.48,
      ridge1: "#325c70",
      ridge2: "#244759",
      ground: "#b89c74",
      accent: "#f7e7c8",
      label: "YORKTOWN, VA // REAR WHEEL IN THE ATLANTIC",
    },
  ];
  for (const s of scenes) generateSamplePhoto(s);

  // 4. Supernote handwritten PNGs (white paper -> converted to transparent ink by pipeline)
  const notes: SupernotePageSpec[] = [
    {
      file: "day-01-note.png",
      header: "Day 01 — Astoria -> Tillamook",
      lines: [
        "Dipped the back tire in the Pacific at 7:10 AM.",
        "Salt mist on my glasses by mile four. No GPS",
        "computer mounted yet — just paper cue sheets",
        "and Highway 101 shoulder rumble strips.",
        "",
        "Heavy panniers feel absurdly tall when standing",
        "on the pedals. Everything rattles until you",
        "find a rhythm. Clam chowder at dusk.",
      ],
      doodle: "wheel",
    },
    {
      file: "day-04-checklist.png",
      header: "Day 04 — McKenzie Pass Field Log",
      lines: [
        "First day recording full RideWithGPS .gpx!",
        "Lava fields at 5,325 ft look like the moon.",
        "Wind dropped ten degrees in twenty minutes.",
        "",
        "Quick gear check at Sisters:",
        "  - Front brake pads: 60% left",
        "  - Spoke tension: solid after gravel",
        "  - Water capacity: carry 4L east of here",
      ],
      doodle: "checklist",
    },
    {
      file: "day-06-camp.png",
      header: "Day 06 — Chief Joseph & Big Hole",
      lines: [
        "Climbed through lodgepole pine for three hours",
        "without seeing a single passing car.",
        "Made camp beside a creek just past the summit.",
        "",
        "Sky turned bruised violet at 9:30 PM. Boiled",
        "double ramen and listened to sandhill cranes",
        "echoing across the valley floor.",
      ],
      doodle: "tent",
    },
    {
      file: "day-09-plains-p1.png",
      header: "Day 09 (1/2) — The Kansas Horizon",
      lines: [
        "People warn you Kansas is boring. They are",
        "half right and completely wrong.",
        "Yes, the road is a ruler aimed east for 60 mi.",
        "But the sky becomes 80% of your field of view.",
        "",
        "You can watch a thunderhead build forty miles",
        "away for two whole hours before you smell rain.",
      ],
      doodle: "mountain",
    },
    {
      file: "day-09-plains-p2.png",
      header: "Day 09 (2/2) — Grain Elevators",
      lines: [
        "Every twelve miles a white concrete cathedral",
        "rises out of the wheat — next town, next",
        "spigot, next shade tree.",
        "",
        "Tailwind finally kicked in after 4 PM. Held",
        "19 mph effortless with sixty pounds of gear.",
      ],
      doodle: "wheel",
    },
    {
      file: "day-11-ridge.png",
      header: "Day 11 — Blue Ridge Haze",
      lines: [
        "Humid air sticks to your forearms like warm",
        "velvet. Cicadas louder than the freehub.",
        "",
        "Climbed out of the Shenandoah valley in low",
        "gear, smelling wet oak leaves and woodsmoke.",
        "Almost there — can taste the tidewater now.",
      ],
      doodle: "mountain",
    },
    {
      file: "day-12-finish.png",
      header: "Day 12 — Yorktown Monument",
      lines: [
        "Rolled down to the sandy beach below the",
        "bluff and pushed the front wheel into the",
        "Chesapeake Bay.",
        "",
        "The bike looks dust-caked and impossibly",
        "small next to the ocean. Strange how quickly",
        "a whole continent fits inside a pair of tires.",
      ],
      doodle: "wave",
    },
  ];
  for (const n of notes) generateSupernoteSample(n);

  // 5. Voice memo WAVs -> transcoded to MP3 by pipeline
  generateSampleAudio("day-05-lolo.wav", 330);
  generateSampleAudio("day-10-ozarks.wav", 262);

  // 6. Days editorial manifest
  const rawDays = [
    {
      id: "day-01",
      day_number: 1,
      date: "2025-06-02",
      date_display: "June 2, 2025",
      title: "Pacific Fog & Shakedown Miles",
      location: "Astoria → Tillamook, OR",
      state: "OR",
      source: "reconstructed",
      camp: "Cape Lookout State Park",
      weather: "56°F · Coastal mist, NW breeze",
      summary:
        "Rear wheel dipped in the Pacific. First rolling miles down the Oregon coast on paper cue sheets before turning on the GPS computer.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-01-pacific.jpg",
            alt: "Misty Pacific coastline near Astoria at early morning departure",
            caption: "7:10 AM — Fog hanging low over the Columbia River bar.",
          },
        },
        {
          type: "handwriting",
          pages: [
            {
              raw_file: "day-01-note.png",
              alt: "Handwritten Supernote field journal entry from Day 1 with a bicycle wheel sketch",
              page_label: "Supernote · Page 01",
              transcript:
                "Day 01 — Astoria to Tillamook. Dipped the back tire in the Pacific at 7:10 AM. Salt mist on my glasses by mile four. No GPS computer mounted yet — just paper cue sheets and Highway 101 shoulder rumble strips. Heavy panniers feel absurdly tall when standing on the pedals. Everything rattles until you find a rhythm. Clam chowder at dusk.",
            },
          ],
        },
        {
          type: "field_note",
          label: "Route Gap Note (Days 1–3)",
          text: "No RideWithGPS recording exists for the opening stretch through coastal Oregon. The dashed line on the map is retroactively traced along the actual trails and highway shoulders ridden.",
        },
      ],
    },
    {
      id: "day-02",
      day_number: 2,
      date: "2025-06-05",
      date_display: "June 5, 2025",
      title: "Over the Coast Range into the Valley",
      location: "Tillamook → Corvallis, OR",
      state: "OR",
      source: "reconstructed",
      camp: "Willamette Park Lawn",
      weather: "64°F · Clearing skies",
      summary:
        "Leaving salt air behind for cedar logging roads, steady climbs, and the first dry afternoon of the trip.",
      blocks: [
        {
          type: "phone_note",
          heading: "PHONE LOG // 21:14",
          timestamp: "2025-06-05 21:14 PDT",
          text: `> 08:30  Left dairy farms behind, immediately into 7% grade
> 11:45  Lunch on a mossy guardrail. 2x peanut butter tortillas + apple.
> 14:10  Summit of Coast Range. Dropped into warm valley air—felt like opening an oven door.
> 18:05  Corvallis co-op: bought two extra inner tubes & bulk trail mix.

Legs finally stopped complaining around mile 40.
Still haven't fixed the rattling fender stay (zip-tie #3 holding).`,
        },
        {
          type: "photo",
          layout: "inline",
          image: {
            raw_file: "day-02-coast-range.jpg",
            alt: "Forested climb through the Oregon Coast Range",
            caption: "Second-growth Douglas firs opening toward the Willamette Valley.",
          },
        },
      ],
    },
    {
      id: "day-03",
      day_number: 3,
      date: "2025-06-09",
      date_display: "June 9, 2025",
      title: "Following the McKenzie River Upstream",
      location: "Corvallis → McKenzie Bridge, OR",
      state: "OR",
      source: "reconstructed",
      camp: "Paradise Campground",
      weather: "68°F · Dappled sun under canopy",
      summary:
        "Final reconstructed day before GPS logging begins. Clear turquoise water, riverside trail miles, and drivetrain maintenance before the Cascades.",
      blocks: [
        {
          type: "photo_grid",
          columns: 2,
          images: [
            {
              raw_file: "day-03-bridge.jpg",
              alt: "Campsite pines beside the McKenzie River",
              caption: "Snowmelt river rushing 30 yards from the tent.",
            },
            {
              raw_file: "day-03-chain.jpg",
              alt: "Drivetrain and chain maintenance stop along the shoulder",
              caption: "Wiping down the chain before tomorrow's pass.",
            },
          ],
        },
        {
          type: "pullquote",
          text: "By evening the river sounds like rain even under a cloudless sky.",
        },
        {
          type: "prose",
          text: "Charged the head unit at a roadside diner in Blue River and paired the cadence sensor. Tomorrow morning the dashed line turns solid.",
        },
      ],
    },
    {
      id: "day-04",
      day_number: 4,
      date: "2025-06-14",
      date_display: "June 14, 2025",
      title: "Lava Fields of McKenzie Pass",
      location: "McKenzie Bridge → John Day, OR",
      state: "OR",
      source: "recorded",
      gpx_file: "day-04.gpx",
      camp: "Clyde Holliday State Park",
      weather: "52°F at summit · 81°F in high desert",
      summary:
        "First RideWithGPS recorded track. Climbing from temperate rainforest straight into black basalt lava fields and out into eastern Oregon sagebrush.",
      blocks: [
        {
          type: "field_note",
          label: "GPS Recording Starts Here",
          text: "From Day 4 onward, routes and elevation profiles are simplified directly from RideWithGPS .gpx exports (solid line on the map).",
        },
        {
          type: "handwriting",
          pages: [
            {
              raw_file: "day-04-checklist.png",
              alt: "Handwritten Supernote field log and gear checklist from McKenzie Pass",
              page_label: "Supernote · Pass Checklist",
              transcript:
                "Day 04 — McKenzie Pass Field Log. First day recording full RideWithGPS .gpx! Lava fields at 5,325 ft look like the moon. Wind dropped ten degrees in twenty minutes. Quick gear check at Sisters: Front brake pads 60% left; spoke tension solid after gravel; water capacity carry 4L east of here.",
            },
          ],
        },
        {
          type: "phone_note",
          heading: "EASTERN OREGON TRANSITION",
          timestamp: "2025-06-14 20:42 PDT",
          text: `Crazy how fast a mountain range edits the landscape.
At 10 AM I was wearing a rain shell in cedar mist.
By 4 PM it smelled like warm juniper and dust, and the nearest town sign read "SERVICES: 48 MI."`,
        },
      ],
    },
    {
      id: "day-05",
      day_number: 5,
      date: "2025-06-21",
      date_display: "June 21, 2025",
      title: "Lolo Pass & Crossing into Montana",
      location: "John Day, OR → Missoula, MT",
      state: "MT",
      source: "recorded",
      gpx_file: "day-05.gpx",
      camp: "Adventure Cycling HQ lawn / Hostel",
      weather: "71°F · Crisp mountain air",
      summary:
        "Following the Lochsa River corridor for endless gentle climbing up to Lolo Pass, then coasting down into Missoula.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-05-lolo.jpg",
            alt: "High forested ridge at Lolo Pass on the Idaho-Montana border",
            caption: "Crossing into Mountain Time at the summit of Lolo Pass.",
          },
        },
        {
          type: "audio",
          audio: {
            raw_file: "day-05-lolo.wav",
            title: "Voice Memo — Lochsa River Pullout (Mile 62)",
            transcript:
              "Quick memo from a gravel pullout beside the Lochsa. Been spinning in the middle ring for four hours straight—it's barely a two percent grade but it never stops. Saw two other eastbound tourers at Kooskia, both on steel frames with bar-end shifters. Dropping into Missoula before dark for a real shower and a plate of pancakes.",
          },
        },
      ],
    },
    {
      id: "day-06",
      day_number: 6,
      date: "2025-06-29",
      date_display: "June 29, 2025",
      title: "Chief Joseph Pass & the Big Hole Valley",
      location: "Missoula → West Yellowstone, MT",
      state: "MT",
      source: "recorded",
      gpx_file: "day-06.gpx",
      camp: "Creekside Forest Camp",
      weather: "44°F overnight · Clear stars",
      summary:
        "Long quiet climb out of the Bitterroot, vast hay meadows of the Big Hole, and a freezing clear night under Montana stars.",
      blocks: [
        {
          type: "photo_grid",
          columns: 3,
          images: [
            {
              raw_file: "day-06-bitterroot.jpg",
              alt: "View back across the Bitterroot Mountains from Chief Joseph Pass",
              caption: "7,241 ft — Chief Joseph Pass.",
            },
            {
              raw_file: "day-06-camp.jpg",
              alt: "Twilight across the Big Hole Valley campsite",
              caption: "9:30 PM twilight still lingering.",
            },
            {
              raw_file: "day-06-stove.jpg",
              alt: "Early morning camp breakfast setup",
              caption: "Frost on the fly at 5:40 AM.",
            },
          ],
        },
        {
          type: "handwriting",
          pages: [
            {
              raw_file: "day-06-camp.png",
              alt: "Handwritten Supernote camp reflection from Chief Joseph Pass with a tent sketch",
              page_label: "Supernote · Camp Sketch",
              transcript:
                "Day 06 — Chief Joseph and Big Hole. Climbed through lodgepole pine for three hours without seeing a single passing car. Made camp beside a creek just past the summit. Sky turned bruised violet at 9:30 PM. Boiled double ramen and listened to sandhill cranes echoing across the valley floor.",
            },
          ],
        },
      ],
    },
    {
      id: "day-07",
      day_number: 7,
      date: "2025-07-06",
      date_display: "July 6, 2025",
      title: "Togwotee Pass & the Great Divide Basin",
      location: "West Yellowstone → Rawlins, WY",
      state: "WY",
      source: "recorded",
      gpx_file: "day-07.gpx",
      camp: "Lander City Park (free cyclist lawn)",
      weather: "78°F · Gusty afternoon crosswind",
      summary:
        "Climbing above 9,600 feet past the Tetons before plunging into the wide red-rock emptiness of central Wyoming.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-07-togwotee.jpg",
            alt: "Continental Divide view along Togwotee Pass in Wyoming",
            caption: "Crossing the Continental Divide at 9,658 feet.",
          },
        },
        {
          type: "phone_note",
          heading: "WYOMING WATER MATH",
          timestamp: "2025-07-06 19:20 MDT",
          text: `Refilled every bottle at Dubois: 4.5 liters on the frame.
Passed a pronghorn herd grazing ten yards off the shoulder—didn't even look up.
Lander City Park lets touring cyclists camp free by the creek. Met a retired teacher riding westbound on a 1986 Miyata.`,
        },
      ],
    },
    {
      id: "day-08",
      day_number: 8,
      date: "2025-07-15",
      date_display: "July 15, 2025",
      title: "High Point: Hoosier Pass at 11,542 Feet",
      location: "Rawlins, WY → Tribune, KS",
      state: "CO",
      source: "recorded",
      gpx_file: "day-08.gpx",
      camp: "Town Park Pavilion",
      weather: "49°F at pass · Afternoon thunderheads",
      summary:
        "Thin alpine air at the highest point of the entire tour, followed by an exhilarating plunge down the Arkansas River valley toward the plains.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-08-hoosier.jpg",
            alt: "High alpine summit at Hoosier Pass in Colorado",
            caption: "11,542 ft — Thin air, bright sun, and forty miles of downhill waiting.",
          },
        },
        {
          type: "pullquote",
          text: "Every ounce of peanut butter, spare spokes, and damp socks makes its presence known above eleven thousand feet.",
        },
        {
          type: "prose",
          text: "Dropped out of the Rockies as fast as the rim brakes would safely allow. By the time the eastern plains opened up past Pueblo, the air felt twice as thick—like breathing underwater.",
        },
      ],
    },
    {
      id: "day-09",
      day_number: 9,
      date: "2025-07-23",
      date_display: "July 23, 2025",
      title: "The Sky Takes Over in Kansas",
      location: "Tribune → Pittsburg, KS",
      state: "KS",
      source: "recorded",
      gpx_file: "day-09.gpx",
      camp: "Newton Bike Hostel",
      weather: "93°F · 22 mph SSW wind",
      summary:
        "Endless horizons, white grain elevators spacing out the miles like lighthouses, and a glorious late-afternoon tailwind.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-09-kansas.jpg",
            alt: "Wide golden horizon across the Kansas plains under a towering sky",
            caption: "Eighty percent sky, twenty percent wheat and asphalt.",
          },
        },
        {
          type: "handwriting",
          pages: [
            {
              raw_file: "day-09-plains-p1.png",
              alt: "Handwritten Supernote journal page 1 about riding across Kansas",
              page_label: "Supernote · Page 1 of 2",
              transcript:
                "Day 09 (1/2) — The Kansas Horizon. People warn you Kansas is boring. They are half right and completely wrong. Yes, the road is a ruler aimed east for 60 miles. But the sky becomes 80% of your field of view. You can watch a thunderhead build forty miles away for two whole hours before you smell rain.",
            },
            {
              raw_file: "day-09-plains-p2.png",
              alt: "Handwritten Supernote journal page 2 about Kansas grain elevators and tailwinds",
              page_label: "Supernote · Page 2 of 2",
              transcript:
                "Day 09 (2/2) — Grain Elevators. Every twelve miles a white concrete cathedral rises out of the wheat — next town, next spigot, next shade tree. Tailwind finally kicked in after 4 PM. Held 19 mph effortless with sixty pounds of gear.",
            },
          ],
        },
      ],
    },
    {
      id: "day-10",
      day_number: 10,
      date: "2025-08-01",
      date_display: "August 1, 2025",
      title: "Ozark Rollers & Country-Store Sodas",
      location: "Pittsburg, KS → Southern Illinois",
      state: "MO",
      source: "recorded",
      gpx_file: "day-10.gpx",
      camp: "Farmington Jailhouse Hostel",
      weather: "89°F · Humid, lush green canopy",
      summary:
        "Trading steady mountain passes for relentless punchy 14% Ozark rollers, shaded creek crossings, and cold ginger ale at tiny crossroads stores.",
      blocks: [
        {
          type: "photo_grid",
          columns: 2,
          images: [
            {
              raw_file: "day-10-ozarks-a.jpg",
              alt: "Steep green rolling hills of the Missouri Ozarks",
              caption: "Short, steep, and nonstop—harder on the knees than Colorado.",
            },
            {
              raw_file: "day-10-ozarks-b.jpg",
              alt: "Warm afternoon light outside a rural crossroads store",
              caption: "Porch shade and two ice-cold bottles of ginger ale.",
            },
          ],
        },
        {
          type: "audio",
          audio: {
            raw_file: "day-10-ozarks.wav",
            title: "Voice Memo — Porch Break in Eminence, MO",
            transcript:
              "Sitting on the wooden porch of a general store with a bag of ice tucked under my helmet. The Rockies were long four-hour grinds, but Missouri is twenty-five miniature walls back to back. Still, the trees smell incredible and every single person in town asks where I started.",
          },
        },
        {
          type: "phone_note",
          heading: "MISSISSIPPI CROSSING",
          timestamp: "2025-08-01 18:05 CDT",
          text: `Crossed the Mississippi into Illinois right before golden hour.
Felt like turning the final chapter of a very thick book.`,
        },
      ],
    },
    {
      id: "day-11",
      day_number: 11,
      date: "2025-08-10",
      date_display: "August 10, 2025",
      title: "Cicadas & the Blue Ridge Haze",
      location: "Southern IL → Blue Ridge, VA",
      state: "VA",
      source: "recorded",
      gpx_file: "day-11.gpx",
      camp: "Blue Ridge Overlook Meadow",
      weather: "84°F · Thick Appalachian haze",
      summary:
        "Through Kentucky limestone hollows and up the final real mountain barrier of the Appalachians.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-11-blueridge.jpg",
            alt: "Layered blue ridges of the Appalachian Mountains in Virginia",
            caption: "Blue Ridge layers fading into August humidity.",
          },
        },
        {
          type: "handwriting",
          pages: [
            {
              raw_file: "day-11-ridge.png",
              alt: "Handwritten Supernote entry about climbing the Blue Ridge in August",
              page_label: "Supernote · Appalachian Ridge",
              transcript:
                "Day 11 — Blue Ridge Haze. Humid air sticks to your forearms like warm velvet. Cicadas louder than the freehub. Climbed out of the Shenandoah valley in low gear, smelling wet oak leaves and woodsmoke. Almost there — can taste the tidewater now.",
            },
          ],
        },
      ],
    },
    {
      id: "day-12",
      day_number: 12,
      date: "2025-08-18",
      date_display: "August 18, 2025",
      title: "Front Wheel in the Atlantic",
      location: "Blue Ridge → Yorktown, VA",
      state: "VA",
      source: "recorded",
      gpx_file: "day-12.gpx",
      camp: "Yorktown Beach",
      weather: "82°F · Sea breeze, golden late sun",
      summary:
        "Rolling off Afton Mountain through Virginia Piedmont lanes down to the sandy tidewater shore of Yorktown.",
      blocks: [
        {
          type: "photo",
          layout: "wide",
          image: {
            raw_file: "day-12-yorktown.jpg",
            alt: "Warm golden light over the Chesapeake Bay shoreline at Yorktown",
            caption: "Yorktown Beach — coast to coast complete.",
          },
        },
        {
          type: "handwriting",
          pages: [
            {
              raw_file: "day-12-finish.png",
              alt: "Final handwritten Supernote journal entry from Yorktown with a wave sketch",
              page_label: "Supernote · Final Page",
              transcript:
                "Day 12 — Yorktown Monument. Rolled down to the sandy beach below the bluff and pushed the front wheel into the Chesapeake Bay. The bike looks dust-caked and impossibly small next to the ocean. Strange how quickly a whole continent fits inside a pair of tires.",
            },
          ],
        },
        {
          type: "field_note",
          label: "Archive Note",
          text: "This chronicle is currently running on synthetic sample fixtures. Replace the inputs in tools/tour-pipeline/ with your real RideWithGPS .gpx files, traced early GeoJSON, photos, and Supernote exports, then re-run the pipeline.",
        },
      ],
    },
  ];

  writeFileSync(
    path.join(FIXTURES_DIR, "days.json"),
    JSON.stringify(rawDays, null, 2) + "\n"
  );

  const pipelineConfig = {
    meta: {
      title: "Coast to Coast by Bicycle",
      subtitle: "Field Dossier & Hypermedia Route Chronicle",
      route_name: "Astoria, OR → Yorktown, VA",
      date_range: "Summer 2025 (Sample Fixtures)",
      media_base_url: "./media",
      intro:
        "A traversable field archive of a cross-country bicycle tour—combining simplified GPS tracks, retroactively traced early trail miles, transparent Supernote ink pages, phone logs, and roadside photographs.",
    },
    inputs: {
      reconstructed_geojson: "raw/reconstructed-early.geojson",
      gpx_dir: "raw/gpx",
      photos_dir: "raw/photos",
      supernote_dir: "raw/supernote",
      audio_dir: "raw/audio",
      days_manifest: "days.json",
    },
    outputs: {
      route_geojson: "static/tour/data/route.geojson",
      chronicle_json: "data/tour/chronicle.json",
      svg_map: "templates/partials/tour-map.svg",
      media_out_dir: "static/tour/media",
    },
    simplify_tolerance_deg: 0.0008,
    force_media: true,
  };

  const configPath = path.join(FIXTURES_DIR, "pipeline.config.json");
  writeFileSync(configPath, JSON.stringify(pipelineConfig, null, 2) + "\n");

  console.log("[fixtures] Running full tour-pipeline against generated fixtures...");
  runPipeline(configPath);
}

main();
