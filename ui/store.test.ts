import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PRESET_DEFS,
  PanelStore,
  budgetLevel,
  buildMarkdownSummary,
  buildStepsCsv,
  computePageRows,
  fmtCny,
  fmtDur,
  fmtIntervalSec,
  fmtLiveDur,
  fmtTok,
  normalizePrefs,
} from './store.ts';
import type { Snapshot, StepRow } from './store.ts';
import { renderMainContentHtml, renderShellHtml, renderTipHtml, renderTodayDetailHtml } from './view.ts';

function makeSteps(count: number, currentTurnCount = 2): StepRow[] {
  const rows: StepRow[] = [];
  for (let i = count; i >= 1; i -= 1) {
    rows.push({
      seq: i,
      model: 'gemini-4-hydrogen-high',
      inTok: 3000,
      cacheTok: 40000,
      outTok: 300,
      cachePct: 93,
      costCny: 0.08,
      hasTools: false,
      inCurrentTurn: i > count - currentTurnCount,
      createdAt: '2026-12-14T10:00:00Z',
    });
  }
  return rows;
}

function makeSnapshot(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    conversationId: 'conv-1',
    title: '架构审查讨论',
    model: 'gemini-4-hydrogen-high',
    turns: 4,
    steps: 25,
    isRunning: false,
    turnLatencyS: 12.4,
    turnModelS: 10.1,
    sessionModelS: 50.0,
    turnTokPerS: 88.2,
    sessionTokPerS: 92.1,
    totalTokens: 500000,
    turnTokens: 45000,
    totalIn: 20000,
    totalCache: 470000,
    totalOut: 10000,
    turnIn: 3000,
    turnCache: 40000,
    turnOut: 2000,
    turnCachePct: 93.0,
    sessionCachePct: 95.9,
    ctxUsedTokens: 120000,
    ctxWindow: 512000,
    ctxPct: 23.4,
    turnCostCny: 0.32,
    sessionCostCny: 2.5,
    usdToCny: 7.25,
    rateSource: 'online',
    activePricing: {
      inputPerM: 1.5,
      cacheReadPerM: 0.075,
      outputPerM: 7.5,
      baseInputPerM: 1.5,
      baseCacheReadPerM: 0.075,
      baseOutputPerM: 7.5,
      providerName: 'Google AI Studio',
      providerOfficial: true,
      contextWindow: 512000,
      source: 'local',
      matchedKey: 'gemini-4-hydrogen',
      suggestedKey: 'gemini-4-hydrogen',
      tiers: [{ threshold: 200000, inputPerM: 3.0, cacheReadPerM: 0.15, outputPerM: 15.0 }],
    },
    todayCostCny: 10.2,
    todayTokens: 2100000,
    todayConversations: 2,
    recentSteps: makeSteps(20),
    recentStepsTotal: 25,
    recentStepsTruncated: true,
    updatedAt: 1797240000000,
    ...overrides,
  };
}

describe('formatters & normalizePrefs', () => {
  it('formats tokens, currency, duration, and interval cleanly', () => {
    assert.equal(fmtTok(850), '850');
    assert.equal(fmtTok(15400), '15.4k');
    assert.equal(fmtTok(128400), '128k');
    assert.equal(fmtTok(2_450_000), '2.45M');

    assert.equal(fmtCny(0.0052), '¥0.0052');
    assert.equal(fmtCny(0.35), '¥0.350');
    assert.equal(fmtCny(12.345), '¥12.35');

    assert.equal(fmtDur(0), '--');
    assert.equal(fmtDur(12.34), '12.3s');
    assert.equal(fmtDur(125), '2m5s');
    assert.equal(fmtLiveDur(65.2), '1m05.2s');
    assert.equal(fmtIntervalSec(1500), '1.5');
    assert.equal(fmtIntervalSec(3000), '3');
  });

  it('normalizes module order, unknown modules, and clamps pageSize', () => {
    const prefs = normalizePrefs({
      preset: 'custom',
      moduleOrder: ['records', 'hero', 'bogus' as never, 'hero'],
      visibleSections: { hero: false, context: true, session: true, today: false, records: true },
      pageSize: 999,
      recordCols: 'full',
      cardStyle: 'cards',
    });
    assert.deepEqual(prefs.moduleOrder, ['records', 'hero', 'context', 'session', 'today']);
    assert.equal(prefs.pageSize, 50);
    assert.equal(prefs.visibleSections.hero, false);
    assert.equal(prefs.recordCols, 'full');
    assert.equal(prefs.cardStyle, 'cards');

    const fallback = normalizePrefs(null, { session: false }, 2);
    assert.equal(fallback.preset, PRESET_DEFS.balanced.preset);
    assert.equal(fallback.visibleSections.session, false);
    assert.equal(fallback.pageSize, 4);
  });

  it('computes dynamic page rows within bounds', () => {
    assert.equal(
      computePageRows({
        targetHeightPx: 740,
        wrapTopPx: 420,
        headH: 30,
        theadH: 23,
        pagerH: 32,
        rowH: 26,
        hasHostMaxHeight: true,
        isDetail: false,
      }),
      8,
    );
    assert.equal(
      computePageRows({
        targetHeightPx: 400,
        wrapTopPx: 350,
        headH: 30,
        theadH: 23,
        pagerH: 32,
        rowH: 26,
        hasHostMaxHeight: false,
        isDetail: true,
      }),
      8,
    );
  });
});

describe('PanelStore surface locking & refresh settings', () => {
  it('defaults to auto-follow on aux_pane and only auto-locks when lockSidePaneConv is enabled', () => {
    const storeDefault = new PanelStore();
    const snapDefault = makeSnapshot({ conversationId: 'conv-a', refreshIntervalMs: 1500 });
    const resDefault = storeDefault.onSnapshot(snapDefault, true, 1000);
    assert.equal(resDefault.pollingChanged, true);
    assert.equal(storeDefault.refreshIntervalMs, 1500);
    assert.equal(storeDefault.selectedConvId, '');
    assert.equal(storeDefault.autoLockedConv, false);

    const storeLocked = new PanelStore();
    const snapLocked = makeSnapshot({
      conversationId: 'conv-a',
      refreshIntervalMs: 1500,
      uiPreferences: { lockSidePaneConv: true },
    });
    storeLocked.onSnapshot(snapLocked, true, 1000);
    assert.equal(storeLocked.selectedConvId, 'conv-a');
    assert.equal(storeLocked.autoLockedConv, true);

    storeLocked.selectConversation('');
    assert.equal(storeLocked.userChoseConvMode, true);
    assert.equal(storeLocked.autoLockedConv, false);
    assert.equal(storeLocked.selectedConvId, '');

    storeLocked.onSnapshot(makeSnapshot({ conversationId: 'conv-b' }), true, 2000);
    assert.equal(storeLocked.selectedConvId, '');
  });

  it('stays in auto-follow mode on global surface', () => {
    const store = new PanelStore();
    store.onSnapshot(makeSnapshot({ conversationId: 'conv-a' }), false, 1000);
    assert.equal(store.selectedConvId, '');
    assert.equal(store.autoLockedConv, false);
  });

  it('clamps custom refresh interval between 0.5s and 60s', () => {
    const store = new PanelStore();
    assert.equal(store.setRefreshInterval('0.1'), 500);
    assert.equal(store.setRefreshInterval('120'), 60000);
    assert.equal(store.setRefreshInterval('2.34'), 2300);
  });
});

describe('PanelStore live timer & pagination', () => {
  it('keeps live timer monotonic within 2s drift and realigns outside window', () => {
    const store = new PanelStore();
    store.syncLiveAnchor(true, 10.0, 'conv-1', 1000);
    assert.equal(store.liveTimerActive, true);

    // After 1500ms elapsed, simulated display is 11.5s; snapshot still reports 10.8s (drift < 2s) -> keeps monotonic
    assert.equal(store.getDisplayLiveS(10.8, 'conv-1', 2500), 11.5);
    store.syncLiveAnchor(true, 10.8, 'conv-1', 2500);
    assert.equal(store.getCurrentLiveElapsedS(2500), 11.5);

    // Big jump >= 2s realigns to snapshot
    store.syncLiveAnchor(true, 20.0, 'conv-1', 2600);
    assert.equal(store.getDisplayLiveS(20.0, 'conv-1', 2600), 20.0);

    store.toggleAutoRefresh();
    assert.equal(store.liveTimerActive, false);
  });

  it('upgrades to full steps on page > 1 or detail tab and resets on conv switch', () => {
    const store = new PanelStore();
    const snap = makeSnapshot();
    store.onSnapshot(snap, false, 0);
    assert.equal(store.needsFullSteps(snap), false);

    const p2 = store.setPage(2);
    assert.equal(p2.needsFullFetch, true);
    assert.equal(store.needsFullSteps(snap), true);
    assert.equal(store.getStepsView(snap).loadingMissingPage, false);

    store.setPage(3);
    assert.equal(store.getStepsView(snap).loadingMissingPage, false);

    // Page 4 starts at index 21 (>= 20 cached rows) -> needs hydration
    store.setPage(4);
    assert.equal(store.getStepsView(snap).loadingMissingPage, true);

    store.onSnapshot(makeSnapshot({ conversationId: 'conv-2' }), false, 100);
    assert.equal(store.recordsPage, 1);

    const turnToggle = store.toggleOnlyCurrentTurn();
    assert.equal(turnToggle.needsFullFetch, true);
    assert.equal(store.getStepsView(makeSnapshot({ recentStepsTruncated: false })).filteredSteps.length, 2);
  });
});

describe('PanelStore pricing draft & multi-provider flow', () => {
  it('populates, handles online sync providers, detects manual edits, and validates save payload', () => {
    const store = new PanelStore();
    const snap = makeSnapshot();
    store.populatePricingDraft(snap);
    assert.equal(store.pricingDraft.dirty, false);
    assert.equal(store.pricingDraft.modelKey, 'gemini-4-hydrogen');

    store.applyOnlineSyncResult(
      {
        ok: true,
        count: 150,
        usdToCny: 7.12,
        matchedModel: {
          matchedKey: 'gemini-4-hydrogen',
          inputPerM: 1.5,
          cacheReadPerM: 0.075,
          outputPerM: 7.5,
          providers: [
            {
              id: 'google-ai-studio',
              label: 'Google AI Studio',
              isOfficial: true,
              inputPerM: 1.5,
              cacheReadPerM: 0.075,
              outputPerM: 7.5,
              contextWindow: 512000,
              tiers: [{ threshold: 200000, inputPerM: 3, cacheReadPerM: 0.15, outputPerM: 15 }],
            },
            {
              id: 'openrouter',
              label: 'openrouter',
              isOfficial: false,
              inputPerM: 2.0,
              cacheReadPerM: 0.1,
              outputPerM: 10.0,
              contextWindow: 512000,
              tiers: [],
            },
          ],
        },
      },
      'gemini-4-hydrogen',
    );
    assert.equal(store.pricingDraft.dirty, true);
    assert.equal(store.pricingDraft.selectedProviderId, 'google-ai-studio');
    assert.equal(store.pricingDraft.usdToCny, '7.12');

    // Synced FX kept untouched -> customRate should be false
    let validated = store.validateAndBuildSavePricingPayload();
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.payload.customRate, false);
      assert.equal(validated.payload.providerOfficial, true);
    }

    // Switch provider & manually edit FX -> customRate becomes true
    store.applyProviderOption('openrouter');
    assert.equal(store.pricingDraft.inputPerM, '2');
    assert.equal(store.pricingDraft.providerOfficial, false);
    store.updatePricingDraftField('usdToCny', '7.30');

    validated = store.validateAndBuildSavePricingPayload();
    assert.equal(validated.ok, true);
    if (validated.ok) {
      assert.equal(validated.payload.customRate, true);
      assert.equal(validated.payload.usdToCny, 7.3);
    }

    // Invalid rate triggers validation error
    store.updatePricingDraftField('usdToCny', '-1');
    const bad = store.validateAndBuildSavePricingPayload();
    assert.equal(bad.ok, false);
  });
});

describe('pure view rendering', () => {
  it('renders main telemetry content and tooltips without DOM side effects', () => {
    const store = new PanelStore();
    const snap = makeSnapshot();
    store.onSnapshot(snap, false, 0);

    const html = renderMainContentHtml(snap, store, 0);
    assert.match(html, /本次任务/);
    assert.match(html, /Google AI Studio|官方/);
    assert.match(html, /#20/);

    const tipHtml = renderTipHtml('cost', snap, store);
    assert.match(tipHtml, /实时计价详情/);
    assert.match(tipHtml, /Google AI Studio/);

    // Ensure zero native HTML title attributes remain across shell & rendered views
    assert.doesNotMatch(renderShellHtml(3000), /\stitle="/);
    assert.doesNotMatch(html, /\stitle="/);
  });

  it('supports budget alerts, draft tier editing, today breakdown, and MD/CSV export', () => {
    const store = new PanelStore();
    assert.equal(budgetLevel(10, 0), '');
    assert.equal(budgetLevel(8.5, 10), 'warn');
    assert.equal(budgetLevel(10.5, 10), 'over');

    // Poll error counter flips after 2 consecutive failures and resets on success
    assert.equal(store.recordPollError(), false);
    assert.equal(store.recordPollError(), true);
    assert.equal(store.consecutiveErrors, 2);
    assert.equal(store.recordPollSuccess(), true);
    assert.equal(store.consecutiveErrors, 0);

    // Draft tier add / update / remove
    store.populatePricingDraft(makeSnapshot());
    assert.equal(store.pricingDraft.tiers.length, 1);
    store.addDraftTier();
    assert.equal(store.pricingDraft.tiers.length, 2);
    store.updateDraftTier(1, 'thresholdK', '500');
    assert.equal(store.pricingDraft.tiers[1].threshold, 500000);
    store.removeDraftTier(0);
    assert.equal(store.pricingDraft.tiers.length, 1);

    const snap = makeSnapshot({
      todayBreakdown: [
        { id: 'conv-1', title: '架构审查讨论', costCny: 6.0, tokens: 1200000, steps: 25, subagentCount: 2, costSharePct: 58.8 },
        { id: 'conv-2', title: '其他任务', costCny: 4.2, tokens: 900000, steps: 10, subagentCount: 0, costSharePct: 41.2 },
      ],
    });
    const todayHtml = renderTodayDetailHtml(snap);
    assert.match(todayHtml, /data-switch-conv="conv-2"/);
    assert.match(todayHtml, /\+2/);

    const md = buildMarkdownSummary(snap);
    assert.match(md, /Antigravity 用量摘要/);
    assert.match(md, /今日全部/);
    const csv = buildStepsCsv(snap);
    assert.match(csv, /^seq,kind,createdAt,model/);
    assert.equal(csv.split('\n').length, 21);
    const csvTurnOnly = buildStepsCsv(snap, true);
    assert.equal(csvTurnOnly.split('\n').length, 3);
  });

  it('keeps auto online FX unlocked when editing model price without touching rate', () => {
    const store = new PanelStore();
    const snap = makeSnapshot({ rateSource: 'online', usdToCny: 6.72 });
    store.populatePricingDraft(snap);
    store.updatePricingDraftField('inputPerM', '2.0');
    const res = store.validateAndBuildSavePricingPayload();
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.payload.customRate, false);
    }

    // Explicitly editing FX sets customRate=true
    store.updatePricingDraftField('usdToCny', '7.05');
    const resCustom = store.validateAndBuildSavePricingPayload();
    assert.equal(resCustom.ok, true);
    if (resCustom.ok) {
      assert.equal(resCustom.payload.customRate, true);
    }
  });

  it('renders wide dual-column layout, pending first step, tier marks, and zero native title attrs', () => {
    const store = new PanelStore();
    store.setWideLayout(true);
    const snap = makeSnapshot({
      model: 'unknown',
      steps: 0,
      parentConversationId: 'parent-1',
      parentTitle: '主会话',
      subagents: [
        { id: 'sa-1', title: '研究子代理', model: 'gemini-4-neon', steps: 5, tokens: 12000, costCny: 0.4, inCurrentTurn: true, isRunning: false },
      ],
      periodStats: {
        range: '7d',
        label: '近7日',
        costCny: 12.3,
        tokens: 500000,
        conversations: 2,
        breakdown: [{ id: 'conv-1', title: '架构审查讨论', costCny: 12.3, tokens: 500000, steps: 25, subagentCount: 1, costSharePct: 100 }],
        dailyTrend: [{ date: '12-29', isoDate: '2026-12-29', costCny: 12.3, tokens: 500000, steps: 25 }],
      },
    });
    store.setStatsRange('7d');
    store.detailTab = 'today';
    store.onSnapshot(snap, false, 0);
    const html = renderMainContentHtml(snap, store, 0);
    assert.match(html, /wide-grid/);
    assert.match(html, /等待首步/);
    assert.doesNotMatch(html, /默认价/);
    assert.match(html, /subagent-banner/);
    assert.match(html, /tier-mark/);
    assert.match(html, /trend-chart/);
    assert.doesNotMatch(html, /\stitle="/);
  });

  it('loads resolved per-model pricing when clicking session model chips without leaking previous model rates', () => {
    const store = new PanelStore();
    const snap = makeSnapshot({
      modelBreakdown: [
        {
          model: 'gemini-4-neon-high',
          steps: 5,
          inTok: 10000,
          cacheTok: 20000,
          outTok: 1000,
          totalTok: 31000,
          cachePct: 66.7,
          costCny: 0.4,
          costSharePct: 80,
          pricing: {
            inputPerM: 3.0,
            cacheReadPerM: 0.15,
            outputPerM: 15.0,
            contextWindow: 512000,
            tiers: [],
            providerName: 'Google',
            providerOfficial: true,
            source: 'builtin',
            matchedKey: 'gemini-4-neon',
            suggestedKey: 'gemini-4-neon',
          },
        },
        {
          model: 'gemini-4-argon-low',
          steps: 3,
          inTok: 5000,
          cacheTok: 10000,
          outTok: 500,
          totalTok: 15500,
          cachePct: 66.7,
          costCny: 0.1,
          costSharePct: 20,
          pricing: {
            inputPerM: 0.3,
            cacheReadPerM: 0.03,
            outputPerM: 2.5,
            contextWindow: 512000,
            tiers: [],
            source: 'builtin',
            matchedKey: 'gemini-4-argon',
            suggestedKey: 'gemini-4-argon',
          },
        },
      ],
    });
    store.populatePricingDraft(snap);
    assert.equal(store.pricingDraft.pinnedDraft, false);
    store.loadModelIntoDraft('gemini-4-argon-low', snap);
    assert.equal(store.pricingDraft.modelKey, 'gemini-4-argon');
    assert.equal(store.pricingDraft.inputPerM, '0.3');
    assert.equal(store.pricingDraft.outputPerM, '2.5');
    assert.equal(store.pricingDraft.dirty, false);
    assert.equal(store.pricingDraft.pinnedDraft, true);

    store.loadOverrideIntoDraft({
      modelKey: 'gemini-4-neon',
      inputPerM: 3.0,
      cacheReadPerM: 0.15,
      outputPerM: 15.0,
      contextWindow: 512000,
      providerName: 'Google',
      providerOfficial: true,
      tiers: [],
    });
    assert.equal(store.pricingDraft.dirty, false);
    assert.equal(store.pricingDraft.pinnedDraft, true);

    store.populatePricingDraft(snap);
    assert.equal(store.pricingDraft.pinnedDraft, false);

    // Fallback when modelBreakdown row has no pricing: clear stale numbers instead of leaking
    store.loadModelIntoDraft('unknown-unlisted-model', snap);
    assert.equal(store.pricingDraft.inputPerM, '');
    assert.equal(store.pricingDraft.outputPerM, '');
    assert.equal(store.pricingDraft.pinnedDraft, true);
  });

  it('validates empty/duplicate tier thresholds and keeps wide stats badge & pending tooltip accurate', () => {
    const store = new PanelStore();
    store.populatePricingDraft(makeSnapshot());
    store.addDraftTier();
    store.updateDraftTier(1, 'thresholdK', '');
    let bad = store.validateAndBuildSavePricingPayload();
    assert.equal(bad.ok, false);
    assert.match(bad.ok ? '' : bad.error, /1k/);

    store.updateDraftTier(1, 'thresholdK', '200');
    bad = store.validateAndBuildSavePricingPayload();
    assert.equal(bad.ok, false);
    assert.match(bad.ok ? '' : bad.error, /重复/);

    // Wide layout uses dynamicDetailRows for page size
    store.setWideLayout(true);
    store.dynamicLiveRows = 5;
    store.dynamicDetailRows = 18;
    assert.equal(store.getEffectivePageSize(), 18);

    // Stats badge count stays consistent across steps/models/today tabs under 7d range
    store.setStatsRange('7d');
    store.detailTab = 'steps';
    const snap = makeSnapshot({
      model: 'unknown',
      steps: 0,
      todayBreakdown: [
        { id: 'c1', title: '今日1', costCny: 1, tokens: 1000, steps: 1, subagentCount: 0, costSharePct: 100 },
      ],
      periodStats: {
        range: '7d',
        label: '近7日',
        costCny: 5,
        tokens: 5000,
        conversations: 3,
        breakdown: [
          { id: 'c1', title: 's1', costCny: 2, tokens: 2000, steps: 2, subagentCount: 0, costSharePct: 40 },
          { id: 'c2', title: 's2', costCny: 2, tokens: 2000, steps: 2, subagentCount: 0, costSharePct: 40 },
          { id: 'c3', title: 's3', costCny: 1, tokens: 1000, steps: 1, subagentCount: 0, costSharePct: 20 },
        ],
        dailyTrend: [{ date: '12-29', isoDate: '2026-12-29', costCny: 5, tokens: 5000, steps: 5 }],
      },
    });
    const htmlSteps = renderMainContentHtml(snap, store, 0);
    assert.match(htmlSteps, /统计\(3\)/);
    const pendingTip = renderTipHtml('cost', snap, store);
    assert.match(pendingTip, /等待首步模型响应/);
    assert.doesNotMatch(pendingTip, /默认价/);
  });
});
