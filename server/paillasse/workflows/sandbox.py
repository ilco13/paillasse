"""The script console's sandbox (spec "Workflows", Script). User code runs in a separate Python
process with resource limits, in an empty folder, with an empty environment, restricted
builtins, an import whitelist and a syntax check that refuses private attributes and the
introspection and file functions. The only way out is the `paillasse` object, whose calls come
back to the server as JSON lines (curves, arrays, extractions, analyses) or are returned as
named commands that the client dispatches, so a script's changes are undoable like any other.

The process limits are the real boundary on Linux (the portal); on Windows (the offline mockup)
only the time limit applies to the process, so the syntax check and builtins carry more weight
there. The syntax check gives clear messages early."""

from __future__ import annotations

import ast
import json
import os
import queue
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

ALLOWED_MODULES = {"math", "statistics", "numpy", "json", "re", "itertools", "collections", "functools", "random"}
FORBIDDEN_NAMES = {"eval", "exec", "compile", "open", "__import__", "globals", "locals", "vars", "getattr", "setattr",
                   "delattr", "input", "breakpoint", "help", "exit", "quit", "memoryview", "super", "__builtins__"}
# attributes that reach files, the interpreter or other modules (numpy's file readers, os, sys…)
FORBIDDEN_ATTRS = {"load", "loads_file", "loadtxt", "genfromtxt", "fromfile", "fromregex", "memmap", "save", "savez",
                   "savez_compressed", "savetxt", "tofile", "dump", "ctypes", "ctypeslib", "lib", "f2py", "testing",
                   "distutils", "DataSource", "os", "sys", "subprocess", "builtins", "importlib", "shutil", "pathlib",
                   "io", "format", "format_map", "mro", "gi_frame", "ag_frame", "cr_frame", "f_globals", "f_locals", "f_builtins",
                   "f_back", "tb_frame", "tb_next", "bltns", "codecs", "inspect", "enum"}
RUNNER = Path(__file__).with_name("runner.py")
MAX_OUTPUT = 200_000


def check(code: str) -> list[str]:
    """Reasons the code is refused, with line numbers; empty when it may run."""
    try:
        tree = ast.parse(code, "<script>")
    except SyntaxError as e:
        return [f"line {e.lineno}: syntax error: {e.msg}"]
    errs = []
    for n in ast.walk(tree):
        line = getattr(n, "lineno", "?")
        if isinstance(n, ast.Import):
            for a in n.names:
                if a.name.split(".")[0] not in ALLOWED_MODULES or "." in a.name:
                    errs.append(f"line {line}: import {a.name} is not allowed (allowed: {', '.join(sorted(ALLOWED_MODULES))})")
        elif isinstance(n, ast.ImportFrom):
            if (n.module or "").split(".")[0] not in ALLOWED_MODULES or n.level or "." in (n.module or ""):
                errs.append(f"line {line}: from {n.module} import … is not allowed")
            for a in n.names:
                if a.name == "*" or a.name.startswith("_") or a.name in FORBIDDEN_ATTRS:
                    errs.append(f"line {line}: importing {a.name} is not allowed")
        elif isinstance(n, ast.Attribute):
            if n.attr.startswith("_"):
                errs.append(f"line {line}: private attributes (._…) are not allowed")
            elif n.attr in FORBIDDEN_ATTRS:
                errs.append(f"line {line}: .{n.attr} is not allowed in scripts")
        elif isinstance(n, ast.Name):
            if n.id in FORBIDDEN_NAMES or n.id.startswith("__"):
                errs.append(f"line {line}: {n.id} is not allowed in scripts")
        elif isinstance(n, (ast.Global, ast.Nonlocal)):
            errs.append(f"line {line}: global and nonlocal are not allowed")
        elif isinstance(n, ast.Constant) and isinstance(n.value, str) and "__" in n.value and "{" in n.value:
            errs.append(f"line {line}: format strings reaching private attributes are not allowed")
    return sorted(set(errs), key=lambda e: (len(e.split(":")[0]), e))


def _limits(cpu_s: int, mem_mb: int):
    def apply():
        import resource
        resource.setrlimit(resource.RLIMIT_CPU, (cpu_s, cpu_s + 1))
        resource.setrlimit(resource.RLIMIT_AS, (mem_mb * 2**20, mem_mb * 2**20))
        resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))
        resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
        resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
        os.setsid()
    return apply


def run(code: str, params: dict, handler, timeout_s: float = 30.0, mem_mb: int = 2048) -> dict:
    """Runs a script. `handler(method, args)` answers the script's calls to the paillasse API.
    Returns stdout, the value given to paillasse.result(), tables, the queued commands, the error
    (with the script's line) and the duration."""
    errs = check(code)
    if errs:
        return {"ok": False, "error": "refused: " + "; ".join(errs), "stdout": "", "commands": [], "tables": [], "result": None, "duration_s": 0}
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory(prefix="paillasse-script-") as cwd:
        kw = {"preexec_fn": _limits(int(timeout_s) + 1, mem_mb)} if os.name == "posix" else {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
        env = {"PATH": os.environ.get("PATH", "") if os.name == "nt" else "/usr/bin:/bin", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1"}
        if os.name == "nt":  # Windows needs these to start Python at all
            env.update({k: os.environ[k] for k in ("SYSTEMROOT", "TEMP", "TMP") if k in os.environ})
        p = subprocess.Popen([sys.executable, "-I", "-B", str(RUNNER)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE, cwd=cwd, env=env, text=True, bufsize=1, encoding="utf-8", **kw)
        # lines are read by a thread (select() does not work on pipes on Windows)
        lines: queue.Queue = queue.Queue()
        threading.Thread(target=lambda: [lines.put(l) for l in iter(p.stdout.readline, "")] + [lines.put("")], daemon=True).start()
        errbuf: list[str] = []
        threading.Thread(target=lambda: errbuf.append(p.stderr.read()), daemon=True).start()
        p.stdin.write(json.dumps({"code": code, "params": params}) + "\n")
        p.stdin.flush()
        done = None
        try:
            while True:
                left = timeout_s - (time.monotonic() - t0)
                if left <= 0:
                    raise TimeoutError
                try:
                    line = lines.get(timeout=left)
                except queue.Empty:
                    raise TimeoutError
                if not line:
                    break
                msg = json.loads(line)
                if "rpc" in msg:
                    try:
                        res = {"result": handler(msg["rpc"], msg.get("args") or {})}
                    except Exception as e:  # the script sees the error as an exception at its call
                        res = {"error": str(e)}
                    try:
                        p.stdin.write(json.dumps(res, default=_plain) + "\n")
                        p.stdin.flush()
                    except OSError:  # the process died (a limit): reported below
                        break
                elif "done" in msg:
                    done = msg
                    break
        except TimeoutError:
            p.kill()
            p.wait()
            return {"ok": False, "error": f"stopped after {timeout_s:.0f} s (time limit)", "stdout": "", "commands": [], "tables": [],
                    "result": None, "duration_s": round(time.monotonic() - t0, 3)}
        finally:
            try:
                p.stdin.close()
            except OSError:
                pass
        try:
            p.wait(timeout=5)
        except subprocess.TimeoutExpired:
            p.kill()
            p.wait()
        time.sleep(0.05)
        err = "".join(errbuf)[-4000:]
    if done is None:
        why = "memory limit" if "MemoryError" in err else "CPU limit" if p.returncode in (-9, -24) else f"exit code {p.returncode}"
        return {"ok": False, "error": f"the script process stopped ({why})" + (f": {err.strip().splitlines()[-1]}" if err.strip() else ""),
                "stdout": "", "commands": [], "tables": [], "result": None, "duration_s": round(time.monotonic() - t0, 3)}
    done["duration_s"] = round(time.monotonic() - t0, 3)
    done["stdout"] = done.get("stdout", "")[:MAX_OUTPUT]
    done["ok"] = not done.get("error")
    return done


def _plain(o):
    try:
        import numpy as np
        if isinstance(o, np.ndarray):
            return o.tolist()
        if isinstance(o, np.generic):
            return o.item()
    except ImportError:
        pass
    return str(o)
