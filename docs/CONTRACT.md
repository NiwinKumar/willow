# Contract: engine <-> api <-> web

Version **1.0** (Oct 13, 2026). Owners: Harshini (engine) and Niwin (api, web).
Changing anything here requires both owners to agree. Propose changes in `docs/CONTRACT_CHANGES.md`.

Machine-readable versions: `schemas/analyze_request.schema.json`, `schemas/analysis_result.schema.json`. Example: `fixtures/analysis_result.sample.json`.

---

## 1. System overview

```
web (Firebase Hosting, React)
  |  Firebase Auth ID token
  v
api (Cloud Run, Python FastAPI)  -- Niwin
  |-- POST signed URLs --> browser uploads frames straight to Cloud Storage
  |-- POST /v1/analyze --> engine (Cloud Run, Python FastAPI) -- Harshini
  |                          reads frames from GCS, writes crops/overlays to GCS
  |                          returns AnalysisResult JSON (no state, no DB)
  |-- Firestore (sessions, baselines, routine, catalog)
  |-- Gemini on Vertex AI (labels, explanations, label scan, routine check, advisor)
  '-- BigQuery (batch loads) -> Looker Studio retailer dashboard
```

Key rules:
- The **engine is stateless**. It never touches Firestore. Everything it needs comes in the request; everything it produces goes back in the response or to `output_prefix` in GCS.
- The **api owns all state** (Firestore), all Gemini calls, and the decision of which session is a baseline.
- Bucket: `gs://<PROJECT_ID>-captures` (region `us-central1`, 30-day lifecycle delete on `uploads/` and `results/`; `demo/` is kept).

GCS paths:
```
uploads/{uid}/{session_id}/frame_{n}.{dng|jpg|heic}
results/{uid}/{session_id}/overlays/{metric_id}.png
results/{uid}/{session_id}/crops/{candidate_id}.jpg
demo/...    (seeded judge data, consented team captures only)
```

## 2. Engine API (Harshini implements, api calls)

Service: Cloud Run `willow-engine`, private (requires IAM invoker; the api's service account has `roles/run.invoker`).

| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | `{"status":"ok","engine_version":"x.y.z"}` |
| POST | `/v1/analyze` | Analyze 1-5 frames of one site in one session. Body: `AnalyzeRequest`. Returns `AnalysisResult`. |

Local CLI (for development and capture QA, same code path):
```
uv run python -m app.cli analyze --site forearm_treated --mode calibrated_raw data/forearm/*.dng --out out/
```
The CLI accepts local paths; the API accepts `gs://` URIs. Both return the same JSON.

Timeouts: the api waits up to 280 s (the engine's Cloud Run timeout is 300 s). Target per request: < 20 s for 5 frames.

### 2.1 AnalyzeRequest
```json
{
  "schema_version": "1.0",
  "session_id": "s_20261013_abc123",
  "user_id": "uid_xyz",
  "site": "face_full",
  "capture_mode": "calibrated_raw",
  "frames": [
    {"uri": "gs://PROJECT-captures/uploads/uid_xyz/s_.../frame_1.dng", "content_type": "image/x-adobe-dng"}
  ],
  "baseline": {
    "redness": {"mean": 14.2, "mdc95": 0.9, "n_frames": 5, "session_id": "s_baseline"},
    "tone_ita": {"mean": 31.5, "mdc95": 1.2, "n_frames": 5, "session_id": "s_baseline"}
  },
  "output_prefix": "gs://PROJECT-captures/results/uid_xyz/s_.../",
  "options": {"compute_overlays": true, "max_candidates": 40}
}
```
- `site`: one of `face_full`, `cheek_macro`, `left_cheek_macro`, `right_cheek_macro`, `forehead_macro`, `chin_macro`, `nose_macro`, `forearm_treated`, `forearm_control`. The place close-ups (Oct 18) cut their region from the face landmarks when a face is in view (left and right are the person's own); `calibrated_raw` is for close-ups and forearms only (the api refuses a RAW `face_full` session).
- `capture_mode`: `calibrated_raw` (DNG + color card) or `uncalibrated` (browser JPEG/HEIC, no card).
- `frames`: 1-5. The baseline session uses 5 frames (repositioned between shots) so the engine can measure noise.
- `baseline`: optional map of metric_id -> stored baseline. If absent, verdicts are `no_baseline`. Each entry may carry `within_session_sd` (Nov 29, engine 0.5.0, optional): the baseline's own photo-to-photo SD, so the engine can rebuild its band with the smaller sclera floor (below). The api sends it when the baseline stored it (baselines built from 0.5.0 results).
- `baseline_reference` (Nov 29, engine 0.5.0, optional, `face_full`): `{"sclera_l_star": 64.2, "session_id": "s_baseline"}`, the brightness of the white of the eye that the baseline's skin tone and glow are expressed in (its result's `light_reference.reference_l_star`, stored on the baseline as `sclera_l_star`). With it, a later face check-in whose own photos show a readable sclera reads skin tone (ITA) and glow in the baseline's brightness and judges them against `max(the baseline's own band, SCLERA_LIGHT_FLOOR)` instead of the room floor (`docs/METRICS.md` step 9). Absent or null (no readable sclera in the baseline): today's behaviour. Colour readings (redness, evenness, under-eye) and shine are never adjusted.
- `options.light` (Nov 29, optional, default `room`): `torch` when a close-up was taken with the phone's LED on (lit close-ups, behind the api's `TORCH_CLOSEUP` flag). The engine then gives the close-up's colour bands the smaller interim torch floor (`CLOSEUP_TORCH_FLOOR`, a third of `CLOSEUP_LIGHT_FLOOR`) instead of the room floor; values never change. The api sends it only for torch sessions, so room requests are unchanged.

### 2.2 AnalysisResult (top level)
| Field | Type | Notes |
|---|---|---|
| `schema_version` | "1.0" | |
| `engine_version` | string | semver |
| `session_id`, `user_id`, `site`, `capture_mode` | echo of request | |
| `frames_used` | int | frames that passed quality gates |
| `quality` | object | see 2.3 |
| `metrics` | array of Metric | see 2.4; only metrics valid for the site |
| `candidates` | array of Candidate | regions for Gemini to label (blemishes, spots) |
| `overlays` | array `{metric_id, uri}` | PNG heatmaps/outlines in GCS (see below) |
| `rois` | array `{name, polygon:[[x,y],...]}` | in pixel coords of the aligned reference frame |
| `image_size` | `{width, height}` | of the aligned reference frame |
| `timings_ms` | object | per stage |
| `warnings` | array of string | human-readable, non-fatal |
| `light_reference` | object, optional (`face_full`, engine 0.5.0) | `{sclera_l_star, sclera_frames, frames, adjusted, reference_l_star, brightness_ratio, unadjusted?}`: this session's sclera L* (median of its front photos with open, readable eyes; null under half of them), how many photos had one, whether skin tone and glow were read in the baseline's brightness (`adjusted`), the sclera L* those two readings are expressed in (`reference_l_star`: the baseline's when adjusted, else its own; the api stores it on a baseline), the linear brightness ratio applied, the two session means as taken (`unadjusted.tone_ita`, `unadjusted.glow`), and the band each adjusted verdict was judged with (`bands.tone_ita`, `bands.glow`: the baseline's own band with the sclera floor; quote it, not the baseline's stored `mdc95`, for those two readings) |

Overlays (engine 0.3.4+, proposal in `docs/CONTRACT_CHANGES.md` 2026-10-15): with `options.compute_overlays` (default true) and an `output_prefix`, `face_full` and `cheek_macro` results list `{"metric_id": "redness", "uri": "{output_prefix}overlays/redness.png"}`. The PNG is RGBA at exactly the pixel size and orientation of `{output_prefix}preview.jpg` (the same reference photo, shrunk by the same whole factor), so the web lays it over the preview with no scaling maths. It shows where on the skin that photo measures (face, since Nov 28: the front photo's forehead, nose, around the mouth and chin, and the cheeks and jaw too when no side photos took them; a side photo its cheek, jaw and side of the chin; cheek close-up: its skin) the camera sees more red than this person's own nearby skin (face: the skin within about 25 mm; cheek close-up: its median) in that photo: transparent outside that skin and at or below the median, then a rose-to-deep-red ramp with rising opacity up to the skin's 98th percentile (at least 4 a* units above the median). Descriptive and cosmetic: no shared scale between people, no number, no diagnosis; it moves no metric. Absent when no photo passed, or with no `output_prefix`. `nose_macro` and forearm sites have none.

### 2.3 Quality
```json
{
  "passed": true,
  "card_detected": true,
  "card_delta_e_mean": 2.1,
  "sharpness": 412.5,
  "clipped_pct": 0.3,
  "pose": {"yaw": 1.2, "pitch": -2.0, "roll": 0.4},
  "per_frame": [
    {"index": 0, "passed": true, "reasons": [], "regions": []},
    {"index": 1, "passed": false, "reasons": ["overexposed"], "regions": [{"reason": "overexposed", "region": "forehead"}]}
  ],
  "reasons": []
}
```
`per_frame[].regions` (optional, engine 0.3.4+, `face_full` only): where on the face each of that photo's failed checks is, so the retake hint can say "light is too bright on your forehead". Each entry explains one of the photo's `reasons`: `overexposed` / `underexposed` (the region's own clipped / crushed pixels over the 2% gate), `blurry` (the region's sharpness under the face threshold and under 0.4x the median region's), `occlusion_suspected` (a hand over at least 25% of the region). `region` ∈ `forehead`, `left_cheek`, `right_cheek`, `nose`, `chin`, `under_eyes`, `whole` (`whole`: every region fails it, or none stands out). Other reasons (pose, face not found) are not attributed. It never changes whether a photo passed. Present (possibly empty) on every face photo the engine measured; absent for photos where no face was found, for close-ups and forearm sites, and from engines before 0.3.4.
Gate defaults (tunable in `engine/app/config.py`): card ΔE mean <= 6 for calibrated mode; sharpness (variance of Laplacian on skin ROI) >= 100; clipped pixels in skin ROI <= 2%; |yaw|, |pitch| <= 8 deg, |roll| <= 6 deg for face sites. `reasons` uses codes: `card_not_found`, `card_delta_e_high`, `blurry`, `overexposed`, `underexposed`, `pose_out_of_range`, `face_not_found`, `occlusion_suspected`, `too_few_frames`, `torch_weak` (Nov 29, set by the api, never the engine: a torch close-up whose `torch_gain` is below `TORCH_MIN_GAIN`; the session fails quality, its metrics are `low_quality` with no value, no candidates, and it never becomes a baseline).

### 2.4 Metric
```json
{
  "id": "redness",
  "group": "redness",
  "label": "Redness",
  "value": 13.4,
  "unit": "a_star",
  "confidence": "measured",
  "within_session_sd": 0.31,
  "mdc95": 0.86,
  "delta": -0.8,
  "verdict": "within_noise",
  "direction": "decrease",
  "extras": {"erythema_index": 41.2}
}
```
- `value`: mean over frames that passed gates.
- `within_session_sd`: SD across frames (null if 1 frame).
- `mdc95`: `1.96 * sqrt(2) * within_session_sd` from THIS session (null if 1 frame). The api stores it when this session becomes the baseline.
- `delta`: `value - baseline.mean` (null if no baseline).
- `verdict`: `no_baseline` | `within_noise` (|delta| <= baseline.mdc95) | `real_change` (|delta| > baseline.mdc95) | `low_quality` (quality gate failed for this metric).
- `direction`: `increase` | `decrease` | `none`. Neutral on purpose. The api/UI decides wording per metric (e.g., lower redness is usually desired; tone change is just "change").
- `confidence`: `measured` or `indicative` (see `docs/METRICS.md`). In `uncalibrated` mode every metric is forced to `indicative` and verdicts may only be `no_baseline` or `within_noise`/`real_change` with a UI note "trend only".

### 2.5 Metric IDs (fixed)
| id | group | unit | sites | confidence |
|---|---|---|---|---|
| `tone_ita` | tone_pigment | deg | face_full, cheek_macro, forearm_* | measured (descriptive, never scored) |
| `pigment_spots` | tone_pigment | pct_area | face_full, cheek_macro | measured |
| `tone_evenness` | tone_pigment | index | face_full | measured |
| `redness` | redness | a_star | face_full, cheek_macro, forearm_* | measured |
| `blemishes` | clarity | count | face_full, cheek_macro, nose_macro | indicative |
| `pores` | texture_pores | per_cm2 | cheek_macro, nose_macro | measured |
| `texture` | texture_pores | index | cheek_macro | measured (auto-downgrade to indicative if MDC too large) |
| `lines` | lines | index | face_full | indicative |
| `dark_circles` | eye_area | delta_l_star | face_full | measured |
| `shine` | oil_glow | pct_area | face_full | indicative |
| `glow` | oil_glow | index | face_full | indicative |

The place close-ups `left_cheek_macro`, `right_cheek_macro`, `forehead_macro` and `chin_macro` return the same metrics as `cheek_macro` (tone_ita, pigment_spots, redness, blemishes, pores, texture).

`extras` per metric:
- `tone_ita`: `{l_star, b_star, ita_band, monk_estimate}`
- `pigment_spots`: `{count, mean_contrast}`
- `redness`: `{erythema_index}`
- `blemishes`: `{blackheads}` (nose_macro only)
- `pores`: `{mean_diameter_mm}`
- `dark_circles`: `{delta_a_star, delta_melanin_proxy}`

On `face_full` results (engine 0.4.1+), `redness`, `tone_evenness`, `blemishes`, `pigment_spots` and `dark_circles` also carry `by_zone`: `{zone: {value, within_session_sd, mdc95, n}}` per face-map zone (`forehead`, `nose`, `right_cheek`, `left_cheek`, `around_mouth`, `chin`, `right_jaw`, `left_jaw`; `right_under_eye` / `left_under_eye` for dark circles). A zone appears only when enough of its skin was seen; an older result has no `by_zone`. Definitions: `docs/METRICS.md` "Readings by area".

### 2.6 Candidate (for Gemini labelling, done by the api)
```json
{
  "id": "c_007",
  "kind": "blemish",
  "bbox": [812, 1040, 46, 44],
  "crop_uri": "gs://.../crops/c_007.jpg",
  "context_crop_uri": "gs://.../crops/c_007_ctx.jpg",
  "features": {"a_star_contrast": 4.1, "l_star_contrast": -6.3, "area_px": 1320}
}
```
`kind`: `blemish` or `spot`. The api asks Gemini to label each crop with one of: `papule_pustule`, `open_comedone`, `closed_comedone`, `post_blemish_mark`, `freckle`, `mole`, `scar`, `pore`, `hair_or_artifact`, `uncertain`. Labels go into Firestore next to the result, not into the engine output.

### 2.7 Errors
HTTP 4xx/5xx with `{"error": {"code": "...", "message": "..."}}`. Codes: `bad_request`, `frame_unreadable`, `unsupported_format`, `gcs_access_denied`, `internal`. Quality failures are NOT errors: return 200 with `quality.passed=false`.

## 3. Product API (Niwin implements, web calls)

Service: Cloud Run `willow-api`, public, every route except `/healthz` requires `Authorization: Bearer <Firebase ID token>`.

| Method | Path | Purpose |
|---|---|---|
| POST | `/v1/sessions` | `{site, capture_mode, n_frames, content_types[], light?: torch\|room (default room), torch_gain?: number}` -> `{session_id, upload_urls[]}` (V4 signed PUT URLs, 15 min). `light: torch` (Nov 29, lit close-ups): close-up sites only, with `torch_gain` = the web's torch on / torch off mean linear luminance of the frame centre; 422 `torch_off` while the api's `TORCH_CLOSEUP` setting is off (the default), 422 for a torch face/forearm session or a `torch_gain` without the torch |
| POST | `/v1/sessions/{id}/analyze` | calls engine with baseline from Firestore; Gemini labels + explanation; returns `SessionView` |
| GET | `/v1/sessions/{id}` | `SessionView` |
| POST | `/v1/sessions/{id}/analyze?force=1` | measures a `done` session again with all its frames (counts as an analysis); a re-analyzed baseline rebuilds `baselines/{key}`, later sessions keep their stored `compared_with`; a failed forced run leaves the session `done` as it was |
| POST | `/v1/sessions/{id}/frames` | `{add: 1-5, content_types[]}` -> `{session_id, n_frames, upload_urls[] (new frames only, index = place in the session), expires_in_seconds, dropped[]}`. Before analyze: an edit. On a `done` session (baseline top-up): status back to `uploading` (result and baseline kept until re-analyzed), frames the engine left out are dropped (`dropped`, 1-based). 409 `too_many_frames` past 5, `originals_deleted` after the 30-day lifecycle, `conflict` while analyzing or for sample runs |
| DELETE | `/v1/sessions/{id}/frames/{index}` | before analyze only (`uploading`/`failed`): removes frame `index` (1-based; later frames move up, the object is deleted) -> `{session_id, upload_urls[] (all frames), expires_in_seconds}`; 409 `last_frame` for the only frame |
| GET | `/v1/sessions/{id}/objects` | `{session_id, objects[{index, object_uri, exists, size, md5_base64, content_type, duplicate_of: {session_id, index} \| null}]}`: GCS metadata per frame; `duplicate_of` = a byte-identical (MD5) frame of the person's earliest other session (sample runs excluded), else an earlier frame of this one |
| — | `SessionView.session` additions | `stage: 'received'\|'engine'\|'explaining'\|null` (live while `processing`, every view); `frame_urls: (string\|null)[]` (signed GET per frame; null for DNG or a missing object) and `crop_urls: {candidate_id: url}` (signed tight crops that exist): only in `GET /v1/sessions/{id}` and analyze answers, not in the list |
| GET | `/v1/timeline?site=...` | per-metric series for charts |
| POST | `/v1/baselines/{site}` | mark a session as baseline (or auto: first passing 5-frame calibrated session) |
| POST | `/v1/label-scan` | image -> `{brand, product_name, inci[], key_actives[{name, pct?}], confidence}` (Gemini vision) |
| GET/POST/DELETE | `/v1/routine` | routine entries. POST `started_at?` (YYYY-MM-DD, default today): any past day, or up to 16 weeks ahead (+1 day of time-zone slack) so a plan's later picks start on their plan day; further ahead is 422. A product that starts later shows "FROM <date>" and can't be ticked before that day |
| POST | `/v1/routine/check` | Gemini compatibility check -> `{conflicts[], duplicates[], gaps[], notes[]}` |
| POST | `/v1/advisor/chat` | Gemini with function calling over catalog + user's metrics -> `{message, blocks[], products[], product_ids[], follow_up_suggestions[], retrieval[], checks?, remaining_today}`. Body `{messages[≤20], images?: [{mime_type: image/jpeg|png|webp, data_base64 ≤8 MB}] ≤3}` (product/label photos, never stored). 502 `advisor_unavailable` detail carries `standard: {session_id, site, capture_mode, created_at, explanation} \| null` (latest measured session's template explanation). See GEMINI_SPEC.md section 5 for `blocks` |
| POST | `/v1/advisor/chat/stream` | same turn as Server-Sent Events: `reading_context`, `asking_gemini {step: tools\|tool\|reply, photos?, tool?, retrieval?}`, `checking_numbers`, then `done {reply}` or `error {status, code, message, standard?}`; 422/429 are plain HTTP errors |
| GET/DELETE | `/v1/advisor/history` | stored chat, oldest first: `{messages: [{id, role: user\|willow, text, created_at, photos? \| reply?}], keep: 200}`; DELETE (New chat) -> 204 |
| GET | `/v1/me/usage` | `{advisor, routine_check, label_scan, retailer_ask}` each `{used, cap, remaining, resets_at}` (UTC midnight); reading counts nothing |
| GET | `/v1/demo/status` | public: `api`, `engine`, `gemini`, `storage`, `bigquery` (each live: `status: ok\|degraded\|unreachable` (+`waking` for the engine), `latency_ms`, `reason?: slow\|busy`), `catalog`, `checked_at`; cached 60 s (10 s after a failed check) |
| GET | `/v1/catalog/search?q=&concern=&max_price=&market=` | catalog search. Oct 18: `concern` may repeat (products made for every concern given), `limit` up to 200; the answer adds `total` (every match, past `limit`) and `catalog_size`. Nov 27: `market` (a market code, see `profile.safety.market`; 422 for an unknown one) is the web's guess from the browser, used only when the caller has no saved `safety.market`; the answer adds `market` (the one used, or null). Ordering: see "Nearest first" below |
| GET | `/v1/product-requests` (Oct 18) | `{requests: [{id, brand, name, status: pending\|added\|declined, product_id, product (catalog entry once added) \| null, has_photo, askers (people who asked, pending only) \| null, created_at, resolved_at, seen}]}`, newest first |
| POST | `/v1/product-requests` (Oct 18) | `{brand ≤80, name ≤120, photo?: {mime_type: image/jpeg\|png\|webp, data_base64 ≤8 MB}}`: a photo, or both brand and name (else 422) -> 201 the request. 409 `in_catalog` (`detail.product`) when the catalog already has it; 422 `bad_image`; daily cap `product_request` 10 / 2000. The photo is stored at `requests/{uid}/{id}.{ext}` until the request is answered |
| PATCH | `/v1/product-requests/{id}` (Oct 18) | `{seen: bool}` -> 204 (the in-app note was seen); 404 unknown |
| POST | `/v1/survey` (Oct 21, public, no sign-in) | The validation survey (docs/SURVEY.md). `{version: "v1", answers: {question_id: option_id \| [option_id] \| text \| country code}, screened_out?: "no_routine", email? ≤254, email_consent, source ≤32 ([a-z0-9_-]), duration_s, website (honeypot, must be empty)}` -> 201 `{ok, id}`. Answers are checked against `api/seed/survey_v1.json` (422 `bad_answer`); `age: under_18` is never kept (422 `under_18`); an email needs `email_consent` (422 `bad_email`); a filled honeypot answers 201 and keeps nothing; 6 per network address per day per instance (429 `daily_limit`). Copied to the Google Sheet `SURVEY_SHEET_ID` when set |
| POST | `/v1/waitlist` (Oct 21, public, no sign-in) | Early access from the `/waitlist` page. `{email ≤254, source ≤32 ([a-z0-9_-]), website (honeypot, must be empty)}` -> 201 `{ok, already}` (`already: true` when that address had joined, nothing changes). 422 `bad_email`; a filled honeypot answers 201 and keeps nothing; shares the survey's 6 per network address per day per instance (429 `daily_limit`) |
| GET | `/v1/retailer/insights` | aggregate JSON for the in-app retailer view (BigQuery) |
| GET | `/v1/me` | `{uid, consent, profile}`; `consent` and `profile` are null until saved |
| PUT | `/v1/me/profile` | partial update of `users/{uid}.profile` (fields left out keep their value, `null` clears one) -> `{profile}`; 422 on an unknown field or value |
| PATCH | `/v1/routine/{id}` | `{ended_at?, slots?, schedule?}`; `schedule` = `{kind: daily\|alternate\|days, days?: int[] (0=Mon), anchor: YYYY-MM-DD}` or null (every day); stamps `updated_at`. GET `/v1/routine` entries also carry `schedule`, `updated_at`, and the catalog `image_url` / `image_source` (null for own products) |
| POST | `/v1/label-scan` (Oct 15 additions) | `scan.inci` items are `{name, confidence: high\|low}` (plain strings still accepted from the model), `scan.failure: glare\|blurry\|no_label\|cut_off\|null`; a scan with a failure and nothing read is not counted against the daily cap |
| POST | `/v1/shelf-scan` (Nov 29) | Snap your shelf. `{image: {mime_type: image/jpeg\|png\|webp\|heic\|heif, data_base64 (≤8 MB)}}` -> `{refused: bool, message: string\|null, items: [{brand\|null, product_name\|null, box_2d: [ymin, xmin, ymax, xmax] (0-1000), confidence: low\|medium\|high, match: {product_id, brand, name, category, image_url\|null, score}\|null, slots: (am\|pm)[], in_routine: bool}]}` (at most 12 items). Gemini lists the packs; `match` is code's (`catalog.match`, as label scan), `slots` code's (category and actives: sunscreen am, retinoid/AHA/BHA/PHA/BPO pm, L-ascorbic acid am, cleanser/moisturizer/toner both, else pm), `in_routine` from the person's active routine. A photo showing a face or skin: `refused: true`, no items. Saves nothing: the web adds each ticked item with `POST /v1/routine` (`source: label_scan`), then the routine check runs. Daily cap `shelf_scan` 10 / 800; nothing read, a bad image or a Gemini failure gives the use back. 422 `bad_image`, 502 `shelf_scan_failed`, 429 `daily_limit`\|`busy` |
| GET | `/v1/sessions/{id}/story/{metric_id}` (Oct 17) | `{metric_id, points[], reasons[] (0-2), source: gemini\|facts, products[{name, brand, use {days_used, of_days} \| null}], has_previous}`; 404 unknown session or metric. Facts (this and the previous check-in of the same site and capture mode, the verdict against the baseline, routine products aimed at the metric and their use) are computed by the api; Gemini only words them (`api/app/metric_story.py`), checked for numbers (dates count only as a day of the month), jargon, causes and direction, else written from the facts. Skin tone is always written from the facts. Kept on the session as `stories {metric_id: {key, points, reasons}}`; daily cap `metric_story` 60 / 3000 (past it, the facts version) |
| GET | `/v1/sessions/{id}/why/{metric_id}` (Nov 29; `{id}` may be `latest`, the latest finished face check-in), public twin `/v1/demo/why/{session_id}/{metric_id}` (Mei's journey) | `{metric_id, session_id, n_check_ins, enough, source: gemini\|rules\|none, proposed, dropped, supported[{kind, text, checked_by, also[], result}], checked[{kind, metric, expected_direction, product_id?, zone?, tag?, result{status: supported\|not_supported\|not_enough_data, test, n…, effect?, p?, rho?}}]}`; 404 unknown session or metric. Gemini proposes (ids only), code tests and writes (`api/app/hypotheses.py`, GEMINI_SPEC.md 13). Kept on the session as `why {metric_id: {key, v, out}}`; daily cap `why_changed` 30 / 3000, `demo_why_changed` 200 / 2000 |
| — | Three-view face sessions (Oct 17) | `AnalysisResult.views[]` (optional, schema; front and cheek photos; since Oct 18 only when the session has cheek photos or only side photos, never for a front-only session). Each candidate's `features.frames_in_view` (Oct 18) is the number of photos of its own view, and `max_candidates` is per session (front first, the rest shared by the cheeks). `SessionView` adds `views[] {view: front\|right\|left, preview {url, width, height}, redness_url}` and `counts_compared_with {session_id, session_created_at, frames} \| null`: blemish and dark-spot counts with cheek photos compare only with the first passing check-in taken the same way (`baselines/{site}__{mode}__counts_cheeks\|front`), never with a side-only session; candidate `features.view` 0 front, 1 right, 2 left (bbox in that photo's pixels) |
| PUT | `/v1/routine/{id}/feel` (Oct 17) | `{verdict: working\|unsure\|not_for_me, tags?: (feels_nice\|absorbs\|softer\|looks_better\|heavy\|stings\|drying\|breakouts)[] (0-4)}` -> the entry; the person's own verdict on a product (current or stopped), self-reported, never part of a measurement (`api/app/feel.py`). Routine entries carry `feel: {verdict, tags[], week, at} \| null` (latest; `week` = whole weeks from `started_at`) and `feel_history[]` (one per week, a new answer replaces that week's, at most 26). 404 unknown entry, 422 bad verdict or tag |
| GET/POST | `/v1/product-tests` | list (`{tests[]}`, running one first) / start `{entry_id?, product_id?, name?, length_days? (7-56, default 28), started_at?}`; 409 while another test runs |
| PATCH/DELETE | `/v1/product-tests/{id}` | `{name?, length_days?, ended_at?}` (end, or null to resume) / remove a test (its forearm sessions stay) |
| GET | `/v1/trials` | split-face trials (Nov 29, `api/app/routes/trial_routes.py`): `{trials[]}`, the running one first, newest first; each trial with `analysis` (below) |
| POST | `/v1/trials` | start `{entry_id, started_at?}` (a current routine entry with a catalog product): code picks the side at random, the readings and the length; Gemini words the protocol (`trial_plan`, GEMINI_SPEC 14). 404 entry not in the routine; 422 `not_testable` (no catalog product, or its concerns map to no reading measured per side); 409 `trial_running` (one at a time) or `too_many` (12 kept) |
| GET | `/v1/trials/{id}` | one trial + `analysis`: `{weeks_in, due, min_checkins, caveat, baseline: {session_id, day} \| null, checkins, readings: [{id, label, verdict: changed_more \| no_difference \| not_enough, words, direction?, way?, treated_zone, control_zone, side_floor, points: [{session_id, day, week, treated_change, treated_band, control_change, control_band, difference, band}]}]}` (METRICS.md "Split-face trial") |
| POST | `/v1/trials/{id}/end` | end a running trial today (an ended one is returned unchanged) |
| GET | `/v1/trials/example` | a worked example from simulated numbers, `simulated: true`; never a measurement |
| GET | `/v1/me/reminder.ics` | the check-in schedule (`profile.checkin`) as one weekly `VEVENT` (`RRULE BYDAY`, `DTSTART;TZID` + `VTIMEZONE`, `VALARM` at the time, link to `/home`); 404 without a schedule |
| GET | `/v1/me/push/key` | `{enabled, public_key}`: the VAPID public key; `enabled: false` = no keys on the api, reminders by calendar only |
| POST | `/v1/me/push` | a browser `PushSubscription.toJSON()` `{endpoint, keys: {p256dh, auth}}` -> `{id, enabled}`; idempotent; endpoint must be a browser push service (FCM, Mozilla, Apple, WNS); 503 `push_unavailable` without keys |
| DELETE | `/v1/me/push` | `{endpoint}` forgets that device; no body forgets every device; 204 |
| POST | `/v1/me/push/test` | test notification to every device of this person -> `{sent, removed, failed}`; 10 per day |
| POST | `/v1/internal/reminders` | Cloud Scheduler only (OIDC token: audience `REMINDERS_AUDIENCE`, email `SCHEDULER_SERVICE_ACCOUNT`; no check with `AUTH_MODE=dev`), every 15 min: one push to each person whose check-in time (in the schedule's time zone, DST-safe) came in the last `REMINDER_WINDOW_MINUTES` on a scheduled day and who has no (non-failed) session that local day; one per person per day; 404/410 subscriptions removed -> `{enabled, due, sent, skipped, removed, failed}` |
| GET | `/v1/retailer/insights?cohort=simulated\|mixed\|real&range=30d\|90d\|all` | public (no sign-in) aggregate JSON for the retailer view (BigQuery). Defaults `mixed` + `all` (every row, all time); other values 422. Cached per filter (10 min) over one cached BigQuery read. Range keeps people with a reading in the last 30/90 days. Groups under 10 suppressed in the api. Fields: `cohort`, `empty` (fewer than 10 people: only the head count), `filters {cohort, range, since, today}`, `tiles`, `needs[] {goal, goal_id, n, real, none, early, weeks, weeks_n}`, `needs_by_month {months['YYYY-MM'], people[], goals[{goal, goal_id, counts[], share_of_peak[]}]}`, `kpis {catalog {products, with_outcomes, below_min, unused, not_measured}, continuation_wk8 {k, n, rate}}`, `products[]` (+ `category, goal_ids, cells_skin[], base {k, n, rate}, cont8`), `product_outcomes` (+ `category, cont8, lift`), `tone_bands`, `skin_types`, `brands`, `brands_hidden`, `categories[] {category, label, flows[{goal, goal_id, n, weeks[2,4,8], changed[], using[], rate, median_weeks, base}], brands[], brands_hidden}`, `gaps[]` (per goal; tiers + `n`), `conflicts[] {kind, pair, n, share, fix, resolves}`, `routines_checked` |
| POST | `/v1/retailer/ask` | `{question (3-300), cohort?, range?}` (same filters as the page; Oct 18: Gemini also gets `perception[{product, brand, felt, n}]`, self-reported) -> `{answer, refused, chart: {title, unit, bars[{label, value, n}]} \| null, source[], follow_ups[], checks \| null}`; sign-in (guest ok), 20 a day |
| GET | `/v1/retailer/products?cohort&range` | Willow Proof (Oct 16; public, same filters, caching and 503 as `/insights`; RETAILER_INSIGHTS "Willow Proof views"): `{filters, cohort, products: Row[], counts {products, measured, too_few, unused, not_measured}}`. `Row` = `{product_id, product, brand, category, category_label, goal_ids, price_tier, image_url, users, n, rate, rate_lo, rate_hi, base_rate, lift, lift_lo, lift_hi, weeks, cont8, routine_share, tier: proven\|promising\|unclear\|too_few, tier_label, reason: few\|unused\|not_measured\|null, to_proven, felt, felt_n}`; outcome numbers null when `too_few`; `felt` = share of people who say it is working (self-reported, answers given 2+ weeks in; `felt_n` people), null under 10 |
| GET | `/v1/retailer/products/{product_id}?cohort&range` | 404 unknown. `{filters, cohort, product: Row & {key_actives, size, price, image_source, stores (count)}, curve {weeks[1..8], users[], base[]}, segments {skin[], tone[], goal[]}` (Seg `{id, label, n, rate, base_rate, suppressed}`, suppressed `n` null), `competitors {rows: (Row & {is_self})[], rank, of, note}, co_used[{product_id, product, brand, category, image_url, n, share}] (top 6), switching {stopped, to[], from[], to_brands[], from_brands[]} ({product_id, product, brand, n}; brands {brand, label, same_brand, n}, own brand labelled "Same brand, other product"), conflicts[{kind, label, fix, n, share}], evidence[{id, kind: efficacy\|speed\|segment\|retention, text, n, method, window, cohort_label, caveat}], evidence_caveat, eligibility {eligible, tier, reasons[], goals[], skin_types[]}, feel}`; `feel` (Oct 17, self-reported, never part of the tier, evidence or eligibility) = `{n, working, unsure, not_for_me, tags[{tag, label, good, n, share}] (n >= 10), agree {n, both, felt_only, measured_only, neither} \| null (people at week 8 with an answer, measured products only: felt = said working, measured = the Proof outcome), note} \| null` (null under 10 people) |
| GET | `/v1/retailer/segments?cohort&range` | `{filters, cohort, skin_types[{id, label, users}], goals[{id, label}], cells[{skin, goal, users, unmet, best, runner_up}]` (best/runner_up `{product_id, product, brand, rate, n}`), `by_skin[{skin, label, users, top_goals[{goal_id, label, share}], top_products[{product_id, product, brand, image_url, rate, n, lift}], conflict_share}]}` |
| GET | `/v1/retailer/brands?cohort&range` | `{filters, cohort, brands[{brand, products, users, n, rate, lo, hi, cont8, routine_share, logo_url}], note}`; `logo_url` (Nov 27) = the brand's own logo, null when none was found (`api/app/brand_logos.py`) |
| GET | `/v1/retailer/brands/{brand}?cohort&range` | 404 unknown (case-insensitive, URL-encoded). `{filters, cohort, brand, products: Row[], goals[{goal_id, label, brand {rate, n, lo, hi}\|null, market {rate, n}\|null, best_competitor {brand, rate, n}\|null, rank, of}], share[{category, label, brand_share, users}], switching {won[{brand, n}], lost[{brand, n}], net}, positioning[{brand, rate, cont8, users, is_self}], skin[{skin, label, brand_rate, market_rate, n}], note}` |
| GET | `/v1/retailer/brief?cohort&range&brand=` | 404 unknown brand. `{filters, cohort, cards[{id, kind: win\|risk\|opportunity\|trend\|gap, title, body, value, unit, n, link {section: products\|categories\|segments\|competitors\|demand\|promote, id?}}], summary {text, validated: true}\|null}`; card `feel_gap` (Oct 17, risk): the product whose users most often had a visible change without saying it works (self-reported, `agree.measured_only` >= 15%); cards deterministic (brand-centric with `brand`), summary from Gemini (<= 60 words, every number must be in the cards, cached; null on failure). `summary_pending: bool`: the cards never wait on Gemini (at most 1.5 s); while the summary is being written the page asks again |
| GET | `/v1/retailer/discover?cohort&range&brand=` | 404 unknown brand. `{filters, cohort, version, proposer: gemini\|rule, split {A, B}, proposed, tested, confirmed[{cell, direction: better\|worse, subject {kind: product\|category\|trait, product_id, product, brand, category, trait, trait_label, goal, goal_label}, dim, dim_label, value, value_label, outcome, n_in, n_rest, rate_in, base_in, rate_rest, base_rest, diff, lo, hi, p, p_adj, found_in: "A", confirmed_in: "B", status}], not_confirmed, q, method, eval}` (Nov 29, app/discover.py): findings Gemini proposed on 30% of people and code confirmed on the other 70% with BH; rates are the mean share of the 8 weekly readings with a visible improvement; `brand`: that brand's products and categories only; `eval` = the answer-key summary of api/evals/results/discover.json or null |
| GET | `/v1/retailer/products/{id}/actions?cohort&range` | Oct 18. 404 unknown product. `{product_id, source: gemini\|rules, considered, actions[0-3]{id, title, why, link {section: campaigns\|claims\|feel\|switching\|pipeline\|segments\|conflicts\|co_used, id, skin_types?, channel?}}}`; `id` ∈ promote_segment, set_expectations, answer_feedback, keep_users, reach_proven, avoid_segment, educate_routine, bundle, draft_claims. Candidates from the product view; Gemini picks and explains (numbers checked), else the fixed priority. Public, cached |
| POST | `/v1/retailer/products/{id}/claims` | Oct 18. `{channel: pack\|pdp\|listing\|social (default pdp), cohort?, range?}` -> `{product_id, channel, caveat, sources[{id, kind, text, n, measured}], drafts[0-3]{text, sources[]}, source: gemini\|statements\|none, blocked: string\|null}`; source id `perception` is self-reported (`measured: false`) and then `caveat` says drafts citing it are what users said (otherwise it is the evidence caveat). Sign-in, 30 a day (429 `daily_limit`); 404 unknown product |
| GET | `/v1/retailer/eligibility` | proof-gated promotion (sign-in, guest ok): `{products: [{product_id, product, brand, tier, eligible, reasons[], goals[], skin_types[], evidence}]}`, always cohort=mixed, range=all (`app/retail_intel.py`); 503 `insights_unavailable` when the evidence can't be read |
| POST | `/v1/retailer/campaigns` | `{product_id, workspace: 'retailer'\|catalog brand, goals[] (1-8 goal ids), skin_types[] (within the eligible skin types; [] = all eligible), days: 7\|14\|30, placement?: 'routine', holdout_pct?: 0.1-0.5 (default 0.2)}` -> 201 `Campaign`; 422 `{code: not_eligible, message, reasons[]}` (product not `proven`, a goal or skin type outside its evidence, no eligible skin type, or a brand workspace promoting another brand); 422 `bad_request` unknown workspace; 404 unknown product; 409 `already_running` when the product already has a live (active or scheduled) campaign of this owner, or a real one of the same Proof instance (also checked on resume, and on AutoCampaign starts and approvals); 429 `too_many_active` past 3 running per owner (or the daily cap, 20) |
| GET | `/v1/retailer/campaigns` | mine, newest first: `{campaigns: Campaign[]}`. `Campaign` = `{id, workspace, org_id, demo, sample, product_id, goals, skin_types, placement, holdout_pct, status: active\|paused\|ended (ended once ends_at passed, or ended early by the owner), days, starts_at, ends_at, created_at, product, brand, category, image_url, stats: {reach, impressions, clicks, adds, ctr, daily: [{day, impressions, clicks, adds}], incrementality: {exposed: {n, added, rate}, holdout: {n, added, rate}, lift, lift_lo, lift_hi} \| null, incrementality_note}}`. `reach` = unique people shown the card at least once (members marked `seen` on their first counted impression); delivery counts are shown as counted (once per person per day for each kind; never split by goal or skin type); `ctr` = clicks / impressions (null at 0 impressions); `incrementality` null until both groups have 10 members (within groups of 10+, `added` and `rate` shown as every retail rate; lift CI = diff +- 1.96 sqrt(p1(1-p1)/n1 + p2(1-p2)/n2), 2 dp) |
| PATCH/DELETE | `/v1/retailer/campaigns/{id}` | owner only (others get 404): `{status: active\|paused\|ended}` -> `Campaign` (resuming re-checks the evidence and the cap: 422/429; `ended` stops it now and for good: ends_at moves to now; 409 `ended` on any change once ended) / DELETE -> 204 (stats and members go too) |
| GET | `/v1/sponsored?placement=routine` | `{item: {campaign_id, product_id, product, brand, image_url, category, evidence, cohort_label, label: 'Sponsored', matched: {goals[], skin_type \| null}, disclosure} \| null}`: running campaigns whose product is still eligible and not in the person's routine (any entry), goals overlapping `profile.goals`, `profile.skin_type` in the campaign's `skin_types` (or, when empty, in the product's eligible skin types; no skin type never matches); rotated by hash(uid + day); the person is assigned once to `exposed`/`holdout` per campaign (hash(campaign_id + uid) < holdout_pct = holdout; a holdout member gets the next match or null). null with `profile.hide_sponsored`, no goals, or the evidence unavailable |
| POST | `/v1/sponsored/{campaign_id}/events` | `{kind: impression\|click\|add}` -> 204; each person counts once per day per kind; a click or add only after that day's impression, an add only with the product in the routine; 404 unknown campaign; 60 a day |
| — | `POST /v1/routine` addition | a catalog product added by any path marks `added: true` on the person's membership in every running campaign for it (holdout attribution) |

`SessionView` = `{session, result: AnalysisResult, labels: {candidate_id: label}, explanation: Explanation}`.

`Explanation` (Gemini, structured):
```json
{
  "headline": "1 real change since your baseline",
  "items": [{"metric_id": "redness", "summary": "...", "quoted_numbers": ["-0.8", "0.86"]}],
  "next_steps": ["..."],
  "disclaimer": "Cosmetic appearance tracking, not a diagnosis."
}
```
Validator: every number in `summary` must appear in the metrics JSON sent to Gemini; otherwise regenerate once, then fall back to a template.

### 3b. Safety, routine builder, reactions, clicks, Proof organisations (added Nov 27, finals build)
Code: `api/app/routes/plan_routes.py`, `api/app/routes/proof_routes.py`, `api/app/similar.py`. Every number, flag and plan is computed in code; the only Gemini call in this section is `POST /v1/safety/note/read`, which suggests and never applies or flags (`api/app/safety_note.py`).

| Endpoint | Request | Response |
|---|---|---|
| `PUT /v1/me/profile` (extended) | `safety: {adult, life_stage: none\|pregnant\|breastfeeding\|trying, reactive, avoid: [fragrance\|essential_oils\|drying_alcohol\|lanolin\|nut_oils\|mi_preservatives], avoid_products: [id], rx_treatment, market: SG\|MY\|TH\|ID\|PH\|VN\|IN\|KR\|JP\|CN\|HK\|TW\|AU\|NZ\|US\|UK\|EU\|GCC (Nov 27: APAC and Gulf added; the old five stay valid), avoid_ingredients: [name ≤30, 2–80 chars], note: string ≤500 \| null}` (whole object replaced; a label listing an `avoid_ingredients` name, case aside, gets an `avoid` flag “You've reacted to <name>”) | `profile.safety` (also in `GET /v1/me`) |
| `POST /v1/safety/check` | `{product_ids: [≤80], safety?}` | `{profile_complete, checks: {id: {status: clear\|check\|avoid\|not_sold\|unknown, flags: [{rule, level, title, detail, source: {label, url}, grade: A\|B\|C}], regulatory: {class: cosmetic\|otc_drug\|pharmacy\|rx, market} \| null, explanation?}}}}`; catalog search items carry the same `check` when the caller has a safety profile. Nov 27: a product with no ingredient list (an index product, `detail: "index"`) is `unknown` ("Not checked yet"), never `clear`, with `explanation: "No ingredient list yet — scan the label to check it"` and no rule flags; it can still be `avoid` (on the person's own avoid list) or `not_sold` (its name or key actives make it a medicine in their market). Its `regulatory` is computed from its name and actives and is `null` unless that shows a non-cosmetic class |
| `GET /v1/safety/rules` | – (public) | `{families: [{id, label, applies, levels, grades, sources: [{label, url}], rules: [{id, title, level, grade}]}], rules: n, personal: [{id, label, applies, level}], note}` (no person data; the /checks page) |
| `GET /v1/safety/ingredients` | – (public) | `{names: [string]}`: every catalog INCI name plus the rule file's names (the “reacted to” typeahead; the only names the note reader may suggest) |
| `POST /v1/safety/note/read` | `{note: 1–500 chars}` | `{suggest: {avoid: [avoid ids], avoid_ingredients: [vocabulary names], reactive: bool\|null, life_stage: pregnant\|breastfeeding\|trying\|null}, summary, source: model\|rules}`; Gemini picks from candidates the code found in the note, validated (vocabulary, enums, banned words, no new digits); else the keyword reading. Counts on the `label_scan` cap (past it, or on a Gemini failure, keywords only and the use is given back). Nothing is saved |
| `POST /v1/routine/check/preview` | `{product_id, slots?: [am\|pm]}` | `{product_id, in_routine, routine_size, clashes: [{issue, suggestion, severity, with: [names]}], gaps: [{need, why, suggestion}], already_use: [{active, products: [names]}], note}`: what adding the product would newly bring (rule table only, no Gemini, no cap, nothing saved); `checked: false` (and a note saying so) when the product's ingredient list is not in Willow yet |
| `GET /v1/evidence-clock` | – | `{actives: {name: {first_look_weeks, verdict_weeks, source, grade}}, default}` |
| `POST /v1/plan` | `{skin_type, reactive, goals[≤3], budget: {max_per_product, currency}, tier, steps: 3\|4\|5, market, safety}` | `{profile: {title, traits, focus, avoid, cautions}, funnel: [{id, label, n}], picks: [{slot, when, goal, product, why[], check, start_week, verdict_week, evidence, proof: {tier, n, simulated}\|null, alternatives[]}], schedule: [{week, text}], notes[], total, currency_note?}`; 422 `{message, step}` when nothing fits |
| `POST /v1/me/reactions`, `GET /v1/me/reactions` | `{product_id, entry_id?, signs[], strength: mild\|strong, since_days}` | `{reaction, outcome: {level: urgent\|stop\|mild, title, steps[], report}}`; non-mild adds the product to `safety.avoid_products` |
| `POST /v1/clicks` | `{product_id, store, surface: product_sheet\|wisp\|plan\|sponsored}` | 204 |
| `GET /v1/retailer/clicks?days=` | – (public, aggregate) | counts per product and store; under 10 shown as `"<10"` |
| `GET /v1/catalog/{id}/swaps?market=&max=` | – | same category and key active (±50% strength), cosmetic class, with `why` and `check`; prices compared in one currency only; Nov 27: the person's own region before GLOBAL, then cheapest |
| `GET /v1/catalog/{id}/similar?k=&market=` | – | `{items: [{product, score}]}`; with `market`, only products sold there (or GLOBAL) and suggestible there, as swaps; Nov 27: nearest first (to `market`, else the saved `safety.market`), then most similar; from `api/seed/catalog_embeddings.json` (gemini-embedding-2, 256 dims, precomputed); no `check` (call safety/check) |
| `GET /v1/proof/instance?host=&slug=` | – | `{instance: {id, name, label, accent, domains, demo}, orgs: [{id, name, kind: retailer\|brand, brands, verified, logo_url}]}`; unknown host → `willow` (name "Proof demo", `label` "Demo catalog · every brand"; `label` null elsewhere); `logo_url` = a brand org's logo, null for a retailer or when none was found |
| `GET /v1/proof/me?instance=`, `POST /v1/proof/join` | join: `{instance, org_id, role: admin\|analyst\|viewer}` (demo instances); the first join of an org also seeds that person's sample campaigns for it (below) | `{memberships: [{org_id, role, demo}], current}` |
| `GET /v1/proof/orgs/{org}/members`, `POST …/invites` | invite: `{email, role}` (admin; pending row, no email sent) | members with `uid_hint`, invites with `email_hint` |
| `GET/PUT /v1/proof/orgs/{org}/settings` | `{policy: {competitor_names}}` (admin) | `{policy: {competitor_names, min_group}, plan}` |
| `GET /v1/proof/orgs/{org}/decisions`, `PUT …/decisions/{key}` | `{status: open\|accepted\|dismissed\|snoozed\|done, reason?, snapshot?: {title, figure?, n?}}` (analyst+) | `{items: {key: {status, reason, updated_at, by_role}}, log: [...]}` |
| `POST/GET /v1/proof/orgs/{org}/requests`, `PATCH …/requests/{id}` | `{to_org, product_id, message, snapshot}`; patch `{status: answered\|declined, reply}` | `{inbox, outbox}` |
| `GET/POST /v1/proof/orgs/{org}/claims`, `PATCH …/claims/{id}`, `GET …/claims/{id}/export` | `{product_id, text, statements, cohort}`; patch `{status: draft\|approved}` | claims carry cohort, n, window, method, caveat, `exportable`; export 403 unless real-only evidence |
| `GET /v1/catalog/brand-logos` | – (public) | `{logos: {"<brand>": "<url>"}}`: each catalog brand's own logo, linked from its site (seed `api/seed/brand_logos.json`, `scripts/find_brand_logos.py`); a brand missing has none |
| `POST /v1/proof/orgs/{org}/ask` | `{question, cohort?, range?, brand? (retailer focus), thread_id?}` (viewer+; counts against the `retailer_ask` daily limit) | the checked Ask answer + `scope: {brand, names_hidden}` + `thread_id` (a new conversation when absent, titled by the first question, ~60 chars). A follow-up gets the last 2 turns (question and answer text) as context; every number is still checked against the aggregates only. 404 for someone else's or an unknown `thread_id` |
| `GET /v1/proof/orgs/{org}/ask/threads`, `GET …/ask/threads/{id}`, `DELETE …/ask/threads/{id}` | – (viewer+; the caller's own conversations in that org only, else 404) | list: `[{id, title, updated_at, turns (count)}]` newest first; one: `{id, org_id, title, created_at, updated_at, turns: [{q, answer, at}]}`; delete: 204. Newest 30 per person and org, 20 turns each |
| `GET /v1/proof/orgs/{org}/ask/suggestions?cohort&range` | – (viewer+) | `{kind: brand\|retailer, suggestions: [4 strings]}`: a brand's about its own most-used products, the retailer's about shelf, range gaps, demand and routine clashes; named from the aggregates, no Gemini; generic when they are unavailable |
| `GET /v1/proof/research` | – | methodology facts from code constants: tier thresholds, noise rule, min group, holdout share, cohort counts, `data_from`/`data_to`, metric dictionary, consent basis, what brands see / never see |

Product requests (`GET /v1/product-requests`) now carry `status_text` (a plain status line), and a pending request whose product has since been added is resolved on read.

Markets and nearest first (Nov 27, `api/app/regions.py`): `safety.market` maps to one catalog region (SG, MY, TH, ID, PH, VN → SEA; HK, TW → CN; NZ → AU; IN, KR, JP, CN, AU, US, UK, EU, GCC → themselves) and one currency (SGD, MYR, THB, IDR, PHP, VND, INR, KRW, JPY, CNY, HKD, TWD, AUD, NZD, USD, GBP, EUR, AED). Each region has a fixed nearest-first order of the 11 catalog region codes, its own first and GLOBAL second (e.g. SEA: SEA, GLOBAL, KR, JP, CN, AU, IN, GCC, US, UK, EU). A product's distance is the best rank among its `region` codes and its stores' regions; no known region is last. Every list that shows products the person did not name puts the nearest first, keeping its own filters: catalog search with no `q` (nearest, then full before index, then brand and name), with `q` (words matched and match quality first, then nearest, then full before index: a searched product always shows), swaps, similar, plan `alternatives` (no flag before a flag to check, then nearest, then the plan's order), Wisp's `search_catalog` and the sponsored card (when several campaigns qualify, the nearest products' rotation is tried first). Without a market the order is as before. `POST /v1/plan` still keeps only products sold in the region or GLOBAL; a market with few local prices plans in USD, as before.

Full and index catalog products (Nov 27, `docs/CATALOG_SPEC.md`): catalog records carry `detail: full|index` (missing = `full`) and may carry `notes`; an index record has `inci: []`, `key_actives: []` and may have `price: null` (everywhere a product is served: search, product, advisor cards, plan and swaps items). `GET /v1/catalog/search` returns both (for the same match, full first; name search folds case, accents, apostrophes and spacing, and matches word starts: "hadalabo", "Hada-Labo", "gokuj"); `max_price` and `exclude_ingredients` leave out products with no price or no ingredient list. Only full products are suggested: `POST /v1/plan` (funnel step `catalog` counts full products, "Products with a full ingredient list"), swaps, similar, Wisp's `search_catalog` suggestions and sponsored campaigns (`campaigns.check` adds "Only products with their full ingredient list in Willow can be promoted."). Wisp's `search_catalog` with a query also returns up to 3 matching index products as `not_checked` (to talk about, never suggest). `POST /v1/product-requests` accepts `product_id` (an index product): the request is for its full facts (`kind: "facts"`, `for_product_id`), the same request is answered when the person asks again (no cap used), and brand + name naming an index product does the same instead of 409; 404 for an unknown id, 409 `in_catalog` only for a full product. Request views carry `kind` and `for_product_id`.

Campaign rules (`POST /v1/retailer/campaigns`, AutoCampaign rules and approvals): an analyst+ membership of the retailer org or of the brand org that owns the product's brand, else 403 `not_a_member`; a brand org promotes only its own brands. Campaigns carry `org_id` and `demo`; demo campaigns are served only to guest accounts. Sample campaigns (`sample: true`, always `demo`): the first `POST /v1/proof/join` of an org (no membership yet) seeds, for that person, up to three campaigns with simulated history (`api/app/dev_seed.py` SPECS: one ended with a holdout result, one running with a lift, one running and still collecting), with members and daily rows as real traffic. A retailer org gets the SPECS products; a brand org its own brand's SPECS products, the rest filled with its own catalog products; a product the person already has a campaign on is skipped, so joining again or switching orgs never duplicates. Samples are display only: never served to shoppers, never counted in the 3-running cap, never `already_running` for another campaign, never read by AutoCampaign. The web labels them "Sample · simulated".

### 3c. Routine fixes, product notes, weekly recap, spot diary by check-in, live voice (added Nov 29)
Code: `api/app/routes/routine_ai_routes.py` (`app/routine_fix.py`, `app/note_tags.py`), `api/app/routes/reminders_routes.py` (`app/reminder_text.py`), `api/app/routes/me_routes.py` (`app/spot_diary.py`), `api/app/routes/live_routes.py` (`app/live.py`). Gemini picks from fixed choices or fills fixed slots; every proposal and line is checked in code before it is served, and none of it is a measurement.

| Endpoint | Request | Response |
|---|---|---|
| `POST /v1/routine/fixes?today=YYYY-MM-DD` | – (`today` = the person's own day; default UTC today) | `{fixes: [{products: [entry ids], issue, changes: [{id: entry id, slots?: [am\|pm], schedule?: {kind, days?, anchor} \| null}], reason: string ≤140}]}`. One fix per conflict the routine check flagged for a pair a different time or day would keep apart. Gemini chooses only the time of day, a schedule kind and weekday names; the dates and the patch are built in code. A fix is kept only if, applied to a copy of the routine, it clears that conflict and adds no new conflict, duplicate or gap, changes only the two products in the conflict, never moves a retinoid into the morning, and its `reason` quotes only numbers from the input (no banned words). The web applies a fix with `PATCH /v1/routine/{id}` (one call per `changes` item). `fixes` is `[]` when nothing is fixable, past the `routine_fix` daily cap (50), or Gemini failed (the check then shows its rule suggestion; a failed run gives its use back). Kept for an hour per routine and day |
| `GET /v1/demo/routine/fixes?today=` | – (public) | the same `{fixes}` for the demo journey's routine; one run an hour per day, shared by every visitor, no cap used |
| `PUT /v1/routine/{id}/note` | `{text: ≤140 chars}`; empty text clears the note | the routine entry (as `GET /v1/routine`) with `note: {text, tags: [stinging\|dryness\|tightness\|breakouts\|oiliness\|redness_flare\|pleasant_texture\|scent_issue] (≤4, high and medium confidence only), source: gemini\|none, at} \| null`. 404 `not_found` for an unknown entry; 422 when `text` is over 140. Tags come from a fixed list, Gemini writes no text the person sees. With Gemini down, past the `note_tags` cap (30 a day) or no tag found, the note is saved with `tags: []` and `source: none`. Self-reported: never part of a measurement and not exported to Proof |
| `GET /v1/me/recap` | – | `{body: string \| null, recap: string \| null}`: this week's reminder line and weekly recap line, written by Gemini from the person's routine and kept for the week on the user doc (numbers checked against the input; a rejected line is kept as empty so a week asks Gemini once). Both null when no routine product, Gemini failed or the line did not pass. Not served on the demo journey |
| `GET /v1/spots/check-ins` | – | `{check_ins: [{id: session id, created_at, complete: bool, blemishes, dark_spots, by_zone: {zone: {blemishes?, dark_spots?}}, views: [{view: front\|left_cheek\|right_cheek, photo: {url (signed), width, height}, rois, landmarks, full_rois, marks: [{kind: blemish\|spot, x, y, r, zone}], blemishes: int \| null, dark_spots: int \| null}]}]}`: the spot diary by check-in, oldest first. Only passed `face_full` check-ins with a photo; marks are listed as the check-in counted them and nothing is matched across check-ins (that is `GET /v1/spots`). Per-photo counts are null unless every mark is listed (`complete: false`) |
| `WS /v1/voice/live`, `WS /v1/demo/voice/live` | first text frame `{type: "start", token: <Firebase ID token>, lang: "en"}` (the demo route needs no token; with `AUTH_MODE=dev`, `dev_uid` instead of `token`). Then binary frames of 16 kHz 16-bit mono PCM (microphone) and text frames `{type: "mute"}` or `{type: "end"}` | Binary frames of 24 kHz PCM (Wisp's voice) and JSON events: `ready {max_seconds}`, `caption`, `tool`, `interrupted`, `flush`, `corrected`, `refused`, `turn_complete`, `reconnecting`, `reconnected`, `ending`, `ended {reason}`, `error {code, message}` (`unauthenticated`, `daily_limit`, `voice_busy`). Browsers cannot set an Authorization header on a WebSocket, so the token is in the start message; the Origin must be in the api's allowed origins (else close 1008). A session lasts at most 270 s (`VOICE_LIVE_MAX_S`); one use of `voice_live` (20 a day) or, for the demo, one shared count of `demo_voice_live` (200 a day), refunded when the connection to Gemini Live fails. Numbers are spoken only from tool results and the transcript is checked while it is spoken (a spoken correction when it fails); the demo answers from its own data and stores nothing |

Data model: a routine entry gains `note: {text, tags[], source, at} | null` (section 4). Older routes that exist in code and are described only in `docs/UX_SPEC.md` or the web code, not here (listed so they are not mistaken for new): `GET /v1/spots`, `GET /v1/patterns`, `PUT /v1/me/consent`, `GET /v1/markets`, `/v1/routine/log`, `/v1/retailer/autopilot*`, `/v1/retailer/shelf*`, `/v1/demo/*` (journey, judge-setup, guest-setup, samples, routine, advisor), `/v1/dev/*` (dev auth mode only).

### 3d. Next best actions and Proof's watchlist (added Nov 29)
Code: `api/app/routes/proactive_routes.py` (`app/proactive.py`, `app/watchlist.py`), included through the reminders router. GEMINI_SPEC.md 16.

| Endpoint | Request | Response |
|---|---|---|
| `GET /v1/me/proactive?today=YYYY-MM-DD` | – | `{actions: [{key: "kind:ref", kind, ref, line ≤100, cta, to: path \| "checkin" \| "wisp", ask}], source: gemini\|rules, computed_at, read_only: false}`, at most 3, dismissed ones left out. `kind` ∈ retake_photo, fix_conflict, add_missing_step, trial_checkin_due, verdict_due, checkin_due, explain_change, celebrate, try_split_face |
| `POST /v1/me/proactive/dismiss?today=` | `{key}` | 204; hidden for 14 days. 422 for an unknown kind |
| `GET /v1/demo/proactive` | – (public) | the same shape for the demo journey, `read_only: true` |
| `GET /v1/proof/watchlist?brand=` | – | `{items: [{key, kind: result_matured\|tier_changed\|proven_no_campaign, ref, line ≤100, people, product: {id, name, brand, image_url, category}}], source, computed_at}`, at most 3; 503 `unavailable` while Proof's data is not ready |

Data model: `users/{uid}` gains `proactive {fingerprint, day, source, actions, computed_at, expires_at}`, `proactive_dismissed {key: until day}` and `watchlist {scope: {day, brand, tiers_base, tiers_now (JSON strings), results_first_seen, fingerprint, source, items, computed_at, expires_at}}`.

## 4. Firestore data model (Niwin owns)

```
users/{uid}
  display_name, created_at, goal, is_demo,
  consent: {version, accepted_at, aggregate_insights_opt_in}
  profile: {goals: string[] (<= 5 of dark_spots|even_tone|redness|blemishes|pores_texture|lines|
             under_eye|oil_glow), photo_time: morning|midday|evening|null, display_name: string|null (<= 60),
             skin_type: oily|combination|dry|normal|sensitive|null,
             checkin: {days: int[] (0 = Mon .. 6 = Sun), time: "HH:MM", tz: IANA name} | null, updated_at,
             hide_sponsored: bool (default false; Routine's sponsored card off),
             track: (cheek_macro|nose_macro|face_full|forearm_treated|forearm_control)[] (1-5, capture
             order, duplicates collapse) | null (null = the app's default places; Oct 18)}
users/{uid}/sessions/{session_id}
  site, capture_mode, n_frames, created_at, status: uploading|processing|done|failed,
  frame_uris[], is_baseline, result (AnalysisResult), labels{}, explanation{}
  content_types[], frame_md5s[] (GCS MD5 per frame, null if missing; written by GET .../objects,
    used for duplicates across sessions), frame_seq (highest frame_N used; names never reused),
  stage: received|engine|explaining|null (written by the analysis while processing)
  light: "torch" + torch_gain (Nov 29; only on torch close-ups, absent = room light)
users/{uid}/baselines/{site}
  (key: `{site}` calibrated, `{site}__uncalibrated` quick; torch close-ups add `__torch`, e.g.
  `cheek_macro__uncalibrated__torch`, and carry light: "torch": never compared with room light)
  session_id, created_at, metrics: {metric_id: {mean, mdc95, n_frames}}
users/{uid}/advisor_messages/{id}          (newest 200 kept; removed by DELETE /v1/me and "New chat")
  role: user|willow, text, created_at, photos (user: count only, photos never stored),
  reply (willow: {message, blocks[], product_ids[], follow_up_suggestions[], retrieval[], checks})
users/{uid}/usage/{yyyy-mm-dd}
  advisor, routine_check, label_scan, retailer_ask, analyze, sample_runs, product_request (daily counters)
users/{uid}/routine/{entry_id}
  product_id | null, custom_name, brand, inci[], key_actives[], started_at, ended_at,
  applied_sites[], source: catalog|label_scan|manual
  schedule: {kind: daily|alternate|days, days?: int[] (0=Mon..6=Sun), anchor: YYYY-MM-DD} | null
    (alternate = every other day from anchor; null = every day), created_at, updated_at
  feel: {verdict: working|unsure|not_for_me, tags[], week, at} | null, feel_history[]   (Oct 17, self-reported)
  note: {text (<=140), tags[] (fixed list, Gemini-read), source: gemini|none, at} | null   (Nov 29, self-reported)
users/{uid}/product_requests/{id}          (Oct 18; pr_ + 10 hex)
  brand, name, key, status: pending|added|declined, product_id | null, photo_name | null,
  created_at, resolved_at | null, seen
product_requests/{key}                     (Oct 18; key = normalised brand + name, or photo-<id>)
  brand, name, requesters[uid], count, status, product_id | null, first_at, last_at, resolved_at
  (DELETE /v1/me removes the person from requesters[])
survey_responses/{id}                      (Oct 21; YYYYMMDDHHMMSS-8 hex; the validation survey, docs/SURVEY.md)
  version, submitted_at, source, duration_s, screened_out: no_routine | null, suspect[] ("fast"),
  answers {question_id: option ids / text / country}, has_contact, sheet_synced
survey_contacts/{id}                       (Oct 21; same id; only when someone leaves an email)
  response_id, email, consent (the exact wording), consented_at, pilot, chat, version
waitlist/{key}                             (Oct 21; key = sha256(email)[:32]; one per address)
  email (lowercased), source, created_at
users/{uid}/product_tests/{test_id}
  entry_id | null, product_id | null, name, site_pair: forearm, started_at (YYYY-MM-DD),
  length_days (7-56), ended_at | null, created_at, updated_at
users/{uid}/trials/{trial_id}                (Nov 29, split-face trials; tr_ + 8 hex; at most 12 kept)
  id, entry_id, product_id, name, brand, side: right | left (the subject's own side, random),
  started_at (YYYY-MM-DD), weeks, readings: [reading id], status: active | ended, ended_at | null,
  protocol: {steps[], keep_same[], invalid_if[], rules[], patch_test | null, caveats[],
  source: gemini | template}, created_at, updated_at. Nothing measured is stored on it: every read
  works the analysis out from the person's face check-ins again.
users/{uid}/push/{sha256(endpoint)[:32]}
  endpoint, keys: {p256dh, auth}, created_at, updated_at        (Web Push subscriptions, one per device)
users/{uid}/reminders_sent/{YYYY-MM-DD}
  day, at                                                       (created once per local day: reminder dedupe)
products/{product_id}
  brand, name, category, concerns[], key_actives[{name, pct}], inci[],
  price: {amount, currency}, size, region[], image_url,
  stores: [{store, url, region, price: {amount, currency, checked: 'YYYY-MM-DD'} | null}],
  source_url, last_verified
  (stores[].price, added Oct 15: the price that store's own page showed for the same product
   and size on `checked`, in the page's currency; null when not verified. Never estimated,
   converted or copied between stores. The top-level `price` is unchanged. Served as-is by
   GET /v1/catalog/search, GET /v1/catalog/{product_id} and advisor product cards.)
campaigns/{campaign_id}                      (proof-gated promotion, api only; c_ + 12 hex)
  owner_uid, workspace ('retailer' | brand name), product_id, goals[], skin_types[] ([] = every eligible skin type),
  placement: 'routine', status: active|paused|ended (ended is also computed from ends_at), days (7|14|30),
  holdout_pct (default 0.2), starts_at, ends_at, created_at, updated_at, ended_early? (true when the owner ended it)
campaigns/{campaign_id}/daily/{YYYY-MM-DD}
  day, impressions, clicks, adds                                (people per day, Increment)
campaigns/{campaign_id}/seen/{sha256(uid + ":" + day)[:32]}
  day, impression, click, add (bools)                           (once per person per day per kind)
campaigns/{campaign_id}/members/{sha256(uid)[:32]}
  group: exposed|holdout, first_day, added, added_day?, seen?, seen_day?  (randomised holdout; created once;
                                                                seen = shown the card at least once: reach)
  (queries: owner_uid ==, status == : single-field, automatic indexes; no composite index)
```
Security rules: users read/write only their own `users/{uid}/**`; `products` read-only for signed-in users; demo users read-only.

Added Nov 27 (finals build):
```
users/{uid}.profile.safety      {adult, life_stage, reactive, avoid[], avoid_products[], rx_treatment, market, avoid_ingredients[], note}  (note: never exported; deleted with the user doc)
users/{uid}.reactions[]         last 50: {id, product_id, entry_id?, signs[], strength, since_days, level, created_at}
users/{uid}/routine/{entry}     + sample: true on the guest starter routine
store_clicks/{auto}             {product_id, store, surface, day, at}  (no uid)
proof_members/{instance}__{org}__{uid}   {instance, org_id, uid, role, demo, joined_at, active_at}
proof_invites/{org}__{sha256(email)[:24]} {org_id, email_hash, email_hint, role, status: pending, demo, created_at}
proof_orgs/{org}                {policy: {competitor_names}, updated_at}
proof_orgs/{org}/decisions/{key} {status, reason, updated_at, by_role}
proof_decision_log/{id}         {org_id, key, status, reason, at, by_role, demo, snapshot}  (append-only)
proof_requests/{id}             {instance, from_org, to_org, product_id, message, snapshot, status, reply, demo, ...}
proof_claims/{id}               {org_id, product_id, text, statements, cohort, n, window, method, caveat, exportable, status, demo, ...}
proof_ask_threads/{t_ + 16 hex} {org_id, uid, title, created_at, updated_at, turns: [{q, answer, at}]}  (private to uid; newest 30 per uid+org, 20 turns)
campaigns/{id}                  + org_id, demo
```
Instances and organisations are seeded in `api/seed/proof_instances.json`, not stored. All queries are single-field (no composite index).

## 5. BigQuery (Niwin owns)
Dataset `willow_insights` (us-central1). Tables: `sessions_flat` (one row per session x metric, pseudonymous user hash, region, skin-tone band, skin type, goals), `users_flat` (one row per person: goals, skin type, started_at, first/last reading, last week), `goals_monthly` (person x month with a reading: the goals that month), `routine_flat` (started/stopped week; + `feel`, `feel_week`, `feel_tags[]`: the latest self-reported answer, Oct 17), `routine_conflicts` (rule-table findings incl. `duplicate_active`, `none` when clear), `products` (+ goals). Loaded by `api/scripts/export_bq.py` (WRITE_TRUNCATE, idempotent) from Firestore (opted-in people only: `users/{uid}.consent.aggregate_insights_opt_in`; goals and skin type from `users/{uid}.profile`) + the synthetic cohort generator (`is_synthetic = true` on every synthetic row; shown on every chart). Goals are the app's 8 goal ids; older rows with catalog concerns are mapped to them on read.

## 6. Shared naming
- Session IDs: `s_{yyyymmdd}_{8 random}`.
- Sites and metric IDs exactly as above (snake_case).
- Times: ISO 8601 UTC in JSON; display in local time.
