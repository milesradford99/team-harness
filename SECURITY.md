# Security Policy

Team Harness runs an AI agent with bypass permissions inside a sandbox and keeps all credentials outside it. A flaw that lets the agent read a credential, reach the network without passing the gateway, act with someone else's permissions, or touch another group's data is a security issue.

Team Harness 在沙箱中以 bypass 权限运行智能体，所有凭据保存在沙箱之外。使智能体能够读取凭据、绕过网关访问网络、使用他人权限或访问其他群组数据的问题，均属于安全漏洞。安全目标和已接受的风险见 [D-38](docs/decisions/security.md)。

## Reporting a vulnerability / 报告漏洞

Please do not open a public issue. Use GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability") on this repository.

请勿公开提交 issue。请通过本仓库 Security 页面的 **Report a vulnerability** 私下报告。

## Supported versions / 支持的版本

Fixes go to `main` and into the next release. Only the latest release is supported: before 1.0, fixes are not added to earlier versions, so update to get them.

修复合入 `main`，并随下一个版本发布。仅支持最新版本：1.0 之前不向更早的版本补发修复，请更新后使用。

## Known advisories in dependencies / 依赖中的已知公告

`npm audit --omit=dev` reports [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) for the `zod` inside `@anthropic-ai/sandbox-runtime`: validating oversized data can exhaust memory. No version of that package with the fix exists yet. Here it only validates the sandbox configuration, which the service writes itself, so agents and people outside cannot pass data to it.

`npm audit --omit=dev` 会报告 `@anthropic-ai/sandbox-runtime` 自带的 `zod` 存在 [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)：校验过大的数据可能耗尽内存。该组件尚无包含修复的版本。在本项目中它只校验由服务自行写入的沙箱配置，智能体和外部人员无法向它传入数据。
