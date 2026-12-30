/**
 * dsh-tools-access — Web 控制台（只读）。
 *
 * 零构建、零额外依赖：通过 DSH 的模块加载器接入 sidebar + main 槽位，
 * 数据来自同源 /api/tools-access；所有业务计算都在 Host 的脱敏快照里完成。
 */

window.__ModuleLoader__.load({
  id: '@kaijerome/dsh-tools-access',
  factory(require) {
    const React = require('react');
    const h = React.createElement;
    const { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } = React;

    const API_BASE = '/api/tools-access';
    const MAX_SIM = 4000;
    const STYLE_ID = 'dsh-tools-access-console-style';

    const CSS = `
.ta-root{
  /* 固定使用设计稿的深色配色，避免被宿主主题变量改成另一种界面。 */
  --ta-bg:#0d1315;
  --ta-surface:#151e21;
  --ta-surface-2:#1c282c;
  --ta-overlay:#202e33;
  --ta-border:#2a3a3f;
  --ta-border-strong:#3d5259;
  --ta-text:#eef7f5;
  --ta-muted:#91a6ac;
  --ta-accent:#24cba9;
  --ta-blue:#5c9dff;
  --ta-violet:#a58cff;
  --ta-amber:#f5b955;
  --ta-green:#45d48b;
  --ta-red:#ff7079;
  --ta-mono:"Cascadia Code","JetBrains Mono","SFMono-Regular",Consolas,"Liberation Mono",monospace;
  --ta-shadow:0 18px 44px rgba(0,8,10,.18);
  position:relative;
  container:ta / inline-size;
  width:100%;
  min-width:0;
  height:100%;
  min-height:100%;
  overflow-y:auto;
  overflow-x:hidden;
  color:var(--ta-text);
  background:var(--ta-bg);
  background:
    radial-gradient(920px 430px at 92% -8%,rgba(36,203,169,.14),transparent 65%),
    radial-gradient(700px 360px at -4% 4%,rgba(92,157,255,.085),transparent 68%),
    var(--ta-bg);
  color-scheme:dark;
  isolation:isolate;
}
.ta-root *{box-sizing:border-box}
.ta-root button,.ta-root input,.ta-root select,.ta-root textarea{font:inherit}
.ta-root button{-webkit-tap-highlight-color:transparent}
.ta-root button:focus-visible,.ta-root input:focus-visible,.ta-root select:focus-visible,.ta-root textarea:focus-visible,.ta-root summary:focus-visible{outline:2px solid var(--ta-accent);outline-offset:2px}
.ta-root ::selection{background:rgba(36,203,169,.28)}
.ta-root ::-webkit-scrollbar{width:8px;height:8px}
.ta-root ::-webkit-scrollbar-thumb{background:var(--ta-border-strong);border-radius:999px}
.ta-root ::-webkit-scrollbar-track{background:transparent}

.ta-shell{position:relative;z-index:1;display:flex;flex-direction:column;gap:17px;width:100%;max-width:1480px;min-height:100%;margin:0 auto;padding:clamp(18px,2.5cqw,32px) clamp(15px,2.7cqw,38px) 24px}
.ta-hero{display:flex;flex-direction:column;gap:0}
.ta-hero-top{display:flex;align-items:flex-start;justify-content:space-between;gap:20px}
.ta-brand{display:flex;align-items:center;gap:15px;min-width:0}
.ta-mark{display:grid;place-items:center;flex:0 0 auto;width:52px;height:52px;border-radius:16px;color:#03231c;background:linear-gradient(135deg,#6ff5d9 0%,#24cba9 48%,#4b95ff 135%);box-shadow:0 11px 30px rgba(36,203,169,.24),inset 0 1px 0 rgba(255,255,255,.35)}
.ta-mark svg{width:29px;height:29px}
.ta-brand-copy{min-width:0}
.ta-kicker{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin:0;color:var(--ta-accent);font-size:10px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;line-height:1.4}
.ta-kicker-dot{width:6px;height:6px;border-radius:50%;background:var(--ta-accent);box-shadow:0 0 0 3px rgba(36,203,169,.14);animation:ta-pulse 2.6s ease-in-out infinite}
.ta-version{padding:1px 6px;border:1px solid rgba(36,203,169,.24);border-radius:999px;color:var(--ta-muted);font-size:9px;font-weight:600;letter-spacing:.05em}
.ta-hero h1{margin:5px 0 3px;color:var(--ta-text);font-size:clamp(25px,2.6cqw,34px);font-weight:750;line-height:1.16;letter-spacing:-.025em}
.ta-subtitle{margin:0;color:var(--ta-muted);font-size:13px;line-height:1.65}
.ta-hero-actions{display:flex;align-items:center;flex:0 0 auto;gap:8px;padding-top:5px}
.ta-hero-meta{display:flex;flex-wrap:wrap;align-items:center;gap:5px 9px;margin:11px 0 0 67px;color:var(--ta-muted);font-size:11px;line-height:1.5}
.ta-hero-meta i{display:inline-block;width:3px;height:3px;border-radius:50%;background:var(--ta-border-strong)}
.ta-sync-warn{color:var(--ta-amber)}

.ta-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:8px 12px;border:1px solid var(--ta-border);border-radius:11px;background:var(--ta-surface-2);color:var(--ta-text);font-size:12.5px;font-weight:650;line-height:1.2;white-space:nowrap;cursor:pointer;transition:border-color .16s ease,background .16s ease,transform .16s ease,opacity .16s ease}
.ta-btn:hover:not(:disabled){border-color:var(--ta-border-strong);background:var(--ta-overlay);transform:translateY(-1px)}
.ta-btn:active:not(:disabled){transform:translateY(0)}
.ta-btn:disabled{opacity:.52;cursor:default}
.ta-btn-primary{border-color:transparent;background:linear-gradient(135deg,#62efd2,#22c3a2);color:#04241d;box-shadow:0 8px 22px rgba(36,203,169,.2)}
.ta-btn-primary:hover:not(:disabled){border-color:transparent;background:linear-gradient(135deg,#72f5db,#2bd0ad);filter:brightness(1.03)}
.ta-btn-quiet{border-color:transparent;background:transparent;color:var(--ta-muted);padding:7px 8px;min-height:30px}
.ta-btn-quiet:hover:not(:disabled){border-color:var(--ta-border);background:var(--ta-surface-2);color:var(--ta-text)}
.ta-auto{position:relative;border-style:dashed;background:transparent;color:var(--ta-muted)}
.ta-auto .ta-auto-dot{width:6px;height:6px;border-radius:50%;background:var(--ta-border-strong);transition:background .16s ease,box-shadow .16s ease}
.ta-auto[aria-pressed="true"]{border-style:solid;border-color:rgba(36,203,169,.24);color:var(--ta-accent);background:rgba(36,203,169,.065)}
.ta-auto[aria-pressed="true"] .ta-auto-dot{background:var(--ta-accent);box-shadow:0 0 0 3px rgba(36,203,169,.13)}
.ta-spin{animation:ta-spin .85s linear infinite}
.ta-icon{display:block;flex:0 0 auto}

.ta-tabs{display:flex;align-items:center;gap:4px;width:fit-content;max-width:100%;padding:5px;border:1px solid var(--ta-border);border-radius:14px;background:color-mix(in srgb,var(--ta-surface) 86%,transparent);overflow-x:auto;scrollbar-width:none}
.ta-tabs::-webkit-scrollbar{display:none}
.ta-tab{display:inline-flex;align-items:center;justify-content:center;gap:7px;min-height:35px;padding:7px 15px;border:0;border-radius:10px;background:transparent;color:var(--ta-muted);font-size:12.5px;font-weight:600;white-space:nowrap;cursor:pointer;transition:background .16s ease,color .16s ease,box-shadow .16s ease}
.ta-tab:hover{background:var(--ta-surface-2);color:var(--ta-text)}
.ta-tab[aria-selected="true"]{color:#04241d;background:linear-gradient(135deg,#67efd3,#29c8a9);box-shadow:0 6px 18px rgba(36,203,169,.2);font-weight:700}
.ta-tab-count{display:inline-grid;place-items:center;min-width:19px;height:18px;padding:0 5px;border-radius:999px;background:color-mix(in srgb,currentColor 11%,transparent);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums}
.ta-banner{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 13px;border:1px solid rgba(245,185,85,.25);border-radius:12px;background:rgba(245,185,85,.075);color:var(--ta-amber);font-size:12px;line-height:1.55}
.ta-banner-content{display:flex;align-items:flex-start;gap:8px;min-width:0}
.ta-banner .ta-btn{min-height:28px;padding:5px 9px;font-size:11px;border-color:rgba(245,185,85,.25);background:rgba(245,185,85,.075);color:var(--ta-amber)}
.ta-view{display:flex;flex-direction:column;gap:16px;min-width:0}
.ta-anim{animation:ta-fadeUp .36s cubic-bezier(.2,.8,.2,1) both}

.ta-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:14px}
.ta-stat{position:relative;display:flex;flex-direction:column;min-width:0;min-height:148px;padding:17px 18px 15px;border:1px solid var(--ta-border);border-radius:18px;background:linear-gradient(155deg,color-mix(in srgb,var(--ta-surface) 94%,white 6%),var(--ta-surface));box-shadow:var(--ta-shadow);overflow:hidden}
.ta-stat::after{content:"";position:absolute;width:150px;height:150px;right:-52px;top:-62px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--accent) 21%,transparent),transparent 68%);pointer-events:none}
.ta-accent-teal{--accent:var(--ta-accent)}
.ta-accent-blue{--accent:var(--ta-blue)}
.ta-accent-violet{--accent:var(--ta-violet)}
.ta-accent-amber{--accent:var(--ta-amber)}
.ta-accent-green{--accent:var(--ta-green)}
.ta-accent-red{--accent:var(--ta-red)}
.ta-accent-gray{--accent:#93a8ae}
.ta-stat-head{position:relative;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:10px}
.ta-stat-icon{display:grid;place-items:center;width:33px;height:33px;border:1px solid color-mix(in srgb,var(--accent) 22%,transparent);border-radius:10px;background:color-mix(in srgb,var(--accent) 13%,transparent);color:var(--accent)}
.ta-stat-label{color:var(--ta-muted);font-size:11.5px;font-weight:650;letter-spacing:.02em}
.ta-stat-value{margin-top:12px;color:var(--ta-text);font-size:32px;font-weight:750;line-height:1.08;letter-spacing:-.035em;font-variant-numeric:tabular-nums}
.ta-stat-note{display:flex;align-items:center;flex-wrap:wrap;gap:4px 7px;margin-top:auto;padding-top:9px;color:var(--ta-muted);font-size:11px;line-height:1.5}
.ta-stat-note strong{color:color-mix(in srgb,var(--accent) 70%,var(--ta-text));font-weight:650}

.ta-overview-grid{display:grid;grid-template-columns:minmax(0,1.43fr) minmax(330px,.92fr);gap:16px;align-items:start}
.ta-column{display:flex;flex-direction:column;gap:16px;min-width:0;min-height:0}
.ta-sessions-card{display:flex;flex-direction:column;min-height:0}
.ta-sessions-card .ta-live-session-list{display:flex;flex-direction:column;gap:7px;flex:1 1 auto;max-height:none;min-height:280px;overflow-y:auto;padding:1px 3px 1px 1px}
.ta-recent-card{display:flex;flex-direction:column;flex:0 0 auto;min-height:0}
.ta-recent-card .ta-empty{flex:1 1 auto}
.ta-policy-status{display:inline-flex;align-items:center;gap:5px;flex:0 0 auto;padding:4px 9px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-accent)) 28%,var(--ta-border));border-radius:999px;background:color-mix(in srgb,var(--accent,var(--ta-accent)) 10%,transparent);color:color-mix(in srgb,var(--accent,var(--ta-accent)) 78%,var(--ta-text));font-size:11px;font-weight:700;line-height:1.4;white-space:nowrap;cursor:pointer}
.ta-policy-status:hover{background:color-mix(in srgb,var(--accent,var(--ta-accent)) 16%,transparent)}
.ta-policy-pop{position:absolute;top:52px;right:16px;z-index:4;width:min(280px,calc(100% - 32px));padding:10px;border:1px solid var(--ta-border-strong);border-radius:14px;background:color-mix(in srgb,var(--ta-surface) 94%,black 6%);box-shadow:var(--ta-shadow)}
.ta-policy-pop-title{margin:0 0 8px;color:var(--ta-muted);font-size:10.5px;font-weight:700;letter-spacing:.04em}
.ta-policy-pop-item{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:4px 10px;padding:7px 4px;border-top:1px solid color-mix(in srgb,var(--ta-border) 62%,transparent);color:var(--ta-text);font-size:11.5px;line-height:1.45}
.ta-policy-pop-item:first-of-type{border-top:0}
.ta-policy-pop-item span{display:flex;flex-direction:column;gap:2px;min-width:0}
.ta-policy-pop-item small{color:var(--ta-muted);font-size:10.5px}
.ta-policy-pop-item b{font-size:11.5px;font-weight:700;white-space:nowrap}
.ta-recent-tile-count{color:var(--ta-muted);font-size:10px;font-weight:700;font-variant-numeric:tabular-nums}
.ta-recent-summary{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px;margin-bottom:10px}
.ta-recent-stat{min-width:0;padding:8px 9px 7px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 20%,var(--ta-border));border-radius:12px;background:color-mix(in srgb,var(--accent,var(--ta-surface-2)) 8%,var(--ta-surface-2))}
.ta-recent-stat small{display:flex;align-items:center;gap:5px;color:var(--ta-muted);font-size:10px;line-height:1.4}
.ta-recent-stat small i{width:6px;height:6px;border-radius:50%;background:var(--accent,var(--ta-muted))}
.ta-recent-stat b{display:block;margin-top:3px;color:var(--ta-text);font-size:18px;font-weight:740;line-height:1.15;font-variant-numeric:tabular-nums}
.ta-recent-bar{display:flex;gap:2px;width:100%;height:7px;margin:0 0 10px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,var(--ta-border) 58%,transparent)}
.ta-recent-bar span{display:block;height:100%;min-width:0}
.ta-recent-board{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;flex:1 1 auto;min-height:0;overflow:auto;align-content:start;padding:1px}
.ta-recent-tile{display:flex;flex-direction:column;gap:6px;min-width:0;padding:10px 11px 9px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 22%,var(--ta-border));border-radius:13px;background:linear-gradient(180deg,color-mix(in srgb,var(--accent,var(--ta-surface-2)) 9%,var(--ta-surface-2)),color-mix(in srgb,var(--ta-surface) 78%,transparent));color:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.ta-recent-tile:hover{border-color:color-mix(in srgb,var(--accent,var(--ta-accent)) 42%,var(--ta-border));background:color-mix(in srgb,var(--accent,var(--ta-accent)) 10%,var(--ta-surface))}
.ta-recent-tile-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.ta-recent-tile-name{display:flex;flex-direction:column;gap:3px;min-width:0}
.ta-recent-tile-name code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-text);font-family:var(--ta-mono);font-size:12px;font-weight:700;line-height:1.35}
.ta-recent-tile-name small{color:var(--ta-muted);font-size:10.5px;line-height:1.4}
.ta-recent-tile-sum{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-muted);font-size:11px;line-height:1.45}
.ta-recent-tile-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--ta-muted);font-size:10px;line-height:1.4}
.ta-recent-tile-foot time{font-family:var(--ta-mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.ta-card{position:relative;min-width:0;padding:20px;border:1px solid var(--ta-border);border-radius:20px;background:linear-gradient(155deg,color-mix(in srgb,var(--ta-surface) 95%,white 5%),var(--ta-surface) 52%);box-shadow:var(--ta-shadow)}
.ta-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:15px}
.ta-overline{margin:0 0 4px;color:var(--ta-muted);font-size:9.5px;font-weight:700;letter-spacing:.15em;line-height:1.4;text-transform:uppercase}
.ta-card-title{margin:0;color:var(--ta-text);font-size:16px;font-weight:700;line-height:1.35;letter-spacing:-.012em}
.ta-card-desc{margin:5px 0 0;color:var(--ta-muted);font-size:11.5px;line-height:1.6}
.ta-count{display:inline-grid;place-items:center;min-width:27px;height:23px;padding:0 8px;border:1px solid var(--ta-border);border-radius:999px;background:var(--ta-surface-2);color:var(--ta-muted);font-size:11px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums}
.ta-head-link{display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;padding:4px 0;border:0;background:transparent;color:var(--ta-accent);font-size:11.5px;font-weight:650;cursor:pointer}
.ta-head-link:hover{text-decoration:underline;text-underline-offset:3px}
.ta-session-more{display:inline-flex;align-items:center;flex:0 0 auto;padding:4px 0;border:0;background:transparent;color:var(--ta-accent);font-size:11.5px;font-weight:650;cursor:pointer}
.ta-session-more:hover{text-decoration:none}

.ta-progress{width:100%;height:6px;border-radius:999px;background:color-mix(in srgb,var(--ta-border) 72%,transparent);overflow:hidden}
.ta-progress-fill{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--ta-accent),color-mix(in srgb,var(--ta-accent) 55%,white));transition:width .35s ease}
.ta-progress-warn .ta-progress-fill{background:linear-gradient(90deg,var(--ta-amber),#ffd684)}
.ta-progress-danger .ta-progress-fill{background:linear-gradient(90deg,var(--ta-red),#ff9da2)}
.ta-progress-slim{height:4px}

.ta-session-list{display:flex;flex-direction:column;gap:7px;max-height:520px;overflow-y:auto;padding-right:3px}
.ta-session{display:flex;align-items:center;gap:11px;width:100%;padding:10px 11px;border:1px solid transparent;border-radius:14px;background:color-mix(in srgb,var(--ta-surface-2) 64%,transparent);color:inherit;text-align:left;cursor:pointer;transition:background .16s ease,border-color .16s ease,transform .16s ease}
.ta-session:hover{border-color:var(--ta-border);background:var(--ta-surface-2)}
.ta-session[aria-current="true"]{border-color:color-mix(in srgb,var(--ta-accent) 44%,var(--ta-border));background:linear-gradient(90deg,color-mix(in srgb,var(--ta-accent) 10%,var(--ta-surface-2)),var(--ta-surface-2) 70%);box-shadow:inset 3px 0 0 var(--ta-accent)}
.ta-avatar{display:grid;place-items:center;flex:0 0 auto;width:35px;height:35px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-accent)) 25%,transparent);border-radius:11px;background:color-mix(in srgb,var(--accent,var(--ta-accent)) 13%,var(--ta-surface-2));color:color-mix(in srgb,var(--accent,var(--ta-accent)) 78%,var(--ta-text));font-family:var(--ta-mono);font-size:11px;font-weight:700;letter-spacing:-.02em}
.ta-session-main{display:flex;flex:1;flex-direction:column;gap:4px;min-width:0}
.ta-session-top{display:flex;align-items:center;flex-wrap:wrap;gap:5px 7px;min-width:0}
.ta-session-title{display:block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-text);font-family:inherit;font-size:12.5px;font-weight:650;line-height:1.35}
.ta-session-meta{display:flex;align-items:center;flex-wrap:wrap;gap:3px 8px;color:var(--ta-muted);font-size:10.5px;line-height:1.45}
.ta-session-meta span+span::before{content:"·";margin-right:8px;opacity:.65}
.ta-session-tags{display:flex;align-items:center;flex-wrap:wrap;gap:4px;margin-top:1px}
.ta-session-side{display:flex;align-items:center;flex:0 0 auto;gap:5px;color:var(--ta-muted)}
.ta-allow-num{color:var(--ta-text);font-size:16px;font-weight:700;line-height:1;font-variant-numeric:tabular-nums}
.ta-allow-label{margin-left:3px;color:var(--ta-muted);font-size:10px}
.ta-session:hover .ta-session-chevron{color:var(--ta-accent);transform:translateX(1px)}
.ta-session-chevron{transition:color .16s ease,transform .16s ease}

.ta-chip{display:inline-flex;align-items:center;max-width:220px;padding:2px 8px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border-strong)) 30%,var(--ta-border));border-radius:999px;background:color-mix(in srgb,var(--accent,var(--ta-muted)) 10%,transparent);color:color-mix(in srgb,var(--accent,var(--ta-text)) 68%,var(--ta-text));font-size:10.5px;font-weight:600;line-height:1.6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;vertical-align:middle}
.ta-chip-tiny{padding:1px 6px;font-size:9.5px;line-height:1.55}
.ta-chips{display:flex;align-items:center;flex-wrap:wrap;gap:5px;min-width:0}
.ta-badge{display:inline-flex;align-items:center;flex:0 0 auto;gap:4px;padding:2px 7px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-muted)) 28%,transparent);border-radius:6px;background:color-mix(in srgb,var(--accent,var(--ta-muted)) 11%,transparent);color:color-mix(in srgb,var(--accent,var(--ta-text)) 68%,var(--ta-text));font-size:10px;font-weight:700;line-height:1.55;white-space:nowrap}
.ta-dot{display:inline-block;width:5px;height:5px;border-radius:50%;background:currentColor;box-shadow:0 0 0 2px color-mix(in srgb,currentColor 17%,transparent)}
.ta-engine{display:inline-flex;align-items:center;gap:4px;padding:1px 6px;border-radius:5px;background:color-mix(in srgb,var(--ta-blue) 11%,transparent);color:var(--ta-blue);font-size:9.5px;font-weight:650;white-space:nowrap}

.ta-focus{background:linear-gradient(155deg,color-mix(in srgb,var(--ta-accent) 7%,var(--ta-surface)),var(--ta-surface) 46%);overflow:hidden}
.ta-focus::before{content:"";position:absolute;top:-90px;right:-70px;width:220px;height:220px;border-radius:50%;border:1px solid rgba(36,203,169,.1);box-shadow:0 0 0 30px rgba(36,203,169,.025),0 0 0 62px rgba(36,203,169,.018);pointer-events:none}
.ta-focus>.ta-card-head,.ta-focus-body,.ta-focus-footer{position:relative;z-index:1}
.ta-focus-id{display:flex;align-items:center;gap:10px;margin-bottom:15px;min-width:0}
.ta-focus-id .ta-avatar{width:39px;height:39px;border-radius:12px;font-size:12px}
.ta-focus-id-copy{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
.ta-focus-id-copy .ta-session-title{font-size:14px;font-weight:680}
.ta-focus-id-copy small{color:var(--ta-muted);font-size:10px}
.ta-focus-body{display:flex;flex-direction:column;gap:13px}
.ta-focus-section{min-width:0}
.ta-field-label{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:6px;color:var(--ta-muted);font-size:10.5px;font-weight:650;letter-spacing:.035em;line-height:1.4}
.ta-field-label em{font-style:normal;font-weight:500;font-size:10px;opacity:.82}
.ta-quiet{color:var(--ta-muted);font-size:11.5px;line-height:1.6}
.ta-quota{display:flex;flex-direction:column;gap:6px}
.ta-quota+.ta-quota{margin-top:12px}
.ta-quota-top{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:11px;line-height:1.5}
.ta-quota-label{color:var(--ta-text);font-weight:650}
.ta-quota-num{color:var(--ta-muted);font-size:10.5px;font-variant-numeric:tabular-nums;text-align:right}
.ta-quota-foot{display:flex;justify-content:space-between;gap:10px;color:var(--ta-muted);font-size:10px;line-height:1.4;font-variant-numeric:tabular-nums}
.ta-focus-footer{margin-top:15px;padding-top:13px;border-top:1px solid color-mix(in srgb,var(--ta-border) 68%,transparent)}
.ta-focus-footer .ta-btn{width:100%}
.ta-alert{display:flex;align-items:flex-start;gap:8px;padding:10px 11px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-red)) 25%,transparent);border-radius:12px;background:color-mix(in srgb,var(--accent,var(--ta-red)) 8%,transparent);color:var(--ta-text);font-size:11.5px;line-height:1.6}
.ta-alert>.ta-icon{margin-top:2px;color:var(--accent,var(--ta-red))}
.ta-alert-copy{min-width:0;flex:1}
.ta-alert-title{display:flex;align-items:center;flex-wrap:wrap;gap:5px 7px;margin-bottom:2px;font-size:11px;font-weight:650}
.ta-alert-reason{color:var(--ta-muted);overflow-wrap:anywhere}

.ta-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:7px;min-height:150px;padding:22px 15px;border:1px dashed var(--ta-border-strong);border-radius:14px;background:color-mix(in srgb,var(--ta-surface-2) 42%,transparent);color:var(--ta-muted);font-size:11.5px;line-height:1.65;text-align:center}
.ta-empty-icon{display:grid;place-items:center;width:44px;height:44px;margin-bottom:4px;border:1px solid rgba(36,203,169,.2);border-radius:14px;background:rgba(36,203,169,.08);color:var(--ta-accent)}
.ta-empty strong{color:var(--ta-text);font-size:12.5px;font-weight:650}
.ta-empty-compact{min-height:96px;padding:16px 12px}
.ta-empty-compact .ta-empty-icon{width:34px;height:34px;border-radius:11px}

.ta-policy-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.ta-policy-item{min-width:0;padding:9px 11px;border:1px solid color-mix(in srgb,var(--ta-border) 76%,transparent);border-radius:12px;background:color-mix(in srgb,var(--ta-surface-2) 76%,transparent)}
.ta-policy-item small{display:block;margin-bottom:4px;color:var(--ta-muted);font-size:9.5px;line-height:1.45;letter-spacing:.02em}
.ta-policy-value{display:flex;align-items:center;gap:6px;min-width:0;color:var(--ta-text);font-size:12px;font-weight:650;line-height:1.5}
.ta-policy-value span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ta-policy-value em{flex:0 0 auto;width:6px;height:6px;border-radius:50%;background:var(--accent,var(--ta-accent));box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,var(--ta-accent)) 13%,transparent)}
.ta-policy-foot{display:flex;align-items:center;flex-wrap:wrap;gap:6px 14px;margin-top:12px;padding-top:11px;border-top:1px solid color-mix(in srgb,var(--ta-border) 68%,transparent);color:var(--ta-muted);font-size:10.5px;line-height:1.5}
.ta-policy-foot span{display:inline-flex;align-items:center;gap:5px}
.ta-risk-bar{display:flex;gap:2px;width:100%;height:9px;margin:5px 0 14px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,var(--ta-border) 58%,transparent)}
.ta-risk-bar span{display:block;height:100%;min-width:0;transition:width .35s ease}
.ta-risk-legend{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:7px}
.ta-risk-item{padding:8px 9px;border:1px solid color-mix(in srgb,var(--ta-border) 68%,transparent);border-radius:10px;background:color-mix(in srgb,var(--ta-surface-2) 62%,transparent)}
.ta-risk-item small{display:flex;align-items:center;gap:5px;color:var(--ta-muted);font-size:10px;line-height:1.4}
.ta-risk-item b{display:block;margin-top:3px;color:var(--ta-text);font-size:17px;font-weight:700;line-height:1.3;font-variant-numeric:tabular-nums}
.ta-risk-item em{font-style:normal;margin-left:4px;color:var(--ta-muted);font-size:10px;font-weight:500}
.ta-source-legend{grid-template-columns:repeat(5,minmax(0,1fr));gap:6px}
.ta-source-legend .ta-risk-item{padding:8px 7px}
.ta-source-legend .ta-risk-item small{font-size:9.5px;gap:4px;white-space:nowrap}

.ta-rule-banner{position:relative;display:grid;grid-template-columns:minmax(0,1.22fr) minmax(300px,.78fr);gap:13px 22px;padding:18px 22px 16px;border-color:rgba(36,203,169,.23);background:linear-gradient(118deg,color-mix(in srgb,var(--ta-accent) 8%,var(--ta-surface)),var(--ta-surface) 48%,color-mix(in srgb,var(--ta-blue) 5%,var(--ta-surface)));box-shadow:0 14px 34px rgba(0,8,10,.12);overflow:hidden}
.ta-rule-banner::after{content:"";position:absolute;z-index:0;top:-150px;right:-70px;width:300px;height:300px;border-radius:50%;background:radial-gradient(circle,color-mix(in srgb,var(--ta-accent) 11%,transparent),transparent 68%);pointer-events:none}
.ta-rule-lead{position:relative;z-index:1;display:flex;flex-direction:column;align-items:flex-start;gap:6px;min-width:0}
.ta-rule-tag{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border:1px solid rgba(36,203,169,.24);border-radius:999px;background:rgba(36,203,169,.075);color:var(--ta-accent);font-size:9.5px;font-weight:700;letter-spacing:.06em;line-height:1.6}
.ta-rule-title{margin:0;color:var(--ta-text);font-size:clamp(19px,1.65cqw,23px);font-weight:740;line-height:1.35;letter-spacing:-.016em}
.ta-rule-desc{margin:0;color:var(--ta-muted);font-size:12.5px;line-height:1.7}
.ta-rule-desc strong{color:var(--ta-text);font-weight:650}
.ta-rule-common{position:relative;z-index:1;align-self:center;min-width:0;padding:10px 14px 11px;border:1px solid color-mix(in srgb,var(--ta-amber) 24%,var(--ta-border));border-radius:14px;background:linear-gradient(135deg,color-mix(in srgb,var(--ta-amber) 6%,var(--ta-surface-2)),color-mix(in srgb,var(--ta-surface-2) 58%,transparent))}
.ta-rule-common-head{display:flex;align-items:center;flex-wrap:wrap;gap:5px 8px}
.ta-rule-common-icon{display:grid;place-items:center;flex:0 0 auto;width:25px;height:25px;border-radius:8px;background:color-mix(in srgb,var(--ta-amber) 13%,transparent);color:var(--ta-amber)}
.ta-rule-common-title{margin:0;color:var(--ta-text);font-size:13px;font-weight:700;line-height:1.5}
.ta-rule-common-verdict{display:inline-flex;align-items:center;padding:1px 8px;border:1px solid color-mix(in srgb,var(--ta-accent) 28%,transparent);border-radius:999px;background:color-mix(in srgb,var(--ta-accent) 9%,transparent);color:var(--ta-accent);font-size:10.5px;font-weight:700;line-height:1.65;white-space:nowrap}
.ta-rule-common-text{margin:6px 0 0;color:var(--ta-muted);font-size:12px;line-height:1.75}
.ta-rule-common-text strong{color:var(--ta-text);font-weight:660}
.ta-rule-checks{position:relative;z-index:1;grid-column:1/-1;min-width:0;padding-top:11px;border-top:1px solid color-mix(in srgb,var(--ta-border) 72%,transparent)}
.ta-rule-checks-head{display:flex;align-items:baseline;flex-wrap:wrap;gap:3px 10px;margin-bottom:8px}
.ta-rule-checks-title{color:var(--ta-text);font-size:12px;font-weight:700;line-height:1.5}
.ta-rule-checks-note{color:var(--ta-muted);font-size:11px;line-height:1.5}
.ta-rule-points{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;min-width:0;margin:0;padding:0;list-style:none}
.ta-rule-point{display:flex;align-items:flex-start;gap:9px;min-width:0;padding:9px 11px;border:1px solid color-mix(in srgb,var(--accent) 20%,var(--ta-border));border-radius:12px;background:color-mix(in srgb,var(--ta-surface-2) 58%,transparent)}
.ta-rule-step{display:grid;place-items:center;flex:0 0 auto;width:26px;height:26px;border:1px solid color-mix(in srgb,var(--accent) 25%,transparent);border-radius:8px;background:color-mix(in srgb,var(--accent) 12%,transparent);color:var(--accent);font-family:var(--ta-mono);font-size:10.5px;font-weight:700;line-height:1;letter-spacing:.02em;font-variant-numeric:tabular-nums}
.ta-rule-point-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.ta-rule-point strong{color:var(--ta-text);font-size:12px;font-weight:680;line-height:1.5}
.ta-rule-point p{margin:0;color:var(--ta-muted);font-size:11.5px;line-height:1.68}

.ta-owner-line{display:inline-flex;align-items:center;flex-wrap:wrap;gap:3px 5px;min-width:0;max-width:100%;color:var(--ta-muted);font-size:9.5px;line-height:1.5}
.ta-owner-source{display:inline-flex;align-items:center;gap:4px;color:color-mix(in srgb,var(--accent) 70%,var(--ta-text));font-weight:650;white-space:nowrap}
.ta-owner-source::before{content:"";display:inline-block;width:5px;height:5px;border-radius:50%;background:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 15%,transparent)}
.ta-owner-plugin{color:var(--ta-text);font-weight:650;line-height:1.4;overflow-wrap:anywhere}
.ta-owner-id{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-muted);font-family:var(--ta-mono);font-size:9px;font-weight:500;opacity:.82}
.ta-owner-sep{color:var(--ta-muted);opacity:.55}
.ta-tool-title{display:flex;align-items:center;flex-wrap:wrap;gap:5px;min-width:0}
.ta-tool-owner{margin-top:1px}

.ta-audit-mini-list{display:flex;flex-direction:column;gap:1px}
.ta-event-dot{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:var(--accent,var(--ta-muted));box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,var(--ta-muted)) 13%,transparent)}
.ta-event-name{color:var(--ta-text);font-weight:650}
.ta-audit-dist{display:flex;flex-direction:column;gap:10px;margin:0 0 14px}
.ta-audit-bar{height:10px;margin:0}
.ta-audit-legend{display:flex;align-items:center;flex-wrap:wrap;gap:8px 14px}
.ta-audit-legend-item{display:inline-flex;align-items:center;gap:6px;padding:0;border:0;background:transparent;color:var(--ta-muted);font-size:11.5px;font-weight:650;line-height:1.4;cursor:pointer}
.ta-audit-legend-item i{width:7px;height:7px;border-radius:50%;background:var(--accent,var(--ta-muted));box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,var(--ta-muted)) 14%,transparent)}
.ta-audit-legend-item b{color:var(--ta-text);font-variant-numeric:tabular-nums}
.ta-audit-legend-item:hover,.ta-audit-legend-item[aria-pressed="true"]{color:var(--ta-text)}
.ta-audit-legend-item[aria-pressed="true"] i{box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,var(--ta-accent)) 28%,transparent)}
.ta-sim-mark{display:grid;place-items:center;flex:0 0 auto;width:36px;height:36px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-violet)) 28%,transparent);border-radius:50%;background:color-mix(in srgb,var(--accent,var(--ta-violet)) 14%,transparent);color:var(--accent,var(--ta-violet))}
.ta-audit-board{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;flex:1 1 auto;min-height:0;max-height:640px;overflow:auto;align-content:start;padding:1px 4px 1px 0}
.ta-audit-tile{display:flex;flex-direction:column;gap:6px;min-width:0;padding:11px 12px 10px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 22%,var(--ta-border));border-radius:14px;background:linear-gradient(180deg,color-mix(in srgb,var(--accent,var(--ta-surface-2)) 9%,var(--ta-surface-2)),color-mix(in srgb,var(--ta-surface) 78%,transparent));color:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.ta-audit-tile:hover{border-color:color-mix(in srgb,var(--accent,var(--ta-accent)) 42%,var(--ta-border));background:color-mix(in srgb,var(--accent,var(--ta-accent)) 10%,var(--ta-surface))}
.ta-audit-tile[aria-current="true"]{border-color:color-mix(in srgb,var(--ta-accent) 52%,var(--ta-border));background:color-mix(in srgb,var(--ta-accent) 12%,var(--ta-surface));box-shadow:inset 3px 0 0 var(--ta-accent)}
.ta-audit-tile-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.ta-audit-tile-name{display:flex;flex-direction:column;gap:3px;min-width:0}
.ta-audit-tile-name code,.ta-audit-tile-name strong{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-text);font-size:12.5px;font-weight:700;line-height:1.35}
.ta-audit-tile-name code{font-family:var(--ta-mono)}
.ta-audit-tile-name small{color:var(--ta-muted);font-size:10.5px;line-height:1.4}
.ta-audit-tile-sum{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-muted);font-size:11px;line-height:1.5}
.ta-audit-tile-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;color:var(--ta-muted);font-size:10px;line-height:1.45}
.ta-audit-tile-foot time{font-family:var(--ta-mono);font-variant-numeric:tabular-nums;white-space:nowrap}
.ta-audit-tile .ta-owner-line{font-size:9.5px}

.ta-context-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:8px 10px}
.ta-select-wrap{position:relative;min-width:220px;max-width:100%}
.ta-select{appearance:none;-webkit-appearance:none;width:100%;min-height:36px;padding:8px 34px 8px 11px;border:1px solid var(--ta-border);border-radius:11px;background:var(--ta-surface-2);color:var(--ta-text);font-size:12px;line-height:1.4;cursor:pointer;outline:none}
.ta-select:hover:not(:disabled){border-color:var(--ta-border-strong)}
.ta-select:disabled{opacity:.52;cursor:default}
.ta-select-chevron{position:absolute;top:50%;right:10px;color:var(--ta-muted);pointer-events:none;transform:translateY(-50%)}
.ta-session-picker{position:relative;display:flex;flex-direction:column;gap:10px;margin-top:12px}
.ta-session-head-side{display:flex;align-items:center;justify-content:flex-end;flex-wrap:wrap;gap:8px 12px}
.ta-session-options{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:8px;padding:1px}
.ta-session-list-panel{position:absolute;top:0;right:0;left:0;z-index:6;display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--ta-border-strong);border-radius:14px;background:color-mix(in srgb,var(--ta-surface) 96%,black);box-shadow:var(--ta-shadow)}
.ta-session-list-head{display:flex;align-items:center;justify-content:space-between;gap:10px}
.ta-session-list-title{color:var(--ta-text);font-size:12px;font-weight:700}
.ta-session-list-search{width:100%;min-height:34px;padding:7px 11px;border:1px solid var(--ta-border);border-radius:10px;background:var(--ta-surface-2);color:var(--ta-text);font-size:12px;outline:none}
.ta-session-list-search:focus{border-color:color-mix(in srgb,var(--ta-accent) 46%,var(--ta-border))}
.ta-session-list{display:flex;flex-direction:column;gap:4px;max-height:220px;overflow-y:auto;padding:1px}
.ta-session-list-item{display:flex;flex-direction:column;gap:3px;width:100%;padding:8px 10px;border:1px solid transparent;border-radius:10px;background:transparent;color:inherit;text-align:left;cursor:pointer}
.ta-session-list-item:hover{border-color:var(--ta-border);background:var(--ta-surface-2)}
.ta-session-list-item[aria-selected="true"]{border-color:color-mix(in srgb,var(--ta-accent) 42%,var(--ta-border));background:color-mix(in srgb,var(--ta-accent) 10%,transparent)}
.ta-session-list-item-top,.ta-session-list-item-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.ta-session-list-item-goal{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-muted);font-size:11px;line-height:1.45}
.ta-session-list-empty{padding:18px 8px;color:var(--ta-muted);font-size:12px;text-align:center}
.ta-session-option{display:flex;flex-direction:column;gap:5px;min-width:0;padding:10px 11px;border:1px solid var(--ta-border);border-radius:12px;background:color-mix(in srgb,var(--ta-surface-2) 60%,transparent);color:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease}
.ta-session-option:hover{border-color:var(--ta-border-strong);background:var(--ta-surface-2)}
.ta-session-option[aria-selected="true"]{border-color:color-mix(in srgb,var(--ta-accent) 50%,var(--ta-border));background:linear-gradient(120deg,color-mix(in srgb,var(--ta-accent) 11%,var(--ta-surface-2)),var(--ta-surface-2) 72%);box-shadow:inset 3px 0 0 var(--ta-accent)}
.ta-session-option-top{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0}
.ta-session-option-goal{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-text);font-size:11.5px;line-height:1.55}
.ta-session-option-foot{display:flex;align-items:center;flex-wrap:wrap;gap:3px 9px;color:var(--ta-muted);font-size:10.5px;line-height:1.5}
.ta-session-option-foot b{color:var(--ta-text);font-variant-numeric:tabular-nums}
.ta-session-option-check{color:color-mix(in srgb,var(--ta-accent) 76%,var(--ta-text));font-weight:650}
.ta-session-option-time{margin-left:auto;font-variant-numeric:tabular-nums}
.ta-context-panel{margin-top:14px;padding:14px;border:1px solid var(--ta-border);border-radius:14px;background:color-mix(in srgb,var(--ta-surface-2) 46%,transparent)}
.ta-context-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr) minmax(190px,.9fr);gap:15px;align-items:start}
.ta-context-bottom{display:flex;flex-direction:column;gap:8px;margin-top:13px}
.ta-toolbar{display:flex;align-items:center;flex-wrap:wrap;gap:9px;margin-bottom:10px}
.ta-search{position:relative;flex:1;min-width:210px;max-width:410px}
.ta-search>.ta-icon{position:absolute;top:50%;left:11px;color:var(--ta-muted);pointer-events:none;transform:translateY(-50%)}
.ta-search input{width:100%;min-height:36px;padding:8px 11px 8px 34px;border:1px solid var(--ta-border);border-radius:11px;background:var(--ta-surface-2);color:var(--ta-text);font-size:12px;line-height:1.4;outline:none}
.ta-search input::placeholder,.ta-textarea::placeholder{color:var(--ta-muted);opacity:.76}
.ta-search input:hover{border-color:var(--ta-border-strong)}
.ta-toolbar-note{color:var(--ta-muted);font-size:10.5px;line-height:1.5}
.ta-filters{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-bottom:13px}
.ta-filter-stack{display:flex;flex-direction:column;gap:7px;margin-bottom:13px}
.ta-filter-row{display:flex;align-items:flex-start;gap:8px;min-width:0}
.ta-filter-row .ta-filters{margin-bottom:0}
.ta-filter-caption{flex:0 0 auto;padding:5px 0;color:var(--ta-muted);font-size:10px;font-weight:650;line-height:1.5;letter-spacing:.02em}
.ta-lens-board{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;align-items:stretch;margin-bottom:13px}
.ta-lens-group{display:flex;flex-direction:column;min-width:0;padding:10px;border:1px solid color-mix(in srgb,var(--ta-border) 78%,transparent);border-radius:14px;background:color-mix(in srgb,var(--ta-surface-2) 48%,transparent)}
.ta-lens-label{display:block;margin:0 0 8px;color:var(--ta-muted);font-size:10px;font-weight:700;letter-spacing:.06em}
.ta-lens-tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(78px,1fr));gap:6px;flex:1;align-items:stretch}
.ta-lens-tile{display:flex;flex-direction:column;align-items:flex-start;justify-content:flex-start;gap:3px;min-width:0;min-height:74px;height:100%;padding:8px 9px 7px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 18%,var(--ta-border));border-radius:11px;background:color-mix(in srgb,var(--ta-surface) 72%,transparent);color:var(--ta-muted);text-align:left;cursor:pointer;transition:border-color .15s ease,background .15s ease,color .15s ease}
.ta-lens-tile i{display:block;width:18px;height:3px;border-radius:999px;background:var(--accent,var(--ta-muted))}
.ta-lens-tile b{color:var(--ta-text);font-size:16px;font-weight:740;line-height:1.15;font-variant-numeric:tabular-nums}
.ta-lens-tile span{max-width:100%;font-size:10.5px;font-weight:650;line-height:1.35}
.ta-lens-tile:hover{border-color:color-mix(in srgb,var(--accent,var(--ta-accent)) 36%,var(--ta-border));color:var(--ta-text)}
.ta-lens-tile[aria-pressed="true"]{border-color:color-mix(in srgb,var(--accent,var(--ta-accent)) 48%,var(--ta-border));background:color-mix(in srgb,var(--accent,var(--ta-accent)) 12%,var(--ta-surface));color:var(--ta-text);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--accent,var(--ta-accent)) 16%,transparent)}
.ta-filter{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border:1px solid transparent;border-radius:999px;background:color-mix(in srgb,var(--ta-surface-2) 75%,transparent);color:var(--ta-muted);font-size:11px;font-weight:600;line-height:1.5;white-space:nowrap;cursor:pointer;transition:background .15s ease,color .15s ease,border-color .15s ease}
.ta-filter:hover{color:var(--ta-text);border-color:var(--ta-border)}
.ta-filter[aria-pressed="true"]{border-color:color-mix(in srgb,var(--ta-accent) 36%,var(--ta-border));background:color-mix(in srgb,var(--ta-accent) 11%,transparent);color:color-mix(in srgb,var(--ta-accent) 76%,var(--ta-text))}
.ta-filter b{font-size:10px;font-weight:650;opacity:.72;font-variant-numeric:tabular-nums}
.ta-tool-map{display:grid;grid-template-columns:minmax(0,1fr) 292px;gap:12px;height:492px;min-height:492px}
.ta-tool-map-main{display:flex;flex-direction:column;min-width:0;min-height:0;border:1px solid var(--ta-border);border-radius:16px;background:color-mix(in srgb,var(--ta-bg) 28%,transparent);overflow:hidden}
.ta-tool-charts{display:grid;grid-template-columns:auto minmax(0,1fr);gap:12px 16px;align-items:center;padding:12px 14px 10px;border-bottom:1px solid color-mix(in srgb,var(--ta-border) 78%,transparent);background:color-mix(in srgb,var(--ta-surface) 55%,transparent)}
.ta-tool-donut-wrap{display:flex;align-items:center;gap:12px;min-width:0}
.ta-tool-donut{position:relative;flex:0 0 auto;width:86px;height:86px;border-radius:50%;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ta-border) 70%,transparent)}
.ta-tool-donut-hole{position:absolute;inset:16px;display:grid;place-items:center;align-content:center;border-radius:50%;background:var(--ta-surface);box-shadow:0 0 0 1px color-mix(in srgb,var(--ta-border) 60%,transparent)}
.ta-tool-donut-hole b{color:var(--ta-text);font-size:18px;font-weight:740;line-height:1;font-variant-numeric:tabular-nums}
.ta-tool-donut-hole small{margin-top:3px;color:var(--ta-muted);font-size:9.5px;line-height:1.2}
.ta-tool-status-pills{display:flex;flex-direction:column;gap:5px;min-width:0}
.ta-tool-status-pill{display:flex;align-items:center;justify-content:space-between;gap:10px;min-width:108px;padding:3px 0;color:var(--ta-muted);font-size:11px;line-height:1.4}
.ta-tool-status-pill span{display:inline-flex;align-items:center;gap:6px}
.ta-tool-status-pill i{width:7px;height:7px;border-radius:50%;background:var(--accent,var(--ta-muted));box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,var(--ta-muted)) 14%,transparent)}
.ta-tool-status-pill b{color:var(--ta-text);font-variant-numeric:tabular-nums}
.ta-tool-chart-side{display:flex;flex-direction:column;gap:8px;min-width:0}
.ta-tool-chart-side .ta-risk-bar{margin:0}
.ta-tool-source-legend{display:flex;flex-wrap:wrap;gap:6px 10px;color:var(--ta-muted);font-size:10.5px;line-height:1.4}
.ta-tool-source-legend span{display:inline-flex;align-items:center;gap:5px}
.ta-tool-source-legend i{width:6px;height:6px;border-radius:50%;background:var(--accent,var(--ta-muted))}
.ta-tool-islands{display:flex;flex-direction:column;gap:10px;flex:1;min-height:0;overflow:auto;padding:10px}
.ta-tool-island{min-width:0;padding:10px 11px 11px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 22%,var(--ta-border));border-radius:14px;background:linear-gradient(180deg,color-mix(in srgb,var(--accent,var(--ta-surface-2)) 8%,var(--ta-surface-2)),color-mix(in srgb,var(--ta-surface-2) 62%,transparent))}
.ta-tool-island-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.ta-tool-island-copy{display:flex;flex-direction:column;gap:2px;min-width:0}
.ta-tool-island-copy strong{color:var(--ta-text);font-size:12.5px;font-weight:700;line-height:1.4}
.ta-tool-island-copy small{color:var(--ta-muted);font-size:10.5px;line-height:1.4}
.ta-tool-island-count{flex:0 0 auto;color:var(--ta-muted);font-size:11px;font-variant-numeric:tabular-nums}
.ta-tool-island-bar{display:flex;gap:2px;width:100%;height:5px;margin:0 0 9px;border-radius:999px;overflow:hidden;background:color-mix(in srgb,var(--ta-border) 58%,transparent)}
.ta-tool-island-bar span{display:block;height:100%;min-width:0}
.ta-tool-nodes{display:flex;flex-wrap:wrap;gap:6px}
.ta-tool-node{display:inline-flex;align-items:center;gap:6px;max-width:100%;padding:6px 9px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 28%,var(--ta-border));border-radius:999px;background:color-mix(in srgb,var(--accent,var(--ta-surface)) 10%,var(--ta-surface));color:var(--ta-text);cursor:pointer;transition:border-color .15s ease,background .15s ease,transform .15s ease}
.ta-tool-node:hover{border-color:color-mix(in srgb,var(--accent,var(--ta-accent)) 48%,var(--ta-border));background:color-mix(in srgb,var(--accent,var(--ta-accent)) 14%,var(--ta-surface))}
.ta-tool-node[aria-pressed="true"]{border-color:color-mix(in srgb,var(--ta-accent) 55%,var(--ta-border));background:color-mix(in srgb,var(--ta-accent) 16%,var(--ta-surface));box-shadow:0 0 0 3px color-mix(in srgb,var(--ta-accent) 12%,transparent)}
.ta-tool-node i{flex:0 0 auto;width:7px;height:7px;border-radius:50%;background:var(--accent,var(--ta-muted));box-shadow:0 0 0 3px color-mix(in srgb,var(--accent,var(--ta-muted)) 16%,transparent)}
.ta-tool-node code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:inherit;font-family:var(--ta-mono);font-size:11px;font-weight:650;line-height:1.4}
.ta-tool-node em{flex:0 0 auto;color:var(--ta-accent);font-style:normal;font-size:9.5px;font-weight:700;letter-spacing:.02em}
.ta-tool-node.is-allow{--accent:var(--ta-green)}
.ta-tool-node.is-ask{--accent:var(--ta-amber)}
.ta-tool-node.is-deny{--accent:var(--ta-red)}
.ta-tool-node.is-pattern{--accent:var(--ta-violet)}
.ta-tool-node.is-unscoped{--accent:#93a8ae}
.ta-tool-inspect{display:flex;flex-direction:column;gap:10px;min-width:0;min-height:0;padding:14px;border:1px solid var(--ta-border);border-radius:16px;background:color-mix(in srgb,var(--ta-surface) 78%,transparent);overflow:auto}
.ta-tool-inspect-kicker{margin:0;color:var(--ta-muted);font-size:10px;font-weight:700;letter-spacing:.08em;text-transform:uppercase}
.ta-tool-inspect-name{display:flex;align-items:center;flex-wrap:wrap;gap:6px;min-width:0}
.ta-tool-inspect-name code{color:var(--ta-text);font-family:var(--ta-mono);font-size:16px;font-weight:720;line-height:1.35;overflow-wrap:anywhere}
.ta-tool-inspect-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.ta-tool-inspect-item{min-width:0;padding:8px 9px;border:1px solid color-mix(in srgb,var(--ta-border) 72%,transparent);border-radius:11px;background:color-mix(in srgb,var(--ta-surface-2) 70%,transparent)}
.ta-tool-inspect-item small{display:block;margin-bottom:3px;color:var(--ta-muted);font-size:10px;line-height:1.4}
.ta-tool-inspect-item b{display:block;color:var(--ta-text);font-size:12px;font-weight:680;line-height:1.45;overflow-wrap:anywhere}
.ta-tool-inspect-need{margin:0;color:var(--ta-muted);font-size:12px;line-height:1.65}
.ta-tool-inspect-need.is-ready{color:color-mix(in srgb,var(--ta-green) 82%,var(--ta-text))}
.ta-tool-map-note{margin-top:8px;color:var(--ta-muted);font-size:10.5px;text-align:right}
.ta-code{color:var(--ta-text);font-family:var(--ta-mono);font-size:11.5px;font-weight:600;line-height:1.5;letter-spacing:-.01em;overflow-wrap:anywhere}
.ta-tool-plugin{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-muted);font-size:9.5px;line-height:1.5}
.ta-cost{color:var(--ta-muted);font-size:9.5px;line-height:1.35;white-space:nowrap}
.ta-tool-intents{display:flex;align-items:center;flex-wrap:wrap;gap:4px;min-width:0}
.ta-intent-chip{padding:1px 6px;border:1px solid color-mix(in srgb,var(--ta-border) 86%,transparent);border-radius:5px;background:color-mix(in srgb,var(--ta-surface-2) 80%,transparent);color:var(--ta-muted);font-family:var(--ta-mono);font-size:9.5px;line-height:1.6;white-space:nowrap}
.ta-intent-more{color:var(--ta-muted);font-size:9.5px;white-space:nowrap}
.ta-tool-num{color:var(--ta-muted);font-size:10.5px;font-variant-numeric:tabular-nums;white-space:nowrap}

.ta-sim-grid{display:grid;grid-template-columns:minmax(300px,.84fr) minmax(0,1.36fr);gap:16px;align-items:stretch}
.ta-sim-grid>.ta-card{display:flex;flex-direction:column;min-height:100%}
.ta-sim-form{display:flex;flex-direction:column;gap:12px;flex:1 1 auto}
.ta-sim-form .ta-textarea{min-height:156px}
.ta-text-label{display:flex;align-items:center;justify-content:space-between;gap:10px;color:var(--ta-text);font-size:12px;font-weight:650;line-height:1.5}
.ta-text-label small{color:var(--ta-muted);font-size:10px;font-weight:500;font-variant-numeric:tabular-nums}
.ta-textarea{display:block;width:100%;min-height:142px;padding:11px 12px;resize:vertical;border:1px solid var(--ta-border);border-radius:13px;background:var(--ta-surface-2);color:var(--ta-text);font-size:12.5px;line-height:1.7;outline:none;transition:border-color .15s ease,box-shadow .15s ease}
.ta-textarea:hover{border-color:var(--ta-border-strong)}
.ta-textarea:focus{border-color:color-mix(in srgb,var(--ta-accent) 55%,var(--ta-border));box-shadow:0 0 0 3px rgba(36,203,169,.08)}
.ta-examples{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.ta-examples-label{grid-column:1/-1;color:var(--ta-muted);font-size:10.5px;line-height:1.5}
.ta-example{padding:7px 10px;border:1px solid var(--ta-border);border-radius:11px;background:color-mix(in srgb,var(--ta-surface-2) 62%,transparent);color:var(--ta-muted);font-size:11px;line-height:1.45;text-align:left;cursor:pointer;transition:border-color .15s ease,color .15s ease,background .15s ease}
.ta-example:hover{border-color:color-mix(in srgb,var(--ta-accent) 42%,var(--ta-border));background:rgba(36,203,169,.06);color:var(--ta-text)}
.ta-switch{display:flex;align-items:flex-start;gap:10px;width:100%;margin-top:2px;padding:11px 12px;border:1px solid var(--ta-border);border-radius:12px;background:color-mix(in srgb,var(--ta-surface-2) 62%,transparent);color:inherit;text-align:left;cursor:pointer;transition:border-color .15s ease}
.ta-switch:hover:not(:disabled){border-color:var(--ta-border-strong)}
.ta-switch:disabled{opacity:.58;cursor:default}
.ta-switch-track{position:relative;flex:0 0 auto;width:31px;height:18px;margin-top:2px;border-radius:999px;background:var(--ta-border-strong);transition:background .18s ease}
.ta-switch-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--ta-text);transition:transform .18s ease,background .18s ease}
.ta-switch-on .ta-switch-track{background:var(--ta-accent)}
.ta-switch-on .ta-switch-knob{background:#05251e;transform:translateX(13px)}
.ta-switch-copy{display:flex;flex-direction:column;gap:3px;min-width:0}
.ta-switch-copy strong{color:var(--ta-text);font-size:11.5px;font-weight:650;line-height:1.5}
.ta-switch-copy small{color:var(--ta-muted);font-size:10.5px;line-height:1.6}
.ta-form-actions{display:flex;align-items:center;flex-wrap:wrap;gap:9px;margin-top:auto}
.ta-form-hint{color:var(--ta-muted);font-size:10.5px;line-height:1.65}
.ta-inline-error{display:flex;align-items:flex-start;gap:7px;padding:8px 10px;border:1px solid rgba(255,112,121,.25);border-radius:10px;background:rgba(255,112,121,.075);color:var(--ta-red);font-size:11.5px;line-height:1.6}
.ta-sim-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:355px;padding:28px 22px;text-align:center}
.ta-sim-grid>.ta-sim-empty{flex:1 1 auto;min-height:100%}
.ta-sim-empty .ta-empty-icon{border-radius:50%}
.ta-sim-empty h3{margin:12px 0 4px;color:var(--ta-text);font-size:14px;font-weight:650;line-height:1.5}
.ta-sim-empty>p{max-width:370px;margin:0;color:var(--ta-muted);font-size:11.5px;line-height:1.75}
.ta-sim-steps{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;width:100%;max-width:470px;margin-top:22px;text-align:left}
.ta-sim-step{padding:10px;border:1px solid var(--ta-border);border-radius:11px;background:color-mix(in srgb,var(--ta-surface-2) 56%,transparent)}
.ta-sim-step b{display:grid;place-items:center;width:20px;height:20px;margin-bottom:6px;border-radius:6px;background:rgba(36,203,169,.11);color:var(--ta-accent);font-family:var(--ta-mono);font-size:10px;font-weight:700}
.ta-sim-step strong{display:block;color:var(--ta-text);font-size:11px;font-weight:650;line-height:1.5}
.ta-sim-step small{display:block;margin-top:2px;color:var(--ta-muted);font-size:10px;line-height:1.55}
.ta-sim-ready{display:flex;flex-direction:column;gap:9px}
.ta-sim-ready h3{margin:0;color:var(--ta-text);font-size:14px;font-weight:650}
.ta-sim-ready p{margin:0;color:var(--ta-muted);font-size:11.5px;line-height:1.7}
.ta-result{position:relative;display:flex;flex-direction:column}
.ta-result-top{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
.ta-result-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-top:2px}
.ta-result-title h2{margin:0;color:var(--ta-text);font-size:16px;font-weight:700;line-height:1.4}
.ta-result-meta{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;margin:12px 0 0}
.ta-result-meta>.ta-meta-pill:last-child:nth-child(odd){grid-column:1/-1}
.ta-meta-pill{display:flex;align-items:center;gap:4px;min-width:0;padding:6px 9px;border:1px solid var(--ta-border);border-radius:10px;background:color-mix(in srgb,var(--ta-surface-2) 70%,transparent);color:var(--ta-muted);font-size:10.5px;line-height:1.5}
.ta-meta-pill .ta-session-title,.ta-meta-pill code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ta-meta-pill code{color:var(--ta-text);font-family:var(--ta-mono);font-size:10px}
.ta-meta-pill .ta-session-title{max-width:260px;font-size:10.5px;font-weight:600}
.ta-result-rule{margin-top:10px;padding:9px 10px;border:1px solid var(--ta-border);border-radius:10px;background:color-mix(in srgb,var(--ta-surface-2) 55%,transparent);color:var(--ta-muted);font-size:11px;line-height:1.65;overflow-wrap:anywhere}
.ta-result-rule strong{color:var(--ta-text);font-weight:650}
.ta-result-caps{margin-top:12px}
.ta-sim-counts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin:14px 0 0}
.ta-sim-count{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:9px 11px;border:1px solid color-mix(in srgb,var(--accent) 26%,var(--ta-border));border-radius:11px;background:color-mix(in srgb,var(--accent) 7%,transparent)}
.ta-sim-count span{display:inline-flex;align-items:center;gap:5px;color:var(--ta-muted);font-size:10.5px;font-weight:600;line-height:1.5}
.ta-sim-count b{color:color-mix(in srgb,var(--accent) 74%,var(--ta-text));font-size:20px;font-weight:700;line-height:1.2;font-variant-numeric:tabular-nums}
.ta-result-dist{margin-top:11px}
.ta-result-filter{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:6px;margin:15px 0 10px;padding-top:13px;border-top:1px solid color-mix(in srgb,var(--ta-border) 68%,transparent)}
.ta-sim-board{display:flex;flex-direction:column;gap:10px;flex:1 1 auto;min-height:0;max-height:520px;overflow:auto;padding:1px 3px 1px 0}
.ta-sim-island{min-width:0;padding:10px 11px 11px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 22%,var(--ta-border));border-radius:14px;background:linear-gradient(180deg,color-mix(in srgb,var(--accent,var(--ta-surface-2)) 8%,var(--ta-surface-2)),color-mix(in srgb,var(--ta-surface-2) 62%,transparent))}
.ta-sim-island-head{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:8px}
.ta-sim-island-head strong{color:var(--ta-text);font-size:12.5px;font-weight:700;line-height:1.4}
.ta-sim-island-head span{color:var(--ta-muted);font-size:11px;font-variant-numeric:tabular-nums}
.ta-sim-island-bar{display:block;width:100%;height:5px;margin:0 0 9px;border-radius:999px;background:var(--accent,var(--ta-muted))}
.ta-sim-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px}
.ta-sim-tile{display:flex;flex-direction:column;gap:5px;min-width:0;padding:9px 10px 8px;border:1px solid color-mix(in srgb,var(--accent,var(--ta-border)) 24%,var(--ta-border));border-radius:12px;background:color-mix(in srgb,var(--ta-surface) 78%,transparent)}
.ta-sim-tile-top{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;min-width:0}
.ta-sim-tile code{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ta-text);font-family:var(--ta-mono);font-size:12px;font-weight:700;line-height:1.35}
.ta-sim-tile .ta-owner-line{font-size:9.5px}
.ta-sim-tile-reason{color:var(--ta-muted);font-size:11px;line-height:1.55;overflow-wrap:anywhere}
.ta-sim-tile-reason small{display:block;margin-top:3px;color:var(--ta-muted);font-size:10px;line-height:1.45;opacity:.82}
.ta-result-foot{display:flex;align-items:flex-start;gap:6px;margin-top:12px;color:var(--ta-muted);font-size:10.5px;line-height:1.6}

.ta-audit-layout{display:grid;grid-template-columns:minmax(0,1.12fr) minmax(330px,.9fr);gap:16px;align-items:stretch}
.ta-audit-list-card,.ta-audit-detail{display:flex;flex-direction:column;min-height:0}
.ta-audit-list-card{padding-right:10px}
.ta-audit-detail{position:sticky;top:12px;padding-bottom:16px}
.ta-detail-headline{display:flex;align-items:center;flex-wrap:wrap;gap:7px;margin:2px 0 4px}
.ta-detail-headline h2{margin:0;color:var(--ta-text);font-size:16px;font-weight:700;line-height:1.4}
.ta-detail-time{display:flex;align-items:center;flex-wrap:wrap;gap:5px 9px;color:var(--ta-muted);font-family:var(--ta-mono);font-size:10px;line-height:1.55}
.ta-detail-block{margin-top:13px;padding-top:13px;border-top:1px solid color-mix(in srgb,var(--ta-border) 68%,transparent)}
.ta-detail-block>small{display:block;margin-bottom:5px;color:var(--ta-muted);font-size:9.5px;font-weight:650;letter-spacing:.06em;line-height:1.5}
.ta-detail-text{margin:0;color:var(--ta-text);font-size:12px;line-height:1.72;overflow-wrap:anywhere;white-space:pre-wrap}
.ta-detail-muted{color:var(--ta-muted)}
.ta-kv{display:grid;grid-template-columns:92px minmax(0,1fr);gap:6px 10px;margin:0;font-size:11.5px;line-height:1.65}
.ta-kv dt{color:var(--ta-muted)}
.ta-kv dd{min-width:0;margin:0;color:var(--ta-text);overflow-wrap:anywhere}
.ta-kv code{color:var(--ta-text);font-family:var(--ta-mono);font-size:10.5px}
.ta-kv .ta-session-title{white-space:normal;overflow-wrap:anywhere;font-size:11.5px;font-weight:600}
.ta-attribution-card{display:flex;align-items:flex-start;gap:11px;margin-top:13px;padding:12px 13px;border:1px solid rgba(36,203,169,.22);border-radius:13px;background:linear-gradient(125deg,rgba(36,203,169,.085),color-mix(in srgb,var(--ta-surface-2) 62%,transparent))}
.ta-attribution-icon{display:grid;place-items:center;flex:0 0 auto;width:35px;height:35px;border:1px solid rgba(36,203,169,.25);border-radius:11px;background:rgba(36,203,169,.12);color:var(--ta-accent)}
.ta-attribution-copy{display:flex;flex-direction:column;gap:3px;min-width:0;flex:1}
.ta-attribution-copy>small{color:var(--ta-muted);font-size:9.5px;font-weight:650;letter-spacing:.05em;line-height:1.5}
.ta-attribution-title{display:flex;align-items:center;flex-wrap:wrap;gap:5px 7px;min-width:0}
.ta-attribution-title strong{color:var(--ta-text);font-size:14px;font-weight:700;line-height:1.4}
.ta-attribution-title code{color:var(--ta-muted);font-family:var(--ta-mono);font-size:9.5px;overflow-wrap:anywhere}
.ta-attribution-badges{display:flex;align-items:center;flex-wrap:wrap;gap:5px;margin-top:2px}
.ta-attribution-copy p{margin:2px 0 0;color:var(--ta-muted);font-size:10.5px;line-height:1.6}
.ta-rule-plain{margin:0;color:var(--ta-text);font-size:12px;line-height:1.7}
.ta-rule-code{display:block;margin-top:4px;color:var(--ta-muted);font-family:var(--ta-mono);font-size:9.5px;line-height:1.5;opacity:.82}
.ta-codebox{margin:0;max-height:230px;overflow:auto;padding:9px 10px;border:1px solid var(--ta-border);border-radius:10px;background:color-mix(in srgb,var(--ta-bg) 38%,transparent);color:var(--ta-text);font-family:var(--ta-mono);font-size:10.5px;line-height:1.65;white-space:pre-wrap;overflow-wrap:anywhere}
.ta-apply{margin-top:9px}
.ta-apply-bar{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px 8px;margin-bottom:6px}
.ta-apply-block{margin-top:8px}
.ta-apply-block>small{display:block;margin-bottom:4px;color:var(--ta-muted);font-size:9.5px;font-weight:650;letter-spacing:.06em;line-height:1.5}
.ta-apply-changes,.ta-apply-notes{margin:0 0 4px;padding:0 0 0 16px;color:var(--ta-text);font-size:10.5px;line-height:1.7;overflow-wrap:anywhere}
.ta-apply-notes{color:var(--ta-amber)}
.ta-apply-changes code{font-family:var(--ta-mono);font-size:10px;color:var(--ta-text)}
.ta-apply-old{color:var(--ta-red)}
.ta-apply-new{color:var(--ta-teal,#62efd2)}
.ta-apply-diff{max-height:280px}
.ta-apply-yaml{max-height:320px}
.ta-apply-warn{color:var(--ta-amber)}
.ta-usage-line{display:flex;align-items:baseline;justify-content:space-between;flex-wrap:wrap;gap:3px 10px;font-size:12px;line-height:1.65;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.ta-usage-line>span:last-child{color:var(--ta-muted)}
.ta-usage-group,.ta-period{margin-top:12px;padding-top:11px;border-top:1px solid var(--ta-border)}
.ta-usage-group summary{font-size:12px;font-weight:600;color:var(--ta-text);cursor:pointer;line-height:1.7}
.ta-usage-group summary:hover,.ta-usage-group summary:focus-visible{color:var(--ta-accent)}
.ta-usage-group[open] summary{margin-bottom:7px}
.ta-period .ta-recent-bar{height:6px;margin:4px 0 8px}
.ta-impact{padding:12px;margin:10px 0;background:var(--ta-surface-2);border-radius:10px;border:1px solid var(--ta-border);overflow-wrap:anywhere}
.ta-impact .ta-usage-line{margin:4px 0}
.ta-impact .ta-chips{margin:8px 0}
.ta-impact strong,.ta-period strong{font-size:13px;color:var(--ta-text)}
.ta-insights{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:10px;margin-top:12px}
.ta-insights .ta-impact{margin:0;min-width:0}
.ta-insights summary,.ta-feedback summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--ta-text);overflow-wrap:anywhere}
.ta-insights summary::marker,.ta-feedback summary::marker{color:var(--ta-accent)}
.ta-insights summary:focus-visible,.ta-feedback summary:focus-visible,.ta-feedback .ta-select:focus-visible{outline:2px solid var(--ta-accent);outline-offset:3px}
.ta-insights .ta-card-desc{margin-top:6px}
.ta-chain{list-style:none;padding:0;margin:9px 0 0;display:grid}
.ta-chain li{position:relative;display:grid;grid-template-columns:64px minmax(0,1fr);gap:6px;padding:0 0 10px 17px;font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.ta-chain li:last-child{padding-bottom:0}
.ta-chain li:not(:last-child)::before{content:"";position:absolute;top:9px;bottom:-9px;left:4px;border-left:1px solid var(--ta-border)}
.ta-chain li::after{content:"";position:absolute;top:6px;left:1px;width:7px;height:7px;border-radius:50%;background:var(--ta-accent)}
.ta-chain li[data-stop]::after{background:currentColor}
.ta-chain li span:first-child{color:var(--ta-muted)}
.ta-feedback{min-width:0;overflow-wrap:anywhere}
.ta-feedback-body{display:grid;gap:9px;margin-top:10px;grid-template-columns:minmax(0,1fr)}
.ta-feedback .ta-select{appearance:auto;min-width:0;padding-right:10px;font-size:13px}
.ta-feedback input.ta-select{cursor:text}
.ta-feedback .ta-chips{flex-wrap:wrap}
.ta-monitor-grid{display:grid;grid-template-columns:minmax(0,1.15fr) minmax(340px,1fr);align-items:start;gap:16px}
.ta-monitor-grid .ta-card-head,.ta-versions .ta-card-head{flex-wrap:wrap;align-items:center}
.ta-monitor-row{display:flex;flex-wrap:wrap;gap:7px 12px;align-items:center;padding:13px 0;border-top:1px solid var(--ta-border);font-size:13px;font-variant-numeric:tabular-nums}
.ta-monitor-row:last-child{padding-bottom:0}
.ta-monitor-info{flex:1 1 155px;min-width:0;overflow-wrap:anywhere;line-height:1.55}
.ta-monitor-info code{font-family:var(--ta-mono);font-weight:600}
.ta-monitor-info small{display:block;color:var(--ta-muted);font-size:12px;line-height:1.6}
.ta-monitor-row time{color:var(--ta-muted);font-family:var(--ta-mono);font-size:12px}
.ta-monitor-alert{display:flex;align-items:flex-start;gap:10px;padding:12px 0;border-top:1px solid var(--ta-border);font-size:13px}
.ta-monitor-alert svg{color:var(--ta-amber);flex-shrink:0;margin-top:2px}
.ta-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:4px;margin:14px 0 10px}
.ta-root .ta-day{display:flex;flex-direction:column;align-items:center;gap:7px;min-width:0;padding:5px 0;border:0;color:var(--ta-muted);background:none;cursor:pointer;font-size:11px;font-variant-numeric:tabular-nums;border-radius:8px}
.ta-day:is(:hover,[aria-pressed=true]){color:var(--ta-text);background:var(--ta-surface-2)}
.ta-day-track{display:flex;align-items:flex-end;height:100px;width:clamp(14px,4cqw,30px);background:color-mix(in srgb,var(--ta-border) 46%,transparent);border-radius:6px;overflow:hidden}
.ta-day-track i{display:block;width:100%;background:var(--ta-accent);border-radius:5px;opacity:.65}
.ta-day[aria-pressed=true] i{opacity:1}
.ta-templates{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(185px,100%),1fr));gap:9px;margin-top:12px}
.ta-root .ta-template{display:flex;flex-direction:column;gap:5px;padding:14px;text-align:left;border-radius:12px;border:1px solid var(--ta-border);background:var(--ta-surface-2);cursor:pointer;color:var(--ta-text);font-size:14px;line-height:1.5}
.ta-template small{font-size:12px;color:var(--ta-muted)}
.ta-template:is(:hover,[aria-pressed=true]){border-color:var(--ta-accent);background:color-mix(in srgb,var(--ta-accent) 9%,var(--ta-surface))}
.ta-template[aria-pressed=true] strong{color:var(--ta-accent)}
.ta-detail-block>small,.ta-apply-block>small,.ta-apply-changes,.ta-apply-notes,.ta-apply-changes code{font-size:12px}
.ta-version-list{display:flex;flex-direction:column;gap:8px}
.ta-version-item{display:flex;align-items:flex-start;gap:11px;width:100%;padding:11px 12px;border:1px solid var(--ta-border);border-radius:13px;background:color-mix(in srgb,var(--ta-surface-2) 70%,transparent);color:var(--ta-text);text-align:left;cursor:pointer;font:inherit;transition:border-color .16s ease,background .16s ease}
.ta-version-item:hover{border-color:var(--ta-border-strong);background:var(--ta-overlay)}
.ta-version-item.is-active{border-color:var(--ta-accent);background:color-mix(in srgb,var(--ta-accent) 9%,transparent)}
.ta-version-id{flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;min-width:40px;padding:3px 7px;border-radius:8px;background:var(--ta-surface-2);color:var(--ta-text);font-family:var(--ta-mono);font-size:11px;font-weight:700}
.ta-version-info{display:flex;flex-direction:column;gap:3px;min-width:0}
.ta-version-title{display:flex;align-items:center;flex-wrap:wrap;gap:6px;color:var(--ta-text);font-size:12px;font-weight:650;line-height:1.5}
.ta-version-now{display:inline-flex;align-items:center;padding:1px 7px;border:1px solid rgba(36,203,169,.35);border-radius:999px;background:rgba(36,203,169,.1);color:var(--ta-teal,#62efd2);font-size:9.5px;font-weight:700;line-height:1.6}
.ta-version-meta{color:var(--ta-muted);font-family:var(--ta-mono);font-size:10px;line-height:1.6;overflow-wrap:anywhere}
.ta-raw{margin-top:14px;padding-top:11px;border-top:1px solid color-mix(in srgb,var(--ta-border) 68%,transparent)}
.ta-raw summary{color:var(--ta-muted);font-size:11px;font-weight:600;line-height:1.6;cursor:pointer}
.ta-raw summary:hover{color:var(--ta-text)}
.ta-raw pre{max-height:300px;overflow:auto;margin:9px 0 0;padding:9px 10px;border:1px solid var(--ta-border);border-radius:10px;background:color-mix(in srgb,var(--ta-bg) 42%,transparent);color:var(--ta-muted);font-family:var(--ta-mono);font-size:10px;line-height:1.6;white-space:pre-wrap;overflow-wrap:anywhere}

.ta-loading{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:390px;gap:13px;color:var(--ta-muted);font-size:12px;line-height:1.6;text-align:center}
.ta-spinner{width:27px;height:27px;border:2px solid var(--ta-border);border-top-color:var(--ta-accent);border-radius:50%;animation:ta-spin .82s linear infinite}
.ta-error-state{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:350px;padding:30px 20px;text-align:center}
.ta-error-state .ta-empty-icon{width:50px;height:50px;border-color:rgba(255,112,121,.24);background:rgba(255,112,121,.08);color:var(--ta-red)}
.ta-error-state h2{margin:5px 0 4px;color:var(--ta-text);font-size:16px;font-weight:700;line-height:1.5}
.ta-error-state p{max-width:440px;margin:0 0 15px;color:var(--ta-muted);font-size:12px;line-height:1.7;overflow-wrap:anywhere}
.ta-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px 14px;margin-top:auto;padding:3px 2px 0;color:var(--ta-muted);font-size:10px;line-height:1.6;letter-spacing:.015em}
.ta-footer b{color:var(--ta-muted);font-weight:600}

@keyframes ta-spin{to{transform:rotate(360deg)}}
@keyframes ta-pulse{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes ta-fadeUp{from{opacity:0;transform:translateY(7px)}to{opacity:1;transform:translateY(0)}}

/* 断点跟随 main 插槽自身的宽度，而不是浏览器窗口宽度：
   DSH 的左右侧栏可能占去一半空间，此时宿主窗口仍然很宽。
   留足双栏所需空间，尽量保持参考稿的总览布局。 */
@container ta (max-width:960px){
  .ta-overview-grid,.ta-audit-layout{grid-template-columns:minmax(0,1fr)}
  .ta-overview-grid .ta-column:last-child{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start}
  .ta-sessions-card{height:auto !important}
  .ta-sessions-card .ta-live-session-list{min-height:0;max-height:420px}
  .ta-recent-card{height:auto !important}
  .ta-recent-board{max-height:none}
  .ta-lens-board{grid-template-columns:minmax(0,1fr)}
  .ta-overview-grid .ta-column:last-child>.ta-card:first-child{grid-column:1/-1}
  .ta-rule-banner{gap:13px 18px;padding:18px 18px 16px}
  .ta-rule-title{font-size:20px}
  .ta-rule-points{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ta-audit-detail{position:static}
  .ta-audit-board{max-height:520px}
  .ta-sim-grid{grid-template-columns:minmax(280px,.8fr) minmax(0,1.2fr)}
  .ta-result-meta,.ta-sim-tiles{grid-template-columns:minmax(0,1fr)}
}
@container ta (max-width:800px){
  .ta-monitor-grid{grid-template-columns:minmax(0,1fr)}
  .ta-stats{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ta-stat{min-height:132px}
  .ta-rule-banner{grid-template-columns:minmax(0,1fr);gap:13px}
  .ta-rule-common{align-self:stretch}
  .ta-context-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ta-context-grid>.ta-context-quota{grid-column:1/-1}
  .ta-sim-grid{grid-template-columns:minmax(0,1fr)}
}
@container ta (max-width:760px){
  .ta-shell{gap:14px;padding:16px 12px 22px}
  .ta-brand{gap:11px}
  .ta-mark{width:44px;height:44px;border-radius:13px}
  .ta-mark svg{width:25px;height:25px}
  .ta-hero-top{gap:12px}
  .ta-subtitle{font-size:12px}
  .ta-hero-meta{margin-left:0}
  .ta-hero-actions{padding-top:2px}
  .ta-btn{padding:7px 10px;font-size:11.5px}
  .ta-tabs{width:100%;display:grid;grid-template-columns:repeat(3,minmax(0,1fr))}
  .ta-tab{flex:1;padding:7px 8px;font-size:12px;gap:5px}
  .ta-card{padding:16px;border-radius:17px}
  .ta-rule-banner{gap:12px;padding:15px}
  .ta-rule-points{grid-template-columns:minmax(0,1fr)}
  .ta-filter-row{flex-direction:column;gap:3px}
  .ta-filter-caption{padding:0}
  .ta-lens-tiles{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ta-recent-board{grid-template-columns:minmax(0,1fr)}
  .ta-overview-grid .ta-column:last-child{display:flex;align-items:stretch}
  .ta-policy-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ta-session-list{max-height:420px}
  .ta-context-grid{grid-template-columns:minmax(0,1fr);gap:12px}
  .ta-context-grid>.ta-context-quota{grid-column:auto}
  .ta-tool-map{grid-template-columns:minmax(0,1fr);height:auto;min-height:0}
  .ta-tool-map-main{height:430px}
  .ta-tool-charts{grid-template-columns:minmax(0,1fr)}
  .ta-tool-inspect{min-height:210px}
  .ta-toolbar-note{width:100%}
  .ta-audit-board,.ta-sim-tiles,.ta-result-filter{grid-template-columns:minmax(0,1fr)}
  .ta-source-legend{grid-template-columns:repeat(5,minmax(0,1fr))}
  .ta-sim-steps{grid-template-columns:minmax(0,1fr)}
  .ta-sim-step{display:flex;align-items:flex-start;gap:8px}
  .ta-sim-step b{flex:0 0 auto;margin-bottom:0}
  .ta-sim-step small{display:inline}
  .ta-audit-board{max-height:440px}
}
@container ta (max-width:520px){
  .ta-templates{grid-template-columns:repeat(2,minmax(0,1fr))}
  .ta-root .ta-template{padding:10px}
  .ta-template:last-child:nth-child(odd){grid-column:1/-1;flex-direction:row;align-items:center;justify-content:space-between}
  .ta-root .ta-tab{font-size:12px}
  .ta-hero-top{flex-direction:column}
  .ta-hero-actions{justify-content:flex-end;width:100%}
  .ta-stats{grid-template-columns:repeat(2,minmax(0,1fr));gap:9px}
  .ta-stat{padding:13px 12px;min-width:0;border-radius:15px}
  .ta-stat-value{font-size:27px}
  .ta-stat-label{font-size:10.5px}
  .ta-stat-icon{width:29px;height:29px}
  .ta-stat-note{font-size:10px}
  .ta-rule-title{font-size:18.5px}
  .ta-rule-common{padding:10px 12px}
  .ta-tab{padding:7px 5px;font-size:11px;gap:4px}
  .ta-tab-count{display:none}
  .ta-risk-legend{gap:5px}
  .ta-risk-item{padding:7px 6px}
  .ta-risk-item b{font-size:15px}
  .ta-risk-item em{display:block;margin-left:0}
  .ta-card-head{margin-bottom:12px}
  .ta-sim-count{padding:8px;gap:4px}
  .ta-sim-count b{font-size:17px}
  .ta-result-top{flex-direction:column;gap:8px}
  .ta-kv{grid-template-columns:78px minmax(0,1fr)}
  .ta-banner{flex-wrap:wrap}
}
@media (prefers-reduced-motion:reduce){
  .ta-root *,.ta-root *::before,.ta-root *::after{animation-duration:.001ms !important;animation-iteration-count:1 !important;transition-duration:.001ms !important}
}
`;

    const ICONS = {
      shield: [['path', { d: 'M12 3 4.5 6v5.2c0 4.4 3 7.5 7.5 9.3 4.5-1.8 7.5-4.9 7.5-9.3V6L12 3Z' }], ['path', { d: 'm8.7 11.8 2.2 2.2 4.4-4.7' }]],
      shieldCheck: [['path', { d: 'M12 3 4.5 6v5.2c0 4.4 3 7.5 7.5 9.3 4.5-1.8 7.5-4.9 7.5-9.3V6L12 3Z' }], ['path', { d: 'm8.5 12 2.4 2.4 4.7-5' }]],
      refresh: [['path', { d: 'M20 11a8 8 0 0 0-14.9-4M4 4v4h4M4 13a8 8 0 0 0 14.9 4M20 20v-4h-4' }]],
      grid: [['rect', { x: 3, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 3, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 3, y: 14, width: 7, height: 7, rx: 1.5 }], ['rect', { x: 14, y: 14, width: 7, height: 7, rx: 1.5 }]],
      layers: [['path', { d: 'M12 3 3.5 7.5 12 12l8.5-4.5L12 3Z' }], ['path', { d: 'M3.5 12 12 16.5 20.5 12' }], ['path', { d: 'M3.5 16.5 12 21l8.5-4.5' }]],
      flask: [['path', { d: 'M9 3h6M10 3v6L4.5 18a2 2 0 0 0 1.7 3h11.6a2 2 0 0 0 1.7-3L14 9V3M7.5 15h9' }]],
      list: [['path', { d: 'M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01' }]],
      search: [['circle', { cx: 11, cy: 11, r: 7 }], ['path', { d: 'm16 16 4.5 4.5' }]],
      chevronRight: [['path', { d: 'm9 5 7 7-7 7' }]],
      chevronDown: [['path', { d: 'm6 9 6 6 6-6' }]],
      arrowRight: [['path', { d: 'M4 12h15m-6-6 6 6-6 6' }]],
      alertTriangle: [['path', { d: 'M12 3.5 2.8 19.2a1.5 1.5 0 0 0 1.3 2.3h15.8a1.5 1.5 0 0 0 1.3-2.3L12 3.5Z' }], ['path', { d: 'M12 9v5M12 17.5h.01' }]],
      alertCircle: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 8v5M12 16.5h.01' }]],
      lock: [['rect', { x: 4, y: 10, width: 16, height: 11, rx: 2 }], ['path', { d: 'M8 10V7a4 4 0 0 1 8 0v3' }]],
      unlock: [['rect', { x: 4, y: 10, width: 16, height: 11, rx: 2 }], ['path', { d: 'M8 10V7a4 4 0 0 1 7.5-2' }]],
      activity: [['path', { d: 'M3 12h4l2.5-7 5 14L17 12h4' }]],
      check: [['path', { d: 'm5 12 4.5 4.5L19 6.5' }]],
      x: [['path', { d: 'M6 6l12 12M18 6 6 18' }]],
      terminal: [['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }], ['path', { d: 'm7 10 2.5 2.5L7 15M12 15h4' }]],
      sparkles: [['path', { d: 'M12 3.5l1.6 4.4 4.4 1.6-4.4 1.6L12 15.5l-1.6-4.4L6 9.5l4.4-1.6L12 3.5Z' }], ['path', { d: 'M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15ZM5 15l.6 1.4L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.6L5 15Z' }]],
      clock: [['circle', { cx: 12, cy: 12, r: 9 }], ['path', { d: 'M12 7v5l3 2' }]],
      fileText: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8l-6-6Z' }], ['path', { d: 'M14 2v6h6M8 13h8M8 17h6' }]],
      download: [['path', { d: 'M12 3v12m-5-5 5 5 5-5M4 20h16' }]],
      cpu: [['rect', { x: 6, y: 6, width: 12, height: 12, rx: 2 }], ['path', { d: 'M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4' }]],
      sliders: [['path', { d: 'M4 6h16M4 12h16M4 18h16' }], ['circle', { cx: 8, cy: 6, r: 2 }], ['circle', { cx: 16, cy: 12, r: 2 }], ['circle', { cx: 10, cy: 18, r: 2 }]],
      play: [['path', { d: 'M8 5v14l11-7-11-7Z' }]],
      eye: [['path', { d: 'M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z' }], ['circle', { cx: 12, cy: 12, r: 2.5 }]]
    };

    function Icon({ name, size = 18, className = '' }) {
      return h('svg', {
        className: ('ta-icon ' + className).trim(),
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': true,
        focusable: 'false'
      }, ...(ICONS[name] || ICONS.activity).map(([tag, attrs], index) => h(tag, { key: index, ...attrs })));
    }

    const RISK = {
      low: { label: '低风险', tone: 'green' },
      medium: { label: '中风险', tone: 'amber' },
      high: { label: '高风险', tone: 'red' }
    };
    const COST = { low: '低', medium: '中', high: '高' };
    const DECISION = {
      allow: { label: '允许', tone: 'green' },
      ask: { label: '待批准', tone: 'amber' },
      deny: { label: '已拦截', tone: 'red' },
      warn: { label: '警告', tone: 'amber' },
      error: { label: '出错', tone: 'red' },
      ok: { label: '成功', tone: 'green' }
    };
    const EVENT_META = {
      tool_call: { label: '工具调用', tone: 'blue', dynamic: true },
      proposal: { label: '申请使用工具', tone: 'amber' },
      intent: { label: '识别任务', tone: 'violet' },
      capability_grant: { label: '开放权限', tone: 'violet' },
      restrict: { label: '缩小可用工具', tone: 'blue' },
      guard: { label: '安全检查', tone: 'amber', dynamic: true },
      escape: { label: '紧急接管', tone: 'amber' },
      budget: { label: '额度提醒', tone: 'amber' },
      budget_hard_limit: { label: '达到预算硬限', tone: 'red' },
      budget_renewal: { label: '本轮额度续期', tone: 'teal' },
      budget_calibration: { label: '预算校准', tone: 'blue' },
      llm: { label: '模型辅助判断', tone: 'blue' },
      discovery: { label: '发现工具', tone: 'gray' },
      rule_health: { label: '规则检查', tone: 'amber' },
      reservation: { label: '记录额度消耗', tone: 'blue' },
      tool_result: { label: '工具执行结果', tone: 'green' },
      compat: { label: '兼容性提醒', tone: 'gray' },
      error: { label: '运行出错', tone: 'red' }
    };
    const AUDIT_GROUPS = [
      { id: 'all', label: '全部', tone: 'teal', color: 'var(--ta-accent)' },
      { id: 'decision', label: '工具调用', tone: 'green', color: 'var(--ta-green)' },
      { id: 'intent', label: '任务与权限', tone: 'blue', color: 'var(--ta-blue)' },
      { id: 'budget', label: '额度', tone: 'amber', color: 'var(--ta-amber)' },
      { id: 'system', label: '系统', tone: 'gray', color: '#93a8ae' }
    ];
    const SOURCE_META = {
      builtin: {
        label: 'DSH 内置', short: '内置', filterLabel: 'DSH 内置', tone: 'teal', color: 'var(--ta-accent)',
        description: 'DSH 自带的通用工具，用于读写文件、执行命令、联网搜索和协作等日常操作。'
      },
      context: {
        label: '上下文压缩', short: '压缩', filterLabel: '上下文压缩', tone: 'blue', color: 'var(--ta-blue)',
        description: '用于压缩对话上下文、回查已压缩的内容，不会修改外部文件或调用其他插件。'
      },
      memory: {
        label: '上下文记忆', short: '记忆', filterLabel: '上下文记忆', tone: 'violet', color: 'var(--ta-violet)',
        description: '用于记录和检索长期记忆，帮助 AI 跨会话记住重要信息。'
      },
      extension: {
        label: '第三方插件', short: '第三方', filterLabel: '第三方插件', tone: 'amber', color: 'var(--ta-amber)',
        description: '由第三方或其他已安装插件提供。默认启用插件，不等于默认允许模型调用它的工具。'
      },
      unknown: {
        label: '尚未登记', short: '未登记', filterLabel: '未登记', tone: 'gray', color: '#93a8ae',
        description: '尚未匹配到已知来源，可能是新插件或旧版本留下的调用记录。'
      }
    };
    const SOURCE_KEYS = ['builtin', 'context', 'memory', 'extension', 'unknown'];
    const BUILTIN_PLUGINS = new Set([
      'dsh-tool-fs', 'dsh-tool-fs-search', 'dsh-tool-str-replace-editor', 'dsh-tool-pwsh',
      'dsh-tool-bash', 'dsh-tool-terminal', 'dsh-tool-web', 'dsh-tool-ask-user',
      'dsh-tool-present', 'dsh-tool-skill', 'dsh-tool-document', 'dsh-tool-goal',
      'dsh-tool-todo', 'dsh-tool-jobs', 'dsh-tool-schedule', 'dsh-tool-session-control',
      'dsh-tool-session-query', 'dsh-tool-subagent', 'dsh-tool-subagent-control',
      'dsh-tool-agent-team', 'dsh-tool-workflow', 'dsh-tool-registry-ptc',
      'dsh-tool-workspace-dependencies', 'dsh-tool-exec-host', 'dsh-tool-cordis',
      'dsh-tool-ralph', 'include:plugin-manager'
    ]);
    const INTENT_LABELS = {
      coding: '写代码与测试',
      file_ops: '读写文件',
      shell: '终端命令',
      web_search: '联网搜索',
      browser: '浏览器操作',
      research: '调研分析',
      memory: '长期记忆',
      multi_agent: '多个 Agent 协作',
      parallel: '并行处理',
      automation: '自动化/定时任务',
      skill: '使用技能',
      present: '文件展示/交付',
      image: '图片处理',
      document: '办公文档',
      goal: '长期目标',
      plan: '计划与待办',
      session: '会话管理',
      mcp: 'MCP 外部工具',
      dsh: '调试 DSH',
      simple_qa: '简单问答',
      general_task: '通用任务'
    };
    const RULE_LABELS = {
      'baseline-allow': '常用工具，默认通过任务匹配',
      'base-allow': '已登记工具，按默认规则允许',
      'policy.allow': '策略允许调用',
      'policy.ask': '需要你批准后调用',
      'policy.deny': '当前策略不允许调用',
      intent: '当前会话用不到这个工具',
      'unknown-allow': '尚未登记，按配置默认允许',
      'unknown-deny': '尚未登记，默认不允许',
      'tool-deny': '这个工具被单独禁用',
      'tool-allow': '这个工具被单独允许',
      'group-deny': '这个工具所在的分组被禁用',
      'group-allow': '这个工具所在的分组被单独允许',
      'plugin-deny': '这个工具所属插件被禁用',
      'plugin-allow': '这个工具所属插件被单独允许',
      'default-deny': '当前任务不足以开放这个工具',
      escape: '紧急接管已开启',
      'budget-not-allowed': '这次调用超出剩余额度',
      'proposal-ask': '这是高风险工具，需要你批准',
      'approval-ask': '这是高风险操作，需要你批准',
      'proposal-auto-approve': '低风险且额度足够，自动允许',
      'proposal-approval-disabled': '需要批准，但当前不允许询问你',
      'approval-disabled': '需要批准，但当前不允许询问你',
      'proposal-budget-ask': '额度不足，需要你确认是否继续',
      'proposal-budget-deny': '额度不足，无法调用',
      'proposal-capability-denied': '当前会话没有使用这个工具的权限',
      'path-traversal': '路径指向了工作目录之外',
      'dangerous-key': '参数中包含可能危险的操作',
      'uninspectable-arguments': '无法检查这次调用的参数'
    };

    function isKnownSource(source) {
      return typeof source === 'string' && Object.prototype.hasOwnProperty.call(SOURCE_META, source);
    }

    function inferSource(plugin) {
      const id = typeof plugin === 'string' ? plugin : '';
      if (!id || id === 'unknown') return 'unknown';
      // 仅用于旧版服务端不含 source 时的兜底；与 lib/registry.js 的精确归属保持一致。
      if (BUILTIN_PLUGINS.has(id)) return 'builtin';
      if (id === '@kenz1117/dsh-engram') return 'memory';
      if (id === 'billion-context') return 'context';
      return 'extension';
    }

    function ownerOf(entry) {
      const value = entry && typeof entry === 'object' ? entry : {};
      const source = isKnownSource(value.source) ? value.source : inferSource(value.plugin);
      const meta = SOURCE_META[source];
      const plugin = typeof value.plugin === 'string' && value.plugin ? value.plugin : 'unknown';
      return {
        source,
        sourceLabel: typeof value.sourceLabel === 'string' && value.sourceLabel ? value.sourceLabel : meta.label,
        sourceDescription: typeof value.sourceDescription === 'string' && value.sourceDescription ? value.sourceDescription : meta.description,
        plugin,
        pluginLabel: typeof value.pluginLabel === 'string' && value.pluginLabel ? value.pluginLabel : (plugin === 'unknown' ? '未识别插件' : plugin),
        baseline: value.baseline === true
      };
    }

    function intentLabel(tag) {
      return INTENT_LABELS[tag] || String(tag || '');
    }

    function ruleLabel(rule) {
      return RULE_LABELS[rule] || String(rule || '');
    }

    function neededSceneText(entry) {
      const reason = String(entry && entry.reason || '');
      const matched = reason.match(/需要意图 \[([^\]]+)\]/);
      const tags = matched
        ? matched[1].split(',').map((item) => item.trim()).filter(Boolean)
        : (Array.isArray(entry && entry.requiresIntent) ? entry.requiresIntent.filter(Boolean) : []);
      return tags.map(intentLabel).filter(Boolean).join('、');
    }

    function plainReason(entry) {
      if (!entry || typeof entry !== 'object') return '—';
      const rule = String(entry.rule || entry.code || '');
      const raw = entry.reason ? String(entry.reason) : '';
      const owner = ownerOf(entry);
      const action = entry.action || entry.decision;
      if (rule === 'baseline-allow' || (owner.baseline && (action === 'allow' || action === 'ok') && /默认放行|受信任来源|常用工具/.test(raw))) {
        const who = owner.source === 'context' || owner.source === 'memory'
          ? owner.sourceLabel
          : (owner.source === 'builtin' ? (owner.pluginLabel || 'DSH 内置工具') : '该工具');
        return who + '属于常用工具，默认通过任务判断；高风险操作仍需你批准。';
      }
      if (rule === 'approval-ask' || rule === 'approval-mode' || rule === 'proposal-ask') {
        return '这项操作需要你批准后才会执行。';
      }
      if (rule === 'approval-disabled' || rule === 'proposal-approval-disabled') {
        return '这项操作需要你批准，但当前设置不允许询问你，因此不会执行。';
      }
      if (rule === 'proposal-auto-approve') return '风险较低且额度足够，已自动允许。';
      if (rule === 'proposal-budget-ask') return '剩余额度不足，需要你确认是否继续。';
      if (rule === 'proposal-budget-deny' || rule === 'budget-not-allowed') return '剩余额度不足，不能执行。';
      if ((rule === 'capability_mismatch' || /未授予所需能力/.test(raw) || /需要意图/.test(raw) || (rule === 'intent' && action !== 'allow' && action !== 'ok'))) {
        const needed = neededSceneText(entry);
        return needed
          ? '需要' + needed + '能力 / 使用场景，当前会话没有开放。'
          : '需要相应能力 / 使用场景，当前会话没有开放。';
      }
      if (rule === 'unknown-deny' || (owner.source === 'unknown' && (action === 'deny' || /未登记/.test(raw)))) {
        return '这个工具的来源尚未确认，默认不开放。';
      }
      return raw || '—';
    }

    function decisionReason(decision) {
      return plainReason(decision);
    }

    function OwnerLine({ item, className = '' }) {
      const owner = ownerOf(item);
      const meta = SOURCE_META[owner.source];
      return h('span', { className: ('ta-owner-line ' + className).trim(), title: owner.sourceDescription + (owner.plugin !== 'unknown' ? ' · 插件 ID：' + owner.plugin : '') },
        h('span', { className: 'ta-owner-source ' + toneClass(meta.tone) }, owner.sourceLabel),
        h('span', { className: 'ta-owner-sep', 'aria-hidden': 'true' }, '·'),
        h('span', { className: 'ta-owner-plugin' }, owner.pluginLabel),
        owner.plugin !== 'unknown' ? h('span', { className: 'ta-owner-sep', 'aria-hidden': 'true' }, '·') : null,
        owner.plugin !== 'unknown' ? h('code', { className: 'ta-owner-id' }, owner.plugin) : null
      );
    }

    function toneClass(tone) {
      return 'ta-accent-' + (tone || 'gray');
    }

    function eventMeta(entry) {
      const base = EVENT_META[entry.event] || { label: entry.event || '未知事件', tone: 'gray' };
      if (!base.dynamic) return base;
      if (entry.decision === 'allow' || entry.decision === 'ok') return { ...base, label: '放行工具', tone: 'green' };
      if (entry.decision === 'ask') return { ...base, label: '待批准', tone: 'amber' };
      if (entry.decision === 'deny') return { ...base, label: '拦截工具', tone: 'red' };
      if (entry.decision === 'error') return { ...base, label: '运行错误', tone: 'red' };
      return base;
    }

    function decisionMeta(decision) {
      return DECISION[decision] || (decision ? { label: String(decision), tone: 'gray' } : null);
    }

    function auditGroup(entry) {
      const event = entry.event;
      if (event === 'intent' || event === 'capability_grant' || event === 'restrict' || event === 'llm' || event === 'escape' || event === 'discovery' || event === 'rule_health') return 'intent';
      if (event === 'budget' || event === 'reservation' || event?.startsWith('budget_')) return 'budget';
      if (event === 'compat' || event === 'error' || event === 'tool_result') return 'system';
      return 'decision';
    }

    function clip(text, max = 90) {
      const value = String(text ?? '').replace(/\s+/g, ' ').trim();
      return value.length > max ? value.slice(0, max - 1) + '…' : value;
    }

    function shortId(value) {
      const text = String(value || 'unknown');
      return text.length > 19 ? text.slice(0, 9) + '…' + text.slice(-7) : text;
    }

    const EMPTY_SESSION_TITLES = Object.freeze({});

    /**
     * 会话在界面上的称呼，与宿主左侧会话列表保持一致：空白会话显示“新会话”，
     * 没有标题的显示“未命名”；宿主列表里查不到（如历史调用记录）时回退到短 ID。
     */
    function sessionTitleOf(id, sessionTitles) {
      const summary = sessionTitles && id && Object.prototype.hasOwnProperty.call(sessionTitles, id)
        ? sessionTitles[id]
        : null;
      if (!summary) return shortId(id);
      if (summary.blank) return '新会话';
      const title = typeof summary.title === 'string' ? summary.title.trim() : '';
      return title || '未命名';
    }

    function initials(value) {
      const text = String(value || '').replace(/[^a-zA-Z0-9]/g, '');
      if (!text) return '·';
      return text.slice(0, 2).toUpperCase();
    }

    function sessionAccent(index) {
      return ['teal', 'blue', 'violet', 'amber'][Math.abs(index) % 4];
    }

    function formatCount(value) {
      const n = Number(value);
      return Number.isFinite(n) ? Math.max(0, Math.round(n)).toLocaleString('zh-CN') : '0';
    }

    function compactNumber(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return '0';
      if (n >= 1000000) return (n / 1000000).toFixed(1).replace(/\.0$/, '') + 'M';
      if (n >= 1000) return (n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, '') + 'k';
      return String(Math.round(n));
    }

    function pad2(n) {
      return String(n).padStart(2, '0');
    }

    function dateObject(value) {
      const d = new Date(value);
      return Number.isNaN(d.getTime()) ? null : d;
    }

    function formatClock(value, nowValue) {
      const d = dateObject(value);
      if (!d) return '—';
      const now = dateObject(nowValue || Date.now()) || new Date();
      const hm = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      return d.toDateString() === now.toDateString() ? hm : pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + hm;
    }

    function formatDateTime(value) {
      const d = dateObject(value);
      if (!d) return '—';
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds());
    }

    function timeAgo(value, nowValue) {
      const d = dateObject(value);
      if (!d) return '尚无活动记录';
      const now = dateObject(nowValue || Date.now()) || new Date();
      const seconds = Math.max(0, Math.round((now.getTime() - d.getTime()) / 1000));
      if (seconds < 45) return '刚刚';
      if (seconds < 3600) return Math.floor(seconds / 60) + ' 分钟前';
      if (seconds < 86400) return Math.floor(seconds / 3600) + ' 小时前';
      return Math.floor(seconds / 86400) + ' 天前';
    }

    function auditSummary(entry) {
      if (entry.reason) return clip(plainReason(entry), 125);
      if (entry.user_input_summary) return '请求 · ' + clip(entry.user_input_summary, 115);
      if (entry.deny_reason) return clip(plainReason({ ...entry, reason: entry.deny_reason }), 125);
      if (entry.rule) return '规则 · ' + ruleLabel(entry.rule);
      return entry.tool ? clip(entry.tool, 125) : '—';
    }

    function quotaMeter(quota) {
      const ratio = Math.max(0, Math.min(1, Number(quota?.ratio) || 0));
      const warnRatio = Number.isFinite(Number(quota?.warnRatio)) ? Number(quota.warnRatio) : 0.8;
      const tone = ratio >= 1 ? 'danger' : (quota?.warned || ratio >= warnRatio) ? 'warn' : 'normal';
      return { width: Math.round(ratio * 1000) / 10 + '%', tone };
    }

    function policyValue(value, mapping, fallback = '未知') {
      return mapping[value] ?? (value ? String(value) : fallback);
    }

    function ensureStyles() {
      if (typeof document === 'undefined') return;
      let element = document.getElementById(STYLE_ID);
      if (!element) {
        element = document.createElement('style');
        element.id = STYLE_ID;
        element.setAttribute('data-plugin', '@kaijerome/dsh-tools-access');
        document.head.appendChild(element);
      }
      if (element.textContent !== CSS) element.textContent = CSS;
    }

    function Badge({ tone, children }) {
      return h('span', { className: 'ta-badge ' + toneClass(tone) }, children);
    }

    function Avatar({ id, index, sizeClass = '' }) {
      return h('span', { className: ('ta-avatar ' + toneClass(sessionAccent(index)) + ' ' + sizeClass).trim(), 'aria-hidden': true }, initials(id));
    }

    function ChipList({ items, tone = 'teal', max = 8, empty = '—', tiny = false, labelFor = null }) {
      const values = Array.isArray(items) ? items.filter((item) => typeof item === 'string' && item) : [];
      if (!values.length) return h('span', { className: 'ta-quiet' }, empty);
      const visible = values.slice(0, max);
      return h('div', { className: 'ta-chips' },
        ...visible.map((item, index) => {
          const label = typeof labelFor === 'function' ? labelFor(item) : item;
          return h('span', { className: 'ta-chip ' + (tiny ? 'ta-chip-tiny ' : '') + toneClass(tone), title: label !== item ? label + ' · ' + item : item, key: item + ':' + index }, label);
        }),
        values.length > max ? h('span', { className: 'ta-intent-more', title: values.slice(max).map((item) => typeof labelFor === 'function' ? labelFor(item) : item).join(', ') }, '+' + (values.length - max)) : null
      );
    }

    function QuotaBlock({ label, quota, emptyText }) {
      if (!quota || typeof quota !== 'object') {
        return h('div', { className: 'ta-quota' },
          h('div', { className: 'ta-quota-top' },
            h('span', { className: 'ta-quota-label' }, label),
            h('span', { className: 'ta-quota-num' }, '未启用')
          ),
          h('span', { className: 'ta-quiet' }, emptyText || '尚未建立配额')
        );
      }
      const meter = quotaMeter(quota);
      const pct = Math.round(Math.max(0, Math.min(1, Number(quota.ratio) || 0)) * 100);
      return h('div', { className: 'ta-quota' },
        h('div', { className: 'ta-quota-top' },
          h('span', { className: 'ta-quota-label' }, label),
          h('span', { className: 'ta-quota-num' }, formatCount(quota.usedCalls) + ' / ' + formatCount(quota.maxCalls) + ' 次')
        ),
        h('div', { className: 'ta-progress ' + (meter.tone === 'normal' ? '' : 'ta-progress-' + meter.tone), role: 'progressbar', 'aria-label': label + '已用 ' + pct + '%', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': pct },
          h('span', { className: 'ta-progress-fill', style: { width: meter.width } })
        ),
        h('div', { className: 'ta-quota-foot' },
          h('span', null, compactNumber(quota.usedTokens) + ' / ' + compactNumber(quota.maxTokens) + ' tokens'),
          h('span', null, '已用 ' + pct + '%')
        )
      );
    }

    function SessionFacts({ session, columns = false }) {
      const engine = policyValue(session.engine, { rule: '规则引擎', llm: '模型引擎', llm_fallback: '模型回退' }, '尚未识别');
      return h('div', { className: columns ? 'ta-context-grid' : 'ta-focus-body' },
        h('div', { className: 'ta-focus-section' },
          h('div', { className: 'ta-field-label' },
            h('span', null, '此刻想做什么'),
            session.engine ? h('span', { className: 'ta-engine' }, '\u2726 ' + engine) : null
          ),
          h(ChipList, { items: session.intentTags, tone: 'teal', max: 7, empty: '还在判断要做什么', labelFor: intentLabel })
        ),
        h('div', { className: 'ta-focus-section' },
          h('div', { className: 'ta-field-label' },
            h('span', null, '已获准的能力'),
            h('em', null, Array.isArray(session.capabilitySet) ? session.capabilitySet.length + ' 项' : '')
          ),
          h(ChipList, { items: session.capabilitySet, tone: 'violet', max: columns ? 10 : 7, empty: '尚未开放额外能力', labelFor: intentLabel })
        ),
        h('div', { className: 'ta-focus-section ta-context-quota' },
          h('div', { className: 'ta-field-label' },
            h('span', null, '还能用多少'),
            h('em', null, session.isRestricted ? '部分工具未开放' : '')
          ),
          h(QuotaBlock, { label: '这一轮', quota: session.budget, emptyText: '这一轮暂未设置额度' }),
          h(QuotaBlock, { label: '整个会话', quota: session.sessionBudget, emptyText: '这个会话暂未设置总额度' })
        )
      );
    }

    function DenyNote({ deny }) {
      if (!deny) return null;
      const meta = decisionMeta(deny.decision) || { label: '拒绝', tone: 'red' };
      return h('div', { className: 'ta-alert ' + toneClass('red') },
        h(Icon, { name: 'alertTriangle', size: 15 }),
        h('div', { className: 'ta-alert-copy' },
          h('div', { className: 'ta-alert-title' },
            h('span', null, '最近一次被拦截'),
            deny.tool ? h('code', { className: 'ta-code' }, deny.tool) : null,
            h(Badge, { tone: meta.tone }, meta.label)
          ),
          h('div', { className: 'ta-alert-reason' }, deny.reason || deny.code ? plainReason(deny) : '这次调用没有通过当前的安全规则。')
        )
      );
    }

    function SidebarIcon({ size = 18 }) {
      // 护盾代表工具访问门禁；在宿主传入的 16/18px 基础上放大到 20/22px，仍留在 32/36px 的行高内。
      const edge = Math.round(size * 1.22);
      return h('svg', { className: 'ta-sidebar-icon', width: edge, height: edge, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true, focusable: 'false' },
        h('path', { d: 'M12 3 4.5 6v5.2c0 4.4 3 7.5 7.5 9.3 4.5-1.8 7.5-4.9 7.5-9.3V6L12 3Z' }),
        h('path', { d: 'M9 12h6M12 9v6' })
      );
    }

    function auditKey(entry) {
      return entry && entry.seq != null ? 'seq:' + entry.seq : 'ts:' + (entry?.ts || 'unknown');
    }

    function AuditTile({ entry, count, active, onClick, now }) {
      const meta = eventMeta(entry);
      const decision = decisionMeta(entry.decision);
      const owner = entry.tool ? ownerOf(entry) : null;
      return h('button', {
        type: 'button',
        className: 'ta-audit-tile ' + toneClass(meta.tone),
        role: 'listitem',
        'aria-current': active ? 'true' : undefined,
        onClick: () => onClick(auditKey(entry)),
        title: '查看审计详情'
      },
        h('div', { className: 'ta-audit-tile-top' },
          h('div', { className: 'ta-audit-tile-name' },
            entry.tool ? h('code', { title: entry.tool }, entry.tool) : h('strong', null, meta.label),
            h('small', null, meta.label + (count > 1 ? ' · 最近重复 ' + count + ' 次' : ''))
          ),
          decision ? h(Badge, { tone: decision.tone }, decision.label) : h(Badge, { tone: meta.tone }, meta.label)
        ),
        h('div', { className: 'ta-audit-tile-sum', title: auditSummary(entry) }, auditSummary(entry)),
        h('div', { className: 'ta-audit-tile-foot' },
          h('span', null, owner ? owner.sourceLabel + ' · ' + owner.pluginLabel : '系统事件'),
          h('time', { dateTime: entry.ts || undefined, title: formatDateTime(entry.ts) }, formatClock(entry.ts, now))
        )
      );
    }

    function StatCards({ snapshot }) {
      const stats = snapshot.stats;
      const active = stats.activeSessions;
      const cards = [
        {
          key: 'tools', tone: 'teal', icon: 'layers', label: '工具总数', value: formatCount(stats.tools),
          note: h(Fragment, null, h('span', null, '高风险或需审批'), h('strong', null, formatCount(stats.highRisk)), h('span', null, '项'))
        },
        {
          key: 'sessions', tone: 'blue', icon: 'activity', label: '活跃会话', value: formatCount(active),
          note: active
            ? h(Fragment, null, h('span', null, '其中'), h('strong', null, formatCount(stats.restrictedSessions)), h('span', null, '个会话收窄了范围'))
            : h('span', null, '等待新的会话接入')
        },
        {
          key: 'baseline', tone: 'green', icon: 'unlock', label: '常用工具', value: formatCount(stats.baselineTools ?? snapshot.tools.filter((tool) => tool.baseline).length),
          note: h('span', null, '免匹配任务；高风险仍需批准')
        },
        {
          key: 'audit', tone: 'amber', icon: 'fileText', label: '调用记录', value: formatCount(stats.auditTotal),
          note: stats.auditTotal
            ? h(Fragment, null, h('span', null, '已拦截'), h('strong', null, formatCount(stats.decisions.deny)), h('span', null, '· 待批准'), h('strong', null, formatCount(stats.decisions.ask)))
            : h('span', null, '还没有调用记录')
        }
      ];
      return h('div', { className: 'ta-stats' }, ...cards.map((card) => h('article', { key: card.key, className: 'ta-stat ' + toneClass(card.tone) },
        h('div', { className: 'ta-stat-head' },
          h('span', { className: 'ta-stat-icon' }, h(Icon, { name: card.icon, size: 17 })),
          h('span', { className: 'ta-stat-label' }, card.label)
        ),
        h('div', { className: 'ta-stat-value' }, card.value),
        h('div', { className: 'ta-stat-note' }, card.note)
      )));
    }

    function SessionsCard({ sessions, selected, onSelect, now, sessionTitles }) {
      return h('section', { className: 'ta-card ta-sessions-card' },
        h('div', { className: 'ta-card-head' },
          h('div', null,
            h('p', { className: 'ta-overline' }, 'Live sessions'),
            h('h2', { className: 'ta-card-title' }, '正在进行的会话'),
            h('p', { className: 'ta-card-desc' }, '点一个会话，右侧会显示它现在想做什么、能用哪些工具、额度还剩多少。')
          ),
          h('span', { className: 'ta-count', title: '活跃会话数量' }, sessions.length)
        ),
        sessions.length ? h('div', { className: 'ta-session-list ta-live-session-list', role: 'list' },
          ...sessions.map((session, index) => {
            const isActive = Boolean(selected && selected.id === session.id);
            const tags = Array.isArray(session.intentTags) ? session.intentTags : [];
            const title = sessionTitleOf(session.id, sessionTitles);
            return h('button', {
              key: session.id,
              type: 'button',
              role: 'listitem',
              className: 'ta-session',
              'aria-current': isActive ? 'true' : undefined,
              onClick: () => onSelect(session.id),
              title: '切换到会话 ' + title
            },
              h(Avatar, { id: session.id, index }),
              h('span', { className: 'ta-session-main' },
                h('span', { className: 'ta-session-top' },
                  h('span', { className: 'ta-session-title', title }, title),
                  session.isRestricted ? h(Badge, { tone: 'blue' }, '范围受限') : null
                ),
                h('span', { className: 'ta-session-meta' },
                  h('span', null, session.scenario || '默认场景'),
                  h('span', null, timeAgo(session.lastActivityAt, now))
                ),
                tags.length ? h('span', { className: 'ta-session-tags' },
                  ...tags.slice(0, 2).map((tag, tagIndex) => h('span', { className: 'ta-chip ta-chip-tiny ta-accent-teal', key: tag + ':' + tagIndex }, tag)),
                  tags.length > 2 ? h('span', { className: 'ta-intent-more' }, '+' + (tags.length - 2)) : null
                ) : null
              ),
              h('span', { className: 'ta-session-side', title: '这个会话当前可以使用的工具数量（高风险工具可能仍需批准）' },
                h('span', { className: 'ta-allow-num' }, session.allowedCount),
                h('span', { className: 'ta-allow-label' }, '已开放'),
                h(Icon, { name: 'chevronRight', size: 15, className: 'ta-session-chevron' })
              )
            );
          })
        ) : h('div', { className: 'ta-empty' },
          h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'activity', size: 20 })),
          h('strong', null, '还没有活跃会话'),
          h('span', null, 'AI 开始工作并准备使用工具时，这里会出现对应会话。')
        )
      );
    }

    function TaskInsights({ session }) {
      const { health, forecast } = session;
      if (forecast == null && health == null) return null;
      const range = forecast?.available && (forecast.typical === forecast.conservative
        ? String(forecast.typical) : forecast.conservative + '–' + forecast.typical);
      return h('div', { className: 'ta-insights' },
        h('div', { className: 'ta-impact' },
          h('div', { className: 'ta-usage-line' },
            h('strong', null, '任务健康度'),
            health ? h(Badge, { tone: health.score >= 80 ? 'teal' : health.score >= 60 ? 'amber' : 'red' }, health.score + ' / 100') : null
          ),
          health ? h('details', null,
            h('summary', null, '本轮最近 ' + health.samples + ' 次 · ' + (health.deductions.length ? '查看扣分' : '未扣分')),
            ...health.deductions.map(({ label, points }) => h('div', { className: 'ta-usage-line', key: label },
              h('span', null, label), h('strong', null, '−' + points))),
            h('p', { className: 'ta-card-desc' }, '从 100 分起算，反映调用是否顺畅，不评价任务质量。审批取消和未知结果不计分。')
          ) : h('p', { className: 'ta-card-desc' }, '本轮还没有可评分的调用。')
        ),
        h('div', { className: 'ta-impact' },
          h('div', { className: 'ta-usage-line' }, h('strong', null, '预算预测'),
            forecast?.available ? h(Badge, { tone: forecast.risk === 'low' ? 'teal' : 'amber' }, '约剩 ' + range + ' 次') : null),
          forecast?.available ? h('details', null,
            h('summary', null, '主要限制：' + forecast.limiting),
            h('p', { className: 'ta-card-desc' }, '本会话最近 ' + forecast.samples + ' 次计费调用，单次估算均值 '
              + formatCount(forecast.mean) + '、P90 ' + formatCount(forecast.p90) + ' Token。按较高成本和均值分别估算，不含未来续期和模型实报。')
          ) : h('p', { className: 'ta-card-desc' }, (forecast?.samples || 0) < 5
            ? '需要 5 次计费调用，已有 ' + (forecast?.samples || 0) + ' 次。' : '缺少有效额度或消耗数据。')
        )
      );
    }

    function FocusCard({ session, sessions, onExplore, onSimulate, now, sessionTitles }) {
      const index = session ? sessions.findIndex((item) => item.id === session.id) : -1;
      const title = session ? sessionTitleOf(session.id, sessionTitles) : '';
      const notes = [];
      if (session?.lastDeny) notes.push(h(DenyNote, { key: 'deny', deny: session.lastDeny }));
      if (session?.lastProposal && !session.lastDeny) {
        const proposal = session.lastProposal;
        notes.push(h('div', { key: 'proposal', className: 'ta-alert ' + toneClass('amber') },
          h(Icon, { name: 'clock', size: 15 }),
            h('div', { className: 'ta-alert-copy' },
              h('div', { className: 'ta-alert-title' },
                h('span', null, '最近一次调用申请'),
                proposal.tool ? h('code', { className: 'ta-code' }, proposal.tool) : null,
                h(Badge, { tone: 'amber' }, proposal.requiresApproval ? '待批准' : '提案中')
              ),
              h('div', { className: 'ta-alert-reason' }, clip(proposal.reason || 'AI 想使用一个需要确认的工具，正在等待批准。', 190))
          )
        ));
      }
      return h('section', { className: 'ta-card ta-focus' },
        h('div', { className: 'ta-card-head' },
          h('div', null,
            h('p', { className: 'ta-overline' }, 'Focus session'),
            h('h2', { className: 'ta-card-title' }, '当前会话')
          ),
          session ? h('button', { type: 'button', className: 'ta-head-link', onClick: onExplore }, '查看它的工具', h(Icon, { name: 'arrowRight', size: 12 })) : null
        ),
        session ? h(Fragment, null,
          h('div', { className: 'ta-focus-id' },
            h(Avatar, { id: session.id, index }),
            h('div', { className: 'ta-focus-id-copy' },
              h('span', { className: 'ta-session-title', title }, title),
              h('small', null, '当前可用 ' + session.allowedCount + ' / ' + session.offeredCount + ' 个工具 · ' + timeAgo(session.lastActivityAt, now))
            ),
            h('span', { className: 'ta-chip ta-accent-blue', title: session.scenario || '默认场景' }, session.scenario || '默认场景')
          ),
          h(SessionFacts, { session }),
          h(TaskInsights, { session }),
          notes.length ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '13px' } }, ...notes) : null,
          h('div', { className: 'ta-focus-footer' },
            h('button', { type: 'button', className: 'ta-btn', onClick: onExplore }, '查看这个会话的工具', h(Icon, { name: 'arrowRight', size: 14 }))
          )
        ) : h('div', { className: 'ta-empty' },
          h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'eye', size: 21 })),
          h('strong', null, '还没有可以查看的会话'),
          h('span', null, 'AI 开始工作后，这里会显示它想做什么、能用哪些工具、额度还剩多少。'),
          h('button', { type: 'button', className: 'ta-btn ta-btn-primary', style: { marginTop: '6px' }, onClick: onSimulate }, h(Icon, { name: 'sparkles', size: 14 }), '先做一次调用预演')
        )
      );
    }

    function PolicyCard({ config }) {
      const [open, setOpen] = useState(false);
      const rootRef = useRef(null);
      const guard = config.parameterGuard || {};
      const approvalMode = config.approvalMode || 'ask';
      const defaultAction = config.defaultAction || 'deny';
      const unknownTools = config.unknownTools || 'deny';
      const onBudgetExceeded = config.onBudgetExceeded || 'deny';
      const capabilityGuard = config.capabilityGuard || 'enforce';
      const escapeHatch = config.escapeHatch !== false;
      const approvalTone = approvalMode === 'ask' || approvalMode === 'deny' ? 'green' : 'amber';
      const items = [
        { label: '需要批准时', value: policyValue(approvalMode, { ask: '先询问你', deny: '无法批准就拦截' }), tone: approvalTone },
        { label: '不在日常清单中的工具', value: policyValue(defaultAction, { deny: '默认不放行', allow: '默认放行' }), tone: defaultAction === 'deny' ? 'green' : 'amber' },
        { label: '新出现、未登记的工具', value: policyValue(unknownTools, { deny: '先不放行', allow: '默认允许' }), tone: unknownTools === 'deny' ? 'green' : 'amber' },
        { label: '额度用完时', value: policyValue(onBudgetExceeded, { deny: '停止调用', ask: '先询问你' }), tone: onBudgetExceeded === 'deny' ? 'green' : 'amber' },
        { label: '任务与权限不匹配时', value: policyValue(capabilityGuard, { enforce: '阻止调用', warn: '只提醒' }), tone: capabilityGuard === 'enforce' ? 'green' : capabilityGuard === 'warn' ? 'amber' : 'red' },
        { label: '紧急接管', value: escapeHatch ? '允许你临时接管' : '已关闭', tone: escapeHatch ? 'amber' : 'green' }
      ];
      const guardState = (enabled) => h(Badge, { tone: enabled ? 'green' : 'red' }, enabled ? '启用' : '关闭');
      const checks = [
        { label: '审批闸门', ok: approvalMode === 'ask' || approvalMode === 'deny', value: items[0].value },
        { label: '日常清单外工具', ok: defaultAction === 'deny', value: items[1].value },
        { label: '未登记工具', ok: unknownTools === 'deny', value: items[2].value },
        { label: '额度用尽', ok: onBudgetExceeded === 'deny' || onBudgetExceeded === 'ask', value: items[3].value },
        { label: '任务与权限', ok: capabilityGuard === 'enforce' || capabilityGuard === 'warn', value: items[4].value },
        { label: '参数安全检查', ok: guard.enabled !== false, value: guard.enabled !== false ? '启用' : '关闭' },
        { label: '工作目录之外', ok: guard.pathTraversal !== false, value: guard.pathTraversal !== false ? '启用' : '关闭' },
        { label: '危险命令', ok: guard.dangerousCommands !== false, value: guard.dangerousCommands !== false ? '启用' : '关闭' }
      ];
      const enabledCount = checks.filter((item) => item.ok).length;
      const allOn = enabledCount === checks.length;
      useEffect(() => {
        if (!open) return undefined;
        const onPointer = (event) => {
          if (rootRef.current && !rootRef.current.contains(event.target)) setOpen(false);
        };
        const onKey = (event) => {
          if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', onPointer);
        document.addEventListener('keydown', onKey);
        return () => {
          document.removeEventListener('mousedown', onPointer);
          document.removeEventListener('keydown', onKey);
        };
      }, [open]);
      return h('section', { className: 'ta-card', ref: rootRef },
        h('div', { className: 'ta-card-head' },
          h('div', null,
            h('p', { className: 'ta-overline' }, 'Guardrails'),
            h('h2', { className: 'ta-card-title' }, '安全防护设置'),
            h('p', { className: 'ta-card-desc' }, '这些规则正在生效，保护你的文件和系统。想修改请到插件配置中调整。')
          ),
          h('button', {
            type: 'button',
            className: 'ta-policy-status ' + toneClass(allOn ? 'green' : 'amber'),
            'aria-expanded': open ? 'true' : 'false',
            'aria-haspopup': 'dialog',
            title: '查看当前已开启的防护明细。这里只展示生效结果，修改请到插件配置。',
            onClick: () => setOpen((value) => !value)
          }, h(Icon, { name: allOn ? 'shieldCheck' : 'shield', size: 13 }), allOn ? '防护已开启' : '已开启 ' + enabledCount + '/' + checks.length)
        ),
        open ? h('div', { className: 'ta-policy-pop', role: 'dialog', 'aria-label': '防护明细' },
          h('p', { className: 'ta-policy-pop-title' }, enabledCount + ' 项防护已开启'),
          ...checks.map((item) => h('div', { className: 'ta-policy-pop-item', key: item.label },
            h('span', null, item.label, h('small', null, item.value)),
            h('b', { className: toneClass(item.ok ? 'green' : 'amber') }, item.ok ? '已开启' : '已放宽')
          )),
          h('div', { className: 'ta-policy-pop-item' },
            h('span', null, '紧急接管', h('small', null, items[5].value)),
            h('b', { className: toneClass(escapeHatch ? 'amber' : 'green') }, escapeHatch ? '可接管' : '已关闭')
          )
        ) : null,
        h('div', { className: 'ta-policy-grid' },
          ...items.map((item) => h('div', { className: 'ta-policy-item', key: item.label },
            h('small', null, item.label),
            h('div', { className: 'ta-policy-value ' + toneClass(item.tone) }, h('em', null), h('span', { title: String(item.value) }, item.value))
          ))
        ),
        h('div', { className: 'ta-policy-foot' },
          h('span', null, '参数安全检查', guardState(guard.enabled !== false)),
          h('span', null, '工作目录之外', guardState(guard.pathTraversal !== false)),
          h('span', null, '危险命令', guardState(guard.dangerousCommands !== false))
        )
      );
    }

    function SourceCard({ distribution, total }) {
      const safe = { builtin: 0, context: 0, memory: 0, extension: 0, unknown: 0, ...(distribution || {}) };
      const sum = Math.max(1, Number(total) || 0);
      const entries = SOURCE_KEYS.map((key) => ({ key, ...SOURCE_META[key] }));
      return h('section', { className: 'ta-card' },
        h('div', { className: 'ta-card-head' },
          h('div', null,
            h('p', { className: 'ta-overline' }, 'Tool sources'),
            h('h2', { className: 'ta-card-title' }, '工具来自哪里')
          ),
          h('span', { className: 'ta-count', title: '工具目录总数' }, formatCount(total))
        ),
        h('p', { className: 'ta-card-desc', style: { marginBottom: '11px' } }, '不同来源的默认权限不同：常用工具默认通过任务匹配；其他插件的工具需要符合当前会话的使用需求，且可能要求你批准。'),
        h('div', { className: 'ta-risk-bar', role: 'img', 'aria-label': entries.map((item) => item.label + ' ' + (safe[item.key] || 0) + ' 项').join('，') },
          ...entries.map((item) => {
            const count = Math.max(0, Number(safe[item.key]) || 0);
            return count ? h('span', { key: item.key, style: { width: (count / sum * 100) + '%', background: item.color }, title: item.label + ' · ' + count + ' 项' }) : null;
          })
        ),
        h('div', { className: 'ta-risk-legend ta-source-legend' },
          ...entries.map((item) => {
            const count = Math.max(0, Number(safe[item.key]) || 0);
            const pct = total ? Math.round(count / total * 100) : 0;
            return h('div', { className: 'ta-risk-item', key: item.key, title: item.label + '：' + item.description },
              h('small', null, h('span', { style: { width: '5px', height: '5px', borderRadius: '50%', background: item.color, display: 'inline-block' } }), item.short),
              h('b', null, formatCount(count), h('em', null, pct + '%'))
            );
          })
        )
      );
    }

    function PeriodMeter({ label, used, max, warnRatio }) {
      const ratio = max > 0 ? Math.min(1, used / max) : 1;
      const color = ratio >= 1 ? 'var(--ta-red)' : ratio >= warnRatio ? 'var(--ta-amber)' : 'var(--ta-accent)';
      const remaining = Math.max(0, max - used);
      return h(Fragment, null,
        h('div', { className: 'ta-usage-line' },
          h('span', null, label + ' ' + formatCount(used) + ' / ' + formatCount(max)),
          h('span', { style: { color } }, remaining ? '剩余 ' + formatCount(remaining) : '已用完')
        ),
        h('div', { className: 'ta-recent-bar', role: 'meter', 'aria-label': label + '用量', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': Math.floor(ratio * 100) },
          h('span', { style: { width: ratio * 100 + '%', background: color } })
        )
      );
    }

    /** 周期硬限、工具估算和模型实报按各自的统计口径展示。 */
    function UsageBudgetCard({ usage, periodBudget }) {
      const u = usage && typeof usage === 'object' ? usage : null;
      const hasPeriod = Boolean(periodBudget && (periodBudget.day || periodBudget.month));
      if (!u && !hasPeriod) return null;
      const total = (u && u.total) || { calls: 0, estimatedTokens: 0, allow: 0, deny: 0 };
      const tools = u?.byCost ?? [];
      const provider = u?.provider;
      const periodBlock = (name, label) => {
        const p = periodBudget && periodBudget[name];
        if (!p) return null;
        return h('div', { key: name, className: 'ta-period' },
          h('div', { className: 'ta-usage-line' }, h('strong', null, label + '全局预算'), h('span', null, p.key)),
          h(PeriodMeter, { label: '调用次数', used: p.usedCalls, max: p.maxCalls, warnRatio: p.warnRatio ?? 0.8 }),
          h(PeriodMeter, { label: 'Token', used: p.usedTokens, max: p.maxTokens, warnRatio: p.warnRatio ?? 0.8 })
        );
      };
      return h('section', { className: 'ta-card' },
        h('div', { className: 'ta-card-head' },
          h('div', null,
            h('p', { className: 'ta-overline' }, 'Usage & budgets'),
            h('h2', { className: 'ta-card-title' }, '用量与周期预算')
          ),
          h('span', { className: 'ta-count' }, formatCount(total.calls) + ' 次尝试')
        ),
        h('p', { className: 'ta-card-desc' },
          '可见调用记录中，直接放行或审批后结算 ' + formatCount(total.chargedCalls) + ' 次，估算 ' + formatCount(total.chargedTokens) + ' Token。'
        ),
        hasPeriod
          ? h(Fragment, null,
              periodBlock('day', '今日'),
              periodBlock('month', '本月')
            )
          : h('p', { className: 'ta-card-desc' }, '未设置日 / 月预算。'),
        tools.length ? h('details', { className: 'ta-usage-group' },
          h('summary', null, '工具用量排行 · 估算 Token'),
          ...tools.map((item) => h('div', { className: 'ta-usage-line', key: item.tool },
            h('code', null, item.tool), h('span', null, formatCount(item.chargedCalls) + ' 次 · ' + formatCount(item.chargedTokens))
          ))
        ) : null,
        provider?.turns ? h('details', { className: 'ta-usage-group' },
          h('summary', null, '模型实报 · ' + formatCount(provider.turns) + ' 轮 · ' + formatCount(provider.tokens) + ' Token'),
          ...provider.byModel.map((row) => h('div', { className: 'ta-usage-line', key: row.model },
            h('code', null, row.model), h('span', null, formatCount(row.actualTokens))
          )),
          h('p', { className: 'ta-card-desc' }, '取账本最近 500 条样本中的可见轮次，列出用量最高的 5 个模型。整轮用量与工具估算不相加。')
        ) : h('p', { className: 'ta-card-desc' }, provider ? '暂无模型实报样本。' : '模型用量账本暂不可用。')
      );
    }

    function PolicyImpact({ impact }) {
      if (!impact) return null;
      const labels = { allow: '放行', ask: '需审批', deny: '拒绝' };
      const compared = impact.sampled - impact.skipped;
      return h('section', { className: 'ta-impact', 'aria-label': '历史调用回放', role: 'status' },
        h('div', { className: 'ta-usage-line' },
          h('strong', null, '历史调用回放'),
          h('span', null, '已对比 ' + compared + ' 条 · 跳过 ' + impact.skipped + ' 条')
        ),
        compared ? h('div', { className: 'ta-chips' },
          h(Badge, { tone: impact.allow ? 'amber' : 'gray' }, '转为放行 ' + impact.allow),
          h(Badge, { tone: impact.ask ? 'blue' : 'gray' }, '转为审批 ' + impact.ask),
          h(Badge, { tone: impact.deny ? 'red' : 'gray' }, '转为拒绝 ' + impact.deny),
          h(Badge, { tone: 'gray' }, '不变 ' + impact.unchanged)
        ) : h('p', { className: 'ta-detail-text' }, '没有足够的可回放记录，无法判断影响。'),
        ...impact.examples.map((item, index) => h('div', { className: 'ta-usage-line', key: index },
          h('code', null, '#' + item.seq + ' ' + item.tool),
          h('span', null, labels[item.from] + ' → ' + labels[item.to])
        )),
        h('p', { className: 'ta-card-desc' }, '用最近 100 次可见调用的意图对比当前与目标策略。跳过信息不足、参数拦截和外部限制；不模拟实时账本或实际执行。')
      );
    }

    function RuleBanner() {
      const steps = [
        { num: '01', tone: 'teal', title: '本轮可见清单', text: '先看工具是否在本轮可见清单内。常用工具只跳过任务意图判断，仍受会话可见范围与来源约束。' },
        { num: '02', tone: 'amber', title: '显式拒绝与审批', text: '命中显式拒绝规则就拦截；需要你批准的操作，先征得同意才放行。' },
        { num: '03', tone: 'blue', title: '参数、预算与额度', text: '检查参数守卫是否通过，以及本轮预算、整个会话的剩余额度是否足够。' },
        { num: '04', tone: 'green', title: '执行前最终校验', text: '真正执行时，再做一次能力校验与最终放行检查。' }
      ];
      return h('section', {
        className: 'ta-card ta-rule-banner',
        'aria-labelledby': 'ta-rule-title'
      },
        h('div', { className: 'ta-rule-lead' },
          h('span', { className: 'ta-rule-tag' }, h(Icon, { name: 'shieldCheck', size: 12 }), '使用前须知'),
          h('h2', { id: 'ta-rule-title', className: 'ta-rule-title' }, '插件启用，不等于模型可以随意调用'),
          h('p', { className: 'ta-rule-desc' },
            '启用只代表工具完成注册。',
            h('strong', null, 'AI 只能在当前会话开放的范围内选择工具，第三方插件的工具不会因插件启用就自动可用。')
          )
        ),
        h('div', { className: 'ta-rule-common' },
          h('div', { className: 'ta-rule-common-head' },
            h('span', { className: 'ta-rule-common-icon' }, h(Icon, { name: 'unlock', size: 14 })),
            h('h3', { className: 'ta-rule-common-title' }, '常用工具是否还需授权？'),
            h('span', { className: 'ta-rule-common-verdict' }, '默认放行，仍需守规则')
          ),
          h('p', { className: 'ta-rule-common-text' },
            '常用工具默认放行，',
            h('strong', null, '只跳过“先猜中任务意图”这一步'),
            '。显式拒绝优先；',
            h('strong', null, '高风险操作仍需你批准'),
            '。参数守卫、本轮预算、会话额度和当前可见清单继续生效。'
          )
        ),
        h('div', { className: 'ta-rule-checks' },
          h('div', { className: 'ta-rule-checks-head' },
            h('span', { className: 'ta-rule-checks-title' }, '一次调用，四步判断'),
            h('span', { className: 'ta-rule-checks-note' }, '从可见范围到最终放行，按顺序检查')
          ),
          h('ol', { className: 'ta-rule-points' },
            ...steps.map((step) => h('li', { className: 'ta-rule-point ' + toneClass(step.tone), key: step.num },
              h('span', { className: 'ta-rule-step', 'aria-hidden': true }, step.num),
              h('div', { className: 'ta-rule-point-copy' },
                h('strong', null, step.title),
                h('p', null, step.text)
              )
            ))
          )
        )
      );
    }

    function Overview({ snapshot, session, sessions, onSelectSession, onOpenExplore, onOpenSimulate, onOpenAudit, now, sessionTitles }) {
      const recentRaw = snapshot.audit.slice(0, 12);
      const recentMap = new Map();
      for (const entry of recentRaw) {
        const key = [entry.event || '', entry.tool || '', entry.decision || '', auditSummary(entry)].join('\0');
        if (!recentMap.has(key)) recentMap.set(key, { entry, count: 1 });
        else recentMap.get(key).count += 1;
      }
      const recent = [...recentMap.values()].slice(0, 4);
      const selectedKey = recentRaw.length ? auditKey(recentRaw[0]) : null;
      const gridRef = useRef(null);
      const recentStats = { allow: 0, ask: 0, deny: 0 };
      for (const entry of recentRaw) {
        if (entry.decision === 'allow' || entry.decision === 'ok') recentStats.allow += 1;
        else if (entry.decision === 'ask') recentStats.ask += 1;
        else if (entry.decision === 'deny' || entry.decision === 'error') recentStats.deny += 1;
      }
      const recentTotal = Math.max(1, recentStats.allow + recentStats.ask + recentStats.deny);

      useLayoutEffect(() => {
        const grid = gridRef.current;
        if (!grid) return undefined;
        const syncOverviewLayout = () => {
          const left = grid.children[0];
          const right = grid.children[1];
          const recentCard = left && left.querySelector('.ta-recent-card');
          const sessionsCard = left && left.querySelector('.ta-sessions-card');
          if (!recentCard || !sessionsCard || !right) return;
          const stacked = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length < 2;
          recentCard.style.height = '';
          if (stacked) {
            sessionsCard.style.height = '';
            return;
          }
          const gap = 16;
          const target = Math.round(right.getBoundingClientRect().height - recentCard.getBoundingClientRect().height - gap);
          sessionsCard.style.height = Math.max(360, target) + 'px';
        };
        syncOverviewLayout();
        const observer = new ResizeObserver(syncOverviewLayout);
        observer.observe(grid);
        if (grid.children[0]) observer.observe(grid.children[0]);
        if (grid.children[1]) observer.observe(grid.children[1]);
        return () => observer.disconnect();
      }, [recent.length, recentRaw.length, sessions.length, session && session.id]);

      return h('div', { className: 'ta-view ta-anim' },
        h(RuleBanner),
        h(StatCards, { snapshot }),
        h('div', { className: 'ta-overview-grid', ref: gridRef },
          h('div', { className: 'ta-column' },
            h(SessionsCard, { sessions, selected: session, onSelect: onSelectSession, now, sessionTitles }),
            h('section', { className: 'ta-card ta-recent-card' },
              h('div', { className: 'ta-card-head' },
                h('div', null,
                  h('p', { className: 'ta-overline' }, 'Recent decisions'),
                  h('h2', { className: 'ta-card-title' }, '最近调用')
                ),
                h('button', { type: 'button', className: 'ta-head-link', onClick: () => onOpenAudit(recentRaw.length ? selectedKey : null) }, '全部记录', h(Icon, { name: 'arrowRight', size: 12 }))
              ),
              recentRaw.length
                ? h(Fragment, null,
                    h('div', { className: 'ta-recent-summary' },
                      h('div', { className: 'ta-recent-stat ta-accent-green' },
                        h('small', null, h('i', { 'aria-hidden': 'true' }), '放行'),
                        h('b', null, formatCount(recentStats.allow))
                      ),
                      h('div', { className: 'ta-recent-stat ta-accent-amber' },
                        h('small', null, h('i', { 'aria-hidden': 'true' }), '待批准'),
                        h('b', null, formatCount(recentStats.ask))
                      ),
                      h('div', { className: 'ta-recent-stat ta-accent-red' },
                        h('small', null, h('i', { 'aria-hidden': 'true' }), '拦截'),
                        h('b', null, formatCount(recentStats.deny))
                      )
                    ),
                    h('div', {
                      className: 'ta-recent-bar',
                      role: 'img',
                      'aria-label': '放行 ' + recentStats.allow + '，待批准 ' + recentStats.ask + '，拦截 ' + recentStats.deny
                    },
                      recentStats.allow ? h('span', { style: { width: (recentStats.allow / recentTotal * 100) + '%', background: 'var(--ta-green)' } }) : null,
                      recentStats.ask ? h('span', { style: { width: (recentStats.ask / recentTotal * 100) + '%', background: 'var(--ta-amber)' } }) : null,
                      recentStats.deny ? h('span', { style: { width: (recentStats.deny / recentTotal * 100) + '%', background: 'var(--ta-red)' } }) : null
                    ),
                    h('div', { className: 'ta-recent-board', role: 'list', 'aria-label': '最近调用图谱' },
                      ...recent.map(({ entry, count }) => {
                        const meta = eventMeta(entry);
                        const decision = decisionMeta(entry.decision);
                        const owner = entry.tool ? ownerOf(entry) : null;
                        return h('button', {
                          type: 'button',
                          role: 'listitem',
                          key: auditKey(entry),
                          className: 'ta-recent-tile ' + toneClass(meta.tone),
                          title: '查看审计详情',
                          onClick: () => onOpenAudit(auditKey(entry))
                        },
                          h('div', { className: 'ta-recent-tile-top' },
                            h('div', { className: 'ta-recent-tile-name' },
                              h('code', { title: entry.tool || meta.label }, entry.tool || meta.label),
                              h('small', null, meta.label + (count > 1 ? ' · 最近重复 ' + count + ' 次' : ''))
                            ),
                            decision ? h(Badge, { tone: decision.tone }, decision.label) : h(Badge, { tone: meta.tone }, meta.label)
                          ),
                          h('div', { className: 'ta-recent-tile-sum', title: auditSummary(entry) }, auditSummary(entry)),
                          h('div', { className: 'ta-recent-tile-foot' },
                            h('span', null, owner ? owner.sourceLabel + ' · ' + owner.pluginLabel : '系统事件'),
                            h('time', { dateTime: entry.ts || undefined, title: formatDateTime(entry.ts) }, formatClock(entry.ts, now))
                          )
                        );
                      })
                    )
                  )
                : h('div', { className: 'ta-empty ta-empty-compact' },
                  h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'fileText', size: 17 })),
                  h('strong', null, '还没有调用记录'),
                  h('span', null, 'AI 尝试使用工具后，这里会写明调用了谁、结果如何以及原因。')
                  )
            )
          ),
          h('div', { className: 'ta-column' },
            h(FocusCard, { session, sessions, onExplore: onOpenExplore, onSimulate: onOpenSimulate, now, sessionTitles }),
            h(UsageBudgetCard, { usage: snapshot.usage, periodBudget: snapshot.periodBudget }),
            h(PolicyCard, { config: snapshot.config }),
            h(SourceCard, { distribution: snapshot.stats.sourceDistribution, total: snapshot.stats.tools })
          )
        )
      );
    }

    const TOOL_STATUS = {
      allow: { label: '可直接用', tone: 'green' },
      ask: { label: '需批准', tone: 'amber' },
      deny: { label: '未放行', tone: 'red' },
      pattern: { label: '批量规则', tone: 'violet' },
      unscoped: { label: '待会话', tone: 'gray' }
    };

    function deriveToolStatus(tool, session, config, allowedSet) {
      if (tool.pattern) return 'pattern';
      if (!session) return 'unscoped';
      if (!allowedSet.has(tool.name)) return 'deny';
      const needsApproval = tool.requiresApproval === true || (tool.risk === 'high' && !tool.proposalExempt);
      if (needsApproval) return config?.approvalMode === 'ask' ? 'ask' : 'deny';
      return 'allow';
    }

    function ExploreView({ snapshot, session, sessions, onSelectSession, now, sessionTitles }) {
      const [query, setQuery] = useState('');
      const [status, setStatus] = useState('all');
      const [source, setSource] = useState('all');
      const [picked, setPicked] = useState('');
      const [sessionListOpen, setSessionListOpen] = useState(false);
      const [sessionListQuery, setSessionListQuery] = useState('');
      const sessionListRef = useRef(null);
      const sessionMoreRef = useRef(null);
      const SESSION_PREVIEW_LIMIT = 3;
      const tools = snapshot.tools || [];
      const allowedSet = useMemo(() => new Set(session?.allowedTools || []), [session]);
      const needle = query.trim().toLowerCase();
      const scenarioOf = (item) => item.scenario || '默认场景';
      const shownSessionId = sessions.some((item) => session && item.id === session.id)
        ? session.id
        : (sessions[0] ? sessions[0].id : '');
      const previewSessions = useMemo(() => {
        if (sessions.length <= SESSION_PREVIEW_LIMIT) return sessions;
        const recent = sessions.slice(0, SESSION_PREVIEW_LIMIT);
        if (!shownSessionId || recent.some((item) => item.id === shownSessionId)) return recent;
        const selected = sessions.find((item) => item.id === shownSessionId);
        if (!selected) return recent;
        return [selected, ...recent.filter((item) => item.id !== selected.id)].slice(0, SESSION_PREVIEW_LIMIT);
      }, [sessions, shownSessionId]);
      const sessionListNeedle = sessionListQuery.trim().toLowerCase();
      const listedSessions = useMemo(() => {
        if (!sessionListNeedle) return sessions;
        return sessions.filter((item) => {
          const title = sessionTitleOf(item.id, sessionTitles);
          const tags = Array.isArray(item.intentTags) ? item.intentTags.map(intentLabel).filter(Boolean).join(' ') : '';
          return [title, scenarioOf(item), tags].join(' ').toLowerCase().includes(sessionListNeedle);
        });
      }, [sessions, sessionListNeedle, sessionTitles]);
      const closeSessionList = () => {
        setSessionListOpen(false);
        setSessionListQuery('');
      };
      useEffect(() => {
        if (sessions.length <= SESSION_PREVIEW_LIMIT) closeSessionList();
      }, [sessions.length]);
      useEffect(() => {
        if (!sessionListOpen) return undefined;
        const onKey = (event) => {
          if (event.key === 'Escape') closeSessionList();
        };
        const onPointer = (event) => {
          const target = event.target;
          if (sessionListRef.current && sessionListRef.current.contains(target)) return;
          if (sessionMoreRef.current && sessionMoreRef.current.contains(target)) return;
          closeSessionList();
        };
        document.addEventListener('keydown', onKey);
        document.addEventListener('mousedown', onPointer);
        return () => {
          document.removeEventListener('keydown', onKey);
          document.removeEventListener('mousedown', onPointer);
        };
      }, [sessionListOpen]);

      const searchMatched = useMemo(() => tools.filter((tool) => {
        if (!needle) return true;
        const owner = ownerOf(tool);
        const haystack = [
          tool.name, tool.group, tool.plugin, owner.pluginLabel, owner.sourceLabel, owner.sourceDescription,
          tool.baseline ? '常用工具 默认通过任务匹配' : '',
          ...(tool.requiresIntent || []), ...(tool.requiresIntent || []).map(intentLabel)
        ].join(' ').toLowerCase();
        return haystack.includes(needle);
      }), [tools, needle]);

      const counts = useMemo(() => {
        const result = { all: searchMatched.length, high: 0, allow: 0, ask: 0, deny: 0 };
        for (const tool of searchMatched) {
          if (tool.risk === 'high' || tool.requiresApproval) result.high += 1;
          const key = deriveToolStatus(tool, session, snapshot.config, allowedSet);
          if (key === 'allow' || key === 'ask' || key === 'deny') result[key] += 1;
        }
        return result;
      }, [searchMatched, session, snapshot.config, allowedSet]);

      const sourceCounts = useMemo(() => {
        const result = { all: searchMatched.length };
        for (const sourceKey of SOURCE_KEYS) result[sourceKey] = 0;
        for (const tool of searchMatched) result[ownerOf(tool).source] += 1;
        return result;
      }, [searchMatched]);

      const sourceFilters = [
        { id: 'all', label: '全部来源', count: sourceCounts.all, tone: 'teal' },
        ...SOURCE_KEYS.filter((key) => sourceCounts[key] > 0 || source === key).map((key) => ({
          id: key, label: SOURCE_META[key].filterLabel || SOURCE_META[key].label, count: sourceCounts[key] || 0, tone: SOURCE_META[key].tone
        }))
      ];

      const filters = [
        { id: 'all', label: '全部工具', count: counts.all, tone: 'teal' },
        ...(session ? [
          { id: 'allow', label: '可直接用', count: counts.allow, tone: 'green' },
          { id: 'ask', label: '需批准', count: counts.ask, tone: 'amber' },
          { id: 'deny', label: '未放行', count: counts.deny, tone: 'red' }
        ] : []),
        { id: 'high', label: '高风险或需审批', count: counts.high, tone: 'amber' }
      ];

      const filtered = useMemo(() => {
        let list = searchMatched;
        if (status === 'high') list = list.filter((tool) => tool.risk === 'high' || tool.requiresApproval);
        else if (status !== 'all') list = list.filter((tool) => deriveToolStatus(tool, session, snapshot.config, allowedSet) === status);
        if (source !== 'all') list = list.filter((tool) => ownerOf(tool).source === source);
        return list;
      }, [searchMatched, status, source, session, snapshot.config, allowedSet]);

      const selectedTool = filtered.find((tool) => tool.name === picked) || filtered[0] || null;

      const viewStats = useMemo(() => {
        const result = { allow: 0, ask: 0, deny: 0, pattern: 0, unscoped: 0 };
        const sources = { builtin: 0, context: 0, memory: 0, extension: 0, unknown: 0 };
        for (const tool of filtered) {
          const key = deriveToolStatus(tool, session, snapshot.config, allowedSet);
          if (result[key] != null) result[key] += 1;
          sources[ownerOf(tool).source] += 1;
        }
        return { status: result, sources };
      }, [filtered, session, snapshot.config, allowedSet]);

      const pluginGroups = useMemo(() => {
        const map = new Map();
        for (const tool of filtered) {
          const owner = ownerOf(tool);
          const key = owner.source + '::' + owner.plugin;
          if (!map.has(key)) {
            map.set(key, {
              key,
              source: owner.source,
              plugin: owner.plugin,
              pluginLabel: owner.pluginLabel,
              sourceLabel: owner.sourceLabel,
              tools: []
            });
          }
          map.get(key).tools.push(tool);
        }
        return [...map.values()];
      }, [filtered]);

      const statusTone = {
        allow: 'var(--ta-green)',
        ask: 'var(--ta-amber)',
        deny: 'var(--ta-red)',
        pattern: 'var(--ta-violet)',
        unscoped: '#93a8ae'
      };

      function donutBackground(parts) {
        const total = parts.reduce((sum, part) => sum + part.count, 0);
        if (!total) return 'conic-gradient(var(--ta-border) 0 100%)';
        let acc = 0;
        const stops = [];
        for (const part of parts) {
          if (!part.count) continue;
          const start = acc / total * 100;
          acc += part.count;
          stops.push(part.color + ' ' + start + '% ' + (acc / total * 100) + '%');
        }
        return 'conic-gradient(' + stops.join(',') + ')';
      }

      return h('div', { className: 'ta-view ta-anim' },
        h('section', { className: 'ta-card' },
          h('div', { className: 'ta-card-head' },
            h('div', null,
              h('p', { className: 'ta-overline' }, 'Session lens'),
              h('h2', { className: 'ta-card-title' }, '选择要观察的会话')
            ),
            h('div', { className: 'ta-session-head-side' },
              sessions.length > SESSION_PREVIEW_LIMIT ? h('button', {
                ref: sessionMoreRef,
                type: 'button',
                className: 'ta-session-more',
                'aria-expanded': sessionListOpen ? 'true' : 'false',
                'aria-haspopup': 'dialog',
                onClick: () => {
                  if (sessionListOpen) closeSessionList();
                  else setSessionListOpen(true);
                }
              }, '查看更多') : null,
              session ? h('span', { className: 'ta-chip ta-accent-teal' }, '可用 ' + session.allowedCount + ' / ' + session.offeredCount + ' 个工具') : null
            )
          ),
          h('div', { className: 'ta-session-picker' },
            sessionListOpen ? h('div', {
              ref: sessionListRef,
              className: 'ta-session-list-panel',
              role: 'dialog',
              'aria-label': '全部会话'
            },
              h('div', { className: 'ta-session-list-head' },
                h('span', { className: 'ta-session-list-title' }, '全部会话 · ' + formatCount(sessions.length)),
                h('button', { type: 'button', className: 'ta-head-link', onClick: closeSessionList }, '关闭')
              ),
              h('input', {
                className: 'ta-session-list-search',
                type: 'search',
                value: sessionListQuery,
                maxLength: 80,
                placeholder: '搜索会话标题或任务',
                'aria-label': '搜索会话',
                onChange: (event) => setSessionListQuery(event.target.value)
              }),
              listedSessions.length ? h('div', { className: 'ta-session-list', role: 'listbox', 'aria-label': '全部会话' },
                ...listedSessions.map((item) => {
                  const title = sessionTitleOf(item.id, sessionTitles);
                  const active = item.id === shownSessionId;
                  const tags = Array.isArray(item.intentTags) ? item.intentTags : [];
                  return h('button', {
                    key: item.id,
                    type: 'button',
                    role: 'option',
                    'aria-selected': active ? 'true' : 'false',
                    className: 'ta-session-list-item',
                    title: '查看会话 ' + title,
                    onClick: () => {
                      onSelectSession(item.id);
                      closeSessionList();
                    }
                  },
                    h('span', { className: 'ta-session-list-item-top' },
                      h('span', { className: 'ta-session-title', title }, title),
                      h('span', { className: 'ta-chip ta-chip-tiny ta-accent-blue' }, scenarioOf(item))
                    ),
                    h('span', { className: 'ta-session-list-item-goal' },
                      tags.length
                        ? tags.slice(0, 4).map((tag) => intentLabel(tag)).filter(Boolean).join(' · ')
                        : '还在判断这个会话要做什么'
                    ),
                    h('span', { className: 'ta-session-list-item-foot' },
                      h('span', null, '可用 ', h('b', null, formatCount(item.allowedCount)), ' / ' + formatCount(item.offeredCount) + ' 个工具'),
                      h('span', { className: 'ta-session-option-time' }, timeAgo(item.lastActivityAt, now))
                    )
                  );
                })
              ) : h('div', { className: 'ta-session-list-empty' }, '没有匹配的会话')
            ) : null,
            previewSessions.length ? h('div', {
              className: 'ta-session-options',
              role: 'listbox',
              'aria-label': '选择要观察的会话'
            },
              ...previewSessions.map((item) => {
                const title = sessionTitleOf(item.id, sessionTitles);
                const active = item.id === shownSessionId;
                const tags = Array.isArray(item.intentTags) ? item.intentTags : [];
                return h('button', {
                  key: item.id, type: 'button', role: 'option', 'aria-selected': active ? 'true' : 'false',
                  className: 'ta-session-option',
                  title: '查看会话 ' + title,
                  onClick: () => onSelectSession(item.id)
                },
                  h('span', { className: 'ta-session-option-top' },
                    h('span', { className: 'ta-session-title', title }, title),
                    h('span', { className: 'ta-chip ta-chip-tiny ta-accent-blue' }, scenarioOf(item))
                  ),
                  h('span', { className: 'ta-session-option-goal' },
                    tags.length
                      ? tags.slice(0, 4).map((tag) => intentLabel(tag)).filter(Boolean).join(' · ')
                      : '还在判断这个会话要做什么'
                  ),
                  h('span', { className: 'ta-session-option-foot' },
                    h('span', null, '可用 ', h('b', null, formatCount(item.allowedCount)), ' / ' + formatCount(item.offeredCount) + ' 个工具'),
                    item.isRestricted ? h('span', null, '范围受限') : null,
                    h('span', { className: 'ta-session-option-time' }, timeAgo(item.lastActivityAt, now)),
                    active ? h('span', { className: 'ta-session-option-check' }, '正在查看') : null
                  )
                );
              })
            ) : h('div', { className: 'ta-empty', style: { minHeight: '96px' } },
              h('strong', null, '当前没有活跃会话'),
              h('span', null, '等 AI 开始工作后再回来看看。')
            )
          ),
          session ? h('div', { className: 'ta-context-panel' },
            h(SessionFacts, { session, columns: true }),
            h(TaskInsights, { session }),
            session.lastDeny ? h('div', { style: { marginTop: '13px' } }, h(DenyNote, { deny: session.lastDeny })) : null
          ) : h('div', { className: 'ta-empty', style: { marginTop: '14px' } },
            h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'layers', size: 20 })),
            h('strong', null, '当前没有可以查看的会话'),
            h('span', null, '下面仍会显示所有工具。AI 开始工作后，这里会按“可直接用 / 需批准 / 未放行”显示实时情况。')
          )
        ),
        h('section', { className: 'ta-card' },
          h('div', { className: 'ta-card-head' },
            h('div', null,
              h('p', { className: 'ta-overline' }, 'Tool catalog'),
              h('h2', { className: 'ta-card-title' }, '工具有哪些，谁能用'),
              h('p', { className: 'ta-card-desc' }, '每个工具都标明了来自哪个插件。常用工具默认通过任务匹配；其他插件的工具要符合当前对话；高风险操作仍需你批准。')
            ),
            h('span', { className: 'ta-count', title: '目录总数' }, formatCount(tools.length))
          ),
          h('div', { className: 'ta-toolbar' },
            h('label', { className: 'ta-search' },
              h(Icon, { name: 'search', size: 15 }),
              h('input', {
                type: 'search',
                value: query,
                maxLength: 120,
                placeholder: '搜索工具名、插件名或它能做什么，例如“联网搜索”…',
                'aria-label': '搜索工具',
                onChange: (event) => setQuery(event.target.value)
              })
            ),
            h('span', { className: 'ta-toolbar-note' }, '先看图谱分布，再点选色块查看完整信息。')
          ),
          h('div', { className: 'ta-lens-board' },
            h('div', { className: 'ta-lens-group' },
              h('span', { className: 'ta-lens-label' }, '使用情况'),
              h('div', { className: 'ta-lens-tiles', role: 'group', 'aria-label': '按当前能否使用筛选' },
                ...filters.map((filter) => h('button', {
                  type: 'button',
                  key: filter.id,
                  className: 'ta-lens-tile ' + toneClass(filter.tone),
                  'aria-pressed': status === filter.id ? 'true' : 'false',
                  onClick: () => setStatus(filter.id)
                }, h('i', { 'aria-hidden': 'true' }), h('b', null, formatCount(filter.count)), h('span', null, filter.label)))
              )
            ),
            h('div', { className: 'ta-lens-group' },
              h('span', { className: 'ta-lens-label' }, '工具来源'),
              h('div', { className: 'ta-lens-tiles', role: 'group', 'aria-label': '按工具来自哪个插件筛选' },
                ...sourceFilters.map((filter) => h('button', {
                  type: 'button',
                  key: filter.id,
                  className: 'ta-lens-tile ' + toneClass(filter.tone),
                  'aria-pressed': source === filter.id ? 'true' : 'false',
                  onClick: () => setSource(filter.id)
                }, h('i', { 'aria-hidden': 'true' }), h('b', null, formatCount(filter.count)), h('span', null, filter.label)))
              )
            )
          ),
          filtered.length ? h(Fragment, null,
            h('div', { className: 'ta-tool-map', role: 'region', 'aria-label': '工具图谱' },
              h('div', { className: 'ta-tool-map-main' },
                h('div', { className: 'ta-tool-charts' },
                  h('div', { className: 'ta-tool-donut-wrap' },
                    h('div', {
                      className: 'ta-tool-donut',
                      role: 'img',
                      'aria-label': ['allow', 'ask', 'deny', 'pattern', 'unscoped']
                        .filter((key) => viewStats.status[key])
                        .map((key) => TOOL_STATUS[key].label + ' ' + viewStats.status[key] + ' 个')
                        .join('，') || '暂无状态分布',
                      style: {
                        background: donutBackground(['allow', 'ask', 'deny', 'pattern', 'unscoped'].map((key) => ({
                          count: viewStats.status[key],
                          color: statusTone[key]
                        })))
                      }
                    },
                      h('div', { className: 'ta-tool-donut-hole' },
                        h('b', null, formatCount(filtered.length)),
                        h('small', null, '个工具')
                      )
                    ),
                    h('div', { className: 'ta-tool-status-pills' },
                      ...['allow', 'ask', 'deny', 'pattern', 'unscoped']
                        .filter((key) => viewStats.status[key] || (session && (key === 'allow' || key === 'ask' || key === 'deny')))
                        .map((key) => h('div', { className: 'ta-tool-status-pill', key, style: { '--accent': statusTone[key] } },
                          h('span', null, h('i', { 'aria-hidden': 'true' }), TOOL_STATUS[key].label),
                          h('b', null, formatCount(viewStats.status[key]))
                        ))
                    )
                  ),
                  h('div', { className: 'ta-tool-chart-side' },
                    h('div', {
                      className: 'ta-risk-bar',
                      role: 'img',
                      'aria-label': SOURCE_KEYS.map((key) => SOURCE_META[key].label + ' ' + (viewStats.sources[key] || 0) + ' 项').join('，')
                    },
                      ...SOURCE_KEYS.map((key) => {
                        const count = viewStats.sources[key] || 0;
                        return count ? h('span', {
                          key,
                          style: { width: (count / Math.max(1, filtered.length) * 100) + '%', background: SOURCE_META[key].color },
                          title: SOURCE_META[key].label + ' · ' + count + ' 项'
                        }) : null;
                      })
                    ),
                    h('div', { className: 'ta-tool-source-legend' },
                      ...SOURCE_KEYS.filter((key) => viewStats.sources[key]).map((key) => h('span', {
                        key,
                        style: { '--accent': SOURCE_META[key].color }
                      }, h('i', { 'aria-hidden': 'true' }), SOURCE_META[key].label, ' ', formatCount(viewStats.sources[key])))
                    )
                  )
                ),
                h('div', { className: 'ta-tool-islands' },
                  ...pluginGroups.map((group) => {
                    const meta = SOURCE_META[group.source] || SOURCE_META.unknown;
                    const groupCounts = { allow: 0, ask: 0, deny: 0, pattern: 0, unscoped: 0 };
                    for (const tool of group.tools) {
                      const key = deriveToolStatus(tool, session, snapshot.config, allowedSet);
                      if (groupCounts[key] != null) groupCounts[key] += 1;
                    }
                    return h('section', {
                      className: 'ta-tool-island ' + toneClass(meta.tone),
                      key: group.key
                    },
                      h('div', { className: 'ta-tool-island-head' },
                        h('div', { className: 'ta-tool-island-copy' },
                          h('strong', { title: group.pluginLabel }, group.pluginLabel),
                          h('small', null, group.sourceLabel + (group.plugin !== 'unknown' ? ' · ' + group.plugin : ''))
                        ),
                        h('span', { className: 'ta-tool-island-count' }, formatCount(group.tools.length) + ' 个')
                      ),
                      h('div', { className: 'ta-tool-island-bar', 'aria-hidden': 'true' },
                        ...['allow', 'ask', 'deny', 'pattern', 'unscoped'].map((key) => groupCounts[key]
                          ? h('span', {
                            key,
                            style: { width: (groupCounts[key] / group.tools.length * 100) + '%', background: statusTone[key] }
                          })
                          : null)
                      ),
                      h('div', { className: 'ta-tool-nodes' },
                        ...group.tools.map((tool, toolIndex) => {
                          const key = deriveToolStatus(tool, session, snapshot.config, allowedSet);
                          const stateMeta = TOOL_STATUS[key];
                          const active = selectedTool && selectedTool.name === tool.name;
                          return h('button', {
                            type: 'button',
                            key: tool.name || group.key + '-' + toolIndex,
                            className: 'ta-tool-node is-' + key,
                            'aria-pressed': active ? 'true' : 'false',
                            title: tool.name + ' · ' + stateMeta.label,
                            onClick: () => setPicked(tool.name)
                          },
                            h('i', { 'aria-hidden': 'true' }),
                            h('code', null, tool.name),
                            tool.baseline ? h('em', null, '常用') : null
                          );
                        })
                      )
                    );
                  })
                )
              ),
              h('aside', { className: 'ta-tool-inspect', 'aria-live': 'polite' },
                selectedTool ? (() => {
                  const key = deriveToolStatus(selectedTool, session, snapshot.config, allowedSet);
                  const stateMeta = TOOL_STATUS[key];
                  const riskMeta = RISK[selectedTool.risk] || { label: selectedTool.risk || '未知', tone: 'gray' };
                  const required = Array.isArray(selectedTool.requiresIntent) ? selectedTool.requiresIntent : [];
                  const needReady = selectedTool.baseline && !(selectedTool.requiresApproval === true || selectedTool.risk === 'high');
                  const owner = ownerOf(selectedTool);
                  return h(Fragment, null,
                    h('p', { className: 'ta-tool-inspect-kicker' }, '当前选中'),
                    h('div', { className: 'ta-tool-inspect-name' },
                      h('code', { title: selectedTool.name }, selectedTool.name),
                      selectedTool.baseline ? h(Badge, { tone: 'teal' }, '常用工具') : null,
                      h(Badge, { tone: stateMeta.tone }, stateMeta.label)
                    ),
                    h(OwnerLine, { item: selectedTool, className: 'ta-tool-owner' }),
                    h('div', { className: 'ta-tool-inspect-grid' },
                      h('div', { className: 'ta-tool-inspect-item' },
                        h('small', null, '来源'),
                        h('b', null, owner.sourceLabel)
                      ),
                      h('div', { className: 'ta-tool-inspect-item' },
                        h('small', null, '插件'),
                        h('b', { title: owner.plugin }, owner.pluginLabel)
                      ),
                      h('div', { className: 'ta-tool-inspect-item' },
                        h('small', null, '风险'),
                        h('b', null, riskMeta.label)
                      ),
                      h('div', { className: 'ta-tool-inspect-item' },
                        h('small', null, '成本'),
                        h('b', null, '成本' + (COST[selectedTool.cost] || selectedTool.cost || '未知'))
                      ),
                      h('div', { className: 'ta-tool-inspect-item' },
                        h('small', null, '审批'),
                        h('b', null, selectedTool.requiresApproval ? '需审批' : '无需审批')
                      ),
                      h('div', { className: 'ta-tool-inspect-item' },
                        h('small', null, '单次预估'),
                        h('b', null, formatCount(selectedTool.estimatedTokens) + ' tokens')
                      )
                    ),
                    selectedTool.baseline
                      ? h('p', { className: 'ta-tool-inspect-need' + (needReady ? ' is-ready' : '') },
                          selectedTool.requiresApproval === true || selectedTool.risk === 'high' ? '常用工具，但仍需审批' : '常用工具，默认通过任务匹配')
                      : required.length ? h('div', { className: 'ta-tool-intents' },
                          ...required.map((tag, index) => h('span', { className: 'ta-intent-chip', title: tag, key: tag + ':' + index }, intentLabel(tag)))
                        ) : h('p', { className: 'ta-tool-inspect-need' }, '需明确授权')
                  );
                })() : h('div', { className: 'ta-empty' },
                  h('strong', null, '点选一个工具'),
                  h('span', null, '图谱里的色块会在这里展开完整信息。')
                )
              )
            ),
            h('div', { className: 'ta-tool-map-note' }, '共 ' + formatCount(filtered.length) + ' 个工具，按插件聚成色块图谱')
          ) : h('div', { className: 'ta-empty', style: { marginTop: '4px' } },
            h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'search', size: 20 })),
            h('strong', null, needle ? '没有匹配的工具' : '这个筛选下没有工具'),
            h('span', null, needle ? '换一个关键词，或把筛选切回“全部工具”。' : '调整筛选条件，查看目录里的其他工具。'),
            needle || status !== 'all' || source !== 'all' ? h('button', { type: 'button', className: 'ta-btn', style: { marginTop: '5px' }, onClick: () => { setQuery(''); setStatus('all'); setSource('all'); } }, '清除筛选') : null
          )
        )
      );
    }

    const SIM_EXAMPLES = [
      { title: '修复代码', text: '帮我修复这个登录接口的空指针问题，并运行测试验证。' },
      { title: '仅做解释', text: '只解释这段代码的作用，不要修改任何文件，也不要运行命令。' },
      { title: '定时任务', text: '每个工作日早上九点帮我汇总项目进展并安排发送。' },
      { title: '查资料', text: '请搜索最新文档并整理关键变化，给出链接。' }
    ];

    function SimulationView({ session, sessionTitles }) {
      const [message, setMessage] = useState('');
      const [useContext, setUseContext] = useState(true);
      const [pending, setPending] = useState(false);
      const [error, setError] = useState('');
      const [result, setResult] = useState(null);
      const [decisionFilter, setDecisionFilter] = useState('all');
      const sessionAvailable = Boolean(session && session.id);
      const sessionTitle = sessionAvailable ? sessionTitleOf(session.id, sessionTitles) : '';
      const appliesContext = Boolean(useContext && sessionAvailable);

      const counts = useMemo(() => {
        const next = { allow: 0, ask: 0, deny: 0 };
        for (const decision of result?.decisions || []) {
          if (Object.prototype.hasOwnProperty.call(next, decision.action)) next[decision.action] += 1;
        }
        return next;
      }, [result]);

      const shownDecisions = useMemo(() => {
        const decisions = result?.decisions || [];
        return decisionFilter === 'all' ? decisions : decisions.filter((decision) => decision.action === decisionFilter);
      }, [result, decisionFilter]);

      const runSimulation = useCallback(async () => {
        const input = message.trim();
        if (!input) {
          setError('请先输入要推演的用户请求。');
          return;
        }
        if (input.length > MAX_SIM) {
          setError('推演文本不能超过 ' + MAX_SIM + ' 个字符。');
          return;
        }
        if (pending) return;
        setPending(true);
        setError('');
        try {
          const data = await apiRequest('/simulate', {
            method: 'POST',
            body: JSON.stringify({ message: input, sessionId: appliesContext ? session.id : '' })
          });
          setResult(data);
          setDecisionFilter('all');
        } catch (err) {
          setError(err && err.message ? err.message : '推演失败，请稍后重试。');
        } finally {
          setPending(false);
        }
      }, [message, pending, appliesContext, session]);

      const handleForm = (event) => {
        event.preventDefault();
        runSimulation();
      };

      const handleKeyDown = (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          runSimulation();
        }
      };

      const total = result?.decisions?.length || 0;
      const conditions = Array.isArray(result?.conditions) ? result.conditions : [];
      const filterButtons = [
        { id: 'all', label: '全部', count: total, tone: 'teal' },
        { id: 'allow', label: '可以直接用', count: counts.allow, tone: 'green' },
        { id: 'ask', label: '需要批准', count: counts.ask, tone: 'amber' },
        { id: 'deny', label: '未放行', count: counts.deny, tone: 'red' }
      ];
      const decisionGroups = [
        { key: 'allow', label: '可以直接用', tone: 'green' },
        { key: 'ask', label: '需要批准', tone: 'amber' },
        { key: 'deny', label: '未放行', tone: 'red' }
      ].map((group) => ({
        ...group,
        items: shownDecisions.filter((decision) => decision.action === group.key)
      })).filter((group) => group.items.length);
      const engineText = policyValue(result?.intentEngine, { rule: '按固定规则判断', llm: '由模型辅助判断', llm_fallback: '固定规则为主，模型辅助' }, '—');
      const approvalText = policyValue(result?.approvalMode, { ask: '先询问你', deny: '不能批准就拦截' }, '—');
      const contextTitle = result && result.contextSessionId ? sessionTitleOf(result.contextSessionId, sessionTitles) : '';

      return h('div', { className: 'ta-view ta-anim' },
        h('div', { className: 'ta-sim-grid' },
          h('section', { className: 'ta-card' },
            h('div', { className: 'ta-card-head' },
              h('div', null,
                h('p', { className: 'ta-overline' }, 'Tool policy preview'),
                h('h2', { className: 'ta-card-title' }, '调用预演'),
                h('p', { className: 'ta-card-desc' }, '假设你对 AI 说一句话，看看它会被理解成什么任务、能使用哪些工具、什么情况需要你批准。只做计算，不会真的调用。')
              ),
              h('span', { className: 'ta-sim-mark ' + toneClass('violet') }, h(Icon, { name: 'flask', size: 17 }))
            ),
            h('form', { className: 'ta-sim-form', onSubmit: handleForm },
              h('label', { className: 'ta-text-label', htmlFor: 'ta-sim-message' },
                h('span', null, '假设你对 AI 说…'),
                h('small', null, message.length + ' / ' + MAX_SIM)
              ),
              h('textarea', {
                id: 'ta-sim-message',
                className: 'ta-textarea',
                value: message,
                maxLength: MAX_SIM,
                rows: 6,
                placeholder: '例如：帮我修复登录接口的问题，并运行测试验证。',
                spellCheck: false,
                onChange: (event) => setMessage(event.target.value),
                onKeyDown: handleKeyDown
              }),
              h('div', { className: 'ta-examples' },
                h('span', { className: 'ta-examples-label' }, '试试示例'),
                ...SIM_EXAMPLES.map((example) => h('button', {
                  type: 'button',
                  className: 'ta-example',
                  key: example.title,
                  title: example.text,
                  onClick: () => { setMessage(example.text); setError(''); }
                }, example.title))
              ),
              h('button', {
                type: 'button',
                role: 'switch',
                className: 'ta-switch ' + (appliesContext ? 'ta-switch-on' : ''),
                'aria-checked': appliesContext ? 'true' : 'false',
                disabled: !sessionAvailable,
                onClick: () => setUseContext((value) => !value)
              },
                h('span', { className: 'ta-switch-track' }, h('span', { className: 'ta-switch-knob' })),
                h('span', { className: 'ta-switch-copy' },
                  h('strong', null, '结合当前会话的权限和额度'),
                  h('small', null, sessionAvailable ? sessionTitle + ' · 会复制它的任务、可用工具和剩余额度' : '当前没有可用的活跃会话')
                )
              ),
              error ? h('div', { className: 'ta-inline-error', role: 'alert' }, h(Icon, { name: 'alertCircle', size: 15 }), h('span', null, error)) : null,
              h('div', { className: 'ta-form-actions' },
                h('button', { type: 'submit', className: 'ta-btn ta-btn-primary', disabled: pending || !message.trim() },
                  h(Icon, { name: pending ? 'refresh' : 'play', size: 14, className: pending ? 'ta-spin' : '' }),
                  pending ? '正在计算…' : '开始预演'
                ),
                (message || result) && !pending ? h('button', {
                  type: 'button',
                  className: 'ta-btn ta-btn-quiet',
                  onClick: () => { setMessage(''); setResult(null); setError(''); setDecisionFilter('all'); }
                }, '清空') : null
              ),
              h('div', { className: 'ta-form-hint' }, 'Ctrl / ⌘ + Enter 快速开始 · 只计算会不会放行，不会调用工具，也不会改动任何设置。')
            )
          ),
          pending && !result ? h('section', { className: 'ta-card ta-sim-empty', 'aria-live': 'polite' },
            h('span', { className: 'ta-spinner' }),
            h('h3', null, '正在帮你算一算…'),
            h('p', null, '先判断任务 → 再看看可用的工具和额度 → 得出能否调用的结论')
          ) : result ? h('section', { className: 'ta-card ta-result ta-anim' },
            h('div', { className: 'ta-result-top' },
              h('div', null,
                h('p', { className: 'ta-overline' }, 'Preview result'),
                h('div', { className: 'ta-result-title' },
                  h('h2', null, result.intentTags?.length ? '预演完成 · AI 可能在做 ' + result.intentTags.length + ' 类任务' : '预演完成 · 没有识别出明确任务')
                )
              ),
              h('span', { className: 'ta-count', title: '这次预演中参与判断的工具数量' }, total + ' 个工具')
            ),
            h('div', { className: 'ta-result-meta' },
              h('span', { className: 'ta-meta-pill' }, '任务场景 ', h('code', null, result.scenario || '默认')),
              h('span', { className: 'ta-meta-pill' }, '任务怎么判断 ', h('code', null, engineText)),
              h('span', { className: 'ta-meta-pill' }, '高风险操作 ', h('code', null, approvalText)),
              h('span', { className: 'ta-meta-pill' }, '这一轮最多 ' + formatCount(result.budget?.maxCalls) + ' 次 / ' + compactNumber(result.budget?.maxTokens) + ' tokens'),
              result.llmModeled ? h('span', { className: 'ta-meta-pill' }, '包含模型辅助推演') : null,
              result.contextSessionId ? h('span', { className: 'ta-meta-pill', title: contextTitle }, '借用会话 ', h('span', { className: 'ta-session-title' }, contextTitle)) : h('span', { className: 'ta-meta-pill' }, '只看这句话，不借用会话')
            ),
            h('div', { className: 'ta-focus-section' },
              h('div', { className: 'ta-field-label' },
                h('span', null, 'AI 这次要做什么'),
                result.confidence ? h('em', null, { high: '判断比较确定', medium: '判断有中等把握', low: '判断把握不大' }[result.confidence] || ('把握 ' + result.confidence)) : null
              ),
              h(ChipList, { items: result.intentTags, tone: 'teal', max: 12, empty: '没有识别出明确任务；常用工具仍可使用，其他工具会更谨慎。', labelFor: intentLabel })
            ),
            h('div', { className: 'ta-focus-section ta-result-caps' },
              h('div', { className: 'ta-field-label' },
                h('span', null, '这次可用的权限'),
                h('em', null, (result.capabilitySet?.length || 0) + ' 类能力')
              ),
              h(ChipList, { items: result.capabilitySet, tone: 'violet', max: 16, empty: '只靠日常权限，没有额外开放的能力', labelFor: intentLabel })
            ),
            conditions.length ? h('div', { className: 'ta-result-rule' },
              h('strong', null, '前提条件 · '),
              h('span', null, conditions.map((condition) => (condition.satisfied ? '已满足：' : '未满足：') + intentLabel(condition.tag)).join('    '))
            ) : null,
            h('div', { className: 'ta-sim-counts' },
              ...[
                { key: 'allow', label: '可以直接用', tone: 'green', icon: 'check' },
                { key: 'ask', label: '需要批准', tone: 'amber', icon: 'clock' },
                { key: 'deny', label: '未放行', tone: 'red', icon: 'x' }
              ].map((item) => h('div', { className: 'ta-sim-count ' + toneClass(item.tone), key: item.key },
                h('span', null, h(Icon, { name: item.icon, size: 13 }), item.label),
                h('b', null, counts[item.key])
              ))
            ),
            total ? h('div', { className: 'ta-progress ta-result-dist', 'aria-label': '推演决策分布' },
              ...['green', 'amber', 'red'].map((tone, index) => {
                const key = ['allow', 'ask', 'deny'][index];
                return counts[key] ? h('span', { key, style: { display: 'block', height: '100%', width: (counts[key] / total * 100) + '%', background: 'var(--ta-' + tone + ')' } }) : null;
              })
            ) : null,
            h('div', { className: 'ta-result-filter', role: 'group', 'aria-label': '按推演结果筛选' },
              ...filterButtons.map((item) => h('button', {
                type: 'button',
                key: item.id,
                className: 'ta-lens-tile ' + toneClass(item.tone),
                'aria-pressed': decisionFilter === item.id ? 'true' : 'false',
                onClick: () => setDecisionFilter(item.id)
              }, h('i', { 'aria-hidden': 'true' }), h('b', null, item.count), h('span', null, item.label)))
            ),
            shownDecisions.length ? h('div', { className: 'ta-sim-board' },
              ...decisionGroups.map((group) => h('section', { className: 'ta-sim-island ' + toneClass(group.tone), key: group.key },
                h('div', { className: 'ta-sim-island-head' },
                  h('strong', null, group.label),
                  h('span', null, group.items.length + ' 个工具')
                ),
                h('i', { className: 'ta-sim-island-bar', 'aria-hidden': 'true' }),
                h('div', { className: 'ta-sim-tiles' },
                  ...group.items.map((decision, index) => {
                    const action = DECISION[decision.action] || { label: decision.action || '未知', tone: 'gray' };
                    return h('article', { className: 'ta-sim-tile ' + toneClass(action.tone), key: decision.tool + ':' + index },
                      h('div', { className: 'ta-sim-tile-top' },
                        h('code', { title: decision.tool }, decision.tool),
                        h(Badge, { tone: action.tone }, action.label)
                      ),
                      h(OwnerLine, { item: decision }),
                      h('div', { className: 'ta-sim-tile-reason' },
                        decisionReason(decision),
                        decision.rule ? h('small', { title: '技术规则代码：' + decision.rule }, ruleLabel(decision.rule)) : null
                      )
                    );
                  })
                )
              ))
            ) : h('div', { className: 'ta-empty ta-empty-compact' },
              h('strong', null, total ? '这个筛选下没有工具' : '这句话没有需要调用工具的地方'),
              h('span', null, total ? '切回“全部”可以查看其他工具的结果。' : '可能只需要直接回答，也可能这句话没有涉及任何可用工具。')
            ),
            h('div', { className: 'ta-result-foot' },
              h(Icon, { name: 'shieldCheck', size: 13 }),
              h('span', null, '预演只按当前设置和所选会话的情况做计算，不会真的调用工具，也不会改变任何设置。')
            )
          ) : h('section', { className: 'ta-card ta-sim-empty' },
            h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'flask', size: 22 })),
            h('h3', null, '先试一句，看看 AI 能用哪些工具'),
            h('p', null, '在左边写一句想让 AI 做的事，再点「开始预演」。这里只会算一算哪些工具可以直接用、哪些需要你批准或暂不开放，不会真的执行。'),
            h('div', { className: 'ta-sim-steps' },
              ...[
                { n: '01', title: '理解任务', text: '你想让 AI 做什么' },
                { n: '02', title: '看看权限', text: '当前会话能用什么' },
                { n: '03', title: '给出结论', text: '能用、需批准，还是未放行' }
              ].map((step) => h('div', { className: 'ta-sim-step', key: step.n },
                h('b', null, step.n),
                h('div', null, h('strong', null, step.title), h('small', null, step.text))
              ))
            )
          )
        )
      );
    }

    const AUDIT_FIELD_LABELS = {
      event: '事件类型',
      decision: '决策',
      tool: '工具名',
      plugin_id: '插件 ID',
      group: '工具分组',
      risk: '风险等级',
      cost: '成本等级',
      reason: '说明',
      deny_reason: '拦截原因',
      rule: '命中的规则',
      session_id: '会话',
      turn: '轮次',
      step: '步骤',
      intent_tags: '识别出的任务',
      intent_engine: '判断方式',
      capability_set: '可用的能力',
      allowed_tools: '当前允许的工具',
      exposed_tools: '提供给模型的工具',
      scenario: '场景',
      user_input_summary: '用户说了什么',
      budget_remaining: '本轮剩余额度',
      session_budget_remaining: '会话剩余额度',
      requested_capability: '申请的能力',
      proposal_id: '提案 ID',
      estimate_tokens: '预估消耗 tokens',
      estimated_tokens: '工具估算 Token',
      usage_tokens: '意图分类 Token',
      call_id: '调用 ID',
      deny_code: '拒绝代码',
      visible_reason: '可见性判定',
      visibility_rule: '可见性规则',
      visible: '在工具范围内',
      personal_match: '命中个人规则',
      parameter_check: '参数检查',
      reservation_status: '审批预留状态',
      guard_warning: '执行守卫警告',
      outcome: '调用结果',
      source: '来源类型',
      period_keys: '记账周期',
      budget_limit: '当时的预算',
      actual_tokens: '实际消耗 tokens',
      event_detail: '事件阶段',
      engine: '识别引擎'
    };

    const AUDIT_SPECIAL_KEYS = new Set([
      'seq', 'ts', 'reason', 'deny_reason', 'user_input_summary', 'rule',
      'plugin', 'pluginLabel', 'sourceLabel', 'sourceDescription', 'baseline'
    ]);

    function auditFieldLabel(key) {
      return AUDIT_FIELD_LABELS[key] || key;
    }

    function renderAuditValue(key, value, sessionTitles) {
      if (Array.isArray(value)) {
        const values = value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item)));
        const readable = ['intent_tags', 'capability_set', 'allowed_tools', 'exposed_tools'].includes(key) ? intentLabel : null;
        return values.length ? h(ChipList, { items: values, tone: 'gray', max: 14, tiny: true, labelFor: readable }) : h('span', { className: 'ta-quiet' }, '—');
      }
      if (typeof value === 'boolean') return value ? '是' : '否';
      if (key === 'budget_limit' && value.current && value.limit) {
        return '调用 ' + formatCount(value.current.calls) + ' / ' + formatCount(value.limit.calls) +
          ' 次，Token ' + formatCount(value.current.tokens) + ' / ' + formatCount(value.limit.tokens);
      }
      if (key === 'period_keys') return [value.day, value.month].filter(Boolean).join(' · ');
      if (value && typeof value === 'object') {
        return h('code', { className: 'ta-kv-json' }, JSON.stringify(value));
      }
      if (key === 'tool') return h('code', { title: String(value) }, String(value));
      if (key === 'session_id') {
        const title = sessionTitleOf(value, sessionTitles);
        return h('span', { className: 'ta-session-title', title }, title);
      }
      return String(value);
    }

    async function copyTextToClipboard(text) {
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
      }
      if (typeof document === 'undefined') throw new Error('clipboard unavailable');
      const area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      const ok = document.execCommand && document.execCommand('copy');
      document.body.removeChild(area);
      if (!ok) throw new Error('copy failed');
    }

    function formatChangeValue(value) {
      if (value === undefined) return '（未设置）';
      if (value === null) return 'null';
      if (typeof value === 'string') return value;
      if (typeof value === 'number' || typeof value === 'boolean') return String(value);
      try { return JSON.stringify(value); } catch { return String(value); }
    }

    function DecisionChain({ entry }) {
      if (entry.event !== 'tool_call') return null;
      const steps = [];
      const add = (label, value, stop = false) => steps.push(h('li', {
        key: label, className: stop ? 'ta-apply-warn' : '', 'data-stop': stop || undefined
      }, h('span', null, label), h('span', null, value)));
      if (entry.intent_tags?.length) add('任务意图', entry.intent_tags.map(intentLabel).join('、') + (entry.personal_match ? ' · 个人规则' : ''));
      if (typeof entry.visible === 'boolean') {
        add('工具范围', (entry.visible ? '可用' : '不在允许范围') + (entry.visibility_rule ? ' · ' + ruleLabel(entry.visibility_rule) : ''), !entry.visible);
      }
      const param = { passed: '通过', disabled: '未启用', deny: '未通过' }[entry.parameter_check];
      if (entry.param_guard) add('参数检查', '未通过 · ' + entry.param_guard.rule, true);
      else if (param) add('参数检查', param);
      if (entry.backend) add('增强后端', entry.backend);
      if (entry.budget_limit) {
        const scopes = { daily: '今日', monthly: '本月', session: '会话树', task_lease: '本轮任务' };
        add('预算限制', (scopes[entry.budget_limit.scope] || entry.budget_limit.scope || '额度') + ' · 已触及限制', true);
      }
      if (entry.decision === 'deny') {
        add('门禁决定', '拒绝 · ' + (entry.deny_reason || entry.reason || '无详细记录'), true);
      } else {
        add('门禁决定', decisionMeta(entry.decision).label + (entry.estimated_tokens != null
          ? ' · 估算 ' + formatCount(entry.estimated_tokens) + ' Token' : ''));
        if (entry.reservation_status) add('审批预留', entry.reservation_status === 'released' ? '已退还' : '已结算');
        if (entry.guard_warning) add('执行守卫', '有警告');
        const results = { failed: '执行失败', success: '执行成功', blocked: '执行守卫拦截', cancelled: '审批未通过或不可用' };
        add('调用结果', results[entry.outcome] || '暂无结果记录', ['failed', 'blocked'].includes(entry.outcome));
      }
      return h('section', { className: 'ta-detail-block' }, h('small', null, '工具决策链'), h('ol', { className: 'ta-chain' }, ...steps));
    }

    const FEEDBACK_KEY = 'dsh-tools-access.intent-feedback.v1';
    function readFeedback() {
      try {
        const rows = JSON.parse(window.localStorage.getItem(FEEDBACK_KEY) || '[]');
        if (!Array.isArray(rows)) return [];
        return rows.slice(-100).filter((row) => Number.isInteger(row?.seq) && typeof row.ts === 'string'
          && typeof row.phrase === 'string' && row.phrase.length <= 24 && Object.hasOwn(INTENT_LABELS, row.tag));
      } catch { return []; }
    }

    function IntentFeedback({ entry }) {
      const [rows, setRows] = useState(readFeedback);
      const sameRecord = (item) => item.seq === entry.seq && item.ts === entry.ts;
      const saved = rows.find(sameRecord);
      const [tag, setTag] = useState(saved?.tag || '');
      const [phrase, setPhrase] = useState(saved?.phrase || '');
      const [plan, setPlan] = useState(null);
      const [note, setNote] = useState('');
      const [busy, setBusy] = useState(false);
      const [confirmClear, setConfirmClear] = useState(false);
      const term = phrase.trim();
      const canSave = tag && (!term || String(entry.user_input_summary).toLowerCase().includes(term.toLowerCase()));
      function persist(next, message) {
        try {
          if (next.length) window.localStorage.setItem(FEEDBACK_KEY, JSON.stringify(next));
          else window.localStorage.removeItem(FEEDBACK_KEY);
          setRows(next);
          setPlan(null);
          setNote(message);
          setConfirmClear(false);
          return true;
        } catch {
          setNote('浏览器存储不可用，未更改反馈。');
          return false;
        }
      }
      async function save() {
        if (!canSave || busy) return;
        const next = [...readFeedback().filter((row) => !sameRecord(row)),
          { seq: entry.seq, ts: entry.ts, tag, phrase: term }].slice(-100);
        if (!persist(next, '反馈已保存在本机，未更改策略。') || !term) return;
        const feedback = next.filter((row) => row.phrase.toLowerCase() === term.toLowerCase())
          .map(({ seq, ts, tag }) => ({ seq, ts, tag }));
        setBusy(true);
        try {
          setPlan(await apiRequest('/intent-plan', { method: 'POST', body: JSON.stringify({ phrase: term, feedback }) }));
        } catch { setNote('反馈已保存，预演失败。请稍后重试。'); }
        finally { setBusy(false); }
      }
      const evidence = plan?.evidence;
      return h('details', { className: 'ta-detail-block ta-feedback' },
        h('summary', null, saved ? '已反馈：' + intentLabel(saved.tag) : '意图识别有误？纠正此记录'),
        h('div', { className: 'ta-feedback-body' },
          h('p', { className: 'ta-card-desc' }, '原判断：' + entry.intent_tags.map(intentLabel).join('、') + '。本浏览器只保留最近 100 条的序号、时间、标签和自填短语。'),
          h('select', { className: 'ta-select', value: tag, disabled: busy, 'aria-label': '正确的任务意图',
            onChange: (e) => { setTag(e.target.value); setPlan(null); setNote(''); } },
            h('option', { value: '' }, '选择正确的任务意图'),
            ...Object.entries(INTENT_LABELS).filter(([value]) => !entry.intent_tags.includes(value))
              .map(([value, label]) => h('option', { key: value, value }, label))),
          h('input', { className: 'ta-select', value: phrase, maxLength: 24, disabled: busy,
            placeholder: '可选：摘要里的非敏感短语', 'aria-label': '个人规则短语',
            onChange: (e) => { setPhrase(e.target.value); setPlan(null); setNote(''); } }),
          h('p', { className: 'ta-card-desc' }, term && tag && !canSave ? '请使用这条记录的用户摘要中出现过的短语。'
            : '填写短语后会向本地插件请求预演。同一短语至少两轮一致反馈才会建议规则，不能自动生效。'),
          h('div', { className: 'ta-chips' },
            h('button', { type: 'button', className: 'ta-btn ta-btn-primary', disabled: !canSave || busy, onClick: save },
              busy ? '正在预演…' : term ? '保存并预演' : '保存反馈'),
            saved ? h('button', { type: 'button', className: 'ta-btn', disabled: busy, onClick: () => {
              if (persist(readFeedback().filter((row) => !sameRecord(row)), '已撤销这条反馈。')) { setTag(''); setPhrase(''); }
            } }, '撤销反馈') : null,
            rows.length ? h('button', { type: 'button', className: 'ta-btn', disabled: busy, onClick: () => {
              if (!confirmClear) return setConfirmClear(true);
              if (persist([], '已清空本机反馈，已应用的配置不会改变。')) { setTag(''); setPhrase(''); }
            } }, confirmClear ? '确认清空全部反馈' : '清空本机反馈 (' + rows.length + ')') : null,
            confirmClear ? h('button', { type: 'button', className: 'ta-btn', onClick: () => setConfirmClear(false) }, '取消') : null),
          h('div', { className: 'ta-card-desc', role: 'status' }, [note, plan?.reason].filter(Boolean).join(' ')),
          evidence ? h(Fragment, null,
            h('strong', null, evidence.turns + ' 轮一致 · “' + term + '” → ' + intentLabel(evidence.tag)),
            h('p', { className: 'ta-detail-text' }, '摘要预演：' + (evidence.changed.map((line) => line.replace(/\b(allow|deny|ask)\b/g,
              (action) => decisionMeta(action).label)).join('；') || '未发现工具决策变化。')),
            h('p', { className: 'ta-apply-warn' }, plan.warnings.join(' ')),
            h('details', null, h('summary', null, '检查完整配置覆盖块'), h('pre', { className: 'ta-codebox' }, plan.applyYaml)),
            h('button', { type: 'button', className: 'ta-btn', onClick: async () => {
              try { await copyTextToClipboard(plan.applyYaml); setNote('已复制。请备份原配置，粘贴覆盖块并重载 DSH。'); }
              catch { setNote('复制失败，请展开覆盖块手动复制。'); }
            } }, '确认并复制配置')
          ) : null
        )
      );
    }

    function AuditView({ audit, remediation, loading, onRefresh, focusAuditKey, onFocusHandled, now, sessionTitles }) {
      const entries = Array.isArray(audit) ? audit : [];
      const fixes = Array.isArray(remediation) ? remediation : [];
      const [query, setQuery] = useState('');
      const [group, setGroup] = useState('all');
      const [selectedKey, setSelectedKey] = useState(focusAuditKey || '');
      const [applyPlan, setApplyPlan] = useState(null);
      const [applyLoading, setApplyLoading] = useState(false);
      const [applyError, setApplyError] = useState('');
      const [applyCopied, setApplyCopied] = useState(false);

      useEffect(() => {
        if (!focusAuditKey) return;
        setSelectedKey(focusAuditKey);
        setGroup('all');
        setQuery('');
        if (typeof onFocusHandled === 'function') onFocusHandled();
        // focusAuditKey 由总览点击传入；处理完立即归还控制权，避免覆盖用户后续的手动选择。
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, [focusAuditKey]);

      const groupCounts = useMemo(() => {
        const next = { all: entries.length, decision: 0, intent: 0, budget: 0, system: 0 };
        for (const entry of entries) {
          const id = auditGroup(entry);
          if (Object.prototype.hasOwnProperty.call(next, id)) next[id] += 1;
        }
        return next;
      }, [entries]);

      const filtered = useMemo(() => {
        const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return entries.filter((entry) => {
          if (group !== 'all' && auditGroup(entry) !== group) return false;
          if (!tokens.length) return true;
          const meta = eventMeta(entry);
          const owner = ownerOf(entry);
          const haystack = [
            meta.label, entry.event, entry.decision, entry.tool, entry.reason, entry.rule,
            entry.deny_reason, entry.user_input_summary, entry.session_id,
            entry.session_id ? sessionTitleOf(entry.session_id, sessionTitles) : '', entry.plugin,
            owner.pluginLabel, owner.sourceLabel, owner.sourceDescription,
            entry.scenario, entry.requested_capability, ...(entry.intent_tags || []).map(intentLabel), JSON.stringify(entry)
          ].filter(Boolean).join(' ').toLowerCase();
          return tokens.every((token) => haystack.includes(token));
        });
      }, [entries, group, query, sessionTitles]);

      const uniqueFiltered = useMemo(() => {
        const map = new Map();
        for (const entry of filtered) {
          const key = ['intent', 'tool_call'].includes(entry.event) ? auditKey(entry)
            : [entry.event || '', entry.tool || '', entry.decision || '', auditSummary(entry)].join('\0');
          if (!map.has(key)) map.set(key, { entry, count: 1, keys: [auditKey(entry)] });
          else {
            const item = map.get(key);
            item.count += 1;
            item.keys.push(auditKey(entry));
          }
        }
        return [...map.values()];
      }, [filtered]);

      const selectedGroup = uniqueFiltered.find((item) => item.keys.includes(selectedKey)) || null;
      const effectiveKey = selectedGroup
        ? selectedKey
        : (uniqueFiltered.length ? auditKey(uniqueFiltered[0].entry) : (entries.length ? auditKey(entries[0]) : null));
      const selectedEntry = entries.find((entry) => auditKey(entry) === effectiveKey) || null;
      const selectedMeta = selectedEntry ? eventMeta(selectedEntry) : null;
      const selectedDecision = selectedEntry ? decisionMeta(selectedEntry.decision) : null;
      const selectedOwner = selectedEntry ? ownerOf(selectedEntry) : null;
      const selectedSourceMeta = selectedOwner ? SOURCE_META[selectedOwner.source] : null;
      const selectedFix = selectedEntry
        ? fixes.find((item) => item && item.tool === selectedEntry.tool && item.seq === selectedEntry.seq) || null
        : null;
      const selectedSeq = selectedEntry && selectedEntry.seq != null ? selectedEntry.seq : null;
      const selectedFixSeq = selectedFix ? selectedFix.seq : null;
      // 只展示属于当前选中记录的方案：切换记录后、重置 effect 之前也不会短暂显示上一条。
      const activePlan = applyPlan && applyPlan.seq === selectedSeq ? applyPlan : null;

      // 换选记录时清空上一条的 diff 方案，避免把 A 的建议复制到 B 上。
      useEffect(() => {
        setApplyPlan(null);
        setApplyError('');
        setApplyCopied(false);
      }, [selectedSeq, selectedFixSeq]);

      const requestApplyPlan = useCallback(async () => {
        if (selectedSeq == null || applyLoading) return;
        setApplyLoading(true);
        setApplyError('');
        setApplyCopied(false);
        try {
          const data = await apiRequest('/apply-plan', {
            method: 'POST',
            body: JSON.stringify({ seq: selectedSeq })
          });
          setApplyPlan(data && typeof data === 'object' ? data : null);
        } catch (err) {
          setApplyPlan(null);
          setApplyError(err && err.message ? err.message : '生成配置 diff 失败');
        } finally {
          setApplyLoading(false);
        }
      }, [selectedSeq, applyLoading]);

      const copyApplyYaml = useCallback(async () => {
        const text = activePlan && activePlan.available !== false && activePlan.applyYaml ? activePlan.applyYaml : '';
        if (!text) return;
        try {
          await copyTextToClipboard(text);
          setApplyCopied(true);
          window.setTimeout(() => setApplyCopied(false), 2000);
        } catch (err) {
          setApplyError('复制失败，请手动选中覆盖块后复制。');
        }
      }, [activePlan]);

      const metaEntries = selectedEntry
        ? Object.entries(selectedEntry).filter(([key, value]) => {
            if (AUDIT_SPECIAL_KEYS.has(key)) return false;
            if (value === undefined || value === null || value === '') return false;
            if (Array.isArray(value) && !value.length) return false;
            if (value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length) return false;
            return true;
          })
        : [];

      const reasonBlocks = [];
      if (selectedEntry) {
        if (selectedEntry.user_input_summary) {
          reasonBlocks.push(h('div', { className: 'ta-detail-block', key: 'user_input_summary' },
            h('small', null, '用户当时说了什么'),
            h('p', { className: 'ta-detail-text' }, String(selectedEntry.user_input_summary))
          ));
        }
        if (selectedEntry.reason) {
          reasonBlocks.push(h('div', { className: 'ta-detail-block', key: 'reason' },
            h('small', null, '为什么会这样处理'),
            h('p', { className: 'ta-detail-text' }, plainReason(selectedEntry))
          ));
        }
        if (selectedEntry.deny_reason && selectedEntry.deny_reason !== selectedEntry.reason) {
          reasonBlocks.push(h('div', { className: 'ta-detail-block', key: 'deny_reason' },
            h('small', null, '被拦截的具体原因'),
            h('p', { className: 'ta-detail-text' }, plainReason({ ...selectedEntry, reason: selectedEntry.deny_reason }))
          ));
        }
        if (selectedEntry.rule) {
          const ruleText = typeof selectedEntry.rule === 'string'
            ? selectedEntry.rule
            : JSON.stringify(selectedEntry.rule, null, 2);
          reasonBlocks.push(h('div', { className: 'ta-detail-block', key: 'rule' },
            h('small', null, '命中的规则 · 技术信息'),
            typeof selectedEntry.rule === 'string'
              ? h(Fragment, null,
                  h('p', { className: 'ta-rule-plain' }, ruleLabel(selectedEntry.rule)),
                  selectedEntry.rule !== ruleLabel(selectedEntry.rule) ? h('code', { className: 'ta-rule-code' }, selectedEntry.rule) : null
                )
              : h('pre', { className: 'ta-codebox' }, ruleText)
          ));
        }
      }

      return h('div', { className: 'ta-view ta-audit-layout ta-anim' },
        h('section', { className: 'ta-card ta-audit-list-card' },
          h('div', { className: 'ta-card-head' },
            h('div', null,
                h('p', { className: 'ta-overline' }, 'Audit trail'),
              h('h2', { className: 'ta-card-title' }, '调用记录'),
              h('p', { className: 'ta-card-desc' }, 'AI 每次尝试使用工具时，都能在这里查到：调用了哪个插件的哪个工具、结果如何，以及为什么。')
            ),
            h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              h('a', {
                className: 'ta-btn ta-btn-quiet',
                href: API_BASE + '/audit/export',
                download: 'tools-access-audit.jsonl',
                title: '导出全部审计记录为 JSONL（可用 /audit 接口按条件筛选）',
                style: { textDecoration: 'none' }
              }, '导出 JSONL'),
              h('button', {
                type: 'button',
                className: 'ta-btn ta-btn-quiet',
                onClick: onRefresh,
                disabled: loading,
                title: '重新获取最新快照'
              },
                h(Icon, { name: 'refresh', size: 14, className: loading ? 'ta-spin' : '' }),
                loading ? '同步中' : '同步'
              )
            )
          ),
          h('div', { className: 'ta-toolbar' },
            h('label', { className: 'ta-search' },
              h(Icon, { name: 'search', size: 14 }),
              h('input', {
                type: 'search',
                value: query,
                placeholder: '搜索工具、插件、原因或会话…',
                'aria-label': '搜索审计事件',
                spellCheck: false,
                onChange: (event) => setQuery(event.target.value)
              })
            ),
            h('span', { className: 'ta-toolbar-note' }, '显示 ' + uniqueFiltered.length + ' 类 · ' + filtered.length + ' / ' + entries.length + ' 条'),
            query ? h('button', { type: 'button', className: 'ta-btn ta-btn-quiet', onClick: () => setQuery('') }, '清除搜索') : null
          ),
          h('div', { className: 'ta-audit-dist' },
            h('div', {
              className: 'ta-risk-bar ta-audit-bar',
              role: 'img',
              'aria-label': AUDIT_GROUPS.filter((item) => item.id !== 'all').map((item) => item.label + ' ' + (groupCounts[item.id] || 0) + ' 条').join('，')
            },
              ...AUDIT_GROUPS.filter((item) => item.id !== 'all').map((item) => {
                const count = groupCounts[item.id] || 0;
                const total = Math.max(1, entries.length);
                return count ? h('span', { key: item.id, style: { width: (count / total * 100) + '%', background: item.color }, title: item.label + ' · ' + count + ' 条' }) : null;
              })
            ),
            h('div', { className: 'ta-audit-legend', role: 'group', 'aria-label': '按事件类别筛选' },
              ...AUDIT_GROUPS.map((item) => h('button', {
                type: 'button',
                key: item.id,
                className: 'ta-audit-legend-item ' + toneClass(item.tone),
                'aria-pressed': group === item.id ? 'true' : 'false',
                onClick: () => setGroup(item.id)
              }, h('i', { 'aria-hidden': 'true' }), item.label, h('b', null, groupCounts[item.id] || 0)))
            )
          ),
          loading && !entries.length
            ? h('div', { className: 'ta-loading' }, h('span', { className: 'ta-spinner' }), h('span', null, '正在读取调用记录…'))
            : !entries.length
              ? h('div', { className: 'ta-empty' },
                  h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'fileText', size: 20 })),
                  h('strong', null, '还没有调用记录'),
                  h('span', null, 'AI 尝试使用工具后，每次调用来自哪个插件、结果如何和原因都会记在这里。')
                )
              : !filtered.length
                ? h('div', { className: 'ta-empty ta-empty-compact' },
                    h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'search', size: 18 })),
                    h('strong', null, '没有找到匹配的调用记录'),
                    h('span', null, '试试更短的关键词，或切换到其他类别。')
                  )
                : h('div', { className: 'ta-audit-board', role: 'list', 'aria-label': '调用记录图谱' },
                    ...uniqueFiltered.map((item, index) => h(AuditTile, {
                      key: auditKey(item.entry) + ':' + index,
                      entry: item.entry,
                      count: item.count,
                      active: item.keys.includes(effectiveKey),
                      onClick: setSelectedKey,
                      now
                    }))
                  )
        ),
        h('section', { className: 'ta-card ta-audit-detail' },
          selectedEntry
            ? h(Fragment, null,
                h('p', { className: 'ta-overline' }, 'Event detail'),
                h('div', { className: 'ta-detail-headline' },
                  h(Badge, { tone: selectedMeta.tone }, selectedMeta.label),
                  selectedDecision && selectedDecision.label !== selectedMeta.label
                    ? h(Badge, { tone: selectedDecision.tone }, selectedDecision.label)
                    : null,
                  h('h2', { title: selectedEntry.tool || selectedMeta.label }, selectedEntry.tool || selectedMeta.label)
                ),
                h('div', { className: 'ta-detail-time' },
                  h(Icon, { name: 'clock', size: 12 }),
                  h('span', null, formatDateTime(selectedEntry.ts)),
                  h('span', null, '· ' + timeAgo(selectedEntry.ts, now)),
                  selectedEntry.seq != null ? h('span', null, '· 序号 ' + selectedEntry.seq) : null
                ),
                selectedEntry.tool ? h('div', { className: 'ta-attribution-card' },
                  h('span', { className: 'ta-attribution-icon' }, h(Icon, { name: 'layers', size: 18 })),
                  h('div', { className: 'ta-attribution-copy' },
                    h('small', null, '这次调用来自'),
                    h('div', { className: 'ta-attribution-title' },
                      h('strong', null, selectedOwner.pluginLabel),
                      selectedOwner.plugin !== 'unknown' ? h('code', { title: '插件 ID：' + selectedOwner.plugin }, selectedOwner.plugin) : null
                    ),
                    h('div', { className: 'ta-attribution-badges' },
                      h(Badge, { tone: selectedSourceMeta.tone }, selectedOwner.sourceLabel),
                      selectedOwner.baseline ? h(Badge, { tone: 'teal' }, '常用工具 · 默认通过任务匹配') : h(Badge, { tone: 'amber' }, '其他插件 · 按需开放')
                    ),
                    h('p', null, selectedOwner.sourceDescription)
                  )
                ) : null,
                h(DecisionChain, { entry: selectedEntry }),
                ...reasonBlocks,
                ['intent', 'tool_call'].includes(selectedEntry.event) && selectedEntry.user_input_summary
                  && selectedEntry.intent_tags?.length && Number.isInteger(selectedEntry.seq) && selectedEntry.ts
                  ? h(IntentFeedback, { key: auditKey(selectedEntry) + selectedEntry.ts, entry: selectedEntry }) : null,
                selectedFix
                  ? h('div', { className: 'ta-detail-block' },
                      h('small', null, selectedFix.patch ? '拒绝诊断与调整建议' : '拒绝诊断'),
                      h('p', { className: 'ta-detail-text' }, selectedFix.title || '可尝试的修复'),
                      selectedFix.explanation ? h('p', { className: 'ta-detail-text' }, selectedFix.explanation) : null,
                      selectedFix.verification && selectedFix.verification.summary
                        ? h('p', { className: 'ta-detail-text ' + (selectedFix.verification.improved ? 'ta-detail-muted' : 'ta-apply-warn') }, selectedFix.verification.summary)
                        : null,
                      selectedEntry.budget_limit?.resetAt && ['daily', 'monthly'].includes(selectedEntry.budget_limit.scope)
                        ? h('p', { className: 'ta-card-desc' }, '该周期重置时间：' + formatDateTime(selectedEntry.budget_limit.resetAt))
                        : null,
                      selectedFix.patch
                        ? h('div', { className: 'ta-apply' },
                            h('div', { className: 'ta-apply-bar' },
                              h('button', {
                                type: 'button',
                                className: 'ta-btn ta-btn-primary',
                                disabled: applyLoading || selectedSeq == null,
                                onClick: requestApplyPlan
                              }, applyLoading ? '正在回放…' : (activePlan ? '重新生成配置 diff' : '生成配置 diff 并回放'))
                            ),
                            applyError ? h('p', { className: 'ta-detail-text ta-apply-warn' }, applyError) : null,
                            activePlan && activePlan.available === false
                              ? h('p', { className: 'ta-detail-text ta-apply-warn' }, activePlan.reason || '这条记录没有可应用的配置建议。')
                              : null,
                            activePlan && activePlan.available !== false
                              ? h(Fragment, null,
                                  h(PolicyImpact, { impact: activePlan.impact }),
                                  activePlan.warnings && activePlan.warnings.length
                                    ? h('ul', { className: 'ta-apply-notes' }, ...activePlan.warnings.map((item, index) => h('li', { key: 'warn:' + index }, item)))
                                    : null,
                                  activePlan.changes && activePlan.changes.length
                                    ? h('div', { className: 'ta-apply-block' },
                                        h('small', null, '改了哪些字段'),
                                        h('ul', { className: 'ta-apply-changes' }, ...activePlan.changes.map((change, index) => h('li', { key: (change && change.path ? change.path : 'change') + ':' + index },
                                          h('code', null, change && change.path ? change.path : ''),
                                          h('span', null, '：'),
                                          h('span', { className: 'ta-apply-old' }, formatChangeValue(change ? change.before : undefined)),
                                          h('span', null, ' → '),
                                          h('span', { className: 'ta-apply-new' }, formatChangeValue(change ? change.after : undefined))
                                        )))
                                      )
                                    : null,
                                  activePlan.diff
                                    ? h('div', { className: 'ta-apply-block' },
                                        h('small', null, '配置 diff · 减号是当前配置，加号是应用建议后'),
                                        h('pre', { className: 'ta-codebox ta-apply-diff' }, activePlan.diff)
                                      )
                                    : null,
                                  activePlan.applyYaml
                                    ? h('div', { className: 'ta-apply-block' },
                                        h('div', { className: 'ta-apply-bar' },
                                          h('small', { style: { margin: 0 } }, '完整配置覆盖块 · 可直接粘贴'),
                                          h('button', {
                                            type: 'button',
                                            className: 'ta-btn',
                                            onClick: copyApplyYaml
                                          }, applyCopied ? '已复制' : '复制覆盖块')
                                        ),
                                        h('pre', { className: 'ta-codebox ta-apply-yaml' }, activePlan.applyYaml),
                                        h('p', { className: 'ta-detail-text', style: { color: 'var(--ta-muted)' } }, '把整段追加到 profile 的 cordis.patch.yml 末尾（或替换已有的 tools-access 覆盖块）后重载 DSH。覆盖块的 config 会整体替换，因此上面是完整配置而不是局部片段。本看板不会修改任何配置。')
                                      )
                                    : null
                                )
                              : null
                          )
                        : null
                    )
                  : null,
                metaEntries.length
                  ? h('div', { className: 'ta-detail-block' },
                      h('small', null, '更多技术信息'),
                      h('dl', { className: 'ta-kv' },
                        ...metaEntries.flatMap(([key, value]) => [
                          h('dt', { key: key + ':dt' }, auditFieldLabel(key)),
                          h('dd', { key: key + ':dd' }, renderAuditValue(key, value, sessionTitles))
                        ])
                      )
                    )
                  : null,
                h('details', { className: 'ta-raw' },
                  h('summary', null, '查看原始调用数据（JSON）'),
                  h('pre', null, JSON.stringify(selectedEntry, null, 2))
                )
              )
            : h('div', { className: 'ta-empty' },
                h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'fileText', size: 20 })),
                h('strong', null, '点选一条调用记录'),
                h('span', null, '左侧的每条记录都能展开，查看调用了哪个插件的工具，以及允许、需批准或被拦截的原因。')
              )
        )
      );
    }

    function WeekTrend({ days = [] }) {
      const [metric, setMetric] = useState('chargedTokens');
      const [selected, setSelected] = useState('');
      const fields = { chargedTokens: '工具估算', actualTokens: '模型实报', calls: '调用尝试' };
      const unit = metric === 'calls' ? ' 次' : ' Token';
      const peak = Math.max(1, ...days.map((day) => day[metric] ?? 0));
      const focus = days.find((day) => day.day === selected) ?? days[days.length - 1];
      const valueText = (day) => day[metric] == null ? '无记录' : formatCount(day[metric]) + unit;
      return h('section', { className: 'ta-card' },
        h('div', { className: 'ta-card-head' },
          h('h2', { className: 'ta-card-title' }, '近七天用量'),
          h('span', { className: 'ta-quiet' }, '按本地日期')
        ),
        h('div', { className: 'ta-filters', role: 'group', 'aria-label': '选择用量指标' },
          ...Object.entries(fields).map(([key, label]) => h('button', {
            key, type: 'button', className: 'ta-filter', 'aria-pressed': metric === key, onClick: () => setMetric(key)
          }, label))
        ),
        focus && days.some((day) => day[metric] != null)
          ? h(Fragment, null,
              h('div', { className: 'ta-week', role: 'group', 'aria-label': fields[metric] + '趋势' },
                ...days.map((day) => h('button', {
                  key: day.day, type: 'button', className: 'ta-day', 'aria-pressed': day === focus,
                  'aria-label': day.day + ' ' + valueText(day), title: valueText(day), onClick: () => setSelected(day.day)
                },
                  h('span', null, day[metric] == null ? '—' : compactNumber(day[metric])),
                  h('span', { className: 'ta-day-track' }, h('i', { style: { height: day[metric] ? Math.max(2, day[metric] / peak * 100) + '%' : 0 } })),
                  h('span', null, day.day.slice(5).replace('-', '/'))
                ))
              ),
              h('div', { className: 'ta-usage-line', 'aria-live': 'polite' }, h('strong', null, focus.day), h('span', null, valueText(focus)))
            )
          : h('p', { className: 'ta-detail-text' }, '最近七天没有此项记录。'),
        h('p', { className: 'ta-card-desc' }, metric === 'actualTokens'
          ? '取账本最近 500 条样本中的可见轮次，可能只覆盖部分日期。'
          : metric === 'calls' ? '统计保留的可见调用尝试，包含拒绝和待审批。' : '仅统计可见记录中直接放行和已结算审批的估算用量，不代表账单金额。')
      );
    }

    function elapsed(ms) {
      const seconds = Math.floor(ms / 1000);
      if (seconds < 1) return '不足 1 秒';
      if (seconds < 60) return seconds + ' 秒';
      return Math.floor(seconds / 60) + ' 分 ' + seconds % 60 + ' 秒';
    }

    function MonitorView({ autoRefresh, refreshTick, sessionTitles, week }) {
      const [data, setData] = useState(null);
      const [error, setError] = useState('');
      const lastRefresh = useRef(null);
      useEffect(() => {
        if (!autoRefresh && lastRefresh.current === refreshTick) return undefined;
        const controller = new AbortController();
        let busy = false;
        async function update() {
          if (busy || document.visibilityState === 'hidden') return;
          busy = true;
          try {
            const result = await apiRequest('/monitor', { signal: controller.signal });
            if (!controller.signal.aborted) {
              lastRefresh.current = refreshTick;
              setData(result);
              setError('');
            }
          } catch (err) {
            if (!controller.signal.aborted) setError(err.message || '运行状态暂不可用');
          } finally {
            busy = false;
          }
        }
        update();
        const timer = autoRefresh ? window.setInterval(update, 3000) : null;
        if (autoRefresh) document.addEventListener('visibilitychange', update);
        return () => {
          controller.abort();
          window.clearInterval(timer);
          document.removeEventListener('visibilitychange', update);
        };
      }, [autoRefresh, refreshTick]);

      const statuses = {
        running: ['执行中', 'teal'], approval: ['待审批', 'amber'], denied: ['已拦截', 'amber'],
        success: ['已完成', 'green'], failed: ['执行失败', 'red'], cancelled: ['审批未通过', 'gray']
      };
      const row = (item, index) => {
        const [label, tone] = statuses[item.status];
        const live = item.elapsedMs != null;
        return h('div', { className: 'ta-monitor-row', key: index },
          h('div', { className: 'ta-monitor-info' },
            h('code', null, item.tool),
            h('small', null, sessionTitleOf(item.sessionId, sessionTitles), item.turn != null ? ' · 第 ' + item.turn + ' 轮' : '')
          ),
          h(Badge, { tone }, label),
          h('time', { title: formatDateTime(live ? item.startedAt : item.at) },
            live ? elapsed(item.elapsedMs) : formatDateTime(item.at).slice(-8))
        );
      };
      const hint = (item) => ({
        failed: '连续失败 ' + item.count + ' 次，检查工具返回和依赖。',
        denied: '连续被拦截 ' + item.count + ' 次，请在调用记录中查看拒绝原因。',
        renewals: '本轮已续期 ' + item.count + ' 次，建议检查任务进度和剩余额度。',
        waiting: '等待审批超过 2 分钟，请确认宿主审批窗口。',
        slow: '超过 2 分钟未收到结果，请确认任务是否仍在运行。'
      })[item.type];
      return h('div', { className: 'ta-monitor-grid ta-anim' },
        h('div', { className: 'ta-column' },
          h('section', { className: 'ta-card' },
            h('div', { className: 'ta-card-head' },
              h('div', null,
                h('h2', { className: 'ta-card-title' }, '当前工具调用'),
                h('p', { className: 'ta-card-desc' }, data ? (autoRefresh ? '每 3 秒同步' : '已暂停') + ' · ' + formatDateTime(data.generatedAt).slice(-8) : '读取运行状态')
              ),
              data ? h('div', { className: 'ta-chips' },
                h(Badge, { tone: 'teal' }, '执行中 ' + data.running), h(Badge, { tone: data.approval ? 'amber' : 'gray' }, '待审批 ' + data.approval)
              ) : null
            ),
            error ? h('p', { role: 'alert', className: 'ta-detail-text ta-apply-warn' }, error, data ? '，当前为上次同步结果。' : '') : null,
            data ? (data.tasks.length ? data.tasks.map(row) : h('p', { className: 'ta-detail-text ta-detail-muted' }, '暂无正在执行或等待审批的工具。')) : null,
            data?.tasks.length === 50 ? h('p', { className: 'ta-card-desc' }, '最多展示开始时间最早的 50 条。') : null
          ),
          data ? h('section', { className: 'ta-card' },
            h('div', { className: 'ta-card-head' },
              h('h2', { className: 'ta-card-title' }, '最近结束的调用'),
              h('span', { className: 'ta-quiet' }, '近 5 分钟 · 最多 12 条')
            ),
            data.recent.length ? data.recent.map(row) : h('p', { className: 'ta-detail-text ta-detail-muted' }, '暂无近期结果。')
          ) : null
        ),
        h('div', { className: 'ta-column' },
          data ? h('section', { className: 'ta-card' },
            h('div', { className: 'ta-card-head' },
              h('h2', { className: 'ta-card-title' }, '异常提醒'),
              h(Badge, { tone: data.alertCount ? 'amber' : 'green' }, data.alertCount + ' 项')
            ),
            data.alerts.length ? data.alerts.map((item, index) => h('div', { className: 'ta-monitor-alert', key: index },
              h(Icon, { name: 'alertTriangle', size: 16 }),
              h('div', { className: 'ta-monitor-info' },
                h('strong', null, item.tool || '预算续期'), ' · ', hint(item),
                h('small', null, sessionTitleOf(item.sessionId, sessionTitles))
              )
            )) : h('p', { className: 'ta-detail-text ta-detail-muted' }, '未发现连续失败、反复拦截或长时间等待。'),
            h('p', { className: 'ta-card-desc' }, '按当前进程内的可见会话判断，仅提示，不中断任务。')
          ) : null,
          h(WeekTrend, { days: week })
        )
      );
    }

    function VersionsView({ now }) {
      const [listing, setListing] = useState(null);
      const [loading, setLoading] = useState(true);
      const [error, setError] = useState('');
      const [selectedId, setSelectedId] = useState('');
      const [templateId, setTemplateId] = useState('');
      const [plan, setPlan] = useState(null);
      const [planLoading, setPlanLoading] = useState(false);
      const [planError, setPlanError] = useState('');
      const [copied, setCopied] = useState(false);

      const load = useCallback(async () => {
        setLoading(true);
        setError('');
        setPlan(null);
        setPlanError('');
        setCopied(false);
        try {
          const data = await apiRequest('/policy-versions');
          setListing(data && typeof data === 'object' ? data : { available: false, versions: [] });
        } catch (err) {
          setError(err && err.message ? err.message : '读取策略版本失败');
        } finally {
          setLoading(false);
        }
      }, []);

      useEffect(() => { load(); }, [load]);

      const versions = listing && Array.isArray(listing.versions) ? listing.versions : [];
      const templates = listing?.templates ?? [];
      const template = templates.find((item) => item.id === templateId);
      const selected = template || versions.find((item) => item.id === selectedId)
        || versions.find((item) => item.isCurrent)
        || versions[0]
        || null;
      const selectedVersionId = selected ? selected.id : null;
      const displayedPlan = plan && plan.targetId === selectedVersionId ? plan : null;

      // 换选版本时清空上一条的回滚方案。
      useEffect(() => {
        setPlan(null);
        setPlanError('');
        setCopied(false);
      }, [selectedVersionId]);

      const requestRollbackPlan = useCallback(async () => {
        if (!selectedVersionId || planLoading) return;
        setPlanLoading(true);
        setPlanError('');
        setCopied(false);
        try {
          const request = { method: 'POST', body: JSON.stringify({ id: selectedVersionId }) };
          const data = template ? await apiRequest('/template-plan', request) : await apiRequest('/policy-versions/rollback-plan', request);
          setPlan(data && typeof data === 'object' ? data : null);
        } catch (err) {
          setPlan(null);
          setPlanError(err && err.message ? err.message : '生成配置方案失败');
        } finally {
          setPlanLoading(false);
        }
      }, [selectedVersionId, planLoading, template]);

      const copyRollbackYaml = useCallback(async () => {
        const text = displayedPlan && displayedPlan.available !== false && displayedPlan.applyYaml ? displayedPlan.applyYaml : '';
        if (!text) return;
        try {
          await copyTextToClipboard(text);
          setCopied(true);
          window.setTimeout(() => setCopied(false), 2000);
        } catch (err) {
          setPlanError('复制失败，请手动选中覆盖块后复制。');
        }
      }, [displayedPlan]);

      const renderChanges = (changes, title) => h('div', { className: 'ta-apply-block' },
        h('small', null, title),
        h('ul', { className: 'ta-apply-changes' }, ...(Array.isArray(changes) ? changes : []).map((change, index) => h('li', { key: (change && change.path ? change.path : 'change') + ':' + index },
          h('code', null, change && change.path ? change.path : ''),
          h('span', null, '：'),
          h('span', { className: 'ta-apply-old' }, formatChangeValue(change ? change.before : undefined)),
          h('span', null, ' → '),
          h('span', { className: 'ta-apply-new' }, formatChangeValue(change ? change.after : undefined))
        )))
      );

      return h('div', { className: 'ta-versions' },
        h('section', { className: 'ta-card' },
          templates.length ? h('div', { className: 'ta-filters', role: 'group', 'aria-label': '策略管理' },
            h('button', { type: 'button', className: 'ta-filter', 'aria-pressed': !template, onClick: () => setTemplateId('') }, '版本历史'),
            h('button', { type: 'button', className: 'ta-filter', 'aria-pressed': Boolean(template), onClick: () => setTemplateId(templateId || templates[0].id) }, '策略模板')
          ) : null,
          h('div', { className: 'ta-card-head' },
            h('div', null,
              h('h2', { className: 'ta-card-title' }, template ? '选择预算模板' : '策略版本历史'),
              h('p', { className: 'ta-card-desc' }, template
                ? '在当前配置上预览单个模板。场景模板只设置每轮初始额度，节省用量模板关闭全局自动续期。'
                : '每次插件启动或重载时登记配置。相同配置只刷新最近生效时间，最多保留 ' + ((listing && listing.maxVersions) || 30) + ' 个版本。')
            ),
            !template ? h('button', {
              type: 'button',
              className: 'ta-btn',
              onClick: load,
              disabled: loading || planLoading
            }, h(Icon, { name: 'refresh', size: 14, className: loading ? 'ta-spin' : '' }), loading ? '读取中…' : '刷新版本') : null
          ),
          error ? h('p', { className: 'ta-detail-text ta-apply-warn', role: 'alert' }, error) : null,
          listing?.writeFailed ? h('p', { className: 'ta-detail-text ta-apply-warn', role: 'alert' },
            '策略历史写入失败，最新变更只保存在内存中。重启前请检查存储目录权限和可用空间。') : null,
          listing && listing.available === false
            ? h('p', { className: 'ta-detail-text ta-apply-warn' }, listing.reason || '策略版本历史暂不可用。')
            : null,
          template ? h('div', { className: 'ta-templates' }, ...templates.map((item) => h('button', {
            key: item.id, className: 'ta-template', type: 'button', 'aria-pressed': template === item, onClick: () => setTemplateId(item.id)
          }, h('strong', null, item.name), h('small', null, item.maxCalls ? item.maxCalls + ' 次 · ' + formatCount(item.maxTokens) + ' Token' : '关闭自动续期'))))
          : loading && !versions.length
            ? h('div', { className: 'ta-loading' }, h('span', { className: 'ta-spinner' }), h('span', null, '正在读取策略版本…'))
            : !versions.length
              ? h('div', { className: 'ta-empty ta-empty-compact' },
                  h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'clock', size: 18 })),
                  h('strong', null, '还没有策略版本'),
                  h('span', null, '插件启动或重载后会在这里登记当前生效配置。')
                )
              : h('div', { className: 'ta-version-list' },
                  ...versions.map((item) => h('button', {
                    key: item.id,
                    type: 'button',
                    className: 'ta-version-item' + (selected && selected.id === item.id ? ' is-active' : ''),
                    'aria-pressed': selected && selected.id === item.id ? 'true' : 'false',
                    onClick: () => setSelectedId(item.id)
                  },
                    h('span', { className: 'ta-version-id' }, item.id),
                    h('span', { className: 'ta-version-info' },
                      h('span', { className: 'ta-version-title' },
                        (item.changeCount > 0 ? '相对上一版 ' + item.changeCount + ' 处变更' : '初始版本 / 与上一版无结构差异'),
                        item.isCurrent ? h('span', { className: 'ta-version-now' }, '当前生效') : null
                      ),
                      h('span', { className: 'ta-version-meta' }, '创建 ' + formatDateTime(item.createdAt) + ' · 最近生效 ' + formatDateTime(item.lastSeenAt) + ' · 指纹 ' + item.shortHash)
                    )
                  ))
                )
        ),
        selected
          ? h('section', { className: 'ta-card', style: { marginTop: '12px' } },
                    h('div', { className: 'ta-card-head' },
                      h('div', null,
                        h('h2', { className: 'ta-card-title' }, template ? template.name + ' · 模板预览' : selected.id + (selected.isCurrent ? ' · 当前生效配置' : ' · 历史版本')),
                        h('p', { className: 'ta-card-desc' }, template
                          ? (template.maxCalls ? '目标场景：' + template.id : '影响所有场景的预算续期')
                          : '创建于 ' + formatDateTime(selected.createdAt) + ' · 最近生效 ' + formatDateTime(selected.lastSeenAt) + ' · 指纹 ' + selected.shortHash)
                      ),
                      h('button', {
                        type: 'button',
                        className: 'ta-btn ta-btn-primary',
                        disabled: loading || planLoading || !selected.id,
                        onClick: requestRollbackPlan
                      }, planLoading ? '正在回放…' : template ? '预览模板并回放' : (displayedPlan ? '重新生成回滚覆盖块' : '生成回滚覆盖块并回放'))
                    ),
                    selected.changeCount > 0 && Array.isArray(selected.changes) && selected.changes.length
                      ? renderChanges(selected.changes, '这个版本相对上一版本改了什么')
                      : null,
                    template ? h('p', { className: 'ta-detail-text ta-quiet' }, '预览不会应用配置。请确认变更范围后再复制覆盖块。')
                    : selected.isCurrent
                      ? h('p', { className: 'ta-detail-text ta-quiet', style: { marginTop: '8px' } }, '它描述的就是当前生效配置；在这里生成覆盖块会提示「无需回滚」。')
                      : h('p', { className: 'ta-detail-text ta-quiet', style: { marginTop: '8px' } }, '回滚不会自动改配置：只会生成下方可直接粘贴的完整覆盖块，由你粘贴到 profile 的 cordis.patch.yml 并重载 DSH。'),
                    planError ? h('p', { className: 'ta-detail-text ta-apply-warn', role: 'alert' }, planError) : null,
                    displayedPlan && displayedPlan.available === false
                      ? h('p', { className: 'ta-detail-text ta-apply-warn' }, displayedPlan.reason || '这条版本没有可用的回滚方案。')
                      : null,
                    displayedPlan && displayedPlan.available !== false
                      ? h('div', { className: 'ta-apply' },
                          h(PolicyImpact, { impact: displayedPlan.impact }),
                          displayedPlan.warnings && displayedPlan.warnings.length
                            ? h('ul', { className: 'ta-apply-notes' }, ...displayedPlan.warnings.map((item, index) => h('li', { key: 'warn:' + index }, item)))
                            : null,
                          displayedPlan.changes && displayedPlan.changes.length
                            ? renderChanges(displayedPlan.changes, template ? '模板会改哪些字段' : '回滚会改哪些字段 · 从当前生效配置改到 ' + selected.id)
                            : null,
                          displayedPlan.diff
                            ? h('div', { className: 'ta-apply-block' },
                                h('small', null, '配置 diff · 减号是当前配置，加号是目标配置'),
                                h('pre', { className: 'ta-codebox ta-apply-diff' }, displayedPlan.diff)
                              )
                            : null,
                          displayedPlan.applyYaml
                            ? h('div', { className: 'ta-apply-block' },
                                h('div', { className: 'ta-apply-bar' },
                                  h('small', { style: { margin: 0 } }, (template ? template.name : '回滚到 ' + selected.id) + ' 的完整配置覆盖块'),
                                  h('button', { type: 'button', className: 'ta-btn', onClick: copyRollbackYaml }, copied ? '已复制' : '复制覆盖块')
                                ),
                                h('pre', { className: 'ta-codebox ta-apply-yaml' }, displayedPlan.applyYaml),
                                h('p', { className: 'ta-detail-text', style: { color: 'var(--ta-muted)' } }, '把整段追加到 profile 的 cordis.patch.yml 末尾（或替换已有的 tools-access 覆盖块）后重载 DSH。重载时插件会把这份配置登记为一个新版本；本看板不会写入任何配置。')
                              )
                            : null
                        )
                      : null
            )
          : null
      );
    }

    async function apiRequest(path, options = {}) {
      const hasBody = options.body !== undefined && options.body !== null;
      let response;
      try {
        response = await fetch(API_BASE + path, {
          credentials: 'same-origin',
          cache: 'no-store',
          ...options,
          headers: {
            Accept: 'application/json',
            ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
            ...(options.headers || {})
          }
        });
      } catch (networkError) {
        const reason = networkError && networkError.message ? networkError.message : '网络不可用';
        throw new Error('无法连接到工具访问服务（' + reason + '）');
      }

      let payload = null;
      let text = '';
      try {
        text = await response.text();
        payload = text ? JSON.parse(text) : null;
      } catch {
        payload = null;
      }

      if (!response.ok || !payload || payload.ok !== true) {
        const detail = payload && payload.error;
        const message = typeof detail === 'string'
          ? detail
          : detail && typeof detail.message === 'string'
            ? detail.message
            : payload && typeof payload.message === 'string'
              ? payload.message
              : '服务返回异常（HTTP ' + response.status + '）';
        const error = new Error(message);
        error.code = payload && payload.code ? String(payload.code) : '';
        error.status = response.status;
        throw error;
      }

      return payload.data;
    }

    const CONSOLE_TABS = [
      { id: 'overview', label: '总览', icon: 'shield' },
      { id: 'monitor', label: '运行监控', icon: 'activity' },
      { id: 'tools', label: '工具清单', icon: 'grid' },
      { id: 'simulate', label: '调用预演', icon: 'play' },
      { id: 'audit', label: '调用记录', icon: 'fileText' },
      { id: 'versions', label: '策略版本', icon: 'clock' }
    ];

    function AccessConsoleBody({ sessionTitles }) {
      const titles = sessionTitles || EMPTY_SESSION_TITLES;
      const [snapshot, setSnapshot] = useState(null);
      const [loading, setLoading] = useState(true);
      const [refreshing, setRefreshing] = useState(false);
      const [error, setError] = useState('');
      const [tab, setTab] = useState('overview');
      const [selectedSessionId, setSelectedSessionId] = useState('');
      const [autoRefresh, setAutoRefresh] = useState(true);
      const [refreshTick, setRefreshTick] = useState(0);
      const [now, setNow] = useState(() => Date.now());
      const [updatedAt, setUpdatedAt] = useState(null);
      const [focusAuditKey, setFocusAuditKey] = useState(null);
      const busyRef = useRef(false);
      const hasSnapshotRef = useRef(false);

      const load = useCallback(async (options = {}) => {
        if (busyRef.current) return;
        busyRef.current = true;
        const silent = Boolean(options.silent) && hasSnapshotRef.current;
        if (silent) setRefreshing(true);
        else setLoading(true);
        try {
          const data = await apiRequest('/overview');
          if (!data || Array.isArray(data) || typeof data !== 'object') {
            throw new Error('工具访问服务返回了无法识别的快照格式');
          }
          hasSnapshotRef.current = true;
          setSnapshot(data);
          setError('');
          setUpdatedAt(Date.now());
          setNow(Date.now());
        } catch (err) {
          setError(err && err.message ? err.message : String(err || '未知错误'));
        } finally {
          busyRef.current = false;
          setLoading(false);
          setRefreshing(false);
        }
      }, []);

      useEffect(() => {
        load();
      }, [load]);

      useEffect(() => {
        if (!autoRefresh) return undefined;
        const timer = window.setInterval(() => {
          if (typeof document === 'undefined' || document.visibilityState !== 'hidden') {
            load({ silent: true });
          }
        }, 20000);
        return () => window.clearInterval(timer);
      }, [autoRefresh, load]);

      useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 30000);
        return () => window.clearInterval(timer);
      }, []);

      // 会话被删除/归档后快照会移除它：清掉已失效的选中项，避免继续指向旧会话。
      useEffect(() => {
        if (!selectedSessionId || !snapshot || !Array.isArray(snapshot.sessions)) return;
        if (!snapshot.sessions.some((session) => session.id === selectedSessionId)) setSelectedSessionId('');
      }, [snapshot, selectedSessionId]);

      const sessions = snapshot && Array.isArray(snapshot.sessions) ? snapshot.sessions : [];
      const tools = snapshot && Array.isArray(snapshot.tools) ? snapshot.tools : [];
      const audit = snapshot && Array.isArray(snapshot.audit) ? snapshot.audit : [];
      const selectedSession = sessions.find((session) => session.id === selectedSessionId) || sessions[0] || null;
      const version = snapshot && snapshot.version ? snapshot.version : '—';

      const handleSelectSession = useCallback((session) => {
        // Overview / FocusCard 传入会话对象，而工具目录的 <select> 只传会话 ID。
        const nextId = typeof session === 'string' ? session : session && session.id ? session.id : '';
        setSelectedSessionId(nextId);
      }, []);

      const handleOpenAudit = useCallback((key) => {
        setFocusAuditKey(key || null);
        setTab('audit');
      }, []);

      const handleFocusHandled = useCallback(() => {
        setFocusAuditKey(null);
      }, []);

      const handleOpenExplore = useCallback(() => setTab('tools'), []);
      const handleOpenSimulate = useCallback(() => setTab('simulate'), []);

      const handleRefresh = useCallback(() => {
        setRefreshTick((tick) => tick + 1);
        load({ silent: true });
      }, [load]);

      const handleTabKeyDown = (event) => {
        const index = CONSOLE_TABS.findIndex((item) => item.id === tab);
        let next = -1;
        if (event.key === 'ArrowRight') next = (index + 1) % CONSOLE_TABS.length;
        else if (event.key === 'ArrowLeft') next = (index - 1 + CONSOLE_TABS.length) % CONSOLE_TABS.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = CONSOLE_TABS.length - 1;
        if (next < 0) return;
        event.preventDefault();
        const nextId = CONSOLE_TABS[next].id;
        setTab(nextId);
        const buttons = event.currentTarget.querySelectorAll('[role="tab"]');
        if (buttons[next]) buttons[next].focus();
      };

      if (!snapshot && loading) {
        return h('div', { className: 'ta-root', 'data-dsh-tools-access': '' },
          h('div', { className: 'ta-shell' },
            h('div', { className: 'ta-loading', role: 'status', 'aria-live': 'polite' },
              h('span', { className: 'ta-spinner', 'aria-hidden': true }),
              h('strong', { style: { color: 'var(--ta-text)', fontSize: '14px' } }, '正在读取 Ai工具门禁看板'),
              h('span', null, '正在整理工具来源、会话权限与调用记录…')
            )
          )
        );
      }

      if (!snapshot) {
        return h('div', { className: 'ta-root', 'data-dsh-tools-access': '' },
          h('div', { className: 'ta-shell' },
            h('div', { className: 'ta-card' },
              h('div', { className: 'ta-error-state', role: 'alert' },
                h('span', { className: 'ta-empty-icon' }, h(Icon, { name: 'alertTriangle', size: 24 })),
                h('h2', null, '暂时无法读取 Ai工具门禁看板'),
                h('p', null, error || '请确认工具访问插件已启用，或稍后重试。'),
                h('button', {
                  type: 'button',
                  className: 'ta-btn ta-btn-primary',
                  onClick: () => load(),
                  disabled: loading
                },
                  h(Icon, { name: 'refresh', size: 14, className: loading ? 'ta-spin' : '' }),
                  loading ? '正在重试…' : '重新读取'
                )
              )
            )
          )
        );
      }

      const counts = { tools: tools.length, audit: audit.length };
      const activeLabel = CONSOLE_TABS.find((item) => item.id === tab)?.label || '总览';

      return h('div', { className: 'ta-root', 'data-dsh-tools-access': '' },
        h('div', { className: 'ta-shell' },
          h('header', { className: 'ta-hero' },
            h('div', { className: 'ta-hero-top' },
              h('div', { className: 'ta-brand' },
                h('span', { className: 'ta-mark' }, h(Icon, { name: 'shield', size: 29 })),
                h('div', { className: 'ta-brand-copy' },
                  h('p', { className: 'ta-kicker' },
                    h('span', { className: 'ta-kicker-dot', 'aria-hidden': true }),
                    h('span', null, 'DSH TOOLS ACCESS'),
                    h('span', { className: 'ta-version' }, 'v' + version)
                  ),
                  h('h1', null, 'Ai工具门禁看板'),
                  h('p', { className: 'ta-subtitle' }, '看清 AI 用了哪个插件的哪个工具，以及为什么可以调用、需要批准或被拦截。')
                )
              ),
              h('div', { className: 'ta-hero-actions' },
                h('button', {
                  type: 'button',
                  className: 'ta-btn ta-auto',
                  'aria-pressed': autoRefresh ? 'true' : 'false',
                  title: autoRefresh ? '每 20 秒同步看板，监控页每 3 秒更新运行状态；点击暂停' : '自动同步已暂停；点击恢复',
                  onClick: () => setAutoRefresh((value) => !value)
                },
                  h('span', { className: 'ta-auto-dot', 'aria-hidden': true }),
                  autoRefresh ? (tab === 'monitor' ? '监控同步 · 3s' : '自动同步 · 20s') : '已暂停同步'
                ),
                h('button', {
                  type: 'button',
                  className: 'ta-btn ta-btn-primary',
                  onClick: handleRefresh,
                  disabled: refreshing || loading
                },
                  h(Icon, { name: 'refresh', size: 14, className: refreshing ? 'ta-spin' : '' }),
                  refreshing ? '同步中…' : '刷新数据'
                )
              )
            ),
            h('div', { className: 'ta-hero-meta' },
              h('span', null, '数据更新于 ' + formatClock(snapshot.generatedAt || updatedAt, now)),
              h('i', { 'aria-hidden': true }),
              h('span', null, sessions.length + ' 个活跃会话'),
              h('i', { 'aria-hidden': true }),
              h('span', null, tools.length + ' 个工具'),
              h('i', { 'aria-hidden': true }),
              h('span', null, '只读 · 不会调用工具')
            )
          ),

          error
            ? h('div', { className: 'ta-banner', role: 'alert' },
                h('div', { className: 'ta-banner-content' },
                  h(Icon, { name: 'alertTriangle', size: 16 }),
                  h('span', null, '暂时同步不上：' + error + '。当前展示的是 ' + timeAgo(updatedAt || snapshot.generatedAt, now) + ' 的数据。')
                ),
                h('button', { type: 'button', className: 'ta-btn', onClick: handleRefresh, disabled: refreshing }, '重试')
              )
            : null,

          h('div', { className: 'ta-tabs', role: 'tablist', 'aria-label': '工具访问视图', onKeyDown: handleTabKeyDown },
            ...CONSOLE_TABS.map((item) => h('button', {
              key: item.id,
              id: 'ta-tab-' + item.id,
              type: 'button',
              role: 'tab',
              className: 'ta-tab',
              'aria-selected': tab === item.id ? 'true' : 'false',
              'aria-controls': 'ta-panel-' + item.id,
              tabIndex: tab === item.id ? 0 : -1,
              onClick: () => setTab(item.id)
            },
              h(Icon, { name: item.icon, size: 15 }),
              h('span', null, item.label),
              counts[item.id] != null
                ? h('span', { className: 'ta-tab-count', 'aria-label': counts[item.id] + ' 项' }, counts[item.id])
                : null
            ))
          ),

          h('div', {
            id: 'ta-panel-' + tab,
            role: 'tabpanel',
            'aria-labelledby': 'ta-tab-' + tab,
            'aria-label': activeLabel,
            tabIndex: -1,
            style: { outline: 'none' }
          },
            tab === 'overview'
              ? h(Overview, {
                  key: 'overview',
                  snapshot,
                  session: selectedSession,
                  sessions,
                  onSelectSession: handleSelectSession,
                  onOpenExplore: handleOpenExplore,
                  onOpenSimulate: handleOpenSimulate,
                  onOpenAudit: handleOpenAudit,
                  now,
                  sessionTitles: titles
                })
              : tab === 'monitor'
                ? h(MonitorView, { autoRefresh, refreshTick, sessionTitles: titles, week: snapshot.usage?.week })
              : tab === 'tools'
                ? h(ExploreView, {
                    key: 'tools',
                    snapshot,
                    session: selectedSession,
                    sessions,
                    onSelectSession: handleSelectSession,
                    now,
                    sessionTitles: titles
                  })
                : tab === 'simulate'
                  ? h(SimulationView, { key: 'simulate', session: selectedSession, sessionTitles: titles })
                  : tab === 'audit'
                    ? h(AuditView, {
                        key: 'audit',
                        audit,
                        remediation: snapshot.remediation,
                        loading: refreshing,
                        onRefresh: handleRefresh,
                        focusAuditKey,
                        onFocusHandled: handleFocusHandled,
                        now,
                        sessionTitles: titles
                      })
                    : h(VersionsView, { key: 'versions', now })
          ),

          h('footer', { className: 'ta-footer' },
            h('span', null, h('b', null, 'Ai工具门禁看板'), ' · 看清每次工具调用来自哪个插件、为什么被允许或拦截'),
            h('span', null, '只读视图，不会调用工具 · 修改规则请到插件配置 · v' + version)
          )
        )
      );
    }

    /** 读取宿主会话列表里的标题；只在 useSessions 存在时挂载，避免条件调用 Hook。 */
    function selectSessionTitles(state) {
      return state && state.byId ? state.byId : EMPTY_SESSION_TITLES;
    }

    function AccessConsoleWithSessions({ useSessions }) {
      const sessionTitles = useSessions(selectSessionTitles);
      return h(AccessConsoleBody, { sessionTitles: sessionTitles || EMPTY_SESSION_TITLES });
    }

    /**
     * main 槽位组件会收到宿主注入的标准属性。旧宿主没有 useSessions 时仍按原样显示短 ID。
     */
    function AccessConsole(props) {
      const useSessions = props && typeof props.useSessions === 'function' ? props.useSessions : null;
      return useSessions
        ? h(AccessConsoleWithSessions, { useSessions })
        : h(AccessConsoleBody, { sessionTitles: EMPTY_SESSION_TITLES });
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ensureStyles();
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'tools-access',
          order: 30,
          label: () => 'Ai工具门禁'
        }, SidebarIcon));
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'tools-access'
        }, AccessConsole));
      }
    };
  }
});
