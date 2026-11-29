"""The statistics behind "Why did it change?" (app/hypotheses.py; docs/GEMINI_SPEC.md 5.12).

Gemini only proposes which explanations to check. This module checks each one on the person's own
series of check-ins with small, honest tests, and returns `supported`, `not_supported` or
`not_enough_data` with the numbers behind it (n, effect, p). No scipy: the tests are permutation
tests (exact for small series, a fixed-seed sample past that) and a Welch t-test whose p-value
comes from the regularized incomplete beta function, so every number can be checked by hand.

Across one request (Nov 29): every hypothesis with a p-value is one test in a family, and
`holm` adjusts their p-values together (Holm-Bonferroni). A hypothesis is supported only when its
own test passes AND its adjusted p is under ALPHA, so the more explanations are proposed, the
stricter each one's bar: the chance of any false "fits" on a series where nothing happened stays
at or under 5% however many are proposed. A test that itself looks several ways (photo conditions:
three covariates) enters the family with its within-test Bonferroni p (`looks`).

Never a cause: a supported hypothesis "fits" or "lines up with" the readings. The words are
written by app/hypotheses.py from these numbers.
"""

import math
import random
from dataclasses import dataclass, field
from datetime import date
from itertools import permutations
from statistics import mean, median, stdev
from typing import Any

ALPHA = 0.05
MIN_POINTS = 5  # check-ins in the series before any test runs
MIN_SIDE = 2  # check-ins on each side of a shift
MAX_ONSET_DAYS = 84  # a shift more than 12 weeks after a product started is not timed by it
MIN_INTERVALS = 5  # usage vs change: gaps between check-ins
MIN_TAGGED = 2  # note_event: check-ins with the tag
SEASON_DAYS = 365  # a season needs a year of check-ins
EXACT_UP_TO = 8  # permutation tests are exact up to this many points (8! = 40320)
SAMPLES = 4000
SEED = 20261129


@dataclass
class Point:
    sid: str
    day: date
    value: float
    mdc95: float | None = None
    sd: float | None = None
    zones: dict[str, float] = field(default_factory=dict)
    light: float | None = None  # the eye-white brightness the engine saw (sclera L*)
    sharpness: float | None = None
    yaw: float | None = None  # |head turn| in degrees
    hour: int | None = None
    tags: set[str] = field(default_factory=set)


def check(status: str, test: str, **numbers: Any) -> dict[str, Any]:
    return {"status": status, "test": test, **{k: _r(v) for k, v in numbers.items()}}


def _r(v: Any) -> Any:
    return round(v, 3) + 0.0 if isinstance(v, float) else v


# ---------------------------------------------------------------------------------------------
# Small statistics


def _betacf(a: float, b: float, x: float) -> float:
    """Continued fraction for the incomplete beta (Numerical Recipes 6.4)."""
    tiny, qab, qap, qam = 1e-300, a + b, a + 1.0, a - 1.0
    c, d = 1.0, 1.0 - qab * x / qap
    d = 1.0 / (d if abs(d) > tiny else tiny)
    h = d
    for m in range(1, 300):
        m2 = 2 * m
        aa = m * (b - m) * x / ((qam + m2) * (a + m2))
        d = 1.0 + aa * d
        d = 1.0 / (d if abs(d) > tiny else tiny)
        c = 1.0 + aa / c
        c = c if abs(c) > tiny else tiny
        h *= d * c
        aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
        d = 1.0 + aa * d
        d = 1.0 / (d if abs(d) > tiny else tiny)
        c = 1.0 + aa / c
        c = c if abs(c) > tiny else tiny
        delta = d * c
        h *= delta
        if abs(delta - 1.0) < 1e-12:
            break
    return h


def betainc(a: float, b: float, x: float) -> float:
    """Regularized incomplete beta I_x(a, b)."""
    if x <= 0.0:
        return 0.0
    if x >= 1.0:
        return 1.0
    ln = math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x)
    ln += b * math.log(1.0 - x)
    front = math.exp(ln)
    if x < (a + 1.0) / (a + b + 2.0):
        return front * _betacf(a, b, x) / a
    return 1.0 - front * _betacf(b, a, 1.0 - x) / b


def t_two_sided(t: float, df: float) -> float:
    """Two-sided p of Student's t with df degrees of freedom."""
    if not math.isfinite(t):
        return 0.0
    return betainc(df / 2.0, 0.5, df / (df + t * t))


def welch(a: list[float], b: list[float]) -> tuple[float, float, float]:
    """(t, df, two-sided p) of Welch's t-test, b minus a. Needs 2+ values on each side."""
    va, vb = stdev(a) ** 2 / len(a), stdev(b) ** 2 / len(b)
    diff = mean(b) - mean(a)
    se2 = va + vb
    if se2 == 0:
        return (math.inf if diff else 0.0), float(len(a) + len(b) - 2), (0.0 if diff else 1.0)
    t = diff / math.sqrt(se2)
    df = se2**2 / ((va**2 / (len(a) - 1) if va else 0.0) + (vb**2 / (len(b) - 1) if vb else 0.0))
    return t, df, t_two_sided(t, df)


def _ranks(xs: list[float]) -> list[float]:
    order = sorted(range(len(xs)), key=lambda i: xs[i])
    ranks = [0.0] * len(xs)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and xs[order[j + 1]] == xs[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2.0 + 1.0
        i = j + 1
    return ranks


def _pearson(x: list[float], y: list[float]) -> float:
    mx, my = mean(x), mean(y)
    sxy = sum((a - mx) * (b - my) for a, b in zip(x, y, strict=True))
    sxx = sum((a - mx) ** 2 for a in x)
    syy = sum((b - my) ** 2 for b in y)
    return 0.0 if sxx == 0 or syy == 0 else sxy / math.sqrt(sxx * syy)


def _shuffles(n: int):
    """Every order of n items when that is few, else SAMPLES fixed-seed shuffles."""
    if n <= EXACT_UP_TO:
        yield from permutations(range(n))
        return
    rng = random.Random(SEED)
    idx = list(range(n))
    for _ in range(SAMPLES):
        rng.shuffle(idx)
        yield tuple(idx)


def spearman(x: list[float], y: list[float]) -> tuple[float, float] | None:
    """(rho, two-sided permutation p); None when either side does not vary."""
    rx, ry = _ranks(x), _ranks(y)
    if len(set(rx)) < 2 or len(set(ry)) < 2:
        return None
    rho = _pearson(rx, ry)
    hits = total = 0
    for order in _shuffles(len(ry)):
        total += 1
        if abs(_pearson(rx, [ry[i] for i in order])) >= abs(rho) - 1e-12:
            hits += 1
    return rho, hits / total


def _split_stat(values: list[float], sign: int) -> tuple[float, int]:
    """The largest mean shift the expected way (sign +1 up, -1 down), times sqrt(n1 n2 / n), over
    splits with MIN_SIDE on each side, and where (index of the first point after the shift)."""
    n, best, at = len(values), -math.inf, MIN_SIDE
    for k in range(MIN_SIDE, n - MIN_SIDE + 1):
        a, b = values[:k], values[k:]
        s = sign * (mean(b) - mean(a)) * math.sqrt(len(a) * len(b) / n)
        if s > best + 1e-12:
            best, at = s, k
    return best, at


def change_point(values: list[float], direction: str) -> tuple[int, float] | None:
    """(index where the biggest shift the expected way starts, one-sided permutation p). The
    direction is fixed by the hypothesis before the test; the week is searched, so the p-value
    comes from re-shuffling the whole series and searching again (allowing for the choice)."""
    if len(values) < max(MIN_POINTS, 2 * MIN_SIDE):
        return None
    sign = _sign(direction)
    observed, at = _split_stat(values, sign)
    hits = total = 0
    for order in _shuffles(len(values)):
        total += 1
        if _split_stat([values[i] for i in order], sign)[0] >= observed - 1e-9:
            hits += 1
    return at, hits / total


def noise_band(points: list[Point]) -> float | None:
    """The reading's normal range: its median mdc95, else 2.77 x its median within-session SD."""
    bands = [p.mdc95 for p in points if p.mdc95]
    if bands:
        return float(median(bands))
    sds = [p.sd for p in points if p.sd]
    return 2.77 * float(median(sds)) if sds else None


def _sign(direction: str) -> int:
    return 1 if direction == "up" else -1


# ---------------------------------------------------------------------------------------------
# The tests, one per kind of hypothesis


def shift(points: list[Point], direction: str) -> dict[str, Any] | None:
    """The series' biggest shift the expected way: where, before/after means, effect, p. None
    when the series is too short."""
    values = [p.value for p in points]
    cp = change_point(values, direction)
    if cp is None:
        return None
    at, p = cp
    before, after = values[:at], values[at:]
    return {
        "at": at,
        "day": points[at].day,
        "n_before": len(before),
        "n_after": len(after),
        "before": mean(before),
        "after": mean(after),
        "effect": mean(after) - mean(before),
        "p": p,
    }


def timing(
    points: list[Point], day: date, direction: str, zones: list[str] | None = None
) -> dict[str, Any]:
    """product_started / product_stopped: did the series shift the expected way, beyond its
    normal range, starting after `day` and within MAX_ONSET_DAYS of it? `zones`: where the
    product is applied, when known (the shift must be largest there)."""
    test = "shift_after_date"
    if len(points) < MIN_POINTS:
        return check("not_enough_data", test, n=len(points), needed=MIN_POINTS)
    if not any(p.day < day for p in points):
        return check("not_enough_data", test, n=len(points), reason="no check-in before the date")
    s = shift(points, direction)
    band = noise_band(points)
    if s is None or band is None:
        return check("not_enough_data", test, n=len(points))
    onset = (s["day"] - day).days
    nums = dict(
        n=len(points),
        n_before=s["n_before"],
        n_after=s["n_after"],
        before=s["before"],
        after=s["after"],
        effect=s["effect"],
        band=band,
        p=s["p"],
        shift_day=s["day"].isoformat(),
        onset_days=onset,
    )
    ok = (
        s["p"] < ALPHA
        and abs(s["effect"]) > band
        and (s["effect"] > 0) == (direction == "up")
        and 0 <= onset <= MAX_ONSET_DAYS
    )
    if ok and zones:
        z = zone_shift(points, s["at"], direction)
        if z is not None:
            nums["top_zone"] = z["zone"]
            ok = z["zone"] in zones
    return check("supported" if ok else "not_supported", test, **nums)


def zone_shift(points: list[Point], at: int, direction: str) -> dict[str, Any] | None:
    """The face area whose mean moved most the expected way across the shift at `at`."""
    best = None
    names = sorted({z for p in points for z in p.zones})
    for z in names:
        a = [p.zones[z] for p in points[:at] if z in p.zones]
        b = [p.zones[z] for p in points[at:] if z in p.zones]
        if len(a) < MIN_SIDE or len(b) < MIN_SIDE:
            continue
        eff = mean(b) - mean(a)
        if (eff > 0) == (direction == "up") and eff != 0 and (best is None or abs(eff) > best[1]):
            best = (z, abs(eff), eff, a, b)
    if best is None:
        return None
    z, _, eff, a, b = best
    return {"zone": z, "effect": eff, "p": welch(a, b)[2], "n_before": len(a), "n_after": len(b)}


def zone_specific(points: list[Point], zone: str, direction: str) -> dict[str, Any]:
    """The change concentrated in one area: that area moved the expected way (Welch p < ALPHA)
    and moved more than any other area across the series' shift."""
    test = "zone_concentration"
    s = shift(points, direction) if len(points) >= MIN_POINTS else None
    if s is None:
        return check("not_enough_data", test, n=len(points), needed=MIN_POINTS)
    a = [p.zones[zone] for p in points[: s["at"]] if zone in p.zones]
    b = [p.zones[zone] for p in points[s["at"] :] if zone in p.zones]
    if len(a) < MIN_SIDE or len(b) < MIN_SIDE:
        return check("not_enough_data", test, n=len(a) + len(b), zone=zone)
    t, df, p = welch(a, b)
    eff = mean(b) - mean(a)
    top = zone_shift(points, s["at"], direction)
    ok = p < ALPHA and (eff > 0) == (direction == "up") and top is not None and top["zone"] == zone
    return check(
        "supported" if ok else "not_supported",
        test,
        zone=zone,
        n_before=len(a),
        n_after=len(b),
        effect=eff,
        p=p,
        top_zone=top["zone"] if top else None,
        shift_day=s["day"].isoformat(),
    )


def usage(points: list[Point], counts: list[int], direction: str) -> dict[str, Any]:
    """usage_frequency (dose-response): between consecutive check-ins, the days the product was
    ticked per week against how much the reading moved. More use, more movement the expected way:
    Spearman rho with a permutation p."""
    test = "dose_response"
    if len(counts) != len(points) - 1:
        raise ValueError("one count per gap between check-ins")
    rates, moves = [], []
    for i, c in enumerate(counts):
        days = (points[i + 1].day - points[i].day).days
        if days > 0:
            rates.append(7.0 * c / days)
            moves.append(points[i + 1].value - points[i].value)
    if len(rates) < MIN_INTERVALS or not any(rates):
        return check("not_enough_data", test, n=len(rates), needed=MIN_INTERVALS)
    sp = spearman(rates, moves)
    if sp is None:
        return check("not_enough_data", test, n=len(rates), reason="use did not vary")
    rho, p = sp
    ok = p < ALPHA and (rho > 0) == (direction == "up")
    return check("supported" if ok else "not_supported", test, n=len(rates), rho=rho, p=p)


def capture(points: list[Point]) -> dict[str, Any]:
    """capture_conditions: does the reading follow how the photos were taken (eye-white
    brightness, sharpness, head turn) more than chance would? The strongest Spearman of the
    three; with three looks, p must pass ALPHA / 3 (Bonferroni)."""
    test = "capture_covariates"
    best = None
    for name in ("light", "sharpness", "yaw"):
        pairs = [(getattr(p, name), p.value) for p in points if getattr(p, name) is not None]
        if len(pairs) < MIN_POINTS:
            continue
        sp = spearman([a for a, _ in pairs], [b for _, b in pairs])
        if sp and (best is None or sp[1] < best[2]):
            best = (name, sp[0], sp[1], len(pairs))
    if best is None:
        return check("not_enough_data", test, n=len(points), needed=MIN_POINTS)
    name, rho, p, n = best
    ok = p < ALPHA / 3
    return check(
        "supported" if ok else "not_supported", test, covariate=name, n=n, rho=rho, p=p, looks=3
    )


def season(points: list[Point]) -> dict[str, Any]:
    """seasonal_or_time: a season needs a year of check-ins; time of day needs check-ins at
    different hours (Spearman of the hour against the reading)."""
    test = "time_of_day"
    span = (points[-1].day - points[0].day).days if points else 0
    hours = [(p.hour, p.value) for p in points if p.hour is not None]
    if len(hours) < MIN_POINTS or len({h for h, _ in hours}) < 3:
        return check(
            "not_enough_data", test, n=len(points), span_days=span, needed_days=SEASON_DAYS
        )
    sp = spearman([float(h) for h, _ in hours], [v for _, v in hours])
    if sp is None:
        return check("not_enough_data", test, n=len(hours))
    rho, p = sp
    return check("supported" if p < ALPHA else "not_supported", test, n=len(hours), rho=rho, p=p)


def tagged(points: list[Point], tag: str, direction: str) -> dict[str, Any]:
    """note_event: readings on check-ins where the tag was noted against the rest (Welch t),
    the expected way and beyond the normal range."""
    test = "tagged_vs_rest"
    a = [p.value for p in points if tag not in p.tags]
    b = [p.value for p in points if tag in p.tags]
    if len(b) < MIN_TAGGED or len(a) < MIN_SIDE:
        return check("not_enough_data", test, n_with=len(b), n_without=len(a), needed=MIN_TAGGED)
    band = noise_band(points) or 0.0
    t, df, p = welch(a, b)
    eff = mean(b) - mean(a)
    ok = p < ALPHA and abs(eff) > band and (eff > 0) == (direction == "up")
    return check(
        "supported" if ok else "not_supported",
        test,
        n_with=len(b),
        n_without=len(a),
        effect=eff,
        band=band,
        p=p,
    )


# ---------------------------------------------------------------------------------------------
# One request's hypotheses together


def holm(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Holm-Bonferroni across one request's tests. Each result with a p-value (status supported
    or not_supported) is one member of the family; its p is first multiplied by its own `looks`
    (the within-test Bonferroni). Adds `p_adj` and `family` (how many were tested together) and
    turns a supported result whose adjusted p is not under ALPHA into not_supported. Results
    without a test (not_enough_data) are returned as they are."""
    tested = [
        i
        for i, r in enumerate(results)
        if r.get("p") is not None and r["status"] in ("supported", "not_supported")
    ]
    m = len(tested)
    raw = {i: min(1.0, results[i]["p"] * results[i].get("looks", 1)) for i in tested}
    adj: dict[int, float] = {}
    running = 0.0
    for rank, i in enumerate(sorted(tested, key=lambda i: raw[i])):
        running = max(running, min(1.0, (m - rank) * raw[i]))
        adj[i] = running
    out = []
    for i, r in enumerate(results):
        if i in adj:
            r = {**r, "p_adj": round(adj[i], 4), "family": m}
            if r["status"] == "supported" and adj[i] >= ALPHA:
                r = {**r, "status": "not_supported", "reason": "not significant once corrected"}
        out.append(r)
    return out
