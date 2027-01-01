<div align="center">

<img src="docs/assets/readme/logo.svg" width="72" height="72" alt="">

<h1>Team Harness</h1>

**全队共用一个 AI 智能体，就在群里。**

在飞书里 @ 它，它会读代码、修 bug、提 PR。<br>
智能体运行在你自己的机器上，不接触任何凭据，写入发起人没有权限的资源前先由负责人或管理员批准。

[![许可证：MIT](https://img.shields.io/badge/license-MIT-171717)](LICENSE)
![支持 Linux、macOS 和 Windows](https://img.shields.io/badge/runs_on-Linux_%7C_macOS_%7C_Windows-171717)
![智能体：Claude Code、Pi、Antigravity](https://img.shields.io/badge/agents-Claude_Code_%7C_Pi_%7C_Antigravity-0b62c4)

[快速开始](#快速开始) · [功能](#功能) · [工作方式](#工作方式) · [安全](#安全) · [文档](#文档) · [English](README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/readme/hero-zh-dark.gif">
  <img src="docs/assets/readme/hero-zh-light.gif" width="880" alt="测试在群里反馈订单列表少一条。产品问 Team Harness 原因，它指出具体是哪一行。产品让它修复，但产品没有写入权限，仓库负责人在私聊中收到审批卡片。负责人点击“批准本次”后，修复推送完成并提交了 PR。">
</picture>

<sub>示意图，文案取自内置演示。</sub>

</div>

> [!NOTE]
> 项目处于早期开发阶段。1.0 之前，命令和配置可能随版本变化；更新时数据和权限不会丢失。后续计划见[路线图](ROADMAP.md)。

## 为什么需要 Team Harness

编码智能体是为一个人、一个终端设计的。全队共用一个时，会遇到新的问题：

| 全队共用时的问题 | Team Harness 的做法 |
|---|---|
| 它用谁的权限？ | 用提问的人的权限。群组决定能读什么，成员决定能写什么 |
| 没有权限怎么办？ | 负责人或管理员收到卡片，点一下即可批准，仅对这次任务有效 |
| 令牌和密钥放在哪里？ | 放在沙箱之外。请求发出时，由网关附加凭据 |
| 谁来教它团队的做法？ | 所有人。纠正它的话会记成笔记，之后的任务可以使用，并写明是谁教的 |
| 它做了什么，花了多少？ | 每个任务、每次审批和每个 Token 都按成员和群组记录 |

适合 5 到 50 人的团队，包括从不打开终端的成员。

## 快速开始

**先看看效果。** 演示使用模拟数据，不需要账号，也不需要 API Key：

```bash
git clone https://github.com/milesradford99/team-harness
cd team-harness
npm ci && npm run demo:web
```

想看从报 bug、修复到审批的完整流程，可以运行 `npm run demo:play`，另外需要 `ripgrep` 和 Go。

**给团队安装。** 需要一台 Linux 机器或 Mac，以及普通用户账号。[在 Windows 上](docs/guides/install.md#在-windows-上安装)改为运行 `install.ps1`：

```bash
git clone https://github.com/milesradford99/team-harness
cd team-harness
./install.sh
```

浏览器会自动打开安装向导，只需要配置模型和飞书，飞书应用和第一个群组由向导创建。完成后 @ 机器人，即可提交任务。

- **Node.js**：22.21 以上的 22 版、24.14 以上的 24 版，或 26 及更高版本。版本不符时安装脚本会自动下载一份；运行演示需要事先装好。
- **无需公网 IP**。
- **还没有 API Key？** 可以在向导中先用本机的小模型试用（需要 16 GB 内存）。

系统依赖、远程安装和升级方法见[安装指南](docs/guides/install.md)。

## 功能

<table>
<tr>
<td width="42%" valign="middle">

### 一键审批

权限不足时，负责人或管理员能看到是谁、为了哪个任务、具体要执行什么。**批准本次**仅对这次任务有效，任务结束后自动收回。

[权限管理 →](docs/guides/access.md)

</td>
<td width="58%"><img src="docs/assets/readme/approvals-zh.png" alt="管理后台中的两条审批：写入仓库，以及完整显示的一条 SQL，各有“批准本次”“拒绝”和长期批准按钮"></td>
</tr>
<tr>
<td valign="middle">

### 向全队学习

纠正一次，它就记下一条笔记。下一个人直接得到正确答案，并能看到是谁教的。笔记、规则和技能都存放在团队自己的 git 仓库中，好的笔记可以通过 PR 写成团队规则。

</td>
<td><img src="docs/assets/readme/notes-zh.png" alt="开发在群里纠正机器人，机器人记下一条笔记。之后产品问类似的问题，得到正确答案，并写明是哪位开发教的"><br><sub>示意图。</sub></td>
</tr>
<tr>
<td valign="middle">

### 多个任务同时进行，电脑手机都能处理

任务在后台执行，每个任务有自己的话题。需要你处理的提问、审批和结果都集中在任务页，同一内网的电脑和手机均可使用。

[任务页 →](docs/guides/tasks.md)

</td>
<td><img src="docs/assets/tasks-phone.png" alt="手机上任务页的四个画面：待处理、回答提问、查看结果，以及深色模式下的审批"></td>
</tr>
<tr>
<td valign="middle">

### 清楚花了多少

按模型、成员、群组和日期查看 Token 和费用。每个任务都有完整记录：提出了什么、做了什么、批准了什么。

</td>
<td><img src="docs/assets/readme/usage-zh.png" alt="用量页：任务数、Token、缓存命中率和费用，以及每日 Token 图表"></td>
</tr>
</table>

**此外**

- **[接入团队的系统](docs/guides/tools.md)**：GitHub、GitLab、Gitee、飞书文档、Notion、Slack、AWS、阿里云、腾讯云、Grafana、PostgreSQL、MySQL 等，以及自己的脚本和 MCP 服务。
- **[定时任务](docs/guides/schedules.md)**：说一句“每天早上 9 点汇总昨天的提交”即可。
- **持续跟进 PR**：在 GitHub 上，出现评审意见、检查未通过或冲突时自动处理，直到 PR 合并或关闭。不会自动合并。
- **[成员电脑](docs/guides/computers.md)**：经本人同意，任务可以在成员自己的 Mac、Windows 或 Linux 电脑上继续。
- **[多个机器人](docs/guides/feishu.md)**：各用各的智能体、模型和账号。Claude Code 和 Pi 可以在沙箱中运行或直连，Google Antigravity 仅支持直连。
- **中文和英文**：管理后台、消息、卡片、任务页和命令行均支持。

## 工作方式

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/diagrams/how-zh-dark.png">
  <img src="docs/assets/diagrams/how-zh-light.png" width="960" alt="任务怎样运行。1：有人在飞书群组或私聊中交给 Team Harness 一个任务。Team Harness 运行在你的机器上，简单的问题直接回答，要动手的分成任务同时进行，并带上团队的规则、技能和笔记。2：它在沙箱中启动智能体（Claude Code 或 Pi），沙箱里没有凭据。3：智能体的所有请求都到网关，这是沙箱唯一的出口，网关核对谁发起、哪个资源、读还是写。4：有权限时，网关附加凭据，把请求发往模型、代码平台或团队的系统；公开网站只读。缺写入权限时，向负责人或管理员申请审批，批准后自动继续。5：结果回到飞书。">
</picture>

智能体在沙箱内不受限制，网关是唯一的出口。因此它不必每条命令都来询问，而发起人没有写入权限的推送仍然需要负责人或管理员批准。设计说明见[架构文档](docs/architecture/README.md)。

仅供个人或完全信任的小团队使用时，可以选择[直连模式](docs/guides/direct.md)，它没有沙箱和审批。

## 安全

在沙箱模式下，Team Harness 保证两件事：**凭据不进入沙箱，没有权限的资源无法写入。** 背后的[规则](docs/architecture/invariants.md)都有对应的测试。

- **智能体的整个进程都在沙箱里**，没有自己的网络出口，因此不必逐条询问命令。
- **每一轮使用独立的代理**，请求属于谁由进程之间的通道决定，请求内容无法冒充。
- **凭据只在沙箱外附加到请求头**；使用 GitHub App 时现用现签，范围不超过这一轮的权限。
- **带凭据的请求只能发往列明的地址**，接入系统时自动用变形地址攻击一遍，检查配置有没有漏洞。

威胁、请求的全过程、关键取舍和验证方法见[沙箱与网关：安全设计](docs/architecture/security.md)。

除此之外不作保证。例如，提示词注入可能通过允许的请求带出智能体读到的内容；直连模式既不保护凭据，也不限制权限。已接受的风险和理由见[安全目标](docs/decisions/security.md)。

报告安全漏洞请参阅 [SECURITY.md](SECURITY.md)，请勿公开提交 issue。

## 常见问题

<details>
<summary><b>和自己运行 Claude Code 有什么区别？</b></summary>

它运行的就是 Claude Code。Team Harness 补上团队需要的部分：群里的共用入口、按群组和成员区分的权限、审批、共享笔记和记录。如果只有你一个人用，直接使用 Claude Code 更简单。

</details>

<details>
<summary><b>支持 Slack 或 Teams 吗？</b></summary>

目前只能在飞书（Lark）中提交任务。Slack 可以作为工具供智能体使用。

</details>

<details>
<summary><b>哪些数据会离开我的机器？</b></summary>

对话和联网搜索会发送给你选择的模型服务商，消息经过飞书，智能体可以读取公开网站。记录、凭据和设置保存在本机。

</details>

<details>
<summary><b>全队可以共用一个 Claude 订阅吗？</b></summary>

个人订阅仅限账号本人使用。多人共用一个机器人时，请使用按量计费的 API Key，沙箱模式也只支持 API Key。直连模式可以登录 Claude 账号，同样仅限账号本人使用。见[账号](docs/guides/accounts.md)。

</details>

<details>
<summary><b>可以在 Mac 和 Windows 上运行吗？</b></summary>

可以。[安装](docs/guides/install.md)时会自动准备一台专用的 Linux 虚拟机，服务在里面运行，电脑需要保持开机、不睡眠。成员也可以连接自己的 Mac、Windows 或 Linux 电脑。

</details>

## 文档

| | |
|---|---|
| **安装** | [安装指南](docs/guides/install.md) · [接入飞书](docs/guides/feishu.md) · [账号](docs/guides/accounts.md) · [运行环境](docs/guides/platforms.md) · [直连模式](docs/guides/direct.md) |
| **使用** | [任务页](docs/guides/tasks.md) · [定时任务](docs/guides/schedules.md) · [连接自己的电脑](docs/guides/computers.md) |
| **管理** | [权限](docs/guides/access.md) · [工具和系统](docs/guides/tools.md) · [共用环境](docs/guides/environment.md) · [网络线路](docs/guides/line.md) |
| **了解设计** | [设计原则](docs/design.md) · [架构](docs/architecture/README.md) · [安全设计](docs/architecture/security.md) · [会话与存储](docs/architecture/sessions.md) · [不变量](docs/architecture/invariants.md) · [模块](docs/modules/) · [设计决策](docs/decisions/README.md) · [验证结论](docs/evidence.md) |

## 开发

```bash
npm ci
npm run demo:play    # 用模拟模型走完整个流程并逐项检查，约半分钟
npm run verify       # 推送前的检查
```

如何反馈问题和提交 PR，见[贡献指南](CONTRIBUTING.md)。所有参与者遵守[行为准则](CODE_OF_CONDUCT.md)。

<details>
<summary><b>全部命令和测试要求</b></summary>

```bash
npm run demo:web            # 管理后台演示，使用模拟数据；加 -- --new 体验安装向导
npm run demo                # 在终端中逐步体验 demo:play 的流程；加 -- --feishu <App ID> 在真实飞书中体验
npm run test:prepare        # 每台机器一次：下载测试用的 agy，约 110 MB
npm test                    # 全部测试，几分钟，断开外网运行，不下载
npm run th -- <命令>        # 从源码运行 team-harness 命令
```

- **完整测试**需要 Linux、`bubblewrap`、`socat`、`ripgrep`、`uidmap` 和 Go，并以非 root 用户运行。Ubuntu 24.04 需放开用户命名空间，见 [CI 配置](.github/actions/setup/action.yml)。
- **`demo` 和 `demo:play`** 需要 `ripgrep` 和 Go。其中包含三个有预埋问题的示例仓库（[`test/fixtures/`](test/fixtures/)），代码平台和运维平台均在本机模拟。设置 `TH_MODEL_KEY` 并加上 `-- --real` 使用真实模型，会产生模型费用。

</details>

## 许可证

[MIT](LICENSE)。图标和依赖保留各自的许可证，其中 Claude Agent SDK 适用 [Anthropic 的条款](https://code.claude.com/docs/en/legal-and-compliance)。另见[第三方许可证](THIRD_PARTY_LICENSES.md)。
