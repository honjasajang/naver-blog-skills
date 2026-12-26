#!/usr/bin/env node
/**
 * 인물 화제 모으기 — 오늘 올릴 「유명인 사주」 후보를 세 갈래에서 모은다 (2026-09-29).
 *
 *   node .claude/skills/people-hunt/scripts/hunt.mjs                        # 오늘(KST)
 *   node .claude/skills/people-hunt/scripts/hunt.mjs --date 2026-10-01 --ahead 3
 *
 * ① 급상승 — 구글 트렌드 한국 RSS · 네이트 실시간 이슈 · 시그널 실시간.
 *    검색어에서 이름 후보를 떼어 위키백과에 물어, **생년월일이 있는 문서만** 사람으로 친다.
 * ② 생일 — 위키백과 「M월 D일」 문서의 탄생 절에서 대한민국 사람만. 오늘부터 --ahead일.
 * ③ 일정 — ../일정.json (사람이 뉴스로 확인해 적어 둔 결승·시상식·수능). 3일 전 ~ --events일 뒤.
 *
 * → marketing/인물후보/<날짜>.json · <날짜>.md  (같은 날 다시 돌리면 덮어쓴다)
 *
 * 🔴 이 도구는 「축하할 일인가」를 판정하지 않는다. 헤드라인만 붙여 준다.
 *    부정어를 목록으로 거르면 반드시 빠진다(AGENTS.md 「어휘는 정규식으로 못 잡는다」) —
 *    판정은 SKILL.md의 질문 하나로 한다.
 * 🔴 동명이인도 자동으로 고르지 않는다. 후보를 다 보여주고 헤드라인으로 사람이 고른다.
 *    틀린 사람을 고르면 **틀린 생년월일로 사주를 쓴다** — 이 도구에서 가장 비싼 실수다.
 * 🔴 소스가 실패하면 빈 목록이 아니라 「실패」로 찍는다. 0건과 못 잰 것을 섞지 마라.
 */
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL = resolve(HERE, '..');
const ROOT = resolve(SKILL, '../../..');
const OUT_DIR = join(ROOT, 'marketing/인물후보');
const WIKI = 'https://ko.wikipedia.org/w/api.php';
// 위키미디어는 연락처가 있는 UA를 요구한다. 포털 쪽은 브라우저 UA가 아니면 거절할 때가 있다.
const WIKI_UA = 'sajudoga-people-hunt/1.0 (https://sajudoga.com)';
const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

const args = process.argv.slice(2);
const arg = (k, d) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : d; };
const KST_TODAY = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
const DATE = arg('--date', KST_TODAY);
const AHEAD = Number(arg('--ahead', 2));
const EVENT_DAYS = Number(arg('--events', 14));
const BDAY_TOP = 12;

// ── 날짜 ──────────────────────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dayDiff = (a, b) => Math.round((new Date(`${b}T00:00:00Z`) - new Date(`${a}T00:00:00Z`)) / 864e5);
/** 만 나이 */
function age(birth, on) {
  const [by, bm, bd] = birth.split('-').map(Number);
  const [y, m, d] = on.split('-').map(Number);
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

// ── 가져오기 ──────────────────────────────────────────
async function get(url, { json = false, encoding, ua = WIKI_UA } = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': ua }, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  if (json) return res.json();
  if (encoding) return new TextDecoder(encoding).decode(await res.arrayBuffer());
  return res.text();
}
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}
const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&amp;/g, '&');

// ── ① 급상승 ─────────────────────────────────────────
async function google() {
  const x = await get('https://trends.google.com/trending/rss?geo=KR', { ua: BROWSER_UA });
  const pick = (s, t) => decode((s.match(new RegExp(`<${t}>([\\s\\S]*?)</${t}>`)) || [])[1] || '').trim();
  return [...x.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it], i) => ({
    source: '구글',
    rank: i + 1,
    text: pick(it, 'title'),
    traffic: pick(it, 'ht:approx_traffic'),
    news: [...it.matchAll(/<ht:news_item>([\s\S]*?)<\/ht:news_item>/g)].map(([, n]) => ({
      title: pick(n, 'ht:news_item_title'),
      source: pick(n, 'ht:news_item_source'),
      url: pick(n, 'ht:news_item_url'),
    })),
  }));
}
async function nate() {
  // [순위, 이슈 문구, 상태, ?, 검색어] — EUC-KR 인코딩이다
  const t = await get('https://www.nate.com/js/data/jsonLiveKeywordDataV1.js', { encoding: 'euc-kr', ua: BROWSER_UA });
  return JSON.parse(t.trim().replace(/;\s*$/, '')).map((r) => ({
    source: '네이트', rank: Number(r[0]), text: r[1], query: r[4] || r[1], news: [],
  }));
}
async function signal() {
  const j = await get('https://api.signal.bz/news/realtime', { json: true, ua: BROWSER_UA });
  return (j.top10 || []).map((r) => ({ source: '시그널', rank: r.rank, text: r.keyword, news: [] }));
}

/** 검색어에서 이름일 법한 조각: 통째 · 첫 낱말 · 둘째 낱말 · 첫 두 낱말 */
function nameGuesses(item) {
  const g = new Set();
  for (const s of new Set([item.text, item.query].filter(Boolean))) {
    const toks = s.replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
    if (s.length <= 12) g.add(s.trim());
    if (toks[0]) g.add(toks[0]);
    if (toks[1]) g.add(toks[1]);
    if (toks[0] && toks[1]) g.add(`${toks[0]} ${toks[1]}`);
  }
  return [...g].filter((s) => s.length >= 2 && s.length <= 16 && !/^[\d\s]+$/.test(s));
}

// ── 위키백과 ─────────────────────────────────────────
/** 제목 → { title, extract, disambig } | null(문서 없음). 넣은 제목 그대로 키로 돌려준다 */
async function wikiPages(titles) {
  const out = new Map();
  const uniq = [...new Set(titles)];
  for (let i = 0; i < uniq.length; i += 20) {
    const batch = uniq.slice(i, i + 20);
    const q = new URLSearchParams({
      action: 'query', prop: 'extracts|pageprops', exintro: '1', explaintext: '1', exlimit: '20',
      redirects: '1', format: 'json', formatversion: '2', titles: batch.join('|'),
    });
    const j = await get(`${WIKI}?${q}`, { json: true });
    const norm = new Map((j.query.normalized || []).map((n) => [n.from, n.to]));
    const redir = new Map((j.query.redirects || []).map((r) => [r.from, r.to]));
    const pages = new Map((j.query.pages || []).map((p) => [p.title, p]));
    for (const t of batch) {
      let f = norm.get(t) || t;
      f = redir.get(f) || f;
      const p = pages.get(f);
      out.set(t, !p || p.missing || p.invalid ? null : {
        title: p.title,
        extract: p.extract || '',
        disambig: !!p.pageprops && 'disambiguation' in p.pageprops,
      });
    }
  }
  return out;
}

// 「손흥민(孫興慜, 1992년 7월 8일~)은」 · 「(1930년 1월 1일 ~ 2020년 3월 1일)」 · 「1990년 5월 1일 출생」
const BIRTH = /(\d{4})년\s*(\d{1,2})월\s*(\d{1,2})일\s*(?:[~∼–-]\s*(?:(\d{4})년)?|출생|생(?=[\s,)]))/;

/** 생년월일이 첫머리에 있는 문서만 사람으로 친다 */
function asPerson(page) {
  if (!page || page.disambig) return null;
  const m = page.extract.slice(0, 220).match(BIRTH);
  if (!m) return null;
  const [, y, mo, d, died] = m;
  const birth = `${y}-${pad(mo)}-${pad(d)}`;
  const first = (page.extract.match(/^[\s\S]*?다\./) || [page.extract])[0]
    .replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim().slice(0, 110);
  return { wiki: page.title, birth, dead: !!died, desc: first };
}

function flags(p) {
  const f = [];
  if (p.dead) f.push('고인');
  if (!p.dead && age(p.birth, DATE) < 19) f.push('미성년');
  // 힌트일 뿐 거르개가 아니다 — 「대법원장」은 안 걸린다. 판정은 SKILL.md 3단계.
  if (/정치인|국회의원|대통령|국무총리|장관|정당/.test(p.desc)) f.push('정치');
  return f;
}

/**
 * 동명이인 문서에서 **사람 줄만**: 「* [[김도영 (2003년)|김도영]](金倒永, 2003년 ~ )은 … 내야수이다.」
 * 「YYYY년 ~」(태어난 해 범위)가 있어야 사람이다 — 「DMZ」「쉰들러」처럼 사람 아닌 동음이의 문서는 0줄이 된다.
 */
async function disambigPeople(title) {
  const j = await get(`${WIKI}?${new URLSearchParams({ action: 'parse', page: title, prop: 'wikitext', format: 'json', formatversion: '2' })}`, { json: true });
  return j.parse.wikitext.split('\n')
    .filter((l) => /^\*/.test(l) && /\d{4}년\s*~/.test(l))
    .map((l) => l.replace(/^\*+\s*/, '').replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1').replace(/'''?/g, '').trim());
}

/** 위키 30일 조회 합(인지도)과 어제 하루(지금 뜨는지). 미래 날짜로 돌리면 오늘 기준으로 잰다 */
async function views(title) {
  const base = DATE > KST_TODAY ? KST_TODAY : DATE;
  const end = addDays(base, -1).replaceAll('-', '');
  const start = addDays(base, -30).replaceAll('-', '');
  try {
    const j = await get(`https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/ko.wikipedia/all-access/user/${encodeURIComponent(title.replace(/ /g, '_'))}/daily/${start}/${end}`, { json: true });
    const v = j.items.map((x) => x.views);
    return { m30: v.reduce((a, b) => a + b, 0), d1: v.at(-1) ?? 0 };
  } catch { return { m30: null, d1: null }; }
}

// ── ② 생일 ──────────────────────────────────────────
async function birthdayRows(iso) {
  const [, m, d] = iso.split('-').map(Number);
  const j = await get(`${WIKI}?${new URLSearchParams({ action: 'parse', page: `${m}월 ${d}일`, prop: 'wikitext', format: 'json', formatversion: '2' })}`, { json: true });
  const sec = (j.parse.wikitext.split(/\n==\s*탄생\s*==\s*\n/)[1] || '').split(/\n==[^=]/)[0];
  if (!sec) throw new Error(`「${m}월 ${d}일」 문서에 탄생 절이 없다`);
  let year = null;
  const rows = [];
  for (const line of sec.split('\n')) {
    const ym = line.match(/^\*\s*\[\[(\d{3,4})년\]\]/);
    if (ym) year = Number(ym[1]);
    if (!/대한민국/.test(line)) continue;
    const body = line.replace(/^\*+\s*(?:\[\[\d{3,4}년\]\]\s*[-–—]?\s*)?/, '');
    const noParen = body.replace(/\([^)]*\)/g, '');
    const links = [...noParen.matchAll(/\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g)].map((x) => x[1])
      .filter((t) => !/^\d|^대한민국$/.test(t));
    const text = body.replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, '$1').replace(/\s+/g, ' ').replace(/\.\s*$/, '').trim();
    rows.push({ day: iso, year, text, links });
  }
  return rows;
}

// ── ③ 일정 ──────────────────────────────────────────
function upcoming() {
  const { events } = JSON.parse(readFileSync(join(SKILL, '일정.json'), 'utf8'));
  return events
    .filter((e) => { const k = dayDiff(DATE, e.date); return k >= -3 && k <= EVENT_DAYS; })
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ── 실행 ────────────────────────────────────────────
const status = {};
async function run(name, fn) {
  try { const r = await fn(); status[name] = `ok · ${r.length}건`; return r; }
  catch (e) { status[name] = `🔴 실패 — ${e.message}`; return []; }
}

const trends = (await Promise.all([run('구글 트렌드', google), run('네이트', nate), run('시그널', signal)])).flat();

// ① 급상승 → 사람
const guessOf = trends.map((t) => ({ t, guesses: nameGuesses(t) }));
const pages = await wikiPages(guessOf.flatMap((g) => g.guesses)).catch((e) => { status['위키백과'] = `🔴 실패 — ${e.message}`; return new Map(); });
const trendPeople = new Map();
const homonyms = [];
const notPeople = [];
for (const { t, guesses } of guessOf) {
  const hit = { source: t.source, rank: t.rank, text: t.text, traffic: t.traffic || '', news: t.news.slice(0, 3) };
  let found = false;
  for (const g of guesses) {
    const p = asPerson(pages.get(g));
    if (!p) continue;
    found = true;
    const cur = trendPeople.get(p.wiki) || { ...p, hits: [] };
    if (!cur.hits.some((h) => h.source === hit.source && h.rank === hit.rank)) cur.hits.push(hit);
    trendPeople.set(p.wiki, cur);
  }
  if (found) continue;
  const dis = guesses.map((g) => pages.get(g)).find((p) => p?.disambig);
  if (dis) homonyms.push({ ...hit, wiki: dis.title });
  else notPeople.push(hit);
}
for (const h of homonyms) {
  h.lines = await disambigPeople(h.wiki).catch((e) => [`(동명이인 문서를 못 읽었다 — ${e.message})`]);
}
// 사람 줄이 하나도 없는 동음이의 문서는 사람 화제가 아니다
for (const h of homonyms.filter((x) => !x.lines.length)) notPeople.push(h);
homonyms.splice(0, homonyms.length, ...homonyms.filter((x) => x.lines.length));
const HOMONYM_SHOW = 12;

// ② 생일
const bdayDays = Array.from({ length: AHEAD }, (_, i) => addDays(DATE, i));
const bdayRows = (await Promise.all(bdayDays.map((d) => run(`위키 생일 ${d.slice(5)}`, () => birthdayRows(d))))).flat();
const bdayPages = await wikiPages(bdayRows.flatMap((r) => r.links)).catch(() => new Map());
const birthdays = [];
let bdayNoDoc = 0;
for (const r of bdayRows) {
  const [, m, d] = r.day.split('-');
  // 줄의 링크 중 생일이 그날인 문서가 그 사람이다 (「[[배우]]」 같은 직업 링크를 걸러낸다)
  const p = r.links.map((l) => asPerson(bdayPages.get(l)))
    .find((x) => x && x.birth.slice(5) === `${m}-${d}` && (!r.year || Number(x.birth.slice(0, 4)) === r.year));
  if (!p) { bdayNoDoc++; continue; }
  if (!birthdays.some((b) => b.wiki === p.wiki)) birthdays.push({ ...p, day: r.day, line: r.text });
}

// ③ 일정 속 사람
const events = await run('일정.json', async () => upcoming());
const eventNames = events.flatMap((e) => e.people.map((p) => p.wiki || p.name));
const eventPages = await wikiPages(eventNames).catch(() => new Map());
for (const e of events) {
  for (const p of e.people) {
    const pg = eventPages.get(p.wiki || p.name);
    const per = asPerson(pg);
    p.birth = per?.birth || null;
    p.check = per ? `위키 「${per.wiki}」` : pg?.disambig ? '🔴 동명이인 — wiki 칸을 채워라' : '🔴 위키 문서 없음 — 생년월일 따로 확인';
    if (per) p.flags = flags(per);
  }
}

// 인지도
const allPeople = [...trendPeople.values(), ...birthdays];
const vs = await pool(allPeople.map((p) => p.wiki), 8, views);
allPeople.forEach((p, i) => { p.views = vs[i]; p.flags = flags(p); p.age = p.dead ? null : age(p.birth, DATE); });

const trendList = [...trendPeople.values()].sort((a, b) => b.hits.length - a.hits.length || (b.views.d1 ?? 0) - (a.views.d1 ?? 0));
const bdayList = bdayDays.flatMap((d) => birthdays.filter((b) => b.day === d)
  .sort((a, b) => (b.views.m30 ?? -1) - (a.views.m30 ?? -1)).slice(0, BDAY_TOP));

// ── 쓰기 ────────────────────────────────────────────
const n = (v) => (v == null ? '?' : v.toLocaleString('ko-KR'));
const cell = (s) => String(s ?? '').replace(/\|/g, '/').replace(/\n/g, ' ');
const ageStr = (p) => (p.age == null ? '—' : `${p.age}세`);
const flagStr = (f) => (f?.length ? f.map((x) => `⚠️${x}`).join(' ') : '');
const stamp = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');

const md = [];
md.push(`# 인물 후보 — ${DATE}`, '', `> 모은 시각 ${stamp} KST · \`hunt.mjs\` 출력. **축하할 일인지는 아직 아무도 판정하지 않았다** — SKILL.md 3단계.`, '');
md.push('## 소스 상태', '', ...Object.entries(status).map(([k, v]) => `- ${k}: ${v}`), '');

md.push('## ① 지금 뜬 사람 (검색 급상승)', '');
if (!trendList.length) md.push('_사람으로 확인된 급상승 검색어 없음._', '');
else {
  md.push('| 이름 | 생년월일 · 나이 | 누구 | 어디서 떴나 | 왜 (헤드라인) | 위키 어제/30일 | 표시 |', '|---|---|---|---|---|---|---|');
  for (const p of trendList) {
    const where = p.hits.map((h) => `${h.source} ${h.rank}위${h.traffic ? ` (${h.traffic})` : ''}`).join(' · ');
    const why = p.hits.flatMap((h) => (h.news.length ? h.news.map((x) => x.title) : [h.text])).slice(0, 2).join(' / ');
    md.push(`| **${p.wiki}** | ${p.birth} · ${ageStr(p)} | ${cell(p.desc)} | ${where} | ${cell(why)} | ${n(p.views.d1)} / ${n(p.views.m30)} | ${flagStr(p.flags)} |`);
  }
  md.push('');
}
if (homonyms.length) {
  md.push('### 동명이인 — 헤드라인을 보고 사람이 고른다 (자동으로 안 고른다)', '');
  for (const h of homonyms) {
    md.push(`- **${h.text}** (${h.source} ${h.rank}위${h.traffic ? `, ${h.traffic}` : ''}) — 헤드라인: ${h.news.map((x) => x.title).join(' / ') || '없음'}`);
    for (const l of h.lines.slice(0, HOMONYM_SHOW)) md.push(`  - ${l}`);
    if (h.lines.length > HOMONYM_SHOW) md.push(`  - …외 ${h.lines.length - HOMONYM_SHOW}명 — 위키 「${h.wiki}」 문서에서 확인`);
  }
  md.push('');
}
md.push('### 사람이 아닌 급상승 (참고 — 버린 게 아니라 여기 있다)', '');
md.push(notPeople.length ? notPeople.map((h) => `${h.source} ${h.rank}. ${h.text}`).join(' · ') : '_없음_', '');

md.push(`## ② 생일 (${bdayDays.map((d) => d.slice(5)).join(', ')}) — 날마다 위키 인지도 상위 ${BDAY_TOP}`, '');
if (!bdayList.length) md.push('_생일인 대한민국 사람을 못 찾았다._', '');
else {
  md.push('| 날짜 | 이름 | 나이 | 누구 | 위키 30일 | 표시 |', '|---|---|---|---|---|---|');
  for (const p of bdayList) md.push(`| ${p.day.slice(5)} | **${p.wiki}** | ${ageStr(p)} | ${cell(p.desc)} | ${n(p.views.m30)} | ${flagStr(p.flags)} |`);
  md.push('', `_위키 문서가 없거나 생일이 안 맞아 뺀 줄: ${bdayNoDoc}개._`, '');
}

md.push(`## ③ 일정 (3일 전 ~ ${EVENT_DAYS}일 뒤)`, '');
if (!events.length) md.push('_이 기간에 적힌 일정 없음 — `일정.json`을 채워라._', '');
for (const e of events) {
  const k = dayDiff(DATE, e.date);
  const when = k === 0 ? '오늘' : k > 0 ? `D-${k}` : `${-k}일 전`;
  md.push(`### ${e.date}${e.time ? ` ${e.time}` : ''} (${when}) · ${e.kind} — ${e.title}`, '', `출처: ${e.source}`, '');
  for (const p of e.people) md.push(`- **${p.name}** ${p.role ? `(${p.role})` : ''} — ${p.birth || '생년월일 ?'} · ${p.check} ${flagStr(p.flags)}`);
  if (e.people.length) md.push('');
}

mkdirSync(OUT_DIR, { recursive: true });
const mdPath = join(OUT_DIR, `${DATE}.md`);
// 같은 날 다시 돌려도 사람이 적은 「## 고른 것」은 지우지 않는다 (SKILL.md 4단계가 여기에 적는다)
const picked = existsSync(mdPath) ? (readFileSync(mdPath, 'utf8').split(/\n(?=## 고른 것)/)[1] ?? '') : '';
writeFileSync(mdPath, `${md.join('\n')}\n${picked ? `\n${picked.trimEnd()}\n` : ''}`);
writeFileSync(join(OUT_DIR, `${DATE}.json`), JSON.stringify({ date: DATE, collectedAt: stamp, status, trends: trendList, homonyms, notPeople, birthdays: bdayList, events }, null, 2));
console.log(md.join('\n'));
console.log(`\n→ ${mdPath.replace(`${ROOT}/`, '')}`);
