import { readFile, writeFile, mkdir, copyFile } from 'fs/promises';
import { join, relative } from 'path';
import { existsSync } from 'fs';
import { createHash } from 'crypto';

export interface ActiveStyle {
  versionId: string;
  promptHash: string;
  model: string;
  creativity: number;
  apiBaseUrl: string;
  createdAt: string;
}

export interface FormalizedAsset {
  uuid: string;
  versionId: string;
  formalizedAt: string;
  relativePath: string;
  prefabPath: string;
  nodeName: string;
}

export interface ProjectState {
  activeStyle: ActiveStyle | null;
  formalizedAssets: Record<string, FormalizedAsset>;
}

/** 计算风格版本 ID（基于 prompt + model + creativity + apiBaseUrl） */
export function computeStyleVersionId(
  prompt: string,
  model: string,
  creativity: number,
  apiBaseUrl: string
): string {
  const hash = createHash('sha256')
    .update(JSON.stringify({ prompt, model, creativity, apiBaseUrl }))
    .digest('hex')
    .slice(0, 16);
  return hash;
}

/** 计算 prompt 的简短哈希（用于日志展示） */
export function computePromptHash(prompt: string): string {
  return createHash('sha256').update(prompt).digest('hex').slice(0, 8);
}

/**
 * 项目级状态管理器
 * 在项目根目录的 .cocos-ai-skin/ 下维护正式化记录和活跃风格版本
 */
export class ProjectStateManager {
  private projectPath: string;
  private stateDir: string;
  private activeStylePath: string;
  private formalizedPath: string;
  private state: ProjectState = { activeStyle: null, formalizedAssets: {} };

  constructor(projectPath: string) {
    this.projectPath = projectPath;
    this.stateDir = join(projectPath, '.cocos-ai-skin');
    this.activeStylePath = join(this.stateDir, 'active-style.json');
    this.formalizedPath = join(this.stateDir, 'formalized-assets.json');
  }

  async init(): Promise<void> {
    await mkdir(this.stateDir, { recursive: true });

    if (existsSync(this.activeStylePath)) {
      try {
        const raw = await readFile(this.activeStylePath, 'utf-8');
        this.state.activeStyle = JSON.parse(raw);
      } catch {
        this.state.activeStyle = null;
      }
    }

    if (existsSync(this.formalizedPath)) {
      try {
        const raw = await readFile(this.formalizedPath, 'utf-8');
        this.state.formalizedAssets = JSON.parse(raw);
      } catch {
        this.state.formalizedAssets = {};
      }
    }
  }

  async save(): Promise<void> {
    await writeFile(
      this.activeStylePath,
      JSON.stringify(this.state.activeStyle, null, 2),
      'utf-8'
    );
    await writeFile(
      this.formalizedPath,
      JSON.stringify(this.state.formalizedAssets, null, 2),
      'utf-8'
    );
  }

  getActiveStyle(): ActiveStyle | null {
    return this.state.activeStyle;
  }

  setActiveStyle(style: ActiveStyle): void {
    this.state.activeStyle = style;
  }

  getFormalizedAsset(uuid: string): FormalizedAsset | undefined {
    return this.state.formalizedAssets[uuid];
  }

  /** 检查该 UUID 是否已被正式化，且风格版本与当前一致 */
  isFormalizedWithCurrentStyle(uuid: string, currentVersionId: string): boolean {
    const asset = this.state.formalizedAssets[uuid];
    return asset !== undefined && asset.versionId === currentVersionId;
  }

  formalizeAsset(asset: FormalizedAsset): void {
    this.state.formalizedAssets[asset.uuid] = asset;
  }

  getAllFormalizedAssets(): FormalizedAsset[] {
    return Object.values(this.state.formalizedAssets);
  }

  removeFormalizedAsset(uuid: string): void {
    delete this.state.formalizedAssets[uuid];
  }

  getStateDir(): string {
    return this.stateDir;
  }
}
