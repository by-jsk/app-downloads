/**
 * 작성일: 2026-12-18 / 작성자: jsk
 * 제목: FORK 사용자 평가 매일 수집 (기획서 10장 매일 집계 ③)
 * 요약: Firestore의 ratings에서 하루치 평가를 읽어 걸러 낸 뒤 날짜별 합계와 최근 30일 합계를 저장함.
 *   - 앱 모양이 아닌 문서, 모르는 AI·분야, 시험 문서(test)는 뺀다
 *   - 한 기기의 한 항목은 하루 20번까지만 센다
 *   - 저장: data/fork/daily/<날짜>.json, data/fork/totals.json  (키: "AI|분야|api 또는 app" → [맞음, 틀림, 기기 수])
 * 실행: FIREBASE_SERVICE_ACCOUNT='<json>' node tools/fork/daily.js [yyyy-MM-dd]   (날짜를 빼면 한국 시간 기준 어제)
 * 점수 반영은 한 AI·분야가 30건을 넘을 때 정한다 (기획서 10장).
 */
const fs = require('fs'), path = require('path'), crypto = require('crypto');
const PROJECT = 'fork-41daf', CAP = 20, DAYS = 30;
const root = path.join(__dirname, '..', '..'), data = path.join(root, 'data', 'fork');

/** 한국 시간 기준 n일 전 날짜 */
function kstDay(n = 1, now = Date.now()) {
  return new Date(now + 9 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
}

/** 앱이 아는 AI(services.json)와 순위 파일의 분야만 받는다 */
function known() {
  const read = f => JSON.parse(fs.readFileSync(path.join(data, f), 'utf8'));
  return { services: new Set(read('services.json').services), domains: new Set(read('ranking.json').domains.map(d => d.id)) };
}

/** Firestore 문서 하나를 검사해 [키, 맞음, 틀림] 목록으로. 받지 않을 문서면 null */
function parse(doc, day, k) {
  const f = doc.fields || {};
  if (f.day?.stringValue !== day || typeof f.lang?.stringValue !== 'string' || f.app?.integerValue == null) return null;
  const at = Date.parse(f.at?.timestampValue || '');
  const start = Date.parse(day + 'T00:00:00+09:00');
  if (!(at >= start - 86400e3 && at < start + 2 * 86400e3)) return null;      // 기기 날짜가 크게 다르면 뺀다
  const items = f.items?.arrayValue?.values || [];
  const out = [];
  for (const v of items) {
    const p = v.arrayValue?.values || [];
    if (p.length !== 5) continue;
    const [svc, dom, way] = p.slice(0, 3).map(x => x.stringValue);
    const [ok, bad] = p.slice(3).map(x => Number(x.integerValue));
    if (!k.services.has(svc) || !k.domains.has(dom) || !['api', 'app'].includes(way)) continue;
    if (![ok, bad].every(n => Number.isInteger(n) && n >= 0)) continue;
    out.push([`${svc}|${dom}|${way}`, Math.min(ok, CAP), Math.min(bad, CAP)]);
  }
  return out;
}

/** 하루치 문서들을 합친다. 같은 기기는 문서 이름이 같아 하루 한 건뿐이다 */
function sum(docs, day, k) {
  const items = {}; let devices = 0;
  for (const d of docs) {
    const rows = parse(d, day, k);
    if (!rows || !rows.length) continue;
    devices++;
    const seen = new Set();
    for (const [key, ok, bad] of rows) {
      const t = items[key] || (items[key] = [0, 0, 0]);
      t[0] += ok; t[1] += bad;
      if (!seen.has(key)) { t[2]++; seen.add(key); }
    }
  }
  return { day, devices, items };
}

/** 최근 30일 날짜별 파일을 더한다 */
function totals(until) {
  const dir = path.join(data, 'daily'), items = {}; let days = 0, devices = 0;
  for (let i = 0; i < DAYS; i++) {
    const day = new Date(Date.parse(until) - i * 86400e3).toISOString().slice(0, 10);
    const f = path.join(dir, day + '.json');
    if (!fs.existsSync(f)) continue;
    const d = JSON.parse(fs.readFileSync(f, 'utf8')); days++; devices += d.devices;
    for (const [key, n] of Object.entries(d.items)) {
      const t = items[key] || (items[key] = [0, 0, 0]);
      n.forEach((x, j) => t[j] += x);
    }
  }
  return { format: 1, updated: until, days: DAYS, filled: days, devices, items };
}

// ---- Firestore 읽기 (서비스 계정, 읽기 전용 역할) ----
async function token(sa) {
  const b = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b({ alg: 'RS256', typ: 'JWT' }) + '.' + b({ iss: sa.client_email, scope: 'https://www.googleapis.com/auth/datastore',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 });
  const jwt = unsigned + '.' + crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: jwt }) });
  if (!r.ok) throw new Error('토큰을 받지 못함: ' + r.status);
  return (await r.json()).access_token;
}

async function read(day, sa) {
  const t = await token(sa);
  const r = await fetch(`https://firestore.googleapis.com/v1/projects/${PROJECT}/databases/(default)/documents:runQuery`, {
    method: 'POST', headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' },
    body: JSON.stringify({ structuredQuery: { from: [{ collectionId: 'ratings' }],
      where: { fieldFilter: { field: { fieldPath: 'day' }, op: 'EQUAL', value: { stringValue: day } } } } }) });
  if (!r.ok) throw new Error('평가를 읽지 못함: ' + r.status + ' ' + (await r.text()).slice(0, 300));
  return (await r.json()).map(x => x.document).filter(Boolean);
}

async function main() {
  const day = process.argv[2] || kstDay(1);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('날짜 형식: yyyy-MM-dd');
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (!sa.client_email || !sa.private_key) throw new Error('FIREBASE_SERVICE_ACCOUNT 비밀값이 없음');
  const docs = await read(day, sa);
  const d = sum(docs, day, known());
  fs.mkdirSync(path.join(data, 'daily'), { recursive: true });
  fs.writeFileSync(path.join(data, 'daily', day + '.json'), JSON.stringify(d, null, 1) + '\n');
  fs.writeFileSync(path.join(data, 'totals.json'), JSON.stringify(totals(day), null, 1) + '\n');
  console.log(`${day}: 문서 ${docs.length}건, 받은 기기 ${d.devices}대, 항목 ${Object.keys(d.items).length}개`);
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { kstDay, parse, sum, totals, CAP };
