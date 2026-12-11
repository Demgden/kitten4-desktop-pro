# 文档索引（编辑器）

| 文档 | 内容 |
|---|---|
| [../README.md](../README.md) | 面向使用者：修了什么、怎么用、怎么重新打补丁 |
| [EDITOR.md](EDITOR.md) | 面向改代码的人：卡顿根因、每处补丁的做法、踩过的坑、调试开关 |

---

## 怎么查

| 你手上的问题 | 去哪 |
|---|---|
| 编辑器里积木多就卡、拖视角卡、改值卡 | [EDITOR.md](EDITOR.md)（阶段 6a~6d） |
| if 块 `+/-` 加层卡十几秒 | [EDITOR.md](EDITOR.md)（阶段 6c） |
| 编辑器界面在大屏上太小 / 想整页缩放 | [EDITOR.md](EDITOR.md)（阶段 6e） |
| 想重新给官方编辑器打补丁 | [EDITOR.md](EDITOR.md)（补丁器）+ [../README.md](../README.md) |
| 忘了某个开关叫什么 | [EDITOR.md](EDITOR.md)（调试开关） |
| 环境起不来（`ELECTRON_RUN_AS_NODE` / `EBUSY`） | [EDITOR.md](EDITOR.md)（本地开发环境注意） |

---

## 代码边界

```
src/editor/   注入到官方 bundle 的脚本（perf / cull / quiet / cloudswap）
tools/        补丁器 + CDP profile 分析
docs/         本目录
dist/         官方产物副本 + 补丁（不入库）
```

完整文件地图见 [EDITOR.md](EDITOR.md) 的「文件地图」。
