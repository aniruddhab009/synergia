# SYNERGIA

Final-year engineering project on decentralized task allocation and cooperative multi-robot execution.

You give the system a goal in plain language. Here is what happens next:
1. An LLM proposes a **goal state** over the objects in the scene. Deterministic code checks it.
2. A deterministic **planner** (A* over the catalogue's operators) finds the fewest steps to reach that goal. It gives the same plan on every run, so allocators are compared on the same task graph.
3. The robots **bid** for the steps. Each robot is its own agent: they exchange signed messages, every robot computes the same exact assignment itself (most tasks, then least energy, then least time) and writes it to its own hash-chained ledger. Nothing central decides.
4. Real robot models (Stanford TidyBot mobile bases carrying ViperX, Panda, Kinova Gen3, UR5e and UR10e arms from MuJoCo Menagerie) carry out the steps in **MuJoCo**.
5. An independent evaluator checks the result against simulator truth.

The plan for weeks 8–24 is in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Status

| Works now | Comes next (plan §5) |
|---|---|
| Catalogue v1, scenes, planner + causal-link task graph | Whole-mission allocation wired into execution (G2) |
| LLM client for OpenRouter / xAI / Groq / DeepSeek / Gemini + keyword baseline | Failure and re-bid scenarios (G2) |
| Robot agents: signed messages (Ed25519), replicated exact decision, hash-chained ledger | Energy model calibrated against measured work (G2; the tool exists, see below) |
| Real mobile manipulators from MuJoCo Menagerie, IK grasping, shared-zone reservations | Floating-solar scenario (G5, last) |
| Evaluator from MuJoCo state; run directories; narrated CLI | |
| Web interface: live missions, replay, in-browser verification, run comparison, figure export, offline release | |

## The robots

Every robot is a **Stanford TidyBot** holonomic base with one real arm. Its capabilities come from the catalogue (`configs/catalogue/v1.yaml`); its model files come from MuJoCo Menagerie (`configs/robots.yaml`).

| Profile | Shown in the dashboard as | Arm and gripper | Payload | Grippers it counts as |
|---|---|---|---|---|
| `vx300s` | Light pick-and-place robot | Trossen ViperX 300 S | 0.75 kg | parallel |
| `panda` | Precision pick-and-place robot | Franka Emika Panda | 3.0 kg | parallel |
| `gen3` | Adaptive-grip handling robot | Kinova Gen3 + Robotiq 2F-85 | 4.0 kg | adaptive |
| `ur5e` | Medium-duty handling robot | Universal Robots UR5e + Robotiq 2F-85 | 5.0 kg | adaptive |
| `ur10e` | Heavy-duty handling robot | Universal Robots UR10e + Robotiq 2F-85 | 12.5 kg | adaptive |

The older box-shaped "carrier" robots are kept for fast tests, in scenes named `carrier_*`.

## Install (Python 3.11 or newer; 3.12 recommended)

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev,ui,web]"
.venv\Scripts\python scripts\fetch_menagerie.py
.venv\Scripts\synergia check-env
```

The web interface is built once from `web/` (Node 26 and pnpm 12; see [web/README.md](web/README.md)):

```powershell
pnpm --dir web install --frozen-lockfile
pnpm --dir web build
```

Without Node, use the offline release instead: it has the interface built (see [Offline release](#offline-release)).

## Run

The commands below use the keyword parser, which needs no API key:

```powershell
.venv\Scripts\synergia run "put fruit 1 on tray 1" --scene uc1_ex1
.venv\Scripts\synergia run "move block a to station 1, box b to station 2 and cylinder c to station 3" --scene uc2_ex2
.venv\Scripts\synergia run "swap tray 1 and tray 2, and put block c on station 3" --scene swap_trays
.venv\Scripts\synergia run "put the apple, the orange, the mango and the plum in the basket" --scene uc2_fruits --view
```

Each run prints every stage as it happens: the robot team, the goal state it understood, the task decomposition, every signed bidding message, each committed assignment, each task start and finish, and the independent check. Add `--quiet` to print only the result.

- `--robots panda,ur5e,gen3` replaces the scene's own team with the robots you choose (R1, R2, ... in that order, docked in a row in front of the work area).
- `--view` serves the MuJoCo web viewer at http://localhost:8765 (this machine only) and runs in real time. The viewer **stays open after the mission** with the final state until you press Ctrl+C (`--close` closes it at the end instead). Drag to rotate, right-drag to pan, scroll to zoom.
- Every run writes `runs/<time>_<scene>/`, containing the team, goal, plan, task graph, every signed message, the bidding rounds, the ledger, events and result.
- The run is recorded while it happens: `events.ndjson` holds every decision in order (`seq`) with its mission time, and `frames.bin.gz` holds the robot and object poses at 50 Hz. `run.json` says whether the recording is complete. The file formats are described in `src/synergia/runs/recorder.py`.

### Safety and checks

- **Negated or partly understood instructions are never guessed.** "Do not move the apple to tray 1" is rejected: robots only carry out goals, and a prohibition cannot be turned into one. "Put the apple on tray 1 and dance" stops with `NEEDS_CONFIRMATION` and moves nothing. `synergia run ... --yes` (or the button in the dashboard, or `y` in a session) carries out only the understood part.
- **Saved runs can be verified from their files alone:**

  ```powershell
  .venv\Scripts\synergia verify runs\<run directory>
  ```

  This re-checks every ledger block (signatures, signed round, graph and award fields, the bid digest, the chain) and re-derives each award from the signed bids. It also checks the signature of every message in `messages.jsonl`. Changing an award, a round, a hash or a bid makes it fail.
- **Robots accept a task report only from the robot that owns the task**, for the current attempt, and only while the task is running. Messages from unknown senders, for another task graph or of unknown types are rejected and logged.
- **Energy figures are uncalibrated model estimates.** The bids rank robots consistently, but their joules differ from the motor work measured in MuJoCo. Do not claim energy savings from them. To compare the two over your saved runs and get fitted coefficients per robot type:

  ```powershell
  .venv\Scripts\synergia calibrate-energy --runs runs
  ```

  It only suggests a profile's coefficients when they also cut the error on held-out runs by at least 20%. Put them under `energy: profiles:` in `configs/catalogue/v1.yaml`.
- **Known collision limits.** Robot bases do not collide with each other in the physics (their collision masks are off), and furniture is visual only. Traffic rules keep bases apart instead: a robot drives around another, or waits, and robots that wait on each other resolve it by one of them stepping aside. A robot never drives straight through after a long wait. If no clear route appears within 40 s, its task fails and names the robot in the way.

### Live session (one world, many instructions)

```powershell
.venv\Scripts\synergia session --scene uc2_ex2 --robots vx300s,ur5e,gen3
```

Builds the world once, opens the 3D viewer, and then asks for one instruction after another. Each instruction is planned against where the objects are **now** (read back from the physics state), so you can move things and then move them back. Between instructions the robots return to their docks and the simulation keeps running.

### The interface

```powershell
.venv\Scripts\synergia ui
```

Starts the server on http://127.0.0.1:8600 (this machine only) and opens it in your browser. Add `--replay-only` to look through recorded runs without building a world, `--runs <folder>` to open another folder of runs, `--no-browser` to start the server alone. `synergia serve` is the same server without the browser.

![A recorded mission at its execution stage: the plan view, the inspector and the timeline](docs/images/ui-mission-plan.png)

- **Set-up** (`/mission`): pick a workspace from the library or import one from a file, move, add or remove objects on its plan, choose a team of up to six robots, and start the session. The world is built once and stays up between missions.
- **Mission**: type an instruction or take a ready-made one, choose the keyword parser or an LLM, and send it. The mission view follows it live: the 3D stage (or a 2D plan), the pipeline from set-up to check, the inspector, and a timeline of rounds and messages. Change the speed or the pause after each decision while it runs. An instruction understood only in part asks first and shows what it would do.
- **Inspector**: for any task, who got it and why (the deciding criterion against the runner-up), what every robot signed, and whether it physically happened. Explain mode keeps to plain words; Expert adds each bid's distances and energy arithmetic and every assignment the robots ranked. Every claim links to the record it comes from.
- **Check**: three separate verdicts. The signed records are verified in your browser and by Python; the award is re-derived from the signed bids; the evaluator judges the physical goal. A signed commitment is not a physical success, and the page keeps them apart. Forge an award in a copy, and the signature and award checks catch it, in the browser and in Python.
- **Runs** (`/runs`): every recorded run with its outcome, replayable to the instant, with links that reopen the same moment. **Compare** two runs side by side; the comparison is called controlled only when the one change you declared is the only difference.
- **Figures**: press `E` to export the task graph, an allocation, the plan from above or a 3D still at print size, as of the moment on screen (SVG and PDF; the still as PNG).
- **Presenting**: Projector mode (larger type, heavier lines), a light theme for bright rooms, `⌘K`/`Ctrl+K` for every command, `?` for the shortcuts.

| | |
|---|---|
| ![Bids in Expert mode](docs/images/ui-bids-expert.png) | ![The check: three verdicts](docs/images/ui-check.png) |
| ![Setting up a session](docs/images/ui-setup.png) | ![Comparing two runs](docs/images/ui-compare.png) |

### Offline release

Every build of `main` makes `synergia-<version>-offline.zip` (the `synergia-offline` artifact of the CI run; `python scripts/build_release.py --zip` makes the same from a checkout with the interface built and the robot models fetched). It holds the source, the built interface, the robot models from MuJoCo Menagerie with their licences, five recorded demo runs and the interface's third-party licences. Nothing is fetched from the internet while it runs: fonts, 3D lighting, the graph layout and the PDF writer are all inside it.

```powershell
# once, with a network (or a local wheel cache): Python's packages
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -e ".[ui,web]"
# then, offline
.venv\Scripts\synergia ui --replay-only   # the demo runs, in runs/
.venv\Scripts\synergia ui                 # a live session: keyword parser, no API key
```

### The 0.5 dashboard (`synergia ui --legacy`)

```powershell
.venv\Scripts\synergia ui --legacy
```

The Streamlit dashboard of 0.5 is kept for this release. It opens http://localhost:8501, runs a live session and walks through the system in order; a step bar at the top shows where you are.

1. **Set-up** (one panel with three tabs):
   - **Workspace:** pick a type of place (Laboratory, Kitchen and home, Warehouse, Demo scenarios) and a workspace. A map previews its places. You can also import a workspace from a YAML file (places, objects, optional robots and tasks); it is checked before use.
   - **Objects:** what is in the workspace, where it is, and which of your robots can move it. Add objects from the object library (`configs/library/objects.yaml`: food, kitchen and home, laboratory, warehouse, basic shapes) onto any free place, or remove them.
   - **Robots:** five cards with a plain role ("Light pick-and-place robot", "Heavy-duty handling robot", ...), the arm model underneath, how much it can carry and what it is good for. Choose 0–3 of each (at most 6). Objects nobody in the team can move are flagged.
   **Start simulation** builds the world; it then keeps running.
2. **Instruction:** one box. Type any task in plain language, or pick a ready-made one from the dropdown (⭐ tasks that come with the workspace, ✨ tasks generated for the objects you added); picking one fills the box so you can edit it. Ready-made tasks always parse with the offline parser and are only offered while they are not already done. **Send to robots** starts the mission (and restarts the simulation first if the set-up changed).
3. **Understanding:** the goal state the instruction was turned into, and by what (built-in parser or the LLM).
4. **Decomposition:** the subtasks as a directed acyclic graph from *Start* to *Goal*. Each arrow says why one subtask must wait for another ("frees rack 2"); subtasks in the same wave can run at the same time. Nodes are coloured as robots take and finish them.
5. **Bidding:** each round as a message sequence chart (REQUEST → BID → ENDORSE → COMMIT, one lifeline per robot) and the bid matrix (energy per robot and subtask, with the reason when a robot cannot do one).
6. **Allocation:** who got which subtask and why, a robot-to-subtask graph (winning bids bold in the robot's colour, losing bids grey), the cost arithmetic and every possible assignment ranked the way the robots rank them.
7. **Execution:** the live 3D view (the MuJoCo viewer stays connected for the whole session), a live top-down map, what each robot is doing in plain words, a timeline and the event log.
8. **Check:** the independent evaluator's verdict, metrics, measured vs predicted energy, the ledger chain, the signed messages and the narration.

A "pause after each decision" setting holds briefly after understanding, decomposition and each commit, so an audience can follow. Earlier missions of the session and saved reports from past runs open in the same layered view.

**How the robots communicate.** Each robot is a separate software agent with its own Ed25519 key, its own copy of the task graph and its own ledger. They talk only by broadcasting signed messages on a shared bus; every robot receives every message. In this simulation the bus is in-process and delivers every control tick (50 Hz); on hardware the same messages would go over a network (for example a ROS 2 / DDS topic). No central computer assigns work: every robot computes the assignment itself, and a round commits only when all participants signed the same result.

**Traffic between robots.** Mobile bases drive straight lines, but a drive starts only when its route keeps 0.9 m from every other robot and from any route another robot is driving. Otherwise the robot takes a detour waypoint, asks an idle robot in the way to step back to its dock, or waits (at most 15 s, then it goes anyway).

### With an LLM

To use an LLM, copy `.env.example` to `.env` and fill in your key. Never commit `.env`. Then:

```powershell
.venv\Scripts\synergia llm-models --provider openrouter
.venv\Scripts\synergia run "bring the apple to the tray" --scene uc1_ex1 --provider openrouter
.venv\Scripts\synergia run "bring the apple to the tray" --scene uc1_ex1 --provider deepseek
```

Provider presets live in `configs/llm.yaml`. Free model names change often, so use `llm-models` to see what is currently live.

## Test

```powershell
.venv\Scripts\python -m pytest -q
```

## Layout

| Path | Contents |
|---|---|
| `configs/` | Catalogue, LLM presets, workspaces (`scenes/`), object library (`library/`) |
| `src/synergia/` | `contracts`, `catalogue`, `scene`, `planner`, `compiler`, `allocation`, `agents`, `bus`, `ledger`, `adapters`, `sim`, `evaluator`, `runs`, `ui` |
| `scripts/fetch_menagerie.py` | Downloads the robot models (pinned commit) into `third_party/` (not committed) |
| `tests/` | Headless tests; physics tests are marked `sim` |
| `src/synergia/api/` | The web interface's server: REST and WebSocket API, and the built interface (`synergia ui`, `synergia serve`) |
| `web/` | The web interface (React + TypeScript). See `web/README.md` |
| `scripts/build_release.py` | Puts the built interface into the package; `--zip` makes the offline release |

Design proposals are reviewed through pull requests before becoming the implementation baseline. The project owner approves scope and final decisions.
