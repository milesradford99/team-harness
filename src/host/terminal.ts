// What a command in the virtual machine prints, on its way to this terminal.
import { CONSOLE_PORT, OPEN_MARK } from './protocol.ts';

/** The other side is not trusted: anything else could be a file or a program of this computer. */
const CONSOLE = `http://127.0.0.1:${CONSOLE_PORT}/`;

/** Shows everything except the line with the address to open, which can only be the admin console. */
export function takeOut(show: (text: string) => void, open: (url: string) => void) {
  let rest = '';
  return (chunk: Buffer | string) => {
    rest += chunk;
    const parts = rest.split(/(?<=\n)/);
    // The end of a line that may still become the one to take out is kept back; anything else, such as a question, is
    // shown at once.
    rest = '';
    for (const [n, text] of parts.entries()) {
      if (text.startsWith(OPEN_MARK) && text.endsWith('\n')) {
        const url = text.slice(OPEN_MARK.length).trim();
        if (url.startsWith(CONSOLE)) open(url);
      } else if (
        n === parts.length - 1 &&
        !text.endsWith('\n') &&
        (text.startsWith(OPEN_MARK) || OPEN_MARK.startsWith(text))
      )
        rest = text;
      else show(text);
    }
  };
}
