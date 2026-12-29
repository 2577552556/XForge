"""Real local/SSH machine telemetry prober and model weight metadata inspector.

Zero fabricated metrics: every returned field comes directly from executing read-only
commands against the target machine or parsing real config/safetensors files on disk.
"""
from __future__ import annotations

import base64
import json
import os
import re
import shlex
import signal
import subprocess
import time
from pathlib import Path
from typing import Any


def build_ssh_command(
    machine: dict[str, Any],
    remote_cmd: str,
    *,
    disable_stdin: bool = False,
) -> tuple[list[str], dict[str, str], str]:
    """Build SSH/local subprocess argv + env with ControlMaster multiplexing to avoid MaxStartups drops.

    Keep `disable_stdin=False` by default so callers streaming tar/archive bytes via `subprocess.run(..., input=...)`
    work properly; `_run_remote_or_local` sets `disable_stdin=True` and `stdin=DEVNULL`.
    """
    mode = machine.get("connection_mode", "ssh")
    env = os.environ.copy()
    if mode == "local":
        return ["bash", "-lc", remote_cmd], env, ""

    host = (machine.get("ssh_host") or "").strip()
    if not host:
        return [], env, "SSH 主机地址为空，请先编辑算力机器填写可被 XForge 后端解析的真实 IP 或域名"
    port = int(machine.get("ssh_port") or 22)
    user = (machine.get("ssh_user") or "").strip()
    auth_type = (machine.get("ssh_auth_type") or "key_path").strip()
    key_path = (machine.get("ssh_key_path") or "").strip()
    password = machine.get("ssh_password") or ""

    target = f"{user}@{host}" if user else host
    ssh_cmd = [
        "ssh",
        *(["-n"] if disable_stdin else []),
        "-o", "ConnectTimeout=5",
        "-o", "StrictHostKeyChecking=accept-new",
        "-o", "ControlMaster=auto",
        "-o", "ControlPath=/tmp/xf-ssh-%C",
        "-o", "ControlPersist=600",
        "-o", "ServerAliveInterval=15",
        "-o", "ServerAliveCountMax=2",
        "-o", "TCPKeepAlive=yes",
    ]
    if port != 22:
        ssh_cmd += ["-p", str(port)]

    if auth_type == "password":
        if not password:
            return [], env, "认证方式为密码，但尚未配置 SSH 密码，请点击「编辑」填写"
        env["SSHPASS"] = password
        ssh_cmd += ["-o", "PreferredAuthentications=password,keyboard-interactive", "-o", "PubkeyAuthentication=no"]
        return ["sshpass", "-e", *ssh_cmd, target, remote_cmd], env, ""

    ssh_cmd += ["-o", "BatchMode=yes"]
    if key_path:
        ssh_cmd += ["-o", "IdentitiesOnly=yes", "-i", key_path]
    return [*ssh_cmd, target, remote_cmd], env, ""


def _evict_ssh_control_socket(machine: dict[str, Any]) -> None:
    """Force-terminate and unlink a stale/half-open SSH ControlMaster mux socket so subsequent calls recover immediately."""
    if machine.get("connection_mode", "ssh") != "ssh":
        return
    host = (machine.get("ssh_host") or "").strip()
    if not host:
        return
    port = int(machine.get("ssh_port") or 22)
    user = (machine.get("ssh_user") or "").strip()
    target = f"{user}@{host}" if user else host
    base_cmd = ["ssh", "-o", "ControlPath=/tmp/xf-ssh-%C"]
    if port != 22:
        base_cmd += ["-p", str(port)]

    # 1) Inspect mux PID & exact socket path before exit attempt
    mux_pid: int | None = None
    sock_path: str = ""
    try:
        chk = subprocess.run([*base_cmd, "-O", "check", target], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=2)
        m_pid = re.search(r"pid=(\d+)", f"{chk.stdout} {chk.stderr}")
        if m_pid:
            mux_pid = int(m_pid.group(1))
    except Exception:
        pass
    try:
        g_out = subprocess.run([*base_cmd, "-G", target], stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=2)
        for ln in g_out.stdout.splitlines():
            if ln.lower().startswith("controlpath "):
                cand = ln.split(" ", 1)[1].strip()
                if cand and cand != "none" and cand.startswith("/tmp/xf-ssh-"):
                    sock_path = cand
                break
    except Exception:
        pass

    # 2) Ask ControlMaster to exit politely first
    try:
        subprocess.run([*base_cmd, "-O", "exit", target], stdin=subprocess.DEVNULL, capture_output=True, timeout=2)
    except Exception:
        pass

    # 3) If mux PID is still stuck on a dead NAT socket, SIGKILL it and unlink the socket file
    if mux_pid and mux_pid > 1:
        try:
            os.kill(mux_pid, 0)
            os.kill(mux_pid, signal.SIGKILL)
        except Exception:
            pass
    if sock_path and "%" not in sock_path:
        try:
            Path(sock_path).unlink(missing_ok=True)
        except Exception:
            pass


def _run_remote_or_local(machine: dict[str, Any], remote_cmd: str, timeout_s: int = 20) -> tuple[bool, str, str]:
    cmd, env, build_err = build_ssh_command(machine, remote_cmd, disable_stdin=True)
    if build_err:
        return False, "", build_err

    transient_markers = (
        "kex_exchange_identification",
        "Connection reset by peer",
        "Connection closed by",
        "ControlSocket",
        "mux_client",
        "Broken pipe",
    )
    evicted_once = False
    for attempt in range(3):
        try:
            proc = subprocess.run(
                cmd,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                text=True,
                timeout=timeout_s,
                env=env,
            )
            if proc.returncode == 0:
                return True, proc.stdout.strip(), proc.stderr.strip()
            err = proc.stderr.strip() or proc.stdout.strip() or f"exit code {proc.returncode}"
            if attempt < 2 and any(m in err for m in transient_markers):
                _evict_ssh_control_socket(machine)
                time.sleep(0.25 * (attempt + 1))
                continue
            return False, proc.stdout.strip(), err
        except subprocess.TimeoutExpired:
            # A hung/half-open ControlMaster mux is the #1 cause of 15s hangs; evict once and retry cleanly
            if not evicted_once and machine.get("connection_mode", "ssh") == "ssh" and timeout_s >= 6:
                evicted_once = True
                _evict_ssh_control_socket(machine)
                continue
            return False, "", f"执行超时（>{timeout_s}s）"
        except FileNotFoundError as exc:
            return False, "", f"缺少命令依赖：{exc}"
        except Exception as exc:
            return False, "", str(exc)
    return False, "", "SSH 连接多次重试后失败"


MACHINE_PROBE_PY = r'''
import ctypes, json, os, platform, shutil, subprocess

def run(cmd):
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=8)
        return p.returncode == 0, p.stdout.strip()
    except Exception:
        return False, ""

info = {
    "hostname": platform.node(),
    "arch": platform.machine(),
    "cpuCount": os.cpu_count(),
    "memTotalGiB": None,
    "memAvailableGiB": None,
    "safeDramQuotaGiB": None,
    "mounts": [],
    "acceleratorTool": None,
    "driverVersion": None,
    "gpus": [],
    "processes": [],
}

try:
    with open("/proc/meminfo") as f:
        for line in f:
            if line.startswith("MemTotal:"):
                kb = int(line.split()[1])
                info["memTotalGiB"] = round(kb / 1024 / 1024, 1)
            elif line.startswith("MemAvailable:"):
                kb = int(line.split()[1])
                ma = kb / 1024 / 1024
                info["memAvailableGiB"] = round(ma, 1)
                info["safeDramQuotaGiB"] = round(max(0.0, ma * 0.70), 1)
except Exception:
    pass

try:
    ok_df, out_df = run(["df", "-B1", "-PT"])
    if ok_df and out_df:
        skip_fs = {"tmpfs", "devtmpfs", "squashfs", "overlay", "proc", "sysfs", "cgroup", "cgroup2", "devpts", "mqueue", "hugetlbfs", "debugfs", "tracefs", "fusectl", "configfs", "autofs", "ramfs", "nsfs"}
        net_fs = {"yrfs", "yrcloudfile", "nfs", "nfs4", "lustre", "gpfs", "ceph", "glusterfs", "cifs", "smb3", "fuse.yrfs", "fuse.sshfs", "beegfs", "juicefs"}
        mounts = []
        for ln in out_df.splitlines()[1:]:
            parts = ln.split()
            if len(parts) < 7:
                continue
            dev, fstype, tot_s, used_s, avail_s, pct_s = parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]
            mp = " ".join(parts[6:])
            fs_low = fstype.lower()
            if fs_low in skip_fs or mp.startswith(("/boot", "/snap", "/run", "/sys", "/proc", "/dev")):
                continue
            tot_b, used_b, avail_b = int(tot_s), int(used_s), int(avail_s)
            if tot_b < 5 * (1024 ** 3):
                continue
            total_gib = round(tot_b / (1024 ** 3), 1)
            used_gib = round(used_b / (1024 ** 3), 1)
            avail_gib = round(avail_b / (1024 ** 3), 1)
            safe_by_total = max(0.0, total_gib * 0.85 - used_gib)
            safe_quota_gib = round(min(avail_gib * 0.85, safe_by_total), 1)
            is_yr = ("yrfs" in fs_low) or ("yrcloud" in mp.lower()) or ("yanrong" in mp.lower()) or ("yrfs" in dev.lower())
            is_net = is_yr or (fs_low in net_fs) or (":" in dev and not dev.startswith("/dev/"))
            is_nvme = "nvme" in dev.lower()
            mounts.append({
                "mountpoint": mp,
                "fstype": fstype,
                "device": dev,
                "totalGiB": total_gib,
                "usedGiB": used_gib,
                "availGiB": avail_gib,
                "safeQuotaGiB": safe_quota_gib,
                "usedPct": pct_s,
                "isYanrong": is_yr,
                "isNetworkFs": is_net,
                "isNvme": is_nvme,
            })
        seen_mp = {}
        for m in mounts:
            seen_mp[m["mountpoint"]] = m
        info["mounts"] = sorted(seen_mp.values(), key=lambda x: (0 if x["isYanrong"] else 1, -x["availGiB"]))[:16]
except Exception:
    pass

def _proc_name(pid):
    try:
        with open(f"/proc/{pid}/comm", "r", encoding="utf-8", errors="ignore") as f:
            nm = f.read().strip()
            if nm:
                return nm
    except Exception:
        pass
    return f"pid:{pid}"

def _probe_nvml_fast():
    lib = ctypes.CDLL("libnvidia-ml.so.1")
    if lib.nvmlInit_v2() != 0:
        return False
    try:
        cnt = ctypes.c_uint(0)
        if lib.nvmlDeviceGetCount_v2(ctypes.byref(cnt)) != 0 or cnt.value == 0:
            return False
        drv = ctypes.create_string_buffer(80)
        if lib.nvmlSystemGetDriverVersion(drv, 80) == 0:
            info["driverVersion"] = drv.value.decode("utf-8", "replace")

        class _Mem(ctypes.Structure):
            _fields_ = [("total", ctypes.c_ulonglong), ("free", ctypes.c_ulonglong), ("used", ctypes.c_ulonglong)]
        class _Util(ctypes.Structure):
            _fields_ = [("gpu", ctypes.c_uint), ("memory", ctypes.c_uint)]
        class _Proc(ctypes.Structure):
            _fields_ = [("pid", ctypes.c_uint), ("usedGpuMemory", ctypes.c_ulonglong), ("gpuInstanceId", ctypes.c_uint), ("computeInstanceId", ctypes.c_uint)]

        get_procs = getattr(lib, "nvmlDeviceGetComputeRunningProcesses_v3", None) or getattr(lib, "nvmlDeviceGetComputeRunningProcesses_v2", None)
        info["acceleratorTool"] = "nvidia-smi"
        for i in range(cnt.value):
            h = ctypes.c_void_p()
            if lib.nvmlDeviceGetHandleByIndex_v2(i, ctypes.byref(h)) != 0:
                continue
            name = ctypes.create_string_buffer(96)
            lib.nvmlDeviceGetName(h, name, 96)
            mem = _Mem()
            lib.nvmlDeviceGetMemoryInfo(h, ctypes.byref(mem))
            util = _Util()
            u_ok = lib.nvmlDeviceGetUtilizationRates(h, ctypes.byref(util)) == 0
            temp = ctypes.c_uint(0)
            t_ok = lib.nvmlDeviceGetTemperature(h, 0, ctypes.byref(temp)) == 0
            info["gpus"].append({
                "index": i,
                "name": name.value.decode("utf-8", "replace"),
                "memTotalMiB": int(mem.total // (1024 * 1024)),
                "memUsedMiB": int(mem.used // (1024 * 1024)),
                "memFreeMiB": int(mem.free // (1024 * 1024)),
                "tempC": int(temp.value) if t_ok else None,
                "utilPct": int(util.gpu) if u_ok else None,
            })
            if get_procs and len(info["processes"]) < 20:
                pc = ctypes.c_uint(32)
                parr = (_Proc * 32)()
                if get_procs(h, ctypes.byref(pc), parr) == 0 and pc.value > 0:
                    for k in range(min(pc.value, 32)):
                        pid = int(parr[k].pid)
                        used_mib = int(parr[k].usedGpuMemory // (1024 * 1024)) if parr[k].usedGpuMemory < (1 << 60) else 0
                        info["processes"].append({
                            "pid": str(pid),
                            "name": _proc_name(pid),
                            "usedMemMiB": str(used_mib),
                        })
        return len(info["gpus"]) > 0
    finally:
        try:
            lib.nvmlShutdown()
        except Exception:
            pass

nvml_ok = False
try:
    nvml_ok = _probe_nvml_fast()
except Exception:
    nvml_ok = False

if not nvml_ok and shutil.which("nvidia-smi"):
    info["acceleratorTool"] = "nvidia-smi"
    ok, out = run([
        "nvidia-smi",
        "--query-gpu=index,name,memory.total,memory.used,memory.free,temperature.gpu,utilization.gpu,driver_version",
        "--format=csv,noheader,nounits",
    ])
    if ok and out:
        for line in out.splitlines():
            parts = [x.strip() for x in line.split(",")]
            if len(parts) >= 8:
                info["driverVersion"] = parts[7]
                info["gpus"].append({
                    "index": int(parts[0]),
                    "name": parts[1],
                    "memTotalMiB": int(float(parts[2])),
                    "memUsedMiB": int(float(parts[3])),
                    "memFreeMiB": int(float(parts[4])),
                    "tempC": int(float(parts[5])) if parts[5] not in ("N/A", "[N/A]") else None,
                    "utilPct": int(float(parts[6])) if parts[6] not in ("N/A", "[N/A]") else None,
                })
    # Skip expensive 2nd nvidia-smi call when all GPUs are completely idle (< 600 MiB used)
    if any(g.get("memUsedMiB", 0) >= 600 for g in info["gpus"]):
        ok_p, out_p = run([
            "nvidia-smi",
            "--query-compute-apps=gpu_uuid,pid,process_name,used_memory",
            "--format=csv,noheader,nounits",
        ])
        if ok_p and out_p:
            for line in out_p.splitlines()[:20]:
                parts = [x.strip() for x in line.split(",")]
                if len(parts) >= 4:
                    info["processes"].append({
                        "pid": parts[1],
                        "name": parts[2],
                        "usedMemMiB": parts[3],
                    })
elif not nvml_ok and shutil.which("npu-smi"):
    info["acceleratorTool"] = "npu-smi"
    ok, out = run(["npu-smi", "info", "-l"])
    if ok:
        info["rawSummary"] = out[:1200]
elif not nvml_ok and shutil.which("hy-smi"):
    info["acceleratorTool"] = "hy-smi"
    ok, out = run(["hy-smi", "--showproductname"])
    if ok:
        info["rawSummary"] = out[:1200]
elif not nvml_ok and shutil.which("ppu-smi"):
    info["acceleratorTool"] = "ppu-smi"
    ok, out = run(["ppu-smi", "-L"])
    if ok:
        info["rawSummary"] = out[:1200]

print(json.dumps(info, ensure_ascii=False))
'''


WEIGHT_INSPECT_PY = r'''
import json, os, sys
from pathlib import Path

target = Path(sys.argv[1])
if not target.exists():
    print(json.dumps({"error": f"目录不存在: {target}"}, ensure_ascii=False))
    sys.exit(2)
if not target.is_dir():
    print(json.dumps({"error": f"路径不是目录: {target}"}, ensure_ascii=False))
    sys.exit(2)

def load_json(name):
    p = target / name
    if not p.exists():
        return None
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return {"_parse_error": str(e)}

cfg = load_json("config.json")
tok = load_json("tokenizer_config.json")
gen = load_json("generation_config.json")
idx = load_json("model.safetensors.index.json")

safetensors = sorted(target.glob("*.safetensors"))
bin_files = sorted(target.glob("*.bin"))
weight_files = safetensors if safetensors else bin_files
total_weight_bytes = sum(f.stat().st_size for f in weight_files if f.is_file())
total_dir_bytes = sum(f.stat().st_size for f in target.iterdir() if f.is_file())

missing_shards = []
tensor_count = None
if isinstance(idx, dict) and isinstance(idx.get("weight_map"), dict):
    wmap = idx["weight_map"]
    tensor_count = len(wmap)
    expected_shards = sorted(set(wmap.values()))
    existing_names = {f.name for f in target.iterdir() if f.is_file()}
    missing_shards = [s for s in expected_shards if s not in existing_names]

# Extract text_config if multimodal wrapper
text_cfg = cfg.get("text_config") if isinstance(cfg, dict) and isinstance(cfg.get("text_config"), dict) else (cfg if isinstance(cfg, dict) else {})
quant_cfg = (cfg or {}).get("quantization_config") or (text_cfg or {}).get("quantization_config")

# Detect precision/quantization
dtype_raw = (text_cfg or {}).get("torch_dtype") or (cfg or {}).get("torch_dtype") or (text_cfg or {}).get("dtype")
quant_method = None
if isinstance(quant_cfg, dict):
    quant_method = quant_cfg.get("quant_method") or quant_cfg.get("quant_algo") or quant_cfg.get("format")
    # Compact oversized ignore/module lists (e.g. ModelOpt 2000+ layer lists = 66KB)
    compact_q = {}
    for qk, qv in quant_cfg.items():
        if isinstance(qv, list) and len(qv) > 16:
            compact_q[qk] = qv[:8]
            compact_q[f"_{qk}Count"] = len(qv)
        elif isinstance(qv, dict) and len(qv) > 32:
            compact_q[qk] = {k2: qv[k2] for k2 in list(qv.keys())[:12]}
            compact_q[f"_{qk}Count"] = len(qv)
        else:
            compact_q[qk] = qv
    quant_cfg = compact_q

# Detect multimodal & attention structure
has_vision = bool(isinstance(cfg, dict) and (cfg.get("vision_config") or cfg.get("visual") or "VL" in " ".join(cfg.get("architectures") or [])))
layer_types = (text_cfg or {}).get("layer_types") or []
has_linear_attn = bool(
    (text_cfg or {}).get("linear_num_key_heads")
    or any("linear" in str(t).lower() or "gdn" in str(t).lower() for t in layer_types)
)
has_mla = bool((text_cfg or {}).get("kv_lora_rank") or (text_cfg or {}).get("q_lora_rank"))
num_experts = (text_cfg or {}).get("num_experts") or (text_cfg or {}).get("n_routed_experts") or (text_cfg or {}).get("num_local_experts")
experts_per_tok = (text_cfg or {}).get("num_experts_per_tok")

# Chat template & tool call hints
chat_tpl = (tok or {}).get("chat_template") if isinstance(tok, dict) else None
chat_tpl_str = str(chat_tpl) if chat_tpl else ""
tool_hints = []
if "<tool_call>" in chat_tpl_str:
    tool_hints.append("<tool_call>")
if "<function=" in chat_tpl_str:
    tool_hints.append("<function=>")
if "tools" in chat_tpl_str:
    tool_hints.append("tools_var")

result = {
    "path": str(target),
    "hasConfigJson": cfg is not None,
    "modelType": (cfg or {}).get("model_type") if isinstance(cfg, dict) else None,
    "textModelType": (text_cfg or {}).get("model_type") if isinstance(text_cfg, dict) else None,
    "architectures": (cfg or {}).get("architectures") if isinstance(cfg, dict) else [],
    "torchDtype": dtype_raw,
    "quantMethod": quant_method,
    "quantConfig": quant_cfg,
    "numHiddenLayers": (text_cfg or {}).get("num_hidden_layers"),
    "hiddenSize": (text_cfg or {}).get("hidden_size"),
    "numAttentionHeads": (text_cfg or {}).get("num_attention_heads"),
    "numKeyValueHeads": (text_cfg or {}).get("num_key_value_heads"),
    "headDim": (text_cfg or {}).get("head_dim") if (text_cfg or {}).get("head_dim") is not None else ((cfg or {}).get("head_dim") if isinstance(cfg, dict) else None),
    "intermediateSize": (text_cfg or {}).get("intermediate_size"),
    "vocabSize": (text_cfg or {}).get("vocab_size"),
    "maxPositionEmbeddings": (text_cfg or {}).get("max_position_embeddings"),
    "numExperts": num_experts,
    "expertsPerTok": experts_per_tok,
    "kvLoraRank": (text_cfg or {}).get("kv_lora_rank") or ((cfg or {}).get("kv_lora_rank") if isinstance(cfg, dict) else 0) or 0,
    "qkRopeHeadDim": (text_cfg or {}).get("qk_rope_head_dim") or ((cfg or {}).get("qk_rope_head_dim") if isinstance(cfg, dict) else 0) or 0,
    "layerTypes": bool((text_cfg or {}).get("layer_types") or ((cfg or {}).get("layer_types") if isinstance(cfg, dict) else False)),
    "hasVision": has_vision,
    "hasLinearAttention": has_linear_attn,
    "hasMla": has_mla,
    "weightFormat": "safetensors" if safetensors else ("pytorch_bin" if bin_files else "none"),
    "shardCount": len(weight_files),
    "tensorCount": tensor_count,
    "missingShards": missing_shards,
    "totalWeightGiB": round(total_weight_bytes / (1024 ** 3), 2),
    "totalDirGiB": round(total_dir_bytes / (1024 ** 3), 2),
    "tokenizerClass": (tok or {}).get("tokenizer_class") if isinstance(tok, dict) else None,
    "hasChatTemplate": bool(chat_tpl),
    "toolCallHints": tool_hints,
    "generationEos": (gen or {}).get("eos_token_id") if isinstance(gen, dict) else None,
}
print(json.dumps(result, ensure_ascii=False))
'''


SCAN_WEIGHTS_PY = r'''
import json, sys
from pathlib import Path

base = Path(sys.argv[1])
if not base.exists() or not base.is_dir():
    print(json.dumps({"error": f"扫描目录不存在: {base}"}, ensure_ascii=False))
    sys.exit(2)

found = []
seen = set()

def inspect_dir(child, rel_name):
    cfg_path = child / "config.json"
    if not cfg_path.exists():
        return False
    rp = str(child)
    if rp in seen:
        return True
    seen.add(rp)
    model_type = None
    try:
        cfg = json.loads(cfg_path.read_text(encoding="utf-8"))
        model_type = cfg.get("model_type")
    except Exception:
        pass
    shards = list(child.glob("*.safetensors")) or list(child.glob("*.bin"))
    size_gib = round(sum(f.stat().st_size for f in shards if f.is_file()) / (1024 ** 3), 2)
    found.append({
        "name": rel_name,
        "path": rp,
        "modelType": model_type,
        "shardCount": len(shards),
        "sizeGiB": size_gib,
    })
    return True

for child in sorted(base.iterdir()):
    if not child.is_dir():
        continue
    if inspect_dir(child, child.name):
        continue
    for sub in sorted(child.iterdir()):
        if sub.is_dir():
            inspect_dir(sub, f"{child.name}/{sub.name}")

print(json.dumps({"baseDir": str(base), "items": found}, ensure_ascii=False))
'''


def _encoded_python_cmd(script: str, args: list[str] | None = None) -> str:
    b64 = base64.b64encode(script.encode("utf-8")).decode("ascii")
    arg_str = " ".join(shlex.quote(a) for a in (args or []))
    return f'python3 -c \'import base64,sys; exec(base64.b64decode("{b64}"))\' {arg_str}'.strip()


def probe_machine(machine: dict[str, Any]) -> tuple[bool, dict[str, Any] | None, str]:
    if machine.get("auth_status") == "forbidden":
        return False, None, "该算力机器授权状态为「禁止使用」，平台已拒绝连接与探测。"
    cmd = _encoded_python_cmd(MACHINE_PROBE_PY)
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=15)
    if not ok:
        return False, None, err
    try:
        return True, json.loads(out), ""
    except Exception as exc:
        return False, None, f"解析探测输出失败：{exc}"


def inspect_weight(
    machine: dict[str, Any],
    weight_path: str,
    support_matrix: list[dict[str, Any]],
) -> tuple[bool, dict[str, Any] | None, str]:
    if machine.get("auth_status") == "forbidden":
        return False, None, "目标算力机器授权状态为「禁止使用」，已阻断远端读取。"
    cmd = _encoded_python_cmd(WEIGHT_INSPECT_PY, [weight_path])
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=20)
    if not ok:
        try:
            parsed_err = json.loads(out)
            if "error" in parsed_err:
                return False, None, parsed_err["error"]
        except Exception:
            pass
        return False, None, err
    try:
        meta = json.loads(out)
    except Exception as exc:
        return False, None, f"解析权重信息 JSON 失败：{exc}"

    # Match against authoritative XEngine support matrix
    candidate_types = [t for t in (meta.get("modelType"), meta.get("textModelType")) if t]
    backend = machine.get("backend", "sm120")
    matched_rows = [
        row for row in support_matrix
        if row.get("backend") == backend
        and any(ct in (row.get("modelTypes") or []) for ct in candidate_types)
    ]
    all_backend_matches = [
        row for row in support_matrix
        if any(ct in (row.get("modelTypes") or []) for ct in candidate_types)
    ]

    weight_gib = meta.get("totalWeightGiB") or 0
    meta["xengineCompatibility"] = {
        "targetBackend": backend,
        "matchedOnTargetBackend": len(matched_rows) > 0,
        "matchedRunners": [r["runner"] for r in matched_rows],
        "matchedPrecisions": sorted({p for r in matched_rows for p in (r.get("precisions") or [])}),
        "matchedOtherBackends": sorted({r["backend"] for r in all_backend_matches if r.get("backend") != backend}),
        "needsDay0Runner": len(matched_rows) == 0,
        "estimatedMinVramGiB": round(weight_gib * 1.25, 1) if weight_gib > 0 else None,
    }
    return True, meta, ""


def scan_weights_on_machine(machine: dict[str, Any], base_dir: str) -> tuple[bool, dict[str, Any] | None, str]:
    if machine.get("auth_status") == "forbidden":
        return False, None, "目标算力机器授权状态为「禁止使用」，已阻断扫描。"
    cmd = _encoded_python_cmd(SCAN_WEIGHTS_PY, [base_dir])
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=20)
    if not ok:
        try:
            parsed_err = json.loads(out)
            if "error" in parsed_err:
                return False, None, parsed_err["error"]
        except Exception:
            pass
        return False, None, err
    try:
        return True, json.loads(out), ""
    except Exception as exc:
        return False, None, f"解析目录扫描结果失败：{exc}"


PROBE_STORAGE_PY = r"""
import json, os, pathlib, subprocess, sys

check_path = sys.argv[1].strip() if len(sys.argv) > 1 else ""
res = {
    "memTotalGiB": None,
    "memAvailableGiB": None,
    "safeDramQuotaGiB": None,
    "mounts": [],
    "checkedPath": None,
}

# 1. Host RAM from /proc/meminfo
try:
    mt = ma = None
    with open("/proc/meminfo", "r", encoding="utf-8", errors="ignore") as f:
        for ln in f:
            if ln.startswith("MemTotal:"):
                mt = int(ln.split()[1]) / (1024 * 1024)
            elif ln.startswith("MemAvailable:"):
                ma = int(ln.split()[1]) / (1024 * 1024)
    if mt is not None:
        res["memTotalGiB"] = round(mt, 1)
    if ma is not None:
        res["memAvailableGiB"] = round(ma, 1)
        res["safeDramQuotaGiB"] = round(max(0.0, ma * 0.70), 1)
except Exception:
    pass

# 2. Mounted filesystems via df -B1 -PT
skip_fs = {"tmpfs", "devtmpfs", "squashfs", "overlay", "proc", "sysfs", "cgroup", "cgroup2", "devpts", "mqueue", "hugetlbfs", "debugfs", "tracefs", "fusectl", "configfs", "autofs", "ramfs", "nsfs"}
net_fs = {"yrfs", "yrcloudfile", "nfs", "nfs4", "lustre", "gpfs", "ceph", "glusterfs", "cifs", "smb3", "fuse.yrfs", "fuse.sshfs", "beegfs", "juicefs"}
mounts = []
try:
    p = subprocess.run(["df", "-B1", "-PT"], capture_output=True, text=True, timeout=8)
    for ln in p.stdout.splitlines()[1:]:
        parts = ln.split()
        if len(parts) < 7:
            continue
        dev, fstype, tot_s, used_s, avail_s, pct_s = parts[0], parts[1], parts[2], parts[3], parts[4], parts[5]
        mp = " ".join(parts[6:])
        fs_low = fstype.lower()
        if fs_low in skip_fs or mp.startswith(("/boot", "/snap", "/run", "/sys", "/proc", "/dev")):
            continue
        try:
            tot_b, used_b, avail_b = int(tot_s), int(used_s), int(avail_s)
        except Exception:
            continue
        if tot_b < 5 * (1024 ** 3):
            continue
        total_gib = round(tot_b / (1024 ** 3), 1)
        used_gib = round(used_b / (1024 ** 3), 1)
        avail_gib = round(avail_b / (1024 ** 3), 1)
        safe_by_total = max(0.0, total_gib * 0.85 - used_gib)
        safe_quota_gib = round(min(avail_gib * 0.85, safe_by_total), 1)
        if total_gib > 0 and (used_gib + safe_quota_gib) / total_gib > 0.85:
            safe_quota_gib = round(max(0.0, safe_quota_gib - 0.1), 1)
        if avail_gib >= 0 and safe_quota_gib > avail_gib * 0.95:
            safe_quota_gib = round(max(0.0, safe_quota_gib - 0.1), 1)
        is_yr = ("yrfs" in fs_low) or ("yrcloud" in mp.lower()) or ("yanrong" in mp.lower()) or ("yrfs" in dev.lower())
        is_net = is_yr or (fs_low in net_fs) or (":" in dev and not dev.startswith("/dev/"))
        is_nvme = "nvme" in dev.lower()
        mounts.append({
            "mountpoint": mp,
            "fstype": fstype,
            "device": dev,
            "totalGiB": total_gib,
            "usedGiB": used_gib,
            "availGiB": avail_gib,
            "safeQuotaGiB": safe_quota_gib,
            "usedPct": pct_s,
            "isYanrong": is_yr,
            "isNetworkFs": is_net,
            "isNvme": is_nvme,
        })
except Exception:
    pass

# Deduplicate by mountpoint & sort: Yanrong first, then largest available
seen = {}
for m in mounts:
    seen[m["mountpoint"]] = m
mounts = sorted(seen.values(), key=lambda x: (0 if x["isYanrong"] else 1, -x["availGiB"]))
res["mounts"] = mounts[:16]

# 3. Check specific path if provided
if check_path:
    p = pathlib.Path(check_path)
    exists = p.exists()
    probe_target = p
    while not probe_target.exists() and probe_target != probe_target.parent:
        probe_target = probe_target.parent
    writable = os.access(str(probe_target), os.W_OK)
    matched = None
    best_len = -1
    pt_str = str(probe_target)
    for m in mounts:
        mp = m["mountpoint"]
        if pt_str == mp or pt_str.startswith(mp.rstrip("/") + "/") or mp == "/":
            if len(mp) > best_len:
                best_len = len(mp)
                matched = m
    res["checkedPath"] = {
        "path": check_path,
        "exists": exists,
        "nearestExisting": str(probe_target),
        "writable": writable,
        "mountpoint": matched["mountpoint"] if matched else None,
        "fstype": matched["fstype"] if matched else None,
        "availGiB": matched["availGiB"] if matched else None,
        "safeQuotaGiB": matched["safeQuotaGiB"] if matched else None,
        "isYanrong": matched["isYanrong"] if matched else False,
    }

print(json.dumps(res, ensure_ascii=False))
"""


def probe_machine_storage(machine: dict[str, Any], check_path: str = "") -> tuple[bool, dict[str, Any] | None, str]:
    """Probe real host RAM availability, mounted disks / Yanrong / NVMe filesystems, and optional target path capacity."""
    if machine.get("auth_status") == "forbidden":
        return False, None, "目标算力机器授权状态为「禁止使用」，已阻断探测。"
    args = [check_path.strip()] if check_path and check_path.strip() else []
    cmd = _encoded_python_cmd(PROBE_STORAGE_PY, args)
    ok, out, err = _run_remote_or_local(machine, cmd, timeout_s=15)
    if not ok:
        return False, None, err or "无法连接目标机检测存储与内存"
    try:
        return True, json.loads(out), ""
    except Exception as exc:
        return False, None, f"解析存储探测结果失败：{exc}"
