// PNG / WebP 图片生成参数与工作流解析弹窗

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, copyText } from './ui.js';
import { api, localImageUrl, downloadTextFile } from './api.js';
import { state } from './state.js';

function fmtBytes(n) {
  if (!n) return '—';
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  return (n / 1024).toFixed(1) + ' KB';
}

function stripLoraTokens(promptText) {
  return (promptText || '').replace(/<lora:[^<>]+>/gi, '').replace(/\s+,/g, ',').replace(/,\s*,+/g, ', ').replace(/^[\s,]+|[\s,]+$/g, '').trim();
}

export function openImageParamsModal(ctx, initialPaths = []) {
  let paths = [...initialPaths];
  let curIdx = 0;
  const cache = new Map();

  const modalHandle = openModal({
    title: 'PNG / WebP 生成参数与工作流解析',
    size: 'lg',
    bodyHTML: `
      <div class="flex wrap gap-8 mb-12" style="justify-content:space-between;">
        <div class="flex gap-6">
          <button class="btn btn-secondary btn-sm" type="button" id="ip-pick-btn">${icon('image', 14)}选择图片文件…</button>
          <button class="btn btn-outline btn-sm" type="button" id="ip-path-btn" title="直接粘贴本地图片完整路径">输入路径</button>
        </div>
        <div class="flex gap-6" id="ip-nav-btns" style="display:none;align-items:center;">
          <button class="btn btn-ghost btn-sm" type="button" id="ip-prev">上一张</button>
          <span class="tiny muted" id="ip-idx-text"></span>
          <button class="btn btn-ghost btn-sm" type="button" id="ip-next">下一张</button>
        </div>
      </div>
      <div id="ip-content"></div>
    `,
    onMount: (root) => {
      root.querySelector('#ip-pick-btn').addEventListener('click', async () => {
        try {
          const r = await api('dialog', { kind: 'pick_images', options: {} });
          if (r.native_unavailable) {
            root.querySelector('#ip-path-btn').click();
            return;
          }
          if (r.ok === false) { toast(r.error || '打开文件对话框失败', 'error'); return; }
          if (r.paths && r.paths.length) {
            paths = r.paths;
            curIdx = 0;
            loadCurrent();
          }
        } catch (e) { toast(e.message, 'error'); }
      });

      root.querySelector('#ip-path-btn').addEventListener('click', () => {
        openModal({
          title: '输入本地 PNG / WebP 图片路径',
          bodyHTML: `<input class="input mono" id="ip-manual-path" placeholder="D:\\images\\example.png">`,
          footerHTML: `<button class="btn btn-ghost" type="button" id="ipc">取消</button><button class="btn btn-primary" type="button" id="ipo">解析</button>`,
          onMount: (r2, c2) => {
            r2.querySelector('#ipc').addEventListener('click', () => c2());
            r2.querySelector('#ipo').addEventListener('click', () => {
              const v = r2.querySelector('#ip-manual-path').value.trim().replace(/^"|"$/g, '');
              if (!v) return;
              paths = [v];
              curIdx = 0;
              c2();
              loadCurrent();
            });
          },
        });
      });

      root.querySelector('#ip-prev').addEventListener('click', () => {
        if (paths.length) { curIdx = (curIdx - 1 + paths.length) % paths.length; loadCurrent(); }
      });
      root.querySelector('#ip-next').addEventListener('click', () => {
        if (paths.length) { curIdx = (curIdx + 1) % paths.length; loadCurrent(); }
      });

      loadCurrent();
    },
  });

  async function loadCurrent() {
    const content = document.getElementById('ip-content');
    const navBtns = document.getElementById('ip-nav-btns');
    if (!content) return;

    if (!paths.length) {
      if (navBtns) navBtns.style.display = 'none';
      content.innerHTML = `
        <div class="empty-state" style="padding:24px 10px;">
          <img src="/assets/icon.png" style="width:64px;height:64px;border-radius:16px;margin-bottom:14px;opacity:0.9;" alt="">
          <div class="bold">解析图片里的 AI 生成参数与工作流</div>
          <div class="small muted mt-8" style="max-width:480px;line-height:1.65;">
            支持读取 <b>PNG</b> 内嵌的 WebUI（A1111 / Forge）参数和 <b>ComfyUI 工作流 JSON</b>，以及 <b>WebP</b> 图片的 EXIF / XMP 参数。<br>
            你可以点击上方「选择图片文件」，或者直接把 PNG / WebP 图片拖进透镜窗口！
          </div>
        </div>
      `;
      return;
    }

    if (navBtns) navBtns.style.display = paths.length > 1 ? 'flex' : 'none';
    const idxText = document.getElementById('ip-idx-text');
    if (idxText) idxText.textContent = `${curIdx + 1} / ${paths.length}`;

    const target = paths[curIdx];
    content.innerHTML = `<div class="flex gap-8 muted small" style="padding:24px 0;justify-content:center;"><span class="spinner"></span>正在读取图片参数…</div>`;

    try {
      let info = cache.get(target);
      if (!info) {
        info = await api('image/params', { path: target });
        cache.set(target, info);
      }
      if (!info.ok) throw new Error(info.error || '解析失败');
      renderInfo(info);
    } catch (e) {
      content.innerHTML = `
        <div class="banner-note banner-orange">${icon('alert-triangle', 16)}<div>读取图片参数失败：${escapeHtml(e.message)}<div class="tiny tertiary mono mt-8">${escapeHtml(target)}</div></div></div>
      `;
    }
  }

  function renderInfo(info) {
    const content = document.getElementById('ip-content');
    const a = info.a1111;
    const c = info.comfy;

    // 汇总参数键值展示
    const paramPairs = [];
    if (a) {
      if (a.steps !== null) paramPairs.push(['采样步数 Steps', a.steps]);
      if (a.sampler) paramPairs.push(['采样器 Sampler', a.sampler]);
      if (a.cfg_scale) paramPairs.push(['提示词引导 CFG Scale', a.cfg_scale]);
      if (a.seed !== null) paramPairs.push(['随机种子 Seed', a.seed]);
      if (a.size) paramPairs.push(['尺寸 Size', a.size]);
      if (a.model) paramPairs.push(['底模 Model', a.model]);
      if (a.model_hash) paramPairs.push(['底模哈希 Hash', a.model_hash]);
      if (a.clip_skip) paramPairs.push(['Clip Skip', a.clip_skip]);
      for (const [k, v] of Object.entries(a.other_fields || {})) {
        paramPairs.push([k, v]);
      }
    }
    if (c && !a) {
      if (c.steps) paramPairs.push(['采样步数 Steps', c.steps]);
      if (c.sampler) paramPairs.push(['采样器 Sampler', `${c.sampler}${c.scheduler ? ' / ' + c.scheduler : ''}`]);
      if (c.cfg !== null && c.cfg !== undefined) paramPairs.push(['提示词引导 CFG', c.cfg]);
      if (c.seed !== null && c.seed !== undefined) paramPairs.push(['随机种子 Seed', c.seed]);
      if (c.width && c.height) paramPairs.push(['生成分辨率', `${c.width} × ${c.height}`]);
      if (c.ckpt_name) paramPairs.push(['Checkpoint 底模', c.ckpt_name]);
      paramPairs.push(['工作流节点数', c.node_count]);
    }

    const loras = info.loras || [];

    content.innerHTML = `
      <div class="hero-grid" style="grid-template-columns:180px minmax(0,1fr);gap:20px;margin-bottom:16px;">
        <div class="preview-frame" id="ip-preview-box" style="cursor:zoom-in;aspect-ratio:auto;max-height:230px;background:var(--bg-fill);">
          <img src="${escapeAttr(localImageUrl(info.path, 360))}" alt="${escapeAttr(info.name)}" style="object-fit:contain;max-height:230px;">
        </div>
        <div>
          <div class="flex wrap gap-8 mb-8">
            <span class="badge badge-blue">${escapeHtml(info.source_kind)}</span>
            ${info.width && info.height ? `<span class="badge badge-gray">${info.width} × ${info.height} px</span>` : ''}
            <span class="badge badge-gray">${fmtBytes(info.size_bytes)}</span>
          </div>
          <div class="bold" style="word-break:break-all;">${escapeHtml(info.name)}</div>
          <div class="tiny tertiary mono mt-8" style="word-break:break-all;">${escapeHtml(info.path)}</div>
          ${!info.has_params ? `
            <div class="banner-note banner-orange mt-12" style="margin-bottom:0;">
              ${icon('info', 15)}<div>未检测到内嵌的生成参数。经过社交软件转发、截图或非原始保存的图片通常会抹掉 PNG/EXIF 元数据。</div>
            </div>
          ` : ''}
        </div>
      </div>

      ${loras.length ? `
        <div class="card" style="padding:14px 16px;">
          <div class="flex mb-8" style="justify-content:space-between;">
            <span class="small bold">图中使用的 LoRA（${loras.length} 个）</span>
            <button class="btn btn-ghost btn-sm" type="button" id="ip-copy-loras">复制全部 &lt;lora:…&gt;</button>
          </div>
          <div class="flex wrap gap-8">
            ${loras.map(l => {
              const w = l.strength !== null && l.strength !== undefined && l.strength !== '' ? l.strength : '1.0';
              return `<span class="tag-pill candidate" style="cursor:default;"><span class="mono">${escapeHtml(l.name)}</span>${l.hash ? `<span class="tag-meta">${escapeHtml(String(l.hash).slice(0,8))}</span>` : ''}<span class="badge badge-blue" style="font-size:10px;padding:0 6px;">×${escapeHtml(String(w))}</span></span>`;
            }).join('')}
          </div>
        </div>
      ` : ''}

      ${paramPairs.length ? `
        <div class="card" style="padding:14px 16px;">
          <div class="small bold mb-12">采样与模型参数</div>
          <div class="kv-grid">
            ${paramPairs.map(([k, v]) => `<div class="kv-row"><span class="kv-key">${escapeHtml(k)}</span><span class="kv-val">${escapeHtml(String(v))}</span></div>`).join('')}
          </div>
        </div>
      ` : ''}

      ${info.positive ? `
        <div class="card" style="padding:14px 16px;">
          <div class="flex wrap mb-8" style="justify-content:space-between;gap:8px;">
            <span class="small bold">正向提示词 (Positive Prompt)</span>
            <div class="flex wrap gap-6">
              <button class="btn btn-ghost btn-sm" type="button" id="ip-copy-pos-clean" title="去掉 &lt;lora:…&gt; 标签后复制">复制纯提示词</button>
              <button class="btn btn-outline btn-sm" type="button" id="ip-copy-pos">复制原文</button>
              <button class="btn btn-primary btn-sm" type="button" id="ip-load-pos">装入拼装栏</button>
            </div>
          </div>
          <div class="code-block" style="max-height:220px;background:var(--bg-fill);white-space:pre-wrap;">${escapeHtml(info.positive)}</div>
          ${!state.activePath ? `<div class="tiny tertiary mt-8">提示：「装入拼装栏」需要队列中至少有一个选中的模型作为提示词载体。</div>` : ''}
        </div>
      ` : ''}

      ${info.negative ? `
        <div class="card" style="padding:14px 16px;">
          <div class="flex mb-8" style="justify-content:space-between;">
            <span class="small bold">反向提示词 (Negative Prompt)</span>
            <button class="btn btn-outline btn-sm" type="button" id="ip-copy-neg">复制反向提示词</button>
          </div>
          <div class="code-block" style="max-height:140px;background:var(--bg-fill);white-space:pre-wrap;">${escapeHtml(info.negative)}</div>
        </div>
      ` : ''}

      ${Object.keys(info.raw_fields || {}).length ? `
        <details class="fold-card">
          <summary><span>原始内嵌字段（${Object.keys(info.raw_fields).length} 项）</span><span class="tiny tertiary">点击展开</span></summary>
          <div class="fold-content">
            ${Object.entries(info.raw_fields).map(([k, v]) => `
              <div class="mb-12">
                <div class="tiny bold mono muted mb-8">${escapeHtml(k)}</div>
                <div class="code-block" style="max-height:220px;">${escapeHtml(v)}</div>
              </div>
            `).join('')}
          </div>
        </details>
      ` : ''}
    `;

    content.querySelector('#ip-preview-box')?.addEventListener('click', () => {
      openModal({
        title: info.name,
        size: 'xl',
        flushBody: true,
        bodyHTML: `<div style="background:#111;display:flex;align-items:center;justify-content:center;padding:14px;"><img src="${escapeAttr(localImageUrl(info.path, 0))}" style="max-width:100%;max-height:76vh;object-fit:contain;border-radius:8px;"></div>`,
      });
    });

    content.querySelector('#ip-copy-pos')?.addEventListener('click', () => copyText(info.positive, false, '正向提示词'));
    content.querySelector('#ip-copy-pos-clean')?.addEventListener('click', () => copyText(stripLoraTokens(info.positive), false, '纯提示词'));
    content.querySelector('#ip-copy-neg')?.addEventListener('click', () => copyText(info.negative, false, '反向提示词'));
    content.querySelector('#ip-copy-loras')?.addEventListener('click', () => {
      const s = loras.map(l => `<lora:${l.name}:${l.strength !== null && l.strength !== undefined && l.strength !== '' ? l.strength : '1.0'}>`).join(', ');
      copyText(s, false, 'LoRA 串');
    });

    content.querySelector('#ip-load-pos')?.addEventListener('click', () => {
      if (!state.activePath || !state.items.has(state.activePath)) {
        toast('请先导入并选中一个模型，才能把提示词装入拼装栏', 'info');
        return;
      }
      const targetItem = state.items.get(state.activePath);
      const clean = stripLoraTokens(info.positive);
      const tags = clean.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
      const added = ctx.mergeTagsIntoPrompt(targetItem, tags);
      toast(`已将 ${added} 个标签片段装入当前模型的提示词拼装栏`, 'success', 3000, targetItem.info ? targetItem.info.name : '');
      modalHandle.close();
      ctx.switchTab('tags');
    });
  }
}
