// Design variables and controls shared by the setup wizard and the admin console. The rules are in docs/style.md; only
// the layout differs between the two (style.ts, console/style.ts).
export const THEME = `
:root { color-scheme: light dark;
  --bg: light-dark(#fafafa, #0c0c0d); --surface: light-dark(#fff, #151516); --subtle: light-dark(#f5f5f5, #1e1e20); --field: light-dark(#fff, #111112);
  --ink: light-dark(#171717, #ededed); --soft: light-dark(#636363, #a1a1a1); --line: light-dark(#e6e6e6, #2a2a2c); --edge: light-dark(#d4d4d4, #3b3b3e);
  --go: light-dark(#171717, #ededed); --go-ink: light-dark(#fff, #171717); --go-hover: light-dark(#383838, #cfcfcf);
  --accent: light-dark(#0b62c4, #6cb0ff);
  --ok: light-dark(#18794e, #4cc38a); --ok-pale: light-dark(#eaf6ef, #14291f);
  --warn: light-dark(#8f5600, #f0b454); --warn-pale: light-dark(#fff6e0, #30240f);
  --bad: light-dark(#c4281c, #ff8b80); --bad-pale: light-dark(#fdeeec, #361a18); }
* { box-sizing: border-box; min-width: 0; }
body { margin: 0; background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased;
  font: 14px/1.6 system-ui, -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif; }
a { color: var(--accent); text-decoration: none; } a:hover { text-decoration: underline; text-underline-offset: 3px; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }
h1 { margin: 0; font-weight: 600; letter-spacing: -.01em; outline: 0; text-wrap: balance; } h2 { font-size: 14px; font-weight: 600; margin: 0; }
p, dl, dd { margin: 0; } p + p { margin-top: 8px; } ul, ol { margin: 0; padding: 0; list-style: none; }
code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12.5px; overflow-wrap: anywhere; }
pre { margin: 0; line-height: 1.65; white-space: pre-wrap; max-height: 460px; overflow: auto; } blockquote { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.icon { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
.logo { width: 24px; height: 24px; flex: none; border-radius: 6px; } @media (prefers-color-scheme: dark) { .logo { outline: 1px solid var(--edge); } }
.soft { color: var(--soft); } p.bad { color: var(--bad); } .small { font-size: 13px; } .keep { white-space: nowrap; } .r { margin-left: auto; flex: none; }
.vh { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }

.card { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; margin-top: 16px; }
.card > header { display: flex; align-items: center; gap: 12px; padding: 12px 20px; border-bottom: 1px solid var(--line); min-height: 46px; } .card > header .r { font-size: 13px; } .card > header .acts { margin-top: 0; }
.card > .in, .card > [data-load] > .in { padding: 16px 20px; } .card .in > .say:first-child { margin-top: 0; } .card > .in + [data-load], .card > [data-load] > .in + .rows { border-top: 1px solid var(--line); } .card > .in + .in { border-top: 1px solid var(--line); }

.btn { display: inline-flex; align-items: center; justify-content: center; gap: 7px; height: 34px; padding: 0 14px; border: 1px solid transparent; border-radius: 6px;
  font: inherit; font-weight: 500; white-space: nowrap; cursor: pointer; background: var(--go); color: var(--go-ink); }
.btn:hover { background: var(--go-hover); text-decoration: none; } .btn[disabled] { opacity: .55; cursor: progress; }
.btn.quiet, .btn.no { background: var(--surface); border-color: var(--edge); color: var(--ink); } .btn.no { color: var(--bad); }
.btn.quiet:hover { background: var(--subtle); } .btn.no:hover { background: var(--bad-pale); border-color: transparent; }
.btn.text { background: none; color: var(--soft); padding: 0 6px; margin: 0 -6px; } .btn.text:hover { color: var(--ink); background: var(--subtle); }
.btn.mini { height: 28px; padding: 0 10px; font-size: 13px; } form.in-line { display: inline-flex; }
.end { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 20px; } .end:first-child { margin-top: 0; }

label.f { display: block; margin-top: 16px; font-weight: 500; } label.f:first-child { margin-top: 0; }
label.f .hint { display: block; font-weight: 400; color: var(--soft); font-size: 13px; margin-top: 4px; }
input:not([type=checkbox]), select { width: 100%; height: 34px; margin-top: 6px; padding: 0 10px; border: 1px solid var(--edge); border-radius: 6px; background: var(--field); color: var(--ink); font: inherit; }
input:not([type=checkbox]):hover, select:hover { border-color: var(--soft); } input::placeholder { color: var(--soft); opacity: .8; }
label.f + h2 { margin-top: 28px; } label.f ~ .soft { margin-top: 8px; } label.f ~ .steps { margin-top: 24px; } .in > .pick:first-child { margin-top: 0; } .facts + form { margin-top: 16px; } .pick + form .steps { margin-top: 24px; }
textarea { display: block; box-sizing: border-box; width: 100%; margin-top: 6px; padding: 8px 10px; border: 1px solid var(--edge); border-radius: 6px; background: var(--field); color: var(--ink); font: 13px/1.6 ui-monospace, monospace; resize: vertical; } textarea:hover { border-color: var(--soft); }
input[type=checkbox] { width: 15px; height: 15px; margin: 0; flex: none; accent-color: var(--ink); } label.tick { display: flex; gap: 10px; align-items: center; cursor: pointer; }

.rows > li { display: flex; gap: 12px; padding: 12px 20px; align-items: center; border-top: 1px solid var(--line); min-height: 48px; } .rows > li:first-child { border-top: 0; }
.in .rows > li { padding: 10px 0; } .in > .rows:first-child > li:first-child { padding-top: 0; min-height: 0; } .in > .rows:last-child > li:last-child { padding-bottom: 0; min-height: 0; }
.rows .grow { flex: 1; overflow-wrap: anywhere; } .rows b { font-weight: 600; } .rows > li:has(.grow > .small) { align-items: flex-start; } .rows > li:has(.grow > .small) > .mark { margin-top: 3px; }
.mark { display: inline-flex; color: var(--soft); } .mark.ok { color: var(--ok); } .mark.warn { color: var(--warn); } .mark.bad { color: var(--bad); }
.who { display: flex; gap: 12px; align-items: center; } .face { flex: none; width: 32px; height: 32px; border-radius: 50%; background: var(--subtle); border: 1px solid var(--line); color: var(--soft); display: grid; place-items: center; font-weight: 600; font-size: 13px; }
.face.s { width: 24px; height: 24px; font-size: 11px; }

.say { display: flex; gap: 10px; border: 1px solid transparent; border-radius: 8px; padding: 10px 14px; margin-top: 16px; background: var(--ok-pale); overflow-wrap: anywhere; white-space: pre-wrap; }
.say > .icon { margin-top: 3px; color: var(--ok); } .say.bad { background: var(--bad-pale); color: var(--ink); } .say.bad > .icon { color: var(--bad); } .say.warn { background: var(--warn-pale); } .say.warn > .icon { color: var(--warn); }
.say.float { position: sticky; top: 12px; z-index: 8; box-shadow: 0 4px 16px light-dark(#0002, #0008); }
.say.doing { background: none; border-color: var(--line); } .say .wait { margin: 0; } .say > div { flex: 1; } .say p { margin-top: 6px; } .say .r { flex: none; align-self: center; }

.steps { counter-reset: s; } .steps > li { counter-increment: s; position: relative; padding: 0 0 24px 38px; } .steps > li:last-child { padding-bottom: 0; }
.steps > li::before { content: counter(s); position: absolute; left: 0; top: 0; width: 24px; height: 24px; border: 1px solid var(--edge); border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 600; color: var(--soft); }
.steps > li:not(:last-child)::after { content: ""; position: absolute; left: 12px; top: 30px; bottom: 6px; width: 1px; background: var(--line); }
.pick { display: grid; grid-template-columns: repeat(auto-fit, minmax(132px, 1fr)); gap: 8px; margin-top: 20px; }
.pick a { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: 10px 14px; color: var(--ink); font-weight: 500; } .pick a:hover { border-color: var(--edge); text-decoration: none; background: var(--subtle); }
.pick a small { display: block; font-weight: 400; color: var(--soft); font-size: 12px; } .pick a[aria-current] { border-color: var(--ink); box-shadow: 0 0 0 1px var(--ink); background: var(--surface); }
.list { max-height: 420px; overflow: auto; margin-top: 12px; border: 1px solid var(--line); border-radius: 8px; } .list li { display: flex; gap: 14px; align-items: center; padding: 9px 14px; border-bottom: 1px solid var(--line); } .list li:last-child { border: 0; } .list li:hover { background: var(--subtle); }

summary { display: flex; align-items: center; gap: 4px; width: fit-content; cursor: pointer; color: var(--soft); list-style: none; } summary::-webkit-details-marker { display: none; } summary:hover { color: var(--ink); }
summary > .icon { transition: transform .15s; width: 14px; height: 14px; } details[open] > summary > .icon { transform: rotate(90deg); } details { margin-top: 14px; } details:first-child { margin-top: 0; } details > :not(summary) { margin-top: 10px; }
.careful { display: inline-block; text-align: left; margin: 0; } .careful > summary { height: 28px; padding: 0 10px; border: 1px solid var(--edge); border-radius: 6px; font-size: 13px; font-weight: 500; background: var(--surface); color: var(--ink); } .careful > summary:hover { background: var(--subtle); } .careful[open] > summary { background: var(--subtle); }
.careful > div { width: max-content; max-width: min(320px, 74vw); padding: 12px 14px; border: 1px solid var(--line); border-radius: 8px; background: var(--subtle); white-space: normal; } .careful .end { margin-top: 12px; } .careful + .careful { margin-left: 6px; }
.acts { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 6px; margin-top: 8px; color: var(--ink); } .acts .careful { margin: 0; } .acts .careful > div > div + div { margin-top: 12px; } .pre { white-space: pre-wrap; overflow-wrap: anywhere; } .rows p.bad { margin: 4px 0 0; }
.copy { display: flex; gap: 8px; align-items: center; background: var(--subtle); border: 1px solid var(--line); border-radius: 6px; padding: 5px 5px 5px 12px; margin-top: 8px; } .copy code { flex: 1; white-space: pre-wrap; max-height: 160px; overflow: auto; }

.wide { overflow-x: auto; } table { border-collapse: collapse; width: 100%; font-size: 13px; }
th { text-align: left; font-weight: 500; color: var(--soft); font-size: 12px; white-space: nowrap; } th, td { padding: 10px 12px; border-bottom: 1px solid var(--line); vertical-align: middle; }
th:first-child, td:first-child { padding-left: 20px; } th:last-child, td:last-child { padding-right: 20px; } tr:last-child > td { border-bottom: 0; } tbody tr:hover { background: var(--subtle); }
.num { text-align: right; font-variant-numeric: tabular-nums; } .act { text-align: right; white-space: nowrap; }

.busy::before { content: ""; width: 13px; height: 13px; border-radius: 50%; border: 2px solid currentColor; border-right-color: transparent; animation: turn .8s linear infinite; flex: none; }
.wait { display: flex; align-items: center; gap: 10px; color: var(--soft); } .card > [data-load] > .wait { padding: 16px 20px; } @keyframes turn { to { transform: rotate(1turn); } }
.gone { position: fixed; right: 20px; bottom: 20px; max-width: min(440px, calc(100vw - 40px)); background: var(--go); color: var(--go-ink); border-radius: 8px; padding: 12px 16px; z-index: 9; }
@media (prefers-reduced-motion: reduce) { * { animation-duration: 3s !important; transition: none !important; } }
`;
