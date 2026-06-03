import { describe, it, expect } from 'vitest';
import { PrefabParser } from '../src/parser/prefab.js';
import { AssetResolver } from '../src/resolver/asset.js';
import { ComponentMapRenderer } from '../src/renderer/map.js';
import { MetaGenerator } from '../src/meta/generator.js';
import { PrefabWriter } from '../src/writer/prefab.js';
import { DiffReporter } from '../src/report/diff.js';
import { WorkspaceManager } from '../src/workspace/manager.js';
import { mkdtemp, readFile, rm, copyFile, mkdir, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join, basename } from 'path';

const PROJECT_PATH = process.env.CCAS_TEST_PROJECT_PATH;
const shouldRun = !!PROJECT_PATH;

// Simple prefab fixture for the e2e test
const PREFAB_FIXTURE = [
  {
    __type__: 'cc.Prefab',
    _name: 'TestPanel',
    data: { __id__: 1 },
  },
  {
    __type__: 'cc.Node',
    _name: 'root',
    _children: [{ __id__: 2 }],
    _components: [],
    _trs: { __type__: 'TypedArray', ctor: 'Float64Array', array: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] },
  },
  {
    __type__: 'cc.Node',
    _name: 'btn_ok',
    _parent: { __id__: 1 },
    _components: [{ __id__: 3 }],
    _trs: { __type__: 'TypedArray', ctor: 'Float64Array', array: [0, 0, 0, 0, 0, 0, 1, 1, 1, 1] },
    _contentSize: { __type__: 'cc.Size', width: 128, height: 64 },
  },
  {
    __type__: 'cc.Sprite',
    node: { __id__: 2 },
    _spriteFrame: { __uuid__: '80d91ee7-9fd5-4e20-a4ea-f19c2341af28' },
    _type: 0,
  },
];

describe('End-to-end workflow', () => {
  it.runIf(shouldRun)('should parse, resolve, render, and write back a prefab with external project', async () => {
    const projectPath = PROJECT_PATH!;
    const prefabPath = join(projectPath, 'assets/resources/Prefab/ActivityPanel/ActivityPre.prefab');
    const tmpDir = await mkdtemp(join(tmpdir(), 'e2e-test-'));

    try {
      // 1. Parse
      const parser = new PrefabParser();
      const parseResult = await parser.parse(prefabPath);
      expect(parseResult.spriteFrames.length).toBeGreaterThan(0);

      // 2. Resolve assets
      const resolver = new AssetResolver(projectPath);
      await resolver.load();

      for (const ref of parseResult.spriteFrames) {
        const path = resolver.resolve(ref.spriteFrameUuid);
        expect(path).toBeDefined();
      }

      // 3. Render component map
      const renderer = new ComponentMapRenderer();
      const mapPath = join(tmpDir, 'component-map.png');
      await renderer.render({
        refs: parseResult.spriteFrames,
        assetResolver: resolver,
        outputPath: mapPath,
      });

      // 4. Generate meta for first component
      const metaGen = new MetaGenerator();
      const firstRef = parseResult.spriteFrames[0];
      const sourcePath = resolver.resolve(firstRef.spriteFrameUuid)!;
      const newImagePath = join(tmpDir, 'new-image.png');
      await copyFile(sourcePath, newImagePath);

      const templateMetaPath = sourcePath + '.meta';
      const newMetaPath = newImagePath + '.meta';

      if ((await readFile(templateMetaPath).then(() => true).catch(() => false))) {
        await metaGen.generate({ outputPath: newMetaPath, templatePath: templateMetaPath });
      } else {
        await metaGen.generatePlain({ outputPath: newMetaPath });
      }

      const metaContent = JSON.parse(await readFile(newMetaPath, 'utf-8'));
      expect(metaContent.uuid).toBeDefined();

      // 5. Write prefab with new UUID
      const writer = new PrefabWriter();
      const outputPrefabPath = join(tmpDir, 'output.prefab');
      const spriteMapping = new Map([[firstRef.spriteFrameUuid, metaContent.uuid]]);

      await writer.write({ parseResult, spriteMapping, outputPath: outputPrefabPath });

      const writtenPrefab = JSON.parse(await readFile(outputPrefabPath, 'utf-8'));
      // Find the component and verify UUID changed
      let found = false;
      for (const obj of writtenPrefab) {
        if (obj.__type__ === 'cc.Sprite' && obj._spriteFrame) {
          if (obj._spriteFrame.__uuid__ === metaContent.uuid) {
            found = true;
            break;
          }
        }
      }
      expect(found).toBe(true);

      // 6. Generate diff report
      const reporter = new DiffReporter();
      const originalsDir = join(tmpDir, 'originals');
      await mkdir(originalsDir, { recursive: true });
      await copyFile(sourcePath, join(originalsDir, `${firstRef.nodeName}_${firstRef.nodeId}.png`));
      await copyFile(newImagePath, join(tmpDir, `${firstRef.nodeName}_${firstRef.nodeId}.png`));

      const reportPath = join(tmpDir, 'report.html');
      await reporter.generate({
        refs: parseResult.spriteFrames.slice(0, 1),
        originalDir: originalsDir,
        generatedDir: tmpDir,
        outputPath: reportPath,
        taskId: 'e2e-test',
      });

      const reportContent = await readFile(reportPath, 'utf-8');
      expect(reportContent).toContain('换皮 Diff 报告');

    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 60000);

  it('should run e2e workflow with self-contained fixtures', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'e2e-fixture-'));

    try {
      // Setup fixture project
      const projectDir = join(tmpDir, 'project');
      const assetsDir = join(projectDir, 'assets', 'image');
      await mkdir(assetsDir, { recursive: true });

      // Create dummy PNG
      const sharp = (await import('sharp')).default;
      const pngPath = join(assetsDir, 'btn_ok.png');
      await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } })
        .png()
        .toFile(pngPath);

      // Create meta
      const meta = {
        ver: '1.0.0',
        uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        subMetas: {
          btn_ok: {
            ver: '1.0.0',
            uuid: '80d91ee7-9fd5-4e20-a4ea-f19c2341af28',
            rawTextureUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          },
        },
      };
      await writeFile(join(assetsDir, 'btn_ok.png.meta'), JSON.stringify(meta), 'utf-8');

      // Write prefab
      const prefabPath = join(projectDir, 'test.prefab');
      await writeFile(prefabPath, JSON.stringify(PREFAB_FIXTURE), 'utf-8');

      // 1. Parse
      const parser = new PrefabParser();
      const parseResult = await parser.parse(prefabPath);
      expect(parseResult.spriteFrames.length).toBe(1);
      expect(parseResult.spriteFrames[0].spriteFrameUuid).toBe('80d91ee7-9fd5-4e20-a4ea-f19c2341af28');

      // 2. Resolve
      const resolver = new AssetResolver(projectDir);
      await resolver.load();
      const resolvedPath = resolver.resolve('80d91ee7-9fd5-4e20-a4ea-f19c2341af28');
      expect(resolvedPath).toBeDefined();
      expect(resolvedPath).toContain('btn_ok.png');

      // 3. Render component map
      const renderer = new ComponentMapRenderer();
      const mapPath = join(tmpDir, 'component-map.png');
      await renderer.render({
        refs: parseResult.spriteFrames,
        assetResolver: resolver,
        outputPath: mapPath,
      });

      // 4. Generate meta
      const metaGen = new MetaGenerator();
      const newImagePath = join(tmpDir, 'new-image.png');
      await copyFile(pngPath, newImagePath);
      const newMetaPath = newImagePath + '.meta';
      await metaGen.generatePlain({ outputPath: newMetaPath });

      const metaContent = JSON.parse(await readFile(newMetaPath, 'utf-8'));
      expect(metaContent.uuid).toBeDefined();

      // 5. Write prefab
      const writer = new PrefabWriter();
      const outputPrefabPath = join(tmpDir, 'output.prefab');
      const spriteMapping = new Map([['80d91ee7-9fd5-4e20-a4ea-f19c2341af28', metaContent.uuid]]);
      await writer.write({ parseResult, spriteMapping, outputPath: outputPrefabPath });

      const writtenPrefab = JSON.parse(await readFile(outputPrefabPath, 'utf-8'));
      let found = false;
      for (const obj of writtenPrefab) {
        if (obj.__type__ === 'cc.Sprite' && obj._spriteFrame?.__uuid__ === metaContent.uuid) {
          found = true;
          break;
        }
      }
      expect(found).toBe(true);

      // 6. Diff report
      const reporter = new DiffReporter();
      const originalsDir = join(tmpDir, 'originals');
      await mkdir(originalsDir, { recursive: true });
      await copyFile(pngPath, join(originalsDir, 'btn_ok_2.png'));
      await copyFile(newImagePath, join(tmpDir, 'btn_ok_2.png'));

      const reportPath = join(tmpDir, 'report.html');
      await reporter.generate({
        refs: parseResult.spriteFrames,
        originalDir: originalsDir,
        generatedDir: tmpDir,
        outputPath: reportPath,
        taskId: 'e2e-fixture',
      });

      const reportContent = await readFile(reportPath, 'utf-8');
      expect(reportContent).toContain('换皮 Diff 报告');

    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  }, 60000);
});
