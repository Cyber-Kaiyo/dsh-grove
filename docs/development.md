# 开发、测试与备份

[返回首页](../README.md) · [使用指南](guide.md)

直接安装插件只需使用 DSH 自带的模型配置。下面的 Podman 环境用于本地开发和演示，支持 Linux。请在仓库根目录执行命令。首次进入 DSH 时，在左侧的工作区列表添加 `/projects/example`。首次调用模型前，请自行配置演示环境的 `.key`。

## Podman 开发环境

开发容器持久复用，`dsh-grove-home` 存储 DSH 配置、会话和图数据库，`dsh-grove-modules` 存储前端开发依赖。宿主只挂载 `plugin/`、`example/` 和只读 `scripts/`。新机器先启动 Podman，在仓库根目录放置 `.key`，使用自己提供的兼容 Chat Completions 接口。密钥仅经 stdin 传给开发启动器和 DSH 进程环境，不写进插件、模型补丁或 Git。

```ini
base_url = "https://gateway.example/v1"
key = "your-api-key"
model_name = "your-model-id"
```

```sh
./dev.sh setup      # 首次安装工具和依赖，并链接源码
./dev.sh open       # 启动或打开已有实例
./dev.sh status
./dev.sh build      # 修改源码后构建
./dev.sh restart    # 服务端改动或 .key 改动后重启
./dev.sh stop       # 只停止 DSH，保留容器及卷
./dev.sh backup     # 在线备份到宿主 backups/，校验 SQLite 完整性
```

数据保存在 DSH profile 下的 `grove/graph.sqlite`，每个工作区绝对路径对应一张图。容器内默认路径为 `/root/.dsh/profiles/web/grove/`。迁移到 Linux 时，先停掉目标 DSH，将目标旧 `grove/` 目录整体另存，创建空的同名目录，把备份文件复制为 `graph.sqlite`，再启动 DSH。相同项目的绝对路径要一致。图备份包含明确保存的知识、引用、节点布局和会话 ID。要恢复原生会话，还需要独立保留 DSH 原来的配置及会话数据。跨路径复用可通过导出包含上游的 Skill 完成。

## 验证与开发

- `./dev.sh test` 运行 6 组无网络测试，覆盖版本锁定、去重、隔离、并发写保护、文件依赖、回复过滤与 Skill 往返。
- `./dev.sh browser` 在默认演示工作区创建或复用「书店项目规范」并下载 Skill。`./dev.sh live` 通过真实模型运行两条分支和报告，已存在的示例节点会复用。请在专用 `example` 工作区执行，真实模型测试消耗调用额度。
- `podman exec -e GROVE_LIVE=1 dsh-grove node tests/delegation.mjs` 从示例快照发起子代理委派。`podman exec dsh-grove node tests/verify.mjs` 检查已有示例的侧栏、会话页、回复读取和成果导出。`./dev.sh release` 构建、测试、打包到 `release/`。`./dev.sh check-release` 从 Linux 压缩包解压，在独立临时 profile 中运行安装脚本并通过浏览器检查插件。
- `plugin/src/graph.ts` 管理 DAG 和上下文继承。`store.ts` 管理 SQLite 和文件指纹，`index.ts` 提供 DSH Connection 路由，`bridge.ts` 调用 DSH 会话服务。前端使用 TypeScript、React、SVG 和 DSH 的界面插槽。

## 发布与维护

仓库根目录的 `package.json` 是在线安装入口。`plugin/package.json` 用于开发和独立打包。运行 `./dev.sh build` 后，提交 `plugin/dist/index.mjs` 和 `plugin/dist/client.js`。修改版本或插件清单时要同步两个入口。Git 安装直接读取提交中的产物，无需执行 `prepare`。

本机 Podman 的 `./dev.sh open` 会打开带登录信息的本地 DSH 页面。`./dev.sh url` 仅用于在自己的终端查看地址。开发环境的 `example/` 映射为 `/projects/example`，可把其他项目副本放入已忽略的 `example/projects/`，再在 DSH 中添加对应工作区。普通 Linux 用户可直接在 DSH 里添加服务器上的项目路径。

## 离线安装

`./dev.sh release` 生成 Linux 压缩包。将它解压到空目录，执行 `./install.sh`，再重启 DSH。目标环境需已有 Node、pnpm 和 DSH。自定义配置可以使用 `GROVE_PROFILE=my-web ./install.sh`。安装后保留本地包，供 pnpm 后续重装使用。

## Agent 工具与批量会话

插件加载后，DSH 工具列表会出现 `grove`。它接受 `read`、`validate`、`export`、`import` 和 `sessions` 五种 action。`import` 支持 `dryRun: true`，正式写入会先创建 `graph.sqlite.before-import-<timestamp>.bak`；`sessions` 可指定 `sessionIds`、`maxEvents`、`includeTools` 和 `includeReasoning`，返回用户消息、助手回复、工具结果和推理片段的结构化列表。模型可以先调用 `sessions` 生成草稿，再调用 `grove import` 一次性导入几十个节点。

`grove` 以当前 Agent 的 `session.header.cwd` 查找 DSH 工作区，只能读写当前项目。它不会向原始历史会话追加提炼消息。完整图 JSON/Markdown 可以从 Agent 工具、命令行和画布之间往返。
