#!/usr/bin/env node
// matrix — the classic "digital rain" in the terminal.
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid
// of cells (here each carries a glyph and a 24-bit foreground color); a frame-
// differ emits ANSI escapes only for cells that changed, so the rain redraws
// without flicker and without any rendering library. No dependencies.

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
  process.stdout.write(`matrix — the classic Matrix digital rain

Usage: matrix [options]

Options:
  --speed <f>        fall rate multiplier                (default: 1)
  --density <f>      fraction of columns raining, 0..1   (default: 0.9)
  --ascii            restrict glyphs to ASCII (compat)
  --fps <n>          frames per second                   (default: 20)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time — the rain reflows.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('matrix 1.0.0\n');
  process.exit(0);
}

const SPEED = Math.max(0.05, parseFloat(opt(['--speed'], '1')) || 1);
const DENSITY = Math.min(1, Math.max(0, parseFloat(opt(['--density'], '0.9')) || 0));
const ASCII = has('--ascii');
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '20'), 10) || 20));
const TICK_MS = Math.round(1000 / FPS);

// --- glyph set --------------------------------------------------------------
// Default: half-width katakana (read as authentic "code") plus digits and a few
// latin/symbols. --ascii drops the katakana for terminals/fonts that lack it.
const KATAKANA = Array.from({ length: 0xff9d - 0xff66 + 1 }, (_, i) =>
  String.fromCharCode(0xff66 + i));
const EXTRA = '0123456789:.=*+-<>¦｜'.split('');
const ASCII_SET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ:.=*+-<>|'.split('');
const GLYPHS = ASCII ? ASCII_SET : KATAKANA.concat(EXTRA);
const randGlyph = () => GLYPHS[(Math.random() * GLYPHS.length) | 0];

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each position is { ch, color } -----------------------------
// color is an [r,g,b] triple, or null for an empty (default-colored space).
const blank = () => ({ ch: ' ', color: null });
const makeGrid = (w, h) =>
  Array.from({ length: h }, () => Array.from({ length: w }, blank));

// Fade ramp: age 0 is the bright near-white head; older tail glyphs decay to a
// dim green so the trail reads as a fading comet rather than a solid bar.
const HEAD = [200, 255, 200];
function colorFor(age, len) {
  if (age === 0) return HEAD;
  const t = age / len; // 0..1 along the tail
  const g = Math.max(30, Math.round(255 * Math.pow(1 - t, 1.4)));
  const side = Math.round(g * 0.18); // faint red/blue keeps it green, not neon
  return [side, g, side];
}

// --- columns: one falling drop per screen column ----------------------------
// glyphs[] persists per row so a trail keeps its characters as it fades, with
// the occasional in-place mutation for the shimmering look.
let drops = [];
function spawn(col, h) {
  col.head = -Math.floor(Math.random() * h); // stagger entry above the top edge
  col.speed = (0.25 + Math.random() * 0.55) * SPEED; // rows per frame
  col.len = 6 + Math.floor(Math.random() * Math.min(h, 22));
  col.active = true;
}
function seedColumns(w, h) {
  drops = Array.from({ length: w }, () => {
    const col = { glyphs: new Array(h), head: 0, speed: 0, len: 0, active: false, delay: 0 };
    if (Math.random() < DENSITY) spawn(col, h);
    else col.delay = Math.floor(Math.random() * FPS * 3); // idle, waiting to rain
    return col;
  });
}

function update(h) {
  for (const col of drops) {
    if (col.active) {
      const prev = Math.floor(col.head);
      col.head += col.speed;
      const now = Math.floor(col.head);
      for (let r = Math.max(0, prev + 1); r <= now && r < h; r++) col.glyphs[r] = randGlyph();
      if (Math.random() < 0.04) { // shimmer: mutate one visible glyph in place
        const r = now - Math.floor(Math.random() * col.len);
        if (r >= 0 && r < h) col.glyphs[r] = randGlyph();
      }
      if (col.head - col.len > h) { // whole tail has left the bottom — recycle
        col.active = false;
        col.delay = Math.floor(Math.random() * FPS * 2);
      }
    } else if (--col.delay <= 0) {
      if (Math.random() < DENSITY) spawn(col, h); // rejoin roughly `density` of columns
      else col.delay = Math.floor(Math.random() * FPS * 2);
    }
  }
}

function buildScene(w, h) {
  const g = makeGrid(w, h);
  for (let x = 0; x < w; x++) {
    const col = drops[x];
    if (!col.active) continue;
    const head = Math.floor(col.head);
    for (let age = 0; age <= col.len; age++) {
      const y = head - age;
      if (y < 0 || y >= h) continue;
      const ch = col.glyphs[y];
      if (!ch) continue;
      g[y][x] = { ch, color: colorFor(age, col.len) };
    }
  }
  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
const fgCode = (c) => (c ? `\x1b[38;2;${c[0]};${c[1]};${c[2]}m` : '\x1b[0m');
const sameColor = (a, b) => a === b || (a && b && a[0] === b[0] && a[1] === b[1] && a[2] === b[2]);
const sameCell = (a, b) => a && a.ch === b.ch && sameColor(a.color, b.color);

function render(prev, next) {
  let buf = '';
  let curColor = 0; // 0 = unknown; null is a meaningful value here (reset)
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const b = next[y][x];
      if (sameCell(prev?.[y]?.[x], b)) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      if (!sameColor(curColor, b.color)) { buf += fgCode(b.color); curColor = b.color; }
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
    seedColumns(w, h);
    prev = null;
  }
  update(h);
  const next = buildScene(w, h);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l\x1b[?7l'); // hide cursor, disable autowrap (glyph in last cell won't scroll)
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?7h\x1b[?25h\x1b[2J\x1b[H'); // restore wrap + cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
