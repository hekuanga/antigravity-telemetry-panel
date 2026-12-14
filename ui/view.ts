import {
  MAX_INTERVAL_S,
  MIN_INTERVAL_S,
  MODULE_META,
  PanelStore,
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
import type { PricingTier, ProviderOption, Snapshot } from './store.ts';

export function renderShellHtml(refreshIntervalMs: number): string {
  return `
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
  const curModel = snap.model || 'unknown';
  const offBadge = ap?.providerOfficial ? `<span class="official-badge mini">官方</span>` : '';
  const provSuffix = ap?.providerName ? ` · ${ap.providerName}` : '';
  const badge = ap
    ? `<span class="drawer-meta-badges">${offBadge}<span class="price-src src-${ap.source}">${sourceLabel(ap.source)}${esc(provSuffix)}</span></span>`
    : '';
  return `<span class="drawer-model-name">${esc(curModel)}</span>${badge}`;
}

export function renderTipHtml(key: string, snap: Snapshot, store: PanelStore): string {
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
  if (key === 'btnRevert') return `<div class="tip-mini">放弃当前草稿，还原为已保存单价与汇率</div>`;
  if (key === 'btnSync') return `<div class="tip-mini">拉取最新公开模型价与实时汇率并预填到输入框（保存才覆盖）</div>`;
  if (key === 'btnOnlyTurn') return `<div class="tip-mini">${store.onlyCurrentTurn ? '当前仅看本次任务，点击查看本会话全部调用' : '点击只筛选本次任务的调用（左侧蓝条标识）'}</div>`;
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

export function renderContextBlockHtml(snap: Snapshot, inline: boolean): string {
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

export function renderHeroBlockHtml(snap: Snapshot, showPriceSub: boolean, inlineCtxHtml: string): string {
  const ap = snap.activePricing;
  const priceSub = ap
    ? `$${fmtUsdShort(ap.inputPerM)}/${fmtUsdShort(ap.cacheReadPerM)}/${fmtUsdShort(ap.outputPerM)}`
    : '--';
  const speedText = snap.turnTokPerS && snap.turnTokPerS > 0 ? `${snap.turnTokPerS.toFixed(1)} t/s` : '--';
  const subCost = showPriceSub ? `<div class="m-sub">${esc(priceSub)}</div>` : '';
  const subSpeed = showPriceSub ? `<div class="m-sub">出 ${fmtTok(snap.turnOut ?? 0)} tok</div>` : '';
  const subCache = showPriceSub ? `<div class="m-sub">共 ${fmtTok(snap.turnTokens ?? 0)} tok</div>` : '';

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

export function renderSessionBandHtml(snap: Snapshot): string {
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

export function renderSessionCardHtml(snap: Snapshot, showTokenSplit: boolean, inlineTodayHtml: string): string {
  const sessSpeedText = snap.sessionTokPerS && snap.sessionTokPerS > 0 ? `${snap.sessionTokPerS.toFixed(1)} t/s` : '--';
  const splitRow = showTokenSplit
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

export function renderTodayCardHtml(snap: Snapshot, solo: boolean): string {
  const inner = `
    <span class="today-label">今日全部会话（${snap.todayConversations ?? 0} 个）</span>
    <span class="today-val mono"><b>${fmtCny(snap.todayCostCny ?? 0)}</b> · ${fmtTok(snap.todayTokens ?? 0)} tok</span>
  `;
  return solo
    ? `<section class="panel-card today-solo tip-target" data-tip="today">${inner}</section>`
    : `<div class="today-bar tip-target" data-tip="today">${inner}</div>`;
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
        <div class="steps-tabs" role="tablist">
          <button type="button" role="tab" class="tab-btn active" data-action="tab-steps" aria-selected="true">调用流水 (${vm.fullTotal})</button>
          <button type="button" role="tab" class="tab-btn" data-action="tab-models" aria-selected="false">按模型 (${(snap.modelBreakdown || []).length})</button>
        </div>
        <button type="button" class="filter-pill${store.onlyCurrentTurn ? ' active' : ''}" data-action="toggle-only-turn" data-tip="btnOnlyTurn">仅本次</button>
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

export function renderModelsDetailHtml(snap: Snapshot): string {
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

export function renderLiveModulesHtml(snap: Snapshot, store: PanelStore): string {
  const { uiPrefs } = store;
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
        parts.push(renderHeroBlockHtml(snap, uiPrefs.showPriceSub, renderContextBlockHtml(snap, true)));
        i += 1;
      } else {
        parts.push(renderHeroBlockHtml(snap, uiPrefs.showPriceSub, ''));
      }
      continue;
    }

    if (mod === 'context') {
      parts.push(renderContextBlockHtml(snap, false));
      continue;
    }

    if (mod === 'session') {
      if (seamless && next === 'today' && !uiPrefs.showTokenSplit) {
        parts.push(renderSessionBandHtml(snap));
        i += 1;
      } else if (next === 'today') {
        parts.push(renderSessionCardHtml(snap, uiPrefs.showTokenSplit, renderTodayCardHtml(snap, false)));
        i += 1;
      } else {
        parts.push(renderSessionCardHtml(snap, uiPrefs.showTokenSplit, ''));
      }
      continue;
    }

    if (mod === 'today') {
      parts.push(renderTodayCardHtml(snap, true));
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
  const bodyHtml =
    store.activeTab === 'detail'
      ? store.detailTab === 'models'
        ? renderModelsDetailHtml(snap)
        : renderStepsTableHtml(snap, store, true, false)
      : renderLiveModulesHtml(snap, store);
  return `${metaHtml}${bodyHtml}`;
}
