// 🏢 Corporate Registration (asked 24 Dec): a new corporate customer — company information, documents (upload or scan),
// address, ownership, KYC, and the customer's signature. Staff fill it, or send the customer a link to fill and sign it
// themselves; then someone with the "Authorize" right authorizes it (or sends it back) before the company can transact.
// kv x:corp:regs:<co>          = index [{ id, name, type, st, at, by, cr }]  (newest first)
// kv x:corp:reg:<co>:<id>      = the record (below)
// kv x:corp:regf:<id>:<fid>:<n> = a file, base64, in parts of at most 700 KB
// kv x:corp:regt:<token>       = "<co>:<id>"  (the customer's link; ends when submitted, authorized, or after 14 days)
// record: { id, type, info{}, docs{ <doc>: { up, exp, files:[{ fid, fn, mime, size, parts, at, by }] } }, addr{}, own{ cert, certDate,
//           people:[{ kind, name, nat, cid, cidExp, share, pos, mob }] }, kyc{}, sign{ png, name, pos, at, by },
//           st: draft | link | submitted | authorized | rejected, tok, tokExp, note, log:[{ at, by, what }], at, by, cr }
import { corpRights, corpLog } from './corp.js';

const kvGet = async (env, k) => (await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first())?.v ?? null;
const kvPut = (env, k, v) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, typeof v === 'string' ? v : JSON.stringify(v)).run();
import { binPut } from './tools.js';
const kvDel = (env, k) => env.DB.prepare('DELETE FROM kv WHERE k=?').bind(k).run();
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });
const P = (s, d) => { try { return JSON.parse(s) ?? d; } catch (e) { return d; } };
const S = (v, n = 200) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const rid = (n) => { const a = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789', b = crypto.getRandomValues(new Uint8Array(n)); return [...b].map((x) => a[x % a.length]).join(''); };
const LINK_DAYS = 14, PART = 700 * 1024, MAX_FILE = 10 * 1024 * 1024, MAX_ALL = 60 * 1024 * 1024;
const MIMES = /^(image\/(jpeg|png|webp)|application\/pdf)$/;

// ---------- the form: company types and the documents each needs (r = required, e = expiry date required) ----------
const D = (k, en, ar, r, e) => ({ k, en, ar, r: !!r, e: !!e });
const DOC = {
  tl: D('tl', 'Trade License (CR)', 'الرخصة التجارية (السجل التجاري)', 1, 1),
  aoi: D('aoi', 'Articles of Association (AOA)', 'عقد التأسيس (النظام الأساسي)', 1),
  amend: D('amend', 'Amendments to the Articles of Association', 'تعديلات عقد التأسيس'),
  mus: D('mus', 'Ownership Extract (Mustakraj)', 'مستخرج الملكية (مستخرج)', 1),
  ubo: D('ubo', 'UBO Certificate', 'شهادة المستفيد الحقيقي (UBO)', 1),
  cidp: D('cidp', 'Civil ID Copies of Owners and Authorized Signatories', 'صور البطاقات المدنية للملّاك والمفوّضين بالتوقيع', 1, 1),
  sig: D('sig', 'Etimad Tawqee Al Shuoon (Authorized Signatory Approval)', 'اعتماد توقيع الشؤون (اعتماد المفوّض بالتوقيع)', 1),
  auth: D('auth', 'Authorization Letter (Attached Format)', 'كتاب التفويض (حسب النموذج المرفق)', 1),
  imp: D('imp', 'Import License', 'رخصة الاستيراد', 1, 1),
  impx: D('impx', 'Import License', 'رخصة الاستيراد', 0, 0),
  aud: D('aud', 'Latest Audited Financial Report', 'آخر تقرير مالي مدقق', 1),
  audx: D('audx', 'Latest Audited Financial Report', 'آخر تقرير مالي مدقق'),
  bank: D('bank', 'Bank Statements for the Last 6 Months', 'كشوف الحساب البنكي لآخر 6 أشهر', 1),
  reg: D('reg', 'Registration certificate of the parent company', 'شهادة تسجيل الشركة الأم', 1),
  poa: D('poa', 'Power of attorney — local manager', 'وكالة المدير المحلي', 1),
  other: D('other', 'Other Documents', 'مستندات أخرى'),
  // older names, kept so files uploaded before the new order still show
  coc: D('coc', 'Chamber of Commerce and Industry Extract', 'مستخرج غرفة التجارة والصناعة'),
  cido: D('cido', 'Civil ID copy — owner', 'صورة البطاقة المدنية — المالك'),
  cidb: D('cidb', 'Civil ID copies — board members and authorized signatories', 'صور البطاقات المدنية — أعضاء مجلس الإدارة والمفوّضين'),
  cidm: D('cidm', 'Civil ID / passport — local manager', 'البطاقة المدنية / الجواز — المدير المحلي'),
  board: D('board', 'Board resolution — authorized signatories', 'قرار مجلس الإدارة — المفوّضون بالتوقيع'),
  bal: D('bal', 'Balance Sheet — last year', 'الميزانية — آخر سنة'),
};
// the recommended order (24 Dec): CR, AOA, amendments, Mustakraj, UBO, civil IDs, Etimad, authorization letter, import license, audited report, bank statements
const ORDER = ['tl', 'aoi', 'amend', 'mus', 'ubo', 'cidp', 'sig'];   // the authorization letter is made in the form (section 6), not uploaded
export const SCHEMA = {
  types: [
    { k: 'wll', en: 'Limited Liability Company (W.L.L.)', ar: 'شركة ذات مسؤولية محدودة (ذ.م.م)', docs: [...ORDER, 'imp', 'aud', 'bank', 'other'] },
    { k: 'spc', en: 'Single Person Company (S.P.C.)', ar: 'شركة الشخص الواحد', docs: [...ORDER, 'impx', 'aud', 'bank', 'other'] },
    { k: 'sole', en: 'Sole Proprietorship (Individual Establishment)', ar: 'مؤسسة فردية', docs: ['tl', 'mus', 'ubo', 'cidp', 'sig', 'impx', 'audx', 'bank', 'other'] },
    { k: 'ksc', en: 'Shareholding Company (K.S.C.)', ar: 'شركة مساهمة (ش.م.ك)', docs: [...ORDER, 'impx', 'aud', 'bank', 'other'] },
    { k: 'part', en: 'Partnership Company', ar: 'شركة تضامن / توصية', docs: [...ORDER, 'impx', 'aud', 'bank', 'other'] },
    { k: 'branch', en: 'Branch of a Foreign Company', ar: 'فرع شركة أجنبية', docs: ['tl', 'reg', 'poa', 'mus', 'ubo', 'cidp', 'sig', 'impx', 'aud', 'bank', 'other'] },
  ],
  doc: DOC,
  areas: ['Abdullah Al-Salem', 'Abu Halifa', 'Adailiya', 'Ahmadi', 'Al-Rai', 'Ardiya', 'Bayan', 'Bneid Al-Gar', 'Dasma', 'Dasman', 'Doha', 'Egaila', 'Fahaheel', 'Faiha', 'Farwaniya', 'Fintas', 'Hawally', 'Jabriya', 'Jahra', 'Jleeb Al-Shuyoukh', 'Kaifan', 'Khaitan', 'Khaldiya', 'Kuwait City', 'Mahboula', 'Mangaf', 'Mirqab', 'Mishref', 'Mubarak Al-Kabeer', 'Mutla', 'Qadsiya', 'Qurain', 'Rawda', 'Riggae', 'Rumaithiya', 'Sabah Al-Salem', 'Sabhan', 'Salmiya', 'Salwa', 'Sharq', 'Shuwaikh', 'Shuwaikh Industrial', 'Subhan', 'Surra', 'Wafra', 'Yarmouk', 'Other'],
  kinds: { partner: ['Partner', 'شريك'], mgmt: ['Management', 'الإدارة'], signatory: ['Authorized Signatory', 'مفوّض بالتوقيع'], ubo: ['Beneficial Owner', 'مستفيد حقيقي'] },
};
const typeOf = (k) => SCHEMA.types.find((t) => t.k === k) || SCHEMA.types[0];
const INFO = ['type', 'en', 'ar', 'mob', 'phone', 'nat', 'email', 'cr', 'civ', 'tln'];
const ADDR = ['area', 'block', 'street', 'bldg', 'office'];
const KYC = ['act', 'src', 'srcx', 'cnt', 'amt', 'turn', 'ctry', 'purp', 'purpx', 'pep', 'pepx'];
const DMY = /^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/\d{2}$/;

// what is still missing before it can be submitted / authorized
// ✍ every authorized signatory signs (the one who signs the declaration counts): key = civil ID, or the name
const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
export const sigKey = (p) => (S(p.cid) ? 'c' + S(p.cid).replace(/\D/g, '') : 'n' + norm(p.name).replace(/[^a-z0-9\u0600-\u06ff ]/g, '').slice(0, 40));
export const signers = (r) => ((r.own || {}).people || []).filter((p) => p.kind === 'signatory' && S(p.name) && norm(p.name) !== norm((r.sign || {}).name));
const PNG = (v) => typeof v === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(v) && v.length < 200000;
function missing(r) {
  const m = [], i = r.info || {}, t = typeOf(i.type);
  [['en', 'English Name'], ['mob', 'Mobile'], ['cr', 'Commercial Registration Number'], ['civ', 'Entity Civil Number'], ['tln', 'Trade License Number']].forEach(([k, l]) => { if (!S(i[k])) m.push(l); });
  for (const k of t.docs) { const d = DOC[k], x = (r.docs || {})[k] || {}; if (d.r && !(x.files || []).length) m.push(d.en); else if (d.e && (x.files || []).length && !DMY.test(x.exp || '')) m.push(d.en + ' — expiry date'); }
  if (!S((r.own || {}).cert)) m.push('Beneficial Owner Certificate number'); if (!DMY.test((r.own || {}).certDate || '')) m.push('Certificate issue date');
  if (!((r.own || {}).people || []).length) m.push('Partners / owner, managers or signatories');
  const k = r.kyc || {}; [['act', 'Business activity'], ['src', 'Source of funds'], ['amt', 'Expected monthly amount'], ['ctry', 'Main destination countries'], ['purp', 'Purpose of transfers'], ['pep', 'Politically exposed person']].forEach(([f, l]) => { if (!S(k[f])) m.push(l); });
  { const rp = (r.reps || []).filter((x) => S(x.name)); if (!rp.length) m.push('Authorization letter — authorized representatives'); rp.forEach((x) => { if (!S(x.cid)) m.push(`Civil ID No. — ${x.name}`); if (!x.sig) m.push(`Signature — ${x.name}`); }); }
  if (!(r.sign && r.sign.png)) m.push('Customer signature');
  for (const p of signers(r)) if (!((r.sigs || {})[sigKey(p)] || {}).png) m.push('Signature of the authorized signatory — ' + S(p.name));
  return m;
}
// a copy safe to send (no token for the customer, files without their data)
// ⚖ risk: points from the answers → low (0–1) · medium (2–3) · high (4+). High needs two different people to authorize.
const HIGH_RISK = /\b(iran|north korea|dprk|myanmar|burma|syria|yemen|afghanistan|sudan|south sudan|libya|somalia|iraq|lebanon|venezuela|cuba|russia|belarus|haiti|mali|nigeria|congo)\b/i;
export function riskOf(r) {
  const k = r.kyc || {}, i = r.info || {}, why = []; let n = 0;
  const add = (p, w) => { n += p; why.push(w); };
  if (k.pep === 'yes') add(3, 'Politically exposed person');
  const amt = +String(k.amt || '').replace(/[^\d.]/g, '') || 0; if (amt >= 50000) add(2, 'Monthly amount 50,000 KWD or more'); else if (amt >= 10000) add(1, 'Monthly amount 10,000 KWD or more');
  const hc = String(k.ctry || '').match(HIGH_RISK); if (hc) add(3, 'High-risk country: ' + hc[0]);
  if (k.src === 'other' || k.src === 'loans') add(1, 'Source of funds: ' + (k.src === 'loans' ? 'loans' : 'other'));
  if (k.purp === 'other' || k.purp === 'invest') add(1, 'Purpose: ' + (k.purp === 'invest' ? 'investment' : 'other'));
  if (i.type === 'branch') add(1, 'Branch of a foreign company');
  if (i.nat && i.nat !== 'Kuwait') add(1, 'Foreign company');
  if (((r.own || {}).people || []).some((p) => p.nat && HIGH_RISK.test(p.nat))) add(2, 'Owner or manager from a high-risk country');
  return { n, lv: n >= 4 ? 'high' : n >= 2 ? 'medium' : 'low', why };
}
const pub = (r, staff) => { const o = { ...r }; if (staff) o.risk = riskOf(r); if (!staff) { delete o.tok; delete o.log; delete o.note2; delete o.stok; delete o.rtok; } return o; };
// documents with an expiry date: [[doc, 'YYYY-MM-DD'], …] (DD/MM/YY → ISO)
const isoOf = (d) => (DMY.test(d || '') ? `20${d.slice(6, 8)}-${d.slice(3, 5)}-${d.slice(0, 2)}` : '');
export const expsOf = (r) => Object.entries(r.docs || {}).filter(([k, d]) => (d.files || []).length && isoOf(d.exp) && typeOf((r.info || {}).type).docs.includes(k)).map(([k, d]) => [k, isoOf(d.exp)]).sort((a, b) => (a[1] < b[1] ? -1 : 1));
// 🪪 authorized companies whose documents end within `days` (or ended): [{ id, name, doc, exp, days }]
export async function corpExpiring(env, co, days = 30) {
  const L = P(await kvGet(env, `x:corp:regs:${co}`), []), today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), out = [];
  for (const x of L) if (x.st === 'authorized') for (const [doc, exp] of x.exps || []) { const d = Math.round((Date.parse(exp) - Date.parse(today)) / 864e5); if (d <= days) out.push({ id: x.id, name: x.name, doc, en: (DOC[doc] || {}).en || doc, exp, days: d, renew: x.renew || null }); }
  return out.sort((a, b) => a.days - b.days);
}
// 🔁 yearly KYC review: due a year after the last authorization (or review)
export const reviewDue = (r) => { const b = r.revAt || (r.auth && r.auth.at); return b ? new Date(Date.parse(b) + 365 * 864e5).toISOString().slice(0, 10) : ''; };
// 💤 authorized companies with no quotation for `days` days (counted from their authorization when they never had one)
export async function corpInactive(env, co, days = 30) {
  const L = P(await kvGet(env, `x:corp:regs:${co}`), []).filter((x) => x.st === 'authorized'), Q = P(await kvGet(env, `x:corp:q:${co}`), []), last = {};
  for (const q of Q) if (q.cid && !last[q.cid]) last[q.cid] = q.at;
  const lim = Date.now() - days * 864e5;
  return L.filter((x) => { const since = last[x.id] ? Date.parse(last[x.id]) : x.rev ? Date.parse(x.rev) - 365 * 864e5 : 0; return since && since < lim; });
}
export async function corpReviewDue(env, co, days = 30) { const L = P(await kvGet(env, `x:corp:regs:${co}`), []), lim = new Date(Date.now() + days * 864e5).toISOString().slice(0, 10); return L.filter((x) => x.st === 'authorized' && x.rev && x.rev <= lim); }
// 🚫 watch list (names / civil IDs the company must not deal with, or must check twice): kv x:corp:watch:<co> = [{ n, cid, why }]
//    every owner, partner, signatory, representative, the signatory and the company name are checked; a match needs two people to authorize
const AR_N = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u064b-\u065f\u0670\u0300-\u036f]/g, '').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي').replace(/[^a-z0-9\u0600-\u06ff ]+/g, ' ').replace(/\b(al|el)[- ]/g, 'al').replace(/\s+/g, ' ').trim();
const toks = (s) => AR_N(s).split(' ').filter((w) => w.length > 1 && !['bin', 'ben', 'bint', 'ibn', 'abu', 'بن', 'بنت', 'ابو'].includes(w));
export function hitsOf(r, W) {
  if (!Array.isArray(W) || !W.length) return [];
  const who = [];
  for (const p of (r.own || {}).people || []) who.push({ role: p.kind || 'person', name: p.name, cid: p.cid });
  for (const p of r.reps || []) who.push({ role: 'representative', name: p.name, cid: p.cid });
  if (r.sign && r.sign.name) who.push({ role: 'signatory', name: r.sign.name });
  who.push({ role: 'company', name: (r.info || {}).en }, { role: 'company', name: (r.info || {}).ar });
  const out = [], seen = new Set();
  for (const w of W) { const wc = String(w.cid || '').replace(/\D/g, ''), wt = toks(w.n);
    for (const p of who) { if (!S(p.name) && !p.cid) continue; const pc = String(p.cid || '').replace(/\D/g, ''), pt = toks(p.name);
      const byId = wc.length >= 6 && pc === wc, byName = wt.length && (wt.length === 1 ? pt.length === 1 && pt[0] === wt[0] : wt.every((x) => pt.includes(x)));
      if (!byId && !byName) continue; const k = p.role + '|' + S(p.name) + '|' + w.n; if (seen.has(k)) continue; seen.add(k);
      out.push({ role: p.role, name: S(p.name, 120), w: S(w.n, 120), why: S(w.why, 160), by: byId ? 'civil ID' : 'name' }); } }
  return out.slice(0, 20);
}
const watchOf = async (env, co) => P(await kvGet(env, `x:corp:watch:${co}`), []);
async function index(env, co, r) {
  const L = P(await kvGet(env, `x:corp:regs:${co}`), []).filter((x) => x.id !== r.id);
  const W = await watchOf(env, co);
  L.unshift({ hit: hitsOf(r, W).length, id: r.id, name: S((r.info || {}).en, 120) || S((r.info || {}).ar, 120) || '—', type: (r.info || {}).type || 'wll', st: r.st, amt: +String((r.kyc || {}).amt || '').replace(/[^\d.]/g, '') || 0, rev: r.st === 'authorized' ? reviewDue(r) : '', review: !!r.review, risk: riskOf(r).lv, auth1: r.auth1 ? r.auth1.by : '', exps: expsOf(r), renew: r.rtok && Date.parse(r.rExp) > Date.now() ? { doc: r.rdoc, exp: r.rExp } : r.renewed && !r.renewed.seen ? { doc: r.renewed.doc, done: r.renewed.at } : null, at: r.at, by: r.by, cr: r.cr, crb: r.crb, sz: Object.values(r.docs || {}).reduce((a, d) => a + (d.files || []).reduce((s, f) => s + (f.size || 0), 0), 0) });
  await kvPut(env, `x:corp:regs:${co}`, L.slice(0, 1000));
}
// take the fields a save may change (customer or staff)
function merge(r, b) {
  const i = { ...(r.info || {}) }; for (const k of INFO) if (b.info && k in b.info) i[k] = S(b.info[k], k === 'en' || k === 'ar' ? 160 : 80);
  if (!SCHEMA.types.some((t) => t.k === i.type)) i.type = 'wll';
  const a = { ...(r.addr || {}) }; for (const k of ADDR) if (b.addr && k in b.addr) a[k] = S(b.addr[k], 80);
  const k0 = { ...(r.kyc || {}) }; for (const k of KYC) if (b.kyc && k in b.kyc) k0[k] = S(b.kyc[k], k === 'pepx' || k === 'srcx' || k === 'purpx' || k === 'act' ? 400 : 120);
  const own = { ...(r.own || {}) };
  if (b.own) { if ('cert' in b.own) own.cert = S(b.own.cert, 60); if ('certDate' in b.own) own.certDate = DMY.test(b.own.certDate || '') ? b.own.certDate : '';
    if (Array.isArray(b.own.people)) own.people = b.own.people.slice(0, 40).filter((p) => p && SCHEMA.kinds[p.kind]).map((p) => ({ kind: p.kind, name: S(p.name, 120), nat: S(p.nat, 60), cid: S(p.cid, 40), cidExp: DMY.test(p.cidExp || '') ? p.cidExp : '', share: S(p.share, 8), pos: S(p.pos, 80), mob: S(p.mob, 30) })); }
  let reps = r.reps || [];
  if (Array.isArray(b.reps)) reps = b.reps.slice(0, 6).filter((x) => x && typeof x === 'object').map((x, i) => { const old = (r.reps || [])[i] || {}; const sig = x.sig === null ? '' : typeof x.sig === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(x.sig) && x.sig.length < 200000 ? x.sig : old.name === x.name ? old.sig || '' : '';
    return { name: S(x.name, 120), cid: S(x.cid, 40), mob: S(x.mob, 30), sig }; });
  const docs = { ...(r.docs || {}) };
  if (b.docs) for (const [k, v] of Object.entries(b.docs)) if (DOC[k] && v) { const d = { ...(docs[k] || { files: [] }) }; if ('exp' in v) d.exp = DMY.test(v.exp || '') ? v.exp : ''; if ('up' in v) d.up = DMY.test(v.up || '') ? v.up : d.up || ''; docs[k] = d; }
  let sign = r.sign || null;
  if (b.sign === null) sign = null;
  else if (b.sign && typeof b.sign.png === 'string' && /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(b.sign.png) && b.sign.png.length < 400000) sign = { png: b.sign.png, name: S(b.sign.name, 120), pos: S(b.sign.pos, 80), at: new Date().toISOString(), by: b.sign.by || '' };
  else if (b.sign && b.sign.clear) sign = { name: S(b.sign.name, 120), pos: S(b.sign.pos, 80) };
  else if (b.sign) sign = { ...(sign || {}), name: 'name' in b.sign ? S(b.sign.name, 120) : (sign || {}).name || '', pos: 'pos' in b.sign ? S(b.sign.pos, 80) : (sign || {}).pos || '' };
  return { ...r, info: i, addr: a, kyc: k0, own, docs, sign, reps };
}
async function delFiles(env, id, f) { for (let n = 0; n < (f.parts || 0); n++) await kvDel(env, `x:corp:regf:${id}:${f.fid}:${n}`); }
async function fileOut(env, id, f, dl) {
  let b64 = ''; for (let n = 0; n < (f.parts || 0); n++) b64 += (await kvGet(env, `x:corp:regf:${id}:${f.fid}:${n}`)) || '';
  const bin = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Response(bin, { headers: { 'Content-Type': f.mime, 'Content-Disposition': `${dl ? 'attachment' : 'inline'}; filename="${f.fn.replace(/[^\w.\- ]/g, '_')}"`, 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; plugin-types application/pdf", 'X-Frame-Options': 'SAMEORIGIN' } });
}
// upload one part of a file (the page sends files in parts of ≤ 700 KB base64)
async function upload(env, r, b, who) {
  const d = DOC[b.doc]; if (!d || !typeOf((r.info || {}).type).docs.includes(b.doc)) return { err: 'Unknown document' };
  const n = +b.part, parts = +b.parts, data = String(b.data || '');
  if (!(parts >= 1 && parts <= 20 && n >= 0 && n < parts) || !/^[A-Za-z0-9+/=]*$/.test(data) || data.length > PART) return { err: 'Bad file part' };
  if (!MIMES.test(b.mime || '')) return { err: 'Only PDF, JPG or PNG files' };
  const size = +b.size || 0; if (size > MAX_FILE) return { err: 'The file is over 10 MB' };
  const all = Object.values(r.docs || {}).reduce((a, x) => a + (x.files || []).reduce((s, f) => s + (f.size || 0), 0), 0); if (all + size > MAX_ALL) return { err: 'All the files together are over 60 MB' };
  const fid = /^[A-Za-z0-9]{12}$/.test(b.fid || '') ? b.fid : null; if (!fid) return { err: 'Bad file id' };
  await kvPut(env, `x:corp:regf:${r.id}:${fid}:${n}`, data);
  if (n < parts - 1) return { part: n };
  const dd = { ...((r.docs || {})[b.doc] || { files: [] }) }; dd.files = [...(dd.files || []), { fid, fn: S(b.fn, 120) || 'file', mime: b.mime, size, parts, at: new Date().toISOString(), by: who }].slice(-12);
  if (!dd.up) { const t = new Date(Date.now() + 3 * 3600e3); dd.up = `${String(t.getUTCDate()).padStart(2, '0')}/${String(t.getUTCMonth() + 1).padStart(2, '0')}/${String(t.getUTCFullYear()).slice(2)}`; }
  return { r: { ...r, docs: { ...(r.docs || {}), [b.doc]: dd } }, done: true };
}

// ---------- staff: /api/x/corpreg ----------
export const canReg = async (env, me) => { const c = await corpRights(env, me); return !!(c.reg || c.auth); };
export async function corpRegApi(req, env, me, url) {
  const c = await corpRights(env, me), co = me.co; if (!c.reg && !c.auth) return J({ error: 'No permission' }, 403);
  const id = url.searchParams.get('id') || '', who = me.name || me.u || 'Staff';
  const load = async (x) => (/^[A-Za-z0-9]{10}$/.test(x) ? P(await kvGet(env, `x:corp:reg:${co}:${x}`), null) : null);
  if (req.method === 'GET') {
    if (url.searchParams.get('f')) { const r = await load(id); if (!r) return J({ error: 'Not found' }, 404); const f = Object.values(r.docs || {}).flatMap((d) => d.files || []).find((x) => x.fid === url.searchParams.get('f')); if (!f) return J({ error: 'Not found' }, 404); return fileOut(env, r.id, f, url.searchParams.get('dl') === '1'); }
    const minMargin = async () => { const cf = P(await kvGet(env, `x:corp:${co}`), {}); const ms = (cf.cur || []).filter((x) => x.on !== false).flatMap((x) => [+x.ms || 0, +x.mb || 0]); return ms.length ? Math.min(...ms) : 0; };
    if (id && url.searchParams.get('v') === 'versions') return J({ versions: P(await kvGet(env, `x:corp:regv:${co}:${id}`), []) });
    if (url.searchParams.get('v') === 'watch') { if (!c.auth && !me.admin) return J({ error: 'No permission' }, 403); return J({ watch: await watchOf(env, co) }); }
    if (id) { const r = await load(id); if (!r) return J({ error: 'Not found' }, 404); return J({ hits: hitsOf(r, await watchOf(env, co)), r: pub(r, true), missing: missing(r), schema: SCHEMA, brand: (await brandOf(env, co)).name, cm: (P(await kvGet(env, `x:corp:cm:${co}`), {})[r.id] || {}).d || 0, minM: await minMargin(), rev: reviewDue(r), can: { reg: !!c.reg, auth: !!c.auth, admin: !!me.admin, price: !!(c.cost || c.edit) } }); }
    let L = P(await kvGet(env, `x:corp:regs:${co}`), []);
    const old = L.filter((x) => !('exps' in x) || !('amt' in x)).slice(0, 40); for (const x of old) { const r0 = await load(x.id); if (r0) await index(env, co, r0); }
    if (old.length) L = P(await kvGet(env, `x:corp:regs:${co}`), []);
    const Q = P(await kvGet(env, `x:corp:q:${co}`), []), last = {}; for (const q of Q) if (q.cid && !last[q.cid]) last[q.cid] = q.at;
    return J({ list: L.map((x) => ({ ...x, last: last[x.id] || null })), schema: SCHEMA, can: { reg: !!c.reg, auth: !!c.auth, admin: !!me.admin } });
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({})), now = new Date().toISOString();
  if (b.act === 'new') { if (!c.reg) return J({ error: 'No permission' }, 403); const r = merge({ id: rid(10), st: 'draft', cr: now, crb: who, at: now, by: who, docs: {}, own: { people: [] }, log: [{ at: now, by: who, what: 'created' }] }, b); await kvPut(env, `x:corp:reg:${co}:${r.id}`, r); await index(env, co, r); return J({ r: pub(r, true), missing: missing(r) }); }
  if (b.act === 'watch') { if (!c.auth && !me.admin) return J({ error: 'Only who has the Authorize right' }, 403);
    const W = (Array.isArray(b.list) ? b.list : []).map((x) => ({ n: S(x.n, 120), cid: S(x.cid, 20).replace(/\D/g, ''), why: S(x.why, 160) })).filter((x) => x.n || x.cid.length >= 6).slice(0, 3000);
    await kvPut(env, `x:corp:watch:${co}`, W); const IX = P(await kvGet(env, `x:corp:regs:${co}`), []);
    for (const x of IX.slice(0, 300)) { const r0 = await load(x.id); if (r0) x.hit = hitsOf(r0, W).length; } await kvPut(env, `x:corp:regs:${co}`, IX);
    await corpLog(env, co, who, [`Watch list saved: ${W.length} name${W.length === 1 ? '' : 's'}`]); return J({ ok: true, watch: W }); }
  let r = await load(b.id || id); if (!r) return J({ error: 'Not found' }, 404);
  const locked = r.st === 'authorized';
  const done = async (what) => { r.at = now; r.by = who; if (what) r.log = [...(r.log || []), { at: now, by: who, what }].slice(-80); await kvPut(env, `x:corp:reg:${co}:${r.id}`, r); await index(env, co, r); return J({ r: pub(r, true), missing: missing(r) }); };
  if (b.act === 'save') { if (!c.reg) return J({ error: 'No permission' }, 403); if (locked) return J({ error: 'Authorized — it cannot be changed' }, 409); if (b.sign && b.sign.png) b.sign.by = who; r = merge(r, b); return done(''); }
  if (b.act === 'file') { if (!c.reg) return J({ error: 'No permission' }, 403); if (locked) return J({ error: 'Authorized — it cannot be changed' }, 409); const u = await upload(env, r, b, who); if (u.err) return J({ error: u.err }, 400); if (!u.done) return J({ part: u.part }); r = u.r; return done('file ' + b.doc); }
  if (b.act === 'rmfile') { if (!c.reg) return J({ error: 'No permission' }, 403); if (locked) return J({ error: 'Authorized — it cannot be changed' }, 409); const d = (r.docs || {})[b.doc]; if (!d) return J({ error: 'Not found' }, 404); for (const f of (d.files || []).filter((x) => !b.fid || x.fid === b.fid)) await delFiles(env, r.id, f); r.docs[b.doc] = { ...d, files: (d.files || []).filter((x) => b.fid && x.fid !== b.fid) }; return done('removed ' + b.doc); }
  if (b.act === 'link') { if (!c.reg) return J({ error: 'No permission' }, 403); if (locked) return J({ error: 'Already authorized' }, 409); if (r.tok) await kvDel(env, `x:corp:regt:${r.tok}`); r.tok = rid(24); r.tokExp = new Date(Date.now() + LINK_DAYS * 864e5).toISOString(); r.st = 'link'; await kvPut(env, `x:corp:regt:${r.tok}`, `${co}:${r.id}`); return done('link sent to the customer'); }
  if (b.act === 'unlink') { if (!c.reg) return J({ error: 'No permission' }, 403); if (r.tok) await kvDel(env, `x:corp:regt:${r.tok}`); r.tok = null; r.tokExp = null; if (r.st === 'link') r.st = 'draft'; return done('link stopped'); }
  if (b.act === 'submit') { if (!c.reg) return J({ error: 'No permission' }, 403); const m = missing(r); if (m.length) return J({ error: 'Missing: ' + m.join(' · '), missing: m }, 400); if (r.tok) await kvDel(env, `x:corp:regt:${r.tok}`); r.tok = null; r.st = 'submitted'; return done('sent for authorization'); }
  if (b.act === 'auth' || b.act === 'reject') { if (!c.auth) return J({ error: 'Only who has the Authorize right' }, 403);
    if (b.act === 'auth') { const m = missing(r); if (m.length) return J({ error: 'Missing: ' + m.join(' · '), missing: m }, 400);
      const H = hitsOf(r, await watchOf(env, co)); r.screen = { at: now, by: who, n: H.length, hits: H };
      if (riskOf(r).lv === 'high' || H.length) { if (!r.auth1) { r.auth1 = { at: now, by: who }; return done(H.length ? `first authorization (watch list: ${H.length} match${H.length > 1 ? 'es' : ''})` : 'first authorization (high risk)'); } if (r.auth1.by === who) return J({ error: (H.length ? 'Watch list match' : 'High risk') + ': a second, different person must authorize' }, 409); }
      r.st = 'authorized'; if (r.review) { r.revAt = now; r.review = null; r.prevAuth = null; } r.auth = { at: now, by: who }; if (r.tok) await kvDel(env, `x:corp:regt:${r.tok}`); r.tok = null; return done('authorized'); }
    r.st = 'rejected'; r.auth1 = null; r.note = S(b.note, 400); return done('sent back: ' + r.note); }
  if (b.act === 'reopen') { if (!c.auth) return J({ error: 'Only who has the Authorize right' }, 403); r.st = 'draft'; r.auth = null; r.auth1 = null; return done('opened again'); }
  { const x = await sigActs(env, co, r, b, who, url.origin); if (x) { if (x.err) return J({ error: x.err }, 400); const res = await done(x.what); if (!x.link) return res; const j = await res.json(); return J({ ...j, link: x.link }); } }
  // 🔄 a link for the customer to upload one renewed document (the company stays authorized)
  if (b.act === 'renew') { if (!c.reg) return J({ error: 'No permission' }, 403); if (r.st !== 'authorized') return J({ error: 'Only for authorized companies' }, 409);
    if (!typeOf((r.info || {}).type).docs.includes(b.doc)) return J({ error: 'Unknown document' }, 400);
    if (r.rtok) await kvDel(env, `x:corp:regt:${r.rtok}`); r.rtok = rid(24); r.rdoc = b.doc; r.rExp = new Date(Date.now() + LINK_DAYS * 864e5).toISOString(); r.rFrom = now; delete r.renewed;
    await kvPut(env, `x:corp:regt:${r.rtok}`, `${co}:${r.id}`); return done('renewal link for ' + ((DOC[b.doc] || {}).en || b.doc)); }
  if (b.act === 'unrenew') { if (!c.reg) return J({ error: 'No permission' }, 403); if (r.rtok) await kvDel(env, `x:corp:regt:${r.rtok}`); r.rtok = null; r.rdoc = null; return done('renewal link stopped'); }
  if (b.act === 'seen') { if (r.renewed) r.renewed.seen = { at: now, by: who }; return done('checked the renewed document'); }
  // 🔁 yearly review: keep a copy of today's answers, then send the customer a link to check, change and sign again
  if (b.act === 'review') { if (!c.reg) return J({ error: 'No permission' }, 403); if (r.st !== 'authorized') return J({ error: 'Only for authorized companies' }, 409);
    const vk = `x:corp:regv:${co}:${r.id}`, V = P(await kvGet(env, vk), []);
    V.unshift({ at: now, by: who, info: r.info, addr: r.addr, kyc: r.kyc, own: r.own, reps: (r.reps || []).map(({ sig, ...x }) => x), sign: r.sign ? { name: r.sign.name, pos: r.sign.pos, at: r.sign.at } : null, auth: r.auth, auth1: r.auth1 || null, risk: riskOf(r) });
    await kvPut(env, vk, V.slice(0, 6));
    r.review = { at: now, by: who }; r.prevAuth = r.auth; r.auth = null; r.auth1 = null; r.sign = r.sign ? { name: r.sign.name, pos: r.sign.pos } : null;
    if (r.tok) await kvDel(env, `x:corp:regt:${r.tok}`); r.tok = rid(24); r.tokExp = new Date(Date.now() + LINK_DAYS * 864e5).toISOString(); r.st = 'link';
    await kvPut(env, `x:corp:regt:${r.tok}`, `${co}:${r.id}`); return done('yearly review started'); }
  // 💲 a better price for this company: d fils per KWD off the margin (sell lower, buy higher); kept in x:corp:cm:<co>
  if (b.act === 'margin') { if (!(c.cost || c.edit)) return J({ error: 'Only who may change corporate prices' }, 403);
    const d = Math.max(-20, Math.min(20, Math.round((+b.d || 0) * 10) / 10)), k = `x:corp:cm:${co}`, M = P(await kvGet(env, k), {});
    const d0 = (M[r.id] || {}).d || 0; if (d) M[r.id] = { d, at: now, by: who }; else delete M[r.id]; await kvPut(env, k, M); r.cm = d || 0; if (d0 !== d) await corpLog(env, co, who, [`${S((r.info || {}).en, 80) || r.id}: special price ${d0} → ${d} fils`]); return done(d ? `special price: ${d} fils` : 'special price removed'); }
  if (b.act === 'del') { if (!me.admin) return J({ error: 'Only the admin deletes' }, 403);
    { const fk = []; for (const d of Object.values(r.docs || {})) for (const f of d.files || []) for (let n = 0; n < (f.parts || 0); n++) fk.push(`x:corp:regf:${r.id}:${f.fid}:${n}`);
      const it = P(await kvGet(env, `x:corp:regs:${co}`), []).find((x) => x.id === r.id); await binPut(env, co, me, 'company', `Company ${S((r.info || {}).en, 80) || r.id}`, { keys: [`x:corp:reg:${co}:${r.id}`, ...(r.tok ? [`x:corp:regt:${r.tok}`] : []), ...fk], lists: it ? [{ k: `x:corp:regs:${co}`, item: it }] : [] }); }
    for (const d of Object.values(r.docs || {})) for (const f of d.files || []) await delFiles(env, r.id, f); if (r.tok) await kvDel(env, `x:corp:regt:${r.tok}`); await kvDel(env, `x:corp:reg:${co}:${r.id}`); await kvPut(env, `x:corp:regs:${co}`, P(await kvGet(env, `x:corp:regs:${co}`), []).filter((x) => x.id !== r.id)); return J({ ok: true }); }
  return J({ error: 'Unknown action' }, 400);
}

// ---------- the customer's link: /c/<token> page, /api/x/creg/<token> ----------
async function sigActs(env, co, r, b, who, origin) {
  if (b.act === 'sigset') { const p = signers(r).find((x) => sigKey(x) === b.key); if (!p) return { err: 'Not an authorized signatory' }; if (b.png === null) { const s = { ...(r.sigs || {}) }; delete s[b.key]; r.sigs = s; return { what: 'signature cleared — ' + p.name }; }
    if (!PNG(b.png)) return { err: 'Bad signature' }; r.sigs = { ...(r.sigs || {}), [b.key]: { png: b.png, at: new Date().toISOString(), by: who, name: S(p.name, 120) } }; return { what: 'signed by ' + p.name }; }
  if (b.act === 'siglink') { const p = signers(r).find((x) => sigKey(x) === b.key); if (!p) return { err: 'Not an authorized signatory' };
    const st = Object.fromEntries(Object.entries(r.stok || {}).filter(([k, v]) => v.key !== b.key && Date.parse(v.exp) > Date.now()));
    for (const k of Object.keys(r.stok || {})) if (!st[k]) await kvDel(env, `x:corp:regt:${k}`);
    const tk = rid(24); st[tk] = { key: b.key, exp: new Date(Date.now() + LINK_DAYS * 864e5).toISOString() }; r.stok = st; await kvPut(env, `x:corp:regt:${tk}`, `${co}:${r.id}`);
    return { what: 'signing link for ' + p.name, link: `${origin}/c/${tk}` }; }
  return null;
}
async function byTok(env, tok) {
  if (!/^[A-Za-z0-9]{24}$/.test(tok)) return null; const v = await kvGet(env, `x:corp:regt:${tok}`); if (!v) return null;
  const [co, id] = v.split(':'), r = P(await kvGet(env, `x:corp:reg:${co}:${id}`), null);
  if (r && r.rtok === tok && Date.parse(r.rExp) > Date.now()) return { co, r, renew: r.rdoc };
  if (r && r.stok && r.stok[tok] && Date.parse(r.stok[tok].exp) > Date.now()) return { co, r, sig: r.stok[tok].key };
  if (!r || r.tok !== tok || Date.parse(r.tokExp) < Date.now()) return null; return { co, r };
}
export async function cregApi(req, env, url, tok) {
  const x = await byTok(env, tok); if (!x) return J({ error: 'This link has ended. Please ask KIECO EXCHANGE for a new one.' }, 404);
  let { co, r } = x; const now = new Date().toISOString(), who = 'Customer', RN = x.renew;
  if (RN) return renewApi(req, env, url, tok, co, r, RN);
  if (x.sig) return signApi(req, env, url, tok, co, r, x.sig);
  if (req.method === 'GET') {
    if (url.searchParams.get('f')) { const f = Object.values(r.docs || {}).flatMap((d) => d.files || []).find((y) => y.fid === url.searchParams.get('f')); return f ? fileOut(env, r.id, f, false) : J({ error: 'Not found' }, 404); }
    return J({ r: pub(r, false), missing: missing(r), schema: SCHEMA, exp: r.tokExp });
  }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  const done = async (what) => { r.at = now; r.by = who; if (what) r.log = [...(r.log || []), { at: now, by: who, what }].slice(-80); await kvPut(env, `x:corp:reg:${co}:${r.id}`, r); await index(env, co, r); return J({ r: pub(r, false), missing: missing(r) }); };
  if (b.act === 'save') { if (b.sign && b.sign.png) b.sign.by = who; r = merge(r, b); return done(''); }
  { const y = await sigActs(env, co, r, b, who, url.origin); if (y) { if (y.err) return J({ error: y.err }, 400); const res = await done(y.what); if (!y.link) return res; const j = await res.json(); return J({ ...j, link: y.link }); } }
  if (b.act === 'file') { const u = await upload(env, r, b, who); if (u.err) return J({ error: u.err }, 400); if (!u.done) return J({ part: u.part }); r = u.r; return done('customer uploaded ' + b.doc); }
  if (b.act === 'rmfile') { const d = (r.docs || {})[b.doc]; if (!d) return J({ error: 'Not found' }, 404); const mine = (d.files || []).filter((f) => f.by === who && (!b.fid || f.fid === b.fid)); for (const f of mine) await delFiles(env, r.id, f); r.docs[b.doc] = { ...d, files: (d.files || []).filter((f) => !mine.includes(f)) }; return done(''); }
  if (b.act === 'submit') { const m = missing(r); if (m.length) return J({ error: 'Missing: ' + m.join(' · '), missing: m }, 400); await kvDel(env, `x:corp:regt:${tok}`); r.tok = null; r.st = 'submitted'; await done('customer signed and submitted'); return J({ ok: true, submitted: true }); }
  return J({ error: 'Unknown action' }, 400);
}

// ✍ one authorized signatory's own link: read the declaration and sign
async function signApi(req, env, url, tok, co, r, key) {
  const p = signers(r).find((x) => sigKey(x) === key); if (!p) return J({ error: 'This link has ended.' }, 404);
  const out = () => J({ sign: { name: p.name, pos: p.pos || '', key, signed: !!((r.sigs || {})[key] || {}).png }, r: { id: r.id, info: { en: (r.info || {}).en, ar: (r.info || {}).ar } }, schema: SCHEMA, exp: r.stok[tok].exp });
  if (req.method === 'GET') return out();
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  if (b.act !== 'sigset' || !PNG(b.png)) return J({ error: 'Sign first' }, 400);
  const now = new Date().toISOString(); r.sigs = { ...(r.sigs || {}), [key]: { png: b.png, at: now, by: S(p.name, 120) + ' (own link)', name: S(p.name, 120) } };
  const st = { ...r.stok }; delete st[tok]; r.stok = st; await kvDel(env, `x:corp:regt:${tok}`);
  r.at = now; r.by = S(p.name, 80); r.log = [...(r.log || []), { at: now, by: S(p.name, 80), what: 'signed from their own link' }].slice(-80);
  await kvPut(env, `x:corp:reg:${co}:${r.id}`, r); await index(env, co, r); return J({ ok: true, submitted: true });
}

// 🔄 the customer's renewal link: one document only, the company stays authorized
async function renewApi(req, env, url, tok, co, r, doc) {
  const now = new Date().toISOString(), who = 'Customer', fresh = () => (((r.docs || {})[doc] || {}).files || []).filter((f) => (f.at || '') >= (r.rFrom || ''));
  const out = () => ({ r: { id: r.id, st: r.st, info: { en: (r.info || {}).en, ar: (r.info || {}).ar, type: (r.info || {}).type }, docs: { [doc]: { exp: ((r.docs || {})[doc] || {}).nexp || '', files: fresh() } } }, renew: { doc, old: ((r.docs || {})[doc] || {}).exp || '' }, missing: rnMissing(), schema: SCHEMA, exp: r.rExp });
  const rnMissing = () => { const m = []; if (!fresh().length) m.push((DOC[doc] || {}).en || doc); const e = ((r.docs || {})[doc] || {}).nexp || ''; if (DOC[doc].e && !(DMY.test(e) && isoOf(e) > new Date().toISOString().slice(0, 10))) m.push('New expiry date'); return m; };
  if (req.method === 'GET') { if (url.searchParams.get('f')) { const f = fresh().find((y) => y.fid === url.searchParams.get('f')); return f ? fileOut(env, r.id, f, false) : J({ error: 'Not found' }, 404); } return J(out()); }
  const o = req.headers.get('Origin'); if (o && o !== url.origin) return J({ error: 'Bad origin' }, 403);
  const b = await req.json().catch(() => ({}));
  const keep = async (what) => { r.at = now; r.by = who; if (what) r.log = [...(r.log || []), { at: now, by: who, what }].slice(-80); await kvPut(env, `x:corp:reg:${co}:${r.id}`, r); await index(env, co, r); return J(out()); };
  if (b.act === 'save') { const e = String((((b.docs || {})[doc]) || {}).exp || ''); r.docs = { ...(r.docs || {}), [doc]: { ...((r.docs || {})[doc] || {}), nexp: DMY.test(e) ? e : '' } }; return keep(''); }
  if (b.act === 'file') { if (b.doc !== doc) return J({ error: 'Unknown document' }, 400); const u = await upload(env, r, b, who); if (u.err) return J({ error: u.err }, 400); if (!u.done) return J({ part: u.part }); r = u.r; return keep('customer uploaded the renewed ' + doc); }
  if (b.act === 'rmfile') { if (b.doc !== doc) return J({ error: 'Not found' }, 404); const d = r.docs[doc], mine = fresh().filter((f) => f.by === who && (!b.fid || f.fid === b.fid)); for (const f of mine) await delFiles(env, r.id, f); r.docs[doc] = { ...d, files: (d.files || []).filter((f) => !mine.includes(f)) }; return keep(''); }
  if (b.act === 'submit') { const m = rnMissing(); if (m.length) return J({ error: 'Missing: ' + m.join(' · '), missing: m }, 400);
    const d = r.docs[doc], olds = (d.files || []).filter((f) => (f.at || '') < (r.rFrom || '')); for (const f of olds) await delFiles(env, r.id, f);
    r.docs[doc] = { files: fresh(), up: d.up, exp: d.nexp || d.exp };
    await kvDel(env, `x:corp:regt:${tok}`); r.rtok = null; r.renewed = { doc, at: now, old: d.exp || '' }; r.rdoc = null;
    await keep('customer renewed ' + ((DOC[doc] || {}).en || doc)); return J({ ok: true, submitted: true }); }
  return J({ error: 'Unknown action' }, 400);
}

// 🏷 the customer's link page: the company's own name and logo for the WhatsApp preview (Settings → brand)
const escH = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const bookYear = () => new Date(Date.now() + 3 * 3600e3 + 31 * 864e5).getUTCFullYear();   // December already says next year
export async function brandOf(env, co) { let b = {}; try { b = JSON.parse((await kvGet(env, `co:${co}:brand`)) || '{}') || {}; } catch (e) {} return { name: String(b.name || '').slice(0, 60) || 'KIECO Exchange', logo: /^data:image\/(png|jpe?g|webp);base64,/.test(b.logo || '') ? b.logo : '' }; }
export async function cregPage(env, tok, page, origin) {
  let co = ''; try { const v = /^[A-Za-z0-9]{24}$/.test(tok) ? await kvGet(env, `x:corp:regt:${tok}`) : null; if (v) co = v.split(':')[0]; } catch (e) {}
  const b = co ? await brandOf(env, co) : { name: 'KIECO Exchange', logo: '' };
  const title = `${b.name} – Corporate Booklet ${bookYear()}`;
  const img = b.logo ? `${origin}/api/x/creg-logo/${tok}` : `${origin}/ms-logo.png`;
  const meta = `<title>${escH(title)}</title>
<meta property="og:type" content="website"><meta property="og:title" content="${escH(title)}"><meta property="og:description" content="${escH('👉 Fill in your company details, upload the documents and sign')}">
<meta property="og:image" content="${escH(img)}"><meta property="og:image:width" content="256"><meta property="og:image:height" content="256"><meta name="twitter:card" content="summary">
<meta name="kx-brand" content="${escH(b.name)}"><meta name="kx-book" content="${escH(title)}">`;
  return page.replace('<title>Corporate Registration — MS Rate</title>', meta);
}
export async function cregLogo(env, tok) {
  const v = /^[A-Za-z0-9]{24}$/.test(tok) ? await kvGet(env, `x:corp:regt:${tok}`) : null; if (!v) return new Response('', { status: 404 });
  const b = await brandOf(env, v.split(':')[0]), m = /^data:(image\/(?:png|jpe?g|webp));base64,(.+)$/.exec(b.logo || '');
  if (!m) return new Response('', { status: 404 });
  return new Response(Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0)), { headers: { 'Content-Type': m[1], 'Cache-Control': 'public, max-age=86400' } });
}
