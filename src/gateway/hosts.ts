// Lists of hosts: those never touched, the built-in public development sites, and what counts as a public domain. None
// of them get credentials (D-60).

/**
 * Hosts the sandbox must never touch: cloud metadata addresses, which give out the cloud credentials of this machine.
 * They cannot be connected in the settings,
 * and requests to them are refused outright.
 */
const NEVER_HOSTS = [
  '169.254.169.254', // AWS, Azure, GCP, Tencent Cloud, Huawei Cloud and others
  'fd00:ec2::254', // AWS IPv6
  '100.100.100.200', // Alibaba Cloud
  'metadata.google.internal',
  'metadata.tencentyun.com',
];

/** Whether host falls into NEVER_HOSTS (ignoring the port). */
export function isNeverHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  return NEVER_HOSTS.includes(h);
}

/**
 * A host in the connection settings: `git.corp` (443 and 80) or `10.0.0.5:8443` (only that port). host is a lowercase
 * host name.
 */
export function hostMatches(pattern: string, host: string, port: number): boolean {
  const m = /^(.*?)(?::(\d+))?$/.exec(pattern.toLowerCase());
  const name = m?.[1] ?? '';
  const p = m?.[2];
  if (p ? Number(p) !== port : port !== 443 && port !== 80) return false;
  return host === name;
}

/**
 * Websites outside the list must be public domains: dotted names whose last segment starts with a letter. IPs and
 * single names (localhost, short internal names) do not count.
 */
export const isPublicName = (host: string) => /^(?:[a-z0-9_-]+\.)+[a-z][a-z0-9-]*$/i.test(host);

/**
 * Built-in public development sites: package registries and their mirrors, Linux package sources, language toolchains,
 * public code hosting and common documentation sites.
 * Every group can read them without credentials, including groups that can read sensitive repositories and therefore
 * cannot read other websites.
 */
export const PUBLIC_DEV = [
  // npm
  'registry.npmjs.org',
  'registry.yarnpkg.com',
  'registry.npmmirror.com',
  'cdn.npmmirror.com',
  'npmmirror.com',
  // Python
  'pypi.org',
  'files.pythonhosted.org',
  'pypi.tuna.tsinghua.edu.cn',
  // Go
  'proxy.golang.org',
  'sum.golang.org',
  'goproxy.cn',
  'goproxy.io',
  // Java
  'repo.maven.apache.org',
  'repo1.maven.org',
  'maven.aliyun.com',
  'plugins.gradle.org',
  'services.gradle.org',
  'downloads.gradle.org',
  // Rust
  'crates.io',
  'index.crates.io',
  'static.crates.io',
  'static.rust-lang.org',
  'sh.rustup.rs',
  'rsproxy.cn',
  // Ruby, PHP, .NET
  'rubygems.org',
  'index.rubygems.org',
  'gems.ruby-china.com',
  'repo.packagist.org',
  'packagist.org',
  'api.nuget.org',
  // General mirrors in China
  'mirrors.tuna.tsinghua.edu.cn',
  'mirrors.aliyun.com',
  'mirrors.cloud.tencent.com',
  'repo.huaweicloud.com',
  // Linux package sources and language toolchains
  'deb.debian.org',
  'security.debian.org',
  'archive.ubuntu.com',
  'security.ubuntu.com',
  'ports.ubuntu.com',
  'dl-cdn.alpinelinux.org',
  'nodejs.org',
  'go.dev',
  'dl.google.com',
  'www.python.org',
  // Code hosting
  'github.com',
  'api.github.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com', // Downloads of release assets redirect here
  'gitlab.com',
  'gitee.com',
  'bitbucket.org',
  // Documentation sites
  'developer.mozilla.org',
  'docs.python.org',
  'pkg.go.dev',
  'docs.rs',
  'www.typescriptlang.org',
  'learn.microsoft.com',
  'stackoverflow.com',
  'docs.github.com',
  'docs.gitlab.com',
];

export const isPublicDev = (url: URL) => PUBLIC_DEV.includes(url.hostname) && !url.port;
