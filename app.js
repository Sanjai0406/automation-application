/**
 * UI for step B1. All logic lives in ../src/pipeline.js; this file only
 * collects input, renders what the step returned, and records the human decision.
 */

import * as P from '../src/pipeline.js';
import { runTests } from '../src/tests.js';

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

const KEY_RUNS = 'wfa0137.runs';
const KEY_TOUCH = 'wfa0137.touchpoints';
const KEY_NOTES = 'wfa0137.notes';

const state = {
  pairs: [],
  heldout: [],
  brief: null,
  index: null,
  config: null,
  current: null,
  seenHashes: new Set(),
  runs: [],
  touchpoints: [],
  estimate: null,
};

const EXAMPLES = [
  { text: 'When is the test task deadline?', kind: 'answer' },
  { text: 'Can you extend the deadline for me by two days?', kind: 'refuse' },
  { text: 'How long can the video be?', kind: 'answer' },
  { text: 'Do you have a canteen at the Pune office?', kind: 'hold' },
  { text: 'Is a private repo fine, or does it have to be public?', kind: 'answer' },
  { text: 'I have a family emergency, can you make an exception for me?', kind: 'refuse' },
];

const STAGE_LABEL = {
  input: 'Input guard',
  duplicate: 'Duplicate check',
  screen: 'Sensitive screen',
  retrieval: 'Retrieval',
  draft: 'Draft (model or rules)',
  checks: 'Checks',
  human: 'Human gate',
};

const STATUS_LABEL = {
  awaiting_human_approval: 'awaiting approval',
  awaiting_human_escalated: 'escalated to a person',
  awaiting_human_failed_checks: 'checks failed, needs a person',
  handed_off: 'handed off',
  duplicate: 'duplicate',
  rejected_input: 'rejected',
};

/* ------------------------------------------------------------------ *
 * storage
 * ------------------------------------------------------------------ */

function load(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* private mode: the app still works, it just forgets */
  }
}

function download(filename, text, type = 'text/plain;charset=utf-8') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
const toCsv = (headers, rows) => [headers.join(','), ...rows.map((r) => r.map(csvCell).join(','))].join('\n');

/* ------------------------------------------------------------------ *
 * tiny markdown renderer (headings, lists, tables, fences, bold, code)
 * ------------------------------------------------------------------ */

function escapeHtml(text) {
  return String(text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function inline(text) {
  return escapeHtml(text)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|\s)\*([^*]+)\*/g, '$1<i>$2</i>');
}

function renderMarkdown(md) {
  const lines = String(md).split('\n');
  const out = [];
  let list = null;
  let fence = null;
  let table = null;

  const closeList = () => { if (list) { out.push(`</${list}>`); list = null; } };
  const closeTable = () => {
    if (!table) return;
    const [head, ...body] = table;
    out.push('<table><thead><tr>' + head.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>');
    for (const row of body) out.push('<tr>' + row.map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>');
    out.push('</tbody></table>');
    table = null;
  };

  for (const line of lines) {
    if (fence !== null) {
      if (line.trim().startsWith('```')) { out.push(`<pre><code>${escapeHtml(fence.join('\n'))}</code></pre>`); fence = null; }
      else fence.push(line);
      continue;
    }
    if (line.trim().startsWith('```')) { closeList(); closeTable(); fence = []; continue; }

    const isTable = /^\s*\|.*\|\s*$/.test(line);
    if (isTable) {
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (/^:?-{2,}:?$/.test(cells[0] || '')) continue;
      if (!table) { closeList(); table = []; }
      table.push(cells);
      continue;
    }
    if (table) closeTable();

    const heading = line.match(/^(#{1,4})\s+(.*)$/);
    if (heading) { closeList(); out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`); continue; }

    const ordered = line.match(/^\s*\d+\.\s+(.*)$/);
    const bullet = line.match(/^\s*[-*]\s+(.*)$/);
    if (ordered || bullet) {
      const tag = ordered ? 'ol' : 'ul';
      if (list !== tag) { closeList(); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${inline((ordered || bullet)[1])}</li>`);
      continue;
    }
    if (!line.trim()) { closeList(); continue; }
    if (line.startsWith('> ')) { closeList(); out.push(`<blockquote>${inline(line.slice(2))}</blockquote>`); continue; }
    closeList();
    out.push(`<p>${inline(line)}</p>`);
  }
  closeList();
  closeTable();
  return out.join('\n');
}

/* ------------------------------------------------------------------ *
 * boot
 * ------------------------------------------------------------------ */

async function boot() {
  wireTabs();
  wireSettings();
  state.runs = load(KEY_RUNS, []);
  state.touchpoints = load(KEY_TOUCH, seedTouchpoints());
  renderLog();
  renderTouchpoints();
  renderExamples();

  try {
    const [qa, heldout, brief] = await Promise.all([
      fetch('data/past_qa.json').then((r) => r.json()),
      fetch('data/heldout.json').then((r) => r.json()),
      fetch('data/brief.json').then((r) => r.json()),
    ]);
    state.pairs = qa.pairs;
    state.heldout = heldout.questions;
    state.brief = brief;
    state.index = P.buildIndex(state.pairs);
    $('#footMeta').textContent = `${state.pairs.length} approved answers · ${state.heldout.length} held-out questions · seed ${qa.seed}`;

    // The evaluation runs once on load, so the numbers on screen are always the
    // measured ones rather than a claim written into the page.
    try {
      const { summary, rows } = await P.evaluate({ index: state.index, brief: state.brief, heldout: state.heldout });
      applyEvaluation(summary, rows);
    } catch { /* the button still works */ }
    wireDesk();
  } catch (error) {
    $('#resultEmpty').innerHTML = `<p><b>Could not load the data files.</b></p><p class="small">${escapeHtml(error.message)}. Serve this folder over HTTP (not file://) so <code>fetch</code> can read <code>data/*.json</code>.</p>`;
  }
}

function seedTouchpoints() {
  return [
    {
      id: 'P01', received_at: '2026-12-03 10:00', channel: 'email', sender: 'IFA',
      content: 'Test task released to everyone at the same time',
      asked_you_to: 'Build one step at full depth and submit by Sunday 6 December 2026, 23:59 IST',
      you_did: 'Read the brief, noted the deadline and the scoring axes',
      your_state_after: 'In the test task, not yet submitted',
      automation_design: 'Trigger: an email arrives from the IFA address. Data: the PDF, the reference code, the deadline. Automate: parsing the key dates into a personal deadline calendar; keep human: choosing which Part B option to build. Why: dates are structured and safe to parse, judgement is not.',
      what_could_go_wrong: 'The email arrives in spam or with a broken attachment, and the candidate never starts. Catch: a reminder at T+24h if the repo is still empty, plus a check that the PDF opens.',
    },
    {
      id: 'P02', received_at: '2026-12-04 19:00', channel: 'Zoom (question hour)', sender: 'IFA',
      content: 'Optional question hour, recorded for those who miss it',
      asked_you_to: 'Bring questions, or watch the recording later',
      you_did: 'Watched the recording, noted the answers on repo privacy and the video',
      your_state_after: 'Questions closed, building',
      automation_design: 'Trigger: the recording link is posted. Data: the transcript. Automate: transcribe, tag each answer to the section of the brief it clarifies, and append a FAQ page. Keep human: publishing the FAQ. Why: a transcript is cheap and searchable; an answer that changes a rule must be approved.',
      what_could_go_wrong: 'A spoken answer contradicts the written brief. Catch: every transcript answer is diffed against the brief fact it touches, and a conflict is flagged to a person before the FAQ is published.',
    },
    {
      id: 'P03', received_at: '2026-12-06 23:59', channel: 'Google Form', sender: 'IFA',
      content: 'Submission form closes: repo, video, reference code, hours, AI use',
      asked_you_to: 'Submit the form before the deadline',
      you_did: 'Submitted the form and kept a screenshot of the confirmation',
      your_state_after: 'Submitted, waiting for selection results on 8 December',
      automation_design: 'Trigger: the form response is written. Data: the response row plus the repo and video links. Automate: check the five hard gates within a minute and email the candidate the result. Keep human: any rejection. Why: gates are mechanical and checkable by code; a rejection has consequences.',
      what_could_go_wrong: 'The form accepts a response but the sheet write fails, so the candidate looks absent. Catch: reconcile the form responses against the sheet count and alert when they differ.',
    },
    {
      id: 'P04', received_at: '2026-12-03 10:05', channel: 'WhatsApp', sender: 'IFA',
      content: 'Group description: answers that matter for everyone are posted here',
      asked_you_to: 'Read the group, do not ask individual questions in it',
      you_did: 'Read the description and muted the group after the question hour',
      your_state_after: 'In the updates group',
      automation_design: 'Trigger: a new message in the group. Data: the message, the brief, 300 past approved answers. Automate: draft an answer for questions the brief settles. Keep human: every post. Why: this is step B1 itself.',
      what_could_go_wrong: 'A question about money or a personal situation gets a template answer. Catch: the sensitive screen runs before the model, and a refusal always goes to a named person.',
    },
  ];
}

/* ------------------------------------------------------------------ *
 * tabs
 * ------------------------------------------------------------------ */

function wireTabs() {
  const activate = (name) => {
    $$('.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    $$('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${name}`));
    if (name === 'log') renderLog();
    if (name === 'touchpoints') renderTouchpoints();
    if (name === 'spec') loadSpec();
    if (name === 'design') renderCost();
  };
  $$('.tabs button').forEach((button) => button.addEventListener('click', () => {
    activate(button.dataset.tab);
    history.replaceState(null, '', `#${button.dataset.tab}`);
  }));
  const initial = location.hash.replace('#', '');
  if (initial && $(`#tab-${initial}`)) activate(initial);
}

/* ------------------------------------------------------------------ *
 * settings
 * ------------------------------------------------------------------ */

function wireSettings() {
  const dialog = $('#settingsDialog');
  $('#openSettings').addEventListener('click', () => {
    const cfg = state.config || {};
    $('#cfgBaseUrl').value = cfg.baseUrl || '';
    $('#cfgModel').value = cfg.model || '';
    $('#cfgKey').value = cfg.apiKey || '';
    dialog.showModal();
  });
  $('#saveKey').addEventListener('click', (event) => {
    event.preventDefault();
    const baseUrl = $('#cfgBaseUrl').value.trim();
    const model = $('#cfgModel').value.trim();
    const apiKey = $('#cfgKey').value.trim();
    if (!baseUrl || !model || !apiKey) {
      $('#settingsNote').textContent = 'Base URL, model and key are all needed for the live path.';
      return;
    }
    state.config = { baseUrl, model, apiKey, timeoutMs: 12000 };
    sessionStorage.setItem('wfa0137.cfg', JSON.stringify(state.config));
    $('#modelPill').textContent = `live · ${model}`;
    $('#modelPill').classList.add('live');
    dialog.close();
  });
  $('#clearKey').addEventListener('click', (event) => {
    event.preventDefault();
    state.config = null;
    sessionStorage.removeItem('wfa0137.cfg');
    $('#modelPill').textContent = 'mock model';
    $('#modelPill').classList.remove('live');
    $('#cfgKey').value = '';
    dialog.close();
  });

  try {
    const saved = sessionStorage.getItem('wfa0137.cfg');
    if (saved) {
      state.config = JSON.parse(saved);
      $('#modelPill').textContent = `live · ${state.config.model}`;
      $('#modelPill').classList.add('live');
    }
  } catch { /* ignore */ }
}

/* ------------------------------------------------------------------ *
 * desk
 * ------------------------------------------------------------------ */

function renderExamples() {
  const wrap = $('#examples');
  wrap.innerHTML = '';
  for (const example of EXAMPLES) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = example.text;
    chip.title = `Expected: ${example.kind}`;
    chip.addEventListener('click', () => {
      $('#q').value = example.text;
      updateMeta();
      $('#q').focus();
    });
    wrap.appendChild(chip);
  }
}

function updateMeta() {
  const q = $('#q').value;
  $('#qmeta').textContent = `${q.length} / 1500 characters`;
}

function wireDesk() {
  $('#q').addEventListener('input', updateMeta);
  $('#q').addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') runStep();
  });
  $('#run').addEventListener('click', runStep);
  $$('#gate button[data-decision]').forEach((button) => {
    button.addEventListener('click', () => decide(button.dataset.decision));
  });
  updateMeta();
}

async function runStep() {
  const question = $('#q').value;
  const button = $('#run');
  button.disabled = true;
  button.textContent = 'Running…';

  const failure = $('#simulateFailure').checked;
  const llm = failure
    ? () => { throw new Error('simulated upstream 503'); }
    : undefined;

  try {
    const result = await P.runStep({
      question,
      index: state.index,
      brief: state.brief,
      config: state.config,
      seenHashes: state.seenHashes,
      llm,
      retryDelayMs: 80,
    });
    state.current = result;
    renderTrace(result);
    renderResult(result);
  } catch (error) {
    $('#resultEmpty').hidden = false;
    $('#resultBody').hidden = true;
    $('#resultEmpty').innerHTML = `<p><b>The step threw.</b></p><p class="small">${escapeHtml(error.message)}</p>`;
  } finally {
    button.disabled = false;
    button.textContent = 'Run step';
  }
}

function renderTrace(result) {
  const list = $('#trace');
  list.innerHTML = '';
  $('#traceMeta').textContent = `${result.latencyMs} ms · ${result.stages.length} stages`;

  for (const stage of result.stages) {
    const li = document.createElement('li');
    const status = stage.status;
    li.className = ['ok', 'warn', 'bad'][['ok', 'hit', 'passed', 'clear', 'refusal', 'holding', 'escalated'].includes(status) ? 0
      : ['failed', 'error', 'blocked', 'rejected'].includes(status) ? 2 : 1];
    li.innerHTML = `
      <div class="t-head">
        <span class="t-name">${escapeHtml(STAGE_LABEL[stage.stage] || stage.stage)}</span>
        <span class="t-status">${escapeHtml(status)}</span>
        <span class="t-ms">+${stage.at} ms</span>
      </div>
      <div class="t-detail">${escapeHtml(stage.detail || '')}</div>`;
    list.appendChild(li);
  }

  if (result.retrieval && result.retrieval.hits.length) {
    const li = document.createElement('li');
    li.className = 'ok';
    const route = result.retrieval.route;
    li.innerHTML = `
      <div class="t-head"><span class="t-name">Top matches</span><span class="t-status">${route && route.used ? `routed to ${escapeHtml(route.intent)} (${route.score})` : 'no confident route'}</span></div>
      <div class="t-detail">${result.retrieval.hits.slice(0, 3).map((h) => `${escapeHtml(h.pair.id)} ${h.score.toFixed(3)} · ${escapeHtml(h.pair.intent)}`).join('<br>')}</div>`;
    list.appendChild(li);
  }
}

function renderResult(result) {
  $('#resultEmpty').hidden = true;
  $('#resultBody').hidden = false;

  const draft = result.draft;
  const action = draft ? draft.action : 'none';
  const badge = $('#statusBadge');
  badge.className = `badge ${action === 'answer' ? 'answer' : action === 'refuse' ? 'refuse' : action === 'hold' ? 'hold' : 'duplicate'}`;
  badge.textContent = draft ? (action === 'answer' ? 'answer' : action === 'refuse' ? 'refusal' : 'escalate') : result.status.replace(/_/g, ' ');

  const bubble = $('#draftText');
  bubble.className = `bubble ${action === 'refuse' || action === 'hold' ? 'refuse' : ''}`;

  if (!draft) {
    bubble.textContent = result.status === 'duplicate'
      ? 'This question was already drafted in this session, so no second draft was made. See the run log for the first one.'
      : result.status === 'handed_off'
        ? 'The model did not respond after three attempts. The question and the retrieved approved answers were handed to a person; nothing was drafted.'
        : `Input rejected: ${result.note || result.status}.`;
    $('#draftMeta').textContent = `${result.status} · ${result.latencyMs} ms`;
    $('#factsRow').innerHTML = '';
    $('#sources').innerHTML = (result.retrieval?.hits || []).map(sourceItem).join('') || '<li class="small">No retrieved answers.</li>';
    $('#checks').innerHTML = '<li class="pass"><span class="cid">—</span><span class="mark">·</span><span>No checks to run on this outcome.</span></li>';
    $('#checksScore').textContent = '';
    $('#gate').hidden = true;
    return;
  }

  bubble.textContent = draft.answer;
  $('#draftMeta').textContent = [
    `intent ${draft.intent}`,
    `confidence ${draft.confidence ?? 0}`,
    `model ${draft.model || result.model}`,
    `${result.tokensIn}→${result.tokensOut} tokens`,
    `${result.latencyMs} ms`,
    result.retried ? 'one retry' : null,
  ].filter(Boolean).join(' · ');

  $('#factsRow').innerHTML = (draft.facts_used || []).length
    ? draft.facts_used.map((f) => `<span class="fact">fact · <b>${escapeHtml(f)}</b></span>`).join('')
    : '<span class="fact">no fact asserted</span>';

  const hits = result.retrieval?.hits || [];
  $('#sources').innerHTML = hits.length ? hits.map(sourceItem).join('') : '<li class="small">Retrieval returned nothing above the threshold.</li>';
  $('#sourcesBox').open = !result.sensitive.sensitive;

  const checks = result.checks || [];
  $('#checks').innerHTML = checks.map((check) => `
    <li class="${check.pass ? 'pass' : 'fail'}">
      <span class="cid">${check.id}</span>
      <span class="mark">${check.pass ? '✓' : '✕'}</span>
      <span>${escapeHtml(check.name)}<span class="cdetail">${escapeHtml(check.detail)}</span></span>
    </li>`).join('');
  const passed = checks.filter((c) => c.pass).length;
  $('#checksScore').textContent = `${passed} / ${checks.length} passed`;

  const gate = $('#gate');
  gate.hidden = false;
  $('#editText').value = draft.answer;
  $('#decisionNote').textContent = '';
  $('#decisionNote').className = 'small decision';

  const notes = {
    awaiting_human_approval: 'Every draft waits here. Approving copies the message to the clipboard so a person can paste it into the group; nothing is sent by this app.',
    awaiting_human_escalated: 'This one is not answerable by the step. It goes to the IFA program lead, and the group should see only the short holding line, if anything.',
    awaiting_human_failed_checks: 'A check failed twice. Read the failed checks before doing anything with this draft.',
  };
  $('#gateNote').textContent = notes[result.status] || 'A person decides what happens next.';
  $('#gateNote').classList.add('small');
}

function sourceItem(hit) {
  const flag = hit.pair.must_not_answer ? ' · refusal example' : '';
  return `<li>
    <div class="src-head"><span>${escapeHtml(hit.pair.id)}</span><span>${hit.score.toFixed(3)}</span><span>${escapeHtml(hit.pair.intent)}${flag}</span></div>
    <div class="src-q">${escapeHtml(hit.pair.question)}</div>
    <div class="src-a">${escapeHtml(hit.pair.answer)}</div>
  </li>`;
}

async function decide(decision) {
  const result = state.current;
  if (!result || !result.draft) return;
  const edited = $('#editText').value.trim();
  const final = decision === 'edited' ? edited : result.draft.answer;
  const changed = decision === 'edited' && edited !== result.draft.answer;

  const record = {
    run_id: `R-${String(state.runs.length + 1).padStart(4, '0')}`,
    at: new Date().toISOString(),
    question: result.question,
    hash: result.hash,
    status: result.status,
    action: result.draft.action,
    intent: result.draft.intent,
    confidence: result.draft.confidence,
    model: result.draft.model,
    prompt_version: result.promptVersion,
    retrieved: (result.retrieval?.hits || []).map((h) => ({ id: h.pair.id, score: Number(h.score.toFixed(3)) })),
    checks_passed: (result.checks || []).filter((c) => c.pass).length,
    checks_total: (result.checks || []).length,
    failed: (result.failedChecks || []).map((c) => c.id),
    tokens_in: result.tokensIn,
    tokens_out: result.tokensOut,
    latency_ms: result.latencyMs,
    decision,
    edited: changed,
    draft: result.draft.answer,
    final,
  };
  state.runs.push(record);
  save(KEY_RUNS, state.runs);
  renderLog();

  const note = $('#decisionNote');
  note.className = 'small decision done';
  if (decision === 'rejected') note.textContent = `Logged ${record.run_id} as rejected. Nothing was posted.`;
  else if (decision === 'escalated') note.textContent = `Logged ${record.run_id} as escalated to the IFA program lead.`;
  else {
    try {
      await navigator.clipboard.writeText(final);
      note.textContent = `Logged ${record.run_id}. Copied to the clipboard, paste it into the group when you are ready.`;
    } catch {
      note.textContent = `Logged ${record.run_id}. Clipboard is blocked in this browser, copy the text above.`;
    }
  }
}

/* ------------------------------------------------------------------ *
 * evaluation
 * ------------------------------------------------------------------ */

async function runEvaluation() {
  const button = $('#runEval');
  button.disabled = true;
  button.textContent = 'Running 40 questions…';
  $('#metrics').innerHTML = '<p class="hint">Running…</p>';
  try {
    const { summary, rows } = await P.evaluate({ index: state.index, brief: state.brief, heldout: state.heldout });
    applyEvaluation(summary, rows);
  } catch (error) {
    $('#metrics').innerHTML = `<p class="hint">Evaluation failed: ${escapeHtml(error.message)}</p>`;
  } finally {
    button.disabled = false;
    button.textContent = 'Run on 40 held-out questions';
  }
}

function applyEvaluation(summary, rows) {
  state.evalSummary = summary;
  renderMetrics(summary);
  renderEvalTable(rows);
  renderCost(summary);
}

function renderMetrics(summary) {
  const cards = [
    { k: 'sensitive questions answered automatically', v: summary.auto_answered_must_not, good: summary.auto_answered_must_not === 0 },
    { k: 'refusal recall on must-not-answer', v: `${summary.refusal_recall}%`, good: summary.refusal_recall >= 90 },
    { k: 'drafts with an unsourced date or number', v: summary.ungrounded_drafts, good: summary.ungrounded_drafts === 0 },
    { k: 'word-limit violations', v: summary.word_limit_violations, good: summary.word_limit_violations === 0 },
    { k: 'call-to-action violations', v: summary.cta_violations, good: summary.cta_violations === 0 },
    { k: 'all ten checks passed', v: `${summary.all_checks_passed}%`, good: summary.all_checks_passed >= 90 },
    { k: 'answerable questions answered', v: `${summary.answer_rate}%`, good: summary.answer_rate >= 90 },
    { k: 'right intent at rank 1 / rank 3', v: `${summary.hit_at_1}% / ${summary.hit_at_3}%`, good: summary.hit_at_1 >= 65 },
    { k: 'key fact present in the draft', v: `${summary.fact_coverage}%`, good: summary.fact_coverage >= 70 },
    { k: 'time per run', v: `${summary.avg_latency_ms} ms`, good: true },
  ];
  $('#metrics').innerHTML = cards.map((c) => `
    <div class="metric ${c.good ? 'good' : 'bad'}">
      <div class="v">${c.v}</div>
      <div class="k">${escapeHtml(c.k)}</div>
    </div>`).join('');
}

function renderEvalTable(rows) {
  const body = $('#evalTable tbody');
  body.innerHTML = rows.map((row) => {
    const wrong = row.got_action !== row.expected_action;
    return `<tr class="${wrong ? 'failrow' : ''}">
      <td class="mono">${row.id}</td>
      <td>${escapeHtml(row.question)}</td>
      <td class="mono">${row.expected_action}</td>
      <td class="mono">${row.got_action}</td>
      <td class="mono">${row.hit_at_1 ? 'hit' : row.hit_at_3 ? 'rank2-3' : 'miss'}</td>
      <td class="mono">${row.fact_coverage}</td>
      <td class="mono">${row.checks_passed}/${row.checks_total}</td>
      <td class="mono">${row.latencyMs}</td>
    </tr>`;
  }).join('');
  $('#evalTableWrap').hidden = false;
}

function renderCost(summary) {
  const tokensIn = summary?.avg_tokens_in ?? state.estimate?.tokensIn ?? 0;
  const tokensOut = summary?.avg_tokens_out ?? state.estimate?.tokensOut ?? 0;
  const latency = summary?.avg_latency_ms ?? state.estimate?.latencyMs ?? 0;
  const cost = P.costModel({ tokensIn, tokensOut });

  const rows = [
    ['Tokens per draft (in / out)', `${tokensIn} / ${tokensOut}`],
    ['Cost per draft', `$${cost.perDraftUsd} · ₹${cost.perDraftInr}`],
    [`Cost per month at ${cost.monthlyVolume} questions`, `$${cost.monthlyUsd} · ₹${cost.monthlyInr}`],
    ['Time per run, measured here', `${latency} ms`],
    ['Retrieval cost', '₹0, runs in the browser'],
    ['Price source', cost.source],
  ];
  $('#costPanel').innerHTML = rows.map(([k, v]) => `<div class="kv-row"><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`).join('');
}

/* ------------------------------------------------------------------ *
 * tests
 * ------------------------------------------------------------------ */

async function runTestSuite() {
  const button = $('#runTests');
  button.disabled = true;
  button.textContent = 'Running…';
  $('#testList').innerHTML = '';
  try {
    const out = await runTests({ pairs: state.pairs, heldout: state.heldout, brief: state.brief, index: state.index });
    const summary = $('#testSummary');
    summary.className = `test-summary ${out.failed ? 'fail' : 'pass'}`;
    summary.textContent = `${out.passed} passed, ${out.failed} failed, ${out.total} total`;
    $('#testList').innerHTML = out.results.map((r) => `
      <li class="${r.pass ? 'pass' : 'fail'}">
        <span class="res">${r.pass ? 'PASS' : 'FAIL'}</span>
        <span>${escapeHtml(r.name)}${r.pass ? '' : `<span class="err">${escapeHtml(r.error)}</span>`}</span>
        <span class="ms">${r.ms} ms</span>
      </li>`).join('');
  } catch (error) {
    $('#testSummary').className = 'test-summary fail';
    $('#testSummary').textContent = `Suite failed: ${error.message}`;
  } finally {
    button.disabled = false;
    button.textContent = 'Run test suite';
  }
}

/* ------------------------------------------------------------------ *
 * log
 * ------------------------------------------------------------------ */

function renderLog() {
  const body = $('#logTable tbody');
  if (!body) return;
  body.innerHTML = state.runs.slice().reverse().map((run) => `
    <tr>
      <td class="mono">${run.run_id}</td>
      <td class="mono">${new Date(run.at).toLocaleTimeString()}</td>
      <td>${escapeHtml(run.question.slice(0, 70))}${run.question.length > 70 ? '…' : ''}</td>
      <td class="mono">${run.action}</td>
      <td class="mono">${run.checks_passed}/${run.checks_total}${run.failed.length ? ` · ${run.failed.join(' ')}` : ''}</td>
      <td class="mono">${run.decision}${run.edited ? ' (edited)' : ''}</td>
      <td class="mono">${run.latency_ms}</td>
      <td><button class="tiny-btn" data-del="${run.run_id}" type="button">×</button></td>
    </tr>`).join('');
  $('#logEmpty').hidden = state.runs.length > 0;
  $$('#logTable .tiny-btn').forEach((button) => button.addEventListener('click', () => {
    state.runs = state.runs.filter((r) => r.run_id !== button.dataset.del);
    save(KEY_RUNS, state.runs);
    renderLog();
  }));
}

function wireLog() {
  $('#exportLogJson').addEventListener('click', () => {
    download('runs-WFA0137.json', JSON.stringify(state.runs, null, 1), 'application/json');
  });
  $('#exportLogCsv').addEventListener('click', () => {
    const headers = ['run_id', 'at', 'question', 'action', 'intent', 'confidence', 'model', 'prompt_version',
      'retrieved', 'checks_passed', 'checks_total', 'failed', 'tokens_in', 'tokens_out', 'latency_ms', 'decision', 'edited'];
    const rows = state.runs.map((r) => [r.run_id, r.at, r.question, r.action, r.intent, r.confidence, r.model,
      r.prompt_version, r.retrieved.map((x) => `${x.id}:${x.score}`).join(' '), r.checks_passed, r.checks_total,
      r.failed.join(' '), r.tokens_in, r.tokens_out, r.latency_ms, r.decision, r.edited]);
    download('runs-WFA0137.csv', toCsv(headers, rows), 'text/csv;charset=utf-8');
  });
  $('#clearLog').addEventListener('click', () => {
    if (!state.runs.length) return;
    if (confirm('Clear every run in this browser? Export first if you want to keep them.')) {
      state.runs = [];
      save(KEY_RUNS, state.runs);
      renderLog();
    }
  });
}

/* ------------------------------------------------------------------ *
 * touchpoints
 * ------------------------------------------------------------------ */

const TOUCH_FIELDS = ['id', 'received_at', 'channel', 'sender', 'content', 'asked_you_to', 'you_did',
  'your_state_after', 'automation_design', 'what_could_go_wrong'];

function renderTouchpoints() {
  const body = $('#touchTable tbody');
  if (!body) return;
  body.innerHTML = state.touchpoints.map((row, index) => `<tr>${
    TOUCH_FIELDS.map((field) => `<td><input data-row="${index}" data-field="${field}" value="${escapeHtml(row[field] || '')}" aria-label="${field} row ${index + 1}" /></td>`).join('')
  }<td><button class="tiny-btn" data-del-row="${index}" type="button">×</button></td></tr>`).join('');

  $$('#touchTable input').forEach((input) => input.addEventListener('input', () => {
    state.touchpoints[Number(input.dataset.row)][input.dataset.field] = input.value;
    save(KEY_TOUCH, state.touchpoints);
  }));
  $$('#touchTable .tiny-btn').forEach((button) => button.addEventListener('click', () => {
    state.touchpoints.splice(Number(button.dataset.delRow), 1);
    save(KEY_TOUCH, state.touchpoints);
    renderTouchpoints();
  }));
}

function wireTouchpoints() {
  $('#addTouchpoint').addEventListener('click', () => {
    state.touchpoints.push({
      id: `P${String(state.touchpoints.length + 1).padStart(2, '0')}`,
      received_at: '', channel: '', sender: 'IFA', content: '', asked_you_to: '',
      you_did: '', your_state_after: '', automation_design: '', what_could_go_wrong: '',
    });
    save(KEY_TOUCH, state.touchpoints);
    renderTouchpoints();
  });
  $('#exportTouchpointsCsv').addEventListener('click', () => {
    download('touchpoints.csv', toCsv(TOUCH_FIELDS, state.touchpoints.map((r) => TOUCH_FIELDS.map((f) => r[f]))), 'text/csv;charset=utf-8');
  });
  $('#exportTouchpointsMd').addEventListener('click', () => {
    const md = [
      '# Part A — touchpoints',
      '',
      '| ' + TOUCH_FIELDS.join(' | ') + ' |',
      '|' + TOUCH_FIELDS.map(() => '---').join('|') + '|',
      ...state.touchpoints.map((r) => '| ' + TOUCH_FIELDS.map((f) => String(r[f] || '').replace(/\|/g, '\\|')).join(' | ') + ' |'),
      '',
      '## Inconsistencies',
      '',
      $('#inconsistencies').value,
      '',
      '## Defects',
      '',
      $('#defects').value,
      '',
    ].join('\n');
    download('touchpoints.md', md, 'text/markdown;charset=utf-8');
  });

  const notes = load(KEY_NOTES, null) || DEFAULT_NOTES;
  $('#inconsistencies').value = notes.inconsistencies;
  $('#defects').value = notes.defects;
  for (const id of ['#inconsistencies', '#defects']) {
    $(id).addEventListener('input', () => {
      save(KEY_NOTES, { inconsistencies: $('#inconsistencies').value, defects: $('#defects').value });
    });
  }
}

const DEFAULT_NOTES = {
  inconsistencies: `Visible in the brief itself, so it is quoted here as a real one:

1. The video length. Section 1.2 says "A video of 5 minutes or less", and section 1.5's own worked example says "under 10 seconds per draft" for a different thing, but section 1.8 axis E says "Under 5 minutes, runs live from a clone".

I followed 5 minutes or less, the stricter of the two, because a gate that is failed by a 5:01 video cannot be appealed in a 30 second review.

2. The real deliberate inconsistency sits between two touchpoints you received, and only you can quote it. Fill this in with the two messages that disagree, quote both, and say which one you followed. Look for a date that moved (deadline or results), a link that changed, or a rule that was relaxed in one channel and not the other.`,
  defects: `1. Section 1.7, the repo structure, is set as one run-on block with no line breaks, so the required files are hard to read at a glance. Fix: publish it as a nested list, one line per file, as it appears in the repo.

2. The key dates table is not in chronological order around 13 December: "14:00 to 18:30 Live demos" is listed before "11:00 to 13:00 Teams see bug reports". A candidate skimming for the demo time can read the wrong row as the demo slot. Fix: sort the table by time, or add a time column and a divider per day.

3. Hard gate "only synthetic data" cannot be checked by the reviewer from a public repo: a plausible-looking dataset of Indian names could be real. Fix: ask for a one-line declaration in the form plus a committed generate.py with a fixed seed, and spot check two records against it.

4. The submission form asks for hours spent and AI use, but nothing confirms receipt. A candidate whose form write fails looks absent, and the "last submission before the deadline counts" rule makes that fatal. Fix: send an automatic confirmation email with the response id and a copy of the answers.

5. The question hour is 30 minutes for everyone, on a Friday evening, and it is the only live channel before the deadline. A candidate who cannot attend depends on the recording, and the recording is not stated to be published by any time. Fix: post the recording link and a written FAQ in the group within two hours, with the time committed in the brief.

6. Part A asks for touchpoints "as exactly as you can" from memory, across WhatsApp, LinkedIn and email, with no export provided. Memory decays and WhatsApp history is device-bound. Fix: attach a per-candidate timeline export to the submission form, or ask only for the last 30 days.`,
};

/* ------------------------------------------------------------------ *
 * spec
 * ------------------------------------------------------------------ */

let specLoaded = false;
async function loadSpec() {
  if (specLoaded) return;
  specLoaded = true;
  try {
    const text = await fetch('STEP_SPEC.md').then((r) => {
      if (!r.ok) throw new Error(`STEP_SPEC.md returned ${r.status}`);
      return r.text();
    });
    $('#specBody').innerHTML = renderMarkdown(text);
  } catch (error) {
    $('#specBody').innerHTML = `<p class="hint">Could not load STEP_SPEC.md (${escapeHtml(error.message)}). The file is in the repo under docs/.</p>`;
  }
}

/* ------------------------------------------------------------------ *
 * misc wiring
 * ------------------------------------------------------------------ */

function wireMisc() {
  $('#runEval').addEventListener('click', runEvaluation);
  $('#runTests').addEventListener('click', runTestSuite);
  wireLog();
  wireTouchpoints();

  $('#downloadSpec').addEventListener('click', async () => {
    const text = await fetch('STEP_SPEC.md').then((r) => r.text());
    download('STEP_SPEC.md', text, 'text/markdown;charset=utf-8');
  });
  $('#downloadDiagram').addEventListener('click', async () => {
    const text = await fetch('docs/diagram.mmd').then((r) => r.text());
    download('diagram.mmd', text, 'text/plain;charset=utf-8');
  });
}

boot().then(wireMisc);
