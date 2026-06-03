/**
 * 配置管理系统
 *
 * 优先级（高到低）：
 * 1. CLI 参数
 * 2. 环境变量（CCAS_* 前缀）
 * 3. 项目配置文件（.cocos-ai-skinrc.json）
 * 4. 用户配置文件（~/.cocos-ai-skinrc.json）
 * 5. 默认值
 *
 * 配置校验使用 zod Schema，启动时即验证，失败立即报错。
 */

import { z } from 'zod';
import { cosmiconfigSync } from 'cosmiconfig';
import { resolve } from 'path';

// ─── Zod Schema ──────────────────────────────────────────────

export const configSchema = z.object({
  // 路径相关
  projectPath: z.string().min(1).default('.'),
  prefabPath: z.string().optional(),
  prefabDir: z.string().optional(),
  workspaceRoot: z.string().default('./workspace'),
  // 核心参数
  prompt: z.preprocess((val) => (val === '' ? undefined : val), z.string().min(1).optional()),

  // AI API 相关
  apiKey: z.string().optional(),
  apiBaseUrl: z.string().url().or(z.literal('')).default(''),

  // 模式与行为
  mock: z.boolean().default(false),
  dryRun: z.boolean().default(false),
  skipColors: z.boolean().default(false),
  refreshCache: z.boolean().default(false),
  force: z.boolean().default(false),

  // 数值参数
  concurrency: z.number().int().min(1).max(32).default(4),
  retries: z.number().int().min(0).max(10).default(2),
  creativity: z.number().int().min(1).max(10).default(5),
  previewCount: z.number().int().min(0).max(10).default(0),
  autoSelect: z.number().int().min(0).optional(),

  // 颜色
  targetColor: z
    .string()
    .regex(/^#?[0-9A-Fa-f]{6}$/)
    .optional(),

  // 输出
  outputJson: z.string().optional(),

  // 适配器选择
  comfyui: z.boolean().default(false),
  comfyuiWorkflow: z.string().optional(),
  comfyuiNodeMap: z.string().optional(),
  bailian: z.boolean().default(false),

  // 功能开关
  enableLayoutAdvisor: z.boolean().default(false),

  // 版本管理子命令
  markActive: z.string().optional(),
  version: z.number().int().optional(),

  // 应用子命令
  apply: z.string().optional(),

  // 预览解析子命令
  parsePreview: z.boolean().default(false),

  // 日志
  logLevel: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal']).default('info'),
  logFile: z.string().optional(),

  // 其他
  help: z.boolean().default(false),
});

export type Config = z.infer<typeof configSchema>;

// ─── 环境变量映射 ────────────────────────────────────────────

const envMapping: Record<string, string> = {
  CCAS_PROJECT_PATH: 'projectPath',
  CCAS_PREFAB_PATH: 'prefabPath',
  CCAS_PREFAB_DIR: 'prefabDir',
  CCAS_WORKSPACE_ROOT: 'workspaceRoot',
  CCAS_API_KEY: 'apiKey',
  CCAS_API_URL: 'apiBaseUrl',
  CCAS_MOCK: 'mock',
  CCAS_DRY_RUN: 'dryRun',
  CCAS_SKIP_COLORS: 'skipColors',
  CCAS_REFRESH_CACHE: 'refreshCache',
  CCAS_FORCE: 'force',
  CCAS_CONCURRENCY: 'concurrency',
  CCAS_RETRIES: 'retries',
  CCAS_CREATIVITY: 'creativity',
  CCAS_PREVIEW_COUNT: 'previewCount',
  CCAS_AUTO_SELECT: 'autoSelect',
  CCAS_TARGET_COLOR: 'targetColor',
  CCAS_OUTPUT_JSON: 'outputJson',
  CCAS_COMFYUI: 'comfyui',
  CCAS_COMFYUI_WORKFLOW: 'comfyuiWorkflow',
  CCAS_COMFYUI_NODE_MAP: 'comfyuiNodeMap',
  CCAS_BAILIAN: 'bailian',
  CCAS_ENABLE_LAYOUT_ADVISOR: 'enableLayoutAdvisor',
  CCAS_LOG_LEVEL: 'logLevel',
  CCAS_LOG_FILE: 'logFile',

  // 兼容 OpenAI 官方环境变量
  OPENAI_API_KEY: 'apiKey',
};

function parseEnvValue(key: string, raw: string): unknown {
  const boolKeys = ['mock', 'dryRun', 'skipColors', 'refreshCache', 'force', 'comfyui', 'bailian', 'enableLayoutAdvisor'];
  const numKeys = ['concurrency', 'retries', 'creativity', 'previewCount', 'autoSelect', 'version'];

  if (boolKeys.includes(key)) {
    return raw === '1' || raw.toLowerCase() === 'true';
  }
  if (numKeys.includes(key)) {
    const n = parseInt(raw, 10);
    return isNaN(n) ? undefined : n;
  }
  return raw;
}

function loadFromEnv(): Partial<Config> {
  const result: Record<string, unknown> = {};
  for (const [envKey, configKey] of Object.entries(envMapping)) {
    const raw = process.env[envKey];
    if (raw !== undefined) {
      result[configKey] = parseEnvValue(configKey, raw);
    }
  }
  return result;
}

// ─── 配置文件加载 ────────────────────────────────────────────

function loadFromFile(cwd: string): Partial<Config> {
  const explorer = cosmiconfigSync('cocos-ai-skin', {
    searchPlaces: [
      '.cocos-ai-skinrc.json',
      '.cocos-ai-skinrc',
      'cocos-ai-skin.config.json',
      'package.json',
    ],
  });

  const result = explorer.search(cwd);
  if (result && result.config) {
    // package.json 中配置可能在 "cocos-ai-skin" 字段下
    const config =
      typeof result.config === 'object' && 'cocos-ai-skin' in result.config
        ? (result.config as Record<string, unknown>)['cocos-ai-skin']
        : result.config;
    return (config ?? {}) as Partial<Config>;
  }
  return {};
}

// ─── 合并与校验 ──────────────────────────────────────────────

export interface ConfigSource {
  /** 文件配置 */
  file: Partial<Config>;
  /** 环境变量 */
  env: Partial<Config>;
  /** CLI 参数 */
  cli: Partial<Config>;
}

/**
 * 加载并合并配置
 * @param cwd 项目根目录（用于搜索配置文件）
 * @param cliArgs CLI 传入的原始参数对象
 * @returns 校验后的配置 + 配置来源（用于调试）
 */
export function loadConfig(cwd: string, cliArgs: Record<string, unknown> = {}): { config: Config; source: ConfigSource } {
  const file = loadFromFile(cwd);
  const env = loadFromEnv();

  // 清理 cliArgs：去除 undefined 值和 _ 开头的内部字段
  const cleanCli: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(cliArgs)) {
    if (v !== undefined && !k.startsWith('_')) {
      cleanCli[k] = v;
    }
  }

  // 合并：CLI > 环境变量 > 配置文件 > 默认值
  const merged = configSchema.parse({
    ...file,
    ...env,
    ...cleanCli,
  });

  // 路径规范化
  const config = {
    ...merged,
    projectPath: resolve(cwd, merged.projectPath),
    workspaceRoot: resolve(cwd, merged.workspaceRoot),
    ...(merged.outputJson ? { outputJson: resolve(cwd, merged.outputJson) } : {}),
    ...(merged.comfyuiWorkflow ? { comfyuiWorkflow: resolve(cwd, merged.comfyuiWorkflow) } : {}),
  };

  return { config, source: { file, env, cli: cleanCli as Partial<Config> } };
}

/**
 * 安全加载 API Key
 * 优先级：CLI --api-key > CCAS_API_KEY / OPENAI_API_KEY 环境变量
 */
export function resolveApiKey(cliKey?: string): string | undefined {
  if (cliKey) return cliKey;
  return process.env.CCAS_API_KEY || process.env.OPENAI_API_KEY || undefined;
}
