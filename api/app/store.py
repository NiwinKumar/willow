"""Persistence for users/{uid}/** (CONTRACT.md section 4).

`FirestoreStore` is the real one; `MemoryStore` backs local dev without credentials and the tests.
Routes get the store through `Depends(get_store)`.

`result` is kept as a JSON string (`result_json`): Firestore cannot hold arrays of arrays, and ROI
polygons are exactly that.
"""

import copy
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from typing import Any, Protocol

from app import gcp

Doc = dict[str, Any]


class Store(Protocol):
    def session_get(self, uid: str, sid: str) -> Doc | None: ...
    def session_set(self, uid: str, sid: str, doc: Doc) -> None: ...
    def session_update(self, uid: str, sid: str, fields: Doc) -> None: ...
    def sessions_list(self, uid: str) -> list[tuple[str, Doc]]: ...
    def session_claim(self, uid: str, sid: str, stale: timedelta) -> bool: ...
    def baseline_get(self, uid: str, site: str) -> Doc | None: ...
    def baseline_set(self, uid: str, site: str, doc: Doc) -> None: ...
    def baseline_delete(self, uid: str, site: str) -> None: ...
    def routine_list(self, uid: str) -> list[tuple[str, Doc]]: ...
    def routine_get(self, uid: str, entry_id: str) -> Doc | None: ...
    def routine_set(self, uid: str, entry_id: str, doc: Doc) -> None: ...
    def routine_delete(self, uid: str, entry_id: str) -> None: ...
    def routine_log_mark(self, uid: str, day: str, entry_id: str, slot: str, used: bool) -> Doc: ...
    def routine_logs(self, uid: str, first: str, last: str) -> list[Doc]: ...
    def routine_log_forget(self, uid: str, entry_id: str, days: list[str]) -> None: ...
    def usage_incr(self, uid: str, day: str, key: str, delta: int = 1) -> int: ...
    def user_get(self, uid: str) -> Doc | None: ...
    def user_merge(self, uid: str, fields: Doc) -> None: ...
    def users_list(self) -> list[tuple[str, Doc]]: ...
    def delete_user(self, uid: str) -> None: ...
    def product_tests_list(self, uid: str) -> list[tuple[str, Doc]]: ...
    def product_test_get(self, uid: str, test_id: str) -> Doc | None: ...
    def product_test_set(self, uid: str, test_id: str, doc: Doc) -> None: ...
    def product_test_delete(self, uid: str, test_id: str) -> None: ...
    def trials_list(self, uid: str) -> list[tuple[str, Doc]]: ...
    def trial_get(self, uid: str, trial_id: str) -> Doc | None: ...
    def trial_set(self, uid: str, trial_id: str, doc: Doc) -> None: ...
    def push_list(self, uid: str) -> list[tuple[str, Doc]]: ...
    def push_set(self, uid: str, sub_id: str, doc: Doc) -> None: ...
    def push_delete(self, uid: str, sub_id: str) -> None: ...
    def reminder_claim(self, uid: str, day: str, doc: Doc) -> bool: ...
    # Advisor (slice F): read today's counters without counting; the chat history.
    def usage_get(self, uid: str, day: str) -> Doc: ...
    def advisor_add(self, uid: str, turns: list[Doc], keep: int) -> None: ...
    def advisor_list(self, uid: str) -> list[Doc]: ...
    def advisor_clear(self, uid: str) -> None: ...
    # Proof-gated promotion (app/campaigns.py): campaigns/{id}, daily/{day}, seen/{key}.
    def campaign_set(self, cid: str, doc: Doc) -> None: ...
    def campaign_get(self, cid: str) -> Doc | None: ...
    def campaign_update(self, cid: str, fields: Doc) -> None: ...
    def campaign_delete(self, cid: str) -> None: ...
    def campaigns_of(self, uid: str) -> list[tuple[str, Doc]]: ...
    def campaigns_active(self) -> list[tuple[str, Doc]]: ...
    def campaign_days(self, cid: str) -> list[tuple[str, Doc]]: ...
    def campaign_event(self, cid: str, day: str, seen_id: str, kind: str) -> bool: ...
    # Randomised holdout: campaigns/{id}/members/{sha(uid)} {group, first_day, added}.
    def campaign_member_join(self, cid: str, member_id: str, doc: Doc) -> Doc: ...
    def campaign_member_get(self, cid: str, member_id: str) -> Doc | None: ...
    def campaign_member_update(self, cid: str, member_id: str, fields: Doc) -> None: ...
    def campaign_members(self, cid: str) -> list[Doc]: ...
    def campaign_seed(
        self, cid: str, doc: Doc, days: list[Doc], members: list[tuple[str, Doc]]
    ) -> None: ...
    # Shelf vs results (app/shelf.py): shelf/{uid}, the retailer's uploaded facings or stock.
    def shelf_get(self, uid: str) -> Doc | None: ...
    def shelf_set(self, uid: str, doc: Doc) -> None: ...
    def shelf_delete(self, uid: str) -> None: ...
    # AutoCampaign (app/autopilot.py): campaign_rules/{id}, autopilot_activity/{id}.
    def rule_set(self, rid: str, doc: Doc) -> None: ...
    def rule_get(self, rid: str) -> Doc | None: ...
    def rule_update(self, rid: str, fields: Doc) -> None: ...
    def rule_delete(self, rid: str) -> None: ...
    def rules_of(self, uid: str) -> list[tuple[str, Doc]]: ...
    def rules_all(self) -> list[tuple[str, Doc]]: ...
    def activity_add(self, aid: str, doc: Doc) -> bool: ...
    def activity_get(self, aid: str) -> Doc | None: ...
    def activity_update(self, aid: str, fields: Doc) -> None: ...
    def activities_of(self, uid: str) -> list[tuple[str, Doc]]: ...
    def activity_delete(self, aid: str) -> None: ...
    # Product requests (app/product_requests.py): users/{uid}/product_requests/{id}, and one
    # product_requests/{key} per requested product with who asked (so all of them hear back).
    def product_request_set(self, uid: str, rid: str, doc: Doc) -> None: ...
    def product_request_update(self, uid: str, rid: str, fields: Doc) -> None: ...
    def product_requests_of(self, uid: str) -> list[tuple[str, Doc]]: ...
    def product_wish_add(self, key: str, uid: str, doc: Doc) -> Doc: ...
    def product_wish_get(self, key: str) -> Doc | None: ...
    def product_wish_update(self, key: str, fields: Doc) -> None: ...
    def product_wishes(self) -> list[tuple[str, Doc]]: ...
    # The validation survey (app/survey.py): survey_responses/{id}, and survey_contacts/{id} for
    # the few who leave an email (kept apart from the answers).
    def survey_response_set(self, rid: str, doc: Doc) -> None: ...
    def survey_response_update(self, rid: str, fields: Doc) -> None: ...
    def survey_responses(self) -> list[tuple[str, Doc]]: ...
    def survey_contact_set(self, rid: str, doc: Doc) -> None: ...
    def survey_contact_get(self, rid: str) -> Doc | None: ...
    # The early-access waitlist (routes/waitlist_routes.py): waitlist/{sha256(email)[:32]}.
    def waitlist_get(self, key: str) -> Doc | None: ...
    def waitlist_set(self, key: str, doc: Doc) -> None: ...

    # -- Finals block (builder C) -----------------------------------------------------------
    # Store clicks (app/clicks.py): store_clicks/{auto} {product_id, store, surface, day, at}
    # (no uid stored).
    def click_add(self, day: str, doc: Doc) -> None: ...
    def clicks_since(self, first_day: str) -> list[Doc]: ...
    # Proof by Willow organisations (app/proof_orgs.py). Instances and orgs are seeded
    # (api/seed/proof_instances.json); only what people create is stored:
    # proof_members/{instance}__{org}__{uid} {instance, org_id, uid, role, demo, joined_at}
    def proof_member_get(self, instance: str, org: str, uid: str) -> Doc | None: ...
    def proof_member_set(self, instance: str, org: str, uid: str, doc: Doc) -> None: ...
    def proof_members_of_user(self, uid: str) -> list[Doc]: ...
    def proof_members_of_org(self, org: str) -> list[Doc]: ...
    # proof_invites/{id} {org_id, email_hash, email_hint, role, status, created_at}
    def proof_invite_set(self, iid: str, doc: Doc) -> None: ...
    def proof_invites_of(self, org: str) -> list[tuple[str, Doc]]: ...
    # proof_orgs/{org} {policy, plan, updated_at}: the org's settings (absent = defaults)
    def proof_org_get(self, org: str) -> Doc | None: ...
    def proof_org_set(self, org: str, doc: Doc) -> None: ...
    # proof_orgs/{org}/decisions/{key} {status, reason, updated_at, by_role}: current state;
    # proof_decision_log/{id} {org_id, key, status, reason, at, by_role, snapshot}: append-only
    def proof_decision_set(self, org: str, key: str, doc: Doc) -> None: ...
    def proof_decisions(self, org: str) -> list[tuple[str, Doc]]: ...
    def proof_decision_log_add(self, lid: str, doc: Doc) -> None: ...
    def proof_decision_log(self, org: str) -> list[Doc]: ...
    # proof_requests/{id} {instance, from_org, to_org, product_id, message, snapshot, status,
    # reply, created_at, updated_at}: one doc, read by both orgs (outbox and inbox)
    def proof_request_set(self, rid: str, doc: Doc) -> None: ...
    def proof_request_get(self, rid: str) -> Doc | None: ...
    def proof_request_update(self, rid: str, fields: Doc) -> None: ...
    def proof_requests_from(self, org: str) -> list[tuple[str, Doc]]: ...
    def proof_requests_to(self, org: str) -> list[tuple[str, Doc]]: ...
    # proof_claims/{id} {org_id, product_id, text, statements, cohort, exportable, status, ...}
    def proof_claim_set(self, cid: str, doc: Doc) -> None: ...
    def proof_claim_get(self, cid: str) -> Doc | None: ...
    def proof_claim_update(self, cid: str, fields: Doc) -> None: ...
    def proof_claims_of(self, org: str) -> list[tuple[str, Doc]]: ...
    # proof_ranges/{org} {filename, source, rows[{line, gtin, product_id, brand, name, category,
    # price, facings, match, status}], uploaded_at, by_role}: the org's connected range (item file)
    def proof_range_get(self, org: str) -> Doc | None: ...
    def proof_range_set(self, org: str, doc: Doc) -> None: ...
    def proof_range_delete(self, org: str) -> None: ...

    # -- P1 block (Proof Ask conversations, routes/proof_routes.py) ---------------------------
    # proof_ask_threads/{id} {org_id, uid, title, created_at, updated_at, turns[{q, answer, at}]}:
    # one person's conversation with Ask inside one org; private to that person. Read by uid
    # (single-field query) and filtered by org in code, so no composite index is needed.
    def proof_ask_thread_get(self, tid: str) -> Doc | None: ...
    def proof_ask_thread_set(self, tid: str, doc: Doc) -> None: ...
    def proof_ask_thread_delete(self, tid: str) -> None: ...
    def proof_ask_threads_of(self, uid: str) -> list[tuple[str, Doc]]: ...


def _running(doc: Doc, stale: timedelta) -> bool:
    started = doc.get("processing_started_at")
    return (
        doc.get("status") == "processing"
        and isinstance(started, datetime)
        and datetime.now(UTC) - started < stale
    )


class FirestoreStore:
    def _db(self):
        return gcp.firestore_client()

    def session_get(self, uid: str, sid: str) -> Doc | None:
        snap = self._db().document(f"users/{uid}/sessions/{sid}").get()
        return snap.to_dict() if snap.exists else None

    def session_set(self, uid: str, sid: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/sessions/{sid}").set(doc)

    def session_update(self, uid: str, sid: str, fields: Doc) -> None:
        self._db().document(f"users/{uid}/sessions/{sid}").update(fields)

    def session_claim(self, uid: str, sid: str, stale: timedelta) -> bool:
        """Atomically move a session to "processing" unless another analysis is already running
        (and not stale). Two tabs or a reload can no longer both run the engine."""
        from google.cloud import firestore

        db = self._db()
        ref = db.document(f"users/{uid}/sessions/{sid}")

        @firestore.transactional
        def claim(tx) -> bool:
            snap = ref.get(transaction=tx)
            doc = snap.to_dict() or {}
            if _running(doc, stale):
                return False
            tx.update(ref, {"status": "processing", "processing_started_at": datetime.now(UTC)})
            return True

        return claim(db.transaction())

    def sessions_list(self, uid: str) -> list[tuple[str, Doc]]:
        # A person has tens of sessions at most; filter and sort in Python, no composite index.
        snaps = self._db().collection(f"users/{uid}/sessions").stream()
        return [(s.id, s.to_dict()) for s in snaps]

    def baseline_get(self, uid: str, site: str) -> Doc | None:
        snap = self._db().document(f"users/{uid}/baselines/{site}").get()
        return snap.to_dict() if snap.exists else None

    def baseline_set(self, uid: str, site: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/baselines/{site}").set(doc)

    def baseline_delete(self, uid: str, site: str) -> None:
        self._db().document(f"users/{uid}/baselines/{site}").delete()

    def routine_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(s.id, s.to_dict()) for s in self._db().collection(f"users/{uid}/routine").stream()]

    def routine_get(self, uid: str, entry_id: str) -> Doc | None:
        snap = self._db().document(f"users/{uid}/routine/{entry_id}").get()
        return snap.to_dict() if snap.exists else None

    def routine_set(self, uid: str, entry_id: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/routine/{entry_id}").set(doc)

    def routine_delete(self, uid: str, entry_id: str) -> None:
        self._db().document(f"users/{uid}/routine/{entry_id}").delete()

    def routine_log_mark(self, uid: str, day: str, entry_id: str, slot: str, used: bool) -> Doc:
        """users/{uid}/routine_log/{day}: {date, used: {entry_id: [slots]}}; atomic per tick."""
        from google.cloud import firestore

        ref = self._db().document(f"users/{uid}/routine_log/{day}")
        change = firestore.ArrayUnion([slot]) if used else firestore.ArrayRemove([slot])
        ref.set(
            {"date": day, "used": {entry_id: change}, "updated_at": datetime.now(UTC)},
            merge=True,
        )
        return ref.get().to_dict() or {"date": day, "used": {}}

    def routine_logs(self, uid: str, first: str, last: str) -> list[Doc]:
        q = (
            self._db()
            .collection(f"users/{uid}/routine_log")
            .where("date", ">=", first)
            .where("date", "<=", last)
        )
        return sorted((s.to_dict() for s in q.stream()), key=lambda d: d["date"])

    def routine_log_forget(self, uid: str, entry_id: str, days: list[str]) -> None:
        """Drop one product's ticks from these days (the product was removed)."""
        from google.cloud import firestore
        from google.cloud.firestore_v1.field_path import FieldPath

        db = self._db()
        path = FieldPath("used", entry_id).to_api_repr()  # quoted: ids may hold "-"
        for start in range(0, len(days), 450):  # a batch holds at most 500 writes
            batch = db.batch()
            for day in days[start : start + 450]:
                batch.update(
                    db.document(f"users/{uid}/routine_log/{day}"), {path: firestore.DELETE_FIELD}
                )
            batch.commit()

    def user_get(self, uid: str) -> Doc | None:
        snap = self._db().document(f"users/{uid}").get()
        return snap.to_dict() if snap.exists else None

    def user_merge(self, uid: str, fields: Doc) -> None:
        self._db().document(f"users/{uid}").set(fields, merge=True)

    def users_list(self) -> list[tuple[str, Doc]]:
        return [(s.id, s.to_dict()) for s in self._db().collection("users").stream()]

    def usage_incr(self, uid: str, day: str, key: str, delta: int = 1) -> int:
        from google.cloud import firestore

        ref = self._db().document(f"users/{uid}/usage/{day}")
        ref.set({key: firestore.Increment(delta)}, merge=True)
        return int((ref.get().to_dict() or {}).get(key, 0))

    def delete_user(self, uid: str) -> None:
        from google.cloud import firestore

        db = self._db()
        # recursive: every subcollection goes too (sessions, routine, usage, advisor_messages,
        # product_requests); and the person leaves every product request they were counted in
        wishes = db.collection("product_requests").where("requesters", "array_contains", uid)
        for snap in wishes.stream():
            n = len([u for u in (snap.to_dict() or {}).get("requesters", []) if u != uid])
            snap.reference.update({"requesters": firestore.ArrayRemove([uid]), "count": n})
        db.recursive_delete(db.document(f"users/{uid}"))

    def product_tests_list(self, uid: str) -> list[tuple[str, Doc]]:
        snaps = self._db().collection(f"users/{uid}/product_tests").stream()
        return [(s.id, s.to_dict()) for s in snaps]

    def product_test_get(self, uid: str, test_id: str) -> Doc | None:
        snap = self._db().document(f"users/{uid}/product_tests/{test_id}").get()
        return snap.to_dict() if snap.exists else None

    def product_test_set(self, uid: str, test_id: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/product_tests/{test_id}").set(doc)

    def product_test_delete(self, uid: str, test_id: str) -> None:
        self._db().document(f"users/{uid}/product_tests/{test_id}").delete()

    # split-face trials (app/trial.py): users/{uid}/trials/{trial_id}
    def trials_list(self, uid: str) -> list[tuple[str, Doc]]:
        snaps = self._db().collection(f"users/{uid}/trials").stream()
        return [(s.id, s.to_dict()) for s in snaps]

    def trial_get(self, uid: str, trial_id: str) -> Doc | None:
        snap = self._db().document(f"users/{uid}/trials/{trial_id}").get()
        return snap.to_dict() if snap.exists else None

    def trial_set(self, uid: str, trial_id: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/trials/{trial_id}").set(doc)

    def push_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(s.id, s.to_dict()) for s in self._db().collection(f"users/{uid}/push").stream()]

    def push_set(self, uid: str, sub_id: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/push/{sub_id}").set(doc)

    def push_delete(self, uid: str, sub_id: str) -> None:
        self._db().document(f"users/{uid}/push/{sub_id}").delete()

    def reminder_claim(self, uid: str, day: str, doc: Doc) -> bool:
        """users/{uid}/reminders_sent/{day}: created once; a second run that day gets False."""
        from google.api_core.exceptions import AlreadyExists, Conflict

        try:
            self._db().document(f"users/{uid}/reminders_sent/{day}").create(doc)
        except (AlreadyExists, Conflict):
            return False
        return True

    def usage_get(self, uid: str, day: str) -> Doc:
        snap = self._db().document(f"users/{uid}/usage/{day}").get()
        return (snap.to_dict() or {}) if snap.exists else {}

    def advisor_add(self, uid: str, turns: list[Doc], keep: int) -> None:
        from google.cloud import firestore

        db = self._db()
        col = db.collection(f"users/{uid}/advisor_messages")
        batch = db.batch()
        for t in turns:
            batch.set(col.document(t["id"]), {k: v for k, v in t.items() if k != "id"})
        batch.commit()
        # newest `keep` stay: everything older goes
        old = col.order_by("created_at", direction=firestore.Query.DESCENDING).offset(keep)
        refs = [s.reference for s in old.select([]).stream()]
        for i in range(0, len(refs), 400):
            prune = db.batch()
            for ref in refs[i : i + 400]:
                prune.delete(ref)
            prune.commit()

    def advisor_list(self, uid: str) -> list[Doc]:
        col = self._db().collection(f"users/{uid}/advisor_messages")
        return [{"id": s.id, **s.to_dict()} for s in col.order_by("created_at").stream()]

    def advisor_clear(self, uid: str) -> None:
        db = self._db()
        db.recursive_delete(db.collection(f"users/{uid}/advisor_messages"))

    def campaign_set(self, cid: str, doc: Doc) -> None:
        self._db().document(f"campaigns/{cid}").set(doc)

    def campaign_get(self, cid: str) -> Doc | None:
        snap = self._db().document(f"campaigns/{cid}").get()
        return snap.to_dict() if snap.exists else None

    def campaign_update(self, cid: str, fields: Doc) -> None:
        self._db().document(f"campaigns/{cid}").update(fields)

    def campaign_delete(self, cid: str) -> None:
        db = self._db()
        db.recursive_delete(db.document(f"campaigns/{cid}"))  # daily counters and seen keys too

    def campaigns_of(self, uid: str) -> list[tuple[str, Doc]]:
        # single-field equality: Firestore's automatic index, no composite index
        q = self._db().collection("campaigns").where("owner_uid", "==", uid)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def campaigns_active(self) -> list[tuple[str, Doc]]:
        q = self._db().collection("campaigns").where("status", "==", "active")
        return [(s.id, s.to_dict()) for s in q.stream()]

    def campaign_days(self, cid: str) -> list[tuple[str, Doc]]:
        snaps = self._db().collection(f"campaigns/{cid}/daily").stream()
        return [(s.id, s.to_dict()) for s in snaps]

    def campaign_event(self, cid: str, day: str, seen_id: str, kind: str) -> bool:
        """Atomically: count `kind` once per person per day (seen/{seen_id}); a click or an add
        only after an impression that day. Returns whether it counted."""
        from google.cloud import firestore

        db = self._db()
        seen = db.document(f"campaigns/{cid}/seen/{seen_id}")
        daily = db.document(f"campaigns/{cid}/daily/{day}")

        @firestore.transactional
        def count(tx) -> bool:
            had = seen.get(transaction=tx).to_dict() or {}
            if had.get(kind) or (kind != "impression" and not had.get("impression")):
                return False
            tx.set(seen, {"day": day, kind: True}, merge=True)
            tx.set(daily, {"day": day, f"{kind}s": firestore.Increment(1)}, merge=True)
            return True

        return count(db.transaction())

    def campaign_member_join(self, cid: str, member_id: str, doc: Doc) -> Doc:
        """Create-if-absent: the first assignment stands; returns the doc on record."""
        from google.api_core.exceptions import AlreadyExists, Conflict

        ref = self._db().document(f"campaigns/{cid}/members/{member_id}")
        try:
            ref.create(doc)
            return dict(doc)
        except (AlreadyExists, Conflict):
            return ref.get().to_dict() or dict(doc)

    def campaign_member_get(self, cid: str, member_id: str) -> Doc | None:
        snap = self._db().document(f"campaigns/{cid}/members/{member_id}").get()
        return snap.to_dict() if snap.exists else None

    def campaign_member_update(self, cid: str, member_id: str, fields: Doc) -> None:
        self._db().document(f"campaigns/{cid}/members/{member_id}").update(fields)

    def campaign_members(self, cid: str) -> list[Doc]:
        return [s.to_dict() for s in self._db().collection(f"campaigns/{cid}/members").stream()]

    def campaign_seed(
        self, cid: str, doc: Doc, days: list[Doc], members: list[tuple[str, Doc]]
    ) -> None:
        """A sample campaign (app/dev_seed.py) in batched writes: its daily rows and members
        first, the campaign itself last, so a campaign never shows half written. Every write
        is a set, so seeding again rewrites the same documents."""
        db = self._db()
        writes = [(db.document(f"campaigns/{cid}/daily/{d['day']}"), d) for d in days]
        writes += [(db.document(f"campaigns/{cid}/members/{mid}"), m) for mid, m in members]
        writes.append((db.document(f"campaigns/{cid}"), doc))
        for start in range(0, len(writes), 450):  # a batch holds at most 500 writes
            batch = db.batch()
            for ref, data in writes[start : start + 450]:
                batch.set(ref, data)
            batch.commit()

    def shelf_get(self, uid: str) -> Doc | None:
        snap = self._db().document(f"shelf/{uid}").get()
        return snap.to_dict() if snap.exists else None

    def shelf_set(self, uid: str, doc: Doc) -> None:
        self._db().document(f"shelf/{uid}").set(doc)

    def shelf_delete(self, uid: str) -> None:
        self._db().document(f"shelf/{uid}").delete()

    def rule_set(self, rid: str, doc: Doc) -> None:
        self._db().document(f"campaign_rules/{rid}").set(doc)

    def rule_get(self, rid: str) -> Doc | None:
        snap = self._db().document(f"campaign_rules/{rid}").get()
        return snap.to_dict() if snap.exists else None

    def rule_update(self, rid: str, fields: Doc) -> None:
        self._db().document(f"campaign_rules/{rid}").update(fields)

    def rule_delete(self, rid: str) -> None:
        self._db().document(f"campaign_rules/{rid}").delete()

    def rules_of(self, uid: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("campaign_rules").where("owner_uid", "==", uid)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def rules_all(self) -> list[tuple[str, Doc]]:
        q = self._db().collection("campaign_rules").where("enabled", "==", True)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def activity_add(self, aid: str, doc: Doc) -> bool:
        """Create once: an id already written (the same action on the same day) is left alone."""
        from google.api_core.exceptions import AlreadyExists

        try:
            self._db().document(f"autopilot_activity/{aid}").create(doc)
        except AlreadyExists:
            return False
        return True

    def activity_get(self, aid: str) -> Doc | None:
        snap = self._db().document(f"autopilot_activity/{aid}").get()
        return snap.to_dict() if snap.exists else None

    def activity_update(self, aid: str, fields: Doc) -> None:
        self._db().document(f"autopilot_activity/{aid}").update(fields)

    def activity_delete(self, aid: str) -> None:
        self._db().document(f"autopilot_activity/{aid}").delete()

    def activities_of(self, uid: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("autopilot_activity").where("owner_uid", "==", uid)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def product_request_set(self, uid: str, rid: str, doc: Doc) -> None:
        self._db().document(f"users/{uid}/product_requests/{rid}").set(doc)

    def product_request_update(self, uid: str, rid: str, fields: Doc) -> None:
        self._db().document(f"users/{uid}/product_requests/{rid}").update(fields)

    def product_requests_of(self, uid: str) -> list[tuple[str, Doc]]:
        snaps = self._db().collection(f"users/{uid}/product_requests").stream()
        return [(s.id, s.to_dict()) for s in snaps]

    def product_wish_add(self, key: str, uid: str, doc: Doc) -> Doc:
        """Count this person once for the product (a transaction, so two at once both count)."""
        from google.cloud import firestore

        db = self._db()
        ref = db.document(f"product_requests/{key}")

        @firestore.transactional
        def add(tx) -> Doc:
            snap = ref.get(transaction=tx)
            cur = snap.to_dict() if snap.exists else {**doc, "requesters": [], "count": 0}
            if uid not in cur["requesters"]:
                cur["requesters"] = [*cur["requesters"], uid]
                cur["count"] = len(cur["requesters"])
            cur["last_at"] = doc["last_at"]
            tx.set(ref, cur)
            return cur

        return add(db.transaction())

    def product_wish_get(self, key: str) -> Doc | None:
        snap = self._db().document(f"product_requests/{key}").get()
        return snap.to_dict() if snap.exists else None

    def product_wish_update(self, key: str, fields: Doc) -> None:
        self._db().document(f"product_requests/{key}").update(fields)

    def product_wishes(self) -> list[tuple[str, Doc]]:
        return [(s.id, s.to_dict()) for s in self._db().collection("product_requests").stream()]

    def survey_response_set(self, rid: str, doc: Doc) -> None:
        self._db().document(f"survey_responses/{rid}").set(doc)

    def survey_response_update(self, rid: str, fields: Doc) -> None:
        self._db().document(f"survey_responses/{rid}").update(fields)

    def survey_responses(self) -> list[tuple[str, Doc]]:
        return [(s.id, s.to_dict()) for s in self._db().collection("survey_responses").stream()]

    def survey_contact_set(self, rid: str, doc: Doc) -> None:
        self._db().document(f"survey_contacts/{rid}").set(doc)

    def survey_contact_get(self, rid: str) -> Doc | None:
        snap = self._db().document(f"survey_contacts/{rid}").get()
        return snap.to_dict() if snap.exists else None

    def waitlist_get(self, key: str) -> Doc | None:
        snap = self._db().document(f"waitlist/{key}").get()
        return snap.to_dict() if snap.exists else None

    def waitlist_set(self, key: str, doc: Doc) -> None:
        self._db().document(f"waitlist/{key}").set(doc)

    # -- Finals block (builder C): see the Store protocol for the paths -----------------------
    def click_add(self, day: str, doc: Doc) -> None:
        self._db().collection("store_clicks").add({**doc, "day": day})

    def clicks_since(self, first_day: str) -> list[Doc]:
        q = self._db().collection("store_clicks").where("day", ">=", first_day)
        return [s.to_dict() for s in q.stream()]

    def proof_member_get(self, instance: str, org: str, uid: str) -> Doc | None:
        snap = self._db().document(f"proof_members/{instance}__{org}__{uid}").get()
        return snap.to_dict() if snap.exists else None

    def proof_member_set(self, instance: str, org: str, uid: str, doc: Doc) -> None:
        self._db().document(f"proof_members/{instance}__{org}__{uid}").set(doc)

    def proof_members_of_user(self, uid: str) -> list[Doc]:
        q = self._db().collection("proof_members").where("uid", "==", uid)
        return [s.to_dict() for s in q.stream()]

    def proof_members_of_org(self, org: str) -> list[Doc]:
        q = self._db().collection("proof_members").where("org_id", "==", org)
        return [s.to_dict() for s in q.stream()]

    def proof_invite_set(self, iid: str, doc: Doc) -> None:
        self._db().document(f"proof_invites/{iid}").set(doc)

    def proof_invites_of(self, org: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("proof_invites").where("org_id", "==", org)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def proof_org_get(self, org: str) -> Doc | None:
        snap = self._db().document(f"proof_orgs/{org}").get()
        return snap.to_dict() if snap.exists else None

    def proof_org_set(self, org: str, doc: Doc) -> None:
        self._db().document(f"proof_orgs/{org}").set(doc)

    def proof_decision_set(self, org: str, key: str, doc: Doc) -> None:
        self._db().document(f"proof_orgs/{org}/decisions/{key}").set(doc)

    def proof_decisions(self, org: str) -> list[tuple[str, Doc]]:
        snaps = self._db().collection(f"proof_orgs/{org}/decisions").stream()
        return [(s.id, s.to_dict()) for s in snaps]

    def proof_decision_log_add(self, lid: str, doc: Doc) -> None:
        self._db().document(f"proof_decision_log/{lid}").set(doc)

    def proof_decision_log(self, org: str) -> list[Doc]:
        q = self._db().collection("proof_decision_log").where("org_id", "==", org)
        return [s.to_dict() for s in q.stream()]

    def proof_request_set(self, rid: str, doc: Doc) -> None:
        self._db().document(f"proof_requests/{rid}").set(doc)

    def proof_request_get(self, rid: str) -> Doc | None:
        snap = self._db().document(f"proof_requests/{rid}").get()
        return snap.to_dict() if snap.exists else None

    def proof_request_update(self, rid: str, fields: Doc) -> None:
        self._db().document(f"proof_requests/{rid}").update(fields)

    def proof_requests_from(self, org: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("proof_requests").where("from_org", "==", org)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def proof_requests_to(self, org: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("proof_requests").where("to_org", "==", org)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def proof_claim_set(self, cid: str, doc: Doc) -> None:
        self._db().document(f"proof_claims/{cid}").set(doc)

    def proof_claim_get(self, cid: str) -> Doc | None:
        snap = self._db().document(f"proof_claims/{cid}").get()
        return snap.to_dict() if snap.exists else None

    def proof_claim_update(self, cid: str, fields: Doc) -> None:
        self._db().document(f"proof_claims/{cid}").update(fields)

    def proof_claims_of(self, org: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("proof_claims").where("org_id", "==", org)
        return [(s.id, s.to_dict()) for s in q.stream()]

    def proof_range_get(self, org: str) -> Doc | None:
        snap = self._db().document(f"proof_ranges/{org}").get()
        return snap.to_dict() if snap.exists else None

    def proof_range_set(self, org: str, doc: Doc) -> None:
        self._db().document(f"proof_ranges/{org}").set(doc)

    def proof_range_delete(self, org: str) -> None:
        self._db().document(f"proof_ranges/{org}").delete()

    # -- P1 block (Proof Ask conversations): see the Store protocol for the path -------------
    def proof_ask_thread_get(self, tid: str) -> Doc | None:
        snap = self._db().document(f"proof_ask_threads/{tid}").get()
        return snap.to_dict() if snap.exists else None

    def proof_ask_thread_set(self, tid: str, doc: Doc) -> None:
        self._db().document(f"proof_ask_threads/{tid}").set(doc)

    def proof_ask_thread_delete(self, tid: str) -> None:
        self._db().document(f"proof_ask_threads/{tid}").delete()

    def proof_ask_threads_of(self, uid: str) -> list[tuple[str, Doc]]:
        q = self._db().collection("proof_ask_threads").where("uid", "==", uid)
        return [(s.id, s.to_dict()) for s in q.stream()]


class MemoryStore:
    def __init__(self) -> None:
        self.sessions: dict[tuple[str, str], Doc] = {}
        self.baselines: dict[tuple[str, str], Doc] = {}
        self.routine: dict[tuple[str, str], Doc] = {}
        self.routine_log: dict[tuple[str, str], Doc] = {}
        self.usage: dict[tuple[str, str, str], int] = {}
        self.users: dict[str, Doc] = {}
        self.product_tests: dict[tuple[str, str], Doc] = {}
        self.trials: dict[tuple[str, str], Doc] = {}
        self.push: dict[tuple[str, str], Doc] = {}
        self.reminders_sent: dict[tuple[str, str], Doc] = {}
        self.advisor: dict[tuple[str, str], Doc] = {}
        self.campaigns: dict[str, Doc] = {}
        self.campaign_daily: dict[tuple[str, str], Doc] = {}
        self.campaign_seen: dict[tuple[str, str], Doc] = {}
        self.campaign_member: dict[tuple[str, str], Doc] = {}
        self.shelf: dict[str, Doc] = {}
        self.rules: dict[str, Doc] = {}
        self.activity: dict[str, Doc] = {}
        self.product_requests: dict[tuple[str, str], Doc] = {}
        self.wishes: dict[str, Doc] = {}
        self.survey: dict[str, Doc] = {}
        self.survey_contacts: dict[str, Doc] = {}
        self.waitlist: dict[str, Doc] = {}
        # Finals block (builder C)
        self.clicks: list[Doc] = []
        self.proof_members: dict[tuple[str, str, str], Doc] = {}
        self.proof_invites: dict[str, Doc] = {}
        self.proof_orgs: dict[str, Doc] = {}
        self.proof_decisions_: dict[tuple[str, str], Doc] = {}
        self.proof_log: dict[str, Doc] = {}
        self.proof_requests: dict[str, Doc] = {}
        self.proof_claims: dict[str, Doc] = {}
        self.proof_ranges: dict[str, Doc] = {}
        # P1 block (Proof Ask conversations)
        self.proof_ask_threads: dict[str, Doc] = {}

    def session_get(self, uid: str, sid: str) -> Doc | None:
        doc = self.sessions.get((uid, sid))
        return copy.deepcopy(doc) if doc is not None else None

    def session_set(self, uid: str, sid: str, doc: Doc) -> None:
        self.sessions[(uid, sid)] = copy.deepcopy(doc)

    def session_update(self, uid: str, sid: str, fields: Doc) -> None:
        doc = self.sessions[(uid, sid)]
        for key, value in copy.deepcopy(fields).items():
            *parents, leaf = key.split(".")  # a dotted key is a field path, as in Firestore
            node = doc
            for part in parents:
                node = node.setdefault(part, {})
            node[leaf] = value

    def session_claim(self, uid: str, sid: str, stale: timedelta) -> bool:
        doc = self.sessions.get((uid, sid)) or {}
        if _running(doc, stale):
            return False
        doc.update(status="processing", processing_started_at=datetime.now(UTC))
        return True

    def sessions_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(sid, copy.deepcopy(d)) for (u, sid), d in self.sessions.items() if u == uid]

    def baseline_get(self, uid: str, site: str) -> Doc | None:
        doc = self.baselines.get((uid, site))
        return copy.deepcopy(doc) if doc is not None else None

    def baseline_set(self, uid: str, site: str, doc: Doc) -> None:
        self.baselines[(uid, site)] = copy.deepcopy(doc)

    def baseline_delete(self, uid: str, site: str) -> None:
        self.baselines.pop((uid, site), None)

    def routine_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(eid, copy.deepcopy(d)) for (u, eid), d in self.routine.items() if u == uid]

    def routine_get(self, uid: str, entry_id: str) -> Doc | None:
        doc = self.routine.get((uid, entry_id))
        return copy.deepcopy(doc) if doc is not None else None

    def routine_set(self, uid: str, entry_id: str, doc: Doc) -> None:
        self.routine[(uid, entry_id)] = copy.deepcopy(doc)

    def routine_delete(self, uid: str, entry_id: str) -> None:
        self.routine.pop((uid, entry_id), None)

    def routine_log_mark(self, uid: str, day: str, entry_id: str, slot: str, used: bool) -> Doc:
        doc = self.routine_log.setdefault((uid, day), {"date": day, "used": {}})
        slots = doc["used"].setdefault(entry_id, [])
        if used and slot not in slots:
            slots.append(slot)
        elif not used and slot in slots:
            slots.remove(slot)
        return copy.deepcopy(doc)

    def routine_logs(self, uid: str, first: str, last: str) -> list[Doc]:
        days = [d for (u, day), d in self.routine_log.items() if u == uid and first <= day <= last]
        return copy.deepcopy(sorted(days, key=lambda d: d["date"]))

    def routine_log_forget(self, uid: str, entry_id: str, days: list[str]) -> None:
        for day in days:
            (self.routine_log.get((uid, day)) or {}).get("used", {}).pop(entry_id, None)

    def user_get(self, uid: str) -> Doc | None:
        return copy.deepcopy(self.users.get(uid))

    def user_merge(self, uid: str, fields: Doc) -> None:
        self.users.setdefault(uid, {}).update(copy.deepcopy(fields))

    def users_list(self) -> list[tuple[str, Doc]]:
        return [(u, copy.deepcopy(d)) for u, d in self.users.items()]

    def usage_incr(self, uid: str, day: str, key: str, delta: int = 1) -> int:
        k = (uid, day, key)
        self.usage[k] = self.usage.get(k, 0) + delta
        return self.usage[k]

    def delete_user(self, uid: str) -> None:
        for table in (self.sessions, self.baselines, self.routine, self.routine_log, self.usage):
            for key in [k for k in table if k[0] == uid]:
                del table[key]
        for table in (self.push, self.reminders_sent):
            for key in [k for k in table if k[0] == uid]:
                del table[key]
        self.users.pop(uid, None)
        for key in [k for k in self.product_requests if k[0] == uid]:
            del self.product_requests[key]
        for wish in self.wishes.values():
            if uid in wish["requesters"]:
                wish["requesters"].remove(uid)
                wish["count"] = len(wish["requesters"])
        for key in [k for k in self.product_tests if k[0] == uid]:
            del self.product_tests[key]
        for key in [k for k in self.trials if k[0] == uid]:
            del self.trials[key]
        self.advisor_clear(uid)

    def product_tests_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(t, copy.deepcopy(d)) for (u, t), d in self.product_tests.items() if u == uid]

    def product_test_get(self, uid: str, test_id: str) -> Doc | None:
        doc = self.product_tests.get((uid, test_id))
        return copy.deepcopy(doc) if doc is not None else None

    def product_test_set(self, uid: str, test_id: str, doc: Doc) -> None:
        self.product_tests[(uid, test_id)] = copy.deepcopy(doc)

    def product_test_delete(self, uid: str, test_id: str) -> None:
        self.product_tests.pop((uid, test_id), None)

    def trials_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(t, copy.deepcopy(d)) for (u, t), d in self.trials.items() if u == uid]

    def trial_get(self, uid: str, trial_id: str) -> Doc | None:
        doc = self.trials.get((uid, trial_id))
        return copy.deepcopy(doc) if doc is not None else None

    def trial_set(self, uid: str, trial_id: str, doc: Doc) -> None:
        self.trials[(uid, trial_id)] = copy.deepcopy(doc)

    def push_list(self, uid: str) -> list[tuple[str, Doc]]:
        return [(sid, copy.deepcopy(d)) for (u, sid), d in self.push.items() if u == uid]

    def push_set(self, uid: str, sub_id: str, doc: Doc) -> None:
        self.push[(uid, sub_id)] = copy.deepcopy(doc)

    def push_delete(self, uid: str, sub_id: str) -> None:
        self.push.pop((uid, sub_id), None)

    def reminder_claim(self, uid: str, day: str, doc: Doc) -> bool:
        if (uid, day) in self.reminders_sent:
            return False
        self.reminders_sent[(uid, day)] = copy.deepcopy(doc)
        return True

    def usage_get(self, uid: str, day: str) -> Doc:
        return {k: v for (u, d, k), v in self.usage.items() if u == uid and d == day}

    def advisor_add(self, uid: str, turns: list[Doc], keep: int) -> None:
        for t in turns:
            self.advisor[(uid, t["id"])] = copy.deepcopy({k: v for k, v in t.items() if k != "id"})
        rows = self.advisor_list(uid)
        for doc in rows[: max(0, len(rows) - keep)]:
            del self.advisor[(uid, doc["id"])]

    def advisor_list(self, uid: str) -> list[Doc]:
        rows = [{"id": i, **copy.deepcopy(d)} for (u, i), d in self.advisor.items() if u == uid]
        return sorted(rows, key=lambda d: (d["created_at"], d["id"]))

    def advisor_clear(self, uid: str) -> None:
        for key in [k for k in self.advisor if k[0] == uid]:
            del self.advisor[key]

    def campaign_set(self, cid: str, doc: Doc) -> None:
        self.campaigns[cid] = copy.deepcopy(doc)

    def campaign_get(self, cid: str) -> Doc | None:
        return copy.deepcopy(self.campaigns.get(cid))

    def campaign_update(self, cid: str, fields: Doc) -> None:
        self.campaigns[cid].update(copy.deepcopy(fields))

    def campaign_delete(self, cid: str) -> None:
        self.campaigns.pop(cid, None)
        for table in (self.campaign_daily, self.campaign_seen, self.campaign_member):
            for key in [k for k in table if k[0] == cid]:
                del table[key]

    def campaigns_of(self, uid: str) -> list[tuple[str, Doc]]:
        return [(c, copy.deepcopy(d)) for c, d in self.campaigns.items() if d["owner_uid"] == uid]

    def campaigns_active(self) -> list[tuple[str, Doc]]:
        return [(c, copy.deepcopy(d)) for c, d in self.campaigns.items() if d["status"] == "active"]

    def campaign_days(self, cid: str) -> list[tuple[str, Doc]]:
        return [(day, copy.deepcopy(d)) for (c, day), d in self.campaign_daily.items() if c == cid]

    def campaign_event(self, cid: str, day: str, seen_id: str, kind: str) -> bool:
        had = self.campaign_seen.setdefault((cid, seen_id), {"day": day})
        if had.get(kind) or (kind != "impression" and not had.get("impression")):
            return False
        had[kind] = True
        row = self.campaign_daily.setdefault((cid, day), {"day": day})
        row[f"{kind}s"] = row.get(f"{kind}s", 0) + 1
        return True

    def campaign_member_join(self, cid: str, member_id: str, doc: Doc) -> Doc:
        return copy.deepcopy(self.campaign_member.setdefault((cid, member_id), copy.deepcopy(doc)))

    def campaign_member_get(self, cid: str, member_id: str) -> Doc | None:
        return copy.deepcopy(self.campaign_member.get((cid, member_id)))

    def campaign_member_update(self, cid: str, member_id: str, fields: Doc) -> None:
        self.campaign_member[(cid, member_id)].update(copy.deepcopy(fields))

    def campaign_members(self, cid: str) -> list[Doc]:
        return [copy.deepcopy(d) for (c, _), d in self.campaign_member.items() if c == cid]

    def campaign_seed(
        self, cid: str, doc: Doc, days: list[Doc], members: list[tuple[str, Doc]]
    ) -> None:
        for d in days:
            self.campaign_daily[(cid, d["day"])] = copy.deepcopy(d)
        for mid, m in members:
            self.campaign_member[(cid, mid)] = copy.deepcopy(m)
        self.campaigns[cid] = copy.deepcopy(doc)

    def shelf_get(self, uid: str) -> Doc | None:
        return copy.deepcopy(self.shelf.get(uid))

    def shelf_set(self, uid: str, doc: Doc) -> None:
        self.shelf[uid] = copy.deepcopy(doc)

    def shelf_delete(self, uid: str) -> None:
        self.shelf.pop(uid, None)

    def rule_set(self, rid: str, doc: Doc) -> None:
        self.rules[rid] = copy.deepcopy(doc)

    def rule_get(self, rid: str) -> Doc | None:
        return copy.deepcopy(self.rules.get(rid))

    def rule_update(self, rid: str, fields: Doc) -> None:
        self.rules[rid].update(copy.deepcopy(fields))

    def rule_delete(self, rid: str) -> None:
        self.rules.pop(rid, None)

    def rules_of(self, uid: str) -> list[tuple[str, Doc]]:
        return [(r, copy.deepcopy(d)) for r, d in self.rules.items() if d["owner_uid"] == uid]

    def rules_all(self) -> list[tuple[str, Doc]]:
        return [(r, copy.deepcopy(d)) for r, d in self.rules.items() if d.get("enabled")]

    def activity_add(self, aid: str, doc: Doc) -> bool:
        if aid in self.activity:
            return False
        self.activity[aid] = copy.deepcopy(doc)
        return True

    def activity_get(self, aid: str) -> Doc | None:
        return copy.deepcopy(self.activity.get(aid))

    def activity_update(self, aid: str, fields: Doc) -> None:
        self.activity[aid].update(copy.deepcopy(fields))

    def activity_delete(self, aid: str) -> None:
        self.activity.pop(aid, None)

    def activities_of(self, uid: str) -> list[tuple[str, Doc]]:
        return [(a, copy.deepcopy(d)) for a, d in self.activity.items() if d["owner_uid"] == uid]

    def product_request_set(self, uid: str, rid: str, doc: Doc) -> None:
        self.product_requests[(uid, rid)] = copy.deepcopy(doc)

    def product_request_update(self, uid: str, rid: str, fields: Doc) -> None:
        self.product_requests[(uid, rid)].update(copy.deepcopy(fields))

    def product_requests_of(self, uid: str) -> list[tuple[str, Doc]]:
        return [(r, copy.deepcopy(d)) for (u, r), d in self.product_requests.items() if u == uid]

    def product_wish_add(self, key: str, uid: str, doc: Doc) -> Doc:
        cur = self.wishes.setdefault(key, {**copy.deepcopy(doc), "requesters": [], "count": 0})
        if uid not in cur["requesters"]:
            cur["requesters"].append(uid)
            cur["count"] = len(cur["requesters"])
        cur["last_at"] = doc["last_at"]
        return copy.deepcopy(cur)

    def product_wish_get(self, key: str) -> Doc | None:
        return copy.deepcopy(self.wishes.get(key))

    def product_wish_update(self, key: str, fields: Doc) -> None:
        self.wishes[key].update(copy.deepcopy(fields))

    def product_wishes(self) -> list[tuple[str, Doc]]:
        return [(k, copy.deepcopy(d)) for k, d in self.wishes.items()]

    def survey_response_set(self, rid: str, doc: Doc) -> None:
        self.survey[rid] = copy.deepcopy(doc)

    def survey_response_update(self, rid: str, fields: Doc) -> None:
        self.survey[rid].update(copy.deepcopy(fields))

    def survey_responses(self) -> list[tuple[str, Doc]]:
        return [(k, copy.deepcopy(d)) for k, d in self.survey.items()]

    def survey_contact_set(self, rid: str, doc: Doc) -> None:
        self.survey_contacts[rid] = copy.deepcopy(doc)

    def survey_contact_get(self, rid: str) -> Doc | None:
        return copy.deepcopy(self.survey_contacts.get(rid))

    def waitlist_get(self, key: str) -> Doc | None:
        return copy.deepcopy(self.waitlist.get(key))

    def waitlist_set(self, key: str, doc: Doc) -> None:
        self.waitlist[key] = copy.deepcopy(doc)

    # -- Finals block (builder C) --------------------------------------------------------------
    def click_add(self, day: str, doc: Doc) -> None:
        self.clicks.append({**copy.deepcopy(doc), "day": day})

    def clicks_since(self, first_day: str) -> list[Doc]:
        return [copy.deepcopy(d) for d in self.clicks if d["day"] >= first_day]

    def proof_member_get(self, instance: str, org: str, uid: str) -> Doc | None:
        return copy.deepcopy(self.proof_members.get((instance, org, uid)))

    def proof_member_set(self, instance: str, org: str, uid: str, doc: Doc) -> None:
        self.proof_members[(instance, org, uid)] = copy.deepcopy(doc)

    def proof_members_of_user(self, uid: str) -> list[Doc]:
        return [copy.deepcopy(d) for (_, _, u), d in self.proof_members.items() if u == uid]

    def proof_members_of_org(self, org: str) -> list[Doc]:
        return [copy.deepcopy(d) for (_, o, _), d in self.proof_members.items() if o == org]

    def proof_invite_set(self, iid: str, doc: Doc) -> None:
        self.proof_invites[iid] = copy.deepcopy(doc)

    def proof_invites_of(self, org: str) -> list[tuple[str, Doc]]:
        return [(i, copy.deepcopy(d)) for i, d in self.proof_invites.items() if d["org_id"] == org]

    def proof_org_get(self, org: str) -> Doc | None:
        return copy.deepcopy(self.proof_orgs.get(org))

    def proof_org_set(self, org: str, doc: Doc) -> None:
        self.proof_orgs[org] = copy.deepcopy(doc)

    def proof_decision_set(self, org: str, key: str, doc: Doc) -> None:
        self.proof_decisions_[(org, key)] = copy.deepcopy(doc)

    def proof_decisions(self, org: str) -> list[tuple[str, Doc]]:
        return [(k, copy.deepcopy(d)) for (o, k), d in self.proof_decisions_.items() if o == org]

    def proof_decision_log_add(self, lid: str, doc: Doc) -> None:
        self.proof_log[lid] = copy.deepcopy(doc)

    def proof_decision_log(self, org: str) -> list[Doc]:
        return [copy.deepcopy(d) for d in self.proof_log.values() if d["org_id"] == org]

    def proof_request_set(self, rid: str, doc: Doc) -> None:
        self.proof_requests[rid] = copy.deepcopy(doc)

    def proof_request_get(self, rid: str) -> Doc | None:
        return copy.deepcopy(self.proof_requests.get(rid))

    def proof_request_update(self, rid: str, fields: Doc) -> None:
        self.proof_requests[rid].update(copy.deepcopy(fields))

    def proof_requests_from(self, org: str) -> list[tuple[str, Doc]]:
        rows = self.proof_requests.items()
        return [(r, copy.deepcopy(d)) for r, d in rows if d["from_org"] == org]

    def proof_requests_to(self, org: str) -> list[tuple[str, Doc]]:
        rows = self.proof_requests.items()
        return [(r, copy.deepcopy(d)) for r, d in rows if d["to_org"] == org]

    def proof_claim_set(self, cid: str, doc: Doc) -> None:
        self.proof_claims[cid] = copy.deepcopy(doc)

    def proof_claim_get(self, cid: str) -> Doc | None:
        return copy.deepcopy(self.proof_claims.get(cid))

    def proof_claim_update(self, cid: str, fields: Doc) -> None:
        self.proof_claims[cid].update(copy.deepcopy(fields))

    def proof_claims_of(self, org: str) -> list[tuple[str, Doc]]:
        return [(c, copy.deepcopy(d)) for c, d in self.proof_claims.items() if d["org_id"] == org]

    def proof_range_get(self, org: str) -> Doc | None:
        return copy.deepcopy(self.proof_ranges.get(org))

    def proof_range_set(self, org: str, doc: Doc) -> None:
        self.proof_ranges[org] = copy.deepcopy(doc)

    def proof_range_delete(self, org: str) -> None:
        self.proof_ranges.pop(org, None)

    # -- P1 block (Proof Ask conversations) ---------------------------------------------------
    def proof_ask_thread_get(self, tid: str) -> Doc | None:
        return copy.deepcopy(self.proof_ask_threads.get(tid))

    def proof_ask_thread_set(self, tid: str, doc: Doc) -> None:
        self.proof_ask_threads[tid] = copy.deepcopy(doc)

    def proof_ask_thread_delete(self, tid: str) -> None:
        self.proof_ask_threads.pop(tid, None)

    def proof_ask_threads_of(self, uid: str) -> list[tuple[str, Doc]]:
        return [
            (t, copy.deepcopy(d)) for t, d in self.proof_ask_threads.items() if d.get("uid") == uid
        ]


@lru_cache
def get_store() -> Store:
    from app.settings import get_settings

    s = get_settings()
    if s.auth_mode == "dev" and s.dev_store == "memory":
        return MemoryStore()  # local only: nothing reaches the project's Firestore
    return FirestoreStore()


def iso(value: datetime | str | None) -> str | None:
    if value is None:
        return None
    return value if isinstance(value, str) else value.isoformat().replace("+00:00", "Z")
