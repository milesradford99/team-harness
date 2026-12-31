// How messages are separated in a stream of bytes: 4 bytes for the length of the head, 4 for the length of the body,
// the head as JSON, the body. The service and the connector use the same file, and so does the entry in bubblewrap,
// which cannot see the translations: that is why the errors here are not translated.
export type Head = Record<string, unknown>;

const MAX_HEAD = 256 * 1024;
/** Large content is cut into pieces of this size, so other messages can go in between. */
const PIECE = 256 * 1024;
const NONE = Buffer.alloc(0);

export function encode(head: Head, body: Uint8Array = NONE): Buffer {
  const text = Buffer.from(JSON.stringify(head));
  const size = Buffer.alloc(8);
  size.writeUInt32BE(text.length, 0);
  size.writeUInt32BE(body.length, 4);
  return Buffer.concat([size, text, body]);
}

export function* pieces(data: Uint8Array): Generator<Uint8Array> {
  for (let at = 0; at < data.length; at += PIECE) yield data.subarray(at, at + PIECE);
}

/**
 * Feed it whatever arrives, and it hands out each message once complete. The other side may break the rules: throws if
 * a message is over the limit or not JSON, and the caller disconnects.
 */
export class FrameReader {
  readonly #on: (head: Head, body: Buffer) => void;
  #have: Buffer[] = [];
  #size = 0;

  constructor(on: (head: Head, body: Buffer) => void) {
    this.#on = on;
  }

  push(chunk: Buffer) {
    this.#have.push(chunk);
    this.#size += chunk.length;
    while (this.#size >= 8) {
      const all = this.#have.length === 1 ? (this.#have[0] as Buffer) : Buffer.concat(this.#have);
      this.#have = [all];
      const [head, body] = [all.readUInt32BE(0), all.readUInt32BE(4)];
      if (head > MAX_HEAD || body > PIECE) throw new Error('The message is over the size limit');
      const end = 8 + head + body;
      if (all.length < end) return;
      this.#have = [all.subarray(end)];
      this.#size = all.length - end;
      const parsed: unknown = JSON.parse(all.toString('utf8', 8, 8 + head));
      if (!parsed || typeof parsed !== 'object') throw new Error('The message is not valid');
      this.#on(parsed as Head, Buffer.from(all.subarray(8 + head, end)));
    }
  }
}
