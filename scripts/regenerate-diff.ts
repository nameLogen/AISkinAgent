import { readFileSync } from 'fs';
import { join, relative } from 'path';
import { PrefabParser } from '../src/parser/prefab.js';
import { DiffReporter } from '../src/report/diff.js';
import { AssetResolver } from '../src/resolver/asset.js';

async function main() {
  const taskDir = process.argv[2] || 'workspace/task_1780043704293_0';
  const lastResult = JSON.parse(readFileSync('workspace/last-result.json', 'utf-8'));
  const prefabPath = lastResult.results[0].prefabPath;
  const projectPath = prefabPath.replace(/assets[\\/].*$/, '');

  const parseResult = await new PrefabParser().parse(prefabPath);

  const assetResolver = new AssetResolver(projectPath);
  await assetResolver.load();

  const originalsDir = join(taskDir, 'originals');
  const outputDir = join(taskDir, 'output');
  const diffReportPath = join(taskDir, 'diff-report.html');

  let layoutText: string | undefined;
  try {
    layoutText = readFileSync(join(taskDir, 'layout.txt'), 'utf-8');
  } catch { /* ignore */ }

  const diffReporter = new DiffReporter();
  await diffReporter.generate({
    refs: parseResult.spriteFrames,
    originalDir: originalsDir,
    generatedDir: outputDir,
    outputPath: diffReportPath,
    taskId: taskDir.split(/[\\/]/).pop()!,
    fileNameResolver: (ref) => {
      const sourcePath = assetResolver.resolve(ref.spriteFrameUuid);
      if (sourcePath) {
        return relative(projectPath, sourcePath).replace(/\.png$/i, '').replace(/\\/g, '/');
      }
      const propSuffix = ref.propertyPath.replace(/^_N\$/, '').replace(/^_/, '');
      return `${ref.nodeName || 'component'}_${ref.nodeId}_${propSuffix}`;
    },
    layoutText,
    layoutNodesJson: JSON.stringify(parseResult.layouts?.nodes || []),
  });

  console.log('Diff report regenerated:', diffReportPath);
}

main().catch(e => { console.error(e); process.exit(1); });
