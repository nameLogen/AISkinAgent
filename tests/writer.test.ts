import { describe, it, expect } from 'vitest';
import { PrefabWriter } from '../src/writer/prefab.js';
import type { PrefabParseResult } from '../src/parser/prefab.js';

describe('PrefabWriter', () => {
  const createMockParseResult = (uuids: string[]): PrefabParseResult => ({
    spriteFrames: uuids.map((uuid, i) => ({
      nodeId: `node_${i}`,
      nodeName: `comp_${i}`,
      componentType: 'cc.Sprite',
      spriteFrameUuid: uuid,
      propertyPath: '_spriteFrame',
    })),
    rawData: [
      { __type__: 'cc.Prefab' },
      {
        __type__: 'cc.Node',
        _name: 'Root',
        _components: [{ __id__: 2 }],
        _children: [],
      },
      {
        __type__: 'cc.Sprite',
        _spriteFrame: { __uuid__: uuids[0] },
      },
    ],
    filePath: '/test.prefab',
  });

  it('should replace spriteFrame UUIDs in prefab data', async () => {
    const writer = new PrefabWriter();
    const oldUuid = '11111111-1111-1111-1111-111111111111';
    const newUuid = '22222222-2222-2222-2222-222222222222';

    const parseResult = createMockParseResult([oldUuid]);
    const spriteMapping = new Map([[oldUuid, newUuid]]);

    // Use a temp file path; we won't actually write to disk in this unit test
    // Instead, we validate by checking the internal behavior indirectly
    // Since write() writes to disk, let's test with a real temp file
    const { mkdtemp, readFile, rm } = await import('fs/promises');
    const { tmpdir } = await import('os');
    const { join } = await import('path');

    const tmpDir = await mkdtemp(join(tmpdir(), 'writer-test-'));
    const outputPath = join(tmpDir, 'test.prefab');

    await writer.write({ parseResult, spriteMapping, outputPath });

    const written = JSON.parse(await readFile(outputPath, 'utf-8'));
    expect(written[2]._spriteFrame.__uuid__).toBe(newUuid);

    await rm(tmpDir, { recursive: true });
  });

  it('should not modify unmapped UUIDs', async () => {
    const writer = new PrefabWriter();
    const oldUuid = '11111111-1111-1111-1111-111111111111';
    const unmappedUuid = '33333333-3333-3333-3333-333333333333';

    const parseResult: PrefabParseResult = {
      spriteFrames: [],
      rawData: [
        { __type__: 'cc.Sprite', _spriteFrame: { __uuid__: unmappedUuid } },
      ],
      filePath: '/test.prefab',
    };

    const { mkdtemp, readFile, rm } = await import('fs/promises');
    const { tmpdir } = await import('os');
    const { join } = await import('path');

    const tmpDir = await mkdtemp(join(tmpdir(), 'writer-test-'));
    const outputPath = join(tmpDir, 'test.prefab');

    await writer.write({ parseResult, spriteMapping: new Map(), outputPath });

    const written = JSON.parse(await readFile(outputPath, 'utf-8'));
    expect(written[0]._spriteFrame.__uuid__).toBe(unmappedUuid);

    await rm(tmpDir, { recursive: true });
  });

  it('should validate prefab with broken refs', async () => {
    const writer = new PrefabWriter();
    const parseResult: PrefabParseResult = {
      spriteFrames: [
        {
          nodeId: 'n1',
          nodeName: 'bad',
          componentType: 'cc.Sprite',
          spriteFrameUuid: 'short',
          propertyPath: '_spriteFrame',
        },
      ],
      colors: [],
      rawData: [],
      filePath: '/test.prefab',
    };

    const result = await writer.validate(parseResult, '/project');
    expect(result.valid).toBe(false);
    expect(result.brokenRefs).toHaveLength(1);
  });

  it('should replace colors in components', async () => {
    const writer = new PrefabWriter();

    const parseResult: PrefabParseResult = {
      spriteFrames: [],
      colors: [],
      rawData: [
        {
          __type__: 'cc.Node',
          _id: 'btn_001',
          _name: 'TestButton',
          _children: [],
          _components: [{ __id__: 1 }],
          _color: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
        },
        {
          __type__: 'cc.Button',
          node: { __id__: 0 },
          _N$normalColor: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
          _N$pressedColor: { __type__: 'cc.Color', r: 200, g: 200, b: 200, a: 255 },
        },
      ],
      filePath: '/test.prefab',
    };

    const { mkdtemp, readFile, rm } = await import('fs/promises');
    const { tmpdir } = await import('os');
    const { join } = await import('path');

    const tmpDir = await mkdtemp(join(tmpdir(), 'writer-color-test-'));
    const outputPath = join(tmpDir, 'test.prefab');

    const colorMapping = new Map([
      ['btn_001:_N$normalColor', { r: 0, g: 0, b: 0, a: 255 }],
      ['btn_001:_N$pressedColor', { r: 50, g: 50, b: 50, a: 255 }],
    ]);

    await writer.write({ parseResult, spriteMapping: new Map(), colorMapping, outputPath });

    const written = JSON.parse(await readFile(outputPath, 'utf-8'));
    expect(written[1]._N$normalColor).toEqual({ __type__: 'cc.Color', r: 0, g: 0, b: 0, a: 255 });
    expect(written[1]._N$pressedColor).toEqual({ __type__: 'cc.Color', r: 50, g: 50, b: 50, a: 255 });

    await rm(tmpDir, { recursive: true });
  });
});
