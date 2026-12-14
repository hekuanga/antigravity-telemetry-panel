import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  PRESET_DEFS,
  PanelStore,
  computePageRows,
  fmtCny,
  fmtDur,
  fmtIntervalSec,
  fmtLiveDur,
  fmtTok,
  normalizePrefs,
} from './store.ts';
import type { Snapshot, StepRow } from './store.ts';
import { renderMainContentHtml, renderTipHtml } from './view.ts';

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
  it('auto-locks conversation on aux_pane surface unless overridden', () => {
    const store = new PanelStore();
    const snap = makeSnapshot({ conversationId: 'conv-a', refreshIntervalMs: 1500 });
    const res = store.onSnapshot(snap, true, 1000);
    assert.equal(res.pollingChanged, true);
    assert.equal(store.refreshIntervalMs, 1500);
    assert.equal(store.selectedConvId, 'conv-a');
    assert.equal(store.autoLockedConv, true);

    store.selectConversation('');
    assert.equal(store.userChoseConvMode, true);
    assert.equal(store.autoLockedConv, false);
    assert.equal(store.selectedConvId, '');

    store.onSnapshot(makeSnapshot({ conversationId: 'conv-b' }), true, 2000);
    assert.equal(store.selectedConvId, '');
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
  });
});
