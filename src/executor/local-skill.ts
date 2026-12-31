// A skill that comes with the platform: using a browser, working with office documents and starting local databases in
// the sandbox (D-79). All of these differ from usual, and without an explanation the agent would think they do not
// work.
const NAME = 'team-harness-local';
export const LOCAL_SKILL_FILE = `.claude/skills/${NAME}/SKILL.md`;

export const LOCAL_SKILL = `---
name: ${NAME}
description: Explains how to use a browser, office documents, data tools and local databases in the sandbox, with the right launch options and known limits. Use when opening or taking screenshots of web pages, running end-to-end tests, reading or writing Excel, Word, PowerPoint or PDF files, analyzing data or drawing charts, or starting a local PostgreSQL or Redis for integration tests.
---

# Browser, office documents and local databases in the sandbox

Limits that apply to all of them: Unix sockets cannot be created, so local services use TCP and listen on 127.0.0.1. There is no Docker, so libraries like testcontainers do not work; start the service directly. Only HTTP and HTTPS reach the outside, not WebSocket. If a command is missing, install it with \`sudo apt-get install\`.

## Browser

Playwright and a headless Chromium are installed. Run \`playwright install\` only if the project pins another version.

\`\`\`js
// shot.cjs, run with: node shot.cjs
const { chromium } = require('playwright');
const { origin, username, password } = new URL(process.env.HTTPS_PROXY);
const proxy = { server: origin, username: decodeURIComponent(username), password: decodeURIComponent(password), bypass: 'localhost,127.0.0.1' };
(async () => {
  const browser = await chromium.launch({ proxy });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.goto('http://127.0.0.1:3000');
  await page.screenshot({ path: 'page.png', fullPage: true });
  await browser.close();
})();
\`\`\`

- When you run Chromium directly, add \`--no-sandbox\`: there is already a sandbox around it, and its own cannot start. Playwright does this by default.
- External websites need \`proxy\` set as above, or the page waits until it times out. Local pages work without it. With Playwright Test, put it in \`use.proxy\` in the configuration.
- The gateway decides which websites can be opened, the same as for \`curl\`. HTTPS certificates are already set up, so leave certificate checks on.
- To send a screenshot to the user, save it in \`../out/\`.

## Office documents and data

Python has openpyxl, xlrd, python-docx, python-pptx, pypdf, pandas and matplotlib, used with the system's \`python3\`. The command line has \`pdftotext\` and \`pdftoppm\`.

- Chinese fonts for charts are already set up, so leave \`font.family\` alone. There is no display; save charts as images.
- Change existing spreadsheets with openpyxl, which keeps formulas and formatting. Writing them back with pandas loses both.
- openpyxl does not calculate formulas. Read existing results with \`data_only=True\`. New formulas have a result only once the user opens the file, so calculate the numbers in your answer yourself.
- Converting to PDF, opening \`.doc\` and \`.ppt\`, and checking a layout need LibreOffice. If it is missing, install it first (about 400 MB): \`sudo apt-get install -y --no-install-recommends libreoffice-writer-nogui libreoffice-calc-nogui libreoffice-impress-nogui\`, then run \`soffice --headless --convert-to pdf <file>\`.
- To send a finished file to the user, save it in \`../out/\`.

## Local databases

They are not installed by default. Check with \`ls /usr/lib/postgresql\` and \`which redis-server\`, and if needed run \`sudo apt-get install -y --no-install-recommends postgresql redis-server\`. If they are needed often, suggest adding them to the shared environment (skill team-harness-environment).

## PostgreSQL

\`\`\`bash
export PATH="$(ls -d /usr/lib/postgresql/*/bin | tail -1):$PATH"
export PGDATA="$TMPDIR/pg" PGHOST=127.0.0.1 PGUSER=postgres
initdb -U postgres -A trust -E UTF8 --locale=C.UTF-8 > /dev/null
pg_ctl -w -l "$TMPDIR/pg.log" -o "-c listen_addresses=127.0.0.1 -c unix_socket_directories=''" start
createdb app   # Address: postgres://postgres@127.0.0.1:5432/app
\`\`\`

## Redis

\`\`\`bash
redis-server --bind 127.0.0.1 --port 6379 --save '' --daemonize yes
\`\`\`

These services stop when the round ends. Start them again the next time you need them.
`;
