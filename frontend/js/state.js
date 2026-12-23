// 全局应用状态与纯计算辅助

export const state = {
  config: {},
  defaults: {},
  labels: {},
  descriptions: {},
  items: new Map(),   // path -> item
  order: [],          // paths in queue order
  sources: [],        // 已导入过的来源文件夹
  activePath: null,
  activeTab: 'overview',
  queueFilter: '',
  queueGroupBy: 'none',
  historyBack: [],
  recentPaths: [],
  ready: false,
};

export function activeItem() {
  if (!state.activePath) return null;
  return state.items.get(state.activePath) || null;
}

export function createItemShell(path) {
  return {
    path,
    loading: true,
    error: null,
    info: null,
    _skipAutoOnline: false,
    editMeta: {},
    savedMeta: {},
    editorMode: 'table',
    editorJsonText: '',
    jsonValid: true,
    jsonError: '',
    metaSearch: '',
    jsonWrap: true,
    hashes: { sha256: '', autov3: '', status: 'idle', fromCache: false, error: '' },
    online: { status: 'idle', card: null, fromCache: false, error: '', attempts: [], stale: false, msg: '', lastQueryHash: '' },
    tagsView: {
      search: '',
      folder: '*',
      sort: 'count',
      layout: 'list',
      mode: '',
    },
  };
}

export function dirtyKeys(item) {
  if (!item || !item.info) return [];
  if (item.info.metadata_slim) return [];
  const saved = item.savedMeta || {};
  const cur = item.editMeta || {};
  const keys = new Set([...Object.keys(saved), ...Object.keys(cur)]);
  const changed = [];
  for (const k of keys) {
    const inSaved = Object.prototype.hasOwnProperty.call(saved, k);
    const inCur = Object.prototype.hasOwnProperty.call(cur, k);
    if (inSaved !== inCur || String(saved[k]) !== String(cur[k])) {
      changed.push(k);
    }
  }
  return changed;
}

export function isDirty(item) {
  return dirtyKeys(item).length > 0;
}

export function sortedMetaObject(obj) {
  const keys = Object.keys(obj || {}).sort((a, b) => {
    const am = a.startsWith('ss_') || a.startsWith('modelspec.') ? 0 : 1;
    const bm = b.startsWith('ss_') || b.startsWith('modelspec.') ? 0 : 1;
    return am !== bm ? am - bm : a.localeCompare(b);
  });
  const out = {};
  for (const k of keys) out[k] = obj[k];
  return out;
}

export function buildEditMetaFromInfo(info) {
  const obj = {};
  for (const [k, v] of Object.entries(info.raw_metadata || {})) {
    obj[k] = typeof v === 'string' ? v : JSON.stringify(v);
  }
  return obj;
}

// 前端实时黑名单匹配器（与后端规则一致，设置修改后即时生效，无需重读文件）
export function createBlacklistMatcher(cfg) {
  const patterns = String(cfg.blacklist || '')
    .split(/[,，\n]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const method = cfg.blacklistMethod || 'partial';
  const enabled = cfg.blacklistEnabled !== false;
  const regexes = [];
  const errors = [];
  if (enabled && method === 'regex') {
    for (const p of patterns) {
      try {
        regexes.push(new RegExp(p, 'i'));
      } catch (e) {
        errors.push(p);
      }
    }
  }
  const set = new Set(patterns);
  return {
    match(tag) {
      if (!enabled || patterns.length === 0) return false;
      const tl = tag.toLowerCase();
      if (method === 'exact') return set.has(tl);
      if (method === 'regex') return regexes.some((r) => r.test(tag));
      return patterns.some((p) => tl.includes(p));
    },
    errors,
  };
}

// 获取指定文件夹视图下的标签统计（folder === '*' 表示全部汇总）
export function getScopedTags(item) {
  const info = item.info;
  if (!info || !info.tags || !info.tags.items) return [];
  const view = item.tagsView || { folder: '*' };
  const isSplit = view.mode === 'split' && Array.isArray(info.tags.items_split);
  const srcItems = isSplit ? info.tags.items_split : info.tags.items;
  const foldersArr = info.tags.folders || [];
  const validFolder = view.folder === '*' || foldersArr.some((f) => f.folder === view.folder) ? view.folder : '*';

  if (validFolder === '*') {
    return srcItems.map((it) => ({
      tag: it.tag,
      count: it.count,
      coverage: isSplit ? null : it.coverage,
      folders: it.folders,
    }));
  }

  // 选定单个训练文件夹：计算该文件夹内标签次数与覆盖率
  const folderMeta = foldersArr.find((f) => f.folder === validFolder);
  const ic = folderMeta && folderMeta.img_count ? folderMeta.img_count : null;
  const out = [];
  for (const it of srcItems) {
    const pf = it.per_folder || {};
    let cnt = 0;
    if (Object.prototype.hasOwnProperty.call(pf, validFolder)) {
      cnt = pf[validFolder];
    } else {
      // 目录名 basename 兼容匹配（两侧均取 basename）
      const targetBase = String(validFolder).split(/[\\/]/).pop();
      for (const k of Object.keys(pf)) {
        if (k.split(/[\\/]/).pop() === targetBase) { cnt += pf[k]; }
      }
    }
    if (cnt > 0) {
      out.push({
        tag: it.tag,
        count: cnt,
        coverage: isSplit ? null : (ic ? Math.min(100, Math.round((cnt / ic) * 1000) / 10) : null),
        folders: 1,
      });
    }
  }
  return out;
}

export function applyTheme(themeMode) {
  document.documentElement.setAttribute('data-theme', themeMode || state.config.theme || 'system');
}
