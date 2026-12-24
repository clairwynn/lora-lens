// 通用 UI 组件：Toast、模态弹窗、确认对话框、复制到剪贴板、大图预览

import { icon, hydrateIcons } from './icons.js';

export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function escapeAttr(str) {
  return escapeHtml(str);
}

export function toast(message, type = 'success', duration = 3000, subText = '') {
  const root = document.getElementById('toast-root');
  const el = document.createElement('div');
  const iconName = { success: 'check-circle', info: 'info', warn: 'alert-triangle', error: 'alert-circle' }[type] || 'info';
  el.className = `toast toast-${type}`;
  el.innerHTML = `
    <span class="toast-ico">${icon(iconName, 15)}</span>
    <div class="toast-msg">${escapeHtml(message)}${subText ? `<small>${escapeHtml(subText)}</small>` : ''}</div>
  `;
  root.appendChild(el);
  const timer = setTimeout(() => dismiss(), duration);
  el.addEventListener('click', () => {
    clearTimeout(timer);
    dismiss();
  });
  function dismiss() {
    if (!el.isConnected) return;
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 240);
  }
  return dismiss;
}

const openModals = [];

export function openModal({ title, bodyHTML, footerHTML = '', size = '', flushBody = false, dismissible = true, onMount, onClose }) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  backdrop.innerHTML = `
    <div class="modal-panel ${size ? 'modal-' + size : ''}" role="dialog" aria-modal="true">
      ${title !== null ? `
        <div class="modal-header">
          <h3 class="modal-title">${escapeHtml(title)}</h3>
          ${dismissible ? `<button class="btn btn-ghost btn-icon modal-close-btn" type="button" title="关闭 (Esc)">${icon('x', 15)}</button>` : ''}
        </div>` : ''}
      <div class="modal-body ${flushBody ? 'modal-body-flush' : ''}">${bodyHTML || ''}</div>
      ${footerHTML ? `<div class="modal-footer">${footerHTML}</div>` : ''}
    </div>
  `;

  let closed = false;
  const prevFocus = document.activeElement;
  function close(result) {
    if (closed) return;
    closed = true;
    const idx = openModals.indexOf(handle);
    if (idx !== -1) openModals.splice(idx, 1);
    document.removeEventListener('keydown', escHandler, true);
    if (prevFocus && prevFocus !== document.body && typeof prevFocus.focus === 'function') {
      setTimeout(() => {
        if (prevFocus.isConnected) {
          try { prevFocus.focus({ preventScroll: true }); } catch (e) { try { prevFocus.focus(); } catch (_) {} }
        }
      }, 0);
    }
    const reduce = document.documentElement.classList.contains('reduce-motion') || (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    if (backdrop.isConnected && !reduce) {
      backdrop.classList.add('is-closing');
      backdrop.style.pointerEvents = 'none';
      setTimeout(() => { if (backdrop.isConnected) backdrop.remove(); }, 120);
    } else if (backdrop.isConnected) {
      backdrop.remove();
    }
    if (typeof onClose === 'function') {
      try { onClose(result); } catch (e) { console.error(e); }
    }
  }

  const handle = { el: backdrop, close };
  openModals.push(handle);

  if (dismissible) {
    // 起点与终点都在遮罩空白处才关闭，避免在面板内拖选文本/拖滑块到边缘松手时误关弹窗
    let pressOnBackdrop = false;
    backdrop.addEventListener('mousedown', (e) => {
      pressOnBackdrop = (e.target === backdrop);
    });
    backdrop.addEventListener('click', (e) => {
      if (pressOnBackdrop && e.target === backdrop) close(undefined);
      pressOnBackdrop = false;
    });
    const closeBtn = backdrop.querySelector('.modal-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', () => close(undefined));
  }

  function escHandler(e) {
    if (e.key === 'Escape' && openModals[openModals.length - 1] === handle) {
      e.preventDefault();
      e.stopPropagation();
      if (dismissible) close(undefined);
    }
  }
  document.addEventListener('keydown', escHandler, true);

  document.getElementById('modal-root').appendChild(backdrop);
  hydrateIcons(backdrop);
  if (typeof onMount === 'function') {
    try { onMount(backdrop, close); } catch (e) { console.error(e); }
  }
  return handle;
}

export function confirmDialog({ title = '确认操作', message = '', confirmText = '确认', cancelText = '取消', danger = false, extraHTML = '' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (val, handle) => {
      if (settled) return;
      settled = true;
      handle.close();
      resolve(val);
    };
    const h = openModal({
      title,
      bodyHTML: `<div class="confirm-msg">${message}</div>${extraHTML}`,
      footerHTML: `
        <button class="btn btn-secondary" type="button" data-act="cancel">${escapeHtml(cancelText)}</button>
        <button class="btn ${danger ? 'btn-danger-soft' : 'btn-primary'}" type="button" data-act="ok">${escapeHtml(confirmText)}</button>
      `,
      onClose: () => {
        if (!settled) { settled = true; resolve(false); }
      },
      onMount: (root, close) => {
        root.querySelector('[data-act="cancel"]').addEventListener('click', () => finish(false, h));
        root.querySelector('[data-act="ok"]').addEventListener('click', () => finish(true, h));
        setTimeout(() => root.querySelector('[data-act="ok"]').focus(), 30);
      },
    });
  });
}

export function alertDialog({ title = '提示', message = '', detailHTML = '', okText = '好' }) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (handle) => {
      if (settled) return;
      settled = true;
      handle.close();
      resolve();
    };
    const h = openModal({
      title,
      bodyHTML: `<div class="confirm-msg">${escapeHtml(message)}</div>${detailHTML || ''}`,
      footerHTML: `<button class="btn btn-primary" type="button" data-act="ok">${escapeHtml(okText)}</button>`,
      onClose: () => {
        if (!settled) { settled = true; resolve(); }
      },
      onMount: (root, close) => {
        root.querySelector('[data-act="ok"]').addEventListener('click', () => finish(h));
      },
    });
  });
}

export function showImageLightbox(src, caption = '') {
  const h = openModal({
    title: caption || '预览大图',
    size: 'lightbox',
    flushBody: true,
    bodyHTML: `
      <div class="lightbox-stage is-img-loading">
        <img src="${escapeAttr(src)}" alt="${escapeAttr(caption || '预览大图')}" class="lightbox-img">
        <div class="lightbox-loading-box" aria-hidden="true">${icon('image', 18)}<span>正在加载大图…</span></div>
        <div class="stage-error-box" aria-live="polite">
          ${icon('image', 20)}
          <span>大图加载失败</span>
          <button type="button" class="btn btn-secondary btn-sm lightbox-retry-btn" data-act="retry">重试加载</button>
        </div>
      </div>
    `,
    footerHTML: `<span class="tiny muted grow">点击图片或空白处关闭，也可按 Esc 返回</span><button class="btn btn-secondary" type="button" data-act="close">关闭</button>`,
    onMount: (root, close) => {
      const stage = root.querySelector('.lightbox-stage');
      const img = root.querySelector('.lightbox-img');
      if (!stage || !img) return;

      const markLoaded = () => {
        if (!stage.isConnected) return;
        stage.classList.remove('is-img-loading', 'is-img-error');
        stage.classList.add('is-img-loaded');
      };
      const markError = () => {
        if (!stage.isConnected) return;
        stage.classList.remove('is-img-loading', 'is-img-loaded');
        stage.classList.add('is-img-error');
      };

      img.addEventListener('load', markLoaded);
      img.addEventListener('error', markError);
      // 兼容浏览器缓存秒开或同步完成的情况
      if (img.complete) {
        if (img.naturalWidth > 0) markLoaded();
        else markError();
      }

      root.querySelector('[data-act="retry"]').addEventListener('click', (e) => {
        e.stopPropagation();
        if (!src) return;
        stage.classList.remove('is-img-error', 'is-img-loaded');
        stage.classList.add('is-img-loading');
        const sep = src.includes('?') ? '&' : '?';
        img.src = `${src}${sep}_lb_retry=${Date.now()}`;
      });
      root.querySelector('[data-act="close"]').addEventListener('click', () => close());
      stage.addEventListener('click', (e) => {
        if (e.target.closest('[data-act="retry"]')) return;
        close();
      });
    },
  });
  return h;
}

export async function copyText(text, silent = false, label = '') {
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text || '');
      ok = true;
    }
  } catch (e) {
    ok = false;
  }
  if (!ok) {
    try {
      const ta = document.createElement('textarea');
      ta.value = text || '';
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      ok = document.execCommand('copy');
      ta.remove();
    } catch (e) {
      ok = false;
    }
  }
  if (!silent) {
    if (ok) toast(`${label || '内容'}已复制到剪贴板`, 'success', 2000);
    else toast('复制失败，请手动选择文本复制', 'error', 3000);
  }
  return ok;
}

export function formatNum(n) {
  if (n === null || n === undefined || isNaN(Number(n))) return '—';
  const v = Number(n);
  if (v >= 1_000_000) return (v / 1_000_000).toFixed(2).replace(/\.00$/, '') + 'M';
  if (v >= 10_000) return (v / 1_000).toFixed(1).replace(/\.0$/, '') + 'K';
  return v.toLocaleString('zh-CN');
}

// ============================ 浮动下拉 / 右键菜单（支持在弹窗内使用，ESC 只关菜单） ============================

let _activeMenuCleanup = null;

export function closeAllDropdownMenus() {
  if (_activeMenuCleanup) {
    const fn = _activeMenuCleanup;
    _activeMenuCleanup = null;
    fn();
  }
}

export function openDropdownMenu(anchor, items, opts = {}) {
  closeAllDropdownMenus();
  const menu = document.createElement('div');
  menu.className = 'float-menu' + (opts.className ? ' ' + opts.className : '');
  menu.setAttribute('role', 'menu');

  menu.innerHTML = (items || []).map((it, idx) => {
    if (!it) return '';
    if (it.separator) return '<div class="float-menu-sep"></div>';
    const iconHtml = it.icon ? `<span class="fm-ico">${icon(it.icon, 15)}</span>` : (it.checked !== undefined ? `<span class="fm-ico">${it.checked ? icon('check', 15) : ''}</span>` : '');
    return `<button type="button" class="float-menu-item ${it.danger ? 'fm-danger' : ''} ${it.checked === true ? 'fm-checked' : ''}" role="menuitem" data-mi="${idx}" ${it.disabled ? 'disabled' : ''}>
      ${iconHtml}<span class="fm-label">${escapeHtml(it.label)}</span>${it.rightText ? `<span class="fm-right">${escapeHtml(it.rightText)}</span>` : ''}
    </button>`;
  }).join('');

  document.body.appendChild(menu);

  // 定位
  const mw = menu.offsetWidth || 210;
  const mh = menu.offsetHeight || 200;
  let left = 0, top = 0;
  if (anchor && typeof anchor.getBoundingClientRect === 'function') {
    const r = anchor.getBoundingClientRect();
    left = opts.align === 'right' ? (r.right - mw) : r.left;
    top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  } else if (anchor && typeof anchor.x === 'number') {
    left = anchor.x;
    top = anchor.y;
    if (left + mw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - mw - 8);
    if (top + mh > window.innerHeight - 8) top = Math.max(8, window.innerHeight - mh - 8);
  }
  if (left + mw > window.innerWidth - 8) left = Math.max(8, window.innerWidth - mw - 8);
  if (left < 8) left = 8;
  if (top < 8) top = 8;
  menu.style.left = `${Math.round(left)}px`;
  menu.style.top = `${Math.round(top)}px`;

  const onDown = (e) => {
    if (!menu.contains(e.target)) cleanup();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
      cleanup();
      return;
    }
    const navBtns = Array.from(menu.querySelectorAll('[data-mi]')).filter(b => !b.disabled);
    if (!navBtns.length) return;
    let idx = navBtns.findIndex(b => b.classList.contains('fm-kb-focus'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Home') idx = 0;
      else if (e.key === 'End') idx = navBtns.length - 1;
      else if (e.key === 'ArrowDown') idx = idx < 0 ? 0 : (idx + 1) % navBtns.length;
      else idx = idx < 0 ? navBtns.length - 1 : (idx - 1 + navBtns.length) % navBtns.length;
      navBtns.forEach((b, i) => b.classList.toggle('fm-kb-focus', i === idx));
      navBtns[idx].scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter' && idx >= 0) {
      e.preventDefault();
      e.stopPropagation();
      navBtns[idx].click();
    }
  };
  const onBlurOrResize = () => cleanup();

  function cleanup() {
    if (_activeMenuCleanup === cleanup) _activeMenuCleanup = null;
    document.removeEventListener('mousedown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', onBlurOrResize);
    window.removeEventListener('blur', onBlurOrResize);
    menu.remove();
  }
  _activeMenuCleanup = cleanup;

  document.addEventListener('mousedown', onDown, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', onBlurOrResize);
  window.addEventListener('blur', onBlurOrResize);

  menu.querySelectorAll('[data-mi]').forEach(btn => {
    btn.addEventListener('mouseenter', () => {
      menu.querySelectorAll('.fm-kb-focus').forEach(b => { if (b !== btn) b.classList.remove('fm-kb-focus'); });
    });
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const idx = parseInt(btn.getAttribute('data-mi'), 10);
      const item = items[idx];
      if (!item || item.disabled) return;
      cleanup();
      if (typeof item.onClick === 'function') {
        setTimeout(() => { try { item.onClick(); } catch (err) { console.error(err); } }, 0);
      }
    });
  });

  // 打开时聚焦当前选中项（如分类勾选状态项），无选中项则聚焦第一项可点项，支持立即 ↑/↓ 操作
  let initialBtn = null;
  const candidates = Array.from(menu.querySelectorAll('[data-mi]')).filter(b => !b.disabled);
  for (const b of candidates) {
    const idx = parseInt(b.getAttribute('data-mi'), 10);
    if (items[idx] && items[idx].checked === true) { initialBtn = b; break; }
  }
  if (!initialBtn && candidates.length) initialBtn = candidates[0];
  if (initialBtn && items[parseInt(initialBtn.getAttribute('data-mi'), 10)] && items[parseInt(initialBtn.getAttribute('data-mi'), 10)].checked === true) {
    try { initialBtn.focus({ preventScroll: true }); } catch (e) { initialBtn.focus(); }
  }

  return { close: cleanup };
}

export function highlightJson(jsonStr) {
  // 先转义 HTML，再对 token 染色（严格安全）
  const esc = escapeHtml(jsonStr);
  return esc.replace(
    /("(\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+\-]?\d+)?)/g,
    (match) => {
      let cls = 'tok-num';
      if (/^"/.test(match)) {
        cls = /:$/.test(match) ? 'tok-key' : 'tok-str';
      } else if (/true|false/.test(match)) {
        cls = 'tok-bool';
      } else if (/null/.test(match)) {
        cls = 'tok-punc';
      }
      return `<span class="${cls}">${match}</span>`;
    }
  );
}
