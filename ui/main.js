// Tauri 2 frontend
let invoke;
let listen;

let isRunning = false;
let outputBuffer = [];
let currentDiffTaskDir = null;

// ── Utilities ──
function debounce(fn, ms) {
  let timer;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), ms);
  };
}

// ── Init ──
document.addEventListener('DOMContentLoaded', async () => {
  // 轮询等待 Tauri API 注入（最多 5 秒）
  let attempts = 0;
  while ((!window.__TAURI__?.core?.invoke) && attempts < 100) {
    await new Promise(r => setTimeout(r, 50));
    attempts++;
  }
  if (window.__TAURI__?.core?.invoke) {
    invoke = window.__TAURI__.core.invoke;
    listen = window.__TAURI__.event.listen;
    setupListeners();
    loadHistory();
    loadFormState();
  } else {
    appendTerminal('Tauri API 加载失败，请刷新页面重试', 'error');
  }
});

function setupListeners() {
  // Listen to CLI stdout stream
  listen('cli-output', (event) => {
    appendTerminal(event.payload, 'info');
  });
  // Listen to CLI stderr stream
  listen('cli-error', (event) => {
    appendTerminal(event.payload, 'error');
  });

  // Target color toggle
  document.getElementById('useTargetColor').addEventListener('change', (e) => {
    document.getElementById('targetColorGroup').style.display = e.target.checked ? 'block' : 'none';
  });

  // Color picker sync
  document.getElementById('targetColor').addEventListener('input', (e) => {
    document.getElementById('targetColorHex').value = e.target.value;
  });

  // Prefab path change → auto load preview
  document.getElementById('prefabPath').addEventListener('change', () => {
    loadPrefabPreview();
  });

  // Auto-save form state on any input change
  const saveTriggers = ['projectPath', 'prefabPath', 'prompt', 'modelType', 'apiKey', 'apiUrl',
    'creativity', 'previewCount', 'bailianRegion', 'comfyuiUrl', 'comfyuiWorkflow',
    'concurrency', 'retries', 'targetColor', 'targetColorHex', 'mock', 'dryRun',
    'skipColors', 'force', 'autoSelect', 'refreshCache', 'useTargetColor', 'enableLayoutAdvisor'];
  for (const id of saveTriggers) {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('change', saveFormState);
      if (el.tagName === 'INPUT' && (el.type === 'text' || el.type === 'password' || el.type === 'textarea')) {
        el.addEventListener('input', debounce(saveFormState, 500));
      }
    }
  }
  document.querySelectorAll('input[name="prefabMode"]').forEach(el => {
    el.addEventListener('change', saveFormState);
  });

  // Diff panel image click: open directory (delegation)
  document.getElementById('diffContainer').addEventListener('click', async (e) => {
    const cell = e.target.closest('td.diff-image');
    if (cell && cell.dataset.filePath) {
      try {
        await invoke('open_directory', { path: cell.dataset.filePath });
      } catch (err) {
        appendTerminal(`打开目录失败: ${err}`, 'error');
      }
    }
  });
}

function updateModelOptions() {
  const model = document.getElementById('modelType').value;
  document.getElementById('bailianOptions').classList.toggle('hidden', model !== 'bailian');
  document.getElementById('comfyuiOptions').classList.toggle('hidden', model !== 'comfyui');
}

// ── File Selection ──
async function selectDirectory(inputId) {
  try {
    const path = await invoke('select_directory');
    if (path) {
      document.getElementById(inputId).value = path;
    }
  } catch (err) {
    appendTerminal(`选择目录失败: ${err}`, 'error');
  }
}

async function selectPrefab() {
  const mode = document.querySelector('input[name="prefabMode"]:checked').value;
  try {
    const path = mode === 'file'
      ? await invoke('select_prefab_file')
      : await invoke('select_prefab_dir');
    if (path) {
      document.getElementById('prefabPath').value = path;
      // Auto-load preview after selection
      await loadPrefabPreview();
    }
  } catch (err) {
    appendTerminal(`选择失败: ${err}`, 'error');
  }
}

function updatePrefabMode() {
  const mode = document.querySelector('input[name="prefabMode"]:checked').value;
  const btn = document.getElementById('prefabBrowseBtn');
  btn.textContent = mode === 'file' ? '浏览文件' : '浏览目录';
}

// ── Run CLI ──
async function run() {
  if (isRunning) return;

  const projectPath = document.getElementById('projectPath').value.trim();
  const prefabPath = document.getElementById('prefabPath').value.trim();
  const prompt = document.getElementById('prompt').value.trim();
  const apiKey = document.getElementById('apiKey').value.trim();
  const apiUrl = document.getElementById('apiUrl').value.trim();
  const modelType = document.getElementById('modelType').value;
  const creativity = document.getElementById('creativity').value;
  const previewCount = document.getElementById('previewCount').value;
  const bailianRegion = document.getElementById('bailianRegion').value;
  const comfyuiUrl = document.getElementById('comfyuiUrl').value.trim();
  const comfyuiWorkflow = document.getElementById('comfyuiWorkflow').value.trim();
  const dryRun = document.getElementById('dryRun').checked;
  const skipColors = document.getElementById('skipColors').checked;
  const force = document.getElementById('force').checked;
  const autoSelect = document.getElementById('autoSelect').checked;
  const refreshCache = document.getElementById('refreshCache').checked;
  const useTargetColor = document.getElementById('useTargetColor').checked;
  const targetColor = document.getElementById('targetColor').value;
  const concurrency = document.getElementById('concurrency').value;
  const retries = document.getElementById('retries').value;
  const enableLayoutAdvisor = document.getElementById('enableLayoutAdvisor').checked;
  const prefabMode = document.querySelector('input[name="prefabMode"]:checked').value;
  const mock = document.getElementById('mock').checked;

  // Validation
  if (!projectPath) { alert('请填写项目路径'); return; }
  if (!prefabPath) { alert('请选择 Prefab'); return; }
  if (!prompt) { alert('请填写风格描述'); return; }
  if (modelType !== 'mock' && !mock && !apiKey) { alert('请填写 API Key，或选择 Mock 模式'); return; }
  if (modelType === 'comfyui' && !comfyuiWorkflow) { alert('ComfyUI 模式需要填写工作流 JSON 路径'); return; }

  // Build args
  const args = [];

  // Collect per-component configs and pass to CLI
  const componentConfigs = collectPreviewConfig();
  const componentConfigPath = 'workspace/component-config.json';
  try {
    await invoke('write_file', {
      path: componentConfigPath,
      content: JSON.stringify({ components: componentConfigs }, null, 2),
    });
    args.push('--component-config', componentConfigPath);
  } catch (err) {
    appendTerminal(`写入组件配置失败: ${err}`, 'warning');
  }

  if (prefabMode === 'file') {
    // Convert absolute path to relative path within project
    const relPath = prefabPath.replace(projectPath, '').replace(/^[/\\]/, '');
    args.push('--prefab', relPath);
  } else {
    const relPath = prefabPath.replace(projectPath, '').replace(/^[/\\]/, '');
    args.push('--prefab-dir', relPath);
  }

  args.push('--project', projectPath);
  args.push('--prompt', prompt);

  // Model selection
  if (modelType === 'bailian') {
    args.push('--bailian');
    if (bailianRegion) args.push('--api-url', bailianRegion);
  } else if (modelType === 'comfyui') {
    args.push('--comfyui');
    args.push('--comfyui-workflow', comfyuiWorkflow);
    if (comfyuiUrl) args.push('--api-url', comfyuiUrl);
  }
  if (mock || modelType === 'mock') args.push('--mock');
  if (apiKey) args.push('--api-key', apiKey);
  if (apiUrl && modelType === 'image2') args.push('--api-url', apiUrl);
  if (dryRun) args.push('--dry-run');
  if (skipColors) args.push('--skip-colors');
  if (force) args.push('--force');
  if (autoSelect || previewCount === '0') {
    args.push('--auto-select', '0');
  } else {
    appendTerminal('⚠️ GUI 不支持交互式预览选择，默认使用第 1 个预览', 'warning');
    args.push('--auto-select', '0');
  }
  if (refreshCache) args.push('--refresh-cache');
  if (useTargetColor) args.push('--target-color', targetColor);
  if (concurrency) args.push('--concurrency', concurrency);
  if (retries !== '' && retries !== undefined) args.push('--retries', retries);
  if (enableLayoutAdvisor) args.push('--enable-layout-advisor');
  args.push('--creativity', creativity);
  args.push('--preview-count', previewCount);

  // Output JSON for parsing results
  args.push('--output-json', 'workspace/last-result.json');

  // ── Cost confirmation dialog ──
  const isRealApi = modelType !== 'mock' && !mock;
  const previewNum = parseInt(previewCount, 10);
  let costWarning = '';
  if (isRealApi) {
    const previewCost = previewNum > 0 ? `\n• 预览图: ${previewNum} 张` : '';
    const forceWarning = force ? '\n• ⚠️ 强制重新生成: 跳过缓存，全部重新调用 API' : '\n• 版本缓存: 已生成的组件会自动跳过（节省额度）';
    costWarning = `运行配置确认:

🤖 模型: ${modelType === 'bailian' ? '阿里云百炼' : modelType === 'comfyui' ? 'ComfyUI' : 'OpenAI GPT Image-2'}${previewCost}${forceWarning}

💡 提示: 如果之前用相同 prefab + prompt 生成过，未勾选"强制重新生成"会自动复用已有结果，不消耗 API 额度。

确认开始换皮?`;
  }
  if (isRealApi && !confirm(costWarning)) {
    return;
  }

  // Clear terminal
  clearTerminal();
  appendTerminal(`▶ node dist/cli/index.js ${args.map(a => a.includes(' ') ? `"${a}"` : a).join(' ')}`, 'success');
  appendTerminal('─'.repeat(60), 'info');

  isRunning = true;
  setRunButtonState(true);
  switchTab('terminal');

  try {
    const result = await invoke('run_cli', { args });
    appendTerminal('─'.repeat(60), 'info');
    appendTerminal(`✅ 进程退出码: ${result.exit_code}`, result.exit_code === 0 ? 'success' : 'error');

    if (result.stderr) {
      appendTerminal(result.stderr, 'error');
    }

    // Load result JSON and show diff
    if (result.exit_code === 0) {
      await loadLastResult();
      // Save preview config for this task so it can be restored later
      try {
        const resultJson = await invoke('read_file', { path: 'workspace/last-result.json' });
        const resultData = JSON.parse(resultJson);
        if (resultData.results && resultData.results.length > 0) {
          const last = resultData.results[resultData.results.length - 1];
          const taskId = last.workspaceDir.split(/[/\\]/).pop();
          await saveTaskConfig(taskId);
        }
      } catch (err) {
        appendTerminal(`保存任务配置失败: ${err}`, 'warning');
      }
    }
  } catch (err) {
    appendTerminal(`❌ 运行失败: ${err}`, 'error');
  } finally {
    isRunning = false;
    setRunButtonState(false);
    loadHistory();
  }
}

// ── Terminal ──
function clearTerminal() {
  document.getElementById('terminal').innerHTML = '';
  outputBuffer = [];
}

function appendTerminal(text, type = 'info') {
  const term = document.getElementById('terminal');
  const line = document.createElement('div');
  line.className = `line ${type}`;
  line.textContent = text;
  term.appendChild(line);
  term.scrollTop = term.scrollHeight;
  outputBuffer.push({ text, type });
}

function setRunButtonState(running) {
  const btn = document.getElementById('runBtn');
  btn.disabled = running;
  btn.textContent = running ? '⏳ 运行中...' : '▶ 开始换皮';
}

// ── Tabs ──
function switchTab(name) {
  document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
  document.querySelector(`.tab[onclick="switchTab('${name}')"]`).classList.add('active');
  document.getElementById(`panel-${name}`).classList.add('active');
}

// ── Form State Cache (localStorage) ──
const FORM_CACHE_KEY = 'cocos-ai-skin-form-state';

function getFormState() {
  const state = {};
  // Text / textarea / select / number inputs
  const inputs = ['projectPath', 'prefabPath', 'prompt', 'modelType', 'apiKey', 'apiUrl',
    'creativity', 'previewCount', 'bailianRegion', 'comfyuiUrl', 'comfyuiWorkflow',
    'concurrency', 'retries', 'targetColor', 'targetColorHex'];
  for (const id of inputs) {
    const el = document.getElementById(id);
    if (el) state[id] = el.value;
  }
  // Checkboxes
  const checks = ['mock', 'dryRun', 'skipColors', 'force', 'autoSelect', 'refreshCache', 'useTargetColor', 'enableLayoutAdvisor'];
  for (const id of checks) {
    const el = document.getElementById(id);
    if (el) state[id] = el.checked;
  }
  // Radio
  const prefabMode = document.querySelector('input[name="prefabMode"]:checked');
  if (prefabMode) state.prefabMode = prefabMode.value;
  return state;
}

function saveFormState() {
  try {
    localStorage.setItem(FORM_CACHE_KEY, JSON.stringify(getFormState()));
  } catch {
    // ignore quota exceeded
  }
}

function loadFormState() {
  try {
    const raw = localStorage.getItem(FORM_CACHE_KEY);
    if (!raw) return;
    const state = JSON.parse(raw);

    // Restore text inputs
    const inputs = ['projectPath', 'prefabPath', 'prompt', 'modelType', 'apiKey', 'apiUrl',
      'creativity', 'previewCount', 'bailianRegion', 'comfyuiUrl', 'comfyuiWorkflow',
      'concurrency', 'retries', 'targetColor', 'targetColorHex'];
    for (const id of inputs) {
      if (state[id] !== undefined) {
        const el = document.getElementById(id);
        if (el) el.value = state[id];
      }
    }
    // Restore checkboxes
    const checks = ['mock', 'dryRun', 'skipColors', 'force', 'autoSelect', 'refreshCache', 'useTargetColor', 'enableLayoutAdvisor'];
    for (const id of checks) {
      if (state[id] !== undefined) {
        const el = document.getElementById(id);
        if (el) el.checked = state[id];
      }
    }
    // Restore radio
    if (state.prefabMode) {
      const radio = document.querySelector(`input[name="prefabMode"][value="${state.prefabMode}"]`);
      if (radio) radio.checked = true;
    }

    // Trigger UI updates
    updateModelOptions();
    updatePrefabMode();
    const targetColorGroup = document.getElementById('targetColorGroup');
    if (targetColorGroup) {
      targetColorGroup.style.display = document.getElementById('useTargetColor')?.checked ? 'block' : 'none';
    }
    const creativityValue = document.getElementById('creativityValue');
    if (creativityValue) {
      creativityValue.textContent = document.getElementById('creativity')?.value ?? '5';
    }

    // Auto-load preview if prefab is set
    if (state.prefabPath && state.projectPath) {
      loadPrefabPreview();
    }
  } catch {
    // ignore corrupted cache
  }
}

function resetFormState() {
  if (!confirm('确定要清空所有缓存的配置吗？')) return;
  localStorage.removeItem(FORM_CACHE_KEY);
  location.reload();
}

// ── Prefab Preview Sub-Tabs ──
async function switchPreviewTab(name) {
  document.querySelectorAll('.preview-tab-btn').forEach(t => t.classList.remove('active'));
  document.querySelectorAll('.preview-tab-panel').forEach(p => p.classList.remove('active'));
  document.getElementById('previewTab-' + name).classList.add('active');
  document.getElementById('preview-panel-' + name).classList.add('active');

  // Defer interactive layout editor rendering until user actually clicks the tab
  if (name === 'editor' && currentPreviewData && !editorRendered) {
    await renderPreviewEditor(currentPreviewData);
    editorRendered = true;
  }
}

// ── Prefab Preview ──
let currentPreviewData = null;
let currentPrefabPath = '';
let lastGeneratedDir = ''; // Last task's output directory for generated images
let editorRendered = false; // whether interactive layout editor has been rendered

// ── Formalized Assets State ──
let formalizedAssetsCache = [];
let formalizedViewMode = 'grid'; // 'grid' | 'tree'
let formalizedSearchQuery = '';
let formalizedExpandedFolders = new Set(); // for tree view

// ── Working Prefab Config (saved before loading historical task preview) ──
let workingPrefabConfig = null; // { projectPath, prefabPath, prefabMode, prompt, modelType, creativity, ... }

async function loadPrefabPreview() {
  const projectPath = document.getElementById('projectPath').value.trim();
  const prefabPath = document.getElementById('prefabPath').value.trim();

  if (!projectPath || !prefabPath) {
    document.getElementById('prefabPreviewEmpty').style.display = 'block';
    document.getElementById('prefabPreviewContent').style.display = 'none';
    return;
  }

  // Check if prefab path changed
  const prefabKey = projectPath + '|' + prefabPath;
  if (prefabKey === currentPrefabPath && currentPreviewData) {
    return; // Already loaded
  }
  currentPrefabPath = prefabKey;

  document.getElementById('prefabPreviewEmpty').style.display = 'none';
  document.getElementById('prefabPreviewContent').style.display = 'flex';

  // Show loading
  document.getElementById('previewTableBody').innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-dim);padding:20px;">解析中...</td></tr>';

  try {
    const relPath = prefabPath.replace(projectPath, '').replace(/^[/\\]/, '');
    const outputPath = 'workspace/preview-cache.json';
    const args = [
      '--project', projectPath,
      '--prefab', relPath,
      '--parse-preview',
      '--output-json', outputPath,
    ];

    const result = await invoke('run_cli', { args });
    if (result.exit_code !== 0) {
      document.getElementById('previewTableBody').innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--error);padding:20px;">解析失败: ${escapeHtml(result.stderr || '未知错误')}</td></tr>`;
      return;
    }

    // Use output_json from CLI result directly (Rust backend reads the file)
    const jsonStr = result.output_json || await invoke('read_file', { path: outputPath });
    if (!jsonStr) {
      document.getElementById('previewTableBody').innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--error);padding:20px;">解析结果为空</td></tr>';
      return;
    }
    const data = JSON.parse(jsonStr);
    currentPreviewData = data;

    // Render images and layout text immediately
    // Interactive layout editor is deferred until user clicks the tab
    editorRendered = false;
    await renderPreviewImages(data);
    renderPreviewLayout(data);
  } catch (err) {
    document.getElementById('previewTableBody').innerHTML = `<tr><td colspan="8" style="text-align:center;color:var(--error);padding:20px;">解析失败: ${escapeHtml(String(err))}</td></tr>`;
  }
}

async function renderPreviewImages(data) {
  const tbody = document.getElementById('previewTableBody');
  const projectPath = document.getElementById('projectPath').value.trim();
  const globalPrompt = document.getElementById('prompt').value.trim();
  const globalCreativity = document.getElementById('creativity').value;

  document.getElementById('previewImageCount').textContent = `共 ${data.totalImages} 张图片（已去重）/ ${data.totalNodes} 个节点`;

  if (data.spriteFrames.length === 0) {
    tbody.innerHTML = '<tr><td colspan="9" style="text-align:center;color:var(--text-dim);padding:20px;">未找到图片资源</td></tr>';
    updatePreviewRunButtonState();
    return;
  }

  // Load formalized assets for marking
  let formalizedUuids = new Set();
  try {
    const assetsJson = await invoke('read_file', { path: `${projectPath}/.cocos-ai-skin/formalized-assets.json` });
    const assets = JSON.parse(assetsJson);
    for (const key of Object.keys(assets)) {
      formalizedUuids.add(key);
    }
  } catch {
    // no formalized assets
  }

  // Phase 1: Render table skeleton with placeholder images (fast, no IPC)
  let html = '';
  for (let i = 0; i < data.spriteFrames.length; i++) {
    const ref = data.spriteFrames[i];
    const imagePath = projectPath + '/' + ref.relativePath;
    const sizeText = ref.size ? `${ref.size.width}×${ref.size.height}` : '?';
    const badges = [];
    if (ref.isSliced) badges.push('<span class="badge sliced">9-SLICE</span>');
    if (ref.isHidden) badges.push('<span class="badge hidden">HIDDEN</span>');

    const isFormalized = formalizedUuids.has(ref.uuid);
    const formalizedBadge = isFormalized ? '<span class="badge formalized" style="background:#d4edda;color:#155724;margin-left:4px;">✓ 正式</span>' : '';
    const rowBg = isFormalized ? 'background:rgba(78,201,176,0.08);' : '';

    // Checkbox: non-formalized default checked; formalized default unchecked + disabled
    const checkboxChecked = isFormalized ? '' : 'checked';
    const checkboxDisabled = isFormalized ? 'disabled' : '';

    html += `
      <tr data-uuid="${ref.uuid}" data-index="${i}" data-formalized="${isFormalized}" style="${rowBg}">
        <td class="col-checkbox" style="width:36px;text-align:center;">
          <input type="checkbox" class="row-checkbox" data-uuid="${ref.uuid}" ${checkboxChecked} ${checkboxDisabled} />
        </td>
        <td class="col-path">
          <div style="font-weight:600;font-size:12px;">${escapeHtml(ref.nodeName)}${formalizedBadge}</div>
          <div style="color:var(--text-dim);font-size:11px;word-break:break-all;">${escapeHtml(ref.relativePath)}</div>
          ${badges.join('')}
        </td>
        <td class="col-type">${ref.componentType}</td>
        <td class="col-size">${sizeText}</td>
        <td class="col-image" data-file-path="${escapeHtml(imagePath.replace(/\\/g, '/'))}" title="点击打开文件位置">
          <span class="img-placeholder" style="display:flex;align-items:center;justify-content:center;height:60px;">
            <span style="color:var(--text-dim);font-size:11px;">加载中...</span>
          </span>
        </td>
        <td class="col-prompt">
          <textarea class="prompt-input" placeholder="留空使用全局提示词..." rows="2"></textarea>
        </td>
        <td class="col-image generated-col" data-generated="empty" data-file-path="" title="生成后点击打开文件位置">
          <span style="color:var(--text-dim);font-size:11px;">-</span>
        </td>
        <td class="col-actions">
          <div class="action-row creativity-row">
            <label style="font-size:11px;color:var(--text-dim);white-space:nowrap;">创意度</label>
            <input type="range" class="creativity-slider" min="1" max="10" value="${globalCreativity}" oninput="this.nextElementSibling.textContent=this.value">
            <span class="creativity-value">${globalCreativity}</span>
          </div>
          <div class="action-row" style="margin-top:4px;">
            <input type="checkbox" class="force-regenerate" title="强制重新生成（忽略正式化缓存）" ${isFormalized ? '' : 'disabled'}>
            <span style="font-size:11px;color:var(--text-dim);">强制生成</span>
          </div>
          <div class="action-row">
            <button onclick="regenerateSingle('${ref.uuid}', ${i})">🔄 重新生成</button>
          </div>
        </td>
        <td class="col-newsize">
          <input type="text" class="new-size" value="${ref.size ? ref.size.width + 'x' + ref.size.height : ''}" placeholder="宽x高" title="自定义生成尺寸">
        </td>
      </tr>
    `;
  }
  tbody.innerHTML = html;

  // Bind checkbox events + force-regenerate interaction
  tbody.querySelectorAll('.row-checkbox').forEach(cb => {
    cb.addEventListener('change', updatePreviewRunButtonState);
  });
  tbody.querySelectorAll('.force-regenerate').forEach(fcb => {
    fcb.addEventListener('change', function() {
      const row = this.closest('tr');
      const isFormalized = row.dataset.formalized === 'true';
      if (isFormalized) {
        const cb = row.querySelector('.row-checkbox');
        if (this.checked) {
          cb.disabled = false;
          if (!cb.checked) cb.checked = true;
        } else {
          cb.disabled = true;
          cb.checked = false;
        }
        updatePreviewRunButtonState();
      }
    });
  });

  // Attach click handlers early
  tbody.querySelectorAll('.col-image[data-file-path]').forEach(td => {
    td.style.cursor = 'pointer';
    td.addEventListener('click', async () => {
      const filePath = td.dataset.filePath;
      if (filePath) {
        try {
          await invoke('open_directory', { path: filePath });
        } catch (err) {
          appendTerminal(`打开文件位置失败: ${err}`, 'error');
        }
      }
    });
  });

  // Phase 2: Load images in batches with frame yielding (non-blocking)
  const BATCH_SIZE = 5;
  for (let batchStart = 0; batchStart < data.spriteFrames.length; batchStart += BATCH_SIZE) {
    const batchEnd = Math.min(batchStart + BATCH_SIZE, data.spriteFrames.length);
    const batch = data.spriteFrames.slice(batchStart, batchEnd);

    // Load batch in parallel
    const batchResults = await Promise.all(
      batch.map(async (ref) => {
        const imagePath = projectPath + '/' + ref.relativePath;
        try {
          const imgData = await invoke('read_image_base64', { path: imagePath });
          return { uuid: ref.uuid, imagePath, html: `<img src="data:image/png;base64,${imgData}" alt="original" style="max-height:80px;max-width:100%;" />` };
        } catch {
          return { uuid: ref.uuid, imagePath, html: '<span style="color:var(--text-dim);font-size:11px;">无图片</span>' };
        }
      })
    );

    // Update DOM for this batch
    for (const result of batchResults) {
      const row = tbody.querySelector(`tr[data-uuid="${result.uuid}"]`);
      if (row) {
        const td = row.querySelector('.col-image[data-file-path]');
        if (td) {
          td.innerHTML = result.html;
          td.dataset.filePath = result.imagePath.replace(/\\/g, '/');
        }
      }
    }

    // Yield frame to keep UI responsive between batches
    if (batchEnd < data.spriteFrames.length) {
      await new Promise(r => requestAnimationFrame(r));
    }
  }

  // Load generated images if available
  if (lastGeneratedDir) {
    await updateGeneratedColumn();
  }

  updatePreviewRunButtonState();
}

// Preview checkbox management
function previewGetCheckboxes() {
  return document.querySelectorAll('#previewTableBody .row-checkbox:not(:disabled)');
}

function previewUpdateSelectedCount() {
  const checked = document.querySelectorAll('#previewTableBody .row-checkbox:checked:not(:disabled)').length;
  document.getElementById('previewSelectedCount').textContent = checked;

  const all = previewGetCheckboxes();
  const header = document.getElementById('previewHeaderCheckbox');
  if (header) {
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
}

function updatePreviewRunButtonState() {
  previewUpdateSelectedCount();
  const checked = document.querySelectorAll('#previewTableBody .row-checkbox:checked:not(:disabled)').length;
  const runBtn = document.getElementById('runBtn');
  if (runBtn) {
    runBtn.disabled = checked === 0;
  }
}

function previewSelectAll(checked) {
  previewGetCheckboxes().forEach(cb => cb.checked = checked);
  updatePreviewRunButtonState();
}

function previewInvertSelection() {
  previewGetCheckboxes().forEach(cb => cb.checked = !cb.checked);
  updatePreviewRunButtonState();
}

function previewToggleHeader() {
  const header = document.getElementById('previewHeaderCheckbox');
  previewSelectAll(header.checked);
}

function renderPreviewLayout(data) {
  const container = document.getElementById('previewLayoutContent');
  if (!data.layoutText) {
    container.innerHTML = '<p style="color:var(--text-dim);">无布局信息</p>';
    return;
  }

  container.innerHTML = `
    <div class="layout-container-preview">
      <div class="layout-tree-preview">
        <h3 style="margin-bottom:12px;font-size:14px;">📐 原始布局结构</h3>
        <pre>${escapeHtml(data.layoutText)}</pre>
      </div>
    </div>
  `;
}

async function renderPreviewEditor(data) {
  const container = document.getElementById('previewEditorContent');
  if (!data.layouts || !data.layouts.nodes || data.layouts.nodes.length === 0) {
    container.innerHTML = '<p style="color:var(--text-dim);">无布局数据</p>';
    return;
  }

  // Show loading state
  const totalNodes = data.layouts.nodes.length;
  container.innerHTML = `
    <div style="display:flex;flex-direction:column;align-items:center;justify-content:center;padding:60px;gap:16px;">
      <div style="width:40px;height:40px;border:3px solid var(--border);border-top-color:var(--accent);border-radius:50%;animation:spin 1s linear infinite;"></div>
      <div style="color:var(--text-dim);font-size:14px;">正在构建交互布局...</div>
      <div style="color:var(--text-dim);font-size:12px;" id="editorLoadingProgress">0 / ${totalNodes} 节点</div>
    </div>
  `;

  const projectPath = document.getElementById('projectPath').value.trim();
  const nodeImages = {};

  // Load original images in batches with progress updates
  if (data.spriteFrames && data.spriteFrames.length > 0) {
    const BATCH_SIZE = 5;
    let loaded = 0;
    const total = data.spriteFrames.length;

    for (let batchStart = 0; batchStart < data.spriteFrames.length; batchStart += BATCH_SIZE) {
      const batchEnd = Math.min(batchStart + BATCH_SIZE, data.spriteFrames.length);
      const batch = data.spriteFrames.slice(batchStart, batchEnd);

      await Promise.all(
        batch.map(async (ref) => {
          if (!ref.nodeId || !ref.relativePath) return;
          try {
            const imagePath = projectPath + '/' + ref.relativePath;
            const imgData = await invoke('read_image_base64', { path: imagePath });
            nodeImages[ref.nodeId] = imgData;
          } catch {
            // Skip missing images
          }
          loaded++;
        })
      );

      // Update progress
      const progressEl = document.getElementById('editorLoadingProgress');
      if (progressEl) {
        progressEl.textContent = `${loaded} / ${total} 图片`;
      }

      // Yield frame to keep UI responsive
      if (batchEnd < data.spriteFrames.length) {
        await new Promise(r => requestAnimationFrame(r));
      }
    }
  }

  // Build HTML offscreen then swap (minimizes reflows)
  console.log('[renderPreviewEditor] nodes count:', data.layouts.nodes.length, 'images count:', Object.keys(nodeImages).length);
  const html = buildLayoutEditorHtml(data.layouts.nodes, nodeImages);
  console.log('[renderPreviewEditor] HTML length:', html.length);
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;
  console.log('[renderPreviewEditor] script count:', wrapper.querySelectorAll('script').length);

  // Re-create script elements to trigger execution (innerHTML scripts don't run)
  wrapper.querySelectorAll('script').forEach(oldScript => {
    const newScript = document.createElement('script');
    if (oldScript.src) newScript.src = oldScript.src;
    else newScript.textContent = oldScript.textContent;
    oldScript.replaceWith(newScript);
  });

  container.innerHTML = '';
  container.appendChild(wrapper);
  console.log('[renderPreviewEditor] appended to container');
}

// ── Task Config Save / Restore ──

function collectPreviewConfig() {
  const configs = [];
  document.querySelectorAll('#previewTableBody tr[data-uuid]').forEach(row => {
    const uuid = row.dataset.uuid;
    const checkbox = row.querySelector('.row-checkbox');
    const promptInput = row.querySelector('.prompt-input');
    const creativitySlider = row.querySelector('.creativity-slider');
    const newSize = row.querySelector('.new-size');
    const forceRegenerate = row.querySelector('.force-regenerate');
    const isSelected = checkbox?.checked ?? false;
    configs.push({
      uuid,
      prompt: promptInput?.value ?? '',
      creativity: creativitySlider?.value ?? '1',
      newSize: newSize?.value ?? '',
      forceRegenerate: forceRegenerate?.checked ?? false,
      skip: !isSelected,
    });
  });
  return configs;
}

async function saveTaskConfig(taskId) {
  const state = getFormState();
  const components = collectPreviewConfig();
  const config = {
    ...state,
    components,
    savedAt: new Date().toISOString(),
  };
  await invoke('write_file', {
    path: `workspace/${taskId}/task-config.json`,
    content: JSON.stringify(config, null, 2),
  });
}

function restorePreviewConfig(components) {
  for (const cfg of components) {
    const row = document.querySelector(`#previewTableBody tr[data-uuid="${cfg.uuid}"]`);
    if (!row) continue;
    const promptInput = row.querySelector('.prompt-input');
    const creativitySlider = row.querySelector('.creativity-slider');
    const newSize = row.querySelector('.new-size');
    const creativityValue = row.querySelector('.creativity-value');
    const forceRegenerate = row.querySelector('.force-regenerate');
    if (promptInput) promptInput.value = cfg.prompt ?? '';
    if (creativitySlider) {
      creativitySlider.value = cfg.creativity ?? '1';
      if (creativityValue) creativityValue.textContent = cfg.creativity ?? '1';
    }
    if (newSize) newSize.value = cfg.newSize ?? '';
    if (forceRegenerate && cfg.forceRegenerate !== undefined) {
      forceRegenerate.checked = cfg.forceRegenerate;
    }
  }
}

async function loadTaskPreview(taskId) {
  try {
    // Save current working config before overwriting
    if (!workingPrefabConfig) {
      workingPrefabConfig = {
        projectPath: document.getElementById('projectPath').value,
        prefabPath: document.getElementById('prefabPath').value,
        prefabMode: document.querySelector('input[name="prefabMode"]:checked')?.value,
        prompt: document.getElementById('prompt').value,
        modelType: document.getElementById('modelType').value,
        creativity: document.getElementById('creativity').value,
        apiKey: document.getElementById('apiKey').value,
        apiUrl: document.getElementById('apiUrl').value,
      };
      updateWorkingPrefabLabel();
    }

    appendTerminal(`📂 正在加载任务 ${taskId}...`, 'info');

    // 1. Read saved config
    let config;
    try {
      const configJson = await invoke('read_file', { path: `workspace/${taskId}/task-config.json` });
      config = JSON.parse(configJson);
      appendTerminal(`  ✅ 读取 task-config.json 成功`, 'info');
    } catch (cfgErr) {
      // Fallback: try to load from task-info.json (older tasks or when preview was never saved)
      appendTerminal(`  ⚠️ task-config.json 不存在，尝试从 task-info.json 恢复...`, 'warning');
      const infoJson = await invoke('read_file', { path: `workspace/${taskId}/task-info.json` });
      const info = JSON.parse(infoJson);
      config = {
        projectPath: info.projectPath,
        prefabPath: info.prefabPath,
        prompt: info.prompt,
        modelType: info.model,
        creativity: String(info.creativity ?? 5),
        components: (info.generatedAssets || []).map(a => ({
          uuid: a.uuid,
          // If component prompt equals global prompt, save as empty (will use global)
          prompt: (a.prompt && a.prompt !== info.prompt) ? a.prompt : '',
          creativity: String(a.creativity ?? info.creativity ?? 5),
          newSize: a.newSize ? `${a.newSize.width}x${a.newSize.height}` : '',
        })),
      };
      appendTerminal(`  ✅ 从 task-info.json 恢复 ${config.components.length} 个组件`, 'info');
    }

    // 2. Fill global form fields
    const textFields = ['projectPath', 'prefabPath', 'prompt', 'modelType', 'apiKey', 'apiUrl',
      'creativity', 'previewCount', 'bailianRegion', 'comfyuiUrl', 'comfyuiWorkflow',
      'concurrency', 'retries', 'targetColor', 'targetColorHex'];
    for (const id of textFields) {
      if (config[id] !== undefined) {
        const el = document.getElementById(id);
        if (el) el.value = config[id];
      }
    }
    const checkFields = ['mock', 'dryRun', 'skipColors', 'force', 'autoSelect', 'refreshCache', 'useTargetColor', 'enableLayoutAdvisor'];
    for (const id of checkFields) {
      if (config[id] !== undefined) {
        const el = document.getElementById(id);
        if (el) el.checked = config[id];
      }
    }
    if (config.prefabMode) {
      const radio = document.querySelector(`input[name="prefabMode"][value="${config.prefabMode}"]`);
      if (radio) radio.checked = true;
      updatePrefabMode();
    }
    // Update UI states
    updateModelOptions();
    const targetColorGroup = document.getElementById('targetColorGroup');
    if (targetColorGroup) {
      targetColorGroup.style.display = document.getElementById('useTargetColor')?.checked ? 'block' : 'none';
    }
    const creativityValue = document.getElementById('creativityValue');
    if (creativityValue) {
      creativityValue.textContent = document.getElementById('creativity')?.value ?? '5';
    }
    appendTerminal(`  ✅ 表单字段已填充`, 'info');

    // 3. Reset cache so prefab is re-parsed even if same prefab
    currentPreviewData = null;
    currentPrefabPath = '';

    // 4. Load prefab preview
    appendTerminal(`  🔄 正在解析 Prefab...`, 'info');
    await loadPrefabPreview();
    appendTerminal(`  ✅ Prefab 解析完成`, 'info');

    // 5. Restore per-component configs
    if (config.components && config.components.length > 0) {
      await new Promise(r => requestAnimationFrame(r));
      restorePreviewConfig(config.components);
      appendTerminal(`  ✅ 已恢复 ${config.components.length} 个组件配置`, 'info');
    }

    // 6. Try to load generated images from this task
    lastGeneratedDir = `workspace/${taskId}/output`;
    await updateGeneratedColumn();

    // 7. Show "return to working" button
    const returnBtn = document.getElementById('btnReturnWorking');
    if (returnBtn && workingPrefabConfig) {
      returnBtn.style.display = 'inline-block';
    }

    // 8. Switch to prefab preview tab
    switchTab('prefab-preview');
    appendTerminal(`✅ 已加载任务 ${taskId} 的预览配置`, 'success');
  } catch (err) {
    appendTerminal(`❌ 加载任务预览失败: ${err}`, 'error');
    console.error('loadTaskPreview error:', err);
  }
}

function updateWorkingPrefabLabel() {
  const label = document.getElementById('workingPrefabLabel');
  if (!label) return;
  if (workingPrefabConfig && workingPrefabConfig.prefabPath) {
    const name = workingPrefabConfig.prefabPath.split(/[/\\]/).pop();
    label.textContent = `当前操作: ${name}`;
  } else {
    label.textContent = '';
  }
}

async function returnToWorkingPrefab() {
  if (!workingPrefabConfig) {
    appendTerminal('❌ 没有保存的工作配置', 'error');
    return;
  }

  const cfg = workingPrefabConfig;
  appendTerminal('↩ 正在返回当前操作的 Prefab...', 'info');

  // Restore form fields
  document.getElementById('projectPath').value = cfg.projectPath || '';
  document.getElementById('prefabPath').value = cfg.prefabPath || '';
  document.getElementById('prompt').value = cfg.prompt || '';
  document.getElementById('modelType').value = cfg.modelType || 'image2';
  document.getElementById('creativity').value = cfg.creativity || '5';
  document.getElementById('creativityValue').textContent = cfg.creativity || '5';
  document.getElementById('apiKey').value = cfg.apiKey || '';
  document.getElementById('apiUrl').value = cfg.apiUrl || '';

  if (cfg.prefabMode) {
    const radio = document.querySelector(`input[name="prefabMode"][value="${cfg.prefabMode}"]`);
    if (radio) radio.checked = true;
    updatePrefabMode();
  }

  updateModelOptions();

  // Reset cache and reload
  currentPreviewData = null;
  currentPrefabPath = '';
  lastGeneratedDir = '';

  await loadPrefabPreview();

  // Hide return button
  const returnBtn = document.getElementById('btnReturnWorking');
  if (returnBtn) returnBtn.style.display = 'none';

  appendTerminal('✅ 已返回当前操作的 Prefab', 'success');
}

async function regenerateSingle(uuid, index) {
  if (isRunning) { alert('当前有任务正在运行，请等待完成'); return; }

  const projectPath = document.getElementById('projectPath').value.trim();
  const prefabPath = document.getElementById('prefabPath').value.trim();
  const globalPrompt = document.getElementById('prompt').value.trim();
  if (!projectPath || !prefabPath) { alert('请填写项目路径和 Prefab 路径'); return; }
  if (!globalPrompt) { alert('请填写风格描述'); return; }

  // Find row config
  const tbody = document.getElementById('previewTableBody');
  const row = tbody.querySelector(`tr[data-uuid="${uuid}"]`);
  if (!row) { alert('未找到对应资源行'); return; }

  const promptInput = row.querySelector('.prompt-input');
  const creativitySlider = row.querySelector('.creativity-slider');
  const newSize = row.querySelector('.new-size');
  const forceRegenerate = row.querySelector('.force-regenerate');

  const rowPrompt = promptInput?.value?.trim() || globalPrompt;
  const rowCreativity = creativitySlider?.value ?? document.getElementById('creativity').value;
  const rowNewSize = newSize?.value ?? '';

  // Build component config: only target is selected & forced, others skipped
  const allConfigs = collectPreviewConfig();
  const singleConfig = allConfigs.map(c => ({
    ...c,
    skip: c.uuid !== uuid,
    forceRegenerate: c.uuid === uuid ? true : (c.forceRegenerate ?? false),
    prompt: c.uuid === uuid ? rowPrompt : c.prompt,
    creativity: c.uuid === uuid ? rowCreativity : c.creativity,
    newSize: c.uuid === uuid ? rowNewSize : c.newSize,
  }));

  const componentConfigPath = 'workspace/component-config-single.json';
  try {
    await invoke('write_file', {
      path: componentConfigPath,
      content: JSON.stringify({ components: singleConfig }, null, 2),
    });
  } catch (err) {
    alert('写入单资源配置失败: ' + err);
    return;
  }

  // Build CLI args (reuse run() logic but lightweight)
  const args = [];
  args.push('--component-config', componentConfigPath);

  const prefabMode = document.querySelector('input[name="prefabMode"]:checked').value;
  const relPath = prefabPath.replace(projectPath, '').replace(/^[/\\]/, '');
  if (prefabMode === 'file') {
    args.push('--prefab', relPath);
  } else {
    args.push('--prefab-dir', relPath);
  }

  args.push('--project', projectPath);
  args.push('--prompt', globalPrompt);

  const modelType = document.getElementById('modelType').value;
  const apiKey = document.getElementById('apiKey').value.trim();
  const apiUrl = document.getElementById('apiUrl').value.trim();
  const bailianRegion = document.getElementById('bailianRegion').value;
  const comfyuiUrl = document.getElementById('comfyuiUrl').value.trim();
  const comfyuiWorkflow = document.getElementById('comfyuiWorkflow').value.trim();
  const mock = document.getElementById('mock').checked;
  const skipColors = document.getElementById('skipColors').checked;
  const useTargetColor = document.getElementById('useTargetColor').checked;
  const targetColor = document.getElementById('targetColor').value;
  const concurrency = document.getElementById('concurrency').value;
  const retries = document.getElementById('retries').value;

  if (modelType === 'bailian') {
    args.push('--bailian');
    if (bailianRegion) args.push('--api-url', bailianRegion);
  } else if (modelType === 'comfyui') {
    args.push('--comfyui');
    args.push('--comfyui-workflow', comfyuiWorkflow);
    if (comfyuiUrl) args.push('--api-url', comfyuiUrl);
  }
  if (mock || modelType === 'mock') args.push('--mock');
  if (apiKey) args.push('--api-key', apiKey);
  if (apiUrl && modelType === 'image2') args.push('--api-url', apiUrl);
  if (skipColors) args.push('--skip-colors');
  if (useTargetColor) args.push('--target-color', targetColor);
  if (concurrency) args.push('--concurrency', concurrency);
  if (retries !== '' && retries !== undefined) args.push('--retries', retries);
  args.push('--creativity', rowCreativity);
  args.push('--preview-count', '0');
  args.push('--auto-select', '0');
  args.push('--force');
  args.push('--output-json', 'workspace/last-single-result.json');

  // Cost confirmation
  const isRealApi = modelType !== 'mock' && !mock;
  if (isRealApi && !confirm('单资源重新生成将强制调用 API 生成 1 张图片，确认继续?')) {
    return;
  }

  // Update UI
  const btn = row.querySelector('button[onclick^="regenerateSingle"]');
  if (btn) { btn.disabled = true; btn.textContent = '⏳ 生成中...'; }
  isRunning = true;

  appendTerminal(`▶ 单资源重新生成: ${uuid.slice(0, 8)}...`, 'success');

  try {
    const result = await invoke('run_cli', { args });
    appendTerminal(`✅ 单资源生成退出码: ${result.exit_code}`, result.exit_code === 0 ? 'success' : 'error');
    if (result.stderr) appendTerminal(result.stderr, 'error');

    if (result.exit_code === 0) {
      // Load generated image from latest task output
      try {
        const resultJson = await invoke('read_file', { path: 'workspace/last-single-result.json' });
        const resultData = JSON.parse(resultJson);
        if (resultData.results && resultData.results.length > 0) {
          const last = resultData.results[resultData.results.length - 1];
          const outputDir = last.workspaceDir + '/output';
          const ref = currentPreviewData.spriteFrames.find(r => r.uuid === uuid);
          if (ref && ref.relativePath) {
            const genPath = outputDir.replace(/\\/g, '/') + '/' + ref.relativePath;
            const genCell = row.querySelector('.generated-col');
            if (genCell) {
              try {
                const genImgData = await invoke('read_image_base64', { path: genPath });
                genCell.innerHTML = `<img src="data:image/png;base64,${genImgData}" alt="generated" />`;
                genCell.dataset.generated = 'loaded';
                genCell.dataset.filePath = genPath;
                genCell.style.cursor = 'pointer';
                appendTerminal(`✅ 已更新预览: ${ref.nodeName}`, 'success');
              } catch (imgErr) {
                appendTerminal(`⚠️ 生成成功但加载图片失败: ${imgErr}`, 'warning');
              }
            }
          }
        }
      } catch (parseErr) {
        appendTerminal(`⚠️ 解析结果失败: ${parseErr}`, 'warning');
      }
    }
  } catch (err) {
    appendTerminal(`❌ 单资源生成失败: ${err}`, 'error');
  } finally {
    isRunning = false;
    if (btn) { btn.disabled = false; btn.textContent = '🔄 重新生成'; }
  }
}

// ── Results / Diff ──
async function loadLastResult() {
  try {
    const jsonStr = await invoke('read_file', { path: 'workspace/last-result.json' });
    const result = JSON.parse(jsonStr);

    if (result.results && result.results.length > 0) {
      const last = result.results[result.results.length - 1];
      if (last.workspaceDir) {
        lastGeneratedDir = last.workspaceDir + '\\output';
        // If preview table is already rendered, update generated column immediately
        updateGeneratedColumn();
      }
      if (last.workspaceDir) {
        // Load diff panel dynamically from task-info.json
        await loadDiffPanel(last.workspaceDir);
        switchTab('diff');
      }
    }
  } catch (err) {
    appendTerminal(`加载结果失败: ${err}`, 'warning');
  }
}

async function updateGeneratedColumn() {
  if (!lastGeneratedDir || !currentPreviewData) return;
  const tbody = document.getElementById('previewTableBody');
  if (!tbody) return;
  const rows = tbody.querySelectorAll('tr[data-uuid]');
  for (const row of rows) {
    const uuid = row.dataset.uuid;
    const ref = currentPreviewData.spriteFrames.find(r => r.uuid === uuid);
    if (!ref || !ref.relativePath) continue;
    const genPath = lastGeneratedDir.replace(/\\/g, '/') + '/' + ref.relativePath;
    const genCell = row.querySelector('.generated-col');
    if (!genCell) continue;
    try {
      const genImgData = await invoke('read_image_base64', { path: genPath });
      genCell.innerHTML = `<img src="data:image/png;base64,${genImgData}" alt="generated" />`;
      genCell.dataset.generated = 'loaded';
      genCell.dataset.filePath = genPath;
      genCell.style.cursor = 'pointer';
    } catch {
      // Generated image not found, keep placeholder
    }
  }
}

async function loadHistory() {
  try {
    const tasks = await invoke('list_workspace_tasks');
    const container = document.getElementById('historyList');

    if (tasks.length === 0) {
      container.innerHTML = '<p style="color:var(--text-dim);padding:20px;">暂无历史任务，请先运行换皮流程。</p>';
      return;
    }

    container.innerHTML = '';
    // Show newest first
    for (const task of [...tasks].reverse()) {
      // Try to load layout advice for this task
      let layoutBadge = '';
      try {
        const adviceJson = await invoke('read_file', { path: `workspace/${task}/layout-advice.json` });
        const advice = JSON.parse(adviceJson);
        if (advice.adjustments && advice.adjustments.length > 0) {
          layoutBadge = `<span style="background:#e3f2fd;color:#1565c0;padding:2px 8px;border-radius:4px;font-size:12px;margin-left:8px;">📐 ${advice.adjustments.length} 项布局调整</span>`;
        }
      } catch {
        // No layout advice
      }

      const card = document.createElement('div');
      card.className = 'result-card';
      card.innerHTML = `
        <h4>📁 ${task} ${layoutBadge}</h4>
        <p style="color:var(--text-dim);font-size:12px;">工作区目录: workspace/${task}</p>
        <div class="actions">
          <button class="btn" onclick="loadTaskPreview('${task}')">📋 加载预览</button>
          <button class="btn" onclick="previewTask('${task}')">查看 Diff</button>
          <button class="btn" onclick="previewLayout('${task}')">查看布局</button>
          <button class="btn" onclick="openTaskDir('${task}')">打开目录</button>
          <button class="btn" style="background:#dc3545;color:#fff;margin-left:auto;" onclick="deleteTask('${task}')">🗑️ 删除</button>
        </div>
      `;
      container.appendChild(card);
    }
  } catch (err) {
    console.error('加载历史失败:', err);
  }
}

async function previewTask(taskName) {
  try {
    await loadDiffPanel(`workspace/${taskName}`);
    switchTab('diff');
  } catch (err) {
    alert(`加载报告失败: ${err}`);
  }
}

async function previewLayout(taskName) {
  try {
    let content = '';
    // Load layout text
    try {
      const layoutText = await invoke('read_file', { path: `workspace/${taskName}/layout.txt` });
      content += `<h3>📐 原始布局结构</h3><pre style="background:#f5f5f5;padding:12px;border-radius:4px;overflow:auto;font-size:12px;line-height:1.5;">${escapeHtml(layoutText)}</pre>`;
    } catch {
      content += '<p style="color:var(--text-dim)">无布局结构信息</p>';
    }

    // Load layout advice
    try {
      const adviceJson = await invoke('read_file', { path: `workspace/${taskName}/layout-advice.json` });
      const advice = JSON.parse(adviceJson);
      if (advice.adjustments && advice.adjustments.length > 0) {
        content += '<h3>🤖 AI 布局调整建议</h3><table style="width:100%;border-collapse:collapse;font-size:13px;">';
        content += '<tr style="background:var(--bg);text-align:left;"><th style="padding:8px;border:1px solid var(--border)">节点</th><th style="padding:8px;border:1px solid var(--border)">操作</th><th style="padding:8px;border:1px solid var(--border)">参数</th><th style="padding:8px;border:1px solid var(--border)">原因</th></tr>';
        for (const adj of advice.adjustments) {
          let detail = '';
          if (adj.action === 'resize') detail = `w:${adj.width}, h:${adj.height}`;
          else if (adj.action === 'offset') detail = `x:${adj.x}, y:${adj.y}`;
          else if (adj.action === 'reposition') detail = `→ ${adj.target}`;
          else if (adj.action === 'scale') detail = `sx:${adj.scaleX}, sy:${adj.scaleY}`;
          content += `<tr><td style="padding:8px;border:1px solid var(--border)">${adj.nodeName}</td><td style="padding:8px;border:1px solid var(--border)">${adj.action}</td><td style="padding:8px;border:1px solid var(--border)">${detail}</td><td style="padding:8px;border:1px solid var(--border);color:var(--text-dim)">${escapeHtml(adj.reason || '')}</td></tr>`;
        }
        content += '</table>';
      } else {
        content += '<p style="color:var(--text-dim)">AI 未建议布局调整</p>';
      }
      if (advice.notes) {
        content += `<p style="color:var(--text-dim);margin-top:8px;font-size:12px;">备注: ${escapeHtml(advice.notes)}</p>`;
      }
    } catch {
      content += '<p style="color:var(--text-dim)">无布局调整建议</p>';
    }

    const container = document.getElementById('diffContainer');
    container.innerHTML = `<div style="padding:20px;max-width:900px;margin:0 auto;color:var(--text);font-family:system-ui,sans-serif;">${content}</div>`;
    switchTab('diff');
  } catch (err) {
    alert(`加载布局信息失败: ${err}`);
  }
}

function escapeHtml(text) {
  if (!text) return '';
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

async function openOutputDir(taskName) {
  try {
    await invoke('open_directory', { path: `workspace/${taskName}/output` });
  } catch (err) {
    alert(`打开目录失败: ${err}`);
  }
}

async function openTaskDir(taskName) {
  try {
    await invoke('open_directory', { path: `workspace/${taskName}` });
  } catch (err) {
    alert(`打开目录失败: ${err}`);
  }
}

function showConfirmDialog(message, onConfirm) {
  const dialog = document.getElementById('confirmDialog');
  const msgEl = document.getElementById('confirmMessage');
  const okBtn = document.getElementById('confirmOk');
  const cancelBtn = document.getElementById('confirmCancel');

  msgEl.textContent = message;
  dialog.style.display = 'flex';

  const cleanup = () => {
    dialog.style.display = 'none';
    okBtn.onclick = null;
    cancelBtn.onclick = null;
  };

  okBtn.onclick = () => { cleanup(); onConfirm(); };
  cancelBtn.onclick = cleanup;
}

async function deleteTask(taskName) {
  showConfirmDialog(
    `确定要删除任务 "${taskName}" 吗？\n\n此操作将永久删除该任务的所有文件（生成的图片、备份、报告等），不可恢复。`,
    async () => {
      try {
        await invoke('delete_path', { path: `workspace/${taskName}` });
        // Also clean up apply-uuids temp file if exists
        try {
          await invoke('delete_path', { path: `workspace/${taskName}-apply-uuids.json` });
        } catch {
          // ignore if not exists
        }
        appendTerminal(`🗑️ 已删除任务: ${taskName}`, 'warning');
        await loadHistory();
        // If the deleted task was currently displayed, clear diff panel
        if (currentDiffTaskDir && currentDiffTaskDir.includes(taskName)) {
          currentDiffTaskDir = null;
          document.getElementById('diffContainer').innerHTML = '<p style="color:var(--text-dim);padding:40px;text-align:center;">运行换皮流程后将在此显示 Diff 报告。</p>';
        }
      } catch (err) {
        alert(`删除任务失败: ${err}`);
      }
    }
  );
}

// ── Apply from Diff Report ──
async function handleApplyFromDiff(data) {
  const projectPath = document.getElementById('projectPath').value.trim();
  const prefabPath = document.getElementById('prefabPath').value.trim();

  if (!projectPath || !prefabPath) {
    alert('请先填写项目路径和 Prefab 路径');
    return;
  }

  // Use current diff task dir if available, otherwise fall back to last-result.json
  let taskId = null;
  if (currentDiffTaskDir) {
    taskId = currentDiffTaskDir.split(/[/\\]/).pop();
  } else {
    try {
      const jsonStr = await invoke('read_file', { path: 'workspace/last-result.json' });
      const result = JSON.parse(jsonStr);
      if (result.results && result.results.length > 0) {
        const last = result.results[result.results.length - 1];
        taskId = last.workspaceDir.split(/[/\\]/).pop();
      }
    } catch {
      alert('无法读取任务信息');
      return;
    }
  }

  if (!taskId) {
    alert('未找到可应用的任务');
    return;
  }

  // Write selected UUIDs to temp file so CLI can filter
  const uuidsPath = `workspace/${taskId}-apply-uuids.json`;
  try {
    await invoke('write_file', { path: uuidsPath, content: JSON.stringify(data.uuids) });
  } catch (err) {
    appendTerminal(`写入 UUID 列表失败: ${err}`, 'error');
    return;
  }

  // Build CLI args for apply
  const relPath = prefabPath.replace(projectPath, '').replace(/^[/\\]/, '');
  const args = [
    '--project', projectPath,
    '--prefab', relPath,
    '--apply', taskId,
  ];

  appendTerminal(`▶ Applying ${data.uuids.length} assets from task ${taskId}...`, 'info');

  try {
    const result = await invoke('run_cli', { args });
    if (result.exit_code === 0) {
      appendTerminal('✅ 应用成功', 'success');
      loadFormalized();
      // Refresh diff panel to show updated formalization states
      if (currentDiffTaskDir) {
        await loadDiffPanel(currentDiffTaskDir);
      }
    } else {
      appendTerminal(`❌ 应用失败: ${result.stderr || '未知错误'}`, 'error');
    }
  } catch (err) {
    appendTerminal(`❌ 应用失败: ${err}`, 'error');
  }
}

// ── Diff Panel (Dynamic Rendering) ──

let diffRowsCache = [];

async function loadDiffPanel(taskDir) {
  currentDiffTaskDir = taskDir;
  const container = document.getElementById('diffContainer');
  container.innerHTML = '<p style="color:var(--text-dim);padding:40px;text-align:center;">加载 Diff 报告中...</p>';

  try {
    const taskInfoPath = taskDir.replace(/\\/g, '/') + '/task-info.json';
    const taskInfoRaw = await invoke('read_file', { path: taskInfoPath });
    const taskInfo = JSON.parse(taskInfoRaw);

    // Load current formalized assets from project
    let formalizedUuids = [];
    try {
      const projectPath = taskInfo.projectPath;
      const assetsRaw = await invoke('read_file', { path: `${projectPath}/.cocos-ai-skin/formalized-assets.json` });
      const assets = JSON.parse(assetsRaw);
      formalizedUuids = Object.keys(assets);
    } catch {
      // no formalized assets
    }

    const rows = buildDiffRows(taskInfo, formalizedUuids);
    diffRowsCache = rows;
    container.innerHTML = renderDiffPanel(rows, taskInfo);

    // Bind checkbox events via delegation
    container.querySelector('#diffTableBody').addEventListener('change', (e) => {
      if (e.target.classList.contains('row-checkbox')) {
        diffUpdateSelectedCount();
      }
    });
    diffUpdateSelectedCount();

    // Load images asynchronously
    await loadDiffImages(rows, taskDir, taskInfo.projectPath);
  } catch (err) {
    container.innerHTML = `<p style="color:var(--error);padding:40px;text-align:center;">加载 Diff 报告失败: ${escapeHtml(String(err))}</p>`;
  }
}

function buildDiffRows(taskInfo, formalizedUuids) {
  const { generatedAssets, spriteFrames, skippedUuids = [], failedUuids = [], mismatchUuids = [], cachedUuids = [], originalsDir } = taskInfo;

  // Map uuid -> first generated asset
  const genMap = new Map();
  for (const a of generatedAssets) {
    if (!genMap.has(a.uuid)) genMap.set(a.uuid, a);
  }

  // Merge sprite frame refs by uuid
  const refMap = new Map();
  for (const sf of spriteFrames || []) {
    if (!refMap.has(sf.uuid)) {
      refMap.set(sf.uuid, {
        nodeNames: new Set([sf.nodeName]),
        componentTypes: new Set([sf.componentType]),
        isSliced: sf.isSliced,
        isHidden: sf.isHidden,
      });
    } else {
      const existing = refMap.get(sf.uuid);
      existing.nodeNames.add(sf.nodeName);
      existing.componentTypes.add(sf.componentType);
      existing.isSliced = existing.isSliced || sf.isSliced;
      existing.isHidden = existing.isHidden || sf.isHidden;
    }
  }

  const rows = [];
  for (const [uuid, ref] of refMap.entries()) {
    const gen = genMap.get(uuid);
    const relativePath = gen?.relativePath || '';
    const fileName = relativePath.split('/').pop() || uuid.slice(0, 8);

    let status = 'generated';
    if (failedUuids.includes(uuid)) status = 'failed';
    else if (mismatchUuids.includes(uuid)) status = 'mismatch';
    else if (skippedUuids.includes(uuid)) status = 'skipped';
    else if (cachedUuids.includes(uuid)) status = 'cached';

    rows.push({
      uuid,
      relativePath,
      fileName,
      nodeNames: Array.from(ref.nodeNames),
      componentTypes: Array.from(ref.componentTypes),
      isSliced: ref.isSliced,
      isHidden: ref.isHidden,
      prompt: gen?.prompt || taskInfo.prompt || '',
      creativity: gen?.creativity ?? taskInfo.creativity ?? 5,
      oldSize: gen?.oldSize || { width: 0, height: 0 },
      newSize: gen?.newSize || { width: 0, height: 0 },
      status,
      originalPath: relativePath ? `${originalsDir}/${relativePath}` : '',
      generatedPath: gen?.newImagePath || '',
      isFormalized: formalizedUuids.includes(uuid),
    });
  }

  return rows;
}

function renderDiffPanel(rows, taskInfo) {
  const styleId = taskInfo.styleVersionId || 'unknown';
  const totalCount = rows.length;
  const formalizedCount = rows.filter(r => r.status === 'skipped' || r.status === 'mismatch').length;
  const failedCount = rows.filter(r => r.status === 'failed').length;
  const applyableCount = totalCount - formalizedCount;

  const rowHtml = rows.map(r => {
    const nodeNameBadges = r.nodeNames.map(n => `<span class="badge node-name">${escapeHtml(n)}</span>`).join('');
    const statusBadge = r.status === 'failed' ? '<span class="badge failed">FAIL</span>'
      : r.status === 'mismatch' ? '<span class="badge mismatch">⚠️ 风格变更</span>'
      : r.status === 'skipped' ? '<span class="badge formalized">✓ 正式化</span>'
      : r.status === 'cached' ? '<span class="badge cached">ACTIVE</span>'
      : '';
    const slicedBadge = r.isSliced ? '<span class="badge sliced">9-SLICE</span>' : '';
    const hiddenBadge = r.isHidden ? '<span class="badge hidden">HIDDEN</span>' : '';
    const promptShort = r.prompt.length > 40 ? r.prompt.slice(0, 40) + '…' : r.prompt;
    const sizeDisplay = r.oldSize.width && r.newSize.width
      ? `${r.oldSize.width}×${r.oldSize.height} → ${r.newSize.width}×${r.newSize.height}`
      : '?';
    const isAlreadyFormalized = r.status === 'skipped' || r.status === 'mismatch' || r.isFormalized;
    const checkboxDisabled = isAlreadyFormalized ? 'disabled checked' : '';
    const rowClass = isAlreadyFormalized ? (r.status === 'mismatch' ? 'mismatch' : 'formalized') : '';
    const actionCell = isAlreadyFormalized
      ? `<span class="badge local-formalized">✓ 本地正式</span><button class="btn-row-apply" onclick="diffApplySingle('${r.uuid}')" title="重新应用以覆盖旧资源">↻ 覆盖</button>`
      : `<button class="btn-row-apply" onclick="diffApplySingle('${r.uuid}')">应用</button>`;

    return `
      <tr class="${rowClass}" data-uuid="${r.uuid}">
        <td class="checkbox-cell"><input type="checkbox" class="row-checkbox" data-uuid="${r.uuid}" ${checkboxDisabled}></td>
        <td class="info-cell">
          <div class="file-name">${escapeHtml(r.fileName)} ${statusBadge}</div>
          <div class="file-path">${escapeHtml(r.relativePath)}</div>
          <div class="badges-row">${nodeNameBadges} ${slicedBadge} ${hiddenBadge}</div>
          <div class="prompt-text" title="${escapeHtml(r.prompt)}">${escapeHtml(promptShort)}</div>
        </td>
        <td class="type-cell">${r.componentTypes.join(', ')}<br><span class="badge creativity">创意度 ${r.creativity}</span></td>
        <td class="size-cell">${sizeDisplay}</td>
        <td class="diff-image" data-img-type="original" data-uuid="${r.uuid}" data-file-path="${r.originalPath}" title="点击打开文件位置">
          <div class="img-placeholder">加载中...</div>
        </td>
        <td class="diff-image" data-img-type="generated" data-uuid="${r.uuid}" data-file-path="${r.generatedPath}" title="点击打开文件位置">
          <div class="img-placeholder">加载中...</div>
        </td>
        <td class="action-cell">${actionCell}</td>
      </tr>
    `;
  }).join('');

  return `
    <style>
      .diff-panel { display:flex;flex-direction:column;height:100%;overflow:hidden;font-family:system-ui,sans-serif; }
      .diff-toolbar { display:flex;align-items:center;gap:12px;padding:12px 16px;background:var(--bg-elevated);border-bottom:1px solid var(--border); }
      .diff-toolbar .toolbar-left { display:flex;gap:8px;align-items:center; }
      .diff-toolbar .toolbar-right { margin-left:auto;display:flex;gap:8px;align-items:center; }
      .diff-toolbar button { padding:6px 14px;border:1px solid var(--border);border-radius:4px;background:var(--bg);cursor:pointer;font-size:13px;color:var(--text); }
      .diff-toolbar button:hover { background:var(--bg-hover); }
      .diff-toolbar .style-info { font-size:12px;color:var(--text-dim);font-family:monospace; }
      .diff-toolbar .count-info { font-size:13px;color:var(--text); }
      .diff-toolbar .count-info .highlight { color:#28a745;font-weight:600; }
      .diff-status-bar { padding:10px 16px;border-radius:4px;margin:8px 16px;font-size:13px;display:none; }
      .diff-status-bar.visible { display:block; }
      .diff-status-bar.success { background:#d4edda;color:#155724; }
      .diff-status-bar.error { background:#f8d7da;color:#721c24; }
      .diff-table-wrap { flex:1;overflow-y:auto;padding:0 16px; }
      .diff-table-wrap table { width:100%;border-collapse:collapse;background:var(--bg-elevated); }
      .diff-table-wrap th { background:var(--bg);color:var(--text);padding:10px;text-align:left;font-weight:600;font-size:13px;border-bottom:2px solid var(--border);position:sticky;top:0;z-index:10; }
      .diff-table-wrap td { padding:10px;border-bottom:1px solid var(--border);vertical-align:top; }
      .diff-table-wrap tr:hover { background:var(--bg-hover); }
      .diff-table-wrap tr.formalized { background:rgba(40,167,69,0.08); }
      .diff-table-wrap tr.mismatch { background:rgba(255,193,7,0.08); }
      .diff-table-wrap .checkbox-cell { width:32px;text-align:center;padding:10px 4px; }
      .diff-table-wrap .checkbox-cell input { width:18px;height:18px;cursor:pointer; }
      .diff-table-wrap .checkbox-cell input:disabled { cursor:not-allowed;opacity:0.5; }
      .diff-table-wrap .info-cell { min-width:280px; }
      .diff-table-wrap .file-name { font-weight:600;font-size:14px;color:var(--text);margin-bottom:2px; }
      .diff-table-wrap .file-path { font-size:12px;color:var(--text-dim);margin-bottom:4px;word-break:break-all; }
      .diff-table-wrap .badges-row { margin-bottom:4px; }
      .diff-table-wrap .prompt-text { font-size:11px;color:var(--text-dim);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:400px; }
      .diff-table-wrap .type-cell { font-size:13px; }
      .diff-table-wrap .size-cell { font-size:13px;font-family:monospace; }
      .diff-table-wrap .diff-image { width:120px;text-align:center;cursor:pointer;position:relative; }
      .diff-table-wrap .diff-image img { max-width:100px;max-height:100px;border:1px solid var(--border);border-radius:4px; }
      .diff-table-wrap .diff-image .img-placeholder { width:100px;height:70px;display:flex;align-items:center;justify-content:center;border:2px dashed var(--border);border-radius:4px;color:var(--text-dim);font-size:11px; }
      .diff-table-wrap .diff-image:hover img { box-shadow:0 0 0 2px #1976d2; }
      .diff-table-wrap .diff-image:hover .img-placeholder { border-color:#1976d2;background:#f0f7ff; }
      .diff-table-wrap .action-cell { width:80px;text-align:center; }
      .badge { display:inline-block;padding:2px 6px;border-radius:4px;font-size:11px;margin-right:4px;font-weight:600; }
      .badge.node-name { background:var(--bg);color:var(--text-dim);border:1px solid var(--border); }
      .badge.sliced { background:#fff3cd;color:#856404; }
      .badge.hidden { background:#d1ecf1;color:#0c5460; }
      .badge.cached { background:#d4edda;color:#155724; }
      .badge.formalized { background:#d4edda;color:#155724; }
      .badge.local-formalized { background:#e3f2fd;color:#1565c0; }
      .badge.mismatch { background:#fff3cd;color:#856404; }
      .badge.failed { background:#f8d7da;color:#721c24; }
      .badge.creativity { background:#e3f2fd;color:#1565c0; }
      .btn-row-apply { padding:4px 10px;border:1px solid #28a745;background:#fff;color:#28a745;border-radius:4px;cursor:pointer;font-size:12px; }
      .btn-row-apply:hover { background:#28a745;color:#fff; }
      .btn-row-apply:disabled { border-color:#ccc;color:#999;cursor:not-allowed;background:#f5f5f5; }
      .apply-panel { background:var(--bg-elevated);padding:16px;border-top:1px solid var(--border);text-align:center; }
      .apply-panel p { margin:0 0 10px;color:var(--text-dim);font-size:13px; }
      .apply-panel .btn-apply { padding:10px 24px;margin:0 6px;font-size:14px;border:none;border-radius:6px;cursor:pointer;background:#28a745;color:#fff; }
      .apply-panel .btn-apply:hover { background:#218838; }
      .apply-panel .btn-apply:disabled { background:#6c757d;cursor:not-allowed; }
      .apply-panel .btn-apply-all { background:#1976d2; }
      .apply-panel .btn-apply-all:hover { background:#1565c0; }
    </style>
    <div class="diff-panel">
      <div class="diff-toolbar">
        <div class="toolbar-left">
          <button onclick="diffSelectAll(true)">☑️ 全选</button>
          <button onclick="diffSelectAll(false)">⬜ 取消全选</button>
          <button onclick="diffInvertSelection()">🔄 反选</button>
        </div>
        <div class="toolbar-right">
          <span class="style-info">版本: ${styleId}</span>
          <span class="count-info">已选 <span class="highlight" id="diffSelectedCount">0</span> / ${applyableCount} 个可应用</span>
          <button onclick="exportDiffHtml()" title="导出静态 HTML 报告">📄 导出 HTML</button>
        </div>
      </div>
      <div class="diff-status-bar" id="diffStatusBar"></div>
      <div class="diff-table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:32px;text-align:center;"><input type="checkbox" id="diffHeaderCheckbox" onclick="diffToggleHeader()"></th>
              <th>图片</th>
              <th style="width:90px;">类型</th>
              <th style="width:110px;">尺寸</th>
              <th style="width:120px;">原始</th>
              <th style="width:120px;">生成</th>
              <th style="width:80px;text-align:center;">操作</th>
            </tr>
          </thead>
          <tbody id="diffTableBody">
            ${rowHtml}
          </tbody>
        </table>
      </div>
      <div class="apply-panel">
        <p><span style="color:#28a745;font-weight:600;">${formalizedCount}</span> 个已正式化（自动跳过） | <span style="color:#1976d2;font-weight:600;">${applyableCount}</span> 个可应用${failedCount > 0 ? ` | <span style="color:#dc3545;font-weight:600;">${failedCount}</span> 个失败` : ''}</p>
        <div style="display:flex;gap:12px;justify-content:center;flex-wrap:wrap;">
          <button class="btn-apply btn-apply-all" id="diffBtnApplySelected" onclick="diffApplySelected()" disabled>✅ 应用选中资源到项目</button>
          <button class="btn-apply" onclick="diffApplyAll()">📦 应用全部可应用资源</button>
        </div>
      </div>
    </div>
  `;
}

async function loadDiffImages(rows, taskDir, projectPath) {
  const BATCH_SIZE = 5;

  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    const batch = rows.slice(i, i + BATCH_SIZE);
    await Promise.all(batch.map(async (r) => {
      // Original image
      if (r.originalPath) {
        try {
          const b64 = await invoke('read_image_base64', { path: r.originalPath });
          const cell = document.querySelector(`td.diff-image[data-uuid="${r.uuid}"][data-img-type="original"]`);
          if (cell) cell.innerHTML = `<img src="data:image/png;base64,${b64}" alt="original" />`;
        } catch {
          const cell = document.querySelector(`td.diff-image[data-uuid="${r.uuid}"][data-img-type="original"]`);
          if (cell) cell.innerHTML = '<div class="img-placeholder">未找到</div>';
        }
      }
      // Generated image
      if (r.generatedPath) {
        try {
          const b64 = await invoke('read_image_base64', { path: r.generatedPath });
          const cell = document.querySelector(`td.diff-image[data-uuid="${r.uuid}"][data-img-type="generated"]`);
          if (cell) cell.innerHTML = `<img src="data:image/png;base64,${b64}" alt="generated" />`;
        } catch {
          const cell = document.querySelector(`td.diff-image[data-uuid="${r.uuid}"][data-img-type="generated"]`);
          if (cell) cell.innerHTML = '<div class="img-placeholder">未找到</div>';
        }
      }
    }));
    // Yield to main thread between batches
    await new Promise(r => requestAnimationFrame(r));
  }
}

// Checkbox management
function diffGetCheckboxes() {
  return document.querySelectorAll('#diffTableBody .row-checkbox:not(:disabled)');
}

function diffUpdateSelectedCount() {
  const checked = document.querySelectorAll('#diffTableBody .row-checkbox:checked:not(:disabled)').length;
  const el = document.getElementById('diffSelectedCount');
  if (el) el.textContent = checked;
  const btn = document.getElementById('diffBtnApplySelected');
  if (btn) btn.disabled = checked === 0;

  const all = diffGetCheckboxes();
  const header = document.getElementById('diffHeaderCheckbox');
  if (header) {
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
}

function diffSelectAll(checked) {
  diffGetCheckboxes().forEach(cb => cb.checked = checked);
  diffUpdateSelectedCount();
}

function diffInvertSelection() {
  diffGetCheckboxes().forEach(cb => cb.checked = !cb.checked);
  diffUpdateSelectedCount();
}

function diffToggleHeader() {
  const header = document.getElementById('diffHeaderCheckbox');
  diffSelectAll(header.checked);
}

// Status bar
function diffShowStatus(message, type) {
  const bar = document.getElementById('diffStatusBar');
  if (!bar) return;
  bar.textContent = message;
  bar.className = 'diff-status-bar visible ' + (type || '');
}

function diffHideStatus() {
  const bar = document.getElementById('diffStatusBar');
  if (bar) bar.className = 'diff-status-bar';
}

// Apply actions
function diffGetSelectedUuids() {
  return Array.from(document.querySelectorAll('#diffTableBody .row-checkbox:checked:not(:disabled)')).map(cb => cb.dataset.uuid);
}

function diffApplySelected() {
  const uuids = diffGetSelectedUuids();
  if (uuids.length === 0) {
    diffShowStatus('请至少选择一个资源', 'error');
    return;
  }
  diffDoApply(uuids);
}

function diffApplyAll() {
  const all = diffGetCheckboxes();
  if (all.length === 0) {
    diffShowStatus('没有可应用的资源', 'error');
    return;
  }
  const uuids = Array.from(all).map(cb => cb.dataset.uuid);
  diffDoApply(uuids);
}

function diffApplySingle(uuid) {
  diffDoApply([uuid]);
}

function diffDoApply(uuids) {
  diffShowStatus(`正在应用 ${uuids.length} 个资源到项目...`);
  handleApplyFromDiff({ uuids });
}

// Export static HTML (fallback to existing diff reporter via CLI)
async function exportDiffHtml() {
  if (!currentDiffTaskDir) {
    alert('没有可导出的 Diff 报告');
    return;
  }
  alert('导出功能待实现：将调用 CLI 重新生成静态 HTML 报告');
}

// ── Formalized Assets ──

async function loadFormalized() {
  const grid = document.getElementById('formalizedGrid');
  const tree = document.getElementById('formalizedTree');
  const styleInfo = document.getElementById('formalizedStyleInfo');

  try {
    const projectPath = document.getElementById('projectPath').value.trim();
    if (!projectPath) {
      grid.innerHTML = '<p style="color:var(--text-dim);padding:20px;grid-column:1 / -1;">请先填写项目路径。</p>';
      tree.innerHTML = '';
      styleInfo.textContent = '';
      document.getElementById('formalizedCount').textContent = '';
      return;
    }

    // Read active style
    let activeStyle = null;
    try {
      const styleJson = await invoke('read_file', { path: `${projectPath}/.cocos-ai-skin/active-style.json` });
      activeStyle = JSON.parse(styleJson);
    } catch {
      // no active style
    }

    // Read formalized assets
    let assets = [];
    try {
      const assetsJson = await invoke('read_file', { path: `${projectPath}/.cocos-ai-skin/formalized-assets.json` });
      assets = Object.values(JSON.parse(assetsJson));
    } catch {
      // no formalized assets
    }

    formalizedAssetsCache = assets;

    styleInfo.textContent = activeStyle
      ? `版本: ${activeStyle.versionId} | ${activeStyle.model} | creativity=${activeStyle.creativity}`
      : '';

    renderFormalized();
  } catch (err) {
    document.getElementById('formalizedGrid').innerHTML = `<p style="color:var(--text-dim);padding:20px;grid-column:1 / -1;">加载失败: ${err}</p>`;
  }
}

function getFilteredAssets() {
  const query = formalizedSearchQuery.toLowerCase().trim();
  if (!query) return formalizedAssetsCache;
  return formalizedAssetsCache.filter(a =>
    (a.nodeName && a.nodeName.toLowerCase().includes(query)) ||
    (a.relativePath && a.relativePath.toLowerCase().includes(query)) ||
    (a.uuid && a.uuid.toLowerCase().includes(query))
  );
}

function renderFormalized() {
  const assets = getFilteredAssets();
  const projectPath = document.getElementById('projectPath').value.trim();
  const countEl = document.getElementById('formalizedCount');

  if (assets.length === 0) {
    const emptyMsg = formalizedSearchQuery
      ? `未找到匹配 "${formalizedSearchQuery}" 的资源`
      : '暂无正式化资源，请在 Diff 报告中应用资源。';
    document.getElementById('formalizedGrid').innerHTML = `<p style="color:var(--text-dim);padding:20px;grid-column:1 / -1;">${emptyMsg}</p>`;
    document.getElementById('formalizedTree').innerHTML = `<p style="color:var(--text-dim);padding:20px;">${emptyMsg}</p>`;
    countEl.textContent = formalizedSearchQuery ? '0 / ' + formalizedAssetsCache.length : '';
    return;
  }

  countEl.textContent = formalizedSearchQuery ? `${assets.length} / ${formalizedAssetsCache.length}` : `${assets.length} 个资源`;

  if (formalizedViewMode === 'grid') {
    renderGridView(assets, projectPath);
  } else {
    renderTreeView(assets, projectPath);
  }
}

// ── Grid View (with virtual scroll) ──
let gridVirtualState = { scrollHandler: null, resizeHandler: null };

function renderGridView(assets, projectPath) {
  const grid = document.getElementById('formalizedGrid');
  const tree = document.getElementById('formalizedTree');
  grid.style.display = 'grid';
  tree.style.display = 'none';

  // Clean up previous virtual scroll handlers
  if (gridVirtualState.scrollHandler) {
    grid.removeEventListener('scroll', gridVirtualState.scrollHandler);
    gridVirtualState.scrollHandler = null;
  }
  if (gridVirtualState.resizeHandler) {
    window.removeEventListener('resize', gridVirtualState.resizeHandler);
    gridVirtualState.resizeHandler = null;
  }

  const VIRTUAL_THRESHOLD = 50;

  if (assets.length <= VIRTUAL_THRESHOLD) {
    // Small list: render all at once
    renderGridItems(grid, assets, projectPath, 0, assets.length);
    return;
  }

  // Virtual list for large datasets
  const ITEM_HEIGHT = 176; // card height + gap
  const COLS = getGridColumnCount(grid);
  const ROW_HEIGHT = ITEM_HEIGHT;
  const BUFFER_ROWS = 3;

  function getGridColumnCount(container) {
    const style = window.getComputedStyle(container);
    return style.gridTemplateColumns.split(' ').length;
  }

  function renderVisible() {
    const cols = getGridColumnCount(grid);
    const scrollTop = grid.scrollTop;
    const clientHeight = grid.clientHeight;
    const totalRows = Math.ceil(assets.length / cols);
    const startRow = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - BUFFER_ROWS);
    const endRow = Math.min(totalRows, Math.ceil((scrollTop + clientHeight) / ROW_HEIGHT) + BUFFER_ROWS);
    const startIndex = startRow * cols;
    const endIndex = Math.min(assets.length, endRow * cols);

    const totalHeight = totalRows * ROW_HEIGHT;
    grid.style.gridTemplateRows = `repeat(${totalRows}, minmax(0, 1fr))`;

    renderGridItems(grid, assets, projectPath, startIndex, endIndex);

    // Adjust padding to simulate full height
    const topPadding = startRow * ROW_HEIGHT;
    const bottomPadding = (totalRows - endRow) * ROW_HEIGHT;
    grid.style.paddingTop = `${topPadding}px`;
    grid.style.paddingBottom = `${bottomPadding}px`;
  }

  gridVirtualState.scrollHandler = () => requestAnimationFrame(renderVisible);
  gridVirtualState.resizeHandler = () => requestAnimationFrame(renderVisible);
  grid.addEventListener('scroll', gridVirtualState.scrollHandler);
  window.addEventListener('resize', gridVirtualState.resizeHandler);

  renderVisible();
}

function renderGridItems(container, assets, projectPath, start, end) {
  // Rebuild only if the range changed significantly, otherwise just update
  // For simplicity, rebuild DOM each scroll (acceptable for desktop apps)
  container.innerHTML = '';
  for (let i = start; i < end; i++) {
    const asset = assets[i];
    const imagePath = `${projectPath}/${asset.relativePath}`;
    const card = document.createElement('div');
    card.style.cssText = 'background:var(--bg-panel);border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:6px;height:160px;box-sizing:border-box;cursor:pointer;';
    card.title = asset.relativePath;
    card.onclick = () => openFormalizedAsset(imagePath);
    card.innerHTML = `
      <div class="formalized-thumb" data-path="${imagePath.replace(/"/g, '&quot;')}" style="width:100%;height:100px;display:flex;align-items:center;justify-content:center;background:var(--bg);border-radius:4px;overflow:hidden;">
        <span style="color:var(--text-dim);font-size:12px;">加载中...</span>
      </div>
      <div style="font-size:12px;font-weight:600;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(asset.nodeName)}</div>
      <div style="font-size:11px;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(asset.relativePath.split('/').pop())}</div>
      <div style="font-size:10px;color:var(--text-dim);font-family:monospace;">${asset.uuid.slice(0, 8)}...</div>
    `;
    container.appendChild(card);
    // Lazy load image
    loadThumbAsync(card.querySelector('.formalized-thumb'), imagePath);
  }
}

async function loadThumbAsync(el, imagePath) {
  try {
    const imgData = await invoke('read_image_base64', { path: imagePath });
    el.innerHTML = `<img src="data:image/png;base64,${imgData}" style="width:100%;height:100%;object-fit:contain;" />`;
  } catch {
    el.innerHTML = '<span style="color:var(--text-dim);font-size:12px;">无图片</span>';
  }
}

function openFormalizedAsset(imagePath) {
  if (!imagePath) return;
  invoke('open_directory', { path: imagePath.replace(/\\/g, '/') }).catch(err => {
    appendTerminal(`打开文件位置失败: ${err}`, 'error');
  });
}

// ── Tree View (Finder-like) ──
function renderTreeView(assets, projectPath) {
  const grid = document.getElementById('formalizedGrid');
  const tree = document.getElementById('formalizedTree');
  grid.style.display = 'none';
  tree.style.display = 'block';

  const treeData = buildTree(assets);
  tree.innerHTML = renderTreeNode(treeData, projectPath, '', 0);

  // Load thumbnails for tree view files
  tree.querySelectorAll('.formalized-thumb-small').forEach(el => {
    const path = el.dataset.path;
    if (path) loadThumbAsync(el, path);
  });
}

function buildTree(assets) {
  const root = {};
  for (const asset of assets) {
    const parts = asset.relativePath.split('/');
    let current = root;
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (i === parts.length - 1) {
        // File
        if (!current.__files) current.__files = [];
        current.__files.push(asset);
      } else {
        // Directory
        if (!current[part]) current[part] = {};
        current = current[part];
      }
    }
  }
  return root;
}

function renderTreeNode(node, projectPath, pathPrefix, depth) {
  const dirs = Object.keys(node).filter(k => k !== '__files');
  const files = node.__files || [];
  dirs.sort();

  let html = '';

  for (const dir of dirs) {
    const fullPath = pathPrefix ? `${pathPrefix}/${dir}` : dir;
    const isExpanded = formalizedExpandedFolders.has(fullPath);
    const childCount = countTreeItems(node[dir]);

    html += `
      <div class="tree-folder">
        <div class="tree-folder-header" onclick="toggleTreeFolder('${fullPath.replace(/'/g, "\\'")}')" style="display:flex;align-items:center;gap:6px;padding:4px 8px;cursor:pointer;border-radius:4px;user-select:none;">
          <span class="tree-toggle" style="font-size:11px;width:14px;text-align:center;color:var(--text-dim);display:inline-block;">${isExpanded ? '▼' : '▶'}</span>
          <span style="font-size:13px;">📁</span>
          <span style="font-size:13px;font-weight:500;color:var(--text);">${escapeHtml(dir)}</span>
          <span style="font-size:11px;color:var(--text-dim);">(${childCount})</span>
        </div>
        <div class="tree-folder-children" style="display:${isExpanded ? 'block' : 'none'};">
          ${renderTreeNode(node[dir], projectPath, fullPath, depth + 1)}
        </div>
      </div>
    `;
  }

  for (const file of files) {
    const imagePath = `${projectPath}/${file.relativePath}`;
    html += `
      <div class="tree-file" onclick="openFormalizedAsset('${imagePath.replace(/'/g, "\\'")}')" style="display:flex;align-items:center;gap:8px;padding:4px 8px;cursor:pointer;border-radius:4px;" title="${escapeHtml(file.relativePath)}">
        <div class="formalized-thumb-small" data-path="${imagePath.replace(/"/g, '&quot;')}" style="width:32px;height:32px;display:flex;align-items:center;justify-content:center;background:var(--bg);border-radius:4px;overflow:hidden;flex-shrink:0;">
          <span style="font-size:10px;color:var(--text-dim);">🖼</span>
        </div>
        <div style="flex:1;min-width:0;">
          <div style="font-size:13px;color:var(--text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(file.nodeName)}</div>
          <div style="font-size:11px;color:var(--text-dim);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(file.relativePath)}</div>
        </div>
        <div style="font-size:10px;color:var(--text-dim);font-family:monospace;flex-shrink:0;">${file.uuid.slice(0, 8)}</div>
      </div>
    `;
  }

  return html;
}

function countTreeItems(node) {
  let count = 0;
  if (node.__files) count += node.__files.length;
  for (const key of Object.keys(node)) {
    if (key !== '__files') count += countTreeItems(node[key]);
  }
  return count;
}

function toggleTreeFolder(folderPath) {
  if (formalizedExpandedFolders.has(folderPath)) {
    formalizedExpandedFolders.delete(folderPath);
  } else {
    formalizedExpandedFolders.add(folderPath);
  }
  renderFormalized();
}

// ── Search & View Switch ──
function filterFormalized() {
  formalizedSearchQuery = document.getElementById('formalizedSearch').value;
  renderFormalized();
}

function clearFormalizedSearch() {
  document.getElementById('formalizedSearch').value = '';
  formalizedSearchQuery = '';
  renderFormalized();
}

function switchFormalizedView(mode) {
  formalizedViewMode = mode;
  document.getElementById('btn-view-grid').classList.toggle('active', mode === 'grid');
  document.getElementById('btn-view-tree').classList.toggle('active', mode === 'tree');
  renderFormalized();
}
