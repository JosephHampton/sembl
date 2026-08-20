// BUILD-TIME ONLY (uses sharp; never ships to users): pre-rasterise every SVG
// icon to raw RGBA + zlib at a fixed base size. The runtime then only has to
// inflate and blit — no SVG engine, no PNG decoder, no native dependency.
import sharp from 'sharp';
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
const DIR = join(homedir(), '.local/share/joes/icons');
const OUT = join(DIR, 'raster');
const SIZE = 128;
mkdirSync(OUT, { recursive: true });
const man = JSON.parse(readFileSync(join(DIR, 'manifest.json'), 'utf8'));
const { deflateSync } = await import('node:zlib');
let done = 0, skipped = 0, failed = 0;
for (const e of man) {
  const dst = join(OUT, e.id + '.z');
  if (existsSync(dst)) { skipped++; continue; }
  try {
    let svg = readFileSync(e.path, 'utf8');
    // same recolouring rules the live loader applies for the dark canvas
    if (e.pack === 'simple') svg = svg.replace(/<svg /, '<svg fill="#d8d8d8" ');
    if (e.pack === 'tabler') svg = svg.replace(/currentColor/g, '#d8d8d8');
    const raw = await sharp(Buffer.from(svg))
      .resize(SIZE, SIZE, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
      .ensureAlpha().raw().toBuffer();
    writeFileSync(dst, deflateSync(raw, { level: 6 }));
    done++;
  } catch { failed++; }
  if ((done + skipped) % 1000 === 0) console.log(`  ${done + skipped}/${man.length}…`);
}
console.log(`rasterised ${done}, already present ${skipped}, failed ${failed} -> ${OUT} (${SIZE}px raw RGBA + zlib)`);
