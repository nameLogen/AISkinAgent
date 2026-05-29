import { PrefabParser } from '../src/parser/prefab.js';

async function main() {
  const parser = new PrefabParser();
  const files = [
    'G:/ccProjects/aed/aedclient/GameWord/assets/resources/Prefab/ActivityPanel/ActivityGridPreviewPre.prefab',
    'G:/ccProjects/aed/aedclient/GameWord/assets/resources/Prefab/ActivityPanel/ActivityTanChuPre.prefab',
    'G:/ccProjects/aed/aedclient/GameWord/assets/resources/Prefab/ActivityPanel/ActivityToggle.prefab',
  ];

  for (const file of files) {
    try {
      const result = await parser.parse(file);
      console.log('\n' + file.split('/').pop() + ':');
      console.log('  SpriteFrames:', result.spriteFrames.length);
      const types = new Set(result.spriteFrames.map((r) => r.componentType));
      console.log('  Types:', [...types]);
      const sliced = result.spriteFrames.filter((r) => r.isSliced).length;
      console.log('  Sliced:', sliced);
      const hidden = result.spriteFrames.filter((r) => r.isHidden).length;
      console.log('  Hidden:', hidden);
    } catch (err) {
      console.log('\n' + file.split('/').pop() + ': ERROR');
      console.log('  ', err instanceof Error ? err.message : String(err));
    }
  }
}

main().catch(console.error);
