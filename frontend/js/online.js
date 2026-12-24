// 在线资料模块：紧凑嵌入概览的在线卡片、内联搜索绑定、哈希反查弹窗与封面保存

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, copyText, formatNum, highlightJson, confirmDialog, openDropdownMenu } from './ui.js';
import { api, onlineImageUrl } from './api.js';
import { state } from './state.js';

export function renderOnlineView(container, item, ctx) {
  renderOverviewOnlineBlock(container, item, ctx);
}

// 概览下半部分的紧凑在线资料块
function isMeaningfulText(s) {
  const t = String(s || '').trim();
  return !!t && !/^(none|null|nil|undefined)$/i.test(t);
}

function hasMetric(v) {
  return v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
}

// 原文无损富文本排版：不删一字内容，仅按段落 / 列表 / 小标题 / URL 组织安全 HTML
function formatInlineRich(rawLine) {
  const text = String(rawLine || '');
  const urlRe = /https?:\/\/[^\s<>"'）】]+/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = urlRe.exec(text)) !== null) {
    out += escapeHtml(text.slice(last, m.index));
    let u = m[0];
    let trail = '';
    const tMatch = u.match(/[.,;:!?，。；：！？]+$/);
    if (tMatch) {
      trail = tMatch[0];
      u = u.slice(0, u.length - trail.length);
    }
    if (u) {
      const ea = escapeAttr(u);
      out += `<a href="${ea}" class="desc-link" data-ext-url="${ea}" target="_blank" rel="noopener noreferrer">${escapeHtml(u)}</a>`;
    }
    if (trail) out += escapeHtml(trail);
    last = m.index + m[0].length;
  }
  out += escapeHtml(text.slice(last));
  return out;
}

function isDescSubhead(line) {
  const t = line.trim();
  if (!t || t.length > 32) return false;
  if (/https?:\/\//i.test(t)) return false;
  if (/^【[^】]{1,28}】$/.test(t)) return true;
  if (/^【[^】]{1,20}】/.test(t) && t.length <= 26) return true;
  if (/^(?:v|ver(?:sion)?\.?|epoch|ep)\s*[\d.]+/i.test(t) && t.length <= 30 && !/[。，,；;]$/.test(t)) return true;
  if (/[：:]$/.test(t) && t.replace(/[：:]\s*$/, '').length <= 22 && !/[。，,；;]/.test(t)) return true;
  if (t.length <= 14 && !/[。，,；;！？!?]/.test(t) && t.split(/\s+/).length <= 6) return true;
  return false;
}

export function formatDescriptionRich(rawText) {
  const clean = String(rawText || '').trim();
  if (!isMeaningfulText(clean)) return '';
  const lines = clean.split(/\r?\n/);
  const blocks = [];
  let curList = null;
  let para = [];

  const closeList = () => {
    if (curList) {
      blocks.push(`</${curList}>`);
      curList = null;
    }
  };
  const flushPara = () => {
    if (para.length) {
      blocks.push(`<p>${para.map(formatInlineRich).join('<br>')}</p>`);
      para = [];
    }
  };

  for (const rawLine of lines) {
    const line = String(rawLine || '');
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      closeList();
      continue;
    }
    if (/^(none|null|nil)$/i.test(trimmed)) continue;
    if (/^[-=_]{3,}$/.test(trimmed)) {
      flushPara();
      closeList();
      blocks.push('<div class="desc-hr" role="separator"></div>');
      continue;
    }
    const ulMatch = line.match(/^\s*[-*•·]\s+(.*)$/);
    const olMatch = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (ulMatch) {
      flushPara();
      if (curList !== 'ul') { closeList(); blocks.push('<ul>'); curList = 'ul'; }
      blocks.push(`<li>${formatInlineRich(ulMatch[1])}</li>`);
      continue;
    }
    if (olMatch) {
      flushPara();
      if (curList !== 'ol') { closeList(); blocks.push('<ol>'); curList = 'ol'; }
      blocks.push(`<li>${formatInlineRich(olMatch[2])}</li>`);
      continue;
    }
    if (isDescSubhead(trimmed)) {
      flushPara();
      closeList();
      blocks.push(`<div class="desc-subhead">${formatInlineRich(trimmed)}</div>`);
      continue;
    }
    closeList();
    para.push(line);
  }
  flushPara();
  closeList();
  return blocks.join('');
}

function buildPermissionBadges(perm) {
  if (!perm || typeof perm !== 'object') return [];
  const out = [];
  const seen = new Set();
  const push = (text, cls) => {
    if (!text || seen.has(text)) return;
    seen.add(text);
    out.push({ text, cls });
  };

  if (Array.isArray(perm.allow_commercial)) {
    const list = perm.allow_commercial.map(x => String(x || '').trim()).filter(Boolean);
    if (!list.length || list.some(x => x === 'None')) {
      if (!list.some(x => ['Sell', 'SellMerge'].includes(x))) push('不可商用', 'badge-apricot');
    }
    if (list.includes('Sell')) push('允许商用', 'badge-green');
    if (list.includes('SellMerge')) push('允许合并商用', 'badge-green');
    if (list.includes('Rent') || list.includes('RentCivit')) push('允许租用商用', 'badge-blue');
    if (list.includes('Image')) push('仅限生成图商用', 'badge-blue');
    const known = new Set(['Sell', 'SellMerge', 'Rent', 'RentCivit', 'Image', 'None']);
    for (const x of list) {
      if (!known.has(x) && x.length <= 16) push(x, 'badge-gray');
    }
  }

  if (typeof perm.allow_derivatives === 'boolean') {
    push(perm.allow_derivatives ? '允许衍生融合' : '禁止衍生融合', 'badge-gray');
  }
  if (typeof perm.allow_no_credit === 'boolean') {
    push(perm.allow_no_credit ? '免署名' : '需署名', 'badge-gray');
  }
  return out;
}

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

  // 外链点击统一拦截交系统浏览器（事件委托只绑一次，局部重绘不丢绑定）
  if (hostEl.dataset.extLinkBound !== '1') {
    hostEl.dataset.extLinkBound = '1';
    hostEl.addEventListener('click', (e) => {
      const link = e.target.closest('a.desc-link[data-ext-url]');
      if (!link || !hostEl.contains(link)) return;
      e.preventDefault();
      e.stopPropagation();
      const url = link.getAttribute('data-ext-url');
      if (url && ctx && typeof ctx.openExternal === 'function') {
        ctx.openExternal('web', url).catch(err => toast(err.message, 'error'));
      }
    });
  }

  const info = item.info;
  const a = info.analysis || {};
  const ol = item.online || { status: 'idle' };
  const card = ol.card || (ol.status === 'idle' ? info.cached_online : null) || null;
  if (!ol.card && info.cached_online && ol.status === 'idle' && card) {
    card._fromInitialCache = true;
  }

  const isBound = !!(card && (ol.bound || card._manual_bound));
  const fromCache = !!(card && (ol.fromCache || card._fromInitialCache));

  let statusBadge = '<span class="badge badge-gray">未查询</span>';
  if (ol.status === 'loading') {
    statusBadge = '<span class="badge badge-blue badge-loading"><span class="spinner spinner-xs"></span>查询中</span>';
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

  const localBaseLow = String(a.base_family || '').trim().toLowerCase();
  const localTbLow = String(a.train_base || '').trim().toLowerCase();
  const localNetLow = String(a.network_type || '').trim().toLowerCase();
  const localCatLow = String(a.category || '').trim().toLowerCase();

  let bodyHtml = '';
  if (!card) {
    if (ol.status === 'loading') {
      bodyHtml = `<div class="ov-ol-status-line"><span class="spinner spinner-sm"></span><span class="small muted">正在按哈希查询在线资料…</span></div>`;
    } else if (ol.error || item.online.not_found) {
      if (item.online.not_found && !ol.networkError) {
        bodyHtml = `<div class="ov-ol-status-line"><span class="small muted">未收录当前文件哈希</span><button class="btn btn-ghost btn-xs" type="button" id="ov-ol-btn-retry">重试</button></div>`;
      } else {
        const fullErr = String(ol.error || '网络异常');
        const errShort = ol.networkError ? '网络异常，请检查代理或网络设置' : fullErr.slice(0, 48);
        bodyHtml = `
          <div class="ov-ol-status-line ov-ol-err-line">
            <span class="small text-warn text-ellipsis" title="${escapeAttr(fullErr)}">${escapeHtml(errShort)}</span>
            <button class="btn btn-ghost btn-xs" type="button" id="ov-ol-btn-retry">重试</button>
            ${ol.networkError ? `<button class="btn btn-ghost btn-xs" type="button" id="ov-ol-btn-netcfg">网络设置</button>` : ''}
          </div>
        `;
      }
    } else {
      bodyHtml = `<div class="ov-ol-status-line"><span class="small muted">${item.online.not_found ? '未收录当前文件哈希' : '尚未在线查询，可按哈希自动匹配或搜索关联'}</span></div>`;
    }
  } else {
    const stats = (card && card.stats) || {};
    const twList = (card && Array.isArray(card.trained_words)) ? card.trained_words.filter(isMeaningfulText) : [];
    const civTagsRaw = (card && Array.isArray(card.tags)) ? card.tags.map(t => String(t || '').trim()).filter(isMeaningfulText) : [];
    const sameBadgeSet = new Set([localCatLow, localBaseLow, localTbLow, localNetLow, String(card.base_model || '').trim().toLowerCase(), String(card.model_type || '').trim().toLowerCase()].filter(Boolean));
    const civTags = civTagsRaw.filter(t => !sameBadgeSet.has(t.toLowerCase())).slice(0, 10);

    const bmText = String(card.base_model || '').trim();
    const bmLow = bmText.toLowerCase();
    const showOlBase = !!bmText && bmLow !== localBaseLow && bmLow !== localTbLow;
    const mtText = String(card.model_type || '').trim();
    const mtLow = mtText.toLowerCase();
    const showOlType = !!mtText && mtLow !== localNetLow && !(localNetLow && mtLow.includes(localNetLow));

    // 作者与元信息（只拼接实际存在的项，杜绝孤立分隔点与 - / — 空横杠）
    const metaPieces = [];
    if (isMeaningfulText(card.author_name)) {
      const an = String(card.author_name).trim();
      const avInner = `<span class="ov-author-av-wrap">${icon('user', 13)}<img class="ov-author-av-img" src="${escapeAttr(onlineImageUrl(card.author_avatar, 64))}" alt="" loading="lazy" onerror="this.classList.add('is-broken')"></span>`;
      if (card.author_url) {
        metaPieces.push(`<button type="button" class="ov-ol-author ov-ol-author-btn" id="ov-ol-btn-author" title="打开作者主页：${escapeAttr(card.author_url)}">${avInner}<span class="ov-author-name text-ellipsis">${escapeHtml(an)}</span>${icon('arrow-up-right', 13)}</button>`);
      } else {
        metaPieces.push(`<span class="ov-ol-author" title="作者：${escapeAttr(an)}">${avInner}<span class="ov-author-name">${escapeHtml(an)}</span></span>`);
      }
    }

    const verDate = card.published_at ? String(card.published_at).slice(0, 10) : '';
    const modelDate = card.model_published_at ? String(card.model_published_at).slice(0, 10) : '';
    if (verDate) {
      metaPieces.push(`<span class="ov-ol-meta-item tiny tertiary" title="CivitAI 该版本发布日期">版本发布 ${escapeHtml(verDate)}</span>`);
    }
    if (modelDate && modelDate !== verDate) {
      metaPieces.push(`<span class="ov-ol-meta-item tiny tertiary" title="CivitAI 模型条目发布日期">模型发布 ${escapeHtml(modelDate)}</span>`);
    }

    const hotPieces = [];
    if (hasMetric(stats.download_count)) {
      hotPieces.push(`<span class="ov-ol-meta-item" title="下载量 ${Number(stats.download_count).toLocaleString('zh-CN')}"><em>下载</em> <b class="mono tabular">${formatNum(stats.download_count)}</b></span>`);
    }
    if (hasMetric(stats.likes)) {
      hotPieces.push(`<span class="ov-ol-meta-item" title="点赞数 ${Number(stats.likes).toLocaleString('zh-CN')}"><em>喜欢</em> <b class="mono tabular">${formatNum(stats.likes)}</b></span>`);
    }
    if (hasMetric(stats.rating) && hasMetric(stats.rating_count) && Number(stats.rating_count) > 0) {
      hotPieces.push(`<span class="ov-ol-meta-item ov-ol-rating" title="评分 ${Number(stats.rating).toFixed(1)} 分（${Number(stats.rating_count).toLocaleString('zh-CN')} 人评分）"><b class="mono tabular">${Number(stats.rating).toFixed(1)}</b> <span class="rating-star">★</span> <span class="tiny tertiary">(${formatNum(Number(stats.rating_count))} 人)</span></span>`);
    }
    if (hasMetric(stats.collected_count)) {
      hotPieces.push(`<span class="ov-ol-meta-item" title="收藏数 ${Number(stats.collected_count).toLocaleString('zh-CN')}"><em>收藏</em> <b class="mono tabular">${formatNum(stats.collected_count)}</b></span>`);
    }
    const line2Html = metaPieces.concat(hotPieces.length ? [`<span class="ov-ol-hot-group">${hotPieces.join('<span class="ov-ol-dot" aria-hidden="true">·</span>')}</span>`] : [])
      .join('<span class="ov-ol-dot" aria-hidden="true">·</span>');

    const permBadges = buildPermissionBadges(card.permissions);

    bodyHtml = `
      <div class="ov-ol-compact">
        <div class="ov-ol-line1">
          <span class="ov-ol-name" title="${escapeAttr((card.model_name || info.stem) + (card.version_name ? ' · ' + card.version_name : ''))}">${escapeHtml(card.model_name || info.stem)}</span>
          ${card.version_name ? `<span class="ov-ol-ver" title="版本：${escapeAttr(card.version_name)}">${escapeHtml(card.version_name)}</span>` : ''}
          ${showOlBase ? `<span class="badge badge-blue">${escapeHtml(bmText)}</span>` : ''}
          ${showOlType ? `<span class="badge badge-gray">${escapeHtml(mtText)}</span>` : ''}
        </div>
        ${line2Html ? `<div class="ov-ol-line2">${line2Html}</div>` : ''}
        ${permBadges.length ? `<div class="ov-ol-perm-row" aria-label="权限与使用许可">${permBadges.map(b => `<span class="badge ${b.cls}">${escapeHtml(b.text)}</span>`).join('')}</div>` : ''}
        <div class="ov-ol-tw-row">
          <span class="ov-ol-mini-label">官方触发词</span>
          ${twList.length ? `
            <div class="ov-ol-tw-pills">
              ${twList.map(w => `<button type="button" class="tag-pill" data-copy-tw="${escapeAttr(w)}" title="点击复制触发词">${escapeHtml(w)}</button>`).join('')}
              <button type="button" class="btn btn-ghost btn-xs ov-ol-copy-all" id="ov-ol-copy-tw" title="复制全部官方触发词">${icon('copy', 13)}复制全部</button>
            </div>
          ` : `<span class="tiny tertiary">未填写官方触发词</span>`}
        </div>
        ${civTags.length ? `
          <div class="ov-ol-tags-row">
            <span class="ov-ol-mini-label">分类标签</span>
            <div class="ov-ol-tag-pills">${civTags.map(t => `<span class="badge badge-gray tag-copy-badge" data-copy-civ-tag="${escapeAttr(t)}" title="点击复制标签">${escapeHtml(t)}</span>`).join('')}</div>
          </div>
        ` : ''}
      </div>
    `;
  }

  const descClean = card && isMeaningfulText(card.description) ? String(card.description).trim() : '';
  const descRich = descClean ? formatDescriptionRich(descClean) : '';
  // 默认全文展开；仅当用户手动点过「收起」时 item._ovDescOpen === false
  const descOpen = item._ovDescOpen !== false;
  const descBlockHtml = descRich ? `
    <div class="ov-desc-block ${descOpen ? 'is-open' : ''}" id="ov-desc-block">
      <div class="ov-desc-head">
        <span class="ov-desc-title">作者介绍</span>
        <button type="button" class="btn btn-ghost btn-xs ov-desc-toggle" id="ov-desc-toggle" aria-expanded="${descOpen}"><span class="ov-desc-toggle-txt">${descOpen ? '收起' : '展开全文'}</span>${icon(descOpen ? 'chevron-up' : 'chevron-down', 13)}</button>
      </div>
      <div class="ov-desc-body ${descOpen ? '' : 'is-clamped'} selectable" id="ov-desc-body">
        <div class="ov-desc-rich">${descRich}</div>
        <div class="ov-desc-fade" aria-hidden="true"></div>
      </div>
    </div>
  ` : '';

  hostEl.innerHTML = `
    <div class="ov-online-embedded">
      <div class="ov-ol-sec-head">
        <div class="ov-ol-sec-title">
          <span class="ov-sec-icon">${icon('globe', 15)}</span>
          <h3 class="ov-section-title">在线资料</h3>
          ${statusBadge}
        </div>
        <div class="card-actions ov-ol-actions">
          <button class="btn btn-primary btn-xs" type="button" id="ov-ol-btn-lookup" ${ol.status === 'loading' || hashLoading ? 'disabled' : ''}>
            ${ol.status === 'loading' ? `<span class="spinner spinner-xs"></span>` : icon('globe', 13)}${card ? '刷新' : '查询'}
          </button>
          ${card && card.web_url ? `<button class="btn btn-outline btn-xs" type="button" id="ov-ol-btn-web">${icon('external-link', 13)}网页</button>` : ''}
          <button class="btn btn-secondary btn-xs ${item._ovOlSearchOpen ? 'btn-compare-active' : ''}" type="button" id="ov-ol-btn-toggle-search">${icon('search', 13)}${card ? '搜索匹配' : '搜索绑定'}</button>
          <button class="btn btn-ghost btn-xs btn-icon" type="button" id="ov-ol-btn-more" title="更多操作" aria-label="在线资料更多操作">${icon('more', 15)}</button>
        </div>
      </div>
      <div class="ov-ol-body">${bodyHtml}</div>
      ${descBlockHtml}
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
  hostEl.querySelector('#ov-ol-btn-author')?.addEventListener('click', () => {
    if (card && card.author_url) ctx.openExternal('web', card.author_url).catch(e => toast(e.message, 'error'));
  });
  hostEl.querySelector('#ov-ol-btn-toggle-search')?.addEventListener('click', () => {
    item._ovOlSearchOpen = !item._ovOlSearchOpen;
    renderOverviewOnlineBlock(hostEl, item, ctx);
    if (item._ovOlSearchOpen) {
      const inp = hostEl.querySelector('#ol-search-input');
      if (inp) { inp.focus(); try { inp.setSelectionRange(inp.value.length, inp.value.length); } catch (_) {} }
    }
  });

  hostEl.querySelector('#ov-desc-toggle')?.addEventListener('click', () => {
    // 默认展开（undefined 视为 true），首次点击必须收起，不能因 !undefined 反而仍置 true
    item._ovDescOpen = !(item._ovDescOpen !== false);
    const open = !!item._ovDescOpen;
    const block = hostEl.querySelector('#ov-desc-block');
    const body = hostEl.querySelector('#ov-desc-body');
    const btn = hostEl.querySelector('#ov-desc-toggle');
    if (block) block.classList.toggle('is-open', open);
    if (body) body.classList.toggle('is-clamped', !open);
    if (btn) {
      btn.setAttribute('aria-expanded', open ? 'true' : 'false');
      btn.innerHTML = `<span class="ov-desc-toggle-txt">${open ? '收起' : '展开全文'}</span>${icon(open ? 'chevron-up' : 'chevron-down', 13)}`;
    }
  });

  hostEl.querySelector('#ov-ol-btn-more')?.addEventListener('click', (ev) => {
    const menuItems = [
      { label: '重算本地哈希', icon: 'hash', onClick: () => ctx.ensureHash(item, true) },
      autov3Full ? { label: '复制 AutoV3 哈希', icon: 'copy', onClick: () => copyText(autov3Full, false, 'AutoV3 哈希') } : null,
      shaFull ? { label: '复制 SHA-256 哈希', icon: 'copy', onClick: () => copyText(shaFull, false, 'SHA-256 哈希') } : null,
      { label: '哈希反查其它模型…', icon: 'search', onClick: () => openHashLookupModal(item, ctx) },
      card ? { label: '查看在线原始 JSON', icon: 'code', onClick: () => openCardJsonModal(card) } : null,
      isBound ? { separator: true } : null,
      isBound ? { label: '解除手动关联', icon: 'trash', danger: true, onClick: () => doUnbind(item, ctx) } : null,
    ].filter(Boolean);
    openDropdownMenu(ev.currentTarget, menuItems, { align: 'right' });
  });

  hostEl.querySelector('#ov-ol-copy-tw')?.addEventListener('click', () => {
    if (twListSafe(card).length) copyText(twListSafe(card).join(', '), false, '官方触发词');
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

function twListSafe(card) {
  return (card && Array.isArray(card.trained_words)) ? card.trained_words.filter(isMeaningfulText) : [];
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
    bodyHTML: `<div class="code-block code-block-scroll">${highlightJson(text)}</div>`,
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
      <div class="pref-desc hl-input-desc">支持 SHA-256（64 位）、AutoV3（12 位）或 AutoV2（10 位）哈希，粘贴后回车反查</div>
      <div class="flex items-center gap-8 flex-nowrap">
        <input type="text" id="hash-lookup-input" class="input input-sm mono grow hl-input" placeholder="粘贴 64 位 SHA-256 哈希" value="${escapeAttr(initialQuery || (item && item._hashLookupQuery) || '')}">
        <button class="btn btn-primary btn-sm flex-none" type="button" id="btn-hash-lookup">反查</button>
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
        box.innerHTML = `<div class="flex items-center gap-8 small muted mt-8"><span class="spinner"></span>查询中…</div>`;
        try {
          const res = await api('online/hash-info', { hash: h });
          if (!res.ok || !res.info) {
            box.innerHTML = `<div class="tiny text-warn mt-8">${escapeHtml(res.error || '未在 CivitAI 找到该哈希对应的模型')}</div>`;
            return;
          }
          const inf = res.info;
          box.innerHTML = `
            <div class="inset-panel hl-result-card">
              <div class="grow">
                <div class="bold">${escapeHtml(inf.model_name || '未知模型')} ${inf.version_name ? `<span class="muted small">· ${escapeHtml(inf.version_name)}</span>` : ''}</div>
                <div class="tiny muted mt-4">底模：<span class="badge badge-blue">${escapeHtml(inf.base_model || '未知')}</span>${inf.model_type ? ` <span class="badge badge-mint">${escapeHtml(inf.model_type)}</span>` : ''}</div>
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
          box.innerHTML = `<div class="tiny text-danger mt-4">反查失败：${escapeHtml(e.message)}</div>`;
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
      <div class="flex items-center gap-6 flex-nowrap">
        <input type="text" id="ol-search-input" class="input input-sm grow" placeholder="关键词搜索 CivitAI" value="${escapeAttr(defaultQ)}" autocomplete="off">
        <button class="btn btn-secondary btn-xs flex-none" type="button" id="ol-search-btn">搜索</button>
      </div>
      <div class="flex items-center gap-6 flex-nowrap">
        <input type="text" id="ol-ref-input" class="input input-sm mono grow" placeholder="CivitAI 链接或模型 ID" value="${escapeAttr(item._olRefValue || '')}" autocomplete="off">
        <button class="btn btn-secondary btn-xs flex-none" type="button" id="ol-ref-btn">关联</button>
      </div>
    </div>
    ${quicks.length ? `<div class="flex wrap gap-6 mt-8">${quicks.map(q => `<button type="button" class="tag-pill" data-quick-val="${escapeAttr(q)}" title="点击立即搜索：${escapeAttr(q)}">${escapeHtml(q.length > 24 ? q.slice(0, 24) + '…' : q)}</button>`).join('')}</div>` : ''}
    <div id="ol-search-results" class="mt-8"></div>
  `;
}

function renderSearchResultsHtml(itemsArr, errMsg, sourceLabel, searching) {
  if (searching) {
    return `<div class="flex items-center gap-8 small muted py-8"><span class="spinner"></span>正在搜索…</div>`;
  }
  if (errMsg) {
    return `<div class="small text-warn py-8" title="${escapeAttr(errMsg)}">搜索失败：${escapeHtml(String(errMsg).slice(0, 120))}</div>`;
  }
  if (!itemsArr) return '';
  if (!itemsArr.length) {
    return `<div class="empty-inline small muted">未找到相关模型，可缩短关键词或直接粘贴链接</div>`;
  }
  const blurOn = state.config.nsfwBlur !== false;
  return `
    <div class="ov-ol-cand-grid">
      ${itemsArr.map((it, idx) => {
        const nsfwThumb = blurOn && !!it.nsfw;
        const thumbSrc = it.thumb_url && !it.is_video ? onlineImageUrl(it.thumb_url, 150) : '';
        return `
          <div class="ov-ol-cand-card">
            <div class="ov-ol-cand-thumb">
              ${thumbSrc
                ? `<img src="${escapeAttr(thumbSrc)}" alt="" loading="lazy" class="${nsfwThumb ? 'img-blurred' : ''}" onerror="this.classList.add('is-broken')"><span class="cand-err-box">${icon('image', 15)}</span>`
                : `<span class="tiny tertiary">${it.is_video ? '视频' : '无预览'}</span>`}
            </div>
            <div class="ov-ol-cand-info">
              <div class="bold small text-ellipsis" title="${escapeAttr(it.model_name + (it.version_name ? ' · ' + it.version_name : ''))}">${escapeHtml(it.model_name)}</div>
              <div class="tiny tertiary text-ellipsis">${escapeHtml(it.version_name || '最新')}</div>
              <div class="flex items-center gap-4 wrap">
                ${it.base_model ? `<span class="badge badge-blue">${escapeHtml(it.base_model)}</span>` : ''}
              </div>
              <div class="flex gap-6 mt-auto pt-4">
                <button class="btn btn-secondary btn-xs" type="button" data-bind-idx="${idx}">关联</button>
                <button class="btn btn-ghost btn-xs" type="button" data-web-idx="${idx}">网页</button>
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
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner spinner-xs"></span>`; }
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
