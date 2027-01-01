# 模块：执行器与隔离

> - **负责**：每个会话的 runner 进程、驱动 Claude Code 和别的智能体、整进程沙箱和直连模式、会话目录和配置加载、文件和群间隔离、进程清理、人工接管。
> - **不负责**：出网请求怎么裁决（gateway）、一轮什么时候开始和结束（session）。
> - **相关决策和不变量**：决策表和不变量表里"模块"一栏含 `executor` 的行
>
> 只写现在有的，没做的在[路线图](../../ROADMAP.md)；推翻已定内容先提一条决策（见[决策表](../decisions/README.md)）。

**每个会话的整个智能体进程跑在 sandbox-runtime 沙箱里，沙箱内开 bypass。安全边界放在沙箱和出网网关上，而不是权限提示上。**

- **是哪个智能体和在哪跑，分开写**（[D-63](../decisions/bots.md)）：会话目录、仓库、笔记、停止和清理对谁都一样（`executor.ts`）；每个智能体一份驱动（`agent.ts` 是接口），只写怎么启动、它说的话怎么翻成进展、对话记录在哪；进不进沙箱由 runner 决定。三种智能体各自的做法见 [agents.md](agents.md)。下面没有特别说明的，说的是沙箱里的 Claude Code。每个机器人一个执行器。
- **直连模式**（[做法](environment.md#直连模式)）：用机器上装的智能体和它的登录、设置，不进沙箱；指定了干活目录的，不往那里写。抓提示词时（`rehearsal.ts`，[D-84](../prompts/README.md#怎么看)）改连本机的接收端，不带登录，不留会话。
- **工具**：自带的，加会话层给这一轮的（`turn-tools.ts`），没做成的按失败返回。[前台](front.md)自带的只留读文件和搜索（`readTools`，INV-15），每一轮把仓库换成最新的。后者在服务里执行，归属就是这一轮。WebSearch 按群给（[gateway.md](gateway.md)）。沙箱里有命令 `th` 和官方命令行的同名命令，用来调服务端工具（[tools.md](tools.md)）。
- **会话目录**：每会话一个工作目录，含 AGENTS.md、技能和 `projects/`：本群能读的仓库，清单和取出、搜索的用法每轮写进 `projects/README.md`，提示里只说有这两个命令。规则和技能由服务写、对智能体只读；笔记目录智能体可写，每轮结束服务来收。附件在 `in/`、`out/`。服务碰会话目录一律不跟随链接（`safe-fs.ts`），否则能让服务盖掉自己的数据（INV-01）。业务仓在 `<数据目录>/mirrors/` 各有一份镜像，智能体用 `th-repo`（`repo-command.ts`）取出一个（`git clone --shared`，origin 是真实地址）或搜索全部；命令在会话里运行，服务不在智能体改得了的目录里运行 git（[D-127](../decisions/environment.md)）。前台不能运行命令，由服务放好（`place-repos.ts`）。沙箱里只读得到本群的镜像（INV-06）。会话仓引用镜像的对象库（[实测](../evidence.md#环境与工具)），所以镜像只 fetch、不 gc。
- **整进程沙箱**：通过 SDK 的 `spawnClaudeCodeProcess` 用 [sandbox-runtime](https://github.com/anthropic-experimental/sandbox-runtime)（srt）包住整个 Claude Code 进程，用的是 bubblewrap（另需 socat 和 ripgrep）。文件工具、hooks、MCP 都在沙箱里。runner 自己站在一个空目录里：srt 会把当前目录下的 `.git/config`、`.git/hooks` 设成只读，站在工作目录里，第二轮起仓库就改不了配置、也删不掉（[实验](../evidence.md#沙箱与网关)）。runner 只把 fd 0 到 2 交给沙箱里的进程，和服务之间的 IPC（fd 3）不进沙箱（INV-07）；runner 启动时删掉自己环境里的 `HTTP(S)_PROXY`：srt 会把它们当上游代理，那样就不做内网地址检查。出网的地址检查只写在执行器里：沙箱配置在 srt 内置集合（回环、本机、链路本地、组播、云元数据）之外另加内网网段，srt 只归执行器（D-48）。没写进接入配置的主机由 `mayConnect` 决定连不连：只有公网域名的 80 和 443，发请求仍逐个问网关。服务不能以 root 运行：Claude Code 在 root 下拒绝 bypass。
- **沙箱里能做什么**：npm、pip、go get、https 的 git、本地服务正常；Node 的 fetch 要设 `NODE_USE_ENV_PROXY=1`。没有 Docker 和裸 TCP；浏览器和数据库见技能（`local-skill.ts`）。
- **成员的电脑**（`on-computer.ts`，[computers.md](computers.md)）：驱动在那里起进程；直连的隔着连接用（D-95）。
- **工具进程**（`tool-process.ts`，INV-17）：每次调用一个，有自己的 srt，不经网关；下载的程序核对校验和。浏览器（INV-21）见 [tools.md](tools.md)。
- **用什么系统**：团队共用环境的快照（[environment.md](environment.md)），没有就用机器自己的：根目录下只看得到系统目录（`/usr`、`/etc` 等，`toolchains.ts` 的 `SYSTEM`）和登记过的工具，其余一律挡住，新加的目录也一样。
- **配置隔离和加载**：`settingSources: ['project']`，只加载服务生成的会话根目录里的 CLAUDE.md 和 settings；业务仓在子目录，它们的 `.claude/settings.json` 和 hooks 不会执行（实测）。根目录 CLAUDE.md 只写一行 `@AGENTS.md`。打开业务仓的文件时，它自己的 CLAUDE.md 和 AGENTS.md 都加载；Pi 和 Antigravity 不读子目录的，系统提示让它们先读。系统提示用 `claude_code` 预设，要交代的用 `append` 接上；前台整段用自己的（[规范](../prompts/README.md)）。每个会话一个 `CLAUDE_CONFIG_DIR` 和一个独立的 HOME，别的会话的配置和转录对它 denyRead；笔记目录通过 `autoMemoryDirectory` 单独指定，没接 Harness 仓库就关掉 auto memory（[D-31](../decisions/security.md)）。转录文件智能体可写，所以每轮结束记下它的长度和哈希，resume 前核对（[session.md](session.md)）。
- **文件隔离的写法**：denyRead 父目录，再把会话自己的几个子目录写进 allowWrite 和 allowRead；不要 allowRead 父目录，那样可写的子目录会变成只读（实测）。服务账号的主目录整个不可读，只开放各个工具自己的安装文件（D-68）。`denyRead: ['/tmp']` 让每个沙箱得到私有的 tmpfs，它占内存，大文件用 TMPDIR。srt 把代理的桥接 socket 和 MITM 的 CA 信任包建在 runner 进程的 TMPDIR 下，沙箱里要看得到，所以 runner 的 TMPDIR 就是会话的 tmp 目录，不能在 `/tmp`。Unix socket 路径最长 108 字节，会话目录是 `<数据目录>/s/<12 位哈希>/`，数据目录最长 50 字节。HTTPS 由 srt 用临时 CA 重新签发（[实验](../evidence.md#沙箱与网关)）。
- **进程清理**：runner 用独立进程组启动智能体，与服务的 IPC 一断开就全部杀掉。沙箱有自己的进程空间，杀外面那一组就够；直连模式没有，顺着父子关系一个个找（`process-tree.ts`），脱离父进程的找不到。runner 不管从哪里退出，都先杀掉自己起的进程：srt 的 `socat` 要等就绪才登记，沙箱起到一半时退出，srt 自己不会清。停止时先让 runner 收拾沙箱的代理进程，2 秒没退就强杀；准备期间停止的不启动。进程组记进 `runner.json`；服务启动时，对上次没结束的轮次先核对命令行再杀。装成 systemd 服务时，服务和它起的进程在同一个 cgroup 里，服务一死整组清掉。
- **后台任务**（`background.ts`，[background.md](background.md)）：放进单独的 systemd unit，不随一轮或服务退出。
- **某个提交是不是这个会话推送的**（`pushed.ts`，[waits.md](waits.md)）：只当普通文件读 git 的推送记录，不在里面跑 git。
- **回收前看有没有没推送的代码**（`unsaved.ts`）：不能执行智能体写的 git 配置（INV-01），所以另建一个 git 目录来看。
- **沙箱环境**：只传 runner 明确给的变量，服务的凭据进不了沙箱；`GH_TOKEN` 等放占位值，`gh` 没有 token 不肯发请求，真 token 由网关换上；`NODE_EXTRA_CA_CERTS` 照传，供私有 CA 使用。git 作者和提交者写成本轮发起人，邮箱占位 `<id>@<渠道>.team-harness.invalid`（不登记邮箱，D-60）。
- **模型 Key**：智能体环境里只有占位符，`ANTHROPIC_BASE_URL` 是服务侧模型中继的地址；中继注入真实 Key、透传流式响应并记用量（见 [gateway.md](gateway.md) 的"模型中继与记账"）。沙箱配置开 `allowPlaintextHeaderSet`，只为网关在发往本机中继的明文请求上加一次性标记。SDK 统计的用量记进 `sdk-usage.jsonl`，只用来对账；对话多长、何时用过另记（`context-size.ts`）。srt 设的 `NO_PROXY` 含本机和内网地址，发往它们的不走代理，所以沙箱里用 `0.0.0.0` 访问中继（[gateway.md](gateway.md)）。
- **过程怎么来**（`progress.ts`，[D-61](../decisions/sessions.md)）：它自己列了清单就用清单（`checklist.ts`），没列就用它动手前说的话、命令的说明，再没有就照命令说，等后台命令时说在等。系统提示只补它看不出来的情况：回答给群里的人看，第一行写结论。模型服务出错时要看 `is_error`；连着 3 次 401 就停。
- **hooks 的角色**：SDK 进程内的 hooks 在 bypass 下照常触发，跑在 runner 进程里、沙箱外（实测）。网关拒绝的请求，runner 在 PostToolUse、PostToolUseFailure、PostToolBatch 里把原因交给模型。
- **子智能体**：照常可用（实测），和主智能体同沙箱，hooks 带 `agent_id`。模型别名默认解析成 Anthropic 的模型 ID，所以 runner 设 `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU,FABLE}_MODEL`，默认都指向配置的主模型。
- **关掉的自带内容**（`claude-defaults.ts`）：会话内定时，进程每轮退出后不会触发（[D-39](../decisions/sessions.md)）；计划模式；Workflow、ReportFindings、ListAgents 和六个用不上的技能，只占上下文（[D-111](../decisions/front.md)）。
- **图片**（`no-images.ts`，[D-74](../decisions/sessions.md)）：模型不支持图片时，用 PostToolUse 把读到的图片、PDF 和笔记本输出换成文字，卡片上提示。Pi 自带，直连模式不管。
- **人工接管**：`team-harness takeover <会话>` 占住话题的锁，把转录拷进接手的人自己的 Claude 配置目录，做完拷回；会话的配置目录智能体能写，埋的 hook 会在沙箱外运行，所以不用。
- **已知缺口**：用 mTLS 的客户端不能走网关，放到服务端工具；主目录里没登记的工具链不可用（D-68）。

## 风险

| 风险 | 应对 |
|---|---|
| sandbox-runtime 仍是 beta，接口会变 | 锁定版本；CI 里跑沙箱和端到端场景。它声明的 zod 3 有[已知漏洞](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)，`package.json` 的 `overrides` 换成 zod 4：它只用 `zod/v3`，zod 4 里也有。[上游](https://github.com/anthropics/sandbox-runtime/issues/778)放宽版本后删掉 |
| 服务崩溃后沙箱进程成了孤儿，继续跑工具、重试模型请求（实测） | runner 独立进程组、IPC 断开即整组清理；cgroup 兜底，启动时清扫残留 |
