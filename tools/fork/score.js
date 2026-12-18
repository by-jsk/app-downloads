/**
 * 작성일: 2026-12-18 / 작성자: jsk
 * 제목: FORK Score v2.3 매일 계산 (fork-android 기획서 5장 2) FORK Score v2.3)
 * 요약: 식은 v2.2와 같고 입력값만 실측값으로 바꿈. 실측값이 없는 칸은 12월 16일 값(seed_v22.json)을 씀.
 *   ① 앱 평판(S_yt 자리) = 100 × (R′ − 1) / 4, R′ = (평가 수 × 평점 + 500 × 4.0) / (평가 수 + 500)   [앱스토어]
 *   ② 커뮤니티 평판(S_comm) = 12월 16일 값 (네이버 글 수를 붙이기 전까지)
 *   ③ 실제 성능(S_perf) = (30 × A + n × U) / (30 + n)   A: Arena 위치, U: 사용자 맞음 비율, n: 30일 평가 수
 *      Arena가 없으면 n ≥ 30일 때만 U를 씀. 둘 다 없으면 S_perf를 빼고 나머지 비중을 다시 나눔
 *   ④ 무료 한도(S_free) = 확인된 값
 * 입력: data/fork/external.json, data/fork/totals.json, tools/fork/seed_v22.json
 * 출력: data/fork/ranking.json(앱이 매일 받는 파일), data/fork/score/<날짜>.json(칸별 값과 출처)
 * 실행: node tools/fork/score.js [yyyy-MM-dd]
 */
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..', '..'), data = path.join(root, 'data', 'fork');
const W = { yt: 0.35, comm: 0.30, perf: 0.25, free: 0.10 };
const MIN_SAMPLE = 30, M_PCT = 0.35, TIE = 1.0, PRIOR_N = 500, PRIOR_R = 4.0, ARENA_N = 30;
const r2 = x => Number(x.toFixed(2));

function percentile(x, p) {
  x = [...x].sort((a, b) => a - b);
  const i = (x.length - 1) * p, l = Math.floor(i);
  return x[l] + (x[Math.min(l + 1, x.length - 1)] - x[l]) * (i - l);
}

/** v2.2와 같은 μ_w, σ_w. 값이 없는 칸(null)은 빼고 나머지 비중을 다시 나눔 */
function stats(s) {
  const all = Object.keys(W).filter(i => s[i] != null), rep = ['yt', 'comm', 'perf'].filter(i => s[i] != null);
  const t = all.reduce((a, i) => a + W[i], 0), tr = rep.reduce((a, i) => a + W[i], 0);
  const mu = all.reduce((a, i) => a + W[i] * s[i], 0) / t;
  const m = rep.reduce((a, i) => a + W[i] * s[i], 0) / tr;
  const sigma = Math.sqrt(rep.reduce((a, i) => a + W[i] * (s[i] - m) ** 2, 0) / tr);
  return { mu, sigma };
}

function appScore(a) {
  if (!a || !(a.count > 0) || a.rating == null) return null;
  const R = (a.count * a.rating + PRIOR_N * PRIOR_R) / (a.count + PRIOR_N);
  return 100 * (R - 1) / 4;
}

function arenaScore(d, service) {
  const x = d && d.services && d.services[service];
  if (!x || !(d.models > 0) || !(x.rank >= 1)) return null;
  return 100 * (1 - (x.rank - 1) / d.models);
}

/** 사용자 평가: 그 서비스·분야의 최근 30일 맞음/틀림 (api와 app 합침) */
function userCounts(totals, service, domain) {
  let ok = 0, bad = 0;
  for (const way of ['api', 'app']) {
    const t = totals.items[`${service}|${domain}|${way}`];
    if (t) { ok += t[0]; bad += t[1]; }
  }
  return { ok, bad, n: ok + bad };
}

function compute(seed, ext, totals, day) {
  const detail = [];
  const domains = seed.domains.map(d => {
    const rows = d.agents.map(a => {
      const u = userCounts(totals, a.service, d.id);
      const app = appScore(ext.appstore && ext.appstore[a.service]);
      const A = arenaScore(ext.arena && ext.arena[d.id], a.service);
      const U = u.n ? 100 * (u.ok + 1) / (u.n + 2) : null;
      let perf = null, perfFrom = 'none';
      if (A != null) { perf = (ARENA_N * A + u.n * (U ?? 0)) / (ARENA_N + u.n); perfFrom = u.n ? 'arena+user' : 'arena'; }
      else if (u.n >= MIN_SAMPLE) { perf = U; perfFrom = 'user'; }
      const s = { yt: app ?? a.scores.yt, comm: a.scores.comm, perf, free: a.scores.free };
      const from = { yt: app != null ? 'appstore' : 'seed', comm: 'seed', perf: perfFrom, free: 'seed' };
      const st = stats(s), n = a.n + u.n;
      return { ...a, s, from, user: u, mu: st.mu, sigma: st.sigma, adj: Math.max(0, st.mu - d.k * st.sigma), B: n / (n + MIN_SAMPLE), n };
    });
    const M = percentile(rows.filter(a => !a.control).map(a => a.adj), M_PCT);
    rows.forEach(a => { a.score = r2((a.B * a.adj + (1 - a.B) * M) * a.D * a.P); });
    const real = rows.filter(a => !a.control).sort((a, b) => b.score - a.score);
    let lead = 0;
    real.forEach((a, i) => { if (i && real[lead].score - a.score >= TIE) lead = i; a.rank = lead + 1; });
    detail.push({ id: d.id, M_c: r2(M), agents: real.map(a => ({ id: a.id, service: a.service, score: a.score, rank: a.rank, was: a.v22,
      inputs: Object.fromEntries(Object.entries(a.s).map(([k, v]) => [k, v == null ? null : r2(v)])), from: a.from, user: a.user, sample: a.n })) });
    return { id: d.id, agents: real.map(a => ({ id: a.id, service: a.service, name: a.name, score: a.score, sample: a.n, sigma: r2(a.sigma) })) };
  });
  const seeded = detail.some(d => d.agents.some(a => Object.values(a.from).includes('seed')));
  return { ranking: { format: 1, version: 'FORK Score v2.3', updated: day, simulated: seeded, domains }, detail };
}

function main() {
  const { kstDay } = require('./daily');
  const day = process.argv[2] || kstDay(0);
  const read = f => JSON.parse(fs.readFileSync(f, 'utf8'));
  const seed = read(path.join(__dirname, 'seed_v22.json'));
  const ext = fs.existsSync(path.join(data, 'external.json')) ? read(path.join(data, 'external.json')) : {};
  const totals = fs.existsSync(path.join(data, 'totals.json')) ? read(path.join(data, 'totals.json')) : { items: {} };
  const { ranking, detail } = compute(seed, ext, totals, day);
  fs.writeFileSync(path.join(data, 'ranking.json'), JSON.stringify(ranking, null, 1) + '\n');
  fs.mkdirSync(path.join(data, 'score'), { recursive: true });
  fs.writeFileSync(path.join(data, 'score', day + '.json'), JSON.stringify({ format: 1, day, version: ranking.version,
    sources: ext.sources || {}, domains: detail }, null, 1) + '\n');
  const measured = detail.flatMap(d => d.agents).filter(a => a.from.yt !== 'seed' || a.from.perf !== 'none').length;
  console.log(`${day}: 분야 ${detail.length}개, 실측값이 들어간 AI ${measured}/${detail.flatMap(d => d.agents).length}`);
}

if (require.main === module) main();
module.exports = { compute, stats, appScore, arenaScore };
