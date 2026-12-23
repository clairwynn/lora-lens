// 在线资料视图：CivitAI 卡片化（作者/触发词/封面与缓存/NSFW 模糊/视频）、哈希反查、原始 JSON 折叠

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, showImageLightbox, copyText, formatNum, highlightJson, confirmDialog, openDropdownMenu } from './ui.js';
import { addOnlineCardToCompare } from './compare.js';
import { api, onlineImageUrl } from './api.js';
import { state } from './state.js';

export function renderOnlineView(container, item, ctx) {
  // 重绘前记住正在输入的输入框，重绘后恢复焦点与光标，避免后台查询刷新打断打字
  let restoreFocus = null;
  const doc = container.ownerDocument || document;
  const activeEl = doc.activeElement;
  if (activeEl && container.contains(activeEl) && activeEl.id && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
    let s = null, e = null;
    try { s = activeEl.selectionStart; e = activeEl.selectionEnd; } catch (_) {}
    restoreFocus = { id: activeEl.id, start: s, end: e };
  }

  const info = item.info;
  const ol = item.online;
  const card = ol.card || (!ol.card && ol.status === 'idle' ? info.cached_online : null);
  if (!ol.card && info.cached_online && ol.status === 'idle') {
    card._fromInitialCache = true;
  }
  const activeCard = ol.card || (ol.status === 'idle' ? info.cached_online : null);

  const activeCardForBar = activeCard || null;
  let matchBadge = '<span class="badge badge-gray">未查询</span>';
  if (ol.status === 'loading') matchBadge = '<span class="badge badge-blue"><span class="spinner" style="width:9px;height:9px;border-width:1.5px;margin-right:3px;"></span>查询中</span>';
  else if (activeCardForBar && (ol.bound || activeCardForBar._manual_bound)) matchBadge = '<span class="badge badge-mint">手动关联</span>';
  else if (activeCardForBar) matchBadge = '<span class="badge badge-green">已匹配资料</span>';
  else if (ol.error) matchBadge = `<span class="badge badge-apricot">${ol.networkError ? '网络 / 代理异常' : '哈希未收录'}</span>`;

  const autov3Full = item.hashes.autov3 || item.onlineHashes?.autov3 || ol.lastAutov3 || '';
  const shaFull = item.hashes.sha256 || ol.lastSha256 || '';

  container.innerHTML = `
    <div class="card" style="padding:10px 14px;margin-bottom:10px;">
      <div class="flex wrap gap-8" style="align-items:center;justify-content:space-between;">
        <div class="flex wrap gap-6" style="align-items:center;min-width:0;">
          ${matchBadge}
          ${item.hashes.status === 'loading' && !autov3Full ? `
            <span class="tiny muted flex" style="align-items:center;gap:5px;"><span class="spinner" style="width:10px;height:10px;border-width:1.5px;"></span>正在本地计算哈希…</span>
          ` : (autov3Full || shaFull ? `
            ${autov3Full ? `<button type="button" class="hash-chip mono" id="copy-autov3" title="点击复制完整 AutoV3（CivitAI 标准 12 位，改元数据后不变）\n完整值：${escapeAttr(autov3Full)}\n完整 SHA-256：${escapeAttr(shaFull || '—')}">AutoV3 <b>${escapeHtml(autov3Full.slice(0, 12))}</b>${icon('copy', 11)}</button>` : ''}
            ${shaFull ? `<button type="button" class="hash-chip mono" id="copy-sha256" title="点击复制完整 SHA-256\n完整值：${escapeAttr(shaFull)}">SHA256 <b>${escapeHtml(shaFull.slice(0, 10))}…</b>${icon('copy', 11)}</button>` : ''}
          ` : `<span class="tiny muted">尚未计算文件哈希</span>`)}
        </div>
        <div class="flex wrap gap-6" style="align-items:center;">
          <button class="btn btn-ghost btn-sm" type="button" id="btn-inline-hash-modal" style="font-size:11.5px;" title="反查底模 / VAE 或任意哈希">哈希反查</button>
          <button class="btn btn-secondary btn-sm" type="button" id="btn-recalc-hash" title="在本地重新流式计算 SHA-256 与 AutoV3">${icon('hash', 12)}${autov3Full ? '重算哈希' : '计算哈希'}</button>
          <button class="btn btn-primary btn-sm" type="button" id="btn-online-lookup" ${(!autov3Full && !shaFull && item.hashes.status === 'loading') ? 'disabled' : ''}>
            ${ol.status === 'loading' ? `<span class="spinner" style="border-color:rgba(255,255,255,0.4);border-top-color:#fff;"></span>查询中…` : `${icon('globe', 13)}在线查询 / 刷新`}
          </button>
        </div>
      </div>
      ${ol.msg ? `<div class="tiny tertiary ellipsis" style="margin-top:5px;" title="${escapeAttr(ol.msg)}">${escapeHtml(ol.msg)}</div>` : ''}
    </div>

    <div id="online-card-area"></div>
    <div id="online-manual-area"></div>
  `;

  container.querySelector('#copy-autov3')?.addEventListener('click', () => {
    copyText(autov3Full || ol.lastAutov3 || '', false, 'AutoV3 哈希');
  });
  container.querySelector('#copy-sha256')?.addEventListener('click', () => {
    copyText(shaFull || ol.lastSha256 || '', false, 'SHA-256');
  });
  container.querySelector('#btn-recalc-hash')?.addEventListener('click', () => {
    ctx.ensureHash(item, true);
  });
  container.querySelector('#btn-online-lookup')?.addEventListener('click', () => {
    if (!item.hashes.autov3 && !item.hashes.sha256) ctx.ensureHashAndLookup(item, true);
    else ctx.runOnlineLookup(item, true);
  });
  container.querySelector('#btn-inline-hash-modal')?.addEventListener('click', () => openHashLookupModal(item, ctx));

  // 恢复已反查结果或渲染主卡片
  renderCardArea(container.querySelector('#online-card-area'), item, activeCard, ctx);
  renderManualArea(container.querySelector('#online-manual-area'), item, ctx);

  if (restoreFocus) {
    const nextEl = container.querySelector(`#${CSS.escape(restoreFocus.id)}`);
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

// 哈希 / 底模反查弹窗（支持在弹窗里选择关联到当前模型；item 为 null 时仅查询与打开网页）
export function openHashLookupModal(item, ctx, initialQuery = '') {
  openModal({
    title: '底模 / 任意哈希反查',
    size: 'lg',
    bodyHTML: `
      <div class="tiny muted mb-8">支持粘贴 SHA-256（64 位）、AutoV3（12 位）或 AutoV2（10 位）哈希，查询 CivitAI 收录的模型版本。</div>
      <div class="flex wrap gap-8" style="align-items:center;">
        <input type="text" id="hash-lookup-input" class="input input-sm mono grow" style="min-width:220px;" placeholder="粘贴哈希：SHA-256 / AutoV3 / AutoV2…" value="${escapeAttr(initialQuery || (item && item._hashLookupQuery) || '')}">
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
        box.innerHTML = `<div class="flex gap-8 small muted" style="margin-top:8px;"><span class="spinner"></span>正在通过配置的网络源反查哈希…</div>`;
        try {
          const res = await api('online/hash-info', { hash: h });
          if (!res.ok || !res.info) {
            box.innerHTML = `<div class="banner-note banner-orange" style="margin-bottom:0;margin-top:8px;">${icon('info', 15)}<div>${escapeHtml(res.error || '未在 CivitAI 找到该哈希对应的模型（部分站外自训模型或私有哈希不会收录）。')}</div></div>`;
            return;
          }
          const inf = res.info;
          box.innerHTML = `
            <div class="flex wrap gap-12" style="background:var(--bg-fill);border-radius:10px;padding:12px 14px;align-items:center;margin-top:8px;">
              <div class="grow">
                <div class="bold">${escapeHtml(inf.model_name || '未知模型')} ${inf.version_name ? `<span class="muted small">· ${escapeHtml(inf.version_name)}</span>` : ''}</div>
                <div class="tiny muted mt-8" style="margin-top:4px;">底模：<span class="badge badge-blue">${escapeHtml(inf.base_model || '未知')}</span>${inf.model_type ? ` <span class="badge badge-mint">${escapeHtml(inf.model_type)}</span>` : ''}</div>
              </div>
              ${(item && inf.model_id) ? `<button class="btn btn-secondary btn-sm" type="button" id="btn-hash-bind-card">${icon('check', 12)}关联到当前模型</button>` : ''}
              ${(item && item.path) ? `<button class="btn btn-secondary btn-sm" type="button" id="btn-hash-add-cmp" title="把查到的在线模型加入对比表">+ 对比</button>` : ''}
              ${inf.web_url ? `<button class="btn btn-outline btn-sm" type="button" id="btn-open-hash-model">${icon('external-link', 12)}打开模型页</button>` : ''}
            </div>
          `;
          box.querySelector('#btn-open-hash-model')?.addEventListener('click', () => {
            ctx.openExternal('web', inf.web_url).catch(e => toast(e.message, 'error'));
          });
          box.querySelector('#btn-hash-add-cmp')?.addEventListener('click', () => {
            addOnlineCardToCompare({ ...inf, model_name: inf.model_name || '在线模型' }, { ctx });
          });
          box.querySelector('#btn-hash-bind-card')?.addEventListener('click', (ev) => {
            close();
            bindToCurrentModel(item, document.getElementById('content') || document.body, ctx, {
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

// 在线资料查到后，后台用最新的本地缓存卡片重新做一次本地结构识别（让 CivitAI baseModel 生态细分如 Illustrious 立即生效）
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
      const liveContent = document.getElementById('content');
      if (liveContent && state.activePath === item.path && (state.activeTab === 'overview' || state.activeTab === 'training')) {
        if (ctx && typeof ctx.renderActiveView === 'function') ctx.renderActiveView();
      }
    }
  } catch (_) {}
}

function renderCardArea(area, item, card, ctx) {
  const ol = item.online;
  if (!card) {
    if (ol.status === 'loading') {
      area.innerHTML = `
        <div class="card empty-state" style="padding:48px 20px;">
          <div class="spinner" style="width:28px;height:28px;border-width:3px;margin-bottom:16px;"></div>
          <div class="bold">正在查询模型资料…</div>
          <div class="tiny muted mt-8">${escapeHtml(ol.msg || '优先使用 SHA-256，失败后自动尝试 AutoV3 与镜像源。')}</div>
        </div>
      `;
    } else if (ol.error) {
      const isNetErr = !!ol.networkError;
      area.innerHTML = `
        <div class="card empty-state" style="padding:36px 20px 28px;">
          <div style="color:var(--orange-text);margin-bottom:12px;">${icon(isNetErr ? 'alert-triangle' : 'globe', 36)}</div>
          <div class="bold" style="font-size:15px;">${isNetErr ? '未能连上在线数据源（网络 / 代理异常）' : '未按哈希匹配到 CivitAI 模型'}</div>
          <div class="small muted mt-8" style="max-width:640px;line-height:1.65;">${escapeHtml(ol.error)}</div>
          ${ol.attempts && ol.attempts.length ? `
            <div class="mt-12" style="max-width:640px;margin-left:auto;margin-right:auto;text-align:left;background:var(--bg-fill);border-radius:10px;padding:10px 14px;">
              <div class="tiny bold tertiary mb-8">各数据源实际返回情况：</div>
              ${ol.attempts.map(a => `<div class="tiny tertiary" style="line-height:1.6;overflow-wrap:anywhere;">· ${escapeHtml(typeof a === 'string' ? a : JSON.stringify(a))}</div>`).join('')}
            </div>
          ` : ''}
          <div class="flex gap-8 mt-16" style="justify-content:center;flex-wrap:wrap;">
            <button class="btn btn-primary btn-sm" type="button" id="empty-retry-btn">${icon('refresh', 13)}重试哈希查询</button>
            <button class="btn btn-secondary btn-sm" type="button" id="empty-settings-btn">检查网络 / 代理设置</button>
          </div>
          <div class="tiny tertiary mt-12">不想折腾哈希与代理？直接使用下方「按名称搜索」或「粘贴链接」也能获取资料 ↓</div>
        </div>
      `;
      area.querySelector('#empty-retry-btn')?.addEventListener('click', () => {
        if (item.hashes.autov3 || item.hashes.sha256) ctx.runOnlineLookup(item, true);
        else ctx.ensureHashAndLookup(item, true);
      });
      area.querySelector('#empty-settings-btn')?.addEventListener('click', () => ctx.openSettings('network'));
    } else {
      area.innerHTML = `
        <div class="card empty-state" style="padding:42px 20px;">
          <div style="color:var(--accent-bright);margin-bottom:12px;">${icon('globe', 36)}</div>
          <div class="bold" style="font-size:15px;">查询 CivitAI 与 Arc En Ciel 资料</div>
          <div class="small muted mt-8" style="max-width:500px;">按文件哈希匹配 CivitAI 与 Arc En Ciel 卡片，成功后自动缓存供离线查看。</div>
          <div class="flex gap-8 mt-16" style="justify-content:center;">
            <button class="btn btn-primary" type="button" id="idle-lookup-btn">${icon('globe', 14)}立即查询</button>
          </div>
          ${item.online.not_found ? `<div class="tiny tertiary mt-12">提示：上一次查询未找到该哈希（可能为本地自训或合并模型）。</div>` : ''}
        </div>
      `;
      area.querySelector('#idle-lookup-btn')?.addEventListener('click', () => {
        if (item.hashes.autov3 || item.hashes.sha256) ctx.runOnlineLookup(item, false);
        else ctx.ensureHashAndLookup(item, false);
      });
    }
    return;
  }

  // 有卡片数据
  const images = Array.isArray(card.images) ? card.images : [];
  const idx = Math.min(item._onlineImgIdx || 0, Math.max(0, images.length - 1));
  const curImg = images[idx] || null;
  const blurNsfw = state.config.nsfwBlur !== false && curImg && curImg.nsfw && !item._nsfwRevealed;

  const isBound = !!(ol.bound || card._manual_bound);
  const hashKindLabel = card.used_hash_kind === 'sha256' ? 'SHA-256'
    : (card.used_hash_kind === 'autov3' ? 'AutoV3' : (card.used_hash_kind === 'hash_lookup' ? '哈希' : '手动关联'));
  const srcClass = card.source_key === 'arcenciel' ? 'badge-mint' : (String(card.source_key).includes('mirror') ? 'badge-lavender' : 'badge-blue');
  const stats = card.stats || {};

  area.innerHTML = `
    ${(ol.fromCache || card._fromInitialCache || ol.stale) ? `<div class="tiny tertiary mb-8" style="display:flex;align-items:center;gap:5px;">${icon('shield', 12)}<span>${ol.stale ? '离线 / 联网未成功，展示本地缓存卡片。' : '本地缓存卡片（点右上角「在线查询 / 刷新」可更新）。'}</span></div>` : ''}

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">
          <span class="card-title-icon">${icon('globe', 16)}</span>
          <span class="badge ${srcClass}">${escapeHtml(card.source_label || 'CivitAI')}</span>
          ${isBound ? `<span class="badge badge-mint">手动关联</span>` : `<span class="badge badge-gray">匹配方式：${hashKindLabel}</span>`}
          ${card.model_type ? `<span class="badge badge-mint">${escapeHtml(card.model_type)}</span>` : ''}
          ${card.model_nsfw ? `<span class="badge badge-orange">NSFW 模型</span>` : ''}
        </h3>
        <div class="card-actions">
          <button class="btn btn-secondary btn-sm" type="button" id="ol-add-compare">${icon('columns', 13)}加入对比</button>
          ${isBound ? `<button class="btn btn-ghost btn-sm" type="button" id="ol-unbind-btn" title="解除手动关联，恢复按文件哈希自动匹配">解除关联</button>` : ''}
          ${card.web_url ? `<button class="btn btn-outline btn-sm" type="button" id="ol-open-web" title="在浏览器打开 CivitAI 原网页">${icon('external-link', 13)}网页</button>` : ''}
          <button class="btn btn-ghost btn-sm btn-icon" type="button" id="ol-card-more" title="更多操作（原始 JSON / 下载封面）">⋯</button>
        </div>
      </div>

      <div class="online-card-grid">
        <div>
          <div class="online-media-main" id="ol-main-media">
            ${curImg ? (
              curImg.is_video ? `
                <video src="${escapeAttr(curImg.url)}" controls loop muted autoplay playsinline ${blurNsfw ? 'class="img-blurred"' : ''}></video>
              ` : `
                <img src="${escapeAttr(onlineImageUrl(curImg.url, 960))}" alt="${escapeAttr(card.model_name)}" class="${blurNsfw ? 'img-blurred' : ''}" id="ol-main-img" style="cursor:zoom-in;" onerror="this.style.display='none';var p=this.parentElement;if(p&&!p.querySelector('.img-err-tip')){var v=p.querySelector('.nsfw-veil');if(v)v.style.display='none';var d=document.createElement('div');d.className='img-err-tip small muted';d.style.padding='16px';d.style.textAlign='center';d.textContent='预览图床暂时连接超时，可点上方「在线查询 / 刷新」重试，或点「打开原网页」查看';p.appendChild(d);}">
              `
            ) : `<div class="muted small">该版本没有公开预览图</div>`}
            ${blurNsfw ? `
              <div class="nsfw-veil" id="ol-nsfw-veil" title="点击显示此预览图">
                ${icon('eye-off', 30)}
                <span>点击显示预览图（NSFW 已模糊保护）</span>
              </div>
            ` : ''}
          </div>
          ${images.length > 1 ? `
            <div class="thumb-strip">
              ${images.slice(0, 20).map((im, i) => `
                <div class="thumb-mini ${i === idx ? 'active' : ''}" data-img-idx="${i}" title="预览图 ${i + 1}">
                  ${im.is_video
                    ? `<div style="width:100%;height:100%;display:flex;align-items:center;justify-content:center;font-size:10px;color:var(--text-secondary);">视频</div>`
                    : `<img src="${escapeAttr(onlineImageUrl(im.url, 120))}" loading="lazy" style="${im.nsfw && state.config.nsfwBlur !== false && !item._nsfwRevealed ? 'filter:blur(8px);' : ''}" onerror="this.style.display='none'">`}
                </div>
              `).join('')}
            </div>
          ` : ''}
          <div class="flex wrap gap-8 mt-12">
            ${curImg && !curImg.is_video ? `
              <button class="btn btn-secondary btn-sm" type="button" id="ol-save-cover">${icon('download', 13)}保存封面到模型旁</button>
            ` : ''}
            ${curImg && !curImg.is_video ? `<button class="btn btn-ghost btn-sm" type="button" id="ol-lightbox">${icon('image', 13)}查看大图</button>` : ''}
          </div>
        </div>

        <div>
          <div style="font-family:var(--font-display);font-size:20px;font-weight:700;letter-spacing:-0.3px;line-height:1.3;">${escapeHtml(card.model_name || item.info.stem)}</div>
          ${card.version_name ? `<div class="muted small mt-8">版本：${escapeHtml(card.version_name)}</div>` : ''}

          <div class="flex wrap gap-8 mt-12 mb-12">
            ${card.base_model ? `<span class="badge badge-blue">底模：${escapeHtml(card.base_model)}</span>` : ''}
            ${card.model_type ? `<span class="badge badge-gray">${escapeHtml(card.model_type)}</span>` : ''}
            ${card.published_at ? `<span class="badge badge-gray">发布：${escapeHtml(String(card.published_at).slice(0, 10))}</span>` : ''}
          </div>

          ${card.author_name ? `
            <div class="flex gap-8 mb-12" style="align-items:center;">
              ${card.author_avatar ? `<img src="${escapeAttr(onlineImageUrl(card.author_avatar, 80))}" style="width:30px;height:30px;border-radius:50%;object-fit:cover;" onerror="this.style.display='none'">` : ''}
              <span class="small muted">作者</span>
              <span class="small bold">${escapeHtml(card.author_name)}</span>
            </div>
          ` : ''}

          <div class="stat-grid mb-12" style="grid-template-columns:repeat(4,minmax(0,1fr));">
            <div class="stat-box"><div class="stat-label">下载量</div><div class="stat-value">${formatNum(stats.download_count)}</div></div>
            <div class="stat-box"><div class="stat-label">点赞 / 喜欢</div><div class="stat-value">${formatNum(stats.likes)}</div></div>
            <div class="stat-box"><div class="stat-label">评分</div><div class="stat-value">${stats.rating ? Number(stats.rating).toFixed(1) + ' ★' : '—'}</div></div>
            <div class="stat-box"><div class="stat-label">收藏</div><div class="stat-value">${formatNum(stats.collected_count)}</div></div>
          </div>

          <div class="mt-16">
            <div class="flex mb-8" style="justify-content:space-between;">
              <span class="small bold">官方触发词 <span class="tertiary">(trainedWords)</span></span>
              <div class="flex gap-6">
                <button class="btn btn-ghost btn-sm" type="button" id="ol-copy-tw">复制全部</button>
                <button class="btn btn-secondary btn-sm" type="button" id="ol-load-tw">装入拼装栏</button>
              </div>
            </div>
            ${card.trained_words && card.trained_words.length ? `
              <div class="flex wrap gap-8">
                ${card.trained_words.map(w => `<span class="tag-pill candidate" data-copy-tw="${escapeAttr(w)}" style="cursor:pointer;" title="点击复制">${escapeHtml(w)}</span>`).join('')}
              </div>
            ` : `<div class="small tertiary">该版本作者未填写 trainedWords（可参考「标签与提示词」中的覆盖率触发词候选）。</div>`}
          </div>

          ${card.tags && card.tags.length ? `
            <div class="mt-16">
              <div class="tiny muted mb-8">模型分类标签（点击复制）：</div>
              <div class="flex wrap gap-6">${card.tags.slice(0, 24).map(t => `<span class="badge badge-gray" style="cursor:pointer;" data-copy-civ-tag="${escapeAttr(t)}">${escapeHtml(t)}</span>`).join('')}</div>
            </div>
          ` : ''}
        </div>
      </div>
    </div>

    ${card.description ? `
      <details class="fold-card">
        <summary><span>模型作者介绍（点击展开纯文本）</span><span class="tiny tertiary">${card.description.length} 字</span></summary>
        <div class="fold-content">
          <div class="small muted selectable" style="white-space:pre-wrap;line-height:1.7;">${escapeHtml(card.description)}</div>
        </div>
      </details>
    ` : ''}

    <details class="fold-card">
      <summary><span>原始返回 JSON（归一化卡片数据）</span><span class="tiny tertiary">${icon('chevron-down', 14)}</span></summary>
      <div class="fold-content">
        <div class="code-block" style="max-height:440px;white-space:pre;">${highlightJson(JSON.stringify(card, null, 2))}</div>
      </div>
    </details>
  `;

  // 事件绑定
  area.querySelector('#ol-unbind-btn')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '解除手动关联？',
      message: '解除后将恢复按文件哈希自动匹配 CivitAI（手动关联的记录会被清除）。',
      confirmText: '解除关联',
      cancelText: '取消',
    });
    if (!ok) return;
    try {
      await api('online/unbind', { path: item.path, sha256: item.hashes.sha256 || '' });
      item.online = { status: 'idle', card: null, fromCache: false, stale: false, bound: false, error: '', msg: '' };
      item.info.cached_online = null;
      toast('已解除手动关联，恢复按哈希匹配', 'success');
      const rootContainer = area.closest('#content') || document.getElementById('content') || area;
      renderOnlineView(rootContainer, item, ctx);
      if (item.hashes.sha256 || item.hashes.autov3) await ctx.runOnlineLookup(item, true);
    } catch (e) {
      toast(`解除失败：${e.message}`, 'error');
    }
  });

  area.querySelector('#ol-open-web')?.addEventListener('click', () => {
    ctx.openExternal('web', card.web_url).catch(e => toast(`打开网页失败：${e.message}`, 'error'));
  });

  area.querySelector('#ol-add-compare')?.addEventListener('click', (ev) => {
    addOnlineCardToCompare(card, { ctx, silent: false });
  });

  area.querySelector('#ol-card-more')?.addEventListener('click', (ev) => {
    openDropdownMenu(ev.currentTarget, [
      { label: '查看原始 JSON', icon: 'code', onClick: () => openCardJsonModal(card) },
      curImg ? { label: '下载当前封面到模型目录', icon: 'download', onClick: () => { const sb = area.querySelector('#ol-save-cover'); if (sb) sb.click(); else downloadCoverInline(item, curImg); } } : null,
      { separator: true },
      { label: '反查其它哈希…', icon: 'search', onClick: () => openHashLookupModal(item, ctx) },
    ].filter(Boolean), { align: 'right' });
  });

  area.querySelector('#ol-nsfw-veil')?.addEventListener('click', () => {
    item._nsfwRevealed = true;
    renderCardArea(area, item, card, ctx);
  });

  area.querySelector('#ol-main-img')?.addEventListener('click', () => {
    if (curImg && !curImg.nsfw) showImageLightbox(onlineImageUrl(curImg.url, 0), card.model_name);
    else showImageLightbox(onlineImageUrl(curImg.url, 0), card.model_name + '（在线高清预览）');
  });

  area.querySelector('#ol-lightbox')?.addEventListener('click', () => {
    if (curImg) showImageLightbox(onlineImageUrl(curImg.url, 0), card.model_name);
  });

  area.querySelectorAll('[data-img-idx]').forEach(el => {
    el.addEventListener('click', () => {
      item._onlineImgIdx = parseInt(el.getAttribute('data-img-idx'), 10);
      renderCardArea(area, item, card, ctx);
    });
  });

  area.querySelector('#ol-save-cover')?.addEventListener('click', async () => {
    if (!curImg) return;
    const btn = area.querySelector('#ol-save-cover');
    btn.disabled = true;
    try {
      const res = await api('companions/download-cover', { path: item.info.path, image_url: curImg.url });
      if (res.ok === false) throw new Error(res.error || '保存失败');
      if (res.companions && item.info) item.info.companions = res.companions;
      item.info = { ...item.info, companions: res.companions || item.info.companions };
      toast('封面已保存到模型目录（同名图片已自动避免覆盖）', 'success', 4200, res.saved_path);
    } catch (e) {
      toast(`保存封面失败：${e.message}`, 'error', 4200);
      btn.disabled = false;
    }
  });

  const twText = (card.trained_words || []).join(', ');
  area.querySelector('#ol-copy-tw')?.addEventListener('click', () => {
    if (!twText) { toast('暂无官方触发词可复制', 'info'); return; }
    copyText(twText, false, '官方触发词');
  });
  area.querySelector('#ol-load-tw')?.addEventListener('click', () => {
    if (!card.trained_words || !card.trained_words.length) { toast('暂无官方触发词', 'info'); return; }
    const added = ctx.mergeTagsIntoPrompt(item, card.trained_words);
    toast(`已合并 ${added} 个官方触发词到拼装栏`, 'success');
  });

  area.querySelectorAll('[data-copy-tw]').forEach(el => {
    el.addEventListener('click', () => copyText(el.getAttribute('data-copy-tw'), false, '触发词 '));
  });
  area.querySelectorAll('[data-copy-civ-tag]').forEach(el => {
    el.addEventListener('click', () => copyText(el.getAttribute('data-copy-civ-tag'), false, '标签 '));
  });
}

function openCardJsonModal(card) {
  const text = JSON.stringify(card, null, 2);
  openModal({
    title: '归一化模型卡片 JSON',
    size: 'lg',
    bodyHTML: `<div class="code-block" style="max-height:60vh;white-space:pre;">${highlightJson(text)}</div>`,
    footerHTML: `<button class="btn btn-secondary" type="button" id="j-copy">${icon('copy', 13)}复制 JSON</button><button class="btn btn-primary" type="button" id="j-close">关闭</button>`,
    onMount: (r, close) => {
      r.querySelector('#j-copy').addEventListener('click', () => copyText(text, false, 'JSON'));
      r.querySelector('#j-close').addEventListener('click', () => close());
    },
  });
}

async function downloadCoverInline(item, curImg) {
  try {
    const res = await api('companions/download-cover', { path: item.info.path, image_url: curImg.url });
    if (res.ok === false) throw new Error(res.error || '保存失败');
    if (res.companions && item.info) item.info = { ...item.info, companions: res.companions };
    toast('封面已保存到模型目录', 'success', 3200, res.saved_path);
  } catch (e) {
    toast(`保存封面失败：${e.message}`, 'error');
  }
}

// ============================ 按名称搜索 / 粘贴链接手动关联 ============================ 

function cleanStemForSearch(stem) {
  let s = String(stem || '').trim();
  if (!s) return '';
  // 去掉常见 epoch / step / 序号后缀与版本后缀，保留模型核心名称
  s = s.replace(/[_\-\s]*(?:epoch|ep|step|s)[-_ ]?\d+(?=$|[._\-])/ig, ' ');
  s = s.replace(/[_\-]\d{4,6}$/g, ' ');
  s = s.replace(/[_\-\s]*[vV]\d+(?:\.\d+)*$/g, ' ');
  s = s.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
  return s || String(stem || '').trim();
}

function manualMatchBodyHtml(item) {
  const stem = item.info.stem || '';
  const cleanQ = cleanStemForSearch(stem);
  const metaTitle = String((item.info.raw_metadata || {})['modelspec.title'] || '').trim();
  const defaultQ = (item._olSearchQuery !== undefined && item._olSearchQuery !== null) ? item._olSearchQuery : (cleanQ || stem);

  const chips = [];
  if (cleanQ && cleanQ !== defaultQ) chips.push({ label: `精简名「${cleanQ}」`, val: cleanQ });
  if (stem && stem !== cleanQ) chips.push({ label: `文件名「${stem.slice(0, 26)}${stem.length > 26 ? '…' : ''}」`, val: stem });
  const shortTitle = metaTitle.length > 22 ? metaTitle.slice(0, 22).replace(/[([（·\s\-—:：]+$/, '') + '…' : metaTitle;
  if (metaTitle && metaTitle !== cleanQ && metaTitle !== stem) chips.push({ label: `模型内嵌标题「${shortTitle}」`, val: metaTitle });

  return `
    <div style="padding-top:12px;border-top:1px solid var(--border-hairline);margin-top:4px;">
      <div class="flex items-center gap-8 mb-8">
        <span class="badge badge-blue">方式一</span>
        <span class="bold small">按名称搜索 CivitAI 并手动关联</span>
      </div>
      <div class="flex gap-8" style="flex-wrap:nowrap;">
        <input type="text" id="ol-search-input" class="input input-sm grow" placeholder="输入模型英文名、角色名或作者名（可尝试去掉版本号/后缀）" value="${escapeAttr(defaultQ)}">
        <button class="btn btn-primary btn-sm" type="button" id="ol-search-btn">${icon('search', 13)}搜索 CivitAI</button>
      </div>
      ${chips.length ? `<div class="flex wrap gap-8 mt-8" style="margin-top:8px;align-items:center;">
        <span class="tiny tertiary">换个关键词试试：</span>
        ${chips.map(c => `<button class="tag-pill candidate" type="button" data-quick-val="${escapeAttr(c.val)}" style="cursor:pointer;font-size:11px;" title="点击用此关键词立即搜索">${escapeHtml(c.label)}</button>`).join('')}
      </div>` : ''}
      <div id="ol-search-results" class="mt-12"></div>
    </div>

    <div style="padding-top:16px;border-top:1px solid var(--border-hairline);margin-top:16px;">
      <div class="flex items-center gap-8 mb-8">
        <span class="badge badge-mint">方式二</span>
        <span class="bold small">直接粘贴 CivitAI 链接或模型 ID（最准确，推荐）</span>
      </div>
      <div class="flex gap-8" style="flex-wrap:nowrap;">
        <input type="text" id="ol-ref-input" class="input input-sm mono grow" placeholder="如 https://civitai.com/models/122359?modelVersionId=132364 或直接输入模型数字 ID" value="${escapeAttr(item._olRefValue || '')}">
        <button class="btn btn-secondary btn-sm" type="button" id="ol-ref-btn">${icon('globe', 13)}获取并关联</button>
      </div>
      <div class="tiny tertiary mt-8">支持带 modelVersionId 的官方或镜像站链接，关联关系永久本地记住。</div>
    </div>
  `;
}

function renderSearchResultsHtml(itemsArr, errMsg, sourceLabel, searching) {
  if (searching) {
    return `<div class="flex items-center gap-8 small muted" style="padding:12px 4px;"><span class="spinner"></span>正在搜索 CivitAI 模型库（若官方接口不通会自动尝试镜像源）…</div>`;
  }
  if (errMsg) {
    return `<div class="banner-note banner-orange" style="margin:0;">
      ${icon('alert-triangle', 15)}
      <div style="flex:1;">
        <div>搜索接口暂时连不上：${escapeHtml(errMsg)}</div>
        <div class="tiny tertiary mt-8" style="margin-top:4px;">提示：搜索接口同样需要联网。如果官方被墙而镜像也不通，请检查「设置 → 网络与数据源」中代理是否开启，或在已开启浏览器代理的情况下直接复制网页链接用下方「方式二」重试。</div>
      </div>
    </div>`;
  }
  if (!itemsArr) return '';
  if (!itemsArr.length) {
    return `<div class="small muted" style="padding:10px 4px;">没有搜到相关模型。试试缩短关键词（例如去掉 SDXL、LoRA、v1.0、作者前缀或序号，只搜核心角色/服装名），或者改用下方「粘贴链接」。</div>`;
  }
  const blurOn = state.config.nsfwBlur !== false;
  return `
    <div class="flex justify-between items-center mb-8" style="margin-bottom:8px;">
      <span class="tiny muted">共找到 ${itemsArr.length} 个候选（来源：${escapeHtml(sourceLabel || 'CivitAI')}）——请核对封面与触发词后点「关联」</span>
    </div>
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(280px,1fr));gap:10px;">
      ${itemsArr.map((it, idx) => {
        const nsfwThumb = blurOn && !!it.nsfw;
        const thumbSrc = it.thumb_url && !it.is_video ? onlineImageUrl(it.thumb_url, 150) : '';
        return `
          <div style="display:flex;gap:10px;padding:10px;border:1px solid var(--border-hairline);border-radius:12px;background:var(--bg-fill);">
            <div style="width:62px;height:76px;flex-shrink:0;border-radius:8px;overflow:hidden;background:var(--bg-fill);position:relative;display:flex;align-items:center;justify-content:center;">
              ${thumbSrc
                ? `<img src="${escapeAttr(thumbSrc)}" alt="" loading="lazy" style="width:100%;height:100%;object-fit:cover;${nsfwThumb ? 'filter:blur(14px);transform:scale(1.2);' : ''}" title="${nsfwThumb ? 'NSFW 缩略图已模糊保护' : ''}" onerror="this.style.display='none';if(!this.parentElement.querySelector('span')){var s=document.createElement('span');s.className='tiny tertiary';s.textContent='图床超时';this.parentElement.appendChild(s);}">`
                : `<span class="tiny tertiary">${it.is_video ? '视频' : '无预览'}</span>`}
            </div>
            <div style="flex:1;min-width:0;display:flex;flex-direction:column;gap:4px;">
              <div class="bold small" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeAttr(it.model_name + (it.version_name ? ' · ' + it.version_name : ''))}">${escapeHtml(it.model_name)}</div>
              <div class="tiny muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeAttr(it.version_name)}">版本：${escapeHtml(it.version_name || '最新')}${it.version_count > 1 ? `（共 ${it.version_count} 版）` : ''}</div>
              <div class="flex gap-8 wrap" style="gap:4px;">
                ${it.base_model ? `<span class="badge badge-blue" style="font-size:10px;padding:1px 6px;">${escapeHtml(it.base_model)}</span>` : ''}
                ${it.model_type ? `<span class="badge badge-mint" style="font-size:10px;padding:1px 6px;">${escapeHtml(it.model_type)}</span>` : ''}
                ${it.download_count ? `<span class="tiny tertiary">↓ ${formatNum(it.download_count)}</span>` : ''}
              </div>
              ${it.trained_words && it.trained_words.length ? `<div class="tiny tertiary" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeAttr(it.trained_words.join(', '))}">触发词：${escapeHtml(it.trained_words.slice(0, 2).join(', '))}</div>` : ''}
              <div class="flex gap-8" style="margin-top:auto;padding-top:4px;flex-wrap:wrap;gap:4px;">
                <button class="btn btn-primary btn-sm" type="button" data-bind-idx="${idx}" style="font-size:11px;padding:4px 10px;">${icon('check', 12)}关联此模型</button>
                <button class="btn btn-outline btn-sm" type="button" data-compare-idx="${idx}" style="font-size:11px;padding:4px 8px;" title="把此在线模型作为在线列加入对比表">+ 对比</button>
                <button class="btn btn-ghost btn-sm" type="button" data-web-idx="${idx}" style="font-size:11px;padding:4px 6px;" title="在浏览器中打开网页核对封面与详情">网页</button>
              </div>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;
}

function refreshSearchBox(manualEl, item, ctx) {
  const box = manualEl.querySelector('#ol-search-results');
  if (!box) return;
  box.innerHTML = renderSearchResultsHtml(item._olSearchResults, item._olSearchError, item._olSearchSource, !!item._olSearching);
  box.querySelectorAll('[data-bind-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-bind-idx'), 10);
      const it = item._olSearchResults && item._olSearchResults[idx];
      if (!it) return;
      bindToCurrentModel(item, document.getElementById('content') || document.body, ctx, {
        model_id: it.model_id,
        version_id: it.version_id,
        btn,
      });
    });
  });
  box.querySelectorAll('[data-compare-idx]').forEach(btn => {
    btn.addEventListener('click', () => {
      const idx = parseInt(btn.getAttribute('data-compare-idx'), 10);
      const it = item._olSearchResults && item._olSearchResults[idx];
      if (!it) return;
      addOnlineCardToCompare(it, { ctx });
      btn.textContent = '已加入 ✓';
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

// 只刷新当前仍挂载在页面上的搜索结果区，避免后台 lookup 重绘后更新到已脱离 DOM 的旧节点
function refreshLiveSearchBox(item, ctx, fallbackEl) {
  if (state.activePath === item.path && state.activeTab === 'online') {
    const liveManual = document.getElementById('online-manual-area');
    if (liveManual && liveManual.isConnected) {
      refreshSearchBox(liveManual, item, ctx);
      return;
    }
  }
  if (fallbackEl && fallbackEl.isConnected) refreshSearchBox(fallbackEl, item, ctx);
}

async function runModelSearch(manualEl, item, ctx, qOverride) {
  const liveInput = (state.activePath === item.path && document.getElementById('ol-search-input')) || (manualEl && manualEl.querySelector('#ol-search-input'));
  const q = (qOverride !== undefined ? qOverride : (liveInput ? liveInput.value : '')).trim();
  if (!q) { toast('请先输入搜索关键词', 'warn'); return; }
  if (liveInput) liveInput.value = q;
  const seq = (item._olSearchSeq = (item._olSearchSeq || 0) + 1);
  item._olSearchQuery = q;
  item._olSearching = true;
  item._olSearchError = '';
  refreshLiveSearchBox(item, ctx, manualEl);
  try {
    const r = await api('online/search', { query: q, limit: 12 });
    if (seq !== item._olSearchSeq) return; // 已有更新的搜索请求，丢弃过期响应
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

async function bindToCurrentModel(item, container, ctx, { model_id, version_id, ref, btn }) {
  const origHtml = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = `<span class="spinner"></span>获取中…`; }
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
        msg: '已按你手动关联的模型展示卡片与官方触发词（关联已记住，重启后依然有效）。',
        lastSha256: item.hashes.sha256 || '',
        lastAutov3: item.hashes.autov3 || '',
      };
      if (item.info) item.info.cached_online = r.card;
      item._onlineImgIdx = 0;
      item._nsfwRevealed = false;
      toast(`已关联到「${r.card.model_name} · ${r.card.version_name || ''}」`, 'success');
      // 使用当前挂载的 #content 重绘；若用户已切到别的模型则不抢占视图
      const liveContent = document.getElementById('content');
      if (liveContent && state.activePath === item.path && state.activeTab === 'online') {
        renderOnlineView(liveContent, item, ctx);
      }
      refreshAnalysisWithOnlineCard(item, ctx);
      // 若当前在标签页，后续切换过去会自动带上新的官方触发词
    } else {
      toast((r && r.error) || '获取模型详情失败，请检查链接或网络', 'error');
      if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
    }
  } catch (e) {
    toast(`关联失败：${e.message}`, 'error');
    if (btn) { btn.disabled = false; btn.innerHTML = origHtml; }
  }
}

function renderManualArea(manualEl, item, ctx) {
  if (!manualEl) return;
  const hasCard = !!(item.online.card || item.info.cached_online);
  const bodyHtml = manualMatchBodyHtml(item);
  manualEl.innerHTML = hasCard
    ? `<details class="fold-card" id="manual-match-fold">
         <summary><span style="display:inline-flex;align-items:center;gap:8px;">${icon('search', 14)}<span>哈希匹配错了，或者想换张卡片？展开手动搜索 / 关联其他模型版本</span></span><span class="tiny tertiary">点击展开</span></summary>
         <div class="fold-content">${bodyHtml}</div>
       </details>`
    : `<div class="card">
         <div class="card-header" style="padding-bottom:6px;">
           <h3 class="card-title"><span class="card-title-icon">${icon('sparkles', 16)}</span><span>手动匹配在线资料（无需哈希一致也能查到）</span></h3>
         </div>
         <div style="padding:0 18px 16px;">${bodyHtml}</div>
       </div>`;

  const searchBtn = manualEl.querySelector('#ol-search-btn');
  const searchInput = manualEl.querySelector('#ol-search-input');
  const doSearch = () => runModelSearch(manualEl, item, ctx);
  searchBtn?.addEventListener('click', doSearch);
  searchInput?.addEventListener('input', () => { item._olSearchQuery = searchInput.value; });
  searchInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSearch(); } });

  manualEl.querySelectorAll('[data-quick-val]').forEach(chip => {
    chip.addEventListener('click', () => {
      const q = (chip.getAttribute('data-quick-val') || '').trim();
      if (q) runModelSearch(manualEl, item, ctx, q);
    });
  });

  const refBtn = manualEl.querySelector('#ol-ref-btn');
  const refInput = manualEl.querySelector('#ol-ref-input');
  const doRef = () => {
    const refVal = refInput ? refInput.value.trim() : '';
    item._olRefValue = refVal;
    if (!refVal) { toast('请先粘贴 CivitAI 模型链接或数字 ID', 'warn'); return; }
    bindToCurrentModel(item, document.getElementById('content') || document.body, ctx, { ref: refVal, btn: refBtn });
  };
  refBtn?.addEventListener('click', doRef);
  refInput?.addEventListener('input', () => { item._olRefValue = refInput.value; });
  refInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doRef(); } });

  // 若此前已有搜索结果，恢复渲染（切换标签页或点图再回来也不丢）
  if (item._olSearchResults || item._olSearchError || item._olSearching) {
    refreshSearchBox(manualEl, item, ctx);
  }
}
