#!/usr/bin/env node
// arc — diagrams drawn in the terminal, for real.
//
// The scene lives on an INFINITE world-cell canvas. The canvas is a GPU
// TEXTURE: one kitty image placed beneath the text layer (z<0), rendered
// with hidden margins. Panning and zooming re-place the texture with a new
// source rectangle — a ~60-byte escape, composited by the terminal's GPU,
// eased at 60fps with kinetic glide: browser-scroll physics, no rendering.
// The window re-centers invisibly before the margin runs out. Ghost drags
// are a second floating texture; decor is text above; the palette is its
// own never-scrolling image. Full renders happen only on committed changes.
//
//   node src/arc.js [diagram.json]

import { execFileSync } from 'node:child_process';
import { join, dirname, resolve } from 'node:path';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { initTty, transmit, transmitData, place, placeEscape, deleteEscape, writeBatch, deletePlacement, deleteImage, setChannelGate, setKittyDebug, ID_CANVAS, ID_GHOST, ID_PALETTE } from './kitty.js';
import { run, move } from './grid.js';
import { startInput, stopInput } from './input.js';
import { renderCanvas, renderPalette, ghostSprite, stripSprites, edgeLabelSprite } from './render.js';
import { BUILTINS, MANIFEST, searchIcons, iconEntry, iconPng } from './icons.js';
import { scene, loadScene, saveScene, nodeId } from './scene.js';

const SCENE_PATH = process.argv[2] && !process.argv[2].startsWith('-')
  ? resolve(process.argv[2])
  : join(dirname(fileURLToPath(import.meta.url)), '../scene.json');
const BLUE = '\x1b[38;2;122;162;247m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

// ── geometry ───────────────────────────────────────────────────────────────
function cellSize() {
  let cw = parseInt(process.env.ARC_CELL_W || '', 10);
  let ch = parseInt(process.env.ARC_CELL_H || '', 10);
  if (process.env.TMUX && (!cw || !ch)) {
    try {
      const out = execFileSync('tmux',
        ['display-message', '-p', '#{client_cell_width} #{client_cell_height}'],
        { encoding: 'utf8' }).trim().split(' ');
      cw = cw || parseInt(out[0], 10);
      ch = ch || parseInt(out[1], 10);
    } catch {}
  }
  return { cellW: cw > 0 ? cw : 14, cellH: ch > 0 ? ch : 29 };
}

const { cellW, cellH } = cellSize();
const g = { cellW, cellH, paletteCols: 22, ghostC: 8, ghostR: 4, slots: [] };

function computeGeometry() {
  const cols = process.stdout.columns || 240;
  const rows = process.stdout.rows || 60;
  g.bgRows = rows - 1;
  g.bgCols = cols;
  g.canvasCols = cols - g.paletteCols;
}
computeGeometry();

// ── view + rendered window (image = view + hidden margins) ─────────────────
const view = { r: 0, c: 0, z: 1 };
// browser-grade zoom ladder: 2^(1/5) per wheel tick (~15%, five ticks per
// doubling), 0.25x..4x. Powers of two land EXACTLY on ladder entries, so
// scenes saved at the old [0.5, 1, 2] levels still match by identity.
const ZOOMS = Array.from({ length: 21 }, (_, i) => Math.pow(2, (i - 10) / 5));
// margins in IMAGE cells; the diacritic table caps image dims at 297
const MRI = 48, MCI = 32;
const winRows = () => Math.min(297, g.bgRows + 2 * MRI);
const winCols = () => Math.min(297, g.canvasCols + 2 * MCI);

let win = null; // {worldR0, worldC0, z, rows, cols}
function centeredWin(z = view.z) {
  // Origins are quantized so the dot-grid tile phase is IDENTICAL in every
  // rendered window — re-centers can never re-phase the dots relative to
  // the world (the "trippy dot shimmer"). The tile repeats every 2 image
  // cells = 2/z world cells, so origins snap to that multiple.
  const m = Math.max(1, Math.round(2 / z));
  const q = (v) => Math.floor(v / m) * m;
  return {
    worldR0: q(view.r - Math.round(MRI / z)),
    worldC0: q(view.c - Math.round(MCI / z)),
    z,
    rows: winRows(),
    cols: winCols(),
  };
}
win = centeredWin();

// ── GPU pan state: the canvas is a texture; px = source-rect origin ────────
// Eased at 60fps toward pxT; the view (world cells, for hit tests and
// decor) is DERIVED from px. Re-placing the texture is a ~60-byte escape.
const px = { x: 0, y: 0 };
const pxT = { x: 0, y: 0 };
const vel = { x: 0, y: 0 };
let animTimer = null;
let gliding = false;
// Visibility must be TRUE only when this pane is actually on screen. tmux
// does NOT send an initial focus report when ?1004h is enabled — a pane
// booted in a hidden window (panel builds every window at startup) would
// believe it is visible and paint its placements over whatever tab IS
// showing, until the first visit to this tab finally delivers a focus
// event. Ask tmux directly at boot; focus events track changes after that.
let focusVisible = (() => {
  try {
    if (process.env.TMUX && process.env.TMUX_PANE) {
      return execFileSync('tmux', ['display-message', '-p', '-t', process.env.TMUX_PANE,
        '#{&&:#{pane_active},#{window_active}}'], { timeout: 2000 }).toString().trim() === '1';
    }
  } catch { /* not in tmux, or tmux unreachable: assume visible */ }
  return true;
})();

// boot: px must START at the view's position within the centered window —
// the continuity rebase preserves whatever is here, including a wrong zero
px.x = pxT.x = (view.c - win.worldC0) * view.z * cellW;
px.y = pxT.y = (view.r - win.worldR0) * view.z * cellH;

// rasterScale: how many IMAGE px one SCREEN px covers. 1 when the rendered
// raster matches the view zoom; ≠1 in the soft interval after a zoom
// gesture, before the lazy settle render. Zoom = pure placement scaling,
// exactly like pan — the crisp render happens in the background when idle.
const rasterScale = () => win.z / view.z;
const pxMaxX = () => win.cols * cellW - g.canvasCols * cellW * rasterScale();
const pxMaxY = () => win.rows * cellH - g.bgRows * cellH * rasterScale();
// pan is FREE — no rubber-band walls at the raster edge. Past it the
// placement clips (dark blank shows) and the chase render re-centers,
// identical to zoom-out. Clamping was the "resistance" felt when dragging
// past the rendered area zoomed-in, and at negative pxMax it TELEPORTED.
const clampPx = () => {};

// DOUBLE-BUFFERED canvas: uploads go to the idle image id while the other
// keeps displaying untouched; the swap (place new + delete old) is atomic
// in the stream — no frame can ever show the wrong region of a new image
let canvasImg = ID_CANVAS;           // currently displayed image id
const CANVAS_ALT = 11;               // back buffer (casty owns 1; ghost 8; palette 9)
// place the canvas texture for view-origin (fx,fy) at scale f — CLIPPING
// itself when the view extends past the raster (deep zoom-out before the
// settle render): the visible part of the raster lands in a shrunken,
// offset destination and dark background shows beyond it, exactly like a
// browser past the rendered tile. No clamps, so the anchor NEVER jumps.
function placeCanvasAt(fx, fy, f) {
  if (!focusVisible) return;
  const imgW = win.cols * cellW, imgH = win.rows * cellH;
  const vw = g.canvasCols * cellW, vh = g.bgRows * cellH;
  const sx = fx, sy = fy, sw = vw * f, sh = vh * f;
  const cx0 = Math.max(0, sx), cy0 = Math.max(0, sy);
  const cx1 = Math.min(imgW, sx + sw), cy1 = Math.min(imgH, sy + sh);
  if (cx1 - cx0 < 1 || cy1 - cy0 < 1) { deletePlacement(canvasImg, 1); syncObjectsAt(fx, fy, f); return; }
  const dx = (cx0 - sx) / f, dy = (cy0 - sy) / f;
  const dw = (cx1 - cx0) / f, dh = (cy1 - cy0) / f;
  const colOff = Math.floor(dx / cellW), rowOff = Math.floor(dy / cellH);
  const offX = Math.min(cellW - 1, Math.max(0, Math.round(dx - colOff * cellW)));
  const offY = Math.min(cellH - 1, Math.max(0, Math.round(dy - rowOff * cellH)));
  const nc = Math.max(1, Math.ceil((offX + dw) / cellW));
  const nr = Math.max(1, Math.ceil((offY + dh) / cellH));
  place(canvasImg, 1, 2 + rowOff, g.paletteCols + 1 + colOff,
    { x: cx0, y: cy0, w: cx1 - cx0, h: cy1 - cy0 }, nc, nr, -10, offX, offY);
  syncObjectsAt(fx, fy, f); // objects ride the same transform, same frame
}
function placeCanvas() { placeCanvasAt(px.x, px.y, rasterScale()); }

// ═══ OBJECT LAYER ═══════════════════════════════════════════════════════════
// Nodes, connectors, and edge labels are REAL kitty placements — moving one
// is a ~60-byte escape, never a render. The canvas raster carries only the
// dot grid + shapes + texts. This kills the entire pickup/drop race family:
// there is nothing to erase, nothing to re-bake, nothing to retire.
const IMG_STRIP_H = 30, IMG_STRIP_V = 31, IMG_ARROW_R = 32, IMG_ARROW_L = 33, IMG_DOT = 34;
// real (padded) sizes of the primitive images, so their placements can extend
// their source rect instead of stretching — see spriteEscape
let primPad = { arrow: { w: 16, h: 18 }, dot: { w: 12, h: 12 } };
async function ensurePrimitives() {
  try {
    const s = await stripSprites(cellW, cellH);
    if (s.arrowPad) primPad = { arrow: s.arrowPad, dot: s.dotPad };
    await transmitData(IMG_STRIP_H, s.H, true);
    await transmitData(IMG_STRIP_V, s.V, true);
    await transmitData(IMG_ARROW_R, s.arR, true);
    await transmitData(IMG_ARROW_L, s.arL, true);
    await transmitData(IMG_DOT, s.dot, true);
    scheduleSync();
  } catch {}
}

// node sprites: one image per (icon|label|zoom), shared by identical nodes.
// spriteAny holds the freshest build per (icon|label) at ANY zoom, so a
// zoom change scales the old sprite in the placement (soft, like the
// raster) until the exact-z build arrives — nodes never blink out.
const spriteIds = new Map();  // icon|label|z -> {id, meta}
const spriteAny = new Map();  // icon|label   -> {id, meta}
const spritePending = new Set();
let nextSpriteId = 100;
const labelIds = new Map();   // edge label text -> {id, meta}
const labelPending = new Set();
let nextLabelId = 600;
const nodeLabel = (n) => String(n.label !== undefined ? n.label : (iconEntry(n.icon)?.name || n.icon));
function ensureNodeSprite(n) {
  const base = `${n.icon}|${nodeLabel(n)}`;
  const key = `${base}|${view.z}`;
  if (spriteIds.has(key) || spritePending.has(key)) return;
  spritePending.add(key);
  (async () => {
    try {
      const meta = await ghostSprite(n.icon, nodeLabel(n), view.z, g);
      const id = nextSpriteId++;
      if (nextSpriteId > 580) nextSpriteId = 100;
      await transmitData(id, meta.png, true);
      const supersededId = spriteAny.get(base)?.id;
      spriteIds.set(key, { id, meta });
      spriteAny.set(base, { id, meta });
      scheduleSync();
      // the old sprite for this node is now unreferenced (sync re-points every
      // placement at the new id and reaps the old placement) — free the image
      // so the terminal's store does not grow one copy per zoom level visited
      if (supersededId && supersededId !== id) {
        setTimeout(() => {
          const stillUsed = [...spriteIds.values(), ...spriteAny.values()].some((r) => r.id === supersededId)
            || [...objPlacements.values()].some((r) => r.img === supersededId);
          if (!stillUsed) deleteImage(supersededId);
        }, 400);
      }
    } catch {} finally { spritePending.delete(key); }
  })();
}
function ensureEdgeLabel(text) {
  const key = String(text).slice(0, 26);
  if (labelIds.has(key) || labelPending.has(key)) return;
  labelPending.add(key);
  (async () => {
    try {
      const meta = await edgeLabelSprite(key, cellW, cellH);
      const id = nextLabelId++;
      if (nextLabelId > 680) nextLabelId = 600;
      await transmitData(id, meta.png, true);
      labelIds.set(key, { id, meta });
      scheduleSync();
    } catch {} finally { labelPending.delete(key); }
  })();
}
const pNum = (s) => { let h = 0; for (const ch of String(s)) h = (h * 31 + ch.charCodeAt(0)) & 0x3fffff; return h + 2; };

// current object placements: token -> {img, p, esc}; diffed each sync so
// stale placements are deleted and unchanged ones cost zero bytes
let objPlacements = new Map();
let lastSyncCount = -1;
// ARC_DEBUG audit: every (image,placement) we have created and not deleted.
// It must stay exactly equal to the live placement set — anything extra is an
// orphan that will sit on screen forever (the duplicate-nodes bug).
const auditLive = new Set();
const auditAdd = (img, p) => { if (process.env.ARC_DEBUG) auditLive.add(`${img}/${p}`); };
const auditDel = (img, p) => { if (process.env.ARC_DEBUG) auditLive.delete(`${img}/${p}`); };
let syncScheduled = false;
function scheduleSync() {
  if (syncScheduled) return;
  syncScheduled = true;
  queueMicrotask(() => { syncScheduled = false; syncObjects(); });
}
function syncObjects() { if (win) syncObjectsAt(px.x, px.y, rasterScale()); }

// A token's placement can move to a DIFFERENT image id (a fresh sprite after a
// zoom) or placement number. The old placement is NOT replaced by the new one —
// kitty keys placements by (image id, placement num) — so it must be explicitly
// deleted, or it stays on screen forever: every node drawn twice, and orphans
// that hideObjects() never sees (they persist across tmux tabs).
function commit(next, token, img, p, esc) {
  const prev = objPlacements.get(token);
  next.set(token, { img, p, esc });
  if (prev && prev.esc === esc && prev.img === img && prev.p === p) return '';
  const kill = prev && (prev.img !== img || prev.p !== p) ? deleteEscape(prev.img, prev.p) : '';
  if (kill) auditDel(prev.img, prev.p);
  auditAdd(img, p);
  if (kill && process.env.ARC_DEBUG) {
    try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
      `DBG reap ${token} img ${prev.img}/${prev.p} -> ${img}/${p}\n`, { flag: 'a' }); } catch {}
  }
  return kill + esc;
}

// clipped, no-stretch placement escape for one sprite at screen px
function spriteEscape(next, token, img, p, sx, sy, sw, sh, srcW, srcH, z, srcMaxW, srcMaxH) {
  // srcMaxW/H = the image's REAL size (content + transparent pad). The source
  // rect is extended into that pad so the destination whole-cell box is filled
  // 1:1; clamping at the content size made kitty STRETCH the sprite to fill
  // the box (~6% horizontal, ~20% vertical — the "weird resolution").
  const maxW = srcMaxW || srcW, maxH = srcMaxH || srcH;
  const vw = g.canvasCols * cellW, vh = g.bgRows * cellH;
  const dx0 = Math.max(0, sx), dy0 = Math.max(0, sy);
  const dx1 = Math.min(vw, sx + sw), dy1 = Math.min(vh, sy + sh);
  if (dx1 - dx0 < 1 || dy1 - dy0 < 1) return '';
  const kx = srcW / sw, ky = srcH / sh;
  const src = { x: (dx0 - sx) * kx, y: (dy0 - sy) * ky, w: 0, h: 0 };
  const colOff = Math.floor(dx0 / cellW), rowOff = Math.floor(dy0 / cellH);
  const offX = Math.min(cellW - 1, Math.max(0, Math.round(dx0 - colOff * cellW)));
  const offY = Math.min(cellH - 1, Math.max(0, Math.round(dy0 - rowOff * cellH)));
  const nc = Math.max(1, Math.ceil((offX + (dx1 - dx0)) / cellW));
  const nr = Math.max(1, Math.ceil((offY + (dy1 - dy0)) / cellH));
  src.w = Math.min(maxW - src.x, nc * cellW * kx);
  src.h = Math.min(maxH - src.y, nr * cellH * ky);
  const esc = placeEscape(img, p, 2 + rowOff, g.paletteCols + 1 + colOff, src, nc, nr, z, offX, offY);
  if (process.env.ARC_DEBUG) {
    // STRETCH DETECTOR: kitty scales src -> the whole-cell dest box. Uniform
    // scale on both axes = no distortion. Log only real mismatches.
    const sxr = (nc * cellW) / Math.max(src.w, 1e-9), syr = (nr * cellH) / Math.max(src.h, 1e-9);
    const skew = Math.abs(sxr / syr - 1);
    if (skew > 0.01) {
      try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
        `DBG STRETCH ${token} sx=${sxr.toFixed(3)} sy=${syr.toFixed(3)} skew=${(skew*100).toFixed(1)}%\n`, { flag: 'a' }); } catch {}
    }
  }
  return commit(next, token, img, p, esc);
}
// exact-length line segments from the shared strip images (opaque half):
// drawn opaque length L inside an nc-cell box via a proportional source rect
function hSegEscape(next, token, p, x1, x2, y) {
  const vw = g.canvasCols * cellW, vh = g.bgRows * cellH;
  x1 = Math.max(0, x1); x2 = Math.min(vw, x2);
  const L = x2 - x1;
  if (L < 3 || y < 4 || y > vh - 4) return '';
  const yTop = y - Math.floor(cellH / 2);
  const rowOff = Math.floor(Math.max(0, yTop) / cellH), colOff = Math.floor(x1 / cellW);
  const offX = Math.min(cellW - 1, Math.max(0, Math.round(x1 - colOff * cellW)));
  const offY = Math.min(cellH - 1, Math.max(0, Math.round(yTop - rowOff * cellH)));
  const nc = Math.max(1, Math.ceil((offX + L) / cellW));
  const nr = Math.max(1, Math.ceil((offY + cellH) / cellH));
  const srcW = Math.min(4096, 2048 * (nc * cellW) / L);
  const esc = placeEscape(IMG_STRIP_H, p, 2 + rowOff, g.paletteCols + 1 + colOff,
    { x: 0, y: 0, w: srcW, h: nr * cellH }, nc, nr, -6, offX, offY);
  return commit(next, token, IMG_STRIP_H, p, esc);
}
function vSegEscape(next, token, p, x, y1, y2) {
  const vw = g.canvasCols * cellW, vh = g.bgRows * cellH;
  y1 = Math.max(0, y1); y2 = Math.min(vh, y2);
  const L = y2 - y1;
  if (L < 3 || x < 4 || x > vw - 4) return '';
  const xLeft = x - Math.floor(cellW / 2);
  const colOff = Math.floor(Math.max(0, xLeft) / cellW), rowOff = Math.floor(y1 / cellH);
  const offX = Math.min(cellW - 1, Math.max(0, Math.round(xLeft - colOff * cellW)));
  const offY = Math.min(cellH - 1, Math.max(0, Math.round(y1 - rowOff * cellH)));
  const nr = Math.max(1, Math.ceil((offY + L) / cellH));
  const nc = Math.max(1, Math.ceil((offX + cellW) / cellW));
  const srcH = Math.min(4096, 2048 * (nr * cellH) / L);
  const esc = placeEscape(IMG_STRIP_V, p, 2 + rowOff, g.paletteCols + 1 + colOff,
    { x: 0, y: 0, w: nc * cellW, h: srcH }, nc, nr, -6, offX, offY);
  return commit(next, token, IMG_STRIP_V, p, esc);
}

function syncObjectsAt(fx, fy, f) {
  if (!focusVisible || !win) return;
  const effZ = win.z / f; // the zoom things APPEAR at right now
  const SX = (wc) => ((wc - win.worldC0) * cellW * win.z - fx) / f;
  const SY = (wr) => ((wr - win.worldR0) * cellH * win.z - fy) / f;
  const iw = g.ghostC * cellW * effZ, ih = g.ghostR * cellH * effZ;
  const next = new Map();
  let out = '';
  for (const n of scene.nodes) {
    const base = `${n.icon}|${nodeLabel(n)}`;
    let rec = spriteIds.get(`${base}|${view.z}`);
    if (!rec) {
      // NEVER build sprites inside a zoom gesture: each ladder step would
      // re-render every node through sharp (~200ms each) and flood the upload
      // lane — that is the freeze. Scale the existing sprite (correct aspect
      // now) and let the idle settle bring the crisp one, exactly like the
      // canvas raster.
      if (!zoomBusy()) ensureNodeSprite(n);
      rec = spriteAny.get(base);
    }
    if (!rec) continue; // first-ever sighting: appears when the sprite lands
    const m = rec.meta;
    const scale = (g.ghostC * cellW * effZ) / m.iconW;
    out += spriteEscape(next, `n:${n.id}`, rec.id, pNum(n.id),
      SX(n.c) - m.anchorPx * scale, SY(n.r),
      m.cols * cellW * scale, m.rows * cellH * scale,
      m.cols * cellW, m.rows * cellH, -4,
      m.padW ?? m.cols * cellW, m.padH ?? m.rows * cellH);
  }
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  scene.edges.forEach((e, i) => {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) return;
    const ax = SX(a.c) + iw / 2, ay = SY(a.r) + ih / 2;
    const bx = SX(b.c) + iw / 2, by = SY(b.r) + ih / 2;
    const mx = Math.round((ax + bx) / 2);
    out += hSegEscape(next, `e:${i}:h1`, i * 4 + 1, Math.min(ax, mx), Math.max(ax, mx), ay);
    out += vSegEscape(next, `e:${i}:v`, i * 4 + 2, mx, Math.min(ay, by) - 2, Math.max(ay, by) + 2);
    out += hSegEscape(next, `e:${i}:h2`, i * 4 + 3, Math.min(mx, bx), Math.max(mx, bx), by);
    const sgn = bx >= mx ? 1 : -1;
    out += spriteEscape(next, `e:${i}:ar`, sgn > 0 ? IMG_ARROW_R : IMG_ARROW_L, i + 1,
      sgn > 0 ? bx - 16 : bx, by - 9, 16, 18, 16, 18, -6, primPad.arrow.w, primPad.arrow.h);
    out += spriteEscape(next, `e:${i}:dot`, IMG_DOT, i + 1, ax - 6, ay - 6, 12, 12, 12, 12, -6,
      primPad.dot.w, primPad.dot.h);
    if (e.label) {
      const key = String(e.label).slice(0, 26);
      const lr = labelIds.get(key);
      if (!lr) ensureEdgeLabel(key);
      else {
        out += spriteEscape(next, `e:${i}:lb`, lr.id, i + 1,
          mx - lr.meta.wPx / 2, Math.round((ay + by) / 2) - 12,
          lr.meta.wPx, lr.meta.hPx, lr.meta.wPx, lr.meta.hPx, -5,
          lr.meta.padW ?? lr.meta.wPx, lr.meta.padH ?? lr.meta.hPx);
      }
    }
  });
  for (const [tok, rec] of objPlacements) if (!next.has(tok)) { out += deleteEscape(rec.img, rec.p); auditDel(rec.img, rec.p); }
  objPlacements = next;
  if (process.env.ARC_DEBUG) {
    const nodePl = [...next.keys()].filter((k) => k.startsWith('n:')).length;
    const orphans = auditLive.size - next.size;
    if (nodePl !== lastSyncCount || orphans !== 0) {
      lastSyncCount = nodePl;
      try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
        `DBG sync nodesInScene=${scene.nodes.length} nodePlacements=${nodePl} total=${next.size} ORPHANS=${orphans}\n`, { flag: 'a' }); } catch {}
    }
  }
  writeBatch(out);
}
function hideObjects() {
  let out = '';
  for (const rec of objPlacements.values()) { out += deleteEscape(rec.img, rec.p); auditDel(rec.img, rec.p); }
  objPlacements = new Map();
  writeBatch(out);
}

// lazy settle: one crisp render after activity stops — never during it
let settleTimer = null;
// true while a zoom gesture owns the display (anim running, or a wheel burst
// still in progress) — the window in which no rendering of any kind may happen
const zoomBusy = () => !!zoomAnimTimer || !!zoomState || (Date.now() - lastZoomAt) < 350;

function scheduleSettle() {
  clearTimeout(settleTimer);
  settleTimer = setTimeout(() => {
    for (const n of scene.nodes) ensureNodeSprite(n); // crisp sprites at the settled zoom
    if (rasterScale() !== 1 || nearPxEdge()) redrawCanvas(true);
  }, 500);
}

function syncView() {
  const r = win.worldR0 + Math.round(px.y / (cellH * win.z));
  const c = win.worldC0 + Math.round(px.x / (cellW * win.z));
  if (r !== view.r || c !== view.c) {
    view.r = r; view.c = c;
    if (!panDrag) refreshDecor(); // decor churn during a drag = jitter
  }
}

const nearPxEdge = () => {
  const m = 10 * cellW;
  return pxT.x < m || pxT.x > pxMaxX() - m || pxT.y < 10 * cellH || pxT.y > pxMaxY() - 10 * cellH;
};

function animTick() {
  if (zoomLock) return; // the zoom owns the placement until its render lands
  if (gliding) {
    pxT.x += vel.x * 16; pxT.y += vel.y * 16;
    vel.x *= 0.92; vel.y *= 0.92;
    if (Math.abs(vel.x) < 0.02 && Math.abs(vel.y) < 0.02) gliding = false;
    clampPx(pxT);
  }
  const dx = pxT.x - px.x, dy = pxT.y - px.y;
  if (Math.abs(dx) < 0.7 && Math.abs(dy) < 0.7) { px.x = pxT.x; px.y = pxT.y; }
  else { px.x += dx * 0.4; px.y += dy * 0.4; }
  placeCanvas();
  syncView();
  if (!panDrag && nearPxEdge()) redrawCanvas();
  if (px.x === pxT.x && px.y === pxT.y && !gliding && !panDrag) {
    clearInterval(animTimer);
    animTimer = null;
  }
}
function ensureAnim() {
  if (!animTimer) animTimer = setInterval(animTick, 16);
}

// screen<->world through the ACTUAL texture transform (win origin + px
// floats + rasterScale) — the old integer-view versions drifted up to a
// cell once zoom started leaving fractional px (brackets stopped latching)
// GESTURES MAP THROUGH WHAT'S ON SCREEN. During the zoom animation the
// committed px/view are stale (the anim draws from zoomState) — mapping
// clicks through them made a click land where things WERE, miss the node,
// and turn into a page-pan ("it moves everything"). curFX/curFY/curF are
// the live visual transform: the anim's frame while zooming, px otherwise.
const curFX = () => (zoomState ? zoomState.x : px.x);
const curFY = () => (zoomState ? zoomState.y : px.y);
const curF = () => (zoomState ? zoomState.f : rasterScale());
const effZoom = () => win.z / curF(); // the zoom things APPEAR at right now
const s2wR = (r0) => Math.floor(win.worldR0 + (curFY() + r0 * cellH * curF()) / (cellH * win.z));
const s2wC = (c0) => Math.floor(win.worldC0 + (curFX() + (c0 - g.paletteCols) * cellW * curF()) / (cellW * win.z));
const wScrX = (wc) => ((wc - win.worldC0) * cellW * win.z - curFX()) / curF();
const wScrY = (wr) => ((wr - win.worldR0) * cellH * win.z - curFY()) / curF();
const sRow = (wr) => Math.floor(wScrY(wr) / cellH) + 2;
const sCol = (wc) => Math.floor(wScrX(wc) / cellW) + g.paletteCols + 1;
const zC = () => Math.max(1, Math.round(g.ghostC * view.z));
const zR = () => Math.max(1, Math.round(g.ghostR * view.z));

// ── placeholder text side ──────────────────────────────────────────────────
function emitPaletteGrid() {
  let out = '';
  for (let r = 0; r < g.bgRows; r++) {
    out += move(r + 2, 1) + run(ID_PALETTE, r, 0, g.paletteCols);
    if (r % 10 === 9) { process.stdout.write(out); out = ''; }
  }
  if (out) process.stdout.write(out);
}

// the canvas region holds BLANK cells — the texture floats beneath them
// (z<0), decor text renders above. Nothing to re-emit on pan, ever.
function emitCanvasBlank() {
  let out = '';
  for (let r = 0; r < g.bgRows; r++) {
    out += move(r + 2, g.paletteCols + 1) + ' '.repeat(g.canvasCols);
    if (r % 10 === 9) { process.stdout.write(out); out = ''; }
  }
  if (out) process.stdout.write(out);
}

// restore placeholder cells (palette or canvas, offset-aware) — decor erase
// and ghost erase both go through here
function restoreCells(srow, scolStart, n) {
  let out = move(srow, scolStart);
  let sc = scolStart;
  while (n > 0) {
    if (sc <= g.paletteCols) {
      const take = Math.min(n, g.paletteCols - sc + 1);
      out += run(ID_PALETTE, srow - 2, sc - 1, take);
      sc += take; n -= take;
    } else {
      out += ' '.repeat(n); // canvas cells are blank; the texture is below
      sc += n; n = 0;
    }
  }
  return out;
}

// ── instant decorations (text cells, zero rendering) ───────────────────────
let decor = [];
function clearDecor() {
  if (!decor.length) return;
  let out = '';
  for (const d of decor) out += restoreCells(d.row, d.col, d.n);
  decor = [];
  process.stdout.write(out);
}
function drawDecor(items) {
  let out = '';
  for (const it of items) {
    if (it.row < 2 || it.row > g.bgRows + 1) continue;
    let col = it.col, text = it.text;
    if (col <= g.paletteCols) { const cut = g.paletteCols + 1 - col; text = text.slice(cut); col = g.paletteCols + 1; }
    if (!text.length || col > g.bgCols) continue;
    if (col + [...text].length - 1 > g.bgCols) text = [...text].slice(0, g.bgCols - col + 1).join('');
    out += move(it.row, col) + BLUE + text + RESET;
    decor.push({ row: it.row, col, n: [...text].length });
  }
  process.stdout.write(out);
}
function setDecor(items) { clearDecor(); drawDecor(items); }

function nodeBrackets(n) {
  const top = sRow(n.r), left = sCol(n.c);
  const h = Math.max(2, Math.round(g.ghostR * view.z));
  const w = Math.max(2, Math.round(g.ghostC * view.z));
  return [
    { row: top, col: left, text: '┌' }, { row: top, col: left + w - 1, text: '┐' },
    { row: top + h - 1, col: left, text: '└' }, { row: top + h - 1, col: left + w - 1, text: '┘' },
  ];
}
function boxDecor(r, c, h, w) {
  const top = sRow(r), left = sCol(c);
  const bh = Math.max(2, Math.round(h * view.z));
  const bw = Math.max(2, Math.round(w * view.z));
  const items = [
    { row: top, col: left, text: '┌' + '─'.repeat(Math.max(0, bw - 2)) + '┐' },
    { row: top + bh - 1, col: left, text: '└' + '─'.repeat(Math.max(0, bw - 2)) + '┘' },
  ];
  for (let k = 1; k < bh - 1; k++) {
    items.push({ row: top + k, col: left, text: '│' });
    items.push({ row: top + k, col: left + bw - 1, text: '│' });
  }
  return items;
}
// live connector-follow: an elbow of box characters between two screen points
function elbowDecor(r1, c1, r2, c2) {
  const items = [];
  const mid = Math.round((c1 + c2) / 2);
  const h1lo = Math.min(c1, mid), h1hi = Math.max(c1, mid);
  if (h1hi - h1lo > 1) items.push({ row: r1, col: h1lo + 1, text: '─'.repeat(h1hi - h1lo - 1) });
  const h2lo = Math.min(mid, c2), h2hi = Math.max(mid, c2);
  if (h2hi - h2lo > 1) items.push({ row: r2, col: h2lo + 1, text: '─'.repeat(h2hi - h2lo - 1) });
  const vlo = Math.min(r1, r2), vhi = Math.max(r1, r2);
  for (let r = vlo + 1; r < vhi; r++) items.push({ row: r, col: mid, text: '│' });
  if (r1 !== r2) {
    items.push({ row: r1, col: mid, text: (r2 > r1) === (mid >= c1) ? (mid >= c1 ? '┐' : '┌') : (mid >= c1 ? '┘' : '└') });
    items.push({ row: r2, col: mid, text: r2 > r1 ? (c2 >= mid ? '└' : '┘') : (c2 >= mid ? '┌' : '┐') });
  }
  return items;
}

let activeText = null;
function refreshDecor() {
  const items = [];
  for (const id of selection) {
    const n = scene.nodes.find((x) => x.id === id);
    if (n) items.push(...nodeBrackets(n));
  }
  if (pendingConnect) {
    const n = scene.nodes.find((x) => x.id === pendingConnect);
    if (n) {
      items.push(...nodeBrackets(n));
      if (process.env.ARC_DEBUG) {
        try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
          `DBG bracket id=${n.id} n=(${n.r},${n.c}) sRow=${sRow(n.r)} sCol=${sCol(n.c)} px=${px.x.toFixed(1)},${px.y.toFixed(1)} win0=${win.worldR0},${win.worldC0} winz=${win.z} viewz=${view.z} f=${rasterScale().toFixed(4)}\n`, { flag: 'a' }); } catch {}
      }
    }
  }
  if (activeText != null && scene.texts[activeText]) {
    const t = scene.texts[activeText];
    const w = Math.max(2, Math.ceil(String(t.text).length * (t.size || 16) * 0.56 / cellW));
    items.push({ row: sRow(t.r), col: sCol(t.c) - 1, text: '‹' });
    items.push({ row: sRow(t.r), col: sCol(t.c) + Math.round(w * view.z), text: '›' });
  }
  setDecor(items);
}

// ── modes / ui state ───────────────────────────────────────────────────────
let filter = null;
let mode = 'normal';
let pendingConnect = null;
let rectAnchor = null;
let labelEdit = null;
let rectDrag = null;
let textDrag = null;
let lastClick = { key: null, t: 0 };
const selection = new Set();

// ── undo ───────────────────────────────────────────────────────────────────
const history = [];
function remember(snap) {
  history.push(snap ?? JSON.stringify(scene));
  if (history.length > 50) history.shift();
}
function undo() {
  if (!history.length) return;
  const s = JSON.parse(history.pop());
  scene.nodes = s.nodes; scene.edges = s.edges; scene.shapes = s.shapes; scene.texts = s.texts || [];
  selection.clear();
  saveScene(SCENE_PATH);
  redrawCanvas();
}

// ── renders (burst-collapsing queues; grid re-addressed after every) ───────
let viewJumpTo = null; // {r,c,z} teleport target ('0' reset etc.) — carries
// its own coordinates because syncView (driven by px) can clobber `view`
// between the request and the render that honors it
let cRunning = null, cQueued = false, sharpenQueued = false;
// sharpen=false (default): render at the DISPLAYED scale (win.z) when the
// raster is soft — content updates (drops, hole renders, edge chases) must
// never change what scale things appear at; "the drop is the drop".
// sharpen=true: the idle settle — render at view.z and let the crisp
// raster swap in. That is the ONLY moment resolution is allowed to change.
function redrawCanvas(sharpen = false) {
  scheduleSync(); // objects reflect the scene NOW; the raster follows
  if (sharpen) sharpenQueued = true;
  if (cRunning) { cQueued = true; return cRunning; }
  cRunning = (async () => {
    do {
      cQueued = false;
      // consume the teleport flag at ITERATION start: a render already in
      // flight when the jump was requested must land as continuity AND
      // leave the flag for the queued follow-up — clearing it at landing
      // let the stale flight eat the jump (the '0' teleport got undone)
      const jumped = viewJumpTo; viewJumpTo = null;
      if (jumped) { view.r = jumped.r; view.c = jumped.c; view.z = jumped.z; }
      try {
        // never start (or land) a render while ZOOM ACTIVITY owns the
        // display — not just the anim window, the whole gesture burst.
        // During zoom, everything is static placement scaling, period.
        while (zoomAnimTimer || Date.now() - lastZoomAt < 350)
          await new Promise((r) => setTimeout(r, 80));
        const doSharpen = sharpenQueued; sharpenQueued = false;
        const targetZ = (!doSharpen && !jumped && win && rasterScale() !== 1) ? win.z : view.z;
        const target = centeredWin(targetZ);
        if (process.env.ARC_DEBUG) {
          try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
            `DBG render z=${target.z} sharpen=${doSharpen} t=${Date.now()}\n`, { flag: 'a' }); } catch {}
        }
        const png = await renderCanvas(target, g, scene, { bake: 'static' });
        while (zoomAnimTimer || Date.now() - lastZoomAt < 350)
          await new Promise((r) => setTimeout(r, 80));
        // upload into the BACK buffer: the displayed image is untouched
        // for the whole transfer — no mid-swap wrong-region flash
        const nextImg = canvasImg === ID_CANVAS ? CANVAS_ALT : ID_CANVAS;
        await transmitData(nextImg, png);
        // now swap coordinate space + placement in one breath (microtask:
        // no timer can interleave between these lines)
        if (win && !jumped) {
          if (process.env.ARC_DEBUG) {
            try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
              `DBG land-pre px=${px.x.toFixed(2)},${px.y.toFixed(2)} world=${(win.worldC0+px.x/(cellW*win.z)).toFixed(3)},${(win.worldR0+px.y/(cellH*win.z)).toFixed(3)} oldW0=${win.worldC0},${win.worldR0} newW0=${target.worldC0},${target.worldR0}\n`, { flag: 'a' }); } catch {}
          }
          // continuity across ANY raster change (zoom included): world
          // floats are z-independent, so motion survives the swap exactly
          const so = cellW * win.z, svo = cellH * win.z;
          const sn = cellW * target.z, svn = cellH * target.z;
          const wc = win.worldC0 + px.x / so, wr = win.worldR0 + px.y / svo;
          const wcT = win.worldC0 + pxT.x / so, wrT = win.worldR0 + pxT.y / svo;
          // STALE-LANDING GUARD: the render centered on where the view was
          // when it STARTED; a fast drag can outrun the raster during the
          // ~1s trickled upload. If the current position falls outside the
          // new raster, clamping it would visibly jump the screen — so
          // throw this raster away (the old one is still displayed and
          // still world-correct) and immediately chase with a fresh render
          // centered on where the view is NOW.
          const nf = target.z / view.z;
          const nx = (wc - target.worldC0) * sn, ny = (wr - target.worldR0) * svn;
          if (nx < -0.5 || ny < -0.5 ||
              nx > target.cols * cellW - g.canvasCols * cellW * nf + 0.5 ||
              ny > target.rows * cellH - g.bgRows * cellH * nf + 0.5) {
            deleteImage(nextImg);
            if (process.env.ARC_DEBUG) {
              try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
                `DBG land-stale rejected nx=${nx.toFixed(2)},${ny.toFixed(2)} — rechasing\n`, { flag: 'a' }); } catch {}
            }
            cQueued = true;
            continue;
          }
          win = target;
          px.x = (wc - win.worldC0) * sn; px.y = (wr - win.worldR0) * svn;
          pxT.x = (wcT - win.worldC0) * sn; pxT.y = (wrT - win.worldR0) * svn;
          if (process.env.ARC_DEBUG) {
            try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
              `DBG land-post px=${px.x.toFixed(2)},${px.y.toFixed(2)} world=${(win.worldC0+px.x/(cellW*win.z)).toFixed(3)},${(win.worldR0+px.y/(cellH*win.z)).toFixed(3)}\n`, { flag: 'a' }); } catch {}
          }
        } else {
          // re-assert the jump target: syncView may have drifted `view`
          // during the ~1s render+upload window
          if (jumped) { view.r = jumped.r; view.c = jumped.c; view.z = jumped.z; }
          win = target;
          px.x = (view.c - win.worldC0) * win.z * cellW;
          px.y = (view.r - win.worldR0) * win.z * cellH;
          pxT.x = px.x; pxT.y = px.y;
        }
        clampPx(px); clampPx(pxT);
        // atomic swap: place the new image, then drop the old placement
        const oldImg = canvasImg;
        canvasImg = nextImg;
        placeCanvas();
        deletePlacement(oldImg, 1);
        deleteImage(oldImg);
        refreshDecor();
        if (rasterScale() !== 1) scheduleSettle(); // soft landing: sharpen on idle
      } catch {}
    } while (cQueued);
    cRunning = null;
  })();
  return cRunning;
}

let pRunning = null;
function redrawPalette() {
  if (pRunning) return pRunning;
  pRunning = (async () => {
    try {
      const png = await renderPalette(g);
      transmit(ID_PALETTE, png, g.paletteCols, g.bgRows);
    } catch {}
    pRunning = null;
  })();
  return pRunning;
}

// ── export ─────────────────────────────────────────────────────────────────
async function exportPng() {
  // SVG, not PNG: it needs no rasteriser (so arc keeps zero native
  // dependencies), it carries the nodes and connectors that now live as
  // terminal placements rather than in the canvas raster, and the result is
  // vector — it opens in Lucidchart, draw.io, Figma or a browser.
  try {
    const dir = join(dirname(fileURLToPath(import.meta.url)), '../exports');
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'arc-' + new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19) + '.svg');
    let minR = Infinity, minC = Infinity, maxR = -Infinity, maxC = -Infinity;
    const grow = (r0, c0, r1, c1) => { minR = Math.min(minR, r0); minC = Math.min(minC, c0); maxR = Math.max(maxR, r1); maxC = Math.max(maxC, c1); };
    for (const n of scene.nodes) grow(n.r, n.c, n.r + g.ghostR + 1, n.c + g.ghostC);
    for (const s of scene.shapes) grow(s.r, s.c, s.r + s.h, s.c + s.w);
    for (const t2 of scene.texts || []) grow(t2.r, t2.c, t2.r + 2, t2.c + 20);
    if (!isFinite(minR)) { minR = 0; minC = 0; maxR = 20; maxC = 40; }
    const R0 = minR - 2, C0 = minC - 4;
    const W = (maxC - minC + 8) * cellW, H = (maxR - minR + 4) * cellH;
    const X = (wc) => Math.round((wc - C0) * cellW), Y = (wr) => Math.round((wr - R0) * cellH);
    const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const iw = g.ghostC * cellW, ih = g.ghostR * cellH;
    const parts = [`<rect width="100%" height="100%" fill="#121212"/>`];
    for (const s of scene.shapes) {
      parts.push(`<rect x="${X(s.c)}" y="${Y(s.r)}" width="${s.w * cellW}" height="${s.h * cellH}" rx="10" fill="none" stroke="#4a4f5c" stroke-width="3"/>`);
    }
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    for (const e of scene.edges) {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b) continue;
      const ax = X(a.c) + iw / 2, ay = Y(a.r) + ih / 2, bx = X(b.c) + iw / 2, by = Y(b.r) + ih / 2;
      const mx = Math.round((ax + bx) / 2), sgn = bx >= mx ? 1 : -1;
      parts.push(`<path d="M ${ax} ${ay} L ${mx} ${ay} L ${mx} ${by} L ${bx} ${by}" fill="none" stroke="#5f6b85" stroke-width="3"/>`);
      parts.push(`<circle cx="${ax}" cy="${ay}" r="5" fill="#5f6b85"/>`);
      parts.push(`<polygon points="${bx},${by} ${bx - 14 * sgn},${by - 8} ${bx - 14 * sgn},${by + 8}" fill="#7aa2f7"/>`);
      if (e.label) {
        const lx = mx, ly = Math.round((ay + by) / 2), wp = Math.min(28, String(e.label).length + 2) * 8;
        parts.push(`<rect x="${lx - wp / 2}" y="${ly - 12}" width="${wp}" height="24" rx="6" fill="#121212" stroke="#333"/>`);
        parts.push(`<text x="${lx}" y="${ly + 5}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="13" fill="#9fb0d8">${esc(String(e.label).slice(0, 26))}</text>`);
      }
    }
    for (const n of scene.nodes) {
      const png = await iconPng(n.icon, iw, ih);
      parts.push(`<image x="${X(n.c)}" y="${Y(n.r)}" width="${iw}" height="${ih}" href="data:image/png;base64,${png.toString('base64')}"/>`);
      const label = n.label !== undefined ? n.label : (iconEntry(n.icon)?.name || n.icon);
      if (label) parts.push(`<text x="${X(n.c) + iw / 2}" y="${Y(n.r) + ih + cellH - 9}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="14" fill="#a8a8a8">${esc(String(label).slice(0, 20))}</text>`);
    }
    for (const t2 of scene.texts || []) {
      parts.push(`<text x="${X(t2.c)}" y="${Math.round(Y(t2.r) + 0.72 * cellH)}" font-family="Helvetica,Arial,sans-serif" font-size="${t2.size || 16}" fill="#cfcfcf">${esc(String(t2.text).slice(0, 120))}</text>`);
    }
    writeFileSync(file, `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${parts.join('')}</svg>`);
    process.stdout.write(move(1, 1) + '\x1b[K' + `${BLUE} sembl${RESET}  ${DIM}exported → ${file}${RESET}`);
  } catch (e) {
    process.stdout.write(move(1, 1) + '\x1b[K' + `${BLUE} sembl${RESET}  export failed: ${String(e.message).slice(0, 60)}`);
  }
  setTimeout(drawTitle, 2500);
}

// ── icon drag (screen-space ghost + live connector follow) ─────────────────
let drag = null; // {node, offR, offC, origR, origC, created, lastC0, pre}

// a drag is just "mutate the node's position and sync placements" — the
// node NEVER leaves the scene, its connectors are live objects, and the
// grab offset keeps the exact grip point under the pointer
function beginNodeDrag(node, r0, c0, created) {
  drag = { node, created: !!created,
    offR: s2wR(r0) - node.r, offC: s2wC(c0) - node.c,
    origR: node.r, origC: node.c, lastC0: c0, pre: null };
  ensureNodeSprite(node);
  scheduleSync();
}

function moveDrag(r0, c0) {
  const d = drag;
  if (!d) return;
  d.lastC0 = c0;
  const nr = s2wR(r0) - d.offR, nc = s2wC(c0) - d.offC;
  if (nr === d.node.r && nc === d.node.c) return;
  const dr = nr - d.node.r, dc = nc - d.node.c;
  if (mode === 'select' && selection.has(d.node.id) && selection.size > 1) {
    for (const id of selection) {
      const n = scene.nodes.find((x) => x.id === id);
      if (n && n !== d.node) { n.r += dr; n.c += dc; }
    }
  }
  d.node.r = nr; d.node.c = nc;
  syncObjects(); // node + connectors move THIS frame — nothing renders
}

async function endDrag(dropped) {
  const d = drag;
  drag = null;
  if (!d) return;
  if (dropped && d.lastC0 < g.paletteCols) {
    // released over the palette: delete (existing) / discard (created)
    remember(d.pre);
    scene.nodes.splice(scene.nodes.indexOf(d.node), 1);
    scene.edges = scene.edges.filter((e) => e.from !== d.node.id && e.to !== d.node.id);
    selection.delete(d.node.id);
  } else if (dropped) {
    remember(d.pre); // undo returns to the pre-drag scene
  } else {
    // cancelled (esc): restore exactly
    if (d.created) scene.nodes.splice(scene.nodes.indexOf(d.node), 1);
    else { d.node.r = d.origR; d.node.c = d.origC; }
  }
  saveScene(SCENE_PATH);
  refreshDecor();
  scheduleSync();
}

// ── hit tests (world space) ────────────────────────────────────────────────
function paletteHit(r0, c0) {
  if (c0 >= g.paletteCols) return null;
  for (const s of g.slots) {
    if (r0 >= s.r && r0 < s.r + g.ghostR && c0 >= s.c && c0 < s.c + g.ghostC) return s.name;
  }
  return null;
}
// SCREEN-space: a node is hit when the click lands inside its rendered
// rectangle (icon box, or the label pill under it — the name reads as part
// of the node). World-cell hit tests drifted up to a cell off the visual
// once px carried zoom fractions ("hitboxes are bad").
function findNode(r0, c0) {
  const cx = (c0 - g.paletteCols + 0.5) * cellW, cy = (r0 + 0.5) * cellH;
  if (process.env.ARC_DEBUG) {
    try {
      const n0 = scene.nodes[scene.nodes.length - 1];
      if (n0) writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
        `DBG hit cx=${cx.toFixed(1)} cy=${cy.toFixed(1)} | lastNode sx=${wScrX(n0.c).toFixed(1)} sy=${wScrY(n0.r).toFixed(1)} iw=${(g.ghostC * cellW * view.z).toFixed(1)} ih=${(g.ghostR * cellH * view.z).toFixed(1)} f=${rasterScale().toFixed(3)} viewz=${view.z.toFixed(3)} winz=${win.z.toFixed(3)} zoomAnim=${!!zoomState}\n`, { flag: 'a' });
    } catch {}
  }
  const iw = g.ghostC * cellW * effZoom(), ih = g.ghostR * cellH * effZoom();
  const labW = Math.max(iw * 2, 170);
  for (let i = scene.nodes.length - 1; i >= 0; i--) {
    const n = scene.nodes[i];
    const sx = wScrX(n.c), sy = wScrY(n.r);
    const onIcon = cy >= sy && cy < sy + ih && cx >= sx && cx < sx + iw;
    const onLabel = cy >= sy + ih && cy < sy + ih + cellH &&
                    cx >= sx + iw / 2 - labW / 2 && cx < sx + iw / 2 + labW / 2;
    if (onIcon || onLabel) return n;
  }
  return null;
}
function textHitIdx(r0, c0) {
  const cx = (c0 - g.paletteCols + 0.5) * cellW, cy = (r0 + 0.5) * cellH;
  for (let i = (scene.texts || []).length - 1; i >= 0; i--) {
    const t = scene.texts[i];
    const wpx = Math.max(2 * cellW, String(t.text).length * (t.size || 16) * 0.62) * effZoom();
    const sx = wScrX(t.c), sy = wScrY(t.r);
    if (cy >= sy && cy < sy + Math.max(cellH, cellH * effZoom()) && cx >= sx && cx < sx + wpx) return i;
  }
  return -1;
}
function edgeHitIdx(wr, wc) {
  const px = (wc + 0.5) * cellW, py = (wr + 0.5) * cellH;
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const cx = (n) => (n.c + g.ghostC / 2) * cellW;
  const cy = (n) => (n.r + g.ghostR / 2) * cellH;
  const dSeg = (x, y, x1, y1, x2, y2) => {
    const dx = x2 - x1, dy = y2 - y1, L2 = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / L2));
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy));
  };
  for (let i = scene.edges.length - 1; i >= 0; i--) {
    const a = byId.get(scene.edges[i].from), b = byId.get(scene.edges[i].to);
    if (!a || !b) continue;
    const fx = cx(a), fy = cy(a), tx = cx(b), ty = cy(b), mx = Math.round((fx + tx) / 2);
    if (Math.min(dSeg(px, py, fx, fy, mx, fy), dSeg(px, py, mx, fy, mx, ty), dSeg(px, py, mx, ty, tx, ty)) < cellH) return i;
  }
  return -1;
}
function shapeHitIdx(wr, wc) {
  for (let i = scene.shapes.length - 1; i >= 0; i--) {
    const s = scene.shapes[i];
    const inRows = wr >= s.r - 1 && wr <= s.r + s.h;
    const inCols = wc >= s.c - 1 && wc <= s.c + s.w;
    const onTB = inCols && (wr === s.r || wr === s.r + s.h - 1);
    const onLR = inRows && (Math.abs(wc - s.c) <= 1 || Math.abs(wc - (s.c + s.w - 1)) <= 1);
    if (onTB || onLR) return i;
  }
  return -1;
}

// ── title bar ──────────────────────────────────────────────────────────────
function drawTitle() {
  let s = move(1, 1) + '\x1b[K';
  const zTag = view.z !== 1 ? `  ${BLUE}z${view.z}${RESET}` : '';
  if (labelEdit) {
    s += `${BLUE} sembl · label${RESET}  ${labelEdit.q}${BLUE}▌${RESET}  ${DIM}enter saves · backspace edits${RESET}`;
  } else if (filter) {
    s += `${BLUE} sembl${RESET}  /${filter.q}${BLUE}▌${RESET}  ${DIM}searching ${MANIFEST.length} icons · enter keeps results${RESET}`;
  } else if (mode === 'connect') {
    s += `${BLUE} sembl · connect${RESET}${zTag}  ${DIM}click a node, then its target · double-click a line to label it · c exits${RESET}`;
  } else if (mode === 'rect') {
    s += `${BLUE} sembl · rectangle${RESET}${zTag}  ${DIM}drag a box on the canvas · r exits${RESET}`;
  } else if (mode === 'text') {
    s += `${BLUE} sembl · text${RESET}${zTag}  ${DIM}click where you want to write · t exits${RESET}`;
  } else if (mode === 'delete') {
    s += `${BLUE} sembl · delete${RESET}${zTag}  ${DIM}click a node, connector, box, or text to remove it · x exits${RESET}`;
  } else if (mode === 'select') {
    s += `${BLUE} sembl · select${RESET}${zTag}  ${DIM}click nodes to (de)select · drag moves all · x deletes all · s exits${RESET}`;
  } else {
    s += `${BLUE} sembl${RESET}${zTag}  ${DIM}drag icons · dbl-click renames · / search · c connect · r rect · t text · s select · x delete · u undo · e export · arrows pan · +-/ctrl+scroll zoom · q${RESET}`;
  }
  process.stdout.write(s);
}

// ── lifecycle ──────────────────────────────────────────────────────────────
function cleanup() {
  stopInput();
  deleteImage(ID_CANVAS);
  deleteImage(CANVAS_ALT);
  deleteImage(ID_GHOST);
  deleteImage(ID_PALETTE);
  process.stdout.write('\x1b[?25h\x1b[?1049l');
  process.exit(0);
}

// ── palette ────────────────────────────────────────────────────────────────
const CURATED = ['amazon-ec2', 'amazon-s3', 'aws-lambda', 'amazon-rds', 'amazon-vpc',
  'elastic-load', 'dynamodb', 'simple-queue', 'cloudfront', 'route-53',
  'api-gateway', 'kubernetes-service', 'elastic-container-service', 'fargate',
  'cloudwatch', 'elasticache',
  'user', 'users', 'server', 'building', 'world', 'router',
  'device-desktop', 'lock', 'mail', 'file-database', 'cloud', 'phone'];

function maxSlots() { return 2 * Math.floor((g.bgRows - 2) / 5); }
function defaultSlots() {
  const out = [];
  for (const term of CURATED) {
    const e = iconEntry(term) || searchIcons(term, 1)[0];
    if (e && !out.some((o) => o.id === e.id)) out.push({ id: e.id, label: e.name });
  }
  if (!out.length) return BUILTINS.map((b) => ({ id: b.name, label: b.name }));
  return out;
}
let slotEntries = defaultSlots();
function setSlots(list) {
  slotEntries = list;
  g.slots = list.slice(0, maxSlots()).map((e, i) => ({
    name: e.id,
    label: e.label,
    r: 1 + Math.floor(i / 2) * 5,
    c: i % 2 === 0 ? 2 : 12,
  }));
}
setSlots(slotEntries);

let filterTimer = null;
function applyFilter() {
  setSlots(filter && filter.q
    ? searchIcons(filter.q, maxSlots()).map((e) => ({ id: e.id, label: e.name }))
    : defaultSlots());
  drawTitle();
  // debounce the palette upload — one per typing pause, not per keystroke
  clearTimeout(filterTimer);
  filterTimer = setTimeout(redrawPalette, 140);
}

// animated zoom: the source rect scales over ~160ms (compositor-style,
// existing pixels), then the crisp render at the new raster swaps in
let zoomAnimTimer = null;
let zoomLock = false;
let lastZoomAt = 0;
// current gesture state while animating: visual scale/origin + target z.
// A wheel tick during the anim RETARGETS it (starts from the current
// visual frame) instead of being dropped — continuous wheeling reads as
// one smooth accelerating zoom, the way a browser accumulates deltas.
let zoomState = null; // {f, x, y, nz}
function setZoom(nz, anchor) {
  if (zoomState ? nz === zoomState.nz : nz === view.z) return;
  lastZoomAt = Date.now();
  zoomLock = true;
  const S0w = g.canvasCols * cellW, S0h = g.bgRows * cellH;
  const aOffX = anchor ? Math.max(0, Math.min(S0w, (anchor.c0 - g.paletteCols) * cellW)) : S0w / 2;
  const aOffY = anchor ? Math.max(0, Math.min(S0h, anchor.r0 * cellH)) : S0h / 2;
  // start EXACTLY at the current visual frame — mid-anim if retargeting
  const f0 = zoomState ? zoomState.f : rasterScale();
  const x0 = zoomState ? zoomState.x : px.x;
  const y0 = zoomState ? zoomState.y : px.y;
  const f1 = win.z / nz;               // target scale on the SAME raster
  const fxP = x0 + aOffX * f0, fyP = y0 + aOffY * f0;
  if (process.env.ARC_DEBUG) {
    try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
      `DBG zoom-in ${zoomState?'retarget':'fresh'} nz=${nz} viewz=${view.z} f0=${f0.toFixed(4)} aOff=${aOffX.toFixed(1)},${aOffY.toFixed(1)} anchorW=${(win.worldC0 + fxP/(cellW*win.z)).toFixed(3)},${(win.worldR0 + fyP/(cellH*win.z)).toFixed(3)}\n`, { flag: 'a' }); } catch {}
  }
  if (zoomAnimTimer) clearInterval(zoomAnimTimer);
  zoomState = { f: f0, x: x0, y: y0, nz };
  let t = 0;
  const steps = 8;
  zoomAnimTimer = setInterval(() => {
    t++;
    // NO caps, NO clamps: the anchor stays glued even when the view runs
    // past the raster — placeCanvasAt clips the placement instead
    const f = f0 + (f1 - f0) * (t / steps);
    const x = fxP - aOffX * f, y = fyP - aOffY * f;
    placeCanvasAt(x, y, f);
    zoomState.f = f; zoomState.x = x; zoomState.y = y;
    if (t >= steps) {
      clearInterval(zoomAnimTimer);
      zoomAnimTimer = null;
      // commit: pure state — the placement already shows the final frame
      view.z = nz;
      px.x = x; px.y = y;
      pxT.x = x; pxT.y = y;
      zoomState = null;
      if (process.env.ARC_DEBUG) {
        try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
          `DBG zoom-commit z=${nz} anchorW=${(win.worldC0 + (x + aOffX*f)/(cellW*win.z)).toFixed(3)},${(win.worldR0 + (y + aOffY*f)/(cellH*win.z)).toFixed(3)} px=${x.toFixed(1)},${y.toFixed(1)}\n`, { flag: 'a' }); } catch {}
      }
      syncView();
      refreshDecor();
      drawTitle();
      zoomLock = false;
      scheduleSettle();  // crisp raster arrives in the background when idle
    }
  }, 20);
}

function pan(drCells, dcCells) { // screen cells; eased by the anim loop
  pxT.x += dcCells * cellW;
  pxT.y += drCells * cellH;
  clampPx(pxT);
  ensureAnim();
  if (nearPxEdge()) redrawCanvas();
}

// mouse-drag panning: pixel-space target follows the pointer; the 60fps
// loop eases toward it and adds kinetic glide on release
let panDrag = null; // {lastR0, lastC0, lastT}
function panDragMove(r0, c0) {
  const dR = panDrag.lastR0 - r0, dC = panDrag.lastC0 - c0;
  if (!dR && !dC) return;
  const now = Date.now();
  const dt = Math.max(8, now - (panDrag.lastT || now));
  panDrag.lastR0 = r0; panDrag.lastC0 = c0; panDrag.lastT = now;
  const f = rasterScale();
  pxT.x += dC * cellW * f;
  pxT.y += dR * cellH * f;
  const hitEdge = rasterScale() === 1 &&
    (pxT.x <= 0 || pxT.x >= pxMaxX() || pxT.y <= 0 || pxT.y >= pxMaxY());
  clampPx(pxT);
  ensureAnim();
  scheduleSettle();
  // NO re-centers mid-drag (the upload would hitch the motion) — the
  // margins are the runway; only a hard rubber-band edge forces one
  if (hitEdge) redrawCanvas();
}

let resizeTimer = null;
function onResize() {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    computeGeometry();
    setSlots(slotEntries);
    process.stdout.write('\x1b[2J');
    decor = [];
    drawTitle();
    emitPaletteGrid();
    emitCanvasBlank();
    redrawPalette();
    redrawCanvas();
  }, 200);
}

async function main() {
  initTty();
  // uploads yield the channel to zoom gestures: placements must never
  // queue behind base64 while the user is zooming
  if (process.env.ARC_DEBUG) {
    setKittyDebug((m) => {
      try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'), `DBG kitty ${m} t=${Date.now()}\n`, { flag: 'a' }); } catch {}
    });
  }
  setChannelGate(async () => {
    while (zoomAnimTimer || Date.now() - lastZoomAt < 250) await new Promise((r) => setTimeout(r, 60));
  });
  loadScene(SCENE_PATH);
  process.stdout.write('\x1b[?1049h\x1b[?25l\x1b[2J');
  drawTitle();
  emitPaletteGrid();
  emitCanvasBlank();
  // PURGE legacy images: ids are GLOBAL to the terminal and survive dead
  // processes — a killed pre-object build can leave its ghost/patch/canvas
  // placements floating over this tab forever. Everything except casty's
  // id 1 is ours to reclaim; boot re-uploads all it needs afterwards.
  {
    let sweep = '';
    for (let i = 2; i <= 999; i++) sweep += `\x1b_Ga=d,d=I,i=${i},q=2;\x1b\\`;
    writeBatch(sweep);
  }
  ensurePrimitives();
  redrawPalette();
  await redrawCanvas();

  if (process.env.ARC_DEBUG) {
    try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
      `DBG geom cellW=${cellW} cellH=${cellH} ghostC=${g.ghostC} ghostR=${g.ghostR} paletteCols=${g.paletteCols}\n`, { flag: 'a' }); } catch {}
  }
  startInput((ev) => {
    // SAFETY NET: tmux only routes input to a pane that is actually on screen,
    // so any event proves visibility. If a focus-in was missed (or never sent),
    // this un-sticks the display instead of leaving the tab permanently dark.
    if (!focusVisible && ev.type !== 'focus') {
      focusVisible = true;
      placeCanvas();
      redrawCanvas(true);
    }
    if (ev.type === 'arrow') {
      pan(ev.dir === 'up' ? -6 : ev.dir === 'down' ? 6 : 0,
          ev.dir === 'left' ? -6 : ev.dir === 'right' ? 6 : 0);
      return;
    }
    if (ev.type === 'wheel') {
      if (ev.ctrl) { // ctrl+scroll (or trackpad pinch): zoom at the pointer
        const base = zoomState ? zoomState.nz : view.z;
        const bi = ZOOMS.indexOf(base);
        const nz = ev.dir < 0
          ? ZOOMS[Math.min(bi + 1, ZOOMS.length - 1)]
          : ZOOMS[Math.max(bi - 1, 0)];
        setZoom(nz, { r0: ev.row - 2, c0: ev.col - 1 });
        return;
      }
      pan(ev.shift ? 0 : ev.dir * 3, ev.shift ? ev.dir * 3 : 0);
      return;
    }
    if (ev.type === 'focus') {
      focusVisible = ev.on;
      if (ev.on) { placeCanvas(); redrawCanvas(true); } // fresh upload: passthrough drops hidden-pane transfers
      else { deletePlacement(canvasImg, 1); hideObjects(); }
      return;
    }

    const r0 = ev.row - 2, c0 = ev.col - 1;
    const wr = s2wR(r0), wc = s2wC(c0);

    switch (ev.type) {
      case 'down': {
        if (process.env.ARC_DEBUG) {
          try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
            `DBG down r0=${r0} c0=${c0} view=${view.r},${view.c},${view.z} px=${px.x.toFixed(1)},${px.y.toFixed(1)} pxT=${pxT.x.toFixed(1)},${pxT.y.toFixed(1)} win=${win.worldR0},${win.worldC0} anim=${!!animTimer}\n`, { flag: 'a' }); } catch {}
        }
        if (r0 < 0) break;
        if (mode === 'connect') {
          const n = c0 >= g.paletteCols ? findNode(r0, c0) : null;
          if (!n) { pendingConnect = null; refreshDecor(); break; }
          if (!pendingConnect) {
            pendingConnect = n.id;
            refreshDecor();
          } else if (pendingConnect !== n.id) {
            remember();
            scene.edges.push({ from: pendingConnect, to: n.id });
            pendingConnect = null;
            saveScene(SCENE_PATH);
            refreshDecor();
            redrawCanvas();
          }
          break;
        }
        if (mode === 'rect') {
          if (c0 >= g.paletteCols) rectAnchor = { wr, wc };
          break;
        }
        if (mode === 'text') {
          if (c0 < g.paletteCols) break;
          labelEdit = { kind: 'text', key: 'new', at: { wr, wc }, q: '' };
          mode = 'normal';
          drawTitle();
          break;
        }
        if (mode === 'delete') {
          if (c0 < g.paletteCols) break;
          const n = findNode(r0, c0);
          const dti = textHitIdx(r0, c0);
          if (n) {
            remember();
            scene.nodes.splice(scene.nodes.indexOf(n), 1);
            scene.edges = scene.edges.filter((e) => e.from !== n.id && e.to !== n.id);
            selection.delete(n.id);
          } else if (dti >= 0) {
            remember();
            scene.texts.splice(dti, 1);
          } else {
            const ei = edgeHitIdx(wr, wc);
            if (ei >= 0) { remember(); scene.edges.splice(ei, 1); }
            else {
              const si = shapeHitIdx(wr, wc);
              if (si >= 0) { remember(); scene.shapes.splice(si, 1); }
              else break;
            }
          }
          saveScene(SCENE_PATH);
          redrawCanvas();
          break;
        }
        // normal + select
        const preSnap = JSON.stringify(scene);
        const p = paletteHit(r0, c0);
        if (p) {
          const pre0 = preSnap;
          const node = { id: nodeId(), icon: p, r: s2wR(r0 - 2), c: s2wC(c0 - Math.floor(zC() / 2)), label: iconEntry(p)?.name || p };
          scene.nodes.push(node);
          beginNodeDrag(node, r0, c0, true);
          drag.pre = pre0;
          break;
        }
        if (c0 < g.paletteCols) break;
        const hitN = findNode(r0, c0);
        if (hitN) {
          const key = 'n:' + hitN.id;
          const now = Date.now();
          if (lastClick.key === key && now - lastClick.t < 450) {
            lastClick = { key: null, t: 0 };
            labelEdit = {
              kind: 'node', key: hitN.id,
              q: hitN.label !== undefined ? String(hitN.label) : (iconEntry(hitN.icon)?.name || hitN.icon),
            };
            drawTitle();
            break;
          }
          lastClick = { key, t: now };
          if (mode === 'select' && !selection.has(hitN.id)) {
            selection.add(hitN.id);
            refreshDecor();
            break;
          }
          activeText = null;
          refreshDecor();
          beginNodeDrag(hitN, r0, c0, false);
          drag.pre = preSnap;
          break;
        }
        if (mode === 'select') { selection.clear(); refreshDecor(); break; }
        const ti = textHitIdx(r0, c0);
        if (ti >= 0) {
          const key = 't:' + ti;
          const now = Date.now();
          if (lastClick.key === key && now - lastClick.t < 450) {
            lastClick = { key: null, t: 0 };
            labelEdit = { kind: 'text', key: ti, q: String(scene.texts[ti].text) };
            drawTitle();
          } else {
            lastClick = { key, t: now };
            textDrag = { idx: ti, offR: wr - scene.texts[ti].r, offC: wc - scene.texts[ti].c, pre: preSnap, cur: null };
            activeText = ti;
            refreshDecor();
          }
          break;
        }
        const ei = edgeHitIdx(wr, wc);
        if (ei >= 0) {
          const key = 'e:' + ei;
          const now = Date.now();
          if (lastClick.key === key && now - lastClick.t < 450) {
            lastClick = { key: null, t: 0 };
            labelEdit = { kind: 'edge', key: ei, q: String(scene.edges[ei].label || '') };
            drawTitle();
          } else {
            lastClick = { key, t: now };
          }
          break;
        }
        const si = shapeHitIdx(wr, wc);
        if (si >= 0) {
          const s = scene.shapes[si];
          const corner = wr >= s.r + s.h - 2 && wc >= s.c + s.w - 3;
          rectDrag = { idx: si, kind: corner ? 'resize' : 'move', offR: wr - s.r, offC: wc - s.c, pre: preSnap, cur: null };
        } else {
          // empty canvas: grab the page — web-style drag panning
          if (activeText != null) { activeText = null; refreshDecor(); }
          panDrag = { lastR0: r0, lastC0: c0, lastT: Date.now() };
          gliding = false;
          vel.x = 0; vel.y = 0;
          clearDecor(); // marks are screen-anchored; they'd drift over the moving page
        }
        break;
      }
      case 'drag':
        if (drag) moveDrag(r0, c0);
        else if (textDrag) {
          const t = scene.texts[textDrag.idx];
          if (!t) { textDrag = null; break; }
          textDrag.cur = { r: wr - textDrag.offR, c: wc - textDrag.offC };
          setDecor([{ row: sRow(textDrag.cur.r), col: sCol(textDrag.cur.c), text: String(t.text).slice(0, 60) }]);
        }
        else if (rectDrag) {
          const s = scene.shapes[rectDrag.idx];
          if (!s) { rectDrag = null; break; }
          if (rectDrag.kind === 'move') {
            rectDrag.cur = { r: wr - rectDrag.offR, c: wc - rectDrag.offC, h: s.h, w: s.w };
          } else {
            rectDrag.cur = { r: s.r, c: s.c, h: Math.max(2, wr - s.r + 1), w: Math.max(3, wc - s.c + 1) };
          }
          setDecor(boxDecor(rectDrag.cur.r, rectDrag.cur.c, rectDrag.cur.h, rectDrag.cur.w));
        } else if (mode === 'rect' && rectAnchor) {
          setDecor(boxDecor(
            Math.min(rectAnchor.wr, wr), Math.min(rectAnchor.wc, wc),
            Math.abs(wr - rectAnchor.wr) + 1, Math.abs(wc - rectAnchor.wc) + 1));
        } else if (panDrag) {
          panDragMove(r0, c0);
        }
        break;
      case 'up': {
        if (panDrag) {
          if (process.env.ARC_DEBUG) {
            try { writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
              `DBG release px=${px.x.toFixed(2)},${px.y.toFixed(2)} pxT=${pxT.x.toFixed(2)},${pxT.y.toFixed(2)} world=${(win.worldC0+px.x/(cellW*win.z)).toFixed(3)},${(win.worldR0+px.y/(cellH*win.z)).toFixed(3)} scale=${rasterScale().toFixed(3)}\n`, { flag: 'a' }); } catch {}
          }
          // release = stop DEAD, exactly where the view is right now —
          // no glide, no settle drift (kinetic glide felt erratic with
          // cell-quantized velocity; the page must stay where you left it)
          panDrag = null;
          pxT.x = px.x; pxT.y = px.y;
          vel.x = 0; vel.y = 0;
          gliding = false;
          refreshDecor();
          if (nearPxEdge()) redrawCanvas(); // re-center now, not mid-drag
          break;
        }
        if (mode === 'rect' && rectAnchor) {
          const r = Math.min(rectAnchor.wr, wr), c = Math.min(rectAnchor.wc, wc);
          const h = Math.abs(wr - rectAnchor.wr) + 1, w = Math.abs(wc - rectAnchor.wc) + 1;
          rectAnchor = null;
          clearDecor();
          if (h >= 2 && w >= 3) { remember(); scene.shapes.push({ type: 'rect', r, c, h, w }); saveScene(SCENE_PATH); }
          mode = 'normal';
          drawTitle();
          redrawCanvas();
          break;
        }
        if (textDrag) {
          const td = textDrag;
          textDrag = null;
          if (td.cur && scene.texts[td.idx]) {
            remember(td.pre);
            scene.texts[td.idx].r = td.cur.r;
            scene.texts[td.idx].c = td.cur.c;
            saveScene(SCENE_PATH);
            redrawCanvas();
          }
          break;
        }
        if (rectDrag) {
          const rd = rectDrag;
          rectDrag = null;
          if (rd.cur && scene.shapes[rd.idx]) {
            remember(rd.pre);
            Object.assign(scene.shapes[rd.idx], { r: rd.cur.r, c: rd.cur.c, h: rd.cur.h, w: rd.cur.w });
            saveScene(SCENE_PATH);
            clearDecor();
            redrawCanvas();
          }
          break;
        }
        if (drag) endDrag(true);
        break;
      }
      case 'key': {
        const ch = ev.ch;
        if (ch === '\x03') { cleanup(); break; }
        if (ch === '\x1b') { // esc: back to normal from anything, no save
          labelEdit = null;
          filter = null;
          mode = 'normal';
          pendingConnect = null;
          rectAnchor = null;
          panDrag = null;
          activeText = null;
          setSlots(defaultSlots());
          clearDecor();
          refreshDecor();
          drawTitle();
          redrawPalette();
          break;
        }
        if (labelEdit) {
          if (ch === '\r') {
            remember();
            if (labelEdit.kind === 'node') {
              const n = scene.nodes.find((x) => x.id === labelEdit.key);
              if (n) n.label = labelEdit.q;
            } else if (labelEdit.kind === 'text') {
              if (labelEdit.key === 'new') {
                if (labelEdit.q.trim()) scene.texts.push({ r: labelEdit.at.wr, c: labelEdit.at.wc, text: labelEdit.q });
                else history.pop();
              } else if (scene.texts[labelEdit.key]) {
                if (labelEdit.q.trim()) scene.texts[labelEdit.key].text = labelEdit.q;
                else scene.texts.splice(labelEdit.key, 1);
              }
            } else if (scene.edges[labelEdit.key]) {
              scene.edges[labelEdit.key].label = labelEdit.q;
            }
            saveScene(SCENE_PATH);
            redrawCanvas();
            labelEdit = null;
            drawTitle();
          } else if (ch === '\x7f') { labelEdit.q = labelEdit.q.slice(0, -1); drawTitle(); }
          else if (ch >= ' ') { labelEdit.q += ch; drawTitle(); }
          break;
        }
        if (filter) {
          if (ch === '\r') { filter = null; drawTitle(); }
          else if (ch === '\x7f') { filter.q = filter.q.slice(0, -1); applyFilter(); }
          else if (ch >= ' ') { filter.q += ch; applyFilter(); }
          break;
        }
        if (ch === 'q') cleanup();
        else if (ch === '/') { filter = { q: '' }; applyFilter(); }
        else if (ch === 'c') { mode = mode === 'connect' ? 'normal' : 'connect'; pendingConnect = null; activeText = null; refreshDecor(); drawTitle(); }
        else if (ch === 'r') { mode = mode === 'rect' ? 'normal' : 'rect'; rectAnchor = null; activeText = null; clearDecor(); refreshDecor(); drawTitle(); }
        else if (ch === 't') { mode = mode === 'text' ? 'normal' : 'text'; activeText = null; refreshDecor(); drawTitle(); }
        else if (ch === 's') {
          mode = mode === 'select' ? 'normal' : 'select';
          if (mode === 'normal') selection.clear();
          activeText = null;
          refreshDecor();
          drawTitle();
        }
        else if (ch === 'x') {
          if (mode === 'select' && selection.size) {
            remember();
            scene.nodes = scene.nodes.filter((n) => !selection.has(n.id));
            scene.edges = scene.edges.filter((e) => !selection.has(e.from) && !selection.has(e.to));
            selection.clear();
            activeText = null;
            saveScene(SCENE_PATH);
            refreshDecor();
            redrawCanvas();
          } else {
            mode = mode === 'delete' ? 'normal' : 'delete';
            activeText = null;
            refreshDecor();
            drawTitle();
          }
        }
        else if (ch === 'u') { activeText = null; undo(); }
        else if (ch === 'e') exportPng();
        else if (ch === '+' || ch === '=') {
          if (activeText != null && scene.texts[activeText]) {
            remember();
            const t = scene.texts[activeText];
            t.size = Math.min(64, (t.size || 16) + 3);
            saveScene(SCENE_PATH);
            refreshDecor();
            redrawCanvas();
          } else { const b = zoomState ? zoomState.nz : view.z; setZoom(ZOOMS[Math.min(ZOOMS.indexOf(b) + 1, ZOOMS.length - 1)]); }
        }
        else if (ch === '-') {
          if (activeText != null && scene.texts[activeText]) {
            remember();
            const t = scene.texts[activeText];
            t.size = Math.max(10, (t.size || 16) - 3);
            saveScene(SCENE_PATH);
            refreshDecor();
            redrawCanvas();
          } else { const b = zoomState ? zoomState.nz : view.z; setZoom(ZOOMS[Math.max(ZOOMS.indexOf(b) - 1, 0)]); }
        }
        else if (ch === '0') { view.r = 0; view.c = 0; view.z = 1; viewJumpTo = { r: 0, c: 0, z: 1 }; drawTitle(); redrawCanvas(true); }
        break;
      }
    }
  });

  process.stdout.on('resize', onResize);
  process.on('SIGTERM', cleanup);
  process.on('SIGHUP', cleanup);
  const crash = (e) => {
    try {
      writeFileSync(join(dirname(fileURLToPath(import.meta.url)), '../arc.log'),
        `${new Date().toISOString()} ${e?.stack || e}\n`, { flag: 'a' });
    } catch {}
    cleanup();
  };
  process.on('uncaughtException', crash);
  process.on('unhandledRejection', crash);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  main();
}
