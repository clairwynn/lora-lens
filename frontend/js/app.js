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
    try { localStorage.setItem('lens.themeCache', state.config.theme || 'system'); } catch (e) {}
    renderTopbar();
  } catch (e) {
    toast(`初始化配置失败：${e.message}`, 'error', 6000);
  }

  api('annotations/options').then(r => {
    if (r && r.ok !== false) state.annotationOptions = { categories: r.categories, family_presets: r.family_presets };
  }).catch(() => {});

  state.ready = true;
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

  document.addEventListener('keydown', (e) => {
    const key = (e.key || '').toLowerCase();
    if (e.ctrlKey && !e.shiftKey && key === 'o') {
      e.preventDefault();
      pickAndImportFiles();
    } else if (e.ctrlKey && e.shiftKey && key === 'o') {
      e.preventDefault();
      pickAndImportFolder();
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

  // 拖放：JS 层负责视觉遮罩与阻止浏览器默认打开行为；路径由 Python 原生桥回传
  let dragDepth = 0;
  const overlay = document.getElementById('drop-overlay');
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    if (overlay) overlay.hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
  });
  window.addEventListener('dragleave', (e) => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0 && overlay) overlay.hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    e.stopPropagation();
    dragDepth = 0;
    if (overlay) overlay.hidden = true;
    // 部分 WebView2 环境可直接从 File 对象拿到本地路径；否则等 Python DOM 桥调用 onNativeDrop
    const files = e.dataTransfer ? Array.from(e.dataTransfer.files || []) : [];
    const directPaths = files.map(f => f.path || f.pywebviewFullPath).filter(Boolean);
    if (directPaths.length) {
      dispatchDroppedPaths(directPaths);
    }
  });

  // 队列列表事件委托（只绑定一次，配合 DOM 节点复用，切换选中不重绑监听器）
  ensureQueueEventDelegation();

  window.addEventListener('lens-compare-changed', () => {
    updateCompareBadgeOnly();
    renderQueueList();
  });

  // Python 原生拖放桥入口（app.py 中 window.dom.body.on('drop') 收集 pywebviewFullPath 后调用）
  window.LensApp = {
    onNativeDrop(paths) {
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
  const imagePaths = paths.filter(p => /\.(png|webp)$/i.test(String(p)));
  const modelPaths = paths.filter(p => !/\.(png|webp)$/i.test(String(p)));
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

async function enqueueImportedPaths(paths, recursive = true, activate = true) {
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
  if (!filePaths.length) {
    toast('没有找到可导入的模型文件（支持 .safetensors / .gguf / .ckpt / .pt）', 'info');
    return [];
  }

  const newPaths = [];
  for (const p of filePaths) {
    if (!state.items.has(p)) {
      state.items.set(p, createItemShell(p));
      state.order.push(p);
      newPaths.push(p);
    }
  }
  renderQueueList();

  if (activate) {
    const first = newPaths[0] || filePaths.find(p => state.items.has(p));
    if (first) {
      await selectModel(first, true);
    }
  }
  if (newPaths.length) {
    const msg = newPaths.length === filePaths.length ? `已导入 ${newPaths.length} 个模型` : `新增导入 ${newPaths.length} 个模型（其余已在队列中）`;
    toast(msg, 'success', 2200);
    // 并发解析头部（4 并发）
    runPool(newPaths.map(p => () => loadSingleInspect(p)), 4);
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

async function loadSingleInspect(path) {
  const item = state.items.get(path);
  if (!item) return;
  item.loading = true;
  if (state.activePath === path) renderActiveView();
  try {
    const info = await api('files/inspect', { path });
    if (info.ok === false) throw new Error(info.error || '解析失败');
    applyFreshInfo(item, info);
    scheduleQueueRender();

    // 首次解析后根据设置触发后台哈希计算与自动在线查询
    if (!item._hashStarted) {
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

function applyFreshInfo(item, info) {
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
    if (item._hashStarted === undefined || !item._autoLookupChecked) {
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

async function selectModel(path, force = false) {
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

  state.activePath = path;
  promoteActiveHashTask();
  if (state.activeTab === 'meta' && item && item.info && item.info.metadata_slim) {
    ensureFullMeta(item).then(ok => {
      if (ok && state.activePath === path && state.activeTab === 'meta') renderActiveView();
    });
  }
  if (!syncQueueActiveSelection()) renderQueueList();
  renderTopbar();
  renderActiveView();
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
  renderQueueList();
  renderTopbar();
  renderActiveView();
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
    if (!force && state.config.autoOnlineLookup !== false) {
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
  if (!item || autoOnlinePending.has(item.path)) return;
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

function _orderQueueDom(listEl, matched) {
  const allowed = new Set(matched);
  for (const child of Array.from(listEl.children)) {
    const cp = child.getAttribute && child.getAttribute('data-qpath');
    if (cp && !allowed.has(cp)) listEl.removeChild(child);
  }
  let cursor = listEl.firstChild;
  for (const p of matched) {
    const rec = _queueNodeMap.get(p);
    if (!rec) continue;
    const node = rec.el;
    if (cursor === node) {
      cursor = node.nextSibling;
    } else {
      // 未挂载节点由 insertBefore 自动挂载到正确位置；已挂载错位节点移动到目标位置；已在正确位置零操作复用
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

  // 仅移除本次搜索隐藏（但仍在队列中）的已挂载 DOM 节点，节点本身保留在 Map 中复用
  for (const child of Array.from(listEl.children)) {
    if (child === _queueEmptyEl) continue;
    const cp = child.getAttribute('data-qpath');
    if (cp && !matchedSet.has(cp)) listEl.removeChild(child);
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
  _orderQueueDom(listEl, matched);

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
      _orderQueueDom(listEl, state.order.filter(p => matchedSet.has(p)));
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

function onConfigChanged(keys) {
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
    applyFreshInfo(item, info);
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
