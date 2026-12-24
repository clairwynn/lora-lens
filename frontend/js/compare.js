// 多模型参数对比弹窗：支持队列本地模型与 CivitAI 在线模型同列并排、只看差异、冻结首列与列头

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, copyText, formatNum } from './ui.js';
import { api, localImageUrl, onlineImageUrl } from './api.js';
import { state } from './state.js';
import { categoryBadgeClass, familyBadgeClass, DEFAULT_CATEGORIES, openCategoryModal, openTrainBaseModal } from './taxonomy.js';
import { renderWeightComparePane } from './weight_compare.js';

const MAX_COMPARE_COLS = 10;

// 模块级持久列表：关闭弹窗再打开依然保留
const compareEntries = [];
const trainingCacheMap = new Map(); // path(lower) -> Promise<trainingData|null>
let activeModalHandle = null;
let modalRootEl = null;
let modalCtx = null;
const modalPrefs = { diffOnly: false, mode: 'params' };
const collapsedSecs = new Set();

function localKey(path) {
  return 'local:' + String(path || '').toLowerCase();
}

function onlineEntryKey(card) {
  const c = card || {};
  if (c.version_id) return `online:v${c.version_id}`;
  if (c.model_id) return `online:m${c.model_id}:${c.version_name || ''}`;
  return `online:u:${c.web_url || c.model_name || Math.random()}`;
}

export function getCompareCount() {
  return compareEntries.length;
}

export function isLocalInCompare(path) {
  const k = localKey(path);
  return compareEntries.some(e => e.key === k);
}

export function clearCompareTrainingCache(path) {
  if (path) trainingCacheMap.delete(String(path).toLowerCase());
}

function fetchTrainingCached(path) {
  const k = String(path).toLowerCase();
  if (!trainingCacheMap.has(k)) {
    const p = api('training/get', { path }).then(res => (res && res.ok !== false ? res : null)).catch(() => null);
    trainingCacheMap.set(k, p);
  }
  return trainingCacheMap.get(k);
}

export function addLocalToCompare(path, opts = {}) {
  const { openAfter = false, silent = false } = opts || {};
  const key = localKey(path);
  if (!compareEntries.some(e => e.key === key)) {
    if (compareEntries.length >= MAX_COMPARE_COLS) {
      if (!silent) toast(`对比表最多并排 ${MAX_COMPARE_COLS} 列，请先移除不需要的列`, 'warn');
      if (openAfter) openCompareModal(opts.ctx);
      return false;
    }
    compareEntries.push({ key, kind: 'local', path });
    notifyBadgeChange(opts.ctx);
  } else if (!silent) {
    toast('该模型已经在对比列表中', 'info', 1800);
  }
  if (openAfter && opts.ctx) openCompareModal(opts.ctx);
  return true;
}

export function toggleLocalInCompare(path, ctxRef) {
  const k = localKey(path);
  const idx = compareEntries.findIndex(e => e.key === k);
  if (idx >= 0) {
    compareEntries.splice(idx, 1);
    notifyBadgeChange(ctxRef);
    return false;
  } else {
    addLocalToCompare(path, { ctx: ctxRef, silent: false });
    return true;
  }
}

export function addOnlineCardToCompare(card, opts = {}) {
  const { openAfter = false, silent = false, ctx: ctxRef } = opts || {};
  if (!card) return false;
  // 兼容搜索候选精简结构
  const norm = normalizeOnlineLikeCard(card);
  const key = onlineEntryKey(norm);
  if (compareEntries.some(e => e.key === key)) {
    if (!silent) toast('该在线模型版本已在对比列表中', 'info', 1800);
    if (openAfter && ctxRef) openCompareModal(ctxRef);
    return true;
  }
  if (compareEntries.length >= MAX_COMPARE_COLS) {
    if (!silent) toast(`对比表最多并排 ${MAX_COMPARE_COLS} 列，请先移除不需要的列`, 'warn');
    return false;
  }
  compareEntries.push({ key, kind: 'online', onlineCard: norm });
  notifyBadgeChange(ctxRef);
  if (!silent) toast(`已加入对比：${norm.model_name}`, 'success', 1800);
  if (openAfter && ctxRef) openCompareModal(ctxRef);
  return true;
}

function normalizeOnlineLikeCard(card) {
  const c = card || {};
  const images = Array.isArray(c.images) ? c.images : [];
  const firstImg = images.find(im => im && !im.is_video) || images[0] || null;
  const thumb = c.thumb_url || (firstImg ? firstImg.url : '') || '';
  return {
    model_id: c.model_id || '',
    version_id: c.version_id || '',
    model_name: c.model_name || '未命名模型',
    version_name: c.version_name || '',
    base_model: c.base_model || '',
    model_type: c.model_type || '',
    trained_words: Array.isArray(c.trained_words) ? c.trained_words : [],
    tags: Array.isArray(c.tags) ? c.tags : [],
    images: thumb ? [{ url: thumb, nsfw: !!c.nsfw, is_video: false }] : [],
    thumb_url: thumb,
    author_name: c.author_name || '',
    web_url: c.web_url || (c.model_id ? `https://civitai.com/models/${c.model_id}${c.version_id ? '?modelVersionId=' + c.version_id : ''}` : ''),
    stats: c.stats || { download_count: c.download_count || 0, likes: c.likes || 0, collected_count: c.collected_count || 0 },
    nsfw: !!c.nsfw,
    source_label: c.source_label || 'CivitAI',
  };
}

export function addCategoryToCompare(category, ctxRef) {
  const cat = String(category || '').trim();
  if (!cat) { toast('当前模型尚未分类', 'info'); return 0; }
  let added = 0;
  for (const p of state.order) {
    const it = state.items.get(p);
    const c = (it && it.info && it.info.analysis && it.info.analysis.category) || '未分类';
    if (c === cat) {
      if (addLocalToCompare(p, { silent: true, ctx: ctxRef })) added++;
    }
  }
  notifyBadgeChange(ctxRef);
  if (added > 0) {
    toast(`已将 ${added} 个「${cat}」模型放入对比表`, 'success', 2200);
  } else {
    toast(`队列中没有「${cat}」分类的模型可加入（或已达 ${MAX_COMPARE_COLS} 列上限）`, 'info');
  }
  if (ctxRef) openCompareModal(ctxRef);
  return added;
}

export function addFamilyToCompare(family, ctxRef) {
  const fam = String(family || '').trim();
  if (!fam) return 0;
  let added = 0;
  for (const p of state.order) {
    const it = state.items.get(p);
    const f = (it && it.info && it.info.analysis && it.info.analysis.base_family) || '';
    if (f === fam) {
      if (addLocalToCompare(p, { silent: true, ctx: ctxRef })) added++;
    }
  }
  notifyBadgeChange(ctxRef);
  if (added > 0) toast(`已将 ${added} 个「${fam}」家族模型放入对比表`, 'success', 2200);
  else toast(`队列中没有「${fam}」家族的模型可加入（或已达列数上限）`, 'info');
  if (ctxRef) openCompareModal(ctxRef);
  return added;
}

function findLocalForOnlineCard(card) {
  if (!card) return null;
  for (const p of state.order) {
    const it = state.items.get(p);
    if (!it || !it.info) continue;
    const vid = (it.online && it.online.card && it.online.card.version_id) || it.info.bound_version_id || '';
    if (card.version_id && vid && String(vid) === String(card.version_id)) return p;
    const stem = (it.info.stem || '').toLowerCase();
    const mname = (card.model_name || '').toLowerCase();
    if (mname && stem && (stem === mname || stem.includes(mname.slice(0, Math.min(mname.length, 18))) && mname.length >= 5)) return p;
  }
  return null;
}

function notifyBadgeChange(ctxRef) {
  window.dispatchEvent(new CustomEvent('lens-compare-changed'));
  if (ctxRef && typeof ctxRef.updateCompareUI === 'function') ctxRef.updateCompareUI();
  else {
    // 兜底直接刷新顶栏对比按钮文字
    const btn = document.getElementById('tb-compare-btn');
    if (btn) {
      const n = compareEntries.length;
      btn.innerHTML = `${icon('columns', 15)}${n ? `<span class="tb-cmp-badge mono" id="tb-cmp-badge">${n}</span>` : ''}`;
      btn.title = '模型对比（参数 / 权重）';
      btn.setAttribute('aria-label', '模型对比（参数 / 权重）');
      btn.classList.toggle('has-items', n > 0);
    }
  }
}

// ---------------- 弹窗主体 ----------------

export function openCompareModal(ctx, opts = {}) {
  modalCtx = ctx || modalCtx;
  if (opts && (opts.mode === 'params' || opts.mode === 'weights')) {
    modalPrefs.mode = opts.mode;
  }
  if (activeModalHandle && modalRootEl && modalRootEl.isConnected) {
    applyCompareMode(modalRootEl, false);
    if (modalPrefs.mode !== 'weights') {
      drawCompareTable();
      loadAllColumnsData().then(() => {
        if (modalRootEl && modalRootEl.isConnected && modalPrefs.mode !== 'weights') drawCompareTable();
      });
    }
    return activeModalHandle;
  }

  const catOptions = DEFAULT_CATEGORIES.filter(c => c !== '未分类').map(c => `<option value="cat:${escapeAttr(c)}">按用途拉入「${escapeHtml(c)}」</option>`).join('');
  const famsInQueue = [...new Set(state.order.map(p => (state.items.get(p) && state.items.get(p).info && state.items.get(p).info.analysis && state.items.get(p).info.analysis.base_family)).filter(Boolean))];
  const famOptions = famsInQueue.map(f => `<option value="fam:${escapeAttr(f)}">按家族拉入「${escapeHtml(f)}」</option>`).join('');
  const batchOptions = `<optgroup label="按用途分类批量加入">${catOptions}</optgroup>` + (famOptions ? `<optgroup label="按底模家族批量加入">${famOptions}</optgroup>` : '');

  const isWeightsInit = modalPrefs.mode === 'weights';
  const bodyHTML = `
    <div class="cmp-root">
      <div class="cmp-mode-bar">
        <div class="segmented seg-sm cmp-mode-seg" role="tablist" aria-label="对比模式">
          <button type="button" class="seg-btn ${!isWeightsInit ? 'active' : ''}" data-cmp-mode="params" role="tab" aria-selected="${!isWeightsInit}">参数对比</button>
          <button type="button" class="seg-btn ${isWeightsInit ? 'active' : ''}" data-cmp-mode="weights" role="tab" aria-selected="${isWeightsInit}">权重对比</button>
        </div>
        <span class="tiny tertiary cmp-mode-hint" id="cmp-mode-hint"></span>
      </div>
      <div class="cmp-toolbar" id="cmp-params-tools" ${isWeightsInit ? 'hidden' : ''}>
        <label class="switch-inline" title="隐藏各列取值完全相同的行，以及无数据的分组">
          <span class="switch"><input type="checkbox" id="cmp-diff-chk" ${modalPrefs.diffOnly ? 'checked' : ''}><span class="switch-slider"></span></span>
          只看差异
        </label>
        <div class="cmp-vsep"></div>
        <select id="cmp-model-add-select" class="input input-sm cmp-add-select" title="添加队列中的单个本地模型到对比表">
          ${buildModelAddOptionsHtml()}
        </select>
        <select id="cmp-cat-add-select" class="input input-sm cmp-add-select" title="把当前队列中属于该分类或家族的模型批量加入对比">
          <option value="">批量添加同类型…</option>
          ${batchOptions}
        </select>
        <div id="cmp-summary-bar" class="cmp-summary-inline"></div>
        <div class="grow"></div>
        <div class="flex items-center gap-6 cmp-nowrap">
          <input type="text" id="cmp-online-inp" class="input input-sm cmp-online-inp" placeholder="搜 CivitAI 或粘贴链接 / ID" autocomplete="off" title="搜索 CivitAI 或粘贴链接 / ID 添加在线列">
          <button class="btn btn-secondary btn-xs" type="button" id="cmp-online-btn">添加在线</button>
        </div>
        <button class="btn btn-ghost btn-xs" type="button" id="cmp-clear-btn" title="清空对比列表">清空</button>
      </div>
      <div id="cmp-search-panel" class="cmp-search-panel" data-user-open="0" hidden></div>
      <div class="cmp-table-wrap" id="cmp-table-wrap" ${isWeightsInit ? 'hidden' : ''}>
        <div id="cmp-table-host"></div>
      </div>
      <div class="cmp-weights-pane" id="cmp-weights-pane" ${isWeightsInit ? '' : 'hidden'}></div>
    </div>
  `;

  const footerHTML = `
    <div class="grow"></div>
    <button class="btn btn-secondary" type="button" id="cmp-footer-close">关闭</button>
  `;

  activeModalHandle = openModal({
    title: '模型对比',
    size: 'compare',
    flushBody: true,
    bodyHTML,
    footerHTML,
    onMount: (root, close) => {
      modalRootEl = root;
      root.querySelectorAll('[data-cmp-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
          const m = btn.getAttribute('data-cmp-mode');
          if (m && m !== modalPrefs.mode) {
            modalPrefs.mode = m;
            applyCompareMode(root, true);
          }
        });
      });
      root.querySelector('#cmp-diff-chk').addEventListener('change', (e) => {
        modalPrefs.diffOnly = !!e.target.checked;
        drawCompareTable();
      });
      root.querySelector('#cmp-footer-close').addEventListener('click', () => close());
      root.querySelector('#cmp-clear-btn').addEventListener('click', () => {
        compareEntries.length = 0;
        notifyBadgeChange(modalCtx);
        drawCompareTable();
        const panel = root.querySelector('#cmp-search-panel');
        if (panel) { panel.hidden = true; panel.innerHTML = ''; }
      });
      root.querySelector('#cmp-model-add-select')?.addEventListener('change', (e) => {
        const p = e.target.value;
        e.target.value = '';
        if (!p) return;
        if (addLocalToCompare(p, { ctx: modalCtx })) {
          drawCompareTable();
          loadAllColumnsData().then(() => {
            if (modalRootEl && modalRootEl.isConnected) drawCompareTable();
          });
        }
      });
      root.querySelector('#cmp-cat-add-select').addEventListener('change', (e) => {
        const v = e.target.value;
        e.target.value = '';
        if (!v) return;
        if (v.startsWith('cat:')) addCategoryToCompare(v.slice(4), modalCtx);
        else if (v.startsWith('fam:')) addFamilyToCompare(v.slice(4), modalCtx);
      });

      const doOnlineAdd = () => runOnlineAddInModal(root);
      root.querySelector('#cmp-online-btn').addEventListener('click', doOnlineAdd);
      root.querySelector('#cmp-online-inp').addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); doOnlineAdd(); }
      });

      applyCompareMode(root, false);
      drawCompareTable();
      loadAllColumnsData().then(() => {
        if (modalRootEl === root && root.isConnected) drawCompareTable();
      });
    },
    onClose: () => {
      activeModalHandle = null;
      modalRootEl = null;
    },
  });
  return activeModalHandle;
}

function applyCompareMode(root, ensureData) {
  if (!root || !root.isConnected) return;
  const isWeights = modalPrefs.mode === 'weights';
  root.querySelectorAll('[data-cmp-mode]').forEach(btn => {
    const active = btn.getAttribute('data-cmp-mode') === (isWeights ? 'weights' : 'params');
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', active ? 'true' : 'false');
  });
  const tools = root.querySelector('#cmp-params-tools');
  const wrap = root.querySelector('#cmp-table-wrap');
  const panel = root.querySelector('#cmp-search-panel');
  const weightsPane = root.querySelector('#cmp-weights-pane');
  const hint = root.querySelector('#cmp-mode-hint');
  if (hint) hint.textContent = isWeights ? '同系列两版权重 · 余弦相似度与相对 L2' : '多模型超参与结构 · 最多 10 列并排';
  if (tools) tools.hidden = isWeights;
  if (wrap) wrap.hidden = isWeights;
  if (panel) {
    if (isWeights) {
      if (!panel.hidden) panel.dataset.wasOpen = '1';
      panel.hidden = true;
    } else {
      panel.hidden = panel.dataset.wasOpen !== '1' || !panel.innerHTML;
      panel.dataset.wasOpen = '0';
    }
  }
  // 权重面板常驻 DOM：首次挂载后往返切换 0 重算、0 闪烁
  if (weightsPane) {
    weightsPane.hidden = !isWeights;
    if (isWeights && !weightsPane.querySelector('.wc-view, .wc-empty-state')) {
      renderWeightComparePane(weightsPane, modalCtx);
    }
  }
  if (!isWeights && ensureData) {
    drawCompareTable();
    loadAllColumnsData().then(() => {
      if (modalRootEl === root && root.isConnected && modalPrefs.mode !== 'weights') drawCompareTable();
    });
  }
}

async function runOnlineAddInModal(root) {
  const inp = root.querySelector('#cmp-online-inp');
  const btn = root.querySelector('#cmp-online-btn');
  const val = (inp.value || '').trim();
  if (!val) { toast('请输入 CivitAI 关键词、模型链接或模型 ID', 'warn'); return; }

  const isRef = /civitai\.com|modelVersionId=|\/models\/\d+|\/model-versions\/\d+/i.test(val) || /^\d{4,}$/.test(val);
  btn.disabled = true;
  const oldTxt = btn.textContent;
  btn.textContent = '获取中…';

  try {
    if (isRef) {
      const r = await api('online/fetch-ref', { ref: val });
      if (r && r.ok && r.card) {
        const added = addOnlineCardToCompare(r.card, { silent: true });
        if (added) {
          inp.value = '';
          toast(`已加入在线模型：${r.card.model_name}`, 'success');
        } else {
          toast('该模型已在对比列表中', 'info');
        }
      } else {
        toast((r && r.error) || '获取该链接模型信息失败，请检查网络', 'error', 4000);
      }
    } else {
      const panel = root.querySelector('#cmp-search-panel');
      panel.hidden = false;
      panel.dataset.wasOpen = '1';
      panel.innerHTML = `<div class="flex gap-8 small muted cmp-inline-loading"><span class="spinner"></span>正在搜索 CivitAI 模型库…</div>`;
      const r = await api('online/search', { query: val, limit: 12 });
      if (r && r.ok) {
        renderOnlineCandidates(root, r.items || [], r.source_label || 'CivitAI');
      } else {
        panel.innerHTML = `<div class="empty-inline">搜索未成功：${escapeHtml((r && r.error) || '网络异常')}</div>`;
      }
    }
    if (activeModalHandle) drawCompareTable();
  } catch (e) {
    toast(`在线添加失败：${e.message}`, 'error', 4000);
  } finally {
    btn.disabled = false;
    btn.textContent = oldTxt;
  }
}

function renderOnlineCandidates(root, itemsArr, sourceLabel) {
  const panel = root.querySelector('#cmp-search-panel');
  if (!itemsArr.length) {
    panel.innerHTML = `<div class="empty-inline">没有找到相关在线模型，试试更短的关键词。</div>`;
    return;
  }
  const blurOn = state.config.nsfwBlur !== false;
  panel.innerHTML = `
    <div class="flex justify-between items-center mb-8">
      <span class="tiny muted">找到 ${itemsArr.length} 个在线模型：</span>
      <button class="btn btn-ghost btn-xs" type="button" id="cmp-panel-hide">收起</button>
    </div>
    <div class="cmp-cand-grid">
      ${itemsArr.map((it, idx) => {
        const thumbSrc = it.thumb_url && !it.is_video ? onlineImageUrl(it.thumb_url, 120) : '';
        const nsfwBlur = blurOn && !!it.nsfw;
        return `
          <div class="cmp-cand-item">
            <div class="cmp-cand-thumb">
              ${thumbSrc ? `<img src="${escapeAttr(thumbSrc)}" alt="" loading="lazy" class="${nsfwBlur ? 'img-blurred' : ''}" onerror="this.classList.add('is-broken')">` : `<span class="tiny tertiary">无图</span>`}
            </div>
            <div class="cmp-cand-info">
              <div class="cmp-cand-title" title="${escapeAttr(it.model_name + ' · ' + (it.version_name || ''))}">${escapeHtml(it.model_name)}</div>
              <div class="tiny tertiary ellipsis">${escapeHtml(it.version_name || '')}${it.base_model ? ' · ' + escapeHtml(it.base_model) : ''}</div>
              <div class="flex mt-4">
                <button class="btn btn-secondary btn-xs" type="button" data-cmp-pick="${idx}">添加</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
  panel.querySelector('#cmp-panel-hide')?.addEventListener('click', () => { panel.hidden = true; });
  panel.querySelectorAll('[data-cmp-pick]').forEach(b => {
    b.addEventListener('click', () => {
      const idx = parseInt(b.getAttribute('data-cmp-pick'), 10);
      const it = itemsArr[idx];
      if (!it) return;
      addOnlineCardToCompare(it, { silent: false });
      b.textContent = '已加入 ✓';
      b.disabled = true;
      drawCompareTable();
    });
  });
}

async function loadAllColumnsData() {
  const localPaths = compareEntries.filter(e => e.kind === 'local').map(e => e.path);
  await Promise.all(localPaths.map(async (p) => {
    const item = state.items.get(p);
    if (item && item.info) {
      // 已加载，训练数据由下方 fetchTrainingCached 拉取
    } else {
      try {
        const info = await api('files/inspect', { path: p });
        if (info && info.ok !== false) _orphanInfoCache[p.toLowerCase()] = info;
      } catch (_) {}
    }
    await fetchTrainingCached(p);
  }));
}

const _orphanInfoCache = {};

function getLocalInfo(path) {
  const it = state.items.get(path);
  if (it && it.info) return it.info;
  return _orphanInfoCache[String(path).toLowerCase()] || null;
}

// ---------------- 表格构建 ----------------

async function prepareColumns() {
  const entriesCopy = [...compareEntries];
  const cols = [];
  for (const e of entriesCopy) {
    if (e.kind === 'local') {
      const info = getLocalInfo(e.path);
      let tr = null;
      try { tr = await fetchTrainingCached(e.path); } catch (_) { tr = null; }
      const it = state.items.get(e.path);
      const sessionCard = it && it.online && it.online.card;
      const card = sessionCard || (info && info.cached_online) || null;
      cols.push({
        key: e.key,
        kind: 'local',
        path: e.path,
        info,
        a: info ? (info.analysis || {}) : {},
        card,
        training: tr,
      });
    } else {
      cols.push({
        key: e.key,
        kind: 'online',
        path: null,
        info: null,
        a: {},
        card: e.onlineCard,
        training: null,
      });
    }
  }
  return cols;
}

let _latestColsPromise = Promise.resolve([]);

function buildModelAddOptionsHtml() {
  const opts = ['<option value="">添加队列模型…</option>'];
  for (const p of (state.order || [])) {
    if (!p || !String(p).toLowerCase().endsWith('.safetensors')) continue;
    if (isLocalInCompare(p)) continue;
    const it = state.items.get(p);
    const name = (it && it.info && it.info.name) || String(p).split(/[\\/]/).pop();
    opts.push(`<option value="${escapeAttr(p)}" title="${escapeAttr(p)}">${escapeHtml(name.length > 30 ? name.slice(0, 29) + '…' : name)}</option>`);
  }
  return opts.join('');
}

function refreshModelAddSelectDom() {
  if (!modalRootEl || !modalRootEl.isConnected) return;
  const sel = modalRootEl.querySelector('#cmp-model-add-select');
  if (sel) sel.innerHTML = buildModelAddOptionsHtml();
}

export function drawCompareTable() {
  refreshModelAddSelectDom();
  const host = modalRootEl ? modalRootEl.querySelector('#cmp-table-host') : null;
  const wrap = modalRootEl ? modalRootEl.querySelector('#cmp-table-wrap') : null;
  const sumBar = modalRootEl ? modalRootEl.querySelector('#cmp-summary-bar') : null;
  const titleEl = activeModalHandle && modalRootEl ? modalRootEl.querySelector('.modal-title') : null;

  if (titleEl) titleEl.textContent = '模型对比';
  if (!host) return;

  if (!compareEntries.length) {
    if (sumBar) sumBar.innerHTML = '';
    host.innerHTML = `
      <div class="empty-state cmp-empty-state">
        <div class="empty-icon-box">${icon('columns', 20)}</div>
        <div class="bold cmp-empty-title">对比列表为空</div>
        <div class="small muted mt-8">从上方下拉添加队列模型，或搜索 CivitAI 添加在线列。</div>
      </div>
    `;
    return;
  }

  const prevScrollTop = wrap ? wrap.scrollTop : 0;
  const prevScrollLeft = wrap ? wrap.scrollLeft : 0;

  _latestColsPromise = prepareColumns();
  _latestColsPromise.then(cols => {
    if (!modalRootEl || !modalRootEl.isConnected) return;
    renderColsToDom(cols);
  });
}

function renderColsToDom(cols) {
  const host = modalRootEl.querySelector('#cmp-table-host');
  const wrap = modalRootEl.querySelector('#cmp-table-wrap');
  const sumBar = modalRootEl.querySelector('#cmp-summary-bar');
  if (!host) return;
  const prevScrollTop = wrap ? wrap.scrollTop : 0;
  const prevScrollLeft = wrap ? wrap.scrollLeft : 0;

  // ---- 触发词重合度统计 ----
  const twLists = cols.map(c => getTriggersForCol(c));
  const nonEmptyTw = twLists.filter(t => t.length > 0);
  let overlapText = '';
  if (nonEmptyTw.length >= 2) {
    let simSum = 0, pairs = 0;
    for (let i = 0; i < nonEmptyTw.length; i++) {
      for (let j = i + 1; j < nonEmptyTw.length; j++) {
        const a = new Set(nonEmptyTw[i].map(s => s.toLowerCase()));
        const b = new Set(nonEmptyTw[j].map(s => s.toLowerCase()));
        let inter = 0;
        a.forEach(x => { if (b.has(x)) inter++; });
        const union = a.size + b.size - inter || 1;
        simSum += inter / union;
        pairs++;
      }
    }
    const avgPct = pairs ? Math.round(simSum * 100 / pairs) : 0;
    overlapText = `触发词重合度 ${avgPct}%`;
  } else if (nonEmptyTw.length === 1) {
    overlapText = '仅 1 列有触发词数据';
  }

  if (sumBar) {
    sumBar.innerHTML = `<span class="cmp-sum-text">${cols.length} 列${(overlapText && nonEmptyTw.length >= 2) ? ` · ${escapeHtml(overlapText)}` : ''}</span>`;
  }

  // ---- 构建分组与行 ----
  const sections = [];

  // 1. 身份与类型
  const secIdentity = { title: '身份与生态类型', rows: [] };
  secIdentity.rows.push(makeRow('模型来源类型', null, cols.map(c => c.kind === 'local' ? simpleCell('本地模型文件') : simpleCell('CivitAI 在线列'))));
  secIdentity.rows.push(makeRow('用途分类', '点击本地列分类徽章可快速修改用途分类', cols.map(c => {
    if (c.kind !== 'local') return naCell();
    const cat = c.a.category || '未分类';
    return {
      cmp: cat,
      text: cat,
      html: `<span class="badge ${categoryBadgeClass(cat)} cmp-clickable-badge" data-cmp-cat-path="${escapeAttr(c.path)}" title="点击修改分类（仅本地模型支持）">${escapeHtml(cat)}</span>`,
    };
  })));
  secIdentity.rows.push(makeRow('底模架构家族', '本地多证据识别家族（CivitAI 官方标签）；在线列显示 CivitAI 标明的底模', cols.map(c => {
    if (c.kind === 'local') {
      const f = c.a.base_family || '未知架构';
      const sub = c.a.display_subnote ? `<span class="fam-sub">${escapeHtml(c.a.display_subnote)}</span>` : '';
      return { cmp: f, text: f + (c.a.display_subnote || ''), html: `<span class="badge ${familyBadgeClass(f)}">${escapeHtml(f)}${sub}</span>` };
    }
    const bm = c.card && c.card.base_model;
    return bm ? simpleCell(bm) : naCell();
  })));
  secIdentity.rows.push(makeRow('训练基底（特调）', '训练所用 Checkpoint（如 NoobAI / WAI 等特调底座），与架构家族独立；点击本地单元格可修改或按底模哈希反查', cols.map(c => {
    if (c.kind !== 'local') return naCell();
    const tb = c.a.train_base || '';
    return {
      cmp: tb,
      text: tb || '未识别',
      html: `<button type="button" class="train-base-chip ${tb ? 'tb-special' : 'tb-official'} cmp-tb-chip" data-cmp-tb-path="${escapeAttr(c.path)}" title="点击编辑训练基底或反查底模哈希"><span class="tb-dot"></span><span>${tb ? escapeHtml(tb) : '未识别 · 点击设置'}</span></button>`,
    };
  })));
  secIdentity.rows.push(makeRow('CivitAI baseModel 标签', null, cols.map(c => c.card && c.card.base_model ? simpleCell(c.card.base_model) : naCell())));
  secIdentity.rows.push(makeRow('网络结构类型', 'LoRA / DoRA / LoCon / LyCORIS 等', cols.map(c => {
    if (c.kind === 'local') {
      const nt = (c.a.network_type || '未知') + (c.a.is_lora_plus ? ' + LoRA+' : '');
      return simpleCell(nt);
    }
    return c.card && c.card.model_type ? simpleCell(c.card.model_type) : naCell();
  })));
  sections.push(secIdentity);

  // 1b. 结构与规模
  const secScale = { title: '结构与规模', rows: [] };
  secScale.rows.push(makeRow('实测 Rank', '由张量矩阵维度实测，混合秩时显示主 Rank', cols.map(c => c.kind === 'local' ? (c.a.rank ? simpleCell(c.a.rank_mixed ? `混合 (主 ${c.a.rank})` : String(c.a.rank)) : simpleCell('—')) : naCell())));
  secScale.rows.push(makeRow('元数据声明 Dim', null, cols.map(c => c.kind === 'local' ? (c.a.rank_from_meta ? simpleCell(String(c.a.rank_from_meta)) : naCell()) : naCell())));
  secScale.rows.push(makeRow('Alpha 值', null, cols.map(c => c.kind === 'local' ? (c.a.alpha ? simpleCell(String(c.a.alpha)) : naCell()) : naCell())));
  secScale.rows.push(makeRow('Alpha / Dim 等效缩放', null, cols.map(c => {
    if (c.kind !== 'local' || !c.a.alpha) return naCell();
    const r = c.a.rank || c.a.rank_from_meta;
    return r ? simpleCell(String(Math.round(Number(c.a.alpha) / Number(r) * 100) / 100)) : naCell();
  })));
  secScale.rows.push(makeRow('模块覆盖（层对数）', null, cols.map(c => {
    if (c.kind !== 'local' || !c.a.module_groups) return naCell();
    const mg = c.a.module_groups;
    const parts = [];
    if (mg.unet) parts.push(`UNet ${mg.unet}`);
    if (mg.dit) parts.push(`DiT ${mg.dit}`);
    if (mg.te1) parts.push(`TE1 ${mg.te1}`);
    if (mg.te2) parts.push(`TE2 ${mg.te2}`);
    if (mg.vae) parts.push(`VAE ${mg.vae}`);
    if (mg.llm_adapter) parts.push(`LLM条件器 ${mg.llm_adapter}`);
    if (mg.other) parts.push(`其他 ${mg.other}`);
    return parts.length ? simpleCell(parts.join(' · ')) : naCell();
  })));
  secScale.rows.push(makeRow('LoRA 参数量', null, cols.map(c => c.kind === 'local' && c.a.adapter_param_text ? simpleCell(c.a.adapter_param_text) : naCell())));
  secScale.rows.push(makeRow('张量数量 / 精度', null, cols.map(c => {
    if (c.kind !== 'local') return naCell();
    const n = (c.info && c.info.tensor_count) || c.a.tensor_count || 0;
    const dts = Object.keys(c.a.dtype_counts || {}).join('/');
    return n ? simpleCell(`${n} 个${dts ? ' · ' + dts : ''}`) : naCell();
  })));
  secScale.rows.push(makeRow('文件大小', null, cols.map(c => c.kind === 'local' && c.info && c.info.file_size_text ? simpleCell(c.info.file_size_text) : naCell())));
  secScale.rows.push(makeRow('内嵌元数据字段数', null, cols.map(c => {
    if (c.kind !== 'local' || !c.info) return naCell();
    const n = c.info.meta_key_count || Object.keys(c.info.parsed_metadata || {}).length;
    return simpleCell(n ? `${n} 个字段` : '无内嵌元数据');
  })));
  sections.push(secScale);

  // 2. 训练参数（并集，排除冗长原始记录与重复项）
  const SKIP_CANON = new Set([
    'dataset_dirs', 'bucket_info', 'training_comment', 'config_base_model',
    'inferred_network_type', 'sd_model_name', 'base_model_version',
  ]);
  const canonsOrder = [];
  const canonLabels = {};
  for (const c of cols) {
    if (!c.training || !Array.isArray(c.training.groups)) continue;
    for (const g of c.training.groups) {
      for (const r of g.rows) {
        if (SKIP_CANON.has(r.canonical)) continue;
        if (!canonsOrder.includes(r.canonical)) {
          canonsOrder.push(r.canonical);
          canonLabels[r.canonical] = r.label || r.key;
        }
      }
    }
  }
  // 额外补 config_model_arch 若存在
  for (const c of cols) {
    if (!c.training || !Array.isArray(c.training.groups)) continue;
    for (const g of c.training.groups) {
      for (const r of g.rows) {
        if (r.canonical === 'config_model_arch' && !canonsOrder.includes('config_model_arch')) {
          canonsOrder.push('config_model_arch');
          canonLabels['config_model_arch'] = r.label || '配置声明的模型架构';
        }
      }
    }
  }

  const secTrain = { title: `训练参数（${canonsOrder.length}）`, rows: [] };
  const trainMaps = cols.map(c => {
    const m = new Map();
    if (c.training && Array.isArray(c.training.groups)) {
      for (const g of c.training.groups) {
        for (const r of g.rows) {
          if (!m.has(r.canonical)) m.set(r.canonical, r);
        }
      }
    }
    return m;
  });

  for (const canon of canonsOrder) {
    const cells = cols.map((c, ci) => {
      if (c.kind !== 'local') return naCell();
      const r = trainMaps[ci].get(canon);
      if (!r) return naCell();
      const full = r.kv ? (r.value_text + '；' + r.kv.slice(0, 12).map(kv => `${kv.k}=${kv.v}`).join('，')) : (r.full_value_text || r.value_text);
      const short = full.length > 42 ? full.slice(0, 40) + '…' : full;
      return {
        cmp: r.compare_text !== undefined ? String(r.compare_text) : String(r.value_text || ''),
        text: full,
        html: `<span class="cmp-val-text" title="${escapeAttr(full + (r.source_label ? ' · ' + r.source_label : ''))}">${escapeHtml(short)}</span>`,
        sub: r.has_conflict ? '配置有差异值' : '',
        subWarn: !!r.has_conflict,
      };
    });
    secTrain.rows.push(makeRow(canonLabels[canon] || canon, canon, cells));
  }
  sections.push(secTrain);

  // 参考区间体检分节已移除：对比表仅呈现客观参数与结构数值。

  // 4. 触发词与标签
  const secTrig = { title: '触发词与标签', rows: [] };
  // 多列重叠触发词统计（>=2 列共有）
  const twColMap = new Map(); // lower -> {count, display, setCols}
  twLists.forEach((tw, ci) => {
    const seenInCol = new Set();
    tw.forEach(w => {
      const lw = String(w).toLowerCase().trim();
      if (!lw || seenInCol.has(lw)) return;
      seenInCol.add(lw);
      if (!twColMap.has(lw)) twColMap.set(lw, { count: 0, display: w });
      twColMap.get(lw).count++;
    });
  });
  const overlapWords = [...twColMap.values()].filter(o => o.count >= 2).sort((a, b) => b.count - a.count || a.display.localeCompare(b.display));
  secTrig.rows.push({
    label: `跨模型重叠触发词（≥2 列共有）`,
    tip: '各模型记录触发词之间重复的个数统计',
    forceShow: true,
    cmpOverride: 'OVERLAP:' + overlapWords.map(o => o.display.toLowerCase()).sort().join('|'),
    cells: cols.map((c, ci) => {
      if (!cols.some(x => getTriggersForCol(x).length)) return naCell();
      // 展示该列中与别的列重叠的词
      const mine = new Set(getTriggersForCol(c).map(w => w.toLowerCase().trim()));
      const mineOv = overlapWords.filter(o => mine.has(o.display.toLowerCase()));
      if (!overlapWords.length) {
        return ci === 0 ? { cmp: 'NONE', text: '无跨模型重叠触发词', html: '<span class="tiny muted">无跨模型重叠触发词</span>' } : naCell();
      }
      if (!mineOv.length) return { cmp: 'EMPTY', text: '本列无重叠触发词', html: '<span class="tiny tertiary">本列无重叠词</span>' };
      return {
        cmp: mineOv.map(o => o.display.toLowerCase()).join('|'),
        text: mineOv.map(o => o.display).join(', '),
        html: `<div class="cmp-tags-wrap">${mineOv.map(o => `<span class="cmp-tag-pill overlap" title="共出现在 ${o.count} 列中">${escapeHtml(o.display)} <span class="tiny tertiary">(${o.count})</span></span>`).join('')}</div>`,
      };
    }),
  });
  secTrig.rows.push(makeRow('官方 / 作者触发词', null, cols.map((c, i) => {
    const tw = twLists[i];
    if (!tw.length) return naCell();
    const shown = tw.slice(0, 10);
    const more = tw.length - shown.length;
    return {
      cmp: [...tw].sort().join(' | '),
      text: tw.join(', '),
      html: `<div class="cmp-tags-wrap">${shown.map(t => `<span class="cmp-tag-pill" data-copy-one="${escapeAttr(t)}" title="点击复制">${escapeHtml(t)}</span>`).join('')}${more > 0 ? `<span class="cmp-tag-more" title="${escapeAttr(tw.slice(10).join(', '))}">+${more}</span>` : ''}</div>`,
    };
  })));
  secTrig.rows.push(makeRow('本地训练高频标签 Top 10', '来自内嵌 ss_tag_frequency 词频统计', cols.map(c => {
    if (c.kind !== 'local' || !c.info || !c.info.tags || !Array.isArray(c.info.tags.items)) return naCell();
    const top = [...c.info.tags.items].sort((a, b) => b.count - a.count).slice(0, 10).map(x => x.tag);
    if (!top.length) return naCell();
    return { cmp: top.join('|'), text: top.join(', '), html: `<div class="cmp-tags-wrap">${top.map(t => `<span class="cmp-tag-pill gray" title="${escapeAttr(t)}">${escapeHtml(t)}</span>`).join('')}</div>` };
  })));
  secTrig.rows.push(makeRow('CivitAI 模型分类标签', null, cols.map(c => {
    const tags = c.card && Array.isArray(c.card.tags) ? c.card.tags.slice(0, 12) : [];
    if (!tags.length) return naCell();
    return {
      cmp: tags.join(','),
      text: tags.join(', '),
      html: `<div class="cmp-tags-wrap">${tags.map(t => `<span class="cmp-tag-pill gray">${escapeHtml(t)}</span>`).join('')}</div>`,
    };
  })));
  sections.push(secTrig);

  // 5. 在线热度
  if (cols.some(c => c.card)) {
    const secHot = { title: '在线热度与作者', rows: [] };
    secHot.rows.push(makeRow('作者', null, cols.map(c => c.card && c.card.author_name ? simpleCell(c.card.author_name) : naCell())));
    secHot.rows.push(makeRow('下载量', null, cols.map(c => {
      const dc = c.card && c.card.stats ? c.card.stats.download_count : 0;
      return dc ? simpleCell(formatNum(dc)) : naCell();
    })));
    secHot.rows.push(makeRow('点赞 / 收藏', null, cols.map(c => {
      if (!c.card || !c.card.stats || (!c.card.stats.likes && !c.card.stats.collected_count)) return naCell();
      return simpleCell(`${formatNum(c.card.stats.likes || 0)} / ${formatNum(c.card.stats.collected_count || 0)}`);
    })));
    sections.push(secHot);
  }

  // ---- 过滤（全空行隐藏 + 只看差异）----
  const diffOnly = modalPrefs.diffOnly;
  const visibleSections = [];
  for (const sec of sections) {
    const visRows = sec.rows.filter(r => {
      if (r.forceShow) {
        const c0 = r.cells.map(c => c.cmp === undefined ? '' : String(c.cmp));
        if (c0.every(v => v === '—' || v === '')) return false;
        return true;
      }
      const cmps = r.cells.map(c => c.cmp === undefined ? '' : String(c.cmp));
      const allEmpty = cmps.every(v => v === '—' || v === '');
      if (allEmpty) return false;
      if (diffOnly && new Set(cmps).size <= 1) return false;
      return true;
    }).map(r => {
      if (!diffOnly || r.forceShow) return r;
      // 为差异单元格打标记
      const cmps = r.cells.map(c => String(c.cmp));
      return { ...r, diffFlags: cmps.map(v => new Set(cmps).size > 1 && v !== cmps[0]) };
    });
    if (visRows.length) visibleSections.push({ ...sec, rows: visRows });
  }

  // ---- 列头 HTML ----
  const headThs = cols.map((c, idx) => {
    const info = c.info;
    const card = c.card;
    let thumbHtml = '';
    const blurOn = state.config.nsfwBlur !== false;
    if (c.kind === 'local' && info && info.companions && info.companions.image_path) {
      thumbHtml = `<img src="${escapeAttr(localImageUrl(info.companions.image_path, 120))}" alt="" onerror="this.classList.add('is-broken')">`;
    } else if (card && (card.thumb_url || (card.images && card.images.length && card.images[0].url))) {
      const u = (card.thumb_url || card.images[0].url);
      const nsfwB = blurOn && !!(card.nsfw || (card.images && card.images[0] && card.images[0].nsfw));
      thumbHtml = `<img src="${escapeAttr(onlineImageUrl(u, 120))}" alt="" class="${nsfwB ? 'img-blurred' : ''}" onerror="this.classList.add('is-broken')">`;
    }
    const titleText = c.kind === 'local'
      ? (info ? (info.name || info.stem) : c.path.split(/[\\/]/).pop())
      : `${card.model_name || '在线模型'}${card.version_name ? ' · ' + card.version_name : ''}`;
    const twArr = getTriggersForCol(c);
    return `
      <th class="cmp-model-th" style="min-width:206px;max-width:236px;">
        <div class="cmp-col-card">
          <div class="cmp-col-top">
            <div class="cmp-col-thumb">${thumbHtml || icon('layers', 20)}</div>
            <div class="cmp-col-titles">
              <div class="cmp-col-name ${c.kind === 'local' ? 'clickable' : ''}" ${c.kind === 'local' ? `data-cmp-title-goto="${idx}"` : ''} title="${escapeAttr(titleText)}${c.kind === 'local' ? '（点击跳转选中）' : ''}">${escapeHtml(titleText)}</div>
              <div class="cmp-col-sub flex wrap gap-4">
                ${c.kind === 'local' ? '<span class="badge badge-green">本地</span>' : '<span class="badge badge-blue">在线</span>'}
                ${(c.kind === 'local' ? c.a.base_family : (card.base_model || '')) ? `<span class="badge cmp-fam-badge ${familyBadgeClass(c.kind === 'local' ? c.a.base_family : card.base_model)}" title="${escapeAttr(c.kind === 'local' ? (c.a.base_family || '') : (card.base_model || ''))}">${escapeHtml((c.kind === 'local' ? (c.a.base_family || '') : (card.base_model || '')).slice(0, 10))}</span>` : ''}
              </div>
            </div>
          </div>
          <div class="cmp-col-actions">
            <button class="cmp-mini-btn cmp-mini-icon-btn" type="button" data-cmp-copytw="${idx}" ${twArr.length ? '' : 'disabled'} title="复制该模型触发词${twArr.length ? `（共 ${twArr.length} 个）` : ''}" aria-label="复制该模型触发词">${icon('copy', 11)}</button>
            ${c.kind === 'local' ? `<button class="cmp-mini-btn" type="button" data-cmp-goto="${idx}" title="在左侧队列选中并查看此模型">打开</button>` : (card.web_url ? `<button class="cmp-mini-btn" type="button" data-cmp-web="${idx}" title="打开 CivitAI 网页">网页</button>` : '')}
            ${(() => { const lp = c.kind === 'online' ? findLocalForOnlineCard(card) : null; return lp && !isLocalInCompare(lp) ? `<button class="cmp-mini-btn" type="button" data-cmp-tolocal="${idx}" title="队列中存在此模型本地文件，切换为本地完整列对比">转本地</button>` : ''; })()}
            <button class="cmp-mini-btn danger cmp-mini-icon-btn" type="button" data-cmp-remove="${idx}" title="从对比表移除这一列" aria-label="移除这一列">${icon('x', 11)}</button>
          </div>
        </div>
      </th>
    `;
  }).join('');

  let bodyRowsHtml = '';
  if (!visibleSections.length) {
    bodyRowsHtml = `<tr><td colspan="${cols.length + 1}" class="cmp-empty-diff">当前所有参数在 ${cols.length} 列中取值完全一致，没有差异行。<br><span class="tiny tertiary">关闭上方「只看差异」开关可查看全部参数。</span></td></tr>`;
  } else {
    visibleSections.forEach((sec, si) => {
      const isCollapsed = collapsedSecs.has(sec.title);
      bodyRowsHtml += `<tr class="cmp-sec-tr ${isCollapsed ? 'collapsed' : ''}" data-cmp-sec="${si}" data-cmp-sec-title="${escapeAttr(sec.title)}" title="点击折叠 / 展开该分区"><td class="cmp-sticky-col cmp-sec-td"><span class="cmp-sec-inline">${icon('chevron-right', 12)}<span>${escapeHtml(sec.title)}</span></span></td><td class="cmp-sec-rest" colspan="${cols.length}">${isCollapsed ? `<span class="tiny tertiary cmp-folded-note">已折叠 ${sec.rows.length} 项</span>` : ''}</td></tr>`;
      for (const r of sec.rows) {
        const labelHtml = r.tip
          ? `<div class="cmp-row-label" title="${escapeAttr(r.tip)}">${escapeHtml(r.label)}</div>`
          : `<div class="cmp-row-label">${escapeHtml(r.label)}</div>`;
        bodyRowsHtml += `
          <tr class="cmp-data-tr" data-cmp-sec-row="${si}" data-cmp-label="${escapeAttr(r.label)}" ${isCollapsed ? 'hidden' : ''}>
            <td class="cmp-sticky-col">${labelHtml}</td>
            ${r.cells.map((cl, ci) => `<td class="cmp-val-td ${diffOnly && r.diffFlags && r.diffFlags[ci] ? 'cmp-cell-diff' : ''}">
              <div class="cmp-val-box">${cl.html}</div>
              ${cl.sub ? `<div class="cmp-val-sub ${cl.subWarn ? 'warn' : ''}">${escapeHtml(cl.sub)}</div>` : ''}
            </td>`).join('')}
          </tr>
        `;
      }
    });
  }

  host.innerHTML = `
    <table class="cmp-table">
      <thead>
        <tr>
          <th class="cmp-sticky-col cmp-corner-th" style="width:172px;min-width:172px;">
            <div class="cmp-corner-text">对比维度 <span class="tiny tertiary">（${visibleSections.reduce((a, s) => a + s.rows.length, 0)} 行）</span></div>
          </th>
          ${headThs}
        </tr>
      </thead>
      <tbody>${bodyRowsHtml}</tbody>
    </table>
  `;

  // 恢复滚动位置
  if (wrap) {
    wrap.scrollTop = prevScrollTop;
    wrap.scrollLeft = prevScrollLeft;
  }

  // ---- 事件绑定 ----
  host.querySelectorAll('[data-cmp-remove]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-cmp-remove'), 10);
      if (idx >= 0 && idx < compareEntries.length) {
        compareEntries.splice(idx, 1);
        notifyBadgeChange(modalCtx);
        refreshAllLocalQueuesUI();
        drawCompareTable();
      }
    });
  });
  host.querySelectorAll('[data-cmp-copytw]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-cmp-copytw'), 10);
      const tw = twLists[idx] || [];
      if (tw.length) copyText(tw.join(', '), false, `「${cols[idx] && (cols[idx].info ? cols[idx].info.stem : (cols[idx].card && cols[idx].card.model_name))}」触发词`);
    });
  });
  host.querySelectorAll('[data-cmp-goto]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-cmp-goto'), 10);
      const col = cols[idx];
      if (col && col.path && modalCtx) {
        if (modalCtx.selectModelInQueue) modalCtx.selectModelInQueue(col.path);
        if (activeModalHandle) activeModalHandle.close();
      }
    });
  });
  host.querySelectorAll('[data-cmp-web]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-cmp-web'), 10);
      const card = cols[idx] && cols[idx].card;
      if (card && card.web_url && modalCtx) modalCtx.openExternal('web', card.web_url).catch(e => toast(e.message, 'error'));
    });
  });
  host.querySelectorAll('[data-cmp-cat-path]').forEach(el => {
    el.addEventListener('click', () => {
      const p = el.getAttribute('data-cmp-cat-path');
      const it = state.items.get(p);
      if (it) openCategoryModal(it, modalCtx || { state });
      // 标注修改后清缓存并重绘对比表
      setTimeout(() => drawCompareTable(), 350);
    });
  });
  host.querySelectorAll('[data-cmp-tb-path]').forEach(el => {
    el.addEventListener('click', () => {
      const p = el.getAttribute('data-cmp-tb-path');
      const it = state.items.get(p);
      if (it) openTrainBaseModal(it, modalCtx || { state });
      setTimeout(() => drawCompareTable(), 400);
    });
  });
  host.querySelectorAll('[data-cmp-sec]').forEach(tr => {
    tr.addEventListener('click', () => {
      const st = tr.getAttribute('data-cmp-sec-title');
      const secRows = host.querySelectorAll(`[data-cmp-sec-row="${tr.getAttribute('data-cmp-sec')}"]`);
      const willHide = !tr.classList.contains('collapsed');
      if (willHide) collapsedSecs.add(st);
      else collapsedSecs.delete(st);
      tr.classList.toggle('collapsed', willHide);
      secRows.forEach(r => { r.hidden = willHide; });
    });
  });
  host.querySelectorAll('[data-cmp-title-goto]').forEach(el => {
    el.addEventListener('click', () => {
      const col = cols[parseInt(el.getAttribute('data-cmp-title-goto'), 10)];
      if (col && col.path && modalCtx && modalCtx.selectModelInQueue) {
        modalCtx.selectModelInQueue(col.path);
        if (activeModalHandle) activeModalHandle.close();
      }
    });
  });
  host.querySelectorAll('[data-cmp-tolocal]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-cmp-tolocal'), 10);
      const lp = findLocalForOnlineCard(cols[idx] && cols[idx].card);
      if (!lp) return;
      const existIdx = compareEntries.findIndex(e => e.kind === 'local' && e.path.toLowerCase() === lp.toLowerCase());
      if (existIdx >= 0 && existIdx !== idx) {
        toast('该本地模型已经在另一列中', 'info');
        return;
      }
      compareEntries[idx] = { key: localKey(lp), kind: 'local', path: lp };
      clearCompareTrainingCache(lp);
      toast('已切换为本地完整列对比', 'success', 2000);
      drawCompareTable();
      _latestColsPromise.then(() => drawCompareTable());
    });
  });
  host.querySelectorAll('[data-copy-one]').forEach(el => {
    el.addEventListener('click', () => copyText(el.getAttribute('data-copy-one'), false, '触发词 '));
  });
}

function refreshAllLocalQueuesUI() {
  if (modalCtx && typeof modalCtx.renderQueueList === 'function') modalCtx.renderQueueList();
}

function getTriggersForCol(c) {
  if (c.card && Array.isArray(c.card.trained_words) && c.card.trained_words.length) {
    return c.card.trained_words;
  }
  if (c.a && Array.isArray(c.a.metadata_triggers) && c.a.metadata_triggers.length) {
    return c.a.metadata_triggers;
  }
  if (c.info && c.info.parsed_metadata) {
    const tp = c.info.parsed_metadata['modelspec.trigger_phrase'] || c.info.parsed_metadata.trigger_words || c.info.parsed_metadata.trigger;
    if (typeof tp === 'string' && tp.trim()) {
      return tp.split(/[,，]+/).map(s => s.trim()).filter(Boolean).slice(0, 20);
    }
  }
  return [];
}

function simpleCell(text) {
  const s = text === null || text === undefined || text === '' ? '—' : String(text);
  return { cmp: s, text: s, html: `<span class="cmp-val-text">${escapeHtml(s)}</span>` };
}

function naCell() {
  return { cmp: '—', text: '—', html: '<span class="cmp-na">—</span>' };
}

function makeRow(label, tip, cells) {
  return { label, tip: tip || '', cells };
}
