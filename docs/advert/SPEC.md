# SPEC — Team SlopCoder Launch Advert (v3, Original)

GOAL: A developer watching sees chaotic parallel agents turn into disciplined engineering flow and
thinks "I need Team SlopCoder coordinating my coding agents", then runs `weft start`.

OUTPUT: HyperFrames, 1920 x 1080, 30 fps, `data-motion-blur="on"` (`shutter="180"`).

TIME: 32.0 s x 30 fps = 960 frames. Silent build for muted README GIF autoplay; no BPM grid.

LOOK (100% original identity; WCAG AA verified on all text surfaces):

- Light World (Studio Alabaster): ground `#F7F8FA`, card `#FFFFFF`, hairline `#E2E8F0`, ink `#090B10`
  (>18:1), muted `#475569` (~7.0:1).
- Dark World (Deep Graphite): ground `#090C14`, glass `#111624` (`rgba(17,22,36,0.82)`) + border
  `rgba(255,255,255,0.16)`, ink `#F8FAFC`, soft `#CBD5E1`.
- Accents:
  - Verified Emerald: `#047857` text on light (>5.4:1), `#10B981` fill / `#34D399` luminous dark ink.
  - Electric Indigo: `#4338CA` text on light (>7.1:1), `#4F46E5` mark/button fill, `#818CF8` dark accent.
  - Signal Crimson: `#E11D48` fill/text on light (>4.6:1), `#FB7185` on dark, `#FFE4E6` pill w/ `#9F1239`.
- Typography (bundled Google Fonts): `Outfit` 400/600/700, `Playfair Display` italic 500/600,
  `JetBrains Mono` 500/700. Every readable text element >= 28 px at 1080p.

OBJECTS: Original geometric woven `{ // }` indigo-emerald brand emblem, 3D oblique editor windows
w/ animated I-beam code selection & overwrite bar, 5-thread tangled-to-parallel Bezier SVG weave, 3D
oblique living dashboard w/ animated SVG latency sparkline + live counting telemetry, macro Sync
Decision Shield & lease TTL track, living SVG AST symbol overlap graph, animated progress-bar check
matrix (`0 -> 997`), 3D perspective fan of 5 real Mission Control screenshots (`assets/ui-*.png`),
dark CLI CTA pill (`$ weft start`).

MOTION:

- 3D camera sweeps via `transformPerspective: 1400–1500` (`rotateY`/`rotateX`/`scale`) with GSAP
  `expo.out` entrances (`0.4–0.6s`), `power2.inOut` sweeps, and `power3.in` causal dives/whips.
- Deterministic GSAP timelines (`window.__timelines[id]`); CSS `transform` never placed on GSAP
  targets; `.clip` wrappers never tween `display`/`visibility`/`autoAlpha`.

SHOTS:

| #   | Time      | Act / Hero Move                                                  | Read                                                     | Hand-off                                      |
| --- | --------- | ---------------------------------------------------------------- | -------------------------------------------------------- | --------------------------------------------- |
| 1   | 0.0–4.6   | Baseline snap -> 3D winged dual editors + I-beam sweep           | "Five agents. One repo. Zero coordination."              | Graphite center portal dive                   |
| 2   | 4.6–8.8   | 5 tangled Bezier threads align -> woven `{ // }` mark & name     | "Fast agents shouldn't ship faster slop. Team SlopCoder" | Alabaster expansion burst                     |
| 3   | 8.8–14.2  | 3D oblique dashboard sweeps flat, sparkline draws `0->0.62ms`    | "Every agent. One live stream."                          | Cursor clicks Antigravity row -> zoom-through |
| 4   | 14.2–18.8 | Live PreToolUse types into macro gate -> Shield snaps DENY       | "File reserved? Blocked before edit."                    | 3D backward pitch into Graphite               |
| 5   | 18.8–23.6 | 2 branch Bezier curves draw into center AST symbol clash         | "Catch symbol overlap before merge."                     | Emerald-alabaster center bloom                |
| 6   | 23.6–28.2 | Cursor clicks validate (`0->997`) -> 3D fan of 5 UI screens      | "Done means proven. Zero guesswork. Clean merges."       | Screens collapse into mark                    |
| 7   | 28.2–32.0 | Woven `{ // }` mark + Team SlopCoder + `$ weft start` hold 2.75s | "Team SlopCoder / $ weft start"                          | Hold (`data-hold="true"`)                     |

BANNED: Copying reference lens ring, sunset peach bands, lime arrow button, `Showreel` opener,
flat 2D slide transitions, card-over-card text occlusion, `< 28px` text, `#8A90A0` low contrast.

QA: t=0.0 (sharp frame 0), 2.8 (3D winged IDE clash), 6.8 (woven mark + Team SlopCoder), 11.4 (3D
dashboard mid-sweep + 0.62ms chart), 16.6 (macro DENY gate), 21.2 (AST Bezier clash), 25.0 (live
checks `997 passed`), 27.0 (3D 5-screen fan), 30.2 (end card + `$ weft start`).
