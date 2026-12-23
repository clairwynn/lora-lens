"""纯标准库 GGUF 头部元数据与张量信息读取（只读头部，不加载权重，不执行代码）。"""

from __future__ import annotations

import struct
from typing import Any

GGML_TYPES = {
    0: "F32", 1: "F16", 2: "Q4_0", 3: "Q4_1", 6: "Q5_0", 7: "Q5_1", 8: "Q8_0", 9: "Q8_1",
    10: "Q2_K", 11: "Q3_K", 12: "Q4_K", 13: "Q5_K", 14: "Q6_K", 15: "Q8_K",
    16: "IQ2XXS", 17: "IQ2XS", 18: "IQ3XXS", 19: "IQ1S", 20: "IQ4NL", 21: "IQ3S",
    22: "IQ2S", 23: "IQ4XS", 24: "I8", 25: "I16", 26: "I32", 27: "I64", 28: "F64",
    29: "IQ1M", 30: "BF16",
}

MAX_KV_COUNT = 100000
MAX_TENSOR_COUNT = 2000000
MAX_STRING_LEN = 32 * 1024 * 1024


class _Reader:
    def __init__(self, f):
        self.f = f

    def read(self, n: int) -> bytes:
        b = self.f.read(n)
        if len(b) != n:
            raise ValueError("GGUF 头部不完整（文件可能已截断）")
        return b

    def unpack(self, fmt: str):
        size = struct.calcsize(fmt)
        return struct.unpack(fmt, self.read(size))[0]

    def string(self) -> str:
        n = self.unpack("<Q")
        if n > MAX_STRING_LEN:
            raise ValueError(f"GGUF 字符串长度异常: {n}")
        return self.read(n).decode("utf-8", errors="replace")

    def value(self, vtype: int, preview_limit: int = 60) -> Any:
        if vtype == 0:
            return self.unpack("<B")
        if vtype == 1:
            return self.unpack("<b")
        if vtype == 2:
            return self.unpack("<H")
        if vtype == 3:
            return self.unpack("<h")
        if vtype == 4:
            return self.unpack("<I")
        if vtype == 5:
            return self.unpack("<i")
        if vtype == 6:
            return self.unpack("<f")
        if vtype == 7:
            return bool(self.unpack("<B"))
        if vtype == 8:
            return self.string()
        if vtype == 9:
            elem_type = self.unpack("<I")
            count = self.unpack("<Q")
            if count > 10_000_000:
                raise ValueError(f"GGUF 数组元素过多: {count}")
            # 读取所有元素以正确推进文件指针，但展示时只保留前 preview_limit 个避免载荷过大
            items = []
            for i in range(count):
                v = self.value(elem_type, preview_limit=preview_limit)
                if i < preview_limit:
                    items.append(v)
            if count > preview_limit:
                return {
                    "__truncated_array__": True,
                    "total": count,
                    "preview": items,
                    "note": f"共 {count} 项，仅展示前 {preview_limit} 项",
                }
            return items
        if vtype == 10:
            return self.unpack("<Q")
        if vtype == 11:
            return self.unpack("<q")
        if vtype == 12:
            return self.unpack("<d")
        raise ValueError(f"未知的 GGUF 元数据类型编号: {vtype}")


def read_gguf(path: str) -> dict[str, Any]:
    """读取 GGUF 元数据 KV 与张量信息（头部解析）。"""
    import os

    file_size = os.path.getsize(path)
    with open(path, "rb") as f:
        r = _Reader(f)
        magic = r.read(4)
        if magic != b"GGUF":
            raise ValueError("不是有效的 GGUF 文件（Magic 不匹配）")
        version = r.unpack("<I")
        if version not in (1, 2, 3):
            raise ValueError(f"不支持的 GGUF 版本: {version}")
        tensor_count = r.unpack("<Q")
        kv_count = r.unpack("<Q")
        if kv_count > MAX_KV_COUNT or tensor_count > MAX_TENSOR_COUNT:
            raise ValueError("GGUF 头部声明的张量或元数据数量异常")

        metadata: dict[str, Any] = {}
        for _ in range(kv_count):
            key = r.string()
            vtype = r.unpack("<I")
            metadata[key] = r.value(vtype)

        # 只保留前 2000 个张量概要展示（一般 GGUF 模型几百个张量，全部足够）
        sample_limit = 2000
        tensor_samples = []
        dtype_counts: dict[str, int] = {}
        for i in range(tensor_count):
            name = r.string()
            n_dims = r.unpack("<I")
            if n_dims > 8:
                raise ValueError(f"GGUF 张量维度数异常: {n_dims}")
            dims = [r.unpack("<Q") for _ in range(n_dims)]
            ttype = r.unpack("<I")
            _offset = r.unpack("<Q")
            type_name = GGML_TYPES.get(ttype, f"TYPE_{ttype}")
            dtype_counts[type_name] = dtype_counts.get(type_name, 0) + 1
            if i < sample_limit:
                tensor_samples.append({"name": name, "shape": dims, "dtype": type_name})

    return {
        "format": "gguf",
        "gguf_version": version,
        "file_size": file_size,
        "tensor_count": tensor_count,
        "metadata": metadata,
        "tensor_count_actual": tensor_count,
        "dtype_counts": dtype_counts,
        "tensor_samples": tensor_samples,
    }
