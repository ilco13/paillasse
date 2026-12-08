"""Workflows: the schema and its checks, the library (versions, forks, shared folder for
administrators only), the script sandbox, and the script endpoint on real data."""

import copy
import json

import pytest
from fastapi.testclient import TestClient

from conftest import SECRET
from paillasse.app import create_app
from paillasse.workflows import sandbox
from paillasse.workflows.library import REFERENCE, WorkflowError
from paillasse.workflows.validate import validate

H = {"X-Paillasse-Proxy": SECRET, "X-Remote-User": "alice"}
ADMIN = {**H, "X-Remote-User": "admin"}


def ref(name):
    return json.loads((REFERENCE / f"{name}.json").read_text())


def test_reference_workflows_are_valid():
    names = sorted(p.stem for p in REFERENCE.glob("*.json"))
    assert names == ["hci-qualification", "hts-stress-voiding", "mos-vt-ss-ion"]
    for n in names:
        assert validate(ref(n)) == []


def test_validation_errors_are_sentences():
    wf = ref("mos-vt-ss-ion")
    bad = copy.deepcopy(wf)
    bad["steps"].append(dict(bad["steps"][0]))  # duplicate id
    bad["steps"][1]["args"]["recipe"] = "${nope}"  # undeclared parameter
    bad["adapt"].append({"kind": "skip_if_empty", "step": "missing"})
    bad["name"] = "Bad Name"
    bad["extra"] = 1
    errs = "\n".join(validate(bad))
    assert "does not match" in errs and "unknown key 'extra'" in errs
    bad["name"] = "ok"
    del bad["extra"]
    errs = "\n".join(validate(bad))
    assert "duplicate id vt" in errs and "${nope}" in errs and "unknown step 'missing'" in errs
    s = copy.deepcopy(wf)
    s["steps"] = [{"id": "x", "script": "import os"}]
    assert "import os is not allowed" in "\n".join(validate(s))
    s["steps"] = [{"id": "x", "script": "1", "cmd": "db.set"}]
    assert "either a command" in "\n".join(validate(s))


def test_library_versions_forks_and_shared(infra):
    lib = infra.workflows
    wf = {**ref("mos-vt-ss-ion"), "name": "mine"}
    assert lib.save("user", wf, "alice") == {"folder": "user", "name": "mine", "version": 1}
    assert lib.save("user", {**wf, "title": "Mine 2"}, "alice")["version"] == 2
    assert lib.get("user", "mine", "alice", version=1)["title"] == wf["title"]
    assert lib.get("user", "mine", "alice")["title"] == "Mine 2"
    with pytest.raises(WorkflowError, match="no version 7"):
        lib.get("user", "mine", "alice", version=7)
    # versions are immutable files
    d = infra.files.user_dir("alice") / "workflows" / "mine"
    assert sorted(p.name for p in d.iterdir()) == ["v1.json", "v2.json"]
    # forks keep where they come from; reference and shared need no write access to read
    f = lib.fork("reference", "hci-qualification", "bob")
    got = lib.get("user", "hci-qualification", "bob")
    assert f["version"] == 1 and got["forked_from"] == {"folder": "reference", "owner": "", "name": "hci-qualification", "version": 1}
    assert got["author"] == "bob"
    with pytest.raises(WorkflowError, match="only administrators"):
        lib.save("shared", wf, "alice")
    with pytest.raises(WorkflowError, match="read-only"):
        lib.save("reference", wf, "admin")
    assert lib.save("shared", wf, "admin")["version"] == 1
    entries = {(e["folder"], e["name"]) for e in lib.list("alice")}
    assert {("reference", "mos-vt-ss-ion"), ("reference", "hci-qualification"), ("shared", "mine"), ("user", "mine")} <= entries
    assert ("user", "hci-qualification") not in entries  # bob's folder is his
    # an invalid workflow is refused and nothing is written
    with pytest.raises(WorkflowError):
        lib.save("user", {**wf, "steps": []}, "alice")
    assert len(list(d.iterdir())) == 2


@pytest.mark.parametrize("code, why", [
    ("import os", "import os is not allowed"),
    ("import numpy.ctypeslib", "not allowed"),
    ("from numpy import load", "importing load is not allowed"),
    ("x = ().__class__.__bases__", "private attributes"),
    ("open('/etc/passwd')", "open is not allowed"),
    ("eval('1')", "eval is not allowed"),
    ("getattr(1, 'real')", "getattr is not allowed"),
    ("np.loadtxt('/etc/passwd')", ".loadtxt is not allowed"),
    ("'{0.__class__}'.format(1)", "not allowed"),
    ("def f():\n    global x", "global and nonlocal"),
    ("x = (", "syntax error"),
    # modules re-export modules: re.enum.bltns is `builtins`, json.codecs opens files
    ("import re\nre.enum.bltns.eval('6*7')", ".enum is not allowed"),
    ("import json\njson.codecs.open('/etc/hostname')", ".codecs is not allowed"),
    ("import numpy\nnumpy.char.overrides.inspect", "not allowed"),
    # names the syntax check does not know: the module view refuses any module but the numpy ones
    ("import json\nprint(json.decoder)", "the module json.decoder) is not available"),
    ("import re\nprint(re.copyreg)", "is not available in scripts"),
])
def test_sandbox_refuses(code, why):
    r = sandbox.run(code, {}, lambda m, a: None)
    assert not r["ok"] and why in r["error"]


def test_sandbox_runs_and_limits():
    calls = []

    def handler(m, a):
        calls.append(m)
        if m == "curves":
            return [{"id": "c1", "attrs": {"lot": "K1"}}, {"id": "c2", "attrs": {"lot": "K2"}}]
        if m == "arrays":
            return {"x": [1, 2, 3]}
        raise ValueError("no such thing")

    code = """import statistics
cs = paillasse.curves()
print(len(cs), cs[0]['lot'], cs[0].id)
x = cs[0].arrays()['x']
paillasse.table('t', [{'mean': float(np.mean(x))}])
paillasse.set_attr('lot', 'M/K1', 'split', 'A')
paillasse.exclude(['c2'], 'bad')
paillasse.result(statistics.median([1, 2, 3]) * params['k'])
"""
    r = sandbox.run(code, {"k": 10}, handler)
    assert r["ok"], r
    assert r["stdout"] == "2 K1 c1\n" and r["result"] == 20 and r["tables"][0]["rows"] == [{"mean": 2.0}]
    assert [c["cmd"] for c in r["commands"]] == ["db.set", "curves.exclude"]
    assert calls == ["curves", "arrays"]
    # an API error is an exception at the script's line
    r = sandbox.run("x = 1\ny = paillasse.analyse('zzz')", {}, handler)
    assert r["error"] == "line 2: RuntimeError: no such thing"
    # the builtins the script did not get, and the file-system limits
    r = sandbox.run("print(__builtins__)", {}, handler)
    assert "not allowed" in r["error"]
    r = sandbox.run("while True:\n    pass", {}, handler, timeout_s=1.5)
    assert "time limit" in r["error"]
    r = sandbox.run("a = np.ones(10**10)", {}, handler)
    assert "MemoryError" in r["error"]
    # the numpy submodules scripts use stay reachable
    r = sandbox.run("import numpy as n\nprint(round(float(n.linalg.norm(n.ones(4))), 3), n.random.default_rng(1).random() < 1,"
                    " n.polynomial.polynomial.polyfit([0, 1, 2], [1, 3, 5], 1).round(3).tolist(), n.fft.fft([1, 0]).real.tolist())",
                    {}, handler)
    assert r["ok"] and r["stdout"] == "2.0 True [1.0, 2.0] [1.0, 1.0]\n", r


@pytest.fixture()
def client(cfg, tmp_path):
    with TestClient(create_app(cfg, SECRET, tmp_path / "nodist")) as c:
        yield c


def test_script_endpoint_and_library_api(client, truth):
    client.post("/api/workspaces", json={"name": "wf"}, headers=H)
    s = client.post("/api/workspaces/open", json={"name": "wf"}, headers=H).json()["session"]
    wafers = [{"lot": l, "wafer": "1"} for l in ("K2801", "K2802", "K2803")]
    r = client.post(f"/api/ws/{s}/load", json={"technology": "T28LP", "maskset": "M28A", "wafers": wafers,
                                               "test_plans": [{"name": "EM", "releases": "latest"}]}, headers=H).json()
    ids = [c["id"] for c in r["curves"]]
    code = """r = paillasse.analyse('em')
n = r['params']['n']
paillasse.result({'n': n['value'], 'lo': n['ci'][0], 'hi': n['ci'][1], 'lines': len(paillasse.curves(meas='R(t)'))})
"""
    out = client.post(f"/api/ws/{s}/script", json={"code": code, "ids": ids}, headers=H).json()
    assert out["ok"], out
    res = out["result"]
    assert res["lo"] <= truth["mechanisms"]["EM"]["n"] <= res["hi"] and res["lines"] == len(ids)
    # manual attributes sent by the client are what the script sees
    out = client.post(f"/api/ws/{s}/script", json={"code": "paillasse.result(sorted({c['split'] for c in paillasse.curves()}))",
                                                  "ids": ids[:2], "attrs": {ids[0]: {"split": "X"}}}, headers=H).json()
    assert "X" in out["result"]
    # library over HTTP: reference list, save, fork; shared only for administrators
    lst = client.get("/api/workflows", headers=H).json()
    assert {"mos-vt-ss-ion", "hci-qualification"} <= {w["name"] for w in lst["workflows"]} and lst["admin"] is False
    wf = client.get("/api/workflows/get", params={"folder": "reference", "name": "mos-vt-ss-ion"}, headers=H).json()
    assert client.post("/api/workflows/validate", json={"workflow": wf}, headers=H).json() == {"errors": []}
    assert client.post("/api/workflows/save", json={"folder": "shared", "workflow": wf}, headers=H).status_code == 400
    assert client.post("/api/workflows/save", json={"folder": "shared", "workflow": wf}, headers=ADMIN).json()["version"] == 1
    assert client.post("/api/workflows/fork", json={"folder": "shared", "name": wf["name"]}, headers=H).json()["version"] == 1
    assert client.get("/api/workflows/schema", headers=H).json()["$id"] == "paillasse-workflow/1"


def test_script_editor_check_and_api(client):
    """The script editor underlines what the sandbox refuses, by line, and completes the paillasse API."""
    r = client.post("/api/scripts/check", json={"code": "x = 1\nimport os\nprint(x.__class__)\n"}, headers=H).json()
    assert {e["line"] for e in r["errors"]} == {2, 3}
    assert any("import os is not allowed" in e["message"] for e in r["errors"])
    assert client.post("/api/scripts/check", json={"code": "def f(:\n"}, headers=H).json()["errors"][0]["line"] == 1
    assert client.post("/api/scripts/check", json={"code": "import numpy as np\nprint(np.pi)\n"}, headers=H).json() == {"errors": []}
    api = client.get("/api/scripts/api", headers=H).json()
    m = {x["name"]: x for x in api["methods"]}
    assert {"curves", "extract", "tag", "untag", "open_window", "table", "result"} <= set(m)
    assert m["extract"]["signature"] == "extract(recipe, ids=None, **params)" and "recipe" in m["extract"]["doc"]
    assert "numpy" in api["modules"] and "os" not in api["modules"]
