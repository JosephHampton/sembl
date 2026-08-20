<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
    <img src="brand/logo-light.svg" alt="sembl" width="360">
  </picture>
</p>

<p align="center">
  <b>Architecture diagrams that live in your terminal.</b><br>
  A real canvas you drag, zoom and connect, drawn with the kitty graphics protocol.<br>
  No browser. No Electron. No dependencies.
</p>

<p align="center">
  <img src="brand/hero.png" alt="A multi-VPC architecture estate drawn in sembl" width="100%">
</p>

<p align="center"><sub>Not a mockup. That diagram was drawn in sembl and exported with <code>e</code>.</sub></p>

---

## Why

Every diagramming tool is a web app. You alt-tab out of the terminal, fight a
canvas in a browser tab, and end up with a PNG nobody can diff. sembl puts the
canvas *in* the terminal: an infinite scene you drag with the mouse, zoom with
ctrl-scroll, and fill from **9,600+ real service icons**: AWS, Azure, GCP and
3,400 brand marks.

It feels like a web app because it is built like one. Nodes and connectors are
not redrawn text. They are real GPU-composited images that the terminal moves
for you, so dragging a node costs a 60-byte escape sequence instead of a repaint.

## Install

sembl has **zero runtime dependencies**. Everything it draws is produced by
pure JavaScript on top of Node's built-in zlib.

**Standalone binary**, no Node required:

```bash
git clone https://github.com/JosephHampton/sembl.git
cd sembl && npm i && node scripts/build-binary.mjs --binary
./build/sembl
```

**From source**, needs Node 20+ and nothing else:

```bash
git clone https://github.com/JosephHampton/sembl.git
cd sembl && node src/sembl.js
```

### Icons

Icon artwork is not redistributed here, so you point sembl at packs you have
downloaded yourself (the [AWS Architecture Icons](https://aws.amazon.com/architecture/icons/)
zip, [simple-icons](https://simpleicons.org), [Tabler](https://tabler.io/icons),
Azure and GCP sets) under `~/.local/share/joes/icons`, then:

```bash
node scripts/build-manifest.js   # index whatever packs are there
node scripts/build-icons.mjs     # pre-rasterise them once
```

Without them sembl still runs, drawing a labelled tile in place of each icon.
A one-command fetcher is the next thing on the list.

## Keys

| | |
|---|---|
| drag / `arrows` | move around the canvas |
| `ctrl`+scroll | zoom |
| drag from the palette | place a node |
| `c` | connect two nodes |
| `r` | draw a boundary |
| `t` | write text anywhere (`+` / `-` to size it) |
| `s` | select, then drag to move a group |
| `x` | delete |
| `/` | search all 9,600 icons |
| `e` | export the scene as SVG |
| `0` | reset the view |
| `u` | undo |

## Terminal support

sembl needs the **kitty graphics protocol**:

| Terminal | |
|---|---|
| kitty | yes |
| Ghostty | yes |
| WezTerm | yes |
| Konsole | yes |
| iTerm2 / Alacritty / Terminal.app | no (different image protocol, or none) |

Inside tmux you need passthrough:

```tmux
set -g allow-passthrough all
set -g focus-events on
```

## How it works

- **The canvas is a texture.** Panning and zooming re-place one image rather
  than redrawing anything, which is why motion is smooth instead of stepping.
- **Nodes and connectors are objects.** Each is a real terminal image
  placement, so moving one costs a single escape sequence and no rendering.
- **Rendering is lazy.** Nothing renders during a gesture; the crisp raster
  arrives when you stop, exactly like a browser during a pinch-zoom.
- **No native dependencies.** A small PNG encoder over `node:zlib`, a raster
  blitter, and a pre-baked glyph atlas replace what an image library would
  normally do.

## Export

`e` writes an SVG. It is vector, so it opens in Lucidchart, draw.io, Figma or a
browser. The scene itself is plain JSON, so it diffs in a pull request.

## Licence

MIT for sembl itself. Icon artwork belongs to its respective owners (AWS
Architecture Icons, Microsoft, Google, [simple-icons](https://simpleicons.org)
and [Tabler](https://tabler.io/icons)) and is fetched on your machine rather
than redistributed here.
