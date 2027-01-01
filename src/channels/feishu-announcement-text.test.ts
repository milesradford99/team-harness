// D-128: both formats of a group announcement become readable Markdown. The structures follow the Feishu documentation:
// https://open.feishu.cn/document/docs/docs/data-structure/block (docx) and
// https://open.feishu.cn/document/ukTMukTMukTM/ukDM2YjL5AjN24SOwYjN (doc).
import assert from 'node:assert/strict';
import { it } from 'node:test';
import { listed, run } from '../../test/support/mock-feishu-announcements.ts';
import { type DocxBlock, docText, docxText, peopleIn } from './feishu-announcement-text.ts';

const name = (id: string) => ({ ou_amy: 'qa-amy' })[id];
const docx = (...content: Parameters<typeof listed>[1]) => docxText(listed('oc_1', content) as DocxBlock[], name);
const link = (text: string, url: string) => ({
  text_run: { content: text, text_element_style: { link: { url: encodeURIComponent(url) } } },
});

it('docx: headings, nested and numbered lists, to-dos, quotes, code and links keep their structure', () => {
  assert.equal(
    docx(
      { heading1: run('发布约定') },
      { text: run('先看', link('手册', 'https://x.test/a?b=1')) },
      { ordered: run('改代码'), inside: [{ bullet: run('先写测试') }, { bullet: run('再提 PR') }] },
      { ordered: run('发版') },
      { text: run('另外') },
      { ordered: { ...run('从五开始'), style: { sequence: '5' } } },
      { ordered: { ...run('接着'), style: { sequence: 'auto' } } },
      { todo: { ...run('做完的'), style: { done: true } } },
      { todo: run('没做的') },
      { quote_container: {}, inside: [{ text: run('引用') }] },
      { code: run('npm ci\nnpm test') },
      { divider: {} },
      { callout: {}, inside: [{ text: run('高亮') }] },
    ),
    [
      '# 发布约定\n\n先看[手册](https://x.test/a?b=1)\n',
      '1. 改代码\n   - 先写测试\n   - 再提 PR\n2. 发版\n\n另外\n',
      '5. 从五开始\n6. 接着\n- [x] 做完的\n- [ ] 没做的\n\n> 引用\n',
      '```\nnpm ci\nnpm test\n```\n\n---\n\n高亮',
    ].join('\n'),
  );
});

it('docx: tables keep rows and columns; people by name; crossed out text stays marked; what has no text is named', () => {
  const cell = (text: string) => ({ table_cell: {}, inside: [{ text: run(text) }] });
  assert.equal(
    docx(
      { table: { property: { column_size: 2 } }, inside: ['环境', '负责人', '线上', 'a|b'].map(cell) },
      { text: run({ mention_user: { user_id: 'ou_amy' } }, ' 和 ', { mention_user: { user_id: 'ou_gone' } }) },
      { text: run({ text_run: { content: '旧规则', text_element_style: { strikethrough: true } } }) },
      { image: { token: 'x' } },
      { sheet: { token: 'x' } },
      { view: {}, inside: [{ file: { name: '流程.pdf' } }] },
    ),
    [
      '| 环境 | 负责人 |\n| --- | --- |\n| 线上 | a\\|b |\n',
      '@qa-amy 和 @用户\n\n~~旧规则~~\n',
      '[image: not shown here]\n\n[sheet: not shown here]\n\n[file 流程.pdf: not shown here]',
    ].join('\n'),
  );
});

it('docx: documents, dates and formulas in a line; blocks inside a kind that is not known are still shown', () => {
  const when = new Date(2027, 0, 4, 9, 30).getTime();
  assert.equal(
    docx(
      {
        text: run(
          { mention_doc: { title: '排期', url: encodeURIComponent('https://x.test/doc') } },
          ' ',
          { reminder: { expire_time: when } },
          ' ',
          { reminder: { expire_time: when, is_whole_day: true } },
          ' ',
          { equation: { content: 'E=mc^2' } },
        ),
      },
      { text: run({ mention_doc: { url: 'https://x.test/b' } }) },
      { agenda_item: {}, inside: [{ text: run('议程') }] },
      { view: {} },
    ),
    '[排期](https://x.test/doc) 2027-01-04 09:30 2027-01-04 E=mc^2\n\n[document](https://x.test/b)\n\n议程',
  );
});

it('docx: an announcement without text counts as none', () => {
  assert.equal(docx(), '');
  assert.equal(docx({ text: run('') }, { text: run(' ') }), '');
});

it('doc: the legacy format gives the same structure; empty or never written counts as none', () => {
  const p = (text: string, style: object = {}) => ({
    type: 'paragraph',
    paragraph: { style, elements: [{ type: 'textRun', textRun: { text, style: {} } }] },
  });
  const list = (type: string, more: object = {}) => ({ list: { type, indentLevel: 1, ...more } });
  const timestamp = new Date(2027, 0, 4).getTime() / 1000;
  const due = { type: 'reminder', reminder: { timestamp, isWholeDay: true } };
  const content = {
    title: { elements: [{ type: 'textRun', textRun: { text: '群约定' } }] },
    body: {
      blocks: [
        p('发布', { headingLevel: 2 }),
        p('改代码', list('number', { number: 1 })),
        p('先写测试', list('bullet', { indentLevel: 2 })),
        p('发版', list('number', { number: 2 })),
        p('做完的', list('checkedBox')),
        p('引用', { quote: true }),
        { type: 'code', code: { body: { blocks: [p('npm ci'), p('npm test')] } } },
        { type: 'paragraph', paragraph: { elements: [{ type: 'person', person: { openId: 'ou_amy' } }, due] } },
        { type: 'table', table: { tableRows: [{ tableCells: [{ body: { blocks: [p('环境')] } }, {}] }] } },
        { type: 'gallery', gallery: {} },
      ],
    },
  };
  assert.equal(
    docText(JSON.stringify(content), name),
    [
      '# 群约定\n\n## 发布\n\n1. 改代码\n   - 先写测试\n2. 发版\n- [x] 做完的\n\n> 引用\n',
      '```\nnpm ci\nnpm test\n```\n\n@qa-amy2027-01-04\n\n| 环境 |  |\n| --- | --- |\n\n[image: not shown here]',
    ].join('\n'),
  );
  assert.deepEqual(peopleIn(content), ['ou_amy']);
  assert.equal(docText('', name), '');
  assert.equal(docText(JSON.stringify({ title: { elements: [] }, body: { blocks: null } }), name), '');
});
