/**
 * 布局文本渲染器
 * 将 NodeLayout[] 格式化为人类/AI 可读的树形文本描述
 */

import type { NodeLayout } from '../parser/layout.js';

export interface LayoutTextOptions {
  /** 是否显示组件类型 */
  showComponents?: boolean;
  /** 是否显示 anchor */
  showAnchor?: boolean;
  /** 是否显示 scale/rotation */
  showTransform?: boolean;
  /** 小数精度 */
  precision?: number;
  /** 最大深度（-1 表示无限制） */
  maxDepth?: number;
}

/**
 * 将节点布局数组渲染为树形文本
 */
export function renderLayoutText(
  nodes: NodeLayout[],
  rootId: string,
  options: LayoutTextOptions = {}
): string {
  const {
    showComponents = true,
    showAnchor = false,
    showTransform = false,
    precision = 1,
    maxDepth = -1,
  } = options;

  // 构建索引
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  const childrenOf = new Map<string, NodeLayout[]>();
  for (const node of nodes) {
    const pid = node.parentId ?? '';
    if (!childrenOf.has(pid)) childrenOf.set(pid, []);
    childrenOf.get(pid)!.push(node);
  }

  const root = byId.get(rootId);
  if (!root) return '';

  const lines: string[] = [];
  lines.push(`Prefab Layout: ${root.nodeName} (${root.size.width}x${root.size.height})`);
  lines.push('─'.repeat(60));

  renderNodeRecursive(root, '', true, 0, byId, childrenOf, lines, {
    showComponents,
    showAnchor,
    showTransform,
    precision,
    maxDepth,
  });

  return lines.join('\n');
}

function renderNodeRecursive(
  node: NodeLayout,
  prefix: string,
  isLast: boolean,
  depth: number,
  byId: Map<string, NodeLayout>,
  childrenOf: Map<string, NodeLayout[]>,
  lines: string[],
  opts: Required<LayoutTextOptions>
): void {
  if (opts.maxDepth >= 0 && depth > opts.maxDepth) return;

  const branch = isLast ? '└── ' : '├── ';
  const p = opts.precision;

  // 基础信息: name + pos + size
  let info = `${node.nodeName} (x:${fmt(node.position.x, p)}, y:${fmt(node.position.y, p)}, w:${fmt(node.size.width, p)}, h:${fmt(node.size.height, p)})`;

  // 组件类型标注
  if (opts.showComponents && node.componentTypes.length > 0) {
    const shortTypes = node.componentTypes.map((t) => t.replace(/^cc\./, ''));
    info += ` [${shortTypes.join(', ')}]`;
  }

  // anchor
  if (opts.showAnchor) {
    info += ` anchor(${fmt(node.anchor.x, 2)},${fmt(node.anchor.y, 2)})`;
  }

  // transform
  if (opts.showTransform && (node.scale.x !== 1 || node.scale.y !== 1 || node.rotation !== 0)) {
    info += ` scale(${fmt(node.scale.x, p)},${fmt(node.scale.y, p)}) rot(${fmt(node.rotation, p)}°)`;
  }

  // 隐藏标记
  if (!node.active) {
    info += ' [hidden]';
  }

  lines.push(prefix + branch + info);

  // 子节点
  const children = childrenOf.get(node.nodeId) ?? [];
  const nextPrefix = prefix + (isLast ? '    ' : '│   ');

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    renderNodeRecursive(child, nextPrefix, i === children.length - 1, depth + 1, byId, childrenOf, lines, opts);
  }
}

function fmt(n: number, p: number): string {
  return n.toFixed(p).replace(/\.0+$/, '').replace(/(\.[0-9]*?)0+$/, '$1');
}

/**
 * 生成紧凑的单行格式（用于选择器匹配或日志）
 */
export function renderCompactLine(node: NodeLayout): string {
  const comps = node.componentTypes.map((t) => t.replace(/^cc\./, '')).join(',');
  return `${node.nodeName} pos(${node.position.x.toFixed(0)},${node.position.y.toFixed(0)}) size(${node.size.width.toFixed(0)}x${node.size.height.toFixed(0)})${comps ? ' [' + comps + ']' : ''}`;
}
