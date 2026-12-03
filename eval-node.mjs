// npm run eval — held-out evaluation, writes results/evaluation.json
import fs from 'node:fs';
import { buildIndex, evaluate, costModel } from '../src/pipeline.js';

const read = (p) => JSON.parse(fs.readFileSync(new URL(p, import.meta.url)));
const pairs = read('../data/past_qa.json').pairs;
const heldout = read('../data/heldout.json').questions;
const brief = read('../data/brief.json');

const index = buildIndex(pairs);
const started = Date.now();
const { summary, rows } = await evaluate({ index, brief, heldout });
const payload = { generated_at: new Date().toISOString(), seed: 1337, summary, cost: costModel(summary), rows, wall_ms: Date.now() - started };
fs.mkdirSync(new URL('../results/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('../results/evaluation.json', import.meta.url), JSON.stringify(payload, null, 1));
console.log(JSON.stringify({ ...summary, cost: payload.cost }, null, 1));
