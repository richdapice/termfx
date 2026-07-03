#!/usr/bin/env node
// tvstatic — soft, dependency-free terminal TV static.
// Same technique as `nightsky`: each frame is a grid of styled cells computed
// fresh (here, biased grayscale noise + a drifting roll bar), then a frame-differ
// emits ANSI escapes for only the cells that changed. No rendering library.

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
  process.stdout.write(`tvstatic — soft terminal TV static

Usage: tvstatic [options]

Options:
  --intensity <f>    brightness of the noise, 0..1        (default: 0.45)
  --fps <n>          frames per second                    (default: 12)
  --roll <f>         roll-bar strength, 0 disables it     (default: 0.5)
  --ascii            use an ASCII ramp instead of grayscale blocks
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('tvstatic 1.0.0\n');
  process.exit(0);
}

const INTENSITY = Math.min(1, Math.max(0, parseFloat(opt(['--intensity'], '0.45'))));
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '12'), 10) || 12));
const ROLL = Math.min(1, Math.max(0, parseFloat(opt(['--roll'], '0.5'))));
const ASCII = has('--ascii');
const TICK_MS = Math.round(1000 / FPS);

// ASCII ramp from dark to bright, used only in --ascii mode.
const RAMP = ' .,:;+*oO8#@';

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// --- cell model: each screen position is { ch, fg } -------------------------
// fg: 0..23 grayscale level (mapped to xterm 232..255), or -1 for default color.
const blank = () => ({ ch: ' ', fg: -1 });

function makeGrid(w, h) {
  return Array.from({ length: h }, () => Array.from({ length: w }, blank));
}

// --- scene: a fresh field of soft noise every frame -------------------------
// A biased random gray level. Squaring the [0,1) sample pushes most cells dark,
// so the field reads as soft low-contrast grain rather than harsh flicker.
function noiseLevel() {
  const v = Math.random() ** 1.8;               // bias toward dark
  const span = 8 + Math.floor(INTENSITY * 26);  // how bright it can get
  const floor = Math.floor(INTENSITY * 3);      // lift the darkest cells a touch
  return Math.min(23, floor + Math.floor(v * span));
}

function buildScene(w, h, now) {
  const g = makeGrid(w, h);

  // roll bar: a soft bright band that drifts down the screen and wraps, echoing
  // the vertical hold of an analog TV. Position is a pure function of `now`.
  const period = h + 8;
  const bandCenter = ((now / 90) % period);
  const bandHalf = 3;

  for (let y = 0; y < h; y++) {
    // distance from the roll band, wrapped, → a gentle brightness boost
    let d = Math.abs(y - bandCenter);
    d = Math.min(d, Math.abs(d - period));
    const boost = ROLL > 0 && d < bandHalf ? Math.round((1 - d / bandHalf) * 6 * ROLL) : 0;

    for (let x = 0; x < w; x++) {
      const level = Math.min(23, noiseLevel() + boost);
      if (ASCII) {
        const ch = RAMP[Math.min(RAMP.length - 1, Math.round((level / 23) * (RAMP.length - 1)))];
        g[y][x] = { ch, fg: -1 };
      } else {
        g[y][x] = { ch: '█', fg: level };
      }
    }
  }

  return g;
}

// --- diff renderer: emit ANSI only for changed cells ------------------------
const grayCode = (fg) => (fg < 0 ? '\x1b[0m' : `\x1b[38;5;${232 + fg}m`);

function render(prev, next) {
  let buf = '';
  let curFg = null;
  let cx = -1, cy = -1; // tracked cursor position
  for (let y = 0; y < next.length; y++) {
    for (let x = 0; x < next[0].length; x++) {
      const a = prev?.[y]?.[x];
      const b = next[y][x];
      if (a && a.ch === b.ch && a.fg === b.fg) continue; // unchanged
      if (cy !== y || cx !== x) {
        buf += `\x1b[${y + 1};${x + 1}H`; // move cursor (1-based)
        cx = x; cy = y;
      }
      if (curFg !== b.fg) { buf += grayCode(b.fg); curFg = b.fg; }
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
    prev = null;
  }
  const next = buildScene(w, h, Date.now());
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
