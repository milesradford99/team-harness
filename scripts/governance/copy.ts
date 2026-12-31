// Wording: in text people see, product names and terms only use the word chosen under "称呼" in docs/style.md, in both
// languages. The tone is up to the author and is not checked, nor are comments and tests.
import { read, walk } from './lib.ts';
import { withoutComments } from './source.ts';

type Rule = [bad: RegExp, instead: string];

/** Words not used, and what to write. */
const CHINESE: Rule[] = [
  [/团队大脑|大脑/, '产品写 Team Harness，进程写“服务”，飞书里写“机器人”'],
  [/钥匙/, '凭据，或具体名称（API Key、访问令牌、私钥）'],
  [/团队仓库|harness 仓库/, 'Harness 仓库'],
  [/原版模式/, '直连模式'],
  [/[已未没]开通|开通了|开通[群大]/, '启用'],
  [/不同意|没有同意|等人同意/, '批准、拒绝、待审批'],
  [/接手/, '接管'],
];

const ENGLISH: Rule[] = [
  [/(?<!src\/)\bbrain\b(?!\.db)/i, 'service, or bot in Feishu'],
  [/\b(?:team repository|harness repo(?:sitory)?)\b/, 'Harness repository'],
  [/\b(?:native|raw|original) mode\b/i, 'direct mode'],
  [/\bdeclin(?:e|es|ed|ing)\b/i, 'reject'],
  // Logging in to the machine itself is something else.
  [/\blog(?:ged|ging)? in\b(?! to this| to the| remotely)/i, 'sign in'],
  [/\bDMs?\b|\bdirect messages?\b/i, 'private message, private chat'],
  [/\b(?:admin panel|admin page|management console|dashboard)\b/i, 'admin console'],
  [/\b(?:approval|permission) tickets?\b/i, 'approval request'],
  [/\b(?:cron job|timed task|recurring task)s?\b/i, 'scheduled task'],
  [/\b(?:cancelled|cancelling|behaviour|colour|authoris\w+|organis\w+|recognis\w+)\b/i, 'the American spelling'],
  [/[“”‘’]/, 'straight quotes'],
];

export function checkCopy(fail: (msg: string) => void) {
  const look = (f: string, line: number, text: string, rules: Rule[]) => {
    for (const [bad, instead] of rules) {
      const hit = bad.exec(text);
      if (hit) fail(`${f}:${line} uses "${hit[0]}"; write ${instead} (docs/style.md)`);
    }
  };
  for (const f of walk(['.git', 'node_modules', 'dist'])) {
    const table = /^src\/lang\/zh\/.+\.json$/.test(f);
    const code = /^src\/.+\.ts$/.test(f) && !f.endsWith('.test.ts');
    if (
      !table &&
      !code &&
      !/^(README(\.zh-CN)?\.md|SECURITY\.md|CONTRIBUTING\.md|docs\/(design|evidence)\.en\.md|install\.sh|docs\/guides\/.+\.md)$/.test(
        f,
      )
    )
      continue;
    const lines = (code ? withoutComments(read(f)) : read(f)).split('\n');
    lines.forEach((line, i) => {
      const [, english, chinese] = (table && /^\s*("(?:[^"\\]|\\.)*"): (".*"),?$/.exec(line)) || [];
      if (english && chinese) {
        look(f, i + 1, english, ENGLISH);
        look(f, i + 1, chinese, CHINESE);
      } else if (/[\u4e00-\u9fff]/.test(line)) look(f, i + 1, line, CHINESE);
      // English in the code is checked where the tables list it.
      else if (!code) look(f, i + 1, line, ENGLISH);
    });
  }
}
