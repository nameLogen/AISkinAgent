# Cocos AI Skin — Cocos Creator 2.x AI UI Skin Generator

基于 AI 图像生成技术，为 Cocos Creator 2.x 项目自动替换 UI 素材风格的命令行工具与桌面端应用。

---

## 项目介绍

Cocos AI Skin 是一款面向 Cocos Creator 2.x 游戏项目的 AI 驱动的 UI 换皮工具。它能够自动解析 Prefab 中的 UI 组件、提取精灵帧引用、生成组件参考图，并调用 AI 图像生成接口（如 OpenAI GPT Image-2 / Seedance 等）批量生成风格一致的新素材。工具支持自动替换 prefab 中的 UUID 引用、保留 9-slice 边框信息、调整节点颜色，并生成 HTML Diff 报告供美术与策划确认。

项目包含两部分：
- **CLI 工具**：基于 Node.js + TypeScript 的命令行换皮引擎
- **GUI 客户端**：基于 Tauri 2.x + 原生 Web 前端的桌面端应用（提供可视化操作界面）

---

## 功能特性

- **Prefab 解析**：遍历 Cocos Creator 2.x prefab，提取 `cc.Sprite`、`cc.Button` 等组件的 spriteFrame 引用
- **资源解析**：通过 `library/uuid-to-mtime.json` 和 `.meta` 文件将 UUID 映射为实际图片路径
- **组件地图**：将所有 UI 组件拼接为一张参考图，用于 AI 风格预览
- **AI 生成**：支持 Image2 / Seedance 等 API，生成风格一致的 UI 素材
- **自动替换**：生成新的 `.png` + `.meta`，并自动修改 prefab 中的 UUID 引用
- **Diff 报告**：生成 HTML 对比报告，供美术确认
- **工作区隔离**：每个任务独立目录，自动备份和清理
- **颜色自适应**：根据 prompt 推断目标色调，自动调整节点与 Button 颜色

---

## 构建环境

### 环境要求

| 依赖 | 版本要求 | 说明 |
|------|---------|------|
| Node.js | >= 18.x | 运行时与构建环境 |
| npm | >= 9.x | 包管理器 |
| Rust | >= 1.70 | Tauri GUI 编译（可选，仅桌面端需要） |
| OS | Windows / macOS / Linux | CLI 全平台支持；GUI 需对应平台编译 |

> **注意**：`sharp` 图像处理库依赖原生二进制，首次 `npm install` 时会自动下载对应平台预编译包。如遇到安装失败，请确保网络可访问 GitHub / npm registry。

### 技术栈

- **CLI 引擎**：TypeScript 5.x + Node.js 18+ + ES Modules
- **测试框架**：Vitest
- **GUI 框架**：Tauri 2.x (Rust + WebView)
- **图像处理**：sharp
- **AI 接口**：OpenAI 兼容 API（GPT Image-2 / 第三方代理）

---

## 安装与启动

### 1. 克隆仓库

```bash
git clone https://github.com/nameLogen/AISkinAgent.git
cd AISkinAgent
```

### 2. 安装依赖

```bash
npm install
```

### 3. CLI 模式使用

#### Mock 模式测试（不调用 AI API）

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "奇幻风格，暗金色调，水晶质感" \
  --mock
```

#### 真实 AI 模式（OpenAI GPT Image-2）

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "赛博朋克风格，霓虹蓝紫色调" \
  --api-key YOUR_OPENAI_API_KEY
```

如需使用第三方兼容端点，可指定 `--api-url`：

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "古风仙侠，水墨风格" \
  --api-key YOUR_API_KEY \
  --api-url https://api.example.com/v1
```

#### 非交互式模式（CI/CD）

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "古风仙侠，水墨风格" \
  --api-key YOUR_API_KEY \
  --api-url https://api.image2.com/v1 \
  --auto-select 0
```

#### Dry Run（预览不改文件）

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "科幻风格，冷色调" \
  --api-key YOUR_API_KEY \
  --api-url https://api.image2.com/v1 \
  --auto-select 0 \
  --dry-run
```

#### 批量处理目录

```bash
npx tsx src/cli/index.ts \
  --prefab-dir assets/resources/Prefab/ActivityPanel \
  --project /path/to/GameWord \
  --prompt "统一风格，暗金色调" \
  --api-key YOUR_API_KEY \
  --api-url https://api.image2.com/v1 \
  --auto-select 0
```

### 4. GUI 桌面端启动（开发模式）

> 需要先安装 Rust 工具链，参见 [Tauri 官方文档](https://tauri.app/start/prerequisites/)

```bash
# 安装 Tauri CLI（如尚未安装）
npm install -g @tauri-apps/cli

# 启动开发服务器与桌面窗口
npm run tauri:dev
```

### 5. 构建生产版本

#### CLI 编译

```bash
npm run build
```

编译后的文件输出到 `dist/` 目录。

#### GUI 打包

```bash
npm run tauri:build
```

打包后的安装包位于 `src-tauri/target/release/bundle/`。

---

## CLI 参数说明

| 参数 | 说明 | 必填 |
|------|------|------|
| `--prefab <path>` | Prefab 文件路径（相对项目路径） | ✓ |
| `--project <path>` | Cocos Creator 项目根目录 | |
| `--prompt <text>` | 风格描述 prompt | ✓ |
| `--workspace <path>` | 工作区根目录（默认 `./workspace`） | |
| `--api-key <key>` | AI API Key | |
| `--api-url <url>` | AI API 基础 URL | |
| `--mock` | Mock 模式（不调用真实 AI） | |
| `--auto-select <n>` | 自动选择第 n 个预览（0-based） | |
| `--refresh-cache` | 强制刷新资源缓存 | |
| `--dry-run` | 只生成预览和报告，不写回 prefab | |
| `--output-json <path>` | 输出结构化结果到 JSON 文件 | |
| `--target-color <hex>` | 手动指定目标颜色（如 `#FFD700`），覆盖 prompt 推断 | |
| `--skip-colors` | 跳过颜色自动调整 | |
| `--concurrency <n>` | 并发生成数量（默认: 4） | |
| `--help` | 显示帮助 | |

---

## 项目结构

```
AISkinAgent/
├── src/                    # TypeScript 源码（CLI 核心）
│   ├── cli/               # 命令行入口
│   ├── parser/            # Prefab 解析器
│   ├── resolver/          # UUID → 图片路径解析
│   ├── renderer/          # 组件地图渲染
│   ├── generator/         # AI 生成器接口和适配器
│   ├── meta/              # .meta 文件生成器
│   ├── writer/            # Prefab 写回器
│   ├── workspace/         # 工作区管理
│   ├── report/            # Diff 报告生成
│   ├── errors/            # 错误处理和分类
│   └── advisor/           # 颜色/风格建议器
├── src-tauri/             # Tauri 桌面端（Rust + WebView）
│   ├── src/               # Rust 源码
│   ├── capabilities/      # Tauri 权限配置
│   ├── icons/             # 应用图标
│   └── Cargo.toml         # Rust 依赖
├── ui/                    # GUI 前端页面（原生 HTML/JS/CSS）
├── tests/                 # 单元测试与集成测试
├── scripts/               # 开发辅助脚本
├── templates/             # 模板文件
├── workspace/             # 运行时工作区（.gitignore）
├── package.json           # Node.js 项目配置
├── tsconfig.json          # TypeScript 配置
└── README.md              # 本文件
```

---

## 运行测试

```bash
# 运行所有测试
npm run test:run

# 开发模式持续监听
npm run test

# 类型检查
npm run typecheck
```

---

## 已知限制

1. **坐标渲染**：组件地图使用简化水平布局，未实现 Cocos 完整坐标系
2. **颜色推断**：颜色替换基于 prompt 关键词推断目标色调，精确度有限
3. **视频生成不支持**：Seedance 等视频生成 API 不适用于静态 UI 图片换皮场景

---

## License

MIT
