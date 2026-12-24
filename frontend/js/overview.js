// 概览视图：纯纵向单列（封面预览卡 + 本地档案×在线资料融合大卡）
// 严格跨界面去重：模型名只在顶栏；Rank/Alpha/参数量/张量数归训练与权重页；内嵌触发词与训练备注归训练页

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, showImageLightbox, copyText } from './ui.js';
import { localImageUrl, onlineImageUrl } from './api.js';
import { state } from './state.js';
import { openCategoryModal, openFamilyModal, openTrainBaseModal, categoryBadgeClass, familyBadgeClass, trainBaseChipClass, baseHashQuickBtnHtml, baseHashInlineResultHtml, runBaseHashQuickLookup, bindBaseHashInlineActions } from './taxonomy.js';
import { renderOverviewOnlineBlock, saveOnlineCover } from './online.js';

export { familyBadgeClass as baseBadgeClass } from './taxonomy.js';

function confLabel(conf) {
  if (conf === 'stated') return '资料标明';
  if (conf === 'high') return '高置信';
  if (conf === 'medium') return '中置信';
  return '参考推断';
}

function isReduceMotion() {
  return !!state.config.reduceMotion || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}

function getOnlineCardForMedia(item) {
  const ol = item.online || {};
  return ol.card || (ol.status === 'idle' ? item.info.cached_online : null) || null;
}

function buildMediaItems(item) {
  const info = item.info || {};
  const c = info.companions || {};
  const out = [];
  if (c.image_path) {
    const mt = c.image_mtime || 0;
    out.push({
      key: 'local',
      kind: 'local',
      url: localImageUrl(c.image_path, 512, mt),
      fullUrl: localImageUrl(c.image_path, 0, mt),
      is_video: false,
      nsfw: false,
    });
  }
  const card = getOnlineCardForMedia(item);
  const images = (card && Array.isArray(card.images)) ? card.images.slice(0, 20) : [];
  images.forEach((im, i) => {
    if (!im || !im.url) return;
    out.push({
      key: 'online-' + i,
      kind: 'online',
      indexInOnline: i,
      url: onlineImageUrl(im.url, im.is_video ? 0 : 960),
      fullUrl: onlineImageUrl(im.url, 0),
      rawUrl: im.url,
      is_video: !!im.is_video,
      nsfw: !!im.nsfw,
    });
  });
  return out;
}

let _ovActiveCtx = null;
let _thumbResizeBound = false;

function syncThumbNav(scope) {
  const root = scope || document;
  const strip = root.querySelector('#ov-thumb-strip');
  const prev = root.querySelector('#ov-thumb-prev');
  const next = root.querySelector('#ov-thumb-next');
  if (!strip || !prev || !next) return;
  const overflow = strip.scrollWidth > strip.clientWidth + 4;
  const wrap = strip.closest('.ov-thumb-bar-wrap') || root;
  wrap.classList.toggle('has-overflow', overflow);
  prev.hidden = !overflow;
  next.hidden = !overflow;
  prev.disabled = strip.scrollLeft <= 4;
  next.disabled = strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 4;
  prev.classList.toggle('is-dim', prev.disabled);
  next.classList.toggle('is-dim', next.disabled);
}

function bindThumbResizeOnce() {
  if (_thumbResizeBound) return;
  _thumbResizeBound = true;
  let t = null;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => syncThumbNav(document), 120);
  });
}

function mediaNsfwKey(m, idx = 0) {
  if (!m) return '';
  if (m.kind === 'local') return 'local:' + String((m.rawUrl || m.url) || 'cover');
  return 'on:' + String(m.rawUrl || m.fullUrl || m.url || idx);
}

function isMediaNsfwBlurred(item, m, idx = 0) {
  if (!m || !(m.nsfw && state.config.nsfwBlur !== false)) return false;
  const revealed = item._nsfwRevealedKeys || {};
  return !revealed[mediaNsfwKey(m, idx)];
}

function mediaAreaHtml(item) {
  const items = buildMediaItems(item);
  const c = (item.info && item.info.companions) || {};
  let idx = Number.isInteger(item._ovMediaIdx) ? item._ovMediaIdx : 0;
  if (idx < 0 || idx >= items.length) idx = 0;
  item._ovMediaIdx = idx;
  const cur = items[idx] || null;

  const blurNsfw = !!(cur && isMediaNsfwBlurred(item, cur, idx));

  let stageInner = '';
  if (!cur) {
    stageInner = `
      <div class="preview-frame preview-empty ov-preview-stage" id="ov-preview-stage">
        ${icon('image', 18)}
        <div class="ov-empty-copy">
          <span class="ov-empty-title">暂无预览图</span>
          <span class="ov-empty-sub">将同名 .png / .jpg 放在模型目录即可显示封面</span>
        </div>
      </div>
    `;
  } else {
    const mediaEl = cur.is_video
      ? `<video src="${escapeAttr(cur.url)}" controls loop muted playsinline class="${blurNsfw ? 'img-blurred' : ''}"></video>`
      : `<img src="${escapeAttr(cur.url)}" alt="模型预览图" id="ov-preview-img" class="${blurNsfw ? 'img-blurred' : ''}" onerror="this.closest('.ov-preview-stage')?.classList.add('is-img-error')">`;
    const ambientHtml = cur.is_video ? '' : `<img src="${escapeAttr(cur.url)}" alt="" aria-hidden="true" class="ov-stage-ambient ${blurNsfw ? 'img-blurred' : ''}" draggable="false">`;
    stageInner = `
      <div class="preview-frame ov-preview-stage" id="ov-preview-stage" title="${cur.is_video ? '' : '点击查看大图'}">
        ${ambientHtml}
        ${mediaEl}
        <div class="stage-error-box" aria-hidden="true">${icon('image', 20)}<span>预览图加载失败</span></div>
        ${blurNsfw ? `<div class="nsfw-veil" id="ov-nsfw-veil" title="点击显示预览图">${icon('eye-off', 20)}<span>点击显示预览图</span></div>` : ''}
      </div>
    `;
  }

  return `
    ${stageInner}
    ${items.length > 1 ? `
      <div class="ov-thumb-bar-wrap">
        <button type="button" class="btn btn-ghost btn-icon ov-thumb-nav ov-thumb-prev" id="ov-thumb-prev" aria-label="向左查看缩略图" title="向左滚动" hidden>${icon('chevron-left', 15)}</button>
        <div class="thumb-strip ov-thumb-strip" id="ov-thumb-strip">
          ${items.map((m, i) => {
            const thumbBlur = isMediaNsfwBlurred(item, m, i);
            return `
              <div class="thumb-mini ${i === idx ? 'active' : ''}" data-ov-media-idx="${i}" title="${m.kind === 'local' ? '本地封面预览' : `在线例图 ${m.indexInOnline + 1}`}" role="button" tabindex="0" aria-label="${m.kind === 'local' ? '本地封面预览' : `在线例图 ${m.indexInOnline + 1}`}">
                ${m.is_video
                  ? `<div class="ov-thumb-video-tag">视频</div>`
                  : `<img src="${escapeAttr(m.kind === 'local' ? localImageUrl(c.image_path, 120, c.image_mtime || 0) : onlineImageUrl(m.rawUrl, 120))}" loading="lazy" class="${thumbBlur ? 'img-blurred' : ''}" alt="" onerror="this.closest('.thumb-mini')?.classList.add('is-thumb-error')"><span class="thumb-err-box">${icon('image', 13)}</span>`}
                ${m.kind === 'local' ? `<span class="ov-thumb-local-tag">本地</span>` : ''}
              </div>
            `;
          }).join('')}
        </div>
        <button type="button" class="btn btn-ghost btn-icon ov-thumb-nav ov-thumb-next" id="ov-thumb-next" aria-label="向右查看缩略图" title="向右滚动" hidden>${icon('chevron-right', 15)}</button>
      </div>
    ` : ''}
    <div class="ov-media-foot">
      <span class="tiny tertiary" title="${escapeAttr(items[idx] ? (items[idx].kind === 'local' ? '本地封面预览（来自同目录同名图片）' : 'CivitAI 在线例图') : '无预览图')}">${escapeHtml(items[idx] ? (items[idx].kind === 'local' ? '本地预览' : `在线例图 ${items[idx].indexInOnline + 1} / ${Math.max(1, items.length - (c.image_path ? 1 : 0))}`) : '')}</span>
      <div class="flex items-center gap-6">
        ${cur && cur.kind === 'online' && !cur.is_video ? `<button class="btn btn-secondary btn-xs" type="button" id="ov-btn-save-cover">${icon('download', 13)}保存封面</button>` : ''}
        <button class="btn btn-ghost btn-xs btn-icon" type="button" id="ov-btn-reveal" title="在资源管理器中显示" aria-label="在资源管理器中显示">${icon('folder-open', 15)}</button>
      </div>
    </div>
  `;
}

function bindMediaEvents(scope, item, ctx) {
  if (!scope) return;
  bindThumbResizeOnce();
  scope.querySelectorAll('[data-ov-media-idx]').forEach(el => {
    const activate = () => {
      const idx = parseInt(el.getAttribute('data-ov-media-idx'), 10);
      if (!Number.isFinite(idx)) return;
      item._ovMediaIdx = idx;
      item._ovMediaTouched = true;
      const wrap = scope.querySelector('#ov-media-wrap') || scope;
      wrap.innerHTML = mediaAreaHtml(item);
      bindMediaEvents(wrap, item, ctx);
      requestAnimationFrame(() => {
        const activeThumb = wrap.querySelector('.thumb-mini.active');
        if (activeThumb && typeof activeThumb.scrollIntoView === 'function') {
          activeThumb.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: isReduceMotion() ? 'auto' : 'smooth' });
        }
      });
    };
    el.addEventListener('click', activate);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(); }
    });
  });

  const strip = scope.querySelector('#ov-thumb-strip');
  if (strip) {
    strip.addEventListener('scroll', () => syncThumbNav(scope), { passive: true });
    requestAnimationFrame(() => {
      if (scope.isConnected) syncThumbNav(scope);
    });
  }
  scope.querySelector('#ov-thumb-prev')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (strip) strip.scrollBy({ left: -280, behavior: isReduceMotion() ? 'auto' : 'smooth' });
  });
  scope.querySelector('#ov-thumb-next')?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (strip) strip.scrollBy({ left: 280, behavior: isReduceMotion() ? 'auto' : 'smooth' });
  });

  const curItems = buildMediaItems(item);
  const cur = curItems[item._ovMediaIdx] || curItems[0] || null;

  scope.querySelector('#ov-nsfw-veil')?.addEventListener('click', (e) => {
    e.stopPropagation();
    item._nsfwRevealedKeys = item._nsfwRevealedKeys || {};
    item._nsfwRevealedKeys[mediaNsfwKey(cur, item._ovMediaIdx)] = true;
    const wrap = scope.querySelector('#ov-media-wrap') || scope;
    wrap.innerHTML = mediaAreaHtml(item);
    bindMediaEvents(wrap, item, ctx);
  });

  scope.querySelector('#ov-preview-stage')?.addEventListener('click', (e) => {
    if (e.target.closest('#ov-nsfw-veil') || e.target.tagName === 'VIDEO' || e.target.closest('video')) return;
    if (!cur || !scope.querySelector('#ov-preview-stage') || scope.querySelector('#ov-preview-stage').classList.contains('preview-empty')) return;
    if (isMediaNsfwBlurred(item, cur, item._ovMediaIdx)) {
      item._nsfwRevealedKeys = item._nsfwRevealedKeys || {};
      item._nsfwRevealedKeys[mediaNsfwKey(cur, item._ovMediaIdx)] = true;
      const wrap = scope.querySelector('#ov-media-wrap') || scope;
      wrap.innerHTML = mediaAreaHtml(item);
      bindMediaEvents(wrap, item, ctx);
      return;
    }
    if (cur.is_video) return;
    showImageLightbox(cur.fullUrl, item.info.name || item.info.stem);
  });

  scope.querySelector('#ov-btn-save-cover')?.addEventListener('click', async (e) => {
    if (!cur || cur.kind !== 'online') return;
    const btn = e.currentTarget;
    btn.disabled = true;
    const ok = await saveOnlineCover(item, cur.rawUrl || cur.fullUrl);
    if (!ok && btn.isConnected) btn.disabled = false;
  });

  scope.querySelector('#ov-btn-reveal')?.addEventListener('click', () => {
    ctx.openExternal('reveal', item.info.path).catch(e => toast(e.message, 'error'));
  });
}

// 后台在线查询状态变化时，仅局部刷新主图区与缩略图条，不重绘整页
export function refreshOverviewMediaDom(item) {
  const wrap = document.getElementById('ov-media-wrap');
  if (!wrap || !wrap.isConnected || !item || !item.info) return;
  if (wrap.getAttribute('data-path') !== item.path) return;
  if (!item._ovMediaTouched) item._ovMediaIdx = 0;
  wrap.innerHTML = mediaAreaHtml(item);
  bindMediaEvents(wrap, item, wrap);
}

export function renderOverviewLocalExtraDom(item) {
  if (!item || !item.info || state.activePath !== item.path) return;
  const box = document.getElementById('ov-local-extra');
  if (!box || !box.isConnected) return;
  const info = item.info || {};
  const a = info.analysis || {};
  const autov3 = item.hashes?.autov3 || '';
  const sha = item.hashes?.sha256 || '';
  const hLoading = item.hashes?.status === 'loading' && !autov3 && !sha;
  const hError = item.hashes?.status === 'error' && !autov3 && !sha;

  const pathStr = String(info.path || item.path || '');
  const extMatch = pathStr.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'safetensors';
  const fmtLabel = ext === 'gguf' ? 'GGUF' : (['pt', 'pth', 'ckpt', 'bin'].includes(ext) ? 'PyTorch' : 'SafeTensors');

  const trainBaseLower = String(a.train_base || '').trim().toLowerCase();
  const statedBase = String(a.stated_base || '').trim();
  const showStated = statedBase && statedBase.toLowerCase() !== trainBaseLower && statedBase.toLowerCase() !== String(a.base_family || '').trim().toLowerCase();

  const facts = [];
  if (info.file_size_text) {
    facts.push(`<span class="ov-fact-item ov-fact-size" title="文件大小：${escapeAttr(info.file_size_text)}"><span class="ov-fact-key">文件大小</span><b class="mono tabular">${escapeHtml(info.file_size_text)}</b></span>`);
  }
  facts.push(`<span class="ov-fact-item ov-fact-format" title="文件格式：${escapeAttr(fmtLabel)}"><span class="ov-fact-key">格式</span><b>${escapeHtml(fmtLabel)}</b></span>`);
  if (showStated) {
    const statedTip = a.stated_sd_file ? `${statedBase}\n底模文件：${a.stated_sd_file}` : statedBase;
    facts.push(`<span class="ov-fact-item ov-fact-stated text-ellipsis" title="${escapeAttr('元数据声明底模：' + statedTip)}"><span class="ov-fact-key">元数据底模</span><b class="ov-stated-val">${escapeHtml(statedBase)}</b></span>`);
  }

  const hashBits = [];
  if (autov3) {
    hashBits.push(`<button type="button" class="hash-chip mono ov-fact-hash" data-ov-local-hash="${escapeAttr(autov3)}" title="AutoV3：${escapeAttr(autov3)}（点击复制）">AutoV3 <b>${escapeHtml(autov3.slice(0, 10))}</b></button>`);
  }
  if (sha) {
    hashBits.push(`<button type="button" class="hash-chip mono ov-fact-hash" data-ov-local-hash="${escapeAttr(sha)}" title="SHA-256：${escapeAttr(sha)}（点击复制）">SHA256 <b>${escapeHtml(sha.slice(0, 10))}…</b></button>`);
  }
  if (hLoading) {
    hashBits.push(`<span class="ov-fact-item tiny tertiary ov-hash-status"><span class="spinner spinner-xs"></span>哈希计算中…</span>`);
  } else if (hError) {
    hashBits.push(`<button type="button" class="btn btn-secondary btn-xs ov-calc-hash-btn is-error" id="ov-btn-calc-local-hash" title="${escapeAttr('哈希计算失败：' + (item.hashes?.error || '') + '，点击重试')}">哈希失败 · 重试</button>`);
  } else if (!autov3 && !sha) {
    hashBits.push(`<button type="button" class="btn btn-secondary btn-xs ov-calc-hash-btn" id="ov-btn-calc-local-hash" title="计算文件 SHA-256 与 AutoV3 哈希用于在线匹配">计算本地哈希</button>`);
  }

  box.innerHTML = facts.join('<span class="ov-fact-sep" aria-hidden="true">·</span>')
    + (hashBits.length ? `<span class="ov-hash-cluster">${hashBits.join('')}</span>` : '');
  box.querySelectorAll('[data-ov-local-hash]').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.getAttribute('data-ov-local-hash') || '';
      if (v) copyText(v, false, '哈希');
    });
  });
  box.querySelector('#ov-btn-calc-local-hash')?.addEventListener('click', () => {
    if (typeof _ovActiveCtx?.ensureHash === 'function') {
      item.hashes = { ...(item.hashes || {}), status: 'loading', error: '' };
      renderOverviewLocalExtraDom(item);
      _ovActiveCtx.ensureHash(item, true).then(() => renderOverviewLocalExtraDom(item)).catch(() => renderOverviewLocalExtraDom(item));
    }
  });
}

export function refreshOverviewLocalExtra(item) {
  renderOverviewLocalExtraDom(item);
}

export function renderOverview(container, item, ctx) {
  _ovActiveCtx = ctx;
  const info = item.info;
  const a = info.analysis || {};

  const cat = a.category || '未分类';
  const tbi = a.train_base_info || {};
  const trainBaseText = a.train_base || '';
  const isLLLite = a.patch_kind === 'Anima-LLLite';

  const netLabel = isLLLite ? 'Anima-LLLite 补丁' : ((a.network_type || '未知网络') + (a.is_lora_plus ? ' · LoRA+' : ''));
  const netBadgeHtml = `<span class="badge ${isLLLite ? 'badge-mint' : 'badge-blue'}" title="网络结构类型：${escapeAttr(netLabel)}">${escapeHtml(netLabel)}</span>`;

  const subnoteHtml = a.display_subnote ? `<span class="fam-sub">${escapeHtml(a.display_subnote)}</span>` : '';
  const famTitle = `点击修改底模家族（${confLabel(a.base_confidence)}）${a.base_consistent_note ? '\n' + a.base_consistent_note : ''}`;
  const baseBadgeHtml = `<span class="fam-sub-wrap"><span class="badge ${familyBadgeClass(a.base_family)} tr-click-badge" id="ov-badge-base" title="${escapeAttr(famTitle)}">${escapeHtml(a.base_family || '未知架构')}${subnoteHtml}</span></span>`;

  const tbTitle = `训练基底：${trainBaseText}${tbi.is_manual ? '（手动指定）' : (tbi.source_label ? `（${tbi.source_label}）` : '')}（点击编辑）`;
  const tbBadgeHtml = (isLLLite || !trainBaseText) ? '' : `
    <button type="button" class="train-base-chip ${trainBaseChipClass(tbi, trainBaseText)}" id="ov-badge-train-base" title="${escapeAttr(tbTitle)}">
      <span class="tb-dot"></span>
      <span class="tb-text">训练基底：${escapeHtml(trainBaseText)}</span>
    </button>
  `;

  container.innerHTML = `
    <div class="ov-stack">
      ${info.read_only && info.format_note ? `<div class="ov-readonly-note tiny muted">${escapeHtml(info.format_note)}</div>` : ''}
      <div class="card ov-cover-card" id="ov-cover-card">
        <div id="ov-media-wrap" data-path="${escapeAttr(info.path)}">
          ${mediaAreaHtml(item)}
        </div>
      </div>
      <div class="card ov-merged-card" id="ov-merged-card">
        <div class="ov-local-identity" id="ov-local-identity">
          <div class="ov-id-badges">
            ${netBadgeHtml}
            ${baseBadgeHtml}
            <span class="badge ${categoryBadgeClass(cat)} tr-click-badge" id="ov-badge-cat" title="点击修改用途分类">${escapeHtml(cat)}</span>
            ${tbBadgeHtml}
            ${baseHashQuickBtnHtml(item, 'btn-ov-quick-base-lookup')}
          </div>
          ${baseHashInlineResultHtml(item)}
          <div class="ov-facts-row" id="ov-local-extra"></div>
        </div>
        <div class="ov-merged-divider" role="separator"></div>
        <div class="ov-online-zone" id="ov-online-host"></div>
      </div>
    </div>
  `;

  renderOverviewLocalExtraDom(item);

  const wrap = container.querySelector('#ov-media-wrap');
  bindMediaEvents(wrap, item, ctx);

  container.querySelector('#ov-badge-base')?.addEventListener('click', () => openFamilyModal(item, ctx));
  container.querySelector('#ov-badge-cat')?.addEventListener('click', () => openCategoryModal(item, ctx));
  container.querySelector('#ov-badge-train-base')?.addEventListener('click', () => openTrainBaseModal(item, ctx));
  container.querySelector('#btn-ov-quick-base-lookup')?.addEventListener('click', (e) => {
    e.stopPropagation();
    runBaseHashQuickLookup(item, ctx);
  });
  bindBaseHashInlineActions(container, item, ctx);

  const onlineHost = container.querySelector('#ov-online-host');
  renderOverviewOnlineBlock(onlineHost, item, ctx);
}
