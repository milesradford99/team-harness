# team-harness 架构

> 这一层写给**架构师视角**：系统是什么、由哪几个模块组成、模块之间怎么交互、哪些规则跨模块成立。每个模块内部怎么做，在 [docs/modules/](../modules/) 里各写一份。
> 只写现在有的，没做的在[路线图](../../ROADMAP.md)。已定决策见 [决策表](../decisions/README.md)，跨模块的硬规则见 [架构不变量](invariants.md)，设计的理由见[设计原则](../design.md)，依赖的外部事实见[验证结论](../evidence.md)。

## 定位

**Team Harness 是装在一台机器上的开源服务：全队（包括团队外的 QA 和产品）在飞书里 @ 或私聊同一个智能体。体验和“在装满仓库的目录里直接开 bypass”一样，但凭据始终不在它手里：能看什么由管理员按群配置，能做什么取决于发起人的权限，每个出网请求都要经过服务。团队的规则、技能和笔记放在一个共建的 git 仓库里。**

它解决两个问题：

- **每个人各养一个智能体，没有统一的预期**：要么没人愿意花时间教它，要么什么新东西都往里塞。共用一个，使用和共建才能互相促进。
- **共用之后权限难管**：聊天里的身份传不到执行环境，分不清是谁在操作、能做什么。

所以重点在团队层：从真实使用里长出来、能对比效果的笔记，按群限制读取，按人和资源放行写操作，权限不足时找能批的人。目标用户是 5 到 50 人的中小团队，不做云端多租户。

## 总体架构

**一台机器上跑一个服务进程：入口把消息交给它，会话在 sandbox-runtime 里以 bypass 运行，所有出网请求都先到服务的网关；网关把请求对应到权限，有权限就放行，没有就开单或拒绝，放行时只在请求头里补上凭据。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/architecture-zh-dark.png">
  <img src="../assets/diagrams/architecture-zh-light.png" width="960" alt="总体架构。入口有飞书、任务页、管理后台和 Harness 仓库，都与服务双向相连。服务运行在一台机器上，在沙箱外。渠道适配把消息交给会话（前台、任务、排队）；Runner 进程每个会话一个，启动和恢复智能体。沙箱的所有请求都到网关与模型中继：对应到系统、资源、读或写，向权限询问是否放行，把 th 命令交给服务端工具，放行的请求只在请求头里附加凭据，再转发到模型、代码平台、内部系统和公开网站。缺权限时由权限转给审批，审批卡片经渠道适配发出。服务里还有状态与审计（SQLite）、团队内容、定时与等待。智能体在三种地方运行：沙箱（默认，没有凭据）；直连模式（使用本机的文件和登录，没有审批，仅限授权的成员）；成员电脑（只做主人的任务）。">
</picture>

会话启动时从 Harness 仓库取团队规则、技能和笔记，和本群能读的仓库一起放进会话目录。每个会话由一个独立的 runner 进程托管，它持有这个会话自己的沙箱和出网代理，把每个请求交给服务判定，所以网关知道请求来自哪个会话、发起人是谁。模型请求经模型中继转发，在那里注入 Key 并记用量。智能体用它自带的工具，加一条命令 `th`：沙箱管不了的（数据库、MCP、内部系统的固定操作）由服务在另一个沙箱里替它做（[D-79](../decisions/tools.md)）。

**机器人**可以有几个，各有飞书应用、智能体、模型和跑法，对话和 Key 分开（[D-88](../decisions/bots.md)、INV-19）。跑法有两种：默认在沙箱里，这里说的是它；[直连](../guides/direct.md)有沙箱的全部能力，外加本机的，只给授权的人（[D-86](../decisions/bots.md)）。

**安全目标**：凭据不进沙箱，没有权限的资源写不了，其余风险写明并接受（[D-38](../decisions/security.md)）。威胁、请求的全过程和取舍见[沙箱与网关](security.md)。话题怎样隔开、数据存在哪里、保留多久，见[会话与存储](sessions.md)。推到哪个分支由代码平台自己的保护规则管。

**检查在哪里做：**

1. **网络层是安全边界。** 会话唯一的出网路径是网关。它按地址和方法把请求对应到一项权限（系统 + 资源 + 读或写），再问 policy 发起人有没有：有就放行，缺写权限就拒绝并开单，对不上的拒绝。各平台的差别只写在接入配置里（[D-54](../decisions/permissions.md)）。放行时只在请求头里补上凭据；拒绝时返回 403 和原因，git 这类客户端看不到原因，由 PostToolUse hook 补进工具结果。权限通过之后留了一个默认不装的检查口，只能收紧（[D-56](../decisions/permissions.md)）。
2. **Agent SDK 的 hooks 只管体验**：运行在沙箱外的 runner 里，沙箱内改不了。它只看得到命令字符串，换个写法就认不出，所以不拿来拦截。
3. **公开网站默认能读**：不带凭据，只有 GET、HEAD、OPTIONS 和 git 拉取，只限公网域名；能读敏感资源的群只有内置的公共开发站点（[D-60](../decisions/permissions.md)）。

## 模块地图

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/diagrams/modules-zh-dark.png">
  <img src="../assets/diagrams/modules-zh-light.png" width="960" alt="模块地图，箭头依次为：channels → session：消息；task-page → session：操作；session → executor：启动一轮；executor → computers：在成员电脑上运行一轮；executor → gateway：所有出网请求；gateway → policy：有权限吗；gateway → tools：th 命令；tools → executor：启动工具进程；tools → policy：这个动作有权限吗；session ↔ policy：群组能否使用、审批；session ↔ memory：笔记；config → memory：规则、技能、笔记；config → gateway：凭据。brain 把各模块接起来；contracts 只有类型；lang 是界面的语言，各模块都能用。">
</picture>

| 模块 | 负责 | 文档 |
|---|---|---|
| channels | 把飞书、终端等渠道转换成核心认识的空间、线程、消息和身份；渲染卡片 | [channels.md](../modules/channels.md) |
| session | 话题即会话、轮次、排队、单写者锁；前台；等待；定时任务；后台任务 | [session.md](../modules/session.md)、[front.md](../modules/front.md)、[waits.md](../modules/waits.md)、[schedules.md](../modules/schedules.md)、[background.md](../modules/background.md) |
| executor | runner 进程、整进程沙箱、会话目录、进程清理；各种智能体的驱动；共用环境 | [executor.md](../modules/executor.md)、[agents.md](../modules/agents.md)、[environment.md](../modules/environment.md) |
| gateway | 逐请求裁决、请求头注入凭据、模型中继与记账、网络线路 | [gateway.md](../modules/gateway.md)、[line.md](../modules/line.md) |
| tools | 服务端工具的声明、目录和调用 | [tools.md](../modules/tools.md) |
| policy | 主体、读写权限、权限来源、审批、审计 | [policy.md](../modules/policy.md) |
| config | 配置和凭据存放、Harness 仓库、安装向导和后台、CLI、部署 | [config.md](../modules/config.md)、[reload](../modules/reload.md)、[运行问题](../modules/problems.md) |
| computers | 成员自己的电脑：入口端口、配对、断开和重连，在上面运行一轮 | [computers.md](../modules/computers.md) |
| host | 服务装在 Mac 或 Windows 上时，虚拟机外面的程序：启动停止、地址、端口、更新自己；单独运行，不在图里 | [host.md](../modules/host.md) |
| task-page | 任务页：登录、加密、端口和网页 | [task-page.md](../modules/task-page.md) |
| lang | 界面的语言：英文原文对应中文，各模块都能用 | [lang.md](../modules/lang.md) |
| memory | 笔记：收、开关、分层、署名、对比、升级成规则 | [memory.md](../modules/memory.md) |

**跨模块契约**是模块之间唯一允许的交互方式，改动属于维护者决策（[AGENTS.md](../../AGENTS.md)"决策权限"）。以 `src/contracts/` 里的类型为准，文档只写它们为什么这样设计。每个模块是 `src/` 下的一个目录，业务模块之间不互相导入，由 `src/brain/` 接起来；由 `scripts/governance/modules.ts` 检查。

1. 渠道适配器接口（channels 与 session）：见 [channels.md](../modules/channels.md) 的"IM 适配器接口"。
2. 执行器接口（session 与 executor）：跑一轮、清理残留。服务与 runner 之间的 IPC 是执行器内部协议，不对外；它是信任边界，归属只由这条通道决定（INV-07）。
3. 出网判定（executor、gateway 与 policy）：请求的会话、本轮发起人、方法、地址和请求头进，放行或拒绝出，看不到请求体（`egress.ts`）。网关把它变成"哪个资源的读或写"问 policy，policy 只看关系表给出有没有；缺写权限时顺便开单（`policy.ts`）。
4. 权限进话题（policy、session、channels，`access.ts`、`channel.ts`）：会话层问 policy 这个群或这个人的私聊能不能用、能读什么，在一轮开始和结束时通知它，把审批卡私聊给能批的人；渠道只渲染卡片和回报"谁点了什么"。
5. 会话内容（config、memory 与 session、executor，D-58、D-59）：config 从 Harness 仓库取规则、技能和笔记文件（`harness.ts`），memory 决定这次放哪些笔记、管记笔记和对比（`notes.ts`），会话层在话题开始时要一份、一直用到话题结束，个人层随说话的人换，执行器放进会话目录。里面只有文字，没有任何权限。
6. 会话能用的仓库（session、config 与 executor，`repos.ts`）：会话层每轮告诉 config 本群能读哪些，config 给出镜像并在用到后更新，执行器写清单、只让沙箱读到这些镜像，智能体用到哪个取出哪个（D-127）。
7. 服务端工具（tools 与 executor、session，`tools.ts`）：起一个工具进程；给智能体的目录。权限仍走 `policy.ts`，写操作带参数。
8. 成员的电脑（computers 与 session、executor，`computers.ts`）：会话层问这个人的这个任务能不能用，执行器在上面起进程。
9. 要本人处理的任务（session 与 task-page，`inbox.ts`）：算一个人的清单，操作走聊天的入口。

## 跨模块风险

| 风险 | 应对 |
|---|---|
| Agent SDK 和 Claude Code 快速迭代 | 锁定最低支持版本，CI 里跑端到端场景 |
| 非 Claude 模型（如方舟上的模型）跑 Claude Code 的工具调用和 auto memory 不稳 | 实测方舟 deepseek-v4.1-flash 3 次都做完[验收剧本](../acceptance.md)第 1 到 4 步；记笔记、写成规则也都做对；整份剧本走通过一遍（[验证结论](../evidence.md#模型与额度)）；别的模型没有试过（D-66） |
| 服务被话题里的注入内容或他人消息带偏 | 写权限只看本轮发起人；越权请求在网络层被拒 |
| 注入把智能体读到的内容编码进允许的读请求带出去（公开网站默认能读，可发往任意公网主机）；联网搜索的查询词发往模型服务商；会代取的白名单主机（如 Go 模块代理）可当中继 | 接受（D-38、D-60），README 写明；能读敏感资源的群只有内置站点，也不能联网搜索 |
| 服务所在的机器被攻破等于所有凭据泄露 | 每个系统用专用账号，优先小权限的凭据，只给得出超级账号的要满足额外条件（D-57）；凭据文件只有服务的系统账号能读（D-62）、按档分级；智能体在沙箱里，读不到凭据；给个人的长期授权 90 天到期 |
