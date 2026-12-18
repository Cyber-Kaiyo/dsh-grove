<div align="center">
  <img src="./plugin/icon.png" width="80" alt="Grove">
  <h1>Grove · 知识树</h1>
  <p>把一次项目理解保存为快照，在 DeepSeek Harness 里从任意节点继续工作。</p>
  <a href="https://github.com/deepseek-ai/deepseek-harness"><img alt="DeepSeek Harness" src="https://img.shields.io/badge/DeepSeek_Harness-0.3.x-4169E1"></a>
  <a href="./LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-17654f"></a>
  <a href="./docs/guide.md"><img alt="使用指南" src="https://img.shields.io/badge/docs-使用指南-17654f"></a>
</div>

Grove 是一个 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 插件。让 AI 读一次项目，把确认过的知识存下来。下次可以从同一份快照分别讨论不同模块，最后接上已有的报告 Skill，汇总各分支的成果。

## 在线安装

在 DSH 侧栏选择 **插件 → 添加插件 → 安装第三方插件**，将下面这行粘贴到「包名或地址」，点击 **安装**，然后选择 **立即启用**。

```text
git+https://github.com/Cyber-Kaiyo/dsh-grove.git#v0.2.0
```

也可以在命令行安装到 Web 配置。

```sh
dsh plugin --profile web add 'git+https://github.com/Cyber-Kaiyo/dsh-grove.git#v0.2.0'
dsh web
```

如果 Web 已经在运行，请重启该实例。打开侧栏的 **Grove · 知识树**，或进入已有会话顶部的 **知识树** 标签。插件包含编译产物，直接使用 DSH 已配置的模型、工具和子代理。

已测试 DSH `0.3.0-rc.3`、Node.js `24.24.0`、pnpm `10.32.1` 和 Linux ARM64。命令行安装需要 Git 和 pnpm。

![从项目知识分出购物车和收据两条分支，再用报告 Skill 汇总](./docs/grove.png)

## 快速上手

1. **存一份知识快照。** 在已有会话点「知识树 → 保存当前会话知识」，选择一条回复或请 AI 提炼会话，编辑后保存。
2. **并行处理两个模块。** 选中快照，点「新分支」，写下任务。预览后发送，再回到快照创建第二条分支。每条分支都可以打开自己的 DSH 会话。
3. **复用一份报告模板。** 将两条回复分别保存为「成果」。导入 [示例 SKILL.md](./example/SKILL.md)，在一份成果上点「套用已有 Skill」，把另一份成果加入上游，发送即可得到 [这样的报告](./docs/example-report.md)。

画布连线表示上下文来源，可选择全文、仅引用摘要或暂停。快照会固定保存时的上游版本。登记过的文件发生变化时，受影响的分支会标记为「需复核」。工作分支共享工作区文件，Skill 导入导出只包含 `SKILL.md`。

Agent 可以直接调用内置 `grove` 工具批量 `read`、`validate`、`export`、`import` 和 `sessions`，不需要逐个点击节点。命令行也支持离线处理同一张 SQLite 图：

```sh
grove validate --db ~/.dsh/profiles/web/grove/graph.sqlite --project /path/to/project
grove export --db ~/.dsh/profiles/web/grove/graph.sqlite --project /path/to/project --format json --output grove.json
grove import --db ~/.dsh/profiles/web/grove/graph.sqlite --project /path/to/project --input grove.json --dry-run
```

导入会先创建 `graph.sqlite.before-import-<timestamp>.bak`，再写入整图。`sessions` 批量读取选定会话的用户消息、助手回复和工具摘要，适合交给 Agent 生成草稿节点；它不会向原会话追加消息。

[使用指南](./docs/guide.md) · [开发、离线安装与备份](./docs/development.md) · [反馈问题](https://github.com/Cyber-Kaiyo/dsh-grove/issues)

## 引用与鸣谢

- [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 提供插件系统、会话、工具与子代理运行环境。
- [ThoughtDAG](https://github.com/chenxiachan/thoughtdag)（Xia Chen）启发了用连线表达上下文来源的画布设计。
- [DSH Workflow Lite](https://github.com/xiaoso456/dsh-workflow-lite)（xiaoso）为 DSH 界面接入、会话调用和 Skill 复用提供了参考。
- [Lucide](https://github.com/lucide-icons/lucide) 提供界面图标，[YAML](https://github.com/eemeli/yaml) 负责读写 Skill 元数据。

引用本项目时可使用 [CITATION.cff](./CITATION.cff) 或 GitHub 仓库侧栏的 **Cite this repository**。

## 开源许可

Grove 原创部分采用 [MIT License](./LICENSE)。上游项目与打包依赖的版权归原作者所有，许可文本和参考版本见 [第三方声明](./plugin/NOTICE.md)。
