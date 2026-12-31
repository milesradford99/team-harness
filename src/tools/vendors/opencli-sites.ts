// Which sites of OpenCLI are open (D-93). The first half needs neither browser nor login, with commands listed in
// opencli-lock.ts; the second half opens in the browser, with commands listed one by one here.
// hosts are the addresses the commands really connect to; OpenCLI does not give them, so they must be checked by hand.
// After adding a site, run npm run test:real:opencli.

import { tr } from '../../lang/index.ts';
import type { Site } from './builtin.ts';

const site = (label: string, hosts: string, check: string): Site => ({
  label,
  hosts: hosts.split(' '),
  check: check.split(' '),
});

/**
 * Opened in the browser: the commands do not go online themselves, everything happens in a page of host. Verifying the
 * connection uses the check of the first login.
 */
const web = (
  label: string,
  host: string,
  check: string,
  ...logins: [url: string, check: string, label?: string, commands?: string][]
) => ({
  ...{ label, hosts: [], check: check.split(' '), browser: host.split(' ') },
  logins: logins.map(([url, c, name, commands]) => ({
    url,
    check: c.split(' '),
    ...(name ? { label: name } : {}),
    ...(commands ? { commands: commands.split(' ') } : {}),
  })),
});

const EASTMONEY = ['np-anotice-stock', 'push2', 'datacenter-web', 'push2his', 'np-listapi'];

export const SITES: Record<string, Site> = {
  eastmoney: site(tr`East Money`, EASTMONEY.map((h) => `${h}.eastmoney.com`).join(' '), 'eastmoney quote 600519'),
  sinafinance: site(
    tr`Sina Finance`,
    'app.cj.sina.com.cn feed.mix.sina.com.cn suggest3.sinajs.cn hq.sinajs.cn',
    'sinafinance news',
  ),
  ths: site(tr`10jqka trending stocks`, 'dq.10jqka.com.cn eq.10jqka.com.cn', 'ths hot-rank'),
  '36kr': site(tr`36Kr`, 'www.36kr.com 36kr.com', '36kr news'),
  toutiao: site(tr`Toutiao`, 'www.toutiao.com', 'toutiao hot'),
  12306: site('12306', 'kyfw.12306.cn', '12306 stations 北京'),
  autohome: site(tr`Autohome`, 'www.autohome.com.cn k.autohome.com.cn', 'autohome brand 比亚迪'),
  juejin: site(tr`Juejin`, 'api.juejin.cn', 'juejin hot'),
  nowcoder: site(tr`Nowcoder`, 'www.nowcoder.com gw-c.nowcoder.com', 'nowcoder hot'),
  v2ex: site('V2EX', 'www.v2ex.com', 'v2ex hot'),
  google: site(
    tr`Google News and Trends`,
    'www.google.com news.google.com suggestqueries.google.com trends.google.com',
    'google news',
  ),
  bbc: site(tr`BBC News`, 'feeds.bbci.co.uk', 'bbc news'),
  bloomberg: site(tr`Bloomberg News`, 'feeds.bloomberg.com www.bloomberg.com', 'bloomberg main'),
  hackernews: site('Hacker News', 'hacker-news.firebaseio.com hn.algolia.com', 'hackernews top'),
  producthunt: site('Product Hunt', 'www.producthunt.com', 'producthunt today'),
  'github-trending': site(tr`GitHub Trending`, 'github.com', 'github-trending repos'),
  stackoverflow: site('Stack Overflow', 'api.stackexchange.com', 'stackoverflow hot'),
  arxiv: site(tr`arXiv papers`, 'export.arxiv.org arxiv.org', 'arxiv search transformer'),
  wikipedia: site(tr`Wikipedia`, 'en.wikipedia.org zh.wikipedia.org', 'wikipedia search Beijing'),
  coingecko: site(tr`CoinGecko coin prices`, 'api.coingecko.com', 'coingecko top'),
  steam: site('Steam', 'store.steampowered.com', 'steam top-sellers'),
  weixin: web(tr`WeChat article search`, 'sogou.com', 'weixin search 人工智能', [
    // Sogou needs no login but may ask for a captcha.
    'https://www.sogou.com/iweixin?tab=weixin_vertical&s_from=result_up&query=%E4%BA%BA%E5%B7%A5%E6%99%BA%E8%83%BD',
    'weixin search 人工智能',
  ]),
  bilibili: web(tr`Bilibili`, 'bilibili.com', 'bilibili hot', [
    'https://passport.bilibili.com/login',
    'bilibili whoami',
  ]),
  weibo: web(tr`Weibo`, 'weibo.com', 'weibo hot', ['https://weibo.com/login', 'weibo whoami']),
  xueqiu: web(tr`Xueqiu`, 'xueqiu.com', 'xueqiu hot-stock', ['https://xueqiu.com/', 'xueqiu whoami']),
  xiaohongshu: web(
    tr`Xiaohongshu`,
    'xiaohongshu.com',
    'xiaohongshu search 咖啡',
    ['https://www.xiaohongshu.com/explore', 'xiaohongshu search 咖啡'],
    [
      'https://creator.xiaohongshu.com/login',
      'xiaohongshu whoami',
      tr`Xiaohongshu Creator Center (publishing notes)`,
      'publish publish-video delete-note whoami',
    ],
  ),
  douyin: web(
    tr`Douyin`,
    'douyin.com',
    'douyin search 咖啡',
    ['https://www.douyin.com/search/%E5%92%96%E5%95%A1', 'douyin search 咖啡'],
    [
      'https://creator.douyin.com/',
      'douyin whoami',
      tr`Douyin Creator Center (publishing works)`,
      'publish publish-images publish-article delete hashtag location whoami',
    ],
  ),
  zhihu: web(tr`Zhihu`, 'zhihu.com', 'zhihu whoami', ['https://www.zhihu.com/signin', 'zhihu whoami']),
  twitter: web(tr`X (Twitter)`, 'x.com twitter.com', 'twitter whoami', [
    'https://x.com/i/flow/login',
    'twitter whoami',
  ]),
  reddit: web('Reddit', 'reddit.com', 'reddit hot', ['https://www.reddit.com/login', 'reddit whoami']),
  youtube: web('YouTube', 'youtube.com accounts.google.com', 'youtube search AI', [
    'https://accounts.google.com/ServiceLogin?service=youtube',
    'youtube whoami',
  ]),
};

/**
 * Commands in the browser: reads run directly, writes are approved each time. New ones in later versions do not open by
 * themselves; add them here after looking at them.
 * Not open: private messages, notifications, history, favorites and other content of the account itself, automatic
 * login, and downloads that produce files.
 */
export const BROWSER_COMMANDS: Record<string, { read: string; write: string }> = {
  weixin: { read: 'search', write: '' },
  bilibili: {
    read: 'comments danmaku hot ranking search subtitle summary user-info user-videos video whoami',
    write: 'comment follow unfollow',
  },
  weibo: { read: 'comments hot post search user user-posts whoami', write: 'publish delete' },
  xueqiu: { read: 'comments earnings-date hot hot-stock kline search stock whoami', write: '' },
  xiaohongshu: {
    read: 'comments live-comments note search suggest user user-info whoami',
    write: 'comment comment-delete follow unfollow publish publish-video delete-note',
  },
  douyin: {
    read: 'comments detail hashtag location mix search user-videos whoami',
    write: 'publish publish-images publish-article delete',
  },
  zhihu: {
    read: 'answer-comments answer-detail hot pins question search user user-answers user-articles whoami',
    write: 'answer comment favorite follow like',
  },
  twitter: {
    read: 'article followers following likes list-members list-tweets profile search thread trending tweets whoami',
    write: 'delete follow like post post-thread quote reply retweet unfollow unlike unretweet',
  },
  reddit: {
    read: 'frontpage hot popular read search subreddit subreddit-info user user-comments user-posts whoami',
    write: 'comment reply subscribe upvote',
  },
  youtube: {
    read: 'channel channel-videos comments playlist search transcript video whoami',
    write: 'comment like subscribe unlike unsubscribe',
  },
};
