import { readFile, readdir, writeFile } from 'fs/promises';
import { join } from 'path';
import { existsSync, readFileSync } from 'fs';
import { compatLogger as log } from '../logger.js';

/** 缓存文件路径 */
const CACHE_FILE = '.asset-resolver-cache.json';

export interface SpriteFrameMetaInfo {
  metaPath: string;
  subMetaName: string;
  borderTop: number;
  borderBottom: number;
  borderLeft: number;
  borderRight: number;
  rawTextureUuid?: string;
}

export class AssetResolver {
  /** spriteFrame UUID → absolute path to image (.png/.jpg) */
  private uuidMap = new Map<string, string>();
  /** spriteFrame UUID → meta file path */
  private metaPathMap = new Map<string, string>();

  constructor(private projectRoot: string) {}

  async load(): Promise<void> {
    const start = performance.now();

    // Try to load from cache first
    const cachePath = join(this.projectRoot, CACHE_FILE);
    const CACHE_TTL_MS = 3600_000; // 1 hour

    if (existsSync(cachePath)) {
      try {
        const cacheRaw = await readFile(cachePath, 'utf-8');
        const cache = JSON.parse(cacheRaw) as {
          timestamp: number;
          data: Record<string, string>;
          metaPaths?: Record<string, string>;
        };
        const age = Date.now() - (cache.timestamp || 0);
        if (age < CACHE_TTL_MS) {
          for (const [uuid, path] of Object.entries(cache.data)) {
            this.uuidMap.set(uuid, path);
          }
          if (cache.metaPaths) {
            for (const [uuid, path] of Object.entries(cache.metaPaths)) {
              this.metaPathMap.set(uuid, path);
            }
          }
          log.info(`AssetResolver: loaded ${this.uuidMap.size} mappings from cache (${(performance.now() - start).toFixed(0)}ms)`);
          return;
        }
        // Cache expired, rebuild
        this.uuidMap.clear();
        this.metaPathMap.clear();
      } catch {
        // Cache corrupted, rebuild
        this.uuidMap.clear();
        this.metaPathMap.clear();
      }
    }

    // 1️⃣  Scan all .meta files for spriteFrame UUIDs (subMetas)
    const metaFiles = await this.findFiles('assets', '.meta');

    for (const metaPath of metaFiles) {
      try {
        const raw = await readFile(metaPath, 'utf-8');
        const meta = JSON.parse(raw);
        const basePath = metaPath.replace(/\.meta$/, '');

        // Main asset uuid
        if (meta.uuid) {
          this.uuidMap.set(meta.uuid.toLowerCase(), basePath);
          this.metaPathMap.set(meta.uuid.toLowerCase(), metaPath);
        }

        // Sub-metias (spriteFrames inside atlases or single images)
        if (meta.subMetas) {
          for (const [, subMeta] of Object.entries(meta.subMetas)) {
            const sm = subMeta as { uuid?: string };
            if (sm.uuid) {
              const uuidLower = sm.uuid.toLowerCase();
              this.uuidMap.set(uuidLower, basePath);
              this.metaPathMap.set(uuidLower, metaPath);
            }
          }
        }
      } catch {
        // skip unreadable meta
      }
    }

    // 2️⃣  Scan library/imports for built-in / generated assets that have PNGs directly
    const libImportsDir = join(this.projectRoot, 'library', 'imports');
    if (existsSync(libImportsDir)) {
      const prefixes = await readdir(libImportsDir, { withFileTypes: true });
      for (const prefixDir of prefixes) {
        if (!prefixDir.isDirectory()) continue;
        const dirPath = join(libImportsDir, prefixDir.name);
        const files = await readdir(dirPath);
        for (const file of files) {
          if (file.endsWith('.png')) {
            const uuid = file.replace(/\.png$/, '');
            this.uuidMap.set(uuid.toLowerCase(), join(dirPath, file));
          }
        }
      }
    }

    const elapsed = (performance.now() - start).toFixed(0);
    log.info(
      `AssetResolver: loaded ${this.uuidMap.size} UUID mappings (${metaFiles.length} meta files, ${elapsed}ms)`
    );

    // Save cache
    try {
      const cacheObj: Record<string, string> = {};
      for (const [uuid, path] of this.uuidMap.entries()) {
        cacheObj[uuid] = path;
      }
      const metaPathObj: Record<string, string> = {};
      for (const [uuid, path] of this.metaPathMap.entries()) {
        metaPathObj[uuid] = path;
      }
      await writeFile(
        join(this.projectRoot, CACHE_FILE),
        JSON.stringify({ timestamp: Date.now(), data: cacheObj, metaPaths: metaPathObj }),
        'utf-8'
      );
    } catch {
      // ignore cache write errors
    }
  }

  /** Recursively find all files with given extension under a directory. */
  private async findFiles(dir: string, ext: string): Promise<string[]> {
    const results: string[] = [];
    const base = join(this.projectRoot, dir);
    if (!existsSync(base)) return results;

    await this.scanDir(base, ext, results);
    return results;
  }

  private async scanDir(dir: string, ext: string, results: string[]): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await this.scanDir(fullPath, ext, results);
      } else if (entry.isFile() && entry.name.endsWith(ext)) {
        results.push(fullPath);
      }
    }
  }

  /** Resolve a spriteFrame UUID to an absolute image path. */
  resolve(uuid: string): string | undefined {
    const normalized = uuid.toLowerCase();
    let path = this.uuidMap.get(normalized);

    if (path) {
      // If path already points to a PNG (library/imports built-in), return directly
      if (path.endsWith('.png') || path.endsWith('.jpg')) {
        return path;
      }

      // Try common image extensions on the base path
      for (const ext of ['.png', '.jpg', '.jpeg']) {
        const candidate = path + ext;
        if (existsSync(candidate)) return candidate;
      }
    }

    // Last resort: check if there's a spriteFrame JSON in library/imports
    // that references a texture we can follow
    const texturePath = this.resolveFromLibrarySpriteFrame(normalized);
    if (texturePath) {
      this.uuidMap.set(normalized, texturePath); // cache
      return texturePath;
    }

    return undefined;
  }

  /** Batch resolve multiple UUIDs */
  resolveBatch(uuids: string[]): Map<string, string> {
    const result = new Map<string, string>();
    for (const uuid of uuids) {
      const path = this.resolve(uuid);
      if (path) result.set(uuid, path);
    }
    return result;
  }

  /** Get the original .meta file path for a given UUID */
  getMetaPath(uuid: string): string | undefined {
    return this.metaPathMap.get(uuid.toLowerCase());
  }

  /** Read spriteFrame subMeta info including 9-slice borders */
  async getSpriteFrameMetaInfo(uuid: string): Promise<SpriteFrameMetaInfo | undefined> {
    const metaPath = this.getMetaPath(uuid);
    if (!metaPath) return undefined;

    try {
      const raw = await readFile(metaPath, 'utf-8');
      const meta = JSON.parse(raw);

      // Find the subMeta matching this UUID
      if (meta.subMetas) {
        for (const [name, subMeta] of Object.entries(meta.subMetas)) {
          const sm = subMeta as Record<string, unknown>;
          if (sm.uuid === uuid) {
            return {
              metaPath,
              subMetaName: name,
              borderTop: typeof sm.borderTop === 'number' ? sm.borderTop : 0,
              borderBottom: typeof sm.borderBottom === 'number' ? sm.borderBottom : 0,
              borderLeft: typeof sm.borderLeft === 'number' ? sm.borderLeft : 0,
              borderRight: typeof sm.borderRight === 'number' ? sm.borderRight : 0,
              rawTextureUuid: typeof sm.rawTextureUuid === 'string' ? sm.rawTextureUuid : undefined,
            };
          }
        }
      }

      // Also check if the top-level meta itself has border info (rare)
      if (meta.uuid === uuid) {
        return {
          metaPath,
          subMetaName: '',
          borderTop: typeof meta.borderTop === 'number' ? meta.borderTop : 0,
          borderBottom: typeof meta.borderBottom === 'number' ? meta.borderBottom : 0,
          borderLeft: typeof meta.borderLeft === 'number' ? meta.borderLeft : 0,
          borderRight: typeof meta.borderRight === 'number' ? meta.borderRight : 0,
        };
      }
    } catch {
      // ignore read/parse errors
    }
    return undefined;
  }

  /** For spriteFrame JSONs in library/imports, follow the texture pointer. */
  private resolveFromLibrarySpriteFrame(uuid: string): string | undefined {
    const prefix = uuid.substring(0, 2).toLowerCase();
    const jsonPath = join(this.projectRoot, 'library', 'imports', prefix, `${uuid}.json`);
    if (!existsSync(jsonPath)) return undefined;

    try {
      const raw = readFileSync(jsonPath, 'utf-8');
      const data = JSON.parse(raw) as {
        __type__: string;
        content?: { texture?: string };
      };
      if (data.__type__ === 'cc.SpriteFrame' && data.content?.texture) {
        return this.resolve(data.content.texture);
      }
    } catch {
      // ignore
    }
    return undefined;
  }
}
