// FORK 평가 매일 수집의 거르기와 합치기 시험. 실행: node tools/fork/daily.test.js
const assert = require('assert');
const { kstDay, parse, sum, CAP } = require('./daily');
const k = { services: new Set(['chatgpt', 'groq']), domains: new Set(['research', 'coding']) };
const item = (...p) => ({ arrayValue: { values: [...p.slice(0, 3).map(s => ({ stringValue: s })), ...p.slice(3).map(n => ({ integerValue: String(n) }))] } });
const doc = (day, at, items, extra = {}) => ({ fields: { day: { stringValue: day }, at: { timestampValue: at }, lang: { stringValue: 'ko' }, app: { integerValue: '11' },
  items: { arrayValue: { values: items } }, ...extra } });
const day = '2026-12-18', at = '2026-12-18T03:00:00Z';

assert.strictEqual(kstDay(1, Date.parse('2026-12-18T16:00:00Z')), '2026-12-18');     // 한국 19일 새벽 1시 → 어제는 18일
assert.deepStrictEqual(parse(doc(day, at, [item('chatgpt', 'research', 'app', 3, 1)]), day, k), [['chatgpt|research|app', 3, 1]]);
assert.deepStrictEqual(parse(doc(day, at, [item('test', 'test', 'api', 1, 0)]), day, k), []);                  // 시험 문서와 모르는 AI
assert.deepStrictEqual(parse(doc(day, at, [item('chatgpt', 'research', 'web', 1, 0)]), day, k), []);          // 모르는 연결 방식
assert.deepStrictEqual(parse(doc(day, at, [item('chatgpt', 'research', 'app', 999, 0)]), day, k), [['chatgpt|research|app', CAP, 0]]);
assert.strictEqual(parse(doc(day, '2026-12-25T00:00:00Z', [item('chatgpt', 'research', 'app', 1, 0)]), day, k), null);   // 날짜가 크게 다름
assert.strictEqual(parse(doc('2026-12-17', at, [item('chatgpt', 'research', 'app', 1, 0)]), day, k), null);              // 다른 날 문서
const s = sum([
  doc(day, at, [item('chatgpt', 'research', 'app', 2, 1), item('groq', 'coding', 'api', 1, 0)]),
  doc(day, at, [item('chatgpt', 'research', 'app', 1, 0)]),
  doc(day, at, [item('test', 'test', 'api', 1, 0)]),
], day, k);
assert.deepStrictEqual(s, { day, devices: 2, items: { 'chatgpt|research|app': [3, 1, 2], 'groq|coding|api': [1, 0, 1] } });
console.log('시험 통과');

// 외부 입력값: 회사별 최고 모델 고르기
const { bestByService } = require('./external');
const best = bestByService([
  { model_name: 'GPT-A', organization: 'openai', rating: 1480.1, vote_count: 10, rank: 3 },
  { model_name: 'GPT-B', organization: 'openai', rating: 1490.5, vote_count: 20, rank: 2 },
  { model_name: 'Gemini', organization: 'google', rating: 1500, vote_count: 30, rank: 1 },
  { model_name: 'Other', organization: 'nobody', rating: 1600, vote_count: 1, rank: 0 },
]);
assert.strictEqual(best.chatgpt.model, 'GPT-B');
assert.strictEqual(best.dots.rating, 1490.5);
assert.strictEqual(best.gemini.model, 'Gemini');
assert.ok(!('nobody' in best) && Object.keys(best).every(k => k !== 'Other'));
console.log('외부 입력값 시험 통과');

// FORK Score v2.3: 실측값이 하나도 없으면 v2.2 점수와 같아야 한다
const { compute, appScore, arenaScore } = require('./score');
const seed = require('./seed_v22.json');
const same = compute(seed, {}, { items: {} }, '2026-12-18');
for (const d of same.detail) for (const a of d.agents) assert.ok(Math.abs(a.score - a.was) < 0.011, `${d.id}/${a.id}: ${a.score} != ${a.was}`);
assert.strictEqual(same.ranking.simulated, true);
assert.ok(Math.abs(appScore({ rating: 4.77, count: 905612 }) - 94.24) < 0.01);
assert.ok(appScore({ rating: 3.46, count: 327 }) < 70 && appScore({ rating: 0, count: 0 }) === null);
assert.strictEqual(arenaScore({ models: 101, services: { x: { rank: 1 } } }, 'x'), 100);
assert.ok(Math.abs(arenaScore({ models: 101, services: { x: { rank: 101 } } }, 'x') - 0.99) < 0.01);
// 사용자 평가가 쌓이면 Arena보다 앞선다
const ext = { arena: { coding_debug: { models: 100, services: { chatgpt: { rank: 1 } } } } };
const many = compute(seed, ext, { items: { 'chatgpt|coding_debug|app': [0, 300, 50] } }, '2026-12-18');
const few = compute(seed, ext, { items: {} }, '2026-12-18');
const pick = r => r.detail.find(d => d.id === 'coding_debug').agents.find(a => a.service === 'chatgpt');
if (pick(few)) assert.ok(pick(many).inputs.perf < 20 && pick(few).inputs.perf === 100);
console.log('FORK Score v2.3 시험 통과');
