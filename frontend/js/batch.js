// 批量处理与汇总导出弹窗

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, confirmDialog } from './ui.js';
import { api } from './api.js';
import { state } from './state.js';

const EXPORT_COLS = [
  ['file_name', '文件名', true],
  ['file_path', '文件路径', false],
  ['format', '格式', false],
  ['file_size_mb', '文件大小(MB)', true],
  ['base_family', '底模标签', true],
  ['train_base', '训练基底（特调）', true],
  ['stated_base', '元数据底模字段', true],
  ['network_type', '网络类型', true],
  ['rank', 'Rank (张量推断)', true],
  ['rank_from_meta', 'Dim (元数据)', false],
  ['alpha', 'Alpha', true],
  ['model_name', '模型名称', false],
  ['resolution', '训练分辨率', true],
  ['learning_rate', '学习率', true],
  ['unet_lr', 'UNet 学习率', false],
  ['text_encoder_lr', '文本编码器学习率', false],
  ['optimizer', '优化器', true],
  ['lr_scheduler', 'LR 调度器', false],
  ['num_epochs', '训练轮数', false],
  ['max_train_steps', '最大训练步数', true],
  ['batch_size', 'Batch Size', false],
  ['metadata_triggers', '作者记录触发词', false],
  ['top_tags', '高频标签 Top 10', true],
  ['civitai_name', 'CivitAI 模型名称', true],
  ['civitai_trained_words', 'CivitAI 官方触发词', true],
  ['civitai_url', 'CivitAI 链接', false],
  ['sha256', 'SHA-256', false],
];

function buildSummaryRow(item) {
  const info = item.info || {};
  const a = info.analysis || {};
  const p = info.parsed_metadata || {};
  const tags = (info.tags && info.tags.items) ? info.tags.items.slice(0, 10).map(t => t.tag).join(', ') : '';
  const card = item.online.card || info.cached_online || {};
  const st = info.stem || info.path || '';
  return {
    file_name: info.name || (st + (info.ext || '')),
    file_path: item.path || info.path || '',
    format: (info.ext || '').replace('.', '').toUpperCase(),
    file_size_mb: info.file_size ? +(info.file_size / 1048576).toFixed(2) : '',
    base_family: a.base_family || '',
    train_base: a.train_base || '',
    stated_base: a.stated_base || '',
    network_type: a.network_type || '',
    rank: a.rank || '',
    rank_from_meta: a.rank_from_meta || '',
    alpha: a.alpha || '',
    model_name: a.model_title || st,
    resolution: p.ss_resolution || '',
    learning_rate: p.ss_learning_rate || '',
    unet_lr: p.ss_unet_lr || '',
    text_encoder_lr: p.ss_text_encoder_lr || '',
    optimizer: p.ss_optimizer || '',
    lr_scheduler: p.ss_lr_scheduler || '',
    num_epochs: p.ss_num_epochs || '',
    max_train_steps: p.ss_max_train_steps || '',
    batch_size: p.ss_train_batch_size || '',
    metadata_triggers: (a.metadata_triggers || []).join(', '),
    top_tags: tags,
    civitai_name: card.model_name ? `${card.model_name}${card.version_name ? ' - ' + card.version_name : ''}` : '',
    civitai_trained_words: Array.isArray(card.trained_words) ? card.trained_words.join(', ') : '',
    civitai_url: card.web_url || '',
    sha256: item.hashes.sha256 || (info.cached_hashes && info.cached_hashes.sha256) || '',
  };
}

export function openBatchModal(ctx) {
  if (!state.order.length) {
    toast('队列里还没有模型，请先导入模型文件或文件夹', 'info');
    return;
  }

  let scope = 'all';
  let fmt = 'csv';
  let batchAction = 'strip_paths';

  const bodyHTML = `
    <div class="card mb-16">
      <div class="card-header">
        <h3 class="card-title">${icon('filter', 15)} 作用范围</h3>
      </div>
      <div class="flex wrap gap-16">
        <label class="checkbox-label"><input type="radio" name="batch-scope" value="all" checked> 整个队列（<span id="cnt-all">${state.order.length}</span> 个）</label>
        <label class="checkbox-label"><input type="radio" name="batch-scope" value="current"> 仅当前选中的模型</label>
      </div>
      <div class="tiny tertiary mt-8" id="scope-st-warn"></div>
    </div>

    <div class="card mb-12">
      <div class="card-header">
        <h3 class="card-title">${icon('file-text', 15)} 汇总清单导出（只读，不修改模型）</h3>
        <div class="card-actions">
          <div class="segmented seg-sm" id="export-fmt-seg">
            <button type="button" class="seg-btn active" data-fmt="csv">CSV (Excel)</button>
            <button type="button" class="seg-btn" data-fmt="json">JSON</button>
            <button type="button" class="seg-btn" data-fmt="md">Markdown</button>
          </div>
        </div>
      </div>

      <div class="flex justify-between items-center mb-8">
        <span class="tiny muted">勾选需要导出的列（CSV 使用 UTF-8 BOM 编码，Excel 打开中文不乱码）</span>
        <div class="flex gap-8">
          <button class="btn btn-ghost btn-sm" type="button" id="exp-select-all">全选</button>
          <button class="btn btn-ghost btn-sm" type="button" id="exp-select-rec">常用列</button>
        </div>
      </div>
      <div class="export-col-grid" id="export-cols-grid">
        ${EXPORT_COLS.map(([k, label, def]) => `
          <label class="checkbox-label">
            <input type="checkbox" data-col="${k}" data-def="${def ? '1' : '0'}" ${def ? 'checked' : ''}>
            <span>${escapeHtml(label)}</span>
          </label>
        `).join('')}
      </div>
      <div class="flex justify-end mt-12">
        <button class="btn btn-primary btn-sm" type="button" id="btn-export-summary">${icon('download', 13)}导出汇总表…</button>
      </div>
    </div>

    <details class="fold-card mb-0" id="batch-clean-fold">
      <summary><span class="summary-inline-title">${icon('shield', 15)} 高级：批量修改元数据（谨慎）</span><span class="tiny tertiary">仅对 .safetensors 生效 · 权重保留</span></summary>
      <div class="fold-content">
        <div class="flex wrap gap-8 mb-12">
          <button type="button" class="btn btn-sm btn-primary batch-op-btn" data-bop="strip_paths">清理本地路径痕迹</button>
          <button type="button" class="btn btn-sm btn-secondary batch-op-btn" data-bop="set_fields">批量写入指定字段</button>
          <button type="button" class="btn btn-sm btn-secondary batch-op-btn" data-bop="purge">清空全部元数据</button>
        </div>

        <div id="bop-desc" class="small muted mb-12 lh-relaxed"></div>
        <div id="bop-extra-fields" class="mb-12" hidden>
          <div class="tiny muted mb-8">每行填写一条 <code>键名=值</code>（会覆盖已有同名字段）：</div>
          <textarea class="input mono" id="batch-fields-ta" rows="4" placeholder="ss_training_comment=By LoRA Lens&#10;modelspec.title=我的模型"></textarea>
        </div>

        <div class="flex wrap items-center justify-between gap-10">
          <label class="switch-inline">
            <span class="switch"><input type="checkbox" id="batch-backup-chk" ${state.config.autoBackup !== false ? 'checked' : ''}><span class="switch-slider"></span></span>
            写入前自动备份 .bak
          </label>
          <button class="btn btn-primary btn-sm" type="button" id="btn-run-batch">执行批量处理</button>
        </div>
      </div>
    </details>
  `;

  openModal({
    title: '批量处理与汇总导出',
    size: 'lg',
    bodyHTML,
    onMount: (root, close) => {
      const updateScopeWarn = () => {
        const paths = getScopedPaths();
        const stCount = paths.filter(p => state.items.get(p) && state.items.get(p).info && state.items.get(p).info.read_only).length;
        document.querySelector('#scope-st-warn').textContent = `当前范围 ${paths.length} 个模型，其中 ${stCount} 个为 GGUF/CKPT 只读格式（批量清洗时自动跳过，但可参与汇总导出）。`;
      };

      root.querySelectorAll('input[name="batch-scope"]').forEach(r => {
        r.addEventListener('change', () => {
          scope = root.querySelector('input[name="batch-scope"]:checked').value;
          updateScopeWarn();
        });
      });
      updateScopeWarn();

      function getScopedPaths() {
        if (scope === 'current') return state.activePath ? [state.activePath] : [];
        return [...state.order];
      }

      function describeAction() {
        const descEl = document.querySelector('#bop-desc');
        document.querySelectorAll('[data-bop]').forEach(b => {
          const op = b.getAttribute('data-bop');
          const active = op === batchAction;
          const cls = active
            ? (op === 'purge' ? 'btn-danger-soft is-active' : 'btn-secondary is-op-active')
            : 'btn-secondary';
          b.className = `btn btn-sm batch-op-btn ${cls}`;
          b.setAttribute('aria-pressed', active ? 'true' : 'false');
        });
        const extraBox = document.querySelector('#bop-extra-fields');
        if (extraBox) extraBox.hidden = batchAction !== 'set_fields';
        if (batchAction === 'strip_paths') {
          descEl.innerHTML = '删除训练目录字段 <code>ss_dataset_dirs</code>，并清理其他元数据文本里的本地盘符绝对路径（如 <code>C:\\Users\\...</code>），保护你的电脑用户名与目录隐私，适合在分享模型前使用。';
        } else if (batchAction === 'set_fields') {
          descEl.innerHTML = '向范围内的模型批量写入或覆盖指定键值（例如统一加上作者署名、版本号或使用说明）。';
        } else {
          descEl.innerHTML = '<span class="text-danger semibold">注意：这会移除文件中的全部训练元数据（触发词记录、学习率、网络参数说明等），让模型变成干净的纯权重文件。权重张量完全不变；如开启备份可随时从 .bak 还原。</span>';
        }
      }
      describeAction();

      root.querySelectorAll('[data-bop]').forEach(b => {
        b.addEventListener('click', () => { batchAction = b.getAttribute('data-bop'); describeAction(); });
      });

      document.querySelector('#btn-run-batch').addEventListener('click', async () => {
        const paths = getScopedPaths();
        if (!paths.length) { toast('范围内没有模型', 'info'); return; }
        const backup = document.querySelector('#batch-backup-chk').checked;
        let extra_fields = null;
        if (batchAction === 'set_fields') {
          extra_fields = {};
          const lines = document.querySelector('#batch-fields-ta').value.split(/\r?\n/);
          for (const line of lines) {
            const t = line.trim();
            if (!t || t.startsWith('#')) continue;
            const eq = t.indexOf('=');
            if (eq <= 0) { toast(`行「${t}」格式不正确，请使用 键名=值`, 'warn'); return; }
            extra_fields[t.slice(0, eq).trim()] = t.slice(eq + 1);
          }
          if (!Object.keys(extra_fields).length) { toast('请至少填写一个要写入的键值', 'warn'); return; }
        }

        const actionName = batchAction === 'strip_paths' ? '清理本地路径痕迹' : batchAction === 'purge' ? '清空全部训练元数据' : `写入 ${Object.keys(extra_fields).length} 个字段`;
        const ok = await confirmDialog({
          title: `确认执行「${actionName}」？`,
          message: `将对范围内 ${paths.length} 个文件执行操作（非 .safetensors 文件会被自动跳过）。${backup ? '每个被修改的原文件都会在旁边生成 .bak 备份。' : '<b class="text-danger">你已关闭 .bak 备份，写入将直接生效。</b>'}`,
          confirmText: '开始执行',
          danger: batchAction === 'purge' || !backup,
        });
        if (!ok) return;

        const runBtn = document.querySelector('#btn-run-batch');
        runBtn.disabled = true;
        runBtn.innerHTML = `<span class="spinner spinner-on-solid"></span>正在处理 0 / ${paths.length}…`;
        try {
          // 分批调用接口，避免超大批量一次性阻塞过久且能实时显示进度
          const allResults = [];
          let successSum = 0;
          const CHUNK = 12;
          for (let i = 0; i < paths.length; i += CHUNK) {
            const part = paths.slice(i, i + CHUNK);
            runBtn.innerHTML = `正在处理 ${Math.min(i + CHUNK, paths.length)} / ${paths.length}…`;
            const r = await api('metadata/batch', { paths: part, batch_action: batchAction, extra_fields, backup });
            const results = r.results || [];
            for (const itemRes of results) {
              allResults.push(itemRes);
              if (itemRes.ok) successSum++;
            }
          }
          const errs = allResults.filter(r => !r.ok && !(r.error || '').includes('跳过非 .safetensors'));
          openModal({
            title: '批量处理完成',
            bodyHTML: `
              <div class="stat-grid stat-grid-3 mb-12">
                <div class="stat-box"><div class="stat-label">总计</div><div class="stat-value">${allResults.length}</div></div>
                <div class="stat-box"><div class="stat-label">成功修改</div><div class="stat-value text-success">${successSum}</div></div>
                <div class="stat-box"><div class="stat-label">未成功 / 跳过</div><div class="stat-value">${allResults.length - successSum}</div></div>
              </div>
              ${allResults.some(r => !r.ok) ? `
                <div class="tiny muted mb-8">未处理或失败原因：</div>
                <div class="code-block code-block-200">${escapeHtml(allResults.filter(r => !r.ok).map(r => `${(r.path || '').split(/[\\/]/).pop()}：${r.error || '未知原因'}`).join('\n'))}</div>
              ` : `<div class="small muted">范围内所有可修改的模型均已成功处理。</div>`}
            `,
            footerHTML: `<button class="btn btn-primary" type="button" data-done>完成</button>`,
            onMount: (r, c) => r.querySelector('[data-done]').addEventListener('click', () => c()),
          });
          await ctx.refreshInspectedPaths(paths);
          toast(`批量处理结束：成功 ${successSum} 个`, successSum ? 'success' : 'info', 3500);
        } catch (e) {
          toast(`批量处理异常中断：${e.message}`, 'error', 4500);
        } finally {
          runBtn.disabled = false;
          runBtn.textContent = '执行批量处理';
        }
      });

      root.querySelectorAll('[data-fmt]').forEach(b => {
        b.addEventListener('click', () => {
          fmt = b.getAttribute('data-fmt');
          root.querySelectorAll('[data-fmt]').forEach(x => x.classList.toggle('active', x === b));
        });
      });

      document.querySelector('#exp-select-all').addEventListener('click', () => {
        root.querySelectorAll('[data-col]').forEach(c => { c.checked = true; });
      });
      document.querySelector('#exp-select-rec').addEventListener('click', () => {
        root.querySelectorAll('[data-col]').forEach(c => { c.checked = c.getAttribute('data-def') === '1'; });
      });

      document.querySelector('#btn-export-summary').addEventListener('click', async () => {
        const paths = getScopedPaths();
        if (!paths.length) { toast('范围内没有模型可导出', 'info'); return; }
        const columns = Array.from(root.querySelectorAll('[data-col]:checked')).map(c => c.getAttribute('data-col'));
        if (!columns.length) { toast('请至少勾选一列', 'warn'); return; }

        // 确保范围内未加载完 info 的模型先尝试读取
        const pending = paths.filter(p => { const it = state.items.get(p); return it && !it.info; });
        if (pending.length) {
          toast(`正在读取 ${pending.length} 个尚未解析的文件…`, 'info', 2000);
          await Promise.allSettled(pending.map(p => ctx.loadSingleInspect(p)));
        }
        const rows = paths.map(p => state.items.get(p)).filter(Boolean).map(buildSummaryRow);

        // 选择保存位置
        const d = await api('dialog', {
          kind: 'pick_save',
          options: { directory: '', default_name: `LoRA汇总_${new Date().toISOString().slice(0, 10)}.${fmt === 'md' ? 'md' : fmt}`, format: fmt },
        });
        let dest = '';
        if (d.native_unavailable) {
          dest = prompt(`请输入导出保存路径（以 .${fmt} 结尾）：`, `D:\\LoRA汇总_${new Date().toISOString().slice(0, 10)}.${fmt}`);
        } else {
          dest = (d.paths && d.paths[0]) || '';
        }
        if (!dest) return;

        try {
          const r = await api('export/summary', { rows, format: fmt, dest_path: dest, columns });
          toast(`成功导出 ${r.rows} 行汇总数据`, 'success', 4200, r.dest_path);
          const okOpen = await confirmDialog({ title: '导出成功', message: `文件已保存到：<br><span class="mono small">${escapeHtml(r.dest_path)}</span>`, confirmText: '打开所在位置', cancelText: '关闭' });
          if (okOpen) ctx.openExternal('reveal', r.dest_path).catch(() => {});
        } catch (e) {
          toast(`导出失败：${e.message}`, 'error', 4200);
        }
      });
    },
  });
}
