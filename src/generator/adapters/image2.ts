import { AISkinGenerator, PreviewOptions, ComponentOptions } from '../interface.js';
import { RetryableError, FatalError } from '../../errors/types.js';

export interface Image2AdapterConfig {
  /** API 基础 URL，默认 OpenAI 官方端点 */
  baseUrl?: string;
  /** API Key */
  apiKey: string;
  /** 模型名称，默认 gpt-image-2 */
  model?: string;
  /** 图像质量 */
  quality?: 'low' | 'medium' | 'high';
  /** 超时毫秒 */
  timeoutMs?: number;
}

/**
 * OpenAI GPT Image-2 适配器
 *
 * 支持端点：
 * - POST /v1/images/generations   文生图
 * - POST /v1/images/edits         图生图（编辑）
 *
 * 响应格式：b64_json（默认）或 url
 *
 * 定价参考（2026-05）：
 * - 1024×1024 low:    ~$0.006 / 张
 * - 1024×1024 medium: ~$0.035 / 张
 * - 1024×1024 high:   ~$0.211 / 张
 */
export class Image2Adapter implements AISkinGenerator {
  readonly name = 'OpenAI GPT Image-2';
  private config: Required<Pick<Image2AdapterConfig, 'baseUrl' | 'model' | 'quality' | 'timeoutMs'>> &
    Pick<Image2AdapterConfig, 'apiKey'>;

  constructor(config: Image2AdapterConfig) {
    this.config = {
      baseUrl: config.baseUrl ?? 'https://api.openai.com',
      apiKey: config.apiKey,
      model: config.model ?? 'gpt-image-2',
      quality: config.quality ?? 'medium',
      timeoutMs: config.timeoutMs ?? 120_000,
    };
  }

  supportsStyleAnchoring(): boolean {
    // GPT Image-2 支持基于参考图的编辑（/v1/images/edits）
    return true;
  }

  async healthCheck(): Promise<void> {
    if (!this.config.apiKey) {
      throw new FatalError('OpenAI API key is required');
    }
    // 轻量验证：调用 models 列表端点检查 key 是否有效
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetch(`${this.config.baseUrl}/v1/models`, {
        method: 'GET',
        headers: { Authorization: `Bearer ${this.config.apiKey}` },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!resp.ok) {
        throw new FatalError(`API key validation failed: ${resp.status} ${resp.statusText}`);
      }
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof FatalError) throw err;
      throw new FatalError(`Health check failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async generatePreview(_sourceImage: Buffer, options: PreviewOptions): Promise<Buffer[]> {
    // 预览使用文生图端点（generations）
    // sourceImage 为组件地图，可作为参考图合并到 prompt 中描述
    const body = {
      model: this.config.model,
      prompt: options.prompt,
      size: this.pickSize(options.width, options.height),
      quality: this.config.quality,
      n: options.count,
      response_format: 'b64_json' as const,
    };

    const data = await this.callGenerations(body);
    return data.map((item) => Buffer.from(item.b64_json, 'base64'));
  }

  async generateComponent(options: ComponentOptions): Promise<Buffer> {
    // 组件生成使用图生图端点（edits）
    // sourceImage 作为被编辑的图片，prompt 描述目标风格
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(options.sourceImage)], { type: 'image/png' }), 'source.png');
    form.append('prompt', options.prompt);
    form.append('model', this.config.model);
    form.append('size', this.pickSize(options.width, options.height));
    form.append('quality', this.config.quality);
    form.append('n', '1');
    form.append('response_format', 'b64_json');

    const data = await this.callEdits(form);
    return Buffer.from(data[0].b64_json, 'base64');
  }

  /**
   * 根据目标宽高选择最接近的 OpenAI 支持尺寸
   */
  private pickSize(width: number, height: number): string {
    // GPT Image-2 支持：1024x1024, 1536x1024, 1024x1536, 2048x2048 等
    // 最大边长 ≤ 3840px
    const sizes = [
      { label: '1024x1024', w: 1024, h: 1024 },
      { label: '1536x1024', w: 1536, h: 1024 },
      { label: '1024x1536', w: 1024, h: 1536 },
      { label: '2048x2048', w: 2048, h: 2048 },
    ];

    const ratio = width / height;
    let best = sizes[0];
    let bestDiff = Infinity;

    for (const s of sizes) {
      const diff = Math.abs(ratio - s.w / s.h);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = s;
      }
    }

    return best.label;
  }

  private async callGenerations(body: Record<string, unknown>): Promise<Array<{ b64_json: string }>> {
    return this.callApi('/v1/images/generations', body, false);
  }

  private async callEdits(form: FormData): Promise<Array<{ b64_json: string }>> {
    return this.callApi('/v1/images/edits', form, true);
  }

  private async callApi(
    endpoint: string,
    body: Record<string, unknown> | FormData,
    isMultipart: boolean
  ): Promise<Array<{ b64_json: string }>> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.config.timeoutMs);

    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.config.apiKey}`,
    };
    if (!isMultipart) {
      headers['Content-Type'] = 'application/json';
    }

    try {
      const response = await fetch(`${this.config.baseUrl}${endpoint}`, {
        method: 'POST',
        headers,
        body: isMultipart ? (body as FormData) : JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        if (response.status === 429 || response.status >= 500) {
          throw new RetryableError(`API error ${response.status}: ${errText}`, {
            maxRetries: 3,
            retryDelayMs: 2000,
          });
        }
        throw new FatalError(`API error ${response.status}: ${errText}`);
      }

      const data = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }>; error?: { message?: string } };

      if (data.error) {
        throw new FatalError(`API returned error: ${data.error.message ?? JSON.stringify(data.error)}`);
      }

      const images = data.data ?? [];
      if (images.length === 0) {
        throw new FatalError('API response contained no images');
      }

      const results: Array<{ b64_json: string }> = [];
      for (const item of images) {
        if (item.b64_json) {
          results.push({ b64_json: item.b64_json });
        } else if (item.url) {
          // Download image from CDN URL
          const imgResp = await fetch(item.url);
          if (!imgResp.ok) {
            throw new FatalError(`Failed to download image from URL: ${imgResp.status}`);
          }
          const imgBuf = Buffer.from(await imgResp.arrayBuffer());
          results.push({ b64_json: imgBuf.toString('base64') });
        } else {
          throw new FatalError('API response image missing b64_json and url');
        }
      }
      return results;
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof RetryableError || err instanceof FatalError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new RetryableError('API request timeout', { maxRetries: 3, retryDelayMs: 2000 });
      }
      throw new FatalError(`API call failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}
