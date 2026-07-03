# termfx

A collection of tiny, dependency-free terminal eye-candy under one command.

Ten little terminal animations — stars, static, fire, rain, snow, the Matrix, a
test card, an aquarium, a flow field, and drifting asteroids — each a
self-contained pure-Node script, all reachable through a single `termfx`
dispatcher. Zero dependencies.

## Quick start

Run without installing:

```sh
npx github:richdapice/termfx <effect>
```

Or install globally:

```sh
npm i -g @richdapice/termfx
termfx <effect>
```

List everything, or let it surprise you:

```sh
termfx list      # show all effects
termfx random    # run a random one
```

Every effect carries its own flags — ask any of them for help:

```sh
termfx snow --help
```

Press `Ctrl-C` to exit any effect. Resize your terminal any time; effects reflow.

## Effects

| Effect      | What it is                              | Notable flags |
|-------------|-----------------------------------------|---------------|
| `nightsky`  | twinkling stars + the odd meteor        | `--meteors <n>`, `--density <f>`, `--fps <n>` |
| `tvstatic`  | soft grayscale TV static with a roll bar| `--intensity <f>`, `--roll <f>`, `--ascii`, `--fps <n>` |
| `testcard`  | SMPTE-style color-bars test pattern     | `--noise <f>`, `--scanlines`, `--fps <n>` |
| `matrix`    | the classic green digital rain          | `--speed <f>`, `--density <f>`, `--ascii`, `--fps <n>` |
| `fireplace` | a warm Doom-fire flame                  | `--cool <f>`, `--height <f>`, `--ascii`, `--fps <n>` |
| `rain`      | rain on a night window + lightning      | `--density <f>`, `--wind <f>`, `--lightning <n>`, `--fps <n>` |
| `snow`      | gentle accumulating snowfall            | `--wind <f>`, `--density <f>`, `--no-accumulate`, `--fps <n>` |
| `aquarium`  | a calm side-view fish tank              | `--fish <n>`, `--bubbles <f>`, `--ascii`, `--fps <n>` |
| `flowfield` | particles riding a morphing rainbow vector field | `--particles <n>`, `--scale <f>`, `--speed <f>`, `--mono`, `--fps <n>` |
| `asteroids` | drifting vector asteroids over a starfield | `--count <n>`, `--speed <f>`, `--stars <f>`, `--ascii`, `--fps <n>` |

Examples:

```sh
termfx matrix --ascii --fps 30
termfx fireplace --cool 5
termfx rain --lightning 12 --wind -0.3
termfx snow --no-accumulate
```

## How it works

All seven effects share the same tiny technique, and nothing else:

- **A cell grid.** Each frame is modeled as a 2-D grid of terminal cells, where
  every cell holds a character and/or a color.
- **A diff renderer.** Instead of repainting the whole screen, the renderer
  compares the new frame to the previous one and emits ANSI escape sequences
  only for the cells that actually changed — cheap, flicker-free, and why the
  static `testcard` emits almost nothing after its first frame.
- **A `setInterval` frame loop.** A plain timer drives frames at the chosen FPS;
  `Ctrl-C` triggers cleanup that restores the cursor and terminal state.

No dependencies, no build step — just Node and some escape codes.

The night-sky idea was inspired by
[kunchenguid/gnhf](https://github.com/kunchenguid/gnhf).

## License

MIT © 2026 richdapice. See [LICENSE](./LICENSE).
