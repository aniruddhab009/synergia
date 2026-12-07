# Design exploration: three art directions (7 Dec 2026)

Design reference, not product code. Three static 1440 × 900 frames of the mission view at the Allocation stage of
the `uc2_ex2_success` run, built as plain pages outside the app:

- `a-studio.html`: A, "Studio" (dark, sculptural grey robots, projected floor grid);
- `b-blueprint.html`: B, "Blueprint" (light, top-down metric drawing, left pipeline column);
- `c-linked.html`: **C, "Linked", chosen unanimously by the owner and team.** It is the reference for the build.
- `index.html` shows the three side by side, each with its idea and caveats. `shots/` holds headless screenshots.

C takes URL options: `?w=1440&h=900` (default) or `?w=1280&h=800`, and `?mode=explain` (default) or `?mode=expert`.

**View:** serve this folder (for example `python3 -m http.server 8790`) and open `http://localhost:8790/`. A
`file://` page in some previewers renders without its scripts.

**Assets:** `base.css` copies the tokens from `web/src/styles/app.css` as they were on 7 Dec (R5 was then still
blue). `data.js` is the inspector fixture; `pose-1042.js` and `stage-dark-1042.jpg` are the scene at 10.42 s,
posed from `frames.bin.gz` by `pose_render.py`. `scripts/make_inspector_mock.py` now does this for the app.
`palette.py` is the R5 hue sweep; it compares hues at its own clamped chroma, so its ΔE values differ slightly from
the shipped tokens (see `web/src/design/tokens.test.ts` for the values on the tokens). IBM Plex is under the SIL
Open Font License (`assets/fonts/OFL-plex.txt`).

**Where the build departs from `c-linked.html`** (`web/src/dev/mission/`, in `/dev/gallery`):

- Step 3 wording. The frame says "The evaluator reports at 18.58 s. Press → to jump to the next event." The next
  event after 10.42 s is t2's done event at 13.36 s, and 18.58 s is t1's done event, not the evaluator's verdict.
  The build says "R2 finishes t1 at 18.58 s, and the evaluator then checks box b on station 2", followed by a
  "Jump to 18.58 s" button (plan §7.6). In Expert mode the row reads "Outcome event: t1 done … #66".
- Step 1 says "the chosen plan", not "R2's plan": 97.2 J is the whole round assignment (t1 R2 + t2 R3).
- Message counts per recorded instant appear as quiet ticks on the timeline axis, with the counts in the
  tooltip and accessible name (plan §5.4 asks for counts; the frame showed only the total).
- In the light theme, the labels of quiet timeline spans use `ink-muted`: `ink-faint` on the light tint measured
  4.4:1.
