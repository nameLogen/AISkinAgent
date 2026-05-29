import { readFile } from 'fs/promises';
import { join } from 'path';
import type { SpriteFrameRef } from '../parser/prefab.js';
import type { LayoutAdvice } from '../advisor/layout.js';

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
  /** 可选：版本信息（uuid → {skipped, versionId, failed, error, retries}） */
  versionInfo?: Map<string, { skipped: boolean; versionId?: number; failed?: boolean; error?: string; retries?: number }>;
  /** 可选：布局文本 */
  layoutText?: string;
  /** 可选：布局调整建议 */
  layoutAdvice?: LayoutAdvice;
  /** 可选：节点布局数据 JSON（用于交互式布局编辑器） */
  layoutNodesJson?: string;
}

/**
 * Diff 报告生成器
 * 生成 HTML 格式的对比报告，供美术确认
 */
export class DiffReporter {
  async generate(options: DiffReportOptions): Promise<void> {
    const { refs, originalDir, generatedDir, outputPath, taskId, fileNameResolver, colorMapping, prompt, versionInfo, layoutText, layoutAdvice, layoutNodesJson } = options;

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
        } else if (vInfo?.skipped) {
          versionBadge = `<span class="badge cached">ACTIVE v${vInfo.versionId}</span>`;
        } else if (vInfo?.versionId) {
          versionBadge = `<span class="badge version">v${vInfo.versionId}</span>`;
        }

        return `
          <tr class="${isSliced ? 'sliced' : ''} ${isHidden ? 'hidden-node' : ''}">
            <td class="name">
              ${ref.nodeName}
              ${isSliced ? '<span class="badge sliced">9-SLICE</span>' : ''}
              ${isHidden ? '<span class="badge hidden">HIDDEN</span>' : ''}
              ${versionBadge}
            </td>
            <td class="type">${ref.componentType}</td>
            <td class="size">${ref.size?.width ?? '?'}×${ref.size?.height ?? '?'}</td>
            <td class="image">${originalCell}</td>
            <td class="image">${generatedCell}</td>
          </tr>
        `;
      })
    );

    // Build node image map for interactive editor (nodeId -> base64 PNG)
    const nodeImages: Record<string, string> = {};
    for (const ref of refs) {
      const baseName = resolveFileName(ref);
      const originalPath = join(originalDir, `${baseName}.png`);
      try {
        const buf = await readFile(originalPath);
        nodeImages[ref.nodeId] = buf.toString('base64');
      } catch {
        // no image for this node
      }
    }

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

    // Build layout section
    const hasLayout = layoutText || layoutNodesJson || (layoutAdvice && layoutAdvice.adjustments.length > 0);
    let layoutSection = '';
    if (hasLayout) {
      let adviceCards = '';
      if (layoutAdvice && layoutAdvice.adjustments.length > 0) {
        const actionColors: Record<string, string> = {
          resize: '#e3f2fd',
          offset: '#fff3e0',
          reposition: '#f3e5f5',
          scale: '#e8f5e9',
        };
        const actionLabels: Record<string, string> = {
          resize: '调整大小',
          offset: '偏移位置',
          reposition: '重新定位',
          scale: '缩放',
        };
        adviceCards = layoutAdvice.adjustments.map(adj => {
          let detail = '';
          if (adj.action === 'resize') detail = `宽度: ${adj.width}px, 高度: ${adj.height}px`;
          else if (adj.action === 'offset') detail = `X: ${adj.x}, Y: ${adj.y}`;
          else if (adj.action === 'reposition') detail = `目标: ${adj.target}`;
          else if (adj.action === 'scale') detail = `X: ${adj.scaleX}, Y: ${adj.scaleY}`;
          const bg = actionColors[adj.action] ?? '#f5f5f5';
          const label = actionLabels[adj.action] ?? adj.action;
          return `
            <div class="advice-card" style="background:${bg};border-left:4px solid #1976d2;">
              <div class="advice-header">
                <strong>${adj.nodeName}</strong>
                <span class="advice-badge">${label}</span>
              </div>
              <div class="advice-detail">${detail}</div>
              ${adj.reason ? `<div class="advice-reason">💡 ${adj.reason}</div>` : ''}
            </div>
          `;
        }).join('');
      } else {
        adviceCards = '<p style="color:#999;">AI 未建议布局调整</p>';
      }

      layoutSection = `
        <div class="layout-container">
          <div class="layout-tree">
            <h3>📐 原始布局结构</h3>
            <pre>${layoutText ?? '无布局信息'}</pre>
          </div>
          <div class="layout-advice">
            <h3>🤖 AI 布局调整建议 (${layoutAdvice?.adjustments.length ?? 0})</h3>
            ${adviceCards}
            ${layoutAdvice?.notes ? `<div class="advice-notes">📋 备注: ${layoutAdvice.notes}</div>` : ''}
          </div>
        </div>
      `;
    }

    // Build interactive layout editor HTML
    function buildLayoutEditorHtml(advice: LayoutAdvice | undefined, nodeImages: Record<string, string>): string {
      const adjustedSet = new Set(advice?.adjustments.map(a => a.nodeName) ?? []);
      const adjustedList = JSON.stringify([...adjustedSet]);
      const taskIdStr = taskId;
      return `
        <div class="editor-container">
          <div class="editor-canvas-wrapper">
            <div class="editor-canvas" id="editorCanvas"></div>
            <div class="editor-hint">💡 提示: 左键拖动节点调整位置，拖拽右下角调整大小，右键拖动平移场景</div>
          </div>
          <div class="editor-sidebar">
            <div class="editor-info" id="editorInfo">
              <p style="color:#999;">点击、拖动或拉伸节点查看详情</p>
            </div>
            <div class="editor-toolbar">
              <button class="editor-btn small" onclick="editorUndo()" id="btnUndo" disabled>↩️ 撤销</button>
              <button class="editor-btn small" onclick="editorRedo()" id="btnRedo" disabled>↪️ 重做</button>
              <button class="editor-btn small secondary" onclick="editorScreenshot()">📷 截图</button>
            </div>
            <div class="editor-export">
              <h4>📋 人工调整 JSON</h4>
              <textarea id="editorJson" readonly></textarea>
              <button class="editor-btn" onclick="copyEditorJson()">📋 复制 JSON</button>
              <button class="editor-btn" onclick="saveToTask()" id="btnSaveTask" style="display:none;">💾 保存到任务目录</button>
              <button class="editor-btn secondary" onclick="resetEditor()">🔄 重置</button>
            </div>
          </div>
        </div>
        <script>
          (function() {
            const LAYOUT_NODES = ${layoutNodesJson ?? '[]'};
            const AI_ADJUSTED = ${adjustedList};
            const NODE_IMAGES = ${JSON.stringify(nodeImages)};
            const CANVAS_W = 900;
            const CANVAS_H = 600;

            // Build indices
            const byId = new Map();
            const childrenOf = new Map();
            let rootNode = null;
            for (const n of LAYOUT_NODES) {
              byId.set(n.nodeId, n);
              if (!childrenOf.has(n.nodeId)) childrenOf.set(n.nodeId, []);
              if (n.parentId) {
                if (!childrenOf.has(n.parentId)) childrenOf.set(n.parentId, []);
                childrenOf.get(n.parentId).push(n);
              } else {
                rootNode = n;
              }
            }
            if (!rootNode && LAYOUT_NODES.length) rootNode = LAYOUT_NODES[0];

            // Compute world position recursively
            function getWorldPos(node) {
              if (!node.parentId) {
                return { x: node.position.x, y: node.position.y };
              }
              const parent = byId.get(node.parentId);
              const pw = parent ? getWorldPos(parent) : { x: 0, y: 0 };
              return { x: pw.x + node.position.x, y: pw.y + node.position.y };
            }

            // Compute bounding box of all nodes in world space
            let minWX = Infinity, minWY = Infinity, maxWX = -Infinity, maxWY = -Infinity;
            for (const n of LAYOUT_NODES) {
              const world = getWorldPos(n);
              const left = world.x - n.size.width * n.anchor.x;
              const right = world.x + n.size.width * (1 - n.anchor.x);
              const bottom = world.y - n.size.height * n.anchor.y;
              const top = world.y + n.size.height * (1 - n.anchor.y);
              minWX = Math.min(minWX, left);
              maxWX = Math.max(maxWX, right);
              minWY = Math.min(minWY, bottom);
              maxWY = Math.max(maxWY, top);
            }
            const contentW = Math.max(maxWX - minWX, 1);
            const contentH = Math.max(maxWY - minWY, 1);
            const SCALE = Math.min(CANVAS_W / contentW, CANVAS_H / contentH) * 0.9;
            const PADDING_X = (CANVAS_W - contentW * SCALE) / 2;
            const PADDING_Y = (CANVAS_H - contentH * SCALE) / 2;

            // Convert Cocos bounding box to canvas coordinates (flip Y)
            function toCanvas(leftWorld, bottomWorld, w, h) {
              const left = (leftWorld - minWX) * SCALE + PADDING_X + panOffsetX;
              const top = (maxWY - (bottomWorld + h)) * SCALE + PADDING_Y + panOffsetY;
              return { left, top, width: w * SCALE, height: h * SCALE };
            }

            const canvas = document.getElementById('editorCanvas');
            const infoPanel = document.getElementById('editorInfo');
            const jsonArea = document.getElementById('editorJson');
            const manualOffsets = new Map(); // nodeId -> {x, y}
            const manualResizes = new Map(); // nodeId -> {width, height}
            let selectedNodeId = null;
            let dragNodeId = null;
            let dragStartX = 0, dragStartY = 0;
            let nodeStartX = 0, nodeStartY = 0;
            let resizeNodeId = null;
            let resizeStartX = 0, resizeStartY = 0;
            let resizeStartW = 0, resizeStartH = 0;
            let panning = false;
            let panStartX = 0, panStartY = 0;
            let panOffsetX = 0, panOffsetY = 0;

            // Drag threshold to prevent accidental moves
            let dragCandidate = null;
            let dragCandidateStartX = 0, dragCandidateStartY = 0;
            let dragCandidateRect = null;
            const DRAG_THRESHOLD = 5; // px

            // History stack for undo/redo
            const history = [];
            let historyIndex = -1;
            function pushHistory() {
              const snapshot = {
                offsets: new Map(manualOffsets),
                resizes: new Map(manualResizes),
                selectedNodeId: selectedNodeId
              };
              // Clone the map values (objects)
              for (const [k, v] of snapshot.offsets) snapshot.offsets.set(k, { x: v.x, y: v.y });
              for (const [k, v] of snapshot.resizes) snapshot.resizes.set(k, { width: v.width, height: v.height });
              // Remove redo branches
              history.splice(historyIndex + 1);
              history.push(snapshot);
              historyIndex++;
              updateHistoryButtons();
            }
            function undo() {
              if (historyIndex <= 0) return;
              historyIndex--;
              restoreHistory(history[historyIndex]);
            }
            function redo() {
              if (historyIndex >= history.length - 1) return;
              historyIndex++;
              restoreHistory(history[historyIndex]);
            }
            function restoreHistory(snapshot) {
              manualOffsets.clear();
              manualResizes.clear();
              for (const [k, v] of snapshot.offsets) manualOffsets.set(k, { x: v.x, y: v.y });
              for (const [k, v] of snapshot.resizes) manualResizes.set(k, { width: v.width, height: v.height });
              selectedNodeId = snapshot.selectedNodeId;
              render();
              updateInfo();
              updateJson();
              updateHistoryButtons();
            }
            function updateHistoryButtons() {
              const undoBtn = document.getElementById('btnUndo');
              const redoBtn = document.getElementById('btnRedo');
              if (undoBtn) undoBtn.disabled = historyIndex <= 0;
              if (redoBtn) redoBtn.disabled = historyIndex >= history.length - 1;
            }

            // Compute visual scatter offset for nodes that have zero position (Widget-controlled)
            // This is purely for display purposes and does not affect exported JSON
            const displayOffsets = new Map();
            function computeDisplayOffsets() {
              displayOffsets.clear();
              for (const n of LAYOUT_NODES) {
                if (!n.parentId) continue;
                const parent = byId.get(n.parentId);
                if (!parent) continue;
                const siblings = childrenOf.get(n.parentId) || [];
                // If this node and its siblings all have zero position, scatter them visually
                const allZero = siblings.every(s => s.position.x === 0 && s.position.y === 0);
                if (allZero && siblings.length > 1) {
                  const idx = siblings.indexOf(n);
                  // Stagger vertically with slight horizontal spread
                  displayOffsets.set(n.nodeId, { x: idx * 12, y: -idx * 20 });
                }
              }
            }

            function render() {
              canvas.innerHTML = '';
              computeDisplayOffsets();
              // Render from root to leaves so leaves are on top
              const queue = [rootNode];
              while (queue.length) {
                const n = queue.shift();
                const children = childrenOf.get(n.nodeId) || [];
                for (const c of children) queue.push(c);

                const world = getWorldPos(n);
                const off = manualOffsets.get(n.nodeId) || { x: 0, y: 0 };
                const disp = displayOffsets.get(n.nodeId) || { x: 0, y: 0 };
                const rs = manualResizes.get(n.nodeId);
                const nw = rs ? rs.width : n.size.width;
                const nh = rs ? rs.height : n.size.height;
                const leftWorld = world.x + off.x + disp.x - nw * n.anchor.x;
                const bottomWorld = world.y + off.y + disp.y - nh * n.anchor.y;
                const c = toCanvas(leftWorld, bottomWorld, nw, nh);

                const div = document.createElement('div');
                div.className = 'editor-node';
                div.dataset.nodeId = n.nodeId;
                div.dataset.name = n.nodeName;
                const hasWidget = (n.componentTypes || []).some(t => t.includes('Widget'));
                const isZeroPos = n.position.x === 0 && n.position.y === 0;
                if (hasWidget && isZeroPos) div.classList.add('widget-controlled');
                if (AI_ADJUSTED.includes(n.nodeName)) div.classList.add('ai-adjusted');
                if (selectedNodeId === n.nodeId) div.classList.add('selected');
                if (!n.active) div.classList.add('inactive');
                div.style.left = c.left + 'px';
                div.style.top = c.top + 'px';
                div.style.width = Math.max(c.width, 2) + 'px';
                div.style.height = Math.max(c.height, 2) + 'px';
                div.style.pointerEvents = 'none';
                const imgBase64 = NODE_IMAGES[n.nodeId];
                if (imgBase64) {
                  div.classList.add('has-image');
                  div.innerHTML = '<img src="data:image/png;base64,' + imgBase64 + '" draggable="false" /><div class="resize-handle"></div>';
                } else {
                  div.innerHTML = '<span class="node-label">' + escapeHtml(n.nodeName) + '</span><div class="resize-handle"></div>';
                }
                canvas.appendChild(div);
              }
            }

            function escapeHtml(t) {
              return t.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
            }

            function updateInfo() {
              if (!selectedNodeId) {
                infoPanel.innerHTML = '<p style="color:#999;">点击、拖动或拉伸节点查看详情</p>';
                return;
              }
              const n = byId.get(selectedNodeId);
              if (!n) return;
              const off = manualOffsets.get(selectedNodeId) || { x: 0, y: 0 };
              const rs = manualResizes.get(selectedNodeId);
              const w = rs ? rs.width : n.size.width;
              const h = rs ? rs.height : n.size.height;
              const hasWidget = (n.componentTypes || []).some(t => t.includes('Widget'));
              const isZeroPos = n.position.x === 0 && n.position.y === 0;
              let html = '<h5>' + escapeHtml(n.nodeName) + '</h5>' +
                '<div class="info-row"><span>位置</span><span>x: ' + n.position.x.toFixed(1) + ', y: ' + n.position.y.toFixed(1) + (isZeroPos && hasWidget ? ' <span style="color:#f57c00;font-size:11px;">[Widget控制]</span>' : '') + '</span></div>' +
                '<div class="info-row"><span>尺寸</span><span>' + w + ' x ' + h + '</span></div>' +
                '<div class="info-row"><span>锚点</span><span>' + n.anchor.x + ', ' + n.anchor.y + '</span></div>' +
                '<div class="info-row"><span>组件</span><span>' + (n.componentTypes || []).join(', ') + '</span></div>' +
              '<div class="info-row"><span>状态</span><span>' + (n.active ? '✅ active' : '⛔ inactive (隐藏)') + '</span></div>';
              if (isZeroPos && hasWidget) {
                html += '<div class="info-row" style="background:#fff3e0;padding:4px 0;margin:0 -12px;"><span style="color:#f57c00;font-size:11px;">⚠️ 此节点位置由 Widget 组件控制，拖动会覆盖 Widget 效果</span></div>';
              }
              if (off.x || off.y) {
                html += '<div class="info-row highlight"><span>手动偏移</span><span>x: ' + off.x.toFixed(1) + ', y: ' + off.y.toFixed(1) + '</span></div>';
              }
              if (rs) {
                html += '<div class="info-row highlight"><span>手动调整大小</span><span>' + rs.width + ' x ' + rs.height + '</span></div>';
              }
              infoPanel.innerHTML = html;
            }

            function updateJson() {
              const adjs = [];
              for (const [id, off] of manualOffsets) {
                const n = byId.get(id);
                if (!n || (off.x === 0 && off.y === 0)) continue;
                adjs.push({
                  nodeName: n.nodeName,
                  action: 'offset',
                  x: Math.round(off.x * 10) / 10,
                  y: Math.round(off.y * 10) / 10,
                  reason: '人工微调: ' + (off.x > 0 ? '右' : off.x < 0 ? '左' : '') + (off.y > 0 ? '上' : off.y < 0 ? '下' : '') + '移动'
                });
              }
              for (const [id, rs] of manualResizes) {
                const n = byId.get(id);
                if (!n) continue;
                if (rs.width === n.size.width && rs.height === n.size.height) continue;
                adjs.push({
                  nodeName: n.nodeName,
                  action: 'resize',
                  width: rs.width,
                  height: rs.height,
                  reason: '人工微调: 调整大小'
                });
              }
              if (adjs.length === 0) {
                jsonArea.value = '{ "source": "manual", "adjustments": [] }';
                return;
              }
              jsonArea.value = JSON.stringify({ source: 'manual', adjustments: adjs }, null, 2);
            }

            // Global drag handlers
            document.addEventListener('mousemove', function(e) {
              if (panning) {
                panOffsetX += e.clientX - panStartX;
                panOffsetY += e.clientY - panStartY;
                panStartX = e.clientX;
                panStartY = e.clientY;
                render();
                return;
              }
              // Drag threshold: only start real drag after moving enough
              if (dragCandidate && !dragNodeId && !resizeNodeId) {
                const dist = Math.hypot(e.clientX - dragCandidateStartX, e.clientY - dragCandidateStartY);
                if (dist > DRAG_THRESHOLD) {
                  dragNodeId = dragCandidate;
                  dragStartX = dragCandidateStartX;
                  dragStartY = dragCandidateStartY;
                  nodeStartX = dragCandidateRect.left;
                  nodeStartY = dragCandidateRect.top;
                  dragCandidate = null;
                  dragCandidateRect = null;
                }
              }
              if (dragNodeId) {
                const dx = (e.clientX - dragStartX) / SCALE;
                const dy = -(e.clientY - dragStartY) / SCALE; // flip Y for Cocos
                let off = manualOffsets.get(dragNodeId);
                if (!off) { off = { x: 0, y: 0 }; manualOffsets.set(dragNodeId, off); }
                off.x = dx;
                off.y = dy;
                render();
                updateInfo();
                updateJson();
              }
              if (resizeNodeId) {
                const dw = (e.clientX - resizeStartX) / SCALE;
                const dh = -(e.clientY - resizeStartY) / SCALE; // flip Y for Cocos
                let rs = manualResizes.get(resizeNodeId);
                if (!rs) { rs = { width: resizeStartW, height: resizeStartH }; manualResizes.set(resizeNodeId, rs); }
                rs.width = Math.max(10, Math.round((resizeStartW + dw) * 10) / 10);
                rs.height = Math.max(10, Math.round((resizeStartH + dh) * 10) / 10);
                render();
                updateInfo();
                updateJson();
              }
            });

            document.addEventListener('mouseup', function() {
              // If candidate existed but never turned into real drag, it was just a click
              if (dragCandidate && !dragNodeId) {
                dragCandidate = null;
                dragCandidateRect = null;
              }
              // Push history if a real drag or resize happened
              if (dragNodeId || resizeNodeId) {
                pushHistory();
              }
              dragNodeId = null;
              resizeNodeId = null;
              panning = false;
            });

            canvas.addEventListener('mousedown', function(e) {
              if (e.button === 2) {
                panning = true;
                panStartX = e.clientX;
                panStartY = e.clientY;
                return;
              }
              if (e.button !== 0) return;

              const rect = canvas.getBoundingClientRect();
              const clickX = e.clientX - rect.left;
              const clickY = e.clientY - rect.top;

              // Hit test: find all nodes under cursor
              const hits = [];
              for (const n of LAYOUT_NODES) {
                const world = getWorldPos(n);
                const off = manualOffsets.get(n.nodeId) || { x: 0, y: 0 };
                const disp = displayOffsets.get(n.nodeId) || { x: 0, y: 0 };
                const rs = manualResizes.get(n.nodeId);
                const nw = rs ? rs.width : n.size.width;
                const nh = rs ? rs.height : n.size.height;
                const leftWorld = world.x + off.x + disp.x - nw * n.anchor.x;
                const bottomWorld = world.y + off.y + disp.y - nh * n.anchor.y;
                const c = toCanvas(leftWorld, bottomWorld, nw, nh);

                if (clickX >= c.left && clickX <= c.left + c.width &&
                    clickY >= c.top && clickY <= c.top + c.height) {
                  hits.push({ node: n, rect: c, area: c.width * c.height });
                }
              }

              if (hits.length === 0) {
                selectedNodeId = null;
                render();
                updateInfo();
                return;
              }

              // Pick smallest-area node (visually deepest)
              hits.sort((a, b) => a.area - b.area);
              const hit = hits[0];
              selectedNodeId = hit.node.nodeId;

              // Check if clicking resize handle (bottom-right 12x12)
              const inHandle = clickX >= hit.rect.left + hit.rect.width - 12 &&
                               clickY >= hit.rect.top + hit.rect.height - 12;
              if (inHandle) {
                resizeNodeId = hit.node.nodeId;
                resizeStartX = e.clientX;
                resizeStartY = e.clientY;
                resizeStartW = hit.node.size.width;
                resizeStartH = hit.node.size.height;
              } else {
                dragCandidate = hit.node.nodeId;
                dragCandidateStartX = e.clientX;
                dragCandidateStartY = e.clientY;
                dragCandidateRect = hit.rect;
              }
              render();
              updateInfo();
            });

            canvas.addEventListener('contextmenu', function(e) {
              e.preventDefault();
            });

            window.copyEditorJson = function() {
              jsonArea.select();
              document.execCommand('copy');
              alert('JSON 已复制到剪贴板');
            };

            window.resetEditor = function() {
              pushHistory();
              manualOffsets.clear();
              manualResizes.clear();
              selectedNodeId = null;
              render();
              updateInfo();
              updateJson();
            };

            window.editorUndo = undo;
            window.editorRedo = redo;

            window.editorScreenshot = async function() {
              if (typeof html2canvas === 'undefined') {
                alert('截图库加载失败，请检查网络连接');
                return;
              }
              try {
                const wrapper = document.querySelector('.editor-canvas-wrapper');
                const canvas = await html2canvas(wrapper, {
                  backgroundColor: '#f8f9fa',
                  scale: 2,
                  useCORS: true,
                  allowTaint: true
                });
                const link = document.createElement('a');
                link.download = 'layout-screenshot-' + Date.now() + '.png';
                link.href = canvas.toDataURL('image/png');
                link.click();
              } catch (err) {
                alert('截图失败: ' + err.message);
              }
            };

            // Tauri save button
            window.saveToTask = async function() {
              if (!window.__TAURI__ || !window.__TAURI__.core || !window.__TAURI__.core.invoke) {
                alert('此功能仅在 Tauri 桌面应用中可用');
                return;
              }
              try {
                const content = jsonArea.value;
                const path = 'workspace/${taskIdStr}/layout-manual.json';
                await window.__TAURI__.core.invoke('write_file', { path, content });
                alert('已保存到 ' + path);
              } catch (err) {
                alert('保存失败: ' + err);
              }
            };

            // Show Tauri save button if in Tauri environment
            try {
              if (window.__TAURI__ && window.__TAURI__.core && window.__TAURI__.core.invoke) {
                document.getElementById('btnSaveTask').style.display = 'block';
              }
            } catch(e) {}

            // Push initial state for undo
            pushHistory();
            render();
            updateJson();
          })();
        </script>
      `;
    }

    const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>换皮 Diff 报告 — ${taskId}</title>
  <script src="https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js"></script>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 20px; background: #f5f5f5; }
    h1 { font-size: 20px; margin-bottom: 10px; }
    h2 { font-size: 16px; margin-top: 30px; margin-bottom: 10px; }
    h3 { font-size: 14px; margin: 0 0 12px 0; color: #333; }
    .info { color: #666; margin-bottom: 20px; }
    table { width: 100%; border-collapse: collapse; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,0.1); margin-bottom: 20px; }
    th { background: #333; color: #fff; padding: 10px; text-align: left; font-weight: 500; }
    td { padding: 10px; border-bottom: 1px solid #eee; vertical-align: top; }
    tr:hover { background: #fafafa; }
    .name { font-weight: 600; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; margin-left: 6px; font-weight: 600; }
    .badge.sliced { background: #fff3cd; color: #856404; }
    .badge.hidden { background: #d1ecf1; color: #0c5460; }
    .badge.cached { background: #d4edda; color: #155724; }
    .badge.version { background: #e2e3e5; color: #383d41; }
    .badge.failed { background: #f8d7da; color: #721c24; }
    .badge.retried { background: #fff3cd; color: #856404; }
    .image img { max-width: 120px; max-height: 120px; border: 1px solid #ddd; border-radius: 4px; }
    .img-placeholder { width: 120px; height: 80px; display: flex; align-items: center; justify-content: center; border: 2px dashed #ddd; border-radius: 4px; color: #999; font-size: 12px; text-align: center; }
    .color-swatch { display: inline-block; width: 20px; height: 20px; border-radius: 4px; border: 1px solid #ccc; margin-right: 8px; vertical-align: middle; }
    .actions { margin-top: 20px; text-align: center; }
    .actions button { padding: 10px 24px; margin: 0 8px; font-size: 14px; border: none; border-radius: 6px; cursor: pointer; }
    .btn-apply { background: #28a745; color: #fff; }
    .btn-cancel { background: #6c757d; color: #fff; }
    tr.sliced td { background: #fffbf0; }
    tr.hidden-node td { background: #f0f9ff; }

    /* Tabs */
    .tabs { display: flex; gap: 4px; margin-bottom: 16px; border-bottom: 2px solid #ddd; }
    .tab-btn { padding: 10px 20px; border: none; background: none; cursor: pointer; font-size: 14px; color: #666; border-bottom: 2px solid transparent; margin-bottom: -2px; }
    .tab-btn:hover { color: #333; }
    .tab-btn.active { color: #1976d2; border-bottom-color: #1976d2; font-weight: 600; }
    .tab-panel { display: none; }
    .tab-panel.active { display: block; }

    /* Layout panel */
    .layout-container { display: flex; gap: 20px; }
    .layout-tree { flex: 1; background: #fff; padding: 16px; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    .layout-tree pre { background: #f8f9fa; padding: 12px; border-radius: 6px; font-size: 12px; line-height: 1.6; overflow: auto; max-height: 600px; margin: 0; }
    .layout-advice { flex: 1; background: #fff; padding: 16px; border-radius: 8px; box-shadow: 0 1px 3px rgba(0,0,0,0.1); }
    .advice-card { padding: 12px; border-radius: 6px; margin-bottom: 10px; }
    .advice-header { display: flex; align-items: center; gap: 8px; margin-bottom: 6px; }
    .advice-badge { background: #1976d2; color: #fff; padding: 2px 8px; border-radius: 4px; font-size: 11px; }
    .advice-detail { font-size: 13px; color: #555; font-family: monospace; }
    .advice-reason { font-size: 12px; color: #666; margin-top: 6px; padding-top: 6px; border-top: 1px dashed #ccc; }
    .advice-notes { margin-top: 16px; padding: 10px; background: #fffde7; border-radius: 6px; font-size: 13px; color: #666; }

    @media (max-width: 900px) {
      .layout-container { flex-direction: column; }
    }

    /* Interactive Layout Editor */
    .editor-container { display: flex; gap: 16px; }
    .editor-canvas-wrapper { flex: 1; }
    .editor-canvas {
      position: relative;
      width: 900px; height: 600px;
      background: #fafafa;
      background-image:
        linear-gradient(#e0e0e0 1px, transparent 1px),
        linear-gradient(90deg, #e0e0e0 1px, transparent 1px);
      background-size: 20px 20px;
      border: 2px solid #ccc;
      border-radius: 8px;
      overflow: hidden;
      user-select: none;
    }
    .editor-hint { font-size: 12px; color: #999; margin-top: 8px; text-align: center; }
    .editor-sidebar { width: 280px; display: flex; flex-direction: column; gap: 12px; }
    .editor-info {
      background: #fff; padding: 12px; border-radius: 8px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1); min-height: 120px;
    }
    .editor-info h5 { margin: 0 0 8px 0; font-size: 14px; color: #333; }
    .editor-info .info-row { display: flex; justify-content: space-between; font-size: 12px; padding: 4px 0; border-bottom: 1px solid #f0f0f0; }
    .editor-info .info-row span:first-child { color: #999; }
    .editor-info .info-row span:last-child { color: #333; font-family: monospace; }
    .editor-info .info-row.highlight { background: #fff3e0; margin: 0 -12px; padding: 4px 12px; }
    .editor-toolbar {
      display: flex; gap: 8px; margin-bottom: 12px;
    }
    .editor-toolbar .editor-btn.small {
      flex: 1; padding: 6px; font-size: 12px; margin-top: 0;
    }
    .editor-toolbar .editor-btn.small:disabled {
      opacity: 0.4; cursor: not-allowed;
    }
    .editor-export {
      background: #fff; padding: 12px; border-radius: 8px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1); flex: 1;
    }
    .editor-export h4 { margin: 0 0 10px 0; font-size: 13px; }
    .editor-export textarea {
      width: 100%; height: 160px; resize: none;
      font-family: monospace; font-size: 11px;
      border: 1px solid #ddd; border-radius: 4px; padding: 8px;
      background: #f8f9fa; box-sizing: border-box;
    }
    .editor-btn {
      width: 100%; padding: 8px; margin-top: 8px;
      border: none; border-radius: 4px; cursor: pointer;
      background: #1976d2; color: #fff; font-size: 13px;
    }
    .editor-btn:hover { background: #1565c0; }
    .editor-btn.secondary { background: #e0e0e0; color: #333; }
    .editor-btn.secondary:hover { background: #d0d0d0; }
    .editor-node {
      position: absolute;
      border: 2px solid transparent;
      background: transparent;
      border-radius: 3px;
      cursor: grab;
      display: flex; align-items: center; justify-content: center;
      overflow: hidden;
      font-size: 10px;
      transition: border-color 0.15s, background 0.15s, box-shadow 0.15s;
    }
    .editor-node:hover {
      border-color: rgba(25, 118, 210, 0.7);
      background: rgba(25, 118, 210, 0.08);
      z-index: 100;
    }
    .editor-node.selected {
      border-color: #f57c00;
      border-style: dashed;
      background: rgba(245, 124, 0, 0.08);
      z-index: 100;
    }
    .editor-node.ai-adjusted {
      border-color: transparent;
    }
    .editor-node.ai-adjusted.selected {
      border-color: #f57c00;
      border-style: dashed;
    }
    .editor-node .node-label {
      pointer-events: none;
      white-space: nowrap;
      color: #444;
      font-weight: 500;
      text-shadow: 0 0 2px #fff;
    }
    .editor-node .resize-handle {
      position: absolute;
      right: 0; bottom: 0;
      width: 10px; height: 10px;
      background: #1976d2;
      border-radius: 2px 0 0 0;
      cursor: nwse-resize;
      opacity: 0;
      transition: opacity 0.15s;
    }
    .editor-node:hover .resize-handle,
    .editor-node.selected .resize-handle {
      opacity: 1;
    }
    .editor-node .resize-handle:hover {
      background: #f57c00;
    }
    .editor-node.widget-controlled {
      border-style: dashed;
      border-color: transparent;
    }
    .editor-node.widget-controlled:hover {
      border-color: rgba(120, 120, 120, 0.5);
      background: rgba(200, 200, 200, 0.06);
    }
    .editor-node.widget-controlled.selected {
      border-color: #f57c00;
      background: rgba(245, 124, 0, 0.05);
    }
    .editor-node.has-image {
      background: transparent;
      padding: 0;
      border: none !important;
      outline: none !important;
    }
    .editor-node.has-image img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
      pointer-events: none;
      border-radius: 2px;
    }
    .editor-node.has-image:hover {
      box-shadow: 0 0 0 2px rgba(25, 118, 210, 0.5);
      z-index: 100;
    }
    .editor-node.has-image.selected {
      box-shadow: 0 0 0 2px #f57c00;
      z-index: 100;
    }
    .editor-node.has-image .node-label {
      display: none;
    }
    .editor-node.has-image:hover::after,
    .editor-node.has-image.selected::after {
      content: attr(data-name);
      position: absolute;
      bottom: -18px;
      left: 0;
      white-space: nowrap;
      font-size: 10px;
      color: #333;
      background: rgba(255,255,255,0.85);
      padding: 1px 4px;
      border-radius: 2px;
      pointer-events: none;
      z-index: 200;
    }
    .editor-node.inactive {
      opacity: 0.35;
      filter: grayscale(0.7);
    }
    .editor-node.inactive.has-image {
      opacity: 0.25;
    }
    @media (max-width: 1200px) {
      .editor-container { flex-direction: column; }
      .editor-sidebar { width: 100%; }
      .editor-canvas { width: 100%; height: 450px; }
    }
  </style>
</head>
<body>
  <h1>换皮 Diff 报告</h1>
  <div class="info">任务 ID: ${taskId} | 组件数: ${refs.length}${hasLayout ? ' | 布局调整: ' + (layoutAdvice?.adjustments.length ?? 0) + ' 项' : ''}</div>

  <div class="tabs">
    <button class="tab-btn active" onclick="switchTab('diff')">🖼 图片对比</button>
    ${hasLayout ? '<button class="tab-btn" onclick="switchTab(\'layout\')">📐 布局结构</button>' : ''}
    ${layoutNodesJson ? '<button class="tab-btn" onclick="switchTab(\'editor\')">✏️ 交互布局</button>' : ''}
  </div>

  <div id="panel-diff" class="tab-panel active">
    <table>
      <thead>
        <tr>
          <th>组件名</th>
          <th>类型</th>
          <th>尺寸</th>
          <th>原始</th>
          <th>生成</th>
        </tr>
      </thead>
      <tbody>
        ${rows.join('')}
      </tbody>
    </table>
    ${colorSection}
    <div class="actions">
      <p>请在终端输入命令确认操作：</p>
      <code>apply</code> — 应用到项目目录 &nbsp;|&nbsp; <code>cancel</code> — 放弃本次任务
    </div>
  </div>

  ${hasLayout ? `<div id="panel-layout" class="tab-panel">${layoutSection}</div>` : ''}
  ${layoutNodesJson ? `<div id="panel-editor" class="tab-panel">${buildLayoutEditorHtml(layoutAdvice, nodeImages)}</div>` : ''}

  <script>
    function switchTab(name) {
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p => p.classList.remove('active'));
      document.getElementById('panel-' + name).classList.add('active');
      const buttons = document.querySelectorAll('.tab-btn');
      for (let i = 0; i < buttons.length; i++) {
        if (buttons[i].getAttribute('onclick')?.includes("'" + name + "'")) {
          buttons[i].classList.add('active');
          break;
        }
      }
    }
  </script>
</body>
</html>`;

    const { writeFile } = await import('fs/promises');
    await writeFile(outputPath, html, 'utf-8');
  }
}
