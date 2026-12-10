// MS Nextora v2 - Phase 5 screens: reports and admin dashboard
'use strict';

(() => {
  NAV.splice(NAV.findIndex((n) => n.id === 'reports'), 1);
  const soon = NAV.findIndex((n) => n.sep === 'قريباً');
  if (!NAV.some((n) => n.soon)) NAV.splice(soon, 1);
  const at = NAV.findIndex((n) => n.sep === 'الإدارة');
  NAV.splice(at, 0, { sep: 'المتابعة والتقارير' },
    { id: 'admin', label: 'لوحة الإدارة', perm: 'rep.view', view: viewAdmin },
    { id: 'reports', label: 'التقارير', perm: 'rep.view', view: viewReports });
})();

// ---------- small chart kit (single series, brand color, hover tooltip, table alongside) ----------
const SVGNS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const k of kids.flat()) if (k != null) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  return el;
}
let tipEl;
function tip(e, text) {
  tipEl = tipEl || document.body.appendChild(h('div', { class: 'chart-tip' }));
  if (!text) { tipEl.style.display = 'none'; return; }
  tipEl.textContent = text; tipEl.style.display = 'block';
  tipEl.style.left = Math.min(window.innerWidth - tipEl.offsetWidth - 8, e.clientX + 12) + 'px';
  tipEl.style.top = e.clientY - 36 + 'px';
}
const niceMax = (m) => { if (m <= 0) return 1; const p = 10 ** Math.floor(Math.log10(m)); return Math.ceil(m / p / (m / p > 5 ? 2 : 1)) * p * (m / p > 5 ? 2 : 1); };
const shortNum = (v) => (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'K' : String(Math.round(v)));

// vertical bars over time; rows: [{x, v, tip}]
function barChart(rows, { title, fmt = (v) => v, height = 200 } = {}) {
  const W = 640, H = height, L = 44, B = 26, T = 10, R = 8;
  const max = niceMax(Math.max(0, ...rows.map((r) => r.v)));
  const n = Math.max(rows.length, 1), slot = (W - L - R) / n, bw = Math.max(3, Math.min(28, slot - 2));
  const y = (v) => T + (H - T - B) * (1 - v / max);
  const g = sv('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img', 'aria-label': title || '' });
  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i, yy = y(v);
    g.append(sv('line', { x1: L, x2: W - R, y1: yy, y2: yy, class: 'grid' }), sv('text', { x: L - 6, y: yy + 4, class: 'ax', 'text-anchor': 'end' }, shortNum(v)));
  }
  const every = Math.ceil(n / 8);
  rows.forEach((r, i) => {
    const cx = L + slot * i + slot / 2, top = y(r.v), hgt = H - B - top;
    if (r.v > 0) {
      const rad = Math.min(4, bw / 2, hgt);
      // rounded data end, square at the baseline
      g.append(sv('path', { class: 'bar', d: `M${cx - bw / 2},${H - B} V${top + rad} Q${cx - bw / 2},${top} ${cx - bw / 2 + rad},${top} H${cx + bw / 2 - rad} Q${cx + bw / 2},${top} ${cx + bw / 2},${top + rad} V${H - B} Z` }));
    }
    const hit = sv('rect', { x: L + slot * i, y: T, width: slot, height: H - T - B, class: 'hit' });
    hit.addEventListener('mousemove', (e) => tip(e, r.tip || `${r.x}: ${fmt(r.v)}`));
    hit.addEventListener('mouseleave', (e) => tip(e, null));
    g.append(hit);
    if (i % every === 0) g.append(sv('text', { x: cx, y: H - 8, class: 'ax', 'text-anchor': 'middle' }, r.label ?? r.x));
  });
  g.append(sv('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'base' }));
  return h('div', { class: 'chart-box' }, title && h('div', { class: 'chart-title' }, title), g);
}
// horizontal bars for categories; rows: [{k, v, sub}]
function hBars(rows, { fmt = (v) => v, max: lim = 10 } = {}) {
  const top = rows.slice(0, lim);
  const rest = rows.slice(lim);
  if (rest.length) top.push({ k: `أخرى (${rest.length})`, v: rest.reduce((a, r) => a + r.v, 0) });
  const max = Math.max(1e-9, ...top.map((r) => r.v));
  if (!top.length) return h('div', { class: 'muted small' }, 'لا توجد بيانات');
  return h('div', { class: 'hbars' }, top.map((r) => h('div', { class: 'hb', title: `${r.k}: ${fmt(r.v)}` },
    h('div', { class: 'hb-k' }, r.k), h('div', { class: 'hb-t' }, h('i', { style: `width:${Math.max(1, (r.v / max) * 100)}%` })),
    h('div', { class: 'hb-v' }, ltr(fmt(r.v)), r.sub ? h('span', { class: 'muted small' }, ' · ', r.sub) : null))));
}
// table with CSV export
function dataTable(title, cols, rows, opts = {}) {
  const csv = () => {
    const esc = (v) => { const t = String(v ?? ''); return /[",\n]|^[=+\-@]/.test(t) ? `"${t.replace(/^([=+\-@])/, "'$1").replace(/"/g, '""')}"` : t; };
    const out = '﻿' + [cols.map((c) => c[0]), ...rows.map((r) => cols.map((c) => (c[2] ? c[2](r) : r[c[1]])))].map((r) => r.map(esc).join(',')).join('\r\n');
    const a = h('a', { href: URL.createObjectURL(new Blob([out], { type: 'text/csv;charset=utf-8' })), download: (opts.file || 'report') + '.csv' });
    document.body.append(a); a.click(); a.remove();
  };
  return h('div', { class: 'card' },
    h('div', { class: 'row' }, h('h3', { class: 'ct', style: 'margin:0' }, title, h('span', { class: 'muted small' }, ` (${rows.length})`)), h('span', { class: 'spacer' }),
      rows.length ? h('button', { class: 'btn ghost sm noprint', onclick: csv }, 'Excel') : null),
    opts.note && h('div', { class: 'small muted', style: 'margin:4px 0 8px' }, opts.note),
    rows.length ? h('div', { class: 'tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, cols.map((c) => h('th', {}, c[0])))),
      h('tbody', {}, rows.map((r) => h('tr', {}, cols.map((c) => h('td', {}, c[3] ? c[3](r) : c[2] ? c[2](r) : r[c[1]] ?? '—'))))))) : h('div', { class: 'muted small', style: 'padding:8px 0' }, opts.empty || 'لا توجد بيانات'));
}
const stat = (n, l, sub) => h('div', { class: 'card stat' }, h('div', { class: 'n' }, ltr(n)), h('div', { class: 'l' }, l), sub ? h('div', { class: 'small', style: 'margin-top:4px' }, sub) : null);
const dshort = (d) => { const x = new Date(d + 'T12:00:00'); return `${x.getDate()}/${x.getMonth() + 1}`; };

// ---------- admin dashboard ----------
async function viewAdmin(main, menuBtn) {
  main.append(topBar('لوحة الإدارة', menuBtn), h('div', { class: 'muted' }, 'جاري التحميل…'));
  const d = await api('/api/admin/dash');
  const delta = (a, b) => {
    if (!b) return a ? h('span', { class: 'muted' }, 'لا توجد حوالات أمس') : null;
    const p = Math.round(((a - b) / b) * 100);
    return h('span', { class: p >= 0 ? 'up-t' : 'down-t' }, `${p >= 0 ? '▲' : '▼'} ${Math.abs(p)}% عن أمس`);
  };
  const A = d.alerts;
  const alerts = [
    A.overridesToday && ['تجاوز حدود اليوم', A.overridesToday, '#reports', 'warn'],
    A.custExpired && ['عملاء هويتهم منتهية', A.custExpired, '#reports', 'warn'],
    d.show.ibx && A.ibxLate && [`محادثات متأخرة الرد (> ${d.sla} د)`, A.ibxLate, '#inbox', 'bad'],
    d.show.ibx && A.ibxUnread && ['محادثات غير مقروءة', A.ibxUnread, '#inbox', ''],
    d.show.hr && A.hrPending && ['إجازات وطلبات بانتظار الاعتماد', A.hrPending, '#hr-leaves', ''],
    d.show.hr && A.hrExpiring && ['موظفون مستنداتهم تنتهي خلال 60 يوماً', A.hrExpiring, '#hr-emps', 'warn'],
    A.loginFails && ['محاولات دخول فاشلة اليوم', A.loginFails, '#audit', 'bad'],
  ].filter(Boolean);
  rc(main, topBar('لوحة الإدارة', menuBtn, h('button', { class: 'btn ghost', onclick: () => route() }, 'تحديث')),
    h('div', { class: 'grid' },
      stat(d.today.n, 'حوالات اليوم', delta(d.today.n, d.yesterday.n)),
      stat(kwd(d.today.kwd), 'قيمة الحوالات اليوم د.ك', delta(d.today.kwd, d.yesterday.kwd)),
      stat(kwd(d.today.fee), 'عمولات اليوم د.ك'),
      stat(kwd(d.fx.sold + d.fx.bought), 'صرف نقدي اليوم د.ك', h('span', { class: 'muted' }, `${d.fx.n} عملية`)),
      d.show.ibx && stat(A.ibxOpen, 'محادثات مفتوحة')),
    h('div', { class: 'cols2' },
      h('div', { class: 'card' }, barChart(d.trend.map((t) => ({ x: t.d, label: dshort(t.d), v: t.kwd, tip: `${t.d}: ${kwd(t.kwd)} د.ك · ${t.n} حوالة` })),
        { title: 'قيمة الحوالات اليومية (د.ك) — آخر 14 يوم', fmt: kwd })),
      h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'تنبيهات تحتاج متابعة'),
        alerts.length ? h('div', { class: 'alerts' }, alerts.map(([l, n, href, c]) => h('a', { class: 'alert-row', href }, h('span', { class: 'tag ' + c }, n), h('span', {}, l), h('span', { class: 'spacer' }), '←')))
          : h('div', { class: 'muted small', style: 'padding:10px 0' }, '✓ لا توجد تنبيهات'))),
    h('div', { class: 'cols2' },
      h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'العملات اليوم (د.ك)'), hBars(d.curs.map((c) => ({ k: c.k, v: c.kwd, sub: `${c.n} حوالة` })), { fmt: kwd })),
      h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'المستخدمون'), h('div', { class: 'tbl-wrap' }, h('table', {}, h('tbody', {}, d.users.map((u) => h('tr', {},
        h('td', {}, u.name, !u.active && h('span', { class: 'tag bad' }, 'معطّل')), h('td', { class: 'small muted' }, state.roles[u.role]?.name || u.role),
        h('td', { class: 'small' }, u.last ? fmtTime(u.last) : 'لم يدخل بعد')))))))),
    h('div', { class: 'card small' }, h('b', {}, 'حالة الربط مع الموقع الحالي: '),
      [['الأسعار', d.switches.rates], ['الموارد البشرية', d.switches.hr], ['المحادثات', d.switches.ibx]].map(([l, on]) =>
        h('span', { class: 'tag ' + (on ? 'warn' : ''), style: 'margin-inline-start:6px' }, `${l}: ${on ? 'تعديل مفعّل' : 'قراءة فقط'}`))));
}

// ---------- reports ----------
async function viewReports(main, menuBtn) {
  const t = todayStr();
  const st = { tab: 'overview', from: t.slice(0, 8) + '01', to: t, m: '', y: t.slice(0, 4) };
  const box = h('div');
  const fI = h('input', { type: 'date', value: st.from, style: 'width:auto', onchange: () => { st.from = fI.value; show(); } });
  const tI = h('input', { type: 'date', value: st.to, style: 'width:auto', onchange: () => { st.to = tI.value; show(); } });
  const preset = (l, a, b) => h('button', { class: 'btn ghost sm', onclick: () => { st.from = fI.value = a; st.to = tI.value = b; show(); } }, l);
  const addD = (d, n) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
  const pm = new Date(Date.parse(t.slice(0, 8) + '01') - 86400000).toISOString().slice(0, 10);
  const rangeBar = h('div', { class: 'row noprint', style: 'margin:12px 0' }, h('span', { class: 'small muted' }, 'من'), fI, h('span', { class: 'small muted' }, 'إلى'), tI,
    preset('اليوم', t, t), preset('7 أيام', addD(t, -6), t), preset('هذا الشهر', t.slice(0, 8) + '01', t), preset('الشهر الماضي', pm.slice(0, 8) + '01', pm));
  const TABS = { overview: 'الحوالات والصرف', customers: 'العملاء', compliance: 'الامتثال', perf: 'الأداء والحوافز', hr: 'الموارد البشرية', inbox: 'المحادثات' };
  const tabBar = h('div', { class: 'seg noprint', style: 'flex-wrap:wrap' });
  const q = () => `from=${st.from}&to=${st.to}`;

  async function show(tab = st.tab) {
    st.tab = tab;
    rc(tabBar, Object.entries(TABS).map(([k, l]) => h('button', { class: k === tab ? 'on' : '', onclick: () => show(k) }, l)));
    rangeBar.style.display = ['perf', 'hr'].includes(tab) ? 'none' : '';
    rc(box, h('div', { class: 'muted', style: 'padding:20px' }, 'جاري التحميل…'));
    try { rc(box, await R[tab]()); } catch (e) { rc(box, h('div', { class: 'banner warn' }, e.message)); }
  }
  const R = {
    async overview() {
      const d = await api('/api/rep/overview?' + q());
      const T = d.totals;
      const days = [];
      for (let x = d.from; x <= d.to; x = addD(x, 1)) days.push(x);
      const dm = Object.fromEntries(d.byDay.map((r) => [r.d, r]));
      return h('div', {},
        h('div', { class: 'grid' }, stat(T.n, 'حوالة منفذة'), stat(kwd(T.kwd), 'القيمة د.ك'), stat(kwd(T.fee), 'العمولات د.ك'), stat(kwd(T.avg), 'متوسط الحوالة د.ك'),
          stat(T.custs, 'عميل'), stat(T.cancelled, 'ملغاة', T.cancelled ? h('span', { class: 'muted' }, kwd(T.cancelledKwd) + ' د.ك') : null), stat(T.overrides, 'تجاوز حدود')),
        days.length > 1 && h('div', { class: 'card' }, barChart(days.map((x) => ({ x, label: dshort(x), v: r3c(dm[x]?.kwd), tip: `${x}: ${kwd(dm[x]?.kwd || 0)} د.ك · ${dm[x]?.n || 0} حوالة` })), { title: 'قيمة الحوالات اليومية (د.ك)', fmt: kwd })),
        h('div', { class: 'cols2' },
          h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'حسب الدولة (د.ك)'), hBars(d.byCountry.map((r) => ({ k: r.k, v: r.kwd, sub: `${r.n}` })), { fmt: kwd })),
          h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'حسب الغرض (د.ك)'), hBars(d.byPurpose.map((r) => ({ k: r.k, v: r.kwd, sub: `${r.n}` })), { fmt: kwd }))),
        dataTable('حسب العملة', [['العملة', 'k'], ['العدد', 'n'], ['المبلغ', 'fc', (r) => fcf(r.fc)], ['متوسط السعر', 'rate', (r) => Number(r.rate).toFixed(3)], ['د.ك', 'kwd', (r) => kwd(r.kwd)], ['العمولات', 'fee', (r) => kwd(r.fee)]], d.byCur, { file: 'by-currency' }),
        dataTable('حسب الموظف', [['الموظف', 'name'], ['العدد', 'n'], ['د.ك', 'kwd', (r) => kwd(r.kwd)], ['العمولات', 'fee', (r) => kwd(r.fee)]], d.byUser, { file: 'by-cashier' }),
        dataTable('حسب طريقة الدفع', [['الطريقة', 'k'], ['العدد', 'n'], ['المدفوع د.ك', 'kwd', (r) => kwd(r.kwd)]], d.byPay, { file: 'by-payment' }),
        dataTable('حسب الوكيل', [['الوكيل', 'k'], ['العملة', 'cur'], ['العدد', 'n'], ['المبلغ', 'fc', (r) => fcf(r.fc)], ['د.ك', 'kwd', (r) => kwd(r.kwd)]], d.byAgent, { file: 'by-agent' }),
        dataTable('الصرف النقدي', [['النوع', 'kind', (r) => (r.kind === 'buy' ? 'شراء' : 'بيع')], ['العملة', 'k'], ['العدد', 'n'], ['المبلغ', 'fc', (r) => fcf(r.fc)], ['د.ك', 'kwd', (r) => kwd(r.kwd)]], d.fx, { file: 'cash-exchange' }));
    },
    async customers() {
      const d = await api('/api/rep/customers?' + q());
      return h('div', {},
        h('div', { class: 'grid' }, stat(d.total, 'إجمالي العملاء'), stat(d.active, 'فعّال'), stat(d.newCount, 'عميل جديد في الفترة'), stat(d.expired.length, 'هوية منتهية'), stat(d.expiring.length, 'تنتهي خلال 30 يوم')),
        dataTable('أعلى العملاء حسب القيمة', [['رقم', 'id'], ['الاسم', 'name'], ['الجنسية', 'nat'], ['الحوالات', 'n'], ['د.ك', 'kwd', (r) => kwd(r.kwd)], ['آخر حوالة', 'last', (r) => fmtTime(r.last)]], d.top, { file: 'top-customers' }),
        dataTable('عملاء قريبون من الحد الشهري', [['رقم', 'id'], ['الاسم', 'name'], ['المستخدم هذا الشهر د.ك', 'used', (r) => kwd(r.used)], ['النسبة', 'pct', (r) => r.pct + '%', (r) => h('span', { class: 'tag ' + (r.pct >= 100 ? 'bad' : 'warn') }, r.pct + '%')]], d.nearLimit,
          { file: 'near-limit', note: `الحد الشهري ${kwd(d.monthly)} د.ك — يظهر من استخدم 80% أو أكثر`, empty: 'لا يوجد' }),
        dataTable('هويات منتهية (عملاء فعّالون)', [['رقم', 'id'], ['الاسم', 'name'], ['انتهت في', 'id_exp'], ['الهاتف', 'phone']], d.expired, { file: 'expired-ids', empty: 'لا يوجد' }),
        dataTable('هويات تنتهي خلال 30 يوماً', [['رقم', 'id'], ['الاسم', 'name'], ['تنتهي في', 'id_exp'], ['الهاتف', 'phone']], d.expiring, { file: 'expiring-ids', empty: 'لا يوجد' }),
        dataTable('عملاء بدرجة مخاطر متوسطة أو مرتفعة', [['رقم', 'id'], ['الاسم', 'name'], ['الجنسية', 'nat'], ['المخاطر', 'risk', (r) => RISK[r.risk] || r.risk]], d.risk, { file: 'risk', empty: 'لا يوجد' }));
    },
    async compliance() {
      const d = await api('/api/rep/compliance?' + q());
      return h('div', {},
        h('div', { class: 'banner info' }, 'مؤشرات للمراجعة وليست حكماً نهائياً. راجع كل حالة قبل اتخاذ أي إجراء.'),
        dataTable('حوالات تجاوزت الحدود بموافقة', [['رقم', 'id'], ['الوقت', 'at', (r) => fmtTime(r.at)], ['العميل', 'cname'], ['د.ك', 'kwd', (r) => kwd(r.kwd)], ['الموافق', 'approver'], ['السبب', 'reason']], d.overrides, { file: 'overrides', empty: 'لا يوجد' }),
        dataTable(`حوالات عالية القيمة (${kwd(d.limits.declAbove)} د.ك فأكثر)`, [['رقم', 'id'], ['الوقت', 'at', (r) => fmtTime(r.at)], ['العميل', 'cname'], ['المستفيد', 'bname'], ['المبلغ', 'fc', (r) => `${fcf(r.fc)} ${r.cur}`], ['د.ك', 'kwd', (r) => kwd(r.kwd)], ['الغرض', 'purpose'], ['المصدر', 'src']], d.highValue, { file: 'high-value', empty: 'لا يوجد' }),
        dataTable('عدة حوالات لنفس العميل في يوم واحد', [['العميل', 'cname'], ['اليوم', 'd'], ['العدد', 'n'], ['د.ك', 'kwd', (r) => kwd(r.kwd)]], d.multiDay,
          { file: 'same-day', note: `3 حوالات أو أكثر، أو مجموع يقارب الحد اليومي (${kwd(d.limits.daily)} د.ك)`, empty: 'لا يوجد' }),
        dataTable('عملاء يحوّلون لأربعة مستفيدين أو أكثر', [['العميل', 'cname'], ['المستفيدون', 'bens'], ['الحوالات', 'n'], ['د.ك', 'kwd', (r) => kwd(r.kwd)]], d.manyBen, { file: 'many-beneficiaries', empty: 'لا يوجد' }),
        dataTable('حساب مستفيد يستقبل من ثلاثة مرسلين أو أكثر', [['المستفيد', 'bname'], ['الحساب', 'acct'], ['الدولة', 'country'], ['المرسلون', 'senders'], ['الحوالات', 'n'], ['د.ك', 'kwd', (r) => kwd(r.kwd)]], d.sharedBen, { file: 'shared-beneficiary', empty: 'لا يوجد' }));
    },
    async perf() {
      const d = await api('/api/rep/perf' + (st.m ? '?m=' + st.m : ''));
      const mS = h('select', { style: 'width:auto', onchange: (e) => { st.m = e.target.value; show(); } }, (d.months.length ? d.months : [d.m]).map((m) => h('option', { value: m, selected: m === d.m }, m)));
      const pctTag = (p) => (p == null ? '—' : h('span', { class: 'tag ' + (p >= 100 ? 'ok' : p >= 80 ? 'warn' : 'bad') }, p + '%'));
      return h('div', {},
        h('div', { class: 'row', style: 'margin:12px 0' }, h('span', { class: 'small muted' }, 'الشهر'), mS, h('span', { class: 'small muted' }, 'من بيانات الأداء والحوافز في النظام الحالي')),
        d.branches.length ? h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'الفروع: المحقق مقابل الهدف (%)'), hBars(d.branches.map((b) => ({ k: b.name, v: b.pct || 0, sub: `${b.trx} / ${b.tgt}` })), { fmt: (v) => v + '%', max: 20 })) : null,
        dataTable('الفروع', [['الفرع', 'name'], ['المحقق', 'trx'], ['الهدف', 'tgt'], ['النسبة', 'pct', (r) => (r.pct ?? '') + '%', (r) => pctTag(r.pct)], ['الحافز', 'inc', (r) => kwd(r.inc)]], d.branches, { file: 'branch-performance' }),
        dataTable('الموظفون', [['الموظف', 'name'], ['الفرع', 'brName'], ['المحقق', 'trx'], ['الهدف', 'tgt'], ['النسبة', 'pct', (r) => (r.pct ?? '') + '%', (r) => pctTag(r.pct)], ['الحافز', 'inc', (r) => kwd(r.inc)]], d.employees, { file: 'employee-performance' }));
    },
    async hr() {
      const d = await api('/api/rep/hr?y=' + st.y);
      const yI = h('input', { type: 'number', value: st.y, style: 'width:100px', onchange: (e) => { st.y = e.target.value; show(); } });
      const LT = { annual: 'سنوية', sick: 'مرضية', emergency: 'طارئة', unpaid: 'بدون راتب', maternity: 'وضع', hajj: 'حج', other: 'أخرى' };
      return h('div', {},
        h('div', { class: 'row', style: 'margin:12px 0' }, h('span', { class: 'small muted' }, 'السنة'), yI),
        h('div', { class: 'grid' }, stat(d.headcount, 'موظف على رأس العمل'), stat(d.byBranch.length, 'فرع'), stat(d.leaves.reduce((a, l) => a + (l.days || 0), 0), 'أيام إجازة معتمدة')),
        h('div', { class: 'cols2' },
          h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'الموظفون حسب الفرع'), hBars(d.byBranch.map((b) => ({ k: b.k, v: b.n })), { max: 20 })),
          h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'الموظفون حسب الوظيفة'), hBars(d.byJob.map((b) => ({ k: b.job, v: b.n }))))),
        dataTable('الإجازات المعتمدة حسب النوع', [['النوع', 'k', (r) => LT[r.k] || r.k], ['العدد', 'n'], ['الأيام', 'days']], d.leaves, { file: 'leaves' }),
        dataTable('الرواتب المعتمدة', [['الشهر', 'm'], ['الموظفون', 'n'], ['الإجمالي', 'gross', (r) => kwd(r.gross)], ['الخصومات', 'ded', (r) => kwd(r.ded)], ['الصافي', 'net', (r) => kwd(r.net)]], d.payroll, { file: 'payroll', empty: 'لا توجد رواتب معتمدة لهذه السنة' }));
    },
    async inbox() {
      const d = await api('/api/rep/inbox?' + q());
      const days = [];
      for (let x = d.from; x <= d.to; x = addD(x, 1)) days.push(x);
      const dm = Object.fromEntries(d.byDay.map((r) => [r.d, r]));
      const inn = d.byDay.reduce((a, r) => a + r.inn, 0), out = d.byDay.reduce((a, r) => a + r.outn, 0);
      return h('div', {},
        h('div', { class: 'grid' }, stat(inn, 'رسالة واردة'), stat(out, 'رد صادر'), stat(d.open.reduce((a, r) => a + r.open, 0), 'محادثة مفتوحة الآن'), stat(d.open.reduce((a, r) => a + r.waiting, 0), 'بانتظار رد الآن')),
        days.length > 1 && h('div', { class: 'card' }, barChart(days.map((x) => ({ x, label: dshort(x), v: dm[x]?.inn || 0, tip: `${x}: ${dm[x]?.inn || 0} واردة · ${dm[x]?.outn || 0} صادرة` })), { title: 'الرسائل الواردة يومياً' })),
        h('div', { class: 'cols2' },
          h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'الردود حسب الموظف'), hBars(d.byAgent.map((r) => ({ k: r.k, v: r.n })))),
          h('div', { class: 'card' }, h('div', { class: 'chart-title' }, 'الواردة حسب القناة'), hBars(d.byCh.map((r) => ({ k: ({ wa: 'واتساب', fb: 'فيسبوك', ig: 'إنستقرام', igc: 'تعليقات إنستقرام' })[r.k] || r.k, v: r.n, sub: `${r.convs} محادثة` }))))),
        dataTable('المحادثات المفتوحة حسب الموظف', [['الموظف', 'k', (r) => (r.k === '-' ? 'غير مسندة' : r.k)], ['مفتوحة', 'open'], ['بانتظار رد', 'waiting']], d.open, { file: 'inbox-open' }));
    },
  };
  main.append(topBar('التقارير', menuBtn, h('button', { class: 'btn ghost', onclick: () => print() }, 'طباعة')), tabBar, rangeBar, box);
  show();
}
const r3c = (x) => Math.round((x || 0) * 1000) / 1000;
