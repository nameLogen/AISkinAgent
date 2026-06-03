import { readFile } from 'fs/promises';
import { FatalError } from '../errors/types.js';
import { extractLayouts, type NodeLayout, type LayoutExtractResult } from './layout.js';

/** Cocos Creator 2.x prefab 中的组件引用信息 */
export interface SpriteFrameRef {
  /** 节点内部 _id */
  nodeId: string;
  /** 节点名称 */
  nodeName: string;
  /** 组件类型 */
  componentType: string;
  /** spriteFrame UUID */
  spriteFrameUuid: string;
  /** 属性路径（如 _spriteFrame、_N$normalSprite） */
  propertyPath: string;
  /** 节点尺寸 */
  size?: { width: number; height: number };
  /** 节点颜色（RGBA） */
  color?: { r: number; g: number; b: number; a: number };
  /** 是否为 9-slice */
  isSliced?: boolean;
  /** 是否来自隐藏节点（active=false） */
  isHidden?: boolean;
}

/** 颜色引用信息 */
export interface ColorRef {
  /** 节点内部 _id */
  nodeId: string;
  /** 节点名称 */
  nodeName: string;
  /** 组件类型 */
  componentType: string;
  /** 属性路径（如 _N$normalColor、_color） */
  propertyPath: string;
  /** 颜色值 */
  color: { r: number; g: number; b: number; a: number };
}

/** Prefab 解析结果 */
export interface PrefabParseResult {
  /** 所有 spriteFrame 引用 */
  spriteFrames: SpriteFrameRef[];
  /** 所有颜色引用 */
  colors: ColorRef[];
  /** 节点布局信息 */
  layouts: LayoutExtractResult;
  /** 原始 prefab 数组数据 */
  rawData: unknown[];
  /** prefab 文件路径 */
  filePath: string;
}

/** Cocos 2.x 中可能持有 spriteFrame 的组件类型及属性路径 */
const SPRITE_FRAME_COMPONENTS: Record<string, string[]> = {
  'cc.Sprite': ['_spriteFrame'],
  'cc.Button': ['_N$normalSprite', '_N$pressedSprite', '_N$hoverSprite', '_N$disabledSprite'],
  'cc.Slider': ['_N$barSprite', '_N$progressBar'],
  'cc.ScrollView': ['_N$barSprite'],
  'cc.ProgressBar': ['_N$barSprite', '_N$progressBar'],
  'cc.Toggle': ['_N$checkMark'],
  'cc.EditBox': ['_N$backgroundImage'],
  'cc.Mask': ['_spriteFrame'],
};

/**
 * Prefab 解析器
 * 读取 Cocos Creator 2.x prefab JSON（数组格式），提取所有 spriteFrame 引用
 *
 * Cocos 2.x prefab 格式：
 * - 根是一个数组，每个元素是一个对象，通过 __id__（数组索引）互相引用
 * - 节点（cc.Node）的 _components 是 __id__ 数组，指向组件对象
 * - 组件对象的 node 字段是 __id__，指向所属节点
 */
export class PrefabParser {
  /**
   * 解析 prefab 文件
   */
  async parse(filePath: string): Promise<PrefabParseResult> {
    let content: string;
    try {
      content = await readFile(filePath, 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to read prefab file: ${filePath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    let data: unknown;
    try {
      data = JSON.parse(content);
    } catch (err) {
      throw new FatalError(`Invalid JSON in prefab file: ${filePath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    if (!Array.isArray(data)) {
      throw new FatalError(`Unexpected prefab format: expected array, got ${typeof data}`);
    }

    const spriteFrames = this.extractSpriteFrames(data);
    const colors = this.extractComponentColors(data);
    const layouts = extractLayouts(data);

    return {
      spriteFrames,
      colors,
      layouts,
      rawData: data,
      filePath,
    };
  }

  /**
   * 从 prefab 数组中提取所有 spriteFrame 引用
   */
  private extractSpriteFrames(data: unknown[]): SpriteFrameRef[] {
    const results: SpriteFrameRef[] = [];
    const processed = new Set<number>();

    // 找到当前 prefab 的根节点（没有 _parent 的 cc.Node）
    let prefabRootIndex = -1;
    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (!item || typeof item !== 'object') continue;

      const obj = item as Record<string, unknown>;
      if (obj['__type__'] === 'cc.Node') {
        const parent = obj['_parent'];
        if (parent === null || parent === undefined) {
          prefabRootIndex = i;
          break;
        }
      }
    }

    if (prefabRootIndex >= 0) {
      const root = data[prefabRootIndex];
      if (root && typeof root === 'object') {
        this.processNode(root as Record<string, unknown>, prefabRootIndex, data, results, processed, prefabRootIndex);
      }
    }

    return results;
  }

  /**
   * 处理单个节点，提取其所有组件中的 spriteFrame
   */
  private processNode(
    node: Record<string, unknown>,
    nodeIndex: number,
    data: unknown[],
    results: SpriteFrameRef[],
    processed: Set<number>,
    prefabRootIndex: number
  ): void {
    if (!node || typeof node !== 'object') return;
    if (processed.has(nodeIndex)) return;
    processed.add(nodeIndex);

    // 检查当前节点是否是嵌套 prefab 实例
    // Cocos 2.x 中，当前 prefab 的所有节点的 _prefab 指向的 PrefabInfo.root 都等于当前 prefab 的根节点
    // 嵌套 prefab 实例的节点的 _prefab 指向的 PrefabInfo.root 等于嵌套 prefab 实例的根节点（当前节点）
    const prefabInfoId = node['_prefab'];
    if (prefabInfoId && typeof prefabInfoId === 'object') {
      const pid = (prefabInfoId as Record<string, unknown>)['__id__'];
      if (typeof pid === 'number') {
        const prefabInfo = data[pid];
        if (prefabInfo && typeof prefabInfo === 'object') {
          const pi = prefabInfo as Record<string, unknown>;
          const rootRef = pi['root'] as Record<string, unknown> | undefined;
          const rootId = rootRef?.['__id__'] as number | undefined;
          // 嵌套 prefab 的判断：
          // - PrefabInfo.root 指向当前节点（说明当前节点是某个 prefab 实例的根）
          // - 且当前节点不是当前 prefab 的根（说明是嵌套进来的 prefab）
          if (rootId === nodeIndex && nodeIndex !== prefabRootIndex) {
            return; // 跳过嵌套 prefab 实例
          }
        }
      }
    }

    const nodeName = (node['_name'] as string) || 'unnamed';
    const nodeId = (node['_id'] as string) || `node_${nodeIndex}`;
    const isHidden = node['_active'] === false;

    const size = this.extractSize(node);
    const color = this.extractColor(node);

    // 遍历节点的组件
    const componentIds = node['_components'];
    if (Array.isArray(componentIds)) {
      for (const compRef of componentIds) {
        if (!compRef || typeof compRef !== 'object') continue;
        const compId = (compRef as Record<string, unknown>)['__id__'];
        if (typeof compId !== 'number') continue;

        const comp = data[compId];
        if (!comp || typeof comp !== 'object') continue;

        this.extractComponentSpriteFrames(
          comp as Record<string, unknown>,
          nodeId,
          nodeName,
          size,
          color,
          isHidden,
          results
        );
      }
    }

    // 递归处理子节点（MVP 只处理直接子节点，嵌套 prefab 通过 cc.PrefabInfo 跳过）
    const children = node['_children'];
    if (Array.isArray(children)) {
      for (const childRef of children) {
        if (!childRef || typeof childRef !== 'object') continue;
        const childId = (childRef as Record<string, unknown>)['__id__'];
        if (typeof childId !== 'number') continue;

        const child = data[childId];
        if (!child || typeof child !== 'object') continue;

        const childObj = child as Record<string, unknown>;
        this.processNode(childObj, childId, data, results, processed, prefabRootIndex);
      }
    }
  }

  /**
   * 从组件对象中提取 spriteFrame 引用
   */
  private extractComponentSpriteFrames(
    compObj: Record<string, unknown>,
    nodeId: string,
    nodeName: string,
    size: { width: number; height: number } | undefined,
    color: { r: number; g: number; b: number; a: number } | undefined,
    isHidden: boolean,
    results: SpriteFrameRef[]
  ): void {
    const type = compObj['__type__'] as string;
    if (!type) return;

    const properties = SPRITE_FRAME_COMPONENTS[type];
    if (!properties) return;

    const isSliced = type === 'cc.Sprite' && compObj['_type'] === 1;

    for (const prop of properties) {
      const value = compObj[prop];
      let uuid: string | undefined;
      if (typeof value === 'string' && value.length > 0) {
        // Direct UUID string (Cocos 2.x sometimes stores UUID as plain string)
        uuid = value;
      } else if (value && typeof value === 'object' && '__uuid__' in value) {
        // Object form: { __uuid__: "..." }
        uuid = (value as Record<string, string>)['__uuid__'];
      }
      if (uuid) {
        results.push({
          nodeId,
          nodeName,
          componentType: type,
          spriteFrameUuid: uuid,
          propertyPath: prop,
          size,
          color,
          isSliced,
          isHidden,
        });
      }
    }
  }

  private extractSize(node: Record<string, unknown>): { width: number; height: number } | undefined {
    const contentSize = node['_contentSize'];
    if (contentSize && typeof contentSize === 'object') {
      const cs = contentSize as Record<string, unknown>;
      const width = cs['width'];
      const height = cs['height'];
      if (typeof width === 'number' && typeof height === 'number') {
        return { width, height };
      }
    }
    return undefined;
  }

  private extractColor(node: Record<string, unknown>): { r: number; g: number; b: number; a: number } | undefined {
    const color = node['_color'];
    if (color && typeof color === 'object') {
      const c = color as Record<string, unknown>;
      const r = c['r'];
      const g = c['g'];
      const b = c['b'];
      const a = c['a'];
      if (
        typeof r === 'number' &&
        typeof g === 'number' &&
        typeof b === 'number'
      ) {
        return {
          r,
          g,
          b,
          a: typeof a === 'number' ? a : 255,
        };
      }
    }
    return undefined;
  }

  /**
   * 提取所有组件中的颜色引用
   * 包括：cc.Node._color、cc.Button._N$normalColor 等
   */
  private extractComponentColors(data: unknown[]): ColorRef[] {
    const results: ColorRef[] = [];

    for (let i = 0; i < data.length; i++) {
      const item = data[i];
      if (!item || typeof item !== 'object') continue;

      const obj = item as Record<string, unknown>;
      const type = obj['__type__'] as string;
      if (!type) continue;

      // 获取关联的节点信息
      const nodeRef = obj['node'] as Record<string, unknown> | undefined;
      let nodeId = 'unknown';
      let nodeName = 'unnamed';
      if (nodeRef && typeof nodeRef === 'object') {
        const nodeIdx = nodeRef['__id__'] as number | undefined;
        if (typeof nodeIdx === 'number') {
          const node = data[nodeIdx] as Record<string, unknown> | undefined;
          if (node && typeof node === 'object') {
            nodeId = (node['_id'] as string) || `node_${nodeIdx}`;
            nodeName = (node['_name'] as string) || 'unnamed';
          }
        }
      }

      // cc.Node 的 _color
      if (type === 'cc.Node' || type === 'cc.Scene') {
        const color = this.extractColor(obj);
        if (color) {
          results.push({ nodeId, nodeName, componentType: type, propertyPath: '_color', color });
        }
      }

      // cc.Button 的颜色状态
      if (type === 'cc.Button') {
        const colorProps = ['_N$normalColor', '_N$pressedColor', '_N$hoverColor', '_N$disabledColor'];
        for (const prop of colorProps) {
          const colorVal = obj[prop];
          if (colorVal && typeof colorVal === 'object') {
            const c = colorVal as Record<string, unknown>;
            const r = c['r'], g = c['g'], b = c['b'], a = c['a'];
            if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number') {
              results.push({
                nodeId,
                nodeName,
                componentType: type,
                propertyPath: prop,
                color: { r, g, b, a: typeof a === 'number' ? a : 255 },
              });
            }
          }
        }
      }

      // cc.Label 的颜色
      if (type === 'cc.Label') {
        const colorVal = obj['_color'];
        if (colorVal && typeof colorVal === 'object') {
          const c = colorVal as Record<string, unknown>;
          const r = c['r'], g = c['g'], b = c['b'], a = c['a'];
          if (typeof r === 'number' && typeof g === 'number' && typeof b === 'number') {
            results.push({
              nodeId,
              nodeName,
              componentType: type,
              propertyPath: '_color',
              color: { r, g, b, a: typeof a === 'number' ? a : 255 },
            });
          }
        }
      }
    }

    return results;
  }
}
