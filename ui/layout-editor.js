/**
 * 交互式布局编辑器模板
 * 可被 Diff 报告和 Prefab 预览共享
 */

function buildLayoutEditorHtml(layoutNodesJson, nodeImages) {
  const adjustedList = JSON.stringify([]);
  // Escape </script> to prevent premature script tag closing in HTML
  // Also handle case variations and whitespace: </script >, </SCRIPT>, etc.
  const escapeScriptEnd = (s) => s.replace(/<\s*\/\s*script\s*>/gi, '<\\/script>');
  const nodesStr = escapeScriptEnd(JSON.stringify(layoutNodesJson ?? []));
  const imagesStr = escapeScriptEnd(JSON.stringify(nodeImages ?? {}));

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
          <button class="editor-btn small" onclick="editorToggleLabels()" id="btnToggleLabels">👁️ 显示文本</button>
          <button class="editor-btn small" onclick="editorToggleEmpty()" id="btnToggleEmpty">👁️ 显示空节点</button>
          <button class="editor-btn small" onclick="editorToggleBorders()" id="btnToggleBorders">👁️ 显示边框</button>
          <button class="editor-btn small" onclick="editorScreenshot()" id="btnScreenshot">📷 截图</button>
        </div>
        <div class="editor-export">
          <h4>📋 人工调整 JSON</h4>
          <textarea id="editorJson" readonly></textarea>
          <button class="editor-btn" onclick="copyEditorJson()">📋 复制 JSON</button>
          <button class="editor-btn secondary" onclick="resetEditor()">🔄 重置</button>
        </div>
      </div>
    </div>
    <script>
      (function() {
        const LAYOUT_NODES = ${nodesStr};
        const AI_ADJUSTED = ${adjustedList};
        const NODE_IMAGES = ${imagesStr};
        const CANVAS_W = 900;
        const CANVAS_H = 600;

        console.log('[LayoutEditor] LAYOUT_NODES count:', LAYOUT_NODES.length);
        console.log('[LayoutEditor] NODE_IMAGES keys:', Object.keys(NODE_IMAGES).length);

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
        console.log('[LayoutEditor] rootNode:', rootNode ? rootNode.nodeName + ' (' + rootNode.nodeId + ')' : 'null');

        function getWorldPos(node) {
          if (!node.parentId) {
            return { x: node.position.x, y: node.position.y };
          }
          const parent = byId.get(node.parentId);
          const pw = parent ? getWorldPos(parent) : { x: 0, y: 0 };
          return { x: pw.x + node.position.x, y: pw.y + node.position.y };
        }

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

        function toCanvas(leftWorld, bottomWorld, w, h) {
          const left = (leftWorld - minWX) * SCALE + PADDING_X + panOffsetX;
          const top = (maxWY - (bottomWorld + h)) * SCALE + PADDING_Y + panOffsetY;
          return { left, top, width: w * SCALE, height: h * SCALE };
        }

        const canvas = document.getElementById('editorCanvas');
        const infoPanel = document.getElementById('editorInfo');
        const jsonArea = document.getElementById('editorJson');
        const manualOffsets = new Map();
        const manualResizes = new Map();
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

        let dragCandidate = null;
        let dragCandidateStartX = 0, dragCandidateStartY = 0;
        let dragCandidateRect = null;
        const DRAG_THRESHOLD = 5;

        const history = [];
        let historyIndex = -1;
        function pushHistory() {
          const snapshot = {
            offsets: new Map(manualOffsets),
            resizes: new Map(manualResizes),
            selectedNodeId: selectedNodeId
          };
          for (const [k, v] of snapshot.offsets) snapshot.offsets.set(k, { x: v.x, y: v.y });
          for (const [k, v] of snapshot.resizes) snapshot.resizes.set(k, { width: v.width, height: v.height });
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

        const displayOffsets = new Map();
        function computeDisplayOffsets() {
          displayOffsets.clear();
          for (const n of LAYOUT_NODES) {
            if (!n.parentId) continue;
            const parent = byId.get(n.parentId);
            if (!parent) continue;
            const siblings = childrenOf.get(n.parentId) || [];
            const allZero = siblings.every(s => s.position.x === 0 && s.position.y === 0);
            if (allZero && siblings.length > 1) {
              const idx = siblings.indexOf(n);
              displayOffsets.set(n.nodeId, { x: idx * 12, y: -idx * 20 });
            }
          }
        }

        function render() {
          canvas.innerHTML = '';
          computeDisplayOffsets();
          console.log('[LayoutEditor] render() called, rootNode:', rootNode ? rootNode.nodeName : 'null');
          if (!rootNode) {
            console.error('[LayoutEditor] rootNode is null/undefined');
            return;
          }
          const queue = [rootNode];
          let renderedCount = 0;
          while (queue.length) {
            const n = queue.shift();
            if (!n) { console.error('[LayoutEditor] null node in queue'); continue; }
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

            const isLabelNode = (n.componentTypes || []).some(t => new RegExp('Label|RichText|BitmapLabel', 'i').test(t));
            if (labelsHidden && isLabelNode) continue;

            const isEmptyNode = !NODE_IMAGES[n.nodeId] && !isLabelNode;
            if (emptyHidden && isEmptyNode) continue;

            const div = document.createElement('div');
            div.className = 'editor-node' + (bordersHidden ? ' no-border' : '');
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
            renderedCount++;
          }
          console.log('[LayoutEditor] rendered', renderedCount, 'nodes');
          console.log('[LayoutEditor] canvas child count:', canvas.children.length);
        }

        function escapeHtml(t) {
          return t.replace(new RegExp('&', 'g'), '&amp;').replace(new RegExp('<', 'g'), '&lt;').replace(new RegExp('>', 'g'), '&gt;');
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

        document.addEventListener('mousemove', function(e) {
          if (panning) {
            panOffsetX += e.clientX - panStartX;
            panOffsetY += e.clientY - panStartY;
            panStartX = e.clientX;
            panStartY = e.clientY;
            render();
            return;
          }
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
            const dy = -(e.clientY - dragStartY) / SCALE;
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
            const dh = -(e.clientY - resizeStartY) / SCALE;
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
          if (dragCandidate && !dragNodeId) {
            dragCandidate = null;
            dragCandidateRect = null;
          }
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

          hits.sort((a, b) => a.area - b.area);
          const hit = hits[0];
          selectedNodeId = hit.node.nodeId;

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

        let labelsHidden = true;
        window.editorToggleLabels = function() {
          labelsHidden = !labelsHidden;
          const btn = document.getElementById('btnToggleLabels');
          if (btn) btn.textContent = labelsHidden ? '👁️ 显示文本' : '👁️ 隐藏文本';
          render();
        };

        let emptyHidden = true;
        window.editorToggleEmpty = function() {
          emptyHidden = !emptyHidden;
          const btn = document.getElementById('btnToggleEmpty');
          if (btn) btn.textContent = emptyHidden ? '👁️ 显示空节点' : '👁️ 隐藏空节点';
          render();
        };

        let bordersHidden = true;
        window.editorToggleBorders = function() {
          bordersHidden = !bordersHidden;
          const btn = document.getElementById('btnToggleBorders');
          if (btn) btn.textContent = bordersHidden ? '👁️ 显示边框' : '👁️ 隐藏边框';
          render();
        };

        window.editorScreenshot = async function() {
          const btn = document.getElementById('btnScreenshot');
          if (btn) { btn.disabled = true; btn.textContent = '⏳ 截图中...'; }
          // Temporarily remove checkerboard background for clean screenshot
          const originalBackground = canvas.style.background;
          const originalBackgroundSize = canvas.style.backgroundSize;
          const originalBackgroundPosition = canvas.style.backgroundPosition;
          canvas.style.background = '#1a1a2e';
          canvas.style.backgroundSize = '';
          canvas.style.backgroundPosition = '';
          try {
            const htmlToImage = window.htmlToImage;
            if (!htmlToImage || !htmlToImage.toPng) {
              throw new Error('html-to-image 库未加载，请刷新页面重试');
            }
            const dataUrl = await htmlToImage.toPng(canvas, { pixelRatio: 2, backgroundColor: '#1a1a2e' });
            const base64Content = dataUrl.replace(new RegExp('^data:image/png;base64,'), '');
            const fileName = 'layout-screenshot-' + new Date().toISOString().split(':').join('-').split('.').join('-') + '.png';
            const filePath = 'workspace/' + fileName;
            await invoke('write_base64_file', { path: filePath, content: base64Content });
            await invoke('open_directory', { path: filePath });
            alert('✅ 截图已保存到: ' + filePath);
          } catch (err) {
            console.error('截图失败:', err);
            alert('截图失败: ' + (err.message || String(err)));
          } finally {
            canvas.style.background = originalBackground;
            canvas.style.backgroundSize = originalBackgroundSize;
            canvas.style.backgroundPosition = originalBackgroundPosition;
            if (btn) { btn.disabled = false; btn.textContent = '📷 截图'; }
          }
        };

        pushHistory();
        render();
        updateJson();
      })();
    </script>
  `;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { buildLayoutEditorHtml };
}
