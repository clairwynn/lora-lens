// 概览视图：上半本地档案（单一看图框可切换本地封面与在线例图 + 徽章 + 核心指标）+ 下半紧凑在线资料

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
  const localCount = c.image_path ? 1 : 0;

  let stageInner = '';
  if (!cur) {
    stageInner = `
      <div class="preview-frame preview-empty ov-preview-stage" id="ov-preview-stage">
        <img src="/assets/icon.png" alt="LoRA Lens">
        <span>暂无预览图</span>
      </div>
    `;
  } else {
    const mediaEl = cur.is_video
      ? `<video src="${escapeAttr(cur.url)}" controls loop muted playsinline class="${blurNsfw ? 'img-blurred' : ''}"></video>`
      : `<img src="${escapeAttr(cur.url)}" alt="模型预览图" id="ov-preview-img" class="${blurNsfw ? 'img-blurred' : ''}" onerror="this.style.opacity='0.2'">`;
    stageInner = `
      <div class="preview-frame ov-preview-stage" id="ov-preview-stage" title="${cur.is_video ? '' : '点击查看大图'}">
        ${(!cur.is_video && !blurNsfw) ? `<div class="ov-preview-blur-bg" style="background-image:url('${escapeAttr(cur.url)}')" aria-hidden="true"></div>` : ''}
        ${mediaEl}
        ${blurNsfw ? `<div class="nsfw-veil" id="ov-nsfw-veil" title="点击显示预览图">${icon('eye-off', 26)}<span>点击显示预览图</span></div>` : ''}
      </div>
    `;
  }

  const onlineTotal = items.length - localCount;
  const curLabel = !cur ? '' : (cur.kind === 'local'
    ? '本地预览'
    : `在线例图 ${cur.indexInOnline + 1}${onlineTotal ? ' / ' + onlineTotal : ''}`);

  return `
    ${stageInner}
    ${items.length > 1 ? `
      <div class="thumb-strip ov-thumb-strip">
        ${items.map((m, i) => `
          <div class="thumb-mini ${i === idx ? 'active' : ''}" data-ov-media-idx="${i}" title="${m.kind === 'local' ? '本地预览' : `在线例图 ${m.indexInOnline + 1}`}">
            ${m.is_video
              ? `<div class="ov-thumb-video-tag">视频</div>`
              : `<img src="${escapeAttr(m.kind === 'local' ? localImageUrl(c.image_path, 120, c.image_mtime || 0) : onlineImageUrl(m.rawUrl, 120))}" loading="lazy" style="${isMediaNsfwBlurred(item, m, i) ? 'filter:blur(8px);' : ''}" onerror="this.style.display='none'">`}
            ${m.kind === 'local' ? `<span class="ov-thumb-local-tag">本地</span>` : ''}
          </div>
        `).join('')}
      </div>
    ` : ''}
    <div class="ov-media-foot">
      <span class="tiny tertiary">${escapeHtml(curLabel)}</span>
      <div class="flex gap-6" style="align-items:center;">
        ${cur && cur.kind === 'online' && !cur.is_video ? `<button class="btn btn-secondary btn-sm" type="button" id="ov-btn-save-cover" style="padding:2px 9px;font-size:11px;">${icon('download', 11)}保存封面</button>` : ''}
        <button class="btn btn-ghost btn-sm btn-icon" type="button" id="ov-btn-reveal" title="在资源管理器中显示">${icon('folder-open', 14)}</button>
      </div>
    </div>
  `;
}

function bindMediaEvents(scope, item, ctx) {
  scope.querySelectorAll('[data-ov-media-idx]').forEach(el => {
    el.addEventListener('click', () => {
      const idx = parseInt(el.getAttribute('data-ov-media-idx'), 10);
      if (!Number.isFinite(idx)) return;
      item._ovMediaIdx = idx;
      item._ovMediaTouched = true;
      const wrap = scope.querySelector('#ov-media-wrap') || scope;
      wrap.innerHTML = mediaAreaHtml(item);
      bindMediaEvents(wrap, item, ctx);
    });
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
    if (!cur) return;
    if (isMediaNsfwBlurred(item, cur, item._ovMediaIdx)) {
      item._nsfwRevealedKeys = item._nsfwRevealedKeys || {};
      item._nsfwRevealedKeys[mediaNsfwKey(cur, item._ovMediaIdx)] = true;
      const wrap = scope.querySelector('#ov-media-wrap') || scope;
      wrap.innerHTML = mediaAreaHtml(item);
      bindMediaEvents(wrap, item, ctx);
      return;
    }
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
  const rawMeta = info.raw_metadata || {};
  const comment = String(a.training_comment || rawMeta['ss_training_comment'] || '').trim();
  const hashBtnHtml = hLoading
    ? `<span class="tiny tertiary">哈希计算中…</span>`
    : (hError
      ? `<button type="button" class="ov-calc-hash-btn is-error" id="ov-btn-calc-local-hash" title="${escapeAttr('哈希计算失败：' + (item.hashes?.error || '') + '，点击重试')}">哈希失败 · 重试</button>`
      : (!autov3 && !sha ? `<button type="button" class="ov-calc-hash-btn" id="ov-btn-calc-local-hash">计算本地哈希</button>` : ''));
  box.innerHTML = `
    <div class="ov-local-hash-row">
      ${autov3 ? `<button type="button" class="hash-chip mono" data-ov-local-hash="${escapeAttr(autov3)}" title="点击复制完整 AutoV3 哈希">AutoV3 <b>${escapeHtml(autov3.slice(0, 10))}</b></button>` : ''}
      ${sha ? `<button type="button" class="hash-chip mono" data-ov-local-hash="${escapeAttr(sha)}" title="点击复制完整 SHA-256 哈希">SHA256 <b>${escapeHtml(sha.slice(0, 10))}…</b></button>` : ''}
      ${hashBtnHtml}
    </div>
    ${comment ? `<div class="ov-local-comment" id="ov-local-comment" title="点击复制内嵌训练备注：${escapeAttr(comment)}">${escapeHtml(comment)}</div>` : ''}
  `;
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
  box.querySelector('#ov-local-comment')?.addEventListener('click', () => {
    if (comment) copyText(comment, false, '训练备注');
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

  const subnoteHtml = a.display_subnote ? `<span class="fam-sub">${escapeHtml(a.display_subnote)}</span>` : '';
  const famTitle = `点击修改底模家族（${confLabel(a.base_confidence)}）${a.base_consistent_note ? '\n' + a.base_consistent_note : ''}`;
  const baseBadgeHtml = `<span class="fam-sub-wrap"><span class="badge ${familyBadgeClass(a.base_family)} tr-click-badge" id="ov-badge-base" title="${escapeAttr(famTitle)}">${escapeHtml(a.base_family || '未知架构')}${icon('edit', 11)}${subnoteHtml}</span></span>`;

  const tbTitle = isLLLite
    ? 'Anima LLLite 补丁加载位置：ComfyUI/models/model_patches/（Load Model Patch 节点）'
    : `训练基底：${trainBaseText ? escapeHtml(trainBaseText) + (tbi.is_manual ? '（手动指定）' : (tbi.source_label ? `（${tbi.source_label}）` : '')) : '未识别'}`;

  const dimShow = (a.rank ? String(a.rank) : null) || (a.rank_from_meta ? String(a.rank_from_meta) : null) || '—';
  const alphaShow = (a.alpha !== null && a.alpha !== undefined && a.alpha !== '') ? String(a.alpha) : '未记录';
  const statCards = [
    { label: '网络类型', value: (a.network_type || '未知') + (a.is_lora_plus ? ' · LoRA+' : '') },
    { label: 'Rank / Dim', value: dimShow },
    { label: 'Alpha', value: alphaShow },
    { label: 'LoRA 参数量', value: a.adapter_param_text || '—' },
    { label: '张量数量', value: String(info.tensor_count || a.tensor_count || 0) },
    { label: '文件大小', value: info.file_size_text || '—' },
  ];

  const customTitle = a.model_title && a.model_title !== info.stem ? a.model_title : '';

  container.innerHTML = `
    ${info.read_only && info.format_note ? `<div class="tiny muted mb-8">${escapeHtml(info.format_note)}</div>` : ''}
    <div class="card ov-hero-card ov-unified-card">
      <div class="ov-unified-grid">
        <div class="ov-left-col ov-unified-media-col">
          <div id="ov-media-wrap" data-path="${escapeAttr(info.path)}">
            ${mediaAreaHtml(item)}
          </div>
        </div>
        <div class="ov-unified-local-col">
          ${customTitle ? `<div class="ov-sub-title" title="${escapeAttr(customTitle)}">${escapeHtml(customTitle)}</div>` : ''}
          <div class="hero-badges">
            ${baseBadgeHtml}
            <span class="badge ${categoryBadgeClass(cat)} tr-click-badge" id="ov-badge-cat" title="点击修改用途分类">${escapeHtml(cat)}${icon('edit', 11)}</span>
            <button type="button" class="train-base-chip ${trainBaseChipClass(tbi, trainBaseText)}" id="ov-badge-train-base" title="${escapeAttr(tbTitle)}">
              <span class="tb-dot"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;">${trainBaseText ? `训练基底：${escapeHtml(trainBaseText)}` : (isLLLite ? '模型补丁' : '未识别基底')}</span>
              ${icon('edit', 11)}
            </button>
            ${baseHashQuickBtnHtml(item, 'btn-ov-quick-base-lookup')}
          </div>
          ${baseHashInlineResultHtml(item)}
          ${a.stated_base ? `<div class="tiny tertiary ellipsis ov-stated-base-line" title="${escapeAttr(a.stated_base)}">元数据底模：${escapeHtml(a.stated_base)}${a.stated_sd_file ? ` · ${escapeHtml(a.stated_sd_file)}` : ''}</div>` : ''}

          <div class="stat-grid ov-stat-grid">
            ${statCards.map(s => `
              <div class="stat-box">
                <div class="stat-label">${escapeHtml(s.label)}</div>
                <div class="stat-value">${escapeHtml(s.value)}</div>
              </div>
            `).join('')}
          </div>
          <div class="ov-local-extra" id="ov-local-extra"></div>
        </div>
        <div class="ov-unified-online-col" id="ov-online-host"></div>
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
