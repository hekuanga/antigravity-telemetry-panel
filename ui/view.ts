import {
  MAX_INTERVAL_S,
  MIN_INTERVAL_S,
  MODULE_META,
  PanelStore,
  budgetLevel,
  esc,
  fmtCny,
  fmtDur,
  fmtIntervalSec,
  fmtLiveDur,
  fmtNum,
  fmtStepFullTime,
  fmtStepTime,
  fmtTok,
  fmtUsdShort,
  rateSourceLabel,
  sourceLabel,
} from './store.ts';
import type { LocalOverrideRow, PricingTier, ProviderOption, Snapshot, StatsRange } from './store.ts';

export function renderShellHtml(refreshIntervalMs: number): string {
  return `
    <header class="top-chrome">
      <div class="toolbar">
        <select id="convSelect" data-tip="conv" aria-label="选择会话">
          <option value="">自动跟随最近交互会话</option>
        </select>
        <button id="unlockConvBtn" type="button" class="icon-btn lock-btn hidden" data-tip="btnUnlockConv">回自动</button>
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
      <div class="settings-col">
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

          <div class="sub-label">信息密度与统计口径</div>
          <div class="density-grid">
            <label class="check-chip"><input id="optPriceSub" type="checkbox" /><span>常驻单价摘要</span></label>
            <label class="check-chip"><input id="optTokenSplit" type="checkbox" /><span>常驻 Token 拆解</span></label>
            <label class="check-chip"><input id="optFullCols" type="checkbox" /><span>首屏显示全 5 列</span></label>
            <label class="check-chip"><input id="optCardBorder" type="checkbox" /><span>独立卡片边框</span></label>
            <label class="check-chip span-2" data-tip="optSubagents"><input id="optIncludeSubagents" type="checkbox" checked /><span>合并子代理（Subagent）消耗到主会话</span></label>
            <label class="check-chip span-2" data-tip="optLockSidePane"><input id="optLockSidePaneConv" type="checkbox" /><span>侧栏打开时默认锁定首屏会话（不自动跟随切换）</span></label>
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

        <div class="settings-card settings-compact-row">
          <label class="compact-kv" data-tip="budgetDaily">
            <span>今日预警</span>
            <div class="interval-box">
              <span>¥</span>
              <input id="dailyBudgetInput" class="budget-input" type="number" min="0" max="100000" step="1" placeholder="关闭" aria-label="今日费用预警阈值人民币" />
            </div>
          </label>
          <div class="compact-sep" aria-hidden="true"></div>
          <label class="compact-kv" data-tip="budgetTurn">
            <span>单轮预警</span>
            <div class="interval-box">
              <span>¥</span>
              <input id="turnBudgetInput" class="budget-input" type="number" min="0" max="100000" step="0.5" placeholder="关闭" aria-label="单次任务费用预警阈值人民币" />
            </div>
          </label>
        </div>

        <div id="diagCard" class="settings-card diag-card"></div>
      </div>

      <div class="settings-col">
        <div id="pricingCard" class="settings-card">
          <div class="drawer-head">
            <span class="drawer-title-wrap">模型单价、供应商与汇率（$/1M tok）<span id="draftBadge" class="draft-badge hidden">未保存</span></span>
          </div>
          <div id="drawerModelInfo" class="drawer-model-info tip-target" data-tip="cost"></div>
          <div id="sessionModelsWrap" class="session-models hidden"></div>
          <div class="drawer-row">
            <label class="f-wide">
              <span>匹配前缀 / 模型名</span>
              <input id="pModelKey" type="text" placeholder="如 gemini-4-neon" />
            </label>
            <label class="f-sm">
              <span class="rate-label-row">
                <span id="pRateLabel" class="tip-target" data-tip="fx">汇率 ¥/$</span>
                <button id="resetFxBtn" type="button" class="inline-reset hidden" data-tip="btnResetFx">自动</button>
              </span>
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
          <div class="tier-head-row">
            <div id="tierSummaryLine" class="tier-summary-line">分段阶梯：无</div>
            <button id="toggleTierEditBtn" type="button" class="inline-reset" data-tip="btnEditTiers">编辑阶梯</button>
          </div>
          <div id="tierEditor" class="tier-editor hidden"></div>
          <div id="pricingError" class="drawer-error hidden" role="alert"></div>
          <div class="drawer-actions">
            <button id="syncOnlineBtn" type="button" data-tip="btnSync">同步在线</button>
            <button id="revertPricingBtn" type="button" data-tip="btnRevert" disabled>撤销</button>
            <button id="deleteOverrideBtn" type="button" class="danger-btn hidden" data-tip="btnDeleteOverride">删覆盖</button>
            <button id="savePricingBtn" type="button" class="primary-btn">保存并重算</button>
          </div>
          <div id="pricingStatus" class="drawer-status tip-target" data-tip="fx"></div>
          <div id="localOverridesWrap" class="overrides-wrap hidden"></div>
        </div>
      </div>
    </section>

    <div id="hoverTip" class="hover-tip hidden"></div>
  `;
}

export function renderModuleOrderListHtml(store: PanelStore): string {
  const { uiPrefs } = store;
  return uiPrefs.moduleOrder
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

export function renderProviderTriggerHtml(active: ProviderOption): string {
  const activeBadge = active.isOfficial ? `<span class="official-badge">官方</span>` : '';
  return `
    <span class="prov-left">${activeBadge}<span class="prov-name">${esc(active.label)}</span></span>
    <span class="prov-right mono">$${fmtUsdShort(active.inputPerM)}/$${fmtUsdShort(active.outputPerM)}<span class="prov-caret">▾</span></span>
  `;
}

export function renderProviderMenuHtml(providers: ProviderOption[], activeId: string): string {
  return providers
    .map((p) => {
      const badge = p.isOfficial ? `<span class="official-badge">官方</span>` : '';
      const isAct = p.id === activeId;
      return `
        <button type="button" class="prov-opt${isAct ? ' active' : ''}" data-prov-id="${esc(p.id)}">
          <span class="prov-left">${badge}<span class="prov-name">${esc(p.label)}</span></span>
          <span class="prov-opt-price mono">$${fmtUsdShort(p.inputPerM)}/$${fmtUsdShort(p.outputPerM)}</span>
        </button>
      `;
    })
    .join('');
}

export function formatTierSummaryText(tiers: PricingTier[]): { text: string; hasTier: boolean } {
  if (tiers.length === 0) {
    return { text: '分段阶梯：无（全上下文窗口统一单价）', hasTier: false };
  }
  const desc = tiers
    .map((t) => `>${fmtTok(t.threshold)}：$ ${fmtUsdShort(t.inputPerM)}/${fmtUsdShort(t.cacheReadPerM)}/${fmtUsdShort(t.outputPerM)}`)
    .join('；');
  return { text: `分段阶梯：${desc}`, hasTier: true };
}

function isPendingFirstStep(snap: Snapshot): boolean {
  return (!snap.model || snap.model === 'unknown') && (snap.steps ?? 0) === 0;
}

function getStatsBadgeCount(snap: Snapshot, store?: PanelStore): number {
  const activeRange: StatsRange = store?.statsRange ?? snap.periodStats?.range ?? 'today';
  if (snap.periodStats && snap.periodStats.range === activeRange) {
    return snap.periodStats.breakdown.length;
  }
  return (snap.todayBreakdown || []).length;
}

export function renderTierEditorHtml(tiers: PricingTier[]): string {
  const rows = tiers
    .map(
      (t, idx) => `
      <div class="tier-row" data-tier-idx="${idx}">
        <label><span>阈值(k)</span><input type="number" min="1" step="10" data-tier-field="thresholdK" data-tier-idx="${idx}" value="${t.threshold > 0 ? Math.round(t.threshold / 1000) : ''}" /></label>
        <label><span>输入</span><input type="number" min="0" step="0.01" data-tier-field="inputPerM" data-tier-idx="${idx}" value="${t.inputPerM}" /></label>
        <label><span>缓存</span><input type="number" min="0" step="0.005" data-tier-field="cacheReadPerM" data-tier-idx="${idx}" value="${t.cacheReadPerM}" /></label>
        <label><span>输出</span><input type="number" min="0" step="0.05" data-tier-field="outputPerM" data-tier-idx="${idx}" value="${t.outputPerM}" /></label>
        <button type="button" class="tier-del-btn" data-tier-del="${idx}" aria-label="删除阶梯">×</button>
      </div>`,
    )
    .join('');
  return `
    ${rows || '<div class="tier-empty">暂无分段阶梯，点下方按钮添加（例如 &gt;200k 长上下文加价）</div>'}
    <button type="button" class="tier-add-btn" data-tier-add="1">+ 添加分段阶梯</button>
  `;
}

export function renderLocalOverridesHtml(overrides: LocalOverrideRow[], activeKey: string): string {
  if (overrides.length === 0) return '';
  const items = overrides
    .map((ov) => {
      const isCur = ov.modelKey.toLowerCase() === activeKey.trim().toLowerCase();
      const tierTag = ov.tiers.length > 0 ? `<span class="ov-tier">${ov.tiers.length}档</span>` : '';
      return `
        <div class="ov-item${isCur ? ' active' : ''}">
          <button type="button" class="ov-main" data-ov-edit="${esc(ov.modelKey)}" data-tip="ovEdit">
            <span class="mono ov-key">${esc(ov.modelKey)}${tierTag}</span>
            <span class="mono ov-price">$${fmtUsdShort(ov.inputPerM)}/$${fmtUsdShort(ov.cacheReadPerM)}/$${fmtUsdShort(ov.outputPerM)}</span>
          </button>
          <button type="button" class="ov-del" data-ov-del="${esc(ov.modelKey)}" data-tip="btnDeleteOverride" aria-label="删除 ${esc(ov.modelKey)}">×</button>
        </div>
      `;
    })
    .join('');
  return `
    <div class="ov-head">已保存本地覆盖 (${overrides.length}) · 存于 pricing.local.json</div>
    <div class="ov-list">${items}</div>
  `;
}

export function formatPricingStatusText(statusMsg: string, snap: Snapshot | null): string {
  if (statusMsg) return statusMsg;
  const om = snap?.onlinePricingMeta;
  if (om && om.count > 0 && om.syncedAt > 0) {
    const t = new Date(om.syncedAt).toLocaleString([], {
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    });
    return `在线库已缓存 ${om.count} 模型 · ${t}`;
  }
  return '修改后点击「保存并重算」即可覆盖生效并重算历史';
}

export function renderDrawerModelInfoHtml(snap: Snapshot): string {
  const ap = snap.activePricing;
  const isPending = (!snap.model || snap.model === 'unknown') && (snap.steps ?? 0) === 0;
  const curModel = isPending ? '等待首步…' : snap.model || 'unknown';
  const offBadge = !isPending && ap?.providerOfficial ? `<span class="official-badge mini">官方</span>` : '';
  const provSuffix = ap?.providerName ? ` · ${ap.providerName}` : '';
  const badge =
    !isPending && ap
      ? `<span class="drawer-meta-badges">${offBadge}<span class="price-src src-${ap.source}">${sourceLabel(ap.source)}${esc(provSuffix)}</span></span>`
      : '';
  return `<span class="drawer-model-name">${esc(curModel)}</span>${badge}`;
}

export function renderSessionModelsHtml(snap: Snapshot | null, activeKey: string): string {
  const list = snap?.modelBreakdown || [];
  if (list.length <= 1) return '';
  const curLower = activeKey.trim().toLowerCase();
  const chips = list
    .map((m) => {
      const mNorm = m.model.toLowerCase();
      const isAct = Boolean(curLower && (mNorm === curLower || mNorm.startsWith(curLower)));
      return `<button type="button" class="sess-model-chip mono${isAct ? ' active' : ''}" data-sess-model="${esc(m.model)}" data-tip="sessModelChip">${esc(m.model)}</button>`;
    })
    .join('');
  return `<span class="sess-model-lbl">本会话已用</span><div class="sess-model-list">${chips}</div>`;
}

export function renderDiagCardHtml(snap: Snapshot | null): string {
  const hs = snap?.hookStatus;
  if (!hs || !hs.active) {
    return `
      <div class="diag-row diag-warn">
        <span class="diag-dot"></span>
        <span>计时 Hook 暂未检测到心跳</span>
      </div>
      <div class="diag-hint">如输出速率长期为 --，请检查 hooks.json 的 python/python3 命令路径。</div>
    `;
  }
  const timeStr = hs.lastSeenAt
    ? new Date(hs.lastSeenAt).toLocaleString([], {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '';
  return `
    <div class="diag-row diag-ok">
      <span class="diag-dot"></span>
      <span>计时 Hook 正常</span>
      <span class="diag-time mono">最近心跳 ${esc(timeStr)}</span>
    </div>
  `;
}

export function renderTipHtml(key: string, snap: Snapshot, store: PanelStore): string {
  const rate = snap.usdToCny ?? 7.25;
  const ap = snap.activePricing;

  if (key === 'cost') {
    if (isPendingFirstStep(snap)) {
      return `
        <div class="tip-title">等待首步模型响应</div>
        <div class="tip-mini">当前会话尚未记录模型与 Token 消耗，首步返回后将自动匹配对应模型单价。</div>
      `;
    }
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
    const turnSubRow =
      (snap.turnSubagentCount ?? 0) > 0
        ? `<div class="tip-sep"></div>
           <div class="tip-row"><span>本轮主会话</span><span class="mono">${fmtCny(snap.mainTurnCostCny ?? 0)}</span></div>
           <div class="tip-row"><span>本轮子代理 (${snap.turnSubagentCount})</span><span class="mono">${fmtCny(snap.turnSubagentCostCny ?? 0)}${store.uiPrefs.includeSubagents ? '（已并入）' : '（未并入）'}</span></div>`
        : '';
    const turnBudgetRow =
      store.uiPrefs.turnBudgetCny > 0
        ? `<div class="tip-row"><span>单轮预警线</span><span class="mono">${fmtCny(snap.turnCostCny ?? 0)} / ${fmtCny(store.uiPrefs.turnBudgetCny)}</span></div>`
        : '';
    return `
      <div class="tip-title">实时计价详情 · ${esc(sourceLabel(ap.source))}${activeTierLabel}</div>
      <div class="tip-row"><span>命中规则</span><span class="mono">${esc(ap.matchedKey)}</span></div>
      ${provRow}
      <div class="tip-row"><span>输入单价</span><span class="mono">$${fmtUsdShort(ap.inputPerM)} (¥${(ap.inputPerM * rate).toFixed(2)}) / 1M</span></div>
      <div class="tip-row"><span>缓存读取</span><span class="mono">$${fmtUsdShort(ap.cacheReadPerM)} (¥${(ap.cacheReadPerM * rate).toFixed(2)}) / 1M</span></div>
      <div class="tip-row"><span>输出单价</span><span class="mono">$${fmtUsdShort(ap.outputPerM)} (¥${(ap.outputPerM * rate).toFixed(2)}) / 1M</span></div>
      ${tierRowsHtml}
      ${turnSubRow}
      <div class="tip-sep"></div>
      <div class="tip-row"><span>换算汇率（${esc(rateSourceLabel(snap.rateSource))}）</span><span class="mono">1 USD = ${rate} CNY</span></div>
      ${turnBudgetRow}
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
    const compactRow = snap.ctxCompacted
      ? `<div class="tip-sep"></div><div class="tip-row"><span>状态</span><span class="mono">刚完成上下文压缩，下轮生效精确占用</span></div>`
      : '';
    return `
      <div class="tip-title">上下文窗口明细</div>
      <div class="tip-row"><span>当前占用</span><span class="mono">${fmtNum(ctxUsed)} tok (${(snap.ctxPct ?? 0).toFixed(1)}%)</span></div>
      <div class="tip-row"><span>剩余可用</span><span class="mono">${ctxWin > 0 ? `${fmtNum(ctxRemain)} tok` : '--'}</span></div>
      <div class="tip-row"><span>窗口上限</span><span class="mono">${ctxWin > 0 ? `${fmtNum(ctxWin)} tok` : '--'}</span></div>
      ${compactRow}
      ${tierCtxRow}
    `;
  }

  if (key === 'session') {
    const turns = Math.max(snap.turns ?? 1, 1);
    const steps = Math.max(snap.steps ?? 1, 1);
    const sessCost = snap.sessionCostCny ?? 0;
    const subRows =
      (snap.subagentCount ?? 0) > 0
        ? `<div class="tip-sep"></div>
           <div class="tip-row"><span>主会话费用</span><span class="mono">${fmtCny(snap.mainSessionCostCny ?? 0)}</span></div>
           <div class="tip-row"><span>子代理 (${snap.subagentCount}个·${snap.subagentSteps ?? 0}步)</span><span class="mono">${fmtCny(snap.subagentCostCny ?? 0)} · ${fmtTok(snap.subagentTokens ?? 0)}</span></div>
           <div class="tip-row"><span>口径</span><span>${store.uiPrefs.includeSubagents ? '已合并到主会话总额' : '仅统计主会话（可在配置开启合并）'}</span></div>`
        : '';
    return `
      <div class="tip-title">当前会话累计明细</div>
      <div class="tip-row"><span>轮次与步数</span><span class="mono">${snap.turns ?? 0} 轮 · ${snap.steps ?? 0} 步</span></div>
      <div class="tip-row"><span>未命中输入</span><span class="mono">${fmtNum(snap.totalIn ?? 0)} tok</span></div>
      <div class="tip-row"><span>缓存命中读取</span><span class="mono">${fmtNum(snap.totalCache ?? 0)} tok</span></div>
      <div class="tip-row"><span>模型输出</span><span class="mono">${fmtNum(snap.totalOut ?? 0)} tok</span></div>
      ${subRows}
      <div class="tip-sep"></div>
      <div class="tip-row"><span>平均每轮 / 每步</span><span class="mono">${fmtCny(sessCost / turns)} / ${fmtCny(sessCost / steps)}</span></div>
    `;
  }

  if (key === 'today') {
    const todayConvs = Math.max(snap.todayConversations ?? 1, 1);
    const todayCost = snap.todayCostCny ?? 0;
    const budgetRow =
      store.uiPrefs.dailyBudgetCny > 0
        ? `<div class="tip-sep"></div><div class="tip-row"><span>今日预算进度</span><span class="mono">${fmtCny(todayCost)} / ${fmtCny(store.uiPrefs.dailyBudgetCny)} (${Math.round((todayCost / store.uiPrefs.dailyBudgetCny) * 100)}%)</span></div>`
        : '';
    return `
      <div class="tip-title">今日全部会话（今日 00:00 起）</div>
      <div class="tip-row"><span>今日活跃会话</span><span class="mono">${snap.todayConversations ?? 0} 个</span></div>
      <div class="tip-row"><span>今日总费用</span><span class="mono">${fmtCny(todayCost)}</span></div>
      <div class="tip-row"><span>今日总 Token</span><span class="mono">${fmtNum(snap.todayTokens ?? 0)}</span></div>
      <div class="tip-row"><span>单会话均摊</span><span class="mono">${fmtCny(todayCost / todayConvs)}</span></div>
      ${budgetRow}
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
      <div class="tip-row"><span>优先级</span><span>本地覆盖 &gt; 在线公开价 &gt; 内置价 &gt; 默认价</span></div>
    `;
  }

  if (key === 'refresh') {
    return `
      <div class="tip-title">刷新状态</div>
      <div class="tip-row"><span>自动轮询</span><span class="mono">${store.autoRefresh ? `每 ${fmtIntervalSec(store.refreshIntervalMs)} 秒` : '已暂停'}</span></div>
      <div class="tip-row"><span>自定义范围</span><span class="mono">前往「配置」可调 0.5s ~ 60s</span></div>
    `;
  }

  if (key === 'conv') {
    const modeLabel = store.selectedConvId
      ? store.autoLockedConv
        ? '侧栏默认锁定当前会话'
        : '固定查看选中会话'
      : '自动跟随最近交互会话';
    return `
      <div class="tip-title">当前统计会话</div>
      <div class="tip-row"><span>模式</span><span>${modeLabel}</span></div>
      <div class="tip-row"><span>会话标题</span><span>${esc(snap.title || '未知')}</span></div>
      <div class="tip-row"><span>会话 ID</span><span class="mono">${esc((snap.conversationId || '').slice(0, 12) || '--')}</span></div>
    `;
  }

  if (key === 'btnAuto') return `<div class="tip-mini">${store.autoRefresh ? `每 ${fmtIntervalSec(store.refreshIntervalMs)}s 自动刷新，点击暂停` : '已暂停自动刷新，点击恢复'}</div>`;
  if (key === 'btnRefresh') return `<div class="tip-mini">立即重新读取当前会话日志</div>`;
  if (key === 'btnUnlockConv') return `<div class="tip-mini">当前已锁定单个会话，点击恢复自动跟随最新交互会话</div>`;
  if (key === 'budgetAlert') {
    const dailyLvl = budgetLevel(snap.todayCostCny ?? 0, store.uiPrefs.dailyBudgetCny);
    const turnLvl = budgetLevel(snap.turnCostCny ?? 0, store.uiPrefs.turnBudgetCny);
    const lines: string[] = [];
    if (dailyLvl) {
      lines.push(`<div class="tip-row"><span>今日费用</span><span class="mono">${fmtCny(snap.todayCostCny ?? 0)} / ${fmtCny(store.uiPrefs.dailyBudgetCny)}</span></div>`);
    }
    if (turnLvl) {
      lines.push(`<div class="tip-row"><span>本次任务</span><span class="mono">${fmtCny(snap.turnCostCny ?? 0)} / ${fmtCny(store.uiPrefs.turnBudgetCny)}</span></div>`);
    }
    return `<div class="tip-title">预算预警</div>${lines.join('')}<div class="tip-sep"></div><div class="tip-mini">点击查看跨会话费用统计</div>`;
  }
  if (key === 'sessModelChip') return `<div class="tip-mini">点击将该模型载入下方表单，方便快速覆盖单价</div>`;
  if (key === 'btnRevert') return `<div class="tip-mini">放弃当前草稿，还原为已保存单价与汇率</div>`;
  if (key === 'btnSync') return `<div class="tip-mini">拉取最新公开模型价与实时汇率并预填到输入框（保存才覆盖）</div>`;
  if (key === 'btnOnlyTurn') return `<div class="tip-mini">${store.onlyCurrentTurn ? '当前仅看本次任务，点击查看本会话全部调用' : '点击只筛选本次任务的调用（左侧蓝条标识）'}</div>`;
  if (key === 'pageJump') return `<div class="tip-mini">输入页码后按回车或失焦快速跳转</div>`;
  if (key === 'connErr') return `<div class="tip-mini">连续 ${store.consecutiveErrors} 次拉取数据失败，点击立即重试（如刚改代码请先刷新 MCP Server）</div>`;
  if (key === 'btnResetFx') return `<div class="tip-mini">清除手动自定义汇率，恢复每 24h 自动同步实时汇率</div>`;
  if (key === 'btnEditTiers') return `<div class="tip-mini">展开或收起分段阶梯计费编辑（如 &gt;200k 长上下文加价档）</div>`;
  if (key === 'btnDeleteOverride') return `<div class="tip-mini">删除该模型的本地覆盖，恢复使用在线公开价或内置默认价</div>`;
  if (key === 'ovEdit') return `<div class="tip-mini">点击载入到上方表单进行编辑</div>`;
  if (key === 'optSubagents') return `<div class="tip-mini">开启后，当前会话派生的子代理消耗（含 Token 拆分与模型分布）会汇总到主会话中</div>`;
  if (key === 'optLockSidePane') return `<div class="tip-mini">默认关闭：右侧栏自动跟随你在任意会话发出的最新消息；开启后打开侧栏即锁定当时的会话，适合多会话并排监控</div>`;
  if (key === 'budgetDaily') return `<div class="tip-mini">今日全部费用达 80% 变橙、超线变红；留空或填 0 关闭预警</div>`;
  if (key === 'budgetTurn') return `<div class="tip-mini">单次任务费用达 80% 变橙、超线变红；留空或填 0 关闭预警</div>`;
  if (key === 'btnExportMd') return `<div class="tip-mini">复制当前会话的 Markdown 汇总报告到剪贴板</div>`;
  if (key === 'btnExportCsv') return `<div class="tip-mini">${store.onlyCurrentTurn ? '复制本次任务调用流水 CSV（自动补齐完整记录）' : '复制当前会话全部调用流水 CSV（自动补齐完整记录）'}</div>`;

  if (key.startsWith('todayconv-')) {
    const ti = Number(key.slice(10));
    const list = snap.periodStats?.breakdown || snap.todayBreakdown || [];
    const tc = list[ti];
    if (!tc) return '';
    const periodLabel = snap.periodStats?.label || '今日';
    return `
      <div class="tip-title">${esc(tc.title)}</div>
      <div class="tip-row"><span>${esc(periodLabel)}估算费用</span><span class="mono">${fmtCny(tc.costCny)}（占比 ${tc.costSharePct.toFixed(1)}%）</span></div>
      <div class="tip-row"><span>${esc(periodLabel)} Token</span><span class="mono">${fmtNum(tc.tokens)} tok</span></div>
      <div class="tip-row"><span>${esc(periodLabel)}调用步数</span><span class="mono">${tc.steps} 步${tc.subagentCount > 0 ? `（含 ${tc.subagentCount} 个子代理）` : ''}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-mini">点击该条目直接切换查看此会话详情</div>
    `;
  }

  if (key.startsWith('subagent-')) {
    const si = Number(key.slice(9));
    const sa = (snap.subagents || [])[si];
    if (!sa) return '';
    return `
      <div class="tip-title">子代理 · ${esc(sa.title)}</div>
      <div class="tip-row"><span>最近模型</span><span class="mono">${esc(sa.model || 'unknown')}</span></div>
      <div class="tip-row"><span>累计步数</span><span class="mono">${sa.steps} 步</span></div>
      <div class="tip-row"><span>累计 Token</span><span class="mono">${fmtNum(sa.tokens)} tok</span></div>
      <div class="tip-row"><span>估算费用</span><span class="mono">${fmtCny(sa.costCny)}</span></div>
      <div class="tip-sep"></div>
      <div class="tip-mini">点击进入该子代理查看完整调用流水</div>
    `;
  }

  if (key.startsWith('trend-')) {
    const di = Number(key.slice(6));
    const pt = (snap.periodStats?.dailyTrend || [])[di];
    if (!pt) return '';
    return `
      <div class="tip-title">${esc(pt.isoDate)} 统计</div>
      <div class="tip-row"><span>估算费用</span><span class="mono">${fmtCny(pt.costCny)}</span></div>
      <div class="tip-row"><span>总 Token</span><span class="mono">${fmtNum(pt.tokens)} tok</span></div>
      <div class="tip-row"><span>调用步数</span><span class="mono">${pt.steps} 步</span></div>
    `;
  }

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

export function renderMetaStripHtml(snap: Snapshot, store: PanelStore, nowPerfMs?: number): string {
  const timeStr = snap.updatedAt
    ? new Date(snap.updatedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  const displayLiveS = store.getDisplayLiveS(snap.turnLatencyS ?? 0, snap.conversationId || '', nowPerfMs);
  const latencyBadge = snap.isRunning
    ? store.autoRefresh
      ? `<span class="sec-badge running tip-target" data-tip="speed"><i class="pulse"></i>进行中 <span id="liveTimer">${fmtLiveDur(displayLiveS)}</span></span>`
      : `<span class="sec-badge tip-target" data-tip="speed">已暂停 ${fmtDur(snap.turnLatencyS ?? 0)}</span>`
    : `<span class="sec-badge tip-target" data-tip="speed">耗时 ${fmtDur(snap.turnLatencyS ?? 0)}</span>`;

  const isPendingFirst = isPendingFirstStep(snap);
  const ap = snap.activePricing;
  const priceTag =
    !isPendingFirst && ap
      ? `<span class="price-src src-${ap.source} clickable" data-action="goto-pricing" data-tip="cost">${sourceLabel(ap.source)}</span>${ap.providerOfficial ? '<span class="official-badge mini clickable" data-action="goto-pricing" data-tip="cost">官方</span>' : ''}${ap.tierActive && ap.tierThreshold ? `<span class="tier-badge clickable" data-action="goto-pricing" data-tip="cost">&gt;${fmtTok(ap.tierThreshold)}</span>` : ''}`
      : '';
  const connBadge =
    store.consecutiveErrors >= 2
      ? `<button type="button" class="sec-badge err-badge" data-action="retry-poll" data-tip="connErr">断连 · 重试</button>`
      : '';

  const dailyLvl = budgetLevel(snap.todayCostCny ?? 0, store.uiPrefs.dailyBudgetCny);
  const turnLvl = budgetLevel(snap.turnCostCny ?? 0, store.uiPrefs.turnBudgetCny);
  const topBudgetLvl = dailyLvl === 'over' || turnLvl === 'over' ? 'over' : dailyLvl === 'warn' || turnLvl === 'warn' ? 'warn' : '';
  const budgetBadge = topBudgetLvl
    ? `<button type="button" class="sec-badge budget-badge-${topBudgetLvl}" data-action="goto-today" data-tip="budgetAlert">${topBudgetLvl === 'over' ? '超预算' : '近预算'}</button>`
    : '';

  const parentBanner = snap.parentConversationId
    ? `<div class="subagent-banner">
         <span>正在查看子代理明细</span>
         <button type="button" class="link-btn" data-switch-conv="${esc(snap.parentConversationId)}">← 返回主会话${snap.parentTitle ? `：${esc(snap.parentTitle)}` : ''}</button>
       </div>`
    : '';

  return `
    <div class="meta-bar">
      <div class="meta-left">
        <span class="model-pill${isPendingFirst ? '' : ' clickable'} tip-target" ${isPendingFirst ? '' : 'data-action="goto-pricing" '}data-tip="cost">${esc(isPendingFirst ? '等待首步…' : snap.model || 'unknown')}</span>
        ${priceTag}
      </div>
      <div class="meta-right">
        ${budgetBadge}
        ${connBadge}
        ${latencyBadge}
        <span class="time-text tip-target" data-tip="refresh">${esc(timeStr)}</span>
      </div>
    </div>
    ${parentBanner}
  `;
}

export function renderContextBlockHtml(snap: Snapshot, inline: boolean): string {
  const ctxPct = snap.ctxPct ?? 0;
  const ctxLevel = ctxPct >= 80 ? 'danger' : ctxPct >= 60 ? 'warn' : 'ok';
  const compactTag = snap.ctxCompacted ? `<span class="cp-mini">已压缩</span>` : '';
  const ctxWin = snap.ctxWindow ?? 0;
  const tierMarks =
    ctxWin > 0
      ? (snap.activePricing?.tiers || [])
          .filter((t) => t.threshold > 0 && t.threshold < ctxWin)
          .map((t) => `<span class="tier-mark" style="left: ${(t.threshold / ctxWin * 100).toFixed(2)}%"></span>`)
          .join('')
      : '';
  const body = `
    <div class="ctx-head">
      <span class="sec-title">上下文占用${compactTag}</span>
      <span class="ctx-num mono"><b>${fmtTok(snap.ctxUsedTokens ?? 0)}</b> / ${ctxWin ? fmtTok(ctxWin) : '--'} · <span class="ctx-pct-${ctxLevel}">${ctxPct.toFixed(1)}%</span></span>
    </div>
    <div class="progress">
      <div class="progress-bar bar-${ctxLevel}" style="width: ${Math.min(ctxPct, 100)}%"></div>
      ${tierMarks}
    </div>
  `;
  return inline
    ? `<div class="ctx-inline tip-target" data-tip="ctx">${body}</div>`
    : `<section class="panel-card ctx-box tip-target" data-tip="ctx">${body}</section>`;
}

export function renderHeroBlockHtml(
  snap: Snapshot,
  showPriceSub: boolean,
  inlineCtxHtml: string,
  turnBudgetCny = 0,
): string {
  const ap = snap.activePricing;
  const priceSub = ap
    ? `$${fmtUsdShort(ap.inputPerM)}/${fmtUsdShort(ap.cacheReadPerM)}/${fmtUsdShort(ap.outputPerM)}`
    : '--';
  const speedText = snap.turnTokPerS && snap.turnTokPerS > 0 ? `${snap.turnTokPerS.toFixed(1)} t/s` : '--';
  const subCost = showPriceSub ? `<div class="m-sub">${esc(priceSub)}</div>` : '';
  const subSpeed = showPriceSub ? `<div class="m-sub">出 ${fmtTok(snap.turnOut ?? 0)} tok</div>` : '';
  const subCache = showPriceSub ? `<div class="m-sub">共 ${fmtTok(snap.turnTokens ?? 0)} tok</div>` : '';
  const turnLvl = budgetLevel(snap.turnCostCny ?? 0, turnBudgetCny);
  const turnCostCls = turnLvl === 'over' ? 'budget-over' : turnLvl === 'warn' ? 'budget-warn' : 'cost-turn';
  const subNote =
    (snap.turnSubagentCount ?? 0) > 0
      ? `<span class="sub-pill">+${snap.turnSubagentCount}子代理</span>`
      : '';

  return `
    <section class="panel-card hero${inlineCtxHtml ? ' has-inline-ctx' : ''}">
      <div class="sec-head">
        <span class="sec-title">本次任务${subNote}</span>
        <span class="sec-note">本轮输出 ${fmtTok(snap.turnOut ?? 0)} tok</span>
      </div>
      <div class="hero-metrics">
        <div class="metric metric-primary tip-target" data-tip="cost">
          <div class="m-label">估算费用</div>
          <div class="m-val ${turnCostCls}">${fmtCny(snap.turnCostCny ?? 0)}</div>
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

export function renderSessionBandHtml(snap: Snapshot, dailyBudgetCny = 0): string {
  const sessSpeedText = snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--';
  const dailyLvl = budgetLevel(snap.todayCostCny ?? 0, dailyBudgetCny);
  const dailyCls = dailyLvl ? ` budget-${dailyLvl}` : '';
  const subTag = (snap.subagentCount ?? 0) > 0 ? `<span class="sub-pill">+${snap.subagentCount}</span>` : '';
  return `
    <section class="panel-card compare-band">
      <div class="cmp-col tip-target clickable" data-action="goto-models" data-tip="session">
        <div class="cmp-head">
          <span class="sec-title">当前会话${subTag}</span>
          <span class="sec-note">${snap.turns ?? 0}轮·${snap.steps ?? 0}步</span>
        </div>
        <div class="cmp-val mono">${fmtCny(snap.sessionCostCny ?? 0)}</div>
        <div class="cmp-sub mono">${fmtTok(snap.totalTokens ?? 0)} tok · ${sessSpeedText}</div>
      </div>
      <div class="cmp-sep" aria-hidden="true"></div>
      <div class="cmp-col tip-target clickable" data-action="goto-today" data-tip="today">
        <div class="cmp-head">
          <span class="sec-title">今日全部</span>
          <span class="sec-note">${snap.todayConversations ?? 0} 会话</span>
        </div>
        <div class="cmp-val mono${dailyCls}">${fmtCny(snap.todayCostCny ?? 0)}</div>
        <div class="cmp-sub mono">共 ${fmtTok(snap.todayTokens ?? 0)} tok</div>
      </div>
    </section>
  `;
}

export function renderSessionCardHtml(snap: Snapshot, showTokenSplit: boolean, inlineTodayHtml: string): string {
  const sessSpeedText = snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--';
  const splitRow = showTokenSplit
    ? `<div class="token-split mono">输入 ${fmtTok(snap.totalIn ?? 0)} · 缓存 ${fmtTok(snap.totalCache ?? 0)} · 输出 ${fmtTok(snap.totalOut ?? 0)}</div>`
    : '';
  const subTag = (snap.subagentCount ?? 0) > 0 ? `<span class="sub-pill">+${snap.subagentCount}子代理</span>` : '';
  return `
    <section class="panel-card session-box">
      <div class="tip-target clickable" data-action="goto-models" data-tip="session">
        <div class="sec-head">
          <span class="sec-title">当前会话累计${subTag}</span>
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

export function renderTodayCardHtml(snap: Snapshot, solo: boolean, dailyBudgetCny = 0): string {
  const dailyLvl = budgetLevel(snap.todayCostCny ?? 0, dailyBudgetCny);
  const dailyCls = dailyLvl ? ` class="budget-${dailyLvl}"` : '';
  const inner = `
    <span class="today-label">今日全部会话（${snap.todayConversations ?? 0} 个）</span>
    <span class="today-val mono"><b${dailyCls}>${fmtCny(snap.todayCostCny ?? 0)}</b> · ${fmtTok(snap.todayTokens ?? 0)} tok</span>
  `;
  return solo
    ? `<section class="panel-card today-solo tip-target clickable" data-action="goto-today" data-tip="today">${inner}</section>`
    : `<div class="today-bar tip-target clickable" data-action="goto-today" data-tip="today">${inner}</div>`;
}

function renderDetailSubtabsHtml(
  active: 'steps' | 'models' | 'today',
  fullTotal: number,
  modelCount: number,
  todayCount: number,
): string {
  return `
    <div class="steps-tabs" role="tablist">
      <button type="button" role="tab" class="tab-btn${active === 'steps' ? ' active' : ''}" data-action="tab-steps" aria-selected="${active === 'steps' ? 'true' : 'false'}">流水(${fullTotal})</button>
      <button type="button" role="tab" class="tab-btn${active === 'models' ? ' active' : ''}" data-action="tab-models" aria-selected="${active === 'models' ? 'true' : 'false'}">模型(${modelCount})</button>
      <button type="button" role="tab" class="tab-btn${active === 'today' ? ' active' : ''}" data-action="tab-today" aria-selected="${active === 'today' ? 'true' : 'false'}">统计(${todayCount})</button>
    </div>
  `;
}

export function renderStepsTableHtml(
  snap: Snapshot,
  store: PanelStore,
  fullCols: boolean,
  allowLinkToDetail: boolean,
): string {
  const vm = store.getStepsView(snap);
  const rowsHtml = vm.pageSteps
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
  const emptyRowText = vm.loadingMissingPage ? '正在加载全部历史记录…' : '暂无调用记录';
  const pagerHtml =
    vm.displayCount > vm.pageSize
      ? `<div class="pager">
          <button type="button" data-action="page-prev" ${vm.currentPage <= 1 ? 'disabled' : ''}>上一页</button>
          <span class="pager-jump mono">
            <input id="pageJumpInput" class="page-input mono" type="number" min="1" max="${vm.totalPages}" value="${vm.currentPage}" data-tip="pageJump" aria-label="跳转页码" />
            <span>/ ${vm.totalPages} · 共 ${vm.displayCount} 步</span>
          </span>
          <button type="button" data-action="page-next" ${vm.currentPage >= vm.totalPages ? 'disabled' : ''}>下一页</button>
        </div>`
      : '';

  const headerHtml = allowLinkToDetail
    ? `<div class="steps-title">
        <span class="sec-title">近期动态 (${vm.displayCount})</span>
        <div class="steps-actions">
          <button type="button" class="filter-pill${store.onlyCurrentTurn ? ' active' : ''}" data-action="toggle-only-turn" data-tip="btnOnlyTurn">仅本次</button>
          <button type="button" class="link-btn" data-action="goto-detail">全部 ›</button>
        </div>
      </div>`
    : `<div class="steps-title">
        ${renderDetailSubtabsHtml('steps', vm.fullTotal, (snap.modelBreakdown || []).length, getStatsBadgeCount(snap, store))}
        <div class="steps-actions">
          <button type="button" class="filter-pill${store.onlyCurrentTurn ? ' active' : ''}" data-action="toggle-only-turn" data-tip="btnOnlyTurn">仅本次</button>
          <button type="button" class="export-btn" data-action="export-csv" data-tip="btnExportCsv">CSV</button>
          <button type="button" class="export-btn" data-action="export-md" data-tip="btnExportMd">MD</button>
        </div>
      </div>`;

  const wrapClass = allowLinkToDetail ? 'panel-card steps-wrap' : 'panel-card steps-wrap detail-wrap';
  return `
    <div id="stepsWrap" class="${wrapClass}">
      ${headerHtml}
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

export function renderModelsDetailHtml(snap: Snapshot, store?: PanelStore): string {
  const models = snap.modelBreakdown || [];
  const subagents = snap.subagents || [];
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

  const subSectionHtml =
    subagents.length > 0
      ? `<div class="subagent-section-head">派生子代理 (${subagents.length}) · 点击查看流水</div>
         <div class="model-dist-list subagent-list">
           ${subagents
             .map((sa, si) => {
               const dot = sa.isRunning ? '<i class="sa-run-dot"></i>' : '';
               const turnTag = sa.inCurrentTurn ? '<span class="cp-mini">本轮</span>' : '';
               return `
                 <button type="button" class="model-item today-conv-item tip-target" data-switch-conv="${esc(sa.id)}" data-switch-subagent="1" data-tip="subagent-${si}">
                   <div class="model-item-top">
                     <span class="model-item-name">${dot}${esc(sa.title)}${turnTag}</span>
                     <span class="mono model-item-cost">${fmtCny(sa.costCny)}</span>
                   </div>
                   <div class="model-item-sub mono">
                     <span>${esc(sa.model || 'unknown')} · ${sa.steps} 步</span>
                     <span>${fmtTok(sa.tokens)} tok</span>
                   </div>
                 </button>
               `;
             })
             .join('')}
         </div>`
      : '';

  return `
    <div id="stepsWrap" class="panel-card steps-wrap detail-wrap">
      <div class="steps-title">
        ${renderDetailSubtabsHtml('models', fullTotal, models.length, getStatsBadgeCount(snap, store))}
        <div class="steps-actions">
          <button type="button" class="export-btn" data-action="export-md" data-tip="btnExportMd">复制 MD</button>
        </div>
      </div>
      <div class="model-dist-list">
        ${rowsHtml || '<div class="empty">暂无模型统计</div>'}
      </div>
      ${subSectionHtml}
    </div>
  `;
}

export function renderTodayDetailHtml(snap: Snapshot, store?: PanelStore): string {
  const activeRange: StatsRange = store?.statsRange ?? snap.periodStats?.range ?? 'today';
  const usePeriod = snap.periodStats && snap.periodStats.range === activeRange;
  const list = usePeriod ? snap.periodStats!.breakdown : (activeRange === 'today' ? snap.todayBreakdown || [] : []);
  const periodCost = usePeriod ? snap.periodStats!.costCny : (activeRange === 'today' ? snap.todayCostCny ?? 0 : 0);
  const periodLabel = usePeriod ? snap.periodStats!.label : (activeRange === '7d' ? '近7日' : activeRange === 'month' ? '本月' : '今日');
  const trend = usePeriod ? snap.periodStats!.dailyTrend || [] : [];
  const fullTotal = snap.recentStepsTotal ?? snap.steps ?? (snap.recentSteps || []).length;
  const curId = snap.conversationId || '';

  const rangePills = (['today', '7d', 'month'] as StatsRange[])
    .map((r) => {
      const lbl = r === 'today' ? '今日' : r === '7d' ? '7日' : '本月';
      return `<button type="button" class="range-pill${activeRange === r ? ' active' : ''}" data-stats-range="${r}">${lbl}</button>`;
    })
    .join('');

  let trendHtml = '';
  if (trend.length > 0) {
    const maxCost = Math.max(...trend.map((t) => t.costCny), 0.0001);
    const n = trend.length;
    const labelStep = n > 10 ? Math.ceil(n / 5) : 1;
    const bars = trend
      .map((pt, idx) => {
        const pct = pt.costCny > 0 ? Math.max(6, Math.round((pt.costCny / maxCost) * 100)) : 2;
        const showLbl =
          idx === 0 ||
          idx === n - 1 ||
          (idx % labelStep === 0 && n - 1 - idx >= Math.ceil(labelStep * 0.6));
        const lblCls = idx === 0 ? ' trend-lbl-start' : idx === n - 1 ? ' trend-lbl-end' : '';
        return `
          <div class="trend-col tip-target" data-tip="trend-${idx}">
            <div class="trend-bar-wrap"><div class="trend-bar${pt.costCny > 0 ? '' : ' zero'}" style="height: ${pct}%"></div></div>
            <span class="trend-lbl mono${lblCls}">${showLbl ? esc(pt.date) : ''}</span>
          </div>
        `;
      })
      .join('');
    trendHtml = `<div class="trend-wrap"><div class="trend-head"><span>${esc(periodLabel)}每日费用趋势</span><span class="mono">共 ${fmtCny(periodCost)}</span></div><div class="trend-chart">${bars}</div></div>`;
  }

  const rowsHtml = list
    .map((tc, ti) => {
      const share = Math.max(0, Math.min(100, tc.costSharePct || 0));
      const isCur = tc.id === curId;
      const subBadge = tc.subagentCount > 0 ? `<span class="sub-pill">+${tc.subagentCount}</span>` : '';
      return `
        <button type="button" class="model-item today-conv-item${isCur ? ' active' : ''} tip-target" data-switch-conv="${esc(tc.id)}" data-tip="todayconv-${ti}">
          <div class="model-item-top">
            <span class="model-item-name">${esc(tc.title)}${subBadge}</span>
            <span class="mono model-item-cost">${fmtCny(tc.costCny)}</span>
          </div>
          <div class="model-bar-track"><div class="model-bar-fill${isCur ? ' current' : ''}" style="width: ${share.toFixed(1)}%"></div></div>
          <div class="model-item-sub mono">
            <span>${tc.steps} 步 · ${fmtTok(tc.tokens)} tok${isCur ? ' · 当前' : ''}</span>
            <span>${share.toFixed(1)}%</span>
          </div>
        </button>
      `;
    })
    .join('');

  const loadingHint = activeRange !== 'today' && !usePeriod ? '正在统计…' : `${esc(periodLabel)}暂无活跃会话`;

  return `
    <div id="stepsWrap" class="panel-card steps-wrap detail-wrap">
      <div class="steps-title">
        ${renderDetailSubtabsHtml('today', fullTotal, (snap.modelBreakdown || []).length, list.length)}
        <div class="range-pills" role="group" aria-label="统计周期">${rangePills}</div>
      </div>
      ${trendHtml}
      ${trend.length === 0 ? `<div class="period-sum-bar"><span class="sec-note">${esc(periodLabel)}根会话排行</span><span class="legend mono">共 ${fmtCny(periodCost)}</span></div>` : ''}
      <div class="model-dist-list">
        ${rowsHtml || `<div class="empty">${loadingHint}</div>`}
      </div>
    </div>
  `;
}

export function renderLiveModulesHtml(
  snap: Snapshot,
  store: PanelStore,
  opts: { omitRecords?: boolean } = {},
): string {
  const { uiPrefs } = store;
  const vis = uiPrefs.visibleSections;
  const activeOrder = uiPrefs.moduleOrder.filter((m) => vis[m] && !(opts.omitRecords && m === 'records'));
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
        parts.push(
          renderHeroBlockHtml(snap, uiPrefs.showPriceSub, renderContextBlockHtml(snap, true), uiPrefs.turnBudgetCny),
        );
        i += 1;
      } else {
        parts.push(renderHeroBlockHtml(snap, uiPrefs.showPriceSub, '', uiPrefs.turnBudgetCny));
      }
      continue;
    }

    if (mod === 'context') {
      parts.push(renderContextBlockHtml(snap, false));
      continue;
    }

    if (mod === 'session') {
      if (seamless && next === 'today' && !uiPrefs.showTokenSplit) {
        parts.push(renderSessionBandHtml(snap, uiPrefs.dailyBudgetCny));
        i += 1;
      } else if (next === 'today') {
        parts.push(
          renderSessionCardHtml(
            snap,
            uiPrefs.showTokenSplit,
            renderTodayCardHtml(snap, false, uiPrefs.dailyBudgetCny),
          ),
        );
        i += 1;
      } else {
        parts.push(renderSessionCardHtml(snap, uiPrefs.showTokenSplit, ''));
      }
      continue;
    }

    if (mod === 'today') {
      parts.push(renderTodayCardHtml(snap, true, uiPrefs.dailyBudgetCny));
      continue;
    }

    if (mod === 'records') {
      parts.push(renderStepsTableHtml(snap, store, uiPrefs.recordCols === 'full', true));
    }
  }

  return parts.join('');
}

export function renderMainContentHtml(snap: Snapshot, store: PanelStore, nowPerfMs?: number): string {
  const metaHtml = renderMetaStripHtml(snap, store, nowPerfMs);
  const renderDetailPane = (): string =>
    store.detailTab === 'models'
      ? renderModelsDetailHtml(snap, store)
      : store.detailTab === 'today'
        ? renderTodayDetailHtml(snap, store)
        : renderStepsTableHtml(snap, store, true, false);

  if (store.isWideLayout && store.activeTab !== 'settings') {
    const leftHtml = renderLiveModulesHtml(snap, store, { omitRecords: true });
    const rightHtml = renderDetailPane();
    return `${metaHtml}<div class="wide-grid"><div class="wide-left">${leftHtml}</div><div class="wide-right">${rightHtml}</div></div>`;
  }

  const bodyHtml = store.activeTab === 'detail' ? renderDetailPane() : renderLiveModulesHtml(snap, store);
  return `${metaHtml}${bodyHtml}`;
}
