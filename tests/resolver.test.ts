import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { AssetResolver } from '../src/resolver/asset.js';
import { mkdtemp, mkdir, writeFile, rm } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

// Use dynamic import for sharp to avoid ESM issues
async function createDummyPng(path: string): Promise<void> {
  const sharp = (await import('sharp')).default;
  await sharp({ create: { width: 1, height: 1, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } })
    .png()
    .toFile(path);
}

describe('AssetResolver', () => {
  let tmpDir: string;
  let resolver: AssetResolver;

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'resolver-test-'));

    // Create mock project structure
    const assetsDir = join(tmpDir, 'assets', 'image');
    const libDir = join(tmpDir, 'library', 'imports', '5c');
    await mkdir(assetsDir, { recursive: true });
    await mkdir(libDir, { recursive: true });

    // Create a .meta file with subMetas (spriteFrame)
    const metaContent = {
      ver: '1.0.0',
      uuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      subMetas: {
        btn_ok: {
          ver: '1.0.0',
          uuid: '80d91ee7-9fd5-4e20-a4ea-f19c2341af28',
          rawTextureUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
          borderTop: 10,
          borderBottom: 10,
          borderLeft: 10,
          borderRight: 10,
        },
        frame_bg: {
          ver: '1.0.0',
          uuid: '9ae69f83-58be-4bff-95dc-dc3f612cbe77',
          rawTextureUuid: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
        },
      },
    };

    await writeFile(join(assetsDir, 'sprites.png.meta'), JSON.stringify(metaContent, null, 2), 'utf-8');
    await createDummyPng(join(assetsDir, 'sprites.png'));

    // Create a built-in asset in library/imports
    await createDummyPng(join(libDir, '5c3bb932-6c3c-468f-88a9-c8c61d458641.png'));

    // Create a standalone meta file
    const standaloneMeta = {
      ver: '1.0.0',
      uuid: '11111111-2222-3333-4444-555555555555',
    };
    await writeFile(join(assetsDir, 'icon.png.meta'), JSON.stringify(standaloneMeta, null, 2), 'utf-8');
    await createDummyPng(join(assetsDir, 'icon.png'));

    resolver = new AssetResolver(tmpDir);
    await resolver.load();
  }, 30000);

  afterAll(async () => {
    if (tmpDir) {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('should load uuid mappings from meta files (subMetas)', () => {
    const uuid = '80d91ee7-9fd5-4e20-a4ea-f19c2341af28';
    const path = resolver.resolve(uuid);
    expect(path).toBeDefined();
    expect(path).toContain('sprites.png');
  });

  it('should resolve built-in spriteFrame via library/imports', () => {
    const uuid = '5c3bb932-6c3c-468f-88a9-c8c61d458641';
    const path = resolver.resolve(uuid);
    expect(path).toBeDefined();
    expect(path).toContain('library');
    expect(path).toContain('.png');
  });

  it('should resolve standalone meta uuid', () => {
    const uuid = '11111111-2222-3333-4444-555555555555';
    const path = resolver.resolve(uuid);
    expect(path).toBeDefined();
    expect(path).toContain('icon.png');
  });

  it('should return undefined for unknown uuid', () => {
    const path = resolver.resolve('00000000-0000-0000-0000-000000000000');
    expect(path).toBeUndefined();
  });

  it('should batch resolve multiple uuids', () => {
    const uuids = [
      '80d91ee7-9fd5-4e20-a4ea-f19c2341af28',
      '9ae69f83-58be-4bff-95dc-dc3f612cbe77',
    ];
    const result = resolver.resolveBatch(uuids);
    expect(result.size).toBe(2);
    expect(result.get(uuids[0])).toContain('sprites.png');
    expect(result.get(uuids[1])).toContain('sprites.png');
  });

  it('should be case insensitive', () => {
    const upper = '80D91EE7-9FD5-4E20-A4EA-F19C2341AF28';
    const lower = '80d91ee7-9fd5-4e20-a4ea-f19c2341af28';
    expect(resolver.resolve(upper)).toBe(resolver.resolve(lower));
  });

  it('should read spriteFrame meta info with borders', async () => {
    const uuid = '80d91ee7-9fd5-4e20-a4ea-f19c2341af28';
    const info = await resolver.getSpriteFrameMetaInfo(uuid);
    expect(info).toBeDefined();
    expect(info!.borderTop).toBe(10);
    expect(info!.borderBottom).toBe(10);
    expect(info!.borderLeft).toBe(10);
    expect(info!.borderRight).toBe(10);
    expect(info!.subMetaName).toBe('btn_ok');
  });

  it('should get meta path for a uuid', () => {
    const uuid = '80d91ee7-9fd5-4e20-a4ea-f19c2341af28';
    const metaPath = resolver.getMetaPath(uuid);
    expect(metaPath).toBeDefined();
    expect(metaPath).toContain('sprites.png.meta');
  });
});
