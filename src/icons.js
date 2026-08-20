// icons.js — the icon kit.
//
// Primary source: <icon dir>/manifest.json (built by
// scripts/build-manifest.js) — official AWS Architecture Icons, Azure,
// GCP, plus simple-icons for external brands. ~4.5k entries.
// simple-icons ship as black glyphs → recolored light at load for the
// dark canvas. The six hand-drawn originals remain as fallbacks so old
// scenes (and a missing manifest) keep working.

import { readFileSync, existsSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { makeBuf, blit, scaleTo, fillRect, drawText, textWidth } from './raster.js';
import { RASTER_DIR, MANIFEST_PATH } from './paths.js';
import { encodePng } from './png.js';
import { join } from 'node:path';
import { homedir } from 'node:os';

const R = 28;
function tile(fill, art) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160">
  <rect x="4" y="4" width="152" height="152" rx="${R}" fill="${fill}"/>
  ${art}
</svg>`;
}

// Built-in fallbacks (shapes only) — ids kept from the spike
export const BUILTINS = [
  { name: 'ec2', svg: tile('#ED7100', `
    <rect x="48" y="48" width="64" height="64" rx="6" fill="none" stroke="#fff" stroke-width="7"/>
    <g stroke="#fff" stroke-width="7" stroke-linecap="round">
      <line x1="60" y1="48" x2="60" y2="30"/><line x1="80" y1="48" x2="80" y2="30"/><line x1="100" y1="48" x2="100" y2="30"/>
      <line x1="60" y1="112" x2="60" y2="130"/><line x1="80" y1="112" x2="80" y2="130"/><line x1="100" y1="112" x2="100" y2="130"/>
      <line x1="48" y1="60" x2="30" y2="60"/><line x1="48" y1="80" x2="30" y2="80"/><line x1="48" y1="100" x2="30" y2="100"/>
      <line x1="112" y1="60" x2="130" y2="60"/><line x1="112" y1="80" x2="130" y2="80"/><line x1="112" y1="100" x2="130" y2="100"/>
    </g>`) },
  { name: 's3', svg: tile('#7AA116', `
    <path d="M46 44 L114 44 L104 120 Q80 132 56 120 Z" fill="none" stroke="#fff" stroke-width="7"/>
    <ellipse cx="80" cy="44" rx="34" ry="12" fill="none" stroke="#fff" stroke-width="7"/>
    <circle cx="80" cy="86" r="10" fill="#fff"/>`) },
  { name: 'lambda', svg: tile('#ED7100', `
    <g stroke="#fff" stroke-width="9" stroke-linecap="round" fill="none">
      <path d="M52 36 L70 36 L106 124"/><path d="M78 78 L52 124"/>
    </g>`) },
  { name: 'rds', svg: tile('#3B48CC', `
    <g fill="none" stroke="#fff" stroke-width="7">
      <ellipse cx="80" cy="50" rx="36" ry="14"/>
      <path d="M44 50 L44 110 Q80 132 116 110 L116 50"/>
      <path d="M44 80 Q80 100 116 80"/>
    </g>`) },
  { name: 'vpc', svg: tile('#8C4FFF', `
    <g fill="none" stroke="#fff" stroke-width="7" stroke-linecap="round">
      <path d="M52 104 Q34 104 34 88 Q34 74 48 72 Q50 52 70 52 Q86 52 92 64 Q112 60 118 76 Q130 80 128 92 Q126 104 112 104 Z"/>
      <line x1="58" y1="120" x2="102" y2="120"/>
    </g>`) },
  { name: 'elb', svg: tile('#8C4FFF', `
    <g fill="none" stroke="#fff" stroke-width="7">
      <circle cx="58" cy="80" r="20"/>
      <line x1="78" y1="80" x2="118" y2="46"/><line x1="78" y1="80" x2="122" y2="80"/><line x1="78" y1="80" x2="118" y2="114"/>
    </g>
    <circle cx="124" cy="42" r="8" fill="#fff"/><circle cx="128" cy="80" r="8" fill="#fff"/><circle cx="124" cy="118" r="8" fill="#fff"/>`) },
];

export let MANIFEST = [];
try {
  MANIFEST = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
} catch {}
const BY_ID = new Map(MANIFEST.map((e) => [e.id, e]));

// Rank: id-prefix matches first, then substring matches over id+name.
export function searchIcons(q, n = 16) {
  q = q.toLowerCase().trim();
  if (!q) return [];
  const starts = [], incl = [];
  for (const e of MANIFEST) {
    if (e.id.startsWith(q)) { starts.push(e); if (starts.length >= n) break; }
    else if (incl.length < n && (e.id + ' ' + e.name.toLowerCase()).includes(q)) incl.push(e);
  }
  return starts.concat(incl).slice(0, n);
}

export const iconEntry = (id) => BY_ID.get(id) || null;

const cache = new Map();

// Icons are pre-rasterised at build time (scripts/build-icons.mjs) to raw RGBA
// + zlib at a fixed base size, so the runtime never needs an SVG engine: load,
// inflate, resample. Falls back to a drawn tile for anything not in the cache
// (legacy scene ids), so a missing icon degrades instead of crashing.

const BASE = 128;
const rawCache = new Map();

function iconRaw(id) {
  if (rawCache.has(id)) return rawCache.get(id);
  let buf = null;
  try {
    const f = join(RASTER_DIR, id + '.z');
    if (existsSync(f)) buf = inflateSync(readFileSync(f));
  } catch { buf = null; }
  if (rawCache.size > 400) rawCache.clear();
  rawCache.set(id, buf);
  return buf;
}

/** A drawn stand-in when an id has no rasterised art: the pack tile plus the
 *  first characters of the name, so the node stays identifiable. */
function placeholder(id, w, h) {
  const buf = makeBuf(w, h);
  const hue = [...String(id)].reduce((a, c) => (a * 31 + c.charCodeAt(0)) & 0xffff, 7);
  const col = [80 + (hue % 120), 70 + ((hue >> 4) % 110), 120 + ((hue >> 8) % 100), 255];
  fillRect(buf, w, h, 2, 2, w - 4, h - 4, col);
  const label = String(id).replace(/^(amazon|aws|azure)-/, '').slice(0, 4).toUpperCase();
  const size = Math.max(13, Math.min(22, Math.round(h * 0.32)));
  if (textWidth(label, size) < w) drawText(buf, w, h, label, Math.round(w / 2), Math.round(h * 0.34), size, '#ffffff', 'centre');
  return buf;
}

/** Raw RGBA for an icon at w x h — the form everything composites from. */
export function iconRgba(id, w, h) {
  const key = `${id}:${w}x${h}`;
  if (cache.has(key)) return cache.get(key);
  const raw = iconRaw(id);
  let out;
  if (!raw) out = placeholder(id, w, h);
  else {
    // Fit INSIDE the box and keep the artwork square, centred, padded with
    // transparency. Scaling straight to w x h stretched every icon into
    // whatever shape its slot happened to be: the palette's slot is 112x87,
    // so square art was squashed 22% vertically and no longer matched the
    // same icon dragged onto the canvas.
    const k = Math.min(w / BASE, h / BASE);
    const dw = Math.max(1, Math.round(BASE * k)), dh = Math.max(1, Math.round(BASE * k));
    const fitted = scaleTo(raw, BASE, BASE, dw, dh);
    if (dw === w && dh === h) out = fitted;
    else {
      out = makeBuf(w, h);
      blit(out, w, h, fitted, dw, dh, Math.round((w - dw) / 2), Math.round((h - dh) / 2));
    }
  }
  if (cache.size > 300) cache.clear();
  cache.set(key, out);
  return out;
}

/** PNG form, kept for callers that hand bytes straight to the terminal. */
export async function iconPng(id, w, h) {
  return encodePng(iconRgba(id, w, h), w, h);
}
