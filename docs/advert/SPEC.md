# Weft Launch Advert Specification

```text
GOAL:    A developer landing on GitHub immediately understands why uncoordinated coding agents collide and sees Weft's real Mission Control resolve overlap, verify checks, and merge safely — prompting them to try weft.
OUTPUT:  HyperFrames, 1920 x 1080, 30 fps (plus GitHub README inline 960x540 @ 15fps two-pass palette GIF).
TIME:    24.0 s x 30 fps = 720 frames (no audio — muted inline README hero; cuts driven by action & visual pacing).
LOOK:    ground #0d1117 solid canvas (inset shifts to #010409 on end card), card surface #161b22, border #30363d (2px at 1080p);
         ink #e6edf3 primary, #8b949e muted; accents rationed: #1f6feb/#4493f8 cobalt primary/mark, #3fb950 pass, #d29922 overlap, #f85149 stop;
         display face Inter 700/900 at 64-104px (-0.03em tracking), body Inter 400/600 >= 28px, mono JetBrains Mono 400/700 >= 24px;
         medium: dark Mission Control workstation chrome with real Playwright screenshots + enlarged 1.6x callout cards, contact shadow 0 28px 64px rgba(1,4,9,0.72), zero backdrop blur glass slop.
OBJECTS: dual parallel agent edit lanes (Claude Code + Codex) touching src/auth/session.ts, real captured Weft UI screens (Stream, Conflicts, Validation, Changes Split Diff, Merge & Health), geometric Weft W mark (#1f6feb rounded tile + white monospace W), SVG cursor pointer (96px = 5% height).
MOTION:  arrive Expo/Power4 out (duration 0.18-0.5s), camera & full-frame pans Power2 inOut (0.45-0.65s), exits Power3 in (0.2-0.3s, 45% shorter than entrances), overlaps at 35% completion; zero drifting headlines once landed.
SHOTS:
  01-collision     frames 000-135 (0.0-4.5s)  Two agent tracks edit verifySessionToken() simultaneously -> #d29922/#f85149 overlap seam -> HTTP 422 evidence_required lock -> vertical #1f6feb seam wipe into Scene 2.
  02-control-plane frames 135-285 (4.5-9.5s)  #1f6feb seam opens Mission Control shell; real Stream+Inspector screenshot (ui-stream.png) lands at 1560px wide, pans smoothly into grouped Claude/Codex stream + Comments; 0.73ms p50 badge holds.
  03-conflicts     frames 285-435 (9.5-14.5s) Horizontal whip-cut brings Conflicts screenshot (ui-conflicts.png); enlarged File Overlap + verifySessionToken symbol warning panel elevates 1.65x while "Catch conflicts before merge" holds still.
  04-verify-diff   frames 435-585 (14.5-19.5s) Circular iris reveal from top bar into Validation (ui-validation.png -> 2/2 passed) -> split wipe across Split Diff (ui-changes.png) & Merge Health (ui-merge-health.png).
  05-payoff-end    frames 585-720 (19.5-24.0s) Ground floods #010409; SVG cursor moves in and clicks the geometric Weft W emblem (apps/ui favicon shape), cobalt fill expands cleanly, WEFT wordmark + CLI CTA (`weft start`) wipe in and hold rock-steady for 2.4s.
BANNED:  black empty void with tiny cards, glowing orbs/neon particles, purple mesh gradients, tilted 3D screenshots, cream paper serif clichés, numbered "01/02" decoration badges, corner-docked logo, infinite bounce/floating idle loops, generic fade-up on every beat, unverified benchmark claims.
QA:      Verify frames at 0.0s (frame 0 thumbnail), 1.8s (collision + title), 3.6s (422 lock), 5.2s (seam reveal), 7.5s (stream punch-in), 12.0s (conflicts + 1.65x panel), 16.0s (validation -> diff wipe), 20.4s (cursor click), 22.8s (end card hold); run check --json, snapshot --review, plus full phone width 360px legibility inspection.
```
