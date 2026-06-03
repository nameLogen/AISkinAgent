import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DiffReporter } from '../src/report/diff.js';
import { mkdtemp, mkdir, writeFile, rm, readFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import type { SpriteFrameRef } from '../src/parser/prefab.js';

async function createDummyPng(path: string): Promise<void> {
  const sharp = (await import('sharp')).default;
  await sharp({ create: { width: 2, height: 2, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } })
    .png()
    .toFile(path);
}

describe('DiffReporter', () => {
  let tmpDir: string;
  let originalDir: string;
  let generatedDir: string;
  const refs: SpriteFrameRef[] = [
    { nodeId: '2', nodeName: 'btn_ok', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-1', propertyPath: '_spriteFrame', size: { width: 64, height: 32 }, isSliced: true },
    { nodeId: '3', nodeName: 'icon_gold', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-2', propertyPath: '_spriteFrame', size: { width: 32, height: 32 } },
  ];

  beforeAll(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'report-test-'));
    originalDir = join(tmpDir, 'originals');
    generatedDir = join(tmpDir, 'generated');
    await mkdir(originalDir, { recursive: true });
    await mkdir(generatedDir, { recursive: true });

    await createDummyPng(join(originalDir, 'btn_ok_2.png'));
    await createDummyPng(join(generatedDir, 'btn_ok_2.png'));
    await createDummyPng(join(originalDir, 'icon_gold_3.png'));
    await createDummyPng(join(generatedDir, 'icon_gold_3.png'));
  }, 30000);

  afterAll(async () => {
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('should generate HTML diff report', async () => {
    const reporter = new DiffReporter();
    const outputPath = join(tmpDir, 'report.html');

    await reporter.generate({
      refs,
      originalDir,
      generatedDir,
      outputPath,
      taskId: 'test-task',
    });

    const content = await readFile(outputPath, 'utf-8');
    expect(content).toContain('换皮 Diff 报告');
    expect(content).toContain('btn_ok');
    expect(content).toContain('icon_gold');
    expect(content).toContain('9-SLICE');
    expect(content).toContain('data:image/png;base64');
  });

  it('should include color mapping table when provided', async () => {
    const reporter = new DiffReporter();
    const outputPath = join(tmpDir, 'report-colors.html');

    const colorMapping = new Map([
      ['2:_color', { r: 255, g: 215, b: 0, a: 255 }],
      ['3:_color', { r: 0, g: 128, b: 255, a: 255 }],
    ]);

    await reporter.generate({
      refs,
      originalDir,
      generatedDir,
      outputPath,
      taskId: 'test-task-colors',
      colorMapping,
      prompt: 'Golden and blue theme',
    });

    const content = await readFile(outputPath, 'utf-8');
    expect(content).toContain('颜色调整');
    expect(content).toContain('Golden and blue theme');
  });

  it('should include version badges', async () => {
    const reporter = new DiffReporter();
    const outputPath = join(tmpDir, 'report-versions.html');

    const versionInfo = new Map([
      ['uuid-1', { skipped: false, versionId: 3 }],
      ['uuid-2', { skipped: true, versionId: 1 }],
    ]);

    await reporter.generate({
      refs,
      originalDir,
      generatedDir,
      outputPath,
      taskId: 'test-task-versions',
      versionInfo,
    });

    const content = await readFile(outputPath, 'utf-8');
    expect(content).toContain('v3');
    expect(content).toContain('ACTIVE v1');
  });

  it('should handle missing images gracefully', async () => {
    const reporter = new DiffReporter();
    const outputPath = join(tmpDir, 'report-missing.html');

    const missingRef: SpriteFrameRef[] = [
      { nodeId: '99', nodeName: 'missing_btn', componentType: 'cc.Sprite', spriteFrameUuid: 'uuid-missing', propertyPath: '_spriteFrame' },
    ];

    await reporter.generate({
      refs: missingRef,
      originalDir,
      generatedDir,
      outputPath,
      taskId: 'test-missing',
    });

    const content = await readFile(outputPath, 'utf-8');
    expect(content).toContain('原始图片');
    expect(content).toContain('生成图片');
    expect(content).toContain('未找到');
  });
});
