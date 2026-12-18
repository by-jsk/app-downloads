/**
 * 작성일: 2026-12-18 / 작성자: jsk
 * 제목: FORK 외부 입력값 매일 수집 (fork-android 기획서 5장 2) 입력값 출처 v2.3)
 * 요약: 숫자만 모아 저장함. 점수에 넣는 비중은 모인 값을 보고 정함.
 *   - 애플 앱스토어 공식 조회 API(한국 스토어, 키 없음): 앱별 평균 평점과 평가 수. 아이콘·설명은 가져오지 않음
 *   - Arena(lmarena.ai) 공개 순위, Hugging Face 데이터셋 lmarena-ai/leaderboard-dataset(CC BY 4.0): 분야별로 회사마다 가장 높은 모델 점수
 * 저장: data/fork/external/<날짜>.json 과 data/fork/external.json(가장 최근)
 * 실행: node tools/fork/external.js [yyyy-MM-dd]
 */
const fs = require('fs'), path = require('path');
const { kstDay } = require('./daily');
const root = path.join(__dirname, '..', '..'), data = path.join(root, 'data', 'fork');
const src = JSON.parse(fs.readFileSync(path.join(__dirname, 'sources.json'), 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function json(url, tries = 3) {
  for (let i = 1; ; i++) {
    const r = await fetch(url, { headers: { 'User-Agent': 'fork-daily (github.com/by-jsk/app-downloads)' } }).catch(e => ({ ok: false, status: e.message }));
    if (r.ok) return r.json();
    if (i >= tries) throw new Error(`${url} → ${r.status}`);
    await sleep(3000 * i);
  }
}

/** 앱스토어: 한 번에 여러 앱을 조회함 (분당 약 20회 제한, 하루 1회만 부름) */
async function appstore() {
  const ids = [...new Set(Object.values(src.appstore))];
  const r = await json(`https://itunes.apple.com/lookup?country=kr&id=${ids.join(',')}`);
  const byId = Object.fromEntries(r.results.map(a => [a.trackId, a]));
  const out = {};
  for (const [service, id] of Object.entries(src.appstore)) {
    const a = byId[id];
    if (!a) continue;
    out[service] = { id, rating: a.averageUserRating ?? null, count: a.userRatingCount ?? 0,
      ratingNow: a.averageUserRatingForCurrentVersion ?? null, countNow: a.userRatingCountForCurrentVersion ?? 0 };
  }
  return out;
}

/** Arena: 분야(config, category)의 최신 순위를 모두 읽어 회사별 최고 모델을 고름 */
async function arenaRows(config, category) {
  const base = 'https://datasets-server.huggingface.co/filter?dataset=lmarena-ai/leaderboard-dataset' +
    `&config=${config}&split=latest&where=${encodeURIComponent(`"category"='${category}'`)}`;
  const rows = [];
  for (let offset = 0; ; offset += 100) {
    const r = await json(`${base}&offset=${offset}&length=100`);
    rows.push(...r.rows.map(x => x.row));
    if (rows.length >= r.num_rows_total || !r.rows.length) break;
    await sleep(500);
  }
  return rows;
}

function bestByService(rows) {
  const out = {};
  for (const row of rows) {
    for (const service of src.arena_org[row.organization] || []) {
      if (out[service] && out[service].rating >= row.rating) continue;
      out[service] = { model: row.model_name, org: row.organization, rating: +row.rating.toFixed(2),
        lower: row.rating_lower != null ? +row.rating_lower.toFixed(2) : null, upper: row.rating_upper != null ? +row.rating_upper.toFixed(2) : null,
        votes: row.vote_count, rank: row.rank, published: row.leaderboard_publish_date };
    }
  }
  return out;
}

async function arena() {
  const cache = {}, out = {};
  for (const [domain, [config, category]] of Object.entries(src.arena_domain)) {
    const key = config + '/' + category;
    try {
      if (!cache[key]) { const rows = await arenaRows(config, category); cache[key] = { models: rows.length, services: bestByService(rows) }; }
      out[domain] = { config, category, ...cache[key] };
    } catch (e) {
      out[domain] = { config, category, error: String(e.message).slice(0, 200) };
    }
  }
  return out;
}

async function main() {
  const day = process.argv[2] || kstDay(0);
  const result = { format: 1, day,
    sources: { appstore: 'Apple App Store (KR), itunes.apple.com/lookup', arena: 'Arena (lmarena.ai), huggingface.co/datasets/lmarena-ai/leaderboard-dataset, CC BY 4.0' },
    appstore: await appstore().catch(e => ({ error: String(e.message).slice(0, 200) })),
    arena: await arena() };
  fs.mkdirSync(path.join(data, 'external'), { recursive: true });
  const text = JSON.stringify(result, null, 1) + '\n';
  fs.writeFileSync(path.join(data, 'external', day + '.json'), text);
  fs.writeFileSync(path.join(data, 'external.json'), text);
  const n = Object.keys(result.appstore).length, m = Object.values(result.arena).filter(d => d.services).length;
  console.log(`${day}: 앱스토어 ${n}개, Arena 분야 ${m}/${Object.keys(src.arena_domain).length}개`);
  if (result.appstore.error || m === 0) process.exitCode = 1;
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { bestByService };
