// npm test — the same suite the Tests tab runs, without a browser.
import fs from 'node:fs';
import { buildIndex } from '../src/pipeline.js';
import { runTests } from '../src/tests.js';

const read = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url)));
const pairs = read('../data/past_qa.json').pairs;
const heldout = read('../data/heldout.json').questions;
const brief = read('../data/brief.json');

const out = await runTests({ pairs, heldout, brief, index: buildIndex(pairs) });
for (const r of out.results) {
  console.log(`${r.pass ? 'PASS' : 'FAIL'}  ${r.name}${r.pass ? '' : `\n      ${r.error}`}`);
}
console.log(`\n${out.passed}/${out.total} passed, ${out.failed} failed`);
process.exit(out.failed ? 1 : 0);
