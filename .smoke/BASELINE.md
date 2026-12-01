# 视觉层清理 — 阶段 0 基线

记录于 commit `cb19add`（工作区干净）。

## 测试基线

| 测试 | 结果 |
|---|---|
| `node tests/aiStructurer.test.mjs` | 77 passed, 0 failed |
| `node tests/segmentSplit.test.mjs` | 50 passed, 0 failed |
| `node tests/tokenEstimate.test.mjs` | 29 passed, 0 failed |

合计 156 断言全绿。后续每个阶段结束都必须保持这三条全绿。

## 代码体量基线

| 范围 | 行数 |
|---|---|
| JS | 14507 |
| CSS | 5400 |
| 合计 | 19907 |

### 最大的文件

| 行数 | 文件 |
|---|---|
| 4091 | `css/global.css` |
| 1958 | `js/pages/dataList.js` |
| 1945 | `js/services/db.js` |
| 1341 | `js/pages/settings.js` |
| 1288 | `js/pages/dataCreate.js` |
| 836 | `css/folders.css` |
| 785 | `js/components/apiDetailDialog.js` |
| 720 | `js/pages/dataDetail.js` |
| 632 | `js/components/filter.js` |
| 523 | `js/components/folderSelector.js` |

## 待删除的孤儿模块（阶段 1）

这 5 个文件**从未被任何模块 import**，也不在 `sw.js` 的 `CACHE_FILES` 中。
`git grep` 全仓确认（`conflictDialog` / `dataCardEvents` / `moveConfirmDialog` 只命中自身文件头注释）：

| 行数 | 文件 |
|---|---|
| 420 | `js/components/dragSession.js` |
| 185 | `js/components/dataCardEvents.js` |
| 120 | `js/components/conflictDialog.js` |
| 102 | `js/components/dragGhost.js` |
| 80 | `js/components/moveConfirmDialog.js` |

合计 907 行。删除后预计 JS 降至约 13600 行。

另有 `js/services/crypto.js`（3 行空占位，无人 import）也在 `sw.js` 预缓存清单里，需一并删除。

## 视觉走查基线

阶段 6 回归时需要对照的页面与状态：

- 数据列表 — 列表视图 / 网格视图（2 / 3 / 4 列断点）
- 数据列表 — 根目录 / 进入文件夹（ambient tint 生效）/ 搜索结果（tint 清除）
- 数据列表 — 多选模式（多选栏 + 导出下拉 + 批量按钮）
- 数据列表 — 筛选面板展开（滚动条显隐）
- 数据列表 — FAB 收起 / 展开（移动端 FAB clearance）
- 详情页 — 编辑态 / 只读态 / 锁定态
- 新建页 — Manual / Paste / AI 三种模式
- 设置页 — API 列表 / 标签管理 / 回收站
- 对话框 — API 详情（图标弹出层、颜色选择器）、导出、文件夹选择器

## 护栏约定

1. **任何 CSS 改动后必须 bump `sw.js` 的 `CACHE_VERSION`**（当前 `'2026-11-26-5'`），否则已安装的 PWA 拿不到新样式。
2. 每个阶段独立提交，便于定位回归。
3. 阶段 5 拆分后新增的所有 JS / CSS 文件都必须进 `sw.js` 的 `CACHE_FILES`，否则离线首访白屏。
   用 `node .smoke/check-sw.mjs` 校验（比对真实文件与清单）。
4. 提交前跑一遍 `.smoke/` 下的四个检查：
   - `node .smoke/check-imports.mjs` —— 相对 import 与命名导出存在
   - `node .smoke/check-refs.mjs` —— 命名绑定 + 自由标识符
   - `node .smoke/check-css.mjs` —— CSS 括号/注释平衡 + 调色板守卫（禁裸色值 / 裸 z-index）
   - `node .smoke/check-sw.mjs` —— CACHE_FILES 与磁盘同步
5. 本地冒烟服务：`node .smoke/serve.mjs`（http://localhost:4173），改文件后需换 URL 查询串绕过模块缓存。

## 阶段 5 拆分后的结构（f64148d）

| 页面 | 路由壳 | 子模块（共享 `state.js`） |
|---|---|---|
| 数据列表 | `js/pages/dataList.js` | `dataList/{state,loaders,render,selection,batchActions,events}.js` |
| 设置 | `js/pages/settings.js` | `settings/{state,apis,tags,trash}.js` |
| 新建 | `js/pages/dataCreate.js` | `dataCreate/{state,aiAssist,manualMode,pasteMode}.js` |

CSS：`global.css` 已删除，按领域拆分并保持原有层叠顺序：
`variables → base → components → pages/{dataList,detail,create,settings} → features/{filter,export-dialog,folder-*,fab} → lock → pin → card-corner → edit-fab`。
`index.html` 的 `<link>` 顺序即上述顺序。

**跨模块导出约束**：`openNewTagDialog` / `openEditTagDialog` 仍从 `js/pages/settings.js` 导出（`tagSelector.js` 依赖）。

## 视觉层补丁式代码清理（批次 1–6）

六个批次各一个 commit，把散落的补丁式写法收敛到根因：

1. `chore(css): 删除零引用样式类与未使用 token` — 删除 ~45 个零引用类、16 个工具类、14 个未使用 token，移除 `data-summary` 空容器与 `turn-card--readonly`。
2. `refactor(css): lock.css 仅保留生效规则，展开箭头改用 aria-expanded` — lock.css 只留两条真正生效的 cursor 规则；箭头旋转改由 CSS 的 `[aria-expanded]` 驱动；筛选 chip 选中色改用 `contrastTextFor()`。
3. `refactor(css): 魔数换 token（阴影/滚动条/层级/字号）` — 新增 hairline/float/dialog/inset 阴影、滚动条、`--z-raised` token；所有 `rgba()` 改 `color-mix()`；去掉对话框手算的 `220px`，改 `.dialog max-height + .api-detail-scroll flex`；拆分按钮去掉 `!important`。
4. `refactor(css): ambient tint 并入 base.css，响应式断点归位` — `#app`/`.app-header` 的 ambient 声明合并进 base 本体；`.detail-title-input` 两块合一；`.app-main`/`h1-h3` 的 640px 断点归位到 base.css。
5. `refactor(css): 按功能重划样式文件归属并统一角标布局` — `ambient.css`→`export-dialog.css`；`folders.css` 拆为 `folder-card / folder-selector / folder-picker / folder-tree / fab`；overflow 菜单移入 components.css；lock/pin 角标改用 `.card-corner-badges` flex 容器（消除 `right: 28px` 耦合）。
6. 本段 — `check-css.mjs` 新增调色板守卫。

### 最终 CSS 结构

| 文件 | 职责 |
|---|---|
| `css/variables.css` | 全部色值 / 间距 / 阴影 / 层级 token（唯一色值来源） |
| `css/base.css` | Reset、`#app`/`.app-header` 布局与 ambient tint、响应式外壳 |
| `css/components.css` | 通用组件（btn、tag、star、dialog、overflow 菜单……） |
| `css/pages/*.css` | dataList / detail / create / settings 页面样式 |
| `css/features/filter.css` | 筛选面板（+ 筛选文件夹 chip） |
| `css/features/export-dialog.css` | 导出对话框 |
| `css/features/folder-card.css` | 面包屑、文件夹卡片、卡片内文件夹徽标 |
| `css/features/folder-selector.css` | 文件夹选择器 popover + pill |
| `css/features/folder-picker.css` | 批量移动的文件夹选择对话框 |
| `css/features/folder-tree.css` | 回收站树的展开/折叠 chevron |
| `css/features/fab.css` | FAB 主机 + 展开菜单 |
| `css/features/card-corner.css` | 卡片角标 flex 容器（lock + pin） |
| `css/lock.css` / `pin.css` | 锁定 / 置顶徽章 |
| `css/edit-fab.css` | 详情页悬浮 Edit 按钮 |

### 调色板守卫（`check-css.mjs`）

在括号/注释平衡检查之外，对**除 `variables.css` 外**的所有 CSS 文件扫描：
- 出现 hex 色值 / `rgb()` / `rgba()` / `hsl()` → 报错（色值必须走 `var(--token)` 或由 token 派生的 `color-mix()`）。
- 出现裸数字 `z-index: <n>` → 报错（必须用 `--z-*` token）。
- 扫描前剥离注释与 `url(...)`，避免注释示例误报。
- 失败时退出码为 1，输出 `<file>:<line>` 与命中内容。

### 清理后体量基线

| 范围 | 行数 |
|---|---|
| CSS | 5214 |
| JS | 13948 |
| 合计 | 19162 |

`folders.css`（836 行）已不存在；最大 CSS 文件现为 `css/pages/create.css`。
三个单元测试（156 断言）与四个 `.smoke/` 检查保持全绿。

## 视觉层补丁式代码清理（批次 1–4）

在上一段清理之后继续收敛补丁式写法。每批一个 commit。

### 批次 1 — `refactor(color): 引入 js/services/palette.js 作为唯一色值来源`

- 新增 `js/services/palette.js`：`PRESET_COLORS` / `DEFAULT_COLOR` / `SEED_TAG_COLORS` /
  `TEXT_PRIMARY` / `TEXT_INVERSE` / `softColorFor` / `contrastTextFor` / `parseColor` / `rgbToHex`。
- 删除 4 处色板副本与 8 处裸 hex 回退。
- 新增 `.smoke/check-js-colors.mjs`：扫描 `js/**/*.js` 的裸 hex 色值（豁免 `palette.js`）。

### 批次 2 — `refactor(css): chip 颜色通道改名并改用 color-mix()`

- `--chip-bg` → `--chip-color`；软底色由
  `color-mix(in srgb, var(--chip-color) 40%, var(--color-bg-primary))` 计算。
- 12 个 Morandi 预设色逐通道验证与旧的 `Math.round(c * 0.40 + 253 * 0.60)` 完全一致。
- filter chip 保持纯色语义（选中纯色 + 对比文字，未选中透明底 + 原色文字）。

### 批次 3 — `refactor(picker): 删掉属性选择器并合并两份 picker 行实现`

- 删除 `.folder-picker-row[style*="--picker-indent"]`，缩进改为
  `calc(var(--folder-indent-base) + var(--folder-indent-step) * var(--depth, 0))`。
- `folderSelector.js` 与 `batchActions.js` 合并为一份 picker 行渲染。
- `data-current-folder-color` 双轨状态 → `body.is-ambient-tinted` class 通道。

### 批次 4 — `refactor(css): 清理重复选择器、无效覆盖与 !important`

- 删除 3 处真重复（`.batch-action-bar-right > .batch-exit-btn:last-child`、
  `.data-list-folder-card-chevron` 的 480px 断点内 `font-size`、
  `.batch-export-dropdown.hidden`）。
- 删除 `components.css` 里对 `#app` 的无效 `margin-top: 0` 覆盖。
- 新增 `--space-xs-tight: 6px`，替换 2 处裸 `6px`。
- `.input-error` 去掉 `!important`，改用 `.dialog-input.input-error:focus`（0,3,0）
  提高特异性，focus 时的红框 + 粉色 halo 与改动前一致（浏览器实测）。
- `check-css.mjs` 新增**上下文感知的重复选择器守卫**：同一 at-rule 上下文内
  同一选择器重复声明重叠属性才报错；属性不重叠的基础块 + 变体块不算重复；
  `@keyframes` 的 `from` / `to` 不当选择器。

### 批次 4 后的体量基线

| 范围 | 行数 |
|---|---|
| CSS | 5229 |
| JS | 13964 |
| 合计 | 19193 |

### 批次 5 — `refactor(css): 清理零引用类与未使用 token`

删除 10 个「JS 输出但无 CSS 规则、无 JS 查找」的类名（只删类名，元素本身保留，排版不变）：
`.data-card-rating` / `.data-card-date` / `.data-card-count` /
`.detail-header-actions` / `.dialog-folder-delete` / `.dialog-folder-form` /
`.tag-badge-name` / `.data-breadcrumb-home` / `.is-removable`。

保留（有实际用途）：
- `.detail-meta-text` —— `document.querySelector('.detail-meta-text')` 的 DOM 锚点，用于刷新字数统计
- `.lock-badge--open` —— 未锁定角标的状态表达（配套 `--closed`）
- `.star-size-sm` / `.star-size-md` —— `starRating.js` 动态拼接 `star-size-${size}`

删除：
- `.lock-badge--inline`（CSS 规则 + lockBadge.js 注释里的示例引用）
- `.invisible`（全仓零引用）
- `--text-md` token（零引用）

`--shadow-xl` **保留**并在 `variables.css` 注明唯一使用场景（`.filter-panel`）——
它与 `--shadow-lg` 数值不同，合并会改变筛选面板的投影。

改写 `components.css` 里指向已不存在类的墓碑注释
（`.folder-card-overflow-btn` / `.tag-row-actions`）。

### 批次 5 后的体量基线

| 范围 | 行数 |
|---|---|
| CSS | 5224 |
| JS | 13963 |
| 合计 | 19187 |

### 批次 6 — `refactor(css): create.css 按功能拆分为三个 feature 文件`

`css/pages/create.css`（1503 行）拆成：

| 新文件 | 内容 |
|---|---|
| `css/features/api-selector.css` | Settings 的 Primary / Secondary slot 行 + API 选择器对话框 + ctx badge |
| `css/features/api-detail-dialog.css` | API 详情对话框（图标/颜色 popover、preset、key、slider、toggle、model dropdown、collapse、test status） |
| `css/features/ai-assist.css` | 新建页 AI 整理卡片 |

留在 `css/pages/create.css`：`.create-page` / `.create-tabs` / `.create-paste-*` / `.turn-index`
以及 `.context-limit-*` + `.api-detail-ctx-*` 系列（contextLimitsCard 组件）。
`.color-picker` / `.color-swatch` 按原计划留在 `css/components.css`。

**层叠顺序**：三个新文件插在 `features/filter.css` 与 `features/export-dialog.css` 之后、
`features/folder-*.css` 之前。它们声明的选择器与 `create.css` 里的选择器**不重叠**
（唯一的同名修饰类 `.is-active` / `.is-empty` / `.is-error` 分别属于不同元素）。

**验证**：
- 规则集逐条比对：原 `create.css` 178 条规则 → 拆分后 178 条，
  **MISSING 0 / EXTRA 0 / 顺序差异 0**。
- 浏览器计算样式签名比对（新建页 / 设置页 / API 选择器对话框 / API 详情对话框，
  60 个计算属性 × 全部匹配元素）：四个界面**全部 IDENTICAL**。

同步更新 `index.html`（3 个 `<link>`）、`sw.js`（3 个缓存条目 + `CACHE_VERSION` bump）、
`.smoke/check-css.mjs`（3 个新文件纳入检查清单）。

### 批次 6 后的体量基线

| 范围 | 行数 |
|---|---|
| CSS | 5238 |
| JS | 13963 |
| 合计 | 19201 |

最大 CSS 文件现为 `css/components.css`（637 行）。

## 放大编辑页 AI 写作助手

分四批实现（服务层 / 组件 / 层级修正 / 清单同步），四批各自独立提交。

新增：

| 文件 | 职责 |
|---|---|
| `js/services/aiChat.js` | prompt 构造、快捷动作归一化、回复文本归一化的纯函数 |
| `js/components/aiChatPanel.js` | 放大页底部 AI 对话栏：收起/展开、API 切换、多轮、替换/插入/复制 |
| `css/features/ai-chat-panel.css` | 对话栏全部样式（只依赖 variables.css token） |
| `tests/aiChat.test.mjs` | 服务层纯函数单测（26 断言） |

同步更新：`js/services/api.js` 抽出共享请求管线，新增 `callApiForText`；
`expandEditor.js` 挂载/销毁面板并删除私有 `escapeHtml`；
`settings.css` 的 `.expand-editor-overlay` 层级由 `--z-toast` 降为 `--z-modal`；
`index.html` 增加一条 link，`sw.js` 增加三条缓存项并 bump `CACHE_VERSION`，
`.smoke/check-css.mjs` 纳入新样式文件。

**验证**：`tests/aiChat.test.mjs` 26 断言、`aiStructurer.test.mjs` 77 断言均全绿；
`.smoke/` 四个检查（imports / refs / css / sw）全绿。

## AI 对话栏改英文与结构重排

分四批实现（API 胶囊抽取 / 结构重排 / 文案英文化 / 清单同步）。

**结构变化**：对话栏由「收起态输入框 + 展开态输入框」两套输入框改为**单一输入框**，
输入框、Send、快捷动作条**常驻底部**；可折叠的部分只有上方的对话历史区，
由一个 `aria-expanded` 驱动的 chevron 按钮控制（沿用 settings 卡片与 lock 的箭头约定）。
旧类 `.ai-chat-collapsed-row` / `.ai-chat-input-collapsed` / `.ai-chat-expanded-body` /
`.ai-chat-header` / `.ai-chat-toggle-btn` / `.ai-chat-api-dot` / `.ai-chat-api-name` 整体删除。

**API 按钮复用**：`.ai-assist-api-btn` / `-label` / `-name` 从 `css/features/ai-assist.css`
迁到 `css/components.css`，改名 `.api-pill-btn` / `.api-pill-label` / `.api-pill-name`，
New Data 的 AI Assist 卡片与对话栏共用同一份样式（不再各自维护一套胶囊外观）。

**文案英文化**：对话栏全部文案改为英文，与全项目既有 UI 语言一致；
快捷动作默认项改为 `More concise` / `More vivid` / `Polish it` / `Expand`。
localStorage 键升版为 `dloom_ai_chat_quick_actions_v2`，旧的中文存量数据自然废弃。

**token 调整**：`--ai-chat-collapsed-height` / `--ai-chat-expanded-height` 删除，
新增 `--ai-chat-history-height`（40vh）、`--ai-chat-history-collapsed-height`（34px）、
`--ai-chat-api-max-width`（160px）。

**验证**：浏览器实测 —— 面板初始为折叠态（仅 34px 头部），展开后历史区按 40vh 封顶；
输入框数量恒为 1；chevron 旋转与 `aria-expanded` 同步；
窄屏（≤480px）下输入框独占一行，API 胶囊与 Send 换到下一行。
`.smoke/` 四个检查全绿，`tests/aiChat.test.mjs` 27 断言全绿。

## AI assistant 面板整体折叠

两处调整：标题 `AI chat` → `AI assistant`；输入框（composer）也纳入可折叠范围。

**结构变化**：面板从「绝对定位浮在正文之上」改为 **`.expand-editor-body` 内 textarea 的
flex 兄弟节点**，随内容一起排布。折叠时正文重新占满空间，而不是被浮层遮住。
旧类 `.ai-chat-history-wrap` / `.ai-chat-history-head` / `.ai-chat-history-title` /
`.ai-chat-history-toggle` / `.ai-chat-footer` 整体删除，改为
`.ai-chat-head`（标题栏，常驻）+ `.ai-chat-body`（可折叠整体）。
状态字段 `state.historyCollapsed` → `state.collapsed`，动作 `toggle-history` → `toggle`。

**token 调整**：`--ai-chat-history-height` / `--ai-chat-history-collapsed-height` 删除，
新增 `--ai-chat-panel-height`（42vh，展开态面板整体高度上限）。

**验证**：浏览器实测 —— 折叠态正文 376px / 面板 33px（仅标题栏），
展开态正文 243px / 面板 166px；textarea 底边 312px 位于面板顶边 320px 之上，无重叠；
`aria-label` 在 `Expand AI assistant` / `Collapse AI assistant` 间切换；
300px 窄屏下输入框仍占 260px。`.smoke/` 四个检查全绿，`tests/aiChat.test.mjs` 27 断言全绿。

## 聊天气泡视觉升级

**折叠范围收窄**：`.ai-chat-body` 包裹层删除，改为只折叠 `.ai-chat-history-wrap`；
快捷动作条、输入框、API 胶囊、Send 全部常驻底部，永不折叠。
状态字段 `state.collapsed` → `state.historyCollapsed`，`syncExpanded()` → `syncHistory()`。

**状态行外置**：错误提示与「AI is thinking…」原本渲染在对话历史内部，
折叠后会被一起隐藏 —— 改为独立的 `.ai-chat-status-row`（常驻，位于历史区与快捷动作条之间），
`renderHistory()` 只管消息，`renderStatus()` 只管状态。

**气泡**：新增 `.ai-chat-who`（说话人名字）与 `.ai-chat-bubble`（气泡）两层结构。

| | 用户 | AI assistant |
|---|---|---|
| 名字 | You | AI assistant |
| 气泡底色 | `--color-accent-soft` 暖奶油 | `--tag-purple-soft` 淡紫 |
| 气泡角 | 左下收成小角 | 右下收成小角 |
| 对齐 | 右 | 左 |

- 气泡宽度随内容自适应：短句 88px，长段落 214px，上限 `--ai-chat-bubble-max-width`（85%）。
- 名字为纯文字小标签（11px / 600 / 无底色），AI 侧用 `--color-accent-ink` 淡紫墨色。
- 气泡尾角用 `--radius-sm`（6px）而非 0，与整体 Morandi 圆角语言一致。

**操作按钮图标化**：Replace all / Insert / Copy 由文字按钮改为 24×24 内联 SVG 图标
（`ICON_REPLACE` / `ICON_INSERT` / `ICON_COPY` 常量与 `CHEVRON` 并列），
置于 AI 气泡下方 4px，默认 `--color-text-tertiary` 低对比，hover 转 `--color-accent-deep`。
错误消息下仍不出按钮。

**token 调整**：`--ai-chat-message-max-width` 删除，新增 `--ai-chat-bubble-max-width`（85%）、
`--ai-chat-bubble-radius`（16px）、`--ai-chat-bubble-radius-tail`（6px）、
`--ai-chat-msg-action-size`（24px）。

**验证**：浏览器实测（同源 mock API 跑通真实发送链路）——
用户气泡 88px / AI 气泡 214px，圆角分别为 `16px 16px 16px 6px` 与 `16px 16px 6px 16px`；
底色 `#F3EBE3` 与 `#E2D8E8` 可区分；三个图标按钮标题分别为
`Replace all` / `Insert at cursor` / `Copy`，位于气泡下方 4px；
Replace 弹出「Replace all?」确认框并真实改写编辑器正文；
折叠态下错误提示仍可见（17.6px）。`.smoke/` 四个检查全绿，
`tests/aiChat.test.mjs` 27 断言全绿。


