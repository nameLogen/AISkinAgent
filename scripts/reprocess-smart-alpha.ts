/**
 * 用新版 Smart Alpha 算法重新处理已有任务的生成图片
 * 用法: npx tsx scripts/reprocess-smart-alpha.ts <task-id> [creativity=5]
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'fs';
import { join, dirname, relative } from 'path';
import { glob } from 'glob';
import sharp from 'sharp';

const taskId = process.argv[2];
const creativityLevel = Math.max(4, Math.min(7, parseInt(process.argv[3] ?? '5', 10)));

if (!taskId) {
  console.error('Usage: npx tsx scripts/reprocess-smart-alpha.ts <task-id> [creativity=5]');
  process.exit(1);
}

const taskDir = join(process.cwd(), 'workspace', taskId);
const outputDir = join(taskDir, 'output');
const backupDir = join(taskDir, 'output-before-rembg');

if (!existsSync(outputDir)) {
  console.error(`Output directory not found: ${outputDir}`);
  process.exit(1);
}

function median(arr: number[]): number {
  const sorted = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? Math.round((sorted[mid - 1] + sorted[mid]) / 2) : sorted[mid];
}

async function restoreAlphaSmart(sourceImage: Buffer, generatedImage: Buffer, creativityLevel: number): Promise<Buffer> {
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
  const sData = sourceRaw.data;
  const gData = genRaw.data;

  // 在原图 alpha=0 的区域采样背景色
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

  const threshold = 25 + (creativityLevel - 4) * 12;
  const output = Buffer.alloc(width * height * 4);

  for (let i = 0; i < width * height; i++) {
    const idx = i * 4;
    const r = gData[idx], g = gData[idx + 1], b = gData[idx + 2];
    const sourceAlpha = sData[idx + 3];

    output[idx] = r;
    output[idx + 1] = g;
    output[idx + 2] = b;

    if (sourceAlpha > 0) {
      output[idx + 3] = sourceAlpha;
    } else {
      const dist = Math.sqrt((r - bgR) ** 2 + (g - bgG) ** 2 + (b - bgB) ** 2);
      if (dist < threshold) {
        const t = dist / threshold;
        const smooth = t * t * (3 - 2 * t);
        output[idx + 3] = Math.round(smooth * 100);
      } else {
        const t = Math.min(1, (dist - threshold) / threshold);
        const maxAlpha = Math.round(((creativityLevel - 4) / 3) * 255);
        output[idx + 3] = Math.round(t * maxAlpha);
      }
    }
  }

  return sharp(output, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

async function main() {
  console.log(`🎨 Smart Alpha Reprocess: creativity=${creativityLevel}`);

  if (existsSync(backupDir)) {
    console.log('Restoring from backup...');
    const pattern = join(backupDir, '**/*.png').replace(/\\/g, '/');
    const backupFiles = await glob(pattern);
    for (const src of backupFiles) {
      const rel = relative(backupDir, src).replace(/\\/g, '/');
      const dst = join(outputDir, rel);
      mkdirSync(dirname(dst), { recursive: true });
      copyFileSync(src, dst);
    }
    console.log(`  Restored ${backupFiles.length} files`);
  }

  const pattern = join(outputDir, '**/*.png').replace(/\\/g, '/');
  const files = await glob(pattern);
  console.log(`Found ${files.length} images to process\n`);

  // 需要找到对应的原图
  const originalsDir = join(taskDir, 'originals');

  let idx = 0;
  for (const filePath of files) {
    idx++;
    const relPath = relative(outputDir, filePath).replace(/\\/g, '/');
    const originalPath = join(originalsDir, relPath);

    const genBuf = readFileSync(filePath);
    const genMeta = await sharp(genBuf).metadata();
    console.log(`[${idx}/${files.length}] ${relPath} (${genMeta.width}x${genMeta.height})`);

    try {
      const start = Date.now();
      let result: Buffer;

      if (existsSync(originalPath)) {
        const sourceBuf = readFileSync(originalPath);
        result = await restoreAlphaSmart(sourceBuf, genBuf, creativityLevel);
      } else {
        console.log(`  ⚠️ Original not found, skipping alpha restore`);
        result = genBuf;
      }

      writeFileSync(filePath, result);
      console.log(`  ✅ Done in ${Date.now() - start}ms`);
    } catch (err) {
      console.error(`  ❌ Failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log('\n📝 Regenerating diff report...');
  try {
    const { execSync } = require('child_process');
    execSync(`npx tsx scripts/regenerate-diff.ts ${taskDir}`, { stdio: 'inherit' });
  } catch {
    console.log('  Diff report regeneration skipped');
  }

  console.log(`\n🎉 All done!`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
