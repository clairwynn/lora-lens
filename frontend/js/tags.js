// 纯训练标签统计面板：只读内嵌 ss_tag_frequency 词频数据，支持复合标签词频拆分与原始标签切换

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, copyText } from './ui.js';
import { getScopedTags } from './state.js';

export function renderTagStatsPanel(container, item) {
  const info = item.info || {};
  const tagsInfo = info.tags || { items: [], folders: [], has_tag_frequency: false };
  const folders = Array.isArray(tagsInfo.folders) ? tagsInfo.folders : [];
  const rawItems = Array.isArray(tagsInfo.items) ? tagsInfo.items : [];

  if (!tagsInfo.has_tag_frequency || !rawItems.length) {
    container.innerHTML = `<div class="card tag-stats-empty empty-inline" id="tag-stats-empty"><span class="empty-inline-title">未内嵌训练标签词频</span><span class="tiny tertiary">模型文件未记录 <code>ss_tag_frequency</code> 标签统计</span></div>`;
    return;
  }

  if (!item.tagsView) item.tagsView = {};
  const view = item.tagsView;
  if (!view.sort) view.sort = 'count';
  if (!view.folder) view.folder = '*';
  if (view.folder !== '*' && !folders.some(f => f.folder === view.folder)) view.folder = '*';
  if (!view.layout) view.layout = 'list';
  // 清理上一次重绘可能遗留的防抖计时器，避免旧闭包在重绘后乱序执行
  if (container._tagSearchTimer) { clearTimeout(container._tagSearchTimer); container._tagSearchTimer = null; }

  const hasSplitData = !!(tagsInfo.has_composite_keys && Array.isArray(tagsInfo.items_split) && tagsInfo.items_split.length);
  if (view.mode !== 'split' && view.mode !== 'raw') view.mode = hasSplitData ? 'split' : 'raw';
  if (!hasSplitData) view.mode = 'raw';

  // 当前可见集合的排序（供「复制标签」与总数展示）
  function currentFiltered() {
    const q = String(view.search || '').trim().toLowerCase();
    let list = getScopedTags(item);
    if (q) {
      list = list.filter(t => {
        const raw = String(t.tag || '');
        return raw.toLowerCase().includes(q) || raw.replace(/_/g, ' ').toLowerCase().includes(q);
      });
    }
    list = list.slice().sort((a, b) => {
      if (view.sort === 'name') return String(a.tag).localeCompare(String(b.tag), 'zh-CN');
      if (view.sort === 'length') return (String(a.tag).length - String(b.tag).length) || ((b.count || 0) - (a.count || 0)) || String(a.tag).localeCompare(String(b.tag), 'zh-CN');
      if (view.sort === 'coverage') {
        const ca = a.coverage === null || a.coverage === undefined ? -1 : a.coverage;
        const cb = b.coverage === null || b.coverage === undefined ? -1 : b.coverage;
        return cb - ca || (b.count || 0) - (a.count || 0);
      }
      return (b.count || 0) - (a.count || 0) || String(a.tag).localeCompare(String(b.tag), 'zh-CN');
    });
    return list;
  }

  const allScoped = getScopedTags(item);
  const hasCov = allScoped.some(t => t.coverage !== null && t.coverage !== undefined);
  if (view.sort === 'coverage' && !hasCov) view.sort = 'count';

  const sortOptions = [
    `<option value="count" ${view.sort === 'count' ? 'selected' : ''}>按次数</option>`,
    hasCov ? `<option value="coverage" ${view.sort === 'coverage' ? 'selected' : ''}>按覆盖率</option>` : '',
    `<option value="name" ${view.sort === 'name' ? 'selected' : ''}>按字母</option>`,
    `<option value="length" ${view.sort === 'length' ? 'selected' : ''}>按长度</option>`,
  ].filter(Boolean).join('');

  container.innerHTML = `
    <div class="card" id="tag-stats-card">
      <div class="toolbar-row tag-stats-toolbar">
        <div class="search-box tag-search-grow">
          <span class="search-icon">${icon('search', 13)}</span>
          <input type="text" id="tag-filter-search" class="input input-sm" placeholder="搜索标签…" value="${escapeAttr(view.search || '')}" autocomplete="off">
        </div>
        ${folders.length > 1 ? `
          <select id="tag-folder-select" class="input input-sm tag-folder-select" title="按内嵌记录的训练子集筛选">
            <option value="*">全部子集 (${folders.length})</option>
            ${folders.map(f => `<option value="${escapeAttr(f.folder)}" ${view.folder === f.folder ? 'selected' : ''}>${escapeHtml(f.basename || f.folder)}${f.img_count ? ` (${f.img_count})` : ''}</option>`).join('')}
          </select>
        ` : ''}
        <select id="tag-sort-select" class="input input-sm tag-sort-select" title="排序方式">
          ${sortOptions}
        </select>
        <div class="tag-toolbar-segs">
          ${hasSplitData ? `
            <div class="segmented seg-xs tag-mode-seg" id="tag-mode-seg" role="group" aria-label="标签词频统计口径">
              <button type="button" class="seg-btn ${view.mode === 'split' ? 'active' : ''}" data-tag-mode="split" title="将含中英文标点或分隔符的整句标签自动拆分为独立词元统计">拆分词频</button>
              <button type="button" class="seg-btn ${view.mode === 'raw' ? 'active' : ''}" data-tag-mode="raw" title="按内嵌词频记录中的原始标签项直接统计">原始标签</button>
            </div>
          ` : ''}
          <div class="segmented seg-xs" id="tag-layout-seg" role="group" aria-label="标签展示方式">
            <button type="button" class="seg-btn ${view.layout === 'list' ? 'active' : ''}" data-tag-layout="list">列表</button>
            <button type="button" class="seg-btn ${view.layout === 'pills' ? 'active' : ''}" data-tag-layout="pills">胶囊</button>
          </div>
        </div>
      </div>
      <div class="tag-list-head">
        <span class="tag-list-head-label">标签统计 <span class="badge badge-gray mono tabular tag-stat-total-txt" id="tag-stat-total">0</span></span>
        <button class="btn btn-ghost btn-xs tag-copy-btn" type="button" id="btn-copy-filtered-tags" title="按原始标签格式复制当前筛选的全部标签">${icon('copy', 13)}复制全部</button>
      </div>
      <div id="tag-stats-body"></div>
    </div>
  `;

  function drawBody() {
    const bodyEl = container.querySelector('#tag-stats-body');
    const totalEl = container.querySelector('#tag-stat-total');
    const copyBtn = container.querySelector('#btn-copy-filtered-tags');
    if (!bodyEl) return;
    const list = currentFiltered();
    const scopedCount = getScopedTags(item).length;
    const maxCount = Math.max(1, ...list.map(x => Number(x.count) || 0));
    if (totalEl) totalEl.textContent = list.length === scopedCount ? `共 ${list.length} 个` : `${list.length} / ${scopedCount}`;
    if (copyBtn) copyBtn.disabled = !list.length;

    if (!list.length) {
      bodyEl.innerHTML = `<div class="empty-inline">没有匹配的标签</div>`;
      return;
    }

    if (view.layout === 'pills') {
      bodyEl.innerHTML = `
        <div class="tag-pills-cloud">
          ${list.map(t => `<button type="button" class="tag-pill tag-stat-pill" data-copy-tag="${escapeAttr(t.tag)}" title="点击复制原始标签：${escapeAttr(t.tag)}"><span>${escapeHtml(String(t.tag).replace(/_/g, ' '))}</span><span class="tag-pill-count mono">${t.count}</span></button>`).join('')}
        </div>
      `;
    } else {
      bodyEl.innerHTML = `
        <div class="tag-stat-list">
          ${list.map(t => {
            const disp = String(t.tag).replace(/_/g, ' ');
            const isLong = disp.length > 28;
            const cov = (t.coverage !== null && t.coverage !== undefined) ? Math.max(0, Math.min(100, Number(t.coverage))) : null;
            const barPct = Math.max(6, Math.round(((Number(t.count) || 0) / maxCount) * 100));
            const barTip = cov !== null ? `词频占比 ${Math.round(((Number(t.count) || 0) / maxCount) * 100)}% · 子集覆盖率 ${cov}%` : `词频占比 ${Math.round(((Number(t.count) || 0) / maxCount) * 100)}%`;
            return `<button type="button" class="tag-stat-row" data-copy-tag="${escapeAttr(t.tag)}" title="点击复制原始标签：${escapeAttr(t.tag)}（出现 ${t.count} 次${cov !== null ? ` · 覆盖率 ${cov}%` : ''}）">
              <span class="tag-stat-name ${isLong ? 'is-long' : ''}">${escapeHtml(disp)}</span>
              <span class="tag-stat-bar" title="${barTip}"><i style="--w:${barPct}%;"></i></span>
              <span class="tag-stat-count mono">${t.count}</span>
            </button>`;
          }).join('')}
        </div>
      `;
    }
  }

  // 事件委托：只在 body 容器绑定一次点击监听，避免每次重绘给数千个标签按钮逐个创建闭包
  container.querySelector('#tag-stats-body')?.addEventListener('click', (e) => {
    const btn = e.target && e.target.closest ? e.target.closest('[data-copy-tag]') : null;
    if (!btn) return;
    const rawTag = btn.getAttribute('data-copy-tag') || '';
    if (!rawTag) return;
    copyText(rawTag, false, '标签');
    btn.classList.add('just-copied');
    setTimeout(() => btn.classList.remove('just-copied'), 420);
  });

  const flushPendingSearch = () => {
    if (container._tagSearchTimer) {
      clearTimeout(container._tagSearchTimer);
      container._tagSearchTimer = null;
      drawBody();
    }
  };

  // 搜索加 120ms 防抖，局部刷新 body 保留输入框焦点，连续输入不卡顿
  container.querySelector('#tag-filter-search')?.addEventListener('input', (e) => {
    view.search = e.target.value;
    if (container._tagSearchTimer) clearTimeout(container._tagSearchTimer);
    container._tagSearchTimer = setTimeout(() => {
      container._tagSearchTimer = null;
      drawBody();
    }, 120);
  });

  container.querySelector('#tag-folder-select')?.addEventListener('change', (e) => {
    flushPendingSearch();
    view.folder = e.target.value || '*';
    renderTagStatsPanel(container, item);
  });

  container.querySelector('#tag-sort-select')?.addEventListener('change', (e) => {
    flushPendingSearch();
    view.sort = e.target.value || 'count';
    drawBody();
  });

  container.querySelectorAll('[data-tag-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const m = btn.getAttribute('data-tag-mode') || 'raw';
      if (view.mode === m) return;
      if (container._tagSearchTimer) { clearTimeout(container._tagSearchTimer); container._tagSearchTimer = null; }
      view.mode = m;
      // 保留当前搜索词，方便在「拆分词频 / 原始标签」之间追踪同一个标签来源
      renderTagStatsPanel(container, item);
      if (view.search) {
        const si = container.querySelector('#tag-filter-search');
        if (si) { si.focus(); try { si.setSelectionRange(si.value.length, si.value.length); } catch (_) {} }
      }
    });
  });

  container.querySelectorAll('[data-tag-layout]').forEach(btn => {
    btn.addEventListener('click', () => {
      flushPendingSearch();
      view.layout = btn.getAttribute('data-tag-layout') || 'list';
      container.querySelectorAll('[data-tag-layout]').forEach(b => b.classList.toggle('active', b === btn));
      drawBody();
    });
  });

  container.querySelector('#btn-copy-filtered-tags')?.addEventListener('click', () => {
    flushPendingSearch();
    const list = currentFiltered();
    if (!list.length) { toast('当前没有可复制的标签', 'info'); return; }
    copyText(list.map(t => t.tag).join(', '), false, `${list.length} 个标签`);
  });

  drawBody();
}
