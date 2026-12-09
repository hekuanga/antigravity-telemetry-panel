import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';

interface StepRow {
  seq: number;
  model: string;
  inTok: number;
  cacheTok: number;
  outTok: number;
  cachePct: number;
  costCny: number;
  tierActive?: boolean;
  hasTools: boolean;
  inCurrentTurn: boolean;
  createdAt: string;
}

interface ConvOption {
  id: string;
  title: string;
  updatedAt: number;
}

interface ActivePricing {
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  baseInputPerM?: number;
  baseCacheReadPerM?: number;
  baseOutputPerM?: number;
  hasTier?: boolean;
  tierActive?: boolean;
  tierThreshold?: number;
  tierInputPerM?: number | null;
  tierCacheReadPerM?: number | null;
  tierOutputPerM?: number | null;
  contextWindow: number;
  source: 'local' | 'online' | 'default';
  matchedKey: string;
  suggestedKey: string;
}

interface OnlinePricingMeta {
  provider: string;
  count: number;
  syncedAt: number;
  usdToCny?: number | null;
  fxProvider?: string;
}

interface Snapshot {
  empty?: boolean;
  conversationId?: string;
  title?: string;
  model?: string;
  turns?: number;
  steps?: number;
  isRunning?: boolean;
  turnLatencyS?: number;
  turnModelS?: number;
  sessionModelS?: number;
  turnTokPerS?: number;
  sessionTokPerS?: number;
  totalTokens?: number;
  turnTokens?: number;
  totalIn?: number;
  totalCache?: number;
  totalOut?: number;
  turnIn?: number;
  turnCache?: number;
  turnOut?: number;
  turnCachePct?: number;
  sessionCachePct?: number;
  ctxUsedTokens?: number;
  ctxWindow?: number;
  ctxPct?: number;
  turnCostCny?: number;
  sessionCostCny?: number;
  usdToCny?: number;
  rateSource?: 'custom' | 'online' | 'default';
  activePricing?: ActivePricing;
  onlinePricingMeta?: OnlinePricingMeta;
  todayCostCny?: number;
  todayTokens?: number;
  todayConversations?: number;
  refreshIntervalMs?: number;
  recentSteps?: StepRow[];
  conversations?: ConvOption[];
  updatedAt?: number;
}

const app = new App({ name: 'telemetry-panel', version: '1.0.0' }, {});

const MIN_INTERVAL_S = 0.5;
const MAX_INTERVAL_S = 60;

let selectedConvId = ''; // empty = follow latest active conversation
let autoRefresh = true;
let refreshIntervalMs = 3000;
let intervalSynced = false;
let pollTimer: number | null = null;
let liveTimer: number | null = null;
let liveAnchorElapsedS = 0;
let liveAnchorPerfMs = 0;
let inFlight = false;
let latestSnap: Snapshot | null = null;

function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 100_000) return `${(n / 1_000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

function fmtCny(v: number): string {
  if (v < 0.01) return `¥${v.toFixed(4)}`;
  if (v < 1) return `¥${v.toFixed(3)}`;
  return `¥${v.toFixed(2)}`;
}

function fmtDur(s: number): string {
  if (!s || s <= 0) return '--';
  if (s < 60) return `${s.toFixed(1)}s`;
  const m = Math.floor(s / 60);
  const r = Math.round(s % 60);
  return `${m}m${r}s`;
}

function fmtLiveDur(s: number): string {
  const safe = Math.max(0, s);
  if (safe < 60) return `${safe.toFixed(1)}s`;
  const m = Math.floor(safe / 60);
  const r = safe % 60;
  const secStr = r < 10 ? `0${r.toFixed(1)}` : r.toFixed(1);
  return `${m}m${secStr}s`;
}

function syncLiveTimer(isRunning: boolean, baseElapsedS: number): void {
  if (!isRunning) {
    if (liveTimer !== null) {
      window.clearInterval(liveTimer);
      liveTimer = null;
    }
    return;
  }
  liveAnchorElapsedS = Math.max(0, baseElapsedS);
  liveAnchorPerfMs = performance.now();
  if (liveTimer === null) {
    liveTimer = window.setInterval(() => {
      const el = document.getElementById('liveTimer');
      if (!el) return;
      const elapsed = liveAnchorElapsedS + (performance.now() - liveAnchorPerfMs) / 1000;
      el.textContent = fmtLiveDur(elapsed);
    }, 100);
  }
}

function esc(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function fmtIntervalSec(ms: number): string {
  const s = ms / 1000;
  return Number.isInteger(s) ? String(s) : s.toFixed(1);
}

let shellMounted = false;
let lastConvSig = '';
let pricingOpen = false;
let pricingStatusMsg = '';
let pricingDirty = false;
let syncedDraftRate: number | null = null;
let syncingOnline = false;
let tipMap: Record<string, string> = {};
let activeTipKey = '';

function rateSourceLabel(src?: string): string {
  if (src === 'custom') return '自定义';
  if (src === 'online') return '实时同步';
  return '默认';
}

function fmtStepTime(iso: string): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

function fmtStepFullTime(iso: string): string {
  if (!iso) return '--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--';
  return d.toLocaleString([], {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

function fmtNum(n: number): string {
  return Math.round(n).toLocaleString();
}

function fmtUsdShort(v: number): string {
  if (v === 0) return '0';
  if (v < 0.1) return Number(v.toFixed(3)).toString();
  if (v < 10) return Number(v.toFixed(2)).toString();
  return Number(v.toFixed(1)).toString();
}

function sourceLabel(src?: string): string {
  if (src === 'local') return '本地价';
  if (src === 'online') return '在线价';
  return '默认价';
}

function hideTip(): void {
  activeTipKey = '';
  const el = document.getElementById('hoverTip');
  if (el) el.classList.add('hidden');
}

function positionTip(target: HTMLElement, tipEl: HTMLElement): void {
  const rect = target.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const tw = tipEl.offsetWidth || 240;
  const th = tipEl.offsetHeight || 100;

  let left = rect.left + rect.width / 2 - tw / 2;
  left = Math.max(8, Math.min(vw - tw - 8, left));

  let top = rect.bottom + 6;
  if (top + th > vh - 8 && rect.top - th - 6 > 8) {
    top = rect.top - th - 6;
  }
  tipEl.style.left = `${Math.round(left)}px`;
  tipEl.style.top = `${Math.round(top)}px`;
}

function showTip(key: string, target: HTMLElement): void {
  const html = tipMap[key];
  const tipEl = document.getElementById('hoverTip');
  if (!html || !tipEl) {
    hideTip();
    return;
  }
  activeTipKey = key;
  tipEl.innerHTML = html;
  tipEl.classList.remove('hidden');
  positionTip(target, tipEl);
}

function buildTips(snap: Snapshot): Record<string, string> {
  const rate = snap.usdToCny ?? 7.25;
  const ap = snap.activePricing;
  const tips: Record<string, string> = {};

  if (ap) {
    const tierNote = ap.hasTier
      ? `<div class="tip-sep"></div>
         <div class="tip-row"><span>≤${fmtTok(ap.tierThreshold || 200000)} 基础档</span><span class="mono">$${fmtUsdShort(ap.baseInputPerM ?? ap.inputPerM)} / $${fmtUsdShort(ap.baseCacheReadPerM ?? ap.cacheReadPerM)} / $${fmtUsdShort(ap.baseOutputPerM ?? ap.outputPerM)}</span></div>
         <div class="tip-row"><span>&gt;${fmtTok(ap.tierThreshold || 200000)} 阶梯档</span><span class="mono">$${fmtUsdShort(ap.tierInputPerM ?? ap.inputPerM)} / $${fmtUsdShort(ap.tierCacheReadPerM ?? ap.cacheReadPerM)} / $${fmtUsdShort(ap.tierOutputPerM ?? ap.outputPerM)}</span></div>`
      : '';
    tips.cost = `
      <div class="tip-title">实时计价详情 · ${esc(sourceLabel(ap.source))}${ap.tierActive ? '（>200k 阶梯）' : ''}</div>
      <div class="tip-row"><span>命中规则</span><span class="mono">${esc(ap.matchedKey)}</span></div>
      <div class="tip-row"><span>输入单价</span><span class="mono">$${fmtUsdShort(ap.inputPerM)} (¥${(ap.inputPerM * rate).toFixed(2)}) / 1M</span></div>
      <div class="tip-row"><span>缓存读取</span><span class="mono">$${fmtUsdShort(ap.cacheReadPerM)} (¥${(ap.cacheReadPerM * rate).toFixed(2)}) / 1M</span></div>
      <div class="tip-row"><span>输出单价</span><span class="mono">$${fmtUsdShort(ap.outputPerM)} (¥${(ap.outputPerM * rate).toFixed(2)}) / 1M</span></div>
      ${tierNote}
      <div class="tip-sep"></div>
      <div class="tip-row"><span>换算汇率（${esc(rateSourceLabel(snap.rateSource))}）</span><span class="mono">1 USD = ${rate} CNY</span></div>
    `;
  }

  tips.speed = `
    <div class="tip-title">速率与耗时明细</div>
    <div class="tip-row"><span>本次纯模型耗时</span><span class="mono">${fmtDur(snap.turnModelS ?? 0)}</span></div>
    <div class="tip-row"><span>本次端到端耗时</span><span class="mono">${fmtDur(snap.turnLatencyS ?? 0)}</span></div>
    <div class="tip-row"><span>本次输出 Token</span><span class="mono">${fmtNum(snap.turnOut ?? 0)}</span></div>
    <div class="tip-sep"></div>
    <div class="tip-row"><span>会话平均速率</span><span class="mono">${snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--'}</span></div>
    <div class="tip-row"><span>会话累计模型耗时</span><span class="mono">${fmtDur(snap.sessionModelS ?? 0)}</span></div>
  `;

  tips.cache = `
    <div class="tip-title">本次任务 Token 构成</div>
    <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(snap.turnIn ?? 0)}</span></div>
    <div class="tip-row"><span>缓存命中读取</span><span class="mono">${fmtNum(snap.turnCache ?? 0)}</span></div>
    <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(snap.turnOut ?? 0)}</span></div>
    <div class="tip-sep"></div>
    <div class="tip-row"><span>本次合计</span><span class="mono">${fmtNum(snap.turnTokens ?? 0)} tok</span></div>
    <div class="tip-row"><span>本次缓存命中率</span><span class="mono">${(snap.turnCachePct ?? 0).toFixed(1)}%</span></div>
  `;

  const ctxUsed = snap.ctxUsedTokens ?? 0;
  const ctxWin = snap.ctxWindow ?? 1000000;
  const ctxRemain = Math.max(0, ctxWin - ctxUsed);
  let tierCtxRow = '';
  if (ap && ap.hasTier) {
    const th = ap.tierThreshold || 200000;
    tierCtxRow = ap.tierActive
      ? `<div class="tip-sep"></div><div class="tip-row"><span>阶梯计费状态</span><span class="mono warn-txt">已超过 ${fmtTok(th)} 高档阈值</span></div>`
      : `<div class="tip-sep"></div><div class="tip-row"><span>距高档阶梯价</span><span class="mono">还剩 ${fmtTok(Math.max(0, th - ctxUsed))} tok</span></div>`;
  }
  tips.ctx = `
    <div class="tip-title">上下文窗口明细</div>
    <div class="tip-row"><span>当前占用</span><span class="mono">${fmtNum(ctxUsed)} tok (${(snap.ctxPct ?? 0).toFixed(1)}%)</span></div>
    <div class="tip-row"><span>剩余可用</span><span class="mono">${fmtNum(ctxRemain)} tok</span></div>
    <div class="tip-row"><span>窗口上限</span><span class="mono">${fmtNum(ctxWin)} tok</span></div>
    ${tierCtxRow}
  `;

  const turns = Math.max(snap.turns ?? 1, 1);
  const steps = Math.max(snap.steps ?? 1, 1);
  const sessCost = snap.sessionCostCny ?? 0;
  tips.session = `
    <div class="tip-title">当前会话累计明细</div>
    <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(snap.totalIn ?? 0)} tok</span></div>
    <div class="tip-row"><span>缓存命中读取</span><span class="mono">${fmtNum(snap.totalCache ?? 0)} tok</span></div>
    <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(snap.totalOut ?? 0)} tok</span></div>
    <div class="tip-sep"></div>
    <div class="tip-row"><span>平均每轮费用</span><span class="mono">${fmtCny(sessCost / turns)}</span></div>
    <div class="tip-row"><span>平均每步费用</span><span class="mono">${fmtCny(sessCost / steps)}</span></div>
  `;

  const todayConvs = Math.max(snap.todayConversations ?? 1, 1);
  const todayCost = snap.todayCostCny ?? 0;
  tips.today = `
    <div class="tip-title">今日跨会话统计（本地时间 00:00 起）</div>
    <div class="tip-row"><span>今日活跃会话</span><span class="mono">${snap.todayConversations ?? 0} 个</span></div>
    <div class="tip-row"><span>今日总估算费用</span><span class="mono">${fmtCny(todayCost)}</span></div>
    <div class="tip-row"><span>今日总 Token</span><span class="mono">${fmtNum(snap.todayTokens ?? 0)}</span></div>
    <div class="tip-row"><span>单会话均摊</span><span class="mono">${fmtCny(todayCost / todayConvs)}</span></div>
  `;

  const om = snap.onlinePricingMeta;
  const fxSyncTime =
    om && om.syncedAt > 0
      ? new Date(om.syncedAt).toLocaleString([], {
          month: '2-digit',
          day: '2-digit',
          hour: '2-digit',
          minute: '2-digit',
          hour12: false,
        })
      : '未同步';
  tips.fx = `
    <div class="tip-title">汇率与在线价格库</div>
    <div class="tip-row"><span>当前生效汇率</span><span class="mono">1 USD = ${rate} CNY（${esc(rateSourceLabel(snap.rateSource))}）</span></div>
    <div class="tip-row"><span>在线实时汇率</span><span class="mono">${om?.usdToCny ? `¥${om.usdToCny}（${esc(om.fxProvider || '在线')}）` : '未拉取'}</span></div>
    <div class="tip-sep"></div>
    <div class="tip-row"><span>公开价格库</span><span class="mono">${om && om.count > 0 ? `${esc(om.provider)} · ${om.count} 模型` : '未缓存'}</span></div>
    <div class="tip-row"><span>最近同步</span><span class="mono">${esc(fxSyncTime)}</span></div>
    <div class="tip-sep"></div>
    <div class="tip-row"><span>优先级</span><span>本地配置 &gt; 在线公开价 &gt; 默认价</span></div>
  `;

  tips.refresh = `
    <div class="tip-title">刷新状态</div>
    <div class="tip-row"><span>自动刷新</span><span class="mono">${autoRefresh ? `每 ${fmtIntervalSec(refreshIntervalMs)} 秒` : '已暂停'}</span></div>
    <div class="tip-row"><span>可调范围</span><span class="mono">0.5s ~ 60s（自动持久化）</span></div>
  `;
  tips.conv = `
    <div class="tip-title">当前统计会话</div>
    <div class="tip-row"><span>模式</span><span>${selectedConvId ? '固定查看选中会话' : '自动跟随最新活跃会话'}</span></div>
    <div class="tip-row"><span>会话标题</span><span>${esc(snap.title || '未知')}</span></div>
    <div class="tip-row"><span>会话 ID</span><span class="mono">${esc((snap.conversationId || '').slice(0, 12) || '--')}</span></div>
  `;
  tips.btnPricing = `<div class="tip-mini">展开或收起模型单价与实时汇率配置</div>`;
  tips.btnAuto = `<div class="tip-mini">${autoRefresh ? '点击暂停自动轮询刷新' : '点击恢复自动轮询刷新'}</div>`;
  tips.btnRefresh = `<div class="tip-mini">立即重新读取当前会话日志</div>`;
  tips.btnClosePricing = `<div class="tip-mini">放弃未保存草稿并收起面板</div>`;
  tips.btnRevert = `<div class="tip-mini">放弃当前草稿，还原为已保存配置</div>`;
  tips.btnSync = `<div class="tip-mini">拉取最新公开模型价与实时汇率并预填到输入框（保存才覆盖）</div>`;

  for (const st of snap.recentSteps || []) {
    tips[`step-${st.seq}`] = `
      <div class="tip-title">第 #${st.seq} 步调用明细${st.inCurrentTurn ? '（本次任务）' : ''}</div>
      <div class="tip-row"><span>调用时间</span><span class="mono">${esc(fmtStepFullTime(st.createdAt))}</span></div>
      <div class="tip-row"><span>使用模型</span><span class="mono">${esc(st.model)}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(st.inTok)} tok</span></div>
      <div class="tip-row"><span>缓存读取</span><span class="mono">${fmtNum(st.cacheTok)} tok</span></div>
      <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(st.outTok)} tok</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>缓存命中率</span><span class="mono">${st.cachePct.toFixed(1)}%</span></div>
      <div class="tip-row"><span>单步估算${st.tierActive ? ' (>200k)' : ''}</span><span class="mono">${fmtCny(st.costCny)}</span></div>
    `;
  }

  return tips;
}

function ensureShell(): void {
  if (shellMounted) return;
  const root = document.getElementById('app');
  if (!root) return;
  root.innerHTML = `
    <div class="toolbar">
      <select id="convSelect" data-tip="conv">
        <option value="">自动跟随最新活跃会话</option>
      </select>
      <div class="interval-box" data-tip="refresh">
        <input id="intervalInput" type="number" min="${MIN_INTERVAL_S}" max="${MAX_INTERVAL_S}" step="0.5" value="${fmtIntervalSec(refreshIntervalMs)}" />
        <span>s</span>
      </div>
      <button id="pricingBtn" data-tip="btnPricing">单价</button>
      <button id="autoBtn" class="${autoRefresh ? 'active' : ''}" data-tip="btnAuto">${autoRefresh ? '自动' : '暂停'}</button>
      <button id="refreshBtn" data-tip="btnRefresh">刷新</button>
    </div>
    <div id="pricingDrawer" class="pricing-drawer hidden">
      <div class="drawer-head">
        <span class="drawer-title-wrap">模型单价与汇率（$/1M tok）<span id="draftBadge" class="draft-badge hidden">未保存</span></span>
        <button id="closePricingBtn" class="ghost-btn" data-tip="btnClosePricing">收起</button>
      </div>
      <div id="drawerModelInfo" class="drawer-model-info tip-target" data-tip="cost"></div>
      <div class="drawer-row">
        <label class="f-wide">
          <span>匹配前缀 / 模型名</span>
          <input id="pModelKey" type="text" placeholder="如 gemini-4-neon" />
        </label>
        <label class="f-sm">
          <span id="pRateLabel" class="tip-target" data-tip="fx">汇率 ¥/$</span>
          <input id="pRate" type="number" step="0.0001" min="0.1" />
        </label>
      </div>
      <div class="drawer-row three">
        <label>
          <span>输入 $/1M</span>
          <input id="pIn" type="number" step="0.01" min="0" />
        </label>
        <label>
          <span>缓存 $/1M</span>
          <input id="pCache" type="number" step="0.005" min="0" />
        </label>
        <label>
          <span>输出 $/1M</span>
          <input id="pOut" type="number" step="0.05" min="0" />
        </label>
      </div>
      <div class="drawer-actions">
        <button id="savePricingBtn" class="primary-btn">保存并重算</button>
        <button id="revertPricingBtn" data-tip="btnRevert" disabled>撤销</button>
        <button id="syncOnlineBtn" data-tip="btnSync">同步在线</button>
      </div>
      <div id="pricingStatus" class="drawer-status tip-target" data-tip="fx"></div>
    </div>
    <div id="content"><div class="empty">正在加载用量数据…</div></div>
    <div id="hoverTip" class="hover-tip hidden"></div>
  `;
  shellMounted = true;
  bindControls();

  root.addEventListener('pointerover', (e) => {
    const target = (e.target as HTMLElement | null)?.closest('[data-tip]') as HTMLElement | null;
    if (target) {
      const key = target.getAttribute('data-tip') || '';
      if (key) showTip(key, target);
    }
  });
  root.addEventListener('pointerout', (e) => {
    const from = (e.target as HTMLElement | null)?.closest('[data-tip]');
    const to = (e.relatedTarget as HTMLElement | null)?.closest('[data-tip]');
    if (from && from !== to) {
      hideTip();
    }
  });
  root.addEventListener('pointerdown', hideTip);
  window.addEventListener('scroll', hideTip, true);
}

function syncDraftUi(): void {
  const draftBadge = document.getElementById('draftBadge');
  if (draftBadge) draftBadge.classList.toggle('hidden', !pricingDirty);
  const revertBtn = document.getElementById('revertPricingBtn') as HTMLButtonElement | null;
  if (revertBtn) revertBtn.disabled = !pricingDirty;
}

function populatePricingDrawer(snap: Snapshot | null): void {
  if (!snap) return;
  pricingDirty = false;
  syncedDraftRate = null;
  const ap = snap.activePricing;
  const keyEl = document.getElementById('pModelKey') as HTMLInputElement | null;
  const inEl = document.getElementById('pIn') as HTMLInputElement | null;
  const cacheEl = document.getElementById('pCache') as HTMLInputElement | null;
  const outEl = document.getElementById('pOut') as HTMLInputElement | null;
  const rateEl = document.getElementById('pRate') as HTMLInputElement | null;
  const rateLabel = document.getElementById('pRateLabel');
  const modelInfo = document.getElementById('drawerModelInfo');
  if (keyEl && ap) keyEl.value = ap.source === 'local' ? ap.matchedKey : ap.suggestedKey;
  if (inEl && ap) inEl.value = String(ap.baseInputPerM ?? ap.inputPerM);
  if (cacheEl && ap) cacheEl.value = String(ap.baseCacheReadPerM ?? ap.cacheReadPerM);
  if (outEl && ap) outEl.value = String(ap.baseOutputPerM ?? ap.outputPerM);
  if (rateEl) rateEl.value = String(snap.usdToCny ?? 7.25);
  if (rateLabel) rateLabel.textContent = `汇率(${rateSourceLabel(snap.rateSource)})`;
  if (modelInfo) {
    const curModel = snap.model || 'unknown';
    const badge = ap
      ? `<span class="price-src src-${ap.source}">${sourceLabel(ap.source)}</span>`
      : '';
    modelInfo.innerHTML = `<span class="drawer-model-name">${esc(curModel)}</span>${badge}`;
  }
  updatePricingStatusText(snap);
  syncDraftUi();
}

function updatePricingStatusText(snap: Snapshot | null): void {
  const statusEl = document.getElementById('pricingStatus');
  if (!statusEl) return;
  if (pricingStatusMsg) {
    statusEl.textContent = pricingStatusMsg;
    return;
  }
  const om = snap?.onlinePricingMeta;
  if (om && om.count > 0 && om.syncedAt > 0) {
    const t = new Date(om.syncedAt).toLocaleString([], {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    statusEl.textContent = `在线库已缓存 ${om.count} 模型 · ${t}`;
  } else {
    statusEl.textContent = '悬停上方查看单价与汇率详情';
  }
}

function syncToolbar(snap: Snapshot | null): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select && snap && document.activeElement !== select) {
    const convs = snap.conversations || [];
    const autoLabel = snap.title ? `自动跟随：${snap.title}` : '自动跟随最新活跃会话';
    const sig = `${autoLabel}|${selectedConvId}|${convs.map((c) => `${c.id}:${c.title}`).join('|')}`;
    if (sig !== lastConvSig) {
      lastConvSig = sig;
      select.innerHTML = [
        `<option value="" ${selectedConvId === '' ? 'selected' : ''}>${esc(autoLabel)}</option>`,
        ...convs.map(
          (c) =>
            `<option value="${esc(c.id)}" ${selectedConvId === c.id ? 'selected' : ''}>${esc(c.title)}</option>`,
        ),
      ].join('');
      select.value = selectedConvId;
    }
  }

  const intervalInput = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (intervalInput && document.activeElement !== intervalInput) {
    intervalInput.value = fmtIntervalSec(refreshIntervalMs);
  }

  const pricingBtn = document.getElementById('pricingBtn');
  if (pricingBtn) {
    const isDefault = snap?.activePricing?.source === 'default';
    pricingBtn.className = pricingOpen ? 'active' : isDefault ? 'warn-btn' : '';
  }

  const drawer = document.getElementById('pricingDrawer');
  if (drawer) {
    drawer.classList.toggle('hidden', !pricingOpen);
    if (pricingOpen) {
      if (!pricingDirty && snap) {
        populatePricingDrawer(snap);
      } else {
        updatePricingStatusText(snap);
        syncDraftUi();
      }
    }
  }

  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) {
    autoBtn.className = autoRefresh ? 'active' : '';
    autoBtn.textContent = autoRefresh ? '自动' : '暂停';
  }
}

function render(snap: Snapshot | null): void {
  latestSnap = snap;
  if (snap && typeof snap.refreshIntervalMs === 'number' && !intervalSynced) {
    intervalSynced = true;
    const clamped = Math.max(MIN_INTERVAL_S * 1000, Math.min(MAX_INTERVAL_S * 1000, snap.refreshIntervalMs));
    if (clamped !== refreshIntervalMs) {
      refreshIntervalMs = clamped;
      setupPolling();
    }
  }

  ensureShell();
  syncToolbar(snap);

  const content = document.getElementById('content');
  if (!content) return;

  if (!snap) {
    content.innerHTML = `<div class="empty">正在加载用量数据…</div>`;
    return;
  }

  if (snap.empty) {
    content.innerHTML = `<div class="empty">暂无会话日志</div>`;
    return;
  }

  const ctxPct = snap.ctxPct ?? 0;
  const ctxLevel = ctxPct >= 80 ? 'danger' : ctxPct >= 60 ? 'warn' : 'ok';
  const speedText = snap.turnTokPerS && snap.turnTokPerS > 0 ? `${snap.turnTokPerS.toFixed(1)} t/s` : '--';
  const sessSpeedText = snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--';
  const timeStr = snap.updatedAt
    ? new Date(snap.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  const latencyBadge = snap.isRunning
    ? `<span class="sec-badge running tip-target" data-tip="speed"><i class="pulse"></i>进行中 <span id="liveTimer">${fmtLiveDur(snap.turnLatencyS ?? 0)}</span></span>`
    : `<span class="sec-badge tip-target" data-tip="speed">耗时 ${fmtDur(snap.turnLatencyS ?? 0)}</span>`;

  const stepsHtml = (snap.recentSteps || [])
    .map(
      (st) => `
      <tr class="${st.inCurrentTurn ? 'cur-turn' : ''}" data-tip="step-${st.seq}">
        <td class="mono nowrap col-seq">#${st.seq}${st.tierActive ? '<span class="tier-mini">200k+</span>' : ''}</td>
        <td class="mono nowrap col-time">${esc(fmtStepTime(st.createdAt))}</td>
        <td class="mono nowrap col-tok">${fmtTok(st.inTok)}/${fmtTok(st.cacheTok)}/${fmtTok(st.outTok)}</td>
        <td class="mono nowrap right col-hit">${st.cachePct.toFixed(0)}%</td>
        <td class="mono nowrap right col-cost">${fmtCny(st.costCny)}</td>
      </tr>
    `,
    )
    .join('');

  const ap = snap.activePricing;
  const priceTag = ap
    ? `<span class="price-src src-${ap.source}" data-tip="cost">${sourceLabel(ap.source)}</span>${ap.tierActive ? '<span class="tier-badge" data-tip="cost">&gt;200k</span>' : ''}`
    : '';
  const priceSub = ap
    ? `$${fmtUsdShort(ap.inputPerM)}/${fmtUsdShort(ap.cacheReadPerM)}/${fmtUsdShort(ap.outputPerM)}`
    : '本次消耗';

  tipMap = buildTips(snap);

  content.innerHTML = `
    <div class="meta-bar">
      <div class="meta-left">
        <span class="model-pill tip-target" data-tip="cost">${esc(snap.model || 'unknown')}</span>
        ${priceTag}
      </div>
      <span class="time-text tip-target" data-tip="refresh">更新于 ${esc(timeStr)}</span>
    </div>

    <section class="hero">
      <div class="sec-head">
        <span class="sec-title">本次任务</span>
        ${latencyBadge}
      </div>
      <div class="hero-metrics">
        <div class="metric tip-target" data-tip="cost">
          <div class="m-label">估算费用</div>
          <div class="m-val cost-turn">${fmtCny(snap.turnCostCny ?? 0)}</div>
          <div class="m-sub">${esc(priceSub)}</div>
        </div>
        <div class="metric tip-target" data-tip="speed">
          <div class="m-label">输出速率</div>
          <div class="m-val">${speedText}</div>
          <div class="m-sub">出 ${fmtTok(snap.turnOut ?? 0)} tok</div>
        </div>
        <div class="metric tip-target" data-tip="cache">
          <div class="m-label">缓存命中</div>
          <div class="m-val hl-cyan">${(snap.turnCachePct ?? 0).toFixed(1)}%</div>
          <div class="m-sub">共 ${fmtTok(snap.turnTokens ?? 0)} tok</div>
        </div>
      </div>
    </section>

    <section class="ctx-box tip-target" data-tip="ctx">
      <div class="ctx-head">
        <span class="sec-title">上下文占用</span>
        <span class="ctx-num mono"><b>${fmtTok(snap.ctxUsedTokens ?? 0)}</b> / ${fmtTok(snap.ctxWindow ?? 1000000)} · <span class="ctx-pct-${ctxLevel}">${ctxPct.toFixed(1)}%</span></span>
      </div>
      <div class="progress">
        <div class="progress-bar bar-${ctxLevel}" style="width: ${Math.min(ctxPct, 100)}%"></div>
      </div>
    </section>

    <section class="session-box">
      <div class="tip-target" data-tip="session">
        <div class="sec-head">
          <span class="sec-title">当前会话累计</span>
          <span class="sec-note">${snap.turns ?? 0} 轮 · ${snap.steps ?? 0} 步</span>
        </div>
        <div class="session-metrics">
          <div class="s-item">
            <span class="s-label">会话费用</span>
            <span class="s-val mono">${fmtCny(snap.sessionCostCny ?? 0)}</span>
          </div>
          <div class="s-item">
            <span class="s-label">总 Token</span>
            <span class="s-val mono">${fmtTok(snap.totalTokens ?? 0)}</span>
          </div>
          <div class="s-item">
            <span class="s-label">缓存命中</span>
            <span class="s-val mono">${(snap.sessionCachePct ?? 0).toFixed(1)}%</span>
          </div>
          <div class="s-item">
            <span class="s-label">平均速率</span>
            <span class="s-val mono">${sessSpeedText}</span>
          </div>
        </div>
        <div class="token-split mono">输入 ${fmtTok(snap.totalIn ?? 0)} · 缓存 ${fmtTok(snap.totalCache ?? 0)} · 输出 ${fmtTok(snap.totalOut ?? 0)}</div>
      </div>
      <div class="today-bar tip-target" data-tip="today">
        <span class="today-label">今日跨会话总计（${snap.todayConversations ?? 0} 个会话）</span>
        <span class="today-val mono"><b>${fmtCny(snap.todayCostCny ?? 0)}</b> · ${fmtTok(snap.todayTokens ?? 0)} tok</span>
      </div>
    </section>

    <div class="steps-wrap">
      <div class="steps-title">
        <span>最近调用</span>
        <span class="legend"><i class="dot-cur"></i>蓝条=本次任务</span>
      </div>
      <table>
        <thead>
          <tr>
            <th class="nowrap col-seq">步</th>
            <th class="nowrap col-time">时间</th>
            <th class="nowrap col-tok">入/缓/出</th>
            <th class="nowrap right col-hit">命中</th>
            <th class="nowrap right col-cost">估算</th>
          </tr>
        </thead>
        <tbody>
          ${stepsHtml || '<tr><td colspan="5" class="empty-cell">暂无调用记录</td></tr>'}
        </tbody>
      </table>
    </div>
  `;

  syncLiveTimer(Boolean(snap.isRunning), snap.turnLatencyS ?? 0);

  if (activeTipKey && tipMap[activeTipKey]) {
    const tipEl = document.getElementById('hoverTip');
    if (tipEl && !tipEl.classList.contains('hidden')) {
      tipEl.innerHTML = tipMap[activeTipKey];
    }
  }
}

function applyRefreshInterval(rawVal: string): void {
  const parsed = Number(rawVal);
  const clampedSec = Number.isFinite(parsed)
    ? Math.max(MIN_INTERVAL_S, Math.min(MAX_INTERVAL_S, Math.round(parsed * 10) / 10))
    : refreshIntervalMs / 1000;
  const newMs = Math.round(clampedSec * 1000);
  refreshIntervalMs = newMs;
  intervalSynced = true;
  setupPolling();
  void app
    .callServerTool({
      name: 'set_refresh_interval',
      arguments: { refreshIntervalMs: newMs },
    })
    .catch(() => {});
  render(latestSnap);
}

function bindControls(): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select) {
    select.onchange = () => {
      selectedConvId = select.value;
      void fetchSnapshot();
    };
  }
  const intervalInput = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (intervalInput) {
    intervalInput.onchange = () => {
      applyRefreshInterval(intervalInput.value);
    };
    intervalInput.onkeydown = (e) => {
      if (e.key === 'Enter') {
        intervalInput.blur();
      }
    };
  }
  const pricingBtn = document.getElementById('pricingBtn');
  if (pricingBtn) {
    pricingBtn.onclick = () => {
      pricingOpen = !pricingOpen;
      pricingStatusMsg = '';
      if (pricingOpen) populatePricingDrawer(latestSnap);
      syncToolbar(latestSnap);
    };
  }
  const closePricingBtn = document.getElementById('closePricingBtn');
  if (closePricingBtn) {
    closePricingBtn.onclick = () => {
      pricingOpen = false;
      pricingDirty = false;
      pricingStatusMsg = '';
      populatePricingDrawer(latestSnap);
      syncToolbar(latestSnap);
    };
  }
  const revertPricingBtn = document.getElementById('revertPricingBtn');
  if (revertPricingBtn) {
    revertPricingBtn.onclick = () => {
      pricingStatusMsg = '已撤销草稿，还原为当前已保存配置';
      populatePricingDrawer(latestSnap);
    };
  }
  for (const id of ['pModelKey', 'pIn', 'pCache', 'pOut', 'pRate']) {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        pricingDirty = true;
        if (id === 'pRate') syncedDraftRate = null;
        syncDraftUi();
      });
    }
  }
  const savePricingBtn = document.getElementById('savePricingBtn');
  if (savePricingBtn) {
    savePricingBtn.onclick = async () => {
      const modelKey = ((document.getElementById('pModelKey') as HTMLInputElement | null)?.value || '').trim();
      const inputPerM = Number((document.getElementById('pIn') as HTMLInputElement | null)?.value);
      const cacheReadPerM = Number((document.getElementById('pCache') as HTMLInputElement | null)?.value);
      const outputPerM = Number((document.getElementById('pOut') as HTMLInputElement | null)?.value);
      const usdToCny = Number((document.getElementById('pRate') as HTMLInputElement | null)?.value);
      const isSyncedRate =
        syncedDraftRate !== null && Number.isFinite(usdToCny) && Math.abs(usdToCny - syncedDraftRate) < 0.0005;
      pricingStatusMsg = '正在保存…';
      updatePricingStatusText(latestSnap);
      try {
        await app.callServerTool({
          name: 'save_model_pricing',
          arguments: {
            modelKey,
            inputPerM: Number.isFinite(inputPerM) ? inputPerM : 1.25,
            cacheReadPerM: Number.isFinite(cacheReadPerM) ? cacheReadPerM : 0.125,
            outputPerM: Number.isFinite(outputPerM) ? outputPerM : 10,
            usdToCny: Number.isFinite(usdToCny) ? usdToCny : 7.25,
            customRate: !isSyncedRate,
          },
        });
        pricingDirty = false;
        syncedDraftRate = null;
        pricingStatusMsg = '已保存覆盖并重新计算全页费用';
        await fetchSnapshot();
        populatePricingDrawer(latestSnap);
      } catch {
        pricingStatusMsg = '保存失败，请重试';
        updatePricingStatusText(latestSnap);
      }
    };
  }
  const syncOnlineBtn = document.getElementById('syncOnlineBtn') as HTMLButtonElement | null;
  if (syncOnlineBtn) {
    syncOnlineBtn.onclick = async () => {
      if (syncingOnline) return;
      syncingOnline = true;
      syncOnlineBtn.disabled = true;
      const queryKey =
        ((document.getElementById('pModelKey') as HTMLInputElement | null)?.value || '').trim() ||
        latestSnap?.model ||
        '';
      pricingStatusMsg = `正在同步在线公开价与实时汇率（查询 ${queryKey || '当前模型'}）…`;
      updatePricingStatusText(latestSnap);
      try {
        const res = await app.callServerTool({
          name: 'sync_online_pricing',
          arguments: { modelKey: queryKey },
        });
        const sc = (res?.structuredContent || {}) as {
          ok?: boolean;
          provider?: string;
          count?: number;
          usdToCny?: number | null;
          fxProvider?: string;
          matchedModel?: {
            matchedKey: string;
            inputPerM: number;
            cacheReadPerM: number;
            outputPerM: number;
          } | null;
          error?: string;
        };
        if (sc.ok) {
          const parts: string[] = [];
          if (sc.matchedModel) {
            const inEl = document.getElementById('pIn') as HTMLInputElement | null;
            const cacheEl = document.getElementById('pCache') as HTMLInputElement | null;
            const outEl = document.getElementById('pOut') as HTMLInputElement | null;
            if (inEl) inEl.value = String(sc.matchedModel.inputPerM);
            if (cacheEl) cacheEl.value = String(sc.matchedModel.cacheReadPerM);
            if (outEl) outEl.value = String(sc.matchedModel.outputPerM);
            pricingDirty = true;
            parts.push(`已预填在线价（命中 ${sc.matchedModel.matchedKey}）`);
          } else {
            parts.push(`在线库暂未收录 ${queryKey || '当前模型'}（保留原单价）`);
          }
          if (typeof sc.usdToCny === 'number' && sc.usdToCny > 0) {
            const rateEl = document.getElementById('pRate') as HTMLInputElement | null;
            if (rateEl) rateEl.value = String(sc.usdToCny);
            syncedDraftRate = sc.usdToCny;
            pricingDirty = true;
            parts.push(`实时汇率 ¥${sc.usdToCny}`);
          }
          pricingStatusMsg = `同步成功（${sc.count ?? 0} 模型）：${parts.join('，')}。点「保存并重算」覆盖生效，或点「撤销」放弃`;
          updatePricingStatusText(latestSnap);
          syncDraftUi();
        } else {
          pricingStatusMsg = `同步失败：${sc.error || '网络不可用，已使用本地价'}`;
          updatePricingStatusText(latestSnap);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        pricingStatusMsg = msg.includes('Unknown tool') || msg.includes('not found')
          ? '服务端仍是旧版本，请在 MCP Servers 刷新 telemetry-panel_monitor 后重试'
          : `同步失败：${msg || '网络不可用，已使用本地价'}`;
        updatePricingStatusText(latestSnap);
      } finally {
        syncingOnline = false;
        syncOnlineBtn.disabled = false;
      }
    };
  }
  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) {
    autoBtn.onclick = () => {
      autoRefresh = !autoRefresh;
      setupPolling();
      render(latestSnap);
    };
  }
  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      void fetchSnapshot();
    };
  }
}

async function fetchSnapshot(): Promise<void> {
  if (inFlight) return;
  inFlight = true;
  try {
    const args = selectedConvId ? { conversationId: selectedConvId } : {};
    const res = await app.callServerTool({
      name: 'get_telemetry_snapshot',
      arguments: args,
    });
    if (res && res.structuredContent) {
      render(res.structuredContent as Snapshot);
    }
  } catch {
    // Ignore transient poll errors while host reloads
  } finally {
    inFlight = false;
  }
}

function setupPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
  if (autoRefresh) {
    pollTimer = window.setInterval(() => {
      void fetchSnapshot();
    }, refreshIntervalMs);
  }
}

app.ontoolresult = (result) => {
  if (result && result.structuredContent) {
    render(result.structuredContent as Snapshot);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function init(): Promise<void> {
  render(null);
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  setupPolling();
  // Trigger an initial fetch if ontoolresult hasn't arrived yet
  window.setTimeout(() => {
    if (!latestSnap) void fetchSnapshot();
  }, 300);
}

void init();
