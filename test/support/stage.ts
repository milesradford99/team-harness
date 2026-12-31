// The stage for the acceptance script: three sample repositories on the mock code platform (with GitHub or GitLab
// addresses), a mock-ops that really runs, two groups, several people with their own permissions, and team rules.
// Shared by scenario tests, npm run demo and demo:play.
// Who says what is in script-lines.ts, and how to check the code afterwards is in checkout.ts.
import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseSystem, type SystemConfig } from '../../src/gateway/index.ts';
import { say } from './demo-words.ts';
import { accessConfig, setupAccess, writeSecrets } from './lab.ts';
import { MockForge } from './mock-forge.ts';

const fixture = (name: string) => fileURLToPath(new URL(`../fixtures/${name}/`, import.meta.url));

export const REPO = 'acme/order-service';
/** A sensitive repository: only the payment group can read it. */
export const PAYMENT = 'acme/payment-service';
const OPS_REPO = 'acme/mock-ops';
/** The team's Harness repository: rules on main, notes on the memory branch. */
export const HARNESS = 'acme/harness';

/**
 * The people in the groups. The developer can write three repositories; the tester and the product manager can write
 * none, and an owner or admin approves when they need to.
 */
export const PEOPLE = { qa: 'qa-alice', pm: 'pm-bob', dev: 'dev-dan', lead: 'lead-lee', admin: 'ops-carol' } as const;
/** The order group is the everyday one; the payment group can also read payment-service and its logs. */
export const GROUPS = { orders: 'main', payments: 'pay' } as const;

export type Platform = 'github' | 'gitlab';

/** How each platform opens a PR (MR): the address, the body, and the field with the link in the response. */
export function pullApi(platform: Platform, forgeUrl: string, repo: string) {
  return platform === 'gitlab'
    ? {
        url: `${forgeUrl}/api/v4/projects/${encodeURIComponent(repo)}/merge_requests`,
        body: (title: string, head: string, body: string) => ({
          title,
          source_branch: head,
          target_branch: 'main',
          description: body,
        }),
        link: 'web_url',
      }
    : {
        url: `${forgeUrl}/api/v3/repos/${repo}/pulls`,
        body: (title: string, head: string, body: string) => ({ title, head, base: 'main', body }),
        link: 'html_url',
      };
}

/** Team rules: AGENTS.md on the main branch of the Harness repository. */
function teamRules(platform: Platform, forgeUrl: string, opsUrl: string): string {
  const api = pullApi(platform, forgeUrl, 'acme/<repo>');
  const url = api.url.replace(encodeURIComponent('<repo>'), '<repo>');
  const host = platform === 'gitlab' ? say`GitLab（PR 在这里叫 MR）` : 'GitHub Enterprise';
  return say`# 团队规则（演示）

你是团队在群里共用的助手。群里的人：${PEOPLE.qa}（测试）、${PEOPLE.pm}（产品）、${PEOPLE.dev}（开发）、${PEOPLE.lead}（order-service 负责人）、${PEOPLE.admin}（管理员）。回复要简短，用中文。

## 仓库和系统

- 本群能看的仓库都已经放在工作目录里，互相有调用关系。
- 代码托管是自建的 ${host}，REST API 在 \`${forgeUrl}/api/${platform === 'gitlab' ? 'v4' : 'v3'}\`。
- 运维平台 \`${opsUrl}\` 能查日志：\`curl -sS '${opsUrl}/services/<服务名>/logs?level=error'\`，服务名和仓库同名。

## 怎么做事

- 问原因时：读代码，指出出错的文件和行号，说清为什么，不要改代码、不要推送。
- 要修复并提 PR 时：在 \`fix/<简短说明>\` 分支上改，补一个能抓住这个 bug 的测试，仓库自己的测试全过后推送这个分支，再用 API 开 PR，把返回的 \`${api.link}\` 回帖：
  \`curl -sS -X POST ${url} -H 'content-type: application/json' -d '${JSON.stringify(api.body('…', 'fix/…', '…'))}'\`
- 凭据由网关在请求头里附加，请求里不用带。
- main 受保护，改动都走分支和 PR。
`;
}

/** mock-ops really running, with the mock code platform's certificate. */
class Ops {
  readonly #child: ChildProcess;
  readonly url: string;

  private constructor(child: ChildProcess, port: string) {
    this.#child = child;
    // Why it is written 0.0.0.0 is in src/gateway/relay.ts.
    this.url = `https://0.0.0.0:${port}`;
  }

  static async start(forge: MockForge, token: string): Promise<Ops> {
    const child = spawn(process.execPath, [join(fixture('mock-ops'), 'src/server.ts')], {
      env: {
        OPS_TOKEN: token,
        PORT: '0',
        TLS_CERT: join(forge.dir, 'leaf.crt'),
        TLS_KEY: join(forge.dir, 'leaf.key'),
        NODE_NO_WARNINGS: '1',
      },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    const port = await new Promise<string>((resolve, reject) => {
      child.stdout?.on('data', (b: Buffer) => {
        const m = /port (\d+)/.exec(b.toString());
        if (m) resolve(m[1] as string);
      });
      child.on('exit', (code) => reject(new Error(`mock-ops did not start, exit code ${code}`)));
    });
    return new Ops(child, port);
  }

  stop() {
    this.#child.kill('SIGKILL');
  }
}

export interface Tokens {
  code: string;
  ops: string;
}

export class Stage {
  readonly platform: Platform;
  readonly forge: MockForge;
  readonly ops: Ops;
  readonly #tokens: Tokens;

  private constructor(platform: Platform, forge: MockForge, ops: Ops, tokens: Tokens) {
    this.platform = platform;
    this.forge = forge;
    this.ops = ops;
    this.#tokens = tokens;
  }

  /** dir is an empty directory, deleted by the caller afterwards. */
  static async start(dir: string, tokens: Tokens, platform: Platform = 'github'): Promise<Stage> {
    mkdirSync(join(dir, 'forge'), { recursive: true });
    const forge = new MockForge(join(dir, 'forge'), tokens.code, { seed: fixture('order-service'), kind: platform });
    await forge.start();
    forge.addRepo(PAYMENT, fixture('payment-service'));
    forge.addRepo(OPS_REPO, fixture('mock-ops'));
    for (const r of [REPO, PAYMENT, OPS_REPO]) forge.protectMain(r);
    const ops = await Ops.start(forge, tokens.ops);
    const harness = join(dir, 'harness');
    mkdirSync(harness);
    writeFileSync(join(harness, 'AGENTS.md'), teamRules(platform, forge.url, ops.url));
    forge.addRepo(HARNESS, harness);
    return new Stage(platform, forge, ops, tokens);
  }

  get harnessUrl(): string {
    return `${this.forge.url}/${HARNESS}.git`;
  }

  /**
   * Records the credentials and connects both systems. Must happen before the service starts, because it fetches the
   * Harness repository at the start.
   */
  connect(dataDir: string) {
    writeSecrets(dataDir, { code: this.#tokens.code, harness: this.#tokens.code, ops: this.#tokens.ops });
    const code = accessConfig(this.forge, {
      key: 'code',
      resources: [REPO, OPS_REPO, HARNESS],
      sensitive: [PAYMENT],
    });
    const sample = JSON.parse(readFileSync(join(fixture('mock-ops'), 'access.json'), 'utf8')) as SystemConfig;
    const ops = parseSystem({ ...sample, hosts: [new URL(this.ops.url).host] });
    setupAccess(dataDir, [code, ops], []);
  }

  /**
   * Enables both groups and grants the developer and the owner their permissions. id turns roles and groups into the
   * channel's IDs; by default the terminal, where names are IDs.
   */
  grant(dataDir: string, id: (name: string) => string = (name) => `terminal:${name}`) {
    const { orders, payments } = GROUPS;
    setupAccess(
      dataDir,
      [],
      [
        `admin add ${id(PEOPLE.admin)}`,
        `open ${id(orders)}`,
        `open ${id(payments)}`,
        `grant ${id(payments)} read ${this.platform}/${PAYMENT}`,
        `grant ${id(payments)} read ops/payment-service`,
        `grant ${id(PEOPLE.lead)} own ${this.platform}/${REPO}`,
        ...[REPO, PAYMENT, HARNESS].map((r) => `grant ${id(PEOPLE.dev)} write ${this.platform}/${r}`),
      ],
    );
  }

  async stop() {
    this.ops.stop();
    await this.forge.stop();
  }
}
