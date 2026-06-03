/**
 * AI 皮肤生成器统一接口
 * 所有 AI 服务（Image2/Seedance/ComfyUI）通过适配器实现此接口
 */

export interface GenerationOptions {
  /** 风格描述 prompt */
  prompt: string;
  /** 输出图片宽度 */
  width: number;
  /** 输出图片高度 */
  height: number;
  /** 可选：负面 prompt */
  negativePrompt?: string;
  /** 可选：额外参数（各适配器自行解析） */
  extra?: Record<string, unknown>;
}

export interface PreviewOptions extends GenerationOptions {
  /** 生成预览变体数量 */
  count: number;
}

export interface ComponentOptions extends GenerationOptions {
  /** 风格锚定参考图（母版或参考风格图），可选 */
  referenceImage?: Buffer;
  /** 原组件图（用于 img2img） */
  sourceImage: Buffer;
  /** 创意自由度 1-10（用于调整 prompt 约束强度） */
  creativity?: number;
}

/**
 * AI 皮肤生成器接口
 * 业务代码只依赖此接口，不依赖具体 API 实现
 */
export interface AISkinGenerator {
  /** 生成名称 */
  readonly name: string;

  /** 是否支持风格锚定 */
  supportsStyleAnchoring(): boolean;

  /**
   * 生成风格预览变体
   * @param sourceImage 原始界面截图/组件地图
   * @param options 生成选项
   * @returns 预览图片 Buffer 数组
   */
  generatePreview(sourceImage: Buffer, options: PreviewOptions): Promise<Buffer[]>;

  /**
   * 生成单个组件的新皮肤
   * @param options 包含参考图、原图、尺寸等
   * @returns 生成图片 Buffer
   */
  generateComponent(options: ComponentOptions): Promise<Buffer>;

  /**
   * 验证 API 连接和额度
   * @throws RetryableError 或 FatalError
   */
  healthCheck(): Promise<void>;
}

/** 适配器工厂 */
export interface AdapterFactory {
  createAdapter(type: string, config: Record<string, unknown>): AISkinGenerator | Promise<AISkinGenerator>;
}
