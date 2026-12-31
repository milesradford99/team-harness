// What the program outside (this module) and the service in the virtual machine say to each other (D-122): one JSON
// object per line, over the standard input and output of `team-harness outside`, which the program outside starts
// through ssh. Nothing in the virtual machine can connect to the computer by itself.
//
// The program outside does not trust the other side: it can ask for ports to be opened and for an update, say
// whether it has work, and nothing else. It cannot say where an update comes from.

/**
 * Raised when either side would misunderstand the other. `protocol`, `open` and `update` keep their meaning in every
 * version, because during an update the two sides differ for some minutes.
 */
export const PROTOCOL = 1;

/** The admin console in the virtual machine: the only port Lima forwards, to 127.0.0.1 of the computer. */
export const CONSOLE_PORT = 17788;

/** A port to open on an internal address of the computer, forwarded to the same one on 127.0.0.1 inside. */
export interface Open {
  address: string;
  port: number;
}

/** Said by the service whenever it changes, and now and then so that a dead connection is noticed. */
export interface FromService {
  protocol: number;
  open: Open[];
  /** Asks the program outside to update itself, until it gets the answer with the same id. */
  update?: { id: string };
  /** Restarting the virtual machine now would interrupt no task. */
  idle?: boolean;
}

/** In front of the address the browser outside should open, on a line of its own; pass() in main.ts takes it out. */
export const OPEN_MARK = 'TH_OPEN ';

/** Said by the program outside. */
export interface FromHost {
  protocol: number;
  /** The end of an update; changed: false if it was up to date already. */
  updated?: { id: string; changed?: boolean; error?: string };
}

/** Splits a stream into lines; one that never ends is dropped with the rest of the stream. */
export function lines(line: (text: string) => void, tooLong: () => void, most = 64 * 1024) {
  let rest = '';
  return (chunk: Buffer | string) => {
    rest += chunk;
    for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n')) {
      const text = rest.slice(0, at);
      rest = rest.slice(at + 1);
      if (text.trim()) line(text);
    }
    if (rest.length > most) {
      rest = '';
      tooLong();
    }
  };
}
