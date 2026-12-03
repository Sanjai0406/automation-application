# Part A — touchpoints

`touchpoints.csv` holds the log. The rows shipped in the repo are placeholders built from the
test task brief, not a record of what reached a real candidate. **Replace them with the
touchpoints you actually received.** Inventing touchpoints costs points, and only the candidate
knows which messages arrived, on which channel, at what time.

Columns: `id`, `received_at` (IST), `channel`, `sender`, `content`, `asked_you_to`, `you_did`,
`your_state_after`, `automation_design`, `what_could_go_wrong`.

## 1. Inconsistencies

### Visible in the brief itself

> **1.2, What you submit, row 5:** "A video of 5 minutes or less"

> **1.8, How the test task is scored, axis E:** "Under 5 minutes, runs live from a clone, shows a
> failure case, explains one real decision"

**Which I followed and why.** Five minutes or less. Axis E's "under 5 minutes" is the stricter
reading of the same gate, and a gate that fails on a 5:01 video cannot be argued in a thirty
second review. Recording to 4:40 costs nothing and satisfies both readings.

### The deliberate inconsistency between two touchpoints

This one can only come from a candidate's own log, so this file cannot contain it honestly.
When you have your log, put the two quotes here, side by side, and say which you followed.
The pattern to look for is a date that moved (deadline, results), a link that changed, or a rule
that was relaxed in one channel and not another. Whichever you followed, say why: the later
message, the written brief over a spoken answer, or the stricter of the two when the cost of
being wrong is a rejected submission.

## 2. Defects

Each one is something a candidate could hit, with the fix that would have removed it.

1. **Section 1.7 is one run-on block.** The repo structure is set as continuous text, so the
   required files cannot be read at a glance and it is easy to miss `touchpoints.md` or
   `.env.example`.
   *Fix:* publish it as a nested list, one line per file, as it appears in the repo.

2. **The key dates table is out of order around 13 December.** "14:00 to 18:30 Live demos" is
   listed before "11:00 to 13:00 Teams see bug reports", so a candidate skimming for the demo
   slot can read the wrong row.
   *Fix:* sort the table by time and add a day divider, or add a "starts" column.

3. **"Only synthetic data" is a hard gate nobody can check.** A plausible dataset of Indian
   names could be real, and the reviewer cannot tell from a public repo.
   *Fix:* require a one-line declaration in the submission form plus a committed
   `data/generate.py` with a fixed seed, and spot check two records against it.

4. **The submission form gives no receipt.** A candidate whose response fails to write looks
   absent, and "the last submission before the deadline counts" makes that fatal with no appeal.
   *Fix:* send an automatic confirmation with a response id and a copy of the answers, and
   reconcile form responses against the sheet every hour.

5. **The question hour is the only live channel, and it is 30 minutes on a Friday evening.**
   A candidate who cannot attend depends on a recording whose publication time is not committed
   anywhere in the brief.
   *Fix:* commit to posting the recording and a written FAQ within two hours of the session, in
   the brief itself.

6. **Part A asks for a timeline from memory.** Touchpoints span LinkedIn, email, WhatsApp and
   forms, with no export provided, and WhatsApp history is device-bound. Memory decays, and the
   brief says a missing touchpoint costs points.
   *Fix:* ask for the last 30 days, or send each candidate their own event timeline from the
   form and CRM as a CSV they can correct.
