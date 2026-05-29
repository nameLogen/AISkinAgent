import { readFile, writeFile, access } from 'fs/promises';
import { join, dirname, basename } from 'path';
import { randomUUID } from 'crypto';
import { FatalError } from '../errors/types.js';

export interface MetaGenerationOptions {
  /** 输出文件路径 */
  outputPath: string;
  /** 用于复制的模板 .meta 文件路径 */
  templatePath: string;
  /** 可选：指定 UUID，否则自动生成 */
  uuid?: string;
}

export interface MetaCloneOptions {
  /** 源 .meta 文件路径 */
  sourceMetaPath: string;
  /** 输出文件路径 */
  outputPath: string;
  /** 新资源的 UUID */
  newAssetUuid: string;
  /** 可选：覆盖 border 值 */
  borders?: { top: number; bottom: number; left: number; right: number };
}

/**
 * .meta 文件生成器
 * 从现有模板复制并替换关键字段，确保 Cocos Creator 能正确识别新资源
 */
export class MetaGenerator {
  /**
   * 生成 .meta 文件
   * 策略：复制模板 → 替换 uuid → 删除 subMetas → 重置 trimThreshold → 保留格式字段
   */
  async generate(options: MetaGenerationOptions): Promise<string> {
    const { outputPath, templatePath, uuid } = options;

    // 读取模板
    let templateContent: string;
    try {
      templateContent = await readFile(templatePath, 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to read .meta template: ${templatePath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    let meta: Record<string, unknown>;
    try {
      meta = JSON.parse(templateContent);
    } catch (err) {
      throw new FatalError(`Invalid JSON in .meta template: ${templatePath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    // 生成新 UUID
    const newUuid = uuid || this.generateCocosUuid();

    // 替换字段
    meta['uuid'] = newUuid;
    delete meta['subMetas'];
    meta['trimThreshold'] = 1;

    // 确保必要字段存在
    if (!meta['ver']) meta['ver'] = '1.0.0';
    if (!meta['type']) meta['type'] = 'sprite';
    if (!meta['wrapMode']) meta['wrapMode'] = 'clamp';
    if (!meta['filterMode']) meta['filterMode'] = 'bilinear';
    if (!meta['format']) meta['format'] = 1;

    // 写入
    try {
      await writeFile(outputPath, JSON.stringify(meta, null, 2), 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to write .meta file: ${outputPath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    return newUuid;
  }

  /**
   * 生成 Cocos Creator 兼容的 UUID
   * Cocos 使用标准 UUID v4 格式：xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
   */
  generateCocosUuid(): string {
    return randomUUID();
  }

  /**
   * 克隆源 .meta 文件，保留 subMetas 和 border 信息
   * 用于 AI 生成的新图片保留原图的 9-slice 等属性
   */
  async cloneFromSource(options: MetaCloneOptions): Promise<string> {
    const { sourceMetaPath, outputPath, newAssetUuid, borders } = options;

    let content: string;
    try {
      content = await readFile(sourceMetaPath, 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to read source .meta: ${sourceMetaPath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    let meta: Record<string, unknown>;
    try {
      meta = JSON.parse(content);
    } catch (err) {
      throw new FatalError(`Invalid JSON in source .meta: ${sourceMetaPath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    // Replace top-level uuid
    meta['uuid'] = newAssetUuid;

    // Replace rawTextureUuid in subMetas to point to the new asset
    if (meta['subMetas'] && typeof meta['subMetas'] === 'object') {
      const subMetas = meta['subMetas'] as Record<string, Record<string, unknown>>;
      for (const [, subMeta] of Object.entries(subMetas)) {
        subMeta['rawTextureUuid'] = newAssetUuid;
        // Update borders if provided
        if (borders) {
          subMeta['borderTop'] = borders.top;
          subMeta['borderBottom'] = borders.bottom;
          subMeta['borderLeft'] = borders.left;
          subMeta['borderRight'] = borders.right;
        }
      }
    }

    try {
      await writeFile(outputPath, JSON.stringify(meta, null, 2), 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to write cloned .meta: ${outputPath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    return newAssetUuid;
  }

  /**
   * 生成一个基本的 sprite .meta 文件（无需模板）
   * 用于内置资源或没有模板的情况
   */
  async generatePlain(options: { outputPath: string; uuid?: string; borders?: { top: number; bottom: number; left: number; right: number } }): Promise<string> {
    const newUuid = options.uuid || this.generateCocosUuid();
    const subMetaName = basename(options.outputPath).replace('.meta', '').replace(/\.png$|\.jpg$/, '');
    const meta: Record<string, unknown> = {
      ver: '1.0.0',
      uuid: newUuid,
      importer: 'texture',
      type: 'sprite',
      wrapMode: 'clamp',
      filterMode: 'bilinear',
      format: 1,
      trimThreshold: 1,
      mipmaps: false,
      subMetas: {
        [subMetaName]: {
          ver: '1.0.6',
          uuid: this.generateCocosUuid(),
          importer: 'sprite-frame',
          rawTextureUuid: newUuid,
          trimType: 'auto',
          trimThreshold: 1,
          rotated: false,
          offsetX: 0,
          offsetY: 0,
          trimX: 0,
          trimY: 0,
          width: 100,
          height: 100,
          rawWidth: 100,
          rawHeight: 100,
          borderTop: options.borders?.top ?? 0,
          borderBottom: options.borders?.bottom ?? 0,
          borderLeft: options.borders?.left ?? 0,
          borderRight: options.borders?.right ?? 0,
          subMetas: {},
        },
      },
    };

    try {
      await writeFile(options.outputPath, JSON.stringify(meta, null, 2), 'utf-8');
    } catch (err) {
      throw new FatalError(`Failed to write .meta file: ${options.outputPath}`, {
        originalError: err instanceof Error ? err.message : String(err),
      });
    }

    return newUuid;
  }

  /**
   * 查找项目中最适合作为模板的 .meta 文件
   * 策略：扫描项目中所有 PNG/JPG 的 .meta，找一个包含 sprite-frame subMeta 的
   */
  async findTemplate(projectPath: string): Promise<string> {
    const { readdir, stat } = await import('fs/promises');

    async function scanDir(dir: string): Promise<string[]> {
      const results: string[] = [];
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        const fullPath = join(dir, entry.name);
        if (entry.isDirectory()) {
          results.push(...await scanDir(fullPath));
        } else if (entry.isFile() && entry.name.endsWith('.png.meta')) {
          results.push(fullPath);
        }
      }
      return results;
    }

    const candidates = await scanDir(join(projectPath, 'assets'));

    for (const candidate of candidates) {
      try {
        const content = await readFile(candidate, 'utf-8');
        const meta = JSON.parse(content);
        // 找包含 sprite-frame subMeta 的 .meta（这是标准的 Cocos sprite .meta）
        if (meta.subMetas) {
          for (const subMeta of Object.values(meta.subMetas)) {
            const sm = subMeta as Record<string, unknown>;
            if (sm.importer === 'sprite-frame') {
              return candidate;
            }
          }
        }
      } catch {
        continue;
      }
    }

    throw new FatalError(
      `Could not find a suitable .meta template in project: ${projectPath}. ` +
      'Please ensure the project has at least one PNG sprite with a .meta file.'
    );
  }
}
