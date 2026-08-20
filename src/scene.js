// scene.js — the diagram is a plain local file. It diffs like code.
//   nodes:  {id, icon, r, c}            (canvas cells, ghost-sized)
//   edges:  {from, to}                  (node ids; follow nodes around)
//   shapes: {type:'rect', r, c, h, w}   (containers, drawn under everything)

import { readFileSync, writeFileSync } from 'node:fs';

export const scene = { nodes: [], edges: [], shapes: [], texts: [] };

let counter = 1;
export function nodeId() { return 'n' + (counter++); }

export function loadScene(path) {
  try {
    const s = JSON.parse(readFileSync(path, 'utf8'));
    scene.nodes = Array.isArray(s.nodes) ? s.nodes : [];
    scene.edges = Array.isArray(s.edges) ? s.edges : [];
    scene.shapes = Array.isArray(s.shapes) ? s.shapes : [];
    scene.texts = Array.isArray(s.texts) ? s.texts : [];
  } catch {}
  for (const n of scene.nodes) if (!n.id) n.id = nodeId();
  const max = scene.nodes
    .map((n) => parseInt(String(n.id).replace(/^n/, ''), 10))
    .filter((x) => !isNaN(x));
  if (max.length) counter = Math.max(...max) + 1;
}

export function saveScene(path) {
  try { writeFileSync(path, JSON.stringify(scene, null, 2) + '\n'); } catch {}
}
