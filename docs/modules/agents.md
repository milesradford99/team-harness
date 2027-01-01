# 模块：各种智能体

> - **负责**：Claude Code、Pi 和 Antigravity 各自怎么启动、怎么接话、怎么登录。代码是 `src/executor/` 里各自的驱动，接口在 `agent.ts`。
> - **不负责**：会话目录、沙箱、停止和清理，对谁都一样，见 [executor](executor.md)。
> - **决策**：[D-63](../decisions/bots.md)、[D-78](../decisions/bots.md)、[D-92](../decisions/bots.md)。

接新的智能体，就是加一份驱动，再写进 `AGENTS`；只能直连的另写进 `DIRECT_ONLY`，原因写在旁边的 `whyDirect`，命令行、配置报错和页面都用它。

- **Claude Code**（`claude-code.ts`）：用 SDK 和它自带的程序；直连而且沿用本机登录时，用机器上装的 `claude`。所有模式、自检和控制会话都关闭遥测、错误上报、满意度调查、反馈、自动更新和会话自动上传（`CLAUDE_NO_TELEMETRY`、`NO_REPORTING`）；只有手动刷新套餐用量时不用禁止非必要流量的总开关，否则查不到（`CLAUDE_ASKS_PLAN`）；直连模式保留打开网页前的域名安全检查。
- **Pi**（`pi.ts`）：走 RPC 模式，用机器上装的 `pi`。它没有自带的记忆，用法由系统提示讲给它。它对明文地址也先要隧道，网关一律拒绝，所以随它加载一个小扩展，把发往中继的请求改成普通代理请求。
- **Antigravity**（`antigravity.ts`，[D-92](../decisions/bots.md)）：走 ACP（`acp.ts`），用机器上装的 `agy`，只用于直连。一轮只给一个 `session/prompt` 的答复不算结束：补充一句，前一句的会马上返回，要等最后一句的。模型出错时写在回答里：单独一条，前后各有一个换行，以 `⚠` 开头，后面没有下文。回答自己以 `⚠` 开头的不算出错（`antigravity-listen.ts`）。

## 几件事各自怎么做

- **插话**（`additions.ts`，[D-70](../decisions/sessions.md)）：Claude Code 用流式输入（`claude-input.ts`），Pi 用 RPC 的 `steer`，它们会报读到了哪一句；Antigravity 再发一个 `session/prompt`，接着开口就算读到；它不会停下正在写的回答，那一段先作为一条回复发出去。给出结果、又没有后台任务（一直开着的监视不算）和没读的话就收尾；答完了还在等后台任务的，把等哪几件报给会话层（`background` 事件，只有 Claude Code 有），之后的由会话层另开一轮。
- **会话层给的工具**：Claude Code 走 SDK 进程内的 MCP，Pi 由扩展登记，都走已有的 stdio；Antigravity 连服务临时开的本机 MCP 服务，要口令（`antigravity-tools.ts`）。
- **账号自带的工具**（D-119）：直连的 Claude Code 默认带上登录账号在 claude.ai 里连接的 Notion 等连接器和同步的插件。机器人写了 `direct.accountTools: false` 就不带（`accountToolsOf`）；本机自己配的 MCP 照常加载。前台只加载服务给的工具，沙箱里用 API Key，都没有这些。开着时，能用机器人的人都能读写账号主人在这些服务里的内容，没有审批，也不进服务的调用记录。旧版本不认识这一项，关过的回滚之前要先打开。
- **反问**：`AskUserQuestion` 变成卡片上的选项和输入框，标签、说明、多选、预览都保留，提问前写的回答一起给出（`progress.ts`，[D-132](../decisions/sessions.md)），这一轮到此为止，回答后 resume 接着做；Antigravity 的同样处理；Pi 没有，补一个 `ask_user`（`pi-ask.ts`）。计划模式要人当场点同意，关掉。
- **前台的查找**：Claude Code 和 Pi 自带。Antigravity 要靠执行命令，前台没有，另给两个只读的（`antigravity-tools.ts`，INV-15）。
- **Antigravity 的 hook**：每轮在会话目录写 `.agents/hooks.json`，调用工具前先运行。前台只放行读文件和团队的工具，本机配的 MCP 一律拦下（`antigravity-guard.ts`，INV-15）；任务里拦下会话内定时，否则这一轮要等到点才结束。
- **套餐额度**（`agent-plan.ts`，[D-104](../decisions/bots.md)）：各家换算成同一种 `PlanWindow`：哪一段、哪些模型、已用几成、何时恢复。Claude Code 每次请求都会报（`claude-plan.ts`）；Antigravity 每轮结束后在同一个会话里问一次 `/usage`，不花额度、不进记录（`antigravity-plan.ts`）。Pi 没有。服务按账号记最近一次（`src/brain/plan.ts`），会话层写在卡片底部。用完时 `ended` 的 `spent` 写何时恢复、只管哪些模型；Claude Code 只有服务明确拒绝的才算，普通限流不算。再接一家，写一份换算，登记进 `agentPlan`。
- **思考强度**：配置用同一套名字，各家能用哪几档在 `AGENT_EFFORTS`。Claude Code 和 Pi 交给启动参数，Antigravity 是会话的设置；只差一档的几个模型合成一个（`antigravity-models.ts`）。沙箱里的 Pi 要写明模型会思考、用哪种写法（`pi.ts`）。
- **上下文窗口**（`context-window.ts`，[D-106](../decisions/bots.md)）：没有设置时最大 40 万 token，本来更小的不放大。Claude Code 和 Antigravity 用环境变量，沙箱里的 Pi 写进模型配置，直连的 Pi 由扩展在开场时调小。Claude Code 用过的旧会话，接着说的头一句不压缩。
- **没有装**（`programs.ts`）：Pi 用 npm，Antigravity 用官方的安装脚本，向导自动装。

## 单独登录

Claude Code 和 Antigravity 能单独登录（[D-78](../decisions/bots.md)）：用这个账号的目录（D-90），去掉机器上给它们的变量；Claude Code 用 SDK 自带的程序。登录的过程对谁都一样（`login.ts`）：起官方程序，等它给出链接，把授权码交给它，最后看是哪个账号；各家只写怎么启动、怎么看结果（`logins.ts`）。

**换账号**（[D-105](../decisions/bots.md)）：直连的 Claude Code 机器人每个账号一个执行器，每一轮由 `src/brain/account-pick.ts` 选一个，`account-switch.ts` 在开始前把对话搬过去。搬的是会话的转录和同名文件夹（`move-record.ts`）：先核对封存，写好再换上，搬完再核对；原来的不删，换回来时用新的盖掉。每个会话记着自己在哪个账号，查看、接管和主聊天留存都按它找。哪个账号用完、机器人换到了哪个都在数据库里，后台改了服务马上就用。

会话层每一轮开始前先问账号能不能用；不能用就不起智能体，放着，卡片写明在等什么，最多 24 小时，能用了按先后接着做。任务的提问和结果不等，由服务直接发。问管理员的卡片在 `account-cards.ts`，有变化时更新原来那张。

Antigravity 默认把登录存进系统钥匙串，那里只有一个位置，几个账号会互相覆盖。所以让它存成账号目录里的文件，登录后核对文件在不在；服务不读内容。它的终端界面不认单独的目录，所以单独登录的不能在终端里接管会话。

## 出了问题

| 情况 | 应对 |
|---|---|
| 官方去掉或改了没写进文档的开关 | 登录明确失败，不会悄悄存到别处；场景测试用固定版本的真程序，升级时先跑 |
| Antigravity 的 hook 命令出错或超过 60 秒 | 官方的做法是放行。脚本没跑成也会输出拦下，只剩超时拦不住；自带的写文件和执行命令仍由自定义智能体关掉 |
| 换账号时对话搬不过去，或者记录被改过 | 开新会话，把话题里说过的重新给一遍；日志写明原因 |
| 套餐用量的字段或 `/usage` 的写法变了 | 读不出来就当没有，页面显示“暂无数据”，任务照做；额度用完时没有恢复时间，不自动继续 |
| Antigravity 换了大版本 | 自检要求同一个大版本，不对就说明并给出更新命令 |
| Antigravity 的记录时间只到秒 | 按秒找这一轮，见 `src/brain/web/sessions.ts` |
