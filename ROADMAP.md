# 路线图

> 只写方向：现在这一版要解决什么、接下来是什么。做完的从这里删掉，看 [Releases](https://github.com/milesradford99/team-harness/releases)；正在做的看打开的 PR。增减和换顺序由维护者决定（[AGENTS.md](AGENTS.md)"决策权限"一节）。

## 目标

**做团队的大脑：全队共用、共同教会的一个智能体，用得越久越懂这个团队。** 一个人教过的，所有人受益；离开的人把经验留下，新来的人第一天就能用上。

一个人用着省心是前提，这部分已经做完：群聊和私聊、并行任务、沙箱与审批、定时任务、成员电脑、多个机器人和账号。下面四个阶段，前一个是后一个的基础。

## 现在：团队智能

让经验自己流动、自己更新，不靠人整理。

- **不过时**：定期体检笔记和授权，列出引用已经失效的、互相矛盾的和长期不用的，由人决定去留（[#4](https://github.com/milesradford99/team-harness/issues/4)）。
- **传得开**：体检时提议把群里的好经验升到全局，负责人确认后生效。
- **看得见**：每条经验帮过谁、用过几次，有它和没有它差多少。
- **不遗忘**：长对话压缩后仍记得约束和未完成的事；群里解决过的问题，新话题查得到（[#4](https://github.com/milesradford99/team-harness/issues/4)）。
- **懂本群**：把群公告作为本群的补充提示词（[#2](https://github.com/milesradford99/team-harness/issues/2)）。

**做完是什么样**：一个群教会的事，另一个群的人不用再教就能用上，并看得到是谁教的；代码改了以后，过时的笔记会被指出来。

## 第二阶段：主动工作

从有人 @ 才做，到事情发生就开始做。

- 收到特定消息或告警时，按固定流程分析并回报，先只读（[#11](https://github.com/milesradford99/team-harness/issues/11)）。
- 需要动手时主动申请权限（D-38）；执行前检查动作的风险（D-56）。
- 自动运行中记下的笔记先待确认，不直接影响全队。

**做完是什么样**：演示仓库的告警触发排查，找到配错的开关（bug C），值班的人批准后修复，全程没有人 @。

## 第三阶段：多个智能体分工

从一个智能体做完一件事，到几个各有所长的一起做。

- 任务可以委派、整体交接，中途加入的看得到来龙去脉；职责写成文件，由团队共建（[#5](https://github.com/milesradford99/team-harness/issues/5)）。
- 接入 Codex（[#16](https://github.com/milesradford99/team-harness/issues/16)），之后是 ZCode（D-63）。
- 成员自己电脑上的智能体也能查询团队的知识。
- 继续很长的旧任务前先提示代价（[#14](https://github.com/milesradford99/team-harness/issues/14)）。

**做完是什么样**：一个智能体写代码，换另一家的模型审查，额度用完时转交，人只看到一个任务和一个结论。

## 第四阶段：更多的人和地方

从办公室里的开发团队，到任何地方的团队。

- 群聊和定时任务能用本人的电脑（[#3](https://github.com/milesradford99/team-harness/issues/3)）；不在内网也能使用，中转只转发密文（[#5](https://github.com/milesradford99/team-harness/issues/5)）。
- Mac 和 Windows 桌面应用（[#10](https://github.com/milesradford99/team-harness/issues/10)）。
- 不使用 git 的团队：先用真实流程评估，再定是否正式支持（[#22](https://github.com/milesradford99/team-harness/issues/22)）。
- 飞书以外的聊天软件（P-17）。

**做完是什么样**：没有代码仓库的团队，成员在外面也能让它完成一份日常工作。

## 随时可做

不占阶段，谁先需要谁先做：列表中的代码块不显示（[#1](https://github.com/milesradford99/team-harness/issues/1)）；安全设计和存储设计文档（[#15](https://github.com/milesradford99/team-harness/issues/15)、[#21](https://github.com/milesradford99/team-harness/issues/21)）；更多厂商（D-79、D-97）；沙箱支持 HTTP 以外的网络（INV-02）和 Antigravity（D-92）；评测回归套件。

## 还没定的问题

- 查询群内历史会放宽话题之间的隔离，要不要做（INV-06）。
- 自动运行用什么身份：本群的只读范围，还是单独的系统身份。
- 跨网访问涉及 INV-18 和 INV-20，要不要评估。
- 群读不了的资源要不要也能开单申请（D-54）。

## 暂不做

- **开放 Docker 和直连数据库给沙箱**：前者等于交出整台机器，后者要把密码交给智能体。
- **按每个人在每个系统里的真实权限计算**：小团队配不起来。
- **云端多租户沙箱**：目标是一台机器、一个团队。
- **按贡献数量排行**：会鼓励往里塞东西（D-52）。
