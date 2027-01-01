# 文档

文档以中文为准。README、使用指南、四份架构文档、设计原则和验证结论有英文版（`<名字>.en.md`），改了中文要同时改英文，再运行 `npm run docs:english`（D-123）。

文档按"谁在什么层面考虑问题"分层，每层只放那一层关心的上下文（D-33）。

| 层 | 给谁看 | 文档 |
|---|---|---|
| 架构层 | 改跨模块的东西、定契约、调路线的人 | [architecture/README.md](architecture/README.md)：定位、总体架构、模块地图、跨模块契约；[architecture/invariants.md](architecture/invariants.md)：架构不变量；[architecture/security.md](architecture/security.md)：沙箱与网关的安全设计，从威胁、取舍到验证；[architecture/sessions.md](architecture/sessions.md)：会话与存储的设计，话题怎样隔开，共用环境怎样分层、构建和共享，数据存在哪里、保留多久 |
| 原则层 | 提出方向性改动、判断一件事该不该做的人 | [design.md](design.md)：设计原则，每条写明理由、统领的决策，以及由哪些不变量和测试保证 |
| 模块层 | 做某一个模块的人 | [modules/](modules/)：每个模块或能力一份，只写现状，分工见[模块地图](architecture/README.md#模块地图) |
| 决策 | 所有人，提问之前 | [decisions/](decisions/README.md)：一张表列出全部结论；为什么这样定、没选什么，按主题写在同一目录的文档里 |
| 提示词 | 改智能体行为的人 | [prompts/README.md](prompts/README.md)：怎么写、怎么改、什么时候生效。智能体收到的全部内容在后台的“提示词”页查看 |
| 计划与验收 | 所有人 | [../ROADMAP.md](../ROADMAP.md)：现在、接下来、以后；[acceptance.md](acceptance.md)：验收剧本 |
| 部署与使用 | 部署和使用的人 | [安装](guides/install.md)、[运行环境](guides/platforms.md)、[共用环境](guides/environment.md)、[接入飞书](guides/feishu.md)、[接入系统与权限管理](guides/access.md)、[账号](guides/accounts.md)、[直连模式](guides/direct.md)、[定时任务](guides/schedules.md)、[网络线路](guides/line.md) |
| 文案与视觉 | 写界面、命令行、飞书消息和使用文档的人 | [style.md](style.md)：中英文用语表、各类文字的写法、视觉规则；CI 检查用语 |
| 证据 | 核对"实测"、升级依赖的人 | [evidence.md](evidence.md)：验证结论，设计依赖的外部事实，写明条件和没有验证的部分 |

协作规则和文档约定写在根目录的 [AGENTS.md](../AGENTS.md)。
