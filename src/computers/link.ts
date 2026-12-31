// A channel that loses no messages when the network breaks: every message has a number and is kept until the other side
// confirms it; after reconnecting, sending goes on from where the other side got to.
// A short interruption does not affect the programs running on either side. The service and the connector use the same
// file.
import type { Head } from './frames.ts';

export type Put = (head: Head, body?: Uint8Array) => void;

/**
 * At most this much unconfirmed content is kept while disconnected; beyond that the other side is assumed not to come
 * back.
 */
const MAX_WAITING = 256 * 1024 * 1024;

export class Link {
  readonly #on: (head: Head, body: Buffer) => void;
  #put: Put | undefined;
  #out: { n: number; head: Head; body: Uint8Array | undefined }[] = [];
  #waiting = 0;
  #sent = 0;
  /** Up to which message of the other side was received. Told to the other side when connecting. */
  got = 0;

  constructor(on: (head: Head, body: Buffer) => void) {
    this.#on = on;
  }

  /** Connected. peerGot: up to which of my messages the other side has received. */
  attach(put: Put, peerGot: number) {
    this.#put = put;
    this.#confirmed(peerGot);
    for (const { n, head, body } of this.#out) put({ n, d: head }, body);
  }

  detach() {
    this.#put = undefined;
  }

  /** Returns false if too much has piled up; the caller should give up what is going on over this connection. */
  send(head: Head, body?: Uint8Array): boolean {
    const n = ++this.#sent;
    this.#out.push({ n, head, body });
    this.#waiting += body?.length ?? 0;
    this.#put?.({ n, d: head }, body);
    return this.#waiting <= MAX_WAITING;
  }

  receive({ n, ack, d }: Head, body: Buffer) {
    if (typeof ack === 'number') this.#confirmed(ack);
    // What is sent again was already received; a gap cannot happen unless the other side breaks the rules.
    if (typeof n !== 'number' || n !== this.got + 1 || !d || typeof d !== 'object') return;
    this.got = n;
    this.#put?.({ ack: n });
    this.#on(d as Head, body);
  }

  #confirmed(upTo: number) {
    while (this.#out[0] && this.#out[0].n <= upTo) this.#waiting -= this.#out.shift()?.body?.length ?? 0;
  }
}
