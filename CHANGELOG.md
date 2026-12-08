# Changelog

## 0.6.0: the web interface (8 Dec 2026)

**`synergia ui` now opens the web interface** (UI revamp plan v2.1, Phases 0 to 5) on http://127.0.0.1:8600, in your browser. `synergia ui --legacy` opens the Streamlit dashboard of 0.5, kept for this release. `synergia serve` is the same server without the browser. Install the `web` extra (`pip install -e ".[web]"`) and build the interface once (`pnpm --dir web build`), or use the offline release, which has it built. Planning, allocation, the agents, the ledger, bus delivery and physics are unchanged.

**Switch-over and release** (Phase 5).
- Parity with the dashboard: the live session's speed and pause after each decision can change mid-mission, and the session can be stopped, from the Pacing chip; each robot's current step ("lowering the gripper") is shown live; Expert bids show each bid's drive and carry distances, the energy arithmetic and every assignment the robots ranked; a task's facts (weight, the payload it needs, the grippers that fit); objects a mission could not use, with why; ready-made instructions' other phrasings; "Change set-up" starts from the session's own workspace and team, an imported one included; the inspector is resized from the keyboard or by dragging.
- The offline release: CI builds `synergia-0.6.0-offline.zip` on `main`, with the source, the built interface, the robot models with their licences, five demo runs and the interface's third-party licences. Nothing is fetched from the internet at run time. The server pins the MIME types the build needs, so Windows' registry cannot break the app's scripts.
- Tests: flows 1 (set-up → mission → check), 2 (confirmation) and 7 (reconnect and resync) on a scripted live session; axe on fifteen screens and overlays in both themes; fourteen screenshot baselines. Fixes from these passes: goal phrases cut by the top bar's ellipsis are plain text, not hidden buttons; the winning bid's "awarded" is in ink, which keeps 4.5:1 on every robot's tint; at projector size the playhead time is no longer cut, and a robot's tag steps below its marker instead of covering a place's label.

**Verification, figures, finding things, comparison** (Phase 4).
- The browser checks a run's stored bytes itself (signatures, hash chain, award re-derived), beside Python's verifier through `POST /api/verify`. An award can be forged in an in-memory copy, and both say where it fails.
- Report figures (E): the task graph, an allocation, the plan from above or a 3D still, at print size with a legibility check, as SVG, PDF or PNG. A light theme for bright rooms and printed figures.
- ⌘K / Ctrl+K opens every command and run; the runs drawer switches runs from the mission view. `--replay-only` serves runs without building a world.
- `/compare` puts two runs side by side after an admission check (the recording conditions, the task graph and the goal): controlled only when the one declared change is the only difference. `run.json` now records `evaluator_version`.

**Live missions** (Phase 3).
- `/ws` streams a session's records and poses; `/api/session` and `/api/missions` start a session and send instructions, with idempotency keys, a confirmation step for instructions understood only in part, and resync after a dropped connection.
- `/mission`: the set-up (workspace library, YAML import, objects moved, added and removed on the plan, the team), then the instruction panel and each mission followed live in the mission view.
- Projector mode (larger type, heavier lines) and message broadcast rings on the stage.

**The 3D stage** (Phase 2). The recorded scene, exported from MuJoCo to glTF, replayed from the stored poses with labels on opaque backings; the 2D plan remains when WebGL is off.

**Run recording** (UI revamp plan v2.1, Phase 0). These are file-format additions only. Planning, allocation, the agents, the ledger, bus delivery and physics are unchanged.
- `events.ndjson`: every stage, message, commit, event and narration line, with a dense `seq` and the mission time `t`, appended and flushed as it happens. A run interrupted mid-mission keeps every decision made up to that point.
- `frames.bin.gz` + `manifest.json`: the pose of every moving body at every control tick (50 Hz).
- `messages.jsonl` stores each message's exact signed bytes (`payload_hex`). `taskgraph.canonical.json` holds the exact bytes behind the task graph hash.
- `run.json` adds the shuffle seed, time limit, physics timestep and control period, the team, the scene, model and graph hashes, and the git revision. It also records whether the recording is complete. `complete: true` is written last, after everything else is on disk.
- `result.json` has a structured `cause`: `provider_failure`, `instruction_rejected`, `needs_confirmation`, `unplannable`, `no_eligible_robot`, `partly_unassignable`, `goal_not_met`, `success`, `internal_error` or `cancelled`. The status strings are unchanged. A mission stopped with the session is now written with status `CANCELLED`. One that crashes is written with status `ERROR`. Before, neither had a `result.json`.
- Test fixtures (`tests/fixtures/`) hold one real run for each outcome. They also hold tampered copies, three genuine v0.5.0 runs, and the exact signed or hashed bytes of each run, so the browser's verifier can be tested against the same bytes as Python's.
- Readers (`synergia.runs.read_events`, `read_frames`, `recording_info`) never raise on a damaged run. They return everything up to the last intact record. Runs written before this version are reported as `legacy`, never as interrupted.

**New interface, foundations** (UI revamp plan v2.1, Phase 0).
- `web/`: the React + TypeScript front end, with exact version pins and a committed lockfile (Node 26, pnpm 12). It holds the design tokens (plan §5.2) and the design gallery at `/dev/gallery`, with a static desktop mock of the mission view in direction C at the Allocation stage, filled with the `uc2_ex2` fixture run at a recorded moment. It has a MuJoCo still posed from the recording, the award inspector (Explain and Expert), a record peek and the timeline, in dark and light. Robot 5's colour is now reddish purple, which stays distinct from robot 2 under colour-vision deficiency.
- `synergia serve` starts the API on 127.0.0.1:8600 (`pip install -e ".[web]"`).
- The TypeScript API types are generated from the API's OpenAPI document. CI fails if either is out of date.

**Replay API** (UI revamp plan v2.1, Phase 1). Read-only.
- `GET /api/runs` lists the recorded runs, newest first. Each run shows its outcome and its recording state (complete, incomplete or legacy) separately, as the plan's §6.4 requires. An interrupted recording never claims an outcome. A legacy rejection names a cause only where its message proves one.
- `GET /api/runs/{id}` returns the run's view: the goal, the team, the tasks and their dependency graph (class-based DOT, styled by the browser), each allocation round, the task events and the evaluator's verdict. A round holds the bids with their record numbers, the robots' ranking, the runner-up, the deciding criterion, and the signed commit with every endorsement.
- `/events?since=`, `/verify`, `/manifest` and `/frames` serve the event log, a pass through the ledger verifier, and the recorded poses as stored. The event log can be read in pages and up to a torn last line.
- `synergia serve --runs <folder>` serves another folder of runs (default `runs/`). Run ids are checked, and nothing outside the folder is served.

**Replay in the browser** (UI revamp plan v2.1, Phase 1).
- `/runs` lists every recorded run with its outcome. `/runs/<id>` replays one in the mission view of direction C. The view has a top bar with the instruction's goal phrases linked to their tasks, the pipeline as a progress bar, a 2D plan view, the inspector, and the timeline.
- The 2D plan view draws places, objects and robots at their recorded poses, in metres, with a scale bar. The selected task's planned route is dashed, its observed path solid, and its carry distance measured ("1.50 m, carry"). Routes of tasks not yet allocated at the playhead are never drawn.
- The inspector answers three questions for the selected task: who got it and why (the deciding criterion against the runner-up), what the robots signed, and whether it reached the goal. Each step is settled or ahead of the playhead. Every claim links to its record, which opens beside the inspector. With no task selected, the inspector shows the outcome and the task list. Explain and Expert switch in place.
- The timeline scrubs, plays at 0.25× to 4×, and accepts a typed time. The keyboard steps between events (←/→), between rounds (Shift+←/→) and between stages (1 to 8). The URL keeps the cursor, the task, the question and the open record, so a reload or a shared link reopens the same view.
- Legacy v0.5 runs open without seek or record links, under their label. An interrupted recording is shown up to its last intact record, with its rounds rebuilt from the event log. A missing run, an empty folder and an unreachable server each say what happened and how to fix it.
- `synergia serve` also serves a checkout's own `web/dist` build, so `pnpm --dir web build` then `synergia serve` runs the whole app on http://127.0.0.1:8600. The single-page fallback no longer serves a file outside the build for a crafted path.
- The run view adds each place's radius and each object's shape and size (from the catalogue) for the plan view.

**The stage's views** (UI revamp plan v2.1, Phase 1). A quiet switch at the stage's top-left (keys P, G, T, M, B, R and C, in pipeline order) changes what the stage shows. The inspector and the timeline stay put, and the selected task stays selected in every view.
- Goal: what the instruction was understood as. Each goal part is a sentence with its object and place, and links to the tasks that move the object, with their robot and state at the playhead. The view names the compiler (the keyword rules or a model). It also lists what was left out and why: words not understood, an instruction that says what not to do, a part that needs confirmation, errors. The compiler's recorded output is in a disclosure. A model's raw reply is not recorded in this build, and the view says so.
- Tasks: the recorded task graph, laid out by Graphviz in the browser (`@viz-js/viz`, loaded only when the view opens). Each task's state at the playhead (waiting, allocated, running, done, failed, not taken) is drawn on the same layout, with the robot's marker, so nothing jumps as the playhead moves. Drag to pan, scroll or the buttons to zoom. A node selects its task by click or Enter. Below the graph, a task list and each ordering with its reason.
- Messages: a sequence chart per round, one lifeline per robot. Every signed REQUEST, BID_SET, ENDORSE and STATUS is a row in log order, with the round's commit, and messages sharing a time carry a count. Rows past the playhead say only who sends what. A message's type seeks to it, and its record opens beside it.
- Bids: what each robot bid on each task of a round (predicted energy and time, uncalibrated). A robot that could not bid shows the logged reason. The award is marked once the round's commit is reached, and a committed award that is not the robots' top-ranked plan is flagged.
- Check: the evaluator's verdict for each goal, once its record is reached; the metrics; predicted energy (the bids' model, uncalibrated) beside measured motor work per robot, on separate tracks; the ledger chain block by block; Python's verification; and the narration so far. Force and tracking are stated as not measured in this build.
- Robots: a card per robot with what it is doing at the playhead, its tasks and their states, and its energy. Predicted energy covers the bids awarded so far. Measured motor work is recorded once per run, so the card shows it only from the end of the run. Below the cards is the event log, latest first, with nothing past the playhead: from the instruction, through each commit and each task's start, finish or failure, to the verdict. Traffic waits are not recorded in this build, and the view says so.
- The URL keeps the view (`&view=goal|tasks|messages|bids|robots|check`).

## 0.5.0: safety, verifiable runs, reproducible planning, furniture (6 Dec 2026)

**Instructions.**
- A negated instruction ("Do not move the apple to tray 1") is rejected. Before, it ran the opposite and reported SUCCESS.
- A partly understood instruction ("Put the apple on tray 1 and dance") stops with the new status `NEEDS_CONFIRMATION` and moves nothing. To carry out only the understood part, use `--yes`, the dashboard's confirmation button, or answer `y` in `synergia session`.
- The LLM prompt now forbids turning a prohibition into a goal.

**Ledger.**
- Verification now recomputes every block's award hash and checks every endorsement's signed fields: type, sender, round, task graph, award hash and bid digest. It also checks the signed bid sets and re-derives the award from them.
- Changing a stored award, round, graph hash or bid digest is now caught. So is rewriting an award together with its hash.
- Runs save full hashes, signatures and the robots' public keys.
- The new `synergia verify <run_dir>` checks a run from its files alone.

**Messages.**
- A STATUS report is accepted only from the robot that owns the task, for the current attempt (round), and while the task is running. Replays are ignored.
- REQUESTs are accepted only from the expected robot.
- Unknown senders, other task graphs, bad signatures and unknown message types are rejected and logged with the reason.
- A robot that sends two different bid sets or endorsements in one round is treated as equivocating.

**Planning.**
- The new default planner is a deterministic A*: fewest moves, then shortest carrying distance. The plan is identical for every `PYTHONHASHSEED` (before, the swap scene took 49.14 s or 71.24 s depending on the seed). pyperplan stays available as an optional engine.
- "Empty bin" goals are handled directly: emptying an already-empty bowl plans nothing, and "apple in the bowl" together with "bowl empty" is rejected as a contradiction.

**Workspaces.**
- Places can have furniture (`look:` in the scene YAML): bookshelf, shelf, box, crate, basket, bowl, tray, rack, station, centrifuge, fridge and pallet.
- The home bookshelf is now a bookcase with books instead of a flat pad, and the toy box, fruit bowl, lab machines, fridge and warehouse pallets are drawn too.
- Furniture is visual only, and pads keep their height, so grasps and checks are unchanged.

**Traffic.** A robot no longer drives straight through after waiting 15 s for a clear route. It tries wider detours instead. When robots wait on each other in a cycle (for a route or for a place another robot holds), the robot that stands in a waiting robot's way and is free to move steps aside, then plans again. If no route appears within 40 s, the task fails and names the robot in the way. Across 100 test missions (every workspace task, four robot teams) none failed for traffic.

**Energy.**
- New `synergia calibrate-energy`: predicted vs measured energy per robot profile, with fitted coefficients and a held-out error.
- The catalogue accepts per-profile coefficients (`energy: profiles:`).
- The dashboard marks predicted energy as uncalibrated.
- `run.json` records the energy model used.

**Dashboard.**
- The confirmation box for `NEEDS_CONFIRMATION`.
- The 3D view reloads on a new workspace, so its camera starts on the overview.
- Shortened fingerprints in the ledger and message tables, with a pointer to `synergia verify`.
- The planner description is updated.
- The bid explanation table no longer mixes text and numbers in one column, which caused Arrow conversion warnings.

**Fixes.** `synergia run` had a syntax error introduced with the confirmation message. A test now imports the CLI.

## 0.4.0: guided dashboard, workspace and object libraries (6 Dec 2026)

**One guided flow.** The dashboard now follows the system step by step: ① set-up, ② instruction, ③ understanding, ④ decomposition, ⑤ bidding, ⑥ allocation, ⑦ execution, ⑧ check. A step bar shows the current stage, and the 3D view comes after the decision layers.

**Instruction.** A single input: free text, or a ready-made task from a dropdown that fills the box. Ready-made tasks come with each workspace (⭐) or are generated for the objects in it (✨). All of them parse offline, and a task that is already done is not offered.

**Workspace library.** Four new workspaces with their own look, objects and tasks:
- Laboratory (`lab_samples`)
- Kitchen (`kitchen_counter`)
- Warehouse (`warehouse_picking`)
- Home (`home_tidy`)

The demo scenes gained titles and tasks. You can also import a workspace from YAML; it is validated, and a default robot is added when it names none.

**Object library.** 24 objects in five categories (`configs/library/objects.yaml`). Add them to any free place or remove objects before starting. Objects carry a colour and a readable label into the simulation and the reports.

**Plain robot names.** Each catalogue profile has a role and a one-line summary ("Light pick-and-place robot", "Heavy-duty handling robot", ...), shown with the arm model underneath.

**Diagrams.**
- Decomposition: a DAG from Start to Goal, with the reason on every dependency arrow and parallel waves.
- Bidding: a message sequence chart per round.
- Allocation: a robot-to-subtask graph next to the existing cost and ranking tables.

**Fixes.**
- `test_swap_discovers_buffer_and_parallel_task` no longer depends on `PYTHONHASHSEED`. The planner may park a block in either free slot.
- Runs now save `scene.json` (the workspace as used) and `narration.txt`.

## 0.3.0: live session, robot picker, transparent allocation (6 Dec 2026)

**Live session.** The simulation no longer ends with the mission.
- `synergia ui` now runs one persistent world and 3D viewer per dashboard. The viewer stays connected between missions (before, it closed with the run process and the frame went blank).
- Instructions follow one another in the same world: each is planned against where the objects are now, read back from MuJoCo (`World.observed_scene`). Objects that rest on no place are reported, not guessed.
- Between missions the robots return to their docks; the physics keeps running in real time.
- New `synergia session` command: the same live world in the terminal.
- `synergia run --view` keeps the viewer open after the run until Ctrl+C (`--close` restores the old behaviour).
- The viewer now opens on an overview of the work area instead of a camera low on the floor.

**Choose the robots.** The dashboard has a robot dropdown (any of the five arms, up to 3 of each, at most 6). `--robots panda,ur5e` does the same on the command line. Robots are named R1..Rn and docked in a row in front of the work area (`scene.with_team`).

**Transparent stages.** Each stage appears live in the dashboard: team, understanding, task decomposition (graph coloured as subtasks are taken and finished), the bidding conversation round by round, the bid matrix, and "why this allocation": capability checks, the cost arithmetic behind every bid (bids now carry the robot's position), and every possible assignment ranked as the robots rank them, including honest reporting of exact ties. Optional pause after each decision for presenting.

**Robustness.**
- Arm IK is now deterministic (no state carried between solves), takes bounded steps, keeps joints within a turn of the previous pose, rejects folded-elbow postures and retries from other seeds. This fixes intermittent second-mission failures (a UR5e reach error, a full-turn arm swing that threw a box) and lets a UR10e lift heavy boxes from any approach.
- Traffic rules between mobile bases: a drive waits, detours or asks an idle robot to step aside instead of driving through another robot. User-chosen teams can need crossing routes that the hand-made scene files avoided.
- Mission times are relative to the mission start; measured energy is per mission.
- An LLM/provider error ends the mission with REJECTED instead of stopping the session.

## 0.2.0: real robots, robot agents, dashboard (6 Dec 2026)

**Real robots.** Robots are now Stanford TidyBot mobile bases carrying real arms from MuJoCo Menagerie:
- ViperX 300 S
- Franka Panda
- Kinova Gen3 + 2F-85
- UR5e + 2F-85
- UR10e + 2F-85

Grasping uses inverse kinematics (mink). `scripts/fetch_menagerie.py` downloads the models at a pinned commit. Robots reserve shared drop zones, so only one arm works at a place at a time.

**Robot agents.** Allocation is now done by the robots themselves:
- Each robot runs its own agent.
- Robots exchange Ed25519-signed REQUEST, BID_SET, ENDORSE and STATUS messages.
- Every robot computes the exact assignment independently.
- An assignment is committed only when every participant has endorsed the same hash.
- Each robot keeps its own hash-chained ledger.
- The old central executor was removed.

**Visibility.**
- `synergia run` narrates every stage live.
- `team.json`, `messages.jsonl` and `ledger.json` are written to every run.
- New dashboard, `synergia ui`, with one tab per stage.
- Each robot has one colour, shared by the 3D view and the dashboard.

**Energy.** Measured energy is now the positive mechanical work of the robot's motors. The stiff base servos braking themselves is no longer counted.

**Tests.** 61 tests. New ones cover:
- the agent protocol: optimum, message-order independence, replay from logged bids, dependencies, refusal
- ledger tampering and forged endorsements
- an architecture rule that only robot agents decide allocations
- grasping with a real arm
- a shared basket used by three different arms

## 0.1.0: G0 foundation (5 Dec 2026)

This release adds the end-to-end pipeline:

- **Language:** natural language → keyword parser or LLM → validated goal state.
- **Planning:** Unified Planning + pyperplan → canonical causal-link task graph.
- **Allocation:** rolling bidding rounds solved by exact lexicographic assignment.
- **Execution:** carrier robots in MuJoCo, then an evaluator that reads MuJoCo state.

It also adds:

- **Configuration:**
  - catalogue v1 (2 operators, 5 object kinds, 5 robot profiles)
  - 6 scenes
  - LLM presets for OpenRouter, xAI, Groq, DeepSeek and Gemini
- **Allocation:** exact whole-mission search for missions of up to 6 tasks. It is tested but not yet wired into execution (G2).
- **Output:** a run directory for every run, and an optional MuJoCo web viewer (`--view`).
- **Tests:** 41 tests, including one that checks determinism across Python hash seeds, and an architecture rule that the core never imports adapters.
