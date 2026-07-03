#!/usr/bin/env node
// snow — a calm, dependency-free terminal snowfall at night.
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid
// of styled cells; a frame-differ emits ANSI escapes for ONLY the cells that
// changed, so it redraws without flicker and without any rendering library.
// Flakes live in depth layers (near = big/bright/fast, far = small/dim/slow) and
// sway on a per-flake sine; landed flakes pile into a snowbank that settles into
// soft mounds over time.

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
  process.stdout.write(`snow — a gentle terminal snowfall at night

Usage: snow [options]

Options:
  --wind <f>         horizontal drift bias, can be negative   (default: 0)
  --density <f>      flake count as a fraction of width       (default: 0.7)
  --no-accumulate    flakes vanish at the bottom, no buildup
  --fps <n>          frames per second (snow looks best slow) (default: 16)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('snow 1.0.0\n');
  process.exit(0);
}

const WIND = parseFloat(opt(['--wind'], '0')) || 0;              // cols/sec, ± bias
const DENSITY = Math.max(0, parseFloat(opt(['--density'], '0.7')) || 0);
const ACCUMULATE = !has('--no-accumulate');
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '16'), 10) || 16));
const TICK_MS = Math.round(1000 / FPS);
const DT = TICK_MS / 1000; // seconds per frame — keeps motion frame-rate independent

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each screen position is { ch, style } ----------------------
// style: 0 = dim (far), 1 = normal (mid), 2 = bold (near / snowbank)
const blank = () => ({ ch: ' ', style: 1 });

function makeGrid(w, h) {
  return Array.from({ length: h }, () => Array.from({ length: w }, blank));
}

function put(grid, x, y, ch, style = 1) {
  if (y >= 0 && y < grid.length && x >= 0 && x < grid[0].length) {
    grid[y][x] = { ch, style };
  }
}

// --- depth layers: 0 = far, 1 = mid, 2 = near -------------------------------
// Near flakes read as closer: bigger glyphs, bold, faster fall, wider sway.
const LAYERS = [
  { chars: ['·'],       style: 0, speed: 2.4, sway: 1.1 }, // far: dim specks
  { chars: ['*'],       style: 1, speed: 4.2, sway: 1.8 }, // mid: normal
  { chars: ['❄', '✻'],  style: 2, speed: 7.0, sway: 2.6 }, // near: bold crystals
];

// --- flakes: stateful, updated each frame -----------------------------------
function spawnFlake(w, aboveTop) {
  const layer = Math.random() < 0.45 ? 0 : Math.random() < 0.7 ? 1 : 2;
  const L = LAYERS[layer];
  return {
    layer,
    ch: L.chars[(Math.random() * L.chars.length) | 0],
    x: Math.random() * w,                       // drifting center column (float)
    y: aboveTop ? -Math.random() * rows() : -1, // stagger initial fall on first seed
    speed: L.speed * (0.8 + Math.random() * 0.4),
    swayAmp: L.sway * (0.7 + Math.random() * 0.6),
    swayFreq: 0.6 + Math.random() * 0.9,        // radians/sec
    phase: Math.random() * Math.PI * 2,
  };
}

// --- scene ------------------------------------------------------------------
function buildScene(w, h, now, flakes, bank) {
  const g = makeGrid(w, h);

  // snowbank first, so falling flakes draw on top of the settled mound
  if (ACCUMULATE) {
    for (let x = 0; x < w; x++) {
      const hgt = bank[x];
      const full = Math.floor(hgt);
      for (let i = 0; i < full; i++) put(g, x, h - 1 - i, '█', 2);
      // soft crest: a partial cell above the last full row hints at the slope
      const frac = hgt - full;
      if (full < h && frac > 0.25) put(g, x, h - 1 - full, frac > 0.6 ? '▓' : '░', 2);
    }
  }

  for (const f of flakes) {
    // horizontal position = drifting center + sway; wind biases the whole column
    const sx = Math.round(f.x + Math.sin(now / 1000 * f.swayFreq + f.phase) * f.swayAmp);
    const sy = Math.round(f.y);
    const L = LAYERS[f.layer];
    put(g, ((sx % w) + w) % w, sy, f.ch, L.style); // wrap sway horizontally
  }

  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
const SGR = { 0: '\x1b[2m', 1: '\x1b[22m\x1b[0m', 2: '\x1b[1m' };

function render(prev, next) {
  let buf = '';
  let curStyle = null;
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const a = prev?.[y]?.[x];
      const b = next[y][x];
      if (a && a.ch === b.ch && a.style === b.style) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      if (curStyle !== b.style) { buf += SGR[b.style]; curStyle = b.style; }
      buf += b.ch;
      cx += 1;
    }
  }
  if (buf) out(buf + '\x1b[0m');
}

// --- driver -----------------------------------------------------------------
let prev = null;
let flakes = [];
let bank = []; // per-column snow height (float rows)

function seedField(w, h) {
  const count = Math.round(w * DENSITY);
  flakes = Array.from({ length: count }, () => spawnFlake(w, true));
  bank = new Array(w).fill(0);
}

// Angle-of-repose settling: shove snow from a tall column toward a shorter
// neighbour so piles relax into soft mounds instead of sharp spikes.
function settle(w, h) {
  for (let x = 0; x < w; x++) {
    const l = x > 0 ? bank[x - 1] : bank[x];
    const r = x < w - 1 ? bank[x + 1] : bank[x];
    if (bank[x] - l > 1.4) { bank[x] -= 0.25; bank[x - 1] += 0.25; }
    else if (bank[x] - r > 1.4) { bank[x] -= 0.25; bank[x + 1] += 0.25; }
  }
}

function step(w, h, now) {
  for (const f of flakes) {
    f.y += f.speed * DT;
    f.x += WIND * DT;
    if (f.x < -2) f.x += w; else if (f.x > w + 2) f.x -= w; // recycle drift off-screen

    const sx = ((Math.round(f.x) % w) + w) % w;
    const ground = h - 1 - bank[sx]; // first free row above this column's pile

    if (ACCUMULATE && f.y >= ground && bank[sx] < h - 2) {
      bank[sx] += 0.5; // near flakes are heavier crystals but keep it simple/even
      Object.assign(f, spawnFlake(w, false));
    } else if (f.y >= h) {
      Object.assign(f, spawnFlake(w, false)); // fell off the bottom (or accumulation off)
    }
  }
  if (ACCUMULATE) settle(w, h);
}

function frame() {
  const w = cols(), h = rows();
  if (!prev || prev.length !== h || prev[0].length !== w) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    seedField(w, h);
    prev = null;
  }
  const now = Date.now();
  step(w, h, now);
  const next = buildScene(w, h, now, flakes, bank);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l'); // hide cursor
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?25h\x1b[2J\x1b[H'); // restore cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
