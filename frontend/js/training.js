// 训练参数专页：7 组手风琴参数 + 来源合并冲突 + 参考区间体检 + 下半部分分桶与标签训练量透视

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal } from './ui.js';
import { api } from './api.js';
import { state } from './state.js';
import { familyBadgeClass, categoryBadgeClass, openCategoryModal, openFamilyModal, openTrainBaseModal, trainBaseChipClass, baseHashQuickBtnHtml, baseHashInlineResultHtml, runBaseHashQuickLookup, bindBaseHashInlineActions } from './taxonomy.js';

const SOURCE_BADGE = {
  meta: '<span class="badge badge-green tr-src-badge">内嵌元数据</span>',
  both: '<span class="badge badge-mint tr-src-badge">内嵌+配置</span>',
  config: '<span class="badge badge-blue tr-src-badge">配置文件</span>',
  infer: '<span class="badge badge-gray tr-src-badge">结构推断</span>',
};

const GROUP_IDS = ['network', 'optim', 'steps', 'dataset', 'tags', 'noise', 'other'];

function getFilter(item) {
  if (!item._trainingFilter) item._trainingFilter = { source: 'all', query: '', tagSort: 'count', tagQuery: '' };
  if (item._trainingFilter.tagQuery === undefined) item._trainingFilter.tagQuery = '';
  return item._trainingFilter;
}

function isGroupOpen(item, groupId, idx) {
  if (item._trOpenGroups && Object.prototype.hasOwnProperty.call(item._trOpenGroups, groupId)) {
    return !!item._trOpenGroups[groupId];
  }
  // 默认展开前 2 个核心组
  return idx < 2;
}

export function renderTrainingView(container, item, ctx) {
  const info = item.info;
  if (!info || !container) return;
  const a = info.analysis || {};
  const cache = item._trainingPanelCache;

  if (!cache || cache.infoRef !== info) {
    if (!item._trainingLoading) {
      item._trainingLoading = true;
      item._trainingPanelError = '';
      api('training/get', { path: item.path }).then(res => {
        item._trainingLoading = false;
        if (res && res.ok !== false) {
          item._trainingPanelCache = { data: res, infoRef: item.info };
        } else {
          item._trainingPanelError = (res && res.error) || '读取失败';
        }
        rerenderIfActive(item, ctx);
      }).catch(e => {
        item._trainingLoading = false;
        item._trainingPanelError = e.message || String(e);
        rerenderIfActive(item, ctx);
      });
    }
  }

  const data = item._trainingPanelCache && item._trainingPanelCache.infoRef === info ? item._trainingPanelCache.data : null;
  const filter = getFilter(item);
  const cat = a.category || '未分类';

  const headerHtml = `
    <div class="card" style="padding:14px 18px;margin-bottom:12px;">
      <div class="flex wrap gap-8" style="align-items:center;justify-content:space-between;">
        <div class="flex wrap gap-6" style="align-items:center;">
          <span class="fam-sub-wrap"><span class="badge ${familyBadgeClass(a.base_family)} tr-click-badge" id="tr-badge-fam" title="点击指定底模家族（官方标签）或查看推断依据">${escapeHtml(a.base_family || '未知架构')}${icon('edit', 11)}${a.display_subnote ? `<span class="fam-sub">${escapeHtml(a.display_subnote)}</span>` : ''}</span></span>
          <span class="badge ${categoryBadgeClass(cat)} tr-click-badge" id="tr-badge-cat" title="点击修改用途分类（本地记忆）">${escapeHtml(cat)}${icon('edit', 11)}</span>
          <span class="badge badge-gray">${escapeHtml(a.network_type || '')}</span>
          <button type="button" class="train-base-chip ${trainBaseChipClass(a.train_base_info || {}, a.train_base || '')}" id="tr-badge-train-base" title="训练基底（特调 Checkpoint），点击编辑或按底模哈希反查" style="font-size:11px;padding:2px 9px;">
            <span class="tb-dot"></span><span style="max-width:220px;overflow:hidden;text-overflow:ellipsis;">${a.train_base ? `训练基底：${escapeHtml(a.train_base)}` : '设置训练基底'}</span>
          </button>
        </div>
        <div class="flex wrap gap-6" style="align-items:center;">
          <button class="btn btn-outline btn-sm" type="button" id="tr-add-compare">${icon('columns', 13)}加入对比</button>
          <button class="btn btn-secondary btn-sm" type="button" id="tr-pick-config">${icon('file-text', 13)}关联配置文件…</button>
        </div>
      </div>
      ${data ? renderConfigBarHtml(data, item) : ''}
    </div>
  `;

  if (!data) {
    container.innerHTML = `
      ${headerHtml}
      <div class="card empty-state" style="padding:38px 20px;">
        ${item._trainingPanelError
          ? `<div style="color:var(--red);font-weight:600;">读取训练参数失败：${escapeHtml(item._trainingPanelError)}</div><button class="btn btn-primary btn-sm mt-12" type="button" id="tr-retry-btn">重试</button>`
          : `<div class="flex gap-8 small muted" style="justify-content:center;"><span class="spinner"></span>正在汇总内嵌参数、旁车配置与结构信息…</div>`}
      </div>
    `;
    bindHeaderEvents(container, item, ctx, data);
    container.querySelector('#tr-retry-btn')?.addEventListener('click', () => {
      item._trainingPanelError = '';
      item._trainingPanelCache = null;
      renderTrainingView(container, item, ctx);
    });
    return;
  }

  // ---- 顶部体检与参考区间 ----
  const ck = data.checkup || { metrics: [], reference: null };
  const toneBadge = { green: 'badge-green', blue: 'badge-blue', orange: 'badge-apricot', gray: 'badge-gray' };
  const checkupHtml = `
    <div class="card" id="tr-checkup-card" style="margin-bottom:12px;">
      <div class="card-header" style="padding-bottom:8px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('sparkles', 15)}</span>训练参数体检与参考区间</h3>
        <span class="card-subtitle">社区常见经验参考 · 非硬性标准</span>
      </div>
      <div class="tr-check-grid">
        ${(ck.metrics || []).map(m => `
          <div class="tr-check-item tone-${m.tone}" title="${escapeAttr(m.note || '')}">
            <div class="tr-check-head"><span class="tr-check-label">${escapeHtml(m.label)}</span><span class="badge ${toneBadge[m.tone] || 'badge-gray'}" style="font-size:10px;padding:1px 6px;">${escapeHtml(m.badge_text)}</span></div>
            <div class="tr-check-val">${escapeHtml(m.value_text)}</div>
            <div class="tr-check-note">${escapeHtml(m.note || '')}</div>
          </div>
        `).join('')}
      </div>
      ${ck.reference ? `
        <div class="tiny tertiary mt-8" style="border-top:1px dashed var(--border-hairline);padding-top:8px;">
          <b>${escapeHtml(ck.reference.label)}</b>常见参考区间：学习率 <span class="mono">${escapeHtml(ck.reference.lr_text)}</span> · Rank <span class="mono">${escapeHtml(ck.reference.dim_text)}</span> · 步数 <span class="mono">${escapeHtml(ck.reference.steps_text)}</span>
          ${ck.reference.note ? `<div class="mt-4" style="margin-top:3px;">${escapeHtml(ck.reference.note)}${ck.reference.source_note ? ' ' + escapeHtml(ck.reference.source_note) : ''}</div>` : ''}
        </div>
      ` : `
        <div class="tiny tertiary mt-8">当前底模家族暂未配置专属参考区间，以上数值均来自文件内嵌或配置文件如实记录。</div>
      `}
      <details class="fold-card" style="margin:8px 0 0;box-shadow:none;">
        <summary><span class="tiny">展开查看结构推断与底模家族判定依据</span><span class="tiny tertiary">${icon('chevron-down', 13)}</span></summary>
        <div class="fold-content">
          ${(a.base_evidence || []).length ? `<ul class="evidence-list mb-12">${a.base_evidence.map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : ''}
          ${(a.network_evidence || []).length ? `<ul class="evidence-list">${a.network_evidence.map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : ''}
        </div>
      </details>
    </div>
  `;

  const nonInferCount = (data.groups || []).reduce((acc, g) => acc + g.rows.filter(r => r.source !== 'infer').length, 0);
  const noParamsHint = nonInferCount === 0 ? `
    <div class="tr-inline-hint">
      ${icon('info', 14)}<span>未检测到内嵌训练参数，也未找到旁车训练配置（下方仅有结构推断参数）。可点击「关联配置文件…」手动选择 config.yaml / train.toml / adapter_config.json。</span>
    </div>
  ` : '';

  const extraTips = Array.isArray(data.extra_tips) ? data.extra_tips.filter(Boolean) : [];
  const extraTipsHtml = extraTips.map(t => `
    <div class="tr-inline-hint" style="margin-bottom:8px;">${icon('info', 14)}<span>${escapeHtml(t)}</span></div>
  `).join('');

  container.innerHTML = `
    ${headerHtml}
    ${checkupHtml}
    ${extraTipsHtml}
    ${noParamsHint}
    <div class="flex wrap gap-8 mb-12" style="align-items:center;justify-content:space-between;padding:0 2px;">
      <div class="flex wrap gap-8" style="align-items:center;">
        <div class="segmented seg-sm" id="tr-source-seg">
          ${[['all', '全部'], ['meta', '内嵌'], ['config', '配置'], ['infer', '推断']].map(([k, t]) => `
            <button type="button" class="seg-btn ${filter.source === k ? 'active' : ''}" data-tr-src="${k}">${t}</button>
          `).join('')}
        </div>
        <div class="flex gap-4">
          <button class="btn btn-ghost btn-sm" type="button" id="tr-expand-all" style="padding:3px 7px;font-size:11.5px;">全部展开</button>
          <button class="btn btn-ghost btn-sm" type="button" id="tr-collapse-all" style="padding:3px 7px;font-size:11.5px;">全部收起</button>
        </div>
      </div>
      <div class="search-box" style="max-width:280px;min-width:180px;">
        <span class="search-icon">${icon('search', 13)}</span>
        <input type="text" id="tr-filter-input" class="input input-sm" placeholder="筛选参数名称或数值…" value="${escapeAttr(filter.query || '')}" autocomplete="off">
      </div>
    </div>
    <div id="tr-groups-host">${renderGroupsInnerHtml(item, data, filter)}</div>
    <div id="tr-insight-host">${renderInsightPanelsHtml(data, filter, item)}</div>
  `;

  bindHeaderEvents(container, item, ctx, data);
  bindGroupEvents(container, item, ctx, data, filter);

  container.querySelectorAll('[data-tr-src]').forEach(btn => {
    btn.addEventListener('click', () => {
      filter.source = btn.getAttribute('data-tr-src');
      renderTrainingView(container, item, ctx);
    });
  });

  container.querySelector('#tr-expand-all')?.addEventListener('click', () => {
    if (!item._trOpenGroups) item._trOpenGroups = {};
    for (const gid of GROUP_IDS) item._trOpenGroups[gid] = true;
    refreshGroupsHost(container, item, ctx, data, filter);
  });
  container.querySelector('#tr-collapse-all')?.addEventListener('click', () => {
    if (!item._trOpenGroups) item._trOpenGroups = {};
    for (const gid of GROUP_IDS) item._trOpenGroups[gid] = false;
    refreshGroupsHost(container, item, ctx, data, filter);
  });

  const finput = container.querySelector('#tr-filter-input');
  finput?.addEventListener('input', () => {
    filter.query = finput.value;
    refreshGroupsHost(container, item, ctx, data, filter);
  });

  bindInsightEvents(container, item, ctx, data, filter);
}

function rerenderIfActive(item, ctx) {
  const liveContent = document.getElementById('content');
  if (liveContent && state.activePath === item.path && state.activeTab === 'training') {
    renderTrainingView(liveContent, item, ctx);
  }
}

function refreshGroupsHost(container, item, ctx, data, filter) {
  const host = container.querySelector('#tr-groups-host');
  if (!host) return;
  host.innerHTML = renderGroupsInnerHtml(item, data, filter);
  bindGroupEvents(host, item, ctx, data, filter);
}

function bindGroupEvents(scope, item, ctx, data, filter) {
  scope.querySelectorAll('details.tr-group-details').forEach(det => {
    det.addEventListener('toggle', () => {
      if (!det.isConnected) return;
      if (!item._trOpenGroups) item._trOpenGroups = {};
      item._trOpenGroups[det.getAttribute('data-tr-group')] = det.open;
    });
  });
  scope.querySelector('#btn-tr-edit-base')?.addEventListener('click', (e) => {
    e.stopPropagation();
    openTrainBaseModal(item, ctx);
  });
  scope.querySelector('#btn-tr-quick-base-lookup')?.addEventListener('click', (e) => {
    e.stopPropagation();
    runBaseHashQuickLookup(item, ctx);
  });
  bindBaseHashInlineActions(scope, item, ctx);
}

function renderGroupsInnerHtml(item, data, filter) {
  const q = (filter.query || '').trim().toLowerCase();
  const sourceMatch = (r) => {
    if (filter.source === 'meta') return r.source === 'meta' || r.source === 'both';
    if (filter.source === 'config') return r.source === 'config' || r.source === 'both';
    if (filter.source === 'infer') return r.source === 'infer';
    return true;
  };
  const queryMatch = (r) => {
    if (!q) return true;
    const hay = `${r.label} ${r.key} ${r.canonical} ${r.source_field_key || ''} ${r.value_text} ${r.full_value_text || ''}`.toLowerCase();
    return hay.includes(q);
  };

  const groupHtmls = (data.groups || []).map((g, idx) => {
    const rows = g.rows.filter(r => sourceMatch(r) && queryMatch(r));
    // 第 1 组底部嵌入训练基底（特调）信息条 + Rank 分布与模块覆盖条形图（筛选「全部」或无过滤词时）
    const networkExtra = (g.id === 'network' && filter.source === 'all' && !q) ? renderNetworkExtraHtml(data) : '';
    let trainBaseExtra = '';
    if (g.id === 'network' && filter.source === 'all' && !q) {
      const a = item.info.analysis || {};
      const tbi = a.train_base_info || {};
      const tbText = a.train_base || '';
      const rawBasePath = tbi.config_base_model || tbi.raw_sd_model_name || '';
      trainBaseExtra = `
        <div class="tb-train-info-bar" style="margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--bg-fill);border:0.5px solid var(--border-hairline);">
          <div class="flex wrap" style="justify-content:space-between;align-items:center;gap:8px;">
            <div class="flex wrap gap-6" style="align-items:center;min-width:0;">
              <span class="small bold" style="font-weight:500;">训练基底（特调来源）</span>
              <span class="train-base-chip ${trainBaseChipClass(tbi, tbText)}" style="cursor:default;" title="${escapeAttr(tbi.source_label || '')}"><span class="tb-dot"></span><span>${tbText ? escapeHtml(tbText) : '未识别'}</span></span>
              ${tbi.source_label ? `<span class="tiny tertiary">来源：${escapeHtml(tbi.source_label)}${tbi.based_on ? ` · 底层：${escapeHtml(tbi.based_on)}` : ''}</span>` : ''}
            </div>
            <div class="flex gap-4">
              ${baseHashQuickBtnHtml(item, 'btn-tr-quick-base-lookup')}
              <button type="button" class="btn btn-ghost btn-sm" id="btn-tr-edit-base" style="font-size:11px;padding:2px 8px;">${icon('edit', 11)}编辑基底</button>
            </div>
          </div>
          ${rawBasePath ? `<div class="tiny tertiary mono mt-4" style="margin-top:4px;word-break:break-all;" title="配置/内嵌记录的原始底模路径">底模路径/名称：${escapeHtml(rawBasePath)}</div>` : ''}
          ${baseHashInlineResultHtml(item)}
        </div>
      `;
    }
    const isFiltering = filter.source !== 'all' || !!q;
    if (!rows.length && !networkExtra && isFiltering) return '';
    const conflictCount = rows.filter(r => r.has_conflict).length;
    const isOpen = isGroupOpen(item, g.id, idx);
    return `
      <details class="card tr-group-details" data-tr-group="${escapeAttr(g.id)}" ${isOpen ? 'open' : ''}>
        <summary class="tr-group-summary">
          <span class="tr-group-title">${icon('chevron-right', 14)}${escapeHtml(g.title)} <span class="tiny tertiary" style="font-weight:400;">（${rows.length} 项）</span></span>
          <span class="flex gap-6" style="align-items:center;">
            ${conflictCount ? `<span class="badge badge-apricot" style="font-size:10.5px;">${conflictCount} 处配置不同</span>` : ''}
          </span>
        </summary>
        <div class="tr-group-body">
          ${rows.length ? `<div class="kv-grid tr-kv-grid">${rows.map(r => renderRowHtml(r)).join('')}</div>` : (networkExtra ? '' : '<div class="tiny tertiary" style="padding:10px 0;">内嵌元数据与旁车配置暂未记录该组参数（可关联训练配置文件补全）。</div>')}
          ${trainBaseExtra}
          ${networkExtra}
        </div>
      </details>
    `;
  }).join('');

  return groupHtmls || `<div class="card empty-state" style="padding:26px;"><div class="small muted">没有符合当前来源与关键词筛选条件的参数。</div></div>`;
}

function renderNetworkExtraHtml(data) {
  const rankDist = data.rank_distribution || [];
  const mg = data.module_groups || {};
  const mgItems = [
    ['UNet', mg.unet], ['DiT / Transformer', mg.dit], ['文本编码器 1', mg.te1],
    ['文本编码器 2', mg.te2], ['LLM 条件器', mg.llm_adapter], ['VAE', mg.vae], ['其他', mg.other],
  ].filter(([, v]) => v > 0);
  if (!rankDist.length && !mgItems.length) return '';
  return `
    <div class="tr-sub-panel" style="margin-top:12px;border-top:1px dashed var(--border-hairline);padding-top:12px;">
      <div class="grid-2" style="gap:16px;">
        <div>
          <div class="tiny bold muted mb-8">张量实测 Rank 分布</div>
          ${rankDist.length ? rankDist.slice(0, 8).map(r => `
            <div class="bar-row">
              <span class="bar-label">Rank ${r.rank}</span>
              <div class="bar-track"><div class="bar-fill" style="width:${Math.max(2, r.ratio)}%"></div></div>
              <span class="bar-value">${r.modules} 层 (${r.ratio}%)</span>
            </div>
          `).join('') : '<div class="tiny tertiary">未读取到标准低秩矩阵</div>'}
        </div>
        <div>
          <div class="tiny bold muted mb-8">模块覆盖分布（实测模块对数）</div>
          <div class="flex wrap gap-6">${mgItems.map(([k, v]) => `<span class="badge badge-blue">${escapeHtml(k)}：${v}</span>`).join('')}</div>
        </div>
      </div>
    </div>
  `;
}

// ---------------- 下半部分：分桶、数据集子集与标签训练量透视 ----------------

function renderInsightPanelsHtml(data, filter, item) {
  const bk = data.buckets || { items: [] };
  const dss = data.datasets || [];
  const ti = data.tag_insight || {};
  const threshold = Number(state.config.coverageThreshold || ti.threshold || 80);

  // 左卡：分桶与数据集
  const leftCard = (bk.available || dss.length) ? `
    <div class="card" style="margin-bottom:0;">
      <div class="card-header" style="padding-bottom:8px;">
        <h3 class="card-title">数据集分桶与样本透视</h3>
        ${bk.total ? `<span class="card-subtitle">共 ${bk.total} 张</span>` : ''}
      </div>
      <div class="tiny bold muted mb-8">分辨率分桶分布</div>
      ${bk.available ? bk.items.map(b => `
        <div class="bar-row">
          <span class="bar-label mono" style="width:94px;font-size:11.5px;">${escapeHtml(b.label)}</span>
          <div class="bar-track"><div class="bar-fill" style="width:${Math.max(1.5, b.ratio)}%"></div></div>
          <span class="bar-value">${b.ratio}% · ${b.count}</span>
        </div>
      `).join('') : `<div class="tiny tertiary mb-12">未内嵌 ss_bucket_info 分桶明细，基准分辨率见上方「分辨率、分桶与数据集」组。</div>`}
      ${dss.length ? `
        <div class="tiny bold muted mb-8 mt-12" style="margin-top:12px;">数据集子集与 repeat 权重</div>
        <div class="tr-dataset-table-wrap">
          <table class="tr-mini-table">
            <thead><tr><th>子集文件夹</th><th>图片数</th><th>Repeat</th><th>每轮样本曝光</th></tr></thead>
            <tbody>
              ${dss.slice(0, 12).map(d => `
                <tr>
                  <td class="ellipsis" style="max-width:160px;" title="${escapeAttr(d.name)}">${escapeHtml(d.name)}</td>
                  <td>${d.img_count !== null && d.img_count !== undefined ? d.img_count : '—'}</td>
                  <td>${d.repeat || 1}</td>
                  <td>${d.epoch_samples !== null && d.epoch_samples !== undefined ? d.epoch_samples : '—'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      ` : ''}
    </div>
  ` : '';

  // 右卡：标签训练量透视
  const rightCard = ti.available ? `
    <div class="card" style="margin-bottom:0;${!leftCard ? 'grid-column:1 / -1;' : ''}" id="tr-tag-insight-card">
      <div class="card-header" style="padding-bottom:8px;">
        <h3 class="card-title">标签训练量透视</h3>
        <div class="flex wrap gap-6">
          <span class="badge badge-gray">共 ${ti.total_unique_tags} 个标签</span>
          <span class="badge badge-green">常驻词（≥${threshold}%）${countResidentTags(ti, threshold)} 个</span>
        </div>
      </div>
      <div class="flex wrap gap-8 mb-8" style="align-items:center;justify-content:space-between;">
        <div class="segmented seg-sm">
          ${[['count', '出现次数'], ['coverage', '覆盖率'], ['exposure', '每 Epoch 训练次数']].map(([k, t]) => `<button type="button" class="seg-btn ${filter.tagSort === k ? 'active' : ''}" data-tr-tagsort="${k}">${t}</button>`).join('')}
        </div>
        <input type="text" id="tr-tag-insight-q" class="input input-sm" style="max-width:170px;width:170px;font-size:11.5px;" placeholder="过滤标签…" value="${escapeAttr(filter.tagQuery || '')}" autocomplete="off">
      </div>
      <div id="tr-tag-insight-body">${renderTagInsightRowsHtml(ti, filter, threshold)}</div>
    </div>
  ` : '';

  if (!leftCard && !rightCard) return '';
  return `<div class="mt-16"><div class="grid-2" style="gap:12px;align-items:start;">${leftCard}${rightCard}</div></div>`;
}

function countResidentTags(ti, threshold) {
  return (ti.items || []).filter(x => !x.blacklisted && x.coverage !== null && x.coverage !== undefined && x.coverage >= threshold).length;
}

function renderTagInsightRowsHtml(ti, filter, threshold) {
  const tq = (filter.tagQuery || '').trim().toLowerCase();
  let list = (ti.items || []).filter(x => !x.blacklisted);
  if (tq) list = list.filter(x => x.tag.toLowerCase().includes(tq));

  if (filter.tagSort === 'coverage') list.sort((a, b) => (b.coverage || 0) - (a.coverage || 0) || b.count - a.count);
  else if (filter.tagSort === 'exposure') list.sort((a, b) => b.epoch_exposures - a.epoch_exposures || b.count - a.count);
  else list.sort((a, b) => b.count - a.count || (b.coverage || 0) - (a.coverage || 0));

  const top = list.slice(0, 40);
  if (!top.length) return `<div class="tiny tertiary" style="padding:16px 0;">没有匹配的标签。</div>`;
  const maxVal = Math.max(...top.map(x => filter.tagSort === 'exposure' ? x.epoch_exposures : (filter.tagSort === 'coverage' ? (x.coverage || 0) : x.count)), 1);

  return `
    <div class="tr-tag-perspective-table">
      <div class="tr-tp-head">
        <span>标签名（点击加入拼装栏）</span><span>次数</span><span>覆盖率</span><span>每轮估算</span><span>子集</span>
      </div>
      ${top.map(x => {
        const v = filter.tagSort === 'exposure' ? x.epoch_exposures : (filter.tagSort === 'coverage' ? (x.coverage || 0) : x.count);
        const pct = Math.max(3, Math.round(v * 100 / maxVal));
        const isResident = x.coverage !== null && x.coverage !== undefined && x.coverage >= threshold;
        return `
          <div class="tr-tp-row" title="${escapeAttr(x.tag)} · 分布 ${x.folders || 1} 个子集${ti.has_repeats ? ` · repeat 加权每轮约 ${x.epoch_exposures}` : ''}">
            <div class="tr-tp-name">
              <span class="tr-tp-bar" style="width:${pct}%;${isResident ? '' : 'opacity:0.32;'}"></span>
              <button type="button" class="tr-tag-link ellipsis" data-tr-add-tag="${escapeAttr(x.tag)}" title="点击加入提示词拼装栏：${escapeAttr(x.tag)}">${escapeHtml(x.tag)}</button>
            </div>
            <span class="mono">${x.count}</span>
            <span class="mono">${x.coverage !== null && x.coverage !== undefined ? x.coverage + '%' : '—'}</span>
            <span class="mono bold" style="${ti.has_repeats ? 'color:var(--accent-bright);' : ''}">${x.epoch_exposures}</span>
            <span class="mono tertiary">${x.folders || 1}</span>
          </div>
        `;
      }).join('')}
    </div>
    <div class="tiny tertiary mt-8">
      显示前 ${top.length} / ${list.length} 个匹配标签 · 常驻词底色较深（覆盖率 ≥ ${threshold}%）。
      每轮估算口径：${ti.has_repeats ? 'Σ(各子集出现次数 × 子集 repeat)，已按子集重复次数加权' : '当前未设置非 1 的 repeat 倍数，退化为按总出现次数计算'}。
    </div>
  `;
}

function bindInsightEvents(container, item, ctx, data, filter) {
  const scope = container.querySelector('#tr-insight-host') || container;

  const rebindTagBody = () => {
    const body = scope.querySelector('#tr-tag-insight-body');
    const ti = (data && data.tag_insight) || {};
    const threshold = Number(state.config.coverageThreshold || ti.threshold || 80);
    if (!body) return;
    body.innerHTML = renderTagInsightRowsHtml(ti, filter, threshold);
    bindTagLinks(body);
  };

  const bindTagLinks = (rootEl) => {
    rootEl.querySelectorAll('[data-tr-add-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        const tag = btn.getAttribute('data-tr-add-tag');
        const added = ctx.mergeTagsIntoPrompt(item, [tag]);
        toast(added ? `已加入提示词拼装栏：${tag}` : `该标签已在拼装栏中：${tag}`, added ? 'success' : 'info', 1800);
        if (typeof ctx.updatePromptCountHint === 'function') ctx.updatePromptCountHint(item.selectedTags.length);
      });
    });
  };

  scope.querySelectorAll('[data-tr-tagsort]').forEach(btn => {
    btn.addEventListener('click', () => {
      filter.tagSort = btn.getAttribute('data-tr-tagsort');
      scope.querySelectorAll('[data-tr-tagsort]').forEach(b => b.classList.toggle('active', b.getAttribute('data-tr-tagsort') === filter.tagSort));
      rebindTagBody();
    });
  });

  const tqInp = scope.querySelector('#tr-tag-insight-q');
  tqInp?.addEventListener('input', () => {
    filter.tagQuery = tqInp.value;
    rebindTagBody();
  });

  bindTagLinks(scope);
}

// ---------------- 配置文件栏与顶栏按钮 ----------------

function renderConfigBarHtml(data, item) {
  const kindText = {
    manual: '手动关联', same_stem: '同名配置自动关联', auto_common: '目录配置自动关联', disabled: '已关闭配置关联', none: '未关联配置',
  }[data.config_source_kind] || '';

  const cands = data.config_candidates || [];
  const annCfg = item.info.annotation && item.info.annotation.config_file;
  const opts = [`<option value="__auto__" ${!annCfg && data.config_source_kind !== 'disabled' ? 'selected' : ''}>自动探测（${data.config_file_name ? escapeHtml(data.config_file_name) : '未匹配'}）</option>`];
  opts.push(`<option value="none" ${annCfg === 'none' ? 'selected' : ''}>不关联旁车配置</option>`);
  for (const c of cands) {
    const sel = data.config_file && c.path.toLowerCase() === data.config_file.toLowerCase() ? 'selected' : '';
    opts.push(`<option value="${escapeAttr(c.path)}" ${sel}>${escapeHtml(c.name)}（${escapeHtml(c.kind_label)}）</option>`);
  }
  if (annCfg && annCfg !== 'none' && data.config_file) {
    if (!cands.some(c => c.path.toLowerCase() === data.config_file.toLowerCase())) {
      opts.push(`<option value="${escapeAttr(data.config_file)}" selected>${escapeHtml(data.config_file_name)}（手动关联）</option>`);
    }
  }

  return `
    <div class="tr-config-strip ${data.config_error ? 'has-err' : ''}">
      <div class="flex wrap gap-8" style="align-items:center;min-width:0;flex:1;">
        ${icon(data.config_file && !data.config_error ? 'check-circle' : (data.config_error ? 'alert-triangle' : 'info'), 13)}
        ${data.config_file && !data.config_error ? `
          <span>配置文件 <b>${escapeHtml(data.config_file_name)}</b> <span class="tiny tertiary">（${kindText} · ${data.config_key_count} 个字段）</span></span>
          <span class="tiny tertiary mono" title="${escapeAttr(data.config_file)}">${escapeHtml(shortPathMid(data.config_file, 42))}</span>
        ` : (data.config_error ? `<span style="color:var(--orange-text);">配置读取失败：${escapeHtml(data.config_error)}</span>` : `<span class="muted">未使用旁车配置${cands.length ? `（同目录有 ${cands.length} 个候选，未自动套用以防误配）` : ''}</span>`)}
      </div>
      <div class="flex gap-6" style="align-items:center;flex-shrink:0;">
        <select class="input input-sm" id="tr-config-select" style="max-width:245px;font-size:11.5px;" title="选择关联的训练配置文件">${opts.join('')}</select>
        <button class="btn btn-ghost btn-sm" type="button" id="tr-pick-config-inline" style="font-size:11.5px;padding:3px 8px;">浏览…</button>
      </div>
    </div>
    ${data.config_warning ? `<div class="tiny mt-8" style="color:var(--orange-text);">${escapeHtml(data.config_warning)}</div>` : ''}
  `;
}

function bindHeaderEvents(container, item, ctx, data) {
  container.querySelector('#tr-badge-fam')?.addEventListener('click', () => openFamilyModal(item, ctx));
  container.querySelector('#tr-badge-cat')?.addEventListener('click', () => openCategoryModal(item, ctx));
  container.querySelector('#tr-badge-train-base')?.addEventListener('click', () => openTrainBaseModal(item, ctx));
  container.querySelector('#tr-add-compare')?.addEventListener('click', () => {
    if (typeof ctx.addLocalToCompare === 'function') ctx.addLocalToCompare(item.path, { openAfter: true, ctx });
  });

  const pickConfig = async () => {
    try {
      const r = await api('dialog', { kind: 'pick_config', options: { directory: item.path.replace(/[\\/][^\\/]+$/, '') } });
      if (r.native_unavailable) {
        openModal({
          title: '手动输入训练配置文件路径',
          bodyHTML: `<input type="text" id="tr-manual-cfg-inp" class="input input-sm mono" placeholder="D:\\训练\\config.yaml（支持 yaml / toml / json）">`,
          footerHTML: `<button class="btn btn-secondary" type="button" id="mc-c">取消</button><button class="btn btn-primary" type="button" id="mc-ok">关联</button>`,
          onMount: (rt, close) => {
            rt.querySelector('#mc-c').addEventListener('click', () => close());
            rt.querySelector('#mc-ok').addEventListener('click', async () => {
              const v = rt.querySelector('#tr-manual-cfg-inp').value.trim();
              if (!v) return;
              close();
              await applyConfigChoice(item, ctx, v);
            });
          },
        });
        return;
      }
      if (r.ok === false) { toast(r.error || '打开对话框失败', 'error'); return; }
      if (r.paths && r.paths.length) await applyConfigChoice(item, ctx, r.paths[0]);
    } catch (e) {
      toast(`选择配置文件失败：${e.message}`, 'error');
    }
  };

  container.querySelector('#tr-pick-config')?.addEventListener('click', pickConfig);
  container.querySelector('#tr-pick-config-inline')?.addEventListener('click', pickConfig);

  const sel = container.querySelector('#tr-config-select');
  sel?.addEventListener('change', async () => {
    const val = sel.value;
    if (val === '__auto__') await applyConfigChoice(item, ctx, '');
    else if (val) await applyConfigChoice(item, ctx, val);
  });
}

async function applyConfigChoice(item, ctx, configPath) {
  try {
    const res = await api('annotations/update', { path: item.path, config_file: configPath });
    if (res.ok === false) throw new Error(res.error || '关联失败');
    if (res.fresh && typeof ctx.applyAnnotationFresh === 'function') {
      ctx.applyAnnotationFresh(item, res.fresh);
    }
    item._trainingPanelCache = null;
    toast(configPath ? '已关联训练配置文件（本地记忆，不改模型文件）' : '已恢复自动探测配置文件', 'success', 2200);
    rerenderIfActive(item, ctx);
  } catch (e) {
    toast(`保存配置关联失败：${e.message}`, 'error');
  }
}

function renderRowHtml(r) {
  const valHtml = r.kv && r.kv.length ? `
    <details class="tr-kv-details">
      <summary>${escapeHtml(r.value_text)} <span class="tiny tertiary">（展开键值表）</span></summary>
      <div class="tr-mini-kv">${r.kv.map(kv => `<div class="tr-mini-kv-row"><span class="mono">${escapeHtml(kv.k)}</span><span>${escapeHtml(kv.v)}</span></div>`).join('')}</div>
    </details>
  ` : `<span class="tr-val-text" title="${escapeAttr(r.full_value_text && r.full_value_text !== r.value_text ? r.full_value_text : '')}">${escapeHtml(r.value_text)}</span>`;

  return `
    <div class="kv-row tr-kv-row" data-canon="${escapeAttr(r.canonical)}">
      <div class="tr-key-col">
        <span class="kv-key" title="${escapeAttr(r.hint || r.label)}">${escapeHtml(r.label)}</span>
        ${r.source_field_key ? `<span class="tr-sub-key mono">${escapeHtml(r.source_field_key)}</span>` : ''}
      </div>
      <div class="tr-val-col">
        <div class="tr-val-main">
          <div class="tr-val-wrap">${valHtml}</div>
          ${SOURCE_BADGE[r.source] || ''}
        </div>
        ${r.has_conflict ? `<div class="tr-conflict-note">${icon('alert-triangle', 11)}<span>${escapeHtml(r.conflict_text)}</span></div>` : ''}
        ${r.extra_note ? `<div class="tiny tertiary mt-4">${escapeHtml(r.extra_note)}</div>` : ''}
      </div>
    </div>
  `;
}

function shortPathMid(p, maxLen = 52) {
  const s = String(p || '');
  if (s.length <= maxLen) return s;
  const parts = s.split(/[\\/]/);
  if (parts.length <= 2) return s.slice(0, Math.floor(maxLen * 0.4)) + '…' + s.slice(-Math.ceil(maxLen * 0.5));
  const last = parts[parts.length - 1];
  const parent = parts[parts.length - 2] || '';
  const cand = `${parts[0]}\\…\\${parent}\\${last}`;
  return cand.length > maxLen + 8
    ? `${parts[0]}\\…\\${last.slice(-Math.max(10, maxLen - parts[0].length - 5))}`
    : cand;
}
