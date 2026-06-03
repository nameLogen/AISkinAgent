import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import sharp from 'sharp';
import { PartialError } from '../errors/types.js';
import type { SpriteFrameRef } from '../parser/prefab.js';
import type { NodeLayout } from '../parser/layout.js';
import { AssetResolver } from '../resolver/asset.js';

export interface RenderOptions {
  /** spriteFrame 引用列表 */
  refs: SpriteFrameRef[];
  /** 资源解析器 */
  assetResolver: AssetResolver;
  /** 输出图片路径 */
  outputPath: string;
  /** 可选：节点布局数据，用于精确坐标渲染 */
  layouts?: NodeLayout[];
  /** 画布宽度 */
  canvasWidth?: number;
  /** 画布高度 */
  canvasHeight?: number;
}

/**
 * 组件地图渲染器
 * 将 prefab 中的组件按位置关系拼接为一张参考图
 * 支持两种模式：精确拼接（JSON 位置）和 bounding box 平铺
 */
export class ComponentMapRenderer {
  /**
   * 渲染组件地图
   * 策略：
   * 1. 如果组件数 >50 或存在复杂变换，使用 bounding box 模式
   * 2. 否则尝试按 JSON 位置拼接
   */
  async render(options: RenderOptions): Promise<void> {
    const { refs, assetResolver, outputPath, layouts } = options;

    // 判断是否需要 fallback
    const useBoundingBox = refs.length > 50 || this.hasComplexTransforms(refs, layouts);

    if (useBoundingBox) {
      await this.renderBoundingBox(refs, assetResolver, outputPath);
    } else {
      try {
        if (layouts && layouts.length > 0) {
          await this.renderPreciseWithLayouts(refs, assetResolver, layouts, outputPath);
        } else {
          await this.renderPrecise(refs, assetResolver, outputPath);
        }
      } catch {
        await this.renderBoundingBox(refs, assetResolver, outputPath);
      }
    }
  }

  /** 检查是否存在复杂变换（旋转、缩放等） */
  private hasComplexTransforms(refs: SpriteFrameRef[], layouts?: NodeLayout[]): boolean {
    if (!layouts) return refs.length > 30;
    for (const layout of layouts) {
      if (Math.abs(layout.rotation) > 1) return true;
      if (Math.abs(layout.scale.x - 1) > 0.1 || Math.abs(layout.scale.y - 1) > 0.1) return true;
    }
    return refs.length > 30;
  }

  /**
   * 精确拼接模式（基于 Cocos 2.x 坐标系）
   * 按 JSON 中的位置信息将组件拼接到画布上
   */
  private async renderPreciseWithLayouts(
    refs: SpriteFrameRef[],
    assetResolver: AssetResolver,
    layouts: NodeLayout[],
    outputPath: string
  ): Promise<void> {
    const layoutMap = new Map(layouts.map((n) => [n.nodeId, n]));
    const worldPosCache = new Map<string, { x: number; y: number }>();

    function getWorldPos(nodeId: string): { x: number; y: number } {
      if (worldPosCache.has(nodeId)) return worldPosCache.get(nodeId)!;
      const node = layoutMap.get(nodeId);
      if (!node) return { x: 0, y: 0 };
      let result: { x: number; y: number };
      if (!node.parentId) {
        result = { x: node.position.x, y: node.position.y };
      } else {
        const parent = getWorldPos(node.parentId);
        result = { x: parent.x + node.position.x, y: parent.y + node.position.y };
      }
      worldPosCache.set(nodeId, result);
      return result;
    }

    const items: {
      buffer: Buffer;
      width: number;
      height: number;
      ref: SpriteFrameRef;
      worldX: number;
      worldY: number;
    }[] = [];

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    for (const ref of refs) {
      const layout = layoutMap.get(ref.nodeId);
      if (!layout) continue;

      const imgPath = assetResolver.resolve(ref.spriteFrameUuid);
      if (!imgPath) continue;

      try {
        const buffer = await readFile(imgPath);
        const metadata = await sharp(buffer).metadata();
        const width = metadata.width ?? ref.size?.width ?? 100;
        const height = metadata.height ?? ref.size?.height ?? 100;

        const world = getWorldPos(ref.nodeId);

        // Bottom-left corner in world space (Cocos: origin at anchor point)
        const blX = world.x - width * layout.anchor.x;
        const blY = world.y - height * layout.anchor.y;
        const trX = blX + width;
        const trY = blY + height;

        minX = Math.min(minX, blX);
        minY = Math.min(minY, blY);
        maxX = Math.max(maxX, trX);
        maxY = Math.max(maxY, trY);

        items.push({ buffer, width, height, ref, worldX: world.x, worldY: world.y });
      } catch {
        continue;
      }
    }

    if (items.length === 0) {
      throw new PartialError('No images could be loaded for component map');
    }

    const contentWidth = maxX - minX;
    const contentHeight = maxY - minY;
    const padding = 20;
    const canvasWidth = Math.ceil(contentWidth + padding * 2);
    const canvasHeight = Math.ceil(contentHeight + padding * 2);

    // Defensive: cap canvas size to avoid memory issues
    const MAX_CANVAS = 4096;
    if (canvasWidth > MAX_CANVAS || canvasHeight > MAX_CANVAS) {
      throw new PartialError(`Component map too large: ${canvasWidth}x${canvasHeight}`);
    }

    const canvas = sharp({
      create: {
        width: canvasWidth,
        height: canvasHeight,
        channels: 4,
        background: { r: 245, g: 245, b: 245, alpha: 255 },
      },
    });

    const composites: sharp.OverlayOptions[] = [];

    for (const item of items) {
      const layout = layoutMap.get(item.ref.nodeId)!;
      // Content-space bottom-left (relative to min bounding box)
      const contentBlX = item.worldX - item.width * layout.anchor.x - minX;
      const contentBlY = item.worldY - item.height * layout.anchor.y - minY;

      // Convert Cocos coords (origin bottom-left, Y up) to sharp coords (top from top-down)
      const left = Math.round(contentBlX + padding);
      const top = Math.round(canvasHeight - contentBlY - item.height - padding);

      composites.push({ input: item.buffer, left, top });
    }

    await canvas.composite(composites).png().toFile(outputPath);
  }

  /**
   * 精确拼接模式（简化 fallback）
   * 无布局数据时，所有组件水平排列
   */
  private async renderPrecise(
    refs: SpriteFrameRef[],
    assetResolver: AssetResolver,
    outputPath: string
  ): Promise<void> {
    const images: { buffer: Buffer; width: number; height: number; ref: SpriteFrameRef }[] = [];
    let totalWidth = 0;
    let maxHeight = 0;

    for (const ref of refs) {
      try {
        const imgPath = assetResolver.resolve(ref.spriteFrameUuid);
        if (!imgPath) continue;
        const buffer = await readFile(imgPath);
        const metadata = await sharp(buffer).metadata();
        const width = metadata.width ?? 100;
        const height = metadata.height ?? 100;
        images.push({ buffer, width, height, ref });
        totalWidth += width + 10;
        maxHeight = Math.max(maxHeight, height);
      } catch {
        continue;
      }
    }

    if (images.length === 0) {
      throw new PartialError('No images could be loaded for component map');
    }

    const canvas = sharp({
      create: {
        width: totalWidth,
        height: maxHeight + 40,
        channels: 4,
        background: { r: 0, g: 0, b: 0, alpha: 0 },
      },
    });

    const composites: sharp.OverlayOptions[] = [];
    let currentX = 10;

    for (const img of images) {
      composites.push({ input: img.buffer, left: currentX, top: 10 });
      currentX += img.width + 10;
    }

    await canvas.composite(composites).png().toFile(outputPath);
  }

  /**
   * Bounding box 平铺模式
   * 所有组件按固定网格排列，标注名称和尺寸
   */
  private async renderBoundingBox(
    refs: SpriteFrameRef[],
    assetResolver: AssetResolver,
    outputPath: string
  ): Promise<void> {
    const gridCols = 5;
    const cellWidth = 200;
    const cellHeight = 200;
    const rows = Math.ceil(refs.length / gridCols);
    const canvasWidth = gridCols * cellWidth + (gridCols + 1) * 10;
    const canvasHeight = rows * cellHeight + (rows + 1) * 10;

    const composites: sharp.OverlayOptions[] = [];

    for (let i = 0; i < refs.length; i++) {
      const ref = refs[i];
      const col = i % gridCols;
      const row = Math.floor(i / gridCols);
      const x = 10 + col * (cellWidth + 10);
      const y = 10 + row * (cellHeight + 10);

      try {
        const imgPath = assetResolver.resolve(ref.spriteFrameUuid);
        if (!imgPath) continue;
        const buffer = await readFile(imgPath);
        // 缩放到 cell 内
        const resized = await sharp(buffer)
          .resize(cellWidth - 20, cellHeight - 40, { fit: 'inside' })
          .toBuffer();

        composites.push({ input: resized, left: x + 10, top: y + 10 });
      } catch {
        // 图片加载失败，画占位框
        const placeholder = await sharp({
          create: {
            width: cellWidth - 20,
            height: cellHeight - 40,
            channels: 4,
            background: { r: 200, g: 200, b: 200, alpha: 255 },
          },
        }).png().toBuffer();
        composites.push({ input: placeholder, left: x + 10, top: y + 10 });
      }
    }

    const canvas = sharp({
      create: {
        width: canvasWidth,
        height: canvasHeight,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 255 },
      },
    });

    await canvas.composite(composites).png().toFile(outputPath);
  }


}
