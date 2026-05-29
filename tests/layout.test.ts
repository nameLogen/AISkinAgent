import { describe, it, expect } from 'vitest';
import { extractLayouts } from '../src/parser/layout.js';
import { renderLayoutText } from '../src/renderer/layout-text.js';
import { LayoutTransformer, applyLayoutPatches } from '../src/transformer/layout.js';
import type { LayoutAdvice } from '../src/advisor/layout.js';

describe('Layout Extraction', () => {
  it('should extract node hierarchy with positions and sizes', () => {
    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'Root',
        _id: 'root1',
        _active: true,
        _position: { __type__: 'cc.Vec2', x: 0, y: 0 },
        _contentSize: { __type__: 'cc.Size', width: 1334, height: 750 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
        _scale: { __type__: 'cc.Vec2', x: 1, y: 1 },
        _children: [{ __id__: 2 }, { __id__: 3 }],
        _components: [],
      },
      {
        __type__: 'cc.Node',
        _name: 'LeftPanel',
        _id: 'left1',
        _active: true,
        _parent: { __id__: 1 },
        _position: { __type__: 'cc.Vec2', x: 150, y: 375 },
        _contentSize: { __type__: 'cc.Size', width: 300, height: 500 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
        _scale: { __type__: 'cc.Vec2', x: 1, y: 1 },
        _children: [{ __id__: 4 }],
        _components: [{ __id__: 5 }],
      },
      {
        __type__: 'cc.Node',
        _name: 'btn_ok',
        _id: 'btn1',
        _active: true,
        _parent: { __id__: 1 },
        _position: { __type__: 'cc.Vec2', x: 600, y: 100 },
        _contentSize: { __type__: 'cc.Size', width: 140, height: 60 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
        _scale: { __type__: 'cc.Vec2', x: 1, y: 1 },
        _children: [],
        _components: [{ __id__: 6 }],
      },
      {
        __type__: 'cc.Node',
        _name: 'tab_hero',
        _id: 'tab1',
        _active: true,
        _parent: { __id__: 2 },
        _position: { __type__: 'cc.Vec2', x: 0, y: 200 },
        _contentSize: { __type__: 'cc.Size', width: 80, height: 40 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
        _scale: { __type__: 'cc.Vec2', x: 1, y: 1 },
        _children: [],
        _components: [{ __id__: 7 }],
      },
      { __type__: 'cc.Sprite', node: { __id__: 2 }, _spriteFrame: { __uuid__: 'uuid-panel' } },
      { __type__: 'cc.Button', node: { __id__: 3 }, _N$normalColor: { r: 255, g: 255, b: 255, a: 255 } },
      { __type__: 'cc.Sprite', node: { __id__: 4 }, _spriteFrame: { __uuid__: 'uuid-tab' } },
    ];

    const result = extractLayouts(prefabData);

    expect(result.rootId).toBe('root1');
    expect(result.nodes).toHaveLength(4);

    const root = result.nodes.find((n) => n.nodeId === 'root1');
    expect(root).toBeDefined();
    expect(root!.size).toEqual({ width: 1334, height: 750 });
    expect(root!.childrenIds).toEqual(['left1', 'btn1']);

    const leftPanel = result.nodes.find((n) => n.nodeId === 'left1');
    expect(leftPanel).toBeDefined();
    expect(leftPanel!.parentId).toBe('root1');
    expect(leftPanel!.position).toEqual({ x: 150, y: 375 });
    expect(leftPanel!.componentTypes).toContain('cc.Sprite');
    expect(leftPanel!.childrenIds).toEqual(['tab1']);

    const btn = result.nodes.find((n) => n.nodeId === 'btn1');
    expect(btn).toBeDefined();
    expect(btn!.size).toEqual({ width: 140, height: 60 });
    expect(btn!.componentTypes).toContain('cc.Button');

    const tab = result.nodes.find((n) => n.nodeId === 'tab1');
    expect(tab).toBeDefined();
    expect(tab!.parentId).toBe('left1');
    expect(tab!.siblingIndex).toBe(0);
  });

  it('should skip nested prefab instances in layout extraction', () => {
    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'root',
        _id: 'root1',
        _active: true,
        _children: [{ __id__: 2 }],
        _components: [],
      },
      {
        __type__: 'cc.Node',
        _name: 'nestedInstance',
        _id: 'nested1',
        _active: true,
        _parent: { __id__: 1 },
        _prefab: { __id__: 3 },
        _children: [{ __id__: 4 }],
        _components: [],
      },
      {
        __type__: 'cc.PrefabInfo',
        root: { __id__: 2 },
        asset: { __uuid__: 'nested-prefab-uuid' },
      },
      {
        __type__: 'cc.Node',
        _name: 'innerNode',
        _id: 'inner1',
        _active: true,
        _parent: { __id__: 2 },
        _children: [],
        _components: [],
      },
    ];

    const result = extractLayouts(prefabData);
    // nestedInstance 是嵌套 prefab 根，应该被跳过
    // 所以只有 root 被提取（innerNode 是 nestedInstance 的子节点，也被跳过）
    expect(result.nodes).toHaveLength(1);
    expect(result.nodes[0].nodeName).toBe('root');
  });
});

describe('Layout Text Renderer', () => {
  it('should render tree text with correct indentation', () => {
    const nodes = [
      {
        nodeId: 'root1',
        nodeName: 'Root',
        parentId: undefined,
        siblingIndex: 0,
        position: { x: 0, y: 0 },
        size: { width: 1334, height: 750 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: [],
        childrenIds: ['left1', 'btn1'],
      },
      {
        nodeId: 'left1',
        nodeName: 'LeftPanel',
        parentId: 'root1',
        siblingIndex: 0,
        position: { x: 150, y: 375 },
        size: { width: 300, height: 500 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: ['cc.Sprite'],
        childrenIds: [],
      },
      {
        nodeId: 'btn1',
        nodeName: 'btn_ok',
        parentId: 'root1',
        siblingIndex: 1,
        position: { x: 600, y: 100 },
        size: { width: 140, height: 60 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: ['cc.Button'],
        childrenIds: [],
      },
    ];

    const text = renderLayoutText(nodes, 'root1');

    expect(text).toContain('Prefab Layout: Root (1334x750)');
    expect(text).toContain('LeftPanel (x:150, y:375, w:300, h:500) [Sprite]');
    expect(text).toContain('btn_ok (x:600, y:100, w:140, h:60) [Button]');
  });

  it('should mark hidden nodes', () => {
    const nodes = [
      {
        nodeId: 'root1',
        nodeName: 'Root',
        parentId: undefined,
        siblingIndex: 0,
        position: { x: 0, y: 0 },
        size: { width: 100, height: 100 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: [],
        childrenIds: ['hidden1'],
      },
      {
        nodeId: 'hidden1',
        nodeName: 'Secret',
        parentId: 'root1',
        siblingIndex: 0,
        position: { x: 0, y: 0 },
        size: { width: 50, height: 50 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: false,
        componentTypes: [],
        childrenIds: [],
      },
    ];

    const text = renderLayoutText(nodes, 'root1');
    expect(text).toContain('[hidden]');
  });
});

describe('Layout Transformer', () => {
  it('should transform resize advice into patches', () => {
    const nodes = [
      {
        nodeId: 'btn1',
        nodeName: 'btn_ok',
        parentId: 'root1',
        siblingIndex: 0,
        position: { x: 100, y: 50 },
        size: { width: 140, height: 60 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: ['cc.Button'],
        childrenIds: [],
      },
    ];

    const advice: LayoutAdvice = {
      adjustments: [
        {
          nodeName: 'btn_ok',
          action: 'resize',
          width: 180,
          height: 70,
          reason: 'Cyberpunk buttons are wider',
        },
      ],
    };

    const transformer = new LayoutTransformer();
    const patches = transformer.transform(nodes, advice);

    expect(patches.size).toBe(1);
    const patch = patches.get('btn1');
    expect(patch).toBeDefined();
    expect(patch!.size).toEqual({ width: 180, height: 70 });
  });

  it('should transform offset advice into positionOffset patches', () => {
    const nodes = [
      {
        nodeId: 'tab1',
        nodeName: 'tab_hero',
        parentId: 'panel1',
        siblingIndex: 0,
        position: { x: 10, y: -10 },
        size: { width: 80, height: 40 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: ['cc.Sprite'],
        childrenIds: [],
      },
    ];

    const advice: LayoutAdvice = {
      adjustments: [
        {
          nodeName: 'tab_hero',
          action: 'offset',
          x: 20,
          y: -10,
          reason: 'Move tab right and down',
        },
      ],
    };

    const transformer = new LayoutTransformer();
    const patches = transformer.transform(nodes, advice);

    const patch = patches.get('tab1');
    expect(patch).toBeDefined();
    expect(patch!.positionOffset).toEqual({ x: 20, y: -10 });
  });

  it('should merge multiple patches for the same node', () => {
    const nodes = [
      {
        nodeId: 'btn1',
        nodeName: 'btn_ok',
        parentId: 'root1',
        siblingIndex: 0,
        position: { x: 100, y: 50 },
        size: { width: 140, height: 60 },
        anchor: { x: 0.5, y: 0.5 },
        scale: { x: 1, y: 1 },
        rotation: 0,
        active: true,
        componentTypes: ['cc.Button'],
        childrenIds: [],
      },
    ];

    const advice: LayoutAdvice = {
      adjustments: [
        {
          nodeName: 'btn_ok',
          action: 'resize',
          width: 180,
          height: 70,
          reason: 'Wider button',
        },
        {
          nodeName: 'btn_ok',
          action: 'offset',
          x: 10,
          y: 0,
          reason: 'Shift right',
        },
      ],
    };

    const transformer = new LayoutTransformer();
    const patches = transformer.transform(nodes, advice);

    const patch = patches.get('btn1');
    expect(patch).toBeDefined();
    expect(patch!.size).toEqual({ width: 180, height: 70 });
    expect(patch!.positionOffset).toEqual({ x: 10, y: 0 });
  });
});

describe('Apply Layout Patches to Prefab Data', () => {
  it('should apply size and position patches to cc.Node objects', () => {
    const data: unknown[] = [
      {
        __type__: 'cc.Node',
        _id: 'btn1',
        _name: 'btn_ok',
        _position: { __type__: 'cc.Vec2', x: 100, y: 50 },
        _contentSize: { __type__: 'cc.Size', width: 140, height: 60 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0, y: 0 }, // 左下角锚点，resize 不补偿
        _scale: { __type__: 'cc.Vec2', x: 1, y: 1 },
      },
    ];

    const patches = new Map([
      [
        'btn1',
        {
          nodeId: 'btn1',
          nodeName: 'btn_ok',
          size: { width: 180, height: 70 },
          positionOffset: { x: 20, y: -10 },
          scale: { x: 1.1, y: 1.1 },
        },
      ],
    ]);

    applyLayoutPatches(data, patches);

    const node = data[0] as Record<string, unknown>;
    expect(node['_contentSize']).toEqual({
      __type__: 'cc.Size',
      width: 180,
      height: 70,
    });
    // anchor=(0,0), resize 不补偿; offset: 100+20=120, 50-10=40
    expect(node['_position']).toEqual({
      __type__: 'cc.Vec2',
      x: 120,
      y: 40,
    });
    expect(node['_scale']).toEqual({
      __type__: 'cc.Vec2',
      x: 1.1,
      y: 1.1,
    });
  });

  it('should not modify nodes without patches', () => {
    const data: unknown[] = [
      {
        __type__: 'cc.Node',
        _id: 'other',
        _name: 'other_node',
        _position: { __type__: 'cc.Vec2', x: 0, y: 0 },
        _contentSize: { __type__: 'cc.Size', width: 100, height: 100 },
      },
    ];

    applyLayoutPatches(data, new Map());

    const node = data[0] as Record<string, unknown>;
    expect(node['_contentSize']).toEqual({ __type__: 'cc.Size', width: 100, height: 100 });
  });

  it('should compensate position based on anchor when resizing (center anchor)', () => {
    // anchor=(0.5, 0.5): resize 时 position 应补偿 (delta * 0.5) 以保持中心不变
    const data: unknown[] = [
      {
        __type__: 'cc.Node',
        _id: 'btn1',
        _name: 'btn_ok',
        _position: { __type__: 'cc.Vec2', x: 100, y: 50 },
        _contentSize: { __type__: 'cc.Size', width: 140, height: 60 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
      },
    ];

    const patches = new Map([
      [
        'btn1',
        {
          nodeId: 'btn1',
          nodeName: 'btn_ok',
          size: { width: 180, height: 70 },
        },
      ],
    ]);

    applyLayoutPatches(data, patches);

    const node = data[0] as Record<string, unknown>;
    expect(node['_contentSize']).toEqual({ __type__: 'cc.Size', width: 180, height: 70 });
    // delta = (180-140)*0.5 = 20, (70-60)*0.5 = 5
    expect(node['_position']).toEqual({ __type__: 'cc.Vec2', x: 120, y: 55 });
  });

  it('should compensate position based on anchor when resizing (left-bottom anchor)', () => {
    // anchor=(0, 0): resize 时 position 不应补偿，保持左下角不变
    const data: unknown[] = [
      {
        __type__: 'cc.Node',
        _id: 'panel1',
        _name: 'LeftPanel',
        _position: { __type__: 'cc.Vec2', x: 0, y: 0 },
        _contentSize: { __type__: 'cc.Size', width: 300, height: 500 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0, y: 0 },
      },
    ];

    const patches = new Map([
      [
        'panel1',
        {
          nodeId: 'panel1',
          nodeName: 'LeftPanel',
          size: { width: 280, height: 500 },
        },
      ],
    ]);

    applyLayoutPatches(data, patches);

    const node = data[0] as Record<string, unknown>;
    expect(node['_contentSize']).toEqual({ __type__: 'cc.Size', width: 280, height: 500 });
    // delta = (280-300)*0 = 0, position 不变
    expect(node['_position']).toEqual({ __type__: 'cc.Vec2', x: 0, y: 0 });
  });

  it('should compensate position based on anchor when resizing (top-right anchor)', () => {
    // anchor=(1, 1): resize 时 position 应补偿 delta 以保持右上角不变
    const data: unknown[] = [
      {
        __type__: 'cc.Node',
        _id: 'badge1',
        _name: 'Badge',
        _position: { __type__: 'cc.Vec2', x: 200, y: 200 },
        _contentSize: { __type__: 'cc.Size', width: 40, height: 40 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 1, y: 1 },
      },
    ];

    const patches = new Map([
      [
        'badge1',
        {
          nodeId: 'badge1',
          nodeName: 'Badge',
          size: { width: 60, height: 60 },
        },
      ],
    ]);

    applyLayoutPatches(data, patches);

    const node = data[0] as Record<string, unknown>;
    expect(node['_contentSize']).toEqual({ __type__: 'cc.Size', width: 60, height: 60 });
    // delta = (60-40)*1 = 20, position += 20
    expect(node['_position']).toEqual({ __type__: 'cc.Vec2', x: 220, y: 220 });
  });

  it('should apply anchor compensation before position offset', () => {
    // 先 resize 补偿，再叠加 offset
    const data: unknown[] = [
      {
        __type__: 'cc.Node',
        _id: 'btn1',
        _name: 'btn_ok',
        _position: { __type__: 'cc.Vec2', x: 100, y: 50 },
        _contentSize: { __type__: 'cc.Size', width: 140, height: 60 },
        _anchorPoint: { __type__: 'cc.Vec2', x: 0.5, y: 0.5 },
      },
    ];

    const patches = new Map([
      [
        'btn1',
        {
          nodeId: 'btn1',
          nodeName: 'btn_ok',
          size: { width: 180, height: 70 },
          positionOffset: { x: 10, y: -5 },
        },
      ],
    ]);

    applyLayoutPatches(data, patches);

    const node = data[0] as Record<string, unknown>;
    // compensation: +20, +5 → position = 120, 55
    // offset: +10, -5 → final = 130, 50
    expect(node['_position']).toEqual({ __type__: 'cc.Vec2', x: 130, y: 50 });
  });
});
