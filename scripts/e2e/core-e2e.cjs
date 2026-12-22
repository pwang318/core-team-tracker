'use strict';
// Browser end-to-end tests for the CORE execution module (desktop, iPhone, Android),
// run against the real migration in a local Postgres via mock-supabase.cjs.
// Synthetic borrowers and keys only. See scripts/e2e/README.md.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { chromium, devices } = require('playwright');
const XLSX = require('xlsx');
const { Client } = require('pg');
const L = require('../../core/core-logic.js');

const ROOT = path.resolve(__dirname, '../..');
const PG = new URL(process.env.PGURL);
if (!['127.0.0.1', 'localhost'].includes(PG.hostname)) throw new Error('Use a disposable localhost test database');
const MOCK = 'http://127.0.0.1:' + (process.env.MOCK_PORT || 54321);
const SITE_PORT = Number(process.env.SITE_PORT || 8089);
const XLSX_JS = require.resolve('xlsx/dist/xlsx.full.min.js');
const BASELINE = process.env.BASELINE_HTML;
const OUT = process.env.E2E_OUT || '/tmp/core-e2e';
const ONLY = process.env.ONLY || '';
const KEYS = { team: 'e2e-team-key-0123456789abcdef', manager: 'e2e-mgr-key-0123456789abcdef0', leader: 'e2e-lead-key-0123456789abcdef' };
fs.mkdirSync(OUT, { recursive: true });

const results = []; let failures = 0;
async function step(name, fn) {
  const t = Date.now();
  try { await fn(); results.push(['PASS', name, Date.now() - t]); console.log('PASS', name); }
  catch (e) { failures++; results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n   ', String(e.message).split('\n').slice(0, 3).join('\n    ')); }
}
function serve() {
  return new Promise(r => {
    const s = http.createServer((req, res) => {
      let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (p === '/') p = '/index.html';
      if (p === '/baseline.html' && BASELINE) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end(fs.readFileSync(BASELINE)); }
      const f = path.join(ROOT, p);
      if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end(); }
      const ct = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css' }[path.extname(f)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': ct }); res.end(fs.readFileSync(f));
    }).listen(SITE_PORT, '127.0.0.1', () => r(s));
  });
}
const failNetwork = { on: false };
async function wire(context) {
  // Playwright runs the most recently registered matching route first, so the catch-all goes first.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1|localhost)/, route => route.abort());
  await context.route(/uclucbdkjqyqdvifyptx\.supabase\.co/, async route => {
    if (failNetwork.on && /rpc\/core_api_save_task/.test(route.request().url())) return route.abort('failed');
    const u = new URL(route.request().url());
    const resp = await fetch(MOCK + u.pathname + u.search, { method: route.request().method(), headers: route.request().headers(), body: ['GET', 'HEAD'].includes(route.request().method()) ? undefined : route.request().postData() });
    const body = Buffer.from(await resp.arrayBuffer());
    await route.fulfill({ status: resp.status, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body });
  });
  await context.route(/xlsx(\.full)?\.min\.js/, route => route.fulfill({ status: 200, contentType: 'application/javascript', body: fs.readFileSync(XLSX_JS) }));
}
function track(page) {
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message + ' @ ' + String(e.stack || '').split('\n')[1]));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept(d.type() === 'prompt' ? (d.message() === 'Manager passcode' ? KEYS.manager : 'Verified in Encompass and documented for review') : undefined));
  return errs;
}
const coreErrors = errs => errs.filter(e => /core-app|core-logic|CoreApp|CoreLogic/.test(e));
const today = L.todayIso();
const ctxOpts = { timezoneId: 'America/New_York' };

function xlsxFile(name, header, rows) {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([header, ...rows]), 'Table');
  const f = path.join(OUT, name); XLSX.writeFile(wb, f); return f;
}
const PIPE_H = ['Loan Team Member Name - Loan Partner 2', 'Est Closing Date', 'Borrower Name', 'Last Finished Milestone', 'Loan Number', 'Loan Purpose', 'Loan Type', 'Loan Amount', 'Loan Processor', 'Referral Source Name', 'Buyers Agent Contact Name', 'Buyers Agent Email', 'Buyers Agent Phone', 'Closing Disclosure - CD Date Issued', 'Last Finished Milestone Date'];
function pipeRow(lp2, close, borrower, loan, purpose, agent) { return [lp2, close, borrower, 'Approval', loan, purpose, 'Conventional', 300000, 'Fictional Processor', 'Fictional Realtor', agent || 'None None', agent ? 'agent@example.test' : 'none@none.com', agent ? '555-0100' : '000-000-0000', ' ', today + ' 09:00:00']; }
const lastWeek = L.addDays(today, -7);
const pipeLastWeek = xlsxFile('pipeline_last_week.xlsx', PIPE_H, [
  pipeRow('Gavin Dill', L.addDays(today, 20), 'Testcase, Overdue', '99100000001', 'Purchase', 'Agent Alpha'),
  pipeRow('Gavin Dill', L.addDays(today, -30), 'Testcase, Fundedgavin', '99100000006', 'Purchase', 'Agent Echo')
]);
const pipeThisWeek = xlsxFile('pipeline_this_week.xlsx', PIPE_H, [
  pipeRow('Gavin Dill', L.addDays(today, 20), 'Testcase, Overdue', '99100000001', 'Purchase', 'Agent Alpha'),
  pipeRow('Gavin Dill', L.addDays(today, 3), 'Testcase, Closingsoon', '99100000002', 'Purchase', 'Agent Bravo'),
  pipeRow('Gavin Dill', L.addDays(today, 30), 'Testcase, Refi', '99100000003', 'No Cash-Out Refi', ''),
  pipeRow('Karen De La Riva', L.addDays(today, 15), 'Testcase, Karenone', '99100000004', 'Purchase', 'Agent Charlie'),
  pipeRow('Osgood', L.addDays(today, 21), 'Testcase, Osgoodone', '99100000007', 'Purchase', 'Agent Osgood'),
  pipeRow('Jordan', L.addDays(today, 22), 'Testcase, Jordanone', '99100000008', 'Purchase', 'Agent Jordan'),
  pipeRow('Said', L.addDays(today, 23), 'Testcase, Saidone', '99100000009', 'Purchase', 'Agent Said'),
  pipeRow('', L.addDays(today, 25), 'Testcase, Nolp', '99100000005', 'Purchase', 'Agent Delta'),
  pipeRow('Gavin Dill', L.addDays(today, 3), 'Testcase, Closingsoon', '99100000002', 'Purchase', 'Agent Bravo')
]);
const FUND_H = ['Loan Number', 'Borrower Name', 'Messages', 'Last Finished Milestone', 'Loan Officer', 'Subject Property Address', 'Subject Property City', 'Subject Property State', 'Est Closing Date', 'Loan Type', 'Buyers Agent Name', 'Closed Date', 'Loan Processor', 'Referral Source Name'];
function fundRow(loan, name, ms, closed) { return [loan, name, ' ', ms, 'Fictional LO', '1 Test St', 'Columbus', 'OH', closed, 'Conventional', 'Fictional Realty', closed ? closed + ' 00:00:00' : ' ', 'Fictional Processor', ' ']; }
const fundedFile = xlsxFile('funded_units_synthetic.xlsx', FUND_H, [
  fundRow('99100000006', 'Testcase, Fundedgavin', 'Funding', L.addDays(today, -30)),
  fundRow('99200000001', 'Testcase, Unmatched', 'Funding', L.addDays(today, -33)),
  fundRow('99200000002', 'Testcase, Oldloan', 'Funding', '2026-01-31'),
  fundRow('99200000003', 'Testcase, Completionms', 'Completion', L.addDays(today, -40)),
  fundRow('99200000004', 'Testcase, Recent', 'Funding', L.addDays(today, -2)),
  fundRow('99200000005', 'Testcase, Nodate', 'Funding', '')
]);
const wrongFile = xlsxFile('not_a_report.xlsx', ['Agent', 'Level'], [['Someone', 'A']]);

async function db(sql, args) { const c = new Client({ connectionString: PG.href }); await c.connect(); try { return (await c.query(sql, args)).rows; } finally { await c.end(); } }
async function openLp(page, lp) {
  // The tracker routes to Team Snapshot shortly after load; retry so a late boot route can't win the race.
  for (let i = 0; i < 4; i++) {
    await page.evaluate(lp => { const b = [...document.querySelectorAll('.ct-nav-btn[data-lp]')].find(x => x.dataset.lp === lp); window.lpv2Route('lp', b); }, lp);
    try { await page.waitForSelector('#core-today .cx-head', { timeout: 4000 }); await page.waitForTimeout(300); if (await page.isVisible('#core-today .cx-head')) return; } catch (e) {}
  }
  await page.waitForSelector('#core-today .cx-head', { timeout: 5000 });
}
async function nav(page, route) {
  for (let i = 0; i < 4; i++) {
    await page.evaluate(r => document.querySelector('.ct-nav-btn[data-route="' + r + '"]').click(), route);
    await page.waitForTimeout(600);
    if (await page.evaluate(r => (document.getElementById('view-' + r) || {}).classList && document.getElementById('view-' + r).classList.contains('active'), route)) return;
  }
}
async function noHorizontalOverflow(page) {
  const w = await page.evaluate(() => { const v = document.querySelector('.view.active'); if(!v)return null; const vw=document.documentElement.clientWidth, pageWidth=document.documentElement.scrollWidth; const detail=pageWidth>vw+2?[...v.querySelectorAll('*')].filter(e=>e.getBoundingClientRect().right>vw+2&&e.getBoundingClientRect().width>0).filter(e=>!e.closest('#lpsc-table-wrap,#lpsc-daily-content,.cx-scroll,.ct-comkt-scroll')).slice(0,8).map(e=>({element:e.tagName,id:e.id,cls:typeof e.className==='string'?e.className:'',right:Math.round(e.getBoundingClientRect().right)})):[];return {view:v.id,sw:v.scrollWidth,cw:v.clientWidth,vw,pageWidth,detail}; });
  assert.ok(w && w.sw <= w.vw + 2 && w.pageWidth <= w.vw + 2, 'horizontal overflow: ' + JSON.stringify(w));
}
async function openTask(page, id) {
  await page.evaluate(id => document.querySelector('[data-open-task="' + id + '"]').click(), id);
  await page.waitForSelector('.cx-overlay[data-task="' + id + '"] form', { timeout: 8000 });
}
const taskId = async (loan, type) => (await db('select id from core_tasks where loan_number=$1 and task_type=$2 order by due_date desc limit 1', [loan, type]))[0].id;

(async () => {
  const site = await serve();
  const browser = await chromium.launch({ executablePath: process.env.CHROME, args: ['--no-sandbox'] });
  const base = 'http://127.0.0.1:' + SITE_PORT;

  if (!ONLY || ONLY === 'main') {
    const contexts = [];
    async function visit(options = {}, suffix = '') {
      const ctx = await browser.newContext({ ...ctxOpts, ...options });
      contexts.push(ctx);
      ctx.setDefaultTimeout(7000);
      await wire(ctx);
      const page = await ctx.newPage();
      const errs = track(page);
      await page.goto(base + '/index.html' + suffix);
      await page.waitForFunction(() => window.CoreApp && CoreApp.state.loadedAt, null, { timeout: 15000 });
      return { page, errs };
    }
    async function tool(page, name) {
      const tools = page.locator('#view-core-command [data-command-tools]');
      if (await tools.getAttribute('open') === null) await tools.locator('summary').click();
      await tools.locator('[data-cx="manager-tool"]').selectOption(name);
    }
    async function importFile(page, kind, file, date) {
      await tool(page, 'data');
      if (date) await page.fill('[data-imp-date]', date);
      const command = page.locator('#view-core-command');
      const preview = command.locator('[data-preview="' + kind + '"]');
      await command.locator('input[data-imp="' + kind + '"]').setInputFiles(file);
      await preview.locator('[data-run-import], .cx-err').first().waitFor();
      if (await preview.locator('.cx-err').count()) return preview.textContent();
      await preview.locator('[data-run-import]').click();
      await preview.locator('.cx-ok, .cx-err').first().waitFor();
      await page.waitForFunction(() => !CoreApp.state.loading);
      return preview.textContent();
    }
    const taskRow = async id => (await db('select *, next_action_date::text as next_action_iso from core_tasks where id=$1', [id]))[0];
    async function saveProgress(page) {
      const previousForm = await page.locator('.cx-overlay form').elementHandle();
      await page.click('.cx-overlay [data-cx="save"]');
      await previousForm.waitForElementState('hidden');
      await previousForm.dispose();
    }
    async function finish(page) {
      await page.click('.cx-overlay [data-cx="complete"]');
      await page.waitForSelector('.cx-overlay', { state: 'detached' });
    }
    async function referral(page, response = 'asked_no_referral') {
      await page.check('#cx-rr input[value="' + response + '"]');
    }
    async function authenticatedImportRejection() {
      const r = await fetch(MOCK + '/rest/v1/rpc/core_import_pipeline', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ p_key: 'old-or-unknown-link', p_actor: 'Team', p_rows: [], p_file: 'forbidden.xlsx', p_plan_date: today })
      });
      assert.match(await r.text(), /CORE_FORBIDDEN/);
    }

    const m = await visit({ viewport: { width: 1440, height: 950 }, acceptDownloads: true }, '#team=' + KEYS.team);
    const pm = m.page;
    await step('Existing shared bookmark opens Production Command and privileged mutations require manager access', async () => {
      assert.doesNotMatch(pm.url(), /team=/);
      for (const table of ['core_tasks', 'core_loans', 'core_access_keys']) {
        const r = await fetch(MOCK + '/rest/v1/' + table + '?select=*');
        assert.match(await r.text(), /permission denied/);
      }
      await authenticatedImportRejection();
      await nav(pm, 'core-command');
      await pm.locator('#view-core-command [data-command-tools] summary').click();
      await pm.click('#view-core-command [data-cx="mgr-on"]');
      await pm.waitForFunction(() => CoreApp.state.tier === 'manager' && CoreApp.state.loadedAt);
      await pm.waitForFunction(() => /Manager actions on/.test(document.querySelector('#view-core-command').textContent));
      assert.match(await pm.textContent('#view-core-command'), /Manager actions on/);
    });
    await step('Wrong workbook is rejected before import', async () => {
      assert.match(await importFile(pm, 'pipeline', wrongFile, today), /does not match/);
      assert.equal((await db('select count(*)::int n from core_import_runs'))[0].n, 0);
    });
    await step('Weekly workbook import flags duplicates and missing LPs, and replay is idempotent', async () => {
      assert.match(await importFile(pm, 'pipeline', pipeLastWeek, lastWeek), /imported: 2 loans/i);
      const result = await importFile(pm, 'pipeline', pipeThisWeek, today);
      assert.match(result, /1 duplicate rows ignored/);
      assert.match(result, /1 sent to review/);
      const rows = await db("select loan_number, owner_lp from core_tasks where task_type='tuesday'");
      assert.equal(rows.length, 10);
      assert.equal(rows.find(row => row.loan_number === '99100000005').owner_lp, null);
      const before = (await db('select count(*)::int n from core_tasks'))[0].n;
      assert.match(await importFile(pm, 'pipeline', pipeThisWeek, today), /0 tasks created/);
      assert.equal((await db('select count(*)::int n from core_tasks'))[0].n, before);
    });
    await step('Funded workbook schedules 30/60/90 days from actual closing, excludes exceptions and reimports safely', async () => {
      assert.match(await importFile(pm, 'funded', fundedFile), /sent to review/);
      const calls = await db("select task_type, due_date::text, owner_lp from core_tasks where loan_number='99100000006' and task_type like 'pc%' order by due_date");
      assert.deepEqual(calls, [30, 60, 90].map(n => ({ task_type: 'pc' + n, due_date: L.addDays(today, n - 30), owner_lp: 'Gavin' })));
      assert.equal((await db("select count(*)::int n from core_tasks where loan_number in ('99200000003','99200000005') and task_type like 'pc%'"))[0].n, 0);
      assert.match(await importFile(pm, 'funded', fundedFile), /0 tasks created/);
    });

    const g = await visit({ viewport: { width: 1366, height: 900 } });
    const pg = g.page;
    await step('Plain public URL opens assigned work and scorecard entry point for all tracker LP pages', async () => {
      const knownLoans = { Gavin: '99100000002', Karen: '99100000004', Osgood: '99100000007', Said: '99100000009' };
      for (const lp of L.ACTIVE_LPS) {
        await openLp(pg, lp);
        if (knownLoans[lp]) {
          const assigned = await taskId(knownLoans[lp], 'tuesday');
          await pg.locator('#core-today [data-open-task="' + assigned + '"]').waitFor();
        }
        assert.match(await pg.textContent('#core-today h2'), new RegExp(lp + ' · Your Work'));
        assert.equal(await pg.locator('#core-today [data-lp-jump="core-scorecard-card"]').count(), 1);
        assert.equal(await pg.evaluate(() => localStorage.getItem('core.teamKey.v1')), null);
      }
    });
    await openLp(pg, 'Gavin');
    const tuesday = await taskId('99100000002', 'tuesday');
    const postclose = await taskId('99100000006', 'pc30');

    await step('Tuesday contact requires CCR, persists buyer-agent attempt and leaves work outstanding', async () => {
      await openTask(pg, tuesday);
      await pg.click('[data-bo="conversation"]');
      await pg.fill('#cx-bn', 'Reviewed synthetic appraisal and closing timeline.');
      await pg.check('#cx-agent input[value="attempted"]');
      await pg.click('[data-cx="complete"]');
      assert.match(await pg.textContent('#cx-complete-hint'), /referral/i);
      const before = await taskRow(tuesday);
      const forged = await fetch(MOCK + '/rest/v1/rpc/core_api_save_task', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ p_key: '', p_actor: 'Gavin', p_id: tuesday, p_version: before.row_version,
          p_patch: { status: 'completed', borrower_outcome: 'conversation', conversation_at: new Date().toISOString(), borrower_notes: 'Discussed appraisal.', agent_outcome: 'spoke' } })
      });
      assert.match(await forged.text(), /CORE_VALIDATION/);
      await referral(pg);
      await pg.click('[data-cx="complete"]');
      assert.match(await pg.textContent('#cx-complete-hint'), /Buyer agent update required/i);
      await saveProgress(pg);
      assert.notEqual((await taskRow(tuesday)).status, 'completed');
    });
    await step('Failed network save leaves the call outstanding; successful retry clears it after reload', async () => {
      await pg.check('#cx-agent input[value="spoke"]');
      failNetwork.on = true;
      try {
        await pg.click('[data-cx="complete"]');
        await pg.waitForSelector('.cx-toast.bad');
        assert.match(await pg.textContent('.cx-toast.bad'), /Nothing was saved/);
        assert.notEqual((await taskRow(tuesday)).status, 'completed');
      } finally { failNetwork.on = false; }
      await finish(pg);
      const row = await taskRow(tuesday);
      assert.equal(row.completed_by, 'Gavin');
      assert.equal(row.referral_requested, true);
      await pg.reload();
      await pg.waitForFunction(() => CoreApp.state.loadedAt);
      await openLp(pg, 'Gavin');
      await pg.click('#core-today [data-lp-jump="core-lp-tuesday"]');
      assert.equal(await pg.locator('#core-today [data-open-task="' + tuesday + '"]').count(), 0);
      const counts = pg.locator('#core-lp-tuesday details').first();
      if (await counts.getAttribute('open') === null) await counts.locator('summary').click();
      await pg.click('#core-today [data-tile="tue-completed"]');
      await openTask(pg, tuesday);
      assert.equal(await pg.locator('.cx-overlay [data-cx="complete"]').count(), 0);
      await pg.locator('.cx-overlay details').filter({ hasText: 'Conversation and activity history' }).locator('summary').click();
      await pg.waitForFunction(() => document.querySelector('#cx-history').textContent.includes('Reviewed synthetic appraisal'));
      await pg.click('.cx-overlay [data-cx="close"]');
      await pg.click('#core-today [data-lp-back]');
    });
    await step('Repeated post-closing attempts stay open, PCR is required, and call history is retained', async () => {
      await openLp(pg, 'Gavin');
      const back = pg.locator('#core-today [data-lp-back]');
      if (await back.count()) await back.click();
      await openTask(pg, postclose);
      for (let n = 1; n <= 2; n++) {
        await pg.click('[data-bo="voicemail"]');
        await saveProgress(pg);
        const events = await db("select id from core_task_events where task_id=$1 and event_type='attempt'", [postclose]);
        assert.equal(events.length, n);
      }
      await pg.click('[data-bo="conversation"]');
      await pg.fill('#cx-bn', 'Confirmed synthetic borrower received the first mortgage statement.');
      await pg.click('[data-cx="complete"]');
      assert.match(await pg.textContent('#cx-complete-hint'), /referral/i);
      await referral(pg);
      await finish(pg);
      assert.equal((await taskRow(postclose)).status, 'completed');
      assert.equal((await db("select status from core_tasks where task_key='PC60:99100000006'"))[0].status, 'open');
    });
    await step('Unresolved borrower concerns can be scheduled and escalated without completing the call', async () => {
      const overdue = await taskId('99100000001', 'tuesday');
      await openTask(pg, overdue);
      await pg.click('[data-bo="conversation"]');
      await pg.fill('#cx-bn', 'Borrower asked for help resolving a synthetic closing concern.');
      await pg.getByText('Client had a concern?', { exact: true }).click();
      await pg.selectOption('#cx-cs', 'unresolved');
      await pg.fill('#cx-cn', 'Synthetic escrow issue needs resolution from the production manager.');
      await pg.click('[data-cx="show-exception"]');
      await pg.fill('#cx-er', 'Escalated to Mack for a second review before calling the borrower again.');
      await pg.locator('#cx-follow-up > summary').click();
      await pg.fill('#cx-nd', L.addDays(today, 1));
      await pg.click('[data-cx="save-exception"]');
      await pg.waitForSelector('.cx-overlay', { state: 'detached' });
      const row = await taskRow(overdue);
      assert.equal(row.status, 'exception');
      assert.equal(row.escalated, true);
      assert.equal(row.next_action_iso, L.addDays(today, 1));
    });
    await step('Weekly scorecard saves explicit zero and preserves blank across reload', async () => {
      await openLp(pg, 'Karen');
      await pg.click('#core-today [data-lp-jump="core-scorecard-card"]');
      const entered = pg.locator('#view-scorecards.active #lpsc-edit-body input[data-key="ccrs_received"][data-day="Mon"]:visible');
      await entered.fill('0');
      await pg.getByRole('button', { name: 'Save changes' }).click();
      await pg.waitForFunction(() => /Saved/.test(document.querySelector('#lpsc-save-msg').textContent));
      const getKaren = () => db("select data from lp_scorecards where person='Karen' and week_key=$1", [L.weekMonday(today)]);
      const [saved] = await getKaren();
      assert.equal(saved.data.ccrs_received_Mon, 0);
      assert.equal(Object.hasOwn(saved.data, 'ccrs_received_Tue'), false);
      await pg.reload();
      await pg.waitForFunction(() => CoreApp.state.loadedAt);
      await openLp(pg, 'Karen');
      await pg.click('#core-today [data-lp-jump="core-scorecard-card"]');
      await entered.waitFor();
      assert.equal(await entered.inputValue(), '0');
    });
    await step('Mack sees completed and outstanding Tuesday calls separately and downloads supporting records', async () => {
      await pm.evaluate(() => CoreApp.reload());
      await nav(pm, 'core-command');
      await pm.click('#view-core-command [data-tab="tuesday"]');
      assert.equal(await pm.locator('#view-core-command [data-open-task="' + tuesday + '"]').count(), 0);
      assert.match(await pm.textContent('#view-core-command.active'), /Unassigned/);
      await pm.click('[data-tuesday-status="completed"]');
      assert.equal(await pm.locator('#view-core-command [data-open-task="' + tuesday + '"]').count(), 1);
      const tools = pm.locator('#view-core-command [data-command-tools]');
      if (await tools.getAttribute('open') === null) await tools.locator('summary').click();
      const pending = pm.waitForEvent('download');
      await pm.click('#view-core-command [data-cx="export"]');
      const download = await pending;
      assert.match(download.suggestedFilename(), /\.xlsx$/);
      const exported = XLSX.readFile(await download.path());
      const activity = XLSX.utils.sheet_to_json(exported.Sheets.Activity);
      const completed = activity.find(row => row.Borrower === 'Testcase, Closingsoon' && row.Type === 'Tuesday Update');
      assert.equal(completed['Completed by'], 'Gavin');
      assert.equal(completed['Referral asked'], 'Yes');
    });
    await step('Daniel’s growth dashboard and reporting drill-down work with synthetic Power BI data', async () => {
      await nav(pm, 'core-plan');
      await pm.locator('#view-core-plan [data-per="quarter"]').waitFor();
      await pm.click('#view-core-plan [data-per="quarter"]');
      assert.doesNotMatch(await pm.textContent('#view-core-plan'), /NaN|undefined/);
      await pm.click('#view-core-plan [data-plan-details] > summary');
      await pm.click('[data-lp-jump="execution-tuesday"]');
      await pm.locator('#view-core-command.active [data-tuesday-status="open"]').waitFor();
    });

    await step('Weighted score shows the 80-point goal and shared Power BI records in its drill-down', async () => {
      await nav(pm, 'snapshot');
      const overall = pm.locator('#ct-amanda-snapshot [data-v72-month="overall"]');
      await overall.waitFor();
      assert.match(await pm.textContent('#ct-amanda-snapshot'), /Minimum performance goal · 80/);
      const detail = await pm.evaluate(() => {
        const { live, score } = window.ctV72MonthlyDetail;
        return { count: live.profile_rows, verified: live.record_match_verified, tier: score.tierPts, referral: score.ratioPts, active: score.activePts, total: score.totalPts };
      });
      assert.equal(detail.count, 5);
      assert.equal(detail.verified, true);
      assert.equal(detail.total, detail.tier + detail.referral + detail.active);
      await pm.click('#ct-amanda-snapshot [data-v72-month="Channel"]');
      assert.match(await pm.textContent('#ctAmandaMetricDetail'), /FICTIONAL CHANNEL ONE/);
      assert.equal(await pm.locator('#ctAmandaMetricDetail .ct-amanda-detail-row').count(), 1);
      await pm.click('#ctAmandaMetricDetail [data-v72-close]');
    });

    for (const label of ['iPhone 13', 'Pixel 7', '320px phone']) {
      await step(label + ' opens assigned Tuesday work, the call drawer, and management views without overflow', async () => {
        const mobile = await visit(devices[label] || { ...devices['iPhone 13'], viewport: { width: 320, height: 700 } });
        const page = mobile.page;
        await nav(page, 'snapshot');
        await page.locator('#view-snapshot .ct-team-table [data-lp-open="Karen"]').waitFor({state:'visible'});
        await noHorizontalOverflow(page);
        const roster=page.locator('#view-snapshot .ct-team-table');
        assert.equal(await roster.locator('tbody tr').count(),L.ACTIVE_LPS.length,'All active LPs remain visible');
        assert.equal(await roster.locator('[data-lp-open="Jordan"]').count(),0,'Departed LP is not on the active roster');
        assert(await roster.locator('td[data-mobile-label]').count()>=L.ACTIVE_LPS.length*4,'Every metric has a phone label');
        assert(await roster.evaluate(e=>e.scrollWidth<=e.clientWidth+2),'Roster cards fit without sideways scrolling');
        await roster.locator('[data-lp-open="Karen"]').tap();
        await page.locator('#core-today .cx-head').first().waitFor();
        await noHorizontalOverflow(page);
        await page.locator('#core-today [data-lp-jump="core-scorecard-card"]').tap();
        const editor=page.locator('#view-scorecards.active .lpsc-mobile-cards');
        await editor.waitFor({state:'visible'});
        assert.equal(await editor.locator('.lpsc-mobile-metric').count(),4);
        const applications=editor.locator('[data-key="apps_1003"][data-day="Mon"]');
        await applications.fill('2');
        assert.match(await editor.locator('#lpsc-mobile-total-apps_1003').textContent(),/2 \/ 10 · 20% · 8 left/);
        assert(await applications.evaluate(e=>e.getBoundingClientRect().height>=44),'Touch-sized daily input');
        assert.equal(await editor.locator('input[data-key="ccrs_received"]').count(),5);
        await noHorizontalOverflow(page);
        await page.getByRole('button',{name:'Save changes',exact:true}).tap();
        await page.waitForFunction(()=>/Saved/.test(document.querySelector('#lpsc-save-msg').textContent));
        await openLp(page, 'Karen');
        await noHorizontalOverflow(page);
        await page.tap('#core-today [data-lp-jump="core-lp-tuesday"]');
        await page.locator('#core-today [data-open-task]').first().tap();
        await page.locator('.cx-overlay form').waitFor();
        const width = await page.locator('.cx-drawer').evaluate(node => node.getBoundingClientRect().right);
        assert.ok(width <= await page.evaluate(() => innerWidth + 2));
        await page.tap('.cx-overlay [data-cx="close"]');
        for (const route of ['core-command','core-plan']) {
          await nav(page, route);
          await page.locator('#view-' + route + '.active').waitFor();
          await noHorizontalOverflow(page);
        }
        await page.locator('#view-core-plan [data-plan-details] > summary').click();
        await noHorizontalOverflow(page);
        await page.locator('#ctMoreTools > summary').click();
        await noHorizontalOverflow(page);
        await nav(page, 'co-marketing');
        const results = page.getByRole('region', { name: 'Co-marketing results' });
        await results.waitFor();
        assert.ok(await results.evaluate(el => el.scrollWidth > el.clientWidth), 'wide table scrolls within its own region');
        await noHorizontalOverflow(page);
        assert.deepEqual(coreErrors(mobile.errs), []);
      });
    }
    await step('Desktop pages have no CORE runtime errors', async () => {
      assert.deepEqual(coreErrors([...m.errs, ...g.errs]), []);
    });
    await Promise.all(contexts.map(ctx => ctx.close()));
  }

  // ------------------------------------------------------------ regression vs. the current production file
  if (BASELINE && (!ONLY || ONLY === 'regression')) {
    const routes = ['snapshot', 'portfolio', 'facetime', 'agent-health', 'co-marketing', 'file-integrity', 'income', 'data-hub', 'standard', 'admin'];
    async function runRoutes(url) {
      const ctx = await browser.newContext({ ...ctxOpts, viewport: { width: 1366, height: 900 } }); await wire(ctx);
      const p = await ctx.newPage(); const errs = []; p.on('pageerror', e => errs.push(e.message)); p.on('dialog', d => d.dismiss());
      await p.goto(url); await p.waitForTimeout(2500);
      const out = {};
      for (const r of routes) {
        await p.evaluate(r => { const b = document.querySelector('.ct-nav-btn[data-route="' + r + '"]'); if (b) window.lpv2Route(r, b); }, r);
        await p.waitForTimeout(300);
        out[r] = await p.evaluate(() => (document.querySelector('.view.active') || {}).id || null);
      }
      for (const lp of L.LPS) {
        await p.evaluate(lp => { const b = [...document.querySelectorAll('.ct-nav-btn[data-lp]')].find(x => x.dataset.lp === lp); window.lpv2Route('lp', b); }, lp);
        await p.waitForTimeout(500);
        out['lp-' + lp] = await p.evaluate(() => ({ view: (document.querySelector('.view.active') || {}).id, ids: ['lp-hero-name', 'lp-facetime-focus', 'lp-rm-flags-for-you-list', 'lp-rm-responses', 'lp-call-list'].map(i => !!document.getElementById(i)) }));
        await p.evaluate(lp => window.lpv4OpenMyScorecard(lp), lp); await p.waitForTimeout(600);
        out['sc-' + lp] = await p.evaluate(() => ({ view: (document.querySelector('.view.active') || {}).id, edit: getComputedStyle(document.getElementById('lpsc-edit-wrap')).display !== 'none', inputs: document.querySelectorAll('#lpsc-edit-body input[data-key]').length }));
      }
      await ctx.close();
      return { out, errs: [...new Set(errs)] };
    }
    const before = await runRoutes(base + '/baseline.html');
    const after = await runRoutes(base + '/index.html');
    fs.writeFileSync(path.join(OUT, 'regression.json'), JSON.stringify({ before, after }, null, 1));
    await step('Regression: existing destinations, LP pages and scorecard entry points still open', async () => {
      const mergedViews = { income: 'view-file-integrity' };
      // Every destination still opens where it did. Scorecard field counts changed with the 2027 scorecard,
      // so scorecards are checked for editable fields rather than an exact count; departed LPs are excluded.
      const shape = out => Object.fromEntries(Object.entries(out).filter(([k]) => !L.DEPARTED_LPS.some(lp => k === 'sc-' + lp)).map(([k, v]) => [k, /^sc-/.test(k) ? { view: v.view, edit: v.edit, inputs: v.inputs > 0 } : v]));
      assert.deepEqual(shape(after.out), shape({ ...before.out, ...mergedViews }));
      for (const lp of L.ACTIVE_LPS) assert.ok(after.out['sc-' + lp].inputs > 0, 'scorecard fields for ' + lp);
    });
    await step('Regression: no new page errors compared with the current production file', async () => {
      assert.deepEqual(after.errs.filter(e => !before.errs.includes(e)), []);
    });
  }

  if(!ONLY||ONLY==='directory') await step('Partner Directory formatting, sorting, filtered CSV, history and mobile layout',async()=>require('./directory-e2e.cjs')(browser));
  await browser.close(); site.close();
  fs.writeFileSync(path.join(OUT, 'results.json'), JSON.stringify(results, null, 1));
  console.log('\n' + results.filter(r => r[0] === 'PASS').length + ' passed, ' + failures + ' failed');
  process.exit(failures ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
