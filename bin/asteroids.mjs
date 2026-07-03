#!/usr/bin/env node
// asteroids — an ambient, dependency-free homage to the Atari "Asteroids" vector look.
// Same technique as its siblings `nightsky` / `testcard`: each frame is a grid of
// styled cells; a frame-differ emits ANSI escapes only for the cells that changed.
//
// Each rock is a real closed polygon (a jittered ring of vertices) with a float
// centre, velocity, orientation `angle` and a small `spin`. Every frame we rotate
// the vertices by the current `angle` and rasterise the OUTLINE as line segments.
// Because the silhouette is drawn fresh from a continuously-changing angle, the
// tumble is smooth; because every cell derives from the SAME centre each frame,
// the rock stays cohesive and moves as one body. Rocks wrap on every edge
// (a toroidal field). Self-running: reads no input.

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
  process.stdout.write(`asteroids — a calm terminal asteroid field (vector-style homage)

Usage: asteroids [options]

Options:
  --count <n>        number of asteroids on screen         (default: 7)
  --speed <f>        drift-rate multiplier                 (default: 1.0)
  --spin <f>         tumble-rate multiplier                (default: 1.0)
  --stars <f>        starfield density, fraction of cells  (default: 0.03)
  --fps <n>          frames per second                     (default: 20)
  --ascii            ASCII-only glyphs (no box-drawing)
  -h, --help         show this help
  -v, --version      show version

Press Ctrl-C to exit. Resize your terminal any time.
`);
  process.exit(0);
}

if (has('-v', '--version')) {
  process.stdout.write('asteroids 1.0.0\n');
  process.exit(0);
}

const COUNT = Math.max(0, parseInt(opt(['--count'], '7'), 10) || 0);
const SPEED = Math.max(0, parseFloat(opt(['--speed'], '1')) || 0);
const SPIN = Math.max(0, parseFloat(opt(['--spin'], '1')) || 0);
const STAR_DENSITY = Math.max(0, parseFloat(opt(['--stars'], '0.03')) || 0);
const FPS = Math.min(60, Math.max(1, parseInt(opt(['--fps'], '20'), 10) || 20));
const ASCII = has('--ascii');
const TICK_MS = Math.round(1000 / FPS);

// --- terminal helpers -------------------------------------------------------
const out = (s) => process.stdout.write(s);
const cols = () => process.stdout.columns || 80;
const rows = () => process.stdout.rows || 24;

// Character cells are ~twice as tall as they are wide. Squashing the vertical
// extent by this factor keeps circles round and makes rocks tumble evenly
// instead of looking stretched. Vertical velocity is halved for the same reason.
const ASPECT = 0.5;

// --- glyphs -----------------------------------------------------------------
// Line direction → glyph, so segments read as crisp vector edges. --ascii keeps
// everything to plain ASCII. `dr` is a screen-down-right slope, `dl` down-left.
const LINE = ASCII
  ? { h: '-', v: '|', dr: '\\', dl: '/' }
  : { h: '─', v: '│', dr: '╲', dl: '╱' };
const STAR_DIM = ASCII ? '.' : '·';
const STAR_BRIGHT = ASCII ? '*' : '•';

// A segment's glyph is chosen from its on-screen slope, folded into [0,180).
function segGlyph(dx, dy) {
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (deg < 0) deg += 180;
  if (deg < 22.5 || deg >= 157.5) return LINE.h;
  if (deg < 67.5) return LINE.dr;
  if (deg < 112.5) return LINE.v;
  return LINE.dl;
}

// --- cell model: each screen position is { ch, style } ----------------------
// style: 0 = dim, 1 = normal, 2 = bold
const blank = () => ({ ch: ' ', style: 1 });

function makeGrid(w, h) {
  return Array.from({ length: h }, () => Array.from({ length: w }, blank));
}

// Toroidal placement: wrap x/y so a rock straddling an edge appears on both sides.
function put(grid, x, y, ch, style, w, h) {
  const wx = ((x % w) + w) % w;
  const wy = ((y % h) + h) % h;
  grid[wy][wx] = { ch, style };
}

// Bresenham line into the (wrapping) grid — the primitive that keeps each rock's
// edges connected cell-to-cell, so the silhouette never disintegrates.
function drawLine(g, ax, ay, bx, by, ch, style, w, h) {
  let x0 = Math.round(ax), y0 = Math.round(ay);
  const x1 = Math.round(bx), y1 = Math.round(by);
  const dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    put(g, x0, y0, ch, style, w, h);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) { err -= dy; x0 += sx; }
    if (e2 < dx) { err += dx; y0 += sy; }
  }
}

// --- rock geometry ----------------------------------------------------------
// Base radius (in column units) per size: 0 = small, 1 = medium, 2 = large.
const BASE_R = [2.4, 3.8, 5.6];
// cells/sec and spin (rad/sec) per size — small rocks are quick and spin fast.
const SIZE_SPEED = [6, 3.6, 2.2];
const SIZE_SPIN = [1.4, 0.9, 0.55];

// A rock is a ring of vertices at jittered radii. Sorting by angle keeps the
// polygon simple (non-self-intersecting), so the outline always reads as a rock.
function makeShape(size) {
  const n = 7 + Math.floor(Math.random() * 4); // 7..10 vertices
  const base = BASE_R[size];
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * (Math.PI / n);
    const r = base * (0.72 + Math.random() * 0.42);
    pts.push({ a, r });
  }
  pts.sort((p, q) => p.a - q.a);
  return pts;
}

// A random heading at the size's speed; vertical halved to match ASPECT.
function velocity(size) {
  const a = Math.random() * Math.PI * 2;
  const sp = SIZE_SPEED[size] * SPEED;
  return { vx: Math.cos(a) * sp, vy: Math.sin(a) * sp * ASPECT };
}

function makeAsteroid(size, w, h, x, y) {
  const v = velocity(size);
  return {
    size,
    x: x ?? Math.random() * w,
    y: y ?? Math.random() * h,
    vx: v.vx,
    vy: v.vy,
    angle: Math.random() * Math.PI * 2,
    spin: SIZE_SPIN[size] * (0.6 + Math.random() * 0.8) * (Math.random() < 0.5 ? -1 : 1) * SPIN,
    shape: makeShape(size),
  };
}

// --- scene state ------------------------------------------------------------
let stars = [];
let asteroids = [];
let ship = null;
let starDriftVx = 0; // slow collective star drift → faint parallax behind the rocks

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 0xffffffff);
}

// A lone ship that drifts straight across now and then — a tiny rotating vector
// triangle, dimmer than the rocks so it stays a background grace note.
function scheduleShip(w, h, now) {
  ship = { active: false, nextAt: now + 8000 + Math.random() * 14000 };
}
function launchShip(w, h, now) {
  const fromLeft = Math.random() < 0.5;
  const sp = (3 + Math.random() * 2) * SPEED;
  const drift = (Math.random() - 0.5) * sp * 0.4 * ASPECT;
  ship = {
    active: true,
    x: fromLeft ? -4 : w + 4,
    y: Math.random() * h,
    vx: fromLeft ? sp : -sp,
    vy: drift,
    angle: 0,
  };
  ship.angle = Math.atan2(ship.vy / ASPECT, ship.vx);
}

function seedField(w, h, now) {
  const r = rng(4242);
  stars = Array.from({ length: Math.floor(w * h * STAR_DENSITY) }, () => ({
    x: r() * w, y: r() * h, twinkle: r() * 10,
  }));
  starDriftVx = 0.4 * SPEED;
  asteroids = Array.from({ length: COUNT }, () =>
    makeAsteroid(Math.random() < 0.6 ? 2 : 1, w, h));
  scheduleShip(w, h, now);
}

// --- simulation step (mutates scene state) ----------------------------------
function update(w, h, now, dt) {
  for (const st of stars) st.x = ((st.x + starDriftVx * dt) % w + w) % w;

  const next = [];
  for (const a of asteroids) {
    a.x = ((a.x + a.vx * dt) % w + w) % w;
    a.y = ((a.y + a.vy * dt) % h + h) % h;
    a.angle += a.spin * dt;

    // Rare, graceful split: a rock cleanly divides into two smaller polygons that
    // push apart perpendicular to the parent's heading, each with its own spin.
    // Kept rare and capped so the field stays calm rather than multiplying.
    if (a.size > 0 && asteroids.length < COUNT * 2 && Math.random() < 0.012 * dt) {
      const nx = -a.vy, ny = a.vx; // unit-ish normal to the heading
      const nlen = Math.hypot(nx, ny) || 1;
      const kick = SIZE_SPEED[a.size - 1] * SPEED * 0.5;
      for (const dir of [-1, 1]) {
        const child = makeAsteroid(a.size - 1, w, h, a.x, a.y);
        child.vx = a.vx + (nx / nlen) * kick * dir;
        child.vy = a.vy + (ny / nlen) * kick * dir * ASPECT;
        next.push(child);
      }
      continue; // parent consumed by the split
    }
    next.push(a);
  }
  asteroids = next;

  // Replenish from a random edge so the field never thins out to nothing.
  while (asteroids.length < COUNT) {
    const edge = Math.random() < 0.5;
    asteroids.push(makeAsteroid(Math.random() < 0.6 ? 2 : 1, w, h,
      edge ? Math.random() * w : (Math.random() < 0.5 ? 0 : w),
      edge ? (Math.random() < 0.5 ? 0 : h) : Math.random() * h));
  }

  // Ship lifecycle: idle → cross once → schedule the next appearance.
  if (ship) {
    if (!ship.active) {
      if (now >= ship.nextAt) launchShip(w, h, now);
    } else {
      ship.x += ship.vx * dt;
      ship.y += ship.vy * dt;
      if (ship.x < -6 || ship.x > w + 6) scheduleShip(w, h, now);
    }
  }
}

// Rotate a rock's vertices by its angle and rasterise the closed outline. All
// vertices share the same centre + angle, so the shape is always one solid body.
function drawPolygon(g, cx, cy, angle, shape, style, w, h) {
  const n = shape.length;
  let px = cx + Math.cos(shape[0].a + angle) * shape[0].r;
  let py = cy + Math.sin(shape[0].a + angle) * shape[0].r * ASPECT;
  const x0 = px, y0 = py;
  for (let i = 1; i <= n; i++) {
    const v = shape[i % n];
    const qx = cx + Math.cos(v.a + angle) * v.r;
    const qy = cy + Math.sin(v.a + angle) * v.r * ASPECT;
    const nx = i === n ? x0 : qx;
    const ny = i === n ? y0 : qy;
    drawLine(g, px, py, nx, ny, segGlyph(nx - px, ny - py), style, w, h);
    px = qx; py = qy;
  }
}

// --- draw: paint current state onto a fresh grid ----------------------------
function buildScene(w, h, now) {
  const g = makeGrid(w, h);

  // faint parallax starfield — mostly dim dots, a rare one brightens
  for (const st of stars) {
    const phase = Math.sin(now / 900 + st.twinkle);
    const bright = phase > 0.85;
    put(g, Math.round(st.x), Math.round(st.y),
      bright ? STAR_BRIGHT : STAR_DIM, bright ? 1 : 0, w, h);
  }

  // ship (behind the rocks, normal weight so the bold rocks pop)
  if (ship && ship.active) {
    drawPolygon(g, ship.x, ship.y, ship.angle, SHIP_SHAPE, 1, w, h);
  }

  // rocks on top, bold so the vector outlines pop against the field
  for (const a of asteroids) {
    drawPolygon(g, a.x, a.y, a.angle, a.shape, 2, w, h);
  }

  return g;
}

// A small three-point vector ship, pointing along +x before rotation.
const SHIP_SHAPE = [
  { a: 0, r: 2.6 },
  { a: (Math.PI * 5) / 6, r: 2.2 },
  { a: (Math.PI * 7) / 6, r: 2.2 },
];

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
let last = Date.now();

function frame() {
  const w = cols(), h = rows();
  if (!prev || prev.length !== h || prev[0].length !== w) {
    out('\x1b[2J\x1b[H'); // full clear on first frame / resize
    seedField(w, h, Date.now());
    prev = null;
    last = Date.now();
  }
  const now = Date.now();
  const dt = Math.min(0.1, (now - last) / 1000); // clamp so a stalled tick can't teleport rocks
  last = now;
  update(w, h, now, dt);
  const next = buildScene(w, h, now);
  render(prev, next);
  prev = next;
}

out('\x1b[?25l\x1b[?7l'); // hide cursor, disable autowrap (edge writes must not scroll)
const timer = setInterval(frame, TICK_MS);

function shutdown() {
  clearInterval(timer);
  out('\x1b[0m\x1b[?7h\x1b[?25h\x1b[2J\x1b[H'); // restore wrap + cursor, clear
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
