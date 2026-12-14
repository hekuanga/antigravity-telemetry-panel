import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from './mcpLite.ts';
import {
  FALLBACK_TARGET_H,
  PRESET_DEFS,
  PanelStore,
  computePageRows,
  esc,
  fmtIntervalSec,
  fmtTok,
  rateSourceLabel,
} from './store.ts';
import type { MainTab, ModuleId, OnlineSyncResultPayload, Snapshot } from './store.ts';
import {
  formatPricingStatusText,
  formatTierSummaryText,
  renderDrawerModelInfoHtml,
  renderMainContentHtml,
  renderModuleOrderListHtml,
  renderProviderMenuHtml,
  renderProviderTriggerHtml,
  renderShellHtml,
  renderTipHtml,
} from './view.ts';

const app = new App({ name: 'telemetry-panel', version: '2.0.0' }, {});
const store = new PanelStore();

let pollTimer: number | null = null;
let liveTimer: number | null = null;
let lastFocusRefreshAt = 0;
let inFlight = false;
let pendingFullSteps = false;
let lastReqWasFull = false;
let shellMounted = false;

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

function syncLiveTimerUi(): void {
  if (!store.liveTimerActive) {
    stopLiveTimer();
    return;
  }
  if (liveTimer === null) {
    liveTimer = window.setInterval(() => {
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
    }, 100);
  }
}

function recalcHostPageSize(): void {
  if (store.activeTab === 'settings' || store.uiPrefs.pageSize > 0) return;
  if (store.activeTab === 'detail' && store.detailTab !== 'steps') return;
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
    isDetail: store.activeTab === 'detail',
  });

  if (store.updateDynamicRows(fit, store.activeTab === 'detail') && store.latestSnap) {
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
    if (el) el.value = val;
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
    if (store.pricingDraft.dirty) {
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

function syncDraftUi(): void {
  const { dirty, errorMsg } = store.pricingDraft;
  document.getElementById('draftBadge')?.classList.toggle('hidden', !dirty);
  const revertBtn = document.getElementById('revertPricingBtn') as HTMLButtonElement | null;
  if (revertBtn) revertBtn.disabled = !dirty;
  const errEl = document.getElementById('pricingError');
  if (errEl) {
    errEl.textContent = errorMsg;
    errEl.classList.toggle('hidden', !errorMsg);
  }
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
  syncTierSummaryText();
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
}

function syncToolbar(snap: Snapshot | null): void {
  const select = document.getElementById('convSelect') as HTMLSelectElement | null;
  if (select && snap && document.activeElement !== select) {
    const convs = snap.conversations || [];
    const autoLabel =
      !store.selectedConvId && snap.title ? `自动跟随：${snap.title}` : '自动跟随最近交互会话';
    const sig = `${autoLabel}|${store.selectedConvId}|${convs.map((c) => `${c.id}:${c.title}`).join('|')}`;
    if (sig !== store.lastConvSig) {
      store.lastConvSig = sig;
      select.innerHTML = [
        `<option value="" ${store.selectedConvId === '' ? 'selected' : ''}>${esc(autoLabel)}</option>`,
        ...convs.map(
          (c) => `<option value="${esc(c.id)}" ${store.selectedConvId === c.id ? 'selected' : ''}>${esc(c.title)}</option>`,
        ),
      ].join('');
      select.value = store.selectedConvId;
    }
  }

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
      if (!store.pricingDraft.dirty && !store.pricingDraft.providerMenuOpen && snap) {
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

  content.className = store.uiPrefs.cardStyle === 'cards' ? 'theme-cards' : 'theme-seamless';

  if (!snap) {
    content.innerHTML = `<div class="empty">正在加载用量数据…</div>`;
    return;
  }
  if (snap.empty) {
    content.innerHTML = `<div class="empty">暂无会话日志</div>`;
    return;
  }

  content.innerHTML = renderMainContentHtml(snap, store);
  syncLiveTimerUi();

  if (store.activeTipKey) {
    const tipEl = document.getElementById('hoverTip');
    if (tipEl && !tipEl.classList.contains('hidden')) {
      const nextHtml = renderTipHtml(store.activeTipKey, snap, store);
      if (nextHtml) tipEl.innerHTML = nextHtml;
      else hideTip();
    }
  }

  window.requestAnimationFrame(recalcHostPageSize);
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
    if (store.pricingDraft.providerMenuOpen) {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('#providerSelectBox')) closeProviderMenu();
    }
  });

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

    const actionEl = (e.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
    if (!actionEl) return;
    const action = actionEl.getAttribute('data-action');
    if (action === 'tab-steps') {
      store.detailTab = 'steps';
      render(store.latestSnap);
    } else if (action === 'tab-models') {
      store.detailTab = 'models';
      render(store.latestSnap);
    } else if (action === 'toggle-only-turn') {
      const { needsFullFetch } = store.toggleOnlyCurrentTurn();
      if (needsFullFetch) void fetchSnapshot(true);
      render(store.latestSnap);
    } else if (action === 'page-prev') {
      if (store.recordsPage > 1) {
        store.setPage(store.recordsPage - 1);
        render(store.latestSnap);
      }
    } else if (action === 'page-next') {
      const { needsFullFetch } = store.setPage(store.recordsPage + 1);
      if (needsFullFetch) void fetchSnapshot(true);
      render(store.latestSnap);
    } else if (action === 'goto-detail') {
      store.detailTab = 'steps';
      switchMainTab('detail');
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
      const order: MainTab[] = ['live', 'detail', 'settings'];
      const curIdx = order.indexOf(store.activeTab);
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
      store.selectConversation(select.value);
      void fetchSnapshot();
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

async function fetchSnapshot(forceFull = false): Promise<void> {
  if (inFlight) {
    if (forceFull) pendingFullSteps = true;
    return;
  }
  inFlight = true;
  try {
    const args: Record<string, unknown> = {};
    if (store.selectedConvId) args.conversationId = store.selectedConvId;
    const wantFull = forceFull || store.needsFullSteps(store.latestSnap);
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
      void fetchSnapshot();
    }, store.refreshIntervalMs);
  }
}

function refreshOnActivate(): void {
  if (!store.autoRefresh || !store.latestSnap) return;
  if (document.visibilityState === 'hidden') return;
  const now = Date.now();
  if (now - lastFocusRefreshAt < 400) return;
  lastFocusRefreshAt = now;
  void fetchSnapshot();
}

app.ontoolinput = (input) => {
  const cid = typeof input.arguments?.conversationId === 'string' ? input.arguments.conversationId.trim() : '';
  if (cid) {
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
  hideTip();
  while (cleanupCallbacks.length > 0) {
    const fn = cleanupCallbacks.pop();
    fn?.();
  }
};

async function init(): Promise<void> {
  render(null);
  await app.connect();
  const ctx = app.getHostContext();
  if (ctx?.theme) applyDocumentTheme(ctx.theme);
  if (ctx?.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  applyHostDims(ctx);
  setupPolling();
  addManagedListener(window, 'focus', refreshOnActivate);
  addManagedListener(document, 'visibilitychange', refreshOnActivate);
  const initTimer = window.setTimeout(() => {
    if (!store.latestSnap) void fetchSnapshot();
  }, 600);
  registerCleanup(() => window.clearTimeout(initTimer));
}

void init();
