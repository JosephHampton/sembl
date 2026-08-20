// kitty.js — the pixel side of arc's split pipeline.
//
// Frames go DIRECTLY to the outer terminal's tty (bypassing tmux), as kitty
// virtual placements (U=1). The pane itself only ever holds placeholder
// text cells (see grid.js), so tmux never parses pixel data and a hidden
// pane hides the image automatically.
//
// Hard-won rules baked in (from the casty saga):
//   - one write() per ≤4KB chunk: big writes get torn by interleaved tmux
//     output and a torn chunk prints as a screenful of base64
//   - leading ST closes any chain a previous tear left dangling
//   - NEVER delete-all (d=A): image ids are global to the terminal — that
//     would nuke casty's browser frames too. Delete by id only.
//   - arc's ids are 7 (canvas) and 8 (drag ghost); casty owns 1.


export const ID_CANVAS = 7;
export const ID_GHOST = 8;
export const ID_PALETTE = 9;

let direct = false; // no tmux: APCs go plain on stdout

export function initTty() {
  direct = !process.env.TMUX;
}

// ONE serialized channel for EVERYTHING — uploads, placements, deletes all
// ride tmux passthrough on stdout. tmux forwards the payload verbatim (the
// embedded cursor save/move/restore included) and serializes it against
// its own writes, so ordering is FIFO by construction and tearing is
// impossible. Splitting uploads and placements across two channels broke
// ordering (placement raced its own upload = blank canvas) and left a
// tear window between streams (the boot base64 leak).
function writeApc(s) {
  if (direct) { process.stdout.write(s); return; }
  process.stdout.write('\x1bPtmux;' + s.replaceAll('\x1b', '\x1b\x1b') + '\x1b\\');
}

// Transmit a PNG as image `id`, virtually placed over cCells x rCells.
// Re-transmitting the same id replaces the image; placeholders update.
// ── upload mutex ────────────────────────────────────────────────────────────
// A chunked kitty transfer is a stateful conversation: continuation chunks
// (_Gm=1;...) carry NO image id — the terminal binds them to "the image
// currently loading". Two overlapping transfers therefore cross-wire their
// data (black/garbage images). Writes being byte-ordered is NOT enough:
// transmitData yields between bursts, and anything transmitted in that gap
// (palette on '/', ghost, patch) splices into the open transfer. Every
// upload joins this chain, so exactly ONE transfer owns the channel.
// two lanes: 'front' jobs (ghost/patch — tiny, glued to the pointer) run
// before queued bulk canvas uploads. An in-flight transfer always finishes
// first (chunk streams must never interleave); only QUEUE order changes.
const uploadQ = [];
let uploadPumping = false;
function chained(fn, front = false) {
  return new Promise((resolve, reject) => {
    const job = { fn, resolve, reject };
    if (front) {
      let i = 0;
      while (i < uploadQ.length && uploadQ[i].front) i++;
      job.front = true;
      uploadQ.splice(i, 0, job);
    } else uploadQ.push(job);
    if (!uploadPumping) {
      uploadPumping = true;
      (async () => {
        while (uploadQ.length) {
          const j = uploadQ.shift();
          try { j.resolve(await j.fn()); } catch (e) { j.reject(e); }
        }
        uploadPumping = false;
      })();
    }
  });
}

export function transmit(id, png, cCells, rCells) {
  return chained(() => {
    if (_dbg) _dbg(`transmit-virtual id=${id} bytes=${png.length} c=${cCells} r=${rCells}`);
    const b64 = png.toString('base64');
    const CHUNK = 4096;
    let i = 0;
    while (i < b64.length) {
      const chunk = b64.slice(i, i + CHUNK);
      const more = i + CHUNK < b64.length ? 1 : 0;
      writeApc(i === 0
        ? `\x1b_Ga=T,U=1,f=100,q=2,i=${id},c=${cCells},r=${rCells},m=${more};${chunk}\x1b\\`
        : `\x1b_Gm=${more};${chunk}\x1b\\`);
      i += CHUNK;
    }
  });
}

export function deleteImage(id) {
  if (_dbg) _dbg(`del-image id=${id}`);
  writeApc(`\x1b_Ga=d,d=I,i=${id},q=2;\x1b\\`);
}

// ── GPU-composited canvas primitives ───────────────────────────────────────
// The canvas is a TEXTURE: upload once (a=t, no display), then position it
// with classic placements whose SOURCE RECT is the visible sub-window.
// Re-placement is a ~60-byte escape — panning and zooming become compositor
// operations, exactly like a browser scrolling a layer. z<0 draws beneath
// text, so decor/ghost text renders on top for free.

// channel gate: the app can pause in-flight trickles (e.g. while a zoom
// gesture owns the channel) so placements never queue behind base64
let channelGate = null;
export function setChannelGate(fn) { channelGate = fn; }

export function transmitData(id, png, front = false) {
  return chained(async () => {
    if (_dbg) _dbg(`transmit-data id=${id} bytes=${png.length}`);
    // passthrough-serialized (tear-proof) + yields so the motion loop and
    // input keep breathing during a 1-2MB transfer
    const b64 = png.toString('base64');
    const CHUNK = 4096;
    let i = 0, n = 0;
    while (i < b64.length) {
      const chunk = b64.slice(i, i + CHUNK);
      const more = i + CHUNK < b64.length ? 1 : 0;
      writeApc(i === 0
        ? `\x1b_Ga=t,f=100,q=2,i=${id},m=${more};${chunk}\x1b\\`
        : `\x1b_Gm=${more};${chunk}\x1b\\`);
      i += CHUNK;
      // TRICKLE: small paced bursts so tmux parses the transfer invisibly —
      // a monolithic multi-MB parse froze the whole terminal at zoom commits
      if (++n % 4 === 0) await new Promise((r) => setTimeout(r, 4));
      if (channelGate) await channelGate();
    }
    if (_dbg) _dbg(`transmit-data-end id=${id}`);
  }, front);
}

// Place (or move) placement `p` of image `id`: source rect in image px →
// destination cells at absolute screen (row, col), layered under text.
// Cursor save/move/place/restore in ONE write so tmux output can't split it.
// escape-string builder for batched placements (object layer emits dozens
// per frame in ONE write); place() wraps it for single placements
export function placeEscape(id, p, row, col, src, destC, destR, z = -2, offX = 0, offY = 0) {
  const off = (offX > 0 ? `,X=${offX}` : '') + (offY > 0 ? `,Y=${offY}` : '');
  return `\x1b[${row};${col}H` +
    `\x1b_Ga=p,i=${id},p=${p},x=${Math.round(src.x)},y=${Math.round(src.y)},` +
    `w=${Math.round(src.w)},h=${Math.round(src.h)},c=${destC},r=${destR},z=${z}${off},C=1,q=2;\x1b\\`;
}
export function deleteEscape(id, p) {
  return `\x1b_Ga=d,d=i,i=${id},p=${p},q=2;\x1b\\`;
}
// one tear-proof write of many escapes, cursor save/restore around the lot
export function writeBatch(body) {
  if (!body) return;
  writeApc(`\x1b7${body}\x1b8`);
}
export function place(id, p, row, col, src, destC, destR, z = -2, offX = 0, offY = 0) {
  writeApc(`\x1b7${placeEscape(id, p, row, col, src, destC, destR, z, offX, offY)}\x1b8`);
}

// arc-kitty-dbg
let _dbg = null;
export function setKittyDebug(fn) { _dbg = fn; }
export function deletePlacement(id, p) {
  if (_dbg) _dbg(`del-placement id=${id} p=${p}`);
  writeApc(`\x1b_Ga=d,d=i,i=${id},p=${p},q=2;\x1b\\`);
}
