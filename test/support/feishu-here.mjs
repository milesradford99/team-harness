// Loaded first with --import: sends every request for Feishu's official addresses to the local mock (TH_TEST_FEISHU).
// Used when testing the one-click creation of an app.
import { defaultHttpInstance } from '@larksuiteoapi/node-sdk';

const to = process.env.TH_TEST_FEISHU;
if (to) {
  const real = globalThis.fetch;
  globalThis.fetch = (url, init) =>
    real(typeof url === 'string' ? url.replace(/^https:\/\/open\.feishu\.cn/, to) : url, init);
  defaultHttpInstance.interceptors.request.use((c) => {
    c.url = c.url?.replace(/^https:\/\/(accounts|open)\.(feishu\.cn|larksuite\.com)/, to);
    if (c.baseURL) c.baseURL = c.baseURL.replace(/^https:\/\/open\.feishu\.cn/, to);
    return c;
  });
}
