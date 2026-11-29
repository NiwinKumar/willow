"""Next best actions (Nov 29): Willow acts without being asked, and code checks every word.

Code gathers the person's state and turns it into CANDIDATES, each one an action that applies now
(kind + an id from their own data): a morning step missing, a routine conflict a schedule change
clears, a product whose evidence clock says it can be judged, a split-face trial due a check-in,
last photos that need a retake, a reading that moved beyond its normal range (to explain, or to
celebrate when it moved the wanted way), a new product worth a split-face trial, a check-in day.
Gemini (prompt_id `proactive`, structured output, no tools) picks 0-3 of them and writes one line
for each (at most 100 characters). Code keeps a pick only when its (kind, ref) is a candidate, the
line quotes no number that is not in the input, uses cosmetic words and the glossary's words, and
claims no improvement unless the kind is `celebrate` (a real change the wanted way). Dismissed
actions stay away for DISMISS_DAYS. Without Gemini (failure, cap, nothing valid) the top
candidates by fixed priority appear with fixed lines, so the cards never depend on the model.

Kept on users/{uid}: `proactive` {fingerprint, day, source, actions, computed_at, expires_at} and
`proactive_dismissed` {key: until day}. The fingerprint is the candidates themselves, so a new
check-in, a routine change or a new day recomputes on the next read; the reminders run refreshes
everyone's overnight (refresh_due).
"""

from __future__ import annotations

import hashlib
import json
import logging
import re
from datetime import UTC, date, datetime, timedelta
from typing import Any, Literal

from pydantic import BaseModel, Field

from app import (
    catalog,
    explain,
    gemini,
    glossary,
    numbers,
    plan,
    reminders,
    routine_check,
    routine_fix,
)
from app.results import measured_result
from app.store import Doc, Store

log = logging.getLogger("willow.proactive")

PROMPT_ID = "proactive"
Kind = Literal[
    "retake_photo",
    "fix_conflict",
    "add_missing_step",
    "trial_checkin_due",
    "verdict_due",
    "checkin_due",
    "explain_change",
    "celebrate",
    "try_split_face",
]
# Fixed priority (the fallback's order; also how ties in Gemini's picks are broken).
PRIORITY: dict[str, int] = {
    "retake_photo": 90,
    "fix_conflict": 85,
    "add_missing_step": 80,
    "trial_checkin_due": 75,
    "verdict_due": 70,
    "checkin_due": 65,
    "explain_change": 60,
    "celebrate": 55,
    "try_split_face": 40,
}
# Kept above Gemini's own order: a retake and a clash come first whatever it picked.
URGENT = {"retake_photo", "fix_conflict"}
MAX_ACTIONS = 3
LINE_MAX = 100
DISMISS_DAYS = 14
GEMINI_PER_DAY = 6  # per person; past it the rules answer
KEEP_H = 20  # a Gemini answer for the same state is reused this long
RETRY_H = 1  # a rules-only answer (Gemini failed) is asked again after this
RECENT_DAYS = 10  # a check-in this old still explains or celebrates
TRIAL_GAP_DAYS = 6
# skin tone is never a goal or a celebration; shine and glow are not shown (explain.NOT_SHOWN)
EXCLUDED = {"tone_ita", *explain.NOT_SHOWN}

# The one-tap action per kind: what the button says and where it goes (`checkin` opens the
# check-in sheet, `wisp` asks the question, a path navigates).
CTA: dict[str, tuple[str, str]] = {
    "retake_photo": ("Retake", "checkin"),
    "fix_conflict": ("Open the fix", "/routine"),
    "add_missing_step": ("Add a step", "/routine"),
    "trial_checkin_due": ("Open trial", "/trial/{ref}"),
    "verdict_due": ("Start check-in", "checkin"),
    "checkin_due": ("Start check-in", "checkin"),
    "explain_change": ("Ask Wisp", "wisp"),
    "celebrate": ("See progress", "/progress"),
    "try_split_face": ("Start a trial", "/routine"),
}


class Pick(BaseModel):
    kind: Kind
    ref: str = Field(max_length=64)
    line: str = Field(max_length=200)


class Picks(BaseModel):
    actions: list[Pick] = Field(default_factory=list, max_length=MAX_ACTIONS)


INSTRUCTIONS = """You are Willow's proactive assistant. Code has listed the actions that apply to
this person right now (CANDIDATES), each with its kind, ref and the facts behind it. Pick the 0-3
that would help them most today, most useful first, and write one line for each.

Rules:
- Only kinds and refs exactly as listed. Picking none is fine when nothing is worth a nudge.
- "line": one warm, calm sentence of at most 100 characters, addressed to the person ("your").
  Name products by brand or name, never by id. No numbers unless they appear in the facts.
- Never say a product works, improved or made something better; only a `celebrate` line may say a
  reading moved the way they wanted. Cosmetic words only, no condition names, nothing about skin
  tone or lightness. Say "check-in" (never "session") and "normal range". British spelling."""


# --- the person's state -------------------------------------------------------------------------


def _day(v: Any) -> date | None:
    if isinstance(v, datetime):
        return v.date()
    try:
        return date.fromisoformat(str(v)[:10]) if v else None
    except ValueError:
        return None


def _short(name: str, words: int = 4) -> str:
    return " ".join(name.split()[:words])


def _sessions(store: Store, uid: str) -> list[tuple[str, Doc]]:
    own = [(sid, d) for sid, d in store.sessions_list(uid) if not d.get("sample_id")]
    return sorted(own, key=lambda x: str(x[1].get("created_at") or ""))


def candidates(store: Store, uid: str, today: date, user: Doc | None = None) -> list[dict]:
    """Every action that applies now: {kind, ref, facts}. Deterministic and cheap (no model)."""
    user = user if user is not None else (store.user_get(uid) or {})
    profile = user.get("profile") or {}
    entries = [{"id": eid, **e} for eid, e in store.routine_list(uid)]
    active = [e for e in entries if not e.get("ended_at")]
    names = {e["id"]: _short(routine_check._name(e)) or "a product" for e in active}
    sessions = _sessions(store, uid)
    out: list[dict] = []

    # retake: the latest check-in failed, or its photos did not pass the quality checks
    if sessions:
        sid, last = sessions[-1]
        when = _day(last.get("created_at"))
        if when and (today - when).days <= RECENT_DAYS:
            result = measured_result(last) if last.get("status") == "done" else None
            if last.get("status") == "failed":
                out.append(
                    {
                        "kind": "retake_photo",
                        "ref": "not_measured",
                        "facts": "the last check-in's photos could not be measured",
                    }
                )
            elif result and not (result.get("quality") or {}).get("passed", True):
                out.append(
                    {
                        "kind": "retake_photo",
                        "ref": "photo_quality",
                        "facts": "the last check-in's photos did not pass the quality checks",
                    }
                )

    # routine: conflicts a schedule change clears, and the missing morning sunscreen
    # only for products whose use days the person has said: otherwise "used at the same time"
    # would be an assumption (the sample routine reads as every day)
    said = {e["id"] for e in entries if e.get("schedule") or e.get("sample")}
    fixes = [c for c in routine_fix.fixable(entries, profile, today) if set(c["products"]) <= said]
    for i, c in enumerate(fixes):
        pair = " and ".join(names.get(p, "a product") for p in c["products"])
        out.append(
            {
                "kind": "fix_conflict",
                "ref": f"c{i + 1}",
                "name": pair,
                "facts": f"{pair} are used at the same time: {c['issue']}",
            }
        )
    if any(
        "sunscreen" in g["need"].lower()
        for g in routine_check.findings_for(active, profile)["gaps"]
    ):
        out.append(
            {
                "kind": "add_missing_step",
                "ref": "am",
                "facts": "the routine has actives but no sunscreen in the morning",
            }
        )

    # trials: a running split-face trial with no check-in for a while
    trials = [(tid, t) for tid, t in store.trials_list(uid) if not t.get("ended_at")]
    last_done = max(
        (d for _, s in sessions if s.get("status") == "done" and (d := _day(s.get("created_at")))),
        default=None,
    )
    for tid, t in trials:
        start = _day(t.get("started_at"))
        since = max(d for d in (start, last_done) if d) if (start or last_done) else None
        if start and since and (today - since).days >= TRIAL_GAP_DAYS:
            out.append(
                {
                    "kind": "trial_checkin_due",
                    "ref": tid,
                    "name": _short(t.get("name") or ""),
                    "facts": f"split-face trial of {_short(t.get('name') or 'a product')} "
                    f"needs a check-in",
                }
            )

    # products whose evidence clock says they can be judged now (verdict week reached, 3 weeks open)
    for e in active:
        product = catalog.by_id(e.get("product_id") or "") if e.get("product_id") else None
        clock = plan.clock_for(product or e)
        start = _day(e.get("started_at"))
        if not clock or not start:
            continue
        weeks = int(clock["verdict_weeks"])
        used = (today - start).days
        if weeks * 7 <= used < weeks * 7 + 21:
            out.append(
                {
                    "kind": "verdict_due",
                    "ref": e["id"],
                    "name": names[e["id"]],
                    "facts": f"{names[e['id']]} started {weeks} weeks ago or more: its "
                    f"verdict window is open",
                }
            )
        elif 0 <= used <= 14 and not trials and product and _trial_fits(product):
            out.append(
                {
                    "kind": "try_split_face",
                    "ref": e["id"],
                    "name": names[e["id"]],
                    "facts": f"{names[e['id']]} is new in the routine and can be "
                    f"tested side by side",
                }
            )

    # check-in day by the person's own schedule, not done yet
    c = reminders.checkin_of(profile)
    if c and today.weekday() in c.days and last_done != today:
        out.append({"kind": "checkin_due", "ref": "today", "facts": "today is a check-in day"})

    # the latest measured check-in: readings beyond their normal range
    latest = next(
        (
            (sid, s)
            for sid, s in reversed(sessions)
            if s.get("status") == "done" and measured_result(s)
        ),
        None,
    )
    if (
        latest
        and (when := _day(latest[1].get("created_at")))
        and (today - when).days <= RECENT_DAYS
    ):
        moved = [
            m
            for m in measured_result(latest[1]).get("metrics", [])
            if m.get("verdict") == "real_change"
            and m["id"] not in EXCLUDED
            and m.get("delta") is not None
            and m.get("mdc95")
        ]
        moved.sort(key=lambda m: -abs(m["delta"] / m["mdc95"]))
        why = latest[1].get("why") or {}
        for m in moved[:2]:
            label = explain.label_of(m).lower()
            wanted = "increase" if m["id"] in explain.WANTED_HIGHER else "decrease"
            kind = "celebrate" if m.get("direction") == wanted else "explain_change"
            supported = len(((why.get(m["id"]) or {}).get("out") or {}).get("supported") or [])
            tail = (
                f"; {'an' if supported == 1 else 'some'} explanation checked" if supported else ""
            )
            out.append(
                {
                    "kind": kind,
                    "ref": m["id"],
                    "name": label,
                    "facts": f"{label} moved beyond its normal range, the "
                    f"{'wanted' if kind == 'celebrate' else 'other'} way{tail}",
                }
            )
    return out


def _trial_fits(product: Doc) -> bool:
    from app import trial

    return bool(trial.readings_for(product))


# --- picking and checking -----------------------------------------------------------------------


def key_of(kind: str, ref: str) -> str:
    return f"{kind}:{ref}"


def rule_line(c: dict) -> str:
    """The fixed line for a candidate (no numbers, glossary words)."""
    name = c.get("name") or "A product"
    lines = {
        "retake_photo": "Your last photos were hard to read: a retake by a window still counts.",
        "fix_conflict": f"{name} meet at the same time: a fix is ready.",
        "add_missing_step": "Your morning has actives but no sunscreen: one step keeps their work.",
        "trial_checkin_due": "Your split-face trial is due a check-in.",
        "verdict_due": f"{name} has had long enough: your next check-in can judge it.",
        "checkin_due": "Today is a check-in day: photos by a window take a few minutes.",
        "explain_change": f"Your {name} moved beyond its normal range: ask what might explain it.",
        "celebrate": f"Your {name} moved the way you wanted, beyond its normal range.",
        "try_split_face": f"New to {name}? A split-face trial shows if it suits your skin.",
    }
    line = lines[c["kind"]]
    if len(line) > LINE_MAX:  # a long product name: the line without it
        line = {
            "fix_conflict": "Two products meet at the same time: a fix is ready.",
            "verdict_due": "A product has had long enough: your next check-in can judge it.",
            "try_split_face": "A new product? A split-face trial shows if it suits your skin.",
        }.get(c["kind"], line[:LINE_MAX])
    return line


ID_LIKE = re.compile(r"\b[a-z]+_[a-z0-9_]+\b", re.I)


def check_line(line: str, kind: str, allowed: set[str], names: list[str]) -> str | None:
    """The line as shown, or None when any check fails."""
    line = glossary.normalise(" ".join(line.split()))
    if not line or len(line) > LINE_MAX or glossary.find_banned(line):
        return None
    if not numbers.only_known(line, allowed) or ID_LIKE.search(line):
        return None
    # wording rules read the line without the words of product names
    named = {w.lower() for n in names for w in re.findall(r"[A-Za-z]+", n)}
    words = re.sub(r"[A-Za-z]+", lambda m: "" if m[0].lower() in named else m[0], line)
    if explain.BANNED.search(words) or explain.SAFE.search(words):
        return None
    if kind != "celebrate" and explain.CHANGE_WORDS.search(words):
        return None
    return line


def prompt_of(cands: list[dict]) -> str:
    listed = [{"kind": c["kind"], "ref": c["ref"], "facts": c["facts"]} for c in cands]
    return f"CANDIDATES:\n{json.dumps(listed, indent=1)}"


def validate(out: Picks, cands: list[dict]) -> list[dict]:
    """Gemini's picks that pass every check, in its order (duplicates dropped)."""
    by_key = {key_of(c["kind"], c["ref"]): c for c in cands}
    allowed = numbers.in_text(prompt_of(cands))
    names = [c["name"] for c in cands if c.get("name")]
    kept: list[dict] = []
    for p in out.actions:
        k = key_of(p.kind, p.ref)
        if k not in by_key or any(a["key"] == k for a in kept):
            continue
        line = check_line(p.line, p.kind, allowed, names)
        if line:
            kept.append({"key": k, "kind": p.kind, "ref": p.ref, "line": line})
    return kept


def rules(cands: list[dict]) -> list[dict]:
    ranked = sorted(cands, key=lambda c: -PRIORITY[c["kind"]])
    return [
        {
            "key": key_of(c["kind"], c["ref"]),
            "kind": c["kind"],
            "ref": c["ref"],
            "line": rule_line(c),
        }
        for c in ranked[:MAX_ACTIONS]
    ]


def rank(actions: list[dict]) -> list[dict]:
    """Urgent kinds first, then the order given (Gemini's judgment, or the fixed priority)."""
    return sorted(actions, key=lambda a: (a["kind"] not in URGENT, actions.index(a)))


def ask_gemini(cands: list[dict]) -> list[dict] | None:
    """Validated picks, or None when Gemini failed. [] is a valid answer (nothing worth it)."""
    try:
        out = gemini.generate_json(
            PROMPT_ID,
            [prompt_of(cands)],
            Picks,
            instructions=INSTRUCTIONS,
            temperature=0.2,
            max_output_tokens=1024,
            timeout_ms=9000,
        )
    except gemini.GeminiError:
        return None
    return validate(out, cands)


def decorate(a: dict) -> dict:
    """The action as the app shows it: the line plus its one-tap button and Wisp question."""
    label, to = CTA[a["kind"]]
    return {**a, "cta": label, "to": to.replace("{ref}", a["ref"]), "ask": _ask(a)}


def _ask(a: dict) -> str:
    metric = a["ref"].replace("_", " ")
    return {
        "retake_photo": "How should I take my next photos?",
        "fix_conflict": "How do I keep the clashing products in my routine apart?",
        "add_missing_step": "What should I add to my morning routine?",
        "trial_checkin_due": "How is my split-face trial going?",
        "verdict_due": "Is the product I started working for me yet?",
        "checkin_due": "What should I look for in today's check-in?",
        "explain_change": f"Why did my {metric} change?",
        "celebrate": f"What helped my {metric}?",
        "try_split_face": "How does a split-face trial work?",
    }[a["kind"]]


# --- kept answers --------------------------------------------------------------------------------


def fingerprint(cands: list[dict], today: date) -> str:
    raw = json.dumps({"c": cands, "d": today.isoformat(), "v": 1}, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


def _aware(v: Any) -> datetime | None:
    if isinstance(v, datetime):
        return v if v.tzinfo else v.replace(tzinfo=UTC)
    try:
        return datetime.fromisoformat(str(v)) if v else None
    except ValueError:
        return None


def dismissed(user: Doc, today: date) -> set[str]:
    return {
        k
        for k, until in (user.get("proactive_dismissed") or {}).items()
        if (_day(until) or today) > today
    }


def compute(
    store: Store,
    uid: str,
    today: date,
    now: datetime,
    *,
    user: Doc | None = None,
    use_gemini: bool = True,
    save: bool = True,
) -> dict[str, Any]:
    """The person's actions now: the kept answer when the state is unchanged, else a new one."""
    user = user if user is not None else (store.user_get(uid) or {})
    cands = candidates(store, uid, today, user)
    fp = fingerprint(cands, today)
    kept = user.get("proactive") or {}
    expires = _aware(kept.get("expires_at"))
    if kept.get("fingerprint") == fp and expires and expires > now:
        doc = kept
    else:
        hidden = dismissed(user, today)
        live = [c for c in cands if key_of(c["kind"], c["ref"]) not in hidden]
        picked = None
        if (
            live
            and use_gemini
            and (not save or store.usage_incr(uid, today.isoformat(), PROMPT_ID) <= GEMINI_PER_DAY)
        ):
            picked = ask_gemini(live)
        source = "gemini" if picked is not None else "rules"
        actions = rank(picked if picked is not None else rules(live))
        hours = KEEP_H if source == "gemini" or not live else RETRY_H
        doc = {
            "fingerprint": fp,
            "day": today.isoformat(),
            "source": source,
            "actions": actions,
            "computed_at": now.isoformat(),
            "expires_at": (now + timedelta(hours=hours)).isoformat(),
        }
        if save:
            store.user_merge(uid, {"proactive": doc})
    hidden = dismissed(user, today)
    shown = [decorate(a) for a in doc["actions"] if a["key"] not in hidden]
    return {"actions": shown, "source": doc["source"], "computed_at": doc["computed_at"]}


def dismiss(store: Store, uid: str, key: str, today: date) -> None:
    until = (today + timedelta(days=DISMISS_DAYS)).isoformat()
    store.user_merge(uid, {"proactive_dismissed": {key: until}})


# --- overnight ------------------------------------------------------------------------------------

NIGHT_HOURS = range(2, 5)  # local 02:00-04:59: the run that refreshes everyone's actions
NIGHT_GEMINI_MAX = 40  # model calls per scheduler run; the rest get the rules (and Gemini on read)


def refresh_due(store: Store, now: datetime) -> dict[str, int]:
    """The reminders run, every 15 minutes: for each person whose local night it is and whose
    actions were not computed today, compute them (Gemini while the run's cap lasts)."""
    totals = {"refreshed": 0, "gemini": 0}
    for uid, doc in store.users_list():
        c = reminders.checkin_of(doc.get("profile"))
        local = now.astimezone(c.tz) if c else now
        if (
            local.hour not in NIGHT_HOURS
            or (doc.get("proactive") or {}).get("day") == local.date().isoformat()
        ):
            continue
        if not doc.get("proactive") and not doc.get("profile"):
            continue  # never opened Home: nothing to prepare
        try:
            out = compute(
                store,
                uid,
                local.date(),
                now,
                user=doc,
                use_gemini=totals["gemini"] < NIGHT_GEMINI_MAX,
            )
        except Exception:  # one person's data never stops the run
            log.exception("proactive refresh failed")
            continue
        totals["refreshed"] += 1
        totals["gemini"] += out["source"] == "gemini"
    return totals
