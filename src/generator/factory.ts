import { AISkinGenerator, AdapterFactory } from './interface.js';
import { Image2Adapter, Image2AdapterConfig } from './adapters/image2.js';
import { ComfyUIAdapter, ComfyUIAdapterConfig } from './adapters/comfyui.js';
import { BailianAdapter, BailianAdapterConfig } from './adapters/bailian.js';
import { FatalError } from '../errors/types.js';

export class DefaultAdapterFactory implements AdapterFactory {
  async createAdapter(type: string, config: Record<string, unknown>): Promise<AISkinGenerator> {
    switch (type) {
      case 'image2':
      case 'seedance':
        return new Image2Adapter(config as unknown as Image2AdapterConfig);
      case 'comfyui':
      case 'comfy':
        return new ComfyUIAdapter(config as unknown as ComfyUIAdapterConfig);
      case 'bailian':
      case 'wan':
      case 'dashscope':
        return new BailianAdapter(config as unknown as BailianAdapterConfig);
      case 'mock': {
        // Dynamic import for ESM compatibility
        const { MockGenerator } = await import('./adapters/mock.js');
        return new MockGenerator();
      }
      default:
        throw new FatalError(`Unknown adapter type: ${type}`);
    }
  }
}
