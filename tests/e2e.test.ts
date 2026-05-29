import { describe, it, expect } from 'vitest';
import { PrefabParser } from '../src/parser/prefab.js';
import { AssetResolver } from '../src/resolver/asset.js';
import { ComponentMapRenderer } from '../src/renderer/map.js';
import { MetaGenerator } from '../src/meta/generator.js';
import { PrefabWriter } from '../src/writer/prefab.js';
import { DiffReporter } from '../src/report/diff.js';
import { WorkspaceManager } from '../src/workspace/manager.js';
import { mkdtemp, readFile, rm, copyFile, mkdir } from 'fs/promises';
import { tmpdir } from 'os';
import { join, basename } from 'path';

const PROJECT_PATH = 'G:/ccProjects/aed/aedclient/GameWord';
const PREFAB_PATH = join(PROJECT_PATH, 'assets/resources/Prefab/ActivityPanel/ActivityPre.prefab');

describe('End-to-end workflow', () => {
  it('should parse, resolve, render, and write back a prefab', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'e2e-test-'));

    try {
      // 1. Parse
      const parser = new PrefabParser();
      const parseResult = await parser.parse(PREFAB_PATH);
      expect(parseResult.spriteFrames.length).toBeGreaterThan(0);

      // 2. Resolve assets
      const resolver = new AssetResolver(PROJECT_PATH);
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
});
