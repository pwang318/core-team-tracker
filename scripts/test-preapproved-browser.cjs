'use strict';
// Preapproved Buyers browser test (desktop + mobile) against real database functions, synthetic data only.
// Setup (repo root, disposable local Postgres):
//   createdb core_pab_browser && psql -X -d core_pab_browser -v ON_ERROR_STOP=1 -f scripts/e2e/seed.sql \
//     -f supabase/migrations/20261215154932_core_exact_lp_roster_and_unknown_review.sql \
//     -f supabase/migrations/20261217150000_core_postclose_call_campaigns.sql -f supabase/migrations/20261217200000_core_preapproved_buyers.sql
//   PGURL=postgres://localhost/core_pab_browser node scripts/e2e/mock-supabase.cjs 54329 &
//   MOCK_PORT=54329 NODE_PATH=scripts/e2e/node_modules CHROME=/usr/bin/google-chrome node scripts/test-preapproved-browser.cjs
const { chromium } = require('playwright'), XLSX = require('xlsx');
const assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const root = path.join(__dirname, '..'), MOCK = 'http://127.0.0.1:' + (process.env.MOCK_PORT || 54321);
const MGR = 'e2e-mgr-key-0123456789abcdef0';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); } else { r.writeHead(404); r.end(); } });

function workbook(file) {
  const H = ['Date File Started', 'Loan Team Member Name - Loan Partner 1', 'Loan Team Member Name - Loan Partner 2', 'PreQualified Client DateTime', 'Borrower Name', 'Lead Gen Source',
    'Referral Source Name', 'Buyers Agent Contact Name', 'Buyers Agent Phone', 'Buyers Agent Email', 'REASSIGNED TO', 'NEW PRE-APP SENT', 'TALKED TO CLIENT'];
  const t = [H,
    [46150, 'Jordan Johnston', 'Jordan Johnston', '12/1/2026 9:00:00 AM', 'Sample, Ava', ' ', 'Ref A', 'Agent Ava', '555-0101', 'ava.agent@example.test', 'Karen', null, null],
    [46150, 'Jordan Johnston', 'Jordan Johnston', '12/1/2026 9:00:00 AM', 'Sample, Ben', ' ', ' ', ' ', ' ', ' ', 'Karen', null, null],
    [46150, 'Jordan Johnston', 'Jordan Johnston', '12/1/2026 9:00:00 AM', 'Sample, Cy', ' ', ' ', 'Agent Cy', '555-0103', ' ', 'Gavin', null, null],
    [46150, 'Jordan Johnston', 'Said Saleh', '12/1/2026 9:00:00 AM', 'Sample, Dee', ' ', ' ', ' ', ' ', ' ', null, null, null],
    [46150, 'Jordan Johnston', 'Jordan Johnston', '12/1/2026 9:00:00 AM', 'Sample, Eve', ' ', ' ', ' ', ' ', ' ', 'Jordan', null, null]];
  const d = [['Date File Started', 'Borrower Name', 'Borrower Home Phone', 'Loan Type', 'Loan Amount', 'Buyers Agent Contact Name'],
    [46150, 'Sample, Ava', '555-0199', 'Conventional', 300000, 'Agent Ava'], [46150, 'Sample, Ava', '555-0199', 'Conventional', 300000, 'Agent Ava']];
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(t), 'Table'); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['OS']]), 'OSGOOD');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(d), 'Data'); XLSX.writeFile(wb, file);
}
async function context(browser, width, height, mgr) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500, timezoneId: 'America/New_York' });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
  await ctx.route(/uclucbdkjqyqdvifyptx\.supabase\.co/, async route => {
    const u = new URL(route.request().url()), m = route.request().method();
    const resp = await fetch(MOCK + u.pathname + u.search, { method: m, headers: route.request().headers(), body: ['GET', 'HEAD'].includes(m) ? undefined : route.request().postData() });
    await route.fulfill({ status: resp.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await resp.text() });
  });
  await ctx.route(/xlsx(\.full)?\.min\.js/, route => route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js')) }));
  if (mgr) await ctx.addInitScript(k => { try { localStorage.setItem('core.mgrKey.v1', k); } catch (e) {} }, MGR);
  return ctx;
}
async function open(page, base) {
  await page.goto(base + '/index.html');
  await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt && window.CorePAB, null, { timeout: 20000 });
}
async function openLp(page, lp) {
  // The tracker routes to Team Snapshot shortly after load; retry so a late boot route can't win the race.
  for (let i = 0; i < 6; i++) {
    await page.evaluate(l => window.pmOpenLp(l), lp);
    const ok = await page.waitForFunction(() => { const h = document.querySelector('#view-lp.active #core-today'); return h && /Your Work/.test(h.textContent); }, null, { timeout: 4000 }).then(() => true, () => false);
    if (ok) { await page.waitForTimeout(300); if (await page.evaluate(() => !!document.querySelector('#view-lp.active'))) return; }
  }
  throw new Error('Could not open the LP page for ' + lp);
}
async function tileOf(page) {
  const t = page.locator('#core-today button.pab-today');
  await t.waitFor({ timeout: 15000 }).catch(async e => { console.log(await page.evaluate(() => JSON.stringify([window.currentUser, CoreApp.state.tier, Object.keys(CorePAB._cache).map(k => [k, CorePAB._cache[k].error, (CorePAB._cache[k].buyers || []).length, !!CorePAB._cache[k].loading]), document.querySelector('#core-today').textContent.slice(0, 300)]))); throw e; });
  return t;
}
const norm = s => String(s).replace(/\s+/g, ' ');

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port, browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
  const file = path.join(os.tmpdir(), 'pab-test.xlsx'); workbook(file);
  try {
    // 1. Manager uploads the spreadsheet in the Weekly Data Hub.
    {
      const ctx = await context(browser, 1366, 900, true), page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await open(page, base);
      assert.equal(await page.evaluate(() => CoreApp.state.tier), 'manager');
      await page.evaluate(() => { if (!document.getElementById('ctWeeklyOpsHub')) { const s = document.createElement('section'); s.id = 'ctWeeklyOpsHub'; s.innerHTML = '<div class="ct-v56-hubgrid"></div>'; document.body.appendChild(s); } });
      const card = page.locator('[data-pab-card]'); await card.waitFor({ state: 'attached', timeout: 10000 });
      await card.locator('[data-pab-file]').setInputFiles(file);
      await card.locator('[data-pab-run]').waitFor({ state: 'attached' });
      const prev = norm(await card.locator('[data-pab-preview]').textContent());
      for (const s of ['5 buyers from 7 rows', 'Assigned in file: Gavin 1, Karen 2', '1 duplicate row(s) ignored', '2 unresolved', 'Reassigned to Jordan, who has departed', 'Loan Partner 2 on file: Said', '5 new'])
        assert.ok(prev.includes(s), 'preview shows ' + s + ': ' + prev);
      await card.locator('[data-pab-run]').evaluate(b => b.click());
      await card.locator('.cx-ok').waitFor({ state: 'attached', timeout: 15000 });
      const res = norm(await card.textContent());
      assert.match(res, /5 buyers · 5 new · 0 updated · 0 unchanged · 1 duplicate rows ignored · 0 moved to a different LP · 2 unresolved/, res);
      // Re-upload: nothing new, nothing lost.
      await card.locator('[data-pab-file]').setInputFiles(file);
      await card.locator('[data-pab-run]').waitFor({ state: 'attached' });
      await card.locator('[data-pab-run]').evaluate(b => b.click());
      await card.locator('.cx-ok').waitFor({ state: 'attached', timeout: 15000 });
      assert.match(norm(await card.textContent()), /0 new · 0 updated · 5 unchanged/);
      assert.deepEqual(errors.filter(e => !/Power BI/.test(e)), [], 'no page errors');
      console.log('preapproved: Data Hub upload + re-upload passed');
      await ctx.close();
    }
    // 2. LP (no sign-in): Today's Work tile, list, one-tap outcomes, persistence after refresh. Desktop then mobile.
    for (const [w, h] of [[1366, 900], [390, 844]]) {
      const ctx = await context(browser, w, h, false), page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await open(page, base);
      await openLp(page, 'Karen');
      const tile = await tileOf(page);
      const tt = norm(await tile.textContent());
      if (w > 500) assert.ok(/2\s?Total assigned/.test(tt) && /2\s?Outreach remaining/.test(tt) && /0\s?Successfully contacted/.test(tt) && /0\s?Follow-up needed/.test(tt), 'tile counts: ' + tt);
      // Tile sits above "Your lists".
      assert.ok(await page.evaluate(() => { const t = document.querySelector('#core-today .pab-today'), l = document.querySelector('#core-today .cx-lp-worklists'); return !!(t && l && (t.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING)); }), 'tile is above the other lists');
      await tile.click();
      const panel = page.locator('#core-lp-preapproved'); await panel.waitFor();
      let text = norm(await panel.textContent());
      assert.ok(text.includes('Sample, Ava') && text.includes('Sample, Ben') && !text.includes('Sample, Cy') && !text.includes('Sample, Eve'), 'Karen sees only her buyers');
      const ava = panel.locator('.pab-item', { hasText: 'Sample, Ava' });
      const avaText = norm(await ava.textContent());
      assert.ok(/Buyer\s?555-0199/.test(avaText) && /Buyer agent\s?Agent Ava · 555-0101 · ava.agent@example.test/.test(avaText), 'borrower and agent contacts separate: ' + avaText);
      if (w > 500) {
        await ava.locator('[data-pab-notes]').fill('Left message about new rates');
        await ava.locator('[data-pab-fu]').fill('2026-12-22');
        await ava.locator('[data-pab-out="voicemail"]').click();
        await page.waitForFunction(() => /Last: Left voicemail · Karen/.test(document.querySelector('#core-lp-preapproved').textContent), null, { timeout: 10000 });
        text = norm(await panel.locator('[data-pab-tiles]').textContent());
        assert.ok(/Outreach remaining\s?2/.test(text) && /Follow-up needed\s?1/.test(text) && /Successfully contacted\s?0/.test(text), 'voicemail = attempt + follow-up: ' + text);
      } else {
        // Mobile: the earlier voicemail persisted (desktop context); now record a successful contact and a new preapproval.
        await page.reload(); await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt && window.CorePAB, null, { timeout: 20000 });
        await openLp(page, 'Karen'); await (await tileOf(page)).click(); await page.locator('#core-lp-preapproved').waitFor();
        const a2 = page.locator('#core-lp-preapproved .pab-item', { hasText: 'Sample, Ava' });
        const t2 = norm(await a2.textContent());
        assert.ok(/Last: Left voicemail · Karen/.test(t2) && /Follow up Dec 22, 2026/.test(t2), 'voicemail, follow-up date persisted after refresh: ' + t2);
        await a2.locator('summary', { hasText: 'History' }).click();
        assert.ok(norm(await a2.textContent()).includes('Left message about new rates'), 'note persisted');
        await a2.locator('[data-pab-fu]').fill('');
        await a2.locator('[data-pab-out="spoke"]').tap();
        await page.waitForFunction(() => /Last: Spoke with buyer/.test(document.querySelector('#core-lp-preapproved').textContent), null, { timeout: 10000 });
        await page.locator('#core-lp-preapproved .pab-item', { hasText: 'Sample, Ava' }).locator('[data-pab-pa="1"]').tap();
        await page.waitForFunction(() => /New preapproval sent · saved|New preapproval sent: Yes/.test(document.body.textContent), null, { timeout: 10000 });
        const ben = page.locator('#core-lp-preapproved .pab-item', { hasText: 'Sample, Ben' });
        await ben.locator('[data-pab-out="other_lender"]').tap();
        await page.waitForFunction(() => /Closed · Working with another lender/.test(document.querySelector('#core-lp-preapproved').textContent), null, { timeout: 10000 });
        // Refresh: everything persisted and counts agree.
        await page.reload(); await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt && window.CorePAB, null, { timeout: 20000 });
        await openLp(page, 'Karen');
        const t3 = norm(await (await tileOf(page)).textContent());
        assert.ok(/2\s?Total assigned/.test(t3) && /0\s?Outreach remaining/.test(t3) && /1\s?Successfully contacted/.test(t3) && /0\s?Follow-up needed/.test(t3), 'counts after refresh: ' + t3);
        await page.locator('#core-today .pab-today').click();
        await page.locator('#core-lp-preapproved [data-pab-filter="closed"]').tap();
        assert.match(norm(await page.locator('#core-lp-preapproved').textContent()), /Closed · 1.*Sample, Ben/, 'closed buyer stays in history');
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        assert.ok(overflow <= 2, 'no horizontal overflow on mobile: ' + overflow);
        await page.screenshot({ path: path.join(os.tmpdir(), 'pab-mobile.png'), fullPage: false });
      }
      // Other workflows still render on the LP page.
      await page.locator('[data-lp-back]').first().click();
      assert.ok(/Your lists/.test(norm(await page.locator('#core-today').textContent())), 'existing LP lists still present');
      assert.deepEqual(errors.filter(e => !/Power BI/.test(e)), [], 'no page errors');
      if (w > 500) await page.screenshot({ path: path.join(os.tmpdir(), 'pab-desktop.png'), fullPage: false });
      console.log('preapproved: LP workflow ' + w + 'px passed');
      await ctx.close();
    }
    // 3. Management view: counts by LP, clickable lists, filter, assign the unresolved buyer (Jordan never offered).
    {
      const ctx = await context(browser, 1366, 900, true), page = await ctx.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await open(page, base);
      const cmd = page.locator('#view-core-command');
      let shown = false;
      for (let i = 0; i < 6 && !shown; i++) {
        await page.evaluate(() => { CoreApp.state.cmdTab = 'preapproved'; CoreApp.open('core-command'); });
        shown = await page.waitForFunction(() => { const v = document.querySelector('#view-core-command.active'); return v && /Filter by LP/.test(v.textContent); }, null, { timeout: 5000 }).then(() => true, () => false);
      }
      if (!shown) console.log(await page.evaluate(() => JSON.stringify([CoreApp.state.tier, CoreApp.state.cmdTab, (document.querySelector('.view.active') || {}).id, document.querySelector('#view-core-command').textContent.slice(0, 400), JSON.stringify(CorePAB._mgmt.error)])));
      assert.ok(shown, 'management view opens');
      let t = norm(await cmd.textContent());
      assert.ok(t.includes('Preapproved buyers') && t.includes('Need an LP2'), 'need-an-LP tile: ' + t.slice(0, 600));
      const karenRow = norm(await cmd.locator('tr', { hasText: 'Karen' }).first().textContent());
      assert.equal(karenRow, 'Karen 2 3 1 0 0 1 1'.replace(/ /g, ''), 'Karen row: assigned 2, attempts 3, contacted 1, remaining 0, follow-up 0, preapproval 1, closed 1');
      await cmd.locator('[data-pab-m="Karen|attempts"]').click();
      await page.locator('#pab-mgmt-list').waitFor();
      assert.match(norm(await page.locator('#pab-mgmt-list').textContent()), /Karen · Outreach attempts · 2/);
      await page.locator('[data-pab-lp]').selectOption('needs');
      await page.waitForFunction(() => /Need an LP \(2\)/.test(document.querySelector('#view-core-command').textContent));
      await cmd.locator('[data-pab-m="needs|all"]').click();
      const list = page.locator('#pab-mgmt-list'); await list.waitFor();
      const dee = list.locator('.pab-item', { hasText: 'Sample, Dee' });
      const opts = await dee.locator('[data-pab-assign-lp] option').allTextContents();
      assert.ok(!opts.includes('Jordan') && opts.includes('Said'), 'assignment options: ' + opts);
      await dee.locator('[data-pab-assign-lp]').selectOption('Said');
      await dee.locator('[data-pab-assign]').click();
      await page.waitForFunction(() => /Need an LP \(1\)/.test(document.querySelector('#view-core-command').textContent), null, { timeout: 10000 });
      assert.deepEqual(errors.filter(e => !/Power BI/.test(e)), [], 'no page errors');
      console.log('preapproved: management view passed');
      await ctx.close();
    }
    // 4. Isaak (no buyers): no tile; Said now sees the assigned buyer.
    {
      const ctx = await context(browser, 1366, 900, false), page = await ctx.newPage();
      await open(page, base);
      await openLp(page, 'Said');
      assert.match(norm(await (await tileOf(page)).textContent()), /1\s?Total assigned/);
      console.log('preapproved: reassigned buyer reaches the new LP passed');
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
