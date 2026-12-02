# Contract change proposals

Add a section per proposal. Both owners approve before anyone edits `schemas/` or `docs/CONTRACT.md`.

Template:
## YYYY-MM-DD: short title (proposed by NAME)
- Why:
- Change:
- Impact on engine / api / web:
- Approved by: [ ] Harshini [ ] Niwin

## 2026-11-30: Finish answers and wear notes on routine entries (proposed by Niwin; api/web only)
- Why: research (research/skincare-*.md, Nov 29) found people decide whether to rebuy from memory, and that a product can behave differently over another one (pills, cast, transfers).
- Change (Firestore `users/{uid}/routine/{id}` and the routine entry view; the engine and `schemas/` are unchanged):
  - new optional `finish: {worked?: yes|partly|no|not_sure, liked?: yes|ok|no, buy_again?: yes|not_sure|skip, reasons: [price|finish|packaging|ran_out], answered_at}`; `PUT /v1/routine/{id}/finish` (all empty clears it). Private: not in the BigQuery export or Proof.
  - `note.tags` may also hold `pilling`, `visible_cast`, `transfers`, `under_makeup`; new optional `note.with_entry_id`: the routine entry the note says it pills with or works with, picked by Gemini from the person's other products in use and kept only when it is one of them and a pair tag was read.
- Not stored by Willow: the check-in "setup" sentence stays in the browser (localStorage), per kind of photo.
- Impact on engine / api / web: engine none; api `routes/products_routes.py`, `note_tags.py`, `routes/routine_ai_routes.py`; web product sheet, routine rows, in-store check, check-in guide.
- Approved by: [ ] Harshini [ ] Niwin

## 2026-11-29: Why-sheet trial offer, and the voice guard's corrected number (proposed by Niwin; api/web only)
- Why: the finale judges asked for the loop "Gemini proposes, statistics can't confirm, Willow designs a controlled test", and for a way to see the live-voice number guard without a microphone.
- Change (api and web only; the engine and `schemas/` are unchanged):
  - `GET .../why` answers: each `tested[]` entry may carry `trial: {entry_id, metric_id, label, name, reason}` when a started product could not be singled out and can go on one side (`trial.testable()`); `hypotheses.VERSION` 4.
  - `POST /v1/trials` accepts optional `why: {session_id, metric_id}`; the server reads the reason from that check-in's saved why answer. Trials store `protocol.why` (a checked sentence) and `from_why`.
  - Live voice: the `corrected` event also carries `number` (the number only, never the transcript). New public `GET /v1/demo/voice-guard/{probe}` runs the unchanged guard on fixed lines against Mei's demo readings (no model call).
  - New public `POST /v1/demo/voice-guard` `{ask}` (1 to 200 characters): free text on the same check. The ask goes through the typed Wisp's refusals (`asks.py`) and Model Armor (current mode), then one Gemini call writes the one sentence Wisp would say, which is fed word by word to the unchanged `live.Guard` on Mei's readings (the ask's own numbers are not allowed, unlike the live voice). Answers `{refused: true, reply}` or `{refused: false, line, stopped, kind, number, cut_at?, correction?}`. Daily cap `demo_guard_try` 60 per caller address (raised from 10 on Dec 2 for shared venue Wi-Fi) (hashed, never stored) / 400 for everyone; 429 past either, 503 when Gemini fails (the try is given back).
- Impact on engine / api / web: engine none; api `hypotheses.py`, `trial.py`, `live_routes.py`; web why sheet, trial start page, judge tour stop 06.
- Approved by: [ ] Harshini [ ] Niwin

## 2026-11-28: The face redness layer covers each photo's own skin, against nearby skin (proposed by Harshini)
- Why: on a front photo the layer only covered the redness metric's cheek and nose patches, so forehead and chin redness was never drawn, and against one median for the whole face a naturally redder or shaded area (the nose, under the lip) showed as a block.
- Change (what is drawn, not the format): `overlays/redness.png` and `views[].redness_uri` keep their size, colours and opacity rules. A face photo now draws the skin it measures in its session (front: forehead, nose, around the mouth, chin, and the whole face when there are no side photos; side: its cheek, jaw and side of the chin), each pixel against the mean of the skin within about 25 mm instead of the whole face's median. `docs/CONTRACT.md` section on overlays would then read "the skin that photo measures… more red than the person's own nearby skin".
- Impact on engine / api / web: engine only (`pipeline_face._view_redness_map`, `_local_a`, `config.OVERLAY_LOCAL_MM`); api and web unchanged. No metric moves. The nearby-skin mean is worked out at about 1 px/mm and scaled back up (same layer within 0.01 a*, well under a second per photo instead of 10-30 s at full resolution).
- Approved by: [x] Harshini [x] Niwin (Nov 28; CONTRACT.md overlays updated)

## 2026-11-28: What changed since the last check-in, on the session (proposed by Harshini)
- Why: readings move with more than skincare: a period, stress, poor sleep, travel, sun, diet. Without knowing about those, Willow can credit or blame a routine product for them. Asking once per check-in (not daily) keeps the effort low.
- Change (Firestore `users/{uid}/sessions/{id}` and `SessionView.session`, api only; the engine and `schemas/` are unchanged):
  - new optional session field `changes: {tags: [tag], other: string|null (<= 280), nothing: bool, answered_at: timestamp}`, absent until answered. `tags` come from a fixed list of 25 (`api/app/changes.py` `TAGS`: period, stress_work, stress_study, sleep_poor, travel (+ hot / cold / humid), sport_gym, sport_swim, sport_outdoor, sun, diet (+ sugar / dairy / spicy / alcohol / less water), routine_skipped, routine_new, makeup_new, clinic, picked, unwell, new_medicine).
  - `PATCH /v1/sessions/{id}` accepts `changes` (null clears it). `SessionView.session.changes` returns it with `words` (the tags in plain words).
  - new `GET /v1/sessions/{id}/changes` (the answer so far, the last check-in's day, routine products started, stopped and ticked in between), `POST /v1/sessions/{id}/changes/read` (free text read into tags by Gemini, else a word list; saves nothing), `GET /v1/patterns` (what lines up with the person's readings, found by code).
  - `GET /v1/sessions/{id}/story/{metric}` adds `this_week` and `patterns`.
- Privacy: the answers stay in the person's account. They are not in the BigQuery export (`scripts/export_bq.py` reads metrics only), not in Proof, and are deleted with the account. Free text goes to Gemini only to suggest tags; the app says so. The chosen chips (their plain words, never the typed text) also reach Gemini as context for the metric story (`this_week`) and Wisp (`noted_since_last_check_in`, `life_patterns`); the app's note says so. Only check-ins whose photos passed the quality check are compared or count as the last check-in.
- Impact on engine / api / web: engine none; api new module `app/changes.py` (+ `changes_ai.py`); web asks the question as its own step after the photos, shows it on the day's result, in each reading's story and as "What else moves your skin" on Progress.
- Approved by: [x] Harshini [x] Niwin (Nov 28)

## 2026-11-28: extras.marks: every counted blemish and dark spot, placed on its photo (proposed by Harshini)
- Why: `candidates` stop at `max_candidates` (40) and the front photo takes them first, so the spot diary followed about a third of the marks the counts are made of, and mostly the front's (a check-in with 53 blemishes and 57 dark spots had 40 candidates, 34 of them blemishes).
- Change (no schema change: `metrics[].extras` is an open object, like `by_zone`): on `face_full` results (engine 0.4.3+), `blemishes.extras.marks` and `pigment_spots.extras.marks` list every mark the session counts, each `{view, frame_index, x, y, r, zone}` in photo pixels of that view's reference photo (the photo `views[]` / the top-level preview show). `len(blemishes.extras.marks)` equals the reference photo's blemish count and the marks per zone equal `by_zone` (checked on a real 3-view week: 53 and 57, zone for zone). `candidates` are unchanged (crops and Gemini labels). Also `blemishes.extras.face_points`: per view `{view, frame_index, points}`, the photo's 468 face-mesh landmarks at photo pixels (same index = same point of the face in every photo), so the app can carry a place from one check-in's photo to the same place on another's.
- Impact: engine adds the lists (about 15 KB a session); api reads them for the spot diary; older results have none (the api falls back to candidates).
- Approved by: [x] Harshini [ ] Niwin

## 2026-10-13: Aligned preview image in AnalysisResult (proposed by Niwin)
- Why: browsers cannot render DNG. The Report overlay toggle, the before/after slider and the timeline compare all need a viewable image in the same pixel frame as `overlays[]` and `rois[]`.
- Change: add optional top-level `preview` to `AnalysisResult`: `{"uri": "gs://.../results/{uid}/{session}/preview.jpg", "width": int, "height": int}`. sRGB JPEG of the aligned reference frame, long edge <= 1600 px; `rois`/`candidates.bbox`/overlay PNGs scale by `preview.width / image_size.width`. Null when no frame passed decoding.
- Impact: engine writes one extra JPEG per request (cheap); api turns the gs:// URI into a signed GET URL in `SessionView`; web draws overlays on it. Schema: one new optional object; `schema_version` 1.1.
- Approved by: [ ] Harshini [x] Niwin

### What this is about, in plain words (for Harshini)
Browsers can only display JPEG and PNG, never a DNG. Your engine already decodes and aligns the frames to compute the metrics, so the web app needs one small JPEG of that aligned reference frame to draw the overlays on, to show before/after, and to cross-fade between sessions. Without it, the Report has numbers but no picture. The cheapest way (1b below) is a file written by convention next to the overlays you already write: no schema change, about 15 lines, and it also applies to the CLI output so the seeded demo gets previews too. Paste-ready instructions for Claude Code are in `prompts/harshini-preview-jpg.md`.

### 1b. Same need, zero schema change (fallback if 1 is not agreed in time)
- Change: by convention the engine also writes `{output_prefix}preview.jpg`: an sRGB JPEG of the aligned reference frame at exactly `image_size` (or at an integer downscale; the api reads the JPEG's own dimensions and scales `rois`, `candidates[].bbox` and overlay PNGs by `preview_width / image_size.width`). No new field; `schema_version` stays 1.0. The CLI writes the same file into `--out`.
- Engine effort: about 15 lines (convert the aligned reference frame to sRGB, `cv2.imwrite`, upload). Needed for the Report overlay toggle, the before/after slider and the timeline compare; without it browsers have nothing to draw on because they cannot render DNG.
- api behaviour: if the file is missing, the Report shows metrics without the photo stage and says "Preview not available for this session".
- Approved by: [ ] Harshini [x] Niwin

## 2026-10-13: Forearm square localization for API requests (proposed by Niwin)
- Why: the CLI takes `--roi x,y,w,h`, but `AnalyzeRequest` has no way to say where the taped forearm square is. For the hackathon the DHA series will be run through the CLI and seeded into the demo account, so this is not blocking M3. It matters only if a judge or user uploads forearm photos through the app.
- Change (minimal): add optional `options.roi: [x, y, w, h]` (pixel coords of the first frame). If absent for a forearm site, the engine either detects the tape corners or returns `quality.passed=false` with a new reason `roi_not_found`.
- Impact: engine reads one optional field; api passes it through when the web provides a tap-to-select rectangle (M4 stretch); schema: one optional array + one enum value.
- Approved by: [ ] Harshini [x] Niwin

## 2026-10-13: Convention for grey-card (semi-calibrated) sessions (proposed by Niwin)
- Why: the color checker may arrive after the DHA baseline. `capture_mode` only has `calibrated_raw` and `uncalibrated`. The UI needs to say "partially calibrated" honestly without a schema change.
- Change (no schema change): engine adds the exact warning string `semi_calibrated: white-balance-only correction (grey card)` to `warnings[]` and sets `quality.card_detected=false`, `card_delta_e_mean=null`. The api stores a `calibration: "semi"` flag on the session and the web shows a "Grey-card calibrated" chip next to "Measured".
- Approved by: [ ] Harshini [x] Niwin

## 2026-10-13: /healthz is unreachable on Cloud Run URLs (observation, proposed by Niwin)
- Why: on both deployed services, `GET /healthz` is answered by Google's frontend with an HTML 404 before the request reaches the container; every other path works. Verified with and without identity tokens.
- Change: none to the schemas. The api exposes its health at `/v1/health`. For the engine, the api never calls `/healthz`; if you want a reachable health route, add `GET /v1/health` with the same body and keep `/healthz` for local use.
- Approved by: [ ] Harshini [x] Niwin

## 2026-10-13: api-only additions to `SessionView.session` (note, no engine impact)
- What: `SessionView.session` carries `preview` (signed GET URL of `{output_prefix}preview.jpg` when the engine wrote one, else null), `overlay_urls` (signed), `hours_since_baseline`, `note`, `deviation`, `error`, `explanation_source` (`template` | `gemini`). New api routes: `PATCH /v1/sessions/{id}`, `POST /v1/sessions/{id}/upload-urls`, `GET /v1/sessions?site=`, `DELETE /v1/me` (all listed in DESIGN.md section 8 as api work with no contract change).
- Impact on the engine: none. The api reads `preview.jpg` only if it exists, so it works with or without proposal 1b.
- Approved by: n/a (api and web are both Niwin's)

## 2026-10-13: Baseline rule and placeholder handling in the api (note for Harshini, no schema change)
- Baseline (CONTRACT.md section 3 says "auto: first passing 5-frame calibrated session"): now the first *measured* session with passing quality, per site **and** capture mode, any frame count. Firestore: `baselines/{site}` for calibrated (as in section 4), `baselines/{site}__uncalibrated` for quick selfies. Niwin asked for this after testing: one-photo sessions never became a baseline, so nothing was ever compared. With a one-photo baseline the engine already does the right thing (delta, verdict stays `no_baseline` because `mdc95` is null) and the web says "No noise band yet".
- Placeholders: results with `engine_version` ending `-placeholder` (or a `placeholder:` warning) are stored with `measured: false` and never returned as numbers or used as a baseline.
- Asks for the engine (Harshini):
  1. The face/macro placeholder returns the fixture unchanged, including `frames_used: 5` and baked-in deltas and `real_change` verdicts even when no baseline was sent. The api now ignores it, but returning `metrics: []`, `frames_used` = frames received and `quality.passed: false` with a warning would be safer for any other caller.
  2. A RAW photo with no colour card and no white paper still gets `confidence: "measured"` and `quality.passed: true` (seen on Oct 13 with a plain iPhone DNG; warnings say colours were not corrected). Suggest `indicative`, or a quality reason, when no colour reference is found.
- Follow-up (same day, api/web only): the first session of a site asks for 5 photos (repositioned, same pose) so most baselines get a noise band; the baseline never switches automatically; when the engine starts measuring face/macro, `api/scripts/remeasure.py --apply` re-runs saved sessions oldest first so each person's earliest one becomes the baseline. Nothing changes in the engine.
- Spot labels (Oct 14, api/web only): the api reads `crop_uri` and `context_crop_uri` for each candidate (JPEG, any size; about 120 px tight and 3x context works well). Until the face pipeline writes them, candidates are simply not labelled.
- More asks for the engine (Oct 14, from testing the live judge flow; the web now works around them):
  3. With one photo and no white paper, warnings say both "colours corrected with the white paper only" and "no white reference found in some photos": please emit one or the other per session.
  4. On a forearm photo with no pen dots, the square detector locked onto arm hair and measured that patch without a warning (ITA came out -55 on the DNG vs +71 on the JPEG of the same frame). Please require four dots in a plausible 4 cm geometry, or fail with "pen-dot square not found".
- Approved by: [ ] Harshini [x] Niwin

## 2026-10-14: Face-map features on face candidates (note, no schema change; engine 0.3.1)
- What: face candidates' `features` gain `face_x_mm`, `face_y_mm`, `zone` (1-based code into `engine/app/config.py FACE_ZONES`) and `diameter_mm` (docs/METRICS.md "Face map"). `features` already allows any numeric keys, so the schema is unchanged; old results simply lack them.
- Why: the api follows each mark across sessions (spot diary: new, still there, fading, gone; new marks per zone). Matching needs a position that does not depend on head pose; photo pixels do.
- Impact: engine adds `app/facemap.py` and three lines in `_candidates`; the api reads the keys when present and re-runs old sessions with `scripts/remeasure.py --all --apply` to fill them.
- Approved by: [ ] Harshini [x] Niwin
- api/web (Niwin, no engine impact): `GET /v1/spots` returns the spot diary (`SpotDiary` in `web/src/lib/api.ts`).

## 2026-10-15: Routine use log (api/web only, no engine impact)
- What: the person can tick a routine product as used on a day (AM or PM), for Home's "routine today". `PUT` / `DELETE /v1/routine/log/{YYYY-MM-DD}/{entry_id}/{am|pm}` (idempotent, answers that day's ticks), `GET /v1/routine/log?from=&to=` (default last 14 days, at most 92). The day is the person's own calendar day (one day either side of UTC); ticks can be added up to 30 days back, only for a slot the product is in and only between its start and stop dates; unticking is always allowed (a mistaken tick stays removable after the product changes). Removing a product removes its ticks. `GET /v1/routine?today=YYYY-MM-DD` entries gain `recent_use: {days_used, of_days}` over the last 2 weeks, counted from the person's first tick (never "0 of 21 days" for days before ticking existed), null when nothing was ticked. The advisor gets `recent_use` per product and is told a barely used product has not had a fair test.
- Firestore: `users/{uid}/routine_log/{YYYY-MM-DD}` = `{date, used: {entry_id: [slots]}, updated_at}`; deleted with the person (delete my data).
- Web: `RoutineLogDay`, `api.routineLog()`, `api.setRoutineUse()`, `localDay()`; `api.routine()` sends the person's own day. No UI yet (the Home redesign uses it; demo mode will need a mock log).
- Approved by: n/a (api and web are both Niwin's)

## 2026-10-15: Redness overlay PNG and per-photo quality regions (proposed by Niwin; engine 0.3.4)
- Why: the Report's photo toggle (Spots / Redness / None) needs a redness map; the design's "Redness" layer had no backend (`overlays` was always `[]`). The retake hint can only say "too bright" today; with a region it can say "light is too bright on your forehead" or "your hand covers your right cheek".
- Change 1, no schema change: `overlays` (already in the contract) gets `{"metric_id": "redness", "uri": "{output_prefix}overlays/redness.png"}` for `face_full` and `cheek_macro` when `options.compute_overlays` is true (default) and `output_prefix` is set. RGBA PNG at exactly the pixel size and orientation of `preview.jpg` (same reference photo, same whole-factor shrink). Built from the same a* (CIELAB, colours as captured) and the same skin mask as the redness metric (face: cheeks + nose ROIs after hair / beard cuts; cheek close-up: its skin), averaged onto the preview grid, smoothed by 1 mm within the skin, and drawn relative to this photo's own skin median: transparent outside that skin and at or below the median, then a rose-to-deep-red ramp (interpolated in CIELAB) whose opacity rises to 0.7 at the skin's 98th percentile, never over less than 4 a* units (an even face's grain stays faint). Cosmetic and descriptive; it moves no number. Thresholds in `engine/app/config.py` (`OVERLAY_*`), code in `engine/app/overlay.py`. Cost: about 50-100 ms on a 12 MP selfie.
- Change 2, additive optional field: `quality.per_frame[].regions: [{reason, region}]`, `region` ∈ `forehead | left_cheek | right_cheek | nose | chin | under_eyes | whole` (new `$defs/quality_region`; `reason` reuses `$defs/reason`). Each entry explains one of the photo's `reasons` (overexposed / underexposed by the region's own clipped / crushed pixels, blurry by the region's sharpness against the face threshold and 0.4x the median region, occlusion by a hand over 25% of the region); `whole` when every region fails it or none stands out. Never changes pass / fail. Face sites only; present (possibly empty) on each measured face photo. `schema_version` stays 1.0 (old results without it still validate).
- Version: engine 0.3.4. No metric number changes, so 0.3.x baselines stay comparable (the api's `guard_engine_version` compares major.minor).
- Impact: engine: `app/overlay.py`, `quality.region_reasons`, `io.save_png` / `io.preview_size`, `main.py` passes `options.compute_overlays`. api: copy `schemas/analysis_result.schema.json` to `api/app/contract/` (done in the same branch; the api validates engine responses against its copy, so the copy must ship before or with engine 0.3.4); `views.py` already signs `overlays[].uri` into `overlay_urls.redness`. web: draw `overlay_urls.redness` over the preview with the same box (no scaling maths); optional: word retake hints from `regions`.
- Approved by: [ ] Harshini [x] Niwin

## 2026-10-16: Campaign reach in people, and ending a campaign early (api/web only, no engine impact)
- What: `Campaign.stats.reach` = unique people shown the card at least once (each person once, ever); `impressions` stays (once per person per day). The person's first counted impression marks `seen: true, seen_day` on their hashed membership doc (joined then if they had no membership yet), so reach never stores a uid. `PATCH /v1/retailer/campaigns/{id}` also takes `{status: "ended"}`: the campaign stops at once and for good (`ends_at` moves to now, `ended_early: true`; any later change answers 409 `ended`), its stats and holdout comparison cover exactly the days it ran, and it no longer counts against the cap of 3 running.
- Web: Campaigns shows Reach (people) by default with Impressions as an optional column; the header says "N people reached" (each campaign's people summed); the row menu and the campaign panel offer "End campaign…" with an in-page confirm; an ended-early campaign reads "ended early after 1 day of 14". Older api builds without `reach` fall back to impressions.
- Existing campaigns: impressions before this change carry no `seen` mark, so their reach starts counting from now.
- Approved by: n/a (api and web are both Niwin's)

## 2026-10-17: How a product feels, self-reported (proposed by Niwin; api/web only)
- Why: people judge a product by look and feel weeks before photos can show a change, and that is when they keep or drop it. Brands want consumer perception next to measured change, and the advisor can tailor advice to it.
- Change: `PUT /v1/routine/{id}/feel`; `feel` / `feel_history` on routine entries (Firestore and responses); `routine_flat` gains `feel`, `feel_week`, `feel_tags`; Proof product rows gain `felt`, `felt_n`; the product view gains `feel`; brief card `feel_gap`. Self-reported answers never change a tier, the evidence pack, campaign eligibility or a measurement. Rows in `docs/CONTRACT.md`.
- Impact: engine none; schemas none; api and web only.
- Approved by: n/a (api and web, both Niwin's)

## 2026-10-18: AI in Willow Proof (proposed by Niwin; api/web only)
- Why: Proof showed what works; brands still had to work out what to do about it. Gemini now drafts claims a brand can use (each citing its measured evidence, checked) and picks the next steps for a product from the facts on its page.
- Change: `GET /v1/retailer/products/{id}/actions`, `POST /v1/retailer/products/{id}/claims` (rows in `docs/CONTRACT.md`); Ask's Gemini input gains `perception` (no response change). New daily cap `proof_claims` 30 / 1500.
- Impact: engine none; schemas none; api and web only.
- Approved by: n/a (api and web, both Niwin's)

## 2026-10-18: Close-ups of one place (proposed by Harshini; #92-#94)
- What: new sites `left_cheek_macro`, `right_cheek_macro`, `forehead_macro`, `chin_macro` (left and right are the person's own, as in face_full) in `schemas/analyze_request.schema.json`, `schemas/analysis_result.schema.json` and the api's copies. The engine cuts each place from the face landmarks when a face is in view (one cheek only when it faces the camera, the forehead above the brows, the chin below the lower lip), else skin by colour as before; each returns the cheek close-up's metrics. `cheek_macro` and `nose_macro` are unchanged. The api accepts the sites, refuses `calibrated_raw` for `face_full`, and gives each place its retake hint; the web check-in offers the places.
- Version: engine stays 0.4.0 (no existing number changes; new sites start their own baselines).
- Impact: engine, schemas, api, web.
- Approved by: [x] Harshini [x] Niwin (Oct 18)

## 2026-10-19: Longer engine timeout (proposed by Niwin; api/infra only)
- Why: cheek close-ups take over 120 s on the engine (2 CPU), so Cloud Run cut them off and every cheek check-in ended "did not finish".
- Change: the api waits up to 280 s for `/v1/analyze` (was 120 s); the engine's Cloud Run request timeout is 300 s (was 120 s). No request or response change.
- Impact: engine code none; schemas none; api and infra only.
- Approved by: n/a (api and infra, both Niwin's)

## 2026-11-27: Readings by area (proposed by Harshini; engine, then api/web)
- Why: a face reading is one number for the whole face, so a check-in could not say where it moved (the left cheek calmer, the chin with more blemishes). The metric detail needs that to be useful.
- What: on `face_full` results, `metrics[].extras.by_zone` for `redness`, `tone_evenness`, `blemishes`, `pigment_spots` and `dark_circles`: `{zone: {value, within_session_sd, mdc95, n}}`. Zones are the face map's (`forehead`, `nose`, `right_cheek`, `left_cheek`, `around_mouth`, `chin`, `right_jaw`, `left_jaw`; `right_under_eye` / `left_under_eye` for dark circles), each measured on the photos that show at least `ZONE_MIN_MM2` of its skin, with its own photo-to-photo SD (the metric's `MIN_SD` floor) and noise band. Blemishes and dark spots per zone come from the same confirmed marks as the totals (cheek photos own the cheeks and jaws). Skin tone, shine, glow and lines are not split (lines already report zones in its extras). Definitions in `docs/METRICS.md` "Readings by area".
- Areas are the app's drawn "Areas" outlines: each counts only the face skin inside its outline, and the nose zone now includes its bridge up to the forehead (it was split between the cheeks and drawn in no outline). Candidate `features.zone` follows the same nose zone.
- Schema: none (`extras` is a free object). Whole-face values, bands and verdicts are unchanged for front-only sessions (checked: identical totals on a real session). In a front + cheek-photo session, marks on the nose bridge and under-brow eyelids are now counted on the front photo instead of a cheek photo, which can move those sessions' blemish and dark-spot totals slightly.
- Version: engine 0.4.1 (additive). A result without `by_zone` (older engine) simply has no areas; re-measuring a session adds them.
- Impact: engine; api reads `by_zone` to compare each zone with the same zone of the baseline session (metric story); web shows it.
- Approved by: [x] Harshini [x] Niwin (Nov 28; added to CONTRACT.md §2.5)

## 2026-11-27: Metric story by area, spots and product timing (proposed by Harshini; api/web)
- What: `GET /v1/sessions/{id}/story/{metric_id}` adds `areas` (per face area: value, baseline value, change, its own normal range, verdict, way), `spots` (per area: new this time, still there, fading, not seen this time, faded so far, typical days visible) and `products[].since_start` (weeks, check-ins, status). Existing fields unchanged. Needs engine 0.4.1 `extras.by_zone` for areas; older results simply have none. Details in `docs/GEMINI_SPEC.md` section 7.
- Impact: engine none beyond 0.4.1; schemas none; api and web.
- Approved by: [x] Harshini [x] Niwin (Nov 28)

## 2026-11-29: Campaign that tests a Discover finding (api/web, additive)
- Why: close Proof's loop: Gemini finds a segment effect on 30%, code confirms it on the held-out 70%, a campaign with a randomised holdout measures it causally.
- What: `POST /v1/retailer/campaigns` takes optional `finding: {cell, cohort?, range?}` (a confirmed "more change" Discover cell under that filter). The api looks the finding up again (`campaigns.discover_finding`) and refuses (422 `not_eligible`) a finding that is no longer confirmed, a product outside it (its product, or one of a category's or trait's products), a segment no audience field expresses (region, skin-tone band, routine size) or an audience wider than the segment (`skin_types == [value]` or `goals == [value]`). `Campaign` gains `source: {kind: 'discover', cell, direction, dim, value, segment, diff, lo, hi, p_adj, n_in, n_rest, cohort, range, citation} | null` (the card's numbers, never the client's). `GET /v1/retailer/discover` cards gain `citation` and `subject.product_ids` (a brand seat: its own products only).
- Schema: none (Firestore campaign doc gains optional `source`). Older campaigns and bodies without `finding` are unchanged (`source: null`).
- Approved by: [ ] Niwin (then add to CONTRACT.md §campaigns)

## 2026-11-29: Review a routine product against the reason it is used (proposed by Harshini; api/web only)
- Why: the quick check asked "how's X after N weeks?" every two weeks with no reason and nothing to look at. A person needs to say what a product is for, see what was measured since they started (with what they noted), and decide.
- What: routine entries gain `aims` (0-2 catalog concern ids; `POST` and `PATCH /v1/routine` take it), `aim_answers[] {aim, level 1-3, week, at}` (only for a goal no reading covers: `dryness_barrier`) and `review {decision: keep|longer|swap|stop, verdict, week, at} | null`. New `PUT /v1/routine/{id}/review` `{levels?, verdict?, decision?}`; `verdict` is saved as the entry's `feel` (tags kept). Self-reported: never part of a measurement, a Proof tier or campaign eligibility.
- Web: the routine's quick check asks for the reason (a week in), then at one early look and at the product's full trial window (its active's evidence clock, else 4 and 8 weeks; dryness only 2 and 4), again 4 weeks after "Give it longer", instead of every 14 days. Basics can be reviewed by how the skin feels; cleansers and sunscreens are never asked for a reason.
- Impact: engine none; schemas none; api and web (older entries have `aims: []`). Brands get fewer "how it feels" answers because they are asked less often.
- Approved by: [ ] Harshini [ ] Niwin (then add to CONTRACT.md)

## 2026-11-30: Routine warnings only for products used together (proposed by Harshini; api/web only)
- Why: a routine product's use days were never asked, so every product read as daily and was flagged as clashing, even when the person alternates them.
- What: `POST /v1/routine/check` conflicts that depend on timing gain `together: slot|day` (profile cautions have none), and the answer gains `kept_apart[]` (timing findings the stored schedules rule out). The several-exfoliants rule now applies only when two share a day or together they leave no day without one (it applied to any two). A schedule the person picks as every day is stored as `{kind: "daily", anchor}`; `null` still means every day to the api, and the web reads it as "not said". The routine fix "every day" stores the daily object too. Proactive "fix this clash" only names products whose days are said.
- Web: adding a product requires "How often do you use it?" and, except for cleansers and sunscreens, what it is used for (the api still accepts an entry without `aims`). A timing warning shows as "Check this" only when the said days or the last 14 days of ticks put the products together; otherwise the row asks "Add your days". "Check this" opens the days, ticks, weeks used, own feel answers and redness since, with the days editable.
- Impact: engine none; schemas none (additive fields); api and web. The simulated cohort is unchanged (its entries have no schedule).
- Approved by: [ ] Harshini [ ] Niwin (then add to CONTRACT.md)
