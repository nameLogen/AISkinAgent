# ComfyUI 接入与使用指南

本文档说明如何将 **Cocos AI Skin** 的 AI 后端从 OpenAI Image-2 / Seedance 切换为 **ComfyUI**，并介绍 ComfyUI 工作流的设计方法。

---

## 目录

1. [ComfyUI 是什么](#1-comfyui-是什么)
2. [部署 ComfyUI](#2-部署-comfyui)
3. [代码接入（已完成）](#3-代码接入已完成)
4. [工作流设计：核心思路](#4-工作流设计核心思路)
5. [Preview 工作流（风格预览）](#5-preview-工作流风格预览)
6. [Component 工作流（组件换皮）](#6-component-工作流组件换皮)
7. [高级：IP-Adapter 风格锁定](#7-高级ip-adapter-风格锁定)
8. [CLI 使用示例](#8-cli-使用示例)
9. [节点映射与自动探测](#9-节点映射与自动探测)
10. [常见问题](#10-常见问题)

---

## 1. ComfyUI 是什么

ComfyUI 是一个基于**节点式工作流**的 Stable Diffusion 图形界面。与调用封闭 API（如 OpenAI Image-2）不同，ComfyUI 让你用积木一样的节点自由组合：

- 加载什么模型（Checkpoint）
- 用什么采样器（KSampler）
- 是否加入 ControlNet 保持形状
- 是否加入 IP-Adapter 锁定风格
- 是否图生图（img2img）、高清修复、局部重绘 …

**对本项目的价值**：

| 场景 | 封闭 API | ComfyUI |
|------|---------|---------|
| 生成成本 | 按张计费 | 本地 GPU 免费 / 云端按小时 |
| 风格一致性 | 仅靠 prompt | IP-Adapter + Reference 精准锁风格 |
| 形状保持 | 不可控 | ControlNet Canny/Depth 精确保持边缘 |
| 批量自动化 | 轮询 HTTP | 直接驱动工作流，批量排队 |

---

## 2. 部署 ComfyUI

### 2.1 本地部署（推荐有 8G+ 显存）

```bash
# 克隆
https://github.com/comfyanonymous/ComfyUI.git
cd ComfyUI

# 安装依赖
pip install -r requirements.txt

# 放置模型到对应目录
# checkpoints/    → 大模型（.safetensors / .ckpt）
# controlnet/     → ControlNet 模型
# vae/            → VAE 模型（可选）
# clip_vision/    → CLIP Vision 模型（IP-Adapter 用）
# ipadapter/      → IP-Adapter 模型

# 启动
python main.py --listen 0.0.0.0 --port 8188
```

访问 `http://127.0.0.1:8188` 打开图形界面。

### 2.2 云端部署（无本地 GPU）

- **RunPod / Vast.ai**：租一张 3090/4090，按小时计费（约 $0.2-0.6/小时）
- **阿里云 / 腾讯云**：部署 GPU 实例，内网 IP + 安全组放行 8188
- **Google Colab**：免费 T4，适合测试（需保持浏览器连接）

### 2.3 必须安装的插件

本项目 Component 工作流用到了 Canny 预处理器，需要安装：

```bash
cd ComfyUI/custom_nodes
git clone https://github.com/Fannovel16/comfyui_controlnet_aux.git
```

如需 IP-Adapter 风格锁定：

```bash
git clone https://github.com/cubiq/ComfyUI_IPAdapter_plus.git
```

安装后重启 ComfyUI。

---

## 3. 代码接入（已完成）

项目已内置 `ComfyUIAdapter`：

- 文件：`src/generator/adapters/comfyui.ts`
- 工厂：`src/generator/factory.ts` 已注册 `comfyui` / `comfy` 类型
- CLI：`src/cli/index.ts` 已支持 `--comfyui` 参数

接入流程：

1. 在 ComfyUI 图形界面搭建工作流
2. 点击 **Save (API Format)** 导出 JSON（不是普通的 Save，要导出 API 格式）
3. CLI 运行时指定 `--comfyui --comfyui-workflow /path/to/workflow.json`
4. 适配器自动上传图片 → 替换 prompt/seed/尺寸 → 提交工作流 → 轮询 → 下载结果

---

## 4. 工作流设计：核心思路

本项目需要两种工作流：

| 阶段 | 调用方法 | 输入 | 输出 | 工作流类型 |
|------|---------|------|------|-----------|
| 风格预览 | `generatePreview` | 无（或组件地图） | 4 张风格预览 | **文生图 (txt2img)** |
| 组件换皮 | `generateComponent` | 原组件图 + 选中预览图 | 1 张新风格组件 | **图生图 + ControlNet (img2img)** |

### 设计原则

1. **形状不变**：UI 组件（按钮、面板）的轮廓不能变，否则拼回 prefab 会错位 → 用 **ControlNet Canny**
2. **风格统一**：所有组件必须像出自同一张皮肤 → 用 **IP-Adapter** 把预览图作为风格参考
3. **文字不乱**：UI 图片经常出现乱码文字 → 负面 prompt 加 `text, watermark, letters, typography`
4. **9-slice 安全**：如果组件用了九宫格，边缘不能被拉伸破坏 → ControlNet strength 不宜过低（0.8+）

---

## 5. Preview 工作流（风格预览）

目标：根据 prompt 生成几张整体风格预览图，供美术挑选。

### 推荐节点组合

```
CheckpointLoaderSimple  →  加载大模型（如 SDXL / 游戏 UI 专用模型）
        ↓
CLIPTextEncode ×2       →  正面 prompt + 负面 prompt
        ↓
EmptyLatentImage        →  尺寸（适配器会替换 width/height）
        ↓
KSampler                →  采样（适配器会替换 seed）
        ↓
VAEDecode               →  解码
        ↓
SaveImage               →  保存
```

### 参数建议

- **尺寸**：1024×1024（SDXL）或 512×512（SD1.5）
- **步数**：25-30
- **CFG**：7-8
- **采样器**：`dpmpp_2m` + `karras`
- **负面 prompt**：`text, watermark, low quality, blurry, ugly, bad anatomy, letters`

### 示例文件

见 `templates/comfyui-preview-example.json`

> ⚠️ 使用前将 `MODEL_NAME_HERE.safetensors` 替换为你实际拥有的模型文件名。

---

## 6. Component 工作流（组件换皮）

目标：输入一张原组件图，输出同构图但风格变成选中的预览风格。

### 推荐节点组合

```
LoadImage (source)       →  原组件图（适配器上传并替换 image 字段）
        ↓
VAEEncode                →  编码为 latent（img2img 基础）
        ↓
CannyEdgePreprocessor    →  提取边缘
        ↓
ControlNetLoader         →  加载 ControlNet 模型
        ↓
ControlNetApplyAdvanced  →  将边缘条件注入 positive/negative
        ↓
KSampler (denoise 0.65)  →  图生图采样（适配器替换 seed/prompt）
        ↓
VAEDecode                →  解码
        ↓
SaveImage                →  保存
```

### 关键参数

| 参数 | 建议值 | 说明 |
|------|--------|------|
| denoise | 0.55 - 0.70 | 越低越像原图，越高风格化越强。UI 换皮建议 0.65 |
| ControlNet strength | 0.80 - 1.00 | 必须高，否则按钮会变圆角或位移 |
| Canny low_threshold | 0.1 | 检测弱边缘，保留细节 |
| Canny high_threshold | 0.2 | 避免噪点 |
| steps | 20-25 | img2img 不需要太多步数 |

### 示例文件

见 `templates/comfyui-component-example.json`

> ⚠️ 使用前替换：
> - `MODEL_NAME_HERE.safetensors` → 你的大模型
> - `CONTROLNET_NAME_HERE.safetensors` → 你的 ControlNet 模型（如 `diffusers_xl_canny_mid.safetensors`）

---

## 7. 高级：IP-Adapter 风格锁定

如果你希望组件不仅保持形状，而且**颜色、质感、笔触**都与选中的预览图完全一致，需要在工作流中加入 **IP-Adapter**。

### 需要安装的插件

- `ComfyUI_IPAdapter_plus`
- 模型：`ip-adapter_sd15.bin` / `ip-adapter_sdxl.bin`（放在 `ComfyUI/models/ipadapter/`）
- CLIP Vision 模型：`CLIP-ViT-H-14-laion2B-s32B-b79K.safetensors`（放在 `ComfyUI/models/clip_vision/`）

### 节点组合（在 Component 工作流基础上追加）

```
LoadImage (reference)     →  选中的预览图（适配器上传并替换）
        ↓
CLIPVisionLoader          →  加载 CLIP Vision 模型
        ↓
IPAdapterModelLoader      →  加载 IP-Adapter 模型
        ↓
IPAdapterApply            →  将参考图风格注入 model
        ↓
KSampler                  →  此时 model 已带风格锁
```

### 连接方式

1. `CheckpointLoaderSimple` 的 MODEL → `IPAdapterApply` 的 model
2. `IPAdapterApply` 的 MODEL → `ControlNetApplyAdvanced` 的 model（如果同时用 ControlNet）
3. `ControlNetApplyAdvanced` 的 MODEL → `KSampler` 的 model

### 为什么 Component 需要两张图？

| 图片 | 节点 | 作用 |
|------|------|------|
| sourceImage | LoadImage (source) → VAEEncode | **结构锚定**：告诉 AI "画成这个形状" |
| referenceImage | LoadImage (ref) → IPAdapterApply | **风格锚定**：告诉 AI "用这个色调和质感" |

---

## 8. CLI 使用示例

### 8.1 基础用法（自动探测节点）

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "奇幻风格，暗金色调，水晶质感" \
  --comfyui \
  --comfyui-workflow ./templates/comfyui-component-example.json \
  --auto-select 0
```

### 8.2 显式指定节点映射

如果自动探测失败（比如有两个 `CLIPTextEncode` 分不清正负），显式告诉适配器：

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "赛博朋克风格，霓虹蓝紫色调" \
  --comfyui \
  --comfyui-workflow ./templates/comfyui-component-example.json \
  --comfyui-node-map '{"positivePrompt":"2","negativePrompt":"3","seed":"9","sourceImage":"4"}' \
  --auto-select 0
```

### 8.3 远程 ComfyUI 服务器

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "古风仙侠，水墨风格" \
  --api-url http://192.168.1.100:8188 \
  --comfyui \
  --comfyui-workflow ./templates/comfyui-component-example.json \
  --auto-select 0
```

### 8.4 Dry Run（只生成报告，不改 prefab）

```bash
npx tsx src/cli/index.ts \
  --prefab assets/resources/Prefab/ActivityPanel/ActivityPre.prefab \
  --project /path/to/GameWord \
  --prompt "科幻风格，冷色调" \
  --comfyui \
  --comfyui-workflow ./templates/comfyui-component-example.json \
  --auto-select 0 \
  --dry-run
```

---

## 9. 节点映射与自动探测

### 自动探测规则

当不指定 `--comfyui-node-map` 时，适配器会扫描工作流 JSON 自动猜测：

| 功能 | 识别的 class_type | 启发式 |
|------|------------------|--------|
| 正面 prompt | `CLIPTextEncode` | 不包含 `negative/bad/low/ugly/worst` 的第一个 |
| 负面 prompt | `CLIPTextEncode` | 包含上述关键词的第一个 |
| 种子 | `KSampler` / `KSamplerAdvanced` | 第一个遇到的 |
| 尺寸 | `EmptyLatentImage` | 第一个遇到的 |
| 原图 | `LoadImage` | 第一个遇到的 |
| 参考图 | `LoadImage` | 第二个遇到的 |

### 何时需要手动映射

- 工作流中有 3 个以上 `CLIPTextEncode`
- `LoadImage` 超过 2 个（比如还有 Logo 水印图）
- 使用了 `KSampler` 的变种节点（如 `SamplerCustom`）
- 自动探测的 seed 节点不对

---

## 10. 常见问题

### Q1: ComfyUI 返回 "Queue is full"

A: 说明 ComfyUI 正在处理其他任务。适配器会自动重试 3 次（间隔 5 秒）。如果是多人共用服务器，建议降低 `--concurrency`（默认 4）。

### Q2: 生成的组件尺寸不对

A: ComfyUI 的 `EmptyLatentImage` 尺寸必须是 64 的倍数。适配器会自动把宽高舍入到最近的 64 倍数。如果工作流中没有 `EmptyLatentImage`（如纯 img2img 由 source 图决定尺寸），则尺寸替换不生效，最终由 `process.ts` 里的 `sharp.resize` 统一缩放回原图尺寸。

### Q3: 怎么让组件保持透明背景？

A: 在 ComfyUI 工作流中加入 **LayerDiffusion** 或生成后手动抠图。更简单的方法：在负面 prompt 中加 `background, gradient background`，正面 prompt 加 `on transparent background, alpha channel`。然后在 `process.ts` 的后续流程中，目前不会自动保留透明通道（`sharp.resize` 默认保留）。

### Q4: 能不能一次生成多个组件（batch）？

A: 目前适配器每次请求生成 1 张图。你可以在 ComfyUI 工作流里把 `batch_size` 调高，但适配器只会取第一张。如需批量优化，需要修改 `generateComponent` 逻辑。

### Q5: ControlNet 模型从哪里下载？

A: HuggingFace 搜索 `lllyasviel/sd_control_collection` 或 `diffusers/controlnet-canny-sdxl-1.0-mid`。下载 `.safetensors` 放到 `ComfyUI/models/controlnet/`。

### Q6: 没有 GPU，能用 CPU 跑 ComfyUI 吗？

A: 可以，但一张 1024×1024 图可能需要 5-15 分钟。在 `healthCheck` 时适配器会警告 "no GPU devices"。

---

## 附录：节点 ID 速查

导出 API JSON 后，用文本编辑器打开，节点 ID 就是顶层 key（如 `"1"`, `"2"`）。例如：

```json
{
  "6": {
    "inputs": { "text": "beautiful scenery" },
    "class_type": "CLIPTextEncode"
  }
}
```

这个节点的 ID 是 `"6"`，功能可以映射为 `positivePrompt`。
