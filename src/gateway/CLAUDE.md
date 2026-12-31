@../../docs/modules/gateway.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。一个文件只做一件事；文件超过 300 行、函数超过 80 行，CI 会拦下，先想清楚怎么拆。

- `index.ts`：对外的唯一入口
- `gateway.ts`：判一个请求：找到系统、对应到资源、问 policy；记日志；放行的唯一出口
- `keyed.ts`：要换上钥匙的请求：查权限，取或现签一把刚好够用的钥匙
- `systems.ts`：接入配置的格式、检查和存取，每次改动记一行
- `diff.ts`：两份接入配置差在哪，写成人能逐条看的话
- `presets.ts`：内置的 GitHub、GitLab、Gitee 预设：哪些接口能用、资源名在哪一段
- `presets-feishu.ts`：飞书文档的接入配置：哪些接口是读、哪些是写，按文档、表格、多维表格分开授权（D-79）
- `presets-monitor.ts`：Prometheus、Grafana 的接入配置和表单（D-79）
- `templates.ts`：填表就能接入的厂商，加一家登记一行（D-79）
- `probe.ts`：接入时自动跑的攻击用例：变形的地址、不该放的接口
- `issuers.ts`：每个系统用什么钥匙：固定的现取，能按次签发的现签
- `github-app-create.ts`：一键建 GitHub App：交清单、拿一次性的码换私钥
- `repos.ts`：一把令牌够得着哪些仓库，列出来让人勾
- `feishu-app.ts`：用飞书应用的 App ID 和 Secret 换两小时有效的应用令牌
- `kept.ts`：签发来的钥匙留到快过期再换，同时要的只签一次
- `github-app.ts`：GitHub App 签发只管几个仓库、只有读或写的一小时钥匙
- `match.ts`：一个请求要哪个资源的读还是写；没写明的地址、写法不规整的一律不认
- `hosts.ts`：永远不碰的主机、内置的公共开发站点、怎样算公网域名
- `verdict.ts`：判定结果的公共零件：拒绝、留哪些请求头、注入凭证
- `watch.ts`：任务在等的、关注的合并请求：用只读凭据查检查、评审、评论和冲突（D-70、D-110）
- `inside.ts`：去本机三个服务的请求：模型中继、服务端工具、没有远程的项目，换上一次性标记（D-79）
- `git-source.ts`：服务自己拉或推一个仓库用的地址和认证头
- `log.ts`：出网记录 egress_log
- `relay.ts`：模型中继：只认网关发的一次性标记，注入 Key，原样透传请求体和流式响应
- `line.ts`：网络线路（D-77）：经 VPN 代理、再经 ISP 的 SOCKS5 连到目标，哪一段不通说清楚
- `line-send.ts`：在线路给的连接上发 HTTP 请求，用法和 fetch 一样
- `line-process.ts`：起断网的发送进程，把它往外的 socket 接到 VPN 代理（INV-16）
- `line-child.ts`：断网的进程里跑的：和 ISP 握手、和模型服务做 TLS、发请求
- `line-guard.ts`：定时核对线路的出口 IP 和地区，不对就停用
- `providers.ts`：模型服务商自己的域名
- `splitter.ts`：直连模式的分流口：服务商的域名走线路，接入过的系统换上团队的凭据，其余照旧
- `own-login.ts`：直连模式的判定：团队的凭据够用就换上，不够用就原样放行（D-86）
- `other-way.ts`：不走线路的请求照机器原来的代理设置出去
- `ping.ts`：自检：向上游模型服务发一个最小的请求，测它能不能看图片，问它有哪些模型
- `check-system.ts`：自检：用登记的凭据试一个系统，仓库拉不拉得下来，飞书应用看得到哪些知识库
- `usage.ts`：用量账本 model_usage，以及从 SSE 和 JSON 响应里取 usage
