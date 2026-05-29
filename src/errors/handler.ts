import {
  SkinError,
  ErrorSeverity,
  RetryableError,
  FatalError,
  PartialError,
} from './types.js';

export interface RollbackAction {
  execute(): Promise<void>;
  description: string;
}

export interface ErrorHandlerOptions {
  onFatal?: (error: FatalError) => Promise<void>;
  onPartial?: (error: PartialError) => Promise<void>;
  onRetryable?: (error: RetryableError, attempt: number) => Promise<void>;
}

/**
 * 统一错误处理器
 * 根据错误严重级别执行不同策略：
 * - Retryable: 指数退避重试
 * - Fatal: 执行完整回滚后抛出
 * - Partial: 记录并继续
 */
export class ErrorHandler {
  private rollbacks: RollbackAction[] = [];
  private partialErrors: PartialError[] = [];
  private options: ErrorHandlerOptions;

  constructor(options: ErrorHandlerOptions = {}) {
    this.options = options;
  }

  /** 注册回滚动作，按 LIFO 顺序执行 */
  registerRollback(action: RollbackAction): void {
    this.rollbacks.push(action);
  }

  /** 获取已收集的局部错误 */
  getPartialErrors(): PartialError[] {
    return [...this.partialErrors];
  }

  /**
   * 处理错误，根据严重级别执行对应策略
   * @returns 如果是 Retryable 且重试成功，返回 undefined；否则抛出错误
   */
  async handle<T>(
    fn: () => Promise<T>,
    rollbackContext?: { description: string; action: () => Promise<void> }
  ): Promise<T> {
    if (rollbackContext) {
      this.registerRollback({
        description: rollbackContext.description,
        execute: rollbackContext.action,
      });
    }

    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof SkinError)) {
        // 非 SkinError 包装为 FatalError
        const wrapped = new FatalError(
          error instanceof Error ? error.message : String(error)
        );
        await this.executeFatal(wrapped);
        throw wrapped;
      }

      switch (error.severity) {
        case ErrorSeverity.RETRYABLE:
          return this.handleRetryable(error as RetryableError, fn);
        case ErrorSeverity.FATAL:
          await this.executeFatal(error as FatalError);
          throw error;
        case ErrorSeverity.PARTIAL:
          return this.handlePartial(error as PartialError);
        default:
          throw error;
      }
    }
  }

  private async handleRetryable<T>(
    error: RetryableError,
    fn: () => Promise<T>
  ): Promise<T> {
    let lastError = error;
    for (let attempt = 1; attempt <= error.maxRetries; attempt++) {
      await this.options.onRetryable?.(error, attempt);
      const delay = error.retryDelayMs * Math.pow(2, attempt - 1);
      await sleep(delay);
      try {
        return await fn();
      } catch (retryError) {
        if (retryError instanceof RetryableError) {
          lastError = retryError;
        } else {
          throw retryError;
        }
      }
    }
    // 重试耗尽，升级为 FatalError
    const upgraded = new FatalError(
      `Retryable error exhausted after ${error.maxRetries} attempts: ${lastError.message}`,
      lastError.context
    );
    await this.executeFatal(upgraded);
    throw upgraded;
  }

  private async handlePartial<T>(error: PartialError): Promise<T> {
    this.partialErrors.push(error);
    await this.options.onPartial?.(error);
    // Partial 错误返回 undefined，调用方需判断
    return undefined as T;
  }

  private async executeFatal(error: FatalError): Promise<void> {
    await this.options.onFatal?.(error);
    // 按 LIFO 顺序执行回滚
    const failures: string[] = [];
    while (this.rollbacks.length > 0) {
      const action = this.rollbacks.pop()!;
      try {
        await action.execute();
      } catch (rollbackError) {
        failures.push(
          `${action.description}: ${
            rollbackError instanceof Error ? rollbackError.message : String(rollbackError)
          }`
        );
      }
    }
    if (failures.length > 0) {
      console.error('Rollback failures:', failures);
    }
  }

  /** 清理所有状态 */
  reset(): void {
    this.rollbacks = [];
    this.partialErrors = [];
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
