// The layout of the setup wizard: the bar at the top, the steps on the left and one thing at a time on the right.
// Variables and controls are in theme.ts.
import { THEME } from './theme.ts';

export const STYLE = `${THEME}
.bar { display: flex; align-items: center; gap: 10px; height: 56px; padding: 0 24px; border-bottom: 1px solid var(--line); background: var(--surface); font-weight: 600; } .bar .right { margin-left: auto; } .bar > span { color: var(--soft); font-weight: 400; padding-left: 10px; border-left: 1px solid var(--line); }
.shell { display: grid; grid-template-columns: 220px minmax(0, 680px); gap: 64px; max-width: 1040px; margin: 0 auto; padding: 48px 24px 96px; }
.stepper { position: sticky; top: 48px; align-self: start; } .stepper li { position: relative; padding-bottom: 6px; }
.stepper li:not(:last-child)::after { content: ""; position: absolute; left: 21px; top: 38px; bottom: 0; width: 1px; background: var(--line); }
.stepper a, .stepper .off { display: flex; gap: 12px; align-items: center; padding: 7px 10px; border-radius: 6px; color: var(--soft); } .stepper a:hover { background: var(--subtle); text-decoration: none; color: var(--ink); }
.stepper a[aria-current] { color: var(--ink); font-weight: 600; background: var(--subtle); } .stepper small { margin-left: auto; font-size: 12px; font-weight: 400; color: var(--soft); }
.stepper i { flex: none; width: 22px; height: 22px; border-radius: 50%; border: 1px solid var(--edge); background: var(--surface); display: grid; place-items: center; font: 600 12px/1 system-ui, sans-serif; }
.stepper .done i { background: var(--ok-pale); border-color: transparent; color: var(--ok); } .stepper i .icon { width: 13px; height: 13px; stroke-width: 2.5; } .stepper a[aria-current] i { background: var(--go); border-color: var(--go); color: var(--go-ink); }
.at { display: none; }

h1 { font-size: 24px; line-height: 1.35; } .lead { color: var(--soft); margin-top: 6px; max-width: 46em; text-wrap: pretty; } h1 + .card, .lead + .card, .lead + [data-load] { margin-top: 24px; }
main > .say:first-child { margin: 0 0 24px; } .card > .in { padding: 20px 24px; } .card h2 { font-size: 15px; } .card h2 + p { margin-top: 4px; } .card h2 ~ form, .card h2 ~ .end, .card h2 ~ .steps { margin-top: 18px; } h2 + [data-load], h2 ~ p + .copy { margin-top: 12px; }
.onward, .end.onward:first-child { margin-top: 24px; } .aside { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 20px; margin-top: 20px; font-size: 13px; color: var(--soft); } .aside a { color: var(--soft); text-decoration: underline; text-underline-offset: 3px; text-decoration-color: var(--edge); } .aside a:hover { color: var(--ink); }

.map { display: block; width: 100%; margin-top: 24px; background: var(--surface); border: 1px solid var(--line); border-radius: 8px; } .map text { font-size: 12.5px; fill: var(--ink); font-weight: 500; } .map .sub { fill: var(--soft); font-size: 11.5px; font-weight: 400; }
.map g > rect { fill: var(--bg); stroke: var(--line); } .map .mid > rect { stroke: var(--edge); fill: var(--surface); } .map .wire { fill: none; stroke: var(--edge); stroke-width: 1.5; } .map .icon { color: var(--soft); }

@media (max-width: 860px) { .shell { display: block; padding: 20px 16px 64px; } .bar { padding: 0 16px; } .stepper { position: static; } .stepper ol { display: flex; gap: 4px; } .stepper li { flex: 1; padding: 0; } .stepper li::after { display: none; }
  .stepper a { padding: 8px 0; background: none !important; } .stepper a > * { display: none; } .stepper a::before { content: ""; flex: 1; height: 4px; border-radius: 2px; background: var(--line); } .stepper .done a::before { background: var(--ok); } .stepper a[aria-current]::before { background: var(--ink); }
  .at { display: block; color: var(--soft); font-size: 13px; margin: 2px 0 20px; } h1 { font-size: 21px; } .card > .in { padding: 16px; } .rows > li { flex-wrap: wrap; } .rows .grow { flex: 1 1 70%; } .rows > li > .r { margin-left: 28px; } }
`;
