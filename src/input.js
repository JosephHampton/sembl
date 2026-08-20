// input.js — raw stdin: SGR mouse, wheel, arrows, plain keys.
// Events:
//   {type:'down'|'up'|'drag'|'move', col, row}     1-based screen cells
//   {type:'wheel', dir:-1|1, shift, col, row}
//   {type:'key', ch}                               printable, \r, \x7f, \x03
//   {type:'arrow', dir:'up'|'down'|'left'|'right'}

export function startInput(onEvent) {
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdout.write('\x1b[?1000h\x1b[?1002h\x1b[?1003h\x1b[?1006h\x1b[?1004h');

  const ARROWS = { A: 'up', B: 'down', C: 'right', D: 'left' };
  let buf = '';
  let escTimer = null;
  process.stdin.on('data', (d) => {
    buf += d.toString('utf8');
    while (buf.length) {
      const m = buf.match(/^\x1b\[<(\d+);(\d+);(\d+)([Mm])/);
      if (m) {
        buf = buf.slice(m[0].length);
        const b = +m[1], col = +m[2], row = +m[3], press = m[4] === 'M';
        if (b & 64) { // wheel
          if (press) onEvent({ type: 'wheel', dir: (b & 3) === 0 ? -1 : 1, shift: !!(b & 4), ctrl: !!(b & 16), col, row });
          continue;
        }
        const btn = b & 3, motion = !!(b & 32);
        if (motion) onEvent({ type: btn === 3 ? 'move' : 'drag', col, row });
        else if (press && btn === 0) onEvent({ type: 'down', col, row });
        else if (!press) onEvent({ type: 'up', col, row });
        continue;
      }
      // CSI sequences (arrows etc.) — consume whole, never leak the letter
      const csi = buf.match(/^\x1b\[([0-9;]*)([A-Za-z~])/);
      if (csi) {
        buf = buf.slice(csi[0].length);
        if (ARROWS[csi[2]]) onEvent({ type: 'arrow', dir: ARROWS[csi[2]] });
        else if (csi[2] === 'I') onEvent({ type: 'focus', on: true });
        else if (csi[2] === 'O') onEvent({ type: 'focus', on: false });
        continue;
      }
      // partial escape sequence: wait for the rest — except a LONE esc,
      // which (after a beat with no continuation) is the escape KEY
      if (/^\x1b(\[?<?[\d;]*)?$/.test(buf)) {
        if (buf === '\x1b') {
          clearTimeout(escTimer);
          escTimer = setTimeout(() => {
            if (buf === '\x1b') { buf = ''; onEvent({ type: 'key', ch: '\x1b' }); }
          }, 60);
        }
        break;
      }
      const ch = buf[0];
      buf = buf.slice(1);
      if (ch === '\x1b') continue; // stray ESC from an unrecognized sequence
      if (ch >= ' ' || ch === '\r' || ch === '\x7f' || ch === '\x03') onEvent({ type: 'key', ch });
    }
  });
}

export function stopInput() {
  process.stdout.write('\x1b[?1004l\x1b[?1006l\x1b[?1003l\x1b[?1002l\x1b[?1000l');
  try { process.stdin.setRawMode(false); } catch {}
  process.stdin.pause();
}
