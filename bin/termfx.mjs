#!/usr/bin/env node
// termfx — one dispatcher for a family of tiny, dependency-free terminal effects.
// Each effect is its own self-contained .mjs next to this file; we just resolve
// the requested name and hand off to it, forwarding every remaining arg so the
// effect's own flags (and its own --help) keep working untouched. No libs.

import { spawn } from 'node:child_process';

const VERSION = '1.0.0';

// The effects. Names match the bin filenames exactly so resolution is just
// `<name>.mjs`; the blurb is the one-liner shown by `list`/`--help`.
const EFFECTS = [
  ['nightsky',  'twinkling stars + the odd meteor'],
  ['tvstatic',  'soft grayscale TV static with a roll bar'],
  ['testcard',  'SMPTE-style color-bars test pattern'],
  ['matrix',    'the classic green digital rain'],
  ['fireplace', 'a warm Doom-fire flame'],
  ['rain',      'rain on a night window + lightning'],
  ['snow',      'gentle accumulating snowfall'],
  ['aquarium',  'a calm side-view fish tank'],
  ['flowfield', 'particles riding a morphing rainbow vector field'],
  ['asteroids', 'drifting vector asteroids over a starfield'],
];
const NAMES = EFFECTS.map(([n]) => n);

const out = (s) => process.stdout.write(s);
const err = (s) => process.stderr.write(s);

function help() {
  out(`termfx — tiny, dependency-free terminal eye-candy under one command.

Usage: termfx <effect> [effect options…]

Effects:
${EFFECTS.map(([n, d]) => `  ${n.padEnd(10)} ${d}`).join('\n')}

Extras:
  list               list the effects (this table)
  random             run a random effect
  -h, --help         show this help
  -v, --version      show version

Examples:
  termfx matrix --ascii --fps 30
  termfx snow --help            # each effect has its own flags
  termfx random
`);
}

const argv = process.argv.slice(2);
const first = argv[0];

if (!first || first === '-h' || first === '--help' || first === 'list') {
  help();
  process.exit(0);
}

if (first === '-v' || first === '--version') {
  out(`termfx ${VERSION}\n`);
  process.exit(0);
}

// `random` picks an effect for you; the rest of argv still flows through.
let name = first;
if (name === 'random') {
  name = NAMES[Math.floor(Math.random() * NAMES.length)];
}

if (!NAMES.includes(name)) {
  err(`termfx: unknown effect "${first}"\n`);
  err(`Valid effects: ${NAMES.join(', ')}\n`);
  err(`Run "termfx --help" for usage.\n`);
  process.exit(1);
}

// Hand off to the effect, forwarding every remaining arg. The child inherits our
// stdio so it owns the terminal directly (cursor, colors, its own --help).
const rest = argv.slice(1);
const effectPath = new URL(`./${name}.mjs`, import.meta.url);
const child = spawn(process.execPath, [effectPath.pathname, ...rest], { stdio: 'inherit' });

// The child (foreground, stdio inherited) installs its own SIGINT/SIGTERM
// cleanup that restores the cursor. We must NOT tear the terminal down here —
// but we do need the child to get the signal so it can. Installing our own
// handlers overrides Node's default (which would kill the parent immediately,
// before the child restores the cursor); instead we just forward to the child
// and let it own the teardown, then mirror its exit code below.
process.on('SIGINT', () => { child.kill('SIGINT'); });
process.on('SIGTERM', () => { child.kill('SIGTERM'); });

child.on('exit', (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 0);
});
child.on('error', (e) => {
  err(`termfx: failed to run "${name}": ${e.message}\n`);
  process.exit(1);
});
