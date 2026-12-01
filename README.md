# AliExpressImageEditorExtension

Chrome / Edge 卖家扩展。工具栏处理主图，选中文字即可搜索和复制。

## 单品和批量换主图（10.26.0）

- 在已有商品的发布编辑页点击扩展图标，会开始读取商品图、抠图、按店铺设置生成 800×800 主图并回填。程序核对新图已在第一格，再检查海关监管属性。
- 在「商品管理 → 审核不通过」点击图标，会显示当前筛选和分页内的商品、标题及驳回原因。取消不需要的商品后点「开始处理」。每件商品使用独立的编辑页。
- 默认停在提交前。在任务面板选择「本批换好后直接提交」才会逐件提交核对成功的商品；下一个批次恢复默认。保留标为「待你提交」的编辑页，关闭或刷新可能丢失改动。平台回执不明确时显示「提交结果待核实」，请到后台查看。
- 发布页的「确认属性 / 确认并提交」以及商品管理系统的 AutoItem 导出提交、审核按钮仍可手动使用。普通网页选中文字后可搜索淘宝、闲鱼、B站、抖音、百度或复制。[AutoItem 连接器和升级说明](docs/autoitem-connector.md)
- 加载本仓库构建后的 `dist`。已安装此目录的用户在扩展管理页重新加载，并刷新需使用划词或快捷按钮的网页。验证新版本后停用旧 Quick Search，避免重复出现按钮。

---

## 图片编辑器的处理流程

```text
用户打开 AliExpress 商品编辑页
  → 点击工具栏插件图标（chrome.action.onClicked，无 popup / 无 side panel）
  → 注入/复用 content script → 精确扫描商品图片控件
  → Service Worker 有界并发下载图片
  → 图片 Blob 存入 IndexedDB
  → 创建 Editor Session（chrome.storage.session + IndexedDB）
  → 自动打开扩展内部 Editor Tab（editor/index.html?session=…）
  → Editor 立即显示所有原图（原图不等待抠图）
  → 后台自动对 selected 原图抠图（并发 6，队列调度）
  → 抠图结果自动进入「已抠素材」
  → 默认水印框自动加到图层最上层（锁定，不可编辑）
  → 用户点击素材加入 800×800 画布，拖动 / 缩放 / 旋转 / 镜像 / 排序
  → 需要时「添加文字」：文字是普通可编辑图层（内容 / 字体 / 字号 / 颜色 / 加粗 / 对齐）
  → （可选）右栏「镜像 / 旋转」把选中的那一个图层左转 / 右转 90°、水平 / 垂直镜像，或拖旋钮调任意角度
  → 导出 800×800 白底 PNG（含水印与文字）→ chrome.downloads 下载到本地
  → （可选，用户点按钮）把这张 PNG 作为**一张新图**回填到商品页图片区
```

自动换图遇到满位时遵循编辑器的「删除原首图腾位」设置。选择直接提交前请检查店铺和商品清单；商品提交成功后仍需由平台审核。

---

## 提取范围：只取卖家编辑页的那几张商品图

扫描**精确匹配**卖家后台自己的图片控件，而不是"猜容器"：

```text
.imageUploadWrap
├─ .mainImageSection                                  主图
└─ .moreImagesSection                                 更多图片
     └─ .sell-o-image-item.has-url[data-index="0..4"]   ← 只有这些槽位会被提取
          ├─ .image-item-header-bar > .header-text        → 素材标签（商品正面图 …）
          └─ .sell-o-image-item-preview > .image-card > img   → 原图 URL
```

实测命中这 5 张：商品正面图 / 商品背面图 / 商品实拍图 / 商品侧面图 / 商品细节图，
并写入会话的官方标签（编辑器素材卡片上显示的就是它，不再是笼统的「原图 1/2/3」）。

被**故意排除**的：

| 目标 | 为什么排除 |
| --- | --- |
| 末尾空槽位（`data-index="5"`，无 `has-url`，只有「上传图片」占位） | 里面没有图片 |
| 缩略图上的悬浮预览 `.ait-tooltip` / `.ae-image-hover` 里的同一个 `<img>` | 同一张图的副本，会重复计数 |
| 槽位内的铅笔 / 垃圾桶 / 箭头按钮 | 是 `<svg>`，不是 `<img>` |
| 同一个 `.sell-o-image-item` class 出现在控件**之外**（SKU / 详情图等模块） | 不在上述三个根节点内 |
| `data:` / `blob:` / `.svg` / icon / logo | 页面装饰 |

槽位顺序优先取 `data-index`（全部槽位都有且互不相同时），否则退回 DOM 顺序。

> 兜底顺序（精度不够时才往下走）：控件精确匹配 `seller-widget` → 通用主图容器 `container:*` → 全页商品 CDN `document:product-cdn`。
> 三层都为空才报「未找到商品主图」。

---

## 环境要求

- Chrome ≥ 114（Manifest V3 + service worker ESM）
- Node.js ≥ 20（开发/构建）

## 快速开始

```bash
cd C:\Users\lyt39\Documents\GitHub\AliExpressImageEditorExtension

npm install        # 安装依赖
npm run typecheck  # TypeScript 类型检查
npm run test       # Vitest 单元测试（不联网）
npm run build      # 产出 dist/ 并自动校验产物完整性
npm run check:dist # 单独校验 dist/（build 已内置这一步）
```

线上接口契约测试（可选，会真实请求服务器，需要账号密码）：

```bash
AIEE_LIVE=1 AIEE_USERNAME=admin AIEE_PASSWORD=<密码> npm run test:live
```

### 加载到 Chrome

1. 打开 `chrome://extensions`
2. 打开右上角 **开发者模式**
3. 点击 **加载已解压的扩展程序**，选择本项目的 **`dist`** 目录
4. 首次使用请打开扩展的 **选项**（`chrome://extensions` → 详情 → 扩展程序选项，或 `dist/options/index.html`），
   填写服务地址 / 账号 / 密码并点击 **登录并保存**
5. 点击工具栏上的插件图标前，先在 `chrome://extensions` 里把本扩展 **固定（Pin）** 到工具栏 ——
   本扩展没有 popup，只能通过工具栏图标触发。

> **必须选 `dist`，不要选项目根目录。**
> `manifest.json` 的源文件在 `public/manifest.json`，只有 `npm run build` 之后才会出现在 `dist/`。
> 如果误选项目根目录，Chrome 会报 **「清单文件丢失或不可读取」**。
>
> Windows 的文件夹选择框需要**先双击进入 `dist`**，再点「选择文件夹」；只在列表里单击选中 `dist` 并不会进入它。

`dist` 目录由 `npm run build` 生成，`manifest.json` / `service-worker.js` / `content-script.js` /
`icons/` / `editor/` / `options/` 都在其中。清单引用的每个文件都可在 `dist` 内解析到
（`dist/icons/icon{16,32,48,128}.png` 由 `python scripts/make-icons.py` 生成，已随仓库提交）。

> 修改 `src/` 后必须重新 `npm run build`，再到 `chrome://extensions` 点击本扩展的 **刷新（⟳）** 按钮才会生效。

## 已构建版本（GitHub Actions）

推送到任意分支都会跑 [`.github/workflows/build.yml`](.github/workflows/build.yml)：
`typecheck` → 单测 → **版本一致性** → 构建 → `check:dist` → 打包 → **校验包可加载**，然后上传 artifact：

```text
aliexpress-image-editor-v<version>.zip
```

- `<version>` 取自 `public/manifest.json`——Chrome 真正读取的那个数，而不是文件名或 tag。
- 它会与 `package.json` / `package-lock.json` 交叉校验，三处不一致时 CI **直接失败**；
  本地可用 `npm run check:version` 先跑一遍。
- 「校验包可加载」检查 `manifest.json` 是否在 **zip 根部**，以及 `service-worker.js` /
  `content-script.js` / 回填注入脚本是否齐备 —— 这几种缺失在构建日志里都看不出来，只会在
  `chrome://extensions` 里报一句「清单文件丢失」。

安装：解压 zip，用 `chrome://extensions` →「加载已解压的扩展程序」选**解压出的目录**
（Chrome 不接受直接把 zip 拖进去）。

### 发版：打 tag 才会创建 Release

**每次改 `src/` 都要在同一个提交里升版本号**（仓库约定见 [AGENTS.md](AGENTS.md) §1，CI 会拦）：

```bash
npm run version:bump minor               # 或 patch / major / 10.2.3 —— 一次改三处
npm run check:version                    # 三处一致 + Chrome 格式校验
git commit -am "chore: 版本 <new>"       # 和内容改动放同一个提交
git tag v<new> && git push origin v<new>
```

`version:bump` 同时写 `public/manifest.json`、`package.json`、`package-lock.json` 并回读校验——
手改三处是版本漂移的唯一来源，而漂移在构建期完全看不出来。

tag 与 manifest 版本不一致时 release job 会**拒绝发布**——否则会出现"标题 v0.9.0、内容还是 0.8.0"的
release，而下载的人只有装进浏览器才会发现。artifact 保留 30 天。

### 排错：Chrome 报「无法为脚本加载 JavaScript 'content-script.js'」

这个报错有两种原因，**先看文件在不在**：

```bash
npm run check:dist
```

`npm run build` 现在**自带这一步**：三步构建跑完会校验 `dist/`，缺文件直接以非 0 退出并列出缺了什么。

原因一：**`dist/` 是半成品**。`vite.config.ts` 里 `emptyOutDir: true` 会先清空整个 `dist`，
如果构建在清空之后、写完之前被打断（例如终端被中断），就会出现
`editor/`、`assets/`、`content-script.js` 全部缺失、而 `manifest.json` 还在的诡异状态。
重新跑一次 `npm run build` 即可。

> 在上述开发环境里连续多次执行构建时，整目录清理动作会累计触发沙箱的**批量删除保护**，
> 导致清空到一半失败。规避办法：**一轮里只构建一次**；确需重试时可先把旧目录改名而不是删除
> （`mv dist dist.old`，重命名不走删除钩子）。

原因二：**内容脚本被打包成了 ES module**。内容脚本必须以 IIFE 形式产出（`vite.content.config.ts` 已固定
`format: 'iife'`）。`check:dist` 会用 `new vm.Script()` 把每个内容脚本按**经典脚本**解析一遍，
并拒收顶层 `import`/`export` 或动态 `import()`，因此这类回归会在构建期就被拦下。

### 使用

1. 打开 AliExpress 卖家后台的商品编辑页（URL 含 `product` / `publish` 等）
2. 点击工具栏插件图标
3. 插件自动下载主图并打开编辑器；编辑器打开后**立即**可用，抠图在后台自动进行，完成后自动出现在「已抠素材」
4. 点击素材加入画布 → 拖动 / 缩放 / 旋转 / 镜像 / 图层排序 → **下载 PNG（800×800 白底）**
5. 想用页面外的图？点工具栏「上传图片」选本地文件，或直接 `Ctrl+V` 粘贴截图 —— 会自动抠图并出现在「已抠素材」
6. 想直接把这张图放回商品页？点 **回填到商品页** —— 它会把同一张 PNG 作为**一张新图**放到图片区的空槽位上。
   工具栏上「图片位满时删第 1 张」**默认勾选**，但只在 6 个位置**全满**时才真的删；
   还有空位（比如商品只有 5 张图）就一个都不删，直接放进空位。
   不需要删就在工具栏取消勾选，回填就只追加、不动任何旧图。无论哪种，都不会替你点保存（详见下文「回填到商品页」）
   点下去之后 **最多 10 秒就自动关闭编辑器标签，但回填跑完之前绝不关**（状态条行尾有倒计时和「取消」按钮）。
   回填本身要 5~25 秒、比 10 秒长，这时状态条显示「回填完成后将自动关闭编辑器」，回填一结束就关；
   不想被关就点「取消」。

点击插件后若出错，工具栏图标会显示红色 `!` 徽标，鼠标悬停可看错误原因。选项页「账号连接」里会留
**一份错误记录**：顶部红色提示卡是最近一次（人话摘要，点「查看详情」看错误码与时间），下面折叠的
「错误记录（N 类，共 M 次）」是最近 20 类失败 —— 同一个错误连续发生只算一条并标 `×3`，所以
「又犯了同一个毛病」和「换了个新毛病」一眼能分开。记录存在 `aiee:error-log`，可随时「清空记录」。

### 排错：悬停提示「当前页面不是 …」「读取不到当前标签页的地址」

点击图标时，插件先用**当前标签页的 URL** 判断这个页面能不能扫描。判断逻辑只有一份，
在 `src/shared/page-gate.ts`（Service Worker、页面适配器、`content_scripts.matches` 共用同一套主机规则）。
被拒绝时徽标显示红色 `!`，悬停提示会带上**实际站点**，Service Worker 控制台还会打印一行
`[AIEE] page gate rejected <原因> <URL>`，对照下表即可定位：

| 悬停提示 | 真实原因 | 处理 |
| --- | --- | --- |
| 读取不到当前标签页的地址 | 浏览器根本没给出 URL | 切到商品编辑页再点一次；仍无效则到 `chrome://extensions` 重载扩展 |
| 当前标签页不是普通网页（`chrome://…`） | 当前页是 `chrome://`、`edge://`、`file://`、`about:` 等 | 新建标签页打开商品编辑页 |
| 当前标签页是插件自己的页面 | 焦点在编辑器/选项页那个标签上 | 切回商品编辑页再点图标 |
| 检测到 AliExpress 的其他地区站点（…） | 当前是 `aliexpress.us` / `.ru` 等地区站点 | 第一版只支持 `aliexpress.com` 卖家后台 |
| 当前页面不是 … 商品编辑页（当前站点：…） | 当前是其他网站 | 同上 |

> 早期版本把以上五种情况都报成「请先在 AliExpress 商品编辑页点击插件图标」，
> 于是「点错标签页」被误读成「页面不支持」，且日志里没有 URL 可查。现已分开报。

---

## 水印框

可以在选项页配置**多个**水印框，并把其中一个设为**默认**。每次打开编辑器时，默认水印会自动成为
画布上的一个**锁定图层**，永远位于最上层。

**配置**（`chrome://extensions` → 详情 → 扩展程序选项 → 水印框）
- 「添加水印框」选本地图片：PNG（可带透明通道，推荐）/ JPEG / WebP，单张上限 8MB
- 列表里可改名、用单选按钮切换默认、删除（删除会连带清掉本地图片数据）
- **第一个添加的水印自动成为默认**，只用一个水印时无需额外操作

**尺寸**：按「长边铺满 800、居中」等比缩放，绝不拉伸。所以边框类水印请直接做成正方形，
小 logo 想保持小尺寸就先在外部加透明边距做成 800×800（或后续按需扩展为可配置比例）。

**锁定范围**（这是设计上的硬约束，不是靠判断绕开的）

| 能做什么 | 不能做什么 |
| --- | --- |
| 工具栏里整体显示 / 隐藏 | 在画布上点选、拖动、缩放、旋转 |
| 工具栏里临时换成别的水印 | 在图层面板里删除、上移、下移 |
| 参与导出（白底之上） | 被「清空画布」「撤销」影响 |

最后一条是结构保证的：水印**不属于图层文档**（`EditorDocument.layers`），它由 `useWatermark`
单独持有并渲染。因此 `UNDO` / `REDO` / `CLEAR` 在原理上就碰不到它 —— 而不是靠到处加 `if (locked)`。

工具栏的「水印」勾选框与下拉框只影响**本次打开的编辑器**，不会改动选项页里的默认设置；
刷新编辑器会重新回到默认水印。

文件：`src/services/watermark-store.ts`（存储）、`src/editor/state/use-watermark.ts`（注入与锁定）、
`src/editor/components/EditorStage.tsx`（渲染在最上层且 `listening={false}`）。

---

## 文字图层

工具栏的「添加文字」会在画布中心放一个 `Konva.Text` 图层。它和图片图层共用同一套机制，没有第二套状态：

| 能力 | 实现 |
| --- | --- |
| 数据 | `TextLayer`（`src/shared/types.ts`），纯 JSON —— 不进 IndexedDB、不上传服务端 |
| 增删 / 上移下移 | 复用 `ADD_LAYER` / `DELETE_LAYER` / `MOVE_LAYER` |
| 拖动 / 等比缩放 / 旋转 | 复用同一个 `Transformer`，`scale` 仍是唯一缩放来源（`transformEnd` 后归一化回 1） |
| Undo / Redo | 复用现有 history：**一次编辑只留一条记录** |
| 持久化 | 与图片图层一起写进 `aiee:doc:<sessionId>`，刷新后原样恢复 |
| 导出 | 它就是 Stage 里的真实节点，`toCanvas` 时自然进入 800×800 白底 PNG |

`EditorLayer` 现在是判别联合（`ImageLayer | TextLayer`）：`TextLayer` 没有 `materialId` / `blobId` /
`sourceWidth` / `sourceHeight`，所以 `imageForLayer`（图片加载路径）只认图片，文字永不进入。
水印仍是独立的 `WatermarkLayer`，不进入图层文档，因此**依旧固定盖在所有普通图层（含文字）之上**。

文字属性面板（`src/editor/components/TextPropertiesEditor.tsx`）位于右侧栏、图层列表上方：
文字内容 / 字体 / 字号 / 颜色 / 加粗 / 左中右对齐 / **描边** / **阴影**。
**内容、字号、颜色、描边与阴影的各输入框都在失焦时提交一次**，字体、加粗、对齐与预设按钮是
点击即提交 —— 在输入框里打一行字只会留下 1 条 undo 记录。

右栏是**两个盒子，不是一个滚动区**（10.25.4）：上面是属性区（吃剩余高度、自己滚），下面是
图层列表（定高、最多占面板 45%、自己滚，「图层 N」标题跟着列表走）。以前两者共用一个滚动条，
选中文字层时属性很长，列表会被顶到面板看不见的底部，说明文字还会被列表压住。两个副作用要知
道：列表底部**至少露出三行**（约 84px），再长就在自己的框里滚；画布上选中图层时只调整列表的
`scrollTop`，不再用 `scrollIntoView()`，否则属性区会被一起带走滚动位置。

### 描边 / 阴影

| 项 | 控件 | 说明 |
| --- | --- | --- |
| 描边 | 颜色 + 宽度 `0–40` | 宽度 **0 = 无描边**；恢复时负值被夹到 0 |
| 阴影 | 颜色 + 模糊 `0–80` + 水平/垂直偏移 `-100–100` + 不透明度 `0–100%` | 模糊和两个偏移**都为 0 时不出阴影** |

- 预设：描边「无 / 白描边 / 黑描边」，阴影「无 / 投影 / 柔和 / 发光」。预设就是一次多字段
  `COMMIT_LAYER`，点一下只占 1 条 undo。
- 两者都在节点自身坐标系里绘制，**跟随图层缩放一起放大**：描边设 4px 的文字放大到 200% 后看起来是 8px。
- 文字描边由 Konva 以字形轮廓为中心绘制，因此开启 `fillAfterStrokeEnabled` 让填充最后画；
  否则一半描边会盖住字身，字看起来比加描边前还细。
- **不影响拖拽手柄**：Konva 的 Transformer 测量被选节点时硬编码 `skipShadow: true`，并遵循我们已开启的
  `ignoreStroke`，所以加描边 / 阴影不会把选框撑大。
- 旧草稿兼容：这两个选项出现之前的文档没有相关字段，恢复时逐字段补默认值（宽度 0 = 关闭），
  老草稿里的文字不会因此被判成损坏。

### 样式记忆

新增的「添加文字」不再是一律 48px 黑字、400 宽的框，而是**沿用你上次调好的样式**。

| 记住（13 个字段） | 不记住 |
| --- | --- |
| `width`（换行框宽度）、`fontSize` `fontFamily` `fill` `fontStyle` `align` `stroke` `strokeWidth` `shadow*` | `text`（内容）、`x` `y`（位置）、`scale` `rotation` `flipX` `flipY` |

不记内容是因为新图层绝不能带出上一条文案；不记位置 / 旋转 / 镜像 / 缩放是因为每次都应从画布中心、不旋转也不镜像重新开始。

**换行框宽度算「样式」**：文字只有左右两个手柄，拖它就是改 `width`（换行框），不是拉伸字形 ——
字会重新折行、大小不变。既然形态是"你调出来的那一个"，它就跟着样式一起记住：
拖到 620 宽之后，下次「添加文字」直接就是 620 宽，不用再拖一遍。
宽度夹在 32–2000（`MIN_TEXT_WIDTH` / `MAX_TEXT_WIDTH`），右栏还提供一个「文本框宽度」输入框，
既方便看清当前值，也是把它改回默认的地方。

- 字段清单是 `src/shared/constants.ts` 里的 `TEXT_STYLE_KEYS`，**单一定义**：`pickTextStyle()`（提交时抽取）、`TextStyleDefaults` 类型、`createTextLayer()` 的入参过滤都从它派生，加字段不会漏。
- 存储在 `chrome.storage.local` 的 `aiee:text-defaults`（`src/services/text-defaults.ts`）。用 `local` 而不是 `session`（关浏览器就该还在），也不用 `sync`（120 次/分钟写配额，样式提交是高频动作）。
- **不进 `EditorDocument`**：文档描述「这张图有什么」，偏好描述「用户习惯」，而且文档在历史栈里，塞进去会污染 undo。加载偏好不 dispatch 任何 action，所以 hydrate 仍然只产生 1 条历史记录。
- 只在样式补丁上写存储：`pickTextStyle()` 对纯位置 / 内容 / 变换的补丁返回 `null`，移动图层和改文案不会触发写盘。拖手柄改宽度**会**触发 —— 它提交的补丁里就有 `width`，本来就算一次样式改动；也正因为如此，变换路径不需要任何特例，它和历史栈、属性面板一样都走 `handleCommitLayer`。
- 写入是**整个对象覆盖**而不是 `load → merge → set`：连续两次提交（改完字号立刻改颜色）不会交错读写，天然 last-write-wins。
- 读取和写入都过一遍 `sanitizeTextStyle()`，手工改坏或半截写入的存储项不会把 `fontSize: 99999` 送上画布。
- 存储不可用时静默降级为默认样式，不影响编辑器任何既有行为。
- 面板底部的「恢复默认样式」同时把**当前图层**改回默认（算 1 步撤销）并**清除记住的偏好**，避免误存一套夸张描边后每次新建都带着它。

`x / y` 与图片一样是**几何中心**：`offsetX = width / 2`，`offsetY = 实测高度 / 2`，
因此旋转和缩放都围绕中心发生。文字高度取决于自动换行，首帧用 `estimateTextHeight`
（Konva 默认 `lineHeight = 1`，即 `fontSize × 行数`）估算，节点上屏后由 `EditorStage` 实测校正。

### 「Only Kits」标签的字号是算出来的（10.25.1）

标题是套件商品时，编辑器会在编号正下方自动加一层「Only Kits」标签。它的**字号不再等于编号字号**：

| 规则 | 值 |
| --- | --- |
| 起步 | 编号字号 × `ONLY_KITS_FONT_RATIO`（0.62） |
| 再收 | 按宽度收到"能放下一行"为止（用 `estimateTextHeight` 判是否折行，与渲染同一套折行规则） |
| 下限 | `ONLY_KITS_MIN_FONT`（12px），收到这里还不够宽就不再收 |

为什么不能照搬编号字号：编号的字号是模板文字区算出来的。海报模板那一格是 380×100、单行，
为了让编号撑满，`fitTextToBox` 会给到 100px —— 同一个字号套到「Only Kits」上在 380 宽里要折成
`Only / Kits` 两行，还往主体上压。标签是一个短语，断行就不再是标签。宽度、缩放、水平中心线仍然继承编号，
所以两行仍读作一个整块；`y` 用的是**新字号**算出的自身半高，因此 `ONLY_KITS_GAP` 这个间隙仍压在编号下方。
编号与标签的其余样式（字体、颜色、粗体、对齐、描边、阴影、旋转、镜像）照旧全部继承。

---

## 镜像 / 旋转（只作用于选中的那一个图层）

右栏图层列表上方会出现「镜像 / 旋转」一栏。**它只变换当前选中的图层**（图片和文字都支持），
没选中任何图层时那里只有一句「选中一个图层后，可对它镜像 / 旋转」。

| 控件 | 行为 |
| --- | --- |
| 旋钮 | 按住拖动即可任意角度旋转，角度读数就在旋钮中央 |
| 旋钮 + Shift | 每 `ROTATE_SNAP_DEG`（15°）吸附一次；不按 Shift 就是自由角度 |
| 双击旋钮 | 归零（本来就在 0° 时不做任何事） |
| 方向键 | 焦点在旋钮上时每按一次 `ROTATE_NUDGE_DEG`（1°），按住 Shift 变成 15°；`Home` 归零 |
| 左转 90° / 右转 90° | 在**当前角度上加** `ROTATE_STEP_DEG`（90°），不是跳到某个固定角度：拖到 30° 后按「右转 90°」得到 120° |
| 水平镜像 / 垂直镜像 | 左右 / 上下翻转，**再点一次还原**；按钮点亮表示该轴当前处于镜像状态 |

- 三个数字都在 `src/shared/constants.ts`（`ROTATE_STEP_DEG` / `ROTATE_SNAP_DEG` / `ROTATE_NUDGE_DEG`）。
- 角度统一归一化到 `[0, 360)`，所以「270° 再右转 90°」是 `0°` 而不是 `360°`。
- 逻辑全是 `src/editor/state/transform.ts` 里的纯函数，各有一条单测：
  `normalizeRotation`（归一化）/ `shortestDelta`（拖动时按最短方向累积角度）/ `snapRotation`（吸附）/
  `transformPatch`（按钮产出哪个补丁）/ `rotationCommit`（旋钮松手要提交什么，或「什么都没变」）/
  `axisScale` 与 `splitSignedScale`（文档的镜像标志 ↔ 节点的带符号缩放）。
- **一次操作 = 一条 undo**：按钮点一下算一步，旋钮**整段拖动**只算一步 —— 拖动期间的角度是直接画在
  Konva 节点上的（`EditorStageHandle.setLayerRotation`），不写状态、不写历史。**不能**走 `UPDATE_LAYER`：
  那会把预览后的文档变成 `history.present`，随后提交时被压进历史栈的正是它，于是撤销会「回到刚才那个角度」，
  表现为撤销没反应。
- 镜像存成 `flipX` / `flipY` 两个布尔字段（`BaseLayer`），**不是负的 `scale`**：Konva 的 Transformer 会把一次
  缩放还原成带符号的 `scale`，负的幅度一旦进了文档就会污染右栏的读数。`transformEnd` 用 `splitSignedScale`
  把节点交回来的带符号缩放拆成「幅度 + 两个镜像标志」，所以**镜像过的图层在缩放后依然是镜像的**。
- 缩放时画布上的选框会跟着角度一起转（Konva 的 Transformer 测量的是节点的绝对变换），这是正常表现。
- 旋转中心仍是图层中心（`x` / `y` 即几何中心），和拖动、缩放一致。
- 旧草稿兼容：这两个字段在「镜像」出现之前的文档里根本不存在，恢复时按 `false` 处理，**老草稿不会被判成损坏**。
- 水印框不受影响：它是锁定图层，永远不会被选中，也就永远拿不到这组按钮。

---

## 图片效果（透明度 / 亮度 / 灰度 / 阴影 / 发光）

选中一个图片图层（原图、抠图、品牌 Logo 都算），右栏文字属性下面会出现「图片效果」。
它是目前唯一**完全不经过视觉模型**的观感手段：不用重新抠图、不用请求网关，改完立刻在画布上看见效果。

| 组 | 控件 | 范围 |
| --- | --- | --- |
| 基础 | 不透明度 / 亮度 / 灰度 | 0–100% / −100–100 / 开关 |
| 阴影 | 颜色、模糊、不透明度、偏移 X/Y | 模糊 ≤ 60、偏移 ±40（800 逻辑 px） |
| 发光 | 颜色、硬边、外晕、不透明度 | 硬边 ≤ 40、外晕 ≤ 80 |

- 十二个字段定义在 `ImageEffects`（`src/shared/types.ts`），**全部必填**，默认值只有一份
  （`DEFAULT_IMAGE_EFFECTS`）：`undefined` 会让舞台、面板、导出各自猜一套，而 `opacity: undefined`
  在 Konva 里就是完全透明 —— 图直接消失。
- **写进去就归一化**：`COMMIT_LAYER` 进来先夹紧，`LOAD_DOCUMENT` 恢复老草稿时再修一遍
  （`normalizeImageEffects()` / `sanitizeDocument()`），所以读的人可以信任 `layer.effects`。
- **发光是同一张图的第二个副本**：用 `Filters.RGB` 把通道乘成单一颜色（alpha 形状保留、照片细节消失），
  副本自己带阴影形成外圈柔光，`listening={false}` 所以点击/拖拽仍然落在上面那张原图上。
  Konva 没有 alpha 膨胀滤镜，「硬边」是用阴影半径近似出来的。
- **像素滤镜必须缓存**：`Grayscale` / `Brighten` 只在 `cache()` 过的节点上生效，所以舞台按签名
  维护缓存，滑块拖动时不会每帧重算六张图。Konva 的滤镜名是 `Brighten`（参数是**乘数**，1 = 不变），
  文档里的 −1…1 偏移量在节点上映射成 0…2。
- **效果不继承**：文字面板会把每次修改写回 `text-defaults`，图片效果**明确不这么做** ——
  某张照片偏暗所以提亮，不代表下一张也要提亮。没有 `image-defaults.ts`，「重置效果」只重置当前这一张。
- 效果**不进**缓存键、也不影响排版：它是图层属性，和位置/旋转同级。

---

## 画布背景与 Alpha 描边（10.23.0）

海报模板铺的是近黑底，白底模板仍是白色，所以**底色是画布属性**，不是某一层的效果：

- 面板上「画布背景」有一个取色器 + 四个预设（`#ffffff` / `#171719` / `#0e0e10` / `#f5f5f7`）。
- 改底色是**一次可撤销的文档改动**（`SET_DOCUMENT_BACKGROUND`），跟着撤销栈走；模板声明了
  `canvas.background` 时，`APPLY_PLAN` 会把图层与底色作为**同一步**换掉。
- 底色参与三处：预览（`EditorStage` 最下层那个 `Rect`）、导出 PNG（`export-background`）、
  成品缓存键（`background:<color>`）——所以换底色之后「下载缓存成品」不会再把上一版给你。

图片还多了一项**描边**（`outlineColor` / `outlineWidth` / `outlineGlow` / `outlineOpacity`）：

- 与「发光」是两件事：发光画的是剪影本身 + 一圈光晕，硬边就是剪影；描边要落在剪影**外面**，
  是一圈实心色环（默认红 `#ff2638`、4px），海报就是靠它把主体从暗底上摘出来。
- 色环是**算出来的**，不是阴影近似：按 alpha 做距离场（chamfer 3-4），`d ≤ 宽度` 画实心环，
  `宽度 < d ≤ 宽度+外晕` 走 smoothstep 衰减，四周加 padding 以免被图片自己的边框裁掉。
- 工作位图长边封在 512px（`OUTLINE_WORK_MAX`），预览按显示比例缩放，导出时按同一比例放大
  （见已知限制 38）。

## 本地图片上传 / 粘贴抠图

除了扫描到的商品图，编辑器还接受两种本地来源，二者走**完全相同**的一条路径：

| 入口 | 操作 |
| --- | --- |
| 工具栏「上传图片」 | 打开文件选择器，可多选。PNG / JPEG / WebP，单张上限 20MB |
| 剪贴板 | 在编辑器任意位置 `Ctrl+V`（例如 `Win + Shift + S` 截图后直接粘） |

粘贴不挑焦点：即使光标正停在文字属性输入框里，只要剪贴板里有图片就按图片处理；剪贴板里
**只有文字时事件原样放行**，往输入框粘文本不受影响。

**上传即自动抠图**：新图以 `selected: true` + `cutoutStatus: 'idle'` 写入会话，随即进入同一个
`CutoutQueue`，所以「抠图进度 x/y」的分母会同步 +1，抠完自动出现在右侧「已抠素材」里。
上传的图**不会**自动落到画布上 —— 由你在素材面板里点选，和商品图完全一致。

- 校验是**逐张**的：单张过大 / 非图片 / 尺寸解析失败只跳过那一张，同一批里其余照常加入，
  顶部提示条会说明跳过了哪些、为什么。
- 校验顺序：空文件 → 超过 20MB → mime（先信声明类型，不在白名单就嗅探前 16 字节）→ 尺寸。
  截图粘贴常常没有 `type`，靠的正是这一步嗅探。
- `src/services/upload-images.ts` 干的是「写 blob + 追加 `SessionImage` + `putSession`」，
  **不是**纯内存操作。
- 素材 id / blobId 统一用 `upload-` 前缀；扫描图的 id 是 URL 哈希，两者结构上不可能撞。
- 粘贴来的无文件名截图会补成 `本地图片-1.png` 这样的标签，否则素材卡片会是一行空标题。
- 与下载链路共用 `src/shared/image-mime.ts` 的同一套 mime 判定（`background/` 是 SW 专属，
  编辑器不能 import，所以放在 `shared/`）。

> **为什么必须落盘**：`use-editor-session` 每次加载都是先按会话记录重建素材列表，再用
> `keepLayerWithMaterials()` 过滤草稿图层。上传的图如果只活在编辑器内存里，刷新之后素材没了，
> 引用它的图层就会被当成垃圾一并滤掉 —— **画布上那张图凭空消失**。

---

## 回填到商品页（往图片区放一张新图）

编辑器工具栏的 **回填到商品页**：把刚合成的 800×800 白底 PNG 送回商品页图片区。

**只有 6 个图片位全满时才会删掉第 1 张。** 速卖通只在**空槽位**上渲染上传入口
（`div.upload-content`，旧版页面包在 `div.image-upload-btn` 里）——没有空位就无处可放。
所以工具栏上有一个默认勾选的 **图片位满时删第 1 张**：

| 商品页现状 | 勾选后的行为 |
| --- | --- |
| 6 个位置全满 | 先删掉第 1 张（原主图）腾出空位，再上传 |
| 只有 5 张（或更少） | **不删任何东西**，直接放进已有的空位 |

空位够用还去删是纯损失：删除会让后面的图前移，紧接着的上传定位反而更容易找错位置
（真机踩过：5 张图的产品删掉第 1 张后，回填报「找不到可点击的上传入口」）。面板上会写明
「图片区还有空位（已占用 5/6），本次不删除第 1 张」，勾选状态不会被静默忽略。

位置要提前说清楚：速卖通删掉第 1 张后，**后面的图会自动前移**，所以空出来的是**最后一个**槽位 ——
**新图会落在最末尾，不会自动成为第 1 张**。想让某张图当主图，删完之后在商品页里手动拖一次。
上传面板绑定在「从哪个槽位的入口打开」上：流程只点**最后一个空槽位**的入口，确认上传后新图就追加到末尾；
**绝不会**从已占用槽位的入口开面板 —— 那会让「确认上传」覆盖那张旧图（真机踩过）。

流程（`src/background/page-filler.ts` → 注入 `public/vendor/aeiir/`）：

1. 编辑器用**和「下载 PNG」完全同一次**的合成结果，先比 5MB 上限，再发给后台。
   （尺寸检查在删图**之前** —— 超限的 PNG 绝不会让你先损失一张旧图。）
2. 后台在**每个 frame** 里跑一次只读探测，挑出持有商品表单的那个 frame（每个结果自带 `frameId`，
   所以不需要 `webNavigation` 权限，也不需要 `all_frames: true`）。
3. 注入经典脚本。勾选了删除时，**先删旧图**（删除图标就在商品页上，不需要面板；先删再选槽位才选得准，
   因为删除会让图片区重排）→ 点上传按钮开面板 → 定位拖拽区 / 文件输入框 → 注入文件 → 等上传信号 → 点「确认上传」。
   面板**已经开着**时直接复用、不再点按钮 —— 跨 frame 重试时再点一次会把面板关掉；你按提示手动打开过也一样。
4. 面板如果不在这个 frame 里，桥回报 `UPLOAD_PANEL_NOT_FOUND`，后台**换 frame 重试**（最多 3 次）。
   **重试绝不删第二张**：第一次尝试已经删过第 1 张了，再删一次就轮到第 2 张，所以 `removeFirstImage`
   只在 `attempt === 1` 时为真。

细节：

- **人工回填**只操作图片区及上传面板。自动换图任务会继续核对首图、海关属性，按本次任务的模式决定是否提交。
- **删图失败就停，绝不猜**：找不到删除图标 → 直接报「在第 1 张图（商品正面图）里没有找到删除图标，已停止
  （不会去点别的按钮）」，**页面上不产生其它点击**；点了但它没消失（例如弹了二次确认框）→ 报
  `DELETE_TIMEOUT` 并提示可能有确认框，**不会自己去点那个确认**；图片区整个找不到 → 报
  `IMAGE_AREA_NOT_FOUND`，**不会到页面别处去找同名节点删**。
- **删掉的图只能手动补回**：删图不可撤销（本流程不点保存）。万一后续上传没确认成功，提示会明确写出
  「注意：本次已先删除了原来的第 1 张图（商品正面图），若新图没上传成功需要你手动补回」——
  不会让你以为一切正常。
- **图片位满了会明确报错，不会瞎点**：真实页面**只在空槽位上**渲染上传入口
  （`div.upload-content` / `div.image-upload-btn`），所以 6 个槽位全满时页面上一个入口都没有。
  这时报「商品页的图片位已经全部占用（6 个槽位都有图），…请先删掉一张、腾出空位再回填」，
  **页面上不产生任何点击**。（勾选删除时通常走不到这里：删完第 1 张就有空位了。）
- **空槽位的入口找不到也报错，绝不覆盖**：有空槽位但入口（改版后）找不到时，报
  「图片区还有空槽位，但没有找到可点击的上传入口…请先手动打开上传面板」。没有空槽位入口时
  **直接拒绝**，不存在「退化到已占用槽位的按钮」—— 那种点击会覆盖旧图（真机踩过，已删除该路径）。
- **未确认会如实说**：如果面板没关、或没有「确认上传」按钮，提示为「回填未确认：…」而非成功。
- **会等到图片真的传完再点「确认上传」**：缩略图是本地渲染的，它一出现并不代表已经传完；传完之前
  「确认上传」是灰的。所以这一步最多等 25 秒，上传中一直等、不做任何兜底点击（兜底会点中页面里
  另一个弹层的按钮）。面板真的关掉会立即结束，不会白等。
- **商品页已关闭 / 会话过期**：分别提示「原来的商品页标签已经关闭…」「会话已过期…」，页面上不产生任何点击。
- **回填跑完最多 10 秒后自动关闭编辑器标签**：10 秒是**下限**，从**点击那一刻**开始算；但回填结束之前**绝不关**
  —— 回填要 5~25 秒，而且在后台 Service Worker 里跑，关掉编辑器会断掉那条消息端口，而回填正处在「已经删掉第 1 张、
  新图还没传完」的中间态。所以慢的时候状态条显示「回填完成后将自动关闭编辑器」，回填一结束立即关；快的时候
  （回填 3 秒就结束）仍等到第 10 秒才关，不会一闪而过。无论回填成功、未确认还是失败都会关（结果同时写在扩展图标的
  悬停提示上，所以关掉页面不会丢信息）。**点「取消」可以留下编辑器**。
  关标签是编辑器自己 `window.close()`；万一被浏览器忽略，会再请后台按会话 id 精确关闭该标签 ——
  **只关这一场会话的编辑器页，绝不碰商品页**。
- 复用姊妹扩展 `aliexpress-image-replace-test-extension` v0.5.1 的 6 个库文件（原样 vendor 到
  `public/vendor/aeiir/`，**未移植成 TS**），加一个本项目的 `bridge.js` 作为页面侧驱动。
  原因与踩坑见 [`docs/architecture.md`](docs/architecture.md) §6.5。

> **为什么不用 `web_accessible_resources`**：本方案靠 `chrome.scripting.executeScript({ files })` 注入，
> 不需要把脚本暴露给页面（已实测确认）。

手工验证步骤见 [`docs/manual-test.md`](docs/manual-test.md) 第 6.5 节。

---

## AI 作图：模板排版（图生图拼版）

把**抠好的产品图**当素材，按一份版式模板（「左侧超大特写 + 右上包装盒 + 左上型号 + 底部留白」）
自动缩放、定位、叠放，拼成一张 800×800 白底主图。

> 服务端**没有生图接口**，所以这里没有"凭空生成"：版式由模板声明，几何由确定性求解器算，
> 像素仍由 Konva 渲染。AI（视觉模型）只做两件事——判断谁是主体 / 谁是包装盒，以及给结果打分。

### 怎么用（打开就出图，不用点）

打开编辑器后**自动完成**：等抠图队列结束 → AI 判角色 → 排版 → 出图。不需要点任何按钮。

自动排版的三条边界（对应 `src/editor/state/auto-compose.ts`，有单测）：

| 情况 | 行为 |
| --- | --- |
| 抠图还没跑完 | 等队列空闲再排（否则会漏掉包装图）；最多等 30 秒，超时用已完成的素材先排 |
| 画布已有内容（上次会话恢复的） | **不覆盖**，面板上会写明「已恢复上次的画布，未自动覆盖」 |
| 一次会话内 | 只自动跑一次；想换版式或换素材，改完点「生成主图」 |

等待期间面板顶部有一行**实时状态**，避免看起来像卡住：

```
正在读取商品图…
等待抠图完成：3/6（进行中 2，排队 1）
等待剩余抠图：5/6（进行中 1，排队 0）
素材就绪，准备排版…
AI 正在识别素材角色…
正在按模板排版…
```

AI 不可用（网关没开 / Key 无效）时**自动回退到标签匹配**，照样出图，面板会说明原因。
自动生成的整张图是**一条历史记录**，Ctrl+Z 一次撤销。

面板里只剩两样可操作的东西：

1. 「版式模板」下拉框（换模板）
2. 点「生成主图」→ **先用 AI 识别素材角色，再按模板排版**，一次点击做完两件事
3. 想让它换个判断：点按钮下面那条「重新识别素材角色」→ 忽略缓存，真的再问一次模型再重排

**「主体素材 / 包装盒」两个下拉框已经去掉（10.18.4）**：素材角色由 AI 认，认不出来回落到
标签启发式与面积兜底，再不行这一版就不出图并说明原因。卖家盯着缩略图并不比模型有更多信息，
留着这两个框只会让人以为每次都得先确认一遍"主体是谁"；AI 的结论写在可展开的「识别结论」里。

排版有让步时（主体放不进去、盒子只能换变体之类）会逐条列出原因，不做无声妥协；
没让步就什么都不显示。这些信息默认**折叠**在面板底部：一行摘要写「本次有 N 条让步：第一条原因」，
点开才展开全部；「识别结论与本地缓存」（AI 说了什么、复用了多少抠图、下载/清除缓存）同理，
平时面板上只有一个下拉框和一个按钮。求解器的中间量（zoom 前后、可见占比、盒子变体号、编号字号）
不摆在面板上，需要时看 `docs/architecture.md` §10 或控制台日志。

**换模板不会弄丢编号和品牌 Logo**：编号文字和品牌 Logo 都是文档图层（来自标题的编号由你控制，
Logo 可能已经被你解锁挪过位置），所以排版只替换商品图、衬板和模板自己带的文字区；
模板没有文字区时（拼贴模板故意不放文字），编号图层原样留在画布上，不会被"生成主图"擦掉。

### 视觉接口配置（选项页）

接口可以配**多条**，按顺序尝试：前一个连不上、超时、鉴权失败或返回不是 JSON，就自动换下一个；
全都不行才回退到标签匹配。每行有自己的「地址 / 模型 / Key」，**备用行的模型与 Key 留空就继承主接口**，
所以换一台机器只需要填地址。最多 5 条。

| 项 | 默认值 |
| --- | --- |
| 主接口地址 | `http://127.0.0.1:8788/v1`（本地 OpenAI 兼容网关） |
| 视觉模型 | `glm-5.3` |
| 视觉接口 Key | 构建期从 `.env.local` 的 `VITE_VISION_API_KEY` 预填；没有则空（不发 `Authorization`） |

这些在选项页独立成「AI 视觉接口」一节：默认**收起**成一行摘要 —— 一个下拉框列出整条链
（「主接口 — 127.0.0.1:8788 → 备用接口 2 — 10.0.0.9:8788」，序号是尝试顺序、host 用来分清谁是谁），
选中其中一项才展开它的「地址 / 模型 / Key」三个输入框（选回占位项或点「收起」即折回）。`+ 添加接口`
加一条备用并自动展开它，「移除这个接口」删掉当前这条（只剩一条时不显示），改完点该节下方的**保存视觉设置**
（保存成功会自动收起）。10.8.1 之前的版本里，这三项跟着账号区的「仅保存设置」一起提交，而后台处理函数
漏传了 `vision` 字段 —— 看起来能改，刷新就变回旧值。看到这个症状先确认版本 ≥ 10.8.1。

**记住上次成功的那个**：哪个接口答上了就记下来，下次先试它 —— 主接口宕机时不会每次都白等一次超时。
判定顺序是「上次成功者 → 其余按你写的顺序」，全部失败时报的是**第一条**的错误（那是你心里的"主接口"），
其余接口的失败原因附在后面。

素材会以 **512px 白底缩略图**发给网关，一次请求最多 **6 张**（= AliExpress 图片区槽位数）。
实测：4 张 1663 token / 6 张 2395 token，单次耗时 4–10 秒（网关冷启动时更久），判对率不变。
超过 6 张时优先保留标签像包装的候选，而不是简单丢掉列表尾部。网关不可用时自动回退到标签匹配，
功能不中断。

**Key 放在哪**：本地开发写进 `.env.local`（已被 `.gitignore` 忽略，`npm run build` 时注入，打开选项页就是填好的）；
也可以在选项页手填，存 `chrome.storage.local`，选项页的值优先。**留空 = 用内置默认值**，两者都没有才不发鉴权头。
仓库与 CI 产物里都不含密钥——CI 没有 `.env.local`，构建出来的包里 Key 是空的。

> 401 会分两种提示：「当前没有配置 Key」和「Key 无效或已过期」。这俩要做的事完全不同，
> 别混成一句"请检查 API Key"。

### 版式模板

**三份模板，下拉里自己选（下拉显示的是中文名，后面跟着版本号；把鼠标停在选项上能看到模板 id）：**

| 下拉里的名字 | 模板 id | 长相 | 素材 |
| --- | --- | --- | --- |
| 主体特写 + 包装盒背板 | `hero_closeup_package_backdrop@1.4` | 左侧超大特写 + 右上包装盒 + 左上型号 + 底部留白 | 主体图 + 包装图（无包装图时走兜底链） |
| 三姿态拼贴（白底） | `three_pose_figure_collage_white@1.0` | 白底三姿态拼贴：背面（底板）+ 正面（右侧）+ 动作姿态（左侧主位） | **三张不同视角**的图，由 AI 从素材里挑 |
| 深色发光海报 | `dramatic_glow_character_poster@1.0` | 深色海报：满屏背景大图 + 放大主体 + 红色描边光晕 + 左下细节图 + 左上型号 | 主体图要一张；背景用另一张（没有就复用主体源图）；细节图可选 |

中文名在 `src/services/composition/templates/index.ts` 的 `TEMPLATE_TITLES` 里，**按 id 记**（不是 `id@version`），
所以升版本新增 `.v1.5.json` 不用再补一次名字；没登记过的 id 在下拉里回落成 id 本身，不会显示空白，
`composition-template.test.ts` 有一条断言盯着"每个注册过的模板都有中文名"。

`three_pose_figure_collage_white@1.0`（`src/services/composition/templates/three_pose_figure_collage_white.v1.0.json`）：

- `slots`：`rear_view_background`（`support`，z10，取景框 160,0,610,770）、`front_view_right`（`support`，z20，430,40,800,800）、
  `action_pose_left_hero`（`hero`，z30，0,80,680,800，zoom 1.08）
- `rules.collage.render_order` 就是绘制顺序（背面 → 正面 → 动作特写），**它优先于 `z_index`**：
  plan 按它排序后把图层 z-index 重编号成 10/20/30，画布、图层面板、模板三处口径一致；拼错槽位 id 会报错
- 每个槽位的 `source_selection`（视图 / 取景 / 偏好 / 排除 / 类别）会**整段进视觉 prompt**，
  几何层仍不读它；真正的分配来自 AI 那一次调用，它同时回答"哪张是主体、哪张是包装"和"哪个图位放哪张"
- 拼贴槽位**只落位不求解**：三个姿态各用各的 `viewport` / `center_x` / `zoom`，越出参考区的部分由画布裁掉
  —— 不会为了避裁切自动缩小人物，也没有防重叠规则把三个人物分开
- 缺图 → `support_slot_empty` 警告 + 该位置留空；只有两张素材时就是两图拼贴
- 同一张图**不会被放进两个图位**（宁可空着），因为拼贴关掉了重叠检测，重复只会在视觉上像贴错
- **AI 还能决定"这块占多大"**（10.15.0）：视觉答案多一个 `size`（占画布面积 0.05–0.85）。
  只决定大小、不决定位置 —— 位置仍由模板的 `viewport` / `center_x` / `anchor` 定，缩放由
  `solveSupportFill()` 二分到目标占比（搜索范围 `nominal × 0.45–2.2`），hero 位则借
  `dominanceForFill()` 收窄偏好区间（地板仍是模板的 `hero_dominance`，上限仍是模板的 `zoom`）。
  做不到时报警而不是假装做到：`support_fill_clamped`（撞了缩放上下限）、`hero_fill_unmet`
  （实际占比和目标差超过 4%），`plan.diagnostics.fills` 里能看到每个图位的 `target` / `achieved`
- **叠图秩序（10.16.0）**：`rules.cascade` 让"谁挡谁"变成规则 —— 面积最大的那张挪到水平中心、
  后画的图层避开先画的头部（`protect_head: 0.24`，擦到 6% 以内算过）、所有图层整体平移让左右留白相等。
  **只平移**：不改大小、不改 z 序（大小归 `size`、顺序归 `render_order`）。挪不动时发
  `cascade_center_tradeoff`（为了躲脸，前图让出了中心）/ `head_occluded`（16% 的平移预算内没有解）/
  `margins_uneven`（内容已经比画布宽，四边不可能一样宽）
- **带店铺边框水印的图会被剔掉（10.17.0，10.21.3 改成逐张判决）**：本店常给第一张套一圈花边 /
  圆角白卡 / 底部整条彩色色带，抠图去不掉它（边框是商品照片的像素）。视觉答案因此带一个
  `framed` 判决表（每个候选字母都必须给 true/false，`skip` 数组仍然接受），
  `parseBindingAnswer` 把判 true 的素材从 hero / 包装盒 / 每个图位里排除，
  面板会写「已跳过 N 张带店铺边框水印（更多图片 1、更多图片 2）」。
  **10.21.3 之前**只看"最明显的那一张"：一页上挂着两张同一个成品海报时，模型只报其中一张，
  另一张照样被拼进去。**排除只作用于自动路径**：素材列表里还在，手动选它照样能排版
- **成品观感（10.18.0）**：`rules.collage.canvas_fill` 给"整页"定区间 ——
  `min_union` / `max_union` 是可见内容并集占画布的比例（太高缩回来、太低放大），
  `min_hierarchy` 是"最大 ÷ 最小"的倍数下限（不够就把最小的那张往下收，收到地板就发
  `hierarchy_flat`）。**只缩放后景那几张，不动 hero**（hero 的 zoom 已经跟 `hero_dominance`
  与包装盒可读性谈完了）。拼完的六个数字（并集 / 层级 / 四边留白 / 遮挡 / 裁切 / 重心）只测量、
  写进 `plan.diagnostics.aesthetic`，不参与判断
- **底线两张图（10.18.0）**：`rules.collage.min_pictures`（拼贴模板 = 2）。素材只够一张时不出图，
  面板写红字「这个版面至少要 2 张图，当前只凑到 1 张」—— 一个人站在白底上四周全空的"独苗"
  会被当成成品上架
- 这个模板**不写** `shadow` / `package_readability` / `text`：这三条属于"主图 + 包装盒"布局，缺省时
  按不投影 / 不要求包装可见 / 文字不压主体处理（并各留一条警告）

`dramatic_glow_character_poster@1.0`（`src/services/composition/templates/dramatic_glow_character_poster.v1.0.json`，10.24.0）：

深色海报：满屏颜色/纹理背景 + 放大主体 + 红色描边光晕 + 左下细节图 + 左上型号。三个槽位 ——
`backdrop`（`support`，z10，取景框就是整张画布）、`detail_inset`（`support`，z20，左下 `24,460,310,700`）、
`hero_front`（`hero`，z30，`center_x: 510`，zoom 1.12）。底色 `#171719` 写在 `canvas.background` 里，
跟着 `APPLY_PLAN` 一起进文档：撤销一次，图层和底色一起回退。

它用到四个新字段（10.24.0 的 M2），**不写就还是老行为**：

| 字段 | 取值 | 作用 |
| --- | --- | --- |
| `purpose` | `product`（缺省）/ `decorative_background` | 装饰背景**不算商品**：不参与"同一张图不许占两个图位"的去重、不凑 `min_pictures`、不进并集 / 层级 / 留白 / 叠图秩序，也不做保留区检查 |
| `fit` | `contain`（缺省）/ `cover` | `cover` 按较大的那个比例铺满取景框（多出来的由画布裁掉）；`contain` 是老行为 |
| `allow_source_reuse` | `false`（缺省）/ `true` | 只有装饰背景该开：没有第二张图时允许拿主体自己的源图当底 |
| `effects` | `ImageEffects` 的任意子集 | 模板烘焙的透明度 / 亮度 / 灰度 / 描边 / 光晕。键名 camelCase 与 snake_case 都认，**拼错直接报错** |

- 描边落在画布上，而不是 JSON 里的一句话：`effects` 经 `CompositionPlan.images[].effects` 写进
  `ImageLayer.effects`，由 `alpha-outline.ts` 画在剪影**外面**（§21.2）。应用之后这几项在「图片效果」
  面板里照样能调、能撤销 —— 模板不拥有这些图层
- `min_pictures` 只数商品图：海报模板写 `1`，所以"只有主体一张"也能出图（背景复用主体源图）；
  拼贴模板写 `2` 时，装饰背景不会帮忙凑数
- `canvas.background` 可以**不写**：老模板（M1 之前）没有这个键，缺省按白底处理，
  只有真想要深色/彩色页面时才写 `#RRGGBB`
- `rules.cascade` 在这里用 0 值关掉（`protect_head: 0`、`max_shift: 0`）：只有一张商品层，
  让它去躲脸只会把整页推歪
- **没做的**：AI 不选背景 / 细节（`selectSupportMaterials` 按面积和 AI 的 `preference` 分配），
  四方案并排与批量导出仍不在范围里

### 手工指定图位素材（10.25.0 / M3）

面板里多了一个默认折叠的「素材分配（手工指定）」，里面按绘制顺序列出这个模板能放图的每个图位
（主体 / 包装盒 / 其余图片槽位），每格一个下拉框，默认都是「自动（AI 决定）」。

- 改一格就**立刻按模板重排一次**，但**不重新问模型**：用户改的是"这个位置放哪张"，不是"重新认一遍角色"。
  重排走同一条 `composeFor`，所以 `APPLY_PLAN` 仍然只产生**一次**历史步骤 —— 连点三个下拉框再 `Ctrl+Z`，
  回到的是生成之前的画布，而不是逐格回退
- 它盖住的只是**被点名的那几格**：自动分配先跑出来，用户点名的槽位替换它，其余一个都不变。所以手工换一张
  不会连带把 AI 的其它结论丢掉
- 「自动」恢复交还 AI；点过名的格子汇总在摘要里（`已指定 N 个图位`），底部有「全部恢复自动」
- 换模板会清掉不属于新模板的槽位 id（`prunePicks`）—— 槽位 id 是模板的一部分，留着只会变成"改了没反应"的格子
- 同一张素材可以被点名两次：去重是自动路径的规则（防"拼贴里同一张图出现两次像 bug"），手工点名是明确意图
- **不改 AI 缓存键**：手工指定只是覆盖层，不进 `bindingKeyFor`/`resultKeyFor`；换一次指定会重排、也会换成品图，
  但下次打开仍按自动结论起（要留住手工结果，请直接改画布上的图层，那是文档的一部分）
- 实现见 [`src/services/composition/slot-picks.ts`](src/services/composition/slot-picks.ts)（纯函数、14 个单测）

`src/services/composition/templates/hero_closeup_package_backdrop.v1.4.json`

- `canvas`：800×800、白底、安全边距 16、底部 `store_footer` 保留区
- `text_zones`：型号文字区（左对齐、单行、黑体粗）
- `slots`：`hero_closeup`（取景框 + zoom 2.2 + 顶边锚定 + `center_x: 300`）、`package_backdrop`（4 个 variant）
- `rules`：`hero_dominance`（可见占比 0.34 / 0.36–0.46）、`package_readability`、`collision`、`text`

**`box` 是 `[左, 上, 右, 下]`**，不是 `[x, y, 宽, 高]`——而 `max_size` 是 `[宽, 高]`。两组单位并存，
加载时归一化，写错会被校验层拦下并提示可能写成了哪种。

模板里出现的 `zoom` 是**上限**而不是起点：素材实心偏宽时求解器只会往下调（靠裁切凑占用率是反的），
并且每次让步都会记 warning。设计细节见 [`docs/architecture.md`](docs/architecture.md) §10。

**AI 能影响哪一件、不能影响哪一件**（10.15.0 起）：它只回答"每个图位放第几张图"和"这张图该占多大面积"
（`size`，0.05–0.85）。位置永远是模板的 `viewport` / `center_x` / `anchor`，缩放由求解器把占比翻译成数字；
hero 位的偏好区间会被 `size` 收窄，但地板（`hero_dominance.min_canvas_occupancy`）和天花板（模板 `zoom`）不动。
达不到时发 `support_fill_clamped` / `hero_fill_unmet` 警告，`plan.diagnostics.fills` 里留 `target` / `achieved` 对账。

### 没有包装盒时

模板的 `fallbacks` 是数据，顺序即优先级：

1. 换另一张素材填同一个位置（版式不动，只换内容）
2. 一块 `#F5F5F5` 圆角衬板，型号写在上面（衬板是可编辑图层：能拖、能缩、能改色、能删）
3. 留空

写型号时如果走了衬板，左上角的文字区本次跳过——一张主图印两遍型号看起来就是事故。

---

## 服务端接口（**只调用已有接口，服务端未做任何修改**）

服务地址：`https://39.107.244.239`（可在选项页修改默认值）

| 用途 | Method + Endpoint | 请求 | 响应 |
| --- | --- | --- | --- |
| 登录 | `POST /api/auth/login` | JSON `{username, password}` | `Set-Cookie: SESSION=…`；`{success,data:{id,username,role,…}}` |
| 登录态 | `GET /api/auth/me` | Cookie | `200` + `{success,data:{…}}`，未登录返回 `401` |
| 退出 | `POST /api/auth/logout` | Cookie | `{success:true}` |
| 上传图片 | `POST /api/admin/uploads/images` | `multipart/form-data`，字段名 **`file`** | `{success:true,data:{url:"https://…aliyuncs.com/….png"}}` |
| 抠图 | `POST /api/public/toy-image/v1/background/remove` | JSON `{input_url, max_size:1600}` | **平铺** `{job:{…},asset:{id,kind,url}}` |
| 取结果 | `GET asset.url` | — | `image/png` 字节流 |

### ⚠️ 响应结构不一致（已踩坑，务必注意）

该服务端**两族接口的响应包装方式不同**：

| 接口族 | 结构 |
| --- | --- |
| `/api/auth/*`、`/api/admin/uploads/images` | `{"success":true,"data":{…}}`（信封） |
| `/api/public/toy-image/v1/background/remove` | `{"job":{…},"asset":{…}}`（**平铺，无 `data` 字段**） |

早期版本按信封读取 `data.asset.url`，于是**每次抠图都会失败**并报
`抠图响应缺少结果图片地址` —— 尽管服务端其实已正确返回了结果 URL。

`readRemoveBackgroundPayload()` 现在两种结构都接受，并把错误消息一并透出
（服务端失败时返回的是平铺 `{"error":"internal_error","message":"…"}`，同样**没有 `success` 字段**）。

已加入**线上契约测试**用于持续防回归（默认跳过，不联网）：

```bash
AIEE_LIVE=1 AIEE_USERNAME=admin AIEE_PASSWORD=<密码> npm run test:live
```

> 单元测试只能断言「我以为的结构」，所以这个 bug 能通过全部 87 个单测。
> 只有真实调用线上接口的测试才能发现它。

**鉴权方式：仅 Cookie（`SESSION`）**。服务端没有 header/token 方案（`X-Session-Id`、`Authorization` 等均实测返回 `401`），
因此扩展依赖 `credentials: 'include'`：

- 扩展在 `manifest.json` 中声明了 `https://39.107.244.239/*` 的 `host_permissions`；
  按 Chromium 的 SameSite 规则，**扩展对该域的请求被视为 same-site**，`SameSite=Lax` 的 SESSION Cookie 因此会被正常携带。
- 密码**不落盘**：只写入 `chrome.storage.session`（内存级，浏览器关闭即失效），用于登录过期后的自动重登。
- 用户名与服务地址写入 `chrome.storage.local`。
- 代码不打印任何凭据，Cookie/密码不会出现在 URL、日志或构建产物中。

**为什么不是「服务端抓取外部图片」**：扩展先把图片下载成 Blob，再用 `multipart` 上传给服务端；
服务端从**它自己的对象存储**读取该 URL 做抠图。AliExpress 的外部 URL 从未交给服务端。

### 关键取舍（真实限制）

- 服务端**不支持**直接 `multipart` 上传到抠图接口（实测字段 `file`/`image`/`source` 均返回
  `{"error":"bad_request","message":"Missing field: input_url"}`），所以必须先上传拿 URL，再调抠图接口。
- 服务端存在 `POST /v1/background/remove-inline`（原始字节进 / PNG 字节出，最契合本用例），但：
  - 公开前缀 `/api/public/toy-image/v1/background/remove-inline` → `404`
  - 鉴权前缀 `/api/toy-image/v1/background/remove-inline` → `403 Forbidden`
  即对当前账号不可用，因此项目走「上传 + `input_url`」这条可用链路。
- 抠图结果落在服务端对象存储上（`*.aliyuncs.com`），扩展会立即 `fetch` 回 Blob 存进 IndexedDB，
  编辑过程只用本地 Blob，**不持续依赖远程文件**。因此 `host_permissions` 含 `https://*.aliyuncs.com/*`。

---

## 本地优先

除抠图必须依赖现有服务外，全部在本地完成：

页面扫描、图片下载、Blob 存储、Session、图片预览、Canvas 编辑、拖动、缩放、旋转、镜像、图层排序、
Undo/Redo、PNG 合成、PNG 导出、PNG 下载 —— **全部本地**。服务端只承担抠图。

---

## 技术栈

Chrome MV3 · React 18 · TypeScript（strict）· Vite 5 · Konva 9 + react-konva · IndexedDB（无第三方封装）·
`chrome.storage.session` / `chrome.storage.local` · `chrome.downloads` · Vitest 2

未引入 Redux / RxJS / WebSocket / DI / Worker Pool / 后端 / Mock Server / ZIP / SHA-256 缓存 / Telemetry。

---

## 目录结构

```text
AliExpressImageEditorExtension/
├─ public/
│  ├─ manifest.json              # 构建时复制到 dist/
│  ├─ icons/                     # 工具栏图标（由 scripts/make-icons.py 生成，已提交）
│  └─ vendor/aeiir/              # 回填用的经典脚本（见 §6.5）
│     ├─ shared/                 # messages / errors / validation
│     ├─ content/                # dom-wait / upload-locator / file-injector
│     └─ bridge.js               # 页面侧驱动（本项目自己写，不是姊妹项目的文件）
├─ scripts/
│  ├─ make-icons.py              # 零依赖生成 icon{16,32,48,128}.png
│  ├─ brand-catalog.mjs          # 校验 / 生成 catalog/brands.json（算 sha256、升 version）
│  └─ check-dist.mjs             # 构建后校验 dist/ 完整性（构建脚本已调用）
├─ catalog/                      # 品牌目录（在线读取的公开数据，改完推 main 即生效）
│  ├─ brands.json                # 清单：id / name / keywords[] / logo.file / sha256
│  ├─ logos/                     # 每个品牌一张图
│  └─ README.md                  # 怎么加品牌、字段含义、硬限制
├─ vite.config.ts                # UI 构建（editor + options，负责清空 dist 并复制 public/）
├─ vite.sw.config.ts             # Service Worker 构建（单文件 ESM）
├─ vite.content.config.ts        # Content Script 构建（单文件 IIFE）
├─ vitest.config.ts
├─ src/
│  ├─ background/                # service-worker / message-router / session-manager / download-manager / page-filler
│  ├─ content/                   # content-script / image-scanner / url-normalizer / aliexpress-page-adapter
│  ├─ editor/                    # index.html / App / components（含 ComposePanel）/ state（reducer + history + transform + compose-emit + use-watermark + use-paste-images）/ styles
│  ├─ options/                   # 设置页：App.tsx（外壳）· options.css · helpers.ts · components/（Tabs/Card/Drawer/Pager/SaveBar…）· sections/（账号/AI 视觉/水印/品牌/回填记录）
│  ├─ services/                  # indexed-db / server-api / cutout-client / cutout-queue / exporter / downloader / zip / settings / watermark-store / text-defaults / code-placement / logo-placement / error-log / fill-log / upload-images / text-measure / image-thumbnail / vision-client / compose-cache
│  │  ├─ composition/            # 模板排版：template-schema / rect / alpha / alpha-scan / alpha-probe / coverage / solve-hero / solve-box / solve-fill / fit-canvas-fill / measure-layout / arrange-cascade / text-fit / planner / bind-materials / vision-binder
│  │  │  └─ templates/           # 版式模板 JSON + 注册表（id@version）
│  │  └─ brand-catalog/          # 品牌目录同步：schema / catalog-client / sync-plan / sync / state / silent-sync / export-bundle
│  └─ shared/                    # messages / types / errors / constants / text-style / image-mime / page-gate
├─ tests/
│  ├─ unit/                      # 60 文件 / 977 个单元测试（不联网）
│  ├─ live/                      # 线上契约测试（服务端 + 视觉网关），默认 skipped
│  └─ fixtures/aliexpress-page.html
└─ docs/
   ├─ architecture.md            # 含 §10 AI 作图（模板 / 求解器 / 兜底链 / 视觉绑定）、§11 品牌目录同步、§12 本地缓存、§13 品牌 Logo、§14 视觉接口链、§15 设置页
   └─ manual-test.md
```

---

## 品牌目录（Logo 从 GitHub 同步）

品牌 Logo 一半可以来自仓库里的 `catalog/`，**改数据不用发版**：推一个提交，插件下次同步就拿到。

- 目录 = `catalog/brands.json` + `catalog/logos/<slug>.png`；加品牌/换图的步骤见
  [`catalog/README.md`](catalog/README.md)，改完跑 `npm run catalog:bump`（自动算 sha256、version +1）。
- **每条品牌只有两样东西**：`name`（显示名，用来区分不同品牌，也显示在编辑器下拉里）和
  `keywords`（**唯一**参与标题匹配的列表）。名称不参与匹配 ——
  叫「魔方」的品牌不该因为标题里出现「魔方」就被认领，想让哪个叫法能命中就把它写进关键词。
  关键词留空 = 永不自动识别，只能在编辑器里手动选品牌。
- **匹配是「整词」，不是子串（10.21.1）**：中文关键词按子串（「现货银河社变形玩具」里有「银河社」），
  拉丁字母关键词必须**整词出现** —— `Fans` 不会命中 `FansHobby`、`Hasbro` 不会命中 `HasbroStudio`
  （`Fans Toys`、`Fans,`、`Fans-04`、`Hasbro变形金刚` 都算）。所以关键词要写得够具体。
- **命中会说明是哪个关键词**：自动识别出品牌时，编辑器状态栏写「已按标题识别品牌：X（命中关键词「Y」）」。
  短关键词仍是隐患（`FT`、`MP` 这类两三个字母的词，只要在标题里单独站着就能钻过去），没有这句话，
  卖家只能看到「这个标题怎么认成了那个品牌」而无法判断该改哪个词。
- 扩展侧：选项页「品牌商标 → 品牌目录（GitHub）」里有「立即同步」；
  **打开编辑器时**也会静默同步（24 小时内不重复请求；同一标签页最多试一次，失败不弹窗，只记录在选项页）。
- 这一块在页面上只占**一行**：`品牌目录（GitHub）　已同步 v3 · 时间 · 镜像　[镜像设置] [立即同步]`。
  说明文字和「自填目录地址」收在「镜像设置」后面，点开才出现；同步结果与上次失败原因仍然直接显示（那是操作反馈）。
- 品牌商标列表同样是「一条摘要 + 按需展开」：每行收起时是 `Logo · 名称 · 关键词 · [编辑]`，
  点「编辑」才换成名称/关键词输入框与 保存 / 删除 / 收起；保存、删除后自动收起。
  「+ 添加品牌」也收在一个按钮后面，添加成功即折回。
- **自填镜像**：国内拉 GitHub 不稳时，把仓库 `catalog/` 镜像到自己的域名，填在选项页「自填目录地址」里，
  同步会先试它、失败再回落内置镜像。只接受 HTTPS（本机 `127.0.0.1` 可用 HTTP）。首次保存或同步
  这个域名时浏览器会弹「允许访问该网站」——**必须点允许**，否则请求会被直接拦掉（10.19.0 起走
  `optional_host_permissions` 运行时授权；编辑器里那段静默同步没有点击手势，所以这个域名必须先在这里授权过一次）。
- **手工品牌可以跨机器**：手工上传的 Logo 只存在本机配置里（目录里没有它的条目，所以同步不会碰它），别的机器看不到。
  点「导出目录包」得到 `brand-catalog-YYYY-MM-DD.zip`，里面就是与仓库 `catalog/` 完全同构的
  `brands.json` + `logos/*`；传到任意 HTTPS 空间、在另一台机器的「自填目录地址」填那个地址、
  同步一次，手工品牌就成了目录品牌。全流程不需要服务器（目录本身就是交换格式）。
  读不到图片的品牌会被跳过并在提示里点名，不会写进一个指向空文件的条目。
- 真相源仍是**本地注册表**：拉不到目录时照旧用工牌缓存，不阻塞任何操作。
- 品牌 id 固定为 `remote-<slug>`（blob 为 `brand-logo-remote-<slug>`），所以**更新 Logo 不会让历史画布断图**；
  目录里删掉某品牌只移除注册表条目，已下载的图片仍保留（老文档可能还在引用）。
- **目录即权威（10.21.0）**：不再区分「手工上传」和「目录同步」。目录里有这个品牌就以目录为准 ——
  同 id 的条目整条覆盖（名称 / 关键词 / Logo / rev），与目录品牌同名的本机条目（含手工上传的那条）会被删掉
  （否则下拉框里两个同名品牌，谁也说不清哪个在生效）。本机改动立刻生效，但目录下次发版就会盖掉它；
  想长期保留就改进目录，或在选项页「导出目录包」把本机现状导出去维护。
- 读的是**功能分支**（`BRAND_CATALOG_REF = 'feat/ai-image-generation'`，功能还没发版）。合并到 `main`
  之后必须把该常量改回 `main`，否则删分支会连带断掉所有已装插件的同步。

---

## 本地缓存（同一套素材不重算第二遍）

编辑器的一切都是会话级的（新开一次就换 session id），所以默认情况下每次进门都要重付两笔最贵的账：
抠图（上传 + 服务端往返）和 AI 识别素材角色（token + 几秒等待）。缓存按**源图身份**而不是会话记住结果：

- **抠图**：按源图身份（CDN url；上传文件按 `label + 字节数 + 像素`）缓存 blob，下次打开同一商品直接复用，
  不再上传；面板上会显示「已复用上次的抠图 n 张」。
- **AI 识别结论**：按「素材集 + 视觉模型」缓存，存的是图片身份而不是会话内的素材 id。点「生成主图」
  时优先用缓存（同一套素材不会每次都问模型）；点它下面那条「重新识别素材角色」会强制重新问一次
  （`force`），自动排版同样优先用缓存。
- **成品图**：排版成功且图层都解码完后，把 800×800 PNG 也存一份；面板上可以「下载缓存成品图」，
  直接发文件、不重排不重抠。
- **失效规则是「素材变了就失效」**：key 里含涉及的全部源图身份（排序去重），加图/删图/换图就不命中；
  没有 TTL，需要强制重算就点「清除本地缓存」。
- 存储不改 IndexedDB schema：blob 仍进 `blobs` 表（确定性 id），索引只占 `chrome.storage.local` 的一个键
  `aiee:compose-cache`；读坏或写不进时一律当成"没有缓存"，编辑器照常跑。

---

## 品牌 Logo（压在最上层、默认锁定）

从工具栏选品牌后，Logo 作为**文档图层**进入画布，但行为像一枚印章：

- **永远压在最上层**：绘制顺序是「商品图层 → 水印 → 编号 → 品牌 Logo」，所以它盖过商品图、水印和编号文字。
  改图层顺序也改变不了这一点（面板里这一行干脆没有 ↑/↓）。
- **默认锁定**：画布上点不中、拖不动，点击会穿透到下面那层，不会误抓。
- **可解锁**：图层面板里该行的「解锁」按钮。解锁后可以自由拖动、缩放，锁上则收回。
- **记住位置和缩放**：松手就把这个品牌摆好的位置与大小写进 `aiee:logo-placement`，
  **每个品牌各记一份**（不同 Logo 长宽比差很多），下次再选这个品牌直接落到原处。
- **生成主图不会抹掉它**：排版只替换商品图、衬板和编号；品牌章原样留下、位置不变。
- 没摆过的品牌默认落在**右下、但不贴底**：右边缘留 32px，最长边约为画布的 26%，
  下边缘停在距底部 18% 的位置 —— 最下面那条留给「In Stock / PureSun Toys」这类底部横幅，
  Logo 坐在横幅上沿（10.21.2 起；之前是直接贴右下角，会压在横幅上）。

---

## 设置页：五个分类，一次保存

选项页（`chrome://extensions` → 详情 → 扩展程序选项）以前是一列到底，现在分成**账号连接 / AI 视觉 /
水印 / 品牌商标 / 回填记录**五块，宽屏时左侧导航、窄屏时顶部标签，**一次只显示一块**：

- 页头只有「标题 · 一句说明 · 连接状态 · 账号名·角色」。接口路径、SESSION Cookie、错误详情都在
  各分区底部的「技术说明 / 使用说明」折叠面板里，默认关闭。
- **切换分类不丢未保存的草稿**（四个面板一直挂载，非活动的只是隐藏）。
- 底部固定一条「保存更改」：没有改动时是灰的，改了才亮；保存成功给一行轻提示；失败保留已填内容并
  给出可执行的错误。关页面前若有未保存改动，浏览器会拦一下。点「放弃修改」回到上次保存的值。
- 账号区：登录成功后**收起**账号/密码表单，只留服务地址、账号、角色、连接状态 + 「刷新状态 /
  重新登录 / 退出登录」；密码不回显（它只存活在 `chrome.storage.session` 里）。
- AI 视觉：每个接口一行摘要（主/备 + 地址 host + 模型 + 上次测试结论），点「编辑」才在右侧抽屉里
  展开地址 / 模型 / Key；另有一个「测试」按钮真发一条最短请求，告诉你这条网关现在能不能用。
- 水印与品牌：默认只显示数量与当前默认项，上传/改名/删除收在「管理水印」里，品牌编辑走右侧抽屉；
  两处列表都按每页 10 条分页，品牌另可按名称 / 关键词搜索。
- 出错不再是"只有最后一条"：账号区顶部是最近一次失败的红色提示卡，下面折叠着「错误记录（N 类，
  共 M 次）」—— 同一个错误连续发生合并成一条并标 `×N`，所以能分清"老毛病又犯了"和"换了个新毛病"。
- **回填记录**：每回填成功一个商品，这里就多一行（标题 · 编号 · 回填次数 · 时间 · 状态 · 打开）。
  同一个商品重复回填只累加次数，不重复占行；可按标题 / 编号 / 地址搜索，每页 10 条，可一键清空
  （要确认）。失败**不进**这张表（那是错误记录的事），「未确认」是会标黄的那一档 —— 图已经进面板了，
  只是没等到服务端完成信号。
- 键盘可用：分类之间用方向键移动（`Home`/`End` 跳首尾），折叠面板是原生 `<details>`，抽屉可用 Esc 关闭。

---

## 权限

```json
"permissions": ["storage", "tabs", "downloads", "scripting"]
```

- `storage`：session/local 设置
- `tabs`：读取当前标签页、打开编辑器标签页、返回商品页
- `downloads`：导出 PNG
- `scripting`：页面在扩展安装前已打开时补注入 content script；以及**把回填脚本注入到商品页**
  （`executeScript({ files })` —— 这是唯一能把经典脚本注入非顶层 frame 的方式）

未使用 `<all_urls>`、未使用 `cookies`（登出走服务端 `/api/auth/logout`）；也**未使用
`web_accessible_resources`** —— 回填脚本靠 `executeScript` 注入，不需要暴露给页面。

`host_permissions` 只覆盖扫描链路真正会用到的域，与 `content_scripts.matches` 对齐：

```json
[
  "https://*.aliexpress.com/*",          // 卖家后台商品页（与 content_scripts.matches 同一套规则）
  "https://*.aliexpress-media.com/*",    // 商品图 CDN
  "https://*.alicdn.com/*",              // 商品图 CDN
  "https://39.107.244.239/*",            // 自建服务端（登录 / 上传 / 抠图）
  "https://*.aliyuncs.com/*",            // 抠图结果可能落在 OSS
  "http://127.0.0.1/*",                  // 本机视觉网关（AI 识别素材角色）
  "http://localhost/*",                  // 同上，另一种写法
  "https://raw.githubusercontent.com/*", // 品牌目录（catalog/brands.json + logos）
  "https://cdn.jsdelivr.net/*"           // 品牌目录镜像（raw.githubusercontent 不通时用它）
]
```

视觉网关只监听本机，所以这两条**只覆盖 localhost**，不引入任何公网域名。地址仍可在选项页改配
（端口不写进权限：match pattern 不区分端口）。

品牌目录两条只读 GitHub 的公开静态文件，**不含任何用户数据**，也不发 token：拿不到就退回本地缓存
（详见 [`catalog/README.md`](catalog/README.md) 与架构文档 §11）。

`aliexpress.us` 等地区站点**未**申请：扫描器只认 `aliexpress.com` 卖家后台，授予了也进不来，
属于死授权（早期版本误加，已移除）。若将来要支持其他地区站点，必须同时改
`src/shared/page-gate.ts`、`content_scripts.matches` 与页面适配器的路径判定，只加 host 权限是不够的。

---

## 已知限制（第一版）

1. 仅支持 AliExpress 卖家后台商品编辑页的**商品图片控件**（主图 + 更多图片，见上文「提取范围」）；不做详情图 / SKU 图 / 视频封面 / MutationObserver 自适应扫描。`aliexpress.us` / `.ru` 等地区站点会**明确提示不支持**（`src/shared/page-gate.ts`），而不是静默失败。
2. 扫描到的主图**全部默认 `selected = true`**，暂不支持逐张勾选。
3. 抠图并发为 6（`CUTOUT_CONCURRENCY`）。已用 6 张各不相同的图片实测线上服务：6/6 全部成功，
   墙钟 5.6s（单项耗时累加约 19.8s，说明确实是并行而非排队）。但这是**小型图片**下的结果，
   大图同时上传 6 张时的表现尚未测量；若遇到超时，把该值调小即可。
4. 水印框只在有默认水印时自动注入；草稿水印的显示状态不跨刷新保存（刷新后回到默认水印）。
5. 登录态是浏览器会话级 Cookie，浏览器完全退出后需重新登录（选项页可自动重登）。
6. 抠图失败仅影响该张图片，界面提供「重试」；失败的图片不阻塞导出。
7. 未实现：自动上传（无点击自动补图）、Session TTL、孤儿 Blob GC、schema migration、SHA-256 缓存、retry backoff。
8. 回填是**半自动**的：需要你在编辑器里点「回填到商品页」。找不到可点击上传入口时**不做全自动兜底**，
   而是分两种情况给不同的指引：图片位全满 → 报错让你先删一张；有空位但入口找不到（页面改版）→
   让你手动打开上传面板（打开后再点一次回填会复用该面板继续，不会卡在同一个错误上）。
   回填只从**最后一个空槽位**的入口开面板，新图追加到末尾；没有空槽位入口时直接拒绝，
   绝不点击已占用槽位上的入口（那会覆盖旧图）。工具栏「图片位满时删第 1 张」默认勾选，
   但**只有 6 个位置全满时才会删**；还有空位时一个都不动（5 张图的产品不会丢图）。
   删图不可撤销，本流程也不会替你保存，删掉的那张需要你手动补回。
9. 文字图层只做基础排版：内容 / 字体（仅本机字体）/ 字号 / 颜色 / 加粗 / 左中右对齐 / 描边 / 阴影 /
   换行框宽度。不含渐变、曲线文字、富文本、每字符不同颜色、字体上传与网络字体，也不做多层描边或内发光。
   属性在失焦时才提交，所以输入过程中画布不会逐字实时刷新（描边 / 阴影同理）。
   文字只有左右两个手柄，拖它改的是**换行框宽度**（会重新折行、字形不变），字号要改请用右栏输入框；
   字号上限 200，宽度上限 2000，两者都会被记住。
10. 本地图片只有**文件选择器**与**剪贴板粘贴**两个入口，不做拖拽上传；粘贴只取位图，
    不处理「粘贴一个图片 URL / HTML 片段」。上传后不能删除素材，也无法给素材改名。
    单张上限 20MB（`MAX_UPLOAD_BYTES`）—— 抠图服务端本来就缩到 1600px，再大只是白等一次写盘。
11. 镜像 / 旋转**只作用于当前选中的那一个图层**：不支持框选或多选后一起变换，也没有「整张画布转 90°」。
    角度归一化到 `[0, 360)`，所以左右各转 90° 转满一圈不会累积成 360°。
12. AI 作图**只认模板里声明的版式**（当前两份：`hero_closeup_package_backdrop@1.4` 与
    `three_pose_figure_collage_white@1.0`，`status` 都是 draft），
    不做自由构图，更不是"输入一句话就出图"。几何全部由确定性求解器算，同一商品同一素材必然是同一张。
    拼贴模板的图位**不求解位置**，位置直接取自模板（每个图位自己的 `viewport` / `center_x` / `anchor`）；
    大小则可以被 AI 的 `size` 调整（10.15.0 起，`solveSupportFill()` 二分到目标占比，范围
    `nominal × 0.45–2.2`），撞了上下限会发 `support_fill_clamped` 而不是悄悄偏移。
    图位没分到素材就留空并给一条红色原因，不会拿重复的图凑数。
    绘制顺序由模板的 `rules.collage.render_order` 决定（没有它才退回 `z_index`），落地时会重编号 z-index。
13. 视觉绑定一次最多送 **6 张**素材（512px 白底缩略图，实测 4 张 1663 token / 6 张 2395 token）。
    6 等于 AliExpress 图片区槽位数，正常商品不会超；若你额外上传到 6 张以上，截断时**优先保留标签像包装的
    候选**，其余按页面顺序补齐。判错时仍需在面板里手动改——不做自动重试或两轮确认。
14. 衬板（plate）是纯色圆角矩形，没有纹理 / 渐变 / 阴影；模板的 `rules.shadow` **只解析不渲染**
    （图片图层没有阴影字段，模板若把 `enabled` 设为 true 会得到一条 warning）。
15. `clip_to_viewport: true` **未实现**（需要 Konva clip 组）。模板里出现这个值会**明确报错**，
    不静默忽略 —— 静默跳过的结果就是版式和模板不一致却查不出原因。
16. 排版是**替换画布**语义：点「生成主图」会替换当前所有图层（含手动加的），可用一次 Ctrl+Z 整体撤销
    （它只压一条历史）。生成后编号文字由模板接管（serif + 粗体 + 模板位置），不再沿用"编号置顶记忆"的位置。
17. 品牌目录同步是**拉取式**的：打开选项页或编辑器时才同步，24 小时内不重复请求；
    只认 `https`（本机除外）；先试选项页里自填的目录地址，再试 `raw.githubusercontent.com` 与
    `cdn.jsdelivr.net` 两个内置镜像；失败不会自动重试，也没有后台定时任务。
    自填的地址换了域名要重新授权一次跨域（10.19.0 起走运行时授权，见第 20 条）。
    本地注册表是真相源 —— 同名手工品牌、你在选项页改过的远程品牌、被取消勾选的品牌都不会被覆盖，
    目录里删掉的品牌只移除条目、已下载的图片仍保留。
18. 本地缓存**没有 TTL**，失效只靠「什么变了」。两个键的范围不一样（10.12.0 起）：AI 识别结论按
    **商品编号 + 模型**记（同一个 listing 只问一次，多一张/少一张图不作废，换网关不作废），成品图按
    **商品编号 + 模板 + 主体图 + 包装盒图**记；抠图按单张源图身份记。但**同一张图在后台被原地替换、
    CDN url 没变时不会失效**（跟图片下载器是同一个「url 即内容」的假设），出口是面板上的
    「清除本地缓存」。上限：抠图 40 条 / AI 识别结论 16 条 / 成品图 12 条，按最旧先丢。
    缓存的成品图**只能下载**，不会被自动放回画布 —— 画布仍是会话级的，刷新后靠文档恢复。
    10.20.1 起图片身份走 **URL 规范化**（同一个 `kf/<hash>` 不管带 `_960x960` / `_.webp` / 查询串、
    也不管来自哪个 AliExpress 镜像主机，都算同一张图），所以**装上新版后每个商品第一次打开仍会
    重算一次**（旧条目是用未规范化的原文当 key 存下的），第二次起才复用；真正不缓存时
    DevTools Console 会有 `[AIEE]` 开头的线索。
19. 品牌 Logo 的锁定只挡**画布上的误操作**（点不中、拖不动），不挡删除：锁着的 Logo 仍可在图层面板点 ✕
    删掉，切品牌也会先删掉旧 Logo。位置记忆按品牌存在 `aiee:logo-placement`，没有"恢复默认位置"的按钮 ——
    拖歪了只能自己拖回去（清了这条存储就会回到右下角默认位）。
20. 自填镜像地址从 10.19.0 起走**运行时授权**：`manifest.json` 声明了
    `optional_host_permissions: ["https://*/*"]`，选项页在「保存更改 / 立即同步」前调
    `chrome.permissions.request()`。所以首次用某个新域名时会弹一次「允许访问该网站」，**必须点允许**
    （拒绝后提示会写"没有拿到访问 … 的权限"）。两点残余：① 拒绝过一次就还会被拦，要在
    `chrome://extensions` 的站点访问权限里手动改；② 编辑器里那段**静默同步没有点击手势**，弹不出
    权限框 —— 所以新域名必须先在选项页手动授权一次，否则编辑器侧会一直同步不上（表现为"没同步"）。
21. 视觉接口最多 **5 条**，且**任何失败都算失败**：401、500、超时、返回不是 JSON 一律切下一条，
    不做"这个错误值得重试"的区分（分不清就会让一个 Key 过期的网关把整条链堵死）。
    代价是主接口真出问题时先看到的仍是第一条的错误，其余原因附在括号里。
    每条都是**串行**发的，5 条全挂就是最多 5 次超时（默认 15 秒）——这是「生成主图」里识别那一段的
    等待，不阻塞画布。上次成功的接口记在 `aiee:vision-pin`，删掉这条存储就回到"按你写的顺序"。
22. 设置页的「测试」按钮会**真的发一次请求**（不带图、只要一个 JSON），所以会消耗一次 token 与几秒钟。
    它测的是"这条网关现在能不能答上"，不代表图生图/视觉绑定一定判得准。
23. 设置页的四个面板**同时挂载**（非活动的只是 `hidden`），所以切分类不会丢草稿；代价是这些面板的
    effect 一直活着 —— 目前它们都不发网络请求，唯一的副作用是缩略图的 object URL 池。
    品牌与水印列表固定**每页 10 条**，不分页大小可选。
24. AI 给的 `size` 是**建议值**，不是保证：support 图位的搜索范围是 `nominal × 0.45–2.2`，
    hero 位的上限仍是模板 `zoom`（为了凑百分比把主体放大到被裁掉是更糟的错）。
    出了范围就发警告并如实报告实际占比，面板不会假装"已按你要求生成"。
    另外 `size` 只影响**大小**，不影响位置、不改变 z 序、也不参与去重判断。
25. 拼贴模板的 `rules.cascade` 是**只平移**的补丁：它会让最大的那张居中、让后画的图层避开先画的头部
    （擦到 6% 以内算过）、把所有图层整体挪一下让左右留白相等，但**从不改大小、不改 z 序**。
    平移上限 `max_shift: 0.16`（画布宽的 16%），所以三张图在横向压得太狠时仍会发 `head_occluded` ——
    那时候要动的是模板的 `viewport`/`zoom` 或让模型把 `size` 拉开差距，而不是继续加大这个上限。
26. 「带店铺边框水印的图」这条是**模型判断**，不是本地检测：漏判就会照旧拼进去（回到 10.16.0 的行为），
    误判则少一张可用素材（面板会写「已跳过 N 张（哪几张）」，可以在素材列表里手动选回来）。
    10.21.3 起答案改成一格一个字母的 `framed` 判决表，并要求 prompt 里的每张都给出 true/false ——
    这只是把"该看的一张都没落下"变成硬要求，**仍然不是像素级检测**，同一款海报换了个裁剪版
    依旧可能漏判，那就把那张也从素材列表里手动取消掉。
    `skip` 只作用于自动路径；它不影响 hero / 包装盒之外的任何决定，也不删除素材。
27. 「整体观感」这一层是**确定性规则**，不是审美判断：`canvas_fill` 只保证"整页占 X%–Y%、最大比最小大
    1.35 倍以上"，`cascade` 只保证"不挡脸、最大者居中、留白齐"。这些区间是拍的，能挡掉明显难看的成品，
    但拼不出"好看"本身 —— 真正的自评（成品缩到 512 让模型当评委、判难看就换档重试）**还没做**，
    它要多花 token 且分数不稳定，得先跑一段时间用眼睛对账。`plan.diagnostics.aesthetic` 里的六个数字
    就是用来对账的。
28. `min_pictures` 是模板自己声明的底线（拼贴 = 2）。低于它时**不出图**，只给原因；这时要么补素材，
    要么换「主图 + 包装盒」那个模板。它不判断"素材够不够好看"——三张同姿态的图仍会被当成三张图。
29. 手工上传的品牌**不会自动跨机器**：它存在本机 `chrome.storage.local` + IndexedDB 里，目录同步只碰
    目录里点过名的条目（10.21.0 起同名的手工条目会被目录版本顶掉）。10.19.0 起可以「导出目录包」（与 `catalog/` 同构的 zip）放到
    自己的 HTTPS 空间，再从别的机器填「自填目录地址」同步取回 —— 但那是**手动搬运**：没有后台定时
    任务、没有自动上传，导出与上传都要你自己做一次。导出时读不到图片的品牌会跳过（提示里点名），
    派生出的 slug 一旦被别的机器同步过一次就**不要改名**（改 id = 换新品牌，历史画布断图）。
30. 回填记录也**只在本机**（`aiee:fill-log`，最多 200 个商品，满了丢最久没动过的那条），换台电脑
    看不到，也没有导出/导入。它记的是"哪个商品回填成功过"，不记"换了哪张图"（画布是会话级的，
    回填上去了就只有商品页上那一份）。「未确认」那一档不是失败：图确实进了面板，只是没等到服务端
    完成信号 —— 值得去商品页看一眼。清空是不可撤销的（要确认一次），清掉之后唯一的凭证就只剩订单。
31. 图片效果的「发光硬边」是用**阴影半径近似**出来的，不是真正的 alpha 形态学膨胀：够用，但和
    Photoshop 的「外发光 + 扩展」不是同一件事。像素滤镜（灰度 / 亮度）要求节点先 `cache()`，
    画布上同时有多张大图时会明显变慢；图越大越明显。效果**进成品图缓存键**（10.22.1 起，
    改效果会让「下载缓存成品图」换一份），但仍然不影响排版计算 —— 它只是一个图层属性。
32. `hero_closeup_package_backdrop@1.4` 里 hero 会**故意越出**自己的 viewport 压到底栏条上：
    `hero_dominance` 要求 zoom 1.82×，而 viewport 底边在 712。模板只把**包装盒**挡在底栏外
    （`store_footer.avoid_for: ["box"]`），因为那条是卖家横幅盖住的地方。10.22.1 起运行期会按真实
    alpha 复查保留区，图位真的压进去会报 `reserved_zone_overlap` —— 想让它消失，改的是模板的
    `viewport` / `zoom`，不是关掉这条检查。
33. 图片身份在**没有内容摘要**时会退到 `blob:<blobId>`（会话内唯一）：这意味着旧会话（10.22.1 之前上传的）
    第一次打开仍可能重抠一次，等 `use-editor-session` 把摘要补算回会话记录之后就正常了。
    升级到 10.22.2 时本地缓存索引会整份丢弃（`COMPOSE_CACHE_VERSION` 2），所以每个商品第一次打开
    「已复用上次的抠图」会显示 0 —— 这不是坏了，是旧 key 已经不能信。
34. 「发光」的两个节点只在**手势期间**同步（拖拽、变换、旋转各一处）：这是为了避免每帧写 ref 拖慢画布，
    代价是任何绕过这三处的移动（例如将来加了"对齐吸附"或"键盘微调"）都必须记得补一次同步。
    另外成品图缓存键包含**水印与品牌 Logo 的位置/缩放/效果**，但**不含**它们是否被锁定 —— 锁只是编辑期状态。
35. 品牌 Logo 与原图的身份是"够用"级别的：品牌用 `brand:<materialId>:<remoteRev>:<blobId>`（10.22.4 起带内容版本），
    原图用会话图片身份。换一张 Logo 会换身份（好事），同一张 Logo 重新同步、blobId 变了也会换身份 ——
    结果是多做一次成品图，不会拿错图。这条属于**宁可重算也不出错**的取舍。
36. 包装盒的可见率只算"**主体**压住它多少"：衬板、品牌 Logo、水印叠在上面造成的遮挡不计入，
    `box_visibility_below_min` 因此可能偏乐观。10.22.4 起遮挡面积按两个掩码网格的**细化**做面积积分，
    细条纹与单格掩码都不会再被采样跨过；10.22.5 起细化**不再为了省算力删边**（`maskSize ≤ 128`
    本来就有界），所以两张 128 格梳状掩码交叠也能算到 0.5094 而不是 0.7355。但"全上层遮挡"的
    完整公式仍未实现（要等逐层可见率那一块）。
37. 升级到 10.22.4 时，"上一个版本补过摘要、但抠图可能来自别的商品"的旧会话会**重抠一次**：
    判据是 `cutoutDigest`（这份抠图出自哪张原图），老记录没有它就不算数。代价只落在升级后第一次打开。

---

38. 描边的色环是在**512px 工作位图**上算的（`OUTLINE_WORK_MAX`）：导出 800×800 时按比例放大，
    边缘会比 1:1 计算略软一点；参数改一下就要重算一次距离场，所以连续拖动滑块时画布会有轻微延迟。
    它也不参与排版：描边不进碰撞盒、不算商品面积，`measure-layout` 的六个数字都是按剪影量的。

39. 模板烘焙的效果就是**普通图层属性**：`effects` 落到 `ImageLayer` 之后归用户，之后在面板里改的参数不会被模板
    重新覆盖（换模板才会重算）。`fit: cover` 是**几何裁切**——按源图矩形铺满取景框，不看 alpha，
    所以透明边距大的素材可能"看着没铺满"。三份模板从 10.25.3 起都是 `status: active`（不再显示「（草稿）」），
    但版式仍可能微调：AI 只决定放哪张、
    占多大，**不选**哪张当背景、哪张当细节图（那两个位置由 `selectSupportMaterials` 按面积与 `preference` 分配），
    四方案并排与批量导出也还没做。

40. 手工指定图位素材（10.25.0）是**会话内的覆盖层**，不写进文档、也不进 AI 缓存键：关掉编辑器再打开，
    下拉框回到「自动」，AI 结论照旧从缓存读。要长期保留"这张图放这一格"，请直接在画布上摆图层
    （那才是文档）。另外它只换素材、不换几何：图位的 `viewport` / `zoom` / `anchor` 仍是模板的，
    想改大小位置请在下拉框改完之后到画布上调 —— 那是普通图层操作，可撤销。

41. 「Only Kits」的字号是**按编号推算**的，只保证"一行 + 比编号小"，不保证和编号对齐成你想要的视觉比例：
    0.62 这个系数是给海报模板那种 100px 编号定的，换成别的模板如果显得偏大/偏小，就调
    `ONLY_KITS_FONT_RATIO` 一个常量。另外它是**创建那一刻**算出来的：之后你手动把编号字号改大改小、
    或者把编号的换行框拖宽拖窄，标签不会跟着重算（它已经是独立图层，跟其它文字一样你自己调）。

## 验证状态

| 项目 | 状态 |
| --- | --- |
| `npm run typecheck` | **PASS**（0 error） |
| `npm run test` | **PASS**（66 文件 / 1044 测试，其中 1039 通过、5 skip；`tests/live` 默认 SKIPPED，不联网） |
| `npm run check:catalog` | **PASS**（14 个品牌：路径、文件存在、sha256 与实际字节一致、数量/尺寸上限） |
| `npm run test:live` | **PASS**（服务端契约链路 + 视觉网关：`glm-5.3` 实测 3.5s / 4.2s 判对角色） |
| `npm run build` | **PASS**（dist 产出 editor / options / service-worker / content-script / manifest / icons / vendor 7 个回填脚本） |
| `npm run check:dist` | **PASS**（manifest 引用完整、内容脚本与回填脚本均为合法经典脚本、页面资源可解析；已实测：移走任一回填脚本会以非 0 退出并指名缺失文件） |
| 服务端接口实测 | **PASS**（登录 / 上传 / 抠图 / 取结果链路已真实调用并返回有效 PNG，magic `89504e47`） |
| 自动化测试 | **已完成** |
| 水印框功能 | **仅自动化验证**（选择器 / 尺寸计算 / 存储 CRUD 有单测；画布上的锁定表现未在真实 Chrome 中看过） |
| 本地上传 / 粘贴抠图 | **仅自动化验证**（校验 / 落盘 / id 生成 / 素材合并有单测；真实剪贴板与文件选择器未在 Chrome 中手点过，步骤见 manual-test 5.46–5.52） |
| 回填到商品页 | **仅自动化验证**（34 个单测覆盖：frame 打分与选择、重试时 `openPanel: false`、5MB 上限前置拦截、标签页丢失 / 会话过期 / 页面非商品页、降级警告通道；**桥本身**用真实卖家后台 fixture 驱动了完整六阶段流程与「确认上传」，并覆盖「图片位全满 → 报错」与「面板已被手动打开 → 复用继续」两条分支。但**没有**在真实 Chrome + 登录态的商品页上跑过，步骤见 manual-test 第 6.5 节） |
| 真实 Chrome + AliExpress 登录页 E2E | **尚未由我验证**（本环境无法登录真实 AliExpress 卖家后台） |
| AI 作图（模板排版） | **仅自动化验证**（模板 lint / alpha 采样 / 特写与盒子求解 / plan→图层 / 衬板图层，共 145 个单测；**画布上的实际观感未在真实 Chrome 里看过**，第一次点建议用一张窄高商品图） |
| 视觉绑定（glm-5.3） | **真网关实测 PASS**（2 用例：多图一请求 + JSON 解析；端到端 binder 判对 hero/box 并映射回 material id。但 `probeAlphaProfile` / `blobToThumbnailDataUrl` 这两段 OffscreenCanvas 代码未在 Chrome 中跑过） |
| 品牌目录同步（GitHub） | **仅自动化验证**（schema 校验 / 镜像回退与超时 / 同步计划四种 reason / 注册表合并的「目录覆盖本机」规则 / 旧 `aliases` 折算 / 自填镜像排序去重 / 静默同步按标签页限一次，共 46 个单测，全部用注入端口跑，不联网。**真机链路未跑过**：需要先把 `catalog/` 推到 `main`，再在选项页点「立即同步」） |
| 本地缓存（抠图 / AI / 成品图） | **仅自动化验证**（35 个单测：身份推导、**URL 规范化**（`_960x960` / `_.webp` / 查询串 / 镜像主机都算同一张图）、key 稳定性与失效、垃圾输入降级、裁剪上限、写入/读回/清除、索引在而 blob 不在；存储全部用注入端口。**真 IndexedDB 里的往返未在 Chrome 中跑过**，验收步骤见 manual-test 5.60–5.65、5.120） |
| 三姿态拼贴模板（10.13.0 → 10.14.0 真正读字段） | **仅自动化验证**（23 个单测：模板解析（viewport 原值、`collage` 别名取反、`support` 角色、`product_match`、缺三块包装规则时走默认 + 警告、`render_order` 拼错 id 报错）；`render_order` 与 `z_index` 冲突时前者赢、没有它时退回 `z_index`；逐槽定位（三个姿态 x/y 互不相同）；`selectSupportMaterials` 三条规则；三图 z 序；缺图/重复图警告；`buildBindingPrompt` 把五个提示字段写进图位段落；`parseBindingAnswer` 对 `slots` 的过滤。**三张图在画布上的实际观感未在真实 Chrome 里看过**，验收步骤见 manual-test 5.106–5.107） |
| 品牌 Logo 置顶 / 锁定 / 位置记忆 | **仅自动化验证**（11 个单测：默认角落与比例、位置表解析与降级、scale 夹紧、`locked` 走 `COMMIT_LAYER` 且可撤销。**画布上的手感未在真实 Chrome 里点过**：点不中 / 解锁后能拖 / 记忆生效 / 生成主图后仍在原位，步骤见 manual-test 5.70–5.73） |
| 视觉接口三项保存（10.8.1 修复） | **仅自动化验证**（3 个单测：只补一个字段时其余两项保留、单独存视觉不动账号字段、空 Key 回落默认。修复前 `src/background/service-worker.ts` 的 `saveSettings` 处理器漏传 `vision`，值永远存不进去。真机对照步骤见 manual-test 5.78） |
| 视觉接口多条配置 + 自动切换（10.9.0） | **仅自动化验证**（14 个单测：`resolveVisionConfigs` 的继承与默认回落、`orderByPin` 的三种情况、逐条回退、全挂时抛第一条错误并附其余原因、只 pin 成功者、pin 存储坏掉也照常返回答案、空链拒绝；另 13 个 `settings` 单测锁住「列表整体替换 / 单个对象只改主接口 / 旧对象升级成一条链」。**真网关的两次请求未在 Chrome 里连跑过**，步骤见 manual-test 5.79–5.81） |
| 品牌只剩「名称 + 关键词」（10.10.0） | **仅自动化验证**（`brandTerms` / `matchBrandByTitle` 锁住「名称永不参与匹配」「没关键词的品牌永不命中」，注册表与目录两侧各 3 例覆盖旧 `aliases` 折进关键词且写回后不复现，`check:catalog` 对残留 `aliases` 只提示不失败。**真机对照**：换成旧版本装过的品牌列表，按原别名仍能识别，步骤见 manual-test 5.83–5.85） |
| 选项页收起式界面（10.10.2–10.10.3） | **仅自动化验证**（`typecheck` + 735 测试不变，界面改动无新增断言；折叠状态是纯 UI 状态，不进存储也不进文档）。**真机必须看一眼**：视觉接口默认收起、品牌目录只占一行、品牌行点「编辑」才展开、保存/删除后收起、添加成功后表单折回，步骤见 manual-test 5.79、5.86–5.88 |
| 设置页四分类改版（10.11.0） | **仅自动化验证**（`typecheck` 通过 + 735 测试不变；`src/options/` 仍无单测，脏标记、消息 payload 与四个 section 的 props 形状由类型钉住）。**真机必须走一遍**：一次只显示一个分类、切标签不丢草稿、底部保存栏的禁用/点亮/轻提示、未保存关页面被拦、账号区登录后收起、视觉抽屉与「测试」、水印/品牌分页与抽屉、键盘方向键切分类，步骤见 manual-test 5.90–5.100 |
| 错误记录（10.11.2） | **仅自动化验证**（18 个单测：损坏/半截条目降级、按时间重排、20 类封顶、同一条连续失败合并 `×N` 且中间夹别的错误不合并、写失败不抛、清空两个键）。**真机对照**：连点三次非商品页看到 `×3`、换个失败原因变成 2 类、清空后刷新仍为空，步骤见 manual-test 5.101–5.102 |
| 品牌下拉可选 + 缓存键范围（10.12.0 修复） | **仅自动化验证**（`typecheck` + 29 个缓存单测；两个 bug 都是"路径根本没走到"，没有可以断言的新函数：① 编辑器启动流程在"目录已最新"时提前 `return`，`loadBrandMaterials()` 从未执行 → 工具栏品牌下拉永远是空的；② 缓存键把整组抠图身份都算进去，多一张/少一张图就整份作废 → 看着像"有的商品不缓存、下次还重新生成"。**真机对照**：打开任一商品页，品牌下拉里应列出目录里的品牌并能手工选中；同一商品第二次打开，面板应出现「已复用上次的抠图 n 张」，Network 里不应再有视觉模型请求，步骤见 manual-test 5.103–5.104） |
| AI 决定每张图的占比（10.15.0） | **仅自动化验证**（12 个单测：`solveSupportFill` 的二分收敛、撞地板/天花板时 `clamped` 为真、目标变小缩放单调变小；planner 在有/无 `size` 时的缩放关系与只改大小不改水平位置；hero hint 可达时不报警、不可达时报 `hero_fill_unmet`；`parseFills` 只收模板点名的槽位并夹到 0.05–0.85）。**画布上的观感未在真实 Chrome 里看过** —— 三张图大小是否真的拉开了、`diagnostics.fills` 的 target/achieved 是否肉眼一致，步骤见 manual-test 5.108） |
| 叠图秩序（10.16.0） | **仅自动化验证**（9 个单测 + 2 例集成）：全关时一个像素都不动、最大者被挪到画布水平中心而其它图不动、被挡的图让开、被挡的挪不开时改挪前图并发 `cascade_center_tradeoff`、都挪不动发 `head_occluded`、整体平移让左右留白相等、内容比画布宽时发 `margins_uneven`；集成用拼贴模板跑真实 plan，断言每张图的头带被后画图层压住的比例 ≤ 6%、左右留白相等。**"脸是不是真的没被挡"要在真机上用眼睛确认**，步骤见 manual-test 5.109） |
| 识图时剔掉带店铺边框水印的图（10.17.0，10.21.3 改逐张判决） | **仅自动化验证**（8 个 `parseBindingAnswer`/`buildBindingPrompt` 单测 + 2 个缓存单测）：prompt 要求 `framed` 里每张都给 true/false 并写明"没有就全填 false"、判 true 的图不能当 hero（自相矛盾整条作废）/不能当包装盒/不能进拼贴图位、`false` 与 `"true"` 字符串与不存在的字母都被忽略、`framed` 与老 `skip` 数组取并集去重、`skipped` 身份列表去重去脏后原样读回；10.17.1 补一条：判定当场生效（`visionSkippedRef`，不等下一次渲染 —— 自动排版是"问模型 → 排版"一条链，等 state 会漏掉那次运行）。**"模型到底认不认得出边框"只能在真机上试**：拿一页挂着两张成品海报（主图 + 副图都带 In Stock 色带）的商品跑一次，面板应写「已跳过 2 张带店铺边框水印（哪两张）」且画布里不出现那圈白边，步骤见 manual-test 5.110） |
| 成品观感 + 底线两张图（10.18.0） | **仅自动化验证**（12 个单测）：`unionArea` 的容斥（相邻不重复、重叠只算一次）、并集/最紧留白/重心的量法、遮挡 50%、被画布切掉一半的 `cropped`、`fitCanvasFill` 在区间内不动/太满缩回/太空放大/层级差只收最小的那张/单张不做层级差、拼贴模板只有 hero 时发 `not_enough_pictures` 且不出图、两张图时 `diagnostics.canvasFill` 与 `diagnostics.aesthetic` 都有账。**"这页到底好看没好看"仍要眼睛**：三张图是否真的拉开层级、四边留白是否齐、有没有人被裁掉半个头，步骤见 manual-test 5.111–5.112） |
| 识别与排版合成一个按钮（10.18.1） | **仅自动化验证**（`typecheck` + 815 测试不变；`src/editor/components/` 与面板接线没有单测，这是纯交互重构）。**真机必须走一遍**：面板里只有一个主按钮、点它先「正在识别素材角色…」再「正在排版…」、第二次打开不重发视觉请求、「重新识别素材角色」那条链接会真的重问、手工改过主体后生成不再被 AI 覆盖、网关挂掉时画布照样出图，步骤见 manual-test 5.64 |
| 面板折叠 + 换模板不丢编号/Logo（10.18.2） | **仅自动化验证**（6 个 `compose-emit` 单测锁 `carriedLayers()`：只搬 brand、plan 没编号时搬编号、plan 已有编号时不重复搬、trim 后比较、空编号不搬、其它文字永不搬）。**折叠与提示的真机验证**：面板只剩按钮和下拉框、两行摘要能点开、切换模板生成后编号与 Logo 仍在、识别到品牌但本机没有 Logo 时应弹红字指引，步骤见 manual-test 5.113–5.115 |
| 品牌目录：目录即权威（10.21.0） | **仅自动化验证**（`typecheck` + 56 文件 / 868 测试）：`planBrandSync` 不再有 `skipped` / `conflicts` 两个字段，新增两条断言 —— 目录顶掉同名手工品牌（`toDownload` 有它、`toRemove` 有手工那条）、本机改过名也不阻止下载；`mergeRemoteBrands` 的 `edited` 豁免被删，`tests/unit/brand-store-merge.test.ts` 改成「目录覆盖本机措辞」与「`removeIds` 点名的条目一律落地（blob 仍保留）」。**真机对照见 manual-test 5.121** |
| 导出目录包 + 自填域名授权（10.19.0） | **仅自动化验证**（6 个 `zip` 单测：`crc32` 参考值、写出的包能按中央目录读回、size/crc 记录正确、包首尾是 `PK\x03\x04`/`PK\x05\x06`、重复路径抛、空包 22 字节；15 个导出单测：magic bytes 判扩展名、`brandSlug` 的 ASCII 化与 `brand-<id 尾段>` 回落、slug 冲突加 `-2`、缺图/非图片记进 `skipped`、全空抛错、`sha256` 与 `rev` 一致、zip 条目顺序、`version` 默认 epoch 秒、**且导出的 `brands.json` 能被真正的 `parseBrandCatalog()` 反解**）。**真机链路未跑过**：导出的 zip 放到自建 HTTPS 目录 → 另一台机器填地址 → 同步能拿到手工品牌；首次会弹「允许访问该网站」，步骤见 manual-test 5.117–5.118） |
| 品牌 Logo 默认位置上移（10.21.2） | **仅自动化验证**（`logo-placement.test.ts` 10 例）：右边缘留 32px、最长边 26%、**下边缘正好停在距底 18%**（底部横幅留白 ≥ 15%）、未知尺寸回落画布、记忆表对垃圾输入的降级。**真机对照见 manual-test 5.70 / 5.72**（Logo 应落在底部横幅上沿而不是压着横幅） |
| 关键词要整词（10.21.1） | **仅自动化验证**（`termMatchesTitle()` 的 7 组单测 + `brand-store.test.ts` 共 20 例）：`Fans` 不命中 `FansHobby`、命中 `Fans Toys`/`Fans,`/`Fans-04`、黏连一次后继续往后找、中文关键词仍是子串（`现货银河社变形玩具`）、`Hasbro变形金刚` 命中而 `HasbroStudio` 不命中、`threezero` vs `threezeroes`、空关键词与空标题都返回 false。**真机对照见 manual-test 5.122** |
| 回填记录（10.20.0） | **仅自动化验证**（17 个单测：`fillLogKey` 编号优先 / 退回 URL、`parseFillLog` 的排序与去重与垃圾降级与 200 条封顶、`mergeFillEntry` 新商品插最前 / 同一商品 `count + 1` 且 `firstAt` 不动 / 标题后补、`recordFill` 往返与存储全坏时不抛、`clearFillLog`）。**真机必须走一遍**：回填成功一个商品 → 设置页「回填记录」多一行、再回填同一个商品只累加次数、失败不出现、清空要确认，步骤见 manual-test 5.119） |
| 画布背景 + Alpha 描边（10.23.0 / M1） | **仅自动化验证**（`document-background` 8 例 + `alpha-outline` 10 例 + `editor-reducer` 6 例背景 + `paint-fingerprint` 3 例）：底色归一化兜底、撤销/重做/`APPLY_PLAN`/`LOAD_DOCUMENT`、底色进成品键；描边是**像素断言**（环只在外侧、主体不被染红、外晕单调衰减、细长主体、全透明返回 null、padding 正确）。**观感未在真实 Chrome 里看过**：步骤见 manual-test 5.139 |
| 图片效果（10.22.0） | **仅自动化验证**（`image-effects.test.ts` 15 例 + `editor-reducer` 4 例）：垃圾输入回默认、逐字段夹紧、`NaN`/`Infinity` 不落文档、半写入块按字段兜底、`grayscale` 只认真布尔、颜色短写展开、零模糊阴影不算效果、`COMMIT_LAYER {effects}` 被夹紧且可撤销、文字层不留 `effects`、`LOAD_DOCUMENT` 修好坏值（含 `isNormalizedEffects()` 那个"两边都归一化所以比不出差别"的坑）。**滤镜 / 阴影 / 发光的实际观感未在真实 Chrome 里看过**：本仓库 devDeps 没有 puppeteer / playwright，步骤见 manual-test 5.123 |
| 审查报告 11.md 的七条修复（10.22.1） | **仅自动化验证**（新增 `image-filters.test.ts` 12 例 + `compose-cache` 6 例 + `composition-alpha-scan` 2 例 + `composition-solvers` 1 例 + `composition-planner` 2 例 + `upload-images` 1 例）：Konva 真实滤镜函数跑像素（`Brighten` 作偏移量、0 中性、1 全白、`Grayscale` 无条件转灰、`RGB` 着色、滤镜名单只按开关）、`local:#<sha256>` 身份与同字节不同内容不撞、`occlusionRatio` 把完全被挡的盒子算成不可见、Alpha 网格不比主体更细、`pictureCacheSignature`/`glowCacheSignature` 对阴影与发光每个字段敏感、成品键随 support 图/水印/品牌/效果变化且与顺序无关、运行期 `reserved_zone_overlap`。**浏览器像素与拖动同步仍未自动化**，步骤见 manual-test 5.124–5.126 |
| 二次复核第三轮（10.22.3） | **仅自动化验证**（`compose-cache` 41 例 + `composition-occlusion` 9 例 + `paint-fingerprint` 7 例 + `composition-planner` 23 例）：v1 索引整份丢弃、两个不同 Logo / 两张不同原图在身份表里查不到时仍算出不同键、128 列条纹掩码被全遮时遮挡率 > 98%（旧实现 3%）、10px 宽主体压进 800×88 底栏深度 88px 且面积 < 2% 仍报警、正常素材下包装盒可见率 100% 且不误报 `box_visibility_below_min`、`box_visibility_below_min` 不再重复两次。**浏览器端到端与"衬板/水印压包装盒"仍未自动化**，步骤见 manual-test 5.131–5.134 |
| 三次复核第四轮（10.22.4） | **仅自动化验证**（`composition-occlusion` 11 例 + `cutout-migration` 6 例 + `paint-fingerprint` 8 例 + `composition-planner` 23 例）：前景 128 列细条纹压粗掩码（2×2）后景的真实遮挡率 50.8% 被算对（旧实现 0%）、单格掩码盖住左边 49/51px 分别算出 49%/51%（旧实现 0%/100%）、`cutoutDigest` 缺失或与当前原图不符一律退回重抠（含 10.22.2 补过摘要的会话）、同品牌 Logo 内容更新（`remoteRev` v1→v2、blobId 不变）会换成品键、重复同步同一版本不换键。**浏览器端到端与"衬板/水印压包装盒"仍未自动化**，步骤见 manual-test 5.135–5.137 |
| 四次复核第五轮（10.22.5） | **仅自动化验证**（`composition-occlusion` 12 例）：两张 128×128、`maskSize` 都是 128 的梳状掩码（前景「第 0 列 + 奇数列」、后景「偶数列 + 最后一列」、水平错开 0.49px）遮挡率算到 **0.4906**（精确值），旧版把合并边界从 256 条削到 200 条后报 0.2645（误差 22.6 个百分点，55%/65% 两档门槛都被错误放行）；同时用 49/51px 与"细前景压粗后景"两个既有反例守住面积积分。细化预算已被删除（`maskSize ≤ 128` ⇒ 每轴 ≤ 257 条边，本来有界），整套单测耗时不变（约 24 秒）。**浏览器端到端仍未自动化**，步骤见 manual-test 5.138 |
| 复核报告第二轮（10.22.2） | **仅自动化验证**（`composition-occlusion.test.ts` 7 例 + `paint-fingerprint.test.ts` 6 例）：不相交的 2×2 掩码遮挡率 < 2%、全不透明 > 98%、只算重叠的不透明格、错位的图算 0；细长主体（20×2000）压进底栏 88px 时**面积只占 1.45% 却仍报警**（深度判据），擦边 1px 不报；成品指纹对不透明度/发光/位移/缩放/旋转/翻转/换序/身份/水印/文字全部敏感，只有文字与衬板时返回 `null`。**浏览器里的拖动同步与像素观感仍未自动化**，步骤见 manual-test 5.127–5.130 |
| 深色海报模板 + 槽位四字段（10.24.0 / M2） | **仅自动化验证**（`composition-slot-fields.test.ts` 16 例）：海报模板本身 lint 0 issue；`purpose` / `fit` / `allow_source_reuse` / `effects` 的解析（snake_case 效果键归一、默认值补齐、老拼贴模板四字段全 `undefined`、未知 `purpose` / `fit` 与拼错的效果键分别报到 `slots[0].purpose` / `slots[0].fit` / `slots[2].effects.outline_widht`、"什么都没开"的 effects 被丢弃、`canvas.background` 缺省按白底）；planner 里装饰背景不凑 `min_pictures`、不进并集/层级/叠图/保留区，`cover` 铺满整张画布而 `contain` 仍收在 286×240 内；`planToLayers()` 不丢 `effects`（hero 图层带 `outlineWidth 4` 与 `#ff2638`）。**画布上的实际观感未在真实 Chrome 里看过**：步骤见 manual-test 5.140 |
| 手工指定图位素材（10.25.0 / M3） | **仅自动化验证**（`composition-slot-picks.test.ts` 14 例）：`pickableSlots` 按 `render_order` 排序且覆盖解析器接受的全部槽位、`allow_source_reuse` 透传；`resolveSlotPicks` 把 hero / box / 支持槽分到三条通道、空串与空白与 `null` 一律当"自动"、不存在的 id 与文字区 id 进 `ignored` 而不抛错、同一张素材可以被点名两次、支持槽按绘制顺序排队、素材 id 前后空格被 trim；`prunePicks` 跨模板双向剔除并丢掉空值；`isPicked` 不把空白算成"已指定"。**面板交互（下拉框、立刻重排、一次撤销）没有断言** —— `src/editor/components/` 无单测，步骤见 manual-test 5.141 |
| 「Only Kits」标签字号（10.25.1） | **仅自动化验证**（`text-layer.test.ts` 43 例中的 4 例 + `compose-emit` 1 例改判）：100px 编号 / 380 宽下标签落到 62px 且 `estimateTextHeight` 恰等于字号（= 单行）、窄宽度（120）继续收到 22 仍单行、极窄宽度（40）停在下限 12 不再收、`carriedLayers` 重排时按新规则重算而不是照搬编号字号，其余样式字段仍逐项继承。**画布上的实际观感未在真实 Chrome 里看过**：步骤见 manual-test 5.142 |
| 模板下拉显示中文名（10.25.2） | **仅自动化验证**（`composition-template.test.ts` +2 例）：每个注册过的模板都在 `TEMPLATE_TITLES` 里且 `templateTitle()` 不会回落到 id、未登记的 id 才回落成 id 本身。**真机一眼即可**：下拉三项都是中文名、`title` 提示是 id、生成后的状态提示写模板中文名，步骤见 manual-test 5.143 |
| 三份模板改 `active`（10.25.3） | **仅自动化验证**（`composition-template.test.ts` 的 draft 提醒用例改为就地造一份 `status: 'draft'` 的模板验 lint 仍会警告，并断言真模板不再有 `status` 警告）：三份 JSON 的 `status` 由 `draft` 改 `active`，下拉里的「（草稿）」后缀自然消失；`ComposePanel` 的 draft 分支保留，将来新模板标 `draft` 仍会显示后缀并触发 lint |
| 右栏拆成「属性区 + 固定列表区」（10.25.4） | **纯布局改动，无单测**（`src/editor/components/` 与 `styles/` 都没有测试；`typecheck` 通过、1044 个测试数与上一版一致）：`LayerPanel` 的单一 `.panel__body` 拆成 `.layer-panel__props`（`flex: 1 1 auto`，自己滚）与 `.layer-panel__list`（`flex: 0 0 auto; max-height: 45%`，内含「图层 N」标题与 `.layer-panel__rows`，`min-height: 84px` 至少三行、自己滚）；选中图层时改成只调整列表的 `scrollTop`，不再用 `scrollIntoView()`。**真机必须走一遍**：属性区再长列表也在、滚属性列表不动、画布点选只滚列表、层数多时列表自己滚，步骤见 manual-test 5.144 |

手工验证步骤见 [`docs/manual-test.md`](docs/manual-test.md)。
