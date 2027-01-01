// Markdown normalization for Feishu cards and rich text messages: lifting fenced code blocks out of lists and
// blockquotes (issue #1), fixing CommonMark bold flanking around punctuation, and keeping card escaping intact.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { postContent } from './feishu-format.ts';
import { feishuMarkdown, safeMarkdown } from './feishu-markdown.ts';

describe('lifting fenced code blocks for Feishu', () => {
  it('lifts a code block out of an ordered list and keeps continuation text and numbering', () => {
    const input = [
      '1. 用完整路径运行：',
      '',
      '   ```sh',
      '   team-harness vm',
      '   ```',
      '',
      '   应显示虚拟机正在运行。',
      '',
      '2. 继续下一步。',
    ].join('\n');
    const expected = [
      '1. 用完整路径运行：',
      '',
      '```sh',
      'team-harness vm',
      '```',
      '',
      '应显示虚拟机正在运行。',
      '',
      '2. 继续下一步。',
    ].join('\n');
    assert.equal(safeMarkdown(input), expected);
  });

  it('dedents 4-space continuation text after a 10+ list item so it does not become an indented code block', () => {
    const input = [
      '10. 运行检查：',
      '    ```bash',
      '    echo 1',
      '      echo 2',
      '',
      '    echo 3',
      '    ```',
      '    输出三行。',
      '11. 完成。',
    ].join('\n');
    const expected = [
      '10. 运行检查：',
      '',
      '```bash',
      'echo 1',
      '  echo 2',
      '',
      'echo 3',
      '```',
      '',
      '输出三行。',
      '11. 完成。',
    ].join('\n');
    assert.equal(safeMarkdown(input), expected);
  });

  it('handles unordered lists, nested lists, tabs, and tilde fences', () => {
    const nested = [
      '- 外层',
      '  - 内层：',
      '    ~~~json',
      '    {',
      '      "ok": true',
      '    }',
      '    ~~~',
      '    完成',
    ].join('\n');
    assert.equal(
      safeMarkdown(nested),
      ['- 外层', '  - 内层：', '', '~~~json', '{', '  "ok": true', '}', '~~~', '', '完成'].join('\n'),
    );

    const tabbed = ['- step', '\t```sh', '\techo hi', '      indented', '\t```'].join('\n');
    assert.equal(safeMarkdown(tabbed), ['- step', '', '```sh', 'echo hi', '  indented', '```'].join('\n'));
  });

  it('lifts fenced code blocks out of blockquotes without stripping later quote lines', () => {
    const input = ['> 说明：', '> ```sh', '> echo hi', '> ```', '> 后续引用'].join('\n');
    const expected = ['> 说明：', '', '```sh', 'echo hi', '```', '', '> 后续引用'].join('\n');
    assert.equal(safeMarkdown(input), expected);

    const nested = ['> > 说明：', '> >   ```sh', '> >   echo hi', '> >     indented', '> >   ```'].join('\n');
    assert.equal(safeMarkdown(nested), ['> > 说明：', '', '```sh', 'echo hi', '  indented', '```'].join('\n'));
  });

  it('leaves top-level code blocks and nested backtick examples untouched', () => {
    const top = ['说明：', '```sh', '  echo hi', '```', '结束'].join('\n');
    assert.equal(safeMarkdown(top), top);

    const nestedExample = ['````md', '1. Example:', '   ```sh', '   echo hi', '   ```', '````'].join('\n');
    assert.equal(safeMarkdown(nestedExample), nestedExample);
  });

  it('handles unclosed streaming code blocks inside lists and ignores inline triple-backtick spans', () => {
    const streaming = ['1. 运行：', '   ```sh', '   team-harness vm', '     --json'].join('\n');
    assert.equal(safeMarkdown(streaming), ['1. 运行：', '', '```sh', 'team-harness vm', '  --json'].join('\n'));

    const inline = '   ```not a fence``` 说明';
    assert.equal(safeMarkdown(inline), inline);
  });
});

describe('bold flanking around punctuation', () => {
  it('inserts a space after closing ** preceded by punctuation and followed by word/CJK characters', () => {
    assert.equal(safeMarkdown('**已完成。**接下来'), '**已完成。** 接下来');
    assert.equal(safeMarkdown('**步骤（一）**开始'), '**步骤（一）** 开始');
    assert.equal(safeMarkdown('**注意：**请确认'), '**注意：** 请确认');
    assert.equal(safeMarkdown('**foo()**bar'), '**foo()** bar');
    assert.equal(safeMarkdown('**`cmd`**命令'), '**`cmd`** 命令');
  });

  it('inserts a space before opening ** preceded by word/CJK characters and followed by punctuation', () => {
    assert.equal(safeMarkdown('这是**（重要）**说明'), '这是 **（重要）** 说明');
    assert.equal(safeMarkdown('点击**「确定」**按钮'), '点击 **「确定」** 按钮');
    assert.equal(safeMarkdown('使用**`foo`**命令'), '使用 **`foo`** 命令');
    assert.equal(safeMarkdown('这是***（重点）***说明'), '这是 ***（重点）*** 说明');
    assert.equal(safeMarkdown('这是**🚀**后面'), '这是 **🚀** 后面');
  });

  it('handles multiple bold spans on one line and inline code containing asterisks inside bold', () => {
    assert.equal(safeMarkdown('**（一）**和**（二）**说明'), '**（一）** 和 **（二）** 说明');
    assert.equal(safeMarkdown('**`a ** b`**说明'), '**`a ** b`** 说明');
  });

  it('leaves already-valid bold, code, globs, escapes, and unclosed streaming bold untouched', () => {
    for (const s of [
      '**普通加粗**文字',
      '文字**普通加粗**',
      '**已完成。**',
      '**（重要）**，继续',
      '**（一）**，**（二）**',
      'src/**/foo/**/*.ts',
      '****',
      '\\**（转义）**后',
      '`**（代码里不动）**后续`',
      '```\n**（代码块里不动）**后续\n```',
      '**（流式未闭合',
    ]) {
      assert.equal(safeMarkdown(s), s);
    }
  });
});

describe('card escaping and post overflow messages', () => {
  it('escapes tags and converts images outside code, while preserving them inside lifted code blocks', () => {
    const input = [
      '请看 ![图](https://a/b.png) 和 ![](https://a/c.png) 以及 <at id=all></at> 与 `<b>` 和 ``<i>``',
      '1. 示例：',
      '   ```html',
      '   <at id=all></at>',
      '   ![raw](https://a/d.png)',
      '   ```',
    ].join('\n');
    const out = safeMarkdown(input);
    assert.match(out, /\[图\]\(https:\/\/a\/b\.png\)/);
    assert.match(out, /\[[^\]]+\]\(https:\/\/a\/c\.png\)/);
    assert.match(out, /&#60;at id=all>&#60;\/at>/);
    assert.match(out, /`<b>`/);
    assert.match(out, /``<i>``/);
    assert.match(out, /\n```html\n<at id=all><\/at>\n!\[raw\]\(https:\/\/a\/d\.png\)\n```$/);
  });

  it('normalizes overflow rich text messages sent through postContent', () => {
    const input = ['1. 步骤：', '   ```sh', '   echo hi', '   ```', '   **已完成。**继续 <at id=all></at>'].join('\n');
    const parsed = JSON.parse(postContent(input)) as { zh_cn: { content: { tag: string; text: string }[][] } };
    const text = parsed.zh_cn.content[0]?.[0]?.text ?? '';
    assert.equal(
      text,
      ['1. 步骤：', '', '```sh', 'echo hi', '```', '', '**已完成。** 继续 ＜at id=all>＜/at>'].join('\n'),
    );
    assert.equal(feishuMarkdown('**（说明）**后续'), '**（说明）** 后续');
  });
});
