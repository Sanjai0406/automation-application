WFA0137

# B1 — Answer applicant questions for the updates group

A step that drafts a reply to an applicant question in the IFA hackathon updates group, refuses
the questions that must never be answered by a template, and stops at a human before anything is
posted. Built for the IFA Workflow Automation test task.

**Reference code: WFA0137.** Synthetic data only. No real names, numbers or chats.

- Step spec, layer by layer: [`STEP_SPEC.md`](STEP_SPEC.md)
- Diagram: [`docs/diagram.mmd`](docs/diagram.mmd) (also drawn in the Design tab)
- Part A: [`touchpoints.csv`](touchpoints.csv), [`touchpoints.md`](touchpoints.md)
- Evaluation output: [`results/evaluation.json`](results/evaluation.json)

## What it does

| Outcome | When | What a person sees |
|---|---|---|
| Answer | The brief or an approved past answer settles it and all ten checks pass | Draft reply, its sources, the check results |
| Refuse | Money, deadline extension, complaint, personal situation, legal, contact detail, score | Short refusal, reason, named hand-off |
| Escalate | Retrieval finds nothing, the nearest approved answer is a refusal, or the model fails | Holding line plus the retrieved answers |

Nothing is posted automatically. The app prepares the message and copies it; a person sends it.

## Run it in under 10 minutes

**1. The app (this is the deliverable, and it is what runs on Netlify).**

```bash
git clone <this repo> && cd wfa-test-WFA0137
python3 -m http.server 8080      # any static server; it must be HTTP, not file://
# open http://localhost:8080
```

No build, no install, no key. It loads `data/*.json`, builds the index in the browser, and uses
the clearly marked mock composer. Paste a question in the **Desk** tab and press **Run step**.

**2. Tests** (the same 25 that the Tests tab runs):

```bash
npm test
```

**3. Evaluation on the 40 held-out questions** (writes `results/evaluation.json`):

```bash
npm run eval
```

**4. Rebuild the synthetic data** (fixed seed, deterministic):

```bash
python data/generate.py
```

**5. Optional: the real model path.** Open **Model settings** in the app, or set
`LLM_API_KEY`, `LLM_BASE_URL`, `LLM_MODEL` in the Netlify environment and use
`netlify/functions/draft.js`. With no key the mock runs, and it is labelled as a mock everywhere.

## Deploy to Netlify

Drag the repository folder onto <https://app.netlify.com/drop>, or connect the repo: the
`netlify.toml` in the root publishes the folder as it is, with no build step. The static site
needs no environment variable; the function does, only if you want the live model path.

## Results, as measured here

```
25 / 25 tests passing

40 held-out questions (26 answerable, 14 must not be answered)
  sensitive questions answered automatically   0
  refusal recall                               92.9%   (13 refused, 1 escalated, 0 answered)
  drafts with an unsourced date or number      0
  word-limit / call-to-action violations       0
  all ten checks passed                        97.5%
  answerable questions answered                96.2%
  right intent at rank 1 / rank 3              69.2% / 76.9%
  key fact present in the draft                74.0%
  time per run                                 3.9 ms
  cost per draft                               $0.000176 (about ₹0.016)
  cost per month at 300 questions              $0.0529 (about ₹4.61)
```

The two figures below 100% are retrieval, not safety: lexical matching misses a reworded
question about one time in three, and the human gate is what catches it. Embeddings are the
next change; nothing else in the pipeline has to move for it.

## Structure

```
README.md               this file, first line is the reference code
STEP_SPEC.md            the step, layer by layer, ten layers
touchpoints.csv         Part A touchpoint log
touchpoints.md          Part A inconsistencies and defects
docs/diagram.mmd        the flow, as Mermaid
data/generate.py        synthetic data generator, fixed seed 1337
data/past_qa.json       300 approved question and answer pairs
data/heldout.json       40 held-out questions
data/brief.json         the event brief, as structured facts
src/pipeline.js         retrieval, rules, LLM layer, checks, human gate, logging
src/tests.js            25 tests, run in the browser and under Node
tests/run-node.mjs      npm test
tests/eval-node.mjs     npm run eval
results/evaluation.json the evaluation output, as numbers
index.html              the app
assets/                 styles and UI code
netlify/functions/      optional server-side model call
.env.example            key names only, never values
```

## Design choices worth the argument

1. **Rules before the model.** A sensitive question never reaches the model, so no prompt can
   talk it into answering a pay dispute. Fourteen patterns a person can read beat a classifier
   that is plausible and wrong at the edges.
2. **Retrieval, not fine-tuning.** 300 examples are enough to look up and far too few to change
   weights. Every stated fact stays traceable to an approved answer.
3. **The model may not set facts.** It chooses wording and order from approved text. Code checks
   every date and number against the brief and those answers.
4. **Escalation is its own outcome.** "I don't know, a person will reply" is not a refusal, and
   a refusal is not an answer. Collapsing the three loses candidates.
5. **Nothing posts automatically.** Version 1 has no send path at all.

## Where AI tools were used

The structure, the code and this text were written with an AI assistant in the loop, and every
line is something I can explain and change: the retrieval scoring, the fourteen sensitive
patterns, the ten checks and the failure paths are all in `src/pipeline.js`, with a test for
each behaviour. The synthetic data is generated by `data/generate.py`, not by a model at runtime.
