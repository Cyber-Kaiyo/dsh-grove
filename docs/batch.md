# 批量导入、会话提炼与恢复

[返回首页](../README.md) · [使用指南](guide.md) · [示例：四个工作包、28 个节点](../example/grove-28.json)

## 旧图第一次打开

沿用原来的 DSH profile 和工作区绝对路径。新版本继续读取 `grove_v1`，新增 `grove_history` 保存写入前的项目数据。打开或校验不会重写旧图。已有版本 0 的空行可正常保存。数据库行版本与 JSON 版本不一致时，修复以行版本为准。

1. 先从「导出整图 → 原始数据」下载原文，或运行下方 `export --raw`。Podman 实例也可运行 `./dev.sh backup` 在线备份整个数据库。
2. 如果存在悬空引用、循环、重复 ID、损坏快照等，画布会显示可恢复部分。点「查看与修复」检查问题。确认修复后才会将隔离坏节点、移除坏边或暂停无摘要引用后的结果写回。原文会保留在历史里。无法解析的 JSON 不会被自动清空，请恢复有效备份或修好原文再替换。
3. 每个项目上限为 500 节点、16 MiB 紧凑 JSON。超限旧图仍可分多次删除、缩短正文，直至回到限制内。整图导入按合并后的总量校验，错误时整批拒绝。

## 直接让 Agent 建图

`grove` 使用当前 DSH 会话工作目录对应的工作区。`read` 返回图、复核项和历史索引；`validate` 不传文档时校验数据库中的图；`export` 支持 `json` 和 `markdown`。`import` 默认仅预览，正式写入必须指定 `dryRun:false` 和预览得到的 `rev`。以下请求分开调用，正式导入时把示例版本 7 换成上一步返回的值。

```json
{"action":"import","document":"{\"nodes\":[{\"id\":\"project\",\"title\":\"项目\",\"text\":\"金额按分存储\"},{\"id\":\"wp1\",\"title\":\"模块一\",\"text\":\"目录\",\"parents\":[\"project\"]}]}","dryRun":true}
```

```json
{"action":"import","document":"{\"nodes\":[{\"id\":\"project\",\"title\":\"项目\",\"text\":\"金额按分存储\"},{\"id\":\"wp1\",\"title\":\"模块一\",\"text\":\"目录\",\"parents\":[\"project\"]}]}","dryRun":false,"rev":7}
```

对较大的整图，建议用 CLI 文件导出，避免 DSH 对单次工具结果的长度限制。Agent 工具仅接收文档字符串，不需要读取浏览器 Cookie。

## CLI

DSH 安装后可直接运行 profile 内的可执行文件。下例适用于 Linux，在目标项目目录执行。也可以用 `--project` 和 `--db` 显式指定绝对路径。在源码仓库运行可使用 `node scripts/grove-cli.mjs`。

```sh
GROVE="${DSH_PROFILE_DIR:-${DSH_HOME:-$HOME/.dsh}/profiles/web}/node_modules/.bin/grove"
"$GROVE" validate
"$GROVE" export --raw --output before.json
"$GROVE" validate --input batch.json
"$GROVE" import --input batch.json --layout --dry-run
# 核对结果，把 7 换成实际返回的 rev。保持文档、导入方式和布局参数相同。
"$GROVE" import --input batch.json --layout --rev 7
"$GROVE" export --format markdown --output graph.md
"$GROVE" history
# 按 history 列出的项目备份 ID 和当前 rev 下载或恢复
"$GROVE" export --backup 12 --output version-12.json
"$GROVE" restore --backup 12 --rev 8
```

`validate --input` 单独校验文件；带 `--project` 或 `--db` 时也检查与目标图合并的结果。`--input -` 支持标准输入。输出文件不会覆盖已有文件。`--dry-run` 不写图或历史。已存在的图更新需带 `--rev`。默认按 ID 合并，`--replace` 才替换整图并删除未列出的节点。对应 Agent 参数为 `mode: "replace"`、`autoLayout: true`。差异报告的 `added`、`replaced`、`removed`、`skipped` 分别为新增、更新、删除、未变数量；`diff` 列出变化的 ID 和标题。无变化不会增加版本。检查 `valid`、`written` 和 `issues`，不要只看退出状态。

## 文档格式

```json
{"nodes":[
  {"id":"root","title":"基础约定","summary":"按分计价","text":"所有金额以分保存。","group":"通用","tags":["规则"]},
  {"id":"cart","kind":"note","title":"购物车","text":"小计为单价乘数量。","parents":["root"]},
  {"id":"brief","kind":"snapshot","title":"已复核","text":"本轮已确认。","parents":[{"from":"cart","mode":"full"}]}
]}
```

`kind` 默认为 `note`。`parents` 可以引用同批稍后出现或合并目标中已有的 ID，字符串形式等价于 `full`。节点缺少坐标时自动布局；`--layout` 重排整图。缺少 ID 时按类型、标题、正文和上游生成确定性 ID；若后续需要改写正文或区分重复记录，请显式使用固定 ID。已锁定的快照内容不能原地替换，改用新 ID。Markdown 以末尾 `grove-graph-v1` 标记后的 JSON 为回读依据，修改前面的展示文字不会改变导入数据。整图可能含有项目知识和会话 ID，导出不含完整对话。跨工作区时请清空旧 `runs`，来源标记仍可保留。

## 多会话提炼

点击「批量提炼」，勾选工作区会话，分别填写起止轮次、消息序号或留空。范围含两端，同时设置则取交集。预览中包含用户消息、助手可见文本，可选工具名称及单次结果前 280 个字符；不包含隐藏推理、系统消息、原始工具参数、图片或附件。已登记的子代理会标注父会话。选择「独立会话生成草稿」后按约 48000 字符分批，使用 DSH 当前默认模型，新会话会消耗模型额度。停止等待不会终止已交给 DSH 的任务。

生成结果为可编辑的节点 JSON。每条记录都可核对标题、摘要、父节点 ID 及 `sources` 中的会话 ID、消息序号、轮次和草稿会话。校验并预览后才可确认导入。预览后有外部写入请重新校验。资料中的敏感内容应在发送前自行核对，工具摘要仅做常见凭据格式遮挡。

Agent 使用 `{"action":"sessions"}` 列出当前工作区 ID 和子代理关系。用 `{"action":"sessions","sessionIds":["session-a","session-b"],"firstTurn":1,"lastTurn":15,"includeTools":true}` 读取指定范围。`first`、`last` 是 DSH 消息序号；`maxEvents` 可限制每个会话返回的片段数。每次最多选择 100 个会话。

## 并发与撤销

页面获得焦点或每 8 秒检查版本。外部写入后显示提示，不会静默替换画布。编辑冲突时可用「载入最新」保留草稿并核对，或「另存为新节点」。CLI、Web 和 Agent 的写入会在同一个 SQLite 事务内保存原始图，再写入新版本。按工作区保留最近 30 次，包含移动和关联会话等操作。恢复不会倒退版本号，恢复前的状态也会被备份。整库迁移请另做数据库备份，历史并非长期归档。
