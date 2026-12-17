/* CORE Team LP Tracker - execution logic (pure functions, no DOM, no network).
 * Shared by the browser module (core/core-app.js) and the Node test suite
 * (scripts/test-core-logic.cjs). Completion rules mirror the database
 * function public.core_task_completion_errors so the UI and the server agree.
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CoreLogic = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var LPS = ['Gavin', 'Karen', 'Osgood', 'Jordan', 'Said', 'Isaak'];
  // Departed LPs stay in LPS so historical loans and tasks keep their attribution; they leave every active screen.
  var DEPARTED_LPS = ['Jordan'];
  var ACTIVE_LPS = LPS.filter(function (lp) { return DEPARTED_LPS.indexOf(lp) < 0; });
  var LP2S = ['Gavin', 'Karen', 'Osgood', 'Jordan', 'Said'];
  var TZ = 'America/New_York';

  // ---------------------------------------------------------------- dates
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isoFromParts(y, m, d) { return y + '-' + pad(m) + '-' + pad(d); }
  function todayIso(now) {
    var d = now || new Date();
    try {
      var parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d);
      var o = {}; parts.forEach(function (p) { o[p.type] = p.value; });
      return o.year + '-' + o.month + '-' + o.day;
    } catch (e) { return isoFromParts(d.getFullYear(), d.getMonth() + 1, d.getDate()); }
  }
  function isoOfInstant(ts) {
    if (!ts) return null;
    var d = ts instanceof Date ? ts : new Date(ts);
    if (isNaN(d)) return null;
    return todayIso(d);
  }
  function parseIso(iso) { var p = String(iso).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function addDays(iso, n) {
    var t = new Date(parseIso(iso) + n * 86400000);
    return isoFromParts(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }
  function daysBetween(a, b) { return Math.round((parseIso(b) - parseIso(a)) / 86400000); }
  function dow(iso) { return new Date(parseIso(iso)).getUTCDay(); } // 0=Sun
  function tuesdayOf(iso) { var d = dow(iso); var monday = addDays(iso, d === 0 ? -6 : 1 - d); return addDays(monday, 1); }
  /** Accepts Date, Excel serial number, ISO text, "M/D/YYYY", "YYYY-MM-DD hh:mm:ss". Returns ISO date or null. */
  function toIsoDate(v) {
    if (v === null || v === undefined) return null;
    if (v instanceof Date) return isNaN(v) ? null : isoFromParts(v.getFullYear(), v.getMonth() + 1, v.getDate());
    if (typeof v === 'number' && isFinite(v)) {
      if (v < 20000 || v > 80000) return null; // not a plausible Excel date serial
      var t = new Date(Date.UTC(1899, 11, 30) + Math.round(v) * 86400000);
      return isoFromParts(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
    }
    var s = String(v).trim();
    if (!s) return null;
    var m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (m) return validYmd(+m[1], +m[2], +m[3]);
    m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (m) { var y = +m[3]; if (y < 100) y += 2000; return validYmd(y, +m[1], +m[2]); }
    return null;
  }
  function validYmd(y, mo, d) {
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    var t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCMonth() !== mo - 1) return null;
    return isoFromParts(y, mo, d);
  }
  function toIsoTimestamp(v) {
    if (v === null || v === undefined || v === '') return null;
    if (v instanceof Date) return isNaN(v) ? null : v.toISOString();
    var s = String(v).trim(); if (!s) return null;
    var m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?/);
    if (m) return m[1] + '-' + m[2] + '-' + m[3] + 'T' + m[4] + ':' + m[5] + ':' + (m[6] || '00');
    var d = toIsoDate(s); return d ? d + 'T00:00:00' : null;
  }
  function postCloseDue(closedIso) {
    if (!closedIso) return null;
    return { pc30: addDays(closedIso, 30), pc60: addDays(closedIso, 60), pc90: addDays(closedIso, 90) };
  }
  function quarterOf(iso) { var m = +String(iso).slice(5, 7); return Math.floor((m - 1) / 3) + 1; }
  function quarterRange(year, q) {
    var startM = (q - 1) * 3 + 1, endM = startM + 2;
    var end = addDays(isoFromParts(endM === 12 ? year + 1 : year, endM === 12 ? 1 : endM + 1, 1), -1);
    return { start: isoFromParts(year, startM, 1), end: end };
  }
  function monthRange(iso) {
    var y = +iso.slice(0, 4), m = +iso.slice(5, 7);
    return { start: isoFromParts(y, m, 1), end: addDays(isoFromParts(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1, 1), -1) };
  }

  // ---------------------------------------------------------------- names
  function clean(v) {
    if (v === null || v === undefined) return '';
    return String(v).replace(/\s+/g, ' ').trim();
  }
  function lpShort(name) {
    var n = clean(name).toLowerCase();
    if (!n) return null;
    if (n.indexOf(',') > 0) { var parts = n.split(','); n = clean(parts[1]) + ' ' + clean(parts[0]); }
    // Exact, normalized roster aliases only. A shared first or last name is not ownership.
    var roster = {
      'gavin': 'Gavin', 'gavin dill': 'Gavin',
      'karen': 'Karen', 'karen de la riva': 'Karen',
      'osgood': 'Osgood', 'osgood mcmahon': 'Osgood',
      'jordan': 'Jordan', 'jordan johnston': 'Jordan',
      'said': 'Said', 'said saleh': 'Said',
      'isaak': 'Isaak', 'isaak caldwell': 'Isaak'
    };
    return Object.prototype.hasOwnProperty.call(roster, n) ? roster[n] : null;
  }
  // The Funded Units report's "Buyers Agent Name" often holds the brokerage, not the person.
  function isBrokerageName(name) {
    return /\b(realty|real estate|realtors?|properties|property group|brokerage|llc|inc|group|homes|keller williams|coldwell|re\/?max|century 21|exp realty|howard hanna|sotheby|berkshire|compass|e-merge)\b/i.test(clean(name));
  }
  function hasBuyerAgent(name) {
    var n = clean(name).toLowerCase();
    return !!n && !/^(none none|none|n\/?a|na|jane doe|john doe|-|fsbo|fsbo fsbo|for sale by owner)$/.test(n);
  }
  function normKey(s) { return clean(s).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }

  // ---------------------------------------------------------------- imports
  function headerIndex(headers, patterns) {
    var hs = headers.map(function (h) { return clean(h).toLowerCase(); });
    for (var i = 0; i < patterns.length; i++) {
      for (var j = 0; j < hs.length; j++) if (patterns[i].test(hs[j])) return j;
    }
    return -1;
  }
  var PIPELINE_COLS = {
    lp2: [/loan partner 2/],
    loan_number: [/^loan number$/, /loan ?#|loan num/],
    borrower_name: [/^borrower name$/, /borrower/],
    est_closing_date: [/^est closing date$/, /est.*clos/],
    last_milestone: [/^last finished milestone$/],
    milestone_date: [/^last finished milestone date$/],
    loan_purpose: [/^loan purpose$/],
    loan_type: [/^loan type$/],
    loan_program: [/^loan program$/],
    loan_amount: [/^loan amount$/],
    buyer_agent_name: [/^buyers? agent contact name$/, /^buyers? agent name$/],
    buyer_agent_phone: [/^buyers? agent phone$/],
    buyer_agent_email: [/^buyers? agent email$/],
    referral_source_name: [/^referral source name$/],
    loan_processor: [/^loan processor$/],
    cd_issued_date: [/closing disclosure.*issued/]
  };
  var FUNDED_COLS = {
    loan_number: [/^loan number$/],
    lp2: [/^loan team member name\s*-\s*loan partner 2$/, /^loan partner 2$/, /^lp2$/],
    borrower_name: [/^borrower name$/],
    last_milestone: [/^last finished milestone$/],
    loan_officer: [/^loan officer$/],
    property_address: [/^subject property address$/],
    property_city: [/^subject property city$/],
    property_state: [/^subject property state$/],
    est_closing_date: [/^est closing date$/],
    loan_type: [/^loan type$/],
    buyer_agent_name: [/^buyers? agent contact name$/, /^buyers? agent name$/],
    closed_date: [/^closed date$/, /^funded date$/, /^funding date$/, /^closing date$/],
    loan_processor: [/^loan processor$/],
    referral_source_name: [/^referral source name$/]
  };
  function findHeaderRow(rows, required) {
    for (var i = 0; i < Math.min(rows.length, 15); i++) {
      var r = rows[i] || [];
      var ok = required.every(function (pats) { return headerIndex(r, pats) >= 0; });
      if (ok) return i;
    }
    return -1;
  }
  function mapRows(rows, cols, required) {
    var hr = findHeaderRow(rows, required.map(function (k) { return cols[k]; }));
    if (hr < 0) return { error: 'Required columns not found: ' + required.join(', '), rows: [] };
    var headers = rows[hr], idx = {};
    Object.keys(cols).forEach(function (k) { idx[k] = headerIndex(headers, cols[k]); });
    var out = [];
    for (var i = hr + 1; i < rows.length; i++) {
      var r = rows[i] || [];
      if (!r.some(function (c) { return clean(c) !== ''; })) continue;
      var o = {};
      Object.keys(idx).forEach(function (k) { o[k] = idx[k] >= 0 ? r[idx[k]] : null; });
      out.push(o);
    }
    return { headerRow: hr, columns: idx, rows: out };
  }
  function normalizeLoanNumber(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'number') return String(Math.round(v));
    return clean(v).replace(/\.0+$/, '');
  }
  function parsePipeline(rows) {
    var m = mapRows(rows, PIPELINE_COLS, ['lp2', 'loan_number', 'borrower_name']);
    if (m.error) return { error: m.error, rows: [], issues: [] };
    var issues = [], seen = {};
    var out = m.rows.map(function (r) {
      var o = {
        loan_number: normalizeLoanNumber(r.loan_number),
        borrower_name: clean(r.borrower_name),
        lp2: clean(r.lp2),
        lp_short: lpShort(r.lp2),
        est_closing_date: toIsoDate(r.est_closing_date),
        last_milestone: clean(r.last_milestone),
        milestone_date: toIsoTimestamp(r.milestone_date),
        loan_purpose: clean(r.loan_purpose),
        loan_type: clean(r.loan_type),
        loan_program: clean(r.loan_program),
        loan_amount: r.loan_amount === null || clean(r.loan_amount) === '' ? null : Number(String(r.loan_amount).replace(/[$,]/g, '')) || null,
        buyer_agent_name: hasBuyerAgent(r.buyer_agent_name) ? clean(r.buyer_agent_name) : '',
        buyer_agent_phone: /^0+[-0]*$/.test(clean(r.buyer_agent_phone)) ? '' : clean(r.buyer_agent_phone),
        buyer_agent_email: /^(none|na|n\/a)@/i.test(clean(r.buyer_agent_email)) || /^n\/?a$/i.test(clean(r.buyer_agent_email)) ? '' : clean(r.buyer_agent_email),
        referral_source_name: clean(r.referral_source_name),
        loan_processor: clean(r.loan_processor),
        cd_issued_date: toIsoDate(r.cd_issued_date)
      };
      if (!/^[0-9A-Za-z-]{4,30}$/.test(o.loan_number)) issues.push({ type: 'missing_loan_number', borrower: o.borrower_name });
      else if (seen[o.loan_number]) issues.push({ type: 'duplicate', loan_number: o.loan_number });
      if (o.loan_number) seen[o.loan_number] = true;
      if (!o.lp_short) issues.push({ type: 'unassigned', loan_number: o.loan_number, lp2: o.lp2 });
      return o;
    });
    return { rows: out, issues: issues, uniqueLoans: Object.keys(seen).length };
  }
  /*
   * "30-60-90 DAY CALLS" report: section rows "PAST 30 DAYS" / "PAST 60 DAYS" / "PAST 90 DAYS", a header row
   * with "Loan Number", and call rows. Without section rows, the bucket comes from days since closing
   * (asOf). Works for .xlsx and .csv (rows as arrays). Same call in several sheets/rows counts once.
   */
  function parsePostclose(rows, asOf) {
    var hdr = null, bucket = null, out = [], issues = [], seen = {}, byBucket = { 30: 0, 60: 0, 90: 0 }, byLp = {};
    var col = function (re) { for (var i = 0; hdr && i < hdr.length; i++) if (re.test(hdr[i])) return i; return -1; };
    var idx = {};
    (rows || []).forEach(function (r) {
      if (!Array.isArray(r)) return;
      var cells = r.map(function (c) { return clean(c); });
      var first = cells[0] || '', rest = cells.slice(1).filter(Boolean).length;
      var sec = /^past\s*(30|60|90)\s*days?$/i.exec(first);
      if (sec && !rest) { bucket = +sec[1]; return; }
      if (cells.some(function (c) { return /^loan number$/i.test(c); })) {
        hdr = cells; idx = { loan: col(/^loan number$/i), lp: col(/loan (team member|partner)/i), borrower: col(/^borrower name$/i), close: col(/closing date|closed date/i) };
        return;
      }
      if (!hdr || idx.loan < 0) return;
      var loan = normalizeLoanNumber(r[idx.loan]);
      if (!loan || /^none$/i.test(loan)) return;
      var close = idx.close >= 0 ? toIsoDate(r[idx.close]) : null, b = bucket;
      if (!b && close && asOf) { var days = (Date.parse(asOf) - Date.parse(close)) / 86400000; b = days <= 30 ? 30 : days <= 60 ? 60 : days <= 90 ? 90 : null; }
      var o = { loan_number: loan, bucket: b, lp_name: idx.lp >= 0 ? clean(r[idx.lp]) : '', borrower_name: idx.borrower >= 0 ? clean(r[idx.borrower]) : '', closing: close };
      o.lp_short = lpShort(o.lp_name);
      if (!/^[0-9A-Za-z-]{4,30}$/.test(loan)) { issues.push({ type: 'bad_loan_number', loan_number: loan }); return; }
      if (!b) { issues.push({ type: 'no_30_60_90_section', loan_number: loan }); return; }
      var key = 'PC' + b + ':' + loan;
      if (seen[key]) return;
      seen[key] = true; out.push(o); byBucket[b]++;
      var lk = o.lp_short || o.lp_name || 'Unassigned'; byLp[lk] = (byLp[lk] || 0) + 1;
    });
    if (!hdr || idx.loan < 0) return { error: 'No "Loan Number" column found', rows: [], issues: [] };
    if (!out.length) return { error: 'No 30, 60 or 90-day call rows found', rows: [], issues: issues };
    return { rows: out, issues: issues, uniqueCalls: out.length, byBucket: byBucket, byLp: byLp };
  }
  /*
   * Biweekly call campaigns. The current campaign is the latest call block that has an imported report;
   * its calls are tasks planned for that block plus incomplete calls carried forward from earlier blocks.
   */
  var POSTCLOSE_TYPES = ['pc30', 'pc60', 'pc90'];
  function campaignCalls(tasks, blockDate) {
    return (tasks || []).filter(function (t) {
      if (POSTCLOSE_TYPES.indexOf(t.task_type) < 0 || t.status === 'cancelled' || !blockDate) return false;
      if (t.plan_week === blockDate) return true;
      // Carried forward: unfinished calls from an earlier block, or calls already due under the old rolling workflow.
      if ((t.status === 'open' || t.status === 'attempted' || t.status === 'needs_review') && !!t.plan_week && t.plan_week < blockDate) return true;
      return (t.status === 'open' || t.status === 'attempted') && !t.plan_week && !!t.due_date && t.due_date <= blockDate;
    });
  }
  function campaignStats(calls, blockDate) {
    var done = calls.filter(function (t) { return t.status === 'completed' || t.status === 'exception'; });
    var left = calls.filter(function (t) { return t.status === 'open' || t.status === 'attempted' || t.status === 'needs_review'; });
    return { all: calls, done: done, left: left, carried: calls.filter(function (t) { return t.plan_week !== blockDate; }),
      byType: { pc30: calls.filter(function (t) { return t.task_type === 'pc30'; }), pc60: calls.filter(function (t) { return t.task_type === 'pc60'; }), pc90: calls.filter(function (t) { return t.task_type === 'pc90'; }) },
      pct: calls.length ? Math.round(100 * done.length / calls.length) : null };
  }

  function parseFunded(rows) {
    var m = mapRows(rows, FUNDED_COLS, ['loan_number', 'borrower_name', 'last_milestone', 'closed_date']);
    if (m.error) return { error: m.error, rows: [], issues: [] };
    var issues = [], seen = {}, milestones = {};
    var out = m.rows.map(function (r) {
      var o = {
        loan_number: normalizeLoanNumber(r.loan_number),
        lp2: clean(r.lp2),
        borrower_name: clean(r.borrower_name),
        last_milestone: clean(r.last_milestone),
        closed_date: toIsoDate(r.closed_date),
        est_closing_date: toIsoDate(r.est_closing_date),
        loan_type: clean(r.loan_type),
        buyer_agent_name: clean(r.buyer_agent_name),
        referral_source_name: clean(r.referral_source_name),
        loan_officer: clean(r.loan_officer),
        loan_processor: clean(r.loan_processor),
        property_address: clean(r.property_address),
        property_city: clean(r.property_city),
        property_state: clean(r.property_state)
      };
      milestones[o.last_milestone || '(blank)'] = (milestones[o.last_milestone || '(blank)'] || 0) + 1;
      if (!/^[0-9A-Za-z-]{4,30}$/.test(o.loan_number)) issues.push({ type: 'missing_loan_number', borrower: o.borrower_name });
      else if (seen[o.loan_number]) issues.push({ type: 'duplicate', loan_number: o.loan_number });
      if (!o.closed_date) issues.push({ type: 'missing_closed_date', loan_number: o.loan_number });
      if (o.last_milestone.toLowerCase() !== 'funding') issues.push({ type: 'funding_exception', loan_number: o.loan_number, milestone: o.last_milestone });
      if (o.loan_number) seen[o.loan_number] = true;
      return o;
    });
    return { rows: out, issues: issues, uniqueLoans: Object.keys(seen).length, milestones: milestones };
  }

  // ---------------------------------------------------------------- scripts (Daniel / Ascend field script resource)
  var REFERRAL_7_DAYS = 'By the way, did you happen to run across anyone talking about refinancing or purchasing a home in the past 7 days?';
  var REFERRAL_12_MONTHS = 'By the way, did you happen to run across anyone talking about refinancing or purchasing a home in the next 12 months?';
  var TASK_TYPES = {
    tuesday: { label: 'Tuesday Update', group: 'tuesday', referral: 'CCR' },
    pc30: { label: '30-Day Call', group: 'post_closing', referral: 'PCR' },
    pc60: { label: '60-Day Call', group: 'post_closing', referral: 'PCR' },
    pc90: { label: '90-Day Call', group: 'post_closing', referral: 'PCR' },
    contract: { label: 'New Contract Call', group: 'journey', referral: 'CCR' },
    preclose: { label: 'Pre-Closing Review', group: 'journey', referral: 'CCR' }
  };
  var CHECKS = {
    tuesday: [
      ['update', 'Discussed the current loan status (meaningful update; on track for the closing date)'],
      ['requirements_timeline', 'Addressed questions, concerns, outstanding items and the closing timeline'],
      ['asked_assistance', '"Is there anything else I can help you with?"'],
      ['referral_ask', '"' + REFERRAL_7_DAYS + '"'],
      ['offered_again', '"Are you sure there is nothing else I can do for you?"']
    ],
    pc30: [
      ['settling', '"How is the house? Are you settling in?"'],
      ['first_statement', '"Have you received your first mortgage statement?"'],
      ['payment_servicing', '"Do you know what you need to do to make your first payment?" (payment and servicing information understood)'],
      ['questions_assistance', '"Do you have any questions about your mortgage?" / "Is there anything else I can do for you right now?"'],
      ['referral_ask', '"' + REFERRAL_12_MONTHS + '"'],
      ['offered_again', '"Are you sure there is nothing else I can do for you?"']
    ],
    pc60: [
      ['settling', '"How is the house? Are you settling in?"'],
      ['servicing_transfer', 'Confirmed any servicing transfer or payment concerns'],
      ['mortgage_questions', '"Any questions about your mortgage loan?"'],
      ['rate_drop_pledge', 'Reviewed the Five-Year Rate Drop Pledge using company-approved language'],
      ['referral_ask', '"' + REFERRAL_12_MONTHS + '"'],
      ['offered_again', '"Are you sure there is nothing else I can do for you?"']
    ],
    pc90: [
      ['homeowner_experience', '"How is the house?" (overall homeowner experience)'],
      ['homeowner_needs', 'Any additional homeowner or financing needs'],
      ['questions_concerns', '"Any questions about your mortgage?" (outstanding questions or concerns)'],
      ['future_assistance', '"Is there anything else I can help you with?" (future opportunities to help)'],
      ['referral_ask', '"Did you happen to run across anyone talking about refinancing or purchasing a home in the next 12 months?"'],
      ['offered_again', '"Are you sure there is nothing else I can do for you?"']
    ],
    contract: [
      ['promise_communication', 'Promise 1: Communication will be proactive (real-time text/email updates and a personal call every week)'],
      ['promise_no_surprises', 'Promise 2: No surprises. The terms reviewed will be the same or better at closing'],
      ['promise_on_time', 'Promise 3: Close on time (confirmed the contract closing date)'],
      ['request_text_realtor', 'Request 1: "Please send [Realtor] a quick text and let them know we are taking great care of you"'],
      ['request_no_secret', 'Request 2: "If you hear of anyone buying or refinancing, please don\'t keep me a secret"'],
      ['sales_anchor', 'Sales anchor: "A great time to refer a friend, family member or colleague is during our weekly update calls"']
    ],
    preclose: [
      ['closing_figures', 'Reviewed the actual Closing Disclosure: cash to close and payment versus what was expected'],
      ['promises_confirmed', '"I promised you I was going to close on time, communicate proactively, and make sure there would be no surprises. Did I meet those expectations?"'],
      ['concerns_addressed', 'Addressed any outstanding concerns'],
      ['future_referral_ask', '"Can I count on you to refer one client to me over the next 12 months?"'],
      ['postclose_expectations', 'Set expectations for the 30-, 60- and 90-day calls']
    ]
  };
  var SCRIPT_NOTES = {
    tuesday: 'Call the buyer first: deliver the loan-status, timing and open-item update, ask how the experience is going, resolve or escalate concerns, ask for a named introduction, and offer help. Call the buyer agent second; include the Go-To topic and flag material changes sooner.',
    pc30: 'Check how move-in is going, confirm the first payment and servicing are clear, answer questions, then ask about referrals.',
    pc60: 'Help with a homeowner need, check servicing, ask who may buy in the next 12 months, and offer the Five-Year Rate Drop Pledge only in approved language.',
    pc90: 'Check the homeowner’s overall experience and new needs, answer questions, then ask about future referrals.',
    contract: 'Set expectations for Tuesday communication, on-time closing and no surprises. Confirm the closing date and ask the buyer to think of one person considering a purchase within 12 months.',
    preclose: 'Review Closing Disclosure numbers with the loan officer, confirm the buyer’s experience and address concerns. Explain the 30-, 60-, and 90-day service calls and invite a future introduction.'
  };
  var REFERRAL_RESPONSES = [
    ['asked_no_referral', 'Asked: no referral'],
    ['potential_opportunity', 'Potential referral opportunity'],
    ['named_introduction', 'Named introduction received'],
    ['own_financing', "Client's own financing opportunity"]
  ];
  var BORROWER_OUTCOMES = [
    ['conversation', 'Spoke with borrower (live conversation)'],
    ['voicemail', 'Left voicemail (attempt)'],
    ['text_sent', 'Sent text (attempt)'],
    ['email_sent', 'Sent email (attempt)'],
    ['no_answer', 'No answer (attempt)'],
    ['wrong_number', 'Wrong or disconnected number (attempt)']
  ];
  var AGENT_OUTCOMES = [
    ['spoke', 'Talked with the agent'],
    ['update_sent', 'Sent the agent the update (text or email)'],
    ['attempted', 'Couldn\'t reach the agent yet'],
    ['no_buyer_agent', 'No buyer agent on this loan']
  ];

  // ---------------------------------------------------------------- validation (mirrors SQL)
  function len(s) { return clean(s).length; }
  function validateTask(t, loan) {
    var e = [];
    t = t || {}; var checks = t.script_checks || {};
    // Every LP call (Tuesday, new contract, pre-closing, 30/60/90) uses the simple form: a short note, the referral
    // answer, no required checklist, no CRM reference and no next action (the next call is scheduled).
    var simple = ['tuesday', 'pc30', 'pc60', 'pc90', 'contract', 'preclose'].indexOf(t.task_type) >= 0;
    // Tuesday Update: a voicemail plus a texted loan update completes the week's update.
    var texted = t.task_type === 'tuesday' && (t.borrower_outcome === 'vm_update' || (t.borrower_outcome === 'text_sent' && checks.update_text_sent === true));
    if (texted) {
      if (len(t.borrower_notes) < 1) e.push('Update notes required');
      if (t.concern_status === 'unresolved') e.push('Unresolved client concern: record service recovery instead of completing');
      if (t.concern_status === 'resolved' && len(t.concern_notes) < 10) e.push('Describe the concern and how it was resolved');
      if (loan && hasBuyerAgent(loan.buyer_agent_name) && (!t.agent_outcome || ['attempted', 'no_buyer_agent'].includes(t.agent_outcome))) e.push('Buyer agent update required');
      return e;
    }
    if (t.borrower_outcome !== 'conversation') e.push('Borrower conversation required (voicemail, text or no answer is an attempt, not a completed conversation)');
    if (!t.conversation_at) e.push('Conversation date and time required');
    else if (new Date(t.conversation_at).getTime() > Date.now() + 5 * 60000) e.push('Conversation time cannot be in the future');
    if (simple ? len(t.borrower_notes) < 1 : len(t.borrower_notes) < 20) e.push(t.task_type === 'tuesday' ? 'Update notes required' : simple ? 'Call notes required' : 'Borrower conversation notes required (20+ characters)');
    (simple ? [] : CHECKS[t.task_type] || []).forEach(function (c) {
      var k = c[0];
      if (!(checks[k] === true || (k === 'rate_drop_pledge' && checks.rate_drop_na === true))) e.push('Conversation step not confirmed: ' + k);
    });
    if (!t.referral_requested) e.push('Explicit confirmation that the referral was requested is required');
    if (t.task_type !== 'contract' && !t.referral_response) e.push('Referral response required');
    if (t.referral_response === 'named_introduction') {
      if (len(t.referral_name) < 2) e.push('Named introduction requires the referral name');
      if (!simple && len(t.crm_reference) < 3) e.push('Named introduction requires the CRM (Velocify) reference');
    }
    if (t.concern_status === 'unresolved') e.push('Unresolved client concern: record service recovery instead of completing');
    if (t.concern_status === 'resolved' && len(t.concern_notes) < 10) e.push('Describe the concern and how it was resolved');
    if (!simple || len(t.next_action)) {
      if (len(t.next_action) < 3) e.push('Next action required');
      if (!t.next_action_date) e.push('Follow-up date required');
    }
    if (t.task_type === 'tuesday' && loan && hasBuyerAgent(loan.buyer_agent_name) &&
        (!t.agent_outcome || ['attempted','no_buyer_agent'].includes(t.agent_outcome))) e.push('Buyer agent update required');
    return e;
  }
  function validateException(t) {
    var e = [];
    if (len(t.exception_reason) < 15) e.push('Exception requires the documented circumstance and recovery action (15+ characters)');
    if (!t.next_action_date) e.push('Exception requires a follow-up date');
    if (t.exception_kind === 'service_recovery' && len(t.concern_notes) < 10) e.push('Service recovery requires the documented client concern');
    return e;
  }
  var CHECK_LABEL = {};
  Object.keys(CHECKS).forEach(function (k) { CHECKS[k].forEach(function (c) { CHECK_LABEL[c[0]] = c[1]; }); });
  function friendlyError(msg) {
    return String(msg || '').replace(/^Conversation step not confirmed: (\w+)$/, function (_, k) {
      var l = CHECK_LABEL[k] || k; return 'Confirm step: ' + (l.length > 70 ? l.slice(0, 67) + '…' : l);
    });
  }

  // ---------------------------------------------------------------- classification
  var OPEN = { open: 1, attempted: 1 };
  function effectiveOwner(t) { return t.coverage_lp || t.owner_lp || null; }
  function resolvedOn(t) {
    if (t.status === 'completed') return isoOfInstant(t.completed_at);
    if (t.status === 'exception') return isoOfInstant(t.exception_at || t.updated_at);
    return null;
  }
  function suggestTuesdayRetry(date, closingDate, urgent) {
    if (urgent || (closingDate && closingDate <= date)) return date;
    if (closingDate && closingDate <= addDays(date, 2)) return addDays(date, 1);
    var day = dow(date);
    var proposed = addDays(date, (2 - day + 7) % 7 || 7);
    return closingDate && closingDate <= proposed ? addDays(closingDate, -1) : proposed;
  }
  function tuesdayUpdateTextConfirmed(t) {
    return t.task_type === 'tuesday' && t.status === 'attempted' && t.borrower_outcome === 'text_sent' &&
      !!(t.script_checks && t.script_checks.update_text_sent === true);
  }
  function workDueDate(t) {
    return tuesdayUpdateTextConfirmed(t) && t.next_action_date ? t.next_action_date : t.due_date;
  }
  function tuesdayFollowupScheduled(t, today) {
    return tuesdayUpdateTextConfirmed(t) && !!t.next_action_date && t.next_action_date > today;
  }
  function currentTuesdayWork(tasks, today) {
    var activePlans = new Set();
    (tasks || []).forEach(function (task) {
      if (task.task_type === 'tuesday' && task.loan_number && task.plan_week &&
          task.plan_week <= today && !['cancelled', 'needs_review'].includes(task.status)) {
        activePlans.add(task.loan_number + ':' + task.plan_week);
      }
    });
    return (tasks || []).filter(function (task) {
      return !(tuesdayUpdateTextConfirmed(task) &&
        task.plan_week < task.next_action_date && !isIssue(task) &&
        activePlans.has(task.loan_number + ':' + task.next_action_date));
    });
  }
  function bucket(t, today) {
    if (t.status === 'cancelled') return 'cancelled';
    if (t.status === 'needs_review') return 'needs_review';
    if (t.status === 'completed' || t.status === 'exception') return resolvedOn(t) === today ? 'resolved_today' : 'resolved';
    var due = workDueDate(t);
    if (due < today) return 'overdue';
    if (due === today) return 'due_today';
    if (due <= addDays(today, 7)) return 'upcoming';
    return 'later';
  }
  function isIssue(t) { return t.status !== 'cancelled' && (t.concern_status === 'unresolved' || (t.escalated && t.status !== 'completed')); }
  function daySummary(tasks, today, filter) {
    var s = { required: [], completed: [], remaining: [], overdue: [], dueToday: [], upcoming: [], issues: [], attempted: [] };
    currentTuesdayWork(tasks, today).forEach(function (t) {
      if (filter && !filter(t)) return;
      var b = bucket(t, today);
      if (isIssue(t)) s.issues.push(t);
      if (b === 'resolved_today' && t.due_date <= today) { s.required.push(t); s.completed.push(t); }
      else if (b === 'resolved_today') { s.completed.push(t); }
      else if (b === 'overdue' || b === 'due_today') {
        s.required.push(t); s.remaining.push(t);
        if (b === 'overdue') s.overdue.push(t); else s.dueToday.push(t);
        if (t.status === 'attempted') s.attempted.push(t);
      } else if (b === 'upcoming') s.upcoming.push(t);
    });
    var denom = s.required.length;
    s.pct = denom ? Math.round(100 * (s.completed.filter(function (t) { return t.due_date <= today; }).length) / denom) : null;
    s.complete = s.remaining.length === 0;
    return s;
  }

  // ---------------------------------------------------------------- management metrics
  function inRange(iso, r) { return !!iso && (!r || ((!r.start || iso >= r.start) && (!r.end || iso <= r.end))); }
  function referralMetrics(tasks, types, range, today) {
    var req = tasks.filter(function (t) {
      return types.indexOf(t.task_type) >= 0 && t.status !== 'cancelled' && t.status !== 'needs_review'
        && inRange(t.due_date, range) && t.due_date <= today;
    });
    var convo = req.filter(function (t) { return t.borrower_outcome === 'conversation'; });
    var asked = req.filter(function (t) { return t.referral_requested === true && t.borrower_outcome === 'conversation'; });
    var attempted = req.filter(function (t) { return t.status === 'attempted' || (t.borrower_outcome && t.borrower_outcome !== 'conversation'); });
    var completed = req.filter(function (t) { return t.status === 'completed'; });
    var outstanding = req.filter(function (t) { return OPEN[t.status]; });
    var missing = req.filter(function (t) { return !(t.referral_requested && t.borrower_outcome === 'conversation') && t.status !== 'exception'; });
    var named = uniqueReferrals(req);
    return {
      required: req, conversations: convo, asked: asked, attempted: attempted, completed: completed, outstanding: outstanding, missing: missing,
      exceptions: req.filter(function (t) { return t.status === 'exception'; }),
      askPerConversation: convo.length ? Math.round(100 * asked.length / convo.length) : null,
      askPerRequired: req.length ? Math.round(100 * asked.length / req.length) : null,
      named: named,
      namedFunded: named.filter(function (n) { return n.task.referral_status === 'funded'; }),
      conversionPct: named.length ? Math.round(100 * named.filter(function (n) { return n.task.referral_status === 'funded'; }).length / named.length) : null
    };
  }
  function uniqueReferrals(tasks) {
    var seen = {}, out = [];
    (tasks || []).forEach(function (t) {
      if (t.referral_response !== 'named_introduction' || !clean(t.referral_name)) return;
      var key = normKey(t.referral_name) + '|' + normKey(t.referral_contact || '');
      if (seen[key]) return; seen[key] = 1;
      out.push({ key: key, name: clean(t.referral_name), task: t });
    });
    return out;
  }
  function duplicateNotes(tasks) {
    var map = {};
    (tasks || []).forEach(function (t) {
      var n = normKey(t.borrower_notes);
      if (n.length < 20) return;
      var k = (t.owner_lp || '') + '|' + n;
      (map[k] = map[k] || []).push(t);
    });
    return Object.keys(map).map(function (k) { return map[k]; }).filter(function (g) {
      var loans = {}; g.forEach(function (t) { loans[t.loan_number] = 1; }); return Object.keys(loans).length > 1;
    });
  }

  // ---------------------------------------------------------------- 2027 plan
  var PLAN = {
    year: 2027,
    fundings: { annual: 400, stretch: 420, quarters: { 1: 80, 2: 120, 3: 120, 4: 80 } },
    fileStarts: 1800, relationshipLeads: 2200,
    q1: { leads: 550, starts: 450, fundings: 80, preapprovalToContract: 60, aLevel: 21, channel: 2, bLevel: 24 },
    sources: [
      ['realtor', 'Realtor referrals', 192], ['rockford', 'Rockford Homes', 60], ['current_client', 'Current-client referrals', 30],
      ['past_client', 'Past-client referrals', 30], ['returning_client', 'Returning past clients', 40],
      ['personal_friend', 'Personal-friend referrals', 33], ['advertising', 'Advertising', 15]
    ],
    conversion: [
      ['Referred lead to 1003', 80, '80%+'], ['File start to preapproval', 55, '55%'],
      ['Preapproval to contract', 65, '65% (Q1: 60%)'], ['Contract to funding', 75, '75%']
    ],
    referrals: { ccrMonthly: 10, pcrMonthly: 10, ccrAnnual: 120, pcrAnnual: 120, fundedEach: 30, modeledYield: 25, clientReferralGoal: 30 },
    relationships: { active: 200, aLevel: 25, channel: 5, bLevel: 35 }
  };
  function pace(actual, target, range, asOf) {
    if (actual === null || actual === undefined) return { status: 'unavailable' };
    var total = daysBetween(range.start, range.end) + 1;
    if (asOf < range.start) return { status: 'not_started', target: target, gap: target, requiredPerWeek: +(target / (total / 7)).toFixed(1) };
    var elapsed = Math.min(total, daysBetween(range.start, asOf) + 1);
    var expected = target * elapsed / total;
    var remainingDays = Math.max(0, total - elapsed);
    var gap = Math.max(0, target - actual);
    return {
      status: actual >= target ? 'met' : (actual >= expected * 0.95 ? 'on_pace' : 'behind'),
      actual: actual, target: target, expected: Math.round(expected * 10) / 10, gap: gap,
      pct: target ? Math.round(100 * actual / target) : null,
      requiredPerWeek: remainingDays > 0 ? +(gap / (remainingDays / 7)).toFixed(1) : (gap > 0 ? gap : 0)
    };
  }
  function tierFromCloses(n) {
    n = Number(n);
    if (!isFinite(n)) return null;
    if (n >= 10) return 'Channel';
    if (n >= 4) return 'A';
    if (n >= 2) return 'B';
    if (n >= 1) return 'C';
    return null;
  }

  /** Display outcome for a call (post-closing outcome vocabulary). */
  function outcomeLabel(t, today) {
    if (!t) return '';
    if (t.status === 'needs_review') return 'Needs Review';
    if (t.status === 'completed' && t.task_type === 'tuesday' && t.borrower_outcome === 'text_sent') return 'Completed — update texted';
    if (t.status === 'completed') return t.referral_response === 'named_introduction' ? 'Completed — referral received' : 'Completed — no referral received';
    if (t.status === 'exception' && t.exception_kind === 'service_recovery') return 'Client concern — resolution required';
    if (t.status === 'exception') return 'Exception — ' + (t.exception_kind === 'unreachable' ? 'borrower unreachable' : 'documented circumstance');
    if (t.concern_status === 'unresolved') return 'Client concern — resolution required';
    if (today && tuesdayFollowupScheduled(t, today)) return 'Update text sent · follow-up scheduled';
    if (t.task_type === 'tuesday' && t.status === 'attempted' && !tuesdayUpdateTextConfirmed(t)) return 'Follow-up text required';
    if (today && workDueDate(t) > today) return 'Not yet due';
    if (t.status === 'attempted') return 'Attempted — follow-up required';
    return today && t.due_date < today ? 'Overdue' : 'Due';
  }
  /** Velocify cohort stage, identical to the existing LP Conversion view: 0 lead, 1 app, 2 preapproval, 3 contract, 4 funded. */
  function velocifyStage(r) {
    var st = String(r && r.status || '').toLowerCase().trim(), rank = 0;
    if (r && (r.converted_to_app === true || r.converted_to_app === 'true' || r.app_started_at || r.file_started_at || r.started_at)) rank = 1;
    if (!rank && /started|file started|application|app taken|approval|approved|preapproval|pre-approval|ready for pack out|rfpo|submittal|submitted|submission|processing|underwrit|conditional approval|conditions|clear to close|\bctc\b|closing|funding|funded|loan closed|closed/.test(st)) rank = 1;
    if (/pre[\s-]?approval|preapproved|approved|\bapproval\b|ready for pack out|\brfpo\b|submittal|submitted|processing|underwrit|conditional|contract|clear to close|\bctc\b|received by closer|docs signing|closing|funded|loan closed|\bclosed\b/.test(st)) rank = Math.max(rank, 2);
    if (/contract|submittal|submitted|processing|underwrit|conditional|clear to close|\bctc\b|received by closer|docs signing|closing|funded|loan closed|\bclosed\b/.test(st)) rank = Math.max(rank, 3);
    if (/\bfunded\b|loan closed|\bclosed\b|funding complete/.test(st)) rank = 4;
    return rank;
  }
  function velocifyFunnel(rows) {
    var stages = new Map(), unkeyed = [];
    (rows || []).forEach(function (row) {
      var key = row.lead_key || row.id, stage = velocifyStage(row);
      if (key) stages.set(key, Math.max(stages.get(key) || 0, stage));
      else unkeyed.push(stage);
    });
    var o = { leads: 0, apps: 0, pre: 0, shopping: 0, contracts: 0, funded: 0 };
    Array.from(stages.values()).concat(unkeyed).forEach(function (x) {
      o.leads++;
      if (x >= 1) o.apps++; if (x >= 2) o.pre++; if (x === 2) o.shopping++; if (x >= 3) o.contracts++; if (x >= 4) o.funded++;
    });
    function pct(a, b) { return b ? Math.round(100 * a / b) : null; }
    o.leadToApp = pct(o.apps, o.leads); o.appToPre = pct(o.pre, o.apps); o.preToContract = pct(o.contracts, o.pre); o.contractToFunded = pct(o.funded, o.contracts);
    return o;
  }
  function referralWatch(lastLead, date) {
    var lead = toIsoDate(lastLead);
    if (!lead || lead > date) return { status: 'unknown' };
    var threshold = addDays(lead, 90);
    var remaining = daysBetween(date, threshold);
    return { status: remaining <= 0 ? 'past' : remaining <= 14 ? 'approaching' : 'current', remaining: remaining, threshold: threshold };
  }
  function realtorReferralPace(rows, date, nameKey) {
    var monthStart = monthRange(date).start;
    var recentStart = addDays(date, -29);
    var weekStart = addDays(date, -6);
    var seen = new Set(), agents = new Set();
    var result = { realtor: 0, builder: 0, agents: 0, recentRealtor: 0, unassigned: 0, through: null };
    (rows || []).forEach(function (row) {
      var day = toIsoDate(row.date_added), key = row.lead_key || row.id;
      if (!day || day > date || (key && seen.has(key))) return;
      if (key) seen.add(key);
      var source = clean(row.lead_source).toLowerCase();
      if (source !== 'realtor referral' && source !== 'builder referral') return;
      if (!result.through || day > result.through) result.through = day;
      if (day >= monthStart) result[source === 'realtor referral' ? 'realtor' : 'builder']++;
      if (source !== 'realtor referral') return;
      var agent = nameKey(row.referral_partner_name);
      if (agent && day >= recentStart) agents.add(agent);
      var owner = clean(row.lp_user).toLowerCase();
      if (day >= weekStart) {
        result.recentRealtor++;
        if (!owner || /^(unassigned|unknown|none|n\/a|-)$/i.test(owner)) result.unassigned++;
      }
    });
    result.agents = agents.size;
    return result;
  }
  function leadSourceCategory(value) {
    var source=clean(value).toLowerCase().replace(/[-_]+/g,' ').replace(/\s+/g,' ');
    if (/^(realtor|real estate agent)( referral)?$/.test(source)) return 'realtor';
    if (/^(builder referral|rockford homes|rockford homes referral)$/.test(source)) return 'rockford';
    if (/^current client referral$/.test(source)) return 'current_client';
    if (/^past client referral$/.test(source)) return 'past_client';
    if (/^(returning past clients?|returning clients?|repeat clients?|past client own financing)$/.test(source)) return 'returning_client';
    if (/^(personal friend referral|personal referral)$/.test(source)) return 'personal_friend';
    if (/^(advertising|paid advertising|paid search|paid social)$/.test(source)) return 'advertising';
    return null;
  }
  function velocifySources(rows) {
    var categories = { relationship: [], advertising: [], unclassified: [], coveredSources: [] };
    var sourceByLead = new Map(), covered=new Set();
    (rows || []).forEach(function (row) {
      var source=leadSourceCategory(row.lead_source);
      var key=clean(row.lead_key).toUpperCase();
      if (!key) { categories.unclassified.push(row); return; }
      var previous=sourceByLead.get(key);
      if (!previous) sourceByLead.set(key, {row:row, source:source});
      else if (previous.source!==source) previous.source=null;
      else if (velocifyStage(row)>velocifyStage(previous.row)) previous.row=row;
    });
    sourceByLead.forEach(function (entry) {
      if(entry.source)covered.add(entry.source);
      categories[!entry.source?'unclassified':entry.source==='advertising'?'advertising':'relationship'].push(entry.row);
    });
    categories.coveredSources=Array.from(covered);
    return categories;
  }
  // Existing LP scorecard methodology (unchanged): weekly rows in lp_scorecards keyed by
  // person + Monday week_key; data holds <metric>_<Day> counts; goals per LP role.
  var SCORECARD = {
    days: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    lp1: [{ key: 'apps_1003', label: "1003's", goal: 10 }, { key: 'realtor_calls', label: 'Realtor calls', goal: 100 }, { key: 'meetings', label: 'Realtor meetings scheduled', goal: 10 }],
    // Fallback only: the browser uses the tracker's live LPSC_METRICS_MAP when it is present.
    lp2: [{ key: 'apps_1003', label: 'Applications (1003s)', goal: 10 }, { key: 'pre_approvals', label: 'Pre-approvals', goal: 6 }, { key: 'contracts', label: 'Contracts', goal: 4 }, { key: 'ccrs_received', label: 'CCRs received', goal: 1 }]
  };
  function scorecardMetrics(lp) { return lp === 'Isaak' ? SCORECARD.lp1 : SCORECARD.lp2; }
  function weekMonday(iso) { var d = dow(iso); return addDays(iso, d === 0 ? -6 : 1 - d); }
  function scorecardSummary(lp, data, liveMetrics) {
    var metrics = (liveMetrics && liveMetrics.length) ? liveMetrics : scorecardMetrics(lp), entered = false;
    var rows = metrics.map(function (m) {
      var total = 0; SCORECARD.days.forEach(function (d) { var v = parseInt((data || {})[m.key + '_' + d], 10); if (v) { total += v; } if ((data || {})[m.key + '_' + d] !== undefined && (data || {})[m.key + '_' + d] !== '') entered = true; });
      return { key: m.key, label: m.label, goal: m.goal, total: total };
    });
    var total = rows.reduce(function (a, r) { return a + r.total; }, 0), goal = rows.reduce(function (a, r) { return a + r.goal; }, 0);
    return { rows: rows, total: total, goal: goal, pct: goal ? Math.round(100 * total / goal) : null, entered: !!data && entered };
  }

  return {
    LPS: LPS, ACTIVE_LPS: ACTIVE_LPS, DEPARTED_LPS: DEPARTED_LPS, LP2S: LP2S, TZ: TZ, PLAN: PLAN, TASK_TYPES: TASK_TYPES, CHECKS: CHECKS, SCRIPT_NOTES: SCRIPT_NOTES,
    REFERRAL_7_DAYS: REFERRAL_7_DAYS, REFERRAL_12_MONTHS: REFERRAL_12_MONTHS,
    REFERRAL_RESPONSES: REFERRAL_RESPONSES, BORROWER_OUTCOMES: BORROWER_OUTCOMES, AGENT_OUTCOMES: AGENT_OUTCOMES,
    todayIso: todayIso, isoOfInstant: isoOfInstant, addDays: addDays, daysBetween: daysBetween, tuesdayOf: tuesdayOf,
    toIsoDate: toIsoDate, toIsoTimestamp: toIsoTimestamp, postCloseDue: postCloseDue, quarterOf: quarterOf,
    quarterRange: quarterRange, monthRange: monthRange, dow: dow,
    clean: clean, lpShort: lpShort, hasBuyerAgent: hasBuyerAgent, isBrokerageName: isBrokerageName, normKey: normKey,
    parsePipeline: parsePipeline, parseFunded: parseFunded, parsePostclose: parsePostclose, campaignCalls: campaignCalls, campaignStats: campaignStats,
    validateTask: validateTask, validateException: validateException, friendlyError: friendlyError,
    effectiveOwner: effectiveOwner, workDueDate: workDueDate, suggestTuesdayRetry: suggestTuesdayRetry, currentTuesdayWork: currentTuesdayWork, tuesdayFollowupScheduled: tuesdayFollowupScheduled, tuesdayUpdateTextConfirmed: tuesdayUpdateTextConfirmed, bucket: bucket, isIssue: isIssue, daySummary: daySummary, resolvedOn: resolvedOn,
    referralMetrics: referralMetrics, uniqueReferrals: uniqueReferrals, duplicateNotes: duplicateNotes,
    pace: pace, tierFromCloses: tierFromCloses, inRange: inRange, outcomeLabel: outcomeLabel,
    leadSourceCategory: leadSourceCategory, velocifyStage: velocifyStage, velocifyFunnel: velocifyFunnel, velocifySources: velocifySources, realtorReferralPace: realtorReferralPace, referralWatch: referralWatch, SCORECARD: SCORECARD, scorecardMetrics: scorecardMetrics,
    scorecardSummary: scorecardSummary, weekMonday: weekMonday
  };
});
