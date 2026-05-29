import { describe, it, expect, beforeAll } from 'vitest';
import { readFile, writeFile, mkdir, rm } from 'fs/promises';
import { join } from 'path';
import { AssetResolver } from '../src/resolver/asset.js';
import { MetaGenerator } from '../src/meta/generator.js';
import { existsSync } from 'fs';
import { tmpdir } from 'os';

const TEST_PROJECT = join(tmpdir(), 'cocos-ai-skin-test-nineslice');

describe('Nine-slice / capInsets preservation', () => {
  beforeAll(async () => {
    // Clean and setup test project structure
    if (existsSync(TEST_PROJECT)) {
      await rm(TEST_PROJECT, { recursive: true });
    }
    await mkdir(TEST_PROJECT, { recursive: true });
    await mkdir(join(TEST_PROJECT, 'assets', 'resources', 'image'), { recursive: true });

    // Create a .meta with 9-slice borders
    const metaWithBorders = {
      ver: '2.3.7',
      uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      importer: 'texture',
      type: 'sprite',
      wrapMode: 'clamp',
      filterMode: 'bilinear',
      premultiplyAlpha: false,
      genMipmaps: false,
      packable: true,
      width: 100,
      height: 100,
      platformSettings: {},
      subMetas: {
        btn_normal: {
          ver: '1.0.6',
          uuid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
          importer: 'sprite-frame',
          rawTextureUuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          trimType: 'auto',
          trimThreshold: 1,
          rotated: false,
          offsetX: 0,
          offsetY: 0,
          trimX: 0,
          trimY: 0,
          width: 100,
          height: 100,
          rawWidth: 100,
          rawHeight: 100,
          borderTop: 12,
          borderBottom: 14,
          borderLeft: 16,
          borderRight: 18,
          subMetas: {},
        },
      },
    };

    await writeFile(
      join(TEST_PROJECT, 'assets', 'resources', 'image', 'btn.png.meta'),
      JSON.stringify(metaWithBorders, null, 2),
      'utf-8'
    );

    // Create a .meta without borders
    const metaWithoutBorders = {
      ver: '2.3.7',
      uuid: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
      importer: 'texture',
      type: 'sprite',
      subMetas: {
        icon: {
          ver: '1.0.6',
          uuid: 'dddddddd-dddd-dddd-dddd-dddddddddddd',
          rawTextureUuid: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
          borderTop: 0,
          borderBottom: 0,
          borderLeft: 0,
          borderRight: 0,
          subMetas: {},
        },
      },
    };

    await writeFile(
      join(TEST_PROJECT, 'assets', 'resources', 'image', 'icon.png.meta'),
      JSON.stringify(metaWithoutBorders, null, 2),
      'utf-8'
    );
  });

  describe('AssetResolver.getSpriteFrameMetaInfo', () => {
    it('should read 9-slice borders from .meta subMetas', async () => {
      const resolver = new AssetResolver(TEST_PROJECT);
      await resolver.load();

      const info = await resolver.getSpriteFrameMetaInfo('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
      expect(info).toBeDefined();
      expect(info!.borderTop).toBe(12);
      expect(info!.borderBottom).toBe(14);
      expect(info!.borderLeft).toBe(16);
      expect(info!.borderRight).toBe(18);
      expect(info!.subMetaName).toBe('btn_normal');
      expect(info!.rawTextureUuid).toBe('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');
    });

    it('should return zero borders for non-9-slice sprite', async () => {
      const resolver = new AssetResolver(TEST_PROJECT);
      await resolver.load();

      const info = await resolver.getSpriteFrameMetaInfo('dddddddd-dddd-dddd-dddd-dddddddddddd');
      expect(info).toBeDefined();
      expect(info!.borderTop).toBe(0);
      expect(info!.borderBottom).toBe(0);
      expect(info!.borderLeft).toBe(0);
      expect(info!.borderRight).toBe(0);
    });

    it('should return undefined for unknown UUID', async () => {
      const resolver = new AssetResolver(TEST_PROJECT);
      await resolver.load();

      const info = await resolver.getSpriteFrameMetaInfo('00000000-0000-0000-0000-000000000000');
      expect(info).toBeUndefined();
    });
  });

  describe('MetaGenerator.cloneFromSource', () => {
    it('should clone .meta preserving borders and replacing UUID', async () => {
      const metaGen = new MetaGenerator();
      const sourcePath = join(TEST_PROJECT, 'assets', 'resources', 'image', 'btn.png.meta');
      const outputPath = join(TEST_PROJECT, 'output', 'btn_new.png.meta');
      await mkdir(join(TEST_PROJECT, 'output'), { recursive: true });

      const newUuid = 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee';
      await metaGen.cloneFromSource({
        sourceMetaPath: sourcePath,
        outputPath,
        newAssetUuid: newUuid,
      });

      const content = await readFile(outputPath, 'utf-8');
      const meta = JSON.parse(content);

      expect(meta.uuid).toBe(newUuid);
      expect(meta.subMetas.btn_normal.rawTextureUuid).toBe(newUuid);
      expect(meta.subMetas.btn_normal.borderTop).toBe(12);
      expect(meta.subMetas.btn_normal.borderBottom).toBe(14);
      expect(meta.subMetas.btn_normal.borderLeft).toBe(16);
      expect(meta.subMetas.btn_normal.borderRight).toBe(18);
      // Preserve other fields
      expect(meta.wrapMode).toBe('clamp');
      expect(meta.filterMode).toBe('bilinear');
    });

    it('should allow overriding borders', async () => {
      const metaGen = new MetaGenerator();
      const sourcePath = join(TEST_PROJECT, 'assets', 'resources', 'image', 'btn.png.meta');
      const outputPath = join(TEST_PROJECT, 'output', 'btn_override.png.meta');

      const newUuid = 'ffffffff-ffff-ffff-ffff-ffffffffffff';
      await metaGen.cloneFromSource({
        sourceMetaPath: sourcePath,
        outputPath,
        newAssetUuid: newUuid,
        borders: { top: 20, bottom: 20, left: 20, right: 20 },
      });

      const content = await readFile(outputPath, 'utf-8');
      const meta = JSON.parse(content);

      expect(meta.subMetas.btn_normal.borderTop).toBe(20);
      expect(meta.subMetas.btn_normal.borderBottom).toBe(20);
      expect(meta.subMetas.btn_normal.borderLeft).toBe(20);
      expect(meta.subMetas.btn_normal.borderRight).toBe(20);
    });
  });

  describe('MetaGenerator.generatePlain with borders', () => {
    it('should generate plain .meta with border values', async () => {
      const metaGen = new MetaGenerator();
      const outputPath = join(TEST_PROJECT, 'output', 'plain_with_borders.png.meta');

      await metaGen.generatePlain({
        outputPath,
        borders: { top: 8, bottom: 8, left: 8, right: 8 },
      });

      const content = await readFile(outputPath, 'utf-8');
      const meta = JSON.parse(content);

      const subMeta = Object.values(meta.subMetas)[0] as Record<string, unknown>;
      expect(subMeta.borderTop).toBe(8);
      expect(subMeta.borderBottom).toBe(8);
      expect(subMeta.borderLeft).toBe(8);
      expect(subMeta.borderRight).toBe(8);
    });
  });
});
