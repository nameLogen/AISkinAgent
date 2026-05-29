import { DiffReporter } from '../src/report/diff.js';
import { join } from 'path';
import { mkdir } from 'fs/promises';

async function main() {
  const demoDir = 'workspace/demo_layout_editor';
  await mkdir(demoDir, { recursive: true });
  await mkdir(join(demoDir, 'originals'), { recursive: true });
  await mkdir(join(demoDir, 'output'), { recursive: true });

  const nodes = [
    { nodeId: 'root1', nodeName: 'MainMenu', parentId: undefined, siblingIndex: 0, position: { x: 0, y: 0 }, size: { width: 1334, height: 750 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: [], childrenIds: ['left1', 'btn1'] },
    { nodeId: 'left1', nodeName: 'LeftPanel', parentId: 'root1', siblingIndex: 0, position: { x: 0, y: 250 }, size: { width: 300, height: 500 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: ['cc.Sprite'], childrenIds: ['tab1', 'tab2'] },
    { nodeId: 'tab1', nodeName: 'tab_hero', parentId: 'left1', siblingIndex: 0, position: { x: 10, y: -10 }, size: { width: 80, height: 40 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: ['cc.Sprite'], childrenIds: [] },
    { nodeId: 'tab2', nodeName: 'tab_equip', parentId: 'left1', siblingIndex: 1, position: { x: 10, y: -60 }, size: { width: 80, height: 40 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: ['cc.Sprite'], childrenIds: [] },
    { nodeId: 'btn1', nodeName: 'btn_ok', parentId: 'root1', siblingIndex: 1, position: { x: 600, y: 100 }, size: { width: 140, height: 60 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: ['cc.Button', 'cc.Sprite'], childrenIds: [] },
  ];

  const reporter = new DiffReporter();
  await reporter.generate({
    refs: [],
    originalDir: join(demoDir, 'originals'),
    generatedDir: join(demoDir, 'output'),
    outputPath: join(demoDir, 'diff-report.html'),
    taskId: 'demo_layout_editor',
    layoutText: 'Prefab Layout: MainMenu (1334x750)\n───\n├── LeftPanel (x:0, y:250, w:300, h:500) [Sprite]\n│   ├── tab_hero (x:10, y:-10, w:80, h:40) [Sprite]\n│   └── tab_equip (x:10, y:-60, w:80, h:40) [Sprite]\n└── btn_ok (x:600, y:100, w:140, h:60) [Button, Sprite]',
    layoutAdvice: {
      adjustments: [
        { nodeName: 'btn_ok', action: 'resize', width: 180, height: 70, reason: '赛博朋克按钮更宽' },
        { nodeName: 'LeftPanel', action: 'offset', x: -20, y: 0, reason: '向左移动给按钮让空间' },
      ],
    },
    layoutNodesJson: JSON.stringify(nodes),
  });

  console.log('✅ Demo diff report generated:');
  console.log('   ' + join(process.cwd(), demoDir, 'diff-report.html'));
}

main().catch(console.error);
