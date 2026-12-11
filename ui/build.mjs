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
    --surface-subtle: rgba(255, 255, 255, 0.04);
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
  #app {
    padding: 8px 10px 10px;
    max-width: 720px;
    margin: 0 auto;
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
    padding: 4px 7px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 11.5px;
    outline: none;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .interval-box {
    display: inline-flex;
    align-items: center;
    padding: 0 5px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface);
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
    font-size: 11px;
    color: var(--fg2);
  }
  .interval-box input {
    width: 34px;
    padding: 3px 1px;
    border: none;
    background: transparent;
    color: var(--fg);
    font-size: 11.5px;
    font-variant-numeric: tabular-nums;
    text-align: right;
    outline: none;
  }
  .interval-box input::-webkit-inner-spin-button,
  .interval-box input::-webkit-outer-spin-button {
    opacity: 0.5;
  }
  .toolbar button {
    padding: 4px 9px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface);
    color: var(--fg);
    font-size: 11.5px;
    cursor: pointer;
    white-space: nowrap;
    box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
  }
  .toolbar button.active {
    border-color: #3b82f6;
    color: #3b82f6;
  }
  .toolbar button.warn-btn {
    border-color: rgba(217, 119, 6, 0.5);
    color: #d97706;
  }
  .hidden { display: none !important; }
  .pricing-drawer {
    background: var(--surface);
    border: 1px solid var(--bd);
    border-radius: 10px;
    padding: 7px 10px;
    margin-bottom: 8px;
    box-shadow: var(--shadow-card);
  }
  .drawer-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 4px;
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
    color: #d97706;
  }
  .drawer-model-info {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    margin-bottom: 5px;
    padding: 3px 7px;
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
  .ghost-btn {
    border: none;
    background: transparent;
    color: var(--fg2);
    font-size: 11px;
    cursor: pointer;
    padding: 1px 4px;
  }
  .drawer-row {
    display: flex;
    gap: 6px;
    margin-bottom: 5px;
  }
  .drawer-row.three {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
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
  .drawer-row label.f-sm { width: 76px; }
  .drawer-row label span {
    font-size: 10px;
    color: var(--fg2);
  }
  .drawer-row input,
  .drawer-row select {
    width: 100%;
    padding: 3px 6px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    outline: none;
  }
  .drawer-actions {
    display: flex;
    gap: 6px;
    margin-top: 5px;
  }
  .drawer-actions button {
    flex: 1;
    padding: 4px 8px;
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
  .drawer-actions button:disabled {
    opacity: 0.6;
    cursor: default;
  }
  .drawer-status {
    margin-top: 4px;
    font-size: 10.5px;
    color: var(--fg2);
  }
  .display-grid {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 5px;
    margin-top: 4px;
  }
  .check-chip {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 4px 7px;
    border-radius: 6px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    font-size: 11px;
    color: var(--fg);
    cursor: pointer;
    user-select: none;
  }
  .check-chip input {
    margin: 0;
    accent-color: #2563eb;
    cursor: pointer;
  }
  .display-pagesize {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 8px;
    margin-top: 5px;
    padding-top: 5px;
    border-top: 1px solid var(--bd);
    font-size: 11px;
    color: var(--fg2);
  }
  .pagesize-controls {
    display: inline-flex;
    align-items: center;
    gap: 5px;
  }
  .pagesize-controls input {
    width: 58px;
    padding: 3px 6px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    text-align: center;
    outline: none;
  }
  .pagesize-controls button {
    padding: 3px 8px;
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
  .today-bar.solo {
    margin-top: 0;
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
  .tab-btn:hover {
    color: var(--fg);
  }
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
    padding: 1px 7px;
    border-radius: 999px;
    cursor: pointer;
  }
  .filter-pill.active {
    border-color: #3b82f6;
    background: rgba(59, 130, 246, 0.12);
    color: #2563eb;
    font-weight: 600;
  }
  .pager {
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 6px;
    padding: 4.5px 8px;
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
  .pager button:disabled {
    opacity: 0.45;
    cursor: default;
  }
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
  .page-input:focus {
    border-color: #3b82f6;
  }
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
  .hit-low {
    color: #d97706;
    font-weight: 600;
  }
  .col-model {
    max-width: 148px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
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
    gap: 5px;
    min-width: 0;
  }
  .price-src {
    padding: 1px 6px;
    border-radius: 999px;
    font-size: 10px;
    font-weight: 500;
    white-space: nowrap;
  }
  .src-local {
    background: rgba(59, 130, 246, 0.1);
    color: #2563eb;
  }
  .src-online {
    background: rgba(16, 185, 129, 0.12);
    color: #059669;
  }
  .src-default {
    background: rgba(245, 158, 11, 0.14);
    color: #d97706;
  }
  .model-pill {
    padding: 2px 8px;
    border-radius: 999px;
    background: var(--surface);
    border: 1px solid var(--bd);
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    color: var(--fg);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .sec-head {
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }
  .sec-title {
    font-size: 11.5px;
    font-weight: 600;
    color: var(--fg2);
  }
  .sec-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    font-size: 11px;
    color: var(--fg2);
    background: var(--surface-subtle);
    border: 1px solid var(--bd);
    padding: 1px 8px;
    border-radius: 999px;
    font-weight: 500;
    font-variant-numeric: tabular-nums;
  }
  .sec-badge.running {
    color: #2563eb;
    background: rgba(59, 130, 246, 0.1);
    border-color: rgba(59, 130, 246, 0.25);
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
  .sec-note {
    font-size: 11px;
    color: var(--fg2);
    font-variant-numeric: tabular-nums;
  }
  .hero {
    background: var(--surface);
    border: 1px solid var(--bd);
    border-radius: 10px;
    padding: 9px 11px;
    margin-bottom: 8px;
    box-shadow: var(--shadow-hero);
  }
  .hero-metrics {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
  }
  .metric { min-width: 0; }
  .m-label {
    font-size: 10.5px;
    color: var(--fg2);
    margin-bottom: 2px;
  }
  .m-val {
    font-size: 17px;
    font-weight: 700;
    line-height: 1.2;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
  }
  .m-sub {
    margin-top: 2px;
    font-size: 10.5px;
    color: var(--fg2);
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .cost-turn { color: #d97706; }
  .hl-cyan { color: #0891b2; }
  .ctx-box {
    background: var(--surface);
    border: 1px solid var(--bd);
    border-radius: 10px;
    padding: 8px 11px;
    margin-bottom: 8px;
    box-shadow: var(--shadow-card);
  }
  .ctx-head {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    margin-bottom: 5px;
  }
  .ctx-num {
    font-size: 12px;
    color: var(--fg2);
  }
  .ctx-num b { color: var(--fg); font-weight: 700; }
  .ctx-pct-ok { color: #059669; font-weight: 600; }
  .ctx-pct-warn { color: #d97706; font-weight: 600; }
  .ctx-pct-danger { color: #dc2626; font-weight: 600; }
  .progress {
    height: 6px;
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
  .session-box {
    background: var(--surface);
    border: 1px solid var(--bd);
    border-radius: 10px;
    padding: 8px 11px;
    margin-bottom: 8px;
    box-shadow: var(--shadow-card);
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
  .s-label {
    font-size: 10.5px;
    color: var(--fg2);
  }
  .s-val {
    font-size: 13px;
    font-weight: 600;
    color: var(--fg);
    white-space: nowrap;
  }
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
  .today-label {
    color: var(--fg2);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .today-val {
    color: var(--fg2);
    white-space: nowrap;
  }
  .today-val b {
    color: var(--fg);
    font-weight: 700;
  }
  .steps-wrap {
    background: var(--surface);
    border: 1px solid var(--bd);
    border-radius: 10px;
    overflow: hidden;
    box-shadow: var(--shadow-card);
  }
  .steps-title {
    display: flex;
    justify-content: space-between;
    align-items: center;
    padding: 5.5px 10px;
    background: var(--surface-subtle);
    border-bottom: 1px solid var(--bd);
    font-size: 11px;
    font-weight: 600;
    color: var(--fg2);
  }
  .legend {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    font-weight: 400;
    font-size: 10px;
  }
  .dot-cur {
    display: inline-block;
    width: 3px;
    height: 10px;
    border-radius: 2px;
    background: #3b82f6;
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
  th:first-child, td:first-child { padding-left: 8px; }
  th:last-child, td:last-child { padding-right: 8px; }
  th { color: var(--fg2); font-weight: 500; font-size: 10.5px; }
  tr:last-child td { border-bottom: none; }
  tbody tr:hover { background: var(--surface-subtle); }
  tr.cur-turn { background: rgba(59, 130, 246, 0.07); }
  tr.cur-turn:hover { background: rgba(59, 130, 246, 0.11); }
  tr.cur-turn td:first-child { box-shadow: inset 3px 0 0 #3b82f6; }
  .col-time {
    color: var(--fg2);
    font-size: 10.5px;
  }
  .mono {
    font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
    font-variant-numeric: tabular-nums;
  }
  .nowrap { white-space: nowrap; }
  .right { text-align: right; }
  .empty, .empty-cell {
    text-align: center;
    padding: 20px 10px;
    color: var(--fg2);
  }
  .tip-target {
    cursor: default;
    border-radius: 6px;
    transition: background-color 0.15s ease;
  }
  .metric.tip-target {
    padding: 3px 4px;
    margin: -3px -4px;
  }
  .metric.tip-target:hover {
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
  .tip-title {
    font-weight: 600;
    color: var(--fg);
    margin-bottom: 5px;
    font-size: 11.5px;
  }
  .tip-row {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    gap: 8px;
    color: var(--fg2);
  }
  .tip-row span:last-child {
    color: var(--fg);
    text-align: right;
  }
  .tip-sep {
    height: 1px;
    background: var(--bd);
    margin: 5px 0;
  }
  .tip-mini {
    color: var(--fg);
    font-size: 11px;
    line-height: 1.45;
  }
  .warn-txt {
    color: #d97706 !important;
    font-weight: 600;
  }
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
  .prov-select {
    position: relative;
    width: 100%;
  }
  .prov-trigger {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 6px;
    padding: 3.5px 7px;
    border-radius: 5px;
    border: 1px solid var(--bd);
    background: var(--surface-subtle);
    color: var(--fg);
    font-size: 11px;
    cursor: pointer;
    text-align: left;
  }
  .prov-trigger:hover, .prov-trigger.open {
    border-color: #10b981;
  }
  .prov-left {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    min-width: 0;
    overflow: hidden;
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
  .prov-caret {
    font-size: 9px;
    opacity: 0.7;
  }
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
  .prov-opt:hover {
    background: var(--surface-subtle);
  }
  .prov-opt.active {
    background: rgba(16, 185, 129, 0.12);
    color: #059669;
  }
  [data-theme="dark"] .prov-opt.active {
    background: rgba(16, 185, 129, 0.18);
    color: #34d399;
  }
  .prov-opt-price {
    font-size: 10.5px;
    color: var(--fg2);
    flex-shrink: 0;
  }
  .drawer-meta-badges {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    flex-shrink: 0;
  }
</style>
</head>
<body>
<div id="app"></div>
<script>${jsCode}</script>
</body>
</html>
`;

fs.writeFileSync(outHtml, html, 'utf-8');
console.log(`Built ${outHtml} (${Buffer.byteLength(html, 'utf-8')} bytes)`);
