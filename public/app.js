// MS Nextora v2 - frontend (Phase 1)
'use strict';

// ---------- tiny DOM helper (never uses innerHTML with data) ----------
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'class') el.className = v;
    else if (k === 'value') el.value = v;
    else if (k === 'checked') el.checked = !!v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const $app = document.getElementById('app');
const mount = (...n) => { $app.replaceChildren(...n); };

function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'toast' + (bad ? ' bad' : ''); t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 3500);
}
const fmtTime = (x) => {
  if (!x) return '—';
  const d = new Date(x);
  return isNaN(d) ? '—' : d.toLocaleString('ar-KW', { dateStyle: 'medium', timeStyle: 'short' });
};

async function api(path, opts = {}) {
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: opts.body ? { 'content-type': 'application/json' } : {},
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  let data = {};
  try { data = await res.json(); } catch {}
  if (res.status === 401 && !opts.noRedirect) { state.user = null; route(); }
  if (!res.ok) throw new Error(data.error || 'حدث خطأ');
  return data;
}

function modal(title, content, actions) {
  const bg = h('div', { class: 'modal-bg', onclick: (e) => { if (e.target === bg) close(); } });
  const close = () => bg.remove();
  bg.append(h('div', { class: 'modal' }, h('h3', {}, title), content, h('div', { class: 'actions' }, actions(close))));
  document.body.append(bg);
  bg.querySelector('input,select')?.focus();
  return close;
}

// ---------- state & routing ----------
const state = { user: null, roles: {}, perms: {}, ratesLive: false };
const can = (p) => state.user?.perms.includes(p);

const NAV = [
  { id: 'dash', label: 'الرئيسية', perm: 'dash.view', view: viewDash },
  { id: 'rates', label: 'الأسعار', perm: 'rates.view', view: viewRates },
  { sep: 'قريباً' },
  { id: 'exchange', label: 'الصرافة والحوالات', soon: true },
  { id: 'hr', label: 'الموارد البشرية', soon: true },
  { id: 'inbox', label: 'المحادثات', soon: true },
  { id: 'reports', label: 'التقارير', soon: true },
  { sep: 'الإدارة' },
  { id: 'users', label: 'المستخدمون', perm: 'users.manage', view: viewUsers },
  { id: 'audit', label: 'سجل العمليات', perm: 'audit.view', view: viewAudit },
  { id: 'account', label: 'حسابي', view: viewAccount },
];

async function boot() {
  try {
    const st = await api('/api/status', { noRedirect: true });
    if (st.setup) return viewSetup();
    const me = await api('/api/me', { noRedirect: true }).catch(() => null);
    if (me) Object.assign(state, { user: me.user, roles: me.roles, perms: me.perms, ratesLive: me.ratesLive });
  } catch (e) {
    return mount(h('div', { class: 'center' }, h('div', { class: 'auth' }, h('div', { class: 'logo' }, 'MS Nextora'), h('div', { class: 'err' }, e.message))));
  }
  route();
}
window.addEventListener('hashchange', route);

function route() {
  document.querySelectorAll('.modal-bg').forEach((m) => m.remove());
  if (!state.user) return viewLogin();
  if (state.user.must_change) return viewForceChange();
  const id = location.hash.slice(1) || 'dash';
  const item = NAV.find((n) => n.id === id && n.view && (!n.perm || can(n.perm))) || NAV.find((n) => n.view && (!n.perm || can(n.perm)));
  shell(item);
}

function shell(item) {
  const side = h('nav', { class: 'side' },
    h('div', { class: 'logo' }, 'MS Nextora'),
    NAV.filter((n) => n.sep || n.soon || !n.perm || can(n.perm)).map((n) => n.sep
      ? h('div', { class: 'sep' }, n.sep)
      : h('a', { href: '#' + n.id, class: (n.id === item.id ? 'on ' : '') + (n.soon ? 'soon' : '') }, n.label)),
    h('div', { class: 'me' },
      h('div', {}, state.user.name),
      h('div', { class: 'muted small' }, state.roles[state.user.role]?.name || state.user.role),
      h('button', { class: 'btn ghost sm', style: 'margin-top:8px;color:#cfe3dd', onclick: logout }, 'تسجيل الخروج')));
  const main = h('main', { class: 'main' });
  const menuBtn = h('button', { class: 'btn ghost sm menu-btn', onclick: () => side.classList.toggle('open') }, '☰');
  side.addEventListener('click', (e) => { if (e.target.tagName === 'A') side.classList.remove('open'); });
  mount(h('div', { class: 'shell' }, side, main));
  item.view(main, menuBtn);
}
function topBar(title, menuBtn, ...right) {
  return h('div', { class: 'top' }, h('div', { class: 'row' }, menuBtn, h('h1', {}, title)), h('div', { class: 'row' }, ...right));
}

async function logout() {
  await api('/api/logout', { method: 'POST', body: {} }).catch(() => {});
  state.user = null; location.hash = ''; route();
}

// ---------- auth views ----------
function formSubmit(form, fn) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = form.querySelector('button[type=submit]');
    const err = form.querySelector('.err');
    btn.disabled = true; if (err) err.textContent = '';
    try { await fn(Object.fromEntries(new FormData(form))); }
    catch (x) { if (err) err.textContent = x.message; else toast(x.message, true); }
    finally { btn.disabled = false; }
  });
  return form;
}

function viewLogin() {
  const f = formSubmit(h('form', { class: 'auth' },
    h('div', { class: 'logo' }, 'MS Nextora'), h('h2', {}, 'تسجيل الدخول'),
    h('label', {}, 'اسم المستخدم'), h('input', { name: 'u', autocomplete: 'username', required: true, dir: 'ltr' }),
    h('label', {}, 'كلمة المرور'), h('input', { name: 'pass', type: 'password', autocomplete: 'current-password', required: true, dir: 'ltr' }),
    h('button', { class: 'btn block', type: 'submit' }, 'دخول'),
    h('div', { class: 'err' })), async (d) => {
    await api('/api/login', { method: 'POST', body: d, noRedirect: true });
    const me = await api('/api/me');
    Object.assign(state, { user: me.user, roles: me.roles, perms: me.perms, ratesLive: me.ratesLive });
    route();
  });
  mount(h('div', { class: 'center' }, f));
  f.querySelector('input').focus();
}

function viewSetup() {
  const f = formSubmit(h('form', { class: 'auth' },
    h('div', { class: 'logo' }, 'MS Nextora'), h('h2', {}, 'التهيئة الأولى: إنشاء حساب المالك'),
    h('label', {}, 'مفتاح التهيئة (SETUP_KEY)'), h('input', { name: 'key', type: 'password', required: true, dir: 'ltr' }),
    h('label', {}, 'الاسم'), h('input', { name: 'name', required: true }),
    h('label', {}, 'اسم المستخدم'), h('input', { name: 'u', required: true, dir: 'ltr', pattern: '[A-Za-z0-9._\\-]{3,32}' }),
    h('label', {}, 'كلمة المرور (8 أحرف على الأقل)'), h('input', { name: 'pass', type: 'password', minlength: 8, required: true, dir: 'ltr', autocomplete: 'new-password' }),
    h('button', { class: 'btn block', type: 'submit' }, 'إنشاء الحساب'),
    h('div', { class: 'err' })), async (d) => {
    await api('/api/setup', { method: 'POST', body: d, noRedirect: true });
    toast('تم إنشاء حساب المالك. سجّل الدخول الآن');
    viewLogin();
  });
  mount(h('div', { class: 'center' }, f));
}

function passwordForm(title, needOld, done) {
  return formSubmit(h('form', {},
    title && h('h3', {}, title),
    needOld && [h('label', {}, 'كلمة المرور الحالية'), h('input', { name: 'old', type: 'password', required: true, dir: 'ltr', autocomplete: 'current-password' })],
    h('label', {}, 'كلمة المرور الجديدة'), h('input', { name: 'pass', type: 'password', minlength: 8, required: true, dir: 'ltr', autocomplete: 'new-password' }),
    h('label', {}, 'تأكيد كلمة المرور'), h('input', { name: 'pass2', type: 'password', minlength: 8, required: true, dir: 'ltr', autocomplete: 'new-password' }),
    h('button', { class: 'btn', type: 'submit', style: 'margin-top:16px' }, 'حفظ'),
    h('div', { class: 'err' })), async (d) => {
    if (d.pass !== d.pass2) throw new Error('كلمتا المرور غير متطابقتين');
    await api('/api/me/password', { method: 'POST', body: d });
    done();
  });
}

function viewForceChange() {
  const f = passwordForm(null, true, () => { state.user.must_change = false; toast('تم تغيير كلمة المرور'); route(); });
  mount(h('div', { class: 'center' }, h('div', { class: 'auth' },
    h('div', { class: 'logo' }, 'MS Nextora'), h('h2', {}, 'يجب تغيير كلمة المرور قبل المتابعة'), f,
    h('button', { class: 'btn ghost sm', style: 'margin-top:12px', onclick: logout }, 'تسجيل الخروج'))));
}

// ---------- dashboard ----------
async function viewDash(main, menuBtn) {
  main.append(topBar('الرئيسية', menuBtn), h('div', { class: 'muted' }, 'جاري التحميل…'));
  const d = await api('/api/dash');
  const stat = (n, l) => h('div', { class: 'card stat' }, h('div', { class: 'n' }, n), h('div', { class: 'l' }, l));
  main.replaceChildren(topBar('الرئيسية', menuBtn),
    h('div', { class: 'grid' },
      d.trxToday != null && stat(d.trxToday, 'حوالة اليوم'), d.trxToday != null && stat(Number(d.trxKwd).toFixed(3), 'إجمالي حوالات اليوم د.ك'),
      stat(d.employees, 'موظف فعّال'), stat(d.branches, 'فرع'),
      stat(d.openChats, 'محادثة مفتوحة'), stat(d.unreadChats, 'محادثة غير مقروءة'), stat(d.users, 'مستخدم للنظام')),
    h('div', { class: 'row', style: 'margin:8px 0 10px' }, h('h3', { style: 'margin:0' }, 'أسعار اليوم'), h('span', { class: 'spacer' }),
      h('span', { class: 'muted small' }, `آخر تحديث: ${fmtTime(d.ratesAt)}${d.ratesBy ? ' — ' + d.ratesBy : ''}`)),
    h('div', { class: 'rate-cards' }, d.rates.map((r) => h('div', { class: 'rate-card' }, h('div', { class: 'cur' }, r.cur), h('div', { class: 'v' }, r.from || '—')))));
}

// ---------- rates ----------
async function viewRates(main, menuBtn) {
  main.append(topBar('الأسعار', menuBtn), h('div', { class: 'muted' }, 'جاري التحميل…'));
  let data = await api('/api/rates');
  let editing = false;
  let draft = null;

  const render = () => {
    const edit = editing && can('rates.edit');
    const list = edit ? draft : data.list;
    const actions = [];
    if (can('rates.edit') && !edit) actions.push(h('button', { class: 'btn', onclick: () => { editing = true; draft = structuredClone(data.list); render(); } }, 'تعديل الأسعار'));
    if (edit) actions.push(
      h('button', { class: 'btn', onclick: save }, 'حفظ'),
      h('button', { class: 'btn ghost', onclick: () => { editing = false; render(); } }, 'إلغاء'));
    actions.push(h('button', { class: 'btn ghost', onclick: showVersions }, 'السجل'), h('button', { class: 'btn ghost', onclick: () => print() }, 'طباعة'));

    const banner = data.writesLive
      ? h('div', { class: 'banner warn' }, 'تنبيه: التعديلات هنا تُحفظ على الأسعار المباشرة وتظهر فوراً في الموقع الحالي ms-rate.')
      : h('div', { class: 'banner info' }, data.source === 'live'
        ? 'تعرض هذه الصفحة الأسعار المباشرة من الموقع الحالي. أي تعديل هنا يُحفظ في نسخة تجريبية منفصلة ولا يؤثر على الموقع الحالي.'
        : `تعرض نسخة تجريبية منفصلة (v2). آخر تحديث للأسعار المباشرة: ${fmtTime(data.liveAt)}`);

    const chg = data.chg || {};
    const body = list.map((c, ci) => {
      const rows = (c.tiers.length ? c.tiers : [null]).map((t, ti) => {
        if (!t) return h('tr', {}, h('td', { class: 'cur' }, c.cur), h('td', { colspan: 6, class: 'muted' }, 'لا توجد شرائح'));
        const k = `${c.cur}|${String(t.agent).toUpperCase()}|${t.upTo || ''}`;
        const was = chg[k]?.was;
        const dir = was && t.from && was !== t.from ? (parseFloat(t.from) > parseFloat(was) ? 'up' : 'down') : null;
        const cell = (field, w) => edit
          ? h('td', {}, h('input', { value: t[field], dir: 'ltr', style: `width:${w}px`, oninput: (e) => { t[field] = e.target.value; } }))
          : h('td', { dir: 'ltr', style: 'text-align:right' }, t[field] || '—');
        return h('tr', {},
          ti === 0 ? h('td', { class: 'cur', rowspan: c.tiers.length }, c.cur) : null,
          cell('agent', 140), cell('upTo', 90), cell('from', 90), cell('to', 90), cell('comm', 70),
          h('td', {}, dir ? h('span', { class: 'tag ' + dir, title: `كان ${was}` }, dir === 'up' ? '▲ ' + was : '▼ ' + was) : '',
            edit ? h('button', { class: 'btn ghost sm', style: 'margin-inline-start:6px', onclick: () => { c.tiers.splice(ti, 1); render(); } }, '✕') : null));
      });
      if (edit) rows.push(h('tr', {}, h('td', {}), h('td', { colspan: 6 },
        h('button', { class: 'btn ghost sm', onclick: () => { c.tiers.push({ agent: 'All Agents', upTo: '', from: '', to: '', comm: '', unit: 'fc', note: '' }); render(); } }, '+ شريحة'),
        h('button', { class: 'btn ghost sm', style: 'margin-inline-start:6px', onclick: () => { if (confirm(`حذف ${c.cur}؟`)) { draft.splice(ci, 1); render(); } } }, 'حذف العملة'))));
      return rows;
    });

    main.replaceChildren(topBar('الأسعار', menuBtn, ...actions), banner,
      h('div', { class: 'card' },
        h('div', { class: 'muted small', style: 'margin-bottom:8px' }, `آخر تحديث: ${fmtTime(data.at)}${data.by ? ' — ' + data.by : ''}`),
        h('div', { class: 'tbl-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, ['العملة', 'الوكيل', 'حتى مبلغ', 'السعر', 'إلى', 'العمولة', 'التغيير'].map((x) => h('th', {}, x)))),
          h('tbody', {}, body))),
        edit && h('div', { class: 'row', style: 'margin-top:12px' },
          h('input', { id: 'newcur', placeholder: 'رمز عملة جديدة مثل GBP', dir: 'ltr', style: 'width:200px', maxlength: 3 }),
          h('button', { class: 'btn ghost sm', onclick: () => {
            const v = document.getElementById('newcur').value.trim().toUpperCase();
            if (!/^[A-Z]{3}$/.test(v)) return toast('رمز العملة 3 أحرف إنجليزية', true);
            if (draft.some((c) => c.cur === v)) return toast('العملة موجودة', true);
            draft.push({ cur: v, note: '', tiers: [{ agent: 'All Agents', upTo: '', from: '', to: '', comm: '', unit: 'fc', note: '' }] }); render();
          } }, '+ إضافة عملة'))));
  };

  async function save() {
    try {
      const r = await api('/api/rates', { method: 'PUT', body: { list: draft, baseAt: data.source === 'v2' || data.writesLive ? data.at : undefined } });
      toast(`تم الحفظ (${r.changed.length} تغيير)`);
      editing = false; data = await api('/api/rates'); render();
    } catch (e) { toast(e.message, true); }
  }
  async function showVersions() {
    const { versions } = await api('/api/rates/versions');
    modal('سجل الأسعار', versions.length ? h('div', {}, versions.map((v) => h('div', { class: 'card', style: 'padding:10px' },
      h('div', { class: 'small muted' }, `${fmtTime(v.at)} — ${v.by || ''}`),
      h('div', { class: 'chips', style: 'margin-top:6px' }, (v.list || []).map((c) => h('span', { class: 'chip' }, `${c.cur}: ${c.tiers?.[0]?.from || '—'}`)))))) : h('p', { class: 'muted' }, 'لا يوجد سجل'),
    (close) => [h('button', { class: 'btn ghost', onclick: close }, 'إغلاق')]);
  }
  render();
}

// ---------- users ----------
async function viewUsers(main, menuBtn) {
  main.append(topBar('المستخدمون', menuBtn), h('div', { class: 'muted' }, 'جاري التحميل…'));
  const load = async () => {
    const { users } = await api('/api/users');
    main.replaceChildren(topBar('المستخدمون', menuBtn, h('button', { class: 'btn', onclick: () => userForm(null, load) }, '+ مستخدم جديد')),
      h('div', { class: 'card tbl-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['الاسم', 'اسم المستخدم', 'الدور', 'الفرع', 'الحالة', 'آخر دخول', ''].map((x) => h('th', {}, x)))),
        h('tbody', {}, users.map((u) => h('tr', {},
          h('td', {}, u.name), h('td', { dir: 'ltr', style: 'text-align:right' }, u.u),
          h('td', {}, state.roles[u.role]?.name || u.role), h('td', {}, u.br || '—'),
          h('td', {}, u.locked ? h('span', { class: 'tag bad' }, 'مقفل') : u.active ? h('span', { class: 'tag ok' }, 'فعّال') : h('span', { class: 'tag bad' }, 'معطّل')),
          h('td', { class: 'small muted' }, fmtTime(u.last)),
          h('td', {}, h('div', { class: 'row' },
            h('button', { class: 'btn ghost sm', onclick: () => userForm(u, load) }, 'تعديل'),
            h('button', { class: 'btn ghost sm', onclick: () => resetForm(u) }, 'كلمة المرور')))))))),
      h('div', { class: 'card' }, h('h3', { style: 'margin-top:0' }, 'الصلاحيات حسب الدور'),
        h('div', { class: 'tbl-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'الدور'), Object.values(state.perms).map((p) => h('th', {}, p)))),
          h('tbody', {}, Object.entries(state.roles).map(([, r]) => h('tr', {}, h('td', {}, r.name),
            Object.keys(state.perms).map((p) => h('td', {}, r.perms.includes(p) ? '✓' : '')))))))));
  };
  await load();
}

function userForm(u, done) {
  const isNew = !u;
  const roleOpts = Object.entries(state.roles).filter(([k]) => k !== 'owner' || state.user.role === 'owner')
    .map(([k, r]) => h('option', { value: k, selected: (u?.role || 'cashier') === k }, r.name));
  const form = h('form', {},
    h('label', {}, 'الاسم'), h('input', { name: 'name', value: u?.name || '', required: true }),
    isNew && [h('label', {}, 'اسم المستخدم'), h('input', { name: 'u', required: true, dir: 'ltr' }),
      h('label', {}, 'كلمة مرور مؤقتة (يغيّرها عند أول دخول)'), h('input', { name: 'pass', type: 'password', minlength: 8, required: true, dir: 'ltr', autocomplete: 'new-password' })],
    h('label', {}, 'الدور'), h('select', { name: 'role' }, roleOpts),
    h('label', {}, 'الفرع'), h('input', { name: 'br', value: u?.br || '' }),
    h('label', {}, 'صلاحيات إضافية'),
    h('div', { class: 'chips' }, Object.entries(state.perms).map(([k, l]) => h('label', { class: 'chip', style: 'margin:0' },
      h('input', { type: 'checkbox', name: 'extra', value: k, checked: u?.extra?.includes(k) }), l))),
    !isNew && h('label', { class: 'chip', style: 'margin-top:12px;width:fit-content' }, h('input', { type: 'checkbox', name: 'active', checked: u.active }), 'الحساب فعّال'),
    !isNew && u.locked && h('label', { class: 'chip', style: 'margin-top:8px;width:fit-content' }, h('input', { type: 'checkbox', name: 'unlock', checked: true }), 'فك القفل'),
    h('div', { class: 'err' }));
  modal(isNew ? 'مستخدم جديد' : `تعديل: ${u.name}`, form, (close) => [
    h('button', { class: 'btn', onclick: async () => {
      if (!form.reportValidity()) return;
      const fd = new FormData(form);
      const b = { name: fd.get('name'), role: fd.get('role'), br: fd.get('br'), extra: fd.getAll('extra') };
      try {
        if (isNew) await api('/api/users', { method: 'POST', body: { ...b, u: fd.get('u'), pass: fd.get('pass') } });
        else await api('/api/users/' + encodeURIComponent(u.u), { method: 'PUT', body: { ...b, active: fd.get('active') === 'on', unlock: fd.get('unlock') === 'on' } });
        close(); toast('تم الحفظ'); done();
      } catch (e) { form.querySelector('.err').textContent = e.message; }
    } }, 'حفظ'),
    h('button', { class: 'btn ghost', onclick: close }, 'إلغاء')]);
}

function resetForm(u) {
  const form = h('form', {}, h('p', { class: 'muted small' }, 'سيتم تسجيل خروج المستخدم من كل الأجهزة، وسيُطلب منه تغيير كلمة المرور عند الدخول.'),
    h('label', {}, 'كلمة مرور مؤقتة جديدة'), h('input', { name: 'pass', type: 'password', minlength: 8, required: true, dir: 'ltr', autocomplete: 'new-password' }),
    h('div', { class: 'err' }));
  modal(`إعادة تعيين كلمة مرور: ${u.name}`, form, (close) => [
    h('button', { class: 'btn', onclick: async () => {
      if (!form.reportValidity()) return;
      try { await api(`/api/users/${encodeURIComponent(u.u)}/reset`, { method: 'POST', body: { pass: form.pass.value } }); close(); toast('تم'); }
      catch (e) { form.querySelector('.err').textContent = e.message; }
    } }, 'حفظ'),
    h('button', { class: 'btn ghost', onclick: close }, 'إلغاء')]);
}

// ---------- audit ----------
const ACTS = {
  login: 'تسجيل دخول', 'login.fail': 'محاولة دخول فاشلة', logout: 'تسجيل خروج', setup: 'تهيئة النظام',
  'password.change': 'تغيير كلمة المرور', 'user.create': 'إنشاء مستخدم', 'user.update': 'تعديل مستخدم',
  'user.reset': 'إعادة تعيين كلمة مرور', 'rates.update': 'تعديل الأسعار',
};
async function viewAudit(main, menuBtn) {
  main.append(topBar('سجل العمليات', menuBtn), h('div', { class: 'muted' }, 'جاري التحميل…'));
  const { items } = await api('/api/audit?limit=200');
  const info = (x) => {
    if (!x.info) return '';
    try {
      const o = JSON.parse(x.info);
      if (o.changed) return o.changed.map((c) => `${c.k.split('|')[0]} ${c.was ?? '+'}→${c.now}`).join('، ');
      return Object.entries(o).map(([k, v]) => `${k}: ${v}`).join('، ');
    } catch { return ''; }
  };
  main.replaceChildren(topBar('سجل العمليات', menuBtn),
    h('div', { class: 'card tbl-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, ['الوقت', 'المستخدم', 'العملية', 'على', 'تفاصيل', 'IP'].map((x) => h('th', {}, x)))),
      h('tbody', {}, items.map((x) => h('tr', {},
        h('td', { class: 'small' }, fmtTime(x.at)), h('td', { dir: 'ltr', style: 'text-align:right' }, x.u || '—'),
        h('td', {}, h('span', { class: 'tag' + (x.act === 'login.fail' ? ' bad' : '') }, ACTS[x.act] || x.act)),
        h('td', { dir: 'ltr', style: 'text-align:right' }, x.ref || ''), h('td', { class: 'small' }, info(x)),
        h('td', { class: 'small muted', dir: 'ltr' }, x.ip || '')))))));
}

// ---------- account ----------
function viewAccount(main, menuBtn) {
  main.append(topBar('حسابي', menuBtn),
    h('div', { class: 'card' },
      h('div', {}, h('b', {}, state.user.name), ' — ', h('span', { dir: 'ltr' }, state.user.u)),
      h('div', { class: 'muted small', style: 'margin-top:4px' }, state.roles[state.user.role]?.name),
      h('div', { class: 'chips', style: 'margin-top:10px' }, state.user.perms.map((p) => h('span', { class: 'chip' }, state.perms[p] || p)))),
    h('div', { class: 'card', style: 'max-width:420px' },
      passwordForm('تغيير كلمة المرور', true, () => toast('تم تغيير كلمة المرور'))));
}

document.addEventListener('DOMContentLoaded', boot);
