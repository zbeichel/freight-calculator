// tests/carriers_test.js — Carrier check: reading FMCSA's open data into a report with the
// warning signs (netlify/lib/fmcsa.js), the carrier-check function (plans, daily limits,
// cache, saved carriers) and the carrier-monitor job (alerts and emails). FMCSA's data,
// Supabase and Resend are fakes: nothing leaves this machine.
// Run from the repository root:  node tests/carriers_test.js
const path = require('path');
const fn = (name) => path.join(__dirname, '..', 'netlify/functions', name);
let passed = 0, failed = 0;
const ok = (cond, label, detail) => {
  if (cond) { passed++; console.log(`PASS  ${label}`); }
  else { failed++; console.log(`FAIL  ${label}${detail ? '  — ' + detail : ''}`); }
};
process.env.SUPABASE_SERVICE_KEY = 'svc';
process.env.RESEND_API_KEY = 're_test';
delete process.env.SOCRATA_APP_TOKEN;

const NOW = Date.parse('2026-11-13T15:00:00Z');
const realNow = Date.now;
Date.now = () => NOW;
const ymdFrom = (days) => { const d = new Date(NOW + days * 86400000); return d.toISOString().slice(0, 10).replace(/-/g, ''); };

// ── FMCSA open-data fixtures (as data.transportation.gov answers) ──────────
const PROPERTY = 'Motor Carrier of Property (Except Household Goods)';
function carrier(dot, o = {}) {
  const d = String(dot), mc = o.mc || 'MC' + d.slice(0, 6);
  return {
    census: o.census === null ? [] : [Object.assign({ dot_number: d, legal_name: 'CLEAN HAUL LLC', dba_name: '', phy_street: '10 MAIN ST', phy_city: 'LANCASTER', phy_state: 'PA', phy_zip: '17601',
      phone: '7175551234', email_address: 'OPS@CLEANHAUL.COM', status_code: 'A', add_date: '20180105', mcs150_date: '20260301', power_units: '12', total_drivers: '14',
      carrier_operation: 'A', classdef: 'AUTHORIZED FOR HIRE', safety_rating: 'S', safety_rating_date: '20200110', docket1prefix: 'MC', docket1: mc.slice(2) }, o.censusRow || {})],
    authority: o.authority || [{ docket_number: mc, usdot_number: d, op_auth_type: PROPERTY, op_auth_status: 'Active', min_cov_amount: '750000.00', bipd_file: '1000000.00',
      cargo_req: 'N', cargo_file: 'N', bond_req: 'N', bond_file: 'N', legal_name: 'CLEAN HAUL LLC', bus_telno: '7175551234' }],
    authHistory: o.authHistory || [{ docket_number: mc, usdot_number: d, op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20180301' }],
    insurance: o.insurance || [
      { ins_form_code: 'BMC-91X', ins_type_code: '1', ins_class_code: 'P', max_cov_amount: '1000000.00', underl_lim_amount: '0.00', effective_date: '20250101', insurance_company_name: 'Good Mutual', policy_no: 'P-1' },
      { ins_form_code: 'BMC-91X', ins_type_code: '1', ins_class_code: 'P', max_cov_amount: '1000000.00', underl_lim_amount: '0.00', effective_date: '20250101', insurance_company_name: 'Good Mutual', policy_no: 'P-1' }],
    insHistory: o.insHistory || [{ ins_type_code: '1', ins_type_desc: 'BIPD', filing_status_reason: 'TERM/REPL', cancl_effective_date: ymdFrom(20), policy_no: 'OLD-1', insurance_company_name: 'Old Mutual' }],
    orders: o.orders || [],
    oos: o.oos || [],
    inspections: o.inspections || [
      { insp_level_id: '1', v_oos: false, d_oos: false, n: '20' }, { insp_level_id: '1', v_oos: true, d_oos: false, n: '4' },
      { insp_level_id: '3', v_oos: false, d_oos: true, n: '1' }, { insp_level_id: '3', v_oos: false, d_oos: false, n: '10' }],
    crashes: o.crashes || [{ fatal: false, inj: false, tow_away: 'true', n: '2' }],
    // FMCSA's older licensing records (for dockets Motus doesn't have): none by default; null = didn't load
    legacyCarrier: 'legacyCarrier' in o ? o.legacyCarrier : [],
    legacyAuthHist: 'legacyAuthHist' in o ? o.legacyAuthHist : [],
    legacyInsurance: 'legacyInsurance' in o ? o.legacyInsurance : [],
    legacyInsHist: 'legacyInsHist' in o ? o.legacyInsHist : [],
  };
}
const NATIONAL = { vehicle: 0.226, driver: 0.061 };
// FMCSA's website (parseSafer's answer); none by default (it didn't answer)
const raw = (dot, o = {}) => Object.assign({ dot: String(dot), safer: o.safer || null }, carrier(dot, o));
// SAFER's company snapshot, as FMCSA's website sends it (the authority status cell)
const saferPage = (cell) => `<html><body><table><TR><TH SCOPE="ROW" class="querylabelbkg" align=right><A class="querylabel" href="saferhelp.aspx#OOS">Operating Authority Status</A></TH></TR>
  <TR>
       <TH SCOPE="ROW" class="querylabelbkg" align=right><A class="querylabel" href="saferhelp.aspx#OOS">Operating Authority Status:</A></TH>

       <TD  colspan="4"  width=30% class="queryfield">${cell}</TD>
  </TR></table></body></html>`;
const SAFER_AUTHORIZED = saferPage('AUTHORIZED FOR: <br> Motor Carrier of Property (Except Household Goods) <br>  Broker of Property (Except Household Goods) <br><br> <b style="color:black">For Licensing and Insurance details </b> <a  style="color:#0000c0" href="http://motus.dot.gov/customer/4382996/account">click here.</a>');
const SAFER_NOT = saferPage('\n\t   <font color="#0000c0" ><b>NOT AUTHORIZED</b> <br>\n\t   <p>\n\t    <span>\n <span style="color:red;font-weight:bold">*Please Note:</span> <span>NOT AUTHORIZED</span> does not apply to Private or Intrastate operations.</span></p></font>');
// A carrier only FMCSA's older licensing records have (like MC 1718460): Motus has nothing for it
const PROPERTY_BROKER = 'Broker of Property (Except Household Goods)';
const legacyOnly = (dot, mc, o = {}) => Object.assign({ mc, authority: [], authHistory: [], insurance: [], insHistory: [],
  legacyCarrier: [Object.assign({ docket_number: mc, dot_number: String(dot).padStart(8, '0'), common_stat: 'A', contract_stat: 'N', broker_stat: 'A', common_app_pend: 'N', contract_app_pend: 'N', broker_app_pend: 'N',
    common_rev_pend: 'N', property_chk: 'Y', passenger_chk: 'N', hhg_chk: 'N', enterprise_chk: 'N', min_cov_amount: '01000', bipd_file: '01000', cargo_req: 'N', cargo_file: 'N', bond_req: 'Y', bond_file: 'Y',
    legal_name: 'IRON ROAD LOGISTICS LLC', bus_telno: '7177973860' }, o.legacyRow || {})],
  legacyAuthHist: [
    { docket_number: mc, dot_number: String(dot).padStart(8, '0'), mod_col_1: 'MOTOR PROPERTY COMMON CARRIER', original_action_desc: 'GRANTED', orig_served_date: '05/09/2025' },
    { docket_number: mc, dot_number: String(dot).padStart(8, '0'), mod_col_1: 'PROPERTY BROKER', original_action_desc: 'GRANTED', orig_served_date: '05/20/2025' },
    { docket_number: mc, dot_number: String(dot).padStart(8, '0'), mod_col_1: 'COMMON', original_action_desc: 'INVOLUNTARY REVOCATION', orig_served_date: '10/31/2025',
      disp_action_desc: 'DISCONTINUED REVOCATION', disp_decided_date: '11/06/2025', disp_served_date: '11/06/2025' }],
  legacyInsurance: [
    { prefix_docket_number: mc, ins_type_code: '3', max_cov_amount: '00000', underl_lim_amount: '00000', policy_no: '101503437', effective_date: '05/12/2025', ins_form_code: '84', name_company: 'MERCHANTS BONDING COMPANY ( MUTUAL)' },
    { prefix_docket_number: mc, ins_type_code: '1', ins_class_code: 'P', max_cov_amount: '01000', underl_lim_amount: '00000', policy_no: 'S2734886', effective_date: '10/14/2025', ins_form_code: '91X', name_company: 'SELECTIVE INSURANCE COMPANY OF SOUTH CAROLINA' }],
  legacyInsHist: [],
  censusRow: { legal_name: 'IRON ROAD LOGISTICS LLC', add_date: '20250325', mcs150_date: '20251016', classdef: 'PRIVATE PROPERTY;AUTHORIZED FOR HIRE' },
}, o);

(async () => {
  const F = require('../netlify/lib/fmcsa.js');

  // ═══ Reading what people type ═══════════════════════════════════════════
  const pq = (s, k) => JSON.stringify(F.parseQuery(s, k));
  ok(pq('MC 135797') === '{"docket":"MC135797"}' && pq('mc-0135797') === '{"docket":"MC135797"}' && pq('MC#135797') === '{"docket":"MC135797"}', 'MC numbers in any spelling, leading zeros dropped');
  ok(pq('DOT 80806') === '{"dot":"80806"}' && pq('USDOT#80806') === '{"dot":"80806"}' && pq('usdot: 0080806') === '{"dot":"80806"}', 'USDOT numbers');
  ok(pq('135797') === '{"docket":"MC135797"}' && pq('80806', 'dot') === '{"dot":"80806"}', 'plain digits: MC by default, USDOT when chosen');
  ok(pq('MX 12345') === '{"docket":"MX12345"}' && pq('FF 51075') === '{"docket":"FF51075"}', 'MX and FF dockets');
  ok(F.parseQuery('hello') === null && F.parseQuery('MC 123456789') === null && F.parseQuery('') === null && F.parseQuery('MC 0') === null && F.parseQuery("1'; drop") === null,
     'anything else is refused (nothing odd ever reaches a query)');

  // ═══ The report ══════════════════════════════════════════════════════════
  let r = F.buildReport(raw(1111111), { national: NATIONAL, now: NOW });
  ok(r.found && r.verdict === 'ok' && r.flags.length === 0, 'a clean carrier: no problems found', JSON.stringify(r.flags));
  ok(r.name === 'Clean Haul LLC' && r.dockets.join() === 'MC111111' && r.phone === '(717) 555-1234' && r.email === 'ops@cleanhaul.com' && r.address === '10 Main St · Lancaster, PA · 17601',
     'names, numbers and contact details, tidied up', `${r.name} ${r.phone} ${r.address}`);
  ok(r.usdotStatus === 'Active' && r.usdotAdded === '2018-01-05' && r.mcs150 === '2026-03-01' && r.powerUnits === 12 && r.drivers === 14 && r.safetyRating === 'Satisfactory' && r.operation === 'Interstate',
     'registration: USDOT status and dates, fleet, safety rating');
  ok(r.authority.activeCarrier && r.authority.firstGranted === '2018-03-01' && r.insurance.required === 750000 && r.insurance.onFile === 1000000,
     'authority active since 2018; $1,000,000 liability on file, $750,000 required');
  ok(r.insurance.policies.length === 1 && r.insurance.policies[0].insurer === 'Good Mutual' && r.insurance.ending.length === 0,
     'an insurance filing listed once; a "replaced" filing ending isn’t a cancellation');
  ok(r.inspections.vehicle.n === 24 && r.inspections.vehicle.oos === 4 && r.inspections.driver.n === 35 && r.inspections.driver.oos === 1 && r.inspections.vehicle.national === 0.226,
     'out-of-service rates by FMCSA’s inspection levels (vehicle I/II/V/VI, driver I/II/III/VI), with the U.S. average');
  ok(r.crashes.total === 2 && r.crashes.tow === 2 && r.crashes.fatal === 0, 'crashes counted by severity');

  const flag = (rep, code) => rep.flags.find((f) => f.code === code);
  r = F.buildReport(raw(2222222, { authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: ymdFrom(-28) }], censusRow: { add_date: ymdFrom(-45), mcs150_date: ymdFrom(-45) } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && flag(r, 'new_authority') && /granted 28 days ago/.test(flag(r, 'new_authority').text) && /fraud risk/.test(flag(r, 'new_authority').text),
     'authority granted 28 days ago: check before booking (new carriers are a fraud risk)', JSON.stringify(r.flags));
  r = F.buildReport(raw(2222223, { authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20180301' }], censusRow: { add_date: ymdFrom(-60) } }), { national: NATIONAL, now: NOW });
  ok(flag(r, 'new_usdot') && /registered 60 days ago/.test(flag(r, 'new_usdot').text), 'a USDOT number registered 60 days ago: flagged too');

  r = F.buildReport(raw(3333333, { authority: [{ docket_number: 'MC333333', usdot_number: '3333333', op_auth_type: 'Broker of Property (Except Household Goods)', op_auth_status: 'Active', min_cov_amount: '0', bipd_file: '0', bond_req: 'Y', bond_file: 'Y' }], authHistory: [] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && flag(r, 'broker_only') && flag(r, 'broker_only').level === 'warn' && /broker, not a carrier/.test(flag(r, 'broker_only').text) && !r.flags.some((f) => f.level === 'stop'),
     'licensed as a broker only: “check before booking”, saying they’re a broker (it said “don’t book”)', JSON.stringify(r.flags));
  const BROKER = (dot) => [{ docket_number: 'MC' + dot, usdot_number: String(dot), op_auth_type: 'Broker of Property (Except Household Goods)', op_auth_status: 'Active', min_cov_amount: '0', bipd_file: '0', bond_req: 'Y', bond_file: 'Y' }];
  r = F.buildReport(raw(3333336, { authority: BROKER(3333336), authHistory: [], inspections: [], crashes: [], censusRow: { add_date: '20150101' } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && !flag(r, 'no_inspections'), '…no “no roadside inspections” note for a broker (they don’t run trucks)', JSON.stringify(r.flags.map((f) => f.code)));
  r = F.buildReport(raw(3333337, { authority: BROKER(3333337), authHistory: [], censusRow: { status_code: 'I' } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'usdot_inactive') && flag(r, 'broker_only').level === 'warn', 'a broker whose USDOT number is inactive: “don’t book” (something severe)', JSON.stringify(r.flags.map((f) => f.code)));
  r = F.buildReport(raw(3333338, { authority: BROKER(3333338), authHistory: [], oos: [{ oos_date: '2026-11-10', oos_reason: 'Imminent Hazard' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'oos_order'), 'a broker with an out-of-service order: “don’t book”');
  r = F.buildReport(raw(3333334, { authority: [], authHistory: [] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'no_authority'), 'no for-hire authority at all: don’t book');
  r = F.buildReport(raw(3333335, { authority: [{ docket_number: 'MC33', usdot_number: '3333335', op_auth_type: PROPERTY, op_auth_status: 'Inactive', min_cov_amount: '750000', bipd_file: '0' }],
    authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Inactive', reason: 'Involuntary Suspension - insurance cancellation effective; no active insurance meeting minimum coverage on file', status_change_date: ymdFrom(-10) },
      { op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20200101' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && /No active operating authority: Involuntary Suspension - insurance cancellation effective/.test(flag(r, 'authority_inactive').text),
     'authority suspended 10 days ago: don’t book, with FMCSA’s reason', flag(r, 'authority_inactive') && flag(r, 'authority_inactive').text);
  ok(r.insurance.required === 750000 && r.insurance.onFile === 0 && !flag(r, 'insurance_short'),
     '…the $750,000 it required still shown beside the $0 on file (one stop reason, not two)', JSON.stringify(r.insurance));
  r = F.buildReport(raw(3333336, { authority: [{ docket_number: 'MC36', usdot_number: '3333336', op_auth_type: PROPERTY, op_auth_status: 'Pending', min_cov_amount: '750000', bipd_file: '0' }], authHistory: [] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'authority_pending'), 'authority still pending: don’t book');

  r = F.buildReport(raw(4444444, { oos: [{ oos_date: '2026-11-10', oos_reason: 'Unsatisfactory = Unfit', status: 'ACTIVE' }, { oos_date: '2023-01-02', oos_reason: 'Imminent Hazard', rescind_date: '2023-02-01' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && r.flags.filter((f) => f.code === 'oos_order').length === 1 && /since Nov 10, 2026: Unsatisfactory = Unfit/.test(flag(r, 'oos_order').text),
     'an out-of-service order in effect: don’t book (a lifted one isn’t flagged)');
  ok(r.usdotStatus === 'Out of service' && !flag(r, 'usdot_inactive'), 'with an out-of-service order in effect the USDOT status reads “Out of service”, as on SAFER (said once, by the order)', r.usdotStatus);
  r = F.buildReport(raw(4444450, { authority: [{ docket_number: 'MX1000469', usdot_number: '4444450', op_auth_type: 'Mexico Domiciled Motor Carrier of Property (Except Household Goods)',
    op_auth_status: 'Active', min_cov_amount: '0', bipd_file: '0' }], insurance: [] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && flag(r, 'insurance_none') && /No liability insurance on file with FMCSA, and no minimum is listed/.test(flag(r, 'insurance_none').text) && !flag(r, 'insurance_short'),
     'active, $0 liability on file and no minimum listed (MX 1000469): check before booking', JSON.stringify(r.flags));
  r = F.buildReport(raw(4444451, { authority: [{ docket_number: 'MX1000470', usdot_number: '4444451', op_auth_type: 'Mexico Domiciled Motor Carrier of Property (Except Household Goods)',
    op_auth_status: 'Active', min_cov_amount: '0', bipd_file: '0' }] }), { national: NATIONAL, now: NOW });
  ok(!flag(r, 'insurance_none'), '…but a liability filing on file counts, even with $0 on the authority record');
  r = F.buildReport(raw(4444452, { orders: [
    { docket_number: 'MC444445', usdot_number: '4444452', op_auth_type: PROPERTY, order1_serve_date: ymdFrom(-2), order1_type_desc: 'Operating Authority Involuntary Suspension Notice', order1_effective_date: ymdFrom(28) },
    { docket_number: 'MC444445', usdot_number: '4444452', op_auth_type: PROPERTY, order1_serve_date: '20250102', order1_type_desc: 'Operating Authority Involuntary Suspension Notice', order1_effective_date: '20250201' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && flag(r, 'suspension_notice') && flag(r, 'suspension_notice').text === 'FMCSA served notice on Nov 11, 2026 that their operating authority will be suspended on Dec 11, 2026 unless they resolve it.'
     && r.flags.filter((f) => f.code === 'suspension_notice').length === 1,
     'a suspension notice still to take effect: check before booking (one already past isn’t flagged)', JSON.stringify(r.flags));
  ok(r.suspensionOrders.length === 2 && r.suspensionOrders[0].effective === '2026-12-11' && !r.suspensionOrders[0].voluntary, '…and both notices are in the report, newest first');
  r = F.buildReport(raw(4444453, { orders: [{ usdot_number: '4444453', order1_serve_date: ymdFrom(-1), order1_type_desc: 'Notice Of Operating Authority Voluntary Suspension', order1_effective_date: ymdFrom(30) }] }), { national: NATIONAL, now: NOW });
  ok(flag(r, 'suspension_notice') && flag(r, 'suspension_notice').text === 'They’ve asked FMCSA to suspend their operating authority on Dec 13, 2026.', 'a voluntary suspension asked for: said so');
  r = F.buildReport(raw(4444445, { authority: [{ docket_number: 'MC45', usdot_number: '4444445', op_auth_type: PROPERTY, op_auth_status: 'Active', min_cov_amount: '750000', bipd_file: '300000' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && /\$300,000, below the \$750,000 required/.test(flag(r, 'insurance_short').text), 'liability on file below what’s required: don’t book');
  r = F.buildReport(raw(4444446, { insHistory: [{ ins_type_code: '1', ins_type_desc: 'BIPD', filing_status_reason: 'CANCEL', cancl_effective_date: ymdFrom(20), policy_no: 'P-1', insurance_company_name: 'Good Mutual' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && /^Liability insurance with Good Mutual is being cancelled on Dec 3, 2026\. Unless they file new coverage, their authority will be suspended\.$/.test(flag(r, 'insurance_cancelling').text),
     'liability being cancelled in 20 days: check before booking', flag(r, 'insurance_cancelling') && flag(r, 'insurance_cancelling').text);
  r = F.buildReport(raw(4444447, { censusRow: { status_code: 'I' } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'usdot_inactive'), 'an inactive USDOT number: don’t book');
  r = F.buildReport(raw(4444448, { censusRow: { safety_rating: 'U' } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'safety_unsatisfactory'), 'an unsatisfactory safety rating: don’t book');
  r = F.buildReport(raw(4444449, { censusRow: { safety_rating: 'C' } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && flag(r, 'safety_conditional'), 'a conditional safety rating: check before booking');
  r = F.buildReport(raw(5555555, { authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Reinstated - insurance coverage restored', status_change_date: ymdFrom(-40) },
    { op_auth_type: PROPERTY, op_auth_status: 'Inactive', reason: 'Involuntary Suspension', status_change_date: ymdFrom(-60) },
    { op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20190101' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && /suspended in the last year/.test(flag(r, 'recent_suspension').text) && r.authority.recentChanges.length === 2,
     'suspended and reinstated this year: check before booking');
  r = F.buildReport(raw(5555557, { authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Reinstated', status_change_date: ymdFrom(-40) },
    { op_auth_type: PROPERTY, op_auth_status: 'Inactive', reason: 'Revoked', status_change_date: ymdFrom(-60) },
    { op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20190101' }] }), { national: NATIONAL, now: NOW });
  ok(/^Authority was revoked in the last year \([A-Z][a-z]{2} \d{1,2}, \d{4}\) and is active again\.$/.test(flag(r, 'recent_suspension').text),
     'revoked and reinstated: the flag says "revoked" (not "suspended … Revoked")', flag(r, 'recent_suspension').text);
  r = F.buildReport(raw(5555559, { authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Inactive', reason: 'Administrative status adjustment', status_change_date: ymdFrom(-160) },
    { op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20190101' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'ok' && !flag(r, 'recent_suspension') && r.authority.recentChanges.length === 0,
     'FMCSA’s “Administrative status adjustment” (Jun 9, 2026, on thousands of carriers such as Werner) isn’t a suspension', JSON.stringify(r.flags));
  r = F.buildReport(raw(5555560, { censusRow: { status_code: 'I' }, oos: [{ oos_date: '2026-11-10', oos_reason: 'Unsatisfactory = Unfit', status: 'ACTIVE' }] }), { national: NATIONAL, now: NOW });
  ok(r.usdotStatus === 'Inactive' && flag(r, 'usdot_inactive') && r.verdict === 'stop',
     'an inactive USDOT record with an out-of-service order reads “Inactive”, as SAFER shows it (not “Out of service”)', r.usdotStatus);
  ok(r.v === F.REPORT_VERSION && F.REPORT_VERSION >= 2, 'reports carry their format version', String(r.v));
  r = F.buildReport(raw(5555561, { authority: [], authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Inactive', reason: 'Voluntary Suspension', status_change_date: ymdFrom(-1) },
    { op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: '20190101' }] }), { national: NATIONAL, now: NOW });
  ok(flag(r, 'authority_inactive') && /^No active operating authority: Voluntary Suspension \(/.test(flag(r, 'authority_inactive').text) && !flag(r, 'no_authority'),
     'dropped from FMCSA’s authority list after a voluntary suspension: says so (not “no for-hire authority on file”)', JSON.stringify(r.flags.map((f) => f.key)));
  // ═══ Dockets Motus doesn't have: FMCSA's older licensing records, and its website ════
  // MC 1718460 (Nov 18, 2026): Motus had nothing for it, so the check said "no for-hire authority
  // on file" and $0 insurance, while FMCSA's website showed it authorized with $1,000,000.
  const fmt = (iso) => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  const mdy = (days) => { const s = ymdFrom(days); return `${s.slice(4, 6)}/${s.slice(6)}/${s.slice(0, 4)}`; };   // the older records' dates
  const IRON = 4382996;
  const AUTHORIZED = F.parseSafer(SAFER_AUTHORIZED), NOT_AUTHORIZED = F.parseSafer(SAFER_NOT);
  ok(JSON.stringify(AUTHORIZED) === JSON.stringify({ status: 'authorized', authorized: [PROPERTY, PROPERTY_BROKER] }), 'FMCSA’s website: “AUTHORIZED FOR” and the authorities it lists', JSON.stringify(AUTHORIZED));
  ok(NOT_AUTHORIZED && NOT_AUTHORIZED.status === 'not-authorized' && F.parseSafer(saferPage('<b>OUT-OF-SERVICE</b>')).status === 'out-of-service', '…“NOT AUTHORIZED” and “OUT-OF-SERVICE”');
  ok(F.parseSafer('<html><body>Record Not Found</body></html>') === null && F.parseSafer(saferPage('AUTHORIZED FOR: <br><br> For Licensing and Insurance details click here.')) === null,
     '…a page without the status (no such carrier, or the page changed): nothing concluded from it');
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: AUTHORIZED })), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'ok' && !flag(r, 'no_authority') && r.authority.activeCarrier && r.authority.activeBroker && r.legacyDockets.join() === 'MC1718460' && r.dockets.join() === 'MC1718460',
     'MC 1718460, only in FMCSA’s older licensing records: active carrier and broker authority, not “no for-hire authority on file”', JSON.stringify(r.flags));
  ok(r.authority.firstGranted === '2025-05-09' && r.authority.recentChanges.length === 0 && !flag(r, 'recent_suspension'),
     '…granted May 9, 2025; a revocation FMCSA started and then discontinued isn’t a suspension', JSON.stringify(r.authority.recentChanges));
  ok(r.insurance.required === 1000000 && r.insurance.onFile === 1000000 && r.insurance.policies.map((p) => `${p.kind}|${p.insurer}|${p.coverage}|${p.effective}`).join(';')
     === 'Liability (BIPD)|SELECTIVE INSURANCE COMPANY OF SOUTH CAROLINA|1000000|2025-10-14;Surety bond|MERCHANTS BONDING COMPANY ( MUTUAL)|0|2025-05-12',
     '…$1,000,000 liability on file (the older records count in thousands), and the broker’s bond', JSON.stringify(r.insurance.policies));
  ok(r.authority.live === 'authorized' && !r.authority.liveChanged && r.name === 'Iron Road Logistics LLC', '…and FMCSA’s website agrees');
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: NOT_AUTHORIZED })), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && !r.authority.activeCarrier && !r.authority.activeBroker && r.authority.liveChanged && !flag(r, 'broker_only')
     && flag(r, 'authority_inactive') && flag(r, 'authority_inactive').text === 'No active operating authority: FMCSA’s website shows them as not authorized.',
     'the older records say active but FMCSA’s website says NOT AUTHORIZED (like MC 1626751, revoked after May 2026): the website wins, “don’t book”', JSON.stringify(r.flags));
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460')), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && r.authority.activeCarrier && r.authority.live === null && flag(r, 'authority_unconfirmed')
     && /couldn’t be confirmed on FMCSA’s website just now.*Check their FMCSA record before booking/.test(flag(r, 'authority_unconfirmed').text),
     'FMCSA’s website didn’t answer: the older records’ authority, with “check their FMCSA record before booking”', JSON.stringify(r.flags));
  // Insurance in the older records: a filing cancelled since doesn't count
  const cancel = (date, o = {}) => Object.assign({ docket_number: 'MC1718460', policy_no: 'S2734886', effective_date: '10/14/2025', cancl_effective_date: date, cancl_method: 'TERM/CANCL',
    name_company: 'SELECTIVE INSURANCE COMPANY OF SOUTH CAROLINA' }, o);
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: AUTHORIZED, legacyInsHist: [cancel('06/12/2026')] })), { national: NATIONAL, now: NOW });
  ok(r.insurance.onFile === 0 && !r.insurance.policies.some((p) => /^Liability/.test(p.kind)) && r.insurance.cancelledSince && r.insurance.cancelledSince.date === '2026-06-12'
     && !flag(r, 'insurance_short') && flag(r, 'insurance_unpublished') && flag(r, 'insurance_unpublished').level === 'warn' && r.verdict === 'warn'
     && flag(r, 'insurance_unpublished').text === 'FMCSA’s published records don’t show their current liability insurance: the last policy on file (Selective Insurance Company Of South Carolina) was cancelled on Jun 12, 2026. '
       + 'Their authority is still active on FMCSA’s website, so they likely have newer coverage. Get their certificate of insurance before booking.',
     'the older records’ liability, cancelled since (Jun 12, 2026): not on file anymore; authority still active on the website → “get their certificate”, not “don’t book”', JSON.stringify(r.flags));
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: AUTHORIZED, legacyInsHist: [cancel('06/12/2026', { effective_date: '04/03/2025' })] })), { national: NATIONAL, now: NOW });
  ok(r.insurance.onFile === 0 && r.insurance.cancelledSince, '…matched by policy number even when the cancellation is recorded against an earlier filing of it (MC 901679: re-filed May 11, cancelled Jun 12)');
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: AUTHORIZED, legacyInsHist: [cancel('09/30/2025', { effective_date: '04/03/2025', cancl_method: 'CANCEL' })] })), { national: NATIONAL, now: NOW });
  ok(r.insurance.onFile === 1000000 && r.insurance.policies.some((p) => p.policy === 'S2734886') && !r.insurance.cancelledSince && r.verdict === 'ok',
     '…but a cancellation from before the filing on file (the policy was re-filed under its number since) doesn’t touch it');
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: AUTHORIZED, legacyInsHist: [cancel(mdy(20))] })), { national: NATIONAL, now: NOW });
  ok(r.insurance.onFile === 1000000 && r.insurance.ending.length === 1 && r.insurance.ending[0].cancels === ymdFrom(20).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3')
     && flag(r, 'insurance_cancelling') && /being cancelled on/.test(flag(r, 'insurance_cancelling').text), '…a cancellation still to take effect: still on file, and “being cancelled on …”', JSON.stringify(r.insurance.ending));
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: NOT_AUTHORIZED, legacyInsHist: [cancel('06/05/2026')] })), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'authority_inactive') && !flag(r, 'insurance_unpublished'), 'cancelled since, and not authorized on the website: “don’t book” for the authority (no insurance note to add)');
  // The older history
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { legacyRow: { common_stat: 'I', broker_stat: 'N' }, safer: NOT_AUTHORIZED, legacyAuthHist: [
    { docket_number: 'MC1718460', mod_col_1: 'MOTOR PROPERTY COMMON CARRIER', original_action_desc: 'GRANTED', orig_served_date: '05/09/2025', disp_action_desc: 'REVOKED', disp_decided_date: mdy(-30) },
    { docket_number: 'MC1718460', mod_col_1: 'COMMON', original_action_desc: 'REINSTATED', orig_served_date: '06/01/2025', disp_action_desc: 'ADMINISTRATIVE INACTIVATION', disp_decided_date: mdy(-60) }] })), { national: NATIONAL, now: NOW });
  const revokedOn = ymdFrom(-30).replace(/(\d{4})(\d{2})(\d{2})/, '$1-$2-$3');
  ok(r.verdict === 'stop' && !r.authority.liveChanged && flag(r, 'authority_inactive') && flag(r, 'authority_inactive').text === `No active operating authority: Revoked (${fmt(revokedOn)}).`
     && r.authority.recentChanges.length === 1 && r.authority.firstGranted === '2025-05-09',
     'revoked a month ago in the older records: says so, with the date; FMCSA’s “administrative inactivation” isn’t counted as a change', JSON.stringify(r.authority.recentChanges));
  // Each docket from one place: Motus when it has it
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { authority: [{ docket_number: 'MC1718460', usdot_number: String(IRON), op_auth_type: PROPERTY, op_auth_status: 'Inactive', min_cov_amount: '750000', bipd_file: '0' }] })),
    { national: NATIONAL, now: NOW });
  ok(!r.authority.activeCarrier && r.legacyDockets.length === 0 && flag(r, 'authority_inactive') && !r.insurance.policies.length,
     'a docket Motus has comes from Motus (it’s newer), never the older records');
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { legacyCarrier: null })), { national: NATIONAL, now: NOW });
  ok(r.missing.includes('authority') && !flag(r, 'no_authority') && flag(r, 'incomplete') && r.verdict === 'warn',
     'Motus has nothing and the older records didn’t load: the authority is unknown (“incomplete”), never “no authority”', JSON.stringify(r.flags));
  r = F.buildReport(raw(IRON, legacyOnly(IRON, 'MC1718460', { safer: AUTHORIZED, legacyInsurance: null, legacyAuthHist: null })), { national: NATIONAL, now: NOW });
  ok(r.missing.includes('insurance') && r.missing.includes('authHistory') && flag(r, 'incomplete') && r.authority.activeCarrier, '…its insurance filings or history didn’t load: those are unknown too');
  // FMCSA's website over the published data
  r = F.buildReport(raw(5555570, { authority: [], authHistory: [], insurance: [], safer: AUTHORIZED }), { national: NATIONAL, now: NOW });
  ok(r.authority.activeCarrier && r.authority.activeBroker && r.authority.liveChanged && !flag(r, 'no_authority') && r.verdict !== 'stop',
     'authority FMCSA’s website lists that the published data hasn’t got at all: active', JSON.stringify(r.flags));
  r = F.buildReport(raw(5555571, { safer: { status: 'out-of-service', authorized: [] } }), { national: NATIONAL, now: NOW });
  ok(r.usdotStatus === 'Out of service' && flag(r, 'oos_live') && !r.authority.activeCarrier && r.verdict === 'stop',
     'out of service on FMCSA’s website: “don’t book”, before the out-of-service list has the order', JSON.stringify(r.flags));
  r = F.buildReport(raw(5555572, { safer: F.parseSafer(saferPage('AUTHORIZED FOR: <br> Motor Carrier of Property (Except Household Goods) <br><br> For Licensing and Insurance details click here.')) }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'ok' && !r.authority.liveChanged && r.authority.activeCarrier && !r.authority.activeBroker && r.flags.length === 0,
     'a carrier Motus has, confirmed on the website: no change, no extra notes', JSON.stringify(r.flags));
  r = F.buildReport(raw(5555573, { safer: AUTHORIZED }), { national: NATIONAL, now: NOW });
  ok(r.authority.activeBroker && r.authority.liveChanged && flag(r, 'also_broker'), '…broker authority the website lists and Motus doesn’t: added');

  r = F.buildReport(raw(5555558, { censusRow: { legal_name: "HICKMAN'S YY LOGISTICS LLC", dba_name: "O'NEIL & CRST EXPRESS", phy_street: '400 ST GEORGE HWY' } }), { national: NATIONAL, now: NOW });
  ok(r.name === "Hickman's YY Logistics LLC" && r.dba === "O'Neil & CRST Express" && /^400 St George Hwy · /.test(r.address),
     "names: \"Hickman's\" (not \"Hickman'S\"), \"YY\" and \"CRST\" kept as initials, \"O'Neil\"; the street stays \"St … Hwy\"", JSON.stringify([r.name, r.dba, r.address]));
  r = F.buildReport(raw(5555556, { inspections: [{ insp_level_id: '1', v_oos: true, d_oos: true, n: '6' }, { insp_level_id: '1', v_oos: false, d_oos: false, n: '4' }] }), { national: NATIONAL, now: NOW });
  ok(flag(r, 'vehicle_oos_high') && /60% of inspections \(U\.S\. average 23%\)/.test(flag(r, 'vehicle_oos_high').text) && flag(r, 'driver_oos_high'),
     'trucks and drivers put out of service far more than the U.S. average: flagged', JSON.stringify(r.flags.map((f) => f.text)));
  r = F.buildReport(raw(5555557, { inspections: [{ insp_level_id: '1', v_oos: true, d_oos: true, n: '2' }] }), { national: NATIONAL, now: NOW });
  ok(!flag(r, 'vehicle_oos_high'), 'too few inspections to judge: not flagged');
  r = F.buildReport(raw(5555558, { censusRow: { mcs150_date: '20231001' } }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && flag(r, 'mcs150_old'), 'registration not updated in over two years: check');
  r = F.buildReport(raw(5555559, { authority: [{ docket_number: 'MC59', usdot_number: '5555559', op_auth_type: PROPERTY, op_auth_status: 'Active', min_cov_amount: '750000', bipd_file: '1000000' },
    { docket_number: 'MC59', usdot_number: '5555559', op_auth_type: 'Broker of Property (Except Household Goods)', op_auth_status: 'Active', min_cov_amount: '0', bipd_file: '1000000' }] }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'ok' && flag(r, 'also_broker') && flag(r, 'also_broker').level === 'info', 'also a broker: a note, not a warning');
  r = F.buildReport({ dot: '6666666', census: [], authority: [], authHistory: [], insurance: [], insHistory: [], orders: [], oos: [], inspections: [], crashes: [] }, { now: NOW });
  ok(!r.found && r.verdict === 'stop' && flag(r, 'not_found'), 'nothing on file: not found');
  r = F.buildReport(Object.assign(raw(7777777), { inspections: null, crashes: null }), { national: NATIONAL, now: NOW });
  ok(r.missing.join() === 'inspections,crashes' && r.inspections === null && r.found, 'a part that didn’t load is named, the rest still shows');
  ok(r.verdict === 'warn' && flag(r, 'incomplete').text === 'Part of FMCSA’s records didn’t load (inspections and crashes), so this check isn’t complete. Check again before booking.',
     '…and the check is never “No problems found” then', JSON.stringify(r.flags));
  r = F.buildReport(Object.assign(raw(7777778), { oos: null }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && r.flags.length === 1 && /didn’t load \(out-of-service orders\)/.test(flag(r, 'incomplete').text),
     'out-of-service orders didn’t load: “check before booking”, even for a clean carrier (an order could be hiding there)');
  r = F.buildReport(Object.assign(raw(7777779), { insurance: null, insHistory: null, authHistory: null }), { national: NATIONAL, now: NOW });
  ok(/\(authority history, insurance filings and insurance cancellations\)/.test(flag(r, 'incomplete').text), 'several parts: listed in plain words', flag(r, 'incomplete').text);
  r = F.buildReport(Object.assign(raw(7777780), { census: null, authority: null }), { national: NATIONAL, now: NOW });
  ok(r.unavailable === true, 'neither the registration nor the authority loaded: FMCSA isn’t answering (not “no such carrier”)');
  r = F.buildReport(Object.assign(raw(7777781), { census: null }), { national: NATIONAL, now: NOW });
  ok(!r.unavailable && r.found && r.verdict === 'warn' && r.name === 'Clean Haul LLC', 'only the registration missing: the report, marked incomplete');
  r = F.buildReport(Object.assign(raw(7777783), { authority: null }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'warn' && !flag(r, 'no_authority') && !flag(r, 'insurance_short') && flag(r, 'incomplete') && r.found,
     'the authority part didn’t load: unknown isn’t “no authority, don’t book”', JSON.stringify(r.flags.map((f) => f.code)));
  r = F.buildReport(Object.assign(raw(7777784, { oos: [{ oos_date: '2026-11-10', oos_reason: 'Imminent Hazard' }] }), { inspections: null }), { national: NATIONAL, now: NOW });
  ok(r.verdict === 'stop' && flag(r, 'oos_order') && flag(r, 'incomplete'), 'what did load still counts: an out-of-service order is “don’t book” even with inspections missing');
  r = F.buildReport(raw(7777782), { national: NATIONAL, now: NOW });
  ok(r.unavailable === false && r.missing.length === 0 && r.verdict === 'ok', 'everything loaded: complete');

  // ═══ The open-data queries ═══════════════════════════════════════════════
  const calls = [];
  let answer = () => [];
  let website = null;   // FMCSA's website (SAFER): the page it sends, or null when it doesn't answer
  const fakeFetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (/^https:\/\/safer\.fmcsa\.dot\.gov\//.test(url)) return website == null ? { ok: false, status: 503, text: async () => '' } : { ok: true, status: 200, text: async () => website };
    const body = answer(url, opts);
    return { ok: true, status: 200, json: async () => body };
  };
  const ds = (url) => (url.match(/resource\/([a-z0-9-]+)\.json/) || [null, 'safer'])[1];
  const socrata = () => calls.filter((c) => /data\.transportation\.gov/.test(c.url));
  const param = (url, k) => new URL(url).searchParams.get(k);
  answer = (url) => (ds(url) === F.DS.authority ? [{ usdot_number: '80806' }] : []);
  ok((await F.resolveDot({ docket: 'MC135797' }, { fetchImpl: fakeFetch })) === '80806' && param(calls[0].url, '$where') === "docket_number='MC135797'",
     'an MC number is looked up in the authority records');
  calls.length = 0;
  answer = (url) => (ds(url) === F.DS.census ? [{ dot_number: '4587322' }] : []);
  ok((await F.resolveDot({ docket: 'MC87672135' }, { fetchImpl: fakeFetch })) === '4587322' && calls.length === 2 && /docket1='87672135'/.test(param(calls[1].url, '$where')),
     '…then in the census when there’s no authority record');
  // FMCSA's data can take seconds a request: both lists are asked at once
  calls.length = 0;
  let releaseAuthority;
  const held = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (ds(url) === F.DS.authority) { await new Promise((r) => { releaseAuthority = r; }); return { ok: true, status: 200, json: async () => [] }; }
    return { ok: true, status: 200, json: async () => [{ dot_number: '4587322' }] };
  };
  const resolving = F.resolveDot({ docket: 'MC87672135' }, { fetchImpl: held });
  await new Promise((r) => setTimeout(r, 30));
  const bothAsked = calls.length === 2 && ds(calls[1].url) === F.DS.census;
  releaseAuthority();
  ok(bothAsked && (await resolving) === '4587322', 'an MC number: the authority records and the census are asked at once, not one after the other');
  let censusAnswered = false;
  const slowCensus = async (url) => {
    if (ds(url) === F.DS.census) { await new Promise((r) => setTimeout(r, 300)); censusAnswered = true; return { ok: true, status: 200, json: async () => [] }; }
    return { ok: true, status: 200, json: async () => [{ usdot_number: '80806' }] };
  };
  ok((await F.resolveDot({ docket: 'MC135797' }, { fetchImpl: slowCensus })) === '80806' && !censusAnswered, '…an authority match doesn’t wait for the census');
  const authorityDown = async (url) => (ds(url) === F.DS.authority ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => [{ dot_number: '4587322' }] });
  let viaCensus = null;
  try { viaCensus = await F.resolveDot({ docket: 'MC87672135' }, { fetchImpl: authorityDown }); } catch (e) { viaCensus = e.message; }
  ok(viaCensus === '4587322', '…the census still finds it while the authority records are down', String(viaCensus));
  const censusDown = async (url) => (ds(url) === F.DS.census ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => [] });
  let unsure = '';
  try { await F.resolveDot({ docket: 'MC5550001' }, { fetchImpl: censusDown }); } catch (e) { unsure = e.message; }
  ok(unsure === F.DS.census + ' answered 503', '…and “not found” only when both lists answered (otherwise FMCSA isn’t answering)', unsure);
  calls.length = 0;
  process.env.SOCRATA_APP_TOKEN = 'app-token';
  answer = () => [];
  const infos = [], realLog = console.log;   // the module's log lines, apart from this test's PASS/FAIL lines
  console.log = (...a) => (/^\[fmcsa\]/.test(String(a[0])) ? infos.push(a.join(' ')) : realLog(...a));
  await F.fetchCarrier('80806', { fetchImpl: fakeFetch });
  ok(socrata().length === 11 && socrata().every((c) => c.opts.headers['X-App-Token'] === 'app-token') && new Set(socrata().map((c) => ds(c.url))).size === 11,
     'a check asks eleven datasets at once (Motus’s and the older licensing records), with the app token when one is set', String(socrata().length));
  ok(calls.filter((c) => ds(c.url) === 'safer').length === 1 && calls.find((c) => ds(c.url) === 'safer').url === 'https://safer.fmcsa.dot.gov/query.asp?searchtype=ANY&query_type=queryCarrierSnapshot&query_param=USDOT&query_string=80806'
     && !(calls.find((c) => ds(c.url) === 'safer').opts.headers || {})['X-App-Token'], '…and FMCSA’s website once, for the authority status it shows today (without the app token)');
  ok(!calls.some((c) => [F.DS.legacyInsurance, F.DS.legacyInsHist].includes(ds(c.url))), '…the older insurance filings only for dockets only the older records have (none here)');
  ok(infos.length === 1 && /accepted SOCRATA_APP_TOKEN/.test(infos[0]), 'the function log says once that the token was accepted (eleven requests, one line)', infos.join(' | '));
  ok(calls.some((c) => ds(c.url) === F.DS.inspections && /count\(\*\)/.test(param(c.url, '$select')) && param(c.url, '$group')), 'inspections are totalled by FMCSA, not downloaded');
  // A token FMCSA doesn't accept (mistyped, revoked) is refused on every request: 403, "Invalid app_token specified"
  const warnings = [], realWarn = console.warn;
  console.warn = (...a) => warnings.push(a.join(' '));
  process.env.SOCRATA_APP_TOKEN = 'mistyped-token';
  const refusing = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (opts.headers['X-App-Token']) return { ok: false, status: 403, json: async () => ({ code: 'permission_denied', error: true, message: 'Invalid app_token specified' }) };
    return { ok: true, status: 200, json: async () => (ds(url) === F.DS.census ? [{ dot_number: '80806' }] : []) };
  };
  calls.length = 0;
  let rawT = await F.fetchCarrier('80806', { fetchImpl: refusing });
  ok(Object.keys(F.PARTS).length === 9 && Object.keys(F.PARTS).every((p) => Array.isArray(rawT[p])) && rawT.census.length === 1,
     'a token FMCSA refuses doesn’t stop the check: every part still loads', JSON.stringify(rawT));
  ok(socrata().length === 22 && socrata().filter((c) => c.opts.headers['X-App-Token'] === 'mistyped-token').length === 11,
     '…each refused request is asked again without the token', String(socrata().length));
  calls.length = 0;
  rawT = await F.fetchCarrier('80806', { fetchImpl: refusing });
  ok(socrata().length === 11 && socrata().every((c) => !('X-App-Token' in c.opts.headers)) && rawT.census.length === 1,
     '…and after that it isn’t sent at all, so checks don’t make every request twice');
  ok(warnings.length === 1 && /refused SOCRATA_APP_TOKEN/.test(warnings[0]) && /Check the token in Netlify/.test(warnings[0]),
     'one warning in the function log, saying to check the token', warnings.join(' | '));
  F._internal.resetToken();
  infos.length = 0;
  calls.length = 0;
  await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: refusing });
  ok(calls.length === 2 && infos.length === 0, '…and it never says the token was accepted', infos.join(' | '));
  // Refused even without the token: not the token's fault, so it fails as before and the token stays
  F._internal.resetToken();
  warnings.length = 0;
  process.env.SOCRATA_APP_TOKEN = 'good-token';
  const forbidden = async (url, opts = {}) => { calls.push({ url, opts }); return { ok: false, status: 403, json: async () => ({}) }; };
  calls.length = 0;
  let err403 = '';
  try { await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: forbidden }); } catch (e) { err403 = e.message; }
  ok(err403 === F.DS.census + ' answered 403' && calls.length === 2 && warnings.length === 0,
     'a refusal that isn’t the token’s fault still fails, with no warning about the token', err403);
  answer = () => [];
  calls.length = 0;
  await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: fakeFetch });
  ok(calls[0].opts.headers['X-App-Token'] === 'good-token' && infos.length === 1, '…and the token is still sent afterwards (and accepted)', infos.join(' | '));
  // Pasted with a space or a line break around it, or with a character no header can carry
  process.env.SOCRATA_APP_TOKEN = '  good-token\n';
  calls.length = 0;
  await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: fakeFetch });
  ok(calls[0].opts.headers['X-App-Token'] === 'good-token', 'spaces or a line break pasted around the token are dropped');
  process.env.SOCRATA_APP_TOKEN = 'good​token';
  calls.length = 0;
  await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: fakeFetch });
  ok(calls.length === 1 && !('X-App-Token' in calls[0].opts.headers) && warnings.length === 1 && /characters a token doesn/.test(warnings[0]),
     'a token with a character no header can carry (a zero-width space from a copy: fetch would throw on every request) isn’t sent, and the log says so', warnings.join(' | '));
  delete process.env.SOCRATA_APP_TOKEN;
  infos.length = 0;
  calls.length = 0;
  await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: fakeFetch });
  ok(!('X-App-Token' in calls[0].opts.headers) && infos.length === 0, 'no token set: nothing sent, and nothing said about one');
  console.warn = realWarn;
  console.log = realLog;
  F._internal.resetToken();
  calls.length = 0;
  answer = (url) => (/vehicle_oos_total/.test(param(url, '$select')) ? [{ oos: false, n: '774' }, { oos: true, n: '226' }] : [{ oos: false, n: '939' }, { oos: true, n: '61' }]);
  const nat = await F.nationalAverages({ fetchImpl: fakeFetch });
  ok(Math.abs(nat.vehicle - 0.226) < 1e-9 && Math.abs(nat.driver - 0.061) < 1e-9, 'national averages from the same inspections');
  let threw = false;
  try { await F.fetchCarrier("1' OR '1'='1", { fetchImpl: fakeFetch }); } catch (e) { threw = true; }
  ok(threw, 'only digits ever go into a query');
  const fail503 = { ok: false, status: 503, json: async () => ({}) };
  let failsLeft = { [F.DS.insurance]: 1 };
  const flaky = async (url, opts) => {
    calls.push({ url, opts });
    const d = ds(url);
    if (failsLeft[d] > 0) { failsLeft[d]--; return fail503; }
    return { ok: true, status: 200, json: async () => (d === F.DS.insurance ? [{ ins_type_code: '1' }] : []) };
  };
  calls.length = 0;
  let rawF = await F.fetchCarrier('80806', { fetchImpl: flaky });
  ok(socrata().length === 12 && rawF.insurance && rawF.insurance.length === 1, 'a part that fails is asked again once (FMCSA’s data has slow spells)', String(socrata().length));
  calls.length = 0;
  failsLeft = { [F.DS.oos]: 5 };
  rawF = await F.fetchCarrier('80806', { fetchImpl: flaky });
  ok(rawF.oos === null && socrata().length === 12 && Array.isArray(rawF.census), '…twice at most; then that part is reported missing');
  calls.length = 0;
  threw = false;
  try { await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: fakeFetch, deadline: NOW + 200 }); } catch (e) { threw = /out of time/.test(e.message); }
  ok(threw && calls.length === 0, 'out of time: no new request (a check has to finish inside the function’s limit)');
  let seenTimeout = null;
  await F.soql(F.DS.census, { $limit: 1 }, { fetchImpl: async (u, o) => { seenTimeout = o.signal; return { ok: true, status: 200, json: async () => [] }; }, deadline: NOW + 3000, timeoutMs: 5000 });
  ok(seenTimeout && !seenTimeout.aborted, 'a request gets what’s left of the budget');

  // ═══ Monitoring: facts, changes, verdicts ════════════════════════════════
  calls.length = 0;
  answer = (url) => {
    const d = ds(url);
    if (d === F.DS.authority) return [
      { usdot_number: '1', op_auth_type: PROPERTY, op_auth_status: 'Active', min_cov_amount: '750000', bipd_file: '1000000' },
      { usdot_number: '2', op_auth_type: PROPERTY, op_auth_status: 'Inactive', min_cov_amount: '750000', bipd_file: '0' },
      { usdot_number: '3', op_auth_type: PROPERTY, op_auth_status: 'Active', min_cov_amount: '750000', bipd_file: '500000' }];
    if (d === F.DS.insHistory) return [
      { usdot_number: '1', ins_type_code: '1', filing_status_reason: 'CANCEL', cancl_effective_date: ymdFrom(10), policy_no: 'P1', insurance_company_name: 'Good Mutual' },
      { usdot_number: '1', ins_type_code: '1', filing_status_reason: 'TERM/REPL', cancl_effective_date: ymdFrom(12), policy_no: 'P0' }];
    if (d === F.DS.oos) return [{ dot_number: '3', oos_date: '2026-11-12', oos_reason: 'Imminent Hazard' }];
    if (d === F.DS.census) return [{ dot_number: '1', status_code: 'A', safety_rating: 'S' }, { dot_number: '2', status_code: 'A' }, { dot_number: '3', status_code: 'A', safety_rating: 'C' }];
    if (d === F.DS.orders) return [{ usdot_number: '1', order1_serve_date: ymdFrom(-2), order1_type_desc: 'Operating Authority Involuntary Suspension Notice', order1_effective_date: ymdFrom(28) }];
    return [];
  };
  const facts = await F.monitorFacts(['1', '2', '3', '3'], { fetchImpl: fakeFetch });
  const ordersCall = calls.find((c) => ds(c.url) === F.DS.orders);
  ok(ordersCall && /order1_effective_date >= '20261113'/.test(param(ordersCall.url, '$where')) && facts['1'].suspensions.length === 1 && facts['1'].suspensions[0].effective === '2026-12-11'
     && facts['2'].suspensions.length === 0, 'the daily check reads suspension notices still to take effect', ordersCall && param(ordersCall.url, '$where'));
  ok(socrata().length === 6 && socrata().every((c) => /in \('(0{7})?1','(0{7})?2','(0{7})?3'\)/.test(param(c.url, '$where'))), 'one batch: six queries for all the carriers (each once; the older records by 8-digit USDOT number)', String(socrata().length));
  ok(calls.filter((c) => ds(c.url) === 'safer').map((c) => c.url.split('=').pop()).sort().join() === '1,2,3', '…and FMCSA’s website once per carrier (it didn’t answer here, so the data’s facts stand)');
  ok(facts['1'].authority === 'Active' && facts['1'].cancels.length === 1 && facts['1'].cancels[0].cancels === '2026-11-23' && !facts['1'].insuranceShort,
     'carrier 1: active, a real cancellation in 10 days (the replaced filing is ignored)');
  ok(facts['2'].authority === 'Inactive' && facts['3'].insuranceShort && facts['3'].oos.length === 1 && facts['3'].safetyRating === 'Conditional', 'carriers 2 and 3: inactive; short on insurance with an out-of-service order');
  calls.length = 0;
  let batchFails = 1;
  const flakyBatch = async (url, opts) => {
    if (ds(url) === F.DS.authority && batchFails > 0) { batchFails--; calls.push({ url, failed: true }); return fail503; }
    return fakeFetch(url, opts);
  };
  let facts2 = await F.monitorFacts(['1', '2', '3'], { fetchImpl: flakyBatch, retryDelayMs: 0 });
  ok(socrata().length === 7 && facts2['1'] && facts2['1'].authority === 'Active' && facts2['2'].authority === 'Inactive', 'a batch query that fails once is asked again', String(socrata().length));
  batchFails = 2;
  facts2 = await F.monitorFacts(['1', '2', '3'], { fetchImpl: flakyBatch, retryDelayMs: 0 });
  ok(Object.keys(facts2).length === 0, '…a batch FMCSA can’t answer twice: its carriers are left out, never reported as “authority gone”');
  const many = Array.from({ length: 150 }, (_, k) => String(k + 1));
  facts2 = await F.monitorFacts(many, { retryDelayMs: 0, fetchImpl: async (url, opts) => (ds(url) === F.DS.census && /'150'/.test(param(url, '$where')) ? fail503 : fakeFetch(url, opts)) });
  ok(Object.keys(facts2).length === 100 && facts2['100'] && !facts2['101'] && !facts2['150'], '…only that batch’s carriers: the other batch is checked');
  const isoAgo = (days) => new Date(NOW - days * 86400000).toISOString().slice(0, 10);
  const fine = { authority: 'Active', cancels: [], oos: [], usdotStatus: 'Active', safetyRating: null };
  ok(F.factsVerdict({}) === null && F.factsVerdict(null) === null, 'no facts yet (FMCSA didn’t answer when saved): “not checked yet”, never “don’t book”');
  ok(F.factsVerdict(Object.assign({}, fine, { granted: isoAgo(28) })) === 'warn' && F.factsVerdict(Object.assign({}, fine, { usdotAdded: isoAgo(60), granted: isoAgo(100) })) === 'warn'
     && F.factsVerdict(Object.assign({}, fine, { granted: isoAgo(100), usdotAdded: isoAgo(400) })) === 'ok', 'a new carrier is “check” on the saved list too, until it’s past 90 days (180 for the USDOT number)');
  ok(F.factsVerdict(facts['1']) === 'warn' && F.factsVerdict(facts['2']) === 'stop' && F.factsVerdict(facts['3']) === 'stop' && F.factsVerdict({ authority: 'Active', cancels: [], oos: [], usdotStatus: 'Active' }) === 'ok',
     'saved-list status from the facts');
  ok(!('broker' in facts['1']) && !('brokerStatus' in facts['1']) && !('brokerStatus' in facts['2']), 'carriers’ saved facts keep their shape (no broker key without an active broker authority)');
  // A broker on the watch list
  const brokerFetch = async (url) => {
    const d = ds(url);
    const rowsFor = d === F.DS.authority ? [{ usdot_number: '4', op_auth_type: 'Broker of Property (Except Household Goods)', op_auth_status: 'Active', min_cov_amount: '0', bipd_file: '0' }]
      : d === F.DS.census ? [{ dot_number: '4', status_code: 'A' }] : [];
    return { ok: true, status: 200, json: async () => rowsFor };
  };
  const brokerFacts = (await F.monitorFacts(['4'], { fetchImpl: brokerFetch }))['4'];
  ok(brokerFacts && brokerFacts.authority === 'None' && brokerFacts.broker === 'Active' && F.factsVerdict(brokerFacts) === 'warn',
     'a broker on the saved list: “check before booking”, not “don’t book”', JSON.stringify(brokerFacts));
  ok(F.factsVerdict(Object.assign({}, brokerFacts, { usdotStatus: 'Inactive' })) === 'stop' && F.factsVerdict(Object.assign({}, brokerFacts, { oos: [{ date: '2026-11-10', reason: 'Imminent Hazard' }] })) === 'stop',
     '…“don’t book” only for something severe (USDOT inactive, an out-of-service order)');
  const lapsed = F.diffFacts(brokerFacts, Object.assign({}, brokerFacts, { broker: undefined }), 'Fast Lane Brokerage LLC');
  ok(lapsed.length === 1 && lapsed[0].kind === 'authority' && lapsed[0].text === 'Fast Lane Brokerage LLC: broker authority is no longer active. Don’t book with them until it’s active again.',
     'a watched broker’s authority lapses: an alert', JSON.stringify(lapsed));
  ok(F.diffFacts(brokerFacts, brokerFacts, 'Fast Lane Brokerage LLC').length === 0, '…and nothing while it stays active');
  const before = { authority: 'Active', insuranceShort: false, cancels: [], oos: [], usdotStatus: 'Active', safetyRating: 'Satisfactory', onFile: 1000000, required: 750000,
    suspensions: facts['1'].suspensions };   // known already: only the cancellation is new for carrier 1
  let alerts = F.diffFacts(before, facts['1'], 'Clean Haul LLC');
  ok(alerts.length === 1 && alerts[0].kind === 'insurance_cancelling' && alerts[0].text === 'Clean Haul LLC: liability insurance with Good Mutual is being cancelled on Nov 23, 2026.',
     'a new cancellation → an alert in plain words', JSON.stringify(alerts));
  ok(F.diffFacts(facts['1'], facts['1'], 'Clean Haul LLC').length === 0, 'nothing new → no alert (each change is reported once)');
  alerts = F.diffFacts(Object.assign({}, facts['1'], { suspensions: [] }), facts['1'], 'Clean Haul LLC');
  ok(alerts.length === 1 && alerts[0].kind === 'authority' && alerts[0].text === 'Clean Haul LLC: FMCSA served notice that their operating authority will be suspended on Dec 11, 2026 unless they resolve it.',
     'a new suspension notice → an alert (kind “authority”, which the alerts table allows)', JSON.stringify(alerts));
  ok(F.factsVerdict(Object.assign({}, facts['1'], { cancels: [] })) === 'warn', '…and “check” on the saved list while it’s pending');
  const noIns = { authority: 'Active', required: 0, onFile: 0, noInsurance: true, insuranceShort: false, cancels: [], oos: [], suspensions: [], usdotStatus: 'Active' };
  ok(F.factsVerdict(noIns) === 'warn' && F.diffFacts(Object.assign({}, noIns, { onFile: 750000, noInsurance: false }), noIns, 'MX Haul')[0].text === 'MX Haul: no liability insurance on file anymore.'
     && F.diffFacts(noIns, noIns, 'MX Haul').length === 0, 'no liability on file and no minimum: “check”, with an alert only when it drops to $0 (not for a carrier that never had any)');
  alerts = F.diffFacts(before, facts['2'], 'Two LLC');
  ok(alerts.length === 1 && alerts[0].kind === 'authority' && /operating authority is now inactive\. Don’t tender them loads/.test(alerts[0].text), 'authority no longer active → alert');
  alerts = F.diffFacts(before, facts['3'], 'Three Inc');
  ok(alerts.map((a) => a.kind).join() === 'insurance,oos,safety', 'insurance below required, an out-of-service order and a worse safety rating → three alerts', JSON.stringify(alerts));
  ok(F.diffFacts(before, Object.assign({}, before, { authority: 'None' }), 'Gone LLC')[0].text === 'Gone LLC: no longer has operating authority on file. Don’t tender them loads until it’s active again.',
     'authority gone altogether: said plainly');

  // ═══ Dockets only the older records have: what's asked, and the morning check ═══
  const ironParts = carrier(IRON, legacyOnly(IRON, 'MC1718460'));
  const partFor = (url) => { const key = (Object.entries(F.DS).find(([, v]) => v === ds(url)) || [])[0]; return key ? ironParts[key] || [] : []; };
  calls.length = 0;
  answer = partFor;
  website = SAFER_AUTHORIZED;
  const rawL = await F.fetchCarrier(String(IRON), { fetchImpl: fakeFetch });
  const insCall = calls.find((c) => ds(c.url) === F.DS.legacyInsurance), histCall = calls.find((c) => ds(c.url) === F.DS.legacyInsHist);
  ok(calls.some((c) => ds(c.url) === F.DS.legacyCarrier && param(c.url, '$where') === "dot_number='04382996'")
     && calls.some((c) => ds(c.url) === F.DS.legacyAuthHist && param(c.url, '$where') === "dot_number='04382996'"),
     'the older records are read by 8-digit USDOT number (as they write it)');
  ok(insCall && param(insCall.url, '$where') === "prefix_docket_number in ('MC1718460')" && histCall
     && param(histCall.url, '$where') === "docket_number in ('MC1718460') AND cancl_method in ('CANCEL','TERM/CANCL','CANC/CANCL','REVOKED')",
     '…then, for the dockets only they have, those dockets’ insurance filings and their real cancellations (not replacements)', insCall && param(insCall.url, '$where'));
  ok(rawL.safer && rawL.safer.status === 'authorized' && rawL.legacyInsurance.length === 2 && Array.isArray(rawL.legacyInsHist), '…with FMCSA’s website’s answer alongside');
  r = F.buildReport(rawL, { national: NATIONAL, now: NOW });
  ok(r.verdict === 'ok' && r.authority.activeCarrier && r.insurance.onFile === 1000000 && r.legacyDockets.join() === 'MC1718460', '…and the report from all of it: active, $1,000,000 on file', JSON.stringify(r.flags));
  calls.length = 0;
  answer = (url) => (ds(url) === F.DS.authority ? [{ docket_number: 'MC1718460', usdot_number: String(IRON), op_auth_type: PROPERTY, op_auth_status: 'Active' }] : partFor(url));
  await F.fetchCarrier(String(IRON), { fetchImpl: fakeFetch });
  ok(!calls.some((c) => [F.DS.legacyInsurance, F.DS.legacyInsHist].includes(ds(c.url))), '…but not when Motus has the docket (its insurance is Motus’s)');
  // The morning check
  calls.length = 0;
  answer = (url) => (ds(url) === F.DS.legacyCarrier ? ironParts.legacyCarrier : ds(url) === F.DS.census ? [{ dot_number: String(IRON), status_code: 'A' }] : []);
  website = null;
  let lf = (await F.monitorFacts([String(IRON)], { fetchImpl: fakeFetch }))[String(IRON)];
  ok(lf && lf.authority === 'Active' && lf.broker === 'Active' && lf.onFile === 1000000 && lf.required === 1000000 && F.factsVerdict(lf) === 'ok',
     'the morning check: a carrier only the older records have is active ($1,000,000 on file), not “no authority”', JSON.stringify(lf));
  ok(calls.some((c) => ds(c.url) === F.DS.legacyCarrier && /dot_number in \('04382996'\)/.test(param(c.url, '$where'))), '…read from them by 8-digit USDOT number, in the same batch');
  website = SAFER_NOT;
  const revoked = (await F.monitorFacts([String(IRON)], { fetchImpl: fakeFetch }))[String(IRON)];
  ok(revoked && revoked.authority === 'Inactive' && !revoked.broker && F.factsVerdict(revoked) === 'stop', '…NOT AUTHORIZED on FMCSA’s website: inactive (the website wins)', JSON.stringify(revoked));
  const gone = F.diffFacts(lf, revoked, 'Iron Road Logistics LLC');
  ok(gone.length === 1 && gone[0].kind === 'authority' && /operating authority is now inactive/.test(gone[0].text), '…so a revocation since May 2026 reaches the saved list as an alert', JSON.stringify(gone));
  answer = (url) => (ds(url) === F.DS.authority ? [{ usdot_number: String(IRON), docket_number: 'MC1718460', op_auth_type: PROPERTY, op_auth_status: 'Inactive', min_cov_amount: '750000', bipd_file: '0' }]
    : ds(url) === F.DS.legacyCarrier ? ironParts.legacyCarrier : []);
  website = null;
  lf = (await F.monitorFacts([String(IRON)], { fetchImpl: fakeFetch }))[String(IRON)];
  ok(lf && lf.authority === 'Inactive' && !lf.broker, '…a docket Motus has comes from Motus there too', JSON.stringify(lf));
  answer = () => [];

  // ═══ carrier-check.js ════════════════════════════════════════════════════
  const db = { lookups: [], cache: {}, meta: {}, saved: [], alerts: [], users: {}, accounts: {}, socrata: 0, nextId: 1 };
  const uuid = () => '00000000-0000-4000-8000-' + String(db.nextId++).padStart(12, '0');
  const FIX = { '80806': carrier(80806, { mc: 'MC135797' }), '4587322': carrier(4587322, { mc: 'MC87672135', authHistory: [{ op_auth_type: PROPERTY, op_auth_status: 'Active', reason: 'Granted', status_change_date: ymdFrom(-28) }] }) };
  const resp = (status, body, headers = {}) => ({ ok: status < 400, status, headers: { get: (k) => headers[k.toLowerCase()] || null },
    text: async () => (body === undefined ? '' : JSON.stringify(body)), json: async () => body });
  const q = (u) => new URL(u).searchParams;
  const eq = (u, k) => { const v = q(u).get(k); return v && v.startsWith('eq.') ? v.slice(3) : null; };
  const todayStart = new Date(new Date(NOW).toISOString().slice(0, 10) + 'T00:00:00Z').toISOString();
  global.fetch = async (url, opts = {}) => {
    url = String(url);
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : undefined;
    // FMCSA's website (SAFER): db.website, or not answering
    if (url.startsWith('https://safer.fmcsa.dot.gov/')) return db.website ? { ok: true, status: 200, text: async () => db.website } : resp(503, {});
    if (url.startsWith('https://data.transportation.gov/')) {
      db.socrata++;
      if (db.slowMs) {   // a slow day at FMCSA: every request takes db.slowMs, unless the function gives up first
        await new Promise((res, rej) => {
          const t = setTimeout(res, db.slowMs);
          if (opts.signal) opts.signal.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' })); });
        });
      }
      const d = ds(url);
      if (db.down && db.down.has(d)) return resp(503, { message: 'unavailable' });
      const where = q(url).get('$where') || '';
      if (d === F.DS.authority && /docket_number=/.test(where)) {
        const mc = where.match(/docket_number='([A-Z0-9]+)'/)[1];
        const hit = Object.entries(FIX).find(([, f]) => f.authority.some((a) => a.docket_number === mc));
        return resp(200, hit ? [{ usdot_number: hit[0] }] : []);
      }
      if (d === F.DS.census && /docket1/.test(where)) {
        const m = where.match(/docket1prefix='([A-Z]+)' AND docket1='(\d+)'/);
        const hit = m && Object.entries(FIX).find(([, f]) => f.census[0] && f.census[0].docket1prefix === m[1] && f.census[0].docket1 === m[2] && !f.authority.length);
        return resp(200, hit ? [{ dot_number: hit[0] }] : []);
      }
      // The older insurance records are by docket
      if (d === F.DS.legacyInsurance || d === F.DS.legacyInsHist) {
        const key = d === F.DS.legacyInsurance ? 'legacyInsurance' : 'legacyInsHist', field = d === F.DS.legacyInsurance ? 'prefix_docket_number' : 'docket_number';
        const dockets = ((where.match(/in \(([^)]*)\)/) || [])[1] || '').split(',').map((x) => x.replace(/'/g, ''));
        return resp(200, [].concat(...Object.values(FIX).map((f) => (f[key] || []).filter((row) => dockets.includes(row[field])))));
      }
      if (d === F.DS.inspections && !/dot_number/.test(where)) {
        return resp(200, /vehicle_oos_total/.test(q(url).get('$select')) ? [{ oos: false, n: '774' }, { oos: true, n: '226' }] : [{ oos: false, n: '939' }, { oos: true, n: '61' }]);
      }
      const inList = where.match(/in \(([^)]*)\)/);
      const dots = inList ? inList[1].split(',').map((x) => x.replace(/'/g, '')) : [(where.match(/(?:usdot_number|dot_number)='(\d+)'/) || [])[1]];
      const out = [];
      for (const dot of dots) {
        const f = FIX[dot] || FIX[String(Number(dot))];   // the older records write 8 digits
        if (!f) continue;
        const key = Object.entries(F.DS).find(([, v]) => v === d)[0];
        for (const row of f[key] || []) out.push(Object.assign({ usdot_number: dot, dot_number: dot }, row));
      }
      return resp(200, out);
    }
    if (url.endsWith('/auth/v1/user')) {
      const tok = (opts.headers.Authorization || '').replace('Bearer ', '');
      return db.users[tok] ? resp(200, { id: db.users[tok] }) : resp(401, { msg: 'bad' });
    }
    if (url.endsWith('/rest/v1/rpc/effective_account')) {
      const a = db.accounts[body.p_uid];
      return resp(200, a);
    }
    if (url.includes('/rest/v1/carrier_lookups') && method === 'DELETE') {
      const cut = q(url).get('created_at').replace(/^lt\./, '');
      db.lookups = db.lookups.filter((l) => !(l.created_at < cut));
      return resp(204);
    }
    if (url.includes('/rest/v1/carrier_cache') && method === 'DELETE') {
      const cut = q(url).get('fetched_at').replace(/^lt\./, '');
      for (const [k, c] of Object.entries(db.cache)) if (c.fetched_at < cut) delete db.cache[k];
      return resp(204);
    }
    if (url.includes('/rest/v1/carrier_lookups')) {
      const acct = eq(url, 'account_id');
      const list = db.lookups.filter((l) => l.account_id === acct && (!q(url).get('created_at') || l.created_at >= todayStart) && (!eq(url, 'dot_number') || l.dot_number === eq(url, 'dot_number')));
      if (method === 'HEAD') return resp(200, undefined, { 'content-range': `*/${list.length}` });
      if (method === 'POST') { db.lookups.push(Object.assign({ created_at: new Date(NOW).toISOString() }, body)); return resp(201); }
      return resp(200, list.slice(0, 1));
    }
    if (url.includes('/rest/v1/carrier_cache')) {
      if (method === 'POST') { db.cache[body.dot_number] = body; return resp(201); }
      const c = db.cache[eq(url, 'dot_number')];
      return resp(200, c ? [{ report: c.report, fetched_at: c.fetched_at }] : []);
    }
    if (url.includes('/rest/v1/carrier_meta')) {
      if (method === 'POST') { db.meta[body.key] = body; return resp(201); }
      const m = db.meta[eq(url, 'key')];
      return resp(200, m ? [{ value: m.value, updated_at: m.updated_at }] : []);
    }
    if (url.includes('/rest/v1/saved_carriers')) {
      const acct = eq(url, 'account_id'), id = eq(url, 'id'), dot = eq(url, 'dot_number');
      const idIn = /^in\.\(/.test(q(url).get('id') || '') ? q(url).get('id').slice(4, -1).split(',') : null;
      const match = (s) => (!acct || s.account_id === acct) && (!id || s.id === id) && (!idIn || idIn.includes(s.id)) && (!dot || s.dot_number === dot);
      if (method === 'PATCH') (db.patches = db.patches || []).push(url);
      if (method === 'HEAD') return resp(200, undefined, { 'content-range': `*/${db.saved.filter(match).length}` });
      if (method === 'POST') { const row = Object.assign({ id: uuid(), created_at: new Date(NOW).toISOString(), note: null }, body); db.saved.push(row); return resp(201, [row]); }
      if (method === 'DELETE') { const gone = db.saved.filter(match); db.saved = db.saved.filter((s) => !match(s)); return resp(200, gone); }
      if (method === 'PATCH') { const hit = db.saved.filter(match); hit.forEach((s) => Object.assign(s, body)); return resp(200, hit); }
      const limit = Number(q(url).get('limit')) || 1000, offset = Number(q(url).get('offset')) || 0;
      return resp(200, db.saved.filter(match).slice(offset, offset + limit));
    }
    if (url.includes('/rest/v1/carrier_alerts')) {
      if (method === 'POST') { const made = body.map((a) => Object.assign({ id: uuid(), created_at: new Date(NOW).toISOString(), seen_at: null, emailed_at: null }, a)); db.alerts.push(...made); return resp(201, made); }
      if (method === 'PATCH') {
        const ids = (q(url).get('id') || '').replace(/^in\.\(|\)$/g, '').split(',').filter(Boolean);
        const acct = eq(url, 'account_id');
        db.alerts.filter((a) => (ids.length ? ids.includes(a.id) : a.account_id === acct && !a.seen_at)).forEach((a) => Object.assign(a, body));
        return resp(204);
      }
      return resp(200, db.alerts.filter((a) => a.account_id === eq(url, 'account_id')));
    }
    if (url.includes('/rest/v1/pro_users')) {
      const ids = (q(url).get('id') || '').replace(/^in\.\(|\)$/g, '').split(',');
      return resp(200, ids.map((i) => db.accounts[i] && Object.assign({ id: i, email: i + '@example.com' }, db.accounts[i].row)).filter(Boolean));
    }
    if (url === 'https://api.resend.com/emails') { db.emails = (db.emails || []).concat([body]); return resp(200, { id: 'em' }); }
    throw new Error('unexpected fetch ' + method + ' ' + url);
  };
  const user = (tok, uid, plan, extra = {}) => {
    db.users[tok] = uid;
    db.accounts[uid] = { account_id: extra.owner || uid, role: extra.owner ? 'member' : null, seated: !!extra.owner,
      row: plan === null ? null : Object.assign({ is_active: plan !== 'none', plan: plan === 'comp' ? 'pro' : plan, comp: plan === 'comp', stripe_subscription_id: plan === 'comp' ? null : 'sub_' + uid }, extra.row || {}) };
  };
  user('t-pro', 'u-pro', 'pro'); user('t-team', 'u-team', 'max'); user('t-max', 'u-max', 'max'); user('t-comp', 'u-comp', 'comp'); user('t-free', 'u-free', 'none');
  user('t-member', 'u-member', 'max', { owner: 'u-max' });
  db.accounts['u-member'].row = db.accounts['u-max'].row;   // a member works on the owner's plan
  const handler = require(fn('carrier-check.js')).handler;
  const callFn = async (tok, body) => {
    const r2 = await handler({ httpMethod: 'POST', headers: tok ? { authorization: 'Bearer ' + tok } : {}, body: JSON.stringify(body) });
    return { status: r2.statusCode, body: JSON.parse(r2.body) };
  };

  let res = await callFn(null, { action: 'list' });
  ok(res.status === 401 && res.body.error === 'auth', 'not signed in: 401');
  res = await callFn('t-pro', { action: 'lookup', query: 'MC 135797' });
  ok(res.status === 403 && res.body.error === 'plan' && /Team plan/.test(res.body.message) && db.socrata === 0, 'Pro: carrier checks come with the Team plan (nothing looked up)');
  res = await callFn('t-free', { action: 'lookup', query: 'MC 135797' });
  ok(res.status === 403, 'no plan: 403 too');
  res = await callFn('t-team', { action: 'lookup', query: 'nonsense' });
  ok(res.status === 400 && res.body.error === 'invalid', 'unreadable number: 400');

  res = await callFn('t-team', { action: 'lookup', query: 'MC 135797' });
  ok(res.status === 200 && res.body.report.dot === '80806' && res.body.report.verdict === 'ok' && res.body.usage.used === 1 && res.body.usage.limit === 250 && res.body.canMonitor === true && res.body.saved === null,
     'Team: MC 135797 checked (1 of 250 today), not saved yet', JSON.stringify(res.body).slice(0, 300));
  ok(db.cache['80806'] && db.meta.national_oos && Math.abs(db.meta.national_oos.value.vehicle - 0.226) < 1e-9 && res.body.report.inspections.vehicle.national === db.meta.national_oos.value.vehicle,
     'the report is cached, and the national averages kept for a day');
  const socrataBefore = db.socrata;
  res = await callFn('t-team', { action: 'lookup', query: '80806', kind: 'dot' });
  ok(res.status === 200 && res.body.usage.used === 1 && db.socrata === socrataBefore && db.lookups.filter((l) => l.account_id === 'u-team').length === 1,
     'the same carrier again today: from the cache, and it doesn’t count again');
  res = await callFn('t-team', { action: 'lookup', query: '4587322', kind: 'dot' });
  ok(res.status === 200 && res.body.report.verdict === 'warn' && res.body.usage.used === 2, 'a second carrier: counted (2 of 250), new authority flagged');
  db.cache['80806'].fetched_at = new Date(NOW - 7 * 3600000).toISOString();
  const stale = db.socrata;
  res = await callFn('t-team', { action: 'lookup', query: 'MC135797' });
  ok(res.status === 200 && db.socrata > stale && db.cache['80806'].fetched_at === new Date(NOW).toISOString(), 'a report over 6 hours old is fetched again');
  delete db.cache['80806'].report.v;   // cached by the code before reports had a version
  const unversioned = db.socrata;
  res = await callFn('t-team', { action: 'lookup', query: 'MC135797' });
  ok(res.status === 200 && db.socrata > unversioned && db.cache['80806'].report.v === F.REPORT_VERSION,
     'a fresh report cached by older code is built again (it lacks the newer fields)');
  for (let i = 0; i < 248; i++) db.lookups.push({ account_id: 'u-team', user_id: 'u-team', dot_number: String(9000000 + i), created_at: new Date(NOW).toISOString() });
  res = await callFn('t-team', { action: 'lookup', query: 'DOT 9999998' });
  ok(res.status === 429 && res.body.error === 'limit' && /250 carriers today/.test(res.body.message), 'the 251st carrier of the day: 429, with when it resets');
  res = await callFn('t-team', { action: 'lookup', query: 'MC135797' });
  ok(res.status === 200, '…but carriers already checked today still open');
  res = await callFn('t-max', { action: 'lookup', query: 'MC 5550001' });
  ok(res.status === 404 && res.body.error === 'not_found' && /MC 5550001/.test(res.body.message), 'unknown MC: not found, saying which number');

  const maxLookups = () => db.lookups.filter((l) => l.account_id === 'u-max').length;
  const maxBefore = maxLookups();
  delete db.cache['4587322'];
  db.down = new Set([F.DS.census, F.DS.authority]);
  res = await callFn('t-max', { action: 'lookup', query: '4587322', kind: 'dot' });
  ok(res.status === 502 && res.body.error === 'source' && /isn’t answering right now/.test(res.body.message) && maxLookups() === maxBefore && !db.cache['4587322'],
     'FMCSA not answering: “try again in a minute” (not “not found”), and it doesn’t count', JSON.stringify(res.body));
  db.down = new Set([F.DS.oos]);
  res = await callFn('t-max', { action: 'lookup', query: '4587322', kind: 'dot' });
  ok(res.status === 200 && res.body.report.missing.join() === 'oos' && res.body.report.flags.some((f) => f.code === 'incomplete') && res.body.report.verdict === 'warn'
     && !db.cache['4587322'] && maxLookups() === maxBefore + 1, 'out-of-service orders didn’t load: the report, marked incomplete, not cached (counted once)', JSON.stringify(res.body.report && res.body.report.missing));
  db.down = null;
  res = await callFn('t-max', { action: 'lookup', query: '4587322', kind: 'dot' });
  ok(res.status === 200 && res.body.report.missing.length === 0 && !res.body.report.flags.some((f) => f.code === 'incomplete') && db.cache['4587322'] && maxLookups() === maxBefore + 1,
     'checking again: complete, cached, and free');
  // MC 1718460 (Nov 18, 2026): only in FMCSA's older licensing records. The check said “Don’t book:
  // no for-hire operating authority on file” and $0 insurance; FMCSA's website said authorized.
  FIX[String(IRON)] = carrier(IRON, legacyOnly(IRON, 'MC1718460'));
  db.website = SAFER_AUTHORIZED;
  res = await callFn('t-max', { action: 'lookup', query: 'MC 1718460' });
  const ironReport = res.body.report || {};
  ok(res.status === 200 && ironReport.dot === String(IRON) && ironReport.verdict === 'ok' && ironReport.authority.activeCarrier && ironReport.authority.activeBroker
     && ironReport.insurance.onFile === 1000000 && ironReport.legacyDockets.join() === 'MC1718460' && ironReport.authority.live === 'authorized'
     && db.cache[String(IRON)] && db.cache[String(IRON)].report.v === F.REPORT_VERSION,
     'MC 1718460 end to end: found by its MC number, active with $1,000,000 on file, confirmed on FMCSA’s website, cached in the new format', JSON.stringify(res.body).slice(0, 300));
  delete db.cache[String(IRON)];
  db.website = SAFER_NOT;
  res = await callFn('t-max', { action: 'lookup', query: String(IRON), kind: 'dot' });
  ok(res.status === 200 && res.body.report.verdict === 'stop' && /FMCSA’s website shows them as not authorized/.test((res.body.report.flags.find((f) => f.code === 'authority_inactive') || {}).text || ''),
     '…and if FMCSA’s website says NOT AUTHORIZED, “don’t book” says why');
  db.website = null;
  delete db.cache[String(IRON)];
  // A slow day at FMCSA (Nov 16, 2026: 3.5–7 seconds a request). The check used to give up
  // on the MC number after 4 seconds, and on the whole check after 8.5.
  delete db.cache['80806'];
  db.slowMs = 4500;
  const slowStart = realNow();
  res = await callFn('t-max', { action: 'lookup', query: 'MC135797' });
  const slowTook = realNow() - slowStart;
  db.slowMs = 0;
  ok(res.status === 200 && res.body.report && res.body.report.dot === '80806' && res.body.report.missing.length === 0 && !!db.cache['80806'],
     `FMCSA answering in 4.5 s a request: an MC check still comes back complete (in ${(slowTook / 1000).toFixed(1)} s; it said “isn’t answering”)`, JSON.stringify(res.body).slice(0, 220));

  res = await callFn('t-team', { action: 'list' });
  ok(res.status === 200 && res.body.canLookup && res.body.canMonitor && res.body.saved.length === 0 && res.body.usage.limit === 250, 'Team list: checks and a saved list, nothing saved yet');
  res = await callFn('t-pro', { action: 'list' });
  ok(res.status === 200 && !res.body.canLookup && !res.body.canMonitor && res.body.usage === null, 'Pro list: no checks, no saved carriers');
  res = await callFn('t-pro', { action: 'save', dot: '80806' });
  ok(res.status === 403 && /Team plan/.test(res.body.message) && db.saved.length === 0, 'Pro can’t save carriers (Team)');

  res = await callFn('t-max', { action: 'save', dot: '80806', docket: 'MC135797', name: 'J B Hunt Transport Inc' });
  const savedId = res.body.saved && res.body.saved.id;
  ok(res.status === 200 && savedId && res.body.saved.verdict === 'ok' && res.body.saved.facts.authority === 'Active' && db.saved.length === 1 && db.saved[0].account_id === 'u-max',
     'Team: carrier saved with today’s facts as the starting point', JSON.stringify(res.body).slice(0, 300));
  res = await callFn('t-max', { action: 'save', dot: '80806' });
  ok(res.status === 200 && res.body.saved.id === savedId && db.saved.length === 1, 'saving it again: the same row');
  res = await callFn('t-member', { action: 'list' });
  ok(res.status === 200 && res.body.canMonitor && res.body.saved.length === 1 && res.body.saved[0].id === savedId && res.body.usage.limit === 250,
     'a team member sees the owner’s saved carriers and limits');
  user('t-api', 'u-api', 'api');
  const limits = {};
  for (const tok of ['t-team', 't-max', 't-api', 't-comp']) limits[tok] = (await callFn(tok, { action: 'list' })).body.usage.limit;
  ok(JSON.stringify(limits) === '{"t-team":250,"t-max":250,"t-api":250,"t-comp":500}', 'checks a day: Team 250 (an account on the retired API plan reads as Team), comp 500', JSON.stringify(limits));
  res = await callFn('t-max', { action: 'lookup', query: 'MC135797' });
  ok(res.status === 200 && res.body.saved && res.body.saved.id === savedId && res.body.canMonitor, 'a saved carrier’s report says it’s saved');
  res = await callFn('t-max', { action: 'note', id: savedId, note: 'Good on reefer to the Northeast' });
  ok(res.status === 200 && db.saved[0].note === 'Good on reefer to the Northeast', 'a note on a saved carrier');
  res = await callFn('t-max', { action: 'note', id: savedId, note: 'x'.repeat(301) });
  ok(res.status === 400, '…not over 300 characters');
  res = await callFn('t-pro', { action: 'remove', id: savedId });
  ok(res.status === 403 && db.saved.length === 1, 'an account on Pro can’t remove it');
  res = await callFn('t-team', { action: 'remove', id: savedId });
  ok(res.status === 404 && db.saved.length === 1, 'another Team account can’t remove it');
  res = await callFn('t-comp', { action: 'remove', id: savedId });
  ok(res.status === 404 && db.saved.length === 1, 'another account can’t remove it');
  for (let i = 0; i < 499; i++) db.saved.push({ id: uuid(), account_id: 'u-comp', dot_number: String(8000000 + i), facts: {} });
  res = await callFn('t-comp', { action: 'save', dot: '80806' });
  ok(res.status === 200, 'comp account: saves (499 + 1)');
  res = await callFn('t-comp', { action: 'save', dot: '4587322' });
  ok(res.status === 409 && res.body.error === 'full', '…the 501st: full');
  db.saved = db.saved.filter((s) => s.account_id !== 'u-comp');
  db.down = new Set([F.DS.authority]);
  res = await callFn('t-comp', { action: 'save', dot: '80806' });
  db.down = null;
  ok(res.status === 200 && res.body.saved.verdict === null && res.body.saved.checked_at === null && Object.keys(res.body.saved.facts).length === 0,
     'saved while FMCSA wasn’t answering: “not checked yet” until the morning check (not “don’t book”)', JSON.stringify(res.body.saved));
  db.saved = db.saved.filter((s) => s.account_id !== 'u-comp');
  res = await callFn('t-max', { action: 'remove', id: savedId });
  ok(res.status === 200 && db.saved.length === 0, 'removed');

  // ═══ carrier-monitor.js ══════════════════════════════════════════════════
  const monitor = require(fn('carrier-monitor.js')).handler;
  db.saved = [];
  db.alerts = [];
  db.emails = [];
  // Housekeeping: old cached reports and check-log rows are cleared every morning.
  const daysAgo = (d) => new Date(NOW - d * 86400000).toISOString();
  db.cache['1234'] = { dot_number: '1234', report: {}, fetched_at: daysAgo(3) };
  db.cache['5678'] = { dot_number: '5678', report: {}, fetched_at: daysAgo(1) };
  db.lookups.push({ account_id: 'u-old', dot_number: '1', created_at: daysAgo(91) }, { account_id: 'u-old', dot_number: '2', created_at: daysAgo(89) });
  await monitor();
  ok(!db.cache['1234'] && db.cache['5678'] && db.cache['80806'] && db.lookups.filter((l) => l.account_id === 'u-old').map((l) => l.dot_number).join() === '2',
     'every morning: cached reports over 2 days old and checks over 90 days old are cleared (even with no carriers saved)');
  await callFn('t-max', { action: 'save', dot: '80806', name: 'J B Hunt Transport Inc' });
  await callFn('t-max', { action: 'save', dot: '4587322', name: 'Safeway Trucking Company LLC' });
  const newOne = db.saved.find((x) => x.dot_number === '4587322');
  ok(newOne.verdict === 'warn' && newOne.facts.granted === isoAgo(28), 'saving a carrier with 28-day-old authority: “check” on the list, like its report', JSON.stringify(newOne.facts));
  db.saved.push({ id: uuid(), account_id: 'u-pro', dot_number: '80806', name: 'Pro’s carrier', facts: {} });   // saved while on Team; now Pro
  // Overnight: J.B. Hunt's liability is being cancelled; Safeway's authority is suspended.
  FIX['80806'].insHistory = [{ ins_type_code: '1', ins_type_desc: 'BIPD', filing_status_reason: 'CANCEL', cancl_effective_date: ymdFrom(15), policy_no: 'P-9', insurance_company_name: 'Ace Insurance' }];
  FIX['4587322'].authority = FIX['4587322'].authority.map((a) => Object.assign({}, a, { op_auth_status: 'Inactive' }));
  const out = JSON.parse((await monitor()).body);
  ok(out.saved === 3 && out.skipped === 1 && out.checked === 2 && out.alerts === 2 && out.emailed === 1, 'the morning check: 2 carriers checked (the Pro account’s list is skipped), 2 alerts, 1 email', JSON.stringify(out));
  ok(db.alerts.map((a) => a.kind).sort().join() === 'authority,insurance_cancelling' && db.alerts.every((a) => a.account_id === 'u-max' && a.emailed_at),
     'alerts recorded for the account and marked emailed');
  const mail = db.emails[0];
  ok(mail && mail.to[0] === 'u-max@example.com' && mail.subject === 'Carrier alerts: 2 changes in your saved carriers' && /Safeway Trucking Company LLC: operating authority is now inactive/.test(mail.text)
     && /J B Hunt Transport Inc: liability insurance with Ace Insurance is being cancelled on Nov 28, 2026/.test(mail.text) && /carriers\.html/.test(mail.html), 'one email to the owner, both changes in plain words', mail && mail.text);
  ok(db.saved.find((s) => s.dot_number === '4587322' && s.account_id === 'u-max').facts.granted === isoAgo(28), 'the morning check keeps how new the carrier is');
  ok(db.saved.find((s) => s.dot_number === '4587322' && s.account_id === 'u-max').verdict === 'stop' && db.saved.find((s) => s.dot_number === '80806' && s.account_id === 'u-max').verdict === 'warn',
     'the saved list shows the new status');
  db.patches = [];
  const again = JSON.parse((await monitor()).body);
  ok(again.alerts === 0 && again.emailed === 0 && db.emails.length === 1, 'the next morning, nothing new: no alerts, no email');
  ok(again.checked === 2 && db.patches.length === 1 && /saved_carriers\?id=in\.\(/.test(db.patches[0]), 'carriers that didn’t change: today’s date in one update for all of them', JSON.stringify(db.patches));
  const keptFacts = JSON.stringify(db.saved.map((s) => [s.id, s.facts, s.verdict]));
  db.down = new Set([F.DS.authority]);
  const down = JSON.parse((await monitor()).body);
  db.down = null;
  ok(down.unchecked === 2 && down.checked === 0 && down.alerts === 0 && JSON.stringify(db.saved.map((s) => [s.id, s.facts, s.verdict])) === keptFacts && db.alerts.length === 2,
     'FMCSA down in the morning: nothing checked, no alerts, yesterday’s facts kept', JSON.stringify(down));
  const same = require(fn('carrier-monitor.js'))._internal.same;
  ok(same({ a: 1, b: { c: 2, d: [1, 2] } }, { b: { d: [1, 2], c: 2 }, a: 1 }) && !same({ d: [1, 2] }, { d: [2, 1] }), 'facts compared the same whatever order the database keeps the keys in');
  res = await callFn('t-max', { action: 'list' });
  ok(res.body.alerts.length === 2 && res.body.alerts.every((a) => !a.seen_at), 'the page lists the alerts, unread');
  await callFn('t-max', { action: 'seen' });
  res = await callFn('t-max', { action: 'list' });
  ok(res.body.alerts.every((a) => a.seen_at), 'marked read');
  const digest = require(fn('carrier-monitor.js'))._internal.buildDigest([{ name: 'A <b>', message: 'A <b>: authority inactive' }], 'https://quickfreightcalc.com');
  ok(digest.subject === 'Carrier alert: A <b>' && !/<b>:/.test(digest.html) && /&lt;b&gt;/.test(digest.html), 'one alert: a singular subject; names escaped in the email');

  Date.now = realNow;
  console.log(`\n${failed ? failed + ' CARRIER TEST(S) FAILED' : 'ALL ' + passed + ' CARRIER TESTS PASSED'}`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('TEST FAILED:', e); process.exit(1); });
