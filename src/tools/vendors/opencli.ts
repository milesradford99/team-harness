// OpenCLI: one command line to look up public information on many websites (D-93). Most need no account; Bilibili,
// Xiaohongshu and others open in the browser, where an admin logs in from the admin console.

import { tr } from '../../lang/index.ts';
import { builtin, program } from './builtin.ts';
import { PACKAGES, READS } from './opencli-lock.ts';
import { BROWSER_COMMANDS, SITES } from './opencli-sites.ts';

/**
 * Officially it is only published on npm: it and each dependency are fixed here, and npm install does not run on the
 * machine, so its install scripts do not run either.
 */
const all = PACKAGES.map(([path, sha256]) => ({ url: `https://registry.npmjs.org/${path}`, sha256, bin: 'package' }));

const listed = (all: [site: string, names: string][]) =>
  all.flatMap(([site, names]) =>
    names
      .split(' ')
      .filter(Boolean)
      .map((n) => `${site} ${n}`),
  );
const inBrowser = Object.entries(BROWSER_COMMANDS);

export const opencli = builtin({
  category: 'public',
  vendor: 'OpenCLI',
  about: tr`Looks up public information such as market data, news, trending lists, trains and papers; after signing in, also Xiaohongshu, Douyin, Bilibili, Zhihu, X, Reddit, YouTube and other websites.`,
  start: {
    name: 'opencli',
    description: tr`Public information: market data, news, trending lists, trains`,
    resources: 'eastmoney sinafinance 36kr toutiao 12306 google hackernews',
  },
  prepare: [
    tr`Most sites need no account. After clicking "Save and verify", the service downloads a program of about 4 MB and makes one query on the first site.`,
    tr`WeChat article search, Bilibili, Weibo, Xueqiu, Xiaohongshu, Douyin, Zhihu, X, Reddit and YouTube need the browser component (a download of about 210 MB, Linux only). After saving, install it and sign in under "Website logins" on the tool's page; if a network line is set up, the browser automatically uses its proxy for websites outside China.`,
    tr`The program is updated together with Team Harness and needs no separate upgrade.`,
  ],
  caution: tr`These are not official APIs of the websites; commands may stop working when a website changes, until an update arrives. The platform limits how often websites with a login are used, which does not rule out restrictions on the account; make sure the terms of the websites allow your use. Xiaohongshu has announced that accounts whose publishing and interaction are left to AI will be restricted or banned.`,
  program: program('../builtin/opencli.ts'),
  fields: [],
  resources: { label: tr`Open sites`, example: 'eastmoney 36kr 12306' },
  sites: SITES,
  check: SITES.eastmoney?.check ?? [],
  cli: {
    command: 'opencli',
    download: { 'linux-x64': all, 'linux-arm64': all },
    read: listed([...Object.entries(READS), ...inBrowser.map(([s, c]) => [s, c.read] satisfies [string, string])]),
    write: listed(inBrowser.map(([s, c]) => [s, c.write])),
    // Parameters that switch the browser profile or record the run into a file.
    refuse: ['--profile', '--trace'],
    closed: true,
  },
  // Uploading a video takes minutes; queries stop by themselves after 60 seconds.
  timeout: 300,
});
