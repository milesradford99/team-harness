// The model relay: accepts only one-time markers from the gateway, adds the key only inside the relay, passes request
// bodies and streams through unchanged, and records usage by owner (INV-05, INV-07, INV-11).
// applyVerdict stands in for how srt carries out the gateway's verdict (removing and adding headers); a pass through a
// real sandbox is in test/scenarios/bug-a.test.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { after, before, describe, it } from 'node:test';
import type { EgressRequest, EgressVerdict } from '../contracts/index.ts';
import {
  createGateway,
  createSystems,
  createUsageLedger,
  Issuers,
  type ModelRelay,
  startModelRelay,
  type UsageLedger,
} from './index.ts';
import { UsageParser } from './usage.ts';

const KEY = 'ark-real-key-value';
const sse = [
  'event: message_start',
  'data: {"type":"message_start","message":{"model":"served-1","usage":{"input_tokens":1200,"output_tokens":1,"cache_read_input_tokens":800,"cache_creation_input_tokens":50}}}',
  '',
  'event: content_block_delta',
  'data: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"好"}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":42}}',
  '',
  '',
].join('\n');

type Seen = { method: string; path: string; headers: IncomingHttpHeaders; sha: string };
const seen: Seen[] = [];
let upstream: Server;
let upstreamUrl = '';
const relays: ModelRelay[] = [];

before(async () => {
  upstream = createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on('data', (c: Buffer) => parts.push(c));
    req.on('end', () => {
      const body = Buffer.concat(parts);
      seen.push({
        method: req.method ?? '',
        path: req.url ?? '',
        headers: req.headers,
        sha: createHash('sha256').update(body).digest('hex'),
      });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      // Written in two chunks: the relay must parse SSE across chunks.
      res.write(sse.slice(0, 100));
      res.end(sse.slice(100));
    });
  });
  await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', r));
  upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}/api/plan`;
});

after(async () => {
  for (const r of relays) await r.close();
  upstream.closeAllConnections();
  await new Promise((r) => upstream.close(r));
});

async function setup(auth: 'x-api-key' | 'bearer' = 'x-api-key', web = true) {
  const db = new DatabaseSync(':memory:');
  const ledger = createUsageLedger(db);
  const relay = await startModelRelay({ ledger, source: () => ({ upstream: upstreamUrl, key: () => KEY, auth }) });
  relays.push(relay);
  const gw = createGateway({
    db,
    systems: createSystems(db),
    issuers: new Issuers(() => undefined),
    authorizer: {
      authorize: () => (web ? { decision: 'allow' } : { decision: 'deny', reason: '' }),
      registered: () => false,
      grounds: () => ({ by: 'test' }),
    },
    relay,
  });
  return { gw, relay, ledger };
}

const egress = (url: string, method = 'POST', headers: Record<string, string> = {}): EgressRequest => ({
  sessionKey: 's1',
  turnId: 7,
  commander: { channel: 'terminal', id: 'bob', name: 'Bob' },
  method,
  url,
  headers,
});

/** How srt carries out a verdict that lets a request through: removeHeaders first, then setHeaders. */
function applyVerdict(headers: Record<string, string>, v: EgressVerdict): Record<string, string> {
  if (v.action !== 'allow') return assert.fail(`should be let through but was refused: ${v.reason}`);
  const out = Object.fromEntries(
    Object.entries(headers).filter(([k]) => !v.removeHeaders?.includes(k.toLowerCase())),
  ) as Record<string, string>;
  for (const [k, val] of v.setHeaders ?? []) out[k] = val;
  return out;
}

const body = JSON.stringify({
  model: 'deepseek-v4.1-flash',
  stream: true,
  messages: [{ role: 'user', content: '你好' }],
});

/**
 * A client in the sandbox sends a model request: judged by the gateway, headers changed by the verdict, then sent to
 * the relay.
 */
async function viaGateway(o: Awaited<ReturnType<typeof setup>>, client: Record<string, string>, send = body) {
  const url = `http://${o.relay.host}/v1/messages?beta=true`;
  const v = await o.gw.decide(egress(url, 'POST', client));
  const headers = applyVerdict({ 'content-type': 'application/json', ...client }, v);
  return { res: await fetch(url, { method: 'POST', headers, body: send }), headers };
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const total = (l: UsageLedger) => l.rows().length;

describe('model relay', () => {
  it('INV-05, INV-07: without a marker from the gateway, the relay refuses everything, forwards nothing and records nothing; forged session headers have no effect', async () => {
    const o = await setup();
    const before = seen.length;
    const tries: Record<string, string>[] = [
      {},
      { 'x-th-relay': 'forged' },
      { 'x-th-session': 's-other', 'x-th-turn': '1' },
    ];
    for (const h of tries) {
      const r = await fetch(`http://${o.relay.host}/v1/messages`, { method: 'POST', headers: h, body });
      assert.equal(r.status, 403);
      assert.match(await r.text(), /仅接受经过 Team Harness 网关的请求/);
    }
    assert.equal(seen.length, before, 'a request without a marker was forwarded upstream');
    assert.equal(total(o.ledger), 0);
  });

  it("INV-05, INV-07: the gateway removes the client's own marker and credential headers and adds its own; the owner comes from the channel, and usage goes to this turn", async () => {
    const o = await setup();
    const { res, headers } = await viaGateway(o, {
      'x-th-relay': 'forged',
      'x-api-key': 'placeholder-not-a-secret',
      'x-claude-code-agent-id': 'agent-1',
    });
    assert.equal(res.status, 200);
    assert.notEqual(headers['x-th-relay'], 'forged');
    assert.equal(headers['x-api-key'], undefined, "the client's own credential header should be removed");
    assert.equal(await res.text(), sse, 'INV-11: a streamed response should pass through unchanged');
    const up = seen.at(-1) as Seen;
    assert.equal(up.path, '/api/plan/v1/messages?beta=true', 'upstream address = configured prefix + original path');
    assert.equal(up.headers['x-api-key'], KEY, 'the relay adds the key');
    assert.equal(up.headers['x-th-relay'], undefined, 'the marker is not forwarded upstream');
    assert.equal(up.sha, sha(body), 'INV-11: the request body should be forwarded unchanged');
    const [row] = o.ledger.rows();
    assert.deepEqual(
      { ...row, ttfbMs: 0, ms: 0 },
      {
        sessionKey: 's1',
        turnId: 7,
        commander: 'terminal:bob',
        agentId: 'agent-1',
        model: 'deepseek-v4.1-flash',
        servedModel: 'served-1',
        path: '/v1/messages',
        status: 200,
        input: 1200,
        output: 42,
        cacheRead: 800,
        cacheCreation: 50,
        ttfbMs: 0,
        ms: 0,
        searches: 0,
      },
    );
  });

  it('INV-07: a marker works only once', async () => {
    const o = await setup();
    const { headers } = await viaGateway(o, {});
    const again = await fetch(`http://${o.relay.host}/v1/messages`, { method: 'POST', headers, body });
    assert.equal(again.status, 403);
    assert.equal(total(o.ledger), 1);
  });

  it('INV-01: the sandbox reaches only the relay, never the upstream; the relay allows only the Messages API; the key goes in as Bearer when configured so', async () => {
    const o = await setup('bearer');
    assert.ok(o.gw.reachableHosts.includes(o.relay.host));
    assert.ok(!o.gw.reachableHosts.some((h) => upstreamUrl.includes(h)));
    const up = await o.gw.decide(egress(`${upstreamUrl}/v1/messages`));
    assert.equal(up.action, 'deny', "the upstream model service is not on the sandbox's allowlist");
    const other = await o.gw.decide(egress(`http://${o.relay.host}/v1/files`));
    assert.match(other.action === 'deny' ? other.reason : '', /仅接受 Messages API/);
    const batch = await o.gw.decide(egress(`http://${o.relay.host}/v1/messages/batches`));
    assert.equal(batch.action, 'deny', 'the batch endpoint can hold more requests, whose usage would be missed');
    await viaGateway(o, {});
    assert.equal(seen.at(-1)?.headers.authorization, `Bearer ${KEY}`);
    assert.equal(seen.at(-1)?.headers['x-api-key'], undefined);
  });
});

describe('a group that can read sensitive resources may not have the provider go online for it (D-62)', () => {
  const ask = JSON.parse(body) as object;
  const tool = (type: string) =>
    JSON.stringify({
      ...ask,
      tools: [
        { name: 'Bash', input_schema: {} },
        { type, name: 'x' },
      ],
    });
  it('web search, opening pages, connecting to MCP and unreadable bodies are not forwarded; ordinary requests pass as usual', async () => {
    const o = await setup('x-api-key', false);
    const before = seen.length;
    const bad = [
      tool('web_search_20250305'),
      tool('web_fetch_20250910'),
      tool('mcp_toolset'),
      JSON.stringify({ ...ask, mcp_servers: [] }),
      '{ 坏的',
    ];
    for (const b of bad) assert.equal((await viaGateway(o, {}, b)).res.status, 403, b);
    assert.equal(seen.length, before);
    assert.equal((await viaGateway(o, {})).res.status, 200);
    const open = await setup();
    assert.equal((await viaGateway(open, {}, tool('web_search_20250305'))).res.status, 200);
  });
});

describe('reading usage from responses', () => {
  it('the web search count comes from usage, or from counting searches in the response when usage does not report it', () => {
    const block =
      'data: {"type":"content_block_start","content_block":{"type":"server_tool_use","name":"web_search"}}\n\n';
    const p = new UsageParser('text/event-stream');
    p.push(block + block);
    assert.equal(p.searches, 2);
    p.push('data: {"type":"message_delta","usage":{"server_tool_use":{"web_search_requests":1}}}\n\n');
    assert.equal(p.searches, 1);
  });

  it('input in message_delta takes precedence when present; a non-streamed response uses the top-level usage in the JSON', () => {
    const p = new UsageParser('text/event-stream; charset=utf-8');
    p.push('data: {"type":"message_start","message":{"usage":{"input_tokens":10,"output_tokens":0}}}\n\n');
    p.push('data: {"type":"message_delta","usage":{"input_tokens":12,"output_tokens":3,"cache_read_input_tokens":4}}');
    p.end();
    assert.deepEqual(p.tokens, { input: 12, output: 3, cacheRead: 4, cacheCreation: 0 });
    const j = new UsageParser('application/json');
    j.push('{"model":"m","usage":{"input_tokens":5,');
    j.push('"output_tokens":6}}');
    j.end();
    assert.deepEqual(j.tokens, { input: 5, output: 6, cacheRead: 0, cacheCreation: 0 });
    assert.equal(j.servedModel, 'm');
  });
});
