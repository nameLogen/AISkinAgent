import { PrefabParser } from '../src/parser/prefab.js';

async function main() {
  const parser = new PrefabParser();
  const result = await parser.parse('G:/ccProjects/aed/aedclient/GameWord/assets/resources/Prefab/ActivityPanel/ActivityGridPreviewPre.prefab');
  const btnRefs = result.spriteFrames.filter((r) => r.nodeName === 'btn');
  console.log('Button refs count:', btnRefs.length);
  for (const ref of btnRefs) {
    console.log('  ', ref.nodeId, ref.propertyPath, '->', ref.spriteFrameUuid.substring(0, 8));
  }
}

main().catch(console.error);
