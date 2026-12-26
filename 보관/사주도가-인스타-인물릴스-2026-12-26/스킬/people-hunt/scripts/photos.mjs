#!/usr/bin/env node
/**
 * 「사람들이 많이 쓰는 사진」 찾기 — 네이버 이미지 검색 상위를 한 장으로 떠 둔다 (2026-09-29).
 *
 *   node .claude/skills/people-hunt/scripts/photos.mjs "김도영 금메달" "곽빈 금메달"
 *
 * → marketing/인물후보/사진/<검색어>.png (상위 약 25장 격자)
 *
 * 🔴 사진은 「안전한 것」이 아니라 **사람들이 그 사람 하면 떠올리는 것**을 쓴다 (사장님, 2026-09-29).
 *    위키미디어 자유 이미지로 고르면 화제와 상관없는 옛 사진이 나온다. 그 화제에 대해
 *    **상위 결과에 여러 번 반복되는 장면**이 곧 많이 쓰이는 사진이다 — 한 장만 뜬 장면은 고르지 않는다.
 *    검색어는 「이름 + 화제어」(예: 「김도영 금메달」). 이름만 넣으면 옛 사진이 섞인다.
 * ⚠️ 브라우저 도구는 네이버를 막지만 Playwright는 열린다(AGENTS.md 「차단은 도구 정책이지 네트워크가 아니다」).
 */
import { mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const OUT = join(ROOT, 'marketing/인물후보/사진');
const qs = process.argv.slice(2);
if (!qs.length) { console.error('사용법: node photos.mjs "이름 화제어" …'); process.exit(1); }
mkdirSync(OUT, { recursive: true });

const b = await chromium.launch();
const ctx = await b.newContext({
  viewport: { width: 1280, height: 1600 }, locale: 'ko-KR',
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36',
});
for (const q of qs) {
  const p = await ctx.newPage();
  try {
    await p.goto(`https://search.naver.com/search.naver?where=image&sm=tab_jum&query=${encodeURIComponent(q)}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await p.waitForTimeout(4000);   // 격자가 늦게 찬다 — 바로 찍으면 빈 칸이 섞인다
    const file = join(OUT, `${q.replace(/\s+/g, '_')}.png`);
    await p.screenshot({ path: file });
    console.log(`✓ ${q} → ${file.replace(`${ROOT}/`, '')}`);
  } catch (e) { console.log(`🔴 ${q} 실패 — ${e.message}`); }
  await p.close();
}
await b.close();
