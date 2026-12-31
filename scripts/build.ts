// Turns src/ into the JavaScript in dist/ before packing (npm pack runs it). Not needed in development: Node runs
// .ts directly.
// It exists because Node refuses to run .ts inside node_modules, which is where an installed package lives.
// Only types are erased and the code is not rewritten, so line numbers match the source and no source map is needed.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { dirname, join } from 'node:path';
import { ROOT, walk } from './governance/lib.ts';

rmSync(join(ROOT, 'dist'), { recursive: true, force: true });
const files = walk(['.git', 'node_modules', 'dist']).filter((f) => /^src\/.*\.ts$/.test(f) && !f.endsWith('.test.ts'));
for (const f of files) {
  // Relative paths to our own files (imports, and the address of the runner) change their extension too.
  const js = stripTypeScriptTypes(readFileSync(join(ROOT, f), 'utf8')).replace(
    /(['"])(\.{1,2}\/[^'"\n]+)\.ts\1/g,
    '$1$2.js$1',
  );
  const out = join(ROOT, f.replace(/^src/, 'dist').replace(/\.ts$/, '.js'));
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, js);
}
// The Chinese of the interface (D-123).
cpSync(join(ROOT, 'src/lang/zh'), join(ROOT, 'dist/lang/zh'), { recursive: true });
// The "Prompts" page of the admin console shows every piece. They are spread over the source, so they are
// collected here (D-84).
// The language is fixed when a process starts, so each has its own.
const LIST = "import('./scripts/prompts.ts').then((m) => process.stdout.write(JSON.stringify(m.catalog())))";
for (const language of ['en', 'zh']) {
  const env = { ...process.env, TEAM_HARNESS_LANGUAGE: language };
  const json = execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', '-e', LIST], {
    cwd: ROOT,
    env,
  });
  writeFileSync(join(ROOT, `dist/prompts.${language}.json`), json);
}
console.error(`dist/: ${files.length} files`);
