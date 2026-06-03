import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import { LayoutAdvisor } from '../src/advisor/layout.js';
import { FatalError, RetryableError } from '../src/errors/types.js';

describe('LayoutAdvisor', () => {
  describe('parseAdvice', () => {
    it('should parse valid JSON advice', () => {
      const advisor = new LayoutAdvisor({ apiKey: 'test' });
      const content = JSON.stringify({
        adjustments: [
          {
            nodeName: 'btn_ok',
            action: 'resize',
            width: 200,
            height: 80,
            reason: 'Button needs to be larger for new style',
          },
          {
            nodeName: 'panel_bg',
            action: 'offset',
            x: 10,
            y: -5,
            reason: 'Shift slightly right',
          },
          {
            nodeName: 'title_label',
            action: 'reposition',
            target: 'center',
            reason: 'Center align title',
          },
        ],
        notes: 'Overall layout looks good',
      });

      // @ts-expect-error accessing private method for testing
      const result = advisor.parseAdvice(content);
      expect(result.adjustments).toHaveLength(3);
      expect(result.adjustments[0].nodeName).toBe('btn_ok');
      expect(result.adjustments[0].action).toBe('resize');
      expect(result.adjustments[0].width).toBe(200);
      expect(result.adjustments[1].action).toBe('offset');
      expect(result.adjustments[1].x).toBe(10);
      expect(result.adjustments[2].action).toBe('reposition');
      expect(result.adjustments[2].target).toBe('center');
      expect(result.notes).toBe('Overall layout looks good');
    });

    it('should filter out invalid actions', () => {
      const advisor = new LayoutAdvisor({ apiKey: 'test' });
      const content = JSON.stringify({
        adjustments: [
          { nodeName: 'btn_ok', action: 'resize', width: 100, reason: 'valid' },
          { nodeName: 'bad_btn', action: 'invalid_action', reason: 'should be filtered' },
          { nodeName: 'no_name', action: 'offset', x: 5, reason: 'missing nodeName??' },
        ],
      });

      // @ts-expect-error accessing private method for testing
      const result = advisor.parseAdvice(content);
      expect(result.adjustments).toHaveLength(2);
      expect(result.adjustments[0].action).toBe('resize');
      expect(result.adjustments[1].action).toBe('offset');
    });

    it('should return empty adjustments for empty JSON', () => {
      const advisor = new LayoutAdvisor({ apiKey: 'test' });
      const content = JSON.stringify({ adjustments: [] });

      // @ts-expect-error accessing private method for testing
      const result = advisor.parseAdvice(content);
      expect(result.adjustments).toHaveLength(0);
    });

    it('should throw FatalError for invalid JSON', () => {
      const advisor = new LayoutAdvisor({ apiKey: 'test' });

      // @ts-expect-error accessing private method for testing
      expect(() => advisor.parseAdvice('not valid json')).toThrow(FatalError);
    });

    it('should default missing reason to empty string', () => {
      const advisor = new LayoutAdvisor({ apiKey: 'test' });
      const content = JSON.stringify({
        adjustments: [{ nodeName: 'btn', action: 'scale', scaleX: 1.5, scaleY: 1.5 }],
      });

      // @ts-expect-error accessing private method for testing
      const result = advisor.parseAdvice(content);
      expect(result.adjustments[0].reason).toBe('');
    });
  });

  describe('getAdvice with mocked fetch', () => {
    let originalFetch: typeof globalThis.fetch;

    beforeAll(() => {
      originalFetch = globalThis.fetch;
    });

    afterAll(() => {
      globalThis.fetch = originalFetch;
    });

    it('should return advice on successful API call', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({
          choices: [{ message: { content: JSON.stringify({ adjustments: [{ nodeName: 'btn', action: 'resize', width: 200, height: 80, reason: 'test' }] }) } }],
        }),
      });

      const advisor = new LayoutAdvisor({ apiKey: 'test-key', baseUrl: 'https://test.api' });
      const result = await advisor.getAdvice({ prompt: 'test', layoutText: 'root\n  btn' });

      expect(result.adjustments).toHaveLength(1);
      expect(result.adjustments[0].nodeName).toBe('btn');
    });

    it('should throw RetryableError on 429', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
        text: async () => 'rate limited',
      });

      const advisor = new LayoutAdvisor({ apiKey: 'test-key' });
      await expect(advisor.getAdvice({ prompt: 'test', layoutText: 'root' })).rejects.toThrow(RetryableError);
    });

    it('should throw FatalError on 4xx errors', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 400,
        statusText: 'Bad Request',
        text: async () => 'invalid request',
      });

      const advisor = new LayoutAdvisor({ apiKey: 'test-key' });
      await expect(advisor.getAdvice({ prompt: 'test', layoutText: 'root' })).rejects.toThrow(FatalError);
    });

    it('should throw RetryableError on timeout', async () => {
      globalThis.fetch = vi.fn().mockImplementation(() => {
        const err = new Error('The operation was aborted');
        err.name = 'AbortError';
        throw err;
      });

      const advisor = new LayoutAdvisor({ apiKey: 'test-key', timeoutMs: 10 });
      await expect(advisor.getAdvice({ prompt: 'test', layoutText: 'root' })).rejects.toThrow(RetryableError);
    });

    it('should throw FatalError when API returns error object', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ error: { message: 'model not found' } }),
      });

      const advisor = new LayoutAdvisor({ apiKey: 'test-key' });
      await expect(advisor.getAdvice({ prompt: 'test', layoutText: 'root' })).rejects.toThrow(FatalError);
    });

    it('should throw FatalError when response content is empty', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ choices: [{ message: {} }] }),
      });

      const advisor = new LayoutAdvisor({ apiKey: 'test-key' });
      await expect(advisor.getAdvice({ prompt: 'test', layoutText: 'root' })).rejects.toThrow(FatalError);
    });
  });
});
