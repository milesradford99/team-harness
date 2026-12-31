// Pairing: shows whose account it is going to connect to; once confirmed it generates a certificate for this computer,
// hands it to the service, shows the 6-digit number and waits for the confirmation in Feishu.
import { Agent, request } from 'node:https';
import { hostname } from 'node:os';
import { createInterface } from 'node:readline/promises';
import { tr } from '../../lang/index.ts';
import { certify, keyPin, pairingNumber } from '../certificate.ts';
import { type Pairing, savePairing } from './home.ts';

const SYSTEMS: Record<string, string> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

/**
 * The certificate has no authority; only the fingerprint of the public key is checked, as curl does in the installation
 * command. Nothing is sent if it does not match.
 */
function ask(url: string, pin: string, method: string, body = ''): Promise<{ status: number; text: string }> {
  return new Promise((done, failed) => {
    // An agent of its own: does not use the proxy set on the computer, as the service is on the internal network.
    const agent = new Agent({ rejectUnauthorized: false });
    const req = request(url, { method, agent, headers: { 'content-length': Buffer.byteLength(body) } }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (s: string) => {
        text += s;
      });
      res.on('end', () => done({ status: res.statusCode ?? 0, text }));
      res.on('error', failed);
    });
    req.on('error', failed);
    req.on('socket', (socket) => {
      const tls = socket as import('node:tls').TLSSocket;
      tls.on('secureConnect', () => {
        const cert = tls.getPeerX509Certificate();
        if (!cert || `sha256//${keyPin(cert.toString())}` !== pin)
          return req.destroy(new Error(tr`The identity of the service could not be verified`));
        req.end(body);
      });
    });
  });
}

export async function pair(url: string, pin: string): Promise<Pairing | undefined> {
  const invite = await ask(`${url}/invite`, pin, 'GET');
  if (invite.status !== 200) {
    console.log(tr`This command is no longer valid. Go back to Feishu and get a new one.`);
    return undefined;
  }
  const { owner, host, port, cert } = JSON.parse(invite.text) as Record<string, string>;
  console.log(tr`\nThis computer is about to be connected to the Feishu account of ${owner}.`);
  console.log(
    tr`Once connected, ${owner} can have agents run commands, read and write files and control the screen from Feishu, as your user on this computer.`,
  );
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const said = await rl.question(tr`Type y and press Enter to continue, or just press Enter to cancel: `);
  rl.close();
  if (!/^y(es)?$/i.test(said.trim())) {
    console.log(tr`Canceled.`);
    return undefined;
  }
  const mine = certify(hostname());
  const code = url.split('/').pop() ?? '';
  const number = pairingNumber(code, cert as string, mine.cert);
  console.log(
    tr`\nNumber to compare: ${number.slice(0, 3)} ${number.slice(3)}\nMake sure Feishu shows the same number, then click "Confirm the pairing" there.`,
  );
  const name = hostname().replace(/\.local$/, '');
  const body = JSON.stringify({ cert: mine.cert, name, system: SYSTEMS[process.platform] });
  const { status } = await ask(`${url}/pair`, pin, 'POST', body);
  if (status !== 200) {
    console.log(
      status === 403
        ? tr`The pairing was rejected.`
        : tr`The pairing was not completed: it timed out or is no longer valid. Go back to Feishu and get a new command.`,
    );
    return undefined;
  }
  const paired: Pairing = {
    ...mine,
    host: host as string,
    port: Number(port),
    server: cert as string,
    owner: owner as string,
  };
  savePairing(paired);
  console.log(tr`Paired.\n`);
  return paired;
}
