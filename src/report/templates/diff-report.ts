/**
 * Diff 报告 HTML 模板
 *
 * 将 diff.ts 中的 HTML/CSS/JS 模板提取到独立文件，便于维护。
 */

export interface DiffReportTemplateData {
  taskId: string;
  refsCount: number;
  rows: string[];
  colorSection: string;
  originalDir: string;
  generatedDir: string;
  styleVersionId: string;
  formalizedCount: number;
  localFormalizedUuids: string[];
}

export function buildDiffHtml(data: DiffReportTemplateData): string {
  const {
    taskId,
    refsCount,
    rows,
    colorSection,
    originalDir,
    generatedDir,
    styleVersionId,
    formalizedCount,
    localFormalizedUuids,
  } = data;

  const generatedCount = refsCount - formalizedCount;

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <title>换皮 Diff 报告 — ${taskId}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; margin: 20px; background: #f5f5f5; }
    h1 { font-size: 20px; margin-bottom: 10px; }
    h2 { font-size: 16px; margin-top: 30px; margin-bottom: 10px; }
    h3 { font-size: 14px; margin: 0 0 12px 0; color: #333; }
    .info { color: #666; margin-bottom: 20px; }
    .table-wrapper { max-height: 480px; overflow-y: auto; border: 1px solid #eee; border-radius: 6px; margin-bottom: 20px; }
    .table-wrapper table { width: 100%; border-collapse: collapse; background: #fff; box-shadow: none; margin-bottom: 0; }
    .table-wrapper thead th { position: sticky; top: 0; z-index: 10; }
    th { background: #333; color: #fff; padding: 10px; text-align: left; font-weight: 500; }
    td { padding: 10px; border-bottom: 1px solid #eee; vertical-align: top; }
    tr:hover { background: #fafafa; }
    tr.formalized { background: #f0f9f0; }
    tr.formalized:hover { background: #e8f5e8; }
    tr.mismatch { background: #fffbf0; }
    tr.mismatch:hover { background: #fff8e1; }
    .name { font-weight: 600; }
    .badge { display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 11px; margin-left: 6px; font-weight: 600; }
    .badge.sliced { background: #fff3cd; color: #856404; }
    .badge.hidden { background: #d1ecf1; color: #0c5460; }
    .badge.cached { background: #d4edda; color: #155724; }
    .badge.version { background: #e2e3e5; color: #383d41; }
    .badge.failed { background: #f8d7da; color: #721c24; }
    .badge.retried { background: #fff3cd; color: #856404; }
    .badge.formalized { background: #d4edda; color: #155724; }
    .badge.local-formalized { background: #e3f2fd; color: #1565c0; }
    .badge.mismatch { background: #fff3cd; color: #856404; }
    .btn-row-apply { padding: 4px 10px; border: 1px solid #28a745; background: #fff; color: #28a745; border-radius: 4px; cursor: pointer; font-size: 12px; }
    .btn-row-apply:hover { background: #28a745; color: #fff; }
    .btn-row-apply:disabled { border-color: #ccc; color: #999; cursor: not-allowed; background: #f5f5f5; }
    td.action-cell { text-align: center; }
    .badge.creativity { background: #e3f2fd; color: #1565c0; }
    .image img { max-width: 120px; max-height: 120px; border: 1px solid #ddd; border-radius: 4px; }
    td.image { cursor: pointer; position: relative; }
    td.image:hover img { box-shadow: 0 0 0 2px #1976d2; }
    td.image:hover .img-placeholder { border-color: #1976d2; background: #f0f7ff; }
    td.image::after { opacity: 0; transition: opacity 0.15s; pointer-events: none; }
    td.image:hover::after {
      content: '📁 打开文件位置';
      position: absolute;
      bottom: 4px; left: 50%; transform: translateX(-50%);
      background: rgba(0,0,0,0.75); color: #fff;
      padding: 2px 8px; border-radius: 4px;
      font-size: 11px; white-space: nowrap; opacity: 1;
      z-index: 10;
    }
    .img-placeholder { width: 120px; height: 80px; display: flex; align-items: center; justify-content: center; border: 2px dashed #ddd; border-radius: 4px; color: #999; font-size: 12px; text-align: center; }
    .color-swatch { display: inline-block; width: 20px; height: 20px; border-radius: 4px; border: 1px solid #ccc; margin-right: 8px; vertical-align: middle; }
    .actions { margin-top: 20px; text-align: center; }
    .actions button { padding: 10px 24px; margin: 0 8px; font-size: 14px; border: none; border-radius: 6px; cursor: pointer; }
    .btn-apply { background: #28a745; color: #fff; }
    .btn-apply:hover { background: #218838; }
    .btn-apply:disabled { background: #6c757d; cursor: not-allowed; }
    .btn-cancel { background: #6c757d; color: #fff; }
    tr.sliced td { background: #fffbf0; }
    tr.hidden-node td { background: #f0f9ff; }

    /* Checkbox column */
    .checkbox-cell { width: 32px; text-align: center; padding: 10px 4px; }
    .checkbox-cell input[type="checkbox"] { width: 18px; height: 18px; cursor: pointer; }
    .checkbox-cell input[type="checkbox"]:disabled { cursor: not-allowed; opacity: 0.5; }

    /* Toolbar */
    .diff-toolbar {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 12px;
      padding: 12px 16px;
      background: #fff;
      border-radius: 6px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
    }
    .diff-toolbar .toolbar-left { display: flex; gap: 8px; align-items: center; }
    .diff-toolbar .toolbar-right { margin-left: auto; display: flex; gap: 8px; align-items: center; }
    .diff-toolbar button {
      padding: 6px 14px;
      border: 1px solid #ddd;
      border-radius: 4px;
      background: #fff;
      cursor: pointer;
      font-size: 13px;
    }
    .diff-toolbar button:hover { background: #f5f5f5; }
    .diff-toolbar .style-info {
      font-size: 12px;
      color: #666;
      font-family: monospace;
    }
    .diff-toolbar .count-info {
      font-size: 13px;
      color: #333;
    }
    .diff-toolbar .count-info .highlight { color: #28a745; font-weight: 600; }

    /* Status bar */
    .status-bar {
      padding: 12px 16px;
      background: #fff3cd;
      border-radius: 6px;
      margin-bottom: 12px;
      font-size: 13px;
      color: #856404;
      display: none;
    }
    .status-bar.visible { display: block; }
    .status-bar.success { background: #d4edda; color: #155724; }
    .status-bar.error { background: #f8d7da; color: #721c24; }

    /* Apply panel */
    .apply-panel {
      background: #fff;
      padding: 20px;
      border-radius: 8px;
      box-shadow: 0 1px 3px rgba(0,0,0,0.1);
      margin-top: 20px;
      text-align: center;
    }
    .apply-panel p { margin: 0 0 12px; color: #666; font-size: 13px; }
    .apply-panel .btn-apply { padding: 12px 32px; font-size: 15px; }
    .apply-panel .btn-apply-all { background: #1976d2; color: #fff; }
    .apply-panel .btn-apply-all:hover { background: #1565c0; }

    /* Tabs */
    .tabs { display: flex; gap: 4px; margin-bottom: 16px; border-bottom: 2px solid #ddd; }
    .tab-btn { padding: 10px 20px; border: none; background: none; cursor: pointer; font-size: 14px; color: #666; border-bottom: 2px solid transparent; margin-bottom: -2px; }
    .tab-btn:hover { color: #333; }
    .tab-btn.active { color: #1976d2; border-bottom-color: #1976d2; font-weight: 600; }
    .tab-panel { display: none; }
    .tab-panel.active { display: block; }

    /* Layout panel */
    @media (max-width: 1200px) {
      /* responsive styles if needed */
    }
  </style>
</head>
<body>
  <h1>换皮 Diff 报告</h1>
  <div class="info">任务 ID: ${taskId} | 组件数: ${refsCount}</div>

  <div class="tabs">
    <button class="tab-btn active" onclick="switchTab('diff')">🖼 图片对比</button>
  </div>

  <div id="panel-diff" class="tab-panel active">
    <div class="diff-toolbar">
      <div class="toolbar-left">
        <button onclick="selectAll(true)">☑️ 全选</button>
        <button onclick="selectAll(false)">⬜ 取消全选</button>
        <button onclick="invertSelection()">🔄 反选</button>
      </div>
      <div class="toolbar-right">
        <span class="style-info">版本: ${styleVersionId}</span>
        <span class="count-info">已选 <span class="highlight" id="selectedCount">0</span> / ${generatedCount} 个可应用</span>
      </div>
    </div>

    <div class="status-bar" id="statusBar"></div>

    <div class="table-wrapper">
      <table>
        <thead>
          <tr>
            <th style="width:32px;text-align:center;"><input type="checkbox" id="headerCheckbox" onclick="toggleHeaderCheckbox()"></th>
            <th>组件名</th>
            <th>类型</th>
            <th>尺寸</th>
            <th>原始</th>
            <th>生成</th>
            <th style="width:60px;text-align:center;">操作</th>
          </tr>
        </thead>
        <tbody>
          ${rows.join('')}
        </tbody>
      </table>
    </div>
    ${colorSection}

    <div class="apply-panel">
      <p>勾选需要应用到项目的资源，点击按钮确认操作。<br>
         <span style="color:#28a745;font-weight:600;">${formalizedCount}</span> 个已正式化（自动跳过） | 
         <span style="color:#1976d2;font-weight:600;">${generatedCount}</span> 个可应用</p>
      <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap;">
        <button class="btn-apply btn-apply-all" id="btnApplySelected" onclick="applySelected()" disabled>
          ✅ 应用选中资源到项目
        </button>
        <button class="btn-apply" id="btnApplyAll" onclick="applyAll()">
          📦 应用全部可应用资源
        </button>
      </div>
      <p style="margin-top:12px;color:#999;font-size:12px;">
        应用后会覆盖项目中的原图，并记录到 .cocos-ai-skin/formalized-assets.json
      </p>
    </div>
  </div>

  <script>
    const ORIGINAL_DIR = ${JSON.stringify(originalDir)};
    const GENERATED_DIR = ${JSON.stringify(generatedDir)};
    const STYLE_VERSION_ID = ${JSON.stringify(styleVersionId)};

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

    // Checkbox management
    function getCheckboxes() {
      return document.querySelectorAll('.row-checkbox:not(:disabled)');
    }

    function updateSelectedCount() {
      const checked = document.querySelectorAll('.row-checkbox:checked:not(:disabled)').length;
      document.getElementById('selectedCount').textContent = checked;
      document.getElementById('btnApplySelected').disabled = checked === 0;

      // Update header checkbox state
      const all = getCheckboxes();
      const header = document.getElementById('headerCheckbox');
      if (all.length === 0) {
        header.indeterminate = false;
        header.checked = false;
      } else {
        const allChecked = Array.from(all).every(cb => cb.checked);
        const noneChecked = Array.from(all).every(cb => !cb.checked);
        header.checked = allChecked;
        header.indeterminate = !allChecked && !noneChecked;
      }
    }

    function selectAll(checked) {
      getCheckboxes().forEach(cb => cb.checked = checked);
      updateSelectedCount();
    }

    function invertSelection() {
      getCheckboxes().forEach(cb => cb.checked = !cb.checked);
      updateSelectedCount();
    }

    function toggleHeaderCheckbox() {
      const header = document.getElementById('headerCheckbox');
      selectAll(header.checked);
    }

    // Attach listeners to all row checkboxes
    document.querySelectorAll('.row-checkbox').forEach(cb => {
      cb.addEventListener('change', updateSelectedCount);
    });

    function getSelectedUuids() {
      return Array.from(document.querySelectorAll('.row-checkbox:checked:not(:disabled)')).map(cb => cb.dataset.uuid);
    }

    function showStatus(message, type) {
      const bar = document.getElementById('statusBar');
      bar.textContent = message;
      bar.className = 'status-bar visible ' + (type || '');
    }

    function hideStatus() {
      document.getElementById('statusBar').classList.remove('visible');
    }

    function applySelected() {
      const uuids = getSelectedUuids();
      if (uuids.length === 0) {
        showStatus('请至少选择一个资源', 'error');
        return;
      }
      doApply(uuids);
    }

    function applyAll() {
      const all = getCheckboxes();
      if (all.length === 0) {
        showStatus('没有可应用的资源', 'error');
        return;
      }
      const uuids = Array.from(all).map(cb => cb.dataset.uuid);
      doApply(uuids);
    }

    function doApply(uuids) {
      showStatus('正在应用 ' + uuids.length + ' 个资源到项目...');

      // Try Tauri postMessage first
      if (window.parent !== window) {
        window.parent.postMessage({
          type: 'apply-formalized',
          uuids: uuids,
          styleVersionId: STYLE_VERSION_ID,
          originalDir: ORIGINAL_DIR,
          generatedDir: GENERATED_DIR,
        }, '*');
        showStatus('✅ 已发送应用到父窗口，等待处理...', 'success');
        return;
      }

      // CLI mode: show command hint
      showStatus('CLI 模式: 请运行 --apply 命令（功能待实现）', 'error');
    }

    function applySingle(uuid) {
      doApply([uuid]);
    }

    // Listen for apply-complete message from parent
    window.addEventListener('message', function(e) {
      if (e.data && e.data.type === 'apply-complete') {
        if (e.data.success) {
          showStatus('✅ ' + e.data.message, 'success');
          // Update UI: mark applied uuids as formalized
          if (e.data.uuids) {
            for (const u of e.data.uuids) {
              const row = document.querySelector('tr[data-uuid="' + u + '"]');
              if (row) {
                const cb = row.querySelector('.row-checkbox');
                if (cb) { cb.disabled = true; cb.checked = true; }
                row.classList.add('formalized');
                // Update action cell: show local-formalized badge + replace button
                const actionCell = row.querySelector('td.action-cell');
                if (actionCell) {
                  actionCell.innerHTML = '<span class="badge local-formalized">✓ 本地正式</span><button class="btn-row-apply" onclick="applySingle(\'' + u + '\')" title="重新应用以覆盖旧资源">↻ 覆盖</button>';
                }
              }
            }
          }
          updateSelectedCount();
        } else {
          showStatus('❌ ' + e.data.message, 'error');
        }
      }
    });

    // Click image cells to open file location (select the file in explorer)
    document.querySelectorAll('td.image').forEach(function(td) {
      td.addEventListener('click', function() {
        const filePath = td.dataset.filePath;
        if (!filePath) return;
        if (window.parent !== window) {
          window.parent.postMessage({ type: 'open-directory', path: filePath }, '*');
        } else {
          alert('📁 文件路径: ' + filePath + '\\n\\n请在文件管理器中手动打开');
        }
      });
    });

    // Initialize count
    updateSelectedCount();
  </script>
</body>
</html>`;
}
