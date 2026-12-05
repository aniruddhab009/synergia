# SYNERGIA

Final-year engineering project on decentralized task allocation and cooperative multi-robot execution.

You give the system a goal in plain language. Here is what happens next:
1. An LLM proposes a **goal state** over the objects in the scene. Deterministic code checks it.
2. A classical **planner** finds the steps to reach that goal.
3. The robots **bid** for the steps. An exact solver picks the assignment: the most tasks started, then the least energy, then the least time.
4. The steps run in **MuJoCo**.
5. An independent evaluator checks the result against simulator truth.

The plan for weeks 8–24 is in [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md).

## Status: gate G0 (foundation) is passing

| Works now | Comes next (plan §5) |
|---|---|
| Catalogue v1, scenes, planner + causal-link task graph | Robot agents, signed message bus, ledger (G1) |
| LLM client for OpenRouter / xAI / Groq / DeepSeek / Gemini + keyword baseline | Streamlit Mission panel (G1) |
| Exact lexicographic assignment + whole-mission search | Replicated decision + decentralization proof tests (G2) |
| Carrier robot adapter with weld grasp; rolling bidding rounds | Panda arm adapter (G3), floating-solar scenario (G5, last) |
| Evaluator from MuJoCo state; run directories; MuJoCo web viewer | |

## Install (Python 3.11 or newer; 3.12 recommended)

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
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

- `--view` serves the MuJoCo web viewer at http://localhost:8765 (this machine only) and runs in real time.
- Every run writes `runs/<time>_<scene>/`, containing the goal, plan, task graph, bidding rounds, events and result.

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
| `src/synergia/` | `contracts`, `catalogue`, `scene`, `planner`, `compiler`, `allocation`, `adapters`, `sim`, `evaluator`, `runs` |
| `tests/` | Headless tests; physics tests are marked `sim` |

Design proposals are reviewed through pull requests before becoming the implementation baseline. The project owner approves scope and final decisions.
