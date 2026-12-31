# 接入系统与权限管理

> 哪些系统可以访问、谁可以写入，均在运行服务的机器上配置，立即生效，无需重启。
> 日常管理请使用管理后台的“成员”“群组”“仓库”和“外部工具”。本文说明背后的规则和对应的命令，适用于编写脚本、接入内部系统和敏感仓库。

命令默认使用 `~/.team-harness` 中的数据，可通过 `--data-dir` 指定其他目录。完整规则见[权限策略](../modules/policy.md)和[网关](../modules/gateway.md)。

## 权限模型

| 权限 | 决定方式 |
|---|---|
| 读取业务仓库 | 所有已启用的群组 |
| 读取敏感仓库 | 仅限管理员指定的群组。这类群组不记录笔记，不能联网搜索，也不能访问未接入的网站 |
| 写入仓库 | 根据任务发起人的权限。没有权限时，由仓库负责人或管理员审批 |
| 更改长期权限和接入配置 | 仅限管理员，每次更改都会通知全体管理员，并可撤销 |

包含外部成员的群组无法使用。主干的推送和合并权限由代码平台管理，请在平台上启用分支保护。

## 接入代码平台

内置支持 GitHub、GitLab 和 Gitee，包括拉取、推送、创建 PR 或 MR、评论和查看 CI。命令会先列出将要允许的操作，确认后生效；重复运行会替换之前的配置。

- `--repos`：业务仓库，可使用 `'shop/*'` 匹配整个分组。
- `--sensitive`：敏感仓库，需要逐个列出。

### GitHub

推荐使用 GitHub App。每次请求都会签发仅限当前仓库、一小时内有效的令牌，并支持完整的 `gh` 命令。

在管理后台的“仓库”中点击“接入仓库”，再点击“创建 GitHub App”，按提示确认并选择仓库即可。在 GitHub 上逐个勾选的仓库，第一次接入时已默认勾好，确认哪些是敏感仓库后保存。需要手动创建时：

1. 在 GitHub 的 **Settings → Developer settings → GitHub Apps** 中新建应用，关闭 Webhook，安装范围选择 **Only on this account**。
2. 设置仓库权限：Contents、Pull requests、Issues 为读写，Actions、Checks、Commit statuses 为只读。需要智能体重新运行检查时，将 Actions 改为读写。不要授予 Workflows 权限，以避免智能体修改 CI 配置。App 拥有的权限即智能体在仓库中能够使用的权限，请仅授予需要的项目。
3. 将应用安装到需要接入的仓库。Harness 仓库也在 GitHub 上时，请一并选中。
4. 生成私钥并录入：

```bash
team-harness key set github-app < 私钥.pem       # 录入后删除下载的私钥文件
team-harness connect github --app-id 123456 --repos 'acme/*' --sensitive acme/salary
```

GitHub Enterprise Server 需要添加 `--host git.corp`。

`gh pr create` 等命令使用 GraphQL，网关无法识别其访问的仓库，因此签发的令牌仅包含发起人在本次任务中可写入的仓库；没有可写入的仓库时，仅可读取群组范围内的仓库。需要同时查看其他仓库时，请使用 `gh api`。

### GitLab、Gitee，或使用访问令牌的 GitHub

创建专用账号，并签发仅限相关仓库的访问令牌。请勿使用平台管理员的令牌。

```bash
team-harness key set gitlab --owner 王小明 --expires 2027-03-01
team-harness connect gitlab --host git.corp,10.0.0.5:443 --repos 'shop/*'
team-harness connect gitee --git-user 账号登录名 --repos shop/order-service
```

- 使用访问令牌时，仅允许内置清单中的接口，并沿用接入时的清单。更新 Team Harness 后，需要重新接入才能使用新增的接口。
- 内网系统需要同时填写域名和 `IP:端口`。使用私有 CA 时，启动服务或运行 `service install` 前请设置 `NODE_EXTRA_CA_CERTS`。
- 建议将只读和读写令牌分开：另外录入只读令牌，并在接入时添加 `--read-key <名称>`。
- Gitee 不支持创建和修改 issue，因为其接口未在地址中标明仓库，网关无法判断权限。
- GitLab 和 Gitee 的内置规则依据官方文档编写，尚未在真实平台上验证。请求被拒绝时，请根据提示的原因，按下一节调整配置。

## 本机项目

没有远程仓库的项目由服务保存在这台机器上。任何成员都可以在话题中让智能体新建，无需审批，之后的新话题会自动带上。

| 新建的位置 | 可以读取 | 可以写入 |
|---|---|---|
| 普通群组、私聊 | 所有已启用的群组 | 发起人和管理员；其他成员写入时由发起人审批 |
| 可以读取敏感仓库的群组 | 仅该群组 | 同上 |

- 在管理后台的“仓库”中可以查看、下载和删除本机项目，也可以调整级别和写入权限。删除后 30 天内可恢复。
- 需要 PR 评审或持续集成时，请创建一个空的远程仓库并接入，然后在项目页面中搬迁。完整历史和写入权限会一起搬过去，旧地址自动指向新仓库。
- 代码只有这一份，请定期[备份](install.md#备份和恢复)。

保存在本机的 Harness 仓库也显示在这里，写入由管理员审批。

## 接入飞书文档

智能体使用官方命令行 `lark-cli`（已包含在默认的共用环境中）搜索和读取文档，写入需要审批。使用应用的身份，不使用任何成员的登录。

1. 在飞书开发者后台为文档单独创建一个**企业自建应用**，不要使用机器人的应用。
2. 开通权限 `wiki:wiki:readonly`、`docx:document:readonly`、`search:docs:read`；需要读取表格时再开通 `sheets:spreadsheet:readonly` 和 `bitable:app:readonly`。创建版本并发布。
3. 在知识库的成员设置中，将该应用添加为可阅读的成员。
4. 在管理后台的“外部工具”中点击“添加工具”，选择飞书文档，填写 App ID 和 App Secret。验证通过后会列出可以读取的知识库。

也可以使用命令：

```bash
team-harness key set feishu-docs
team-harness connect feishu --app-id cli_xxx
```

- 文档的地址中没有知识库的信息，因此无法按知识库区分群组。应用能读取的内容，对所有可用群组开放。请仅将应用添加到这些群组都可以阅读的知识库；内容敏感时，将可用范围设为“仅指定的群组（敏感）”。
- 文档、电子表格和多维表格可以分别授予写入权限，例如 `team-harness grant feishu:on_xxx write feishu/docs`。
- 不包含消息、通讯录、日历、删除和更改分享权限。

## 接入内部系统

Prometheus 和 Grafana 可以在管理后台中直接添加。其他 HTTP 接口通过配置文件接入，沙箱中可以继续使用系统自己的命令行工具。无法从方法和路径区分读写、请求需要签名、需要非 HTTP 协议，或仅开放几个固定操作时，请使用[服务端工具](tools.md)。

| 示例 | 用途 | 说明 |
|---|---|---|
| [logs.json](access/logs.json) | 日志搜索 | |
| [kubernetes.json](access/kubernetes.json) | 使用 `kubectl` 查看 Pod、日志、事件和工作负载 | 资源为命名空间。不包含 Secret、`exec`、Job 和任何写入操作 |

修改示例中的地址、凭据名称和资源后接入，也可以导出内置配置后修改：

```bash
team-harness connect gitlab … --print > my.json
team-harness connect my.json
```

`keys` 填写凭据名称，不要填写凭据内容。`category` 是在“外部工具”中所属的类别；`check` 是“验证连接”时读取的完整地址，必须是 `routes` 中允许读取的地址。两项均可省略。未在 `routes` 中列出的接口一律拒绝。

**使用 kubectl**：在[共用环境](environment.md)的 `env/setup.sh` 中安装 `kubectl`，并写入以下配置。令牌使用占位值，由网关替换：

```bash
kubectl config set-cluster corp --server https://k8s.corp:6443
kubectl config set-credentials agent --token placeholder
kubectl config set-context corp --cluster corp --user agent && kubectl config use-context corp
```

**通过 Harness 仓库管理**：运行 `team-harness connect --export logs` 导出当前配置，保存为 Harness 仓库中的 `access/logs.json`，之后通过 PR 修改。合并到主干后，管理员会收到变更内容，批准后生效。在管理后台的“概览”中也可以查看全部改动并处理，改动较多、卡片放不下时在这里批准。

**安全检查**：每次接入都会自动运行攻击用例，检查能否通过变换写法访问其他资源，以及配置是否包含管理成员、签发凭据等高风险接口。未通过的项目会逐一列出，请修正后重新接入。

**仅能提供管理员账号的系统**：接入时请如实说明。此时要求通过全部攻击用例，为凭据登记负责人和到期日期，并输入系统名称进行确认。代码平台不允许以这种方式接入。

**紧急停用**：

```bash
team-harness connect --off logs     # 立即停止所有访问，配置和权限保留
team-harness connect --on logs      # 恢复
```

## 管理员和群组

```bash
team-harness admin add feishu:on_xxx                       # 添加管理员
team-harness open feishu:oc_xxx                            # 启用群组
team-harness grant feishu:oc_yyy read gitlab/shop/salary   # 允许群组读取敏感仓库
```

在管理后台中可以按姓名和群组名称选择，无需查找编号。在未启用的群组中 @ 机器人时，管理员也会收到启用申请。

## 写入权限

写入权限无需提前配置。成员没有权限时，负责人会收到审批卡片，可批准本次；管理员还可以长期批准该成员或其所在的组。管理员也可以直接在管理后台的“概览”或“审批”中处理，效果和点击卡片相同，先处理的生效。等待期间在“成员”中授予长期权限的，任务会自动继续。超过 7 天未处理的申请自动作废，发起人可以在任务卡片上点击“重试”重新申请。

**同一话题中有多位成员时**：权限只看当前任务的发起人，但话题共用一个工作目录，之前的成员留下的脚本可能在后来的任务中运行，并使用后来的发起人的权限。请仅将相互信任的成员加入同一群组。管理后台的任务页会列出此前的发起人：

<img src="../assets/turn-earlier.png" alt="任务页：基本信息中列出发起人和此前的发起人">

需要提前授权时，在管理后台的“成员”中选择成员，勾选一个或多个仓库后授予，保存前会列出将授予的权限。也可以使用命令：

```bash
team-harness grant feishu:on_aaa member role:后端
team-harness grant role:后端 write gitlab/shop/*                 # 授予组，长期有效
team-harness grant feishu:on_bbb write 业务 --days 30            # 授予个人，默认 90 天
team-harness grant feishu:on_ccc own gitlab/shop/order-service   # 设为负责人，可批准单次写入
team-harness why order-service                                   # 查看谁可以写入，以及授权来源
team-harness revoke feishu:on_bbb write 业务                     # 撤销
```

也可以在群组中 @ 机器人查询：“谁能改 order-service”、`/scope`（本群组可读取的范围）、`/whoami`（自己的编号）。
