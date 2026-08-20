#!/usr/bin/env node
// build-manifest.js — index every icon pack under ~/.local/share/joes/icons
// into one manifest.json arc can search.
//
// Sources & rules:
//   aws      Architecture-Service-Icons, 64px SVGs only (biggest, no dupes)
//   aws-res  Resource-Icons, _Light variants (white linework for dark canvas)
//   azure    all SVGs, "NNNNN-icon-service-" prefix stripped
//   gcp      Unique Icons/<Product>/ folders, product name from the folder
//   simple   simple-icons npm package (external brands; recolored at render)
//
// Collisions keep the higher-precedence pack; the loser gets "-<pack>".

import { readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';

const ROOT = join(homedir(), '.local/share/joes/icons');

function* walk(dir) {
  let entries = [];
  try { entries = readdirSync(dir); } catch { return; }
  for (const e of entries) {
    if (e === '.DS_Store' || e === '__MACOSX') continue;
    const p = join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) yield* walk(p);
    else if (e.toLowerCase().endsWith('.svg')) yield p;
  }
}

const slug = (s) => s.toLowerCase().replace(/[_ ]+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
const pretty = (s) => s.replace(/[-_]+/g, ' ').trim();

const found = []; // {id, name, pack, path, prio}

// aws service + resource
for (const p of walk(join(ROOT, 'aws'))) {
  const f = p.split('/').pop();
  if (p.includes('Architecture-Service-Icons') && /_64\.svg$/i.test(f)) {
    const base = f.replace(/^Arch_/i, '').replace(/_64\.svg$/i, '');
    found.push({ id: slug(base), name: pretty(base), pack: 'aws', path: p, prio: 0 });
  } else if (p.includes('Resource-Icons') && /_Light\.svg$/i.test(f)) {
    const base = f.replace(/^Res_/i, '').replace(/_48_Light\.svg$/i, '').replace(/_Light\.svg$/i, '');
    found.push({ id: slug(base), name: pretty(base), pack: 'aws-res', path: p, prio: 1 });
  }
}

// azure
for (const p of walk(join(ROOT, 'azure'))) {
  const f = p.split('/').pop().replace(/\.svg$/i, '');
  const base = f.replace(/^\d+-icon-service-/i, '');
  found.push({ id: slug('azure-' + base.replace(/^azure-?/i, '')), name: pretty(base), pack: 'azure', path: p, prio: 2 });
}

// gcp — product folder names
for (const p of walk(join(ROOT, 'gcp'))) {
  const parts = p.split('/');
  const product = parts[parts.length - 2];
  found.push({ id: slug('gcp-' + product), name: pretty(product), pack: 'gcp', path: p, prio: 3 });
}

// tabler — generic solutions-architect vocabulary (servers, users, buildings…)
for (const p of walk(join(ROOT, 'tabler/node_modules/@tabler/icons/icons/outline'))) {
  const base = p.split('/').pop().replace(/\.svg$/i, '');
  found.push({ id: slug(base), name: pretty(base), pack: 'tabler', path: p, prio: 4 });
}

// simple-icons — external brands
for (const p of walk(join(ROOT, 'simple/node_modules/simple-icons/icons'))) {
  const base = p.split('/').pop().replace(/\.svg$/i, '');
  found.push({ id: slug(base), name: base, pack: 'simple', path: p, prio: 5 });
}

found.sort((a, b) => a.prio - b.prio);
const byId = new Map();
for (const e of found) {
  let id = e.id;
  if (byId.has(id)) {
    id = `${e.id}-${e.pack}`;
    if (byId.has(id)) continue; // true dupe inside one pack — drop
  }
  byId.set(id, { id, name: e.name, pack: e.pack, path: e.path });
}

const manifest = [...byId.values()];
writeFileSync(join(ROOT, 'manifest.json'), JSON.stringify(manifest));
const counts = {};
for (const e of manifest) counts[e.pack] = (counts[e.pack] || 0) + 1;
console.log('manifest:', manifest.length, 'icons', JSON.stringify(counts));
