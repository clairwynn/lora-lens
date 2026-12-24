// 两版权重张量对比（统一对比弹窗的「权重对比」模式）
// 自动预选当前模型与同系列最接近版本、选定即自动计算、跨开关结果缓存与防竞态

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast } from './ui.js';
import { api } from './api.js';
import { state } from './state.js';

const _wcResultCache = new Map(); // key `${a}::${b}` -> data（上限 20 对）
const WC_CACHE_MAX = 20;
let _wcSeq = 0;

const _wcPrefs = {
  a: '',
  b: '',
  touchedA: false,
  touchedB: false,
};

function baseName(p) {
  return String(p || '').split(/[\\/]/).pop() || '';
}

function stemOf(p) {
  return baseName(p).replace(/\.[^.]+$/, '');
}

function dirnameOf(p) {
  const s = String(p || '');
  const idx = Math.max(s.lastIndexOf('\\'), s.lastIndexOf('/'));
  return idx > 0 ? s.slice(0, idx).toLowerCase() : '';
}

function commonPrefixLen(a, b) {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && a[i] === b[i]) i++;
  return i;
}

function numText(v, digits) {
  if (v === null || v === undefined || v === '' || Number.isNaN(Number(v))) return '—';
  const n = Number(v);
  if (digits !== undefined) return n.toFixed(digits);
  return n.toLocaleString('en-US');
}

function getCandidates() {
  return (state.order || [])
    .filter(p => p && String(p).toLowerCase().endsWith('.safetensors'))
    .map((p, idx) => {
      const it = state.items.get(p);
      if (!it || !it.info) return null;
      const a = it.info.analysis || {};
      return {
        path: p,
        name: it.info.name || baseName(p),
        stem: it.info.stem || stemOf(p),
        dir: dirnameOf(p),
        fam: a.base_family || '',
        arch: a.arch_key || a.arch_family || '',
        idx,
      };
    })
    .filter(Boolean);
}

// 智能选择最像「同一系列另一版本」的对照模型：同目录 > 文件名前缀邻近 > 同架构 > 同家族
function pickSmartB(aPath, candidates) {
  const list = candidates || getCandidates();
  const cur = list.find(c => c.path === aPath) || null;
  const pool = list.filter(c => c.path !== aPath);
  if (!pool.length) return null;
  if (!cur) return pool[0];

  const sa = cur.stem.toLowerCase();
  let best = pool[0];
  let bestScore = -Infinity;
  for (const c of pool) {
    const sc = c.stem.toLowerCase();
    const lcp = commonPrefixLen(sa, sc);
    const prefixRatio = lcp / Math.max(1, Math.max(sa.length, sc.length));
    let score = 0;
    if (cur.dir && c.dir === cur.dir) score += 1000;
    if (cur.arch && c.arch === cur.arch) score += 300;
    if (cur.fam && c.fam === cur.fam) score += 150;
    score += prefixRatio * 450;
    if (sc.startsWith(sa) || sa.startsWith(sc)) score += 120;
    // 前缀非常接近且带版本数字差异时额外加分
    if (lcp >= 6) score += 80;
    score -= Math.abs(c.idx - cur.idx) * 2;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function defaultA(candidates) {
  const list = candidates || getCandidates();
  if (_wcPrefs.touchedA && _wcPrefs.a && list.some(c => c.path === _wcPrefs.a)) return _wcPrefs.a;
  if (state.activePath && list.some(c => c.path === state.activePath)) return state.activePath;
  return list.length ? list[0].path : '';
}

function defaultB(aPath, candidates) {
  const list = candidates || getCandidates();
  if (_wcPrefs.touchedB && _wcPrefs.b && _wcPrefs.b !== aPath && list.some(c => c.path === _wcPrefs.b)) {
    return _wcPrefs.b;
  }
  const best = pickSmartB(aPath, list);
  return best ? best.path : '';
}

function optionHtml(c, selectedPath) {
  const sub = c.fam ? ` · ${c.fam}` : '';
  return `<option value="${escapeAttr(c.path)}" ${c.path === selectedPath ? 'selected' : ''} title="${escapeAttr(c.path)}">${escapeHtml(c.stem + sub)}</option>`;
}

export function renderWeightComparePane(container, ctx) {
  if (!container) return;
  const candidates = getCandidates();

  if (candidates.length < 2) {
    _wcSeq += 1;
    container.innerHTML = `
      <div class="empty-inline wc-empty-state">
        <div class="empty-inline-icon">${icon('columns', 20)}</div>
        <div class="wc-empty-title">至少需要 2 个 SafeTensors 模型才能对比权重</div>
        <div class="tiny tertiary">导入另一版本后，这里会自动配对并计算余弦相似度与相对 L2</div>
        <button type="button" class="btn btn-secondary btn-sm mt-8" id="wc-empty-import">导入模型</button>
      </div>
    `;
    container.querySelector('#wc-empty-import')?.addEventListener('click', () => {
      document.getElementById('btn-import-files')?.click();
    });
    return;
  }

  let pathA = defaultA(candidates);
  if (pathA && !candidates.some(c => c.path === pathA)) pathA = candidates[0].path;
  let pathB = defaultB(pathA, candidates);
  if (pathB === pathA) pathB = '';

  container.innerHTML = `
    <div class="wc-view">
      <div class="wc-picker-bar">
        <label class="wc-picker-field">
          <span class="wc-picker-label">基准 A</span>
          <select class="input input-sm" id="wc-select-a" title="基准模型 A">${candidates.map(c => optionHtml(c, pathA)).join('')}</select>
        </label>
        <button type="button" class="btn btn-ghost btn-icon wc-swap-btn" id="wc-swap-ab" title="交换基准 A 与对照 B" aria-label="交换 A 与 B">${icon('arrow-left-right', 15)}</button>
        <label class="wc-picker-field">
          <span class="wc-picker-label">对照 B</span>
          <select class="input input-sm" id="wc-select-b" title="对照模型 B">${candidates.map(c => optionHtml(c, pathB)).join('')}</select>
        </label>
      </div>
      <div class="wc-picker-foot">
        <button type="button" class="btn btn-secondary btn-xs wc-rerun-btn" id="wc-rerun-btn" title="重新计算当前两个模型的权重差异">重新计算</button>
      </div>
      <div id="wc-result-area" class="wc-result-area" aria-live="polite"></div>
    </div>
  `;

  const selA = container.querySelector('#wc-select-a');
  const selB = container.querySelector('#wc-select-b');
  const area = container.querySelector('#wc-result-area');

  const run = async (force = false) => {
    const a = selA ? selA.value : pathA;
    const b = selB ? selB.value : pathB;
    _wcPrefs.a = a;
    _wcPrefs.b = b;
    if (!area) return;
    if (!a || !b) {
      area.innerHTML = `<div class="empty-inline"><div class="small muted">请选择两个模型后进行对比。</div></div>`;
      return;
    }
    if (a === b) {
      const alt = pickSmartB(a, candidates);
      if (alt && selB) {
        selB.value = alt.path;
        return run(force);
      }
      area.innerHTML = `<div class="empty-inline"><div class="small muted">基准 A 与对照 B 需要选择不同的模型文件。</div></div>`;
      return;
    }

    const key = `${a}::${b}`;
    if (!force && _wcResultCache.has(key)) {
      renderCompareResult(_wcResultCache.get(key), area);
      return;
    }

    const seq = ++_wcSeq;
    area.innerHTML = `<div class="inset-panel wc-loading"><span class="spinner"></span><span class="small muted">正在计算余弦相似度与相对 L2…</span></div>`;
    try {
      const res = await api('weights/compare', { path_a: a, path_b: b });
      if (res && res.ok !== false && res.available !== false) {
        if (_wcResultCache.has(key)) _wcResultCache.delete(key);
        _wcResultCache.set(key, res);
        while (_wcResultCache.size > WC_CACHE_MAX) {
          const oldest = _wcResultCache.keys().next().value;
          _wcResultCache.delete(oldest);
        }
      }
      if (seq !== _wcSeq || !area.isConnected || !container.isConnected) return;
      renderCompareResult(res, area);
    } catch (e) {
      if (seq !== _wcSeq || !area.isConnected) return;
      area.innerHTML = `
        <div class="empty-inline">
          <div class="small wc-error-text">权重对比失败：${escapeHtml(e.message || String(e))}</div>
        </div>
      `;
    }
  };

  selA?.addEventListener('change', () => {
    _wcPrefs.touchedA = true;
    const a = selA.value;
    if (selB && selB.value === a) {
      const alt = pickSmartB(a, candidates);
      selB.value = alt ? alt.path : '';
    }
    run();
  });
  selB?.addEventListener('change', () => {
    _wcPrefs.touchedB = true;
    const b = selB.value;
    if (selA && selA.value === b) {
      const altA = candidates.find(c => c.path !== b) || null;
      selA.value = altA ? altA.path : '';
    }
    run();
  });
  container.querySelector('#wc-swap-ab')?.addEventListener('click', () => {
    if (!selA || !selB) return;
    const tmp = selA.value;
    selA.value = selB.value;
    selB.value = tmp;
    _wcPrefs.touchedA = true;
    _wcPrefs.touchedB = true;
    run();
  });
  container.querySelector('#wc-rerun-btn')?.addEventListener('click', () => run(true));

  run();
}

function renderCompareResult(res, area) {
  if (!area) return;
  if (!res || res.available === false || res.ok === false) {
    area.innerHTML = `<div class="empty-inline"><div class="small muted">${escapeHtml((res && res.error) || '无法对比这两个文件。')}</div></div>`;
    return;
  }
  const ov = res.overall || {};
  const cos = Number(ov.mean_cosine);
  let simBadge = '';
  if (res.compared_count > 0 && Number.isFinite(cos)) {
    if (cos >= 0.999) simBadge = '<span class="badge badge-green">几乎一致</span>';
    else if (cos >= 0.98) simBadge = '<span class="badge badge-green">高度相似</span>';
    else if (cos >= 0.9) simBadge = '<span class="badge badge-blue">中度接近</span>';
    else simBadge = '<span class="badge badge-apricot">差异明显</span>';
  }

  const extraParts = [];
  if (res.shape_mismatch_count > 0) extraParts.push(`形状不同的同名张量 ${numText(res.shape_mismatch_count)} 个`);
  if (res.only_in_a_count > 0) extraParts.push(`仅 A 含有 ${numText(res.only_in_a_count)} 个`);
  if (res.only_in_b_count > 0) extraParts.push(`仅 B 含有 ${numText(res.only_in_b_count)} 个`);

  area.innerHTML = `
    <div class="w-stat-grid wc-summary-grid">
      <div class="stat-box w-stat-box"><div class="stat-label tiny tertiary">参与对比张量</div><div class="stat-value w-stat-val">${numText(res.compared_count)}</div></div>
      <div class="stat-box w-stat-box"><div class="stat-label tiny tertiary">相同 / 变化</div><div class="stat-value w-stat-val">${numText(res.identical_count)} / ${numText(res.changed_count)}</div></div>
      <div class="stat-box w-stat-box"><div class="stat-label tiny tertiary">平均余弦相似度 ${simBadge}</div><div class="stat-value w-stat-val">${numText(ov.mean_cosine, 6)}</div></div>
      <div class="stat-box w-stat-box"><div class="stat-label tiny tertiary">平均相对 L2</div><div class="stat-value w-stat-val">${numText(ov.mean_rel_l2, 6)}</div></div>
    </div>
    ${!res.compared_count ? `<div class="empty-inline"><div class="small muted">两文件间没有同名且形状一致的矩阵张量。</div></div>` : ''}

    ${res.group_stats && res.group_stats.length ? `
      <div class="wc-section">
        <div class="modal-section-title">按模块组汇总</div>
        <div class="tr-dataset-table-wrap wc-table-wrap">
          <table class="tr-mini-table wc-table">
            <thead><tr><th>模块分组</th><th class="num-col">张量数</th><th class="num-col">平均余弦相似度</th><th class="num-col">平均相对 L2</th></tr></thead>
            <tbody>
              ${res.group_stats.map(g => `<tr><td>${escapeHtml(g.label || g.group)}</td><td class="num-col tabular">${numText(g.count)}</td><td class="num-col tabular">${numText(g.mean_cosine, 6)}</td><td class="num-col tabular">${numText(g.mean_rel_l2, 6)}</td></tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    ${res.top_changes && res.top_changes.length ? `
      <div class="wc-section">
        <div class="modal-section-title">变化最大的 20 个张量</div>
        <div class="tr-dataset-table-wrap wc-table-wrap wc-top-wrap">
          <table class="tr-mini-table wc-table">
            <thead><tr><th>张量名称</th><th class="wc-col-grp">分组</th><th class="num-col wc-col-cos">余弦相似度</th><th class="num-col wc-col-l2">相对 L2</th><th class="num-col wc-col-rms">A 幅度</th><th class="num-col wc-col-rms">B 幅度</th></tr></thead>
            <tbody>
              ${res.top_changes.map(t => `<tr>
                <td class="tensor-name-cell" title="${escapeAttr(t.name)}">${escapeHtml(t.name)}${t.sampled ? ' <span class="tiny tertiary">(抽样)</span>' : ''}</td>
                <td class="small muted text-ellipsis" title="${escapeAttr(t.group_label || t.group || '')}">${escapeHtml(t.group_label || t.group || '—')}</td>
                <td class="num-col tabular">${numText(t.cosine, 6)}</td>
                <td class="num-col tabular">${numText(t.rel_l2, 6)}</td>
                <td class="num-col tabular">${numText(t.rms_a, 5)}</td>
                <td class="num-col tabular">${numText(t.rms_b, 5)}</td>
              </tr>`).join('')}
            </tbody>
          </table>
        </div>
      </div>
    ` : ''}

    ${extraParts.length ? `<div class="wc-diff-note small muted">${escapeHtml(extraParts.join(' · '))}</div>` : ''}
  `;
}
