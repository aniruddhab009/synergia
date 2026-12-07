# Test fixtures

## `runs/`: recorded missions

Real missions, written by `scripts/make_fixture_runs.py` (UI revamp plan v2.1, Phase 0; §6.4 and §9.3). The three `legacy_*` runs were written by the v0.5.0 code itself (commit `f2d21aa`). Where a fault was injected (a stub provider, an exception, a stop or a crash mid-mission), `index.json` says so under `injected`. The tampered copies come from `uc2_ex2_success`, with the frames dropped.

`index.json` is the expected state of each run. `tests/test_fixture_runs.py` checks every run against it.

| Fixture | Status | Cause | Recording | Python `verify_run` | Purpose |
|---|---|---|---|---|---|
| `uc2_ex2_success` | SUCCESS | success | complete | verified | Success, 3 robots, 2 rounds. R1 is excluded from round 1 by payload; every robot wins a task. The award-inspector fixture. |
| `needs_confirmation` | NEEDS_CONFIRMATION | needs_confirmation | complete | no_ledger | A partly understood instruction stops before anything moves (§7.2 confirmation). |
| `failed_timeout` | FAILED | goal_not_met | complete | verified | Failed execution: the mission deadline (max_sim_s = 4) expires mid-task. The ledger is clean: a valid signed commitment next to a failed physical outcome. |
| `unplannable` | UNPLANNABLE | unplannable | complete | no_ledger | Infeasible: two slots, one object, and both slots must end up empty. |
| `no_eligible_robot` | REJECTED | no_eligible_robot | complete | verified | Infeasible: a 3 kg box and only a ViperX 300 S (0.75 kg payload). |
| `partly_unassignable` | PARTIAL | partly_unassignable | complete | verified | Partly done: the light robot moves the block; nobody can take the 2.5 kg box. |
| `instruction_rejected` | REJECTED | instruction_rejected | complete | no_ledger | A negated instruction is not a goal: nothing starts. |
| `provider_failure` | REJECTED | provider_failure | complete | no_ledger | Infrastructure error: the language model provider cannot be reached (injected: a stub OpenAI-compatible client that raises ConnectionError). Same status as a rejected instruction. |
| `internal_error` | ERROR | internal_error | complete | no_ledger | Infrastructure error mid-mission (injected: a RuntimeError from the tick hook after 1 s of execution). |
| `cancelled` | CANCELLED | cancelled | complete | no_ledger | The live session is closed while the robots work (a real LiveSession.close()). |
| `interrupted` | (none) | (none) | incomplete | no_ledger | Interrupted recording: the process dies mid-mission (injected BaseException at control tick 150), and the last line of events.ndjson and the last frame are torn, as after a hard kill. |
| `tampered_award` | SUCCESS | success | complete | not_verified | Block 0's award edited (R2's task given to R1); the stored award hash is kept. |
| `tampered_graph_old_hash` | SUCCESS | success | complete | not_verified | A task's destination edited in taskgraph.json and taskgraph.canonical.json; the old hash is kept. |
| `tampered_payload_hex` | SUCCESS | success | complete | verified | One BID_SET's payload_hex in messages.jsonl edited (an energy figure); signatures unchanged. |
| `missing_messages` | SUCCESS | success | complete | verified | messages.jsonl removed. |
| `legacy_success` | SUCCESS | (none) | legacy | verified | A v0.5.0 run: no events.ndjson, no frames, no payload_hex, no cause. |
| `legacy_no_robot` | REJECTED | (none) | legacy | verified | A v0.5.0 REJECTED whose message starts 'no robot can do it:' (maps to no_eligible_robot). |
| `legacy_rejected_instruction` | REJECTED | (none) | legacy | no_ledger | A v0.5.0 REJECTED with 'goal not understood:': its cause cannot be told apart afterwards. |

The verdicts in the `verify_run` column:
- **verified**: `synergia verify` passes. For `tampered_payload_hex` and `missing_messages`, this verdict is the point of the fixture. Python re-encodes messages from their parsed fields and skips missing files, so it does not catch these two. The browser's check over stored bytes must catch the first, and show "unavailable" for the second.
- **no_ledger**: the mission ended before any bidding.

## `canonical/`: exact bytes

For each run that has a ledger, a task graph or messages, these files hold the exact bytes Python signs or hashes:
- each message payload;
- the task graph;
- each block's award-hash input;
- each block's hash input.

They are rebuilt from the parsed files, so the browser's verifier can be tested against the same bytes. `floats: true` marks content with floating-point numbers: BID_SET bodies (`at`) and every task graph (`mass_kg`, `payload_kg`). JavaScript writes those numbers differently, so legacy runs, which have no stored bytes, are checked by Python only (plan §9.3).

## Regenerating

Regenerating changes every signature, because the signing keys are fresh for each mission.

1. Rewrite the runs:

   ```bash
   python scripts/make_fixture_runs.py
   ```

2. For the legacy runs, see the docstring at the top of the script.

3. Rewrite the canonical bytes:

   ```bash
   SYNERGIA_REGEN_FIXTURES=1 pytest tests/test_fixture_runs.py
   ```
