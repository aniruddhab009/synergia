# SYNERGIA

Final-year engineering project on decentralized task allocation and cooperative multi-robot execution.

You give the system a goal in plain language. Here is what happens next:
1. An LLM proposes a **goal state** over the objects in the scene. Deterministic code checks it.
2. A classical **planner** finds the steps to reach that goal.
3. The robots **bid** for the steps. Each robot is its own agent: they exchange signed messages, every robot computes the same exact assignment itself (most tasks, then least energy, then least time) and writes it to its own hash-chained ledger. Nothing central decides.
4. Real robot models (Stanford TidyBot mobile bases carrying ViperX, Panda, Kinova Gen3, UR5e and UR10e arms from MuJoCo Menagerie) carry out the steps in **MuJoCo**.
5. An independent evaluator checks the result against simulator truth.

The plan for weeks 8–24 is in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Status

| Works now | Comes next (plan §5) |
|---|---|
| Catalogue v1, scenes, planner + causal-link task graph | Whole-mission allocation wired into execution (G2) |
| LLM client for OpenRouter / xAI / Groq / DeepSeek / Gemini + keyword baseline | Failure and re-bid scenarios (G2) |
| Robot agents: signed messages (Ed25519), replicated exact decision, hash-chained ledger | Energy model calibrated against measured work (G2) |
| Real mobile manipulators from MuJoCo Menagerie, IK grasping, shared-zone reservations | Floating-solar scenario (G5, last) |
| Evaluator from MuJoCo state; run directories; narrated CLI; Streamlit dashboard | |

## The robots

Every robot is a **Stanford TidyBot** holonomic base with one real arm. Its capabilities come from the catalogue (`configs/catalogue/v1.yaml`); its model files come from MuJoCo Menagerie (`configs/robots.yaml`).

| Profile | Arm and gripper | Payload | Grippers it counts as |
|---|---|---|---|
| `vx300s` | Trossen ViperX 300 S | 0.75 kg | parallel |
| `panda` | Franka Emika Panda | 3.0 kg | parallel |
| `gen3` | Kinova Gen3 + Robotiq 2F-85 | 4.0 kg | adaptive |
| `ur5e` | Universal Robots UR5e + Robotiq 2F-85 | 5.0 kg | adaptive |
| `ur10e` | Universal Robots UR10e + Robotiq 2F-85 | 12.5 kg | adaptive |

The older box-shaped "carrier" robots are kept for fast tests, in scenes named `carrier_*`.

## Install (Python 3.11 or newer; 3.12 recommended)

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev,ui]"
.venv\Scripts\python scripts\fetch_menagerie.py
.venv\Scripts\synergia check-env
```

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

### Live session (one world, many instructions)

```powershell
.venv\Scripts\synergia session --scene uc2_ex2 --robots vx300s,ur5e,gen3
```

Builds the world once, opens the 3D viewer, and then asks for one instruction after another. Each instruction is planned against where the objects are **now** (read back from the physics state), so you can move things and then move them back. Between instructions the robots return to their docks and the simulation keeps running.

### Dashboard

```powershell
.venv\Scripts\synergia ui
```

Opens http://localhost:8501. The dashboard runs a live session:

1. **Workspace and robots** (sidebar): pick a workspace (its places and objects) and choose the robots from the dropdown (any of the five arms, up to 3 of each, at most 6 in all). Their payload and gripper are shown before you start. **Start simulation** builds the world; it then keeps running.
2. **Instruction:** type what you want in plain language (keyword parser, or an LLM if a key is set up) and press **Send to robots**. The list of objects, where they are now and what you can call them is one click away.
3. **Live 3D view:** the MuJoCo viewer stays connected for the whole session; it does not close when a mission ends.
4. **What the robots are doing:** a live top-down map and status table, and each stage as it happens:
   - the team and capabilities;
   - the goal state the instruction was turned into;
   - the **task decomposition** into subtasks (graph with dependencies and each subtask's payload and gripper requirement, coloured as robots take and finish them);
   - the **bidding conversation** round by round (REQUEST, each robot's BID_SET with its reasons and position, ENDORSE, COMMIT), the bid matrix, and **why this allocation**: each robot's capability check, the cost arithmetic behind each bid, and every possible assignment ranked the way the robots rank them;
   - execution events and the independent check.
   A "pause after each decision" setting holds briefly after understanding, decomposition and each commit, so an audience can follow.
5. When a mission ends its full report opens below (also available for any past run from the sidebar), with one tab per stage:
   - **Team:** which robots, their models and capabilities, and a map of the workspace.
   - **Understanding:** where the objects were, the goal state and any LLM calls.
   - **Task decomposition:** the planner's task graph.
   - **Bidding & allocation:** every round as above, plus a re-check computed from the logged bids.
   - **Robot messages:** the full signed message log.
   - **Execution:** a timeline of who did what, and measured vs predicted energy.
   - **Result & ledger:** the evaluator's verdict and the ledger chain.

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
| `configs/` | Catalogue, LLM presets, scenes |
| `src/synergia/` | `contracts`, `catalogue`, `scene`, `planner`, `compiler`, `allocation`, `agents`, `bus`, `ledger`, `adapters`, `sim`, `evaluator`, `runs`, `ui` |
| `scripts/fetch_menagerie.py` | Downloads the robot models (pinned commit) into `third_party/` (not committed) |
| `tests/` | Headless tests; physics tests are marked `sim` |

Design proposals are reviewed through pull requests before becoming the implementation baseline. The project owner approves scope and final decisions.
