import { describe, it, expect } from 'vitest';
import {
  RetryableError,
  FatalError,
  PartialError,
  ErrorSeverity,
} from '../src/errors/types.js';
import { ErrorHandler } from '../src/errors/handler.js';

describe('Error System', () => {
  it('should create RetryableError with correct severity', () => {
    const err = new RetryableError('timeout', { maxRetries: 3 });
    expect(err.severity).toBe(ErrorSeverity.RETRYABLE);
    expect(err.maxRetries).toBe(3);
  });

  it('should create FatalError with correct severity', () => {
    const err = new FatalError('disk full');
    expect(err.severity).toBe(ErrorSeverity.FATAL);
  });

  it('should create PartialError with component name', () => {
    const err = new PartialError('sprite not found', 'btn_ok');
    expect(err.severity).toBe(ErrorSeverity.PARTIAL);
    expect(err.componentName).toBe('btn_ok');
  });
});

describe('ErrorHandler', () => {
  it('should execute successful function without error', async () => {
    const handler = new ErrorHandler();
    const result = await handler.handle(() => Promise.resolve(42));
    expect(result).toBe(42);
  });

  it('should retry RetryableError and succeed', async () => {
    const handler = new ErrorHandler();
    let attempts = 0;
    const result = await handler.handle(async () => {
      attempts++;
      if (attempts < 3) {
        throw new RetryableError('retry me', { maxRetries: 3, retryDelayMs: 10 });
      }
      return 'success';
    });
    expect(result).toBe('success');
    expect(attempts).toBe(3);
  });

  it('should execute rollback on FatalError', async () => {
    const handler = new ErrorHandler();
    let rolledBack = false;

    handler.registerRollback({
      description: 'test rollback',
      execute: async () => {
        rolledBack = true;
      },
    });

    await expect(
      handler.handle(() => Promise.reject(new FatalError('boom')))
    ).rejects.toThrow('boom');

    expect(rolledBack).toBe(true);
  });

  it('should collect PartialError and continue', async () => {
    const handler = new ErrorHandler();
    const result = await handler.handle(() => {
      throw new PartialError('skipped', 'item1');
    });
    expect(result).toBeUndefined();
    expect(handler.getPartialErrors()).toHaveLength(1);
    expect(handler.getPartialErrors()[0].componentName).toBe('item1');
  });
});
