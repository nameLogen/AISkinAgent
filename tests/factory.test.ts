import { describe, it, expect } from 'vitest';
import { DefaultAdapterFactory } from '../src/generator/factory.js';
import { Image2Adapter } from '../src/generator/adapters/image2.js';
import { ComfyUIAdapter } from '../src/generator/adapters/comfyui.js';
import { MockGenerator } from '../src/generator/adapters/mock.js';

describe('DefaultAdapterFactory', () => {
  const factory = new DefaultAdapterFactory();

  it('should create Image2 adapter', async () => {
    const adapter = await factory.createAdapter('image2', { baseUrl: 'http://test', apiKey: 'key' });
    expect(adapter).toBeInstanceOf(Image2Adapter);
    expect(adapter.name).toBe('OpenAI GPT Image-2');
  });

  it('should create ComfyUI adapter', async () => {
    const adapter = await factory.createAdapter('comfyui', { baseUrl: 'http://test' });
    expect(adapter).toBeInstanceOf(ComfyUIAdapter);
    expect(adapter.name).toBe('ComfyUI');
  });

  it('should create Mock adapter', async () => {
    const adapter = await factory.createAdapter('mock', {});
    expect(adapter).toBeInstanceOf(MockGenerator);
    expect(adapter.name).toBe('Mock/Local');
  });

  it('should throw for unknown type', async () => {
    await expect(factory.createAdapter('unknown', {})).rejects.toThrow('Unknown adapter type');
  });
});
