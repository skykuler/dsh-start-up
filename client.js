'use strict'
/**
 * DSH Start-Up — client half.
 *  - shell.overlay: live startup progress with a wall-clock timer from host
 *    process launch to the moment the workspace becomes enterable.
 *  - settings.section: entry timing, module switches, automatic-check
 *    frequency and the last startup's stage-by-stage timing breakdown.
 */
window.__ModuleLoader__.load({
  id: 'dsh-start-up',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef } = React
    const API = '/start-up'

    const CSS = `
      /* ── Start-Up 0.2.9 · midnight / porcelain ───────────────────────── */
      /* Startup surfaces intentionally use their own ink palette.            */
      .dsu-root{position:fixed;inset:0;z-index:2147483647;display:flex;box-sizing:border-box;padding:16px;overflow:auto;color:#edf2f8;background:radial-gradient(920px 540px at 11% -8%,rgba(100,132,205,.24),transparent 64%),radial-gradient(780px 480px at 100% 108%,rgba(73,139,140,.12),transparent 68%),#090d14;font-family:"Segoe UI Variable Text","Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;font-size:13px;line-height:1.6;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased;cursor:default;user-select:none}
      .dsu-root::before{content:"";position:absolute;inset:0;pointer-events:none;opacity:.18;background-image:radial-gradient(rgba(189,205,231,.55) .55px,transparent .7px);background-size:18px 18px;-webkit-mask-image:linear-gradient(to bottom,#000,transparent 66%);mask-image:linear-gradient(to bottom,#000,transparent 66%)}
      .dsu-root *{box-sizing:border-box}
      .dsu-shell,.dsu-picker{position:relative;width:100%;margin:auto;animation:dsu-enter .42s cubic-bezier(.2,.72,.25,1) both}
      .dsu-shell{width:min(960px,100%)}
      .dsu-picker{width:min(1000px,100%)}
      @keyframes dsu-enter{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
      @keyframes dsu-spin{to{transform:rotate(360deg)}}
      @keyframes dsu-breathe{0%,100%{opacity:.5}50%{opacity:.9}}
      .dsu-top{display:flex;align-items:flex-start;justify-content:space-between;gap:28px;margin-bottom:16px}
      .dsu-intro{min-width:0;max-width:690px}
      .dsu-brandline{display:flex;align-items:center;gap:9px;margin-bottom:10px}
      .dsu-mark{display:inline-flex;align-items:flex-end;justify-content:center;gap:2px;flex:none;width:22px;height:22px;padding:4px 5px;border-radius:7px;background:linear-gradient(145deg,#dce8fa,#9db8e0);box-shadow:inset 0 1px 0 rgba(255,255,255,.55),0 2px 6px rgba(0,0,0,.22)}
      .dsu-mark i{display:block;width:2px;border-radius:1px;background:#152033}
      .dsu-mark i:nth-child(1){height:6px;opacity:.62}
      .dsu-mark i:nth-child(2){height:11px;opacity:.86}
      .dsu-mark i:nth-child(3){height:8px}
      .dsu-brand{font-size:10.5px;line-height:1;letter-spacing:.18em;font-weight:700;color:#9fb2cb;margin:0}
      .dsu-title{font-size:32px;line-height:1.24;font-weight:640;letter-spacing:-.028em;color:#f3f6fb;margin:0}
      .dsu-sub{font-size:13px;line-height:1.68;color:#98a9bd;margin-top:7px}
      .dsu-score{display:flex;flex-direction:column;align-items:flex-end;flex:none;padding-top:33px}
      .dsu-percent{display:flex;align-items:baseline;font-size:15px;line-height:1.25;font-weight:650;letter-spacing:.01em;color:#a8b9cf;font-variant-numeric:tabular-nums;white-space:nowrap}
      .dsu-progress-label{margin-right:7px;font-size:11px;font-weight:600;letter-spacing:.06em;color:#73869e}
      .dsu-percent-unit{font-size:11px;font-weight:550;color:#8194ac;margin-left:2px}
      .dsu-timer{font-size:24px;line-height:1.28;font-weight:620;letter-spacing:-.018em;color:#edf2fa;margin-top:3px;white-space:nowrap;font-variant-numeric:tabular-nums}
      .dsu-timer.is-frozen{color:#dce8f8}
      .dsu-live-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
      .dsu-bar{height:4px;border-radius:99px;background:rgba(153,174,203,.14);overflow:hidden}
      .dsu-bar>i{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,#7899e7,#abc8fa);transition:width .45s cubic-bezier(.2,.75,.25,1)}
      .dsu-bar.is-live>i{animation:dsu-breathe 1.8s ease-in-out infinite}
      .dsu-phases{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));margin-top:14px;border:1px solid rgba(166,185,214,.12);border-radius:14px;background:rgba(17,25,38,.55);overflow:hidden}
      .dsu-phase{display:flex;align-items:center;gap:9px;min-width:0;padding:11px 14px}
      .dsu-phase+.dsu-phase{border-left:1px solid rgba(166,185,214,.1)}
      .dsu-phase-key{flex:none;font:600 10px "Cascadia Code","Consolas","Segoe UI",monospace;letter-spacing:.03em;color:#70839e}
      .dsu-phase-label{flex:1;min-width:0;font-size:12px;color:#8fa1b7;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dsu-phase-value{flex:none;font-size:12.5px;font-weight:650;color:#e0e9f5;white-space:nowrap;font-variant-numeric:tabular-nums}
      .dsu-phase.is-muted .dsu-phase-value{color:#8396ad;font-weight:550}
      .dsu-current{display:flex;align-items:center;gap:9px;font-size:12.5px;line-height:1.65;color:#b3c0d2;margin:12px 2px 10px;min-height:20px}
      .dsu-pulse{width:6px;height:6px;flex:none;border-radius:50%;background:#8eb0ee;box-shadow:0 0 0 3px rgba(142,176,238,.11);animation:dsu-breathe 1.5s ease-in-out infinite}
      .dsu-pulse.is-ready{background:#78d4b4;box-shadow:0 0 0 3px rgba(120,212,180,.1);animation:none}
      .dsu-attention{margin:10px 0 2px;padding:14px 18px 13px;border:1px solid rgba(223,165,124,.25);border-radius:14px;background:linear-gradient(145deg,rgba(67,43,37,.65),rgba(29,25,34,.78));box-shadow:0 12px 30px rgba(0,0,0,.14)}
      .dsu-attention-head{display:flex;align-items:flex-start;gap:11px}
      .dsu-attention-icon{display:grid;place-items:center;flex:none;width:26px;height:26px;margin-top:1px;border-radius:8px;border:1px solid rgba(240,187,145,.26);background:rgba(240,187,145,.1);color:#f1c598;font-size:13px;font-weight:750;line-height:1}
      .dsu-attention-copy{min-width:0;flex:1}
      .dsu-attention-title{font-size:14px;line-height:1.5;font-weight:640;color:#ffe3ce}
      .dsu-attention-sub{font-size:12px;line-height:1.65;color:#d8b6a7;margin-top:2px}
      .dsu-attention-list{margin:11px 0 0 37px;border-top:1px solid rgba(232,181,151,.14);padding-top:10px}
      .dsu-attention-item+.dsu-attention-item{margin-top:8px;padding-top:8px;border-top:1px solid rgba(232,181,151,.1)}
      .dsu-attention-item-title{font-size:12.5px;line-height:1.55;font-weight:650;color:#f5d4ba}
      .dsu-attention-detail{font-size:12px;line-height:1.72;color:#e0beb0;margin-top:2px;overflow-wrap:anywhere;word-break:break-word;user-select:text}
      .dsu-attention-foot{font-size:11.5px;line-height:1.65;color:#c09f92;margin:9px 0 0 37px}
      .dsu-card{border:1px solid rgba(166,185,214,.13);border-radius:16px;background:linear-gradient(180deg,rgba(20,29,43,.8),rgba(14,22,34,.86));box-shadow:0 18px 42px rgba(0,0,0,.2),inset 0 1px 0 rgba(255,255,255,.025);margin-top:10px;overflow:hidden}
      .dsu-card-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:12px 18px 9px}
      .dsu-card-title{font-size:12.5px;font-weight:630;letter-spacing:.015em;color:#c4d1e3}
      .dsu-count{font-size:11.5px;color:#7e94af;font-variant-numeric:tabular-nums}
      .dsu-plugins{max-height:157px;overflow:hidden auto;padding:0 10px 10px;scrollbar-width:thin;scrollbar-color:rgba(138,159,190,.32) transparent}
      .dsu-plugin{display:flex;align-items:center;gap:9px;padding:5px 8px;border-radius:7px;font-size:12px;line-height:18px}
      .dsu-plugin-name{flex:1;min-width:0;color:#cbd8e8;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dsu-plugin-state{display:flex;align-items:center;gap:5px;flex:none;color:#7f93ac;font-size:11px;letter-spacing:.01em}
      .dsu-plugin.is-loading .dsu-plugin-name{color:#f1f5fa}
      .dsu-plugin.is-loading .dsu-plugin-state{color:#a8c0ed}
      .dsu-plugin.is-active .dsu-plugin-state{color:#79c9b3}
      .dsu-plugin.is-failed .dsu-plugin-name,.dsu-plugin.is-failed .dsu-plugin-state{color:#e9a3a3}
      .dsu-dot{display:inline-block;flex:none;width:5px;height:5px;border-radius:50%;background:#667b96}
      .dsu-plugin.is-active .dsu-dot{background:#72cdb3}
      .dsu-plugin.is-loading .dsu-dot{width:10px;height:10px;background:transparent;border:1.6px solid rgba(155,184,233,.23);border-top-color:#a5c0f3;animation:dsu-spin .8s linear infinite}
      .dsu-plugin.is-failed .dsu-dot{border-radius:2px;background:#dc9191}
      .dsu-empty{font-size:12px;line-height:1.7;color:#8699b1;padding:4px 18px 16px}
      .dsu-tasks{padding-bottom:4px}
      .dsu-task{display:flex;align-items:flex-start;gap:12px;padding:10px 18px;position:relative}
      .dsu-task+.dsu-task{border-top:1px solid rgba(161,181,211,.085)}
      .dsu-task-mark{width:22px;height:22px;flex:none;border-radius:7px;display:flex;align-items:center;justify-content:center;margin-top:1px;font-size:11.5px;font-weight:700;background:rgba(139,162,195,.1);color:#849ab5}
      .dsu-task.is-running .dsu-task-mark{background:transparent;border:1.8px solid rgba(158,188,238,.22);border-top-color:#a6c2f2;animation:dsu-spin .85s linear infinite;color:transparent}
      .dsu-task.is-done .dsu-task-mark,.dsu-task.is-latest .dsu-task-mark{background:rgba(106,204,172,.1);color:#7fd5bb}
      .dsu-task.is-failed .dsu-task-mark{background:rgba(222,137,137,.11);color:#e5a3a3}
      .dsu-task.is-available .dsu-task-mark{background:rgba(135,167,225,.13);color:#a5bdea}
      .dsu-task-body{flex:1;min-width:0}
      .dsu-task-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px}
      .dsu-task-title{font-size:13px;font-weight:600;color:#e1e9f4}
      .dsu-task-status{font-size:11px;color:#8294ab;flex:none;letter-spacing:.01em}
      .dsu-task.is-running .dsu-task-status{color:#a9c1ed}
      .dsu-task.is-done .dsu-task-status,.dsu-task.is-latest .dsu-task-status{color:#78cbb4}
      .dsu-task.is-failed .dsu-task-status{color:#e39b9b}
      .dsu-task.is-available .dsu-task-status{color:#a2bbea}
      .dsu-task-detail{font-size:11.8px;line-height:1.6;color:#8598af;margin-top:2px;word-break:break-word}
      .dsu-task.is-failed .dsu-task-detail{color:#d7a7a7}
      .dsu-tinybar{height:2px;background:rgba(141,164,197,.12);border-radius:99px;margin-top:6px;overflow:hidden}
      .dsu-tinybar>i{display:block;height:100%;background:linear-gradient(90deg,#809fe2,#9ccbd2);transition:width .3s ease}
      .dsu-foot{display:flex;align-items:center;justify-content:space-between;gap:18px;margin-top:17px;min-height:38px}
      .dsu-note{font-size:11.8px;color:#7f91a8;line-height:1.7}
      .dsu-btn{appearance:none;border:1px solid rgba(219,230,248,.15);border-radius:10px;background:#dce8fb;color:#132035;padding:9px 18px;font:650 12.5px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif;cursor:pointer;box-shadow:0 2px 7px rgba(0,0,0,.18);transition:background .15s,border-color .15s,transform .15s}
      .dsu-btn:hover:not(:disabled){background:#edf3ff;transform:translateY(-1px)}
      .dsu-btn:active:not(:disabled){transform:translateY(0)}
      .dsu-btn:focus-visible{outline:2px solid #a9c6ff;outline-offset:3px}
      .dsu-btn:disabled{opacity:.5;cursor:not-allowed}
      .dsu-btn.secondary{background:rgba(139,162,195,.1);color:#c2d0e3;box-shadow:none;border-color:rgba(163,184,216,.16);padding:8px 13px;font-size:12px}
      .dsu-ready{display:inline-flex;align-items:center;gap:8px;color:#82cbb8;font-size:11.8px;line-height:1.65}
      .dsu-ready i{display:inline-block;width:5px;height:5px;border-radius:50%;background:#79ceb4;flex:none}
      .dsu-handoff-wait{display:flex;align-items:center;gap:8px;font-size:12px;color:#a3c2ee;margin-top:12px}
      .dsu-handoff-wait i{display:inline-block;width:12px;height:12px;border:2px solid rgba(168,194,237,.22);border-top-color:#a8c5f3;border-radius:50%;animation:dsu-spin .8s linear infinite}

      /* ── Update chooser ────────────────────────────────────────────────── */
      .dsu-pick-top{display:flex;align-items:flex-start;justify-content:space-between;gap:24px;margin-bottom:18px}
      .dsu-pick-intro{min-width:0}
      .dsu-pick-title{font-size:34px;line-height:1.22;font-weight:650;letter-spacing:-.03em;color:#f3f6fb;margin:0}
      .dsu-pick-sub{font-size:13px;line-height:1.65;color:#98a9bd;margin-top:7px}
      .dsu-scan-badge{display:flex;align-items:center;gap:10px;flex:none;margin-top:28px;padding:10px 14px 10px 11px;border:1px solid rgba(125,208,184,.17);border-radius:14px;background:rgba(24,47,46,.46);box-shadow:0 12px 28px rgba(0,0,0,.12)}
      .dsu-scan-mark{width:30px;height:30px;border-radius:50%;display:grid;place-items:center;flex:none;color:#a1e3cf;background:rgba(113,204,177,.12);border:1px solid rgba(129,214,188,.15);font-size:14px;font-weight:700}
      .dsu-scan-copy{display:flex;flex-direction:column;gap:1px;font-size:11.5px;line-height:1.4;font-weight:620;color:#d1e8e2}
      .dsu-scan-copy small{font-size:10.5px;color:#87a7a1;font-weight:500;letter-spacing:.015em}
      .dsu-pick-rule{height:1px;background:rgba(166,185,214,.13);margin-bottom:14px}
      .dsu-pick-stats{display:flex;align-items:center;justify-content:space-between;gap:16px;font-size:12px;line-height:1.6;color:#93a5ba;margin-bottom:14px}
      .dsu-pick-stats-group{display:flex;align-items:center;flex-wrap:wrap;gap:6px 12px}
      .dsu-pick-stats b{color:#dfe8f4;font-weight:650;font-variant-numeric:tabular-nums}
      .dsu-pick-stats .dsu-stat-dot{width:3px;height:3px;border-radius:50%;background:#52657f;display:inline-block}
      .dsu-pick-auto{font-weight:550;color:#87b9ad;white-space:nowrap}
      .dsu-pick-panel{border:1px solid rgba(166,185,214,.14);border-radius:16px;background:rgba(15,23,36,.78);overflow:hidden;box-shadow:0 18px 46px rgba(0,0,0,.18),inset 0 1px 0 rgba(255,255,255,.025)}
      .dsu-pick-panel.is-harness{margin-top:12px;background:rgba(18,28,43,.86)}
      .dsu-pick-panel-head{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 18px;background:rgba(255,255,255,.018);border-bottom:1px solid rgba(166,185,214,.11)}
      .dsu-pick-panel-title{display:flex;align-items:center;gap:9px;font-size:13.5px;line-height:1.5;font-weight:620;color:#d9e3f0}
      .dsu-pick-pill{font-size:10.5px;font-weight:600;color:#a8c0ec;background:rgba(132,163,220,.11);border:1px solid rgba(146,177,231,.12);border-radius:99px;padding:1px 8px;line-height:1.6}
      .dsu-pick-tools{display:flex;align-items:center;gap:14px}
      .dsu-pick-link{appearance:none;border:0;background:none;color:#9ab9ef;font:550 12px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif;padding:3px 1px;cursor:pointer;border-radius:4px;transition:color .12s}
      .dsu-pick-link:hover:not(:disabled){color:#d3e1fc}
      .dsu-pick-link:disabled{opacity:.34;cursor:not-allowed}
      .dsu-pick-row{display:grid;grid-template-columns:22px 36px minmax(0,1fr) auto 80px;align-items:center;gap:12px;padding:11px 18px;min-height:68px;border-top:1px solid rgba(166,185,214,.095);transition:background .14s}
.dsu-pick-panel-head+.dsu-pick-row{border-top:0}
      .dsu-pick-row:hover{background:rgba(255,255,255,.014)}
      .dsu-pick-row.is-selected{background:linear-gradient(90deg,rgba(120,151,215,.135),rgba(120,151,215,.035))}
      .dsu-pick-panel.is-harness .dsu-pick-row{border-top:0}
      .dsu-pick-panel.is-harness .dsu-pick-row.is-selected{background:linear-gradient(90deg,rgba(120,151,215,.13),rgba(120,151,215,.03))}
      .dsu-pick-check{appearance:none;width:20px;height:20px;padding:0;display:grid;place-items:center;border:1.5px solid rgba(147,168,200,.46);border-radius:6px;background:transparent;color:transparent;font:750 13px/1 "Segoe UI",sans-serif;cursor:pointer;transition:background .12s,border-color .12s,color .12s}
      .dsu-pick-check:hover:not(:disabled){border-color:#a7c3f3}
      .dsu-pick-check[aria-checked="true"]{border-color:#a9c6fa;background:#abc8fa;color:#14223a}
      .dsu-pick-check:focus-visible,.dsu-pick-btn:focus-visible,.dsu-pick-link:focus-visible{outline:2px solid #9ebef3;outline-offset:3px}
      .dsu-pick-check:disabled,.dsu-pick-btn:disabled,.dsu-pick-link:disabled{cursor:not-allowed}
      .dsu-pick-icon{width:34px;height:34px;border-radius:10px;display:grid;place-items:center;font:650 12px "Segoe UI",sans-serif;color:#a5d7d5;background:rgba(80,151,159,.15);border:1px solid rgba(132,198,202,.12)}
      .dsu-pick-row.is-tone-1 .dsu-pick-icon{color:#c8c2ed;background:rgba(117,104,170,.18);border-color:rgba(178,167,230,.12)}
      .dsu-pick-row.is-tone-2 .dsu-pick-icon{color:#b2d0f2;background:rgba(80,124,180,.19);border-color:rgba(143,181,229,.12)}
      .dsu-pick-row.is-harness .dsu-pick-icon{color:#d8e9ff;background:linear-gradient(145deg,#709fe7,#517cc5);border-color:rgba(182,213,250,.27);font-size:13px;box-shadow:0 4px 12px rgba(38,72,124,.22)}
      .dsu-pick-copy{min-width:0}
      .dsu-pick-name{font-size:13.5px;line-height:1.5;font-weight:620;color:#e0e9f4;letter-spacing:.003em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dsu-pick-desc{font-size:11.5px;line-height:1.6;color:#8295ad;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .dsu-pick-versions{display:flex;align-items:center;gap:7px;font:600 11.5px "Cascadia Code","Consolas","Segoe UI",monospace;white-space:nowrap;color:#c4d4e8}
      .dsu-ver{padding:4px 8px;border-radius:6px;line-height:1.3;border:1px solid rgba(154,177,210,.13);background:rgba(255,255,255,.018);color:#9aadc4}
      .dsu-ver.to{color:#cfdff7;border-color:rgba(143,174,230,.25);background:rgba(116,146,211,.12)}
      .dsu-ver-arrow{font:500 13px "Segoe UI",sans-serif;color:#60748f}
      .dsu-pick-state{font-size:11.5px;line-height:1.5;text-align:right;color:#73869e;white-space:nowrap}
      .dsu-pick-row.is-selected .dsu-pick-state{color:#a8c4f1}
      .dsu-pick-foot{display:flex;align-items:center;justify-content:space-between;gap:22px;margin-top:18px}
      .dsu-pick-foot-copy{min-width:0;max-width:545px}
      .dsu-pick-foot-note{font-size:12px;line-height:1.68;color:#9cafc6}
      .dsu-pick-foot-note b{color:#dfe8f3;font-weight:620}
      .dsu-pick-foot-sub{font-size:11px;line-height:1.65;color:#72859d;margin-top:3px}
      .dsu-pick-actions{display:flex;align-items:center;justify-content:flex-end;gap:10px;flex:none}
      .dsu-pick-btn{appearance:none;min-height:39px;border-radius:10px;padding:8px 16px;white-space:nowrap;font:600 12.5px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif;cursor:pointer;border:1px solid rgba(164,185,216,.17);background:rgba(255,255,255,.022);color:#c2d0e2;transition:background .13s,border-color .13s,color .13s}
      .dsu-pick-btn:hover:not(:disabled){border-color:rgba(176,198,233,.28);background:rgba(255,255,255,.05);color:#edf3fb}
      .dsu-pick-btn.primary{border-color:#d7e4ff;background:#d9e5ff;color:#14223a;font-weight:650;min-width:172px;min-height:41px;box-shadow:0 2px 8px rgba(0,0,0,.16)}
      .dsu-pick-btn.primary:hover:not(:disabled){border-color:#eef3ff;background:#eaf1ff;color:#0e1b31}
      .dsu-pick-btn:disabled{opacity:.4;cursor:not-allowed;box-shadow:none}
      .dsu-pick-error{margin-top:11px;padding:11px 14px;border-radius:11px;border:1px solid rgba(226,145,145,.24);background:rgba(106,43,51,.26);color:#f0bbbb;font-size:12px;line-height:1.68}

      /* ── Settings · porcelain surfaces, quiet ink ─────────────────────── */
      .dss-root{--dss-ink:var(--dsw-alias-label-primary,#20242c);--dss-muted:var(--dsw-alias-label-secondary,#7d8796);--dss-accent:color-mix(in srgb,#2f6feb 63%,var(--dsw-alias-label-primary,#20242c) 37%);--dss-solid:#2f6feb;--dss-surface:var(--dsw-alias-bg-layer-1,#f8f9fb);--dss-line:color-mix(in srgb,var(--dsw-alias-label-primary,#20242c) 11%,transparent);--dss-line-soft:color-mix(in srgb,var(--dsw-alias-label-primary,#20242c) 7%,transparent);--dss-line-strong:color-mix(in srgb,var(--dsw-alias-label-primary,#20242c) 19%,transparent);--dss-success:var(--dsw-alias-state-success-primary,#16805d);--dss-danger:var(--dsw-alias-state-error-primary,#c24d4d);--dss-warn:var(--dsw-alias-state-warn-primary,#a66b12);--dss-shadow:0 1px 2px rgba(18,27,43,.035),0 10px 28px rgba(18,27,43,.032);box-sizing:border-box;width:100%;max-width:960px;padding:8px 2px 36px;color:var(--dss-ink);font-family:"Segoe UI Variable Text","Segoe UI Variable","Segoe UI","Microsoft YaHei UI",sans-serif;font-size:13px;line-height:1.6;text-rendering:optimizeLegibility;-webkit-font-smoothing:antialiased}
      .dss-root *{box-sizing:border-box}
      .dss-head{display:flex;align-items:flex-start;justify-content:space-between;gap:18px;margin-bottom:16px}
      .dss-heading{display:flex;align-items:flex-start;gap:12px;min-width:0}
      .dss-mark{display:inline-flex;align-items:flex-end;justify-content:center;gap:2.5px;flex:none;width:30px;height:30px;margin-top:2px;padding:6px 7px;border-radius:9px;border:1px solid color-mix(in srgb,var(--dss-accent) 17%,transparent);background:color-mix(in srgb,var(--dss-accent) 9%,var(--dss-surface))}
      .dss-mark i{display:block;width:2px;border-radius:1px;background:var(--dss-accent)}
      .dss-mark i:nth-child(1){height:8px;opacity:.55}
      .dss-mark i:nth-child(2){height:15px;opacity:.9}
      .dss-mark i:nth-child(3){height:11px}
      .dss-title{font-size:24px;line-height:1.35;font-weight:680;letter-spacing:-.028em;margin:0;color:var(--dss-ink)}
      .dss-sub{font-size:13px;line-height:1.65;color:var(--dss-muted);margin-top:3px}
      .dss-badge{flex:none;margin-top:7px;border-radius:999px;padding:4px 11px;font-size:11.5px;font-weight:620;white-space:nowrap;letter-spacing:.01em;background:color-mix(in srgb,var(--dss-ink) 4%,transparent);border:1px solid var(--dss-line);color:var(--dss-muted)}
      .dss-badge.is-ok{color:var(--dss-success);border-color:color-mix(in srgb,var(--dss-success) 27%,transparent);background:color-mix(in srgb,var(--dss-success) 5%,transparent)}
      .dss-badge.is-warn{color:var(--dss-warn);border-color:color-mix(in srgb,var(--dss-warn) 27%,transparent);background:color-mix(in srgb,var(--dss-warn) 5%,transparent)}
      .dss-badge.is-bad{color:var(--dss-danger);border-color:color-mix(in srgb,var(--dss-danger) 27%,transparent);background:color-mix(in srgb,var(--dss-danger) 5%,transparent)}
      .dss-savebar{display:flex;align-items:center;justify-content:space-between;gap:18px;padding:15px 16px 15px 19px;margin:0 0 14px;border:1px solid color-mix(in srgb,var(--dss-accent) 14%,var(--dss-line));border-radius:16px;background:linear-gradient(100deg,color-mix(in srgb,var(--dss-accent) 7%,var(--dss-surface)),var(--dss-surface) 72%);box-shadow:var(--dss-shadow)}
      .dss-save-copy{min-width:0;flex:1}
      .dss-save-state{display:inline-flex;align-items:center;gap:7px;font-size:11.5px;font-weight:620;letter-spacing:.01em;color:var(--dss-success)}
      .dss-save-state.is-dirty{color:var(--dss-warn)}
      .dss-save-state i{width:6px;height:6px;border-radius:50%;background:currentColor;box-shadow:0 0 0 3px color-mix(in srgb,currentColor 12%,transparent)}
      .dss-save-summary{font-size:13.5px;font-weight:620;letter-spacing:-.003em;margin-top:4px;line-height:1.55}
      .dss-actions{display:flex;align-items:center;gap:9px;flex:none}
      .dss-msg{margin-top:11px;padding:11px 14px;border-radius:12px;border:1px solid var(--dss-line);background:color-mix(in srgb,var(--dss-ink) 3%,var(--dss-surface));font-size:12.5px;line-height:1.68;color:var(--dss-muted)}
      .dss-msg.ok{color:var(--dss-success);border-color:color-mix(in srgb,var(--dss-success) 21%,transparent);background:color-mix(in srgb,var(--dss-success) 6%,var(--dss-surface))}
      .dss-msg.warn{color:var(--dss-warn);border-color:color-mix(in srgb,var(--dss-warn) 21%,transparent);background:color-mix(in srgb,var(--dss-warn) 6%,var(--dss-surface))}
      .dss-msg.err{color:var(--dss-danger);border-color:color-mix(in srgb,var(--dss-danger) 21%,transparent);background:color-mix(in srgb,var(--dss-danger) 6%,var(--dss-surface))}
      .dss-msg .dss-btn{min-height:30px;padding:0 12px;font-size:12px}
      .dss-attention{margin-top:12px;padding:16px 18px 15px;border:1px solid color-mix(in srgb,var(--dss-danger) 23%,var(--dss-line));border-radius:15px;background:color-mix(in srgb,var(--dss-danger) 6%,var(--dss-surface));box-shadow:0 4px 16px color-mix(in srgb,var(--dss-danger) 5%,transparent)}
      .dss-attention-head{display:flex;align-items:flex-start;gap:11px}
      .dss-attention-icon{display:grid;place-items:center;flex:none;width:27px;height:27px;margin-top:1px;border-radius:8px;border:1px solid color-mix(in srgb,var(--dss-danger) 24%,transparent);background:color-mix(in srgb,var(--dss-danger) 9%,transparent);color:var(--dss-danger);font-size:13px;font-weight:750;line-height:1}
      .dss-attention-copy{min-width:0;flex:1}
      .dss-attention-title{font-size:14px;line-height:1.55;font-weight:650;color:var(--dss-ink)}
      .dss-attention-sub{font-size:12.5px;line-height:1.68;color:var(--dss-muted);margin-top:2px}
      .dss-attention-list{margin:11px 0 0 38px;border-top:1px solid color-mix(in srgb,var(--dss-danger) 15%,transparent);padding-top:10px}
      .dss-attention-item+.dss-attention-item{margin-top:8px;padding-top:8px;border-top:1px solid color-mix(in srgb,var(--dss-danger) 11%,transparent)}
      .dss-attention-item-title{font-size:12.5px;line-height:1.55;font-weight:650;color:var(--dss-ink)}
      .dss-attention-detail{font-size:12.3px;line-height:1.72;color:color-mix(in srgb,var(--dss-danger) 75%,var(--dss-ink));margin-top:2px;overflow-wrap:anywhere;word-break:break-word;user-select:text}
      .dss-attention-foot{font-size:11.8px;line-height:1.68;color:var(--dss-muted);margin:9px 0 0 38px}
      .dss-card{position:relative;background:var(--dss-surface);border:1px solid var(--dss-line);border-radius:18px;margin-top:14px;box-shadow:var(--dss-shadow);overflow:hidden}
      .dss-card-head{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:17px 20px 13px}
      .dss-card-titlewrap{display:flex;align-items:center;gap:9px;min-width:0}
      .dss-card-glyph{display:grid;place-items:center;flex:none;width:27px;height:27px;border-radius:8px;color:var(--dss-accent);background:color-mix(in srgb,var(--dss-accent) 8%,transparent);border:1px solid color-mix(in srgb,var(--dss-accent) 10%,transparent)}
      .dss-svg{width:15px;height:15px;display:block}
      .dss-card-title{font-size:14px;font-weight:650;letter-spacing:-.003em;color:var(--dss-ink)}
      .dss-card-note{font-size:12px;line-height:1.6;color:var(--dss-muted);text-align:right}
      .dss-options{display:flex;flex-direction:column;gap:3px;padding:0 10px 10px}
      .dss-choice{appearance:none;position:relative;display:flex;align-items:center;justify-content:space-between;gap:20px;width:100%;min-height:72px;margin:0;padding:13px 11px;border:1px solid transparent;border-radius:12px;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer;transition:background .14s,border-color .14s}
      .dss-choice:hover:not(:disabled){background:color-mix(in srgb,var(--dss-ink) 3%,transparent)}
      .dss-choice.is-selected{background:color-mix(in srgb,var(--dss-accent) 6%,transparent);border-color:color-mix(in srgb,var(--dss-accent) 10%,transparent)}
      .dss-choice.is-selected:hover:not(:disabled){background:color-mix(in srgb,var(--dss-accent) 8%,transparent)}
      .dss-choice:disabled,.dss-segment:disabled,.dss-day:disabled,.dss-btn:disabled{opacity:.46;cursor:not-allowed}
      .dss-choice:focus-visible,.dss-segment:focus-visible,.dss-day:focus-visible,.dss-btn:focus-visible{outline:2px solid var(--dss-accent);outline-offset:2px}
      .dss-choice-copy{display:block;min-width:0;flex:1}
      .dss-label{display:block;font-size:13.5px;font-weight:620;letter-spacing:-.002em;color:var(--dss-ink)}
      .dss-hint{display:block;font-size:12.2px;line-height:1.65;color:var(--dss-muted);margin-top:3px}
      .dss-choice-state{display:inline-flex;align-items:center;justify-content:flex-end;gap:8px;min-width:87px;flex:none;font-size:11.8px;font-weight:620;color:var(--dss-muted)}
      .dss-choice.is-selected .dss-choice-state{color:var(--dss-accent)}
      .dss-check{display:inline-flex;align-items:center;justify-content:center;flex:none;width:22px;height:22px;border-radius:7px;border:1.5px solid var(--dss-line-strong);background:transparent;color:transparent;font-size:12px;font-weight:750;line-height:1;transition:background .14s,border-color .14s}
      .dss-choice.is-selected .dss-check,.dss-segment.is-selected .dss-check{color:#fff;background:var(--dss-solid);border-color:var(--dss-solid);box-shadow:inset 0 1px 0 rgba(255,255,255,.16)}
      .dss-choice[role="radio"] .dss-check{width:20px;height:20px;border-radius:50%;font-size:0;position:relative}
      .dss-choice[role="radio"].is-selected .dss-check,.dss-choice[role="radio"].is-selected .dss-check{color:transparent;background:var(--dss-solid);box-shadow:inset 0 0 0 5px var(--dss-surface)}
      .dss-choice[role="switch"] .dss-check{position:relative;width:37px;height:22px;border:0;border-radius:99px;background:color-mix(in srgb,var(--dss-ink) 14%,transparent);box-shadow:none;font-size:0;color:transparent}
      .dss-choice[role="switch"] .dss-check::after{content:"";position:absolute;left:3px;top:3px;width:16px;height:16px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2);transition:transform .16s cubic-bezier(.2,.75,.25,1)}
      .dss-choice[role="switch"].is-selected .dss-check{background:var(--dss-solid);box-shadow:inset 0 1px 0 rgba(255,255,255,.12)}
      .dss-choice[role="switch"].is-selected .dss-check::after{transform:translateX(15px)}
      .dss-field{padding:2px 20px 18px}
      .dss-field-title{font-size:13px;font-weight:620;line-height:1.55;margin-bottom:10px}
      .dss-segments{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:4px;padding:4px;border:1px solid var(--dss-line-soft);border-radius:12px;background:color-mix(in srgb,var(--dss-ink) 3.2%,transparent)}
      .dss-segment{appearance:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:36px;padding:7px 11px;border:1px solid transparent;border-radius:9px;background:transparent;color:var(--dss-muted);font:600 12.5px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif;cursor:pointer;transition:background .14s,border-color .14s,color .14s,box-shadow .14s}
      .dss-segment:hover:not(:disabled):not(.is-selected){color:var(--dss-ink)}
      .dss-segment.is-selected{color:var(--dss-accent);background:var(--dss-surface);border-color:color-mix(in srgb,var(--dss-accent) 12%,var(--dss-line));box-shadow:0 1px 2px rgba(18,27,43,.07),0 2px 6px rgba(18,27,43,.035)}
      .dss-segment .dss-check{width:18px;height:18px;border-radius:50%;background:transparent;border:0;box-shadow:none;font-size:11px}
      .dss-segment.is-selected .dss-check{background:var(--dss-solid);border-color:var(--dss-solid);color:#fff}
      .dss-segment-help{font-size:12.2px;line-height:1.7;color:var(--dss-muted);margin:10px 2px 0}
      .dss-weekdays{display:flex;align-items:center;gap:14px;margin-top:14px;flex-wrap:wrap}
      .dss-weekdays-label{font-size:12.2px;color:var(--dss-muted);flex:none}
      .dss-days{display:flex;gap:6px;flex-wrap:wrap}
      .dss-day{appearance:none;min-width:38px;height:32px;padding:0 9px;border:1px solid var(--dss-line);border-radius:9px;background:transparent;color:var(--dss-muted);font:600 12px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif;cursor:pointer;transition:background .14s,border-color .14s,color .14s}
      .dss-day:hover:not(:disabled):not(.is-selected){color:var(--dss-ink);border-color:var(--dss-line-strong)}
      .dss-day.is-selected{color:#fff;background:var(--dss-solid);border-color:var(--dss-solid);box-shadow:0 1px 3px rgba(33,75,165,.22)}
      .dss-decision{font-size:12.2px;line-height:1.7;color:var(--dss-muted);margin-top:14px;padding:11px 13px;border:1px solid var(--dss-line-soft);border-radius:11px;background:color-mix(in srgb,var(--dss-ink) 2%,transparent)}
      .dss-decision b{color:var(--dss-ink);font-weight:620}
      .dss-empty{font-size:12.5px;line-height:1.72;color:var(--dss-muted);padding:1px 20px 19px}
      .dss-note{font-size:12px;line-height:1.7;color:var(--dss-muted)}
      .dss-timing-card .dss-card-head{padding-bottom:5px}
      .dss-last{display:grid;grid-template-columns:minmax(195px,.72fr) minmax(0,1.34fr);gap:32px;align-items:center;padding:7px 20px 16px}
      .dss-last-kicker{font-size:12px;font-weight:550;color:var(--dss-muted);letter-spacing:.005em}
      .dss-last-value{font-size:46px;line-height:1.15;font-weight:660;letter-spacing:-.04em;color:var(--dss-accent);font-variant-numeric:tabular-nums;margin:5px 0 10px}
      .dss-last-mode{display:inline-block;font-size:11.5px;line-height:1.6;color:var(--dss-muted);padding:3px 8px;border-radius:7px;background:color-mix(in srgb,var(--dss-ink) 3.5%,transparent);border:1px solid var(--dss-line-soft)}
      .dss-breakdown{display:flex;flex-direction:column}
      .dss-metric{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:8px 0;border-bottom:1px solid var(--dss-line-soft)}
      .dss-metric:first-child{padding-top:2px}
      .dss-metric:last-child{padding-bottom:2px;border-bottom:0}
      .dss-metric-label{display:inline-flex;align-items:center;gap:8px;font-size:12.2px;color:var(--dss-muted)}
      .dss-metric-label::before{content:"";width:6px;height:6px;border-radius:2px;background:#7596e2;flex:none}
      .dss-metric:nth-child(2) .dss-metric-label::before{background:#68b9bd}
      .dss-metric:nth-child(3) .dss-metric-label::before{background:#d1a96f}
      .dss-metric-value{font-size:12.5px;font-weight:650;letter-spacing:.005em;color:var(--dss-ink);font-variant-numeric:tabular-nums;white-space:nowrap}
      .dss-metric-value.is-muted{font-size:11.5px;font-weight:550;color:var(--dss-muted)}
      .dss-composition{display:flex;gap:3px;height:6px;margin:0 20px 14px;border-radius:99px;overflow:hidden;background:color-mix(in srgb,var(--dss-ink) 6%,transparent)}
      .dss-composition i{display:block;min-width:3px;height:100%;border-radius:2px;background:#7696e2}
      .dss-composition i:nth-child(2){background:#69b9bd}
      .dss-composition i:nth-child(3){background:#d3ac73}
      .dss-last-foot{font-size:11.8px;line-height:1.72;color:var(--dss-muted);padding:11px 20px 13px;border-top:1px solid var(--dss-line-soft);background:color-mix(in srgb,var(--dss-ink) 1.8%,transparent)}
      .dss-control{flex:none}
      .dss-btn{appearance:none;display:inline-flex;align-items:center;justify-content:center;min-height:35px;padding:0 14px;border:1px solid var(--dss-line-strong);border-radius:10px;background:var(--dss-surface);color:var(--dss-ink);font:600 12.5px "Segoe UI Variable Text","Segoe UI","Microsoft YaHei UI",sans-serif;line-height:1.2;cursor:pointer;white-space:nowrap;box-shadow:0 1px 2px rgba(18,27,43,.035);transition:background .14s,border-color .14s,color .14s,box-shadow .14s}
      .dss-btn:hover:not(:disabled){border-color:color-mix(in srgb,var(--dss-accent) 32%,var(--dss-line));color:var(--dss-accent);background:color-mix(in srgb,var(--dss-accent) 3%,var(--dss-surface))}
      .dss-btn:active:not(:disabled){background:color-mix(in srgb,var(--dss-accent) 6%,var(--dss-surface))}
      .dss-btn:disabled{background:color-mix(in srgb,var(--dss-ink) 3%,var(--dss-surface));border-color:var(--dss-line);color:var(--dss-muted);box-shadow:none}
      .dss-btn.primary:not(:disabled),.dss-btn.blue:not(:disabled){color:#fff;border-color:transparent;background:linear-gradient(180deg,#3777eb,#2862d3);box-shadow:0 1px 2px rgba(22,58,139,.16),0 2px 6px rgba(37,92,205,.19),inset 0 1px 0 rgba(255,255,255,.16)}
      .dss-btn.primary:hover:not(:disabled),.dss-btn.blue:hover:not(:disabled){color:#fff;background:linear-gradient(180deg,#4483f1,#2c68db);border-color:transparent}
      .dss-btn.primary:active:not(:disabled),.dss-btn.blue:active:not(:disabled){background:linear-gradient(180deg,#2f6ce0,#2157c4)}
      .dss-task{display:flex;align-items:flex-start;gap:11px;padding:13px 20px;border-top:1px solid var(--dss-line-soft)}
      .dss-dot{width:8px;height:8px;flex:none;margin-top:5px;border-radius:50%;background:var(--dss-muted)}
      .dss-dot.done,.dss-dot.latest{background:var(--dss-success);box-shadow:0 0 0 3px color-mix(in srgb,var(--dss-success) 11%,transparent)}
      .dss-dot.failed{background:var(--dss-danger);box-shadow:0 0 0 3px color-mix(in srgb,var(--dss-danger) 10%,transparent)}
      .dss-dot.running,.dss-dot.available{background:var(--dss-accent);animation:dsu-breathe 1.4s ease-in-out infinite}
      .dss-dot.skipped,.dss-dot.pending{background:transparent;border:1.5px solid var(--dss-line-strong);box-shadow:none}
      .dss-task-body{flex:1;min-width:0}
      .dss-task-top{display:flex;align-items:baseline;justify-content:space-between;gap:14px}
      .dss-task-title{font-size:13px;font-weight:620;line-height:1.55;color:var(--dss-ink)}
      .dss-task-state{flex:none;font-size:11.5px;font-weight:620;line-height:1.6;color:var(--dss-muted)}
      .dss-task-state.done,.dss-task-state.latest{color:var(--dss-success)}
      .dss-task-state.failed{color:var(--dss-danger)}
      .dss-task-state.running,.dss-task-state.available{color:var(--dss-accent)}
      .dss-task-detail{font-size:12.3px;line-height:1.68;color:var(--dss-muted);margin-top:2px;overflow-wrap:anywhere}
      .dss-items{margin:8px 0 0;padding:0;list-style:none;font-size:12px;line-height:1.65;color:var(--dss-muted)}
      .dss-items li+li{margin-top:4px}
      .dss-items li.failed{color:color-mix(in srgb,var(--dss-danger) 78%,var(--dss-ink))}
      @media(max-width:720px){.dsu-root{padding:22px}.dsu-title,.dsu-pick-title{font-size:28px}.dsu-scan-badge{margin-top:24px}.dsu-pick-stats{align-items:flex-start;flex-direction:column;gap:4px}.dsu-pick-row{grid-template-columns:22px 34px minmax(0,1fr) 78px;gap:10px;padding:11px 14px}.dsu-pick-versions{grid-column:2/5;justify-content:flex-start;margin-top:-5px}.dsu-pick-state{grid-column:4;grid-row:1}.dsu-pick-copy{grid-column:3}.dsu-pick-icon{grid-column:2}.dsu-pick-check{grid-column:1}.dsu-pick-foot{align-items:stretch;flex-direction:column;gap:13px}.dsu-pick-actions{justify-content:flex-start;flex-wrap:wrap}.dsu-pick-btn.primary{flex:1}.dsu-pick-desc{white-space:normal}.dsu-pick-auto{white-space:normal}.dss-last{grid-template-columns:1fr;gap:18px}.dss-last-value{font-size:42px}}
      @media(max-width:620px){.dsu-top{gap:14px}.dsu-intro{max-width:none}.dsu-title{font-size:26px}.dsu-score{padding-top:30px}.dsu-timer{font-size:21px}.dsu-phases{grid-template-columns:1fr}.dsu-phase{padding:9px 13px}.dsu-phase+.dsu-phase{border-left:0;border-top:1px solid rgba(166,185,214,.1)}.dsu-pick-top{gap:12px}.dsu-pick-title{font-size:25px}.dsu-pick-intro{max-width:none}.dsu-scan-badge{padding:8px 10px}.dsu-foot{align-items:flex-start;flex-direction:column;gap:12px}.dss-root{padding:4px 0 30px}.dss-title{font-size:22px}.dss-savebar{align-items:flex-start;flex-direction:column;gap:12px}.dss-actions{width:100%}.dss-savebar .dss-btn{flex:1}.dss-card-head{align-items:flex-start;gap:8px}.dss-card-note{max-width:40%;font-size:11px;line-height:1.55}.dss-choice{gap:12px;padding:13px 9px}.dss-choice-state{min-width:82px}.dss-segments{grid-template-columns:1fr}.dss-weekdays{align-items:flex-start;flex-direction:column;gap:8px}.dss-last{padding:6px 18px 15px}.dss-field{padding:2px 18px 17px}.dss-empty,.dss-task,.dss-last-foot{padding-left:18px;padding-right:18px}.dss-composition{margin-left:18px;margin-right:18px}.dss-attention-list,.dss-attention-foot{margin-left:0}.dss-card-head{padding-left:14px;padding-right:14px}.dss-msg .dss-btn{margin-top:8px}}
      @media(prefers-reduced-motion:reduce){.dsu-shell,.dsu-picker{animation:none}.dsu-plugin.is-loading .dsu-dot,.dsu-task.is-running .dsu-task-mark,.dsu-pulse,.dsu-bar.is-live>i,.dsu-tinybar>i,.dss-dot.running,.dss-dot.available{animation:none!important}.dsu-bar>i,.dsu-choice,.dss-segment,.dss-btn,.dsu-pick-check{transition:none}}

    `

    const PLUGIN_LABEL = {
      active: '已就绪', loading: '加载中', pending: '等待中', waiting: '已装载', failed: '加载失败',
    }
    const TASK_LABEL = {
      pending: '等待中', running: '进行中', done: '已完成', latest: '已是最新', failed: '需要处理', available: '发现新版', skipped: '已跳过', 'handed-off': '已转交',
    }
    const TASK_ICON = { done: '✓', latest: '✓', failed: '!', available: '↑', skipped: '–', 'handed-off': '↗' }
    const MODULES = [
      { id: 'purge', title: 'Purge 自动应用', hint: '启动时调用 Purge 官方应用器，自动应用尚未写入宿主的补丁。' },
      { id: 'plugins', title: '插件更新检查', hint: '只读查询已安装插件的兼容新版；检查后由你勾选要升级的项目，再交给官方插件管理器执行。' },
      { id: 'dsh', title: 'Harness 版本检查', hint: '对比 DeepSeek Harness 官方更新通道；发现新版后可勾选并转交官方桌面更新器，安装与重启仍由你在官方界面确认。' },
    ]
    const ENTRY_MODES = [
      { id: 'wait-all', title: '全部完成后进入', hint: '等待扩展插件装载完成，并完成本轮启动检查；若有可选更新，先由你选择再进入工作区。检查较慢时，进入会相应延后。' },
      { id: 'background', title: '插件就绪后进入', hint: '扩展插件装载完成后立即进入。插件更新与 Harness 版本检查留在后台，不阻塞进入工作区。' },
    ]
    const FREQUENCIES = [
      { id: 'daily', title: '每次启动检查', hint: '每天首次启动时执行只读检查；同一天再次重启沿用当日结果。检查到新版不会自动安装。' },
      { id: 'weekly', title: '每周指定一天', hint: '只在所选星期几当天首次启动时自动检查；其他日期照常直接进入。' },
      { id: 'manual', title: '仅手动', hint: '启动时不自动检查；需要更新时，可在本页下方点击“立即检查”。' },
    ]
    const WEEKDAYS = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
    const clone = (value) => JSON.parse(JSON.stringify(value))

    const finiteMs = (value) => Number.isFinite(Number(value)) && value !== null
    const formatClock = (ms) => {
      const total = Math.max(0, Math.floor((Number(ms) || 0) / 1000))
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const seconds = total % 60
      const pad = n => String(n).padStart(2, '0')
      return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`
    }
    const formatSeconds = (ms) => finiteMs(ms) ? `${(Math.max(0, Number(ms)) / 1000).toFixed(1)} 秒` : '—'

    function useNow(active) {
      const [now, setNow] = useState(() => Date.now())
      useEffect(() => {
        if (!active) return undefined
        setNow(Date.now())
        const timer = setInterval(() => setNow(Date.now()), 250)
        return () => clearInterval(timer)
      }, [active])
      return now
    }

    // Mount the stylesheet from every slot that uses it. The startup overlay
    // unmounts after dismissal, so it cannot be the settings page's only
    // source of CSS (opening Settings afterwards would render unstyled HTML).
    const Style = () => h('style', { 'data-dsh-start-up-style': '' }, CSS)

    const Glyph = ({ name }) => {
      const paths = {
        enter: ['M5 12h13', 'M13 7l5 5-5 5', 'M4 5v14'],
        controls: ['M4 7h4', 'M12 7h8', 'M4 17h10', 'M18 17h2', 'M10 5v4', 'M16 15v4'],
        calendar: ['M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z', 'M3 10h18', 'M8 3v4', 'M16 3v4'],
        download: ['M12 4v11', 'M8 11l4 4 4-4', 'M5 19h14'],
        clock: ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18z', 'M12 7v5l3.5 2'],
        pulse: ['M3 12h4l2.5-7 4.5 14 2.5-7H21'],
      }
      return h('svg', { className: 'dss-svg', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        paths[name].map((d, index) => h('path', { key: index, d }))
      )
    }

    function attentionDetail(item) {
      const detail = String(item && item.detail || '').trim()
      if (item && item.id === 'purge' && /DeepSeek Harness\.exe/i.test(detail) && /app\.asar/i.test(detail)) {
        return 'Purge 检测到桌面程序正在使用，官方更新器无法在这一状态下直接替换 app.asar。请先保存工作，按 Purge 官方界面的提示完全退出并重新打开 DeepSeek Harness；若补丁仍在等待应用，请先在 Purge 界面确认应用。'
      }
      return detail || '这一步没有成功完成，详情可在 Start-Up 设置中查看。'
    }

    // Used both on the startup overlay and in Settings. Failures never use the
    // ordinary toast/auto-dismiss treatment: the server keeps lastFailure until
    // acknowledged, and Settings keeps it visible until a later real run clears it.
    function AttentionNotice({ attention, tone = 'overlay', acknowledged = false }) {
      if (!attention) return null
      const prefix = tone === 'settings' ? 'dss' : 'dsu'
      const items = Array.isArray(attention.items) ? attention.items : []
      const shown = items.slice(0, 4)
      return h('div', { className: prefix + '-attention', role: 'alert', 'aria-label': '需要处理的启动问题' },
        h('div', { className: prefix + '-attention-head' },
          h('span', { className: prefix + '-attention-icon', 'aria-hidden': 'true' }, '!'),
          h('div', { className: prefix + '-attention-copy' },
            h('div', { className: prefix + '-attention-title' }, tone === 'settings' && acknowledged ? '上次启动有未解决的问题' : '启动检查需要处理'),
            h('div', { className: prefix + '-attention-sub' },
              tone === 'settings'
                ? '问题记录不会因进入工作区而消失；下一次真实检查全部成功后才会清除。'
                : '这项检查未成功，首屏不会自动关闭。若现在无法处理，可先进入工作区，在 设置 → Start-Up 启动 中查看并重试。'
            )
          )
        ),
        shown.length ? h('div', { className: prefix + '-attention-list' }, shown.map((item, index) =>
          h('div', { className: prefix + '-attention-item', key: item.id || index },
            h('div', { className: prefix + '-attention-item-title' }, item.title || '启动检查异常'),
            h('div', { className: prefix + '-attention-detail' }, attentionDetail(item))
          )
        )) : null,
        items.length > shown.length ? h('div', { className: prefix + '-attention-foot' }, `另有 ${items.length - shown.length} 项，请在 Start-Up 设置中查看。`) : null,
        h('div', { className: prefix + '-attention-foot' }, tone === 'settings'
          ? '处理方法：按上方提示处理，再点击本页下方的“立即检查”。复查成功前，此记录会一直保留。'
          : '进入工作区后可点击“立即检查”复查；复查成功前，此记录会保留在 Start-Up 设置中。')
      )
    }

    function UpdatePicker({ snap, selected, onToggle, onSelectAll, onClear, onApply, onSkip, busy, error, onRetry }) {
      const updates = snap.updates || {}
      const options = Array.isArray(updates.options) ? updates.options : []
      const plugins = options.filter(option => option.type === 'plugin')
      const harness = options.find(option => option.type === 'harness')
      const selectedPlugins = plugins.filter(option => selected.includes(option.id)).length
      const harnessSelected = Boolean(harness && selected.includes(harness.id))
      const scannedAtMs = new Date(updates.scannedAt || 0).getTime()
      const startedAtMs = new Date(snap.maintenanceStartedAt || 0).getTime()
      const scanMs = scannedAtMs - startedAtMs
      const scanTime = Number.isFinite(scanMs) && scanMs >= 0 ? `本轮检查用时 ${(scanMs / 1000).toFixed(1)} 秒` : '已完成只读检查'
      const totalPlugins = Number(updates.checkedPlugins) || 0
      const pending = busy === 'apply' || busy === 'skip'

      const version = (value, cls) => h('span', { className: 'dsu-ver' + (cls ? ' ' + cls : '') }, value)
      const pluginRow = (option, index) => {
        const active = selected.includes(option.id)
        const leaf = String(option.name || '').replace(/^dsh-/, '')
        const initial = (leaf.charAt(0) || '?').toUpperCase()
        // via comes from the backend scan: 'mirror' for GitHub-sourced checks,
        // 'registry' (or empty) for registry plugins. There is no direct path.
        const via = option.via === 'mirror' ? '经 GitHub 镜像检查' : '兼容版本可用'
        return h('div', { className: 'dsu-pick-row is-tone-' + (index % 3) + (active ? ' is-selected' : ''), key: option.id },
          h('button', {
            type: 'button', role: 'checkbox', 'aria-checked': active ? 'true' : 'false', 'aria-label': '选择更新 ' + option.name,
            className: 'dsu-pick-check', disabled: pending, onClick: () => onToggle(option.id, !active),
          }, active ? '✓' : ''),
          h('span', { className: 'dsu-pick-icon', 'aria-hidden': 'true' }, initial),
          h('div', { className: 'dsu-pick-copy' },
            h('div', { className: 'dsu-pick-name' }, option.name),
            h('div', { className: 'dsu-pick-desc' }, `通过官方插件管理器升级 · ${via}`)
          ),
          h('div', { className: 'dsu-pick-versions', 'aria-label': `${option.name} ${option.from} 到 ${option.to}` },
            version(option.from), h('span', { className: 'dsu-ver-arrow', 'aria-hidden': 'true' }, '→'), version(option.to, 'to')
          ),
          h('span', { className: 'dsu-pick-state', 'aria-live': 'polite' }, active ? '已选择' : '等待选择')
        )
      }

      return h(React.Fragment, null, h(Style),
        h('div', { className: 'dsu-root', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'DeepSeek Harness 可选更新', onContextMenu: event => event.preventDefault() },
          h('div', { className: 'dsu-picker' },
            h('div', { className: 'dsu-pick-top' },
              h('div', { className: 'dsu-pick-intro' },
                h('div', { className: 'dsu-brandline' },
                  h('span', { className: 'dsu-mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
                  h('div', { className: 'dsu-brand' }, 'DSH  ·  START-UP')
                ),
                h('h1', { className: 'dsu-pick-title' }, `检查完成，有 ${options.length} 项可选更新`),
                h('div', { className: 'dsu-pick-sub' }, '本轮只做检查，没有自动安装或更新任何项目。')
              ),
              h('div', { className: 'dsu-scan-badge' },
                h('span', { className: 'dsu-scan-mark', 'aria-hidden': 'true' }, '✓'),
                h('span', { className: 'dsu-scan-copy' }, '扫描完成', h('small', null, scanTime))
              )
            ),
            snap.attention && !error ? h(AttentionNotice, { attention: snap.attention, tone: 'overlay' }) : null,
            h('div', { className: 'dsu-pick-rule' }),
            h('div', { className: 'dsu-pick-stats' },
              h('div', { className: 'dsu-pick-stats-group' },
                h('span', null, h('b', null, totalPlugins), ' 个插件已检查'),
                h('i', { className: 'dsu-stat-dot', 'aria-hidden': 'true' }),
                h('span', null, h('b', null, plugins.length), ' 个插件可更新'),
                h('i', { className: 'dsu-stat-dot', 'aria-hidden': 'true' }),
                h('span', null, h('b', null, harness ? 1 : 0), ' 个 Harness 新版')
              ),
              h('div', { className: 'dsu-pick-auto' }, '自动安装：0 项')
            ),
            plugins.length ? h('section', { className: 'dsu-pick-panel', 'aria-label': '可选插件更新' },
              h('div', { className: 'dsu-pick-panel-head' },
                h('div', { className: 'dsu-pick-panel-title' }, '插件更新', h('span', { className: 'dsu-pick-pill' }, '可多选')),
                h('div', { className: 'dsu-pick-tools' },
                  h('button', { type: 'button', className: 'dsu-pick-link', disabled: pending || selected.length === options.length, onClick: onSelectAll }, '全选'),
                  h('button', { type: 'button', className: 'dsu-pick-link', disabled: pending || selected.length === 0, onClick: onClear }, '清空')
                )
              ),
              plugins.map(pluginRow)
            ) : null,
            harness ? h('section', { className: 'dsu-pick-panel is-harness', 'aria-label': '可选 Harness 更新' },
              h('div', { className: 'dsu-pick-row is-harness' + (harnessSelected ? ' is-selected' : '') },
                h('button', {
                  type: 'button', role: 'checkbox', 'aria-checked': harnessSelected ? 'true' : 'false', 'aria-label': '选择更新 DeepSeek Harness',
                  className: 'dsu-pick-check', disabled: pending, onClick: () => onToggle(harness.id, !harnessSelected),
                }, harnessSelected ? '✓' : ''),
                h('span', { className: 'dsu-pick-icon', 'aria-hidden': 'true' }, 'H'),
                h('div', { className: 'dsu-pick-copy' },
                  h('div', { className: 'dsu-pick-name' }, 'DeepSeek Harness'),
                  h('div', { className: 'dsu-pick-desc' }, harnessSelected ? '官方桌面更新器继续执行 · 安装与重启须在官方界面确认' : '官方桌面更新器 · 选中后转交官方界面确认，不会静默安装')
                ),
                h('div', { className: 'dsu-pick-versions', 'aria-label': `DeepSeek Harness ${harness.from} 到 ${harness.to}` },
                  version(harness.from), h('span', { className: 'dsu-ver-arrow', 'aria-hidden': 'true' }, '→'), version(harness.to, 'to')
                ),
                h('span', { className: 'dsu-pick-state', 'aria-live': 'polite' }, harnessSelected ? '已选择' : '等待选择')
              )
            ) : null,
            error ? h('div', { className: 'dsu-pick-error', role: 'alert' },
              error,
              busy === 'retry' ? null : h('button', { type: 'button', className: 'dsu-pick-link', style: { marginLeft: 10 }, disabled: pending || busy === 'retry', onClick: onRetry }, '重新读取更新清单')
            ) : null,
            h('div', { className: 'dsu-pick-foot' },
              h('div', { className: 'dsu-pick-foot-copy' },
                h('div', { className: 'dsu-pick-foot-note' },
                  h('b', null, '未勾选的项目不会更新。'),
                  harnessSelected ? ' Harness 由官方桌面更新器继续处理；暂缓后仍可在 设置 → Start-Up 启动 的更新清单里重新决定。' : ' 暂缓选择后，仍可在 设置 → Start-Up 启动 的更新清单里重新决定。'
                ),
                h('div', { className: 'dsu-pick-foot-sub' }, selected.length ? `已选择 ${selected.length} 项：其中 ${selectedPlugins} 个插件${harnessSelected ? '，以及 Harness 版本更新' : ''}。只有点击更新后，才会调用对应的官方更新能力。` : '只有点击更新后，才会调用对应的官方更新能力；不会自动重启或替你确认安装。')
              ),
              h('div', { className: 'dsu-pick-actions' },
                h('button', { type: 'button', className: 'dsu-pick-btn', disabled: pending, onClick: onSkip }, busy === 'skip' ? '正在进入…' : '暂不更新，进入工作区'),
                h('button', { type: 'button', className: 'dsu-pick-btn primary', disabled: pending || selected.length === 0, onClick: onApply }, busy === 'apply' ? '正在提交…' : `更新所选项目（${selected.length}）`)
              )
            )
          )
        )
      )
    }

    function Gate() {
      const [snap, setSnap] = useState(null)
      const [gone, setGone] = useState(false)
      const [selected, setSelected] = useState([])
      const [pickerBusy, setPickerBusy] = useState('')
      const [pickerError, setPickerError] = useState('')
      const [handoffError, setHandoffError] = useState('')
      const [handoffRetry, setHandoffRetry] = useState(0)
      const handoffStarted = useRef(null)
      const revisionRef = useRef(-1)
      const revisionRunIdRef = useRef(null)
      const invalidatePollRef = useRef(null)
      const frozen = Boolean(snap && snap.timing && finiteMs(snap.timing.foregroundReadyAtMs))
      const now = useNow(Boolean(snap) && !frozen && !gone)

  useEffect(() => {
    if (gone) return undefined
    let cancelled = false
    let timer = null
    let controller = null
    let hello = false
    let etag = ''
    let idle = false
    invalidatePollRef.current = () => { etag = ''; idle = false }
    const schedule = (ms) => {
      if (cancelled || timer) return
      if (typeof document !== 'undefined' && document.hidden) return
      timer = setTimeout(() => { timer = null; void poll() }, ms)
    }
    const poll = async () => {
      if (cancelled || (typeof document !== 'undefined' && document.hidden)) return
      controller = new AbortController()
      let next = 240
      try {
        if (!hello) {
          const ping = await fetch(API + '/hello', { method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
          if (!ping.ok) throw new Error('hello unavailable')
          hello = true
        }
        const headers = etag ? { 'If-None-Match': etag } : undefined
        const res = await fetch(API + '/status', { credentials: 'same-origin', cache: 'no-store', headers, signal: controller.signal })
        if (res.status === 304) { idle = true; next = 1200; return }
        if (res.ok) {
          const data = await res.json()
          // /status keeps the last maintenance result in data.ok. A failed
          // optional check must not hide the terminal snapshot.
          if (!cancelled && data && data.runId) {
            // A new cold start (new runId) restarts the revision namespace; a
            // stale reference from a previous boot must not reject its updates.
            if (data.runId !== revisionRunIdRef.current) {
              revisionRunIdRef.current = data.runId
              revisionRef.current = -1
            }
            if (!(Number.isFinite(data.revision) && data.revision < revisionRef.current)) {
              if (Number.isFinite(data.revision)) revisionRef.current = data.revision
              if (res.headers && typeof res.headers.get === 'function') etag = res.headers.get('etag') || ''
              idle = data.phase === 'complete' || data.phase === 'ready'
              next = idle ? 1200 : 240
              setSnap(data)
            }
          }
        }
      } catch { next = etag ? 1200 : 800 }
      finally { controller = null }
      if (!cancelled) schedule(next)
    }
    const onVisibility = () => {
      if (document.hidden) {
        if (timer) { clearTimeout(timer); timer = null }
        if (controller) controller.abort()
      } else if (!timer && !controller) schedule(idle ? 1200 : 240)
    }
    if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisibility)
    void poll()
    return () => {
      cancelled = true
      invalidatePollRef.current = null
      if (timer) clearTimeout(timer)
      if (controller) controller.abort()
      if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [gone])

      const phase = snap && snap.phase
      const complete = phase === 'complete'
      const ready = phase === 'ready' || complete
      const updatesNow = snap && snap.updates ? snap.updates : {}
      const completedReceipt = complete && updatesNow.lastApply && updatesNow.lastApply.runStartedAt === snap.maintenanceStartedAt
        ? updatesNow.lastApply : null
      const explicitApply = updatesNow.apply || completedReceipt
      const explicitComplete = Boolean(explicitApply && complete)
      const attention = snap && snap.attention && phase !== 'dismissed' ? snap.attention : null
      // An explicit update failure stays on screen until the user decides to
      // enter. The same rule applies to any unresolved startup-check failure,
      // including one carried over from a manual check on an earlier launch.
      const autoRestore = ready && !attention && !(explicitComplete && explicitApply.ok === false)
      const overlayVisible = !gone && Boolean(snap) && phase !== 'dismissed'

      // DSH mirrors --dsw-specific-sidebar-fill / --dsw-alias-label-primary
      // to the native Windows caption. The startup surface is deliberately
      // dark in both app themes, so mirror its corner colour while mounted;
      // otherwise a light-theme window leaves a white caption box on top of
      // the dark overlay. Keep any theme writes made while the gate is up and
      // restore them when it unmounts or is dismissed.
      useEffect(() => {
        if (!overlayVisible || typeof document === 'undefined' || !document.body) return undefined
        const body = document.body
        const palette = [
        ['--dsw-specific-sidebar-fill', '#090d14', '#edf2f8'],
        ['--dsw-alias-label-primary', '#edf2f8'],
        ]
        const entries = palette.map(([name, value]) => ({
          name, value,
          previous: body.style.getPropertyValue(name),
          previousPriority: body.style.getPropertyPriority(name),
        }))
        const enforce = () => {
          for (const entry of entries) {
            const current = body.style.getPropertyValue(entry.name)
            const priority = body.style.getPropertyPriority(entry.name)
            if (current === entry.value && priority === 'important') continue
            // A theme change while the gate is visible: remember that newer
            // value so cleanup restores the theme the user switched to.
            entry.previous = current
            entry.previousPriority = priority
            body.style.setProperty(entry.name, entry.value, 'important')
          }
        }
        const observer = new MutationObserver(enforce)
        observer.observe(body, { attributes: true, attributeFilter: ['style'] })
        enforce()
        return () => {
          observer.disconnect()
          for (const entry of entries) {
            if (body.style.getPropertyValue(entry.name) !== entry.value) continue
            if (entry.previous) body.style.setProperty(entry.name, entry.previous, entry.previousPriority)
            else body.style.removeProperty(entry.name)
          }
        }
      }, [overlayVisible])

      useEffect(() => {
        if (phase === 'dismissed') { setGone(true); return }
        if (!autoRestore) return
        const id = setTimeout(async () => {
          try {
            const res = await fetch(API + '/dismiss', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
            if (res.ok) setGone(true)
          } catch { /* the next snapshot still shows the ready state */ }
        }, 1900)
        return () => clearTimeout(id)
      }, [phase, autoRestore, snap && snap.runId])

      const scanId = snap && snap.updates ? snap.updates.scanId || null : null
      useEffect(() => {
        setSelected([])
        setPickerError('')
        setPickerBusy('')
        handoffStarted.current = null
      }, [scanId])

      // A Harness selection has no silent installer. Invoke the official
      // desktop updater, then acknowledge the handoff so this gate can close.
      // If the official entry cannot be opened, return to the live list with
      // a visible error; never pretend the handoff succeeded.
      const handoffApplyId = phase === 'handoff' && explicitApply ? explicitApply.id : null
      useEffect(() => {
        if (!handoffApplyId || handoffStarted.current === handoffApplyId) return undefined
        handoffStarted.current = handoffApplyId
        let cancelled = false
        setPickerError('')
        const run = async () => {
          let opened = false
          let failure = ''
          try {
            const updater = window.dshDesktop && window.dshDesktop.updates
            if (typeof updater?.open === 'function') {
              // The official IPC handler is async. Only acknowledge after the
              // desktop accepted the request; a rejected invoke must restore
              // the chooser rather than being recorded as a successful handoff.
              await updater.open()
              if (!cancelled) opened = true
            }
          } catch (error) {
            failure = '无法打开官方桌面更新器：' + String(error?.message || error)
            if (!cancelled) setPickerError(failure)
          }
          if (!opened) {
            // Release the host's handoff lock so the chooser can be used again.
            if (!cancelled) setPickerBusy('handoff')
            try {
              await fetch(API + '/updates/return', {
                method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ applyId: handoffApplyId, error: '未能打开官方桌面更新器' }),
              })
            } catch { /* the polling snapshot below remains authoritative */ }
            if (!cancelled) {
              setPickerBusy('')
              const message = failure
                ? failure + '。所选插件的结果已保留，Harness 尚未安装。'
                : '当前无法调用官方桌面更新器。请确认正在使用 DSH 桌面窗口；所选插件的结果已保留，Harness 尚未安装。'
              setHandoffError(message)
              setPickerError(message)
            }
            return
          }
          if (!cancelled) setPickerBusy('handoff')
          try {
            const res = await fetch(API + '/updates/handoff', {
              method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ applyId: handoffApplyId }),
            })
            let body = null
            try { body = await res.json() } catch { body = null }
            if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
          } catch (error) {
            if (!cancelled) setPickerError('官方更新入口已调用，但尚未确认转交：' + String(error?.message || error) + ' 可重试确认；不会重复安装插件。')
          } finally { if (!cancelled) setPickerBusy('') }
        }
        void run()
        return () => { cancelled = true }
      }, [handoffApplyId, handoffRetry])

      if (gone || phase === 'dismissed' || !snap) return null

      const tasks = snap.tasks || []
      const plugins = (snap.plugins || []).slice().sort((a, b) => {
        const rank = { loading: 0, pending: 1, failed: 2, active: 3, waiting: 4 }
        return (rank[a.status] ?? 9) - (rank[b.status] ?? 9)
      })
      const counts = snap.counts || {}
      const percent = (ready || ['applying', 'handoff'].includes(phase)) ? 100 : Math.max(0, Math.min(100, Number(snap.percent) || 0))
      const timing = snap.timing && finiteMs(snap.timing.startedAtMs) ? snap.timing : null
      const backgroundMode = (timing && timing.mode === 'background') || (!timing && snap.entryMode === 'background')
      const pluginDone = snap.pluginPhase === 'done' || ready
      const backgroundRunning = backgroundMode && phase === 'ready' && snap.maintenanceRunning === true
      const maintenanceRunning = snap.maintenancePhase === 'running' || backgroundRunning
      const elapsed = timing ? (frozen ? Number((timing.durations && timing.durations.totalMs) ?? Math.max(0, timing.foregroundReadyAtMs - timing.startedAtMs)) : Math.max(0, now - timing.startedAtMs)) : 0
      const timerText = frozen ? `总启动 ${formatSeconds(elapsed)}` : `已用时 ${formatClock(elapsed)}`

      const dismiss = async () => {
        if (pickerBusy) return
        if (phase === 'choice') setPickerBusy('skip')
        try {
          const res = await fetch(API + '/dismiss', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
          if (res.ok) { setGone(true); return }
          if (res.status === 409 && phase !== 'choice') { setGone(true); return }
          let body = null
          try { body = await res.json() } catch { body = null }
          if (body && body.status && body.status.runId) {
            if (Number.isFinite(body.status.revision)) revisionRef.current = Math.max(revisionRef.current, body.status.revision)
            setSnap(body.status)
            if (invalidatePollRef.current) invalidatePollRef.current()
            if (body.status.phase !== 'choice') return
          }
          if (phase === 'choice') setPickerError((body && body.error) || `暂时无法进入工作区（HTTP ${res.status}）`)
        } catch (error) {
          if (phase === 'choice') setPickerError('暂时无法进入工作区：' + String(error?.message || error))
        } finally { setPickerBusy('') }
      }

      const applySelection = async () => {
        if (pickerBusy || !selected.length) return
        setPickerBusy('apply'); setPickerError(''); setHandoffError('')
        try {
          const res = await fetch(API + '/updates/apply', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ scanId, selections: selected }),
          })
          let body = null
          try { body = await res.json() } catch { body = null }
          // Adopt the accepted snapshot now. A stale conditional poll must
          // never leave enabled chooser buttons over a running installation.
          if (!res.ok || !body || body.ok === false) {
            if (body && body.status && body.status.runId) {
              if (Number.isFinite(body.status.revision)) revisionRef.current = Math.max(revisionRef.current, body.status.revision)
              setSnap(body.status)
              if (invalidatePollRef.current) invalidatePollRef.current()
            }
            throw new Error((body && body.error) || `HTTP ${res.status}`)
          }
          if (body.status && body.status.runId) {
            if (Number.isFinite(body.status.revision)) revisionRef.current = Math.max(revisionRef.current, body.status.revision)
            setSnap(body.status)
            if (invalidatePollRef.current) invalidatePollRef.current()
          }
        } catch (error) {
          setPickerError('无法开始更新：' + String(error?.message || error) + '。未勾选的项目不会更新。')
        } finally { setPickerBusy('') }
      }

      const retryHandoff = () => {
        handoffStarted.current = null
        setPickerError(''); setHandoffError('')
        setHandoffRetry(value => value + 1)
      }

      const refreshChooser = async () => {
        if (pickerBusy) return
        setPickerBusy('retry'); setPickerError(''); setHandoffError('')
        try {
          const res = await fetch(API + '/status', { credentials: 'same-origin', cache: 'no-store' })
          const body = await res.json()
          if (!res.ok || !body || !body.runId) throw new Error((body && body.error) || `HTTP ${res.status}`)
          setSnap(body)
        } catch (error) { setPickerError('无法重新读取更新清单：' + String(error?.message || error)) }
        finally { setPickerBusy('') }
      }

      if (phase === 'choice') {
        return h(UpdatePicker, {
          snap, selected,
          onToggle: (id, active) => { setPickerError(''); setHandoffError(''); setSelected(previous => active ? [...new Set([...previous, id])] : previous.filter(value => value !== id)) },
          onSelectAll: () => { setPickerError(''); setHandoffError(''); setSelected((snap.updates.options || []).map(option => option.id)) },
          onClear: () => { setPickerError(''); setHandoffError(''); setSelected([]) },
          onApply: () => void applySelection(),
          onSkip: () => void dismiss(),
          onRetry: () => void refreshChooser(),
          busy: pickerBusy, error: pickerError || handoffError,
        })
      }

      let sub
      if (phase === 'applying') {
        sub = '已确认你的选择，只执行已勾选的项目；不会自动重启，也不会替你确认官方安装。'
      } else if (phase === 'handoff') {
        sub = explicitApply && explicitApply.pluginNames && explicitApply.pluginNames.length
          ? '所选插件的结果已保留。正在调用官方桌面更新器处理 Harness；在官方窗口确认前不会安装。'
          : '正在调用官方桌面更新器处理 Harness；在官方窗口确认前不会安装。'
      } else if (explicitComplete) {
        if (explicitApply.ok === false) sub = '所选更新未全部成功，未勾选的项目未被本次操作更新；详情见下方，可在 设置 → Start-Up 启动 中重新检查。'
        else if (explicitApply.harnessSelected) sub = '所选插件步骤已完成；Harness 更新已转交官方桌面更新器，尚未确认安装结果。'
        else sub = '所选插件更新步骤已完成，未勾选的项目保持原版本；即将自动进入 DeepSeek Harness。'
      } else if (attention) {
        sub = ready ? '有未解决的问题需要你留意。首屏不会自动关闭；可以先进入工作区，再在 Start-Up 设置中重试。' : '启动过程中发现需要你处理的问题，详情见下方；此提示不会自动消失。'
      } else if (backgroundMode) {
        if (ready) {
          if (backgroundRunning) sub = '插件已加载完成，更新与版本检查在后台继续；即将自动进入 DeepSeek Harness。'
          else if (snap.ok === false) sub = '已可进入工作区；部分后台步骤需要留意，详情可在 设置 → Start-Up 启动 中查看。'
          else sub = '插件已加载完成，后台维护本轮已结束；即将自动进入 DeepSeek Harness。'
        } else sub = '正在装载扩展插件；更新与版本检查将在后台进行，不阻塞进入工作区。（已安装的插件较多时，需要等待更长时间）'
      } else {
        if (ready) {
          sub = snap.ok === false
            ? '已可进入工作区；部分启动检查项需要处理，详情可在 设置 → Start-Up 启动 中查看。'
            : '扩展插件装载与本轮启动检查均已完成，即将自动进入 DeepSeek Harness。'
        } else if (snap.phase === 'tasks') sub = '扩展插件已就绪；正在完成本轮启动检查，全部结束后自动进入工作区。'
        else sub = '正在装载扩展插件并准备启动界面；全部完成后将自动进入工作区。（已安装的插件较多时，需要等待更长时间）'
      }

      let maintenanceNote
      if (phase === 'applying') maintenanceNote = '正在应用所选项目'
      else if (phase === 'handoff') maintenanceNote = '等待官方更新器接管'
      else if (maintenanceRunning) maintenanceNote = backgroundMode ? '后台检查中 · 不阻塞启动' : '正在完成启动检查'
      else if (snap.maintenancePhase === 'complete') maintenanceNote = '本轮已结束'
      else maintenanceNote = backgroundMode ? '将在装载完成后继续' : '将在插件就绪后开始'

      const title = phase === 'applying' ? '正在执行所选更新'
        : phase === 'handoff' ? '正在转交官方更新器'
          : explicitComplete ? (explicitApply.ok === false ? '部分所选项目需要处理' : '所选更新流程已完成')
            : attention && ready ? '启动检查需要处理' : ready ? '准备就绪' : '正在准备你的工作区'
      const currentLine = phase === 'applying' || phase === 'handoff' ? (snap.current || '正在处理所选更新')
        : explicitComplete ? (explicitApply.ok === false ? '所选更新未全部成功，请查看下方详情' : '所选更新流程已完成，可以进入工作区')
          : attention && ready ? '有未解决的问题，请查看提示；可先进入工作区，再立即检查' : ready ? '插件装载完成，可以进入工作区' : (snap.current || '正在启动…')

      let footLeft
      if (phase === 'applying') footLeft = h('div', { className: 'dsu-note' }, '正在应用你刚才勾选的项目；未勾选的项目不会更新，已成功的步骤会保留。')
      else if (phase === 'handoff') footLeft = h('div', { className: 'dsu-note' }, '正在调用官方桌面更新器。只有官方窗口确认并完成安装后，才表示 Harness 更新成功。')
      else if (explicitComplete) {
        if (explicitApply.ok === false) footLeft = h('div', { className: 'dsu-note' }, '本次所选步骤未全部成功，未勾选的项目未被本次操作更新。可进入工作区后在 设置 → Start-Up 启动 查看详情或重新检查。')
        else if (explicitApply.harnessSelected) footLeft = h('div', { className: 'dsu-ready' }, h('i'), '已转交官方更新器 · 尚未确认安装 · 即将自动进入')
        else footLeft = h('div', { className: 'dsu-ready' }, h('i'), '所选更新步骤已完成 · 未选项目保持原版本 · 即将自动进入')
      } else if (attention) {
        footLeft = h('div', { className: 'dsu-note' }, '该问题不会自动消失。进入工作区后可在 设置 → Start-Up 启动 按提示处理并点“立即检查”；检查成功前仍会保留记录。')
      } else if (ready) {
        footLeft = backgroundRunning
          ? h('div', { className: 'dsu-ready' }, h('i'), '已就绪 · 后台检查继续运行 · 即将自动进入')
          : (snap.ok === false
            ? h('div', { className: 'dsu-note' }, snap.phase === 'ready' ? '部分后台检查项未成功，详情可在 设置 → Start-Up 启动 查看；已成功的更改保留。' : '部分启动检查项未成功，详情可在 设置 → Start-Up 启动 查看；已成功的更改保留。')
            : h('div', { className: 'dsu-ready' }, h('i'), backgroundMode ? '就绪 · 正在自动恢复工作区' : '就绪 · 插件与启动检查已完成 · 即将自动进入'))
      } else footLeft = h('div', { className: 'dsu-note' }, backgroundMode ? '进入工作区后，更新检查会在后台继续，可在 设置 → Start-Up 启动 调整或手动检查。' : '全部准备完成后会自动进入工作区，可在 设置 → Start-Up 启动 调整进入时机或检查范围。')
      const footActions = (complete && snap.ok === false) || (ready && attention)
        ? h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' } },
            h('button', { type: 'button', className: 'dsu-btn', disabled: pickerBusy === 'skip', onClick: dismiss }, pickerBusy === 'skip' ? '正在进入…' : (attention ? '先进入工作区' : '进入工作区'))
          )
        : null

      // The overlay becomes visible only after the host is ready, so its own
      // lifetime is not the whole boot. Show the same host-monotonic phases
      // that Settings uses: background init → startup screen → startup checks.
      const elapsedParts = frozen && timing && timing.durations ? timing.durations : null
      const phaseItems = elapsedParts ? [
        { key: '01', label: '后台初始化', value: formatSeconds(elapsedParts.coreMs) },
        { key: '02', label: '启动页阶段', value: formatSeconds(elapsedParts.pluginsMs) },
        backgroundMode
          ? { key: '03', label: '后台检查', value: '不计入', muted: true }
          : { key: '03', label: '启动检查', value: finiteMs(elapsedParts.checksMs) ? formatSeconds(elapsedParts.checksMs) : '未执行', muted: !finiteMs(elapsedParts.checksMs) },
      ] : []

      return h(React.Fragment, null,
        h(Style, { key: 'style' }),
        h('div', { className: 'dsu-root', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'DeepSeek Harness 启动进度', onContextMenu: (e) => e.preventDefault() },
          h('div', { className: 'dsu-shell' },
            h('div', { className: 'dsu-top' },
              h('div', { className: 'dsu-intro' },
                h('div', { className: 'dsu-brandline' },
                  h('span', { className: 'dsu-mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
                  h('div', { className: 'dsu-brand' }, 'DSH  ·  START-UP')
                ),
                h('h1', { className: 'dsu-title' }, title),
                h('div', { className: 'dsu-sub' }, sub)
              ),
              h('div', { className: 'dsu-score' },
                h('div', { className: 'dsu-percent' }, h('span', { className: 'dsu-progress-label' }, '进度'), String(percent), h('span', { className: 'dsu-percent-unit' }, '%')),
                timing ? h('div', { className: 'dsu-timer' + (frozen ? ' is-frozen' : ''), title: '从 DSH 主进程启动到可进入工作区的墙钟耗时，包含启动页出现前的后台初始化', 'aria-hidden': 'true' }, timerText) : null,
                frozen ? h('span', { className: 'dsu-live-only', role: 'status', 'aria-live': 'polite' }, timerText) : null
              )
            ),
            h('div', { className: 'dsu-bar' + (frozen ? '' : ' is-live'), role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }, h('i', { style: { width: percent + '%' } })),
            phaseItems.length ? h('div', { className: 'dsu-phases', 'aria-label': '本次启动耗时分阶段', title: '分项四舍五入至 0.1 秒，合计可能有 0.1 秒尾差' }, phaseItems.map(item => h('div', { className: 'dsu-phase' + (item.muted ? ' is-muted' : ''), key: item.key },
              h('span', { className: 'dsu-phase-key' }, item.key),
              h('span', { className: 'dsu-phase-label' }, item.label),
              h('span', { className: 'dsu-phase-value' }, item.value)
            ))) : null,
            h('div', { className: 'dsu-current' },
              h('span', { className: 'dsu-pulse' + (ready ? ' is-ready' : '') }),
              h('span', null, currentLine)
            ),
            attention ? h(AttentionNotice, { attention, tone: 'overlay' }) : null,

            h('div', { className: 'dsu-card' },
              h('div', { className: 'dsu-card-head' },
                h('div', { className: 'dsu-card-title' }, pluginDone ? '扩展插件' : '正在装载扩展插件'),
                h('div', { className: 'dsu-count' }, `${counts.settled || 0} / ${counts.total || 0} 已处理` + (counts.loading ? ` · ${counts.loading} 个加载中` : ''))
              ),
              plugins.length
                ? h('div', { className: 'dsu-plugins' }, plugins.map((p, i) => h('div', { className: 'dsu-plugin is-' + p.status, key: p.key || p.id || i },
                    h('span', { className: 'dsu-dot' }),
                    h('span', { className: 'dsu-plugin-name' }, p.name || p.id),
                    h('span', { className: 'dsu-plugin-state' }, PLUGIN_LABEL[p.status] || p.status)
                  )))
                : h('div', { className: 'dsu-empty' }, '正在等待插件加载器报告状态…')
            ),

            h('div', { className: 'dsu-card dsu-tasks' },
              h('div', { className: 'dsu-card-head', style: { paddingBottom: '3px' } },
                h('div', { className: 'dsu-card-title' }, (phase === 'applying' || phase === 'handoff' || explicitComplete) ? '所选更新进度' : (backgroundMode ? '后台维护' : '启动检查')),
                h('div', { className: 'dsu-count' }, maintenanceNote)
              ),
              tasks.map((t, i) => h('div', { className: 'dsu-task is-' + t.status, key: t.id || i },
                h('div', { className: 'dsu-task-mark' }, TASK_ICON[t.status] || String(i + 1)),
                h('div', { className: 'dsu-task-body' },
                  h('div', { className: 'dsu-task-head' },
                    h('div', { className: 'dsu-task-title' }, t.title),
                    h('div', { className: 'dsu-task-status' }, t.action === 'awaitingHandoff' ? '等待转交' : (TASK_LABEL[t.status] || t.status))
                  ),
                  h('div', { className: 'dsu-task-detail' }, t.detail || '等待执行'),
                  t.status === 'running' ? h('div', { className: 'dsu-tinybar' }, h('i', { style: { width: Math.max(0, Math.min(100, Number(t.pct) || 0)) + '%' } })) : null
                )
              ))
            ),

            phase === 'handoff' && pickerBusy === 'handoff' && !pickerError
              ? h('div', { className: 'dsu-handoff-wait', role: 'status' }, h('i'), '正在等待官方桌面更新器接管；尚未安装完成。')
              : null,
            pickerError ? h('div', { className: 'dsu-pick-error', role: 'alert' },
              pickerError,
              phase === 'handoff' ? h('div', { style: { marginTop: 8 } },
                h('button', { type: 'button', className: 'dsu-pick-btn', disabled: pickerBusy === 'handoff', onClick: retryHandoff }, '重试确认转交')
              ) : null
            ) : null,
            h('div', { className: 'dsu-foot' }, footLeft, footActions)
          )
        )
      )
    }

    const ChoiceMark = ({ checked, label }) => h('span', { className: 'dss-choice-state' },
      h('span', { className: 'dss-check', 'aria-hidden': 'true' }, checked ? '✓' : ''),
      h('span', null, label)
    )

    const fmtTime = (iso) => {
      if (!iso) return '尚未运行'
      const d = new Date(iso)
      if (Number.isNaN(d.getTime())) return String(iso)
      const pad = n => String(n).padStart(2, '0')
      return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
    }

    const STATUS_LABEL = { pending: '等待中', running: '进行中', done: '已完成', latest: '已是最新', failed: '需要处理', available: '发现新版', skipped: '已跳过' }

    function TimingCard({ timing }) {
      const usable = timing && finiteMs(timing.startedAtMs)
      if (!usable) return h('section', { className: 'dss-card dss-timing-card' },
        h('div', { className: 'dss-card-head' },
          h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'clock' })), h('div', { className: 'dss-card-title' }, '上次启动')),
          h('div', { className: 'dss-card-note' }, '等待首次测量')
        ),
        h('div', { className: 'dss-empty' }, '完成一次启动后，这里会显示进入工作区用了多久，以及各阶段的耗时。')
      )
      const finished = finiteMs(timing.foregroundReadyAtMs)
      const d = timing.durations || {}
      const background = timing.mode === 'background'
      const metric = (label, value, muted) => h('div', { className: 'dss-metric' },
        h('span', { className: 'dss-metric-label' }, label),
        h('span', { className: 'dss-metric-value' + (muted ? ' is-muted' : '') }, value)
      )
      const totalText = finished ? formatSeconds(d.totalMs) : '计时中'
      const note = timing.hmrTakeover
        ? '本次代码通过热重载接管，不计入启动历史；冷重启后重新测量。'
        : '口径：从 DSH 主进程启动到可进入工作区，包含启动页出现前的后台初始化；分项四舍五入至 0.1 秒，合计可能有 0.1 秒尾差；不含进入后遮罩退出的动画。'
      const parts = finished && finiteMs(d.totalMs) && Number(d.totalMs) > 0
        ? [[d.coreMs, '后台初始化'], [d.pluginsMs, '启动页阶段'], ...(background ? [] : [[d.checksMs, '启动检查']])]
          .filter(([value]) => finiteMs(value) && Number(value) > 0)
        : []
      return h('section', { className: 'dss-card dss-timing-card' },
        h('div', { className: 'dss-card-head' },
          h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'clock' })), h('div', { className: 'dss-card-title' }, '上次启动')),
          h('div', { className: 'dss-card-note' }, finished ? fmtTime(timing.foregroundReadyAt) : (timing.hmrTakeover ? '热重载接管' : '本次启动计时中'))
        ),
        h('div', { className: 'dss-last' },
          h('div', null,
            h('div', { className: 'dss-last-kicker' }, finished ? '从后台启动到可进入工作区' : '等待可进入工作区'),
            h('div', { className: 'dss-last-value', role: 'status', 'aria-label': finished ? '上次启动总耗时 ' + totalText : '启动计时中' }, totalText),
            h('div', { className: 'dss-last-mode' }, background ? '进入方式：插件就绪后进入' : '进入方式：全部检查完成后进入')
          ),
          h('div', { className: 'dss-breakdown' },
            metric('后台初始化', formatSeconds(d.coreMs)),
            metric('启动页阶段', formatSeconds(d.pluginsMs)),
            background
              ? metric('后台检查', '后台运行 · 不计入总耗时', true)
              : metric('启动检查', formatSeconds(d.checksMs))
          )
        ),
        parts.length ? h('div', { className: 'dss-composition', 'aria-hidden': 'true' }, parts.map(([value, label], index) => h('i', { key: label, title: label, style: { flexGrow: Number(value), flexBasis: 0 } }))) : null,
        h('div', { className: 'dss-last-foot' }, note)
      )
    }

    function SettingsPage() {
      const [data, setData] = useState(null)
      const [form, setForm] = useState(null)
      const [error, setError] = useState('')
      const [message, setMessage] = useState(null)
      const [saving, setSaving] = useState(false)
      const [checking, setChecking] = useState(false)
      const [updatePick, setUpdatePick] = useState([])
      const [updateBusy, setUpdateBusy] = useState('')
      const [updateMessage, setUpdateMessage] = useState(null)
      const [conflict, setConflict] = useState(false)
      const dirty = useRef(false)
      const alive = useRef(true)
      const baseRevision = useRef('')
      const syncEpoch = useRef(0)
      const loadAbort = useRef(null)
      const updateScanId = data && data.status && data.status.updates ? data.status.updates.scanId || null : null

      const applyServer = (payload, forceForm) => {
        setData(payload)
        if (forceForm || !dirty.current) {
          if (typeof payload.settingsRevision === 'string') baseRevision.current = payload.settingsRevision
          setForm(clone(payload.settings))
          if (forceForm) dirty.current = false
        }
      }

      useEffect(() => {
        alive.current = true
        let timer = null
        let controller = null
        let etag = ''
        const schedule = () => {
          if (!alive.current || timer) return
          if (typeof document !== 'undefined' && document.hidden) return
          timer = setTimeout(() => { timer = null; void load() }, 1100)
        }
        const load = async () => {
          if (!alive.current || (typeof document !== 'undefined' && document.hidden)) return
          controller = new AbortController()
          loadAbort.current = controller
          const epoch = syncEpoch.current
          try {
            const res = await fetch(API + '/settings', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: etag ? { 'If-None-Match': etag } : undefined })
            if (res.status === 304) {
              if (alive.current && epoch === syncEpoch.current) setError('')
            } else {
              let body = null
              try { body = await res.json() } catch { body = null }
              if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
              if (res.headers && typeof res.headers.get === 'function') etag = res.headers.get('etag') || ''
              if (alive.current && epoch === syncEpoch.current) { applyServer(body, false); setError('') }
            }
          } catch (err) {
            if (alive.current && !(err && err.name === 'AbortError')) setError('无法读取 Start-Up 设置：' + String(err && err.message || err))
          }
          if (loadAbort.current === controller) loadAbort.current = null
          controller = null
          schedule()
        }
        const onVisibility = () => {
          if (typeof document === 'undefined') return
          if (document.hidden) {
            if (timer) { clearTimeout(timer); timer = null }
            if (controller) controller.abort()
          } else schedule()
        }
        if (typeof document !== 'undefined' && document.addEventListener) document.addEventListener('visibilitychange', onVisibility)
        void load()
        return () => {
          alive.current = false
          if (timer) clearTimeout(timer)
          if (controller) controller.abort()
          if (typeof document !== 'undefined' && document.removeEventListener) document.removeEventListener('visibilitychange', onVisibility)
        }
      }, [])

      useEffect(() => {
        setUpdatePick([])
        setUpdateMessage(null)
      }, [updateScanId])

      const edit = (next) => { dirty.current = true; setForm(next); setMessage(null) }
      const toggle = (id, value) => {
        const next = clone(form)
        next.modules[id] = value
        edit(next)
      }
      const setEntryMode = (entryMode) => {
        const next = clone(form)
        next.entryMode = entryMode
        edit(next)
      }
      const setScheduleMode = (mode) => {
        const next = clone(form)
        next.schedule = { mode, weekday: Number(form.schedule && form.schedule.weekday) || 1 }
        edit(next)
      }
      const setWeekday = (weekday) => {
        const next = clone(form)
        next.schedule = { mode: 'weekly', weekday }
        edit(next)
      }
      const resetDefaults = () => {
        dirty.current = true
        setForm(clone(data.defaults))
        setMessage(null)
      }
      const save = async () => {
        if (saving || !form) return
        setSaving(true); setMessage(null)
        syncEpoch.current += 1
        if (loadAbort.current) loadAbort.current.abort()
        try {
          const payload = { ...form }
          if (baseRevision.current) payload.expectedRevision = baseRevision.current
          const res = await fetch(API + '/settings', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) })
          let body = null
          try { body = await res.json() } catch { body = null }
          if (res.status === 409) {
            setConflict(true)
            setMessage({ kind: 'err', text: (body && body.error ? body.error : '设置已在其他窗口更新') + '。未保存的修改仍然保留；请先载入最新设置，再重新应用你的修改。' })
            return
          }
          if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
          dirty.current = false
          setConflict(false)
          applyServer(body, true)
          setMessage({ kind: 'ok', text: (body && body.note) || '已保存到本机设置。后续检查按新设置运行；正在运行的一轮不会被打断。' })
        } catch (err) { setMessage({ kind: 'err', text: '保存失败：' + String(err && err.message || err) }) }
        finally { setSaving(false) }
      }
      const reloadSettings = async () => {
        if (saving) return
        setSaving(true); setMessage(null)
        syncEpoch.current += 1
        if (loadAbort.current) loadAbort.current.abort()
        try {
          const res = await fetch(API + '/settings', { credentials: 'same-origin', cache: 'no-store' })
          let body = null
          try { body = await res.json() } catch { body = null }
          if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
          dirty.current = false
          setConflict(false); setError(''); applyServer(body, true)
          setMessage({ kind: 'ok', text: '已载入其他窗口保存的最新设置；请在此版本上重新修改。' })
        } catch (err) { setMessage({ kind: 'err', text: '无法载入最新设置：' + String(err && err.message || err) }) }
        finally { setSaving(false) }
      }
      const checkNow = async () => {
        if (checking) return
        setChecking(true); setMessage(null)
        try {
          const res = await fetch(API + '/check', { method: 'POST', credentials: 'same-origin', cache: 'no-store' })
          let body = null
          try { body = await res.json() } catch { body = null }
          if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || (body && body.reason) || `HTTP ${res.status}`)
          if (body.status) setData(prev => prev ? { ...prev, status: body.status } : prev)
          setMessage({ kind: 'ok', text: '已开始手动立即检查：不受日程限制，只运行已开启的模块。进度与结果见下方。' })
        } catch (err) { setMessage({ kind: 'err', text: '无法开始检查：' + String(err && err.message || err) }) }
        finally { setChecking(false) }
      }
      const toggleUpdate = (id, active) => {
        setUpdateMessage(null)
        setUpdatePick(previous => active ? [...new Set([...previous, id])] : previous.filter(value => value !== id))
      }
      const applyUpdates = async () => {
        if (updateBusy) return
        const updates = status.updates || {}
        const options = Array.isArray(updates.options) ? updates.options : []
        const selections = updatePick.filter(id => options.some(option => option.id === id))
        if (!updates.scanId || !selections.length) return
        setUpdateBusy('apply'); setUpdateMessage(null)
        try {
          const res = await fetch(API + '/updates/apply', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ scanId: updates.scanId, selections }),
          })
          let body = null
          try { body = await res.json() } catch { body = null }
          if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
          if (body.status) setData(previous => previous ? { ...previous, status: body.status } : previous)
          setUpdatePick([])
          const hasHarness = selections.includes('harness')
          setUpdateMessage({ kind: 'ok', text: hasHarness
            ? '已提交所选项目。插件按选择执行；Harness 将转交官方桌面更新器继续，安装与重启由你在官方窗口确认。'
            : `已提交 ${selections.length} 个所选插件更新；未勾选的项目保持原版本。进度与结果见下方。` })
        } catch (error) {
          setUpdateMessage({ kind: 'err', text: '无法应用所选更新：' + String(error?.message || error) })
        } finally { setUpdateBusy('') }
      }

      if (!data || !form) return h(React.Fragment, null, h(Style),
        h('div', { className: 'dss-root' },
          h('h2', { className: 'dss-title' }, 'Start-Up 启动闸门'),
          error ? h('div', { className: 'dss-msg err' }, error) : h('div', { className: 'dss-note', style: { marginTop: 10 } }, '正在读取设置与最近一次运行状态…')
        )
      )

      const status = data.status || { tasks: [] }
      const running = status.running === true
      const enabledCount = MODULES.filter(item => form.modules[item.id] !== false).length
      const updatesState = status.updates || {}
      const updateOptions = Array.isArray(updatesState.options) ? updatesState.options : []
      const updateChoices = updatePick.filter(id => updateOptions.some(option => option.id === id))
      const waitingChoice = updateOptions.length > 0 && !running && status.phase !== 'handoff'
      const lastFailure = status.lastFailure || null
      const badge = running ? ['is-warn', status.maintenancePhase === 'applying' || status.maintenancePhase === 'handoff' ? '更新进行中' : '检查进行中'] : (lastFailure || status.ok === false ? ['is-bad', '有项目需要处理'] : (waitingChoice ? ['is-warn', '等待选择'] : (status.phase === 'complete' ? ['is-ok', '已完成'] : ['', '空闲'])))
      const weekdays = Array.isArray(data.weekdays) && data.weekdays.length === 7 ? data.weekdays : WEEKDAYS
      const weekdayIndex = Math.max(0, Math.min(6, (Number(form.schedule && form.schedule.weekday) || 1) - 1))
      const frequency = FREQUENCIES.find(item => item.id === (form.schedule && form.schedule.mode)) || FREQUENCIES[0]
      const entryMode = ENTRY_MODES.find(item => item.id === form.entryMode) || ENTRY_MODES[0]
      const scheduleSummary = frequency.id === 'weekly' ? `每${weekdays[weekdayIndex]}检查` : frequency.title
      const isDirty = dirty.current
      const lastApply = updatesState.lastApply || null
      const lastPluginTask = (status.tasks || []).find(task => task.id === 'plugins')
      const updatedCount = lastApply && Number.isFinite(lastApply.updated) ? lastApply.updated : (Number(lastPluginTask && lastPluginTask.updated) || 0)
      const updateOutcome = updateMessage || (lastApply && ['handed-off', 'returned', 'complete'].includes(lastApply.state) ? {
        kind: lastApply.state === 'returned' || lastApply.ok === false ? 'err' : 'ok',
        text: lastApply.state === 'returned'
          ? '最近一次未完成 Harness 转交：' + (lastApply.error || '未能打开官方桌面更新器') + '。所选插件步骤的结果已保留；Harness 尚未安装，可以重新选择。'
          : lastApply.state === 'handed-off'
            ? '最近一次转交结果：所选插件步骤已结束；Harness 已转交官方桌面更新器，尚未确认安装结果，请以官方窗口为准。'
            : lastApply.ok === false
              ? '最近一次应用所选更新未全部成功：' + (lastApply.error || '详情见下方任务与插件列表。')
              : `最近一次应用完成：${updatedCount} 个所选插件步骤已完成；未勾选项目未更新。`,
      } : null)

      return h(React.Fragment, null, h(Style), h('div', { className: 'dss-root' },
        h('div', { className: 'dss-head' },
          h('div', { className: 'dss-heading' },
            h('span', { className: 'dss-mark', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
            h('div', null,
              h('h2', { className: 'dss-title' }, 'Start-Up 启动闸门'),
              h('div', { className: 'dss-sub' }, '决定何时进入工作区、启动时运行哪些检查，以及自动检查的频率。')
            )
          ),
          h('span', { className: 'dss-badge ' + badge[0] }, badge[1])
        ),

        h('div', { className: 'dss-savebar' },
          h('div', { className: 'dss-save-copy' },
            h('div', { className: 'dss-save-state' + (isDirty ? ' is-dirty' : '') }, h('i'), isDirty ? '有未保存的更改' : '已保存到本机'),
            h('div', { className: 'dss-save-summary' }, `${entryMode.title} · 已开启 ${enabledCount} / ${MODULES.length} 项检查 · ${scheduleSummary}`)
          ),
          h('div', { className: 'dss-actions' },
            h('button', { type: 'button', className: 'dss-btn', disabled: saving || !isDirty, onClick: resetDefaults }, '恢复默认'),
            h('button', { type: 'button', className: 'dss-btn primary', disabled: saving || !isDirty, onClick: () => void save() }, saving ? '保存中…' : '保存设置')
          )
        ),
        error ? h('div', { className: 'dss-msg err' }, error) : null,
        message ? h('div', { className: 'dss-msg ' + message.kind, role: message.kind === 'err' ? 'alert' : 'status' }, message.text,
          conflict ? h('button', { type: 'button', className: 'dss-btn', style: { marginLeft: 10 }, disabled: saving, onClick: () => void reloadSettings() }, '载入最新设置') : null) : null,
        lastFailure ? h(AttentionNotice, { attention: lastFailure, tone: 'settings', acknowledged: Boolean(lastFailure.acknowledgedAt) }) : null,

        h('section', { className: 'dss-card' },
          h('div', { className: 'dss-card-head' },
            h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'enter' })), h('div', { className: 'dss-card-title' }, '进入工作区的时机')),
            h('div', { className: 'dss-card-note' }, '更改后从下次冷启动生效')
          ),
          h('div', { className: 'dss-options', role: 'radiogroup', 'aria-label': '进入工作区的时机' },
            ENTRY_MODES.map(item => {
              const active = form.entryMode === item.id
              return h('button', {
                key: item.id, type: 'button', role: 'radio', 'aria-checked': active ? 'true' : 'false',
                className: 'dss-choice' + (active ? ' is-selected' : ''), disabled: saving, onClick: () => setEntryMode(item.id),
              },
                h('span', { className: 'dss-choice-copy' },
                  h('span', { className: 'dss-label' }, item.title + (item.id === 'wait-all' ? ' · 默认' : '')),
                  h('span', { className: 'dss-hint' }, item.hint)
                ),
                h(ChoiceMark, { checked: active, label: active ? '已选择' : '可选' })
              )
            })
          )
        ),

        h('section', { className: 'dss-card' },
          h('div', { className: 'dss-card-head' },
            h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'controls' })), h('div', { className: 'dss-card-title' }, '启动检查模块')),
            h('div', { className: 'dss-card-note' }, `已开启 ${enabledCount} / ${MODULES.length}`)
          ),
          h('div', { className: 'dss-options' }, MODULES.map(item => {
            const active = form.modules[item.id] !== false
            return h('button', {
              key: item.id, type: 'button', role: 'switch', 'aria-checked': active ? 'true' : 'false',
              className: 'dss-choice' + (active ? ' is-selected' : ''), disabled: saving, onClick: () => toggle(item.id, !active),
            },
              h('span', { className: 'dss-choice-copy' },
                h('span', { className: 'dss-label' }, item.title),
                h('span', { className: 'dss-hint' }, item.hint)
              ),
              h(ChoiceMark, { checked: active, label: active ? '已开启' : '已关闭' })
            )
          }))
        ),

        h('section', { className: 'dss-card' },
          h('div', { className: 'dss-card-head' },
            h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'calendar' })), h('div', { className: 'dss-card-title' }, '自动检查频率')),
            h('div', { className: 'dss-card-note' }, '按本机日期判断')
          ),
          h('div', { className: 'dss-field' },
            h('div', { className: 'dss-field-title' }, '启动时何时自动检查更新'),
            h('div', { className: 'dss-segments', role: 'radiogroup', 'aria-label': '自动检查频率' }, FREQUENCIES.map(item => {
              const active = frequency.id === item.id
              return h('button', {
                key: item.id, type: 'button', role: 'radio', 'aria-checked': active ? 'true' : 'false',
                className: 'dss-segment' + (active ? ' is-selected' : ''), disabled: saving, onClick: () => setScheduleMode(item.id),
              }, active ? h('span', { className: 'dss-check', 'aria-hidden': 'true' }, '✓') : null, item.title)
            })),
            h('div', { className: 'dss-segment-help' }, frequency.hint),
            frequency.id === 'weekly'
              ? h('div', { className: 'dss-weekdays' },
                  h('span', { className: 'dss-weekdays-label' }, '每周检查日'),
                  h('div', { className: 'dss-days', role: 'radiogroup', 'aria-label': '每周检查日' }, weekdays.map((name, index) => {
                    const active = weekdayIndex === index
                    return h('button', {
                      key: name, type: 'button', role: 'radio', 'aria-checked': active ? 'true' : 'false',
                      className: 'dss-day' + (active ? ' is-selected' : ''), disabled: saving, onClick: () => setWeekday(index + 1),
                    }, name)
                  }))
                )
              : null,
            h('div', { className: 'dss-decision' },
              h('b', null, '按已保存设置，服务器本次判断：'),
              h('span', null, (data.schedule && data.schedule.reason) || '—')
            )
          )
        ),

        h('section', { className: 'dss-card', 'aria-label': '待更新清单' },
          h('div', { className: 'dss-card-head' },
            h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'download' })), h('div', { className: 'dss-card-title' }, '待更新清单')),
            h('div', { className: 'dss-card-note' }, updateOptions.length ? `${updateOptions.length} 项可选 · 只执行已勾选项目` : '当前没有待决定的更新')
          ),
          updateOutcome ? h('div', { style: { padding: '0 17px' } }, h('div', { className: 'dss-msg ' + updateOutcome.kind, role: 'status' }, updateOutcome.text)) : null,
          updateOptions.length
            ? h(React.Fragment, null,
                h('div', { className: 'dss-options', role: 'group', 'aria-label': '选择要更新的项目' }, updateOptions.map(option => {
                  const active = updateChoices.includes(option.id)
                  const harnessOption = option.type === 'harness'
                  return h('button', {
                    key: option.id, type: 'button', role: 'checkbox', 'aria-checked': active ? 'true' : 'false',
                    className: 'dss-choice' + (active ? ' is-selected' : ''), disabled: running || Boolean(updateBusy),
                    onClick: () => toggleUpdate(option.id, !active),
                  },
                    h('span', { className: 'dss-choice-copy' },
                      h('span', { className: 'dss-label' }, harnessOption ? 'DeepSeek Harness' : option.name),
                      h('span', { className: 'dss-hint' }, `${option.from} → ${option.to} · ${harnessOption ? '由官方桌面更新器继续，安装与重启须在官方界面确认' : '通过官方插件管理器升级，兼容版本可用'}`)
                    ),
                    h(ChoiceMark, { checked: active, label: active ? '已选择' : '可选' })
                  )
                })),
                h('div', { className: 'dss-field', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' } },
                  h('div', { className: 'dss-note', style: { flex: '1 1 280px' } }, '未勾选的项目不会更新。这里的选择只对本次清单有效；重新检查后会生成新的清单。'),
                  h('button', { type: 'button', className: 'dss-btn primary', disabled: running || Boolean(updateBusy) || updateChoices.length === 0, onClick: () => void applyUpdates() },
                    updateBusy === 'apply' ? '正在提交…' : running ? (status.maintenancePhase === 'applying' ? '更新进行中…' : status.maintenancePhase === 'handoff' ? '等待官方更新器…' : '检查进行中…') : `更新所选项目（${updateChoices.length}）`
                  )
                )
              )
            : h('div', { className: 'dss-empty' }, '最近一次检查没有发现可选更新，或尚未完成扫描。点击下方“立即检查”可以重新获取清单；检查本身不会安装任何项目。'),
          lastApply && lastApply.state === 'handed-off' && !updatesState.apply ? h('div', { className: 'dss-field' },
            h('button', { type: 'button', className: 'dss-note', style: { appearance: 'none', border: 0, background: 'none', padding: 0, cursor: 'pointer', textDecoration: 'underline' }, onClick: () => void checkNow() }, '重新检查是否有新的待更新项目')
          ) : null
        ),

        h(TimingCard, { timing: data.timing }),

        h('section', { className: 'dss-card' },
          h('div', { className: 'dss-card-head' },
            h('div', { className: 'dss-card-titlewrap' }, h('span', { className: 'dss-card-glyph' }, h(Glyph, { name: 'pulse' })), h('div', { className: 'dss-card-title' }, '运行状态与立即检查')),
            h('div', { className: 'dss-card-note' }, (status.reason === 'manual' ? '手动触发' : status.reason === 'automatic' ? '启动自动触发' : status.reason === 'automatic-skipped' ? '按频率跳过' : '尚未运行') + ' · ' + fmtTime(status.startedAt || status.finishedAt))
          ),
          h('div', { className: 'dss-field' },
            h('div', { className: 'dss-choice-copy', style: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, flexWrap: 'wrap' } },
              h('div', { style: { flex: '1 1 280px', minWidth: 0 } },
                h('div', { className: 'dss-label' }, '立即检查一次'),
                h('div', { className: 'dss-hint' }, '忽略自动检查的日期与频率，立刻运行上面已开启的模块；已关闭的模块会显示“已跳过”。不会重启应用，也不会替你确认官方 Harness 安装。'),
                status.autoSkippedReason ? h('div', { className: 'dss-hint' }, '最近一次启动跳过原因：' + status.autoSkippedReason) : null
              ),
              h('div', { className: 'dss-control' },
                h('button', { type: 'button', className: 'dss-btn blue', disabled: checking || running || enabledCount === 0, onClick: () => void checkNow() }, checking ? '请求中…' : running ? '检查进行中…' : '立即检查')
              )
            )
          ),
          status.tasks.length
            ? status.tasks.map(task => h('div', { className: 'dss-task', key: task.id },
                h('span', { className: 'dss-dot ' + task.status }),
                h('div', { className: 'dss-task-body' },
                  h('div', { className: 'dss-task-top' },
                    h('div', { className: 'dss-task-title' }, task.title),
                    h('div', { className: 'dss-task-state ' + task.status }, STATUS_LABEL[task.status] || task.status)
                  ),
                  h('div', { className: 'dss-task-detail' }, task.detail || '等待执行'),
                  Array.isArray(task.items) && task.items.some(item => ['failed', 'deferred', 'skipped'].includes(item.status))
                    ? h('ul', { className: 'dss-items' }, task.items.filter(item => ['failed', 'deferred', 'skipped'].includes(item.status)).map((item, index) => h('li', { key: item.name + index, className: item.status },
                        (item.status === 'failed' ? '✗ ' : item.status === 'deferred' ? '↷ ' : '– ') + item.name + (item.from && item.to ? ` ${item.from} → ${item.to}` : item.from ? ` ${item.from}` : '') + '：' + (item.detail || item.status)
                      )))
                    : null
                )
              ))
            : h('div', { className: 'dss-empty' }, '等待首次启动检查状态写入…')
        ),
        h('div', { className: 'dss-note', style: { marginTop: 12 } }, '说明：这里的“插件更新检查”由 Start-Up 自身执行；其他第三方自动更新插件若有独立设置，不受这里的开关控制。')
      ))
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'dsh-start-up-overlay', order: 0 }, Gate)
        )
        ctx.slots.inject('settings.section', () =>
          ctx.slots.register({
            name: 'settings.section', id: 'dsh-start-up-settings', order: 64,
            label: () => {
              const locale = (() => { try { return ctx.get('locale')?.getLocale()?.active || 'zh-CN' } catch { return 'zh-CN' } })()
              return String(locale).toLowerCase().startsWith('en') ? 'Start-Up' : 'Start-Up 启动'
            },
          }, SettingsPage)
        )
      },
    }
  },
})
