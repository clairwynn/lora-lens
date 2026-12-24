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
  if (row.source === 'infer') return '<span class="tr-src-badge tiny tertiary">张量实测</span>';
  if (row.source_label === '内嵌配置') return '<span class="tr-src-badge tiny tertiary" title="来自文件内嵌配置对象">内嵌配置</span>';
  return '';
}

function sourceLabelOf(row) {
  const sk = String(row.source_kind || row.source || '');
  if (sk === 'tensor' || sk === 'tensor_measured') return '张量实测';
  if (sk === 'config' || sk === 'embedded_config') return '内嵌配置';
  return '内嵌元数据';
}

function cleanCommentText(info, a) {
  const raw = (a && a.training_comment) || (info && info.raw_metadata && info.raw_metadata['ss_training_comment']) || '';
  const str = String(raw || '').trim();
  return /^(none|null|nil|undefined)$/i.test(str) ? '' : str;
}

function extractTriggers(info, a) {
  const raw = info.raw_metadata || {};
  let trigRaw = (a && Array.isArray(a.metadata_triggers) && a.metadata_triggers.length ? a.metadata_triggers : null)
    || raw['modelspec.trigger_words'] || raw['ss_trigger_words'] || raw['modelspec.trigger_phrase'] || raw['ss_trigger_phrase'] || '';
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
  return Array.from(new Set(triggers.filter(t => !/^(none|null|nil)$/i.test(t))));
}

function groupByCanon(data) {
  const map = new Map();
  const groups = (data && Array.isArray(data.groups)) ? data.groups : [];
  for (const g of groups) {
    for (const r of (g.rows || [])) {
      if (!map.has(r.canonical)) map.set(r.canonical, r);
    }
  }
  return map;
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
          ${hasDetail ? `<span class="tr-caret" aria-hidden="true">${icon('chevron-right', 13)}</span>` : ''}
        </div>
      </div>
      <div class="tr-row-detail" hidden>
        ${hasFullMore ? `<div class="tr-detail-pre tiny mono tertiary">${escapeHtml(row.full_value_text)}</div>` : ''}
        ${row.extra_note ? `<div class="tr-detail-pre tiny mono tertiary">${escapeHtml(row.extra_note)}</div>` : ''}
        ${row.conflict_text ? `<div class="tr-detail-pre tiny mono tertiary">${escapeHtml(row.conflict_text)}</div>` : ''}
        ${hasKv ? `
          <div class="kv-mini-table">
            ${row.kv.slice(0, 80).map(kv => `<div class="kv-row tr-kv-row"><span class="kv-key mono small">${escapeHtml(String(kv.k ?? kv.key ?? ''))}</span><span class="kv-val mono small tr-kv-val">${escapeHtml(String(kv.v !== undefined ? kv.v : (kv.value ?? '')))}</span></div>`).join('')}
          </div>
        ` : ''}
      </div>
    </div>
  `;
}

function bindRowExpansion(root) {
  root.querySelectorAll('.tr-row.expandable').forEach(el => {
    if (el.dataset.expBound === '1') return;
    el.dataset.expBound = '1';
    el.addEventListener('click', (e) => {
      if (e.target.closest('button, a')) return;
      const det = el.querySelector('.tr-row-detail');
      if (!det) return;
      const open = det.hidden;
      det.hidden = !open;
      el.classList.toggle('is-open', open);
    });
  });
}

// TR-02：核心参数速览只保留 Rank / Alpha / 学习率 / 训练步数 4 项（缺失项不硬凑空卡）
function renderTrainingSummaryCard(data, info, a) {
  const byCanon = groupByCanon(data);
  const pick = (canons) => {
    for (const c of canons) {
      const r = byCanon.get(c);
      if (!r) continue;
      const v = String(r.value_text || r.value || '').trim();
      if (v && v !== '—') return { val: v, full: r.full_value_text || v };
    }
    return null;
  };

  const specs = [
    { label: 'Rank / Dim', keys: ['dim'], fallback: (a && a.rank) ? { val: String(a.rank), full: '张量实测 Rank：' + a.rank } : null },
    { label: 'Alpha', keys: ['alpha'], fallback: (a && (a.alpha !== null && a.alpha !== undefined && a.alpha !== '')) ? { val: String(a.alpha), full: '张量实测 Alpha：' + a.alpha } : null },
    { label: '学习率', keys: ['lr'] },
    { label: '训练步数', keys: ['max_train_steps', 'saved_steps'] },
  ];
  const cells = [];
  for (const sp of specs) {
    const hit = pick(sp.keys) || sp.fallback;
    if (!hit) continue;
    cells.push({ label: sp.label, val: shortText(hit.val, 24), tip: hit.full });
  }
  if (!cells.length) return '';

  return `
    <div class="card ss-card-compact tr-summary-card" id="sample-scale-card">
      <div class="card-header tr-card-head">
        <h3 class="card-title"><span class="card-title-icon">${icon('layers', 15)}</span>核心参数速览</h3>
      </div>
      <div class="tr-ov-grid">
        ${cells.map(c => `
          <div class="tr-ov-cell" title="${escapeAttr(c.tip || c.label)}">
            <div class="tr-ov-label">${escapeHtml(c.label)}</div>
            <div class="tr-ov-val tabular">${escapeHtml(c.val)}</div>
          </div>
        `).join('')}
      </div>
    </div>
  `;
}

function renderSampleSectionCard(data, info, a) {
  const ssObj = (data && data.sample_scale) || (a && a.sample_scale) || {};
  const comment = cleanCommentText(info, a);
  const triggers = extractTriggers(info, a);
  const subs = Array.isArray(ssObj.subsets) ? ssObj.subsets : [];
  const bk = data && data.buckets;
  const hasBk = !!(bk && bk.available && Array.isArray(bk.items) && bk.items.length);

  const facts = [];
  if (ssObj.images !== null && ssObj.images !== undefined) {
    facts.push({ label: ssObj.images_label || '样本规模', text: `${numText(ssObj.images)} 张`, tip: '内嵌子集图片数汇总口径' });
  } else if (ssObj.images_kind === 'epoch_only' && ssObj.epoch_samples !== null && ssObj.epoch_samples !== undefined) {
    facts.push({ label: '每轮样本数', text: numText(ssObj.epoch_samples), tip: '原图张数未记录，显示每轮样本数' });
  }
  if (ssObj.epoch_samples !== null && ssObj.epoch_samples !== undefined && Number(ssObj.epoch_samples) !== Number(ssObj.images)) {
    facts.push({ label: '每轮样本', text: numText(ssObj.epoch_samples), tip: '单 Epoch 有效样本数（含重复次数）' });
  }

  if (!facts.length && !triggers.length && !comment && !subs.length && !hasBk) return '';

  let bkBody = '';
  if (hasBk) {
    const items = bk.items.map(it => ({ label: it.label || `${it.width} × ${it.height}`, count: Number(it.count ?? it.img_count) || 0 }));
    const maxC = Math.max(1, ...items.map(it => it.count));
    const bkTotal = Number(bk.total) || items.reduce((s, x) => s + x.count, 0);
    bkBody = `
      <details class="ss-sub-details tr-bk-fold">
        <summary><span>训练分桶分布（内嵌 ${numText(bkTotal)} 张）</span></summary>
        <div class="bucket-grid tr-bk-inline-grid">
          ${items.map(it => {
            const pct = maxC ? Math.max(3, Math.round(it.count / maxC * 100)) : 0;
            return `<div class="bucket-row"><span class="mono small bucket-label">${escapeHtml(it.label)}</span><div class="bucket-track"><div class="bucket-fill" style="--w:${pct}%;"></div></div><span class="mono small bucket-count tabular">${numText(it.count)}</span></div>`;
          }).join('')}
        </div>
      </details>
    `;
  }

  return `
    <div class="card tr-sample-card" id="tr-sample-card">
      <div class="card-header tr-card-head">
        <h3 class="card-title"><span class="card-title-icon">${icon('box', 15)}</span>样本与子集</h3>
        ${facts.length ? `<div class="tr-sample-facts tiny tertiary">${facts.map(f => `<span class="tr-fact-item" title="${escapeAttr(f.label + '：' + f.tip)}">${escapeHtml(f.label)} <b class="mono">${escapeHtml(f.text)}</b></span>`).join('<span class="ov-fact-sep" aria-hidden="true">·</span>')}</div>` : ''}
      </div>
      ${triggers.length ? `
        <div class="tr-ov-inline-row tr-tw-row">
          <span class="tr-ov-inline-label">内嵌触发词</span>
          <div class="tr-ov-tw-pills">
            ${triggers.map(t => `<button type="button" class="tag-pill" data-tr-copy-tag="${escapeAttr(t)}" title="点击复制触发词">${escapeHtml(t)}</button>`).join('')}
            <button type="button" class="btn btn-ghost btn-xs tr-ov-tw-all" id="tr-copy-all-tw" title="复制全部内嵌触发词">${icon('copy', 13)}复制全部</button>
          </div>
        </div>
      ` : ''}
      ${comment ? `
        <div class="tr-ov-inline-row tr-comment-row">
          <span class="tr-ov-inline-label">训练备注</span>
          <div class="tr-ov-comment tr-comment-clamp" id="tr-comment-box" role="button" tabindex="0" title="${escapeAttr(comment)}">${escapeHtml(comment)}</div>
        </div>
      ` : ''}
      ${subs.length ? `
        <details class="ss-sub-details">
          <summary><span>内嵌子集记录（${subs.length} 组）</span></summary>
          <div class="table-wrap tr-subs-table-wrap mt-8">
            <table class="tr-mini-table">
              <thead><tr><th>子集名称</th><th class="num-col">每图重复</th><th class="num-col">原图张数</th><th class="num-col">每轮样本</th></tr></thead>
              <tbody>
                ${subs.map(s => `<tr>
                  <td class="mono small" title="${escapeAttr(String(s.name || ''))}">${escapeHtml(String(s.name || '—'))}</td>
                  <td class="mono num-col tabular">${s.repeat !== null && s.repeat !== undefined ? numText(s.repeat) : '—'}</td>
                  <td class="mono num-col tabular">${s.img_count !== null && s.img_count !== undefined ? numText(s.img_count) : '—'}</td>
                  <td class="mono num-col tabular">${s.epoch_samples !== null && s.epoch_samples !== undefined ? numText(s.epoch_samples) : '—'}</td>
                </tr>`).join('')}
              </tbody>
            </table>
          </div>
        </details>
      ` : ''}
      ${bkBody}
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

  let nonEmptyIdx = 0;
  const groupsHtml = (data.groups || []).map((g, gi) => {
    const rows = (g.rows || []).filter(filterRow);
    if (!rows.length) return '';
    const gid = g.id || g.key;
    const gtitle = g.title || g.label || gid;
    const defOpen = (nonEmptyIdx < 2) || !!filterText;
    nonEmptyIdx += 1;
    const open = filterText ? true : (item._trGroupOpen && item._trGroupOpen[gid] !== undefined ? item._trGroupOpen[gid] : defOpen);
    return `
      <details class="tr-group-details tr-group-inline" data-group-key="${escapeAttr(gid)}" ${open ? 'open' : ''}>
        <summary class="tr-group-summary">
          <div class="tr-group-title-wrap">
            <span class="tr-group-title">${escapeHtml(gtitle)}</span>
            <span class="tr-group-count mono">${rows.length}</span>
          </div>
          <span class="tr-group-chevron" aria-hidden="true">${icon('chevron-down', 13)}</span>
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
      <div class="tr-list-btns flex gap-4">
        <button class="btn btn-ghost btn-xs" type="button" id="tr-expand-all">展开全部</button>
        <button class="btn btn-ghost btn-xs" type="button" id="tr-collapse-all">收起全部</button>
      </div>
    </div>
    <div id="tr-groups-wrap">
      ${groupsHtml || `<div class="empty-inline small muted">没有匹配的参数项。</div>`}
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
    const sum = det.querySelector('summary');
    if (!sum) return;
    sum.addEventListener('click', (ev) => {
      ev.preventDefault();
      if (!item._trGroupOpen) item._trGroupOpen = {};
      const nextOpen = !det.open;
      det.open = nextOpen;
      item._trGroupOpen[det.getAttribute('data-group-key')] = nextOpen;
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

function bindSampleEvents(scope, info, a) {
  scope.querySelector('#tr-copy-all-tw')?.addEventListener('click', () => {
    const btns = Array.from(scope.querySelectorAll('[data-tr-copy-tag]')).map(b => b.getAttribute('data-tr-copy-tag')).filter(Boolean);
    if (btns.length) copyText(btns.join(', '), false, '内嵌触发词');
  });
  scope.querySelectorAll('[data-tr-copy-tag]').forEach(el => {
    el.addEventListener('click', () => {
      copyText(el.getAttribute('data-tr-copy-tag'), false, '触发词');
      el.classList.add('just-copied');
      setTimeout(() => el.classList.remove('just-copied'), 700);
    });
  });
  const cBox = scope.querySelector('#tr-comment-box');
  if (cBox) {
    const doCopy = () => {
      const txt = cleanCommentText(info, a);
      if (txt) copyText(txt, false, '训练备注');
    };
    cBox.addEventListener('click', doCopy);
    cBox.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); doCopy(); }
    });
  }
}

async function renderTrainingParamsSections(container, item, ctx) {
  const info = item.info || {};
  const a = info.analysis || {};

  const paintAll = (data) => {
    if (!isViewAlive(item, container, 'training')) return;
    const coreHost = container.querySelector('#tr-core-host');
    const paramsHost = container.querySelector('#tr-params-host');
    const sampleHost = container.querySelector('#tr-sample-host');
    const listWrap = container.querySelector('#tr-params-list-host');
    if (!coreHost || !paramsHost || !sampleHost) return;

    coreHost.innerHTML = renderTrainingSummaryCard(data, info, a);
    sampleHost.innerHTML = renderSampleSectionCard(data, info, a);
    bindSampleEvents(sampleHost, info, a);

    const sampleSec = container.querySelector('#tr-sec-sample');
    const sampleAnchor = container.querySelector('#tr-anchor-sample');
    const hasSample = !!(sampleSec && sampleSec.querySelector('#tr-sample-card'));
    if (sampleAnchor) sampleAnchor.hidden = !hasSample;
    if (sampleSec) sampleSec.hidden = !hasSample;
    if (!hasSample && item._trSection === 'sample') {
      item._trSection = 'params';
      container.querySelectorAll('[data-tr-subseg]').forEach(b => {
        const on = b.getAttribute('data-tr-subseg') === 'params';
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', on ? 'true' : 'false');
      });
    }

    if (!data || data.ok === false) {
      paramsHost.innerHTML = `<div class="card tr-params-main-card" id="tr-params-main-card"><div class="empty-inline small muted">${escapeHtml((data && data.error) || '当前文件未内嵌可读取的训练参数，下方展示文件解析摘要。')}</div><div id="tr-params-list-host"></div></div>`;
      renderFallbackMetaGroups(info, a, container.querySelector('#tr-params-list-host'));
      return;
    }

    if (!paramsHost.querySelector('#tr-params-main-card')) {
      paramsHost.innerHTML = `<div class="card tr-params-main-card" id="tr-params-main-card"><div class="card-header tr-card-head"><h3 class="card-title"><span class="card-title-icon">${icon('file-text', 15)}</span>训练参数明细</h3></div><div id="tr-params-list-host"></div></div>`;
    }
    renderParamsListInner(data, item, container);
  };

  // 先用 inspect 已带的本地信息秒开样本段，避免接口返回前空白
  const initialSampleHost = container.querySelector('#tr-sample-host');
  if (initialSampleHost) {
    initialSampleHost.innerHTML = renderSampleSectionCard(item._trData || {}, info, a);
    bindSampleEvents(initialSampleHost, info, a);
  }

  if (item._trData && item._trDataRef === info) {
    paintAll(item._trData);
    return;
  }

  const paramsHost = container.querySelector('#tr-params-host');
  if (paramsHost) {
    paramsHost.innerHTML = `<div class="inset-panel tr-loading-inline"><span class="spinner"></span><span class="small muted">正在读取内嵌训练参数…</span></div>`;
  }
  try {
    const data = await api('training/get', { path: item.path });
    item._trData = data;
    item._trDataRef = info;
    paintAll(data);
  } catch (e) {
    if (!isViewAlive(item, container, 'training')) return;
    const ph = container.querySelector('#tr-params-host');
    if (ph) ph.innerHTML = `<div class="empty-inline small text-warn">读取参数失败：${escapeHtml(e.message || String(e))}</div>`;
  }
}

function renderFallbackMetaGroups(info, a, listHost) {
  if (!listHost) return;
  listHost.innerHTML = '';
}

// ---------------- 训练 主入口（吸顶分段导航 + 三段纵向流） ----------------
export function renderTrainingView(container, item, ctx) {
  const info = item.info || {};
  const a = info.analysis || {};
  const hasSampleHint = !!(
    cleanCommentText(info, a) ||
    extractTriggers(info, a).length ||
    (a.sample_scale && (a.sample_scale.images !== null && a.sample_scale.images !== undefined || (a.sample_scale.subsets || []).length))
  );
  let sec = ['params', 'sample', 'tags'].includes(item._trSection) ? item._trSection : 'params';
  if (sec === 'sample' && !hasSampleHint && item._trSection !== 'sample') sec = 'params';
  item._trSection = sec;

  container.innerHTML = `
    <div class="tr-page">
      <div class="tr-anchor-bar" id="tr-anchor-bar">
        <div class="tr-anchor-nav" role="tablist" aria-label="训练分段导航">
          <button type="button" class="tr-anchor-btn ${sec === 'params' ? 'active' : ''}" data-tr-subseg="params" role="tab" aria-selected="${sec === 'params'}">核心参数</button>
          <button type="button" class="tr-anchor-btn ${sec === 'sample' ? 'active' : ''}" data-tr-subseg="sample" role="tab" aria-selected="${sec === 'sample'}" id="tr-anchor-sample" ${!hasSampleHint ? 'hidden' : ''}>样本与子集</button>
          <button type="button" class="tr-anchor-btn ${sec === 'tags' ? 'active' : ''}" data-tr-subseg="tags" role="tab" aria-selected="${sec === 'tags'}">标签统计</button>
        </div>
      </div>
      <section class="tr-section" id="tr-sec-params" data-tr-sec="params">
        <div id="tr-core-host"></div>
        <div id="tr-params-host"></div>
      </section>
      <section class="tr-section" id="tr-sec-sample" data-tr-sec="sample" ${hasSampleHint ? '' : 'hidden'}>
        <div id="tr-sample-host"></div>
      </section>
      <section class="tr-section" id="tr-sec-tags" data-tr-sec="tags">
        <div id="tr-tags-host"></div>
      </section>
    </div>
  `;

  let tagsMounted = false;
  let io = null;
  let scrollTimer = null;
  let clickLockUntil = 0;
  const scroller = document.getElementById('content-scroll') || document.documentElement;

  const ensureTagsMounted = () => {
    if (tagsMounted) return;
    const host = container.querySelector('#tr-tags-host');
    if (!host || !host.isConnected) return;
    tagsMounted = true;
    renderTagStatsPanel(host, item);
  };

  const setActiveAnchor = (key) => {
    item._trSection = key;
    container.querySelectorAll('[data-tr-subseg]').forEach(b => {
      const on = b.getAttribute('data-tr-subseg') === key;
      b.classList.toggle('active', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
  };

  container.querySelectorAll('[data-tr-subseg]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.getAttribute('data-tr-subseg');
      if (!key) return;
      if (key === 'tags') ensureTagsMounted();
      setActiveAnchor(key);
      clickLockUntil = performance.now() + 700;
      const target = container.querySelector(`#tr-sec-${key}`);
      const reduce = !!state.config.reduceMotion || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
      if (target) {
        try { target.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' }); }
        catch (_) { target.scrollIntoView(); }
      }
    });
  });

  const onScroll = () => {
    if (!container.isConnected || !container.querySelector('#tr-anchor-bar')) {
      scroller.removeEventListener('scroll', onScroll);
      if (io) { io.disconnect(); io = null; }
      return;
    }
    if (performance.now() < clickLockUntil) return;
    if (scrollTimer) return;
    scrollTimer = setTimeout(() => {
      scrollTimer = null;
      if (!container.isConnected) return;
      const bar = container.querySelector('#tr-anchor-bar');
      const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
      let current = 'params';
      for (const key of ['params', 'sample', 'tags']) {
        const secEl = container.querySelector(`#tr-sec-${key}`);
        if (!secEl || secEl.hidden) continue;
        if (secEl.getBoundingClientRect().top <= barBottom + 40) current = key;
      }
      if (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 48) {
        current = 'tags';
      }
      if (current !== item._trSection) setActiveAnchor(current);
    }, 80);
  };
  scroller.addEventListener('scroll', onScroll, { passive: true });

  if ('IntersectionObserver' in window) {
    io = new IntersectionObserver((entries) => {
      if (entries.some(e => e.isIntersecting)) ensureTagsMounted();
    }, { root: scroller === document.documentElement ? null : scroller, rootMargin: '160px 0px' });
    const tagsSec = container.querySelector('#tr-sec-tags');
    if (tagsSec) io.observe(tagsSec);
  }

  if (sec === 'tags') {
    ensureTagsMounted();
    requestAnimationFrame(() => {
      if (!container.isConnected) return;
      const t = container.querySelector('#tr-sec-tags');
      if (t) {
        clickLockUntil = performance.now() + 350;
        t.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    });
  }

  renderTrainingParamsSections(container, item, ctx);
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
    <svg viewBox="0 0 ${W} ${H}" class="weight-svg-chart" preserveAspectRatio="xMidYMid meet" aria-label="主成分累积能量占比">
      <defs>
        <linearGradient id="wEnergyFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" class="energy-stop-start"/>
          <stop offset="100%" class="energy-stop-end"/>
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
      <path d="${linePath}" class="chart-stroke-accent" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
      ${[0, Math.floor(pts.length / 2), pts.length - 1].filter((v, i, a) => v >= 0 && a.indexOf(v) === i).map(i => `<circle cx="${pts[i][0].toFixed(1)}" cy="${pts[i][1].toFixed(1)}" r="3.2" class="chart-fill-accent"/>`).join('')}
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
    <svg viewBox="0 0 ${W} ${H}" class="weight-svg-chart" preserveAspectRatio="xMidYMid meet" aria-label="DoRA 缩放分布">
      <line x1="${padL}" y1="${padT + ih}" x2="${W - padR}" y2="${padT + ih}" class="chart-grid-line"/>
      ${bins.map((b, i) => {
        const bh = (b.count || 0) / maxC * ih;
        const x = padL + i * bw + 1.2;
        const y = padT + ih - bh;
        const tip = `${Number(b.lo).toPrecision(4)} ~ ${Number(b.hi).toPrecision(4)}：${b.count}`;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, bw - 2.4).toFixed(1)}" height="${Math.max(1, bh).toFixed(1)}" rx="2" class="chart-bar-accent"><title>${escapeHtml(tip)}</title></rect>`;
      }).join('')}
      <text x="${padL}" y="${H - 9}" text-anchor="start" class="chart-axis-text">${Number(bins[0].lo).toPrecision(3)}</text>
      <text x="${(W - padR)}" y="${H - 9}" text-anchor="end" class="chart-axis-text">${Number(bins[bins.length - 1].hi).toPrecision(3)}</text>
      <text x="${padL - 6}" y="${padT + 8}" text-anchor="end" class="chart-axis-text">${numText(maxC)}</text>
    </svg>
  `;
}

function isWeightsEnergyAlive(item, root) {
  return isViewAlive(item, root, 'weights');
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

  if (!item._wFullPromise || item._wFullRef !== item.info) {
    item._wFullRef = item.info;
    item._wFullPromise = api('weights/full', { path: item.path }).then(res => {
      const ov = (res && res.overview) ? res.overview : { ok: false, available: false, error: '权重概览为空' };
      const en = (res && res.energy) ? res.energy : { ok: false, available: false, error: '能量统计为空' };
      item._wOvState = { status: 'done', ref: item.info, data: ov };
      item._wEnState = { status: 'done', ref: item.info, data: en };
      return [ov, en];
    }).catch(async () => {
      return Promise.all([
        fetchWeightRoute(item, 'weights/overview', '_wOvState'),
        fetchWeightRoute(item, 'weights/energy', '_wEnState'),
      ]);
    });
  }

  item._wFullPromise.then(([ov, energy]) => {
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
        <div class="card-header">
          <h3 class="card-title"><span class="card-title-icon">${icon('box', 16)}</span>权重概览</h3>
          <div class="flex wrap gap-4">
            ${flags.slice(0, 5).map(f => `<span class="struct-flag">${escapeHtml(f)}</span>`).join('')}
          </div>
        </div>
        <div class="w-stat-grid">
          <div class="w-stat-box stat-box" title="占总参数 ${numText((ov.down_ratio || 0) + (ov.up_ratio || 0), 2)}%"><div class="tiny tertiary">LoRA 参数量</div><div class="w-stat-val mono">${escapeHtml(ov.adapter_param_text || '—')}</div></div>
          <div class="w-stat-box stat-box" title="${numText(ov.non_main_rank_count || 0)} 个非主秩模块"><div class="tiny tertiary">主 Rank</div><div class="w-stat-val mono">${ov.rank ?? '—'}</div></div>
          <div class="w-stat-box stat-box" title="down ${numText(pr.down_count)} / up ${numText(pr.up_count)}"><div class="tiny tertiary">已配对模块</div><div class="w-stat-val mono">${numText(pr.paired_count)}</div></div>
          <div class="w-stat-box stat-box" title="${escapeAttr(rs.effective_kind || '')}"><div class="tiny tertiary">等效缩放</div><div class="w-stat-val mono">${rs.effective_scale !== null && rs.effective_scale !== undefined ? numText(rs.effective_scale, 6) : '—'}</div></div>
        </div>
        ${dtypes.length ? `
          <div class="mt-12">
            <div class="dtype-stack-bar">
              ${dtypes.map((d, i) => `<div class="dtype-seg dtype-c-${i % 5}" style="--w:${Math.max(0, d.params_ratio)}%;" title="${escapeAttr(`${d.dtype}：${d.params_ratio}%`)}"></div>`).join('')}
            </div>
            <div class="flex wrap mt-8 gap-10">
              ${dtypes.map((d, i) => `<span class="dtype-legend-item tiny tertiary"><span class="dtype-seg-dot dtype-c-${i % 5}"></span><span class="mono">${escapeHtml(d.dtype)} ${numText(d.params_ratio, 1)}%</span></span>`).join('')}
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
        <div class="card-header wrap gap-8">
          <h3 class="card-title"><span class="card-title-icon">${icon('sparkles', 16)}</span>主成分能量分布</h3>
          <div class="flex wrap items-center tiny mono muted gap-10">
            <span>Top1 <b>${s.top1_pct !== null && s.top1_pct !== undefined ? s.top1_pct + '%' : '—'}</b></span>
            <span>Top8 <b>${s.top8_pct !== null && s.top8_pct !== undefined ? s.top8_pct + '%' : '—'}</b></span>
            <span>50% 能量 <b>${p50 ? p50.k : '—'}</b> 维</span>
            <span>80% 能量 <b>${p80 ? p80.k : '—'}</b> 维</span>
            ${energy.truncated ? `<span class="tertiary">（统计 ${numText(energy.analyzed_modules)} / ${numText(energy.down_modules_total)} 模块）</span>` : ''}
          </div>
        </div>
        ${curve.length >= 2 ? renderEnergyCurveSvg(curve) : '<div class="empty-inline tiny tertiary">矩阵范数为 0 或模块不足，未生成能量曲线。</div>'}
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
        <div class="fold-content tiny mono w-unpaired-list">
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
        <div class="fold-content tr-dataset-table-wrap w-float-table-wrap">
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
          <div class="w-stat-grid w-dora-stat-grid">
            ${[['均值', 'mean'], ['中位数', 'median'], ['标准差', 'std'], ['最小值', 'min'], ['最大值', 'max'], ['样本数', 'count']].map(([lb, k]) => `
              <div class="w-stat-box stat-box"><div class="tiny tertiary">${lb}</div><div class="mono w-stat-val">${numText(ds.stats && ds.stats[k], 6)}</div></div>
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
          <h3 class="card-title">模块明细</h3>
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
                <th class="w-col-group">分组</th>
                <th data-wsort="rank" class="w-sort-th num-col w-col-rank">Rank <span class="w-sort-arrow"></span></th>
                <th data-wsort="rms" class="w-sort-th num-col w-col-rms">RMS <span class="w-sort-arrow"></span></th>
                <th data-wsort="frobenius" class="w-sort-th num-col w-col-fro">Frobenius <span class="w-sort-arrow"></span></th>
                <th class="w-col-status">状态</th>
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
        <td class="small muted text-nowrap" title="${escapeAttr(r.group_label || r.group || '')}">${escapeHtml(r.group_label || r.group || '—')}</td>
        <td class="mono num-col tabular text-nowrap">${numText(r.rank)}</td>
        <td class="mono num-col tabular text-nowrap">${numText(r.rms, 6)}</td>
        <td class="mono num-col tabular text-nowrap">${numText(r.frobenius, 4)}</td>
        <td class="text-nowrap">${mm ? `<span class="badge badge-apricot" title="${escapeAttr(mm.reason || '维度不一致')}">维度异常</span>` : '<span class="tiny tertiary">—</span>'}</td>
      </tr>`;
    }).join('') || `<tr><td colspan="6" class="small muted table-empty-cell">没有匹配的模块</td></tr>`;

    if (countEl) countEl.textContent = `${filtered.length} / ${energyRows.length}`;
    root.querySelectorAll('#w-mod-thead-row th.w-sort-th').forEach(th => {
      const key = th.getAttribute('data-wsort');
      const arrow = th.querySelector('.w-sort-arrow');
      if (arrow) arrow.innerHTML = key === sortBy ? icon(dir === 1 ? 'arrow-up' : 'arrow-down', 13) : '';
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
  // 权重页只保留当前模型结构能量直出；两版权重对比已并入顶栏对比弹窗
  renderWeightsEnergy(item, ctx, container);
}
