#!/usr/bin/env node
// flowfield — particles advected by a smooth, evolving vector field.
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid
// of cells (here each carries a glyph + 24-bit foreground color); a frame-differ
// emits ANSI escapes for ONLY the cells that changed. Particles ride a noise
// field and deposit brightness into a per-cell buffer that fades every frame, so
// the flow reads as glowing ribbons that we can diff cheaply. No libraries.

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
  process.stdout.write(`flowfield — particles flowing through an evolving vector field

Usage: flowfield [options]

Options:
  --particles <n>    number of particles          (default: scales with size)
  --scale <f>        field zoom, smaller = broader swirls   (default: 0.06)
  --speed <f>        evolution + advection rate             (default: 1)
  --fps <n>          frames per second                      (default: 30)
  --mono             single-hue / grayscale look
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('flowfield 1.0.0\n');
  process.exit(0);
}

// null means "auto" — chosen from the terminal area once we know its size.
const PARTICLES_ARG = opt(['--particles'], null);
const SCALE = Math.max(0.005, parseFloat(opt(['--scale'], '0.06')) || 0.06);
const SPEED = Math.max(0.05, parseFloat(opt(['--speed'], '1')) || 1);
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '30'), 10) || 30));
const MONO = has('--mono');
const TICK_MS = Math.round(1000 / FPS);

// How fast a cell's deposited brightness fades — lower means shorter trails.
const DECAY = 0.86;
// Below this a cell is treated as empty (blank space), so quiet areas stop
// churning in the diff instead of flickering near-black glyphs.
const THRESHOLD = 0.07;
// Density ramp: dim trails use sparse glyphs, bright cores use solid ones.
const RAMP = ' .:-=+*#%@';

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- the field: layered sines give a curl-like angle that is smooth in space
// (nearby particles flow together) and morphs as `t` advances -----------------
function fieldAngle(x, y, t) {
  const s = SCALE;
  // Terminal cells are ~twice as tall as wide; stretch y so swirls look round.
  const yy = y * 2;
  const n =
    Math.sin(x * s + t) +
    Math.cos(yy * s * 1.3 - t * 0.7) +
    Math.sin((x + yy) * s * 0.6 + t * 0.5) * 0.7 +
    Math.cos((x - yy) * s * 0.9 - t * 0.3) * 0.5;
  return n * Math.PI;
}

// --- cell model: each screen position is { ch, c: [r,g,b] } ------------------
const BLACK = [0, 0, 0];
const blank = () => ({ ch: ' ', c: BLACK });
const makeGrid = (w, h) =>
  Array.from({ length: h }, () => Array.from({ length: w }, blank));

// HSV → RGB with s,v in 0..1; used to paint hue-by-angle rainbows.
function hsv(h, s, v) {
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s), q = v * (1 - f * s), u = v * (1 - (1 - f) * s);
  const [r, g, b] = [
    [v, u, p], [q, v, p], [p, v, u], [p, q, v], [u, p, v], [v, p, q],
  ][i % 6];
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

// --- driver state -----------------------------------------------------------
let prev = null;
let particles = [];
let bright = null; // Float32 brightness buffer, one entry per cell
let hue = null;    // Float32 hue buffer (0..1), the field angle where deposited
let gw = 0, gh = 0;

function spawn(p, w, h) {
  p.x = Math.random() * w;
  p.y = Math.random() * h;
  // Randomised lifespan so particles don't all pool in the field's sinks; they
  // recycle to fresh positions and keep the whole screen alive.
  p.life = 40 + Math.floor(Math.random() * 160);
}

function seedField(w, h) {
  gw = w; gh = h;
  bright = new Float32Array(w * h);
  hue = new Float32Array(w * h);
  const count = PARTICLES_ARG
    ? Math.max(1, parseInt(PARTICLES_ARG, 10) || 1)
    : Math.round(w * h * 0.6);
  particles = Array.from({ length: count }, () => {
    const p = {};
    spawn(p, w, h);
    return p;
  });
}

function step(w, h, t) {
  // Fade every cell a little before this frame's particles re-deposit.
  for (let i = 0; i < bright.length; i++) bright[i] *= DECAY;

  const adv = 0.6 * SPEED; // cells travelled per frame
  for (const p of particles) {
    const a = fieldAngle(p.x, p.y, t);
    p.x += Math.cos(a) * adv;
    p.y += Math.sin(a) * adv * 0.5; // halve vertical step for the cell aspect
    if (--p.life <= 0 || p.x < 0 || p.x >= w || p.y < 0 || p.y >= h) {
      spawn(p, w, h);
      continue;
    }
    const ix = p.x | 0, iy = p.y | 0;
    const idx = iy * w + ix;
    bright[idx] = Math.min(1, bright[idx] + 0.5);
    hue[idx] = ((a / (Math.PI * 2)) % 1 + 1) % 1; // wrap into 0..1
  }
}

function buildScene(w, h) {
  const g = makeGrid(w, h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const b = bright[y * w + x];
      if (b < THRESHOLD) continue; // leave blank
      const ch = RAMP[Math.min(RAMP.length - 1, Math.floor(b * RAMP.length))];
      const v = 0.25 + b * 0.75; // keep dim trails visible, bright cores hot
      g[y][x] = { ch, c: MONO ? hsv(0, 0, v) : hsv(hue[y * w + x], 0.85, v) };
    }
  }
  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
const fg = (c) => `\x1b[38;2;${c[0]};${c[1]};${c[2]}m`;
const same = (a, b) => a && a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

function render(prev, next) {
  let buf = '';
  let curFg = null;
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const a = prev?.[y]?.[x];
      const b = next[y][x];
      if (a && a.ch === b.ch && same(a.c, b.c)) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      // Skip the color escape for blanks — a space shows no fg, so churning
      // its color would only bloat the diff.
      if (b.ch !== ' ' && !same(curFg, b.c)) { buf += fg(b.c); curFg = b.c; }
      buf += b.ch;
      cx += 1;
    }
  }
  if (buf) out(buf + '\x1b[0m');
}

// --- driver -----------------------------------------------------------------
function frame() {
  const w = cols(), h = rows();
  if (!bright || gw !== w || gh !== h) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    seedField(w, h);
    prev = null;
  }
  const t = (Date.now() / 1000) * 0.35 * SPEED;
  step(w, h, t);
  const next = buildScene(w, h);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l\x1b[?7l'); // hide cursor, disable autowrap
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?7h\x1b[?25h\x1b[2J\x1b[H'); // restore wrap + cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
