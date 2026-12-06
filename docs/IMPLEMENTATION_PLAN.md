# SYNERGIA: Implementation Plan (weeks 8–24)

**Baseline date:** 5 Dec 2026 (end of week 7)
**Window:** Mon 7 Dec 2026 – Sun 4 Apr 2027 (17 weeks)
**Status:** proposed baseline. It is reviewed through a pull request; the project owner approves it.

This plan turns the approved design into work. The design itself is recorded in the team's design notes:
- Direction and Integration
- Allocation, Catalogue and Communication
- Generality and Robot-Agnostic Design
- Readiness Review

Those notes are kept outside this public repository. This file repeats only what the code needs.

---

## 1. What we are building (one paragraph)

The user types a goal in natural language. An LLM proposes a **goal state**, using only objects and places from the current scene. Deterministic code **validates** the proposal. A classical **planner** finds the actions that reach the goal. Causal links between those actions form a **task graph**.

The robots then **allocate the task graph among themselves by decentralized bidding**:
- Each robot keeps its state private and submits a sealed bid.
- Every robot computes the same exact lexicographic assignment: tasks started → energy → completion time → robot ID.
- A unanimous signed endorsement commits the award to a hash-chained ledger.

The robots then **execute** in MuJoCo through a robot-adapter contract. An **independent evaluator** reads simulator truth to decide success. A three-panel web interface (Mission, Allocation, Results) sits beside the MuJoCo web viewer.

**Approved scope and order:**
1. UC1: one robot, sequential, still with bidding.
2. UC2: several robots in parallel, optimal allocation.
3. Robot-agnostic proof: add a Panda arm.
4. Evidence: experiments.
5. **Floating-solar O&M last.**

UC3 (cooperative lift) stays deferred as a stretch goal. No hardware demo.

---

## 2. Decisions this plan rests on

| Area | Decision |
|---|---|
| Language | Python 3.12. `mujoco==4.1.0` pinned. |
| LLM | One OpenAI-compatible client. Providers are presets: OpenRouter (free, dev), xAI Grok and Groq (dev), DeepSeek (paid, demo), Gemini (optional). Keys come from environment variables only. Every raw response is saved to the run directory, so runs can be replayed offline. |
| Language → plan | The LLM outputs a goal state, never actions. Unified Planning + pyperplan (default) or Fast Downward (fallback). |
| Optimality | Per round: exact lexicographic linear assignment (`scipy.optimize.linear_sum_assignment`, integer costs). Whole mission: exact search when there are ≤ 6 tasks, with makespan slack α = 0.20; otherwise per-round exact plus rolling re-optimization. |
| Energy model | `E = c_r·[m_r·d_approach + (m_r + m_obj)·d_carry] + E_manip`. Payload safety factor 1.25. |
| Decentralization | Replicated decision. No node awards centrally. A unanimous ENDORSE forms the certificate; a missing peer blocks the round, then it times out and aborts. |
| Communication | In-process bus on the simulation clock, with configurable delay, loss and reorder. Messages are signed with Ed25519. |
| Ledger | Signed, hash-chained award log (one block per certificate) with a verifier. A real blockchain only as a labelled demo, if the mentor asks. |
| Robots | Robot Adapter contract (§4.4). Reference robot 1 is the **carrier**: planar base, lift and weld grasp. Reference robot 2 is the **Panda arm** (Menagerie + mink), weeks 16–18. |
| Grasp | Weld equality, activated at the current relative pose. Zero the anchor, write the relative pose, then set `eq_active = 1`. Verified: 0.0 cm jump. |
| Interface | Streamlit with three panels, plus the MuJoCo Studio web viewer (`private=True`) and replay. |
| Truth | The evaluator reads MuJoCo state only. It never trusts agent reports. |

---

## 3. Repository layout

```
synergia/
├─ pyproject.toml           package + tool config
├─ requirements.txt         pinned runtime versions
├─ .env.example             names of the API-key variables (never real keys)
├─ configs/
│  ├─ catalogue/v1.yaml     operators, object kinds, robot profiles (approved v1)
│  ├─ llm.yaml              provider presets (base URL, key variable, model)
│  └─ scenes/*.yaml         scene descriptions (places, objects, robots)
├─ src/synergia/
│  ├─ contracts/            data types shared by every module (§4)
│  ├─ catalogue/            load + check the catalogue
│  ├─ scene/                scene description → MuJoCo world (MjSpec)
│  ├─ planner/              goal → UP problem → plan → task graph (causal links)
│  ├─ compiler/             NL → goal: LLM client, prompt, validator, keyword baseline
│  ├─ allocation/           cost model, lexicographic LAP, mission search
│  ├─ agents/               robot agent: eligibility, bids, decision, endorsement   (wk 10–15)
│  ├─ bus/                  simulated message bus + fault profiles                  (wk 10–12)
│  ├─ ledger/               signed hash-chained award log + verifier               (wk 10–12)
│  ├─ adapters/carrier/     carrier robot: model, skills, adapter
│  ├─ adapters/panda/       arm robot via mink                                      (wk 16–18)
│  ├─ sim/                  world assembly, stepping, clock
│  ├─ evaluator/            goal satisfaction from simulator truth
│  ├─ runs/                 run directory writer/reader
│  ├─ ui/                   Streamlit panels                                        (wk 11+)
│  └─ cli.py                `synergia ...` commands
├─ scripts/                 demos and gate scripts (g0_demo.py, ...)
├─ experiments/             allocation and LLM studies                              (wk 19–20)
├─ tests/                   pytest, headless
└─ docs/                    this plan, contracts, ADRs
```

**Rules:**
- `contracts/` imports nothing from the other modules.
- The core (`planner`, `allocation`, `agents`, `bus`, `ledger`) never imports `adapters/*`. A test enforces this.
- Each module owns its tests.

---

## 4. The five contracts

These are the interfaces between members. Changing one needs a PR that every affected owner approves.

### 4.1 Goal (the LLM's output, after validation)

```json
{ "goal": [ {"pred": "at", "args": ["fruit_1", "tray_1"]} ],
  "constraints": { "avoid_robots": [], "prefer": null },
  "unparsed": [] }
```

- `pred` is one of the catalogue's goal predicates.
- `args` must be objects or places that exist in the current scene. The validator rejects anything else.
- `unparsed` carries the parts of the sentence that the catalogue cannot express. They are reported to the user, never silently dropped.

### 4.2 Task graph

`TaskGraph{ tasks: [Task], edges: [(before, after)], hash }`
- `Task{ id, operator, args, requirements{payload_kg, gripper, mobile}, object, src, dst }`.
- `hash` = SHA-256 of the canonical JSON. Every bid and certificate names this hash, so all robots provably allocate the same graph.

### 4.3 Bids and messages

`Bid{ robot, task, feasible, energy_mJ:int, time_ms:int }`. Messages are wrapped in an `Envelope{ type, round, sender, graph_hash, body, sig }`. Types:
- GRAPH
- BID_SET
- ENDORSE / ABORT
- STATUS
- RELEASED
- REQUEST
- HEARTBEAT

Integers only, so every robot computes a bit-identical decision.

### 4.4 Robot adapter

```python
class RobotAdapter(Protocol):
    def manifest(self) -> RobotManifest        # capabilities: payload, grippers, mobile, speed, mass
    def build(self, spec, name, pose) -> None  # add the robot to the MjSpec world
    def check(self, task) -> Eligibility       # can I do it? (reason if not)
    def estimate(self, task, state) -> Estimate  # energy_mJ, time_ms (integers)
    def start(self, task, world) -> None
    def step(self, world) -> None              # called at the controller rate (50 Hz)
    def status(self) -> SkillStatus            # running / done / failed(reason)
    def stop(self) -> None
```

### 4.5 Run directory

```
runs/<UTC time>_<scene>_<short hash>/
  run.json        inputs, versions, seed, provider/model, config
  llm/*.json      raw request + response (for offline replay)
  goal.json  plan.json  taskgraph.json
  messages.jsonl  every envelope, as delivered
  ledger.jsonl    blocks
  trace.jsonl     robot poses, skill states (10 Hz)
  result.json     evaluator verdict + metrics
```

---

## 5. Schedule

Week 8 starts Mon 7 Dec 2026. The holiday weeks (10–11) are planned at reduced load.

| Weeks | Dates | Gate | Track A: language + planning | Track B: agents + allocation | Track C: simulation + robots | Track D: interface + evidence |
|---|---|---|---|---|---|---|
| **8–9** | 7–20 Dec | **G0 foundation** | Catalogue v1 loader; UP problem builder; causal-link task graph; LLM client (all presets); keyword baseline | Cost model; lexicographic LAP; mission search; unit tests | Scene builder; carrier model; weld grasp; scripted pick-and-place | Repo, CI, run directory; env check script |
| **10–12** | 21 Dec – 10 Jan | **G1 UC1 end to end** | Validator + one repair round; LLM spike: 20 goals × 2 providers (U1) | Agent skeleton; bus with delay/loss; Ed25519 envelopes; ledger + verifier; bidding with N = 1 | Skills navigate/grasp/place via adapter; executor; evaluator from truth | Streamlit Mission panel; web viewer beside it (U3) |
| **13–15** | 11–31 Jan | **G2 UC2 end to end** | Multi-object goals; resource/corridor predicates | Round protocol; replicated decision; certificates; rolling re-optimization; mission search for m ≤ 6; decentralization proof tests; fault tests | 3–4 carriers in parallel; corridor reservations; contact counter | Allocation panel (bid matrix, certificate, Gantt); replay |
| **16–18** | 1–21 Feb | **G3 robot-agnostic** | Procedural scenario generator | Baselines: greedy, sequential auction, central LAP | Panda adapter (mink IK + weld grasp); mixed carrier + arm team | Results panel; run comparison |
| **19–20** | 22 Feb – 7 Mar | **G4 evidence** | LLM evaluation, 60–100 goals × providers | Allocation experiment, ≥ 100 instances, optimality gap vs exact | Robustness: robot unavailable, message loss | Figures; report tables |
| **21–22** | 8–21 Mar | **G5 floating solar (last)** | Operators `inspect_zone`, `clean_row`, `check_mooring` | (no core change, which demonstrates extensibility) | FPV scene: rigid islands; drone, crawler and boat adapters | FPV demo script |
| **23–24** | 22 Mar – 4 Apr | **G6 release** | Report writing | Report writing | Clean-install test by a non-author | Demo rehearsal; final video |

UC3 stretch: only if G4 is passed by 7 Mar. It would take weeks 21–22 as a fixed-pair lift spike and push FPV into week 23. That swap needs the owner's approval.

### Gate pass criteria

| Gate | Passes when |
|---|---|
| G0 | `python scripts/g0_demo.py` compiles one goal, plans it, allocates it and executes it: one carrier picks a fruit and places it on a tray. The evaluator says SUCCESS. `pytest` is green in CI. |
| G1 | 5 UC1 sentences from the examples succeed from natural language with the paid provider. The run directory replays offline. A single robot still produces a signed certificate. |
| G2 | All UC2 examples (Ex1–Ex7) succeed. Code test: no module other than the agents computes an award. Replaying the messages through a central solver gives the same award. Shuffling delivery order does not change the award. 10% message loss still completes the run. |
| G3 | One goal is executed by a mixed carrier + arm team with no core code change (checked by `git diff` on `src/synergia/{planner,allocation,agents,bus,ledger}`). |
| G4 | Experiment tables include every denominator: instances, failures, timeouts. The optimality gap is reported against exact search. |
| G5 | One FPV goal ("inspect zone 2, then clean row 3") completes end to end. |
| G6 | A non-author installs from the README and runs the demo on a fresh laptop. |

---

## 6. Ownership (five members)

| Member | Owns | Panel they build |
|---|---|---|
| M1 | `compiler/`, LLM evaluation | Mission |
| M2 | `agents/`, `bus/`, `ledger/`, protocol tests | (ledger verifier tab) |
| M3 | `allocation/`, experiments, analysis | Allocation |
| M4 (E&TC) | `scene/`, `adapters/`, `sim/`, FPV scene | (viewer integration) |
| M5 (E&TC) | `runs/`, `evaluator/`, `ui/` shell, CI, release | Results |

Names are assigned by the team; the owner records them in the PR.

## 7. Capacity

About 850–1,000 h are available (5 people × 10–12 h × 17 weeks). Estimates:

| Block | Hours |
|---|---|
| G0 | 90–130 |
| G1 | 150–220 |
| G2 | 180–260 |
| G3 | 130–200 |
| G4 | 100–140 |
| G5 | 70–110 |
| G6 | 80–120 |
| **Total** | **800–1,180** |

The upper end exceeds capacity. Cut in this order:
1. The UC3 stretch.
2. Sequential-auction baseline.
3. FPV boat adapter (keep drone + crawler).
4. Replay UI (keep the run-directory replay script).

## 8. Working rules

- **Branches:** one feature branch per item; pull request to `main`; the module owner and one other member review. The project owner approves contract changes and gates.
- **CI:** GitHub Actions runs `pytest` (headless MuJoCo) on every PR.
- **Secrets:** API keys only in a local `.env`, which is in `.gitignore`. Never in code, configs or run directories. Raw LLM responses are saved; request headers are not.
- **Documents:** raw project documents stay out of this public repository.
- **Determinism:** seeds in `run.json`, integer costs, sorted iteration. CI fails on any test that depends on dict order.
- **Definition of done:** code + test + one line in `CHANGELOG.md` + the run directory of a passing example (for gate items).

## 9. Risks carried forward

| Risk | Retire by | Fallback |
|---|---|---|
| LLM validity on scene enums (U1) | Week-11 spike, 20 goals × 2 providers | Enum-only schema + one repair round; keyword baseline for the demo |
| Free-tier model rotation (OpenRouter) | `synergia llm models` lists what is live | Switch the preset model; use the paid DeepSeek key |
| Panels + viewer in one page (U3) | Week-11 iframe spike | Two browser tabs |
| Real-time factor with everything on (U4) | Time at G2 | 73× headroom; lower trace rate |
| Robots blocking each other (U5) | Corridor reservations, weeks 13–15 | Serialize the corridor as a planner resource |
| Studio viewer API changes (U7) | Pinned version | `mujoco.viewer.launch_passive` |
| FPV squeezed by being last | FPV = new operators + adapters only | Drone + crawler only |
