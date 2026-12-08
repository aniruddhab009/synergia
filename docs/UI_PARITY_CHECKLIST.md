# Parity checklist: the web interface against the Streamlit dashboard

UI revamp plan v2.1, Phase 5. Each item of the plan's checklist (§13, Phase 5), what the 0.5 dashboard did, where the web interface does it, and the test that holds it. "Verified" means an automated test covers it on the committed fixtures; "manual" means it was checked by hand and has no automated test. Live missions are tested on a scripted session (`web/e2e/liveMock.ts`) and, for the server side, on a real MuJoCo session in `tests/test_api_live.py`.

| Item | Streamlit (0.5) | Web interface (0.6) | Evidence |
|---|---|---|---|
| Workspace pick | Type of place, then a workspace, with a map preview | `/mission` set-up: category chips, workspace cards with a plan preview, the chosen one drawn large | Verified: `web/e2e/mission.spec.ts` (set-up tests), `web/e2e/screens.spec.ts` (set-up baseline) |
| Workspace import | YAML upload, checked before use | "Import a workspace file…": checked field by field, then arranged and started like any workspace; kept in the session's list after a reload | Verified: `mission.spec.ts` ("an imported file is checked field by field…"; "import kept after reload") |
| Object add, move, remove | Objects tab: add from the library onto a free place, remove | On the plan: select an object, then a free place; add from the library; remove; "the saved layout" restores the workspace's own | Verified: `mission.spec.ts` (move on the plan; add and remove) |
| Team choice | Five cards, 0–3 of each, at most 6; unmovable objects flagged | The same five profiles with role, arm, payload and gripper; 0–3 each, at most 6; who can move each object follows the team | Verified: `mission.spec.ts` (team edited; who can move each object) |
| Ready-made tasks | A dropdown of ⭐ workspace and ✨ generated tasks that fills the box | Chips under the instruction (★ workspace, ✦ generated) that fill the box to edit | Verified: `web/e2e/live.spec.ts` ("a ready-made instruction fills the box…"). Deviation: chips instead of a dropdown |
| Free text | One box | One box; Enter sends, Shift+Enter a new line | Verified: `web/e2e/flows.spec.ts` flow 1 |
| Provider choice | A provider dropdown | "Read by": the keyword parser (offline) or any provider in `configs/llm.yaml`; one without a key is shown but disabled, with where the key goes | Verified: `live.spec.ts` ("…the reader is chosen beside it…") |
| Confirmation | A partly understood instruction asks before running | The card shows what will be done exactly and what was left out; "Run the understood part" reruns exactly that mission (by run ID), "Edit instruction" puts the text back | Verified: `flows.spec.ts` flow 2; server side `tests/test_api_live.py` |
| All eight stages | Eight steps with a step bar | The pipeline bar (set-up to check) over the mission view; seven stage views (plan, goal, tasks, messages, bids, robots, check); keys 1–8 seek to each stage's first record | Verified: `web/e2e/replay.spec.ts`, `web/e2e/gallery.spec.ts`, `screens.spec.ts` |
| Mission history | Earlier missions of the session, reopened in the same view | The instruction panel lists the session's missions with their outcome; each opens as a recorded run | Verified: `live.spec.ts`, `flows.spec.ts` flow 1 (the finished mission listed) |
| Past runs | Saved reports from past runs | `/runs`, the runs drawer and ⌘K: every recorded run, replayable to the instant | Verified: `replay.spec.ts`, `web/e2e/palette.spec.ts` |
| Stage pause | "Pause after each decision" before starting | The same choice at set-up, and changeable mid-session from the Pacing chip | Verified: `live.spec.ts` (pacing). Deviation: the choices are None, 1, 2 and 4 s |
| Speed | Simulation speed | The same, at set-up and from the Pacing chip; also stopping the session, after a confirmation | Verified: `live.spec.ts` (pacing; stop) |
| Ledger | The ledger chain on the check step | Check view: each block with its signers and hash link; the inspector says every robot holds an identical copy | Verified: `web/e2e/verify.spec.ts`, `web/e2e/parity.spec.ts` |
| Messages | The signed messages | Messages view: every message by round and type, with the record it came from; "How the robots talk and decide" | Verified: `replay.spec.ts`, `parity.spec.ts` |
| Narration | The narration lines | Check view: the narration up to the playhead, never ahead of it, in a block that opens on demand | Verified: `parity.spec.ts` ("the narration is in the check view…") |
| What each robot is doing | Plain words per robot during execution | Robots view: "Now: lowering the gripper" while following a live mission; a recording keeps the tasks, not the steps | Verified: `web/src/live/live.test.ts`, `tests/test_api_live.py`. Deviation: live only |
| Bid arithmetic and the ranking | The cost arithmetic and every assignment ranked | Expert bids: each bid's drive and carry distances, the arithmetic for the lowest bid, every assignment ranked with the committed one marked; shown only once a round's bids are all in | Verified: `parity.spec.ts` |
| Task requirements | Capability checks | The inspector: weight, the payload needed with the safety factor, the grippers that fit | Verified: `parity.spec.ts` |
| Objects a mission could not use | Named, with why | Goal view, "Not available" | Verified: `parity.spec.ts` |

## Owner-only gates (not done here)

- **The fresh-Windows gate** (plan §12): on a Windows laptop that never had Synergia, unzip the offline release from CI, install the Python packages once, run `synergia ui --replay-only`, open a demo run with the network off, then `synergia ui` and a live mission with the keyword parser and no API key.
- **The comprehension check** (plan §11.5): waived by the owner on 8 Dec 2026 (the owner and colleagues review instead); the protocol is in [COMPREHENSION_CHECK.md](COMPREHENSION_CHECK.md).
