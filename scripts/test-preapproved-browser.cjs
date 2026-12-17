'use strict';
// Preapproved Buyers browser test (desktop + mobile) against real database functions, synthetic data only.
// Setup (repo root, disposable local Postgres):
//   createdb core_pab_browser && psql -X -d core_pab_browser -v ON_ERROR_STOP=1 -f scripts/e2e/seed.sql \
//     -f supabase/migrations/20261215154932_core_exact_lp_roster_and_unknown_review.sql \
//     -f supabase/migrations/20261217150000_core_postclose_call_campaigns.sql \
//     -f supabase/migrations/20261217200000_core_preapproved_buyers.sql -f supabase/migrations/20261217220000_core_pab_simplify.sql \
//     -f supabase/migrations/20261217230000_core_pab_agent_outcomes.sql
//   PGURL=postgres://user:pass@127.0.0.1/core_pab_browser node scripts/e2e/mock-supabase.cjs 54329 &
//   MOCK_PORT=54329 NODE_PATH=scripts/e2e/node_modules CHROME=/usr/bin/google-chrome node scripts/test-preapproved-browser.cjs
const { chromium } = require('playwright'), XLSX = require('xlsx');
const assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const root = path.join(__dirname, '..'), MOCK = 'http://127.0.0.1:' + (process.env.MOCK_PORT || 54321);
const MGR = 'e2e-mgr-key-0123456789abcdef0';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); } else { r.writeHead(404); r.end(); } });
const OUTCOMES = ['Select outcome', 'Spoke with buyer', 'Left voicemail', 'No answer', 'Text/email sent', 'No longer looking', 'Working with another lender'];

function workbook(file) {
  const H = ['Date File Started', 'Loan Team Member Name - Loan Partner 1', 'Loan Team Member Name - Loan Partner 2', 'PreQualified Client DateTime', 'Borrower Name', 'Lead Gen Source',
    'Referral Source Name', 'Buyers Agent Contact Name', 'Buyers Agent Phone', 'Buyers Agent Email', 'REASSIGNED TO', 'NEW PRE-APP SENT', 'TALKED TO CLIENT'];
  const row = (name, agent, phone, email, lp, lp2) => [46150, 'Jordan Johnston', lp2 || 'Jordan Johnston', '12/1/2026 9:00:00 AM', name, ' ', ' ', agent || ' ', phone || ' ', email || ' ', lp, null, null];
  const t = [H, row('Sample, Ava', 'Agent Ava', '555-0101', 'ava.agent@example.test', 'Karen'), row('Sample, Ben', null, null, null, 'Karen'), row('Sample, Cy', 'Agent Cy', '555-0103', null, 'Gavin'),
    row('Sample, Dee', null, null, null, null, 'Said Saleh'), row('Sample, Eve', null, null, null, 'Jordan'), row('Sample, Fay', 'Agent Fay', '555-0106', null, 'Osgood'),
    row('Sample, Hal', null, null, null, 'Osgood'), row('Sample, Ivy', null, null, null, 'Osgood'), row('Sample, Jay', null, null, null, 'Osgood'), row('Sample, Gus', null, null, null, 'Said')];
  const d = [['Date File Started', 'Borrower Name', 'Borrower Home Phone', 'Loan Type', 'Loan Amount', 'Buyers Agent Contact Name'],
    [46150, 'Sample, Ava', '555-0199', 'Conventional', 300000, 'Agent Ava'], [46150, 'Sample, Ava', '555-0199', 'Conventional', 300000, 'Agent Ava'],
    [46150, 'Sample, Fay', '555-0196', 'FHA', 200000, 'Agent Fay'], [46150, 'Sample, Hal', '555-0197', 'FHA', 210000, null], [46150, 'Sample, Ivy', '555-0198', 'VA', 220000, null], [46150, 'Sample, Jay', '555-0195', 'FHA', 230000, null]];
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(t), 'Table'); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['OS']]), 'OSGOOD');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(d), 'Data'); XLSX.writeFile(wb, file);
}
async function context(browser, width, height, mgr, hooks) {
  const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 500, hasTouch: width < 500, timezoneId: 'America/New_York' });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
  await ctx.route(/uclucbdkjqyqdvifyptx\.supabase\.co/, async route => {
    const u = new URL(route.request().url()), m = route.request().method(), body = route.request().postData();
    if (hooks && /rpc\/core_pab_api/.test(u.pathname)) {
      let j = null; try { j = JSON.parse(body); } catch (e) {}
      if (j && j.p_action === 'save') { hooks.saves.push(j.p); if (hooks.failNext) { hooks.failNext = false; return route.abort('failed'); } if (hooks.delay) await new Promise(r => setTimeout(r, hooks.delay)); }
    }
    const resp = await fetch(MOCK + u.pathname + u.search, { method: m, headers: route.request().headers(), body: ['GET', 'HEAD'].includes(m) ? undefined : body });
    await route.fulfill({ status: resp.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: await resp.text() });
  });
  await ctx.route(/xlsx(\.full)?\.min\.js/, route => route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js')) }));
  if (mgr) await ctx.addInitScript(k => { try { localStorage.setItem('core.mgrKey.v1', k); } catch (e) {} }, MGR);
  return ctx;
}
function watch(page) {
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && /pab|Preapproved|CorePAB/i.test(m.text())) errors.push('console: ' + m.text()); });
  return errors;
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
  await t.waitFor({ timeout: 15000 });
  return t;
}
async function openPanel(page, lp) {
  await openLp(page, lp); await (await tileOf(page)).click();
  const panel = page.locator('#core-lp-preapproved'); await panel.waitFor(); return panel;
}
const norm = s => String(s).replace(/\s+/g, ' ').trim();
const card = (panel, name) => panel.locator('.pab-card', { hasText: name });
async function counts(panel) { return (await panel.locator('.pab-tile').allTextContents()).map(t => norm(t.replace(/(\d)(\D)/, '$1 $2'))).join(' '); }
async function filter(panel, key) { await panel.locator('.pab-filter[data-pab-filter="' + key + '"]').click(); await panel.page().waitForFunction(k => { const b = document.querySelector('#core-lp-preapproved .pab-filter[data-pab-filter="' + k + '"]'); return b && b.classList.contains('on'); }, key); }
function iso(d) { return new Date(Date.now() + d * 864e5 - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10); }

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port, browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
  const file = path.join(os.tmpdir(), 'pab-test.xlsx'); workbook(file);
  try {
    // 1. Manager uploads the spreadsheet in the Weekly Data Hub (existing import, unchanged).
    {
      const ctx = await context(browser, 1366, 900, true), page = await ctx.newPage(), errors = watch(page);
      await open(page, base);
      assert.equal(await page.evaluate(() => CoreApp.state.tier), 'manager');
      await page.evaluate(() => { if (!document.getElementById('ctWeeklyOpsHub')) { const s = document.createElement('section'); s.id = 'ctWeeklyOpsHub'; s.innerHTML = '<div class="ct-v56-hubgrid"></div>'; document.body.appendChild(s); } });
      const hub = page.locator('[data-pab-card]'); await hub.waitFor({ state: 'attached', timeout: 10000 });
      await hub.locator('[data-pab-file]').setInputFiles(file);
      await hub.locator('[data-pab-run]').waitFor({ state: 'attached' });
      const prev = norm(await hub.locator('[data-pab-preview]').textContent());
      for (const s of ['10 buyers from 16 rows', 'Assigned in file: Gavin 1, Karen 2, Osgood 4, Said 1', '1 duplicate row(s) ignored', '2 unresolved', 'Reassigned to Jordan, who has departed', 'Loan Partner 2 on file: Said', '10 new'])
        assert.ok(prev.includes(s), 'preview shows ' + s + ': ' + prev);
      await hub.locator('[data-pab-run]').evaluate(b => b.click());
      await hub.locator('.cx-ok').waitFor({ state: 'attached', timeout: 15000 });
      assert.match(norm(await hub.textContent()), /10 buyers · 10 new · 0 updated · 0 unchanged · 1 duplicate rows ignored · 0 moved to a different LP · 2 unresolved/);
      assert.deepEqual(errors, [], 'no console errors');
      console.log('preapproved: Data Hub upload passed');
      await ctx.close();
    }
    // 2. Assignments for every active LP (tile counts) and Isaak with none.
    {
      const ctx = await context(browser, 1366, 900, false), page = await ctx.newPage();
      await open(page, base);
      for (const [lp, n] of [['Gavin', 1], ['Karen', 2], ['Osgood', 4], ['Said', 1]]) {
        await openLp(page, lp);
        const t = norm(await (await tileOf(page)).textContent());
        assert.ok(t.includes(n + 'Assigned') && t.includes(n + 'Remaining') && t.includes('0Completed'), lp + ' tile: ' + t);
        assert.ok(!/Jordan/.test(t), 'no Jordan on the tile');
      }
      await openLp(page, 'Isaak'); await page.waitForTimeout(1500);
      assert.equal(await page.locator('#core-today button.pab-today').count(), 0, 'Isaak has no buyers, no tile');
      console.log('preapproved: assignments for every active LP passed');
      await ctx.close();
    }
    // 3. Karen, desktop: Call -> Select outcome -> Save -> Next buyer.
    {
      const hooks = { saves: [], failNext: false, delay: 0 };
      const ctx = await context(browser, 1366, 900, false, hooks), page = await ctx.newPage(), errors = watch(page);
      await open(page, base);
      await openLp(page, 'Karen');
      assert.ok(await page.evaluate(() => { const t = document.querySelector('#core-today .pab-today'), l = document.querySelector('#core-today .cx-lp-worklists'); return !!(t && l && (t.compareDocumentPosition(l) & Node.DOCUMENT_POSITION_FOLLOWING)); }), 'tile is above the other lists');
      let panel = await openPanel(page, 'Karen');
      let text = norm(await panel.innerText());  // what the LP sees (collapsed Details excluded)
      assert.ok(text.includes('Contact your assigned buyers and record the outcome.'), 'description');
      assert.ok(!/Jordan/.test(text), 'no Jordan references in the LP list');
      assert.equal(await counts(panel), '2 Assigned 2 Remaining 0 Completed');
      assert.equal((await panel.locator('.pab-filter').allTextContents()).map(norm).join(' '), 'Remaining (2) Follow-ups (0) All Buyers (2)');
      assert.ok(await panel.locator('.pab-filter[data-pab-filter="remaining"].on').count(), 'Remaining is the default');
      assert.ok(!/Karen/.test(text), 'LP name is not repeated inside the list (it is in the page heading)');
      const ava = card(panel, 'Sample, Ava');
      const at = norm(await ava.textContent());
      assert.ok(/^Sample, Ava ?Not contacted ?555-0199 ?Realtor: Agent Ava 555-0101 ?\$300,000 Conventional/.test(at), 'compact card: ' + at);
      assert.equal(await ava.locator('a[href="tel:5550199"]').count(), 1, 'clickable buyer phone');
      assert.deepEqual(await ava.locator('[data-pab-outcome] option').allTextContents(), OUTCOMES);
      assert.deepEqual(await ava.locator('[data-pab-agent-outcome] option').allTextContents(), ['Select outcome', 'Spoke with agent', 'Left voicemail', 'No answer', 'Text/email sent']);
      assert.equal(await ava.locator('.pab-r2 a[href="tel:5550101"]').count(), 1, 'clickable agent phone on the card');
      assert.equal(await card(panel, 'Sample, Ben').locator('[data-pab-agent-outcome]').count(), 0, 'no agent dropdown without a realtor on file');
      assert.equal(await ava.locator('.pab-form').count(), 0, 'form hidden until an outcome is selected');
      assert.equal(await panel.locator('details').count(), 2, 'one Details section per card');
      // Selecting an outcome does not save or move the buyer.
      await ava.locator('[data-pab-outcome]').selectOption('voicemail');
      await card(panel, 'Sample, Ava').locator('.pab-form').waitFor();
      await page.waitForTimeout(400);
      assert.equal(hooks.saves.length, 0, 'selecting an outcome does not save');
      assert.equal(await counts(panel), '2 Assigned 2 Remaining 0 Completed', 'counts unchanged before Save');
      const form = card(panel, 'Sample, Ava').locator('.pab-form');
      await form.locator('[data-pab-notes]').fill('Left message about rates');
      await form.locator('[data-pab-fu]').fill(iso(3));
      // Failed save keeps the input and the counts.
      hooks.failNext = true;
      await form.locator('[data-pab-save]').click();
      await card(panel, 'Sample, Ava').locator('.pab-err').waitFor();
      assert.equal(await card(panel, 'Sample, Ava').locator('[data-pab-notes]').inputValue(), 'Left message about rates', 'input kept after a failed save');
      assert.equal(await card(panel, 'Sample, Ava').locator('[data-pab-fu]').inputValue(), iso(3));
      assert.equal(await card(panel, 'Sample, Ava').locator('[data-pab-outcome]').inputValue(), 'voicemail');
      assert.equal(await counts(panel), '2 Assigned 2 Remaining 0 Completed', 'counts unchanged after a failed save');
      // Duplicate submissions: two quick clicks, one save.
      hooks.delay = 600; const before = hooks.saves.length;
      await card(panel, 'Sample, Ava').locator('[data-pab-save]').evaluate(b => { b.click(); b.click(); });
      await page.waitForFunction(() => /1\s*Completed/.test(document.querySelector('#core-lp-preapproved .pab-tiles').textContent), null, { timeout: 10000 });
      hooks.delay = 0;
      assert.equal(hooks.saves.length - before, 1, 'one save for a double click');
      assert.equal(await counts(panel), '2 Assigned 1 Remaining 1 Completed');
      assert.equal(await card(panel, 'Sample, Ava').count(), 0, 'Ava left Remaining after the confirmed save');
      await filter(panel, 'followup');
      assert.match(norm(await card(panel, 'Sample, Ava').textContent()), /Follow-up [A-Z][a-z]{2} \d+, 20\d\d/, 'future follow-up stays in Follow-ups');
      // Refresh: persisted.
      await page.reload(); await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt && window.CorePAB, null, { timeout: 20000 });
      panel = await openPanel(page, 'Karen');
      assert.equal(await counts(panel), '2 Assigned 1 Remaining 1 Completed', 'counts after refresh');
      await filter(panel, 'followup');
      let a2 = card(panel, 'Sample, Ava');
      await a2.locator('summary', { hasText: 'Details' }).click();
      text = norm(await a2.textContent());
      for (const s of ['Left voicemail · Karen', 'Left message about rates', '555-0101', 'ava.agent@example.test', 'Original pre-approval', 'Outreach history'])
        assert.ok(text.includes(s), 'Details after refresh shows ' + s + ': ' + text);
      assert.ok(!/Assigned (to|from)|pab-test\.xlsx/.test(text), 'no assignment/import entries in the LP view: ' + text);
      await card(panel, 'Sample, Ava').locator('summary', { hasText: 'Details' }).click();
      await filter(panel, 'remaining');
      await card(panel, 'Sample, Ben').locator('summary', { hasText: 'Details' }).click();
      assert.ok(!/Outreach history|Assigned/.test(norm(await card(panel, 'Sample, Ben').locator('details').textContent())), 'no history block before any outreach');
      await filter(panel, 'followup');
      a2 = card(panel, 'Sample, Ava');
      // Agent outcome on its own: recorded separately; the buyer stays in Follow-ups (not a buyer conversation).
      await a2.locator('[data-pab-agent-outcome]').selectOption('spoke');
      await card(panel, 'Sample, Ava').locator('[data-pab-save]').click();
      await page.waitForFunction(() => /Agent: Spoke with agent/.test((document.querySelector('#core-lp-preapproved') || {}).textContent || ''), null, { timeout: 10000 });
      assert.equal(hooks.saves[hooks.saves.length - 1].agent_outcome, 'spoke');
      assert.ok(!('outcome' in hooks.saves[hooks.saves.length - 1]), 'agent-only save has no buyer outcome');
      assert.match((await panel.locator('.pab-filter').allTextContents()).join(' '), /Follow-ups \(1\)/, 'buyer still to be reached');
      a2 = card(panel, 'Sample, Ava');
      // Update notes / follow-up / pre-approval without recording an attempt; make the follow-up overdue.
      await a2.locator('[data-pab-update]').click();
      const f2 = card(panel, 'Sample, Ava').locator('.pab-form');
      await f2.locator('[data-pab-fu]').fill(iso(-1));
      await f2.locator('[data-pab-pa]').check();
      await f2.locator('[data-pab-save]').click();
      await page.waitForFunction(() => /Follow-up overdue/.test((document.querySelector('#core-lp-preapproved') || {}).textContent || ''), null, { timeout: 10000 });
      assert.ok(!('outcome' in hooks.saves[hooks.saves.length - 1]), 'update without an outcome');
      assert.match((await panel.locator('.pab-filter').allTextContents()).map(norm).join(' '), /Follow-ups \(1\) · 1 overdue/);
      assert.match(norm(await card(panel, 'Sample, Ava').textContent()), /Follow-up overdue .*New pre-approval sent/);
      assert.equal(await counts(panel), '2 Assigned 1 Remaining 1 Completed', 'a note is not an outreach attempt');
      // Resolve the follow-up: spoke with the buyer, no new date.
      a2 = card(panel, 'Sample, Ava');
      await a2.locator('[data-pab-outcome]').selectOption('spoke');
      const f3 = card(panel, 'Sample, Ava').locator('.pab-form');
      assert.equal(await f3.locator('[data-pab-pa]').isChecked(), true, 'checkbox shows the saved pre-approval');
      await f3.locator('[data-pab-fu]').fill('');
      await f3.locator('[data-pab-save]').click();
      await page.waitForFunction(() => /Follow-ups \(0\)/.test(document.querySelector('#core-lp-preapproved .pab-filters').textContent), null, { timeout: 10000 });
      // Ben: working with another lender resolves the outreach.
      await filter(panel, 'remaining');
      await card(panel, 'Sample, Ben').locator('[data-pab-outcome]').selectOption('other_lender');
      await card(panel, 'Sample, Ben').locator('[data-pab-save]').click();
      await page.waitForFunction(() => /0\s*Remaining/.test(document.querySelector('#core-lp-preapproved .pab-tiles').textContent), null, { timeout: 10000 });
      await filter(panel, 'all');
      text = norm(await panel.locator('.pab-list').textContent());
      assert.ok(text.includes('Outreach resolved · Working with another lender') && text.includes('Spoke with buyer') && !/Closed/.test(text), 'statuses: ' + text);
      assert.equal(await counts(panel), '2 Assigned 0 Remaining 2 Completed');
      // Persisted after a second refresh; the pre-approval box stayed checked.
      await page.reload(); await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt && window.CorePAB, null, { timeout: 20000 });
      panel = await openPanel(page, 'Karen');
      await filter(panel, 'all');
      assert.match(norm(await card(panel, 'Sample, Ava').textContent()), /Spoke with buyer ?Agent: Spoke with agent ?New pre-approval sent/);
      await page.screenshot({ path: path.join(os.tmpdir(), 'pab2-desktop.png') });
      // Other LP lists still work.
      await page.locator('[data-lp-back]').first().click();
      assert.ok(/Your lists/.test(norm(await page.locator('#core-today').textContent())), 'existing LP lists still present');
      assert.deepEqual(errors, [], 'no console errors');
      console.log('preapproved: LP desktop workflow passed');
      await ctx.close();
    }
    // 4. Osgood, mobile: several buyers visible, one-step save works, no overflow.
    {
      const ctx = await context(browser, 390, 844, false), page = await ctx.newPage(), errors = watch(page);
      await open(page, base);
      const panel = await openPanel(page, 'Osgood');
      await page.evaluate(() => document.querySelector('#core-lp-preapproved .pab-filters').scrollIntoView({ block: 'start' }));
      await page.waitForTimeout(500);
      await page.screenshot({ path: path.join(os.tmpdir(), 'pab2-mobile.png') });
      const rects = await page.evaluate(() => Array.from(document.querySelectorAll('#core-lp-preapproved .pab-card')).map(c => { const r = c.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }).concat([[window.innerHeight, window.visualViewport ? Math.round(window.visualViewport.height) : 0]]));
      const vh = await page.evaluate(() => window.innerHeight);
      const visible = rects.slice(0, -1).filter(r => r[0] >= 0 && r[1] <= vh).length;
      assert.ok(visible >= 3, 'at least three buyer cards fully visible on a phone: ' + JSON.stringify(rects));
      await card(panel, 'Sample, Fay').locator('[data-pab-outcome]').selectOption('no_answer');
      await card(panel, 'Sample, Fay').locator('[data-pab-save]').tap();
      await page.waitForFunction(() => /1\s*Completed/.test(document.querySelector('#core-lp-preapproved .pab-tiles').textContent), null, { timeout: 10000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 2, 'no horizontal overflow on mobile: ' + overflow);
      assert.deepEqual(errors, [], 'no console errors');
      console.log('preapproved: LP mobile workflow passed (' + visible + ' cards visible)');
      await ctx.close();
    }
    // 5. Management reporting: detail counts, drill-down, assignment; team-tier summary agrees.
    {
      const ctx = await context(browser, 1366, 900, true), page = await ctx.newPage(), errors = watch(page);
      await open(page, base);
      const cmd = page.locator('#view-core-command');
      let shown = false;
      for (let i = 0; i < 6 && !shown; i++) {
        await page.evaluate(() => { CoreApp.state.cmdTab = 'preapproved'; CoreApp.open('core-command'); });
        shown = await page.waitForFunction(() => { const v = document.querySelector('#view-core-command.active'); return v && /Filter by LP/.test(v.textContent); }, null, { timeout: 5000 }).then(() => true, () => false);
      }
      assert.ok(shown, 'management view opens');
      const head = (await cmd.locator('table.cx-t').first().locator('thead th').allTextContents()).join('|');
      assert.equal(head, 'LP|Assigned|Remaining|Completed|Outreach attempts|Successful contacts|Agent conversations|Follow-ups|Overdue|New pre-approvals|Outreach resolved');
      const row = lp => cmd.locator('table.cx-t').first().locator('tr', { hasText: lp }).first().locator('td').allTextContents();
      // Karen: Ava (voicemail, agent spoke, spoke; pre-approval) + Ben (other lender) -> 4 attempts.
      assert.deepEqual(await row('Karen'), ['Karen', '2', '0', '2', '4', '1', '1', '0', '0', '1', '1']);
      assert.deepEqual(await row('Osgood'), ['Osgood', '4', '3', '1', '1', '0', '0', '1', '0', '0', '0']);
      await cmd.locator('[data-pab-m="Karen|resolved"]').click();
      await page.locator('#pab-mgmt-list').waitFor();
      assert.match(norm(await page.locator('#pab-mgmt-list').textContent()), /Karen · Outreach resolved · 1.*Sample, Ben/);
      await page.locator('[data-pab-lp]').selectOption('needs');
      await page.waitForFunction(() => /Need an LP \(2\)/.test(document.querySelector('#view-core-command').textContent));
      await cmd.locator('[data-pab-m="needs|all"]').click();
      const dee = page.locator('#pab-mgmt-list .pab-card', { hasText: 'Sample, Dee' });
      const opts = await dee.locator('[data-pab-assign-lp] option').allTextContents();
      assert.ok(!opts.includes('Jordan') && opts.includes('Said'), 'assignment options: ' + opts);
      await dee.locator('[data-pab-assign-lp]').selectOption('Said');
      await dee.locator('[data-pab-assign]').click();
      await page.waitForFunction(() => /Need an LP \(1\)/.test(document.querySelector('#view-core-command').textContent), null, { timeout: 10000 });
      assert.deepEqual(errors, [], 'no console errors');
      await ctx.close();
      // Team tier (no passcode): counts-only table from the server matches.
      const c2 = await context(browser, 1366, 900, false), p2 = await c2.newPage();
      await open(p2, base);
      shown = false;
      for (let i = 0; i < 6 && !shown; i++) {
        await p2.evaluate(() => { CoreApp.state.cmdTab = 'preapproved'; CoreApp.open('core-command'); });
        shown = await p2.waitForFunction(() => { const v = document.querySelector('#view-core-command.active'); return v && /Counts only/.test(v.textContent); }, null, { timeout: 5000 }).then(() => true, () => false);
      }
      assert.ok(shown, 'counts-only view opens');
      assert.deepEqual(await p2.locator('#view-core-command table.cx-t').first().locator('tr', { hasText: 'Karen' }).first().locator('td').allTextContents(), ['Karen', '2', '0', '2', '4', '1', '1', '0', '0', '1', '1'], 'server summary = browser counts');
      console.log('preapproved: management reporting passed');
      await c2.close();
    }
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
