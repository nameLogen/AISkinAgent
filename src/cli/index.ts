#!/usr/bin/env node
import { existsSync } from 'fs';
import { join, resolve } from 'path';
import { readdir } from 'fs/promises';
import { PrefabParser } from '../parser/prefab.js';
import { WorkspaceManager } from '../workspace/manager.js';
import { VersionManager } from '../workspace/versioning.js';
import { FatalError } from '../errors/types.js';
import { Image2Adapter } from '../generator/adapters/image2.js';
import { MockGenerator } from '../generator/adapters/mock.js';
import { AssetResolver } from '../resolver/asset.js';
import { processPrefab } from './process.js';
import type { AISkinGenerator } from '../generator/interface.js';

interface CliOptions {
  prefabPath?: string;
  prefabDir?: string;
  projectPath: string;
  prompt: string;
  workspaceRoot: string;
  apiKey: string;
  apiBaseUrl: string;
  autoSelect?: number;
  refreshCache: boolean;
  dryRun: boolean;
  outputJson?: string;
  targetColor?: string;
  skipColors: boolean;
  concurrency: number;
  retries?: number;
  enableLayoutAdvisor?: boolean;
  comfyui?: boolean;
  comfyuiWorkflow?: string;
  comfyuiNodeMap?: string;
  force?: boolean;
  markActive?: string;
  version?: number;
}

function printUsage(): void {
  console.log(`
Usage: npx tsx src/cli/index.ts [options]

Options:
  --prefab <path>      Prefab 文件路径（相对项目路径）
  --prefab-dir <path>  Prefab 目录路径（批量处理）
  --project <path>     项目根目录（默认: 当前目录）
  --prompt <text>      风格描述 prompt
  --workspace <path>   工作区根目录（默认: ./workspace）
  --api-key <key>      AI API Key
  --api-url <url>      AI API 基础 URL
  --mock               使用 Mock 模式（不调用真实 AI API）
  --auto-select <n>    自动选择第 n 个预览（非交互模式）
  --refresh-cache      强制刷新资源缓存
  --dry-run            只生成预览和报告，不写回 prefab
  --output-json <path> 输出结构化结果到 JSON 文件
  --target-color <hex> 手动指定目标颜色（如 #FFD700），覆盖 prompt 推断
  --skip-colors        跳过颜色自动调整
  --concurrency <n>    并发生成数量（默认: 4）
  --retries <n>        单组件生成失败后的重试次数（默认: 2，0 表示不重试）
  --enable-layout-advisor  启用 AI 布局顾问（分析布局并建议结构调整）

Example:
  npx tsx src/cli/index.ts \\
    --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \\
    --project ../GameWord \\
    --prompt "奇幻风格，暗金色调，水晶质感" \\
    --api-key xxx \\
    --api-url https://api.image2.com/v1
`);
}

function parseArgs(): CliOptions & { mock: boolean } {
  const args = process.argv.slice(2);
  const options: Partial<CliOptions & { mock: boolean; autoSelect?: number; refreshCache?: boolean; dryRun?: boolean }> = {};

  for (let i = 0; i < args.length; i++) {
    switch (args[i]) {
      case '--prefab':
        options.prefabPath = args[++i];
        break;
      case '--prefab-dir':
        options.prefabDir = args[++i];
        break;
      case '--project':
        options.projectPath = args[++i];
        break;
      case '--prompt':
        options.prompt = args[++i];
        break;
      case '--workspace':
        options.workspaceRoot = args[++i];
        break;
      case '--api-key':
        options.apiKey = args[++i];
        break;
      case '--api-url':
        options.apiBaseUrl = args[++i];
        break;
      case '--mock':
        options.mock = true;
        break;
      case '--auto-select':
        options.autoSelect = parseInt(args[++i], 10);
        break;
      case '--refresh-cache':
        options.refreshCache = true;
        break;
      case '--dry-run':
        options.dryRun = true;
        break;
      case '--output-json':
        options.outputJson = args[++i];
        break;
      case '--target-color':
        options.targetColor = args[++i];
        break;
      case '--skip-colors':
        options.skipColors = true;
        break;
      case '--concurrency':
        options.concurrency = parseInt(args[++i], 10);
        break;
      case '--retries':
        options.retries = parseInt(args[++i], 10);
        break;
      case '--enable-layout-advisor':
        options.enableLayoutAdvisor = true;
        break;
      case '--comfyui':
        options.comfyui = true;
        break;
      case '--comfyui-workflow':
        options.comfyuiWorkflow = args[++i];
        break;
      case '--comfyui-node-map':
        options.comfyuiNodeMap = args[++i];
        break;
      case '--force':
        options.force = true;
        break;
      case '--mark-active':
        options.markActive = args[++i];
        break;
      case '--active-version':
        options.version = parseInt(args[++i], 10);
        break;
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
    }
  }

  if (!options.markActive && ((!options.prefabPath && !options.prefabDir) || !options.prompt)) {
    printUsage();
    process.exit(1);
  }

  return {
    projectPath: resolve(options.projectPath ?? '.'),
    prefabPath: options.prefabPath,
    prefabDir: options.prefabDir,
    prompt: options.prompt ?? '',
    workspaceRoot: resolve(options.workspaceRoot ?? './workspace'),
    apiKey: options.apiKey ?? '',
    apiBaseUrl: options.apiBaseUrl ?? '',
    mock: options.mock ?? false,
    autoSelect: options.autoSelect,
    refreshCache: options.refreshCache ?? false,
    dryRun: options.dryRun ?? false,
    outputJson: options.outputJson,
    targetColor: options.targetColor,
    skipColors: options.skipColors ?? false,
    concurrency: options.concurrency ?? 4,
    comfyui: options.comfyui ?? false,
    comfyuiWorkflow: options.comfyuiWorkflow,
    comfyuiNodeMap: options.comfyuiNodeMap,
    force: options.force ?? false,
    retries: options.retries,
    enableLayoutAdvisor: options.enableLayoutAdvisor ?? false,
    markActive: options.markActive,
    version: options.version,
  };
}

async function main(): Promise<void> {
  const opts = parseArgs();

  // Handle mark-active sub-command
  if (opts.markActive) {
    const versionManager = new VersionManager(resolve(opts.workspaceRoot));
    await versionManager.init();
    const versionId = opts.version ?? 1;
    const ok = versionManager.setActiveVersion(opts.markActive, versionId);
    await versionManager.save();
    if (ok) {
      console.log(`✅ Marked ${opts.markActive} version ${versionId} as active`);
    } else {
      console.error(`❌ Failed: UUID ${opts.markActive} or version ${versionId} not found`);
      process.exit(1);
    }
    return;
  }

  console.log(`🎨 Cocos AI Skin`);
  console.log(`   Prompt: ${opts.prompt}`);
  if (opts.comfyui) console.log('   Mode: ComfyUI');
  if (opts.mock) console.log('   Mode: MOCK (no real AI calls)');
  if (opts.dryRun) console.log('   Dry run: no prefab changes will be written');
  if (opts.autoSelect !== undefined) console.log(`   Auto-select: Preview ${opts.autoSelect + 1}`);
  if (opts.refreshCache) console.log('   Cache: refresh on load');

  // Initialize shared components
  const assetResolver = new AssetResolver(opts.projectPath);

  if (opts.refreshCache) {
    const { rm } = await import('fs/promises');
    const cachePath = join(opts.projectPath, '.asset-resolver-cache.json');
    try { await rm(cachePath); } catch { /* ignore */ }
  }

  console.log('\n📦 Loading asset mappings...');
  await assetResolver.load();

  await WorkspaceManager.autoCleanup(opts.workspaceRoot);

  // Initialize AI generator
  let generator: AISkinGenerator;
  try {
    if (opts.comfyui) {
      const { ComfyUIAdapter } = await import('../generator/adapters/comfyui.js');
      if (!opts.comfyuiWorkflow) {
        throw new FatalError('--comfyui-workflow is required when using --comfyui');
      }
      let nodeMap: Record<string, string> | undefined;
      if (opts.comfyuiNodeMap) {
        try {
          nodeMap = JSON.parse(opts.comfyuiNodeMap);
        } catch {
          throw new FatalError('--comfyui-node-map must be valid JSON');
        }
      }
      generator = new ComfyUIAdapter({
        baseUrl: opts.apiBaseUrl || 'http://127.0.0.1:8188',
        workflowPath: opts.comfyuiWorkflow,
        nodeMap,
      });
      await generator.healthCheck();
      console.log(`   Adapter: ${generator.name}`);
    } else if (opts.mock) {
      generator = new MockGenerator();
      console.log('   Adapter: MockGenerator (local test mode)');
    } else {
      generator = new Image2Adapter({
        baseUrl: opts.apiBaseUrl,
        apiKey: opts.apiKey,
      });
      await generator.healthCheck();
      console.log(`   Adapter: ${generator.name}`);
    }
    console.log(`   Style anchoring: ${generator.supportsStyleAnchoring() ? 'Yes' : 'No'}`);
  } catch (err) {
    console.error('   AI health check failed:', err instanceof Error ? err.message : String(err));
    throw new FatalError('AI generator initialization failed');
  }

  // Collect prefab paths
  let prefabPaths: string[] = [];

  if (opts.prefabPath) {
    const fullPath = join(opts.projectPath, opts.prefabPath);
    if (!existsSync(fullPath)) {
      throw new FatalError(`Prefab not found: ${fullPath}`);
    }
    prefabPaths.push(fullPath);
  }

  if (opts.prefabDir) {
    const fullDir = join(opts.projectPath, opts.prefabDir);
    if (!existsSync(fullDir)) {
      throw new FatalError(`Prefab directory not found: ${fullDir}`);
    }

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

    prefabPaths = await findPrefabs(fullDir);
    console.log(`\n📁 Found ${prefabPaths.length} prefabs in ${opts.prefabDir}`);
  }

  if (prefabPaths.length === 0) {
    throw new FatalError('No prefab files found to process');
  }

  // Process each prefab
  const results = [];
  for (let i = 0; i < prefabPaths.length; i++) {
    const prefabPath = prefabPaths[i];
    const taskId = `task_${Date.now()}_${i}`;
    const workspace = new WorkspaceManager({
      root: opts.workspaceRoot,
      taskId,
      projectPath: opts.projectPath,
    });
    await workspace.init();

    console.log(`\n📄 [${i + 1}/${prefabPaths.length}] Processing: ${prefabPath.replace(opts.projectPath, '')}`);

    const result = await processPrefab({
      prefabPath,
      projectPath: opts.projectPath,
      prompt: opts.prompt,
      workspace,
      generator,
      assetResolver,
      autoSelect: opts.autoSelect,
      dryRun: opts.dryRun,
      targetColor: opts.targetColor,
      skipColors: opts.skipColors,
      concurrency: opts.concurrency,
      forceRegenerate: opts.force,
      retries: opts.retries,
      apiKey: opts.apiKey,
      apiBaseUrl: opts.apiBaseUrl,
      enableLayoutAdvisor: opts.enableLayoutAdvisor,
    });

    results.push(result);

    if (result.success) {
      console.log(`   ✓ Generated ${result.generatedCount}/${result.totalCount} components`);
      console.log(`   📊 Diff report: ${result.diffReportPath}`);
      if (result.layoutAdvicePath) {
        console.log(`   📐 Layout advice: ${result.layoutAdvicePath}`);
      }
      if (result.warnings && result.warnings.length > 0) {
        for (const w of result.warnings) console.log(`   ⚠️ ${w}`);
      }
    } else {
      console.log(`   ✗ Failed: ${result.error}`);
    }
  }

  // Summary
  const successful = results.filter((r) => r.success);
  const totalGenerated = successful.reduce((sum, r) => sum + r.generatedCount, 0);
  const totalComponents = successful.reduce((sum, r) => sum + r.totalCount, 0);

  console.log(`\n✅ Done! ${successful.length}/${results.length} prefabs processed`);
  console.log(`   Total components: ${totalGenerated}/${totalComponents}`);

  // Output JSON if requested
  if (opts.outputJson) {
    const output = {
      success: successful.length === results.length,
      processed: results.length,
      succeeded: successful.length,
      failed: results.length - successful.length,
      totalGenerated,
      totalComponents,
      results: results.map((r) => ({
        prefabPath: r.prefabPath,
        success: r.success,
        generated: r.generatedCount,
        total: r.totalCount,
        workspaceDir: r.workspaceDir,
        diffReportPath: r.diffReportPath,
        error: r.error,
      })),
    };

    const { writeFile } = await import('fs/promises');
    await writeFile(opts.outputJson, JSON.stringify(output, null, 2), 'utf-8');
    console.log(`   📄 JSON report: ${opts.outputJson}`);
  }
}

main().catch((err) => {
  console.error('\n❌ Error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
