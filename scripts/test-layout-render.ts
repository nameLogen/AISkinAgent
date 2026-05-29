import { readFileSync, writeFileSync } from 'fs';
import { extractLayouts } from '../src/parser/layout.js';

const lastResult = JSON.parse(readFileSync('workspace/last-result.json', 'utf-8'));
const prefabPath = lastResult.results[0].prefabPath;

const rawData = JSON.parse(readFileSync(prefabPath, 'utf-8'));
const layouts = extractLayouts(rawData);
const nodes = layouts.nodes || [];

function getWorldPos(node: any, byId: Map<string, any>): { x: number; y: number } {
  if (!node.parentId) return { x: node.position.x, y: node.position.y };
  const parent = byId.get(node.parentId);
  const pw = parent ? getWorldPos(parent, byId) : { x: 0, y: 0 };
  return { x: pw.x + node.position.x, y: pw.y + node.position.y };
}

const byId = new Map(nodes.map((n: any) => [n.nodeId, n]));

const CANVAS_W = 900;
const CANVAS_H = 650;

let minWX = Infinity, minWY = Infinity, maxWX = -Infinity, maxWY = -Infinity;
for (const n of nodes) {
  const world = getWorldPos(n, byId);
  const left = world.x - n.size.width * n.anchor.x;
  const right = world.x + n.size.width * (1 - n.anchor.x);
  const bottom = world.y - n.size.height * n.anchor.y;
  const top = world.y + n.size.height * (1 - n.anchor.y);
  minWX = Math.min(minWX, left);
  maxWX = Math.max(maxWX, right);
  minWY = Math.min(minWY, bottom);
  maxWY = Math.max(maxWY, top);
}

const contentW = Math.max(maxWX - minWX, 1);
const contentH = Math.max(maxWY - minWY, 1);
const SCALE = Math.min(CANVAS_W / contentW, CANVAS_H / contentH) * 0.9;
const PADDING_X = (CANVAS_W - contentW * SCALE) / 2;
const PADDING_Y = (CANVAS_H - contentH * SCALE) / 2;

console.log(`Nodes: ${nodes.length}`);
console.log(`Bounds: [${minWX.toFixed(1)}, ${minWY.toFixed(1)}] - [${maxWX.toFixed(1)}, ${maxWY.toFixed(1)}]`);
console.log(`Content: ${contentW.toFixed(1)} x ${contentH.toFixed(1)}`);
console.log(`SCALE: ${SCALE.toFixed(3)}`);
console.log(`Padding: ${PADDING_X.toFixed(1)}, ${PADDING_Y.toFixed(1)}`);

function toCanvas(leftWorld: number, bottomWorld: number, w: number, h: number) {
  const left = (leftWorld - minWX) * SCALE + PADDING_X;
  const top = (maxWY - (bottomWorld + h)) * SCALE + PADDING_Y;
  return { left, top, width: w * SCALE, height: h * SCALE };
}

const nodeData = nodes.map((n: any) => {
  const world = getWorldPos(n, byId);
  const leftWorld = world.x - n.size.width * n.anchor.x;
  const bottomWorld = world.y - n.size.height * n.anchor.y;
  const c = toCanvas(leftWorld, bottomWorld, n.size.width, n.size.height);
  return { name: n.nodeName, ...c, worldX: world.x, worldY: world.y };
});

let html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Layout Test</title>
<style>body{background:#1a1a2e;margin:0;font-family:sans-serif;} 
#wrap{display:flex;justify-content:center;align-items:center;height:100vh;}
canvas{background:#16213e;border:2px solid #0f3460;border-radius:8px;}
</style></head><body><div id="wrap"><canvas id="cv" width="${CANVAS_W}" height="${CANVAS_H}"></canvas></div>
<script>
const canvas = document.getElementById('cv');
const ctx = canvas.getContext('2d');
const nodes = ${JSON.stringify(nodeData)};

nodes.forEach((n, i) => {
  ctx.strokeStyle = i === 0 ? '#e94560' : '#4cc9f0';
  ctx.lineWidth = i === 0 ? 2 : 1;
  ctx.strokeRect(n.left, n.top, n.width, n.height);
  ctx.fillStyle = '#ffffff';
  ctx.font = '10px sans-serif';
  const label = n.name + ' (' + Math.round(n.worldX) + ',' + Math.round(n.worldY) + ')';
  ctx.fillText(label, n.left + 2, Math.max(n.top + 12, 12));
});

ctx.strokeStyle = '#888';
ctx.setLineDash([4, 4]);
ctx.strokeRect(${PADDING_X}, ${PADDING_Y}, ${contentW * SCALE}, ${contentH * SCALE});
</script></body></html>`;

const outPath = 'workspace/task_1780043704293_0/layout-test.html';
writeFileSync(outPath, html);
console.log('Written to', outPath);
