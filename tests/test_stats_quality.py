"""Life-data statistics: the analytic likelihood derivatives, the fit's optimum, and the
profile-likelihood interval on a quantile against its coverage."""

import math

import numpy as np
import pytest

from paillasse.analysis import stats

rng = np.random.default_rng(5)


def numeric_grad_hess(f, x, h=1e-5):
    n = x.size
    g, H = np.zeros(n), np.zeros((n, n))
    for i in range(n):
        e = np.zeros(n); e[i] = h
        g[i] = (f(x + e) - f(x - e)) / (2 * h)
        for j in range(n):
            e2 = np.zeros(n); e2[j] = h
            H[i, j] = (f(x + e + e2) - f(x + e - e2) - f(x - e + e2) + f(x - e - e2)) / (4 * h * h)
    return g, H


def sample(dist, n, groups=2, accel=True, censor=0.3):
    g = rng.integers(0, groups, n)
    v = rng.choice([5.0, 5.5, 6.0], n)
    X = np.zeros((n, groups + (1 if accel else 0)))
    X[np.arange(n), g] = 1
    if accel:
        X[:, -1] = -(v - 5.5)
    b = np.concatenate([rng.uniform(5, 8, groups), [3.0] if accel else []])
    s = 0.6
    z = np.log(-np.log(rng.random(n))) if dist == "weibull" else rng.normal(size=n)
    t = np.exp(X @ b + s * z)
    c = np.quantile(t, 1 - censor)
    failed = t <= c
    return np.minimum(t, c), failed, X, b, s


@pytest.mark.parametrize("dist", ["weibull", "lognormal"])
def test_analytic_gradient_and_hessian_match_finite_differences(dist):
    t, failed, X, b, s = sample(dist, 60)
    lt = np.log(t)
    off = rng.normal(0, 0.1, t.size)
    th = np.concatenate([[math.log(s) + 0.1], b + 0.2])
    _, g, H = stats.ls_nll(th, lt, failed, X, off, dist)
    gn, Hn = numeric_grad_hess(lambda x: stats.ls_nll(x, lt, failed, X, off, dist, 0), th)
    assert np.allclose(g, gn, rtol=1e-5, atol=1e-5)
    assert np.allclose(H, Hn, rtol=1e-4, atol=1e-3)


@pytest.mark.parametrize("dist", ["weibull", "lognormal"])
def test_fit_reaches_the_optimum(dist):
    """The gradient is zero at the fitted point, and a derivative-free search finds nothing better."""
    from scipy import optimize
    t, failed, X, b, s = sample(dist, 40)
    lt = np.log(t)
    th, nll, cov, warn = stats.ls_fit(lt, failed, X, 0.0, dist, np.concatenate([[0.0], b - 1]))
    _, g = stats.ls_nll(th, lt, failed, X, 0.0, dist, 1)
    assert np.abs(g).max() < 1e-6 and warn is None
    nm = optimize.minimize(lambda x: stats.ls_nll(x, lt, failed, X, 0.0, dist, 0), th + 0.05, method="Nelder-Mead",
                           options={"xatol": 1e-10, "fatol": 1e-12, "maxiter": 40000})
    assert nll <= nm.fun + 1e-8
    assert np.all(np.linalg.eigvalsh(cov) > 0)


def test_not_positive_definite_is_reported():
    """Two groups and an acceleration that the data cannot separate (one voltage per group)."""
    n = 20
    t = np.exp(rng.normal(6, 0.5, n))
    failed = np.ones(n, bool)
    g = np.repeat([0, 1], n // 2)
    X = np.zeros((n, 3)); X[np.arange(n), g] = 1; X[:, 2] = np.where(g == 0, -0.5, 0.5)
    *_, warn = stats.ls_fit(np.log(t), failed, X, 0.0, "lognormal", np.array([0.0, 6, 6, 0]))
    assert warn and "not positive definite" in warn


def test_lr_interval_on_a_quantile_covers_better_than_wald_with_few_failures():
    """Weibull, 12 devices, 4 failures: the 95 % interval on ln t_0.001 at use conditions. Over
    repeated samples the profile-likelihood interval covers the true value about 95 % of the
    time; the Wald interval less often."""
    true_b, s, n = np.array([7.0]), 0.7, 12
    zq = math.log(-math.log(1 - 1e-3))
    q_true = true_b[0] + s * zq
    cover_lr = cover_w = trials = 0
    for _ in range(300):
        t = np.exp(true_b[0] + s * np.log(-np.log(rng.random(n))))
        c = np.sort(t)[3]  # 4 failures
        failed = t <= c
        t = np.minimum(t, c)
        X = np.ones((n, 1))
        th, nll, cov, _ = stats.ls_fit(np.log(t), failed, X, 0.0, "weibull", np.array([0.0, float(np.log(t).mean())]))
        grad = np.array([math.exp(th[0]) * zq, 1.0])
        q = th[1] + math.exp(th[0]) * zq
        se = math.sqrt(grad @ cov @ grad)
        wald = (q - 1.96 * se, q + 1.96 * se)
        lr = stats.lr_ci_linear(th, nll, np.log(t), failed, X, 0.0, "weibull", np.array([1.0]), zq, 0.0, 0.95, wald)
        trials += 1
        cover_w += wald[0] <= q_true <= wald[1]
        cover_lr += lr[0] <= q_true <= lr[1]
    print(f"coverage of ln t_0.1% (4 failures of 12): Wald {cover_w / trials:.2f}, LR {cover_lr / trials:.2f}")
    assert cover_lr / trials > cover_w / trials + 0.1 and cover_lr / trials > 0.87
