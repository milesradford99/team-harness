# Security Policy

Team Harness runs an AI agent with bypass permissions inside a sandbox and keeps all credentials outside it. A flaw that lets the agent read a credential, reach the network without passing the gateway, act with someone else's permissions, or touch another group's data is a security issue. The design and the accepted risks are described in [Sandbox and gateway](docs/architecture/security.en.md).

Team Harness 在沙箱中以 bypass 权限运行智能体，所有凭据保存在沙箱之外。使智能体能够读取凭据、绕过网关访问网络、使用他人权限或访问其他群组数据的问题，均属于安全漏洞。设计和已接受的风险见[沙箱与网关](docs/architecture/security.md)，决策见 [D-38](docs/decisions/security.md)。

## Reporting a vulnerability / 报告漏洞

Please do not open a public issue. Use GitHub's private vulnerability reporting ("Security" tab → "Report a vulnerability") on this repository.

请勿公开提交 issue。请通过本仓库 Security 页面的 **Report a vulnerability** 私下报告。

## Supported versions / 支持的版本

Fixes go to `main` and into the next release. Only the latest release is supported: before 1.0, fixes are not added to earlier versions, so update to get them.

修复合入 `main`，并随下一个版本发布。仅支持最新版本：1.0 之前不向更早的版本补发修复，请更新后使用。
