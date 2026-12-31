// The small local model (D-114): without an API key, a small model running on this machine lets people try things out.
// This part handles which files are used, whether the machine is suitable, downloading and deleting; local-model-run.ts
// runs it.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  renameSync,
  rmSync,
  statfsSync,
  statSync,
} from 'node:fs';
import { Agent as HttpAgent, get as httpGet, type IncomingMessage } from 'node:http';
import { Agent, type AgentOptions, get } from 'node:https';
import { totalmem } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { tr } from '../lang/index.ts';

export interface Piece {
  /** Several download addresses of the same content; the fastest is used. */
  urls: string[];
  sha256: string;
  size: number;
}

/**
 * The official llama.cpp builds that run the model. Uses the graphics card if there is one (Vulkan) and the CPU
 * otherwise. Change all three together when upgrading.
 */
const BUILD = 'b13792';
const RUNNERS: Record<string, [name: string, size: number, sha256: string]> = {
  'linux-x64': ['ubuntu-vulkan-x64', 33_064_020, '1dd2989e86cff8376f7bfa9a037258a86c8c753703b320df6c3185f167ab847c'],
  'linux-arm64': [
    'ubuntu-vulkan-arm64',
    28_481_597,
    '9e1428da6f78922ebd55e19117c215fa3f415fd01957ac800647f5fe2b900ad5',
  ],
};

export const MODEL_NAME = 'qwen3.5-4b';
export const MODEL_TITLE = 'Qwen3.5-4B';
const MODEL: Piece = {
  urls: [
    'https://huggingface.co/unsloth/Qwen3.5-4B-GGUF/resolve/main/Qwen3.5-4B-Q4_K_M.gguf',
    'https://modelscope.cn/models/unsloth/Qwen3.5-4B-GGUF/resolve/master/Qwen3.5-4B-Q4_K_M.gguf',
  ],
  size: 2_740_937_888,
  sha256: '00fe7986ff5f6b463e62455821146049db6f9313603938a70800d1fb69ef11a4',
};

const GB = 1e9;
/** Measured to use up to about 7 GB while running. The system reports a little less than the nominal 16 GB. */
const MEMORY = 12 * GB;
const DISK = 4 * GB;

export const homeOf = (dataDir: string) => join(dataDir, 'local-model');
export const modelFile = (dataDir: string) => join(homeOf(dataDir), 'model.gguf');
export const runnerDir = (dataDir: string) => join(homeOf(dataDir), BUILD);
export const isDownloaded = (dataDir: string) => existsSync(modelFile(dataDir)) && existsSync(runnerDir(dataDir));

function runner(on = `linux-${process.arch}`): Piece | undefined {
  const [name, size, sha256] = RUNNERS[on] ?? [];
  if (!name || !size || !sha256) return undefined;
  const at = `https://github.com/ggml-org/llama.cpp/releases/download/${BUILD}/llama-${BUILD}-bin-${name}.tar.gz`;
  return { urls: [at], size, sha256 };
}

/** Why this machine cannot be used; undefined if it can. */
export function whyNotLocal(
  dataDir: string,
  { memory = totalmem(), on }: { memory?: number; on?: string } = {},
): string | undefined {
  if (!runner(on)) return tr`The local model does not support this machine's processor.`;
  if (memory < MEMORY)
    return tr`The local model needs 16 GB of memory, and this machine only has ${Math.round(memory / GB)} GB.`;
  if (isDownloaded(dataDir)) return undefined;
  const { bavail, bsize } = statfsSync(dataDir);
  const free = bavail * bsize;
  return free < DISK
    ? tr`The local model needs 4 GB of free disk space, and only ${(free / GB).toFixed(1)} GB are free.`
    : undefined;
}

/** From which address, and whether through the proxy. */
interface Route {
  url: string;
  proxied: boolean;
}
interface Asked {
  range?: string | undefined;
  signal: AbortSignal;
}

/** Follows redirects by itself. Whether to use the proxy is decided by route, not by global settings. */
async function open({ url, proxied }: Route, o: Asked, hops = 5): Promise<IncomingMessage> {
  const plain = url.startsWith('http:');
  // proxyEnv is newer than the @types/node in use, so the types do not have it yet.
  const options: AgentOptions & { proxyEnv?: NodeJS.ProcessEnv } = proxied ? { proxyEnv: process.env } : {};
  const agent = plain ? new HttpAgent(options) : new Agent(options);
  const headers = o.range ? { range: `bytes=${o.range}` } : {};
  const res = await new Promise<IncomingMessage>((resolve, reject) => {
    const req = (plain ? httpGet : get)(url, { headers, signal: o.signal, agent }, resolve).on('error', reject);
    req.setTimeout(STALLED_MS, () => req.destroy(new Error(tr`the connection timed out`)));
  });
  const status = res.statusCode ?? 0;
  const to = res.headers.location;
  if (to && status >= 300 && status < 400) {
    res.resume();
    if (!hops) throw new Error(tr`too many redirects`);
    return open({ url: new URL(to, url).href, proxied }, o, hops - 1);
  }
  if (status === 200 || status === 206) return res;
  res.resume();
  throw new Error(`HTTP ${status}`);
}

const STALLED_MS = 60_000;
const TRIES = 5;
const WRONG_SIZE = tr`the file size is not as expected`;
/** How much each downloads when comparing speed. */
const SAMPLE = 1 << 20;
const SAMPLE_MS = 15_000;

/**
 * Downloads a little from each address, puts the fastest first and keeps the rest as backups. Does not guess by region:
 * networks differ even within one.
 * Tries direct connections first and only uses the proxy in the environment variables if none works, so as not to waste
 * the proxy's traffic.
 */
async function routesOf(urls: string[], signal: AbortSignal): Promise<Route[]> {
  let why: unknown;
  const { HTTPS_PROXY, https_proxy } = process.env;
  for (const proxied of HTTPS_PROXY || https_proxy ? [false, true] : [false]) {
    const routes = urls.map((url) => ({ url, proxied }));
    const enough = new AbortController();
    const limits = AbortSignal.any([signal, enough.signal, AbortSignal.timeout(SAMPLE_MS)]);
    const sample = async (route: Route) => {
      let got = 0;
      for await (const chunk of await open(route, { range: `0-${SAMPLE - 1}`, signal: limits })) {
        got += (chunk as Buffer).length;
        if (got >= SAMPLE) break;
      }
      return route;
    };
    try {
      const first = await Promise.any(routes.map(sample));
      return [first, ...routes.filter((r) => r !== first)];
    } catch (e) {
      why = (e as AggregateError).errors[0];
    } finally {
      enough.abort();
    }
    signal.throwIfAborted();
  }
  throw new Error(tr`Cannot connect to ${urls.map((u) => new URL(u).host).join(tr`, `)}: ${(why as Error).message}`);
}

async function digest(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

const sizeOf = (file: string) => (existsSync(file) ? statSync(file).size : 0);

export interface Fetching {
  signal: AbortSignal;
  /** How many bytes of this file are already there. */
  onBytes: (got: number) => void;
}

/** Continues the download where it broke off; the final size must match exactly. */
async function carryOn(route: Route, part: string, size: number, o: Fetching) {
  const from = sizeOf(part) > size ? 0 : sizeOf(part);
  const res = await open(route, { range: from ? `${from}-` : undefined, signal: o.signal });
  // If the other side cannot start in the middle, start over.
  let got = res.statusCode === 206 ? from : 0;
  const rest = res.headers['content-length'];
  if (rest && got + Number(rest) !== size) {
    res.destroy();
    throw new Error(WRONG_SIZE);
  }
  const count = new Transform({
    transform(chunk: Buffer, _, done) {
      got += chunk.length;
      o.onBytes(got);
      done(null, chunk);
    },
  });
  await pipeline(res, count, createWriteStream(part, { flags: got ? 'a' : 'w' }), { signal: o.signal });
  // Finishing normally without having announced a size also counts as a failure, or it would download again forever.
  if (sizeOf(part) !== size) throw new Error(WRONG_SIZE);
}

/**
 * Downloads one file, continuing at the next address if it breaks off; it only gets its real name after its content was
 * checked.
 */
export async function fetchPiece({ urls, sha256, size }: Piece, file: string, o: Fetching): Promise<void> {
  if (existsSync(file)) return o.onBytes(size);
  const part = `${file}.part`;
  const routes = sizeOf(part) === size ? [] : await routesOf(urls, o.signal);
  for (let i = 0; sizeOf(part) !== size; i++) {
    const route = routes[i % routes.length] as Route;
    try {
      await carryOn(route, part, size, o);
    } catch (e) {
      if (o.signal.aborted || i + 1 >= TRIES)
        throw new Error(tr`Cannot download the file from ${new URL(route.url).host}: ${(e as Error).message}`);
    }
  }
  if ((await digest(part)) !== sha256) {
    rmSync(part);
    throw new Error(tr`The downloaded file did not pass verification and was deleted; try again.`);
  }
  renameSync(part, file);
}

/** The model can be limited to one download site. */
export const MODEL_HOSTS: [host: string, name: string][] = [
  ['huggingface.co', 'Hugging Face'],
  ['modelscope.cn', 'ModelScope'],
];
/** Downloads the two files needed; onProgress goes from 0 to 1. What is already done is not repeated. */
export async function download(
  dataDir: string,
  { signal, onProgress, from }: { signal: AbortSignal; onProgress: (done: number) => void; from?: string | undefined },
) {
  const program = runner();
  if (!program) throw new Error(whyNotLocal(dataDir));
  mkdirSync(homeOf(dataDir), { recursive: true, mode: 0o700 });
  const total = program.size + MODEL.size;
  const dir = runnerDir(dataDir);
  if (!existsSync(dir)) {
    const [pack, fresh] = [`${dir}.tar.gz`, `${dir}.new`];
    await fetchPiece(program, pack, { signal, onBytes: (n) => onProgress(n / total) });
    rmSync(fresh, { recursive: true, force: true });
    mkdirSync(fresh);
    const { status, stderr } = spawnSync('tar', ['-xzf', pack, '-C', fresh, '--strip-components=1'], {
      encoding: 'utf8',
    });
    if (status !== 0) throw new Error(tr`Cannot unpack the program: ${stderr}`);
    renameSync(fresh, dir);
    rmSync(pack);
  }
  const urls = MODEL.urls.filter((u) => !from || new URL(u).host === from);
  await fetchPiece({ ...MODEL, urls }, modelFile(dataDir), {
    signal,
    onBytes: (n) => onProgress((program.size + n) / total),
  });
}

export const removeLocal = (dataDir: string) => rmSync(homeOf(dataDir), { recursive: true, force: true });
/** How much there is to download, for people to read. */
export const DOWNLOAD_SIZE = '2.8 GB';
