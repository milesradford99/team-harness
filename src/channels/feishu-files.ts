// Attachments in Feishu messages (D-74): finds out which ones a message has and downloads them only when needed;
// uploads files and posts them to a thread.
// API: https://open.feishu.cn/document/server-docs/im-v1/message/get-2 , covered by the existing permission to read
// messages.
// Feishu does not offer downloads for stickers, folders, or anything inside a merged forward, so those do not count as
// attachments; the text has a placeholder for them.
import { createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Attachment, ThreadRef } from '../contracts/index.ts';
import { tr } from '../lang/index.ts';
import type { FeishuApi } from './feishu-api.ts';
import { FeishuApiError } from './feishu-http.ts';
import type { FeishuPlaces } from './feishu-places.ts';

type Node = { tag?: string; image_key?: string; file_key?: string; file_name?: string };

/** The app does not have the permission for this API. */
const NO_SCOPE = 99991672;

/** The failures whose reason we know, worded for people in the thread. */
const REASONS: Record<number, string> = {
  230110: tr`the message was withdrawn`,
  234009: tr`Feishu does not support downloads in external groups`,
  234037: tr`the file is larger than Feishu allows to download`,
  234038: tr`the message is confidential, or the group has leak prevention turned on`,
  [NO_SCOPE]: tr`the Feishu app is missing the permission im:resource; ask an admin to add it`,
};

/**
 * The API only needs the message id and the key and type of the resource, all kept in ref. Video and audio are
 * downloaded as files.
 */
function one(messageId: string, kind: string, n: Node): Attachment | undefined {
  if (kind === 'image' || kind === 'img') {
    return n.image_key ? { ref: `${messageId}/image/${n.image_key}`, kind: 'image' } : undefined;
  }
  if (!['file', 'audio', 'media'].includes(kind) || !n.file_key) return undefined;
  const name = n.file_name ?? { audio: tr`audio.opus`, media: tr`video.mp4` }[kind];
  return { ref: `${messageId}/file/${n.file_key}`, kind: 'file', ...(name ? { name } : {}) };
}

/** The attachments of a message: images, files, audio and video, and images and videos in rich text. */
export function attachmentsOf(messageId: string, msgType: string, content: string): Attachment[] {
  let v: Node & { content?: Node[][]; zh_cn?: { content?: Node[][] } };
  try {
    v = JSON.parse(content);
  } catch {
    return [];
  }
  const nodes = msgType === 'post' ? (v.content ?? v.zh_cn?.content ?? []).flat() : [v];
  return nodes
    .map((n) => one(messageId, msgType === 'post' ? (n.tag ?? '') : msgType, n))
    .filter((a) => a !== undefined);
}

/** Saves to a file, counting as it arrives and stopping at the limit. */
export async function download(
  api: FeishuApi,
  a: Attachment,
  to: string,
  { maxBytes, signal }: { maxBytes: number; signal: AbortSignal },
  log: (msg: string) => void,
) {
  const [messageId = '', type, key = ''] = a.ref.split('/');
  let size = 0;
  let tooBig = false;
  const count = new Transform({
    transform(chunk: Buffer, _enc, done) {
      size += chunk.length;
      tooBig = size > maxBytes;
      done(tooBig ? new Error('too big') : null, chunk);
    },
  });
  try {
    const body = await api.resource(messageId, key, type === 'image' ? 'image' : 'file', signal);
    await pipeline(body, count, createWriteStream(to), { signal });
  } catch (e) {
    if (tooBig) throw new Error(tr`larger than the limit of ${Math.floor(maxBytes / 1024 / 1024)} MB`);
    log(tr`Cannot download the attachment: ${(e as Error).message}`);
    throw new Error((e instanceof FeishuApiError && REASONS[e.code]) || tr`cannot be downloaded from Feishu`);
  }
}

/**
 * Images that can be shown directly, and the size Feishu accepts. Everything else, and anything too large, is sent as a
 * file.
 */
const IMAGE = /\.(png|jpe?g|webp|gif|bmp|ico|tiff?|heic)$/i;
const MAX_IMAGE = 10 * 1024 * 1024;
/** Document types Feishu recognizes and can preview directly; the rest are ordinary files. */
const DOC = /\.(pdf|doc|xls|ppt)x?$/i;

/**
 * Uploads and returns the message to send. If Feishu rejects an image (resolution too high, bad content), sends it as a
 * file instead.
 */
async function uploaded(api: FeishuApi, name: string, data: Buffer): Promise<[type: string, content: object]> {
  if (IMAGE.test(name) && data.length <= MAX_IMAGE) {
    try {
      return ['image', { image_key: await api.upload('image', { image_type: 'message' }, data) }];
    } catch (e) {
      if (!(e instanceof FeishuApiError) || e.transient || e.code === NO_SCOPE) throw e;
    }
  }
  const type = DOC.exec(name)?.[1]?.toLowerCase() ?? 'stream';
  return ['file', { file_key: await api.upload('file', { file_type: type, file_name: name }, data) }];
}

/** Posts a file to a thread. */
export async function sendFile(
  { api, places, log }: { api: FeishuApi; places: FeishuPlaces; log: (msg: string) => void },
  to: ThreadRef,
  name: string,
  data: Buffer,
) {
  try {
    const [type, content] = await uploaded(api, name, data);
    await places.post(to, type, JSON.stringify(content));
  } catch (e) {
    log(tr`Cannot send the file: ${(e as Error).message}`);
    throw new Error((e instanceof FeishuApiError && REASONS[e.code]) || tr`cannot be sent to Feishu`);
  }
}
