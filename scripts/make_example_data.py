"""Writes the example HDF5 files (examples/hdf5) and their true values (examples/hdf5/truth.json).

The app has no built-in data: it reads HDF5 files. This script made the example files that
ship with it, from a fixed seed; it is not part of the app and does not run at start-up.
Run it only to change the examples, then commit the files:

    .venv/bin/python scripts/make_example_data.py            (writes examples/hdf5)
    .venv/bin/python scripts/make_example_data.py --check    (the committed files match the script)

Some sets are spread over several files on purpose (one file per wafer, stress voltage,
temperature or gate bias), as test benches often write them: loading must combine them.

File layout (the one the HDF5 mapping in config/hdf5_mapping.json expects):

    <technology>/<maskset>/<lot>_<test plan>_<release>[_<part>].h5
      root attrs: technology, maskset, lot, test_plan, release
      /W01                  attrs: wafer, comment ("split=HVT dose=2e13")
        /X+1Y-2             attrs: die_x, die_y
          /<device>         attrs: meas, device, type, W, L, ...; datasets with a 'unit' attr
"""

from __future__ import annotations

import json
import math
import shutil
from dataclasses import dataclass, field
from pathlib import Path

import sys

import h5py
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
EXAMPLES = ROOT / "examples" / "hdf5"

K_B = 8.617333262e-5  # eV/K
PHI_T = 0.0256926  # kT/q at 25 °C, V

SEED = 20261207

# ---------------------------------------------------------------- catalogue

CATALOGUE = {
    "T28LP": {"M28A": {"lots": ["K2801", "K2802", "K2803"], "full": True}},
    "T40HV": {"M40A": {"lots": ["H4001"], "full": False}},
}
# Sets written as several files (same lot, test plan and release): how they are split
SPLIT = {("K2801", "PARAM_MOS", "r1"): "wafer", ("K2802", "TDDB_CVS", "r1"): "voltage",
         ("K2803", "EM", "r1"): "temperature", ("K2801", "BTI", "r1"): "bias",
         **{(lot, "TDDB_CVS_TA", "r1"): "temperature" for lot in ("K2801", "K2802", "K2803")}}
WAFERS = [1, 2, 3]
# Process split per wafer, written in the wafer comment (REQ-DATA-012)
WAFER_COMMENTS = {1: "split=REF", 2: "split=HVT dose=2e13", 3: "split=REF note: edge scratch"}
SPLIT_DVT = {"REF": 0.0, "HVT": 0.040}
# Test plan releases: r1 measured wafers 1-2, r2 measured wafers 2-3 (wafer 2 has both)
RELEASES = {"r1": [1, 2], "r2": [2, 3]}
# Lot factors used by every reliability mechanism (per-lot offsets), relative to the first lot
LOT_FACTORS = [1.0, 2.23, 0.55]

GEOMETRY = json.loads((ROOT / "server" / "paillasse" / "defaults" / "wafer_geometry.json").read_text())


def norm_quantiles(n: int) -> np.ndarray:
    from scipy.stats import norm
    return norm.ppf((np.arange(n) + 0.5) / n)


def die_grid(maskset: str, edge_mm: float = 3.0) -> list[tuple[int, int]]:
    """Dies fully inside the wafer minus the edge exclusion, from the wafer geometry."""
    g = GEOMETRY[maskset]
    r = g["diameter_mm"] / 2 - edge_mm
    w, h = g["die_w_mm"], g["die_h_mm"]
    out = []
    n = int(r // min(w, h)) + 2
    for ix in range(-n, n + 1):
        for iy in range(-n, n + 1):
            cx, cy = ix * w + g["offset_x_mm"], iy * h + g["offset_y_mm"]
            corners = [(cx + sx * w / 2, cy + sy * h / 2) for sx in (-1, 1) for sy in (-1, 1)]
            if all(math.hypot(x, y) <= r for x, y in corners):
                out.append((ix, iy))
    return out


# ---------------------------------------------------------------- MOS model

@dataclass
class MosParams:
    vt: float  # EKV threshold at Vd = 0 (V)
    n: float  # slope factor
    beta: float  # mu*Cox*W/L (A/V^2)
    theta: float  # mobility degradation (1/V)
    dibl: float  # V/V
    ileak: float  # off-state floor (A)


def ekv_id(vg, vd, p: MosParams):
    """EKV-like drain current, valid from weak to strong inversion."""
    vg = np.asarray(vg, float)
    vd = np.asarray(vd, float)
    vt = p.vt - p.dibl * vd
    nphi = p.n * PHI_T

    def f(v):
        return np.log1p(np.exp(np.clip(v / 2, -80, 80))) ** 2

    i_s = 2 * p.n * p.beta * PHI_T**2
    i = i_s * (f((vg - vt) / nphi) - f((vg - vt - p.n * vd) / nphi))
    i = i / (1 + p.theta * np.maximum(vg - vt, 0))
    return i + p.ileak * (1 + vd)


def recipe_truth(p: MosParams, vd_lin: float, vd_sat: float, vdd: float, w_um: float, l_um: float) -> dict:
    """True values of the recipes, from the noise-free model on a fine grid (1 mV)."""
    from paillasse.analysis import extract

    vg = np.arange(-0.2, 1.2 + 1e-9, 0.001)
    i_lin = ekv_id(vg, vd_lin, p) - p.ileak * (1 + vd_lin)  # without the floor
    i_sat = ekv_id(vg, vd_sat, p) - p.ileak * (1 + vd_sat)
    vt_gm = extract.vt_max_gm(vg, i_lin, vd_lin)
    vt_cc = extract.vt_constant_current(vg, i_lin, w_um, l_um)
    vt_cc_sat = extract.vt_constant_current(vg, i_sat, w_um, l_um)
    return {
        "Vth_model": p.vt - p.dibl * vd_lin,
        "Vt_maxgm": vt_gm.value,
        "Vt_cc": vt_cc.value,
        "Vt_cc_sat": vt_cc_sat.value,
        "DIBL_mV_per_V": 1000 * (vt_cc.value - vt_cc_sat.value) / (vd_sat - vd_lin),
        "SS_mV_dec": 1000 * p.n * PHI_T * math.log(10),
        "Ion": float(ekv_id(vdd, vd_sat, p) - p.ileak * (1 + vd_sat)),
        "Ioff": float(ekv_id(0.0, vd_sat, p)),  # with the leakage floor: what is measured
    }


# ---------------------------------------------------------------- writer helpers

def _ds(g: h5py.Group, name: str, data, unit: str):
    d = g.create_dataset(name, data=np.asarray(data, dtype="f4"), track_times=False)
    d.attrs["unit"] = unit
    return d


def _attrs(g, **kw):
    for k, v in kw.items():
        g.attrs[k] = v


class Parts:
    """The file(s) of one set: a single file, or one per part when the set is split (SPLIT)."""

    def __init__(self, out: Path, tech, maskset, lot, plan, release="r1", **root_attrs):
        self.base = out / tech / maskset / f"{lot}_{plan}_{release}"
        self.base.parent.mkdir(parents=True, exist_ok=True)
        self.split = SPLIT.get((lot, plan, release))
        self.attrs = dict(technology=tech, maskset=maskset, lot=lot, test_plan=plan, release=release, **root_attrs)
        self.files: dict = {}

    def file(self, part: str = "") -> h5py.File:
        key = part if self.split else ""
        if key not in self.files:
            f = self.files[key] = h5py.File(f"{self.base}_{key}.h5" if key else f"{self.base}.h5", "w", libver="latest")
            _attrs(f, **self.attrs)
            if key:
                _attrs(f, part=f"{self.split} {part}")
        return self.files[key]

    def wafer(self, part: str, w: int) -> h5py.Group:
        gw = self.file(part).require_group(f"W{w:02d}")
        _attrs(gw, wafer=w, comment=WAFER_COMMENTS.get(w, ""))
        return gw

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        for f in self.files.values():
            f.close()


@dataclass
class Truth:
    seed: int
    devices: dict = field(default_factory=dict)  # key "<lot>/W<w>/<die>/<device>/<release>" -> values
    bad: dict = field(default_factory=dict)  # same key -> defect kind
    mechanisms: dict = field(default_factory=dict)
    hts: dict = field(default_factory=dict)  # HTS / stress voiding: true changes per device


# ---------------------------------------------------------------- generator

class Generator:
    def __init__(self, out_dir: Path, seed: int = SEED):
        self.out = Path(out_dir)
        self.seed = seed
        self.rng = np.random.default_rng(seed)
        self.truth = Truth(seed=seed)

    # -- Parametric test plan (PARAM_MOS) -------------------------------------
    def param_file(self, tech, maskset, lot_index, lot, release, full: bool):
        rng = self.rng
        by_wafer = SPLIT.get((lot, "PARAM_MOS", release)) == "wafer"
        stem = self.out / tech / maskset / f"{lot}_PARAM_MOS_{release}"
        stem.parent.mkdir(parents=True, exist_ok=True)
        dies = die_grid(maskset)
        hv = tech == "T40HV"
        vds = (0.1, 2.5, 5.0) if hv else (0.1, 0.55, 1.1)  # Id(Vg) at three drain voltages
        vdd = 5.0 if hv else 1.1
        vg = np.round(np.arange(-0.2, (5.6 if hv else 1.2) + 1e-9, 0.1 if hv else 0.025), 6)
        geoms = [(1.0, 0.5), (1.0, 0.1), (1.0, 0.06)] if not hv else [(10.0, 2.0), (10.0, 1.0), (10.0, 0.6)]
        lot_dvt = [0.0, 0.012, -0.008][lot_index]
        files = {}

        def out_file(w):
            key = w if by_wafer else 0
            if key not in files:
                path = Path(f"{stem}_W{w:02d}.h5") if by_wafer else Path(f"{stem}.h5")
                f = files[key] = h5py.File(path, "w", libver="latest")
                _attrs(f, technology=tech, maskset=maskset, lot=lot, test_plan="PARAM_MOS", release=release,
                       wafer_diameter_mm=GEOMETRY[maskset]["diameter_mm"], generator_seed=self.seed)
                if by_wafer:
                    _attrs(f, part=f"wafer {w}")
            return files[key]

        try:
            for w in RELEASES[release]:
                f = out_file(w)
                comment = WAFER_COMMENTS[w]
                split = comment.split()[0].split("=")[1]
                gw = f.create_group(f"W{w:02d}")
                _attrs(gw, wafer=w, comment=comment)
                # wafer-level systematic: radial Vt bowl
                wafer_dvt = SPLIT_DVT[split] + lot_dvt + rng.normal(0, 0.004)
                for (ix, iy) in dies:
                    gd = gw.create_group(f"X{ix:+d}Y{iy:+d}")
                    _attrs(gd, die_x=ix, die_y=iy)
                    radial = 0.004 * (ix * ix + iy * iy) / 9
                    date = f"2026-11-{10 + w + RELEASES[release].index(w):02d}"
                    devices = [(f"NMOS_W{wd:g}_L{ld:g}", wd, ld, None) for wd, ld in geoms]
                    if full:
                        devices += [(f"NMOS_W1_L0.1_P{s}", 1.0, 0.1, s) for s in "AB"]
                    for name, wd, ld, side in devices:
                        # Pelgrom: sigma(Vt) = A_vt / sqrt(2 W L) per device, A_vt = 3 mV.um
                        dvt_local = rng.normal(0, 0.003 / math.sqrt(2 * wd * ld))
                        if hv:
                            vt0 = 0.75 + 0.05 * math.exp(-(ld - 0.6) / 0.5)
                            p = MosParams(vt=vt0 + wafer_dvt + radial + dvt_local, n=1.45 + rng.normal(0, 0.01),
                                          beta=80e-6 * wd / ld, theta=0.15, dibl=0.004 / ld, ileak=2e-13)
                        else:
                            # short-channel roll-off around the L = 0.1 um reference (Vth 0.316 V at Vd = 0.1 V)
                            dibl = 0.006 / ld
                            rolloff = 0.035 * (math.exp(-ld / 0.04) - math.exp(-2.5)) / (1 - math.exp(-2.5))
                            vt0 = 0.316 + dibl * 0.1 - rolloff
                            p = MosParams(vt=vt0 + wafer_dvt + radial + dvt_local, n=1.352 + rng.normal(0, 0.008),
                                          beta=300e-6 * wd / ld, theta=0.9, dibl=dibl, ileak=5e-13)
                        key = f"{lot}/W{w:02d}/X{ix:+d}Y{iy:+d}/{name}/{release}"
                        vgs = np.concatenate([vg for _ in vds])
                        vdd_arr = np.concatenate([np.full(vg.size, v) for v in vds])
                        i = ekv_id(vgs, vdd_arr, p)
                        noise_rel, floor = 0.003, 2e-13
                        defect = None
                        u = rng.random()
                        if full and u < 0.025:
                            defect, noise_rel = "noise", 0.35
                        elif full and u < 0.035:
                            defect = "open"
                        elif full and u < 0.042:
                            defect = "short"
                        if defect == "open":
                            i = np.full_like(i, 1e-13)
                        if defect == "short":
                            i = vdd_arr / 2.0e3 + 1e-4
                        meas = i * (1 + noise_rel * rng.standard_normal(i.size)) + floor * rng.standard_normal(i.size)
                        ig = 1e-12 * np.exp(vgs / 0.4) * (1 + 0.05 * rng.standard_normal(i.size))
                        if defect == "short":
                            ig = ig + 1e-5
                        g = gd.create_group(name)
                        _attrs(g, meas="Id(Vg)", device=name, type="NMOS", W=wd, L=ld, T=25.0, date=date,
                               Vd_steps=np.array(vds), points_per_step=vg.size)
                        if side:
                            _attrs(g, pair=f"P1", side=side)
                        _ds(g, "Vg", vgs, "V")
                        _ds(g, "Vd", vdd_arr, "V")
                        _ds(g, "Id", meas, "A")
                        _ds(g, "Ig", ig, "A")
                        if defect:
                            self.truth.bad[key] = defect
                        t = recipe_truth(p, vds[0], vds[-1], vdd, wd, ld)
                        t["Vd_steps"] = list(vds)
                        t.update(lot=lot, wafer=w, split=split, W=wd, L=ld)
                        self.truth.devices[key] = t
                    if full:
                        self._param_extras(gd, rng, date)
        finally:
            for f in files.values():
                f.close()
        return stem

    def _param_extras(self, gd, rng, date):
        """Id(Vd), C(V), Kelvin resistor and diode on each die of full masksets."""
        p = MosParams(vt=0.33 + rng.normal(0, 0.005), n=1.35, beta=300e-6 * 10, theta=0.9, dibl=0.0112, ileak=5e-13)
        vd = np.round(np.arange(0, 1.1 + 1e-9, 0.05), 6)
        vgs = (0.6, 0.9, 1.2)
        g = gd.create_group("NMOS_W1_L0.1_IDVD")
        _attrs(g, meas="Id(Vd)", device="NMOS_W1_L0.1_IDVD", type="NMOS", W=1.0, L=0.1, T=25.0, date=date)
        _ds(g, "Vd", np.tile(vd, len(vgs)), "V")
        _ds(g, "Vg", np.repeat(vgs, vd.size), "V")
        idv = np.concatenate([ekv_id(v, vd, p) for v in vgs])
        _ds(g, "Id", idv * (1 + 0.003 * rng.standard_normal(idv.size)), "A")
        # C(V) at two frequencies, split given by attributes (method "attributes")
        v = np.round(np.arange(-2, 2 + 1e-9, 0.1), 6)
        cox, vfb = 2.0e-12, -0.9 + rng.normal(0, 0.01)
        cs = []
        for fr in (1e4, 1e5):
            c = cox * (0.35 + 0.65 / (1 + np.exp((v - vfb) / 0.18)) + 0.65 * (1 / (1 + np.exp(-(v - 0.4) / 0.15))) * (1 if fr < 5e4 else 0.05))
            cs.append(c * (1 + 0.002 * rng.standard_normal(v.size)))
        g = gd.create_group("MOSCAP_100x100")
        _attrs(g, meas="C(V)", device="MOSCAP_100x100", type="MOSCAP", W=100.0, L=100.0, T=25.0, date=date,
               f_steps=np.array([1e4, 1e5]), points_per_step=v.size)
        _ds(g, "V", np.tile(v, 2), "V")
        _ds(g, "C", np.concatenate(cs), "F")
        _ds(g, "G", np.concatenate(cs) * 1e3, "S")
        # Kelvin resistor
        r = 125.0 * (1 + rng.normal(0, 0.01))
        i = np.linspace(-1e-3, 1e-3, 21)
        g = gd.create_group("RES_KELVIN_W2_L50")
        _attrs(g, meas="R", device="RES_KELVIN_W2_L50", type="RES", W=2.0, L=50.0, structure="kelvin", T=25.0, date=date)
        _ds(g, "I", i, "A")
        _ds(g, "V", r * i + 2e-6 * rng.standard_normal(i.size), "V")
        # Diode
        vf = np.round(np.arange(0, 0.9 + 1e-9, 0.02), 6)
        i_d = 1e-14 * (np.exp(vf / (1.02 * PHI_T)) - 1)
        i_d = np.where(i_d > 1e-4, 1e-4 + (i_d - 1e-4) * 0.02, i_d)
        g = gd.create_group("DIODE_NP_10x10")
        _attrs(g, meas="I(V)", device="DIODE_NP_10x10", type="DIODE", W=10.0, L=10.0, T=25.0, date=date)
        _ds(g, "V", vf, "V")
        _ds(g, "I", np.abs(i_d * (1 + 0.003 * rng.standard_normal(vf.size))) + 1e-14, "A")

    # -- TDDB CVS --------------------------------------------------------------
    def tddb_cvs(self, tech, maskset, lots):
        rng = self.rng
        beta, gamma, eta_ref, v_ref = 2.0, 7.0, 500.0, 3.8
        voltages, n_per, t_end, temp, area = (3.6, 3.8, 4.0), 40, 5000.0, 125.0, 1e-5
        t = np.logspace(-1, math.log10(t_end), 160)
        dies = die_grid(maskset)
        truth = {"model": "Weibull, exponential V acceleration, per-lot offsets",
                 "beta": beta, "gamma_per_V": gamma, "eta_ref_s": eta_ref, "V_ref": v_ref,
                 "lot_factors": dict(zip(lots, LOT_FACTORS)), "T_C": temp, "area_cm2": area, "t_end_s": t_end,
                 "devices": {}}
        for li, lot in enumerate(lots):
            with Parts(self.out, tech, maskset, lot, "TDDB_CVS", wafer_diameter_mm=GEOMETRY[maskset]["diameter_mm"],
                       generator_seed=self.seed) as parts:
                k = 0
                for v in voltages:
                    gw = parts.wafer(f"{v:.1f}V", 1)
                    eta = eta_ref * math.exp(-gamma * (v - v_ref)) * LOT_FACTORS[li]
                    for j in range(n_per):
                        ix, iy = dies[k % len(dies)]
                        k += 1
                        gd = gw.require_group(f"X{ix:+d}Y{iy:+d}")
                        _attrs(gd, die_x=ix, die_y=iy)
                        tbd = eta * (-math.log(1 - rng.random())) ** (1 / beta)
                        i0 = 1e-9 * math.exp(3 * (v - v_ref))
                        i = i0 * (1 + 0.15 * (t / eta) ** 0.3) * (1 + 0.02 * rng.standard_normal(t.size))
                        bd = t >= tbd
                        i = np.where(bd, 1e-3 * (1 + 0.001 * rng.standard_normal(t.size)), i)
                        name = f"CAP_V{v:.1f}_{j:02d}"
                        g = gd.create_group(name)
                        _attrs(g, meas="I(t)", device=name, type="GOX", V_stress=v, T=temp, area_cm2=area,
                               compliance_A=1e-3, stress="CVS", date="2026-10-20")
                        _ds(g, "t", t, "s")
                        _ds(g, "I", i, "A")
                        idx = int(np.argmax(bd)) if bd.any() else None
                        truth["devices"][f"{lot}/W01/X{ix:+d}Y{iy:+d}/{name}"] = {
                            "tbd_true": tbd, "t_event": float(t[idx]) if idx is not None else None,
                            "censored": idx is None, "V": v, "lot": lot}
        self.truth.mechanisms["TDDB_CVS"] = truth

    # -- TDDB CVS at several temperatures and areas (full factorial) ------------
    def tddb_cvs_ta(self, tech, maskset, lots):
        """TDDB_CVS_TA: 3 lots × 3 temperatures × 3 areas × 3 voltages, 15 capacitors per cell, one
        file per lot and oven temperature. Weibull with a common beta, exponential voltage
        acceleration, Arrhenius temperature acceleration and Poisson area scaling:
            eta = eta_ref · exp(-gamma (V - V_ref)) · exp(Ea/k (1/T - 1/T_ref)) · (A/A_ref)^(-1/beta) · lot factor
        A few capacitors are broken before the first point (initial failures) and a few blow open
        after breaking down (the current jumps, then drops: a fuse)."""
        rng = np.random.default_rng(self.seed + 2027)  # its own stream: the other files do not change
        beta, gamma, ea, eta_ref, v_ref, t_ref, a_ref = 2.0, 7.0, 0.6, 500.0, 3.8, 105.0, 1e-4
        voltages, temps, areas, n_per = (3.6, 3.8, 4.0), (25.0, 105.0, 150.0), (1e-5, 1e-4, 1e-3), 15
        t_end = {25.0: 2e5, 105.0: 5e4, 150.0: 1e4}
        p_initial, p_fuse = 0.01, 0.03
        dies = die_grid(maskset)
        truth = {"model": "Weibull, exponential V acceleration, Arrhenius T acceleration, Poisson area scaling, per-lot offsets",
                 "beta": beta, "gamma_per_V": gamma, "Ea_eV": ea, "eta_ref_s": eta_ref, "V_ref": v_ref, "T_ref_C": t_ref,
                 "area_ref_cm2": a_ref, "lot_factors": dict(zip(lots, LOT_FACTORS)), "voltages": list(voltages),
                 "temperatures_C": list(temps), "areas_cm2": list(areas), "t_end_s": {f"{k:g}": v for k, v in t_end.items()},
                 "devices": {}}
        for li, lot in enumerate(lots):
            with Parts(self.out, tech, maskset, lot, "TDDB_CVS_TA", wafer_diameter_mm=GEOMETRY[maskset]["diameter_mm"],
                       generator_seed=self.seed) as parts:
                for temp in temps:
                    t = np.logspace(-1, math.log10(t_end[temp]), 160)
                    gw = parts.wafer(f"{temp:g}C", 2)
                    k = 0
                    for area in areas:
                        for v in voltages:
                            eta = (eta_ref * math.exp(-gamma * (v - v_ref)) * math.exp(ea / K_B * (1 / (temp + 273.15) - 1 / (t_ref + 273.15)))
                                   * (area / a_ref) ** (-1 / beta) * LOT_FACTORS[li])
                            for j in range(n_per):
                                ix, iy = dies[k % len(dies)]
                                k += 1
                                gd = gw.require_group(f"X{ix:+d}Y{iy:+d}")
                                _attrs(gd, die_x=ix, die_y=iy)
                                u = rng.random()
                                initial = u < p_initial
                                tbd = 0.0 if initial else eta * (-math.log(1 - rng.random())) ** (1 / beta)
                                fuse = (not initial) and rng.random() < p_fuse
                                i0 = 1e-9 * (area / a_ref) * math.exp(3 * (v - v_ref)) * math.exp(0.02 * (temp - t_ref))
                                i = i0 * (1 + 0.15 * (t / eta) ** 0.3) * (1 + 0.02 * rng.standard_normal(t.size))
                                bd = t >= tbd
                                i = np.where(bd, 1e-3 * (1 + 0.001 * rng.standard_normal(t.size)), i)
                                t_fuse = None
                                if fuse and bd.any():
                                    first = int(np.argmax(bd))
                                    if first + 6 < t.size:  # blows open a few points after the breakdown
                                        t_fuse = float(t[first + 5])
                                        i = np.where(t >= t_fuse, 1e-11 * (1 + 0.05 * rng.standard_normal(t.size)), i)
                                name = f"CAP_T{temp:g}_A{area:.0e}_V{v:.1f}_{j:02d}"
                                g = gd.create_group(name)
                                _attrs(g, meas="I(t)", device=name, type="GOX", V_stress=v, T=temp, area_cm2=area,
                                       compliance_A=1e-3, stress="CVS", date="2026-11-16")
                                _ds(g, "t", t, "s")
                                _ds(g, "I", i, "A")
                                idx = int(np.argmax(bd)) if bd.any() else None
                                status = "initial" if initial else "censored" if idx is None else "jump then drop" if t_fuse else "jump"
                                truth["devices"][f"{lot}/W02/X{ix:+d}Y{iy:+d}/{name}"] = {
                                    "tbd_true": tbd, "t_event": float(t[idx]) if idx is not None else None, "status": status,
                                    "t_fuse": t_fuse, "censored": idx is None, "V": v, "T": temp, "area": area, "lot": lot}
        self.truth.mechanisms["TDDB_CVS_TA"] = truth

    # -- TDDB CCS (V(t) under constant current) --------------------------------
    def tddb_ccs(self, tech, maskset, lots):
        rng = self.rng
        beta, eta, j_stress, area = 2.0, 800.0, 0.05, 1e-5
        t = np.logspace(-1, 4, 150)
        truth = {"beta": beta, "eta_s": eta, "lot_factors": dict(zip(lots, LOT_FACTORS)), "J_A_cm2": j_stress, "devices": {}}
        for li, lot in enumerate(lots):
            path = self.out / tech / maskset / f"{lot}_TDDB_CCS_r1.h5"
            with h5py.File(path, "w", libver="latest") as f:
                _attrs(f, technology=tech, maskset=maskset, lot=lot, test_plan="TDDB_CCS", release="r1")
                gw = f.create_group("W03")
                _attrs(gw, wafer=3, comment=WAFER_COMMENTS[3])
                for j in range(30):
                    gd = gw.require_group(f"X{j % 5 - 2:+d}Y{j // 5 - 3:+d}")
                    _attrs(gd, die_x=j % 5 - 2, die_y=j // 5 - 3)
                    tbd = eta * LOT_FACTORS[li] * (-math.log(1 - rng.random())) ** (1 / beta)
                    v = 4.2 - 0.05 * np.log10(1 + t) + 0.005 * rng.standard_normal(t.size)
                    v = np.where(t >= tbd, 0.8 + 0.02 * rng.standard_normal(t.size), v)
                    name = f"CAP_CCS_{j:02d}"
                    g = gd.create_group(name)
                    _attrs(g, meas="V(t)", device=name, type="GOX", J_stress=j_stress, I_stress=j_stress * area,
                           T=125.0, area_cm2=area, stress="CCS", date="2026-10-22")
                    _ds(g, "t", t, "s")
                    _ds(g, "V", v, "V")
                    truth["devices"][f"{lot}/W03/{name}"] = {"tbd_true": tbd, "Qbd_true": tbd * j_stress}
        self.truth.mechanisms["TDDB_CCS"] = truth

    # -- Voltage ramps ---------------------------------------------------------
    def ramps(self, tech, maskset, lots):
        rng = self.rng
        v = np.round(np.arange(0, 10 + 1e-9, 0.05), 6)
        truth = {"VBD_mean": 7.05, "VBD_sigma": 0.15, "devices": {}}
        for lot in lots:
            path = self.out / tech / maskset / f"{lot}_RAMP_r1.h5"
            with h5py.File(path, "w", libver="latest") as f:
                _attrs(f, technology=tech, maskset=maskset, lot=lot, test_plan="RAMP", release="r1")
                gw = f.create_group("W02")
                _attrs(gw, wafer=2, comment=WAFER_COMMENTS[2])
                for j in range(40):
                    gd = gw.require_group(f"X{j % 6 - 3:+d}Y{j // 6 - 3:+d}")
                    _attrs(gd, die_x=j % 6 - 3, die_y=j // 6 - 3)
                    vbd = rng.normal(7.05, 0.15)
                    i = 1e-12 * np.exp(v / 0.8) * (1 + 0.02 * rng.standard_normal(v.size))
                    i = np.where(v >= vbd, 1e-3, np.minimum(i, 1e-3))
                    name = f"CAP_RAMP_{j:02d}"
                    g = gd.create_group(name)
                    _attrs(g, meas="I(V) ramp", device=name, type="GOX", T=25.0, area_cm2=1e-5, compliance_A=1e-3,
                           ramp_rate_V_s=0.5, date="2026-10-18")
                    _ds(g, "V", v, "V")
                    _ds(g, "I", i, "A")
                    hit = v[v >= vbd]
                    truth["devices"][f"{lot}/W02/{name}"] = {"VBD_true": vbd, "V_event": float(hit[0]) if hit.size else None}
        self.truth.mechanisms["RAMP"] = truth

    # -- EM, HCI, BTI, NVM (data for later milestones) --------------------------
    def em(self, tech, maskset, lots):
        rng = self.rng
        sigma, n_black, ea, t50_ref = 0.3, 2.0, 0.85, 200.0  # hours at (j_ref, T_ref)
        conds = [(2.0, 300.0), (2.0, 325.0), (3.0, 300.0)]  # MA/cm2, °C
        t = np.linspace(0, 1000, 201)  # h
        truth = {"sigma": sigma, "n": n_black, "Ea_eV": ea, "t50_ref_h": t50_ref, "j_ref": 2.0, "T_ref_C": 300.0,
                 "lot_factors": dict(zip(lots, LOT_FACTORS)), "criterion_dR_pct": 10.0, "devices": {}}
        for li, lot in enumerate(lots):
            with Parts(self.out, tech, maskset, lot, "EM") as parts:
                for (j, temp) in conds:
                    gd = parts.wafer(f"{temp:g}C", 1).require_group("X+0Y+0")
                    _attrs(gd, die_x=0, die_y=0)
                    af = (j / 2.0) ** -n_black * math.exp(ea / K_B * (1 / (temp + 273.15) - 1 / 573.15))
                    # stratified lognormal sample (shuffled normal quantiles): realistic scatter whose
                    # sample statistics stay close to the true model, so analyses can be checked against it
                    zs = rng.permutation(norm_quantiles(20))
                    for k in range(20):
                        tf = t50_ref * LOT_FACTORS[li] * af * math.exp(sigma * zs[k])
                        r0 = 10.0 * (1 + 0.01 * rng.standard_normal())
                        r = r0 * (1 + 0.1 * np.clip(t / tf, 0, None) ** 2)
                        r = np.where(t > tf * 1.05, r0 * 50, r) * (1 + 0.001 * rng.standard_normal(t.size))
                        name = f"EM_j{j:g}_T{temp:g}_{k:02d}"
                        g = gd.create_group(name)
                        _attrs(g, meas="R(t)", device=name, type="EM_LINE", j_MA_cm2=j, T=temp, material="Cu")
                        _ds(g, "t", t, "h")
                        _ds(g, "R", r, "Ohm")
                        truth["devices"][f"{lot}/W01/X+0Y+0/{name}"] = {"tf_true": tf, "j": j, "T": temp}
        self.truth.mechanisms["EM"] = truth

    def hci(self, tech, maskset, lots):
        rng = self.rng
        b, n_kin, tau_ref, v_ref = 55.3, 0.45, 1e4, 2.0
        t = np.logspace(0, 4, 25)
        truth = {"model": "Takeda tau = tau0 exp(B/Vd)", "B_V": b, "n": n_kin, "tau_ref_s": tau_ref,
                 "V_ref": v_ref, "criterion_pct": 10.0, "lot_factors": dict(zip(lots, LOT_FACTORS))}
        for li, lot in enumerate(lots):
            path = self.out / tech / maskset / f"{lot}_HCI_r1.h5"
            with h5py.File(path, "w", libver="latest") as f:
                _attrs(f, technology=tech, maskset=maskset, lot=lot, test_plan="HCI", release="r1")
                gw = f.create_group("W01")
                _attrs(gw, wafer=1, comment=WAFER_COMMENTS[1])
                gd = gw.create_group("X+1Y+0")
                _attrs(gd, die_x=1, die_y=0)
                for vd in (1.6, 1.8, 2.0):
                    tau = tau_ref * math.exp(b * (1 / vd - 1 / v_ref)) * LOT_FACTORS[li]
                    for k in range(5):
                        d = 10.0 * (t / (tau * math.exp(0.1 * rng.standard_normal()))) ** n_kin
                        name = f"NMOS_HCI_Vd{vd:g}_{k}"
                        g = gd.create_group(name)
                        _attrs(g, meas="Idsat(t)", device=name, type="NMOS", W=1.0, L=0.1, Vd_stress=vd, Vg_stress=vd / 2,
                               T=25.0)
                        _ds(g, "t", t, "s")
                        _ds(g, "Idsat", 6e-4 * (1 - d / 100) * (1 + 0.0005 * rng.standard_normal(t.size)), "A")
        self.truth.mechanisms["HCI"] = truth

    def bti(self, tech, maskset, lots):
        rng = self.rng
        a, gamma, n_kin, ea = 2.0e-5, 3.0, 0.17, 0.12  # V: about 40 mV after 1e4 s at -2 V
        ts = np.logspace(0, 4, 20)
        tr = np.logspace(-3, 3, 13)
        truth = {"A": a, "gamma_per_V": gamma, "n": n_kin, "Ea_eV": ea, "recovery_frac_per_dec": 0.06}
        for lot in lots:
            with Parts(self.out, tech, maskset, lot, "BTI") as parts:
                for vg in (-1.6, -1.8, -2.0):
                    gd = parts.wafer(f"Vg{vg:g}", 1).require_group("X-1Y+0")
                    _attrs(gd, die_x=-1, die_y=0)
                    for temp in (125.0,):
                        for k in range(4):
                            dv = a * math.exp(gamma * abs(vg)) * ts**n_kin * math.exp(-ea / K_B * (1 / (temp + 273.15) - 1 / 398.15))
                            dv *= math.exp(0.05 * rng.standard_normal())
                            rec = dv[-1] * (1 - 0.06 * np.log10(1 + tr / 1e-3))
                            name = f"PMOS_NBTI_Vg{vg:g}_{k}"
                            g = gd.create_group(name)
                            _attrs(g, meas="dVt(t)", device=name, type="PMOS", W=1.0, L=0.1, Vg_stress=vg, T=temp)
                            _ds(g, "t", np.concatenate([ts, ts[-1] + tr]), "s")
                            _ds(g, "dVt", np.concatenate([dv, rec]) * 1e3, "mV")
                            _ds(g, "phase", np.concatenate([np.zeros(ts.size), np.ones(tr.size)]), "")
        self.truth.mechanisms["BTI"] = truth

    def nvm(self, tech, maskset, lots):
        rng = self.rng
        cyc = np.unique(np.round(np.logspace(0, 5, 26)))
        ea = 1.1
        truth = {"retention_Ea_eV": ea, "endurance_window_close_V_per_dec": 0.08}
        for lot in lots[:1]:
            path = self.out / tech / maskset / f"{lot}_NVM_r1.h5"
            with h5py.File(path, "w", libver="latest") as f:
                _attrs(f, technology=tech, maskset=maskset, lot=lot, test_plan="NVM", release="r1")
                gw = f.create_group("W01")
                _attrs(gw, wafer=1, comment=WAFER_COMMENTS[1])
                gd = gw.create_group("X+0Y+1")
                _attrs(gd, die_x=0, die_y=1)
                for cell in range(16):
                    par = "odd" if cell % 2 else "even"
                    close = 0.08 * np.log10(cyc) + (0.01 if par == "odd" else 0)
                    g = gd.create_group(f"CELL_{cell:02d}_END")
                    _attrs(g, meas="Vt(cycles)", device=f"CELL_{cell:02d}", type="FG", cell=cell, parity=par, T=25.0)
                    _ds(g, "cycles", cyc, "")
                    _ds(g, "Vt_prog", 5.0 - close + 0.02 * rng.standard_normal(cyc.size), "V")
                    _ds(g, "Vt_erase", 1.0 + close + 0.02 * rng.standard_normal(cyc.size), "V")
                    for temp in (150.0, 200.0, 250.0):
                        tb = np.logspace(0, 3, 10)
                        k = 0.02 * math.exp(-ea / K_B * (1 / (temp + 273.15) - 1 / 523.15))
                        g = gd.create_group(f"CELL_{cell:02d}_BAKE_{temp:g}")
                        _attrs(g, meas="Vt(bake)", device=f"CELL_{cell:02d}", type="FG", cell=cell, parity=par,
                               bake_T=temp, history="fresh", state="prog")
                        _ds(g, "t_bake", tb, "h")
                        _ds(g, "Vt", 5.0 - 0.5 * np.log10(1 + k * tb) + 0.01 * rng.standard_normal(tb.size), "V")
        self.truth.mechanisms["NVM"] = truth

    # -- Foreign lab set and own-file example -----------------------------------
    def foreign(self):
        """A 'foreign lab' Id(Vg) set: other names (VGATE, IDRAIN in mA), Vd = 50 mV as an attribute."""
        rng = self.rng
        path = self.out / "T28LP" / "M28A" / "EXT01_LABX_IDVG_r1.h5"
        vg = np.round(np.arange(0, 1.2 + 1e-9, 0.02), 6)
        with h5py.File(path, "w", libver="latest") as f:
            _attrs(f, technology="T28LP", maskset="M28A", lot="EXT01", test_plan="LABX_IDVG", release="r1", lab="LabX")
            gw = f.create_group("W05")
            _attrs(gw, wafer=5, comment="split=REF source=LabX")
            for k in range(8):
                gd = gw.create_group(f"X{k % 3 - 1:+d}Y{k // 3 - 1:+d}")
                _attrs(gd, die_x=k % 3 - 1, die_y=k // 3 - 1)
                p = MosParams(vt=0.33 + rng.normal(0, 0.006), n=1.352, beta=300e-6 * 10, theta=0.9, dibl=0.0112, ileak=5e-13)
                g = gd.create_group("N_10_01")
                _attrs(g, meas="IDVG_LABX", device="N_10_01", type="NMOS", W=1.0, L=0.1, VDRAIN=0.05, TEMP=25.0)
                _ds(g, "VGATE", vg, "V")
                _ds(g, "IDRAIN", ekv_id(vg, 0.05, p) * 1e3 * (1 + 0.003 * rng.standard_normal(vg.size)), "mA")

    def run(self) -> Truth:
        if self.out.exists():
            shutil.rmtree(self.out)
        self.out.mkdir(parents=True)
        for tech, masks in CATALOGUE.items():
            for maskset, info in masks.items():
                for li, lot in enumerate(info["lots"]):
                    for rel in RELEASES:
                        self.param_file(tech, maskset, li, lot, rel, info["full"])
                if info["full"]:
                    self.tddb_cvs(tech, maskset, info["lots"])
                    self.tddb_cvs_ta(tech, maskset, info["lots"])
                    self.tddb_ccs(tech, maskset, info["lots"])
                    self.ramps(tech, maskset, info["lots"])
                    self.em(tech, maskset, info["lots"])
                    self.hci(tech, maskset, info["lots"])
                    self.bti(tech, maskset, info["lots"])
                    self.nvm(tech, maskset, info["lots"])
        self.foreign()
        self.hts("T28LP", "M28A", "K2804")
        truth = {"seed": self.seed, "devices": self.truth.devices, "bad": self.truth.bad,
                 "mechanisms": self.truth.mechanisms, "hts": self.truth.hts}
        (self.out / "truth.json").write_text(json.dumps(truth, indent=1))
        return self.truth


# HTS / stress voiding (bake at 250 °C): the same devices measured before (t0) and after 168 h.
# The devices that fail, per parameter (die index in die_grid order, wafer): far beyond the
# usual criteria (10 % or 2 decades), the others far within.
HTS_FAIL = {"Vt_cc": [(1, 4), (2, 17)], "Ioff": [(1, 9), (2, 3)], "Cmax": [(2, 11)],
            "R": [(1, 2), (1, 20), (2, 6), (2, 14)]}
HTS_OPEN_VIA = (2, 14)  # a via chain open after the bake
HTS_RETEST = (1, 7)  # its Id(Vg) measured open at t168h (probe contact), measured again in a retest file
# an accidental rename: in the after file of wafer 2 the via chain is written under another name,
# so its devices only match once the two names are associated in the configuration
HTS_RENAMED = {2: ("VIA_M1M2_1000", "VIA_M1M2_1k")}


def _hts_generate(self, tech, maskset, lot):
    """K2804_HTS_t0.h5, then K2804_HTS_t168h_W01.h5 and _W02.h5 (one file per wafer) and
    K2804_HTS_t168h_retest.h5 (one device measured again). Same devices on both sides, but the
    via chain of wafer 2 is named VIA_M1M2_1k after the bake (HTS_RENAMED)."""
    rng = np.random.default_rng(self.seed + 168)  # its own stream: the other files do not change
    dies = die_grid(maskset)
    folder = self.out / tech / maskset
    vg = np.round(np.arange(-0.2, 1.2 + 1e-9, 0.025), 6)
    vds = (0.1, 1.1)
    v_cv = np.round(np.arange(-2, 2 + 1e-9, 0.1), 6)
    i_r = np.linspace(-1e-4, 1e-4, 11)
    base = dict(technology=tech, maskset=maskset, lot=lot, test_plan="HTS", stress="bake 250C")
    t0 = h5py.File(folder / f"{lot}_HTS_t0.h5", "w", libver="latest")
    _attrs(t0, **base, release="t0", readout_h=0)
    after = {}
    for w in (1, 2):
        after[w] = h5py.File(folder / f"{lot}_HTS_t168h_W{w:02d}.h5", "w", libver="latest")
        _attrs(after[w], **base, release="t168h", readout_h=168, part=f"wafer {w}")
    retest = h5py.File(folder / f"{lot}_HTS_t168h_retest.h5", "w", libver="latest")
    _attrs(retest, **base, release="t168h", readout_h=168, part="retest")
    fails = {(w, d): [k for k, l in HTS_FAIL.items() if (w, d) in l] for w in (1, 2) for d in range(len(dies))}

    def die_group(f, w, ix, iy):
        gw = f.require_group(f"W{w:02d}")
        _attrs(gw, wafer=w, comment=WAFER_COMMENTS[w])
        gd = gw.require_group(f"X{ix:+d}Y{iy:+d}")
        _attrs(gd, die_x=ix, die_y=iy)
        return gd

    def write_mos(gd, p, date, extra=0.0, open_=False):
        vgs = np.concatenate([vg for _ in vds])
        vda = np.concatenate([np.full(vg.size, v) for v in vds])
        # extra: off-state leakage added by the bake at Vd = 1.1 V, growing as Vd² (GIDL-like),
        # so the low-Vd curve (and its Vt) hardly changes
        i = np.full(vgs.size, 1e-13) if open_ else ekv_id(vgs, vda, p) + extra * (vda / vds[-1]) ** 2
        g = gd.create_group("NMOS_W1_L0.1")
        _attrs(g, meas="Id(Vg)", device="NMOS_W1_L0.1", type="NMOS", W=1.0, L=0.1, T=25.0, date=date,
               Vd_steps=np.array(vds), points_per_step=vg.size)
        _ds(g, "Vg", vgs, "V")
        _ds(g, "Vd", vda, "V")
        _ds(g, "Id", i * (1 + 0.002 * rng.standard_normal(i.size)) + 2e-14 * rng.standard_normal(i.size), "A")

    def write_cap(gd, cox, vfb, date):
        g = gd.create_group("MOSCAP_100x100")
        _attrs(g, meas="C(V)", device="MOSCAP_100x100", type="MOSCAP", W=100.0, L=100.0, T=25.0, date=date,
               f_steps=np.array([1e4, 1e5]), points_per_step=v_cv.size)
        cs = []
        for fr in (1e4, 1e5):
            c = cox * (0.35 + 0.65 / (1 + np.exp((v_cv - vfb) / 0.18))
                       + 0.65 * (1 / (1 + np.exp(-(v_cv - 0.4) / 0.15))) * (1 if fr < 5e4 else 0.05))
            cs.append(c * (1 + 0.001 * rng.standard_normal(v_cv.size)))
        _ds(g, "V", np.tile(v_cv, 2), "V")
        _ds(g, "C", np.concatenate(cs), "F")

    def write_via(gd, r, date, name="VIA_M1M2_1000"):
        g = gd.create_group(name)
        _attrs(g, meas="R", device=name, type="VIACHAIN", vias=1000, T=25.0, date=date)
        _ds(g, "I", i_r, "A")
        _ds(g, "V", r * i_r * (1 + 0.0005 * rng.standard_normal(i_r.size)), "V")

    try:
        for w in (1, 2):
            for d, (ix, iy) in enumerate(dies):
                key = f"{lot}/W{w:02d}/X{ix:+d}Y{iy:+d}"
                fl = fails[(w, d)]
                radial = 0.004 * (ix * ix + iy * iy) / 9
                p0 = MosParams(vt=0.329 + SPLIT_DVT[WAFER_COMMENTS[w].split()[0].split("=")[1]] + radial + rng.normal(0, 0.004),
                               n=1.352 + rng.normal(0, 0.008), beta=300e-6 * 10, theta=0.9, dibl=0.06, ileak=5e-13)
                dvt = 0.045 + rng.normal(0, 0.003) if "Vt_cc" in fl else rng.normal(0.003, 0.002)
                ioff_dec = 2.8 + rng.normal(0, 0.2) if "Ioff" in fl else rng.normal(0.15, 0.08)
                p1 = MosParams(**{**p0.__dict__, "vt": p0.vt + dvt})
                ioff0 = float(ekv_id(0.0, vds[-1], p0))
                leak = max(ioff0 * 10 ** ioff_dec - float(ekv_id(0.0, vds[-1], p1)), 0.0)
                cox0 = 2.0e-12 * (1 + rng.normal(0, 0.01))
                vfb = -0.9 + rng.normal(0, 0.01)
                c_pct = -22 + rng.normal(0, 2) if "Cmax" in fl else rng.normal(-0.5, 0.4)
                r0 = 1000.0 * (1 + rng.normal(0, 0.02))
                r_pct = 35 + rng.normal(0, 4) if "R" in fl else rng.normal(2, 1)
                r1 = 1e9 if (w, d) == HTS_OPEN_VIA else r0 * (1 + r_pct / 100)
                write_mos(die_group(t0, w, ix, iy), p0, "2026-11-20")
                write_cap(die_group(t0, w, ix, iy), cox0, vfb, "2026-11-20")
                write_via(die_group(t0, w, ix, iy), r0, "2026-11-20")
                ga = die_group(after[w], w, ix, iy)
                write_mos(ga, p1, "2026-11-28", leak, open_=(w, d) == HTS_RETEST)
                write_cap(ga, cox0 * (1 + c_pct / 100), vfb, "2026-11-28")
                write_via(ga, r1, "2026-11-28", HTS_RENAMED.get(w, ("", "VIA_M1M2_1000"))[1])
                if (w, d) == HTS_RETEST:
                    write_mos(die_group(retest, w, ix, iy), p1, "2026-11-29", leak)
                t_0 = recipe_truth(p0, vds[0], vds[-1], 1.1, 1.0, 0.1)
                t_1 = recipe_truth(p1, vds[0], vds[-1], 1.1, 1.0, 0.1)
                self.truth.hts[key] = {
                    "Vt_cc_pct": 100 * (t_1["Vt_cc"] - t_0["Vt_cc"]) / abs(t_0["Vt_cc"]),
                    "Ioff_dec": math.log10((t_1["Ioff"] + leak) / t_0["Ioff"]),
                    "Cmax_pct": c_pct, "R_pct": 100 * (r1 / r0 - 1), "fails": fl + (["R"] if (w, d) == HTS_OPEN_VIA and "R" not in fl else []),
                    "retest": (w, d) == HTS_RETEST, "open_via": (w, d) == HTS_OPEN_VIA,
                    "renamed_after": dict([HTS_RENAMED[w]]) if w in HTS_RENAMED else {}}
    finally:
        for f in [t0, retest, *after.values()]:
            f.close()


Generator.hts = _hts_generate


def generate(out_dir: Path = EXAMPLES, seed: int = SEED) -> Path:
    Generator(out_dir, seed).run()
    return Path(out_dir) / "truth.json"


def contents(root: Path) -> dict:
    """Everything in the HDF5 files of a folder (attributes and data), to compare two folders."""
    out = {}
    for p in sorted(Path(root).rglob("*.h5")):
        items = {}
        with h5py.File(p, "r") as f:
            items["/"] = {k: np.asarray(v).tolist() for k, v in f.attrs.items()}

            def visit(name, obj):
                a = {k: np.asarray(v).tolist() for k, v in obj.attrs.items()}
                items[name] = (a, obj[()].tolist()) if isinstance(obj, h5py.Dataset) else a

            f.visititems(visit)
        out[p.relative_to(root).as_posix()] = items
    return out


def close(a, b, rel: float = 1e-6) -> bool:
    """Equal structures, numbers within rel (maths libraries differ in the last bits between systems)."""
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(close(a[k], b[k], rel) for k in a)
    if isinstance(a, (list, tuple)) and isinstance(b, (list, tuple)):
        return len(a) == len(b) and all(close(x, y, rel) for x, y in zip(a, b))
    if isinstance(a, float) or isinstance(b, float):
        try:
            return math.isclose(float(a), float(b), rel_tol=rel, abs_tol=1e-30) or (math.isnan(a) and math.isnan(b))
        except (TypeError, ValueError):
            return False
    return a == b


def main() -> None:
    import argparse
    import tempfile

    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", type=Path, default=EXAMPLES)
    ap.add_argument("--check", action="store_true", help="regenerate in a temporary folder and compare with --out")
    a = ap.parse_args()
    if not a.check:
        generate(a.out)
        n = len(list(a.out.rglob("*.h5")))
        size = sum(p.stat().st_size for p in a.out.rglob("*")) / 1e6
        print(f"{n} files, {size:.1f} MB, in {a.out}")
        return
    with tempfile.TemporaryDirectory() as tmp:
        generate(Path(tmp))
        same = close(contents(Path(tmp)), contents(a.out)) and \
            close(json.loads((Path(tmp) / "truth.json").read_text()), json.loads((a.out / "truth.json").read_text()))
    print("the example files match the script" if same else "the example files differ from the script: regenerate them")
    sys.exit(0 if same else 1)


if __name__ == "__main__":
    main()
