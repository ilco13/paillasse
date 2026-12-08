"""Statistics engine (REQ-STAT-001..006).

Maximum likelihood with right-censoring for Weibull and lognormal life data, written as
location-scale models on log time:  ln t = mu(covariates, group) + s * z,
with z standard smallest-extreme-value (Weibull, s = 1/beta) or standard normal (lognormal).

- One model shared by all groups (lots or splits): same shape and same acceleration;
  each group gets its own offset on the log time scale (per-lot offsets).
- Wald intervals from the observed information, a likelihood-ratio interval for the shape,
  and a warning when the two disagree.
- Model selection by AIC, with the runner-up shown.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy import optimize, stats

ACCEL = {
    # g(V) on ln(eta): each returns d(ln eta) relative to V_ref, parameter p
    "exponential": lambda v, vref, p: -p * (v - vref),
    "power": lambda v, vref, p: -p * np.log(v / vref),
    "1/V": lambda v, vref, p: p * (1 / v - 1 / vref),
}
ACCEL_LABEL = {"exponential": "γ (1/V)", "power": "n", "1/V": "G (V)"}


def _z_logpdf_logsf(dist: str, z):
    if dist == "weibull":
        ez = np.exp(np.clip(z, -700, 700))
        return z - ez, -ez
    return stats.norm.logpdf(z), stats.norm.logsf(z)


def quantile_z(dist: str, p: float) -> float:
    return math.log(-math.log(1 - p)) if dist == "weibull" else float(stats.norm.ppf(p))


@dataclass
class LifeData:
    t: np.ndarray  # event or censoring times
    failed: np.ndarray  # bool
    group: np.ndarray  # int group index
    v: np.ndarray  # stress covariate (may be all equal)
    groups: list  # group names


def _unpack(theta, ng, has_acc):
    log_s = theta[0]
    a = theta[1 : 1 + ng]
    p = theta[1 + ng] if has_acc else 0.0
    return log_s, a, p


def negloglik(theta, d: LifeData, dist: str, accel: str | None, vref: float) -> float:
    ng = len(d.groups)
    log_s, a, p = _unpack(theta, ng, accel is not None)
    s = math.exp(log_s)
    mu = a[d.group] + (ACCEL[accel](d.v, vref, p) if accel else 0.0)
    lt = np.log(d.t)
    z = (lt - mu) / s
    lpdf, lsf = _z_logpdf_logsf(dist, z)
    ll = np.where(d.failed, lpdf - log_s - lt, lsf)
    return -float(np.sum(ll))


def _hessian(f, x, h=1e-4):
    n = x.size
    H = np.zeros((n, n))
    fx = f(x)
    for i in range(n):
        for j in range(i, n):
            ei = np.zeros(n)
            ej = np.zeros(n)
            ei[i] = h
            ej[j] = h
            if i == j:
                H[i, i] = (f(x + ei) - 2 * fx + f(x - ei)) / h**2
            else:
                H[i, j] = H[j, i] = (f(x + ei + ej) - f(x + ei - ej) - f(x - ei + ej) + f(x - ei - ej)) / (4 * h * h)
    return H


@dataclass
class Fit:
    dist: str
    accel: str | None
    vref: float
    theta: np.ndarray
    cov: np.ndarray
    nll: float
    data: LifeData

    @property
    def k(self) -> int:
        return self.theta.size

    @property
    def aic(self) -> float:
        return 2 * self.k + 2 * self.nll

    @property
    def shape(self) -> float:
        s = math.exp(self.theta[0])
        return 1 / s if self.dist == "weibull" else s

    def shape_ci(self, level=0.95):
        z = stats.norm.ppf(0.5 + level / 2)
        se = math.sqrt(max(self.cov[0, 0], 0))
        lo, hi = self.theta[0] - z * se, self.theta[0] + z * se
        if self.dist == "weibull":
            return math.exp(-hi), math.exp(-lo)
        return math.exp(lo), math.exp(hi)

    def log_quantile(self, p: float, group: int, v: float, area_ratio: float = 1.0):
        """ln t_p for a group at stress v, with Poisson area scaling (Weibull) A_test/A_use = area_ratio."""
        ng = len(self.data.groups)

        def f(th):
            log_s, a, pp = _unpack(th, ng, self.accel is not None)
            s = math.exp(log_s)
            mu = a[group] + (ACCEL[self.accel](np.array(v), self.vref, pp) if self.accel else 0.0)
            if self.dist == "weibull":
                mu = mu + s * math.log(area_ratio)  # eta_use = eta * (A_test/A_use)^(1/beta)
            return float(mu + s * quantile_z(self.dist, p))

        return f(self.theta), self._grad(f)

    def _grad(self, f, h=1e-6):
        g = np.zeros(self.theta.size)
        for i in range(self.theta.size):
            e = np.zeros(self.theta.size)
            e[i] = h
            g[i] = (f(self.theta + e) - f(self.theta - e)) / (2 * h)
        return g

    def ci_log(self, val, grad, level=0.95):
        z = stats.norm.ppf(0.5 + level / 2)
        se = math.sqrt(max(float(grad @ self.cov @ grad), 0))
        return val - z * se, val + z * se, se


def fit(d: LifeData, dist: str = "weibull", accel: str | None = None, vref: float | None = None) -> Fit:
    ng = len(d.groups)
    vref = float(np.median(d.v)) if vref is None else vref
    lt = np.log(d.t)
    a0 = []
    for gi in range(ng):
        m = d.group == gi
        a0.append(float(np.mean(lt[m])) + 0.5 if m.any() else float(np.mean(lt)))
    x0 = np.array([math.log(0.5)] + a0 + ([0.0] if accel else []))

    def f(th):
        return negloglik(th, d, dist, accel, vref)

    res = optimize.minimize(f, x0, method="BFGS", options={"gtol": 1e-7, "maxiter": 2000})
    res = optimize.minimize(f, res.x, method="Nelder-Mead", options={"xatol": 1e-8, "fatol": 1e-10, "maxiter": 20000})
    H = _hessian(f, res.x)
    try:
        cov = np.linalg.inv(H)
    except np.linalg.LinAlgError:
        cov = np.linalg.pinv(H)
    return Fit(dist, accel, vref, res.x, cov, float(res.fun), d)


def lr_shape_ci(ft: Fit, level=0.95, n_grid=41):
    """Profile-likelihood interval for the shape parameter: where the profile log-likelihood drops
    by chi2(1)/2. Each profile point re-fits the other parameters from the nearest point already
    fitted (warm start), and the edges are found by Brent's method rather than a fixed bisection."""
    crit = stats.chi2.ppf(level, 1) / 2
    base = ft.nll
    fitted: dict[float, np.ndarray] = {float(ft.theta[0]): ft.theta[1:]}

    def prof(log_s):
        start = fitted[min(fitted, key=lambda k: abs(k - log_s))]

        def f(rest):
            return negloglik(np.concatenate([[log_s], rest]), ft.data, ft.dist, ft.accel, ft.vref)
        r = optimize.minimize(f, start, method="BFGS", options={"gtol": 1e-6})
        fitted[float(log_s)] = r.x
        return r.fun - base - crit

    def edge(direction):
        lo, hi = ft.theta[0], ft.theta[0] + direction * 0.05
        while prof(hi) < 0 and abs(hi - lo) < 5:
            lo, hi = hi, ft.theta[0] + 2 * (hi - ft.theta[0])
        if prof(hi) < 0:
            return hi
        return optimize.brentq(prof, lo, hi, xtol=1e-5) if lo != ft.theta[0] or prof(lo) < 0 else lo

    a, b = edge(-1), edge(+1)
    if ft.dist == "weibull":
        return math.exp(-b), math.exp(-a)
    return math.exp(a), math.exp(b)


def plotting_positions(t: np.ndarray, failed: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Failure times and their cumulative probability (Kaplan-Meier, mid-step), for probability plots."""
    o = np.argsort(t, kind="stable")
    t, failed = np.asarray(t, float)[o], np.asarray(failed, bool)[o]
    n = t.size
    at_risk = n - np.arange(n)
    factor = np.where(failed, (at_risk - 1) / at_risk, 1.0)
    after = np.cumprod(factor)  # survival just after each point
    before = np.concatenate([[1.0], after[:-1]])
    F = 1 - (before + after) / 2
    return t[failed], F[failed]


def weibit(F):
    F = np.asarray(F, float)
    return np.log(-np.log(1 - F))


def describe(values) -> dict:
    v = np.asarray([x for x in values if x is not None and np.isfinite(x)], float)
    if v.size == 0:
        return {"N": 0}
    q1, med, q3 = np.percentile(v, [25, 50, 75])
    return {"N": int(v.size), "mean": float(v.mean()), "median": float(med), "sigma": float(v.std(ddof=1)) if v.size > 1 else 0.0,
            "min": float(v.min()), "max": float(v.max()), "q1": float(q1), "q3": float(q3)}


# ------------------------------------------------------------------ linear location models
# ln t = X @ b + s * z: used by EM (Black's law: columns for each lot, ln j and 1/kT), and by any
# life model whose acceleration is linear in its parameters. Fixed coefficients enter as an offset.


@dataclass
class LinFit:
    dist: str
    names: list  # names of the free columns of X
    b: np.ndarray  # coefficients of the free columns
    log_s: float
    cov: np.ndarray  # covariance of [log_s, b...]
    nll: float
    n: int

    @property
    def theta(self) -> np.ndarray:
        return np.concatenate([[self.log_s], self.b])

    @property
    def k(self) -> int:
        return self.b.size + 1

    @property
    def aic(self) -> float:
        return 2 * self.k + 2 * self.nll

    @property
    def shape(self) -> float:
        s = math.exp(self.log_s)
        return 1 / s if self.dist == "weibull" else s

    def shape_ci(self, level=0.95):
        z = stats.norm.ppf(0.5 + level / 2)
        se = math.sqrt(max(self.cov[0, 0], 0))
        lo, hi = self.log_s - z * se, self.log_s + z * se
        return (math.exp(-hi), math.exp(-lo)) if self.dist == "weibull" else (math.exp(lo), math.exp(hi))

    def coef(self, name: str, level=0.95):
        i = self.names.index(name)
        z = stats.norm.ppf(0.5 + level / 2)
        se = math.sqrt(max(self.cov[1 + i, 1 + i], 0))
        return float(self.b[i]), (float(self.b[i] - z * se), float(self.b[i] + z * se)), se

    def log_quantile(self, x: np.ndarray, offset: float, p: float, level=0.95):
        """ln t_p for one covariate row x (free columns) plus a fixed offset, with a delta-method CI."""
        zq = quantile_z(self.dist, p)
        val = float(x @ self.b + offset + math.exp(self.log_s) * zq)
        grad = np.concatenate([[math.exp(self.log_s) * zq], x])
        z = stats.norm.ppf(0.5 + level / 2)
        se = math.sqrt(max(float(grad @ self.cov @ grad), 0))
        return val, val - z * se, val + z * se


def fit_linear(t, failed, X, names, dist="lognormal", offset=None) -> LinFit:
    t = np.asarray(t, float)
    failed = np.asarray(failed, bool)
    X = np.asarray(X, float)
    off = np.zeros(t.size) if offset is None else np.asarray(offset, float)
    lt = np.log(t)

    def nll(th):
        log_s, b = th[0], th[1:]
        s = math.exp(log_s)
        z = (lt - X @ b - off) / s
        lpdf, lsf = _z_logpdf_logsf(dist, z)
        return -float(np.sum(np.where(failed, lpdf - log_s - lt, lsf)))

    b0, *_ = np.linalg.lstsq(X, lt - off, rcond=None)
    resid = lt - off - X @ b0
    x0 = np.concatenate([[math.log(max(float(np.std(resid)), 0.05))], b0])
    res = optimize.minimize(nll, x0, method="BFGS", options={"gtol": 1e-8, "maxiter": 5000})
    res = optimize.minimize(nll, res.x, method="Nelder-Mead", options={"xatol": 1e-9, "fatol": 1e-11, "maxiter": 40000})
    H = _hessian(nll, res.x)
    try:
        cov = np.linalg.inv(H)
    except np.linalg.LinAlgError:
        cov = np.linalg.pinv(H)
    return LinFit(dist, list(names), res.x[1:], float(res.x[0]), cov, float(res.fun), int(t.size))


def probit(F):
    return stats.norm.ppf(np.asarray(F, float))


def welch(a, b) -> dict:
    """Welch's t-test between two samples."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    if a.size < 2 or b.size < 2:
        return {"t": None, "p": None, "diff": None}
    r = stats.ttest_ind(a, b, equal_var=False)
    return {"t": float(r.statistic), "p": float(r.pvalue), "diff": float(a.mean() - b.mean())}


def benjamini_hochberg(p: list[float]) -> list[float]:
    """False-discovery-rate adjusted p-values, for many parameters tested at once."""
    p = np.asarray(p, float)
    n = p.size
    if n == 0:
        return []
    o = np.argsort(p)
    stepped = p[o] * n / np.arange(1, n + 1)
    adj = np.empty(n)
    adj[o] = np.minimum(np.minimum.accumulate(stepped[::-1])[::-1], 1.0)
    return adj.tolist()
