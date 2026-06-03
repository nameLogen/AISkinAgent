import { readFile } from 'fs/promises';
import { join } from 'path';
import type { SpriteFrameRef } from '../parser/prefab.js';

import type { ProjectStateManager } from '../project-state/manager.js';
import { buildDiffHtml } from './templates/diff-report.js';

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export interface DiffReportOptions {
  /** 组件引用列表 */
  refs: SpriteFrameRef[];
  /** 原始图片目录 */
  originalDir: string;
  /** 新生成图片目录 */
  generatedDir: string;
  /** 输出 HTML 路径 */
  outputPath: string;
  /** 任务 ID */
  taskId: string;
  /** 可选：自定义文件名生成函数（默认使用 nodeName_nodeId） */
  fileNameResolver?: (ref: SpriteFrameRef) => string;
  /** 可选：颜色替换映射，用于在报告中显示颜色变化 */
  colorMapping?: Map<string, { r: number; g: number; b: number; a: number }>;
  /** 可选：提示词 */
  prompt?: string;
  /** 可选：版本信息（uuid → {skipped, versionId, failed, error, retries, projectSkipped, formalizedMismatch}） */
  versionInfo?: Map<string, { skipped: boolean; versionId?: number; failed?: boolean; error?: string; retries?: number; projectSkipped?: boolean; formalizedMismatch?: boolean }>;
  /** 可选：项目状态管理器 */
  projectState?: ProjectStateManager;
  /** 可选：当前风格版本 ID */
  styleVersionId?: string;
  /** 可选：资源生成信息（uuid → {prompt, creativity, oldSize, newSize}） */
  assetInfo?: Map<string, { prompt: string; creativity: number; oldSize?: { width: number; height: number }; newSize?: { width: number; height: number } }>;
  /** 可选：当前已正式化的 UUID 列表（用于显示本地正式化状态） */
  localFormalizedUuids?: string[];

}

/**
 * Diff 报告生成器
 * 生成 HTML 格式的对比报告，供美术确认
 */
export class DiffReporter {
  async generate(options: DiffReportOptions): Promise<void> {
    const { refs, originalDir, generatedDir, outputPath, taskId, fileNameResolver, colorMapping, prompt, versionInfo, projectState, styleVersionId, assetInfo, localFormalizedUuids } = options;

    const resolveFileName = fileNameResolver ?? ((ref: SpriteFrameRef) => `${ref.nodeName}_${ref.nodeId}`);

    const rows = await Promise.all(
      refs.map(async (ref) => {
        const isSliced = ref.isSliced ?? false;
        const isHidden = ref.isHidden ?? false;
        const baseName = resolveFileName(ref);
        const originalPath = join(originalDir, `${baseName}.png`);
        const generatedPath = join(generatedDir, `${baseName}.png`);

        let originalCell = '';
        let generatedCell = '';

        try {
          const buf = await readFile(originalPath);
          const b64 = buf.toString('base64');
          originalCell = `<img src="data:image/png;base64,${b64}" alt="original" />`;
        } catch {
          originalCell = `<div class="img-placeholder">原始图片<br>未找到</div>`;
        }

        try {
          const buf = await readFile(generatedPath);
          const b64 = buf.toString('base64');
          generatedCell = `<img src="data:image/png;base64,${b64}" alt="generated" />`;
        } catch {
          generatedCell = `<div class="img-placeholder">生成图片<br>未找到</div>`;
        }

        const vInfo = versionInfo?.get(ref.spriteFrameUuid);
        let versionBadge = '';
        if (vInfo?.failed) {
          versionBadge = `<span class="badge failed">FAIL${vInfo.retries ? ` (${vInfo.retries} retries)` : ''}</span>`;
        } else if (vInfo?.projectSkipped && vInfo?.formalizedMismatch) {
          versionBadge = `<span class="badge mismatch">⚠️ 风格变更</span>`;
        } else if (vInfo?.projectSkipped) {
          versionBadge = `<span class="badge formalized">✓ 正式化</span>`;
        } else if (vInfo?.skipped) {
          versionBadge = `<span class="badge cached">ACTIVE v${vInfo.versionId}</span>`;
        } else if (vInfo?.versionId) {
          versionBadge = `<span class="badge version">v${vInfo.versionId}</span>`;
        }

        const isAlreadyFormalized = vInfo?.projectSkipped ?? false;
        const isLocalFormalized = localFormalizedUuids?.includes(ref.spriteFrameUuid) ?? false;
        const checkboxDisabled = isAlreadyFormalized ? 'disabled checked' : '';
        const rowClass = isAlreadyFormalized ? (vInfo?.formalizedMismatch ? 'mismatch' : 'formalized') : '';

        const info = assetInfo?.get(ref.spriteFrameUuid);
        const promptText = info?.prompt ?? prompt ?? '';
        const promptShort = promptText.length > 40 ? promptText.slice(0, 40) + '…' : promptText;
        const creativityBadge = info?.creativity ? `<span class="badge creativity">创意度 ${info.creativity}</span>` : '';
        const sizeDisplay = info?.oldSize && info?.newSize
          ? `${info.oldSize.width}×${info.oldSize.height} → ${info.newSize.width}×${info.newSize.height}`
          : `${ref.size?.width ?? '?'}×${ref.size?.height ?? '?'}`;

        return `
          <tr class="${isSliced ? 'sliced' : ''} ${isHidden ? 'hidden-node' : ''} ${rowClass}" data-uuid="${ref.spriteFrameUuid}">
            <td class="checkbox-cell">
              <input type="checkbox" class="row-checkbox" data-uuid="${ref.spriteFrameUuid}" ${checkboxDisabled} />
            </td>
            <td class="name">
              ${ref.nodeName}
              ${isSliced ? '<span class="badge sliced">9-SLICE</span>' : ''}
              ${isHidden ? '<span class="badge hidden">HIDDEN</span>' : ''}
              ${versionBadge}
              <div style="color:#999;font-size:11px;margin-top:4px;max-width:300px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(promptText)}">${escapeHtml(promptShort)}</div>
            </td>
            <td class="type">${ref.componentType} ${creativityBadge}</td>
            <td class="size">${sizeDisplay}</td>
            <td class="image" data-img-type="original" data-file-path="${originalPath.replace(/\\/g, '/')}">${originalCell}</td>
            <td class="image" data-img-type="generated" data-file-path="${generatedPath.replace(/\\/g, '/')}">${generatedCell}</td>
            <td class="action-cell">
              ${isLocalFormalized
                ? '<span class="badge local-formalized">✓ 本地正式</span><button class="btn-row-apply" onclick="applySingle(\'' + ref.spriteFrameUuid + '\')" title="重新应用以覆盖旧资源">↻ 覆盖</button>'
                : `<button class="btn-row-apply" onclick="applySingle('${ref.spriteFrameUuid}')">应用</button>`
              }
            </td>
          </tr>
        `;
      })
    );


    // Build color change section if colorMapping is provided
    let colorSection = '';
    if (colorMapping && colorMapping.size > 0) {
      const colorRows: string[] = [];
      for (const [key, color] of colorMapping.entries()) {
        if (key.includes(':')) {
          const [nodeId, prop] = key.split(':');
          colorRows.push(`
            <tr>
              <td>${nodeId}</td>
              <td>${prop}</td>
              <td><span class="color-swatch" style="background:rgb(${color.r},${color.g},${color.b})"></span> rgb(${color.r},${color.g},${color.b})</td>
            </tr>
          `);
        }
      }
      if (colorRows.length > 0) {
        colorSection = `
          <h2>颜色调整</h2>
          <div class="info">Prompt: ${prompt ?? 'N/A'} | 共调整 ${colorRows.length} 处颜色</div>
          <table>
            <thead>
              <tr><th>节点</th><th>属性</th><th>新颜色</th></tr>
            </thead>
            <tbody>
              ${colorRows.join('')}
            </tbody>
          </table>
        `;
      }
    }


    const formalizedCount = Array.from(versionInfo?.values() ?? []).filter(v => v.projectSkipped).length;

    const html = buildDiffHtml({
      taskId,
      refsCount: refs.length,
      rows,
      colorSection,
      originalDir: originalDir.replace(/\\/g, '/'),
      generatedDir: generatedDir.replace(/\\/g, '/'),
      styleVersionId: styleVersionId ?? 'unknown',
      formalizedCount,
      localFormalizedUuids: localFormalizedUuids ?? [],
    });

    const { writeFile } = await import('fs/promises');
    await writeFile(outputPath, html, 'utf-8');
  }
}
