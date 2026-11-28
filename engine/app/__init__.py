__version__ = "0.5.0"  # bump on every change that can move a number: baselines record it
# 0.5.0: sclera brightness reference (app/sclera.py). A face check-in compared with a baseline,
# both with a readable white of the eye, reads skin tone (ITA) and glow in the baseline's
# brightness, and their between-room floor shrinks to config.SCLERA_LIGHT_FLOOR (the band is
# rebuilt from the baseline's within_session_sd, AnalyzeRequest baseline_reference). Without a
# readable sclera in either session nothing changes (room-light floor). New result field
# light_reference. Check-in values of tone_ita and glow move, so 0.4.x baselines are not
# compared: measure them again (the api's minor-version guard)
# also in 0.5.0 (no number moved): shine.extras.highlight_by_zone (each zone's share of shine
# skin that is highlight, same detector); timings_ms.uploads; exact speed-ups of the blob
# search and the lines / evenness Gaussians (same outputs, byte for byte, on the sample photos)
# 0.4.5: close-up colour readings (tone_ita, redness) get the between-room floor on their normal
# range (config.CLOSEUP_LIGHT_FLOOR): values unchanged, only those bands widen, so 0.4.x
# baselines still compare; a close-up baseline keeps its old band until it is measured again
# 0.4.4: extras.marks on blemishes and pigment_spots (every counted mark placed on its photo;
# candidates stop at max_candidates) and blemishes.extras.face_points (each view's face-mesh
# landmarks at photo pixels); no number moved, 0.4.x baselines compare
# 0.4.3: face colour and light readings get a between-room floor on their normal range
# (config.ROOM_LIGHT_FLOOR): their mdc95 can be wider, values do not move, so 0.4.x baselines still
# compare; a baseline measured before keeps its old band until it is measured again
# 0.4.2: side photos measure the chin and around-mouth skin they see more squarely than the front
# (SIDE_FACING_MARGIN): a front + side session's blemish and dark-spot totals can move a little.
# The shift is within the noise band, so 0.4.x baselines still compare (a deliberate exception)
# 0.4.1: extras.by_zone (readings by area); no whole-face number moved, 0.4.x baselines compare
# 0.4.0: side views (#67) keep shiny/marked skin, light hair stays hair, lip and nose-fold shadows
# are not marks: side-view numbers moved, so 0.3.x baselines are not compared (measure them again)
# 0.3.4: redness overlay PNG + quality.per_frame[].regions; no number moved, so a 0.3.x
# baseline stays comparable (the api compares major.minor only)
