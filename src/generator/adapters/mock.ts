import { AISkinGenerator, PreviewOptions, ComponentOptions } from '../interface.js';

/**
 * Mock AI 生成器（用于无 API 环境测试完整流程）
 */
export class MockGenerator implements AISkinGenerator {
  readonly name = 'Mock/Local';

  supportsStyleAnchoring(): boolean {
    return true;
  }

  async healthCheck(): Promise<void> {
    // noop
  }

  async generatePreview(sourceImage: Buffer, options: { count: number }): Promise<Buffer[]> {
    // 返回相同的源图片作为"预览"
    return Array(options.count).fill(sourceImage);
  }

  async generateComponent(options: {
    sourceImage: Buffer;
    referenceImage: Buffer;
    prompt: string;
    width: number;
    height: number;
  }): Promise<Buffer> {
    // 返回源图片作为"生成结果"
    return options.sourceImage;
  }
}
