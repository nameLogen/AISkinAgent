/**
 * 结构化日志系统
 *
 * 基于 pino 的日志实现，支持：
 * - 日志级别：trace / debug / info / warn / error / fatal
 * - Trace ID：贯穿整个换皮流程，便于排查问题
 * - CLI 模式：彩色终端输出 + 可选文件日志
 * - GUI 模式：结构化 JSON 日志，便于事件推送
 * - 上下文绑定：通过 child logger 传递 traceId 和任务信息
 */

import { randomUUID } from 'crypto';
import { resolve } from 'path';
import pino from 'pino';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface LoggerOptions {
  /** 日志级别 */
  level?: LogLevel;
  /** 是否启用彩色终端输出（CLI 模式） */
  pretty?: boolean;
  /** 日志文件路径（可选） */
  logFile?: string;
  /** 基础上下文（如 app 版本） */
  baseContext?: Record<string, unknown>;
}

/** 全局 logger 实例 */
let rootLogger: pino.Logger | null = null;

/**
 * 初始化根 logger
 * 应在应用启动时调用一次
 */
export function initLogger(options: LoggerOptions = {}): void {
  const { level = 'info', pretty = true, logFile, baseContext } = options;

  const targets: Array<{ target: string; options?: Record<string, unknown>; level?: LogLevel }> = [];

  if (pretty) {
    targets.push({
      target: 'pino-pretty',
      options: {
        colorize: true,
        translateTime: 'SYS:yyyy-mm-dd HH:MM:ss.l',
        ignore: 'pid,hostname',
        messageFormat: '{traceId} {msg}',
      },
      level,
    });
  } else {
    targets.push({
      target: 'pino/file',
      options: { destination: 1 }, // stdout
      level,
    });
  }

  if (logFile) {
    targets.push({
      target: 'pino/file',
      options: { destination: resolve(logFile), mkdir: true },
      level,
    });
  }

  rootLogger = pino({
    level,
    base: {
      ...baseContext,
      pid: process.pid,
    },
    redact: {
      paths: ['apiKey', '*.apiKey', 'headers.authorization', 'context.apiKey'],
      censor: '[REDACTED]',
    },
  }, pino.transport({ targets }));
}

/** 获取当前根 logger */
function getRootLogger(): pino.Logger {
  if (!rootLogger) {
    // 懒初始化，使用默认配置
    initLogger();
  }
  return rootLogger!;
}

/** 生成新的 Trace ID */
export function generateTraceId(): string {
  return randomUUID().slice(0, 8) + '-' + Date.now().toString(36);
}

/**
 * 获取带上下文的 logger
 * @param traceId 流程追踪 ID
 * @param context 额外上下文（如 taskId, prefabName）
 */
export function getLogger(traceId?: string, context?: Record<string, unknown>): Logger {
  const base: Record<string, unknown> = {};
  if (traceId) base.traceId = traceId;
  if (context) Object.assign(base, context);

  const child = getRootLogger().child(base);
  return wrapLogger(child);
}

/** Logger 接口，兼容 console 风格 */
export interface Logger {
  trace: (msg: string, obj?: Record<string, unknown>) => void;
  debug: (msg: string, obj?: Record<string, unknown>) => void;
  info: (msg: string, obj?: Record<string, unknown>) => void;
  warn: (msg: string, obj?: Record<string, unknown>) => void;
  error: (msg: string, obj?: Record<string, unknown>) => void;
  fatal: (msg: string, obj?: Record<string, unknown>) => void;
  /** 创建子 logger，继承当前上下文 */
  child: (context: Record<string, unknown>) => Logger;
}

function wrapLogger(pinoLogger: pino.Logger): Logger {
  return {
    trace: (msg: string, obj?: Record<string, unknown>) => {
      if (obj) pinoLogger.trace(obj, msg);
      else pinoLogger.trace(msg);
    },
    debug: (msg: string, obj?: Record<string, unknown>) => {
      if (obj) pinoLogger.debug(obj, msg);
      else pinoLogger.debug(msg);
    },
    info: (msg: string, obj?: Record<string, unknown>) => {
      if (obj) pinoLogger.info(obj, msg);
      else pinoLogger.info(msg);
    },
    warn: (msg: string, obj?: Record<string, unknown>) => {
      if (obj) pinoLogger.warn(obj, msg);
      else pinoLogger.warn(msg);
    },
    error: (msg: string, obj?: Record<string, unknown>) => {
      if (obj) pinoLogger.error(obj, msg);
      else pinoLogger.error(msg);
    },
    fatal: (msg: string, obj?: Record<string, unknown>) => {
      if (obj) pinoLogger.fatal(obj, msg);
      else pinoLogger.fatal(msg);
    },
    child: (context: Record<string, unknown>) => wrapLogger(pinoLogger.child(context)),
  };
}

/** 兼容旧代码的 console 风格日志（不推荐新代码使用） */
export const compatLogger: Logger = {
  trace: (msg: string, obj?: Record<string, unknown>) => {
    if (obj) getRootLogger().trace(obj, msg);
    else getRootLogger().trace(msg);
  },
  debug: (msg: string, obj?: Record<string, unknown>) => {
    if (obj) getRootLogger().debug(obj, msg);
    else getRootLogger().debug(msg);
  },
  info: (msg: string, obj?: Record<string, unknown>) => {
    if (obj) getRootLogger().info(obj, msg);
    else getRootLogger().info(msg);
  },
  warn: (msg: string, obj?: Record<string, unknown>) => {
    if (obj) getRootLogger().warn(obj, msg);
    else getRootLogger().warn(msg);
  },
  error: (msg: string, obj?: Record<string, unknown>) => {
    if (obj) getRootLogger().error(obj, msg);
    else getRootLogger().error(msg);
  },
  fatal: (msg: string, obj?: Record<string, unknown>) => {
    if (obj) getRootLogger().fatal(obj, msg);
    else getRootLogger().fatal(msg);
  },
  child: (context: Record<string, unknown>) => getLogger(undefined, context),
};
