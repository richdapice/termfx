#!/usr/bin/env node
// rain — rain running down a dark window pane at night, in the terminal.
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid
// of cells (here { ch, fg, bg } in 256-color) and a frame-differ emits ANSI
// escapes only for cells that changed. Drops are vertical streaks that slide
// down the glass leaving a fading trail; an occasional lightning flash brightens
// the whole pane. No dependencies, no rendering library.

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
  process.stdout.write(`rain — rain running down a window pane at night

Usage: rain [options]

Options:
  --density <f>      drops per column, roughly 0..1        (default: 0.4)
  --wind <f>         streak slant per row, can be negative (default: 0.15)
  --lightning <n>    flashes per minute, 0 disables        (default: 6)
  --fps <n>          frames per second                     (default: 20)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time — the pane reflows.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('rain 1.0.0\n');
  process.exit(0);
}

const DENSITY = Math.max(0, parseFloat(opt(['--density'], '0.4')) || 0);
const WIND = parseFloat(opt(['--wind'], '0.15')) || 0; // cols of drift per row fallen
const LIGHTNING = Math.max(0, parseFloat(opt(['--lightning'], '6')) || 0);
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '20'), 10) || 20));
const TICK_MS = Math.round(1000 / FPS);

// --- palette (256-color, cool blues rising to near-white) -------------------
// Dark→bright ramp used for the streaks: the head sits near the top of the
// ramp, the trail fades down toward the dim end. A lightning flash pushes the
// whole scene a few steps up this ramp.
const RAMP = [17, 18, 19, 20, 25, 26, 32, 39, 45, 51, 81, 117, 159, 195, 231];
const HEAD = 11;                 // ramp index of the brightest (head) cell
const TAIL = 3;                  // ramp index the trail decays toward
const PANE = 233;                // dark glass background
const clampIdx = (i) => (i < 0 ? 0 : i >= RAMP.length ? RAMP.length - 1 : i);

// Whole-pane brightening during a flash: bg lifts, fog speckle glimmers.
const paneBg = (flash) =>
  flash > 0.7 ? 239 : flash > 0.4 ? 236 : flash > 0.15 ? 234 : PANE;
const fogFg = (flash) => (flash > 0.4 ? 240 : flash > 0.15 ? 238 : 236);

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each screen position is { ch, fg, bg } (256-color) ---------
const makeGrid = (w, h, bg) =>
  Array.from({ length: h }, () =>
    Array.from({ length: w }, () => ({ ch: ' ', fg: bg, bg })));

function put(grid, x, y, ch, fg, bg) {
  if (y >= 0 && y < grid.length && x >= 0 && x < grid[0].length) {
    grid[y][x] = { ch, fg, bg };
  }
}

// --- scene ------------------------------------------------------------------
// Trail glyphs thin out from a solid head to a sparse, dotted tail.
function dropChar(i, len) {
  if (i === 0) return '│';
  const f = i / len;
  return f < 0.45 ? '│' : f < 0.75 ? '╎' : f < 0.92 ? '┊' : '·';
}

function buildScene(w, h, now, drops, fog, flash) {
  const bg = paneBg(flash);
  const g = makeGrid(w, h, bg);
  const boost = Math.round(flash * 3);

  // faint "fogged glass" speckle — static so it reads as texture, not motion
  const ffg = fogFg(flash);
  for (const s of fog) put(g, s.x, s.y, s.ch, ffg, bg);

  // streaks: head position falls from a per-drop start time (see respawn).
  for (const d of drops) {
    const t = ((now - d.start) / 1000) * d.speed;
    if (t < 0) continue; // hasn't started sliding yet
    const hy = Math.round(d.y0 + t);
    if (hy - d.len >= h) { respawn(d, w, h, now); continue; } // fully past bottom
    const step = (HEAD - TAIL) / Math.max(1, d.len - 1);
    for (let i = 0; i <= d.len; i++) {
      // each trail row sits where the head was i rows ago, so wind slants the
      // whole streak as one line rather than smearing it
      const x = Math.round(d.x0 + WIND * (hy - i - d.y0));
      const idx = clampIdx(Math.round(HEAD - i * step) + boost);
      put(g, x, hy - i, dropChar(i, d.len), RAMP[idx], bg);
    }
  }

  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
const same = (a, b) => a && a.ch === b.ch && a.fg === b.fg && a.bg === b.bg;

function render(prev, next) {
  let buf = '';
  let curFg = null, curBg = null;
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const b = next[y][x];
      if (same(prev?.[y]?.[x], b)) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      if (curFg !== b.fg) { buf += `\x1b[38;5;${b.fg}m`; curFg = b.fg; }
      if (curBg !== b.bg) { buf += `\x1b[48;5;${b.bg}m`; curBg = b.bg; }
      buf += b.ch;
      cx += 1;
    }
  }
  if (buf) out(buf + '\x1b[0m');
}

// --- driver -----------------------------------------------------------------
let prev = null;
let drops = [], fog = [];
let flash = 0; // current lightning intensity, decays each frame

// Deterministic rng for the static fog field (stable between frames).
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

// Respawn a drop at a fresh column/time. The x span is widened by the slant so
// heads still land across the full width when there's wind.
function respawn(d, w, h, now) {
  const slant = Math.abs(WIND) * h;
  d.x0 = Math.floor(Math.random() * (w + 2 * slant)) - slant;
  d.y0 = -Math.random() * 6 - 1;         // start just above the top edge
  d.speed = 8 + Math.random() * 22;      // rows/sec — drops vary in speed
  d.len = 3 + Math.floor(Math.random() * 10); // and in length
  d.start = now + Math.random() * 1500;  // staggered so they don't fall in sync
}

function seedField(w, h, now) {
  const r = rng(9973);
  const count = Math.max(1, Math.round(w * DENSITY));
  drops = Array.from({ length: count }, () => {
    const d = {};
    respawn(d, w, h, now);
    d.start = now - Math.random() * 2000; // some are already mid-fall on start
    return d;
  });
  const specks = ['`', '.', '·', ':', '\''];
  fog = Array.from({ length: Math.floor(w * h * 0.05) }, () => ({
    x: Math.floor(r() * w), y: Math.floor(r() * h), ch: specks[Math.floor(r() * specks.length)],
  }));
}

function frame() {
  const w = cols(), h = rows();
  if (!prev || prev.length !== h || prev[0].length !== w) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    seedField(w, h, Date.now());
    prev = null;
  }
  // lightning: decay the previous flash, then maybe strike. A strike jumps to
  // full brightness and fades over a handful of frames (a quick bright flicker).
  flash *= 0.72;
  if (flash < 0.02) flash = 0;
  if (LIGHTNING > 0 && Math.random() < LIGHTNING / (60 * FPS)) flash = 1;

  const next = buildScene(w, h, Date.now(), drops, fog, flash);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l\x1b[?7l'); // hide cursor, disable autowrap (full-bg row won't scroll)
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?7h\x1b[?25h\x1b[2J\x1b[H'); // restore wrap + cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
