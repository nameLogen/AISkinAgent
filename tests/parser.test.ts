import { describe, it, expect } from 'vitest';
import { PrefabParser } from '../src/parser/prefab.js';
import { writeFile, mkdir, rm } from 'fs/promises';
import { join } from 'path';
import { tmpdir } from 'os';

async function createTempDir(): Promise<string> {
  const dir = join(tmpdir(), `cocos-skin-test-${Date.now()}`);
  await mkdir(dir, { recursive: true });
  return dir;
}

describe('PrefabParser', () => {
  it('should parse a simple prefab with cc.Sprite', async () => {
    const dir = await createTempDir();
    const prefabPath = join(dir, 'test.prefab');

    // Cocos 2.x 数组格式
    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'root',
        _id: 'node1',
        _active: true,
        _children: [{ __id__: 2 }],
        _components: [],
        _contentSize: { __type__: 'cc.Size', width: 100, height: 100 },
      },
      {
        __type__: 'cc.Node',
        _name: 'btn_ok',
        _id: 'node2',
        _active: true,
        _parent: { __id__: 1 },
        _children: [],
        _components: [{ __id__: 3 }],
        _contentSize: { __type__: 'cc.Size', width: 120, height: 60 },
        _color: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
      },
      {
        __type__: 'cc.Sprite',
        _spriteFrame: { __uuid__: 'uuid-123' },
        _type: 0,
        node: { __id__: 2 },
      },
    ];

    await writeFile(prefabPath, JSON.stringify(prefabData), 'utf-8');

    const parser = new PrefabParser();
    const result = await parser.parse(prefabPath);

    expect(result.spriteFrames).toHaveLength(1);
    expect(result.spriteFrames[0].nodeName).toBe('btn_ok');
    expect(result.spriteFrames[0].spriteFrameUuid).toBe('uuid-123');
    expect(result.spriteFrames[0].componentType).toBe('cc.Sprite');
    expect(result.spriteFrames[0].isSliced).toBe(false);
    expect(result.spriteFrames[0].size).toEqual({ width: 120, height: 60 });

    await rm(dir, { recursive: true, force: true });
  });

  it('should extract Button multi-state sprites', async () => {
    const dir = await createTempDir();
    const prefabPath = join(dir, 'button.prefab');

    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'btn',
        _id: 'btn1',
        _active: true,
        _children: [],
        _components: [{ __id__: 2 }],
      },
      {
        __type__: 'cc.Button',
        _N$normalSprite: { __uuid__: 'uuid-n' },
        _N$pressedSprite: { __uuid__: 'uuid-p' },
        _N$disabledSprite: { __uuid__: 'uuid-d' },
        node: { __id__: 1 },
      },
    ];

    await writeFile(prefabPath, JSON.stringify(prefabData), 'utf-8');

    const parser = new PrefabParser();
    const result = await parser.parse(prefabPath);

    expect(result.spriteFrames).toHaveLength(3);
    const uuids = result.spriteFrames.map((r) => r.spriteFrameUuid);
    expect(uuids).toContain('uuid-n');
    expect(uuids).toContain('uuid-p');
    expect(uuids).toContain('uuid-d');

    await rm(dir, { recursive: true, force: true });
  });

  it('should detect hidden nodes', async () => {
    const dir = await createTempDir();
    const prefabPath = join(dir, 'hidden.prefab');

    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'root',
        _id: 'root1',
        _active: true,
        _children: [{ __id__: 2 }, { __id__: 3 }],
        _components: [],
      },
      {
        __type__: 'cc.Node',
        _name: 'visible',
        _id: 'vis1',
        _active: true,
        _parent: { __id__: 1 },
        _children: [],
        _components: [{ __id__: 4 }],
      },
      {
        __type__: 'cc.Node',
        _name: 'hidden',
        _id: 'hid1',
        _active: false,
        _parent: { __id__: 1 },
        _children: [],
        _components: [{ __id__: 5 }],
      },
      {
        __type__: 'cc.Sprite',
        _spriteFrame: { __uuid__: 'uuid-vis' },
        _type: 0,
        node: { __id__: 2 },
      },
      {
        __type__: 'cc.Sprite',
        _spriteFrame: { __uuid__: 'uuid-hid' },
        _type: 0,
        node: { __id__: 3 },
      },
    ];

    await writeFile(prefabPath, JSON.stringify(prefabData), 'utf-8');

    const parser = new PrefabParser();
    const result = await parser.parse(prefabPath);

    const visibleRef = result.spriteFrames.find((r) => r.nodeName === 'visible');
    const hiddenRef = result.spriteFrames.find((r) => r.nodeName === 'hidden');

    expect(visibleRef?.isHidden).toBe(false);
    expect(hiddenRef?.isHidden).toBe(true);

    await rm(dir, { recursive: true, force: true });
  });

  it('should detect 9-slice sprites', async () => {
    const dir = await createTempDir();
    const prefabPath = join(dir, 'sliced.prefab');

    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'bg',
        _id: 'bg1',
        _active: true,
        _children: [],
        _components: [{ __id__: 2 }],
      },
      {
        __type__: 'cc.Sprite',
        _spriteFrame: { __uuid__: 'uuid-slice' },
        _type: 1,
        node: { __id__: 1 },
      },
    ];

    await writeFile(prefabPath, JSON.stringify(prefabData), 'utf-8');

    const parser = new PrefabParser();
    const result = await parser.parse(prefabPath);

    expect(result.spriteFrames[0].isSliced).toBe(true);

    await rm(dir, { recursive: true, force: true });
  });

  it('should skip nested prefab instances', async () => {
    const dir = await createTempDir();
    const prefabPath = join(dir, 'nested.prefab');

    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _name: 'root',
        _id: 'root1',
        _active: true,
        _children: [{ __id__: 2 }],
        _components: [],
      },
      {
        __type__: 'cc.Node',
        _name: 'nestedInstance',
        _id: 'nested1',
        _active: true,
        _parent: { __id__: 1 },
        _prefab: { __id__: 3 },
        _children: [],
        _components: [{ __id__: 4 }],
      },
      {
        __type__: 'cc.PrefabInfo',
        root: { __id__: 2 },
        asset: { __uuid__: 'nested-prefab-uuid' },
      },
      {
        __type__: 'cc.Sprite',
        _spriteFrame: { __uuid__: 'uuid-nested' },
        _type: 0,
        node: { __id__: 2 },
      },
    ];

    await writeFile(prefabPath, JSON.stringify(prefabData), 'utf-8');

    const parser = new PrefabParser();
    const result = await parser.parse(prefabPath);

    // 嵌套 prefab 实例内部的 spriteFrame 应该被跳过
    const nestedRef = result.spriteFrames.find((r) => r.spriteFrameUuid === 'uuid-nested');
    expect(nestedRef).toBeUndefined();

    await rm(dir, { recursive: true, force: true });
  });

  it('should extract button color states', async () => {
    const dir = await createTempDir();
    const prefabPath = join(dir, 'button.prefab');

    const prefabData = [
      { __type__: 'cc.Prefab', data: { __id__: 1 } },
      {
        __type__: 'cc.Node',
        _id: 'btn_001',
        _name: 'TestButton',
        _parent: null,
        _children: [],
        _components: [{ __id__: 2 }],
        _color: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
      },
      {
        __type__: 'cc.Button',
        node: { __id__: 1 },
        _N$normalColor: { __type__: 'cc.Color', r: 255, g: 255, b: 255, a: 255 },
        _N$pressedColor: { __type__: 'cc.Color', r: 200, g: 200, b: 200, a: 255 },
        _N$hoverColor: { __type__: 'cc.Color', r: 230, g: 230, b: 230, a: 255 },
        _N$disabledColor: { __type__: 'cc.Color', r: 100, g: 100, b: 100, a: 255 },
      },
    ];

    await writeFile(prefabPath, JSON.stringify(prefabData), 'utf-8');

    const parser = new PrefabParser();
    const result = await parser.parse(prefabPath);

    expect(result.colors).toHaveLength(5); // 1 node _color + 4 button colors

    const normalColor = result.colors.find((c) => c.propertyPath === '_N$normalColor');
    expect(normalColor).toBeDefined();
    expect(normalColor?.color).toEqual({ r: 255, g: 255, b: 255, a: 255 });

    const pressedColor = result.colors.find((c) => c.propertyPath === '_N$pressedColor');
    expect(pressedColor?.color).toEqual({ r: 200, g: 200, b: 200, a: 255 });

    const disabledColor = result.colors.find((c) => c.propertyPath === '_N$disabledColor');
    expect(disabledColor?.color).toEqual({ r: 100, g: 100, b: 100, a: 255 });

    await rm(dir, { recursive: true, force: true });
  });
});
