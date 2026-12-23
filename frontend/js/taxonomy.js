// LoRA 三维类型：用途分类与底模家族徽章样式、手动编辑弹窗（本地记忆，绝不改模型文件）

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal } from './ui.js';
import { api } from './api.js';

export const DEFAULT_CATEGORIES = [
  '角色人物', '画风风格', '服装穿搭', '动作姿势', '场景背景', '概念特效', '图像编辑', '加速/蒸馏', '工具增强', '未分类',
];

export const DEFAULT_FAMILY_PRESETS = [
  { value: 'SD 1.5', group: 'SD 与 XL 生态', arch: 'SD1' },
  { value: 'SD 2.x', group: 'SD 与 XL 生态', arch: 'SD2' },
  { value: 'SDXL 1.0', group: 'SD 与 XL 生态', arch: 'SDXL' },
  { value: 'SDXL Turbo', group: 'SD 与 XL 生态', arch: 'SDXL' },
  { value: 'Pony', group: 'SD 与 XL 生态', arch: 'SDXL' },
  { value: 'Illustrious', group: 'SD 与 XL 生态', arch: 'SDXL' },
  { value: 'Flux.1 D', group: 'Flux 生态', arch: 'Flux.1' },
  { value: 'Flux.1 S', group: 'Flux 生态', arch: 'Flux.1' },
  { value: 'Flux.1 Krea', group: 'Flux 生态', arch: 'Flux.1' },
  { value: 'Flux.1 Kontext', group: 'Flux 生态', arch: 'Flux.1' },
  { value: 'Flux.2 D', group: 'Flux 生态', arch: 'Flux.2' },
  { value: 'Flux.2 Klein 4B', group: 'Flux 生态', arch: 'Flux.2 Klein 4B' },
  { value: 'Flux.2 Klein 4B-base', group: 'Flux 生态', arch: 'Flux.2 Klein 4B' },
  { value: 'Flux.2 Klein 9B', group: 'Flux 生态', arch: 'Flux.2 Klein 9B' },
  { value: 'Flux.2 Klein 9B-base', group: 'Flux 生态', arch: 'Flux.2 Klein 9B' },
  { value: 'Chroma', group: 'Flux 生态', arch: 'Flux.1' },
  { value: 'Anima', group: 'Anima 系', arch: 'Anima' },
  { value: 'Anima Turbo', group: 'Anima 系', arch: 'Anima' },
  { value: 'ZImageBase', group: 'Qwen / Z-Image 系', arch: 'Z-Image' },
  { value: 'ZImageTurbo', group: 'Qwen / Z-Image 系', arch: 'Z-Image' },
  { value: 'Qwen', group: 'Qwen / Z-Image 系', arch: 'Qwen' },
  { value: 'Qwen 2.1', group: 'Qwen / Z-Image 系', arch: 'Qwen 2.1' },
  { value: 'Krea 2', group: 'Krea / MOSS / 其它 DiT', arch: 'Krea 2' },
  { value: 'Krea 2 Turbo', group: 'Krea / MOSS / 其它 DiT', arch: 'Krea 2' },
  { value: 'MOSS Image', group: 'Krea / MOSS / 其它 DiT', arch: 'MOSS-Image' },
  { value: 'SD 3', group: 'Krea / MOSS / 其它 DiT', arch: 'SD3' },
  { value: 'SD 3.5 Large', group: 'Krea / MOSS / 其它 DiT', arch: 'SD3' },
  { value: 'Pony V7', group: 'Krea / MOSS / 其它 DiT', arch: 'AuraFlow' },
  { value: 'HiDream', group: 'Krea / MOSS / 其它 DiT', arch: 'HiDream' },
];

export function categoryBadgeClass(cat) {
  switch (cat) {
    case '角色人物': return 'badge-blue';
    case '画风风格': return 'badge-lavender';
    case '服装穿搭': return 'badge-apricot';
    case '动作姿势': return 'badge-mint';
    case '场景背景': return 'badge-green';
    case '概念特效': return 'badge-orange';
    case '图像编辑': return 'badge-blue';
    case '加速/蒸馏': return 'badge-green';
    case '工具增强': return 'badge-mint';
    default: return 'badge-gray';
  }
}

export function shortCategoryLabel(cat) {
  const map = {
    '角色人物': '角色', '画风风格': '画风', '服装穿搭': '服装', '动作姿势': '动作',
    '场景背景': '场景', '概念特效': '概念', '图像编辑': '编辑', '加速/蒸馏': '加速',
    '工具增强': '工具', '未分类': '',
  };
  return map[cat] !== undefined ? map[cat] : String(cat || '').slice(0, 2);
}

export function familyBadgeClass(family) {
  const f = String(family || '');
  if (!f || f.includes('未知')) return 'badge-gray';
  // 按 arch_family / 官方前缀映射低饱和苹果色点（灰胶囊不变）：
  // Anima 粉紫、Flux 橙、SDXL 蓝、Z-Image 青、Qwen 靛蓝、Krea 薄荷
  if (f.includes('Anima')) return 'badge-lavender';
  if (f.startsWith('ZImage') || f.includes('Z-Image')) return 'badge-mint';
  if (f.startsWith('Qwen')) return 'badge-blue dot-indigo';
  if (f.startsWith('Krea')) return 'badge-mint dot-mint';
  if (f.startsWith('Pony V7') || f.includes('AuraFlow')) return 'badge-apricot';
  if (f.startsWith('Pony') || f === 'Illustrious' || f === 'NoobAI' || f.startsWith('SDXL')) return 'badge-blue';
  if (f.startsWith('Flux') || f.includes('Flux.') || f.includes('Chroma')) return 'badge-orange';
  if (f.startsWith('SD 1')) return 'badge-green';
  if (f.includes('MOSS')) return 'badge-mint';
  if (f.startsWith('SD ') || f.includes('HiDream') || f.includes('Kolors') || f.includes('Lumina') || f.includes('PixArt') || f.includes('Ernie')) return 'badge-apricot';
  return 'badge-gray';
}

// 训练基底胶囊来源色点：手动=蓝、哈希/配置/内嵌确认=绿、特调推测=紫、官方原始底座=灰
export function trainBaseChipClass(tbi = {}, tbText = '') {
  if (!tbText) return 'tb-official';
  if (tbi.is_manual || tbi.source === 'manual') return 'tb-manual';
  if (tbi.source === 'hash_lookup' || tbi.source === 'config' || tbi.source === 'stated_sd_name') return 'tb-confirmed';
  return 'tb-special';
}

// 提取可用于反查的底模 Checkpoint 哈希：必须 64 位 hex 且不等于 LoRA 自身哈希
export function getBaseHashCandidate(item) {
  const info = (item && item.info) || {};
  const pm = info.parsed_metadata || {};
  const tbi = (info.analysis && info.analysis.train_base_info) || {};
  const ownSet = [
    item && item.hashes && item.hashes.sha256,
    item && item.hashes && item.hashes.autov3,
    info.cached_hashes && info.cached_hashes.sha256,
  ].filter(Boolean).map(s => String(s).toLowerCase());

  const rawList = [tbi.model_hash, pm.sshs_model_hash, pm.ss_base_model_hash, pm.base_model_hash]
    .filter(v => v != null && String(v).trim() !== '')
    .map(s => String(s).trim().replace(/^sha256:/i, ''));

  for (const c of rawList) {
    if (!/^[0-9a-fA-F]{64}$/.test(c)) continue;
    if (ownSet.includes(c.toLowerCase())) continue;
    return { ok: true, hash: c.toLowerCase(), reason: '' };
  }
  const first = rawList[0] || '';
  if (!first) return { ok: false, hash: '', reason: '元数据未记录底模哈希（sshs_model_hash），可手动粘贴底模哈希反查' };
  if (!/^[0-9a-fA-F]{64}$/.test(first)) return { ok: false, hash: '', reason: '内嵌底模哈希格式非 64 位 hex，可手动粘贴正确哈希' };
  return { ok: false, hash: '', reason: '内嵌底模哈希与 LoRA 自身哈希相同（可能误填），可手动粘贴底模哈希' };
}

// 概览/训练页共享的内联底模哈希反查按钮 HTML（点击才联网；有缓存时后端秒回）
export function baseHashQuickBtnHtml(item, idAttr) {
  const cand = getBaseHashCandidate(item);
  const tip = cand.ok
    ? `按训练底模哈希 ${cand.hash.slice(0, 12)}… 反查 Checkpoint 全名（点击才联网，优先读本地缓存）`
    : cand.reason;
  if (idAttr === 'btn-ov-quick-base-lookup' && !cand.ok) return '';
  return `<button type="button" class="btn btn-ghost btn-sm tb-quick-lookup-btn" id="${escapeAttr(idAttr)}" ${cand.ok ? '' : 'disabled'} style="font-size:11px;padding:0 9px;height:22px;border-radius:999px;border:1px solid var(--border-hairline);background:var(--bg-card);color:var(--text-secondary);" title="${escapeAttr(tip)}">${icon('search', 11)}反查底模名称</button>`;
}

export function baseHashInlineResultHtml(item) {
  const st = item && item._lastBaseHashLookup;
  if (!st) return '';
  if (st.loading) {
    return `<div class="tb-hash-result tb-inline-result" style="margin-top:6px;padding:5px 9px;"><span class="flex gap-6 tiny muted" style="align-items:center;"><span class="spinner" style="width:11px;height:11px;"></span>正在按底模哈希 ${escapeHtml((st.hash || '').slice(0, 12))}… 反查 Checkpoint（本地缓存秒回 / 联网竞速）…</span></div>`;
  }
  if (st.found && st.entry) {
    const e = st.entry;
    return `<div class="tb-hash-result tb-inline-result" style="margin-top:6px;padding:6px 10px;">
      <div class="flex wrap" style="justify-content:space-between;align-items:center;gap:6px;">
        <span class="tiny" style="color:var(--text-primary);">底模反查：<b>${escapeHtml(e.model_name || '')}</b>${e.version_name ? ` · ${escapeHtml(e.version_name)}` : ''}${e.base_model ? `（${escapeHtml(e.base_model)}）` : ''} <span class="tertiary">${st.from_cache ? '· 本地缓存' : ''}</span></span>
        <span class="flex gap-4">
          ${e.web_url ? `<button type="button" class="btn btn-ghost btn-sm" data-tb-open-url="${escapeAttr(e.web_url)}" style="font-size:10.5px;padding:1px 6px;">CivitAI 页面</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-tb-open-modal="1" style="font-size:10.5px;padding:1px 6px;">详情</button>
        </span>
      </div>
    </div>`;
  }
  return `<div class="tb-hash-result tb-inline-result" style="margin-top:6px;padding:5px 10px;">
    <div class="flex wrap tiny" style="justify-content:space-between;align-items:center;gap:6px;color:var(--text-secondary);">
      <span>${st.network_error ? '网络异常' : (st.same_as_lora ? '哈希校验未通过' : '未收录于 CivitAI（可能为本地自融/私有底模）')}：${escapeHtml(st.message || st.error || '未找到对应底模')}</span>
      <button type="button" class="btn btn-ghost btn-sm" data-tb-retry-lookup="1" style="font-size:10.5px;padding:1px 6px;">重试</button>
    </div>
  </div>`;
}

export async function runBaseHashQuickLookup(item, ctx, hashOverride = '', force = false) {
  const cand = getBaseHashCandidate(item);
  const hash = (hashOverride || cand.hash || '').trim();
  if (!hash) { toast(cand.reason || '缺少有效底模哈希', 'warn'); return; }
  item._lastBaseHashLookup = { loading: true, hash };
  if (ctx.renderActiveView) ctx.renderActiveView();
  try {
    const r = await api('base/lookup-hash', { path: item.path, hash, force: !!force });
    item._lastBaseHashLookup = { ...r, hash, loading: false };
    if (item.info && item.info.analysis) {
      if (typeof r.train_base === 'string') item.info.analysis.train_base = r.train_base;
      if (r.train_base_info) item.info.analysis.train_base_info = r.train_base_info;
    }
    if (ctx.renderActiveView) ctx.renderActiveView();
    if (ctx.renderQueueList) ctx.renderQueueList();
  } catch (e) {
    item._lastBaseHashLookup = { loading: false, hash, network_error: true, error: e.message || String(e), message: e.message || String(e) };
    if (ctx.renderActiveView) ctx.renderActiveView();
  }
}

// 为指定容器绑定底模反查内联结果框上的辅助按钮（打开 URL、重试、打开弹窗）
export function bindBaseHashInlineActions(rootEl, item, ctx) {
  rootEl.querySelectorAll('[data-tb-open-url]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const u = b.getAttribute('data-tb-open-url');
      if (u && ctx.openExternal) ctx.openExternal('web', u).catch(err => toast(err.message, 'error'));
    });
  });
  rootEl.querySelectorAll('[data-tb-retry-lookup]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      runBaseHashQuickLookup(item, ctx, item._lastBaseHashLookup?.hash || '', true);
    });
  });
  rootEl.querySelectorAll('[data-tb-open-modal]').forEach(b => {
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      openTrainBaseModal(item, ctx);
    });
  });
}

function getOptionLists(state) {
  const opt = (state && state.annotationOptions) || {};
  return {
    categories: Array.isArray(opt.categories) && opt.categories.length ? opt.categories : DEFAULT_CATEGORIES,
    familyPresets: Array.isArray(opt.family_presets) && opt.family_presets.length ? opt.family_presets : DEFAULT_FAMILY_PRESETS,
  };
}

export function openCategoryModal(item, ctx) {
  if (!item || !item.info) { toast('请等待模型本地解析完成后再修改分类', 'info'); return; }
  const a = item.info.analysis || {};
  const curCat = a.category || '未分类';
  let selected = curCat;
  const { categories } = getOptionLists(ctx.state || { annotationOptions: null });

  const srcLabel = a.category_source === 'manual' ? '手动指定（本地已记忆）' : (a.category_source === 'auto' ? '本地线索自动推断' : '暂未识别');

  openModal({
    title: '设置 LoRA 用途分类',
    bodyHTML: `
      <div class="small muted mb-12">
        当前分类：<span class="badge ${categoryBadgeClass(curCat)}">${escapeHtml(curCat)}</span>
        <span class="tiny tertiary">（${srcLabel}${a.category_source === 'auto' && a.category_reason ? ' · ' + escapeHtml(a.category_reason) : ''}）</span>
      </div>
      <div class="cat-pick-grid" id="cat-pick-grid">
        ${categories.map(c => `
          <button type="button" class="cat-pick-btn ${c === selected ? 'active' : ''}" data-cat="${escapeAttr(c)}">
            <span class="badge ${categoryBadgeClass(c)}">${escapeHtml(c)}</span>
          </button>
        `).join('')}
      </div>
      <div class="tiny tertiary mt-12">说明：用途分类仅保存在透镜的本地记忆文件（annotations.json）中，用于徽章展示、快速搜索、一键拉同分类对比，不会修改模型文件本身。</div>
    `,
    footerHTML: `
      ${a.category_source === 'manual' ? '<button class="btn btn-ghost btn-sm" type="button" id="cat-btn-reset">清除手动指定</button>' : ''}
      <div class="grow"></div>
      <button class="btn btn-secondary" type="button" id="cat-btn-cancel">取消</button>
      <button class="btn btn-primary" type="button" id="cat-btn-save">保存分类</button>
    `,
    onMount: (root, close) => {
      root.querySelectorAll('[data-cat]').forEach(btn => {
        btn.addEventListener('click', () => {
          selected = btn.getAttribute('data-cat');
          root.querySelectorAll('.cat-pick-btn').forEach(b => b.classList.toggle('active', b === btn));
        });
      });
      root.querySelector('#cat-btn-cancel')?.addEventListener('click', () => close());
      root.querySelector('#cat-btn-reset')?.addEventListener('click', async () => {
        await saveAnn(item, ctx, { category: '' }, '已恢复按本地线索自动识别用途分类');
        close();
      });
      root.querySelector('#cat-btn-save')?.addEventListener('click', async () => {
        await saveAnn(item, ctx, { category: selected === '未分类' ? '未分类' : selected }, `用途分类已设为「${selected}」`);
        close();
      });
    },
  });
}

export function openFamilyModal(item, ctx) {
  if (!item || !item.info) { toast('请等待模型本地解析完成后再修改底模家族', 'info'); return; }
  const a = item.info.analysis || {};
  const curFam = a.base_family || '未知架构';
  const { familyPresets } = getOptionLists(ctx.state || { annotationOptions: null });
  let pendingVal = a.base_manual_override ? curFam : '';
  let kbIdx = -1;
  let visibleItems = [];

  openModal({
    title: '底模家族 · 识别依据与手动指定',
    size: 'lg',
    bodyHTML: `
      <div class="flex wrap gap-8 mb-12" style="align-items:center;">
        <span class="small muted">当前识别：</span>
        <span class="badge ${familyBadgeClass(curFam)}" style="font-size:12.5px;">${escapeHtml(curFam)}</span>
        ${a.display_subnote ? `<span class="fam-sub">${escapeHtml(a.display_subnote)}</span>` : ''}
        ${a.arch_family ? `<span class="tiny tertiary">（内部结构族：${escapeHtml(a.arch_family)}）</span>` : ''}
        <span class="tiny tertiary">${a.base_manual_override ? '（手动指定）' : ({ stated: '容器/在线资料明确标明', high: '高置信识别', medium: '中等置信推断', low: '低置信参考' }[a.base_confidence] || '')}</span>
      </div>

      <details class="fold-card" ${a.base_manual_override || a.base_family === '未知架构' ? 'open' : ''} style="margin-bottom:14px;">
        <summary><span>查看结构识别与网络类型推断依据</span><span class="tiny tertiary">${icon('chevron-down', 14)}</span></summary>
        <div class="fold-content">
          <div class="tiny bold muted mb-8">底模家族依据：</div>
          ${(a.base_evidence || []).length ? `<ul class="evidence-list mb-12">${a.base_evidence.map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : '<div class="tiny muted mb-12">暂无底模家族依据</div>'}
          ${(a.network_evidence || []).length ? `<div class="tiny bold muted mb-8">网络结构判定依据：</div><ul class="evidence-list">${a.network_evidence.map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul>` : ''}
        </div>
      </details>

      <div class="pref-label mb-8" style="font-weight:500;font-size:13px;">手动指定底模标签（CivitAI 官方标签原名，修改后本地记忆，优先级最高）</div>
      <div class="fam-picker-search">
        <div class="search-box">
          <span class="search-icon">${icon('search', 13)}</span>
          <input type="text" id="fam-pick-search" class="input input-sm" placeholder="搜索家族标签（如 Anima、Klein、ZImage、Qwen…），↑↓ 选择、Enter 确认" autocomplete="off">
        </div>
      </div>
      <div class="fam-pick-groups" id="fam-pick-groups" role="listbox"></div>
      <div class="flex gap-8 mt-12" style="margin-top:12px;">
        <input type="text" id="fam-custom-input" class="input input-sm grow" placeholder="上方选中项或自定义官方标签 / 其他名称（支持直接输入）" value="${escapeAttr(pendingVal)}">
      </div>
      <div class="tiny tertiary mt-8" style="margin-top:8px;">提示：Anima 显示 28/40/52 层小灰字用于区分扩展块布局；Pony V7 属 AuraFlow 而非 SDXL；识别不准时可恢复自动识别。</div>
    `,
    footerHTML: `
      ${a.base_manual_override ? '<button class="btn btn-ghost btn-sm" type="button" id="fam-btn-reset">恢复自动识别</button>' : ''}
      <div class="grow"></div>
      <button class="btn btn-secondary" type="button" id="fam-btn-cancel">取消</button>
      <button class="btn btn-primary" type="button" id="fam-btn-save">保存家族</button>
    `,
    onMount: (root, close) => {
      const inp = root.querySelector('#fam-custom-input');
      const sInp = root.querySelector('#fam-pick-search');
      const box = root.querySelector('#fam-pick-groups');

      function renderPicker() {
        const q = (sInp.value || '').trim().toLowerCase();
        const filtered = familyPresets.filter(p => !q || String(p.value).toLowerCase().includes(q) || String(p.arch || '').toLowerCase().includes(q));
        visibleItems = filtered;
        kbIdx = filtered.findIndex(p => p.value === inp.value.trim());
        if (!filtered.length) {
          box.innerHTML = `<div class="tiny tertiary" style="padding:18px;text-align:center;">未找到匹配预设，可直接在下方输入自定义标签后保存</div>`;
          return;
        }
        const groups = [];
        const gMap = new Map();
        filtered.forEach((p, idx) => {
          const g = p.group || '其它底模';
          if (!gMap.has(g)) { const arr = []; gMap.set(g, arr); groups.push({ name: g, arr }); }
          gMap.get(g).push({ p, idx });
        });
        box.innerHTML = groups.map(g => `
          <div class="fam-group-header">${escapeHtml(g.name)}</div>
          ${g.arr.map(({ p, idx }) => {
            const sel = p.value === inp.value.trim();
            return `<button type="button" class="fam-pick-row ${sel ? 'selected' : ''} ${idx === kbIdx ? 'keyboard-focus' : ''}" data-fidx="${idx}" role="option" aria-selected="${sel}">
              <span>${escapeHtml(p.value)}</span>
              <span class="fam-pick-right">${sel ? icon('check', 13) : ''}${p.arch ? `<span>${escapeHtml(p.arch)}</span>` : ''}</span>
            </button>`;
          }).join('')}
        `).join('');

        box.querySelectorAll('[data-fidx]').forEach(btn => {
          btn.addEventListener('click', () => {
            const p = visibleItems[parseInt(btn.getAttribute('data-fidx'), 10)];
            if (!p) return;
            pendingVal = p.value;
            inp.value = p.value;
            renderPicker();
          });
          btn.addEventListener('dblclick', async () => {
            const p = visibleItems[parseInt(btn.getAttribute('data-fidx'), 10)];
            if (!p) return;
            await saveAnn(item, ctx, { base_family: p.value }, `底模家族已指定为「${p.value}」`);
            close();
          });
        });
      }

      sInp.addEventListener('input', renderPicker);
      sInp.addEventListener('keydown', async (e) => {
        if (!visibleItems.length) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          kbIdx = e.key === 'ArrowDown'
            ? (kbIdx < 0 ? 0 : (kbIdx + 1) % visibleItems.length)
            : (kbIdx < 0 ? visibleItems.length - 1 : (kbIdx - 1 + visibleItems.length) % visibleItems.length);
          inp.value = visibleItems[kbIdx].value;
          renderPicker();
          // renderPicker 重置了 kbIdx 为匹配选中项，保持一致
          const curVal = inp.value.trim();
          kbIdx = visibleItems.findIndex(p => p.value === curVal);
          box.querySelectorAll('.fam-pick-row').forEach(r => r.classList.remove('keyboard-focus'));
          box.querySelector(`[data-fidx="${kbIdx}"]`)?.classList.add('keyboard-focus');
          box.querySelector(`[data-fidx="${kbIdx}"]`)?.scrollIntoView({ block: 'nearest' });
        } else if (e.key === 'Enter') {
          e.preventDefault();
          const val = inp.value.trim() || (visibleItems[kbIdx] && visibleItems[kbIdx].value);
          if (!val) return;
          await saveAnn(item, ctx, { base_family: val }, `底模家族已指定为「${val}」`);
          close();
        }
      });
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          root.querySelector('#fam-btn-save')?.click();
        }
      });
      inp.addEventListener('input', () => {
        pendingVal = inp.value;
        renderPicker();
      });

      renderPicker();
      setTimeout(() => sInp.focus(), 40);

      root.querySelector('#fam-btn-cancel')?.addEventListener('click', () => close());
      root.querySelector('#fam-btn-reset')?.addEventListener('click', async () => {
        await saveAnn(item, ctx, { base_family: '' }, '已恢复自动识别底模家族');
        close();
      });
      root.querySelector('#fam-btn-save')?.addEventListener('click', async () => {
        const val = inp.value.trim();
        if (!val) { toast('请先选择或输入一个底模标签，或点击「恢复自动识别」', 'warn'); return; }
        await saveAnn(item, ctx, { base_family: val }, `底模家族已指定为「${val}」`);
        close();
      });
    },
  });
}

// 训练基底（特调 Checkpoint）编辑 + 底模哈希一键反查（独立于 LoRA 自身的哈希反查与在线卡片缓存）
export function openTrainBaseModal(item, ctx) {
  if (!item || !item.info) { toast('请等待模型本地解析完成后再设置训练基底', 'info'); return; }
  const a = item.info.analysis || {};
  const tb = a.train_base || '';
  const tbi = a.train_base_info || {};
  const candInit = getBaseHashCandidate(item);
  const initHash = candInit.hash || '';
  let lastLookupFullLabel = '';

  openModal({
    title: '训练基底（特调模型）',
    size: 'lg',
    bodyHTML: `
      <div class="small muted mb-12" style="line-height:1.6;">
        当前训练基底：<b style="color:var(--text-primary);">${tb ? escapeHtml(tb) : '未识别（可手动指定）'}</b>
        ${tbi.is_special ? `<span class="badge badge-lavender" style="margin-left:6px;">特调底座</span>` : (tb ? `<span class="badge badge-gray" style="margin-left:6px;">官方原始底座</span>` : '')}
        ${tbi.source_label ? `<div class="tiny tertiary mt-4" style="margin-top:4px;">判定来源：${escapeHtml(tbi.source_label)}${tbi.based_on ? ` · 底层架构：${escapeHtml(tbi.based_on)}` : ''}</div>` : ''}
      </div>

      ${(tbi.evidence && tbi.evidence.length) ? `
        <details class="fold-card mb-12" style="margin-bottom:12px;">
          <summary><span>查看训练基底判定依据</span><span class="tiny tertiary">${icon('chevron-down', 14)}</span></summary>
          <div class="fold-content"><ul class="evidence-list">${tbi.evidence.map(e => `<li>${escapeHtml(e)}</li>`).join('')}</ul></div>
        </details>
      ` : ''}

      <div class="card" style="background:var(--bg-fill);box-shadow:none;border:1px solid var(--border-hairline);padding:12px 14px;margin-bottom:14px;">
        <div class="flex wrap" style="justify-content:space-between;align-items:center;gap:8px;margin-bottom:8px;">
          <div class="bold" style="font-size:12.5px;">底模哈希反查特调全名（Checkpoint 哈希 → CivitAI 底模）</div>
          <span class="tiny tertiary">独立缓存 base_hash_cache.json，不污染 LoRA 卡片</span>
        </div>
        <div class="flex gap-6" style="align-items:center;">
          <input type="text" id="tb-hash-input" class="input input-sm mono grow" placeholder="粘贴训练底模的 64 位 SHA-256（默认已填入元数据 sshs_model_hash）" value="${escapeAttr(initHash)}" spellcheck="false">
          <button class="btn btn-secondary btn-sm" type="button" id="btn-tb-lookup">${icon('search', 13)}反查底模</button>
        </div>
        <div id="tb-hash-result" class="tiny muted" style="margin-top:8px;">${initHash ? `已预填内嵌底模哈希（${escapeHtml(initHash.slice(0, 12))}…），点击「反查底模」查询对应 Checkpoint 全名。` : '若内嵌元数据未记录 sshs_model_hash，可手动粘贴底模 Checkpoint 的 SHA-256 查询。'}</div>
      </div>

      <div class="pref-label mb-8" style="font-weight:500;font-size:13px;">手动指定训练基底名称（本地记忆，不改模型文件）</div>
      <div class="flex gap-8">
        <input type="text" id="tb-custom-input" class="input input-sm grow" placeholder="例如：NoobAI-XL v1.1 / WAI-illustrious-SDXL v14 / Pony Diffusion V6 XL" value="${escapeAttr(tbi.is_manual ? tb : '')}">
      </div>
      <div class="tiny tertiary mt-8" style="margin-top:8px;">提示：训练基底（如 WAI / NoobAI 特调 Checkpoint）与底模架构家族（如 Illustrious / SDXL / Anima）是两个独立维度。</div>
    `,
    footerHTML: `
      ${(a.train_base_info && a.train_base_info.is_manual) ? '<button class="btn btn-ghost btn-sm" type="button" id="tb-btn-reset">恢复自动识别</button>' : ''}
      <div class="grow"></div>
      <button class="btn btn-secondary" type="button" id="tb-btn-cancel">取消</button>
      <button class="btn btn-primary" type="button" id="tb-btn-save">保存训练基底</button>
    `,
    onMount: (root, close) => {
      const hashInp = root.querySelector('#tb-hash-input');
      const resBox = root.querySelector('#tb-hash-result');
      const customInp = root.querySelector('#tb-custom-input');

      async function runLookup(force) {
        const h = hashInp.value.trim().replace(/^sha256:/i, '').trim();
        if (!/^[0-9a-fA-F]{64}$/.test(h)) {
          toast('请输入 64 位十六进制 SHA-256 哈希（可用右侧复制哈希核对位数）', 'warn', 3200);
          return;
        }
        resBox.innerHTML = `<span class="flex gap-6 small muted" style="align-items:center;"><span class="spinner"></span>正在 CivitAI 反查底模 Checkpoint（官方优先、镜像竞速）…</span>`;
        try {
          const r = await api('base/lookup-hash', { path: item.path, hash: h, force: !!force });
          if (item.info && item.info.analysis) {
            if (typeof r.train_base === 'string') item.info.analysis.train_base = r.train_base;
            if (r.train_base_info) item.info.analysis.train_base_info = r.train_base_info;
            if (ctx.renderActiveView) ctx.renderActiveView();
            if (ctx.renderQueueList) ctx.renderQueueList();
          }
          if (r.found && r.entry) {
            const e = r.entry;
            lastLookupFullLabel = e.full_label || e.model_name || '';
            resBox.className = 'tb-hash-result';
            resBox.innerHTML = `
              <div class="flex wrap" style="justify-content:space-between;align-items:center;gap:8px;">
                <div>
                  <div class="bold" style="font-size:13px;color:var(--text-primary);">${escapeHtml(e.model_name || '')}</div>
                  <div class="small muted" style="margin-top:2px;">版本：${escapeHtml(e.version_name || '—')}${e.base_model ? ` · 标签：${escapeHtml(e.base_model)}` : ''}</div>
                  <div class="tiny tertiary" style="margin-top:2px;">${r.from_cache ? '来自本地缓存（秒回）' : '在线查询成功'}${r.train_base ? ` · 当前训练基底已联动：${escapeHtml(r.train_base)}` : ''}</div>
                </div>
                <div class="flex gap-6">
                  ${e.web_url ? `<button class="btn btn-ghost btn-sm" type="button" id="btn-tb-open-url">${icon('external-link', 13)}页面</button>` : ''}
                  <button class="btn btn-primary btn-sm" type="button" id="btn-tb-adopt">${icon('check', 13)}采用为训练基底</button>
                </div>
              </div>
            `;
            resBox.querySelector('#btn-tb-open-url')?.addEventListener('click', () => {
              ctx.openExternal('web', e.web_url).catch(err => toast(err.message, 'error'));
            });
            resBox.querySelector('#btn-tb-adopt')?.addEventListener('click', async () => {
              const chosen = (e.model_name || lastLookupFullLabel || '').trim();
              if (!chosen) return;
              await saveAnn(item, ctx, { train_base: chosen }, `训练基底已设为「${chosen}」`);
              close();
            });
          } else if (r.same_as_lora) {
            resBox.className = 'tb-hash-result';
            resBox.innerHTML = `<span style="color:var(--orange-text);">${escapeHtml(r.message || r.error || '该哈希是 LoRA 模型自身的哈希，不是训练底模哈希，请换用底模 Checkpoint 的哈希。')}</span>`;
          } else if (r.network_error) {
            resBox.className = 'tb-hash-result';
            resBox.innerHTML = `<div style="color:var(--orange-text);">网络查询未成功：${escapeHtml(r.error || '网络异常')}（未写入负缓存，可稍后重试）</div>
              <div class="mt-8" style="margin-top:6px;"><button class="btn btn-ghost btn-sm" type="button" id="btn-tb-retry">重试 / 强制刷新</button></div>`;
            resBox.querySelector('#btn-tb-retry')?.addEventListener('click', () => runLookup(true));
          } else {
            resBox.className = 'tb-hash-result';
            resBox.innerHTML = `<div>未在 CivitAI 找到该哈希对应的公开 Checkpoint（${escapeHtml(r.error || r.status || 'not_found')}）${r.from_cache ? '（缓存结果）' : ''}。可在下方手动填写特调名称。</div>
              <div class="mt-8" style="margin-top:6px;"><button class="btn btn-ghost btn-sm" type="button" id="btn-tb-force">强制联网重查</button></div>`;
            resBox.querySelector('#btn-tb-force')?.addEventListener('click', () => runLookup(true));
          }
        } catch (err) {
          resBox.className = 'tb-hash-result';
          resBox.innerHTML = `<span style="color:var(--red);">查询失败：${escapeHtml(err.message)}</span>`;
        }
      }

      root.querySelector('#btn-tb-lookup')?.addEventListener('click', () => runLookup(false));
      hashInp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); runLookup(false); } });
      root.querySelector('#tb-btn-cancel')?.addEventListener('click', () => close());
      root.querySelector('#tb-btn-reset')?.addEventListener('click', async () => {
        await saveAnn(item, ctx, { train_base: '' }, '已恢复自动识别训练基底');
        close();
      });
      root.querySelector('#tb-btn-save')?.addEventListener('click', async () => {
        const val = customInp.value.trim();
        await saveAnn(item, ctx, { train_base: val }, val ? `训练基底已设为「${val}」` : '已清除手动训练基底并恢复自动识别');
        close();
      });
    },
  });
}

async function saveAnn(item, ctx, partial, okMsg) {
  try {
    const res = await api('annotations/update', { path: item.path, ...partial });
    if (res.ok === false) throw new Error(res.error || '保存失败');
    if (res.fresh) {
      if (typeof ctx.applyAnnotationFresh === 'function') ctx.applyAnnotationFresh(item, res.fresh);
      else if (ctx.applyFreshInfo) ctx.applyFreshInfo(item, res.fresh);
    }
    if (okMsg) toast(okMsg, 'success', 2600);
  } catch (e) {
    toast(`保存标注失败：${e.message}`, 'error', 3500);
  }
}
