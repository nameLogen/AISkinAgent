/**
 * 快速测试阿里云百炼 API 连通性
 * 用法: npx tsx scripts/test-bailian.ts <your-api-key>
 */
import { BailianAdapter } from '../src/generator/adapters/bailian.js';

async function main() {
  const apiKey = process.argv[2];
  if (!apiKey) {
    console.error('Usage: npx tsx scripts/test-bailian.ts <api-key>');
    process.exit(1);
  }

  console.log('🧪 Testing 阿里云百炼 connectivity...\n');

  const adapter = new BailianAdapter({
    apiKey,
    // baseUrl: 'https://dashscope-intl.aliyuncs.com/api/v1', // 新加坡地域
  });

  // 1. Health check
  try {
    await adapter.healthCheck();
    console.log('✅ Health check passed');
  } catch (err) {
    console.error('❌ Health check failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  // 2. 文生图快速测试（生成一张极简图片验证链路）
  console.log('\n🎨 Testing text-to-image (preview generation)...');
  try {
    const previewBuffers = await adapter.generatePreview(Buffer.alloc(0), {
      prompt: 'a simple red circle on white background, minimal UI icon',
      width: 256,
      height: 256,
      count: 1,
    });
    console.log(`✅ Preview generated: ${previewBuffers.length} image(s), ${previewBuffers[0]?.length ?? 0} bytes`);
  } catch (err) {
    console.error('❌ Preview generation failed:', err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  console.log('\n🎉 All tests passed! 百炼 API 连接正常。');
}

main().catch((err) => {
  console.error('\n❌ Unexpected error:', err);
  process.exit(1);
});
