// The style of the page; the rules are in section 5 of docs/style.md, about the task page. No text smaller than 13px,
// nothing to tap smaller than 44px, dark mode follows the system.
// One color for each kind of task (KINDS), only on its icon and name; everything else is gray, with size and space
// showing what matters.
const TOKENS = `
:root{color-scheme:light dark;
--bg:light-dark(#f3f3f5,#0a0a0b);--surface:light-dark(#fff,#18181a);--fill:light-dark(#f0f0f3,#29292c);--press:light-dark(#e5e5ea,#363639);
--ink:light-dark(#131316,#f3f3f5);--mid:light-dark(#46464d,#c9c9cf);--soft:light-dark(#66666e,#a9a9b1);--line:light-dark(#ececf0,#2a2a2d);
--go:light-dark(#131316,#f3f3f5);--goink:light-dark(#fff,#131316);--accent:light-dark(#0b5cc0,#7ab5ff);
--glass:light-dark(rgb(255 255 255/.86),rgb(36 36 39/.86));--lift:0 0 0 .5px light-dark(rgb(0 0 0/.08),rgb(255 255 255/.12)),0 8px 28px light-dark(rgb(20 20 40/.14),rgb(0 0 0/.55))}
.amber{--k:light-dark(#8a5200,#f3b95c);--kp:light-dark(#fff0d2,#36280f)}
.blue{--k:light-dark(#0b5cc0,#7ab5ff);--kp:light-dark(#e4efff,#152a45)}
.red{--k:light-dark(#bd2418,#ff9288);--kp:light-dark(#ffe8e5,#3d1b18)}
.violet{--k:light-dark(#6538c0,#bda2ff);--kp:light-dark(#eee8ff,#2a2047)}
.green{--k:light-dark(#146c45,#55cf95);--kp:light-dark(#dff5e9,#12301f)}
.gray{--k:var(--soft);--kp:var(--fill)}
`;

const BASE = `
*{box-sizing:border-box;min-width:0}
[hidden]{display:none!important}
html,body{height:100%}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.5 system-ui,-apple-system,"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif;overflow:hidden;
-webkit-font-smoothing:antialiased;-webkit-tap-highlight-color:transparent;-webkit-text-size-adjust:100%}
#app{position:relative;height:100vh;height:100dvh;max-width:480px;margin:0 auto;overflow:hidden;background:var(--bg)}
#main{height:100%;display:flex;flex-direction:column}
#over{position:absolute;inset:0;pointer-events:none;z-index:3}#over>*{pointer-events:auto}
button,input,textarea{font:inherit;color:inherit}
button{border:0;background:none;padding:0;text-align:inherit}button,summary{cursor:pointer}button:disabled{opacity:.45}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
h1,h2,h3,h4,p,ul,ol{margin:0}
h1{font-size:32px;line-height:1.2;font-weight:700;letter-spacing:-.01em}
h2{font-size:22px;line-height:1.35;font-weight:700;letter-spacing:-.005em;overflow-wrap:anywhere}
a{color:var(--accent)}
svg{width:20px;height:20px;flex:none;fill:none;stroke:currentColor;stroke-width:1.9;stroke-linecap:round;stroke-linejoin:round}
.soft{color:var(--soft);font-size:15px}.grow{flex:1}
.spin{width:18px;height:18px;border-radius:50%;border:2.5px solid var(--k,var(--soft));border-right-color:transparent;animation:spin 1s linear infinite}
@keyframes spin{to{transform:rotate(1turn)}}
.tile{display:grid;place-items:center;width:38px;height:38px;border-radius:12px;background:var(--kp);color:var(--k);flex:none}
.tile.s{width:26px;height:26px;border-radius:8px}.tile.s svg{width:16px;height:16px}.tile.s .spin{width:13px;height:13px;border-width:2px}
.b{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:46px;padding:8px 18px;border-radius:14px;background:var(--fill);font-weight:600;line-height:1.3;text-align:center;text-decoration:none;color:var(--ink);transition:background .15s,transform .15s}
.b:active{background:var(--press);transform:scale(.98)}
.b.go{background:var(--go);color:var(--goink)}.b.no{color:light-dark(#bd2418,#ff9288)}.b.wide{width:100%}
.i{width:44px;height:44px;display:grid;place-items:center;flex:none;border-radius:50%}.i:active{background:var(--fill)}
.link{min-height:44px;padding:0 6px;font-size:15px;font-weight:600;color:var(--mid);display:inline-flex;align-items:center;gap:3px;flex:none}.link svg{width:16px;height:16px}
`;

const LIST = `
.scroll{flex:1;overflow-y:auto;overscroll-behavior:contain;padding-bottom:calc(120px + env(safe-area-inset-bottom));-webkit-mask-image:linear-gradient(transparent,#000 10px);mask-image:linear-gradient(transparent,#000 10px)}
.top{display:flex;align-items:center;gap:8px;padding:calc(18px + env(safe-area-inset-top)) 12px 0 20px}
.face span{display:grid;place-items:center;width:36px;height:36px;border-radius:50%;background:var(--press);color:var(--mid);font-size:15px;font-weight:700}
.sum{display:flex;align-items:center;justify-content:space-between;padding:0 14px 8px 20px;min-height:44px}
.trouble{margin:4px 16px 10px;padding:11px 16px;border-radius:14px;background:light-dark(#fff0d2,#36280f);color:light-dark(#8a5200,#f3b95c);font-size:15px}
.note{padding:16px 20px;font-size:14px}
.g{display:flex;align-items:center;gap:7px;min-height:44px;padding:14px 16px 4px 20px;font-size:15px}
.g [data-fold]{display:flex;align-items:center;gap:7px;min-height:44px;flex:1;margin:-8px 0;font-weight:700}
.g .link{margin:-8px 0}.g span{color:var(--soft);font-weight:500}.g [data-fold] svg{width:16px;height:16px;color:var(--soft)}
.card{margin:0 16px 12px;border-radius:20px;background:var(--surface);overflow:hidden}
.sw{position:relative;overflow:hidden}
.sw+.sw:not(.solo)::before{content:"";position:absolute;top:0;left:66px;right:0;height:1px;background:var(--line);z-index:1}
.under{position:absolute;inset:0;display:flex;visibility:hidden;font-size:15px;font-weight:600}
.under span{flex:1;display:flex;align-items:center;gap:7px;padding:0 22px;background:var(--kp);color:var(--k)}.under span:last-child{justify-content:flex-end}
.sw.mv .under{visibility:visible}
.t{position:relative;background:var(--surface);touch-action:pan-y}.sw:not(.drag) .t{transition:transform .18s}
.line{display:flex;align-items:center}
.open{flex:1;display:grid;grid-template-columns:38px minmax(0,1fr) auto;column-gap:12px;align-items:start;width:100%;padding:14px 16px;min-height:66px}
.open .tile{grid-row:1/4}
.open b{font-weight:600;line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.open time{font-size:13px;line-height:22px;color:var(--soft)}
.open p{grid-column:2/4;font-size:15px;line-height:1.45;color:var(--mid);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere}
.open small{grid-column:2/4;font-size:13px;line-height:1.5;margin-top:2px;color:var(--soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.open small i{font-style:normal;font-weight:600;color:var(--k)}
.open:not(:last-child){padding-right:4px}
.ring{width:52px;align-self:stretch;min-height:44px;display:grid;place-items:center;flex:none;color:var(--k)}
.ring span{width:28px;height:28px;border-radius:50%;border:2px solid light-dark(#c3c3cb,#55555b);display:grid;place-items:center;transition:background .15s,border-color .15s}
.ring svg{width:16px;height:16px;stroke-width:2.6;opacity:0}
.ring:active span,.ring.on span{background:var(--k);border-color:var(--k);color:var(--surface)}.ring:active svg,.ring.on svg{opacity:1}
.solo .open{grid-template-columns:26px minmax(0,1fr) auto;column-gap:9px;padding:16px 18px 4px}.sum+.g{padding-top:0}
.solo .tile{grid-row:auto}
.solo .kind{align-self:center;font-size:14px;color:var(--soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.solo .kind i{font-style:normal;font-weight:700;color:var(--k)}
.solo .open time{line-height:26px}
.solo .open b{grid-column:1/4;margin-top:10px;font-size:18px;line-height:1.4;white-space:normal;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow-wrap:anywhere}
.solo .open p{grid-column:1/4;margin-top:3px;font-size:16px;line-height:1.5;-webkit-line-clamp:3}
.quick{display:flex;gap:8px;flex-wrap:wrap;padding:12px 16px 16px}.quick:empty{padding:0 0 12px}.quick .b{flex:1 1 40%}
.find{margin:12px 16px 4px;display:flex;align-items:center;gap:8px;padding:0 14px;border-radius:14px;background:light-dark(#e7e7eb,#202023);color:var(--soft)}
.find input::-webkit-search-cancel-button{filter:grayscale(1)}.find input{flex:1;border:0;outline:0;background:none;min-height:46px;padding:0;color:var(--ink);-webkit-appearance:none}.find:focus-within{outline:2px solid var(--accent)}
.chips{display:flex;overflow-x:auto;padding:0 12px;scrollbar-width:none;flex:none}.chips::-webkit-scrollbar{display:none}
.chip{border:4px solid transparent;background:var(--surface) padding-box;border-radius:24px;min-height:46px;padding:0 14px;font-size:15px;font-weight:500;white-space:nowrap;flex:none}
.chip span{color:var(--soft);margin-left:3px}.chip[aria-pressed=true]{background:var(--go) padding-box;color:var(--goink)}.chip[aria-pressed=true] span{color:inherit;opacity:.7}
nav{position:absolute;z-index:2;left:0;right:0;bottom:0;display:flex;justify-content:center;gap:10px;padding:36px 16px calc(14px + env(safe-area-inset-bottom));background:linear-gradient(transparent,var(--bg) 78%);pointer-events:none}
nav>*{pointer-events:auto;background:var(--glass);box-shadow:var(--lift);-webkit-backdrop-filter:blur(20px);backdrop-filter:blur(20px)}
.tabs{display:flex;padding:5px;border-radius:32px;flex:0 1 330px}
.tab{flex:1 1 auto;display:flex;align-items:center;justify-content:center;gap:5px;min-height:48px;padding:0 6px;border-radius:26px;font-size:15px;font-weight:600;color:var(--soft);white-space:nowrap}
.tab[aria-current=page]{background:light-dark(rgb(0 0 0/.07),rgb(255 255 255/.13));color:var(--ink)}
.n{min-width:20px;padding:0 6px;border-radius:10px;background:#d92d20;color:#fff;font-size:13px;line-height:20px;text-align:center}
.plus{width:58px;height:58px;border-radius:50%;display:grid;place-items:center;background:var(--go);color:var(--goink);flex:none;transition:transform .15s}.plus svg{width:24px;height:24px}.plus:active{transform:scale(.94)}
.empty{flex:1;display:grid;align-content:center;justify-items:center;gap:8px;text-align:center;padding:72px 36px 120px;color:var(--soft)}
.empty .tile{width:76px;height:76px;border-radius:50%;margin-bottom:10px}.empty .tile svg{width:34px;height:34px}
.empty h2{color:var(--ink)}.empty p{text-wrap:balance}.empty .b{margin-top:16px}.empty .b:not(.go){background:var(--surface)}
.empty code{font-size:16px;color:var(--ink);font-weight:600}
.bone{height:150px;margin:0 16px 12px;border-radius:20px;background:var(--surface);animation:bone 1.4s ease-in-out infinite alternate}.bone.s{height:72px}@keyframes bone{to{opacity:.45}}
`;

const DETAIL = `
.page{position:absolute;inset:0;background:light-dark(#fff,#0f0f11);display:flex;flex-direction:column}
.bar{display:grid;grid-template-columns:1fr auto 1fr;align-items:center;padding:calc(6px + env(safe-area-inset-top)) 8px 4px}.bar>:last-child{justify-self:end;display:flex}
.pill{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 13px 0 10px;border-radius:16px;background:var(--kp);color:var(--k);font-size:14px;font-weight:600}.pill svg{width:16px;height:16px}.pill .spin{width:13px;height:13px;border-width:2px}
.flow{display:flex;align-items:center;gap:12px;padding:0 14px 0 20px;font-size:14px;color:var(--soft)}
progress{flex:1;height:4px;border:0;border-radius:2px;overflow:hidden;background:var(--fill);-webkit-appearance:none;appearance:none}progress::-webkit-progress-bar{background:var(--fill)}progress::-webkit-progress-value{background:var(--ink);border-radius:2px}progress::-moz-progress-bar{background:var(--ink)}
.talk{flex:1;overflow-y:auto;overscroll-behavior:contain;padding:10px 20px 28px;display:flex;flex-direction:column;gap:18px;overflow-wrap:anywhere}.talk>*{flex:none}
.name p{margin-top:5px}
.me{background:var(--fill);border-radius:20px 20px 6px 20px;padding:11px 16px;align-self:flex-end;max-width:86%;white-space:pre-wrap}
.me.other{align-self:flex-start;border-radius:20px 20px 20px 6px}.who{font-size:13px;font-weight:600;color:var(--soft);margin-bottom:2px}
#answer{display:grid;gap:18px;scroll-margin-top:84px;font-size:17px;line-height:1.65}
.key{display:grid;gap:14px;border-radius:24px;padding:18px 16px 16px;background:var(--kp)}.key>p{padding:0 4px;font-size:18px;line-height:1.5;font-weight:600}
.md{display:grid;gap:14px}.md>*{max-width:100%}.md .lede{font-size:19px;line-height:1.5;font-weight:600}
.md h4{font-size:18px;line-height:1.4;margin-top:6px}.md ul,.md ol{padding-left:24px}.md li+li{margin-top:5px}.md li::marker{color:var(--soft)}
.md blockquote{margin:0;padding-left:14px;border-left:3px solid var(--press);color:var(--mid)}.md hr{width:100%;border:0;border-top:1px solid var(--line)}
code,pre{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:14.5px}code{background:var(--fill);border-radius:6px;padding:2px 6px}
pre{margin:0;overflow-x:auto;background:var(--fill);border-radius:16px;padding:14px 16px;line-height:1.6;overflow-wrap:normal}pre code{background:none;padding:0}
.wide:not(.b){overflow-x:auto}table{border-collapse:collapse;font-size:15px;line-height:1.5;overflow-wrap:normal;min-width:60%}
th,td{padding:10px 20px 10px 0;text-align:left;vertical-align:top;border-bottom:1px solid var(--line)}th{color:var(--soft);font-size:14px;font-weight:500;padding-top:0}
details{border-top:1px solid var(--line)}
details summary{color:var(--mid);font-size:15px;font-weight:500;min-height:50px;display:flex;align-items:center;justify-content:space-between;list-style:none}
details summary::-webkit-details-marker{display:none}details summary svg{width:18px;height:18px;color:var(--soft);transition:transform .15s}details[open] summary svg{transform:rotate(90deg)}
details ul{padding:0 0 14px;list-style:none;color:var(--mid);font-size:15px}details li+li{margin-top:5px}
.kv{border-radius:20px;background:var(--fill);padding:4px 18px}.kv div{padding:12px 0}.kv div+div{border-top:1px solid light-dark(#e2e2e7,#39393d)}
.kv span{display:block;color:var(--soft);font-size:14px;margin-bottom:1px}.kv p{white-space:pre-wrap}
.talk h3{font-size:17px}.runs{margin-top:6px}.runs>*{display:flex;align-items:center;gap:12px;width:100%;min-height:52px;padding:8px 0;border-bottom:1px solid var(--line);font-size:15px}.runs time{color:var(--soft);font-size:13px;flex:none}
.picks{display:grid;gap:10px}
.pick{display:flex;align-items:center;gap:12px;width:100%;min-height:58px;padding:11px 12px 11px 16px;border-radius:16px;background:light-dark(#fff,rgb(255 255 255/.09));transition:background .15s,transform .15s}.pick:active{background:var(--press);transform:scale(.985)}
.pick b{display:block;font-weight:600;font-size:17px;line-height:1.4}.pick small{display:block;font-size:15px;line-height:1.45;color:var(--soft);margin-top:1px}.pick svg{color:var(--soft);width:18px;height:18px}
.ask{display:grid;gap:8px;margin-bottom:16px}.own{border:0;border-radius:16px;padding:11px 16px;background:light-dark(#fff,rgb(255 255 255/.09))}.own:focus{outline:2px solid var(--accent)}details pre{margin-bottom:14px}.pick[role]>i{display:grid;place-items:center;flex:none;width:24px;height:24px;border-radius:50%;box-shadow:inset 0 0 0 2px var(--soft)}.pick[role=checkbox]>i{border-radius:7px}.pick[aria-checked=true]>i{background:var(--go);box-shadow:none}.pick[aria-checked=true] svg{color:var(--goink)}
.foot{padding:10px 16px calc(14px + env(safe-area-inset-bottom));display:grid;gap:10px;border-top:1px solid var(--line)}
.acts{display:flex;gap:10px;flex-wrap:wrap}.acts .b{flex:1 1 34%;min-height:50px;border-radius:16px;font-size:17px}.acts .b.go{flex-grow:1.6}
.say{display:flex;align-items:flex-end;background:var(--fill);border-radius:25px;padding:3px}.say:focus-within{outline:2px solid var(--accent)}
.say textarea{flex:1;border:0;outline:0;background:none;padding:10px 6px 10px 16px}
.send{width:44px;height:44px;border-radius:50%;background:var(--go);color:var(--goink);display:grid;place-items:center;flex:none}
textarea:placeholder-shown+.send{background:var(--press);color:var(--soft)}
textarea{width:100%;font-size:16px;line-height:1.5;resize:none;max-height:40vh;min-height:44px}
`;

const OVER = `
.shade{position:absolute;inset:0;background:rgb(0 0 0/.42);z-index:4;display:flex;align-items:flex-end}
.sheet{background:light-dark(#fff,#1c1c1f);width:100%;border-radius:28px 28px 0 0;padding:10px 16px calc(16px + env(safe-area-inset-bottom));display:grid;gap:2px;max-height:88%;overflow-y:auto}
.sheet::before{content:"";width:38px;height:5px;border-radius:3px;background:var(--press);justify-self:center;margin-bottom:12px}
.sheet h2{font-size:20px;padding:2px 6px 8px}.sheet>p{padding:0 6px 10px}
.sheet form{display:grid;gap:12px}.sheet form p{padding:0 6px}.sheet form textarea{border:0;outline:0;border-radius:18px;background:var(--fill);padding:14px 16px;min-height:128px}.sheet form textarea:focus{outline:2px solid var(--accent)}
.sheet .b{min-height:52px;border-radius:16px;font-size:17px}.sheet>.b{margin-top:10px}
.o{display:flex;align-items:center;gap:14px;min-height:58px;padding:0 6px;border-radius:14px;text-decoration:none;color:var(--ink);font-size:17px}.o span:not(.tile){margin-left:auto;color:var(--soft);font-size:15px}.o:active{background:var(--fill)}
#say{position:absolute;left:16px;right:16px;bottom:calc(92px + env(safe-area-inset-bottom));background:light-dark(#232327,#f3f3f5);color:light-dark(#fff,#131316);border-radius:18px;padding:3px 6px 3px 18px;display:flex;gap:8px;align-items:center;z-index:5;min-height:50px;box-shadow:var(--lift);font-size:15px}
#say.top{bottom:auto;top:calc(58px + env(safe-area-inset-top))}#say span{flex:1;padding:8px 0}#say button{font-weight:700;min-height:44px;padding:0 12px}
@media(min-width:481px){#app{border-inline:1px solid var(--line)}}
@media(prefers-reduced-motion:reduce){*,*::before{animation:none!important;transition:none!important}}
`;

export const CSS = [TOKENS, BASE, LIST, DETAIL, OVER].join('');
