"""CivitAI（官方/镜像/API Key/代理）与 Arc En Ciel 在线查询、多源回退与本地持久缓存。"""

from __future__ import annotations

import concurrent.futures
import hashlib
import html
import ipaddress
import io
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

import httpx
from PIL import Image

from .config import get_cache_dir, get_data_dir, load_config


def _normalize_proxy_scheme(val: str, default_scheme: str = "http") -> str:
    vs = str(val or "").strip()
    if not vs:
        return ""
    if not vs.startswith(("http://", "https://", "socks5://", "socks5h://")):
        if default_scheme == "socks":
            vs = "socks5://" + vs
        else:
            vs = "http://" + vs
    return vs


def _read_windows_registry_proxy() -> tuple[bool, dict[str, str], str]:
    """直接读取 Windows 注册表系统代理，返回 (是否启用固定代理, proxies_dict, pac_url)。

    注意：不能用 urllib.request.getproxies()，因为只要环境变量里存在任何以 _proxy 结尾的变量
    （例如 GOPROXY 或某些办公软件的 *_PROXY），urllib 就会完全跳过 Windows 注册表系统代理！
    """
    try:
        import winreg
    except ImportError:
        return False, {}, ""
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Microsoft\Windows\CurrentVersion\Internet Settings") as key:
            def _qv(name: str) -> Any:
                try:
                    return winreg.QueryValueEx(key, name)[0]
                except OSError:
                    return None

            enable = _qv("ProxyEnable")
            server = str(_qv("ProxyServer") or "").strip()
            pac = str(_qv("AutoConfigURL") or "").strip()
    except OSError:
        return False, {}, ""

    proxies: dict[str, str] = {}
    if enable and server:
        if "=" in server:
            # 形如 http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891
            per: dict[str, str] = {}
            for part in server.split(";"):
                if "=" not in part:
                    continue
                k, v = part.split("=", 1)
                k = k.strip().lower()
                if k and v.strip():
                    per[k] = v.strip()
            if per.get("https"):
                proxies["https"] = _normalize_proxy_scheme(per["https"])
            if per.get("http"):
                proxies["http"] = _normalize_proxy_scheme(per["http"])
            if per.get("socks") and not proxies.get("http"):
                proxies["http"] = _normalize_proxy_scheme(per["socks"], "socks")
            if "https" not in proxies and "http" in proxies:
                proxies["https"] = proxies["http"]
            if "http" not in proxies and "https" in proxies:
                proxies["http"] = proxies["https"]
        else:
            p = _normalize_proxy_scheme(server)
            if p:
                proxies["http"] = p
                proxies["https"] = p
    return bool(proxies), proxies, pac


def get_system_proxy_info() -> dict[str, Any]:
    """读取真实 Windows 系统代理（直接读注册表）或标准 HTTP_PROXY/HTTPS_PROXY 环境变量。"""
    has_reg_proxy, reg_proxies, pac = _read_windows_registry_proxy()
    if has_reg_proxy:
        proxies = dict(reg_proxies)
        if pac:
            proxies["pac"] = pac
        effective = proxies.get("https") or proxies.get("http")
        return {
            "proxies": proxies,
            "pac_url": pac,
            "effective_proxy": effective,
            "has_pac_only": False,
            "source": "Windows 系统设置（注册表）",
        }

    # 无系统固定代理时，只读取标准的 http/https proxy 环境变量（忽略 GOPROXY、CUSTOM_TOOL_PROXY 等无关变量）
    env_p: dict[str, str] = {}
    for k_env, k_dst in (("HTTP_PROXY", "http"), ("http_proxy", "http"), ("HTTPS_PROXY", "https"), ("https_proxy", "https")):
        val = os.environ.get(k_env)
        if val and k_dst not in env_p:
            env_p[k_dst] = _normalize_proxy_scheme(val)
    if "https" not in env_p and "http" in env_p:
        env_p["https"] = env_p["http"]
    if "http" not in env_p and "https" in env_p:
        env_p["http"] = env_p["https"]
    if pac:
        env_p["pac"] = pac
    effective = env_p.get("https") or env_p.get("http")
    return {
        "proxies": env_p,
        "pac_url": pac,
        "effective_proxy": effective,
        "has_pac_only": bool(pac and not effective),
        "source": "环境变量代理" if effective else ("PAC 自动脚本" if pac else "直连"),
    }


def _get_proxy_arg(cfg: dict[str, Any]) -> tuple[str | None, bool]:
    """返回 (proxy_url, trust_env)。"""
    mode = cfg.get("proxyMode", "system")
    if mode == "direct":
        return None, False
    if mode == "custom":
        url = str(cfg.get("proxyUrl") or "").strip()
        if url and not url.startswith(("http://", "https://", "socks5://", "socks5h://")):
            url = "http://" + url
        return (url or None), False
    # system：同时读取系统代理与环境变量（避免 PAC-only 下瞎配）
    info = get_system_proxy_info()
    return info["effective_proxy"], (info["effective_proxy"] is None)


def _make_client(cfg: dict[str, Any], timeout_override: float | None = None) -> httpx.Client:
    timeout_sec = float(timeout_override or cfg.get("timeoutSec", 10) or 10)
    timeout_sec = max(2.0, min(120.0, timeout_sec))
    proxy_url, trust_env = _get_proxy_arg(cfg)
    headers = {
        "User-Agent": "LoRA-Lens/1.0 (Metadata Viewer Desktop)",
        "Accept": "application/json",
    }
    if cfg.get("apiKey"):
        headers["Authorization"] = f"Bearer {str(cfg['apiKey']).strip()}"
    kwargs: dict[str, Any] = {
        "timeout": httpx.Timeout(timeout_sec, connect=min(timeout_sec, 4.5)),
        "follow_redirects": True,
        "headers": headers,
        "trust_env": trust_env,
    }
    if proxy_url:
        kwargs["proxy"] = proxy_url
    return httpx.Client(**kwargs)


def _clean_html(raw_html: str) -> str:
    if not raw_html:
        return ""
    s = re.sub(r"<br\s*/?>", "\n", raw_html, flags=re.IGNORECASE)
    s = re.sub(r"</(p|div|li|h\d)>", "\n", s, flags=re.IGNORECASE)
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s)
    lines = [ln.strip() for ln in s.splitlines()]
    out: list[str] = []
    blank = False
    for ln in lines:
        if ln and ln.lower() in ("none", "null", "nil"):
            continue
        if ln:
            out.append(ln)
            blank = False
        elif not blank:
            out.append("")
            blank = True
    return "\n".join(out).strip()


def _normalize_civitai(
    version_data: dict[str, Any],
    model_data: dict[str, Any] | None,
    web_base: str,
    source_key: str,
    source_label: str,
    used_hash_kind: str,
) -> dict[str, Any]:
    model_data = model_data or {}
    model_id = version_data.get("modelId") or model_data.get("id")
    version_id = version_data.get("id")
    model_name = (
        model_data.get("name")
        or (version_data.get("model") or {}).get("name")
        or version_data.get("name")
        or "未命名模型"
    )
    version_name = version_data.get("name") or ""
    creator = model_data.get("creator") or version_data.get("creator") or {}
    trained_words = version_data.get("trainedWords") or []
    trained_words = [str(w).strip() for w in trained_words if str(w).strip()]

    images = []
    for item in version_data.get("images") or []:
        if not isinstance(item, dict) or not item.get("url"):
            continue
        url = str(item["url"])
        low_url = url.split("?")[0].lower()
        is_video = low_url.endswith((".mp4", ".webm", ".mov")) or item.get("type") == "video"
        nsfw_level = item.get("nsfwLevel") or 0
        try:
            nsfw_level_int = int(nsfw_level)
        except Exception:
            nsfw_level_int = 0
        nsfw_flag = bool(item.get("nsfw")) or nsfw_level_int >= 4
        images.append({
            "url": url,
            "is_video": is_video,
            "nsfw": nsfw_flag,
            "nsfw_level": nsfw_level_int,
            "width": item.get("width"),
            "height": item.get("height"),
            "meta": item.get("meta") if isinstance(item.get("meta"), dict) else None,
        })
    # 静态图片排在前面做封面，视频排后面
    images.sort(key=lambda x: 1 if x["is_video"] else 0)

    stats_raw = version_data.get("stats") or model_data.get("stats") or {}
    stats = {}
    for k_src, k_dst in (
        ("downloadCount", "download_count"),
        ("thumbsUpCount", "likes"),
        ("rating", "rating"),
        ("ratingCount", "rating_count"),
        ("collectedCount", "collected_count"),
    ):
        if k_src in stats_raw and stats_raw[k_src] is not None:
            try:
                stats[k_dst] = round(float(stats_raw[k_src]), 2) if k_dst == "rating" else int(stats_raw[k_src])
            except Exception:
                pass

    web_url = ""
    if model_id and version_id:
        web_url = f"{web_base}/models/{model_id}?modelVersionId={version_id}"
    elif model_id:
        web_url = f"{web_base}/models/{model_id}"

    tags = model_data.get("tags") or []
    model_nsfw = bool(model_data.get("nsfw") or version_data.get("model", {}).get("nsfw"))

    # 使用许可与权限（仅新查询写入；老缓存无此字段时前端静默不显示，不触发重查）
    v_model = version_data.get("model") if isinstance(version_data.get("model"), dict) else {}
    perm_raw: dict[str, Any] = {}
    for pk in ("allowCommercialUse", "allowNoCredit", "allowDerivatives", "allowDifferentLicenses"):
        val = model_data.get(pk)
        if val is None:
            val = v_model.get(pk)
        if val is not None:
            perm_raw[pk] = val
    permissions: dict[str, Any] = {}
    raw_commercial = perm_raw.get("allowCommercialUse")
    if isinstance(raw_commercial, (list, tuple)):
        c_list = [str(x).strip() for x in raw_commercial if str(x or "").strip()]
        if c_list:
            permissions["allow_commercial"] = c_list
    elif raw_commercial is not None and str(raw_commercial).strip():
        rc = str(raw_commercial).strip()
        if rc.lower() in ("true", "false"):
            permissions["allow_commercial"] = ["Sell"] if rc.lower() == "true" else ["None"]
        else:
            permissions["allow_commercial"] = [rc]
    for pk, dst in (
        ("allowNoCredit", "allow_no_credit"),
        ("allowDerivatives", "allow_derivatives"),
        ("allowDifferentLicenses", "allow_different_licenses"),
    ):
        if pk in perm_raw:
            permissions[dst] = bool(perm_raw[pk])

    return {
        "source_key": source_key,
        "source_label": source_label,
        "model_id": model_id,
        "version_id": version_id,
        "model_name": model_name,
        "version_name": version_name,
        "model_type": model_data.get("type") or version_data.get("type") or "",
        "base_model": version_data.get("baseModel") or "",
        "author_name": creator.get("username") or creator.get("name") or "",
        "author_avatar": creator.get("image") or "",
        "author_url": f"{web_base}/user/{creator.get('username')}" if creator.get("username") else "",
        "trained_words": trained_words,
        "tags": [str(t) for t in tags][:30],
        "description": _clean_html(model_data.get("description") or "")[:3000],
        "images": images[:12],
        "stats": stats,
        "published_at": (version_data.get("publishedAt") or version_data.get("createdAt") or "")[:10],
        "model_published_at": (model_data.get("publishedAt") or model_data.get("createdAt") or "")[:10],
        "permissions": permissions,
        "web_url": web_url,
        "model_nsfw": model_nsfw,
        "used_hash_kind": used_hash_kind,  # sha256 或 autov3
    }


def _normalize_arcenciel(
    model_obj: dict[str, Any],
    sha256: str,
    autov3: str,
) -> dict[str, Any]:
    versions = model_obj.get("versions") or []
    chosen = versions[0] if versions else {}
    if versions:
        for idx, v in enumerate(versions):
            if v.get("sha256") and v.get("sha256", "").lower() == (sha256 or "").lower():
                chosen = v
                break
            if autov3 and v.get("sha256webui") and v.get("sha256webui", "").lower() == autov3.lower():
                chosen = v
                break

    images = []
    for im in chosen.get("images") or []:
        fp = im.get("filePath") if isinstance(im, dict) else None
        if fp:
            images.append({
                "url": "https://arcenciel.io/uploads/" + str(fp).lstrip("/"),
                "is_video": False,
                "nsfw": bool(model_obj.get("isNsfw") or model_obj.get("nsfw") or im.get("isNsfw")),
                "nsfw_level": 0,
            })
    for vd in chosen.get("videos") or []:
        fp = vd.get("filePath") if isinstance(vd, dict) else None
        if fp:
            images.append({
                "url": "https://arcenciel.io/uploads/" + str(fp).lstrip("/"),
                "is_video": True,
                "nsfw": bool(model_obj.get("isNsfw") or model_obj.get("nsfw")),
                "nsfw_level": 0,
            })

    tw = chosen.get("triggerWords") or chosen.get("trainedWords") or model_obj.get("triggerWords") or []
    if isinstance(tw, str):
        tw = [x.strip() for x in re.split(r"[,，\n]", tw) if x.strip()]

    mid = model_obj.get("id")
    return {
        "source_key": "arcenciel",
        "source_label": "Arc En Ciel",
        "model_id": mid,
        "version_id": chosen.get("id"),
        "model_name": model_obj.get("name") or "未命名模型",
        "version_name": chosen.get("name") or "",
        "model_type": model_obj.get("type") or "",
        "base_model": chosen.get("baseModel") or model_obj.get("baseModel") or "",
        "author_name": (model_obj.get("creator") or {}).get("username") or model_obj.get("username") or "",
        "author_avatar": "",
        "author_url": "",
        "trained_words": [str(x) for x in tw if str(x).strip()],
        "tags": [],
        "description": _clean_html(chosen.get("description") or model_obj.get("description") or "")[:3000],
        "images": images[:12],
        "stats": {},
        "published_at": (chosen.get("createdAt") or chosen.get("created_at") or "")[:10],
        "web_url": f"https://arcenciel.io/models/{mid}" if mid else "https://arcenciel.io",
        "model_nsfw": bool(model_obj.get("isNsfw") or model_obj.get("nsfw")),
        "used_hash_kind": "sha256" if chosen.get("sha256") else "autov3",
    }


def _cache_file_for(key: str) -> Path:
    safe = re.sub(r"[^a-zA-Z0-9_-]", "", key.lower())[:80] or "unknown"
    return get_cache_dir() / "http" / f"{safe}.json"


def get_cached_online(sha256: str, autov3: str = "") -> dict[str, Any] | None:
    for k in [sha256, autov3]:
        if not k:
            continue
        p = _cache_file_for(k)
        try:
            st = p.stat()
        except OSError:
            continue
        mk = str(p)
        with _ONLINE_CACHE_MEM_LOCK:
            hit = _ONLINE_CACHE_MEM.get(mk)
            if hit and hit[0] == st.st_mtime_ns:
                res = dict(hit[1])
                res["from_cache"] = True
                return res
        try:
            with open(p, "r", encoding="utf-8") as f:
                obj = json.load(f)
            res = obj.get("result")
            if isinstance(res, dict):
                res = dict(res)
                res["from_cache"] = True
                res["cache_age_hours"] = round((time.time() - obj.get("saved_at", time.time())) / 3600.0, 1)
                res["cached_at_str"] = time.strftime(
                    "%Y-%m-%d %H:%M", time.localtime(obj.get("saved_at", time.time()))
                )
                with _ONLINE_CACHE_MEM_LOCK:
                    if len(_ONLINE_CACHE_MEM) > 300:
                        _ONLINE_CACHE_MEM.clear()
                    _ONLINE_CACHE_MEM[mk] = (st.st_mtime_ns, dict(res))
                return res
        except Exception:
            continue
    return None


def _save_online_cache(keys: list[str], result: dict[str, Any]) -> None:
    payload = {"saved_at": time.time(), "result": result}
    for k in set(x for x in keys if x):
        p = _cache_file_for(k)
        try:
            tmp = str(p) + ".tmp"
            with open(tmp, "w", encoding="utf-8") as f:
                json.dump(payload, f, ensure_ascii=False)
            os.replace(tmp, str(p))
            with _ONLINE_CACHE_MEM_LOCK:
                try:
                    mt = os.stat(p).st_mtime_ns
                    r2 = dict(result)
                    r2["from_cache"] = True
                    _ONLINE_CACHE_MEM[str(p)] = (mt, r2)
                except OSError:
                    _ONLINE_CACHE_MEM.pop(str(p), None)
        except Exception:
            pass


def _make_direct_client(cfg: dict[str, Any], timeout_override: float | None = None) -> httpx.Client:
    direct_cfg = dict(cfg)
    direct_cfg["proxyMode"] = "direct"
    return _make_client(direct_cfg, timeout_override)


def _race_sources(
    jobs: list[tuple[str, Any]],
    priority_label: str | None = None,
    priority_wait: float = 1.2,
) -> tuple[Any | None, list[str], bool]:
    """并发执行多个数据源查询任务，返回 (first_card, errors_list, any_404)。

    每个 job 为 (source_name, callable)，callable 返回 (card_or_none, err_or_none, hit_404)。
    - priority_label 对应任务若在 priority_wait 秒内率先出结果，优先采用（避免镜像抢先导致来源漂移）；
    - 若优先任务超时/未命中，立即采用剩余任务里最先返回命中的结果，不再串行干等慢源超时。
    """
    if not jobs:
        return None, [], False

    executor = concurrent.futures.ThreadPoolExecutor(max_workers=len(jobs))
    futs: dict[Any, str] = {}
    try:
        for label, fn in jobs:
            try:
                fut = executor.submit(fn)
                futs[fut] = label
            except Exception:
                pass
        if not futs:
            return None, [], False

        remaining = set(futs.keys())
        errors: list[str] = []
        any_404 = False

        def _consume(fut: Any) -> Any | None:
            nonlocal any_404
            try:
                c, err, h404 = fut.result()
            except Exception as exc:
                c, err, h404 = None, f"查询异常（{type(exc).__name__}）", False
            if h404:
                any_404 = True
            if err and err not in errors:
                errors.append(err)
            return c

        # 1) 优先源短窗口优先
        pri_fut = None
        if priority_label:
            for fut, lbl in futs.items():
                if lbl == priority_label:
                    pri_fut = fut
                    break
        if pri_fut is not None:
            try:
                c = _consume(pri_fut)
                remaining.discard(pri_fut)
                if c is not None:
                    return c, errors, any_404
            except concurrent.futures.TimeoutError:
                # 优先源暂未出结果，进入并发抢跑（不阻塞等待 pri_fut）
                pass

        # 2) 剩余任务并发抢跑，谁先命中用谁
        if remaining:
            for fut in concurrent.futures.as_completed(list(remaining)):
                c = _consume(fut)
                remaining.discard(fut)
                if c is not None:
                    return c, errors, any_404

        return None, errors, any_404
    finally:
        # 不阻塞等待未完成的慢任务线程，连接超时（<=4.5s）会自然结束各后台任务
        executor.shutdown(wait=False, cancel_futures=True)


def _fetch_civitai_by_hash(
    client: httpx.Client,
    api_base: str,
    web_base: str,
    source_key: str,
    source_label: str,
    sha256: str,
    autov3: str,
) -> tuple[dict[str, Any] | None, str | None, bool]:
    """返回 (card, error_or_none, hit_404)。

    404 视为该源未收录（hit_404=True, error=None）；网络/限流/鉴权错误返回具体原因字符串。
    """
    hashes_to_try: list[tuple[str, str]] = []
    if sha256:
        hashes_to_try.append(("sha256", sha256))
    if autov3:
        # CivitAI AutoV3 为 12 位十六进制；兼容外部传入 64 位权重区哈希时自动取前 12 位
        av3_clean = autov3[:12] if len(autov3) > 12 else autov3
        if av3_clean and av3_clean != sha256:
            hashes_to_try.append(("autov3", av3_clean))

    hit_404 = False
    last_err = None
    for kind, h in hashes_to_try:
        try:
            resp = client.get(f"{api_base}/model-versions/by-hash/{h}")
            if resp.status_code == 404:
                hit_404 = True
                continue
            if resp.status_code in (401, 403):
                ct = (resp.headers.get("content-type") or "").lower()
                body_head = resp.text[:2000].lower() if ct else ""
                if resp.status_code == 403 and ("cloudflare" in body_head or "html" in ct and "just a moment" in body_head):
                    last_err = f"{source_label} 被 Cloudflare 防护拦截 (HTTP 403)，可切换代理节点或使用镜像回退"
                    continue
                return None, f"{source_label} 访问被拒绝 (HTTP {resp.status_code})：可能需要登录权限，可在设置中填写 API Key 或更换代理节点", hit_404
            if resp.status_code == 429:
                last_err = f"{source_label} 请求触发限流 (HTTP 429)，请稍后再试"
                break
            if resp.status_code != 200:
                last_err = f"{source_label} 返回 HTTP {resp.status_code}"
                continue
            version_data = resp.json()
            if not isinstance(version_data, dict) or not version_data.get("modelId"):
                continue
            model_data = None
            try:
                mr = client.get(f"{api_base}/models/{version_data['modelId']}")
                if mr.status_code == 200:
                    model_data = mr.json()
            except Exception:
                model_data = None
            card = _normalize_civitai(version_data, model_data, web_base, source_key, source_label, kind)
            return card, None, hit_404
        except httpx.TimeoutException:
            last_err = f"{source_label} 连接超时（请检查代理是否已开启，或让镜像走直连兜底）"
        except httpx.ConnectError:
            last_err = f"{source_label} 无法建立连接（代理端口不可达或当前网络拦截了该域名）"
        except Exception as e:
            last_err = f"{source_label} 请求失败：{type(e).__name__}"
    return None, last_err, hit_404


def _fetch_arcenciel(
    client: httpx.Client, sha256: str, autov3: str
) -> tuple[dict[str, Any] | None, str | None]:
    hashes_to_try = [h for h in (sha256, autov3) if h]
    last_err = None
    for idx, h in enumerate(hashes_to_try):
        try:
            resp = client.get("https://arcenciel.io/api/models/search", params={"search": h})
            if resp.status_code != 200:
                last_err = f"Arc En Ciel 返回 HTTP {resp.status_code}"
                continue
            obj = resp.json()
            arr = obj.get("data") if isinstance(obj, dict) else None
            if isinstance(arr, list) and arr:
                card = _normalize_arcenciel(arr[0], sha256, autov3)
                return card, None
        except Exception as e:
            last_err = f"Arc En Ciel 连接失败：{type(e).__name__}"
            # 若网络异常，直接不再用第二个哈希重试浪费时间
            if not isinstance(e, httpx.HTTPStatusError):
                break
    return None, last_err


def lookup_online(
    sha256: str = "",
    autov3: str = "",
    force: bool = False,
    only_cache: bool = False,
    model_path: str = "",
) -> dict[str, Any]:
    """查询在线资料：手动绑定优先，其次缓存（TTL 内秒回）→ 官方 → 镜像（支持直连兜底）→ Arc En Ciel，离线回退历史缓存。"""
    cfg = load_config()
    sha256 = (sha256 or "").strip().lower()
    autov3 = (autov3 or "").strip().lower()
    if autov3 and len(autov3) > 12:
        autov3 = autov3[:12]

    # 0. 用户手动关联的卡片具有最高优先级（重存/改名/元数据修改后依然准确展示）
    if model_path:
        bound_card = get_bound_card(model_path, sha256)
        if bound_card is not None:
            if not force or only_cache:
                return {"ok": True, "card": bound_card, "from_cache": True, "bound": True}
            # 用户点了刷新：尝试联网拉取该绑定版本的最新数据
            fetched = fetch_civitai_card_by_ref(str(bound_card.get("model_id") or ""), str(bound_card.get("version_id") or ""))
            if fetched.get("ok") and fetched.get("card"):
                new_card = fetched["card"]
                _update_bound_card_entry(model_path, sha256, new_card)
                _save_online_cache([f"ver_{new_card.get('version_id')}", sha256], new_card)
                return {"ok": True, "card": new_card, "from_cache": False, "bound": True}
            return {
                "ok": True,
                "card": bound_card,
                "from_cache": True,
                "stale_cache": True,
                "bound": True,
                "attempts": [fetched.get("error") or "刷新失败"],
            }

    if not force:
        cached = get_cached_online(sha256, autov3)
        if cached:
            ttl_sec = max(1, int(cfg.get("cacheTtlHours", 168) or 168)) * 3600
            # TTL 内缓存直接返回（快速且省请求）；离线模式下直接返回缓存
            if (cached.get("cache_age_hours", 0) * 3600) < ttl_sec or only_cache:
                return {"ok": True, "card": cached, "from_cache": True}
            # 如果已过 TTL 且本次只想读缓存，也返回旧缓存
            if only_cache:
                return {"ok": True, "card": cached, "from_cache": True}

    if only_cache:
        return {
            "ok": False,
            "not_found": True,
            "offline_mode": True,
            "network_error": False,
            "error": "尚未查询过该模型的在线资料，点击「在线查询」可联网获取",
        }

    errors: list[str] = []
    card = None
    any_404 = False
    api_base = str(cfg.get("apiBaseUrl") or "https://civitai.com/api/v1").strip().rstrip("/")
    web_base = str(cfg.get("webBaseUrl") or "https://civitai.com").strip().rstrip("/")
    mirror_api = str(cfg.get("mirrorApiBaseUrl") or "").strip().rstrip("/") if cfg.get("enableMirrorFallback", True) else ""
    mirror_web = str(cfg.get("mirrorWebBaseUrl") or "").strip().rstrip("/") or web_base

    def _job_official():
        with _make_client(cfg) as client:
            return _fetch_civitai_by_hash(client, api_base, web_base, "civitai_official", "CivitAI 官方", sha256, autov3)

    jobs: list[tuple[str, Any]] = [("official", _job_official)]

    def _job_mirror():
        with _make_client(cfg) as client:
            m_card, m_err, m_404 = _fetch_civitai_by_hash(
                client, mirror_api, mirror_web, "civitai_mirror", "CivitAI 镜像", sha256, autov3
            )
        # 若代理下访问镜像网络失败，自动尝试不走代理直连兜底（civitai.red 通常国内可直连）
        if m_card is None and m_err and cfg.get("proxyMode") != "direct":
            with _make_direct_client(cfg) as dclient:
                dc, de, d404 = _fetch_civitai_by_hash(
                    dclient, mirror_api, mirror_web, "civitai_mirror", "CivitAI 镜像(直连)", sha256, autov3
                )
            m_404 = m_404 or d404
            if dc is not None:
                return dc, None, m_404
            if de:
                m_err = f"{m_err}；直连兜底亦失败（{de}）"
        return m_card, m_err, m_404

    if mirror_api and mirror_api != api_base:
        jobs.append(("mirror", _job_mirror))

    card, r_errs, any_404 = _race_sources(jobs, priority_label="official", priority_wait=1.2)
    errors.extend(r_errs)

    # 若官方与镜像都没拿到卡片，再尝试 Arc En Ciel 备用源
    if card is None and cfg.get("enableArcEnCiel", True):
        with _make_client(cfg) as client:
            card, err = _fetch_arcenciel(client, sha256, autov3)
            if err:
                errors.append(err)

    if card is not None:
        _save_online_cache([sha256, autov3, f"ver_{card.get('version_id')}"], card)
        return {"ok": True, "card": card, "from_cache": False, "network_error": False, "attempts": errors}

    # 网络全部失败或未找到时，若存在旧缓存则回退展示旧缓存（离线可用承诺）
    stale = get_cached_online(sha256, autov3)
    if stale is not None:
        return {"ok": True, "card": stale, "from_cache": True, "stale_cache": True, "attempts": errors}

    if not sha256 and not autov3:
        return {"ok": False, "not_found": False, "network_error": False, "error": "尚未获取文件哈希，无法执行哈希查询", "attempts": errors}
    if errors and not any_404:
        # 全部失败源于网络/鉴权/限流，没有任何数据源明确回复 404
        return {
            "ok": False,
            "not_found": False,
            "network_error": True,
            "error": "未能连上在线数据源（网络、代理或接口防护问题），并非模型未被收录。请检查代理设置后重试，或使用下方「按名称搜索 / 粘贴链接」。",
            "attempts": errors,
        }
    if errors and any_404:
        return {
            "ok": False,
            "not_found": True,
            "network_error": False,
            "error": "未收录当前文件哈希（部分源连接异常）",
            "attempts": errors,
        }
    return {
        "ok": False,
        "not_found": True,
        "network_error": False,
        "error": "未收录当前文件哈希",
        "attempts": [],
    }


_CIVITAI_SEM = threading.BoundedSemaphore(3)
_ONLINE_CACHE_MEM: dict[str, tuple[int, dict[str, Any]]] = {}
_ONLINE_CACHE_MEM_LOCK = threading.RLock()


def _get_civitai_json(
    cfg: dict[str, Any],
    endpoint: str,
    params: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, str], list[str], bool]:
    """带全局限流（最多 3 组并发竞速出站）的 CivitAI JSON 请求包装，防止大批量模型同时打满网络。"""
    with _CIVITAI_SEM:
        return _get_civitai_json_inner(cfg, endpoint, params)


def _get_civitai_json_inner(
    cfg: dict[str, Any],
    endpoint: str,
    params: dict[str, Any] | None = None,
) -> tuple[dict[str, Any] | None, dict[str, str], list[str], bool]:
    """按「官方 → 镜像（代理失败时直连兜底）」顺序请求 CivitAI 兼容 API 并解析 JSON。

    返回 (data_or_none, source_meta, errors_list, any_404)。
    source_meta 含 api_base / web_base / source_key / source_label，供归一化卡片使用对应站点链接。
    """
    api_base = str(cfg.get("apiBaseUrl") or "https://civitai.com/api/v1").strip().rstrip("/")
    web_base = str(cfg.get("webBaseUrl") or "https://civitai.com").strip().rstrip("/")
    mirror_api = str(cfg.get("mirrorApiBaseUrl") or "").strip().rstrip("/") if cfg.get("enableMirrorFallback", True) else ""
    mirror_web = str(cfg.get("mirrorWebBaseUrl") or "").strip().rstrip("/") or web_base

    errors: list[str] = []
    any_404 = False

    official_meta = {"api_base": api_base, "web_base": web_base, "source_key": "civitai_official", "source_label": "CivitAI 官方"}
    mirror_meta = {"api_base": mirror_api, "web_base": mirror_web, "source_key": "civitai_mirror", "source_label": "CivitAI 镜像"}

    def _do_get(base: str, use_direct: bool) -> tuple[Any | None, str | None, bool]:
        cm = _make_direct_client if use_direct else _make_client
        try:
            with cm(cfg) as client:
                resp = client.get(f"{base}{endpoint}", params=params)
            if resp.status_code == 200:
                obj = resp.json()
                if isinstance(obj, dict):
                    return obj, None, False
                return None, f"{base} 返回了非 JSON 数据", False
            if resp.status_code == 404:
                return None, None, True
            return None, f"{base} 返回 HTTP {resp.status_code}", False
        except httpx.TimeoutException:
            return None, f"{base} 连接超时", False
        except Exception as e:
            return None, f"{base} 连接失败（{type(e).__name__}）", False

    # 包装成 _race_sources 需要的 (card, err, hit404)，第一个位置携带 (data, meta) 元组以便精确识别命中来源
    def _job_official():
        obj, err, h404 = _do_get(api_base, False)
        return ((obj, official_meta) if obj is not None else None), err, h404

    jobs: list[tuple[str, Any]] = [("official", _job_official)]

    if mirror_api and mirror_api != api_base:
        def _job_mirror():
            obj, err, h404 = _do_get(mirror_api, False)
            if obj is not None:
                return (obj, mirror_meta), None, h404
            # 只有网络类错误才尝试直连兜底（避免 404 被重复请求）
            is_net = bool(err) and ("连接" in err or "超时" in err)
            if h404:
                return None, err, True
            if not is_net:
                return None, err, False
            if cfg.get("proxyMode") != "direct":
                obj_d, err_d, h404_d = _do_get(mirror_api, True)
                if obj_d is not None:
                    direct_meta = dict(mirror_meta)
                    direct_meta["source_label"] = "CivitAI 镜像(直连)"
                    return (obj_d, direct_meta), None, False
                combined = f"{err}；镜像直连亦失败（{err_d}）" if err_d else err
                return None, combined, h404 or h404_d
            return None, err, False

        jobs.append(("mirror", _job_mirror))

    winner, errors, any_404 = _race_sources(jobs, priority_label="official", priority_wait=1.2)
    if winner is not None:
        data, meta = winner
        return data, meta, errors, any_404
    return None, official_meta, errors, any_404


def search_civitai_models(query: str, limit: int = 12) -> dict[str, Any]:
    """按关键词在 CivitAI 搜索模型（自动走镜像回退），返回精简候选列表供用户点选关联。"""
    q = (query or "").strip()
    if not q:
        return {"ok": False, "items": [], "error": "请输入要搜索的模型名称或关键词"}
    cfg = load_config()
    limit = max(1, min(30, int(limit or 12)))
    # nsfw=true 让支持 NSFW 的 LoRA 也能搜到，前端按设置做模糊保护展示
    data, meta, errors, _ = _get_civitai_json(cfg, "/models", params={"query": q, "limit": limit, "nsfw": "true"})
    if not data:
        msg = "；".join(errors) if errors else "搜索请求未成功，请检查网络或代理设置"
        return {"ok": False, "items": [], "error": msg}

    out: list[dict[str, Any]] = []
    for m in data.get("items") or []:
        if not isinstance(m, dict) or not m.get("id"):
            continue
        versions = m.get("modelVersions") or []
        v0 = versions[0] if versions else {}
        images = v0.get("images") or []
        thumb = ""
        is_video = False
        thumb_nsfw = bool(m.get("nsfw"))
        for im in images:
            if not isinstance(im, dict) or not im.get("url"):
                continue
            u = str(im["url"])
            low = u.split("?")[0].lower()
            vid_flag = low.endswith((".mp4", ".webm", ".mov")) or im.get("type") == "video"
            if not thumb or (not vid_flag and is_video):
                thumb = u
                is_video = vid_flag
            if im.get("nsfw") or int(im.get("nsfwLevel") or 0) >= 4:
                thumb_nsfw = True
            if not vid_flag:
                break
        tw = v0.get("trainedWords") or []
        stats_m = m.get("stats") or {}
        stats_v = v0.get("stats") or {}
        vid_id = v0.get("id")
        mid = m.get("id")
        web_base = meta["web_base"]
        out.append({
            "model_id": mid,
            "version_id": vid_id,
            "model_name": m.get("name") or f"模型 {mid}",
            "version_name": v0.get("name") or "",
            "model_type": m.get("type") or "",
            "base_model": v0.get("baseModel") or "",
            "author_name": (m.get("creator") or {}).get("username") or "",
            "trained_words": [str(x) for x in tw if str(x).strip()][:8],
            "tags": [str(x) for x in (m.get("tags") or [])][:6],
            "thumb_url": thumb,
            "is_video": is_video,
            "nsfw": thumb_nsfw,
            "download_count": stats_m.get("downloadCount") if stats_m.get("downloadCount") is not None else stats_v.get("downloadCount"),
            "version_count": len(versions),
            "web_url": f"{web_base}/models/{mid}?modelVersionId={vid_id}" if vid_id else f"{web_base}/models/{mid}",
        })
    return {"ok": True, "items": out, "query": q, "source_label": meta["source_label"], "attempts": errors}


def fetch_civitai_card_by_ref(ref: str, version_id: str = "") -> dict[str, Any]:
    """根据 CivitAI 链接（含 ?modelVersionId= 或 /model-versions/）或纯数字 ID 拉取完整归一化卡片。"""
    raw = (ref or "").strip()
    vid = str(version_id or "").strip()
    model_id = ""

    if raw:
        m_ver_url = re.search(r"/model-versions/(\d+)", raw)
        m_model_url = re.search(r"/models/(\d+)", raw)
        m_q_vid = re.search(r"[?&]modelVersionId=(\d+)", raw)
        if m_q_vid:
            vid = m_q_vid.group(1)
        elif m_ver_url:
            vid = m_ver_url.group(1)
        if m_model_url:
            model_id = m_model_url.group(1)
        elif re.fullmatch(r"\d{1,12}", raw):
            model_id = raw
    elif not vid:
        return {"ok": False, "error": "请提供 CivitAI 模型链接或模型 ID"}

    if not model_id and not vid:
        return {"ok": False, "error": "未能从输入中识别模型 ID。请粘贴如 https://civitai.com/models/122359 或带 ?modelVersionId= 的链接，或直接输入数字 ID。"}

    cfg = load_config()
    m_data: dict[str, Any] | None = None
    v_data: dict[str, Any] | None = None
    meta: dict[str, str] | None = None
    last_errs: list[str] = []

    # 优先通过模型详情一次拿到完整 modelVersions 列表
    if model_id:
        m_obj, m_meta, errs, _ = _get_civitai_json(cfg, f"/models/{model_id}")
        last_errs.extend(errs)
        if m_obj and m_obj.get("id"):
            m_data = m_obj
            meta = m_meta
            versions = m_data.get("modelVersions") or []
            if vid:
                for v in versions:
                    if str(v.get("id")) == str(vid):
                        v_data = v
                        break
            elif versions:
                v_data = versions[0]

    # 若指定了 version_id 但未在列表中命中（或未给 model_id 只给了版本号），直接查 version 接口
    if v_data is None and vid:
        v_obj, v_meta, errs, _ = _get_civitai_json(cfg, f"/model-versions/{vid}")
        last_errs.extend(errs)
        if v_obj and v_obj.get("id"):
            v_data = v_obj
            if meta is None:
                meta = v_meta
            mid_from_v = str(v_data.get("modelId") or model_id or "")
            if mid_from_v and m_data is None:
                m_obj2, m_meta2, _, _ = _get_civitai_json(cfg, f"/models/{mid_from_v}")
                if m_obj2:
                    m_data = m_obj2
                    if meta is None:
                        meta = m_meta2

    if v_data is None:
        err_txt = "；".join(last_errs[-2:]) if last_errs else "接口未返回该模型数据"
        return {"ok": False, "error": f"获取模型详情失败：{err_txt}"}

    if m_data is None:
        mid_fallback = str(v_data.get("modelId") or model_id or "")
        if mid_fallback:
            m_obj3, _, _, _ = _get_civitai_json(cfg, f"/models/{mid_fallback}")
            if m_obj3:
                m_data = m_obj3

    meta = meta or {"web_base": "https://civitai.com", "source_key": "civitai_official", "source_label": "CivitAI"}
    card = _normalize_civitai(v_data, m_data, meta["web_base"], meta["source_key"], meta["source_label"], "manual")
    if card.get("version_id"):
        _save_online_cache([f"ver_{card['version_id']}"], card)
    return {"ok": True, "card": card}


_BINDINGS_LOCK = threading.RLock()


def _bindings_path() -> Path:
    return get_data_dir() / "bindings.json"


def _load_bindings() -> dict[str, Any]:
    p = _bindings_path()
    if not p.exists():
        return {}
    try:
        obj = json.loads(p.read_text(encoding="utf-8"))
        return obj if isinstance(obj, dict) else {}
    except Exception:
        return {}


def _save_bindings(b: dict[str, Any]) -> None:
    p = _bindings_path()
    tmp = str(p) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(b, f, ensure_ascii=False, indent=2)
    os.replace(tmp, str(p))


def _path_bind_key(model_path: str) -> str:
    return "p:" + os.path.normcase(os.path.abspath(os.path.expanduser(model_path))).lower()


def _update_bound_card_entry(model_path: str, sha256: str, new_card: dict[str, Any]) -> None:
    with _BINDINGS_LOCK:
        b = _load_bindings()
        keys_to_update = []
        if model_path:
            pk = _path_bind_key(model_path)
            if pk in b:
                keys_to_update.append(pk)
        if sha256:
            sk = "s:" + sha256.lower()
            if sk in b:
                keys_to_update.append(sk)
        for k in keys_to_update:
            b[k]["card"] = new_card
            b[k]["model_id"] = new_card.get("model_id")
            b[k]["version_id"] = new_card.get("version_id")
        if keys_to_update:
            _save_bindings(b)


def get_bound_card(model_path: str, sha256: str = "") -> dict[str, Any] | None:
    with _BINDINGS_LOCK:
        b = _load_bindings()
    entry = None
    if model_path:
        entry = b.get(_path_bind_key(model_path))
    if not entry and sha256:
        entry = b.get("s:" + sha256.lower())
    if isinstance(entry, dict) and isinstance(entry.get("card"), dict):
        c = dict(entry["card"])
        c["_manual_bound"] = True
        return c
    return None


def bind_model_to_card(
    model_path: str = "",
    model_id: Any = None,
    version_id: Any = None,
    ref: str = "",
    sha256: str = "",
) -> dict[str, Any]:
    ref_str = (ref or "").strip() or (str(model_id) if model_id else "")
    res = fetch_civitai_card_by_ref(ref_str, version_id=str(version_id or ""))
    if not res.get("ok") or not res.get("card"):
        return res

    card = res["card"]
    entry = {
        "model_id": card.get("model_id"),
        "version_id": card.get("version_id"),
        "bound_at": time.time(),
        "card": card,
    }
    with _BINDINGS_LOCK:
        b = _load_bindings()
        if model_path:
            b[_path_bind_key(model_path)] = entry
        if sha256:
            b["s:" + sha256.lower()] = entry
        _save_bindings(b)

    # 仅按版本号缓存手动关联卡片；不要把 sha256 哈希缓存写入手动关联结果，否则解除关联后仍会命中该哈希缓存
    _save_online_cache([f"ver_{card.get('version_id')}"], card)
    return {"ok": True, "card": card}


def unbind_model_card(model_path: str, sha256: str = "") -> dict[str, Any]:
    removed_version_id = None
    with _BINDINGS_LOCK:
        b = _load_bindings()
        changed = False
        for k in ([_path_bind_key(model_path)] if model_path else []) + (["s:" + sha256.lower()] if sha256 else []):
            if k in b:
                ent = b.get(k) or {}
                if isinstance(ent, dict):
                    removed_version_id = removed_version_id or (ent.get("version_id") or (ent.get("card") or {}).get("version_id"))
                del b[k]
                changed = True
        if changed:
            _save_bindings(b)
    # 若旧缓存里恰好残留了这张手动绑定卡片的 sha256 缓存，一并清除，确保恢复真实哈希匹配结果
    if sha256 and removed_version_id is not None:
        cached = get_cached_online(sha256, "")
        if cached and str(cached.get("version_id")) == str(removed_version_id):
            cf = _cache_file_for(sha256)
            if cf.exists():
                try:
                    cf.unlink()
                except OSError:
                    pass
    return {"ok": True}


def lookup_generic_hash(hash_value: str) -> dict[str, Any]:
    """查询任意哈希（SHA-256 / AutoV2 / AutoV3）对应的模型信息，走官方→镜像自动回退。"""
    h = (hash_value or "").strip().lower().replace("0x", "")
    if len(h) < 6:
        raise ValueError("哈希字符串太短（AutoV2 为 10 位、AutoV3 为 12 位、SHA-256 为 64 位）")
    cfg = load_config()
    v, meta, errs, any_404 = _get_civitai_json(cfg, f"/model-versions/by-hash/{h}")
    if not v or not isinstance(v, dict):
        if errs and not any_404:
            return {"ok": False, "network_error": True, "error": "哈希反查连接失败：" + "；".join(errs[-2:])}
        return {"ok": False, "not_found": True, "error": "CivitAI 未收录该哈希（可能是本地融合底模、重存文件或未公开模型）"}
    mid = v.get("modelId")
    m_obj = None
    if mid:
        m_obj, _, _, _ = _get_civitai_json(cfg, f"/models/{mid}")
    web_base = meta.get("web_base") or "https://civitai.com"
    url = f"{web_base}/models/{mid}?modelVersionId={v.get('id')}" if mid else ""
    card = _normalize_civitai(v, m_obj, web_base, meta.get("source_key", "civitai_official"), meta.get("source_label", "CivitAI"), "hash_lookup") if mid else None
    return {
        "ok": True,
        "info": {
            "model_id": mid,
            "version_id": v.get("id"),
            "model_name": (v.get("model") or {}).get("name") or (m_obj or {}).get("name") or v.get("name") or "",
            "version_name": v.get("name") or "",
            "base_model": v.get("baseModel") or "",
            "web_url": url,
            "card": card,
        },
    }


def test_connection(cfg_override: dict[str, Any] | None = None) -> dict[str, Any]:
    """测试 CivitAI 在线连接：官方与镜像并发分项检测，支持传入未保存的设置草稿预测试。"""
    cfg = load_config()
    if cfg_override:
        cfg.update(cfg_override)
    sys_proxy = get_system_proxy_info()
    proxy_url, _ = _get_proxy_arg(cfg)
    target = str(cfg.get("apiBaseUrl") or "https://civitai.com/api/v1").strip().rstrip("/")
    timeout_ms = min(float(cfg.get("timeoutSec", 10) or 10), 15)

    def _probe_one(label: str, base_url: str, use_direct: bool = False) -> dict[str, Any]:
        t0 = time.time()
        try:
            cm = _make_direct_client if use_direct else _make_client
            with cm(cfg, timeout_override=timeout_ms) as client:
                r = client.get(f"{base_url}/models", params={"limit": 1})
                if 500 <= r.status_code < 600:
                    # 网关偶发 502/503 抖动，原地快速重试一次再判定
                    time.sleep(0.3)
                    r = client.get(f"{base_url}/models", params={"limit": 1})
            dt = int((time.time() - t0) * 1000)
            if r.status_code == 200:
                ok, detail = True, f"连接正常（{dt} ms）"
            elif r.status_code in (401, 403):
                ok, detail = False, f"HTTP {r.status_code}（可能是 API Key 无效、权限受限或防护拦截）"
            else:
                ok, detail = False, f"HTTP {r.status_code}（服务器已响应，但接口状态异常）"
        except Exception as e:
            dt = int((time.time() - t0) * 1000)
            ok, detail = False, f"连接失败 / 超时（{type(e).__name__}，{dt} ms）"
        return {"label": label, "ok": ok, "latency_ms": dt, "detail": detail}

    tasks = [("CivitAI 官方 API", lambda: _probe_one("CivitAI 官方 API", target))]
    mirror_api = str(cfg.get("mirrorApiBaseUrl") or "").strip().rstrip("/") if cfg.get("enableMirrorFallback", True) else ""
    if mirror_api and mirror_api != target:
        tasks.append(("mirror_proxy", lambda: _probe_one("镜像回退源（当前代理方式）", mirror_api)))
        if cfg.get("proxyMode") != "direct":
            tasks.append(("mirror_direct", lambda: _probe_one("镜像回退源（直连兜底）", mirror_api, use_direct=True)))

    results: dict[str, dict[str, Any]] = {}
    with concurrent.futures.ThreadPoolExecutor(max_workers=len(tasks)) as ex:
        futs = {key: ex.submit(fn) for key, fn in tasks}
        for key, fut in futs.items():
            try:
                results[key] = fut.result(timeout=timeout_ms + 5)
            except Exception as e:
                results[key] = {"label": key, "ok": False, "latency_ms": 0, "detail": f"测试异常：{type(e).__name__}"}

    checks = [results["CivitAI 官方 API"]]
    if "mirror_proxy" in results:
        mp = results["mirror_proxy"]
        checks.append(mp)
        # 当前代理下镜像不可用时才展示直连兜底结果，避免信息过载
        if not mp["ok"] and "mirror_direct" in results:
            checks.append(results["mirror_direct"])

    official_ok = bool(checks[0]["ok"])
    mirror_ok = any(c["ok"] for c in checks[1:])
    overall_ok = official_ok or mirror_ok
    ok_items = [c for c in checks if c["ok"]]
    overall_ms = min((c["latency_ms"] for c in ok_items), default=0)

    if official_ok:
        msg = f"连接正常！官方 API 与镜像链路状态如下（最快可用源 {overall_ms} ms）："
    elif mirror_ok:
        msg = "官方 API 暂不可达，但镜像回退源可用——应用已可正常联网获取资料！"
    else:
        msg = "官方 API 与镜像回退源均未能连通，请检查代理端口或网络连接。"

    if sys_proxy["has_pac_only"] and cfg.get("proxyMode") == "system":
        msg += " （提示：系统仅配置了 PAC 自动脚本，可改用「自定义代理」直接填写本地代理端口）"

    return {
        "ok": overall_ok,
        "official_ok": official_ok,
        "latency_ms": overall_ms,
        "message": msg,
        "checks": checks,
        "proxy_used": proxy_url or ("直连 / 系统代理" if cfg.get("proxyMode") == "system" else "直连"),
        "system_proxy_info": sys_proxy,
    }


def _configured_image_origin_ports() -> set[tuple[str, int]]:
    """用户在设置中显式配置的图床/API 地址的 (hostname, 端口) 白名单，允许本地自部署图床同源端口。"""
    allowed: set[tuple[str, int]] = set()
    try:
        cfg = load_config() or {}
    except Exception:
        return allowed
    for key in ("webBaseUrl", "mirrorWebBaseUrl", "apiBaseUrl", "mirrorApiBaseUrl"):
        val = str(cfg.get(key) or "").strip()
        if not val:
            continue
        try:
            u = urllib.parse.urlsplit(val if "://" in val else f"http://{val}")
            h = (u.hostname or "").strip().lower()
            if h:
                allowed.add((h, u.port or (443 if u.scheme == "https" else 80)))
        except Exception:
            continue
    return allowed


def _check_image_target_url(url: str) -> None:
    """封面 URL 安全校验：仅允许 http/https，拒绝内嵌凭据与内网/回环/链路本地 IP（显式配置的图床同源端口除外）。"""
    if not isinstance(url, str) or not url.lower().startswith(("http://", "https://")):
        raise ValueError("非法的图片地址")
    try:
        parsed = urllib.parse.urlsplit(url)
        host = (parsed.hostname or "").strip().lower()
        port = parsed.port or (443 if parsed.scheme.lower() == "https" else 80)
    except Exception as exc:
        raise ValueError("图片地址解析失败") from exc
    if not host:
        raise ValueError("图片地址缺少主机名")
    if "@" in (parsed.netloc or ""):
        raise ValueError("图片地址不允许包含内嵌用户名密码")
    if host.endswith((".local", ".internal", ".lan")) or host == "localhost":
        raise ValueError("不允许通过图片代理访问本机内部主机名")
    bare_ip = host.strip("[]")
    try:
        ip_obj = ipaddress.ip_address(bare_ip)
    except ValueError:
        ip_obj = None
    if ip_obj is not None:
        non_public = (
            ip_obj.is_private or ip_obj.is_loopback or ip_obj.is_link_local
            or ip_obj.is_unspecified or ip_obj.is_reserved or ip_obj.is_multicast
        )
        if non_public and (bare_ip, port) not in _configured_image_origin_ports():
            raise ValueError("图片代理不允许访问未配置的内网或回环 IP 地址")


def _cdn_variant_url(url: str, max_side: int) -> str:
    """缩略图场景优先请求 CivitAI CDN 标准 width=450 预缩略图，避免把数 MB 的 original=true 原图拉下来再缩小。"""
    if max_side > 0 and max_side <= 480 and "image.civitai.com" in url and "/original=true/" in url:
        return url.replace("/original=true/", "/width=450/")
    return url


def _fetch_image_raw(maker, url: str) -> bytes:
    with maker() as client:
        # 不把 CivitAI API Key 发给图床 CDN
        client.headers.pop("authorization", None)
        client.headers.pop("Authorization", None)
        resp = client.get(
            url,
            headers={
                "Accept": "image/avif,image/webp,image/png,image/jpeg,*/*",
                "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
            },
        )
        resp.raise_for_status()
        final_url_obj = getattr(resp, "url", None)
        if final_url_obj is not None:
            _check_image_target_url(str(final_url_obj))
        data = resp.content or b""
        if len(data) < 32:
            raise ValueError("图片响应为空或过小")
        # 校验确实是可解码的图片，避免把代理错误页 HTML/JSON 缓存成 .jpg
        with Image.open(io.BytesIO(data)) as im:
            im.verify()
        return data


_IMG_CACHE_LOCKS: dict[str, threading.Lock] = {}
_IMG_CACHE_LOCKS_GUARD = threading.Lock()


def _get_image_cache_lock(key_hash: str) -> threading.Lock:
    """按图片缓存键返回进程内互斥锁，防止并发请求同一封面时竞争同一临时文件或重复下载。"""
    with _IMG_CACHE_LOCKS_GUARD:
        lock = _IMG_CACHE_LOCKS.get(key_hash)
        if lock is None:
            lock = threading.Lock()
            _IMG_CACHE_LOCKS[key_hash] = lock
            if len(_IMG_CACHE_LOCKS) > 4096:
                stale = [k for k, lk in list(_IMG_CACHE_LOCKS.items())[:1024] if not lk.locked()]
                for k in stale:
                    _IMG_CACHE_LOCKS.pop(k, None)
        return lock


def get_online_image_bytes(url: str, max_side: int = 0) -> tuple[bytes, str]:
    """获取在线封面图片：本地缓存优先；未缓存时走「当前代理 → 直连兜底」多路下载，缩略图优先拉 CDN 小图并校验图片完整性。"""
    _check_image_target_url(url)

    cfg = load_config()
    low = url.split("?")[0].lower()
    if low.endswith((".mp4", ".webm", ".mov")):
        raise ValueError("视频地址请直接播放，不走图片缓存接口")

    fetch_url = _cdn_variant_url(url, max_side)
    cache_dir = get_cache_dir() / "images"
    cache_dir.mkdir(parents=True, exist_ok=True)
    key_hash = hashlib.md5(fetch_url.encode("utf-8")).hexdigest()

    def _find_cached() -> Path | None:
        for p in cache_dir.glob(f"{key_hash}.*"):
            if p.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif"):
                return p
        return None

    def _read_cached(p: Path) -> tuple[bytes, str]:
        from .local_files import get_local_image_bytes
        if max_side > 0 and p.suffix.lower() != ".gif":
            return get_local_image_bytes(str(p), max_side=max_side)
        ext = p.suffix.lower()
        mime = {".png": "image/png", ".webp": "image/webp", ".gif": "image/gif"}.get(ext, "image/jpeg")
        return p.read_bytes(), mime

    def _try_cached() -> tuple[bytes, str] | None:
        cached_file = _find_cached()
        if cached_file is None:
            return None
        try:
            return _read_cached(cached_file)
        except Exception:
            try:
                cached_file.unlink()
            except OSError:
                pass
            return None

    cached_hit = _try_cached()
    if cached_hit is not None:
        return cached_hit

    with _get_image_cache_lock(key_hash):
        # 锁内二次检查：并发请求中第一个线程下载完成后，其余等待线程直接读缓存
        cached_hit = _try_cached()
        if cached_hit is not None:
            return cached_hit

        makers = []
        if cfg.get("proxyMode") != "direct":
            makers.append(("当前代理", lambda: _make_client(cfg, timeout_override=10.0)))
            makers.append(("直连兜底", lambda: _make_direct_client(cfg, timeout_override=10.0)))
        else:
            makers.append(("直连", lambda: _make_direct_client(cfg, timeout_override=10.0)))
            makers.append(("直连重试", lambda: _make_direct_client(cfg, timeout_override=10.0)))

        last_err: Exception | None = None
        raw_bytes: bytes | None = None
        for label, maker in makers:
            try:
                raw_bytes = _fetch_image_raw(maker, fetch_url)
                break
            except Exception as e:
                last_err = e
                continue

        if raw_bytes is None:
            raise RuntimeError(f"封面图片暂时无法下载（已尝试代理与直连兜底）：{type(last_err).__name__ if last_err else '未知错误'}")

        content_type_ext = ".jpg"
        try:
            with Image.open(io.BytesIO(raw_bytes)) as im:
                fmt = (im.format or "").upper()
            content_type_ext = {"PNG": ".png", "WEBP": ".webp", "GIF": ".gif", "JPEG": ".jpg"}.get(fmt, ".jpg")
        except Exception:
            pass
        final_path = cache_dir / f"{key_hash}{content_type_ext}"
        tmp_path = cache_dir / f"{key_hash}.{os.getpid()}.{threading.get_ident()}.{time.time_ns()}.download.tmp"
        try:
            tmp_path.write_bytes(raw_bytes)
            os.replace(str(tmp_path), str(final_path))
        finally:
            if tmp_path.exists():
                try:
                    tmp_path.unlink()
                except OSError:
                    pass

        return _read_cached(final_path)


def download_cover_to_model(model_path: str, image_url: str) -> dict[str, Any]:
    """把在线封面下载保存到模型同目录（不覆盖已有同名文件）。"""
    if image_url.split("?")[0].lower().endswith((".mp4", ".webm", ".mov")):
        raise ValueError("该封面是视频文件，请保存静态图片封面")

    # 先通过缓存函数拿到原图字节
    raw_bytes, _ = get_online_image_bytes(image_url, max_side=0)
    with Image.open(io.BytesIO(raw_bytes)) as im:
        if im.mode in ("RGBA", "LA") or (im.mode == "P" and "transparency" in im.info):
            bg = Image.new("RGB", im.size, (255, 255, 255))
            rgba = im.convert("RGBA")
            bg.paste(rgba, mask=rgba.getchannel("A"))
            im_out = bg
        else:
            im_out = im.convert("RGB")
        buf = io.BytesIO()
        im_out.save(buf, format="PNG")

    stem, _ = os.path.splitext(model_path)
    target = stem + ".png"
    counter = 1
    while os.path.exists(target):
        target = f"{stem}_cover{counter}.png"
        counter += 1
    with open(target, "wb") as f:
        f.write(buf.getvalue())

    from .local_files import find_companion_image

    return {"ok": True, "saved_path": target, "image_path": find_companion_image(model_path) or target}
