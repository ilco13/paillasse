"""Statistics engine (REQ-STAT-001..006).

Maximum likelihood with right-censoring for Weibull and lognormal life data, written as
location-scale models on log time:  ln t = mu(covariates, group) + s * z,
with z standard smallest-extreme-value (Weibull, s = 1/beta) or standard normal (lognormal).

- One model shared by all groups (lots or splits): same shape and same acceleration;
  each group gets its own offset on the log time scale (per-lot offsets).
- Analytic gradient and Hessian of the censored likelihood (ls_nll): the fit converges to the
  optimum, and the covariance is the inverse of the exact observed information; a warning when
  that matrix is not positive definite.
- Wald intervals, and likelihood-ratio (profile) intervals for the shape and for any quantile
  such as the lifetime at use conditions, with a warning when the two disagree.
- Model selection by AIC, with the runner-up shown.
"""

from __future__ import annotations

import math
from dataclasses import dataclass

import numpy as np
from scipy import optimize, stats

K_B = 8.617333262e-5  # eV/K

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


def _z_derivs(dist: str, z, failed):
    """First and second derivatives in z of log f(z) (failures) or log S(z) (censored)."""
    if dist == "weibull":
        ez = np.exp(np.clip(z, -700, 700))
        return np.where(failed, 1 - ez, -ez), -ez
    h = np.exp(stats.norm.logpdf(z) - stats.norm.logsf(z))  # hazard of the standard normal
    return np.where(failed, -z, -h), np.where(failed, -1.0, -h * (h - z))


def ls_nll(th, lt, failed, X, off, dist, need=2, zo=0.0):
    """Negative log-likelihood of the location-scale model ln t = X b + off + s (z - zo), s = exp(log_s),
    th = [log_s, b...], with its analytic gradient and Hessian (need = 0, 1 or 2).
    zo shifts the standardised variable per row: for Weibull, zo = ln(A/A_ref) is Poisson area
    scaling (weakest link: F = 1 - exp(-(A/A_ref)(t/eta)^beta)), whose effect on ln t scales with s."""
    log_s, b = th[0], th[1:]
    if not -50 < log_s < 50:
        return np.inf if need == 0 else (np.inf, np.zeros(th.size)) if need == 1 else (np.inf, np.zeros(th.size), np.eye(th.size))
    s = math.exp(log_s)
    with np.errstate(all="ignore"):
        u = (lt - X @ b - off) / s  # dz/dlog_s = -u
        z = u + zo
        lpdf, lsf = _z_logpdf_logsf(dist, z)
        nll = -float(np.sum(np.where(failed, lpdf - log_s - lt, lsf)))
        if need == 0:
            return nll if np.isfinite(nll) else np.inf
        g1, g2 = _z_derivs(dist, z, failed)
    bad = (np.inf, np.zeros(th.size)) if need == 1 else (np.inf, np.zeros(th.size), np.eye(th.size))
    if not np.isfinite(nll):
        return bad
    with np.errstate(all="ignore"):
        # d l / d mu = -g1/s ; d l / d log_s = -g1 u - [failed]
        dmu = -g1 / s
        dls = -g1 * u - failed
        grad = -np.concatenate([[dls.sum()], X.T @ dmu])
        if not np.all(np.isfinite(grad)):
            return bad
        if need == 1:
            return nll, grad
        hmm = g2 / s ** 2
        hml = (g2 * u + g1) / s
        hll = g2 * u * u + g1 * u
        k = th.size
        H = np.empty((k, k))
        H[0, 0] = hll.sum()
        H[0, 1:] = H[1:, 0] = X.T @ hml
        H[1:, 1:] = (X * hmm[:, None]).T @ X
    if not np.all(np.isfinite(H)):
        return bad
    return nll, grad, -H


def ls_fit(lt, failed, X, off, dist, x0, zo=0.0):
    """Maximum likelihood with the analytic gradient (BFGS), polished by Newton steps on the
    analytic Hessian. Returns (theta, nll, cov, warning or None)."""
    f = lambda th: ls_nll(th, lt, failed, X, off, dist, 1, zo)
    res = optimize.minimize(f, x0, jac=True, method="BFGS", options={"gtol": 1e-9, "maxiter": 5000})
    th = res.x
    nll, g, H = ls_nll(th, lt, failed, X, off, dist, 2, zo)
    for _ in range(20):  # Newton with step halving: a precise optimum for the intervals
        try:
            step = np.linalg.solve(H, g)
        except np.linalg.LinAlgError:
            break
        t = 1.0
        while t > 1e-6:
            cand = th - t * step
            n2 = ls_nll(cand, lt, failed, X, off, dist, 0, zo)
            if np.isfinite(n2) and n2 <= nll:
                break
            t /= 2
        if t <= 1e-6:
            break
        th = cand
        nll, g, H = ls_nll(th, lt, failed, X, off, dist, 2, zo)
        if np.max(np.abs(g)) < 1e-10:
            break
    warn = None
    ev = np.linalg.eigvalsh(H)
    if not np.all(ev > 1e-12 * max(1.0, float(np.abs(ev).max()))):
        warn = ("the information matrix is not positive definite (too few failures, or parameters that "
                "the data cannot separate): Wald intervals are unreliable, use the likelihood-ratio ones")
        cov = np.linalg.pinv(H)
    else:
        cov = np.linalg.inv(H)
    return th, nll, cov, warn


def lr_ci_linear(theta, nll_hat, lt, failed, X, off, dist, x, k_scale, offset_q, level=0.95, wald=None, zo=0.0):
    """Profile-likelihood interval on q = x . b + offset_q + s * k_scale (for instance ln t_p at
    use conditions: k_scale = z_p): the values of q where the profile log-likelihood is
    chi2(1)/2 below its maximum. One coefficient b_j (x_j != 0) is eliminated by the constraint;
    the others and log_s are re-fitted (warm starts) and the edges found by Brent's method."""
    x = np.asarray(x, float)
    j = int(np.argmax(np.abs(x)))
    if x[j] == 0:
        return None
    crit = stats.chi2.ppf(level, 1) / 2
    keep = [i for i in range(x.size) if i != j]
    q_hat = float(x @ theta[1:] + offset_q + math.exp(theta[0]) * k_scale)
    starts: dict[float, np.ndarray] = {q_hat: np.concatenate([[theta[0]], theta[1:][keep]])}

    def full(r, q):
        b = np.empty(x.size)
        b[keep] = r[1:]
        b[j] = (q - offset_q - math.exp(r[0]) * k_scale - x[keep] @ r[1:]) / x[j]
        return np.concatenate([[r[0]], b])

    def prof(q):
        r0 = starts[min(starts, key=lambda k: abs(k - q))]
        # chain rule for the gradient: b_j depends on the free parameters through the constraint
        def f(r):
            th = full(r, q)
            v, g = ls_nll(th, lt, failed, X, off, dist, 1, zo)
            gb = g[1:]
            gr = np.empty(r.size)
            gr[0] = g[0] + gb[j] * (-math.exp(r[0]) * k_scale / x[j])
            gr[1:] = gb[keep] + gb[j] * (-x[keep] / x[j])
            return v, gr
        res = optimize.minimize(f, r0, jac=True, method="BFGS", options={"gtol": 1e-7, "maxiter": 2000})
        starts[float(q)] = res.x
        return res.fun - nll_hat - crit

    half = (wald[1] - wald[0]) / 2 if wald else 1.0
    def edge(direction):
        lo, step = q_hat, max(half, 1e-3)
        hi = q_hat + direction * step
        n = 0
        while prof(hi) < 0 and n < 12:
            lo, step = hi, step * 2
            hi = q_hat + direction * step
            n += 1
        if prof(hi) < 0:
            return float("-inf") if direction < 0 else float("inf")
        return float(optimize.brentq(prof, min(lo, hi), max(lo, hi), xtol=1e-6))

    return edge(-1), edge(+1)


def intervals_disagree(wald, lr, tol=0.2) -> bool:
    """Wald and LR intervals (on a log scale) disagree when an edge moves by more than tol of the
    Wald half-width."""
    if lr is None:
        return False
    half = max((wald[1] - wald[0]) / 2, 1e-12)
    return any(not math.isfinite(b) or abs(a - b) > tol * half for a, b in zip(wald, lr))


def quantile_z(dist: str, p: float) -> float:
    return math.log(-math.log(1 - p)) if dist == "weibull" else float(stats.norm.ppf(p))


@dataclass
class LifeData:
    t: np.ndarray  # event or censoring times
    failed: np.ndarray  # bool
    group: np.ndarray  # int group index
    v: np.ndarray  # stress covariate (may be all equal)
    groups: list  # group names
    temp: np.ndarray | None = None  # stress temperature (°C) per device: an Arrhenius term when given
    tref: float = 0.0  # reference temperature (°C) of that term
    zo: np.ndarray | float = 0.0  # ln(A/A_ref) per device: Poisson area scaling (Weibull)

    def sub(self, m):
        """The devices selected by a mask, with the same groups and references."""
        return LifeData(self.t[m], self.failed[m], self.group[m], self.v[m], self.groups,
                        None if self.temp is None else self.temp[m], self.tref,
                        self.zo[m] if isinstance(self.zo, np.ndarray) else self.zo)


def arrhenius(temp_c, tref_c):
    """The Arrhenius column: 1/(k T) - 1/(k T_ref), T in °C. Its coefficient is Ea (eV): ln eta
    grows by Ea/k (1/T - 1/T_ref), a lower temperature lives longer."""
    return 1 / (K_B * (np.asarray(temp_c, float) + 273.15)) - 1 / (K_B * (float(tref_c) + 273.15))


def _unpack(theta, ng, has_acc):
    log_s = theta[0]
    a = theta[1 : 1 + ng]
    p = theta[1 + ng] if has_acc else 0.0
    return log_s, a, p


def design(d: LifeData, accel: str | None, vref: float) -> np.ndarray:
    """The model's design matrix: one column per group (its offset on ln t), the Arrhenius term
    when temperatures are given (coefficient Ea), then the voltage acceleration term, which is
    linear in its parameter (always last)."""
    ea = d.temp is not None
    X = np.zeros((d.t.size, len(d.groups) + (1 if ea else 0) + (1 if accel else 0)))
    X[np.arange(d.t.size), d.group] = 1.0
    if ea:
        X[:, len(d.groups)] = arrhenius(d.temp, d.tref)
    if accel:
        X[:, -1] = ACCEL[accel](np.asarray(d.v, float), vref, 1.0)
    return X


def negloglik(theta, d: LifeData, dist: str, accel: str | None, vref: float) -> float:
    return ls_nll(np.asarray(theta, float), np.log(d.t), np.asarray(d.failed, bool), design(d, accel, vref), 0.0, dist, 0, d.zo)


@dataclass
class Fit:
    dist: str
    accel: str | None
    vref: float
    theta: np.ndarray
    cov: np.ndarray
    nll: float
    data: LifeData
    warning: str | None = None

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

    @property
    def ea_index(self) -> int | None:
        """Index of Ea in theta, when the model has an Arrhenius term."""
        return 1 + len(self.data.groups) if self.data.temp is not None else None

    def quantile_row(self, p: float, group: int, v: float, area_ratio: float = 1.0, temp: float | None = None):
        """ln t_p = x . b + s * k: the row x and the scale factor k, with Poisson area scaling
        (Weibull) A_ref/A_use = area_ratio: eta_use = eta * (A_ref/A_use)^(1/beta), and the
        temperature temp (°C; the reference temperature when None)."""
        x = np.zeros(self.theta.size - 1)
        x[group] = 1.0
        if self.data.temp is not None:
            x[len(self.data.groups)] = float(arrhenius(self.data.tref if temp is None else temp, self.data.tref))
        if self.accel:
            x[-1] = float(ACCEL[self.accel](np.array(float(v)), self.vref, 1.0))
        k = quantile_z(self.dist, p) + (math.log(area_ratio) if self.dist == "weibull" else 0.0)
        return x, k

    def log_quantile(self, p: float, group: int, v: float, area_ratio: float = 1.0, temp: float | None = None):
        """ln t_p for a group at stress v, and its gradient in theta (for the Wald interval)."""
        x, k = self.quantile_row(p, group, v, area_ratio, temp)
        s = math.exp(self.theta[0])
        return float(x @ self.theta[1:] + s * k), np.concatenate([[s * k], x])

    def lr_log_quantile(self, p: float, group: int, v: float, area_ratio: float = 1.0, level=0.95, wald=None,
                        temp: float | None = None):
        """Profile-likelihood interval on ln t_p (robust with few failures)."""
        x, k = self.quantile_row(p, group, v, area_ratio, temp)
        d = self.data
        return lr_ci_linear(self.theta, self.nll, np.log(d.t), np.asarray(d.failed, bool), design(d, self.accel, self.vref),
                            0.0, self.dist, x, k, 0.0, level, wald, d.zo)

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
    x0 = np.array([math.log(0.5)] + a0 + ([0.5] if d.temp is not None else []) + ([0.0] if accel else []))

    th, nll, cov, warn = ls_fit(lt, np.asarray(d.failed, bool), design(d, accel, vref), 0.0, dist, x0, d.zo)
    return Fit(dist, accel, vref, th, cov, nll, d, warn)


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
    warning: str | None = None
    data: tuple | None = None  # (ln t, failed, X, offset) for likelihood-ratio intervals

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

    def lr_log_quantile(self, x: np.ndarray, offset: float, p: float, level=0.95, wald=None):
        """Profile-likelihood interval on ln t_p for one covariate row (robust with few failures)."""
        lt, failed, X, off = self.data
        return lr_ci_linear(self.theta, self.nll, lt, failed, X, off, self.dist, np.asarray(x, float),
                            quantile_z(self.dist, p), offset, level, wald)


def fit_linear(t, failed, X, names, dist="lognormal", offset=None) -> LinFit:
    t = np.asarray(t, float)
    failed = np.asarray(failed, bool)
    X = np.asarray(X, float)
    off = np.zeros(t.size) if offset is None else np.asarray(offset, float)
    lt = np.log(t)

    b0, *_ = np.linalg.lstsq(X, lt - off, rcond=None)
    resid = lt - off - X @ b0
    x0 = np.concatenate([[math.log(max(float(np.std(resid)), 0.05))], b0])
    th, nll, cov, warn = ls_fit(lt, failed, X, off, dist, x0)
    return LinFit(dist, list(names), th[1:], float(th[0]), cov, nll, int(t.size), warn, (lt, failed, X, off))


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
