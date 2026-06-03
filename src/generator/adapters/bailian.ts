import { AISkinGenerator, PreviewOptions, ComponentOptions } from '../interface.js';
import { RetryableError, FatalError } from '../../errors/types.js';
import sharp from 'sharp';

export interface BailianAdapterConfig {
  /** API Key，从百炼控制台获取 */
  apiKey: string;
  /** API 基础 URL，默认北京地域 */
  baseUrl?: string;
  /** 模型名称，默认 wan2.7-image-pro */
  model?: string;
  /** 超时毫秒 */
  timeoutMs?: number;
}

/**
 * 阿里云百炼适配器
 *
 * 支持端点：
 * - POST /services/aigc/text2image/image-synthesis   文生图 (ImageSynthesis)
 * - POST /services/aigc/multimodal-generation/generation  图生图/编辑 (ImageGeneration messages)
 *
 * 模型选择：
 * - wan2.7-image-pro: 文生图最高 4K，支持图片编辑（图生图），集成文字渲染、风格控制
 * - qwen-image-2.0-pro: 支持负向提示词，最多生成 6 张变体
 * - z-image-turbo: 速度快 10 倍，价格低，适合预览生成
 *
 * 结果图片 URL 有效期 24 小时，需要即时下载。
 */
export class BailianAdapter implements AISkinGenerator {
  readonly name = '阿里云百炼';
  private config: Required<Pick<BailianAdapterConfig, 'baseUrl' | 'model' | 'timeoutMs'>> &
    Pick<BailianAdapterConfig, 'apiKey'>;

  constructor(config: BailianAdapterConfig) {
    this.config = {
      baseUrl: config.baseUrl ?? 'https://dashscope.aliyuncs.com/api/v1',
      apiKey: config.apiKey,
      model: config.model ?? 'wan2.7-image-pro',
      timeoutMs: config.timeoutMs ?? 180_000,
    };
  }

  supportsStyleAnchoring(): boolean {
    // wan2.7-image-pro 支持多图参考（风格迁移）
    return true;
  }

  async healthCheck(): Promise<void> {
    if (!this.config.apiKey) {
      throw new FatalError('阿里云百炼 API key is required');
    }
    if (!this.config.apiKey.startsWith('sk-')) {
      throw new FatalError('阿里云百炼 API key 格式不正确，应以 sk- 开头');
    }
    // 轻量验证：尝试调用 models 列表端点
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetch(`${this.config.baseUrl}/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!resp.ok) {
        const errText = await resp.text().catch(() => resp.statusText);
        throw new FatalError(`API key validation failed: ${resp.status} ${errText}`);
      }
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof FatalError) throw err;
      // 某些环境下 /models 可能被限制，不直接 fatal，只给警告
      console.warn(`   ⚠️ 百炼 health check 跳过: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async generatePreview(_sourceImage: Buffer, options: PreviewOptions): Promise<Buffer[]> {
    // 文生图：wan2.7-image-pro 使用 multimodal-generation 端点（messages 模式，不带图片）
    const size = this.pickSize(options.width, options.height, false);
    const body = {
      model: this.config.model,
      input: {
        messages: [
          {
            role: 'user',
            content: [{ text: options.prompt }],
          },
        ],
      },
      parameters: {
        size,
        n: options.count,
      },
    };

    const data = await this.callMultimodalGeneration(body);
    return Promise.all(data.map((item) => this.downloadImage(item.url)));
  }

  async generateComponent(options: ComponentOptions): Promise<Buffer> {
    // 图生图：multimodal-generation 端点（messages 模式带图片输入）
    // sourceImage 作为被编辑的图片，referenceImage（可选）作为风格参考图
    const size = this.pickSize(options.width, options.height, true);

    // 百炼要求输入图片 >= 240x240，小图标需要放大
    const sourceImage = await this.ensureMinSize(options.sourceImage, 240);
    const sourceB64 = `data:image/png;base64,${sourceImage.toString('base64')}`;

    const content: Array<{ text?: string; image?: string }> = [];

    // 根据 creativity 调整 prompt 约束强度
    const creativity = Math.max(1, Math.min(10, options.creativity ?? 5));
    let constraint: string;
    if (creativity <= 3) {
      constraint = '保持图1的完全内容和结构，仅改变视觉风格和颜色，不改变任何形状、布局和元素位置';
    } else if (creativity <= 7) {
      constraint = '保持图1的核心内容结构，参考图2的风格，允许适当调整细节装饰';
    } else {
      constraint = '参考图1的内容主题，按图2的风格自由发挥，允许改变形状、布局和装饰元素';
    }

    if (options.referenceImage) {
      const referenceImage = await this.ensureMinSize(options.referenceImage, 240);
      const refB64 = `data:image/png;base64,${referenceImage.toString('base64')}`;
      content.push(
        { text: `${options.prompt} (${constraint})` },
        { image: sourceB64 },
        { image: refB64 }
      );
    } else {
      // 无参考图模式：仅用 prompt 文字描述风格
      content.push(
        { text: `${options.prompt} (${constraint})` },
        { image: sourceB64 }
      );
    }

    const body = {
      model: this.config.model,
      input: {
        messages: [
          {
            role: 'user',
            content,
          },
        ],
      },
      parameters: {
        size,
        n: 1,
      },
    };

    const data = await this.callMultimodalGeneration(body);
    const buf = await this.downloadImage(data[0].url);
    return buf;
  }

  /* ------------------------------------------------------------------ */
  /*  Private helpers                                                    */
  /* ------------------------------------------------------------------ */

  private supportsNegativePrompt(): boolean {
    return this.config.model.includes('qwen-image');
  }

  /**
   * 确保图片最小尺寸满足 API 要求
   * wan2.7-image-pro 图生图要求输入图片 >= 240x240
   */
  private async ensureMinSize(image: Buffer, minSize: number): Promise<Buffer> {
    try {
      const metadata = await sharp(image).metadata();
      const w = metadata.width ?? 0;
      const h = metadata.height ?? 0;
      if (w < minSize || h < minSize) {
        const scale = minSize / Math.min(w, h);
        const newW = Math.round(w * scale);
        const newH = Math.round(h * scale);
        return sharp(image).resize(newW, newH, { fit: 'fill' }).png().toBuffer();
      }
      return image;
    } catch {
      // 如果 sharp 处理失败，返回原图让 API 自己报错
      return image;
    }
  }

  /**
   * 选择最接近支持的目标尺寸
   * - wan2.7-image-pro 要求总像素在 589824 ~ 16777216 之间
   * - 文生图最大 4096*4096 (16,777,216)
   * - 图生图（编辑）最大 2048*2048 (4,194,304)
   * - 长宽需为 16 的倍数
   */
  private pickSize(width: number, height: number, isEdit: boolean): string {
    const maxPixels = isEdit ? 4_194_304 : 16_777_216; // 2048² or 4096²
    const minPixels = 589_824; // ~768*768
    const maxSide = isEdit ? 2048 : 4096;

    let w = width;
    let h = height;
    const ratio = w / h;

    // 限制单边最大
    if (w > maxSide || h > maxSide) {
      const scale = maxSide / Math.max(w, h);
      w = w * scale;
      h = h * scale;
    }

    // 限制总像素最大
    const currentPixels = w * h;
    if (currentPixels > maxPixels) {
      const scale = Math.sqrt(maxPixels / currentPixels);
      w = w * scale;
      h = h * scale;
    }

    // 限制总像素最小（按原比例放大）
    if (currentPixels < minPixels) {
      const scale = Math.sqrt(minPixels / currentPixels);
      w = w * scale;
      h = h * scale;
    }

    // 对齐到 16 的倍数
    w = Math.floor(w / 16) * 16;
    h = Math.floor(h / 16) * 16;

    // 兜底：确保最小 768
    w = Math.max(768, w);
    h = Math.max(768, h);

    return `${Math.round(w)}*${Math.round(h)}`;
  }

  /** 调用 multimodal-generation 端点（文生图 + 图生图统一入口） */
  private async callMultimodalGeneration(body: Record<string, unknown>): Promise<Array<{ url: string }>> {
    return this.callApi('/services/aigc/multimodal-generation/generation', body, (data) => {
      const output = (data as any).output;
      if (!output || !output.choices || !Array.isArray(output.choices)) {
        throw new FatalError('百炼 multimodal API 响应格式异常');
      }
      const results: Array<{ url: string }> = [];
      for (const choice of output.choices) {
        const content = choice.message?.content;
        if (!Array.isArray(content)) continue;
        for (const item of content) {
          if (item.image) {
            results.push({ url: item.image });
          }
        }
      }
      return results;
    });
  }

  private async callApi(
    endpoint: string,
    body: Record<string, unknown>,
    extractResults: (data: unknown) => Array<{ url: string }>
  ): Promise<Array<{ url: string }>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    try {
      const response = await fetch(`${this.config.baseUrl}${endpoint}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.config.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        if (response.status === 429 || response.status >= 500) {
          throw new RetryableError(`百炼 API error ${response.status}: ${errText}`, {
            maxRetries: 3,
            retryDelayMs: 2000,
          });
        }
        throw new FatalError(`百炼 API error ${response.status}: ${errText}`);
      }

      const data = (await response.json()) as { code?: string; message?: string; output?: unknown };

      if (data.code) {
        throw new FatalError(`百炼 API returned error: ${data.code} ${data.message ?? ''}`);
      }

      const results = extractResults(data);
      if (results.length === 0) {
        throw new FatalError('百炼 API 响应中未包含图片');
      }

      return results;
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof RetryableError || err instanceof FatalError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new RetryableError('百炼 API 请求超时', { maxRetries: 3, retryDelayMs: 2000 });
      }
      throw new FatalError(`百炼 API 调用失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private async downloadImage(url: string): Promise<Buffer> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 30_000);
    try {
      const resp = await fetch(url, { signal: controller.signal });
      clearTimeout(timeout);
      if (!resp.ok) {
        throw new FatalError(`下载生成图片失败: ${resp.status} ${resp.statusText}`);
      }
      return Buffer.from(await resp.arrayBuffer());
    } catch (err) {
      clearTimeout(timeout);
      throw new FatalError(`下载图片失败: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
