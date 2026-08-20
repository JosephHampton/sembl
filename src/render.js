// render.js — every image arc sends to the terminal, drawn with the pure-JS
// raster toolkit. No native dependency: node:zlib compresses, png.js encodes,
// and the glyph atlas supplies text. Exports are unchanged from the sharp
// version so the display layer above this file did not have to move.
import { makeBuf, blit, fillRect, fillCircle, fillTriangle, strokeRoundRect, drawText, textMetrics } from './raster.js';
import { encodePng } from './png.js';
import { iconRgba, iconEntry } from './icons.js';

const rgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16), 255];
const BG = rgb('#121212'), DOT = rgb('#262626'), SHAPE = rgb('#4a4f5c');
const PAL_BG = rgb('#171717'), PAL_EDGE = rgb('#2e2e2e');
const LINE = rgb('#5f6b85'), ARROW = rgb('#7aa2f7'), PILL_BG = rgb('#121212'), PILL_EDGE = rgb('#333333');

const _sprites = new Map();
const _bases = new Map();
const _pills = new Map();
const _ghosts = new Map();

/** The dot-grid background, cached per pixel size. Pure arithmetic — this is
 *  all that is left of what used to be an SVG tiled by libvips. */
function base(W, H, cellW, cellH) {
  const key = `${W}x${H}x${cellW}x${cellH}`;
  if (_bases.has(key)) return _bases.get(key);
  const buf = makeBuf(W, H, BG);
  for (let y = 2; y < H; y += cellH * 2)
    for (let x = 2; x < W; x += cellW * 2) fillCircle(buf, W, H, x, y, 1.6, DOT);
  if (_bases.size > 4) _bases.clear();
  _bases.set(key, buf);
  return buf;
}

/** Icon plus its name, the unit every node is drawn from. Labels sit at a
 *  screen-constant size so they stay readable at any zoom. */
export function nodeSpriteRgba(icon, label, iconW, iconH, cellH, labW) {
  const key = `${icon}|${label}|${iconW}x${iconH}|${labW}|${cellH}`;
  if (_sprites.has(key)) return _sprites.get(key);
  const w = Math.max(labW, iconW), h = iconH + (label ? cellH : 0);
  const buf = makeBuf(w, h);
  blit(buf, w, h, iconRgba(icon, iconW, iconH), iconW, iconH, Math.round((w - iconW) / 2), 0);
  if (label) {
    const m = textMetrics(14);
    drawText(buf, w, h, String(label).slice(0, 20), Math.round(w / 2), iconH + (cellH - 9) - m.baseline, 14, '#a8a8a8', 'centre');
  }
  const out = { buf, w, h };
  if (_sprites.size > 300) _sprites.clear();
  _sprites.set(key, out);
  return out;
}

export async function nodeSprite(icon, label, iconW, iconH, cellH, labW) {
  const { buf, w, h } = nodeSpriteRgba(icon, label, iconW, iconH, cellH, labW);
  return encodePng(buf, w, h);
}

/** The node image as placed on the canvas, padded so a placement can extend
 *  its source rect into transparent space instead of stretching. */
export async function ghostSprite(icon, label, z, gg) {
  const ck = `${icon}|${label}|${z}|${gg.cellW}x${gg.cellH}`;
  if (_ghosts.has(ck)) return _ghosts.get(ck);
  const iconW = Math.round(gg.ghostC * z * gg.cellW);
  const iconH = Math.round(gg.ghostR * z * gg.cellH);
  const labW = Math.max(iconW * 2, 170);
  const wPx = Math.max(labW, iconW), hPx = iconH + (label ? gg.cellH : 0);
  const cols = Math.ceil(wPx / gg.cellW), rows = Math.ceil(hPx / gg.cellH);
  const padW = (cols + 4) * gg.cellW, padH = (rows + 4) * gg.cellH;
  const src = nodeSpriteRgba(icon, label, iconW, iconH, gg.cellH, labW);
  const buf = makeBuf(padW, padH);
  blit(buf, padW, padH, src.buf, src.w, src.h, 0, 0);
  const out = { png: encodePng(buf, padW, padH), cols, rows, padW, padH,
    anchorPx: Math.round((wPx - iconW) / 2), iconW, iconH };
  if (_ghosts.size > 120) _ghosts.clear();
  _ghosts.set(ck, out);
  return out;
}

/** Connector parts: uniform strips that stretch losslessly, plus the two
 *  arrowheads and the origin dot. */
export async function stripSprites(cellW, cellH, colour) {
  const col = colour ? rgb(colour) : LINE;
  const hW = 4096, hH = 2 * cellH;
  const H = makeBuf(hW, hH);
  fillRect(H, hW, hH, 0, Math.floor(cellH / 2) - 1, 2048, 3, col);
  const vW = 2 * cellW, vH = 4096;
  const V = makeBuf(vW, vH);
  fillRect(V, vW, vH, Math.floor(cellW / 2) - 1, 0, 3, 2048, col);
  const aw = 16 + 2 * cellW, ah = 18 + 2 * cellH;
  const arR = makeBuf(aw, ah); fillTriangle(arR, aw, ah, [[16, 9], [2, 1], [2, 17]], ARROW);
  const arL = makeBuf(aw, ah); fillTriangle(arL, aw, ah, [[0, 9], [14, 1], [14, 17]], ARROW);
  const dw = 12 + 2 * cellW, dh = 12 + 2 * cellH;
  const dot = makeBuf(dw, dh); fillCircle(dot, dw, dh, 6, 6, 5, col);
  return {
    H: encodePng(H, hW, hH), V: encodePng(V, vW, vH),
    arR: encodePng(arR, aw, ah), arL: encodePng(arL, aw, ah), dot: encodePng(dot, dw, dh),
    arrowPad: { w: aw, h: ah }, dotPad: { w: dw, h: dh },
  };
}

/** The pill an edge label sits in. */
export async function edgeLabelSprite(text, cellW, cellH) {
  const key = String(text).slice(0, 26);
  if (_pills.has(key)) return _pills.get(key);
  const wpx = Math.min(28, key.length + 2) * 8, h = 24;
  const padW = Math.ceil(wpx / cellW + 1) * cellW, padH = Math.ceil(h / cellH + 1) * cellH;
  const buf = makeBuf(padW, padH);
  fillRect(buf, padW, padH, 1, 1, wpx - 2, h - 2, PILL_BG);
  strokeRoundRect(buf, padW, padH, 0, 0, wpx, h, 6, 1, PILL_EDGE);
  const m = textMetrics(13);
  drawText(buf, padW, padH, key, Math.round(wpx / 2), 17 - m.baseline, 13, '#9fb0d8', 'centre');
  const out = { png: encodePng(buf, padW, padH), wPx: wpx, hPx: h, padW, padH };
  if (_pills.size > 200) _pills.clear();
  _pills.set(key, out);
  return out;
}

/** The canvas raster. With the object model this carries only the static
 *  layer — dot grid, shapes and free text; nodes and connectors are real
 *  placements drawn by the display layer. */
export async function renderCanvas(win, gg, sc, opts = {}) {
  void opts;
  const { cellW, cellH } = gg;
  const z = win.z;
  const W = win.cols * cellW, H = win.rows * cellH;
  const X = (wc) => (wc - win.worldC0) * z * cellW;
  const Y = (wr) => (wr - win.worldR0) * z * cellH;
  const buf = Buffer.from(base(W, H, cellW, cellH)); // copy: the cache stays clean

  for (const s of sc.shapes || []) {
    strokeRoundRect(buf, W, H, Math.round(X(s.c)), Math.round(Y(s.r)),
      Math.round(s.w * z * cellW), Math.round(s.h * z * cellH), 10, 3, SHAPE);
  }
  for (const t of sc.texts || []) {
    const fs = Math.max(10, Math.round((t.size || 16) * z));
    const m = textMetrics(fs);
    drawText(buf, W, H, String(t.text).slice(0, 120),
      Math.round(X(t.c)), Math.round(Y(t.r) + 0.72 * z * cellH) - m.baseline, fs, '#cfcfcf');
  }
  return encodePng(buf, W, H);
}

/** The palette strip down the left. */
let _palKey = '', _palPng = null;
export async function renderPalette(gg) {
  const { cellW, cellH, paletteCols, slots, ghostC, ghostR } = gg;
  const H = gg.bgRows * cellH, palW = paletteCols * cellW;
  const key = `${paletteCols}|${H}|${slots.map((s) => s.name + '@' + s.r + s.c).join(',')}`;
  if (_palKey === key) return _palPng;
  const buf = makeBuf(palW, H, PAL_BG);
  fillRect(buf, palW, H, palW - 2, 0, 2, H, PAL_EDGE);
  const slotW = ghostC * cellW, slotIconH = (ghostR - 1) * cellH;
  for (const s of slots) {
    blit(buf, palW, H, iconRgba(s.name, slotW, slotIconH), slotW, slotIconH, s.c * cellW, s.r * cellH);
    if (s.label) {
      const m = textMetrics(13);
      drawText(buf, palW, H, String(s.label).slice(0, 15), s.c * cellW + Math.round(slotW / 2),
        (s.r + ghostR - 1) * cellH + (cellH - 9) - m.baseline, 13, '#8a8a8a', 'centre');
    }
  }
  _palPng = encodePng(buf, palW, H);
  _palKey = key;
  return _palPng;
}

export { iconEntry };
