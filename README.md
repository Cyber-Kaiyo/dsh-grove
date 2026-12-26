<div align="center">
  <img src="./plugin/icon.png" width="80" alt="Grove">
  <h1>Grove · 知识树</h1>
  <p>把一次项目理解保存为快照，在 DeepSeek Harness 里从任意节点继续工作。</p>
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img alt="DeepSeek Harness" src="https://img.shields.io/badge/DeepSeek_Harness-0.3_%7C_0.4_alpha-4169E1"></a>
  <a href="./LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-17654f"></a>
  <a href="./docs/guide.md"><img alt="使用指南" src="https://img.shields.io/badge/docs-使用指南-17654f"></a>
</div>

Grove 是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件。让 AI 读一次项目，把确认过的知识存下来。下次可以从同一份快照分别讨论不同模块，最后接上已有的报告 Skill，汇总各分支的成果。

## 安装与更新

推荐使用 DSH 的**自定义插件索引**：

1. 在 **插件 → 实验性插件** 启用 **自定义插件索引**。
2. 打开 **插件 → 发现 → 添加索引源**，填入以下地址。使用仓库地址时，索引文件路径和 Git 引用均留空。

```text
https://github.com/Cyber-Kaiyo/dsh-grove
```

3. 在「发现」选择 **Grove · 知识树**，核对仓库来源并安装。以后读取或刷新索引时，DSH 会比较版本；点击 **更新** 并确认才会安装。

也可以直接添加 [原始 JSON 索引](https://raw.githubusercontent.com/Cyber-Kaiyo/dsh-grove/main/index.json)。只需添加一种来源。GitHub Release 用于查看说明和下载离线包，DSH 不会自动订阅 GitHub。

**从旧安装迁移**：用 `.tgz`、`link:`、分支或 `#v0.5.0` 等标签安装的副本可显示「有新版本」，但不支持直接 Git 更新。建议先[备份](docs/development.md)，在原 profile 中切换到索引提供的完整提交号安装。保留 `grove/` 数据目录和项目原路径，不要清除插件数据。

从本仓库运行以下命令，也可固定到本版的完整提交号。后续仍需添加上述索引来发现新版。

```sh
./install.sh --online
dsh web
```

如果 Web 已经在运行，请重启该实例。打开侧栏的 **Grove · 知识树**，或进入已有会话顶部的 **知识树** 标签。插件包含编译产物，直接使用 DSH 已配置的模型、工具和子代理。

已测试 DSH `0.4.0-alpha.1`（macOS ARM64 桌面端自带 CLI / Web）和 `0.3.0-rc.3`（Linux ARM64）。桌面版命令行安装时先完全退出应用，运行 `GROVE_PROFILE=desktop ./install.sh --online`，完成后重新打开应用。不同 profile 的图和会话相互独立。

![从项目知识分出购物车和收据两条分支，再用报告 Skill 汇总](./docs/grove.png)

## 快速上手

1. **存一份知识快照。** 在已有会话点「知识树 → 保存当前会话知识」，选择一条回复或请 AI 提炼会话，编辑后保存。
2. **并行处理两个模块。** 选中快照，点「新分支」，写下任务。点节点的对话图标或右侧「开启对话」，DSH 会新建会话并自动发出一次只读知识请求。接着直接在 DSH 提问，或要求执行节点任务。回到快照可创建第二条分支。
3. **复用一份报告模板。** 将两条回复分别保存为「成果」。导入 [示例 SKILL.md](./example/SKILL.md)，在一份成果上点「套用已有 Skill」，把另一份成果加入上游，开启对话并要求按模板生成 [这样的报告](./docs/example-report.md)。

画布连线表示上下文来源，可选择全文、仅引用摘要或暂停。快照会固定保存时的上游版本。登记过的文件发生变化时，受影响的分支会标记为「需复核」。工作分支共享工作区文件，Skill 导入导出只包含 `SKILL.md`。

## 批量整理项目

- **批量提炼**：按标题、日期和轮次选择历史会话与子代理，预览真实用户消息、助手回复和可选工具摘要。Grove 在独立会话生成草稿，审核后一次性导入。源会话只读。
- **整图交换**：导入 [28 节点示例](./example/grove-28.json) 试试。支持 JSON 和带分层目录的 Markdown，默认按 ID 合并，先显示差异。最近 30 次写入可在「历史与撤销」恢复。
- **管理**：旧图可在「管理 → 补全分组和标签」逐条预览建议。支持筛选、多选、折叠子树和级联删除。检测到外部写入时可以载入最新或另存草稿。
- **画布**：左上角箭头用于单选、框选和成组拖动，手形用于平移。右侧详情可收起或拖动分隔线调整宽度。
- **长文本**：Agent 支持按字段分页查询、文件导入导出、批量 `patch`、内容警告和文字差异。详情栏可查看知识 token 估算和设置预算。

DSH Agent 可以直接调用 `grove` 工具。试着说：「用 grove 只读节点摘要，列出本工作区除当前会话外的历史和子代理，按模块预览哪些节点需要补充，等我核对后再写入。」命令行和 Agent 共用同一套图校验与版本检查，均无需浏览器 Cookie。

```sh
# 在目标项目根目录执行。自定义 profile 可指定 DSH_PROFILE_DIR。
GROVE="${DSH_PROFILE_DIR:-${DSH_HOME:-$HOME/.dsh}/profiles/web}/node_modules/.bin/grove"
"$GROVE" validate
"$GROVE" export --format markdown --output grove.md
"$GROVE" import --input batch.json --dry-run
```

[批量导入、会话范围与恢复](./docs/batch.md) · [使用指南](./docs/guide.md) · [开发、离线安装与备份](./docs/development.md) · [反馈问题](https://github.com/Cyber-Kaiyo/dsh-grove/issues)

## 引用与鸣谢

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供插件系统、会话、工具与子代理运行环境。
- [ThoughtDAG](https://github.com/chenxiachan/thoughtdag)（Xia Chen）启发了用连线表达上下文来源的画布设计。
- [DSH Workflow Lite](https://github.com/xiaoso456/dsh-workflow-lite)（xiaoso）为 DSH 界面接入、会话调用和 Skill 复用提供了参考。
- [Lucide](https://github.com/lucide-icons/lucide) 提供界面图标，[YAML](https://github.com/eemeli/yaml) 负责读写 Skill 元数据。

引用本项目时可使用 [CITATION.cff](./CITATION.cff) 或 GitHub 仓库侧栏的 **Cite this repository**。

## 开源许可

Grove 原创部分采用 [MIT License](./LICENSE)。上游项目与打包依赖的版权归原作者所有，许可文本和参考版本见 [第三方声明](./plugin/NOTICE.md)。
