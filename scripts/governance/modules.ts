// Dependencies between modules: every directory in src/ is a module, and this table is the only source for what
// may depend on what.
// Changing it changes the contract between modules, which the maintainer decides ("决策权限" in AGENTS.md).
//
// Rules:
// 1. Business modules do not import each other. They work through the interfaces in contracts, and only brain (the
//    composition root) connects them.
//    Every module may use the language of the interface (lang), which depends on no module itself (D-123).
// 2. Another module is only imported through its index.ts, never through its internal files.
// 3. Third-party packages and a few built-in modules with side effects are limited to the modules listed. Only
//    executor touches the Agent SDK and srt, for example,
//    so replacing the executor leaves the others alone; only modules that hold data open SQLite.
// 4. Scenario tests in test/ treat the system as a black box and may import the index.ts of any module. Unit tests
//    live next to the code of their module (*.test.ts).
// 5. contracts only has types and no code that runs: a contract is an agreement both sides can see, not someone's
//    implementation.
// 6. A branch that changes contracts or this table has to add a row to the register of decisions that names the
//    maintainer ("决策权限" in AGENTS.md),
//    so that agreements between modules do not change quietly.
// 7. The CLAUDE.md of each module has a map of its files: one line for every code file except tests, saying what
//    it is for. A new file that is missing there fails,
// and so does an entry without a file. It makes you think about where code belongs before adding it, instead of
//    appending to the nearest large file.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join, normalize, relative } from 'node:path';
import { changedSince, git, mergeBase, ROOT, walk } from './lib.ts';

type ModuleRule = {
  /** Which modules (their index.ts) may be imported. '*' means all. */
  deps: string[] | '*';
  /** Which restricted packages may be imported. */
  packages: string[];
  /** The document the CLAUDE.md of this directory should point to. */
  doc: string;
};

const MODULES: Record<string, ModuleRule> = {
  contracts: { deps: [], packages: [], doc: 'docs/architecture/README.md' },
  lang: { deps: [], packages: [], doc: 'docs/modules/lang.md' },
  // The official Feishu SDK for Node: events and card callbacks over a persistent connection, and calls to the
  // open platform (D-51).
  channels: { deps: ['contracts', 'lang'], packages: ['@larksuiteoapi/node-sdk'], doc: 'docs/modules/channels.md' },
  // croner: when a scheduled task runs next (D-101).
  session: { deps: ['contracts', 'lang'], packages: ['node:sqlite', 'croner'], doc: 'docs/modules/session.md' },
  executor: {
    deps: ['contracts', 'lang'],
    // zod: describes parameters when tools are registered with the Agent SDK (D-70). ws: the tool process
    // connects to its own browser tab (D-93).
    packages: ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/sandbox-runtime', 'node:child_process', 'ws', 'zod'],
    doc: 'docs/modules/executor.md',
  },
  // node:sqlite: connection settings, outgoing requests, usage. child_process: starts the forwarding process
  // without network access (D-77).
  gateway: {
    deps: ['contracts', 'lang'],
    packages: ['node:sqlite', 'node:child_process'],
    doc: 'docs/modules/gateway.md',
  },
  // node:sqlite: relations and approval requests (D-55).
  policy: { deps: ['contracts', 'lang'], packages: ['node:sqlite'], doc: 'docs/modules/policy.md' },
  // node:sqlite: enabled tools and their calls. The other packages are only used in the tool process, not in the
  // service:
  // connecting to databases, sending HTTP through the proxy, talking to existing MCP servers (D-79). zod checks
  // tool declarations.
  tools: {
    deps: ['contracts', 'lang'],
    packages: ['node:sqlite', '@modelcontextprotocol/sdk', 'mysql2', 'pg', 'undici', 'zod'],
    doc: 'docs/modules/tools.md',
  },
  // child_process: runs git on the service's own copy of the Harness repository and the mirrors of business
  // repositories, never on repositories agents wrote to (D-58, D-60).
  config: { deps: ['contracts', 'lang'], packages: ['node:child_process'], doc: 'docs/modules/config.md' },
  // node:sqlite: who taught each note and what the service wrote to the repository, to check attribution (D-58).
  memory: { deps: ['contracts', 'lang'], packages: ['node:sqlite'], doc: 'docs/modules/memory.md' },
  // node:sqlite: paired computers and who may connect. child_process: the process that guards the port; the
  // connector starts agents on members' computers (D-85).
  computers: {
    deps: ['contracts', 'lang'],
    packages: ['node:sqlite', 'node:child_process'],
    doc: 'docs/modules/computers.md',
  },
  // node:sqlite: sign-in links and devices. child_process: the process that guards the port. @noble/ciphers:
  // browsers do not offer built-in encryption to http pages on an internal network (D-96).
  'task-page': {
    deps: ['contracts', 'lang'],
    packages: ['node:sqlite', 'node:child_process', '@noble/ciphers'],
    doc: 'docs/modules/task-page.md',
  },
  // Runs on the Mac or Windows computer around the virtual machine, not in the service; only protocol.ts is used by
  // both (D-122). child_process: limactl, ssh, git.
  host: { deps: ['lang'], packages: ['node:child_process'], doc: 'docs/modules/host.md' },
  brain: { deps: '*', packages: ['node:sqlite'], doc: 'docs/architecture/README.md' },
};

/**
 * Restricted packages: only the modules listed in MODULES may import them. Other node: modules are free to use; any
 * other npm package has to be registered first.
 */
const RESTRICTED_BUILTINS = new Set(['node:sqlite', 'node:child_process']);

// Three forms: `import x from 'p'` (including export … from), `import('p')`, and `import 'p'` for its side effects
// only.
const IMPORT_RE =
  /(?:^|[\s;])(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|(?:^|[\s;])import\s*['"]([^'"]+)['"]/g;

function importsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(IMPORT_RE)) out.push((m[1] ?? m[2] ?? m[3]) as string);
  return out;
}

const moduleOf = (rel: string) => (rel.startsWith('src/') ? rel.split('/')[1] : undefined);

export function checkModules(fail: (msg: string) => void) {
  const files = walk(['.git', 'node_modules', 'docs', 'scripts', '.github']).filter((p) => /\.[cm]?tsx?$/.test(p));
  const testOnly = new Set(['node:child_process', 'node:sqlite']);
  for (const name of Object.keys(MODULES)) {
    const rule = MODULES[name] as ModuleRule;
    let claude = '';
    try {
      claude = readFileSync(join(ROOT, 'src', name, 'CLAUDE.md'), 'utf8');
    } catch {}
    if (claude && !claude.includes(relative(join('src', name), rule.doc))) {
      fail(`src/${name}/CLAUDE.md should point to ${rule.doc}`);
    }
  }
  for (const f of files) {
    const mod = moduleOf(f);
    const inTest = f.startsWith('test/');
    if (!mod && !inTest) continue;
    if (mod && !MODULES[mod]) {
      fail(
        `${f}: src/${mod}/ is not a registered module. Add it and its dependencies to scripts/governance/modules.ts first`,
      );
      continue;
    }
    const rule = mod ? (MODULES[mod] as ModuleRule) : undefined;
    const isTestFile = /\.test\.[cm]?tsx?$/.test(f);
    for (const spec of importsOf(readFileSync(join(ROOT, f), 'utf8'))) {
      if (spec.startsWith('.')) {
        const target = normalize(join(dirname(f), spec));
        const tmod = moduleOf(target);
        if (!target.startsWith('src/') || tmod === mod) continue;
        if (!tmod || !MODULES[tmod]) {
          fail(`${f}: imports ${target}, which is not registered`);
          continue;
        }
        if (target !== `src/${tmod}/index.ts`)
          fail(`${f}: import src/${tmod}/index.ts from another module, not ${target}`);
        if (rule && rule.deps !== '*' && !rule.deps.includes(tmod)) {
          fail(
            `${f}: ${mod} may not depend on ${tmod} (allowed: ${rule.deps.join(', ') || 'none'}). If they have to work together, define an interface in contracts and let brain connect them`,
          );
        }
        continue;
      }
      const pkg = spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : (spec.split('/')[0] as string);
      const builtin = pkg.startsWith('node:');
      if (builtin && !RESTRICTED_BUILTINS.has(pkg)) continue;
      if (inTest || (isTestFile && testOnly.has(pkg))) continue;
      if (!rule?.packages.includes(pkg)) {
        fail(
          `${f}: ${mod} may not import ${pkg}${builtin ? '' : ' (register a new npm package for a module in scripts/governance/modules.ts first)'}`,
        );
      }
    }
  }
}

/** Rule 5: nothing should be left of contracts once types are removed. */
export function checkContractsTypeOnly(fail: (msg: string) => void) {
  for (const f of walk(['.git', 'node_modules']).filter((p) => p.startsWith('src/contracts/') && p.endsWith('.ts'))) {
    const js = stripTypeScriptTypes(readFileSync(join(ROOT, f), 'utf8'))
      .replace(/\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*export\s*\*\s*from\s*['"][^'"]+['"];?\s*$/gm, '')
      .trim();
    if (js)
      fail(`${f}: contracts may only have types (interface, type), but this has code that runs: ${js.split('\n')[0]}`);
  }
}

const GUARDED = ['src/contracts/', 'scripts/governance/modules.ts'];

/**
 * Rule 6: when a contract differs from the base branch, the register of decisions needs a new row naming the
 * maintainer (维护者). Skipped when the base is not available (a shallow clone, or main itself).
 */
export function checkContractChanges(fail: (msg: string) => void, note: (msg: string) => void) {
  const changed = changedSince();
  if (!changed) return note('The base branch is not available, so changes to contracts were not checked');
  const touched = changed.map((c) => c.file).filter((f) => f.endsWith('.ts') && GUARDED.some((g) => f.startsWith(g)));
  if (!touched.length) return;
  const added = git('diff', '-U0', mergeBase(), '--', 'docs/decisions/README.md')
    .split('\n')
    .filter((l) => l.startsWith('+|') && l.includes('维护者'));
  if (added.length) return;
  fail(
    `Module contracts changed (${touched.join(', ')}), but the register of decisions has no new row naming the maintainer (维护者). The maintainer has to agree ("决策权限" in AGENTS.md); then add it to docs/decisions/README.md`,
  );
}

/** Rule 7: the map in src/<module>/CLAUDE.md matches the code files in the directory one to one. */
export function checkFileMaps(fail: (msg: string) => void) {
  for (const name of Object.keys(MODULES)) if (existsSync(join(ROOT, 'src', name))) checkMap(join('src', name), fail);
}

/**
 * Every file in a directory is in its CLAUDE.md. A subdirectory with its own CLAUDE.md looks after itself; otherwise
 * it belongs to the one above (written `subdirectory/file`).
 */
function checkMap(dir: string, fail: (msg: string) => void) {
  const doc = join(dir, 'CLAUDE.md');
  const text = existsSync(join(ROOT, doc)) ? readFileSync(join(ROOT, doc), 'utf8') : '';
  const listed = new Set([...text.matchAll(/^- `([^`]+\.ts)`：\S/gm)].map((m) => m[1] as string));
  const files: string[] = [];
  const collect = (sub: string) => {
    for (const e of readdirSync(join(ROOT, dir, sub), { withFileTypes: true })) {
      const path = join(sub, e.name);
      if (e.isDirectory()) {
        if (existsSync(join(ROOT, dir, path, 'CLAUDE.md'))) checkMap(join(dir, path), fail);
        else collect(path);
      } else if (e.name.endsWith('.ts') && !e.name.endsWith('.test.ts')) files.push(path);
    }
  };
  collect('');
  for (const f of files) {
    if (!listed.has(f)) fail(`${dir}/${f}: missing from the map in ${doc}. Add a line "- \`${f}\`：what it is for"`);
  }
  for (const f of listed) if (!files.includes(f)) fail(`${doc}: the map lists ${f}, which does not exist`);
}
