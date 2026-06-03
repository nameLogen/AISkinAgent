// Tauri 2 frontend
let invoke;
let listen;

let isRunning = false;
let outputBuffer = [];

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

  // Listen for messages from diff-report iframe (open directory / apply)
  window.addEventListener('message', async (e) => {
    if (e.data?.type === 'open-directory' && e.data?.path) {
      try {
        await invoke('open_directory', { path: e.data.path });
      } catch (err) {
        appendTerminal(`打开目录失败: ${err}`, 'error');
      }
    }
    if (e.data?.type === 'apply-formalized' && e.data?.uuids) {
      await handleApplyFromDiff(e.data);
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
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:var(--text-dim);padding:20px;">未找到图片资源</td></tr>';
    return;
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

    html += `
      <tr data-uuid="${ref.uuid}" data-index="${i}">
        <td class="col-path">
          <div style="font-weight:600;font-size:12px;">${escapeHtml(ref.nodeName)}</div>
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
  const html = buildLayoutEditorHtml(data.layouts.nodes, nodeImages);
  const wrapper = document.createElement('div');
  wrapper.innerHTML = html;

  // Re-create script elements to trigger execution (innerHTML scripts don't run)
  wrapper.querySelectorAll('script').forEach(oldScript => {
    const newScript = document.createElement('script');
    if (oldScript.src) newScript.src = oldScript.src;
    else newScript.textContent = oldScript.textContent;
    oldScript.replaceWith(newScript);
  });

  container.innerHTML = '';
  container.appendChild(wrapper);
}

// ── Task Config Save / Restore ──

function collectPreviewConfig() {
  const configs = [];
  document.querySelectorAll('#previewTableBody tr[data-uuid]').forEach(row => {
    const uuid = row.dataset.uuid;
    const promptInput = row.querySelector('.prompt-input');
    const creativitySlider = row.querySelector('.creativity-slider');
    const newSize = row.querySelector('.new-size');
    configs.push({
      uuid,
      prompt: promptInput?.value ?? '',
      // override removed — prompt text is used directly
      creativity: creativitySlider?.value ?? '1',
      newSize: newSize?.value ?? '',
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
    if (promptInput) promptInput.value = cfg.prompt ?? '';
    if (creativitySlider) {
      creativitySlider.value = cfg.creativity ?? '1';
      if (creativityValue) creativityValue.textContent = cfg.creativity ?? '1';
    }
    if (newSize) newSize.value = cfg.newSize ?? '';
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
  // TODO: implement single resource regeneration
  alert('单资源重新生成功能即将实现');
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
      if (last.diffReportPath) {
        // Load diff report into iframe
        const diffPath = last.diffReportPath.replace(/\\/g, '/');
        document.getElementById('diffFrame').src = diffPath;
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
    const path = `workspace/${taskName}/diff-report.html`;
    const html = await invoke('read_file', { path });
    const frame = document.getElementById('diffFrame');
    frame.srcdoc = html;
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

    const frame = document.getElementById('diffFrame');
    frame.srcdoc = `<!DOCTYPE html><html><head><style>body{font-family:system-ui,sans-serif;padding:20px;max-width:900px;margin:0 auto;color:#333;}h3{margin-top:24px;border-bottom:2px solid #e0e0e0;padding-bottom:8px;}pre{white-space:pre-wrap;word-break:break-all;}</style></head><body>${content}</body></html>`;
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

// ── Apply from Diff Report ──
async function handleApplyFromDiff(data) {
  const projectPath = document.getElementById('projectPath').value.trim();
  const prefabPath = document.getElementById('prefabPath').value.trim();

  if (!projectPath || !prefabPath) {
    alert('请先填写项目路径和 Prefab 路径');
    return;
  }

  // Find the latest task from last-result.json
  let taskId = null;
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
    } else {
      appendTerminal(`❌ 应用失败: ${result.stderr || '未知错误'}`, 'error');
    }
  } catch (err) {
    appendTerminal(`❌ 应用失败: ${err}`, 'error');
  }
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
  const indent = depth * 20;

  for (const dir of dirs) {
    const fullPath = pathPrefix ? `${pathPrefix}/${dir}` : dir;
    const isExpanded = formalizedExpandedFolders.has(fullPath);
    const childCount = countTreeItems(node[dir]);

    html += `
      <div class="tree-folder" style="margin-left:${indent}px;">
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
      <div class="tree-file" onclick="openFormalizedAsset('${imagePath.replace(/'/g, "\\'")}')" style="display:flex;align-items:center;gap:8px;padding:4px 8px;margin-left:${indent + 20}px;cursor:pointer;border-radius:4px;" title="${escapeHtml(file.relativePath)}">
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
