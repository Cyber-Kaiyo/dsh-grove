# 批量导入、会话提炼与恢复

[返回首页](../README.md) · [使用指南](guide.md) · [示例：四个工作包、28 个节点](../example/grove-28.json)

## 旧图第一次打开

沿用原来的 DSH profile 和工作区绝对路径。新版本继续读取 `grove_v1`，新增 `grove_history` 保存写入前的项目数据。打开或校验不会重写旧图。已有版本 0 的空行可正常保存。数据库行版本与 JSON 版本不一致时，修复以行版本为准。

1. 先从「导出整图 → 原始数据」下载原文，或运行下方 `export --raw`。Podman 实例也可运行 `./dev.sh backup` 在线备份整个数据库。
2. 如果存在悬空引用、循环、重复 ID、损坏快照等，画布会显示可恢复部分。点「查看与修复」检查问题。确认修复后才会将隔离坏节点、移除坏边或暂停无摘要引用后的结果写回。原文会保留在历史里。无法解析的 JSON 不会被自动清空，请恢复有效备份或修好原文再替换。
3. 每个项目上限为 500 节点、16 MiB 紧凑 JSON。超限旧图仍可分多次删除、缩短正文，直至回到限制内。整图导入按合并后的总量校验，错误时整批拒绝。

### 给旧图补全分组和标签

打开「管理 → 补全分组和标签」，逐条检查建议，取消勾选不合适的项，再确认补全。默认检查全图；先多选节点就只处理选中项。建议在本地生成，不调用模型。按第一个上游寻找所属分支，从标题和摘要提取最多三个主题词。已有的分组和标签分别保留，正文、节点版本、快照、坐标、`runs` 和 `sources` 不变。只有 `runs` 的旧节点仍可按关联会话筛选，不会推测历史消息范围。

Agent 使用 `{"action":"migrate"}` 预览 `suggestions`；可指定 `nodeIds` 缩小范围。核对后用相同范围加 `dryRun:false` 和预览的 `rev` 提交。没有缺失字段时不写入。要精确指定值，可用 `import` 合并只含 `id` 和所需元数据的节点。

## 直接让 Agent 建图

`grove` 使用当前 DSH 会话工作目录对应的工作区。`read` 返回图、复核项和历史索引；`validate` 不传文档时校验数据库中的图；`export` 支持 `json` 和 `markdown`。`import` 默认仅预览，正式写入必须指定 `dryRun:false` 和预览得到的 `rev`。以下请求分开调用，正式导入时把示例版本 7 换成上一步返回的值。

```json
{"action":"import","document":"{\"nodes\":[{\"id\":\"project\",\"title\":\"项目\",\"text\":\"金额按分存储\"},{\"id\":\"wp1\",\"title\":\"模块一\",\"text\":\"目录\",\"parents\":[\"project\"]}]}","dryRun":true}
```

```json
{"action":"import","document":"{\"nodes\":[{\"id\":\"project\",\"title\":\"项目\",\"text\":\"金额按分存储\"},{\"id\":\"wp1\",\"title\":\"模块一\",\"text\":\"目录\",\"parents\":[\"project\"]}]}","dryRun":false,"rev":7}
```

大图先读摘要，再按 ID 获取需要的节点：

```json
{"action":"read","summaryOnly":true}
```

```json
{"action":"read","nodeIds":["project","wp1"]}
```

两个选项可合用。查询返回 `graph`、`total`（整图）、`matched`（筛选后）、`returned`、`nextOffset`（末页为 null）和 `issues`。Agent 的 `read` 还返回当前 `project`、`db` 和 `rev`，不支持绕过工作区切换数据库。摘要默认 240 字符，较长时标 `summaryTruncated`；可指定 `maxSummaryChars`（0–8192）。`parents` 可能指向未选节点。局部结果不能拿来替换全图。

```json
{"action":"read","tag":"协议","group":"网络","kind":"note","updatedSince":0,"offset":0,"limit":20,"fields":["id","title","updated","summary","description"],"includeText":false}
```

各筛选条件取交集，按图中顺序返回。`updatedSince` 是含端点的 Unix 毫秒，旧节点回退到创建时间，修改内容或分组标签会更新，移动坐标不算。`fields` 为所需字段名列表。`maxTextChars` 取 0–131072，截断时标 `textTruncated`。限制正文、关闭正文或仅摘要时不返回快照的 `frozen` 正文。`description` 独立于继承使用的 `summary`，最多 8192 字符。`{"action":"context","nodeId":"wp1"}` 只读本分支真正继承的内容；后续用返回的 `nextOffset` 作为 `offset`。

### 文件与局部更新

Agent 以 `documentPath` 代替 `document`，例如 `{"action":"import","documentPath":"docs/graph.json"}`。只接受当前项目非隐藏路径下的普通 `.json`、`.md` 文件，不跟随符号链接，最多 60 MiB。确认时同时带上预览的 `documentHash`、`rev` 和 `dryRun:false`。`validate` 也接受文件。`{"action":"export","outputPath":"docs/graph.md"}` 先返回大小和版本，再加 `rev` 和 `dryRun:false` 写入；父目录须存在，不会覆盖同名文件。

```json
{"action":"patch","nodeId":"wp1","replaceText":{"from":"旧结论","to":"新结论"},"appendText":"\n\n## 最终报告\n已复核。","setSummary":"已复核"}
```

```json
{"action":"patch","patches":[{"nodeId":"wp1","setTitle":"模块一","setDescription":"长说明","setGroup":"业务","setTags":["已复核"]},{"nodeId":"wp2","setParents":[{"from":"wp1","mode":"summary"}]}]}
```

`replaceText` 按字面精确匹配唯一位置，先替换再原样追加。批量修改按数组顺序合并，同一节点的内容版本只增加一次。只改已有 ID，不能原地改写快照内容。默认预览，确认时重复相同参数加 `dryRun:false` 和 `rev`，整批共用一个备份。`textDiff` 给出变动字段、行号和首尾相同部分之间的前后片段，最多 40 处、每侧 320 字符；`truncated` 和 `omitted` 标明省略。`validate` / 导入 / 修改的 `warnings` 是启发式建议（首行 H1、重复标题与标签、过长内容、摘要关键词、上游任务），不代表事实校验，不阻止正常保存。

从 0.4 起，导入预览和写入报告的 `ids` **只列新增、更新和删除的 ID**。`diff` 以 `+`、`~`、`−` 区分操作。需要完整 ID 列表时用 `read` 的摘要视图。

## CLI

DSH 安装后可直接运行 profile 内的可执行文件。下例适用于 Linux，在目标项目目录执行。也可以用 `--project` 和 `--db` 显式指定绝对路径。在源码仓库运行可使用 `node scripts/grove-cli.mjs`。

```sh
GROVE="${DSH_PROFILE_DIR:-${DSH_HOME:-$HOME/.dsh}/profiles/web}/node_modules/.bin/grove"
"$GROVE" validate
"$GROVE" read --input query.json
"$GROVE" patch --input edits.json --dry-run
"$GROVE" patch --input edits.json --rev 7
"$GROVE" export --raw --output before.json
"$GROVE" validate --input batch.json
"$GROVE" import --input batch.json --layout --dry-run
# 核对结果，把 7 换成实际返回的 rev。保持文档、导入方式和布局参数相同。
"$GROVE" import --input batch.json --layout --rev 7
"$GROVE" migrate --dry-run
# 确认建议后，使用实际预览版本
"$GROVE" migrate --rev 8
"$GROVE" export --format markdown --output graph.md
"$GROVE" history
# 按 history 列出的项目备份 ID 和当前 rev 下载或恢复
"$GROVE" export --backup 12 --output version-12.json
"$GROVE" restore --backup 12 --dry-run
"$GROVE" restore --backup 12 --rev 9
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

Markdown 的目录和正文按上游优先排列。多父节点在最后一个上游下展开一次，并列出所有上游链接和继承方式。目录保留完整层次，正文标题最深六级。折叠附录包含完整 JSON，保留原图节点顺序；旧版非折叠文档仍可导入。

## 多会话提炼

点击「批量提炼」，按标题或 ID 搜索，勾选会话，分别填写起止轮次、消息序号或留空。范围含两端，同时设置则取交集。网页预览读取所选范围的全部可见材料。选择「独立会话生成草稿」后按约 48000 字符分批，使用 DSH 当前默认模型，新会话会消耗模型额度。停止等待不会终止已交给 DSH 的任务。

`user/message` 只收录 `data.source.kind` 为 `user` 的文本。运行环境、技能目录、时间、审批、代理间转发、缺失或未知来源都不作为用户发言。按 DSH 的 `turn/start` 编号；没有轮次标记时只根据真实提问递增。助手 `text` 只含可见回复。`includeTools` 默认开启，`tools` 单列调用名，纯调用的 `text` 为空；工具结果以 `role:"tool"` 单列状态及前 280 字符摘要。关闭后只保留用户和助手文本。不会提取隐藏推理、系统消息、工具参数、图片或附件。

生成结果为可编辑的节点 JSON。每条记录都可核对标题、摘要、父节点 ID 及 `sources` 中的会话 ID、消息序号、轮次和草稿会话。校验并预览后才可确认导入。预览后有外部写入请重新校验。资料中的敏感内容应在发送前自行核对，工具摘要仅做常见凭据格式遮挡。

### Agent 查询与翻页

```json
{"action":"sessions","excludeCurrent":true}
```

目录给出 `workspace:{id,title}`，按最近活动时间倒序的 `sessions`，以及 `sessionIds`。`active` 指调用工具的会话，默认保留；`archived` 表示已归档。`lastPromptAt` 是最后一条真实用户提问的毫秒时间戳，没有则为 `null`。`turns` 统计有用户、助手或工具事件的轮次。标题优先使用会话标题、子代理标签，其次为首条真实提问的首行或 ID。日志不可读时标注 `unavailable`。

0.4 起，`children` 从旧映射改为 `[{id,parent}]`。带 `parent` 和 `readOnly:true` 的子代理可在批量提炼中选择。未在侧栏登记的子代理必须有持久化头部，`origin` 为 `subagent`、工作目录相同，且沿父链可追溯到当前工作区的已登记会话。仅同目录、普通 fork、孤立记录或没有本地记录的外部代理不能凭 ID 加入。读取不会激活子代理。

```json
{"action":"sessions","sessionIds":["session-a"],"firstTurn":1,"lastTurn":1,"includeTools":false,"maxEvents":5}
```

一次最多选择 100 个会话，`maxEvents` 每会话默认 20，范围 1–200。每项的 `total` 是本次范围内过滤后的片段数，`returned` 为本页数量，`source` 只对应本页首末片段和轮次。若 `truncated:true`，下次单独读取该会话，把 `first` 设为返回的 `nextSeq`，保留 `last`、轮次和工具开关。例如 `nextSeq` 为 752 时：

```json
{"action":"sessions","sessionIds":["session-a"],"first":752,"firstTurn":1,"lastTurn":1,"includeTools":false,"maxEvents":5}
```

`first` 和 `last` 是原始 DSH 事件序号，过滤后可能不连续。空范围报错，不生成虚假来源。

## 并发与撤销

Agent 先调用 `{"action":"history"}` 查看当前工作区的备份索引。用 `{"action":"restore","backup":12}` 预览差异，核对后调用 `{"action":"restore","backup":12,"rev":9,"dryRun":false}`。示例中的 `12` 是备份 ID，`9` 是**预览返回的当前图版本**，请替换为实际值。写入结果的 `sourceBackup` 指恢复来源，`backup` 指恢复前新保存的备份。版本冲突后须重新预览。

页面获得焦点或每 8 秒检查版本。外部写入后显示提示，不会静默替换画布。编辑冲突时可用「载入最新」保留草稿并核对，或「另存为新节点」。CLI、Web 和 Agent 的写入会在同一个 SQLite 事务内保存原始图，再写入新版本。按工作区保留最近 30 次，包含移动和关联会话等操作。恢复不会倒退版本号，恢复前的状态也会被备份。整库迁移请另做数据库备份，历史并非长期归档。
