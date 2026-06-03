/**
 * 对已有任务目录下的生成图片重新做 AI 背景去除
 * 用法: npx tsx scripts/reprocess-bg-removal.ts <task-id>
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync } from 'fs';
import { join, dirname, relative } from 'path';
import { glob } from 'glob';
import { removeBackground } from '@imgly/background-removal-node';
import sharp from 'sharp';

const taskId = process.argv[2];
if (!taskId) {
  console.error('Usage: npx tsx scripts/reprocess-bg-removal.ts <task-id>');
  process.exit(1);
}

const taskDir = join(process.cwd(), 'workspace', taskId);
const outputDir = join(taskDir, 'output');
const backupDir = join(taskDir, 'output-before-rembg');

if (!existsSync(outputDir)) {
  console.error(`Output directory not found: ${outputDir}`);
  process.exit(1);
}

async function main() {
  // 备份原图
  mkdirSync(backupDir, { recursive: true });

  // 查找所有 png
  const pattern = join(outputDir, '**/*.png').replace(/\\/g, '/');
  const files = await glob(pattern);
  console.log(`Found ${files.length} images to process`);

  let idx = 0;
  for (const filePath of files) {
    idx++;
    const relPath = relative(outputDir, filePath).replace(/\\/g, '/');
    const backupPath = join(backupDir, relPath);
    mkdirSync(dirname(backupPath), { recursive: true });

    // 备份
    copyFileSync(filePath, backupPath);

    const buf = readFileSync(filePath);
    const originalMeta = await sharp(buf).metadata();
    console.log(`[${idx}/${files.length}] Processing ${relPath} (${originalMeta.width}x${originalMeta.height})...`);

    try {
      const start = Date.now();
      // 必须传入带 MIME type 的 Blob，否则 imageDecode 无法识别格式
      const imageBlob = new Blob([buf], { type: 'image/png' });
      const blob = await removeBackground(imageBlob, {
        model: 'medium',
        output: { format: 'image/png' },
      });
      const arrayBuffer = await blob.arrayBuffer();
      let result = Buffer.from(arrayBuffer);

      // 确保尺寸和原图一致
      const resultMeta = await sharp(result).metadata();
      if (resultMeta.width !== originalMeta.width || resultMeta.height !== originalMeta.height) {
        result = await sharp(result)
          .resize(originalMeta.width!, originalMeta.height!, { fit: 'fill' })
          .png()
          .toBuffer();
      }

      writeFileSync(filePath, result);
      console.log(`  ✅ Done in ${Date.now() - start}ms`);
    } catch (err) {
      console.error(`  ❌ Failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  console.log(`\n🎉 All done! Original images backed up to: ${backupDir}`);
  console.log(`   Processed images are in: ${outputDir}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
