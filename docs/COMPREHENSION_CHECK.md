# Comprehension check: protocol and script

UI revamp plan v2.1, §11.5. A formative check before the web interface becomes the default for teaching and demos: can someone who did not build Synergia read a round correctly, in each interface? It is not a usability study and not evidence of anything beyond these five sessions.

## Protocol

- **Participants:** five people who did not build Synergia and have not seen either interface (students or staff of the department). No incentive tied to the result.
- **Material:** two equivalent recorded rounds, so nothing depends on a live simulation during the session:
  - **Round A:** `uc2_ex2_success`, round 1 (t1 → R2, t2 → R3; R1 cannot bid; decided by total energy, 97.2 J against 117.6 J).
  - **Round B:** record it once beforehand, on the "Energy-aware choice: parcel and crate" workspace, built to be decided by energy (its description: the 2 kg parcel goes to the Kinova Gen3):

    ```powershell
    .venv\Scripts\synergia run "put the parcel on station 1 and the crate on station 2" --scene energy_2kg
    ```

    Open the new run in the web interface first and write its round 1 assignment and deciding line into the answer key below. (No committed fixture will do: every other two-task fixture repeats round A's decision exactly, so a participant would only be recalling it.)
  - **Failure probe** (both interfaces): `failed_timeout`, whose records verify while the physical goal fails.
  - The offline release already has `uc2_ex2_success` and `failed_timeout` in `runs/`; in a checkout, copy them from `tests/fixtures/runs/` into `runs/` so both interfaces list them.
- **Interfaces:** Streamlit (`synergia ui --legacy`, the saved-report view of the run) and the web interface (`synergia ui --replay-only`, `/runs/<run>`). Alternate which comes first, and which round goes with which interface:

  | Participant | First | Round in the first | Second | Round in the second |
  |---|---|---|---|---|
  | P1 | Streamlit | A | Web | B |
  | P2 | Web | A | Streamlit | B |
  | P3 | Streamlit | B | Web | A |
  | P4 | Web | B | Streamlit | A |
  | P5 | Streamlit | A | Web | B |

- **Set-up:** one laptop at 1280 × 800 or larger, dark theme, Explain mode, the run open at its first screen. The facilitator does not touch the machine during a task.
- **What is recorded per task:** each answer, word for word; correct or not (against the key below); the time from the question to the answer; whether a prompt was needed. Any prompt makes the answer count as incorrect.
- **Go criterion:** at least 4 of 5 participants answer **both** questions correctly without prompting in the web interface.
- **Reported, not gated:** the median time per question in each interface. The review's target (the web interface at least 25% faster) is tracked, but five sessions are too few for a reliable timing comparison.
- **If the criterion fails:** the next iteration spends its time on selection and wording (what the inspector says first, what is ranked how), not on visual effects.

## Answer key

- **Q1, the winning assignment and the deciding criterion.** Round A: t1 to R2 and t2 to R3; both plans start two tasks, so the lower total predicted energy decides (97.2 J against 117.6 J). R1 could not bid because it carries 0.75 kg. Round B: from the run recorded beforehand: ______________________ (assignment), decided by ______________________.
- **Q2, verified commitment against physical outcome.** A correct answer says both: the robots' signed records check out (signatures, chain, and the award re-derived from the signed bids), **and**, separately, the evaluator found the objects where the goal says, or, for `failed_timeout`, did not. An answer that treats either one as proof of the other is incorrect.

## One-page script (for the facilitator)

> Thank you for helping. We are testing two screens, not you: if something is hard to find, that is what we want to learn. I will ask two questions for each screen. Please think aloud, and say "I think the answer is…" when you have one. I will not help during a question; you can ask anything afterwards.
>
> This is a recording of a team of robots deciding which robot does which job, then doing it. You can use the screen however you like.

**For each interface, in the order of the table:**

1. Open the run at its first screen. Say: *"Take a minute to look around."* (60 s, not timed.)
2. **Q1:** *"In the first round, which robot got which task, and what decided it?"* Start the clock when you finish the question; stop it at "I think the answer is…".
3. **Q2:** *"Two different things could be true here: that the robots' decision was properly signed and checked, and that the objects really ended up where they should. What does this screen tell you about each?"* Time it the same way.
4. Open `failed_timeout` in the same interface and ask Q2 again: *"And for this run?"*

**After both interfaces:** *"Which screen made the second question easier, and why?"* Note the answer word for word.

**Afterwards:** fill one row per participant:

| Participant | Interface | Round | Q1 correct | Q1 time | Q2 correct | Q2 time | failed_timeout Q2 correct | Prompted? | Notes |
|---|---|---|---|---|---|---|---|---|---|
| | | | | | | | | | |

Report the five web rows against the go criterion, and the two medians per question, in the Phase 5 notes of `docs/UI_REVAMP_PLAN.md`.
