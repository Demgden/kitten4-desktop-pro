# Kitten4 桌面编辑器

[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/platform-Windows%20x64-lightgrey.svg)](#已知限制)
[![Download:Release](https://img.shields.io/badge/Download-编辑器补丁-brightgreen.svg)](https://github.com/Demgden/kitten4-desktop-pro/releases/latest)

编程猫「源码编辑器 4.0」的性能&操作体验优化副本。

## 做了什么

| 原来的问题 | 官方 | 这个版本 |
|---|---|---|
| 超多积木时改值 | 每次395 ms | 100 ms |
| 不动也掉帧 | 22fps | 60 |
| 拖动画布 | 例：96ms/f（≈10fps） | **51ms/f（≈20fps） |
| if 块点 `+` 加一层 | 13.4s | **0.22 s**（实测保真） |
| ui太大 | 只能缩放积木区 | 同浏览器（`Ctrl` + `=` / `-` / `0`） |
| 运行时慢成构式 | 什么叫每帧才跑20k积木 | 我直接500% |
| 积木搜索有性能漏洞 | 点一下画布近 1 秒 | 1 ms/f |
| 积木搜索查不到函数调用 | 只搜到函数定义头，注释不参与 | 调用处+注释 |
| 自定义积木太多找不到 | 按创建时间排一长串，百年内无人能找到想要的函数 | 按拼音排序，顶部搜索框直接过滤 |
| 变量 / 列表太多找不到 | 下拉选项里每次翻半天 | 下拉里可搜索，鼠标/方向键 |
| 积木区滚动条难抓 | 妈的真的有人能流畅使用吗 | 比较好抓 |
| 触控板滑到底还带惯性、下拉选完积木区乱滑 | 惯性会串到别处 | 到边界或换区域立即吃掉余速 |
| 第一次点开列表/变量积木栏抓不到第一块 | 面板透明层挡住命中 | 面板只让可见区域可点，积木直接能抓 |
| 拖函数头松手误进重命名 | 会 | 拖动过就不弹，点一下仍可改名 |
| 搜到别的角色里的积木，点结果要再点一次 | 被加载动画打断 | 等加载完一次定位并高亮 |
| Ctrl+V 粘积木总跑到左上角、还老被已有积木挤开 | 默认落点 + 检测重叠后斜推 | 贴在鼠标处，连按按原偏移往右下排 |
| 打开超多积木的角色慢 | 7261 块读入工作区 10.8 秒 | **约 8.3 秒**（建块/连线 6.2 → 3.7 秒） |
| 本地作品接不到社区 | 不支持 | 「保存」旁新增「以本地作品替换」 |

## 快速开始（打补丁）

准备副本时，把官方安装目录（默认 `C:\Program Files\kitten4-desktop`）整份拷到 `dist/Kitten4编辑器/` ，跑👇

```bash
node tools/patch_editor.js --check     # 检查编辑器版本（要求最新版 4.11.20，版本号已经停更，现在官网下载就是）
node tools/patch_editor.js             # 补丁（幂等，自动留 .k4p.bak）
```


- node tools/patch_editor.js --restore   # 还原成官方原版
- 默认目标是 `dist/Kitten4编辑器/`，用 `--target=路径` 指向别的安装目录（必须含 `resources/app`）
- `--steps=des,sel,mut,pan,cull,quiet,main` 只打其中几步
- 依赖 Node 18+，不需要 `npm install`


完成后运行 `dist/Kitten4编辑器/源码编辑器4.0.exe`

**与安装版共用同一份工程数据**（`%APPDATA%\electron_for_kitten4`），工程数据都在这个目录里，删副本目录不会丢工程

## 更多信息

- 每项优化的使用说明与关闭方式：编辑器目录里的 `【优化说明】.txt`
- 文档索引：[docs/README.md](docs/README.md)
- 实现原理、实测数据、重新打包与回归测试：[docs/EDITOR.md](docs/EDITOR.md)

## 已知限制&许可

只支持 Windows x64，针对官方 4.11.20 版本。

本仓库只放补丁脚本与文档，不含编辑器本体；编辑器本体及资源版权归编程猫官方所有，请遵守官方服务条款。项目自身内容以 [MIT 许可](LICENSE) 发布。