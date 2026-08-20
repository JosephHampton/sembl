// BUILD-TIME ONLY (never ships, never runs on a user's machine): bake the ASCII
// glyphs arc needs into a raw RGBA atlas. Node/edge labels are drawn at a
// SCREEN-CONSTANT size by design, so an atlas at exactly those sizes blits
// 1:1 — no scaling, no blur, and full sub-cell placement precision is kept.
import sharp from 'sharp';
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
const SIZES = [13, 14, 16, 22, 32, 48];
const FIRST = 32, LAST = 126;
const out = { sizes: {} };
const blobs = [];
let offset = 0;
for (const size of SIZES) {
  const cw = Math.ceil(size * 0.75), ch = Math.ceil(size * 1.6);
  const chars = [];
  for (let c = FIRST; c <= LAST; c++) chars.push(String.fromCharCode(c));
  const W = cw * chars.length, H = ch;
  const esc = (s) => s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">` +
    chars.map((c,i)=>`<text x="${i*cw + cw/2}" y="${Math.round(ch*0.72)}" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="${size}" fill="#ffffff">${esc(c)}</text>`).join('') +
    `</svg>`;
  const raw = await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  // measure each glyph's true ink width so text isn't monospaced
  const adv = [];
  for (let i = 0; i < chars.length; i++) {
    let minX = cw, maxX = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < cw; x++) {
      if (raw[((y*W)+(i*cw+x))*4+3] > 8) { if (x<minX) minX=x; if (x>maxX) maxX=x; }
    }
    adv.push(maxX < 0 ? Math.round(size*0.28) : (maxX - minX + 1) + 1);
  }
  out.sizes[size] = { cw, ch, W, H, first: FIRST, last: LAST, offset, len: raw.length, adv,
    ink: chars.map((_,i)=>{ let minX=cw; for(let y=0;y<H;y++)for(let x=0;x<cw;x++) if(raw[((y*W)+(i*cw+x))*4+3]>8 && x<minX) minX=x; return minX===cw?0:minX; }) };
  blobs.push(raw); offset += raw.length;
}
const packed = deflateSync(Buffer.concat(blobs));
writeFileSync('assets/atlas.bin', packed);
writeFileSync('assets/atlas.json', JSON.stringify(out));
console.log('atlas.bin', packed.length, 'bytes (inflates to', offset, ') · sizes', SIZES.join(','));
