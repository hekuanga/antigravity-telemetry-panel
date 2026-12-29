import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from './mcpLite.ts';
import {
  FALLBACK_TARGET_H,
  PRESET_DEFS,
  PanelStore,
  buildMarkdownSummary,
  buildStepsCsv,
  computePageRows,
  esc,
  fmtIntervalSec,
  fmtTok,
  rateSourceLabel,
} from './store.ts';
import type { MainTab, ModuleId, OnlineSyncResultPayload, Snapshot, StatsRange } from './store.ts';
import {
  formatPricingStatusText,
  formatTierSummaryText,
  renderDiagCardHtml,
  renderDrawerModelInfoHtml,
  renderLocalOverridesHtml,
  renderMainContentHtml,
  renderModuleOrderListHtml,
  renderProviderMenuHtml,
  renderProviderTriggerHtml,
  renderSessionModelsHtml,
  renderShellHtml,
  renderTierEditorHtml,
  renderTipHtml,
} from './view.ts';

const app = new App({ name: 'telemetry-panel', version: '2.0.0' }, {});
const store = new PanelStore();

let pollTimer: number | null = null;
let liveTimer: number | null = null;
let lastFocusRefreshAt = 0;
let lastHoverRefreshAt = 0;
let inFlight = false;
let pendingRefresh = false;
let pendingFullSteps = false;
let lastReqWasFull = false;
let shellMounted = false;
let lastContentSig = '';
let lastContentClass = '';
let lastOverridesHtml = '';
let lastSessionModelsHtml = '';
let lastDiagHtml = '';
let pointerDownInContent = false;
let pointerDownReleaseTimer: number | null = null;
let deferredSnap: Snapshot | null = null;
let convChangeEpoch = 0;
const fetchWaiters: Array<() => void> = [];

function markConvChanged(): void {
  convChangeEpoch += 1;
  deferredSnap = null;
}

function releasePointerGuard(): void {
  if (pointerDownReleaseTimer !== null) {
    window.clearTimeout(pointerDownReleaseTimer);
    pointerDownReleaseTimer = null;
  }
  if (!pointerDownInContent) return;
  pointerDownInContent = false;
  if (deferredSnap !== null) {
    const next = deferredSnap;
    deferredSnap = null;
    if (store.selectedConvId && next.conversationId !== store.selectedConvId) {
      return;
    }
    window.setTimeout(() => {
      if (!pointerDownInContent) {
        if (store.selectedConvId && next.conversationId !== store.selectedConvId) return;
        render(next);
      }
    }, 0);
  }
}

const cleanupCallbacks: Array<() => void> = [];

function registerCleanup(fn: () => void): void {
  cleanupCallbacks.push(fn);
}

function addManagedListener<T extends EventTarget>(
  target: T,
  type: string,
  listener: EventListenerOrEventListenerObject,
  options?: boolean | AddEventListenerOptions,
): void {
  target.addEventListener(type, listener, options);
  registerCleanup(() => target.removeEventListener(type, listener, options));
}

function stopLiveTimer(): void {
  if (liveTimer !== null) {
    window.clearInterval(liveTimer);
    liveTimer = null;
  }
}

function refreshLiveTimerText(): void {
  const el = document.getElementById('liveTimer');
  if (!el) return;
  const elapsed = store.getCurrentLiveElapsedS();
  const totalTenths = Math.round(Math.max(0, elapsed) * 10);
  if (totalTenths < 600) {
    el.textContent = `${(totalTenths / 10).toFixed(1)}s`;
  } else {
    const m = Math.floor(totalTenths / 600);
    const sec = (totalTenths % 600) / 10;
    el.textContent = `${m}m${sec < 10 ? `0${sec.toFixed(1)}` : sec.toFixed(1)}s`;
  }
}

function syncLiveTimerUi(): void {
  if (!store.liveTimerActive) {
    stopLiveTimer();
    return;
  }
  if (liveTimer === null) {
    liveTimer = window.setInterval(refreshLiveTimerText, 100);
  }
}

function recalcHostPageSize(): void {
  if (store.activeTab === 'settings' || store.uiPrefs.pageSize > 0) return;
  const isDetailPane = store.isShowingDetailPane();
  if (isDetailPane && store.detailTab !== 'steps') return;
  const wrap = document.getElementById('stepsWrap');
  if (!wrap) return;

  const rowEl = wrap.querySelector('tbody tr') as HTMLElement | null;
  const rowsInDom = wrap.querySelectorAll('tbody tr').length;
  if (rowEl && rowsInDom > 0) {
    const h = rowEl.getBoundingClientRect().height;
    if (h >= 18 && h <= 46) store.lastRowH = h;
  }

  const fit = computePageRows({
    targetHeightPx: store.hostMaxHeightPx !== null ? store.hostMaxHeightPx : FALLBACK_TARGET_H,
    wrapTopPx: wrap.getBoundingClientRect().top,
    headH: (wrap.querySelector('.steps-title') as HTMLElement | null)?.getBoundingClientRect().height || 30,
    theadH: (wrap.querySelector('thead') as HTMLElement | null)?.getBoundingClientRect().height || 23,
    pagerH: (wrap.querySelector('.pager') as HTMLElement | null)?.getBoundingClientRect().height || 32,
    rowH: store.lastRowH,
    hasHostMaxHeight: store.hostMaxHeightPx !== null,
    isDetail: isDetailPane,
  });

  if (store.updateDynamicRows(fit, isDetailPane) && store.latestSnap) {
    render(store.latestSnap);
  }
}

function applyHostDims(ctx: { containerDimensions?: { height?: number; maxHeight?: number } } | undefined): void {
  const dims = ctx?.containerDimensions;
  const h = dims?.maxHeight ?? dims?.height;
  if (typeof h === 'number' && Number.isFinite(h) && h > 200 && store.hostMaxHeightPx !== h) {
    store.hostMaxHeightPx = h;
    window.requestAnimationFrame(recalcHostPageSize);
  }
}

function hideTip(): void {
  store.activeTipKey = '';
  document.getElementById('hoverTip')?.classList.add('hidden');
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
  const html = store.latestSnap ? renderTipHtml(key, store.latestSnap, store) : '';
  const tipEl = document.getElementById('hoverTip');
  if (!html || !tipEl) {
    hideTip();
    return;
  }
  store.activeTipKey = key;
  tipEl.innerHTML = html;
  tipEl.classList.remove('hidden');
  positionTip(target, tipEl);
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback to textarea copy below inside sandboxed iframe
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function persistUiPreferences(): void {
  const { uiPrefs } = store;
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
        includeSubagents: uiPrefs.includeSubagents,
        lockSidePaneConv: uiPrefs.lockSidePaneConv,
        dailyBudgetCny: uiPrefs.dailyBudgetCny,
        turnBudgetCny: uiPrefs.turnBudgetCny,
      },
    })
    .catch(() => {});
}

function closeProviderMenu(): void {
  store.pricingDraft.providerMenuOpen = false;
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

  const { providers, selectedProviderId, providerMenuOpen } = store.pricingDraft;
  if (providers.length === 0) {
    row.classList.add('hidden');
    closeProviderMenu();
    btn.innerHTML = '';
    menu.innerHTML = '';
    return;
  }

  row.classList.remove('hidden');
  const active = providers.find((p) => p.id === selectedProviderId) || providers[0];
  btn.innerHTML = renderProviderTriggerHtml(active);
  menu.innerHTML = renderProviderMenuHtml(providers, active.id);
  btn.classList.toggle('open', providerMenuOpen);
  menu.classList.toggle('hidden', !providerMenuOpen);
  if (providerMenuOpen) {
    positionProviderMenu(btn, menu);
  }
}

function syncTierSummaryText(): void {
  const el = document.getElementById('tierSummaryLine');
  if (!el) return;
  const { text, hasTier } = formatTierSummaryText(store.pricingDraft.tiers);
  el.textContent = text;
  el.classList.toggle('has-tier', hasTier);
}

function syncTierEditorUi(): void {
  const editor = document.getElementById('tierEditor');
  const toggleBtn = document.getElementById('toggleTierEditBtn');
  if (toggleBtn) {
    toggleBtn.textContent = store.tierEditorOpen ? '收起阶梯' : '编辑阶梯';
  }
  if (!editor) return;
  editor.classList.toggle('hidden', !store.tierEditorOpen);
  if (store.tierEditorOpen) {
    editor.innerHTML = renderTierEditorHtml(store.pricingDraft.tiers);
  }
}

function syncLocalOverridesUi(snap: Snapshot | null): void {
  const overrides = snap?.localOverrides || [];
  const curKey = store.pricingDraft.modelKey.trim().toLowerCase();
  const hasCurOverride = Boolean(curKey && overrides.some((ov) => ov.modelKey.toLowerCase() === curKey));

  document.getElementById('deleteOverrideBtn')?.classList.toggle('hidden', !hasCurOverride);
  document.getElementById('resetFxBtn')?.classList.toggle('hidden', snap?.rateSource !== 'custom');

  const wrap = document.getElementById('localOverridesWrap');
  if (!wrap) return;
  if (overrides.length === 0) {
    wrap.classList.add('hidden');
    if (lastOverridesHtml !== '') {
      wrap.innerHTML = '';
      lastOverridesHtml = '';
    }
    return;
  }
  wrap.classList.remove('hidden');
  const nextOvHtml = renderLocalOverridesHtml(overrides, store.pricingDraft.modelKey);
  if (nextOvHtml !== lastOverridesHtml) {
    wrap.innerHTML = nextOvHtml;
    lastOverridesHtml = nextOvHtml;
  }
}

function syncPricingInputsFromDraft(): void {
  const { pricingDraft } = store;
  const pairs: Array<[string, string]> = [
    ['pModelKey', pricingDraft.modelKey],
    ['pIn', pricingDraft.inputPerM],
    ['pCache', pricingDraft.cacheReadPerM],
    ['pOut', pricingDraft.outputPerM],
    ['pCtxK', pricingDraft.ctxK],
    ['pRate', pricingDraft.usdToCny],
  ];
  for (const [id, val] of pairs) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el && el.value !== val) el.value = val;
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
    const hasRealModel = Boolean(snap?.model && snap.model !== 'unknown');
    if (store.pricingDraft.dirty) {
      tabSettingsBadge.textContent = '未保存';
      tabSettingsBadge.className = 'tab-badge warn';
    } else if (hasRealModel && snap?.activePricing?.source === 'default') {
      tabSettingsBadge.textContent = '默认价';
      tabSettingsBadge.className = 'tab-badge warn';
    } else {
      tabSettingsBadge.textContent = '';
      tabSettingsBadge.className = 'tab-badge hidden';
    }
  }
}

function syncDraftUi(): void {
  const { dirty, pinnedDraft, errorMsg } = store.pricingDraft;
  document.getElementById('draftBadge')?.classList.toggle('hidden', !dirty);
  const revertBtn = document.getElementById('revertPricingBtn') as HTMLButtonElement | null;
  if (revertBtn) revertBtn.disabled = !dirty && !pinnedDraft;
  const errEl = document.getElementById('pricingError');
  if (errEl) {
    errEl.textContent = errorMsg;
    errEl.classList.toggle('hidden', !errorMsg);
  }
  syncLocalOverridesUi(store.latestSnap);
  syncNavBadges(store.latestSnap);
}

function updatePricingStatusText(snap: Snapshot | null): void {
  const statusEl = document.getElementById('pricingStatus');
  if (statusEl) {
    statusEl.textContent = formatPricingStatusText(store.pricingDraft.statusMsg, snap);
  }
}

function syncPricingDrawerFromStore(snap: Snapshot | null): void {
  syncPricingInputsFromDraft();
  const rateLabel = document.getElementById('pRateLabel');
  if (rateLabel && snap) {
    rateLabel.textContent = `汇率(${rateSourceLabel(snap.rateSource)})`;
  }
  const modelInfo = document.getElementById('drawerModelInfo');
  if (modelInfo && snap) {
    modelInfo.innerHTML = renderDrawerModelInfoHtml(snap);
  }
  const sessModelsWrap = document.getElementById('sessionModelsWrap');
  if (sessModelsWrap) {
    const nextSmHtml = snap ? renderSessionModelsHtml(snap, store.pricingDraft.modelKey) : '';
    sessModelsWrap.classList.toggle('hidden', nextSmHtml === '');
    if (nextSmHtml !== lastSessionModelsHtml) {
      sessModelsWrap.innerHTML = nextSmHtml;
      lastSessionModelsHtml = nextSmHtml;
    }
  }
  syncTierSummaryText();
  syncTierEditorUi();
  syncProviderSelectUi();
  updatePricingStatusText(snap);
  syncDraftUi();
}

function populatePricingDrawer(snap: Snapshot | null): void {
  if (!snap) return;
  store.populatePricingDraft(snap);
  syncPricingDrawerFromStore(snap);
}

function syncSettingsLayoutUi(): void {
  const { uiPrefs } = store;
  document.querySelectorAll<HTMLButtonElement>('[data-preset]').forEach((btn) => {
    const pid = btn.getAttribute('data-preset');
    btn.classList.toggle('active', uiPrefs.preset === pid);
  });
  document.getElementById('presetCustomTag')?.classList.toggle('hidden', uiPrefs.preset !== 'custom');

  const list = document.getElementById('moduleOrderList');
  if (list) list.innerHTML = renderModuleOrderListHtml(store);

  const setCb = (id: string, val: boolean): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) el.checked = val;
  };
  setCb('optPriceSub', uiPrefs.showPriceSub);
  setCb('optTokenSplit', uiPrefs.showTokenSplit);
  setCb('optFullCols', uiPrefs.recordCols === 'full');
  setCb('optCardBorder', uiPrefs.cardStyle === 'cards');
  setCb('optIncludeSubagents', uiPrefs.includeSubagents);
  setCb('optLockSidePaneConv', uiPrefs.lockSidePaneConv);

  const intervalInput = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (intervalInput && document.activeElement !== intervalInput) {
    intervalInput.value = fmtIntervalSec(store.refreshIntervalMs);
  }

  document.getElementById('pageSizeAutoBtn')?.classList.toggle('active', uiPrefs.pageSize === 0);
  const psInput = document.getElementById('pageSizeInput') as HTMLInputElement | null;
  if (psInput && document.activeElement !== psInput) {
    psInput.value = uiPrefs.pageSize > 0 ? String(uiPrefs.pageSize) : '';
    psInput.placeholder = '自动';
  }

  const dailyBudgetInput = document.getElementById('dailyBudgetInput') as HTMLInputElement | null;
  if (dailyBudgetInput && document.activeElement !== dailyBudgetInput) {
    dailyBudgetInput.value = uiPrefs.dailyBudgetCny > 0 ? String(uiPrefs.dailyBudgetCny) : '';
  }
  const turnBudgetInput = document.getElementById('turnBudgetInput') as HTMLInputElement | null;
  if (turnBudgetInput && document.activeElement !== turnBudgetInput) {
    turnBudgetInput.value = uiPrefs.turnBudgetCny > 0 ? String(uiPrefs.turnBudgetCny) : '';
  }

  const diagCard = document.getElementById('diagCard');
  if (diagCard) {
    const nextDiag = renderDiagCardHtml(store.latestSnap);
    if (nextDiag !== lastDiagHtml) {
      diagCard.innerHTML = nextDiag;
      lastDiagHtml = nextDiag;
    }
  }
}

function syncToolbar(snap: Snapshot | null): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select && snap && document.activeElement !== select) {
    const convs = snap.conversations || [];
    const autoLabel =
      !store.selectedConvId && snap.title ? `自动跟随：${snap.title}` : '自动跟随最近交互会话';
    const sig = `${autoLabel}|${store.selectedConvId}|${convs.map((c) => `${c.id}:${c.isRunning ? 1 : 0}:${c.title}`).join('|')}`;
    if (sig !== store.lastConvSig) {
      store.lastConvSig = sig;
      select.innerHTML = [
        `<option value="" ${store.selectedConvId === '' ? 'selected' : ''}>${esc(autoLabel)}</option>`,
        ...convs.map(
          (c) =>
            `<option value="${esc(c.id)}" ${store.selectedConvId === c.id ? 'selected' : ''}>${c.isRunning ? '● ' : ''}${esc(c.title)}</option>`,
        ),
      ].join('');
      select.value = store.selectedConvId;
    }
  }
  document.getElementById('unlockConvBtn')?.classList.toggle('hidden', !store.selectedConvId);

  const navTabs = document.querySelector('.nav-tabs');
  navTabs?.classList.toggle('wide-mode', store.isWideLayout);
  const tabDetailEl = document.getElementById('tabDetail');
  if (tabDetailEl) tabDetailEl.classList.toggle('hidden', store.isWideLayout);
  const tabLiveEl = document.getElementById('tabLive');
  if (tabLiveEl) tabLiveEl.textContent = store.isWideLayout ? '看板' : '实时';

  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) {
    autoBtn.className = `icon-btn${store.autoRefresh ? ' active' : ''}`;
    autoBtn.setAttribute('aria-pressed', store.autoRefresh ? 'true' : 'false');
    autoBtn.innerHTML = `<i class="status-dot"></i><span>${store.autoRefresh ? '自动' : '暂停'}</span>`;
  }

  const tabMap: Record<MainTab, string> = {
    live: 'tabLive',
    detail: 'tabDetail',
    settings: 'tabSettings',
  };
  (Object.keys(tabMap) as MainTab[]).forEach((t) => {
    const el = document.getElementById(tabMap[t]);
    if (!el) return;
    const isAct = store.activeTab === t;
    el.classList.toggle('active', isAct);
    el.setAttribute('aria-selected', isAct ? 'true' : 'false');
    el.tabIndex = isAct ? 0 : -1;
  });
  syncNavBadges(snap);

  document.getElementById('content')?.classList.toggle('hidden', store.activeTab === 'settings');
  const settingsEl = document.getElementById('settingsView');
  if (settingsEl) {
    settingsEl.classList.toggle('hidden', store.activeTab !== 'settings');
    if (store.activeTab === 'settings') {
      syncSettingsLayoutUi();
      if (
        !store.pricingDraft.dirty &&
        !store.pricingDraft.pinnedDraft &&
        !store.pricingDraft.providerMenuOpen &&
        !store.tierEditorOpen &&
        !document.activeElement?.closest('#pricingCard') &&
        snap
      ) {
        populatePricingDrawer(snap);
      } else {
        updatePricingStatusText(snap);
        syncDraftUi();
      }
    }
  }
}

function switchMainTab(tab: MainTab): void {
  if (!store.setMainTab(tab)) return;
  closeProviderMenu();
  hideTip();
  if (tab === 'settings' && !store.pricingDraft.dirty) {
    populatePricingDrawer(store.latestSnap);
  }
  syncToolbar(store.latestSnap);
  render(store.latestSnap);
  if (tab === 'detail' && store.latestSnap?.recentStepsTruncated) {
    void fetchSnapshot(true);
  }
}

function applyPreset(pid: 'minimal' | 'balanced' | 'full'): void {
  store.applyPreset(pid);
  syncSettingsLayoutUi();
  render(store.latestSnap);
  persistUiPreferences();
}

function isSessionBoundSurface(): boolean {
  const caps = app.getHostCapabilities();
  return Boolean(caps && ('message' in caps || 'updateModelContext' in caps));
}

function render(snap: Snapshot | null): void {
  const { pollingChanged } = store.onSnapshot(snap, isSessionBoundSurface());
  if (pollingChanged) {
    setupPolling();
  }

  ensureShell();
  syncToolbar(snap);

  if (store.activeTab === 'settings') {
    syncLiveTimerUi();
    return;
  }

  if (document.activeElement && document.activeElement.id === 'pageJumpInput') {
    return;
  }

  const content = document.getElementById('content');
  if (!content) return;

  const nextClass = store.uiPrefs.cardStyle === 'cards' ? 'theme-cards' : 'theme-seamless';
  if (nextClass !== lastContentClass) {
    content.className = nextClass;
    lastContentClass = nextClass;
  }

  let nextHtml: string;
  if (!snap) {
    nextHtml = `<div class="empty">正在加载用量数据…</div>`;
  } else if (snap.empty) {
    nextHtml = `<div class="empty">暂无会话日志</div>`;
  } else {
    nextHtml = renderMainContentHtml(snap, store);
  }

  const nextSig = nextHtml
    .replace(/(<span class="time-text[^>]*>)[^<]*(<\/span>)/, '$1$2')
    .replace(/(<span id="liveTimer">)[^<]*(<\/span>)/, '$1$2');
  const domChanged = nextSig !== lastContentSig;
  if (domChanged && pointerDownInContent) {
    deferredSnap = snap;
    return;
  }
  deferredSnap = null;
  if (domChanged) {
    content.innerHTML = nextHtml;
    lastContentSig = nextSig;
  } else if (snap && !snap.empty) {
    if (snap.updatedAt) {
      const timeEl = content.querySelector('.time-text');
      if (timeEl) {
        timeEl.textContent = new Date(snap.updatedAt).toLocaleTimeString([], {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
      }
    }
    if (store.liveTimerActive) {
      refreshLiveTimerText();
    }
  }

  if (!snap || snap.empty) {
    syncLiveTimerUi();
    return;
  }

  syncLiveTimerUi();

  if (store.activeTipKey) {
    const tipEl = document.getElementById('hoverTip');
    if (tipEl && !tipEl.classList.contains('hidden')) {
      const nextTipHtml = renderTipHtml(store.activeTipKey, snap, store);
      if (nextTipHtml) {
        tipEl.innerHTML = nextTipHtml;
        if (domChanged) {
          const targetEl = document.querySelector(`[data-tip="${CSS.escape(store.activeTipKey)}"]`) as HTMLElement | null;
          if (targetEl) positionTip(targetEl, tipEl);
        }
      } else {
        hideTip();
      }
    }
  }

  if (domChanged) {
    window.requestAnimationFrame(recalcHostPageSize);
  }
  if (snap.recentStepsTruncated && store.needsFullSteps(snap) && !inFlight && !lastReqWasFull) {
    void fetchSnapshot(true);
  }
}

function ensureShell(): void {
  if (shellMounted) return;
  const root = document.getElementById('app');
  if (!root) return;
  root.innerHTML = renderShellHtml(store.refreshIntervalMs);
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
    const target = e.target as HTMLElement | null;
    if (target?.closest('#content')) {
      pointerDownInContent = true;
      if (pointerDownReleaseTimer !== null) window.clearTimeout(pointerDownReleaseTimer);
      pointerDownReleaseTimer = window.setTimeout(releasePointerGuard, 600);
    }
    if (store.pricingDraft.providerMenuOpen) {
      if (!target?.closest('#providerSelectBox')) closeProviderMenu();
    }
  });
  addManagedListener(window, 'pointerup', releasePointerGuard);
  addManagedListener(window, 'pointercancel', releasePointerGuard);
  addManagedListener(window, 'blur', releasePointerGuard);

  addManagedListener(
    window,
    'scroll',
    (e) => {
      hideTip();
      if (store.pricingDraft.providerMenuOpen) {
        const provMenu = document.getElementById('pProviderMenu');
        const target = e.target as Node | null;
        if (provMenu && target && (target === provMenu || provMenu.contains(target))) return;
        closeProviderMenu();
      }
    },
    true,
  );
  addManagedListener(window, 'resize', () => {
    hideTip();
    if (store.pricingDraft.providerMenuOpen) {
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

    const switchEl = (e.target as HTMLElement | null)?.closest('[data-switch-conv]') as HTMLElement | null;
    if (switchEl) {
      const targetCid = switchEl.getAttribute('data-switch-conv') || '';
      if (targetCid) {
        const isSubagentJump = switchEl.getAttribute('data-switch-subagent') === '1';
        hideTip();
        markConvChanged();
        store.selectConversation(targetCid);
        if (isSubagentJump) {
          store.detailTab = 'steps';
          if (!store.isWideLayout) {
            switchMainTab('detail');
          } else {
            switchMainTab('live');
            render(store.latestSnap);
          }
          syncToolbar(store.latestSnap);
          void fetchSnapshot(true, true);
        } else {
          switchMainTab('live');
          syncToolbar(store.latestSnap);
          void fetchSnapshot(false, true);
        }
      }
      return;
    }

    const rangeEl = (e.target as HTMLElement | null)?.closest('[data-stats-range]') as HTMLElement | null;
    if (rangeEl) {
      const nextRange = rangeEl.getAttribute('data-stats-range') as StatsRange | null;
      if (nextRange && store.setStatsRange(nextRange)) {
        hideTip();
        render(store.latestSnap);
        void fetchSnapshot(false, true);
      }
      return;
    }

    const actionEl = (e.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-action');
    if (action === 'tab-steps') {
      store.detailTab = 'steps';
      render(store.latestSnap);
      if (store.latestSnap?.recentStepsTruncated) void fetchSnapshot(true, true);
    } else if (action === 'tab-models') {
      store.detailTab = 'models';
      render(store.latestSnap);
    } else if (action === 'tab-today') {
      store.detailTab = 'today';
      render(store.latestSnap);
    } else if (action === 'retry-poll') {
      void fetchSnapshot(false, true);
    } else if (action === 'export-md') {
      if (store.latestSnap && !store.latestSnap.empty) {
        const origLabel = actionEl.textContent || '';
        void copyTextToClipboard(buildMarkdownSummary(store.latestSnap)).then((ok) => {
          actionEl.textContent = ok ? '已复制' : '失败';
          window.setTimeout(() => {
            if (actionEl.isConnected) actionEl.textContent = origLabel;
          }, 1400);
        });
      }
    } else if (action === 'export-csv') {
      if (store.latestSnap && !store.latestSnap.empty) {
        const origLabel = actionEl.textContent || '';
        void (async () => {
          if (store.latestSnap?.recentStepsTruncated) {
            actionEl.textContent = '加载中…';
            await fetchSnapshot(true, true);
          }
          if (!store.latestSnap || store.latestSnap.empty) return;
          const payload = buildStepsCsv(store.latestSnap, store.onlyCurrentTurn);
          const count = Math.max(0, payload.split('\n').length - 1);
          const ok = await copyTextToClipboard(payload);
          actionEl.textContent = ok ? `已复制 ${count} 条` : '失败';
          window.setTimeout(() => {
            if (actionEl.isConnected) actionEl.textContent = origLabel;
          }, 1600);
        })();
      }
    } else if (action === 'toggle-only-turn') {
      const { needsFullFetch } = store.toggleOnlyCurrentTurn();
      if (needsFullFetch) void fetchSnapshot(true, true);
      render(store.latestSnap);
    } else if (action === 'page-prev') {
      if (store.recordsPage > 1) {
        store.setPage(store.recordsPage - 1);
        render(store.latestSnap);
      }
    } else if (action === 'page-next') {
      const { needsFullFetch } = store.setPage(store.recordsPage + 1);
      if (needsFullFetch) void fetchSnapshot(true, true);
      render(store.latestSnap);
    } else if (action === 'goto-detail') {
      store.detailTab = 'steps';
      if (store.isWideLayout) render(store.latestSnap);
      else switchMainTab('detail');
    } else if (action === 'goto-models') {
      store.detailTab = 'models';
      if (store.isWideLayout) render(store.latestSnap);
      else switchMainTab('detail');
    } else if (action === 'goto-today') {
      store.detailTab = 'today';
      if (store.isWideLayout) render(store.latestSnap);
      else switchMainTab('detail');
    } else if (action === 'goto-pricing') {
      switchMainTab('settings');
      window.requestAnimationFrame(() => {
        document.getElementById('pricingCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        document.getElementById('pModelKey')?.focus();
      });
    } else if (action === 'goto-settings') {
      switchMainTab('settings');
    } else if (action === 'restore-balanced') {
      applyPreset('balanced');
    }
  });

  const applyPageJump = (input: HTMLInputElement): void => {
    const raw = parseInt(input.value, 10);
    let needsFullFetch = false;
    if (Number.isFinite(raw)) {
      needsFullFetch = store.setPage(raw).needsFullFetch;
    }
    input.blur();
    if (needsFullFetch) void fetchSnapshot(true);
    render(store.latestSnap);
  };
  root.addEventListener('change', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && target.id === 'pageJumpInput') {
      applyPageJump(target as HTMLInputElement);
    }
  });
  root.addEventListener('keydown', (e) => {
    const ke = e as KeyboardEvent;
    if (ke.key === 'Escape' && store.pricingDraft.providerMenuOpen) {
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
      const order: MainTab[] = store.isWideLayout ? ['live', 'settings'] : ['live', 'detail', 'settings'];
      const curIdx = Math.max(0, order.indexOf(store.activeTab));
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

function applyRefreshInterval(rawVal: string): void {
  const nextMs = store.setRefreshInterval(rawVal);
  const inputEl = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (inputEl) inputEl.value = fmtIntervalSec(nextMs);
  setupPolling();
  void app.callServerTool({
    name: 'set_refresh_interval',
    arguments: { refreshIntervalMs: nextMs },
  });
}

function bindControls(): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select) {
    select.onchange = () => {
      markConvChanged();
      store.selectConversation(select.value);
      syncToolbar(store.latestSnap);
      void fetchSnapshot(false, true);
    };
  }

  const unlockBtn = document.getElementById('unlockConvBtn');
  if (unlockBtn) {
    unlockBtn.onclick = () => {
      markConvChanged();
      store.selectConversation('');
      syncToolbar(store.latestSnap);
      void fetchSnapshot(false, true);
    };
  }

  const autoBtn = document.getElementById('autoBtn');
  if (autoBtn) {
    autoBtn.onclick = () => {
      store.toggleAutoRefresh();
      setupPolling();
      render(store.latestSnap);
    };
  }
  const refreshBtn = document.getElementById('refreshBtn');
  if (refreshBtn) {
    refreshBtn.onclick = () => {
      void fetchSnapshot(false, true);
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
        if (store.moveModule(mod as ModuleId, Number(dirStr))) {
          syncSettingsLayoutUi();
          persistUiPreferences();
        }
      }
    });

    settingsEl.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement | null;
      if (!target) return;
      const modVis = target.getAttribute('data-mod-vis') as ModuleId | null;
      if (modVis && store.toggleModuleVisible(modVis, target.checked)) {
        syncSettingsLayoutUi();
        persistUiPreferences();
      }
    });
  }

  const bindDensity = (
    id: string,
    key: 'showPriceSub' | 'showTokenSplit' | 'recordCols' | 'cardStyle',
  ): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) {
      el.onchange = () => {
        store.setDensityOption(key, el.checked);
        syncSettingsLayoutUi();
        persistUiPreferences();
      };
    }
  };
  bindDensity('optPriceSub', 'showPriceSub');
  bindDensity('optTokenSplit', 'showTokenSplit');
  bindDensity('optFullCols', 'recordCols');
  bindDensity('optCardBorder', 'cardStyle');

  const optIncludeSub = document.getElementById('optIncludeSubagents') as HTMLInputElement | null;
  if (optIncludeSub) {
    optIncludeSub.onchange = () => {
      store.setIncludeSubagents(optIncludeSub.checked);
      syncSettingsLayoutUi();
      persistUiPreferences();
      void fetchSnapshot(false, true);
    };
  }

  const optLockSide = document.getElementById('optLockSidePaneConv') as HTMLInputElement | null;
  if (optLockSide) {
    optLockSide.onchange = () => {
      store.setLockSidePaneConv(optLockSide.checked);
      syncSettingsLayoutUi();
      persistUiPreferences();
      void fetchSnapshot(false, true);
    };
  }

  const bindBudget = (id: string, key: 'dailyBudgetCny' | 'turnBudgetCny'): void => {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (!el) return;
    el.onchange = () => {
      const saved = store.setBudgetPref(key, el.value);
      el.value = saved > 0 ? String(saved) : '';
      persistUiPreferences();
      render(store.latestSnap);
    };
    el.onkeydown = (e) => {
      if (e.key === 'Enter') el.blur();
    };
  };
  bindBudget('dailyBudgetInput', 'dailyBudgetCny');
  bindBudget('turnBudgetInput', 'turnBudgetCny');

  const resetFxBtn = document.getElementById('resetFxBtn') as HTMLButtonElement | null;
  if (resetFxBtn) {
    resetFxBtn.onclick = async () => {
      resetFxBtn.disabled = true;
      store.pricingDraft.statusMsg = '正在恢复自动实时汇率…';
      updatePricingStatusText(store.latestSnap);
      try {
        await app.callServerTool({
          name: 'reset_model_pricing',
          arguments: { resetCustomRate: true },
        });
        store.pricingDraft.dirty = false;
        store.pricingDraft.statusMsg = '已恢复每 24h 自动实时汇率';
        await fetchSnapshot();
        populatePricingDrawer(store.latestSnap);
      } catch (err) {
        store.pricingDraft.errorMsg = `恢复失败：${err instanceof Error ? err.message : String(err || '')}`;
        syncDraftUi();
      } finally {
        resetFxBtn.disabled = false;
      }
    };
  }

  const toggleTierEditBtn = document.getElementById('toggleTierEditBtn');
  if (toggleTierEditBtn) {
    toggleTierEditBtn.onclick = () => {
      store.tierEditorOpen = !store.tierEditorOpen;
      syncTierEditorUi();
    };
  }

  const tierEditor = document.getElementById('tierEditor');
  if (tierEditor) {
    tierEditor.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-tier-add]')) {
        store.addDraftTier();
        syncTierSummaryText();
        syncTierEditorUi();
        syncDraftUi();
        return;
      }
      const delBtn = target?.closest('[data-tier-del]') as HTMLElement | null;
      if (delBtn) {
        const idx = Number(delBtn.getAttribute('data-tier-del'));
        store.removeDraftTier(idx);
        syncTierSummaryText();
        syncTierEditorUi();
        syncDraftUi();
      }
    });
    tierEditor.addEventListener('input', (e) => {
      const input = e.target as HTMLInputElement | null;
      if (!input) return;
      const field = input.getAttribute('data-tier-field') as
        | 'thresholdK'
        | 'inputPerM'
        | 'cacheReadPerM'
        | 'outputPerM'
        | null;
      const idx = Number(input.getAttribute('data-tier-idx'));
      if (field && Number.isFinite(idx)) {
        store.updateDraftTier(idx, field, input.value);
        syncTierSummaryText();
        syncDraftUi();
      }
    });
  }

  const handleDeleteOverride = async (targetKey: string): Promise<void> => {
    const cleanKey = targetKey.trim();
    if (!cleanKey) return;
    store.pricingDraft.statusMsg = `正在删除本地覆盖 ${cleanKey}…`;
    updatePricingStatusText(store.latestSnap);
    try {
      await app.callServerTool({
        name: 'reset_model_pricing',
        arguments: { modelKey: cleanKey },
      });
      store.pricingDraft.dirty = false;
      store.pricingDraft.statusMsg = `已删除 ${cleanKey} 本地覆盖，恢复使用在线/内置价`;
      await fetchSnapshot();
      populatePricingDrawer(store.latestSnap);
    } catch (err) {
      store.pricingDraft.errorMsg = `删除失败：${err instanceof Error ? err.message : String(err || '')}`;
      syncDraftUi();
    }
  };

  const deleteOverrideBtn = document.getElementById('deleteOverrideBtn');
  if (deleteOverrideBtn) {
    deleteOverrideBtn.onclick = () => {
      void handleDeleteOverride(store.pricingDraft.modelKey);
    };
  }

  const sessModelsWrap = document.getElementById('sessionModelsWrap');
  if (sessModelsWrap) {
    sessModelsWrap.addEventListener('click', (e) => {
      const chip = (e.target as HTMLElement | null)?.closest('[data-sess-model]') as HTMLElement | null;
      if (!chip) return;
      const modelName = chip.getAttribute('data-sess-model') || '';
      if (modelName) {
        store.loadModelIntoDraft(modelName, store.latestSnap);
        syncPricingDrawerFromStore(store.latestSnap);
      }
    });
  }

  const localOverridesWrap = document.getElementById('localOverridesWrap');
  if (localOverridesWrap) {
    localOverridesWrap.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      const delEl = target?.closest('[data-ov-del]') as HTMLElement | null;
      if (delEl) {
        const k = delEl.getAttribute('data-ov-del') || '';
        void handleDeleteOverride(k);
        return;
      }
      const editEl = target?.closest('[data-ov-edit]') as HTMLElement | null;
      if (editEl) {
        const k = editEl.getAttribute('data-ov-edit') || '';
        const row = (store.latestSnap?.localOverrides || []).find((ov) => ov.modelKey === k);
        if (row) {
          store.loadOverrideIntoDraft(row);
          syncPricingDrawerFromStore(store.latestSnap);
        }
      }
    });
  }

  const intervalInput = document.getElementById('intervalInput') as HTMLInputElement | null;
  if (intervalInput) {
    intervalInput.onchange = () => applyRefreshInterval(intervalInput.value);
    intervalInput.onkeydown = (e) => {
      if (e.key === 'Enter') intervalInput.blur();
    };
  }

  const applyPageSizePref = (nextVal: number): void => {
    const { needsFullFetch } = store.setPageSizePref(nextVal);
    syncSettingsLayoutUi();
    persistUiPreferences();
    if (needsFullFetch) void fetchSnapshot(true);
  };
  const psAutoBtn = document.getElementById('pageSizeAutoBtn');
  if (psAutoBtn) psAutoBtn.onclick = () => applyPageSizePref(0);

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
      store.populatePricingDraft(store.latestSnap);
      store.pricingDraft.statusMsg = '已撤销草稿，还原为当前已保存配置';
      syncPricingDrawerFromStore(store.latestSnap);
    };
  }

  const provBtn = document.getElementById('pProviderBtn');
  const provMenu = document.getElementById('pProviderMenu');
  if (provBtn && provMenu) {
    provBtn.onclick = () => {
      if (store.pricingDraft.providers.length === 0) return;
      store.pricingDraft.providerMenuOpen = !store.pricingDraft.providerMenuOpen;
      syncProviderSelectUi();
    };
    provMenu.onclick = (e) => {
      const optBtn = (e.target as HTMLElement | null)?.closest('[data-prov-id]') as HTMLElement | null;
      if (!optBtn) return;
      const pid = optBtn.getAttribute('data-prov-id') || '';
      const opt = store.applyProviderOption(pid);
      closeProviderMenu();
      if (opt) {
        syncPricingInputsFromDraft();
        syncTierSummaryText();
        syncTierEditorUi();
        syncProviderSelectUi();
        const tierDesc =
          opt.tiers && opt.tiers.length > 0
            ? `（含分段 ${opt.tiers.map((t) => `>${fmtTok(t.threshold)}`).join('/')}）`
            : '';
        store.pricingDraft.statusMsg = `已选择供应商 ${opt.label}${opt.isOfficial ? ' [官方]' : ''}${tierDesc}。点「保存并重算」覆盖生效`;
        updatePricingStatusText(store.latestSnap);
        syncDraftUi();
      }
    };
  }

  const draftFields: Array<[string, 'modelKey' | 'inputPerM' | 'cacheReadPerM' | 'outputPerM' | 'ctxK' | 'usdToCny']> = [
    ['pModelKey', 'modelKey'],
    ['pIn', 'inputPerM'],
    ['pCache', 'cacheReadPerM'],
    ['pOut', 'outputPerM'],
    ['pCtxK', 'ctxK'],
    ['pRate', 'usdToCny'],
  ];
  for (const [id, field] of draftFields) {
    const el = document.getElementById(id) as HTMLInputElement | null;
    if (el) {
      el.addEventListener('input', () => {
        store.updatePricingDraftField(field, el.value);
        syncDraftUi();
      });
    }
  }

  const savePricingBtn = document.getElementById('savePricingBtn') as HTMLButtonElement | null;
  if (savePricingBtn) {
    savePricingBtn.onclick = async () => {
      const validated = store.validateAndBuildSavePricingPayload();
      if (!validated.ok) {
        syncDraftUi();
        return;
      }

      savePricingBtn.disabled = true;
      store.pricingDraft.statusMsg = '正在保存…';
      updatePricingStatusText(store.latestSnap);
      try {
        await app.callServerTool({
          name: 'save_model_pricing',
          arguments: validated.payload as unknown as Record<string, unknown>,
        });
        store.pricingDraft.dirty = false;
        store.pricingDraft.syncedDraftRate = null;
        store.pricingDraft.statusMsg = `已保存 ${validated.payload.modelKey || '汇率'}，费用已按最新规则重算`;
        await fetchSnapshot();
        populatePricingDrawer(store.latestSnap);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        store.pricingDraft.errorMsg = `保存失败：${msg || '请检查输入或稍后重试'}`;
        store.pricingDraft.statusMsg = '';
        updatePricingStatusText(store.latestSnap);
        syncDraftUi();
      } finally {
        savePricingBtn.disabled = false;
      }
    };
  }

  const syncOnlineBtn = document.getElementById('syncOnlineBtn') as HTMLButtonElement | null;
  if (syncOnlineBtn) {
    syncOnlineBtn.onclick = async () => {
      if (store.pricingDraft.syncingOnline) return;
      store.pricingDraft.syncingOnline = true;
      syncOnlineBtn.disabled = true;
      store.pricingDraft.errorMsg = '';
      const queryKey = store.pricingDraft.modelKey.trim() || store.latestSnap?.model || '';
      store.pricingDraft.statusMsg = `正在同步在线公开价与实时汇率（查询 ${queryKey || '当前模型'}）…`;
      updatePricingStatusText(store.latestSnap);
      try {
        const res = await app.callServerTool({
          name: 'sync_online_pricing',
          arguments: { modelKey: queryKey },
        });
        const sc = (res?.structuredContent || {}) as OnlineSyncResultPayload;
        store.applyOnlineSyncResult(sc, queryKey);
        syncPricingDrawerFromStore(store.latestSnap);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err || '');
        store.pricingDraft.errorMsg =
          msg.includes('Unknown tool') || msg.includes('not found')
            ? '服务端需要刷新，请在 MCP Servers 重载后重试'
            : `同步失败：${msg || '网络不可用，保留当前本地配置'}`;
        store.pricingDraft.statusMsg = '';
        updatePricingStatusText(store.latestSnap);
        syncDraftUi();
      } finally {
        store.pricingDraft.syncingOnline = false;
        syncOnlineBtn.disabled = false;
      }
    };
  }
}

function resolveFetchWaiters(): void {
  while (fetchWaiters.length > 0) {
    fetchWaiters.shift()?.();
  }
}

async function fetchSnapshot(forceFull = false, queueIfBusy = false): Promise<void> {
  if (inFlight) {
    if (forceFull) pendingFullSteps = true;
    if (queueIfBusy) pendingRefresh = true;
    return await new Promise<void>((resolve) => {
      fetchWaiters.push(resolve);
    });
  }
  inFlight = true;
  const reqEpoch = convChangeEpoch;
  try {
    const args: Record<string, unknown> = {};
    if (store.selectedConvId) args.conversationId = store.selectedConvId;
    const wantFull = forceFull || store.needsFullSteps(store.latestSnap);
    if (wantFull) args.fullSteps = true;
    if (store.statsRange !== 'today') args.statsRange = store.statsRange;
    lastReqWasFull = wantFull;
    const res = await app.callServerTool({
      name: 'get_telemetry_snapshot',
      arguments: args,
    });
    if (res && res.structuredContent) {
      store.recordPollSuccess();
      if (reqEpoch === convChangeEpoch) {
        render(res.structuredContent as Snapshot);
      }
    }
  } catch {
    if (reqEpoch === convChangeEpoch && store.recordPollError() && store.latestSnap) {
      render(store.latestSnap);
    }
  } finally {
    inFlight = false;
    if (pendingFullSteps) {
      pendingFullSteps = false;
      pendingRefresh = false;
      await fetchSnapshot(true);
    } else if (pendingRefresh) {
      pendingRefresh = false;
      await fetchSnapshot(false);
    } else {
      resolveFetchWaiters();
    }
  }
}

function stopPolling(): void {
  if (pollTimer !== null) {
    window.clearInterval(pollTimer);
    pollTimer = null;
  }
}

function setupPolling(): void {
  stopPolling();
  if (store.autoRefresh) {
    pollTimer = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      void fetchSnapshot();
    }, store.refreshIntervalMs);
  }
}

function refreshOnActivate(): void {
  if (!store.autoRefresh || !store.latestSnap) return;
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastFocusRefreshAt < 350) return;
  lastFocusRefreshAt = now;
  void fetchSnapshot(false, true);
}

function refreshOnHover(): void {
  if (!store.autoRefresh || !store.latestSnap) return;
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastHoverRefreshAt < 800) return;
  lastHoverRefreshAt = now;
  void fetchSnapshot(false, true);
}

app.ontoolinput = (input) => {
  const cid = typeof input.arguments?.conversationId === 'string' ? input.arguments.conversationId.trim() : '';
  if (cid) {
    markConvChanged();
    store.selectConversation(cid, true);
  }
};

app.ontoolresult = (result) => {
  if (result && result.structuredContent) {
    lastReqWasFull = false;
    render(result.structuredContent as Snapshot);
  }
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyHostDims(ctx);
};

app.onteardown = () => {
  stopPolling();
  stopLiveTimer();
  if (pointerDownReleaseTimer !== null) {
    window.clearTimeout(pointerDownReleaseTimer);
    pointerDownReleaseTimer = null;
  }
  pointerDownInContent = false;
  deferredSnap = null;
  hideTip();
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop();
    fn?.();
  }
};

async function init(): Promise<void> {
  const wideMq = window.matchMedia('(min-width: 920px)');
  store.setWideLayout(wideMq.matches);
  const onWideChange = (e: MediaQueryListEvent): void => {
    if (store.setWideLayout(e.matches)) {
      lastContentSig = '';
      syncToolbar(store.latestSnap);
      render(store.latestSnap);
    }
  };
  wideMq.addEventListener('change', onWideChange);
  registerCleanup(() => wideMq.removeEventListener('change', onWideChange));

  render(null);
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyHostDims(ctx);
  setupPolling();
  addManagedListener(window, 'focus', refreshOnActivate);
  addManagedListener(document, 'visibilitychange', refreshOnActivate);
  addManagedListener(document.documentElement, 'pointerenter', refreshOnHover);
  const initTimer = window.setTimeout(() => {
    if (!store.latestSnap) void fetchSnapshot();
  }, 600);
  registerCleanup(() => window.clearTimeout(initTimer));
}

void init();
