// Render the README demo: a scripted 10 seconds of sembl being used.
// Frames are composed with the same renderer the screenshot uses, so nothing
// here is faked; only the input events are scripted instead of typed.
import sharp from 'sharp';
import { readFileSync } from 'node:fs';
import { renderFrame, CELL } from './frame.mjs';

const COLS = 108, ROWS = 36, FPS = 10, OUT_W = 1080;
const base = JSON.parse(readFileSync('/tmp/sembl-demo-scene.json', 'utf8'));
const { cellW, cellH } = CELL;
const ease = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);
const lerp = (a, b, t) => a + (b - a) * ease(Math.max(0, Math.min(1, t)));

const scene = JSON.parse(JSON.stringify(base));
const frames = [];
const push = async (o) => { frames.push(await renderFrame({ cols: COLS, rows: ROWS, scene, ...o })); };

const V0 = { r: 2, c: 46, z: 1 };
let n = 0;
const seg = (secs) => Math.round(secs * FPS);

// 1. establish
for (let i = 0; i < seg(0.3); i++) await push({ view: V0, cursor: { x: 760, y: 520 } });

// 2. drag the page across, the way you would with the mouse
{
  const F = seg(1.2);
  for (let i = 0; i <= F; i++) {
    const t = i / F;
    await push({ view: { ...V0, c: lerp(V0.c, V0.c + 34, t) },
      cursor: { x: lerp(1180, 560, t), y: 520 } });
  }
}
const V1 = { ...V0, c: V0.c + 34 };

// 3. zoom in on the production tier
{
  const F = seg(1.0);
  for (let i = 0; i <= F; i++) {
    const t = i / F;
    await push({ view: { r: lerp(V1.r, 6, t), c: lerp(V1.c, 74, t), z: lerp(1, 1.35, t) },
      cursor: { x: 820, y: 470 } });
  }
}
const V2 = { r: 6, c: 74, z: 1.35 };
for (let i = 0; i < seg(0.2); i++) await push({ view: V2, cursor: { x: 820, y: 470 } });

// 4. drag a new node out of the palette onto the canvas
{
  const from = { x: 70, y: 29 + 6 * cellH };           // the RDS slot
  const to = { x: 1050, y: 720 };
  const F = seg(1.0);
  for (let i = 0; i <= F; i++) {
    const t = i / F;
    const x = lerp(from.x, to.x, t), y = lerp(from.y, to.y, t);
    await push({ view: V2, cursor: { x, y },
      ghost: t > 0.06 ? { icon: 'amazon-rds', label: 'reporting db', x, y } : undefined,
      title: 'drag' });
  }
  // it lands in the scene, exactly where the ghost was
  const gx = (to.x - 22 * cellW) / (cellW * V2.z) + V2.c;
  const gy = (to.y - cellH) / (cellH * V2.z) + V2.r;
  scene.nodes.push({ id: 'demo-new', icon: 'amazon-rds', label: 'reporting db',
    r: Math.round(gy - 2), c: Math.round(gx - 4) });
  for (let i = 0; i < seg(0.4); i++) await push({ view: V2, cursor: to, selected: ['demo-new'] });
}

// 5. delete it again
{
  const target = scene.nodes.find((x) => x.id === 'demo-new');
  const cx = 22 * cellW + (target.c - V2.c) * cellW * V2.z + 8 * cellW * V2.z / 2;
  const cy = cellH + (target.r - V2.r) * cellH * V2.z + 4 * cellH * V2.z / 2;
  for (let i = 0; i < seg(0.4); i++) await push({ view: V2, cursor: { x: cx, y: cy }, title: 'delete', selected: ['demo-new'] });
  scene.nodes = scene.nodes.filter((x) => x.id !== 'demo-new');
  for (let i = 0; i < seg(0.4); i++) await push({ view: V2, cursor: { x: cx, y: cy }, title: 'delete' });
}

// 6. back out to the whole estate
{
  const F = seg(1.3);
  for (let i = 0; i <= F; i++) {
    const t = i / F;
    await push({ view: { r: lerp(V2.r, V0.r, t), c: lerp(V2.c, V0.c, t), z: lerp(V2.z, 1, t) },
      cursor: { x: 820, y: 470 } });
  }
  for (let i = 0; i < seg(0.4); i++) await push({ view: V0, cursor: { x: 820, y: 470 } });
}

console.log(`composed ${frames.length} frames (${(frames.length / FPS).toFixed(1)}s)`);

// Encode with gifski when it is available: its quantiser keeps the thin
// connector lines and the icon colours far better than a generic GIF writer.
// Falls back to sharp so the script still works without it.
const { W, H } = frames[0];
const outH = Math.round((OUT_W / W) * H);
const { execFileSync } = await import('node:child_process');
const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
const { tmpdir } = await import('node:os');
const { join } = await import('node:path');

let gifski = true;
try { execFileSync('gifski', ['--version'], { stdio: 'ignore' }); } catch { gifski = false; }

if (gifski) {
  const dir = mkdtempSync(join(tmpdir(), 'sembl-frames-'));
  let i = 0;
  for (const f of frames) {
    const png = await sharp(f.buf, { raw: { width: W, height: H, channels: 4 } })
      .resize(OUT_W, outH, { kernel: 'lanczos3' }).png({ compressionLevel: 1 }).toBuffer();
    writeFileSync(join(dir, `f${String(i++).padStart(5, '0')}.png`), png);
  }
  execFileSync('gifski', ['--quiet', '--fps', String(FPS), '--width', String(OUT_W),
    '--quality', '92', '--motion-quality', '90', '-o', 'brand/demo.gif',
    ...Array.from({ length: frames.length }, (_, k) => join(dir, `f${String(k).padStart(5, '0')}.png`))]);
  rmSync(dir, { recursive: true, force: true });
  console.log('brand/demo.gif', OUT_W + 'x' + outH, '(gifski)');
} else {
  const small = [];
  for (const f of frames) {
    small.push(await sharp(f.buf, { raw: { width: W, height: H, channels: 4 } })
      .resize(OUT_W, outH, { kernel: 'lanczos3' }).raw().toBuffer());
  }
  await sharp(Buffer.concat(small), { raw: { width: OUT_W, height: outH * small.length, channels: 4, pageHeight: outH } })
    .gif({ loop: 0, delay: Math.round(1000 / FPS), colours: 256, dither: 0 })
    .toFile('brand/demo.gif');
  console.log('brand/demo.gif', OUT_W + 'x' + outH, '(sharp fallback)');
}
