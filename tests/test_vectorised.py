"""Vectorised operations give the same results as the plain loops they replaced (kept here as
references), and the data path's caches and fast decode are exact."""

import numpy as np
import pytest

from paillasse.analysis import extract, stats
from paillasse.data.hdf5_reader import float32_as_written

rng = np.random.default_rng(7)


def ss_loop(vg, i, decades, min_points, lo, hi):
    best, best_k = None, None
    li = np.log10(np.maximum(i, 1e-30))
    for k in range(vg.size):
        # the window ends where the current (its running maximum) has risen `decades` above i[k]
        j = next((j for j in range(k, vg.size) if li[k:j + 1].max() >= li[k] + decades - 1e-12), None)
        if j is None:
            continue
        j = max(j, k + min_points - 1)
        if j >= vg.size:
            continue
        seg = slice(k, j + 1)
        if np.all(i[seg] > lo) and np.all(i[seg] < hi):
            slope = np.polyfit(vg[seg], li[seg], 1)[0]
            if slope > 0 and (best is None or slope > best):
                best, best_k = slope, k
    return best, best_k


def jump_loop(a, r, pers, up=True):
    ratio = a[1:] / np.maximum(a[:-1], 1e-300)
    out = []
    for k in np.nonzero(ratio >= r if up else ratio <= 1 / r)[0] + 1:
        tail = a[k:k + pers]
        if tail.size and (np.all(tail >= a[k - 1] * r) if up else np.all(tail <= a[k - 1] / r)):
            out.append(int(k))
    return out


@pytest.mark.parametrize("trial", range(40))
def test_subthreshold_slope_matches_the_loop(trial):
    n = int(rng.integers(10, 200))
    vg = np.linspace(-0.3, 1.3, n)
    i = 1e-13 + 1e-7 * 10 ** ((vg - 0.4) / rng.uniform(0.06, 0.1)) / (1 + 10 ** ((vg - 0.4) / 0.4))
    i *= 1 + rng.normal(0, 0.05, n)
    if trial % 3 == 0:  # a spike early in the sweep must not end later windows
        i[int(rng.integers(0, n // 3))] *= 1e4
    v = extract.subthreshold_slope(vg, i, i_max=1e-7)
    floor = float(np.median(np.sort(np.abs(i))[:3]))
    best, k = ss_loop(vg, np.abs(i), 1.0, 4, max(floor * 30, 1e-13), 1e-7)
    if best is None:
        assert not v.ok
    else:
        assert v.value == pytest.approx(1000 / best, rel=1e-6)
        assert v.method["Vg_from"] == vg[k]


def test_first_reach_matches_the_loop():
    for _ in range(50):
        a = rng.normal(0, 1, int(rng.integers(1, 80)))
        t = a + rng.uniform(-0.5, 2, a.size)
        want = [next((j for j in range(k, a.size) if a[j] >= t[k]), a.size) for k in range(a.size)]
        assert extract.first_reach(a, t).tolist() == want


@pytest.mark.parametrize("trial", range(40))
def test_jump_detection_matches_the_loop(trial):
    n = int(rng.integers(5, 120))
    a = 1e-9 * np.exp(rng.normal(0, 0.8, n))
    a[int(rng.integers(1, n)):] *= 30
    pers = int(rng.integers(1, 4))
    for up in (True, False):
        kind = "jump_up" if up else "jump_down"
        want = jump_loop(a, 5.0, pers, up)
        ev = extract.detect_event(np.arange(n, dtype=float) + 1, a, [{"kind": kind, "ratio": 5.0, "persistence": pers}],
                                  direction="up" if up else "down")
        assert (ev["index"] if ev["event"] else None) == (want[0] if want else None)
        last = extract.detect_event(np.arange(n, dtype=float) + 1, a, [{"kind": kind, "ratio": 5.0, "persistence": pers}],
                                    which="last", direction="up" if up else "down")
        assert (last["index"] if last["event"] else None) == (want[-1] if want else None)


def test_noise_detection_matches_the_loop():
    for _ in range(30):
        n = int(rng.integers(12, 150))
        a = 1e-9 * np.exp(np.concatenate([rng.normal(0, 0.01, n // 2), rng.normal(0, rng.choice([0.01, 0.5]), n - n // 2)]))
        w, q = 5, 4.0
        la = np.log10(a)
        dl = np.diff(la)

        def fires(k):  # the w steps ending at point k against the up to 2w steps before them
            win, before = dl[k - w:k], dl[max(0, k - 3 * w):k - w]
            if before.size < w:
                return False
            base = 1.4826 * np.median(np.abs(before - np.median(before))) + 1e-6
            return win.std() > q * base and win.std() > 0.05
        want = next((k for k in range(w, n) if fires(k)), None)
        ev = extract.detect_event(np.arange(n, dtype=float) + 1, a, [{"kind": "noise", "window": w, "ratio": q}])
        assert (ev["index"] if ev["event"] else None) == want


def test_plotting_positions_and_fdr_match_the_loops():
    for _ in range(20):
        n = int(rng.integers(2, 60))
        t, f = rng.weibull(1.5, n), rng.random(n) > 0.3
        o = np.argsort(t, kind="stable")
        s, xs, fs = 1.0, [], []
        for i in range(n):
            if f[o][i]:
                s_new = s * (n - i - 1) / (n - i)
                xs.append(t[o][i]); fs.append(1 - (s + s_new) / 2); s = s_new
        x2, f2 = stats.plotting_positions(t, f)
        assert np.allclose(x2, xs) and np.allclose(f2, fs)
        p = rng.random(n) ** 2
        adj, prev = np.empty(n), 1.0
        for rank in range(n, 0, -1):
            i = np.argsort(p)[rank - 1]
            prev = min(prev, p[i] * n / rank)
            adj[i] = prev
        assert np.allclose(stats.benjamini_hochberg(p), adj)


def test_float32_values_read_as_written():
    vals = [rng.normal(size=20000), 10.0 ** rng.uniform(-40, 38, 20000), np.round(rng.normal(size=20000), 3),
            [0.1, 1.1, 2e-13, 0.0, -0.0, np.inf, -np.inf, np.nan, 1e-45, 3.4e38, 1.0000001, 0.3]]
    for v in vals:
        raw = np.asarray(v).astype(np.float32)
        got, want = float32_as_written(raw), raw.astype(str).astype("f8")
        assert np.array_equal(got, want, equal_nan=True) and np.array_equal(np.signbit(got), np.signbit(want))
    assert float32_as_written(np.array([0.1], np.float32))[0] == 0.1


def test_curve_metas_cached_and_refreshed_when_curves_are_added(tmp_path):
    from paillasse.workspace import store
    from paillasse.data.hdf5_reader import Curve
    p = tmp_path / "w.sqlite"
    store.create(p, "alice", "w")
    import sqlite3, threading
    h = store.Handle(owner="alice", name="w", user="alice", session="s", readonly=False, ref_path=p, work_path=p,
                     conn=sqlite3.connect(p, check_same_thread=False))
    mk = lambda i: Curve(f"c{i}", {"lot": "A"}, {"x": np.arange(3.0), "y": np.arange(3.0) * i}, {"x": "V", "y": "A"}, "x", "y",
                         {"file": "f.h5", "hash": "h"})
    h.add_curves("L1", [mk(1), mk(2)])
    m1 = h.curve_metas()
    assert len(m1) == 2 and h.curve_metas() is m1  # parsed once
    h.add_curves("L2", [mk(3)])
    assert len(h.curve_metas()) == 3 and set(h.metas_by_id()) == {"c1", "c2", "c3"}
    h.curves_cache.clear()
    arrs = h.arrays_many(["c1", "c3", "nope"])
    assert set(arrs) == {"c1", "c3"} and arrs["c3"]["y"].tolist() == [0.0, 3.0, 6.0]
