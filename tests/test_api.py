"""HTTP API through the identity check, as the proxy calls it (REQ-IT, REQ-API)."""
import json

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


def test_graphs_powerpoint_one_slide_per_graph(client):
    """File › Export graphs to PowerPoint: one slide per graph, titled with the graph's title;
    a window of several panels (wafer maps) is tiled on its slide, inside the slide."""
    import io
    import json

    import numpy as np
    from PIL import Image
    from pptx import Presentation

    def png(w, h):
        b = io.BytesIO()
        Image.fromarray(np.full((h, w, 3), 200, np.uint8)).save(b, "PNG")
        return b.getvalue()

    client.post("/api/workspaces", json={"name": "deck"}, headers=H)
    s = client.post("/api/workspaces/open", json={"name": "deck"}, headers=H).json()["session"]
    spec = {"kind": "graphs", "slides": [
        {"title": "Id–Vg by Vd", "images": ["a.png"], "caption": "abs(Id) vs Vg"},
        {"title": "Vt wafer maps", "images": [f"m{i}.png" for i in range(9)]},
        {"title": "Empty graph", "images": []}]}
    files = [("images", ("a.png", png(1200, 600), "image/png"))] + [("images", (f"m{i}.png", png(400, 400), "image/png")) for i in range(9)]
    r = client.post(f"/api/ws/{s}/report", data={"spec": json.dumps(spec)}, files=files, headers=H)
    assert r.status_code == 200 and "deck-graphs-" in r.headers["content-disposition"]
    prs = Presentation(io.BytesIO(r.content))
    assert [sl.shapes.title.text for sl in prs.slides] == ["Id–Vg by Vd", "Vt wafer maps", "Empty graph"]
    # the title spans the 16:9 slide (the default layouts are drawn for 4:3)
    assert all(sl.shapes.title.left + sl.shapes.title.width > prs.slide_width * 0.9 for sl in prs.slides)
    pics = [[sh for sh in sl.shapes if sh.shape_type == 13] for sl in prs.slides]
    assert [len(p) for p in pics] == [1, 9, 0]
    for sl in pics:
        for p in sl:
            assert p.left >= 0 and p.top >= prs.slide_height * 0.15 and p.left + p.width <= prs.slide_width and p.top + p.height <= prs.slide_height
    a = pics[0][0]
    assert abs(a.width / a.height - 2.0) < 0.01 and a.width > prs.slide_width * 0.8  # one graph fills the slide, not distorted
    assert len({(p.left, p.top) for p in pics[1]}) == 9  # a 3 × 3 grid


def test_preferences_saved_as_json_per_user(client, cfg):
    """View › Preferences: one preferences.json per user, in the user's folder."""
    assert client.get("/api/preferences", headers=H).json() == {}
    prefs = {"version": 1, "palette": ["#000000", "#E69F00"], "export": {"dpi": 300}}
    assert client.post("/api/preferences", json=prefs, headers=H).json() == {"ok": True}
    assert client.get("/api/preferences", headers=H).json() == prefs
    f = cfg.users_dir / "alice" / "preferences.json"
    assert json.loads(f.read_text("utf-8")) == prefs
    assert client.post("/api/preferences", json=[1, 2], headers=H).status_code == 400
    assert client.post("/api/preferences", content=b"x" * 70_000, headers={**H, "Content-Type": "application/json"}).status_code == 413
    f.write_text("{broken", "utf-8")  # a damaged file gives the defaults, never an error
    assert client.get("/api/preferences", headers=H).json() == {}


def test_user_recipes_api(client):
    """Save a recipe, try it on curves, extract with it, run it from a script; private to its author."""
    from test_recipes import ELR
    hb = {**H, "X-Remote-User": "bob"}
    lst = client.get("/api/recipes", headers=H).json()
    assert lst["SS"]["folder"] == "builtin" and lst["Vt_Y"]["folder"] == "reference"
    assert "d" in client.get("/api/recipes/functions", headers=H).json()["functions"]
    errs = client.post("/api/recipes/validate", json={"recipe": {**ELR, "result": "x["}}, headers=H).json()["errors"]
    assert errs and "result: syntax error" in errs[0]
    assert client.post("/api/recipes/save", json={"recipe": {**ELR, "result": "zz"}}, headers=H).status_code == 400
    assert client.post("/api/recipes/save", json={"folder": "shared", "recipe": ELR}, headers=H).status_code == 400
    assert client.post("/api/recipes/save", json={"recipe": ELR}, headers=H).json() == {"folder": "user", "name": "Vt_elr"}
    assert client.get("/api/recipes", headers=H).json()["Vt_elr"]["author"] == "alice"
    assert "Vt_elr" not in client.get("/api/recipes", headers=hb).json()

    client.post("/api/workspaces", json={"name": "rcp"}, headers=H)
    s = client.post("/api/workspaces/open", json={"name": "rcp"}, headers=H).json()["session"]
    r = client.post(f"/api/ws/{s}/load", json={"technology": "T28LP", "maskset": "M28A", "wafers": [{"lot": "K2801", "wafer": "1"}],
                                               "test_plans": [{"name": "PARAM_MOS", "releases": "latest"}]}, headers=H).json()
    ids = [c["id"] for c in r["curves"]]
    t = client.post(f"/api/ws/{s}/recipes/try", json={"recipe": ELR, "ids": ids}, headers=H).json()
    assert t["rows"] and all(x["value"] is not None for x in t["rows"]), [x["reason"] for x in t["rows"]][:5]
    assert t["rows"][0]["method"]["steps"][2]["name"] == "k"
    assert 0.2 < t["stats"]["median"] < 0.5
    ids_vg = [c["id"] for c in r["curves"] if c["attrs"]["meas"] == "Id(Vg)"][:10]
    e = client.post(f"/api/ws/{s}/extract", json={"recipe": "Vt_elr", "ids": ids_vg}, headers=H).json()
    assert e["unit"] == "V" and len(e["rows"]) == 10
    y = client.post(f"/api/ws/{s}/extract", json={"recipe": "Vt_Y", "ids": ids_vg}, headers=H).json()
    lin = {c["id"] for c in r["curves"] if c["attrs"].get("Vd") == 0.1}
    assert all(x["value"] is not None for x in y["rows"] if x["id"] in lin)
    # on a saturation curve the gm peak is at the end of the sweep: the fit window is empty, and the reason says so
    assert all("fewer than 2 points" in x["reason"] for x in y["rows"] if x["value"] is None)
    out = client.post(f"/api/ws/{s}/script", json={"code": "paillasse.result(len(paillasse.extract('Vt_elr')))", "ids": ids}, headers=H).json()
    assert out.get("result") == len(t["rows"]), out
    client.post("/api/recipes/delete", json={"name": "Vt_elr"}, headers=H)
    assert client.post(f"/api/ws/{s}/extract", json={"recipe": "Vt_elr", "ids": ids_vg}, headers=H).status_code == 400


def test_workspace_names_owners_and_private(client, cfg):
    """Names and owners come from the browser: none leaves the workspaces folder, a private
    workspace cannot be opened by another user, and a session id is not someone else's."""
    hb = {**H, "X-Remote-User": "bob"}
    for name in ("../evil", "a/b", ".hidden", "x\\y", " pad", ""):
        assert client.post("/api/workspaces", json={"name": name}, headers=H).status_code == 400, name
        r = client.post("/api/workspaces/upload", data={"name": name}, files={"file": ("w.paillasse", b"junk")}, headers=H)
        assert r.status_code in (400, 422), name
        assert client.post("/api/workspaces/open", json={"name": name}, headers=H).status_code in (400, 404)
    for owner in ("../alice", "zed", "/etc"):
        assert client.get("/api/workspaces/download", params={"owner": owner, "name": "x"}, headers=H).status_code == 404
        assert client.post("/api/workspaces/open", json={"owner": owner, "name": "x"}, headers=H).status_code in (400, 404)
    assert not (cfg.users_dir / "zed").exists() and not any(p.name == "evil.paillasse" for p in cfg.users_dir.rglob("*"))
    # a private workspace is as if it did not exist for another user
    assert client.post("/api/workspaces", json={"name": "secret"}, headers=H).json()["ok"]
    o = client.post("/api/workspaces/open", json={"name": "secret"}, headers=H).json()
    client.post(f"/api/ws/{o['session']}/meta", json={"private": "1"}, headers=H)
    assert client.post("/api/workspaces/open", json={"owner": "alice", "name": "secret", "readonly": True}, headers=hb).status_code == 404
    assert client.get("/api/workspaces/download", params={"owner": "alice", "name": "secret"}, headers=hb).status_code in (403, 404)
    # bob cannot take alice's session id: he gets a session of his own
    client.post(f"/api/ws/{o['session']}/meta", json={"private": "0"}, headers=H)
    ob = client.post("/api/workspaces/open", json={"owner": "alice", "name": "secret", "session": o["session"]}, headers=hb).json()
    assert ob["session"] != o["session"] and ob["readonly"]
    assert client.post(f"/api/ws/{o['session']}/meta", json={"title": "still mine"}, headers=H).json()["title"] == "still mine"


def test_report_survives_odd_tables_and_pictures():
    """A row longer than its columns, a table without columns, or bytes that are not a picture
    give a report with a note, not a server error."""
    import io

    from pptx import Presentation

    from paillasse.report import pptx_report

    spec = {"title": "t", "graphs": [{"title": "g", "image": "bad"}],
            "tables": [{"title": "long", "columns": ["a"], "rows": [[1, 2, 3], []]}, {"title": "empty", "columns": [], "rows": []}]}
    prs = Presentation(io.BytesIO(pptx_report.build(spec, {"bad": b"not a png"}, None)))
    texts = [sh.text_frame.text for sl in prs.slides for sh in sl.shapes if sh.has_text_frame]
    assert "(the picture could not be read)" in texts
    assert pptx_report.build_graphs({"slides": [{"title": "g", "images": ["bad"]}]}, {"bad": b"x"}, None)
