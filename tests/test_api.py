"""HTTP API through the identity check, as the proxy calls it (REQ-IT, REQ-API)."""

import pytest
from fastapi.testclient import TestClient

from conftest import SECRET
from paillasse.app import create_app


@pytest.fixture()
def client(cfg, tmp_path):
    with TestClient(create_app(cfg, SECRET, tmp_path / "nodist")) as c:
        yield c


H = {"X-Paillasse-Proxy": SECRET, "X-Remote-User": "alice"}


def test_identity_required(client):
    assert client.get("/api/session").status_code == 403
    assert client.get("/api/session", headers={"X-Remote-User": "alice"}).status_code == 403
    assert client.get("/api/session", headers={**H, "X-Remote-User": "mallory"}).status_code == 403
    r = client.get("/api/session", headers=H).json()
    assert r["user"] == "alice" and r["admin"] is False


def test_catalog_and_load(client):
    t = client.get("/api/catalog/technologies", headers=H).json()
    assert {x["name"] for x in t} >= {"T28LP", "T40HV"}
    w = client.get("/api/catalog/wafers", params={"technology": "T28LP", "maskset": "M28A"}, headers=H).json()
    assert "K2801" in {l["lot"] for l in w["lots"]}
    wafers = [{"lot": "K2801", "wafer": "1"}, {"lot": "K2801", "wafer": "2"}, {"lot": "K2801", "wafer": "3"}]
    tp = client.post("/api/catalog/testplans", json={"technology": "T28LP", "maskset": "M28A", "wafers": wafers}, headers=H).json()
    pm = next(p for p in tp["test_plans"] if p["name"] == "PARAM_MOS")
    assert [r["release"] for r in pm["releases"]] == ["r1", "r2"]  # two releases of one test plan
    assert client.post("/api/workspaces", json={"name": "api1"}, headers=H).json()["ok"]
    o = client.post("/api/workspaces/open", json={"name": "api1"}, headers=H).json()
    s = o["session"]
    r = client.post(f"/api/ws/{s}/load", json={"technology": "T28LP", "maskset": "M28A", "wafers": wafers[:1],
                                               "test_plans": [{"name": "PARAM_MOS", "releases": "latest"}]}, headers=H).json()
    assert r["curves"] and isinstance(r["flags"], dict)
    ids = [c["id"] for c in r["curves"][:3]]
    b = client.post(f"/api/ws/{s}/arrays", json={"ids": ids}, headers=H)
    assert b.status_code == 200 and len(b.content) > 1000
    e = client.post(f"/api/ws/{s}/extract", json={"recipe": "Vt_cc", "ids": [c["id"] for c in r["curves"] if c["attrs"]["meas"] == "Id(Vg)"][:20]}, headers=H).json()
    assert e["unit"] == "V" and len(e["rows"]) == 20
    # bob can open alice's workspace read-only and cannot write to it
    hb = {**H, "X-Remote-User": "bob"}
    ob = client.post("/api/workspaces/open", json={"owner": "alice", "name": "api1"}, headers=hb).json()
    assert ob["readonly"] and len(ob["curves"]) == len(r["curves"])
    assert client.post(f"/api/ws/{ob['session']}/load", json={}, headers=hb).status_code in (403, 423)
    # a session belongs to its user
    assert client.post(f"/api/ws/{s}/arrays", json={"ids": ids}, headers=hb).status_code in (403, 404)
    assert client.post(f"/api/ws/{s}/close", headers=H).json()["ok"]


def test_report(client):
    client.post("/api/workspaces", json={"name": "rep"}, headers=H)
    s = client.post("/api/workspaces/open", json={"name": "rep"}, headers=H).json()["session"]
    spec = {"title": "T", "graphs": [], "tables": [{"title": "t", "columns": ["a", "b"], "rows": [[1, 2]] * 20}],
            "jedec": [{"status": "ok", "text": "x", "clause": "JESD263 A.9", "provisional": True}], "conclusion": "c"}
    import json
    r = client.post(f"/api/ws/{s}/report", data={"spec": json.dumps(spec)}, headers=H)
    assert r.status_code == 200 and r.content[:2] == b"PK"
    from io import BytesIO
    from pptx import Presentation
    prs = Presentation(BytesIO(r.content))
    assert len(prs.slides) >= 6
