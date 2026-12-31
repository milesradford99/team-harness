#!/usr/bin/env node
// Stands in for the agent's main program: each line of input is a job, and it says one line when done. Only for testing
// the layer between the computer and the service.
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const say = (v) => process.stdout.write(`${JSON.stringify(v)}\n`);
const ask = async (path, body) => {
  const res = await fetch(process.env.ANTHROPIC_BASE_URL + path, { method: 'POST', body, headers: { 'x-test': '1' } });
  return { status: res.status, text: await res.text() };
};

createInterface({ input: process.stdin })
  .on('line', async (line) => {
    const [todo, a, b] = JSON.parse(line);
    if (todo === 'echo') say(a);
    if (todo === 'env') say(process.env);
    if (todo === 'args') say(process.argv.slice(2));
    if (todo === 'read') say(readFileSync(a, 'utf8'));
    if (todo === 'write') say(writeFileSync(a, b) ?? 'ok');
    if (todo === 'ask') say(await ask(a, b));
    // One is still a child, and one has been detached.
    if (todo === 'leave-behind') {
      spawn('sleep', ['4321'], { stdio: 'ignore' });
      spawn('sh', ['-c', 'setsid sleep 4322 >/dev/null 2>&1 &'], { stdio: 'ignore' }).on('exit', () => say('ok'));
    }
  })
  .on('close', () => process.exit(0));
