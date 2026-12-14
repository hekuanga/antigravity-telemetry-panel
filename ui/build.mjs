import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outHtml = path.resolve(__dirname, '..', 'panel.html');

const result = await build({
  entryPoints: [path.join(__dirname, 'app.ts')],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['es2020'],
  write: false,
});

const jsCode = result.outputFiles[0].text;

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>用量监控</title>
<style>
  :root {
    --canvas: #f4f5f7;
    --surface: var(--color-background-primary, #ffffff);
    --surface-subtle: var(--color-background-secondary, #f8f9fb);
    --fg: var(--color-text-primary, #1f2328);
    --fg2: var(--color-text-secondary, #59636e);
    --bd: var(--color-border-primary, rgba(15, 23, 42, 0.09));
    --shadow-card: 0 1px 2px rgba(15, 23, 42, 0.05), 0 3px 10px rgba(15, 23, 42, 0.04);
    --shadow-hero: 0 2px 4px rgba(15, 23, 42, 0.06), 0 6px 16px rgba(15, 23, 42, 0.06);
    --font: var(--font-sans, system-ui, -apple-system, "Segoe UI", sans-serif);
  }
  [data-theme="dark"] {
    --canvas: var(--color-background-secondary, #16181d);
    --surface: var(--color-background-primary, #1f2229);
    --surface-subtle: rgba(255, 255, 255, 0.045);
    --fg: var(--color-text-primary, #e6edf3);
    --fg2: var(--color-text-secondary, #9aa4b2);
    --bd: var(--color-border-primary, rgba(255, 255, 255, 0.1));
    --shadow-card: 0 1px 3px rgba(0, 0, 0, 0.28), 0 4px 12px rgba(0, 0, 0, 0.2);
    --shadow-hero: 0 2px 6px rgba(0, 0, 0, 0.36), 0 8px 20px rgba(0, 0, 0, 0.26);
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: var(--canvas);
    color: var(--fg);
    font-family: var(--font);
    font-size: 12.5px;
    line-height: 1.45;
    overflow-x: hidden;
  }
  button:focus-visible,
  select:focus-visible,
  input:focus-visible {
    outline: 2px solid #3b82f6;
    outline-offset: 1px;
  }
  #app {
    padding: 8px 10px 10px;
    max-width: 720px;
    margin: 0 auto;
  }
  .hidden { display: none !important; }

  /* Persistent top chrome */
  .top-chrome {
    margin-bottom: 7px;
  }
  .toolbar {
    display: flex;
    gap: 5px;
    align-items: center;
    margin-bottom: 6px;
  }
  .toolbar select {
    flex: 1;
    min-width: 0;
    height: 26px;
    padding: 0 7px;
    border-radius: 7px;
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 11.5px;
    outline: none;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .icon-btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 26px;
    padding: 0 9px;
    border-radius: 7px;
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .icon-btn:hover { background: var(--surface-subtle); }
  .icon-btn.active {
    border-color: rgba(16, 185, 129, 0.45);
    color: #059669;
  }
  [data-theme="dark"] .icon-btn.active {
    border-color: rgba(52, 211, 153, 0.45);
    color: #34d399;
  }
  .status-dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--fg2);
    opacity: 0.45;
  }
  .icon-btn.active .status-dot {
    background: #10b981;
    opacity: 1;
  }

  /* Segmented navigation tabs */
  .nav-tabs {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 3px;
    padding: 3px;
    border-radius: 8px;
    background: rgba(15, 23, 42, 0.05);
    border: 1px solid var(--bd);
  }
  [data-theme="dark"] .nav-tabs {
    background: rgba(255, 255, 255, 0.04);
  }
  .nav-tab {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 4px;
    height: 24px;
    border: none;
    border-radius: 6px;
    background: transparent;
    color: var(--fg2);
    font-size: 11.5px;
    font-weight: 500;
    cursor: pointer;
    white-space: nowrap;
  }
  .nav-tab:hover { color: var(--fg); }
  .nav-tab.active {
    background: var(--surface);
    color: var(--fg);
    font-weight: 600;
    box-shadow: 0 1px 3px rgba(15, 23, 42, 0.08);
  }
  .tab-count {
    font-size: 10px;
    color: var(--fg2);
    font-variant-numeric: tabular-nums;
  }
  .tab-badge {
    padding: 0 5px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 600;
    line-height: 1.45;
  }
  .tab-badge.warn {
    background: rgba(245, 158, 11, 0.16);
    color: #b45309;
  }
  [data-theme="dark"] .tab-badge.warn {
    color: #fbbf24;
  }

  /* Slim meta status strip */
  .meta-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin-bottom: 7px;
    font-size: 11px;
    color: var(--fg2);
  }
  .meta-left {
    display: flex;
    align-items: center;
    gap: 4px;
    min-width: 0;
  }
  .meta-right {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
  }
  .model-pill {
    padding: 1.5px 7px;
    border-radius: 999px;
    background: var(--surface);
    border: 1px solid var(--bd);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-size: 10.5px;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .time-text {
    font-size: 10px;
    color: var(--fg2);
    font-variant-numeric: tabular-nums;
  }
  .price-src {
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 500;
    white-space: nowrap;
  }
  .src-local { background: rgba(59, 130, 246, 0.1); color: #2563eb; }
  .src-online { background: rgba(16, 185, 129, 0.12); color: #059669; }
  .src-default { background: rgba(245, 158, 11, 0.14); color: #b45309; }
  [data-theme="dark"] .src-local { color: #60a5fa; }
  [data-theme="dark"] .src-online { color: #34d399; }
  [data-theme="dark"] .src-default { color: #fbbf24; }

  .sec-badge {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-size: 10.5px;
    color: var(--fg2);
    background: var(--surface);
    border: 1px solid var(--bd);
    padding: 1px 7px;
    border-radius: 999px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .sec-badge.running {
    color: #2563eb;
    background: rgba(59, 130, 246, 0.1);
    border-color: rgba(59, 130, 246, 0.25);
  }
  [data-theme="dark"] .sec-badge.running {
    color: #60a5fa;
  }
  .pulse {
    display: inline-block;
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: #3b82f6;
    animation: pulse 1.2s ease-in-out infinite;
  }
  @keyframes pulse {
    0%, 100% { opacity: 1; }
    50% { opacity: 0.3; }
  }
  @media (prefers-reduced-motion: reduce) {
    .pulse { animation: none; }
    .progress-bar { transition: none; }
  }

  /* Panel cards: seamless vs cards theme */
  .panel-card {
    background: var(--surface);
    border-radius: 10px;
    margin-bottom: 8px;
    box-shadow: var(--shadow-card);
    border: 1px solid transparent;
  }
  [data-theme="dark"] .theme-seamless .panel-card {
    border-color: rgba(255, 255, 255, 0.06);
  }
  .theme-cards .panel-card {
    border-color: var(--bd);
  }
  .sec-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 5px;
  }
  .sec-title {
    font-size: 11px;
    font-weight: 600;
    color: var(--fg2);
  }
  .sec-note {
    font-size: 10.5px;
    color: var(--fg2);
    font-variant-numeric: tabular-nums;
  }

  /* Hero card + optional inline context footer */
  .hero {
    padding: 10px 12px;
    box-shadow: var(--shadow-hero);
  }
  .hero-metrics {
    display: grid;
    grid-template-columns: 1.15fr 1fr 0.95fr;
    gap: 8px;
    align-items: end;
  }
  .metric { min-width: 0; }
  .m-label {
    font-size: 10.5px;
    color: var(--fg2);
    margin-bottom: 1px;
  }
  .m-val {
    font-size: 16px;
    font-weight: 700;
    line-height: 1.18;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .metric-primary .m-val {
    font-size: 20px;
  }
  .m-sub {
    margin-top: 2px;
    font-size: 10px;
    color: var(--fg2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cost-turn { color: #d97706; }
  [data-theme="dark"] .cost-turn { color: #fbbf24; }
  .hl-cyan { color: #0891b2; }
  [data-theme="dark"] .hl-cyan { color: #22d3ee; }

  .ctx-box {
    padding: 8px 12px;
  }
  .ctx-inline {
    margin-top: 9px;
    padding-top: 8px;
    border-top: 1px solid var(--bd);
  }
  .ctx-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 5px;
  }
  .ctx-num {
    font-size: 11.5px;
    color: var(--fg2);
  }
  .ctx-num b { color: var(--fg); font-weight: 700; }
  .ctx-pct-ok { color: #059669; font-weight: 600; }
  .ctx-pct-warn { color: #d97706; font-weight: 600; }
  .ctx-pct-danger { color: #dc2626; font-weight: 600; }
  [data-theme="dark"] .ctx-pct-ok { color: #34d399; }
  [data-theme="dark"] .ctx-pct-warn { color: #fbbf24; }
  [data-theme="dark"] .ctx-pct-danger { color: #f87171; }
  .progress {
    height: 5px;
    border-radius: 999px;
    background: rgba(128, 128, 128, 0.16);
    overflow: hidden;
  }
  .progress-bar {
    height: 100%;
    border-radius: 999px;
    transition: width 0.25s ease;
  }
  .bar-ok { background: #10b981; }
  .bar-warn { background: #f59e0b; }
  .bar-danger { background: #ef4444; }

  /* Horizontal compare band (seamless session + today) */
  .compare-band {
    display: grid;
    grid-template-columns: 1fr 1px 1fr;
    align-items: stretch;
    padding: 8px 10px;
    gap: 8px;
  }
  .cmp-sep {
    background: var(--bd);
    margin: 2px 0;
  }
  .cmp-col {
    min-width: 0;
    padding: 2px 3px;
  }
  .cmp-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 4px;
    margin-bottom: 2px;
  }
  .cmp-val {
    font-size: 14px;
    font-weight: 700;
    color: var(--fg);
    line-height: 1.25;
  }
  .cmp-sub {
    margin-top: 2px;
    font-size: 10px;
    color: var(--fg2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  /* Detailed session & today card modes */
  .session-box {
    padding: 8px 11px;
  }
  .session-metrics {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
    gap: 6px;
    margin-bottom: 5px;
  }
  .s-item {
    display: flex;
    flex-direction: column;
    gap: 1px;
    min-width: 0;
  }
  .s-label { font-size: 10.5px; color: var(--fg2); }
  .s-val { font-size: 13px; font-weight: 600; color: var(--fg); white-space: nowrap; }
  .token-split {
    padding-top: 6px;
    border-top: 1px dashed var(--bd);
    font-size: 10.5px;
    color: var(--fg2);
  }
  .today-bar {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin-top: 7px;
    padding: 5px 8px;
    border-radius: 6px;
    background: var(--surface-subtle);
    border: 1px solid var(--bd);
    font-size: 11px;
  }
  .today-solo {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    padding: 8px 11px;
    font-size: 11px;
  }
  .today-label {
    color: var(--fg2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .today-val { color: var(--fg2); white-space: nowrap; }
  .today-val b { color: var(--fg); font-weight: 700; }

  /* Records & detail tables */
  .steps-wrap {
    overflow: hidden;
    margin-bottom: 0;
  }
  .steps-title {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 6px 10px;
    background: var(--surface-subtle);
    border-bottom: 1px solid var(--bd);
    font-size: 11px;
    font-weight: 600;
    color: var(--fg2);
  }
  .steps-actions {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .steps-tabs {
    display: inline-flex;
    align-items: center;
    gap: 3px;
  }
  .tab-btn {
    border: none;
    background: transparent;
    color: var(--fg2);
    font-size: 11px;
    font-weight: 500;
    padding: 2px 7px;
    border-radius: 5px;
    cursor: pointer;
  }
  .tab-btn:hover { color: var(--fg); }
  .tab-btn.active {
    background: var(--surface);
    color: var(--fg);
    font-weight: 600;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.08);
  }
  .filter-pill {
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg2);
    font-size: 10px;
    padding: 2px 7px;
    border-radius: 999px;
    cursor: pointer;
  }
  .filter-pill.active {
    border-color: #3b82f6;
    background: rgba(59, 130, 246, 0.12);
    color: #2563eb;
    font-weight: 600;
  }
  [data-theme="dark"] .filter-pill.active { color: #60a5fa; }
  .link-btn {
    border: none;
    background: transparent;
    color: #2563eb;
    font-size: 11px;
    font-weight: 500;
    cursor: pointer;
    padding: 2px 3px;
  }
  [data-theme="dark"] .link-btn { color: #60a5fa; }
  .legend {
    font-weight: 400;
    font-size: 10px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 11px;
  }
  th, td {
    padding: 3.5px 4px;
    border-bottom: 1px solid var(--bd);
    text-align: left;
  }
  th:first-child, td:first-child { padding-left: 9px; }
  th:last-child, td:last-child { padding-right: 9px; }
  th { color: var(--fg2); font-weight: 500; font-size: 10.5px; }
  tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: var(--surface-subtle); }
  tr.cur-turn { background: rgba(59, 130, 246, 0.07); }
  tr.cur-turn:hover { background: rgba(59, 130, 246, 0.11); }
  tr.cur-turn td:first-child { box-shadow: inset 3px 0 0 #3b82f6; }
  .col-time { color: var(--fg2); font-size: 10.5px; }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
  .nowrap { white-space: nowrap; }
  .right { text-align: right; }
  .cp-mini {
    display: inline-block;
    margin-left: 3px;
    padding: 0 3px;
    border-radius: 3px;
    font-size: 9px;
    background: rgba(14, 165, 233, 0.14);
    color: #0284c7;
    vertical-align: middle;
  }
  .tier-mini {
    display: inline-block;
    margin-left: 3px;
    padding: 0 3px;
    border-radius: 3px;
    font-size: 9px;
    background: rgba(239, 68, 68, 0.12);
    color: #dc2626;
    vertical-align: middle;
  }
  .hit-low { color: #d97706; font-weight: 600; }
  [data-theme="dark"] .hit-low { color: #fbbf24; }
  .pager {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    padding: 5px 9px;
    border-top: 1px solid var(--bd);
    background: var(--surface-subtle);
    font-size: 10.5px;
    color: var(--fg2);
  }
  .pager button {
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 10.5px;
    padding: 2px 8px;
    border-radius: 5px;
    cursor: pointer;
  }
  .pager button:disabled { opacity: 0.45; cursor: default; }
  .pager-jump {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .page-input {
    width: 38px;
    padding: 1px 4px;
    border-radius: 4px;
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 10.5px;
    text-align: center;
    outline: none;
  }
  .page-input:focus { border-color: #3b82f6; }

  /* Model share distribution list */
  .model-dist-list {
    padding: 6px 10px 8px;
    display: flex;
    flex-direction: column;
    gap: 8px;
  }
  .model-item {
    padding: 4px 5px;
    border-radius: 6px;
  }
  .model-item-top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    font-size: 11.5px;
    margin-bottom: 4px;
  }
  .model-item-name {
    font-weight: 600;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .model-item-cost {
    font-weight: 700;
    color: var(--fg);
    flex-shrink: 0;
  }
  .model-bar-track {
    height: 4px;
    border-radius: 999px;
    background: rgba(128, 128, 128, 0.14);
    overflow: hidden;
    margin-bottom: 3px;
  }
  .model-bar-fill {
    height: 100%;
    border-radius: 999px;
    background: #3b82f6;
  }
  .model-item-sub {
    display: flex;
    justify-content: space-between;
    font-size: 10px;
    color: var(--fg2);
  }

  /* Empty state */
  .empty, .empty-cell {
    text-align: center;
    padding: 20px 10px;
    color: var(--fg2);
  }
  .empty-state {
    padding: 22px 14px;
    text-align: center;
  }
  .empty-title {
    font-size: 12.5px;
    font-weight: 600;
    color: var(--fg);
    margin-bottom: 4px;
  }
  .empty-desc {
    font-size: 11px;
    color: var(--fg2);
    margin-bottom: 12px;
  }
  .empty-actions {
    display: flex;
    justify-content: center;
    gap: 8px;
  }
  .empty-actions button {
    padding: 5px 12px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
  }
  .empty-actions button.primary-btn {
    background: #2563eb;
    border-color: #2563eb;
    color: #ffffff;
  }

  /* Settings view */
  .settings-view {
    display: flex;
    flex-direction: column;
    gap: 7px;
  }
  .settings-card {
    background: var(--surface);
    border: 1px solid var(--bd);
    border-radius: 10px;
    padding: 8px 10px;
    box-shadow: var(--shadow-card);
  }
  .custom-tag {
    padding: 0 6px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 600;
    background: rgba(59, 130, 246, 0.12);
    color: #2563eb;
  }
  [data-theme="dark"] .custom-tag { color: #60a5fa; }
  .preset-bar {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 5px;
    margin-bottom: 6px;
  }
  .preset-btn {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 1px;
    padding: 4.5px 4px;
    border-radius: 7px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    font-weight: 600;
    cursor: pointer;
  }
  .preset-btn small {
    font-size: 9.5px;
    font-weight: 400;
    color: var(--fg2);
  }
  .preset-btn.active {
    border-color: #3b82f6;
    background: rgba(59, 130, 246, 0.1);
    color: #2563eb;
  }
  [data-theme="dark"] .preset-btn.active { color: #60a5fa; }
  .sub-label {
    font-size: 10px;
    color: var(--fg2);
    margin: 5px 0 3px;
  }
  .mod-list {
    display: flex;
    flex-direction: column;
    gap: 3px;
  }
  .mod-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 3px 6px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
  }
  .mod-check {
    display: flex;
    align-items: center;
    gap: 6px;
    min-width: 0;
    flex: 1;
    cursor: pointer;
  }
  .mod-check input {
    margin: 0;
    accent-color: #2563eb;
    cursor: pointer;
    flex-shrink: 0;
  }
  .mod-name {
    font-size: 11px;
    font-weight: 600;
    color: var(--fg);
    white-space: nowrap;
    flex-shrink: 0;
  }
  .mod-desc {
    font-size: 9.5px;
    color: var(--fg2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .mod-arrows {
    display: inline-flex;
    gap: 3px;
    flex-shrink: 0;
  }
  .arrow-btn {
    width: 20px;
    height: 20px;
    border-radius: 4px;
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 10.5px;
    line-height: 1;
    cursor: pointer;
    padding: 0;
  }
  .arrow-btn:disabled { opacity: 0.35; cursor: default; }
  .density-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 4px;
  }
  .check-chip {
    display: flex;
    align-items: center;
    gap: 5px;
    padding: 4px 7px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    font-size: 10.5px;
    color: var(--fg);
    cursor: pointer;
    user-select: none;
  }
  .check-chip input { margin: 0; accent-color: #2563eb; cursor: pointer; }
  .settings-compact-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding: 6px 10px;
  }
  .compact-kv {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    flex: 1;
    min-width: 0;
    font-size: 10.5px;
    color: var(--fg2);
  }
  .compact-sep {
    width: 1px;
    height: 18px;
    background: var(--bd);
    flex-shrink: 0;
  }
  .interval-box {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    font-size: 10.5px;
    color: var(--fg2);
  }
  .interval-box input {
    width: 34px;
    padding: 2px 1px;
    border: none;
    background: transparent;
    color: var(--fg);
    font-size: 10.5px;
    font-variant-numeric: tabular-nums;
    text-align: right;
    outline: none;
  }
  .pagesize-controls {
    display: inline-flex;
    align-items: center;
    gap: 4px;
  }
  .pagesize-controls input {
    width: 44px;
    padding: 2px 4px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 10.5px;
    text-align: center;
    outline: none;
  }
  .pagesize-controls button {
    padding: 2px 7px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg2);
    font-size: 10.5px;
    cursor: pointer;
  }
  .pagesize-controls button.active {
    border-color: #3b82f6;
    background: rgba(59, 130, 246, 0.1);
    color: #2563eb;
    font-weight: 600;
  }

  /* Pricing form */
  .drawer-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 5px;
    font-size: 11.5px;
    font-weight: 600;
    color: var(--fg);
  }
  .drawer-title-wrap {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .draft-badge {
    padding: 0 5px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 600;
    background: rgba(245, 158, 11, 0.16);
    color: #b45309;
  }
  [data-theme="dark"] .draft-badge { color: #fbbf24; }
  .drawer-model-info {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin-bottom: 6px;
    padding: 4px 7px;
    border-radius: 6px;
    background: var(--surface-subtle);
    border: 1px solid var(--bd);
    font-size: 11px;
    color: var(--fg);
  }
  .drawer-model-name {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .drawer-meta-badges {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
  .drawer-row {
    display: flex;
    gap: 6px;
    margin-bottom: 6px;
  }
  .drawer-row.four {
    display: grid;
    grid-template-columns: repeat(4, minmax(0, 1fr));
  }
  .drawer-row label {
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .drawer-row label.f-wide { flex: 1; }
  .drawer-row label.f-sm { width: 82px; }
  .drawer-row label span { font-size: 10px; color: var(--fg2); }
  .drawer-row input {
    width: 100%;
    padding: 4px 6px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    outline: none;
  }
  .tier-summary-line {
    font-size: 10px;
    color: var(--fg2);
    margin-bottom: 6px;
  }
  .tier-summary-line.has-tier {
    color: #b45309;
    font-weight: 500;
  }
  [data-theme="dark"] .tier-summary-line.has-tier { color: #fbbf24; }
  .drawer-error {
    margin-bottom: 6px;
    padding: 5px 8px;
    border-radius: 6px;
    background: rgba(239, 68, 68, 0.1);
    border: 1px solid rgba(239, 68, 68, 0.28);
    color: #dc2626;
    font-size: 10.5px;
  }
  [data-theme="dark"] .drawer-error { color: #f87171; }
  .drawer-actions {
    display: flex;
    gap: 6px;
  }
  .drawer-actions button {
    flex: 1;
    padding: 5px 8px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
  }
  .drawer-actions button.primary-btn {
    background: #2563eb;
    border-color: #2563eb;
    color: #ffffff;
    font-weight: 500;
  }
  .drawer-actions button:disabled { opacity: 0.55; cursor: default; }
  .drawer-status {
    margin-top: 5px;
    font-size: 10.5px;
    color: var(--fg2);
  }

  /* Custom provider dropdown & official emerald badge */
  .official-badge {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 600;
    line-height: 1.5;
    background: rgba(16, 185, 129, 0.14);
    color: #059669;
    border: 1px solid rgba(16, 185, 129, 0.3);
    white-space: nowrap;
    flex-shrink: 0;
  }
  [data-theme="dark"] .official-badge {
    background: rgba(16, 185, 129, 0.2);
    color: #34d399;
    border-color: rgba(16, 185, 129, 0.38);
  }
  .official-badge.mini {
    padding: 0 4px;
    font-size: 9px;
    line-height: 1.4;
  }
  .prov-select { position: relative; width: 100%; }
  .prov-trigger {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 4px 7px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
    text-align: left;
  }
  .prov-trigger.open {
    border-color: #10b981;
    box-shadow: 0 0 0 2px rgba(16, 185, 129, 0.14);
  }
  .prov-left {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
  }
  .prov-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    font-weight: 500;
  }
  .prov-right {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    color: var(--fg2);
    font-size: 10.5px;
    flex-shrink: 0;
  }
  .prov-caret { font-size: 9px; opacity: 0.7; }
  .prov-menu {
    position: fixed;
    z-index: 9998;
    max-height: 220px;
    overflow-y: auto;
    overscroll-behavior: contain;
    padding: 4px;
    border-radius: 8px;
    background: var(--surface);
    border: 1px solid var(--bd);
    box-shadow: 0 8px 24px rgba(15, 23, 42, 0.18), 0 2px 6px rgba(15, 23, 42, 0.08);
  }
  .prov-opt {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    width: 100%;
    padding: 5px 7px;
    border: none;
    border-radius: 5px;
    background: transparent;
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
    text-align: left;
  }
  .prov-opt:hover { background: var(--surface-subtle); }
  .prov-opt.active {
    background: rgba(16, 185, 129, 0.12);
    color: #059669;
  }
  [data-theme="dark"] .prov-opt.active {
    background: rgba(16, 185, 129, 0.18);
    color: #34d399;
  }
  .prov-opt-price { font-size: 10.5px; color: var(--fg2); flex-shrink: 0; }

  /* Hover tooltip */
  .tip-target {
    cursor: default;
    border-radius: 6px;
    transition: background-color 0.15s ease;
  }
  .metric.tip-target, .cmp-col.tip-target {
    padding: 3px 4px;
    margin: -3px -4px;
  }
  .metric.tip-target:hover,
  .cmp-col.tip-target:hover,
  .model-item.tip-target:hover {
    background: var(--surface-subtle);
  }
  .tier-badge {
    padding: 1px 5px;
    border-radius: 999px;
    font-size: 9.5px;
    font-weight: 600;
    background: rgba(239, 68, 68, 0.12);
    color: #dc2626;
    white-space: nowrap;
  }
  .hover-tip {
    position: fixed;
    z-index: 9999;
    width: 248px;
    max-width: calc(100vw - 16px);
    padding: 8px 10px;
    border-radius: 9px;
    background: var(--surface);
    color: var(--fg);
    border: 1px solid var(--bd);
    box-shadow: 0 6px 22px rgba(15, 23, 42, 0.16), 0 1px 4px rgba(15, 23, 42, 0.08);
    pointer-events: none;
    font-size: 11px;
    line-height: 1.5;
  }
  .tip-title { font-weight: 600; color: var(--fg); margin-bottom: 5px; font-size: 11.5px; }
  .tip-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    color: var(--fg2);
  }
  .tip-row span:last-child { color: var(--fg); text-align: right; }
  .tip-sep { height: 1px; background: var(--bd); margin: 5px 0; }
  .tip-mini { color: var(--fg); font-size: 11px; line-height: 1.45; }
  .warn-txt { color: #d97706 !important; font-weight: 600; }
</style>
</head>
<body>
<div id="app"></div>
<script>${jsCode}</script>
</body>
</html>
`;

fs.writeFileSync(outHtml, html, 'utf-8');
console.log(`Built ${outHtml} (${html.length} bytes)`);
