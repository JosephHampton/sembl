// grid.js — the text side of arc's split pipeline.
//
// Placeholder cells (U+10EEEE + row/col diacritics, fg color = image id)
// travel through tmux as ordinary text. They are the cheap, tear-proof
// half: moving the drag ghost is a few hundred bytes of these per motion
// event — zero image data.

import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const D = JSON.parse(readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), '../assets/diacritics.json'), 'utf8'));
const PH = String.fromCodePoint(0x10eeee);

// A run of n placeholder cells for image `id`, image-row ir, image-cols
// icStart..icStart+n-1. Explicit row+col diacritic per cell (the proven
// robust form).
export function run(id, ir, icStart, n) {
  // clamp defensively: an out-of-table index must never crash the app —
  // callers clip properly, this is the last line of defense
  const idx = (i) => D[Math.max(0, Math.min(D.length - 1, i))];
  let s = `\x1b[38;5;${id}m`;
  const rd = String.fromCodePoint(idx(ir));
  for (let k = 0; k < n; k++) s += PH + rd + String.fromCodePoint(idx(icStart + k));
  return s + '\x1b[39m';
}

// Cursor to 1-based screen (row, col)
export const move = (row, col) => `\x1b[${row};${col}H`;
