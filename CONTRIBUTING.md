# Contributing

Problems, suggestions, documentation and code are all welcome, in English or Chinese. [中文说明](#中文说明) is at the end.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md). By contributing you agree that your contribution is licensed under the [MIT license](LICENSE).

## Report a problem or suggest something

- **Problems and suggestions**: open an [issue](https://github.com/milesradford99/team-harness/issues/new/choose), one for each. Say what happened to whom; the situation helps more than a solution.
- **Vulnerabilities**: report them privately as described in [SECURITY.md](SECURITY.md), never in an issue.
- **Before posting logs or screenshots**, remove keys, internal addresses and names. What is public cannot be taken back.

## Before you write code

- **Small changes**, such as fixing a bug or a sentence, can go straight into a pull request.
- **New features** start with an issue that describes the problem and the result. Wait for an answer before you put work into it: the [roadmap](ROADMAP.md) (in Chinese) also lists what will not be done for now.
- **Changes to security rules, access rules, data formats or commands** are decided by the maintainer. The [design principles](docs/design.en.md) and [invariants](docs/architecture/invariants.en.md) show what a proposal is measured against, and the [architecture](docs/architecture/README.en.md) where things are.

## Set up

You need Linux or a Mac and a [supported version of Node.js](docs/guides/install.en.md#requirements). The source runs directly, without a build step.

```bash
npm ci
npm run demo:web              # the admin console with made-up data, no account needed
npm run verify                # rules, types, formatting and the quick tests
npm test -- <file>            # the scenario tests that belong to your change
```

The scenario tests need Linux and a few system packages; see "All commands and what the tests need" in the [README](README.md#development). If you cannot run them, say so in the pull request.

## Rules for changes

- **One pull request solves one problem.** Leave out changes that do not belong to it.
- **Code, comments and prompts are in English.** Text people see also needs its Chinese translation in `src/lang/zh/`; `npm run check` names the ones that are missing. If you do not write Chinese, say so in the pull request and the maintainer adds it.
- **Documents with two versions are changed in both.** The Chinese version is the original, and the check compares them. If you only write one of the languages, say so and the maintainer adds the other.
- **A bug fix comes with a test** that fails without it. Tests do not access the internet and do not use real accounts.
- **Do not raise a limit or weaken a check** to get a change through. If one gets in the way for no good reason, open an issue about it.
- **No keys and no personal information**, in tests and examples either. Use made-up values.

## Open a pull request

1. Run `npm run verify` until it passes.
2. Fill in the [template](.github/pull_request_template.md). A small change only needs "Summary" and "How it was checked"; the other sections are for medium and large ones.
3. Code written with an AI agent is welcome, and most of this repository was. You are responsible for what it does: check the result yourself, and describe only what was really tested. Agents find their instructions in [AGENTS.md](AGENTS.md).

The maintainer reviews and merges. Version numbers and releases are up to the maintainer as well.

## 中文说明

- **反馈问题和建议**：提交 [issue](https://github.com/milesradford99/team-harness/issues/new/choose)，一个 issue 只写一件事。安全漏洞请按 [SECURITY.md](SECURITY.md) 私下报告。日志和截图发布前，请去掉密钥、内部地址和姓名。
- **修改代码**：小改动可以直接提交 PR；新功能请先提交 issue，得到答复后再动手；安全规则、权限规则、数据格式和命令的改动由维护者决定。
- **提交之前**：运行 `npm run verify` 并确认通过，再按模板填写说明。小改动只需填写 "Summary" 和 "How it was checked"，中英文均可。
- **语言**：代码、注释和提示词使用英文，界面文字同时提供中文译文；有两种语言的文档，两份一起修改。只熟悉其中一种语言的，在 PR 中说明，由维护者补齐。
- **详细规则**见 [AGENTS.md](AGENTS.md)，设计上的取舍见[设计原则](docs/design.md)。
