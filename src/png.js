// png.js — the only image code arc needs: a minimal RGBA PNG encoder built on
// node:zlib. Replaces sharp's .png().toBuffer() so the binary has no native
// dependency. Encoding is the whole job: the terminal decodes PNG itself, and
// every composite arc does is a blit into a raw RGBA buffer.
import { deflateSync, crc32 } from 'node:zlib';

const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// node:zlib gained crc32 in v20.15/22; fall back to a table implementation.
let CRC_TABLE = null;
function crc(buf) {
  if (typeof crc32 === 'function') return crc32(buf) >>> 0;
  if (!CRC_TABLE) {
    CRC_TABLE = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      CRC_TABLE[n] = c;
    }
  }
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const cr = Buffer.alloc(4);
  cr.writeUInt32BE(crc(body));
  return Buffer.concat([len, body, cr]);
}

/** Encode a raw RGBA buffer (w*h*4, top-to-bottom) as a PNG. */
export function encodePng(rgba, w, h, level = 3) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // colour type: RGBA
  ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // deflate / adaptive / non-interlaced
  // filter byte 0 (None) per scanline: the dot grid and flat icon art compress
  // well without per-line prediction, and it keeps the encoder trivial.
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (stride + 1)] = 0;
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, y * stride + stride);
  }
  return Buffer.concat([SIG, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level })), chunk('IEND', Buffer.alloc(0))]);
}
