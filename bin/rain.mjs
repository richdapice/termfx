#!/usr/bin/env node
// rain — rain running down a dark window pane at night, in the terminal.
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid
// of cells ({ ch, fg, bg } in 256-color) and a frame-differ emits ANSI escapes
// only for cells that changed. Drops fall under gravity in three depth layers,
// occasionally merge into heavier streaks, and splash at the sill; wind drifts
// as slow gusts and lightning strikes in a multi-stage flash. No dependencies.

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
  --wind <f>         average streak slant per row          (default: 0.15)
                     (drifts as slow gusts around this)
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
const WIND = parseFloat(opt(['--wind'], '0.15')) || 0; // avg cols of drift per row
const LIGHTNING = Math.max(0, parseFloat(opt(['--lightning'], '6')) || 0);
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '20'), 10) || 20));
const TICK_MS = Math.round(1000 / FPS);

// Wind gusts: the slant sways gently around WIND on two out-of-phase sines so it
// never settles into an obvious loop. Amplitude is small to keep things calm.
const GUST_AMP = 0.1;
const windAt = (now) => {
  const t = now / 1000;
  return WIND + GUST_AMP * (0.7 * Math.sin(t / 7) + 0.3 * Math.sin(t / 3.3 + 1.3));
};
// widest a streak can lean, so respawns still cover the full width under gusts
const maxSlant = (h) => (Math.abs(WIND) + GUST_AMP) * h;

// --- palette (256-color, deep navy rising to cool cyan-white) ---------------
// Streak ramp: tails sit low (dark navy that melts into the glass), heads high
// (pale cyan-white). A lightning flash pushes the whole scene a few steps up.
const RAMP = [17, 18, 19, 24, 25, 31, 38, 45, 51, 87, 123, 159, 195, 231];
const clampIdx = (i) => (i < 0 ? 0 : i >= RAMP.length ? RAMP.length - 1 : i);

// Depth layers: far drops are dim, slow, short; near drops bright, fast, long.
// `prob` is their share of the population; `head`/`tail` index into RAMP.
const LAYERS = [
  { prob: 0.50, head: 4,  tail: 1, sp: [3, 8],   ac: [1, 4],  len: [2, 5]  }, // far
  { prob: 0.35, head: 9,  tail: 2, sp: [7, 13],  ac: [4, 8],  len: [4, 9]  }, // mid
  { prob: 0.15, head: 12, tail: 3, sp: [11, 20], ac: [8, 15], len: [7, 14] }, // near
];
const rand = ([a, b]) => a + Math.random() * (b - a);
const pickLayer = () => {
  const r = Math.random();
  return r < LAYERS[0].prob ? 0 : r < LAYERS[0].prob + LAYERS[1].prob ? 1 : 2;
};

// Glass background: a SMOOTH truecolor gradient — deep night-blue at the top,
// a touch brighter/bluer toward the sill — so the pane fades cleanly instead of
// stepping into visible bands (256-color's blue ramp is too coarse for this).
// Packed into one int so cells still compare with ===. Lightning lifts the whole
// pane toward pale teal via `flash` (0..1).
const clamp8 = (n) => (n < 0 ? 0 : n > 255 ? 255 : Math.round(n));
const rgb = (r, g, b) => (clamp8(r) << 16) | (clamp8(g) << 8) | clamp8(b);
function glassBg(y, h, flash) {
  const f = h <= 1 ? 0 : y / (h - 1); // 0 at the top → 1 at the sill
  let r = 4 + f * 6, g = 6 + f * 10, b = 28 + f * 34;
  if (flash > 0) { r += flash * 45; g += flash * 75; b += flash * 60; }
  return rgb(r, g, b);
}
// Faint fogged-glass speckle: barely above the pane, lifting slightly on a flash.
const fogFg = (flash) => (flash > 0.5 ? 24 : flash > 0.2 ? 19 : 18);

// Lightning envelope: sharp onset, dip, a secondary flicker, then a slow fade.
// Keyframes are (ms since strike, intensity 0..1) — sampled so it's fps-agnostic.
const FLASH_ENV = [[0, 1], [70, 0.3], [130, 0.8], [210, 0.45], [520, 0]];
const FLASH_LAST = FLASH_ENV[FLASH_ENV.length - 1][0];
function flashLevel(ms) {
  if (ms >= FLASH_LAST) return 0;
  for (let i = 1; i < FLASH_ENV.length; i++) {
    if (ms <= FLASH_ENV[i][0]) {
      const [t0, v0] = FLASH_ENV[i - 1], [t1, v1] = FLASH_ENV[i];
      return v0 + (v1 - v0) * ((ms - t0) / (t1 - t0));
    }
  }
  return 0;
}

const SPLASH_MS = 380;

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each screen position is { ch, fg, bg } (256-color) ---------
// Blank cells carry the per-row glass background; drawing over a cell keeps its
// bg (the glass) and only swaps the glyph + fg, so streaks read over the pane.
function makeGrid(w, h, flash) {
  const g = new Array(h);
  for (let y = 0; y < h; y++) {
    const bg = glassBg(y, h, flash);
    const row = new Array(w);
    for (let x = 0; x < w; x++) row[x] = { ch: ' ', fg: 0, bg };
    g[y] = row;
  }
  return g;
}

function put(grid, x, y, ch, fg) {
  if (y >= 0 && y < grid.length && x >= 0 && x < grid[0].length) {
    const c = grid[y][x];
    c.ch = ch;
    c.fg = fg;
  }
}

// --- scene ------------------------------------------------------------------
// Trail glyphs taper from a solid head through progressively lighter verticals
// to a sparse dotted tail, so a streak fades in weight as well as brightness.
function dropGlyph(i, len) {
  if (i === 0) return '│';
  const f = i / len;
  if (f < 0.35) return '│';
  if (f < 0.55) return '╽';
  if (f < 0.72) return '┊';
  if (f < 0.86) return '¦';
  if (f < 0.95) return '⋮';
  return '·';
}

function drawSplash(g, s, now, h, boost) {
  const e = (now - s.start) / SPLASH_MS;
  const y = h - 1;
  const col = clampIdx((s.layer === 2 ? 11 : 9) - Math.floor(e * 6) + boost);
  if (e < 0.3) {
    put(g, s.x, y, '•', RAMP[col]);
  } else if (e < 0.65) {
    put(g, s.x - 1, y, '·', RAMP[col]);
    put(g, s.x + 1, y, '·', RAMP[col]);
  } else {
    put(g, s.x - 1, y, '˙', RAMP[clampIdx(col - 2)]);
    put(g, s.x + 1, y, '˙', RAMP[clampIdx(col - 2)]);
  }
}

function buildScene(w, h, now, windNow, flash, fork) {
  const g = makeGrid(w, h, flash);
  const boost = Math.round(flash * 3);

  // faint fog speckle (static positions → reads as texture, not motion)
  const ffg = fogFg(flash);
  for (const s of fog) put(g, s.x, s.y, s.ch, ffg);

  // lightning fork: a faint jagged bolt, only visible at the bright onset/flicker
  if (fork && flash > 0.45) {
    const fi = clampIdx(RAMP.length - 1 - (flash > 0.7 ? 1 : 3));
    for (const p of fork) put(g, p.x, p.y, p.ch, RAMP[fi]);
  }

  // streaks: heads were positioned in update(); the trail lags the head, each
  // row leaning back by the current wind so the streak slants as one line.
  for (const d of drops) {
    if (d.hy == null) continue;
    const hyR = Math.round(d.hy);
    if (hyR - d.len >= h) continue;
    const step = (d.head - d.tail) / Math.max(1, d.len);
    for (let i = 0; i <= d.len; i++) {
      const ry = hyR - i;
      if (ry < 0 || ry >= h) continue;
      const x = Math.round(d.hx - windNow * i);
      const idx = clampIdx(Math.round(d.head - i * step) + boost);
      put(g, x, ry, dropGlyph(i, d.len), RAMP[idx]);
    }
  }

  // splashes ride the sill row after a head lands
  for (const s of splashes) drawSplash(g, s, now, h, boost);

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
      if (curBg !== b.bg) {
        buf += `\x1b[48;2;${(b.bg >> 16) & 255};${(b.bg >> 8) & 255};${b.bg & 255}m`;
        curBg = b.bg;
      }
      buf += b.ch;
      cx += 1;
    }
  }
  if (buf) out(buf + '\x1b[0m');
}

// --- driver -----------------------------------------------------------------
let prev = null;
let drops = [], fog = [], splashes = [];
let strikeStart = null, fork = null; // active lightning strike (ms) + its bolt

// Deterministic rng for the static fog field (stable between frames).
function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

// Respawn a drop with a fresh layer, column and physics. The x span widens by
// the slant so heads still land across the full width when the wind is gusting.
function respawn(d, w, h, now) {
  const L = LAYERS[(d.layer = pickLayer())];
  const slant = maxSlant(h);
  d.x0 = Math.floor(Math.random() * (w + 2 * slant)) - slant;
  d.y0 = -Math.random() * 6 - 1;   // start just above the top edge
  d.v0 = rand(L.sp);               // initial rows/sec
  d.accel = rand(L.ac);            // gravity: drops accelerate as they fall
  d.len = Math.round(rand(L.len));
  d.head = L.head;
  d.tail = L.tail;
  d.start = now + Math.random() * 1400; // staggered so they don't fall in sync
  d.splashed = false;
  d.hy = null;
}

// Advance heads under gravity, spawn splashes at the sill, and merge overlaps.
function update(w, h, now, windNow) {
  for (const d of drops) {
    const t = (now - d.start) / 1000;
    if (t < 0) { d.hy = null; continue; } // hasn't started sliding yet
    d.hy = d.y0 + d.v0 * t + 0.5 * d.accel * t * t;
    d.hx = d.x0 + windNow * (d.hy - d.y0);
    // a landing head splashes once; far drops are too faint to bother
    if (d.hy >= h - 1 && !d.splashed && d.layer >= 1) {
      splashes.push({ x: Math.round(d.hx), start: now, layer: d.layer });
      d.splashed = true;
    }
    if (d.hy - d.len >= h) respawn(d, w, h, now); // fully past the sill
  }
  mergeDrops(now, w, h);
  splashes = splashes.filter((s) => now - s.start < SPLASH_MS);
}

// When a faster head overtakes another in the same column, it absorbs it into a
// heavier, faster, brighter streak that races on — real window rain: a big drop
// catches a hanging one and clears the track. The absorbed drop respawns.
function mergeDrops(now, w, h) {
  for (let i = 0; i < drops.length; i++) {
    const a = drops[i];
    if (a.hy == null) continue;
    for (let j = i + 1; j < drops.length; j++) {
      const b = drops[j];
      if (b.hy == null) continue;
      if (Math.round(a.hx) !== Math.round(b.hx)) continue;
      if (Math.abs(a.hy - b.hy) > 1.3) continue;
      const lead = a.hy >= b.hy ? a : b; // the lower one keeps falling
      const gone = lead === a ? b : a;
      lead.len = Math.min(16, lead.len + Math.round(gone.len * 0.5) + 1);
      lead.v0 = Math.min(26, lead.v0 + 2);
      lead.accel = Math.min(20, lead.accel + 1.5);
      lead.head = Math.min(RAMP.length - 1, lead.head + 1);
      lead.layer = Math.max(lead.layer, gone.layer);
      respawn(gone, w, h, now);
      gone.hy = null; // skip the absorbed drop for the rest of this frame
      break;
    }
  }
}

// A jagged vertical bolt from near the top; glyph leans with each zigzag step.
function makeFork(w, h) {
  const path = [];
  let x = Math.floor(w * (0.15 + Math.random() * 0.7));
  const depth = Math.max(4, Math.floor(h * (0.4 + Math.random() * 0.45)));
  for (let y = 0; y < depth; y++) {
    let dx = Math.random() < 0.5 ? -1 : 1;
    if (Math.random() < 0.3) dx *= 2;
    const nx = Math.max(0, Math.min(w - 1, x + dx));
    path.push({ x, y, ch: nx > x ? '╲' : nx < x ? '╱' : '│' });
    x = nx;
  }
  return path;
}

function seedField(w, h, now) {
  const r = rng(9973);
  const count = Math.max(1, Math.round(w * DENSITY));
  drops = Array.from({ length: count }, () => {
    const d = {};
    respawn(d, w, h, now);
    d.start = now - Math.random() * 2600; // some already mid-fall so it opens full
    d.splashed = false;
    return d;
  });
  const specks = ['`', '.', '·', ':', '\''];
  fog = Array.from({ length: Math.floor(w * h * 0.045) }, () => ({
    x: Math.floor(r() * w), y: Math.floor(r() * h),
    ch: specks[Math.floor(r() * specks.length)],
  }));
  splashes = [];
}

function frame() {
  const w = cols(), h = rows();
  const now = Date.now();
  if (!prev || prev.length !== h || prev[0].length !== w) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    seedField(w, h, now);
    strikeStart = null; fork = null;
    prev = null;
  }
  // lightning: retire a finished strike, then maybe start a new one
  if (strikeStart !== null && now - strikeStart >= FLASH_LAST) { strikeStart = null; fork = null; }
  if (strikeStart === null && LIGHTNING > 0 && Math.random() < LIGHTNING / (60 * FPS)) {
    strikeStart = now;
    fork = makeFork(w, h);
  }
  const flash = strikeStart === null ? 0 : flashLevel(now - strikeStart);
  const windNow = windAt(now);

  update(w, h, now, windNow);
  const next = buildScene(w, h, now, windNow, flash, fork);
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
