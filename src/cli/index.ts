#!/usr/bin/env node
import { existsSync } from 'fs';
import { join, resolve, basename, dirname } from 'path';
import { readdir } from 'fs/promises';
import { PrefabParser } from '../parser/prefab.js';
import { WorkspaceManager } from '../workspace/manager.js';
import { VersionManager } from '../workspace/versioning.js';
import { FatalError } from '../errors/types.js';
import { ProjectStateManager, computeStyleVersionId, computePromptHash } from '../project-state/manager.js';
import { Image2Adapter } from '../generator/adapters/image2.js';
import { MockGenerator } from '../generator/adapters/mock.js';
import { AssetResolver } from '../resolver/asset.js';
import { processPrefab } from './process.js';
import { renderLayoutText } from '../renderer/layout-text.js';
import { initLogger, generateTraceId, getLogger } from '../logger.js';
import { loadConfig, resolveApiKey } from '../config.js';
import type { AISkinGenerator } from '../generator/interface.js';

interface CliOptions {
  prefabPath?: string;
  prefabDir?: string;
  projectPath: string;
  prompt?: string;
  workspaceRoot: string;
  apiKey?: string;
  apiBaseUrl?: string;
  autoSelect?: number;
  refreshCache?: boolean;
  dryRun?: boolean;
  outputJson?: string;
  targetColor?: string;
  skipColors?: boolean;
  concurrency?: number;
  retries?: number;
  enableLayoutAdvisor?: boolean;
  comfyui?: boolean;
  comfyuiWorkflow?: string;
  comfyuiNodeMap?: string;
  bailian?: boolean;
  force?: boolean;
  markActive?: string;
  version?: number;
  creativity?: number;
  previewCount?: number;
  logLevel?: string;
  logFile?: string;
  /** 应用 workspace 任务到项目（任务 ID） */
  apply?: string;
  /** 仅解析 prefab 预览 */
  parsePreview?: boolean;
  /** 组件独立配置文件路径 */
  componentConfig?: string;
}

function printUsage(): void {
  // Use console directly here since logger may not be initialized yet
  // eslint-disable-next-line no-console
  console.log(`
Usage: npx tsx src/cli/index.ts [options]

Options:
  --prefab <path>      Prefab 文件路径（相对项目路径）
  --prefab-dir <path>  Prefab 目录路径（批量处理）
  --project <path>     项目根目录（默认: 当前目录）
  --prompt <text>      风格描述 prompt
  --workspace <path>   工作区根目录（默认: ./workspace）
  --api-key <key>      AI API Key（或设置 CCAS_API_KEY / OPENAI_API_KEY 环境变量）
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
  --comfyui                使用 ComfyUI 后端
  --comfyui-workflow <path> ComfyUI 工作流 JSON 路径
  --bailian                使用阿里云百炼后端
  --creativity <1-10>      创意自由度（1=保留原形状，10=允许AI自由发挥，默认5）
  --preview-count <n>      预览图数量（0=跳过预览直接生成组件，默认4）
  --log-level <level>      日志级别（trace/debug/info/warn/error/fatal，默认 info）
  --log-file <path>        日志文件路径（可选）

Environment Variables:
  CCAS_API_KEY              AI API Key
  CCAS_API_URL              AI API 基础 URL
  CCAS_PROJECT_PATH         项目根目录
  CCAS_MOCK                 设置为 true 启用 Mock 模式
  CCAS_DRY_RUN              设置为 true 启用 Dry Run
  CCAS_CONCURRENCY          并发数
  CCAS_RETRIES              重试次数
  CCAS_LOG_LEVEL            日志级别

Config File:
  支持 .cocos-ai-skinrc.json 或 package.json 中的 "cocos-ai-skin" 字段

Example:
  npx tsx src/cli/index.ts \\
    --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \\
    --project ../GameWord \\
    --prompt "奇幻风格，暗金色调，水晶质感" \\
    --api-key xxx \\
    --api-url https://api.image2.com/v1
`);
}

function parseArgs(): CliOptions & { mock?: boolean } {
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
      case '--bailian':
        options.bailian = true;
        break;
      case '--creativity':
        options.creativity = parseInt(args[++i], 10);
        break;
      case '--preview-count':
        options.previewCount = parseInt(args[++i], 10);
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
      case '--apply':
        options.apply = args[++i];
        break;
      case '--parse-preview':
        options.parsePreview = true;
        break;
      case '--component-config':
        options.componentConfig = args[++i];
        break;
      case '--log-level':
        options.logLevel = args[++i];
        break;
      case '--log-file':
        options.logFile = args[++i];
        break;
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
    }
  }

  const isSubCommand = options.markActive || options.apply || options.parsePreview;
  if (!isSubCommand && ((!options.prefabPath && !options.prefabDir) || !options.prompt)) {
    printUsage();
    process.exit(1);
  }

  // Only include boolean flags when explicitly set, so config file defaults
  // are not overridden by hardcoded CLI defaults
  return {
    projectPath: resolve(options.projectPath ?? '.'),
    prefabPath: options.prefabPath,
    prefabDir: options.prefabDir,
    prompt: options.prompt ?? '',
    workspaceRoot: resolve(options.workspaceRoot ?? './workspace'),
    apiKey: options.apiKey ?? '',
    apiBaseUrl: options.apiBaseUrl ?? '',
    mock: options.mock,
    autoSelect: options.autoSelect,
    refreshCache: options.refreshCache,
    dryRun: options.dryRun,
    outputJson: options.outputJson,
    targetColor: options.targetColor,
    skipColors: options.skipColors,
    concurrency: options.concurrency,
    comfyui: options.comfyui,
    comfyuiWorkflow: options.comfyuiWorkflow,
    comfyuiNodeMap: options.comfyuiNodeMap,
    bailian: options.bailian,
    creativity: options.creativity,
    previewCount: options.previewCount,
    force: options.force,
    retries: options.retries,
    enableLayoutAdvisor: options.enableLayoutAdvisor,
    markActive: options.markActive,
    version: options.version,
    apply: options.apply,
    parsePreview: options.parsePreview,
    componentConfig: options.componentConfig,
    logLevel: options.logLevel,
    logFile: options.logFile,
  };
}

async function main(): Promise<void> {
  const cliArgs = parseArgs();

  // Load and merge configuration (CLI > env > file > defaults)
  const cwd = process.cwd();
  const { config: opts, source: _source } = loadConfig(cwd, cliArgs as unknown as Record<string, unknown>);

  // Initialize logger early
  initLogger({
    level: opts.logLevel,
    pretty: true,
    logFile: opts.logFile,
    baseContext: { version: '0.1.0' },
  });

  const traceId = generateTraceId();
  const log = getLogger(traceId, { component: 'cli' });

  log.info('Cocos AI Skin started', { traceId, prompt: opts.prompt });

  // Guard: prompt is required for normal processing (not sub-commands)
  const needsPrompt = !opts.markActive && !opts.apply && !opts.parsePreview;
  if (needsPrompt && !opts.prompt) {
    log.error('Prompt is required. Use --prompt <text> to specify style.');
    process.exit(1);
  }
  const prompt = opts.prompt ?? ''; // sub-commands may not need prompt

  // Handle mark-active sub-command
  if (opts.markActive) {
    const versionManager = new VersionManager(resolve(opts.workspaceRoot));
    await versionManager.init();
    const versionId = opts.version ?? 1;
    const ok = versionManager.setActiveVersion(opts.markActive, versionId);
    await versionManager.save();
    if (ok) {
      log.info(`Marked ${opts.markActive} version ${versionId} as active`);
    } else {
      log.error(`Failed: UUID ${opts.markActive} or version ${versionId} not found`);
      process.exit(1);
    }
    return;
  }

  // Handle apply sub-command
  if (opts.apply) {
    await handleApply(opts, log);
    return;
  }

  // Handle parse-preview sub-command
  if (opts.parsePreview) {
    await handleParsePreview(opts, log);
    return;
  }

  log.info(`Prompt: ${prompt}`);
  if (opts.comfyui) log.info('Mode: ComfyUI');
  if (opts.mock) log.info('Mode: MOCK (no real AI calls)');
  if (opts.dryRun) log.info('Dry run: no prefab changes will be written');
  if (opts.autoSelect !== undefined) log.info(`Auto-select: Preview ${opts.autoSelect + 1}`);
  if (opts.refreshCache) log.info('Cache: refresh on load');

  // Resolve API key from env if not provided via CLI/config
  const apiKey = resolveApiKey(opts.apiKey);

  // Initialize shared components
  const assetResolver = new AssetResolver(opts.projectPath);

  if (opts.refreshCache) {
    const { rm } = await import('fs/promises');
    const cachePath = join(opts.projectPath, '.asset-resolver-cache.json');
    try { await rm(cachePath); } catch { /* ignore */ }
  }

  log.info('Loading asset mappings...');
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
      log.info(`Adapter: ${generator.name}`);
    } else if (opts.bailian) {
      const { BailianAdapter } = await import('../generator/adapters/bailian.js');
      generator = new BailianAdapter({
        baseUrl: opts.apiBaseUrl || undefined,
        apiKey: apiKey ?? '',
      });
      await generator.healthCheck();
      log.info(`Adapter: ${generator.name}`);
    } else if (opts.mock) {
      generator = new MockGenerator();
      log.info('Adapter: MockGenerator (local test mode)');
    } else {
      if (!apiKey) {
        throw new FatalError('API key is required. Provide --api-key, or set CCAS_API_KEY / OPENAI_API_KEY environment variable.');
      }
      generator = new Image2Adapter({
        baseUrl: opts.apiBaseUrl,
        apiKey,
      });
      await generator.healthCheck();
      log.info(`Adapter: ${generator.name}`);
    }
    log.info(`Style anchoring: ${generator.supportsStyleAnchoring() ? 'Yes' : 'No'}`);
  } catch (err) {
    log.error('AI health check failed', { error: err instanceof Error ? err.message : String(err) });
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

    log.info(`[${i + 1}/${prefabPaths.length}] Processing: ${prefabPath.replace(opts.projectPath, '')}`);

    const taskLog = log.child({ taskId, prefab: basename(prefabPath) });

    // Determine model type string for style version computation
    let modelType = 'image2';
    if (opts.comfyui) modelType = 'comfyui';
    else if (opts.bailian) modelType = 'bailian';
    else if (opts.mock) modelType = 'mock';

    const result = await processPrefab({
      prefabPath,
      projectPath: opts.projectPath,
      prompt,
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
      apiKey: apiKey ?? '',
      apiBaseUrl: opts.apiBaseUrl,
      enableLayoutAdvisor: opts.enableLayoutAdvisor,
      creativity: opts.creativity,
      previewCount: opts.previewCount,
      componentConfig: cliArgs.componentConfig,
      logger: taskLog,
      model: modelType,
    });

    results.push(result);

    if (result.success) {
      log.info(`Generated ${result.generatedCount}/${result.totalCount} components`);
      log.info(`Diff report: ${result.diffReportPath}`);
      if (result.layoutAdvicePath) {
        log.info(`Layout advice: ${result.layoutAdvicePath}`);
      }
      if (result.warnings && result.warnings.length > 0) {
        for (const w of result.warnings) log.warn(w);
      }
    } else {
      log.error(`Failed: ${result.error}`);
    }
  }

  // Summary
  const successful = results.filter((r) => r.success);
  const totalGenerated = successful.reduce((sum, r) => sum + r.generatedCount, 0);
  const totalComponents = successful.reduce((sum, r) => sum + r.totalCount, 0);

  log.info(`Done! ${successful.length}/${results.length} prefabs processed`);
  log.info(`Total components: ${totalGenerated}/${totalComponents}`);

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
    log.info(`JSON report: ${opts.outputJson}`);
  }
}

async function handleApply(opts: CliOptions, log: ReturnType<typeof getLogger>): Promise<void> {
  const { readFile, copyFile, mkdir } = await import('fs/promises');

  const taskDir = join(opts.workspaceRoot, opts.apply!);
  const taskInfoPath = join(taskDir, 'task-info.json');

  if (!existsSync(taskInfoPath)) {
    throw new FatalError(`Task info not found: ${taskInfoPath}`);
  }

  const taskInfoRaw = await readFile(taskInfoPath, 'utf-8');
  const taskInfo = JSON.parse(taskInfoRaw);

  const {
    prefabPath,
    projectPath,
    prompt,
    model,
    creativity,
    apiBaseUrl,
    styleVersionId,
    generatedAssets,
  } = taskInfo;

  log.info(`Applying task: ${opts.apply}`);
  log.info(`  Prefab: ${prefabPath.replace(projectPath, '')}`);
  log.info(`  Style version: ${styleVersionId}`);

  // Initialize project state
  const projectState = new ProjectStateManager(projectPath);
  await projectState.init();

  // Update active style
  const activeStyle = {
    versionId: styleVersionId,
    promptHash: computePromptHash(prompt),
    model: model ?? 'mock',
    creativity: creativity ?? 5,
    apiBaseUrl: apiBaseUrl ?? '',
    createdAt: new Date().toISOString(),
  };
  projectState.setActiveStyle(activeStyle);

  // If apply-uuids.json exists, filter to only apply selected UUIDs
  const applyUuidsPath = join(opts.workspaceRoot, `${opts.apply}-apply-uuids.json`);
  let applyUuids: string[] | null = null;
  if (existsSync(applyUuidsPath)) {
    try {
      const raw = await readFile(applyUuidsPath, 'utf-8');
      applyUuids = JSON.parse(raw) as string[];
      log.info(`  Filter: applying ${applyUuids.length} selected UUIDs`);
    } catch {
      // ignore parse error, apply all
    }
  }

  let appliedCount = 0;
  for (const asset of generatedAssets) {
    // Skip if not in selected UUIDs
    if (applyUuids && !applyUuids.includes(asset.uuid)) {
      continue;
    }

    const sourceImage = join(taskDir, 'output', asset.relativePath);
    const targetImage = join(projectPath, asset.relativePath);

    if (!existsSync(sourceImage)) {
      log.warn(`  Source image not found: ${asset.relativePath}`);
      continue;
    }

    // Only copy the PNG file, preserve original .meta to keep UUID stable
    await mkdir(dirname(targetImage), { recursive: true });
    await copyFile(sourceImage, targetImage);

    // Record formalization
    projectState.formalizeAsset({
      uuid: asset.uuid,
      versionId: styleVersionId,
      formalizedAt: new Date().toISOString(),
      relativePath: asset.relativePath,
      prefabPath: prefabPath.replace(projectPath, '').replace(/^[/\\]/, ''),
      nodeName: asset.nodeName,
    });

    appliedCount++;
    log.info(`  ✓ ${asset.nodeName} (${asset.relativePath})`);
  }

  await projectState.save();
  log.info(`  Saved formalization records to .cocos-ai-skin/`);
  log.info(`Done! Applied ${appliedCount} assets.`);
}

async function handleParsePreview(opts: CliOptions, log: ReturnType<typeof getLogger>): Promise<void> {
  const { readFile, writeFile } = await import('fs/promises');
  const { relative, resolve } = await import('path');

  const projectPath = opts.projectPath;
  const prefabPath = resolve(projectPath, opts.prefabPath!);

  log.info(`Parsing prefab preview: ${prefabPath.replace(projectPath, '')}`);

  // Parse prefab
  const parser = new PrefabParser();
  const parseResult = await parser.parse(prefabPath);

  // Load asset resolver to resolve image paths
  const assetResolver = new AssetResolver(projectPath);
  await assetResolver.load();

  // Build spriteFrames list (deduplicated by uuid, skip library assets)
  const seenUuids = new Set<string>();
  const spriteFrames = [];
  let librarySkipCount = 0;
  for (const ref of parseResult.spriteFrames) {
    if (seenUuids.has(ref.spriteFrameUuid)) continue;
    seenUuids.add(ref.spriteFrameUuid);

    const sourcePath = assetResolver.resolve(ref.spriteFrameUuid);
    const relativePath = sourcePath
      ? relative(projectPath, sourcePath).replace(/\\/g, '/')
      : '';

    if (relativePath.startsWith('library/')) {
      librarySkipCount++;
      continue;
    }

    spriteFrames.push({
      nodeId: ref.nodeId,
      uuid: ref.spriteFrameUuid,
      nodeName: ref.nodeName,
      componentType: ref.componentType,
      propertyPath: ref.propertyPath,
      relativePath,
      size: ref.size,
      isSliced: ref.isSliced ?? false,
      isHidden: ref.isHidden ?? false,
    });
  }

  // Build layout text
  const layoutText = renderLayoutText(parseResult.layouts.nodes, parseResult.layouts.rootId);

  const output = {
    prefabPath,
    projectPath,
    spriteFrames,
    layouts: parseResult.layouts,
    layoutText,
    totalNodes: parseResult.layouts.nodes.length,
    totalImages: spriteFrames.length,
  };

  if (opts.outputJson) {
    await writeFile(opts.outputJson, JSON.stringify(output, null, 2), 'utf-8');
    log.info(`Preview JSON: ${opts.outputJson}`);
  } else {
    // eslint-disable-next-line no-console
    console.log(JSON.stringify(output));
  }
}

main().catch((err) => {
  // Fallback to console if logger failed
  // eslint-disable-next-line no-console
  console.error('\n❌ Error:', err instanceof Error ? err.message : String(err));
  process.exit(1);
});
