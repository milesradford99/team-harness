// For checks: sends a minimal request straight to the upstream model service (costs a token or two). See
// check-system.ts for connected systems.
import { crc32, deflateSync } from 'node:zlib';
import { tr } from '../lang/index.ts';
import { LineError } from './line.ts';
import { plainSend, type Send } from './line-send.ts';
import { type ModelAuth, modelAuthHeader } from './relay.ts';

const TIMEOUT_MS = 30_000;

export interface ModelService {
  url: string;
  name: string;
  auth: ModelAuth;
  key: string | undefined;
  /**
   * If a thinking effort is set, it is added to the request the way the agent writes it, so an unsupported one shows at
   * once (D-104).
   */
  thinking?: Record<string, unknown> | undefined;
  /** Sent through the network line when it is on (D-77). */
  send?: Send | undefined;
}

type Asked = Pick<ModelService, 'url' | 'auth' | 'key' | 'send'>;

function headersFor({ auth, key }: Asked): Headers {
  const headers = new Headers({ 'content-type': 'application/json', 'anthropic-version': '2023-06-01' });
  if (key) headers.set(...modelAuthHeader(auth, key));
  return headers;
}

function ask(m: ModelService, max_tokens: number, content: unknown, more = {}): Promise<Response> {
  return (m.send ?? plainSend)(`${m.url.replace(/\/+$/, '')}/v1/messages`, {
    method: 'POST',
    headers: headersFor(m),
    body: Buffer.from(JSON.stringify({ model: m.name, max_tokens, messages: [{ role: 'user', content }], ...more })),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
}

/** The model service could not be reached at all; without a reason, how such a message begins. */
export const unreachable = (url: string, why = '') => tr`Cannot connect to ${url}: ${why}`;

/** Returns undefined if all is well, the reason otherwise. */
export async function pingModel(m: ModelService): Promise<string | undefined> {
  try {
    const r = await ask(m, 1, 'hi', m.thinking);
    if (r.ok) return undefined;
    return tr`The model service returned ${r.status}: ${(await r.text()).slice(0, 300)}`;
  } catch (e) {
    if (e instanceof LineError) return e.message;
    const { message, cause } = e as Error & { cause?: Error };
    return unreachable(m.url, cause?.message || message);
  }
}

/** The provider does not allow listing models. */
export class RefusedError extends Error {}

interface Listed {
  id: string;
  name: string;
}

/**
 * The models the provider lists for this key, without using tokens. Returns an empty list if there is no such API.
 * Listing and asking may accept different authorization headers: Volcano Ark accepts both for asking but only
 * `Authorization` for listing (tested with a fake key on 2026-12-25), so when refused it asks again with the other one.
 * For Anthropic it is `/v1/models`; DeepSeek's list is not under its Anthropic-compatible address but at `/models` one
 * level up, in the same format.
 */
export async function listModels(m: Asked): Promise<Listed[]> {
  const url = m.url.replace(/\/+$/, '');
  const above = url.replace(/\/anthropic$/, '');
  for (const at of [`${url}/v1/models?limit=1000`, ...(above === url ? [] : [`${above}/models`])]) {
    const get = async (auth: ModelAuth) => {
      const headers = headersFor({ ...m, auth });
      const r = await (m.send ?? plainSend)(at, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      return { r, text: await r.text() };
    };
    let { r, text } = await get(m.auth);
    if (r.status === 401 || r.status === 403) {
      const again = await get(m.auth === 'bearer' ? 'x-api-key' : 'bearer');
      if (again.r.ok) ({ r, text } = again);
    }
    if (r.status === 401 || r.status === 403) throw new RefusedError(tr`The model service returned ${r.status}`);
    const found = r.ok ? listed(text) : [];
    if (found.length) return found;
  }
  return [];
}

function listed(text: string): Listed[] {
  try {
    const { data } = JSON.parse(text) as { data?: { id?: unknown; display_name?: unknown }[] };
    return (Array.isArray(data) ? data : []).flatMap(({ id, display_name: name }) =>
      typeof id === 'string' ? [{ id, name: typeof name === 'string' && name !== id ? tr`${name} (${id})` : id }] : [],
    );
  } catch {
    return [];
  }
}

const COLORS = { red: [220, 0, 0], green: [0, 160, 0], blue: [0, 0, 220], yellow: [250, 220, 0], black: [0, 0, 0] };
type Color = keyof typeof COLORS;

/** A 128×64 PNG whose left and right halves have different colors. */
function twoColors(left: Color, right: Color): string {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const [size, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
    size.writeUInt32BE(data.length);
    sum.writeUInt32BE(crc32(body));
    return Buffer.concat([size, body, sum]);
  };
  const header = Buffer.from([0, 0, 0, 128, 0, 0, 0, 64, 8, 2, 0, 0, 0]);
  const half = (c: Color) => Array.from({ length: 64 }, () => COLORS[c]).flat();
  const row = [0, ...half(left), ...half(right)];
  const pixels = deflateSync(Buffer.from(Array.from({ length: 64 }, () => row).flat()));
  const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const parts = [magic, chunk('IHDR', header), chunk('IDAT', pixels), chunk('IEND', Buffer.alloc(0))];
  return Buffer.concat(parts).toString('base64');
}

/**
 * Whether the model can see images: gives it an image with two colors and asks which they are (costs a few hundred
 * tokens).
 * Checking that the request succeeds is not enough: some services accept images and do not say they were ignored.
 * Returns undefined when it cannot be decided, for example because of rate limits or a failed connection.
 */
export async function seesImages(m: ModelService): Promise<boolean | undefined> {
  const names = Object.keys(COLORS) as Color[];
  const left = names[Math.floor(Math.random() * names.length)] as Color;
  const others = names.filter((n) => n !== left);
  const right = others[Math.floor(Math.random() * others.length)] as Color;
  const source = { type: 'base64', media_type: 'image/png', data: twoColors(left, right) };
  const text = `The image has two halves. Reply with the color of the left half, then the right half, choosing from: ${names.join(', ')}. Reply with the two words only.`;
  try {
    // For models that think first, the thinking counts towards the limit too.
    const r = await ask(m, 1024, [
      { type: 'image', source },
      { type: 'text', text },
    ]);
    if (!r.ok) return r.status === 429 || r.status >= 500 ? undefined : false;
    const { content } = (await r.json()) as { content: { type: string; text?: string }[] };
    const said = content.map((b) => b.text ?? '').join(' ');
    return new RegExp(`^\\W*${left}\\W+${right}\\W*$`, 'i').test(said);
  } catch {
    return undefined;
  }
}
