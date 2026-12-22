/*
 * Monthly Velocify upload (Weekly Data Hub). Reads the "Leads Referrals" export (.csv or Excel), shows what would change,
 * and saves only after Import is clicked. The database adds and updates leads in one step and never deletes any
 * (velocify_import, amanda-tracker/supabase/migrations/20261222233000_velocify_monthly_upload.sql).
 */
(function (root) {
  'use strict';
  var NEED = ['Date Added', 'Referral Partner Name', 'User', 'Status', 'Lead Source'];
  var clean = function (v) { return String(v == null ? '' : v).replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').trim(); };
  var pad = function (n) { return ('0' + n).slice(-2); };
  // Velocify writes "12/9/2026 3:40:02 PM"; Excel may hand over a date serial number instead. Never uses the computer's time zone.
  function stamp(v) {
    if (v == null || v === '') return '';
    if (typeof v === 'number' && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 864e5)).toISOString().slice(0, 19);
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([AP]M)?)?$/i.exec(clean(v));
    if (m) {
      var h = +(m[4] || 0); if (/PM/i.test(m[7] || '') && h < 12) h += 12; if (/AM/i.test(m[7] || '') && h === 12) h = 0;
      if (+m[1] < 1 || +m[1] > 12 || +m[2] < 1 || +m[2] > 31) return '';
      return m[3] + '-' + pad(m[1]) + '-' + pad(m[2]) + 'T' + pad(h) + ':' + (m[5] || '00') + ':' + (m[6] || '00');
    }
    m = /^(\d{4}-\d{2}-\d{2})(?:[T ](\d{2}:\d{2}:\d{2}))?/.exec(clean(v));
    return m ? m[1] + 'T' + (m[2] || '00:00:00') : '';
  }
  function csv(text) {
    var rows = [], row = [], f = '', q = false; text = text.replace(/^\ufeff/, '');
    for (var i = 0; i < text.length; i++) {
      var c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true; else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n') { row.push(f); rows.push(row); row = []; f = ''; } else if (c !== '\r') f += c;
    }
    if (f || row.length) { row.push(f); rows.push(row); }
    return rows;
  }
  // grid = rows of cells. The header may sit below a title row.
  function parse(grid, fileName) {
    var hi = grid.findIndex(function (r) { var s = (r || []).map(clean); return NEED.every(function (n) { return s.indexOf(n) >= 0; }); });
    if (hi < 0) throw new Error('This doesn’t look like the Velocify leads export. It needs these columns: ' + NEED.join(', ') + ', First Name and Last Name.');
    var at = {}; grid[hi].forEach(function (h, i) { at[clean(h)] = i; });
    var get = function (r, k) { return at[k] == null ? '' : r[at[k]]; };
    var latest = '', bad = 0, rows = [];
    grid.slice(hi + 1).forEach(function (r) {
      if (!r || !r.some(function (v) { return clean(v); })) return;
      var added = stamp(get(r, 'Date Added')), mod = stamp(get(r, 'Date Modified')), act = stamp(get(r, 'Last Action Date'));
      if (!added) { bad++; return; }
      [added, mod].forEach(function (d) { if (d > latest) latest = d; });
      rows.push({ day: added.slice(0, 10), modified: mod, partner: clean(get(r, 'Referral Partner Name')), buyer: clean(clean(get(r, 'First Name')) + ' ' + clean(get(r, 'Last Name'))), lp: clean(get(r, 'User')), status: clean(get(r, 'Status')), source: clean(get(r, 'Lead Source')), note: clean(get(r, 'Last Action Note')), action_day: act.slice(0, 10) });
    });
    // The export's own date (…_20261222_132150.csv) says how far the data goes; otherwise its newest lead change does.
    var f = /(20\d\d)(\d\d)(\d\d)/.exec(fileName || ''), fd = f && +f[2] >= 1 && +f[2] <= 12 && +f[3] >= 1 && +f[3] <= 31 ? f[1] + '-' + f[2] + '-' + f[3] : '';
    var last = latest.slice(0, 10);
    return { rows: rows, badDates: bad, through: fd > last ? fd : last };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { stamp: stamp, csv: csv, parse: parse }; return; }

  var doc = root.document, pending = null;
  var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); };
  var day = function (d) { return new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' }); };
  var month = function (d) { return new Date(d.slice(0, 7) + '-15T12:00:00Z').toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }); };
  var n = function (v, w) { return v + ' ' + w + (v === 1 ? '' : 's'); };
  var first = function (u) { var p = String(u || '').split(','); return clean(p[1] || p[0]) || 'No LP'; };
  var box = function () { return doc.getElementById('velocifyUploadStatus'); };
  function say(html, cls) { var b = box(); if (b) { b.className = 'ct-v56-status' + (cls ? ' ' + cls : ''); b.innerHTML = html; } }
  function send(rows, file, through, commit) { return root.sbFetch('POST', 'rpc/velocify_import', { p_rows: rows, p_file: file, p_through: through, p_commit: commit }); }

  function status() {
    if (!box() || pending) return;
    root.sbFetch('GET', 'velocify_coverage?select=*').then(function (r) {
      var c = r && r[0]; if (!c || pending) return;
      say('Leads through ' + esc(day(c.data_through)) + ' · last full month: ' + esc(month(c.last_full_month)), 'ok');
    }).catch(function () { say('Could not check the last upload. Refresh to try again.', 'err'); });
  }
  function read(file) {
    if (/\.csv$/i.test(file.name)) return file.text().then(csv);
    if (typeof root.ctLoadXlsx !== 'function' && !root.XLSX) return Promise.reject(new Error('The Excel reader did not load. Refresh, or upload the .csv version.'));
    return Promise.all([file.arrayBuffer(), root.XLSX || root.ctLoadXlsx()]).then(function (a) {
      var X = root.XLSX, wb = X.read(a[0], { type: 'array' });
      var grids = wb.SheetNames.map(function (s) { return X.utils.sheet_to_json(wb.Sheets[s], { header: 1, raw: true, defval: '' }); });
      return grids.find(function (g) { return g.some(function (r) { return r.map(clean).indexOf('Date Added') >= 0; }); }) || grids[0] || [];
    });
  }
  function choose(input) {
    var file = input.files && input.files[0]; input.value = ''; if (!file) return;
    pending = null; say('Reading ' + esc(file.name) + '…');
    read(file).then(function (grid) {
      var p = parse(grid, file.name); if (!p.rows.length) throw new Error('No leads were found in this file.');
      say('Comparing ' + p.rows.length + ' leads with what’s saved…');
      return send(p.rows, file.name, p.through, false).then(function (r) {
        pending = { rows: p.rows, file: file.name, through: p.through };
        var miss = r.not_in_file || [], missN = miss.reduce(function (a, x) { return a + x.leads; }, 0), left = r.skipped + p.badDates;
        say('<b>' + n(r.added, 'new lead') + ' · ' + r.updated + ' updated · ' + r.unchanged + ' unchanged</b><br>' + esc(day(r.from)) + ' to ' + esc(day(r.to)) +
          (left ? '<br>' + n(left, 'row') + ' left out: repeats, or missing a name or date' : '') +
          (missN ? '<br>' + n(missN, 'saved lead') + ' not in this file, kept as is: ' + miss.map(function (x) { return esc(first(x.lp)) + ' ' + x.leads; }).join(', ') : '') +
          '<div style="display:flex;gap:8px;margin-top:10px"><button type="button" class="ct-v56-btn" data-vel="save">Import</button><button type="button" class="ct-v56-btn" data-vel="cancel" style="background:#fff;color:#132b50;border:1px solid #c9d5df">Cancel</button></div>');
      });
    }).catch(function (e) { pending = null; say(esc(e.message || e), 'err'); });
  }
  function save() {
    var p = pending; if (!p) return;
    say('Importing…');
    send(p.rows, p.file, p.through, true).then(function (r) {
      if (!r || r.saved !== true) throw new Error('The import was not confirmed.');
      pending = null; say('Imported: ' + n(r.added, 'new lead') + ', ' + r.updated + ' updated ✓ Leads through ' + esc(day(r.through)), 'ok');
    }).catch(function (e) { pending = null; say('Not imported, nothing changed: ' + esc(e.message || e), 'err'); });
  }
  function install() {
    var grid = doc.querySelector('#ctWeeklyOpsHub .ct-v56-hubgrid'); if (!grid || doc.getElementById('velocifyUploadCard')) return;
    var c = doc.createElement('div'); c.className = 'ct-v56-hubcard'; c.id = 'velocifyUploadCard';
    c.innerHTML = '<div class="ct-v56-kicker">MONTHLY · VELOCIFY</div><h3>Referral leads</h3><p>Upload the Velocify leads export at the end of each month. You’ll see what changes before it saves.</p>' +
      '<button class="ct-v56-btn" type="button" data-vel="pick">Upload Velocify leads</button><input id="velocifyUploadFile" type="file" accept=".csv,.xlsx,.xls" style="display:none"><div id="velocifyUploadStatus" class="ct-v56-status" role="status">Checking the last upload…</div>';
    grid.appendChild(c);
    c.addEventListener('click', function (e) { var b = e.target.closest('[data-vel]'); if (!b) return; var a = b.dataset.vel; if (a === 'pick') doc.getElementById('velocifyUploadFile').click(); else if (a === 'save') save(); else { pending = null; status(); } });
    doc.getElementById('velocifyUploadFile').addEventListener('change', function (e) { choose(e.target); });
    status();
  }
  root.VelocifyUpload = { install: install, status: status };
  install(); new MutationObserver(install).observe(doc.body, { childList: true, subtree: true });
})(typeof window !== 'undefined' ? window : globalThis);
