// The end that pretends to be the model when capturing prompts (D-84): only listens on this machine and records the
// first complete request from the agent, without answering or forwarding, so it uses no quota.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

/** One request to the model. The providers' formats differ; all are converted to Anthropic's. */
export interface Ask {
  system?: string | { text?: string }[];
  tools?: { name: string; description?: string; input_schema?: unknown }[];
  messages: { role: string; content: string | { text?: string }[] }[];
}

interface Gemini {
  request?: Gemini;
  contents?: { role?: string; parts: { text?: string }[] }[];
  systemInstruction?: { parts: { text?: string }[] };
  tools?: { functionDeclarations?: { name: string; description?: string; parameters?: unknown }[] }[];
}

/**
 * In the instructions of a custom agent, Antigravity turns the section "# Title" into <Title>…</Title>; turned back so
 * it matches what we wrote.
 */
const plain = (text = '') =>
  text.replace(/^<(\/?)(System Prompt|auto memory|[^<>/\n]*[\u4e00-\u9fff][^<>/\n]*)>$/gm, (_, end, title) =>
    end ? '' : `# ${title}`,
  );

function fromGemini(whole: Gemini): Ask {
  const { contents = [], systemInstruction, tools = [] } = whole.request ?? whole;
  return {
    system: (systemInstruction?.parts ?? []).map((p) => ({ text: plain(p.text) })),
    tools: tools.flatMap((t) =>
      (t.functionDeclarations ?? []).map(({ parameters, ...d }) => ({ ...d, input_schema: parameters })),
    ),
    messages: contents.map((c) => ({ role: c.role ?? 'user', content: c.parts })),
  };
}

/**
 * Only the one with tools is the real request; making a title, probing the connection and counting tokens do not count.
 */
function readAsk(path: string, body: string): Ask | undefined {
  if (!/\/messages(\?|$)|enerateContent/.test(path)) return undefined;
  const json = JSON.parse(body) as Ask & Gemini;
  const ask = path.includes('enerateContent') ? fromGemini(json) : json;
  return ask.tools?.length ? ask : undefined;
}

export interface Receiver {
  url: string;
  /** The first complete request. */
  first: Promise<Ask>;
  close(): void;
}

export async function openReceiver(): Promise<Receiver> {
  const { promise: first, resolve } = Promise.withResolvers<Ask>();
  const server = createServer(async (req, res) => {
    let body = '';
    try {
      for await (const part of req.setEncoding('utf8')) body += part;
      const ask = req.method === 'POST' ? readAsk(req.url ?? '', body) : undefined;
      // No answer: it stops once it has it, as an answer would make the agent go on.
      if (ask) return resolve(ask);
    } catch {}
    // One with a full address uses it as a proxy and is not forwarded; nobody accepts tunnels (CONNECT), so Node closes
    // them.
    res.writeHead(req.url?.startsWith('/') ? 200 : 403, { 'content-type': 'application/json' }).end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    first,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
