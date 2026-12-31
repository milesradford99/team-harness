// Three columns for windows from 700px (D-98): the same colors as on phones, with smaller text and closer rows. The
// rules are in section 5 of docs/style.md, about the task page.
export const WIDE = `
kbd{font:500 12px/18px system-ui,sans-serif;min-width:20px;padding:0 5px;border-radius:5px;background:var(--fill);color:var(--soft);text-align:center;flex:none}
.pin{width:14px;height:14px;display:inline;vertical-align:-2px;stroke-width:2.2;margin-right:4px;color:var(--soft)}
.steps{list-style:none;padding:0;display:grid;gap:12px}.steps li{display:grid;grid-template-columns:20px 1fr;gap:12px;align-items:start;color:var(--mid)}
.steps i{height:1.5em;display:grid;place-items:center;color:light-dark(#146c45,#55cf95)}.steps .now{font-weight:600;color:var(--ink)}.steps .now i{--k:var(--accent)}.steps .todo{color:var(--soft)}
.where{display:flex;flex-wrap:wrap;gap:0;margin:0 -4px}.where .chip{background:var(--fill) padding-box}.where .chip[aria-pressed=true]{background:var(--go) padding-box}
.sheet .keys{display:grid;grid-template-columns:auto 1fr;gap:10px 18px;margin:0;padding:0 6px 12px;align-items:center}.keys dt{display:flex;gap:4px}.keys dd{margin:0}.keys kbd{line-height:24px;min-width:26px}
#app:not(.wide) #side{display:none}
#app.wide{max-width:1720px;display:grid;grid-template-columns:clamp(150px,16vw,232px) clamp(250px,28vw,400px) minmax(0,1fr);grid-template-rows:minmax(0,1fr);font-size:15px;border:0}
.wide #side{display:flex;flex-direction:column;gap:2px;padding:16px 10px 12px;min-height:0}
.wide .b{min-height:40px;border-radius:12px;font-size:15px}.wide .b:not(.go):hover{background:var(--press)}.wide .b.go:hover{opacity:.88}
.wide .b kbd{background:var(--press)}.wide .go kbd{background:rgb(128 128 128/.4);color:inherit}
#side>.b{margin:0 2px 14px;flex:none;white-space:nowrap}#side>.b svg{width:18px;height:18px}
.scroll2{flex:1;overflow-y:auto;min-height:0;display:flex;flex-direction:column;gap:2px;margin:-3px;padding:3px}
.nv{display:flex;align-items:center;gap:10px;min-height:36px;padding:0 12px;border-radius:10px;color:var(--mid);font-weight:500;width:100%;flex:none}
.nv svg{width:18px;height:18px}.nv span{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.nv i{font-style:normal;font-size:13px;color:var(--soft)}.nv i.n{color:#fff;font-weight:600}
.nv:hover{background:light-dark(#e9e9ed,#1c1c1f)}.nv[aria-current]{background:light-dark(#e1e1e7,#2a2a2e);color:var(--ink);font-weight:600}
#side h3{font-size:13px;font-weight:600;color:var(--soft);padding:16px 12px 4px}
.wide #main{border-inline:1px solid var(--line);background:light-dark(#fafafb,#101012);min-height:0}
.ch{display:flex;align-items:baseline;gap:10px;padding:16px 16px 10px;min-height:56px}.ch h1{font-size:22px;line-height:1.3;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ch .soft{font-size:13px;flex:none}
.wide .find{margin:0 16px 4px;background:var(--fill);border-radius:11px;padding:0 10px}.wide .find input{min-height:38px}.wide .find svg{width:18px;height:18px}
.wide .trouble{font-size:14px}.wide #main .scroll{padding:2px 8px 24px;min-height:0}.wide .note{padding:14px 10px}
.gh{display:flex;align-items:center;gap:7px;min-height:36px;padding:10px 10px 4px;font-size:13px;color:var(--soft)}.gh b{color:var(--k)}.gh span{flex:1}.gh .link{min-height:28px;font-size:13px;margin:-4px 0;border-radius:8px}.gh .link:hover{background:var(--fill)}
.row{display:grid;grid-template-columns:32px minmax(0,1fr) auto;column-gap:11px;width:100%;padding:10px;border-radius:12px}
.row:hover{background:var(--fill)}.row[aria-current]{background:var(--surface);box-shadow:0 0 0 1px var(--line),0 2px 10px rgb(0 0 0/.06)}
.row .tile{width:32px;height:32px;border-radius:10px;grid-row:1/4}.row .tile svg{width:18px;height:18px}.row .spin{width:15px;height:15px}
.row b{font-weight:600}.row :is(b,p,small){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.row time{font-size:13px;color:var(--soft);line-height:23px}
.row p{grid-column:2/4;font-size:14px;color:var(--mid)}.row small{grid-column:2/4;font-size:13px;color:var(--soft)}
.wide #over{position:relative;inset:auto;pointer-events:auto;min-height:0}.wide .page{background:light-dark(#fff,#151517)}
.wide .bar{display:flex;gap:2px;padding:12px 14px 10px 28px;min-height:58px}.wide .bar .pill{margin-right:auto;height:28px;font-size:13px;white-space:nowrap;flex:none}.wide .bar>:last-child{justify-self:auto}
.tool{display:flex;align-items:center;gap:7px;min-height:36px;padding:0 10px;border-radius:10px;color:var(--mid);font-size:14px;font-weight:500;white-space:nowrap;text-decoration:none;flex:none}.tool svg{width:18px;height:18px}.tool:hover{background:var(--fill)}
.wide .talk{padding:4px 28px 32px;gap:20px}.wide .talk>*{width:100%;max-width:740px;margin-inline:auto}.wide .talk>.spin{width:18px}.wide .talk h2{font-size:25px}.wide .talk .soft{font-size:14px}
.wide .talk>.me{width:fit-content;max-width:min(600px,86%);margin-right:max(0px,calc(50% - 370px));margin-left:auto;padding:9px 14px}.wide .talk>.me.other{margin-left:max(0px,calc(50% - 370px));margin-right:auto}
.wide #answer{font-size:16px;scroll-margin-top:16px}.wide .md .lede{font-size:18px}.wide .key{border-radius:18px;padding:18px}.wide .key>p{font-size:17px}
.wide .pick{min-height:52px;border-radius:12px;padding:9px 14px}.wide .pick b{font-size:15px}.wide .pick small{font-size:14px;color:var(--mid)}.wide .pick:hover{box-shadow:0 0 0 2px var(--k)}.wide .pick kbd{background:light-dark(#f0f0f3,rgb(255 255 255/.12))}
.wide details summary{min-height:44px}.wide .kv{border-radius:16px}.wide .kv div{padding:10px 0}
.wide .foot{border:0;padding:10px 28px 18px}.wide .foot>*{width:100%;max-width:740px;margin-inline:auto}.wide .acts{gap:8px}.wide .acts .b{flex:none;min-height:40px;font-size:15px;border-radius:12px;padding:0 16px}
.wide .say{border-radius:16px}.wide textarea{font-size:15px;min-height:40px}.wide .say textarea{padding:9px 6px 9px 14px}.wide .send{width:40px;height:40px;border-radius:13px}
.wide .empty{height:100%;padding:40px}
.wide .shade{position:fixed;align-items:flex-start;justify-content:center;padding:14vh 16px 16px}.wide .sheet{width:min(520px,100%);border-radius:20px;padding:20px;max-height:100%}.wide .sheet::before{display:none}
.wide .sheet .b{min-height:44px;font-size:15px;border-radius:12px}.wide .o{min-height:48px;font-size:15px}.wide .o:hover{background:var(--fill)}.wide .chip{font-size:14px;min-height:42px}
.wide #say,.wide #say.top{position:fixed;inset:auto 28px 132px auto;max-width:min(520px,90vw);min-height:44px}.wide #say:not(:has(button)){padding-right:18px}.wide #say button{display:flex;align-items:center;gap:6px}.wide #say kbd{background:rgb(128 128 128/.4);color:inherit}
@media(max-width:1180px){.wide .tool span,.tool kbd{display:none}.wide .bar,.wide .talk,.wide .foot{padding-left:20px;padding-right:16px}}
@media(max-width:900px){.nv{padding:0 8px;gap:8px}#side{padding-inline:6px}#side kbd{display:none}}
@media(pointer:coarse){.wide :is(.b,.nv,.tool,.link,.pick),.wide .acts .b{min-height:44px}.wide .tool{min-width:44px;justify-content:center}kbd,#side [data-sheet=keys]{display:none}.wide .find input{min-height:44px}.wide :is(input,textarea){font-size:16px}.wide .send{width:44px;height:44px}}
`;
