// 标签与提示词视图：官方触发词、覆盖率触发词候选、实时过滤标签云、提示词拼装栏

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, confirmDialog, copyText } from './ui.js';
import { api } from './api.js';
import { state, createBlacklistMatcher, getScopedTags } from './state.js';

function getProcessedTags(item, matcher) {
  const scoped = getScopedTags(item);
  const threshold = Number(state.config.coverageThreshold || 80);
  return scoped.map((it) => {
    const bl = matcher.match(it.tag);
    const candidate = !bl && it.coverage !== null && it.coverage !== undefined && it.coverage >= threshold;
    return { ...it, blacklisted: bl, candidate };
  });
}

export function renderTagsView(container, item, ctx) {
  const info = item.info;
  const tagsInfo = info.tags || { items: [], folders: [] };
  const view = item.tagsView;
  const onlineCard = (item.online && item.online.card) || info.cached_online || null;
  const civTrainedWords = onlineCard && Array.isArray(onlineCard.trained_words) ? onlineCard.trained_words : [];
  const metaTriggers = (info.analysis && info.analysis.metadata_triggers) || [];

  container.innerHTML = `
    <!-- 吸顶提示词拼装栏 -->
    <div class="prompt-dock" id="prompt-dock">
      <div class="prompt-dock-toolbar">
        <div class="flex gap-8">
          <span class="bold" style="font-size:13.5px;">提示词拼装栏</span>
          <span class="badge badge-blue" id="prompt-count-badge">${item.selectedTags.length} 个标签</span>
        </div>
        <div class="prompt-dock-btns">
          <div class="flex gap-6" style="background:var(--bg-fill);border-radius:8px;padding:2px 4px 2px 8px;">
            <input type="text" id="manual-tag-input" class="input input-sm" style="width:148px;border:none;background:transparent;" placeholder="手动添加标签，回车确认" title="手动输入触发词或标签加入拼装栏">
            <button class="btn btn-ghost btn-sm" type="button" id="btn-add-manual-tag" title="添加">添加</button>
          </div>
          <button class="btn btn-ghost btn-sm" type="button" id="btn-clear-prompt">清空</button>
        </div>
      </div>
      <div class="prompt-chips" id="prompt-chips"></div>
      <div class="prompt-dock-toolbar">
        <div class="prompt-dock-btns">
          <button class="btn btn-primary btn-sm" type="button" id="btn-copy-prompt">${icon('copy', 13)}复制提示词</button>
          <div class="flex gap-6" style="background:var(--bg-fill);border-radius:8px;padding:3px 5px 3px 10px;align-items:center;">
            <span class="tiny muted" title="LoRA 提示词权重">权重</span>
            <input type="number" id="lora-weight-input" class="input input-sm" value="1" min="0" max="5" step="0.05" style="width:58px;padding:2px 6px;font-size:11.5px;background:var(--bg-card);">
            <button class="btn btn-secondary btn-sm" type="button" id="btn-copy-lora-syntax" title="复制 <lora:文件名:权重> 加当前已选提示词">${icon('copy', 12)}复制 LoRA 串</button>
          </div>
        </div>
        <div class="prompt-dock-btns">
          ${civTrainedWords.length ? `<button class="btn btn-outline btn-sm" type="button" id="btn-load-civ-triggers">${icon('sparkles', 13)}装入 CivitAI 触发词 (${civTrainedWords.length})</button>` : ''}
          <button class="btn btn-outline btn-sm" type="button" id="btn-write-prompt-txt">${icon('file-text', 13)}写入同名 .txt</button>
        </div>
      </div>
    </div>

    ${(civTrainedWords.length || metaTriggers.length) ? `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title"><span class="card-title-icon">${icon('star', 16)}</span>官方 / 作者标注触发词</h3>
          <span class="card-subtitle">点击单个标签可复制，或一键复制全部</span>
        </div>
        ${civTrainedWords.length ? `
          <div class="mb-12">
            <div class="flex mb-8" style="justify-content:space-between;">
              <span class="small bold muted">${escapeHtml(onlineCard.source_label || 'CivitAI')} 收录触发词 ${item.online && item.online.fromCache ? '(本地缓存)' : ''}</span>
              <button class="btn btn-secondary btn-sm" type="button" id="btn-copy-all-civ-tw">${icon('copy', 12)}复制全部官方触发词</button>
            </div>
            <div class="flex wrap gap-8">${civTrainedWords.map(t => `<button class="tag-pill candidate" type="button" data-official-tag="${escapeAttr(t)}">${escapeHtml(t)}</button>`).join('')}</div>
          </div>
        ` : ''}
        ${metaTriggers.length && metaTriggers.join(',') !== civTrainedWords.join(',') ? `
          <div class="mt-12">
            <div class="tiny muted mb-8">文件内元数据字段记录的触发词：</div>
            <div class="flex wrap gap-8">${metaTriggers.map(t => `<button class="tag-pill" type="button" data-official-tag="${escapeAttr(t)}">${escapeHtml(t)}</button>`).join('')}</div>
          </div>
        ` : ''}
      </div>
    ` : ''}

    <div class="card">
      <div class="card-header">
        <h3 class="card-title"><span class="card-title-icon">${icon('tag', 16)}</span>训练标签统计</h3>
        <span class="card-subtitle" id="tag-stat-summary"></span>
      </div>

      ${!tagsInfo.has_tag_frequency ? `
        <div class="tiny muted mb-8" style="display:flex;gap:6px;align-items:center;">
          ${icon('info', 12)}<span>该模型未内嵌标签词频统计，仍可用上方手动添加、官方触发词或底部同名 .txt 拼装提示词。</span>
        </div>
      ` : ''}

      <div class="toolbar-row">
        <div class="search-box">
          <span class="search-icon">${icon('search', 14)}</span>
          <input type="text" id="tag-filter-search" class="input input-sm" placeholder="搜索标签…" value="${escapeAttr(view.search)}" autocomplete="off">
        </div>
        <select id="tag-folder-select" class="input input-sm" title="按训练子文件夹查看标签">
          <option value="*">全部训练分组 (${tagsInfo.folders ? tagsInfo.folders.length : 0})</option>
          ${(tagsInfo.folders || []).map(f => `<option value="${escapeAttr(f.folder)}" ${view.folder === f.folder ? 'selected' : ''}>${escapeHtml(f.basename)}${f.img_count ? ` (${f.img_count} 图)` : ''}</option>`).join('')}
        </select>
        <select id="tag-sort-select" class="input input-sm" title="标签排序方式">
          <option value="count" ${view.sort === 'count' ? 'selected' : ''}>按出现次数排序</option>
          <option value="coverage" ${view.sort === 'coverage' ? 'selected' : ''}>按覆盖率优先</option>
          <option value="name" ${view.sort === 'name' ? 'selected' : ''}>按字母顺序</option>
        </select>
      </div>

      <div class="toolbar-row" style="gap:14px;">
        <label class="switch-inline" title="过滤常见画质词与通用构图动作词（词表可在设置中编辑）">
          <span class="switch"><input type="checkbox" id="tag-bl-toggle" ${state.config.blacklistEnabled !== false ? 'checked' : ''}><span class="switch-slider"></span></span>
          过滤通用非触发词
        </label>
        <button class="btn btn-sm ${view.onlyCandidates ? 'btn-primary' : 'btn-secondary'}" type="button" id="btn-only-candidates">
          ${icon('sparkles', 12)}仅看触发词候选 (<span id="cand-count-num">0</span>)
        </button>
        <button class="btn btn-sm btn-outline" type="button" id="btn-load-topn">装入 Top ${Number(state.config.suggestedPromptCount || 20)}</button>
        <div class="grow"></div>
        <button class="btn btn-ghost btn-sm" type="button" id="btn-toggle-bl-visible">${view.showBlacklisted ? '隐藏已过滤词' : '显示被过滤的词'}</button>
      </div>

      <div id="tag-cloud-area" class="tag-cloud"></div>
      <div id="tag-cloud-footer" class="tiny tertiary mt-12 flex" style="justify-content:space-between;flex-wrap:wrap;">
        <span>小圆点标记 = 高覆盖率高置信触发词候选（在该训练文件夹中出现率 ≥ 阈值）。点击标签加入或移出上方拼装栏。</span>
        <a href="javascript:void(0)" id="link-open-bl-settings" style="color:var(--accent-bright);text-decoration:none;">编辑黑名单与阈值 →</a>
      </div>
    </div>

    <div class="card" id="tag-txt-card">
      <div class="card-header">
        <h3 class="card-title"><span class="card-title-icon">${icon('file-text', 15)}</span>同名 .txt 备注与触发词文件</h3>
        <span class="badge ${(info.companions && info.companions.txt_exists) ? 'badge-green' : 'badge-gray'}" id="tag-txt-status-badge">${(info.companions && info.companions.txt_exists) ? '已关联同名 .txt' : '未创建'}</span>
      </div>
      <textarea class="input mono" id="tag-txt-editor" rows="4" placeholder="模型旁边的同名 .txt 文件。点击保存时会创建或更新 ${escapeAttr(info.stem)}.txt">${escapeHtml(item._txtDraft !== undefined ? item._txtDraft : ((info.companions && info.companions.txt_content) || ''))}</textarea>
      <div class="flex wrap gap-8 mt-8">
        <button class="btn btn-primary btn-sm" type="button" id="tag-save-txt">${icon('save', 13)}${(info.companions && info.companions.txt_exists) ? '保存 .txt' : '新建并保存 .txt'}</button>
        <button class="btn btn-outline btn-sm" type="button" id="tag-txt-to-prompt">读入提示词拼装栏</button>
        <button class="btn btn-ghost btn-sm" type="button" id="tag-prompt-to-txt">填入当前拼装提示词</button>
      </div>
      <div class="tiny tertiary mt-8">「填入当前拼装提示词」只更新上方文本框，点击「保存 .txt」才会写入磁盘。</div>
    </div>
  `;

  function renderPromptChips() {
    const chipsEl = container.querySelector('#prompt-chips');
    const badgeEl = container.querySelector('#prompt-count-badge');
    if (!chipsEl) return;
    if (badgeEl) badgeEl.textContent = `${item.selectedTags.length} 个标签`;
    if (typeof ctx.updatePromptCountHint === 'function') ctx.updatePromptCountHint(item.selectedTags.length);
    if (!item.selectedTags.length) {
      chipsEl.innerHTML = `<span class="tiny tertiary" style="padding:4px 6px;">点击下方标签胶囊即可加入提示词，或在右上手动输入添加。</span>`;
      return;
    }
    chipsEl.innerHTML = item.selectedTags.map((t, idx) => `
      <span class="prompt-chip">
        <span>${escapeHtml(t)}</span>
        <button type="button" data-remove-idx="${idx}" title="移除">${icon('x', 12)}</button>
      </span>
    `).join('');
    chipsEl.querySelectorAll('[data-remove-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-remove-idx'), 10);
        item.selectedTags.splice(idx, 1);
        refreshTagsOnly();
        renderPromptChips();
      });
    });
  }

  function refreshTagsOnly() {
    const matcher = createBlacklistMatcher(state.config);
    const processed = getProcessedTags(item, matcher);
    const nonBl = processed.filter(t => !t.blacklisted);
    const candCount = nonBl.filter(t => t.candidate).length;

    const candNum = container.querySelector('#cand-count-num');
    if (candNum) candNum.textContent = String(candCount);
    const sumEl = container.querySelector('#tag-stat-summary');
    if (sumEl) sumEl.textContent = `共 ${processed.length} 个不重复标签 · ${candCount} 个高置信触发词候选`;

    const q = (view.search || '').trim().toLowerCase();
    let list = processed.filter(t => {
      if (!view.showBlacklisted && t.blacklisted) return false;
      if (view.onlyCandidates && !t.candidate) return false;
      if (q && !t.tag.toLowerCase().includes(q)) return false;
      return true;
    });

    if (view.sort === 'coverage') {
      list.sort((a, b) => ((b.coverage || 0) - (a.coverage || 0)) || (b.count - a.count));
    } else if (view.sort === 'name') {
      list.sort((a, b) => a.tag.localeCompare(b.tag));
    } else {
      list.sort((a, b) => b.count - a.count);
    }

    const selectedSet = new Set(item.selectedTags);
    const area = container.querySelector('#tag-cloud-area');
    if (!list.length) {
      area.innerHTML = `<div class="muted small" style="padding:22px 4px;">没有匹配当前筛选条件的标签。${view.onlyCandidates ? '试试关闭「仅看触发词候选」或调低覆盖率阈值。' : ''}</div>`;
      return;
    }

    const limit = 800;
    const shown = list.slice(0, limit);
    area.innerHTML = shown.map((t, idx) => {
      const sel = selectedSet.has(t.tag);
      const cls = ['tag-pill'];
      if (t.candidate) cls.push('candidate');
      if (sel) cls.push('selected');
      if (t.blacklisted && !sel) cls.push('bl-revealed');
      const meta = t.coverage !== null && t.coverage !== undefined
        ? `${t.coverage}%`
        : `${t.count}`;
      return `
        <button type="button" class="${cls.join(' ')}" data-tag-idx="${idx}" title="${escapeAttr(t.tag)} · 出现 ${t.count} 次${t.coverage !== null && t.coverage !== undefined ? ` · 最高文件夹覆盖率 ${t.coverage}%` : ''}${t.blacklisted ? ' · 当前在黑名单过滤中' : ''}">
          ${t.candidate && !sel ? '<span class="candidate-dot"></span>' : ''}
          <span>${escapeHtml(t.tag)}</span>
          <span class="tag-meta">${escapeHtml(meta)}</span>
        </button>
      `;
    }).join('');

    const footerLeft = area.parentElement.querySelector('#tag-cloud-footer span');
    if (footerLeft) {
      footerLeft.textContent = `显示 ${shown.length} / ${list.length} 个匹配标签（点标签加入/移出拼装栏，后缀为文件夹最高覆盖率或出现次数）。`;
    }

    area.querySelectorAll('[data-tag-idx]').forEach(btn => {
      btn.addEventListener('click', () => {
        const t = shown[parseInt(btn.getAttribute('data-tag-idx'), 10)];
        if (!t) return;
        const i = item.selectedTags.indexOf(t.tag);
        if (i >= 0) item.selectedTags.splice(i, 1);
        else item.selectedTags.push(t.tag);
        renderPromptChips();
        // 局部更新当前胶囊状态即可
        const nowSel = i < 0;
        btn.classList.toggle('selected', nowSel);
        btn.classList.toggle('bl-revealed', t.blacklisted && !nowSel);
      });
    });
  }

  // ---- 绑定事件 ----
  const searchInput = container.querySelector('#tag-filter-search');
  searchInput?.addEventListener('input', () => {
    view.search = searchInput.value;
    refreshTagsOnly();
  });

  container.querySelector('#tag-folder-select')?.addEventListener('change', (e) => {
    view.folder = e.target.value;
    refreshTagsOnly();
  });

  container.querySelector('#tag-sort-select')?.addEventListener('change', (e) => {
    view.sort = e.target.value;
    refreshTagsOnly();
  });

  container.querySelector('#tag-bl-toggle')?.addEventListener('change', (e) => {
    state.config.blacklistEnabled = e.target.checked;
    api('config/update', { partial: { blacklistEnabled: state.config.blacklistEnabled } }).catch(() => {});
    view.showBlacklisted = !state.config.blacklistEnabled ? false : view.showBlacklisted;
    const btnVis = container.querySelector('#btn-toggle-bl-visible');
    if (btnVis) btnVis.textContent = view.showBlacklisted ? '隐藏已过滤词' : '显示被过滤的词';
    refreshTagsOnly();
  });

  container.querySelector('#btn-only-candidates')?.addEventListener('click', (e) => {
    view.onlyCandidates = !view.onlyCandidates;
    e.currentTarget.className = `btn btn-sm ${view.onlyCandidates ? 'btn-primary' : 'btn-secondary'}`;
    refreshTagsOnly();
  });

  container.querySelector('#btn-toggle-bl-visible')?.addEventListener('click', (e) => {
    view.showBlacklisted = !view.showBlacklisted;
    e.currentTarget.textContent = view.showBlacklisted ? '隐藏已过滤词' : '显示被过滤的词';
    refreshTagsOnly();
  });

  container.querySelector('#btn-load-topn')?.addEventListener('click', () => {
    const n = Number(state.config.suggestedPromptCount || 20);
    const matcher = createBlacklistMatcher(state.config);
    const all = getProcessedTags(item, matcher).filter(t => !t.blacklisted);
    const cand = all.filter(t => t.candidate).sort((a, b) => (b.coverage || 0) - (a.coverage || 0) || b.count - a.count);
    const rest = all.filter(t => !t.candidate).sort((a, b) => b.count - a.count);
    const topTags = [...cand, ...rest].slice(0, n).map(t => t.tag);
    if (!topTags.length) { toast('没有可装入的非黑名单标签', 'info'); return; }
    item.selectedTags = topTags;
    renderPromptChips();
    refreshTagsOnly();
    toast(`已装入 Top ${topTags.length} 个标签到拼装栏`, 'success');
  });

  const addManual = () => {
    const inp = container.querySelector('#manual-tag-input');
    const raw = inp.value.trim();
    if (!raw) return;
    const parts = raw.split(/[,，]+/).map(s => s.trim()).filter(Boolean);
    const added = ctx.mergeTagsIntoPrompt(item, parts);
    inp.value = '';
    renderPromptChips();
    refreshTagsOnly();
    if (added) toast(`已添加 ${added} 个标签`, 'success', 1500);
    else toast('这些标签已在拼装栏中', 'info', 1800);
  };
  container.querySelector('#btn-add-manual-tag')?.addEventListener('click', addManual);
  container.querySelector('#manual-tag-input')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); addManual(); }
  });

  container.querySelector('#btn-clear-prompt')?.addEventListener('click', () => {
    item.selectedTags = [];
    renderPromptChips();
    refreshTagsOnly();
  });

  container.querySelector('#btn-copy-prompt')?.addEventListener('click', () => {
    if (!item.selectedTags.length) { toast('请先点击下方标签加入拼装栏', 'info'); return; }
    copyText(item.selectedTags.join(', '), false, `提示词（${item.selectedTags.length} 个标签）`);
  });

  container.querySelector('#btn-copy-lora-syntax')?.addEventListener('click', () => {
    const rawW = parseFloat(container.querySelector('#lora-weight-input').value);
    const w = Number.isFinite(rawW) ? String(rawW) : '1';
    const loraName = info.stem;
    const prefix = `<lora:${loraName}:${w}>`;
    const tail = item.selectedTags.length ? `, ${item.selectedTags.join(', ')}` : '';
    copyText(prefix + tail, false, 'LoRA 提示词串');
  });

  container.querySelector('#btn-load-civ-triggers')?.addEventListener('click', () => {
    const added = ctx.mergeTagsIntoPrompt(item, civTrainedWords);
    renderPromptChips();
    refreshTagsOnly();
    toast(`已装入 CivitAI 官方触发词（新增 ${added} 个，自动去重）`, 'success');
  });

  container.querySelector('#btn-write-prompt-txt')?.addEventListener('click', () => {
    if (!item.selectedTags.length) { toast('请先选择标签到拼装栏', 'info'); return; }
    const promptStr = item.selectedTags.join(', ');
    const existing = item.info.companions && item.info.companions.txt_exists;
    openModal({
      title: '将提示词写入同名 .txt',
      bodyHTML: `
        <div class="small muted mb-8">目标文件：${escapeHtml(info.stem)}.txt（与模型放在同一目录）</div>
        <div class="code-block">${escapeHtml(promptStr)}</div>
        ${existing ? `<div class="banner-note banner-orange mt-12">${icon('alert-triangle', 15)}<div>该模型已有同名 .txt 文件。你可以选择「覆盖」写入新内容，或选择「追加」保留原有内容并在后面补充。</div></div>` : ''}
      `,
      footerHTML: `
        <button class="btn btn-ghost" type="button" data-x="cancel">取消</button>
        ${existing ? `<button class="btn btn-secondary" type="button" data-x="append">追加到 .txt</button>` : ''}
        <button class="btn btn-primary" type="button" data-x="overwrite">${existing ? '覆盖 .txt' : '保存 .txt'}</button>
      `,
      onMount: (r, close) => {
        r.querySelector('[data-x="cancel"]').addEventListener('click', () => close());
        const doWrite = async (mode) => {
          try {
            let content = promptStr;
            if (mode === 'append') {
              const cur = item.info.companions.txt_content || '';
              content = cur.trim() ? cur.trim().replace(/[,，\s]+$/, '') + ', ' + promptStr : promptStr;
            }
            const res = await api('companions/save-txt', { path: info.path, content });
            if (res.ok === false) throw new Error(res.error || '保存失败');
            item.info.companions.txt_exists = true;
            item.info.companions.txt_content = content;
            const tta = container.querySelector('#tag-txt-editor');
            if (tta) tta.value = content;
            item._txtDraft = undefined;
            const tbadge = container.querySelector('#tag-txt-status-badge');
            if (tbadge) { tbadge.textContent = '已关联同名 .txt'; tbadge.className = 'badge badge-green'; }
            const tsbtn = container.querySelector('#tag-save-txt');
            if (tsbtn) tsbtn.innerHTML = `${icon('save', 13)}保存 .txt`;
            toast('已成功写入同名 .txt 文件', 'success', 3200, res.txt_path);
            close();
          } catch (e) {
            toast(`写入 .txt 失败：${e.message}`, 'error', 4000);
          }
        };
        r.querySelector('[data-x="overwrite"]').addEventListener('click', () => doWrite('overwrite'));
        r.querySelector('[data-x="append"]')?.addEventListener('click', () => doWrite('append'));
      },
    });
  });

  container.querySelector('#btn-copy-all-civ-tw')?.addEventListener('click', () => {
    copyText(civTrainedWords.join(', '), false, '全部官方触发词');
  });

  container.querySelectorAll('[data-official-tag]').forEach(btn => {
    btn.addEventListener('click', () => {
      copyText(btn.getAttribute('data-official-tag'), false, '触发词 ');
    });
  });

  container.querySelector('#link-open-bl-settings')?.addEventListener('click', () => {
    ctx.openSettings('tags');
  });

  // ---- 同名 .txt 直接编辑区（承接概览移来的编辑框） ----
  const txtEd = container.querySelector('#tag-txt-editor');
  txtEd?.addEventListener('input', () => { item._txtDraft = txtEd.value; });

  container.querySelector('#tag-save-txt')?.addEventListener('click', async () => {
    if (!txtEd) return;
    try {
      const content = txtEd.value;
      const res = await api('companions/save-txt', { path: info.path, content });
      if (res.ok === false) throw new Error(res.error || '保存失败');
      item._txtDraft = undefined;
      item.info.companions.txt_exists = true;
      item.info.companions.txt_content = content;
      const tbadge = container.querySelector('#tag-txt-status-badge');
      if (tbadge) { tbadge.textContent = '已关联同名 .txt'; tbadge.className = 'badge badge-green'; }
      const tsbtn = container.querySelector('#tag-save-txt');
      if (tsbtn) tsbtn.innerHTML = `${icon('save', 13)}保存 .txt`;
      toast('已保存同名 .txt 文件', 'success', 3000, res.txt_path);
    } catch (e) {
      toast(`保存 .txt 失败：${e.message}`, 'error', 4000);
    }
  });

  container.querySelector('#tag-txt-to-prompt')?.addEventListener('click', () => {
    const tags = (txtEd ? txtEd.value : '').split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
    if (!tags.length) { toast('文本框里还没有内容', 'info'); return; }
    const added = ctx.mergeTagsIntoPrompt(item, tags);
    renderPromptChips();
    refreshTagsOnly();
    toast(`已合并 ${added} 个新标签到拼装栏（去重后共 ${item.selectedTags.length} 个）`, 'success');
  });

  container.querySelector('#tag-prompt-to-txt')?.addEventListener('click', () => {
    if (!item.selectedTags.length) { toast('提示词拼装栏目前是空的，可先选择标签', 'info'); return; }
    if (!txtEd) return;
    txtEd.value = item.selectedTags.join(', ');
    item._txtDraft = txtEd.value;
    txtEd.focus();
    toast('已填入拼装提示词，点击「保存 .txt」写入文件', 'info');
  });

  renderPromptChips();
  refreshTagsOnly();
}

