export interface StepRow {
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

export interface PricingTier {
  threshold: number;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
}

export interface ProviderOption {
  id: string;
  label: string;
  isOfficial: boolean;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  contextWindow: number;
  tiers: PricingTier[];
}

export interface ModelPricingInfo {
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  contextWindow: number;
  tiers: PricingTier[];
  providerName?: string;
  providerOfficial?: boolean;
  source: 'local' | 'online' | 'builtin' | 'default';
  matchedKey: string;
  suggestedKey: string;
}

export interface ModelRow {
  model: string;
  steps: number;
  inTok: number;
  cacheTok: number;
  outTok: number;
  totalTok: number;
  cachePct: number;
  costCny: number;
  costSharePct: number;
  pricing?: ModelPricingInfo;
}

export interface TodayConvRow {
  id: string;
  title: string;
  costCny: number;
  tokens: number;
  steps: number;
  subagentCount: number;
  costSharePct: number;
}

export interface LocalOverrideRow {
  modelKey: string;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  contextWindow: number;
  providerName: string;
  providerOfficial: boolean;
  tiers: PricingTier[];
}

export type ModuleId = 'hero' | 'context' | 'session' | 'today' | 'records';
export type PresetId = 'minimal' | 'balanced' | 'full' | 'custom';
export type MainTab = 'live' | 'detail' | 'settings';
export type DetailTab = 'steps' | 'models' | 'today';
export type StatsRange = 'today' | '7d' | 'month';

export interface SubagentRow {
  id: string;
  title: string;
  model: string;
  steps: number;
  tokens: number;
  costCny: number;
  inCurrentTurn: boolean;
  isRunning: boolean;
}

export interface DailyTrendPoint {
  date: string;
  isoDate: string;
  costCny: number;
  tokens: number;
  steps: number;
}

export interface PeriodStats {
  range: StatsRange;
  label: string;
  costCny: number;
  tokens: number;
  conversations: number;
  breakdown: TodayConvRow[];
  dailyTrend: DailyTrendPoint[];
}

export interface HookStatus {
  active: boolean;
  lastSeenAt: number;
  hasCurrentConvState: boolean;
}

export interface VisibleSections {
  hero: boolean;
  context: boolean;
  session: boolean;
  today: boolean;
  records: boolean;
}

export interface UiPreferences {
  preset: PresetId;
  moduleOrder: ModuleId[];
  visibleSections: VisibleSections;
  showPriceSub: boolean;
  showTokenSplit: boolean;
  recordCols: 'compact' | 'full';
  cardStyle: 'seamless' | 'cards';
  pageSize: number;
  includeSubagents: boolean;
  lockSidePaneConv: boolean;
  dailyBudgetCny: number;
  turnBudgetCny: number;
}

export interface ConvOption {
  id: string;
  title: string;
  updatedAt: number;
  isRunning?: boolean;
}

export interface ActivePricing {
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
  source: 'local' | 'online' | 'builtin' | 'default';
  isUserOverride?: boolean;
  matchedKey: string;
  suggestedKey: string;
}

export interface OnlinePricingMeta {
  provider: string;
  count: number;
  syncedAt: number;
  usdToCny?: number | null;
  fxProvider?: string;
}

export interface Snapshot {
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
  ctxCompacted?: boolean;
  turnCostCny?: number;
  sessionCostCny?: number;
  mainTurnCostCny?: number;
  mainSessionCostCny?: number;
  subagentCount?: number;
  subagentSteps?: number;
  subagentTokens?: number;
  subagentCostCny?: number;
  turnSubagentCount?: number;
  turnSubagentTokens?: number;
  turnSubagentCostCny?: number;
  subagents?: SubagentRow[];
  parentConversationId?: string;
  parentTitle?: string;
  usdToCny?: number;
  rateSource?: 'custom' | 'online' | 'default';
  activePricing?: ActivePricing;
  onlinePricingMeta?: OnlinePricingMeta;
  localOverrides?: LocalOverrideRow[];
  todayCostCny?: number;
  todayTokens?: number;
  todayConversations?: number;
  todayBreakdown?: TodayConvRow[];
  periodStats?: PeriodStats;
  hookStatus?: HookStatus;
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

export interface OnlineSyncMatchedModel {
  matchedKey: string;
  providerName?: string;
  providerOfficial?: boolean;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  contextWindow?: number;
  tiers?: PricingTier[];
  providers?: ProviderOption[];
}

export interface OnlineSyncResultPayload {
  ok?: boolean;
  provider?: string;
  count?: number;
  usdToCny?: number | null;
  matchedModel?: OnlineSyncMatchedModel | null;
  error?: string;
}

export interface PricingDraftState {
  modelKey: string;
  inputPerM: string;
  cacheReadPerM: string;
  outputPerM: string;
  ctxK: string;
  usdToCny: string;
  syncedDraftRate: number | null;
  rateModified: boolean;
  baseRateIsCustom: boolean;
  providers: ProviderOption[];
  selectedProviderId: string;
  tiers: PricingTier[];
  providerName: string;
  providerOfficial: boolean;
  dirty: boolean;
  pinnedDraft: boolean;
  errorMsg: string;
  statusMsg: string;
  syncingOnline: boolean;
  providerMenuOpen: boolean;
}

export interface SavePricingPayload {
  modelKey: string;
  inputPerM: number;
  cacheReadPerM: number;
  outputPerM: number;
  contextWindow?: number;
  usdToCny: number;
  customRate: boolean;
  providerName: string;
  providerOfficial: boolean;
  tiers: PricingTier[];
}

export interface StepsViewModel {
  filteredSteps: StepRow[];
  pageSteps: StepRow[];
  fullTotal: number;
  displayCount: number;
  pageSize: number;
  totalPages: number;
  currentPage: number;
  loadingMissingPage: boolean;
}

export const MODULE_META: Record<ModuleId, { title: string; desc: string }> = {
  hero: { title: '本次任务指标', desc: '费用、速率、命中与实时计时' },
  context: { title: '上下文占用', desc: '当前对话上下文窗口进度' },
  session: { title: '当前会话累计', desc: '轮次、总费用、总 Token 与均速' },
  today: { title: '今日全部会话', desc: '今日跨会话总花费与 Token' },
  records: { title: '近期动态列表', desc: '最新调用流水与快捷跳转' },
};

export const ALL_MODULES: ModuleId[] = ['hero', 'context', 'session', 'today', 'records'];

export const PRESET_DEFS: Record<
  'minimal' | 'balanced' | 'full',
  Omit<UiPreferences, 'pageSize' | 'includeSubagents' | 'lockSidePaneConv' | 'dailyBudgetCny' | 'turnBudgetCny'>
> = {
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

export const MIN_INTERVAL_S = 0.5;
export const MAX_INTERVAL_S = 60;
export const FALLBACK_TARGET_H = 740;
export const LITE_STEPS_LIMIT = 20;

export function fmtTok(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 100_000) return `${(n / 1_000).toFixed(0)}k`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function fmtCny(v: number): string {
  if (v < 0.01) return `¥${v.toFixed(4)}`;
  if (v < 1) return `¥${v.toFixed(3)}`;
  return `¥${v.toFixed(2)}`;
}

export function fmtDur(s: number): string {
  if (!s || s <= 0) return '--';
  const totalTenths = Math.round(s * 10);
  if (totalTenths < 600) return `${(totalTenths / 10).toFixed(1)}s`;
  const totalSec = Math.round(s);
  const m = Math.floor(totalSec / 60);
  const r = totalSec % 60;
  return `${m}m${r}s`;
}

export function fmtLiveDur(s: number): string {
  const totalTenths = Math.round(Math.max(0, s) * 10);
  if (totalTenths < 600) return `${(totalTenths / 10).toFixed(1)}s`;
  const m = Math.floor(totalTenths / 600);
  const remTenths = totalTenths % 600;
  const sec = remTenths / 10;
  const secStr = sec < 10 ? `0${sec.toFixed(1)}` : sec.toFixed(1);
  return `${m}m${secStr}s`;
}

export function esc(str: string): string {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtIntervalSec(ms: number): string {
  const s = ms / 1000;
  return Number.isInteger(s) ? String(s) : s.toFixed(1);
}

export function fmtNum(n: number): string {
  return Math.round(n).toLocaleString();
}

export function fmtUsdShort(v: number): string {
  if (v === 0) return '0';
  if (v < 0.1) return Number(v.toFixed(3)).toString();
  if (v < 10) return Number(v.toFixed(2)).toString();
  return Number(v.toFixed(1)).toString();
}

export function sourceLabel(src?: string): string {
  if (src === 'local') return '本地价';
  if (src === 'online') return '在线价';
  if (src === 'builtin') return '内置价';
  return '默认价';
}

export function budgetLevel(cost: number, budget: number): '' | 'warn' | 'over' {
  if (!budget || budget <= 0) return '';
  if (cost >= budget) return 'over';
  if (cost >= budget * 0.8) return 'warn';
  return '';
}

function clampBudgetVal(raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(Math.min(100000, n) * 100) / 100;
}

export function buildMarkdownSummary(snap: Snapshot): string {
  const lines: string[] = [
    `## Antigravity 用量摘要 — ${snap.title || snap.conversationId || '当前会话'}`,
    '',
    `- **模型**：\`${snap.model || 'unknown'}\`（${sourceLabel(snap.activePricing?.source)}${snap.activePricing?.providerName ? ` · ${snap.activePricing.providerName}` : ''}）`,
    `- **本次任务**：${fmtCny(snap.turnCostCny ?? 0)} · ${fmtTok(snap.turnTokens ?? 0)} tok · 速率 ${snap.turnTokPerS && snap.turnTokPerS > 0 ? `${snap.turnTokPerS.toFixed(1)} t/s` : '--'} · 命中 ${(snap.turnCachePct ?? 0).toFixed(1)}% · 耗时 ${fmtDur(snap.turnLatencyS ?? 0)}`,
    `- **当前会话**：${fmtCny(snap.sessionCostCny ?? 0)}（${snap.turns ?? 0} 轮 · ${snap.steps ?? 0} 步 · ${fmtTok(snap.totalTokens ?? 0)} tok · 命中 ${(snap.sessionCachePct ?? 0).toFixed(1)}%）`,
  ];
  if ((snap.subagentCount ?? 0) > 0) {
    lines.push(
      `- **子代理明细**：主会话 ${fmtCny(snap.mainSessionCostCny ?? 0)} + ${snap.subagentCount} 个子代理 ${fmtCny(snap.subagentCostCny ?? 0)}（${fmtTok(snap.subagentTokens ?? 0)} tok）`,
    );
  }
  lines.push(
    `- **上下文占用**：${fmtTok(snap.ctxUsedTokens ?? 0)} / ${snap.ctxWindow ? fmtTok(snap.ctxWindow) : '--'} (${(snap.ctxPct ?? 0).toFixed(1)}%)`,
    `- **今日全部**：${fmtCny(snap.todayCostCny ?? 0)}（${snap.todayConversations ?? 0} 会话 · ${fmtTok(snap.todayTokens ?? 0)} tok）`,
  );
  const models = snap.modelBreakdown || [];
  if (models.length > 0) {
    lines.push('', '### 按模型分布', '', '| 模型 | 步数 | Token | 缓存命中 | 估算费用 | 占比 |', '| :--- | ---: | ---: | ---: | ---: | ---: |');
    for (const m of models) {
      lines.push(
        `| \`${m.model}\` | ${m.steps} | ${fmtTok(m.totalTok)} | ${m.cachePct.toFixed(1)}% | ${fmtCny(m.costCny)} | ${m.costSharePct.toFixed(1)}% |`,
      );
    }
  }
  return lines.join('\n');
}

export function buildStepsCsv(snap: Snapshot, onlyCurrentTurn = false): string {
  const escCsv = (v: string | number | boolean): string => {
    const s = String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [
    ['seq', 'kind', 'createdAt', 'model', 'inTok', 'cacheTok', 'outTok', 'cachePct', 'costCny', 'tierThreshold', 'inCurrentTurn'].join(','),
  ];
  const sourceSteps = onlyCurrentTurn
    ? (snap.recentSteps || []).filter((st) => st.inCurrentTurn)
    : (snap.recentSteps || []);
  for (const st of sourceSteps) {
    rows.push(
      [
        st.seq,
        st.kind || 'planner',
        st.createdAt || '',
        st.model || '',
        st.inTok,
        st.cacheTok,
        st.outTok,
        st.cachePct.toFixed(1),
        st.costCny.toFixed(4),
        st.tierThreshold || 0,
        st.inCurrentTurn ? 'true' : 'false',
      ]
        .map(escCsv)
        .join(','),
    );
  }
  return rows.join('\n');
}

export function rateSourceLabel(src?: string): string {
  if (src === 'custom') return '自定义';
  if (src === 'online') return '实时同步';
  return '默认';
}

export function fmtStepTime(iso: string): string {
  if (!iso) return '--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

export function fmtStepFullTime(iso: string): string {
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

export function normalizePrefs(
  raw?: Partial<UiPreferences> | null,
  legacyVis?: Partial<VisibleSections>,
  legacyPs?: number,
): UiPreferences {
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
    includeSubagents: typeof raw?.includeSubagents === 'boolean' ? raw.includeSubagents : true,
    lockSidePaneConv: typeof raw?.lockSidePaneConv === 'boolean' ? raw.lockSidePaneConv : false,
    dailyBudgetCny: clampBudgetVal(raw?.dailyBudgetCny),
    turnBudgetCny: clampBudgetVal(raw?.turnBudgetCny),
  };
}

export function computePageRows(params: {
  targetHeightPx: number;
  wrapTopPx: number;
  headH: number;
  theadH: number;
  pagerH: number;
  rowH: number;
  hasHostMaxHeight: boolean;
  isDetail: boolean;
}): number {
  const bottomPad = params.hasHostMaxHeight ? 14 : 12;
  const avail = params.targetHeightPx - params.wrapTopPx - params.headH - params.theadH - params.pagerH - bottomPad;
  const minRows = params.isDetail ? 8 : 4;
  return Math.max(minRows, Math.min(35, Math.floor(avail / params.rowH)));
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

function emptyPricingDraft(): PricingDraftState {
  return {
    modelKey: '',
    inputPerM: '',
    cacheReadPerM: '',
    outputPerM: '',
    ctxK: '',
    usdToCny: '7.25',
    syncedDraftRate: null,
    rateModified: false,
    baseRateIsCustom: false,
    providers: [],
    selectedProviderId: '',
    tiers: [],
    providerName: '',
    providerOfficial: false,
    dirty: false,
    pinnedDraft: false,
    errorMsg: '',
    statusMsg: '',
    syncingOnline: false,
    providerMenuOpen: false,
  };
}

export class PanelStore {
  selectedConvId = '';
  userChoseConvMode = false;
  autoLockedConv = false;
  autoRefresh = true;
  refreshIntervalMs = 3000;
  intervalSynced = false;

  liveTimerActive = false;
  liveAnchorElapsedS = 0;
  liveAnchorPerfMs = 0;
  liveConvId = '';

  latestSnap: Snapshot | null = null;
  lastConvSig = '';
  activeTab: MainTab = 'live';
  detailTab: DetailTab = 'steps';
  statsRange: StatsRange = 'today';
  isWideLayout = false;
  onlyCurrentTurn = false;
  recordsPage = 1;
  lastRenderedConvId = '';
  activeTipKey = '';
  consecutiveErrors = 0;
  tierEditorOpen = false;

  prefsSynced = false;
  uiPrefs: UiPreferences = {
    ...PRESET_DEFS.balanced,
    visibleSections: { ...PRESET_DEFS.balanced.visibleSections },
    moduleOrder: [...PRESET_DEFS.balanced.moduleOrder],
    pageSize: 0,
    includeSubagents: true,
    lockSidePaneConv: false,
    dailyBudgetCny: 0,
    turnBudgetCny: 0,
  };

  hostMaxHeightPx: number | null = null;
  lastRowH = 26;
  dynamicLiveRows = 7;
  dynamicDetailRows = 16;

  pricingDraft: PricingDraftState = emptyPricingDraft();

  isShowingDetailPane(): boolean {
    return this.activeTab === 'detail' || (this.isWideLayout && this.activeTab === 'live');
  }

  getEffectivePageSize(): number {
    if (this.uiPrefs.pageSize > 0) return this.uiPrefs.pageSize;
    return this.isShowingDetailPane() ? this.dynamicDetailRows : this.dynamicLiveRows;
  }

  needsFullSteps(snap: Snapshot | null = this.latestSnap): boolean {
    if (this.activeTab === 'detail' || this.onlyCurrentTurn || this.recordsPage > 1) return true;
    if (this.isWideLayout && this.activeTab !== 'settings' && this.detailTab === 'steps') return true;
    const effSize = this.getEffectivePageSize();
    if (effSize > LITE_STEPS_LIMIT) return true;
    if (snap?.recentStepsTruncated && effSize > (snap.recentSteps?.length ?? 0)) return true;
    return false;
  }

  setWideLayout(wide: boolean): boolean {
    if (this.isWideLayout === wide) return false;
    this.isWideLayout = wide;
    if (wide && this.activeTab === 'detail') {
      this.activeTab = 'live';
    }
    return true;
  }

  setStatsRange(range: StatsRange): boolean {
    if (this.statsRange === range) return false;
    this.statsRange = range;
    return true;
  }

  getDisplayLiveS(baseElapsedS: number, convId: string, nowPerfMs: number = defaultNowMs()): number {
    const safeBase = Math.max(0, baseElapsedS);
    if (this.liveTimerActive && this.liveConvId === convId) {
      const current = this.liveAnchorElapsedS + (nowPerfMs - this.liveAnchorPerfMs) / 1000;
      if (current > safeBase && current - safeBase < 2.0) {
        return current;
      }
    }
    return safeBase;
  }

  getCurrentLiveElapsedS(nowPerfMs: number = defaultNowMs()): number {
    return this.liveAnchorElapsedS + (nowPerfMs - this.liveAnchorPerfMs) / 1000;
  }

  syncLiveAnchor(
    isRunning: boolean,
    baseElapsedS: number,
    convId: string,
    nowPerfMs: number = defaultNowMs(),
  ): boolean {
    if (!isRunning || !this.autoRefresh) {
      const wasActive = this.liveTimerActive;
      this.liveTimerActive = false;
      if (!isRunning) this.liveConvId = '';
      return wasActive !== this.liveTimerActive;
    }
    const safeBase = Math.max(0, baseElapsedS);
    const current = this.liveAnchorElapsedS + (nowPerfMs - this.liveAnchorPerfMs) / 1000;
    const keepMonotonic =
      this.liveTimerActive && this.liveConvId === convId && current > safeBase && current - safeBase < 2.0;
    if (!keepMonotonic) {
      this.liveAnchorElapsedS = safeBase;
      this.liveAnchorPerfMs = nowPerfMs;
      this.liveConvId = convId;
    }
    const changed = !this.liveTimerActive;
    this.liveTimerActive = true;
    return changed;
  }

  maybeAutoLockConversation(snap: Snapshot | null, isSessionBoundSurface: boolean): boolean {
    if (!snap || snap.empty || !snap.conversationId) return false;
    if (!this.uiPrefs.lockSidePaneConv) return false;
    if (this.userChoseConvMode || this.selectedConvId) return false;
    if (!isSessionBoundSurface) return false;
    this.selectedConvId = snap.conversationId;
    this.autoLockedConv = true;
    this.lastConvSig = '';
    return true;
  }

  onSnapshot(
    snap: Snapshot | null,
    isSessionBoundSurface: boolean,
    nowPerfMs: number = defaultNowMs(),
  ): { pollingChanged: boolean } {
    this.latestSnap = snap;

    let pollingChanged = false;
    if (snap && typeof snap.refreshIntervalMs === 'number' && !this.intervalSynced) {
      this.intervalSynced = true;
      const clamped = Math.max(MIN_INTERVAL_S * 1000, Math.min(MAX_INTERVAL_S * 1000, snap.refreshIntervalMs));
      if (clamped !== this.refreshIntervalMs) {
        this.refreshIntervalMs = clamped;
        pollingChanged = true;
      }
    }

    if (snap && !this.prefsSynced && (snap.uiPreferences || snap.visibleSections)) {
      this.prefsSynced = true;
      this.uiPrefs = normalizePrefs(snap.uiPreferences, snap.visibleSections, snap.pageSize);
    }

    this.maybeAutoLockConversation(snap, isSessionBoundSurface);

    if (snap && snap.conversationId && snap.conversationId !== this.lastRenderedConvId) {
      this.lastRenderedConvId = snap.conversationId;
      this.recordsPage = 1;
    }

    if (snap && !snap.empty) {
      this.clampRecordsPage(snap);
      this.syncLiveAnchor(Boolean(snap.isRunning), snap.turnLatencyS ?? 0, snap.conversationId || '', nowPerfMs);
    } else {
      this.syncLiveAnchor(false, 0, '', nowPerfMs);
    }

    return { pollingChanged };
  }

  private clampRecordsPage(snap: Snapshot): void {
    const view = this.computeStepsView(snap, this.recordsPage);
    this.recordsPage = view.currentPage;
  }

  private computeStepsView(snap: Snapshot, requestedPage: number): StepsViewModel {
    const allSteps = snap.recentSteps || [];
    const filteredSteps = this.onlyCurrentTurn ? allSteps.filter((st) => st.inCurrentTurn) : allSteps;
    const fullTotal = snap.recentStepsTotal ?? snap.steps ?? allSteps.length;
    const displayCount = !this.onlyCurrentTurn && snap.recentStepsTruncated ? fullTotal : filteredSteps.length;
    const pageSize = this.getEffectivePageSize();
    const totalPages = Math.max(1, Math.ceil(displayCount / pageSize));
    const currentPage = Math.max(1, Math.min(totalPages, requestedPage));
    const pageStart = (currentPage - 1) * pageSize;
    const pageSteps = filteredSteps.slice(pageStart, pageStart + pageSize);
    const loadingMissingPage = Boolean(
      snap.recentStepsTruncated &&
        (pageStart >= filteredSteps.length || (this.onlyCurrentTurn && filteredSteps.length === allSteps.length)),
    );
    return {
      filteredSteps,
      pageSteps,
      fullTotal,
      displayCount,
      pageSize,
      totalPages,
      currentPage,
      loadingMissingPage,
    };
  }

  getStepsView(snap: Snapshot | null = this.latestSnap): StepsViewModel {
    if (!snap) {
      return {
        filteredSteps: [],
        pageSteps: [],
        fullTotal: 0,
        displayCount: 0,
        pageSize: this.getEffectivePageSize(),
        totalPages: 1,
        currentPage: 1,
        loadingMissingPage: false,
      };
    }
    return this.computeStepsView(snap, this.recordsPage);
  }

  setMainTab(tab: MainTab): boolean {
    if (this.activeTab === tab) return false;
    this.pricingDraft.providerMenuOpen = false;
    this.activeTipKey = '';
    this.activeTab = tab;
    if (tab === 'settings' && !this.pricingDraft.dirty) {
      this.populatePricingDraft(this.latestSnap);
    }
    return true;
  }

  selectConversation(cid: string, fromToolInput = false): void {
    this.selectedConvId = cid;
    this.userChoseConvMode = true;
    this.autoLockedConv = false;
    this.lastConvSig = '';
    this.recordsPage = 1;
    if (fromToolInput) {
      this.liveConvId = '';
    }
  }

  toggleAutoRefresh(): void {
    this.autoRefresh = !this.autoRefresh;
    if (this.latestSnap && !this.latestSnap.empty) {
      this.syncLiveAnchor(
        Boolean(this.latestSnap.isRunning),
        this.latestSnap.turnLatencyS ?? 0,
        this.latestSnap.conversationId || '',
      );
    } else {
      this.syncLiveAnchor(false, 0, '');
    }
  }

  setRefreshInterval(rawVal: string): number {
    const parsed = Number(rawVal);
    const clampedSec = Number.isFinite(parsed)
      ? Math.max(MIN_INTERVAL_S, Math.min(MAX_INTERVAL_S, Math.round(parsed * 10) / 10))
      : this.refreshIntervalMs / 1000;
    this.refreshIntervalMs = Math.round(clampedSec * 1000);
    this.intervalSynced = true;
    return this.refreshIntervalMs;
  }

  applyPreset(pid: 'minimal' | 'balanced' | 'full'): void {
    const def = PRESET_DEFS[pid];
    this.uiPrefs = {
      ...this.uiPrefs,
      preset: def.preset,
      moduleOrder: [...def.moduleOrder],
      visibleSections: { ...def.visibleSections },
      showPriceSub: def.showPriceSub,
      showTokenSplit: def.showTokenSplit,
      recordCols: def.recordCols,
      cardStyle: def.cardStyle,
    };
    this.prefsSynced = true;
  }

  toggleModuleVisible(mod: ModuleId, checked: boolean): boolean {
    if (!(mod in this.uiPrefs.visibleSections)) return false;
    this.uiPrefs = {
      ...this.uiPrefs,
      preset: 'custom',
      visibleSections: { ...this.uiPrefs.visibleSections, [mod]: checked },
    };
    this.prefsSynced = true;
    return true;
  }

  moveModule(mod: ModuleId, dir: number): boolean {
    const idx = this.uiPrefs.moduleOrder.indexOf(mod);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= this.uiPrefs.moduleOrder.length) return false;
    const nextOrder = [...this.uiPrefs.moduleOrder];
    [nextOrder[idx], nextOrder[nextIdx]] = [nextOrder[nextIdx], nextOrder[idx]];
    this.uiPrefs = { ...this.uiPrefs, preset: 'custom', moduleOrder: nextOrder };
    this.prefsSynced = true;
    return true;
  }

  setDensityOption(key: 'showPriceSub' | 'showTokenSplit' | 'recordCols' | 'cardStyle', value: boolean): void {
    const next = { ...this.uiPrefs, preset: 'custom' as PresetId };
    if (key === 'showPriceSub') next.showPriceSub = value;
    else if (key === 'showTokenSplit') next.showTokenSplit = value;
    else if (key === 'recordCols') next.recordCols = value ? 'full' : 'compact';
    else next.cardStyle = value ? 'cards' : 'seamless';
    this.uiPrefs = next;
    this.prefsSynced = true;
  }

  setIncludeSubagents(value: boolean): void {
    this.uiPrefs = { ...this.uiPrefs, includeSubagents: value };
    this.prefsSynced = true;
  }

  setLockSidePaneConv(value: boolean): void {
    this.uiPrefs = { ...this.uiPrefs, lockSidePaneConv: value };
    this.prefsSynced = true;
    if (!value && this.autoLockedConv) {
      this.selectedConvId = '';
      this.autoLockedConv = false;
      this.lastConvSig = '';
    }
  }

  setBudgetPref(which: 'dailyBudgetCny' | 'turnBudgetCny', raw: string): number {
    const clamped = clampBudgetVal(raw);
    this.uiPrefs = { ...this.uiPrefs, [which]: clamped };
    this.prefsSynced = true;
    return clamped;
  }

  recordPollSuccess(): boolean {
    const wasErr = this.consecutiveErrors >= 2;
    this.consecutiveErrors = 0;
    return wasErr;
  }

  recordPollError(): boolean {
    const prev = this.consecutiveErrors;
    this.consecutiveErrors += 1;
    return prev < 2 && this.consecutiveErrors >= 2;
  }

  loadOverrideIntoDraft(row: LocalOverrideRow): void {
    this.pricingDraft = {
      ...this.pricingDraft,
      modelKey: row.modelKey,
      inputPerM: String(row.inputPerM),
      cacheReadPerM: String(row.cacheReadPerM),
      outputPerM: String(row.outputPerM),
      ctxK: row.contextWindow > 0 ? String(Math.round(row.contextWindow / 1000)) : '',
      providerName: row.providerName || '',
      providerOfficial: Boolean(row.providerOfficial),
      tiers: row.tiers ? row.tiers.map((t) => ({ ...t })) : [],
      providers: [],
      selectedProviderId: '',
      providerMenuOpen: false,
      dirty: false,
      pinnedDraft: true,
      errorMsg: '',
      statusMsg: `已载入本地覆盖 ${row.modelKey}，修改后点「保存并重算」生效`,
    };
  }

  addDraftTier(): void {
    const cur = this.pricingDraft.tiers;
    const lastTh = cur.length > 0 ? cur[cur.length - 1].threshold : 0;
    const baseIn = Number(this.pricingDraft.inputPerM) || 1;
    const baseCache = Number(this.pricingDraft.cacheReadPerM) || 0.1;
    const baseOut = Number(this.pricingDraft.outputPerM) || 5;
    this.pricingDraft.tiers = [
      ...cur,
      {
        threshold: lastTh > 0 ? lastTh + 200000 : 200000,
        inputPerM: Math.round(baseIn * 2 * 10000) / 10000,
        cacheReadPerM: Math.round(baseCache * 2 * 10000) / 10000,
        outputPerM: Math.round(baseOut * 1.5 * 10000) / 10000,
      },
    ];
    this.pricingDraft.dirty = true;
    this.pricingDraft.errorMsg = '';
  }

  updateDraftTier(
    idx: number,
    field: 'thresholdK' | 'inputPerM' | 'cacheReadPerM' | 'outputPerM',
    rawVal: string,
  ): void {
    if (idx < 0 || idx >= this.pricingDraft.tiers.length) return;
    const next = this.pricingDraft.tiers.map((t) => ({ ...t }));
    if (field === 'thresholdK') {
      if (rawVal.trim() === '') {
        next[idx].threshold = 0;
      } else {
        const num = Number(rawVal);
        if (!Number.isFinite(num) || num < 0) return;
        next[idx].threshold = Math.round(num * 1000);
      }
    } else {
      const num = Number(rawVal);
      if (!Number.isFinite(num) || num < 0) return;
      next[idx][field] = num;
    }
    this.pricingDraft.tiers = next;
    this.pricingDraft.dirty = true;
    this.pricingDraft.errorMsg = '';
  }

  removeDraftTier(idx: number): void {
    if (idx < 0 || idx >= this.pricingDraft.tiers.length) return;
    this.pricingDraft.tiers = this.pricingDraft.tiers.filter((_, i) => i !== idx);
    this.pricingDraft.dirty = true;
    this.pricingDraft.errorMsg = '';
  }

  setPageSizePref(nextVal: number): { needsFullFetch: boolean } {
    this.uiPrefs = {
      ...this.uiPrefs,
      pageSize: nextVal <= 0 ? 0 : Math.max(4, Math.min(50, Math.round(nextVal))),
    };
    this.prefsSynced = true;
    this.recordsPage = 1;
    const needsFullFetch = Boolean(
      this.latestSnap?.recentStepsTruncated && this.uiPrefs.pageSize > (this.latestSnap.recentSteps?.length ?? 0),
    );
    return { needsFullFetch };
  }

  updateDynamicRows(fit: number, isDetail: boolean): boolean {
    if (isDetail) {
      if (fit === this.dynamicDetailRows) return false;
      this.dynamicDetailRows = fit;
      return true;
    }
    if (fit === this.dynamicLiveRows) return false;
    this.dynamicLiveRows = fit;
    return true;
  }

  toggleOnlyCurrentTurn(): { needsFullFetch: boolean } {
    this.onlyCurrentTurn = !this.onlyCurrentTurn;
    this.recordsPage = 1;
    return {
      needsFullFetch: Boolean(this.onlyCurrentTurn && this.latestSnap?.recentStepsTruncated),
    };
  }

  setPage(nextPage: number): { needsFullFetch: boolean } {
    const maxP = this.latestSnap ? this.computeStepsView(this.latestSnap, 1).totalPages : Math.max(1, nextPage);
    this.recordsPage = Math.max(1, Math.min(maxP, Math.round(nextPage)));
    return {
      needsFullFetch: Boolean(this.recordsPage > 1 && this.latestSnap?.recentStepsTruncated),
    };
  }

  populatePricingDraft(snap: Snapshot | null = this.latestSnap): void {
    if (!snap) return;
    const ap = snap.activePricing;
    const winVal = ap?.contextWindow ?? snap.ctxWindow ?? 0;
    this.pricingDraft = {
      ...emptyPricingDraft(),
      modelKey: ap ? (ap.source === 'local' ? ap.matchedKey : ap.suggestedKey) : '',
      inputPerM: ap ? String(ap.baseInputPerM ?? ap.inputPerM) : '',
      cacheReadPerM: ap ? String(ap.baseCacheReadPerM ?? ap.cacheReadPerM) : '',
      outputPerM: ap ? String(ap.baseOutputPerM ?? ap.outputPerM) : '',
      ctxK: winVal > 0 ? String(Math.round(winVal / 1000)) : '',
      usdToCny: String(snap.usdToCny ?? 7.25),
      rateModified: false,
      baseRateIsCustom: snap.rateSource === 'custom',
      tiers: ap?.tiers ? [...ap.tiers] : [],
      providerName: ap?.providerName || '',
      providerOfficial: Boolean(ap?.providerOfficial),
      statusMsg: this.pricingDraft.statusMsg,
      syncingOnline: this.pricingDraft.syncingOnline,
    };
  }

  loadModelIntoDraft(modelName: string, snap: Snapshot | null = this.latestSnap): void {
    const cleanRaw = modelName.trim();
    if (!cleanRaw) return;
    const tail = cleanRaw.includes('/') ? cleanRaw.slice(cleanRaw.lastIndexOf('/') + 1) : cleanRaw;
    const baseKey = tail.split(':')[0].replace(/-(low|medium|high|max|minimal|thinking)$/i, '') || tail;
    const hitOv = (snap?.localOverrides || []).find(
      (ov) => ov.modelKey.toLowerCase() === baseKey.toLowerCase() || ov.modelKey.toLowerCase() === cleanRaw.toLowerCase(),
    );
    if (hitOv) {
      this.loadOverrideIntoDraft(hitOv);
      return;
    }
    const row = (snap?.modelBreakdown || []).find(
      (m) => m.model.toLowerCase() === cleanRaw.toLowerCase(),
    );
    const mp = row?.pricing;
    if (mp) {
      this.pricingDraft = {
        ...this.pricingDraft,
        modelKey: mp.source === 'local' ? mp.matchedKey : mp.suggestedKey || baseKey,
        inputPerM: String(mp.inputPerM),
        cacheReadPerM: String(mp.cacheReadPerM),
        outputPerM: String(mp.outputPerM),
        ctxK: mp.contextWindow > 0 ? String(Math.round(mp.contextWindow / 1000)) : '',
        tiers: mp.tiers ? mp.tiers.map((t) => ({ ...t })) : [],
        providerName: mp.providerName || '',
        providerOfficial: Boolean(mp.providerOfficial),
        providers: [],
        selectedProviderId: '',
        providerMenuOpen: false,
        dirty: false,
        pinnedDraft: true,
        errorMsg: '',
        statusMsg: `已载入 ${cleanRaw}（当前${sourceLabel(mp.source)}），修改后点「保存并重算」生效`,
      };
      return;
    }
    this.pricingDraft = {
      ...this.pricingDraft,
      modelKey: baseKey,
      inputPerM: '',
      cacheReadPerM: '',
      outputPerM: '',
      ctxK: '',
      tiers: [],
      providerName: '',
      providerOfficial: false,
      providers: [],
      selectedProviderId: '',
      providerMenuOpen: false,
      dirty: true,
      pinnedDraft: true,
      errorMsg: '',
      statusMsg: `已填入 ${baseKey}，请先点「同步在线」拉取报价或手动填写单价后保存`,
    };
  }

  updatePricingDraftField(
    field: 'modelKey' | 'inputPerM' | 'cacheReadPerM' | 'outputPerM' | 'ctxK' | 'usdToCny',
    value: string,
  ): void {
    this.pricingDraft[field] = value;
    this.pricingDraft.dirty = true;
    this.pricingDraft.errorMsg = '';
    if (field === 'usdToCny') {
      this.pricingDraft.syncedDraftRate = null;
      this.pricingDraft.rateModified = true;
    }
  }

  applyProviderOption(optId: string): ProviderOption | null {
    const opt = this.pricingDraft.providers.find((p) => p.id === optId);
    if (!opt) return null;
    this.pricingDraft.selectedProviderId = opt.id;
    this.pricingDraft.providerName = opt.label;
    this.pricingDraft.providerOfficial = Boolean(opt.isOfficial);
    this.pricingDraft.tiers = opt.tiers ? [...opt.tiers] : [];
    this.pricingDraft.inputPerM = String(opt.inputPerM);
    this.pricingDraft.cacheReadPerM = String(opt.cacheReadPerM);
    this.pricingDraft.outputPerM = String(opt.outputPerM);
    if (opt.contextWindow) {
      this.pricingDraft.ctxK = String(Math.round(opt.contextWindow / 1000));
    }
    this.pricingDraft.dirty = true;
    this.pricingDraft.errorMsg = '';
    this.pricingDraft.providerMenuOpen = false;
    return opt;
  }

  applyOnlineSyncResult(sc: OnlineSyncResultPayload, queryKey: string): void {
    if (!sc.ok) {
      this.pricingDraft.errorMsg = `同步失败：${sc.error || '网络不可用，保留当前本地配置'}`;
      this.pricingDraft.statusMsg = '';
      return;
    }

    const parts: string[] = [];
    if (sc.matchedModel) {
      this.pricingDraft.providers = sc.matchedModel.providers || [];
      if (this.pricingDraft.providers.length > 0) {
        this.applyProviderOption(this.pricingDraft.providers[0].id);
      } else {
        this.pricingDraft.selectedProviderId = '';
        this.pricingDraft.inputPerM = String(sc.matchedModel.inputPerM);
        this.pricingDraft.cacheReadPerM = String(sc.matchedModel.cacheReadPerM);
        this.pricingDraft.outputPerM = String(sc.matchedModel.outputPerM);
        if (sc.matchedModel.contextWindow) {
          this.pricingDraft.ctxK = String(Math.round(sc.matchedModel.contextWindow / 1000));
        }
        this.pricingDraft.tiers = sc.matchedModel.tiers || [];
        this.pricingDraft.providerName = sc.matchedModel.providerName || '';
        this.pricingDraft.providerOfficial = Boolean(sc.matchedModel.providerOfficial);
        this.pricingDraft.dirty = true;
      }
      const tierNote =
        this.pricingDraft.tiers.length > 0
          ? ` · 阶梯 ${this.pricingDraft.tiers.map((t) => `>${fmtTok(t.threshold)}`).join('/')}`
          : '';
      const provNote = this.pricingDraft.providerName ? ` · ${this.pricingDraft.providerName}` : '';
      parts.push(`已预填 ${sc.matchedModel.matchedKey}${provNote}${tierNote}`);
    } else {
      this.pricingDraft.providers = [];
      this.pricingDraft.selectedProviderId = '';
      this.pricingDraft.providerMenuOpen = false;
      parts.push(`在线库暂未收录 ${queryKey || '当前模型'}（保留原单价）`);
    }

    if (typeof sc.usdToCny === 'number' && sc.usdToCny > 0) {
      this.pricingDraft.usdToCny = String(sc.usdToCny);
      this.pricingDraft.syncedDraftRate = sc.usdToCny;
      this.pricingDraft.rateModified = false;
      this.pricingDraft.dirty = true;
      parts.push(`实时汇率 ¥${sc.usdToCny}`);
    }

    this.pricingDraft.statusMsg = `同步成功（${sc.count ?? 0} 模型）：${parts.join('，')}。点「保存并重算」生效，或点「撤销」放弃`;
  }

  validateAndBuildSavePricingPayload():
    | { ok: true; payload: SavePricingPayload }
    | { ok: false; error: string } {
    const modelKey = this.pricingDraft.modelKey.trim();
    const inputPerM = Number(this.pricingDraft.inputPerM);
    const cacheReadPerM = Number(this.pricingDraft.cacheReadPerM);
    const outputPerM = Number(this.pricingDraft.outputPerM);
    const ctxK = Number(this.pricingDraft.ctxK);
    const usdToCny = Number(this.pricingDraft.usdToCny);

    if (!modelKey) {
      this.pricingDraft.errorMsg = '请输入匹配前缀或模型名';
      return { ok: false, error: this.pricingDraft.errorMsg };
    }
    if (
      !Number.isFinite(inputPerM) ||
      inputPerM < 0 ||
      !Number.isFinite(cacheReadPerM) ||
      cacheReadPerM < 0 ||
      !Number.isFinite(outputPerM) ||
      outputPerM < 0
    ) {
      this.pricingDraft.errorMsg = '输入 / 缓存 / 输出单价必须为非负数字';
      return { ok: false, error: this.pricingDraft.errorMsg };
    }
    if (!Number.isFinite(usdToCny) || usdToCny <= 0) {
      this.pricingDraft.errorMsg = '汇率必须大于 0';
      return { ok: false, error: this.pricingDraft.errorMsg };
    }

    const seenThresholds = new Set<number>();
    const validatedTiers: PricingTier[] = [];
    for (let i = 0; i < this.pricingDraft.tiers.length; i += 1) {
      const t = this.pricingDraft.tiers[i];
      if (!Number.isFinite(t.threshold) || t.threshold < 1000) {
        this.pricingDraft.errorMsg = `第 ${i + 1} 档阶梯阈值必须为大于等于 1k 的数字`;
        return { ok: false, error: this.pricingDraft.errorMsg };
      }
      if (
        !Number.isFinite(t.inputPerM) ||
        t.inputPerM < 0 ||
        !Number.isFinite(t.cacheReadPerM) ||
        t.cacheReadPerM < 0 ||
        !Number.isFinite(t.outputPerM) ||
        t.outputPerM < 0
      ) {
        this.pricingDraft.errorMsg = `第 ${i + 1} 档阶梯单价必须为非负数字`;
        return { ok: false, error: this.pricingDraft.errorMsg };
      }
      const normTh = Math.round(t.threshold);
      if (seenThresholds.has(normTh)) {
        this.pricingDraft.errorMsg = `分段阶梯阈值 ${Math.round(normTh / 1000)}k 重复，请调整或删除多余档位`;
        return { ok: false, error: this.pricingDraft.errorMsg };
      }
      seenThresholds.add(normTh);
      validatedTiers.push({
        threshold: normTh,
        inputPerM: t.inputPerM,
        cacheReadPerM: t.cacheReadPerM,
        outputPerM: t.outputPerM,
      });
    }
    validatedTiers.sort((a, b) => a.threshold - b.threshold);

    this.pricingDraft.errorMsg = '';
    const isSyncedRate =
      this.pricingDraft.syncedDraftRate !== null &&
      Math.abs(usdToCny - this.pricingDraft.syncedDraftRate) < 0.0005;
    const customRate = isSyncedRate
      ? false
      : this.pricingDraft.rateModified
        ? true
        : this.pricingDraft.baseRateIsCustom;
    return {
      ok: true,
      payload: {
        modelKey,
        inputPerM,
        cacheReadPerM,
        outputPerM,
        contextWindow: Number.isFinite(ctxK) && ctxK >= 1 ? Math.round(ctxK * 1000) : undefined,
        usdToCny,
        customRate,
        providerName: this.pricingDraft.providerName,
        providerOfficial: this.pricingDraft.providerOfficial,
        tiers: validatedTiers,
      },
    };
  }
}
