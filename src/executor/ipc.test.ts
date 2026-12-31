// INV-01: refuse to start when the sandbox configuration contains srt credential masks.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { credentialMaskingIn } from './ipc.ts';

const ok = {
  network: {
    allowedDomains: [],
    deniedDomains: [],
    refuseOpaqueTunnels: true,
    requireHostMatch: true,
    tlsTerminate: {},
  },
  filesystem: { denyRead: [], allowRead: [], allowWrite: [], denyWrite: [] },
};

it('INV-01: refuses to start when the configuration contains an srt mask (credentials)', () => {
  assert.equal(credentialMaskingIn(ok), undefined);
  assert.match(
    credentialMaskingIn({ ...ok, credentials: { envVars: [{ name: 'GH_TOKEN', mode: 'mask' }] } }) ?? '',
    /credentials/,
  );
  assert.match(
    credentialMaskingIn({ ...ok, network: { ...ok.network, credentials: {} } }) ?? '',
    /network\.credentials/,
  );
  assert.match(credentialMaskingIn({ ...ok, somethingElse: {} }) ?? '', /未知项/);
});
