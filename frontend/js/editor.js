// 元数据编辑器：表格编辑 + 高亮 JSON 源码双模式、嵌套 JSON 弹窗编辑、安全写回与 .bak 还原

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, confirmDialog, copyText, highlightJson, openDropdownMenu } from './ui.js';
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
  const nonStrCount = Object.values(item.savedMeta || {}).filter(v => v !== undefined && typeof v !== 'string').length;

  container.innerHTML = `
    ${info.read_only && info.format_note ? `
      <div class="tiny muted mb-8">${escapeHtml(info.format_note)}</div>
    ` : ''}
    ${nonStrCount ? `<div class="tiny muted mb-8">有 ${nonStrCount} 个非字符串字段值，保存时会自动转为字符串。</div>` : ''}

    <div class="card">
      <div class="editor-toolbar meta-editor-toolbar-compact">
        <div class="editor-toolbar-left">
          <div class="segmented seg-sm">
            <button class="seg-btn ${item.editorMode === 'table' ? 'active' : ''}" type="button" data-mode="table">键值</button>
            <button class="seg-btn ${item.editorMode === 'tree' ? 'active' : ''}" type="button" data-mode="tree">树形</button>
            <button class="seg-btn ${item.editorMode === 'json' ? 'active' : ''}" type="button" data-mode="json">JSON</button>
          </div>
          ${item.editorMode !== 'json' ? `
            <div class="search-box meta-editor-search">
              <span class="search-icon">${icon('search', 13)}</span>
              <input type="text" id="meta-search-input" class="input input-sm" placeholder="${item.editorMode === 'tree' ? '搜索节点…' : '搜索键名或内容…'}" value="${escapeAttr(item.metaSearch)}" autocomplete="off">
            </div>
          ` : `
            <button class="btn btn-secondary btn-sm" type="button" id="btn-format-json">${icon('wand', 13)}格式化</button>
            <button class="btn btn-secondary btn-sm" type="button" id="btn-toggle-json-wrap" title="自动换行">换行</button>
            <span id="json-valid-badge"></span>
          `}
        </div>
        <div class="editor-toolbar-right">
          <span class="tiny tertiary" id="meta-count-text"></span>
          ${!info.read_only ? `
            ${item.editorMode !== 'json' ? `<button class="btn btn-secondary btn-sm" type="button" id="btn-add-meta-field">${icon('plus', 13)}新增字段</button>` : ''}
            <button class="btn btn-ghost btn-sm" type="button" id="btn-revert-meta" title="放弃未保存的修改">${icon('undo', 13)}撤销</button>
            <button class="btn btn-primary btn-sm" type="button" id="btn-save-meta">${icon('save', 13)}<span id="save-btn-label">保存</span></button>
          ` : `<button class="btn btn-outline btn-sm" type="button" id="btn-copy-readonly-json">${icon('copy', 13)}复制 JSON</button>`}
          <button class="btn btn-ghost btn-sm btn-icon" type="button" id="btn-meta-more" title="更多操作" aria-label="元数据更多操作">${icon('more', 16)}</button>
        </div>
      </div>

      <div id="editor-body-area"></div>
      <div id="json-error-line" class="tiny mt-8" style="color:var(--red);display:none;"></div>
    </div>
  `;

  function updateHeaderStatus() {
    const changed = dirtyKeys(item);
    const countEl = container.querySelector('#meta-count-text');
    const totalKeys = Object.keys(item.editMeta).length;
    countEl.innerHTML = `共 ${totalKeys} 个键 ${changed.length ? `<span class="badge badge-orange ml-8" style="margin-left:8px;">${changed.length} 处未保存</span>` : ''}`;

    const saveBtn = container.querySelector('#btn-save-meta');
    if (saveBtn) {
      saveBtn.disabled = (item.editorMode === 'json' && !item.jsonValid) || (changed.length === 0);
    }
    if (ctx && typeof ctx.renderTopbar === 'function') ctx.renderTopbar();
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
        e.currentTarget.classList.toggle('btn-primary', item.jsonWrap !== false);
        e.currentTarget.classList.toggle('btn-secondary', item.jsonWrap === false);
        paint();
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
          <div class="tiny tertiary mt-8">${info.read_only ? '只读格式不支持添加键值。' : ''}</div>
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
              <th class="col-val" title="所有值保存为字符串">${info.read_only ? '只读' : '值'}</th>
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

  const openAddFieldModal = () => {
    openModal({
      title: '新增元数据字段',
      bodyHTML: `
        <div class="mb-12">
          <div class="small muted mb-8">字段键名</div>
          <input class="input mono" id="new-key-input" list="suggest-keys" placeholder="例如 ss_training_comment" autocomplete="off">
          <datalist id="suggest-keys">
            ${Object.keys(state.labels).slice(0, 40).map(k => `<option value="${escapeAttr(k)}">${escapeHtml(state.labels[k])}</option>`).join('')}
          </datalist>
        </div>
        <div>
          <div class="small muted mb-8">字段值</div>
          <textarea class="input mono" id="new-val-input" rows="3" placeholder="输入值"></textarea>
        </div>
      `,
      footerHTML: `<button class="btn btn-ghost" type="button" data-x="cancel">取消</button><button class="btn btn-primary" type="button" data-x="ok">添加</button>`,
      onMount: (r, close) => {
        r.querySelector('[data-x="cancel"]').addEventListener('click', () => close());
        r.querySelector('[data-x="ok"]').addEventListener('click', () => {
          const k = r.querySelector('#new-key-input').value.trim();
          const v = r.querySelector('#new-val-input').value;
          if (!k) { toast('键名不能为空', 'warn'); return; }
          if (Object.prototype.hasOwnProperty.call(item.editMeta, k)) { toast('该键名已存在，请直接修改它的值', 'warn'); return; }
          item.editMeta[k] = v;
          item.metaSearch = '';
          item.editorJsonText = JSON.stringify(sortedMetaObject(item.editMeta), null, 2);
          close();
          renderMetaEditor(container, item, ctx);
        });
      },
    });
  };

  const doRevertMeta = async () => {
    const ok = await confirmDialog({ title: '撤销未保存的修改？', message: '将放弃当前尚未保存的编辑内容。', confirmText: '撤销', danger: true });
    if (!ok) return;
    item.editMeta = { ...item.savedMeta };
    item.editorJsonText = JSON.stringify(sortedMetaObject(item.editMeta), null, 2);
    item.metaSearch = '';
    renderMetaEditor(container, item, ctx);
  };

  const doSaveMeta = async (mode = 'inplace') => {
    if (item.info && item.info.metadata_slim) {
      const okFull = await ensureFullMeta(item);
      if (!okFull) return;
    }
    if (item.editorMode === 'json' && !syncJsonToMeta(false)) return;
    const saveBtn = container.querySelector('#btn-save-meta');
    if (saveBtn) saveBtn.disabled = true;
    const justSaved = { ...item.editMeta };
    const backup = state.config.autoBackup !== false;
    try {
      if (mode === 'inplace') {
        const res = await api('metadata/save', {
          path: info.path,
          metadata: justSaved,
          mode: 'inplace',
          backup,
          overwrite: false,
        });
        if (res.ok === false) throw new Error(res.error || '保存失败');
        ctx.applyFreshInfo(item, res.fresh);
        if (item.info) {
          item.info.raw_metadata = { ...justSaved };
          item.info.metadata_slim = false;
          item.info.omitted_meta_keys = [];
          item.info.meta_key_count = Object.keys(justSaved).length;
          item.savedMeta = { ...justSaved };
          item.editMeta = { ...justSaved };
        }
        renderMetaEditor(container, item, ctx);
        if (ctx.renderSubbarRight) ctx.renderSubbarRight();
        toast('已保存', 'success', 2600, backup && res.saved && res.saved.backup_path ? '已生成 .bak 备份' : '');
      } else {
        let dest = '';
        const d = await api('dialog', {
          kind: 'pick_save',
          options: { directory: dirName(info.path), default_name: info.name, format: 'safetensors' },
        });
        if (d.native_unavailable) {
          dest = await askPathModal('另存为新文件', `${dirName(info.path)}\\${info.stem}_edited${info.ext}`);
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
        toast('已另存为新模型文件', 'success', 3200);
        if (res.fresh) await ctx.enqueueImportedPaths([res.fresh.path], false, true);
      }
    } catch (e) {
      toast(`写入失败：${e.message}`, 'error', 5200);
      updateHeaderStatus();
    }
  };

  const doRestoreBak = async () => {
    const ok = await confirmDialog({
      title: '从 .bak 备份还原？',
      message: `将用 <span class="mono small">${escapeHtml(info.name)}.bak</span> 覆盖当前文件。`,
      confirmText: '还原',
      danger: true,
    });
    if (!ok) return;
    try {
      const res = await api('metadata/restore-bak', { path: info.path });
      if (res.ok === false) throw new Error(res.error || '还原失败');
      ctx.applyFreshInfo(item, res.fresh);
      await ensureFullMeta(item, true);
      renderMetaEditor(container, item, ctx);
      toast('已从 .bak 还原', 'success');
    } catch (e) {
      toast(`还原失败：${e.message}`, 'error', 4500);
    }
  };

  const copyCurrentJson = () => {
    let text = item.editorJsonText;
    if (item.editorMode !== 'json' || !text) {
      try { text = JSON.stringify(sortedMetaObject(item.editMeta), null, 2); } catch (_) {}
    }
    if (text) copyText(text, false, 'JSON');
  };

  container.querySelector('#btn-add-meta-field')?.addEventListener('click', openAddFieldModal);
  container.querySelector('#btn-revert-meta')?.addEventListener('click', doRevertMeta);
  container.querySelector('#btn-save-meta')?.addEventListener('click', () => doSaveMeta('inplace'));
  container.querySelector('#btn-copy-readonly-json')?.addEventListener('click', copyCurrentJson);

  container.querySelector('#btn-meta-more')?.addEventListener('click', (e) => {
    const items = [];
    if (item.editorMode === 'json') {
      items.push({ label: '格式化 JSON', icon: 'wand', onClick: () => container.querySelector('#btn-format-json')?.click() });
    }
    items.push({ label: '复制 JSON', icon: 'copy', onClick: copyCurrentJson });
    if (!info.read_only) {
      if (item.editorMode === 'json') {
        items.push({ label: '新增字段', icon: 'plus', onClick: openAddFieldModal });
      }
      items.push({ label: '另存为新文件…', icon: 'save', onClick: () => doSaveMeta('save_as') });
      items.push({
        label: state.config.autoBackup !== false ? '✓ 写入前备份 (.bak)' : '写入前备份 (.bak)',
        icon: 'box',
        onClick: () => {
          state.config.autoBackup = !(state.config.autoBackup !== false);
          api('config/update', { partial: { autoBackup: state.config.autoBackup } }).catch(() => {});
          toast(state.config.autoBackup ? '已开启写入前备份' : '已关闭写入前备份', 'info', 1800);
        },
      });
      items.push({ separator: true });
      items.push({ label: '从 .bak 还原', icon: 'undo', danger: true, onClick: doRestoreBak });
    }
    openDropdownMenu(e.currentTarget, items, { align: 'right' });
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
