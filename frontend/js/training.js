// 训练参数专页：内嵌参数与样本规模 | 能量与精度 | 结构解剖 | 版本对比
// 只展示 LoRA 文件自身的内嵌字段与当前文件权重张量实测结果，只报客观数值与结构事实。
import { icon } from './icons.js';
import { escapeHtml, escapeAttr } from './ui.js';
import { api } from './api.js';
import { state } from './state.js';
import { openCategoryModal, openFamilyModal, openTrainBaseModal, categoryBadgeClass, familyBadgeClass, trainBaseChipClass } from './taxonomy.js';

function baseName(p) {
  const s = String(p || '');
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i >= 0 ? s.slice(i + 1) : s;
}

function shortText(s, maxLen) {
  const str = String(s || '');
  return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
}

// 异步数据返回时校验当前训练视图是否仍为激活状态且容器仍挂载在 DOM 中
function isViewAlive(item, root) {
  return !!root && root.isConnected && state.activePath === item.path && state.activeTab === 'training';
}

const SOURCE_LABELS = {
  meta: '内嵌',
  infer: '张量实测',
  config: '内嵌',
};

function formatVal(val) {
  if (val === null || val === undefined || val === '') return '';
  if (typeof val === 'boolean') return val ? 'true' : 'false';
  if (typeof val === 'object') return JSON.stringify(val);
  const s = String(val);
  return s.length > 96 ? s.slice(0, 96) + '…' : s;
}

function numText(v, digits = 4) {
  if (v === null || v === undefined || v === '') return '—';
  if (typeof v === 'number') {
    if (Number.isInteger(v)) return v.toLocaleString();
    return Number(v.toFixed(digits)).toString();
  }
  return String(v);
}

function badgeSource(row) {
  if (row.source === 'infer') return '<span class="tiny tertiary" style="font-size:10.5px;white-space:nowrap;">张量实测</span>';
  if (row.source_label === '内嵌配置') return '<span class="tiny tertiary" style="font-size:10.5px;white-space:nowrap;" title="来自文件内嵌配置对象">内嵌配置</span>';
  return '';
}

function renderRowHtml(row) {
  const hasKv = Array.isArray(row.kv) && row.kv.length > 0;
  const hasFullMore = row.full_value_text && row.full_value_text !== row.value_text && !row.kv;
  const hasDetail = hasKv || !!row.extra_note || !!row.hint || hasFullMore || !!row.conflict_text;
  const valText = row.value_text || formatVal(row.value);
  const fullTip = (row.full_value_text && row.full_value_text.length <= 600) ? row.full_value_text : valText;
  return `
    <div class="tr-row ${hasDetail ? 'expandable' : ''}" data-row-canon="${escapeAttr(row.canonical || '')}" data-row-key="${escapeAttr(row.key || '')}">
      <div class="tr-row-main">
        <div class="tr-row-label-wrap">
          <span class="tr-row-label" title="${escapeAttr(row.hint || row.label)}">${escapeHtml(row.label)}</span>
          ${row.source_field_key && row.source_field_key !== row.label ? `<span class="tiny tertiary mono tr-key-hint">${escapeHtml(row.source_field_key)}</span>` : ''}
        </div>
        <div class="tr-row-right">
          <span class="tr-row-value" title="${escapeAttr(fullTip)}">${escapeHtml(valText)}</span>
          ${badgeSource(row)}
          ${hasDetail ? `<span class="tr-caret">›</span>` : '<span style="width:12px;"></span>'}
        </div>
      </div>
      <div class="tr-row-detail" hidden>
        ${row.hint ? `<div class="tiny muted" style="line-height:1.6;margin-bottom:6px;">${escapeHtml(row.hint)}</div>` : ''}
        ${hasFullMore ? `<div class="tiny mono tertiary" style="line-height:1.6;margin-bottom:6px;word-break:break-all;max-height:180px;overflow:auto;">${escapeHtml(row.full_value_text)}</div>` : ''}
        ${row.extra_note ? `<div class="tiny tertiary mono" style="line-height:1.6;margin-bottom:6px;word-break:break-all;">${escapeHtml(row.extra_note)}</div>` : ''}
        ${row.conflict_text ? `<div class="tiny mono tertiary" style="line-height:1.6;margin-bottom:6px;word-break:break-all;">${escapeHtml(row.conflict_text)}</div>` : ''}
        ${hasKv ? `
          <div class="kv-mini-table">
            ${row.kv.slice(0, 80).map(kv => `<div class="kv-row" style="padding:4px 0;"><span class="kv-key mono small">${escapeHtml(String(kv.k ?? kv.key ?? ''))}</span><span class="kv-val mono small" style="text-align:right;word-break:break-all;max-width:68%;">${escapeHtml(String(kv.v !== undefined ? kv.v : (kv.value ?? '')))}</span></div>`).join('')}
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function bindRowExpansion(root) {
  root.querySelectorAll('.tr-row.expandable').forEach(el => {
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      const det = el.querySelector('.tr-row-detail');
      const caret = el.querySelector('.tr-caret');
      if (!det) return;
      det.hidden = !det.hidden;
      if (caret) caret.textContent = det.hidden ? '›' : '⌄';
    });
  });
}

function renderSampleScaleCard(ss) {
  if (!ss) return '';
  const hasImgs = ss.images !== null && ss.images !== undefined;
  let mainHtml = '';
  if (hasImgs) {
    mainHtml = `
      <div class="ss-main-num">${numText(ss.images)}<span class="ss-unit">张</span></div>
      <div class="ss-main-sub">${escapeHtml(ss.images_label || '样本规模')}</div>
    `;
  } else if (ss.images_kind === 'epoch_only' && ss.epoch_samples !== null && ss.epoch_samples !== undefined) {
    mainHtml = `
      <div class="ss-main-num">${numText(ss.epoch_samples)}<span class="ss-unit">/ 轮</span></div>
      <div class="ss-main-sub">每轮样本数（原图张数未记录）</div>
    `;
  } else {
    mainHtml = `
      <div class="ss-main-num" style="font-size:28px;color:var(--text-tertiary);">未记录</div>
      <div class="ss-main-sub">内嵌字段与文件名中无可用规模记录</div>
    `;
  }

  const miniStats = [];
  if (ss.epoch_samples !== null && ss.epoch_samples !== undefined) {
    miniStats.push({ label: '每轮样本数', val: numText(ss.epoch_samples) });
  }
  if (ss.batch_size !== null && ss.batch_size !== undefined) {
    miniStats.push({ label: ss.batch_assumed ? '批次（未记录按 1）' : '批次大小', val: numText(ss.batch_size) });
  }
  if (ss.grad_accum !== null && ss.grad_accum !== undefined) {
    miniStats.push({ label: ss.grad_accum_assumed ? '梯度累积（默认 1）' : '梯度累积', val: numText(ss.grad_accum) });
  }
  if (ss.repeat !== null && ss.repeat !== undefined) {
    miniStats.push({ label: '子集重复次数 repeat', val: numText(ss.repeat) });
  }
  if (ss.saved_steps !== null && ss.saved_steps !== undefined) {
    miniStats.push({ label: '内嵌保存步数', val: numText(ss.saved_steps) });
  }

  const subs = Array.isArray(ss.subsets) ? ss.subsets : [];
  return `
    <div class="card" id="sample-scale-card">
      <div class="card-header" style="margin-bottom:12px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('layers', 16)}</span>样本规模</h3>
        <span class="card-subtitle">仅依据内嵌字段与文件名记录推算</span>
      </div>
      <div class="ss-hero-row">
        <div class="ss-hero-left">${mainHtml}</div>
        ${miniStats.length ? `
          <div class="ss-mini-grid">
            ${miniStats.map(m => `<div class="ss-mini-item"><div class="tiny tertiary">${escapeHtml(m.label)}</div><div class="ss-mini-val mono">${escapeHtml(m.val)}</div></div>`).join('')}
          </div>
        ` : ''}
      </div>
      ${ss.calc ? `<div class="ss-calc">${escapeHtml(ss.calc)}</div>` : ''}
      ${subs.length ? `
        <details class="ss-sub-details">
          <summary>内嵌数据集子集记录（${subs.length} 组）</summary>
          <div class="table-wrap mt-8" style="max-height:240px;overflow:auto;">
            <table class="tr-mini-table">
              <thead><tr><th>子集名称</th><th>repeat</th><th>原图张数</th><th>每轮样本</th></tr></thead>
              <tbody>
                ${subs.map(s => `<tr>
                  <td class="mono small">${escapeHtml(String(s.name || '—'))}</td>
                  <td class="mono">${s.repeat !== null && s.repeat !== undefined ? numText(s.repeat) : '—'}</td>
                  <td class="mono">${s.img_count !== null && s.img_count !== undefined ? numText(s.img_count) : '—'}</td>
                  <td class="mono">${s.epoch_samples !== null && s.epoch_samples !== undefined ? numText(s.epoch_samples) : '—'}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>
      ` : ''}
    </div>
  `;
}

function renderBucketsHtml(bk) {
  if (!bk || !bk.available || !Array.isArray(bk.items) || !bk.items.length) return '';
  const items = bk.items.map(it => ({ label: it.label || `${it.width} × ${it.height}`, count: Number(it.count ?? it.img_count) || 0 }));
  const maxCount = Math.max(1, ...items.map(it => it.count));
  const total = Number(bk.total) || items.reduce((s, x) => s + x.count, 0);
  return `
    <div class="card" id="tr-buckets-card">
      <div class="card-header" style="margin-bottom:10px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('layers', 16)}</span>训练分桶分布</h3>
        <span class="card-subtitle">内嵌 ss_bucket_info · 共 ${numText(total)} 张记录</span>
      </div>
      <div class="bucket-grid">
        ${items.map(it => {
          const pct = maxCount ? Math.max(3, Math.round(it.count / maxCount * 100)) : 0;
          return `
            <div class="bucket-row">
              <span class="mono small bucket-label">${escapeHtml(it.label || `${it.width} × ${it.height}`)}</span>
              <div class="bucket-track"><div class="bucket-fill" style="width:${pct}%;"></div></div>
              <span class="mono small bucket-count">${numText(it.count)}</span>
            </div>
          `;
        }).join('')}
      </div>
    </div>
  `;
}

function renderParamsSection(data, item, ctx, root) {
  const ss = data.sample_scale;
  const srcFilter = item._trSourceFilter || 'all';
  const filterText = item._trFilterText || '';

  const filterRow = (r) => {
    if (srcFilter === 'meta' && r.source !== 'meta') return false;
    if (srcFilter === 'infer' && r.source !== 'infer') return false;
    if (filterText) {
      const q = filterText.toLowerCase();
      const hay = `${r.label} ${r.canonical} ${r.key} ${r.source_field_key || ''} ${r.value_text || ''} ${r.hint || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    // 无值空行不展示（只呈现内嵌或实测存在的参数值）
    const hasVal = (r.value_text !== null && r.value_text !== undefined && String(r.value_text) !== '') || (Array.isArray(r.kv) && r.kv.length > 0);
    return hasVal;
  };

  const groupsHtml = (data.groups || []).map((g, gi) => {
    const rows = (g.rows || []).filter(filterRow);
    if (!rows.length) return '';
    const gid = g.id || g.key;
    const gtitle = g.title || g.label || gid;
    const open = item._trGroupOpen && item._trGroupOpen[gid] !== undefined ? item._trGroupOpen[gid] : (gi < 4 || !!filterText);
    return `
      <details class="card tr-group-details" data-group-key="${escapeAttr(gid)}" ${open ? 'open' : ''}>
        <summary class="tr-group-summary">
          <div class="tr-group-title-wrap">
            <span class="tr-group-title">${escapeHtml(gtitle)}</span>
            <span class="tr-group-count mono">${rows.length}</span>
          </div>
          <span class="tr-group-chevron">›</span>
        </summary>
        <div class="tr-group-body">
          ${rows.map(renderRowHtml).join('')}
        </div>
      </details>
    `;
  }).join('');

  root.innerHTML = `
    ${renderSampleScaleCard(ss)}
    <div class="tr-params-toolbar">
      <div class="segmented seg-sm" id="tr-source-seg">
        <button type="button" class="seg-btn ${srcFilter === 'all' ? 'active' : ''}" data-tr-src="all">全部</button>
        <button type="button" class="seg-btn ${srcFilter === 'meta' ? 'active' : ''}" data-tr-src="meta">内嵌</button>
        <button type="button" class="seg-btn ${srcFilter === 'infer' ? 'active' : ''}" data-tr-src="infer">张量实测</button>
      </div>
      <div class="search-box tr-search-box">
        <span class="search-icon">${icon('search', 13)}</span>
        <input type="text" id="tr-filter-input" class="input input-sm" placeholder="按参数名称或数值查找…" value="${escapeAttr(filterText)}" autocomplete="off">
      </div>
      <div class="flex gap-6" style="margin-left:auto;">
        <button class="btn btn-ghost btn-sm" type="button" id="tr-expand-all">展开全部</button>
        <button class="btn btn-ghost btn-sm" type="button" id="tr-collapse-all">收起全部</button>
      </div>
    </div>
    <div id="tr-groups-wrap">
      ${groupsHtml || `<div class="card tr-empty-card"><div class="muted small">当前筛选条件下没有匹配参数。</div></div>`}
    </div>
    ${renderBucketsHtml(data.buckets)}
  `;

  root.querySelectorAll('[data-tr-src]').forEach(btn => {
    btn.addEventListener('click', () => {
      item._trSourceFilter = btn.getAttribute('data-tr-src') || 'all';
      renderParamsSection(data, item, ctx, root);
    });
  });

  let searchTimer = null;
  const searchInput = root.querySelector('#tr-filter-input');
  if (searchInput) {
    const pos = searchInput.selectionStart;
    searchInput.addEventListener('input', () => {
      item._trFilterText = searchInput.value;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        renderParamsSection(data, item, ctx, root);
        const ni = root.querySelector('#tr-filter-input');
        if (ni) {
          ni.focus();
          try { ni.setSelectionRange(ni.value.length, ni.value.length); } catch (e) { /* ignore */ }
        }
      }, 160);
    });
  }

  root.querySelectorAll('.tr-group-details').forEach(det => {
    det.addEventListener('toggle', () => {
      if (!item._trGroupOpen) item._trGroupOpen = {};
      item._trGroupOpen[det.getAttribute('data-group-key')] = det.open;
    });
  });

  root.querySelector('#tr-expand-all')?.addEventListener('click', () => {
    if (!item._trGroupOpen) item._trGroupOpen = {};
    root.querySelectorAll('.tr-group-details').forEach(d => {
      d.open = true;
      item._trGroupOpen[d.getAttribute('data-group-key')] = true;
    });
  });
  root.querySelector('#tr-collapse-all')?.addEventListener('click', () => {
    if (!item._trGroupOpen) item._trGroupOpen = {};
    root.querySelectorAll('.tr-group-details').forEach(d => {
      d.open = false;
      item._trGroupOpen[d.getAttribute('data-group-key')] = false;
    });
  });

  bindRowExpansion(root);
}

// ---------------- 能量与精度 ----------------
async function ensureEnergyData(item, ctx, root, kind, sectionKey, renderFn) {
  const cacheKey = kind === 'energy' ? '_wEnState' : '_wOvState';
  const st = item[cacheKey];
  if (st && st.status === 'done' && st.ref === item.info) {
    renderFn(st.data, item, ctx, root);
    return;
  }
  if (st && st.status === 'loading') return;
  item[cacheKey] = { status: 'loading', ref: item.info };
  root.innerHTML = `
    <div class="card tr-loading-card">
      <div class="spinner"></div>
      <div class="muted small">${kind === 'energy' ? '正在读取权重矩阵并计算主成分能量（仅本地文件）…' : '正在读取张量精度与形状结构…'}</div>
    </div>
  `;
  try {
    const route = kind === 'energy' ? 'weights/energy' : 'weights/overview';
    const data = await api(route, { path: item.path });
    item[cacheKey] = { status: 'done', ref: item.info, data };
    if (item._trSection === sectionKey && isViewAlive(item, root)) {
      renderFn(data, item, ctx, root);
    }
  } catch (e) {
    item[cacheKey] = { status: 'done', ref: item.info, data: { ok: false, available: false, error: e.message || String(e) } };
    if (item._trSection === sectionKey && isViewAlive(item, root)) {
      renderFn(item[cacheKey].data, item, ctx, root);
    }
  }
}

function renderEnergyCurveSvg(curve) {
  if (!curve || curve.length < 2) return '';
  const W = 640, H = 200;
  const padL = 38, padR = 16, padT = 16, padB = 28;
  const iw = W - padL - padR, ih = H - padT - padB;
  const maxK = Math.max(1, curve[curve.length - 1].k || 32);
  const pts = curve.map((pt, i) => {
    const x = padL + (iw * ((pt.k || (i + 1)) - 1)) / Math.max(1, maxK - 1);
    const y = padT + ih * (1 - Math.min(100, Math.max(0, pt.pct || 0)) / 100);
    return [x, y];
  });
  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${pts[pts.length - 1][0].toFixed(1)},${(padT + ih).toFixed(1)} L${pts[0][0].toFixed(1)},${(padT + ih).toFixed(1)} Z`;
  const yTicks = [0, 25, 50, 75, 100];
  const xTicks = [1, 8, 16, 24, 32];
  return `
    <svg viewBox="0 0 ${W} ${H}" class="weight-svg-chart" preserveAspectRatio="xMidYMid meet" style="width:100%;height:auto;display:block;" aria-label="主成分累积能量占比">
      <defs>
        <linearGradient id="wEnergyFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#0071E3" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#0071E3" stop-opacity="0.01"/>
        </linearGradient>
      </defs>
      ${yTicks.map(t => {
        const y = padT + ih * (1 - t / 100);
        return `<line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" class="chart-grid-line"/>
          <text x="${padL - 7}" y="${y + 3.5}" text-anchor="end" class="chart-axis-text">${t}%</text>`;
      }).join('')}
      ${xTicks.map(k => {
        const x = padL + (iw * (k - 1)) / Math.max(1, maxK - 1);
        return `<text x="${x}" y="${H - 8}" text-anchor="middle" class="chart-axis-text">${k}</text>`;
      }).join('')}
      <path d="${areaPath}" fill="url(#wEnergyFill)"/>
      <path d="${linePath}" fill="none" stroke="#0071E3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      ${[0, Math.floor(pts.length / 2), pts.length - 1].filter((v, i, a) => v >= 0 && a.indexOf(v) === i).map(i => `<circle cx="${pts[i][0].toFixed(1)}" cy="${pts[i][1].toFixed(1)}" r="3.2" fill="#0071E3"/>`).join('')}
    </svg>
    <div class="tiny tertiary" style="text-align:center;margin-top:4px;">横轴：前 k 个主成分序号（1–32） · 纵轴：平均累积能量占比</div>
  `;
}

function renderHistogramSvg(bins) {
  if (!bins || !bins.length) return '';
  const W = 640, H = 180;
  const padL = 36, padR = 12, padT = 14, padB = 32;
  const iw = W - padL - padR, ih = H - padT - padB;
  const maxC = Math.max(1, ...bins.map(b => b.count || 0));
  const bw = iw / bins.length;
  return `
    <svg viewBox="0 0 ${W} ${H}" class="weight-svg-chart" preserveAspectRatio="none" aria-label="DoRA 缩放分布">
      <line x1="${padL}" y1="${padT + ih}" x2="${W - padR}" y2="${padT + ih}" class="chart-grid-line"/>
      ${bins.map((b, i) => {
        const bh = (b.count || 0) / maxC * ih;
        const x = padL + i * bw + 1.2;
        const y = padT + ih - bh;
        const tip = `${Number(b.lo).toPrecision(4)} ~ ${Number(b.hi).toPrecision(4)}：${b.count}`;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, bw - 2.4).toFixed(1)}" height="${Math.max(1, bh).toFixed(1)}" rx="2" fill="#0071E3" fill-opacity="0.78"><title>${escapeHtml(tip)}</title></rect>`;
      }).join('')}
      <text x="${padL}" y="${H - 10}" text-anchor="start" class="chart-axis-text">${Number(bins[0].lo).toPrecision(3)}</text>
      <text x="${(W - padR)}" y="${H - 10}" text-anchor="end" class="chart-axis-text">${Number(bins[bins.length - 1].hi).toPrecision(3)}</text>
      <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" class="chart-axis-text">${numText(maxC)}</text>
    </svg>
  `;
}

function renderEnergySection(item, ctx, root) {
  ensureEnergyData(item, ctx, root, 'energy', 'energy', (energy, it, c, r) => renderEnergyContent(energy, it, c, r));
  ensureEnergyData(item, ctx, root, 'overview', 'energy', (ov, it, c, r) => renderEnergyContent(item._wEnState?.status === 'done' ? item._wEnState.data : null, it, c, r, true));
}

function renderEnergyContent(energy, item, ctx, root, forceKeepLoading = false) {
  const ov = item._wOvState?.status === 'done' ? item._wOvState.data : null;
  const enDone = energy && (energy.available !== undefined || energy.error);
  if (!ov && !enDone) return;

  const dtypeHtml = ov && ov.available && Array.isArray(ov.dtype_breakdown) && ov.dtype_breakdown.length ? `
    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('cpu', 16)}</span>数值精度与参数量</h3>
        <span class="card-subtitle">LoRA 矩阵参数 ${escapeHtml(ov.adapter_param_text || '—')} · 全文件张量参数 ${escapeHtml(ov.total_param_text || '—')}</span>
      </div>
      <div class="dtype-stack-bar">
        ${ov.dtype_breakdown.map((d, i) => `<div class="dtype-seg dtype-c-${i % 5}" style="width:${Math.max(0, d.params_ratio)}%;" title="${escapeAttr(`${d.dtype}：${d.params_ratio}%`)}"></div>`).join('')}
      </div>
      <div class="table-wrap mt-12">
        <table class="tr-mini-table">
          <thead><tr><th>精度类型</th><th>张量数</th><th>参数量</th><th>参数占比</th><th>字节占比</th></tr></thead>
          <tbody>
            ${ov.dtype_breakdown.map(d => `<tr>
              <td><span class="dtype-dot mono">${escapeHtml(d.dtype)}</span></td>
              <td class="mono">${numText(d.tensors)}</td>
              <td class="mono">${numText(d.params)}</td>
              <td class="mono">${numText(d.params_ratio, 2)}%</td>
              <td class="mono">${numText(d.bytes_ratio, 2)}%</td>
            </tr>`).join('')}
          </tbody>
        </table>
      </div>
    </div>
  ` : '';

  let energyHtml = '';
  if (energy && energy.error) {
    energyHtml = `<div class="card"><div class="muted small">${escapeHtml(energy.error)}</div></div>`;
  } else if (energy && energy.available) {
    const s = energy.summary || {};
    const hasCurve = Array.isArray(energy.energy_curve) && energy.energy_curve.length >= 2;
    energyHtml = `
      <div class="card">
        <div class="card-header" style="margin-bottom:12px;">
          <h3 class="card-title"><span class="card-title-icon">${icon('sparkles', 16)}</span>低秩矩阵能量分布</h3>
          <span class="card-subtitle">共统计 ${numText(energy.analyzed_modules)} 个 down 矩阵${energy.down_modules_total ? `（文件共 ${numText(energy.down_modules_total)} 个模块）` : ''}</span>
        </div>
        <div class="w-stat-grid">
          <div class="w-stat-box"><div class="tiny tertiary">第 1 主成分能量占比（均值）</div><div class="w-stat-val mono">${s.top1_pct !== null && s.top1_pct !== undefined ? s.top1_pct + '%' : '—'}</div></div>
          <div class="w-stat-box"><div class="tiny tertiary">前 8 主成分累积占比</div><div class="w-stat-val mono">${s.top8_pct !== null && s.top8_pct !== undefined ? s.top8_pct + '%' : '—'}</div></div>
          <div class="w-stat-box"><div class="tiny tertiary">前 32 主成分累积占比</div><div class="w-stat-val mono">${s.top32_pct !== null && s.top32_pct !== undefined ? s.top32_pct + '%' : '—'}</div></div>
          <div class="w-stat-box"><div class="tiny tertiary">模块 RMS 均值</div><div class="w-stat-val mono">${numText(s.module_rms_mean, 6)}</div></div>
        </div>
        ${hasCurve ? `<div class="mt-12">${renderEnergyCurveSvg(energy.energy_curve)}</div>` : '<div class="tiny tertiary mt-8">down 矩阵数量不足或范数为 0，未生成主成分曲线。</div>'}
        ${energy.truncated ? `<div class="tiny tertiary mt-8">本次统计了前 ${numText(energy.analyzed_modules)} / ${numText(energy.down_modules_total)} 个 down 模块${energy.timed_out ? '（达到单次处理时限）' : ''}。</div>` : ''}
      </div>

      ${Array.isArray(energy.top_rms) && energy.top_rms.length ? `
        <div class="card">
          <div class="card-header" style="margin-bottom:10px;">
            <h3 class="card-title"><span class="card-title-icon">${icon('layers', 16)}</span>模块幅度 Top 20（按 RMS 排序）</h3>
          </div>
          <div class="tr-dataset-table-wrap" style="max-height:460px;overflow:auto;">
            <table class="tr-mini-table">
              <thead><tr><th>模块张量</th><th style="width:11%;">分组</th><th style="width:8%;text-align:right;">Rank</th><th style="width:12%;text-align:right;">RMS</th><th style="width:14%;text-align:right;">Frobenius 范数</th></tr></thead>
              <tbody>
                ${energy.top_rms.map(r => `<tr>
                  <td class="mono small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:460px;" title="${escapeAttr(r.module)}">${escapeHtml(shortText(r.module, 90))}</td>
                  <td class="small muted" style="white-space:nowrap;">${escapeHtml(r.group_label || r.group)}</td>
                  <td class="mono" style="text-align:right;white-space:nowrap;">${numText(r.rank)}</td>
                  <td class="mono" style="text-align:right;white-space:nowrap;">${numText(r.rms, 6)}</td>
                  <td class="mono" style="text-align:right;white-space:nowrap;">${numText(r.frobenius, 4)}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : ''}

      ${energy.dora_scale && energy.dora_scale.available ? `
        <div class="card" id="dora-scale-card">
          <div class="card-header" style="margin-bottom:12px;">
            <h3 class="card-title"><span class="card-title-icon">${icon('filter', 16)}</span>DoRA Scale 分布</h3>
            <span class="card-subtitle">DoRA 缩放张量 ${numText(energy.dora_scale.tensor_count)} 个</span>
          </div>
          <div class="w-stat-grid" style="grid-template-columns:repeat(6,minmax(0,1fr));">
            ${[['均值', 'mean'], ['中位数', 'median'], ['标准差', 'std'], ['最小值', 'min'], ['最大值', 'max'], ['样本数', 'count']].map(([lb, k]) => `
              <div class="w-stat-box" style="padding:10px;"><div class="tiny tertiary">${lb}</div><div class="mono" style="font-size:15px;font-weight:600;margin-top:4px;">${numText(energy.dora_scale.stats[k], 6)}</div></div>
            `).join('')}
          </div>
          <div class="mt-12">${renderHistogramSvg(energy.dora_scale.bins)}</div>
        </div>
      ` : ''}
    `;
  } else if (!energy) {
    energyHtml = `<div class="card tr-loading-card"><div class="spinner"></div><div class="muted small">正在读取权重矩阵并计算主成分能量…</div></div>`;
  }

  root.innerHTML = `${energyHtml}${dtypeHtml}`;
}

// ---------------- 结构解剖 ----------------
function renderStructureSection(data, item, ctx, root) {
  ensureEnergyData(item, ctx, root, 'overview', 'structure', (ov, it, c, r) => renderStructureContent(ov, data, it, c, r));
}

function renderStructureContent(ov, data, item, ctx, root) {
  if (!ov || ov.available === false) {
    root.innerHTML = `<div class="card"><div class="muted small">${escapeHtml((ov && ov.error) || '当前文件不支持权重张量结构解剖（支持 safetensors）。')}</div></div>`;
    return;
  }
  const rs = ov.rs_lora || {};
  const pr = ov.pairing || {};
  const fl = ov.floating || { count: 0, items: [] };
  const st = ov.structures || {};
  const rankDist = Array.isArray(ov.rank_distribution) ? ov.rank_distribution : [];

  const kvRows = [
    ['内嵌 rsLoRA 开关', rs.embedded_enabled === null || rs.embedded_enabled === undefined ? '内嵌未记录' : (rs.embedded_enabled ? 'true（开启）' : 'false（关闭）')],
    ['Alpha', rs.alpha !== null && rs.alpha !== undefined ? `${numText(rs.alpha)}（${rs.alpha_source || ''}）` : '未记录'],
    ['Dim / Rank', rs.dim !== null && rs.dim !== undefined ? numText(rs.dim) : '—'],
    ['标准缩放倍率 Alpha ÷ Dim', rs.standard_scale !== null && rs.standard_scale !== undefined ? numText(rs.standard_scale, 6) : '—'],
    ['rsLoRA 缩放倍率 Alpha ÷ √Dim', rs.rslora_scale !== null && rs.rslora_scale !== undefined ? numText(rs.rslora_scale, 6) : '—'],
    ['当前等效缩放', rs.effective_scale !== null && rs.effective_scale !== undefined ? `${numText(rs.effective_scale, 6)} · ${rs.effective_kind || ''}` : '—'],
  ];

  root.innerHTML = `
    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('box', 16)}</span>权重结构概览</h3>
        <span class="card-subtitle">${numText(ov.tensor_count)} 个张量 · Header ${numText(ov.header_bytes)} B</span>
      </div>
      <div class="struct-flag-list">
        ${(st.flags || []).map(f => `<span class="struct-flag">${escapeHtml(f)}</span>`).join('')}
      </div>
      <div class="w-stat-grid mt-12">
        <div class="w-stat-box"><div class="tiny tertiary">LoRA 参数量（down + up）</div><div class="w-stat-val mono">${escapeHtml(ov.adapter_param_text || '—')}</div><div class="tiny tertiary mt-4">占总参数 ${numText((ov.down_ratio || 0) + (ov.up_ratio || 0), 2)}%</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">down 参数量</div><div class="w-stat-val mono">${escapeHtml(ov.down_param_text || '—')}</div><div class="tiny tertiary mt-4">占比 ${numText(ov.down_ratio, 2)}%</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">up 参数量</div><div class="w-stat-val mono">${escapeHtml(ov.up_param_text || '—')}</div><div class="tiny tertiary mt-4">占比 ${numText(ov.up_ratio, 2)}%</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">主 Rank / 非主秩模块数</div><div class="w-stat-val mono">${ov.rank ?? '—'} / ${numText(ov.non_main_rank_count || 0)}</div><div class="tiny tertiary mt-4">${rankDist.length} 种不同 Rank</div></div>
      </div>
      <div class="mt-12 kv-mini-table">
        ${kvRows.map(([k, v]) => `<div class="kv-row" style="padding:7px 2px;"><span class="kv-key">${escapeHtml(k)}</span><span class="kv-val mono">${escapeHtml(String(v))}</span></div>`).join('')}
      </div>
    </div>

    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('layers', 16)}</span>down / up 矩阵配对核对</h3>
        <span class="card-subtitle">按同名模块一一对应核对形状</span>
      </div>
      <div class="w-stat-grid">
        <div class="w-stat-box"><div class="tiny tertiary">down 矩阵</div><div class="w-stat-val mono">${numText(pr.down_count)}</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">up 矩阵</div><div class="w-stat-val mono">${numText(pr.up_count)}</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">已配对模块</div><div class="w-stat-val mono">${numText(pr.paired_count)}</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">未配对 down / up</div><div class="w-stat-val mono">${numText(pr.unpaired_down_count)} / ${numText(pr.unpaired_up_count)}</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">维度不一致</div><div class="w-stat-val mono">${numText(pr.mismatch_count)}</div></div>
        <div class="w-stat-box"><div class="tiny tertiary">线性 / 4D 卷积模块</div><div class="w-stat-val mono">${numText(st.lora_linear_modules)} / ${numText(st.conv_4d_modules)}</div></div>
      </div>
      ${pr.mismatches && pr.mismatches.length ? `
        <div class="mt-12 table-wrap" style="max-height:240px;overflow:auto;">
          <table class="tr-mini-table">
            <thead><tr><th>模块</th><th>down 形状</th><th>up 形状</th><th>说明</th></tr></thead>
            <tbody>${pr.mismatches.map(m => `<tr><td class="mono small">${escapeHtml(m.module)}</td><td class="mono small">[${m.down_shape.join(', ')}]</td><td class="mono small">[${m.up_shape.join(', ')}]</td><td class="small muted">${escapeHtml(m.reason)}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      ` : ''}
      ${(pr.unpaired_down && pr.unpaired_down.length) || (pr.unpaired_up && pr.unpaired_up.length) ? `
        <details class="ss-sub-details mt-8">
          <summary>查看未配对模块名称</summary>
          <div class="tiny mono mt-8" style="line-height:1.7;word-break:break-all;">
            ${(pr.unpaired_down || []).length ? `<div>仅 down：${pr.unpaired_down.map(escapeHtml).join('、')}</div>` : ''}
            ${(pr.unpaired_up || []).length ? `<div class="mt-4">仅 up：${pr.unpaired_up.map(escapeHtml).join('、')}</div>` : ''}
          </div>
        </details>
      ` : ''}
      ${rankDist.length > 1 ? `
        <div class="mt-12">
          <div class="small muted mb-8">Rank 分布</div>
          ${rankDist.slice(0, 16).map(rd => `
            <div class="bucket-row" style="margin-bottom:6px;">
              <span class="mono small bucket-label" style="width:92px;">Rank ${numText(rd.rank)}</span>
              <div class="bucket-track"><div class="bucket-fill" style="width:${Math.max(2, rd.ratio || 0)}%;"></div></div>
              <span class="mono small bucket-count" style="width:110px;">${numText(rd.modules)} 个（${numText(rd.ratio, 1)}%）</span>
            </div>
          `).join('')}
        </div>
      ` : ''}
    </div>

    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('file-text', 16)}</span>游离张量与附加权重</h3>
        <span class="card-subtitle">${numText(fl.count)} 个 · 合计参数 ${numText(fl.total_params)}</span>
      </div>
      ${fl.items && fl.items.length ? `
        <div class="tr-dataset-table-wrap" style="max-height:320px;overflow:auto;">
          <table class="tr-mini-table">
            <thead><tr><th>张量名称</th><th>类型</th><th>形状</th><th>精度</th><th>参数量</th></tr></thead>
            <tbody>
              ${fl.items.map(x => `<tr>
                <td class="mono small" title="${escapeAttr(x.name)}">${escapeHtml(shortText(x.name, 56))}</td>
                <td class="small muted">${escapeHtml(x.kind)}</td>
                <td class="mono small">[${(x.shape || []).join(', ')}]</td>
                <td class="mono small">${escapeHtml(x.dtype || '')}</td>
                <td class="mono small">${numText(x.params)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      ` : '<div class="tiny tertiary">文件内全部为成对 LoRA 矩阵与已识别的结构张量。</div>'}
    </div>
  `;
}

// ---------------- 版本对比 ----------------
function renderCompareSection(item, ctx, root) {
  const candidates = (state.order || [])
    .filter(p => p && p.toLowerCase().endsWith('.safetensors'))
    .map(p => state.items.get(p))
    .filter(it => it && it.info)
    .map(it => ({
      path: it.path,
      name: it.info.name || baseName(it.path),
      fam: (it.info.analysis && it.info.analysis.base_family) || '',
      arch: (it.info.analysis && (it.info.analysis.arch_key || it.info.analysis.arch_family)) || '',
    }));

  const pickSmartB = (aPath) => {
    const cur = candidates.find(c => c.path === aPath);
    const pool = candidates.filter(c => c.path !== aPath);
    return (
      (cur && cur.arch && pool.find(c => c.arch === cur.arch)) ||
      (cur && cur.fam && pool.find(c => c.fam === cur.fam)) ||
      pool[0] ||
      null
    );
  };

  if (item._wcA && !candidates.some(c => c.path === item._wcA)) item._wcA = '';
  if (item._wcB && !candidates.some(c => c.path === item._wcB)) item._wcB = '';
  const pathA = item._wcA || item.path;
  if (!item._wcB) {
    const best = pickSmartB(pathA);
    item._wcB = best ? best.path : '';
  }
  const pathB = item._wcB;

  const optHtml = (sel) => candidates.map(c => `<option value="${escapeAttr(c.path)}" ${c.path === sel ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');

  root.innerHTML = `
    <div class="card">
      <div class="card-header" style="margin-bottom:12px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('git-compare', 16)}</span>两版权重差异对比</h3>
        <span class="card-subtitle">从当前已导入队列选择对比对象（不扫描本地目录）</span>
      </div>
      ${candidates.length < 2 ? `
        <div class="tiny muted" style="line-height:1.7;">当前队列中少于 2 个 safetensors 模型。可先通过左侧「导入模型」或拖入另一版本的权重文件后再进行对比。</div>
      ` : `
        <div class="wc-pick-bar">
          <div class="wc-pick-item">
            <div class="tiny tertiary mb-4">A（基准）</div>
            <select class="input input-sm mono" id="wc-select-a">${optHtml(pathA)}</select>
          </div>
          <div class="wc-pick-item">
            <div class="tiny tertiary mb-4">B（对照）</div>
            <select class="input input-sm mono" id="wc-select-b">${candidates.map(c => `<option value="${escapeAttr(c.path)}" ${c.path === pathB ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('')}</select>
          </div>
        </div>
        <div id="wc-result-area" class="mt-12"></div>
      `}
    </div>
  `;

  if (candidates.length < 2) return;

  const area = root.querySelector('#wc-result-area');
  const run = async () => {
    const a = root.querySelector('#wc-select-a')?.value || pathA;
    const b = root.querySelector('#wc-select-b')?.value || pathB;
    item._wcA = a;
    item._wcB = b;
    if (!a || !b || a === b) {
      if (area) area.innerHTML = '<div class="tiny muted">A 与 B 需选择两个不同的模型文件。</div>';
      return;
    }
    const key = `${a}::${b}`;
    const cached = item._wcResultCache && item._wcResultCache.key === key ? item._wcResultCache.data : null;
    if (cached) {
      renderCompareResult(cached, area);
      return;
    }
    area.innerHTML = `<div class="tr-loading-card"><div class="spinner"></div><div class="muted small">正在读取两版权重张量并计算余弦相似度与相对 L2…</div></div>`;
    try {
      const res = await api('weights/compare', { path_a: a, path_b: b });
      if (!item._wcResultCache || item._wcResultCache.key !== key) {
        item._wcResultCache = { key, data: res };
      }
      if (item._trSection === 'compare' && isViewAlive(item, root)) {
        renderCompareResult(res, root.querySelector('#wc-result-area') || area);
      }
    } catch (e) {
      const ta = root.querySelector('#wc-result-area') || area;
      if (ta) ta.innerHTML = `<div class="tiny muted">对比失败：${escapeHtml(e.message || String(e))}</div>`;
    }
  };

  root.querySelector('#wc-select-a')?.addEventListener('change', (e) => {
    const aVal = e.target.value;
    const bSel = root.querySelector('#wc-select-b');
    if (bSel && bSel.value === aVal) {
      const best = pickSmartB(aVal);
      if (best) bSel.value = best.path;
    }
    run();
  });
  root.querySelector('#wc-select-b')?.addEventListener('change', run);
  run();
}

function renderCompareResult(res, area) {
  if (!area) return;
  if (!res || res.available === false || res.ok === false) {
    area.innerHTML = `<div class="tiny muted">${escapeHtml((res && res.error) || '无法对比这两个文件。')}</div>`;
    return;
  }
  const ov = res.overall || {};
  area.innerHTML = `
    <div class="w-stat-grid">
      <div class="w-stat-box"><div class="tiny tertiary">参与对比张量</div><div class="w-stat-val mono">${numText(res.compared_count)}</div></div>
      <div class="w-stat-box"><div class="tiny tertiary">完全相同 / 有变化</div><div class="w-stat-val mono">${numText(res.identical_count)} / ${numText(res.changed_count)}</div></div>
      <div class="w-stat-box"><div class="tiny tertiary">平均余弦相似度</div><div class="w-stat-val mono">${numText(ov.mean_cosine, 6)}</div></div>
      <div class="w-stat-box"><div class="tiny tertiary">平均相对 L2 变化</div><div class="w-stat-val mono">${numText(ov.mean_rel_l2, 6)}</div></div>
    </div>
    <div class="tiny tertiary mt-8">
      A：${escapeHtml(res.a?.name || '')} · B：${escapeHtml(res.b?.name || '')}
      ${res.truncated ? ' · 统计前 400 个主要张量' : ''}
    </div>
    ${!res.compared_count ? `<div class="tiny muted mt-8" style="line-height:1.6;">两个文件之间没有同名且形状一致的矩阵张量，通常说明二者属于不同底模或网络结构；下方列出各自独有张量与形状不一致项。</div>` : ''}

    ${res.group_stats && res.group_stats.length ? `
      <div class="mt-12">
        <div class="small" style="font-weight:600;margin-bottom:8px;">按模块组汇总</div>
        <div class="tr-dataset-table-wrap">
          <table class="tr-mini-table">
            <thead><tr><th>模块分组</th><th>张量数</th><th>平均余弦相似度</th><th>平均相对 L2</th></tr></thead>
            <tbody>
              ${res.group_stats.map(g => `<tr><td>${escapeHtml(g.label || g.group)}</td><td class="mono">${numText(g.count)}</td><td class="mono">${numText(g.mean_cosine, 6)}</td><td class="mono">${numText(g.mean_rel_l2, 6)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    ${res.top_changes && res.top_changes.length ? `
      <div class="mt-16">
        <div class="small" style="font-weight:600;margin-bottom:8px;">变化最大的 20 个张量（按相对 L2 排序）</div>
        <div class="tr-dataset-table-wrap" style="max-height:360px;overflow:auto;">
          <table class="tr-mini-table">
            <thead><tr><th>张量名称</th><th style="width:9%;">分组</th><th style="width:11%;text-align:right;">余弦相似度</th><th style="width:10%;text-align:right;">相对 L2</th><th style="width:10%;text-align:right;">A 幅度</th><th style="width:10%;text-align:right;">B 幅度</th></tr></thead>
            <tbody>
              ${res.top_changes.map(t => `<tr>
                <td class="mono small" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:460px;" title="${escapeAttr(t.name)}">${escapeHtml(shortText(t.name, 90))}${t.sampled ? ' <span class="tiny tertiary">(抽样)</span>' : ''}</td>
                <td class="small muted" style="white-space:nowrap;">${escapeHtml(t.group_label || t.group)}</td>
                <td class="mono small" style="text-align:right;white-space:nowrap;">${numText(t.cosine, 6)}</td>
                <td class="mono small" style="text-align:right;white-space:nowrap;">${numText(t.rel_l2, 6)}</td>
                <td class="mono small" style="text-align:right;white-space:nowrap;">${numText(t.rms_a, 5)}</td>
                <td class="mono small" style="text-align:right;white-space:nowrap;">${numText(t.rms_b, 5)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    ${(res.shape_mismatch_count > 0 || res.only_in_a_count > 0 || res.only_in_b_count > 0) ? `
      <div class="mt-12 kv-mini-table">
        ${res.shape_mismatch_count > 0 ? `<div class="kv-row"><span class="kv-key">形状不同的同名张量</span><span class="kv-val mono">${numText(res.shape_mismatch_count)} 个</span></div>` : ''}
        ${res.only_in_a_count > 0 ? `<div class="kv-row"><span class="kv-key">仅 A 含有的张量</span><span class="kv-val mono">${numText(res.only_in_a_count)} 个</span></div>` : ''}
        ${res.only_in_b_count > 0 ? `<div class="kv-row"><span class="kv-key">仅 B 含有的张量</span><span class="kv-val mono">${numText(res.only_in_b_count)} 个</span></div>` : ''}
      </div>
    ` : ''}
  `;
}

// ---------------- 主入口 ----------------
export function renderTrainingView(container, item, ctx) {
  const info = item.info;
  const a = info.analysis || {};
  const prof = info.profile || {};
  const tbi = a.train_base_info || {};
  const cat = a.category || info.category || '未分类';
  const trainBaseText = a.train_base || '';
  const isLLLite = a.patch_kind === 'Anima-LLLite' || (prof.cat || prof.category_key) === 'lllite' || prof.cat_label === 'LLLite 控制补丁';

  if (!item._trSection) item._trSection = 'params';
  const sec = item._trSection;

  container.innerHTML = `
    <div class="tr-page-wrap">
      <div class="tr-top-bar card" style="margin-bottom:12px;">
        <div class="tr-badges-row" style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;">
          <button type="button" class="badge ${familyBadgeClass(a.base_family)} tr-click-badge tr-top-badge" id="tr-badge-fam" style="cursor:pointer;border:none;" title="点击修改底模家族（官方标签）或查看推断依据">
            ${escapeHtml(a.base_family || '未知架构')}${a.display_subnote ? `<span class="fam-sub">${escapeHtml(a.display_subnote)}</span>` : ''}${icon('edit', 11)}
          </button>
          <button type="button" class="badge ${categoryBadgeClass(cat)} tr-click-badge tr-top-badge" id="tr-badge-cat" style="cursor:pointer;border:none;" title="点击修改用途分类（本地记忆）">
            ${escapeHtml(cat)}${icon('edit', 11)}
          </button>
          <button type="button" class="train-base-chip ${trainBaseChipClass(tbi, trainBaseText)}" id="tr-badge-train-base" style="display:inline-flex;align-items:center;gap:4px;max-width:min(100%, 420px);cursor:pointer;white-space:nowrap;" title="查看训练基底识别依据，或手动指定 / 按底模哈希反查">
            <span class="tb-dot" style="flex:none;"></span>
            <span style="overflow:hidden;text-overflow:ellipsis;">${trainBaseText ? `训练基底：${escapeHtml(trainBaseText)}` : (isLLLite ? '模型补丁（model_patches）' : '设置训练基底')}</span>
            ${icon('edit', 11)}
          </button>
          <div style="margin-left:auto;display:flex;gap:8px;align-items:center;flex:none;">
            <button class="btn btn-secondary btn-sm" type="button" id="tr-add-compare" title="将当前模型加入多模型对比表">${icon('columns', 13)}加入对比</button>
          </div>
        </div>
        ${isLLLite ? `<div class="tiny tertiary" style="margin-top:8px;">加载位置：ComfyUI/models/model_patches/ · Load Model Patch 节点</div>` : ''}
        <div class="tr-seg-bar">
          <div class="segmented tr-section-seg" id="tr-section-seg">
            <button type="button" class="seg-btn ${sec === 'params' ? 'active' : ''}" data-tr-sec="params">参数</button>
            <button type="button" class="seg-btn ${sec === 'energy' ? 'active' : ''}" data-tr-sec="energy">能量与精度</button>
            <button type="button" class="seg-btn ${sec === 'structure' ? 'active' : ''}" data-tr-sec="structure">结构解剖</button>
            <button type="button" class="seg-btn ${sec === 'compare' ? 'active' : ''}" data-tr-sec="compare">版本对比</button>
          </div>
        </div>
      </div>
      <div id="tr-section-body"></div>
    </div>
  `;

  container.querySelector('#tr-badge-fam')?.addEventListener('click', () => openFamilyModal(item, ctx));
  container.querySelector('#tr-badge-cat')?.addEventListener('click', () => openCategoryModal(item, ctx));
  container.querySelector('#tr-badge-train-base')?.addEventListener('click', () => openTrainBaseModal(item, ctx));
  container.querySelector('#tr-add-compare')?.addEventListener('click', () => {
    if (ctx.addLocalToCompare) ctx.addLocalToCompare(item.path, { openAfter: true, ctx });
  });

  const bodyEl = container.querySelector('#tr-section-body');

  const mountSection = async () => {
    const curSec = item._trSection;
    bodyEl.innerHTML = `<div class="card tr-loading-card"><div class="spinner"></div><div class="muted small">正在读取本地内嵌参数…</div></div>`;
    try {
      if (!item._trainPanelPromise || item._trainPanelCacheRef !== item.info) {
        item._trainPanelCacheRef = item.info;
        item._trainPanelPromise = api('training/get', { path: item.path })
          .then(d => { item._trainData = d; return d; })
          .catch(e => { item._trainPanelPromise = null; throw e; });
      }
      const data = await item._trainPanelPromise;
      if (item._trSection !== curSec || !isViewAlive(item, bodyEl)) return;
      if (curSec === 'params') renderParamsSection(data, item, ctx, bodyEl);
      else if (curSec === 'energy') renderEnergySection(item, ctx, bodyEl);
      else if (curSec === 'structure') renderStructureSection(data, item, ctx, bodyEl);
      else if (curSec === 'compare') renderCompareSection(item, ctx, bodyEl);
    } catch (e) {
      if (item._trSection !== curSec) return;
      bodyEl.innerHTML = `
        <div class="card" style="text-align:center;padding:30px;">
          <div class="small muted">读取失败：${escapeHtml(e.message || String(e))}</div>
          <button class="btn btn-secondary btn-sm mt-12" type="button" id="tr-retry-btn">重试</button>
        </div>
      `;
      bodyEl.querySelector('#tr-retry-btn')?.addEventListener('click', mountSection);
    }
  };

  container.querySelectorAll('[data-tr-sec]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-tr-sec');
      if (next === item._trSection) return;
      item._trSection = next;
      container.querySelectorAll('[data-tr-sec]').forEach(b => b.classList.toggle('active', b === btn));
      mountSection();
    });
  });

  mountSection();
}
