// MS Nextora v2 - Phase 2 screens: send transfer, customers, transfers & receipts, currency exchange, till, settings
'use strict';

(() => {
  const at = NAV.findIndex((n) => n.sep === 'قريباً');
  NAV.splice(NAV.findIndex((n) => n.id === 'exchange'), 1);
  NAV.splice(at, 0,
    { sep: 'الصرافة والحوالات' },
    { id: 'send', label: 'إرسال حوالة', perm: 'trx.create', view: viewSend },
    { id: 'customers', label: 'العملاء', perm: 'cust.view', view: viewCustomers },
    { id: 'transfers', label: 'الحوالات والإيصالات', perm: 'trx.view', view: viewTransfers },
    { id: 'fx', label: 'صرف العملات', perm: 'fx.create', view: viewFx },
    { id: 'till', label: 'ملخص الصندوق', perm: 'trx.view', view: viewTill });
  NAV.splice(NAV.findIndex((n) => n.id === 'users'), 0, { id: 'xcfg', label: 'إعدادات الصرافة', perm: 'xcfg.edit', view: viewXcfg });
  Object.assign(ACTS, {
    'cust.create': 'إضافة عميل', 'cust.update': 'تعديل عميل', 'ben.create': 'إضافة مستفيد', 'ben.update': 'تعديل مستفيد', 'ben.remove': 'حذف مستفيد',
    'trx.create': 'إرسال حوالة', 'trx.cancel': 'إلغاء حوالة', 'fx.create': 'صرف عملة', 'fx.cancel': 'إلغاء صرف',
    'fxrates.update': 'تعديل أسعار الصرف', 'xcfg.update': 'تعديل إعدادات الصرافة',
  });
})();

// ---------- shared ----------
const rc = (el, ...k) => el.replaceChildren(...k.flat(Infinity).filter((x) => x != null && x !== false && x !== ''));
const ID_TYPES = { civil: 'بطاقة مدنية', passport: 'جواز سفر', other: 'أخرى' };
const METHODS = { bank: 'إيداع بنكي', cash: 'استلام نقدي', wallet: 'محفظة إلكترونية' };
const RISK = { low: 'منخفض', medium: 'متوسط', high: 'مرتفع' };
const COUNTRIES = ['الهند', 'مصر', 'الفلبين', 'سريلانكا', 'نيبال', 'بنغلاديش', 'باكستان', 'الأردن', 'الإمارات', 'السعودية', 'سوريا', 'لبنان', 'اليمن', 'السودان', 'إثيوبيا', 'إندونيسيا', 'الولايات المتحدة', 'المملكة المتحدة'];
const kwd = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US', { minimumFractionDigits: 3, maximumFractionDigits: 3 }));
const fcf = (x) => (x == null ? '—' : Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const ltr = (x) => h('span', { dir: 'ltr' }, x);
const todayStr = () => new Date(Date.now() + 3 * 3600000).toISOString().slice(0, 10);
let XCFG = null;
const xcfg = async (fresh) => (XCFG && !fresh ? XCFG : (XCFG = await api('/api/xcfg')));

function field(label, input, wide) {
  return h('div', { class: 'f' + (wide ? ' wide' : '') }, h('label', {}, label), input);
}
const inp = (name, value, extra = {}) => h('input', { name, value: value ?? '', ...extra });
const sel = (name, opts, value, extra = {}) => h('select', { name, ...extra },
  Object.entries(opts).map(([k, v]) => h('option', { value: k, selected: String(value ?? '') === k }, v)));
const listOpts = (arr) => Object.fromEntries(['', ...arr].map((x) => [x, x || '— اختر —']));

function printNode(...pages) {
  const box = document.getElementById('print') || document.body.appendChild(h('div', { id: 'print' }));
  rc(box, ...pages);
  document.body.classList.add('printing');
  const done = () => { document.body.classList.remove('printing'); rc(box); window.removeEventListener('afterprint', done); };
  window.addEventListener('afterprint', done);
  setTimeout(() => window.print(), 50);
}

// ---------- receipts ----------
function companyHead(c, title, no, when) {
  return h('div', { class: 'rc-head' },
    h('div', {}, h('div', { class: 'rc-co' }, c.name), c.nameEn && c.nameEn !== c.name ? h('div', { class: 'small' }, c.nameEn) : null,
      h('div', { class: 'small' }, [c.addr, c.phone && 'هاتف: ' + c.phone, c.license && 'ترخيص: ' + c.license].filter(Boolean).join(' · '))),
    h('div', { class: 'rc-meta' }, h('div', { class: 'rc-title' }, title), h('div', {}, 'رقم: ', ltr(no)), h('div', {}, fmtTime(when))));
}
const kvRow = (k, v) => h('tr', {}, h('th', {}, k), h('td', {}, v ?? '—'));

function trxReceipt(t, copy) {
  const c = t.snap.cust, b = t.snap.ben, co = t.snap.company || {};
  return h('div', { class: 'receipt' },
    companyHead(co, 'إيصال حوالة', t.id, t.at),
    copy && h('div', { class: 'rc-copy' }, copy),
    t.st === 'cancelled' && h('div', { class: 'rc-void' }, 'ملغاة — ' + (t.creason || '')),
    h('div', { class: 'rc-cols' },
      h('div', {}, h('h4', {}, 'بيانات المرسل'), h('table', {},
        kvRow('الاسم', c.name), c.name_en && kvRow('Name', ltr(c.name_en)), kvRow('رقم العميل', c.id), kvRow('الجنسية', c.nat),
        kvRow(ID_TYPES[c.id_type] || 'الهوية', ltr(c.id_no)), kvRow('انتهاء الهوية', ltr(c.id_exp)), kvRow('الهاتف', ltr(c.phone)))),
      h('div', {}, h('h4', {}, 'بيانات المستفيد والدفع'), h('table', {},
        kvRow('الاسم', b.name), kvRow('الدولة', b.country), kvRow('طريقة الاستلام', METHODS[b.method] || b.method),
        b.bank && kvRow('البنك', b.bank), b.acct && kvRow('الحساب / IBAN', ltr(b.acct)), b.branch && kvRow('الفرع', b.branch),
        b.swift && kvRow('SWIFT', ltr(b.swift)), b.phone && kvRow('الهاتف', ltr(b.phone)), b.relation && kvRow('صلة القرابة', b.relation)))),
    h('div', { class: 'rc-cols' },
      h('div', {}, h('h4', {}, 'المبالغ'), h('table', {},
        kvRow('المبلغ المحوّل', h('b', {}, ltr(`${fcf(t.fc)} ${t.cur}`))), kvRow('سعر الصرف', ltr(String(t.rate))),
        kvRow('المبلغ بالدينار', ltr(kwd(t.kwd) + ' KWD')), kvRow('العمولة', ltr(kwd(t.fee) + ' KWD')),
        kvRow('الإجمالي المدفوع', h('b', {}, ltr(kwd(t.total) + ' KWD'))))),
      h('div', {}, h('h4', {}, 'تفاصيل'), h('table', {},
        kvRow('الغرض', t.purpose), kvRow('مصدر الأموال', t.src), kvRow('طريقة الدفع', t.pay), t.pay_ref && kvRow('مرجع الدفع', ltr(t.pay_ref)),
        t.agent && kvRow('الوكيل', t.agent), kvRow('الموظف', t.snap.cashier)))),
    t.snap.declText && h('div', { class: 'rc-decl' }, h('b', {}, 'إقرار: '), t.snap.declText),
    h('div', { class: 'rc-sign' }, h('div', {}, 'توقيع العميل'), h('div', {}, 'توقيع الموظف وختم الشركة')),
    co.footer && h('div', { class: 'rc-foot' }, co.footer));
}
const printTrx = (t) => printNode(trxReceipt(t, 'نسخة العميل'), trxReceipt(t, 'نسخة المكتب'));

function fxReceipt(x, company) {
  return h('div', { class: 'receipt small-rc' },
    companyHead(company, x.kind === 'buy' ? 'إيصال شراء عملة' : 'إيصال بيع عملة', x.id, x.at),
    x.st === 'cancelled' && h('div', { class: 'rc-void' }, 'ملغاة'),
    h('table', {},
      kvRow('العميل', x.cname || '—'), kvRow('العملة', ltr(x.cur)), kvRow('المبلغ', h('b', {}, ltr(`${fcf(x.fc)} ${x.cur}`))),
      kvRow('السعر', ltr(String(x.rate))),
      kvRow(x.kind === 'buy' ? 'المدفوع للعميل' : 'المستلم من العميل', h('b', {}, ltr(kwd(x.kwd) + ' KWD')))),
    h('div', { class: 'rc-sign' }, h('div', {}, 'توقيع العميل'), h('div', {}, 'الموظف')),
    company.footer && h('div', { class: 'rc-foot' }, company.footer));
}

// ---------- customer & beneficiary forms ----------
function customerForm(c, done, pre) {
  const v = c || pre || {};
  const f = h('form', { class: 'fgrid' },
    field('الاسم (عربي) *', inp('name', v.name, { required: true })),
    field('Name (English)', inp('name_en', v.name_en, { dir: 'ltr' })),
    field('الجنسية *', inp('nat', v.nat, { list: 'dl-countries' })),
    field('نوع الهوية *', sel('id_type', { '': '— اختر —', ...ID_TYPES }, v.id_type || 'civil')),
    field('رقم الهوية *', inp('id_no', v.id_no, { dir: 'ltr' })),
    field('تاريخ انتهاء الهوية *', inp('id_exp', v.id_exp, { type: 'date' })),
    field('تاريخ الميلاد', inp('dob', v.dob, { type: 'date' })),
    field('الهاتف *', inp('phone', v.phone, { dir: 'ltr', inputmode: 'tel' })),
    field('العنوان', inp('addr', v.addr), true),
    field('المهنة', inp('job', v.job)),
    field('جهة العمل', inp('employer', v.employer)),
    field('الدخل الشهري', inp('income', v.income)),
    field('درجة المخاطر', sel('risk', RISK, v.risk || 'low')),
    field('ملاحظات', h('textarea', { name: 'note', rows: 2 }, v.note || ''), true),
    c && h('label', { class: 'chip wide', style: 'width:fit-content' }, h('input', { type: 'checkbox', name: 'active', checked: c.active }), 'العميل فعّال'),
    h('datalist', { id: 'dl-countries' }, COUNTRIES.map((x) => h('option', { value: x }))),
    h('div', { class: 'err wide' }));
  modal(c ? `تعديل العميل ${c.id}` : 'عميل جديد', f, (close) => [
    h('button', { class: 'btn', onclick: async () => {
      if (!f.reportValidity()) return;
      const d = Object.fromEntries(new FormData(f));
      if (c) d.active = d.active === 'on';
      try {
        const r = c ? await api('/api/customers/' + c.id, { method: 'PUT', body: d }) : await api('/api/customers', { method: 'POST', body: d });
        close(); toast('تم الحفظ'); done(c ? c.id : r.id);
      } catch (e) { f.querySelector('.err').textContent = e.message; }
    } }, 'حفظ'),
    h('button', { class: 'btn ghost', onclick: close }, 'إلغاء')]);
  f.closest('.modal').classList.add('wide');
}

async function beneForm(custId, b, done) {
  const rates = await api('/api/rates').catch(() => ({ list: [] }));
  const curs = Object.fromEntries([['', '— اختر —'], ...rates.list.map((c) => [c.cur, c.cur])]);
  const f = h('form', { class: 'fgrid' },
    field('اسم المستفيد *', inp('name', b?.name, { required: true }), true),
    field('الدولة', inp('country', b?.country, { list: 'dl-countries2' })),
    field('العملة', sel('cur', curs, b?.cur)),
    field('طريقة الاستلام', sel('method', METHODS, b?.method || 'bank')),
    field('صلة القرابة', inp('relation', b?.relation)),
    field('البنك', inp('bank', b?.bank)),
    field('رقم الحساب / IBAN', inp('acct', b?.acct, { dir: 'ltr' })),
    field('الفرع', inp('branch', b?.branch)),
    field('SWIFT / IFSC', inp('swift', b?.swift, { dir: 'ltr' })),
    field('هاتف المستفيد', inp('phone', b?.phone, { dir: 'ltr' })),
    h('datalist', { id: 'dl-countries2' }, COUNTRIES.map((x) => h('option', { value: x }))),
    h('div', { class: 'err wide' }));
  modal(b ? 'تعديل المستفيد' : 'مستفيد جديد', f, (close) => [
    h('button', { class: 'btn', onclick: async () => {
      if (!f.reportValidity()) return;
      const d = Object.fromEntries(new FormData(f));
      try {
        const r = b ? await api('/api/benes/' + b.id, { method: 'PUT', body: d }) : await api(`/api/customers/${custId}/benes`, { method: 'POST', body: d });
        close(); toast('تم الحفظ'); done(b ? b.id : r.id);
      } catch (e) { f.querySelector('.err').textContent = e.message; }
    } }, 'حفظ'),
    h('button', { class: 'btn ghost', onclick: close }, 'إلغاء')]);
  f.closest('.modal').classList.add('wide');
}

function custSearch(onPick, placeholder = 'ابحث بالاسم أو رقم الهوية أو الهاتف…') {
  const results = h('div', { class: 'sresults' });
  let timer;
  const input = h('input', { placeholder, autocomplete: 'off', oninput: () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) return rc(results);
      const { items } = await api('/api/customers?q=' + encodeURIComponent(q));
      rc(results, ...(items.length ? items.map((c) => h('button', { type: 'button', class: 'sitem', onclick: () => { rc(results); input.value = ''; onPick(c.id); } },
        h('b', {}, c.name), ' ', h('span', { class: 'muted small' }, `${c.id} · ${c.id_no || '—'} · `, ltr(c.phone || '')),
        !c.active && h('span', { class: 'tag bad' }, 'موقوف'))) : [h('div', { class: 'muted small', style: 'padding:8px' }, 'لا توجد نتائج')]));
    }, 250);
  } });
  return h('div', { class: 'search' }, input, results);
}

// ---------- send transfer ----------
async function viewSend(main, menuBtn) {
  const [cfg, rates] = await Promise.all([xcfg(true), api('/api/rates')]);
  const st = { cust: null, benes: [], usage: null, kyc: [], ben: null, cur: '', agent: '', mode: 'fc', amount: '', q: null, qErr: '' };

  const custBox = h('div'), benBox = h('div'), payBox = h('div'), quoteBox = h('div'), sendErr = h('div', { class: 'err' });
  const form = h('form', { class: 'fgrid', onsubmit: (e) => e.preventDefault() });

  async function loadCust(id) {
    const d = await api('/api/customers/' + id);
    Object.assign(st, { cust: d.customer, benes: d.benes, usage: d.usage, kyc: d.kyc });
    if (!st.benes.some((b) => b.id === st.ben?.id)) st.ben = st.benes[0] || null;
    if (st.ben?.cur) st.cur = st.ben.cur;
    renderCust(); renderBen(); renderForm(); requote();
  }
  function renderCust() {
    const c = st.cust;
    const L = cfg.limits;
    rc(custBox, 
      custSearch(loadCust),
      h('div', { class: 'row', style: 'margin-top:8px' }, can('cust.edit') && h('button', { class: 'btn ghost sm', onclick: () => customerForm(null, loadCust) }, '+ عميل جديد'),
        c && can('cust.edit') && h('button', { class: 'btn ghost sm', onclick: () => customerForm(c, loadCust) }, 'تعديل بيانات العميل')),
      c ? h('div', { class: 'pcard' },
        h('div', { class: 'row' }, h('b', { style: 'font-size:17px' }, c.name), h('span', { class: 'muted small' }, c.id), h('span', { class: 'spacer' }),
          c.risk !== 'low' && h('span', { class: 'tag bad' }, 'مخاطر ' + RISK[c.risk])),
        h('div', { class: 'kv2' },
          h('span', {}, 'الجنسية'), h('span', {}, c.nat || '—'),
          h('span', {}, ID_TYPES[c.id_type] || 'الهوية'), ltr(c.id_no || '—'),
          h('span', {}, 'انتهاء الهوية'), h('span', { class: c.id_exp && c.id_exp < todayStr() ? 'bad-t' : '' }, ltr(c.id_exp || '—')),
          h('span', {}, 'الهاتف'), ltr(c.phone || '—')),
        st.kyc.length ? h('div', { class: 'banner warn', style: 'margin:10px 0 0' }, st.kyc.join(' — ')) : null,
        h('div', { class: 'usage' },
          meter('اليوم', st.usage.day, L.daily), meter('هذا الشهر', st.usage.month, L.monthly)))
        : h('div', { class: 'muted', style: 'padding:14px 0' }, 'اختر العميل أولاً'));
  }
  function meter(label, used, max) {
    const pct = max ? Math.min(100, (used / max) * 100) : 0;
    return h('div', { class: 'meter' }, h('div', { class: 'small' }, `${label}: `, ltr(kwd(used)), ' / ', ltr(kwd(max)), ' د.ك'),
      h('div', { class: 'bar' }, h('i', { style: `width:${pct}%;background:${pct > 90 ? 'var(--danger)' : pct > 70 ? 'var(--warn)' : 'var(--ok)'}` })));
  }
  function renderBen() {
    if (!st.cust) return rc(benBox), rc(payBox);
    rc(benBox, 
      h('div', { class: 'row' },
        h('select', { style: 'flex:1', onchange: (e) => { st.ben = st.benes.find((b) => b.id === e.target.value) || null; if (st.ben?.cur) st.cur = st.ben.cur; renderBen(); renderForm(); requote(); } },
          h('option', { value: '' }, st.benes.length ? '— اختر المستفيد —' : 'لا يوجد مستفيدين'),
          st.benes.map((b) => h('option', { value: b.id, selected: st.ben?.id === b.id }, `${b.name} — ${b.country || ''} ${b.cur || ''} (${METHODS[b.method]})`))),
        can('cust.edit') && h('button', { class: 'btn ghost sm', onclick: () => beneForm(st.cust.id, null, async (id) => { await loadCust(st.cust.id); st.ben = st.benes.find((b) => b.id === id); renderBen(); renderForm(); requote(); }) }, '+ مستفيد'),
        st.ben && can('cust.edit') && h('button', { class: 'btn ghost sm', onclick: () => beneForm(st.cust.id, st.ben, () => loadCust(st.cust.id)) }, 'تعديل')));
    const b = st.ben;
    rc(payBox, b ? h('div', { class: 'kv2' },
      h('span', {}, 'المستفيد'), h('b', {}, b.name),
      h('span', {}, 'الدولة'), h('span', {}, b.country || '—'),
      h('span', {}, 'طريقة الاستلام'), h('span', {}, METHODS[b.method]),
      b.bank && [h('span', {}, 'البنك'), h('span', {}, b.bank)],
      b.acct && [h('span', {}, 'الحساب / IBAN'), ltr(b.acct)],
      b.branch && [h('span', {}, 'الفرع'), h('span', {}, b.branch)],
      b.swift && [h('span', {}, 'SWIFT / IFSC'), ltr(b.swift)],
      b.phone && [h('span', {}, 'الهاتف'), ltr(b.phone)],
      b.relation && [h('span', {}, 'صلة القرابة'), h('span', {}, b.relation)]) : h('div', { class: 'muted' }, 'اختر المستفيد'));
  }

  function renderForm() {
    const cur = rates.list.find((c) => c.cur === st.cur);
    const agents = cur ? [...new Set(cur.tiers.map((t) => t.agent))] : [];
    if (!agents.includes(st.agent)) st.agent = agents[0] || '';
    const amt = inp('amount', st.amount, { dir: 'ltr', inputmode: 'decimal', placeholder: '0.00', oninput: (e) => { st.amount = e.target.value; requote(); } });
    rc(form, 
      field('العملة', h('select', { onchange: (e) => { st.cur = e.target.value; renderForm(); requote(); } },
        h('option', { value: '' }, '— اختر —'), rates.list.map((c) => h('option', { value: c.cur, selected: c.cur === st.cur }, c.cur)))),
      field('الوكيل', h('select', { disabled: agents.length < 2, onchange: (e) => { st.agent = e.target.value; requote(); } },
        agents.map((a) => h('option', { value: a, selected: a === st.agent }, a)))),
      field('أدخل المبلغ بـ', h('div', { class: 'seg' },
        h('button', { type: 'button', class: st.mode === 'fc' ? 'on' : '', onclick: () => { st.mode = 'fc'; renderForm(); requote(); } }, st.cur || 'العملة الأجنبية'),
        h('button', { type: 'button', class: st.mode === 'kwd' ? 'on' : '', onclick: () => { st.mode = 'kwd'; renderForm(); requote(); } }, 'دينار كويتي'))),
      field('المبلغ', amt),
      field('الغرض من التحويل *', sel('purpose', listOpts(cfg.purposes), form.purpose?.value)),
      field('مصدر الأموال *', sel('src', listOpts(cfg.sources), form.src?.value)),
      field('طريقة الدفع *', sel('pay', listOpts(cfg.payMethods), form.pay?.value || cfg.payMethods[0])),
      field('مرجع الدفع (كي نت / تحويل)', inp('pay_ref', form.pay_ref?.value, { dir: 'ltr' })));
    if (document.activeElement?.name !== 'amount' && st.cur) setTimeout(() => form.querySelector('[name=amount]')?.focus(), 0);
  }

  let qt, qSeq = 0;
  function requote() {
    clearTimeout(qt);
    st.q = null; st.qErr = '';
    if (!st.cur || !(parseFloat(st.amount) > 0)) return renderQuote();
    qt = setTimeout(async () => {
      const seq = ++qSeq;
      try {
        const q = await api('/api/transfers/quote', { method: 'POST', body: { cur: st.cur, agent: st.agent, [st.mode]: st.amount, cust: st.cust?.id } });
        if (seq === qSeq) st.q = q;
      } catch (e) { if (seq === qSeq) st.qErr = e.message; }
      renderQuote();
    }, 250);
    renderQuote();
  }
  function renderQuote() {
    const q = st.q;
    if (!q) return rc(quoteBox, st.qErr ? h('div', { class: 'err' }, st.qErr) : h('div', { class: 'muted small' }, 'اختر العملة وأدخل المبلغ'));
    const needDecl = q.needDecl;
    rc(quoteBox, 
      h('div', { class: 'qgrid' },
        h('div', {}, h('div', { class: 'l' }, 'المبلغ المحوّل'), h('div', { class: 'v' }, ltr(`${fcf(q.fc)} ${q.cur}`))),
        h('div', {}, h('div', { class: 'l' }, 'السعر'), h('div', { class: 'v' }, ltr(String(q.rate)))),
        h('div', {}, h('div', { class: 'l' }, 'بالدينار'), h('div', { class: 'v' }, ltr(kwd(q.kwd)))),
        h('div', {}, h('div', { class: 'l' }, 'العمولة'), h('div', { class: 'v' }, ltr(kwd(q.fee)))),
        h('div', { class: 'tot' }, h('div', { class: 'l' }, 'الإجمالي المطلوب من العميل'), h('div', { class: 'v' }, ltr(kwd(q.total) + ' KWD')))),
      q.violations.length ? h('div', { class: 'banner warn', style: 'margin-top:10px' },
        h('b', {}, 'تجاوز الحدود:'), h('ul', { style: 'margin:4px 0' }, q.violations.map((v) => h('li', {}, v))),
        q.canOverride
          ? [h('label', { class: 'chip', style: 'width:fit-content' }, h('input', { type: 'checkbox', id: 'ovr' }), 'موافقة المدير على التجاوز'),
            h('input', { id: 'ovrReason', placeholder: 'سبب التجاوز', style: 'margin-top:6px' })]
          : h('div', {}, 'يحتاج موافقة مدير الفرع')) : null,
      h('div', { class: 'decl' + (needDecl ? ' need' : '') },
        h('label', { class: 'row', style: 'align-items:flex-start;gap:8px;margin:0;color:inherit' },
          h('input', { type: 'checkbox', id: 'decl', style: 'width:auto;margin-top:4px' }),
          h('span', {}, h('b', {}, needDecl ? 'إقرار الهوية ومصدر الأموال (إلزامي لهذا المبلغ)' : 'إقرار الهوية ومصدر الأموال (اختياري)'),
            h('div', { class: 'small', style: 'margin-top:4px' }, cfg.declText)))));
  }

  async function send() {
    sendErr.textContent = '';
    if (!st.cust) return (sendErr.textContent = 'اختر العميل');
    if (!st.ben) return (sendErr.textContent = 'اختر المستفيد');
    if (!st.q) return (sendErr.textContent = 'أدخل المبلغ');
    const fd = Object.fromEntries(new FormData(form));
    const b = {
      cust: st.cust.id, ben: st.ben.id, cur: st.cur, agent: st.agent, [st.mode]: st.amount, rate: st.q.rate,
      purpose: fd.purpose, src: fd.src, pay: fd.pay, pay_ref: fd.pay_ref,
      decl: document.getElementById('decl')?.checked || false,
      override: document.getElementById('ovr')?.checked || false, overrideReason: document.getElementById('ovrReason')?.value || '',
    };
    if (!confirm(`تأكيد إرسال ${fcf(st.q.fc)} ${st.q.cur} إلى ${st.ben.name}\nالإجمالي ${kwd(st.q.total)} د.ك`)) return;
    btn.disabled = true;
    try {
      const r = await fetch('/api/transfers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) });
      const d = await r.json();
      if (!r.ok) { sendErr.textContent = d.error + (d.violations ? ': ' + d.violations.join(' — ') : ''); if (r.status === 409 || r.status === 422) requote(); return; }
      const t = await api('/api/transfers/' + d.id);
      toast(`تم إرسال الحوالة ${d.id}`);
      modal(`تم إرسال الحوالة ${d.id}`, h('div', {}, h('p', {}, `${fcf(t.fc)} ${t.cur} إلى ${t.snap.ben.name}`), h('p', { class: 'muted' }, `الإجمالي ${kwd(t.total)} د.ك`)),
        (close) => [h('button', { class: 'btn', onclick: () => printTrx(t) }, 'طباعة الإيصال'),
          h('button', { class: 'btn ghost', onclick: () => { close(); st.amount = ''; st.q = null; loadCust(st.cust.id); } }, 'حوالة جديدة لنفس العميل'),
          h('button', { class: 'btn ghost', onclick: () => { close(); location.hash = '#send'; route(); } }, 'عميل آخر')]);
    } catch (e) { sendErr.textContent = e.message; } finally { btn.disabled = false; }
  }
  const btn = h('button', { class: 'btn', style: 'font-size:16px;padding:12px 28px', onclick: send }, 'إرسال الحوالة');

  main.append(topBar('إرسال حوالة', menuBtn),
    h('div', { class: 'cols2' },
      h('div', {},
        h('div', { class: 'card' }, h('h3', { class: 'ct' }, '1. العميل (المرسل)'), custBox),
        h('div', { class: 'card' }, h('h3', { class: 'ct' }, '2. المستفيد وبيانات الدفع'), benBox, h('div', { style: 'margin-top:10px' }, payBox))),
      h('div', {},
        h('div', { class: 'card' }, h('h3', { class: 'ct' }, '3. المبلغ وتفاصيل الحوالة'), form),
        h('div', { class: 'card' }, h('h3', { class: 'ct' }, '4. المراجعة والإقرار'), quoteBox,
          h('div', { class: 'row', style: 'margin-top:14px' }, btn, sendErr)))));
  renderCust(); renderBen(); renderForm(); renderQuote();
}

// ---------- customers ----------
async function viewCustomers(main, menuBtn) {
  const list = h('div', { class: 'card tbl-wrap' });
  let timer;
  const q = h('input', { placeholder: 'بحث بالاسم أو الهوية أو الهاتف أو رقم العميل', style: 'max-width:360px', oninput: () => { clearTimeout(timer); timer = setTimeout(load, 250); } });
  async function load() {
    const { items } = await api('/api/customers?q=' + encodeURIComponent(q.value.trim()));
    rc(list, h('table', {},
      h('thead', {}, h('tr', {}, ['رقم', 'الاسم', 'الجنسية', 'الهوية', 'الانتهاء', 'الهاتف', 'الحالة'].map((x) => h('th', {}, x)))),
      h('tbody', {}, items.map((c) => h('tr', { class: 'click', onclick: () => custDetail(c.id) },
        h('td', {}, c.id), h('td', {}, h('b', {}, c.name), c.name_en && h('div', { class: 'small muted', dir: 'ltr', style: 'text-align:right' }, c.name_en)),
        h('td', {}, c.nat || '—'), h('td', {}, ltr(c.id_no || '—')),
        h('td', {}, c.id_exp ? h('span', { class: c.id_exp < todayStr() ? 'tag bad' : '' }, ltr(c.id_exp)) : '—'),
        h('td', {}, ltr(c.phone || '—')), h('td', {}, c.active ? h('span', { class: 'tag ok' }, 'فعّال') : h('span', { class: 'tag bad' }, 'موقوف')))))),
    !items.length && h('div', { class: 'muted', style: 'padding:12px' }, 'لا توجد نتائج'));
  }
  async function custDetail(id) {
    const d = await api('/api/customers/' + id);
    const c = d.customer;
    const body = h('div', {},
      d.kyc.length ? h('div', { class: 'banner warn' }, d.kyc.join(' — ')) : null,
      h('div', { class: 'kv2' },
        ...[['رقم العميل', c.id], ['الاسم', c.name], ['Name', c.name_en], ['الجنسية', c.nat], [ID_TYPES[c.id_type] || 'الهوية', c.id_no], ['انتهاء الهوية', c.id_exp],
          ['تاريخ الميلاد', c.dob], ['الهاتف', c.phone], ['العنوان', c.addr], ['المهنة', c.job], ['جهة العمل', c.employer], ['الدخل', c.income],
          ['المخاطر', RISK[c.risk]], ['ملاحظات', c.note], ['المستخدم اليوم / الشهر', `${kwd(d.usage.day)} / ${kwd(d.usage.month)} د.ك`]]
          .filter(([, v]) => v).flatMap(([k, v]) => [h('span', {}, k), h('span', {}, v)])),
      h('h4', {}, 'المستفيدون'),
      d.benes.length ? h('div', { class: 'tbl-wrap' }, h('table', {}, h('tbody', {}, d.benes.map((b) => h('tr', {},
        h('td', {}, h('b', {}, b.name)), h('td', {}, `${b.country || ''} ${b.cur || ''}`), h('td', {}, METHODS[b.method]),
        h('td', {}, b.bank || ''), h('td', {}, ltr(b.acct || '')),
        h('td', {}, can('cust.edit') && [h('button', { class: 'btn ghost sm', onclick: () => { closeM(); beneForm(c.id, b, () => custDetail(c.id)); } }, 'تعديل'),
          h('button', { class: 'btn ghost sm', onclick: async () => { if (!confirm('حذف المستفيد؟')) return; await api('/api/benes/' + b.id, { method: 'PUT', body: { remove: true } }); closeM(); custDetail(c.id); } }, 'حذف')])))))) : h('div', { class: 'muted small' }, 'لا يوجد'),
      d.transfers.length ? [h('h4', {}, 'آخر الحوالات'), h('div', { class: 'tbl-wrap' }, h('table', {}, h('tbody', {}, d.transfers.map((t) => h('tr', {},
        h('td', {}, t.id), h('td', { class: 'small' }, fmtTime(t.at)), h('td', {}, t.ben), h('td', {}, ltr(`${fcf(t.fc)} ${t.cur}`)), h('td', {}, ltr(kwd(t.total))),
        h('td', {}, t.st === 'cancelled' ? h('span', { class: 'tag bad' }, 'ملغاة') : '')))))) ] : null);
    const closeM = modal(`${c.name} — ${c.id}`, body, (close) => [
      can('trx.create') && h('button', { class: 'btn', onclick: () => { close(); location.hash = '#send'; setTimeout(() => pickInSend(c.id), 300); } }, 'إرسال حوالة'),
      can('cust.edit') && h('button', { class: 'btn ghost', onclick: () => { close(); customerForm(c, () => { load(); custDetail(c.id); }); } }, 'تعديل'),
      can('cust.edit') && h('button', { class: 'btn ghost', onclick: () => { close(); beneForm(c.id, null, () => custDetail(c.id)); } }, '+ مستفيد'),
      h('button', { class: 'btn ghost', onclick: close }, 'إغلاق')]);
    body.closest('.modal').classList.add('wide');
  }
  main.append(topBar('العملاء', menuBtn, can('cust.edit') && h('button', { class: 'btn', onclick: () => customerForm(null, (id) => { load(); custDetail(id); }) }, '+ عميل جديد')),
    h('div', { class: 'row', style: 'margin-bottom:12px' }, q), list);
  await load();
}
// open the send screen with a customer preselected
function pickInSend(id) {
  const s = document.querySelector('.search input');
  if (!s) return;
  s.value = id; s.dispatchEvent(new Event('input'));
  setTimeout(() => document.querySelector('.sitem')?.click(), 700);
}

// ---------- transfers list ----------
function dateRange(onChange) {
  const t = todayStr();
  const a = h('input', { type: 'date', value: t, style: 'width:auto', onchange: () => onChange(a.value, b.value) });
  const b = h('input', { type: 'date', value: t, style: 'width:auto', onchange: () => onChange(a.value, b.value) });
  return { el: h('div', { class: 'row' }, h('span', { class: 'small muted' }, 'من'), a, h('span', { class: 'small muted' }, 'إلى'), b), get: () => [a.value, b.value] };
}

async function viewTransfers(main, menuBtn) {
  const box = h('div', { class: 'card tbl-wrap' });
  let timer;
  const q = h('input', { placeholder: 'رقم الحوالة أو اسم العميل/المستفيد', style: 'max-width:280px', oninput: () => { clearTimeout(timer); timer = setTimeout(load, 300); } });
  const stSel = sel('st', { '': 'كل الحالات', done: 'منفذة', cancelled: 'ملغاة' }, '', { style: 'width:auto', onchange: () => load() });
  const dr = dateRange(() => load());
  async function load() {
    const [from, to] = dr.get();
    const d = await api(`/api/transfers?from=${from}&to=${to}&st=${stSel.value}&q=${encodeURIComponent(q.value.trim())}`);
    const done = d.items.filter((t) => t.st === 'done');
    const sum = (k) => done.reduce((a, t) => a + t[k], 0);
    rc(box, 
      h('div', { class: 'row small muted', style: 'margin-bottom:8px' }, `${d.items.length} حوالة · منفذة ${done.length} · بالدينار `, ltr(kwd(sum('kwd'))), ' · العمولات ', ltr(kwd(sum('fee')))),
      h('table', {},
        h('thead', {}, h('tr', {}, ['رقم', 'الوقت', 'العميل', 'المستفيد', 'المبلغ', 'السعر', 'الإجمالي د.ك', 'الدفع', 'الموظف', 'الحالة', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, d.items.map((t) => h('tr', {},
          h('td', {}, t.id), h('td', { class: 'small' }, fmtTime(t.at)), h('td', {}, t.snap.cust.name), h('td', {}, t.snap.ben.name, h('div', { class: 'small muted' }, t.snap.ben.country || '')),
          h('td', {}, ltr(`${fcf(t.fc)} ${t.cur}`)), h('td', {}, ltr(String(t.rate))), h('td', {}, ltr(kwd(t.total))), h('td', { class: 'small' }, t.pay),
          h('td', { class: 'small' }, t.by),
          h('td', {}, t.st === 'cancelled' ? h('span', { class: 'tag bad', title: t.creason || '' }, 'ملغاة') : h('span', { class: 'tag ok' }, 'منفذة'), t.override && h('span', { class: 'tag', title: t.override.reason }, 'تجاوز')),
          h('td', {}, h('div', { class: 'row' },
            h('button', { class: 'btn ghost sm', onclick: () => printTrx(t) }, 'طباعة'),
            t.st === 'done' && can('trx.cancel') && h('button', { class: 'btn ghost sm', onclick: () => cancelDlg(`/api/transfers/${t.id}/cancel`, `إلغاء الحوالة ${t.id}`, load) }, 'إلغاء'))))))));
  }
  main.append(topBar('الحوالات والإيصالات', menuBtn), h('div', { class: 'row', style: 'margin-bottom:12px' }, dr.el, stSel, q), box);
  await load();
}

function cancelDlg(url, title, done) {
  const r = h('input', { placeholder: 'سبب الإلغاء', required: true });
  const err = h('div', { class: 'err' });
  modal(title, h('div', {}, r, err), (close) => [
    h('button', { class: 'btn danger', onclick: async () => {
      try { await api(url, { method: 'POST', body: { reason: r.value } }); close(); toast('تم الإلغاء'); done(); }
      catch (e) { err.textContent = e.message; }
    } }, 'تأكيد الإلغاء'),
    h('button', { class: 'btn ghost', onclick: close }, 'رجوع')]);
}

// ---------- currency exchange ----------
async function viewFx(main, menuBtn) {
  const cfg = await xcfg(true);
  let rates = await api('/api/fxrates');
  const st = { kind: 'sell', cur: rates.list[0]?.cur || '', cust: null };
  const formBox = h('div', { class: 'card' }), ratesBox = h('div', { class: 'card' }), listBox = h('div', { class: 'card tbl-wrap' });

  function renderForm() {
    const c = rates.list.find((x) => x.cur === st.cur);
    const rate = c ? (st.kind === 'buy' ? c.buy : c.sell) : null;
    const amt = h('input', { dir: 'ltr', inputmode: 'decimal', placeholder: '0.00', oninput: () => calc() });
    const out = h('div', { class: 'qgrid', style: 'margin-top:12px' });
    const cname = h('input', { placeholder: 'اسم العميل (اختياري)' });
    const err = h('div', { class: 'err' });
    function calc() {
      const v = parseFloat(amt.value);
      rc(out, h('div', { class: 'tot' }, h('div', { class: 'l' }, st.kind === 'buy' ? 'ندفع للعميل' : 'نستلم من العميل'),
        h('div', { class: 'v' }, ltr(v > 0 && rate ? kwd(Math.round(v * rate * 1000) / 1000) + ' KWD' : '—'))));
    }
    const go = h('button', { class: 'btn', onclick: async () => {
      err.textContent = '';
      go.disabled = true;
      try {
        const r = await api('/api/fx', { method: 'POST', body: { kind: st.kind, cur: st.cur, fc: amt.value, rate, cust: st.cust?.id, cname: cname.value } });
        toast(`تم ${r.id}`);
        printNode(fxReceipt(r, r.company));
        st.cust = null; renderForm(); loadList();
      } catch (e) { err.textContent = e.message; } finally { go.disabled = false; }
    } }, 'تنفيذ وطباعة');
    rc(formBox, h('h3', { class: 'ct' }, 'عملية صرف'),
      h('div', { class: 'seg', style: 'margin-bottom:10px' },
        h('button', { class: st.kind === 'sell' ? 'on' : '', onclick: () => { st.kind = 'sell'; renderForm(); } }, 'بيع للعميل'),
        h('button', { class: st.kind === 'buy' ? 'on' : '', onclick: () => { st.kind = 'buy'; renderForm(); } }, 'شراء من العميل')),
      h('div', { class: 'fgrid' },
        field('العملة', h('select', { onchange: (e) => { st.cur = e.target.value; renderForm(); } }, rates.list.map((x) => h('option', { value: x.cur, selected: x.cur === st.cur }, `${x.cur} ${x.name || ''}`)))),
        field('السعر (د.ك لكل وحدة)', h('div', { class: 'v', style: 'padding:9px 0;font-weight:700' }, ltr(rate ?? '—'))),
        field('المبلغ بالعملة', amt),
        field('العميل', st.cust ? h('div', { class: 'row' }, h('b', {}, st.cust.name), h('button', { class: 'btn ghost sm', onclick: () => { st.cust = null; renderForm(); } }, '✕')) : cname)),
      !st.cust && can('cust.view') && h('div', { style: 'margin-top:8px' }, h('div', { class: 'small muted' }, `ربط بعميل مسجل (إلزامي من ${cfg.limits.fxIdAbove} د.ك):`),
        custSearch(async (id) => { st.cust = (await api('/api/customers/' + id)).customer; renderForm(); })),
      out, h('div', { class: 'row', style: 'margin-top:12px' }, go, err));
    calc();
  }

  function renderRates(edit) {
    const draft = structuredClone(rates.list);
    const rows = () => draft.map((x, i) => h('tr', {},
      h('td', {}, edit ? h('input', { value: x.cur, dir: 'ltr', maxlength: 3, style: 'width:70px', oninput: (e) => { x.cur = e.target.value.toUpperCase(); } }) : h('b', {}, x.cur)),
      h('td', {}, edit ? h('input', { value: x.name || '', style: 'width:110px', oninput: (e) => { x.name = e.target.value; } }) : x.name || ''),
      h('td', {}, edit ? h('input', { value: x.buy, dir: 'ltr', style: 'width:90px', oninput: (e) => { x.buy = e.target.value; } }) : ltr(x.buy)),
      h('td', {}, edit ? h('input', { value: x.sell, dir: 'ltr', style: 'width:90px', oninput: (e) => { x.sell = e.target.value; } }) : ltr(x.sell)),
      edit && h('td', {}, h('button', { class: 'btn ghost sm', onclick: () => { draft.splice(i, 1); rc(tb, ...rows()); } }, '✕'))));
    const tb = h('tbody', {}, rows());
    rc(ratesBox, 
      h('div', { class: 'row' }, h('h3', { class: 'ct', style: 'margin:0' }, 'أسعار الصرف النقدي (د.ك لكل وحدة)'), h('span', { class: 'spacer' }),
        !edit && can('rates.edit') && h('button', { class: 'btn ghost sm', onclick: () => renderRates(true) }, 'تعديل'),
        edit && h('button', { class: 'btn ghost sm', onclick: () => { draft.push({ cur: '', name: '', buy: '', sell: '' }); rc(tb, ...rows()); } }, '+ عملة'),
        edit && h('button', { class: 'btn sm', onclick: async () => {
          try { await api('/api/fxrates', { method: 'PUT', body: { list: draft } }); rates = await api('/api/fxrates'); toast('تم الحفظ'); renderRates(false); if (!st.cur) st.cur = rates.list[0]?.cur; renderForm(); }
          catch (e) { toast(e.message, true); }
        } }, 'حفظ'),
        edit && h('button', { class: 'btn ghost sm', onclick: () => renderRates(false) }, 'إلغاء')),
      h('div', { class: 'small muted', style: 'margin:6px 0' }, `آخر تحديث: ${fmtTime(rates.at)}${rates.by ? ' — ' + rates.by : ''}`),
      h('table', {}, h('thead', {}, h('tr', {}, ['العملة', 'الاسم', 'شراء', 'بيع', edit ? '' : null].filter((x) => x != null).map((x) => h('th', {}, x)))), tb),
      !rates.list.length && !edit && h('div', { class: 'muted small', style: 'padding:8px' }, 'لا توجد أسعار. اضغط تعديل لإضافة العملات.'));
  }

  async function loadList() {
    const d = await api(`/api/fx?from=${todayStr()}`);
    rc(listBox, h('h3', { class: 'ct' }, 'عمليات اليوم'), h('table', {},
      h('thead', {}, h('tr', {}, ['رقم', 'الوقت', 'النوع', 'العميل', 'المبلغ', 'السعر', 'د.ك', 'الحالة', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, d.items.map((x) => h('tr', {},
        h('td', {}, x.id), h('td', { class: 'small' }, fmtTime(x.at)), h('td', {}, x.kind === 'buy' ? 'شراء' : 'بيع'), h('td', {}, x.cname || '—'),
        h('td', {}, ltr(`${fcf(x.fc)} ${x.cur}`)), h('td', {}, ltr(x.rate)), h('td', {}, ltr(kwd(x.kwd))),
        h('td', {}, x.st === 'cancelled' ? h('span', { class: 'tag bad' }, 'ملغاة') : h('span', { class: 'tag ok' }, 'منفذة')),
        h('td', {}, h('div', { class: 'row' }, h('button', { class: 'btn ghost sm', onclick: () => printNode(fxReceipt(x, cfg.company)) }, 'طباعة'),
          x.st === 'done' && can('trx.cancel') && h('button', { class: 'btn ghost sm', onclick: () => cancelDlg(`/api/fx/${x.id}/cancel`, `إلغاء ${x.id}`, loadList) }, 'إلغاء'))))))));
  }

  main.append(topBar('صرف العملات', menuBtn), h('div', { class: 'cols2' }, formBox, ratesBox), listBox);
  renderForm(); renderRates(false); await loadList();
}

// ---------- till ----------
async function viewTill(main, menuBtn) {
  const box = h('div');
  const users = can('users.manage') ? (await api('/api/users')).users : [];
  const uSel = users.length ? sel('u', Object.fromEntries([['', 'كل الموظفين'], ...users.map((u) => [u.u, u.name])]), '', { style: 'width:auto', onchange: () => load() }) : null;
  const dr = dateRange(() => load());
  async function load() {
    const [from, to] = dr.get();
    const d = await api(`/api/till?from=${from}&to=${to}${uSel?.value ? '&u=' + encodeURIComponent(uSel.value) : ''}`);
    const byPay = {};
    for (const t of d.transfers) { byPay[t.pay] = byPay[t.pay] || { n: 0, total: 0, fee: 0 }; byPay[t.pay].n += t.n; byPay[t.pay].total += t.total; byPay[t.pay].fee += t.fee; }
    const tTotal = d.transfers.reduce((a, t) => a + t.total, 0);
    const sold = d.fx.filter((x) => x.kind === 'sell').reduce((a, x) => a + x.kwd, 0);
    const bought = d.fx.filter((x) => x.kind === 'buy').reduce((a, x) => a + x.kwd, 0);
    const cashIn = (byPay['نقداً']?.total || 0) + sold - bought;
    const fxCur = {};
    for (const x of d.fx) { fxCur[x.cur] = fxCur[x.cur] || { in: 0, out: 0 }; if (x.kind === 'buy') fxCur[x.cur].in += x.fc; else fxCur[x.cur].out += x.fc; }
    const stat = (n, l) => h('div', { class: 'card stat' }, h('div', { class: 'n' }, ltr(n)), h('div', { class: 'l' }, l));
    rc(box, 
      h('div', { class: 'grid' },
        stat(kwd(tTotal), 'إجمالي الحوالات د.ك'), stat(kwd(d.transfers.reduce((a, t) => a + t.fee, 0)), 'العمولات د.ك'),
        stat(kwd(sold), 'مبيعات العملات د.ك'), stat(kwd(bought), 'مشتريات العملات د.ك'), stat(kwd(cashIn), 'صافي النقد بالدينار'),
        stat(String(d.cancelled), 'حوالات ملغاة')),
      h('div', { class: 'cols2' },
        h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'الحوالات حسب طريقة الدفع'), h('table', {},
          h('thead', {}, h('tr', {}, ['الطريقة', 'العدد', 'الإجمالي د.ك', 'العمولات'].map((x) => h('th', {}, x)))),
          h('tbody', {}, Object.entries(byPay).map(([k, v]) => h('tr', {}, h('td', {}, k), h('td', {}, v.n), h('td', {}, ltr(kwd(v.total))), h('td', {}, ltr(kwd(v.fee)))))))),
        h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'الحوالات حسب العملة'), h('table', {},
          h('thead', {}, h('tr', {}, ['العملة', 'العدد', 'المبلغ', 'د.ك'].map((x) => h('th', {}, x)))),
          h('tbody', {}, Object.values(d.transfers.reduce((m, t) => { const x = m[t.cur] || (m[t.cur] = { cur: t.cur, n: 0, fc: 0, kwd: 0 }); x.n += t.n; x.fc += t.fc; x.kwd += t.kwd; return m; }, {}))
            .map((x) => h('tr', {}, h('td', {}, x.cur), h('td', {}, x.n), h('td', {}, ltr(fcf(x.fc))), h('td', {}, ltr(kwd(x.kwd))))))))),
      h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'حركة العملات النقدية'), h('table', {},
        h('thead', {}, h('tr', {}, ['العملة', 'وارد (شراء)', 'صادر (بيع)', 'الصافي'].map((x) => h('th', {}, x)))),
        h('tbody', {}, Object.entries(fxCur).map(([c, v]) => h('tr', {}, h('td', {}, c), h('td', {}, ltr(fcf(v.in))), h('td', {}, ltr(fcf(v.out))), h('td', {}, ltr(fcf(v.in - v.out)))))))));
  }
  main.append(topBar('ملخص الصندوق', menuBtn, h('button', { class: 'btn ghost', onclick: () => print() }, 'طباعة')),
    h('div', { class: 'row', style: 'margin-bottom:12px' }, dr.el, uSel), box);
  await load();
}

// ---------- settings ----------
async function viewXcfg(main, menuBtn) {
  const c = await xcfg(true);
  const L = c.limits;
  const n = (name, v) => inp(name, v, { dir: 'ltr', inputmode: 'decimal' });
  const f = h('form', {},
    h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'بيانات الشركة (تظهر على الإيصال)'), h('div', { class: 'fgrid' },
      field('اسم الشركة', inp('c_name', c.company.name)), field('Company name', inp('c_nameEn', c.company.nameEn, { dir: 'ltr' })),
      field('العنوان', inp('c_addr', c.company.addr)), field('الهاتف', inp('c_phone', c.company.phone, { dir: 'ltr' })),
      field('رقم الترخيص', inp('c_license', c.company.license)), field('تذييل الإيصال', inp('c_footer', c.company.footer)))),
    h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'الحدود (بالدينار الكويتي، 0 = بدون حد)'), h('div', { class: 'fgrid' },
      field('حد الحوالة الواحدة', n('perTxn', L.perTxn)), field('الحد اليومي لكل عميل', n('daily', L.daily)),
      field('الحد الشهري لكل عميل', n('monthly', L.monthly)), field('الإقرار إلزامي من مبلغ', n('declAbove', L.declAbove)),
      field('صرف العملات يحتاج هوية من مبلغ', n('fxIdAbove', L.fxIdAbove)), field('العمولة الافتراضية', n('defaultFee', L.defaultFee)),
      h('label', { class: 'chip wide', style: 'width:fit-content' }, h('input', { type: 'checkbox', name: 'blockExpiredId', checked: L.blockExpiredId }), 'منع التحويل إذا كانت الهوية منتهية'))),
    h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'القوائم (كل عنصر في سطر)'), h('div', { class: 'fgrid' },
      field('أغراض التحويل', h('textarea', { name: 'purposes', rows: 6 }, c.purposes.join('\n'))),
      field('مصادر الأموال', h('textarea', { name: 'sources', rows: 6 }, c.sources.join('\n'))),
      field('طرق الدفع', h('textarea', { name: 'payMethods', rows: 4 }, c.payMethods.join('\n'))))),
    h('div', { class: 'card' }, h('h3', { class: 'ct' }, 'نص إقرار الهوية'), h('textarea', { name: 'declText', rows: 4 }, c.declText)),
    h('div', { class: 'row' }, h('button', { class: 'btn', type: 'submit' }, 'حفظ الإعدادات'), h('div', { class: 'err' })));
  formSubmit(f, async () => {
    const d = new FormData(f);
    const lines = (k) => String(d.get(k) || '').split('\n').map((x) => x.trim()).filter(Boolean);
    await api('/api/xcfg', { method: 'PUT', body: {
      company: { name: d.get('c_name'), nameEn: d.get('c_nameEn'), addr: d.get('c_addr'), phone: d.get('c_phone'), license: d.get('c_license'), footer: d.get('c_footer') },
      limits: { perTxn: d.get('perTxn'), daily: d.get('daily'), monthly: d.get('monthly'), declAbove: d.get('declAbove'), fxIdAbove: d.get('fxIdAbove'), defaultFee: d.get('defaultFee'), blockExpiredId: d.get('blockExpiredId') === 'on' },
      purposes: lines('purposes'), sources: lines('sources'), payMethods: lines('payMethods'), declText: d.get('declText'),
    } });
    XCFG = null; toast('تم حفظ الإعدادات');
  });
  main.append(topBar('إعدادات الصرافة والحدود', menuBtn), f);
}
