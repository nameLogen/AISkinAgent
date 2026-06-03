import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { ComponentMapRenderer } from '../src/renderer/map.js';
import { AssetResolver } from '../src/resolver/asset.js';
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SpriteFrameRef } from '../src/parser/prefab.js';
import type { NodeLayout } from '../src/parser/layout.js';

async function createDummyPng(path: string, width: number, height: number, color?: { r: number; g: number; b: number }): Promise<void> {
  const sharp = (await import('sharp')).default;
  await sharp({
    create: { width, height, channels: 4, background: { r: color?.r ?? 255, g: color?.g ?? 0, b: color?.b ?? 0, alpha: 1 } },
  })
    .png()
    .toFile(path);
}

describe('ComponentMapRenderer', () => {
  let tmpDir: string;
  let resolver: AssetResolver;
  const refs: SpriteFrameRef[] = [
    { nodeId: '1', nodeName: 'btn_ok', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-1', propertyPath: '_spriteFrame', size: { width: 64, height: 32 } },
    { nodeId: '2', nodeName: 'btn_cancel', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-2', propertyPath: '_spriteFrame', size: { width: 64, height: 32 } },
    { nodeId: '3', nodeName: 'icon_gold', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-3', propertyPath: '_spriteFrame', size: { width: 32, height: 32 } },
  ];

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'renderer-test-'));
    const assetsDir = join(tmpDir, 'assets', 'image');
    await mkdir(assetsDir, { recursive: true });

    // Create dummy PNGs
    await createDummyPng(join(assetsDir, 'btn_ok.png'), 64, 32);
    await createDummyPng(join(assetsDir, 'btn_cancel.png'), 64, 32);
    await createDummyPng(join(assetsDir, 'icon_gold.png'), 32, 32);

    // Create meta file
    const meta = {
      ver: '1.0.0',
      uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      subMetas: {
        btn_ok: { ver: '1.0.0', uuid: 'uuid-1', rawTextureUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
        btn_cancel: { ver: '1.0.0', uuid: 'uuid-2', rawTextureUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
        icon_gold: { ver: '1.0.0', uuid: 'uuid-3', rawTextureUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' },
      },
    };
    await writeFile(join(assetsDir, 'sprites.png.meta'), JSON.stringify(meta), 'utf-8');

    resolver = new AssetResolver(tmpDir);
    await resolver.load();
  }, 30000);

  afterAll(async () => {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('should render component map with precise mode (small ref count)', async () => {
    const renderer = new ComponentMapRenderer();
    const outputPath = join(tmpDir, 'component-map.png');

    await renderer.render({ refs, assetResolver: resolver, outputPath });

    const sharp = (await import('sharp')).default;
    const metadata = await sharp(outputPath).metadata();
    expect(metadata.width).toBeGreaterThan(0);
    expect(metadata.height).toBeGreaterThan(0);
    expect(metadata.format).toBe('png');
  }, 30000);

  it('should render component map with bounding box mode (large ref count)', async () => {
    const renderer = new ComponentMapRenderer();
    const outputPath = join(tmpDir, 'component-map-bb.png');

    // Create many refs to trigger bounding box mode (>30 refs)
    const manyRefs: SpriteFrameRef[] = Array.from({ length: 35 }, (_, i) => ({
      nodeId: String(i),
      nodeName: `item_${i}`,
      componentType: 'cc.Sprite',
      spriteFrameUuid: 'uuid-1',
      propertyPath: '_spriteFrame',
      size: { width: 64, height: 32 },
    }));

    await renderer.render({ refs: manyRefs, assetResolver: resolver, outputPath });

    const sharp = (await import('sharp')).default;
    const metadata = await sharp(outputPath).metadata();
    expect(metadata.width).toBeGreaterThan(0);
    expect(metadata.height).toBeGreaterThan(0);
    expect(metadata.format).toBe('png');
  }, 30000);

  it('should handle unresolved spriteFrame gracefully', async () => {
    const renderer = new ComponentMapRenderer();
    const outputPath = join(tmpDir, 'component-map-partial.png');

    const mixedRefs: SpriteFrameRef[] = [
      { nodeId: '1', nodeName: 'known', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-1', propertyPath: '_spriteFrame' },
      { nodeId: '2', nodeName: 'unknown', componentType: 'cc.Sprite', spriteFrameUuid: 'dead-beef', propertyPath: '_spriteFrame' },
    ];

    await renderer.render({ refs: mixedRefs, assetResolver: resolver, outputPath });

    const sharp = (await import('sharp')).default;
    const metadata = await sharp(outputPath).metadata();
    expect(metadata.width).toBeGreaterThan(0);
    expect(metadata.height).toBeGreaterThan(0);
  }, 30000);

  it('should render with precise Cocos coordinates when layouts provided', async () => {
    const renderer = new ComponentMapRenderer();
    const outputPath = join(tmpDir, 'component-map-precise.png');
    const assetsDir = join(tmpDir, 'assets', 'image');
    await mkdir(assetsDir, { recursive: true });

    // Create two distinct colored images in assets/ dir
    await createDummyPng(join(assetsDir, 'red.png'), 40, 40, { r: 255, g: 0, b: 0 });
    await createDummyPng(join(assetsDir, 'blue.png'), 40, 40, { r: 0, g: 0, b: 255 });

    const redMeta = { ver: '1.0.0', uuid: 'uuid-red', subMetas: { red: { ver: '1.0.0', uuid: 'uuid-red' } } };
    const blueMeta = { ver: '1.0.0', uuid: 'uuid-blue', subMetas: { blue: { ver: '1.0.0', uuid: 'uuid-blue' } } };
    await writeFile(join(assetsDir, 'red.png.meta'), JSON.stringify(redMeta), 'utf-8');
    await writeFile(join(assetsDir, 'blue.png.meta'), JSON.stringify(blueMeta), 'utf-8');

    // Clear asset resolver cache so new meta files are picked up
    try {
      await rm(join(tmpDir, '.asset-resolver-cache.json'), { force: true });
    } catch { /* ignore */ }

    const localResolver = new AssetResolver(tmpDir);
    await localResolver.load();

    // Verify resolver can find both images
    expect(localResolver.resolve('uuid-red')).toContain('red.png');
    expect(localResolver.resolve('uuid-blue')).toContain('blue.png');

    const preciseRefs: SpriteFrameRef[] = [
      { nodeId: 'node-1', nodeName: 'red_btn', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-red', propertyPath: '_spriteFrame', size: { width: 40, height: 40 } },
      { nodeId: 'node-2', nodeName: 'blue_btn', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-blue', propertyPath: '_spriteFrame', size: { width: 40, height: 40 } },
    ];

    // Layout: red centered at (20,20), blue centered at (80,20) — 40px gap between them
    const layouts: NodeLayout[] = [
      { nodeId: 'node-1', nodeName: 'red_btn', position: { x: 20, y: 20 }, size: { width: 40, height: 40 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: ['cc.Sprite'], childrenIds: [], siblingIndex: 0 },
      { nodeId: 'node-2', nodeName: 'blue_btn', position: { x: 80, y: 20 }, size: { width: 40, height: 40 }, anchor: { x: 0.5, y: 0.5 }, scale: { x: 1, y: 1 }, rotation: 0, active: true, componentTypes: ['cc.Sprite'], childrenIds: [], siblingIndex: 1 },
    ];

    await renderer.render({ refs: preciseRefs, assetResolver: localResolver, outputPath, layouts });

    // Verify output image dimensions
    const sharp = (await import('sharp')).default;
    const metadata = await sharp(outputPath).metadata();
    expect(metadata.width).toBeGreaterThan(0);
    expect(metadata.height).toBeGreaterThan(0);
    expect(metadata.format).toBe('png');

    // Verify pixel colors at expected positions
    // With anchor (0.5,0.5), position (20,20) → image covers (0,0)-(40,40)
    // position (80,20) → image covers (60,0)-(100,40)
    // Content bounds: minX=0, minY=0, maxX=100, maxY=40
    // Canvas: width=140, height=80 (with 20px padding)
    // Red left in canvas = 0 + 20 = 20, top = 80 - 40 - 20 = 20
    // Blue left in canvas = 60 + 20 = 80, top = 80 - 40 - 20 = 20
    const raw = await sharp(outputPath).raw().toBuffer({ resolveWithObject: true });
    const { data, info } = raw;
    const w = info.width;

    const getPixel = (x: number, y: number) => {
      const idx = (y * w + x) * 4;
      return { r: data[idx], g: data[idx + 1], b: data[idx + 2] };
    };

    // Sample center of red image (expected around x=40, y=40 in canvas)
    const redPixel = getPixel(40, 40);
    expect(redPixel.r).toBeGreaterThan(200);
    expect(redPixel.g).toBeLessThan(50);
    expect(redPixel.b).toBeLessThan(50);

    // Sample center of blue image (expected around x=100, y=40 in canvas)
    const bluePixel = getPixel(100, 40);
    expect(bluePixel.r).toBeLessThan(50);
    expect(bluePixel.g).toBeLessThan(50);
    expect(bluePixel.b).toBeGreaterThan(200);
  }, 30000);
});
