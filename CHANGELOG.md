# Changelog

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
