// Package sembl: a self-contained single file, then a native executable that
// needs no Node installed at all.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, chmodSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(join(ROOT, 'build'), { recursive: true });

// 1. bundle every module into one CommonJS file
const bundle = join(ROOT, 'build/sembl.cjs');
execFileSync('npx', ['esbuild', join(ROOT, 'src/sembl.js'), '--bundle', '--platform=node',
  '--format=cjs', `--outfile=${bundle}`, '--log-level=error',
  '--define:import.meta.url=__SEMBL_URL__',
  '--banner:js=const __SEMBL_URL__ = require("url").pathToFileURL(__filename).href;'], { stdio: 'inherit' });

// 2. inline the glyph atlas so there is nothing to install alongside it
const assets = {
  'atlas.json': readFileSync(join(ROOT, 'assets/atlas.json')).toString('base64'),
  'atlas.bin': readFileSync(join(ROOT, 'assets/atlas.bin')).toString('base64'),
};
let src = readFileSync(bundle, 'utf8');
// a shebang is only legal on line 1, so the asset banner goes after it
let shebang = '';
if (src.startsWith('#!')) { const nl = src.indexOf('\n'); shebang = src.slice(0, nl + 1); src = src.slice(nl + 1); }
writeFileSync(bundle, `${shebang}globalThis.__SEMBL_ASSETS__ = ${JSON.stringify(assets)};\n${src}`);
console.log('bundle:', (readFileSync(bundle).length / 1024).toFixed(0) + 'KB', '-> build/sembl.cjs');

// 3. fold it into a copy of the node runtime -> a real executable
if (process.argv.includes('--binary')) {
  writeFileSync(join(ROOT, 'build/sea-config.json'), JSON.stringify({
    main: 'build/sembl.cjs', output: 'build/sembl.blob', disableExperimentalSEAWarning: true,
  }));
  execFileSync(process.execPath, ['--experimental-sea-config', 'build/sea-config.json'], { cwd: ROOT, stdio: 'inherit' });
  const out = join(ROOT, 'build/sembl');
  rmSync(out, { force: true }); // macOS refuses to overwrite a signed, already-run binary
  copyFileSync(process.execPath, out);
  chmodSync(out, 0o755);
  try { execFileSync('codesign', ['--remove-signature', out]); } catch {}
  const postject = ['postject', out, 'NODE_SEA_BLOB', 'build/sembl.blob',
    '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2'];
  // macOS keeps the payload in its own Mach-O segment; without this the blob
  // is never found and the executable silently behaves like plain node
  if (process.platform === 'darwin') postject.push('--macho-segment-name', 'NODE_SEA');
  execFileSync('npx', postject, { cwd: ROOT, stdio: 'inherit' });
  try { execFileSync('codesign', ['--sign', '-', out]); } catch {}
  chmodSync(out, 0o755);
  console.log('binary:', (readFileSync(out).length / 1e6).toFixed(0) + 'MB', '-> build/sembl');
}
