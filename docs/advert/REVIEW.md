# Weft Launch Advert Review (`REVIEW.md`)

## Creative Calls & Storylines Not Built

- **Built (`Option A`):** Dual-agent conflict & unverified-done failure opening (`src/auth/session.ts` edited concurrently by `Claude Code` and `Codex`) -> cobalt seam wipe into real Weft **Mission Control** UI (`ui-stream.png`, `ui-conflicts.png`, `ui-validation.png`, `ui-changes.png`) -> tactile cursor click & `WEFT` wordmark end card.
- **Not built:** `Option B` (single task `weft repo add` continuous take) and `Option C` (metric-first kinetic typography) remain documented in `STORYLINES.md`.
- **Palette & Typography:** Strictly sourced from `apps/ui/src/index.css` (`#0d1117` canvas, `#161b22` surfaces, `#30363d` hairlines, `#e6edf3` ink, `#1f6feb`/`#4493f8` cobalt accent, `#3fb950` pass, `#d29922` overlap warn, `#f85149` conflict red) and `apps/ui/index.html` favicon mark (`W`), paired with bundled `Inter` and `JetBrains Mono` faces.

## Verification & Inspection

- **Measured (`hyperframes check --json`):**
  - `lint`: 0 errors, 0 warnings across 6 files
  - `runtime`: 0 errors, 0 warnings
  - `layout`: 0 errors, 0 warnings, 0 info findings across 9 full-range samples
  - `contrast`: 32 / 32 checked text contrast assertions passed
- **Visually inspected (`hyperframes snapshot --review`):**
  - Reviewed `review-beats.jpg` (10 beat frames across all 5 scenes), `review-phone.jpg` (360 px legibility check), and all 4 cut strips (`review-seam-01.jpg` through `review-seam-04.jpg`).
  - Iteration 1 caught blank seam frames at `9.5s`, `14.5s`, and `19.5s` plus a late Split Diff wipe (`16.9s`); tightened transition overlaps and timings so Iteration 2 verified zero empty frames at every seam and clear Validation -> Split Diff separation across `14.5s -> 19.5s`.
- **Not verified:** Audio playback (delivered intentionally silent; no external audio track mixed).

## Kept Craft Warnings & Rationale

- `film_silent` (`warning`): Kept intentionally — this video targets muted inline autoplay in `README.md` (`weft-hero.gif` + optional `weft-advert.mp4`), with no HeyGen authentication configured in the environment. Adding music/SFX later only requires dropping an `<audio id="bgm">` track into `index.html`.
- `#s3-focus-wrap` (`data-hold="true"`): Intentional reading hold (`~2.7s`) so viewers can read the enlarged `verifySessionToken()` L1/L2 AST symbol overlap callout before advancing to Validation.

## Weakest Shot & Future Iteration

- `02-control-plane.html` (`6.6s -> 9.4s`): Currently pans smoothly over `ui-stream.png`; with more time, reconstructing an interactive live-expanding grouped event row or live cursor hover inside the Inspector would add deeper micro-interaction detail inside the real UI chrome.
