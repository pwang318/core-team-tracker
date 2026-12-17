'use strict';
// Preapproved Buyers shared rules (synthetic data). Run: node scripts/test-preapproved-logic.cjs
const assert = require('node:assert/strict');
const P = require('../core/preapproved-logic.js');

assert.equal(P.key('  Test,   Alpha  '), 'test, alpha');
assert.equal(P.key('TEST ,ALPHA'), 'test, alpha');
assert.equal(P.key(' '), null);
assert.equal(P.lpShort('Osgood Mcmahon'), 'Osgood');
assert.equal(P.lpShort('Dill, Gavin'), 'Gavin');
assert.equal(P.lpShort('Ethan Pelagalli'), null);
assert.ok(!P.ACTIVE_LPS.includes('Jordan'), 'Jordan is not an active LP');

const H = ['Date File Started', 'Loan Team Member Name - Loan Partner 1', 'Loan Team Member Name - Loan Partner 2', 'Borrower Name', 'Referral Source Name',
  'Buyers Agent Contact Name', 'Buyers Agent Phone', 'Buyers Agent Email', 'REASSIGNED TO', 'NEW PRE-APP SENT', 'TALKED TO CLIENT'];
const D = ['Date File Started', 'Borrower Name', 'Borrower Home Phone', 'Loan Amount', 'Credit Score for Decision Making', 'Buyers Agent Contact Name'];
const p = P.parseWorkbook([
  { name: 'Table', rows: [H,
    [46000, 'Jordan Johnston', 'Jordan Johnston', 'Test, Alpha', 'Ref One', 'Agent One', '555-0101', 'one@example.test', 'Karen', null, null],
    [46000, 'Jordan Johnston', 'Gavin Dill', 'Test, Bravo', ' ', ' ', ' ', ' ', null, null, null],
    [46000, 'Jordan Johnston', 'Jordan Johnston', 'Test, Charlie', ' ', ' ', ' ', ' ', 'Jordan', null, null],
    [46000, 'Jordan Johnston', 'Jordan Johnston', 'Test, Delta', ' ', ' ', ' ', ' ', 'osgood', null, null]] },
  { name: 'GAVIN', rows: [['OS']] },
  { name: 'Data', rows: [D, ['2026-01-02', 'Test, Alpha', '555-0199', '$250,000', 712, 'Other Agent'], ['2026-01-02', 'Test, Alpha', '555-0000', 1, 1, 'Dup'], ['12/1/2026', 'Test, Echo', '555-0177', null, null, null]] }
]);
assert.equal(p.rows.length, 7);
assert.equal(p.buyers.length, 5);
assert.deepEqual(p.duplicates, ['Test, Alpha (Data)']);
assert.deepEqual(p.byLp, { Karen: 1, Osgood: 1 });
const a = p.buyers.find(b => b.buyer_key === 'test, alpha');
assert.equal(a.borrower_phone, '555-0199', 'borrower phone from the Data sheet');
assert.equal(a.agent_phone, '555-0101', 'agent phone stays the agent phone');
assert.equal(a.agent_name, 'Agent One', 'assignment sheet comes first');
assert.equal(a.loan_amount, 250000); assert.equal(a.credit_score, 712);
assert.equal(a.file_started, '2025-12-09', 'Excel serial date');
assert.equal(p.buyers.find(b => b.buyer_key === 'test, echo').file_started, '2026-12-01');
assert.equal(p.unresolved.length, 3);
assert.match(p.buyers.find(b => b.buyer_key === 'test, bravo').issue, /No LP in REASSIGNED TO · Loan Partner 2 on file: Gavin/);
assert.equal(p.buyers.find(b => b.buyer_key === 'test, charlie').issue, 'Reassigned to Jordan, who has departed');
assert.equal(p.buyers.find(b => b.buyer_key === 'test, echo').issue, 'Not on the assignment list (REASSIGNED TO)');
assert.ok(P.parseWorkbook([{ name: 'X', rows: [['a', 'b']] }]).error);

// Completion rules.
const b = (o) => Object.assign({ closed: false, ever_spoke: false, follow_up_date: null, last_outcome: null, new_preapproval_sent: false, attempts: 0 }, o);
const list = [b({ id: 1 }), b({ id: 2, last_outcome: 'voicemail', attempts: 1 }), b({ id: 3, last_outcome: 'spoke', ever_spoke: true, attempts: 2, new_preapproval_sent: true }),
  b({ id: 4, last_outcome: 'not_looking', closed: true, attempts: 1 }), b({ id: 5, last_outcome: 'spoke', ever_spoke: true, follow_up_date: '2027-01-05', attempts: 1 }),
  b({ id: 6, last_outcome: 'text_email', attempts: 1, follow_up_date: '2026-12-01' })];
const B = P.buckets(list), ids = k => B[k].map(x => x.id);
assert.deepEqual(ids('all'), [1, 2, 3, 4, 5, 6]);
assert.deepEqual(ids('remaining'), [1, 2, 6], 'remaining = not closed and never spoke (attempts stay visible)');
assert.deepEqual(ids('contacted'), [3, 5], 'only "spoke" counts as successful contact');
assert.deepEqual(ids('followup'), [2, 5, 6], 'attempted-but-not-reached or a follow-up date');
assert.deepEqual(ids('closed'), [4]);
assert.deepEqual(ids('preapproval'), [3]);
assert.equal(B.attempts, 6);
assert.deepEqual(P.sortForWork(list, '2026-12-17').map(x => x.id), [6, 1, 2, 5, 3, 4]);
console.log('Preapproved Buyers logic tests passed');
