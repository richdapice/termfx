#!/usr/bin/env node
// nightsky — a tiny, dependency-free terminal night-sky animation.
// Each frame is a grid of styled cells (moon/stars/meteors computed from the
// current time); a frame-differ emits ANSI escapes for ONLY the cells that
// changed, so it redraws without flicker and without any rendering library.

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
  process.stdout.write(`nightsky — a calm terminal night sky (stars + meteors)

Usage: nightsky [options]

Options:
  --meteors <n>      number of meteors on screen        (default: 3)
  --density <f>      star density, fraction of cells     (default: 0.05)
  --fps <n>          frames per second                   (default: 10)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('nightsky 1.0.0\n');
  process.exit(0);
}

const METEOR_COUNT = Math.max(0, parseInt(opt(['--meteors'], '3'), 10) || 0);
const STAR_DENSITY = Math.max(0, parseFloat(opt(['--density'], '0.05')) || 0);
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '10'), 10) || 10));
const TICK_MS = Math.round(1000 / FPS);

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each screen position is { ch, style } ----------------------
// style: 0 = dim, 1 = normal, 2 = bold
const blank = () => ({ ch: ' ', style: 1 });

function makeGrid(w, h) {
  return Array.from({ length: h }, () => Array.from({ length: w }, blank));
}

function put(grid, x, y, ch, style = 1) {
  if (y >= 0 && y < grid.length && x >= 0 && x < grid[0].length) {
    grid[y][x] = { ch, style };
  }
}

// --- scene: a pure function of `now` ----------------------------------------
// Deterministic pseudo-random so the starfield is stable between frames.
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

function buildScene(w, h, now, stars, meteors) {
  const g = makeGrid(w, h);

  // twinkling stars: brightness cycles on a per-star phase
  for (const st of stars) {
    const phase = Math.sin(now / 600 + st.twinkle);
    const style = phase > 0.6 ? 2 : phase > -0.3 ? 1 : 0;
    put(g, st.x, st.y, phase > 0.6 ? '✦' : '·', style);
  }

  // meteors: 45° down-right streak. slope 1 means each tail cell is exactly one
  // row up + one col left of the next, so the '╲' glyphs tile into one continuous
  // line instead of reading as scattered dots.
  const TAIL_LEN = 6;
  for (const m of meteors) {
    const t = ((now - m.start) / 1000) * m.speed;
    if (t < 0) continue; // hasn't launched yet — don't compute a phantom position
    const hx = Math.round(m.x0 + t);
    const hy = Math.round(m.y0 + t);
    // recycle once the entire tail has left the screen — relaunch from a fresh
    // random column at the top so meteors cover the whole width, not just one corner
    if (hx - TAIL_LEN >= w || hy - TAIL_LEN >= h) { launchMeteor(m, w, h, now); continue; }
    for (let i = 0; i < TAIL_LEN; i++) {
      const ch = i === 0 ? '✦' : '╲';            // bright head, diagonal body
      const style = i === 0 ? 2 : i < 3 ? 1 : 0; // head bold, then fade to dim
      put(g, hx - i, hy - i, ch, style);
    }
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
let stars = [], meteors = [];

// Launch a meteor from a random column at the top. x0 spans [-h, w] so that, as
// the 45° streak falls `h` rows, its head can land anywhere across the full width.
function launchMeteor(m, w, h, now) {
  m.x0 = Math.floor(Math.random() * (w + h)) - h;
  m.y0 = -2; // start just above the top edge
  m.speed = 16 + Math.random() * 16;
  m.start = now + 300 + Math.random() * 2500; // staggered relaunch
}

function seedField(w, h, now) {
  const r = rng(1234);
  stars = Array.from({ length: Math.floor(w * h * STAR_DENSITY) }, () => ({
    x: Math.floor(r() * w), y: Math.floor(r() * (h - 3)), twinkle: r() * 10,
  }));
  meteors = Array.from({ length: METEOR_COUNT }, () => {
    const m = {};
    launchMeteor(m, w, h, now);
    return m;
  });
}

function frame() {
  const w = cols(), h = rows();
  if (!prev || prev.length !== h || prev[0].length !== w) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    seedField(w, h, Date.now());
    prev = null;
  }
  const next = buildScene(w, h, Date.now(), stars, meteors);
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
