/**
 * AI 布局顾问
 * 调用 LLM API 分析界面布局并输出调整建议
 */

import { RetryableError, FatalError } from '../errors/types.js';

export interface LayoutAdjustment {
  /** 目标节点名称 */
  nodeName: string;
  /** 调整类型 */
  action: 'resize' | 'offset' | 'reposition' | 'scale';
  /** 新宽度（resize 时） */
  width?: number;
  /** 新高度（resize 时） */
  height?: number;
  /** X 偏移（offset 时，正数向右） */
  x?: number;
  /** Y 偏移（offset 时，正数向上） */
  y?: number;
  /** reposition 目标位置 */
  target?: 'left' | 'right' | 'top' | 'bottom' | 'center';
  /** 缩放比例（scale 时） */
  scaleX?: number;
  /** 缩放比例（scale 时） */
  scaleY?: number;
  /** 调整原因 */
  reason: string;
}

export interface LayoutAdvice {
  /** 布局调整建议 */
  adjustments: LayoutAdjustment[];
  /** 额外备注 */
  notes?: string;
}

export interface LayoutAdvisorOptions {
  /** OpenAI API Key */
  apiKey: string;
  /** API 基础 URL */
  baseUrl?: string;
  /** 模型名称 */
  model?: string;
  /** 风格描述 prompt */
  prompt: string;
  /** 布局文本描述 */
  layoutText: string;
  /** 可选：组件地图 base64 图片（用于 vision 模式） */
  componentMapBase64?: string;
  /** 超时毫秒 */
  timeoutMs?: number;
}

/**
 * AI 布局顾问
 * 基于布局文本（+可选组件图）生成结构不变前提下的布局调整建议
 */
export class LayoutAdvisor {
  private apiKey: string;
  private baseUrl: string;
  private model: string;
  private timeoutMs: number;

  constructor(config: {
    apiKey: string;
    baseUrl?: string;
    model?: string;
    timeoutMs?: number;
  }) {
    this.apiKey = config.apiKey;
    this.baseUrl = config.baseUrl ?? 'https://api.openai.com';
    this.model = config.model ?? 'gpt-4o';
    this.timeoutMs = config.timeoutMs ?? 60_000;
  }

  /**
   * 获取布局调整建议
   */
  async getAdvice(options: Omit<LayoutAdvisorOptions, 'apiKey' | 'baseUrl' | 'model' | 'timeoutMs'>): Promise<LayoutAdvice> {
    const systemPrompt = `You are a Cocos Creator 2.x UI layout expert and game art director.
Your task: analyze a UI prefab layout and suggest structural adjustments for a style change.

Rules:
1. DO NOT suggest adding, removing, or reparenting nodes. Keep the exact same node tree.
2. DO NOT suggest changes that would break existing code references (avoid renaming nodes).
3. Focus on: resizing elements, offsetting positions, or repositioning within the same parent.
4. All adjustments must preserve visual balance and alignment relationships.
5. When a button grows, adjacent panels should shrink accordingly. When a panel shrinks, its children should stay proportionally placed (do NOT rescale children unless explicitly needed).
6. Reposition "left" / "right" / "top" / "bottom" means aligning to that edge of the parent container while maintaining current margin.

Output MUST be valid JSON in this exact format:
{
  "adjustments": [
    {
      "nodeName": "string",
      "action": "resize|offset|reposition|scale",
      "width": number (optional),
      "height": number (optional),
      "x": number (optional),
      "y": number (optional),
      "target": "left|right|top|bottom|center" (optional, for reposition),
      "scaleX": number (optional),
      "scaleY": number (optional),
      "reason": "string"
    }
  ],
  "notes": "string (optional)"
}

Notes:
- For "resize": provide exact width and height in pixels.
- For "offset": provide x and y delta values (positive x = right, positive y = up in Cocos coordinates).
- For "reposition": provide target edge.
- For "scale": provide scaleX and scaleY multipliers.
- If no adjustments are needed, return {"adjustments": []}.`;

    const userContent: Array<
      | { type: 'text'; text: string }
      | { type: 'image_url'; image_url: { url: string } }
    > = [];

    const textBody = `Style prompt: "${options.prompt}"

## Layout Structure
\`\`\`
${options.layoutText}
\`\`\`

Please suggest layout adjustments for this style change. Output JSON only.`;

    userContent.push({ type: 'text', text: textBody });

    if (options.componentMapBase64) {
      userContent.push({
        type: 'image_url',
        image_url: { url: `data:image/png;base64,${options.componentMapBase64}` },
      });
    }

    const body = {
      model: this.model,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      temperature: 0.3,
      max_tokens: 2048,
      response_format: { type: 'json_object' },
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      clearTimeout(timeout);

      if (!response.ok) {
        const errText = await response.text().catch(() => response.statusText);
        if (response.status === 429 || response.status >= 500) {
          throw new RetryableError(`Layout advisor API error ${response.status}: ${errText}`, {
            maxRetries: 2,
            retryDelayMs: 2000,
          });
        }
        throw new FatalError(`Layout advisor API error ${response.status}: ${errText}`);
      }

      const data = (await response.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
        error?: { message?: string };
      };

      if (data.error) {
        throw new FatalError(`API returned error: ${data.error.message ?? JSON.stringify(data.error)}`);
      }

      const content = data.choices?.[0]?.message?.content;
      if (!content) {
        throw new FatalError('Layout advisor returned empty content');
      }

      return this.parseAdvice(content);
    } catch (err) {
      clearTimeout(timeout);
      if (err instanceof RetryableError || err instanceof FatalError) throw err;
      if (err instanceof Error && err.name === 'AbortError') {
        throw new RetryableError('Layout advisor request timeout', { maxRetries: 2, retryDelayMs: 2000 });
      }
      throw new FatalError(`Layout advisor failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private parseAdvice(content: string): LayoutAdvice {
    try {
      const parsed = JSON.parse(content) as Partial<LayoutAdvice>;
      const adjustments: LayoutAdjustment[] = [];

      if (Array.isArray(parsed.adjustments)) {
        for (const adj of parsed.adjustments) {
          if (!adj.nodeName || !adj.action) continue;

          const validActions = ['resize', 'offset', 'reposition', 'scale'] as const;
          if (!validActions.includes(adj.action)) continue;

          adjustments.push({
            nodeName: String(adj.nodeName),
            action: adj.action as LayoutAdjustment['action'],
            width: typeof adj.width === 'number' ? adj.width : undefined,
            height: typeof adj.height === 'number' ? adj.height : undefined,
            x: typeof adj.x === 'number' ? adj.x : undefined,
            y: typeof adj.y === 'number' ? adj.y : undefined,
            target: ['left', 'right', 'top', 'bottom', 'center'].includes(adj.target as string)
              ? (adj.target as LayoutAdjustment['target'])
              : undefined,
            scaleX: typeof adj.scaleX === 'number' ? adj.scaleX : undefined,
            scaleY: typeof adj.scaleY === 'number' ? adj.scaleY : undefined,
            reason: String(adj.reason ?? ''),
          });
        }
      }

      return {
        adjustments,
        notes: typeof parsed.notes === 'string' ? parsed.notes : undefined,
      };
    } catch {
      throw new FatalError('Layout advisor returned invalid JSON');
    }
  }
}
