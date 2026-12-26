# Kitten4 桌面编辑器（性能副本）

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#已知限制)

官方桌面编辑器（编程猫「源码编辑器 4.0」）**整份复制后打补丁**：功能与安装版完全一致，
只修积木多时的卡顿，并补上整页缩放。安装版本身一行不动。

---

## 修了什么

| 问题 | 官方 | 副本 |
|---|---|---|
| 一个角色 5513 块时改一次值 | 395 ms | **100 ms** |
| 静止帧率（就是不动也卡） | 22 fps | **60 fps** |
| 拖动画布 | 96 ms/帧（10 fps） | **51 ms/帧（20 fps）** |
| if 块点一次 `+` 加层 | 13.4 s | **0.22 s** |
| 界面在大屏上占比过大 | 只能缩放积木区 | 整页 `Ctrl+= / Ctrl+- / Ctrl+0` |
| 「开始」预览里跑作品（大作品脚本多） | 官方原版解释器 | 同步播放器副本的运行时优化（原生数值运算 / 列表反查缓存 / 控件隐藏不刷新等） |
| 积木搜索搜过一次之后，正常编辑/点击也掉帧 | 改一次值整库序列化；点一下画布近 1 秒 | 搜索索引增量更新 + 点击判断不再扫 `innerHTML`（5251 块实测：点击 ~1 s → ~1 ms，改值不再整库序列化） |
| 积木搜索搜不到函数调用处 / 注释里的字 | 搜函数名只命中定义头；注释不参与搜索 | 调用块按被调函数名进索引（显示 `函数名[…]`）；块注释全文进索引（显示 `[注释：…]`，统一染 `#3882FF`），注释增删改实时刷新 |
| 函数多了积木栏里翻着找 | 调用块按创建时间排一长串、没有搜索 | 函数积木栏按拼音排序 + 顶部搜索栏，输入函数名过滤到匹配的调用块 |
| 变量/列表多了下拉选项里翻着找 | 选变量/列表要一行行翻，没有搜索 | 变量/列表选择面板加搜索框（贴近积木一侧，打开即聚焦，Enter 选第一匹配；原排序不变） |

另外「保存」旁多了一个「以本地作品替换」（用本地 `.bcm4` 覆盖当前云端作品内容，`work_id` 不变）。

细节、测量数据、踩过的坑都在 [docs/EDITOR.md](docs/EDITOR.md)；
面向使用者的 16 条说明（含怎么关掉每一项）是产物目录里的 `【优化说明】.txt`，由补丁器生成。

---

## 用法

双击 `dist/Kitten4编辑器/源码编辑器4.0.exe` 直接用。

**与安装版共用同一份工程数据**（`%APPDATA%\electron_for_kitten4`），所以**两者不能同时开**——
后开的那个会被单实例锁切回先开的窗口。工程数据都在这个目录里，删副本目录不会丢工程。

---

## 重新打补丁

```bash
node tools/patch_editor.js --check     # 先检查能不能对上
node tools/patch_editor.js             # 打上（幂等，自动留 .k4p.bak）
node tools/patch_editor.js --restore   # 还原成官方原版
```

- 默认目标是 `dist/Kitten4编辑器/`，用 `--target=路径` 指向别的安装目录（必须含 `resources/app`）。
- `--steps=des,sel,mut,pan,guide,cull,quiet,swap,srch,proc,vsel,main,num,rt,df,wdg` 只打其中几步（`blk` 已撤销，不再提供）。
- 只依赖 Node 18+，不需要 `npm install`。

重新准备一份副本时，把官方安装目录（默认 `C:\Program Files\kitten4-desktop`）整份拷到
`dist/Kitten4编辑器/` 再跑补丁器即可。

---

## 改完补丁跑回归

```bash
node tools/test_editor.js           # 静态（检查 + 官方备份重打比对 + --restore 清理）+ 行为回归
node tools/test_editor.js --static  # 只做静态，几秒
```

行为回归会自动同步 `_tmp/k4probe` 测试副本、生成测试作品并调用 `_probe/ed.js --ready`（等工作区积木就绪再执行，
比固定 `--wait` 少空等）；任一用例失败退出码 1。详见 [docs/EDITOR.md](docs/EDITOR.md)「工作流测试工具」。

---

## 分享给别人（只传补丁包）

副本整份约 400 MB，但真正改过的只有 **12 个文件**（6.2 MB），打成 zip 约 1.9 MB：

```bash
node tools/make_patch_pkg.js --zip
# 产物：dist/k4p编辑器补丁.zip
```

包里是 `安装补丁.bat` / `还原补丁.bat` / `说明.txt` / `【优化说明】.txt` / `files/`（12 个文件按原路径摆好）。

**收补丁的人怎么做**：

1. 关掉正在运行的编辑器，把 zip **整个解压**（不要只把 bat 拖出来点）；
2. 双击 `安装补丁.bat`，按提示把 `源码编辑器4.0.exe` 或它的安装文件夹拖进黑窗口，回车；
3. 显示「装好了」后，正常双击编辑器即可。想撤销就双击 `还原补丁.bat`，同样拖一次。

安装脚本会先把官方原文件备份成 `*.k4p.bak` 再覆盖；脚本只适用 **4.11.20**，
版本不同会提示「版本和补丁不一致」并停下，不会改任何文件。原理和文件清单见
[docs/EDITOR.md](docs/EDITOR.md) 的「补丁包」。

> 不跑脚本也行：把 `files` 里的 `build`、`main` 两个文件夹拖进「编辑器目录\resources\app\」覆盖。

---

## 目录

```
src/editor/
  perf.js      workspace_to_json 单遍收集（注入 build/k4p-perf.js）
  cull.js      积木视口裁剪 + 平移节流（注入 build/k4p-cull.js）
  quiet.js     隐藏控件不渲染（注入 build/k4p-quiet.js）
  cloudswap.js 「以本地作品替换」按钮（注入 build/k4p-cloudswap.js）
  search.js    搜索索引增量序列化 + 搜索范围补全（注入 build/k4p-search.js，配合 srch 步骤）
  proc.js      自定义积木栏拼音排序 + 搜索栏（注入 build/k4p-proc.js，配合 proc 步骤）
  vsel.js      变量/列表下拉选择面板搜索 + 方向键 + 退格规则（注入 build/k4p-vsel.js，配合 vsel 步骤）
  sbar.js      积木区右/下滚动条热区扩到屏幕边缘（注入 build/k4p-sbar.js，配合 sbar 步骤）
tools/
  patch_editor.js   打补丁 / 检查 / 还原 / 指定目录
  make_patch_pkg.js 生成给别人的补丁包（只含改动文件 + 安装/还原脚本，--zip 出压缩包）
  test_editor.js    工作流测试：静态检查 + 官方备份重打比对 + 自检行为回归（--static 只做静态）
  prof_top.js       CDP profile 分析（--stacks / --kids=函数名）
docs/
  README.md         文档索引
  EDITOR.md         实现笔记
dist/Kitten4编辑器/   官方产物副本 + 补丁（不入库）
```

---

## 本地开发环境注意

```bash
env -u ELECTRON_RUN_AS_NODE -u NODE_OPTIONS "dist/Kitten4编辑器/源码编辑器4.0.exe"
```

否则 Electron 会以 Node 模式启动，或 `NODE_OPTIONS` 注入的 shim 把 `fs.rmSync` 改成回收站操作，
导致 G: 盘路径删除报 `EBUSY`。

文件被占用时先 `taskkill //IM "源码编辑器4.0.exe" //F`。

## 已知限制

**只有 Windows x64。** 补丁针对官方 4.11.20 的 Electron 33 产物（`kitten.<hash>.js`），
官方换版本后 `--check` 会先告诉你哪一处对不上。

---

## 声明与许可

本项目不修改、不重分发官方安装包：仓库里只放补丁脚本和注入脚本，
编辑器本体由使用者自己从官方安装目录复制。

本项目自身内容（`src/editor`、`tools`、文档）以 [MIT 许可](LICENSE) 发布，
可以自由使用、修改、分发、商用，保留版权声明即可。编辑器本体及其中的资源版权归编程猫官方所有。

请遵守官方服务条款，不要用它绕过平台权限机制。
