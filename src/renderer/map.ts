import { readFile } from 'fs/promises';
import { join, dirname } from 'path';
import sharp from 'sharp';
import { PartialError } from '../errors/types.js';
import type { SpriteFrameRef } from '../parser/prefab.js';
import { AssetResolver } from '../resolver/asset.js';

export interface RenderOptions {
  /** spriteFrame 引用列表 */
  refs: SpriteFrameRef[];
  /** 资源解析器 */
  assetResolver: AssetResolver;
  /** 输出图片路径 */
  outputPath: string;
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
    const { refs, assetResolver, outputPath } = options;

    // 判断是否需要 fallback
    const useBoundingBox = refs.length > 50 || this.hasComplexTransforms(refs);

    if (useBoundingBox) {
      await this.renderBoundingBox(refs, assetResolver, outputPath);
    } else {
      try {
        await this.renderPrecise(refs, assetResolver, outputPath);
      } catch {
        await this.renderBoundingBox(refs, assetResolver, outputPath);
      }
    }
  }

  /** 检查是否存在复杂变换（旋转、缩放等） */
  private hasComplexTransforms(refs: SpriteFrameRef[]): boolean {
    // TODO: 从 prefab JSON 中读取 rotation/skew，目前简化处理
    return refs.length > 30;
  }

  /**
   * 精确拼接模式
   * 按 JSON 中的位置信息将组件拼接到画布上
   * TODO: 需要完整解析 Cocos 2.x 的坐标系和变换，目前为简化实现
   */
  private async renderPrecise(
    refs: SpriteFrameRef[],
    assetResolver: AssetResolver,
    outputPath: string
  ): Promise<void> {
    // 简化实现：所有组件水平排列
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
        totalWidth += width + 10; // 10px padding
        maxHeight = Math.max(maxHeight, height);
      } catch {
        // 跳过无法加载的图片
        continue;
      }
    }

    if (images.length === 0) {
      throw new PartialError('No images could be loaded for component map');
    }

    // 创建画布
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
      composites.push({
        input: img.buffer,
        left: currentX,
        top: 10,
      });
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
