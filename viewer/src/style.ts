// The viewer's CSS, added once per page. Light, or dark with data-theme="dark" on .pa; text inherits the page's font. Theme with the --pa-* variables
// on .pa (or on the page: the defaults fall back to the page's --ink, --mute, --rule, --card, --c1).
export const CSS = `
.pa-stip{position:fixed;z-index:50;max-width:min(30rem,calc(100vw - 16px));background:var(--pa-card,#fff);color:var(--pa-ink,#222);
  border:1px solid var(--pa-rule,#ddd);border-radius:8px;padding:8px 11px;font:13px/1.45 system-ui,sans-serif;box-shadow:0 4px 18px rgba(0,0,0,.12);pointer-events:none}
.pa-stip p{margin:.3rem 0 0}.pa-stex{overflow-x:auto;margin:.2rem 0}.pa-stex .katex-display{margin:.3rem 0}

.pa{--pa-ink:var(--ink,#333);--pa-mute:var(--mute,#6b6b6b);--pa-rule:var(--rule,#d8d8d8);--pa-card:var(--card,#fff);
  --pa-accent:var(--c1,#1f6feb);--pa-ok:#1a7f37;--pa-bad:#c2410c;--pa-stage:#d9dfe6;--pa-hud:#ffffffd9;--pa-hud-ink:#222;
  color:var(--pa-ink);font-size:14px;line-height:1.4;position:relative}
.pa[data-theme=dark]{--pa-ink:#e8eaed;--pa-mute:#9aa0a6;--pa-rule:#3a4048;--pa-card:#17191d;--pa-accent:#4493f8;--pa-ok:#3fb950;
  --pa-bad:#f0883e;--pa-stage:#1d2127;--pa-hud:#0c0e11d9;--pa-hud-ink:#e8eaed;color-scheme:dark}
.pa *{box-sizing:border-box}
.pa button,.pa select{font:inherit;color:inherit}
.pa .pa-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap}
.pa :focus-visible{outline:2px solid var(--pa-accent);outline-offset:2px}
.pa-tablist{display:flex;flex-wrap:wrap;gap:4px 6px;align-items:center;margin:0 0 .5rem}
.pa-grp{font-size:12px;color:var(--pa-mute);margin:0 2px 0 8px}.pa-grp:first-child{margin-left:0}
.pa-tab{background:var(--pa-card);border:1px solid var(--pa-rule);border-radius:999px;padding:3px 11px;min-height:30px;cursor:pointer}
.pa-tab:hover{border-color:var(--pa-accent)}.pa-tab[data-selected]{background:var(--pa-accent);border-color:var(--pa-accent);color:#fff}
.pa-filters{display:flex;flex-direction:column;gap:5px;margin:0 0 .5rem}
.pa-filter{display:flex;flex-wrap:wrap;align-items:center;gap:4px 8px}.pa-filter[hidden]{display:none}
.pa-flab{font-size:12px;color:var(--pa-mute);min-width:5.5em}
.pa-chips{display:flex;flex-wrap:wrap;gap:4px}
.pa-chips button{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--pa-rule);background:var(--pa-card);border-radius:999px;
  padding:2px 10px;min-height:28px;cursor:pointer}
.pa-chips button small{font-variant-numeric:tabular-nums;color:var(--pa-mute);min-width:2ch;text-align:right}
.pa-chips button[data-state=on]{background:var(--pa-ink);border-color:var(--pa-ink);color:var(--pa-card)}.pa-chips button[data-state=on] small{color:var(--pa-card);opacity:.8}
.pa-chips button:disabled{opacity:.42;cursor:default}
.pa-range{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.pa-rctl{position:relative;width:200px;height:22px;display:flex;align-items:center}
.pa-rtrack{flex:1;height:4px;border-radius:2px;background:var(--pa-rule)}.pa-rrange{height:100%;background:var(--pa-ink);border-radius:2px}
.pa-rthumb{width:16px;height:16px;border-radius:50%;background:var(--pa-card);border:2px solid var(--pa-ink);cursor:grab}
.pa-rval{font-variant-numeric:tabular-nums;min-width:12ch}.pa-range small{color:var(--pa-mute);font-variant-numeric:tabular-nums}
.pa-bar{display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px;margin:0 0 .4rem}
.pa-bar button,.pa-tog select,.pa-bar select{border:1px solid var(--pa-rule);background:var(--pa-card);border-radius:6px;min-height:28px;padding:0 9px;cursor:pointer}
.pa-play{width:4.4em;padding:0!important;text-align:center}
.pa-count,.pa-load{color:var(--pa-mute);font-variant-numeric:tabular-nums}.pa-sp{flex:1}
.pa-desc{color:var(--pa-mute);margin:0 0 .5rem;min-height:1.4em}
.pa-grid{display:grid;grid-template-columns:repeat(var(--pa-cols,4),minmax(0,1fr));gap:8px;margin:0 0 .8rem}
@media (max-width:760px){.pa-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
.pa-tile{border:2px solid transparent;border-radius:8px;padding:2px;cursor:pointer}.pa-tile[aria-selected=true]{border-color:var(--pa-accent)}
.pa-tile[hidden]{display:none}
.pa-stage{position:relative;border-radius:6px;overflow:hidden;background:var(--pa-stage)}
.pa-gl{display:block;width:100%;touch-action:none;cursor:grab}
.pa-thud,.pa-hud{position:absolute;left:6px;top:6px;font-size:12px;line-height:1.4;color:var(--pa-hud-ink);background:var(--pa-hud);border-radius:5px;padding:2px 7px;pointer-events:none;font-variant-numeric:tabular-nums}
.pa-hud{font-size:13px;padding:5px 9px;max-width:calc(100% - 16px)}
.pa-cap{font-size:13px;line-height:1.35;margin-top:3px;min-height:2.7em}
.pa-tag.ok{color:var(--pa-ok);font-weight:600}.pa-tag.bad{color:var(--pa-bad);font-weight:600}
.pa-ihead{font-size:15px;margin:0 0 .35rem;display:flex;align-items:center;gap:6px}.pa-ihead[hidden]{display:none}.pa-dim{color:var(--pa-mute)}
.pa-copy,.pa-tcopy{display:inline-flex;align-items:center;justify-content:center;flex:none;width:26px;height:26px;padding:0;border-radius:6px;cursor:pointer}
.pa-copy{border:1px solid transparent;background:transparent;color:var(--pa-mute)}.pa-copy:hover{border-color:var(--pa-rule);color:var(--pa-ink)}
.pa-copy[hidden]{display:none}.pa-copy.done,.pa-tcopy.done{color:var(--pa-ok)}
.pa-tcopy{position:absolute;right:6px;top:6px;width:24px;height:24px;border:0;font-size:13px;color:var(--pa-hud-ink);background:var(--pa-hud);opacity:0;transition:opacity .15s}
.pa-tile:hover .pa-tcopy,.pa-tile:focus-within .pa-tcopy,.pa-tcopy.done{opacity:1}
@media (hover:none){.pa-tcopy{opacity:.85}}
.pa-pbar{position:absolute;left:0;right:0;bottom:0;padding:22px 10px 4px;background:linear-gradient(#0000,#000b);color:#fff;opacity:0;transition:opacity .25s;pointer-events:none}
.pa-pbar>*{pointer-events:auto}.pa-big.show .pa-pbar,.pa-big:not(.playing) .pa-pbar,.pa-pbar:focus-within{opacity:1}
.pa-big:not(.show).playing .pa-gl{cursor:none}
.pa-t{display:block;width:100%;margin:0;accent-color:#ff3b30;min-height:18px;cursor:pointer}
.pa-prow{display:flex;align-items:center;gap:2px}
.pa-pbar button svg,.pa-flash svg{display:block;margin:auto}.pa-pbar button{background:transparent;border:0;color:#fff;font-size:17px;min-width:38px;min-height:34px;padding:0 8px;border-radius:6px;cursor:pointer}
.pa-pbar button:hover{background:#ffffff26}
.pa-time{margin-left:6px;font-variant-numeric:tabular-nums;white-space:nowrap;min-width:15ch}
.pa-pbar select{background:#0006;color:#fff;border:1px solid #fff6;min-height:28px;border-radius:5px}
.pa-flash{position:absolute;left:50%;top:50%;width:64px;height:64px;margin:-32px 0 0 -32px;border-radius:50%;background:#0008;color:#fff;font-size:28px;
  display:flex;align-items:center;justify-content:center;opacity:0;pointer-events:none}
.pa-flash.go{animation:ncf .5s ease-out}@keyframes ncf{from{opacity:1;transform:scale(.8)}to{opacity:0;transform:scale(1.3)}}
.pa-big:fullscreen{border-radius:0;background:#000}

.pa kbd{font:11px ui-monospace,monospace;border:1px solid var(--pa-rule);border-bottom-width:2px;border-radius:4px;padding:0 4px;background:var(--pa-card)}
.pa-tog{display:flex;flex-wrap:wrap;align-items:center;gap:4px 12px;margin:0 0 .4rem;color:var(--pa-mute)}
.pa-tog label{display:inline-flex;gap:5px;align-items:center}
.pa-plot{display:block;width:100%;margin:2px 0 6px;cursor:crosshair;color:var(--pa-ink)}.pa-plot[hidden]{display:none}
.pa-help{border:1px solid var(--pa-rule);border-radius:10px;padding:16px 20px;max-width:520px;color:var(--pa-ink);background:var(--pa-card)}
.pa-help h2{font-size:16px;margin:0 0 8px}.pa-help dl{display:grid;grid-template-columns:auto 1fr;gap:4px 14px;margin:0 0 10px}
.pa-help dt{text-align:right;white-space:nowrap}.pa-help dd{margin:0}.pa-help p{color:var(--pa-mute);font-size:13px}
.pa-help button{border:1px solid var(--pa-rule);background:var(--pa-card);border-radius:6px;padding:4px 12px;cursor:pointer}
.pa-err{color:var(--pa-bad)}
.pa-views{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:10px}
@media (max-width:820px){.pa-views{grid-template-columns:minmax(0,1fr)}}
.pa-vt{position:absolute;right:8px;top:6px;font-weight:600;font-size:13px;color:var(--pa-hud-ink);background:var(--pa-hud);border-radius:5px;padding:3px 8px;pointer-events:none}
.pa-ohud{max-width:calc(100% - 130px)}.pa-ohud[hidden]{display:none}
.pa-cbar{position:absolute;left:8px;bottom:8px;display:flex;align-items:center;gap:6px;font-size:12px;color:var(--pa-hud-ink);background:var(--pa-hud);border-radius:5px;padding:3px 7px;pointer-events:none}
.pa-cbar i{display:block;width:90px;height:9px;border-radius:2px;background:linear-gradient(90deg,#fff5b4,#fec44f,#f46d43,#d73027,#800026)}
.pa-label{position:absolute;transform:translate(8px,-50%);font-size:12px;line-height:1.2;background:var(--pa-hud);border-left:3px solid;padding:1px 5px;border-radius:3px;pointer-events:none;white-space:nowrap;color:var(--pa-hud-ink)}
@media (prefers-reduced-motion:reduce){.pa-pbar,.pa-tcopy{transition:none}.pa-flash.go{animation:none}}
`;

/** Every .pa-* selector under .pa, so the host page's own rules (".content button {...}") do not restyle the viewer. */
const SCOPED = CSS.replace(/(^|[{},])(\s*)\.pa-/g, "$1$2.pa .pa-");

export function addStyle(): void {
  if (document.getElementById("pa-css")) return;
  const st = document.createElement("style");
  st.id = "pa-css";
  st.textContent = SCOPED;
  document.head.appendChild(st);
}
