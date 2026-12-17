/* Preapproved Buyers: shared rules (browser + Node tests). Mirrors supabase/migrations/20261217200000_core_preapproved_buyers.sql. */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.PreapprovedLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var ACTIVE_LPS = ['Gavin', 'Karen', 'Osgood', 'Said', 'Isaak'];  // Jordan departed Dec 2026: never an assignment option
  // Call outcomes an LP can record. "Not contacted" is the default status, not an outcome.
  var OUTCOMES = [
    ['spoke', 'Spoke with buyer'], ['voicemail', 'Left voicemail'], ['no_answer', 'No answer'], ['text_email', 'Text/email sent'],
    ['not_looking', 'No longer looking'], ['other_lender', 'Working with another lender']
  ];
  // Call outcomes with the buyer's agent (realtor), recorded separately from the buyer's.
  var AGENT_OUTCOMES = [['spoke', 'Spoke with agent'], ['voicemail', 'Left voicemail'], ['no_answer', 'No answer'], ['text_email', 'Text/email sent']];
  var ATTEMPTED = ['voicemail', 'no_answer', 'text_email'], RESOLVING = ['not_looking', 'other_lender'];
  function outcomeLabel(k) { for (var i = 0; i < OUTCOMES.length; i++) if (OUTCOMES[i][0] === k) return OUTCOMES[i][1]; return 'Not contacted'; }
  function agentOutcomeLabel(k) { for (var i = 0; i < AGENT_OUTCOMES.length; i++) if (AGENT_OUTCOMES[i][0] === k) return AGENT_OUTCOMES[i][1]; return 'Not contacted'; }

  // Same as public.core_pab_key: "Sample,  Ava " -> "sample, ava".
  function key(name) {
    var s = String(name == null ? '' : name).replace(/\s*,\s*/g, ', ').replace(/\s+/g, ' ').toLowerCase();
    s = s.replace(/^[ ,]+|[ ,]+$/g, '');
    return s || null;
  }
  // Same as public.core_lp_short.
  function lpShort(name) {
    var n = String(name == null ? '' : name).replace(/\s+/g, ' ').trim().toLowerCase();
    if (n.indexOf(',') >= 0) n = (n.split(',')[1] || '').trim() + ' ' + n.split(',')[0].trim();
    return ({ 'gavin': 'Gavin', 'gavin dill': 'Gavin', 'karen': 'Karen', 'karen de la riva': 'Karen', 'osgood': 'Osgood', 'osgood mcmahon': 'Osgood',
      'jordan': 'Jordan', 'jordan johnston': 'Jordan', 'said': 'Said', 'said saleh': 'Said', 'isaak': 'Isaak', 'isaak caldwell': 'Isaak' })[n] || null;
  }

  // Spreadsheet headers → fields. Buyer agent columns and borrower contact columns are kept apart.
  var HEADERS = [
    [/^borrower name$/, 'borrower_name'], [/^borrower.*phone/, 'borrower_phone'], [/^loan number$/, 'loan_number'],
    [/^date file started$/, 'file_started'], [/^prequalified client/, 'prequal_at'], [/^loan type$/, 'loan_type'], [/^loan amount$/, 'loan_amount'],
    [/^loan purpose$/, 'loan_purpose'], [/^credit score/, 'credit_score'], [/^last finished milestone$/, 'last_milestone'],
    [/^milestone comments/, 'milestone_comments'], [/^pre-?approval follow up$/, 'preapproval_followup'], [/^lead gen source$/, 'lead_source'],
    [/^referral source name$/, 'referral_source'], [/^buyers? agent contact name$/, 'agent_name'], [/^buyers? agent phone$/, 'agent_phone'],
    [/^buyers? agent email$/, 'agent_email'], [/loan partner 1$/, 'source_lp1'], [/loan partner 2$/, 'source_lp2'],
    [/^reassigned to$/, 'reassigned_to'], [/^new pre-?app(roval)? sent$/, 'source_new_preapp'], [/^talked to client$/, 'source_talked']
  ];
  function blank(v) { return v === null || v === undefined || String(v).trim() === ''; }
  function iso(v) {
    if (blank(v)) return null;
    if (v instanceof Date && !isNaN(v)) return v.getFullYear() + '-' + String(v.getMonth() + 1).padStart(2, '0') + '-' + String(v.getDate()).padStart(2, '0');
    if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 864e5).toISOString().slice(0, 10);
    var s = String(v).trim(), m = s.match(/^(\d{4})-(\d{2})-(\d{2})/); if (m) return m[0];
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/); if (m) return m[3] + '-' + m[1].padStart(2, '0') + '-' + m[2].padStart(2, '0');
    return null;
  }
  function excelText(v) {
    if (typeof v === 'number' && v > 20000 && v < 80000) { var d = new Date(Date.UTC(1899, 11, 30) + v * 864e5); return d.toISOString().replace('T', ' ').slice(0, 16); }
    return v instanceof Date ? v.toISOString().slice(0, 16).replace('T', ' ') : String(v).trim();
  }
  function num(v) { if (blank(v)) return null; var n = Number(String(v).replace(/[$,\s]/g, '')); return isFinite(n) ? n : null; }
  function cell(field, v) {
    if (blank(v)) return null;
    if (field === 'file_started') return iso(v);
    if (field === 'loan_amount' || field === 'credit_score') return num(v);
    if (field === 'prequal_at') return excelText(v);
    return String(v).trim();
  }

  /* sheets: [{name, rows: array of arrays}] -> {rows (per spreadsheet row, for the server), buyers (merged), stats} */
  function parseWorkbook(sheets) {
    var out = [], used = [];
    (sheets || []).forEach(function (sh) {
      var rows = sh.rows || [], hi = -1;
      for (var i = 0; i < Math.min(rows.length, 15); i++) {
        if ((rows[i] || []).some(function (c) { return /^borrower name$/i.test(String(c == null ? '' : c).trim()); })) { hi = i; break; }
      }
      if (hi < 0) return;
      var map = {};
      rows[hi].forEach(function (h, idx) {
        var t = String(h == null ? '' : h).trim().toLowerCase();
        for (var j = 0; j < HEADERS.length; j++) if (HEADERS[j][0].test(t) && map[HEADERS[j][1]] === undefined) { map[HEADERS[j][1]] = idx; break; }
      });
      var hasAssign = map.reassigned_to !== undefined, n = 0;
      for (var r = hi + 1; r < rows.length; r++) {
        var row = rows[r] || [], o = { sheet: sh.name, has_assign_col: hasAssign };
        Object.keys(map).forEach(function (f) { var v = cell(f, row[map[f]]); if (v !== null) o[f] = v; });
        if (!key(o.borrower_name)) continue;
        out.push(o); n++;
      }
      used.push({ name: sh.name, rows: n, assignments: hasAssign });
    });
    if (!out.length) return { error: 'No sheet with a "Borrower Name" column and buyer rows was found' };
    // Preview merge, same rules as the server: same buyer twice in one sheet = duplicate; other sheets fill blanks.
    var seen = {}, merged = {}, order = [], dups = [];
    out.forEach(function (o) {
      var k = key(o.borrower_name), sk = o.sheet + '|' + k;
      if (seen[sk]) { dups.push(o.borrower_name + ' (' + o.sheet + ')'); return; }
      seen[sk] = 1;
      if (!merged[k]) { merged[k] = { buyer_key: k, borrower_name: String(o.borrower_name).trim(), has_assign_col: false }; order.push(k); }
      var m = merged[k];
      Object.keys(o).forEach(function (f) { if (f !== 'sheet' && f !== 'has_assign_col' && blank(m[f]) && !blank(o[f])) m[f] = o[f]; });
      if (o.has_assign_col) m.has_assign_col = true;
    });
    var buyers = order.map(function (k) { var b = merged[k]; var a = assignment(b); b.target = a.lp; b.issue = a.issue; return b; });
    var byLp = {}, unresolved = [];
    buyers.forEach(function (b) { if (b.target) byLp[b.target] = (byLp[b.target] || 0) + 1; else unresolved.push(b); });
    return { rows: out, buyers: buyers, sheets: used, duplicates: dups, byLp: byLp, unresolved: unresolved };
  }
  function assignment(b) {
    var raw = blank(b.reassigned_to) ? null : String(b.reassigned_to).trim(), lp = lpShort(raw);
    if (lp && ACTIVE_LPS.indexOf(lp) >= 0) return { lp: lp, issue: null };
    var issue = !b.has_assign_col ? 'Not on the assignment list (REASSIGNED TO)' : !raw ? 'No LP in REASSIGNED TO'
      : lp === 'Jordan' ? 'Reassigned to Jordan, who has departed' : 'Unknown LP "' + raw + '" in REASSIGNED TO';
    var lp2 = lpShort(b.source_lp2);
    if (lp2 && ACTIVE_LPS.indexOf(lp2) >= 0) issue += ' · Loan Partner 2 on file: ' + lp2;
    return { lp: null, issue: issue };
  }

  // Outreach state of one buyer. The only place these rules live (public.core_pab_summary mirrors them).
  //   completed = at least one outreach attempt to the buyer or the agent (not necessarily a conversation); remaining = none yet
  //   contacted = spoke with the buyer; agentContacted = spoke with the agent; resolved = no longer looking / other lender
  //   followUp  = not resolved and (attempted without speaking to the buyer, or a follow-up date is set)
  //   overdue   = follow-up date before today
  function state(b, todayIso) {
    var attempted = Number(b.attempts || 0) + Number(b.agent_attempts || 0) > 0, resolved = !!b.closed, spoke = !!b.ever_spoke;
    var followUp = !resolved && ((attempted && !spoke) || !!b.follow_up_date);
    return { attempted: attempted, remaining: !attempted, contacted: spoke, agentContacted: !!b.agent_ever_spoke, resolved: resolved, followUp: followUp,
      overdue: followUp && !!b.follow_up_date && !!todayIso && b.follow_up_date < todayIso, preapproval: !!b.new_preapproval_sent };
  }
  // Short status for a buyer card ({key, text, date}).
  function statusOf(b, todayIso) {
    var s = state(b, todayIso);
    if (s.resolved) return { key: 'resolved', text: 'Outreach resolved · ' + outcomeLabel(b.last_outcome) };
    if (s.overdue) return { key: 'overdue', text: 'Follow-up overdue', date: b.follow_up_date };
    if (s.followUp && b.follow_up_date) return { key: 'followup', text: 'Follow-up', date: b.follow_up_date };
    if (s.followUp) return { key: 'followup', text: 'Follow-up needed · ' + (b.last_outcome ? outcomeLabel(b.last_outcome) : 'buyer not reached yet') };
    if (s.contacted) return { key: 'contacted', text: 'Spoke with buyer' };
    return { key: 'remaining', text: 'Not contacted' };
  }
  // Agent part of the status, or null when nobody called the agent yet.
  function agentStatusOf(b) { return b.agent_last_outcome ? 'Agent: ' + agentOutcomeLabel(b.agent_last_outcome) : null; }
  function buckets(list, todayIso) {
    var B = { all: [], remaining: [], completed: [], contacted: [], agentContacted: [], followup: [], overdue: [], resolved: [], preapproval: [], attempts: 0 };
    (list || []).forEach(function (b) {
      var s = state(b, todayIso); B.all.push(b); B.attempts += Number(b.attempts || 0) + Number(b.agent_attempts || 0);
      if (s.agentContacted) B.agentContacted.push(b);
      if (s.remaining) B.remaining.push(b); else B.completed.push(b);
      if (s.contacted) B.contacted.push(b); if (s.followUp) B.followup.push(b); if (s.overdue) B.overdue.push(b);
      if (s.resolved) B.resolved.push(b); if (s.preapproval) B.preapproval.push(b);
    });
    return B;
  }
  // Worklist order: overdue follow-ups, follow-ups by date, not yet contacted, contacted, resolved.
  function sortForWork(list, todayIso) {
    function rank(b) {
      var s = state(b, todayIso);
      if (s.overdue) return '0' + b.follow_up_date;
      if (s.followUp) return '1' + (b.follow_up_date || '9999');
      if (s.remaining) return '2';
      if (!s.resolved) return '3';
      return '4';
    }
    return list.slice().sort(function (a, b) { return rank(a).localeCompare(rank(b)) || String(a.borrower_name).localeCompare(String(b.borrower_name)); });
  }
  return { ACTIVE_LPS: ACTIVE_LPS, OUTCOMES: OUTCOMES, AGENT_OUTCOMES: AGENT_OUTCOMES, agentOutcomeLabel: agentOutcomeLabel, agentStatusOf: agentStatusOf, ATTEMPTED: ATTEMPTED, RESOLVING: RESOLVING, outcomeLabel: outcomeLabel, statusOf: statusOf, key: key, lpShort: lpShort,
    parseWorkbook: parseWorkbook, assignment: assignment, state: state, buckets: buckets, sortForWork: sortForWork, iso: iso };
});
