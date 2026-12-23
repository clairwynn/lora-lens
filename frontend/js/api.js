// LoRA Lens API 客户端封装（本地 127.0.0.1 + 会话令牌）

const TOKEN = window.__LENS_TOKEN__ || '';

// 允许对只读或幂等的接口在纯网络层失败（如本机 Clash/VPN 网络切换触发 Chromium ERR_NETWORK_CHANGED）时自动重试。
// 元数据写回、保存 .txt 等非幂等操作绝不自动重试，避免重复写入。
function canAutoRetryNetwork(action) {
  return String(action || '').startsWith('online/') ||
    ['files/inspect', 'files/hash', 'config/get', 'fields/meta', 'training/get', 'annotations/options'].includes(action);
}

export async function api(action, body = {}) {
  let resp;
  const maxNetRetries = canAutoRetryNetwork(action) ? 2 : 0;
  for (let attempt = 0; ; attempt++) {
    try {
      resp = await fetch(`/api/${action}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Lens-Token': TOKEN,
        },
        body: JSON.stringify(body || {}),
      });
      break;
    } catch (err) {
      if (attempt < maxNetRetries) {
        await new Promise(r => setTimeout(r, 300 + attempt * 600));
        continue;
      }
      throw new Error('无法连接本地后端服务（可能服务正在重启或网络波动，请稍后重试）');
    }
  }
  let data;
  try {
    data = await resp.json();
  } catch (e) {
    throw new Error(`后端返回了无法解析的响应（HTTP ${resp.status}）`);
  }
  if (!resp.ok) {
    throw new Error(data && data.error ? data.error : `请求失败 (HTTP ${resp.status})`);
  }
  return data;
}

export function localImageUrl(path, w = 0, bust = 0) {
  if (!path) return '';
  let u = `/api/image?path=${encodeURIComponent(path)}&w=${w || 0}`;
  if (bust) u += `&t=${bust}`;
  return u;
}

export function onlineImageUrl(url, w = 0) {
  if (!url) return '';
  return `/api/online-image?url=${encodeURIComponent(url)}&w=${w || 0}`;
}

export function downloadJsonFile(filename, dataObj) {
  const text = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj, null, 2);
  downloadTextFile(filename, text, 'application/json;charset=utf-8');
}

export function downloadTextFile(filename, text, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 500);
}
