// 设置偏好窗口（macOS 偏好设置式左侧导航 + 分组开关/输入，含测试连接与导入导出）

import { icon } from './icons.js';
import { escapeHtml, escapeAttr, toast, openModal, confirmDialog } from './ui.js';
import { api, downloadJsonFile } from './api.js';
import { state, applyTheme } from './state.js';

const TABS = [
  { id: 'general', label: '通用', icon: 'settings' },
  { id: 'appearance', label: '外观', icon: 'eye' },
  { id: 'network', label: '联网与代理', icon: 'globe' },
  { id: 'tags', label: '标签与黑名单', icon: 'tag' },
  { id: 'data', label: '数据与备份', icon: 'shield' },
];

export function openSettingsModal(initialTab = 'general', ctx) {
  let active = initialTab || 'general';
  let draft = JSON.parse(JSON.stringify(state.config || {}));

  const persistPartial = async (partial) => {
    Object.assign(draft, partial);
    Object.assign(state.config, partial);
    try {
      await api('config/update', { partial });
    } catch (e) {
      toast(`保存设置失败：${e.message}`, 'error');
    }
    if (ctx.onConfigChanged) ctx.onConfigChanged(Object.keys(partial));
  };

  const bodyHTML = `
    <div class="settings-layout">
      <div class="settings-nav" id="settings-nav">
        ${TABS.map(t => `<button class="settings-nav-btn ${t.id === active ? 'active' : ''}" type="button" data-stab="${t.id}">${icon(t.icon, 15)}${t.label}</button>`).join('')}
      </div>
      <div class="settings-body" id="settings-body"></div>
    </div>
  `;

  openModal({
    title: '偏好设置',
    size: 'xl',
    flushBody: true,
    bodyHTML,
    onMount: (root) => {
      root.querySelectorAll('[data-stab]').forEach(btn => {
        btn.addEventListener('click', () => {
          active = btn.getAttribute('data-stab');
          root.querySelectorAll('[data-stab]').forEach(b => b.classList.toggle('active', b === btn));
          renderSettingsTab();
        });
      });
      renderSettingsTab();
    },
  });

  function renderSettingsTab() {
    const body = document.getElementById('settings-body');
    if (!body) return;

    if (active === 'general') {
      body.innerHTML = `
        <h4 class="settings-page-title">通用</h4>
        ${toggleRow('autoComputeHash', '导入后自动计算哈希', '在后台空闲时流式计算 SHA-256 与 AutoV3。哈希结果带缓存，文件未变动不会重复计算。关闭则完全不读权重区。')}
        ${toggleRow('autoOnlineLookup', '计算哈希后自动查询在线资料', '开启后仅把哈希字符串发给 CivitAI / Arc En Ciel 匹配卡片；模型文件本身与元数据永不上传。离线时可关闭。')}
        ${toggleRow('autoBackup', '默认开启 .bak 备份', '原位写回元数据时，默认在模型旁生成「.bak」备份文件，可随时还原。')}
        <h4 class="settings-page-title" style="margin-top:20px;">启动与界面状态</h4>
        ${toggleRow('restoreQueueOnStartup', '启动时恢复上次队列', '重新打开软件时自动恢复上次的模型列表、来源文件夹与选中项；只读本地摘要缓存与文件头，不批量联网。')}
        ${toggleRow('autoSyncSourceFolders', '启动时检查来源文件夹新增模型', '启动时扫描已导入过的文件夹顶层，把后来新增的 .safetensors / .gguf 一并加入队列（不递归子目录）。')}
        ${toggleRow('showStatusBar', '显示底部状态栏', '在窗口最底部显示队列规模、当前选中状态与本地缓存信息。')}
        <div class="pref-group" style="margin-top:12px;">
          <div class="pref-row">
            <div><div class="pref-label">窗口标题栏模式</div><div class="pref-desc">默认「无边框（右上角窗控）」：界面顶到窗口最上沿，右上角提供 Windows 11 风格最小化 / 最大化 / 关闭按钮，顶栏空白处可拖动与双击最大化。切换后重启应用完全生效；浏览器模式始终隐藏自定义窗控。</div></div>
            <div class="pref-control">
              <select class="input input-sm" id="win-titlebar-select" style="min-width:170px;">
                <option value="frameless" ${(draft.windowTitleBar || 'frameless') !== 'native' ? 'selected' : ''}>无边框（右上角窗控）</option>
                <option value="native" ${draft.windowTitleBar === 'native' ? 'selected' : ''}>Windows 原生标题栏</option>
              </select>
            </div>
          </div>
        </div>
      `;
      bindToggles(body, persistPartial, (keys) => { if (ctx.onConfigChanged) ctx.onConfigChanged(keys); });
      body.querySelector('#win-titlebar-select')?.addEventListener('change', async (ev) => {
        const val = ev.target.value === 'native' ? 'native' : 'frameless';
        await persistPartial({ windowTitleBar: val });
        toast(`已保存「${val === 'native' ? 'Windows 原生标题栏' : '无边框（右上角窗控）'}」设置，重启应用后完全生效`, 'info', 3800);
      });
    }

    else if (active === 'appearance') {
      body.innerHTML = `
        <h4 class="settings-page-title">外观</h4>
        <div class="pref-group">
          <div class="pref-row">
            <div><div class="pref-label">界面主题</div><div class="pref-desc">「跟随系统」会自动匹配 Windows 的浅色或深色模式。</div></div>
            <div class="pref-control">
              <div class="segmented seg-sm" id="theme-seg">
                <button type="button" class="seg-btn ${draft.theme === 'system' ? 'active' : ''}" data-th="system">跟随系统</button>
                <button type="button" class="seg-btn ${draft.theme === 'light' ? 'active' : ''}" data-th="light">浅色</button>
                <button type="button" class="seg-btn ${draft.theme === 'dark' ? 'active' : ''}" data-th="dark">深色</button>
              </div>
            </div>
          </div>
        </div>
        ${toggleRow('nsfwBlur', '模糊 NSFW 预览图', '来自 CivitAI 标记为成人向（NSFW）的预览图默认模糊并加遮罩，点击后才显示。只影响在线资料页显示。')}
        <div class="pref-group">
          <div class="pref-row">
            <div><div class="pref-label">界面密度</div><div class="pref-desc">「紧凑」缩小行距与卡片内边距，单屏可查看更多模型与参数。</div></div>
            <div class="pref-control">
              <div class="segmented seg-sm" id="density-seg">
                <button type="button" class="seg-btn ${(draft.uiDensity || 'comfortable') === 'comfortable' ? 'active' : ''}" data-den="comfortable">舒适</button>
                <button type="button" class="seg-btn ${draft.uiDensity === 'compact' ? 'active' : ''}" data-den="compact">紧凑</button>
              </div>
            </div>
          </div>
          <div class="pref-row">
            <div><div class="pref-label">侧边栏宽度</div><div class="pref-desc">也可以直接拖动侧边栏右缘调整宽度（220–520 px）。</div></div>
            <div class="pref-control flex gap-8" style="align-items:center;">
              <input type="range" id="sidebar-width-range" min="220" max="520" step="2" value="${Number(draft.sidebarWidth || 296)}" style="width:140px;">
              <span class="mono small" id="sidebar-width-val">${Number(draft.sidebarWidth || 296)} px</span>
            </div>
          </div>
        </div>
      `;
      body.querySelectorAll('[data-den]').forEach(btn => {
        btn.addEventListener('click', () => {
          body.querySelectorAll('[data-den]').forEach(b => b.classList.toggle('active', b === btn));
          persistPartial({ uiDensity: btn.getAttribute('data-den') });
        });
      });
      const swRange = body.querySelector('#sidebar-width-range');
      swRange?.addEventListener('input', () => {
        const w = Number(swRange.value) || 296;
        const lbl = body.querySelector('#sidebar-width-val');
        if (lbl) lbl.textContent = `${w} px`;
        document.documentElement.style.setProperty('--sidebar-w', `${w}px`);
      });
      swRange?.addEventListener('change', () => {
        persistPartial({ sidebarWidth: Number(swRange.value) || 296 });
      });
      body.querySelectorAll('[data-th]').forEach(btn => {
        btn.addEventListener('click', () => {
          body.querySelectorAll('[data-th]').forEach(b => b.classList.toggle('active', b === btn));
          const th = btn.getAttribute('data-th');
          applyTheme(th);
          try { localStorage.setItem('lens.themeCache', th); } catch (e) {}
          persistPartial({ theme: th });
        });
      });
      bindToggles(body, persistPartial);
    }

    else if (active === 'network') {
      body.innerHTML = `
        <h4 class="settings-page-title">联网与代理</h4>
        <div class="pref-group" style="padding:14px 16px;margin-bottom:16px;background:var(--accent-soft);">
          <div class="flex wrap" style="justify-content:space-between;gap:10px;">
            <div>
              <div class="pref-label">网络连接诊断</div>
              <div class="pref-desc" id="net-test-hint">用当前填写的代理与镜像配置测试 CivitAI API 是否可达（未保存的草稿也会参与测试）。</div>
            </div>
            <button class="btn btn-primary btn-sm" type="button" id="btn-test-net">测试连接</button>
          </div>
          <div id="net-test-result" class="mt-12" style="display:none;"></div>
        </div>

        <div class="pref-group">
          <div class="pref-row">
            <div><div class="pref-label">代理方式</div><div class="pref-desc">国内网络环境访问 CivitAI 通常需要代理；完全离线使用请选择「直连」并关闭自动查询。</div></div>
            <div class="pref-control">
              <select class="input input-sm" id="cfg-proxyMode" style="min-width:150px;">
                <option value="system" ${draft.proxyMode === 'system' ? 'selected' : ''}>跟随系统代理</option>
                <option value="custom" ${draft.proxyMode === 'custom' ? 'selected' : ''}>自定义代理</option>
                <option value="direct" ${draft.proxyMode === 'direct' ? 'selected' : ''}>直连（不用代理）</option>
              </select>
            </div>
          </div>
          ${inputRow('proxyUrl', '自定义代理地址', '支持 HTTP 与 SOCKS5，例如 http://127.0.0.1:7890 或 socks5://127.0.0.1:1080', 'proxyMode')}
          ${inputRow('apiBaseUrl', 'CivitAI 官方 API 地址', '默认 https://civitai.com/api/v1', 'any')}
          ${toggleRow('enableMirrorFallback', '启用镜像站自动回退（推荐开启）', '当官方 API 超时或被墙时自动改走镜像站获取资料、搜索与卡片数据。')}
          ${inputRow('mirrorApiBaseUrl', '镜像 API 地址', '默认 https://civitai.red/api/v1（实测可用，兼容哈希反查与搜索，并支持直连兜底）', 'any')}
          ${inputRow('mirrorWebBaseUrl', '镜像站网页链接前缀', '镜像源卡片点击「打开原网页」时使用的站点域名前缀，默认 https://civitai.red', 'any')}
          <div class="pref-row">
            <div><div class="pref-label">CivitAI API Key（可选）</div><div class="pref-desc">访问部分受限或需认证的内容时使用，以 Authorization: Bearer 头发送。保存在本机配置文件中。</div></div>
            <div class="pref-control">
              <input type="password" class="input input-sm mono" id="cfg-apiKey" value="${escapeAttr(draft.apiKey || '')}" placeholder="粘贴 API Key" autocomplete="off" style="min-width:200px;">
              <button class="btn btn-ghost btn-sm btn-icon" type="button" id="toggle-key-vis" title="显示 / 隐藏">${icon('eye', 14)}</button>
            </div>
          </div>
          ${toggleRow('enableArcEnCiel', '启用 Arc En Ciel 备用数据源', '当 CivitAI 官方与镜像均未找到该文件哈希时，自动回退查询 Arc En Ciel 模型库。')}
          ${numberRow('timeoutSec', '单次请求超时时间（秒）', '网络较差时可适当调大（3–60 秒）', 3, 60)}
          ${numberRow('cacheTtlHours', '在线卡片缓存有效期（小时）', '有效期内查询优先读本地缓存秒开；过期或手动刷新时重新拉取。断网始终可读旧缓存。', 1, 720)}
        </div>
      `;

      body.querySelector('#cfg-proxyMode').addEventListener('change', (e) => {
        persistPartial({ proxyMode: e.target.value });
        renderSettingsTab();
      });
      bindInputs(body, persistPartial, ['proxyUrl', 'apiBaseUrl', 'mirrorApiBaseUrl', 'mirrorWebBaseUrl']);
      bindNumbers(body, persistPartial, ['timeoutSec', 'cacheTtlHours']);
      bindToggles(body, persistPartial);

      const keyInp = body.querySelector('#cfg-apiKey');
      keyInp.addEventListener('change', () => persistPartial({ apiKey: keyInp.value.trim() }));
      body.querySelector('#toggle-key-vis').addEventListener('click', () => {
        keyInp.type = keyInp.type === 'password' ? 'text' : 'password';
      });

      body.querySelector('#btn-test-net').addEventListener('click', async () => {
        // 收集当前未失焦的草稿值
        body.querySelectorAll('#cfg-proxyUrl,#cfg-apiBaseUrl,#cfg-mirrorApiBaseUrl,#cfg-mirrorWebBaseUrl,#cfg-apiKey').forEach(el => {
          const k = el.id.replace('cfg-', '');
          draft[k] = el.value.trim();
        });
        const box = body.querySelector('#net-test-result');
        box.style.display = 'block';
        box.innerHTML = `<div class="flex gap-8 small muted"><span class="spinner"></span>正在尝试连接（最长等待 ${draft.timeoutSec || 10} 秒）…</div>`;
        try {
          const r = await api('online/test', { config: draft });
          let msg = r.message || (r.ok ? '连接成功' : '连接失败');
          let detail = '';
          if (r.latency_ms) detail += `<div class="tiny muted mt-8">响应延迟：${Math.round(r.latency_ms)} ms · 实际代理：${escapeHtml(r.proxy_used || '直连')}</div>`;
          const sp = r.system_proxy_info;
          if (sp) {
            let spText = '';
            if (typeof sp === 'string') {
              spText = sp;
            } else {
              const parts = [];
              const px = sp.proxies || {};
              if (px.http) parts.push('HTTP: ' + px.http);
              if (px.https) parts.push('HTTPS: ' + px.https);
              if (sp.has_pac_only) parts.push('检测到 PAC 自动脚本（如代理软件开启规则分流，可使用「自定义代理」填写本地监听端口）');
              spText = parts.length ? parts.join('；') : '未检测到系统固定 HTTP 代理（直连或系统未设置）';
            }
            detail += `<div class="tiny tertiary mt-8" style="overflow-wrap:anywhere;">系统代理：${escapeHtml(spText)}</div>`;
          }
          if (Array.isArray(r.checks) && r.checks.length) {
            detail += `<div class="mt-8" style="display:flex;flex-direction:column;gap:5px;">` + r.checks.map(c => `
              <div class="tiny" style="display:flex;align-items:center;gap:6px;">
                <span class="badge ${c.ok ? 'badge-green' : 'badge-orange'}" style="min-width:42px;justify-content:center;">${c.ok ? '可用' : '失败'}</span>
                <span style="font-weight:600;">${escapeHtml(c.label)}</span>
                <span class="tertiary">${escapeHtml(c.detail || '')}</span>
              </div>
            `).join('') + `</div>`;
          }
          if (!r.ok) {
            detail += `<div class="tiny tertiary mt-8">提示：如果你使用 Clash / V2ray / Mihomo 等客户端，请选择「自定义代理」并填入客户端的本地监听端口（常见如 http://127.0.0.1:7890 或 http://127.0.0.1:10809），保存后再点测试。</div>`;
          }
          box.innerHTML = `<div class="banner-note ${r.ok ? 'banner-blue' : 'banner-orange'}" style="margin:0;">${icon(r.ok ? 'check-circle' : 'alert-triangle', 16)}<div>${escapeHtml(msg)}${detail}</div></div>`;
        } catch (e) {
          box.innerHTML = `<div class="banner-note banner-orange" style="margin:0;">测试异常：${escapeHtml(e.message)}</div>`;
        }
      });
    }

    else if (active === 'tags') {
      body.innerHTML = `
        <h4 class="settings-page-title">标签与黑名单</h4>
        <div class="pref-group">
          ${numberRow('suggestedPromptCount', '「装入 Top N」默认数量', '点击标签页的「装入 Top N」时默认装入的标签数量', 1, 200)}
          ${numberRow('coverageThreshold', '触发词候选覆盖率阈值（%）', '标签在某训练文件夹中图片覆盖率 ≥ 该值且不在黑名单内，即标记为触发词候选', 1, 100)}
          ${toggleRow('blacklistEnabled', '启用通用非触发词过滤', '把画质词、常见动作与视角词从触发词候选中排除（可在标签页临时查看或重新勾选）')}
          <div class="pref-row">
            <div><div class="pref-label">匹配方式</div><div class="pref-desc">「包含匹配」会命中包含关键词的标签（如 1girl 会过滤 solo 1girl 组合）；「精确」仅整词完全相等；「正则」按正则表达式匹配。</div></div>
            <div class="pref-control">
              <select class="input input-sm" id="cfg-blacklistMethod">
                <option value="partial" ${draft.blacklistMethod === 'partial' ? 'selected' : ''}>包含匹配 (partial)</option>
                <option value="exact" ${draft.blacklistMethod === 'exact' ? 'selected' : ''}>精确匹配 (exact)</option>
                <option value="regex" ${draft.blacklistMethod === 'regex' ? 'selected' : ''}>正则匹配 (regex)</option>
              </select>
            </div>
          </div>
        </div>
        <div class="pref-group" style="padding:14px 16px;">
          <div class="flex mb-8" style="justify-content:space-between;">
            <div>
              <div class="pref-label">黑名单词表</div>
              <div class="pref-desc">用英文逗号或换行分隔，留空则不使用黑名单。</div>
            </div>
            <button class="btn btn-outline btn-sm" type="button" id="reset-bl-btn">恢复默认黑名单</button>
          </div>
          <textarea class="input mono" id="cfg-blacklist" rows="8" style="font-size:11.5px;">${escapeHtml(draft.blacklist || '')}</textarea>
          <div class="tiny tertiary mt-8" id="bl-count-label"></div>
        </div>
      `;

      bindNumbers(body, persistPartial, ['suggestedPromptCount', 'coverageThreshold'], (k) => ctx.onConfigChanged && ctx.onConfigChanged([k]));
      bindToggles(body, persistPartial, (k) => ctx.onConfigChanged && ctx.onConfigChanged(k));
      body.querySelector('#cfg-blacklistMethod').addEventListener('change', (e) => {
        persistPartial({ blacklistMethod: e.target.value });
        ctx.onConfigChanged && ctx.onConfigChanged(['blacklistMethod']);
      });
      const blTa = body.querySelector('#cfg-blacklist');
      const updateCount = () => {
        const arr = blTa.value.split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
        body.querySelector('#bl-count-label').textContent = `当前词表共 ${arr.length} 项`;
      };
      updateCount();
      blTa.addEventListener('input', updateCount);
      blTa.addEventListener('change', () => {
        persistPartial({ blacklist: blTa.value });
        ctx.onConfigChanged && ctx.onConfigChanged(['blacklist']);
      });
      body.querySelector('#reset-bl-btn').addEventListener('click', async () => {
        const ok = await confirmDialog({ title: '恢复默认黑名单？', message: '你自定义的黑名单词表会被重置为内置默认词表。', confirmText: '恢复默认' });
        if (!ok) return;
        blTa.value = state.defaults.blacklist || '';
        updateCount();
        persistPartial({ blacklist: blTa.value });
        ctx.onConfigChanged && ctx.onConfigChanged(['blacklist']);
        toast('已恢复默认黑名单', 'success');
      });
    }

    else if (active === 'data') {
      body.innerHTML = `
        <h4 class="settings-page-title">数据与备份</h4>
        <div class="pref-group" style="padding:14px 16px;">
          <div class="pref-label mb-8">本地数据与缓存目录</div>
          <div class="code-block" style="max-height:none;padding:9px 12px;">${escapeHtml(draft.data_dir || '')}</div>
          <div class="flex wrap gap-8 mt-8">
            <button class="btn btn-outline btn-sm" type="button" id="btn-open-datadir">${icon('folder-open', 13)}在文件资源管理器中打开</button>
          </div>
          <ul class="evidence-list mt-12">
            <li><code>config.json</code>：你的偏好设置、黑名单与代理配置（仅保存在本机）。</li>
            <li><code>cache/hash_cache.json</code>：已计算过的模型 SHA-256 与 AutoV3 缓存（按文件大小与修改时间自动失效）。</li>
            <li><code>cache/http/</code>：CivitAI / 镜像 / Arc En Ciel 返回的模型卡片 JSON 缓存。</li>
            <li><code>cache/images/</code>：在线封面与作者头像缓存，断网时也可离线浏览已查询过的卡片。</li>
            <li><code>queue_state.json</code>：队列顺序、来源文件夹与当前选中项（用于下次启动自动恢复）。</li>
            <li><code>inspect_cache.json</code>：本地解析摘要缓存（按文件大小与修改时间校验，未变动的模型秒开）。</li>
          </ul>
        </div>

        <div class="pref-group">
          <div class="pref-row">
            <div><div class="pref-label">导出偏好设置</div><div class="pref-desc">把当前配置（含黑名单、触发词阈值、镜像地址）导出为 JSON 备份。</div></div>
            <div class="pref-control"><button class="btn btn-outline btn-sm" type="button" id="btn-export-settings">${icon('download', 13)}导出 JSON</button></div>
          </div>
          <div class="pref-row">
            <div><div class="pref-label">导入偏好设置</div><div class="pref-desc">从之前导出的 JSON 配置文件恢复偏好设置。</div></div>
            <div class="pref-control"><button class="btn btn-outline btn-sm" type="button" id="btn-import-settings">${icon('upload' in {} ? 'upload' : 'folder', 13)}导入 JSON</button></div>
          </div>
          <div class="pref-row">
            <div><div class="pref-label">重置全部设置</div><div class="pref-desc">恢复为初始默认设置（不会删除已查询的卡片缓存和 .bak 备份）。</div></div>
            <div class="pref-control"><button class="btn btn-danger-soft btn-sm" type="button" id="btn-reset-all-cfg">重置为默认</button></div>
          </div>
        </div>

        <div class="pref-group" style="padding:14px 16px;">
          <div class="pref-label mb-8">键盘快捷键</div>
          <div class="kv-grid">
            <div class="kv-row"><span class="kv-key">导入模型文件</span><span class="kv-val mono">Ctrl + O</span></div>
            <div class="kv-row"><span class="kv-key">导入文件夹</span><span class="kv-val mono">Ctrl + Shift + O</span></div>
            <div class="kv-row"><span class="kv-key">保存元数据</span><span class="kv-val mono">Ctrl + S</span></div>
            <div class="kv-row"><span class="kv-key">聚焦搜索框</span><span class="kv-val mono">Ctrl + F</span></div>
            <div class="kv-row"><span class="kv-key">返回上一个查看的模型</span><span class="kv-val mono">Alt + ←</span></div>
            <div class="kv-row"><span class="kv-key">关闭弹窗</span><span class="kv-val mono">Esc</span></div>
          </div>
        </div>

        <div class="tiny tertiary" style="line-height:1.6;">
          LoRA Lens・透镜 v1.0.1 · Windows 本地 LoRA / DoRA 元数据透视、内嵌训练参数分析与提示词管理工作台。
        </div>
      `;

      body.querySelector('#btn-open-datadir').addEventListener('click', async () => {
        try { await ctx.openExternal('open', draft.data_dir); } catch (e) { toast(e.message, 'error'); }
      });
      body.querySelector('#btn-export-settings').addEventListener('click', () => {
        const clean = { ...state.config };
        delete clean.data_dir;
        downloadJsonFile('LoRA-Lens-设置备份.json', clean);
        toast('设置备份已导出', 'success');
      });
      body.querySelector('#btn-import-settings').addEventListener('click', () => {
        const fileInput = document.getElementById('import-settings-input');
        fileInput.value = '';
        fileInput.onchange = async () => {
          const f = fileInput.files && fileInput.files[0];
          if (!f) return;
          try {
            const text = await f.text();
            const parsed = JSON.parse(text);
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('文件内容不是有效的配置对象');
            const allowed = {};
            for (const k of Object.keys(state.defaults || {})) {
              if (Object.prototype.hasOwnProperty.call(parsed, k)) allowed[k] = parsed[k];
            }
            const r = await api('config/save', { config: { ...state.config, ...allowed } });
            state.config = r.config || { ...state.config, ...allowed };
            applyTheme(state.config.theme);
            if (ctx.onConfigChanged) ctx.onConfigChanged(['*']);
            toast('已导入并应用偏好设置', 'success');
            renderSettingsTab();
          } catch (e) {
            toast(`导入失败：${e.message}`, 'error', 4000);
          }
        };
        fileInput.click();
      });
      body.querySelector('#btn-reset-all-cfg').addEventListener('click', async () => {
        const ok = await confirmDialog({ title: '重置全部设置？', message: '确认将所有偏好设置恢复为默认值？', confirmText: '重置', danger: true });
        if (!ok) return;
        const r = await api('config/reset', {});
        state.config = r.config || state.config;
        applyTheme(state.config.theme);
        if (ctx.onConfigChanged) ctx.onConfigChanged(['*']);
        toast('已恢复默认设置', 'success');
        renderSettingsTab();
      });
    }
  }
}

function toggleRow(key, title, desc) {
  const isOn = Boolean(state.config[key]);
  return `
    <div class="pref-group" style="padding:0 16px;margin-bottom:12px;">
      <div class="pref-row">
        <div><div class="pref-label">${escapeHtml(title)}</div><div class="pref-desc">${escapeHtml(desc)}</div></div>
        <div class="pref-control">
          <label class="switch"><input type="checkbox" data-cfg-toggle="${key}" ${isOn ? 'checked' : ''}><span class="switch-slider"></span></label>
        </div>
      </div>
    </div>
  `;
}

function inputRow(key, title, placeholder, showWhenProxyMode = 'any') {
  return `
    <div class="pref-row" data-proxy-row="${showWhenProxyMode}">
      <div><div class="pref-label">${escapeHtml(title)}</div><div class="pref-desc">${escapeHtml(placeholder)}</div></div>
      <div class="pref-control">
        <input type="text" class="input input-sm mono" id="cfg-${key}" value="${escapeAttr(state.config[key] || '')}" placeholder="${escapeAttr(placeholder)}" style="min-width:210px;">
      </div>
    </div>
  `;
}

function numberRow(key, title, desc, min, max) {
  return `
    <div class="pref-row">
      <div><div class="pref-label">${escapeHtml(title)}</div><div class="pref-desc">${escapeHtml(desc)}</div></div>
      <div class="pref-control">
        <input type="number" class="input input-sm" id="cfg-num-${key}" value="${Number(state.config[key] ?? min)}" min="${min}" max="${max}" style="min-width:84px;width:84px;">
      </div>
    </div>
  `;
}

function bindToggles(body, persist, extraCb) {
  body.querySelectorAll('[data-cfg-toggle]').forEach(chk => {
    chk.addEventListener('change', () => {
      const k = chk.getAttribute('data-cfg-toggle');
      persist({ [k]: chk.checked });
      if (extraCb) extraCb([k]);
    });
  });
}

function bindInputs(body, persist, keys) {
  for (const k of keys) {
    const el = body.querySelector(`#cfg-${k}`);
    if (!el) continue;
    el.addEventListener('change', () => persist({ [k]: el.value.trim() }));
  }
  // 根据 proxyMode 淡显非自定义代理输入框
  const proxyRow = body.querySelector('[data-proxy-row="proxyMode"]');
  if (proxyRow && state.config.proxyMode !== 'custom') {
    proxyRow.style.opacity = '0.5';
  }
}

function bindNumbers(body, persist, keys, extraCb) {
  for (const k of keys) {
    const el = body.querySelector(`#cfg-num-${k}`);
    if (!el) continue;
    el.addEventListener('change', () => {
      const v = Math.max(Number(el.min || 1), Math.min(Number(el.max || 99999), Number(el.value) || Number(el.min || 1)));
      el.value = v;
      persist({ [k]: v });
      if (extraCb) extraCb(k);
    });
  }
}
