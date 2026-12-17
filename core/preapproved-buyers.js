/* Preapproved Buyers: outreach list for preapproved buyers reassigned to active LPs.
 * Data lives only in Supabase (core_pab_* tables, reached through core_pab_api / core_pab_import).
 * Separate from Tuesday Updates and 30/60/90-day calls; no scorecard changes.
 * LP workflow: Call -> Select outcome -> Save -> Next buyer. Rules live in core/preapproved-logic.js. */
(function () {
  'use strict';
  var P = window.PreapprovedLogic;
  if (!P) { console.error('Preapproved Buyers: logic module missing'); return; }
  // cache: per-LP buyer lists · filters: per-LP worklist · drafts: unsaved card input (kept across re-renders and failed saves)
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
    var first = !c.buyers, hadError = !!c.error;
    c.loading = call('mine', { lp: lp }).then(function (r) { c.buyers = (r && r.buyers) || []; c.error = null; })
      .catch(function (e) { c.error = errText(e); }).then(function () {
        c.loading = null; c.at = Date.now();  // failures also wait before the next automatic retry (no render loop)
        if (first && !hadError && app() && app().renderToday) app().renderToday();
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
  function buyerById(id) {
    var found = null;
    Object.keys(cache).forEach(function (k) { (cache[k].buyers || []).forEach(function (b) { if (b.id === id) found = b; }); });
    if (!found && M.data) M.data.buyers.forEach(function (b) { if (b.id === id) found = b; });
    return found;
  }

  // ------------------------------------------------------------------ LP: Your Work tile
  function stat(label, n, cls) { return '<span class="pab-stat ' + (cls || '') + '"><b>' + n + '</b><small>' + esc(label) + '</small></span>'; }
  function todayCard(lp) {
    var c = ensure(lp);
    if (!c || !c.buyers) {
      if (c && c.error) return '<div class="cx-card pab-today-err" role="status">Preapproved Buyers could not load: ' + esc(c.error) + ' <button type="button" class="cx-btn sm" data-pab-reload>Retry</button></div>';
      return '<div class="cx-card pab-loading" role="status">Loading Preapproved Buyers…</div>';
    }
    if (!c.buyers.length) return '';
    var B = P.buckets(c.buyers, todayIso());
    var fu = B.followup.length ? B.followup.length + ' follow-up' + (B.followup.length === 1 ? '' : 's') + (B.overdue.length ? ' · <b class="pab-bad">' + B.overdue.length + ' overdue</b>' : '') : '';
    return '<button type="button" class="cx-card pab-today" data-lp-jump="core-lp-preapproved" aria-label="Open Preapproved Buyers">' +
      '<span class="pab-today-head"><span class="cx-kicker">Preapproved Buyers</span><span class="pab-open">Open list →</span></span>' +
      '<span class="pab-stats">' + stat('Assigned', B.all.length) + stat('Remaining', B.remaining.length, B.remaining.length ? 'is-warn' : 'is-good') + stat('Completed', B.completed.length, 'is-good') + '</span>' +
      (fu ? '<span class="pab-today-foot">' + fu + '</span>' : '') + '</button>';
  }

  // ------------------------------------------------------------------ LP: worklist
  var TILES = [['all', 'Assigned'], ['remaining', 'Remaining'], ['completed', 'Completed']];
  var FILTERS = [['remaining', 'Remaining'], ['followup', 'Follow-ups'], ['all', 'All Buyers']];
  function statusHtml(b) {
    var s = P.statusOf(b, todayIso());
    var ag = P.agentStatusOf(b);
    return '<span class="pab-status s-' + s.key + '">' + esc(s.text) + (s.date ? ' ' + esc(fmtDate(s.date)) : '') + '</span>' +
      (ag ? '<span class="pab-status ' + (b.agent_ever_spoke ? 's-contacted' : 's-agent') + '">' + esc(ag) + '</span>' : '') +
      (b.new_preapproval_sent ? '<span class="pab-status s-pa">New pre-approval sent</span>' : '');
  }
  function detailsHtml(b, opts) {
    var rows = [['Realtor phone', tel(b.agent_phone)], ['Realtor email', mail(b.agent_email)], ['Buyer email', mail(b.borrower_email)],
      ['Original pre-approval', esc(b.prequal_at)], ['Loan', esc([money(b.loan_amount), b.loan_type, b.loan_purpose].filter(Boolean).join(' · '))],
      ['Credit score', esc(b.credit_score)], ['Loan number', esc(b.loan_number)], ['File started', esc(fmtDate(b.file_started))],
      ['Last milestone', esc(b.last_milestone)], ['Lead source', esc(b.lead_source)], ['Referral source', esc(b.referral_source)],
      ['New pre-approval sent', b.new_preapproval_sent ? 'Yes' + (b.new_preapproval_at ? ' · ' + esc(fmtWhen(b.new_preapproval_at)) + (b.new_preapproval_by ? ' · ' + esc(b.new_preapproval_by) : '') : '') : 'No']];
    if (opts.showLp) rows.push(['Original LPs', esc([b.source_lp1, b.source_lp2].filter(Boolean).join(' / ')) || '']);
    rows = rows.filter(function (r) { return r[1] !== '' && r[1] !== null && r[1] !== undefined; });
    // LPs see only real outreach (calls, notes, pre-approval). Assignment/import entries are for management only.
    var act = (b.activity || []).filter(function (x) { return opts.showLp || x.kind !== 'assignment'; }).map(function (x) {
      var what = x.kind === 'call' ? 'Buyer: ' + P.outcomeLabel(x.outcome) : x.kind === 'agent_call' ? 'Agent: ' + P.agentOutcomeLabel(x.outcome) : x.kind === 'preapproval' ? 'New pre-approval sent: ' + (x.new_preapproval_sent ? 'Yes' : 'No') : x.kind === 'assignment' ? 'Assigned to ' + x.lp : 'Note';
      return '<li><b>' + esc(what) + '</b> · ' + esc(x.created_by || x.lp || '') + ' · ' + esc(fmtWhen(x.created_at)) +
        (x.follow_up_date ? ' · follow-up ' + esc(fmtDate(x.follow_up_date)) : '') + (x.notes ? '<div class="pab-note">' + esc(x.notes) + '</div>' : '') + '</li>';
    }).join('');
    return '<details class="pab-details"><summary>Details</summary><dl class="pab-dl">' + rows.map(function (r) { return '<div><dt>' + esc(r[0]) + '</dt><dd>' + r[1] + '</dd></div>'; }).join('') + '</dl>' +
      (b.milestone_comments ? '<div class="pab-comments"><b>File comments</b> ' + esc(b.milestone_comments) + '</div>' : '') +
      (act ? '<div class="pab-hist"><b>Outreach history</b><ol>' + act + '</ol></div>' : '') + '</details>';
  }
  function formHtml(b, d, busy) {
    var dis = busy ? ' disabled' : '';
    var fu = d.fu !== undefined ? d.fu : (b.follow_up_date || ''), pa = d.pa !== undefined ? d.pa : !!b.new_preapproval_sent;
    return '<div class="pab-form">' +
      '<label class="pab-f pab-f-notes"><span>Notes (optional)</span><input type="text" data-pab-notes maxlength="1000" value="' + esc(d.notes || '') + '"' + dis + '></label>' +
      '<label class="pab-f"><span>Follow-up date</span><input type="date" data-pab-fu value="' + esc(fu) + '"' + dis + '></label>' +
      '<label class="pab-check"><input type="checkbox" data-pab-pa' + (pa ? ' checked' : '') + dis + '> New pre-approval sent</label>' +
      '<span class="pab-actions"><button type="button" class="cx-btn sm primary" data-pab-save' + dis + '>' + (busy ? 'Saving…' : 'Save') + '</button>' +
      '<button type="button" class="cx-btn sm ghost" data-pab-cancel' + dis + '>Cancel</button></span>' +
      (d.error ? '<div class="cx-err pab-err" role="alert">Not saved: ' + esc(d.error) + ' Your entries are still here; try Save again.</div>' : '') + '</div>';
  }
  function cardHtml(b, opts) {
    opts = opts || {};
    var d = drafts[b.id] || {}, busy = !!saving[b.id], editable = !!b.assigned_lp && opts.editable !== false;
    var hasAgent = !!(b.agent_name || b.agent_phone || b.agent_email);
    var realtor = hasAgent ? 'Realtor: ' + esc(b.agent_name || 'name not on file') + (b.agent_phone ? ' ' + tel(b.agent_phone) : '') : '<span class="cx-muted">No realtor on file</span>';
    var loan = [money(b.loan_amount), b.loan_type].filter(Boolean).join(' ');
    return '<article class="pab-card" data-pab-id="' + esc(b.id) + '"' + (busy ? ' aria-busy="true"' : '') + '>' +
      '<div class="pab-r1"><span class="pab-name">' + esc(b.borrower_name) + '</span>' + statusHtml(b) + '</div>' +
      '<div class="pab-r2">' + (b.borrower_phone ? tel(b.borrower_phone) : '<span class="cx-muted">No phone</span>') + '<span>' + realtor + '</span>' + (loan ? '<span>' + esc(loan) + '</span>' : '') +
      (opts.showLp ? '<span>' + (b.assigned_lp ? 'LP: ' + esc(b.assigned_lp) : '<b class="pab-bad">Needs LP</b> · ' + esc(b.assignment_issue || '')) + '</span>' : '') + '</div>' +
      (editable ? '<div class="pab-r3"><label class="pab-sel"><span>Buyer</span><select data-pab-outcome aria-label="Buyer call outcome for ' + esc(b.borrower_name) + '"' + (busy ? ' disabled' : '') + '><option value="">Select outcome</option>' +
        P.OUTCOMES.map(function (o) { return '<option value="' + o[0] + '"' + (d.outcome === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>' +
        (hasAgent ? '<label class="pab-sel"><span>Agent</span><select data-pab-agent-outcome aria-label="Agent call outcome for ' + esc(b.borrower_name) + '"' + (busy ? ' disabled' : '') + '><option value="">Select outcome</option>' +
          P.AGENT_OUTCOMES.map(function (o) { return '<option value="' + o[0] + '"' + (d.agentOutcome === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>' : '') +
        (d.open ? '' : '<button type="button" class="cx-link" data-pab-update>Update notes / follow-up</button>') + '</div>' +
        (d.open ? formHtml(b, d, busy) : '') : '') +
      (opts.assign || '') + detailsHtml(b, opts) + '</article>';
  }
  function panelHtml(lp) {
    var c = ensure(lp), head = '<div class="cx-card pab-panel" id="core-lp-preapproved" tabindex="-1"><div class="pab-head"><h3>Preapproved Buyers</h3><p class="cx-sub">Contact your assigned buyers and record the outcome.</p></div>';
    if (!c || !c.buyers) return head + (c && c.error ? '<div class="cx-err">' + esc(c.error) + ' <button type="button" class="cx-btn sm" data-pab-reload>Retry</button></div>' : '<div class="cx-empty">Loading your buyers…</div>') + '</div>';
    var B = P.buckets(c.buyers, todayIso()), f = filters[lp] || 'remaining', list = P.sortForWork(B[f], todayIso());
    return head + '<div class="pab-tiles" role="group" aria-label="Summary">' + TILES.map(function (t) {
        return '<button type="button" class="pab-tile' + (f === t[0] ? ' on' : '') + '" data-pab-filter="' + t[0] + '" aria-pressed="' + (f === t[0]) + '"><b>' + B[t[0]].length + '</b><span>' + esc(t[1]) + '</span></button>';
      }).join('') + '</div>' +
      '<div class="pab-filters" role="group" aria-label="Worklist">' + FILTERS.map(function (t) {
        var n = B[t[0]].length, extra = t[0] === 'followup' && B.overdue.length ? ' · <span class="pab-bad">' + B.overdue.length + ' overdue</span>' : '';
        return '<button type="button" class="pab-filter' + (f === t[0] ? ' on' : '') + '" data-pab-filter="' + t[0] + '" aria-pressed="' + (f === t[0]) + '">' + esc(t[1]) + ' (' + n + ')' + extra + '</button>';
      }).join('') + '</div>' +
      (f === 'completed' ? '<h4 class="pab-listhead">Completed (' + list.length + ')</h4>' : '') +
      (list.length ? '<div class="pab-list">' + list.map(function (b) { return cardHtml(b); }).join('') + '</div>'
        : '<div class="cx-empty">' + (f === 'remaining' ? 'Every buyer has had an initial outreach attempt.' : f === 'followup' ? 'No follow-ups.' : 'No buyers in this list.') + '</div>') + '</div>';
  }
  function repaintCard(host, id, opts) {
    var el = host.querySelector('[data-pab-id="' + id + '"]'), b = buyerById(id); if (!el || !b) return;
    var open = (el.querySelector('details') || {}).open, wrap = document.createElement('div');
    wrap.innerHTML = cardHtml(b, typeof opts === 'function' ? opts(b) : opts);
    var n = wrap.firstElementChild, det = n.querySelector('details'); if (det && open) det.open = true;
    el.replaceWith(n);
    return n;
  }

  // One delegated handler set per host (the host's contents are re-rendered, the host is not).
  function wireActions(host, ctx) {
    host.__pabCtx = ctx;
    if (host.__pabWired) return;
    host.__pabWired = true;
    function cardOf(t) { var item = t.closest('[data-pab-id]'); return item ? { el: item, id: item.dataset.pabId, d: drafts[item.dataset.pabId] || (drafts[item.dataset.pabId] = {}) } : null; }
    function opts() { return (host.__pabCtx || {}).cardOpts || null; }
    host.addEventListener('input', function (e) {
      var c = cardOf(e.target); if (!c) return;
      if (e.target.matches('[data-pab-notes]')) c.d.notes = e.target.value;
      if (e.target.matches('[data-pab-fu]')) c.d.fu = e.target.value;
    });
    host.addEventListener('change', function (e) {
      var c = cardOf(e.target); if (!c) return;
      if (e.target.matches('[data-pab-fu]')) c.d.fu = e.target.value;
      if (e.target.matches('[data-pab-pa]')) c.d.pa = e.target.checked;
      if (e.target.matches('[data-pab-outcome], [data-pab-agent-outcome]')) {
        // Selecting an outcome (buyer or agent) only opens the form; nothing is saved until Save.
        if (e.target.matches('[data-pab-outcome]')) c.d.outcome = e.target.value || null; else c.d.agentOutcome = e.target.value || null;
        c.d.error = null;
        if (c.d.outcome || c.d.agentOutcome) c.d.open = true; else if (!c.d.update) c.d.open = false;
        var n = repaintCard(host, c.id, opts()); var f = n && n.querySelector('[data-pab-notes]'); if (f && c.d.open) f.focus();
      }
    });
    host.addEventListener('click', function (e) {
      var ctx = host.__pabCtx || {};
      if (e.target.closest('[data-pab-reload]')) { Object.keys(cache).forEach(function (k) { cache[k].at = 0; }); M.at = 0; if (ctx.lp) load(ctx.lp, true).then(function () { app().renderToday(); }); else loadAll(true); return; }
      var fl = e.target.closest('[data-pab-filter]');
      if (fl && ctx.lp) { filters[ctx.lp] = fl.dataset.pabFilter; app().renderToday(); var p = document.querySelector('#core-lp-preapproved .pab-filter.on, #core-lp-preapproved .pab-tile.on'); if (p) p.focus(); return; }
      var c = cardOf(e.target); if (!c) return;
      if (e.target.closest('[data-pab-update]')) { c.d.open = true; c.d.update = true; c.d.error = null; var n = repaintCard(host, c.id, opts()); var f = n && n.querySelector('[data-pab-notes]'); if (f) f.focus(); return; }
      if (e.target.closest('[data-pab-cancel]')) { delete drafts[c.id]; repaintCard(host, c.id, opts()); return; }
      if (e.target.closest('[data-pab-save]')) { save(host, c.id); return; }
      if (e.target.closest('[data-pab-assign]')) { assign(host, c.el, c.id); }
    });
  }
  function save(host, id) {
    var b = buyerById(id), d = drafts[id] || {}, ctx = host.__pabCtx || {};
    if (!b || saving[id]) return;  // duplicate submissions are ignored while a save is in flight
    var notes = String(d.notes || '').trim(), fu = d.fu !== undefined ? (d.fu || null) : (b.follow_up_date || null);
    var pa = d.pa !== undefined ? !!d.pa : !!b.new_preapproval_sent;
    if (!d.outcome && !d.agentOutcome && !notes && fu === (b.follow_up_date || null) && pa === !!b.new_preapproval_sent) {
      d.error = 'Nothing changed. Select a buyer or agent outcome, add a note, change the follow-up date or the pre-approval box.'; repaintCard(host, id, ctx.cardOpts); return;
    }
    var payload = { buyer_id: id, lp: b.assigned_lp, notes: notes, follow_up_date: fu, new_preapproval_sent: pa };
    if (d.outcome) payload.outcome = d.outcome;
    if (d.agentOutcome) payload.agent_outcome = d.agentOutcome;
    saving[id] = true; d.error = null; repaintCard(host, id, ctx.cardOpts);
    call('save', payload).then(function (nb) {
      if (!nb || nb.id !== id) throw new Error('The shared server did not confirm the save.');
      delete saving[id]; delete drafts[id];
      replaceBuyer(nb);  // counts and worklists move only now, after the server confirmed
      var said = [payload.outcome ? 'Buyer: ' + P.outcomeLabel(payload.outcome) : '', payload.agent_outcome ? 'Agent: ' + P.agentOutcomeLabel(payload.agent_outcome) : ''].filter(Boolean).join(' · ');
      toast((said || 'Update') + ' saved · ' + fmtWhen(new Date().toISOString()));
      if (ctx.lp) app().renderToday(); else if (ctx.rerender) ctx.rerender();
    }).catch(function (err) {
      delete saving[id]; (drafts[id] = drafts[id] || d).error = errText(err);
      repaintCard(host, id, ctx.cardOpts);
    });
  }
  function assign(host, el, id) {
    var sel = el.querySelector('[data-pab-assign-lp]'), ctx = host.__pabCtx || {};
    if (!sel || !sel.value) { toast('Choose an LP first.', true); return; }
    if (saving[id]) return;
    saving[id] = true; sel.disabled = true;
    call('assign', { buyer_id: id, lp: sel.value }).then(function (nb) {
      delete saving[id]; replaceBuyer(nb); toast('Assigned to ' + nb.assigned_lp); if (ctx.rerender) ctx.rerender();
    }).catch(function (err) { delete saving[id]; sel.disabled = false; toast('Not saved: ' + errText(err), true); });
  }
  function wireToday(host, lp, panel) { wireActions(host, { lp: lp, panel: panel }); }

  // ------------------------------------------------------------------ Management (Production → Preapproved buyers)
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
  // [bucket key, label, summary key from public.core_pab_summary]
  var COLS = [['all', 'Assigned', 'assigned'], ['remaining', 'Remaining', 'remaining'], ['completed', 'Completed', 'completed'], ['attempts', 'Outreach attempts', 'attempts'],
    ['contacted', 'Successful contacts', 'contacted'], ['agentContacted', 'Agent conversations', 'agent_contacted'], ['followup', 'Follow-ups', 'follow_up'], ['overdue', 'Overdue', 'overdue'], ['preapproval', 'New pre-approvals', 'preapprovals'],
    ['resolved', 'Outreach resolved', 'resolved']];
  function countOf(B, k) { return k === 'attempts' ? B.attempts : B[k].length; }
  function listOf(B, k) { return k === 'attempts' ? B.completed : B[k]; }
  function commandBody() {
    var head = '<div class="cx-card"><div class="cx-head"><div><div class="cx-kicker">Outreach campaign</div><h3>Preapproved Buyers</h3><div class="cx-sub">Reassigned preapproved buyers. Each LP sees only their own buyers on their page.</div></div></div>';
    if (!isMgr()) {
      loadAll();
      var s = M.summary;
      if (!s) return head + (M.error ? '<div class="cx-err">' + esc(M.error) + '</div>' : '<div class="cx-empty">Loading…</div>') + '</div>';
      return head + '<p class="cx-note">Counts only. <button type="button" class="cx-link" data-pab-mgr>Manager sign-in</button> to see buyer names, filter by LP and assign unresolved buyers.</p>' +
        '<div class="cx-table-wrap"><table class="cx-t"><thead><tr><th>LP</th>' + COLS.map(function (c) { return '<th class="cx-num">' + esc(c[1]) + '</th>'; }).join('') + '</tr></thead><tbody>' +
        (s.by_lp || []).map(function (r) { return '<tr><td><b>' + esc(r.lp) + '</b></td>' + COLS.map(function (c) { return '<td class="cx-num"><button type="button" class="cx-link" data-pab-mgr>' + (r[c[2]] || 0) + '</button></td>'; }).join('') + '</tr>'; }).join('') +
        '</tbody></table></div></div>';
    }
    loadAll();
    if (!M.data) return head + (M.error ? '<div class="cx-err">' + esc(M.error) + ' <button type="button" class="cx-btn sm" data-pab-reload>Retry</button></div>' : '<div class="cx-empty">Loading every LP\'s buyers…</div>') + '</div>';
    var t0 = todayIso(), all = M.data.buyers || [], lps = (M.data.active_lps || P.ACTIVE_LPS).slice();
    var unresolved = all.filter(function (b) { return !b.assigned_lp; });
    var scopeOf = function (lp) { return lp === 'all' ? all.filter(function (b) { return b.assigned_lp; }) : lp === 'needs' ? unresolved : all.filter(function (b) { return b.assigned_lp === lp; }); };
    var T = P.buckets(scopeOf(M.lp), t0);
    var tiles = COLS.map(function (c) { return '<button type="button" class="cx-tile' + (M.view && M.view.lp === M.lp && M.view.k === c[0] ? ' on' : '') + '" data-pab-m="' + esc(M.lp) + '|' + c[0] + '"><span class="t-label">' + esc(c[1]) + '</span><span class="t-val">' + countOf(T, c[0]) + '</span><span class="t-foot">' + (c[0] === 'attempts' ? 'on ' + T.completed.length + ' buyer(s)' : '') + '</span></button>'; }).join('') +
      (M.lp === 'all' ? '<button type="button" class="cx-tile' + (unresolved.length ? ' is-alert' : ' is-complete') + '" data-pab-m="needs|all"><span class="t-label">Need an LP</span><span class="t-val">' + unresolved.length + '</span><span class="t-foot">' + (unresolved.length ? 'Unclear ownership: assign below' : 'None') + '</span></button>' : '');
    var rows = lps.filter(function (lp) { return M.lp === 'all' || M.lp === lp; }).map(function (lp) {
      var B = P.buckets(scopeOf(lp), t0);
      return '<tr><td><b>' + esc(lp) + '</b></td>' + COLS.map(function (c) { return '<td class="cx-num"><button type="button" class="cx-link" data-pab-m="' + esc(lp) + '|' + c[0] + '">' + countOf(B, c[0]) + '</button></td>'; }).join('') + '</tr>';
    }).join('');
    var v = M.view, listBlock = '';
    if (v) {
      var list = P.sortForWork(listOf(P.buckets(scopeOf(v.lp), t0), v.k), t0);
      listBlock = '<div class="cx-card" id="pab-mgmt-list"><div class="cx-head"><h3>' + esc((v.lp === 'all' ? 'All LPs' : v.lp === 'needs' ? 'Need an LP' : v.lp) + ' · ' + (COLS.find(function (c) { return c[0] === v.k; }) || ['', 'Assigned'])[1]) + ' · ' + list.length + '</h3><button type="button" class="cx-btn sm ghost" data-pab-close>Close</button></div>' +
        (list.length ? '<div class="pab-list">' + list.map(function (b) { return cardHtml(b, mgmtOpts(b, lps)); }).join('') + '</div>' : '<div class="cx-empty">No buyers in this list.</div>') + '</div>';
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
      '<p class="cx-note">Completed = at least one outreach attempt to the buyer or the agent (not necessarily a conversation). Successful contact = spoke with the buyer; agent conversations are counted separately. Voicemail, no answer and text/email stay in Follow-ups. No longer looking and working with another lender resolve the outreach. Every count opens its buyers.</p></div>' +
      listBlock +
      '<details class="cx-card"><summary><b>Upload history</b> · ' + (M.data.imports || []).length + '</summary><div class="cx-table-wrap" style="margin-top:10px"><table class="cx-t"><thead><tr><th>When</th><th>File</th><th class="cx-num">New</th><th class="cx-num">Updated</th><th class="cx-num">Unchanged</th><th class="cx-num">Duplicates</th><th class="cx-num">Unresolved</th><th>By</th></tr></thead><tbody>' + imports + '</tbody></table></div><p class="cx-note">Upload a new spreadsheet in the Weekly Data Hub → Preapproved Buyers.</p></details></div>';
  }
  function assignHtml(b, lps) {
    return '<div class="pab-assign"><label><span>' + (b.assigned_lp ? 'Move to LP' : 'Assign to LP') + '</span><select data-pab-assign-lp><option value="">Choose…</option>' +
      lps.filter(function (l) { return l !== b.assigned_lp; }).map(function (l) { return '<option>' + esc(l) + '</option>'; }).join('') + '</select></label><button type="button" class="cx-btn sm' + (b.assigned_lp ? '' : ' primary') + '" data-pab-assign>' + (b.assigned_lp ? 'Move' : 'Assign') + '</button></div>';
  }
  function mgmtOpts(b, lps) { return { showLp: true, editable: !!b.assigned_lp, assign: assignHtml(b, lps) }; }
  function wireCommand(host) {
    var lps = (M.data && M.data.active_lps) || P.ACTIVE_LPS;
    wireActions(host, { lp: null, rerender: rerenderCommand });
    // Management cards repaint with the LP and assignment controls.
    host.__pabCtx.cardOpts = function (b) { return mgmtOpts(b, lps); };
    Array.prototype.forEach.call(host.querySelectorAll('[data-pab-mgr]'), function (b) { b.addEventListener('click', function () { var a = app(); if (a.managerSignIn) Promise.resolve(a.managerSignIn()).then(function () { loadAll(true); }); }); });
    var sel = host.querySelector('[data-pab-lp]'); if (sel) sel.addEventListener('change', function () { M.lp = sel.value; M.view = null; rerenderCommand(); });
    Array.prototype.forEach.call(host.querySelectorAll('[data-pab-m]'), function (b) { b.addEventListener('click', function () {
      var p = b.dataset.pabM.split('|'); M.view = { lp: p[0], k: p[1] }; rerenderCommand();
      var l = document.getElementById('pab-mgmt-list'); if (l && l.scrollIntoView) l.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }); });
    var cl = host.querySelector('[data-pab-close]'); if (cl) cl.addEventListener('click', function () { M.view = null; rerenderCommand(); });
  }

  // ------------------------------------------------------------------ Weekly Data Hub upload
  function mountHub() {
    var hub = document.getElementById('ctWeeklyOpsHub');
    if (!hub || hub.querySelector('[data-pab-hub]')) return;
    var grid = hub.querySelector('.ct-v56-hubgrid') || hub;
    var card = document.createElement('div'); card.className = 'ct-v56-hubcard cx'; card.setAttribute('data-pab-card', '');
    card.innerHTML = '<div class="ct-v56-kicker">OUTREACH</div><h3>Preapproved Buyers</h3><p>Upload the updated pre-approvals spreadsheet. Assignments and buyer details update; outreach history, notes and completed actions are kept.</p>' +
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
    s.textContent = '.cx .pab-today{display:block;width:100%;text-align:left;cursor:pointer;font:inherit;color:inherit;padding:12px 16px;border-color:var(--cx-purple-line)}' +
      '.cx .pab-today:hover{box-shadow:0 6px 18px -10px rgba(110,91,216,.45)}.cx .pab-today:focus-visible{outline:2px solid var(--cx-purple);outline-offset:2px}' +
      '.cx .pab-today-head{display:flex;justify-content:space-between;gap:10px;align-items:center}.cx .pab-open{font-size:12.5px;font-weight:700;color:var(--cx-purple);white-space:nowrap}' +
      '.cx .pab-loading{color:var(--cx-sub);font-size:13px;padding:10px 14px}.cx .pab-today-foot{display:block;margin-top:8px;font-size:12px;color:var(--cx-sub)}' +
      '.cx .pab-stats{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:8px}.cx .pab-stat{display:flex;flex-direction:column;background:var(--cx-bg);border-radius:10px;padding:6px 10px;min-width:0}' +
      '.cx .pab-stat b{font-size:20px;color:var(--cx-navy);line-height:1.15}.cx .pab-stat small{font-size:11.5px;color:var(--cx-sub)}.cx .pab-stat.is-warn b{color:var(--cx-warn)}.cx .pab-stat.is-good b{color:var(--cx-good)}' +
      '.cx .pab-panel{padding:14px 16px}.cx .pab-head h3{margin:0}.cx .pab-head .cx-sub{margin:2px 0 0}' +
      '.cx .pab-tiles{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px;margin-top:10px}' +
      '.cx .pab-tile{appearance:none;font:inherit;text-align:left;border:1px solid var(--cx-line);background:#fff;border-radius:10px;padding:6px 10px;cursor:pointer;display:flex;align-items:baseline;gap:8px;color:var(--cx-navy)}' +
      '.cx .pab-tile b{font-size:20px}.cx .pab-tile span{font-size:12.5px;color:var(--cx-sub);font-weight:600}.cx .pab-tile.on{border-color:var(--cx-purple);background:var(--cx-purple-soft)}' +
      '.cx .pab-filters{display:flex;gap:6px;flex-wrap:wrap;margin:10px 0 8px}.cx .pab-filter{appearance:none;font:inherit;font-size:12.5px;font-weight:650;border:1px solid var(--cx-line);background:#fff;color:var(--cx-navy);border-radius:999px;padding:5px 12px;min-height:32px;cursor:pointer}' +
      '.cx .pab-filter.on{background:var(--cx-navy);border-color:var(--cx-navy);color:#fff}.cx .pab-filter.on .pab-bad{color:#ffd3cf}' +
      '.cx .pab-listhead{margin:4px 0 6px;font-size:13px}.cx .pab-list{display:flex;flex-direction:column;gap:6px}' +
      '.cx .pab-card{border:1px solid var(--cx-line);border-radius:10px;padding:8px 12px;background:#fff;min-width:0;font-size:13px}.cx .pab-card[aria-busy=true]{opacity:.75}' +
      '.cx .pab-r1{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center}.cx .pab-name{font-weight:700;color:var(--cx-navy);margin-right:auto}' +
      '.cx .pab-status{font-size:11.5px;font-weight:650;border-radius:999px;padding:2px 8px;background:#EEF2F8;color:var(--cx-navy-2);white-space:nowrap}' +
      '.cx .pab-status.s-overdue{background:var(--cx-bad-soft);color:var(--cx-bad)}.cx .pab-status.s-followup{background:var(--cx-warn-soft);color:var(--cx-warn)}' +
      '.cx .pab-status.s-contacted,.cx .pab-status.s-pa{background:var(--cx-good-soft);color:var(--cx-good)}.cx .pab-status.s-remaining{background:var(--cx-purple-soft);color:var(--cx-purple)}' +
      '.cx .pab-r2{display:flex;flex-wrap:wrap;gap:2px 14px;margin-top:3px;color:var(--cx-sub);overflow-wrap:anywhere}.cx .pab-r2 a{font-weight:650}.cx .pab-bad{color:var(--cx-bad)}' +
      '.cx .pab-r3{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;margin-top:6px}.cx .pab-r3 select{width:auto;min-width:190px;min-height:36px;padding:6px 10px;font-size:13px}' +
      '.cx .pab-sel{display:flex;align-items:center;gap:6px}.cx .pab-sel>span{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.04em;color:var(--cx-sub);min-width:42px}.cx .pab-status.s-agent{background:#F1F3F7;color:var(--cx-sub)}' +
      '.cx .pab-form{display:grid;grid-template-columns:1fr 160px auto auto;gap:6px 10px;align-items:end;margin-top:6px;padding:8px;background:var(--cx-bg);border-radius:8px}' +
      '.cx .pab-f span{display:block;font-size:11px;font-weight:650;color:var(--cx-sub);margin-bottom:2px}.cx .pab-form input[type=text],.cx .pab-form input[type=date]{min-height:36px;padding:6px 9px;font-size:13px}' +
      '.cx .pab-check{display:flex;align-items:center;gap:6px;font-size:12.5px;font-weight:650;color:var(--cx-navy);min-height:36px;white-space:nowrap}.cx .pab-check input{width:18px;height:18px;accent-color:var(--cx-purple)}' +
      '.cx .pab-actions{display:flex;gap:4px}.cx .pab-err{grid-column:1/-1}' +
      '.cx .pab-assign{display:flex;gap:8px;align-items:end;margin-top:6px;flex-wrap:wrap}.cx .pab-assign span{display:block;font-size:11px;font-weight:650;color:var(--cx-sub)}.cx .pab-assign select{min-width:160px;width:auto;min-height:36px}' +
      '.cx .pab-details{margin-top:4px;font-size:12.5px}.cx .pab-details summary{cursor:pointer;color:var(--cx-purple);font-weight:650;width:max-content}' +
      '.cx .pab-dl{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:4px 12px;margin:6px 0}.cx .pab-dl dt{font-size:10.5px;text-transform:uppercase;letter-spacing:.04em;color:var(--cx-sub);font-weight:700}.cx .pab-dl dd{margin:1px 0 0;overflow-wrap:anywhere}' +
      '.cx .pab-comments{white-space:pre-wrap;background:var(--cx-bg);border-radius:8px;padding:6px 9px;overflow-wrap:anywhere;margin-top:4px}' +
      '.cx .pab-hist{margin-top:6px}.cx .pab-hist ol{margin:4px 0 0 18px;padding:0}.cx .pab-hist li{margin:3px 0}.cx .pab-note{color:var(--cx-sub);white-space:pre-wrap}' +
      '@media(max-width:700px){.cx .pab-sel{flex:1 1 100%}.cx .pab-form{grid-template-columns:1fr 1fr}.cx .pab-f-notes{grid-column:1/-1}.cx .pab-actions{grid-column:1/-1}.cx .pab-actions .cx-btn{flex:1}.cx .pab-r3 select{flex:1;min-width:0}.cx .pab-tile{flex-direction:column;gap:0}}';
    document.head.appendChild(s);
  }
  function boot() {
    css(); mountHub();
    var hubView = document.getElementById('view-data-hub');
    if (hubView) new MutationObserver(mountHub).observe(hubView, { childList: true, subtree: true });
    new MutationObserver(function () { if (document.getElementById('ctWeeklyOpsHub') && !document.querySelector('[data-pab-hub]')) mountHub(); }).observe(document.body, { childList: true });
  }
  // True while an LP has an outcome form open or is typing in a card: the tracker skips its background refresh then.
  function editing() {
    var a = document.activeElement;
    return Object.keys(drafts).some(function (k) { return drafts[k] && drafts[k].open; }) || Object.keys(saving).length > 0 || !!(a && a.closest && a.closest('.pab-card'));
  }
  window.CorePAB = { editing: editing, todayCard: todayCard, panelHtml: panelHtml, wireToday: wireToday, commandBody: commandBody, wireCommand: wireCommand, mountHub: mountHub, reload: function (lp) { return lp ? load(lp, true) : loadAll(true); }, _cache: cache, _mgmt: M, _drafts: drafts };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
