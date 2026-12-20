// MS Nextora v2 - Phase 3 screens: employees, attendance, leaves & requests, payroll
'use strict';

(() => {
  const at = NAV.findIndex((n) => n.sep === 'قريباً');
  NAV.splice(NAV.findIndex((n) => n.id === 'hr'), 1);
  NAV.splice(at, 0,
    { sep: 'الموارد البشرية' },
    { id: 'hr-emps', label: 'الموظفون', perm: 'hr.view', view: viewEmps },
    { id: 'hr-att', label: 'الحضور والجدول', perm: 'hr.view', view: viewAtt },
    { id: 'hr-leaves', label: 'الإجازات والطلبات', perm: 'hr.view', view: viewLeaves },
    { id: 'hr-pay', label: 'الرواتب', perm: 'hr.pay', view: viewPay });
  Object.assign(ACTS, {
    'hr.emp.create': 'إضافة موظف', 'hr.emp.update': 'تعديل موظف', 'hr.doc.add': 'إضافة مستند', 'hr.doc.del': 'حذف مستند',
    'hr.att.set': 'تعديل حضور', 'hr.leave.create': 'إضافة إجازة', 'hr.leave.decide': 'قرار إجازة', 'hr.req.decide': 'قرار طلب',
    'hr.bal': 'تعديل رصيد إجازات', 'hr.adj.add': 'إضافة مكافأة/خصم', 'hr.adj.del': 'حذف مكافأة/خصم', 'hr.ot.add': 'إضافة عمل إضافي',
    'hr.ot.del': 'حذف عمل إضافي', 'hr.loan.add': 'إضافة سلفة', 'hr.loan.stop': 'إيقاف سلفة', 'hr.pay.final': 'اعتماد الرواتب',
    'hr.pay.reopen': 'إعادة فتح الرواتب', 'hr.cfg': 'إعدادات الرواتب',
  });
})();

let HRMETA = null;
const hrMeta = async (fresh) => (HRMETA && !fresh ? HRMETA : (HRMETA = await api('/api/hr/meta')));
const brName = (id) => HRMETA?.branches.find((b) => b.id === id)?.name || id || '—';
const ST_CLS = { ok: 'ok', late: 'warn', absent: 'bad', excused: '', off: '', leave: '' };
const HIST = { join: 'تعيين', br: 'نقل فرع', job: 'تغيير وظيفة', basic: 'تغيير الراتب الأساسي', leave: 'إيقاف', rejoin: 'إعادة تفعيل' };
const canW = (p) => can(p) && HRMETA?.writable;
const roBanner = () => HRMETA.writable ? '' : h('div', { class: 'banner warn' },
  'وضع القراءة فقط: بيانات الموارد البشرية مشتركة مع الموقع الحالي، والتعديل مقفل في هذه النسخة (HR_WRITE). على اللابتوب التعديل مفتوح على القاعدة التجريبية.');
const brOpts = (all = 'كل الفروع') => Object.fromEntries([['', all], ...HRMETA.branches.map((b) => [b.id, b.name])]);
const monthStr = () => todayStr().slice(0, 7);
let EMPS = null;
const empList = async (fresh) => (EMPS && !fresh ? EMPS : (EMPS = (await api('/api/hr/emps')).items));
const empSel = async (name = 'e', value = '') => sel(name, Object.fromEntries([['', '— اختر الموظف —'], ...(await empList()).map((e) => [e.id, `${e.name}${e.code ? ' (' + e.code + ')' : ''}`])]), value);
function hrModal(title, content, actions) { modal(title, content, actions); content.closest('.modal').classList.add('wide'); }
function formModal(title, form, url, method, done, map) {
  const err = h('div', { class: 'err wide' });
  form.append(err);
  hrModal(title, form, (close) => [
    h('button', { class: 'btn', onclick: async () => {
      if (!form.reportValidity()) return;
      const d = Object.fromEntries(new FormData(form));
      try { await api(url, { method, body: map ? map(d) : d }); close(); toast('تم الحفظ'); done(); }
      catch (e) { err.textContent = e.message; }
    } }, 'حفظ'),
    h('button', { class: 'btn ghost', onclick: close }, 'إلغاء')]);
}

// ---------- employees ----------
const genderAr = (g) => (g === 'Male' ? 'ذكر' : g === 'Female' ? 'أنثى' : '—');

async function viewEmps(main, menuBtn) {
  await hrMeta(true);
  const box = h('div', { class: 'card tbl-wrap' }), alertBox = h('div');
  const brS = sel('br', brOpts(), '', { style: 'width:auto', onchange: () => load() });
  const actS = sel('act', { '1': 'على رأس العمل', '0': 'موقوف', all: 'الكل' }, '1', { style: 'width:auto', onchange: () => load() });
  const genS = sel('gender', { '': 'كل الأنواع', Male: 'ذكر', Female: 'أنثى' }, '', { style: 'width:auto', onchange: () => load() });
  const natS = sel('nat', { '': 'كل الجنسيات' }, '', { style: 'width:auto', onchange: () => load() });
  let timer, natsDone = false;
  const q = h('input', { placeholder: 'بحث بالاسم أو الرقم أو الهاتف', style: 'max-width:260px', oninput: () => { clearTimeout(timer); timer = setTimeout(load, 250); } });
  async function load() {
    const { items, nats } = await api(`/api/hr/emps?br=${brS.value}&act=${actS.value}&nat=${encodeURIComponent(natS.value)}&gender=${genS.value}&q=${encodeURIComponent(q.value.trim())}`);
    if (!natsDone && nats) { natsDone = true; for (const n of nats) natS.append(h('option', { value: n }, n)); }
    const m = items.filter((e) => e.gender === 'Male').length, f = items.filter((e) => e.gender === 'Female').length;
    rc(box, h('div', { class: 'small muted', style: 'margin-bottom:8px' }, `${items.length} موظف — ذكور ${m} · إناث ${f}`),
      h('table', {}, h('thead', {}, h('tr', {}, ['الرقم', 'الاسم', 'الفرع', 'الجنسية', 'النوع', 'الوظيفة', 'الهاتف', 'تنبيهات', 'الحالة'].map((x) => h('th', {}, x)))),
        h('tbody', {}, items.map((e) => h('tr', { class: 'click', onclick: () => empDetail(e.id, load) },
          h('td', {}, e.code || '—'), h('td', {}, h('b', {}, e.name)), h('td', {}, brName(e.br)), h('td', {}, e.nat || '—'), h('td', {}, genderAr(e.gender)), h('td', {}, e.job || '—'), h('td', {}, ltr(e.phone || '—')),
          h('td', {}, e.alerts.map((a) => h('span', { class: 'tag ' + (a.expired ? 'bad' : 'warn'), title: a.d }, `${a.label} ${a.expired ? 'منتهية' : 'تنتهي ' + a.d}`))),
          h('td', {}, e.act ? h('span', { class: 'tag ok' }, 'فعّال') : h('span', { class: 'tag bad' }, 'موقوف')))))));
  }
  const al = await api('/api/hr/alerts');
  if (al.expiring.length || al.pendingLeaves || al.pendingReqs) {
    rc(alertBox, h('div', { class: 'banner warn' },
      al.pendingLeaves ? h('div', {}, `إجازات بانتظار الاعتماد: ${al.pendingLeaves}`) : null,
      al.pendingReqs ? h('div', {}, `طلبات موظفين بانتظار الرد: ${al.pendingReqs}`) : null,
      al.expiring.length ? h('details', {}, h('summary', {}, `مستندات منتهية أو قريبة الانتهاء: ${al.expiring.length}`),
        h('ul', { style: 'margin:6px 0' }, al.expiring.map((x) => h('li', {}, `${x.name} — ${x.what}: `, ltr(x.d), x.expired ? ' (منتهية)' : '')))) : null));
  }
  main.append(topBar('الموظفون', menuBtn, canW('hr.edit') && h('button', { class: 'btn', onclick: () => empForm(null, load) }, '+ موظف جديد')),
    roBanner(), alertBox, h('div', { class: 'row', style: 'margin-bottom:12px' }, brS, actS, natS, genS, q), box);
  await load();
}

function empForm(d, done) {
  const e = d?.emp || {}, p = d?.prof || {}, pay = d?.pay || {};
  const jobs = h('datalist', { id: 'dl-jobs' }, HRMETA.jobs.map((j) => h('option', { value: j })));
  const f = h('form', { class: 'fgrid' },
    h('h4', { class: 'wide' }, 'البيانات الوظيفية'),
    field('الاسم *', inp('name', e.name, { required: true })), field('الرقم الوظيفي', inp('code', e.code, { dir: 'ltr' })),
    field('الفرع', sel('br', brOpts('— بدون —'), e.br)), field('الوظيفة', inp('job', e.job, { list: 'dl-jobs' })),
    field('الهاتف', inp('phone', e.phone, { dir: 'ltr' })), field('الترتيب', inp('ord', e.ord ?? 0, { type: 'number' })),
    d && h('label', { class: 'chip wide', style: 'width:fit-content' }, h('input', { type: 'checkbox', name: 'act', checked: !!e.act }), 'على رأس العمل'),
    h('h4', { class: 'wide' }, 'البيانات الشخصية'),
    field('الجنسية', inp('p_nat', p.nat, { list: 'dl-nats' })), field('النوع', sel('p_gender', { '': '—', Male: 'ذكر', Female: 'أنثى' }, p.gender || '')), field('تاريخ الميلاد', inp('p_dob', p.dob, { type: 'date' })),
    field('الرقم المدني', inp('p_civil', p.civil, { dir: 'ltr' })), field('انتهاء البطاقة المدنية', inp('p_civilExp', p.civilExp, { type: 'date' })),
    field('رقم الجواز', inp('p_passport', p.passport, { dir: 'ltr' })), field('انتهاء الجواز', inp('p_passportExp', p.passportExp, { type: 'date' })),
    field('تاريخ التعيين', inp('p_join', p.join, { type: 'date' })), field('البريد', inp('p_email', p.email, { dir: 'ltr', type: 'email' })),
    field('العنوان', inp('p_addr', p.addr)), field('للطوارئ', inp('p_emergency', p.emergency)),
    field('ملاحظات', h('textarea', { name: 'p_notes', rows: 2 }, p.notes || ''), true),
    can('hr.pay') && [h('h4', { class: 'wide' }, 'الراتب (د.ك)'),
      field('الأساسي', inp('s_basic', pay.basic, { dir: 'ltr', inputmode: 'decimal' })), field('بدل السكن', inp('s_housing', pay.housing, { dir: 'ltr', inputmode: 'decimal' })),
      field('بدل المواصلات', inp('s_transport', pay.transport, { dir: 'ltr', inputmode: 'decimal' })), field('بدلات أخرى', inp('s_other', pay.other, { dir: 'ltr', inputmode: 'decimal' })),
      field('طريقة الصرف', sel('s_method', { bank: 'تحويل بنكي', cash: 'نقداً' }, pay.method || 'bank')), field('البنك', inp('s_bank', pay.bank)),
      field('IBAN', inp('s_iban', pay.iban, { dir: 'ltr' }), true)],
    jobs, h('datalist', { id: 'dl-nats' }, ['INDIAN', 'EGYPTIAN', 'PHILIPPINES', 'PAKISTANI', 'BANGLADESHI', 'NEPALESE', 'SRI LANKA', 'JORDANIAN', 'KUWAITI', 'SYRIAN'].map((n) => h('option', { value: n }))));
  const map = (x) => {
    const pick = (pre) => Object.fromEntries(Object.entries(x).filter(([k]) => k.startsWith(pre)).map(([k, v]) => [k.slice(2), v]));
    return { name: x.name, code: x.code, br: x.br, job: x.job, phone: x.phone, ord: x.ord, act: d ? x.act === 'on' : undefined,
      prof: pick('p_'), pay: can('hr.pay') ? pick('s_') : undefined };
  };
  formModal(d ? `تعديل: ${e.name}` : 'موظف جديد', f, d ? '/api/hr/emps/' + e.id : '/api/hr/emps', d ? 'PUT' : 'POST', () => { EMPS = null; done(); }, map);
}

async function empDetail(id, reload) {
  const d = await api('/api/hr/emps/' + id);
  const e = d.emp, p = d.prof;
  const kv = (pairs) => h('div', { class: 'kv2' }, pairs.filter(([, v]) => v || v === 0).flatMap(([k, v]) => [h('span', {}, k), h('span', {}, v)]));
  const tabs = {
    'البيانات': () => h('div', {},
      d.alerts.length ? h('div', { class: 'banner warn' }, d.alerts.map((a) => `${a.label} ${a.expired ? 'منتهية' : 'تنتهي'} ${a.d}`).join(' — ')) : null,
      kv([['الرقم الوظيفي', e.code], ['الفرع', brName(e.br)], ['الوظيفة', e.job], ['الهاتف', e.phone && ltr(e.phone)], ['الجنسية', p.nat], ['النوع', p.gender && genderAr(p.gender)], ['تاريخ الميلاد', p.dob],
        ['الرقم المدني', p.civil && ltr(p.civil)], ['انتهاء البطاقة', p.civilExp], ['الجواز', p.passport && ltr(p.passport)], ['انتهاء الجواز', p.passportExp],
        ['تاريخ التعيين', p.join], ['البريد', p.email], ['العنوان', p.addr], ['للطوارئ', p.emergency], ['ملاحظات', p.notes]]),
      d.pay && [h('h4', {}, 'الراتب'), kv([['الأساسي', ltr(kwd(d.pay.basic))], ['السكن', ltr(kwd(d.pay.housing))], ['المواصلات', ltr(kwd(d.pay.transport))],
        ['أخرى', ltr(kwd(d.pay.other))], ['الصرف', d.pay.method === 'cash' ? 'نقداً' : `${d.pay.bank || ''} `], ['IBAN', d.pay.iban && ltr(d.pay.iban)]])]),
    'الإجازات': () => h('div', {},
      h('div', { class: 'grid' },
        ...[['الرصيد السنوي', d.balance.annual], ['مرحّل', d.balance.carry], ['المستخدم هذه السنة', d.balance.used], ['المتبقي', d.balance.left]]
          .map(([l, n]) => h('div', { class: 'card stat' }, h('div', { class: 'n' }, n), h('div', { class: 'l' }, l)))),
      canW('hr.edit') && h('button', { class: 'btn ghost sm', onclick: () => {
        const f = h('form', { class: 'fgrid' }, field('أيام الإجازة السنوية', inp('annual', d.balance.annual, { type: 'number', step: '0.5' })), field('مرحّل من السنة السابقة', inp('carry', d.balance.carry, { type: 'number', step: '0.5' })));
        formModal('رصيد الإجازات', f, '/api/hr/bal/' + id, 'PUT', () => empDetail(id, reload));
      } }, 'تعديل الرصيد'),
      leaveTable(d.leaves, () => empDetail(id, reload), true)),
    'المستندات': () => h('div', {},
      d.docs.length ? h('table', {}, h('tbody', {}, d.docs.map((x) => h('tr', {},
        h('td', {}, h('a', { href: '/api/hr/docs/' + x.id, target: '_blank', rel: 'noopener' }, x.name)), h('td', { class: 'small' }, x.exp ? 'ينتهي ' + x.exp : ''),
        h('td', { class: 'small muted' }, `${Math.round((x.size || 0) / 1024)} KB · ${x.by || ''}`),
        h('td', {}, canW('hr.edit') && h('button', { class: 'btn ghost sm', onclick: async () => { if (!confirm('حذف المستند؟')) return; await api('/api/hr/docs/' + x.id, { method: 'DELETE' }); empDetail(id, reload); } }, 'حذف')))))) : h('div', { class: 'muted small' }, 'لا توجد مستندات'),
      canW('hr.edit') && h('button', { class: 'btn ghost sm', style: 'margin-top:10px', onclick: () => docUpload(id, () => empDetail(id, reload)) }, '+ رفع مستند')),
    'السجل': () => d.hist.length ? h('table', {}, h('tbody', {}, d.hist.map((x) => h('tr', {},
      h('td', { class: 'small' }, fmtTime(x.at)), h('td', {}, HIST[x.k] || x.k),
      h('td', {}, x.k === 'br' || x.k === 'join' ? [x.a && brName(x.a), x.a && ' ← ', brName(x.b)] : [x.a, x.a && ' ← ', x.b]), h('td', { class: 'small muted' }, x.by || ''))))) : h('div', { class: 'muted small' }, 'لا يوجد'),
  };
  const body = h('div');
  const tabBar = h('div', { class: 'seg', style: 'margin-bottom:12px' });
  const show = (k) => { rc(tabBar, Object.keys(tabs).map((t) => h('button', { class: t === k ? 'on' : '', onclick: () => show(t) }, t))); rc(body, tabs[k]()); };
  const wrap = h('div', {}, tabBar, body);
  hrModal(`${e.name}${e.act ? '' : ' (موقوف)'}`, wrap, (close) => [
    canW('hr.edit') && h('button', { class: 'btn', onclick: () => { close(); empForm(d, () => { reload?.(); empDetail(id, reload); }); } }, 'تعديل'),
    h('button', { class: 'btn ghost', onclick: close }, 'إغلاق')]);
  show('البيانات');
}

function docUpload(id, done) {
  const file = h('input', { type: 'file', accept: 'application/pdf,image/png,image/jpeg,image/webp', required: true });
  const f = h('form', { class: 'fgrid' }, field('اسم المستند', inp('name', '', { required: true, placeholder: 'مثال: صورة البطاقة المدنية' })),
    field('تاريخ الانتهاء', inp('exp', '', { type: 'date' })), field('الملف (PDF أو صورة، حتى 1MB)', file, true));
  const err = h('div', { class: 'err wide' });
  f.append(err);
  hrModal('رفع مستند', f, (close) => [
    h('button', { class: 'btn', onclick: async () => {
      if (!f.reportValidity()) return;
      const fl = file.files[0];
      if (fl.size > 1024 * 1024) return (err.textContent = 'حجم الملف أكبر من 1 ميغابايت');
      const data = await new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.onerror = rej; r.readAsDataURL(fl); });
      try { await api(`/api/hr/emps/${id}/docs`, { method: 'POST', body: { name: f.name.value, exp: f.exp.value, mime: fl.type, data } }); close(); toast('تم الرفع'); done(); }
      catch (x) { err.textContent = x.message; }
    } }, 'رفع'),
    h('button', { class: 'btn ghost', onclick: close }, 'إلغاء')]);
}

// ---------- attendance ----------
async function viewAtt(main, menuBtn) {
  await hrMeta();
  const box = h('div');
  const brS = sel('br', brOpts(), '', { style: 'width:auto', onchange: () => show(cur) });
  const tabBar = h('div', { class: 'seg' });
  let cur = 'day';
  const tabs = { day: 'الحضور اليومي', month: 'الملخص الشهري', sched: 'جدول الدوام' };
  function show(k) { cur = k; rc(tabBar, Object.entries(tabs).map(([t, l]) => h('button', { class: t === k ? 'on' : '', onclick: () => show(t) }, l))); ({ day, month, sched })[k](); }

  async function day(d = todayStr()) {
    const dI = h('input', { type: 'date', value: d, style: 'width:auto', onchange: () => day(dI.value) });
    const r = await api(`/api/hr/att?d=${d}&br=${brS.value}`);
    const cnt = (st) => r.rows.filter((x) => x.st === st).length;
    rc(box, h('div', { class: 'row', style: 'margin:12px 0' }, dI,
      ...['ok', 'late', 'absent', 'leave', 'excused', 'off'].map((st) => h('span', { class: 'tag ' + (ST_CLS[st] || '') }, `${HRMETA.attSt[st]}: ${cnt(st)}`))),
      !r.hasSched && h('div', { class: 'banner info' }, 'لا يوجد جدول دوام لهذا اليوم، لذلك لا يمكن تحديد الغياب والتأخير تلقائياً.'),
      h('div', { class: 'card tbl-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['الموظف', 'الفرع', 'الدوام', 'الدخول', 'الخروج', 'الحالة', 'تأخير', 'ملاحظة', canW('hr.edit') ? 'تعديل الحالة' : ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, r.rows.map((x) => h('tr', {},
          h('td', {}, h('b', {}, x.name)), h('td', { class: 'small' }, brName(x.br)), h('td', { class: 'small' }, ltr(x.shift || '—')),
          h('td', {}, ltr(x.first || '—')), h('td', {}, ltr(x.last || '—')),
          h('td', {}, x.st ? h('span', { class: 'tag ' + (ST_CLS[x.st] || '') }, HRMETA.attSt[x.st] + (x.leave ? ` (${HRMETA.leaveTypes[x.leave] || x.leave})` : '')) : '—', x.manual && h('span', { class: 'small muted', title: 'عدّلها ' + (x.manual.by || '') }, ' ✎')),
          h('td', {}, x.lateMin ? ltr(x.lateMin + ' د') : ''), h('td', { class: 'small' }, x.manual?.n || ''),
          h('td', {}, canW('hr.edit') && h('select', { style: 'width:auto', onchange: async (ev) => {
            const st = ev.target.value;
            const n = st ? prompt('ملاحظة (اختياري)', x.manual?.n || '') ?? '' : '';
            try { await api('/api/hr/attm', { method: 'PUT', body: { e: x.id, d, st, n } }); toast('تم'); day(d); } catch (er) { toast(er.message, true); }
          } }, h('option', { value: '' }, x.manual ? 'تلقائي' : '—'), Object.entries(HRMETA.attSt).map(([k, l]) => h('option', { value: k, selected: x.manual?.st === k }, l))))))))));
  }
  async function month(m = monthStr()) {
    const mI = h('input', { type: 'month', value: m, style: 'width:auto', onchange: () => month(mI.value) });
    const r = await api(`/api/hr/att/month?m=${m}&br=${brS.value}`);
    const days = [...Array(r.last)].map((_, i) => i + 1);
    const ch = { ok: '✓', late: 'ت', absent: 'غ', leave: 'إ', excused: 'ع', off: '·', '': '' };
    rc(box, h('div', { class: 'row', style: 'margin:12px 0' }, mI, h('span', { class: 'small muted' }, '✓ حاضر · ت متأخر · غ غائب · إ إجازة · ع معذور · · راحة'),
      h('span', { class: 'spacer' }), h('button', { class: 'btn ghost sm', onclick: () => print() }, 'طباعة')),
      h('div', { class: 'card tbl-wrap' }, h('table', { class: 'att-month' },
        h('thead', {}, h('tr', {}, h('th', {}, 'الموظف'), days.map((i) => h('th', {}, i)), ['حضور', 'تأخير', 'دقائق', 'غياب', 'إجازة'].map((x) => h('th', {}, x)))),
        h('tbody', {}, r.rows.map((x) => h('tr', {}, h('td', {}, x.name),
          days.map((i) => h('td', { class: 'c ' + (ST_CLS[x.days[i]] || '') }, ch[x.days[i]] ?? '')),
          h('td', {}, x.ok), h('td', {}, x.late), h('td', {}, x.lateMin), h('td', {}, x.absent), h('td', {}, x.leave)))))));
  }
  async function sched(d = todayStr()) {
    if (!brS.value) return rc(box, h('div', { class: 'banner info', style: 'margin-top:12px' }, 'اختر الفرع لعرض جدول الدوام'));
    const dI = h('input', { type: 'date', value: d, style: 'width:auto', onchange: () => sched(dI.value) });
    const r = await api(`/api/hr/sched?br=${brS.value}&d=${d}`);
    const wd = (x) => new Date(x + 'T12:00:00').toLocaleDateString('ar-KW', { weekday: 'short', day: 'numeric', month: 'numeric' });
    rc(box, h('div', { class: 'row', style: 'margin:12px 0' }, h('span', { class: 'small muted' }, 'أسبوع يبدأ من'), dI,
      h('span', { class: 'small muted' }, 'الجدول يُدار من الموقع الحالي ويُعرض هنا للقراءة')),
      h('div', { class: 'card tbl-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, 'الموظف'), r.grid.map((g) => h('th', {}, wd(g.d))))),
        h('tbody', {}, r.emps.map((e) => h('tr', {}, h('td', {}, h('b', {}, e.name), h('div', { class: 'small muted' }, e.job || '')),
          r.grid.map((g) => h('td', { class: 'small', dir: 'ltr', style: 'text-align:center' }, g.cells[e.id] ?? (g.from ? 'راحة' : '—')))))))));
  }
  main.append(topBar('الحضور والجدول', menuBtn), h('div', { class: 'row' }, tabBar, brS), box);
  show('day');
}

// ---------- leaves ----------
function leaveTable(items, reload, compact) {
  const ST = { pend: ['بانتظار', 'warn'], ok: ['معتمدة', 'ok'], no: ['مرفوضة', 'bad'] };
  if (!items.length) return h('div', { class: 'muted small', style: 'padding:8px' }, 'لا توجد إجازات');
  return h('div', { class: 'tbl-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, [!compact && 'الموظف', 'النوع', 'من', 'إلى', 'الأيام', 'الحالة', 'ملاحظة', ''].filter((x) => x !== false).map((x) => h('th', {}, x)))),
    h('tbody', {}, items.map((l) => h('tr', {},
      !compact && h('td', {}, h('b', {}, l.ename || l.e), h('div', { class: 'small muted' }, brName(l.br))),
      h('td', {}, HRMETA.leaveTypes[l.k] || l.k), h('td', {}, ltr(l.d1)), h('td', {}, ltr(l.d2)), h('td', {}, l.days),
      h('td', {}, h('span', { class: 'tag ' + (ST[l.st]?.[1] || '') }, ST[l.st]?.[0] || l.st || '—'), l.dby && h('div', { class: 'small muted' }, l.dby)),
      h('td', { class: 'small' }, [l.n, l.dn && ` — ${l.dn}`]),
      h('td', {}, canW('hr.approve') && h('div', { class: 'row' },
        l.st !== 'ok' && h('button', { class: 'btn sm', onclick: () => decide(l.id, 'ok') }, 'اعتماد'),
        l.st !== 'no' && h('button', { class: 'btn ghost sm', onclick: () => decide(l.id, 'no') }, 'رفض'))))))));
  async function decide(id, st) {
    const dn = st === 'no' ? prompt('سبب الرفض') : '';
    if (dn === null) return;
    try { await api(`/api/hr/leaves/${id}/decide`, { method: 'POST', body: { st, dn } }); toast('تم'); reload(); } catch (e) { toast(e.message, true); }
  }
}

async function viewLeaves(main, menuBtn) {
  await hrMeta();
  const box = h('div', { class: 'card' }), reqBox = h('div', { class: 'card' });
  const stS = sel('st', { '': 'كل الحالات', pend: 'بانتظار الاعتماد', ok: 'معتمدة', no: 'مرفوضة' }, 'pend', { style: 'width:auto', onchange: () => load() });
  const yI = h('input', { type: 'number', value: todayStr().slice(0, 4), style: 'width:100px', onchange: () => load() });
  async function load() {
    const { items } = await api(`/api/hr/leaves?st=${stS.value}&y=${yI.value}`);
    rc(box, h('h3', { class: 'ct' }, 'الإجازات'), leaveTable(items, load));
    const r = await api('/api/hr/ereqs');
    const KR = { perm: 'استئذان' };
    rc(reqBox, h('h3', { class: 'ct' }, 'طلبات الموظفين'), r.items.length ? h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['الموظف', 'النوع', 'التفاصيل', 'التاريخ', 'الحالة', ''].map((x) => h('th', {}, x)))),
      h('tbody', {}, r.items.map((q) => h('tr', {},
        h('td', {}, h('b', {}, q.ename || q.e)), h('td', {}, KR[q.k] || q.k),
        h('td', { class: 'small' }, typeof q.v === 'object' && q.v ? [q.v.d, q.v.from && ` ${q.v.from}–${q.v.to}`, q.v.n && ` · ${q.v.n}`] : String(q.v || '')),
        h('td', { class: 'small' }, fmtTime(q.at)),
        h('td', {}, q.st === 'ok' ? h('span', { class: 'tag ok' }, 'موافق') : q.st === 'no' ? h('span', { class: 'tag bad' }, 'مرفوض') : h('span', { class: 'tag warn' }, 'بانتظار')),
        h('td', {}, canW('hr.approve') && h('div', { class: 'row' },
          q.st !== 'ok' && h('button', { class: 'btn sm', onclick: () => dec(q.id, 'ok') }, 'موافقة'),
          q.st !== 'no' && h('button', { class: 'btn ghost sm', onclick: () => dec(q.id, 'no') }, 'رفض')))))))) : h('div', { class: 'muted small' }, 'لا توجد طلبات'));
  }
  async function dec(id, st) {
    const dn = st === 'no' ? prompt('السبب') : '';
    if (dn === null) return;
    try { await api(`/api/hr/ereqs/${id}/decide`, { method: 'POST', body: { st, dn } }); toast('تم'); load(); } catch (e) { toast(e.message, true); }
  }
  async function newLeave() {
    const f = h('form', { class: 'fgrid' },
      field('الموظف *', await empSel()), field('النوع', sel('k', HRMETA.leaveTypes, 'annual')),
      field('من *', inp('d1', todayStr(), { type: 'date', required: true })), field('إلى *', inp('d2', todayStr(), { type: 'date', required: true })),
      field('عدد الأيام (فارغ = حسب التاريخ)', inp('days', '', { type: 'number', step: '0.5' })), field('ملاحظة', inp('n', '')),
      can('hr.approve') && h('label', { class: 'chip wide', style: 'width:fit-content' }, h('input', { type: 'checkbox', name: 'approve', checked: true }), 'اعتماد مباشرة'));
    formModal('إجازة جديدة', f, '/api/hr/leaves', 'POST', load, (d) => ({ ...d, approve: d.approve === 'on' }));
  }
  main.append(topBar('الإجازات والطلبات', menuBtn, canW('hr.edit') && h('button', { class: 'btn', onclick: newLeave }, '+ إجازة')),
    roBanner(), h('div', { class: 'row', style: 'margin-bottom:12px' }, stS, h('span', { class: 'small muted' }, 'السنة'), yI), box, reqBox);
  await load();
}

// ---------- payroll ----------
async function viewPay(main, menuBtn) {
  await hrMeta(true);
  const box = h('div'), extra = h('div');
  const mI = h('input', { type: 'month', value: monthStr(), style: 'width:auto', onchange: () => load() });
  let run = null;
  async function load() {
    run = await api('/api/hr/pay?m=' + mI.value);
    const T = run.totals, final = run.st === 'final';
    const stat = (n, l) => h('div', { class: 'card stat' }, h('div', { class: 'n' }, ltr(n)), h('div', { class: 'l' }, l));
    rc(box,
      h('div', { class: 'banner ' + (final ? 'info' : 'warn') }, final
        ? `رواتب ${run.m} معتمدة بواسطة ${run.savedBy || ''} — ${fmtTime(run.savedAt)}`
        : `مسودة محسوبة الآن من بيانات الموظفين والإضافي والسلف والخصومات. اعتمدها لتثبيت الأرقام وخصم أقساط السلف.`),
      h('div', { class: 'grid' }, stat(T.n, 'موظف'), stat(kwd(T.gross), 'الإجمالي'), stat(kwd(T.ded + T.loanAmt + T.unpaidAmt), 'الخصومات'), stat(kwd(T.net), 'الصافي')),
      h('div', { class: 'card tbl-wrap' }, h('table', { class: 'pay-tbl' },
        h('thead', {}, h('tr', {}, ['الموظف', 'الفرع', 'الأساسي', 'البدلات', 'إضافي', 'حوافز', 'مكافآت', 'خصومات', 'بدون راتب', 'سلف', 'الصافي', 'الصرف'].map((x) => h('th', {}, x)))),
        h('tbody', {}, run.rows.map((r) => h('tr', { class: r.noPay ? 'muted' : '' },
          h('td', {}, h('b', {}, r.name), r.noPay && h('div', { class: 'small bad-t' }, 'لا يوجد راتب مسجل')), h('td', { class: 'small' }, r.br),
          ...[r.basic, r.allow, r.otAmt, r.inc, r.bonus, r.ded, r.unpaidAmt, r.loanAmt].map((v) => h('td', {}, v ? ltr(kwd(v)) : '')),
          h('td', {}, h('b', {}, ltr(kwd(r.net)))), h('td', { class: 'small' }, r.method === 'cash' ? 'نقداً' : r.bank || '')))),
        h('tfoot', {}, h('tr', {}, h('th', {}, 'الإجمالي'), h('th', {}),
          ...['basic', 'allow', 'otAmt', 'inc', 'bonus', 'ded', 'unpaidAmt', 'loanAmt', 'net'].map((k) => h('th', {}, ltr(kwd(T[k])))), h('th', {}))))));
    const acts = [];
    if (!final && canW('hr.pay')) acts.push(h('button', { class: 'btn', onclick: async () => {
      if (!confirm(`اعتماد رواتب ${run.m}؟ الصافي ${kwd(T.net)} د.ك`)) return;
      try { await api('/api/hr/pay/final', { method: 'POST', body: { m: run.m } }); toast('تم الاعتماد'); load(); } catch (e) { toast(e.message, true); }
    } }, 'اعتماد الرواتب'));
    if (final && canW('hr.pay') && ['owner', 'admin'].includes(state.user.role)) acts.push(h('button', { class: 'btn ghost', onclick: async () => {
      if (!confirm('إعادة فتح الشهر؟ سيُعاد الحساب من البيانات الحالية')) return;
      try { await api('/api/hr/pay/reopen', { method: 'POST', body: { m: run.m } }); load(); } catch (e) { toast(e.message, true); }
    } }, 'إعادة فتح'));
    acts.push(h('button', { class: 'btn ghost', onclick: exportCsv }, 'تصدير Excel'), h('button', { class: 'btn ghost', onclick: printSheet }, 'طباعة الكشف'),
      h('button', { class: 'btn ghost', onclick: printSlips }, 'قسائم الرواتب'), h('button', { class: 'btn ghost', onclick: cfgForm }, 'الإعدادات'));
    rc(actBox, acts);
    await loadExtra(final);
  }
  const actBox = h('div', { class: 'row' });

  async function loadExtra(final) {
    const d = await api('/api/hr/adj?m=' + mI.value);
    const w = canW('hr.pay') && !final;
    const del = (url) => async () => { if (!confirm('حذف؟')) return; try { await api(url, { method: 'DELETE' }); load(); } catch (e) { toast(e.message, true); } };
    rc(extra, h('div', { class: 'cols2' },
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { class: 'ct', style: 'margin:0' }, 'مكافآت وخصومات الشهر'), h('span', { class: 'spacer' }),
        w && h('button', { class: 'btn ghost sm', onclick: async () => {
          const f = h('form', { class: 'fgrid' }, field('الموظف *', await empSel()), field('النوع', sel('k', { bonus: 'مكافأة', ded: 'خصم' }, 'bonus')),
            field('المبلغ (د.ك) *', inp('amt', '', { dir: 'ltr', required: true, inputmode: 'decimal' })), field('السبب', inp('n', '')));
          formModal('مكافأة / خصم', f, '/api/hr/adj', 'POST', load, (x) => ({ ...x, m: mI.value }));
        } }, '+ إضافة')),
        d.adj.length ? h('table', {}, h('tbody', {}, d.adj.map((a) => h('tr', {}, h('td', {}, a.ename), h('td', {}, h('span', { class: 'tag ' + (a.k === 'bonus' ? 'ok' : 'bad') }, a.k === 'bonus' ? 'مكافأة' : 'خصم')),
          h('td', {}, ltr(kwd(a.amt))), h('td', { class: 'small' }, a.n || ''), h('td', {}, w && h('button', { class: 'btn ghost sm', onclick: del('/api/hr/adj/' + a.id) }, '✕')))))) : h('div', { class: 'muted small' }, 'لا يوجد')),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { class: 'ct', style: 'margin:0' }, 'العمل الإضافي'), h('span', { class: 'spacer' }),
        w && h('button', { class: 'btn ghost sm', onclick: async () => {
          const f = h('form', { class: 'fgrid' }, field('الموظف *', await empSel()), field('التاريخ *', inp('d', `${mI.value}-01`, { type: 'date', required: true })),
            field('الساعات *', inp('h', '', { type: 'number', step: '0.25', required: true })), field('النوع', sel('k', { normal: `عادي ×${HRMETA.cfg.otNormal}`, rest: `يوم راحة ×${HRMETA.cfg.otRest}`, holiday: `عطلة رسمية ×${HRMETA.cfg.otHoliday}` }, 'normal')),
            field('ملاحظة', inp('n', ''), true));
          formModal('عمل إضافي', f, '/api/hr/ot', 'POST', load);
        } }, '+ إضافة')),
        d.ot.length ? h('table', {}, h('tbody', {}, d.ot.map((o) => h('tr', {}, h('td', {}, o.ename), h('td', {}, ltr(o.d)), h('td', {}, `${o.h} س`),
          h('td', { class: 'small' }, { normal: 'عادي', rest: 'راحة', holiday: 'عطلة' }[o.k] || o.k), h('td', {}, w && h('button', { class: 'btn ghost sm', onclick: del('/api/hr/ot/' + o.id) }, '✕')))))) : h('div', { class: 'muted small' }, 'لا يوجد'))),
      h('div', { class: 'card' }, h('div', { class: 'row' }, h('h3', { class: 'ct', style: 'margin:0' }, 'السلف'), h('span', { class: 'spacer' }),
        canW('hr.pay') && h('button', { class: 'btn ghost sm', onclick: async () => {
          const f = h('form', { class: 'fgrid' }, field('الموظف *', await empSel()), field('مبلغ السلفة *', inp('amt', '', { dir: 'ltr', required: true, inputmode: 'decimal' })),
            field('القسط الشهري *', inp('inst', '', { dir: 'ltr', required: true, inputmode: 'decimal' })), field('بداية الخصم *', inp('m1', mI.value, { type: 'month', required: true })),
            field('ملاحظة', inp('n', ''), true));
          formModal('سلفة جديدة', f, '/api/hr/loans', 'POST', load);
        } }, '+ سلفة')),
        d.loans.length ? h('div', { class: 'tbl-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['الموظف', 'المبلغ', 'القسط', 'من', 'المدفوع', 'المتبقي', 'الحالة', ''].map((x) => h('th', {}, x)))),
          h('tbody', {}, d.loans.map((l) => h('tr', {}, h('td', {}, l.ename), h('td', {}, ltr(kwd(l.amt))), h('td', {}, ltr(kwd(l.inst))), h('td', {}, ltr(l.m1)),
            h('td', {}, ltr(kwd(l.paid))), h('td', {}, h('b', {}, ltr(kwd(l.left)))),
            h('td', {}, l.left <= 0 ? h('span', { class: 'tag ok' }, 'مسددة') : l.stop ? h('span', { class: 'tag bad' }, 'موقوفة') : h('span', { class: 'tag warn' }, 'جارية')),
            h('td', {}, canW('hr.pay') && l.left > 0 && h('button', { class: 'btn ghost sm', onclick: async () => {
              await api('/api/hr/loans/' + l.id, { method: 'PUT', body: { stop: !l.stop } }); load();
            } }, l.stop ? 'استئناف' : 'إيقاف'))))))) : h('div', { class: 'muted small' }, 'لا توجد سلف')));
  }

  function exportCsv() {
    const head = ['الرقم', 'الموظف', 'الفرع', 'الأساسي', 'البدلات', 'إضافي', 'حوافز', 'مكافآت', 'خصومات', 'بدون راتب', 'سلف', 'الإجمالي', 'الصافي', 'طريقة الصرف', 'البنك', 'IBAN'];
    const rows = run.rows.map((r) => [r.code, r.name, r.br, r.basic, r.allow, r.otAmt, r.inc, r.bonus, r.ded, r.unpaidAmt, r.loanAmt, r.gross, r.net, r.method === 'cash' ? 'نقداً' : 'بنك', r.bank, r.iban]);
    const esc = (v) => { const t = String(v ?? ''); return /[",\n]|^[=+\-@]/.test(t) ? `"${t.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : t; };
    const csv = '﻿' + [head, ...rows].map((r) => r.map(esc).join(',')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: `payroll-${run.m}.csv` });
    document.body.append(a); a.click(); a.remove();
  }
  const co = () => XCFG?.company || { name: 'MS Nextora' };
  async function printSheet() {
    await xcfg();
    printNode(h('div', { class: 'receipt' },
      companyHead(co(), `كشف رواتب ${run.m}`, run.st === 'final' ? 'معتمد' : 'مسودة', Date.now()),
      h('table', { class: 'sheet' }, h('thead', {}, h('tr', {}, ['#', 'الموظف', 'الفرع', 'الأساسي', 'البدلات', 'الإضافات', 'الخصومات', 'الصافي', 'IBAN', 'التوقيع'].map((x) => h('th', {}, x)))),
        h('tbody', {}, run.rows.filter((r) => !r.noPay).map((r, i) => h('tr', {}, h('td', {}, i + 1), h('td', {}, r.name), h('td', {}, r.br), h('td', {}, kwd(r.basic)), h('td', {}, kwd(r.allow)),
          h('td', {}, kwd(r.otAmt + r.inc + r.bonus)), h('td', {}, kwd(r.ded + r.loanAmt + r.unpaidAmt)), h('td', {}, h('b', {}, kwd(r.net))), h('td', { dir: 'ltr' }, r.method === 'cash' ? 'نقداً' : r.iban), h('td', {})))),
        h('tfoot', {}, h('tr', {}, h('th', { colspan: 7 }, 'الإجمالي'), h('th', {}, kwd(run.totals.net)), h('th', { colspan: 2 })))),
      h('div', { class: 'rc-sign' }, h('div', {}, 'إعداد'), h('div', {}, 'اعتماد'))));
  }
  async function printSlips() {
    await xcfg();
    printNode(...run.rows.filter((r) => !r.noPay).map((r) => h('div', { class: 'receipt small-rc slip' },
      companyHead(co(), 'قسيمة راتب', run.m, Date.now()),
      h('table', {}, kvRow('الموظف', r.name), r.code && kvRow('الرقم', r.code), kvRow('الفرع', r.br), r.job && kvRow('الوظيفة', r.job)),
      h('h4', {}, 'المستحقات'), h('table', {}, kvRow('الراتب الأساسي', kwd(r.basic)), kvRow('البدلات', kwd(r.allow)), r.otAmt ? kvRow(`عمل إضافي (${r.otHours} س)`, kwd(r.otAmt)) : null,
        r.inc ? kvRow('حوافز', kwd(r.inc)) : null, r.bonus ? kvRow('مكافآت', kwd(r.bonus)) : null, kvRow('الإجمالي', h('b', {}, kwd(r.gross)))),
      h('h4', {}, 'الاستقطاعات'), h('table', {}, kvRow('خصومات', kwd(r.ded)), r.unpaidDays ? kvRow(`إجازة بدون راتب (${r.unpaidDays} يوم)`, kwd(r.unpaidAmt)) : null, kvRow('أقساط السلف', kwd(r.loanAmt))),
      h('table', { style: 'margin-top:8px' }, kvRow('صافي الراتب', h('b', { style: 'font-size:15px' }, kwd(r.net) + ' د.ك'))),
      h('div', { class: 'rc-sign' }, h('div', {}, 'توقيع الموظف'), h('div', {}, 'المحاسب')))));
  }
  function cfgForm() {
    const c = HRMETA.cfg;
    const n = (k) => inp(k, c[k], { dir: 'ltr', type: 'number', step: 'any', disabled: !canW('hr.pay') });
    const f = h('form', { class: 'fgrid' },
      field('أيام العمل في الشهر (لحساب اليومية)', n('workDays')), field('ساعات اليوم', n('dayHours')),
      field('معامل الإضافي العادي', n('otNormal')), field('معامل يوم الراحة', n('otRest')), field('معامل العطلة الرسمية', n('otHoliday')),
      field('الإجازة السنوية الافتراضية (يوم)', n('annualDays')), field('سماحية التأخير (دقيقة)', n('lateGraceMin')), field('تنبيه انتهاء المستندات قبل (يوم)', n('expiryAlertDays')));
    formModal('إعدادات الرواتب والحضور', f, '/api/hr/cfg', 'PUT', async () => { await hrMeta(true); load(); });
  }
  main.append(topBar('الرواتب', menuBtn, actBox), roBanner(), h('div', { class: 'row', style: 'margin-bottom:12px' }, h('span', { class: 'small muted' }, 'الشهر'), mI), box, extra);
  await load();
}
