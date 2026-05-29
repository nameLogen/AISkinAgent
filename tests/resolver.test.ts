import { describe, it, expect, beforeAll } from 'vitest';
import { AssetResolver } from '../src/resolver/asset.js';

const PROJECT_PATH = 'G:/ccProjects/aed/aedclient/GameWord';

describe('AssetResolver', () => {
  let resolver: AssetResolver;

  beforeAll(async () => {
    resolver = new AssetResolver(PROJECT_PATH);
    await resolver.load();
  }, 30000);

  it('should load uuid mappings from meta files', () => {
    // The hdsc_frame_yeqian.png spriteFrame uuid should be resolvable
    const uuid = '80d91ee7-9fd5-4e20-a4ea-f19c2341af28';
    const path = resolver.resolve(uuid);
    expect(path).toBeDefined();
    expect(path).toContain('hdsc_frame_yeqian.png');
  });

  it('should resolve built-in spriteFrame via library/imports chain', () => {
    // default_scrollbar_vertical spriteFrame -> texture PNG
    const uuid = '5c3bb932-6c3c-468f-88a9-c8c61d458641';
    const path = resolver.resolve(uuid);
    expect(path).toBeDefined();
    expect(path).toContain('library');
    expect(path).toContain('.png');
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
    expect(result.get(uuids[0])).toContain('hdsc_frame_yeqian.png');
    expect(result.get(uuids[1])).toContain('cm_btn_GuanBi.png');
  });

  it('should be case insensitive', () => {
    const upper = '80D91EE7-9FD5-4E20-A4EA-F19C2341AF28';
    const lower = '80d91ee7-9fd5-4e20-a4ea-f19c2341af28';
    expect(resolver.resolve(upper)).toBe(resolver.resolve(lower));
  });
});
