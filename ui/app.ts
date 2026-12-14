import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from './mcpLite';

interface StepRow {
  seq: number;
  kind?: 'planner' | 'checkpoint';
  model: string;
  inTok: number;
  cacheTok: number;
  outTok: number;
  cachePct: number;
  costCny: number;
  tierActive?: boolean;
  tierThreshold?: number;
  hasTools: boolean;
  inCurrentTurn: boolean;
  createdAt: string;
}

interface PricingTier {
  threshold: number;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
}

interface ProviderOption {
  id: string;
  label: string;
  isOfficial: boolean;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  contextWindow: number;
  tiers: PricingTier[];
}

interface ModelRow {
  model: string;
  steps: number;
  inTok: number;
  cacheTok: number;
  outTok: number;
  totalTok: number;
  cachePct: number;
  costCny: number;
  costSharePct: number;
}

type ModuleId = 'hero' | 'context' | 'session' | 'today' | 'records';
type PresetId = 'minimal' | 'balanced' | 'full' | 'custom';
type MainTab = 'live' | 'detail' | 'settings';

interface VisibleSections {
  hero: boolean;
  context: boolean;
  session: boolean;
  today: boolean;
  records: boolean;
}

interface UiPreferences {
  preset: PresetId;
  moduleOrder: ModuleId[];
  visibleSections: VisibleSections;
  showPriceSub: boolean;
  showTokenSplit: boolean;
  recordCols: 'compact' | 'full';
  cardStyle: 'seamless' | 'cards';
  pageSize: number;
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
  tiers?: PricingTier[];
  providerName?: string;
  providerOfficial?: boolean;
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
  visibleSections?: Partial<VisibleSections>;
  pageSize?: number;
  uiPreferences?: Partial<UiPreferences>;
  recentSteps?: StepRow[];
  recentStepsTotal?: number;
  recentStepsTruncated?: boolean;
  modelBreakdown?: ModelRow[];
  conversations?: ConvOption[];
  updatedAt?: number;
}

const MODULE_META: Record<ModuleId, { title: string; desc: string }> = {
  hero: { title: '本次任务指标', desc: '费用、速率、命中与实时计时' },
  context: { title: '上下文占用', desc: '当前对话上下文窗口进度' },
  session: { title: '当前会话累计', desc: '轮次、总费用、总 Token 与均速' },
  today: { title: '今日全部会话', desc: '今日跨会话总花费与 Token' },
  records: { title: '近期动态列表', desc: '最新调用流水与快捷跳转' },
};

const ALL_MODULES: ModuleId[] = ['hero', 'context', 'session', 'today', 'records'];

const PRESET_DEFS: Record<'minimal' | 'balanced' | 'full', Omit<UiPreferences, 'pageSize'>> = {
  minimal: {
    preset: 'minimal',
    moduleOrder: ['hero', 'context', 'session', 'today', 'records'],
    visibleSections: { hero: true, context: true, session: false, today: false, records: false },
    showPriceSub: false,
    showTokenSplit: false,
    recordCols: 'compact',
    cardStyle: 'seamless',
  },
  balanced: {
    preset: 'balanced',
    moduleOrder: ['hero', 'context', 'session', 'today', 'records'],
    visibleSections: { hero: true, context: true, session: true, today: true, records: true },
    showPriceSub: false,
    showTokenSplit: false,
    recordCols: 'compact',
    cardStyle: 'seamless',
  },
  full: {
    preset: 'full',
    moduleOrder: ['hero', 'context', 'session', 'today', 'records'],
    visibleSections: { hero: true, context: true, session: true, today: true, records: true },
    showPriceSub: true,
    showTokenSplit: true,
    recordCols: 'full',
    cardStyle: 'cards',
  },
};

const app = new App({ name: 'telemetry-panel', version: '2.0.0' }, {});

const MIN_INTERVAL_S = 0.5;
const MAX_INTERVAL_S = 60;
const FALLBACK_TARGET_H = 740;
const LITE_STEPS_LIMIT = 20;

let selectedConvId = '';
let userChoseConvMode = false;
let autoLockedConv = false;
let autoRefresh = true;
let refreshIntervalMs = 3000;
let intervalSynced = false;
let pollTimer: number | null = null;
let lastFocusRefreshAt = 0;
let liveTimer: number | null = null;
let liveAnchorElapsedS = 0;
let liveAnchorPerfMs = 0;
let liveConvId = '';
let inFlight = false;
let pendingFullSteps = false;
let lastReqWasFull = false;
let latestSnap: Snapshot | null = null;

let shellMounted = false;
let lastConvSig = '';
let activeTab: MainTab = 'live';
let detailTab: 'steps' | 'models' = 'steps';
let onlyCurrentTurn = false;
let recordsPage = 1;
let lastRenderedConvId = '';

let pricingStatusMsg = '';
let pricingErrorMsg = '';
let pricingDirty = false;
let syncedDraftRate: number | null = null;
let syncingOnline = false;
let draftProviders: ProviderOption[] = [];
let selectedProviderId = '';
let draftTiers: PricingTier[] = [];
let draftProviderName = '';
let draftProviderOfficial = false;
let providerMenuOpen = false;

let activeTipKey = '';

let prefsSynced = false;
let uiPrefs: UiPreferences = {
  ...PRESET_DEFS.balanced,
  visibleSections: { ...PRESET_DEFS.balanced.visibleSections },
  moduleOrder: [...PRESET_DEFS.balanced.moduleOrder],
  pageSize: 0,
};

let hostMaxHeightPx: number | null = null;
let lastRowH = 26;
let dynamicLiveRows = 7;
let dynamicDetailRows = 16;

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
  const totalTenths = Math.round(s * 10);
  if (totalTenths < 600) return `${(totalTenths / 10).toFixed(1)}s`;
  const totalSec = Math.round(s);
  const m = Math.floor(totalSec / 60);
  const r = totalSec % 60;
  return `${m}m${r}s`;
}

function fmtLiveDur(s: number): string {
  const totalTenths = Math.round(Math.max(0, s) * 10);
  if (totalTenths < 600) return `${(totalTenths / 10).toFixed(1)}s`;
  const m = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const sec = remTenths / 10;
  const secStr = sec < 10 ? `0${sec.toFixed(1)}` : sec.toFixed(1);
  return `${m}m${secStr}s`;
}

function getDisplayLiveS(baseElapsedS: number, convId: string): number {
  const safeBase = Math.max(0, baseElapsedS);
  if (liveTimer !== null && liveConvId === convId) {
    const current = liveAnchorElapsedS + (performance.now() - liveAnchorPerfMs) / 1000;
    if (current > safeBase && current - safeBase < 2.0) {
      return current;
    }
  }
  return safeBase;
}

function syncLiveTimer(isRunning: boolean, baseElapsedS: number, convId: string): void {
  if (!isRunning || !autoRefresh) {
    if (liveTimer !== null) {
      window.clearInterval(liveTimer);
      liveTimer = null;
    }
    if (!isRunning) liveConvId = '';
    return;
  }
  const safeBase = Math.max(0, baseElapsedS);
  const current = liveAnchorElapsedS + (performance.now() - liveAnchorPerfMs) / 1000;
  const keepMonotonic =
    liveTimer !== null && liveConvId === convId && current > safeBase && current - safeBase < 2.0;
  if (!keepMonotonic) {
    liveAnchorElapsedS = safeBase;
    liveAnchorPerfMs = performance.now();
    liveConvId = convId;
  }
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

function normalizePrefs(raw?: Partial<UiPreferences> | null, legacyVis?: Partial<VisibleSections>, legacyPs?: number): UiPreferences {
  const base = PRESET_DEFS.balanced;
  const order: ModuleId[] = [];
  if (Array.isArray(raw?.moduleOrder)) {
    for (const item of raw.moduleOrder) {
      if (ALL_MODULES.includes(item as ModuleId) && !order.includes(item as ModuleId)) {
        order.push(item as ModuleId);
      }
    }
  }
  for (const m of ALL_MODULES) {
    if (!order.includes(m)) order.push(m);
  }
  const visRaw = raw?.visibleSections || legacyVis || {};
  const visibleSections: VisibleSections = {
    hero: visRaw.hero ?? true,
    context: visRaw.context ?? true,
    session: visRaw.session ?? true,
    today: visRaw.today ?? true,
    records: visRaw.records ?? true,
  };
  const presetRaw = raw?.preset;
  const preset: PresetId =
    presetRaw === 'minimal' || presetRaw === 'balanced' || presetRaw === 'full' || presetRaw === 'custom'
      ? presetRaw
      : 'balanced';
  const psRaw = typeof raw?.pageSize === 'number' ? raw.pageSize : typeof legacyPs === 'number' ? legacyPs : 0;
  const pageSize = psRaw <= 0 ? 0 : Math.max(4, Math.min(50, Math.round(psRaw)));
  return {
    preset,
    moduleOrder: order,
    visibleSections,
    showPriceSub: typeof raw?.showPriceSub === 'boolean' ? raw.showPriceSub : base.showPriceSub,
    showTokenSplit: typeof raw?.showTokenSplit === 'boolean' ? raw.showTokenSplit : base.showTokenSplit,
    recordCols: raw?.recordCols === 'full' || raw?.recordCols === 'compact' ? raw.recordCols : base.recordCols,
    cardStyle: raw?.cardStyle === 'cards' || raw?.cardStyle === 'seamless' ? raw.cardStyle : base.cardStyle,
    pageSize,
  };
}

function getEffectivePageSize(): number {
  if (uiPrefs.pageSize > 0) return uiPrefs.pageSize;
  return activeTab === 'detail' ? dynamicDetailRows : dynamicLiveRows;
}

function recalcHostPageSize(): void {
  if (activeTab === 'settings' || uiPrefs.pageSize > 0) return;
  if (activeTab === 'detail' && detailTab !== 'steps') return;
  const wrap = document.getElementById('stepsWrap');
  if (!wrap) return;

  const rowEl = wrap.querySelector('tbody tr') as HTMLElement | null;
  const rowsInDom = wrap.querySelectorAll('tbody tr').length;
  if (rowEl && rowsInDom > 0) {
    const h = rowEl.getBoundingClientRect().height;
    if (h >= 18 && h <= 46) lastRowH = h;
  }

  const targetH = hostMaxHeightPx !== null ? hostMaxHeightPx : FALLBACK_TARGET_H;
  const topY = wrap.getBoundingClientRect().top;
  const headH = (wrap.querySelector('.steps-title') as HTMLElement | null)?.getBoundingClientRect().height || 30;
  const theadH = (wrap.querySelector('thead') as HTMLElement | null)?.getBoundingClientRect().height || 23;
  const pagerH = (wrap.querySelector('.pager') as HTMLElement | null)?.getBoundingClientRect().height || 32;
  const bottomPad = hostMaxHeightPx !== null ? 14 : 12;
  const avail = targetH - topY - headH - theadH - pagerH - bottomPad;
  const minRows = activeTab === 'detail' ? 8 : 4;
  const fit = Math.max(minRows, Math.min(35, Math.floor(avail / lastRowH)));

  if (activeTab === 'detail') {
    if (fit !== dynamicDetailRows) {
      dynamicDetailRows = fit;
      if (latestSnap) render(latestSnap);
    }
  } else if (fit !== dynamicLiveRows) {
    dynamicLiveRows = fit;
    if (latestSnap) render(latestSnap);
  }
}

function applyHostDims(ctx: { containerDimensions?: { height?: number; maxHeight?: number } } | undefined): void {
  const dims = ctx?.containerDimensions;
  const h = dims?.maxHeight ?? dims?.height;
  if (typeof h === 'number' && Number.isFinite(h) && h > 200) {
    if (hostMaxHeightPx !== h) {
      hostMaxHeightPx = h;
      window.requestAnimationFrame(recalcHostPageSize);
    }
  }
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

function needsFullSteps(snap?: Snapshot | null): boolean {
  if (activeTab === 'detail' || onlyCurrentTurn || recordsPage > 1) return true;
  const effSize = getEffectivePageSize();
  if (effSize > LITE_STEPS_LIMIT) return true;
  if (snap?.recentStepsTruncated && effSize > (snap.recentSteps?.length ?? 0)) return true;
  return false;
}

function showTip(key: string, target: HTMLElement): void {
  const html = latestSnap ? renderTipHtml(key, latestSnap) : '';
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

function renderTipHtml(key: string, snap: Snapshot): string {
  const rate = snap.usdToCny ?? 7.25;
  const ap = snap.activePricing;

  if (key === 'cost') {
    if (!ap) return '';
    const tiers = ap.tiers || [];
    const tierRowsHtml =
      tiers.length > 0
        ? `<div class="tip-sep"></div>
         <div class="tip-row"><span>≤${fmtTok(tiers[0].threshold)} 基础档</span><span class="mono">$${fmtUsdShort(ap.baseInputPerM ?? ap.inputPerM)} / $${fmtUsdShort(ap.baseCacheReadPerM ?? ap.cacheReadPerM)} / $${fmtUsdShort(ap.baseOutputPerM ?? ap.outputPerM)}</span></div>
         ${tiers.map((t) => `<div class="tip-row"><span>&gt;${fmtTok(t.threshold)} 阶梯档</span><span class="mono">$${fmtUsdShort(t.inputPerM)} / $${fmtUsdShort(t.cacheReadPerM)} / $${fmtUsdShort(t.outputPerM)}</span></div>`).join('')}`
        : '';
    const activeTierLabel = ap.tierActive && ap.tierThreshold ? `（>${fmtTok(ap.tierThreshold)} 阶梯）` : '';
    const officialBadgeHtml = ap.providerOfficial ? `<span class="official-badge mini">官方</span>` : '';
    const provRow = ap.providerName
      ? `<div class="tip-row"><span>计价供应商</span><span class="prov-left">${officialBadgeHtml}<span>${esc(ap.providerName)}</span></span></div>`
      : '';
    return `
      <div class="tip-title">实时计价详情 · ${esc(sourceLabel(ap.source))}${activeTierLabel}</div>
      <div class="tip-row"><span>命中规则</span><span class="mono">${esc(ap.matchedKey)}</span></div>
      ${provRow}
      <div class="tip-row"><span>输入单价</span><span class="mono">$${fmtUsdShort(ap.inputPerM)} (¥${(ap.inputPerM * rate).toFixed(2)}) / 1M</span></div>
      <div class="tip-row"><span>缓存读取</span><span class="mono">$${fmtUsdShort(ap.cacheReadPerM)} (¥${(ap.cacheReadPerM * rate).toFixed(2)}) / 1M</span></div>
      <div class="tip-row"><span>输出单价</span><span class="mono">$${fmtUsdShort(ap.outputPerM)} (¥${(ap.outputPerM * rate).toFixed(2)}) / 1M</span></div>
      ${tierRowsHtml}
      <div class="tip-sep"></div>
      <div class="tip-row"><span>换算汇率（${esc(rateSourceLabel(snap.rateSource))}）</span><span class="mono">1 USD = ${rate} CNY</span></div>
    `;
  }

  if (key === 'speed') {
    return `
      <div class="tip-title">速率与耗时明细</div>
      <div class="tip-row"><span>本次纯模型耗时</span><span class="mono">${fmtDur(snap.turnModelS ?? 0)}</span></div>
      <div class="tip-row"><span>本次端到端耗时</span><span class="mono">${fmtDur(snap.turnLatencyS ?? 0)}</span></div>
      <div class="tip-row"><span>本次输出 Token</span><span class="mono">${fmtNum(snap.turnOut ?? 0)}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>会话平均速率</span><span class="mono">${snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--'}</span></div>
      <div class="tip-row"><span>会话累计模型耗时</span><span class="mono">${fmtDur(snap.sessionModelS ?? 0)}</span></div>
    `;
  }

  if (key === 'cache') {
    return `
      <div class="tip-title">本次任务 Token 构成</div>
      <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(snap.turnIn ?? 0)}</span></div>
      <div class="tip-row"><span>缓存命中读取</span><span class="mono">${fmtNum(snap.turnCache ?? 0)}</span></div>
      <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(snap.turnOut ?? 0)}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>本次合计</span><span class="mono">${fmtNum(snap.turnTokens ?? 0)} tok</span></div>
      <div class="tip-row"><span>本次缓存命中率</span><span class="mono">${(snap.turnCachePct ?? 0).toFixed(1)}%</span></div>
    `;
  }

  if (key === 'ctx') {
    const ctxUsed = snap.ctxUsedTokens ?? 0;
    const ctxWin = snap.ctxWindow ?? 0;
    const ctxRemain = Math.max(0, ctxWin - ctxUsed);
    let tierCtxRow = '';
    if (ap && ap.tiers && ap.tiers.length > 0) {
      const nextTier = ap.tiers.find((t) => ctxUsed <= t.threshold);
      if (ap.tierActive && ap.tierThreshold) {
        tierCtxRow = `<div class="tip-sep"></div><div class="tip-row"><span>阶梯计费状态</span><span class="mono warn-txt">已触发 &gt;${fmtTok(ap.tierThreshold)} 阶梯档</span></div>`;
      } else if (nextTier) {
        tierCtxRow = `<div class="tip-sep"></div><div class="tip-row"><span>距下一阶梯 (&gt;${fmtTok(nextTier.threshold)})</span><span class="mono">还剩 ${fmtTok(Math.max(0, nextTier.threshold - ctxUsed))} tok</span></div>`;
      }
    }
    return `
      <div class="tip-title">上下文窗口明细</div>
      <div class="tip-row"><span>当前占用</span><span class="mono">${fmtNum(ctxUsed)} tok (${(snap.ctxPct ?? 0).toFixed(1)}%)</span></div>
      <div class="tip-row"><span>剩余可用</span><span class="mono">${ctxWin > 0 ? `${fmtNum(ctxRemain)} tok` : '--'}</span></div>
      <div class="tip-row"><span>窗口上限</span><span class="mono">${ctxWin > 0 ? `${fmtNum(ctxWin)} tok` : '--'}</span></div>
      ${tierCtxRow}
    `;
  }

  if (key === 'session') {
    const turns = Math.max(snap.turns ?? 1, 1);
    const steps = Math.max(snap.steps ?? 1, 1);
    const sessCost = snap.sessionCostCny ?? 0;
    return `
      <div class="tip-title">当前会话累计明细</div>
      <div class="tip-row"><span>轮次与步数</span><span class="mono">${snap.turns ?? 0} 轮 · ${snap.steps ?? 0} 步</span></div>
      <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(snap.totalIn ?? 0)} tok</span></div>
      <div class="tip-row"><span>缓存命中读取</span><span class="mono">${fmtNum(snap.totalCache ?? 0)} tok</span></div>
      <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(snap.totalOut ?? 0)} tok</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>平均每轮 / 每步</span><span class="mono">${fmtCny(sessCost / turns)} / ${fmtCny(sessCost / steps)}</span></div>
    `;
  }

  if (key === 'today') {
    const todayConvs = Math.max(snap.todayConversations ?? 1, 1);
    const todayCost = snap.todayCostCny ?? 0;
    return `
      <div class="tip-title">今日全部会话（今日 00:00 起）</div>
      <div class="tip-row"><span>今日活跃会话</span><span class="mono">${snap.todayConversations ?? 0} 个</span></div>
      <div class="tip-row"><span>今日总费用</span><span class="mono">${fmtCny(todayCost)}</span></div>
      <div class="tip-row"><span>今日总 Token</span><span class="mono">${fmtNum(snap.todayTokens ?? 0)}</span></div>
      <div class="tip-row"><span>单会话均摊</span><span class="mono">${fmtCny(todayCost / todayConvs)}</span></div>
    `;
  }

  if (key === 'fx') {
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
    return `
      <div class="tip-title">汇率与在线价格库</div>
      <div class="tip-row"><span>当前生效汇率</span><span class="mono">1 USD = ${rate} CNY（${esc(rateSourceLabel(snap.rateSource))}）</span></div>
      <div class="tip-row"><span>在线实时汇率</span><span class="mono">${om?.usdToCny ? `¥${om.usdToCny}（${esc(om.fxProvider || '在线')}）` : '未拉取'}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>公开价格库</span><span class="mono">${om && om.count > 0 ? `${esc(om.provider)} · ${om.count} 模型` : '未缓存'}</span></div>
      <div class="tip-row"><span>最近同步</span><span class="mono">${esc(fxSyncTime)}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>优先级</span><span>本地配置 &gt; 在线公开价 &gt; 默认价</span></div>
    `;
  }

  if (key === 'refresh') {
    return `
      <div class="tip-title">刷新状态</div>
      <div class="tip-row"><span>自动轮询</span><span class="mono">${autoRefresh ? `每 ${fmtIntervalSec(refreshIntervalMs)} 秒` : '已暂停'}</span></div>
      <div class="tip-row"><span>自定义范围</span><span class="mono">前往「配置」可调 0.5s ~ 60s</span></div>
    `;
  }

  if (key === 'conv') {
    const modeLabel = selectedConvId
      ? (autoLockedConv ? '侧栏默认锁定当前会话' : '固定查看选中会话')
      : '自动跟随最近交互会话';
    return `
      <div class="tip-title">当前统计会话</div>
      <div class="tip-row"><span>模式</span><span>${modeLabel}</span></div>
      <div class="tip-row"><span>会话标题</span><span>${esc(snap.title || '未知')}</span></div>
      <div class="tip-row"><span>会话 ID</span><span class="mono">${esc((snap.conversationId || '').slice(0, 12) || '--')}</span></div>
    `;
  }

  if (key === 'btnAuto') return `<div class="tip-mini">${autoRefresh ? `每 ${fmtIntervalSec(refreshIntervalMs)}s 自动刷新，点击暂停` : '已暂停自动刷新，点击恢复'}</div>`;
  if (key === 'btnRefresh') return `<div class="tip-mini">立即重新读取当前会话日志</div>`;
  if (key === 'btnRevert') return `<div class="tip-mini">放弃当前草稿，还原为已保存单价与汇率</div>`;
  if (key === 'btnSync') return `<div class="tip-mini">拉取最新公开模型价与实时汇率并预填到输入框（保存才覆盖）</div>`;
  if (key === 'btnOnlyTurn') return `<div class="tip-mini">${onlyCurrentTurn ? '当前仅看本次任务，点击查看本会话全部调用' : '点击只筛选本次任务的调用（左侧蓝条标识）'}</div>`;
  if (key === 'pageJump') return `<div class="tip-mini">输入页码后按回车或失焦快速跳转</div>`;

  if (key.startsWith('step-')) {
    const seq = Number(key.slice(5));
    const st = (snap.recentSteps || []).find((row) => row.seq === seq);
    if (!st) return '';
    const kindText = st.kind === 'checkpoint' ? '上下文压缩 (CHECKPOINT)' : '模型调用';
    return `
      <div class="tip-title">第 #${st.seq} 步调用明细${st.inCurrentTurn ? '（本次任务）' : ''}</div>
      <div class="tip-row"><span>类型</span><span>${kindText}</span></div>
      <div class="tip-row"><span>调用时间</span><span class="mono">${esc(fmtStepFullTime(st.createdAt))}</span></div>
      <div class="tip-row"><span>使用模型</span><span class="mono">${esc(st.model)}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(st.inTok)} tok</span></div>
      <div class="tip-row"><span>缓存读取</span><span class="mono">${fmtNum(st.cacheTok)} tok</span></div>
      <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(st.outTok)} tok</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>缓存命中率</span><span class="mono">${st.cachePct.toFixed(1)}%</span></div>
      <div class="tip-row"><span>单步估算${st.tierActive && st.tierThreshold ? ` (>${fmtTok(st.tierThreshold)})` : ''}</span><span class="mono">${fmtCny(st.costCny)}</span></div>
    `;
  }

  if (key.startsWith('model-')) {
    const mi = Number(key.slice(6));
    const mr = (snap.modelBreakdown || [])[mi];
    if (!mr) return '';
    return `
      <div class="tip-title">${esc(mr.model)}</div>
      <div class="tip-row"><span>调用步数</span><span class="mono">${mr.steps} 步</span></div>
      <div class="tip-row"><span>估算费用</span><span class="mono">${fmtCny(mr.costCny)}（占比 ${mr.costSharePct.toFixed(1)}%）</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(mr.inTok)} tok</span></div>
      <div class="tip-row"><span>缓存读取</span><span class="mono">${fmtNum(mr.cacheTok)} tok</span></div>
      <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(mr.outTok)} tok</span></div>
      <div class="tip-sep"></div>
      <div class="tip-row"><span>缓存命中率</span><span class="mono">${mr.cachePct.toFixed(1)}%</span></div>
    `;
  }

  return '';
}

function persistUiPreferences(): void {
  void app
    .callServerTool({
      name: 'set_ui_preferences',
      arguments: {
        preset: uiPrefs.preset,
        moduleOrder: uiPrefs.moduleOrder,
        visibleSections: uiPrefs.visibleSections,
        showPriceSub: uiPrefs.showPriceSub,
        showTokenSplit: uiPrefs.showTokenSplit,
        recordCols: uiPrefs.recordCols,
        cardStyle: uiPrefs.cardStyle,
        pageSize: uiPrefs.pageSize,
      },
    })
    .catch(() => {});
}

function closeProviderMenu(): void {
  providerMenuOpen = false;
  document.getElementById('pProviderBtn')?.classList.remove('open');
  document.getElementById('pProviderMenu')?.classList.add('hidden');
}

function positionProviderMenu(btn: HTMLElement, menu: HTMLElement): void {
  const rect = btn.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.max(rect.width, 220);
  menu.style.width = `${Math.round(Math.min(w, vw - 16))}px`;
  menu.style.left = `${Math.round(Math.max(8, Math.min(rect.left, vw - w - 8)))}px`;
  const spaceBelow = vh - rect.bottom - 10;
  const spaceAbove = rect.top - 10;
  const menuH = Math.min(220, menu.scrollHeight || 180);
  if (spaceBelow < menuH && spaceAbove > spaceBelow) {
    menu.style.top = `${Math.round(Math.max(8, rect.top - menuH - 4))}px`;
  } else {
    menu.style.top = `${Math.round(rect.bottom + 4)}px`;
  }
}

function syncProviderSelectUi(): void {
  const row = document.getElementById('providerRow');
  const btn = document.getElementById('pProviderBtn');
  const menu = document.getElementById('pProviderMenu');
  if (!row || !btn || !menu) return;
  if (draftProviders.length === 0) {
    row.classList.add('hidden');
    closeProviderMenu();
    btn.innerHTML = '';
    menu.innerHTML = '';
  } else {
    row.classList.remove('hidden');
    const active = draftProviders.find((p) => p.id === selectedProviderId) || draftProviders[0];
    const activeBadge = active.isOfficial ? `<span class="official-badge">官方</span>` : '';
    btn.innerHTML = `
      <span class="prov-left">${activeBadge}<span class="prov-name">${esc(active.label)}</span></span>
      <span class="prov-right mono">$${fmtUsdShort(active.inputPerM)}/$${fmtUsdShort(active.outputPerM)}<span class="prov-caret">▾</span></span>
    `;
    menu.innerHTML = draftProviders
      .map((p) => {
        const badge = p.isOfficial ? `<span class="official-badge">官方</span>` : '';
        const isAct = p.id === active.id;
        return `
          <button type="button" class="prov-opt${isAct ? ' active' : ''}" data-prov-id="${esc(p.id)}">
            <span class="prov-left">${badge}<span class="prov-name">${esc(p.label)}</span></span>
            <span class="prov-opt-price mono">$${fmtUsdShort(p.inputPerM)}/$${fmtUsdShort(p.outputPerM)}</span>
          </button>
        `;
      })
      .join('');
    btn.classList.toggle('open', providerMenuOpen);
    menu.classList.toggle('hidden', !providerMenuOpen);
    if (providerMenuOpen) {
      positionProviderMenu(btn, menu);
    }
  }
}

function updateTierSummaryText(): void {
  const el = document.getElementById('tierSummaryLine');
  if (!el) return;
  if (draftTiers.length === 0) {
    el.textContent = '分段阶梯：无（全上下文窗口统一单价）';
    el.classList.remove('has-tier');
  } else {
    const desc = draftTiers
      .map((t) => `>${fmtTok(t.threshold)}：$ ${fmtUsdShort(t.inputPerM)}/${fmtUsdShort(t.cacheReadPerM)}/${fmtUsdShort(t.outputPerM)}`)
      .join('；');
    el.textContent = `分段阶梯：${desc}`;
    el.classList.add('has-tier');
  }
}

function applyProviderOptionToInputs(opt: ProviderOption): void {
  selectedProviderId = opt.id;
  draftProviderName = opt.label;
  draftProviderOfficial = Boolean(opt.isOfficial);
  draftTiers = opt.tiers ? [...opt.tiers] : [];
  const inEl = document.getElementById('pIn') as HTMLInputElement | null;
  const cacheEl = document.getElementById('pCache') as HTMLInputElement | null;
  const outEl = document.getElementById('pOut') as HTMLInputElement | null;
  const ctxKEl = document.getElementById('pCtxK') as HTMLInputElement | null;
  if (inEl) inEl.value = String(opt.inputPerM);
  if (cacheEl) cacheEl.value = String(opt.cacheReadPerM);
  if (outEl) outEl.value = String(opt.outputPerM);
  if (ctxKEl && opt.contextWindow) {
    ctxKEl.value = String(Math.round(opt.contextWindow / 1000));
  }
  pricingDirty = true;
  pricingErrorMsg = '';
  updateTierSummaryText();
}

function syncDraftUi(): void {
  const draftBadge = document.getElementById('draftBadge');
  if (draftBadge) draftBadge.classList.toggle('hidden', !pricingDirty);
  const revertBtn = document.getElementById('revertPricingBtn') as HTMLButtonElement | null;
  if (revertBtn) revertBtn.disabled = !pricingDirty;
  const errEl = document.getElementById('pricingError');
  if (errEl) {
    errEl.textContent = pricingErrorMsg;
    errEl.classList.toggle('hidden', !pricingErrorMsg);
  }
  syncNavBadges(latestSnap);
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
    statusEl.textContent = '修改后点击「保存并重算」即可覆盖生效并重算历史';
  }
}

function populatePricingDrawer(snap: Snapshot | null): void {
  if (!snap) return;
  pricingDirty = false;
  pricingErrorMsg = '';
  syncedDraftRate = null;
  draftProviders = [];
  selectedProviderId = '';
  closeProviderMenu();
  const ap = snap.activePricing;
  draftTiers = ap?.tiers ? [...ap.tiers] : [];
  draftProviderName = ap?.providerName || '';
  draftProviderOfficial = Boolean(ap?.providerOfficial);
  const keyEl = document.getElementById('pModelKey') as HTMLInputElement | null;
  const inEl = document.getElementById('pIn') as HTMLInputElement | null;
  const cacheEl = document.getElementById('pCache') as HTMLInputElement | null;
  const outEl = document.getElementById('pOut') as HTMLInputElement | null;
  const ctxKEl = document.getElementById('pCtxK') as HTMLInputElement | null;
  const rateEl = document.getElementById('pRate') as HTMLInputElement | null;
  const rateLabel = document.getElementById('pRateLabel');
  const modelInfo = document.getElementById('drawerModelInfo');
  if (keyEl && ap) keyEl.value = ap.source === 'local' ? ap.matchedKey : ap.suggestedKey;
  if (inEl && ap) inEl.value = String(ap.baseInputPerM ?? ap.inputPerM);
  if (cacheEl && ap) cacheEl.value = String(ap.baseCacheReadPerM ?? ap.cacheReadPerM);
  if (outEl && ap) outEl.value = String(ap.baseOutputPerM ?? ap.outputPerM);
  if (ctxKEl) {
    const winVal = ap?.contextWindow ?? snap.ctxWindow ?? 0;
    ctxKEl.value = winVal > 0 ? String(Math.round(winVal / 1000)) : '';
  }
  if (rateEl) rateEl.value = String(snap.usdToCny ?? 7.25);
  if (rateLabel) rateLabel.textContent = `汇率(${rateSourceLabel(snap.rateSource)})`;
  if (modelInfo) {
    const curModel = snap.model || 'unknown';
    const offBadge = ap?.providerOfficial ? `<span class="official-badge mini">官方</span>` : '';
    const provSuffix = ap?.providerName ? ` · ${ap.providerName}` : '';
    const badge = ap
      ? `<span class="drawer-meta-badges">${offBadge}<span class="price-src src-${ap.source}">${sourceLabel(ap.source)}${esc(provSuffix)}</span></span>`
      : '';
    modelInfo.innerHTML = `<span class="drawer-model-name">${esc(curModel)}</span>${badge}`;
  }
  updateTierSummaryText();
  syncProviderSelectUi();
  updatePricingStatusText(snap);
  syncDraftUi();
}

function syncSettingsLayoutUi(): void {
  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    const pid = btn.getAttribute('data-preset');
    btn.classList.toggle('active', uiPrefs.preset === pid);
  });
  const customPill = document.getElementById('presetCustomTag');
  if (customPill) {
    customPill.classList.toggle('hidden', uiPrefs.preset !== 'custom');
  }

  const list = document.getElementById('moduleOrderList');
  if (list) {
    list.innerHTML = uiPrefs.moduleOrder
      .map((mod, idx) => {
        const meta = MODULE_META[mod];
        const checked = uiPrefs.visibleSections[mod] ? 'checked' : '';
        const upDis = idx === 0 ? 'disabled' : '';
        const downDis = idx === uiPrefs.moduleOrder.length - 1 ? 'disabled' : '';
        return `
          <div class="mod-row" data-mod-id="${mod}">
            <label class="mod-check">
              <input type="checkbox" data-mod-vis="${mod}" ${checked} />
              <span class="mod-name">${meta.title}</span>
              <span class="mod-desc">${meta.desc}</span>
            </label>
            <div class="mod-arrows">
              <button type="button" class="arrow-btn" data-mod-move="${mod}:-1" aria-label="上移 ${meta.title}" ${upDis}>↑</button>
              <button type="button" class="arrow-btn" data-mod-move="${mod}:1" aria-label="下移 ${meta.title}" ${downDis}>↓</button>
            </div>
          </div>
        `;
      })
      .join('');
  }

  const setCb = (id: string, val: boolean): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.checked = val;
  };
  setCb('optPriceSub', uiPrefs.showPriceSub);
  setCb('optTokenSplit', uiPrefs.showTokenSplit);
  setCb('optFullCols', uiPrefs.recordCols === 'full');
  setCb('optCardBorder', uiPrefs.cardStyle === 'cards');

  const intervalInput = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (intervalInput && document.activeElement !== intervalInput) {
    intervalInput.value = fmtIntervalSec(refreshIntervalMs);
  }

  const psAutoBtn = document.getElementById('pageSizeAutoBtn');
  const psInput = document.getElementById('pageSizeInput') as HTMLInputElement | null;
  if (psAutoBtn) psAutoBtn.classList.toggle('active', uiPrefs.pageSize === 0);
  if (psInput && document.activeElement !== psInput) {
    psInput.value = uiPrefs.pageSize > 0 ? String(uiPrefs.pageSize) : '';
    psInput.placeholder = '自动';
  }
}

function syncNavBadges(snap: Snapshot | null): void {
  const tabDetailCount = document.getElementById('tabDetailCount');
  if (tabDetailCount) {
    const n = snap?.recentStepsTotal ?? snap?.steps ?? snap?.recentSteps?.length ?? 0;
    tabDetailCount.textContent = n > 0 ? `(${n})` : '';
  }
  const tabSettingsBadge = document.getElementById('tabSettingsBadge');
  if (tabSettingsBadge) {
    if (pricingDirty) {
      tabSettingsBadge.textContent = '未保存';
      tabSettingsBadge.className = 'tab-badge warn';
    } else if (snap?.activePricing?.source === 'default') {
      tabSettingsBadge.textContent = '默认价';
      tabSettingsBadge.className = 'tab-badge warn';
    } else {
      tabSettingsBadge.textContent = '';
      tabSettingsBadge.className = 'tab-badge hidden';
    }
  }
}

function ensureShell(): void {
  if (shellMounted) return;
  const root = document.getElementById('app');
  if (!root) return;
  root.innerHTML = `
    <header class="top-chrome">
      <div class="toolbar">
        <select id="convSelect" data-tip="conv" aria-label="选择会话">
          <option value="">自动跟随最新活跃会话</option>
        </select>
        <button id="autoBtn" type="button" class="icon-btn active" data-tip="btnAuto" aria-pressed="true">
          <i class="status-dot"></i><span>自动</span>
        </button>
        <button id="refreshBtn" type="button" class="icon-btn" data-tip="btnRefresh">刷新</button>
      </div>
      <nav class="nav-tabs" role="tablist" aria-label="主视图">
        <button id="tabLive" type="button" role="tab" class="nav-tab active" data-nav="live" aria-selected="true" tabindex="0">实时</button>
        <button id="tabDetail" type="button" role="tab" class="nav-tab" data-nav="detail" aria-selected="false" tabindex="-1">明细 <span id="tabDetailCount" class="tab-count"></span></button>
        <button id="tabSettings" type="button" role="tab" class="nav-tab" data-nav="settings" aria-selected="false" tabindex="-1">配置 <span id="tabSettingsBadge" class="tab-badge hidden"></span></button>
      </nav>
    </header>

    <main id="content" role="tabpanel"><div class="empty">正在加载用量数据…</div></main>

    <section id="settingsView" class="settings-view hidden" role="tabpanel" aria-labelledby="tabSettings">
      <div class="settings-card">
        <div class="sec-head">
          <span class="sec-title">视图预设与首屏布局</span>
          <span id="presetCustomTag" class="custom-tag hidden">已微调</span>
        </div>
        <div class="preset-bar" role="group" aria-label="视图预设">
          <button type="button" class="preset-btn" data-preset="minimal">极简<small>仅核心指标</small></button>
          <button type="button" class="preset-btn active" data-preset="balanced">平衡<small>推荐默认</small></button>
          <button type="button" class="preset-btn" data-preset="full">全量<small>展开全部明细</small></button>
        </div>

        <div class="sub-label">模块显隐与顺序（仅控制「实时」首屏，明细页始终全量可查）</div>
        <div id="moduleOrderList" class="mod-list"></div>

        <div class="sub-label">信息密度微调</div>
        <div class="density-grid">
          <label class="check-chip"><input id="optPriceSub" type="checkbox" /><span>常驻单价摘要</span></label>
          <label class="check-chip"><input id="optTokenSplit" type="checkbox" /><span>常驻 Token 拆解</span></label>
          <label class="check-chip"><input id="optFullCols" type="checkbox" /><span>首屏显示全 5 列</span></label>
          <label class="check-chip"><input id="optCardBorder" type="checkbox" /><span>独立卡片边框</span></label>
        </div>
      </div>

      <div class="settings-card settings-compact-row">
        <label class="compact-kv">
          <span>刷新间隔</span>
          <div class="interval-box">
            <input id="intervalInput" type="number" min="${MIN_INTERVAL_S}" max="${MAX_INTERVAL_S}" step="0.5" value="${fmtIntervalSec(refreshIntervalMs)}" aria-label="自动刷新间隔秒数" />
            <span>s</span>
          </div>
        </label>
        <div class="compact-sep" aria-hidden="true"></div>
        <div class="compact-kv">
          <span>每页条数</span>
          <div class="pagesize-controls">
            <button id="pageSizeAutoBtn" type="button" class="active">自动</button>
            <input id="pageSizeInput" class="mono" type="number" min="4" max="50" placeholder="自动" aria-label="每页调用条数" />
          </div>
        </div>
      </div>

      <div class="settings-card">
        <div class="drawer-head">
          <span class="drawer-title-wrap">模型单价、供应商与汇率（$/1M tok）<span id="draftBadge" class="draft-badge hidden">未保存</span></span>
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
        <div id="providerRow" class="drawer-row hidden">
          <label class="f-wide">
            <span>供应商（默认官方直连）</span>
            <div id="providerSelectBox" class="prov-select">
              <button id="pProviderBtn" type="button" class="prov-trigger" aria-haspopup="listbox"></button>
              <div id="pProviderMenu" class="prov-menu hidden" role="listbox"></div>
            </div>
          </label>
        </div>
        <div class="drawer-row four">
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
          <label>
            <span>窗口 (k)</span>
            <input id="pCtxK" type="number" step="1" min="1" />
          </label>
        </div>
        <div id="tierSummaryLine" class="tier-summary-line">分段阶梯：无</div>
        <div id="pricingError" class="drawer-error hidden" role="alert"></div>
        <div class="drawer-actions">
          <button id="syncOnlineBtn" type="button" data-tip="btnSync">同步在线</button>
          <button id="revertPricingBtn" type="button" data-tip="btnRevert" disabled>撤销</button>
          <button id="savePricingBtn" type="button" class="primary-btn">保存并重算</button>
        </div>
        <div id="pricingStatus" class="drawer-status tip-target" data-tip="fx"></div>
      </div>
    </section>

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
    if (from && from !== to) hideTip();
  });
  root.addEventListener('pointerdown', (e) => {
    hideTip();
    if (providerMenuOpen) {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('#providerSelectBox')) closeProviderMenu();
    }
  });
  window.addEventListener(
    'scroll',
    (e) => {
      hideTip();
      if (providerMenuOpen) {
        const provMenu = document.getElementById('pProviderMenu');
        const target = e.target as Node | null;
        if (provMenu && target && (target === provMenu || provMenu.contains(target))) return;
        closeProviderMenu();
      }
    },
    true,
  );
  window.addEventListener('resize', () => {
    hideTip();
    if (providerMenuOpen) {
      const btn = document.getElementById('pProviderBtn');
      const menu = document.getElementById('pProviderMenu');
      if (btn && menu) positionProviderMenu(btn, menu);
    }
  });

  root.addEventListener('click', (e) => {
    const navEl = (e.target as HTMLElement | null)?.closest('[data-nav]') as HTMLElement | null;
    if (navEl) {
      const targetTab = navEl.getAttribute('data-nav') as MainTab | null;
      if (targetTab) switchMainTab(targetTab);
      return;
    }

    const actionEl = (e.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-action');
    if (action === 'tab-steps') {
      detailTab = 'steps';
      render(latestSnap);
    } else if (action === 'tab-models') {
      detailTab = 'models';
      render(latestSnap);
    } else if (action === 'toggle-only-turn') {
      onlyCurrentTurn = !onlyCurrentTurn;
      recordsPage = 1;
      if (onlyCurrentTurn && latestSnap?.recentStepsTruncated) {
        void fetchSnapshot(true);
      }
      render(latestSnap);
    } else if (action === 'page-prev') {
      if (recordsPage > 1) {
        recordsPage -= 1;
        render(latestSnap);
      }
    } else if (action === 'page-next') {
      recordsPage += 1;
      if (latestSnap?.recentStepsTruncated) {
        void fetchSnapshot(true);
      }
      render(latestSnap);
    } else if (action === 'goto-detail') {
      detailTab = 'steps';
      switchMainTab('detail');
    } else if (action === 'goto-settings') {
      switchMainTab('settings');
    } else if (action === 'restore-balanced') {
      applyPreset('balanced');
    }
  });

  const applyPageJump = (input: HTMLInputElement): void => {
    const raw = parseInt(input.value, 10);
    if (Number.isFinite(raw)) {
      const maxP = Math.max(1, parseInt(input.max || '1', 10) || 1);
      recordsPage = Math.max(1, Math.min(maxP, raw));
    }
    input.blur();
    if (recordsPage > 1 && latestSnap?.recentStepsTruncated) {
      void fetchSnapshot(true);
    }
    render(latestSnap);
  };
  root.addEventListener('change', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && target.id === 'pageJumpInput') {
      applyPageJump(target as HTMLInputElement);
    }
  });
  root.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === 'Escape' && providerMenuOpen) {
      closeProviderMenu();
      return;
    }
    const target = e.target as HTMLElement | null;
    if (target && target.id === 'pageJumpInput' && ke.key === 'Enter') {
      e.preventDefault();
      applyPageJump(target as HTMLInputElement);
      return;
    }
    if (target?.classList.contains('nav-tab')) {
      const order: MainTab[] = ['live', 'detail', 'settings'];
      const curIdx = order.indexOf(activeTab);
      if (ke.key === 'ArrowRight' || ke.key === 'ArrowLeft') {
        ke.preventDefault();
        const nextIdx = (curIdx + (ke.key === 'ArrowRight' ? 1 : order.length - 1)) % order.length;
        switchMainTab(order[nextIdx]);
        const nextBtn = document.querySelector(`[data-nav="${order[nextIdx]}"]`) as HTMLElement | null;
        nextBtn?.focus();
      }
    }
  });
}

function switchMainTab(tab: MainTab): void {
  if (activeTab === tab) return;
  closeProviderMenu();
  hideTip();
  activeTab = tab;
  if (tab === 'settings' && !pricingDirty) {
    populatePricingDrawer(latestSnap);
  }
  syncToolbar(latestSnap);
  render(latestSnap);
  if (tab === 'detail' && latestSnap?.recentStepsTruncated) {
    void fetchSnapshot(true);
  }
}

function applyPreset(pid: 'minimal' | 'balanced' | 'full'): void {
  const def = PRESET_DEFS[pid];
  uiPrefs = {
    ...uiPrefs,
    preset: def.preset,
    moduleOrder: [...def.moduleOrder],
    visibleSections: { ...def.visibleSections },
    showPriceSub: def.showPriceSub,
    showTokenSplit: def.showTokenSplit,
    recordCols: def.recordCols,
    cardStyle: def.cardStyle,
  };
  prefsSynced = true;
  syncSettingsLayoutUi();
  render(latestSnap);
  persistUiPreferences();
}

function syncToolbar(snap: Snapshot | null): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select && snap && document.activeElement !== select) {
    const convs = snap.conversations || [];
    const autoLabel = !selectedConvId && snap.title ? `自动跟随：${snap.title}` : '自动跟随最近交互会话';
    const sig = `${autoLabel}|${selectedConvId}|${convs.map((c) => `${c.id}:${c.title}`).join('|')}`;
    if (sig !== lastConvSig) {
      lastConvSig = sig;
      select.innerHTML = [
        `<option value="" ${selectedConvId === '' ? 'selected' : ''}>${esc(autoLabel)}</option>`,
        ...convs.map(
          (c) => `<option value="${esc(c.id)}" ${selectedConvId === c.id ? 'selected' : ''}>${esc(c.title)}</option>`,
        ),
      ].join('');
      select.value = selectedConvId;
    }
  }

  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) {
    autoBtn.className = `icon-btn${autoRefresh ? ' active' : ''}`;
    autoBtn.setAttribute('aria-pressed', autoRefresh ? 'true' : 'false');
    autoBtn.innerHTML = `<i class="status-dot"></i><span>${autoRefresh ? '自动' : '暂停'}</span>`;
  }

  const tabMap: Record<MainTab, string> = {
    live: 'tabLive',
    detail: 'tabDetail',
    settings: 'tabSettings',
  };
  (Object.keys(tabMap) as MainTab[]).forEach((t) => {
    const el = document.getElementById(tabMap[t]);
    if (!el) return;
    const isAct = activeTab === t;
    el.classList.toggle('active', isAct);
    el.setAttribute('aria-selected', isAct ? 'true' : 'false');
    el.tabIndex = isAct ? 0 : -1;
  });
  syncNavBadges(snap);

  const contentEl = document.getElementById('content');
  const settingsEl = document.getElementById('settingsView');
  if (contentEl) contentEl.classList.toggle('hidden', activeTab === 'settings');
  if (settingsEl) {
    settingsEl.classList.toggle('hidden', activeTab !== 'settings');
    if (activeTab === 'settings') {
      syncSettingsLayoutUi();
      if (!pricingDirty && !providerMenuOpen && snap) {
        populatePricingDrawer(snap);
      } else {
        updatePricingStatusText(snap);
        syncDraftUi();
      }
    }
  }
}

function renderMetaStrip(snap: Snapshot): string {
  const timeStr = snap.updatedAt
    ? new Date(snap.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  const displayLiveS = getDisplayLiveS(snap.turnLatencyS ?? 0, snap.conversationId || '');
  const latencyBadge = snap.isRunning
    ? autoRefresh
      ? `<span class="sec-badge running tip-target" data-tip="speed"><i class="pulse"></i>进行中 <span id="liveTimer">${fmtLiveDur(displayLiveS)}</span></span>`
      : `<span class="sec-badge tip-target" data-tip="speed">已暂停 ${fmtDur(snap.turnLatencyS ?? 0)}</span>`
    : `<span class="sec-badge tip-target" data-tip="speed">耗时 ${fmtDur(snap.turnLatencyS ?? 0)}</span>`;

  const ap = snap.activePricing;
  const priceTag = ap
    ? `<span class="price-src src-${ap.source}" data-tip="cost">${sourceLabel(ap.source)}</span>${ap.providerOfficial ? '<span class="official-badge mini" data-tip="cost">官方</span>' : ''}${ap.tierActive && ap.tierThreshold ? `<span class="tier-badge" data-tip="cost">&gt;${fmtTok(ap.tierThreshold)}</span>` : ''}`
    : '';

  return `
    <div class="meta-bar">
      <div class="meta-left">
        <span class="model-pill tip-target" data-tip="cost">${esc(snap.model || 'unknown')}</span>
        ${priceTag}
      </div>
      <div class="meta-right">
        ${latencyBadge}
        <span class="time-text tip-target" data-tip="refresh">${esc(timeStr)}</span>
      </div>
    </div>
  `;
}

function renderContextBlock(snap: Snapshot, inline: boolean): string {
  const ctxPct = snap.ctxPct ?? 0;
  const ctxLevel = ctxPct >= 80 ? 'danger' : ctxPct >= 60 ? 'warn' : 'ok';
  const body = `
    <div class="ctx-head">
      <span class="sec-title">上下文占用</span>
      <span class="ctx-num mono"><b>${fmtTok(snap.ctxUsedTokens ?? 0)}</b> / ${snap.ctxWindow ? fmtTok(snap.ctxWindow) : '--'} · <span class="ctx-pct-${ctxLevel}">${ctxPct.toFixed(1)}%</span></span>
    </div>
    <div class="progress">
      <div class="progress-bar bar-${ctxLevel}" style="width: ${Math.min(ctxPct, 100)}%"></div>
    </div>
  `;
  return inline
    ? `<div class="ctx-inline tip-target" data-tip="ctx">${body}</div>`
    : `<section class="panel-card ctx-box tip-target" data-tip="ctx">${body}</section>`;
}

function renderHeroBlock(snap: Snapshot, inlineCtxHtml: string): string {
  const ap = snap.activePricing;
  const priceSub = ap
    ? `$${fmtUsdShort(ap.inputPerM)}/${fmtUsdShort(ap.cacheReadPerM)}/${fmtUsdShort(ap.outputPerM)}`
    : '--';
  const speedText = snap.turnTokPerS && snap.turnTokPerS > 0 ? `${snap.turnTokPerS.toFixed(1)} t/s` : '--';
  const subCost = uiPrefs.showPriceSub ? `<div class="m-sub">${esc(priceSub)}</div>` : '';
  const subSpeed = uiPrefs.showPriceSub ? `<div class="m-sub">出 ${fmtTok(snap.turnOut ?? 0)} tok</div>` : '';
  const subCache = uiPrefs.showPriceSub ? `<div class="m-sub">共 ${fmtTok(snap.turnTokens ?? 0)} tok</div>` : '';

  return `
    <section class="panel-card hero${inlineCtxHtml ? ' has-inline-ctx' : ''}">
      <div class="sec-head">
        <span class="sec-title">本次任务</span>
        <span class="sec-note">本轮输出 ${fmtTok(snap.turnOut ?? 0)} tok</span>
      </div>
      <div class="hero-metrics">
        <div class="metric metric-primary tip-target" data-tip="cost">
          <div class="m-label">估算费用</div>
          <div class="m-val cost-turn">${fmtCny(snap.turnCostCny ?? 0)}</div>
          ${subCost}
        </div>
        <div class="metric tip-target" data-tip="speed">
          <div class="m-label">输出速率</div>
          <div class="m-val">${speedText}</div>
          ${subSpeed}
        </div>
        <div class="metric tip-target" data-tip="cache">
          <div class="m-label">缓存命中</div>
          <div class="m-val hl-cyan">${(snap.turnCachePct ?? 0).toFixed(1)}%</div>
          ${subCache}
        </div>
      </div>
      ${inlineCtxHtml}
    </section>
  `;
}

function renderSessionBand(snap: Snapshot): string {
  const sessSpeedText = snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--';
  return `
    <section class="panel-card compare-band">
      <div class="cmp-col tip-target" data-tip="session">
        <div class="cmp-head">
          <span class="sec-title">当前会话</span>
          <span class="sec-note">${snap.turns ?? 0}轮·${snap.steps ?? 0}步</span>
        </div>
        <div class="cmp-val mono">${fmtCny(snap.sessionCostCny ?? 0)}</div>
        <div class="cmp-sub mono">${fmtTok(snap.totalTokens ?? 0)} tok · ${sessSpeedText}</div>
      </div>
      <div class="cmp-sep" aria-hidden="true"></div>
      <div class="cmp-col tip-target" data-tip="today">
        <div class="cmp-head">
          <span class="sec-title">今日全部</span>
          <span class="sec-note">${snap.todayConversations ?? 0} 会话</span>
        </div>
        <div class="cmp-val mono">${fmtCny(snap.todayCostCny ?? 0)}</div>
        <div class="cmp-sub mono">共 ${fmtTok(snap.todayTokens ?? 0)} tok</div>
      </div>
    </section>
  `;
}

function renderSessionCard(snap: Snapshot, inlineTodayHtml: string): string {
  const sessSpeedText = snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--';
  const splitRow = uiPrefs.showTokenSplit
    ? `<div class="token-split mono">输入 ${fmtTok(snap.totalIn ?? 0)} · 缓存 ${fmtTok(snap.totalCache ?? 0)} · 输出 ${fmtTok(snap.totalOut ?? 0)}</div>`
    : '';
  return `
    <section class="panel-card session-box">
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
        ${splitRow}
      </div>
      ${inlineTodayHtml}
    </section>
  `;
}

function renderTodayCard(snap: Snapshot, solo: boolean): string {
  const inner = `
    <span class="today-label">今日全部会话（${snap.todayConversations ?? 0} 个）</span>
    <span class="today-val mono"><b>${fmtCny(snap.todayCostCny ?? 0)}</b> · ${fmtTok(snap.todayTokens ?? 0)} tok</span>
  `;
  return solo
    ? `<section class="panel-card today-solo tip-target" data-tip="today">${inner}</section>`
    : `<div class="today-bar tip-target" data-tip="today">${inner}</div>`;
}

function renderStepsTable(snap: Snapshot, fullCols: boolean, allowLinkToDetail: boolean): string {
  const allSteps = snap.recentSteps || [];
  const filteredSteps = onlyCurrentTurn ? allSteps.filter((st) => st.inCurrentTurn) : allSteps;
  const fullTotal = snap.recentStepsTotal ?? snap.steps ?? allSteps.length;
  const displayCount = !onlyCurrentTurn && snap.recentStepsTruncated ? fullTotal : filteredSteps.length;
  const pageSize = getEffectivePageSize();
  const totalPages = Math.max(1, Math.ceil(displayCount / pageSize));
  if (recordsPage > totalPages) recordsPage = totalPages;
  if (recordsPage < 1) recordsPage = 1;
  const pageStart = (recordsPage - 1) * pageSize;
  const pageSteps = filteredSteps.slice(pageStart, pageStart + pageSize);
  const loadingMissingPage = Boolean(snap.recentStepsTruncated && (pageStart >= filteredSteps.length || (onlyCurrentTurn && filteredSteps.length === allSteps.length)));

  const rowsHtml = pageSteps
    .map((st) => {
      const isLowHit = st.cachePct < 20 && st.inTok + st.cacheTok > 5000;
      const miniTag =
        st.kind === 'checkpoint'
          ? '<span class="cp-mini">压缩</span>'
          : st.tierActive && st.tierThreshold
            ? `<span class="tier-mini">${fmtTok(st.tierThreshold)}+</span>`
            : '';
      const tokCell = fullCols
        ? `<td class="mono nowrap col-tok">${fmtTok(st.inTok)}/${fmtTok(st.cacheTok)}/${fmtTok(st.outTok)}</td>`
        : '';
      return `
        <tr class="${st.inCurrentTurn ? 'cur-turn' : ''}" data-tip="step-${st.seq}">
          <td class="mono nowrap col-seq">#${st.seq}${miniTag}</td>
          <td class="mono nowrap col-time">${esc(fmtStepTime(st.createdAt))}</td>
          ${tokCell}
          <td class="mono nowrap right col-hit${isLowHit ? ' hit-low' : ''}">${st.cachePct.toFixed(0)}%</td>
          <td class="mono nowrap right col-cost">${fmtCny(st.costCny)}</td>
        </tr>
      `;
    })
    .join('');

  const headTokCol = fullCols ? `<th class="nowrap col-tok">输入/缓存/输出</th>` : '';
  const colSpan = fullCols ? 5 : 4;
  const emptyRowText = loadingMissingPage ? '正在加载全部历史记录…' : '暂无调用记录';
  const pagerHtml =
    displayCount > pageSize
      ? `<div class="pager">
          <button type="button" data-action="page-prev" ${recordsPage <= 1 ? 'disabled' : ''}>上一页</button>
          <span class="pager-jump mono">
            <input id="pageJumpInput" class="page-input mono" type="number" min="1" max="${totalPages}" value="${recordsPage}" data-tip="pageJump" aria-label="跳转页码" />
            <span>/ ${totalPages} · 共 ${displayCount} 步</span>
          </span>
          <button type="button" data-action="page-next" ${recordsPage >= totalPages ? 'disabled' : ''}>下一页</button>
        </div>`
      : '';

  if (allowLinkToDetail) {
    return `
      <div id="stepsWrap" class="panel-card steps-wrap">
        <div class="steps-title">
          <span class="sec-title">近期动态 (${displayCount})</span>
          <div class="steps-actions">
            <button type="button" class="filter-pill${onlyCurrentTurn ? ' active' : ''}" data-action="toggle-only-turn" data-tip="btnOnlyTurn">仅本次</button>
            <button type="button" class="link-btn" data-action="goto-detail">全部 ›</button>
          </div>
        </div>
        <table>
          <thead>
            <tr>
              <th class="nowrap col-seq">步数</th>
              <th class="nowrap col-time">时间</th>
              ${headTokCol}
              <th class="nowrap right col-hit">命中率</th>
              <th class="nowrap right col-cost">费用</th>
            </tr>
          </thead>
          <tbody>
            ${rowsHtml || `<tr><td colspan="${colSpan}" class="empty-cell">${emptyRowText}</td></tr>`}
          </tbody>
        </table>
        ${pagerHtml}
      </div>
    `;
  }

  return `
    <div id="stepsWrap" class="panel-card steps-wrap detail-wrap">
      <div class="steps-title">
        <div class="steps-tabs" role="tablist">
          <button type="button" role="tab" class="tab-btn active" data-action="tab-steps" aria-selected="true">调用流水 (${fullTotal})</button>
          <button type="button" role="tab" class="tab-btn" data-action="tab-models" aria-selected="false">按模型 (${(snap.modelBreakdown || []).length})</button>
        </div>
        <button type="button" class="filter-pill${onlyCurrentTurn ? ' active' : ''}" data-action="toggle-only-turn" data-tip="btnOnlyTurn">仅本次</button>
      </div>
      <table>
        <thead>
          <tr>
            <th class="nowrap col-seq">步数</th>
            <th class="nowrap col-time">时间</th>
            ${headTokCol}
            <th class="nowrap right col-hit">命中率</th>
            <th class="nowrap right col-cost">费用</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml || `<tr><td colspan="${colSpan}" class="empty-cell">${emptyRowText}</td></tr>`}
        </tbody>
      </table>
      ${pagerHtml}
    </div>
  `;
}

function renderModelsDetail(snap: Snapshot): string {
  const models = snap.modelBreakdown || [];
  const fullTotal = snap.recentStepsTotal ?? snap.steps ?? (snap.recentSteps || []).length;
  const rowsHtml = models
    .map((mr, mi) => {
      const share = Math.max(0, Math.min(100, mr.costSharePct || 0));
      return `
        <div class="model-item tip-target" data-tip="model-${mi}">
          <div class="model-item-top">
            <span class="mono model-item-name">${esc(mr.model)}</span>
            <span class="mono model-item-cost">${fmtCny(mr.costCny)}</span>
          </div>
          <div class="model-bar-track"><div class="model-bar-fill" style="width: ${share.toFixed(1)}%"></div></div>
          <div class="model-item-sub mono">
            <span>${mr.steps} 步 · ${fmtTok(mr.totalTok)} tok · 命中 ${mr.cachePct.toFixed(0)}%</span>
            <span>${share.toFixed(1)}%</span>
          </div>
        </div>
      `;
    })
    .join('');

  return `
    <div id="stepsWrap" class="panel-card steps-wrap detail-wrap">
      <div class="steps-title">
        <div class="steps-tabs" role="tablist">
          <button type="button" role="tab" class="tab-btn" data-action="tab-steps" aria-selected="false">调用流水 (${fullTotal})</button>
          <button type="button" role="tab" class="tab-btn active" data-action="tab-models" aria-selected="true">按模型 (${models.length})</button>
        </div>
        <span class="legend">按费用占比排序</span>
      </div>
      <div class="model-dist-list">
        ${rowsHtml || '<div class="empty">暂无模型统计</div>'}
      </div>
    </div>
  `;
}

function renderLiveModules(snap: Snapshot): string {
  const vis = uiPrefs.visibleSections;
  const activeOrder = uiPrefs.moduleOrder.filter((m) => vis[m]);
  if (activeOrder.length === 0) {
    return `
      <div class="panel-card empty-state">
        <div class="empty-title">当前已隐藏所有实时模块</div>
        <div class="empty-desc">你可以恢复默认「平衡」预设，或前往「配置」按需开启模块。</div>
        <div class="empty-actions">
          <button type="button" class="primary-btn" data-action="restore-balanced">恢复平衡预设</button>
          <button type="button" data-action="goto-settings">前往配置</button>
        </div>
      </div>
    `;
  }

  const seamless = uiPrefs.cardStyle === 'seamless';
  const parts: string[] = [];

  for (let i = 0; i < activeOrder.length; i += 1) {
    const mod = activeOrder[i];
    const next = activeOrder[i + 1];

    if (mod === 'hero') {
      if (seamless && next === 'context') {
        parts.push(renderHeroBlock(snap, renderContextBlock(snap, true)));
        i += 1;
      } else {
        parts.push(renderHeroBlock(snap, ''));
      }
      continue;
    }

    if (mod === 'context') {
      parts.push(renderContextBlock(snap, false));
      continue;
    }

    if (mod === 'session') {
      if (seamless && next === 'today' && !uiPrefs.showTokenSplit) {
        parts.push(renderSessionBand(snap));
        i += 1;
      } else if (next === 'today') {
        parts.push(renderSessionCard(snap, renderTodayCard(snap, false)));
        i += 1;
      } else {
        parts.push(renderSessionCard(snap, ''));
      }
      continue;
    }

    if (mod === 'today') {
      parts.push(renderTodayCard(snap, true));
      continue;
    }

    if (mod === 'records') {
      parts.push(renderStepsTable(snap, uiPrefs.recordCols === 'full', true));
    }
  }

  return parts.join('');
}

function isSessionBoundSurface(): boolean {
  const caps = app.getHostCapabilities();
  return Boolean(caps && ('message' in caps || 'updateModelContext' in caps));
}

function maybeAutoLockConversation(snap: Snapshot | null): void {
  if (!snap || snap.empty || !snap.conversationId) return;
  if (userChoseConvMode || selectedConvId) return;
  if (!isSessionBoundSurface()) return;
  selectedConvId = snap.conversationId;
  autoLockedConv = true;
  lastConvSig = '';
}

function render(snap: Snapshot | null): void {
  latestSnap = snap;
  maybeAutoLockConversation(snap);
  if (snap && typeof snap.refreshIntervalMs === 'number' && !intervalSynced) {
    intervalSynced = true;
    const clamped = Math.max(MIN_INTERVAL_S * 1000, Math.min(MAX_INTERVAL_S * 1000, snap.refreshIntervalMs));
    if (clamped !== refreshIntervalMs) {
      refreshIntervalMs = clamped;
      setupPolling();
    }
  }

  if (snap && !prefsSynced && (snap.uiPreferences || snap.visibleSections)) {
    prefsSynced = true;
    uiPrefs = normalizePrefs(snap.uiPreferences, snap.visibleSections, snap.pageSize);
  }

  if (snap && snap.conversationId && snap.conversationId !== lastRenderedConvId) {
    lastRenderedConvId = snap.conversationId;
    recordsPage = 1;
  }

  ensureShell();
  syncToolbar(snap);

  if (activeTab === 'settings') {
    syncLiveTimer(Boolean(snap?.isRunning), snap?.turnLatencyS ?? 0, snap?.conversationId || '');
    return;
  }

  if (document.activeElement && document.activeElement.id === 'pageJumpInput') {
    return;
  }

  const content = document.getElementById('content');
  if (!content) return;

  content.className = uiPrefs.cardStyle === 'cards' ? 'theme-cards' : 'theme-seamless';

  if (!snap) {
    content.innerHTML = `<div class="empty">正在加载用量数据…</div>`;
    return;
  }
  if (snap.empty) {
    content.innerHTML = `<div class="empty">暂无会话日志</div>`;
    return;
  }

  const metaHtml = renderMetaStrip(snap);
  const bodyHtml =
    activeTab === 'detail'
      ? detailTab === 'models'
        ? renderModelsDetail(snap)
        : renderStepsTable(snap, true, false)
      : renderLiveModules(snap);

  content.innerHTML = `${metaHtml}${bodyHtml}`;

  syncLiveTimer(Boolean(snap.isRunning), snap.turnLatencyS ?? 0, snap.conversationId || '');

  if (activeTipKey) {
    const tipEl = document.getElementById('hoverTip');
    if (tipEl && !tipEl.classList.contains('hidden')) {
      const nextHtml = renderTipHtml(activeTipKey, snap);
      if (nextHtml) tipEl.innerHTML = nextHtml;
      else hideTip();
    }
  }

  window.requestAnimationFrame(recalcHostPageSize);
  if (snap.recentStepsTruncated && needsFullSteps(snap) && !inFlight && !lastReqWasFull) {
    void fetchSnapshot(true);
  }
}

function applyRefreshInterval(rawVal: string): void {
  const parsed = Number(rawVal);
  const clampedSec = Number.isFinite(parsed)
    ? Math.max(MIN_INTERVAL_S, Math.min(MAX_INTERVAL_S, Math.round(parsed * 10) / 10))
    : refreshIntervalMs / 1000;
  refreshIntervalMs = Math.round(clampedSec * 1000);
  intervalSynced = true;
  const inputEl = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (inputEl) inputEl.value = fmtIntervalSec(refreshIntervalMs);
  setupPolling();
  void app.callServerTool({
    name: 'set_refresh_interval',
    arguments: { refreshIntervalMs },
  });
}

function bindControls(): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select) {
    select.onchange = () => {
      selectedConvId = select.value;
      userChoseConvMode = true;
      autoLockedConv = false;
      lastConvSig = '';
      recordsPage = 1;
      void fetchSnapshot();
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

  const settingsEl = document.getElementById('settingsView');
  if (settingsEl) {
    settingsEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const presetBtn = target?.closest('[data-preset]') as HTMLElement | null;
      if (presetBtn) {
        const pid = presetBtn.getAttribute('data-preset') as 'minimal' | 'balanced' | 'full' | null;
        if (pid && PRESET_DEFS[pid]) applyPreset(pid);
        return;
      }

      const moveBtn = target?.closest('[data-mod-move]') as HTMLElement | null;
      if (moveBtn) {
        const raw = moveBtn.getAttribute('data-mod-move') || '';
        const [mod, dirStr] = raw.split(':');
        const dir = Number(dirStr);
        const idx = uiPrefs.moduleOrder.indexOf(mod as ModuleId);
        const nextIdx = idx + dir;
        if (idx >= 0 && nextIdx >= 0 && nextIdx < uiPrefs.moduleOrder.length) {
          const nextOrder = [...uiPrefs.moduleOrder];
          [nextOrder[idx], nextOrder[nextIdx]] = [nextOrder[nextIdx], nextOrder[idx]];
          uiPrefs = { ...uiPrefs, preset: 'custom', moduleOrder: nextOrder };
          prefsSynced = true;
          syncSettingsLayoutUi();
          persistUiPreferences();
        }
      }
    });

    settingsEl.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target) return;
      const modVis = target.getAttribute('data-mod-vis') as ModuleId | null;
      if (modVis && modVis in uiPrefs.visibleSections) {
        uiPrefs = {
          ...uiPrefs,
          preset: 'custom',
          visibleSections: { ...uiPrefs.visibleSections, [modVis]: target.checked },
        };
        prefsSynced = true;
        syncSettingsLayoutUi();
        persistUiPreferences();
      }
    });
  }

  const bindDensity = (id: string, applyFn: (checked: boolean) => void): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) {
      el.onchange = () => {
        applyFn(el.checked);
        uiPrefs = { ...uiPrefs, preset: 'custom' };
        prefsSynced = true;
        syncSettingsLayoutUi();
        persistUiPreferences();
      };
    }
  };
  bindDensity('optPriceSub', (v) => {
    uiPrefs.showPriceSub = v;
  });
  bindDensity('optTokenSplit', (v) => {
    uiPrefs.showTokenSplit = v;
  });
  bindDensity('optFullCols', (v) => {
    uiPrefs.recordCols = v ? 'full' : 'compact';
  });
  bindDensity('optCardBorder', (v) => {
    uiPrefs.cardStyle = v ? 'cards' : 'seamless';
  });

  const intervalInput = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (intervalInput) {
    intervalInput.onchange = () => applyRefreshInterval(intervalInput.value);
    intervalInput.onkeydown = (e) => {
      if (e.key === 'Enter') intervalInput.blur();
    };
  }

  const applyPageSizePref = (nextVal: number): void => {
    uiPrefs.pageSize = nextVal <= 0 ? 0 : Math.max(4, Math.min(50, Math.round(nextVal)));
    prefsSynced = true;
    recordsPage = 1;
    syncSettingsLayoutUi();
    persistUiPreferences();
    if (latestSnap?.recentStepsTruncated && uiPrefs.pageSize > (latestSnap.recentSteps?.length ?? 0)) {
      void fetchSnapshot(true);
    }
  };
  const psAutoBtn = document.getElementById('pageSizeAutoBtn');
  if (psAutoBtn) {
    psAutoBtn.onclick = () => applyPageSizePref(0);
  }
  const psInput = document.getElementById('pageSizeInput') as HTMLInputElement | null;
  if (psInput) {
    psInput.onchange = () => {
      const raw = psInput.value.trim();
      if (!raw) {
        applyPageSizePref(0);
        return;
      }
      const n = Number(raw);
      applyPageSizePref(Number.isFinite(n) ? n : 0);
    };
    psInput.onkeydown = (e) => {
      if (e.key === 'Enter') psInput.blur();
    };
  }

  const revertPricingBtn = document.getElementById('revertPricingBtn');
  if (revertPricingBtn) {
    revertPricingBtn.onclick = () => {
      pricingStatusMsg = '已撤销草稿，还原为当前已保存配置';
      populatePricingDrawer(latestSnap);
    };
  }

  const provBtn = document.getElementById('pProviderBtn');
  const provMenu = document.getElementById('pProviderMenu');
  if (provBtn && provMenu) {
    provBtn.onclick = () => {
      if (draftProviders.length === 0) return;
      providerMenuOpen = !providerMenuOpen;
      syncProviderSelectUi();
    };
    provMenu.onclick = (e) => {
      const optBtn = (e.target as HTMLElement | null)?.closest('[data-prov-id]') as HTMLElement | null;
      if (!optBtn) return;
      const pid = optBtn.getAttribute('data-prov-id') || '';
      const opt = draftProviders.find((p) => p.id === pid);
      closeProviderMenu();
      if (opt) {
        applyProviderOptionToInputs(opt);
        syncProviderSelectUi();
        const tierDesc =
          opt.tiers && opt.tiers.length > 0
            ? `（含分段 ${opt.tiers.map((t) => `>${fmtTok(t.threshold)}`).join('/')}）`
            : '';
        pricingStatusMsg = `已选择供应商 ${opt.label}${opt.isOfficial ? ' [官方]' : ''}${tierDesc}。点「保存并重算」覆盖生效`;
        updatePricingStatusText(latestSnap);
        syncDraftUi();
      }
    };
  }

  for (const id of ['pModelKey', 'pIn', 'pCache', 'pOut', 'pCtxK', 'pRate']) {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener('input', () => {
        pricingDirty = true;
        pricingErrorMsg = '';
        if (id === 'pRate') syncedDraftRate = null;
        syncDraftUi();
      });
    }
  }

  const savePricingBtn = document.getElementById('savePricingBtn') as HTMLButtonElement | null;
  if (savePricingBtn) {
    savePricingBtn.onclick = async () => {
      const modelKey = ((document.getElementById('pModelKey') as HTMLInputElement | null)?.value || '').trim();
      const inputPerM = Number((document.getElementById('pIn') as HTMLInputElement | null)?.value);
      const cacheReadPerM = Number((document.getElementById('pCache') as HTMLInputElement | null)?.value);
      const outputPerM = Number((document.getElementById('pOut') as HTMLInputElement | null)?.value);
      const ctxK = Number((document.getElementById('pCtxK') as HTMLInputElement | null)?.value);
      const usdToCny = Number((document.getElementById('pRate') as HTMLInputElement | null)?.value);

      if (!modelKey) {
        pricingErrorMsg = '请输入匹配前缀或模型名';
        syncDraftUi();
        return;
      }
      if (!Number.isFinite(inputPerM) || inputPerM < 0 || !Number.isFinite(cacheReadPerM) || cacheReadPerM < 0 || !Number.isFinite(outputPerM) || outputPerM < 0) {
        pricingErrorMsg = '输入 / 缓存 / 输出单价必须为非负数字';
        syncDraftUi();
        return;
      }
      if (!Number.isFinite(usdToCny) || usdToCny <= 0) {
        pricingErrorMsg = '汇率必须大于 0';
        syncDraftUi();
        return;
      }

      pricingErrorMsg = '';
      const isSyncedRate =
        syncedDraftRate !== null && Math.abs(usdToCny - syncedDraftRate) < 0.0005;
      savePricingBtn.disabled = true;
      pricingStatusMsg = '正在保存…';
      updatePricingStatusText(latestSnap);
      try {
        await app.callServerTool({
          name: 'save_model_pricing',
          arguments: {
            modelKey,
            inputPerM,
            cacheReadPerM,
            outputPerM,
            contextWindow: Number.isFinite(ctxK) && ctxK >= 1 ? Math.round(ctxK * 1000) : undefined,
            usdToCny,
            customRate: !isSyncedRate,
            providerName: draftProviderName,
            providerOfficial: draftProviderOfficial,
            tiers: draftTiers,
          },
        });
        pricingDirty = false;
        syncedDraftRate = null;
        pricingStatusMsg = `已保存 ${modelKey || '汇率'}，费用已按最新规则重算`;
        await fetchSnapshot();
        populatePricingDrawer(latestSnap);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        pricingErrorMsg = `保存失败：${msg || '请检查输入或稍后重试'}`;
        pricingStatusMsg = '';
        updatePricingStatusText(latestSnap);
        syncDraftUi();
      } finally {
        savePricingBtn.disabled = false;
      }
    };
  }

  const syncOnlineBtn = document.getElementById('syncOnlineBtn') as HTMLButtonElement | null;
  if (syncOnlineBtn) {
    syncOnlineBtn.onclick = async () => {
      if (syncingOnline) return;
      syncingOnline = true;
      syncOnlineBtn.disabled = true;
      pricingErrorMsg = '';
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
          matchedModel?: {
            matchedKey: string;
            providerName?: string;
            providerOfficial?: boolean;
            inputPerM: number;
            cacheReadPerM: number;
            outputPerM: number;
            contextWindow?: number;
            tiers?: PricingTier[];
            providers?: ProviderOption[];
          } | null;
          error?: string;
        };
        if (sc.ok) {
          const parts: string[] = [];
          if (sc.matchedModel) {
            draftProviders = sc.matchedModel.providers || [];
            if (draftProviders.length > 0) {
              applyProviderOptionToInputs(draftProviders[0]);
            } else {
              const inEl = document.getElementById('pIn') as HTMLInputElement | null;
              const cacheEl = document.getElementById('pCache') as HTMLInputElement | null;
              const outEl = document.getElementById('pOut') as HTMLInputElement | null;
              const ctxKEl = document.getElementById('pCtxK') as HTMLInputElement | null;
              if (inEl) inEl.value = String(sc.matchedModel.inputPerM);
              if (cacheEl) cacheEl.value = String(sc.matchedModel.cacheReadPerM);
              if (outEl) outEl.value = String(sc.matchedModel.outputPerM);
              if (ctxKEl && sc.matchedModel.contextWindow) {
                ctxKEl.value = String(Math.round(sc.matchedModel.contextWindow / 1000));
              }
              draftTiers = sc.matchedModel.tiers || [];
              draftProviderName = sc.matchedModel.providerName || '';
              draftProviderOfficial = Boolean(sc.matchedModel.providerOfficial);
              pricingDirty = true;
              updateTierSummaryText();
            }
            syncProviderSelectUi();
            const tierNote =
              draftTiers.length > 0
                ? ` · 阶梯 ${draftTiers.map((t) => `>${fmtTok(t.threshold)}`).join('/')}`
                : '';
            const provNote = draftProviderName ? ` · ${draftProviderName}` : '';
            parts.push(`已预填 ${sc.matchedModel.matchedKey}${provNote}${tierNote}`);
          } else {
            draftProviders = [];
            selectedProviderId = '';
            syncProviderSelectUi();
            parts.push(`在线库暂未收录 ${queryKey || '当前模型'}（保留原单价）`);
          }
          if (typeof sc.usdToCny === 'number' && sc.usdToCny > 0) {
            const rateEl = document.getElementById('pRate') as HTMLInputElement | null;
            if (rateEl) rateEl.value = String(sc.usdToCny);
            syncedDraftRate = sc.usdToCny;
            pricingDirty = true;
            parts.push(`实时汇率 ¥${sc.usdToCny}`);
          }
          pricingStatusMsg = `同步成功（${sc.count ?? 0} 模型）：${parts.join('，')}。点「保存并重算」生效，或点「撤销」放弃`;
          updatePricingStatusText(latestSnap);
          syncDraftUi();
        } else {
          pricingErrorMsg = `同步失败：${sc.error || '网络不可用，保留当前本地配置'}`;
          pricingStatusMsg = '';
          updatePricingStatusText(latestSnap);
          syncDraftUi();
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        pricingErrorMsg =
          msg.includes('Unknown tool') || msg.includes('not found')
            ? '服务端需要刷新，请在 MCP Servers 重载后重试'
            : `同步失败：${msg || '网络不可用，保留当前本地配置'}`;
        pricingStatusMsg = '';
        updatePricingStatusText(latestSnap);
        syncDraftUi();
      } finally {
        syncingOnline = false;
        syncOnlineBtn.disabled = false;
      }
    };
  }
}

async function fetchSnapshot(forceFull = false): Promise<void> {
  if (inFlight) {
    if (forceFull) pendingFullSteps = true;
    return;
  }
  inFlight = true;
  try {
    const args: Record<string, unknown> = {};
    if (selectedConvId) args.conversationId = selectedConvId;
    const wantFull = forceFull || needsFullSteps(latestSnap);
    if (wantFull) args.fullSteps = true;
    lastReqWasFull = wantFull;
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
    if (pendingFullSteps) {
      pendingFullSteps = false;
      void fetchSnapshot(true);
    }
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

app.ontoolinput = (input) => {
  const cid = typeof input.arguments?.conversationId === 'string' ? input.arguments.conversationId.trim() : '';
  if (cid) {
    selectedConvId = cid;
    userChoseConvMode = true;
    autoLockedConv = false;
    lastConvSig = '';
    recordsPage = 1;
  }
};

app.ontoolresult = (result) => {
  if (result && result.structuredContent) {
    lastReqWasFull = false;
    render(result.structuredContent as Snapshot);
  }
};

function refreshOnActivate(): void {
  if (!autoRefresh || !latestSnap) return;
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastFocusRefreshAt < 400) return;
  lastFocusRefreshAt = now;
  void fetchSnapshot();
}

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyHostDims(ctx);
};

async function init(): Promise<void> {
  render(null);
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyHostDims(ctx);
  setupPolling();
  window.addEventListener('focus', refreshOnActivate);
  document.addEventListener('visibilitychange', refreshOnActivate);
  window.setTimeout(() => {
    if (!latestSnap) void fetchSnapshot();
  }, 600);
}

void init();
