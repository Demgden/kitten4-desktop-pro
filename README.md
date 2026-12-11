# Kitten4 桌面编辑器（性能副本）

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#已知限制)

官方桌面编辑器（编程猫「源码编辑器 4.0」）**整份复制后打补丁**：功能与安装版完全一致，
只修积木多时的卡顿，并补上整页缩放。安装版本身一行不动。

纯播放器是另一个独立项目（[kitten4_player_pro](https://github.com/Demgden/kitten4_player_pro)），
两者互不依赖。

| 项目 | 产物 | 实现笔记 |
|---|---|---|
| 编辑器性能副本（本仓库） | `dist/Kitten4编辑器/` | [docs/EDITOR.md](docs/EDITOR.md) |

---

## 修了什么

| 问题 | 官方 | 副本 |
|---|---|---|
| 一个角色 5513 块时改一次值 | 395 ms | **100 ms** |
| 静止帧率（就是不动也卡） | 22 fps | **60 fps** |
| 拖动画布 | 96 ms/帧（10 fps） | **51 ms/帧（20 fps）** |
| if 块点一次 `+` 加层 | 13.4 s | **0.22 s** |
| 界面在大屏上占比过大 | 只能缩放积木区 | 整页 `Ctrl+= / Ctrl+- / Ctrl+0` |

另外「保存」旁多了一个「以本地作品替换」（用本地 `.bcm4` 覆盖当前云端作品内容，`work_id` 不变）。

细节、测量数据、踩过的坑都在 [docs/EDITOR.md](docs/EDITOR.md)；
面向使用者的 9 条说明（含怎么关掉每一项）是产物目录里的 `【优化说明】.txt`，由补丁器生成。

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
- `--steps=des,sel,mut,pan,cull,quiet,main` 只打其中几步。
- 只依赖 Node 18+，不需要 `npm install`。

重新准备一份副本时，把官方安装目录（默认 `C:\Program Files\kitten4-desktop`）整份拷到
`dist/Kitten4编辑器/` 再跑补丁器即可。

---

## 目录

```
src/editor/
  perf.js      workspace_to_json 单遍收集（注入 build/k4p-perf.js）
  cull.js      积木视口裁剪 + 平移节流（注入 build/k4p-cull.js）
  quiet.js     隐藏控件不渲染（注入 build/k4p-quiet.js）
  cloudswap.js 「以本地作品替换」按钮（注入 build/k4p-cloudswap.js）
tools/
  patch_editor.js   打补丁 / 检查 / 还原 / 指定目录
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

本项目自身写的代码（`src/editor`、`tools`、文档）以 [MIT 许可](LICENSE) 发布，
可以自由使用、修改、分发、商用，保留版权声明即可。编辑器本体及其中的资源版权归编程猫官方所有。

请遵守官方服务条款，不要用它绕过平台的权限机制。
