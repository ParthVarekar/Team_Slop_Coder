# Review — Team SlopCoder Launch Advert (v3, Original)

## Creative Direction & Reference Separation

- **Original identity built for `Team SlopCoder`** (real CLI `$ weft start` shown on the end card so viewers can run the repository directly).
- Studied `WhatsApp Video 2026-11-24 at 12.55.16 PM.mp4` at 10–12 fps across 3D UI sweeps, camera arcs, and living code/data interactions, taking **only motion-design grammar** (`transformPerspective` 3D sweeps, I-beam selection bars, Bezier SVG path draws, numeric counters, click-driven causal camera cuts, and render-time velocity motion blur). Rejected and omitted all visual motifs from the reference (no dual-rim lens ring, no sunset-peach gradient, no lime arrow button, no `Showreel` clone).
- Built **Storyline A ("Stop shipping parallel slop")** across 7 acts (`32.0 s`, `1920×1080`, `30 fps`, Studio Alabaster `#F7F8FA` & Deep Graphite `#090C14` with Verified Emerald, Electric Indigo, and Signal Crimson). Storylines B and C remain saved in `STORYLINES.md`.

## Measured vs Visually Checked

- **`hyperframes check --json` (revision `af6ecf0a` + final Prettier pass):** `ok: true`, `0` lint errors/warnings (8 files), `0` runtime errors, `0` layout errors/warnings, `40/40` WCAG AA contrast checks passed, and `0` readability/dead-stretch warnings (`film_silent` only).
- **Dense motion & review sheets (`snapshot --review` + `snapshot --range`):** Inspected all 14 beat frames, 360 px phone sheet, 6 cut seams, and 8-frame dense motion strips across both the 3D oblique dashboard sweep (`9–12 s`) and AST Bezier path convergence (`19.3–21.0 s`). Fixed `03-live-stream-3d.html` entry fade contrast warnings, adjusted `01-slop-chaos` / `02-brand-turn` timing floors, rerouted `05-ast-overlap` SVG Bezier curves clearly outside node edges, and separated `06-verified-ship` Phase A exit from Phase B entrance (`t=25.9 s`).
- **Audio:** **measured as silent (`film_silent`), not heard.** Intentionally silent for muted README GIF autoplay and because HeyGen sign-in is not configured (`! npx hyperframes auth login` enables catalog music + UI SFX).

## Weakest Shot & Future Iteration

- **`06-verified-ship.html` (Phase B, `25.6–28.2 s`)**: the 3D fan of 5 Mission Control screenshots could hold 0.4 s longer or feature a direct cursor hover highlights over one of the live UI panes.

## Warnings Kept Intentionally

- `craft: film_silent` (`index.html`): intentional for muted README auto-play and unauthenticated HeyGen status.
