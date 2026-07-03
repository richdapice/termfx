#!/usr/bin/env node
// fireplace — a tiny, dependency-free terminal fire, via the classic "Doom fire".
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid of
// cells; a frame-differ emits ANSI escapes only for cells that changed. A heat
// buffer is seeded hot along the bottom (the ember bed) and each frame its warmth
// propagates upward with random decay, so the flames flicker and lean. No libs.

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
  process.stdout.write(`fireplace — a warm terminal fire (Doom-fire algorithm)

Usage: fireplace [options]

Options:
  --cool <f>         decay strength; higher = shorter flames    (default: 3)
  --height <f>       fraction of the screen the fire occupies    (default: 1)
  --ascii            256-color density ramp instead of truecolor
  --fps <n>          frames per second                           (default: 12)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time — the fire reflows.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('fireplace 1.0.0\n');
  process.exit(0);
}

const COOL = Math.max(0, parseFloat(opt(['--cool'], '3')) || 0);
const HEIGHT = Math.min(1, Math.max(0.1, parseFloat(opt(['--height'], '1')) || 1));
const ASCII = has('--ascii');
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '12'), 10) || 12));
const TICK_MS = Math.round(1000 / FPS);

// Truecolor packs two vertical heat samples per character row with the upper
// half-block `▀` (fg = top pixel, bg = bottom pixel); ascii uses one per row.
const PIX = ASCII ? 1 : 2;
const MAX = 100; // heat resolution — plenty for a smooth gradient

// --- fire palette: black → dark red → red → orange → yellow → white ---------
// Interpolated once into per-heat lookup tables so the hot inner loop only
// indexes; it never recomputes a color.
const STOPS = [
  [0.00, [0, 0, 0]],
  [0.14, [28, 0, 0]],
  [0.33, [120, 10, 0]],
  [0.52, [190, 35, 0]],
  [0.70, [235, 110, 0]],
  [0.86, [248, 190, 45]],
  [1.00, [255, 246, 214]],
];

function heatColor(t) {
  for (let i = 1; i < STOPS.length; i++) {
    if (t <= STOPS[i][0]) {
      const [t0, c0] = STOPS[i - 1];
      const [t1, c1] = STOPS[i];
      const f = (t - t0) / (t1 - t0 || 1);
      return [
        Math.round(c0[0] + (c1[0] - c0[0]) * f),
        Math.round(c0[1] + (c1[1] - c0[1]) * f),
        Math.round(c0[2] + (c1[2] - c0[2]) * f),
      ];
    }
  }
  return STOPS[STOPS.length - 1][1];
}

// nearest xterm-256 color (6×6×6 cube) — for the --ascii fallback
const to256 = (r, g, b) =>
  16 + 36 * Math.round((r / 255) * 5) + 6 * Math.round((g / 255) * 5) + Math.round((b / 255) * 5);

const RAMP = ' .:-=+*#%@';
const TC_FG = [], TC_BG = [], A_FG = [], A_CH = [];
for (let h = 0; h <= MAX; h++) {
  const [r, g, b] = heatColor(h / MAX);
  TC_FG[h] = `\x1b[38;2;${r};${g};${b}m`;
  TC_BG[h] = `\x1b[48;2;${r};${g};${b}m`;
  A_FG[h] = `\x1b[38;5;${to256(r, g, b)}m`;
  A_CH[h] = RAMP[Math.min(RAMP.length - 1, Math.floor((h / MAX) * RAMP.length))];
}
const BG_DEFAULT = '\x1b[49m'; // ascii cells sit on the terminal's own background

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- heat buffer: FW × FH integers, seeded hot along the bottom -------------
const makeHeat = (w, h) => Array.from({ length: h }, () => new Uint8Array(w));

let heat = null, FW = 0, FH = 0;
function resetFire(w, h) {
  FW = w;
  FH = h * PIX;
  heat = makeHeat(FW, FH);
}

// Propagate warmth upward: each pixel takes the one below MINUS a little random
// decay, occasionally sampling a horizontal neighbor instead so the flames lean
// and dance. Higher COOL means more decay per row, so flames burn out lower.
function stepFire() {
  for (let x = 0; x < FW; x++) heat[FH - 1][x] = MAX; // re-seed the ember bed
  const topActive = FH - Math.round(FH * HEIGHT); // rows above stay cold (black)
  for (let y = FH - 2; y >= topActive; y--) {
    const below = heat[y + 1];
    const dst = heat[y];
    for (let x = 0; x < FW; x++) {
      const drift = Math.random() < 0.4 ? (Math.random() < 0.5 ? -1 : 1) : 0;
      let sx = x + drift;
      if (sx < 0) sx = 0; else if (sx >= FW) sx = FW - 1;
      const v = below[sx] - Math.floor(Math.random() * (COOL + 1));
      dst[x] = v > 0 ? v : 0;
    }
  }
}

// --- scene: turn the heat buffer into a grid of cells -----------------------
function buildScene(w, h) {
  const g = Array.from({ length: h }, () => new Array(w));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (ASCII) {
        const hv = heat[y][x];
        g[y][x] = { ch: A_CH[hv], fg: A_FG[hv], bg: BG_DEFAULT };
      } else {
        const hi = heat[2 * y][x];     // top pixel → foreground of `▀`
        const lo = heat[2 * y + 1][x]; // bottom pixel → background of `▀`
        g[y][x] = { ch: '▀', fg: TC_FG[hi], bg: TC_BG[lo] };
      }
    }
  }
  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
function render(prev, next) {
  let buf = '';
  let curFg = null, curBg = null;
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const a = prev?.[y]?.[x];
      const b = next[y][x];
      if (a && a.ch === b.ch && a.fg === b.fg && a.bg === b.bg) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      if (curFg !== b.fg) { buf += b.fg; curFg = b.fg; }
      if (curBg !== b.bg) { buf += b.bg; curBg = b.bg; }
      buf += b.ch;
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
    resetFire(w, h);
    prev = null;
  }
  stepFire();
  const next = buildScene(w, h);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l\x1b[?7l'); // hide cursor, disable autowrap (a full-bg screen must not scroll)
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?7h\x1b[?25h\x1b[2J\x1b[H'); // restore wrap + cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
