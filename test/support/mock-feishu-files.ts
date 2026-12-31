// Attachments of messages in the Feishu mock: keeps their content and serves it like the "get resource files in a
// message" API; accepts uploaded images and files.
import type { ServerResponse } from 'node:http';

/** The attachment's content; a number refuses the download with that error code. */
export type FileData = Buffer | number;

/** The message has no such attachment. */
const NOT_IN_MESSAGE = 234003;

export class MockFeishuFiles {
  readonly #data = new Map<string, FileData>();
  readonly #names = new Map<string, string>();
  /** Refuse uploads with this error code; 'image' refuses only images. */
  readonly refuse = new Map<string, number>();

  /** Records an attachment and returns its key. */
  keep(kind: 'img' | 'file', data: FileData): string {
    const key = `${kind}_v3_${this.#data.size + 1}`;
    this.#data.set(key, data);
    return key;
  }

  async upload(kind: string, body: Buffer, type: string) {
    const code = this.refuse.get(kind);
    if (code) return { code, msg: 'refused' };
    const form = await new Response(new Uint8Array(body), { headers: { 'content-type': type } }).formData();
    // The SDK sends files without a filename, which standard parsing turns into text.
    const file = form.get(kind) as File | string;
    const data = typeof file === 'string' ? Buffer.from(file) : Buffer.from(await file.arrayBuffer());
    if (!data.length || !form.get(kind === 'image' ? 'image_type' : 'file_type'))
      return { code: 234001, msg: 'invalid' };
    const key = this.keep(kind === 'image' ? 'img' : 'file', data);
    this.#names.set(key, String(form.get('file_name') ?? ''));
    return { code: 0, data: { [`${kind}_key`]: key } };
  }

  /** Files in these messages from the bot; images have no name. */
  sent(messages: { sender: { sender_type: string }; msg_type: string; body: { content: string } }[]) {
    return messages
      .filter((m) => m.sender.sender_type === 'app' && ['image', 'file'].includes(m.msg_type))
      .map((m) => {
        const v = JSON.parse(m.body.content) as { image_key?: string; file_key?: string };
        const key = v.image_key ?? v.file_key ?? '';
        return { type: m.msg_type, name: this.#names.get(key) ?? '', data: String(this.#data.get(key)) };
      });
  }

  /**
   * content is the content of that message: like Feishu, an attachment is given only through the message that has it.
   */
  serve(res: ServerResponse, content: string | undefined, key: string) {
    const data = content?.includes(`"${key}"`) ? this.#data.get(key) : undefined;
    if (Buffer.isBuffer(data)) {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      return void res.end(data);
    }
    res.writeHead(400, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ code: data ?? NOT_IN_MESSAGE, msg: 'resource not available' }));
  }
}
