import { PrefabParser } from '../src/parser/prefab.js';

async function main() {
  const parser = new PrefabParser();
  try {
    const result = await parser.parse('G:/ccProjects/aed/aedclient/GameWord/assets/resources/Prefab/ActivityPanel/ActivityPre.prefab');
    console.log('Total spriteFrames:', result.spriteFrames.length);
    for (const ref of result.spriteFrames) {
      console.log(ref.nodeName, ref.spriteFrameUuid);
    }
  } catch (e) {
    console.error('Error:', e);
  }
}

main();
