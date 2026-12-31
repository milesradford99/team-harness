@../../docs/modules/tools.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。一个文件只做一件事；文件超过 300 行、函数超过 80 行，CI 会拦下，先想清楚怎么拆。

- `index.ts`：对外的唯一入口：组装工具箱
- `manifest.ts`：声明 `tool.json`：格式、检查、摘要
- `describe.ts`：把声明写成人话，管理员确认时看的
- `cli.ts`：官方命令行当工具用：声明的格式，一条命令是读还是写、碰哪个资源
- `store.ts`：启用的工具、改动和调用记录、每个会话的目录
- `catalog.ts`：给智能体看的：有上限的目录、搜索、用法
- `args.ts`：核对 `th` 命令里的参数
- `attached.ts`：随命令传来的工作区文件：收哪些、上限、审批单上怎么显示
- `call.ts`：处理一条 `th` 命令：找工具、问权限、执行、记录
- `run.ts`：把一次调用变成一个工具进程，遮掉结果里的凭据；MCP 工具的用法也在这里取
- `browser-login.ts`：浏览器命令说没登录时，用网站自己的登录检查核对，分清登录失效和网站拒绝这一次请求
- `login.ts`：登录授权：找到授权服务、登记、换令牌、续期、撤销（D-97）
- `pace.ts`：登录后的网站：排队、间隔、每天的次数、要求验证时暂停，以及写给智能体的限制（D-93）
- `endpoint.ts`：`th` 命令连的本机服务，只认网关的一次性标记
- `builtin.ts`：内置了哪些厂商，加一家登记一行

`vendors/` 里一家一个文件：类别、准备步骤、要填什么、连哪、哪些命令是读取，程序的版本和校验和也写死在这里。

- `vendors/builtin.ts`：一份声明有哪些字段
- `vendors/words.ts`：云厂商共用的读写名单
- `vendors/aliyun.ts`：阿里云（aliyun）
- `vendors/aws.ts`：亚马逊云（aws）
- `vendors/tencent.ts`：腾讯云（tccli）
- `vendors/volcengine.ts`：火山引擎（ve）
- `vendors/slack.ts`：Slack（slack api）
- `vendors/notion.ts`：Notion（官方 MCP 服务）
- `vendors/opencli.ts`：OpenCLI，公开信息（opencli）
- `vendors/opencli-sites.ts`：OpenCLI 开放的站点和各自的地址
- `vendors/opencli-lock.ts`：OpenCLI 的版本、校验和与开放的命令，由 `npm run opencli` 生成
- `vendors/database-url.ts`：数据库的连接串拆成各项（D-118）
- `vendors/database.ts`：PostgreSQL、MySQL 的只读查询

`builtin/` 里的程序跑在工具进程的沙箱里，不在服务进程里：

- `builtin/io.ts`：读参数、报错退出、写 CSV
- `builtin/http.ts`：HTTP 走沙箱的代理
- `builtin/sql.ts`：两种数据库共用的行数上限、加密连接和输出
- `builtin/postgres.ts`：PostgreSQL 只读查询
- `builtin/mysql.ts`：MySQL 只读查询
- `builtin/exec.ts`：换成下载好的官方命令行自己
- `builtin/aws.ts`：关掉分页，帮助只给文档地址，再运行 aws
- `builtin/tccli.ts`：把下载的 Python 包接起来，再运行 tccli
- `builtin/aliyun.ts`：备好官方命令行 aliyun 的配置和日志插件，再运行它
- `builtin/opencli.ts`：把下载的 npm 包拼起来，再运行 opencli
- `builtin/mcp.ts`：转接一个 MCP 服务
