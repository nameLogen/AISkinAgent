import { readFile, writeFile } from 'fs/promises';
import { join } from 'path';
import { FatalError, PartialError } from '../errors/types.js';
import type { PrefabParseResult, SpriteFrameRef } from '../parser/prefab.js';
import { applyLayoutPatches, type LayoutPatch } from '../transformer/layout.js';

export interface WriteOptions {
  /** 解析结果 */
  parseResult: PrefabParseResult;
  /** spriteFrame 替换映射：oldUuid → newUuid */
  spriteMapping: Map<string, string>;
  /** 颜色替换映射：key 可以是 nodeId 或 nodeId:propertyPath → {r,g,b,a} */
  colorMapping?: Map<string, { r: number; g: number; b: number; a: number }>;
  /** 布局变换补丁 */
  layoutPatches?: Map<string, LayoutPatch>;
  /** 输出文件路径 */
  outputPath: string;
}

/**
 * Prefab 写回器
 * Cocos Creator 2.x prefab 是数组格式，每个元素通过 __id__ 索引引用。
 * 我们直接遍历数组中的所有对象进行替换。
 */
export class PrefabWriter {
  /**
   * 将修改后的 prefab 写入指定路径
   */
  async write(options: WriteOptions): Promise<void> {
    const { parseResult, spriteMapping, colorMapping, layoutPatches, outputPath } = options;

    // 深拷贝原始数据，避免修改原始对象
    const data = structuredClone(parseResult.rawData) as Array<Record<string, unknown>>;

    // 先应用布局补丁（需要访问原始 rawData 来解析父子关系，所以这里直接遍历 data）
    if (layoutPatches && layoutPatches.size > 0) {
      applyLayoutPatches(data, layoutPatches);
    }

    // 遍历数组中的每个对象
    for (const obj of data) {
      if (!obj || typeof obj !== 'object') continue;

      // 如果是组件，替换 spriteFrame 和颜色
      const type = obj['__type__'] as string;
      if (type && this.isComponent(type)) {
        this.replaceSpriteFrameInComponent(obj, spriteMapping);
        this.replaceColorsInComponent(obj, colorMapping ?? new Map(), data);
      }

      // 如果是节点，替换颜色
      if (type === 'cc.Node' || type === 'cc.Scene') {
        const nodeId = obj['_id'] as string;
        if (nodeId && colorMapping?.has(nodeId)) {
          const newColor = colorMapping.get(nodeId)!;
          obj['_color'] = { __type__: 'cc.Color', ...newColor };
        }
      }
    }

    try {
      await writeFile(outputPath, JSON.stringify(data, null, 2), 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to write prefab: ${outputPath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * 验证 prefab 完整性
   * 检查所有 spriteFrame 引用是否指向有效的 .meta UUID
   */
  async validate(
    parseResult: PrefabParseResult,
    projectPath: string
  ): Promise<{ valid: boolean; brokenRefs: SpriteFrameRef[] }> {
    const brokenRefs: SpriteFrameRef[] = [];

    for (const ref of parseResult.spriteFrames) {
      const newUuid = ref.spriteFrameUuid; // 假设已经被替换
      // TODO: 验证 .meta 文件是否存在且 UUID 匹配
      // 这需要知道 .meta 文件的路径，目前仅做结构检查
      if (!newUuid || newUuid.length !== 36) {
        brokenRefs.push(ref);
      }
    }

    return { valid: brokenRefs.length === 0, brokenRefs };
  }

  /** 判断是否为可能持有 spriteFrame 的组件 */
  private isComponent(type: string): boolean {
    const componentTypes = [
      'cc.Sprite',
      'cc.Button',
      'cc.Slider',
      'cc.ScrollView',
      'cc.ProgressBar',
      'cc.Toggle',
      'cc.EditBox',
      'cc.Mask',
    ];
    return componentTypes.includes(type);
  }

  /**
   * 在组件对象中替换 spriteFrame UUID
   * 处理所有已知属性路径
   */
  private replaceSpriteFrameInComponent(
    compObj: Record<string, unknown>,
    spriteMapping: Map<string, string>
  ): void {
    // 所有可能持有 spriteFrame 的属性
    const spriteProps = [
      '_spriteFrame',
      '_N$normalSprite',
      '_N$pressedSprite',
      '_N$hoverSprite',
      '_N$disabledSprite',
      '_N$barSprite',
      '_N$progressBar',
      '_N$checkMark',
      '_N$backgroundImage',
    ];

    for (const prop of spriteProps) {
      const value = compObj[prop];
      if (value && typeof value === 'object' && '__uuid__' in value) {
        const uuidObj = value as Record<string, string>;
        const oldUuid = uuidObj['__uuid__'];
        if (oldUuid && spriteMapping.has(oldUuid)) {
          uuidObj['__uuid__'] = spriteMapping.get(oldUuid)!;
        }
      }
    }
  }

  /**
   * 在组件对象中替换颜色
   * 支持 nodeId 和 nodeId:propertyPath 两种 key 格式
   */
  private replaceColorsInComponent(
    compObj: Record<string, unknown>,
    colorMapping: Map<string, { r: number; g: number; b: number; a: number }>,
    data: Array<Record<string, unknown>>
  ): void {
    // 获取关联的节点 ID
    const nodeRef = compObj['node'] as Record<string, unknown> | undefined;
    if (!nodeRef || typeof nodeRef !== 'object') return;

    const nodeIdx = nodeRef['__id__'] as number | undefined;
    if (typeof nodeIdx !== 'number') return;

    const node = data[nodeIdx];
    if (!node || typeof node !== 'object') return;

    const nodeId = (node['_id'] as string) || `node_${nodeIdx}`;

    // 所有可能持有颜色的属性
    const colorProps = ['_color', '_N$normalColor', '_N$pressedColor', '_N$hoverColor', '_N$disabledColor'];

    for (const prop of colorProps) {
      const value = compObj[prop];
      if (!value || typeof value !== 'object') continue;

      // 尝试精确匹配：nodeId:propertyPath
      const exactKey = `${nodeId}:${prop}`;
      if (colorMapping.has(exactKey)) {
        const newColor = colorMapping.get(exactKey)!;
        compObj[prop] = { __type__: 'cc.Color', ...newColor };
        continue;
      }

      // 回退到 nodeId 匹配（用于节点级别的统一颜色替换）
      if (colorMapping.has(nodeId)) {
        const newColor = colorMapping.get(nodeId)!;
        compObj[prop] = { __type__: 'cc.Color', ...newColor };
      }
    }
  }
}
