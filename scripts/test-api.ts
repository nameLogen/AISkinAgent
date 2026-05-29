#!/usr/bin/env tsx
/**
 * OpenAI GPT Image-2 API 连通性测试脚本
 * 用法: npx tsx scripts/test-api.ts --api-key YOUR_KEY [--api-url URL]
 */
import { writeFile } from 'fs/promises';
import { Image2Adapter } from '../src/generator/adapters/image2.js';

async function main() {
  const args = process.argv.slice(2);
  let apiKey = '';
  let apiUrl: string | undefined;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--api-key') apiKey = args[++i];
    if (args[i] === '--api-url') apiUrl = args[++i];
  }

  if (!apiKey) {
    console.error('Usage: npx tsx scripts/test-api.ts --api-key YOUR_OPENAI_API_KEY [--api-url URL]');
    process.exit(1);
  }

  const adapter = new Image2Adapter({ apiKey, baseUrl: apiUrl });

  console.log('🧪 Testing OpenAI GPT Image-2 API...');
  console.log(`   Endpoint: ${apiUrl ?? 'https://api.openai.com'}`);
  console.log(`   Adapter: ${adapter.name}`);

  // 1. Health check
  console.log('\n1️⃣ Health Check');
  try {
    await adapter.healthCheck();
    console.log('   ✅ API key is valid');
  } catch (err) {
    console.error('   ❌ Health check failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  // 2. Generate a simple preview (text-to-image)
  console.log('\n2️⃣ Text-to-Image (generations endpoint)');
  const previewStart = Date.now();
  try {
    const previews = await adapter.generatePreview(Buffer.from(''), {
      prompt: 'A futuristic sci-fi UI button, neon blue and purple, transparent background, game asset style',
      count: 1,
      width: 1024,
      height: 1024,
    });
    console.log(`   ✅ Generated ${previews.length} image(s) in ${Date.now() - previewStart}ms`);
    await writeFile('workspace/test-preview.png', previews[0]);
    console.log('   📄 Saved to: workspace/test-preview.png');
  } catch (err) {
    console.error('   ❌ Preview generation failed:', err instanceof Error ? err.message : String(err));
  }

  // 3. Generate a component (image-to-image)
  console.log('\n3️⃣ Image-to-Image (edits endpoint)');
  // Create a simple 1x1 red pixel PNG as source
  const redPixelPng = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64'
  );
  const editStart = Date.now();
  try {
    const result = await adapter.generateComponent({
      sourceImage: redPixelPng,
      referenceImage: redPixelPng,
      prompt: 'Transform this into a golden crystal texture button, game UI asset',
      width: 256,
      height: 256,
    });
    console.log(`   ✅ Edited image generated in ${Date.now() - editStart}ms`);
    await writeFile('workspace/test-edit.png', result);
    console.log('   📄 Saved to: workspace/test-edit.png');
  } catch (err) {
    console.error('   ❌ Edit generation failed:', err instanceof Error ? err.message : String(err));
  }

  console.log('\n✅ API test complete. Check workspace/ for output images.');
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
