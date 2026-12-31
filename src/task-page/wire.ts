// Messages between the service and the process at the port: length, number and status with 4 bytes each, then the
// content. Number 0 is about the process itself, any other number is one request.
// The service has to be prepared for that process being taken over, so the receiving side decides how long a message
// can be and throws if it is longer. That process cannot see the translations,
// which is why the error here is not translated.

const HEAD = 12;

export interface DoorSetup {
  host: string;
  port: number;
  /** Path → type and content. */
  files: Record<string, { type: string; body: string; tag: string }>;
}

/**
 * Against someone filling up the memory with content. Text typed on a phone has at most tens of thousands of characters
 * of 3 bytes each; beyond this the page says the content is too long.
 */
export const MAX_POST = 256 * 1024;

export function pack(i: number, status: number, body: Uint8Array = new Uint8Array()): Buffer {
  const head = Buffer.alloc(HEAD);
  head.writeUInt32BE(body.length, 0);
  head.writeUInt32BE(i, 4);
  head.writeUInt32BE(status, 8);
  return Buffer.concat([head, body]);
}

export class Unpacker {
  readonly #max: number;
  readonly #take: (i: number, status: number, body: Buffer) => void;
  #rest: Buffer[] = [];
  #size = 0;

  constructor(max: number, take: (i: number, status: number, body: Buffer) => void) {
    this.#max = max;
    this.#take = take;
  }

  push(bytes: Buffer) {
    this.#rest.push(bytes);
    this.#size += bytes.length;
    while (this.#size >= HEAD) {
      // Long content arrives in many parts; until it is complete only the beginning is looked at, instead of joining it
      // again and again.
      if ((this.#rest[0] as Buffer).length < HEAD) this.#rest = [Buffer.concat(this.#rest)];
      const n = (this.#rest[0] as Buffer).readUInt32BE(0);
      if (n > this.#max) throw new Error(`A message has ${n} bytes, more than ${this.#max}`);
      if (this.#size < HEAD + n) return;
      const all = Buffer.concat(this.#rest);
      const rest = all.subarray(HEAD + n);
      this.#rest = rest.length ? [rest] : [];
      this.#size = rest.length;
      this.#take(all.readUInt32BE(4), all.readUInt32BE(8), all.subarray(HEAD, HEAD + n));
    }
  }
}
