// 元数据编辑器：表格编辑 + 高亮 JSON 源码双模式、嵌套 JSON 弹窗编辑、安全写回与 .bak 还原

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, confirmDialog, copyText, highlightJson } from './ui.js';
import { api } from './api.js';
import { state, dirtyKeys, sortedMetaObject, buildEditMetaFromInfo } from './state.js';

// 按需拉取完整（未省略超长字段）的元数据，保证浏览与写回绝不丢失 ss_tag_frequency 等大字段
export function ensureFullMeta(item, forceRefresh = false) {
  if (!item || !item.info) return Promise.resolve(false);
  if (!forceRefresh && !item.info.metadata_slim) return Promise.resolve(true);
  if (item._fullMetaPromise) return item._fullMetaPromise;

  const prevEdit = { ...(item.editMeta || {}) };
  const prevSaved = { ...(item.savedMeta || {}) };
  const wasDirty = item.editorMode !== 'json' && prevEdit && Object.keys(prevSaved).some(k => String(prevEdit[k]) !== String(prevSaved[k])) ||
    Object.keys(prevEdit).some(k => !(k in prevSaved));

  item._fullMetaPromise = api('files/metadata', { path: item.path }).then(r => {
    item._fullMetaPromise = null;
    if (!r || r.ok === false || !r.raw_metadata) throw new Error((r && r.error) || '读取完整元数据失败');
    item.info.raw_metadata = { ...r.raw_metadata };
    item.info.parsed_metadata = { ...(r.parsed_metadata || {}) };
    item.info.metadata_slim = false;
    item.info.omitted_meta_keys = [];
    item.info.meta_key_count = r.meta_key_count || Object.keys(r.raw_metadata).length;

    const nextSaved = buildEditMetaFromInfo(item.info);
    const nextEdit = { ...nextSaved };
    // 保留拉取期间用户对短字段的未保存修改
    for (const [k, v] of Object.entries(prevEdit)) {
      if (!Object.prototype.hasOwnProperty.call(prevSaved, k) || String(prevSaved[k]) !== String(v)) {
        nextEdit[k] = v;
      }
    }
    item.savedMeta = nextSaved;
    item.editMeta = nextEdit;
    if (item.editorMode === 'json') {
      item.editorJsonText = JSON.stringify(sortedMetaObject(nextEdit), null, 2);
      item._jsonInitialized = true;
    }
    return true;
  }).catch(e => {
    item._fullMetaPromise = null;
    toast(`读取完整元数据失败：${e.message}`, 'error', 3500);
    return false;
  });
  return item._fullMetaPromise;
}

function normalizeToString(v) {
  if (typeof v === 'string') return v;
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function tryPrettyJsonStr(val) {
  if (typeof val !== 'string') return null;
  const t = val.trim();
  if (!((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']')))) return null;
  try {
    const parsed = JSON.parse(t);
    if (parsed && typeof parsed === 'object') return JSON.stringify(parsed, null, 2);
  } catch (e) { /* ignore */ }
  return null;
}

function dirName(p) {
  const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return idx > 0 ? p.slice(0, idx) : '';
}

export function renderMetaEditor(container, item, ctx) {
  const info = item.info;
  if (info.metadata_slim && !item._fullMetaPromise) {
    ensureFullMeta(item).then(ok => {
      if (ok && state.activeTab === 'meta' && state.activePath === item.path && container.isConnected) {
        renderMetaEditor(container, item, ctx);
        if (ctx.renderTopbar) ctx.renderTopbar();
      }
    });
  }
  container.innerHTML = `
    ${info.read_only ? `
      <div class="tiny muted mb-8" style="display:flex;gap:6px;align-items:center;">${icon('info', 12)}<span>${escapeHtml(info.format_note || '只读格式不支持写回，可浏览与复制键值。')}</span></div>
    ` : ''}

    <div class="card">
      <div class="editor-toolbar">
        <div class="editor-toolbar-left">
          <div class="segmented seg-sm">
            <button class="seg-btn ${item.editorMode === 'table' ? 'active' : ''}" type="button" data-mode="table">键值</button>
            <button class="seg-btn ${item.editorMode === 'tree' ? 'active' : ''}" type="button" data-mode="tree">树形</button>
            <button class="seg-btn ${item.editorMode === 'json' ? 'active' : ''}" type="button" data-mode="json">JSON 源码</button>
          </div>
          ${item.editorMode !== 'json' ? `
            <div class="search-box">
              <span class="search-icon">${icon('search', 13)}</span>
              <input type="text" id="meta-search-input" class="input input-sm" placeholder="${item.editorMode === 'tree' ? '搜索节点键名或内容…' : '搜索键名、中文说明或内容…'}" value="${escapeAttr(item.metaSearch)}" autocomplete="off">
            </div>
            ${item.editorMode === 'table' && !info.read_only ? `<button class="btn btn-secondary btn-sm" type="button" id="btn-add-meta-field">${icon('plus', 13)}新增字段</button>` : ''}
          ` : `
            <button class="btn btn-secondary btn-sm" type="button" id="btn-format-json">${icon('wand', 13)}格式化</button>
            <button class="btn ${item.jsonWrap !== false ? 'btn-primary' : 'btn-secondary'} btn-sm" type="button" id="btn-toggle-json-wrap" title="开启或关闭长行自动换行">自动换行</button>
            <button class="btn btn-outline btn-sm" type="button" id="btn-copy-json">${icon('copy', 13)}复制</button>
            <span id="json-valid-badge"></span>
          `}
        </div>
        <div class="editor-toolbar-right">
          <span class="small muted" id="meta-count-text"></span>
          <button class="btn btn-ghost btn-sm" type="button" id="btn-revert-meta" title="放弃未保存的修改，恢复到文件当前内容">${icon('undo', 13)}撤销改动</button>
        </div>
      </div>

      <div id="editor-body-area"></div>
      <div id="json-error-line" class="tiny mt-8" style="color:var(--red);display:none;"></div>

      ${!info.read_only ? `
        <div class="editor-savebar">
          <div class="flex wrap gap-12">
            <div class="segmented seg-sm" id="save-mode-seg">
              <button type="button" class="seg-btn active" data-savemode="inplace">原位写回</button>
              <button type="button" class="seg-btn" data-savemode="save_as">另存为新文件</button>
            </div>
            <label class="switch-inline" id="lbl-backup-toggle" title="写入前在原文件旁生成 文件名.bak 备份">
              <span class="switch"><input type="checkbox" id="chk-backup" ${state.config.autoBackup !== false ? 'checked' : ''}><span class="switch-slider"></span></span>
              备份原文件 (.bak)
            </label>
          </div>
          <div class="flex wrap gap-8">
            <button class="btn btn-ghost btn-sm" type="button" id="btn-restore-bak" title="用同目录下的 .bak 备份覆盖还原当前模型">${icon('undo', 13)}从 .bak 还原</button>
            <button class="btn btn-primary" type="button" id="btn-save-meta">${icon('save', 14)}<span id="save-btn-label">保存元数据</span></button>
          </div>
        </div>
      ` : ''}
    </div>
  `;

  let saveMode = 'inplace';

  function updateHeaderStatus() {
    const changed = dirtyKeys(item);
    const countEl = container.querySelector('#meta-count-text');
    const totalKeys = Object.keys(item.editMeta).length;
    countEl.innerHTML = `共 ${totalKeys} 个键 ${changed.length ? `<span class="badge badge-orange ml-8" style="margin-left:8px;">${changed.length} 处未保存</span>` : ''}`;

    const saveBtn = container.querySelector('#btn-save-meta');
    const saveLabel = container.querySelector('#save-btn-label');
    if (saveBtn) {
      saveBtn.disabled = (item.editorMode === 'json' && !item.jsonValid) || (changed.length === 0);
      if (saveLabel) saveLabel.textContent = saveMode === 'inplace' ? '保存元数据' : '另存为新文件…';
    }
  }

  function syncJsonToMeta(silentFail = false) {
    let parsed;
    try {
      parsed = JSON.parse(item.editorJsonText);
    } catch (e) {
      item.jsonValid = false;
      item.jsonError = e.message;
      if (!silentFail) toast(`JSON 语法有误，无法应用：${e.message}`, 'error', 3500);
      return false;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      item.jsonValid = false;
      item.jsonError = '元数据顶层必须是键值对象 { "key": "value", ... }，不能是数组或标量';
      if (!silentFail) toast(item.jsonError, 'error', 3500);
      return false;
    }
    item.jsonValid = true;
    item.jsonError = '';
    const next = {};
    for (const [k, v] of Object.entries(parsed)) {
      next[String(k)] = normalizeToString(v);
    }
    item.editMeta = next;
    return true;
  }

  function renderBody() {
    const area = container.querySelector('#editor-body-area');
    const errLine = container.querySelector('#json-error-line');
    const validBadge = container.querySelector('#json-valid-badge');

    if (item.editorMode === 'json') {
      area.innerHTML = `
        <div class="code-editor-wrap ${item.jsonWrap !== false ? 'wrap-lines' : ''}">
          <pre aria-hidden="true"><code id="json-highlight-code"></code></pre>
          <textarea id="json-editor-textarea" spellcheck="false" autocapitalize="off" autocomplete="off" autocorrect="off">${escapeHtml(item.editorJsonText)}</textarea>
        </div>
        <div class="tiny tertiary mt-8">提示：safetensors 官方规范要求 <code>__metadata__</code> 的所有值均为字符串。切回「键值表格」或保存时，会自动把数字/布尔/对象转为字符串（对象转为紧凑 JSON 字符串）。修改后需点击下方「保存元数据」才会写入文件。</div>
      `;
      const ta = area.querySelector('#json-editor-textarea');
      const code = area.querySelector('#json-highlight-code');
      let debounceTimer = null;

      const paint = () => {
        code.innerHTML = highlightJson(item.editorJsonText) + '\n';
        code.parentElement.scrollTop = ta.scrollTop;
        code.parentElement.scrollLeft = ta.scrollLeft;
      };
      paint();

      ta.addEventListener('scroll', () => {
        code.parentElement.scrollTop = ta.scrollTop;
        code.parentElement.scrollLeft = ta.scrollLeft;
      });
      ta.addEventListener('keydown', (e) => {
        if (e.key === 'Tab') {
          e.preventDefault();
          const s = ta.selectionStart, en = ta.selectionEnd;
          ta.setRangeText('  ', s, en, 'end');
          item.editorJsonText = ta.value;
          paint();
          updateJsonValidityUI();
        }
      });
      ta.addEventListener('input', () => {
        item.editorJsonText = ta.value;
        paint();
        clearTimeout(debounceTimer);
        debounceTimer = setTimeout(updateJsonValidityUI, 220);
      });

      function updateJsonValidityUI() {
        syncJsonToMeta(true);
        // 注意：在 JSON 模式下只更新校验状态，不立刻覆盖 editMeta 中未完成的输入。
        // 因此重新解析纯语法即可（上面 syncJsonToMeta 在校验通过时已把字符串规范化）：
        // 为避免 JSON 视图下打字中途改变内部 editMeta 造成数据丢失，这里恢复纯语法检查：
        try {
          const parsed = JSON.parse(item.editorJsonText);
          item.jsonValid = !!(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
          item.jsonError = item.jsonValid ? '' : 'JSON 顶层必须是对象 { ... }';
        } catch (err) {
          item.jsonValid = false;
          item.jsonError = err.message;
        }
        if (validBadge) {
          validBadge.innerHTML = item.jsonValid
            ? `<span class="badge badge-green">${icon('check', 11)}格式有效</span>`
            : `<span class="badge badge-red">语法错误</span>`;
        }
        if (errLine) {
          errLine.style.display = item.jsonValid ? 'none' : 'block';
          errLine.textContent = item.jsonValid ? '' : `错误详情：${item.jsonError}`;
        }
        updateHeaderStatus();
      }
      updateJsonValidityUI();

      container.querySelector('#btn-format-json')?.addEventListener('click', () => {
        try {
          const parsed = JSON.parse(item.editorJsonText);
          item.editorJsonText = JSON.stringify(sortedMetaObject(parsed), null, 2);
          ta.value = item.editorJsonText;
          paint();
          updateJsonValidityUI();
          toast('JSON 已格式化', 'success', 1500);
        } catch (e) {
          toast(`格式化失败：${e.message}`, 'error');
        }
      });

      container.querySelector('#btn-toggle-json-wrap')?.addEventListener('click', (e) => {
        item.jsonWrap = item.jsonWrap === false;
        const wrapEl = area.querySelector('.code-editor-wrap');
        if (wrapEl) wrapEl.classList.toggle('wrap-lines', item.jsonWrap !== false);
        e.currentTarget.className = `btn btn-sm ${item.jsonWrap !== false ? 'btn-primary' : 'btn-secondary'}`;
        paint();
      });

      container.querySelector('#btn-copy-json')?.addEventListener('click', () => {
        copyText(item.editorJsonText, false, 'JSON 源码');
      });
    } else if (item.editorMode === 'tree') {
      renderTreeBody(area);
    } else {
      renderTableBody(area);
    }
    updateHeaderStatus();
  }

  // ---- 树形浏览模式（只读结构化展开嵌套 JSON 字段，支持复制子树） ----
  function unwrapNested(val, depth = 0) {
    if (depth >= 2 || typeof val !== 'string') return val;
    const t = val.trim();
    if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
      try {
        const p = JSON.parse(t);
        if (p && typeof p === 'object') return unwrapNested(p, depth + 1);
      } catch (e) { /* keep raw */ }
    }
    return val;
  }

  function renderTreeBody(area) {
    if (!area) return;
    if (!item._treeOpenSet) item._treeOpenSet = new Set();
    const openSet = item._treeOpenSet;
    const q = (item.metaSearch || '').trim().toLowerCase();

    const nodeMatchesQuery = (key, val, depth) => {
      if (!q) return true;
      const label = String(key).toLowerCase();
      const rawStr = typeof val === 'string' ? val : JSON.stringify(val);
      if (label.includes(q) || (rawStr && rawStr.toLowerCase().includes(q))) return true;
      if (val && typeof val === 'object' && depth < 6) {
        return Object.entries(val).some(([k, v]) => nodeMatchesQuery(k, v, depth + 1));
      }
      return false;
    };

    const renderNode = (key, rawVal, pathStr, depth) => {
      const val = unwrapNested(rawVal);
      const isObj = val && typeof val === 'object' && !Array.isArray(val);
      const isArr = Array.isArray(val);
      const isBranch = (isObj && Object.keys(val).length > 0) || (isArr && val.length > 0);
      const isOpen = q ? true : openSet.has(pathStr);

      if (isBranch) {
        const entries = isArr ? val.map((v, i) => [String(i), v]) : Object.entries(val);
        const filtered = q ? entries.filter(([k, v]) => nodeMatchesQuery(k, v, depth + 1)) : entries;
        const meta = isArr ? `数组 · ${val.length} 项` : `对象 · ${Object.keys(val).length} 项`;
        return `
          <details class="mtree-node" data-tpath="${escapeAttr(pathStr)}" ${isOpen ? 'open' : ''} style="--tdepth:${depth}">
            <summary class="mtree-summary">
              <span class="mtree-caret">▸</span>
              <span class="mtree-key mono">${escapeHtml(String(key))}</span>
              <span class="mtree-type">${meta}</span>
              <button type="button" class="mtree-copy btn-ghost-mini" data-tcopy="${escapeAttr(pathStr)}" title="复制该节点 JSON">复制</button>
            </summary>
            <div class="mtree-children">
              ${filtered.slice(0, 500).map(([k, v], i) => renderNode(k, v, `${pathStr}.${k}`, depth + 1)).join('') || '<div class="tiny tertiary" style="padding:4px 12px;">无匹配子节点</div>'}
            </div>
          </details>
        `;
      }
      const disp = val === null || val === undefined ? 'null' : String(val);
      const short = disp.length > 220 ? disp.slice(0, 220) + '…' : disp;
      const lbl = depth === 0 && state.labels[key] ? `<span class="mtree-label">${escapeHtml(state.labels[key])}</span>` : '';
      return `
        <div class="mtree-leaf" style="--tdepth:${depth}" title="${escapeAttr(String(key) + '\n' + disp)}">
          <span class="mtree-key mono">${escapeHtml(String(key))}</span>
          ${lbl}
          <span class="mtree-val">${escapeHtml(short)}</span>
          <button type="button" class="mtree-copy btn-ghost-mini" data-tcopy="${escapeAttr(pathStr)}" title="复制值">复制</button>
        </div>
      `;
    };

    const allEntries = Object.entries(item.editMeta || {}).sort(([a], [b]) => {
      const am = a.startsWith('ss_') || a.startsWith('modelspec.') ? 0 : 1;
      const bm = b.startsWith('ss_') || b.startsWith('modelspec.') ? 0 : 1;
      return am !== bm ? am - bm : a.localeCompare(b);
    });
    const topShown = q ? allEntries.filter(([k, v]) => nodeMatchesQuery(k, v, 0)) : allEntries;

    // 建立路径 -> 原始值索引用于复制
    const copyIndex = new Map();
    const indexNode = (k, rawV, p, d) => {
      if (d > 7) return;
      const v = unwrapNested(rawV);
      copyIndex.set(p, v);
      if (v && typeof v === 'object') {
        const ent = Array.isArray(v) ? v.entries() : Object.entries(v);
        for (const [ck, cv] of ent) indexNode(ck, cv, `${p}.${ck}`, d + 1);
      }
    };
    for (const [k, v] of allEntries) indexNode(k, v, k, 0);

    area.innerHTML = `
      <div class="mtree-toolbar">
        <span class="tiny tertiary">共 ${topShown.length} 个顶层字段 · 嵌套 JSON 字段已自动展开为子节点（只读浏览，修改请用「键值」或「JSON 源码」）</span>
        <div class="flex gap-6">
          <button type="button" class="btn btn-ghost btn-sm" id="mtree-expand-all">全部展开</button>
          <button type="button" class="btn btn-ghost btn-sm" id="mtree-collapse-all">全部收起</button>
        </div>
      </div>
      <div class="mtree-wrap">
        ${topShown.length ? topShown.map(([k, v]) => renderNode(k, v, k, 0)).join('') : `<div class="empty-state" style="padding:28px 10px;"><div class="muted small">没有匹配「${escapeHtml(q)}」的字段。</div></div>`}
      </div>
    `;

    const collectPaths = () => {
      openSet.clear();
      area.querySelectorAll('details.mtree-node').forEach(d => {
        if (d.open) openSet.add(d.getAttribute('data-tpath'));
      });
    };

    area.querySelectorAll('details.mtree-node').forEach(det => {
      det.addEventListener('toggle', () => {
        if (!det.isConnected) return;
        const p = det.getAttribute('data-tpath');
        if (det.open) openSet.add(p); else openSet.delete(p);
      });
    });

    area.querySelectorAll('[data-tcopy]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const p = btn.getAttribute('data-tcopy');
        const v = copyIndex.get(p);
        const text = v !== null && typeof v === 'object' ? JSON.stringify(v, null, 2) : String(v == null ? '' : v);
        copyText(text, false, '字段内容');
      });
    });

    area.querySelector('#mtree-expand-all')?.addEventListener('click', () => {
      area.querySelectorAll('details.mtree-node').forEach(d => { d.open = true; openSet.add(d.getAttribute('data-tpath')); });
    });
    area.querySelector('#mtree-collapse-all')?.addEventListener('click', () => {
      area.querySelectorAll('details.mtree-node').forEach(d => { d.open = false; openSet.delete(d.getAttribute('data-tpath')); });
    });
  }

  function renderTableBody(area) {
    const q = (item.metaSearch || '').trim().toLowerCase();
    const keys = Object.keys(item.editMeta).sort((a, b) => {
      const aMeta = a.startsWith('ss_') || a.startsWith('modelspec.') ? 0 : 1;
      const bMeta = b.startsWith('ss_') || b.startsWith('modelspec.') ? 0 : 1;
      if (aMeta !== bMeta) return aMeta - bMeta;
      return a.localeCompare(b);
    });
    const shownKeys = keys.filter(k => {
      if (!q) return true;
      const lbl = (state.labels[k] || '').toLowerCase();
      return k.toLowerCase().includes(q) || lbl.includes(q) || String(item.editMeta[k]).toLowerCase().includes(q);
    });

    if (!keys.length) {
      area.innerHTML = `
        <div class="empty-state" style="padding:30px 10px;">
          <div class="muted">该模型没有内嵌 <code>__metadata__</code> 键值。</div>
          <div class="tiny tertiary mt-8">${info.read_only ? '只读格式不支持添加键值。' : '你可以点击上方「新增字段」手动添加训练说明，或在「在线资料」查询 CivitAI 信息。'}</div>
        </div>
      `;
      return;
    }

    area.innerHTML = `
      <div class="meta-table-wrap">
        <table class="meta-table">
          <thead>
            <tr>
              <th class="col-key">字段键名 / 中文说明</th>
              <th class="col-val">值（${info.read_only ? '只读' : '所有值保存为字符串'}）</th>
              <th class="col-ops">操作</th>
            </tr>
          </thead>
          <tbody id="meta-tbody"></tbody>
        </table>
      </div>
      ${q && !shownKeys.length ? `<div class="tiny tertiary mt-8">没有匹配「${escapeHtml(q)}」的字段。</div>` : ''}
    `;

    const tbody = area.querySelector('#meta-tbody');
    tbody.innerHTML = shownKeys.map((k) => {
      const val = item.editMeta[k];
      const lbl = state.labels[k] || '';
      const desc = state.descriptions[k] || '';
      const pretty = tryPrettyJsonStr(val);
      const encKey = encodeURIComponent(k);
      return `
        <tr data-row-key="${escapeAttr(encKey)}">
          <td>
            <span class="meta-key-name" title="${escapeAttr(desc || k)}">${escapeHtml(k)}</span>
            ${lbl && lbl !== k ? `<span class="meta-key-label" title="${escapeAttr(desc)}">${escapeHtml(lbl)}</span>` : ''}
          </td>
          <td>
            <textarea class="meta-val-input" data-meta-val="${escapeAttr(encKey)}" rows="1" ${info.read_only ? 'readonly' : ''}>${escapeHtml(val)}</textarea>
            ${pretty !== null ? `<button class="btn btn-ghost btn-sm mt-8" type="button" data-edit-json="${escapeAttr(encKey)}" style="padding:2px 6px;font-size:11px;">${icon('code', 12)}可视化编辑 JSON 对象/数组</button>` : ''}
          </td>
          <td style="text-align:right;">
            <button class="btn btn-ghost btn-icon" type="button" data-copy-field="${escapeAttr(encKey)}" title="复制字段值">${icon('copy', 13)}</button>
            ${!info.read_only ? `<button class="btn btn-ghost btn-icon" type="button" data-del-field="${escapeAttr(encKey)}" title="删除此键" style="color:var(--red);">${icon('trash', 13)}</button>` : ''}
          </td>
        </tr>
      `;
    }).join('');

    const autoSize = (ta) => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(Math.max(32, ta.scrollHeight + 4), 180) + 'px';
    };
    tbody.querySelectorAll('[data-meta-val]').forEach(ta => {
      autoSize(ta);
      ta.addEventListener('input', () => {
        const k = decodeURIComponent(ta.getAttribute('data-meta-val'));
        item.editMeta[k] = ta.value;
        autoSize(ta);
        updateHeaderStatus();
      });
    });

    tbody.querySelectorAll('[data-copy-field]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = decodeURIComponent(btn.getAttribute('data-copy-field'));
        copyText(item.editMeta[k] || '', false, `字段 ${k} `);
      });
    });

    tbody.querySelectorAll('[data-del-field]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = decodeURIComponent(btn.getAttribute('data-del-field'));
        delete item.editMeta[k];
        renderTableBody(area);
        updateHeaderStatus();
        toast(`已标记移除字段 ${k}（点击「保存元数据」后生效，未保存前可撤销改动）`, 'info', 2600);
      });
    });

    tbody.querySelectorAll('[data-edit-json]').forEach(btn => {
      btn.addEventListener('click', () => {
        const k = decodeURIComponent(btn.getAttribute('data-edit-json'));
        const pretty = tryPrettyJsonStr(item.editMeta[k]) || item.editMeta[k];
        openModal({
          title: `编辑字段 JSON：${k}`,
          size: 'lg',
          bodyHTML: `
            <textarea id="nested-json-ta" class="input mono" rows="16" style="font-size:12px;white-space:pre;">${escapeHtml(pretty)}</textarea>
            <div id="nested-json-err" class="tiny mt-8" style="color:var(--red);"></div>
          `,
          footerHTML: `
            <button class="btn btn-secondary" type="button" id="nested-fmt-btn">格式化</button>
            <div class="grow"></div>
            <button class="btn btn-ghost" type="button" data-c="cancel">取消</button>
            <button class="btn btn-primary" type="button" data-c="ok">应用到字段</button>
          `,
          onMount: (r, close) => {
            const ta = r.querySelector('#nested-json-ta');
            const errEl = r.querySelector('#nested-json-err');
            r.querySelector('#nested-fmt-btn').addEventListener('click', () => {
              try {
                ta.value = JSON.stringify(JSON.parse(ta.value), null, 2);
                errEl.textContent = '';
              } catch (e) { errEl.textContent = '格式化失败：' + e.message; }
            });
            r.querySelector('[data-c="cancel"]').addEventListener('click', () => close());
            r.querySelector('[data-c="ok"]').addEventListener('click', () => {
              try {
                const parsed = JSON.parse(ta.value);
                item.editMeta[k] = JSON.stringify(parsed);
                close();
                renderBody();
              } catch (e) {
                errEl.textContent = 'JSON 语法错误：' + e.message;
              }
            });
          },
        });
      });
    });
  }

  // ---- 全局工具栏事件 ----
  container.querySelectorAll('[data-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const nextMode = btn.getAttribute('data-mode');
      if (nextMode === item.editorMode) return;
      if (nextMode === 'json') {
        item.editorJsonText = JSON.stringify(sortedMetaObject(item.editMeta), null, 2);
        item.jsonValid = true;
        item.jsonError = '';
        item.editorMode = 'json';
        renderMetaEditor(container, item, ctx);
      } else {
        if (item.editorMode === 'json' && !syncJsonToMeta(false)) return; // 语法错误时留在 JSON 视图
        item.editorMode = (nextMode === 'tree' ? 'tree' : 'table');
        renderMetaEditor(container, item, ctx);
      }
    });
  });

  container.querySelector('#meta-search-input')?.addEventListener('input', (e) => {
    item.metaSearch = e.target.value;
    const area = container.querySelector('#editor-body-area');
    if (item.editorMode === 'tree') renderTreeBody(area);
    else renderTableBody(area);
  });

  container.querySelector('#btn-add-meta-field')?.addEventListener('click', () => {
    openModal({
      title: '新增元数据字段',
      bodyHTML: `
        <div class="mb-12">
          <div class="small muted mb-8">字段键名（例如 ss_training_comment 或自定义说明键）</div>
          <input class="input mono" id="new-key-input" list="suggest-keys" placeholder="输入键名…" autocomplete="off">
          <datalist id="suggest-keys">
            ${Object.keys(state.labels).slice(0, 40).map(k => `<option value="${escapeAttr(k)}">${escapeHtml(state.labels[k])}</option>`).join('')}
          </datalist>
        </div>
        <div>
          <div class="small muted mb-8">字段值</div>
          <textarea class="input mono" id="new-val-input" rows="3" placeholder="输入值（保存时统一转为字符串）…"></textarea>
        </div>
      `,
      footerHTML: `<button class="btn btn-ghost" type="button" data-x="cancel">取消</button><button class="btn btn-primary" type="button" data-x="ok">添加字段</button>`,
      onMount: (r, close) => {
        r.querySelector('[data-x="cancel"]').addEventListener('click', () => close());
        r.querySelector('[data-x="ok"]').addEventListener('click', () => {
          const k = r.querySelector('#new-key-input').value.trim();
          const v = r.querySelector('#new-val-input').value;
          if (!k) { toast('键名不能为空', 'warn'); return; }
          if (Object.prototype.hasOwnProperty.call(item.editMeta, k)) { toast('该键名已存在，请直接在表格中修改它的值', 'warn'); return; }
          item.editMeta[k] = v;
          item.metaSearch = '';
          close();
          renderMetaEditor(container, item, ctx);
        });
      },
    });
  });

  container.querySelector('#btn-revert-meta')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: '撤销未保存的修改？', message: '将放弃当前所有尚未保存到磁盘的编辑内容，恢复到文件当前的元数据。', confirmText: '放弃修改', danger: true });
    if (!ok) return;
    item.editMeta = { ...item.savedMeta };
    item.editorJsonText = JSON.stringify(item.editMeta, null, 2);
    item.metaSearch = '';
    renderMetaEditor(container, item, ctx);
    toast('已恢复到文件当前元数据', 'info');
  });

  container.querySelectorAll('[data-savemode]').forEach(btn => {
    btn.addEventListener('click', () => {
      saveMode = btn.getAttribute('data-savemode');
      container.querySelectorAll('[data-savemode]').forEach(b => b.classList.toggle('active', b === btn));
      const lbl = container.querySelector('#lbl-backup-toggle');
      if (lbl) lbl.style.opacity = saveMode === 'inplace' ? '1' : '0.42';
      updateHeaderStatus();
    });
  });

  container.querySelector('#chk-backup')?.addEventListener('change', (e) => {
    state.config.autoBackup = e.target.checked;
    api('config/update', { partial: { autoBackup: state.config.autoBackup } }).catch(() => {});
  });

  container.querySelector('#btn-save-meta')?.addEventListener('click', async () => {
    if (item.info && item.info.metadata_slim) {
      const okFull = await ensureFullMeta(item);
      if (!okFull) return;
    }
    if (item.editorMode === 'json' && !syncJsonToMeta(false)) return;
    const saveBtn = container.querySelector('#btn-save-meta');
    saveBtn.disabled = true;
    const justSaved = { ...item.editMeta };
    try {
      if (saveMode === 'inplace') {
        const backup = container.querySelector('#chk-backup').checked;
        const res = await api('metadata/save', {
          path: info.path,
          metadata: justSaved,
          mode: 'inplace',
          backup,
          overwrite: false,
        });
        if (res.ok === false) throw new Error(res.error || '保存失败');
        ctx.applyFreshInfo(item, res.fresh);
        // 写回的是全量元数据，回填保持完整视图，避免被 slim 响应省略
        if (item.info) {
          item.info.raw_metadata = { ...justSaved };
          item.info.metadata_slim = false;
          item.info.omitted_meta_keys = [];
          item.info.meta_key_count = Object.keys(justSaved).length;
          item.savedMeta = { ...justSaved };
          item.editMeta = { ...justSaved };
        }
        renderMetaEditor(container, item, ctx);
        toast('元数据已安全写入并校验', 'success', 3800, backup && res.saved && res.saved.backup_path ? `原文件已备份：${res.saved.backup_path}` : '权重数据完整无损');
      } else {
        // 另存为新文件：先询问目标路径
        let dest = '';
        const d = await api('dialog', {
          kind: 'pick_save',
          options: { directory: dirName(info.path), default_name: info.name, format: 'safetensors' },
        });
        if (d.native_unavailable) {
          dest = await askPathModal('选择另存为的文件路径', `${dirName(info.path)}\\${info.stem}_edited${info.ext}`);
        } else {
          dest = (d.paths && d.paths[0]) || '';
        }
        if (!dest) { updateHeaderStatus(); return; }
        const res = await api('metadata/save', {
          path: info.path,
          metadata: justSaved,
          mode: 'save_as',
          dest_path: dest,
          backup: false,
          overwrite: true,
        });
        if (res.ok === false) throw new Error(res.error || '另存失败');
        toast('已另存为新模型文件（原文件未改动）', 'success', 4000, res.fresh ? res.fresh.path : dest);
        if (res.fresh) await ctx.enqueueImportedPaths([res.fresh.path], false, true);
        renderMetaEditor(container, item, ctx);
      }
    } catch (e) {
      toast(`写入失败：${e.message}`, 'error', 5200);
      updateHeaderStatus();
    }
  });

  container.querySelector('#btn-restore-bak')?.addEventListener('click', async () => {
    const ok = await confirmDialog({
      title: '从 .bak 备份还原？',
      message: `将使用备份文件 <span class="mono small">${escapeHtml(info.name)}.bak</span> 覆盖还原当前模型文件，当前磁盘上的改动会被替换。`,
      confirmText: '确认还原',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api('metadata/restore-bak', { path: info.path });
      if (res.ok === false) throw new Error(res.error || '还原失败');
      ctx.applyFreshInfo(item, res.fresh);
      if (item.info && item.info.metadata_slim) {
        await ensureFullMeta(item, true);
      } else if (item.info) {
        await ensureFullMeta(item, true);
      }
      renderMetaEditor(container, item, ctx);
      toast('已从 .bak 备份成功还原', 'success');
    } catch (e) {
      toast(`还原失败：${e.message}`, 'error', 4500);
    }
  });

  renderBody();
}

function askPathModal(title, defaultVal) {
  return new Promise((resolve) => {
    const h = openModal({
      title,
      bodyHTML: `
        <div class="small muted mb-8">当前运行环境不支持系统文件对话框，请输入完整的保存路径（需以 .safetensors 结尾）：</div>
        <input class="input mono" id="dest-path-input" value="${escapeAttr(defaultVal)}">
      `,
      footerHTML: `<button class="btn btn-ghost" type="button" data-x="c">取消</button><button class="btn btn-primary" type="button" data-x="o">确定</button>`,
      onClose: (val) => resolve(val || ''),
      onMount: (r, close) => {
        r.querySelector('[data-x="c"]').addEventListener('click', () => close(''));
        r.querySelector('[data-x="o"]').addEventListener('click', () => close(r.querySelector('#dest-path-input').value.trim()));
      },
    });
  });
}
