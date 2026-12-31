@../../docs/modules/host.md

## 文件

新加文件先在这里写一行它负责什么（治理检查核对）。除了 `index.ts` 和 `protocol.ts`，都只在外面的 Mac 或 Windows 电脑上运行：直接运行源码，只能用 Node 自带的模块、`src/lang` 和这个目录里的文件，不能用 npm 包。

- `index.ts`：虚拟机里的服务能用的部分
- `protocol.ts`：两边互相说的话，约定的编号
- `launch.ts`：启动当前版本，新版本不行就换回来；安装后不随更新改变
- `main.ts`：电脑上的 `team-harness` 命令
- `language.ts`：用哪种语言
- `resident.ts`：一直运行的部分：虚拟机、地址、端口、更新
- `channel.ts`：和服务的连接，断了重连
- `relay.ts`：在内网地址上开放服务要的端口，不该开的不开
- `way.ts`：虚拟机固定用的代理，每次新建连接时按电脑当时的系统代理决定怎么出去
- `network.ts`：这台电脑有哪些地址
- `vm.ts`：经 `limactl` 启动、关机、运行命令、转发端口
- `versions.ts`：取新版本、安装、切换
- `home.ts`：程序的目录和几个小文件
- `control.ts`：命令和一直运行的部分怎么说话
- `files.ts`：备份、恢复和添加工具时传文件
- `terminal.ts`：命令的输出怎么显示
- `install.ts`：`install.sh` 在 Mac 上、`install.ps1` 在 Windows 上运行的安装程序，重复运行就是升级
- `package.ts`：从安装包安装时不同的地方：带来的文件、更新来源、加进系统的入口
- `uninstall.ts`：备份、确认以后全部删除
- `limited.cs`：Windows 的计划任务经它降到普通权限，`install.ps1` 在安装时编译
- `system.ts`：Mac 和 Windows 不同的地方：用哪里的程序、系统代理、打开浏览器、虚拟机占用的内存、Lima 的安装包、命令、开机启动、删除自己
