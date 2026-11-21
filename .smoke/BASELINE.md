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

1. **任何 CSS 改动后必须 bump `sw.js` 的 `CACHE_VERSION`**（当前 `'2026-11-22-1'`），否则已安装的 PWA 拿不到新样式。
2. 每个阶段独立提交，便于定位回归。
3. 阶段 5 拆分后新增的所有 JS / CSS 文件都必须进 `sw.js` 的 `CACHE_FILES`，否则离线首访白屏。
   用 `node .smoke/check-sw.mjs` 校验（比对真实文件与清单）。
4. 提交前跑一遍 `.smoke/` 下的四个检查：
   - `node .smoke/check-imports.mjs` —— 相对 import 与命名导出存在
   - `node .smoke/check-refs.mjs` —— 命名绑定 + 自由标识符
   - `node .smoke/check-css.mjs` —— CSS 括号/注释平衡
   - `node .smoke/check-sw.mjs` —— CACHE_FILES 与磁盘同步
5. 本地冒烟服务：`node .smoke/serve.mjs`（http://localhost:4173），改文件后需换 URL 查询串绕过模块缓存。

## 阶段 5 拆分后的结构（f64148d）

| 页面 | 路由壳 | 子模块（共享 `state.js`） |
|---|---|---|
| 数据列表 | `js/pages/dataList.js` | `dataList/{state,loaders,render,selection,batchActions,events}.js` |
| 设置 | `js/pages/settings.js` | `settings/{state,apis,tags,trash}.js` |
| 新建 | `js/pages/dataCreate.js` | `dataCreate/{state,aiAssist,manualMode,pasteMode}.js` |

CSS：`global.css` 已删除，按领域拆分并保持原有层叠顺序：
`variables → base → components → pages/{dataList,detail,create,settings} → features/{filter,ambient} → folders → lock → pin → edit-fab`。
`index.html` 的 `<link>` 顺序即上述顺序。

**跨模块导出约束**：`openNewTagDialog` / `openEditTagDialog` 仍从 `js/pages/settings.js` 导出（`tagSelector.js` 依赖）。

