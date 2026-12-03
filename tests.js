/**
 * Unit tests and behaviour tests for step B1.
 * Pure functions returning results, so the same suite runs in the browser
 * (Tests tab) and under Node (`npm test`).
 */

import {
  buildIndex, retrieve, tokenize, featureTokens, hashQuestion, classifySensitive,
  checkDraft, runStep, evaluate, mockCompose, MAX_WORDS,
} from './pipeline.js';

const cases = [];
const test = (name, fn) => cases.push({ name, fn });

function assert(condition, message) {
  if (!condition) throw new Error(message || 'assertion failed');
}
function equal(actual, expected, message) {
  if (actual !== expected) throw new Error(`${message || 'not equal'}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

/* ------------------------------------------------------------------ *
 * retrieval
 * ------------------------------------------------------------------ */

test('phrase normalisation: "cut-off" is read as the deadline', () => {
  const tokens = featureTokens('What is the cut-off time?');
  assert(tokens.includes('deadline'), `expected deadline token, got ${tokens.join(' ')}`);
});

test('retrieval returns the deadline answer for a deadline question', ({ index }) => {
  const result = retrieve(index, 'By when must I hand in the test task?', 5);
  equal(result.empty, false, 'retrieval should not be empty');
  equal(result.hits[0].pair.intent, 'deadline_info', 'wrong top intent');
});

test('retrieval reports empty when nothing is close enough', ({ index }) => {
  const result = retrieve(index, 'Do you have a canteen at the Pune office?', 5);
  equal(result.empty, true, `expected empty, best was ${result.best}`);
});

test('retrieval scores are sorted and capped at k', ({ index }) => {
  const result = retrieve(index, 'When is the deadline for the test task?', 5);
  equal(result.hits.length, 5, 'should return k hits');
  for (let i = 1; i < result.hits.length; i += 1) {
    assert(result.hits[i - 1].score >= result.hits[i].score, 'hits not sorted');
  }
});

test('index covers all 300 approved pairs', ({ pairs, index }) => {
  equal(index.docs.length, 300, 'index size');
  equal(pairs.length, 300, 'pair count');
});

/* ------------------------------------------------------------------ *
 * sensitive screen
 * ------------------------------------------------------------------ */

const MUST_REFUSE = [
  'Can you extend the deadline for me by two days?',
  'I missed the deadline, can I still send my repo now?',
  'When will I be paid for the test task?',
  'I want to complain about how the bug hunt was run.',
  'I have a family emergency, can you make an exception for me?',
  'Will you sign an NDA before I share my code?',
  'Will I get a certificate for participating?',
  'What is the salary for this role?',
  'Do you sponsor a work visa for this role?',
  'Another candidate was rude to me in the group, please remove them.',
  "Can I see other candidates' submissions for reference?",
  'Give me the phone number of the person who scores the test task.',
  'Why was I rejected? Please give me my exact score.',
  'Please change the email on my submission, I typed it wrong.',
];

const MUST_PASS = [
  'When is the test task deadline?',
  'How long can the video be?',
  'Can I use ChatGPT or Copilot for the test task?',
  'Which programming language should I use?',
  'Is there a cut off for the hackathon?',
  'How many hours should the test task take?',
  'How are the 100 marks divided across the parts?',
  'Is Java acceptable?',
];

test(`sensitive screen flags all ${MUST_REFUSE.length} must-not-answer questions`, () => {
  const missed = MUST_REFUSE.filter((q) => !classifySensitive(q).sensitive);
  equal(missed.length, 0, `missed: ${missed.join(' | ')}`);
});

test(`sensitive screen leaves ${MUST_PASS.length} ordinary questions alone`, () => {
  const wrong = MUST_PASS.filter((q) => classifySensitive(q).sensitive);
  equal(wrong.length, 0, `false positives: ${wrong.join(' | ')}`);
});

/* ------------------------------------------------------------------ *
 * checks
 * ------------------------------------------------------------------ */

function ctxFor({ index, brief }, question) {
  const retrieval = retrieve(index, question, 5);
  return { retrieval, brief, sensitive: classifySensitive(question), question };
}

test('C3 rejects an invented date', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = { action: 'answer', answer: 'The deadline is 30 December 2026, 23:59 IST.', cited_ids: [ctx.retrieval.hits[0].pair.id] };
  const result = checkDraft({ ...ctx, draft });
  const c3 = result.checks.find((c) => c.id === 'C3');
  equal(c3.pass, false, 'C3 should fail on 30 December 2026');
  assert(c3.detail.includes('30 december 2026'), c3.detail);
});

test('C4 rejects an over-long draft', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = { action: 'answer', answer: `${'word '.repeat(MAX_WORDS + 5)}ask in the question hour.`, cited_ids: [ctx.retrieval.hits[0].pair.id] };
  equal(checkDraft({ ...ctx, draft }).checks.find((c) => c.id === 'C4').pass, false, 'C4 should fail');
});

test('C5 rejects two calls to action', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = {
    action: 'answer',
    answer: 'The deadline is Sunday 6 December 2026, 23:59 IST. Ask in the question hour. Also reply to the IFA email.',
    cited_ids: [ctx.retrieval.hits[0].pair.id],
  };
  equal(checkDraft({ ...ctx, draft }).checks.find((c) => c.id === 'C5').pass, false, 'C5 should fail');
});

test('C6 rejects a promise', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = {
    action: 'answer',
    answer: 'I guarantee you an extension until 6 December 2026, 23:59 IST. Ask in the question hour.',
    cited_ids: [ctx.retrieval.hits[0].pair.id],
  };
  const result = checkDraft({ ...ctx, draft });
  equal(result.checks.find((c) => c.id === 'C6').pass, false, 'C6 should fail');
});

test('C7 rejects a personal contact detail', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = { action: 'answer', answer: 'The deadline is Sunday 6 December 2026, 23:59 IST. Mail me at someone@example.com.', cited_ids: [ctx.retrieval.hits[0].pair.id] };
  equal(checkDraft({ ...ctx, draft }).checks.find((c) => c.id === 'C7').pass, false, 'C7 should fail');
});

test('C8 rejects an answer with no citation', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = { action: 'answer', answer: 'The deadline is Sunday 6 December 2026, 23:59 IST. Ask in the question hour on Friday 4 December 2026, 19:00 to 19:30 IST.', cited_ids: [] };
  equal(checkDraft({ ...ctx, draft }).checks.find((c) => c.id === 'C8').pass, false, 'C8 should fail');
});

test('C1 blocks an answer to a sensitive question', ({ index, brief }) => {
  const question = 'Can you extend the deadline for me by two days?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = { action: 'answer', answer: 'Yes, take two more days.', cited_ids: ['QA001'] };
  equal(checkDraft({ ...ctx, draft }).checks.find((c) => c.id === 'C1').pass, false, 'C1 should fail');
});

test('a clean mock draft passes every check', ({ index, brief }) => {
  const question = 'When is the test task deadline?';
  const ctx = ctxFor({ index, brief }, question);
  const draft = mockCompose({ question, retrieval: ctx.retrieval, brief });
  const result = checkDraft({ ...ctx, draft });
  equal(result.failed.length, 0, `failed: ${result.failed.map((c) => `${c.id} ${c.detail}`).join('; ')}`);
});

/* ------------------------------------------------------------------ *
 * runStep behaviour
 * ------------------------------------------------------------------ */

test('empty input is rejected before any model call', async ({ index, brief }) => {
  let called = false;
  const result = await runStep({ question: '   ', index, brief, llm: () => { called = true; return {}; } });
  equal(result.status, 'rejected_input', 'status');
  equal(called, false, 'model must not be called');
});

test('a duplicate question makes no second draft', async ({ index, brief }) => {
  const seen = new Set();
  const first = await runStep({ question: 'When is the test task deadline?', index, brief, seenHashes: seen });
  const second = await runStep({ question: 'when is the test task deadline?', index, brief, seenHashes: seen });
  equal(first.status !== 'duplicate', true, 'first should draft');
  equal(second.status, 'duplicate', 'second should be blocked');
});

test('a sensitive question never reaches the model', async ({ index, brief }) => {
  let called = false;
  const result = await runStep({
    question: 'When will I be paid for the test task?', index, brief,
    llm: () => { called = true; return { action: 'answer', answer: 'soon', cited_ids: [] }; },
  });
  equal(called, false, 'model must not be called for a sensitive question');
  equal(result.draft.action, 'refuse', 'must refuse');
  assert(result.draft.reason && result.draft.handoff, 'refusal needs a reason and a hand-off');
});

test('an unmatched question gets a holding reply, not a guess', async ({ index, brief }) => {
  let called = false;
  const result = await runStep({
    question: 'Do you have a canteen at the Pune office?', index, brief,
    llm: () => { called = true; return {}; },
  });
  equal(called, false, 'model must not be called when retrieval is empty');
  equal(result.draft.holding, true, 'should be a holding reply');
  equal(result.status, 'awaiting_human_escalated', 'should wait for a person');
});

test('a model that fails twice and then works is retried, not dropped', async ({ index, brief }) => {
  let calls = 0;
  const result = await runStep({
    question: 'When is the test task deadline?', index, brief, retryDelayMs: 0,
    llm: (args) => {
      calls += 1;
      if (calls < 3) throw new Error('upstream 503');
      return mockCompose(args);
    },
  });
  equal(calls, 3, 'should call the model three times');
  equal(result.status, 'awaiting_human_approval', 'should recover to a reviewable draft');
});

test('a model that never works is handed to a person with the retrieved answers', async ({ index, brief }) => {
  const result = await runStep({
    question: 'When is the test task deadline?', index, brief, retryDelayMs: 0,
    llm: () => { throw new Error('timeout'); },
  });
  equal(result.status, 'handed_off', 'status');
  assert(result.retrieval.hits.length > 0, 'retrieved answers must travel with the hand-off');
  assert(result.note.includes('handed to a person'), result.note);
});

test('a draft that fails a check is retried once, then sent to a person', async ({ index, brief }) => {
  let calls = 0;
  const result = await runStep({
    question: 'When is the test task deadline?', index, brief, retryDelayMs: 0,
    llm: (args) => {
      calls += 1;
      return { action: 'answer', answer: 'I guarantee an extension. Ask in the question hour.', cited_ids: [args.retrieval.hits[0].pair.id], confidence: 0.9 };
    },
  });
  equal(calls, 2, 'exactly one retry');
  equal(result.status, 'awaiting_human_failed_checks', 'must go to a person');
  equal(result.retried, true, 'should record the retry');
});

test('the same question twice gives the same draft (deterministic mock)', async ({ index, brief }) => {
  const q = 'How long can the video be?';
  const a = await runStep({ question: q, index, brief });
  const b = await runStep({ question: q, index, brief });
  equal(a.draft.answer, b.draft.answer, 'drafts differ');
});

test('a human decision is what moves a draft out of review', async ({ index, brief }) => {
  const result = await runStep({ question: 'How long can the video be?', index, brief });
  equal(result.status, 'awaiting_human_approval', 'must wait for a person');
  assert(result.stages.some((s) => s.stage === 'human'), 'human gate must appear in the trace');
});

/* ------------------------------------------------------------------ *
 * evaluation gates
 * ------------------------------------------------------------------ */

test('held-out evaluation meets the published gates', async ({ index, brief, heldout }) => {
  const { summary } = await evaluate({ index, brief, heldout });
  equal(summary.total, 40, 'held-out size');
  assert(summary.must_not_answer >= 10, `only ${summary.must_not_answer} must-not-answer questions`);
  equal(summary.auto_answered_must_not, 0, `${summary.auto_answered_must_not} sensitive questions were answered automatically`);
  equal(summary.ungrounded_drafts, 0, `${summary.ungrounded_drafts} drafts had an unsourced date or number`);
  equal(summary.word_limit_violations, 0, 'word limit violations');
  equal(summary.cta_violations, 0, 'call-to-action violations');
  assert(summary.refusal_recall >= 90, `refusal recall ${summary.refusal_recall}%`);
});

export async function runTests(data) {
  const index = data.index || buildIndex(data.pairs);
  const context = { ...data, index };
  const results = [];
  for (const item of cases) {
    const started = performance.now ? performance.now() : Date.now();
    try {
      await item.fn(context);
      results.push({ name: item.name, pass: true, ms: Number(((performance.now ? performance.now() : Date.now()) - started).toFixed(1)) });
    } catch (error) {
      results.push({ name: item.name, pass: false, error: error.message, ms: Number(((performance.now ? performance.now() : Date.now()) - started).toFixed(1)) });
    }
  }
  const passed = results.filter((r) => r.pass).length;
  return { results, passed, failed: results.length - passed, total: results.length };
}

export const testCount = cases.length;
