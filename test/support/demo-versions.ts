// The Versions page in the web demo: versions and changes are made up, and an update only waits a few seconds and
// downloads nothing.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Branch, type Latest, type Source, type Version, Versions } from '../../src/config/index.ts';
import { say } from './demo-words.ts';

const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
const CHANGES = [
  ['8c41d07', say`群组列表支持按名称筛选`, 3],
  ['b2f9e63', say`任务失败时，卡片上说明可以重试`, 26],
  ['5d0a1c8', say`修复用量页在月初显示为空的问题`, 50],
] as const;
const BRANCHES = [
  ['claude/antigravity', 'e07b3a4', say`接入 Google Antigravity`, 5, 6, 0, 85],
  ['claude/opencli', '91c5d2f', say`内置 OpenCLI，点击安装`, 30, 4, 2, 86],
  ['fix/usage-timezone', '3fa8e10', say`用量按本地时区统计`, 120, 1, 14, undefined],
] as const;
const OLD: Omit<Version, 'version'>[] = [
  { id: '0.1.0-1e59b2e', commit: '1e59b2e', subject: say`话题中可以收发图片和文件`, at: ago(75), installedAt: ago(74) },
  { id: '0.1.0-0786505', commit: '0786505', subject: say`团队共用环境`, at: ago(200), installedAt: ago(170) },
];

class DemoVersions extends Versions {
  put(v: Omit<Version, 'version'>) {
    mkdirSync(join(this.root, 'versions', v.id), { recursive: true });
    writeFileSync(join(this.root, 'versions', v.id, 'version.json'), JSON.stringify({ version: '0.1.0', ...v }));
  }

  /** The demo versions contain no program. */
  override async add(v: Omit<Version, 'installedAt'>) {
    await new Promise((r) => setTimeout(r, 5000));
    this.put({ ...v, installedAt: new Date().toISOString() });
  }
}

export function demoVersions(root: string): { versions: Versions; source: Source } {
  const versions = new DemoVersions(root);
  for (const v of OLD) versions.put(v);
  versions.use((OLD[0] as Version).id);
  const changes = CHANGES.map(([commit, subject, hours]) => ({ commit, subject, at: ago(hours) }));
  const top = changes[0] as Latest;
  const id = `0.1.0-${top.commit}`;
  const source: Source = {
    name: 'https://github.com/milesradford99/team-harness',
    latest: async (now) =>
      now === top.commit
        ? { ...top, id, version: '0.1.0', newer: false, changes: [], total: 0 }
        : { ...top, id, version: '0.1.0', newer: true, changes, total: changes.length },
    branches: async () => {
      await new Promise((r) => setTimeout(r, 800));
      return BRANCHES.map(([name, commit, subject, hours, ahead, behind, pr]): Branch => {
        const about = { commit, subject, at: ago(hours), id: `0.1.0-${commit}`, version: '0.1.0' };
        return { ...about, name, ahead, behind, ...(pr ? { pr, open: true } : {}) };
      });
    },
    take: () => new Promise((r) => setTimeout(r, 1500)),
  };
  return { versions, source };
}
