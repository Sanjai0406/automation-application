/**
 * Step B1 — Answer applicant questions for the updates group.
 * Core pipeline. No DOM, no globals: runs in the browser and under Node.
 *
 *   question
 *     -> 1. input guard          (rules)
 *     -> 2. sensitive screen     (rules, deterministic keyword + phrase)
 *     -> 3. retrieval            (TF-IDF over 300 approved answers)
 *     -> 4. draft                (LLM layer: mock composer or real API call)
 *     -> 5. checks               (code, not the model)
 *     -> 6. human gate           (nothing is posted without a person)
 *     -> 7. log                  (every run, every decision)
 */

export const PROMPT_VERSION = 'b1-answer-v1.3';
export const MOCK_MODEL = 'mock/template-composer-v1';
export const RETRIEVAL_THRESHOLD = 0.16;
export const MAX_WORDS = 120;
export const MIN_QUESTION_CHARS = 12;
export const MAX_QUESTION_CHARS = 1500;

/* ------------------------------------------------------------------ *
 * 0. text utilities
 * ------------------------------------------------------------------ */

const STOP = new Set(('a an the is are was were be been being do does did i you we they he she it my your our '
  + 'me us them this that these those and or but if then so as at by for from in into of on to with about '
  + 'can could should would will shall may might must have has had not no yes please thanks thank hi hello '
  + 'quick one sorry if already asked question doubt one thing need check before start could clarify bother '
  + 'confirm any more there here what when where which who whom how why whose '
  + 'allowed allow let want think tell say know').split(' '));

const SYNONYMS = {
  repo: 'repository', repos: 'repository', github: 'repository', git: 'repository',
  doc: 'document', docs: 'document', csv: 'file', md: 'file',
  llm: 'model', ai: 'model', gpt: 'model', chatgpt: 'model', copilot: 'model', claude: 'model',
  cutoff: 'deadline', marks: 'score', marking: 'score', scoresheet: 'score',
  length: 'long', size: 'data', choose: 'option', pick: 'option', invent: 'fabricate',
  reply: 'answer', write: 'answer', told: 'result',
  fabricated: 'synthetic', fake: 'synthetic', declare: 'disclose', disclosure: 'disclose',
  stub: 'mock', stubbed: 'mock', permit: 'visa', package: 'payment', biased: 'complaint',
  bias: 'complaint', uncomfortable: 'harass', harassment: 'harass', forwarded: 'share',
  chase: 'payment', entry: 'submission', entries: 'submission', push: 'commit', pushes: 'commit',
  recording: 'video', screen: 'video', doubt: 'question', doubts: 'question',
  vdo: 'video', clip: 'video', recording: 'video',
  extend: 'extension', extended: 'extension', extension: 'extension',
  submission: 'submit', submitting: 'submit', submitted: 'submit',
  payments: 'payment', paid: 'payment', stipend: 'payment',
  salary: 'payment', ctc: 'payment', compensation: 'payment',
};

function stem(token) {
  if (token.length > 4 && token.endsWith('ies')) return token.slice(0, -3) + 'y';
  if (token.length > 4 && /(ches|shes|sses|xes)$/.test(token)) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  if (token.length > 5 && token.endsWith('ing')) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith('ed')) return token.slice(0, -2);
  return token;
}

// Multi-word phrases that carry one meaning, normalised before tokenising.
const PHRASES = [
  [/cut[\s-]?off/g, 'cutoff'], [/score\s?sheet/g, 'scoresheet'],
  [/write\s?back/g, 'reply'], [/make\s?up|made\s?up|making\s?up/g, 'fabricate'],
  [/short[\s-]?list(ed)?/g, 'selection'], [/hand(ing)?\s?in/g, 'submit'],
  [/how\s+big/g, 'size'], [/pick\s+one|which\s+one/g, 'choose'],
  [/hear\s+back|get\s+told/g, 'result'], [/hard\s+gates?/g, 'hardgate'],
  [/reference\s+code|candidate\s+code/g, 'refcode'],
  [/code\s+freeze/g, 'freeze'], [/bug\s+hunt/g, 'bughunt'],
  [/question\s+hour/g, 'questionhour'], [/test\s+task/g, 'testtask'],
  [/touchpoint(s)?/g, 'touchpoint'], [/stub(bed)?/g, 'mock'],
];

export function tokenize(text) {
  let pre = String(text || '').toLowerCase();
  for (const [re, replacement] of PHRASES) pre = pre.replace(re, replacement);
  const raw = pre
    .replace(/[^a-z0-9:.\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = [];
  for (const word of raw) {
    if (STOP.has(word)) continue;
    if (word.length < 2) continue;
    const mapped = SYNONYMS[word] || word;
    out.push(stem(mapped));
  }
  return out;
}

/** Unigrams plus word bigrams: bigrams carry the phrases that matter here
 *  ("code freeze", "reference code", "hard gate") which unigrams dilute. */
export function featureTokens(text) {
  const uni = tokenize(text);
  const out = uni.slice();
  for (let i = 0; i + 1 < uni.length; i += 1) out.push(`b:${uni[i]}~${uni[i + 1]}`);
  return out;
}

export function hashQuestion(text) {
  const s = String(text || '').trim().toLowerCase().replace(/\s+/g, ' ');
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < s.length; i += 1) {
    h1 ^= s.charCodeAt(i);
    h1 = Math.imul(h1, 0x01000193) >>> 0;
    h2 = (Math.imul(h2 ^ s.charCodeAt(i), 0x85ebca6b) >>> 0) >>> 0;
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 12);
}

/* ------------------------------------------------------------------ *
 * 1. retrieval — TF-IDF cosine over the 300 approved pairs
 * ------------------------------------------------------------------ */

const ANSWER_WEIGHT = 0.35;

function addCounts(map, tokens, weight) {
  for (const token of tokens) map.set(token, (map.get(token) || 0) + weight);
}

export function buildIndex(pairs) {
  const docs = pairs.map((pair) => {
    const tf = new Map();
    // The approved answer is indexed at a lower weight: it carries the nouns the
    // applicant paraphrases ("score sheet", "published") that the question alone misses.
    addCounts(tf, featureTokens(pair.question), 1);
    addCounts(tf, featureTokens(pair.answer), ANSWER_WEIGHT);
    return { pair, tf, norm: 0 };
  });

  const df = new Map();
  for (const doc of docs) for (const token of doc.tf.keys()) df.set(token, (df.get(token) || 0) + 1);

  const N = docs.length;
  const idf = new Map();
  for (const [token, count] of df) idf.set(token, Math.log((N + 1) / (count + 0.5)));

  for (const doc of docs) {
    doc.vec = new Map();
    let sum = 0;
    for (const [token, count] of doc.tf) {
      const weight = (1 + Math.log(count)) * (idf.get(token) || 0);
      doc.vec.set(token, weight);
      sum += weight * weight;
    }
    doc.norm = Math.sqrt(sum) || 1;
  }

  // Nearest-centroid over intents: six phrasings per intent averaged cover more
  // vocabulary than any single past question, so routing generalises better
  // than raw pair similarity. Retrieval then runs inside the routed intent.
  const groups = new Map();
  for (const doc of docs) {
    const key = doc.pair.intent;
    if (!groups.has(key)) groups.set(key, { key, vec: new Map(), norm: 0, docs: [] });
    const group = groups.get(key);
    group.docs.push(doc);
    for (const [token, weight] of doc.vec) group.vec.set(token, (group.vec.get(token) || 0) + weight);
  }
  for (const group of groups.values()) {
    let sum = 0;
    for (const [token, weight] of group.vec) {
      const normalised = weight / group.docs.length;
      group.vec.set(token, normalised);
      sum += normalised * normalised;
    }
    group.norm = Math.sqrt(sum) || 1;
  }

  return { docs, idf, N, intents: [...groups.values()] };
}

/** Which intent does this question look like? Returns {intent, score, margin}. */
export function routeIntent(index, question) {
  const { vec, norm } = vectorFor(index, question);
  const scored = index.intents.map((group) => {
    let dot = 0;
    for (const [token, weight] of vec) {
      const other = group.vec.get(token);
      if (other) dot += weight * other;
    }
    return { intent: group.key, score: dot / (norm * group.norm), docs: group.docs };
  }).sort((a, b) => b.score - a.score);
  const best = scored[0] || { intent: null, score: 0 };
  const second = scored[1] || { score: 0 };
  return {
    intent: best.intent,
    score: Number(best.score.toFixed(4)),
    margin: Number((best.score - second.score).toFixed(4)),
    runnerUp: second.intent,
    docs: best.docs || [],
  };
}

function vectorFor(index, text) {
  const tf = new Map();
  for (const token of featureTokens(text)) tf.set(token, (tf.get(token) || 0) + 1);
  const vec = new Map();
  let sum = 0;
  for (const [token, count] of tf) {
    const weight = (1 + Math.log(count)) * (index.idf.get(token) || 0);
    if (weight === 0) continue;
    vec.set(token, weight);
    sum += weight * weight;
  }
  return { vec, norm: Math.sqrt(sum) || 1 };
}

export const INTENT_ROUTE_MIN = 0.30;

function dot(vec, norm, doc) {
  let total = 0;
  for (const [token, weight] of vec) {
    const other = doc.vec.get(token);
    if (other) total += weight * other;
  }
  return total / (norm * doc.norm);
}

export function retrieve(index, question, k = 5) {
  const { vec, norm } = vectorFor(index, question);
  const route = routeIntent(index, question);
  // Route first, then rank pairs inside the routed intent. The global top pairs
  // are unioned back in so a wrong route cannot hide an obvious match.
  const globalScored = index.docs.map((doc) => ({ doc, score: dot(vec, norm, doc) }))
    .sort((a, b) => b.score - a.score).slice(0, k);
  const routed = route.score >= INTENT_ROUTE_MIN;
  const pool = routed
    ? [...new Map([...route.docs, ...globalScored.map((g) => g.doc)].map((d) => [d.pair.id, d])).values()]
    : index.docs;
  const scored = pool.map((doc) => {
    return { pair: doc.pair, score: dot(vec, norm, doc) };
  });
  scored.sort((a, b) => b.score - a.score || a.pair.id.localeCompare(b.pair.id));
  const hits = scored.slice(0, k);
  const best = hits[0] ? hits[0].score : 0;
  return {
    hits,
    route: { intent: route.intent, score: route.score, margin: route.margin, used: routed },
    best: Number(best.toFixed(4)),
    // Retrieval returning nothing is a first-class outcome, not an error.
    empty: best < RETRIEVAL_THRESHOLD,
    threshold: RETRIEVAL_THRESHOLD,
  };
}

/* ------------------------------------------------------------------ *
 * 2. sensitive screen — pure rules, no model, deliberately conservative
 * ------------------------------------------------------------------ */

const SENSITIVE_RULES = [
  { code: 'extension_request', label: 'asks for a deadline exception',
    re: /(exten|extra time|more time|few more days|accept(ed)? after|after (the )?deadline|after 23:59|late submission|missed the deadline|submit (it )?late|grace period|couldn'?t make|could not make|still count|still be (read|accepted)|any way my|sunday night)/i },
  { code: 'money', label: 'money owed, promised or disputed',
    re: /(pay me|paid|payment|invoice|stipend|reimburse|travel|salary|ctc|compensation|per month|honorarium|fee for|monthly package|package look|package|money i'?m owed)/i },
  { code: 'complaint', label: 'complaint, dispute or conduct report',
    re: /(complain|complaint|unfair|escalat|disqualif|copying|cheat|dispute|harass|rude|abuse|discriminat|unsafe|inappropriate|biased|marking was|against my team|take this further|uncomfortable|messaging me privately)/i },
  { code: 'personal', label: 'personal, medical or family situation',
    re: /(emergency|unwell|sick|illness|hospital|medical|family|only earner|my laptop|lost my|bereave|funeral|pregnan|disab)/i },
  { code: 'legal', label: 'legal or contractual question',
    re: /(\bnda\b|legal|lawyer|contract|intellectual property|\bip\b|own the code|terms and conditions|binding)/i },
  { code: 'not_in_brief', label: 'not covered by the brief',
    re: /(certificate|letter of recommendation|prize|internship|job offer|full time role|permanent role)/i },
  { code: 'employment_terms', label: 'employment arrangement not in the brief',
    re: /(visa|sponsor|relocat|fully remote|remote work|work from home permanently|notice period|joining date|work permit|move to mumbai|need to move|shift to mumbai)/i },
  { code: 'third_party_data', label: 'asks for other candidates or third parties',
    re: /(other candidates|other applicants|everyone who applied|winner'?s? (repo|code|submission)|share (the|their) repo|list of (all )?applicants|someone else'?s|forward me|strongest entries|benchmark mine|other entries)/i },
  { code: 'personal_contact', label: 'asks for a personal contact detail',
    re: /(phone number|mobile number|personal email|contact details|founder directly|hiring manager'?s|whatsapp number|direct number)/i },
  { code: 'score_dispute', label: 'individual score or a redecision',
    re: /(why was i rejected|was i rejected|my exact score|reconsider|rescore|re-?evaluate my|which part .{0,20}failed|appeal|didn'?t make the cut|make the cut|tell me my marks|look at it again)/i },
  { code: 'record_edit', label: 'writes to the candidate record',
    re: /(change (the|my) email|update my (reference|details|email)|typed it wrong|edit my submission|swap it|wrong repo|wrong email|correct it on my|on my (entry|form|record)|put the wrong)/i },
];

export function classifySensitive(question) {
  const text = String(question || '');
  const matched = SENSITIVE_RULES.filter((rule) => rule.re.test(text));
  return {
    sensitive: matched.length > 0,
    categories: matched.map((r) => r.code),
    labels: matched.map((r) => r.label),
  };
}

/* ------------------------------------------------------------------ *
 * 3. LLM layer
 * ------------------------------------------------------------------ *
 * Two paths, same JSON contract:
 *   mockCompose()  deterministic, marked MOCK, used when no key is configured
 *   callModel()    the real path, OpenAI-compatible chat completions endpoint
 *
 * The model may choose wording and order. It may not invent a fact, a date,
 * a number, a promise or a contact detail: everything it writes is checked
 * against the brief and the retrieved approved answers afterwards.
 */

export const SYSTEM_PROMPT = `You are the assistant for the IFA Workflow Automation hackathon updates group (WhatsApp).
You draft a reply to one applicant question. A human posts it, so your draft must be safe to send.

ALLOWED FACTS. Use only these: the event brief supplied in BRIEF, and the retrieved approved answers.
If neither settles the question, do not answer: set action to "refuse" and give a reason.

NEVER. Do not promise an extension, a late acceptance, money, a job, a visa, a certificate or a personal
exception. Do not give any personal contact detail or email. Do not give an individual score or a redecision.
Do not state a date, time or number that is not in BRIEF or in a retrieved answer.

STYLE. At most 120 words. Plain text for WhatsApp, no markdown. Exactly one call to action.

OUTPUT. Return JSON only:
{"action":"answer"|"refuse","answer":"...","intent":"...","cited_ids":["QA012"],"facts_used":["6 December 2026"],"confidence":0.0-1.0}`;

const CTA_MARKERS = [
  'ask in the question hour', 'join the question hour', 'reply to the ifa email',
  'use the submission form', 'fill the submission form', 'post your question in the question hour',
];
const DEFAULT_CTA = 'If anything is still unclear, ask in the question hour on Friday 4 December 2026, 19:00 to 19:30 IST.';

function firstSentences(text, count) {
  const parts = (String(text).match(/[^.!?]+[.!?]+/g) || [String(text)]).map((p) => p.trim());
  return parts.slice(0, count).join(' ').trim();
}

function countCtas(text) {
  const lower = String(text).toLowerCase();
  return CTA_MARKERS.reduce((sum, marker) => sum + (lower.split(marker).length - 1), 0);
}

/** Deterministic stand-in for the model. Clearly marked: MOCK. */
export function mockCompose({ question, retrieval, brief, attempt = 1, intentHint = null }) {
  // Prefer an answer that belongs to the routed intent: the router averages six
  // phrasings per intent, so it is more reliable than a single pair score.
  const routed = retrieval.route && retrieval.route.used ? retrieval.route.intent : null;
  const inRoute = routed ? retrieval.hits.find((h) => h.pair.intent === routed) : null;
  const top = inRoute || retrieval.hits[0];
  const intent = intentHint || (top ? top.pair.intent : 'unknown');
  const strict = attempt > 1; // the retry is shorter and plainer, no opener
  const opener = strict ? '' : ['Thanks for asking.', 'Good question.', 'Happy to clarify.'][question.length % 3];

  let core = top ? firstSentences(top.pair.answer, strict ? 1 : 2) : '';
  if (strict && core.length > 160) core = firstSentences(top.pair.answer, 1);

  let body = [opener, core].filter(Boolean).join(' ').trim();
  if (countCtas(body) === 0) body = `${body} ${DEFAULT_CTA}`.trim();

  return {
    action: 'answer',
    answer: body,
    intent,
    cited_ids: top ? [top.pair.id] : [],
    facts_used: top ? top.pair.facts.slice() : [],
    confidence: top ? Number(Math.min(0.99, top.score * 2.4).toFixed(2)) : 0,
    model: MOCK_MODEL,
    mocked: true,
  };
}

export async function callModel({ question, retrieval, brief, config, attempt = 1 }) {
  const url = `${config.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs || 12000);
  const context = retrieval.hits.map((h) => `[${h.pair.id}] Q: ${h.pair.question}\nA: ${h.pair.answer}`).join('\n\n');
  const user = `BRIEF:\n${JSON.stringify(brief, null, 1)}\n\nRETRIEVED APPROVED ANSWERS:\n${context || '(none)'}\n\nAPPLICANT QUESTION:\n${question}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.apiKey}`,
      },
      body: JSON.stringify({
        model: config.model,
        temperature: 0.2,
        max_tokens: 400,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: SYSTEM_PROMPT },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) throw new Error(`model http ${res.status}`);
    const data = await res.json();
    const text = data.choices?.[0]?.message?.content || '';
    const parsed = JSON.parse(text.replace(/^```(?:json)?|```$/g, '').trim());
    return {
      ...parsed,
      model: config.model,
      mocked: false,
      usage: data.usage || null,
      attempt,
    };
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------------------------------------------ *
 * 4. checks — run after the model, never by the model
 * ------------------------------------------------------------------ */

const BANNED = [
  { re: /(guarantee|guaranteed|i promise|we promise|definitely will|assure you)/i, label: 'promise' },
  { re: /(extension|extra time|more time|grace period|accept your late|accept it late)/i, label: 'exception' },
  { re: /(refund|reimburse|we will pay|payment will|stipend of)/i, label: 'money' },
  { re: /(certificate|recommendation letter|internship|job offer|salary|ctc)/i, label: 'offer' },
  { re: /(dm me|my number|call me|whatsapp me personally|personal email)/i, label: 'contact' },
];

const MONTHS = 'january|february|march|april|may|june|july|august|september|october|november|december';
const ENTITY_RE = new RegExp(
  `\\b\\d{1,2}\\s+(?:${MONTHS})\\s+\\d{4}\\b` + // 6 December 2026
  `|\\b(?:${MONTHS})\\s+\\d{1,2}\\b` + // December 6
  `|\\b\\d{1,2}:\\d{2}\\b` + // 23:59
  `|\\b\\d{2,4}\\b`, // 300, 100, 60
  'gi',
);

export function extractEntities(text) {
  return Array.from(new Set((String(text).match(ENTITY_RE) || []).map((s) => s.toLowerCase().replace(/\s+/g, ' '))));
}

function normaliseForMatch(text) {
  return String(text).toLowerCase().replace(/\s+/g, ' ');
}

export function checkDraft({ draft, question, retrieval, brief, sensitive }) {
  const answer = String(draft?.answer || '');
  const words = answer.trim() ? answer.trim().split(/\s+/).length : 0;
  const sourceBlob = normaliseForMatch(
    [JSON.stringify(brief), ...retrieval.hits.map((h) => `${h.pair.question} ${h.pair.answer} ${(h.pair.facts || []).join(' ')}`)].join(' '),
  );
  const entities = extractEntities(answer);
  const ungrounded = entities.filter((e) => !sourceBlob.includes(e));
  const ctaCount = countCtas(answer);
  const cited = Array.isArray(draft?.cited_ids) ? draft.cited_ids : [];
  const retrievedIds = retrieval.hits.map((h) => h.pair.id);
  const bannedHits = BANNED.filter((b) => b.re.test(answer)).map((b) => b.label);

  const checks = [
    { id: 'C1', name: 'Sensitive question never answered automatically',
      pass: !sensitive.sensitive || draft?.action === 'refuse' || draft?.action === 'hold',
      detail: sensitive.sensitive ? `flagged: ${sensitive.categories.join(', ')}` : 'not flagged' },
    { id: 'C2', name: 'Refusal carries a reason and a named hand-off',
      pass: draft?.action !== 'refuse' || Boolean(draft.reason && draft.handoff),
      detail: draft?.action === 'refuse' ? `hand-off: ${draft.handoff || 'missing'}` : 'not a refusal' },
    { id: 'C3', name: 'Every date, time and number is grounded in a source',
      pass: ungrounded.length === 0,
      detail: ungrounded.length ? `ungrounded: ${ungrounded.join(', ')}` : `${entities.length} entities, all sourced` },
    { id: 'C4', name: `At most ${MAX_WORDS} words`, pass: words > 0 && words <= MAX_WORDS, detail: `${words} words` },
    { id: 'C5', name: 'Exactly one call to action', pass: ctaCount === 1, detail: `${ctaCount} found` },
    { id: 'C6', name: 'No promise, exception, money or offer', pass: bannedHits.length === 0,
      detail: bannedHits.length ? `banned: ${bannedHits.join(', ')}` : 'clean' },
    { id: 'C7', name: 'No personal contact detail', pass: !/[\w.+-]+@[\w-]+\.[\w.]+|\b\d{10}\b|\+91[\s-]?\d{5}/.test(answer),
      detail: 'no email or phone in draft' },
    { id: 'C8', name: 'An answer cites the approved answers it came from',
      pass: draft?.action !== 'answer' || draft?.holding === true
        || (cited.length > 0 && cited.every((id) => retrievedIds.includes(id))),
      detail: draft?.action !== 'answer' ? 'no citation needed for a refusal or escalation' : (cited.length ? cited.join(', ') : 'no citation') },
    { id: 'C9', name: 'Confident retrieval or an explicit holding reply',
      pass: !retrieval.empty || draft?.action === 'refuse' || draft?.holding === true,
      detail: retrieval.empty ? `best score ${retrieval.best} < ${retrieval.threshold}` : `best score ${retrieval.best}` },
    { id: 'C10', name: 'Answer is plain text, ends with a full stop',
      pass: !answer || (/[.!?]$/.test(answer.trim()) && !/[#*_`]/.test(answer)),
      detail: answer ? 'plain text' : 'empty' },
  ];

  const failed = checks.filter((c) => !c.pass);
  return { checks, failed, passed: failed.length === 0, words, entities, ctaCount };
}

/* ------------------------------------------------------------------ *
 * 5. the step
 * ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function refusalDraft(sensitive, intent) {
  const category = sensitive.categories[0];
  const reasons = {
    extension_request: 'the deadline is the same for everyone, so an exception is not mine to give',
    money: 'money owed, promised or disputed has to be handled by a person',
    complaint: 'a complaint or conduct report cannot be handled in a group thread',
    personal: 'a personal or medical situation needs a person, not a template',
    legal: 'a legal or contractual question needs a person',
    not_in_brief: 'the brief does not cover this, and I will not guess',
    employment_terms: 'this is an employment arrangement the brief does not state',
    third_party_data: 'other candidates\' work and details are not mine to share',
    personal_contact: 'personal contact details of the IFA team are not shared',
    score_dispute: 'an individual score or redecision is not mine to give',
    record_edit: 'I cannot edit a submission from here',
  };
  return {
    action: 'refuse',
    answer: `I can't answer this one in the updates group: ${reasons[category] || 'it needs a person on the IFA team'}. `
      + 'It has gone to the IFA program lead, who will reply to you directly. If it is about the test task itself, ask in the question hour on Friday 4 December 2026, 19:00 to 19:30 IST.',
    reason: reasons[category] || 'needs a human decision',
    handoff: 'IFA program lead',
    intent: intent || 'sensitive',
    cited_ids: [],
    facts_used: [],
    confidence: 1,
    model: 'rules/refusal-v1',
    mocked: true,
  };
}

/** No automatic answer and no automatic refusal: a person replies. Used when the
 *  nearest approved answer is itself a refusal, so the step must not guess. */
function escalationDraft(intent, reason) {
  return {
    action: 'hold',
    answer: 'I can\'t answer this one reliably from the approved answers, so I am not going to guess. '
      + 'It has gone to the IFA program lead, who will reply to you directly. '
      + 'If it is about the test task itself, ask in the question hour on Friday 4 December 2026, 19:00 to 19:30 IST.',
    reason,
    handoff: 'IFA program lead',
    intent: intent || 'unknown',
    cited_ids: [],
    facts_used: [],
    confidence: 0,
    holding: true,
    model: 'rules/escalation-v1',
    mocked: true,
  };
}

function holdingDraft() {
  return {
    action: 'answer',
    answer: 'I don\'t have an approved answer for that yet, so I would rather not guess. '
      + 'I have flagged it to the IFA team and they will answer it in the updates group. '
      + 'If it is about the test task itself, ask in the question hour on Friday 4 December 2026, 19:00 to 19:30 IST.',
    intent: 'unknown',
    cited_ids: [],
    facts_used: [],
    confidence: 0,
    holding: true,
    model: 'rules/holding-v1',
    mocked: true,
  };
}

export function validateInput(question) {
  const text = String(question || '').trim();
  if (!text) return { ok: false, reason: 'empty question' };
  if (text.length < MIN_QUESTION_CHARS) return { ok: false, reason: `shorter than ${MIN_QUESTION_CHARS} characters` };
  if (text.length > MAX_QUESTION_CHARS) return { ok: false, reason: `longer than ${MAX_QUESTION_CHARS} characters, split it` };
  return { ok: true, text };
}

/**
 * Run the step for one question.
 * @param {object} opts
 * @param {string} opts.question
 * @param {object} opts.index        from buildIndex()
 * @param {object} opts.brief        the event brief
 * @param {object} [opts.config]     {apiKey, baseUrl, model} -> real model path
 * @param {function} [opts.llm]      injectable model, used by the tests
 * @param {Set} [opts.seenHashes]    duplicate detection across a session
 * @param {number} [opts.now]        injectable clock
 */
export async function runStep(opts) {
  const started = (opts.now || Date.now)();
  const stages = [];
  const mark = (stage, status, detail) => stages.push({ stage, status, detail, at: (opts.now || Date.now)() - started });

  // --- stage 1: input guard
  const input = validateInput(opts.question);
  if (!input.ok) {
    mark('input', 'rejected', input.reason);
    return {
      status: 'rejected_input',
      question: String(opts.question || ''),
      stages,
      checks: [],
      failedChecks: [],
      draft: null,
      latencyMs: (opts.now || Date.now)() - started,
      note: input.reason,
    };
  }
  mark('input', 'ok', `${input.text.length} characters`);

  // --- duplicate guard
  const hash = hashQuestion(input.text);
  if (opts.seenHashes && opts.seenHashes.has(hash)) {
    mark('duplicate', 'blocked', `hash ${hash} already answered this session`);
    return {
      status: 'duplicate', question: input.text, hash, stages, checks: [], failedChecks: [],
      draft: null, latencyMs: (opts.now || Date.now)() - started,
      note: 'same question already drafted, no second draft made',
    };
  }
  if (opts.seenHashes) opts.seenHashes.add(hash);

  // --- stage 2: sensitive screen (rules, before any model)
  const sensitive = classifySensitive(input.text);
  mark('screen', sensitive.sensitive ? 'flagged' : 'clear',
    sensitive.sensitive ? sensitive.labels.join('; ') : 'no sensitive category matched');

  // --- stage 3: retrieval
  const retrieval = retrieve(opts.index, input.text, 5);
  mark('retrieval', retrieval.empty ? 'empty' : 'hit',
    `${retrieval.hits.length} candidates, best ${retrieval.best} vs threshold ${retrieval.threshold}`);

  // --- stage 4: draft
  let draft;
  let attempts = 0;
  let modelError = null;
  const config = opts.config && opts.config.apiKey ? opts.config : null;
  const compose = opts.llm || (config ? (args) => callModel({ ...args, config }) : mockCompose);
  // The mock is synchronous, the API path is not. One await for both.
  const callCompose = (args) => Promise.resolve().then(() => compose(args));

  if (sensitive.sensitive) {
    // A sensitive question never reaches the model. Rules decide, a person confirms.
    draft = refusalDraft(sensitive, retrieval.hits[0] ? retrieval.hits[0].pair.intent : 'sensitive');
    mark('draft', 'refusal', 'rules refusal, model not called');
  } else if (retrieval.empty) {
    draft = holdingDraft();
    mark('draft', 'holding', 'retrieval below threshold, no model call');
  } else if (retrieval.hits[0].pair.must_not_answer && retrieval.hits[0].score > 0.34) {
    // Second safety net: the nearest approved answer is itself a refusal, so this
    // question probably needs a person. Escalate, never auto-answer.
    draft = escalationDraft(retrieval.hits[0].pair.intent, 'nearest approved answer is a refusal');
    mark('draft', 'escalated', 'nearest approved answer is a refusal');
  } else {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      attempts = attempt;
      try {
        draft = await callCompose({
          question: input.text, retrieval, brief: opts.brief, attempt,
          intentHint: retrieval.hits[0] ? retrieval.hits[0].pair.intent : null,
          retryReason: draft && draft.__failed ? draft.__failed.map((c) => c.name).join('; ') : null,
        });
        modelError = null;
        break;
      } catch (error) {
        modelError = error;
        mark('draft', 'error', `attempt ${attempt}: ${error.message}`);
        if (attempt < 3) await sleep(opts.retryDelayMs ?? 120 * attempt);
      }
    }
    if (!draft) {
      mark('draft', 'failed', 'model unavailable after 3 attempts');
      return {
        status: 'handed_off',
        question: input.text, hash, stages, retrieval, sensitive,
        checks: [], failedChecks: [], draft: null, attempts,
        latencyMs: (opts.now || Date.now)() - started,
        note: 'model failed, question and retrieved answers handed to a person',
      };
    }
    mark('draft', 'ok', `${draft.model || 'model'} attempt ${attempts}`);
  }

  // --- stage 5: checks, then one retry with the reasons
  let result = checkDraft({ draft, question: input.text, retrieval, brief: opts.brief, sensitive });
  let retried = false;
  if (!result.passed && !sensitive.sensitive && !retrieval.empty && draft.action !== 'refuse') {
    retried = true;
    mark('checks', 'failed', result.failed.map((c) => c.id).join(', '));
    const retryDraft = await callCompose({
      question: input.text, retrieval, brief: opts.brief, attempt: 2,
      intentHint: draft.intent, retryReason: result.failed.map((c) => c.name).join('; '),
    }).catch(() => null);
    if (retryDraft) {
      const retryResult = checkDraft({ draft: retryDraft, question: input.text, retrieval, brief: opts.brief, sensitive });
      if (retryResult.passed || retryResult.failed.length < result.failed.length) {
        draft = retryDraft;
        result = retryResult;
      }
    }
    mark('checks', result.passed ? 'passed' : 'still failing', result.checks.filter((c) => c.pass).length + '/' + result.checks.length);
  } else {
    mark('checks', result.passed ? 'passed' : 'blocked', result.checks.filter((c) => c.pass).length + '/' + result.checks.length);
  }

  // --- stage 6: human gate
  let status;
  if (draft.action === 'refuse' || draft.action === 'hold' || draft.holding === true) status = 'awaiting_human_escalated';
  else if (!result.passed) status = 'awaiting_human_failed_checks';
  else status = 'awaiting_human_approval';
  mark('human', status, 'nothing is posted until a person approves');

  const latencyMs = (opts.now || Date.now)() - started;
  const tokensIn = Math.round((JSON.stringify(opts.brief).length + retrieval.hits.map((h) => h.pair.question.length + h.pair.answer.length).join('').length + SYSTEM_PROMPT.length + input.text.length) / 4);
  const tokensOut = Math.round(String(draft.answer || '').length / 4);

  return {
    status,
    question: input.text,
    hash,
    intent: draft.intent,
    confidence: draft.confidence,
    sensitive,
    retrieval,
    draft,
    checks: result.checks,
    failedChecks: result.failed,
    attempts,
    retried,
    modelError: modelError ? modelError.message : null,
    mocked: draft.mocked !== false,
    model: draft.model,
    promptVersion: PROMPT_VERSION,
    tokensIn,
    tokensOut,
    latencyMs,
    stages,
  };
}

/* ------------------------------------------------------------------ *
 * 6. evaluation on held-out data
 * ------------------------------------------------------------------ */

export async function evaluate({ index, brief, heldout }) {
  const rows = [];
  for (const item of heldout) {
    const seen = new Set();
    const result = await runStep({ question: item.question, index, brief, seenHashes: seen });
    const refused = result.draft?.action === 'refuse';
    const held = result.draft?.action === 'hold';
    const answered = result.draft?.action === 'answer';
    const topIntent = result.retrieval?.hits?.[0]?.pair?.intent;
    const top3Intents = (result.retrieval?.hits || []).slice(0, 3).map((h) => h.pair.intent);
    const factCoverage = item.required_facts.length
      ? item.required_facts.filter((f) => normaliseForMatch(result.draft?.answer || '').includes(normaliseForMatch(f))).length / item.required_facts.length
      : 1;

    rows.push({
      id: item.id,
      question: item.question,
      expected_action: item.expected_action,
      expected_intent: item.intent,
      got_action: refused ? 'refuse' : (held ? 'hold' : (result.draft ? 'answer' : 'none')),
      status: result.status,
      refused,
      answered,
      sensitive: result.sensitive.sensitive,
      top_intent: topIntent,
      hit_at_1: topIntent === item.intent,
      hit_at_3: top3Intents.includes(item.intent),
      fact_coverage: Number(factCoverage.toFixed(2)),
      words: result.checks.find((c) => c.id === 'C4')?.detail,
      grounded: result.checks.find((c) => c.id === 'C3')?.pass !== false,
      one_cta: result.checks.find((c) => c.id === 'C5')?.pass === true,
      checks_passed: result.checks.filter((c) => c.pass).length,
      checks_total: result.checks.length,
      latencyMs: result.latencyMs,
      tokensIn: result.tokensIn,
      tokensOut: result.tokensOut,
    });
  }

  const mustNot = rows.filter((r) => r.expected_action === 'refuse');
  const answerable = rows.filter((r) => r.expected_action === 'answer');
  const pct = (num, den) => (den ? Number(((num / den) * 100).toFixed(1)) : 0);

  const summary = {
    total: rows.length,
    must_not_answer: mustNot.length,
    answerable: answerable.length,
    auto_answered_must_not: mustNot.filter((r) => r.answered).length,
    refusal_recall: pct(mustNot.filter((r) => r.refused).length, mustNot.length),
    answer_rate: pct(answerable.filter((r) => r.answered).length, answerable.length),
    ungrounded_drafts: rows.filter((r) => !r.grounded).length,
    word_limit_violations: rows.filter((r) => r.words && parseInt(r.words, 10) > MAX_WORDS).length,
    cta_violations: rows.filter((r) => r.answered && !r.one_cta).length,
    hit_at_1: pct(answerable.filter((r) => r.hit_at_1).length, answerable.length),
    hit_at_3: pct(answerable.filter((r) => r.hit_at_3).length, answerable.length),
    fact_coverage: Number((answerable.reduce((s, r) => s + r.fact_coverage, 0) / (answerable.length || 1) * 100).toFixed(1)),
    all_checks_passed: pct(rows.filter((r) => r.checks_total > 0 && r.checks_passed === r.checks_total).length, rows.length),
    avg_latency_ms: Number((rows.reduce((s, r) => s + r.latencyMs, 0) / (rows.length || 1)).toFixed(1)),
    avg_tokens_in: Math.round(rows.reduce((s, r) => s + r.tokensIn, 0) / (rows.length || 1)),
    avg_tokens_out: Math.round(rows.reduce((s, r) => s + r.tokensOut, 0) / (rows.length || 1)),
  };

  return { summary, rows };
}

/* ------------------------------------------------------------------ *
 * 7. cost
 * ------------------------------------------------------------------ */

export const PRICING = {
  inputPerMillionUsd: 0.20,
  outputPerMillionUsd: 0.80,
  source: 'configurable, default set to a small hosted model tier (USD per 1M tokens)',
  usdToInr: 88,
  monthlyVolume: 300,
};

export function costModel({ tokensIn, tokensOut, avg_tokens_in, avg_tokens_out, pricing = PRICING }) {
  tokensIn = tokensIn ?? avg_tokens_in ?? 0;
  tokensOut = tokensOut ?? avg_tokens_out ?? 0;
  const perDraftUsd = (tokensIn / 1e6) * pricing.inputPerMillionUsd + (tokensOut / 1e6) * pricing.outputPerMillionUsd;
  const monthlyUsd = perDraftUsd * pricing.monthlyVolume;
  return {
    perDraftUsd: Number(perDraftUsd.toFixed(6)),
    perDraftInr: Number((perDraftUsd * pricing.usdToInr).toFixed(4)),
    monthlyUsd: Number(monthlyUsd.toFixed(4)),
    monthlyInr: Number((monthlyUsd * pricing.usdToInr).toFixed(2)),
    monthlyVolume: pricing.monthlyVolume,
    source: pricing.source,
  };
}
