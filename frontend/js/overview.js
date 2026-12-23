// 概览视图（精简版）：只聚焦「这是谁、属于哪个家族/类型、核心指标、封面」与「作者触发词 / 备注」轻卡

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, showImageLightbox, copyText } from './ui.js';
import { localImageUrl } from './api.js';
import { openCategoryModal, openFamilyModal, openTrainBaseModal, categoryBadgeClass, familyBadgeClass, trainBaseChipClass, baseHashQuickBtnHtml, baseHashInlineResultHtml, runBaseHashQuickLookup, bindBaseHashInlineActions } from './taxonomy.js';

export { familyBadgeClass as baseBadgeClass } from './taxonomy.js';

function confBadge(conf) {
  if (conf === 'stated') return `<span class="badge badge-green">资料标明</span>`;
  if (conf === 'high') return `<span class="badge badge-blue">高置信</span>`;
  if (conf === 'medium') return `<span class="badge badge-apricot">中置信</span>`;
  return `<span class="badge badge-gray">参考推断</span>`;
}

export function renderOverview(container, item, ctx) {
  const info = item.info;
  const a = info.analysis || {};
  const c = info.companions || {};
  const imgUrl = c.image_path ? localImageUrl(c.image_path, 512, c.image_mtime || 0) : '';
  const title = a.model_title || info.stem;
  const cat = a.category || '未分类';

  const tbi = a.train_base_info || {};
  const trainBaseText = a.train_base || '';
  const isLLLite = a.patch_kind === 'Anima-LLLite';
  const subnoteHtml = a.display_subnote ? `<span class="fam-sub">${escapeHtml(a.display_subnote)}</span>` : '';
  const baseBadgeHtml = `<span class="fam-sub-wrap"><span class="badge ${familyBadgeClass(a.base_family)} tr-click-badge" id="ov-badge-base" title="点击手动指定底模家族（官方标签）或查看推断依据">${escapeHtml(a.base_family || '未知架构')}${icon('edit', 11)}${subnoteHtml}</span></span>`;
  const tbTitle = isLLLite
    ? 'Anima LLLite 补丁加载位置：ComfyUI/models/model_patches/（Load Model Patch 节点）'
    : `训练基底（特调 Checkpoint）：${trainBaseText ? escapeHtml(trainBaseText) + (tbi.is_manual ? '（手动指定）' : (tbi.source_label ? `（${tbi.source_label}）` : '')) : '未识别，点击查看或设置'}`;

  const dimShow = (a.rank ? String(a.rank) : null) || (a.rank_from_meta ? String(a.rank_from_meta) : null) || '—';
  const alphaShow = (a.alpha !== null && a.alpha !== undefined && a.alpha !== '') ? String(a.alpha) : '未记录';
  const statCards = [
    { label: '网络类型', value: a.network_type || '未知', hint: isLLLite ? '模型补丁' : (a.has_conv_lora ? `卷积模块 ${a.conv_module_count} 个` : (a.is_adapter ? '低秩适配' : '权重文件')) },
    { label: 'Rank / Dim', value: dimShow, hint: a.rank ? (a.rank_mixed ? '张量实测（混合主秩）' : '张量实测') : (a.rank_from_meta ? '内嵌记录' : '未记录') },
    { label: 'Alpha', value: alphaShow, hint: a.alpha_source || '内嵌未记录' },
    { label: 'LoRA 参数量', value: a.adapter_param_text || '—', hint: '按矩阵维度统计' },
    { label: '张量数量', value: String(info.tensor_count || a.tensor_count || 0), hint: `${Object.keys(a.dtype_counts || {}).join(' / ') || '—'}` },
    { label: '文件大小', value: info.file_size_text, hint: info.ext.replace('.', '').toUpperCase() },
  ];

  const metaTriggers = (a.metadata_triggers && a.metadata_triggers.length ? a.metadata_triggers : []) || [];
  const card = (item.online && item.online.card) || info.cached_online || null;
  const civTriggers = (card && Array.isArray(card.trained_words)) ? card.trained_words : [];
  const showTriggers = metaTriggers.length ? metaTriggers : civTriggers;
  const triggerOrigin = metaTriggers.length ? '内嵌元数据记录' : (civTriggers.length ? 'CivitAI 官方收录' : '');

  const previewHtml = c.image_path ? `
    <div class="preview-frame" id="ov-preview-frame" title="点击查看大图">
      <img src="${escapeAttr(imgUrl)}" alt="模型预览图" id="ov-preview-img">
    </div>
  ` : `
    <div class="preview-frame preview-empty">
      <img src="/assets/icon.png" alt="LoRA Lens">
      <span>暂无同名预览图</span>
    </div>
  `;

  container.innerHTML = `
    ${info.read_only && info.format_note ? `<div class="tiny muted mb-8" style="display:flex;gap:6px;align-items:center;">${icon('info', 12)}<span>${escapeHtml(info.format_note)}</span></div>` : ''}
    ${info.non_str_meta_values > 0 ? `
      <details class="tr-inline-warn mb-8">
        <summary>${icon('alert-triangle', 12)}<span>原元数据含 ${info.non_str_meta_values} 个非字符串值（展开说明）</span></summary>
        <div class="tiny mt-4">不符合官方 safetensors 规范，部分加载器可能报错。使用透镜保存元数据时会自动规范化为字符串。</div>
      </details>
    ` : ''}

    <div class="card">
      <div class="hero-grid">
        <div>
          ${previewHtml}
          <div class="flex gap-6 mt-8" style="justify-content:center;flex-wrap:wrap;">
            ${c.image_path ? `<button class="btn btn-outline btn-sm" type="button" id="ov-btn-lightbox">${icon('image', 13)}大图</button>` : ''}
            <button class="btn btn-secondary btn-sm" type="button" id="ov-btn-reveal">${icon('folder-open', 13)}所在目录</button>
          </div>
        </div>
        <div>
          <h2 class="hero-title">${escapeHtml(title)}</h2>
          <div class="hero-badges">
            ${baseBadgeHtml}
            ${confBadge(a.base_confidence)}
            <span class="badge ${categoryBadgeClass(cat)} tr-click-badge" id="ov-badge-cat" title="点击修改用途分类（本地记忆）">${escapeHtml(cat)}${icon('edit', 11)}</span>
            <span class="badge badge-gray" title="${a.is_lora_plus ? '含 LoRA+ 学习率比例设置' : '网络算法结构'}">${escapeHtml(a.network_type || '')}${a.is_lora_plus ? ' · LoRA+' : ''}</span>
            ${info.has_metadata ? '<span class="badge badge-green">含内嵌元数据</span>' : '<span class="badge badge-gray">无内嵌元数据</span>'}
          </div>
          <div class="flex wrap gap-6" style="margin-top:8px;align-items:center;">
            <button type="button" class="train-base-chip ${trainBaseChipClass(tbi, trainBaseText)}" id="ov-badge-train-base" title="${tbTitle}" style="max-width:calc(100% - 120px);">
              <span class="tb-dot"></span>
              <span style="overflow:hidden;text-overflow:ellipsis;">${trainBaseText ? `训练基底：${escapeHtml(trainBaseText)}` : '设置训练基底'}</span>
              ${icon('edit', 11)}
            </button>
            ${baseHashQuickBtnHtml(item, 'btn-ov-quick-base-lookup')}
          </div>
          ${baseHashInlineResultHtml(item)}
          ${isLLLite ? `<div class="tiny muted" style="margin-top:6px;line-height:1.5;">加载位置：<span class="mono">ComfyUI/models/model_patches/</span> · Load Model Patch 节点</div>` : ''}
          ${a.stated_base ? `<div class="tiny muted mb-12">元数据底模字段：<span class="mono">${escapeHtml(a.stated_base)}</span>${a.stated_sd_file ? ` · ${escapeHtml(a.stated_sd_file)}` : ''}</div>` : ''}
          <div class="stat-grid">
            ${statCards.map(s => `
              <div class="stat-box">
                <div class="stat-label">${escapeHtml(s.label)}</div>
                <div class="stat-value">${escapeHtml(s.value)}</div>
                <div class="stat-hint">${escapeHtml(s.hint)}</div>
              </div>
            `).join('')}
          </div>
          ${a.base_consistent_note ? `<div class="tiny mt-8" style="color:var(--orange-text);">${icon('alert-circle', 12)} ${escapeHtml(a.base_consistent_note)}</div>` : ''}
          <div class="flex wrap gap-8 mt-12" style="margin-top:12px;">
            <button class="btn btn-secondary btn-sm" type="button" id="ov-goto-training">${icon('cpu', 13)}查看完整训练参数</button>
            ${!info.read_only ? `<button class="btn btn-outline btn-sm" type="button" id="ov-go-edit-meta">${icon('edit', 13)}编辑元数据</button>` : ''}
            <button class="btn btn-outline btn-sm" type="button" id="ov-add-compare">${icon('columns', 13)}加入对比</button>
          </div>
        </div>
      </div>
    </div>

    ${showTriggers.length || a.training_comment ? `
      <div class="card">
        <div class="card-header">
          <h3 class="card-title"><span class="card-title-icon">${icon('tag', 16)}</span>作者记录的触发词 / 备注</h3>
          <div class="card-actions">
            ${showTriggers.length ? `<button class="btn btn-primary btn-sm" type="button" id="ov-use-meta-triggers">${icon('plus', 13)}装入提示词拼装栏</button>` : ''}
          </div>
        </div>
        ${showTriggers.length ? `<div class="tiny tertiary mb-8">来源：${triggerOrigin} · 点击单个触发词可复制</div><div class="flex wrap gap-8 mb-12">${showTriggers.map(t => `<span class="tag-pill" data-copy-tag="${escapeAttr(t)}" style="cursor:pointer;" title="点击复制">${escapeHtml(t)}</span>`).join('')}</div>` : ''}
        ${a.training_comment ? `<div class="code-block" style="max-height:120px;">${escapeHtml(a.training_comment)}</div>` : ''}
      </div>
    ` : ''}
  `;

  container.querySelector('#ov-btn-lightbox')?.addEventListener('click', () => {
    if (c.image_path) showImageLightbox(localImageUrl(c.image_path, 0, Date.now()), info.name);
  });
  container.querySelector('#ov-preview-frame')?.addEventListener('click', () => {
    if (c.image_path) showImageLightbox(localImageUrl(c.image_path, 0, Date.now()), info.name);
  });
  container.querySelector('#ov-btn-reveal')?.addEventListener('click', () => {
    ctx.openExternal('reveal', info.path).catch(e => toast(e.message, 'error'));
  });
  container.querySelector('#ov-badge-base')?.addEventListener('click', () => openFamilyModal(item, ctx));
  container.querySelector('#ov-badge-cat')?.addEventListener('click', () => openCategoryModal(item, ctx));
  container.querySelector('#ov-badge-train-base')?.addEventListener('click', () => openTrainBaseModal(item, ctx));
  container.querySelector('#btn-ov-quick-base-lookup')?.addEventListener('click', (e) => {
    e.stopPropagation();
    runBaseHashQuickLookup(item, ctx);
  });
  bindBaseHashInlineActions(container, item, ctx);
  container.querySelector('#ov-goto-training')?.addEventListener('click', () => ctx.switchTab('training'));
  container.querySelector('#ov-go-edit-meta')?.addEventListener('click', () => ctx.switchTab('meta'));
  container.querySelector('#ov-add-compare')?.addEventListener('click', () => {
    if (ctx.addLocalToCompare) ctx.addLocalToCompare(info.path, { openAfter: true, ctx });
  });

  container.querySelectorAll('[data-copy-tag]').forEach(pill => {
    pill.addEventListener('click', () => copyText(pill.getAttribute('data-copy-tag'), false, '触发词 '));
  });

  container.querySelector('#ov-use-meta-triggers')?.addEventListener('click', () => {
    const added = ctx.mergeTagsIntoPrompt(item, showTriggers);
    toast(`已将 ${added} 个新触发词加入提示词拼装栏`, 'success');
    ctx.switchTab('tags');
  });
}
