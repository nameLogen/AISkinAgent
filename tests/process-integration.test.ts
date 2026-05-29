import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtemp, readFile, writeFile, mkdir, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { existsSync } from 'fs';
import { processPrefab } from '../src/cli/process.js';
import { WorkspaceManager } from '../src/workspace/manager.js';
import { AssetResolver } from '../src/resolver/asset.js';
import { MockGenerator } from '../src/generator/adapters/mock.js';

const TEST_PROJECT = join(tmpdir(), 'cocos-ai-skin-test-process');

describe('processPrefab integration', () => {
  beforeAll(async () => {
    if (existsSync(TEST_PROJECT)) {
      await rm(TEST_PROJECT, { recursive: true });
    }
    await mkdir(TEST_PROJECT, { recursive: true });
    await mkdir(join(TEST_PROJECT, 'assets', 'resources', 'image'), { recursive: true });

    // Create a simple prefab with a Sprite and Button
    const prefabData = [
      { __type__: 'cc.Prefab', _name: 'TestPrefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'Root',
        _id: 'node_root',
        _active: true,
        _parent: null,
        _children: [{ __id__: 2 }],
        _components: [],
        _contentSize: { __type__: 'cc.Size', width: 100, height: 100 },
        _color: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
      },
      {
        __type__: 'cc.Node',
        _name: 'Button',
        _id: 'node_btn',
        _active: true,
        _parent: { __id__: 1 },
        _children: [],
        _components: [{ __id__: 3 }, { __id__: 4 }],
        _contentSize: { __type__: 'cc.Size', width: 120, height: 40 },
        _color: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
      },
      {
        __type__: 'cc.Sprite',
        node: { __id__: 2 },
        _spriteFrame: { __uuid__: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
        _type: 1, // SLICED
      },
      {
        __type__: 'cc.Button',
        node: { __id__: 2 },
        _N$normalSprite: { __uuid__: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
        _N$pressedSprite: { __uuid__: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' },
        _N$normalColor: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
        _N$pressedColor: { __type__: 'cc.Color', r: 200, g: 200, b: 200, a: 255 },
      },
    ];

    await writeFile(
      join(TEST_PROJECT, 'TestPrefab.prefab'),
      JSON.stringify(prefabData, null, 2),
      'utf-8'
    );

    // Create a PNG (1x1 red pixel)
    const pngBuffer = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64'
    );
    await writeFile(join(TEST_PROJECT, 'assets', 'resources', 'image', 'btn.png'), pngBuffer);

    // Create .meta with borders
    const meta = {
      ver: '2.3.7',
      uuid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
      importer: 'texture',
      type: 'sprite',
      subMetas: {
        btn: {
          ver: '1.0.6',
          uuid: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
          importer: 'sprite-frame',
          rawTextureUuid: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
          borderTop: 10,
          borderBottom: 10,
          borderLeft: 10,
          borderRight: 10,
          subMetas: {},
        },
      },
    };
    await writeFile(
      join(TEST_PROJECT, 'assets', 'resources', 'image', 'btn.png.meta'),
      JSON.stringify(meta, null, 2),
      'utf-8'
    );
  });

  it('should process prefab end-to-end with mock generator and preserve borders', async () => {
    const workspaceRoot = join(tmpdir(), 'workspace-process-test');
    const workspace = new WorkspaceManager({
      root: workspaceRoot,
      taskId: 'test_task',
      projectPath: TEST_PROJECT,
    });
    await workspace.init();

    const resolver = new AssetResolver(TEST_PROJECT);
    await resolver.load();

    const generator = new MockGenerator();

    const result = await processPrefab({
      prefabPath: join(TEST_PROJECT, 'TestPrefab.prefab'),
      projectPath: TEST_PROJECT,
      prompt: '暗金色调',
      workspace,
      generator,
      assetResolver: resolver,
      autoSelect: 0,
      dryRun: false,
    });

    expect(result.success).toBe(true);
    expect(result.generatedCount).toBeGreaterThan(0);
    expect(result.totalCount).toBe(3); // _spriteFrame, _N$normalSprite, _N$pressedSprite

    // Verify diff report exists
    const reportContent = await readFile(result.diffReportPath, 'utf-8');
    expect(reportContent).toContain('换皮 Diff 报告');
    expect(reportContent).toContain('颜色调整'); // color section should appear
    expect(reportContent).toContain('暗金色调');

    // Verify prefab was written back
    const writtenPrefab = JSON.parse(
      await readFile(join(TEST_PROJECT, 'TestPrefab.prefab'), 'utf-8')
    );

    // Find the sprite component and verify UUID changed
    const spriteComp = writtenPrefab.find((o: Record<string, unknown>) => o.__type__ === 'cc.Sprite');
    expect(spriteComp._spriteFrame.__uuid__).not.toBe('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa');

    // Verify button colors shifted toward gold (hue ~45°)
    const btnComp = writtenPrefab.find((o: Record<string, unknown>) => o.__type__ === 'cc.Button');
    const normalColor = btnComp._N$normalColor;
    // White shifted toward gold should have r > g > b
    expect(normalColor.r).toBeGreaterThan(normalColor.g);
    expect(normalColor.g).toBeGreaterThan(normalColor.b);

    // Verify .meta preserves borders (find any generated .meta in workspace output)
    const { readdir } = await import('fs/promises');
    const findMeta = async (dir: string): Promise<string | undefined> => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          const found = await findMeta(fullPath);
          if (found) return found;
        } else if (entry.name.endsWith('.png.meta')) {
          return fullPath;
        }
      }
      return undefined;
    };
    const metaFile = await findMeta(workspace.getOutputDir());
    expect(metaFile).toBeDefined();

    const metaContent = await readFile(metaFile!, 'utf-8');
    const meta = JSON.parse(metaContent);
    const subMeta = Object.values(meta.subMetas)[0] as Record<string, unknown>;
    expect(subMeta.borderTop).toBe(10);
    expect(subMeta.borderBottom).toBe(10);
    expect(subMeta.borderLeft).toBe(10);
    expect(subMeta.borderRight).toBe(10);

    // Cleanup
    await rm(workspaceRoot, { recursive: true, force: true });
  }, 30000);
});
