"""PowerPoint report (REQ-REP-001..005) with the neutral template, or a company template
dropped in config/template.pptx. Tables are native, editable PowerPoint tables."""

from __future__ import annotations

import io
from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.util import Emu, Inches, Pt

STATUS_COLOUR = {"ok": RGBColor(0x1B, 0x7F, 0x3B), "warning": RGBColor(0xB2, 0x5E, 0x00), "info": RGBColor(0x33, 0x55, 0x99)}


def _prs(template: Path | None) -> Presentation:
    if template and template.exists():
        return Presentation(str(template))
    prs = Presentation()
    prs.slide_width, prs.slide_height = Inches(13.333), Inches(7.5)
    prs.neutral = True  # python-pptx's default layouts are drawn for 4:3: titles are re-placed
    return prs


def _layout(prs, *names, fallback=5):
    for lay in prs.slide_layouts:
        if lay.name in names:
            return lay
    return prs.slide_layouts[min(fallback, len(prs.slide_layouts) - 1)]


def _title_only(prs, title: str):
    s = prs.slides.add_slide(_layout(prs, "Title Only", fallback=5))
    if s.shapes.title is not None:
        t = s.shapes.title
        t.text = title
        t.text_frame.paragraphs[0].font.size = Pt(28)
        if getattr(prs, "neutral", False):
            t.left, t.top, t.width, t.height = Inches(0.4), Inches(0.25), prs.slide_width - Inches(0.8), Inches(0.9)
    return s


def _bullets(slide, lines: list[tuple[str, RGBColor | None]], top=1.5, size=14):
    prs_w = slide.part.package.presentation_part.presentation.slide_width
    tb = slide.shapes.add_textbox(Inches(0.6), Inches(top), prs_w - Inches(1.2), Inches(5.5))
    tf = tb.text_frame
    tf.word_wrap = True
    for i, (text, colour) in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.text = text
        p.font.size = Pt(size)
        if colour is not None:
            p.font.color.rgb = colour
    return tb


def _table(slide, columns: list[str], rows: list[list], top=1.4):
    columns = list(columns) or [""]
    rows = [(list(r) + [None] * len(columns))[:len(columns)] for r in rows]  # one cell per column
    prs_w = slide.part.package.presentation_part.presentation.slide_width
    width = prs_w - Inches(1.2)
    height = Inches(0.3) * (len(rows) + 1)
    shape = slide.shapes.add_table(len(rows) + 1, len(columns), Inches(0.6), Inches(top), width, height)
    t = shape.table
    for j, c in enumerate(columns):
        t.cell(0, j).text = str(c)
    for i, r in enumerate(rows, start=1):
        for j, v in enumerate(r):
            t.cell(i, j).text = _fmt(v)
    for row in t.rows:
        for cell in row.cells:
            for p in cell.text_frame.paragraphs:
                p.font.size = Pt(11)
    return shape


def _fmt(v) -> str:
    if v is None:
        return "—"
    if isinstance(v, float):
        return f"{v:.4g}"
    if isinstance(v, (list, tuple)):
        return " – ".join(_fmt(x) for x in v)
    return str(v)


def _picture(slide, img: bytes, left=0, top=0):
    """A picture, or None when the bytes are not an image (the slide then says so)."""
    try:
        return slide.shapes.add_picture(io.BytesIO(img), left, top)
    except Exception:
        _bullets(slide, [("(the picture could not be read)", None)], top=3.2)
        return None


def _place(slide, prs, imgs: list[bytes], top=Inches(1.3), bottom=Inches(0.5)):
    """Pictures tiled on a slide (one fills it; several in a grid of equal cells), each scaled
    to its cell without distortion and centred."""
    n = len(imgs)
    cols = 1 if n == 1 else 2 if n <= 4 else 3 if n <= 9 else 4
    rows = -(-n // cols)
    left, gap = Inches(0.4), Inches(0.1)
    area_w, area_h = prs.slide_width - 2 * left, prs.slide_height - top - bottom
    cw, ch = (area_w - gap * (cols - 1)) / cols, (area_h - gap * (rows - 1)) / rows
    for i, img in enumerate(imgs):
        r, c = divmod(i, cols)
        pic = _picture(slide, img)
        if pic is None:
            continue
        ratio = min(cw / pic.width, ch / pic.height)
        pic.width, pic.height = Emu(int(pic.width * ratio)), Emu(int(pic.height * ratio))
        pic.left = int(left + c * (cw + gap) + (cw - pic.width) / 2)
        pic.top = int(top + r * (ch + gap) + (ch - pic.height) / 2)


def build_graphs(spec: dict, images: dict[str, bytes], template: Path | None) -> bytes:
    """One slide per graph: the slide's title is the graph's title, its picture(s) fill the
    slide (a window with several panels, such as wafer maps per wafer, is tiled on its slide).
    spec = {"slides": [{"title", "images": [file names], "caption"?}]}"""
    prs = _prs(template)
    for g in spec.get("slides", []):
        s = _title_only(prs, g.get("title") or "Graph")
        imgs = [images[n] for n in g.get("images", []) if n in images]
        if imgs:
            _place(s, prs, imgs, bottom=Inches(0.6) if g.get("caption") else Inches(0.3))
        else:
            _bullets(s, [("(no picture: the window had nothing to draw)", None)], top=3.2)
        if g.get("caption"):
            _bullets(s, [(g["caption"], None)], top=7.0, size=10)
    out = io.BytesIO()
    prs.save(out)
    return out.getvalue()


def build(spec: dict, images: dict[str, bytes], template: Path | None) -> bytes:
    prs = _prs(template)
    ctx = spec.get("context", {})
    # title slide with the data context
    s = prs.slides.add_slide(_layout(prs, "Title Slide", fallback=0))
    if s.shapes.title is not None:
        s.shapes.title.text = spec.get("title", "Paillasse report")
    sub = [ph for ph in s.placeholders if ph.placeholder_format.idx == 1]
    ctx_text = " · ".join(f"{k}: {', '.join(map(str, v)) if isinstance(v, list) else v}" for k, v in ctx.items() if v)
    if sub:
        sub[0].text = f"{ctx_text}\n{spec.get('author', '')} — {spec.get('date', '')}"
    # data and cleaning
    s = _title_only(prs, "Data and cleaning")
    lines = [(f"Curves loaded: {spec.get('n_curves', 0)}", None)]
    for k, v in ctx.items():
        lines.append((f"{k}: {', '.join(map(str, v)) if isinstance(v, list) else v}", None))
    cl = spec.get("cleaning", {})
    lines.append((f"Excluded by rule: " + (", ".join(f"{k} {v}" for k, v in cl.get("by_rule", {}).items()) or "none"), None))
    lines.append((f"Manual exclusions: {cl.get('manual', 0)} · deletions: {cl.get('deleted', 0)}", None))
    _bullets(s, lines)
    # one slide per graph
    for g in spec.get("graphs", []):
        s = _title_only(prs, g.get("title", "Graph"))
        img = images.get(g.get("image", ""))
        pic = _picture(s, img, Inches(0.6), Inches(1.3)) if img else None
        if pic is not None:
            prs_w, prs_h = prs.slide_width, prs.slide_height
            max_w, max_h = prs_w - Inches(1.2), prs_h - Inches(1.8)
            ratio = min(max_w / pic.width, max_h / pic.height)
            pic.width, pic.height = Emu(int(pic.width * ratio)), Emu(int(pic.height * ratio))
            pic.left = int((prs_w - pic.width) / 2)
        if g.get("caption"):
            _bullets(s, [(g["caption"], None)], top=6.8, size=11)
    # native tables (split in pages of 14 rows)
    for t in spec.get("tables", []):
        rows = t.get("rows", [])
        for start in range(0, max(len(rows), 1), 14):
            page = rows[start : start + 14]
            title = t.get("title", "Table") + (f" ({start // 14 + 1})" if len(rows) > 14 else "")
            s = _title_only(prs, title)
            _table(s, t.get("columns") or [], page)
    # JEDEC compliance
    checks = spec.get("jedec", [])
    if checks:
        s = _title_only(prs, "JEDEC compliance")
        _bullets(s, [(f"[{c['status']}] {c['text']}" + (f"  ({c['clause']})" if c.get("clause") else "")
                      + ("  · provisional" if c.get("provisional") else ""), STATUS_COLOUR.get(c["status"]))
                     for c in checks], size=13)
    # conclusion and provenance
    s = _title_only(prs, "Conclusion")
    _bullets(s, [(spec.get("conclusion") or "(no comment)", None)], size=16)
    s = _title_only(prs, "Provenance")
    prov = spec.get("provenance", {})
    _bullets(s, [(f"{k}: {v}", None) for k, v in prov.items()] +
             [(f"source {src['path']}  sha256 {src['hash'][:16]}…", None) for src in spec.get("sources", [])[:12]], size=11)
    out = io.BytesIO()
    prs.save(out)
    return out.getvalue()
