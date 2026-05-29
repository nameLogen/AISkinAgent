import { AssetResolver } from '../src/resolver/asset.js';

async function main() {
  const resolver = new AssetResolver('G:/ccProjects/aed/aedclient/GameWord');
  await resolver.load();
  const uuids = [
    '1de7ab6b-f923-4910-9419-f0e802035890',
    'bad5f4f2-5992-4775-b8db-f1c266c3989b',
    '32bbca3b-00a9-4fe6-b0d8-419a503cf492',
    '88fc391a-1afd-4fb3-aebb-9597d74a4955',
  ];
  for (const u of uuids) {
    const path = resolver.resolve(u);
    console.log(u.slice(0, 8), '=>', path ?? 'NOT_FOUND');
  }
}

main();
