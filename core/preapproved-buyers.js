/* Preapproved Buyers: outreach to Jordan's former preapproved buyers (reassigned to active LPs).
 * Data lives only in Supabase (core_pab_* tables, reached through core_pab_api / core_pab_import).
 * Separate from Tuesday Updates and 30/60/90-day calls; no scorecard changes. */
(function () {
  'use strict';
  var P = window.PreapprovedLogic;
  if (!P) { console.error('Preapproved Buyers: logic module missing'); return; }
  var cache = {}, filters = {}, drafts = {}, saving = {};
  var M = { data: null, at: 0, loading: null, error: null, summary: null, sumAt: 0, sumLoading: null, lp: 'all', view: null };
  function app() { return window.CoreApp || null; }
  function tier() { var a = app(); return a && a.state && a.state.tier; }
  function isMgr() { var t = tier(); return t === 'manager' || t === 'admin'; }
  function call(action, p) { return app()._rpc('core_pab_api', { p_action: action, p: p || {} }); }
  function esc(v) { return String(v === null || v === undefined ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function toast(m, bad) { var a = app(); if (a && a.toast) a.toast(m, bad); }
  function errText(e) { return String((e && e.message) || e || 'Unknown error').replace(/^CORE_[A-Z]+:\s*/, ''); }
  function todayIso() { return new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10); }
  function fmtDate(iso) { if (!iso) return ''; var d = new Date(String(iso).slice(0, 10) + 'T12:00:00'); return isNaN(d) ? String(iso) : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); }
  function fmtWhen(ts) { if (!ts) return ''; var d = new Date(ts); return isNaN(d) ? '' : d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); }
  function money(n) { return n === null || n === undefined || n === '' ? '' : '$' + Number(n).toLocaleString('en-US', { maximumFractionDigits: 0 }); }
  function tel(p) { var d = String(p || '').replace(/[^\d+]/g, ''); return d.length >= 7 ? '<a href="tel:' + esc(d) + '">' + esc(p) + '</a>' : esc(p || ''); }
  function mail(e) { return /@/.test(e || '') ? '<a href="mailto:' + esc(e) + '">' + esc(e) + '</a>' : ''; }

  // ------------------------------------------------------------------ data
  function load(lp, force) {
    var c = cache[lp] || (cache[lp] = { buyers: null, at: 0, loading: null, error: null });
    if (c.loading) return c.loading;
    if (!force && c.buyers && Date.now() - c.at < 60000) return Promise.resolve(c);
    var first = !c.buyers;
    var hadError = !!c.error;
    c.loading = call('mine', { lp: lp }).then(function (r) { c.buyers = (r && r.buyers) || []; c.error = null; })
      .catch(function (e) { c.error = errText(e); }).then(function () {
        c.loading = null; c.at = Date.now();  // failures also wait before the next automatic retry (no render loop)
        // Repaint the LP page once when the first result (or a new error) lands; later refreshes repaint with the next tracker sync.
        if ((first && !hadError) && app() && app().renderToday) app().renderToday();
        return c;
      });
    return c.loading;
  }
  function ensure(lp) { var c = cache[lp]; if (!c || (!c.loading && Date.now() - c.at > 60000)) load(lp); return cache[lp]; }
  function replaceBuyer(b) {
    Object.keys(cache).forEach(function (lp) {
      var c = cache[lp]; if (!c.buyers) return;
      var i = c.buyers.findIndex(function (x) { return x.id === b.id; });
      if (i >= 0) { if (b.assigned_lp === lp) c.buyers[i] = b; else c.buyers.splice(i, 1); } else if (b.assigned_lp === lp) c.buyers.push(b);
    });
    if (M.data) { var j = M.data.buyers.findIndex(function (x) { return x.id === b.id; }); if (j >= 0) M.data.buyers[j] = b; else M.data.buyers.push(b); }
  }

  // ------------------------------------------------------------------ LP: Today's Work tile + list
  function stat(label, n, cls) { return '<span class="pab-stat ' + (cls || '') + '"><b>' + n + '</b><small>' + esc(label) + '</small></span>'; }
  function todayCard(lp) {
    var c = ensure(lp);
    if (!c || !c.buyers) {
      if (c && c.error) return '<div class="cx-card pab-today-err" role="status">Preapproved Buyers could not load: ' + esc(c.error) + ' <button type="button" class="cx-btn sm" data-pab-reload>Retry</button></div>';
      return '<div class="cx-card pab-loading" role="status">Loading Preapproved Buyers…</div>';
    }
    if (!c.buyers.length) return '';
    var B = P.buckets(c.buyers);
    return '<button type="button" class="cx-card pab-today" data-lp-jump="core-lp-preapproved" aria-label="Open my Preapproved Buyers list">' +
      '<span class="pab-today-head"><span><span class="cx-kicker">Preapproved Buyers</span><span class="pab-today-title">Jordan\'s former buyers assigned to you</span></span><span class="pab-open">Open list →</span></span>' +
      '<span class="pab-stats">' + stat('Total assigned', B.all.length) + stat('Outreach remaining', B.remaining.length, B.remaining.length ? 'is-warn' : 'is-good') +
      stat('Successfully contacted', B.contacted.length, 'is-good') + stat('Follow-up needed', B.followup.length, B.followup.length ? 'is-warn' : '') + '</span></button>';
  }
  var TILES = [['all', 'Total assigned'], ['remaining', 'Outreach remaining'], ['contacted', 'Successfully contacted'], ['followup', 'Follow-up needed'], ['preapproval', 'New preapproval sent'], ['closed', 'Closed']];
  var FOOT = { all: 'Assigned to you', remaining: 'Not yet reached', contacted: 'Spoke with buyer', followup: 'Attempted or follow-up date set', preapproval: 'Tracked separately', closed: 'Not looking / other lender' };
  function tilesHtml(B, f) {
    return TILES.map(function (t) {
      return '<button type="button" class="cx-tile' + (f === t[0] ? ' on' : '') + '" data-pab-filter="' + t[0] + '" aria-pressed="' + (f === t[0]) + '"><span class="t-label">' + esc(t[1]) + '</span><span class="t-val">' + B[t[0]].length + '</span><span class="t-foot">' + esc(FOOT[t[0]]) + '</span></button>';
    }).join('');
  }
  function statusChip(b) {
    var s = P.state(b);
    if (s.closed) return '<span class="cx-chip chip-open">Closed · ' + esc(P.outcomeLabel(b.last_outcome)) + '</span>';
    if (s.followUp && b.follow_up_date) return '<span class="cx-chip ' + (b.follow_up_date <= todayIso() ? 'chip-overdue' : 'chip-attempt') + '">Follow up ' + esc(fmtDate(b.follow_up_date)) + '</span>';
    if (s.contacted) return '<span class="cx-chip chip-done">Contacted</span>';
    if (s.followUp) return '<span class="cx-chip chip-attempt">Follow-up needed</span>';
    return '<span class="cx-chip chip-purple">Not contacted</span>';
  }
  function detailRows(b) {
    var rows = [['Loan number', b.loan_number], ['File started', fmtDate(b.file_started)], ['Prequalified', b.prequal_at], ['Loan', [b.loan_type, money(b.loan_amount), b.loan_purpose].filter(Boolean).join(' · ')],
      ['Credit score', b.credit_score], ['Last milestone', b.last_milestone], ['Lead source', b.lead_source], ['Referral source', b.referral_source],
      ['Pre-approval follow up', b.preapproval_followup], ['Original LPs', [b.source_lp1, b.source_lp2].filter(Boolean).join(' / ')],
      ['Spreadsheet: new pre-app sent', b.source_new_preapp], ['Spreadsheet: talked to client', b.source_talked]].filter(function (r) { return r[1] !== null && r[1] !== undefined && String(r[1]).trim() !== ''; });
    return '<dl class="pab-dl">' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>'; }).join('') + '</dl>' +
      (b.milestone_comments ? '<div class="pab-comments"><b>File comments</b><br>' + esc(b.milestone_comments) + '</div>' : '');
  }
  function historyHtml(b) {
    var a = b.activity || [];
    if (!a.length) return '<p class="cx-note">No outreach recorded yet.</p>';
    return '<ol class="pab-hist-list">' + a.map(function (x) {
      var what = x.kind === 'call' ? P.outcomeLabel(x.outcome) : x.kind === 'preapproval' ? 'New preapproval sent: ' + (x.new_preapproval_sent ? 'Yes' : 'No') : x.kind === 'assignment' ? 'Assigned to ' + x.lp : 'Note';
      return '<li><b>' + esc(what) + '</b> · ' + esc(x.created_by || x.lp || '') + ' · ' + esc(fmtWhen(x.created_at)) +
        (x.follow_up_date ? ' · follow up ' + esc(fmtDate(x.follow_up_date)) : '') + (x.notes ? '<br><span class="pab-note">' + esc(x.notes) + '</span>' : '') + '</li>';
    }).join('') + '</ol>';
  }
  function itemHtml(b, opts) {
    opts = opts || {};
    var d = drafts[b.id] || {}, fu = d.fu !== undefined ? d.fu : (b.follow_up_date || ''), busy = !!saving[b.id], dis = busy ? ' disabled' : '';
    var calls = (b.activity || []).filter(function (x) { return x.kind === 'call'; });
    var last = b.last_outcome_at ? 'Last: ' + P.outcomeLabel(b.last_outcome) + ' · ' + (b.last_outcome_by || '') + ' · ' + fmtWhen(b.last_outcome_at) : 'No outreach yet';
    var agent = [b.agent_name ? esc(b.agent_name) : '<span class="cx-muted">No buyer agent on file</span>', tel(b.agent_phone), mail(b.agent_email)].filter(Boolean).join(' · ');
    var editable = !!b.assigned_lp && opts.editable !== false;
    return '<article class="pab-item" data-pab-id="' + esc(b.id) + '"' + (busy ? ' aria-busy="true"' : '') + '>' +
      '<div class="pab-top"><span class="pab-name">' + esc(b.borrower_name) + '</span>' + statusChip(b) + (b.new_preapproval_sent ? '<span class="cx-chip chip-done">New preapproval sent</span>' : '') + '</div>' +
      '<div class="pab-contacts"><div><span class="pab-lbl">Buyer</span>' + (b.borrower_phone ? tel(b.borrower_phone) : '<span class="cx-muted">No phone on file</span>') + '</div>' +
      '<div><span class="pab-lbl">Buyer agent</span>' + agent + '</div>' +
      (opts.showLp ? '<div><span class="pab-lbl">Assigned LP</span>' + (b.assigned_lp ? esc(b.assigned_lp) : '<b class="pab-bad">Needs LP</b> · ' + esc(b.assignment_issue || '')) + '</div>' : '<div><span class="pab-lbl">Assigned LP</span>' + esc(b.assigned_lp || '') + '</div>') +
      '</div>' +
      '<div class="pab-meta">' + esc([b.loan_type, money(b.loan_amount), b.prequal_at ? 'Prequalified ' + String(b.prequal_at).split(' ')[0] : '', b.lead_source].filter(Boolean).join(' · ')) + '</div>' +
      '<div class="pab-last">' + esc(last) + (calls.length ? ' · ' + calls.filter(function (x) { return x.outcome !== 'not_contacted'; }).length + ' attempt(s)' : '') + '</div>' +
      (editable ? '<div class="pab-outcomes" role="group" aria-label="Record call outcome for ' + esc(b.borrower_name) + '">' + P.OUTCOMES.map(function (o) {
        return '<button type="button" class="pab-out' + (b.last_outcome === o[0] ? ' on' : '') + (P.CLOSING.indexOf(o[0]) >= 0 ? ' closing' : o[0] === 'spoke' ? ' good' : '') + '" data-pab-out="' + o[0] + '"' + dis + '>' + esc(o[1]) + '</button>';
      }).join('') + '</div>' +
      '<div class="pab-more"><div class="pab-pa" role="group" aria-label="New preapproval sent"><span>New preapproval sent</span>' +
      '<button type="button" class="pab-yn' + (b.new_preapproval_sent ? ' on' : '') + '" data-pab-pa="1"' + dis + '>Yes</button><button type="button" class="pab-yn' + (!b.new_preapproval_sent ? ' on' : '') + '" data-pab-pa="0"' + dis + '>No</button></div>' +
      '<label class="pab-fu"><span>Follow-up date</span><input type="date" data-pab-fu value="' + esc(fu) + '"' + dis + '></label>' +
      '<label class="pab-notes"><span>Notes (optional)</span><input type="text" data-pab-notes maxlength="1000" placeholder="Saved with the next outcome you tap" value="' + esc(d.notes || '') + '"' + dis + '></label>' +
      '<button type="button" class="cx-btn sm" data-pab-note' + dis + '>Save note / date</button></div>' : '') +
      (opts.assign ? opts.assign : '') +
      '<details class="pab-hist"><summary>History · ' + (b.activity || []).length + '</summary>' + historyHtml(b) + '</details>' +
      '<details class="pab-hist"><summary>File details</summary>' + detailRows(b) + '</details>' +
      (busy ? '<div class="cx-note" role="status">Saving…</div>' : '') + '</article>';
  }
  function panelHtml(lp) {
    var c = ensure(lp), head = '<div class="cx-card" id="core-lp-preapproved" tabindex="-1" data-pab-panel="' + esc(lp) + '"><div class="cx-head"><div><div class="cx-kicker">Outreach list</div><h3>Preapproved Buyers</h3>' +
      '<div class="cx-sub">Jordan\'s former preapproved buyers, now assigned to you. Tap an outcome to save it with your name, date and time. Separate from Tuesday Updates and 30/60/90-day calls.</div></div></div>';
    if (!c || !c.buyers) return head + (c && c.error ? '<div class="cx-err">' + esc(c.error) + ' <button type="button" class="cx-btn sm" data-pab-reload>Retry</button></div>' : '<div class="cx-empty">Loading your buyers…</div>') + '</div>';
    var B = P.buckets(c.buyers), f = filters[lp] || 'all', list = P.sortForWork(B[f], todayIso());
    return head + '<div class="cx-tiles pab-tiles" data-pab-tiles>' + tilesHtml(B, f) + '</div>' +
      '<h4 class="pab-listhead">' + esc((TILES.find(function (t) { return t[0] === f; }) || TILES[0])[1]) + ' · ' + list.length + '</h4>' +
      (list.length ? '<div class="pab-list">' + list.map(function (b) { return itemHtml(b); }).join('') + '</div>' : '<div class="cx-empty">No buyers in this list.</div>') + '</div>';
  }
  function repaintItem(host, b, opts) {
    var el = host.querySelector('[data-pab-id="' + b.id + '"]'); if (!el) return;
    var wrap = document.createElement('div'); wrap.innerHTML = itemHtml(b, opts);
    var open = Array.prototype.map.call(el.querySelectorAll('details'), function (d) { return d.open; });
    var n = wrap.firstElementChild; Array.prototype.forEach.call(n.querySelectorAll('details'), function (d, i) { d.open = !!open[i]; });
    el.replaceWith(n);
  }
  function repaintCounts(host, lp) {
    var t = host.querySelector('[data-pab-tiles]'), c = cache[lp];
    if (t && c && c.buyers) t.innerHTML = tilesHtml(P.buckets(c.buyers), filters[lp] || 'all');
  }
  function buyerById(id) {
    var found = null;
    Object.keys(cache).forEach(function (k) { (cache[k].buyers || []).forEach(function (b) { if (b.id === id) found = b; }); });
    if (!found && M.data) M.data.buyers.forEach(function (b) { if (b.id === id) found = b; });
    return found;
  }
  // One delegated handler per host (the host's contents are re-rendered, the host is not).
  function wireActions(host, ctx) {
    host.__pabCtx = ctx;
    if (host.__pabWired) return;
    host.__pabWired = true;
    host.addEventListener('input', function (e) {
      var item = e.target.closest('[data-pab-id]'); if (!item) return;
      var d = drafts[item.dataset.pabId] || (drafts[item.dataset.pabId] = {});
      if (e.target.matches('[data-pab-notes]')) d.notes = e.target.value;
      if (e.target.matches('[data-pab-fu]')) d.fu = e.target.value;
    });
    host.addEventListener('click', function (e) {
      var ctx = host.__pabCtx || {};
      var rl = e.target.closest('[data-pab-reload]'); if (rl) { Object.keys(cache).forEach(function (k) { cache[k].at = 0; }); M.at = 0; if (ctx.lp) load(ctx.lp, true).then(function () { app().renderToday(); }); else loadAll(true); return; }
      var fl = e.target.closest('[data-pab-filter]');
      if (fl && ctx.lp) { filters[ctx.lp] = fl.dataset.pabFilter; app().renderToday(); var p = document.getElementById('core-lp-preapproved'); if (p) { var t = p.querySelector('[data-pab-filter="' + fl.dataset.pabFilter + '"]'); if (t) t.focus(); } return; }
      var item = e.target.closest('[data-pab-id]'); if (!item) return;
      var id = item.dataset.pabId, b = buyerById(id); if (!b || saving[id]) return;
      var out = e.target.closest('[data-pab-out]'), pa = e.target.closest('[data-pab-pa]'), nt = e.target.closest('[data-pab-note]'), as = e.target.closest('[data-pab-assign]');
      if (!out && !pa && !nt && !as) return;
      var notesEl = item.querySelector('[data-pab-notes]'), fuEl = item.querySelector('[data-pab-fu]');
      var notes = notesEl ? notesEl.value.trim() : '', fu = fuEl ? fuEl.value : '', action, p, label;
      var lp = b.assigned_lp;
      if (out) { action = 'log'; label = P.outcomeLabel(out.dataset.pabOut); p = { buyer_id: id, lp: lp, outcome: out.dataset.pabOut, notes: notes, follow_up_date: fu || null }; }
      else if (pa) { action = 'preapproval'; label = 'New preapproval sent: ' + (pa.dataset.pabPa === '1' ? 'Yes' : 'No'); p = { buyer_id: id, lp: lp, sent: pa.dataset.pabPa === '1' }; }
      else if (nt) { if (!notes && fu === (b.follow_up_date || '')) { toast('Type a note or change the follow-up date first.', true); return; } action = 'note'; label = 'Note saved'; p = { buyer_id: id, lp: lp, notes: notes, follow_up_date: fu || null }; }
      else { var sel = item.querySelector('[data-pab-assign-lp]'); if (!sel || !sel.value) { toast('Choose an LP first.', true); return; } action = 'assign'; label = 'Assigned to ' + sel.value; p = { buyer_id: id, lp: sel.value }; }
      saving[id] = true; repaintItem(host, b, ctx.itemOpts);
      call(action, p).then(function (nb) {
        if (!nb || nb.id !== id) throw new Error('The shared server did not confirm the save.');
        delete saving[id];
        if (action === 'log' || action === 'note') delete drafts[id];
        replaceBuyer(nb);
        if (ctx.lp) { repaintItem(host, nb, ctx.itemOpts); repaintCounts(host, ctx.lp); }
        else if (ctx.rerender) ctx.rerender();
        toast(label + ' · saved ' + fmtWhen(new Date().toISOString()));
      }).catch(function (err) {
        delete saving[id]; repaintItem(host, buyerById(id) || b, ctx.itemOpts);
        toast('Not saved: ' + errText(err), true);
      });
    });
  }
  function wireToday(host, lp, panel) {
    wireActions(host, { lp: lp, panel: panel });
  }

  // ------------------------------------------------------------------ Management (Production Command → Preapproved buyers)
  function loadAll(force) {
    if (!isMgr()) {
      if (M.sumLoading || (!force && M.summary && Date.now() - M.sumAt < 60000)) return M.sumLoading || Promise.resolve();
      M.sumLoading = call('summary').then(function (s) { M.summary = s; M.sumAt = Date.now(); M.error = null; }).catch(function (e) { M.error = errText(e); })
        .then(function () { M.sumLoading = null; rerenderCommand(); });
      return M.sumLoading;
    }
    if (M.loading || (!force && M.data && Date.now() - M.at < 60000)) return M.loading || Promise.resolve();
    M.loading = call('all').then(function (d) { M.data = d; M.at = Date.now(); M.error = null; }).catch(function (e) { M.error = errText(e); })
      .then(function () { M.loading = null; rerenderCommand(); paintHubStatus(); });
    return M.loading;
  }
  function rerenderCommand() { var v = document.getElementById('view-core-command'); if (v && v.classList.contains('active') && app().state.cmdTab === 'preapproved' && app().renderCommand) app().renderCommand(); }
  var COLS = [['all', 'Assigned'], ['attempts', 'Outreach attempts'], ['contacted', 'Successfully contacted'], ['remaining', 'Outreach remaining'], ['followup', 'Follow-up needed'], ['preapproval', 'New preapprovals sent'], ['closed', 'Closed']];
  function countOf(B, k) { return k === 'attempts' ? B.attempts : B[k].length; }
  function listOf(B, k) { return k === 'attempts' ? B.attempted : B[k]; }
  function commandBody() {
    var head = '<div class="cx-card"><div class="cx-head"><div><div class="cx-kicker">Outreach campaign</div><h3>Preapproved Buyers</h3><div class="cx-sub">Jordan\'s former preapproved buyers, reassigned to active LPs. Each LP sees only their own buyers on their page.</div></div></div>';
    if (!isMgr()) {
      loadAll();
      var s = M.summary;
      if (!s) return head + (M.error ? '<div class="cx-err">' + esc(M.error) + '</div>' : '<div class="cx-empty">Loading…</div>') + '</div>';
      var keyMap = { all: 'assigned', attempts: 'attempts', contacted: 'contacted', remaining: 'remaining', followup: 'follow_up', preapproval: 'preapprovals', closed: 'closed' };
      return head + '<p class="cx-note">Counts only. <button type="button" class="cx-link" data-pab-mgr>Manager sign-in</button> to see buyer names, filter by LP and assign unresolved buyers.</p>' +
        '<div class="cx-table-wrap"><table class="cx-t"><thead><tr><th>LP</th>' + COLS.map(function (c) { return '<th class="cx-num">' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        (s.by_lp || []).map(function (r) { return '<tr><td><b>' + esc(r.lp) + '</b></td>' + COLS.map(function (c) { return '<td class="cx-num"><button type="button" class="cx-link" data-pab-mgr>' + r[keyMap[c[0]]] + '</button></td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    loadAll();
    if (!M.data) return head + (M.error ? '<div class="cx-err">' + esc(M.error) + ' <button type="button" class="cx-btn sm" data-pab-reload>Retry</button></div>' : '<div class="cx-empty">Loading every LP\'s buyers…</div>') + '</div>';
    var all = M.data.buyers || [], lps = (M.data.active_lps || P.ACTIVE_LPS).slice();
    var groups = lps.map(function (lp) { return [lp, all.filter(function (b) { return b.assigned_lp === lp; })]; });
    var unresolved = all.filter(function (b) { return !b.assigned_lp; });
    var scope = M.lp === 'all' ? all.filter(function (b) { return b.assigned_lp; }) : M.lp === 'needs' ? unresolved : all.filter(function (b) { return b.assigned_lp === M.lp; });
    var T = P.buckets(scope);
    var tiles = COLS.map(function (c) { return '<button type="button" class="cx-tile' + (M.view && M.view.lp === M.lp && M.view.k === c[0] ? ' on' : '') + '" data-pab-m="' + esc(M.lp) + '|' + c[0] + '"><span class="t-label">' + esc(c[1]) + '</span><span class="t-val">' + countOf(T, c[0]) + '</span><span class="t-foot">' + (c[0] === 'attempts' ? 'on ' + T.attempted.length + ' buyer(s)' : '') + '</span></button>'; }).join('') +
      (M.lp === 'all' ? '<button type="button" class="cx-tile' + (unresolved.length ? ' is-alert' : ' is-complete') + '" data-pab-m="needs|all"><span class="t-label">Need an LP</span><span class="t-val">' + unresolved.length + '</span><span class="t-foot">' + (unresolved.length ? 'Unclear ownership: assign below' : 'None') + '</span></button>' : '');
    var rows = groups.filter(function (g) { return M.lp === 'all' || M.lp === g[0]; }).map(function (g) {
      var B = P.buckets(g[1]);
      return '<tr><td><b>' + esc(g[0]) + '</b></td>' + COLS.map(function (c) { return '<td class="cx-num"><button type="button" class="cx-link" data-pab-m="' + esc(g[0]) + '|' + c[0] + '">' + countOf(B, c[0]) + '</button></td>'; }).join('') + '</tr>';
    }).join('');
    var v = M.view, listBlock = '';
    if (v) {
      var src = v.lp === 'all' ? all.filter(function (b) { return b.assigned_lp; }) : v.lp === 'needs' ? unresolved : all.filter(function (b) { return b.assigned_lp === v.lp; });
      var list = P.sortForWork(listOf(P.buckets(src), v.k), todayIso());
      listBlock = '<div class="cx-card" id="pab-mgmt-list"><div class="cx-head"><h3>' + esc((v.lp === 'all' ? 'All LPs' : v.lp === 'needs' ? 'Need an LP' : v.lp) + ' · ' + (COLS.find(function (c) { return c[0] === v.k; }) || ['', 'All'])[1]) + ' · ' + list.length + '</h3><button type="button" class="cx-btn sm ghost" data-pab-close>Close</button></div>' +
        (list.length ? '<div class="pab-list">' + list.map(function (b) { return itemHtml(b, { showLp: true, editable: !!b.assigned_lp, assign: assignHtml(b, lps) }); }).join('') + '</div>' : '<div class="cx-empty">No buyers in this list.</div>') + '</div>';
    }
    var imports = (M.data.imports || []).map(function (i) {
      return '<tr><td>' + esc(fmtWhen(i.imported_at)) + '</td><td>' + esc(i.file_name || '') + '</td><td class="cx-num">' + i.new_rows + '</td><td class="cx-num">' + i.updated_rows + '</td><td class="cx-num">' + i.unchanged_rows + '</td><td class="cx-num">' + i.duplicate_rows + '</td><td class="cx-num">' + (i.unresolved || []).length + '</td><td>' + esc(i.imported_by || '') + '</td></tr>';
    }).join('');
    return '<div class="cx-stack">' + head +
      '<div class="cx-row" style="margin-top:12px"><label class="cx-f" for="pab-lp" style="margin:0">Filter by LP</label><select id="pab-lp" data-pab-lp style="max-width:260px">' +
      [['all', 'All LPs'], ['needs', 'Need an LP (' + unresolved.length + ')']].concat(lps.map(function (l) { return [l, l]; })).map(function (o) { return '<option value="' + esc(o[0]) + '"' + (M.lp === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>' +
      '<button type="button" class="cx-btn sm" data-pab-reload>Refresh</button></div>' +
      '<div class="cx-tiles" style="margin-top:12px">' + tiles + '</div>' +
      (rows ? '<div class="cx-table-wrap" style="margin-top:12px"><table class="cx-t"><thead><tr><th>LP</th>' + COLS.map(function (c) { return '<th class="cx-num">' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' + rows + '</tbody></table></div>' : '') +
      '<p class="cx-note">Successfully contacted = spoke with the buyer. Voicemail, no answer and text/email are attempts and stay open for follow-up. No longer looking and working with another lender close the outreach. Every count opens its buyers.</p></div>' +
      listBlock +
      '<details class="cx-card"><summary><b>Upload history</b> · ' + (M.data.imports || []).length + '</summary><div class="cx-table-wrap" style="margin-top:10px"><table class="cx-t"><thead><tr><th>When</th><th>File</th><th class="cx-num">New</th><th class="cx-num">Updated</th><th class="cx-num">Unchanged</th><th class="cx-num">Duplicates</th><th class="cx-num">Unresolved</th><th>By</th></tr></thead><tbody>' + imports + '</tbody></table></div><p class="cx-note">Upload a new spreadsheet in the Weekly Data Hub → Preapproved Buyers.</p></details></div>';
  }
  function assignHtml(b, lps) {
    return '<div class="pab-assign"><label><span>' + (b.assigned_lp ? 'Move to LP' : 'Assign to LP') + '</span><select data-pab-assign-lp><option value="">Choose…</option>' +
      lps.filter(function (l) { return l !== b.assigned_lp; }).map(function (l) { return '<option>' + esc(l) + '</option>'; }).join('') + '</select></label><button type="button" class="cx-btn sm' + (b.assigned_lp ? '' : ' primary') + '" data-pab-assign>' + (b.assigned_lp ? 'Move' : 'Assign') + '</button></div>';
  }
  function wireCommand(host) {
    var lps = (M.data && M.data.active_lps) || P.ACTIVE_LPS;
    wireActions(host, { lp: null, rerender: rerenderCommand, itemOpts: null });
    host.__pabCtx.itemOpts = null;
    Array.prototype.forEach.call(host.querySelectorAll('[data-pab-mgr]'), function (b) { b.addEventListener('click', function () { var a = app(); if (a.managerSignIn) Promise.resolve(a.managerSignIn()).then(function () { loadAll(true); }); }); });
    var sel = host.querySelector('[data-pab-lp]'); if (sel) sel.addEventListener('change', function () { M.lp = sel.value; M.view = null; rerenderCommand(); });
    Array.prototype.forEach.call(host.querySelectorAll('[data-pab-m]'), function (b) { b.addEventListener('click', function () {
      var p = b.dataset.pabM.split('|'); M.view = { lp: p[0], k: p[1] }; rerenderCommand();
      var l = document.getElementById('pab-mgmt-list'); if (l && l.scrollIntoView) l.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }); });
    var cl = host.querySelector('[data-pab-close]'); if (cl) cl.addEventListener('click', function () { M.view = null; rerenderCommand(); });
    // Items in the management list repaint with the LP and assignment controls.
    host.__pabCtx.itemOpts = { showLp: true };
    host.__pabCtx.rerender = rerenderCommand;
    host.__pabCtx.lps = lps;
  }

  // ------------------------------------------------------------------ Weekly Data Hub upload
  function mountHub() {
    var hub = document.getElementById('ctWeeklyOpsHub');
    if (!hub || hub.querySelector('[data-pab-hub]')) return;
    var grid = hub.querySelector('.ct-v56-hubgrid') || hub;
    var card = document.createElement('div'); card.className = 'ct-v56-hubcard cx'; card.setAttribute('data-pab-card', '');
    card.innerHTML = '<div class="ct-v56-kicker">OUTREACH</div><h3>Preapproved Buyers</h3><p>Upload the updated Jordan pre-approvals spreadsheet. Assignments and buyer details update; outreach history, notes and completed actions are kept.</p>' +
      '<div data-pab-hub><div data-pab-status class="cx-small"></div>' +
      '<label data-pab-drop style="display:block;margin-top:8px;border:2px dashed #b9cfdd;border-radius:10px;padding:14px;text-align:center;cursor:pointer">Drop the spreadsheet here or <u>choose a file</u>' +
      '<input type="file" accept=".xlsx,.xls,.csv" aria-label="Choose Preapproved Buyers spreadsheet" data-pab-file style="display:block;margin:8px auto 0"></label>' +
      '<div data-pab-preview role="status" style="margin-top:8px"></div></div>';
    grid.appendChild(card);
    var host = card.querySelector('[data-pab-hub]'), drop = card.querySelector('[data-pab-drop]');
    card.querySelector('[data-pab-file]').addEventListener('change', function () { if (this.files && this.files[0]) preview(this.files[0], host); this.value = ''; });
    ['dragenter', 'dragover'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.style.background = '#eef6fb'; }); });
    ['dragleave', 'drop'].forEach(function (ev) { drop.addEventListener(ev, function (e) { e.preventDefault(); drop.style.background = ''; }); });
    drop.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) preview(f, host); });
    paintHubStatus();
    if (tier()) loadAll();
  }
  function paintHubStatus() {
    var el = document.querySelector('[data-pab-hub] [data-pab-status]'); if (!el) return;
    var last = M.data && M.data.imports && M.data.imports[0] ? M.data.imports[0] : (M.summary && M.summary.last_import);
    el.innerHTML = last ? 'Last upload: <b>' + esc(fmtWhen(last.imported_at)) + '</b> · ' + esc(last.file_name || '') + ' · ' + last.new_rows + ' new, ' + last.updated_rows + ' updated' : 'No Preapproved Buyers spreadsheet uploaded yet.';
  }
  function readSheets(file) {
    return window.ctLoadXlsx().then(function (X) { return file.arrayBuffer().then(function (buf) { return X.read(buf, { type: 'array' }); }); }).then(function (wb) {
      return wb.SheetNames.map(function (n) { return { name: n, rows: window.XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, raw: true, defval: null }) }; });
    });
  }
  function preview(file, host) {
    var box = host.querySelector('[data-pab-preview]');
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) { box.innerHTML = '<div class="cx-err">Choose an .xlsx or .csv file.</div>'; return; }
    box.innerHTML = '<div class="cx-note">Reading ' + esc(file.name) + '…</div>';
    (isMgr() ? loadAll() : Promise.resolve()).then(function () { return readSheets(file); }).then(function (sheets) {
      var p = P.parseWorkbook(sheets);
      if (p.error) { box.innerHTML = '<div class="cx-err">' + esc(p.error) + '. Nothing was imported.</div>'; return; }
      var known = {}, isNew = 0, moved = [];
      if (M.data) M.data.buyers.forEach(function (b) { known[b.buyer_key] = b; });
      p.buyers.forEach(function (b) { var k = known[b.buyer_key]; if (!k) isNew++; else if (b.target && b.target !== k.assigned_lp) moved.push(b.borrower_name + ': ' + (k.assigned_lp || 'no LP') + ' → ' + b.target); });
      box.innerHTML = '<div class="cx-card" style="padding:12px"><b>' + esc(file.name) + '</b><br><span class="cx-small">' + p.buyers.length + ' buyers from ' + p.rows.length + ' rows (' + esc(p.sheets.map(function (s) { return s.name + ' ' + s.rows; }).join(', ')) + ')' +
        '<br>Assigned in file: ' + esc(Object.keys(p.byLp).sort().map(function (k) { return k + ' ' + p.byLp[k]; }).join(', ') || 'none') +
        (M.data ? '<br>' + isNew + ' new · ' + (p.buyers.length - isNew) + ' already on file' + (moved.length ? ' · ' + moved.length + ' change LP' : '') : '') + '</span>' +
        (p.duplicates.length ? '<div class="cx-warn" style="margin-top:8px">' + p.duplicates.length + ' duplicate row(s) ignored: ' + esc(p.duplicates.join('; ')) + '</div>' : '') +
        (moved.length ? '<div class="cx-warn" style="margin-top:8px"><b>LP changes</b><ul style="margin:4px 0 0 16px">' + moved.map(function (m) { return '<li>' + esc(m) + '</li>'; }).join('') + '</ul></div>' : '') +
        (p.unresolved.length ? '<div class="cx-warn" style="margin-top:8px"><b>' + p.unresolved.length + ' unresolved</b> (not assigned automatically; assign in Production Command → Preapproved buyers):<ul style="margin:4px 0 0 16px">' + p.unresolved.map(function (u) { return '<li>' + esc(u.borrower_name + ' · ' + u.issue) + '</li>'; }).join('') + '</ul></div>' : '') +
        '<div class="cx-row" style="margin-top:10px"><button type="button" class="cx-btn primary" data-pab-run>Import ' + p.buyers.length + ' buyers</button></div><div data-pab-result></div></div>';
      box.querySelector('[data-pab-run]').addEventListener('click', function (e) {
        var btn = e.target; btn.disabled = true; btn.textContent = 'Importing…';
        var go = isMgr() ? Promise.resolve() : Promise.resolve(app().managerSignIn && app().managerSignIn());
        go.then(function () {
          if (!isMgr()) throw new Error('Manager sign-in is required to upload assignments.');
          return app()._rpc('core_pab_import', { p_rows: p.rows, p_file: file.name });
        }).then(function (r) {
          var un = r.unresolved || [];
          box.innerHTML = '<div class="cx-ok" style="margin-top:8px">✓ ' + esc(file.name) + ' imported: ' + r.buyers_in_file + ' buyers · ' + r.new_rows + ' new · ' + r.updated_rows + ' updated · ' + r.unchanged_rows + ' unchanged · ' +
            r.duplicate_rows + ' duplicate rows ignored · ' + r.reassigned + ' moved to a different LP · ' + un.length + ' unresolved' + (r.not_in_file ? ' · ' + r.not_in_file + ' earlier buyers not in this file (kept)' : '') + '.</div>' +
            '<div class="cx-small">Assigned now: ' + esc(Object.keys(r.by_lp || {}).sort().map(function (k) { return k + ' ' + r.by_lp[k]; }).join(', ')) + '</div>' +
            (un.length ? '<div class="cx-warn" style="margin-top:8px"><b>Unresolved</b><ul style="margin:4px 0 0 16px">' + un.map(function (u) { return '<li>' + esc(u.borrower + ' · ' + u.issue) + '</li>'; }).join('') + '</ul></div>' : '');
          Object.keys(cache).forEach(function (k) { cache[k].at = 0; });
          return loadAll(true);
        }).catch(function (err) {
          var res = box.querySelector('[data-pab-result]'); if (res) res.innerHTML = '<div class="cx-err" style="margin-top:8px">Upload not saved. ' + esc(errText(err)) + '</div>';
          btn.disabled = false; btn.textContent = 'Retry import';
        });
      });
    }).catch(function (e) { box.innerHTML = '<div class="cx-err">' + esc(errText(e)) + '</div>'; });
  }

  // ------------------------------------------------------------------ styles + boot
  function css() {
    if (document.getElementById('pab-css')) return;
    var s = document.createElement('style'); s.id = 'pab-css';
    s.textContent = '.cx .pab-today{display:block;width:100%;text-align:left;cursor:pointer;font:inherit;color:inherit;padding:16px 18px;border-color:var(--cx-purple-line)}' +
      '.cx .pab-today:hover{box-shadow:0 6px 18px -10px rgba(110,91,216,.45)}.cx .pab-today:focus-visible{outline:2px solid var(--cx-purple);outline-offset:2px}' +
      '.cx .pab-today-head{display:flex;justify-content:space-between;gap:10px;align-items:flex-start}.cx .pab-today-title{display:block;font-weight:700;color:var(--cx-navy);font-size:15px;margin-top:2px}' +
      '.cx .pab-open{font-size:12.5px;font-weight:700;color:var(--cx-purple);white-space:nowrap}.cx .pab-loading{color:var(--cx-sub);font-size:13px;padding:12px 16px}' +
      '.cx .pab-stats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin-top:12px}.cx .pab-stat{display:flex;flex-direction:column;background:var(--cx-bg);border-radius:10px;padding:8px 10px;min-width:0}' +
      '.cx .pab-stat b{font-size:22px;color:var(--cx-navy);line-height:1.1}.cx .pab-stat small{font-size:11.5px;color:var(--cx-sub)}.cx .pab-stat.is-warn b{color:var(--cx-warn)}.cx .pab-stat.is-good b{color:var(--cx-good)}' +
      '.cx .pab-tiles{margin-top:14px}.cx .pab-tiles .cx-tile{min-height:88px}.cx .pab-listhead{margin:16px 0 8px}.cx .pab-list{display:flex;flex-direction:column;gap:10px}' +
      '.cx .pab-item{border:1px solid var(--cx-line);border-radius:12px;padding:12px 14px;background:#fff;min-width:0}.cx .pab-item[aria-busy=true]{opacity:.7}' +
      '.cx .pab-top{display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center}.cx .pab-name{font-weight:700;color:var(--cx-navy);font-size:15px;margin-right:auto}' +
      '.cx .pab-contacts{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:4px 14px;margin-top:8px;font-size:13px;overflow-wrap:anywhere}.cx .pab-lbl{display:inline-block;min-width:84px;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--cx-sub);margin-right:6px}' +
      '.cx .pab-meta,.cx .pab-last{font-size:12px;color:var(--cx-sub);margin-top:4px}.cx .pab-bad{color:var(--cx-bad)}' +
      '.cx .pab-outcomes{display:flex;flex-wrap:wrap;gap:6px;margin-top:10px}.cx .pab-out,.cx .pab-yn{appearance:none;font:inherit;font-size:12.5px;font-weight:650;border:1px solid var(--cx-line);background:#fff;color:var(--cx-navy);border-radius:999px;padding:7px 12px;min-height:36px;cursor:pointer}' +
      '.cx .pab-out:hover,.cx .pab-yn:hover{border-color:var(--cx-purple-line)}.cx .pab-out.on,.cx .pab-yn.on{background:var(--cx-purple-soft);border-color:var(--cx-purple);color:var(--cx-purple)}' +
      '.cx .pab-out.good.on{background:var(--cx-good-soft);border-color:var(--cx-good);color:var(--cx-good)}.cx .pab-out.closing.on{background:#EEF2F8;border-color:var(--cx-navy-2)}.cx .pab-out[disabled],.cx .pab-yn[disabled]{opacity:.5;cursor:wait}' +
      '.cx .pab-more{display:grid;grid-template-columns:auto 170px 1fr auto;gap:8px 10px;align-items:end;margin-top:10px}.cx .pab-pa{display:flex;align-items:center;gap:6px;flex-wrap:wrap;font-size:12px;color:var(--cx-sub);font-weight:650}' +
      '.cx .pab-fu span,.cx .pab-notes span,.cx .pab-assign span{display:block;font-size:11px;font-weight:650;color:var(--cx-sub);margin-bottom:3px}.cx .pab-more input{min-height:38px;padding:7px 10px}' +
      '.cx .pab-assign{display:flex;gap:8px;align-items:end;margin-top:10px;flex-wrap:wrap}.cx .pab-assign select{min-width:160px;width:auto}' +
      '.cx .pab-hist{margin-top:8px;font-size:12.5px}.cx .pab-hist summary{cursor:pointer;color:var(--cx-purple);font-weight:650}.cx .pab-hist-list{margin:6px 0 0 18px;padding:0}.cx .pab-hist-list li{margin:4px 0}.cx .pab-note{color:var(--cx-sub);white-space:pre-wrap}' +
      '.cx .pab-dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px 12px;margin:8px 0}.cx .pab-dl dt{font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--cx-sub);font-weight:700}.cx .pab-dl dd{margin:2px 0 0;overflow-wrap:anywhere}' +
      '.cx .pab-comments{white-space:pre-wrap;background:var(--cx-bg);border-radius:8px;padding:8px 10px;overflow-wrap:anywhere}' +
      '@media(max-width:700px){.cx .pab-stats{grid-template-columns:repeat(2,minmax(0,1fr))}.cx .pab-more{grid-template-columns:1fr}.cx .pab-out{flex:1 1 44%}.cx .pab-today-head{flex-direction:column}}';
    document.head.appendChild(s);
  }
  function boot() {
    css(); mountHub();
    var hubView = document.getElementById('view-data-hub');
    if (hubView) new MutationObserver(mountHub).observe(hubView, { childList: true, subtree: true });
    new MutationObserver(function () { if (document.getElementById('ctWeeklyOpsHub') && !document.querySelector('[data-pab-hub]')) mountHub(); }).observe(document.body, { childList: true });
  }
  window.CorePAB = { todayCard: todayCard, panelHtml: panelHtml, wireToday: wireToday, commandBody: commandBody, wireCommand: wireCommand, mountHub: mountHub, reload: function (lp) { return lp ? load(lp, true) : loadAll(true); }, _cache: cache, _mgmt: M };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
