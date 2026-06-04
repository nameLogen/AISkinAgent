import { readFileSync, existsSync } from 'fs';
import { readFile } from 'fs/promises';
import { writeFile } from 'fs/promises';
import { join, basename, dirname, relative } from 'path';
import { createInterface, Interface as ReadlineInterface } from 'readline/promises';
import { stdin, stdout } from 'process';
import { PrefabParser } from '../parser/prefab.js';
import { MetaGenerator } from '../meta/generator.js';
import { PrefabWriter } from '../writer/prefab.js';
import { renderLayoutText } from '../renderer/layout-text.js';
import { LayoutAdvisor } from '../advisor/layout.js';
import { LayoutTransformer } from '../transformer/layout.js';
import { WorkspaceManager } from '../workspace/manager.js';
import { DiffReporter } from '../report/diff.js';
import { VersionManager } from '../workspace/versioning.js';
import { FatalError, RetryableError, PartialError } from '../errors/types.js';
import { ProjectStateManager, computeStyleVersionId } from '../project-state/manager.js';
import { ErrorHandler } from '../errors/handler.js';
import { AssetResolver } from '../resolver/asset.js';
import { ComponentMapRenderer } from '../renderer/map.js';
import { inferTargetHue, shiftHueToward, rgbToHsl } from './color-utils.js';
import type { AISkinGenerator } from '../generator/interface.js';
import type { Logger } from '../logger.js';
import sharp from 'sharp';

export interface ProcessOptions {
  prefabPath: string;
  projectPath: string;
  prompt: string;
  workspace: WorkspaceManager;
  generator: AISkinGenerator;
  assetResolver: AssetResolver;
  autoSelect?: number;
  dryRun: boolean;
  targetColor?: string;
  skipColors?: boolean;
  concurrency?: number;
  forceRegenerate?: boolean;
  retries?: number;
  /** AI API Key，用于布局顾问 */
  apiKey?: string;
  /** AI API 基础 URL */
  apiBaseUrl?: string;
  /** 是否启用布局顾问 */
  enableLayoutAdvisor?: boolean;
  /** 创意自由度 1-10（1=完全保留原形状，10=允许AI自由发挥） */
  creativity?: number;
  /** 预览图数量（0=跳过预览，直接生成组件；默认4） */
  previewCount?: number;
  /** 结构化日志器 */
  logger?: Logger;
  /** 模型类型，用于风格版本计算 */
  model?: string;
  /** 组件独立配置文件路径（JSON） */
  componentConfig?: string;
}

export interface ProcessResult {
  prefabPath: string;
  success: boolean;
  generatedCount: number;
  totalCount: number;
  workspaceDir: string;
  diffReportPath: string;
  error?: string;
  warnings?: string[];
  /** 布局调整建议（如果有） */
  layoutAdvicePath?: string;
  /** 当前风格版本 ID */
  styleVersionId?: string;
  /** 本次跳过的 UUID 列表（项目级正式化缓存命中） */
  skippedUuids?: string[];
}

async function promptSelection(rl: ReadlineInterface, message: string, max: number): Promise<number> {
  while (true) {
    const answer = await rl.question(`${message} (1-${max}): `);
    const num = parseInt(answer.trim(), 10);
    if (!isNaN(num) && num >= 1 && num <= max) {
      return num - 1;
    }
    console.log('   Invalid input, try again.');
  }
}

export async function processPrefab(options: ProcessOptions): Promise<ProcessResult> {
  const { prefabPath, projectPath, prompt, workspace, generator, assetResolver, autoSelect, dryRun, skipColors, concurrency, creativity, componentConfig } = options;
  const noopLogger: Logger = { trace: () => {}, debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, fatal: () => {}, child: () => noopLogger };
  const log = options.logger ?? noopLogger;

  const errorHandler = new ErrorHandler({
    onFatal: async (err) => {
      log.error(`Fatal error: ${err.message}`, { context: err.context });
    },
    onPartial: async (err) => {
      log.warn(`Partial error: ${err.componentName ?? 'unknown'}: ${err.message}`);
    },
    onRetryable: async (err, attempt) => {
      log.info(`Retryable error (attempt ${attempt}/${err.maxRetries}): ${err.message}`);
    },
  });

  const parser = new PrefabParser();
  const metaGen = new MetaGenerator();
  const writer = new PrefabWriter();
  const mapRenderer = new ComponentMapRenderer();

  try {
    // 1. Parse prefab
    const parseResult = await parser.parse(prefabPath);

    // 1.5. Extract layout text for advisor
    const layoutText = renderLayoutText(parseResult.layouts.nodes, parseResult.layouts.rootId);
    const layoutTextPath = join(workspace.getTaskDir(), 'layout.txt');
    await (await import('fs/promises')).writeFile(layoutTextPath, layoutText, 'utf-8');

    // 2. Render component map
    const componentMapPath = join(workspace.getTaskDir(), 'component-map.png');
    await mapRenderer.render({
      refs: parseResult.spriteFrames,
      assetResolver,
      outputPath: componentMapPath,
      layouts: parseResult.layouts.nodes,
    });

    // 3. Generate style previews (optional)
    const previewCount = typeof options.previewCount === 'number' ? options.previewCount : 0;
    let selectedPreviewBuffer: Buffer | undefined;

    if (previewCount > 0) {
      const componentMapImage = readFileSync(componentMapPath);
      const previews = await errorHandler.handle(() =>
        generator.generatePreview(componentMapImage, {
          prompt,
          count: previewCount,
          width: 1024,
          height: 1024,
        })
      );

      const previewPaths: string[] = [];
      const { writeFile } = await import('fs/promises');
      for (let i = 0; i < previews.length; i++) {
        const path = join(workspace.getTaskDir(), `preview-${i + 1}.png`);
        await writeFile(path, previews[i]);
        previewPaths.push(path);
      }

      // 4. Select preview
      let selectedIndex: number;
      if (autoSelect !== undefined) {
        selectedIndex = autoSelect;
        if (selectedIndex < 0 || selectedIndex >= previewCount) {
          throw new FatalError(`Invalid auto-select value: ${selectedIndex + 1}, must be 1-${previewCount}`);
        }
      } else {
        const rl = createInterface({ input: stdin, output: stdout });
        selectedIndex = await promptSelection(rl, 'Enter preview number', previewCount);
        rl.close();
      }
      const selectedPreviewPath = previewPaths[selectedIndex];
      selectedPreviewBuffer = readFileSync(selectedPreviewPath);
    }

    // 4.5. Layout Advisor: get layout adjustment suggestions
    let layoutPatches: Map<string, import('../transformer/layout.js').LayoutPatch> | undefined;
    let layoutAdviceResult: import('../advisor/layout.js').LayoutAdvice | undefined;
    let layoutAdvicePath: string | undefined;

    if (options.enableLayoutAdvisor && options.apiKey) {
      try {
        log.info('🤖 Consulting layout advisor...');
        const advisor = new LayoutAdvisor({
          apiKey: options.apiKey,
          baseUrl: options.apiBaseUrl,
        });

        const advice = await errorHandler.handle(() =>
          advisor.getAdvice({
            prompt: options.prompt,
            layoutText,
          })
        );

        layoutAdviceResult = advice;

        if (advice.adjustments.length > 0) {
          const transformer = new LayoutTransformer();
          layoutPatches = transformer.transform(parseResult.layouts.nodes, advice);

          log.info(`📐 Layout adjustments: ${advice.adjustments.length} nodes`);
          for (const adj of advice.adjustments) {
            const detail = adj.action === 'resize'
              ? `→ ${adj.width}x${adj.height}`
              : adj.action === 'offset'
              ? `→ offset(${adj.x}, ${adj.y})`
              : adj.action === 'reposition'
              ? `→ ${adj.target}`
              : `→ scale(${adj.scaleX}, ${adj.scaleY})`;
            log.debug(`  • ${adj.nodeName}: ${adj.action} ${detail}`);
          }
        } else {
          log.info('📐 No layout adjustments suggested');
        }

        // Save advice to workspace for review
        layoutAdvicePath = join(workspace.getTaskDir(), 'layout-advice.json');
        await (await import('fs/promises')).writeFile(
          layoutAdvicePath,
          JSON.stringify(advice, null, 2),
          'utf-8'
        );
      } catch (err) {
        log.warn(`Layout advisor failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    // 5. Generate component skins with versioning
    const { copyFile, mkdir } = await import('fs/promises');
    const pLimit = (await import('p-limit')).default;
    const limit = pLimit(concurrency ?? 4);

    const generatedAssets: Array<{
      ref: (typeof parseResult.spriteFrames)[0];
      newImagePath: string;
      newMetaPath: string;
      prompt?: string;
      creativity?: number;
      oldSize?: { width: number; height: number };
      newSize?: { width: number; height: number };
    }> = [];

    const originalsDir = join(workspace.getTaskDir(), 'originals');
    await mkdir(originalsDir, { recursive: true });

    // Deduplicate by spriteFrameUuid and filter library assets (engine built-in)
    const uniqueUuids = new Map<string, typeof parseResult.spriteFrames[0]>();
    let librarySkipCount = 0;
    for (const ref of parseResult.spriteFrames) {
      const sourcePath = assetResolver.resolve(ref.spriteFrameUuid);
      if (sourcePath) {
        const rel = relative(projectPath, sourcePath);
        if (rel.startsWith('library/') || rel.startsWith('library\\')) {
          librarySkipCount++;
          continue;
        }
      }
      if (!uniqueUuids.has(ref.spriteFrameUuid)) {
        uniqueUuids.set(ref.spriteFrameUuid, ref);
      }
    }
    if (librarySkipCount > 0) {
      log.info(`  Skipped ${librarySkipCount} library assets (engine built-in)`);
    }

    // Initialize project-level state manager
    const projectState = new ProjectStateManager(projectPath);
    await projectState.init();

    // Compute current style version for skip detection
    const modelType = options.model ?? 'mock';
    const currentStyleId = computeStyleVersionId(
      prompt,
      modelType,
      creativity ?? 5,
      options.apiBaseUrl ?? ''
    );
    log.info(`Style version: ${currentStyleId} (model=${modelType}, creativity=${creativity ?? 5})`);

    // Initialize version manager (global across tasks)
    const versionManager = new VersionManager(workspace.getWorkspaceRoot());
    await versionManager.init();

    const uuidToGenerated = new Map<string, { newImagePath: string; newMetaPath: string; skipped?: boolean; versionId?: number; failed?: boolean; projectSkipped?: boolean; formalizedMismatch?: boolean; prompt?: string; creativity?: number; oldSize?: { width: number; height: number }; newSize?: { width: number; height: number } }>();
    const versionInfo = new Map<string, { skipped: boolean; versionId?: number; failed?: boolean; error?: string; retries?: number; projectSkipped?: boolean; formalizedMismatch?: boolean }>();
    const warnings: string[] = [];
    const skippedUuids: string[] = [];

    const { forceRegenerate } = options;
    const MAX_RETRIES = Math.max(0, options.retries ?? 2);

    // Load per-component config if provided
    let componentConfigMap = new Map<string, { prompt?: string; creativity?: number; newSize?: string; forceRegenerate?: boolean; skip?: boolean }>();
    if (componentConfig && existsSync(componentConfig)) {
      try {
        const configRaw = await readFile(componentConfig, 'utf-8');
        const configJson = JSON.parse(configRaw);
        if (configJson.components && Array.isArray(configJson.components)) {
          for (const c of configJson.components) {
            if (c.uuid) {
              componentConfigMap.set(c.uuid, {
                prompt: c.prompt,
                creativity: c.creativity !== undefined ? Number(c.creativity) : undefined,
                newSize: c.newSize,
                forceRegenerate: c.forceRegenerate === true,
                skip: c.skip === true,
              });
            }
          }
        }
        log.info(`Loaded component config: ${componentConfigMap.size} components`);
      } catch (err) {
        log.warn(`Failed to load component config: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const generateTasks = Array.from(uniqueUuids.entries()).map(([uuid, ref]) =>
      limit(async () => {
        try {
          const compCfg = componentConfigMap.get(uuid);
          if (compCfg?.skip) {
            log.info(`⏭️ Skipped ${ref.nodeName} (not selected in GUI)`);
            return null;
          }
          let componentPrompt = compCfg?.prompt?.trim() || prompt;
          let compCreativity = compCfg?.creativity ?? creativity;
          let finalImage: Buffer | null = null;

          const sourcePath = assetResolver.resolve(uuid);
          if (!sourcePath) {
            warnings.push(`Unresolved spriteFrame: ${ref.nodeName} (${ref.componentType}.${ref.propertyPath}) → UUID ${uuid.slice(0, 8)}...`);
            return null;
          }

          // Compute output path preserving original directory structure
          const relativePath = relative(projectPath, sourcePath).replace(/\\/g, '/');
          const outputImagePath = join(workspace.getOutputDir(), relativePath);
          const outputMetaPath = outputImagePath + '.meta';
          await mkdir(dirname(outputImagePath), { recursive: true });

          let skipped = false;
          let projectSkipped = false;
          let formalizedMismatch = false;
          let versionId: number | undefined;

          // 1. Check project-level formalization (highest priority skip)
          const formalizedAsset = projectState.getFormalizedAsset(uuid);
          const compForceRegenerate = compCfg?.forceRegenerate ?? false;
          if (!forceRegenerate && !compForceRegenerate && formalizedAsset) {
            const projectImagePath = join(projectPath, formalizedAsset.relativePath);
            const projectMetaPath = projectImagePath + '.meta';
            if (existsSync(projectImagePath)) {
              await copyFile(projectImagePath, outputImagePath);
            } else {
              await copyFile(sourcePath, outputImagePath);
            }
            if (existsSync(projectMetaPath)) {
              await copyFile(projectMetaPath, outputMetaPath);
            } else {
              await metaGen.generatePlain({
                outputPath: outputMetaPath,
                borders: ref.isSliced ? { top: 10, bottom: 10, left: 10, right: 10 } : undefined,
              });
            }
            skipped = true;
            projectSkipped = true;
            skippedUuids.push(uuid);

            if (formalizedAsset.versionId !== currentStyleId) {
              formalizedMismatch = true;
              log.info(`⏭️ Skipped ${ref.nodeName} (formalized, ⚠️ style mismatch: ${formalizedAsset.versionId.slice(0, 8)} vs ${currentStyleId.slice(0, 8)})`);
            } else {
              log.info(`⏭️ Skipped ${ref.nodeName} (formalized, style match)`);
            }
          }
          // 2. Check workspace-level active version (secondary skip)
          else if (!forceRegenerate && versionManager.hasActiveVersion(uuid)) {
            const activePaths = versionManager.getActiveVersionPath(uuid)!;
            await copyFile(activePaths.imagePath, outputImagePath);
            await copyFile(activePaths.metaPath, outputMetaPath);
            skipped = true;
            versionId = versionManager.getRecord(uuid)?.activeVersionId ?? undefined;
            log.info(`⏭️ Skipped ${ref.nodeName} (workspace cache, v${versionId})`);
            log.info(`   UUID: ${uuid}`);
            log.info(`   Source: ${sourcePath}`);
            log.info(`   Active path: ${activePaths.imagePath}`);
          } else {
            // Generate new version with retry + fallback
            const sourceImage = readFileSync(sourcePath);

            if (ref.isSliced) {
              componentPrompt += ' (preserve 9-slice borders, keep edge/corner regions intact for stretching)';
            }

            // Parse custom size from component config
            let genWidth = ref.size?.width ?? 256;
            let genHeight = ref.size?.height ?? 256;
            if (compCfg?.newSize) {
              const sizeParts = compCfg.newSize.split(/[x×]/i).map(Number);
              if (sizeParts.length >= 2 && !isNaN(sizeParts[0]) && sizeParts[0] > 0 && !isNaN(sizeParts[1]) && sizeParts[1] > 0) {
                genWidth = sizeParts[0];
                genHeight = sizeParts[1];
              }
            }

            finalImage = null;
            let lastError: Error | null = null;
            let retriesDone = 0;

            log.info(`🎨 Generating: ${ref.nodeName} (${ref.componentType})`);
            log.info(`   UUID: ${uuid}`);
            log.info(`   Source: ${sourcePath}`);
            log.info(`   Prompt: ${componentPrompt}`);
            log.info(`   Creativity: ${compCreativity}`);
            log.info(`   Size: ${genWidth}x${genHeight} (original: ${ref.size?.width ?? '?'}x${ref.size?.height ?? '?'})`);
            if (compCfg?.newSize) {
              log.info(`   Custom size override: ${compCfg.newSize}`);
            }

            for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
              try {
                const newImage = await generator.generateComponent({
                  sourceImage,
                  referenceImage: selectedPreviewBuffer,
                  prompt: componentPrompt,
                  width: genWidth,
                  height: genHeight,
                  creativity: compCreativity,
                });

                log.info(`   ✅ Generated successfully (${newImage.length} bytes)`);

                // Scale generated image back to original dimensions if AI returned a different size
                finalImage = newImage;
                try {
                  finalImage = await restoreAlphaChannel(sourceImage, newImage, creativity);
                } catch {
                  // If alpha restoration fails, use resized generated image
                  try {
                    const sourceMeta = await sharp(sourceImage).metadata();
                    const generatedMeta = await sharp(newImage).metadata();
                    if (
                      sourceMeta.width && sourceMeta.height &&
                      generatedMeta.width && generatedMeta.height &&
                      (generatedMeta.width !== sourceMeta.width || generatedMeta.height !== sourceMeta.height)
                    ) {
                      finalImage = await sharp(newImage)
                        .resize(sourceMeta.width, sourceMeta.height, { fit: 'fill' })
                        .png()
                        .toBuffer();
                    }
                  } catch {
                    // use original generated image
                  }
                }

                break; // Success
              } catch (err) {
                lastError = err instanceof Error ? err : new Error(String(err));
                retriesDone = attempt + 1;
                if (attempt < MAX_RETRIES) {
                  const delay = 1000 * Math.pow(2, attempt);
                  log.info(`⏳ Retry ${attempt + 1}/${MAX_RETRIES} for ${ref.nodeName} after ${delay}ms...`);
                  await new Promise(r => setTimeout(r, delay));
                }
              }
            }

            if (finalImage) {
              await writeFile(outputImagePath, finalImage);
              log.info(`   💾 Saved to: ${outputImagePath}`);

              const sourceMetaPath = assetResolver.getMetaPath(uuid);
              if (sourceMetaPath && existsSync(sourceMetaPath)) {
                const metaInfo = await assetResolver.getSpriteFrameMetaInfo(uuid);
                await metaGen.cloneFromSource({
                  sourceMetaPath,
                  outputPath: outputMetaPath,
                  newAssetUuid: metaGen.generateCocosUuid(),
                  borders: metaInfo ? {
                    top: metaInfo.borderTop,
                    bottom: metaInfo.borderBottom,
                    left: metaInfo.borderLeft,
                    right: metaInfo.borderRight,
                  } : undefined,
                });
              } else {
                await metaGen.generatePlain({
                  outputPath: outputMetaPath,
                  borders: ref.isSliced ? { top: 10, bottom: 10, left: 10, right: 10 } : undefined,
                });
              }

              const metaBuffer = readFileSync(outputMetaPath);
              const taskIdStr = workspace.getTaskDir().split(/[/]/).pop()!;
              const vInfo = await versionManager.createVersion(uuid, relativePath, finalImage, metaBuffer, prompt, taskIdStr);
              versionId = vInfo.id;
            } else {
              log.error(`   ❌ Generation failed after ${MAX_RETRIES} retries: ${lastError?.message}`);
              // Fallback: copy original image to output
              await copyFile(sourcePath, outputImagePath);
              const sourceMetaPath = assetResolver.getMetaPath(uuid);
              if (sourceMetaPath && existsSync(sourceMetaPath)) {
                await copyFile(sourceMetaPath, outputMetaPath);
              } else {
                await metaGen.generatePlain({
                  outputPath: outputMetaPath,
                  borders: ref.isSliced ? { top: 10, bottom: 10, left: 10, right: 10 } : undefined,
                });
              }
              warnings.push(`Failed to generate ${ref.nodeName} after ${retriesDone} attempts, using original image as fallback. Error: ${lastError?.message}`);
              versionInfo.set(uuid, { skipped: false, failed: true, error: lastError?.message, retries: retriesDone });
            }
          }

          // Backup original image preserving path structure
          const originalDest = join(originalsDir, relativePath);
          await mkdir(dirname(originalDest), { recursive: true });
          await copyFile(sourcePath, originalDest);

          // Read generated image size
          let newSize = { width: ref.size?.width ?? 256, height: ref.size?.height ?? 256 };
          if (finalImage) {
            try {
              const genMeta = await sharp(finalImage).metadata();
              newSize = { width: genMeta.width ?? newSize.width, height: genMeta.height ?? newSize.height };
            } catch {
              // use default
            }
          }

          uuidToGenerated.set(uuid, { 
            newImagePath: outputImagePath, 
            newMetaPath: outputMetaPath, 
            skipped, 
            versionId, 
            projectSkipped, 
            formalizedMismatch,
            prompt: componentPrompt,
            creativity: compCreativity ?? 5,
            oldSize: { width: ref.size?.width ?? 256, height: ref.size?.height ?? 256 },
            newSize,
          });
          versionInfo.set(uuid, { skipped, versionId, projectSkipped, formalizedMismatch });

          return { uuid, newImagePath: outputImagePath, newMetaPath: outputMetaPath, prompt: componentPrompt, creativity: compCreativity ?? 5, oldSize: { width: ref.size?.width ?? 256, height: ref.size?.height ?? 256 }, newSize };
        } catch (err) {
          warnings.push(`Failed to generate ${ref.nodeName}: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      })
    );

    const genResults = await Promise.all(generateTasks);
    for (const result of genResults) {
      if (result) uuidToGenerated.set(result.uuid, { 
        newImagePath: result.newImagePath, 
        newMetaPath: result.newMetaPath,
        prompt: result.prompt,
        creativity: result.creativity,
        oldSize: result.oldSize,
        newSize: result.newSize,
      });
    }

    // Save version manifest
    await versionManager.save();

    // Map each ref to its generated asset (reusing duplicates)
    const tasks = parseResult.spriteFrames.map((ref) => {
      const generated = uuidToGenerated.get(ref.spriteFrameUuid);
      if (!generated) return null;
      return { 
        ref, 
        newImagePath: generated.newImagePath, 
        newMetaPath: generated.newMetaPath,
        prompt: generated.prompt,
        creativity: generated.creativity,
        oldSize: generated.oldSize,
        newSize: generated.newSize,
      };
    });

    const results = await Promise.all(tasks);
    for (const result of results) {
      if (result) generatedAssets.push(result);
    }

    // 6. Build color mapping (for cc.Button COLOR transition mode and node colors)
    const colorMapping = new Map<string, { r: number; g: number; b: number; a: number }>();
    let targetHue = skipColors ? undefined : inferTargetHue(prompt);

    // Override with manually specified target color
    if (options.targetColor) {
      const hex = options.targetColor.replace('#', '');
      if (hex.length === 6) {
        const r = parseInt(hex.substring(0, 2), 16);
        const g = parseInt(hex.substring(2, 4), 16);
        const b = parseInt(hex.substring(4, 6), 16);
        targetHue = rgbToHsl(r, g, b);
      }
    }

    if (targetHue) {
      for (const colorRef of parseResult.colors) {
        const shifted = shiftHueToward(colorRef.color, targetHue, 0.6);
        const key = `${colorRef.nodeId}:${colorRef.propertyPath}`;
        colorMapping.set(key, { ...shifted, a: colorRef.color.a });
        // Also set node-level mapping for cc.Node._color
        if (colorRef.propertyPath === '_color') {
          colorMapping.set(colorRef.nodeId, { ...shifted, a: colorRef.color.a });
        }
      }
      log.info(`🎨 Color shift applied: ${colorMapping.size} colors → target hue ${Math.round(targetHue.h)}°`);
    }

    // 7. Generate diff report
    const diffReporter = new DiffReporter();
    const diffReportPath = join(workspace.getTaskDir(), 'diff-report.html');
    const assetInfo = new Map<string, { prompt: string; creativity: number; oldSize?: { width: number; height: number }; newSize?: { width: number; height: number } }>();
    for (const asset of generatedAssets) {
      if (asset.prompt) {
        assetInfo.set(asset.ref.spriteFrameUuid, {
          prompt: asset.prompt,
          creativity: asset.creativity ?? (creativity ?? 5),
          oldSize: asset.oldSize,
          newSize: asset.newSize,
        });
      }
    }
    await diffReporter.generate({
      refs: parseResult.spriteFrames,
      originalDir: originalsDir,
      generatedDir: workspace.getOutputDir(),
      outputPath: diffReportPath,
      taskId: workspace.getTaskDir().split(/[\\/]/).pop()!,
      fileNameResolver: (ref) => {
        const sourcePath = assetResolver.resolve(ref.spriteFrameUuid);
        if (sourcePath) {
          return relative(projectPath, sourcePath).replace(/\.png$/i, '').replace(/\\/g, '/');
        }
        const propSuffix = ref.propertyPath.replace(/^_N\$/, '').replace(/^_/, '');
        return `${ref.nodeName || 'component'}_${ref.nodeId}_${propSuffix}`;
      },
      colorMapping,
      prompt,
      versionInfo,
      assetInfo,
      projectState,
      styleVersionId: currentStyleId,
      localFormalizedUuids: Object.keys(projectState['state']?.formalizedAssets ?? {}),
    });

    // 8. Write prefab
    if (!dryRun && generatedAssets.length > 0) {
      const spriteMapping = new Map<string, string>();
      for (const asset of generatedAssets) {
        const metaContent = JSON.parse(readFileSync(asset.newMetaPath, 'utf-8'));
        spriteMapping.set(asset.ref.spriteFrameUuid, metaContent.uuid);
      }

      const backupPath = join(workspace.getTaskDir(), basename(prefabPath) + '.backup');
      await copyFile(prefabPath, backupPath);

      // Register rollback: restore original prefab if fatal error occurs after write
      errorHandler.registerRollback({
        description: 'Restore original prefab from backup',
        execute: async () => {
          if (existsSync(backupPath)) {
            await copyFile(backupPath, prefabPath);
            log.info('🔄 Rolled back prefab to original');
          }
        },
      });

      await writer.write({ parseResult, spriteMapping, colorMapping, layoutPatches, outputPath: prefabPath });
      log.info(`✏️ Prefab written: ${prefabPath.replace(projectPath, '')}`);
      if (layoutPatches && layoutPatches.size > 0) {
        log.info(`📐 Layout patches applied: ${layoutPatches.size} nodes`);
      }
    } else if (dryRun && generatedAssets.length > 0) {
      log.info('📝 Dry run — prefab NOT modified (see diff report for preview)');
    }

    // Collect additional status info for frontend diff rendering
    const failedUuids: string[] = [];
    const mismatchUuids: string[] = [];
    for (const [uuid, v] of versionInfo.entries()) {
      if (v.failed) failedUuids.push(uuid);
      if (v.formalizedMismatch) mismatchUuids.push(uuid);
    }

    // Write task info for potential later apply
    const taskInfoPath = join(workspace.getTaskDir(), 'task-info.json');
    const taskInfo = {
      prefabPath,
      projectPath,
      prompt,
      model: modelType,
      creativity: creativity ?? 5,
      apiBaseUrl: options.apiBaseUrl ?? '',
      styleVersionId: currentStyleId,
      generatedAssets: generatedAssets.map((a) => ({
        uuid: a.ref.spriteFrameUuid,
        relativePath: relative(projectPath, assetResolver.resolve(a.ref.spriteFrameUuid) ?? a.newImagePath).replace(/\\/g, '/'),
        nodeName: a.ref.nodeName,
        newImagePath: a.newImagePath,
        newMetaPath: a.newMetaPath,
        prompt: a.prompt,
        creativity: a.creativity,
        oldSize: a.oldSize,
        newSize: a.newSize,
      })),
      spriteFrames: parseResult.spriteFrames.map((ref) => ({
        uuid: ref.spriteFrameUuid,
        nodeName: ref.nodeName,
        nodeId: ref.nodeId,
        componentType: ref.componentType,
        propertyPath: ref.propertyPath,
        isSliced: ref.isSliced ?? false,
        isHidden: ref.isHidden ?? false,
        size: ref.size,
      })),
      skippedUuids,
      failedUuids,
      mismatchUuids,
      cachedUuids: Array.from(versionInfo.entries()).filter(([_, v]) => v.skipped && !v.projectSkipped).map(([uuid]) => uuid),
      versionInfo: Object.fromEntries(
        Array.from(versionInfo.entries()).map(([uuid, v]) => [
          uuid,
          {
            skipped: v.skipped,
            versionId: v.versionId,
            failed: v.failed,
            projectSkipped: v.projectSkipped,
            formalizedMismatch: v.formalizedMismatch,
          },
        ])
      ),
      originalsDir: originalsDir.replace(/\\/g, '/'),
      dryRun,
    };
    await (await import('fs/promises')).writeFile(taskInfoPath, JSON.stringify(taskInfo, null, 2), 'utf-8');

    if (warnings.length > 0) {
      for (const w of warnings) log.warn(w);
    }

    return {
      prefabPath,
      success: true,
      generatedCount: generatedAssets.length,
      totalCount: parseResult.spriteFrames.length,
      workspaceDir: workspace.getTaskDir(),
      diffReportPath,
      warnings: warnings.length > 0 ? warnings : undefined,
      layoutAdvicePath,
      styleVersionId: currentStyleId,
      skippedUuids: skippedUuids.length > 0 ? skippedUuids : undefined,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error(`Process failed: ${message}`);

    // Report any partial errors collected by ErrorHandler
    const partialErrors = errorHandler.getPartialErrors();
    if (partialErrors.length > 0) {
      for (const pe of partialErrors) {
        log.warn(`Partial failure: ${pe.componentName ?? 'unknown'} - ${pe.message}`);
      }
    }

    return {
      prefabPath,
      success: false,
      generatedCount: 0,
      totalCount: 0,
      workspaceDir: workspace.getTaskDir(),
      diffReportPath: '',
      error: message,
    };
  }
}

/**
 * 恢复生成图片的透明通道
 *
 * AI 图生图模型（如 wan2.7-image-pro）输出的是不透明 RGB 图片。
 * 此函数根据 creativity 参数选择不同的透明度恢复策略：
 *
 * 1-3 (Preserve):  完全使用原始 alpha 作为硬 mask，形状完全不变
 * 4-7 (Smart):     智能背景去除——自动检测背景色并去除，允许 AI 改变形状
 * 8-10 (Free):     不做处理，直接输出 AI 原图
 *
 * @param creativity 1-10，创意自由度
 */
async function restoreAlphaChannel(sourceImage: Buffer, generatedImage: Buffer, creativity?: number): Promise<Buffer> {
  const creativityLevel = Math.max(1, Math.min(10, creativity ?? 5));

  // 模式 8-10: 完全自由，不做任何 alpha 处理
  if (creativityLevel >= 8) {
    const genMeta = await sharp(generatedImage).metadata();
    const sourceMeta = await sharp(sourceImage).metadata();
    const width = sourceMeta.width ?? genMeta.width ?? 256;
    const height = sourceMeta.height ?? genMeta.height ?? 256;
    // 只需确保尺寸一致
    if (genMeta.width !== width || genMeta.height !== height) {
      return await sharp(generatedImage)
        .resize(width, height, { fit: 'fill' })
        .png()
        .toBuffer();
    }
    return generatedImage;
  }

  // 模式 1-3: 完全保留原始形状（硬 alpha mask）
  if (creativityLevel <= 3) {
    return restoreAlphaHard(sourceImage, generatedImage);
  }

  // 模式 4-7: 智能背景去除（允许 AI 在范围内自由发挥）
  return restoreAlphaSmart(sourceImage, generatedImage, creativityLevel);
}

/** 硬 alpha mask：完全用原始图的 alpha 通道 */
async function restoreAlphaHard(sourceImage: Buffer, generatedImage: Buffer): Promise<Buffer> {
  const sourceMeta = await sharp(sourceImage).metadata();
  const genMeta = await sharp(generatedImage).metadata();
  const width = sourceMeta.width ?? genMeta.width ?? 256;
  const height = sourceMeta.height ?? genMeta.height ?? 256;

  let resizedGenerated = generatedImage;
  if (genMeta.width !== width || genMeta.height !== height) {
    resizedGenerated = await sharp(generatedImage).resize(width, height, { fit: 'fill' }).toBuffer();
  }

  const sourceRaw = await sharp(sourceImage).resize(width, height, { fit: 'fill' }).raw().ensureAlpha().toBuffer({ resolveWithObject: true });
  const genRaw = await sharp(resizedGenerated).raw().ensureAlpha().toBuffer({ resolveWithObject: true });

  const pixelCount = width * height;
  const output = Buffer.alloc(pixelCount * 4);
  for (let i = 0; i < pixelCount; i++) {
    const idx = i * 4;
    output[idx + 0] = genRaw.data[idx + 0];
    output[idx + 1] = genRaw.data[idx + 1];
    output[idx + 2] = genRaw.data[idx + 2];
    output[idx + 3] = sourceRaw.data[idx + 3];
  }

  return sharp(output, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/**
 * 智能背景去除（基于原图 alpha，允许 AI 在空白区域自由发挥）
 *
 * 核心策略：
 * 1. 用原图 alpha 保护主体（不会误抠）
 * 2. 在原图 alpha=0 的区域采样背景色（确保采到的是真背景）
 * 3. 原图 alpha=0 的像素中，颜色明显不是背景的 → AI 新生成的装饰，保留
 * 4. 边缘用 smoothstep 做自然过渡（不用 blur，避免条纹 artifact）
 */
async function restoreAlphaSmart(sourceImage: Buffer, generatedImage: Buffer, creativityLevel: number): Promise<Buffer> {
  const sourceMeta = await sharp(sourceImage).metadata();
  const genMeta = await sharp(generatedImage).metadata();
  const width = sourceMeta.width ?? genMeta.width ?? 256;
  const height = sourceMeta.height ?? genMeta.height ?? 256;

  // 确保尺寸一致
  let resizedGenerated = generatedImage;
  if (genMeta.width !== width || genMeta.height !== height) {
    resizedGenerated = await sharp(generatedImage).resize(width, height, { fit: 'fill' }).toBuffer();
  }

  // 提取原图 alpha + 生成图 RGBA
  const sourceRaw = await sharp(sourceImage).resize(width, height, { fit: 'fill' }).raw().ensureAlpha().toBuffer({ resolveWithObject: true });
  const genRaw = await sharp(resizedGenerated).raw().ensureAlpha().toBuffer({ resolveWithObject: true });
  const sData = sourceRaw.data;
  const gData = genRaw.data;

  // 1. 在原图 alpha=0 的区域采样背景色（中位数，鲁棒）
  const bgSamples: Array<[number, number, number]> = [];
  for (let i = 0; i < width * height; i++) {
    if (sData[i * 4 + 3] === 0) {
      bgSamples.push([gData[i * 4], gData[i * 4 + 1], gData[i * 4 + 2]]);
    }
  }

  let bgR: number, bgG: number, bgB: number;
  if (bgSamples.length >= 5) {
    bgR = median(bgSamples.map(s => s[0]));
    bgG = median(bgSamples.map(s => s[1]));
    bgB = median(bgSamples.map(s => s[2]));
  } else {
    // 原图没有透明像素，fallback 到边缘采样
    const edgeSamples: Array<[number, number, number]> = [];
    for (let x = 0; x < width; x++) {
      edgeSamples.push([gData[x * 4], gData[x * 4 + 1], gData[x * 4 + 2]]);
      edgeSamples.push([gData[((height - 1) * width + x) * 4], gData[((height - 1) * width + x) * 4 + 1], gData[((height - 1) * width + x) * 4 + 2]]);
    }
    for (let y = 0; y < height; y++) {
      edgeSamples.push([gData[(y * width) * 4], gData[(y * width) * 4 + 1], gData[(y * width) * 4 + 2]]);
      edgeSamples.push([gData[(y * width + width - 1) * 4], gData[(y * width + width - 1) * 4 + 1], gData[(y * width + width - 1) * 4 + 2]]);
    }
    bgR = median(edgeSamples.map(s => s[0]));
    bgG = median(edgeSamples.map(s => s[1]));
    bgB = median(edgeSamples.map(s => s[2]));
  }

  // 2. 参数
  // creativity 4: 保守，threshold=25，只保留明显的新内容
  // creativity 7: 激进，threshold=60，保留更多新内容
  const threshold = 25 + (creativityLevel - 4) * 12;   // 25 ~ 61

  // 3. 构建 alpha mask
  const output = Buffer.alloc(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    const r = gData[idx], g = gData[idx + 1], b = gData[idx + 2];
    const sourceAlpha = sData[idx + 3];

    output[idx] = r;
    output[idx + 1] = g;
    output[idx + 2] = b;

    if (sourceAlpha > 0) {
      // 原图有内容 → 保留（但用原图 alpha 做边缘过渡，更自然）
      output[idx + 3] = sourceAlpha;
    } else {
      // 原图透明 → 检查是否是 AI 新生成的内容
      const dist = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
      if (dist < threshold) {
        // 接近背景色 → 背景残留，透明
        const t = dist / threshold;
        const smooth = t * t * (3 - 2 * t);
        output[idx + 3] = Math.round(smooth * 100); // 最多保留少量 alpha，避免硬边
      } else {
        // AI 在空白区域生成了新内容 → 根据 creativity 保留
        // creativity 4: 只保留明显不同的（alpha 较低）
        // creativity 7: 保留更多（alpha 较高）
        const t = Math.min(1, (dist - threshold) / threshold);
        const maxAlpha = Math.round(((creativityLevel - 4) / 3) * 255);
        output[idx + 3] = Math.round(t * maxAlpha);
      }
    }
  }

  return sharp(output, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

function median(arr: number[]): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}
