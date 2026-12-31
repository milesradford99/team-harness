// Scenario (D-74): when the model does not support images, they become a text note, the thread goes on and the card
// tells the person who asked; when it does, images reach the model unchanged.
// The mock model refuses any request with an image, like real services. Claude Code and Pi are real.
//
// Needs Linux, bubblewrap, socat and ripgrep, and cannot run as root.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { seesImages } from '../../src/gateway/index.ts';
import { agentPath } from '../support/agents.ts';
import { Lab, setupAccess, turn } from '../support/lab.ts';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const NOTEBOOK = JSON.stringify({
  nbformat: 4,
  nbformat_minor: 5,
  metadata: { language_info: { name: 'python' } },
  cells: [
    {
      cell_type: 'code',
      id: 'a',
      execution_count: 1,
      metadata: {},
      source: ['plot()'],
      outputs: [{ output_type: 'display_data', metadata: {}, data: { 'image/png': PNG } }],
    },
  ],
});
const UNSEEN = /当前模型不支持图片，智能体无法查看图片内容/;
const lab = new Lab();
let path = '';

/** Writes the file to the working directory first, then opens it with the file-reading tool. */
const open = (tools: [bash: string, read: string, path: string], file: string, base64: string) => [
  { tool: tools[0], input: { command: `echo ${base64} | base64 -d > ${file}; pwd`, description: 'x' } },
  { tool: tools[1], input: { [tools[2]]: `{{result}}/${file}` } },
  { text: '看完了' },
];

function start(agent: 'claude-code' | 'pi', images: boolean) {
  const dataDir = lab.dir('d-');
  setupAccess(dataDir, [], ['open terminal:main']);
  const model = { account: 'model', name: 'claude-sonnet-5-5', images };
  return lab.brain({ dataDir, env: { PATH: path }, settings: { agent, model } });
}

before(async () => {
  await lab.start();
  path = agentPath(lab);
  const claude: [string, string, string] = ['Bash', 'Read', 'file_path'];
  Object.assign(lab.scripts, {
    // No extension: only reading it shows that it is an image.
    photo: open(claude, 'photo', PNG),
    notebook: open(claude, 'a.ipynb', Buffer.from(NOTEBOOK).toString('base64')),
    pi: open(['bash', 'read', 'path'], 'a.png', PNG),
  });
});

after(() => lab.close());

describe('images and models', { timeout: 300_000 }, () => {
  for (const [agent, scripts] of [
    ['claude-code', ['photo', 'notebook']],
    ['pi', ['pi']],
  ] as const) {
    it(`${agent}: a model without image support gets a note, the card says so, and later questions work as usual`, async () => {
      lab.mock.images = 'reject';
      const b = start(agent, false);
      for (const name of scripts) {
        b.send(`/thread ${name}`);
        const said = await turn(b, `SCRIPT:${name}`);
        assert.match(said, /看完了/);
        assert.match(said, UNSEEN);
        assert.match(lab.mock.requests.at(-1)?.raw ?? '', /不支持图片|does not support images/);
        assert.match(await turn(b, '接着说'), /收到「接着说」/, 'the thread is not stuck');
      }
    });
  }

  it('a model with image support gets the image unchanged, with no extra note', async () => {
    lab.mock.images = 'see';
    for (const [agent, name] of [
      ['claude-code', 'photo'],
      ['pi', 'pi'],
    ] as const) {
      const said = await turn(start(agent, true), `SCRIPT:${name}`);
      assert.match(said, /看完了/);
      assert.doesNotMatch(said, UNSEEN);
      assert.ok(lab.mock.requests.at(-1)?.raw?.includes(PNG), `${agent} saw the image`);
    }
  });

  it('the check when configuring a model: tells supported, not supported, and accepted but not looked at', async () => {
    const service = { url: lab.modelUrl, name: 'm', auth: 'x-api-key', key: 'k' } as const;
    const seen: (boolean | undefined)[] = [];
    for (const how of ['see', 'ignore', 'reject'] as const) {
      lab.mock.images = how;
      seen.push(await seesImages(service));
    }
    assert.deepEqual(seen, [true, false, false]);
    assert.equal(
      await seesImages({ ...service, url: 'http://127.0.0.1:1' }),
      undefined,
      'decides nothing when it cannot connect',
    );
  });
});
