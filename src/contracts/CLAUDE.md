@../../docs/architecture/README.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。这里只放类型；改任何一个都属于维护者决策。

- `index.ts`：统一导出
- `channel.ts`：渠道适配器契约（channels 与 session）：空间、线程、消息、身份、卡片
- `executor.ts`：执行器契约（session 与 executor）：跑一轮、清理残留
- `egress.ts`：出网判定契约（executor 与 gateway）：一个出网请求进，放行或拒绝出
- `policy.ts`：权限契约（gateway 与 policy）：请求需要哪个资源的读或写，policy 判有没有
- `tools.ts`：服务端工具契约（tools、executor、session）：起一个工具进程、给智能体的工具目录（D-79）
- `connector.ts`：接入契约（gateway、tools 与后台）：类别、厂商、准备步骤、要填什么（D-79）
- `harness.ts`：harness 仓库和会话内容契约（config、memory、session、executor）：规则、skills、笔记分支
- `notes.ts`：笔记契约（memory 与 session）：打开话题、收笔记、署名、开关、对比
- `access.ts`：群能不能用、一轮的开始结束、审批单和卡片点击、查权限（policy 与 session）
- `watch.ts`：等什么（session 与 gateway）：认出一个合并请求、查它的检查和评审（D-70）
- `background.ts`：后台任务契约（session 与 executor）：启动、查看、停止一轮结束后还在运行的命令和服务（D-102）
- `repos.ts`：会话能用的仓库：每轮的清单，用到才取出（session、config、executor）
- `inbox.ts`：要本人处理的任务（session 与 task-page）：一个人的清单、点按钮、接着说，登录链接（D-96）
- `computers.ts`：成员配对的电脑（computers、session、executor）：能不能用、配对、在电脑上起一轮（D-85）
