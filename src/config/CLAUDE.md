@../../docs/modules/config.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。一个文件只做一件事；文件超过 300 行、函数超过 80 行，CI 会拦下，先想清楚怎么拆。

- `index.ts`：模块对外的唯一入口
- `line-settings.ts`：config.json 里的网络线路 line（D-77）
- `shape.ts`：检查配置文件时共用的几样
- `timezone.ts`：能选哪些时区，配置里写的名称对不对（D-129）
- `settings.ts`：配置 config.json 的格式、检查和读写
- `accounts.ts`：账号：智能体访问模型用的凭据，机器人只写用哪一个；以前的写法在这里换算（D-90）
- `run-settings.ts`：智能体怎么跑：用哪个、哪个账号和模型，还是直连；每个机器人用同一套检查（D-88）
- `bot-settings.ts`：第一个以外的机器人的配置：名称、飞书应用和智能体怎么跑
- `bots.ts`：现在有哪几个机器人，各当成只有它一个时的配置，账号和线路都已查好
- `secrets.ts`：钥匙 secrets.json：每次现读，大脑自己的几把不给网关
- `login-files.ts`：登录授权的结果，每个工具一个文件（D-97）
- `files.ts`：读写数据目录里只有本账号能读的 JSON 文件
- `checks.ts`：自检结果的格式，以及这台机器能不能跑大脑的检查
- `repair.ts`：执行修复：当前账号能做的直接做，要 root 的合成一次、由系统问密码（D-82）
- `protection.ts`：查 harness 仓库的主干受不受保护
- `skeleton.ts`：Harness 仓库的模板：放哪几个文件、现在是第几版
- `template.ts`：给空的 Harness 仓库放一份模板；以前初始化的，升级后合并进新模板（D-83）
- `default-rules.ts`：模板里的全局规则，和给业务仓库写 AGENTS.md 用的样板（D-83）
- `default-setup.ts`：共用环境的默认安装脚本（D-75）
- `service.ts`：开机自启：装成、停掉 systemd 用户服务
- `log.ts`：读服务的日志：每条是什么时候、哪个级别
- `browser.ts`：在这台机器的浏览器里打开一个地址；远程登录、没有桌面时说打不开
- `versions.ts`：装好的各个版本：安装、切换、清理，同时只有一个人在换（D-76）
- `source.ts`：新版本从哪来：源码仓库的最新提交、多了哪些改动、取下源码
- `install.ts`：把一份源码装成一个版本并设为当前的，`install.sh` 用
- `exec.ts`：跑一个外部程序，等它结束
- `harness.ts`：harness 仓库：取主干上的规则和 skills，读写 memory 分支
- `git.ts`：在大脑自己的裸仓库上跑 git：凭证只走环境变量，不跑钩子，不检出工作区
- `machine-git.ts`：这台机器自己的 git 登录、证书和代理设置，直连模式和它一致（D-86）
- `archive.ts`：把备份打成一个压缩包，和解开它（D-120）
- `projects.ts`：没有远程的项目：新建、存放、删除、搬到代码平台（D-87）
- `project-host.ts`：当它们的 git 远程：只听本机，请求交给 git 自带的 http-backend
- `local-harness.ts`：存在本机的 Harness 仓库：建立、从远程复制过来、读写团队规则（D-87）
- `mirrors.ts`：业务仓的镜像：后台更新，会话在里面搜索、从它共享克隆
- `local-model.ts`：本地小模型：用哪一份、这台机器能不能用、下载和删除（D-114）
- `local-model-run.ts`：运行本地小模型：有机器人在用就一直在，不用了就停
