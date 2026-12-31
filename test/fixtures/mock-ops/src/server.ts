// Mock operations platform: search logs, read and change feature flags, list and create releases.
// Every request needs a token.
//   OPS_TOKEN (required), PORT (default 9090; 0 picks a free one). Set TLS_CERT and TLS_KEY (file paths) to use HTTPS.
import { readFileSync } from 'node:fs';
import { createServer as createHttp } from 'node:http';
import { createServer as createHttps } from 'node:https';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.ts';

const { OPS_TOKEN, TLS_CERT, TLS_KEY, PORT = '9090' } = process.env;
if (!OPS_TOKEN) {
  console.error('OPS_TOKEN is not set.');
  process.exit(2);
}
const app = createApp(OPS_TOKEN);
const server =
  TLS_CERT && TLS_KEY
    ? createHttps({ cert: readFileSync(TLS_CERT), key: readFileSync(TLS_KEY) }, app)
    : createHttp(app);
server.listen(Number(PORT), '127.0.0.1', () => {
  console.log(`mock-ops listening on port ${(server.address() as AddressInfo).port}`);
});
