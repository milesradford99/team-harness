@../../docs/modules/computers.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。`connector/` 里的在成员的电脑上运行，只能用 Node 自带的模块和这个目录里的文件。

- `index.ts`：对外的唯一入口
- `computers.ts`：把下面几样接起来，实现会话层和执行器要的两个接口，处理卡片
- `store.ts`：三张表：谁可以连接、配对过的电脑、哪个任务得到过确认
- `cards.ts`：和电脑有关的卡片
- `address.ts`：哪些地址算内网，给同事用哪个、自己听哪个
- `outside.ts`：服务在虚拟机里时，外面那台电脑的地址（D-122）
- `certificate.ts`：生成自签名证书，算指纹和配对数字
- `entry.ts`：起入口进程，和它收发消息
- `entry-child.ts`：入口进程里跑的：监听、验证书、转字节
- `pairing.ts`：一次配对从发命令到确认
- `install.ts`：发给主人的命令，和电脑上第一次运行的安装脚本
- `program.ts`：把连接程序打成一份发给电脑
- `frames.ts`：字节流上怎么分出一条条消息
- `link.ts`：断网也不丢的消息通道
- `permission.ts`：主人允许哪些任务使用电脑：逐个确认、私聊长期允许、收回（D-134）
- `station.ts`：一台连着的电脑：版本、断开和重连
- `run.ts`：在电脑上跑着的一轮，服务这一侧
- `connector/main.ts`：连接程序的入口
- `connector/home.ts`：电脑上的目录和保存的配对
- `connector/pins.ts`：要下载的程序的版本、地址和校验和
- `connector/tools.ts`：下载和安装智能体、操作界面的程序
- `connector/pair.ts`：电脑这一侧的配对
- `connector/connection.ts`：和服务的连接：重连、断开过久时停掉任务
- `connector/turn.ts`：在电脑上跑一轮
- `connector/hands.ts`：智能体留在服务那边时，替它跑命令、传文件（D-95）
- `connector/screen.ts`：替它操作界面：和 Cua Driver 说话（D-95）
- `connector/model-port.ts`：智能体问模型的本机端口
- `connector/processes.ts`：停掉一轮的全部进程
