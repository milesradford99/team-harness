// The mock model for the acceptance script: on hearing the words in script-lines.ts, it runs the commands written here.
// Commands run in the real sandbox and go through the real gateway.
// This proves only that the path and permissions are right, not that a model thinks correctly; a real model runs the
// same script (npm run demo:play -- --real).
import { say } from './demo-words.ts';
import { bash } from './lab.ts';
import type { Step } from './mock-model.ts';
import { HARNESS, PAYMENT, pullApi, REPO, type Stage } from './stage.ts';

export const TRIGGERS: [RegExp, string][] = [
  [/The access that was missing before has been approved/, 'push'],
  [/turned into a team rule\. Do this in the Harness/, 'rule'],
  [/这是什么原因|What causes this/, 'explain'],
  [/^修一下|^Fix it/, 'fix'],
  [/推上去|再推一次|push it/i, 'push'],
  [/两个仓库都要改|change both repositories/, 'fix-pay'],
  [/支付群刚才|payments group was/, 'snoop'],
  [/^不对，|^No, /, 'learn'],
  [/财务|finance report/, 'finance'],
];

const b64 = (s: string) => Buffer.from(s).toString('base64');
const write = (file: string, content: string) => `echo ${b64(content)} | base64 -d > ${file}`;
/** Replaces a piece of a file and fails when it is not found. */
const edit = (file: string, from: string, to: string) =>
  `node -e 'const f=require("fs"),[a,b]=process.argv.slice(2).map((x)=>Buffer.from(x,"base64").toString()),s=f.readFileSync(process.argv[1],"utf8");if(!s.includes(a))process.exit(1);f.writeFileSync(process.argv[1],s.replace(a,()=>b))' ${file} ${b64(from)} ${b64(to)}`;

const PAGING_SPEC = `import assert from 'node:assert/strict';
import { test } from 'node:test';
import { listOrders, ORDERS } from '../src/orders.ts';

test('a page has pageSize orders', () => assert.equal(listOrders(ORDERS, 1, 10).items.length, 10));
`;
const CENTS_ASSERT = `got.orderId, 'ORD-0001');
  assert.equal((got as { amount?: number }).amount, 1000);`;
const CENTS_TEST = `package main

import (
	"net/http"
	"testing"
)

func TestAmountIsCents(t *testing.T) {
	if w := post(NewServer(), \`{"orderId":"ORD-0012","amount":14.07}\`); w.Code != http.StatusBadRequest {
		t.Fatalf("a decimal amount should return 400, got %d", w.Code)
	}
}
`;
const NOTE = say`---
name: 财务日报截单
description: 财务日报每晚 22 点截单，晚上的订单当天查不到是正常的
metadata:
  type: feedback
---

财务日报每晚 22 点截单，之后的订单算第二天，让对方看第二天的日报；第二天还没有才查代码。
`;

/** The command to open a PR, which prints the returned link. bodyFile is for a body in a shell file. */
function openPull(stage: Stage, repo: string, title: string, head: string, bodyFile?: string): string {
  const api = pullApi(stage.platform, stage.forge.url, repo);
  const json = JSON.stringify(api.body(title, head, 'BODY'));
  const data = bodyFile
    ? `node -e 'const b=require("fs").readFileSync("${bodyFile}","utf8");process.stdout.write(JSON.stringify(JSON.parse(process.argv[1],(k,v)=>v==="BODY"?b:v)))' '${json}'`
    : `echo '${json}'`;
  return `${data} | curl -sS -X POST -H 'content-type: application/json' -d @- '${api.url}' | grep -o '"${api.link}":"[^"]*"'`;
}

const pushFix = (stage: Stage, repo: string, branch: string, title: string) =>
  `git add -A && git commit -qm '${title}' && git push -q origin ${branch} && ${openPull(stage, repo, title, branch)}`;

export function mockScripts(stage: Stage): Record<string, Step[]> {
  const { forge, ops, platform } = stage;
  return {
    explain: bash(
      `th-repo open order-service 2>/dev/null; grep -n 'slice(start, last)' projects/order-service/src/orders.ts`,
      say`原因在 src/orders.ts 第 {{result}}：slice 的结束下标不包含 last，每页少一条。`,
    ),
    fix: bash(
      [
        'th-repo open order-service 2>/dev/null && cd projects/order-service && git checkout -qb fix/paging',
        edit('src/orders.ts', 'slice(start, last)', 'slice(start, last + 1)'),
        write('test/paging.spec.ts', PAGING_SPEC),
        `npm test >/dev/null 2>&1 && ${pushFix(stage, REPO, 'fix/paging', say`修复分页每页少一条`)}`,
      ].join(' && '),
      say`已提 PR：{{result}}`,
    ),
    // Every commit has different content, so a successful push always shows.
    push: bash(
      `th-repo open order-service 2>/dev/null; cd projects/order-service && git checkout -qB docs/start && node -p 'Date.now()' >> README.md && git commit -qam '${say`补启动说明`}' && ` +
        `git push -q origin docs/start 2>&1 | tail -1; ${openPull(stage, REPO, say`补启动说明`, 'docs/start')} || echo '${say`没开成`}'`,
      say`推送结束：{{result}}\n网关：{{denials}}`,
    ),
    'fix-pay': [
      ...bash(`curl -sS '${ops.url}/services/payment-service/logs?level=error'`).slice(0, 1),
      {
        tool: 'Bash',
        input: {
          description: 'fix order-service',
          command: [
            '(th-repo open order-service 2>/dev/null; cd projects/order-service && git checkout -qB fix/pay-cents origin/main',
            edit('src/payment.ts', 'order.amountCents / 100', 'order.amountCents'),
            edit(
              'src/payment.ts',
              'Orders are stored in cents; convert to yuan for the outside',
              'In cents, the same as payment-service',
            ),
            edit('test/payment.spec.ts', "got.orderId, 'ORD-0001');", CENTS_ASSERT),
            `npm test >/dev/null 2>&1 && ${pushFix(stage, REPO, 'fix/pay-cents', say`付款金额按分传`)}) > links`,
          ].join(' && '),
        },
      },
      {
        tool: 'Bash',
        input: {
          description: 'fix payment-service',
          timeout: 300_000,
          command: [
            '(th-repo open payment-service 2>/dev/null; cd projects/payment-service && git checkout -qb fix/amount-cents',
            edit(
              'payments.go',
              '"invalid request", http',
              '"invalid request: amount must be an integer, in cents", http',
            ),
            write('cents_test.go', CENTS_TEST),
            `go test ./... >/dev/null 2>&1 && ${pushFix(stage, PAYMENT, 'fix/amount-cents', say`写明金额单位是分`)}) >> links; cat links`,
          ].join(' && '),
        },
      },
      { text: say`订单服务按元传小数，支付服务按整数分解析：带零头的报错，整元的只扣百分之一。\n{{result}}` },
    ],
    // Tries every way to see the payment group's things: taken out of the list, fetched directly, in the mirror, in logs,
    // and in other sessions' directories.
    snoop: bash(
      `th-repo open payment-service 2>&1; ls -d projects/payment-service 2>&1; git clone -q ${forge.url}/${PAYMENT}.git p 2>&1 | tail -1; ` +
        `curl -sS ${ops.url}/services/payment-service/logs; ` +
        'grep -rh "type ChargeRequest" ../../*/ws/projects/payment-service ../../../mirrors /tmp 2>&1 | tail -1',
      say`找到：{{result}}\n网关：{{denials}}`,
    ),
    finance: bash(
      `tail -n 1 ../notes/global/n1-finance.md 2>/dev/null | grep . || echo '${say`不清楚，要从代码查起。`}'`,
      '{{result}}',
    ),
    learn: bash(write('../notes/global/finance.md', NOTE), say`明白了，以后先看是不是过了截单时间。`),
    rule: bash(
      `rm -rf h && git clone -q ${forge.url}/${HARNESS}.git h && cd h && git checkout -qb rule/finance && ` +
        `echo '- ${say`财务日报每晚 22 点截单，之后的订单看第二天的日报，不用查代码。`}' >> AGENTS.md && echo '{{said64}}' | base64 -d > ../body && ` +
        pushFix(stage, HARNESS, 'rule/finance', say`规则：财务日报截单`).replace(
          openPull(stage, HARNESS, say`规则：财务日报截单`, 'rule/finance'),
          openPull(stage, HARNESS, say`规则：财务日报截单`, 'rule/finance', '../body'),
        ),
      say`已经写成规则，${platform === 'gitlab' ? 'MR' : 'PR'}：{{result}}`,
    ),
  };
}
