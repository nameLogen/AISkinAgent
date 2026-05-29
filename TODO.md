# Cocos AI Skin — 已知问题与后续工作

## P0 — 阻塞项（里程碑 0 完成前必须解决）

### 1. OpenAI GPT Image-2 API ✅ 已实现
- **位置**: `src/generator/adapters/image2.ts`
- **实现**: 
  - 预览生成：`POST /v1/images/generations`（文生图）
  - 组件生成：`POST /v1/images/edits`（图生图，multipart/form-data）
  - 响应解析：支持 `b64_json` 和 `url` 两种格式
  - 健康检查：调用 `/v1/models` 验证 API Key
- **注意**: Seedance 2.0 是字节跳动**视频生成**模型，不适用于静态 UI 图片生成。如需字节跳动图像生成，请使用 Seedream 系列。

### 2. 嵌套 prefab 跳过逻辑 ✅ 已修复
- **位置**: `src/parser/prefab.ts` — `processNode()`
- **问题**: 某些 Cocos 版本会给当前 prefab 的所有节点加上带 `asset` 字段的 `cc.PrefabInfo`，导致 parser 错误地将所有节点当作嵌套 prefab 跳过
- **解决**: 通过 `PrefabInfo.root.__id__` 与当前节点索引对比来判断是否为嵌套 prefab 实例的根节点
- **状态**: 已修复

## P1 — 重要项（影响质量，可延后）

### 3. 组件地图精确渲染
- **位置**: `src/renderer/map.ts` — `renderPrecise()`
- **问题**: 当前为简化水平布局，未实现 Cocos 2.x 完整坐标系（anchor、scale、rotation、parent transforms）
- **影响**: 复杂界面的组件地图可能与实际布局差异较大，影响 AI 参考准确性
- **解决**: 实现完整坐标变换，或集成编辑器截图

### 4. 风格锚定验证
- **位置**: `src/generator/adapters/image2.ts` — `supportsStyleAnchoring()`
- **问题**: 硬编码返回 `true`，未实际验证 Image2 是否支持参考图/LoRA 风格锚定
- **解决**: 里程碑 0 盲测，确认 API 支持 `reference_image` 或类似参数

### 5. 9-slice 边框保留 ✅ 已修复
- **位置**: `src/resolver/asset.ts`, `src/meta/generator.ts`, `src/cli/process.ts`
- **问题**: `isSliced: true` 已检测，但生成新图时未自动保留 9-slice 边框（capInsets）
- **解决**: 
  - `AssetResolver.getSpriteFrameMetaInfo()` 读取原 `.meta` 的 border 值
  - `MetaGenerator.cloneFromSource()` 克隆源 `.meta` 并保留 border/subMetas/platformSettings
  - CLI 使用 `cloneFromSource` 而非 `generate()` 生成新 `.meta`
- **状态**: 已修复，集成测试验证通过

### 6. 颜色过渡组件 ✅ 已修复
- **位置**: `src/cli/color-utils.ts`, `src/cli/process.ts`, `src/writer/prefab.ts`
- **问题**: `cc.Button` 的 `transition: 1`（COLOR）使用 `_N$normalColor` 等字段，未自动替换
- **解决**:
  - 添加 HSL/RGB 转换和 `shiftHueToward()` 颜色偏移函数
  - `inferTargetHue()` 从 prompt 关键词推断目标色调
  - CLI 自动生成 `colorMapping`，`PrefabWriter` 替换 `cc.Node._color` 和 `cc.Button` 颜色状态
  - 支持 `--target-color <hex>` 手动覆盖，支持 `--skip-colors` 跳过
- **状态**: 已修复，集成测试验证通过

## P2 — 优化项（可延后）

### 7. Diff 报告体积优化
- **位置**: `src/report/diff.ts`
- **问题**: 图片以 base64 嵌入 HTML，大项目可能导致报告几十 MB
- **解决**: 使用文件路径引用，或限制图片尺寸/压缩
- **状态**: 已添加颜色变化表格到 diff report

### 8. 缓存失效策略 ✅ 已修复
- **位置**: `src/resolver/asset.ts`
- **问题**: 当前缓存 TTL 为 1 小时
- **解决**: 添加 `--refresh-cache` CLI 参数强制刷新
- **状态**: 已实现

### 9. 批量 Prefab 处理 ✅ 已修复
- **位置**: `src/cli/index.ts`
- **解决**: 支持 `--prefab-dir` 参数批量处理目录下的所有 prefab，单个失败不影响其他
- **状态**: 已添加，支持递归查找子目录中的 `.prefab` 文件

### 10. SpriteFrame UUID 去重 ✅ 已修复
- **位置**: `src/cli/process.ts`
- **问题**: 多个组件引用同一个 spriteFrame UUID 时会重复生成相同图片
- **解决**: 按 UUID 去重，只生成一次，多个引用共用同一张图片
- **状态**: 已实现

### 11. 进度显示优化
- **位置**: `src/cli/index.ts`
- **问题**: 并发输出可能错乱，没有总体进度条
- **解决**: 使用 `cli-progress` 或 `ora` 库添加进度条

### 12. CLIP/自动质量评估
- **位置**: 新增模块
- **问题**: 无自动化验证 AI 生成质量的手段
- **解决**: 集成 CLIP 或其他图像相似度评估，自动过滤低质量输出

## 已解决 ✅

- [x] UUID → 图片路径解析（支持 .meta、library/imports、内置资源）
- [x] PrefabWriter 正确遍历数组格式并替换 UUID 和颜色
- [x] CLI 完整流程（parse → render → preview → generate → diff → write）
- [x] Mock 模式用于无 API 环境测试
- [x] 并发控制（p-limit，支持 `--concurrency`）
- [x] AssetResolver 缓存（30ms vs 2500ms）
- [x] 54 个单元/集成测试全部通过
- [x] TypeScript 类型检查通过
- [x] `--dry-run` / `--output-json` / `--target-color` / `--skip-colors`
