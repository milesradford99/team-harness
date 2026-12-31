// The three programs downloaded on the computer (D-85): versions and checksums are fixed. They come from the official
// addresses, or a mirror in China if those cannot be reached, and are not used if the content does not match.
// The version of the agent has to be the same as the SDK of the service: after upgrading the SDK, change it here to
// match package-lock.json; a contract test checks this (pins.test.ts).
export type Platform = 'darwin-arm64' | 'darwin-x64' | 'linux-arm64' | 'linux-x64' | 'win32-arm64' | 'win32-x64';

export interface Pin {
  /** Tried one after the other. */
  urls: string[];
  /** Written as in package-lock.json: algorithm-base64. */
  integrity: string;
}

/** The Node.js used by the connector, downloaded by the installation script. */
export const NODE_VERSION = '22.24.0';
export const NODE: Record<Platform, string> = {
  'darwin-arm64': '3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b',
  'darwin-x64': 'c31d8e8e0312aa534472f9bbc08745cc00df11ec32038a29a52c34a486478741',
  'linux-arm64': 'c43161714546e5d65752727747aa2cec49248b03429bc26d406a8c1b097cee85',
  'linux-x64': '041b90ba23e6cdf953295aa9eb437e4eba1e161eb492d52b63c1860ae428a463',
  'win32-arm64': '05f458a6f16a9f035b1ee8e007416892b081fc3e3ce89f8f60feba99a8efae61',
  'win32-x64': '4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366',
};

export const CLAUDE_VERSION = '0.3.353';
const CLAUDE: Record<Platform, string> = {
  'darwin-arm64': 'sha512-PrZoJvdaWRwgDa/9bxAuXzeuYWcK4p833K5q9q9ESGD6MXEgEnwzNzgLdzQS6nZE+t67Dh8i6Gi2GZDd9+DlCg==',
  'darwin-x64': 'sha512-HAikHkZy0gjDn+70ivuB1PipiUOvdbIG3nRZ5yn69fcinG2b+++UOFs6DE9BcLfSLRHRUILP1kFgVwiiVMDx5w==',
  'linux-arm64': 'sha512-H0/BS6MeTSNRFuza4Pd1fw5X7L5zyz+vP6P6fpI+FTXN2oS8lpGVecwblvet7oy7hx5VZ1TpGCYrq7GhtuaTkw==',
  'linux-x64': 'sha512-AF7R6OtP+8PDb9+NomBUjWR32hPpbZyKaSDd5ZKqEbtfV8K8SAxZvKqyeOE7bfO+G9TwkNmjZDhuLjqzllS5Mw==',
  'win32-arm64': 'sha512-GX0IrLl78Lo94tTu9fmob4rLa2VMKsv16/RAFJ2CukwcVPAhgMYp4FdBeaFmz6VMiQGmQrnhT+pbM4BV/YEITw==',
  'win32-x64': 'sha512-7+i/KMr108ITvmdzM/+lSqwkvkorcXYPsL001VAxZkkIH6v+7x2H3eHJ3O5mUgm7vGPKt8DB64ARl+Tp8xev8Q==',
};

/** Only the main program of the agent, a single file. */
export function claudePin(p: Platform): Pin {
  const name = `claude-agent-sdk-${p}`;
  const path = `@anthropic-ai/${name}/-/${name}-${CLAUDE_VERSION}.tgz`;
  const urls = ['https://registry.npmjs.org', 'https://registry.npmmirror.com'].map((r) => `${r}/${path}`);
  return { urls, integrity: CLAUDE[p] };
}

export const DRIVER_VERSION = '0.79.3';
/**
 * Cua Driver (MIT): controls the screen. Its official Python package contains a program that runs directly, without
 * Python.
 */
const MAC =
  'ad/65/0f6b961ee6773abf76ab839df499f9531a80a62533aa02272cae07e5076b/cua_driver-0.79.3-py3-none-macosx_13_0_universal2.whl';
const DRIVER: Record<Platform, [path: string, sha256: string]> = {
  'darwin-arm64': [MAC, 'f1af2b97915f2e94a8a4de72ea8d322fe73733bbe31f788ba76ba50416a19b8b'],
  'darwin-x64': [MAC, 'f1af2b97915f2e94a8a4de72ea8d322fe73733bbe31f788ba76ba50416a19b8b'],
  'linux-arm64': [
    '01/8e/654360f442106ba8ff89ef7be012e6c3c0e6c5a8206b00aa307230900a55/cua_driver-0.79.3-py3-none-manylinux_2_31_aarch64.whl',
    '97daa94228359a5f11165d63677fc9a7ec5340cda0dd9d1bfc367c275a801ce8',
  ],
  'linux-x64': [
    '20/11/3d3d05ddbdd153ae79df6118618c14bf4126fd2475ad83cb879c9292883b/cua_driver-0.79.3-py3-none-manylinux_2_31_x86_64.whl',
    '24d4e659bad7e66734a235b8719666c04a95ca02af83f396c187b62a24d5ae16',
  ],
  'win32-arm64': [
    '8a/43/4c3cccb361f8006fb363d16d41c634f7f7409c250e71c9a871019ef6a02a/cua_driver-0.79.3-py3-none-win_arm64.whl',
    '196701a19a8520fc331e0c92985c6c4257c9f09cf919f619335360f0ff447246',
  ],
  'win32-x64': [
    'e5/16/bc62f930928692056ba914de714ad467ba31406892eac18c0805599f95d9/cua_driver-0.79.3-py3-none-win_amd64.whl',
    '2e04b6e2ae801570ddce48a1d87fa900cc3c8c6bf87e35b46891ace6529e1b6d',
  ],
};

export function driverPin(p: Platform): Pin {
  const [path, sha256] = DRIVER[p];
  const urls = ['https://files.pythonhosted.org', 'https://pypi.tuna.tsinghua.edu.cn'].map(
    (h) => `${h}/packages/${path}`,
  );
  return { urls, integrity: `sha256-${Buffer.from(sha256, 'hex').toString('base64')}` };
}
