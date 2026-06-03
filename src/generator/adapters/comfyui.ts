import { AISkinGenerator, PreviewOptions, ComponentOptions } from '../interface.js';
import { RetryableError, FatalError } from '../../errors/types.js';
import { readFileSync } from 'fs';
import { existsSync } from 'fs';

export interface ComfyUINodeMap {
  /** 正面 Prompt 节点 ID（CLIPTextEncode） */
  positivePrompt?: string;
  /** 负面 Prompt 节点 ID（CLIPTextEncode） */
  negativePrompt?: string;
  /** 种子/采样器节点 ID（KSampler） */
  seed?: string;
  /** 尺寸节点 ID（EmptyLatentImage / EmptySD3LatentImage） */
  widthHeight?: string;
  /** 原图加载节点 ID（LoadImage），用于 img2img */
  sourceImage?: string;
  /** 参考图加载节点 ID（LoadImage），用于 IP-Adapter / Reference */
  referenceImage?: string;
}

export interface ComfyUIAdapterConfig {
  /** ComfyUI 服务器地址，如 http://127.0.0.1:8188 */
  baseUrl: string;
  /** 工作流 JSON 文件路径（从 ComfyUI 导出 API 格式） */
  workflowPath?: string;
  /** 直接传入工作流对象（优先级高于 workflowPath） */
  workflow?: Record<string, unknown>;
  /** 节点映射：明确指定功能对应的节点 ID */
  nodeMap?: ComfyUINodeMap;
  /** 当 nodeMap 未提供时，是否自动探测（默认 true） */
  autoDetect?: boolean;
  /** 超时毫秒（包含排队+生成本身） */
  timeoutMs?: number;
  /** 轮询间隔毫秒 */
  pollIntervalMs?: number;
}

/**
 * ComfyUI 适配器
 *
 * 通过 ComfyUI 的 HTTP API 提交工作流：
 * 1. POST /upload/image   上传参考图到 input/ 目录
 * 2. POST /prompt         提交工作流 JSON
 * 3. GET  /history/{id}   轮询执行结果
 * 4. GET  /view           下载生成的图片
 *
 * 工作流要求：
 * - 必须提供 workflowPath（API JSON 文件）或 workflow 对象
 * - 可通过 nodeMap 显式映射节点 ID，也可开启 autoDetect 自动探测
 * - 所有图片生成统一走同一个工作流模板，运行时替换 prompt/seed/图片名/尺寸
 */
export class ComfyUIAdapter implements AISkinGenerator {
  readonly name = 'ComfyUI';
  private config: Required<Pick<ComfyUIAdapterConfig, 'timeoutMs' | 'pollIntervalMs' | 'autoDetect'>> &
    Omit<ComfyUIAdapterConfig, 'timeoutMs' | 'pollIntervalMs' | 'autoDetect'>;
  private detectedNodes: Partial<ComfyUINodeMap> = {};

  constructor(config: ComfyUIAdapterConfig) {
    this.config = {
      autoDetect: true,
      timeoutMs: 300_000,
      pollIntervalMs: 2_000,
      ...config,
    };
    if (!this.config.baseUrl) {
      throw new FatalError('ComfyUI baseUrl is required');
    }
  }

  supportsStyleAnchoring(): boolean {
    // ComfyUI 通过 IP-Adapter / Reference Only / ControlNet 实现风格锚定
    return true;
  }

  async healthCheck(): Promise<void> {
    try {
      const resp = await fetch(`${this.config.baseUrl}/system_stats`);
      if (!resp.ok) {
        throw new FatalError(`ComfyUI health check failed: ${resp.status}`);
      }
      const data = (await resp.json()) as { devices?: unknown[] };
      if (!data.devices || data.devices.length === 0) {
        console.warn('   ⚠️ ComfyUI reports no GPU devices — generation may be extremely slow');
      }
    } catch (err) {
      throw new FatalError(
        `Cannot connect to ComfyUI at ${this.config.baseUrl}: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  async generatePreview(_sourceImage: Buffer, options: PreviewOptions): Promise<Buffer[]> {
    const results: Buffer[] = [];
    for (let i = 0; i < options.count; i++) {
      const workflow = this.loadWorkflow();
      const wf = this.applyOptions(workflow, {
        prompt: options.prompt,
        negativePrompt: options.negativePrompt || 'text, watermark, low quality, blurry, ugly, bad anatomy',
        width: options.width,
        height: options.height,
        seed: Math.floor(Math.random() * 1e15),
      });

      const promptId = await this.queuePrompt(wf);
      const outputs = await this.waitForOutputs(promptId);
      const images = this.extractImageFilenames(outputs);
      if (images.length === 0) {
        throw new FatalError(`ComfyUI preview ${i + 1} returned no images`);
      }
      const buf = await this.downloadImage(images[0]);
      results.push(buf);
    }
    return results;
  }

  async generateComponent(options: ComponentOptions): Promise<Buffer> {
    const ts = Date.now();
    const sourceName = await this.uploadImage(options.sourceImage, `source_${ts}.png`);
    const refName = options.referenceImage
      ? await this.uploadImage(options.referenceImage, `ref_${ts}.png`)
      : undefined;

    const workflow = this.loadWorkflow();
    const wf = this.applyOptions(workflow, {
      prompt: options.prompt,
      negativePrompt: options.negativePrompt || 'text, watermark, low quality, blurry, ugly, bad anatomy',
      width: options.width,
      height: options.height,
      seed: Math.floor(Math.random() * 1e15),
      sourceImage: sourceName,
      referenceImage: refName,
    });

    const promptId = await this.queuePrompt(wf);
    const outputs = await this.waitForOutputs(promptId);
    const images = this.extractImageFilenames(outputs);
    if (images.length === 0) {
      throw new FatalError('ComfyUI component generation returned no images');
    }
    return this.downloadImage(images[0]);
  }

  /* ------------------------------------------------------------------ */
  /*  Private helpers                                                    */
  /* ------------------------------------------------------------------ */

  private loadWorkflow(): Record<string, any> {
    if (this.config.workflow) {
      return JSON.parse(JSON.stringify(this.config.workflow));
    }
    if (this.config.workflowPath) {
      if (!existsSync(this.config.workflowPath)) {
        throw new FatalError(`Workflow file not found: ${this.config.workflowPath}`);
      }
      try {
        const raw = readFileSync(this.config.workflowPath, 'utf-8');
        return JSON.parse(raw);
      } catch (err) {
        throw new FatalError(
          `Failed to parse workflow JSON: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    throw new FatalError(
      'No ComfyUI workflow configured. Provide workflowPath or workflow object in adapter config.'
    );
  }

  /**
   * 自动探测工作流中的关键节点
   */
  private detectNodes(workflow: Record<string, any>): Partial<ComfyUINodeMap> {
    const map: Partial<ComfyUINodeMap> = {};
    const textEncodes: Array<{ id: string; text: string }> = [];

    for (const [id, node] of Object.entries(workflow)) {
      const type = (node as any).class_type as string | undefined;
      if (!type) continue;

      if (type === 'CLIPTextEncode') {
        const text = String((node as any).inputs?.text ?? '');
        textEncodes.push({ id, text });
      } else if (type === 'KSampler' || type === 'KSamplerAdvanced') {
        if (!map.seed) map.seed = id;
      } else if (type === 'EmptyLatentImage' || type === 'EmptySD3LatentImage') {
        if (!map.widthHeight) map.widthHeight = id;
      } else if (type === 'LoadImage') {
        if (!map.sourceImage) map.sourceImage = id;
        else if (!map.referenceImage) map.referenceImage = id;
      }
    }

    // 启发式分配正负 prompt：包含 negative/bad/low 的归为负面
    const negativeIds = textEncodes
      .filter((t) => /negative|bad|low|ugly|worst/i.test(t.text))
      .map((t) => t.id);
    const positiveIds = textEncodes
      .filter((t) => !negativeIds.includes(t.id))
      .map((t) => t.id);

    if (positiveIds.length > 0 && !map.positivePrompt) map.positivePrompt = positiveIds[0];
    if (negativeIds.length > 0 && !map.negativePrompt) map.negativePrompt = negativeIds[0];

    // 兜底：如果只有一个且没分到正面，就把它当正面
    if (textEncodes.length === 1 && !map.positivePrompt) {
      map.positivePrompt = textEncodes[0].id;
    }

    return map;
  }

  private resolveNodeMap(workflow: Record<string, any>): ComfyUINodeMap {
    let map: ComfyUINodeMap = this.config.nodeMap ? { ...this.config.nodeMap } : {};
    if (this.config.autoDetect && (!map.positivePrompt || !map.seed)) {
      const detected = this.detectNodes(workflow);
      this.detectedNodes = detected;
      // 用户显式配置优先级高于自动探测
      map = { ...detected, ...map };
    }
    return map;
  }

  private applyOptions(
    workflow: Record<string, any>,
    opts: {
      prompt?: string;
      negativePrompt?: string;
      width?: number;
      height?: number;
      seed?: number;
      sourceImage?: string;
      referenceImage?: string;
    }
  ): Record<string, any> {
    const wf = JSON.parse(JSON.stringify(workflow));
    const nodeMap = this.resolveNodeMap(wf);

    if (nodeMap.positivePrompt && opts.prompt !== undefined) {
      wf[nodeMap.positivePrompt].inputs.text = opts.prompt;
    }
    if (nodeMap.negativePrompt && opts.negativePrompt !== undefined) {
      wf[nodeMap.negativePrompt].inputs.text = opts.negativePrompt;
    }
    if (nodeMap.seed && opts.seed !== undefined) {
      wf[nodeMap.seed].inputs.seed = opts.seed;
    }
    if (nodeMap.widthHeight && opts.width !== undefined && opts.height !== undefined) {
      const inputs = wf[nodeMap.widthHeight].inputs;
      const w = this.round64(opts.width);
      const h = this.round64(opts.height);
      if ('width' in inputs) inputs.width = w;
      if ('height' in inputs) inputs.height = h;
    }
    if (nodeMap.sourceImage && opts.sourceImage !== undefined) {
      wf[nodeMap.sourceImage].inputs.image = opts.sourceImage;
    }
    if (nodeMap.referenceImage && opts.referenceImage !== undefined) {
      wf[nodeMap.referenceImage].inputs.image = opts.referenceImage;
    }
    return wf;
  }

  private round64(v: number): number {
    return Math.max(64, Math.round(v / 64) * 64);
  }

  private async uploadImage(image: Buffer, filename: string): Promise<string> {
    const form = new FormData();
    form.append('image', new Blob([new Uint8Array(image)], { type: 'image/png' }), filename);
    form.append('type', 'input');

    const resp = await fetch(`${this.config.baseUrl}/upload/image`, {
      method: 'POST',
      body: form,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => resp.statusText);
      throw new FatalError(`ComfyUI upload failed: ${resp.status} ${text}`);
    }
    const data = (await resp.json()) as { name?: string };
    if (!data.name) {
      throw new FatalError('ComfyUI upload returned no file name');
    }
    return data.name;
  }

  private async queuePrompt(workflow: Record<string, any>): Promise<string> {
    const body = {
      prompt: workflow,
      client_id: `cocos-ai-skin-${Date.now()}`,
    };
    const resp = await fetch(`${this.config.baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => resp.statusText);
      if (resp.status === 503 || resp.status === 429) {
        throw new RetryableError(`ComfyUI queue full: ${resp.status} ${text}`, {
          maxRetries: 3,
          retryDelayMs: 5_000,
        });
      }
      throw new FatalError(`ComfyUI queue failed: ${resp.status} ${text}`);
    }
    const data = (await resp.json()) as { prompt_id?: string; error?: string; node_errors?: unknown };
    if (data.error) {
      throw new FatalError(`ComfyUI queue error: ${data.error}`);
    }
    if (!data.prompt_id) {
      throw new FatalError('ComfyUI did not return prompt_id');
    }
    return data.prompt_id;
  }

  private async waitForOutputs(promptId: string): Promise<Record<string, any>> {
    const start = Date.now();
    while (Date.now() - start < this.config.timeoutMs) {
      try {
        const resp = await fetch(`${this.config.baseUrl}/history/${promptId}`);
        if (!resp.ok) {
          await new Promise((r) => setTimeout(r, this.config.pollIntervalMs));
          continue;
        }
        const history = (await resp.json()) as Record<string, any>;
        const entry = history[promptId];
        if (entry) {
          // 检查执行错误
          const status = entry.status;
          if (status?.status_str === 'error') {
            const errMsg =
              status.messages?.find((m: any) => m[0] === 'execution_error')?.[1]?.error
                ?.message || 'Unknown ComfyUI execution error';
            throw new FatalError(`ComfyUI execution failed: ${errMsg}`);
          }
          if (entry.outputs && Object.keys(entry.outputs).length > 0) {
            return entry.outputs;
          }
        }
      } catch (err) {
        if (err instanceof FatalError) throw err;
        // 轮询中的网络错误忽略，继续等待
      }
      await new Promise((r) => setTimeout(r, this.config.pollIntervalMs));
    }
    throw new RetryableError(
      `ComfyUI generation timed out after ${this.config.timeoutMs}ms`,
      { maxRetries: 2, retryDelayMs: 10_000 }
    );
  }

  private extractImageFilenames(outputs: Record<string, any>): string[] {
    const filenames: string[] = [];
    for (const nodeId in outputs) {
      const nodeOut = outputs[nodeId];
      if (nodeOut.images && Array.isArray(nodeOut.images)) {
        for (const img of nodeOut.images) {
          if (img.filename && img.type === 'output') {
            filenames.push(img.filename);
          }
        }
      }
    }
    return filenames;
  }

  private async downloadImage(filename: string): Promise<Buffer> {
    const url = `${this.config.baseUrl}/view?filename=${encodeURIComponent(filename)}&type=output`;
    const resp = await fetch(url);
    if (!resp.ok) {
      throw new FatalError(`Failed to download image ${filename}: ${resp.status}`);
    }
    return Buffer.from(await resp.arrayBuffer());
  }
}
