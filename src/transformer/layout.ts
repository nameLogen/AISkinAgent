/**
 * 布局变换引擎
 * 将 AI 返回的布局调整建议应用到 prefab 数据中
 */

import type { NodeLayout } from '../parser/layout.js';
import type { LayoutAdjustment, LayoutAdvice } from '../advisor/layout.js';

/** 单个节点的变换补丁 */
export interface LayoutPatch {
  nodeId: string;
  nodeName: string;
  /** 新的尺寸 */
  size?: { width: number; height: number };
  /** 新的位置（绝对值覆盖） */
  position?: { x: number; y: number };
  /** 位置偏移（相对当前值） */
  positionOffset?: { x: number; y: number };
  /** 新的缩放 */
  scale?: { x: number; y: number };
  /** 调整原因 */
  reason?: string;
}

/**
 * 布局变换器
 * 解析 AI 建议并生成可直接应用到 prefab 的 patch 映射
 */
export class LayoutTransformer {
  /**
   * 将 AI 建议转换为节点级别的 patch 映射
   * @param nodes 原始布局节点列表
   * @param advice AI 返回的建议
   * @returns nodeId → LayoutPatch 的映射
   */
  transform(nodes: NodeLayout[], advice: LayoutAdvice): Map<string, LayoutPatch> {
    const byName = new Map<string, NodeLayout[]>();
    for (const node of nodes) {
      if (!byName.has(node.nodeName)) byName.set(node.nodeName, []);
      byName.get(node.nodeName)!.push(node);
    }

    const patches = new Map<string, LayoutPatch>();

    for (const adj of advice.adjustments) {
      const targets = byName.get(adj.nodeName);
      if (!targets || targets.length === 0) {
        console.warn(`   ⚠️ Layout adjustment target not found: ${adj.nodeName}`);
        continue;
      }

      // 如果同名节点有多个，全部应用（通常 UI 节点名是唯一的）
      for (const target of targets) {
        const patch = this.applyAdjustment(target, adj);
        if (patch) {
          const existing = patches.get(target.nodeId);
          if (existing) {
            // 合并 patch（后面的覆盖前面的同属性）
            patches.set(target.nodeId, { ...existing, ...patch });
          } else {
            patches.set(target.nodeId, patch);
          }
        }
      }
    }

    return patches;
  }

  private applyAdjustment(node: NodeLayout, adj: LayoutAdjustment): LayoutPatch | null {
    const patch: LayoutPatch = { nodeId: node.nodeId, nodeName: node.nodeName, reason: adj.reason };

    switch (adj.action) {
      case 'resize': {
        if (adj.width !== undefined || adj.height !== undefined) {
          patch.size = {
            width: adj.width ?? node.size.width,
            height: adj.height ?? node.size.height,
          };
        }
        break;
      }

      case 'offset': {
        if (adj.x !== undefined || adj.y !== undefined) {
          patch.positionOffset = {
            x: adj.x ?? 0,
            y: adj.y ?? 0,
          };
        }
        break;
      }

      case 'reposition': {
        // reposition 需要父节点信息来计算绝对位置
        // 由于 NodeLayout 只有本地坐标，reposition 实际上是修改本地坐标
        // 目标是对齐到父容器的某一边
        const newPos = this.computeReposition(node, adj.target);
        if (newPos) {
          patch.position = newPos;
        }
        break;
      }

      case 'scale': {
        if (adj.scaleX !== undefined || adj.scaleY !== undefined) {
          patch.scale = {
            x: adj.scaleX ?? node.scale.x,
            y: adj.scaleY ?? node.scale.y,
          };
        }
        break;
      }
    }

    // 如果 patch 只有基础信息，没有实际变换，返回 null
    if (!patch.size && !patch.position && !patch.positionOffset && !patch.scale) {
      return null;
    }

    return patch;
  }

  /**
   * 计算 reposition 后的本地坐标
   * 注意：这需要父节点的尺寸信息，但 NodeLayout 中没有父节点尺寸
   * 这里做一个简化假设：reposition 只在有明确 offset 含义时使用
   * 更精确的 reposition 需要额外的 parentSize 参数
   */
  private computeReposition(
    node: NodeLayout,
    target?: LayoutAdjustment['target']
  ): { x: number; y: number } | null {
    switch (target) {
      case 'left':
        return { x: 0, y: node.position.y };
      case 'right':
        // 不知道父容器宽度，无法精确计算，改为给一个合理的右侧偏移提示
        // 实际应用时应该在 writer 阶段结合父节点尺寸计算
        return { x: -node.size.width * node.anchor.x, y: node.position.y };
      case 'top':
        return { x: node.position.x, y: 0 };
      case 'bottom':
        return { x: node.position.x, y: -node.size.height * node.anchor.y };
      case 'center':
        return { x: 0, y: 0 };
      default:
        return null;
    }
  }
}

/**
 * 将 patch 应用到 prefab 的 rawData 数组中
 * 直接修改 data 中的 cc.Node 对象
 *
 * 注意：resize 时会根据锚点自动补偿 position，
 * 使得节点在父节点中的 bounding box 边界保持不变。
 * 补偿公式：new_pos = old_pos + (new_size - old_size) * anchor
 */
export function applyLayoutPatches(
  data: unknown[],
  patches: Map<string, LayoutPatch>
): void {
  for (const obj of data) {
    if (!obj || typeof obj !== 'object') continue;
    const item = obj as Record<string, unknown>;
    if (item['__type__'] !== 'cc.Node') continue;

    const nodeId = item['_id'] as string;
    if (!nodeId) continue;

    const patch = patches.get(nodeId);
    if (!patch) continue;

    // 读取当前 anchor（用于 resize 补偿）
    const anchorObj = item['_anchorPoint'] as Record<string, unknown> | undefined;
    const anchorX = (anchorObj?.['x'] as number) ?? 0.5;
    const anchorY = (anchorObj?.['y'] as number) ?? 0.5;

    // 应用 size（并自动补偿 position 以保持边界不变）
    if (patch.size) {
      const oldSize = item['_contentSize'] as Record<string, unknown> | undefined;
      const oldW = (oldSize?.['width'] as number) ?? patch.size.width;
      const oldH = (oldSize?.['height'] as number) ?? patch.size.height;

      item['_contentSize'] = {
        __type__: 'cc.Size',
        width: patch.size.width,
        height: patch.size.height,
      };

      // 锚点补偿：保持节点在父节点中的边界位置不变
      // delta = (new_size - old_size) * anchor
      const deltaX = (patch.size.width - oldW) * anchorX;
      const deltaY = (patch.size.height - oldH) * anchorY;

      if (deltaX !== 0 || deltaY !== 0) {
        const currentPos = item['_position'] as Record<string, unknown> | undefined;
        const currentX = (currentPos?.['x'] as number) ?? 0;
        const currentY = (currentPos?.['y'] as number) ?? 0;
        item['_position'] = {
          __type__: 'cc.Vec2',
          x: currentX + deltaX,
          y: currentY + deltaY,
        };
      }
    }

    // 应用 position（绝对覆盖）
    if (patch.position) {
      item['_position'] = {
        __type__: 'cc.Vec2',
        x: patch.position.x,
        y: patch.position.y,
      };
    }

    // 应用 position offset（相对偏移）
    if (patch.positionOffset) {
      const currentPos = item['_position'] as Record<string, unknown> | undefined;
      const currentX = (currentPos?.['x'] as number) ?? 0;
      const currentY = (currentPos?.['y'] as number) ?? 0;
      item['_position'] = {
        __type__: 'cc.Vec2',
        x: currentX + patch.positionOffset.x,
        y: currentY + patch.positionOffset.y,
      };
    }

    // 应用 scale
    if (patch.scale) {
      item['_scale'] = {
        __type__: 'cc.Vec2',
        x: patch.scale.x,
        y: patch.scale.y,
      };
    }
  }
}
