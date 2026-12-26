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
| 点「开始」预览跑作品慢 / 想同步播放器那套运行时优化 | [EDITOR.md](EDITOR.md)（阶段 6h） |
| 用过积木搜索之后，正常编辑 / 点击也掉帧 | [EDITOR.md](EDITOR.md)（阶段 6i） |
| 搜函数名找不到调用它的积木 / 注释里的字搜不到 | [EDITOR.md](EDITOR.md)（阶段 6i 补充） |
| 函数多了，积木栏里找函数调用块费劲 / 想让函数按拼音排 | [EDITOR.md](EDITOR.md)（阶段 6j） |
| 变量 / 列表多了，下拉选择面板里翻着找太累 / 上下键选结果 / 退格删积木 | [EDITOR.md](EDITOR.md)（阶段 6k） |
| 积木区右侧/底部滚动条太难抓，想贴屏幕边缘就能拖动 | [EDITOR.md](EDITOR.md)（阶段 6l） |
| 想重新给官方编辑器打补丁 | [EDITOR.md](EDITOR.md)（补丁器）+ [../README.md](../README.md) |
| 想把补丁发给别人（只传 12 个改动文件） | [../README.md](../README.md)「分享给别人」+ [EDITOR.md](EDITOR.md)（补丁包） |
| 改完补丁想一条命令回归（静态 + 行为） | [../README.md](../README.md)「改完补丁跑回归」+ [EDITOR.md](EDITOR.md)「工作流测试工具」 |
| 忘了某个开关叫什么 | [EDITOR.md](EDITOR.md)（调试开关） |
| 环境起不来（`ELECTRON_RUN_AS_NODE` / `EBUSY`） | [EDITOR.md](EDITOR.md)（本地开发环境注意） |

---

## 代码边界

```
src/editor/   注入到官方 bundle 的脚本（perf / cull / quiet / cloudswap / search / proc / vsel / sbar）
tools/        补丁器 + 打包 + 工作流测试 + CDP profile 分析
docs/         本目录
dist/         官方产物副本 + 补丁（不入库）
```

完整文件地图见 [EDITOR.md](EDITOR.md) 的「文件地图」。
