import { PrefabParser } from '../src/parser/prefab.js';
import { AssetResolver } from '../src/resolver/asset.js';
import { ComponentMapRenderer } from '../src/renderer/map.js';
import { mkdir } from 'fs/promises';
import { join } from 'path';

async function main() {
  const projectPath = 'G:/ccProjects/aed/aedclient/GameWord';
  const prefabPath = projectPath + '/assets/resources/Prefab/ActivityPanel/ActivityPre.prefab';
  const outputDir = 'G:/Agents/UICreateAgent/test-output';

  console.log('1. Parsing prefab...');
  const parser = new PrefabParser();
  const result = await parser.parse(prefabPath);
  console.log('   Found', result.spriteFrames.length, 'sprite frames');

  console.log('2. Loading asset resolver...');
  const resolver = new AssetResolver(projectPath);
  await resolver.load();

  console.log('3. Rendering component map...');
  const renderer = new ComponentMapRenderer();
  await mkdir(outputDir, { recursive: true });
  
  await renderer.render({
    refs: result.spriteFrames,
    assetResolver: resolver,
    outputPath: join(outputDir, 'component-map.png'),
  });

  console.log('   ✓ Saved to', join(outputDir, 'component-map.png'));
}

main().catch(console.error);
