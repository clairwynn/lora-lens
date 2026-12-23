// 训练与标签 / 权重与对比 视图模块
// 只展示 LoRA 文件自身的内嵌字段与当前文件权重张量实测结果，只报客观数值与结构事实。
import { icon } from './icons.js';
import { escapeHtml, escapeAttr, copyText, toast } from './ui.js';
import { api } from './api.js';
import { state } from './state.js';
import { renderTagStatsPanel } from './tags.js';

function baseName(p) {
  const s = String(p || '');
  const i = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return i >= 0 ? s.slice(i + 1) : s;
}

function shortText(s, maxLen) {
  const str = String(s || '');
  return str.length > maxLen ? str.slice(0, maxLen - 1) + '…' : str;
}

function isViewAlive(item, root, expectedTab) {
  if (!root || !root.isConnected || state.activePath !== item.path) return false;
  if (expectedTab && state.activeTab !== expectedTab) return false;
  return true;
}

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

function sourceLabelOf(row) {
  const sk = String(row.source_kind || row.source || '');
  if (sk === 'tensor' || sk === 'tensor_measured') return '张量实测';
  if (sk === 'config' || sk === 'embedded_config') return '内嵌配置';
  return '内嵌元数据';
}

function renderRowHtml(row) {
  const hasKv = Array.isArray(row.kv) && row.kv.length > 0;
  const hasFullMore = row.full_value_text && row.full_value_text !== row.value_text && !row.kv;
  const hasDetail = hasKv || !!row.extra_note || hasFullMore || !!row.conflict_text;
  const valText = String(row.value_text || formatVal(row.value));
  const parenMatch = valText.match(/^(.*?)(（[^（）]+）)$/);
  const cleanVal = parenMatch ? parenMatch[1] : valText;
  const parenNote = parenMatch ? parenMatch[2].slice(1, -1) : '';
  const srcLabel = sourceLabelOf(row);
  const labelTip = [row.label, parenNote, srcLabel, row.hint].filter(Boolean).join(' · ');
  const fullTip = [(row.full_value_text && row.full_value_text.length <= 600) ? row.full_value_text : cleanVal, parenNote, srcLabel].filter(Boolean).join(' · ');
  return `
    <div class="tr-row ${hasDetail ? 'expandable' : ''}" data-row-canon="${escapeAttr(row.canonical || '')}" data-row-key="${escapeAttr(row.key || '')}">
      <div class="tr-row-main">
        <div class="tr-row-label-wrap">
          <span class="tr-row-label" title="${escapeAttr(labelTip)}">${escapeHtml(row.label)}</span>
        </div>
        <div class="tr-row-right">
          <span class="tr-row-value" title="${escapeAttr(fullTip)}">${escapeHtml(cleanVal)}</span>
          ${hasDetail ? `<span class="tr-caret">›</span>` : ''}
        </div>
      </div>
      <div class="tr-row-detail" hidden>
        ${hasFullMore ? `<div class="tiny mono tertiary" style="line-height:1.6;margin-bottom:6px;word-break:break-all;max-height:180px;overflow:auto;">${escapeHtml(row.full_value_text)}</div>` : ''}
        ${row.extra_note ? `<div class="tiny mono tertiary" style="line-height:1.6;margin-bottom:6px;word-break:break-all;">${escapeHtml(row.extra_note)}</div>` : ''}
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
      <div class="ss-main-sub">每轮样本数 · 原图张数未记录</div>
    `;
  } else {
    mainHtml = `
      <div class="ss-main-num" style="font-size:24px;color:var(--text-tertiary);">未记录</div>
      <div class="ss-main-sub">内嵌字段与文件名中无规模记录</div>
    `;
  }

  const miniStats = [];
  if (ss.epoch_samples !== null && ss.epoch_samples !== undefined) {
    miniStats.push({ label: '每轮样本数', val: numText(ss.epoch_samples), tip: '' });
  }
  if (ss.batch_size !== null && ss.batch_size !== undefined) {
    miniStats.push({ label: '批次大小', val: numText(ss.batch_size), tip: ss.batch_assumed ? '内嵌未记录批次大小，按 1 折算' : '' });
  }
  if (ss.grad_accum !== null && ss.grad_accum !== undefined) {
    miniStats.push({ label: '梯度累积', val: numText(ss.grad_accum), tip: ss.grad_accum_assumed ? '内嵌未记录梯度累积，按 1 折算' : '' });
  }
  if (ss.repeat !== null && ss.repeat !== undefined) {
    miniStats.push({ label: '每图重复', val: numText(ss.repeat), tip: '子集重复次数' });
  }
  if (ss.saved_steps !== null && ss.saved_steps !== undefined) {
    miniStats.push({ label: '内嵌保存步数', val: numText(ss.saved_steps), tip: '' });
  }

  const subs = Array.isArray(ss.subsets) ? ss.subsets : [];
  return `
    <div class="card ss-card-compact" id="sample-scale-card">
      <div class="card-header" style="margin-bottom:10px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('layers', 16)}</span>样本规模</h3>
      </div>
      <div class="ss-hero-row">
        <div class="ss-hero-left">${mainHtml}</div>
        ${miniStats.length ? `
          <div class="ss-mini-grid">
            ${miniStats.map(m => `<div class="ss-mini-item"${m.tip ? ` title="${escapeAttr(m.tip)}"` : ''}><div class="tiny tertiary">${escapeHtml(m.label)}</div><div class="ss-mini-val mono">${escapeHtml(m.val)}</div></div>`).join('')}
          </div>
        ` : ''}
      </div>
      ${subs.length ? `
        <details class="ss-sub-details">
          <summary>内嵌子集记录（${subs.length} 组）</summary>
          <div class="table-wrap mt-8" style="max-height:240px;overflow:auto;">
            <table class="tr-mini-table">
              <thead><tr><th>子集名称</th><th>每图重复</th><th>原图张数</th><th>每轮样本</th></tr></thead>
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
    <div class="card tr-buckets-card-compact" id="tr-buckets-card">
      <div class="card-header" style="margin-bottom:10px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('layers', 16)}</span>训练分桶分布</h3>
        <span class="tiny tertiary mono">内嵌 ${numText(total)} 张</span>
      </div>
      <div class="bucket-grid" style="max-height:230px;overflow:auto;">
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

function renderTriggerNoteCard(info, a) {
  const raw = info.raw_metadata || {};
  let trigRaw = a.metadata_triggers || raw['modelspec.trigger_words'] || raw['ss_trigger_words'] || '';
  let triggers = [];
  if (Array.isArray(trigRaw)) {
    triggers = trigRaw.map(x => String(x || '').trim()).filter(Boolean);
  } else if (typeof trigRaw === 'string') {
    try {
      const parsed = JSON.parse(trigRaw);
      if (Array.isArray(parsed)) triggers = parsed.map(x => String(x || '').trim()).filter(Boolean);
      else triggers = trigRaw.split(',').map(x => x.trim()).filter(Boolean);
    } catch (_) {
      triggers = trigRaw.split(',').map(x => x.trim()).filter(Boolean);
    }
  }
  triggers = Array.from(new Set(triggers));
  const comment = String(a.training_comment || raw['ss_training_comment'] || '').trim();
  if (!triggers.length && !comment) return '';

  return `
    <div class="card tr-tc-card" id="tr-trigger-note-card">
      <div class="card-header" style="margin-bottom:10px;">
        <h3 class="card-title"><span class="card-title-icon">${icon('tag', 16)}</span>内嵌触发词与训练备注</h3>
      </div>
      ${triggers.length ? `
        <div class="tr-inline-row" style="margin-bottom:${comment ? '10px' : '0'};">
          <span class="tiny tertiary" style="flex:none;">触发词</span>
          <div class="flex wrap gap-6" style="gap:6px;flex:1;">
            ${triggers.map(t => `<button type="button" class="tag-pill" data-tr-copy-tag="${escapeAttr(t)}" title="点击复制">${escapeHtml(t)}</button>`).join('')}
            <button type="button" class="btn btn-ghost btn-sm" id="tr-copy-all-tw" style="padding:2px 8px;font-size:11px;">${icon('copy', 11)}复制全部</button>
          </div>
        </div>
      ` : ''}
      ${comment ? `
        <div class="tr-inline-row">
          <span class="tiny tertiary" style="flex:none;">备注</span>
          <div class="tr-comment-text selectable" id="tr-comment-box" title="点击复制备注">${escapeHtml(comment)}</div>
        </div>
      ` : ''}
    </div>
  `;
}

function renderParamsListInner(data, item, root) {
  const listHost = root.querySelector('#tr-params-list-host');
  if (!listHost) return;
  const srcFilter = item._trSourceFilter || 'all';
  const filterText = item._trFilterText || '';

  const filterRow = (r) => {
    if (srcFilter === 'meta' && r.source !== 'meta') return false;
    if (srcFilter === 'infer' && r.source !== 'infer') return false;
    if (filterText) {
      const q = filterText.toLowerCase();
      const hay = `${r.label} ${r.canonical} ${r.key} ${r.source_field_key || ''} ${r.value_text || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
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
      <details class="tr-group-details tr-group-inline" data-group-key="${escapeAttr(gid)}" ${open ? 'open' : ''}>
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

  listHost.innerHTML = `
    <div class="tr-params-toolbar">
      <div class="segmented seg-sm" id="tr-source-seg">
        <button type="button" class="seg-btn ${srcFilter === 'all' ? 'active' : ''}" data-tr-src="all">全部</button>
        <button type="button" class="seg-btn ${srcFilter === 'meta' ? 'active' : ''}" data-tr-src="meta">内嵌</button>
        <button type="button" class="seg-btn ${srcFilter === 'infer' ? 'active' : ''}" data-tr-src="infer">张量实测</button>
      </div>
      <div class="search-box tr-search-box">
        <span class="search-icon">${icon('search', 13)}</span>
        <input type="text" id="tr-filter-input" class="input input-sm" placeholder="搜索参数…" value="${escapeAttr(filterText)}" autocomplete="off">
      </div>
      <div class="flex gap-6" style="margin-left:auto;">
        <button class="btn btn-ghost btn-sm" type="button" id="tr-expand-all">展开</button>
        <button class="btn btn-ghost btn-sm" type="button" id="tr-collapse-all">收起</button>
      </div>
    </div>
    <div id="tr-groups-wrap">
      ${groupsHtml || `<div class="tiny muted" style="padding:12px 2px;">没有匹配的参数项。</div>`}
    </div>
  `;

  listHost.querySelectorAll('[data-tr-src]').forEach(btn => {
    btn.addEventListener('click', () => {
      item._trSourceFilter = btn.getAttribute('data-tr-src') || 'all';
      renderParamsListInner(data, item, root);
    });
  });

  let searchTimer = null;
  const searchInput = listHost.querySelector('#tr-filter-input');
  if (searchInput) {
    searchInput.addEventListener('input', () => {
      item._trFilterText = searchInput.value;
      const sel = searchInput.selectionStart;
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => {
        // 仅重绘分组容器与工具栏 active 态，保留输入框本身以免丢焦点
        const prevFocus = document.activeElement === searchInput;
        const selNow = searchInput.selectionStart;
        renderParamsListInner(data, item, root);
        const ni = root.querySelector('#tr-filter-input');
        if (ni && prevFocus) {
          ni.focus({ preventScroll: true });
          try { ni.setSelectionRange(selNow, selNow); } catch (e) { /* ignore */ }
        }
      }, 160);
    });
  }

  listHost.querySelectorAll('.tr-group-details').forEach(det => {
    det.addEventListener('toggle', () => {
      if (!item._trGroupOpen) item._trGroupOpen = {};
      item._trGroupOpen[det.getAttribute('data-group-key')] = det.open;
    });
  });

  listHost.querySelector('#tr-expand-all')?.addEventListener('click', () => {
    if (!item._trGroupOpen) item._trGroupOpen = {};
    listHost.querySelectorAll('.tr-group-details').forEach(d => {
      d.open = true;
      item._trGroupOpen[d.getAttribute('data-group-key')] = true;
    });
  });
  listHost.querySelector('#tr-collapse-all')?.addEventListener('click', () => {
    if (!item._trGroupOpen) item._trGroupOpen = {};
    listHost.querySelectorAll('.tr-group-details').forEach(d => {
      d.open = false;
      item._trGroupOpen[d.getAttribute('data-group-key')] = false;
    });
  });

  bindRowExpansion(listHost);
}

async function renderTrainingParamsSubseg(host, item, ctx) {
  const info = item.info || {};
  const a = info.analysis || {};
  const ss = a.sample_scale || null;

  const renderLoaded = (data) => {
    if (!isViewAlive(item, host, 'training') || item._trSection !== 'params') return;
    if (!data || data.ok === false) {
      host.innerHTML = `<div class="card"><div class="small muted">${escapeHtml((data && data.error) || '当前文件未内嵌可读取的训练参数。')}</div></div>`;
      return;
    }
    const bkHtml = renderBucketsHtml(data.buckets);
    host.innerHTML = `
      <div class="tr-params-top-grid ${bkHtml ? 'has-bk' : ''}">
        ${renderSampleScaleCard(data.sample_scale || ss)}
        ${bkHtml}
      </div>
      ${renderTriggerNoteCard(info, a)}
      <div class="card tr-params-main-card" id="tr-params-main-card">
        <div id="tr-params-list-host"></div>
      </div>
    `;
    host.querySelector('#tr-copy-all-tw')?.addEventListener('click', () => {
      const btns = Array.from(host.querySelectorAll('[data-tr-copy-tag]')).map(b => b.getAttribute('data-tr-copy-tag'));
      if (btns.length) { copyText(btns.join(', '), false, '内嵌触发词'); }
    });
    host.querySelectorAll('[data-tr-copy-tag]').forEach(el => {
      el.addEventListener('click', () => {
        copyText(el.getAttribute('data-tr-copy-tag'), false, '标签');
        el.classList.add('just-copied');
        setTimeout(() => el.classList.remove('just-copied'), 700);
      });
    });
    host.querySelector('#tr-comment-box')?.addEventListener('click', () => {
      const txt = (a.training_comment || (info.raw_metadata || {})['ss_training_comment'] || '').toString().trim();
      if (txt) copyText(txt, false, '训练备注');
    });
    renderParamsListInner(data, item, host);
  };

  if (item._trData && item._trDataRef === info) {
    renderLoaded(item._trData);
    return;
  }
  host.innerHTML = `
    <div class="card tr-loading-card"><div class="spinner"></div><div class="muted small">正在读取内嵌训练参数…</div></div>
  `;
  try {
    const data = await api('training/get', { path: item.path });
    item._trData = data;
    item._trDataRef = info;
    renderLoaded(data);
  } catch (e) {
    if (!isViewAlive(item, host, 'training') || item._trSection !== 'params') return;
    host.innerHTML = `<div class="card"><div class="small muted" style="color:var(--orange-text);">读取参数失败：${escapeHtml(e.message || String(e))}</div></div>`;
  }
}

// ---------------- 训练与标签 主入口 ----------------
export function renderTrainingView(container, item, ctx) {
  if (item._trSection !== 'params' && item._trSection !== 'tags') item._trSection = 'params';
  const sec = item._trSection;

  container.innerHTML = `
    <div class="view-subseg-bar">
      <div class="segmented seg-sm">
        <button type="button" class="seg-btn ${sec === 'params' ? 'active' : ''}" data-tr-subseg="params">超参与样本</button>
        <button type="button" class="seg-btn ${sec === 'tags' ? 'active' : ''}" data-tr-subseg="tags">标签统计</button>
      </div>
    </div>
    <div id="tr-subseg-body"></div>
  `;

  container.querySelectorAll('[data-tr-subseg]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-tr-subseg');
      if (next && next !== item._trSection) {
        item._trSection = next;
        renderTrainingView(container, item, ctx);
      }
    });
  });

  const body = container.querySelector('#tr-subseg-body');
  if (sec === 'tags') {
    renderTagStatsPanel(body, item);
  } else {
    renderTrainingParamsSubseg(body, item, ctx);
  }
}

// ============================ 权重与对比 ============================

function fetchWeightRoute(item, route, stateKey) {
  const st = item[stateKey];
  if (st && st.status === 'done' && st.ref === item.info) return Promise.resolve(st.data);
  if (st && st.status === 'loading' && st.promise) return st.promise;
  const promise = api(route, { path: item.path }).then(data => {
    item[stateKey] = { status: 'done', ref: item.info, data };
    return data;
  }).catch(err => {
    const data = { ok: false, available: false, error: (err && err.message) ? err.message : String(err || '读取失败') };
    item[stateKey] = { status: 'done', ref: item.info, data };
    return data;
  });
  item[stateKey] = { status: 'loading', ref: item.info, promise };
  return promise;
}

function renderEnergyCurveSvg(curve) {
  if (!curve || curve.length < 2) return '';
  const W = 680, H = 190;
  const padL = 38, padR = 16, padT = 14, padB = 26;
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
        return `<text x="${x}" y="${H - 7}" text-anchor="middle" class="chart-axis-text">${k}</text>`;
      }).join('')}
      <path d="${areaPath}" fill="url(#wEnergyFill)"/>
      <path d="${linePath}" fill="none" stroke="#0071E3" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      ${[0, Math.floor(pts.length / 2), pts.length - 1].filter((v, i, a) => v >= 0 && a.indexOf(v) === i).map(i => `<circle cx="${pts[i][0].toFixed(1)}" cy="${pts[i][1].toFixed(1)}" r="3.2" fill="#0071E3"/>`).join('')}
    </svg>
  `;
}

function renderHistogramSvg(bins) {
  if (!bins || !bins.length) return '';
  const W = 640, H = 170;
  const padL = 36, padR = 12, padT = 14, padB = 30;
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
      <text x="${padL}" y="${H - 9}" text-anchor="start" class="chart-axis-text">${Number(bins[0].lo).toPrecision(3)}</text>
      <text x="${(W - padR)}" y="${H - 9}" text-anchor="end" class="chart-axis-text">${Number(bins[bins.length - 1].hi).toPrecision(3)}</text>
      <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" class="chart-axis-text">${numText(maxC)}</text>
    </svg>
  `;
}

function isWeightsEnergyAlive(item, root) {
  return isViewAlive(item, root, 'weights') && item._wSection === 'energy';
}

function renderWeightsEnergy(item, ctx, root) {
  const ovDone = item._wOvState && item._wOvState.status === 'done' && item._wOvState.ref === item.info;
  const enDone = item._wEnState && item._wEnState.status === 'done' && item._wEnState.ref === item.info;

  if (ovDone && enDone) {
    renderWeightsEnergyMerged(item._wOvState.data, item._wEnState.data, item, ctx, root);
    return;
  }

  root.innerHTML = `
    <div class="card tr-loading-card"><div class="spinner"></div><div class="muted small">正在读取权重张量统计…</div></div>
  `;

  Promise.all([
    fetchWeightRoute(item, 'weights/overview', '_wOvState'),
    fetchWeightRoute(item, 'weights/energy', '_wEnState'),
  ]).then(([ov, energy]) => {
    if (!isWeightsEnergyAlive(item, root)) return;
    renderWeightsEnergyMerged(ov, energy, item, ctx, root);
  });
}

function renderWeightsEnergyMerged(ov, energy, item, ctx, root) {
  if (!isWeightsEnergyAlive(item, root)) return;

  // 1) 概览紧凑条
  let summaryHtml = '';
  if (ov && ov.available) {
    const rs = ov.rs_lora || {};
    const pr = ov.pairing || {};
    const st = ov.structures || {};
    const dtypes = Array.isArray(ov.dtype_breakdown) ? ov.dtype_breakdown : [];
    const flags = Array.isArray(st.flags) ? st.flags : [];
    const rsState = rs.embedded_enabled === null || rs.embedded_enabled === undefined ? '未记录' : (rs.embedded_enabled ? '开启' : '关闭');

    summaryHtml = `
      <div class="card" id="w-summary-card">
        <div class="card-header" style="margin-bottom:10px;">
          <h3 class="card-title"><span class="card-title-icon">${icon('box', 16)}</span>权重概览</h3>
          <div class="flex wrap gap-6" style="gap:4px;">
            ${flags.slice(0, 5).map(f => `<span class="struct-flag" style="font-size:11px;">${escapeHtml(f)}</span>`).join('')}
          </div>
        </div>
        <div class="w-stat-grid" style="grid-template-columns:repeat(auto-fit,minmax(130px,1fr));">
          <div class="w-stat-box" title="占总参数 ${numText((ov.down_ratio || 0) + (ov.up_ratio || 0), 2)}%"><div class="tiny tertiary">LoRA 参数量</div><div class="w-stat-val mono">${escapeHtml(ov.adapter_param_text || '—')}</div></div>
          <div class="w-stat-box" title="${numText(ov.non_main_rank_count || 0)} 个非主秩模块"><div class="tiny tertiary">主 Rank</div><div class="w-stat-val mono">${ov.rank ?? '—'}</div></div>
          <div class="w-stat-box" title="down ${numText(pr.down_count)} / up ${numText(pr.up_count)}"><div class="tiny tertiary">已配对模块</div><div class="w-stat-val mono">${numText(pr.paired_count)}</div></div>
          <div class="w-stat-box" title="${escapeAttr(rs.effective_kind || '')}"><div class="tiny tertiary">等效缩放</div><div class="w-stat-val mono">${rs.effective_scale !== null && rs.effective_scale !== undefined ? numText(rs.effective_scale, 6) : '—'}</div></div>
        </div>
        ${dtypes.length ? `
          <div class="mt-12">
            <div class="dtype-stack-bar">
              ${dtypes.map((d, i) => `<div class="dtype-seg dtype-c-${i % 5}" style="width:${Math.max(0, d.params_ratio)}%;" title="${escapeAttr(`${d.dtype}：${d.params_ratio}%`)}"></div>`).join('')}
            </div>
            <div class="flex wrap gap-8 mt-8" style="gap:10px;">
              ${dtypes.map((d, i) => `<span class="tiny tertiary" style="display:inline-flex;align-items:center;gap:4px;"><span class="dtype-seg-dot dtype-c-${i % 5}" style="width:7px;height:7px;border-radius:50%;display:inline-block;"></span><span class="mono">${escapeHtml(d.dtype)} ${numText(d.params_ratio, 1)}%</span></span>`).join('')}
            </div>
          </div>
        ` : ''}
        <div class="w-rs-inline-line">
          <span>rsLoRA <b>${escapeHtml(rsState)}</b></span>
          <span class="tiny tertiary">·</span>
          <span>Alpha <b class="mono">${rs.alpha !== null && rs.alpha !== undefined ? numText(rs.alpha) : '—'}</b></span>
          <span class="tiny tertiary">·</span>
          <span>标准缩放 <b class="mono">${numText(rs.standard_scale, 4)}</b></span>
          <span class="tiny tertiary">·</span>
          <span>rsLoRA 缩放 <b class="mono">${numText(rs.rslora_scale, 4)}</b></span>
          ${ov.down_param_text ? `<span class="tiny tertiary">·</span><span class="tiny tertiary">down ${escapeHtml(ov.down_param_text)} / up ${escapeHtml(ov.up_param_text || '—')}</span>` : ''}
        </div>
      </div>
    `;
  }

  // 2) 能量曲线与客观数值
  let energyCurveHtml = '';
  if (energy && energy.available) {
    const s = energy.summary || {};
    const curve = Array.isArray(energy.energy_curve) ? energy.energy_curve : [];
    const p50 = curve.find(pt => Number(pt.pct) >= 50);
    const p80 = curve.find(pt => Number(pt.pct) >= 80);
    energyCurveHtml = `
      <div class="card" id="w-energy-curve-card">
        <div class="card-header" style="margin-bottom:8px;flex-wrap:wrap;gap:8px;">
          <h3 class="card-title"><span class="card-title-icon">${icon('sparkles', 16)}</span>主成分能量分布</h3>
          <div class="flex wrap tiny mono muted" style="gap:10px;align-items:center;">
            <span>Top1 <b>${s.top1_pct !== null && s.top1_pct !== undefined ? s.top1_pct + '%' : '—'}</b></span>
            <span>Top8 <b>${s.top8_pct !== null && s.top8_pct !== undefined ? s.top8_pct + '%' : '—'}</b></span>
            <span>50% 能量 <b>${p50 ? p50.k : '—'}</b> 维</span>
            <span>80% 能量 <b>${p80 ? p80.k : '—'}</b> 维</span>
            ${energy.truncated ? `<span class="tertiary">（统计 ${numText(energy.analyzed_modules)} / ${numText(energy.down_modules_total)} 模块）</span>` : ''}
          </div>
        </div>
        ${curve.length >= 2 ? renderEnergyCurveSvg(curve) : '<div class="tiny tertiary">矩阵范数为 0 或模块不足，未生成能量曲线。</div>'}
      </div>
    `;
  } else if (energy && energy.error) {
    energyCurveHtml = `<div class="card"><div class="small muted">${escapeHtml(energy.error)}</div></div>`;
  }

  // 3) 统一模块明细表数据准备
  const energyRows = (energy && energy.available && Array.isArray(energy.rms_rows) && energy.rms_rows.length)
    ? energy.rms_rows
    : ((energy && energy.available && Array.isArray(energy.top_rms)) ? energy.top_rms : []);
  const mismatchMap = new Map();
  if (ov && ov.available && ov.pairing && Array.isArray(ov.pairing.mismatches)) {
    ov.pairing.mismatches.forEach(m => { if (m && m.module) mismatchMap.set(m.module, m); });
  }

  // 4) DoRA Scale 与异常折叠组
  const pr = (ov && ov.available && ov.pairing) || {};
  const fl = (ov && ov.available && ov.floating) || { count: 0, items: [] };
  const ds = (energy && energy.available && energy.dora_scale && energy.dora_scale.available) ? energy.dora_scale : null;

  let foldsHtml = '';
  if (mismatchMap.size > 0) {
    foldsHtml += `
      <details class="fold-card w-fold-card">
        <summary><span>维度不一致模块（${mismatchMap.size}）</span></summary>
        <div class="fold-content table-wrap">
          <table class="tr-mini-table">
            <thead><tr><th>模块</th><th>down 形状</th><th>up 形状</th><th>说明</th></tr></thead>
            <tbody>${Array.from(mismatchMap.values()).map(m => `<tr><td class="mono small">${escapeHtml(m.module)}</td><td class="mono small">[${(m.down_shape || []).join(', ')}]</td><td class="mono small">[${(m.up_shape || []).join(', ')}]</td><td class="small muted">${escapeHtml(m.reason || '')}</td></tr>`).join('')}</tbody>
          </table>
        </div>
      </details>
    `;
  }
  if ((pr.unpaired_down && pr.unpaired_down.length) || (pr.unpaired_up && pr.unpaired_up.length)) {
    foldsHtml += `
      <details class="fold-card w-fold-card">
        <summary><span>未配对模块（仅 down ${numText(pr.unpaired_down_count)} / 仅 up ${numText(pr.unpaired_up_count)}）</span></summary>
        <div class="fold-content tiny mono" style="line-height:1.7;word-break:break-all;">
          ${(pr.unpaired_down || []).length ? `<div>仅 down：${pr.unpaired_down.map(escapeHtml).join('、')}</div>` : ''}
          ${(pr.unpaired_up || []).length ? `<div class="mt-4">仅 up：${pr.unpaired_up.map(escapeHtml).join('、')}</div>` : ''}
        </div>
      </details>
    `;
  }
  if (fl.count > 0 && Array.isArray(fl.items) && fl.items.length) {
    foldsHtml += `
      <details class="fold-card w-fold-card">
        <summary><span>游离张量与附加权重（${numText(fl.count)} 个 · ${numText(fl.total_params)} 参数）</span></summary>
        <div class="fold-content tr-dataset-table-wrap" style="max-height:300px;overflow:auto;">
          <table class="tr-mini-table">
            <thead><tr><th>张量名称</th><th>类型</th><th>形状</th><th>精度</th><th>参数量</th></tr></thead>
            <tbody>${fl.items.map(x => `<tr>
              <td class="mono small" title="${escapeAttr(x.name)}">${escapeHtml(shortText(x.name, 56))}</td>
              <td class="small muted">${escapeHtml(x.kind || '')}</td>
              <td class="mono small">[${(x.shape || []).join(', ')}]</td>
              <td class="mono small">${escapeHtml(x.dtype || '')}</td>
              <td class="mono small">${numText(x.params)}</td>
            </tr>`).join('')}</tbody>
          </table>
        </div>
      </details>
    `;
  }
  if (ds) {
    foldsHtml += `
      <details class="fold-card w-fold-card" id="dora-scale-details">
        <summary><span>DoRA Scale 分布（${numText(ds.tensor_count)} 个缩放张量）</span></summary>
        <div class="fold-content">
          <div class="w-stat-grid" style="grid-template-columns:repeat(6,minmax(0,1fr));">
            ${[['均值', 'mean'], ['中位数', 'median'], ['标准差', 'std'], ['最小值', 'min'], ['最大值', 'max'], ['样本数', 'count']].map(([lb, k]) => `
              <div class="w-stat-box" style="padding:10px;"><div class="tiny tertiary">${lb}</div><div class="mono" style="font-size:15px;font-weight:600;margin-top:4px;">${numText(ds.stats && ds.stats[k], 6)}</div></div>
            `).join('')}
          </div>
          <div class="mt-12">${renderHistogramSvg(ds.bins)}</div>
        </div>
      </details>
    `;
  }

  const groupsMap = new Map();
  energyRows.forEach(r => {
    const g = r.group || '';
    if (g && !groupsMap.has(g)) groupsMap.set(g, r.group_label || g);
  });
  const groupOpts = Array.from(groupsMap.entries()).sort((a, b) => a[1].localeCompare(b[1], 'zh-CN'));

  const hasModules = energyRows.length > 0 || mismatchMap.size > 0;

  root.innerHTML = `
    ${summaryHtml}
    ${energyCurveHtml}
    ${hasModules ? `
      <div class="card" id="w-module-table-card">
        <div class="card-header w-mod-head-bar">
          <h3 class="card-title" style="margin:0;">模块明细</h3>
          <div class="w-mod-toolbar">
            <div class="search-box w-mod-search-box">
              <span class="search-icon">${icon('search', 13)}</span>
              <input type="text" id="w-mod-search" class="input input-sm" placeholder="搜索模块名…" value="${escapeAttr((item._wModView && item._wModView.q) || '')}" autocomplete="off">
            </div>
            <select class="input input-sm w-mod-group-select" id="w-mod-group">
              <option value="*">全部分组</option>
              ${groupOpts.map(([gk, gl]) => `<option value="${escapeAttr(gk)}" ${(item._wModView && item._wModView.group) === gk ? 'selected' : ''}>${escapeHtml(gl)}</option>`).join('')}
            </select>
            <span class="tiny tertiary mono" id="w-mod-count"></span>
          </div>
        </div>
        <div class="w-mod-table-wrap">
          <table class="tr-mini-table w-mod-table">
            <thead>
              <tr id="w-mod-thead-row">
                <th data-wsort="module" class="w-sort-th">模块名 <span class="w-sort-arrow"></span></th>
                <th style="width:130px;">分组</th>
                <th data-wsort="rank" class="w-sort-th" style="width:74px;text-align:right;">Rank <span class="w-sort-arrow"></span></th>
                <th data-wsort="rms" class="w-sort-th" style="width:100px;text-align:right;">RMS <span class="w-sort-arrow"></span></th>
                <th data-wsort="frobenius" class="w-sort-th" style="width:120px;text-align:right;">Frobenius <span class="w-sort-arrow"></span></th>
                <th style="width:86px;">状态</th>
              </tr>
            </thead>
            <tbody id="w-mod-tbody"></tbody>
          </table>
        </div>
      </div>
    ` : ''}
    ${foldsHtml ? `<div class="w-folds-wrap">${foldsHtml}</div>` : ''}
  `;

  if (!hasModules) {
    // 无模块表且无任何概览（如 GGUF）时给一句客观提示
    if (!summaryHtml && !energyCurveHtml && !foldsHtml) {
      root.innerHTML = `<div class="card"><div class="small muted">${escapeHtml((ov && ov.error) || (energy && energy.error) || '当前文件不支持权重张量统计。')}</div></div>`;
    }
    return;
  }

  if (!item._wModView || typeof item._wModView !== 'object') {
    item._wModView = { q: '', group: '*', sortBy: 'rms', sortDir: 'desc' };
  }
  const st = item._wModView;

  const renderRows = () => {
    const tbody = root.querySelector('#w-mod-tbody');
    const countEl = root.querySelector('#w-mod-count');
    if (!tbody) return;
    const q = String(st.q || '').trim().toLowerCase();
    const group = st.group || '*';
    const filtered = energyRows.filter(r => {
      if (group !== '*' && r.group !== group) return false;
      if (q && !String(r.module || '').toLowerCase().includes(q)) return false;
      return true;
    });

    const sortBy = st.sortBy || 'rms';
    const dir = st.sortDir === 'asc' ? 1 : -1;
    filtered.sort((a, b) => {
      let va = a[sortBy], vb = b[sortBy];
      if (sortBy === 'module') {
        return String(va || '').localeCompare(String(vb || '')) * dir;
      }
      va = Number(va) || 0; vb = Number(vb) || 0;
      return (va - vb) * dir;
    });

    tbody.innerHTML = filtered.map(r => {
      const mm = mismatchMap.get(r.module);
      return `<tr>
        <td class="mono small w-mod-name-cell" title="${escapeAttr(r.module)}">${escapeHtml(r.module)}</td>
        <td class="small muted" style="white-space:nowrap;">${escapeHtml(r.group_label || r.group || '—')}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;">${numText(r.rank)}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;">${numText(r.rms, 6)}</td>
        <td class="mono" style="text-align:right;white-space:nowrap;">${numText(r.frobenius, 4)}</td>
        <td style="white-space:nowrap;">${mm ? `<span class="badge badge-apricot" style="font-size:10.5px;" title="${escapeAttr(mm.reason || '维度不一致')}">维度异常</span>` : '<span class="tiny tertiary">—</span>'}</td>
      </tr>`;
    }).join('') || `<tr><td colspan="6" class="small muted" style="text-align:center;padding:18px;">没有匹配的模块</td></tr>`;

    if (countEl) countEl.textContent = `${filtered.length} / ${energyRows.length}`;
    root.querySelectorAll('#w-mod-thead-row th.w-sort-th').forEach(th => {
      const key = th.getAttribute('data-wsort');
      const arrow = th.querySelector('.w-sort-arrow');
      if (arrow) arrow.textContent = key === sortBy ? (dir === 1 ? '↑' : '↓') : '';
      th.classList.toggle('active-sort', key === sortBy);
    });
  };

  root.querySelectorAll('#w-mod-thead-row th.w-sort-th').forEach(th => {
    th.addEventListener('click', () => {
      const key = th.getAttribute('data-wsort');
      if (!key) return;
      if (st.sortBy === key) {
        st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
      } else {
        st.sortBy = key;
        st.sortDir = key === 'module' ? 'asc' : 'desc';
      }
      renderRows();
    });
  });

  const searchInp = root.querySelector('#w-mod-search');
  searchInp?.addEventListener('input', () => {
    st.q = searchInp.value;
    renderRows();
  });
  root.querySelector('#w-mod-group')?.addEventListener('change', (e) => {
    st.group = e.target.value || '*';
    renderRows();
  });

  renderRows();
}

export function renderWeightsView(container, item, ctx) {
  if (item._wSection !== 'energy' && item._wSection !== 'compare') item._wSection = 'energy';
  const sec = item._wSection;

  container.innerHTML = `
    <div class="view-subseg-bar">
      <div class="segmented seg-sm">
        <button type="button" class="seg-btn ${sec === 'energy' ? 'active' : ''}" data-w-subseg="energy">能量与结构</button>
        <button type="button" class="seg-btn ${sec === 'compare' ? 'active' : ''}" data-w-subseg="compare">两版权重对比</button>
      </div>
    </div>
    <div id="w-subseg-body"></div>
  `;

  container.querySelectorAll('[data-w-subseg]').forEach(btn => {
    btn.addEventListener('click', () => {
      const next = btn.getAttribute('data-w-subseg');
      if (next && next !== item._wSection) {
        item._wSection = next;
        renderWeightsView(container, item, ctx);
      }
    });
  });

  const body = container.querySelector('#w-subseg-body');
  if (sec === 'compare') {
    renderCompareSection(item, ctx, body);
  } else {
    renderWeightsEnergy(item, ctx, body);
  }
}

// ---------------- 两版权重对比 ----------------
export function renderCompareSection(item, ctx, root) {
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
  let pathA = item._wcA || item.path;
  if (item._wcB === pathA) item._wcB = '';
  if (!item._wcB) {
    const best = pickSmartB(pathA);
    item._wcB = best ? best.path : '';
  }
  const pathB = item._wcB;

  const optHtml = (sel) => candidates.map(c => `<option value="${escapeAttr(c.path)}" ${c.path === sel ? 'selected' : ''}>${escapeHtml(c.name)}</option>`).join('');

  root.innerHTML = `
    <div class="card">
      ${candidates.length < 2 ? `
        <div class="tiny muted">队列中少于 2 个 safetensors 模型，先导入另一版本后再对比。</div>
      ` : `
        <div class="wc-pick-bar">
          <div class="wc-pick-item">
            <span class="tiny tertiary">A</span>
            <select class="input input-sm mono" id="wc-select-a" title="基准模型 A">${optHtml(pathA)}</select>
          </div>
          <div class="wc-pick-item">
            <span class="tiny tertiary">B</span>
            <select class="input input-sm mono" id="wc-select-b" title="对照模型 B">${optHtml(pathB)}</select>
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
    area.innerHTML = `<div class="tr-loading-card"><div class="spinner"></div><div class="muted small">正在计算余弦相似度与相对 L2…</div></div>`;
    try {
      const res = await api('weights/compare', { path_a: a, path_b: b });
      if (!item._wcResultCache || item._wcResultCache.key !== key) {
        item._wcResultCache = { key, data: res };
      }
      if (area.isConnected && state.activePath === item.path) {
        const ta = root.querySelector('#wc-result-area') || area;
        renderCompareResult(res, ta);
      }
    } catch (e) {
      const ta = root.querySelector('#wc-result-area') || area;
      if (ta && ta.isConnected) ta.innerHTML = `<div class="tiny muted">对比失败：${escapeHtml(e.message || String(e))}</div>`;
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
      <div class="w-stat-box"><div class="tiny tertiary">相同 / 变化</div><div class="w-stat-val mono">${numText(res.identical_count)} / ${numText(res.changed_count)}</div></div>
      <div class="w-stat-box"><div class="tiny tertiary">平均余弦相似度</div><div class="w-stat-val mono">${numText(ov.mean_cosine, 6)}</div></div>
      <div class="w-stat-box"><div class="tiny tertiary">平均相对 L2</div><div class="w-stat-val mono">${numText(ov.mean_rel_l2, 6)}</div></div>
    </div>
    ${!res.compared_count ? `<div class="tiny muted mt-8">两文件间没有同名且形状一致的矩阵张量。</div>` : ''}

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
        <div class="small" style="font-weight:600;margin-bottom:8px;">变化最大的 20 个张量</div>
        <div class="tr-dataset-table-wrap" style="max-height:360px;overflow:auto;">
          <table class="tr-mini-table">
            <thead><tr><th>张量名称</th><th style="width:11%;">分组</th><th style="width:11%;text-align:right;">余弦相似度</th><th style="width:10%;text-align:right;">相对 L2</th><th style="width:10%;text-align:right;">A 幅度</th><th style="width:10%;text-align:right;">B 幅度</th></tr></thead>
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
