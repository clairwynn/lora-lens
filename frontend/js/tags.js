// 纯训练标签统计面板：只读内嵌 ss_tag_frequency 词频数据，不含提示词拼装、候选推荐或同名 txt 编辑

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, copyText } from './ui.js';
import { getScopedTags } from './state.js';

export function renderTagStatsPanel(container, item) {
  const info = item.info || {};
  const tagsInfo = info.tags || { items: [], folders: [], has_tag_frequency: false };
  const folders = Array.isArray(tagsInfo.folders) ? tagsInfo.folders : [];
  const rawItems = Array.isArray(tagsInfo.items) ? tagsInfo.items : [];

  if (!tagsInfo.has_tag_frequency || !rawItems.length) {
    container.innerHTML = `<div class="card tag-stats-empty" id="tag-stats-empty">未内嵌训练标签词频</div>`;
    return;
  }

  if (!item.tagsView) item.tagsView = {};
  const view = item.tagsView;
  if (!view.sort) view.sort = 'count';
  if (!view.folder) view.folder = '*';
  if (!view.layout) view.layout = 'list';
  if (view.sort === 'coverage') {
    // 保留用户选择的覆盖率排序
  }

  container.innerHTML = `
    <div class="card" id="tag-stats-card">
      <div class="toolbar-row tag-stats-toolbar">
        <div class="search-box">
          <span class="search-icon">${icon('search', 14)}</span>
          <input type="text" id="tag-filter-search" class="input input-sm" placeholder="搜索标签…" value="${escapeAttr(view.search || '')}" autocomplete="off">
        </div>
        ${folders.length > 1 ? `
          <select id="tag-folder-select" class="input input-sm" title="按内嵌记录的训练子集筛选">
            <option value="*">全部子集 (${folders.length})</option>
            ${folders.map(f => `<option value="${escapeAttr(f.folder)}" ${view.folder === f.folder ? 'selected' : ''}>${escapeHtml(f.basename || f.folder)}${f.img_count ? ` (${f.img_count})` : ''}</option>`).join('')}
          </select>
        ` : ''}
        <select id="tag-sort-select" class="input input-sm" title="排序方式">
          <option value="count" ${view.sort === 'count' ? 'selected' : ''}>按次数</option>
          <option value="coverage" ${view.sort === 'coverage' ? 'selected' : ''}>按覆盖率</option>
          <option value="name" ${view.sort === 'name' ? 'selected' : ''}>按字母</option>
        </select>
        <div class="segmented seg-sm" id="tag-layout-seg">
          <button type="button" class="seg-btn ${view.layout === 'list' ? 'active' : ''}" data-tag-layout="list">列表</button>
          <button type="button" class="seg-btn ${view.layout === 'pills' ? 'active' : ''}" data-tag-layout="pills">胶囊</button>
        </div>
        <div class="grow"></div>
        <span class="tiny tertiary" id="tag-stat-total"></span>
        <button class="btn btn-secondary btn-sm" type="button" id="btn-copy-filtered-tags" title="复制当前筛选出的全部标签名">${icon('copy', 13)}复制标签</button>
      </div>
      <div id="tag-stats-body" class="mt-12"></div>
    </div>
  `;

  function currentFiltered() {
    const q = String(view.search || '').trim().toLowerCase();
    let list = getScopedTags(item);
    if (q) list = list.filter(t => t.tag.toLowerCase().includes(q));
    list = list.slice().sort((a, b) => {
      if (view.sort === 'name') return a.tag.localeCompare(b.tag);
      if (view.sort === 'coverage') {
        const ca = a.coverage === null || a.coverage === undefined ? -1 : a.coverage;
        const cb = b.coverage === null || b.coverage === undefined ? -1 : b.coverage;
        return cb - ca || (b.count || 0) - (a.count || 0);
      }
      return (b.count || 0) - (a.count || 0) || a.tag.localeCompare(b.tag);
    });
    return list;
  }

  function drawBody() {
    const bodyEl = container.querySelector('#tag-stats-body');
    const totalEl = container.querySelector('#tag-stat-total');
    const list = currentFiltered();
    const maxCount = Math.max(1, ...list.map(x => Number(x.count) || 0));
    if (totalEl) totalEl.textContent = list.length === rawItems.length ? `共 ${list.length} 个` : `${list.length} / ${rawItems.length}`;

    if (!list.length) {
      bodyEl.innerHTML = `<div class="tiny tertiary" style="padding:14px 4px;">没有匹配的标签</div>`;
      return;
    }

    if (view.layout === 'pills') {
      bodyEl.innerHTML = `
        <div class="tag-pills-cloud">
          ${list.map(t => `<button type="button" class="tag-pill tag-stat-pill" data-copy-tag="${escapeAttr(t.tag)}" title="点击复制：${escapeAttr(t.tag)}${t.coverage !== null && t.coverage !== undefined ? ` · 覆盖率 ${t.coverage}%` : ''}">${escapeHtml(t.tag)}<span class="tag-pill-count mono">${t.count}</span></button>`).join('')}
        </div>
      `;
    } else {
      bodyEl.innerHTML = `
        <div class="tag-stat-list">
          ${list.map(t => {
            const cov = (t.coverage !== null && t.coverage !== undefined) ? Math.max(0, Math.min(100, Number(t.coverage))) : null;
            const barPct = cov !== null ? Math.max(4, Math.round(cov)) : Math.max(6, Math.round(((Number(t.count) || 0) / maxCount) * 100));
            const barTip = cov !== null ? `子集覆盖率 ${cov}%` : '相对词频占比';
            return `<button type="button" class="tag-stat-row" data-copy-tag="${escapeAttr(t.tag)}" title="点击复制：${escapeAttr(t.tag)}">
              <span class="tag-stat-name mono">${escapeHtml(t.tag)}</span>
              <span class="tag-stat-bar" title="${barTip}"><i style="width:${barPct}%;"></i></span>
              <span class="tag-stat-cov mono">${cov !== null ? `${cov}%` : ''}</span>
              <span class="tag-stat-count mono">×${t.count}</span>
            </button>`;
          }).join('')}
        </div>
      `;
    }

    bodyEl.querySelectorAll('[data-copy-tag]').forEach(btn => {
      btn.addEventListener('click', () => {
        const t = btn.getAttribute('data-copy-tag') || '';
        copyText(t, false, '标签');
        btn.classList.add('just-copied');
        setTimeout(() => btn.classList.remove('just-copied'), 420);
      });
    });
  }

  const searchInput = container.querySelector('#tag-filter-search');
  searchInput?.addEventListener('input', () => {
    view.search = searchInput.value;
    drawBody();
  });

  container.querySelector('#tag-folder-select')?.addEventListener('change', (e) => {
    view.folder = e.target.value || '*';
    drawBody();
  });

  container.querySelector('#tag-sort-select')?.addEventListener('change', (e) => {
    view.sort = e.target.value || 'count';
    drawBody();
  });

  container.querySelectorAll('[data-tag-layout]').forEach(btn => {
    btn.addEventListener('click', () => {
      view.layout = btn.getAttribute('data-tag-layout') || 'list';
      container.querySelectorAll('[data-tag-layout]').forEach(b => b.classList.toggle('active', b === btn));
      drawBody();
    });
  });

  container.querySelector('#btn-copy-filtered-tags')?.addEventListener('click', () => {
    const list = currentFiltered();
    if (!list.length) { toast('当前没有可复制的标签', 'info'); return; }
    copyText(list.map(t => t.tag).join(', '), false, `${list.length} 个标签`);
  });

  drawBody();
}
