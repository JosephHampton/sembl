// One composed frame of the sembl window: title bar, icon palette, canvas.
// Used for the README screenshot and, driven along a timeline, its demo GIF.
import { makeBuf, blit, fillRect, fillCircle, fillTriangle, drawText, textMetrics, textWidth } from '../src/raster.js';
import { nodeSpriteRgba, edgeLabelSprite } from '../src/render.js';
import { iconEntry, iconRgba } from '../src/icons.js';

const cellW = 14, cellH = 29;
export const CELL = { cellW, cellH };

const PAL = ['amazon-ec2','amazon-simple-storage-service-glacier','aws-lambda','amazon-rds',
  'amazon-vpc','elastic-load-balancing','amazon-dynamodb','amazon-simple-queue-service',
  'amazon-cloudfront','amazon-route-53','amazon-api-gateway','amazon-elastic-kubernetes-service',
  'amazon-elastic-container-service','aws-fargate','amazon-cloudwatch','amazon-elasticache',
  'postgresql','redis','apachekafka','datadog','terraform','github'];

export function geometry(cols, rows) {
  const g = { cellW, cellH, ghostC: 8, ghostR: 4, paletteCols: 22,
    bgCols: cols, bgRows: rows - 1, canvasCols: cols - 22, slots: [] };
  g.slots = PAL.map((name, i) => ({ name, label: (iconEntry(name)?.name || name).slice(0, 15),
    r: 1 + Math.floor(i / 2) * 5, c: i % 2 === 0 ? 2 : 12 }));
  return g;
}

const HINT = 'drag icons · dbl-click renames · / search · c connect · r rect · t text · s select · x delete · u undo · e export · arrows pan · +-/ctrl+scroll zoom';

/** Draw the whole window. `view` is {r,c,z}; optional cursor, ghost and title. */
export async function renderFrame({ scene, view, cols, rows, cursor, ghost, title, selected }) {
  const g = geometry(cols, rows);
  const W = cols * cellW, H = rows * cellH;
  const z = view.z ?? 1;
  const frame = makeBuf(W, H, [18, 18, 18, 255]);
  const OX = g.paletteCols * cellW, OY = cellH;
  const X = (wc) => OX + (wc - view.c) * cellW * z;
  const Y = (wr) => OY + (wr - view.r) * cellH * z;
  const iw = g.ghostC * cellW * z, ih = g.ghostR * cellH * z;

  // title bar
  {
    const m = textMetrics(14), y = Math.round((cellH - m.ch) / 2);
    let x = 10;
    const head = title ? `sembl · ${title}` : 'sembl';
    drawText(frame, W, H, head, x, y, 14, '#7aa2f7');
    x += textWidth(head, 14) + 22;
    drawText(frame, W, H, title ? '' : HINT, x, y, 14, '#6d6d6d');
  }

  // dot grid, phase-locked to the world so it slides with the view
  const step = cellW * 2 * z, stepY = cellH * 2 * z;
  for (let wy = Math.floor(view.r / 2) * 2; Y(wy) < H + stepY; wy += 2) {
    const py = Y(wy) + 2 * z;
    if (py < OY - stepY) continue;
    for (let wx = Math.floor(view.c / 2) * 2; X(wx) < W + step; wx += 2) {
      const px = X(wx) + 2 * z;
      if (px < OX - step || py < OY || px >= W || py >= H) continue;
      fillCircle(frame, W, H, px, py, 1.6 * Math.max(z, 0.6), [38, 38, 38, 255]);
    }
  }

  // boundaries
  for (const s of scene.shapes || []) {
    const x0 = Math.round(X(s.c)), y0 = Math.round(Y(s.r));
    const w = Math.round(s.w * cellW * z), h = Math.round(s.h * cellH * z);
    for (let t = 0; t < 3; t++) {
      fillRect(frame, W, H, x0 + t, Math.max(OY, y0 + t), w - 2 * t, 1, [74, 79, 92, 255]);
      fillRect(frame, W, H, x0 + t, y0 + h - 1 - t, w - 2 * t, 1, [74, 79, 92, 255]);
      fillRect(frame, W, H, x0 + t, Math.max(OY, y0 + t), 1, h - 2 * t, [74, 79, 92, 255]);
      fillRect(frame, W, H, x0 + w - 1 - t, Math.max(OY, y0 + t), 1, h - 2 * t, [74, 79, 92, 255]);
    }
  }
  for (const t of scene.texts || []) {
    const fs = Math.max(10, Math.round((t.size || 16) * z)), m = textMetrics(fs);
    const y = Math.round(Y(t.r) + 0.72 * cellH * z) - m.baseline;
    if (y > OY - 40) drawText(frame, W, H, String(t.text), Math.round(X(t.c)), y, fs, '#cfcfcf');
  }

  // connectors
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  for (const e of scene.edges || []) {
    const a = byId.get(e.from), b = byId.get(e.to);
    if (!a || !b) continue;
    const ax = X(a.c) + iw / 2, ay = Y(a.r) + ih / 2, bx = X(b.c) + iw / 2, by = Y(b.r) + ih / 2;
    const mx = Math.round((ax + bx) / 2), col = [95, 107, 133, 255];
    fillRect(frame, W, H, Math.min(ax, mx), ay - 1, Math.abs(mx - ax), 3, col);
    fillRect(frame, W, H, mx - 1, Math.min(ay, by), 3, Math.abs(by - ay), col);
    fillRect(frame, W, H, Math.min(mx, bx), by - 1, Math.abs(bx - mx), 3, col);
    fillCircle(frame, W, H, ax, ay, 5, col);
    const sgn = bx >= mx ? 1 : -1;
    fillTriangle(frame, W, H, [[bx, by], [bx - 14 * sgn, by - 8], [bx - 14 * sgn, by + 8]], [122, 162, 247, 255]);
    if (e.label && z > 0.7) {
      const pill = await edgeLabelSprite(e.label, cellW, cellH);
      const wp = pill.wPx, hp = pill.hPx;
      const px0 = Math.round(mx - wp / 2), py0 = Math.round((ay + by) / 2) - 12;
      if (py0 > OY) {
        fillRect(frame, W, H, px0, py0, wp, hp, [18, 18, 18, 255]);
        for (const [dx, dy, ww, hh] of [[0,0,wp,1],[0,hp-1,wp,1],[0,0,1,hp],[wp-1,0,1,hp]])
          fillRect(frame, W, H, px0 + dx, py0 + dy, ww, hh, [51, 51, 51, 255]);
        const m = textMetrics(13);
        drawText(frame, W, H, String(e.label).slice(0, 26), px0 + Math.round(wp / 2), py0 + 17 - m.baseline, 13, '#9fb0d8', 'centre');
      }
    }
  }

  // nodes
  for (const n of scene.nodes) {
    const label = n.label !== undefined ? n.label : (iconEntry(n.icon)?.name || n.icon);
    const labW = Math.max(iw * 2, 170);
    const s = nodeSpriteRgba(n.icon, String(label), Math.round(iw), Math.round(ih), cellH, Math.round(labW));
    const x = Math.round(X(n.c) - (s.w - iw) / 2), y = Math.round(Y(n.r));
    if (y + s.h > OY && y < H && x + s.w > OX) blit(frame, W, H, s.buf, s.w, s.h, x, y);
    if (selected && selected.includes(n.id)) {
      const bx = Math.round(X(n.c)) - 4, by = Math.round(Y(n.r)) - 4;
      const bw = Math.round(iw) + 8, bh = Math.round(ih) + 8, L = 14, c = [122, 162, 247, 255];
      for (const [px, py, w2, h2] of [[bx,by,L,2],[bx,by,2,L],[bx+bw-L,by,L,2],[bx+bw-2,by,2,L],
        [bx,by+bh-2,L,2],[bx,by+bh-L,2,L],[bx+bw-L,by+bh-2,L,2],[bx+bw-2,by+bh-L,2,L]])
        fillRect(frame, W, H, px, py, w2, h2, c);
    }
  }

  // palette last, so nothing bleeds under it
  fillRect(frame, W, H, 0, cellH, g.paletteCols * cellW, H - cellH, [23, 23, 23, 255]);
  fillRect(frame, W, H, g.paletteCols * cellW - 2, cellH, 2, H - cellH, [46, 46, 46, 255]);
  {
    const slotW = g.ghostC * cellW, slotIconH = (g.ghostR - 1) * cellH;
    for (const s of g.slots) {
      blit(frame, W, H, iconRgba(s.name, slotW, slotIconH), slotW, slotIconH, s.c * cellW, cellH + s.r * cellH);
      const m = textMetrics(13);
      drawText(frame, W, H, s.label, s.c * cellW + Math.round(slotW / 2),
        cellH + (s.r + g.ghostR - 1) * cellH + (cellH - 9) - m.baseline, 13, '#8a8a8a', 'centre');
    }
  }

  // a node being dragged rides above everything, like the real placement does
  if (ghost) {
    const labW = Math.max(iw * 2, 170);
    const s = nodeSpriteRgba(ghost.icon, String(ghost.label), Math.round(iw), Math.round(ih), cellH, Math.round(labW));
    blit(frame, W, H, s.buf, s.w, s.h, Math.round(ghost.x - s.w / 2), Math.round(ghost.y - ih / 2));
  }

  // pointer
  if (cursor) {
    const { x, y } = cursor;
    fillTriangle(frame, W, H, [[x, y], [x, y + 17], [x + 12, y + 12]], [255, 255, 255, 255]);
    fillTriangle(frame, W, H, [[x + 1.5, y + 3], [x + 1.5, y + 13.5], [x + 9, y + 11]], [20, 20, 20, 255]);
  }
  return { buf: frame, W, H };
}
