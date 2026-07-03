#!/usr/bin/env node
// testcard — SMPTE-style color-bars test pattern in the terminal.
// Same technique as its siblings `nightsky` / `tvstatic`: each frame is a grid
// of cells (here each carries a 24-bit background color); a frame-differ emits
// ANSI escapes only for cells that changed. The pattern is static, so after the
// first frame nothing is emitted until you resize (or enable --noise). No libs.

// --- args -------------------------------------------------------------------
const argv = process.argv.slice(2);
const has = (...names) => names.some((n) => argv.includes(n));
function opt(names, fallback) {
  for (const n of names) {
    const i = argv.indexOf(n);
    if (i !== -1 && i + 1 < argv.length) return argv[i + 1];
  }
  return fallback;
}

if (has('-h', '--help')) {
  process.stdout.write(`testcard — SMPTE color-bars test pattern

Usage: testcard [options]

Options:
  --noise <f>        add faint signal noise, 0..1 (animates)   (default: 0)
  --scanlines        darken every other row for a CRT feel
  --fps <n>          frames per second (only matters with --noise) (default: 8)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time — the card reflows.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('testcard 1.0.0\n');
  process.exit(0);
}

const NOISE = Math.min(1, Math.max(0, parseFloat(opt(['--noise'], '0')) || 0));
const SCANLINES = has('--scanlines');
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '8'), 10) || 8));
const TICK_MS = NOISE > 0 ? Math.round(1000 / FPS) : 250; // idle tick just catches resizes

// --- palette (SMPTE-style, tuned to read vivid on screen) -------------------
// Top: the seven 75%-style bars, left→right.
const TOP = [
  [192, 192, 192], // gray
  [201, 201, 0],   // yellow
  [0, 201, 201],   // cyan
  [0, 193, 0],     // green
  [201, 0, 201],   // magenta
  [201, 0, 0],     // red
  [0, 0, 201],     // blue
];
// Reverse ("chroma") strip beneath each top bar.
const MID = [
  [0, 0, 201],     // blue
  [19, 19, 19],    // black
  [201, 0, 201],   // magenta
  [19, 19, 19],    // black
  [0, 201, 201],   // cyan
  [19, 19, 19],    // black
  [192, 192, 192], // gray
];
const BLACK = [12, 12, 12];

// Bottom PLUGE row, as horizontal segments across the width (fraction, color).
const BOTTOM = [
  [0.155, [0, 26, 74]],     // -I  (dark navy)
  [0.320, [235, 235, 235]], // white
  [0.485, [24, 18, 84]],    // +Q  (purple-navy)
  [0.780, BLACK],
  [0.862, [150, 150, 150]], // light-gray patch
  [1.001, BLACK],
];

function bottomColor(f) {
  for (const [edge, color] of BOTTOM) if (f < edge) return color;
  return BLACK;
}

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each screen position is a background color -----------------
const makeGrid = (w, h) =>
  Array.from({ length: h }, () => Array.from({ length: w }, () => BLACK));

// --- scene: the static bar pattern (+ optional noise) -----------------------
const TOP_END = 0.62; // fraction of height: color bars
const MID_END = 0.72; // fraction of height: reverse strip; rest is the pluge row

const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));

function jitter(c) {
  if (NOISE === 0 || Math.random() >= NOISE) return c;
  const d = Math.random() * 80 - 40; // ±40 per-cell brightness flicker
  return [clamp(c[0] + d), clamp(c[1] + d), clamp(c[2] + d)];
}

function buildScene(w, h) {
  const g = makeGrid(w, h);
  for (let y = 0; y < h; y++) {
    const zone = y / h;
    const dark = SCANLINES && y % 2 === 1;
    for (let x = 0; x < w; x++) {
      const bar = Math.min(6, Math.floor((x * 7) / w));
      let c = zone < TOP_END ? TOP[bar] : zone < MID_END ? MID[bar] : bottomColor(x / w);
      if (dark) c = [Math.round(c[0] * 0.7), Math.round(c[1] * 0.7), Math.round(c[2] * 0.7)];
      g[y][x] = jitter(c);
    }
  }
  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
const bgCode = (c) => `\x1b[48;2;${c[0]};${c[1]};${c[2]}m`;
const same = (a, b) => a && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

function render(prev, next) {
  let buf = '';
  let curBg = null;
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const b = next[y][x];
      if (same(prev?.[y]?.[x], b)) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      if (!same(curBg, b)) { buf += bgCode(b); curBg = b; }
      buf += ' ';
      cx += 1;
    }
  }
  if (buf) out(buf + '\x1b[0m');
}

// --- driver -----------------------------------------------------------------
let prev = null;

function frame() {
  const w = cols(), h = rows();
  if (!prev || prev.length !== h || prev[0].length !== w) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    prev = null;
  }
  const next = buildScene(w, h);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l\x1b[?7l'); // hide cursor, disable autowrap (so a full-bg screen won't scroll)
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?7h\x1b[?25h\x1b[2J\x1b[H'); // restore wrap + cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
