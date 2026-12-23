// LoRA Lens・透镜 前端主控制器

import { api, localImageUrl } from './api.js';
import { icon, hydrateIcons } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, confirmDialog, copyText, openDropdownMenu } from './ui.js';
import { state, activeItem, createItemShell, buildEditMetaFromInfo, dirtyKeys, isDirty, applyTheme, sortedMetaObject } from './state.js';
import { renderOverview } from './overview.js';
import { renderTagsView } from './tags.js';
import { renderMetaEditor, ensureFullMeta } from './editor.js';
import { renderOnlineView, openHashLookupModal, refreshAnalysisWithOnlineCard } from './online.js';
import { renderTrainingView } from './training.js';
import { openSettingsModal } from './settings.js';
import { openBatchModal } from './batch.js';
import { openImageParamsModal } from './image_params.js';
import { openCategoryModal, openFamilyModal, openTrainBaseModal, categoryBadgeClass, DEFAULT_CATEGORIES } from './taxonomy.js';
import { openCompareModal, addLocalToCompare, toggleLocalInCompare, isLocalInCompare, addCategoryToCompare, getCompareCount, clearCompareTrainingCache, drawCompareTable } from './compare.js';

const BASE_NAME_SHORT = (fam) => {
  if (!fam) return '未知架构';
  return fam.replace(/\s*\(.*?\)\s*/g, '').replace('家族', '');
};

// ============================ 拖拽蒙层状态（全局统一复位，杜绝残留） ============================

let _lastDragOverAt = 0;
const _recentDropSigs = new Map();

function resetDropOverlay() {
  _lastDragOverAt = 0;
  const overlay = document.getElementById('drop-overlay');
  if (overlay) {
    overlay.hidden = true;
    overlay.style.display = 'none';
    overlay.classList.remove('visible', 'show', 'active');
  }
  document.body.classList.remove('is-dragover', 'native-dragging');
}

function showDropOverlay() {
  _lastDragOverAt = Date.now();
  const overlay = document.getElementById('drop-overlay');
  if (overlay) {
    overlay.style.display = '';
    overlay.hidden = false;
    overlay.classList.add('visible');
  }
  document.body.classList.add('is-dragover');
}

// 心跳兜底：拖拽物离开窗口或系统拖放被取消后不再产生 dragover，750ms 无心跳自动收起
setInterval(() => {
  const overlay = document.getElementById('drop-overlay');
  if (!overlay || overlay.hidden) return;
  if (!_lastDragOverAt || Date.now() - _lastDragOverAt > 750) resetDropOverlay();
}, 250);

// ============================ 队列持久化防抖 ============================

let _queuePersistTimer = null;
function scheduleQueuePersist() {
  try {
    localStorage.setItem('lens.lastQueueOrder', JSON.stringify(state.order.slice(0, 1000)));
    localStorage.setItem('lens.lastActivePath', state.activePath || '');
  } catch (e) { /* ignore */ }
  clearTimeout(_queuePersistTimer);
  _queuePersistTimer = setTimeout(() => {
    api('queue/state/save', {
      order: state.order.slice(),
      sources: (state.sources || []).slice(),
      active_path: state.activePath || '',
    }).catch(() => {});
  }, 450);
}

// ============================ 启动入口 ============================

function initWindowBridgeListeners() {
  bindWindowControls();
  window.addEventListener('pywebviewready', updateWindowControlsVisibility);
  window.addEventListener('lens-window-mode', updateWindowControlsVisibility);
  // 部分 WebView2 环境 pywebview 桥注入略晚于 DOMContentLoaded，做有限次兜底检查
  setTimeout(updateWindowControlsVisibility, 300);
  setTimeout(updateWindowControlsVisibility, 1000);
  setTimeout(updateWindowControlsVisibility, 2500);
}

async function init() {
  try { applyTheme(localStorage.getItem('lens.themeCache') || 'system'); } catch (e) { applyTheme('system'); }

  bindGlobalEvents();
  initWindowBridgeListeners();
  hydrateIcons(document);
  renderTopbar();
  renderEmptyState();

  try {
    const [cfgRes, metaRes] = await Promise.all([api('config/get'), api('fields/meta')]);
    state.config = cfgRes.config || {};
    state.defaults = cfgRes.defaults || {};
    state.labels = metaRes.labels || {};
    state.descriptions = metaRes.descriptions || {};
    applyTheme(state.config.theme);
    applyUiPrefs();
    try { localStorage.setItem('lens.themeCache', state.config.theme || 'system'); } catch (e) {}
    renderTopbar();
  } catch (e) {
    toast(`初始化配置失败：${e.message}`, 'error', 6000);
  }

  api('annotations/options').then(r => {
    if (r && r.ok !== false) state.annotationOptions = { categories: r.categories, family_presets: r.family_presets };
  }).catch(() => {});

  state.ready = true;
  restoreSessionQueue().catch(() => {});
}

// ============================ 全局事件与快捷键 ============================

function bindGlobalEvents() {
  document.getElementById('btn-import-files').addEventListener('click', () => pickAndImportFiles());
  document.getElementById('btn-import-folder').addEventListener('click', () => pickAndImportFolder());
  document.getElementById('btn-batch').addEventListener('click', () => openBatchModal(ctx));
  document.getElementById('btn-settings').addEventListener('click', () => openSettingsModal('general', ctx));

  const qs = document.getElementById('queue-search');
  qs.addEventListener('input', () => {
    state.queueFilter = qs.value;
    renderQueueList();
  });

  document.querySelectorAll('#main-tabs .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.getAttribute('data-tab')));
  });

  initQueueTools();

  document.addEventListener('keydown', (e) => {
    const key = (e.key || '').toLowerCase();
    if (e.ctrlKey && !e.shiftKey && key === 'o') {
      e.preventDefault();
      pickAndImportFiles();
    } else if (e.ctrlKey && e.shiftKey && key === 'o') {
      e.preventDefault();
      pickAndImportFolder();
    } else if (e.altKey && !e.ctrlKey && !e.metaKey && key === 'arrowleft') {
      e.preventDefault();
      goBackModelHistory();
    } else if (e.ctrlKey && key === 's') {
      e.preventDefault();
      handleSaveShortcut();
    } else if (e.ctrlKey && key === 'f') {
      e.preventDefault();
      const targetSel = state.activeTab === 'meta' ? '#meta-search-input' : state.activeTab === 'tags' ? '#tag-filter-search' : (state.activeTab === 'training' ? '#tr-filter-input' : '#queue-search');
      const el = document.querySelector(targetSel) || document.getElementById('queue-search');
      if (el) { el.focus(); el.select(); }
    }
  });

  // 拖放：JS 负责视觉遮罩并在捕获阶段/原生桥/超时心跳多路复位；
  // Python 原生桥在 body 冒泡阶段收集 pywebviewFullPath 后调用 onNativeDrop。
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    showDropOverlay();
  }, true);
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    showDropOverlay();
  }, true);
  window.addEventListener('dragleave', (e) => {
    // 若离开的是窗口外边界（relatedTarget 为 null 且坐标贴边），立即收起
    if (e.relatedTarget === null) {
      const x = e.clientX, y = e.clientY;
      if (x <= 2 || y <= 2 || x >= window.innerWidth - 2 || y >= window.innerHeight - 2) resetDropOverlay();
    }
  }, true);
  // 捕获阶段只复位视觉状态、不拦截传播，让 Python 原生 body 拖放桥照常收到事件
  window.addEventListener('drop', () => { resetDropOverlay(); }, true);
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    resetDropOverlay();
    // 部分 WebView2 环境可直接从 File 对象拿到本地路径；否则等 Python DOM 桥调用 onNativeDrop
    const files = e.dataTransfer ? Array.from(e.dataTransfer.files || []) : [];
    const directPaths = files.map(f => f.path || f.pywebviewFullPath).filter(Boolean);
    if (directPaths.length) {
      dispatchDroppedPaths(directPaths);
    }
    setTimeout(resetDropOverlay, 300);
  });
  window.addEventListener('dragend', () => resetDropOverlay(), true);
  window.addEventListener('blur', () => resetDropOverlay());
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetDropOverlay(); });

  // 队列列表事件委托（只绑定一次，配合 DOM 节点复用，切换选中不重绑监听器）
  ensureQueueEventDelegation();

  window.addEventListener('lens-compare-changed', () => {
    updateCompareBadgeOnly();
    renderQueueList();
  });

  // Python 原生拖放桥入口（app.py 中 window.dom.body.on('drop') 收集 pywebviewFullPath 后调用）
  window.LensApp = {
    hideDropOverlay() { resetDropOverlay(); },
    onNativeDrop(paths) {
      resetDropOverlay();
      if (Array.isArray(paths) && paths.length) {
        dispatchDroppedPaths(paths);
      }
    },
  };
}

async function handleSaveShortcut() {
  const it = activeItem();
  if (!it || !it.info || it.info.read_only) return;
  if (it.info.metadata_slim) {
    await ensureFullMeta(it);
  }
  if (state.activeTab !== 'meta') {
    switchTab('meta');
  }
  const btn = document.getElementById('btn-save-meta');
  if (btn && !btn.disabled) {
    btn.click();
  } else {
    toast('当前没有需要保存的修改', 'info', 1800);
  }
}

// ============================ 导入流程 ============================

async function pickAndImportFiles() {
  try {
    const r = await api('dialog', { kind: 'pick_files', options: { directory: '' } });
    if (r.native_unavailable) {
      const paths = await promptPathsModal('输入要导入的模型文件路径（每行一个）');
      if (paths.length) importPathsFlow(paths, true);
      return;
    }
    if (r.ok === false) { toast(r.error || '打开文件对话框失败', 'error'); return; }
    if (r.paths && r.paths.length) importPathsFlow(r.paths, true);
  } catch (e) {
    toast(e.message, 'error');
  }
}

async function pickAndImportFolder() {
  try {
    const r = await api('dialog', { kind: 'pick_folder', options: { directory: '' } });
    if (r.native_unavailable) {
      const paths = await promptPathsModal('输入要导入的文件夹路径（每行一个）');
      if (paths.length) importPathsFlow(paths, true);
      return;
    }
    if (r.ok === false) { toast(r.error || '打开文件夹对话框失败', 'error'); return; }
    if (r.paths && r.paths.length) {
      if (r.paths.length === 1) toast('正在扫描文件夹中的模型文件…', 'info', 2500);
      importPathsFlow(r.paths, true);
    }
  } catch (e) {
    toast(e.message, 'error');
  }
}

function promptPathsModal(title) {
  return new Promise((resolve) => {
    openModal({
      title,
      bodyHTML: `<textarea id="manual-paths-ta" class="input mono" rows="5" placeholder="D:\\LoRA\\model1.safetensors&#10;D:\\LoRA\\另一个文件夹"></textarea>`,
      footerHTML: `<button class="btn btn-ghost" type="button" data-x="c">取消</button><button class="btn btn-primary" type="button" data-x="o">导入</button>`,
      onClose: (val) => resolve(val || []),
      onMount: (r, close) => {
        r.querySelector('[data-x="c"]').addEventListener('click', () => close(null));
        r.querySelector('[data-x="o"]').addEventListener('click', () => {
          const arr = r.querySelector('#manual-paths-ta').value.split(/\r?\n/).map(s => s.trim().replace(/^"|"$/g, '')).filter(Boolean);
          close(arr);
        });
      },
    });
  });
}

function dispatchDroppedPaths(paths) {
  resetDropOverlay();
  const clean = (paths || []).map(p => String(p || '')).filter(Boolean);
  if (!clean.length) return;
  const sig = clean.slice().sort().join('\n');
  const now = Date.now();
  if (_recentDropSigs.has(sig) && now - _recentDropSigs.get(sig) < 2000) return;
  _recentDropSigs.set(sig, now);
  if (_recentDropSigs.size > 30) {
    for (const [k, t] of _recentDropSigs) if (now - t > 10000) _recentDropSigs.delete(k);
  }
  const imagePaths = clean.filter(p => /\.(png|webp)$/i.test(String(p)));
  const modelPaths = clean.filter(p => !/\.(png|webp)$/i.test(String(p)));
  if (modelPaths.length) {
    importPathsFlow(modelPaths, true);
  }
  if (imagePaths.length) {
    toast(`正在解析 ${imagePaths.length} 张图片的生成参数…`, 'info', 2200);
    openImageParamsModal(ctx, imagePaths);
  }
}

async function importPathsFlow(rawPaths, recursive = true) {
  return enqueueImportedPaths(rawPaths, recursive, true);
}

async function enqueueImportedPaths(paths, recursive = true, activate = true, opts = {}) {
  resetDropOverlay();
  let res;
  try {
    res = await api('files/import', { paths, recursive: !!recursive });
  } catch (e) {
    toast(`导入失败：${e.message}`, 'error');
    return [];
  }
  if (res.errors && res.errors.length) {
    toast(res.errors[0], 'warn', 3800, res.errors.length > 1 ? `另有 ${res.errors.length - 1} 条导入提示` : '');
  }
  const filePaths = res.files || [];
  if (Array.isArray(res.sources)) state.sources = res.sources;
  if (!filePaths.length) {
    toast('没有找到可导入的模型文件（支持 .safetensors / .gguf / .ckpt / .pt）', 'info');
    scheduleQueuePersist();
    return [];
  }

  const newPaths = [];
  for (const p of filePaths) {
    if (!state.items.has(p)) {
      const shell = createItemShell(p);
      if (opts.skipAutoOnline) shell._skipAutoOnline = true;
      state.items.set(p, shell);
      state.order.push(p);
      newPaths.push(p);
    }
  }
  renderQueueList();
  scheduleQueuePersist();

  if (activate) {
    const first = newPaths[0] || filePaths.find(p => state.items.has(p));
    if (first) {
      await selectModel(first, true);
    }
  }
  if (newPaths.length) {
    if (!opts.silentToast) {
      const msg = newPaths.length === filePaths.length ? `已导入 ${newPaths.length} 个模型` : `新增导入 ${newPaths.length} 个模型（其余已在队列中）`;
      toast(msg, 'success', 2200);
    }
    // 并发解析头部（4 并发）
    runPool(newPaths.map(p => () => loadSingleInspect(p, opts)), 4);
  }
  return filePaths;
}

// 简单并发限制池
function runPool(tasks, concurrency) {
  let idx = 0;
  const workers = new Array(Math.min(concurrency, tasks.length)).fill(0).map(async () => {
    while (idx < tasks.length) {
      const i = idx++;
      try { await tasks[i](); } catch (e) { console.error(e); }
    }
  });
  return Promise.all(workers);
}

async function loadSingleInspect(path, opts = {}) {
  const item = state.items.get(path);
  if (!item) return;
  if (opts.skipAutoOnline) item._skipAutoOnline = true;
  item.loading = true;
  if (state.activePath === path) renderActiveView();
  try {
    const info = await api('files/inspect', { path });
    if (info.ok === false) throw new Error(info.error || '解析失败');
    applyFreshInfo(item, info, opts);
    scheduleQueueRender();
    scheduleQueuePersist();
    renderStatusBar();

    // 首次解析后根据设置触发后台哈希计算与自动在线查询（启动缓存恢复时跳过）
    if (!item._hashStarted && !opts.skipAutoOnline && !item._skipAutoOnline) {
      item._hashStarted = true;
      if (state.config.autoComputeHash !== false) {
        ensureHash(item, false);
      }
    }
  } catch (e) {
    item.loading = false;
    item.error = e.message || String(e);
    scheduleQueueRender();
    if (state.activePath === path) renderActiveView();
  }
}

// 将 slim 视图省略的超长字段从内存中的完整旧值合并回来（仅用于内存展示，不写回磁盘，不写回服务端缓存）
function mergeSlimRaw(prevInfo, nextInfo) {
  if (!nextInfo) return nextInfo;
  if (!nextInfo.metadata_slim) return nextInfo;
  if (prevInfo && prevInfo.raw_metadata && !prevInfo.metadata_slim) {
    const omitted = Array.isArray(nextInfo.omitted_meta_keys) ? nextInfo.omitted_meta_keys.slice() : [];
    const remain = [];
    for (const k of omitted) {
      if (Object.prototype.hasOwnProperty.call(prevInfo.raw_metadata, k)) {
        nextInfo.raw_metadata = nextInfo.raw_metadata || {};
        nextInfo.raw_metadata[k] = prevInfo.raw_metadata[k];
        if (prevInfo.parsed_metadata && Object.prototype.hasOwnProperty.call(prevInfo.parsed_metadata, k)) {
          nextInfo.parsed_metadata = nextInfo.parsed_metadata || {};
          nextInfo.parsed_metadata[k] = prevInfo.parsed_metadata[k];
        }
      } else {
        remain.push(k);
      }
    }
    nextInfo.omitted_meta_keys = remain;
    if (!remain.length) nextInfo.metadata_slim = false;
  }
  return nextInfo;
}

function applyFreshInfo(item, info, opts = {}) {
  info = mergeSlimRaw(item.info, info);
  item.info = info;
  item.loading = false;
  item.error = null;
  item.savedMeta = buildEditMetaFromInfo(info);
  item.editMeta = { ...item.savedMeta };
  item._jsonInitialized = false;
  item.jsonValid = true;
  item.jsonError = '';

  // 后端附带的磁盘哈希缓存：秒填哈希，避免大文件重复读取
  if (info.cached_hashes && info.cached_hashes.autov3) {
    const changed = item.hashes.autov3 !== info.cached_hashes.autov3 || item.hashes.status !== 'done';
    if (item.hashes.status !== 'loading') {
      item.hashes = { sha256: info.cached_hashes.sha256, autov3: info.cached_hashes.autov3, status: 'done', fromCache: true, error: '' };
    }
    if (changed && !item.online.card && info.cached_online) {
      item.online.card = info.cached_online;
      item.online.fromCache = true;
      item.online.status = 'done';
    }
    if ((item._hashStarted === undefined || !item._autoLookupChecked) && !opts.skipAutoOnline && !item._skipAutoOnline) {
      item._autoLookupChecked = true;
      if (state.config.autoOnlineLookup !== false && !item.online.card && !info.cached_online) {
        ensureHash(item, false).then(() => queueAutoOnlineLookup(item));
      }
    }
  }

  // 手动关联卡片或缓存卡片优先恢复展示（包含非 safetensors 格式与保存元数据后的刷新）
  if (info.cached_online && (info.bound_online || !item.online.card)) {
    item.online.card = info.cached_online;
    item.online.fromCache = true;
    item.online.status = 'done';
    item.online.bound = !!info.bound_online;
    item.online.error = '';
  }

  renderTopbar();
  if (state.activePath === item.path) renderActiveView();
}

// 仅更新本地标注（分类/家族/关联配置文件）后的 fresh 信息，绝不冲掉用户未保存的 editMeta 修改
function applyAnnotationFresh(item, fresh) {
  if (!item || !fresh) return;
  const prevRawHolder = item.info && item.info.metadata_slim
    ? { raw_metadata: Object.fromEntries(Object.entries(item.savedMeta || {}).filter(([k]) => (fresh.omitted_meta_keys || []).includes(k))), metadata_slim: false }
    : item.info;
  fresh = mergeSlimRaw(prevRawHolder, fresh);
  const wasDirty = isDirty(item);
  const prevEdit = item.editMeta ? { ...item.editMeta } : null;
  const prevSaved = item.savedMeta ? { ...item.savedMeta } : null;
  const keepOnlineCard = item.online && item.online.card;

  item.info = fresh;
  item.loading = false;
  item.error = null;
  if (wasDirty) {
    item.editMeta = prevEdit;
    item.savedMeta = prevSaved;
  } else {
    item.savedMeta = buildEditMetaFromInfo(fresh);
    item.editMeta = { ...item.savedMeta };
    item._jsonInitialized = false;
  }
  if (keepOnlineCard) {
    item.online.card = keepOnlineCard;
  } else if (fresh.cached_online) {
    item.online.card = fresh.cached_online;
    item.online.status = 'done';
    item.online.fromCache = true;
  }
  item._trainingPanelCache = null;
  clearCompareTrainingCache(item.path);
  renderQueueList();
  if (state.activePath === item.path) renderActiveView();
  drawCompareTable();
}

async function refreshInspectedPaths(paths) {
  await runPool(paths.map(p => async () => {
    const item = state.items.get(p);
    if (!item) return;
    try {
      const info = await api('files/inspect', { path: p });
      if (info.ok !== false) {
        // 保存/批量修改后保留会话中已查询到的在线卡片
        const keepOnline = item.online && item.online.card;
        const keepHashes = item.hashes;
        applyFreshInfo(item, info);
        if (keepOnline) item.online.card = keepOnline;
        item.hashes = { ...keepHashes, status: 'idle', autov3: '', sha256: '' }; // 文件已变动，哈希需重算
        if (state.config.autoComputeHash !== false) ensureHash(item, false);
      }
    } catch (e) { console.error(e); }
  }), 4);
  renderQueueList();
  renderTopbar();
  renderActiveView();
}

// ============================ 队列选择 / 删除 / 未保存保护 ============================

async function selectModel(path, force = false, opts = {}) {
  if (!state.items.has(path)) return;
  if (state.activePath === path && !force) return;

  const cur = activeItem();
  if (!force && cur && isDirty(cur)) {
    const choice = await dirtyChoiceModal(cur);
    if (choice === 'cancel') return;
    if (choice === 'save') {
      const ok = await saveItemInplace(cur, true);
      if (!ok) return; // 保存失败留在当前模型
    } else if (choice === 'discard') {
      cur.editMeta = { ...cur.savedMeta };
      cur.editorJsonText = JSON.stringify(cur.editMeta, null, 2);
      toast('已放弃该模型未保存的修改', 'info', 2000);
    }
  }

  const prevPath = state.activePath;
  state.activePath = path;
  promoteActiveHashTask();
  const targetIt = state.items.get(path);
  if (state.activeTab === 'meta' && targetIt && targetIt.info && targetIt.info.metadata_slim) {
    ensureFullMeta(targetIt).then(ok => {
      if (ok && state.activePath === path && state.activeTab === 'meta') renderActiveView();
    });
  }
  // 历史返回栈与最近模型页签
  if (prevPath && prevPath !== path && !opts.skipHistory) {
    state.historyBack = (state.historyBack || []).filter(p => p !== prevPath);
    state.historyBack.push(prevPath);
    if (state.historyBack.length > 40) state.historyBack.shift();
  }
  state.recentPaths = [path, ...(state.recentPaths || []).filter(p => p !== path)].slice(0, 8);

  if (!syncQueueActiveSelection()) renderQueueList();
  renderTopbar();
  renderActiveView();
  renderWorkspaceBar();
  renderStatusBar();
  scheduleQueuePersist();
}

// 仅切换队列选中态（不动其他行、不重建列表）并滚动到可视区
function syncQueueActiveSelection() {
  const listEl = document.getElementById('queue-list');
  if (!listEl || !listEl.querySelector('[data-qpath]')) return false;
  listEl.querySelectorAll('.queue-item.active').forEach(el => {
    if (el.getAttribute('data-qpath') !== state.activePath) el.classList.remove('active');
  });
  const curRec = _queueNodeMap.get(state.activePath);
  const curEl = (curRec && curRec.el.parentNode === listEl)
    ? curRec.el
    : listEl.querySelector(`[data-qpath="${CSS.escape(state.activePath)}"]`);
  if (!curEl) return false;
  curEl.classList.add('active');
  curEl.scrollIntoView({ block: 'nearest' });
  return true;
}

function dirtyChoiceModal(item) {
  return new Promise((resolve) => {
    openModal({
      title: '有未保存的修改',
      bodyHTML: `
        <div style="font-size:13.5px;line-height:1.6;">
          模型 <b>${escapeHtml(item.info ? item.info.name : item.path)}</b> 的元数据有未保存的更改。切换前是否保存到文件？
        </div>
      `,
      footerHTML: `
        <button class="btn btn-ghost" type="button" data-ch="cancel">取消</button>
        <div class="grow"></div>
        <button class="btn btn-secondary" type="button" data-ch="discard">不保存</button>
        <button class="btn btn-primary" type="button" data-ch="save">保存</button>
      `,
      onClose: (val) => resolve(val || 'cancel'),
      onMount: (r, close) => {
        r.querySelector('[data-ch="cancel"]').addEventListener('click', () => close('cancel'));
        r.querySelector('[data-ch="discard"]').addEventListener('click', () => close('discard'));
        r.querySelector('[data-ch="save"]').addEventListener('click', () => close('save'));
      },
    });
  });
}

async function saveItemInplace(item, backup = state.config.autoBackup !== false) {
  if (item.info && item.info.metadata_slim) {
    const okFull = await ensureFullMeta(item);
    if (!okFull) return false;
  }
  if (item.editorMode === 'json') {
    try {
      const parsed = JSON.parse(item.editorJsonText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('顶层必须是键值对象');
      const next = {};
      for (const [k, v] of Object.entries(parsed)) {
        next[k] = typeof v === 'string' ? v : (v === null || v === undefined ? '' : typeof v === 'object' ? JSON.stringify(v) : String(v));
      }
      item.editMeta = next;
      item.jsonValid = true;
    } catch (e) {
      toast(`JSON 语法错误，无法保存：${e.message}`, 'error', 4000);
      return false;
    }
  }
  try {
    const justSaved = { ...item.editMeta };
    const res = await api('metadata/save', { path: item.path, metadata: justSaved, mode: 'inplace', backup, overwrite: false });
    if (res.ok === false) throw new Error(res.error || '保存失败');
    applyFreshInfo(item, res.fresh);
    if (item.info) {
      item.info.raw_metadata = { ...justSaved };
      item.info.metadata_slim = false;
      item.info.omitted_meta_keys = [];
      item.info.meta_key_count = Object.keys(justSaved).length;
      item.savedMeta = { ...justSaved };
      item.editMeta = { ...justSaved };
    }
    if (state.activePath === item.path) {
      if (state.activeTab === 'meta') renderActiveView();
    }
    toast('元数据已安全写入', 'success', 3000, backup && res.saved && res.saved.backup_path ? `已备份：${res.saved.backup_path}` : '未生成 .bak 备份');
    return true;
  } catch (e) {
    toast(`保存失败：${e.message}`, 'error', 4500);
    return false;
  }
}

async function removeItemFromQueue(path) {
  const it = state.items.get(path);
  if (!it) return;
  if (isDirty(it)) {
    const ok = await confirmDialog({ title: '移除该模型？', message: '该模型有未保存的修改，从队列移除后修改将丢失（磁盘文件不受影响）。', confirmText: '移除', danger: true });
    if (!ok) return;
  }
  const idx = state.order.indexOf(path);
  state.items.delete(path);
  state.order.splice(idx, 1);
  if (state.activePath === path) {
    const nextPath = state.order[Math.min(idx, state.order.length - 1)] || null;
    state.activePath = null;
    if (nextPath) await selectModel(nextPath, true);
  }
  state.recentPaths = (state.recentPaths || []).filter(p => state.items.has(p));
  state.historyBack = (state.historyBack || []).filter(p => state.items.has(p));
  renderQueueList();
  renderTopbar();
  renderActiveView();
  renderWorkspaceBar();
  renderStatusBar();
  scheduleQueuePersist();
}

function switchTab(tab) {
  if (!['overview', 'training', 'tags', 'meta', 'online'].includes(tab)) return;
  state.activeTab = tab;
  const it = activeItem();
  if (tab === 'meta' && it && it.info && it.info.metadata_slim) {
    ensureFullMeta(it).then(ok => {
      if (ok && state.activeTab === 'meta' && state.activePath === it.path) renderActiveView();
    });
  }
  renderTopbar();
  renderActiveView();
  const sc = document.getElementById('content-scroll');
  if (sc) sc.scrollTop = 0;
}

// ============================ 后台哈希与在线查询 ============================

const hashQueue = [];
let activeHashWorkers = 0;
const HASH_TASK_GAP_MS = 260;

function ensureHash(item, force = false) {
  if (!item || !item.info) return Promise.resolve();
  if (!force && item.hashes.status === 'done' && (item.hashes.autov3 || item.hashes.sha256)) {
    return Promise.resolve();
  }
  if (item._hashPromise) return item._hashPromise;

  item._hashPromise = new Promise((resolve) => {
    const task = { item, force, prio: item.path === state.activePath ? 0 : 1, resolve };
    if (task.prio === 0) hashQueue.unshift(task);
    else hashQueue.push(task);
    pumpHashQueue();
  });
  return item._hashPromise;
}

function promoteActiveHashTask() {
  const idx = hashQueue.findIndex(t => t.item && t.item.path === state.activePath);
  if (idx > 0) {
    const [t] = hashQueue.splice(idx, 1);
    t.prio = 0;
    hashQueue.unshift(t);
  }
}

function pumpHashQueue() {
  while (activeHashWorkers < 2 && hashQueue.length) {
    const task = hashQueue.shift();
    activeHashWorkers++;
    doHashTask(task).finally(() => {
      activeHashWorkers--;
      // 任务间隔限速，避免多文件并发猛读磁盘影响交互响应
      setTimeout(pumpHashQueue, HASH_TASK_GAP_MS);
    });
  }
}

async function doHashTask({ item, force, resolve }) {
  try {
    item.hashes.status = 'loading';
    if (state.activePath === item.path && state.activeTab === 'online') renderOnlineOnly();
    scheduleQueueRender();
    const r = await api('files/hash', { path: item.path, force: !!force });
    if (r.ok === false) throw new Error(r.error || '哈希计算失败');
    item.hashes = {
      sha256: r.sha256 || '',
      autov3: r.autov3 || r.sha256 || '',
      status: 'done',
      fromCache: !!r.from_cache,
      error: '',
    };
    if (state.activePath === item.path) {
      if (state.activeTab === 'online') renderOnlineOnly();
    }
    if (!force && state.config.autoOnlineLookup !== false && !item._skipAutoOnline) {
      queueAutoOnlineLookup(item);
    }
  } catch (e) {
    item.hashes.status = 'error';
    item.hashes.error = e.message || String(e);
    if (state.activePath === item.path && state.activeTab === 'online') renderOnlineOnly();
  } finally {
    item._hashPromise = null;
    scheduleQueueRender();
    resolve();
  }
}

const autoOnlineQueue = [];
const autoOnlinePending = new Set();
let autoOnlineRunning = false;
let _autoOnlineDebounce = null;

function queueAutoOnlineLookup(item) {
  if (!item || item._skipAutoOnline || autoOnlinePending.has(item.path)) return;
  autoOnlinePending.add(item.path);
  autoOnlineQueue.push(item);
  // 180ms 去抖：连续批量完成哈希时合并触发，避免密集联网
  clearTimeout(_autoOnlineDebounce);
  _autoOnlineDebounce = setTimeout(() => pumpAutoOnline(), 180);
}

function pumpAutoOnline() {
  if (autoOnlineRunning || !autoOnlineQueue.length) return;
  autoOnlineRunning = true;
  (async () => {
    while (autoOnlineQueue.length) {
      const item = autoOnlineQueue.shift();
      autoOnlinePending.delete(item.path);
      if (!state.items.has(item.path)) continue;
      if (item.online.status === 'loading' || item.online.card) continue;
      await doOnlineLookup(item, false);
      // 轻微间隔，礼貌请求公共 API 避免批量触发限流
      await new Promise(r => setTimeout(r, 420));
    }
    autoOnlineRunning = false;
  })();
}

function runOnlineLookup(item, force = false) {
  return doOnlineLookup(item, force);
}

function ensureHashAndLookup(item, force = false) {
  ensureHash(item, force).then(() => doOnlineLookup(item, force));
}

async function doOnlineLookup(item, force = false) {
  if (!item || !item.info) return;
  if (item.online.status === 'loading' && !force) return;
  if (!item.hashes.autov3 && !item.hashes.sha256) {
    await ensureHash(item, false);
  }
  const sha256 = item.hashes.sha256 || '';
  const autov3 = item.hashes.autov3 || '';
  const seq = (item._onlineReqSeq || 0) + 1;
  item._onlineReqSeq = seq;

  item.online.status = 'loading';
  item.online.error = '';
  item.online.networkError = false;
  item.online.msg = '正在按哈希匹配（SHA-256 → 12位标准 AutoV3，自动回退镜像源与直连兜底）…';
  if (state.activePath === item.path && state.activeTab === 'online') renderOnlineOnly();

  try {
    const r = await api('online/lookup', { sha256, autov3, force: !!force, only_cache: false, model_path: item.path });
    if (seq !== item._onlineReqSeq) return; // 丢弃过期响应，防止慢请求覆盖新结果
    const res = r.result || {};
    if (res.ok && res.card) {
      const prevWords = item.online.card && item.online.card.trained_words;
      item.online = {
        status: 'done',
        card: res.card,
        fromCache: !!res.from_cache,
        stale: !!res.stale_cache,
        bound: !!res.bound,
        networkError: false,
        error: '',
        attempts: res.attempts || [],
        msg: res.bound
          ? (res.stale_cache ? '手动关联卡片（联网刷新未成功，展示已保存的卡片）。' : '当前展示的是手动关联的模型卡片。')
          : (res.stale_cache ? '网络不可用，已为你回退到本地缓存的卡片。' : (res.from_cache ? '已从本地缓存秒开（点击「在线查询 / 刷新」获取最新）。' : '在线查询成功，封面与卡片已缓存到本地。')),
        lastSha256: sha256,
        lastAutov3: autov3,
      };
      item._onlineImgIdx = 0;
      if (!prevWords || prevWords.join(',') !== (res.card.trained_words || []).join(',')) {
        item._nsfwRevealed = false;
      }
    } else {
      const errMsg = res.error || (res.not_found ? '未找到该哈希对应的公开模型' : '查询失败');
      if (item.online.card) {
        // 已有卡片时刷新失败保留原卡片
        item.online.status = 'done';
        item.online.msg = `刷新未成功（已保留当前卡片）：${errMsg}`;
      } else {
        item.online.status = 'error';
        item.online.error = errMsg;
        item.online.not_found = !!res.not_found;
        item.online.networkError = !!res.network_error;
        item.online.attempts = res.attempts || [];
        item.online.msg = '';
      }
    }
  } catch (e) {
    if (seq !== item._onlineReqSeq) return;
    if (item.online.card) {
      item.online.status = 'done';
      item.online.msg = `网络请求异常（保留当前卡片）：${e.message}`;
    } else {
      item.online.status = 'error';
      item.online.networkError = true;
      item.online.error = e.message || String(e);
      item.online.msg = '';
    }
  }

  if (seq !== item._onlineReqSeq) return;
  scheduleQueueRender();
  if (state.activePath === item.path && state.activeTab === 'online') renderOnlineOnly();
  if (item.online && item.online.card) refreshAnalysisWithOnlineCard(item, ctx);
}

function renderOnlineOnly() {
  const content = document.getElementById('content');
  const it = activeItem();
  if (it && it.info && state.activeTab === 'online') {
    renderOnlineView(content, it, ctx);
  }
}

// ============================ 渲染侧边栏 / 顶栏 / 主视图 ============================

function shortFamilyLabel(fam) {
  if (!fam) return '未知';
  if (fam.startsWith('未知')) return '未识别';
  return fam.replace(/^SDXL · /, '').replace('SD 1.5', 'SD1.5').replace('SD 2.x', 'SD2');
}

// ============================ 队列增量渲染（Map 节点复用 + 一次性事件委托） ============================

const _queueNodeMap = new Map(); // path -> { el, nameEl, metaBitEl, dotEl, cmpEl, textBox, badgesRow, thumbSlotKey, famChip, catChip, removeBtn, last }
let _queueEmptyEl = null;
let _queueDelegateBound = false;
let _queueRafPending = false;

function scheduleQueueRender() {
  if (_queueRafPending) return;
  _queueRafPending = true;
  requestAnimationFrame(() => {
    _queueRafPending = false;
    renderQueueList();
  });
}

function ensureQueueEventDelegation() {
  if (_queueDelegateBound) return;
  const listEl = document.getElementById('queue-list');
  if (!listEl) return;
  _queueDelegateBound = true;

  listEl.addEventListener('click', (e) => {
    const cmpBtn = e.target.closest('[data-qcmp]');
    if (cmpBtn && listEl.contains(cmpBtn)) {
      e.stopPropagation();
      toggleLocalInCompare(cmpBtn.getAttribute('data-qcmp'), ctx);
      updateCompareBadgeOnly();
      return;
    }
    const rmBtn = e.target.closest('[data-qremove]');
    if (rmBtn && listEl.contains(rmBtn)) {
      e.stopPropagation();
      removeItemFromQueue(rmBtn.getAttribute('data-qremove'));
      return;
    }
    const rowEl = e.target.closest('[data-qpath]');
    if (rowEl && listEl.contains(rowEl)) {
      selectModel(rowEl.getAttribute('data-qpath'));
    }
  });

  listEl.addEventListener('contextmenu', (e) => {
    const rowEl = e.target.closest('[data-qpath]');
    if (rowEl && listEl.contains(rowEl)) {
      e.preventDefault();
      e.stopPropagation();
      openQueueContextMenu(e, rowEl.getAttribute('data-qpath'));
    }
  });
}

function _setTextIfChanged(el, txt) {
  const s = String(txt == null ? '' : txt);
  if (el && el.textContent !== s) el.textContent = s;
}

function _createQueueRec(p) {
  const el = document.createElement('div');
  el.className = 'queue-item';
  el.setAttribute('data-qpath', p);
  el.setAttribute('data-qkey', p);
  el.title = `${p}\n右键：分类 / 家族 / 训练基底 / 对比操作`;
  el.innerHTML = `
    <button class="q-cmp-check" type="button" data-qcmp="${escapeAttr(p)}" title="勾选加入参数对比"></button>
    <span class="q-thumb-slot" style="display:contents;"></span>
    <div class="queue-item-text">
      <div class="queue-item-name"></div>
      <div class="queue-item-sub q-badges-row"></div>
    </div>
    <span class="queue-status-dot dot-gray" title="本地已解析"></span>
    <button class="queue-remove-btn" type="button" data-qremove="${escapeAttr(p)}" title="从队列移除（不删除磁盘文件）">${icon('x', 11)}</button>
  `;
  const cmpEl = el.querySelector('.q-cmp-check');
  const textBox = el.querySelector('.queue-item-text');
  const rec = {
    el,
    cmpEl,
    thumbNode: null,
    thumbKey: '',
    textBox,
    nameEl: el.querySelector('.queue-item-name'),
    badgesRow: el.querySelector('.q-badges-row'),
    dotEl: el.querySelector('.queue-status-dot'),
    removeBtn: el.querySelector('.queue-remove-btn'),
    famChip: null,
    catChip: null,
    last: {},
  };
  return rec;
}

function _syncQueueThumb(rec, imgPath, ext, imgMtime = 0) {
  const key = imgPath ? `img:${imgPath}:${imgMtime || 0}` : `ph:${ext === '.gguf' ? 'box' : 'layers'}`;
  if (rec.thumbNode && rec.thumbKey === key) return; // 不动 <img> 节点与 src，零重载零闪烁
  let nextNode;
  if (imgPath) {
    nextNode = document.createElement('img');
    nextNode.className = 'queue-thumb';
    nextNode.alt = '';
    nextNode.loading = 'lazy';
    nextNode.src = localImageUrl(imgPath, 96, imgMtime || 0);
    nextNode.onerror = () => {
      const ph = document.createElement('div');
      ph.className = 'queue-thumb-placeholder';
      ph.innerHTML = icon('layers', 16);
      nextNode.replaceWith(ph);
      rec.thumbNode = ph;
      rec.thumbKey = 'ph:error';
    };
  } else {
    nextNode = document.createElement('div');
    nextNode.className = 'queue-thumb-placeholder';
    nextNode.innerHTML = icon(ext === '.gguf' ? 'box' : 'layers', 16);
  }
  if (rec.thumbNode && rec.thumbNode.parentNode === rec.el) {
    rec.el.replaceChild(nextNode, rec.thumbNode);
  } else {
    rec.el.insertBefore(nextNode, rec.textBox);
  }
  rec.thumbNode = nextNode;
  rec.thumbKey = key;
}

function _updateQueueRow(rec, p, it) {
  const info = it.info;
  const a = info ? info.analysis : null;
  const name = info ? info.name : p.split(/[\\/]/).pop();
  const cat = (a && a.category) || '未分类';
  const famFull = (a && a.base_family) || '';
  const famShort = famFull ? shortFamilyLabel(famFull) : '';
  const subnote = (a && a.display_subnote) || '';
  let metaBit = '';
  if (it.error) metaBit = '解析失败';
  else if (info) {
    if (a && a.rank) metaBit = `R${a.rank}`;
    else if (info.ext !== '.safetensors') metaBit = info.ext.toUpperCase().slice(1);
  } else metaBit = '解析中…';

  rec.el.classList.toggle('active', p === state.activePath);

  // 对比勾选框
  const inCmp = isLocalInCompare(p);
  if (rec.last.inCmp !== inCmp) {
    rec.cmpEl.classList.toggle('checked', inCmp);
    rec.cmpEl.innerHTML = inCmp ? icon('check', 11) : '';
    rec.cmpEl.title = inCmp ? '已在对比列表中（点击移除）' : '勾选加入参数对比';
    rec.last.inCmp = inCmp;
  }

  // 缩略图：仅路径/mtime 变化时替换，绝不重设未变化图片的 src
  const imgPath = info && info.companions && info.companions.image_path;
  const imgMtime = info && info.companions && info.companions.image_mtime || 0;
  _syncQueueThumb(rec, imgPath, info ? info.ext : '.safetensors', imgMtime);

  // 名称
  if (rec.last.name !== name) { _setTextIfChanged(rec.nameEl, name); rec.last.name = name; }

  // 家族 chip（纯展示徽章，防误触：点击行任意位置均选中模型；修改走右键菜单或详情页徽章）
  if (famShort) {
    if (!rec.famChip) {
      rec.famChip = document.createElement('span');
      rec.famChip.className = 'q-chip q-fam-chip';
    }
    const showText = subnote && famShort === 'Anima' ? `${famShort} ${subnote}` : famShort;
    if (rec.last.famShort !== showText) { _setTextIfChanged(rec.famChip, showText); rec.last.famShort = showText; }
    const fTitle = `底模家族：${famFull}${subnote ? `（${subnote}）` : ''}（右键模型可修改）`;
    if (rec.famChip.title !== fTitle) rec.famChip.title = fTitle;
  } else if (rec.famChip) {
    rec.famChip.remove();
    rec.famChip = null;
    rec.last.famShort = undefined;
  }

  // 分类 chip（纯展示徽章，防误触）
  const showCat = cat !== '未分类' || !metaBit;
  if (showCat) {
    if (!rec.catChip) {
      rec.catChip = document.createElement('span');
      rec.catChip.className = 'q-chip cat-badge-mini';
    }
    const cCls = `q-chip cat-badge-mini ${categoryBadgeClass(cat)}`;
    if (rec.catChip.className !== cCls) rec.catChip.className = cCls;
    if (rec.last.cat !== cat) { _setTextIfChanged(rec.catChip, cat); rec.last.cat = cat; }
    const cTitle = `用途分类：${cat}（右键模型可修改）`;
    if (rec.catChip.title !== cTitle) rec.catChip.title = cTitle;
  } else if (rec.catChip) {
    rec.catChip.remove();
    rec.catChip = null;
    rec.last.cat = undefined;
  }

  // R 值 / 格式信息
  let metaEl = rec.badgesRow.querySelector('.q-meta-bit');
  if (metaBit) {
    if (!metaEl) {
      metaEl = document.createElement('span');
      metaEl.className = 'q-meta-bit';
    }
    if (metaEl.textContent !== metaBit) metaEl.textContent = metaBit;
  } else if (metaEl) {
    metaEl.remove();
    metaEl = null;
  }

  // 对齐 badgesRow 内三个可选子节点的顺序
  const desiredBadges = [rec.famChip, rec.catChip, metaEl].filter(Boolean);
  desiredBadges.forEach((child, idx) => {
    if (rec.badgesRow.children[idx] !== child) {
      rec.badgesRow.insertBefore(child, rec.badgesRow.children[idx] || null);
    }
  });
  while (rec.badgesRow.children.length > desiredBadges.length) {
    rec.badgesRow.lastElementChild.remove();
  }

  // 状态圆点
  const dirty = isDirty(it);
  const hasCard = Boolean(it.online && it.online.card);
  const dotCls = dirty ? 'dot-blue' : (hasCard ? 'dot-green' : 'dot-gray');
  const dotTitle = dirty ? '有未保存的修改' : (hasCard ? '已获取在线资料卡片' : '本地已解析');
  if (rec.last.dotCls !== dotCls) { rec.dotEl.className = `queue-status-dot ${dotCls}`; rec.last.dotCls = dotCls; }
  if (rec.last.dotTitle !== dotTitle) { rec.dotEl.title = dotTitle; rec.last.dotTitle = dotTitle; }
}

let _queueMountToken = 0;
const _queueGroupNodes = new Map();

function _groupInfoForPath(p) {
  const it = state.items.get(p);
  const mode = state.queueGroupBy || 'none';
  if (mode === 'family') {
    const fam = (it && it.info && it.info.analysis && (it.info.analysis.base_family || it.info.analysis.family_label)) || '解析中 / 未知家族';
    return String(fam || '未知家族');
  }
  if (mode === 'category') {
    const cat = (it && it.info && it.info.analysis && it.info.analysis.category) || '未分类';
    return String(cat || '未分类');
  }
  return '';
}

function _buildQueueEntries(matchedPaths) {
  const mode = state.queueGroupBy || 'none';
  if (mode === 'none') return matchedPaths.map(p => ({ kind: 'item', path: p, key: p }));
  const buckets = new Map();
  for (const p of matchedPaths) {
    const g = _groupInfoForPath(p);
    if (!buckets.has(g)) buckets.set(g, []);
    buckets.get(g).push(p);
  }
  const groupNames = Array.from(buckets.keys()).sort((a, b) => {
    if (a === '未分类') return 1;
    if (b === '未分类') return -1;
    if (a === '解析中 / 未知家族') return 1;
    if (b === '解析中 / 未知家族') return -1;
    return a.localeCompare(b, 'zh-CN');
  });
  const entries = [];
  for (const g of groupNames) {
    const ps = buckets.get(g);
    const key = `group:${g}`;
    entries.push({ kind: 'group', key, label: g, count: ps.length });
    for (const p of ps) entries.push({ kind: 'item', path: p, key: p });
  }
  return entries;
}

function _ensureGroupHeaderNode(entry) {
  let el = _queueGroupNodes.get(entry.key);
  if (!el) {
    el = document.createElement('div');
    el.className = 'q-group-header';
    el.setAttribute('data-qkey', entry.key);
    _queueGroupNodes.set(entry.key, el);
  }
  const labelHtml = `<span class="q-group-label">${escapeHtml(entry.label)}</span>`;
  if (el.dataset.label !== entry.label) {
    el.innerHTML = labelHtml;
    el.dataset.label = entry.label;
  }
  let cntEl = el.querySelector('.q-group-count');
  if (!cntEl) {
    cntEl = document.createElement('span');
    cntEl.className = 'q-group-count';
    el.appendChild(cntEl);
  }
  const txt = String(entry.count);
  if (cntEl.textContent !== txt) cntEl.textContent = txt;
  return el;
}

function _orderQueueDom(listEl, entries) {
  const allowed = new Set(entries.map(e => e.key));
  for (const child of Array.from(listEl.children)) {
    if (child === _queueEmptyEl) continue;
    const ck = child.getAttribute('data-qkey');
    if (!ck || !allowed.has(ck)) listEl.removeChild(child);
  }
  // 清理不再使用的分组节点缓存
  for (const k of Array.from(_queueGroupNodes.keys())) {
    if (!allowed.has(k)) _queueGroupNodes.delete(k);
  }
  let cursor = listEl.firstChild;
  for (const entry of entries) {
    const node = entry.kind === 'group'
      ? _ensureGroupHeaderNode(entry)
      : (_queueNodeMap.get(entry.path) && _queueNodeMap.get(entry.path).el);
    if (!node) continue;
    if (cursor === node) {
      cursor = node.nextSibling;
    } else {
      listEl.insertBefore(node, cursor);
    }
  }
}

function renderQueueList() {
  const listEl = document.getElementById('queue-list');
  const statsEl = document.getElementById('queue-stats');
  if (!listEl || !statsEl) return;
  const q = (state.queueFilter || '').trim().toLowerCase();

  // 清理已从队列移除的缓存节点
  for (const p of Array.from(_queueNodeMap.keys())) {
    if (!state.items.has(p)) _queueNodeMap.delete(p);
  }

  const matched = [];
  const matchedSet = new Set();
  for (const p of state.order) {
    const it = state.items.get(p);
    if (!it) continue;
    if (q) {
      const hay = [
        it.info ? it.info.name : p.split(/[\\/]/).pop(),
        it.info && it.info.analysis ? it.info.analysis.base_family : '',
        it.info && it.info.analysis ? it.info.analysis.category : '',
        it.info && it.info.analysis ? (it.info.analysis.metadata_triggers || []).join(' ') : '',
      ].join(' ').toLowerCase();
      if (!hay.includes(q)) continue;
    }
    matched.push(p);
    matchedSet.add(p);
  }

  const entries = _buildQueueEntries(matched);
  const allowedKeys = new Set(entries.map(e => e.key));

  // 仅移除本次搜索隐藏（但仍在队列中）的已挂载 DOM 节点，节点本身保留在 Map 中复用
  for (const child of Array.from(listEl.children)) {
    if (child === _queueEmptyEl) continue;
    const ck = child.getAttribute('data-qkey');
    if (!ck || !allowedKeys.has(ck)) listEl.removeChild(child);
  }

  if (!matched.length) {
    const mode = !state.order.length ? 'empty' : `nomatch:${q}`;
    if (!(_queueEmptyEl && _queueEmptyEl.parentNode === listEl && _queueEmptyEl.dataset.mode === mode)) {
      if (!_queueEmptyEl) _queueEmptyEl = document.createElement('div');
      _queueEmptyEl.dataset.mode = mode;
      if (mode === 'empty') {
        _queueEmptyEl.style.cssText = 'padding:26px 12px;text-align:center;color:var(--text-tertiary);font-size:12px;line-height:1.7;';
        _queueEmptyEl.innerHTML = `队列空空如也<br><span style="font-size:11px;">导入模型文件或文件夹后会显示在这里</span>`;
      } else {
        _queueEmptyEl.style.cssText = 'padding:20px 8px;text-align:center;color:var(--text-tertiary);font-size:12px;';
        _queueEmptyEl.textContent = `没有匹配「${q}」的模型`;
      }
      listEl.appendChild(_queueEmptyEl);
    }
  } else if (_queueEmptyEl && _queueEmptyEl.parentNode === listEl) {
    listEl.removeChild(_queueEmptyEl);
  }

  // 增量更新每个行节点（按 key 复用，绝不整表 innerHTML 重建）；超 200 项分片创建防首帧卡顿
  const pendingPaths = [];
  let createdNow = 0;
  const syncBudget = matched.length > 200 ? 180 : Infinity;
  for (const p of matched) {
    let rec = _queueNodeMap.get(p);
    if (!rec) {
      if (createdNow >= syncBudget) {
        pendingPaths.push(p);
        continue;
      }
      rec = _createQueueRec(p);
      _queueNodeMap.set(p, rec);
      createdNow++;
    }
    _updateQueueRow(rec, p, state.items.get(p));
  }

  // 顺序对齐：只针对当前已挂载的节点调整位置
  _orderQueueDom(listEl, entries);

  if (pendingPaths.length) {
    const token = ++_queueMountToken;
    let idx = 0;
    const step = () => {
      if (token !== _queueMountToken || !listEl.isConnected) return;
      const end = Math.min(idx + 160, pendingPaths.length);
      for (; idx < end; idx++) {
        const p = pendingPaths[idx];
        if (!state.items.has(p)) continue;
        let rec = _queueNodeMap.get(p);
        if (!rec) {
          rec = _createQueueRec(p);
          _queueNodeMap.set(p, rec);
        }
        _updateQueueRow(rec, p, state.items.get(p));
        if (rec.el.parentNode !== listEl) listEl.appendChild(rec.el);
      }
      const curEntries = _buildQueueEntries(state.order.filter(p => matchedSet.has(p) && state.items.has(p)));
      _orderQueueDom(listEl, curEntries);
      if (idx < pendingPaths.length) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const dirtyTotal = state.order.reduce((acc, p) => acc + (isDirty(state.items.get(p)) ? 1 : 0), 0);
  const cmpCount = getCompareCount();
  const statsHtml = `共 ${state.order.length} 个模型${cmpCount ? ` · 对比 ${cmpCount}` : ''}${dirtyTotal ? ` · <span style="color:var(--accent-bright);font-weight:600;">${dirtyTotal} 个未保存</span>` : ''}`;
  if (listEl.dataset.statsHtml !== statsHtml) {
    statsEl.innerHTML = statsHtml;
    listEl.dataset.statsHtml = statsHtml;
  }
}

function openQuickCategoryMenu(anchorEl, item) {
  const cur = (item.info && item.info.analysis && item.info.analysis.category) || '未分类';
  const items = DEFAULT_CATEGORIES.map(c => ({
    label: c,
    checked: c === cur,
    onClick: async () => {
      try {
        const res = await api('annotations/update', { path: item.path, category: c });
        if (res && res.fresh) applyAnnotationFresh(item, res.fresh);
        toast(`用途分类已设为「${c}」`, 'success', 1600);
      } catch (err) { toast('修改分类失败：' + err.message, 'error'); }
    },
  }));
  items.push({ separator: true });
  items.push({ label: '打开完整分类弹窗…', icon: 'edit', onClick: () => openCategoryModal(item, ctx) });
  openDropdownMenu(anchorEl, items, { className: 'q-cat-menu' });
}

function openQueueContextMenu(anchorOrEvent, path) {
  const it = state.items.get(path);
  if (!it) return;
  const cat = (it.info && it.info.analysis && it.info.analysis.category) || '未分类';
  const inCmp = isLocalInCompare(path);
  const items = [
    { label: '修改用途分类…', icon: 'tag', onClick: () => openCategoryModal(it, ctx) },
    { label: '指定底模标签（家族）…', icon: 'cpu', onClick: () => openFamilyModal(it, ctx) },
    { label: '训练基底 / 底模哈希反查…', icon: 'search', onClick: () => openTrainBaseModal(it, ctx) },
    { separator: true },
    {
      label: inCmp ? '从参数对比表移除' : '加入参数对比',
      icon: 'columns',
      onClick: () => { toggleLocalInCompare(path, ctx); updateCompareBadgeOnly(); },
    },
  ];
  if (cat && cat !== '未分类') {
    items.push({
      label: `将同分类（「${cat}」）全部加入对比`,
      icon: 'layers',
      onClick: () => { addCategoryToCompare(cat, ctx); updateCompareBadgeOnly(); },
    });
  }
  items.push({ separator: true });
  items.push({ label: '在资源管理器中显示', icon: 'folder-open', onClick: () => openExternal('reveal', path).catch(e => toast(e.message, 'error')) });
  items.push({ label: '从队列移除（不删文件）', icon: 'x', danger: true, onClick: () => removeItemFromQueue(path) });

  // 右键传坐标，按钮点击传元素
  if (anchorOrEvent && anchorOrEvent.clientX !== undefined && anchorOrEvent.type === 'contextmenu') {
    openDropdownMenu({ x: anchorOrEvent.clientX, y: anchorOrEvent.clientY }, items);
  } else if (anchorOrEvent instanceof HTMLElement) {
    openDropdownMenu(anchorOrEvent, items);
  }
}

function middleEllipsisPath(p, maxLen = 58) {
  const s = String(p || '');
  if (s.length <= maxLen) return s;
  const parts = s.split(/[\\/]/);
  const file = parts[parts.length - 1] || '';
  const drive = parts[0] || '';
  const parent = parts.length > 2 ? parts[parts.length - 2] : '';
  const tailBudget = Math.max(12, maxLen - drive.length - 5);
  const tail = parent ? `${parent}\\${file}` : file;
  const tailShort = tail.length > tailBudget ? tail.slice(-tailBudget) : tail;
  return `${drive}\\…\\${tailShort}`;
}

function updateCompareBadgeOnly() {
  document.querySelectorAll('#tb-compare-btn').forEach(btn => {
    const n = getCompareCount();
    btn.innerHTML = `${icon('columns', 14)}对比${n ? ` (${n})` : ''}`;
    btn.classList.toggle('btn-compare-active', n > 0);
  });
}

function openTopbarMoreMenu(anchorBtn, it) {
  const items = [
    { label: 'PNG / WebP 图片参数解析…', icon: 'image', onClick: () => openImageParamsModal(ctx) },
    { label: '底模 / 任意哈希反查…', icon: 'hash', onClick: () => openHashLookupModal(it || null, ctx) },
  ];
  if (it) {
    items.unshift({ label: '在资源管理器中显示', icon: 'folder-open', onClick: () => openExternal('reveal', it.path).catch(e => toast(e.message, 'error')) });
    items.splice(1, 0, { label: '复制完整文件路径', icon: 'copy', onClick: () => copyText(it.path, false, '完整文件路径') });
    items.push({ separator: true });
    items.push({ label: '从队列移除当前模型', icon: 'trash', danger: true, onClick: () => removeItemFromQueue(it.path) });
  }
  openDropdownMenu(anchorBtn, items, { align: 'right' });
}

function renderTopbar() {
  const topbar = document.getElementById('topbar');
  const subbar = document.getElementById('subbar');
  const it = activeItem();

  document.querySelectorAll('#main-tabs .seg-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-tab') === state.activeTab);
  });

  const themeIcon = document.documentElement.getAttribute('data-theme') === 'dark' ? 'sun' : 'moon';
  const cmpCount = getCompareCount();
  const cmpBtnHtml = `<button class="btn btn-secondary btn-sm ${cmpCount ? 'btn-compare-active' : ''}" type="button" id="tb-compare-btn" title="打开多模型参数对比大表">${icon('columns', 14)}对比${cmpCount ? ` (${cmpCount})` : ''}</button>`;

  if (!it) {
    subbar.hidden = true;
    topbar.innerHTML = `
      <div class="topbar-left"></div>
      <div class="topbar-actions">
        ${cmpBtnHtml}
        <button class="btn btn-ghost btn-icon" type="button" id="tb-theme" title="切换浅色 / 深色主题">${icon(themeIcon, 17)}</button>
        <button class="btn btn-ghost btn-icon" type="button" id="tb-settings" title="偏好设置">${icon('settings', 17)}</button>
        <button class="btn btn-ghost btn-sm" type="button" id="tb-more-btn" title="更多功能">⋯ 更多</button>
        ${windowControlsHtml()}
      </div>
    `;
    topbar.querySelector('#tb-theme').addEventListener('click', toggleThemeQuick);
    topbar.querySelector('#tb-settings').addEventListener('click', () => openSettingsModal('general', ctx));
    topbar.querySelector('#tb-more-btn').addEventListener('click', (ev) => openTopbarMoreMenu(ev.currentTarget, null));
    topbar.querySelector('#tb-compare-btn').addEventListener('click', () => openCompareModal(ctx));
    updateWindowControlsVisibility();
    return;
  }

  subbar.hidden = false;
  const dirty = isDirty(it);
  const info = it.info;

  let subbarHint = '';
  if (info) {
    if (state.activeTab === 'tags') subbarHint = `已选 ${it.selectedTags.length} 个标签`;
    else if (state.activeTab === 'meta') {
      const cnt = (info.meta_key_count != null) ? info.meta_key_count : Object.keys(it.editMeta || {}).length;
      subbarHint = `${cnt} 个字段${dirty ? ' · 有未保存修改' : ''}`;
    }
  }
  document.getElementById('subbar-right').innerHTML = subbarHint ? `<span class="tiny tertiary">${escapeHtml(subbarHint)}</span>` : '';

  topbar.innerHTML = `
    <div class="topbar-left">
      <h1 class="topbar-title" title="${escapeAttr(info ? info.name : it.path)}">${escapeHtml(info ? info.name : it.path.split(/[\\/]/).pop())}${dirty ? ' <span class="badge badge-blue" style="vertical-align:middle;font-size:11px;">未保存</span>' : ''}</h1>
      <div class="topbar-sub">
        ${info ? `<span class="badge badge-gray">${escapeHtml(info.ext.slice(1).toUpperCase())}</span><span class="tiny tertiary">${escapeHtml(info.file_size_text)}</span>` : ''}
        <button class="topbar-path-btn mono" type="button" id="tb-copy-path" title="${escapeAttr(it.path)}\n点击复制完整路径">${escapeHtml(middleEllipsisPath(it.path, 62))}</button>
      </div>
    </div>
    <div class="topbar-actions">
      ${cmpBtnHtml}
      <div style="width:1px;height:18px;background:var(--border-hairline);margin:0 3px;"></div>
      <button class="btn btn-ghost btn-icon" type="button" id="tb-theme" title="切换浅色 / 深色主题">${icon(themeIcon, 17)}</button>
      <button class="btn btn-ghost btn-icon" type="button" id="tb-settings" title="偏好设置">${icon('settings', 17)}</button>
      <button class="btn btn-ghost btn-sm" type="button" id="tb-more-btn" title="更多操作（所在目录、图片参数解析、哈希反查等）">⋯ 更多</button>
      ${windowControlsHtml()}
    </div>
  `;

  topbar.querySelector('#tb-theme').addEventListener('click', toggleThemeQuick);
  topbar.querySelector('#tb-settings').addEventListener('click', () => openSettingsModal('general', ctx));
  topbar.querySelector('#tb-more-btn').addEventListener('click', (ev) => openTopbarMoreMenu(ev.currentTarget, it));
  topbar.querySelector('#tb-compare-btn').addEventListener('click', () => openCompareModal(ctx));
  topbar.querySelector('#tb-copy-path')?.addEventListener('click', () => copyText(it.path, false, '完整路径'));
  updateWindowControlsVisibility();
}

function toggleThemeQuick() {
  const cur = state.config.theme || 'system';
  const next = cur === 'dark' ? 'light' : 'dark';
  state.config.theme = next;
  applyTheme(next);
  try { localStorage.setItem('lens.themeCache', next); } catch (e) {}
  api('config/update', { partial: { theme: next } }).catch(() => {});
  renderTopbar();
}

function renderEmptyState() {
  const content = document.getElementById('content');
  content.innerHTML = `
    <div class="empty-state empty-hero-clean">
      <img src="/assets/icon.png" alt="LoRA Lens 透镜" style="width:76px;height:76px;border-radius:19px;box-shadow:0 10px 26px rgba(0,0,0,0.08);">
      <h2 class="empty-title" style="margin-top:16px;">LoRA Lens・透镜</h2>
      <div class="flex wrap gap-12 mt-16" style="justify-content:center;margin-top:22px;">
        <button class="btn btn-primary btn-lg" type="button" id="empty-import-files">${icon('plus', 16)}导入模型</button>
        <button class="btn btn-secondary btn-lg" type="button" id="empty-import-folder">${icon('folder', 16)}导入文件夹</button>
      </div>
      <div class="tiny tertiary mt-12" style="margin-top:14px;">将模型文件或文件夹直接拖入窗口 · Ctrl+O 导入</div>
    </div>
  `;
  content.querySelector('#empty-import-files').addEventListener('click', pickAndImportFiles);
  content.querySelector('#empty-import-folder').addEventListener('click', pickAndImportFolder);
}

function renderActiveView() {
  renderTopbar();
  const content = document.getElementById('content');
  const it = activeItem();
  if (!it) {
    renderEmptyState();
    return;
  }

  // 注意：保存元数据后 fresh 重置了 editMeta；JSON 文本在切到 JSON 模式时初始化
  if (it.editorMode === 'json' && (!it._jsonInitialized || it.editorJsonText === '') && !(it.info && it.info.metadata_slim)) {
    it.editorJsonText = JSON.stringify(sortedMetaObject(it.editMeta || {}), null, 2);
    it._jsonInitialized = true;
  }

  document.querySelectorAll('#main-tabs .seg-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-tab') === state.activeTab);
  });

  if (it.error && !it.info) {
    content.innerHTML = `
      <div class="card empty-state">
        <div style="color:var(--red);margin-bottom:12px;">${icon('alert-circle', 34)}</div>
        <div class="bold" style="font-size:15px;">无法解析该文件</div>
        <div class="small muted mt-8">${escapeHtml(it.error)}</div>
        <div class="tiny tertiary mono mt-8">${escapeHtml(it.path)}</div>
        <div class="flex gap-8 mt-16">
          <button class="btn btn-primary btn-sm" type="button" id="err-retry">重新尝试解析</button>
          <button class="btn btn-secondary btn-sm" type="button" id="err-remove">从队列移除</button>
        </div>
      </div>
    `;
    content.querySelector('#err-retry').addEventListener('click', () => { it.error = null; loadSingleInspect(it.path); });
    content.querySelector('#err-remove').addEventListener('click', () => removeItemFromQueue(it.path));
    return;
  }

  if (!it.info || it.loading && !it.info) {
    content.innerHTML = `
      <div class="card empty-state">
        <div class="spinner" style="width:26px;height:26px;border-width:3px;margin-bottom:14px;"></div>
        <div class="bold">正在快速读取文件头部…</div>
        <div class="tiny tertiary mono mt-8">${escapeHtml(it.path)}</div>
      </div>
    `;
    return;
  }

  if (state.activeTab === 'overview') renderOverview(content, it, ctx);
  else if (state.activeTab === 'training') renderTrainingView(content, it, ctx);
  else if (state.activeTab === 'tags') renderTagsView(content, it, ctx);
  else if (state.activeTab === 'meta') renderMetaEditor(content, it, ctx);
  else if (state.activeTab === 'online') renderOnlineView(content, it, ctx);
}

// ============================ 视图共享上下文 ctx ============================

async function openExternal(kind, target) {
  const r = await api('fs/open', { kind, target });
  if (r.ok === false) throw new Error(r.error || '无法打开目标');
  return r;
}

function mergeTagsIntoPrompt(item, tags) {
  const set = new Set(item.selectedTags);
  let added = 0;
  for (const t of tags || []) {
    const clean = String(t || '').trim();
    if (clean && !set.has(clean)) {
      set.add(clean);
      item.selectedTags.push(clean);
      added++;
    }
  }
  return added;
}

// ============================ 界面偏好、侧栏分组/调宽、历史返回与启动缓存恢复 ============================

function applyUiPrefs() {
  const compact = state.config.uiDensity === 'compact';
  document.documentElement.classList.toggle('density-compact', compact);
  document.body.classList.toggle('density-compact', compact);
  const w = Number(state.config.sidebarWidth);
  if (w >= 220 && w <= 520) {
    document.documentElement.style.setProperty('--sidebar-w', `${w}px`);
  }
  const sb = document.getElementById('statusbar');
  if (sb) {
    sb.hidden = state.config.showStatusBar === false;
    renderStatusBar();
  }
  syncQueueGroupButtons();
}

function syncQueueGroupButtons() {
  const mode = state.queueGroupBy || 'none';
  document.querySelectorAll('#queue-group-seg [data-qgroup-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-qgroup-mode') === mode);
  });
}

function initQueueTools() {
  try {
    const savedGroup = localStorage.getItem('lens.queueGroupBy');
    if (['none', 'family', 'category'].includes(savedGroup)) state.queueGroupBy = savedGroup;
  } catch (e) { /* ignore */ }
  syncQueueGroupButtons();

  document.querySelectorAll('#queue-group-seg [data-qgroup-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.getAttribute('data-qgroup-mode') || 'none';
      state.queueGroupBy = mode;
      try { localStorage.setItem('lens.queueGroupBy', mode); } catch (e) {}
      syncQueueGroupButtons();
      renderQueueList();
    });
  });

  const moreBtn = document.getElementById('btn-queue-more');
  if (moreBtn) moreBtn.addEventListener('click', () => openQueueMoreMenu(moreBtn));

  // 侧栏右缘拖拽调宽
  const handle = document.getElementById('sidebar-resizer');
  if (handle && !handle.dataset.bound) {
    handle.dataset.bound = '1';
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startW = document.getElementById('sidebar')?.getBoundingClientRect().width || 272;
      document.body.classList.add('is-resizing-sidebar');
      const onMove = (ev) => {
        const w = Math.max(220, Math.min(520, Math.round(startW + (ev.clientX - startX))));
        document.documentElement.style.setProperty('--sidebar-w', `${w}px`);
        handle._lastW = w;
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        document.body.classList.remove('is-resizing-sidebar');
        const w = handle._lastW || Math.round(startW);
        state.config.sidebarWidth = w;
        api('config/update', { partial: { sidebarWidth: w } }).catch(() => {});
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    });
  }
}

function goBackModelHistory() {
  while (state.historyBack && state.historyBack.length) {
    const p = state.historyBack.pop();
    if (p && p !== state.activePath && state.items.has(p)) {
      selectModel(p, false, { skipHistory: true }).catch(() => {});
      return;
    }
  }
  // 无历史栈时退回最近模型页签中的上一个
  const recents = (state.recentPaths || []).filter(p => p !== state.activePath && state.items.has(p));
  if (recents.length) selectModel(recents[0], false, { skipHistory: true }).catch(() => {});
}

function renderWorkspaceBar() {
  const bar = document.getElementById('workspace-bar');
  if (!bar) return;
  const recents = (state.recentPaths || []).filter(p => state.items.has(p));
  if (state.activePath && !recents.includes(state.activePath)) recents.unshift(state.activePath);
  if (recents.length < 2) {
    bar.hidden = true;
    bar.innerHTML = '';
    return;
  }
  bar.hidden = false;
  const canBack = (state.historyBack || []).some(p => state.items.has(p)) || recents.length >= 2;
  bar.innerHTML = `
    <button type="button" class="ws-back-btn" id="ws-back-btn" title="返回上一个查看的模型 (Alt + ←)" ${canBack ? '' : 'disabled'}>← 返回</button>
    <div class="ws-tabs">
      ${recents.map(p => {
        const it = state.items.get(p);
        const nm = (it && it.info && it.info.name) || p.split(/[\\/]/).pop();
        return `<button type="button" class="ws-tab ${p === state.activePath ? 'active' : ''}" data-wspath="${escapeAttr(p)}" title="${escapeAttr(p)}">
          <span class="ws-tab-name">${escapeHtml(nm)}</span>
          <span class="ws-tab-close" data-wsclose="${escapeAttr(p)}" title="从最近页签中隐藏（不移出队列）">×</span>
        </button>`;
      }).join('')}
    </div>
  `;
  bar.querySelector('#ws-back-btn')?.addEventListener('click', () => goBackModelHistory());
  bar.querySelectorAll('[data-wspath]').forEach(tab => {
    tab.addEventListener('click', (e) => {
      const closeEl = e.target.closest('[data-wsclose]');
      if (closeEl) {
        e.stopPropagation();
        const cp = closeEl.getAttribute('data-wsclose');
        state.recentPaths = (state.recentPaths || []).filter(p => p !== cp);
        renderWorkspaceBar();
        return;
      }
      const p = tab.getAttribute('data-wspath');
      if (p && p !== state.activePath) selectModel(p, false).catch(() => {});
    });
  });
}

function renderStatusBar() {
  const sb = document.getElementById('statusbar');
  if (!sb || sb.hidden) return;
  const it = activeItem();
  let stateTxt = '未选中模型';
  if (it) {
    stateTxt = it.loading ? '正在读取文件头…' : (it.error ? '读取失败' : '本地已解析');
  }
  const rightParts = [];
  if (it && it.info) {
    const a = it.info.analysis || {};
    if (a.base_family || it.info.family_label) rightParts.push(String(a.base_family || it.info.family_label));
    const rk = a.rank || a.rank_from_meta;
    if (rk) rightParts.push(`Rank ${rk}`);
    const mk = it.info.meta_key_count || Object.keys(it.info.parsed_metadata || {}).length;
    if (mk) rightParts.push(`内嵌字段 ${mk} 个`);
  }
  const restoredNote = state._restoredSummary ? `<span class="sb-item">${escapeHtml(state._restoredSummary)}</span><span class="sb-sep"></span>` : '';
  sb.innerHTML = `
    <div class="statusbar-left">
      ${restoredNote}
      <span class="sb-item"><span class="sb-dot ${it && !it.loading && !it.error ? 'ok' : ''}"></span>${escapeHtml(stateTxt)}</span>
      <span class="sb-sep"></span>
      <span class="sb-item">队列 ${state.order.length} 个模型</span>
      ${it ? `<span class="sb-sep"></span><span class="sb-item" title="${escapeAttr(it.path)}">${escapeHtml(shortNameOf(it))}</span>` : ''}
    </div>
    <div class="statusbar-right">
      ${rightParts.map(t => `<span class="sb-item">${escapeHtml(t)}</span>`).join('')}
      ${rightParts.length ? '<span class="sb-sep"></span>' : ''}
      <span class="sb-item" style="color:var(--text-tertiary);">Alt + ← 返回 · Ctrl + O 导入</span>
    </div>
  `;
}

function shortNameOf(it) {
  const nm = (it.info && it.info.name) || String(it.path || '').split(/[\\/]/).pop();
  return nm.length > 34 ? nm.slice(0, 33) + '…' : nm;
}

async function restoreSessionQueue() {
  if (state.config.restoreQueueOnStartup === false) return;
  let saved = null;
  try {
    saved = await api('queue/state/get');
  } catch (e) {
    saved = null;
  }
  let order = (saved && Array.isArray(saved.order)) ? saved.order : [];
  let activePath = (saved && saved.active_path) || '';
  if (Array.isArray(saved?.sources) && saved.sources.length) state.sources = saved.sources;

  if (!order.length) {
    try {
      order = JSON.parse(localStorage.getItem('lens.lastQueueOrder') || '[]');
      activePath = activePath || localStorage.getItem('lens.lastActivePath') || '';
    } catch (e) { order = []; }
  }
  const cleanPaths = [];
  for (const p of order) {
    if (typeof p === 'string' && p && !cleanPaths.includes(p)) cleanPaths.push(p);
  }

  // 可选：启动时同步来源文件夹新增模型（只扫描顶层文件名）
  if (state.config.autoSyncSourceFolders !== false && state.sources.length) {
    try {
      const scan = await api('sources/scan_new', {});
      for (const p of (scan && scan.files) || []) {
        if (typeof p === 'string' && p && !cleanPaths.includes(p)) cleanPaths.push(p);
      }
    } catch (e) { /* ignore */ }
  }

  if (!cleanPaths.length) {
    renderStatusBar();
    return;
  }

  // 先建立 shell 让队列立即可见
  for (const p of cleanPaths) {
    if (!state.items.has(p)) {
      const shell = createItemShell(p);
      shell._skipAutoOnline = true; // 恢复的项在会话内不自动算哈希、不自动联网（用户手动点击查询不受限）
      state.items.set(p, shell);
    }
  }
  state.order = cleanPaths.slice();
  renderQueueList();

  try {
    const res = await api('queue/restore', { paths: cleanPaths });
    const restoredPaths = [];
    let missing = 0;
    for (const it of (res && res.items) || []) {
      const cur = state.items.get(it.path);
      if (!cur) continue;
      if (it.exists && it.info) {
        applyFreshInfo(cur, it.info, { skipAutoOnline: true });
        cur._skipAutoOnline = true;
        restoredPaths.push(it.path);
      } else {
        missing++;
        state.items.delete(it.path);
      }
    }
    state.order = state.order.filter(p => state.items.has(p));
    if (restoredPaths.length) {
      state._restoredSummary = `已从本地缓存恢复 ${restoredPaths.length} 项`;
      const target = restoredPaths.includes(activePath) ? activePath : restoredPaths[0];
      await selectModel(target, true, { skipHistory: true });
      state.recentPaths = [target];
      renderWorkspaceBar();
      scheduleQueuePersist();
      if (missing > 0) toast(`已跳过 ${missing} 个磁盘上不存在的文件`, 'info', 2600);
    } else {
      renderQueueList();
      renderStatusBar();
    }
  } catch (e) {
    // 批量恢复接口异常时退回逐个只读解析（仍禁止自动哈希与联网）
    runPool(state.order.slice().map(p => () => loadSingleInspect(p, { skipAutoOnline: true, silentToast: true })), 4)
      .then(() => {
        const first = state.order.includes(activePath) ? activePath : state.order[0];
        if (first) selectModel(first, true, { skipHistory: true }).catch(() => {});
      });
  }
  renderStatusBar();
}

function openQueueMoreMenu(anchorBtn) {
  const items = [
    { label: '检查来源文件夹新增模型', icon: 'folder-open', onClick: () => scanSourceNewModels(true) },
    { label: '管理来源文件夹…', icon: 'folder', onClick: () => openSourcesManageModal() },
    { separator: true },
    { label: '清理已不存在的队列文件', icon: 'trash', onClick: () => cleanupMissingQueueItems() },
    { label: '清空队列（不删除文件）', icon: 'x', danger: true, onClick: () => clearQueueConfirm() },
  ];
  openDropdownMenu(anchorBtn, items);
}

async function scanSourceNewModels(manual = false) {
  try {
    const scan = await api('sources/scan_new', {});
    const files = (scan && scan.files) || [];
    const fresh = files.filter(p => !state.items.has(p));
    if (!fresh.length) {
      if (manual) toast(state.sources.length ? '来源文件夹中没有新模型' : '尚未记录来源文件夹，可通过「导入文件夹」添加', 'info', 2400);
      return;
    }
    await enqueueImportedPaths(fresh, false, false, { skipAutoOnline: true });
    toast(`从来源文件夹补充了 ${fresh.length} 个新模型`, 'success', 2600);
  } catch (e) {
    if (manual) toast(`检查来源文件夹失败：${e.message}`, 'error');
  }
}

async function openSourcesManageModal() {
  try {
    const st = await api('queue/state/get');
    if (st && Array.isArray(st.sources)) state.sources = st.sources;
  } catch (e) { /* ignore */ }
  const renderList = (r) => {
    const wrap = r.querySelector('#sources-list');
    if (!wrap) return;
    wrap.innerHTML = state.sources.length ? state.sources.map((s, i) => `
      <div class="kv-row" style="padding:8px 0;">
        <span class="kv-key mono small" style="word-break:break-all;max-width:82%;" title="${escapeAttr(s)}">${escapeHtml(s)}</span>
        <button type="button" class="btn btn-ghost btn-sm" data-rm-src="${i}">移除</button>
      </div>
    `).join('') : '<div class="tiny tertiary" style="padding:10px 0;">尚未记录来源文件夹。通过「导入文件夹」导入模型时会自动记录。</div>';
    wrap.querySelectorAll('[data-rm-src]').forEach(btn => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.getAttribute('data-rm-src'));
        state.sources.splice(idx, 1);
        await api('sources/save', { sources: state.sources }).catch(() => {});
        renderList(r);
      });
    });
  };
  openModal({
    title: '来源文件夹管理',
    bodyHTML: `
      <div class="small muted mb-12">开启「启动时检查来源文件夹新增模型」后，应用只扫描以下文件夹顶层的 .safetensors / .gguf 文件（不递归子目录）。</div>
      <div id="sources-list" style="max-height:280px;overflow:auto;"></div>
    `,
    footerHTML: `
      <button class="btn btn-ghost" type="button" data-x="scan">立即检查新模型</button>
      <div class="grow"></div>
      <button class="btn btn-secondary" type="button" data-x="add">添加文件夹…</button>
      <button class="btn btn-primary" type="button" data-x="ok">完成</button>
    `,
    onMount: (r, close) => {
      renderList(r);
      r.querySelector('[data-x="ok"]').addEventListener('click', () => close());
      r.querySelector('[data-x="scan"]').addEventListener('click', () => scanSourceNewModels(true));
      r.querySelector('[data-x="add"]').addEventListener('click', async () => {
        try {
          const d = await api('dialog', { kind: 'pick_folder', options: { directory: '' } });
          const p = (d.paths && d.paths[0]) || '';
          if (p && !state.sources.includes(p)) {
            state.sources.push(p);
            await api('sources/save', { sources: state.sources }).catch(() => {});
            renderList(r);
          }
        } catch (e) { toast(e.message, 'error'); }
      });
    },
  });
}

async function cleanupMissingQueueItems() {
  if (!state.order.length) { toast('队列已经是空的', 'info', 1800); return; }
  try {
    const res = await api('queue/restore', { paths: state.order.slice() });
    const missingSet = new Set((res.items || []).filter(x => !x.exists).map(x => x.path));
    if (!missingSet.size) { toast('所有队列文件均存在于磁盘上', 'info', 2200); return; }
    for (const p of missingSet) state.items.delete(p);
    state.order = state.order.filter(p => !missingSet.has(p));
    if (state.activePath && missingSet.has(state.activePath)) {
      state.activePath = null;
      const next = state.order[0];
      if (next) await selectModel(next, true, { skipHistory: true });
    }
    renderQueueList();
    renderTopbar();
    renderActiveView();
    renderWorkspaceBar();
    renderStatusBar();
    scheduleQueuePersist();
    toast(`已清理 ${missingSet.size} 个失效路径`, 'success', 2400);
  } catch (e) {
    toast(`清理失败：${e.message}`, 'error');
  }
}

async function clearQueueConfirm() {
  if (!state.order.length) return;
  const ok = await confirmDialog({
    title: '清空队列？',
    message: '只清空左侧队列列表与本地队列记录，不会删除任何磁盘文件，也不会清除模型自身的缓存信息。',
    confirmText: '清空队列',
    danger: true,
  });
  if (!ok) return;
  state.items.clear();
  state.order = [];
  state.activePath = null;
  state.recentPaths = [];
  state.historyBack = [];
  renderQueueList();
  renderTopbar();
  renderActiveView();
  renderWorkspaceBar();
  renderStatusBar();
  scheduleQueuePersist();
}

function onConfigChanged(keys) {
  applyUiPrefs();
  // 配置变更时刷新当前激活视图（确保黑名单、阈值、摘要字段等即时生效）
  if (state.activeTab !== 'meta' || keys.includes('*')) {
    renderActiveView();
  }
}

const ctx = {
  state,
  switchTab,
  applyAnnotationFresh,
  renderQueueList,
  renderTopbar,
  renderActiveView,
  openCategoryModal: (item) => openCategoryModal(item, ctx),
  openFamilyModal: (item) => openFamilyModal(item, ctx),
  openTrainBaseModal: (item) => openTrainBaseModal(item, ctx),
  addLocalToCompare: (path, opts) => { addLocalToCompare(path, opts); updateCompareBadgeOnly(); renderQueueList(); },
  openCompare: () => openCompareModal(ctx),
  updateCompareUI: () => { updateCompareBadgeOnly(); renderQueueList(); },
  selectModelInQueue: (path) => { selectModel(path, false); },
  openSettings: (tab) => openSettingsModal(tab, ctx),
  openExternal,
  mergeTagsIntoPrompt,
  applyFreshInfo: (item, info) => {
    applyFreshInfo(item, info, {});
    renderQueueList();
    renderTopbar();
  },
  ensureHash,
  ensureHashAndLookup,
  runOnlineLookup,
  ensureFullMeta,
  enqueueImportedPaths,
  refreshInspectedPaths,
  loadSingleInspect,
  onConfigChanged,
  openImageParams: (paths) => openImageParamsModal(ctx, paths || []),
  updatePromptCountHint: (n) => {
    if (state.activeTab === 'tags') {
      const el = document.getElementById('subbar-right');
      if (el) el.innerHTML = `<span class="tiny tertiary">已选 ${n} 个标签</span>`;
    }
  },
};

// ============================ 无边框窗口右上角 Win11 窗控与拖拽 ============================

function windowControlsHtml() {
  return `
    <div id="window-controls" class="win-controls" role="group" aria-label="窗口控制" hidden>
      <button type="button" class="win-ctrl-btn win-ctrl-min" id="win-btn-min" title="最小化" aria-label="最小化">
        <svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M1.6 6h8.8" stroke="currentColor" stroke-width="1.15"/></svg>
      </button>
      <button type="button" class="win-ctrl-btn win-ctrl-max" id="win-btn-max" title="最大化" aria-label="最大化">
        <svg class="win-ico-max" viewBox="0 0 12 12" fill="none" aria-hidden="true"><rect x="1.85" y="1.85" width="8.3" height="8.3" rx="1.1" stroke="currentColor" stroke-width="1.1"/></svg>
        <svg class="win-ico-restore" viewBox="0 0 12 12" fill="none" style="display:none" aria-hidden="true">
          <path d="M4.2 4V2.7c0-.66.54-1.2 1.2-1.2h4.1c.66 0 1.2.54 1.2 1.2v4.1c0 .66-.54 1.2-1.2 1.2H8.2" stroke="currentColor" stroke-width="1.05"/>
          <rect x="1.5" y="4" width="6.5" height="6.5" rx="1.05" stroke="currentColor" stroke-width="1.1"/>
        </svg>
      </button>
      <button type="button" class="win-ctrl-btn win-ctrl-close" id="win-btn-close" title="关闭" aria-label="关闭窗口">
        <svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2.4 2.4l7.2 7.2M9.6 2.4l-7.2 7.2" stroke="currentColor" stroke-width="1.15" stroke-linecap="round"/></svg>
      </button>
    </div>
  `;
}

function getNativeBridge() {
  return (window.pywebview && window.pywebview.api) ? window.pywebview.api : null;
}

function winCtrl(action) {
  const apiObj = getNativeBridge();
  if (apiObj && typeof apiObj.win_control === 'function') {
    return Promise.resolve(apiObj.win_control(action)).then(r => {
      if (r && typeof r.maximized === 'boolean') setWinMaxIcon(r.maximized);
      return r;
    }).catch(() => null);
  }
  return Promise.resolve(null);
}

async function syncWinMaxIconFromNative() {
  const r = await winCtrl('state');
  if (r && typeof r.maximized === 'boolean') setWinMaxIcon(r.maximized);
}

function setWinMaxIcon(isMax) {
  const maxBtn = document.getElementById('win-btn-max');
  if (!maxBtn) return;
  maxBtn.classList.toggle('is-maximized', !!isMax);
  maxBtn.title = isMax ? '还原' : '最大化';
  maxBtn.setAttribute('aria-label', isMax ? '还原窗口' : '最大化窗口');
}

function updateWindowControlsVisibility() {
  const bar = document.getElementById('window-controls');
  const isFrameless = !!window.__LENS_FRAMELESS__;
  const hasBridge = !!(getNativeBridge() && typeof getNativeBridge().win_control === 'function');
  const show = isFrameless && hasBridge;
  document.documentElement.classList.toggle('has-win-controls', show);
  if (bar) {
    bar.hidden = !show;
    if (show) syncWinMaxIconFromNative();
  }
}

function bindWindowControls() {
  // 事件委托绑定在顶栏容器上一次：顶栏 innerHTML 重绘后右上角按钮点击依然稳定生效
  const topbar = document.getElementById('topbar');
  if (topbar && !topbar.dataset.winCtrlBound) {
    topbar.dataset.winCtrlBound = '1';
    topbar.addEventListener('click', (e) => {
      const btn = e.target && e.target.closest ? e.target.closest('#win-btn-close, #win-btn-min, #win-btn-max') : null;
      if (!btn) return;
      e.preventDefault();
      e.stopPropagation();
      if (btn.id === 'win-btn-close') winCtrl('close');
      else if (btn.id === 'win-btn-min') winCtrl('minimize');
      else if (btn.id === 'win-btn-max') winCtrl('toggle_max');
    });
  }

  // 顶栏空白拖动区通过 CSS app-region: drag 交给 WebView2 原生非客户区处理（拖动 / Aero Snap / 双击最大化 / 拖下还原）
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      if (window.__LENS_FRAMELESS__) syncWinMaxIconFromNative();
    }, 90);
  });
  window.addEventListener('lens-window-mode', () => {
    if (window.__LENS_FRAMELESS__) syncWinMaxIconFromNative();
  });
}

document.addEventListener('DOMContentLoaded', init);
