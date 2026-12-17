'use strict';
// Browser test (desktop + mobile) for the 30/60/90-day call campaign UI with synthetic data only.
// Run: NODE_PATH=<dir with playwright + xlsx> CHROME=/path/to/chrome node scripts/test-postclose-browser.cjs
const { chromium } = require('playwright'), XLSX = require('xlsx');
const assert = require('node:assert/strict'), http = require('node:http'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const root = path.join(__dirname, '..'), TODAY = '2026-12-17';
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (f.startsWith(root) && fs.existsSync(f) && fs.statSync(f).isFile()) { r.writeHead(200, { 'content-type': mime[path.extname(f)] || 'application/octet-stream' }); r.end(fs.readFileSync(f)); } else { r.writeHead(404); r.end(); } });

const loan = (n, lp, name) => ({ loan_number: n, borrower_name: name, lp_owner: lp, ownership_status: 'verified', funding_verified: true, closed_date: '2026-11-01' });
const task = (id, n, type, status, plan, lp) => ({ id, task_key: 'PC' + type.slice(2) + ':' + n, task_type: type, loan_number: n, owner_lp: lp, due_date: plan || '2026-12-10', plan_week: plan, status, row_version: 1, script_checks: {} });
const loans = [loan('9000000001', 'Gavin', 'Test, Alpha'), loan('9000000002', 'Gavin', 'Test, Bravo'), loan('9000000003', 'Gavin', 'Test, Charlie'), loan('9000000004', 'Karen', 'Test, Delta'),
  loan('9000000005', 'Jordan', 'Test, Echo'), loan('9000000006', 'Gavin', 'Test, Foxtrot')];
const tasks = [task('t1', '9000000001', 'pc30', 'open', TODAY, 'Gavin'), task('t2', '9000000002', 'pc60', 'completed', TODAY, 'Gavin'), task('t3', '9000000003', 'pc90', 'open', TODAY, 'Gavin'),
  task('t4', '9000000004', 'pc60', 'open', TODAY, 'Karen'), task('t5', '9000000005', 'pc30', 'needs_review', TODAY, null), task('t6', '9000000006', 'pc30', 'open', '2026-12-03', 'Gavin')];
const blocks = [{ id: 'b1', block_date: TODAY, starts_at: '11:00:00', ends_at: '12:00:00', status: 'scheduled', note: 'First biweekly 30/60/90 call block' },
  { id: 'b2', block_date: '2027-01-07', starts_at: '11:00:00', ends_at: '12:00:00', status: 'scheduled', note: 'Confirmed block' }];
const imports = [{ kind: 'postclose_calls', status: 'partial', plan_date: TODAY, imported_at: TODAY + 'T15:00:00Z', file_name: 'calls.xlsx', accepted_rows: 5, tasks_created: 2, exceptions: [{ loan: '9000000005', borrower: 'Test, Echo', issue: 'No active LP (Jordan); assign in Production Command' }] }];

function workbook(file) {
  const H = ['Loan Team Member Name - Loan Partner 2', 'Loan Number', 'Est Closing Date', 'Borrower Name'];
  const rows = [['PAST 30 DAYS'], H, ['Gavin Dill', '9000000001', '2026-12-01', 'Test, Alpha'], ['Jordan Johnston', '9000000005', '2026-12-02', 'Test, Echo'], ['PAST 60 DAYS'], ['Gavin Dill', '9000000002', '2026-11-01', 'Test, Bravo'], ['Karen De La Riva', '9000000007', '2026-11-02', 'Test, Golf']];
  const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows), 'Table'); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(rows.slice(0, 4)), 'GAVIN');
  XLSX.writeFile(wb, file);
}

(async () => {
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = 'http://127.0.0.1:' + server.address().port, browser = await chromium.launch({ executablePath: process.env.CHROME || undefined, args: ['--no-sandbox'] });
  const xlsxFile = path.join(os.tmpdir(), 'pc-test.xlsx'), csvFile = path.join(os.tmpdir(), 'pc-test.csv'); workbook(xlsxFile);
  fs.writeFileSync(csvFile, 'Loan Team Member Name - Loan Partner 2,Loan Number,Est Closing Date,Borrower Name\nGavin Dill,9000000001,2026-12-01,"Test, Alpha"\nSaid Saleh,9000000008,2026-10-20,"Test, Hotel"\n');
  try {
    for (const [width, height, tier] of [[1366, 900, 'manager'], [390, 844, 'team']]) {
      const ctx = await browser.newContext({ viewport: { width, height }, isMobile: width < 500, timezoneId: 'America/New_York' });
      const page = await ctx.newPage(), errors = [], calls = [];
      await page.clock.setFixedTime(new Date(TODAY + 'T15:30:00Z'));
      page.on('pageerror', e => errors.push(e.message));
      await page.route('**/*', async route => {
        const u = new URL(route.request().url());
        if (u.hostname === '127.0.0.1') return route.continue();
        if (/xlsx\.full\.min\.js$/.test(u.pathname)) return route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(require.resolve('xlsx/dist/xlsx.full.min.js')) });
        const fn = (u.pathname.match(/\/rpc\/([a-z_]+)/) || [])[1], body = route.request().postDataJSON ? (() => { try { return route.request().postDataJSON(); } catch (e) { return null; } })() : null;
        const ok = j => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(j) });
        if (fn) calls.push({ fn, body });
        if (fn === 'core_api_load') return ok({ tier, tasks, loans, imports, coverage: [], corrections: [], signoffs: [], activity_today: [], activity_day: TODAY });
        if (fn === 'core_api_session') return ok({ tier });
        if (fn === 'core_api_call_blocks') return ok({ blocks, next: blocks[0] });
        if (fn === 'core_import_postclose') return ok({ block_date: body.p_block, accepted: body.p_rows.length, created: 1, existing: 2, reopened: 0, brought_forward: 1, already_done: 1, carried: 0, duplicates: 0, exceptions: [{ loan: '9000000005', borrower: 'Test, Echo', issue: 'No active LP (Jordan); assign in Production Command' }] });
        if (fn) return ok([]);
        if (u.pathname.includes('/rest/v1/')) return ok([]);
        return route.fulfill({ status: 204, body: '' });
      });
      await page.goto(base + '/index.html');
      await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt, null, { timeout: 15000 });

      // LP dashboard: Gavin's campaign tiles.
      await page.evaluate(() => { window.pmOpenLp('Gavin'); });
      await page.waitForFunction(() => { const h = document.querySelector('#core-today'); return h && /30\/60\/90-day calls/.test(h.textContent); }, null, { timeout: 20000 });
      const shortcut = page.locator('#core-today button', { hasText: '30/60/90-day calls' }).first();
      assert.match(await shortcut.textContent(), /3 to call · Today · 11 AM–12 PM ET/, 'shortcut shows remaining calls and the call block');
      await shortcut.click();
      const panel = page.locator('#core-lp-postclosing');
      await panel.waitFor();
      const text = (await panel.textContent()).replace(/\s+/g, ' ');
      for (const s of ['Next call block', 'Today · 11 AM–12 PM ET', 'Total assigned4', '30-day calls2', '60-day calls1', '90-day calls1', 'Completed1', 'Remaining3', 'Completion25%', '1 carried forward'])
        assert.ok(text.includes(s), width + ': panel shows ' + s + ' in: ' + text.slice(0, 400));
      assert.ok(!/Overdue calls/.test(text), 'no overdue tile');
      for (const [tile, n] of [['pc30', 2], ['pc60', 1], ['pc90', 1], ['pc-done', 1], ['pc-left', 3], ['pc-all', 4]]) {
        await panel.locator('[data-tile="' + tile + '"]').first().click();
        const wl = page.locator('#core-worklist');
        await wl.waitFor();
        assert.equal(await wl.locator('.cx-item, [data-task]').count() >= n, true, tile + ' opens its worklist');
      }
      // Jordan's call does not appear for an active LP and Jordan is not offered as an LP page.
      assert.ok(!(await page.locator('#core-today').textContent()).includes('Test, Echo'));

      // Production Command → 30/60/90 calls.
      await page.evaluate(() => { CoreApp.state.cmdTab = 'postclose'; });
      await page.evaluate(() => window.openView ? null : null);
      await page.evaluate(() => { const b = document.querySelector('[data-core-nav="core-command"], [onclick*="core-command"]'); if (b) b.click(); else if (window.CoreApp && CoreApp.open) CoreApp.open('core-command'); });
      await page.waitForTimeout(300);
      const cmd = page.locator('#view-core-command');
      if (!(await cmd.isVisible())) await page.evaluate(() => { document.querySelectorAll('.view').forEach(v => v.classList.remove('active')); document.getElementById('view-core-command').classList.add('active'); CoreApp.render && CoreApp.render(); });
      await page.locator('#view-core-command [data-tab="postclose"]').click();
      const ctext = (await cmd.textContent()).replace(/\s+/g, ' ');
      for (const s of ['Next call block: Today · 11 AM–12 PM ET', 'Team calls', 'Need an LP', 'Call block schedule', 'Campaign history', 'Import history', 'No active LP (Jordan)'])
        assert.ok(ctext.includes(s), 'command shows ' + s);
      assert.equal(await cmd.locator('[data-bk-save]').count() > 0, tier === 'manager', 'only the Production Manager can edit the schedule');
      assert.ok(!/Jordan<\/b><\/td>/.test(await cmd.innerHTML()), 'Jordan has no LP row');

      // Weekly Data Hub card: Excel preview + import, then CSV preview.
      await page.evaluate(() => { const h = document.getElementById('ctWeeklyOpsHub'); if (!h && window.ctV56EnsureHub) window.ctV56EnsureHub(); });
      let card = page.locator('[data-core-postclose-card]');
      if (!(await card.count())) {
        await page.evaluate(() => { const s = document.createElement('section'); s.id = 'ctWeeklyOpsHub'; s.innerHTML = '<div class="ct-v56-hubgrid"></div>'; document.body.appendChild(s); });
        await page.waitForTimeout(200);
      }
      card = page.locator('[data-core-postclose-card]');
      await card.waitFor({ state: 'attached' });
      assert.match((await card.textContent()).replace(/\s+/g, ' '), /Last successful upload: .* 5 calls · block Dec 17.*Next call block: Today/);
      await card.locator('[data-pc-file]').setInputFiles(xlsxFile);
      await card.locator('[data-pc-run]').waitFor({ state: 'attached' });
      const prev = (await card.locator('[data-pc-preview]').textContent()).replace(/\s+/g, ' ');
      assert.match(prev, /4 calls · 30-day 2 · 60-day 2 · 90-day 0/, 'combined and per-LP sheets counted once: ' + prev);
      assert.match(prev, /2 need an LP assignment/); assert.match(prev, /Jordan is not an active LP/); assert.match(prev, /not in CORE/);
      assert.match(prev, /1 completed, stay completed/);
      await card.locator('[data-pc-run]').evaluate(b => b.click());
      await card.locator('.cx-ok').waitFor({ state: 'attached' });
      const imp = calls.filter(c => c.fn === 'core_import_postclose').pop();
      assert.equal(imp.body.p_block, TODAY); assert.equal(imp.body.p_rows.length, 4); assert.ok(imp.body.p_rows.every(r => [30, 60, 90].includes(r.bucket)));
      assert.match(await card.textContent(), /sent to review/);
      await card.locator('[data-pc-file]').setInputFiles(csvFile);
      await card.locator('[data-pc-run]').waitFor({ state: 'attached' });
      assert.match((await card.locator('[data-pc-preview]').textContent()).replace(/\s+/g, ' '), /2 calls · 30-day 1 · 60-day 1/, 'CSV import');
      // Layout: nothing wider than the viewport on mobile.
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      if (width < 500) assert.ok(overflow <= 2, 'no horizontal overflow on mobile: ' + overflow);
      assert.deepEqual(errors.filter(e => !/No current shared Power BI upload/.test(e)), [], 'no page errors');
      console.log('postclose browser ' + width + 'px (' + tier + ') passed');
      await ctx.close();
    }
    // The day after a call block: no daily overdue nagging for 30/60/90 calls; the next block is shown.
    {
      const ctx = await browser.newContext({ viewport: { width: 1366, height: 900 }, timezoneId: 'America/New_York' }), page = await ctx.newPage();
      await page.clock.setFixedTime(new Date('2026-12-18T15:30:00Z'));
      await page.route('**/*', async route => {
        const u = new URL(route.request().url()), fn = (u.pathname.match(/\/rpc\/([a-z_]+)/) || [])[1], ok = j => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(j) });
        if (u.hostname === '127.0.0.1') return route.continue();
        if (fn === 'core_api_load') return ok({ tier: 'team', tasks, loans, imports, coverage: [], corrections: [], signoffs: [], activity_today: [], activity_day: '2026-12-18' });
        if (fn === 'core_api_call_blocks') return ok({ blocks, next: blocks[1] });
        if (fn || u.pathname.includes('/rest/v1/')) return ok(fn === 'core_api_session' ? { tier: 'team' } : []);
        return route.fulfill({ status: 204, body: '' });
      });
      await page.goto(base + '/index.html');
      await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt, null, { timeout: 15000 });
      await page.evaluate(() => { window.pmOpenLp('Gavin'); });
      await page.waitForFunction(() => { const h = document.querySelector('#core-today'); return h && /30\/60\/90-day calls/.test(h.textContent); }, null, { timeout: 20000 });
      const t = (await page.locator('#core-today').textContent()).replace(/\s+/g, ' ');
      assert.ok(!/30-Day Call|90-Day Call|days overdue/.test(t.split('30/60/90-day calls')[0]), 'no 30/60/90 calls in daily work between blocks: ' + t.slice(0, 300));
      assert.match(t, /30\/60\/90-day calls ?3 to call · Jan 7, 2027 · 11 AM–12 PM ET/, 'shortcut shows carried calls and the next block');
      console.log('postclose browser between-blocks passed');
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
})().catch(e => { console.error(e); process.exit(1); });
