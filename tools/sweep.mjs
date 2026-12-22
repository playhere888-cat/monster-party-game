// 怪獸派對靜態版偵測（2026-12-22）：手機 390px 自動跑五款各一局，
// 檢查零橫向溢出、無 pageerror、關鍵流程可完成，含防連點/爆炸字卡/切背景回歸檢查。
// 執行方式（沿用 monster tools/sweep.mjs 慣例）：
//   node tools/sweep.mjs
//   PLAYWRIGHT=/path/to/playwright-core node tools/sweep.mjs   # playwright 不在 node_modules 時
// 需要 playwright（或 playwright-core）與 Chromium；本機現有：PLAYWRIGHT=/tmp/pwtest/node_modules/playwright-core
// 有問題時結束碼為 1。外部資源（字體/瀏覽人數 API）一律擋掉，不算訪客數。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const req = createRequire(import.meta.url);
let chromium = null;
for (const cand of [process.env.PLAYWRIGHT, 'playwright', 'playwright-core', '/tmp/pwtest/node_modules/playwright-core'].filter(Boolean)) {
  try { ({ chromium } = req(cand)); if (chromium) break; } catch (e) { /* try next */ }
}
if (!chromium) { console.error('FAIL 找不到 playwright，請設 PLAYWRIGHT=/path/to/playwright-core'); process.exit(1); }

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', png: 'image/png', jpg: 'image/jpeg', svg: 'image/svg+xml', webp: 'image/webp', json: 'application/json' };
const server = http.createServer((q, r) => {
  const p = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!p.startsWith(root + path.sep) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'content-type': types[p.split('.').pop()] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(r);
}).listen(0);
await new Promise(r => server.once('listening', r));
const url = `http://localhost:${server.address().port}/`;

const fails = [], passes = [];
const ok = (name, cond, extra = '') => { (cond ? passes : fails).push(name + (extra ? ' — ' + extra : '')); console.log((cond ? 'PASS ' : 'FAIL ') + name + (extra ? ' — ' + extra : '')); };

const browser = await chromium.launch();
const ctx = await browser.newContext({
  viewport: { width: 390, height: 844 }, locale: 'zh-TW', timezoneId: 'Asia/Taipei',
  reducedMotion: 'reduce', hasTouch: true, isMobile: true,
});
await ctx.route(u => !u.href.startsWith(url), r => r.abort());
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
const pageErrors = [];
page.on('pageerror', e => pageErrors.push(e.message));
page.on('console', m => { if (m.type() === 'error' && !/net::ERR_|Failed to load resource/.test(m.text())) pageErrors.push('console: ' + m.text().slice(0, 200)); });
page.on('dialog', d => d.dismiss().catch(() => {}));
// 固定亂數種子，流程可重跑
await page.addInitScript(() => {
  let a = 42;
  Math.random = function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
});

const overflow = async label => {
  const w = await page.evaluate(() => Math.max(document.documentElement.scrollWidth, document.body.scrollWidth));
  ok(`零橫向溢出 ${label}`, w <= 391, `scrollWidth=${w}`);
};
const boomVisible = () => page.evaluate(() => !document.getElementById('drinkBoom').hidden);
async function dismissBoom() {
  if (!(await boomVisible())) return false;
  await page.waitForTimeout(380); // 顯示後 300ms 內不可點掉
  await page.mouse.click(195, 420);
  await page.waitForTimeout(380); // 點掉後 300ms 冷卻
  return !(await boomVisible());
}
async function gotoHome() {
  await page.evaluate(() => { const b = document.getElementById('backBtn'); if (b && !document.getElementById('gameScreen').hidden) b.click(); });
  await page.waitForTimeout(150);
}
async function startGame(id, count) {
  await gotoHome();
  await page.click(`.game-card[data-game="${id}"]`);
  await page.waitForTimeout(120);
  if (count) { await page.click(`#countPills [data-count="${count}"]`); await page.waitForTimeout(120); }
  await page.click('#startPlayBtn');
  await page.waitForTimeout(300);
  await overflow(id);
}

try {
  await page.goto(url);
  await page.waitForTimeout(400);
  await overflow('home');
  await page.click('#ageOk');
  await page.waitForTimeout(1150); // 加入主畫面提醒
  if (await page.evaluate(() => !document.getElementById('installOverlay').hidden)) await page.click('#installLater');
  await page.waitForTimeout(200);

  // ---- 回歸：爆炸字卡 300ms 保護＋冷卻、timer registry 清理、claim 鎖 ----
  const unit = await page.evaluate(async () => {
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const out = {};
    showDrinkBoom('測試', '有人喝了', 1);
    document.getElementById('drinkBoom').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    out.boomEarlyKept = !document.getElementById('drinkBoom').hidden;
    await sleep(360);
    document.getElementById('drinkBoom').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    out.boomDismissed = document.getElementById('drinkBoom').hidden;
    let clicks = 0;
    const btn = document.createElement('button'); btn.textContent = 'x';
    btn.addEventListener('click', () => clicks++); document.body.appendChild(btn);
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    out.cooldownSwallowed = clicks === 0;
    await sleep(360);
    btn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    out.afterCooldownOk = clicks === 1;
    btn.remove();
    let fired = 0;
    later(() => fired++, 30);
    clearGameTimers();
    await sleep(80);
    out.registryCleared = fired === 0;
    const G = {};
    out.claimOnce = claim(G, 'k') === true && claim(G, 'k') === false;
    return out;
  });
  ok('爆炸字卡 300ms 內不可點掉', unit.boomEarlyKept);
  ok('爆炸字卡 300ms 後可點掉', unit.boomDismissed);
  ok('點掉後 300ms 冷卻吞點', unit.cooldownSwallowed);
  ok('冷卻後點按恢復', unit.afterCooldownOk);
  ok('clearGameTimers 取消待執行回呼', unit.registryCleared);
  ok('claim 結算鎖只放行一次', unit.claimOnce);

  // ---- 1. 大公杯丟金幣（3 人，含滑出放開） ----
  await startGame('mug', 3);
  let throws = 0, slidOut = false;
  for (let i = 0; i < 60; i++) {
    const st = await page.evaluate(() => ({
      main: document.getElementById('holdMain').textContent,
      disabled: document.getElementById('holdBtn').disabled,
      hist: document.querySelectorAll('#mugHist .score-chip').length,
    }));
    if (st.main.includes('再來一杯')) break;
    if (st.disabled) { await page.waitForTimeout(200); continue; }
    await page.locator('#holdBtn').scrollIntoViewIfNeeded();
    const box = await page.locator('#holdBtn').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.waitForTimeout(320);
    if (!slidOut) { await page.mouse.move(20, 120, { steps: 5 }); slidOut = true; } // 手指滑出按鈕外放開
    await page.mouse.up();
    throws++;
    await page.waitForFunction(() => !document.getElementById('holdBtn').disabled, null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(80);
  }
  const mug = await page.evaluate(() => ({
    main: document.getElementById('holdMain').textContent,
    hist: document.querySelectorAll('#mugHist .score-chip').length,
    coins: document.querySelectorAll('.falling-coin').length,
    tally: [...document.querySelectorAll('#tallyChips .amt')].map(e => parseInt(e.textContent) || 0),
  }));
  ok('金幣一局完成（爆杯結算）', mug.main.includes('再來一杯'), `throws=${throws} hist=${mug.hist}`);
  ok('金幣滑出放開有結算不卡住', slidOut && mug.hist >= 3);
  ok('金幣入帳（丟最少＋爆杯）', mug.tally.reduce((a, b) => a + b, 0) >= 2, `tally=${mug.tally}`);
  ok('金幣動畫同時數量受控', mug.coins <= 6, `coins=${mug.coins}`);

  // ---- 2. 海底撲克（54 張翻完） ----
  await startGame('poker', 3);
  let flips = 0;
  for (let i = 0; i < 140; i++) {
    if (await page.evaluate(() => !!document.getElementById('pokerAgain'))) break;
    if (await boomVisible()) { await dismissBoom(); continue; }
    const joker = page.locator('#jokerPanel [data-joker-rank]').first();
    if (await joker.count()) { await joker.click(); await page.waitForTimeout(450); continue; }
    const side = await page.evaluate(() => {
      for (const sd of ['left', 'right']) if (document.getElementById('seaPile-' + sd).classList.contains('tappable')) return sd;
      return null;
    });
    if (!side) { await page.waitForTimeout(250); continue; }
    await page.click('#seaPile-' + side);
    flips++;
    await page.waitForTimeout(140); // reduced-motion 翻牌鎖 60ms
  }
  if (await boomVisible()) await dismissBoom();
  const poker = await page.evaluate(() => ({
    again: !!document.getElementById('pokerAgain'),
    deck: document.getElementById('deckNum')?.textContent,
  }));
  ok('撲克 54 張翻完結算', poker.again && poker.deck === '0', `flips=${flips} deck=${poker.deck}`);
  await overflow('poker-end');

  // ---- 3. 怪獸幸運轉盤（跑滿一輪含黃金最後轉，3 人） ----
  await startGame('wheel', 3);
  let wheelTurns = 0, sawGolden = false;
  for (let t = 0; t < 3; t++) {
    const btnText = await page.evaluate(() => document.getElementById('spinBtn').textContent);
    if (btnText.includes('黃金')) sawGolden = true;
    await page.click('#spinBtn'); // 命運盤
    await page.waitForFunction(() => !document.getElementById('spinBtn').disabled, null, { timeout: 8000 });
    await page.click('#spinBtn'); // 玩家盤
    // 等指定選人或結算完成（按鈕回到轉命運盤）
    for (let i = 0; i < 40; i++) {
      await page.waitForTimeout(250);
      const st = await page.evaluate(() => ({
        pick: !!document.querySelector('#wheelPick [data-pick]'),
        btn: document.getElementById('spinBtn').textContent,
        disabled: document.getElementById('spinBtn').disabled,
      }));
      if (st.pick) { await dismissBoom(); await page.click('#wheelPick [data-pick]'); continue; }
      if (!st.disabled && st.btn.includes('轉命運盤')) break;
    }
    await dismissBoom();
    wheelTurns++;
  }
  ok('轉盤一輪完成（3 轉）', wheelTurns === 3);
  ok('黃金最後轉在最後一人出現', sawGolden);
  await overflow('wheel-end');

  // ---- 4. 怪獸賽跑（10 人效能＋加油連點） ----
  await startGame('race', 10);
  await page.click('#raceBtn');
  let cheers = 0;
  for (let i = 0; i < 90; i++) {
    await page.waitForTimeout(300);
    const st = await page.evaluate(() => ({
      btn: document.getElementById('raceBtn').textContent,
      designate: !!document.getElementById('raceSkip'),
      runners: document.querySelectorAll('.runner').length,
    }));
    if (st.designate) break;
    if (st.btn.includes('加油') && cheers < 12) { await page.click('#raceBtn').catch(() => {}); cheers++; }
  }
  const race = await page.evaluate(() => ({
    designate: !!document.getElementById('raceSkip'),
    runners: document.querySelectorAll('.runner').length,
    transform: document.getElementById('runner0')?.style.transform || '',
    badges: [...document.querySelectorAll('.rank-badge')].filter(b => !b.hidden).length,
  }));
  ok('賽跑 10 人完賽進指定', race.designate && race.runners === 10, `cheers=${cheers} badges=${race.badges}`);
  ok('賽跑 runner 用 transform 移動', race.transform.includes('translate3d'), race.transform);
  if (race.designate) await page.click('#raceSkip');
  await page.waitForTimeout(200);
  ok('賽跑指定/放過後可再跑', await page.evaluate(() => document.getElementById('raceBtn').textContent.includes('再跑')));
  await overflow('race-end');

  // ---- 5. 時間管理大師（3 人，含切背景作廢） ----
  await startGame('timer', 3);
  let voidChecked = false;
  for (let p = 0; p < 3; p++) {
    await page.waitForTimeout(380); // 交接畫面防連點 300ms
    await page.click('#timerReady');
    await page.waitForTimeout(150);
    await page.click('#timerBtn'); // 開始
    await page.waitForTimeout(450 + p * 700); // 每人秒數拉開，走最遠喝＋指定流程
    if (p === 0 && !voidChecked) {
      await page.evaluate(() => {
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
        document.dispatchEvent(new Event('visibilitychange'));
        Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
        document.dispatchEvent(new Event('visibilitychange'));
      });
      await page.waitForTimeout(200);
      const voidTxt = await page.evaluate(() => document.getElementById('stage').textContent);
      ok('時間大師切背景作廢並提示重按', voidTxt.includes('作廢'));
      voidChecked = true;
      await page.click('#timerReady'); // 重新計時
      await page.waitForTimeout(150);
      await page.click('#timerBtn');
      await page.waitForTimeout(450);
    }
    await page.click('#timerBtn'); // 停
    await page.waitForTimeout(250);
  }
  await dismissBoom();
  const timer = await page.evaluate(() => ({
    skip: !!document.getElementById('timerSkip'),
    again: !!document.getElementById('timerAgain'),
    rows: document.querySelectorAll('.timer-row').length,
  }));
  ok('時間大師揭曉完成', timer.rows === 3 && (timer.skip || timer.again), JSON.stringify(timer));
  if (timer.skip) { await page.click('#timerSkip'); await page.waitForTimeout(200); }
  ok('時間大師可再來一輪', await page.evaluate(() => !!document.getElementById('timerAgain')));
  await overflow('timer-end');

  // ---- 離開遊戲清理：轉盤轉動中離開，舊回呼不得在首頁結算 ----
  await startGame('wheel', 3);
  const tallyBefore = await page.evaluate(() => document.getElementById('tallyChips').textContent);
  await page.click('#spinBtn');
  await page.waitForTimeout(120);
  await page.click('#backBtn');
  await page.waitForTimeout(1600);
  const after = await page.evaluate(() => ({
    home: !document.getElementById('homeScreen').hidden,
    boom: !document.getElementById('drinkBoom').hidden,
  }));
  ok('轉動中離開不殘留結算/字卡', after.home && !after.boom);

  // ---- 英文版 smoke ----
  await page.click('.lang-switch button[data-lang="en"]');
  await page.waitForTimeout(300);
  ok('英文版切換', await page.evaluate(() => document.title === 'Monster Party Game'));
  await overflow('home-en');
} catch (e) {
  ok('sweep 流程例外', false, e.message.split('\n')[0]);
}

ok('無 pageerror', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
console.log(`\n=== ${passes.length} PASS / ${fails.length} FAIL ===`);
await browser.close();
server.close();
process.exit(fails.length ? 1 : 0);
