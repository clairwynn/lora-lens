// 在线资料模块：紧凑嵌入概览的在线卡片、内联搜索绑定、哈希反查弹窗与封面保存

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, copyText, formatNum, highlightJson, confirmDialog, openDropdownMenu } from './ui.js';
import { api, onlineImageUrl } from './api.js';
import { state } from './state.js';

export function renderOnlineView(container, item, ctx) {
  renderOverviewOnlineBlock(container, item, ctx);
}

// 概览下半部分的紧凑在线资料块
export function renderOverviewOnlineBlock(hostEl, item, ctx) {
  if (!hostEl || !item || !item.info) return;

  // 重绘前记住正在输入的输入框焦点与光标，避免后台状态刷新打断打字
  let restoreFocus = null;
  const doc = hostEl.ownerDocument || document;
  const activeEl = doc.activeElement;
  if (activeEl && hostEl.contains(activeEl) && activeEl.id && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
    let s = null, e = null;
    try { s = activeEl.selectionStart; e = activeEl.selectionEnd; } catch (_) {}
    restoreFocus = { id: activeEl.id, start: s, end: e };
  }

  const info = item.info;
  const ol = item.online || { status: 'idle' };
  const card = ol.card || (ol.status === 'idle' ? info.cached_online : null) || null;
  if (!ol.card && info.cached_online && ol.status === 'idle' && card) {
    card._fromInitialCache = true;
  }

  const isBound = !!(card && (ol.bound || card._manual_bound));
  const fromCache = !!(card && (ol.fromCache || card._fromInitialCache));

  let statusBadge = '<span class="badge badge-gray">未查询</span>';
  if (ol.status === 'loading') {
    statusBadge = `<span class="badge badge-blue"><span class="spinner" style="width:9px;height:9px;border-width:1.5px;margin-right:3px;"></span>查询中</span>`;
  } else if (card && isBound) {
    statusBadge = '<span class="badge badge-mint">手动关联</span>';
  } else if (card && fromCache) {
    statusBadge = '<span class="badge badge-gray">本地缓存</span>';
  } else if (card) {
    statusBadge = '<span class="badge badge-green">已匹配</span>';
  } else if (ol.error) {
    statusBadge = `<span class="badge badge-apricot">${ol.networkError ? '网络异常' : '未收录'}</span>`;
  }

  const autov3Full = item.hashes?.autov3 || item.onlineHashes?.autov3 || ol.lastAutov3 || '';
  const shaFull = item.hashes?.sha256 || ol.lastSha256 || '';
  const hashLoading = item.hashes?.status === 'loading' && !autov3Full && !shaFull;

  const stats = (card && card.stats) || {};
  const ratingTxt = stats.rating ? Number(stats.rating).toFixed(1) + ' ★' : '—';
  const twList = (card && Array.isArray(card.trained_words)) ? card.trained_words : [];
  const civTags = (card && Array.isArray(card.tags)) ? card.tags : [];

  let bodyHtml = '';
  if (!card) {
    if (ol.status === 'loading') {
      bodyHtml = `<div class="ov-ol-status-line"><span class="spinner" style="width:13px;height:13px;border-width:2px;"></span><span class="small muted">正在按哈希查询在线资料…</span></div>`;
    } else if (ol.error || item.online.not_found) {
      if (item.online.not_found && !ol.networkError) {
        bodyHtml = `<div class="ov-ol-status-line"><span class="small muted">未收录当前文件哈希</span></div>`;
      } else {
        const fullErr = String(ol.error || '网络异常');
        const errShort = ol.networkError ? '网络异常' : fullErr.slice(0, 48);
        bodyHtml = `
          <div class="ov-ol-status-line" style="flex-wrap:nowrap;">
            <span style="color:var(--orange-text);" class="small text-ellipsis" title="${escapeAttr(fullErr)}">${escapeHtml(errShort)}</span>
            ${ol.networkError ? `<button class="btn btn-ghost btn-sm" type="button" id="ov-ol-btn-netcfg">网络设置</button>` : ''}
          </div>
        `;
      }
    } else {
      bodyHtml = `<div class="ov-ol-status-line"><span class="small muted">${item.online.not_found ? '未收录当前文件哈希' : '尚未在线查询'}</span></div>`;
    }
    bodyHtml += `
      <div class="ov-ol-hash-line">
        ${autov3Full ? `<button type="button" class="hash-chip mono" id="ov-copy-autov3" title="点击复制 AutoV3">AutoV3 <b>${escapeHtml(autov3Full.slice(0, 12))}</b></button>` : ''}
        ${shaFull ? `<button type="button" class="hash-chip mono" id="ov-copy-sha" title="点击复制 SHA-256">SHA256 <b>${escapeHtml(shaFull.slice(0, 10))}…</b></button>` : ''}
        ${hashLoading ? `<span class="tiny tertiary"><span class="spinner" style="width:9px;height:9px;border-width:1.5px;"></span> 本地哈希计算中…</span>` : (!autov3Full && !shaFull ? `<span class="tiny tertiary">本地哈希未计算</span>` : '')}
      </div>
    `;
  } else {
    bodyHtml = `
      <div class="ov-ol-compact">
        <div class="ov-ol-line1">
          <span class="ov-ol-name" title="${escapeAttr(card.model_name || '')}">${escapeHtml(card.model_name || info.stem)}</span>
          ${card.version_name ? `<span class="ov-ol-ver" title="${escapeAttr(card.version_name)}">${escapeHtml(card.version_name)}</span>` : ''}
          ${card.base_model ? `<span class="badge badge-blue">${escapeHtml(card.base_model)}</span>` : ''}
          ${card.model_type ? `<span class="badge badge-gray">${escapeHtml(card.model_type)}</span>` : ''}
          ${card.published_at ? `<span class="tiny tertiary">${escapeHtml(String(card.published_at).slice(0, 10))}</span>` : ''}
        </div>
        <div class="ov-ol-line2">
          ${card.author_name ? `<span class="ov-ol-author">${card.author_avatar ? `<img src="${escapeAttr(onlineImageUrl(card.author_avatar, 64))}" alt="" onerror="this.style.display='none'">` : ''}<span>${escapeHtml(card.author_name)}</span></span><span class="ov-ol-dot">·</span>` : ''}
          <span><em>下载</em> <b class="mono">${formatNum(stats.download_count)}</b></span>
          <span class="ov-ol-dot">·</span>
          <span><em>喜欢</em> <b class="mono">${formatNum(stats.likes)}</b></span>
          <span class="ov-ol-dot">·</span>
          <span><b class="mono">${escapeHtml(ratingTxt)}</b></span>
          <span class="ov-ol-dot">·</span>
          <span><em>收藏</em> <b class="mono">${formatNum(stats.collected_count)}</b></span>
        </div>
        <div class="ov-ol-tw-row">
          <span class="ov-ol-mini-label">触发词</span>
          ${twList.length ? `
            ${twList.map(w => `<button type="button" class="tag-pill" data-copy-tw="${escapeAttr(w)}" title="点击复制">${escapeHtml(w)}</button>`).join('')}
            <button type="button" class="btn btn-ghost btn-sm ov-ol-copy-all" id="ov-ol-copy-tw" title="复制全部触发词">${icon('copy', 12)}复制全部</button>
          ` : `<span class="tiny tertiary">未填写官方触发词</span>`}
        </div>
        ${civTags.length ? `
          <div class="ov-ol-tags-row">
            <span class="ov-ol-mini-label">分类</span>
            ${civTags.slice(0, 8).map(t => `<span class="badge badge-gray" style="cursor:pointer;" data-copy-civ-tag="${escapeAttr(t)}" title="点击复制">${escapeHtml(t)}</span>`).join('')}
          </div>
        ` : ''}
        ${card.description ? `
          <details class="fold-card ov-ol-desc">
            <summary><span>作者介绍</span></summary>
            <div class="fold-content small muted selectable" style="white-space:pre-wrap;line-height:1.65;">${escapeHtml(card.description)}</div>
          </details>
        ` : ''}
      </div>
    `;
  }

  hostEl.innerHTML = `
    <div class="card ov-online-card">
      <div class="card-header" style="margin-bottom:${card || ol.error ? '10px' : '8px'};">
        <h3 class="card-title" style="display:flex;align-items:center;gap:8px;">
          <span class="card-title-icon">${icon('globe', 16)}</span>在线资料 ${statusBadge}
        </h3>
        <div class="card-actions" style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
          <button class="btn btn-primary btn-sm" type="button" id="ov-ol-btn-lookup" ${ol.status === 'loading' || hashLoading ? 'disabled' : ''}>
            ${ol.status === 'loading' ? `<span class="spinner" style="width:11px;height:11px;border-color:rgba(255,255,255,.4);border-top-color:#fff;"></span>` : icon('globe', 13)}${card ? '刷新' : '查询'}
          </button>
          ${card && card.web_url ? `<button class="btn btn-outline btn-sm" type="button" id="ov-ol-btn-web">${icon('external-link', 12)}网页</button>` : ''}
          <button class="btn btn-secondary btn-sm ${item._ovOlSearchOpen ? 'btn-compare-active' : ''}" type="button" id="ov-ol-btn-toggle-search">${icon('search', 12)}搜索绑定</button>
          <button class="btn btn-ghost btn-sm btn-icon" type="button" id="ov-ol-btn-more" title="更多操作" aria-label="在线资料更多操作">${icon('more', 16)}</button>
        </div>
      </div>
      <div class="ov-ol-body">${bodyHtml}</div>
      ${item._ovOlSearchOpen ? `<div class="ov-ol-inline-search" id="ov-ol-inline-search">${inlineSearchHtml(item)}</div>` : ''}
    </div>
  `;

  const doLookup = () => {
    if (item.hashes.autov3 || item.hashes.sha256) ctx.runOnlineLookup(item, true);
    else ctx.ensureHashAndLookup(item, true);
  };
  hostEl.querySelector('#ov-ol-btn-lookup')?.addEventListener('click', doLookup);
  hostEl.querySelector('#ov-ol-btn-retry')?.addEventListener('click', doLookup);
  hostEl.querySelector('#ov-ol-btn-netcfg')?.addEventListener('click', () => ctx.openSettings('network'));
  hostEl.querySelector('#ov-ol-btn-web')?.addEventListener('click', () => {
    if (card && card.web_url) ctx.openExternal('web', card.web_url).catch(e => toast(e.message, 'error'));
  });
  hostEl.querySelector('#ov-ol-btn-toggle-search')?.addEventListener('click', () => {
    item._ovOlSearchOpen = !item._ovOlSearchOpen;
    renderOverviewOnlineBlock(hostEl, item, ctx);
    if (item._ovOlSearchOpen) {
      const inp = hostEl.querySelector('#ol-search-input');
      if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (_) {} }
    }
  });

  hostEl.querySelector('#ov-ol-btn-more')?.addEventListener('click', (ev) => {
    const menuItems = [
      { label: '重算本地哈希', icon: 'hash', onClick: () => ctx.ensureHash(item, true) },
      autov3Full ? { label: '复制 AutoV3 哈希', icon: 'copy', onClick: () => copyText(autov3Full, false, 'AutoV3 哈希') } : null,
      { label: '哈希反查其它模型…', icon: 'search', onClick: () => openHashLookupModal(item, ctx) },
      card ? { label: '查看在线原始 JSON', icon: 'code', onClick: () => openCardJsonModal(card) } : null,
      isBound ? { separator: true } : null,
      isBound ? { label: '解除手动关联', icon: 'trash', danger: true, onClick: () => doUnbind(item, ctx) } : null,
    ].filter(Boolean);
    openDropdownMenu(ev.currentTarget, menuItems, { align: 'right' });
  });

  hostEl.querySelector('#ov-copy-autov3')?.addEventListener('click', () => copyText(autov3Full, false, 'AutoV3 哈希'));
  hostEl.querySelector('#ov-copy-sha')?.addEventListener('click', () => copyText(shaFull, false, 'SHA-256'));
  hostEl.querySelector('#ov-ol-copy-tw')?.addEventListener('click', () => {
    if (twList.length) copyText(twList.join(', '), false, '官方触发词');
  });
  hostEl.querySelectorAll('[data-copy-tw]').forEach(el => {
    el.addEventListener('click', () => copyText(el.getAttribute('data-copy-tw'), false, '触发词'));
  });
  hostEl.querySelectorAll('[data-copy-civ-tag]').forEach(el => {
    el.addEventListener('click', () => copyText(el.getAttribute('data-copy-civ-tag'), false, '标签'));
  });

  if (item._ovOlSearchOpen) {
    bindInlineSearchEvents(hostEl, item, ctx);
  }

  if (restoreFocus) {
    const nextEl = hostEl.querySelector(`#${CSS.escape(restoreFocus.id)}`);
    if (nextEl) {
      try {
        nextEl.focus({ preventScroll: true });
        if (restoreFocus.start !== null && typeof nextEl.setSelectionRange === 'function') {
          nextEl.setSelectionRange(restoreFocus.start, restoreFocus.end);
        }
      } catch (_) {}
    }
  }
}

function refreshOnlineBlockIfAlive(item, ctx) {
  if (state.activePath === item.path && state.activeTab === 'overview') {
    const host = document.getElementById('ov-online-host');
    if (host && host.isConnected) renderOverviewOnlineBlock(host, item, ctx);
    if (ctx && typeof ctx.refreshOverviewMedia === 'function') ctx.refreshOverviewMedia(item);
  }
}

async function doUnbind(item, ctx) {
  const ok = await confirmDialog({
    title: '解除手动关联？',
    message: '解除后将恢复按文件哈希自动匹配 CivitAI。',
    confirmText: '解除关联',
    cancelText: '取消',
  });
  if (!ok) return;
  try {
    await api('online/unbind', { path: item.path, sha256: item.hashes.sha256 || '' });
    item.online = { status: 'idle', card: null, fromCache: false, stale: false, bound: false, error: '', msg: '' };
    item.info.cached_online = null;
    item._onlineImgIdx = 0;
    item._nsfwRevealed = false;
    item._ovMediaTouched = false;
    toast('已解除手动关联', 'success');
    refreshOnlineBlockIfAlive(item, ctx);
    if (item.hashes.sha256 || item.hashes.autov3) await ctx.runOnlineLookup(item, true);
  } catch (e) {
    toast(`解除失败：${e.message}`, 'error');
  }
}

function openCardJsonModal(card) {
  const text = JSON.stringify(card, null, 2);
  openModal({
    title: '在线模型数据 JSON',
    size: 'lg',
    bodyHTML: `<div class="code-block" style="max-height:60vh;white-space:pre;">${highlightJson(text)}</div>`,
    footerHTML: `<button class="btn btn-secondary" type="button" id="j-copy">${icon('copy', 13)}复制 JSON</button><button class="btn btn-primary" type="button" id="j-close">关闭</button>`,
    onMount: (r, close) => {
      r.querySelector('#j-copy').addEventListener('click', () => copyText(text, false, 'JSON'));
      r.querySelector('#j-close').addEventListener('click', () => close());
    },
  });
}

export async function saveOnlineCover(item, url) {
  if (!url) return false;
  try {
    const res = await api('companions/download-cover', { path: item.info.path, image_url: url });
    if (res.ok === false) throw new Error(res.error || '保存失败');
    if (res.companions && item.info) item.info = { ...item.info, companions: res.companions || item.info.companions };
    toast('封面已保存到模型目录', 'success', 3200, res.saved_path);
    return true;
  } catch (e) {
    toast(`保存封面失败：${e.message}`, 'error');
    return false;
  }
}

// ============================ 哈希 / 底模反查弹窗 ============================

export function openHashLookupModal(item, ctx, initialQuery = '') {
  openModal({
    title: '底模 / 任意哈希反查',
    size: 'lg',
    bodyHTML: `
      <div class="flex wrap gap-8" style="align-items:center;">
        <input type="text" id="hash-lookup-input" class="input input-sm mono grow" style="min-width:220px;" placeholder="粘贴哈希（SHA-256 / AutoV3 / AutoV2）" value="${escapeAttr(initialQuery || (item && item._hashLookupQuery) || '')}">
        <button class="btn btn-primary btn-sm" type="button" id="btn-hash-lookup">反查</button>
      </div>
      <div id="hash-lookup-result" class="mt-8"></div>
    `,
    footerHTML: `<button class="btn btn-secondary" type="button" id="hl-close">关闭</button>`,
    onMount: (root, close) => {
      root.querySelector('#hl-close').addEventListener('click', () => close());
      const hashLookupBtn = root.querySelector('#btn-hash-lookup');
      const hashLookupInput = root.querySelector('#hash-lookup-input');
      const doHashLookup = async () => {
        const h = hashLookupInput.value.trim().replace(/^0x/i, '');
        if (!/^[0-9a-fA-F]{10,64}$/.test(h)) { toast('请输入有效的十六进制哈希（AutoV2 10位、AutoV3 12位或 SHA-256 64位）', 'warn'); return; }
        if (item) item._hashLookupQuery = h;
        const box = root.querySelector('#hash-lookup-result');
        box.innerHTML = `<div class="flex gap-8 small muted" style="margin-top:8px;"><span class="spinner"></span>查询中…</div>`;
        try {
          const res = await api('online/hash-info', { hash: h });
          if (!res.ok || !res.info) {
            box.innerHTML = `<div class="tiny" style="color:var(--orange-text);margin-top:8px;">${escapeHtml(res.error || '未在 CivitAI 找到该哈希对应的模型')}</div>`;
            return;
          }
          const inf = res.info;
          box.innerHTML = `
            <div class="flex wrap gap-12" style="background:var(--bg-fill);border-radius:10px;padding:12px 14px;align-items:center;margin-top:8px;">
              <div class="grow">
                <div class="bold">${escapeHtml(inf.model_name || '未知模型')} ${inf.version_name ? `<span class="muted small">· ${escapeHtml(inf.version_name)}</span>` : ''}</div>
                <div class="tiny muted" style="margin-top:4px;">底模：<span class="badge badge-blue">${escapeHtml(inf.base_model || '未知')}</span>${inf.model_type ? ` <span class="badge badge-mint">${escapeHtml(inf.model_type)}</span>` : ''}</div>
              </div>
              ${(item && inf.model_id) ? `<button class="btn btn-secondary btn-sm" type="button" id="btn-hash-bind-card">${icon('check', 12)}关联到当前模型</button>` : ''}
              ${inf.web_url ? `<button class="btn btn-outline btn-sm" type="button" id="btn-open-hash-model">${icon('external-link', 12)}打开模型页</button>` : ''}
            </div>
          `;
          box.querySelector('#btn-open-hash-model')?.addEventListener('click', () => {
            ctx.openExternal('web', inf.web_url).catch(e => toast(e.message, 'error'));
          });
          box.querySelector('#btn-hash-bind-card')?.addEventListener('click', () => {
            close();
            bindToCurrentModel(item, ctx, {
              model_id: inf.model_id,
              version_id: inf.version_id,
              btn: null,
            });
          });
        } catch (e) {
          box.innerHTML = `<div class="tiny" style="color:var(--red);margin-top:6px;">反查失败：${escapeHtml(e.message)}</div>`;
        }
      };
      hashLookupBtn?.addEventListener('click', doHashLookup);
      hashLookupInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doHashLookup(); });
      setTimeout(() => { if (hashLookupInput && hashLookupInput.isConnected) hashLookupInput.focus(); }, 40);
    },
  });
}

// 在线资料查到后，后台用最新的本地缓存卡片重新做一次本地结构识别（生态细分如 Illustrious 立即生效）
let _analysisRefreshSeq = 0;
export async function refreshAnalysisWithOnlineCard(item, ctx) {
  if (!item || !item.info || !item.path) return;
  const seq = ++_analysisRefreshSeq;
  try {
    const fresh = await api('files/inspect', { path: item.path });
    if (seq !== _analysisRefreshSeq) return;
    if (fresh && fresh.analysis && item.info) {
      item.info = { ...item.info, analysis: { ...item.info.analysis, ...fresh.analysis }, cached_online: item.info.cached_online || fresh.cached_online };
      if (ctx && typeof ctx.renderQueueList === 'function') ctx.renderQueueList();
      if (state.activePath === item.path) {
        const ae = document.activeElement;
        const typing = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA');
        if (!typing && (state.activeTab === 'overview' || state.activeTab === 'training' || state.activeTab === 'weights')) {
          if (ctx && typeof ctx.renderActiveView === 'function') ctx.renderActiveView();
        }
      }
    }
  } catch (_) {}
}

// ============================ 手动搜索 / 粘贴链接绑定 ============================

function cleanStemForSearch(stem) {
  let s = String(stem || '').trim();
  if (!s) return '';
  s = s.replace(/[_\-\s]*(?:epoch|ep|step|s)[-_ ]?\d+(?=$|[._\-])/ig, ' ');
  s = s.replace(/[_\-]\d{4,6}$/g, ' ');
  s = s.replace(/[_\-\s]*[vV]\d+(?:\.\d+)*$/g, ' ');
  s = s.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || String(stem || '').trim();
}

function inlineSearchHtml(item) {
  const stem = item.info.stem || '';
  const cleanQ = cleanStemForSearch(stem);
  const metaTitle = String((item.info.raw_metadata || {})['modelspec.title'] || '').trim();
  const defaultQ = (item._olSearchQuery !== undefined && item._olSearchQuery !== null) ? item._olSearchQuery : (cleanQ || stem);

  const quicks = [];
  if (cleanQ && cleanQ !== defaultQ) quicks.push(cleanQ);
  if (metaTitle && metaTitle !== defaultQ && metaTitle !== cleanQ) quicks.push(metaTitle);

  return `
    <div class="ov-ol-search-grid">
      <div class="flex gap-6" style="flex-wrap:nowrap;">
        <input type="text" id="ol-search-input" class="input input-sm grow" placeholder="关键词搜索 CivitAI" value="${escapeAttr(defaultQ)}" autocomplete="off">
        <button class="btn btn-primary btn-sm" type="button" id="ol-search-btn" style="flex:none;">搜索</button>
      </div>
      <div class="flex gap-6" style="flex-wrap:nowrap;">
        <input type="text" id="ol-ref-input" class="input input-sm mono grow" placeholder="CivitAI 链接或模型 ID" value="${escapeAttr(item._olRefValue || '')}" autocomplete="off">
        <button class="btn btn-secondary btn-sm" type="button" id="ol-ref-btn" style="flex:none;">关联</button>
      </div>
    </div>
    ${quicks.length ? `<div class="flex wrap gap-6 mt-8" style="margin-top:8px;">${quicks.map(q => `<button type="button" class="tag-pill" data-quick-val="${escapeAttr(q)}" style="font-size:11px;padding:2px 9px;" title="点击立即搜索">${escapeHtml(q.length > 24 ? q.slice(0, 24) + '…' : q)}</button>`).join('')}</div>` : ''}
    <div id="ol-search-results" class="mt-8"></div>
  `;
}

function renderSearchResultsHtml(itemsArr, errMsg, sourceLabel, searching) {
  if (searching) {
    return `<div class="flex items-center gap-8 small muted" style="padding:10px 2px;"><span class="spinner"></span>正在搜索…</div>`;
  }
  if (errMsg) {
    return `<div class="small" style="color:var(--orange-text);padding:8px 2px;" title="${escapeAttr(errMsg)}">搜索失败：${escapeHtml(String(errMsg).slice(0, 120))}</div>`;
  }
  if (!itemsArr) return '';
  if (!itemsArr.length) {
    return `<div class="small muted" style="padding:8px 2px;">未找到相关模型，可缩短关键词或直接粘贴链接</div>`;
  }
  const blurOn = state.config.nsfwBlur !== false;
  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:8px;">
      ${itemsArr.map((it, idx) => {
        const nsfwThumb = blurOn && !!it.nsfw;
        const thumbSrc = it.thumb_url && !it.is_video ? onlineImageUrl(it.thumb_url, 150) : '';
        return `
          <div class="ov-ol-cand-card">
            <div class="ov-ol-cand-thumb">
              ${thumbSrc
                ? `<img src="${escapeAttr(thumbSrc)}" alt="" loading="lazy" style="${nsfwThumb ? 'filter:blur(12px);transform:scale(1.2);' : ''}" onerror="this.style.display='none'">`
                : `<span class="tiny tertiary">${it.is_video ? '视频' : '无预览'}</span>`}
            </div>
            <div class="ov-ol-cand-info">
              <div class="bold small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeAttr(it.model_name + (it.version_name ? ' · ' + it.version_name : ''))}">${escapeHtml(it.model_name)}</div>
              <div class="tiny tertiary" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(it.version_name || '最新')}</div>
              <div class="flex gap-6 wrap" style="gap:4px;align-items:center;">
                ${it.base_model ? `<span class="badge badge-blue" style="font-size:10px;padding:1px 6px;">${escapeHtml(it.base_model)}</span>` : ''}
              </div>
              <div class="flex gap-6" style="margin-top:auto;padding-top:4px;">
                <button class="btn btn-primary btn-sm" type="button" data-bind-idx="${idx}" style="font-size:11px;padding:3px 10px;">关联</button>
                <button class="btn btn-ghost btn-sm" type="button" data-web-idx="${idx}" style="font-size:11px;padding:3px 8px;">网页</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function refreshSearchBox(scopeEl, item, ctx) {
  const box = scopeEl && scopeEl.querySelector('#ol-search-results');
  if (!box) return;
  box.innerHTML = renderSearchResultsHtml(item._olSearchResults, item._olSearchError, item._olSearchSource, !!item._olSearching);
  box.querySelectorAll('[data-bind-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-bind-idx'), 10);
      const it = item._olSearchResults && item._olSearchResults[idx];
      if (!it) return;
      bindToCurrentModel(item, ctx, { model_id: it.model_id, version_id: it.version_id, btn });
    });
  });
  box.querySelectorAll('[data-web-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-web-idx'), 10);
      const it = item._olSearchResults && item._olSearchResults[idx];
      if (it && it.web_url) ctx.openExternal('web', it.web_url).catch(e => toast(e.message, 'error'));
    });
  });
}

function refreshLiveSearchBox(item, ctx, fallbackEl) {
  if (state.activePath === item.path && state.activeTab === 'overview') {
    const liveHost = document.getElementById('ov-online-host');
    if (liveHost && liveHost.isConnected) {
      refreshSearchBox(liveHost, item, ctx);
      return;
    }
  }
  if (fallbackEl && fallbackEl.isConnected) refreshSearchBox(fallbackEl, item, ctx);
}

async function runModelSearch(manualEl, item, ctx, qOverride) {
  const liveInput = (state.activePath === item.path && document.getElementById('ol-search-input')) || (manualEl && manualEl.querySelector('#ol-search-input'));
  const q = (qOverride !== undefined ? qOverride : (liveInput ? liveInput.value : '')).trim();
  if (!q) { toast('请输入搜索关键词', 'warn'); return; }
  if (liveInput) liveInput.value = q;
  const seq = (item._olSearchSeq = (item._olSearchSeq || 0) + 1);
  item._olSearchQuery = q;
  item._olSearching = true;
  item._olSearchError = '';
  refreshLiveSearchBox(item, ctx, manualEl);
  try {
    const r = await api('online/search', { query: q, limit: 12 });
    if (seq !== item._olSearchSeq) return;
    item._olSearching = false;
    if (r && r.ok) {
      item._olSearchResults = r.items || [];
      item._olSearchSource = r.source_label || '';
      item._olSearchError = '';
    } else {
      item._olSearchError = (r && r.error) || '搜索失败';
    }
  } catch (e) {
    if (seq !== item._olSearchSeq) return;
    item._olSearching = false;
    item._olSearchError = e.message || String(e);
  }
  refreshLiveSearchBox(item, ctx, manualEl);
}

async function bindToCurrentModel(item, ctx, { model_id, version_id, ref, btn }) {
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>`; }
  try {
    const r = await api('online/bind', {
      path: item.path,
      model_id: model_id || undefined,
      version_id: version_id || undefined,
      ref: ref || '',
      sha256: item.hashes.sha256 || '',
    });
    if (r && r.ok && r.card) {
      item.online = {
        status: 'done',
        card: r.card,
        fromCache: false,
        stale: false,
        bound: true,
        networkError: false,
        error: '',
        attempts: [],
        msg: '',
        lastSha256: item.hashes.sha256 || '',
        lastAutov3: item.hashes.autov3 || '',
      };
      if (item.info) item.info.cached_online = r.card;
      item._onlineImgIdx = 0;
      item._nsfwRevealed = false;
      item._ovMediaTouched = false;
      item._ovOlSearchOpen = false;
      toast(`已关联「${r.card.model_name}」`, 'success');
      refreshOnlineBlockIfAlive(item, ctx);
      refreshAnalysisWithOnlineCard(item, ctx);
    } else {
      toast((r && r.error) || '获取模型详情失败', 'error');
      if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
    }
  } catch (e) {
    toast(`关联失败：${e.message}`, 'error');
    if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
  }
}

function bindInlineSearchEvents(hostEl, item, ctx) {
  const searchBtn = hostEl.querySelector('#ol-search-btn');
  const searchInput = hostEl.querySelector('#ol-search-input');
  const doSearch = () => runModelSearch(hostEl, item, ctx);
  searchBtn?.addEventListener('click', doSearch);
  searchInput?.addEventListener('input', () => { item._olSearchQuery = searchInput.value; });
  searchInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

  hostEl.querySelectorAll('[data-quick-val]').forEach(chip => {
    chip.addEventListener('click', () => {
      const q = (chip.getAttribute('data-quick-val') || '').trim();
      if (q) runModelSearch(hostEl, item, ctx, q);
    });
  });

  const refBtn = hostEl.querySelector('#ol-ref-btn');
  const refInput = hostEl.querySelector('#ol-ref-input');
  const doRef = () => {
    const refVal = refInput ? refInput.value.trim() : '';
    item._olRefValue = refVal;
    if (!refVal) { toast('请粘贴 CivitAI 链接或模型 ID', 'warn'); return; }
    bindToCurrentModel(item, ctx, { ref: refVal, btn: refBtn });
  };
  refBtn?.addEventListener('click', doRef);
  refInput?.addEventListener('input', () => { item._olRefValue = refInput.value; });
  refInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doRef(); } });

  if (item._olSearchResults || item._olSearchError || item._olSearching) {
    refreshSearchBox(hostEl, item, ctx);
  }
}
