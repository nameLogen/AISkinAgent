import { readFileSync, existsSync } from 'fs';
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
import { FatalError } from '../errors/types.js';
import { Image2Adapter } from '../generator/adapters/image2.js';
import { MockGenerator } from '../generator/adapters/mock.js';
import { AssetResolver } from '../resolver/asset.js';
import { ComponentMapRenderer } from '../renderer/map.js';
import { inferTargetHue, shiftHueToward, rgbToHsl } from './color-utils.js';
import type { AISkinGenerator } from '../generator/interface.js';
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
  const { prefabPath, projectPath, prompt, workspace, generator, assetResolver, autoSelect, dryRun, skipColors, concurrency } = options;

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
    });

    // 3. Generate style previews
    const previewCount = 4;
    const componentMapImage = readFileSync(componentMapPath);
    const previews = await generator.generatePreview(componentMapImage, {
      prompt,
      count: previewCount,
      width: 1024,
      height: 1024,
    });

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
    const selectedPreviewBuffer = readFileSync(selectedPreviewPath);

    // 4.5. Layout Advisor: get layout adjustment suggestions
    let layoutPatches: Map<string, import('../transformer/layout.js').LayoutPatch> | undefined;
    let layoutAdviceResult: import('../advisor/layout.js').LayoutAdvice | undefined;
    let layoutAdvicePath: string | undefined;

    if (options.enableLayoutAdvisor && options.apiKey) {
      try {
        console.log('   🤖 Consulting layout advisor...');
        const advisor = new LayoutAdvisor({
          apiKey: options.apiKey,
          baseUrl: options.apiBaseUrl,
        });

        const advice = await advisor.getAdvice({
          prompt: options.prompt,
          layoutText,
        });

        layoutAdviceResult = advice;

        if (advice.adjustments.length > 0) {
          const transformer = new LayoutTransformer();
          layoutPatches = transformer.transform(parseResult.layouts.nodes, advice);

          console.log(`   📐 Layout adjustments: ${advice.adjustments.length} nodes`);
          for (const adj of advice.adjustments) {
            const detail = adj.action === 'resize'
              ? `→ ${adj.width}x${adj.height}`
              : adj.action === 'offset'
              ? `→ offset(${adj.x}, ${adj.y})`
              : adj.action === 'reposition'
              ? `→ ${adj.target}`
              : `→ scale(${adj.scaleX}, ${adj.scaleY})`;
            console.log(`      • ${adj.nodeName}: ${adj.action} ${detail}`);
          }
        } else {
          console.log('   📐 No layout adjustments suggested');
        }

        // Save advice to workspace for review
        layoutAdvicePath = join(workspace.getTaskDir(), 'layout-advice.json');
        await (await import('fs/promises')).writeFile(
          layoutAdvicePath,
          JSON.stringify(advice, null, 2),
          'utf-8'
        );
      } catch (err) {
        console.warn(`   ⚠️ Layout advisor failed: ${err instanceof Error ? err.message : String(err)}`);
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
    }> = [];

    const originalsDir = join(workspace.getTaskDir(), 'originals');
    await mkdir(originalsDir, { recursive: true });

    // Deduplicate by spriteFrameUuid to avoid generating the same image multiple times
    const uniqueUuids = new Map<string, typeof parseResult.spriteFrames[0]>();
    for (const ref of parseResult.spriteFrames) {
      if (!uniqueUuids.has(ref.spriteFrameUuid)) {
        uniqueUuids.set(ref.spriteFrameUuid, ref);
      }
    }

    // Initialize version manager (global across tasks)
    const versionManager = new VersionManager(workspace.getWorkspaceRoot());
    await versionManager.init();

    const uuidToGenerated = new Map<string, { newImagePath: string; newMetaPath: string; skipped?: boolean; versionId?: number; failed?: boolean }>();
    const versionInfo = new Map<string, { skipped: boolean; versionId?: number; failed?: boolean; error?: string; retries?: number }>();
    const warnings: string[] = [];

    const { forceRegenerate } = options;
    const MAX_RETRIES = Math.max(0, options.retries ?? 2);

    const generateTasks = Array.from(uniqueUuids.entries()).map(([uuid, ref]) =>
      limit(async () => {
        try {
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

          const hasActive = versionManager.hasActiveVersion(uuid);
          let skipped = false;
          let versionId: number | undefined;

          if (hasActive && !forceRegenerate) {
            // Reuse active version
            const activePaths = versionManager.getActiveVersionPath(uuid)!;
            await copyFile(activePaths.imagePath, outputImagePath);
            await copyFile(activePaths.metaPath, outputMetaPath);
            skipped = true;
            versionId = versionManager.getRecord(uuid)?.activeVersionId ?? undefined;
          } else {
            // Generate new version with retry + fallback
            const sourceImage = readFileSync(sourcePath);

            let componentPrompt = prompt;
            if (ref.isSliced) {
              componentPrompt += ' (preserve 9-slice borders, keep edge/corner regions intact for stretching)';
            }

            let finalImage: Buffer | null = null;
            let lastError: Error | null = null;
            let retriesDone = 0;

            for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
              try {
                const newImage = await generator.generateComponent({
                  sourceImage,
                  referenceImage: selectedPreviewBuffer,
                  prompt: componentPrompt,
                  width: ref.size?.width ?? 256,
                  height: ref.size?.height ?? 256,
                });

                // Scale generated image back to original dimensions if AI returned a different size
                finalImage = newImage;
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
                  // If sharp fails, use original generated image
                }

                break; // Success
              } catch (err) {
                lastError = err instanceof Error ? err : new Error(String(err));
                retriesDone = attempt + 1;
                if (attempt < MAX_RETRIES) {
                  const delay = 1000 * Math.pow(2, attempt);
                  console.log(`   ⏳ Retry ${attempt + 1}/${MAX_RETRIES} for ${ref.nodeName} after ${delay}ms...`);
                  await new Promise(r => setTimeout(r, delay));
                }
              }
            }

            if (finalImage) {
              await writeFile(outputImagePath, finalImage);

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

          uuidToGenerated.set(uuid, { newImagePath: outputImagePath, newMetaPath: outputMetaPath, skipped, versionId });
          versionInfo.set(uuid, { skipped, versionId });

          return { uuid, newImagePath: outputImagePath, newMetaPath: outputMetaPath };
        } catch (err) {
          warnings.push(`Failed to generate ${ref.nodeName}: ${err instanceof Error ? err.message : String(err)}`);
          return null;
        }
      })
    );

    const genResults = await Promise.all(generateTasks);
    for (const result of genResults) {
      if (result) uuidToGenerated.set(result.uuid, { newImagePath: result.newImagePath, newMetaPath: result.newMetaPath });
    }

    // Save version manifest
    await versionManager.save();

    // Map each ref to its generated asset (reusing duplicates)
    const tasks = parseResult.spriteFrames.map((ref) => {
      const generated = uuidToGenerated.get(ref.spriteFrameUuid);
      if (!generated) return null;
      return { ref, newImagePath: generated.newImagePath, newMetaPath: generated.newMetaPath };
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
      console.log(`   🎨 Color shift applied: ${colorMapping.size} colors → target hue ${Math.round(targetHue.h)}°`);
    }

    // 7. Generate diff report
    const diffReporter = new DiffReporter();
    const diffReportPath = join(workspace.getTaskDir(), 'diff-report.html');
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
      layoutText,
      layoutAdvice: layoutAdviceResult,
      layoutNodesJson: JSON.stringify(parseResult.layouts.nodes),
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

      await writer.write({ parseResult, spriteMapping, colorMapping, layoutPatches, outputPath: prefabPath });
      console.log(`   ✏️ Prefab written: ${prefabPath.replace(projectPath, '')}`);
      if (layoutPatches && layoutPatches.size > 0) {
        console.log(`   📐 Layout patches applied: ${layoutPatches.size} nodes`);
      }
    } else if (dryRun && generatedAssets.length > 0) {
      console.log(`   📝 Dry run — prefab NOT modified (see diff report for preview)`);
    }

    if (warnings.length > 0) {
      for (const w of warnings) console.log(`   ⚠️ ${w}`);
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
    };
  } catch (err) {
    return {
      prefabPath,
      success: false,
      generatedCount: 0,
      totalCount: 0,
      workspaceDir: workspace.getTaskDir(),
      diffReportPath: '',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
