import { PrefabParser } from '../src/parser/prefab.js';
import { AssetResolver } from '../src/resolver/asset.js';

async function main() {
  const parser = new PrefabParser();
  const projectPath = 'G:/ccProjects/aed/aedclient/GameWord';
  const prefabPath = projectPath + '/assets/resources/Prefab/ActivityPanel/ActivityPre.prefab';

  console.log('Parsing prefab...');
  const result = await parser.parse(prefabPath);
  console.log('SpriteFrames found:', result.spriteFrames.length);

  const types = new Set(result.spriteFrames.map((r) => r.componentType));
  console.log('Component types:', [...types]);

  console.log('\nFirst 10 refs:');
  result.spriteFrames.slice(0, 10).forEach((r) => {
    console.log(
      '  -',
      r.nodeName,
      '|',
      r.componentType,
      '|',
      r.spriteFrameUuid.substring(0, 8) + '...',
      '| sliced:',
      r.isSliced,
      '| hidden:',
      r.isHidden
    );
  });

  const hiddenCount = result.spriteFrames.filter((r) => r.isHidden).length;
  console.log('\nHidden node sprites:', hiddenCount);

  const slicedCount = result.spriteFrames.filter((r) => r.isSliced).length;
  console.log('9-slice sprites:', slicedCount);

  console.log('\nLoading asset resolver...');
  const resolver = new AssetResolver(projectPath);
  await resolver.load();

  console.log('\nResolving first 20 UUIDs:');
  let found = 0;
  let notFound = 0;
  for (const ref of result.spriteFrames.slice(0, 20)) {
    const path = resolver.resolve(ref.spriteFrameUuid);
    if (path) {
      found++;
      console.log('  ✓', ref.spriteFrameUuid.substring(0, 8) + '...', '->', path.substring(projectPath.length));
    } else {
      notFound++;
      console.log('  ✗', ref.spriteFrameUuid.substring(0, 8) + '...', '-> NOT FOUND');
    }
  }
  console.log(`\nResolution rate (first 20): ${found}/${found + notFound}`);
}

main().catch(console.error);
