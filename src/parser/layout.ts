/**
 * Prefab 节点布局信息提取
 * 从 Cocos 2.x prefab JSON 中提取完整的几何和层级信息
 */

/** 单个节点的布局信息 */
export interface NodeLayout {
  /** 节点内部 _id */
  nodeId: string;
  /** 节点名称 */
  nodeName: string;
  /** 父节点 _id */
  parentId?: string;
  /** 在父节点 children 数组中的索引 */
  siblingIndex: number;
  /** 本地坐标（相对于父节点锚点） */
  position: { x: number; y: number };
  /** 内容尺寸 */
  size: { width: number; height: number };
  /** 锚点 (0-1) */
  anchor: { x: number; y: number };
  /** 缩放 */
  scale: { x: number; y: number };
  /** 旋转角度（度） */
  rotation: number;
  /** 是否可见 */
  active: boolean;
  /** 节点上挂载的组件类型列表（用于选择器匹配） */
  componentTypes: string[];
  /** 子节点 ID 列表 */
  childrenIds: string[];
}

/** 布局提取结果 */
export interface LayoutExtractResult {
  /** 所有节点的布局信息（按层级前序遍历顺序） */
  nodes: NodeLayout[];
  /** 根节点 ID */
  rootId: string;
}

/**
 * 从 prefab 数组数据中提取完整布局树
 */
export function extractLayouts(data: unknown[]): LayoutExtractResult {
  const nodes: NodeLayout[] = [];
  const processed = new Set<number>();

  // 找到根节点（没有 _parent 的 cc.Node）
  let rootIndex = -1;
  for (let i = 0; i < data.length; i++) {
    const item = data[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    if (obj['__type__'] === 'cc.Node') {
      const parent = obj['_parent'];
      if (parent === null || parent === undefined) {
        rootIndex = i;
        break;
      }
    }
  }

  if (rootIndex < 0) {
    return { nodes: [], rootId: '' };
  }

  const root = data[rootIndex] as Record<string, unknown>;
  const rootId = (root['_id'] as string) || `node_${rootIndex}`;

  // 递归提取
  extractNode(data, rootIndex, undefined, 0, nodes, processed, rootIndex);

  return { nodes, rootId };
}

function extractNode(
  data: unknown[],
  nodeIndex: number,
  parentId: string | undefined,
  siblingIndex: number,
  results: NodeLayout[],
  processed: Set<number>,
  prefabRootIndex: number
): void {
  if (processed.has(nodeIndex)) return;
  processed.add(nodeIndex);

  const node = data[nodeIndex] as Record<string, unknown> | undefined;
  if (!node || typeof node !== 'object') return;
  if (node['__type__'] !== 'cc.Node') return;

  // 跳过嵌套 prefab 实例（与 spriteFrame 提取逻辑一致）
  const prefabInfoId = node['_prefab'];
  if (prefabInfoId && typeof prefabInfoId === 'object') {
    const pid = (prefabInfoId as Record<string, unknown>)['__id__'];
    if (typeof pid === 'number') {
      const prefabInfo = data[pid];
      if (prefabInfo && typeof prefabInfo === 'object') {
        const pi = prefabInfo as Record<string, unknown>;
        const rootRef = pi['root'] as Record<string, unknown> | undefined;
        const rootId = rootRef?.['__id__'] as number | undefined;
        if (rootId === nodeIndex && nodeIndex !== prefabRootIndex) {
          return; // 跳过嵌套 prefab 实例
        }
      }
    }
  }

  const nodeId = (node['_id'] as string) || `node_${nodeIndex}`;
  const nodeName = (node['_name'] as string) || 'unnamed';

  // 提取组件类型
  const componentTypes: string[] = [];
  const componentIds = node['_components'];
  if (Array.isArray(componentIds)) {
    for (const compRef of componentIds) {
      if (!compRef || typeof compRef !== 'object') continue;
      const compId = (compRef as Record<string, unknown>)['__id__'];
      if (typeof compId !== 'number') continue;
      const comp = data[compId];
      if (comp && typeof comp === 'object') {
        const type = (comp as Record<string, unknown>)['__type__'] as string;
        if (type) componentTypes.push(type);
      }
    }
  }

  // 提取子节点 ID
  const childrenIds: string[] = [];
  const children = node['_children'];
  if (Array.isArray(children)) {
    for (const childRef of children) {
      if (!childRef || typeof childRef !== 'object') continue;
      const childId = (childRef as Record<string, unknown>)['__id__'];
      if (typeof childId === 'number') {
        const child = data[childId];
        if (child && typeof child === 'object') {
          const childObj = child as Record<string, unknown>;
          const cid = (childObj['_id'] as string) || `node_${childId}`;
          childrenIds.push(cid);
        }
      }
    }
  }

  const layout: NodeLayout = {
    nodeId,
    nodeName,
    parentId,
    siblingIndex,
    position: extractVec2(node, '_position'),
    size: extractSize(node),
    anchor: extractVec2(node, '_anchorPoint'),
    scale: extractVec2(node, '_scale'),
    rotation: extractRotation(node),
    active: node['_active'] !== false,
    componentTypes,
    childrenIds,
  };

  results.push(layout);

  // 递归处理子节点
  if (Array.isArray(children)) {
    for (let i = 0; i < children.length; i++) {
      const childRef = children[i];
      if (!childRef || typeof childRef !== 'object') continue;
      const childId = (childRef as Record<string, unknown>)['__id__'];
      if (typeof childId === 'number') {
        extractNode(data, childId, nodeId, i, results, processed, prefabRootIndex);
      }
    }
  }
}

function extractVec2(
  node: Record<string, unknown>,
  key: string
): { x: number; y: number } {
  // 1. Try direct property (e.g. _position, _anchorPoint, _scale)
  const val = node[key];
  if (val && typeof val === 'object') {
    const v = val as Record<string, unknown>;
    const x = v['x'];
    const y = v['y'];
    if (typeof x === 'number' && typeof y === 'number') {
      return { x, y };
    }
  }

  // 2. Fallback for _position / _scale: Cocos 2.x stores them in _trs TypedArray
  // _trs.array: [x, y, z, rx, ry, rz, sx, sy, sz, ...]
  if (key === '_position' || key === '_scale') {
    const trs = node['_trs'];
    if (trs && typeof trs === 'object') {
      const arr = (trs as Record<string, unknown>)['array'];
      if (Array.isArray(arr)) {
        const idx = key === '_position' ? 0 : 6;
        const x = arr[idx];
        const y = arr[idx + 1];
        if (typeof x === 'number' && typeof y === 'number') {
          return { x, y };
        }
      }
    }
  }

  return { x: 0, y: 0 };
}

function extractSize(node: Record<string, unknown>): { width: number; height: number } {
  const contentSize = node['_contentSize'];
  if (contentSize && typeof contentSize === 'object') {
    const cs = contentSize as Record<string, unknown>;
    const width = cs['width'];
    const height = cs['height'];
    if (typeof width === 'number' && typeof height === 'number') {
      return { width, height };
    }
  }
  return { width: 0, height: 0 };
}

function extractRotation(node: Record<string, unknown>): number {
  const rot = node['_rotationX'] ?? node['_rotationY'] ?? node['_eulerAngles'];
  if (typeof rot === 'number') return rot;
  if (rot && typeof rot === 'object') {
    const r = rot as Record<string, unknown>;
    const x = r['x'];
    if (typeof x === 'number') return x;
  }

  // Fallback: _trs TypedArray, rotation z is at index 5
  const trs = node['_trs'];
  if (trs && typeof trs === 'object') {
    const arr = (trs as Record<string, unknown>)['array'];
    if (Array.isArray(arr) && arr.length > 5) {
      const rz = arr[5];
      if (typeof rz === 'number') return rz;
    }
  }

  return 0;
}
