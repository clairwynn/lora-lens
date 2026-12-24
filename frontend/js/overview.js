// 概览视图 v1.0.6：上方本地档案横卡（左竖版 3:4 封面 + 右标题/徽章/6 格规格/哈希/本地备注）+ 下方在线资料独立大卡
// 跨界面去重：训练学习率/优化器/Batch 等超参只在训练页；哈希芯片只在本地卡出现一次；在线与本地基底/网络类型去重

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
        <div class="ov-empty-stack">
          ${icon('image', 26)}
          <span class="ov-empty-title">暂无预览图</span>
          <span class="ov-empty-sub">将同名 .png / .jpg 放在模型目录即可显示</span>
        </div>
      </div>
    `;
  } else {
    const mediaEl = cur.is_video
      ? `<video src="${escapeAttr(cur.url)}" controls loop muted playsinline class="${blurNsfw ? 'img-blurred' : ''}"></video>`
      : `<img src="${escapeAttr(cur.url)}" alt="模型预览图" id="ov-preview-img" class="ov-main-img ${blurNsfw ? 'img-blurred' : ''}" onerror="this.closest('.ov-preview-stage')?.classList.add('is-img-error')">`;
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
      <span class="tiny tertiary" title="${escapeAttr(items[idx] ? (items[idx].kind === 'local' ? '本地封面预览（来自同目录同名图片）' : 'CivitAI 在线例图') : '未找到同名封面图片，可在查看在线例图时点击保存封面')}">${escapeHtml(items[idx] ? (items[idx].kind === 'local' ? '本地预览' : `在线例图 ${items[idx].indexInOnline + 1} / ${Math.max(1, items.length - (c.image_path ? 1 : 0))}`) : '未找到封面图')}</span>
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
  bindMediaEvents(wrap, item, _ovActiveCtx);
}

// 哈希行局部刷新：只渲染 AutoV3 / SHA256 胶囊与哈希状态（文件大小/格式已归规格格，不重复显示）
export function renderOverviewLocalExtraDom(item) {
  if (!item || !item.info || state.activePath !== item.path) return;
  const box = document.getElementById('ov-local-extra');
  if (!box || !box.isConnected) return;
  const autov3 = item.hashes?.autov3 || '';
  const sha = item.hashes?.sha256 || '';
  const hLoading = item.hashes?.status === 'loading' && !autov3 && !sha;
  const hError = item.hashes?.status === 'error' && !autov3 && !sha;

  const hashBits = [];
  if (autov3) {
    hashBits.push(`<button type="button" class="hash-chip mono ov-fact-hash" data-ov-local-hash="${escapeAttr(autov3)}" title="AutoV3：${escapeAttr(autov3)}（点击复制）">${icon('hash', 12)}<span>AutoV3</span><b>${escapeHtml(autov3.slice(0, 10))}</b></button>`);
  }
  if (sha) {
    hashBits.push(`<button type="button" class="hash-chip mono ov-fact-hash" data-ov-local-hash="${escapeAttr(sha)}" title="SHA-256：${escapeAttr(sha)}（点击复制）">${icon('hash', 12)}<span>SHA-256</span><b>${escapeHtml(sha.slice(0, 10))}…</b></button>`);
  }
  if (hLoading) {
    hashBits.push(`<span class="ov-fact-item tiny tertiary ov-hash-status"><span class="spinner spinner-xs"></span>哈希计算中…</span>`);
  } else if (hError) {
    hashBits.push(`<button type="button" class="btn btn-secondary btn-xs ov-calc-hash-btn is-error" id="ov-btn-calc-local-hash" title="${escapeAttr('哈希计算失败：' + (item.hashes?.error || '') + '，点击重试')}">哈希失败 · 重试</button>`);
  } else if (!autov3 && !sha) {
    hashBits.push(`<button type="button" class="btn btn-secondary btn-xs ov-calc-hash-btn" id="ov-btn-calc-local-hash" title="计算文件 SHA-256 与 AutoV3 哈希用于在线匹配">计算本地哈希</button>`);
  }

  box.innerHTML = `<span class="ov-hash-row-label tiny tertiary">文件哈希</span><div class="ov-hash-cluster">${hashBits.join('')}</div>`;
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

function buildSpecCellsHtml(item, a, isLLLite, fmtLabel) {
  const rawNet = String(a.network_type || '').trim();
  let netVal = rawNet || '未识别';
  let netSub = '网络结构';
  if (isLLLite) { netVal = 'LLLite'; netSub = 'Anima 控制补丁'; }
  else if (/dora/i.test(rawNet)) { netSub = '权重分解适配'; }
  else if (/lora/i.test(rawNet)) { netSub = a.is_lora_plus ? 'LoRA+ 低秩适配' : '低秩适配'; }

  let rankVal = '未记录';
  let rankSub = '文件未写入';
  if (a.rank !== null && a.rank !== undefined && a.rank !== '') {
    rankVal = a.rank_mixed ? `混合 (${a.rank})` : String(a.rank);
    rankSub = a.rank_mixed ? '混合秩 · 主秩' : '张量实测';
  } else if (a.rank_from_meta !== null && a.rank_from_meta !== undefined && a.rank_from_meta !== '') {
    rankVal = String(a.rank_from_meta);
    rankSub = '元数据声明';
  }

  let alphaVal = '未记录';
  const hasAlpha = a.alpha !== null && a.alpha !== undefined && a.alpha !== '';
  if (hasAlpha) alphaVal = String(a.alpha);

  const paramCount = Number(a.adapter_param_count || 0);
  const paramVal = (a.adapter_param_text && (paramCount > 0 || !a.rank)) ? String(a.adapter_param_text) : '未统计';
  const tc = Number((item.info && item.info.tensor_count) || a.tensor_count || 0);
  const dts = Object.keys(a.dtype_counts || {}).filter(Boolean).join('/');
  const sizeVal = (item.info && item.info.file_size_text) ? String(item.info.file_size_text) : '未知';

  const cells = [
    { key: 'net', label: '网络类型', val: netVal, sub: netSub },
    { key: 'rank', label: 'Rank / Dim', val: rankVal, sub: rankSub },
    { key: 'alpha', label: 'Alpha', val: alphaVal, sub: hasAlpha ? '元数据记录' : '文件未写入' },
    { key: 'params', label: 'LoRA 参数量', val: paramVal, sub: '按矩阵维度累加' },
    { key: 'tensors', label: '张量数量', val: tc > 0 ? String(tc) : '未统计', sub: dts ? `精度 ${dts}` : '张量个数', subTitle: dts || '' },
    { key: 'size', label: '文件大小', val: sizeVal, sub: fmtLabel },
  ];
  return cells.map(c => `
    <div class="ov-spec-cell" data-ov-spec="${c.key}">
      <div class="ov-spec-label">${escapeHtml(c.label)}</div>
      <div class="ov-spec-val" title="${escapeAttr(c.val)}">${escapeHtml(c.val)}</div>
      <div class="ov-spec-sub" title="${escapeAttr(c.subTitle || c.sub)}">${escapeHtml(c.sub)}</div>
    </div>
  `).join('');
}

function extractLocalTriggers(item, a) {
  const out = [];
  const pushVal = (v) => {
    String(v || '').split(/[,，\n]/).forEach(part => {
      const t = part.trim();
      if (!t || /^(none|null|nil)$/i.test(t)) return;
      if (!out.some(x => x.toLowerCase() === t.toLowerCase())) out.push(t);
    });
  };
  if (Array.isArray(a.metadata_triggers) && a.metadata_triggers.length) {
    a.metadata_triggers.forEach(pushVal);
  } else {
    const meta = (item.info && (item.info.parsed_metadata || item.info.raw_metadata || item.info.metadata)) || {};
    pushVal(meta['modelspec.trigger_words'] || meta['ss_trigger_words'] || meta['modelspec.trigger_phrase'] || '');
  }
  return out.slice(0, 24);
}

export function renderOverview(container, item, ctx) {
  _ovActiveCtx = ctx;
  const info = item.info;
  const a = info.analysis || {};

  const cat = a.category || '未分类';
  const tbi = a.train_base_info || {};
  const trainBaseText = a.train_base || '';
  const isLLLite = a.patch_kind === 'Anima-LLLite';

  const pathStr = String(info.path || item.path || '');
  const extMatch = pathStr.match(/\.([a-z0-9]+)$/i);
  const ext = extMatch ? extMatch[1].toLowerCase() : 'safetensors';
  const fmtLabel = ext === 'gguf' ? 'GGUF' : (['pt', 'pth', 'ckpt', 'bin'].includes(ext) ? 'PyTorch' : 'SafeTensors');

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

  const modelTitle = String(a.model_title || info.stem || info.name || '未命名模型').trim();
  const fileName = String(info.name || pathStr.split(/[\\/]/).pop() || info.stem || '').trim();
  const showFileSub = fileName && fileName.toLowerCase() !== modelTitle.toLowerCase();

  const statedBase = String(a.stated_base || '').trim();
  const statedFile = String(a.stated_sd_file || '').trim();
  const metaBaseVal = statedFile || statedBase;
  const metaBaseHtml = metaBaseVal ? `
    <div class="ov-meta-base-line" title="元数据底模字段：${escapeAttr(statedBase || metaBaseVal)}${statedFile && statedBase ? '\n声明版本：' + escapeAttr(statedBase) : ''}">
      <span class="ov-meta-base-key">元数据底模</span>
      <span class="mono ov-meta-base-val text-ellipsis">${escapeHtml(metaBaseVal)}</span>
    </div>
  ` : '';

  const localTw = extractLocalTriggers(item, a);
  const rawComment = String(a.training_comment || '').trim();
  const comment = /^(none|null|nil)$/i.test(rawComment) ? '' : rawComment;
  let localNotesHtml = '';
  if (localTw.length || comment) {
    localNotesHtml = `<div class="ov-local-notes">`;
    if (localTw.length) {
      localNotesHtml += `
        <div class="ov-local-tw-row">
          <span class="ov-local-note-label">本地触发词</span>
          <div class="ov-local-tw-pills">
            ${localTw.map(w => `<button type="button" class="tag-pill" data-ov-local-tw="${escapeAttr(w)}" title="点击复制本地触发词">${escapeHtml(w)}</button>`).join('')}
            <button type="button" class="btn btn-ghost btn-xs ov-local-tw-copy" id="ov-copy-local-tw" title="复制全部本地触发词">${icon('copy', 12)}复制</button>
          </div>
        </div>`;
    }
    if (comment) {
      localNotesHtml += `
        <div class="ov-local-comment-row">
          <span class="ov-local-note-label">训练备注</span>
          <div class="ov-local-comment selectable">${escapeHtml(comment)}</div>
        </div>`;
    }
    localNotesHtml += `</div>`;
  }

  container.innerHTML = `
    <div class="ov-stack ov-v2-stack">
      ${info.read_only && info.format_note ? `<div class="ov-readonly-note tiny muted">${escapeHtml(info.format_note)}</div>` : ''}
      <section class="card ov-local-card" id="ov-local-card">
        <div class="ov-local-cover-col">
          <div id="ov-media-wrap" data-path="${escapeAttr(info.path)}">
            ${mediaAreaHtml(item)}
          </div>
        </div>
        <div class="ov-local-main" id="ov-local-identity">
          <div class="ov-local-head">
            <div class="ov-title-wrap">
              <h2 class="ov-model-title" title="${escapeAttr(modelTitle)}">${escapeHtml(modelTitle)}</h2>
              ${showFileSub ? `<div class="ov-file-sub mono" title="${escapeAttr(fileName)}">${escapeHtml(fileName)}</div>` : ''}
            </div>
            <div class="ov-local-actions">
              ${info.read_only ? '' : `<button class="btn btn-secondary btn-sm" type="button" id="ov-btn-edit-meta">${icon('edit', 13)}编辑元数据</button>`}
              <button class="btn btn-ghost btn-sm" type="button" id="ov-btn-add-compare">${icon('columns', 13)}加入对比</button>
            </div>
          </div>
          <div class="ov-id-badges">
            ${netBadgeHtml}
            ${baseBadgeHtml}
            <span class="badge ${categoryBadgeClass(cat)} tr-click-badge" id="ov-badge-cat" title="点击修改用途分类">${escapeHtml(cat)}</span>
            ${tbBadgeHtml}
            ${baseHashQuickBtnHtml(item, 'btn-ov-quick-base-lookup')}
          </div>
          ${baseHashInlineResultHtml(item)}
          ${metaBaseHtml}
          <div class="ov-spec-grid" aria-label="核心规格">${buildSpecCellsHtml(item, a, isLLLite, fmtLabel)}</div>
          <div class="ov-hash-row" id="ov-local-extra"></div>
          ${localNotesHtml}
        </div>
      </section>
      <section class="card ov-online-card" id="ov-online-card">
        <div class="ov-online-zone" id="ov-online-host"></div>
      </section>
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

  container.querySelector('#ov-btn-edit-meta')?.addEventListener('click', () => {
    if (typeof ctx.switchTab === 'function') ctx.switchTab('meta');
  });
  container.querySelector('#ov-btn-add-compare')?.addEventListener('click', () => {
    if (typeof ctx.addLocalToCompare === 'function') ctx.addLocalToCompare(info.path);
  });
  container.querySelectorAll('[data-ov-local-tw]').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.getAttribute('data-ov-local-tw') || '';
      if (v) copyText(v, false, '本地触发词');
    });
  });
  container.querySelector('#ov-copy-local-tw')?.addEventListener('click', () => {
    if (localTw.length) copyText(localTw.join(', '), false, '本地触发词');
  });

  const onlineHost = container.querySelector('#ov-online-host');
  renderOverviewOnlineBlock(onlineHost, item, ctx);
}
