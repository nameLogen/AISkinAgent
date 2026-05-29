import { PrefabParser } from '../src/parser/prefab.js';
import { AssetResolver } from '../src/resolver/asset.js';
import { readdir } from 'fs/promises';
import { join } from 'path';

const PROJECT_PATH = 'G:/ccProjects/aed/aedclient/GameWord';
const PREFAB_DIR = join(PROJECT_PATH, 'assets/resources/Prefab/ActivityPanel');

async function findPrefabs(dir: string): Promise<string[]> {
  const results: string[] = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await findPrefabs(fullPath);
      results.push(...sub);
    } else if (entry.name.endsWith('.prefab')) {
      results.push(fullPath);
    }
  }
  return results;
}

async function main() {
  const resolver = new AssetResolver(PROJECT_PATH);
  await resolver.load();

  const prefabs = await findPrefabs(PREFAB_DIR);
  const parser = new PrefabParser();

  for (const prefabPath of prefabs.slice(0, 20)) {
    try {
      const result = await parser.parse(prefabPath);
      const unresolved = result.spriteFrames.filter((ref) => !resolver.resolve(ref.spriteFrameUuid));
      if (unresolved.length === 0 && result.spriteFrames.length > 0) {
        console.log('OK:', prefabPath.replace(PROJECT_PATH, ''));
      }
    } catch {
      // ignore
    }
  }
}

main();
