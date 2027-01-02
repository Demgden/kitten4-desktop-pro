# 编辑器性能副本：实现笔记


这个项目不重写编辑器，而是**对官方桌面版打补丁**：从 `C:\Program Files\kitten4-desktop`
整份复制到 `dist/Kitten4编辑器/`，再用 `tools/patch_editor.js` 改掉几个热点。
**功能与安装版完全一致**，安装版本身一行不动。

产物目录里还有一份面向使用者的 `【优化说明】.txt`（24 条，含怎么关掉每一项）。

---

## 功能对照：README 表格背后的原理

`README.md` 只列功能与实测数字，这里把每一项「为什么 / 怎么做」收拢备查：

| 功能 | 原理 |
|---|---|
| 改一次值 395 → 100 ms | `workspace_to_json` 改为单遍收集，不再每层递归把整棵子树并进父对象 |
| 静止 22 → 60 fps | 积木按视口裁剪（含子树包围盒）+ 隐藏控件不渲染 |
| 拖动画布 96 → 51 ms/帧 | 拖拽层搬家、平移节流与事件驱动重建，见阶段 6b / 6d |
| if 加层 13.4 s → 0.22 s | `generate_mutate_op` 子树 diff，`same()` 同时比 `mutation` |
| 整页缩放 | 在 `main/index.js` 接管 `Ctrl` + `=` / `-` / `0` |
| 预览脚本更快 | 同步播放器副本的运行时优化（原生数值运算 / 列表反查缓存 / 控件隐藏不刷新等） |
| 用过搜索后不再持续掉帧 | 搜索索引改增量更新，点击判断不再扫 `innerHTML`，拖动结束不再整库刷新 |
| 搜索能命中函数调用与注释 | 调用块把被调函数名排在参数前（显示 `函数名[…]`）；块注释全文进索引（显示 `[注释：…]`，统一 `#3882FF`），注释增删改实时刷新 |
| 函数栏拼音排序 + 搜索 | `Intl.Collator('zh-CN-u-co-pinyin')` 排序；包装 `flyout.show`，输入时只显示匹配的调用块 |
| 变量 / 列表下拉搜索 | 紧贴积木一侧插搜索框（向下展开在顶、向上在底），打开即聚焦、原顺序不变；**输入过搜索词后** `↑`/`↓` 在结果里循环移动高亮、`Enter` 确认；没打字时退格/删除仍归编辑器快捷键，打过字则本次面板打开期间一直屏蔽 |
| 滚动条贴屏幕边缘可拖 | 外观不变，扩展右/下滚动条的鼠标命中热区：右侧向左扩 28 px、向右接到窗口右缘；底部向上扩 24 px、向下接到窗口下缘 |
| 触控板惯性不串台 / 滑到底即停 | `k4p-ux.js` 全局捕获 `wheel`：到边界或惯性途中滚动目标变了（如下拉关闭后落到积木区）就吞掉余速，停手 140ms 或同区域反向推才恢复；积木区/飞窗/原生滚动/PerfectScrollbar 都覆盖 |
| 首次打开变量/列表积木栏就能抓积木 | 顶部面板 `foreignObject` 的命中区比可见 HTML 大 1.111 倍，首次打开还排在积木后面，挡住第一个积木中心；样式让 `foreignObject` 不接收指针、只有可见面板内容可点 |
| 拖函数头不再误触重命名 | 函数定义积木 NAME 字段在 `mouseup` 上弹重命名框；bundle 补丁检查手势拖动距离/正在拖动就跳过，原地点击仍可改名 |
| 搜索结果跨角色一次点到位 | `decide_jump` 原来切换角色后立刻按块 id 定位（重角色异步加载还没完，找不到就丢）；改为 `__k4pJumpWhenReady` 等目标积木出现后定位+高亮 |
| 注释拖动后切角色不再回退/变形 | 块注释 `reposition` 原来只要块宽 `first_row_width` 和上次记录的 `parent_width_` 不同就把 `relative_position_` 平移一个差值；加载/渲染中间块宽是瞬时值（子块没画完时 110，画完 496），每次重载工作区（切角色）或拖积木重渲染都会把注释偷偷挪 386px，且这种修改不发事件、文档里还是旧坐标 → 切角色回来像回退/变形。现在 `reposition` 只跟随父块平移、不改相对坐标，位置以拖出来/存档里的值为准 |
| 画板保存造型不随造型数变卡 | 画板点「完成」时原来对角色全部造型逐个算 JS MD5（~1MB/s）判断图片有没有变，并且无条件给每个造型发一条 `rotate_center` 文档 op（每条触发一次状态全量深合并）；67 个造型会卡近 1 秒。现在未改动的造型直接比 base64 字符串（同引用 O(1)），旋转中心只写变化过的造型，造型顺序/角色位置/当前造型没变也不再重复写文档 |
| 以本地作品替换 | 「保存」旁加按钮，用本地 `.bcm4` 覆盖当前云端作品内容，`work_id` 不变 |
| 关掉副本不丢工程 | 与安装版共用 `%APPDATA%\electron_for_kitten4`，因此两者不能同时开（单实例锁） |

---

## 基线：官方编辑器（4.11.20）

- Electron 33 + 一条 webpack bundle（`resources/app/build/kitten.<hash>.js`，约 12 MB）
- 编程猫改版 Blockly：`init_svg` / `block_to_dom` / `render` / `update_shape_` /
  `get_all_blocks` / `get_descendants` / `get_relative_to_surface_xy`
- 积木的 `<g>` **按堆叠嵌套**：一个顶层块里装着整条链，`canvas.children` 只有 19 个，
  而 SVG 节点 37814 个（5513 块的测试作品 chipmunk2d）
- 与安装版**共用** `%APPDATA%\electron_for_kitten4`，两边不能同时开（单实例锁会切回先开的那个）

---

## 阶段 6a：三处慢路径

触发问题是「一个角色里积木特别多」时的卡顿 + 改值后出现「神秘状态」。定位下来是三处：

| # | 位置 | 原实现 | 代价 |
|---|---|---|---|
| 1 | `Block.prototype.get_descendants` | 递归 + 每层 `push.apply` 拷贝子数组 | 5000 块链 ≈ 1250 万次 push |
| 2 | `Block.prototype.block_to_json` / `workspace_to_json` | 每层递归 `merge_workspace_data` 把**整棵子树**并进父对象 | 5532 块一次 **395 ms**（改一个值就会触发） |
| 3 | 切角色加载 | `if(块数>=1e3) setTimeout(...,200) else select_workspace()` | 加载与编辑抢同一工作区；异常被 `console.log` 吞 → 值错乱 / 工作区空白 |

补法（`tools/patch_editor.js`，幂等，自动留 `.k4p.bak`）：

- `get_descendants` 改**显式栈迭代**，同级顺序不变（这棵树是 Blockly 的位置基准，顺序错了整块会错位）。
- 序列化走 `src/editor/perf.js`（运行时注入成 `build/k4p-perf.js`）：用 `Object.create(Block.prototype)` 造一个 stub，
  让 `block_to_json` 只吐「自己这一层」，再用 `ws.get_block_by_id()` 迭代拼 connections —— 单遍收集。
- 切工作区 `200` → `0`（只让出一帧把加载提示画出来）；失败重试一次并 `console.error`，不再静默。
- `main/index.js` 头部补四个启动开关（`disable-renderer-backgrounding` / `disable-background-timer-throttling` /
  `enable-gpu-rasterization` / `ignore-gpu-blocklist`）。

> **绝对不要加 `--js-flags=--max-old-space-size=4096`**：这个 Electron 版本（33）加了这个开关页面会直接卡死
> （`alive` eval 一直超时、GPU/Network Service 一起崩）。试过，排除。

实测（5513 块的 chipmunk2d「物理」角色）：

| 指标 | 官方 | 副本 |
|---|---|---|
| 一次 `workspace_to_json` | 395 ms | **100 ms** |
| 输出差异 | — | **0**（`block/conn/cmt` 逐字节一致） |
| 合成 `json_to_workspace` | 7.4 s | 6.0 s |
| 连续改 5 个值 | `[12598, 268, 105, 186, 217]` ms，>40ms 卡顿 60 次 | `[11500, 147, 135, 133, 165]` ms，卡顿 36 次 |
| 渲染像素 | — | 与官方截图**逐像素一致** |

第一次改值仍要 11~14 s，profile 里 **97.6% 是 `(program)` / `(none)`**（非 JS：layout/style/IPC），
也就是「第一次把整个工程写回磁盘」+ 全量重排，不是 JS 能救的。

### 「是不是渲染了太多不必要的积木」——是

`render_blocks_and_comments` 对每个顶层块做 `get_descendants()` 然后：

```js
for (…) init_svg();          // 建 DOM
for (…) update_collapsed(), render(false);   // 全部排版
```

5513 块 → **37814 个 SVG 节点全部建出来并排版**，而视口里同时可见的只有几十块。

测量数据（`_probe/ed_pan*.js`，chipmunk2d 5513 块 / 19 个顶层链 / 37814 节点）：

| 状态 | 每帧 |
|---|---|
| 静止（全渲染） | 39~45 ms（≈22 fps） |
| 静止，画布 `display:none` | **16.7 ms** |
| 静止，工作区清空（0 块） | **16.7 ms** |
| 拖视角（全渲染） | 110~145 ms |
| 拖视角（全部隐藏） | 41 ms |

结论：**静止也在 22 fps**——文档里有个 44×44 的小图标在 JS 里持续写 `transform`（实测 586 次/秒），
它在同一合成层里，把整张 37814 节点的 SVG 一起带进每帧重绘。`will-change` 提升画布层反而更糟
（155 ms，超大纹理）；提升那些小图标无效（SVG 子元素提升到线程合成在 Blink 里不生效）。
所以只能减少「被重绘的节点数」。

---

## 阶段 6b：积木视口裁剪（`src/editor/cull.js` → `build/k4p-cull.js`）

关键结构：**积木的 `<g>` 是按堆叠嵌套的**——一个顶层块的 `<g>` 里装着它整条链（`canvas.children` 只有 19 个），
所以裁剪必须按树走，`display:none` 一个父块会连同整棵子树一起收掉。

做法：

1. 一遍 DFS 把每块的画布坐标/宽高缓存成扁平表（`walkBuild`，20ms，只在结构变化后重建）；
2. 之后每轮只用 `canvas.getScreenCTM()` + 缓存坐标做算术（**1~4ms**），
   比逐块 `getBoundingClientRect` 快两个数量级（后者 5513 块要 390~660ms）；
3. 视口外留 0.5 屏余量，`display:none` + `data-k4pcull` 标记（不和引擎自己的 `display` 语义打架）。

**一个坑**（旧版按方向判定；2026-12-26 已改为子树包围盒，见下）：不能「父块在视口外就整枝收掉」。子树只往**下/往右**长，所以

- 父块在视口**下方/右侧** → 子树只会更远，可以整枝收（`pruned`，子节点直接跳过）；
- 父块在视口**上方/左侧** → 子树可能还在视口里，必须继续往下走。

最初忽略这条，把 19 条链全收了，帧率好看但屏幕上该显示的块被藏了（`badHide=1`）。

实测（5513 块）：

| | 官方 | 副本 + 裁剪 |
|---|---|---|
| 静止每帧 | 39~45 ms | **26~27 ms** |
| 拖视角每帧 | 110~145 ms | 100~110 ms |
| 裁剪单轮 | — | 1~7 ms（重建 20 ms） |
| 截图 | — | 与官方逐像素一致 |

拖视角提升有限，原因：只要可见区里有内容，改画布 `transform` 就得重画可见区；
把整块画布都藏起来才有 41ms 的地板。试过拖拽时连文字一起藏（`102 → 80 ms`，约 22%），
视觉代价太大，没采用。

### 2026-12-26 改进：子树包围盒裁剪 + 事件驱动重建

用户报「florr 这类 8914 块的作品，优化版还是比积木少时卡」。对照实测（同一台机、dist 优化版）：

| 指标 | 延迟渲染 1398 块 | florr 计算器 8914 块（改前） |
|---|---|---|
| SVG 节点 / 整页节点 | 12228 / 16910 | 65139 / 72667 |
| 静止每帧 | 16.7 ms | 16.7 ms |
| 平移每帧 | 25.2 ms | 44.3 ms（打开时视角，屏内 0 块）/ 65.7 ms（内容中心，cull 开）/ 72.9 ms（关） |
| 改值同步 / 下一帧 | 16~40 / 42~80 ms | 65~86 / 148~180 ms（偶发 212 / 393） |
| `workspace_to_json`（补丁后） | 27.3 ms | 143.9 ms |
| cull `build()` | 6.1 ms | 21~36 ms |

两个可优化的点（前两条，2026-12-26 已做）：

1. **旧裁剪只收「在视口下/右」的子树**：内容中心视角下 6265 个可遍历块里 3206 个在视口上/左
   （即使整棵子树都在屏外也不收），只隐藏 749 个；打开时保存视角落在内容右下空白角
   （workspace_offset `-15083,-15668`），屏幕内 0 个块，裁剪什么也没藏，平移仍 44~47 ms/帧。
2. **pointerup/keyup 无条件 dirty**：普通点击、平移松手都会在下一帧全量重建坐标表
   （8914 块 21~36 ms），每次点一下掉 2 帧。

改法（`src/editor/cull.js`）：

- **子树包围盒**：`walkBuild` 时同时记自身 `x/y/w/h` 与 `tf`（transform 串）/`pn`（父节点）/`b`；
  倒序把子节点范围并进父节点，得到每块整棵子树在画布坐标里的 `subMinX/subMinY/subMaxX/subMaxY`。
  `run()` 判定「整棵子树的屏幕包围盒是否完全在视口（含 0.5 屏余量）之外」→ 是就整枝 `display:none`
  （不再分上/左/下/右；simple CTM 走 `a/d/e/f` 快算，一般矩阵留四角兜底）；否则这层不能藏
  （藏父块会连可见子孙一起藏掉）。
  （遍历仍只认 `blocklyDraggable`；shadow 块是 `blocklyShadow` 不在表里，但它们在父块 bbox 内，随父块收放。）
- **事件驱动 dirty**：`ws.add_change_listener(on_change)` 只认会改几何/结构的事件
  （create/delete/change/move/end_drag…），忽略 `IGNORE` 表里的纯 UI 事件
  （selected/click/stackclick/commentOpen/scrollbarSet/warningOpen/scale/flyoutShow/
  category*/simplifiedComment*/FieldFocusChange/contextMenuOpen/context_menu_option/drag_area_change）；`ui` 也忽略。
  `pointerdown` 期间收到变化事件只记 `pending`，`pointerup/pointercancel` 再 dirty 重建（拖动中不逐帧重建）。
- **轻量校验 verifyLight**：`pointerup/pointercancel/keyup`（目标为 INPUT/TEXTAREA/SELECT 时跳过，
  输入框打字不会碰积木，字段改动走 change 事件）且 `!dirty` 时跑：先比 `ws.blockDB_.size`（O(1) 查增删），
  再逐项比 `b.width/height`、`svg_group.parentNode`、`transform` 字符串；有差才 dirty（兜底撤销/重做这类不走监听器的改动）。
  每 30 帧的块数兜底检查保留。`R.verify()` 可手动触发；snapshot 新增 `verifyMs/verifyCount/builds`。

实测（dist 优化版，`--nogpu`；脚本 `_tmp/q_cull2.js`，已留 `_probe/cull_check.js`）：

| | 延迟渲染 1398 块 | florr 计算器 8914 块 |
|---|---|---|
| 被裁剪隐藏的块（独立 geo 核对；`hiddenInView`/`hiddenOnScreen` 均 0） | 1058~1321 / 1398（旧：24） | 8688~8914 / 8914（旧：749） |
| 平移每帧（base / center / 左上 / 右下 / 中上） | 17.8~20.6 ms（旧 25.2） | 16.5~20.2 ms（旧 44.3~65.7） |
| 平移（关裁剪，中心视角） | — | 89.9 ms |
| 普通 pointerup ×4 | rebuild 0，verifyMs 1.7 | rebuild 0，verifyMs 9.5 |
| 改值 change 事件 → build | build +1，buildMs 4.4 | build +1，buildMs 28~39 |
| 直接改 DOM transform 再 pointerup | — | verifyLight 发现 → build +1 |
| 5513 块 chipmunk2d（回归） | — | hiddenOnScreen 全视角 0；平移 p50 20~25 ms（avg 46~57 被裁剪切换帧抬高） |

多视角核对：每个视角都满足「所有屏幕内/余量内的块 `hiddenByCull=0`」，关裁剪对照同样；
`node tools/test_editor.js` 12/12 通过。已知观察：verifyLight 在 8914 块时约 9.5 ms/次（1398 块 1.7 ms），
比旧的全量重建（21~36 ms）便宜但仍是一次点击成本；可选后续是懒校验/按区域校验。

> 改值的 65~86 ms 同步 + 148~180 ms 下一帧（与 `workspace_to_json` 144 ms）属于剩余瓶颈，不在这两刀内：
> `--profile` 下 JS 只占 ~2.8%，90.5% 是浏览器 `(program)`（改字段变宽 → 祖先链重排/写 path）；
> 真正的解法是 DOM 虚拟化，代价大，暂未做。

### 2026-12-29 修复：拖动积木的吸附预览被裁剪隐藏

症状（用户报）：拖动积木靠近别的积木、出现吸附预览时，鼠标拖动的积木下方已经吸附（只是预览）的积木会被错误隐藏。

根因：裁剪表 `flat` 里放的是**建表那一刻**的坐标，而拖动积木时这些几何是瞬时的：

1. 吸附预览用的是一个**插入标记块**（`is_insertion_marker()`，拖起时临时创建的幽灵块）。
   新块默认落在画布坐标原点附近；只要作品内容离原点较远（大作品里很常见），原点就在视口外
   （超过 0.5 屏余量），它会被 `run()` 按「整棵子树都在视口外」标成 `display:none` + `data-k4pcull`。
   等它被挪到目标旁显示预览时，裁剪不重建、还是旧坐标，于是预览（以及它 DOM 下挂着的目标积木）
   一直 `display:none`。
2. 拖动中插入标记让块数 +2，`step()` 里每 30 帧的块数兜底检查会把 `dirty` 置真，于是**拖动过程中**
   就重建了裁剪表；同时预览会把目标栈往下顶开，`run()` 每 20 轮又用旧表刷新 `display`，
   都可能误伤预览/目标积木。

修法（`src/editor/cull.js`）：

- **拖动积木期间冻结裁剪**：`on_change` 收到 `start_drag` 记 `dragBlock=true`、`end_drag` 清掉并 `dirty=true`；
  `step()` 在 `dragBlock || gestureBlockDrag()` 时直接 return（不 build 也不 run）。`gestureBlockDrag()`
  看主工作区和 `get_flyout()` 的 `current_gesture_.is_dragging_block`，也能覆盖从积木栏拖出；
  松手后 `release()` 记 `dirty`，另加一个 `setTimeout(0)` 兜底解冻，防止没收到 `end_drag`。
  拖动画布（`is_dragging_workspace`）不冻结，平移时的裁剪照常。
- **插入标记不进裁剪表**：`walkBuild` 遇到 `is_insertion_marker()` 的块不登记它自己，但**继续带着它的坐标偏移**
  递归它的孩子，保证被吸附的目标积木仍被正常覆盖/显示；即使在拖动外（例如外部强制 `kick`）建表，
  幽灵块也不会被 cull 藏掉。

验证：`tools/test_editor.js --only=cull_drag`（新增回归用例 `cull_drag`）——`ensure_cull_work()` 由 var3
生成远离原点的作品（顶层块坐标 +3000，workspace_offset 补 -2700），再追加一个独立 `wait` 栈作目标；
探针用合成鼠标事件把 warp 栈的底连接对到目标顶连接（走 `last_marker` 那条路径），拖动中强制
`__k4pCull.kick()` 触发建表，断言预览插入标记与目标积木的 `display` 均不为 none、松手后标记清理且重建。
旧版 `cull.js` 在同探针下报「吸附预览被裁剪隐藏」；修后通过。真实 CDP 鼠标探针
（`_tmp/draglive3.js`，`--file=_tmp/var3_far.bcm4`）同样验证了拖动中 `builds` 不再增加、预览可见。
`tools/test_editor.js --static` 6/6 通过。

---

## 阶段 6c：if 加减层卡死（`generate_mutate_op` 子树 diff）

症状：一条很长的 if（`如果[]那么[]` 带两层以上 else if，内部积木多）点一次 **+ / −** 就卡十几秒。

根因不在渲染，而在**撤销栈的 op 生成**：`generate_mutate_op` 收到 mutate 事件后，
把 `get_block_data_by_id()` 拿到的**整棵子树**先全删、再全插：

```js
Object.keys(a.blocks).forEach(k => { removeOp(["connections",k]); removeOp(["blocks",k]) })
Object.keys(s.blocks).forEach(k => { insertOp(["blocks",k], s.blocks[k]) ... })
```

520 块的子树 → 1041 个 op（实测 chipmunk2d 的 `物理` 角色，`desc=520`）→ 13 秒。
而实际变化只有：**if 块自己的 `mutation` 串、1 个新 shadow 块、1 条连接**。

实测一次 `addMutation` 前后，doc 切片与新切片的逐键差异：

| 差异键 | 块数 | 性质 |
|---|---|---|
| `shadows` | 76 | 既有表示差异（XML 属性序），不是这次改的 |
| `is_output` | 102 | 同上 |
| `location` | 36 | 同上 |
| `fields.TYPE` | 74（仅新侧有） | doc 不存默认值 |
| **`mutation`** | **1** | **真正的变化** |

所以按「内容等价」判定（`canon` 归一化掉 `location` / `field_constraints` / `field_extra_attr` /
空值 / 缺键，再做键序无关的深比较），把 1041 个 op 压到个位数。

**三个必须照官方写法来的地方**（否则 op 会被静默丢掉，且不报错）：

1. `TransformToIde.decompose_and_sort_op()` 把 op 拆成 pick/drop，再经 `analyze_path()` 认路
   —— **认不出的路径直接返回 undefined，那一条 op 就没了**。
   所以不能自己发明路径形态（最先想用 `replaceOp(["blocks", id], old, new)` 整体替换，不行）。
2. 只允许官方用过的形状：`removeOp(["connections", p, c])` → `removeOp(["connections", k])` →
   `removeOp(["blocks", k])` → `insertOp(["blocks", k], json)` → `insertOp(["connections", k], {})` →
   `insertOp(["connections", k, ch], v)` → 最后把父连接挂回去。
3. **被重建的块，它到父块的那条连接必须先删再插**（父块不在重建集里时），
   否则整批 op 全废。这是最难发现的一条：op 生成成功、`apply_op_to_doc` 不抛异常、
   `undo_stack_` 也正常，**只有 doc 不变**。所以验证必须读 doc，不能只看 UI。

调试口：`window.__k4pDocOn = 1` 后，`generate_mutate_op` 会把 `r`（doc 切片）和 `s`（新切片）
挂到 `window.__k4pDoc` / `window.__k4pNew`。读 doc 的正路是**在下一次 mutate 调用里取**
（`get_current_ws_json()` 返回的是上一次提交后的状态）；连续两次 mutation 中间判断 doc 有没有跟上，
是唯一能发现「op 被静默丢弃」的办法。

兜底：`okOld` 为假（doc 里查不到该块）时退回官方的全删全插，绝不丢事件。

实测（chipmunk2d，`desc=520`）：

| | 官方 | 副本 |
|---|---|---|
| 加一层 | 13.4 s | **0.22 s** |
| 删一层 | 13.0 s | **0.11 s** |
| 连续加 4 层 | 52.3 s | **0.84 s** |
| 连续删 4 层 | 52.1 s | **0.42 s** |

正确性：加完再删，子树 521 块的 JSON **逐字节回到原样**（`diffBlocks: 0`）；
doc 块数 5513→5514、`mutation` 里的 `elseif` 与工作区一致；
`undo/redo` 序列 `[2,1,2,1]`；加层后 `Blockly.mainWorkspace` 引用不变（没有触发 refresh）。

### 6c-补：`same()` 必须比 `mutation`（多层嵌套加分支 → 编译错误 / 分支消失）

上面那套「内容等价」压缩有个副作用：判等函数 `same(a,b)` 只比 `canon()` 归一化后的内容，
**不看 `blocks[id].mutation`**（它是 XML 字符串，`canon` 把它当普通值原样带过去，
但归一化过程中 `shadows`/`fields` 的差异被抹平后，很多块整体被判「没变」）。

症状（第 2 轮用户实测）：**多层 else-if 嵌套下再加一层分支**，
- 点运行 → `角色编译错误`；或
- 分支显示出去了，**运行一次后自己消失**。

根因链：

1. 加一层 else-if，实际变化只有 if 块自己的 `mutation` 串（`<mutation elseif="N" else="0"/>` 里的 N+1）
   加 1 个 shadow 块 —— 其它键全被判等函数抹成「无变化」。
2. `same()` 返回 true → 该块不产生 `insertOp`/`replaceOp` → **doc 不提交**。
3. 但 UI 层 `mutation` 已经同步（工作区 XML 变了）→ 两边不一致。
4. 编译器读的是 **doc JSON 里的 `mutation`**（不是工作区），拿到旧的 `elseif="N"`
   → 解析出的分支数与实际积木数不符 → `角色编译错误`；
   若中途某次回写拿工作区状态覆盖回来，多出来的分支就从 doc 里被刷掉 → **分支消失**。

修法（`tools/patch_editor.js`，`MUT_NEW` 段）：

```js
// 把 mutation XML 串解析成「属性 → 值」再排序拼回；跳过 xmlns，丢掉空值和 "0"
// （只改 elseif 层数时，只有这里能看出差别）
var mutSig = function(b){ /* ... */ };
// 修复前：var same=function(a,b){return eq(canon(a),canon(b))};
var same = function(a,b){ return mutSig(a)===mutSig(b) && eq(canon(a),canon(b)) };
```

A/B 复现：把 `same()` 还原成旧版放进 `_tmp/k4old`（同 bundle，只换这一行），
用 `_probe/ed_n7.js`（在已有 2 层 else-if 上再加 2 层）→ 点运行 → `ed_n10.js` 读
`docMut` / `wsMut` / `elseif` / `desc` 四项对比：

| | doc 里的 elseif | 工作区 elseif | 编译 |
|---|---|---|---|
| 旧版 `same` | 2（过期） | 4 | 角色编译错误 / 分支被刷掉 |
| 新版 `same` | 4 | 4 | 正常，运行后仍为 4 |

注意：只要判定「有变化」就必须**连 `mutation` 一起写进 doc**，不能只补新 shadow 块 ——
否则 op 应用成功、doc 也变了，但 `mutation` 还是旧值，症状不变。

### 6c-补2：`eq()` 判等必须对称（`lists_get_value` last→first 后拖变量 → 编译错误）

症状（`florr-重置版-latest.bcm4`）：官方编辑器 / 本副本点「开始」报
`当前角色编译错误，请重试`，播放器却能正常编译。工作区 JSON 看起来正常，
但保存的 doc 里 `lists_get_value`（TYPE=first）的 INDEX 输入同时挂着两条连接：
一条 `math_number` 影子（`input_type:"value"`）和一条 `variables_get`（`input_type:"statement"`），
`blocks[父].shadows` 里还缺 `INDEX`（也缺 `ITEM`），编译器校验 `k()` 按「重复 input_name」抛错。

根因链（`MUT_NEW` 的 `same()` ← `eq()` 只查旧键）：

1. `lists_get_value` 从 `last`（只有 VAR 输入）切回 `first`：`addMutation()` 补回 INDEX 影子并触发
   mutation 事件；事件里的 `new_json` 含 `shadows:{VAR,INDEX,ITEM}`，其中 INDEX 是非空影子 XML。
2. 但 doc 里旧块 `shadows` 全是空串（`{VAR:""}`），`canon()` 会把空串/空对象整个丢掉
   → 旧块 canon **没有 `shadows` 键**；新块 canon 有 `shadows:{INDEX:"..."}`。
3. 旧 `eq(canon(old), canon(new))` 只遍历 `old` 的键、不检查 `new` 多出的键 → 判「没变」
   → 父块 JSON 不替换，doc 里父块仍是旧 `shadows`（无 INDEX），但新影子块和连接照样插入。
4. 用户再把变量积木拖进 INDEX：`generate_connect_op` 用 `parent.shadows["INDEX"] ? "value" : "statement"`
   推断输入类型，看到缺 `shadows.INDEX` → 当成 `statement`，且 `delete_shadow` 只在 `value` 时执行
   → 旧影子没删、新连接又插进去 → 两条 INDEX 连接 → 编辑器和官方编译都报错。
   播放器不跑编辑器这套 `k()` 校验，且编译按积木树/字段走，所以照常能编译。

修法：`eq()` 改成对称深比较——先比 `Object.keys` 数量，再逐键比（`MUT_NEW` 内）。

回归：`tools/test_editor.js` 新增 `mut_lgv` 用例（var3 测试作品：新建 `lists_get_value` →
切 `last` → 切回 `first` → 把 `variables_get` 连进 INDEX → 借下一次 mutation 抓 `__k4pDoc`），
断言 doc 父块 `shadows.INDEX` 非空、`connections[父]` 只有变量块一条且 `input_type:"value"`。

数据修复（已做，备份在 `_tmp/florrfix/florr_original_backup.bcm4`）：`计算器` 角色里两处
（`WVaDTWGPqNZExhYQTpBi.INDEX`、`Ye9992DvL3iSWxwRJdSK.INDEX`）删掉残留的 `math_number` 影子块，
补回父块 `shadows.INDEX`（保留原影子 XML），把 `variables_get` 连接类型改回 `value`。

---

## 阶段 6d：拖视角（平移）与不可见控件

阶段 6b 之后静止帧率好看了，**但拖视角还是每帧 100ms 上下**。

### 合成层是死路（别重复试）

| 平移方式 | 每帧（5513 块，同位置同轨迹） |
|---|---|
| `transform` 属性（官方） | 96 ms |
| `style.transform`（CSS，无提升） | 94 ms |
| `style.transform` + `will-change:transform` | **217 ms** |
| `translate3d(...)` + `will-change:transform` | **210 ms** |

`will-change` 会让 Chrome 把整个 block canvas（逻辑尺寸 4766×20487）raster 成一张层纹理，
远超 GPU 单边限制，每帧都在丢弃/重建 tile，比直接重绘还慢一倍。

**但属性 → CSS 本身仍有价值**：改 `transform` 属性会让整棵 SVG（37814 节点）layout 脏，
`cull` 每帧读 `getScreenCTM()` 会把它 flush 出来；CSS transform 不触发 layout。

### 落地写法（`patch_editor.js` 的 `pan` 步骤，4 处）

```js
// attribute 只留 scale（get_scale() 还要读它），平移写进 style
a = "translate(0, 0) scale(" + this.scale + ")"
n = "translate(" + e + "px," + t + "px) scale(" + this.scale + ")"
c.getAttribute("transform") !== a && c.setAttribute("transform", a);
c.style.transform = n;
```

要点：

1. **CSS transform 覆盖 attribute**（不是叠加），所以 style 里必须写完整的 translate + scale。
2. attribute 的 translate **必须归零**。`utils.get_relative_xy()` 会把 attribute 的 translate
   和 style 里的 translate **都加上**，留着旧值就是双倍偏移。
3. 另外两处同源代码要一起改：`reset_drag_surface()`（拖积木结束写回画布）、
   `set_scale()` 里那个 `replace(/scale\([0-9\.]+\)/)` 的正则（style 也要跟着改）。
4. 不要给画布加 `will-change`。

正确性（chipmunk2d，与官方逐项比对）：`getScreenCTM` / `getBoundingClientRect` /
`utils.get_relative_xy` / 每个积木的 rect / `get_svg_xy` **差异全为 0**；
平移 400px 后 CTM 与积木 rect 同步 +400；`set_scale(1.15)` 后 attribute 与 style 的 scale
一致、`get_scale()` 读到 1.15；截图与官方逐像素一致。

### 真正的两个瓶颈

**一、隐藏控件还在跑动画**（`src/editor/quiet.js` → `build/k4p-quiet.js`）

左侧「页面/图层」按钮切走后是 `opacity:0 + translateY(-20px)`，但仍在渲染树里。
每个按钮里有一个 44×44 的 `<svg>`，里面 12~45 个 `<g>` **每秒写 8500 次 `transform`**
（MutationObserver 实测 1.2s 内 10274 次）。这些写入让整页每帧重绘。

| 处理方式 | 静止每帧 |
|---|---|
| 原样 | 30 ms |
| `visibility:hidden`（本来就 hidden） | 38 ms |
| 按钮 `will-change` | 32 ms |
| `contain:paint` | 37 ms |
| **`content-visibility:hidden`** | **16.7 ms** |

`content-visibility:hidden` 跳过子树的 style/layout/paint，**元素框和 CSS 过渡都保留**，
所以切页面时的淡入淡出不受影响。规则：

```css
[class*="page_btn_item"][class*="hidden"]{content-visibility:hidden}
```

**二、裁剪自己把拖视角拖慢了**

cull 每帧重算并 toggle `display`，每次 toggle 都让 SVG 子树重新 layout：

| cull 更新频率 | 拖视角每帧 |
|---|---|
| 每帧 | 64~98 ms |
| 每 3 帧 | 47~52 ms |
| **每 6 帧** | **44 ms** |
| 冻结（不更新） | 44 ms |

所以 `cull.js` 加了 `R.every = 6` 的节流：`sig` 变了也要等到 `tick % every === 0` 才跑
（`sig` 不提前更新，否则下一帧就 `s === sig` 直接 return，永远等不到）。
留 0.5 屏余量，100ms 内的拖动距离远小于缓冲，看不出差别。

顺带否掉一个方向：**把 margin 调小反而更慢**（0.5 → 33ms，0.1 → 42ms，0.02 → 46ms）——
余量越小，边缘积木进出视口越频繁，`display` 切换次数反而变多。

### 踩坑：拖拽层搬家时 style 没清零（「按下鼠标视角猛跳一下」）

平移改到 CSS 之后，`attribute` 恒为 `translate(0, 0)`，真实位置只在 `style` 里。
但拖动画布时官方会把整块画布搬进 **workspace drag surface**（`set_contents_and_show()`），
搬家用的是：

```js
i.firstElementChild.setAttribute("transform", "translate(0, 0) scale(" + r + ")")
```

它只重置 **attribute**，不管 style。于是：

- 搬进 surface 的一瞬间，style 里还留着上一个 scroll 的 `translate(-62px, -79px)`；
- CSS 覆盖 attribute → 内容多偏一个旧 scroll；
- 视觉上就是**按下鼠标跳一下、松开又跳回来**，拖动过程反而正常（偏移恒定）。

积木少时必现（几十块时 `use_workspace_drag_surface_` 走 surface 路径）；
积木多（chipmunk2d 5513 块）实测 `surf=0`，走普通 `translate()`，所以没症状 —— 这就是
「积木多没问题、积木少有问题」的来源。

修法：`set_contents_and_show()` 里连 style 一起清零（`patch_editor.js` 的 `PANSURF_*`）。

```js
i.firstElementChild.style.transform = "translate(0px, 0px) scale(" + r + ")";
```

实测（预瞄 28 块，鼠标 -100,-50）：修前按下 80ms 积木就偏 (-70,-83)；
修后按下只跟手 (-8,-3)，松手累计 (-100,-49)，停止时无二次跳动。
`set_scale(1.35)` 下同样对齐。chipmunk2d 回归不变。

### 合计（chipmunk2d 5513 块，同一初始位置、同一段拖动）

| | 官方 | 副本 |
|---|---|---|
| 静止 | 30~38 ms（26~33 fps） | **16.7 ms（60 fps）** |
| 拖视角 | 96 ms（10 fps） | **51 ms（20 fps）** |

---

## 阶段 6e：整页缩放（让 UI 密度接近网页版）

编辑器自带的缩放只作用于**积木区**（Ctrl+滚轮 / 右下角百分比），侧栏、顶部工具栏、
弹窗、角色列表都是固定像素，大屏上这些固定尺寸的 UI 占比就很大。
网页版可以整页 Ctrl+- 缩小，桌面版做不到。

做法是 Chromium 的页面缩放，`webContents.setZoomFactor(f)`：
CSS 像素整体变小、布局重新排版，跟浏览器 Ctrl+- 的表现一致。

| 项 | 值 |
|---|---|
| 快捷键 | `Ctrl+=` / `Ctrl+-` / `Ctrl+0`（复位 100%），步进 0.05 |
| 范围 | 0.5 ~ 2.0 |
| 持久化 | `userData/k4p-zoom.json`（`{factor: 0.85}`），独立文件，不影响安装版 |
| 入口 | `main/index.js` 顶部的 `MAIN_ZOOM` IIFE（`patch_editor.js` 的 `main` 步骤） |

实现要点：

1. `app.on("web-contents-created")` 里给每个 wc 绑 `before-input-event`，
   命中就在**主进程**改 factor，`ev.preventDefault()` 拦掉页面默认行为。
2. `dom-ready` + `did-finish-load` 各应用一次（赶在首屏重排前设上，避免闪一下）。
3. `setVisualZoomLevelLimits(1, 1)` 关掉触控板捏合缩放，避免两套缩放打架。
4. 每次按键写一次 json（几十字节），顺手在页面里弹一个 0.8s 的 `界面缩放 85%` 提示。

实测（预瞄，系统 DPI 125%，窗口 1280×800）：
`1.00 → 0.85` 时 `documentElement.clientWidth` 1266 → **1490**，
`clientHeight` 788 → 898，整页元素同比缩小；积木区右下角那个百分比仍是独立的 100%。

> 测试提示：CDP 的 `Input.dispatchKeyEvent` 能触发 `before-input-event`
> （`_probe/ed.js --combo=ctrl+-:3`），不用手点也能验快捷键。

---

## 阶段 6f：以本地作品替换云端（`src/editor/cloudswap.js` → `build/k4p-cloudswap.js`）

痛点：作品「另存为」本地 `.bcm4` 之后，再打开就是**另一个项目**（`work_id` 被清空），
改完没法写回原来的云端作品，只能另外发一个新作品。

做法：在顶栏「保存」旁边加一个**以本地作品替换**，把当前云端作品的内容换成本地文件的内容，
但**保留 `work_id`**；之后按原来的「保存 / 更新」就把本地内容写回同一个云端作品。

### 为什么能这么简单

官方「打开本地作品」走 `project_load/load_bcm_by_file`，进 saga 第一句就是
`Object(h.b)()`（`1vbn` 的 reset：清 `project_id`、`work_name`、预览、发布状态）——
所以打开本地文件就变成新项目了。

而 `project_load/load_bcm_json` 这条 action 的 payload 支持 `retain_bcm_info`：

```js
if (!t.retain_bcm_info) Object(h.b)();     // 只有不 retain 才清作品信息
```

于是整件事就是一次 dispatch：

```js
store.dispatch({
  type: 'project_load/load_bcm_json',
  payload: { bcm_json: json, retain_bcm_info: true },
});
```

后续换文档、重建 theatre/工作区全走官方 saga，不碰保存链路，也不用自己拼上传请求。
保存那边（`POST <creation_api>/kitten/r2/work`）本来就读
`get_state().project_state.work_id`，`work_id` 留着就自动覆盖同一个作品。

### 实现要点

| 环节 | 做法 |
|---|---|
| 找 store | 从 `#root._reactRootContainer._internalRoot` 遍历 React fiber，找 memoizedProps 里带 `dispatch`+`getState` 的对象（页面没有暴露 store，但 `nodeIntegration` 开着，`window.require('fs')` 能直接读文件） |
| 按钮 | 按顶栏叶子节点文本找「保存」，取它的 `btn-wrap` 外层，插一个同高同圆角的灰底按钮；每 300ms~1.2s 检查一次，被 React 重渲染带走就补回来 |
| 选文件 | 自己建一个 `input[type=file]`（`id=k4p-swap-input`，`accept=.bcm4,.bcm`），`change` 后优先用 `fs.readFileSync(file.path)`，拿不到 path 再退 `FileReader` |
| 确认 | 自建弹层，不用 `window.confirm`（会阻塞渲染线程，CDP 里也不好点） |
| 完成提示 | 复用底部 toast，提示「已载入 xxx，点保存或更新写回云端作品」 |

### 实测（作品号 337262351，`examples/新的作品.bcm4` 的副本，角色改名为 `SWAP角色`）

| 步骤 | 结果 |
|---|---|
| 打开云端作品 | `work_id=337262351`，16 块，角色 `编程猫跳跳` |
| 点按钮 → 选 `swap_src.bcm4` → 确认替换 | 角色变 `SWAP角色`，`work_id` 仍是 337262351，`work_name` 不变 |
| 点「保存」 | `project_state.timestamp` 1795186215000 → 1795186630836（POST 已发） |
| 全新开一个编辑器再打开该作品 | 角色 `SWAP角色` —— 云端确实被覆盖 |
| 再用同一按钮换回原文件 + 保存 | 角色回到 `编程猫跳跳`，作品恢复原状 |

### 坑

- **页面里不止一个 `input[type=file]`**：应用自己的「打开电脑文件」也有一个，且排在前面。
  自动化测试用 `querySelector('input[type=file]')` 会命中它，结果走成官方那条路
  （内容换了但 `work_id` 被清空）。自己的 input 必须带 id。
- **别用 `window.confirm`**：Electron 里是阻塞式对话框，CDP 注入的脚本会一直挂着。
- 内容完全一致时没有「变化信号」（指纹看角色名 + 块数），所以等待循环最多等 3.2s 就往下走。

### 开关 / 调试

| 项 | 说明 |
|---|---|
| `?k4p_swap=0` / `localStorage.k4p_swap='0'` | 关掉这个功能（不注入按钮） |
| `window.__k4pSwap.snapshot()` | `{on, busy, swaps, btn, work_id, work_name, last_file, last_work, err}` |
| `window.__k4pSwap.swap('D:/x.bcm4')` | 跳过选文件和确认框，直接换（脚本/应急用） |
| `window.__k4pSwap.off()` / `.on_()` | 移除 / 补回按钮 |

局限：替换的前提是**当前已经打开一个云端作品**（要先联网打开），
替换后即使断网也能继续编辑，联网后按「保存」即可写回。

---

## 阶段 6g：浮层拖拽排序的绿线预览「只有 80% 缩放是准的」

症状（用户报）：变量 / 列表积木浮层里那一排可开关的变量 / 列表，拖动排序时
**位置预览绿线**相对鼠标上下左右都偏，松手后**实际落点**也错；
只有界面缩放 80% 时一切正常。

### 根因：`getRect` 把 rect 除了 `devicePixelRatio`

浮层里的三个排序列表（变量 / 声音 / MIDI）都用同一个第三方拖拽库（Sortable + guides）：

```js
new Sortable(container, { draggable: '.variable_drag_box', delay: 300,
  guides: { guidesDir: 'x', padding: 5, width: 290,
            isInForeignObject: Object(te.j)(), guidesDom: this.guides } })
```

`te` 模块导出的 `j` **不是**「是否在 foreignObject 里」，而是
`navigator.platform` 含 `win32` —— 也就是 `isWindows()`。Windows 上恒为 `true`，
于是库里的

```js
getRect = function (el, isInForeignObject) {
  if (isInForeignObject) { const d = devicePixelRatio, r = el.getBoundingClientRect();
    return { x: r.x/d, y: r.y/d, width: r.width/d, ... } }
  return el.getBoundingClientRect();
}
```

每次取 rect 都除以 DPR。而绿线是 `document.body.appendChild()` 进来的
`position: fixed` 元素（实测 `parent === body`），坐标就是视口 CSS px；
命中判定（`mouseClosest` / `guidesTargetIndex`）比的也是 `clientX / clientY`。
两边同一坐标系，**不该再除 DPR**。

- DPR = 1 时除法是 no-op → 唯一正确的那档；
- 本机 125% DPI：页面缩放 100% → DPR 1.25，页面缩放 **80% → DPR 1.0**（1.25×0.8），
  所以正好只有「缩放 80%」正常。

### 实测（`_probe/varpos1.js`，三行变量 v1/v2/v3，把 v2 拖到 v1 上方）

| 页面缩放 | DPR | 绿线 `translate3d` | 应到位置 | 松手后顺序 |
|---|---|---|---|---|
| 100% | 1.25 | **(448, 137)** | (596, 126) | v1,v2,v3（没动） |
| 80% | 1.0 | **(728, 126)** | (728, 126) | **v2,v1,v3** ✔ |
| 90% | 1.125 | 修前未测（必然偏 11%） | — | — |

偏的方向是「向视口左上角按 1/DPR 收缩」，所以鼠标离原点越远偏得越多，
上下左右一起偏 —— 和用户描述一致。落点错是因为 `guidesTargetIndex` 拿
`clientY` 去比 `rect.top/DPR`，判出来的目标行是源行自己。

### 修法（`tools/patch_editor.js` 的 `guide` 步骤）

```js
// 形参保留（调用点不用改），直接给原始 rect
const GETRECT_OLD = 't.default=function(e,t=!1){if(t){const t=window.devicePixelRatio,...}}return e.getBoundingClientRect()}';
const GETRECT_NEW = 't.default=function(e,t=!1){/*k4p-guide*/return e.getBoundingClientRect()}';
```

`getRect` 在这个库里只有三个调用点（`mouseClosest` / `guidesTargetIndex` /
guides 定位），全都在视口坐标系里工作，所以去掉除法是全局正确，不是局部打补丁。

修后复测（同一段拖动）：

| 页面缩放 | DPR | 绿线 | 落点 |
|---|---|---|---|
| 100% | 1.25 | (596, 126) ✔ | v2,v1,v3 ✔ |
| 90% | 1.125 | (655, 126) ✔ | v2,v1,v3 ✔ |
| 80% | 1.0 | (728, 126) ✔ | v2,v1,v3 ✔ |

> 积木区（右下角那个百分比）不影响这条路径：实测 173% / 200% 时浮层面板的
> `rect.width === offsetWidth`、`transform: none`，而且打开浮层后再去滚画布，
> 浮层会直接关掉，所以「浮层拖动时画布缩放」这个组合不存在。

验证脚本：`_probe/varpos1.js`（`--file= --zoom= --canvas= --dump --dry`）。
注意它的启动参数带了 `--no-sandbox --disable-gpu --in-process-gpu`，
本机（无 GPU 会话）不加这几个 GPU 进程会 `exit_code=5` 直接退出。

---

## 阶段 6h：从播放器同步运行时性能补丁（步骤 `num` / `rt` / `df` / `wdg` + `thr`）

编辑器 bundle（`kitten.<hash>.js`）里内嵌的运行时和播放器 `player_v2.<hash>.js` 是同一套官方代码，
只是按各自的 webpack 产物重新压缩过（压缩变量名不同）。所以播放器 `tools/patch_*.js` 的补丁
不能直接套用，要按编辑器 bundle 的锚点逐个适配：

| 编辑器步骤 | 来源（播放器） | 改动 |
|---|---|---|
| `num` | `patch_num.js` + `patch_rt.js` 的 NEW_NUM | 数值分派器 `h(e,t,n)`：原生快路径（默认开，`window.__k4pNative(0/1)` 切换）、整数快路径、12 位小数收敛；暴露 `window.__k4num` |
| `rt` | `patch_rt.js` | `get_list_id` WeakMap 缓存 / `Promise.resolve(o)===o` → `o instanceof Promise` / `_wall_clock_now` 绑定一次 / `step_iteration_yield` 每 64 次迭代查时钟 / `must_yield`、`step_after_potential_blocker` 短路 / `get_var_or_list` 只查一次表 |
| `df` | `patch_df.js` | provider（3 参数表）：`math_arithmetic` 整数快路径、`lists_replace` 合法下标直接赋值（小数 / 越界仍走 `splice`）、`change_variable` 整数加减 |
| ~~`blk`~~ | ~~`patch_blocks.js` 的 SAFE~~ | **已撤销**：播放器当前未应用该组（`patch_blocks.js status` 全 ✗），只在编辑器中的应用会改变 `AND/OR` / `EQ/NEQ` 的求值结果，导致「克隆体 + 多层嵌套函数」里画笔进程被关掉。保持与播放器一致。 |
| `wdg` | `patch_widget.js` | `update_variables` / `update_lists` 跳过隐藏控件（记 `__k4pPend`）、控件 `set_visible` 变可见补刷、`VariableWidget.set_value` 先比 `String(v)` |
| `thr` | 播放器主进程同步（上一轮） | 主窗口 `webPreferences` 补 `backgroundThrottling:!1` |

> **时钟补丁移植修正（2026-12-19）**：上面 `rt` 里的 `_wall_clock_now` 一开始照着播放器字面翻成了
> `e.prototype._wall_clock_now=function(){return window.__k4now||(window.__k4now=…)}`，
> 返回的是**绑定后的函数对象**而不是时间戳，于是所有 `wall_clock_now()` 比较都变成 `NaN`，
> warp 时间片永远不会到点让出，克隆体 + 多层嵌套函数跑着跑着就被关掉（画笔进程停更）。
> 播放器原文是 `prototype._wall_clock_now=window.__k4now||(window.__k4now=…)`（直接把方法绑到缓存函数）。
> 已按播放器写法修正；A/B 实测：全关同步补丁 → 异常消失，只开 `rt` → 异常出现，
> 只剩 `get_list_id` 缓存 → 消失，只修时钟后全开 → 消失。

**没搬的**（播放器专属，编辑器里没有对应结构）：`patch_loader.js`（独立错误窗口
`__k4pShowRuntimeError` / errbridge、`__k4pLegacyList`、造型加载进度、MIDI catch）、
`compile.js`（OptiCompiler 代码生成改写）、`profiler.js`、`server.js` / `main.js` 的离线缓存。

**适配时的名字对照**（编辑器 bundle 的压缩名和播放器不一样）：

- 数值分派是 `function h(e,t,n)`：`e=A, t=B, n=OP`（播放器是 `f(t,e,n)`，两边顺序别抄反）；
  `d[n]` = Decimal 运算表、`p[n]` = 原生运算表、`i.Decimal`、`r.isNumber`；`catch` 形参本来也叫 `r`，新代码改成 `x`
- `get_list_id(e,t)`：`e` = 数组、`t` = entity id（`this.entity_variables[t]`）
- `step_iteration_yield` 里局部变量叫 `t`（播放器里叫 `e`）
- provider 表在 `math_arithmetic:function(e,t,n)` 那一块，里面的 `t` 是该工厂函数的 `runtime_manager`
- `must_yield` / `step_after_potential_blocker` 挂在 `e.prototype.*`

**验收**：

- `node --check` 过 bundle 与 main/index.js；
- 在 `_tmp/edchk`（由 4 个官方 `.k4p.bak` 拼出的原版目录）`--target=` 重打 → 8 个产物与 dist 逐字节相同；
  `--restore` 后回到官方原版、无残留（dist 里的 `.k4p.bak` 始终是官方原版）；
- 探针（本机无 GPU 会话要加 `--nogpu`，它补上 `--no-sandbox --disable-gpu --disable-gpu-sandbox --in-process-gpu`）：
  `_probe/ed.js --nogpu --file=_probe/var3.bcm4 --wait=12000`，点左下「开始」→ `window.__k4pNative` 是 function、
  `window.__k4num` 存在；原生模式跑 12 秒界面保持「积木运行中，点击停止」、控制台无 EXCEPTION；
  `--early` 里设 `window.__k4pNativeDefault=0` 跑小数回退路径 6 秒同样正常；`__k4pNative(0)/(1)` 来回切正常。

---

## 阶段 6i：全局积木搜索用过一次之后，正常编辑也掉帧（`srch` 步骤 + `k4p-search.js`）

症状（用户报）：用工具栏的积木搜索（或 Ctrl+F）搜过一次、结果出来之后，哪怕不再碰搜索框，
只是像平时一样编辑积木，帧率也明显下降；积木越多越明显，点一下画面就卡一下。

搜索组件的 change 监听 / 索引管理器只在**第一次搜索**时初始化（`t.init()`），之后一直挂在
`Blockly.mainWorkspace.add_change_listener` 上 —— 所以「搜过一次」之后，每次编辑 / 点击都在为搜索付费。
实测（单角色 5251 块，CDP 探针 `_probe/srch3.js`，同步耗时，避免窗口被遮挡时 rAF 节流到 1Hz）：

| 操作 | 官方（搜过之后） | 副本（修后） |
|---|---|---|
| 点击（body / 点在工作区 SVG 上） | 164.9 ms / **975.7、1072.9 ms** | 0.5 / 1.2、0.3 ms |
| 改一次 math_number 值（事件同步处理） | 120~230 ms（其中整库 `workspace_to_json` 60~73 ms/次） | 58~69 ms（与未搜索时相同；增量 json 0.4~0.8 ms/次） |
| 拖完积木（`end_drag` 事件） | 63.9 ms（整库序列化 49.6 ms + 逐块重建抽文字） | 7.1 ms |
| 搜一次（建索引） | 2.3 s | 3.1 s（同量级，建索引方式未改） |

五处根因（都在 bundle 的搜索组件里，`tools/patch_editor.js` 的 `SRCH_EDITS`，标记 `/*k4p-srch:…*/`）：

1. **每次积木变化整库序列化**：`update_blocks(ids)` 为了拿被改那几块的数据，调用
   `Blockly.json.workspace_to_json(Blockly.mainWorkspace)` 序列化整个工作区（5513 块约 100 ms）。
   改成调用注入脚本 `src/editor/search.js` 的 `window.__k4pSearchJson(ids)`：只序列化
   「搜索文字提取真正会读的部分」—— 根块自己那层（仍由官方 `block_to_json` 用 stub 只吐一层，
   与 `perf.js` 同一招）+ 它的影子子块（递归）；输入连接上的非影子子块只放 `{is_shadow:false}` 占位
   （官方 `get_block_text` 只读这一下 `b.is_shadow`）。结构 / 字段与官方逐字节一致；出错自动退回
   `workspace_to_json(整库)`（`__k4pSearch.fallback` 计数）。
2. **每次拖完积木重算全部块**：change 监听的 `end_drag` 分支把 `get_all_blocks()` 的所有 id 当 CHANGE
   送进 `refresh()` → 整库序列化 + 逐块 `assemble_data`（重建 Blockly 块抽文字）。拖拽不改变积木文字，
   分支改为 `break`。唯一例外：把块插进 / 拔出带影子的输入会改变父块的「…」/影子文字，这部分等
   父块下一次被编辑时才刷新（按父块自身文字仍能搜到它）。
3. **点击面板外时对整条事件路径做 `innerHTML` 大字符串比较（最大的一处）**：
   `remove_highlight_when_click_outsides(e)` 里 `e.composedPath().find(x => x.id === 'search_result_item'
   || x.innerHTML === Blockly.Msg.COLLAPSE_BLOCK || x.innerHTML === Blockly.Msg.EXPAND_BLOCK)`。
   `innerHTML` 会序列化整棵子树，而事件路径里有 `body` / `#root` / 整块积木 SVG（5251 块时上万节点）
   → 点一下画布近 1 秒。该监听在 `show_result_panel()` 时挂到 `document` 上，结果面板不关就一直生效。
   改为只对叶子元素比 `textContent`：`!!e.children && 0 === e.children.length && (e.textContent === …)`
   （原实现能命中的本来就是纯文字叶子节点，等价）。
4. **无条件 `forceUpdate` 搜索面板**：`remove_highlight_of_panel_and_workspace()` 在每次 click /
   start_drag / change / delete 时都会 `component_force_update()`（React 重渲染整个搜索结果列表），
   而且 `workspace_focused_block_id` 从不清理，定位过一条结果后每次点击都会走一遍。
   改为：先记下 `panel_selected_block_set_position` / `workspace_focused_block_id` 是否非空，
   清空 `workspace_focused_block_id`，只有原来确实有选中时才 `forceUpdate`；重置样式加 try/catch。
5. **删块整表克隆索引**：`remove_blocks(ids)` 对每个 id 做 `lodash.omit` 克隆整份 5000+ 键的
   `block_dataset` / `block_extra_dataset`（O(块数×删除数)）。改为原地 `delete`。

开关 / 验证：

- 关掉搜索增量 json：`?k4p_srch=0` 或 `localStorage.k4p_srch='0'`（只退回第 1 处的整库序列化，其余 4 处仍生效）。
- `window.__k4pSearch.snapshot()` → `{on, calls, blocks, fallback, err}`。
- 探针：`_probe/srch3.js`（同步口径耗时，含假 `end_drag` 事件 / 删一个块）、`_probe/srch4.js`
  （增量 json 与整库 json 逐字段比对 + 11 个关键词真实搜索 + 新建块改值后再搜）。
- 正确性实测（`_tmp/k4base` 未打补丁 vs `_tmp/k4probe` 已打补丁，同样的作品与脚本）：
  `_probe/var3.bcm4` 的 11 个关键词搜索结果、新建块改值后的搜索结果逐项相同；增量 json 抽检
  （var3 全 16 块、`_tmp/single1200.bcm4` 52 个随机块及其影子子树）与官方 `workspace_to_json`
  逐字段 0 差异；`fallback=0`。
- 计时对比作品：`_tmp/single1200.bcm4`（单角色 1168 块）、`_tmp/single5400.bcm4`（单角色 5251 块），
  由 `_tmp/gensingles.js` 克隆 `_probe/var3.bcm4` 的 start 链生成（不入库）。
- 从 4 个官方 `.k4p.bak` 重打到 `_tmp/k4chk`，9 个产物与 dist 逐字节相同；`--restore` 后
  `k4p-search.js` 被删除、无 `.k4p.bak` 残留。

> 环境提示：本机探针副本曾因没带 `--nogpu`（无 GPU 会话）启动即退，CDP evaluate 挂到 240s 超时，
> 看上去像「页面卡死」；另有窗口被遮挡时 rAF 被节流到 1Hz（约 1000ms 一帧），所以耗时测量一律用
> `performance.now()` 同步口径，不要等 rAF。

---

## 阶段 6i 补充（同日）：搜索范围加上函数调用与块注释（仍在 `srch` 步骤内）

用户要求：搜函数名时别只搜到定义头，还要能搜到调用它的地方；块注释也纳入搜索。

原因（官方搜索文字提取 `JpgZ` 的 `assemble_text` / `get_block_text`，按 JSON 重建临时块抽字段）：

- 函数调用块 `procedures_2_callnoreturn` / `procedures_2_callreturn` 的显示名字段 `NAME` 是
  `FieldLabelSerializable`（真值是 mutation 里的 name），重建的临时块 label 是空串，也不走
  FieldNumber/FieldTextInput 分支 → 调用块索引文字是**空的**，所以搜函数名只命中定义头。
- 块注释在 JSON 里只是 `blocks[id].comment = 注释 id`，文字在同份 JSON 的 `comments[id].text`。
  删除块注释时 `comment.dispose()` 先同步发 `element:"comment"` 事件、之后 `set_comment_text` 才
  把 `this.comment = void 0`；新建时构造函数先发事件、之后才赋值并 `set_text`，所以监听里当场刷新会读到旧状态。

改法：

- `src/editor/search.js` 新增 `window.__k4pSearchText(blockJson, wsJson, result)`：
  调用块把被调函数名（`fields.NAME`，缺省从 `mutation` 的 `name="…"` 解析）追加进显示/匹配文字；
  块注释把全文追加进匹配文字、显示文字追加 `[注释：前 30 字…]`；统计 `textCalls / fnRefs / commentHits`。
- bundle 3 处（`SRCH_EDITS`，标记 `/*k4p-srch:text|comment|commentDefer*/`）：
  1. `assemble_text` 在 `get_block_text` 后调 `window.__k4pSearchText(n,t,i)`（`n` 是块 JSON，不是 `t[e]`）；
  2. `handle_block_change(e)` 查不到块时用 `get_element_from_db(e)` 拿注释对象再 `get_parent_block()`，
     并把兜底 `n=[e]` 改成 `n=[t.id]`（注释 id ≠ 块 id）；
  3. change 监听里 `element` 为 `comment` / `comment_text` 的刷新延后到 `setTimeout 0`。
- 增量 JSON（`__k4pSearchJson`）经 `block_to_json`（stub）本就带出 `comments[id]`，无需另改。

实测（`_probe/srch10.js`，`var3.bcm4`）：搜「函数1」→ `定义函数[函数1]` + 调用块 `函数1` 两条；
给定义块加注释 → 搜注释词命中且结果显示 `[注释：…]`；改注释 → 新词命中、旧词消失；删注释 → 注释词消失、
「函数1」两条仍在。`srch4.js` 增量 JSON 一致性 16 块 0 差异；`srch3.js` 5251 块耗时与修前同量级
（点击 0.6~2ms、改值 76~91ms、拖完 6.9ms、建索引 2.8s；`fnRefs=876, fallback=0`）。
从官方 `.k4p.bak` 重打到 `_tmp/k4chk` 与 dist 9 文件逐字节相同。

限制：画布上不挂积木的独立注释仍不进搜索（结果行按积木定位/跳转）；索引仍按子串包含匹配，
短词（如「1」）会更多地命中名字含它的调用块。

当天晚些再调了两处显示（仍在 `srch` 步骤内，标记 `/*k4p-srch:cmtcolor*/`）：

- 调用块的函数名移到参数占位前面：`d.unshift(name)`，显示成 `函数名[…]`（原来追加在后面是 `[…]函数名`）。
  chipmunk2d 搜「写触点」：`写触点[...]...`（调用块）/ `定义函数[写触点][...]`（定义头）。
- 注释显示统一染成 `#3882FF`：`__k4pSearchText` 把注释段用私用区字符 `\uE000…\uE001` 包住；
  bundle 的 `render_text_with_highlight` 在 `$t()(r, …)` 前调 `window.__k4pSearchMark(r)` 把 token 按标记拆开、
  注释段标 `comment:true`，span 增加 `style:{color:'#3882FF'}`（关键词高亮落在注释里时也保持蓝色）。
  实测 var3：注释 span computed color 全为 `rgb(56, 130, 255)`，标记字符不出现在可见文字里。

## 阶段 6j：自定义积木（函数）积木栏按拼音排序 + 顶部搜索栏（`proc` 步骤 + `k4p-proc.js`）

问题：函数多起来以后，左侧「函数」分类飞窗里的调用积木按 `created_timestamp` 排成一长串、没有搜索框，
只能一块块翻着找要拖的那个函数。

改法（`src/editor/proc.js` 注入为 `build/k4p-proc.js` + bundle 1 处）：

- **排序**：bundle 里 `get_all_procedures_xml` 的 `.sort((e,t)=>created_timestamp 差)` 改为调用
  `window.__k4pProcCmp(a,b)`（标记 `/*k4p-proc:sort*/`）。`__k4pProcCmp` 用 Chromium 内置 ICU 的
  `new Intl.Collator("zh-CN-u-co-pinyin", {numeric:true, sensitivity:"base"})`：中文按拼音、英文按字母、
  数字按大小（函数1、函数2、函数10），同名按创建时间兜底；没有 Collator 时脚本让比较器退回原时间顺序。
  该函数同时被「搜索积木」的 polymorphic 数据生成使用，所以那边函数顺序也一起按拼音。
- **搜索栏**：脚本轮询等 `Blockly.mainWorkspace.get_toolbox().flyout` 出现后包一层 `show` / `hide`：
  - 工具箱点分类：`set_selected_item` 对普通分类传 **XML 数组**，对 `PROCEDURE` 传字符串 `"PROCEDURE"`
    （`TreeNode.get_blocks` 的 blocks 是字符串 custom key）。包装后：`"PROCEDURE"` 分支自己从
    `workspace.get_toolbox_category_callback("PROCEDURE")(ws)` 取列表（已按拼音排好）并按关键字过滤，
    再调原 `show(数组)`；数组分支（其它分类）先收栏还原 padding 再走原样。
  - 搜索栏 DOM（`#k4p-proc-bar`）插在 `body`，`position:fixed`，矩形逐帧跟 `flyout.svg_group.getBoundingClientRect()`
    （`requestAnimationFrame`；飞窗打开有滑入动画 / 工具箱重排，只在 `show` 后量一次会偏 320px）。
    输入框 text 类型（Blockly `is_target_input` 会忽略文本框上的外部点击，不会误关飞窗），事件冒泡全停。
  - 飞窗内容下移：`flyout.padding_top` 从 15 临时加高 `BAR_EXTRA=46` 并 `set_padding_top()`，
    `get_metrics()` 的 contentHeight 本来就加 `padding_top`，滚到底实测最后一块在飞窗底部内；
    离开 / 关闭 / 拖走积木时在包装的 `hide` 里恢复 `padding_top=15` 并清空关键字。
  - 过滤规则：关键字（去首尾空格、转小写）按「函数名包含」匹配，保留 `procedures_2_callnoreturn` /
    `procedures_2_callreturn` 块；有关键字时只显示匹配的调用块（无匹配显示「没有匹配的函数」提示），
    空关键字显示原完整列表（图标 label + 定义函数 + 返回 + sep + 全部函数）。每次过滤后 `scroll_to_start()` 回顶。
    中文输入法走 `compositionstart/end`，输入防抖 100ms。
  - `show` 内部会调 `this.hide()`：包装里用 `inShow` 标记，show 过程中的内部 hide 不触发收栏。

开关 / 验证：

- 关掉：`?k4p_proc=0` 或 `localStorage.k4p_proc="0"` 后重启（脚本不定义 `__k4pProcCmp`、不包飞窗，回到原版）。
- `window.__k4pProc.snapshot()` → `{on, shows, filtered, err}`。
- 探针：`_tmp/proctest.bcm4`（8 个乱序命名函数）/ `_tmp/proctest30.bcm4`（31 个函数，测滚动）；
  `_probe/p1.js`（排序 + 过滤 + 无匹配提示）、`p2.js`（点输入框不关飞窗 / 切分类还原 / 重开清空 / Esc）、
  `p3.js`（31 个函数滚到底 + 过滤回顶）、`p6.js` + `--drag`（过滤后把「苹果」拖进工作区 → 新块出现、
  飞窗自动关闭、搜索栏隐藏、padding 回到 15）。截图 `_bench/proc_full.jpg` / `proc_q.jpg` 已看：栏对齐飞窗顶、
  排序 阿狸/包子铺/橙子/初始化/大象/飞机/高楼/攻击一次/函数1/函数A/花朵…。
- 回归：`_probe/srch4.js` 增量 JSON 16 块 0 差异、fallback=0。

注意：Intl 拼音排序把所有汉字排在拉丁字母前（zh-CN 默认顺序），不是按首字母把中英文混排。

## 阶段 6k：变量 / 列表下拉选择面板加搜索（`vsel` 步骤 + `k4p-vsel.js`）

需求：变量 / 列表积木上的下拉选择面板（选变量 / 选列表）也加搜索；默认排序不变；
搜索栏默认贴近积木（面板向上展开 → 搜索栏在最下，向下展开 → 在最上）；打开面板默认聚焦搜索框，
Enter 直接设为第一条匹配项。

实现：

- **bundle 1 处**（`VSEL_EDITS`，标记 `/*k4p-vsel:mark*/`）：`show_editor` 混入（主 bundle 的
  `Mt` 附近）在 `o.show_widget({type:l(v,_)||"dropdown",...})` 前调用
  `window.__k4pVselMark(u,r,d)`（`u` = `r.get_advanced_options() || r.get_options()`）。
- **只在变量 / 列表选择面板生效**：`k4p-vsel.js` 扫描选项数组，找到 `{value:"__add_variable" | "__add_list"}`
  （`get_variables_dropdown()` 给变量 / 列表下拉固定加在前面的「新建」项）才登记 `pending`；
  其它下拉的 `show_editor` 也会调用 mark，但 `pending=null`，不生效。
- **面板 DOM**：`#kitten_widget` 是 React 组件（bundle 内 `mbI8`，`.menu_wrap` / `.normal_menu_wrap` /
  `.text_menu_item` / `.add_menu_item` / `.divider`）。脚本用 `MutationObserver`（只在 pending/active 时工作）
  等 `.menu_wrap` 出现，把搜索栏 `#k4p-vsel-bar` 插进 `.menu_wrap`：
  - 方向判定：React 在 `.menu_wrap` 的内联 style 里写 `top`（向下展开）或 `bottom`（向上展开）；
    向下插在最前（`insertBefore(bar, firstChild)`），向上 `appendChild(bar)` 放最后；
  - `.normal_menu_wrap.style.maxHeight` 从 `calc(50vh - 20px)` 临时调成 `calc(50vh - 64px)` 给搜索栏腾高度；
  - 输入框 `type=text`、placeholder 按类型为「搜索变量…」/「搜索列表…」；样式与 proc 搜索栏同一套；
  - 输入关键字按名称「包含」匹配（去首尾空格、转小写；保留原选项顺序，只设 `display:none`/空）；
    有关键字时隐藏 `.add_menu_item` 和 `.divider`；无匹配在 `.normal_menu_wrap` 末尾显示
    `.k4p-vsel-empty`「没有匹配的变量 / 列表」；过滤后 `normal.scrollTop=0`；
  - **打开自动聚焦搜索框**；支持中文输入法 `compositionstart/end`（组合中不过滤）；
  - **退格/删除键（2026-12-26 改）**：编辑器全局 `keydown` 绑在 `document` 上且会跳过
    `is_target_input(e)`（target 是 text 输入框），所以原来在搜索框里按退格不会删积木。
    现在按「本次面板是否输入过字符」区分：`a.typed` 为假时，`input.blur()` 先让 React 关闭面板，
    再把 Backspace/Delete 以合成事件转发到 `document.body`（target 非输入框 → 默认快捷删除照常生效）；
    `a.typed` 一旦为真（可打印键 / 非空 input / compositionstart），本次面板内 keydown/keypress/keyup
    全 `stopPropagation`，哪怕后来把关键字全删光再按退格也不会误删积木；React 重渲染重建搜索栏时保留 `typed`；
  - **↑/↓ 方向键（2026-12-26 加）**：仅当 `a.query` 非空时接管，在 `visible_items(a)`（过滤后仍显示的
    `text_menu_item`）中循环移动高亮（内联蓝底 `#e8f0ff` + 自动滚进可视区，像 Windows 右键菜单）；
    `a.cursor` 为 -1 表示未选，未搜索时 ↑/↓ 不触发；
  - **Enter**：关键字非空时点击 `a.cursor` 处的可见项（没选则第一条），`.click()` 走 React 原 onClick →
    `set_value` + `hide`）；关键字为空不动作；**Esc**：有字先清空并恢复完整列表，无字才 `blur()` 关闭面板；
  - 点击搜索栏 / 输入框 `mousedown/pointerdown/mouseup/click/dblclick/touchstart` 全 `stopPropagation`，
    不触发 `.menu_wrap` 的 `onClick: hide`；React 重渲染把搜索栏冲掉时由 observer 按原关键字重建并补回过滤；
    面板关闭后 `teardown()` 去掉搜索栏 / 空提示、还原 `maxHeight` 和各项 `display`。

**最大的坑（React onBlur）**：`.menu_wrap` 绑了 `onBlur: props.hide`，而这个 React 版本的 onBlur 挂在原生
`blur` 的 **capture** 阶段。把焦点从 `.menu_wrap` 移到搜索框时先触发 `blur`（relatedTarget=输入框），
组件会同步 hide/卸载，连 `focusout` 都不会再来 —— 只给输入框 / 面板加 `focusout` 监听拦不住。
解法：脚本在 **window capture** 阶段监听 `blur`（外加 `focusout` 兜底），仅当 `active` 面板存在且
`relatedTarget` 仍在当前面板 `.menu_wrap` 内时 `stopPropagation()` + `stopImmediatePropagation()`；
焦点真正离开面板（relatedTarget 为 null 或面板外）不拦，原 onBlur 照常隐藏（Esc 的 `input.blur()` 也靠这条关闭）。
测试注意：同一页面里用探针直接 `field.show_editor()` → 点选项后再次 `show_editor()` 会不显示，这是官方
`widget_div` 旧 dispose 回调在缺少真实 mousedown 清理时的现象（未修副本同样如此），不是本补丁问题；
行为测试每个场景单独起页面。

开关 / 验证：

- 关掉：`?k4p_vsel=0` 或 `localStorage.k4p_vsel="0"` 后重启；
  `window.__k4pVsel.snapshot()` → `{on, opens, filtered, picks, nav, del, err}`。
- 测试作品 `_tmp/vseltest.bcm4`（由 `_probe/var3.bcm4` 加 42 个变量 + 22 个列表、打乱 `variable_order` 顺序，
  并加顶层 `lists_get` / `variables_get` 积木；生成脚本 `_tmp/genvsel.js` 或 `tools/test_editor.js` 内置生成）。
- 探针：`_probe/vs2.js`（列表 → 向下展开搜索栏在顶部、23 项原始顺序、过滤 / 无匹配提示 / 清空 / Enter 选第一匹配）、
  `vs3.js`（变量 → 向上展开搜索栏在底部、默认顺序、APPLE/苹果大小写与顺序、Enter 选中）、
  `vs5.js`（IME 组合中不过滤、Backspace/Delete 不删积木、Esc 清空→关闭）、`vs6.js`（真实 mousedown/up/click
  点选过滤后的选项）、`vs7.js`（普通下拉方法 increase/decrease 无搜索栏、原行为不变）。
  另用 `tools/test_editor.js` 内置的 6 个 vsel 自检行为回归
  （`vsel_list / vsel_var / vsel_misc / vsel_plain / vsel_kbd / vsel_del`）全通过。
- 截图：`_bench/vsel_list.jpg`（列表向下展开：搜索栏在面板顶部，输入框与列表同宽）、
  `_bench/vsel_var.jpg`（变量向上展开：搜索栏在面板底部，过滤 apple 只剩 Apple2 / apple）。
- 验收：`tools/test_editor.js` 静态部分 6/6 通过（`--check` 0 FAIL、官方备份重打 11 文件逐字节相同、`--restore` 无残留）。

---

## 阶段 6l：积木区右侧 / 底部滚动条热区扩展到屏幕边缘（`sbar` 步骤 + `k4p-sbar.js`）

原版滚动条是 Blockly 的 `svg.blocklyScrollbarVertical / Horizontal`（bundle 模块 `ve3c` 的 `Scrollbar` 类），
`scrollbar_thickness=15`，滑块宽/高只有 `thickness-9=6`；垂直条的位置是
`absoluteLeft + viewWidth - thickness - 1`，距窗口右边缘还留约 10px。全屏时鼠标贴屏幕右边缘
点到的是 `.blocklyMainBackground`，抓不到滚动条。

`src/editor/sbar.js` 不改滚动条外观和 bundle，只在 `document` capture 阶段监听 `mousedown`：
- 若点在 `.blocklyScrollbarVertical/Horizontal` 的滑块或轨道上（除了紧贴屏幕外沿最后 10px 的轨道），
  直接放行给官方监听，保留「单击轨道翻页 / 拖滑块」分工；
- 否则若命中扩展热区：垂直条 `x ∈ [rect.left-28, max(innerWidth, rect.right)]`、`y ∈ rect`；
  水平条 `y ∈ [rect.top-24, max(innerHeight, rect.bottom)]`、`x ∈ rect` →
  调用原 `on_mousedown_handle.call(bar, e)` 直接进入拖动。
- **关键坑**：capture 阶段拦截后，事件没经过官方绑在 target 上的 `bind_event_with_checks`，
  `touch_manager._touch_identifier` 仍为空，随后绑在 `document` 上的 `mousemove` 监听会把第一次拖动忽略；
  因此转发前先调 `bar.touch_manager.check_touch_identifier(e)` 记为 `"mouse"`。
  另注意官方 `Events#bind_event_with_checks` 的回调要求 `e.target instanceof Element`，
  探针里 `mousemove/mouseup` 要派发到 `document.body`（不能是 `document`）。

开关 / 验证：`?k4p_sbar=0` 或 `localStorage.k4p_sbar='0'`；
`window.__k4pSbar.snapshot()` → `{on, hits, left, up, err}`。实测 `_probe/sbar_probe.js`：
右边缘拖动垂直滚动 3112→671、底边缘拖动水平滚动 2007→1262、左侧扩展区拖动 671→2502。
`tools/test_editor.js` 的 `sbar_hot` 用例覆盖这 4 处热区。

---

## 阶段 6m：读入工作区（预载）加速（`load` 步骤 + `k4p-load.js`）

触发问题：打开 7261 块的角色「计算器」（`_probe/petal_only.bcm4`：5 角色共 12760 块，计算器 7261 块 / 2149 影子块）
时，`Blockly.json.json_to_workspace` 要 **10.8 秒**（建块+连线 `json_to_workspace_headless` 6.2 秒，
渲染 `render_blocks_and_comments` 4.2 秒，收尾 `set_resizes_enabled` 0.4 秒），期间界面卡住。

改法（`src/editor/load.js` 注入成 `k4p-load.js`：只设开关 `window.__k4pLoadOn` 与计数 `__k4pVdStat`；
bundle 里 9 处补丁都先判 `window.__k4pLoadOn !== false`，关掉即回原版行为）：

| # | 位置 | 原来 | 改法 |
|---|---|---|---|
| 1 | `get_variables_dropdown`（bundle `R(e,t)`，内部 `S()` 遍历 `doc.variables` 建选项） | 每建一个带变量/列表下拉的积木都重建一遍全部变量选项（271 变量 × 两万多块/次） | `json_to_workspace` 开头挂 `window.__k4pVdCache = new Map()`，`finally` 里清空并记条数；`R` 命中直接返回 `slice()` 副本（调用方会 `unshift`）。实测同一工程 **22758 命中 / 3 次重建** |
| 2 | `Connection.prototype.respawn_shadow` | 先 `get_shadow_dom()` 把影子 XML 解析成 DOM，再判 `is_connected()`；JSON 里影子块本来就连着 → 白解析约 550ms | 先判 `!t.get_workspace()` 或 `this.is_connected()` 直接 return；真需要补影子时再解析 |
| 3 | `utils.string_to_dom` | 每次 `new DOMParser()` | 共用一个 `window.__k4pDP` |
| 4 | `utils.tokenize_interpolation` | 每次都重新分词消息模板 | 按字符串缓存（`this.__k4pTok` Map，`this.Msg` 变了失效，上限 4000） |
| 5 | `utils.measure_text` | 测量 canvas `appendChild` 到 `document.body`（`display:none`）；加载期每次 `canvas.font` / `measureText` 都会把正在变长的整棵 SVG 同步排版一遍 | canvas 不挂 DOM（只建一次 `getContext("2d")`），字体不变不重复写 `font` |

实测（同一台机器、`--nogpu`、`_probe/ldtrace.js` 插桩口径，打开 `_probe/petal_only.bcm4` 的「计算器」7261 块）：

| | 官方 4.11.20 | 本版（其余 17 项 + load） |
|---|---|---|
| `json_to_workspace` 合计 | 10.84 s | 8.0~8.8 s（不同轮次） |
| 其中 `json_to_workspace_headless`（建块/连线） | 6.21 s | 3.6~3.9 s |
| 其中 `render_blocks_and_comments` | 4.19 s | 3.0~3.4 s |
| 收尾 `set_resizes_enabled`（首次排版） | 0.44 s | 1.4~1.5 s |
| `measure_text`（506 次唯一串） | 1.07 s | 0.10 s |

- 第 5 项把测量本身从 1.07s 降到 0.10s，但全部排版量守恒（原来分散在 506 次测量里同步排，现在收尾统一排一次）；
  交替 A/B（只差第 5 项）总时间仍快约 0.4~0.6s，故保留。
- 正确性：`_tmp/wshash.js` 对比改前/改后加载同一工程 — 块数 7261、顶层链 62、宽高总和 2041314/442046、
  几何哈希 `7d7e2f60`、`workspace_to_json` 长度 4954847 / 哈希 `3cce23fc`、连接 7261、影子 2149、注释 22 全同；
  `_tmp/shadowprobe.js` 删影子块再 `respawn_shadow()` 改前改后一致；`tools/test_editor.js` 15/15。
- 端到端（双击文件到加载遮罩消失，5 组交替）：改前 16.1/18.1/16.6/18.7/21.6s，改后 16.3/15.4/16.9/16.0/18.1s
  （无 GPU 会话抖动很大；稳定的是 j2w 这一段约 −2.4s）。
- 试过但没采用：在 `json_to_workspace` 收尾、首次排版前做「预裁剪」（用缓存的 svg 视口矩形 + canvas style 的
  translate/scale 估屏幕坐标，先 `display:none` 屏外子树）。此时 `select_workspace` 还没执行 `K(workspace_offset)`
  把滚动位置设上去，canvas transform 还是初始位置 → 藏错区域，最终真实视口里的子树被藏、随后又被精确裁剪放出来
  重新排版，反而更慢（10.8s vs 9.9s）。
- 没动的大头：Pixi 舞台首次渲染/图片解码（j2w 之前约 3.5s）、收尾的首次样式+排版（约 1.4s，隐藏子树仍要算样式）、
  加载成功后 md5 计算 base64 资源（约 0.6s JS）。

开关 / 验证：`?k4p_load=0` 或 `localStorage.k4p_load='0'` 后重启；
`window.__k4pLoad.snapshot()` → `{on, vdHits, vdMiss, vdSize, tokSize}`。
探针：`_probe/ldtrace.js --file=… --nogpu [--exe=绝对路径]`（会 reload，提前注入 `_tmp/ldearly.js` 钩
`Blockly`/`json_to_workspace`/`measure_text` 并自己 `ipcRenderer.emit('open-file')`，等默认 5 块工程加载完再发，
否则 store 未就绪报 `unsaved_dialog` / `theatre`）；`_probe/ldprof.js`（直接带文件启动，从最早连上 CDP 起做 CPU 采样）。

---

## 阶段 6n：操作体验修复（`ux` 步骤 + `k4p-ux.js`）

四处官方小毛病 + Ctrl+V 粘贴落点，同一套注入脚本（`src/editor/ux.js` → `build/k4p-ux.js`）+ 3 处 bundle 改动（`UX_EDITS`）：

| # | 症状 | 根因 | 修法 |
|---|---|---|---|
| 1 | 触控板在下拉 / 积木区滑动带惯性；下拉里选一项后焦点回到积木区，积木区自己往下滑 | 惯性来自系统连续发的 `wheel` 事件（约 16ms 一发）。官方 Blockly `on_wheel_scroll` / 飞窗 `wheel_` / PerfectScrollbar 每条都照单全收；滑到边界只是 clamp 不动，事件流没停，菜单一关事件改投到积木区就带着余速滚起来 | `k4p-ux.js` 在 `window` 捕获阶段拦 `wheel`（`passive:false`）。按落点认出滚动上下文：飞窗 / 主积木区 / 原生 `overflow:auto|scroll` / `.ps`（变量列表下拉是 `overflow:hidden` + JS 改 `scrollTop`）/ `#kitten_widget` 弹层。用 140ms 间隔把连续 `wheel` 归成一次手势：① 上下文不能再滚（边界）→ 标记 `killed` 并吞掉；② 惯性途中上下文变了（下拉关闭→积木区）→ 吞掉并标记；③ `killed` 后继续吞，直到停手 >140ms 或**同一区域反向推**视为新手势。`Ctrl/Meta+wheel` 是画布缩放不碰。各上下文边界：飞窗用 `constrain_target_pos(viewTop+deltaY) !== content_offset_by_view[1]`；积木区完整复刻 `on_wheel_scroll` 的 clamp 公式（含 Shift 横滚）；原生/PerfectScrollbar 按 `scrollTop+delta` 是否越过 `scrollHeight-clientHeight`（容差 1.5px，PS 的 `scrollTop` 是小数） |
| 2 | 偶尔（其实是首次）点开「列表 / 变量」积木栏，抓不到第一个积木，重开一次才好 | 这两个分类顶部有一块管理面板，是 `register_flyout_button` 生成的 `foreignObject`：宽高压成 HTML 的 1.111 倍（抵消飞窗 0.9 缩放），透明边比可见面板多出一截；首次打开分类时 label/面板排在积木**后面**（后绘制也后命中），正压住下方第一个 `lists_get` / `variables_get` 的中心，点击落在没有事件的透明 `foreignObject` 上；重开时缓存积木被 `retach` 挪到面板后面，又能点到 | 注入 CSS：`.blocklyFlyout foreignObject{pointer-events:none!important}`、`.blocklyFlyout foreignObject>*{pointer-events:auto!important}`。命中区缩回可见 HTML 面板，面板按钮/拖动排序照常，所有飞窗的 `foreignObject` 控件一起受益 |
| 3 | 拖函数头时若一开始按在函数名上，拖完松手弹出重命名框 | 函数定义块 `procedures_2_defnoreturn` 的 NAME 字段 `y.on_mouse_down` 实际绑在 `mouseup` 上且不判拖动；拖动中块跟着光标，松手事件仍落在字段上 → 直接派发 `common_input` 弹窗 | bundle 给该 handler 加 `/*k4p-ux:rename*/`：拿 workspace gesture，`is_dragging_block || has_exceeded_drag_radius || is_dragging_workspace` 为真直接 return；没移动的点击照旧改名。`window.__k4pUxOn===false` 时保持原行为 |
| 4 | 积木搜索结果在别的角色、且那角色积木很多（出加载动画）时，点结果跳不过去，得再点一次 | `decide_jump` 调 `action_select_entity` 后立刻 `get_block_by_id(i)` 定位；重角色（>=1000 块）走 `setTimeout 0` + 加载遮罩异步载入，当前还是旧工作区 → 找不到块，定位/高亮丢失。右键「函数定位」因为订阅了 `@DoAfterSelectWorkspace` 回调所以能一次到位 | bundle 把定位段换成 `/*k4p-ux:jump*/`：当前工作区已有该块（同角色）走原来的同步路径；否则调 `window.__k4pJumpWhenReady(blockId, focus, dispatch)`——先登记再派发，每 16ms 轮询直到块出现（最长 30s，新点击会取消上一条），再执行原来的折叠父块/滚动定位/`set_current_selection_focused_style`。用定时器不用 rAF，窗口最小化也不影响 |
| 5 | Ctrl+V 粘贴的积木总是堆在画布左上角附近，连按只会在默认落点往右下排；落点附近有别的积木/连接时还会被检测逻辑挤开 | 键盘 Ctrl+V 走 `paste(xml, undefined, true)` → `_paste` 的 `is_move_to_default` 分支用 `get_paste_offset()`（左上角 40,30）当默认落点；随后 `do{…}while(v)` 为了不覆盖已有积木/不撞连接，遍历全部积木坐标与全部连接 `closest(SNAP_RADIUS)`，撞到就 `(+= SNAP_RADIUS, += 2×SNAP_RADIUS)`（实测 48,96）再试 | bundle 给 `_paste` 加 `/*k4p-ux:paste*/`：`n && !t` 时先问 `__k4pPastePos(ws, xml)`，给出鼠标工作区坐标（`k4p-ux.js` 用 `mouse_to_svg + get_translate − get_origin_offset_in_pixels()`，与右键「粘贴」同一套换算，鼠标在画布外时夹回可见区）；`k4p-ux.js` 记账自己这一串连续粘贴（剪贴板签名去掉每次重生成的 id、鼠标位置没变、上一块还在原位），第 k 次落点 = 鼠标 + k×(SNAP_RADIUS, 2×SNAP_RADIUS)，所以连按保持原来的右下偏移，但完全不扫描其它积木/连接（悬停已有积木原位也照贴）；撤销/拖走链尾后再粘贴会补回对应格。右键粘贴（显式位置）和「复制并粘贴」（XML 坐标 + 原冲突检测）不变 |

开关 / 调试：`?k4p_ux=0` 或 `localStorage.k4p_ux='0'` 后重启（关掉滚轮拦截、飞窗命中区 CSS、搜索延迟跳转、函数头拖动保护与 Ctrl+V 粘贴落点）；
`window.__k4pUx.snapshot()` → `{on, wheel:{total,swallowed,edge,ctxSwitch,reversed}, jump:{armed,focused,cancelled,timeout}, paste:{placed,bumped,fallback}, err}`。

验证：

- `tools/test_editor.js` 新增 5 个行为回归：`ux_flyout`（首次打开列表/变量飞窗，首块中心命中积木、面板按钮仍可点、能拖出新积木）、
  `ux_rename`（拖函数头不弹重命名、原地点击仍弹）、`ux_paste`（Ctrl+C 后在画布中间 Ctrl+V：首块落点等于官方坐标换算、鼠标在积木左上角附近；鼠标不动连按 3 次偏移严格 (48,96)；撤销后再粘贴补回第三格；换鼠标位置重新贴鼠标；悬停在原积木原位粘贴仍贴鼠标不被挤开）、`ux_wheel`（下拉顶部边界拦截→停手后中部放行→关闭后残余惯性被吞且积木区不动→停手新手势放行；积木区底部拦截/连续吞/反向放行；飞窗底部拦截/反向真滚动）、
  `ux_jump`（从重角色计算器切到轻角色血条，搜「玩家移动」点结果，一次点击等加载完成定位并高亮；测试作品由 `petal_only.bcm4` 裁成两角色 `_tmp/_t_uxjump.bcm4`，约 38s）。
- 额外真滚轮 CDP 实测（vseltest 下拉）：12 次 `deltaY=120` 后 `scrollTop` 停在 458.4、`swallowed=8, edge=1`（到边前 3 次正常滚，到边那次起全吞）。
- 函数头：拖完 `dialog=false`、原地点击 `dialog=true`；搜索跳转：等待约 7.4s 加载完成，`jump.armed=1, focused=1`，目标块 `#globalSearchAnimation` 高亮且在视口内。
- `_probe/ed.js` 默认把测试窗口最小化（主进程 `K4P_MINIMIZE` 直接不显示，见下节）。

---

## 阶段 6o：注释位置漂移 + 画板保存造型随造型数变慢（仍在 `ux` 步骤，4 处 bundle 改动）

用户反馈两块逻辑有洞，定位复现后一起修在 `UX_EDITS`（`?k4p_ux=0` 不影响这两项，属缺陷修复常开）：

| 问题 | 根因 | 修法 |
|---|---|---|
| 移动注释后切角色又「变回去」；拖积木时注释位置也跟着变形 | 块注释 `WorkspaceComment.reposition` 里有段「块宽变化时把注释跟着右移」：`if(parent_width_ && parent_width_ !== first_row_width) relative_position_[0] += first_row_width - parent_width_`。加载/渲染时块宽会有中间值（`render_blocks_and_comments` 里子块没画完时 110，画完 496），第一次 `reposition` 记下 110、下一次看到 496 就按差值改相对坐标；实测 `petal_only` 的注释每次重载从 3941.77 漂到 4327.77（+386），拖完再切角色再漂一次。更糟的是 `reposition` 改坐标不发 `MOVE` 事件，文档/同步里还是旧位置，切角色重载后必然回到旧值±漂移 | `/*k4p-ux:cmtpos*/` 去掉 `reposition` 里的宽度差平移，只更新 `parent_width_` 并正常 `translate(parent + relative_position_)`；注释位置只由用户拖动/存档决定，块变宽不再推动注释，也不再有「工作区和文档坐标不一致」 |
| 独立（全局）注释在保存/序列化里丢失 | `k4p-perf.js` 重写的 `workspace_to_json` 单遍收集只遍历 `get_top_blocks` 及子块（块注释在 `block_to_json` 的 `comments` 里），漏了 `ws.get_top_comments()`：独立注释不进 JSON，任何走它的地方（搜索/广播/保存等）都丢 | `src/editor/perf.js` 单遍收集末尾补 `get_top_comments(false)` 逐个 `comment_to_json` 写入 `out.comments`；单个失败仍退回官方实现 |
| 造型越多，改完造型保存越卡（67 个造型点「完成」约 0.9~1.4s 主线程长任务） | 画板「完成」→ `Ft.u`（`vSpB` 的 `re`）遍历角色全部造型：① 对每个造型算一遍纯 JS MD5（`isVc` 逐字符 MD5，约 1MB/s；`petal_only` 的 `mob显示` 67 个造型共 649KB）判断改没改；② 不管变没变都给每个造型发一条 `rotate_center` 的 replace op；③ 再无条件发 `set_style_order` / `set_actor_rotate_center`（含 67 条中心 op）/ `set_current_style_id`。每条 `theatre/styles/:id/rotate_center` op 都会走一次路由回调 + dispatch `gt.cb({styles})`，触发 reducer 的 lodash 全量深合并（CPU 采样里全是 `mergeWith/baseClone`）——so 67 条 op 比 1 条多约 0.6~1.1s | `/*k4p-ux:stylesavemd5*/` 未改动判断改用 `cache[id].base64_url !== B`（未编辑时 `B` 就是缓存原串，同引用 O(1)；改过的字符串不同照旧上传并算 MD5 入缓存）；`/*k4p-ux:styletc*/` 只把 `rotate_center` 与文档里不同的造型放进 `w`（容差 1e-4）；`/*k4p-ux:stylesave*/` 造型顺序数组没变就不 `set_style_order`、`w` 空且角色 x/y 没变就不 `set_actor_rotate_center`、当前造型没变就不 `set_current_style_id`。实测 `mob显示`（67 造型）点完成长任务 902ms → 82ms，整体关闭耗时 ~960ms → 90ms（1 造型时原本 265ms，同样降到几十 ms） |

验证：

- `ux_comment`（var3，约 15s）：加载后注释 `relative_position_` 等于存档值；人为把块宽改成 110 再恢复并重渲染，相对坐标不变；拖动注释后 `workspace_to_json` 坐标一致；独立注释也在 JSON 里；`clear + json_to_workspace` 重载后块注释/独立注释位置都保持。另在 `petal_only`（计算器 7261 块）实测：拖注释前 3941.77→拖后 4048.44，切到花瓣再切回仍是 4048.44（修复前每次重载 +386）。
- `ux_stylesave`（`petal_only`，约 25s）：切到 67 造型的 `mob显示` 打开画板点「完成」，记录 `longtask`：修复前最长 902~1358ms，修复后 82ms（用例阈值 600ms），画板正常关闭、工作区正常。
- `tools/test_editor.js` 全部通过（27 个行为用例）。

---

## 工作流测试工具：`tools/test_editor.js` + `_probe/ed.js --ready`

`tools/test_editor.js`（只依赖 Node 内置模块）把每次改补丁后的固定流程串起来：

```bash
node tools/test_editor.js                 # 全部：静态 + 行为回归（6 个 vsel + sbar / mut_lgv / cull_drag + 7 个 ux 自检用例）
node tools/test_editor.js --static        # 只做静态检查 + 官方备份重打比对 + --restore 清理（几秒）
node tools/test_editor.js --only=vsel_var # 只跑指定行为用例
node tools/test_editor.js --only=cull_drag # 只跑拖动吸附预览裁剪回归
node tools/test_editor.js --no-sync       # 不同步测试副本的 resources/app
```

- **静态**：`patch_editor.js --check`（0 FAIL）；把 target 的 `resources/app` 的 js/html/main 复制到 `_tmp/k4chk`，
  先把所有 `.k4p.bak` 盖回并删掉注入的 `k4p-*.js`，再重打并与 target 逐字节比（14 文件 0 差异）；
  在 `_tmp/k4chk_restore` 上跑 `--restore` 验证无 `.k4p.bak` / `k4p-*.js` 残留。
  （不整份复制 221MB 的 build 资源，只复制 js/html/main/package.json；删除用逐文件 unlink + rmdir，
  绕开本环境 NODE_OPTIONS 的 safe-delete 回收站 shim。）
- **行为**：默认把 dist 的改动文件同步到 `_tmp/k4probe`（仅同步 4 个原文件 + `k4p-*.js` + `package.json` 改名为
  `electron_for_kitten4_probe` 避开单实例锁），生成测试作品 `_tmp/_t_vseltest.bcm4` 和自检探针到 `_tmp/_t_<case>.js`
  （`vsel_list / vsel_var / vsel_misc / vsel_plain / vsel_kbd / vsel_del / sbar_hot / sbar_zoom / mut_lgv / cull_drag / ux_flyout / ux_rename / ux_paste / ux_wheel / ux_jump / ux_comment / ux_stylesave`，返回 `{ok, fails}`），
  用 `_probe/ed.js --ready` 跑（`ux_jump` 用 `--ready=表达式` 等重角色加载完）；任一失败退出码 1。
  `ux_jump` 的测试作品 `_tmp/_t_uxjump.bcm4` 由 `_probe/petal_only.bcm4` 裁出只留「计算器」(7261)+「血条」(118) 并清理 groups。
- `_probe/ed.js` 新增 `--ready`（也可 `--ready=判定表达式`）：轮询到 Blockly 工作区有积木（默认判定）后
  再等 `--settle=毫秒`（默认 500）执行 `--inject/--expr`，超时由 `--ready-timeout=毫秒`（默认 30000）控制；
  比固定 `--wait` 少空等且不会在页面没就绪时提前求值；`--inject` 抛异常会打印 `inject EXC`。原有参数不变。
- **测试窗口默认最小化**：`_probe/ed.js` 启动时给子进程带 `K4P_MINIMIZE=1`；打过补丁的 `main/index.js`（`MAIN_MINIMIZE`，`/*k4p-min*/`）在 `ready-to-show` 里 `setSkipTaskbar(true); minimize()` 后直接 return，不调用 `show()` —— 窗口从头到尾不显示、不抢焦点，也没有后台脚本启动延迟；
  目标 exe 是官方原版（main 没打过补丁）时，`ed.js` 退回后台 Windows 小脚本盯主进程窗口（`ShowWindowAsync(hwnd, 6)`）。
  需要看窗口或 `--shot` 截图时加 `--show`（`--no-minimize` 同义）。`ed.js` 结束时还会等编辑器主进程退出再返回，避免下一个用例被单实例锁踢回旧窗口。

---

## 补丁器：`tools/patch_editor.js`

```bash
node tools/patch_editor.js --check                 # 只检查，不写
node tools/patch_editor.js                         # 全部打上
node tools/patch_editor.js --steps=pan,cull        # 只打指定步骤
node tools/patch_editor.js --target=_tmp/k4chk     # 对另一个目录打（验证用）
node tools/patch_editor.js --restore               # 从 .k4p.bak 还原并删掉注入文件
```

**跑之前先 `--check`**。每步都是幂等的（`already` 判断），第一次改动前会留 `.k4p.bak`
（只留最早的官方原版，后续增量补丁不会覆盖它）。

| 步骤 | 改什么 | 文件 |
|---|---|---|
| `des` | `get_descendants` 递归 → 显式栈 | bundle |
| `sel` | `workspace_to_json` 单遍收集 | bundle + 注入 `k4p-perf.js` |
| `mut` | `generate_mutate_op` 子树 diff | bundle |
| `pan` | 平移改 CSS transform（4 处，含拖拽层清零） | bundle |
| `cull` | 积木视口裁剪 + 节流 | 注入 `k4p-cull.js` + index.html |
| `quiet` | 隐藏控件 `content-visibility:hidden` | 注入 `k4p-quiet.js` + index.html |
| `swap` | 「以本地作品替换云端」按钮 | 注入 `k4p-cloudswap.js` + index.html |
| `guide` | 浮层拖拽绿线不再除 DPR（原只有 80% 缩放对准） | bundle |
| `main` | 启动开关（perf bootstrap）+ 整页缩放（`MAIN_ZOOM`） | main/index.js |
| `thr` | 主窗口 `backgroundThrottling:!1`（从播放器同步） | main/index.js |
| `srch` | 搜索索引更新改增量 + 搜索范围加函数调用名/块注释 + 注释染 #3882FF（9 处 bundle 改动 + 注入 `k4p-search.js`） | bundle + `src/editor/search.js` |
| `proc` | 函数积木栏按拼音排序 + 顶部搜索栏（1 处 bundle 改动 + 注入 `k4p-proc.js`） | bundle + `src/editor/proc.js` |
| `vsel` | 变量/列表下拉选择面板加搜索框 + 方向键导航 + 退格屏蔽规则（1 处 bundle 标记 + 注入 `k4p-vsel.js`） | bundle + `src/editor/vsel.js` |
| `sbar` | 积木区右/下滚动条热区扩到屏幕边缘（仅注入 `k4p-sbar.js`，不改 bundle） | `src/editor/sbar.js` + index.html |
| `load` | 读入工作区加速：下拉结果缓存、已连接跳过影子解析、DOMParser 复用、消息分词缓存、测量 canvas 不挂 body（9 处 bundle + 注入 `k4p-load.js`） | bundle + `src/editor/load.js` + index.html |
| `ux` | 操作体验修复：滚轮惯性/边界重置与串台拦截、变量列表飞窗 foreignObject 命中区、函数头拖动不弹重命名、搜索结果等加载完成再跳转、Ctrl+V 粘贴贴鼠标+连续右下偏移；另含注释位置不漂移（去掉块宽差平移）与画板保存造型优化（不比全量 MD5、只为变化造型写中心点 op、未变字段不重复写文档）（共 7 处 bundle + 注入 `k4p-ux.js`） | bundle + `src/editor/ux.js` + index.html |
| `num` | 运行时数值分派原生快路径（`__k4pNative` 可回退） | bundle |
| `rt` | 解释器热路径 7 处（`get_list_id` 缓存 / 时钟 / 时间片 / 短路 / 变量读取） | bundle |
| `df` | provider 域函数快路径（算术 / 列表替换 / 改变变量） | bundle |
| ~~`blk`~~ | 已撤销（与播放器不一致，影响嵌套函数 + 克隆体分支） | bundle |
| `wdg` | 舞台变量 / 列表控件同步（隐藏跳过 + 补刷 + 字符串先比） | bundle |

**改动后的验收流程**（每次都做）：

```bash
# 1. 用官方原版重打一份，和 dist 逐字节比
cp "dist/Kitten4编辑器/resources/app/build/kitten.<hash>.js.k4p.bak" _tmp/k4chk/resources/app/build/...
node tools/patch_editor.js --target=_tmp/k4chk
cmp dist/.../kitten.<hash>.js _tmp/k4chk/.../kitten.<hash>.js
```

确认 dist 里没有手改残留（调试 hook 之类）。

---

## 补丁包：`tools/make_patch_pkg.js`

分享给没装开发环境的人用（不进 git，双方都不需要 Node）：只装「改过的 14 个文件 + 一键脚本」。

```bash
node tools/make_patch_pkg.js          # → dist/k4p编辑器补丁/
node tools/make_patch_pkg.js --zip    # 顺便 → dist/k4p编辑器补丁.zip（约 1.8 MB）
```

**包里有什么**（`dist/k4p编辑器补丁/`）：

| 文件 | 作用 |
|---|---|
| `安装补丁.bat` → `apply.ps1` | 备份原文件（`*.k4p.bak`）后把 `files/` 盖进去 |
| `还原补丁.bat` → `restore.ps1` | 从 `*.k4p.bak` 盖回原文件、删掉新增的 10 个 `k4p-*.js` |
| `files/resources/app/...` | 14 个文件：4 个被改（`index.html` / `kitten.<hash>.js` / `13.<hash>.js` / `main/index.js`）+ 10 个新增（`k4p-perf/cull/quiet/cloudswap/search/proc/vsel/sbar/load/ux.js`） |
| `说明.txt` / `【优化说明】.txt` | 对方照着做的步骤 + 每条优化是什么 |

脚本行为（`apply.ps1`）：

- 目标可以是 exe、安装目录、`resources/app` 本身，或粘贴路径；统一解析到含 `resources\app\build` 的根。
- **版本核对**：包里 `kitten.<hash>.js` 在目标里不存在 → 直接提示「只适用于 4.11.20」并停下，不动文件。
- 备份只在第一次：已有 `.k4p.bak` 不再覆盖（重复安装也保得住官方原版）。
- **新增的 `k4p-*.js` 绝不备份**（否则二次安装会给自己造备份，还原时就被「还原」而删不掉）。

坑：

- `Compress-Archive`（Win PowerShell 5.1）打的 zip **不带 UTF-8 文件名标记**，中文名在资源管理器里解压会乱码；
  `--zip` 改用 Python `zipfile`（自动带 0x800 标记）。没有 Python 时退回 PowerShell，只影响中文名。
- bat 内容保持纯 ASCII，中文只在 ps1/txt（UTF-8 带 BOM）；bat 只负责 `chcp` 都不用——
  它只转调 `powershell -File apply.ps1 -Target "%~1"`，拖进的文件/文件夹路径由 PowerShell 接。
- `Read-Host` 包在 try/catch 里：非交互环境（CI/探针）不会抛 `PSInvalidOperationException`。

验收（`_tmp/pkgtest`：用 4 个 `.k4p.bak` 拼出「官方原版」目录）：

1. `cmd /c 安装补丁.bat _tmp\pkgtest` 连跑两次 → 14 个文件与 `dist` 逐字节相同；
   `.k4p.bak` 只有 4 个、且等于官方原版；
2. `cmd /c 还原补丁.bat _tmp\pkgtest` → 4 个文件回到 `.k4p.bak`（与原版相同）、10 个 `k4p-*.js` 被删、无 `.k4p.bak` 残留。

---

## 测量方法

编辑器性能全部用 CDP 探针 `_probe/ed.js`：

```bash
env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS node _probe/ed.js \
  --file=_probe/chipmunk2d.bcm4 \
  --wait=18000 \
  --inject=_probe/ed_now.js          # 注入脚本
  --profile=ed_if                    # CPU profile → _bench/ed_if.cpuprofile
  --shot=ed_cull7                    # 截图 → _bench/ed_cull7.jpg
  --drag=800,400,700,350,24[,1]      # 真实鼠标拖动（第 6 参 1=左键 2=右键，缺省中键）
  --wheel=800,400,0,-120,4,2         # 滚轮（末参是 modifiers，2=Ctrl）
  --combo=ctrl+-:3,ctrl+0:1          # 组合键
  --after=800                        # drag 之后等一会儿再执行 expr
  --expr="..."                       # 在页面里求值
  --metrics                          # Performance 指标（JS/layout/style 占比）
```

要点：

- 一律用 `ws.scroll_xy` 取基准位置（CSS 版 attribute 是 0），交替多轮取稳定值；
- 端到端 fps 会被场景负载带偏，只比微基准和「函数自时间占比」；
- 大对象别直接回传（CDP 会 SIGTERM），走 `POST /k4p/dump` 落盘；
- 截图前先确认 target 是编辑器页面（`_probe/ed.js` 默认连 `dist/Kitten4编辑器`）。

prof 分析脚本：`tools/prof_top.js --stacks`（调用路径总时间）、`--kids=函数名`（直接子调用），
用来定位被压缩的函数名。播放器仓库里也有一份同名脚本，只做播放器侧的采样分析。

---

## 调试开关（编辑器）

| 开关 | 作用 |
|---|---|
| `?k4p_cull=0` / `localStorage.k4p_cull='0'` | 关掉积木视口裁剪 |
| `?k4p_quiet=0` / `localStorage.k4p_quiet='0'` | 关掉「隐藏控件不渲染」 |
| `window.__k4pCull.every` | 裁剪跟随平移的帧间隔（默认 6） |
| `window.__k4pCull.margin` / `.kick()` | 裁剪屏余量（默认 0.5）/ 强制重建 |
| `window.__k4pCull.snapshot()` | `{applied, blocks, hidden, shown, passes, lastMs, buildMs, every, verifyMs, verifyCount, builds}` |
| `window.__k4pCull.verify()` | 手动跑一次轻量校验（发现块数/宽高/父节点/transform 变化才重建） |
| `window.__k4pPerf.snapshot()` | `{applied, serializeMs, lastBlocks}`；`[k4p]` 前缀日志都出自这一层 |
| `window.__k4pQuiet` | `{on, fired}`，`fired` 是命中的隐藏按钮数 |
| `window.__k4pDocOn = 1` | 抓 doc 切片到 `__k4pDoc` / `__k4pNew`（下一次 mutate 里读） |
| `?k4p_srch=0` / `localStorage.k4p_srch='0'` | 关掉搜索索引增量 json（退回整库序列化） |
| `window.__k4pSearch.snapshot()` | `{on, calls, blocks, fallback, err, textCalls, fnRefs, commentHits}`（搜索索引层） |
| `?k4p_proc=0` / `localStorage.k4p_proc='0'` | 关掉函数积木栏拼音排序 + 搜索栏 |
| `window.__k4pProc.snapshot()` | `{on, shows, filtered, err}`（函数积木栏搜索） |
| `?k4p_vsel=0` / `localStorage.k4p_vsel='0'` | 关掉变量 / 列表下拉选择面板搜索 |
| `window.__k4pVsel.snapshot()` | `{on, opens, filtered, picks, err}`（变量 / 列表下拉搜索） |
| `?k4p_load=0` / `localStorage.k4p_load='0'` | 关掉读入工作区加速（下拉缓存 / 影子解析跳过 / DOMParser / 分词缓存 / 测量 canvas 不挂 body） |
| `window.__k4pLoad.snapshot()` | `{on, vdHits, vdMiss, vdSize, tokSize}`（读入加速层） |
| `?k4p_ux=0` / `localStorage.k4p_ux='0'` | 关掉操作体验修复（滚轮拦截 / 飞窗命中区 / 函数头拖动保护 / 搜索延迟跳转 / Ctrl+V 粘贴落点；注释位置与画板保存两处缺陷修复不受此开关控制） |
| `window.__k4pUx.snapshot()` | `{on, wheel:{total,swallowed,edge,ctxSwitch,reversed}, jump:{armed,focused,cancelled,timeout}, paste:{placed,bumped,fallback}, err}`（操作体验层） |
| `Ctrl + = / - / 0` | 整页缩放（`userData/k4p-zoom.json`） |
| `--restore` | 整体还原官方原版 |

---

## 踩过的坑

- **共用 userData**：和安装版共用 `%APPDATA%\electron_for_kitten4`，单实例锁会切回先开的那个。
  工程数据都在里面，删副本目录不会丢工程。
- **`--js-flags=--max-old-space-size=4096` 会让页面直接卡死**（Electron 33），别加。
- **`analyze_path()` 对未知路径静默丢弃**：op 生成成功、不抛异常、undo 栈正常，只有 doc 不变。
  验证必须读 doc，不能只看 UI。
- **CSS 平移的三处连带**：attribute 必须归零（`get_relative_xy` 两边相加）、style 要写完整
  translate + scale、拖拽层搬家要连 style 一起清零。
- **cull 不能「父块出视口就整枝收」**：子树只往下/右长，方向判反了会把屏内块全藏掉。
- **cull 要节流**：逐帧 toggle `display` 比不裁剪还慢。
- **隐藏控件的动画会拖垮整页**：`visibility` / `will-change` / `contain:paint` 都无效，
  只有 `content-visibility:hidden`。
- **截图要等 15~20s**：作品加载完才画出来，早了只有空画布。
- **没有 GPU 会话时（远程/服务会话）编辑器起不来**：GPU 进程 `exit_code=5` 循环然后
  `GPU process isn't usable. Goodbye.`。给启动参数加
  `--no-sandbox --disable-gpu --disable-gpu-sandbox --in-process-gpu` 才能跑（`_probe/varpos1.js` 就是这么起的）。
- 文件被占用时先 `taskkill //IM "源码编辑器4.0.exe" //F`。

---

## 文件地图

```
src/editor/
  perf.js      workspace_to_json 单遍收集（注入 build/k4p-perf.js）
  cull.js      积木视口裁剪（子树包围盒 + 事件驱动重建 + 轻量校验）与平移节流（注入 build/k4p-cull.js）
  quiet.js     隐藏控件不渲染（注入 build/k4p-quiet.js）
  search.js    搜索索引增量序列化 + 搜索范围补全（注入 build/k4p-search.js，配合 srch 步骤）
  proc.js      自定义积木栏拼音排序 + 搜索栏（注入 build/k4p-proc.js，配合 proc 步骤）
  vsel.js      变量/列表下拉选择面板搜索 + 方向键 + 退格规则（注入 build/k4p-vsel.js，配合 vsel 步骤）
  sbar.js      积木区右/下滚动条热区扩展到屏幕边缘（注入 build/k4p-sbar.js，配合 sbar 步骤）
  load.js      读入工作区加速的开关与计数（注入 build/k4p-load.js，配合 load 步骤）
  ux.js        滚轮惯性/边界拦截 + 飞窗 foreignObject 命中区 + 搜索延迟跳转等待 + Ctrl+V 粘贴落点/连续偏移（注入 build/k4p-ux.js，配合 ux 步骤）
tools/
  patch_editor.js   打补丁 / 检查 / 还原 / 指定目录（--steps=des,sel,mut,pan,guide,num,rt,df,wdg,cull,quiet,swap,srch,proc,vsel,sbar,load,ux,main,thr；blk 已撤销）
  make_patch_pkg.js 生成给别人的补丁包（14 个改动文件 + 安装/还原脚本）
  test_editor.js    工作流测试：静态检查 + 官方备份重打比对 + --restore 清理 + 自检行为回归
  prof_top.js       profile 分析（--stacks / --kids=函数名）
dist/Kitten4编辑器/
  【优化说明】.txt   面向使用者的说明（含怎么关）
  resources/app/build/kitten.<hash>.js(.k4p.bak)   改过的 bundle
  resources/app/build/index.html(.k4p.bak)         注入 10 个 script
  resources/app/build/k4p-perf.js / k4p-cull.js / k4p-quiet.js / k4p-cloudswap.js / k4p-search.js / k4p-proc.js / k4p-vsel.js / k4p-sbar.js / k4p-load.js / k4p-ux.js
  resources/app/main/index.js(.k4p.bak)            启动开关 + 整页缩放
_probe/
  ed.js            编辑器探针（--file/--inject/--profile/--shot/--drag/--wheel/--combo/--after/--expr/--nogpu；默认最小化窗口，--show 才显示）
  varpos1.js       浮层拖拽绿线坐标探针（--file/--zoom=页面缩放/--canvas=画布滚轮档数/--dump/--dry）
  ed_*.js          一次性分析脚本（pan / cull / if / doc / jump ...）
_bench/
  ed_*.cpuprofile  CPU 采样
  ed_*.jpg / v2_*.jpg  截图对比
```

测试作品不入库（他人作品数据）：`_probe/chipmunk2d.bcm4`（5513 块，压力测试）、`_probe/petal_only.bcm4`（5 角色共 12760 块，计算器 7261 块，超重角色预载测试）、`预瞄.bcm4`（28 块，小作品路径必须用它）。

---

## 本地开发环境注意

```bash
env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS "dist/Kitten4编辑器/源码编辑器4.0.exe"
```

否则 Electron 会以 Node 模式启动，或 `NODE_OPTIONS` 注入的 shim 把 `fs.rmSync` 改成回收站操作，
导致 G: 盘路径删除报 `EBUSY`。
