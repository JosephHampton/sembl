<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="brand/logo-dark.svg">
    <img src="brand/logo-light.svg" alt="sembl" width="360">
  </picture>
</p>

<p align="center">
  <b>Architecture diagrams that live in your terminal.</b><br>
  A real canvas you drag, zoom and connect, drawn with the kitty graphics protocol.<br>
  Runs inside tmux. No browser, no Electron, no dependencies.<br>
  <b>Free and open source.</b>
</p>

<p align="center">
  <img alt="MIT licence" src="https://img.shields.io/badge/licence-MIT-3E7BFA">
  <img alt="zero dependencies" src="https://img.shields.io/badge/dependencies-0-E5484D">
  <img alt="icons" src="https://img.shields.io/badge/icons-9%2C600%2B-F5B32A">
</p>

<p align="center">
  <img src="brand/demo.gif" alt="Panning, zooming, dragging a node out of the palette and deleting it, inside a terminal" width="100%">
</p>

<p align="center"><sub>Panning, zooming, dragging a node out of the palette, deleting it. All of it inside a terminal.</sub></p>

<p align="center">
  <img src="brand/hero.png" alt="A multi-VPC architecture estate drawn in sembl" width="100%">
</p>

<p align="center"><sub>A real estate drawn in sembl: six VPCs and accounts, 48 services, connectors that follow the nodes.</sub></p>

---

## Why

I do DevOps, and over time I stopped leaving the terminal. Editor, logs,
clusters, CI, all of it in tmux. The one thing that still threw me out was
architecture: every time I needed to think through a workflow I had to open a
browser, load Lucidchart, and draw boxes in a tab, then come back.

So I built the canvas into the terminal instead. sembl is an infinite scene you
drag with the mouse and zoom with ctrl-scroll, filled from **9,600+ real service
icons**: AWS, Azure, GCP and 3,400 brand marks. Diagrams end up next to the
infrastructure they describe, and the scene is JSON, so it reviews like code
instead of arriving as a screenshot nobody can diff.

It feels like a web app because it is built like one. Nodes and connectors are
not redrawn text. They are real GPU-composited images that the terminal moves
for you, so dragging a node costs a 60-byte escape sequence instead of a repaint.

It is also deliberately small, and free. One process, no runtime dependencies,
no daemon, no account and no service to sign into. MIT licensed, so it is yours
to fork and change. If you are a DevOps engineer or a solutions
architect who already lives in tmux over SSH, it is another pane rather than
another tool.

## Install

sembl has **zero runtime dependencies**. Everything it draws is produced by
pure JavaScript on top of Node's built-in zlib.

**One line**, no Node required:

```bash
curl -fsSL https://raw.githubusercontent.com/JosephHampton/sembl/master/install.sh | sh
```

That drops a single self-contained executable in `~/.local/bin/sembl`. Prebuilt
binaries exist for macOS today; on anything else the installer tells you to
build, which takes one command:

```bash
git clone https://github.com/JosephHampton/sembl.git
cd sembl && npm i && node scripts/build-binary.mjs --binary   # -> build/sembl
```

**From source**, if you already have Node 20+:

```bash
git clone https://github.com/JosephHampton/sembl.git
cd sembl && node src/sembl.js
```

### Icons

Icon artwork is not redistributed here, so you supply the packs. Drop them
under `~/.local/share/sembl/icons`, one folder per pack:

```
~/.local/share/sembl/icons/
  aws/      # AWS Architecture Icons  (the official zip, unpacked)
  azure/    # Azure architecture icons
  gcp/      # Google Cloud icons
  simple/   # simple-icons, for third-party brands
  tabler/   # generic shapes: servers, users, routers
  mine/     # anything of your own
```

Then index and pre-rasterise them once:

```bash
node scripts/build-manifest.js   # index every pack it finds
node scripts/build-icons.mjs     # rasterise them for fast loading
```

**Your own icons work the same way.** Any folder of SVGs under that directory
gets picked up, and the file name becomes the searchable name, so
`mine/payment-gateway.svg` shows up when you press `/` and type `payment`. Point
sembl somewhere else entirely with `SEMBL_ICONS=/path/to/icons`.

Without any packs sembl still runs, drawing a labelled tile in place of each
icon.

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

### tmux

sembl runs inside tmux, which is most of the point: the diagram sits in a pane
next to the cluster it describes. Getting there was genuinely painful, because
tmux sits between the app and the terminal and does not understand graphics.
Images have to be smuggled through passthrough, every transfer serialised so
tmux cannot interleave two of them, and placements torn down on focus loss or
they burn onto whichever window you switch to. That work is done; you just need
two settings:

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
