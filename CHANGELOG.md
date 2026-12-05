# Changelog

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
