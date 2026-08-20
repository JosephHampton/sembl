// Compose a full-window screenshot of sembl using its own renderers, so the
// README shows the real thing: title bar, icon palette, and the canvas with
// nodes and connectors placed exactly where the terminal would place them.
import { readFileSync, writeFileSync } from 'node:fs';
import { makeBuf, blit, fillRect, fillCircle, fillTriangle, drawText, textMetrics, textWidth } from '../src/raster.js';
import { renderCanvas, renderPalette, ghostSprite, edgeLabelSprite } from '../src/render.js';
import { iconEntry } from '../src/icons.js';
import { encodePng } from '../src/png.js';

const scene = JSON.parse(readFileSync(process.argv[2] || '/tmp/sembl-demo-scene.json', 'utf8'));
const cellW = 14, cellH = 29;
const COLS = 252, ROWS = 82;                 // a full-screen terminal
const g = { cellW, cellH, ghostC: 8, ghostR: 4, paletteCols: 22,
  bgCols: COLS, bgRows: ROWS - 1, canvasCols: COLS - 22, slots: [] };
const W = COLS * cellW, H = ROWS * cellH;

// palette slots, two per row, exactly as the app lays them out
const PAL = ['amazon-ec2','amazon-simple-storage-service-glacier','aws-lambda','amazon-rds',
  'amazon-vpc','elastic-load-balancing','amazon-dynamodb','amazon-simple-queue-service',
  'amazon-cloudfront','amazon-route-53','amazon-api-gateway','amazon-elastic-kubernetes-service',
  'amazon-elastic-container-service','aws-fargate','amazon-cloudwatch','amazon-elasticache',
  'postgresql','redis','apachekafka','datadog','terraform','github'];
g.slots = PAL.map((name, i) => ({ name, label: (iconEntry(name)?.name || name).slice(0, 15),
  r: 1 + Math.floor(i / 2) * 5, c: i % 2 === 0 ? 2 : 12 }));

const frame = makeBuf(W, H, [18, 18, 18, 255]);

// ── title bar ──────────────────────────────────────────────────────────────
fillRect(frame, W, H, 0, 0, W, cellH, [18, 18, 18, 255]);
{
  const m = textMetrics(14), y = Math.round((cellH - m.ch) / 2);
  let x = 10;
  drawText(frame, W, H, 'sembl', x, y, 14, '#7aa2f7'); x += textWidth('sembl', 14) + 22;
  drawText(frame, W, H,
    'drag icons · dbl-click renames · / search · c connect · r rect · t text · s select · x delete · u undo · e export · arrows pan · +-/ctrl+scroll zoom',
    x, y, 14, '#6d6d6d');
}

// ── canvas, positioned so the estate fills the viewport ────────────────────
const view = { r: -7, c: -1, z: 1 };
const win = { worldR0: view.r, worldC0: view.c, z: 1, rows: ROWS - 1, cols: g.canvasCols };
const canvasPng = await renderCanvas(win, g, scene);
{
  const { deflateSync } = await import('node:zlib'); void deflateSync;
  // decode not needed: renderCanvas draws into the same space, so redraw inline
}
const X = (wc) => (wc - win.worldC0) * cellW;      // canvas-local px
const Y = (wr) => (wr - win.worldR0) * cellH;
const OX = g.paletteCols * cellW, OY = cellH;      // canvas origin in the frame

// dot grid + shapes + texts, drawn straight into the frame
for (let y = 2; y < (ROWS - 1) * cellH; y += cellH * 2)
  for (let x = 2; x < g.canvasCols * cellW; x += cellW * 2)
    fillCircle(frame, W, H, OX + x, OY + y, 1.6, [38, 38, 38, 255]);
for (const s of scene.shapes || []) {
  const x0 = OX + X(s.c), y0 = OY + Y(s.r), w = s.w * cellW, h = s.h * cellH;
  for (let t = 0; t < 3; t++) {
    fillRect(frame, W, H, x0 + t, y0 + t, w - 2 * t, 1, [74, 79, 92, 255]);
    fillRect(frame, W, H, x0 + t, y0 + h - 1 - t, w - 2 * t, 1, [74, 79, 92, 255]);
    fillRect(frame, W, H, x0 + t, y0 + t, 1, h - 2 * t, [74, 79, 92, 255]);
    fillRect(frame, W, H, x0 + w - 1 - t, y0 + t, 1, h - 2 * t, [74, 79, 92, 255]);
  }
}
for (const t of scene.texts || []) {
  const fs = Math.max(10, t.size || 16), m = textMetrics(fs);
  drawText(frame, W, H, String(t.text), OX + X(t.c), OY + Y(t.r) + Math.round(0.72 * cellH) - m.baseline, fs, '#cfcfcf');
}

// ── connectors, then nodes on top ──────────────────────────────────────────
const iw = g.ghostC * cellW, ih = g.ghostR * cellH;
const byId = new Map(scene.nodes.map((n) => [n.id, n]));
for (const e of scene.edges || []) {
  const a = byId.get(e.from), b = byId.get(e.to);
  if (!a || !b) continue;
  const ax = OX + X(a.c) + iw / 2, ay = OY + Y(a.r) + ih / 2;
  const bx = OX + X(b.c) + iw / 2, by = OY + Y(b.r) + ih / 2;
  const mx = Math.round((ax + bx) / 2), col = [95, 107, 133, 255];
  fillRect(frame, W, H, Math.min(ax, mx), ay - 1, Math.abs(mx - ax), 3, col);
  fillRect(frame, W, H, mx - 1, Math.min(ay, by), 3, Math.abs(by - ay), col);
  fillRect(frame, W, H, Math.min(mx, bx), by - 1, Math.abs(bx - mx), 3, col);
  fillCircle(frame, W, H, ax, ay, 5, col);
  const sgn = bx >= mx ? 1 : -1;
  fillTriangle(frame, W, H, [[bx, by], [bx - 14 * sgn, by - 8], [bx - 14 * sgn, by + 8]], [122, 162, 247, 255]);
  if (e.label) {
    const pill = await edgeLabelSprite(e.label, cellW, cellH);
    blit(frame, W, H, (await import('../src/render.js')).__pillRgba?.(pill) ?? null, 0, 0, 0, 0);
    // draw the pill directly (fill + border + text) to avoid decoding a PNG
    const wp = pill.wPx, hp = pill.hPx, px0 = Math.round(mx - wp / 2), py0 = Math.round((ay + by) / 2) - 12;
    fillRect(frame, W, H, px0, py0, wp, hp, [18, 18, 18, 255]);
    for (const [dx, dy, ww, hh] of [[0,0,wp,1],[0,hp-1,wp,1],[0,0,1,hp],[wp-1,0,1,hp]])
      fillRect(frame, W, H, px0 + dx, py0 + dy, ww, hh, [51, 51, 51, 255]);
    const m = textMetrics(13);
    drawText(frame, W, H, String(e.label).slice(0, 26), px0 + Math.round(wp / 2), py0 + 17 - m.baseline, 13, '#9fb0d8', 'centre');
  }
}
for (const n of scene.nodes) {
  const label = n.label !== undefined ? n.label : (iconEntry(n.icon)?.name || n.icon);
  const s = await ghostSprite(n.icon, String(label), 1, g);
  const raw = (await import('../src/render.js')).nodeSpriteRgba(n.icon, String(label), iw, ih, cellH, Math.max(iw * 2, 170));
  blit(frame, W, H, raw.buf, raw.w, raw.h, OX + X(n.c) - s.anchorPx, OY + Y(n.r));
}

// ── palette last, so nothing bleeds under it ───────────────────────────────
fillRect(frame, W, H, 0, cellH, g.paletteCols * cellW, H - cellH, [23, 23, 23, 255]);
fillRect(frame, W, H, g.paletteCols * cellW - 2, cellH, 2, H - cellH, [46, 46, 46, 255]);
{
  const slotW = g.ghostC * cellW, slotIconH = (g.ghostR - 1) * cellH;
  const { iconRgba } = await import('../src/icons.js');
  for (const s of g.slots) {
    blit(frame, W, H, iconRgba(s.name, slotW, slotIconH), slotW, slotIconH, s.c * cellW, cellH + s.r * cellH);
    const m = textMetrics(13);
    drawText(frame, W, H, s.label, s.c * cellW + Math.round(slotW / 2),
      cellH + (s.r + g.ghostR - 1) * cellH + (cellH - 9) - m.baseline, 13, '#8a8a8a', 'centre');
  }
}
void canvasPng; void renderPalette;
writeFileSync('brand/hero.png', encodePng(frame, W, H));
console.log('brand/hero.png', W + 'x' + H);
