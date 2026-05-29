// Tauri 2 frontend
let invoke;
let listen;

let isRunning = false;
let outputBuffer = [];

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
  const mock = document.getElementById('mock').checked;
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

  // Validation
  if (!projectPath) { alert('请填写项目路径'); return; }
  if (!prefabPath) { alert('请选择 Prefab'); return; }
  if (!prompt) { alert('请填写风格描述'); return; }
  if (!mock && !apiKey) { alert('请填写 API Key，或启用 Mock 模式'); return; }

  // Build args
  const args = [];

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

  if (apiKey) args.push('--api-key', apiKey);
  if (apiUrl) args.push('--api-url', apiUrl);
  if (mock) args.push('--mock');
  if (dryRun) args.push('--dry-run');
  if (skipColors) args.push('--skip-colors');
  if (force) args.push('--force');
  if (autoSelect) {
    args.push('--auto-select', '0');
  } else {
    // GUI 环境不支持交互式 stdin 输入，默认自动选择第一个预览
    appendTerminal('⚠️ GUI 不支持交互式预览选择，默认使用第 1 个预览', 'warning');
    args.push('--auto-select', '0');
  }
  if (refreshCache) args.push('--refresh-cache');
  if (useTargetColor) args.push('--target-color', targetColor);
  if (concurrency) args.push('--concurrency', concurrency);
  if (retries !== '' && retries !== undefined) args.push('--retries', retries);
  if (enableLayoutAdvisor) args.push('--enable-layout-advisor');

  // Output JSON for parsing results
  args.push('--output-json', 'workspace/last-result.json');

  // Clear terminal
  clearTerminal();
  appendTerminal(`▶ npx tsx src/cli/index.ts ${args.map(a => a.includes(' ') ? `"${a}"` : a).join(' ')}`, 'success');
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

// ── Results / Diff ──
async function loadLastResult() {
  try {
    const jsonStr = await invoke('read_file', { path: 'workspace/last-result.json' });
    const result = JSON.parse(jsonStr);

    if (result.results && result.results.length > 0) {
      const last = result.results[result.results.length - 1];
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

// ── Version Management ──
async function loadVersions() {
  const container = document.getElementById('versionsList');
  try {
    const jsonStr = await invoke('read_file', { path: 'workspace/versions.json' });
    const data = JSON.parse(jsonStr);
    const entries = Object.entries(data);

    if (entries.length === 0) {
      container.innerHTML = '<p style="color:var(--text-dim);padding:20px;">暂无版本记录，请先运行换皮流程。</p>';
      return;
    }

    container.innerHTML = '';
    for (const [uuid, record] of entries) {
      const card = document.createElement('div');
      card.className = 'result-card';
      card.style.marginBottom = '12px';

      const isActive = record.activeVersionId !== null;
      const activeBadge = isActive
        ? `<span style="background:#d4edda;color:#155724;padding:2px 8px;border-radius:4px;font-size:12px;margin-left:8px;">ACTIVE v${record.activeVersionId}</span>`
        : `<span style="background:#fff3cd;color:#856404;padding:2px 8px;border-radius:4px;font-size:12px;margin-left:8px;">未标记</span>`;

      let versionOptions = '';
      for (const v of record.versions) {
        const selected = v.id === record.activeVersionId ? 'selected' : '';
        versionOptions += `<option value="${v.id}" ${selected}>v${v.id} — ${v.prompt.slice(0, 20)} (${new Date(v.createdAt).toLocaleDateString()})</option>`;
      }

      card.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;">
          <h4 style="margin:0;font-size:14px;">
            📦 ${record.sourcePath.split('/').pop()}
            <span style="color:var(--text-dim);font-size:12px;font-weight:400;">(${uuid.slice(0, 8)}...)</span>
            ${activeBadge}
          </h4>
        </div>
        <p style="margin:4px 0 8px;color:var(--text-dim);font-size:12px;">${record.sourcePath}</p>
        <div style="display:flex;gap:8px;align-items:center;">
          <select id="sel-${uuid}" style="flex:1;padding:6px 8px;border:1px solid var(--border);border-radius:4px;background:var(--bg);color:var(--text);">
            ${versionOptions}
          </select>
          <button class="btn btn-primary" onclick="markActiveVersion('${uuid}')">设为正式</button>
        </div>
      `;
      container.appendChild(card);
    }
  } catch (err) {
    container.innerHTML = `<p style="color:var(--text-dim);padding:20px;">加载版本失败: ${err}</p>`;
  }
}

async function markActiveVersion(uuid) {
  const select = document.getElementById(`sel-${uuid}`);
  const versionId = parseInt(select.value, 10);
  try {
    const jsonStr = await invoke('read_file', { path: 'workspace/versions.json' });
    const data = JSON.parse(jsonStr);
    if (!data[uuid]) {
      alert('UUID 不存在');
      return;
    }
    const exists = data[uuid].versions.some((v) => v.id === versionId);
    if (!exists) {
      alert('版本不存在');
      return;
    }
    data[uuid].activeVersionId = versionId;
    await invoke('write_file', { path: 'workspace/versions.json', content: JSON.stringify(data, null, 2) });
    await loadVersions();
    appendTerminal(`✅ 已标记 ${uuid.slice(0, 8)}... 版本 ${versionId} 为正式`, 'success');
  } catch (err) {
    alert(`标记失败: ${err}`);
  }
}
