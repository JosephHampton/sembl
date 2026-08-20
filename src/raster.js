// raster.js — the pure-JS drawing surface that replaces sharp. Everything arc
// composites is a blit into a raw RGBA buffer; node:zlib does the compression
// and png.js does the encoding, so there is no native dependency anywhere.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

export const makeBuf = (w, h, rgba = [0, 0, 0, 0]) => {
  const b = Buffer.alloc(w * h * 4);
  if (rgba[3]) for (let i = 0; i < b.length; i += 4) { b[i] = rgba[0]; b[i+1] = rgba[1]; b[i+2] = rgba[2]; b[i+3] = rgba[3]; }
  return b;
};

/** Source-over alpha blit of src (sw x sh) into dst (dw x dh) at (dx, dy). */
export function blit(dst, dw, dh, src, sw, sh, dx, dy, tint) {
  for (let y = 0; y < sh; y++) {
    const ty = dy + y;
    if (ty < 0 || ty >= dh) continue;
    for (let x = 0; x < sw; x++) {
      const tx = dx + x;
      if (tx < 0 || tx >= dw) continue;
      const si = (y * sw + x) * 4, di = (ty * dw + tx) * 4;
      const a = src[si + 3] / 255;
      if (a === 0) continue;
      const sr = tint ? tint[0] : src[si], sg = tint ? tint[1] : src[si+1], sb = tint ? tint[2] : src[si+2];
      if (a === 1) { dst[di] = sr; dst[di+1] = sg; dst[di+2] = sb; dst[di+3] = 255; continue; }
      const ia = 1 - a;
      dst[di] = sr * a + dst[di] * ia;
      dst[di+1] = sg * a + dst[di+1] * ia;
      dst[di+2] = sb * a + dst[di+2] * ia;
      dst[di+3] = Math.max(dst[di+3], Math.round(a * 255));
    }
  }
}

export function fillRect(dst, dw, dh, x0, y0, w, h, [r, g, b, a = 255]) {
  // Snap to whole pixels. Looping from a fractional x0/y0 produced fractional
  // buffer indices, and writing to one is silently dropped, so anything drawn
  // at a non-integer position (every line once zoom is not 1) vanished.
  const xa = Math.max(0, Math.round(x0)), ya = Math.max(0, Math.round(y0));
  const xb = Math.min(dw, Math.round(x0 + w)), yb = Math.min(dh, Math.round(y0 + h));
  for (let y = ya; y < yb; y++)
    for (let x = xa; x < xb; x++) {
      const i = (y * dw + x) * 4;
      dst[i] = r; dst[i+1] = g; dst[i+2] = b; dst[i+3] = a;
    }
}

// ── text, from the pre-baked atlas (no font engine at runtime) ──────────────
let ATLAS = null;
function atlas() {
  if (!ATLAS) {
    // A packaged build injects the atlas so the executable is self-contained;
    // running from source reads it off disk.
    const embedded = globalThis.__SEMBL_ASSETS__;
    const meta = embedded
      ? JSON.parse(Buffer.from(embedded['atlas.json'], 'base64').toString('utf8'))
      : JSON.parse(readFileSync(join(ROOT, 'assets/atlas.json'), 'utf8'));
    const bin = embedded
      ? Buffer.from(embedded['atlas.bin'], 'base64')
      : readFileSync(join(ROOT, 'assets/atlas.bin'));
    ATLAS = { meta, raw: inflateSync(bin) };
  }
  return ATLAS;
}
const hex = (c) => [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)];

/** Bilinear resample of an RGBA buffer. */
export function scaleTo(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return src;
  const out = Buffer.alloc(dw * dh * 4);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, (y + 0.5) * fy - 0.5), y0 = Math.max(0, Math.floor(sy)), y1 = Math.min(sh - 1, y0 + 1), wy = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, (x + 0.5) * fx - 0.5), x0 = Math.max(0, Math.floor(sx)), x1 = Math.min(sw - 1, x0 + 1), wx = sx - x0;
      const i00 = (y0 * sw + x0) * 4, i01 = (y0 * sw + x1) * 4, i10 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
      const di = (y * dw + x) * 4;
      for (let c = 0; c < 4; c++) {
        const top = src[i00 + c] * (1 - wx) + src[i01 + c] * wx;
        const bot = src[i10 + c] * (1 - wx) + src[i11 + c] * wx;
        out[di + c] = Math.round(top * (1 - wy) + bot * wy);
      }
    }
  }
  return out;
}

/** Nearest baked atlas size at or above `size` (text scales down more cleanly). */
function baseSize(size) {
  const avail = Object.keys(atlas().meta.sizes).map(Number).sort((a, b) => a - b);
  return avail.find((s) => s >= size) ?? avail[avail.length - 1];
}

/** Glyph box height and baseline offset for a size — lets callers line text
 *  up the way the old SVG `y=` baseline did. */
export function textMetrics(size) {
  const meta = atlas().meta.sizes;
  const s = meta[size] || meta[baseSize(size)];
  const k = meta[size] ? 1 : size / baseSize(size);
  return { ch: Math.round(s.ch * k), baseline: Math.round(s.ch * 0.72 * k) };
}

/** Filled circle (edge dots). */
export function fillCircle(dst, dw, dh, cx, cy, rad, [r, g, b, a = 255]) {
  for (let y = Math.max(0, Math.floor(cy - rad)); y <= Math.min(dh - 1, Math.ceil(cy + rad)); y++)
    for (let x = Math.max(0, Math.floor(cx - rad)); x <= Math.min(dw - 1, Math.ceil(cx + rad)); x++) {
      const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
      if (d > rad + 0.5) continue;
      const cov = Math.min(1, Math.max(0, rad + 0.5 - d));
      const i = (y * dw + x) * 4, ia = 1 - cov;
      dst[i] = r * cov + dst[i] * ia; dst[i+1] = g * cov + dst[i+1] * ia;
      dst[i+2] = b * cov + dst[i+2] * ia; dst[i+3] = Math.max(dst[i+3], Math.round(cov * a));
    }
}

/** Filled triangle (arrowheads), scanline fill. */
export function fillTriangle(dst, dw, dh, pts, [r, g, b, a = 255]) {
  const ys = pts.map((p) => p[1]);
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(dh - 1, Math.ceil(Math.max(...ys))); y++) {
    const xs = [];
    for (let i = 0; i < 3; i++) {
      const [x1, y1] = pts[i], [x2, y2] = pts[(i + 1) % 3];
      if ((y1 <= y && y2 > y) || (y2 <= y && y1 > y)) xs.push(x1 + ((y - y1) / (y2 - y1)) * (x2 - x1));
    }
    if (xs.length < 2) continue;
    for (let x = Math.max(0, Math.round(Math.min(...xs))); x <= Math.min(dw - 1, Math.round(Math.max(...xs))); x++) {
      const i = (y * dw + x) * 4;
      dst[i] = r; dst[i+1] = g; dst[i+2] = b; dst[i+3] = a;
    }
  }
}

/** Rounded-rectangle outline, matching the SVG stroke the shapes used. */
export function strokeRoundRect(dst, dw, dh, x0, y0, w, h, rad, sw, col) {
  const inR = Math.min(rad, Math.min(w, h) / 2);
  for (let t = 0; t < sw; t++) {
    const x = x0 + t, y = y0 + t, ww = w - 2 * t, hh = h - 2 * t;
    if (ww <= 0 || hh <= 0) break;
    fillRect(dst, dw, dh, x + inR, y, Math.max(0, ww - 2 * inR), 1, col);
    fillRect(dst, dw, dh, x + inR, y + hh - 1, Math.max(0, ww - 2 * inR), 1, col);
    fillRect(dst, dw, dh, x, y + inR, 1, Math.max(0, hh - 2 * inR), col);
    fillRect(dst, dw, dh, x + ww - 1, y + inR, 1, Math.max(0, hh - 2 * inR), col);
  }
  // corners: quarter arcs drawn directly (simpler and exact)
  if (inR > 0) {
    const corners = [[x0 + inR, y0 + inR, Math.PI, 1.5 * Math.PI], [x0 + w - inR, y0 + inR, 1.5 * Math.PI, 2 * Math.PI],
                     [x0 + w - inR, y0 + h - inR, 0, 0.5 * Math.PI], [x0 + inR, y0 + h - inR, 0.5 * Math.PI, Math.PI]];
    for (const [cx, cy, a0, a1] of corners)
      for (let a = a0; a <= a1; a += 0.01)
        for (let t = 0; t < sw; t++) {
          const rr = inR - t - 0.5;
          const px = Math.round(cx + Math.cos(a) * rr), py = Math.round(cy + Math.sin(a) * rr);
          fillRect(dst, dw, dh, px, py, 1, 1, col);
        }
  }
}

export function textWidth(text, size) {
  const meta = atlas().meta.sizes;
  if (!meta[size]) { const bs = baseSize(size); return Math.round(textWidth(text, bs) * (size / bs)); }
  const s = meta[size];
  let w = 0;
  for (const ch of String(text)) {
    const c = ch.charCodeAt(0);
    w += c < s.first || c > s.last ? Math.round(size * 0.3) : s.adv[c - s.first];
  }
  return w;
}

/** Draw `text` into dst. align: 'left' | 'centre'. Returns the width drawn. */
export function drawText(dst, dw, dh, text, x, y, size, colour, align = 'left') {
  const a = atlas();
  if (!a.meta.sizes[size]) {
    // not a baked size (the text tool is free-form, and zoom scales it): draw
    // at the nearest baked size into a scratch buffer and resample once, which
    // keeps glyph spacing proportional instead of drifting per character
    const bs = baseSize(size), k = size / bs;
    const bw = Math.ceil(textWidth(text, bs)) + 4, bh = Math.ceil(a.meta.sizes[bs].ch) + 2;
    const tmp = makeBuf(bw, bh);
    drawText(tmp, bw, bh, text, 0, 0, bs, colour, 'left');
    const tw = Math.max(1, Math.round(bw * k)), th = Math.max(1, Math.round(bh * k));
    const scaled = scaleTo(tmp, bw, bh, tw, th);
    blit(dst, dw, dh, scaled, tw, th, align === 'centre' ? Math.round(x - tw / 2) : x, y);
    return tw;
  }
  const s = a.meta.sizes[size];
  const tint = hex(colour);
  let pen = align === 'centre' ? x - Math.round(textWidth(text, size) / 2) : x;
  for (const ch of String(text)) {
    const c = ch.charCodeAt(0);
    if (c < s.first || c > s.last) { pen += Math.round(size * 0.3); continue; }
    const gi = c - s.first;
    // glyph cell out of the atlas row, trimmed to its ink so spacing is natural
    const ink = s.ink[gi], adv = s.adv[gi];
    for (let gy = 0; gy < s.ch; gy++) {
      const ty = y + gy;
      if (ty < 0 || ty >= dh) continue;
      for (let gx = 0; gx < adv; gx++) {
        const sx = gi * s.cw + ink + gx;
        if (sx >= s.W) break;
        const si = s.offset + ((gy * s.W) + sx) * 4;
        const al = a.raw[si + 3];
        if (!al) continue;
        const tx = pen + gx;
        if (tx < 0 || tx >= dw) continue;
        const di = (ty * dw + tx) * 4, al01 = al / 255, ia = 1 - al01;
        dst[di] = tint[0] * al01 + dst[di] * ia;
        dst[di+1] = tint[1] * al01 + dst[di+1] * ia;
        dst[di+2] = tint[2] * al01 + dst[di+2] * ia;
        dst[di+3] = Math.max(dst[di+3], al);
      }
    }
    pen += adv;
  }
  return pen - x;
}
