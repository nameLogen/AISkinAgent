/**
 * 三级错误体系
 * Retryable: 指数退避重试（API 超时、网络抖动）
 * Fatal: 立即中止 + 完整回滚（JSON 损坏、磁盘满、UUID 冲突）
 * Partial: 跳过当前组件继续（单个 sprite 下载失败、单个组件生成失败）
 */

export enum ErrorSeverity {
  RETRYABLE = 'retryable',
  FATAL = 'fatal',
  PARTIAL = 'partial',
}

export abstract class SkinError extends Error {
  abstract readonly severity: ErrorSeverity;
  readonly context?: Record<string, unknown>;

  constructor(message: string, context?: Record<string, unknown>) {
    super(message);
    this.name = this.constructor.name;
    this.context = context;
  }
}

/** 可重试错误：API 超时、网络错误、临时服务不可用 */
export class RetryableError extends SkinError {
  readonly severity = ErrorSeverity.RETRYABLE;
  readonly maxRetries: number;
  readonly retryDelayMs: number;

  constructor(
    message: string,
    options: { maxRetries?: number; retryDelayMs?: number; context?: Record<string, unknown> } = {}
  ) {
    super(message, options.context);
    this.maxRetries = options.maxRetries ?? 3;
    this.retryDelayMs = options.retryDelayMs ?? 1000;
  }
}

/** 致命错误：无法恢复，必须中止任务并回滚 */
export class FatalError extends SkinError {
  readonly severity = ErrorSeverity.FATAL;
}

/** 局部错误：单个组件/步骤失败，跳过继续处理其他 */
export class PartialError extends SkinError {
  readonly severity = ErrorSeverity.PARTIAL;
  readonly componentName?: string;

  constructor(message: string, componentName?: string, context?: Record<string, unknown>) {
    super(message, context);
    this.componentName = componentName;
  }
}
