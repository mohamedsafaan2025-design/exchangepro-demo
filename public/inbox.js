// MS Nextora v2 - Phase 4 screen: inbox (conversations) linked to customers
'use strict';

(() => {
  const i = NAV.findIndex((n) => n.id === 'inbox');
  NAV.splice(i, 1);
  const at = NAV.findIndex((n) => n.sep === 'قريباً');
  NAV.splice(at, 0, { sep: 'المحادثات' }, { id: 'inbox', label: 'صندوق الرسائل', perm: 'ibx.view', view: viewInbox });
  Object.assign(ACTS, { 'ibx.update': 'تحديث محادثة', 'ibx.link': 'ربط محادثة بعميل' });
})();

const CH_ICON = { wa: 'WA', fb: 'FB', ig: 'IG', igc: 'IG', fbc: 'FB' };
const ago = (t) => {
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 1) return 'الآن';
  if (m < 60) return `${m} د`;
  if (m < 1440) return `${Math.floor(m / 60)} س`;
  return new Date(t).toLocaleDateString('ar-KW', { day: 'numeric', month: 'short' });
};
const waLink = (phone, text) => `https://wa.me/${String(phone || '').replace(/\D/g, '')}${text ? '?text=' + encodeURIComponent(text) : ''}`;

async function viewInbox(main, menuBtn) {
  const meta = await api('/api/ibx/meta');
  const st = { f: 'open', ch: '', q: '', cid: null, items: [], counts: {} };
  const listBox = h('div', { class: 'ibx-list' }), convBox = h('div', { class: 'ibx-conv' }), sideBox = h('div', { class: 'ibx-side' });
  const tabsBox = h('div', { class: 'ibx-tabs' });
  const W = meta.writable && can('ibx.reply');
  const F = { open: 'المفتوحة', wait: 'بانتظار رد', unread: 'غير مقروءة', mine: 'المسندة لي', none: 'غير مسندة', done: 'المنتهية', all: 'الكل' };

  async function loadList(keepScroll) {
    const d = await api(`/api/ibx/convs?f=${st.f}&ch=${st.ch}&q=${encodeURIComponent(st.q)}`);
    st.items = d.items; st.counts = d.counts || {};
    rc(tabsBox, Object.entries(F).map(([k, l]) => h('button', { class: st.f === k ? 'on' : '', onclick: () => { st.f = k; loadList(); } },
      l, st.counts[k] ? h('span', { class: 'cnt' }, st.counts[k]) : null)));
    const top = listBox.scrollTop;
    rc(listBox, d.items.length ? d.items.map((c) => h('button', { class: 'ibx-item' + (c.cid === st.cid ? ' on' : '') + (c.unread ? ' unread' : ''), onclick: () => openConv(c.cid) },
      h('div', { class: 'row', style: 'gap:6px' }, h('span', { class: 'chb ch-' + c.ch }, CH_ICON[c.ch] || c.ch), h('b', { class: 'nm' }, c.name),
        h('span', { class: 'spacer' }), h('span', { class: 'small muted' }, ago(c.last_at))),
      h('div', { class: 'row', style: 'gap:6px;margin-top:3px' },
        h('span', { class: 'lt' }, c.last_dir === 'out' ? '↩ ' : '', c.last_txt || ''), h('span', { class: 'spacer' }),
        c.unread ? h('span', { class: 'cnt' }, c.unread) : null),
      h('div', { class: 'row small', style: 'gap:6px;margin-top:3px' },
        c.who && h('span', { class: 'tag' }, c.who), c.cust && h('span', { class: 'tag ok' }, '👤 ' + c.cust.name), c.done && h('span', { class: 'tag' }, 'منتهية'),
        !c.done && c.last_dir === 'in' && Date.now() - c.last_at > meta.sla * 60000 && h('span', { class: 'tag bad' }, 'متأخر الرد'))))
      : [h('div', { class: 'muted', style: 'padding:20px;text-align:center' }, 'لا توجد محادثات')]);
    if (keepScroll) listBox.scrollTop = top;
  }

  async function openConv(cid, quiet) {
    st.cid = cid;
    listBox.querySelectorAll('.ibx-item').forEach((el, i) => el.classList.toggle('on', st.items[i]?.cid === cid));
    const d = await api('/api/ibx/convs/' + encodeURIComponent(cid));
    const c = d.conv;
    if (W && c.unread && !quiet) { api('/api/ibx/convs/' + encodeURIComponent(cid), { method: 'PUT', body: { read: true } }).then(() => loadList(true)).catch(() => {}); }
    const upd = async (b) => { try { await api('/api/ibx/convs/' + encodeURIComponent(cid), { method: 'PUT', body: b }); toast('تم'); await loadList(true); openConv(cid, true); } catch (e) { toast(e.message, true); } };
    const thread = h('div', { class: 'ibx-thread' }, d.msgs.map(msgEl));
    const noteIn = h('textarea', { rows: 2, placeholder: c.ch === 'wa' ? 'اكتب الرد ثم افتحه في واتساب، أو احفظه كملاحظة داخلية' : 'ملاحظة داخلية للفريق' });
    rc(convBox,
      h('div', { class: 'ibx-head' },
        h('div', {}, h('div', { class: 'row', style: 'gap:6px' }, h('span', { class: 'chb ch-' + c.ch }, CH_ICON[c.ch] || c.ch), h('b', { style: 'font-size:16px' }, c.name)),
          h('div', { class: 'small muted' }, c.chName, c.phone ? [' · ', ltr('+' + String(c.phone).replace(/^\+/, ''))] : '')),
        h('span', { class: 'spacer' }),
        h('select', { style: 'width:auto', disabled: !W, onchange: (e) => upd({ who: e.target.value }) },
          h('option', { value: '' }, 'غير مسندة'), meta.agents.map((a) => h('option', { value: a, selected: c.who === a }, a))),
        W && h('button', { class: 'btn sm ' + (c.done ? 'ghost' : ''), onclick: () => upd({ done: !c.done }) }, c.done ? 'إعادة فتح' : 'إنهاء ✓')),
      thread,
      h('div', { class: 'ibx-compose' },
        noteIn,
        h('div', { class: 'row', style: 'margin-top:6px' },
          meta.quick.length ? h('select', { style: 'width:auto;max-width:220px', onchange: (e) => { if (e.target.value) { noteIn.value = meta.quick[e.target.value].txt; e.target.value = ''; noteIn.focus(); } } },
            h('option', { value: '' }, 'ردود جاهزة…'), meta.quick.map((q, i) => h('option', { value: i }, q.t))) : null,
          h('span', { class: 'spacer' }),
          c.ch === 'wa' && c.phone && h('a', { class: 'btn', href: '#', onclick: (e) => { e.preventDefault(); window.open(waLink(c.phone, noteIn.value), '_blank', 'noopener'); } }, 'الرد عبر واتساب ↗'),
          W && h('button', { class: 'btn ghost', onclick: async () => {
            if (!noteIn.value.trim()) return toast('اكتب الملاحظة', true);
            try { await api(`/api/ibx/convs/${encodeURIComponent(cid)}/note`, { method: 'POST', body: { txt: noteIn.value } }); noteIn.value = ''; openConv(cid, true); } catch (e) { toast(e.message, true); }
          } }, 'حفظ كملاحظة داخلية')),
        c.ch !== 'wa' && h('div', { class: 'small muted', style: 'margin-top:6px' }, 'الرد على فيسبوك وإنستقرام يكون من النظام الحالي أو من Meta Business Suite.')));
    thread.scrollTop = thread.scrollHeight;
    renderSide(d);
  }

  function msgEl(m) {
    const cls = m.dir === 'note' ? 'note' : m.dir === 'out' ? 'out' : 'in';
    let media = null;
    if (m.media) {
      const src = m.media.local ? `/api/ibx/media/${m.id}` : m.media.url;
      const mime = m.media.mime || '';
      if (src && /^image\//.test(mime)) media = h('a', { href: src, target: '_blank', rel: 'noopener' }, h('img', { src, class: 'ibx-img', loading: 'lazy', alt: m.media.name || '' }));
      else if (src && /^audio\//.test(mime) && m.media.local) media = h('audio', { controls: true, preload: 'none', src });
      else if (src) media = h('a', { href: src, target: '_blank', rel: 'noopener', class: 'ibx-file' }, '📎 ', m.media.name || mime || 'ملف');
      else media = h('div', { class: 'small muted' }, '📎 ملف غير متاح');
    } else if (m.kind && !['text', 'note', 'comment'].includes(m.kind)) {
      media = h('div', { class: 'small muted' }, { sticker: 'ملصق', location: '📍 موقع', contact: '👤 جهة اتصال', video: '🎬 فيديو', audio: '🎤 صوت', image: '🖼 صورة', doc: '📎 ملف' }[m.kind] || m.kind);
    }
    return h('div', { class: 'msg ' + cls },
      media, m.txt ? h('div', { class: 'txt' }, m.txt) : null,
      h('div', { class: 'meta' }, m.dir === 'note' ? 'ملاحظة · ' : '', m.by && m.dir !== 'in' ? m.by + ' · ' : '', fmtTime(m.at), m.st === 'err' ? h('span', { class: 'bad-t', title: m.err || '' }, ' · لم تُرسل') : null));
  }

  function renderSide(d) {
    const c = d.conv;
    const linkBtns = can('cust.edit') && h('div', { class: 'row', style: 'margin-top:8px' },
      h('button', { class: 'btn ghost sm', onclick: () => pickCustomer(c) }, c.cust ? 'تغيير العميل' : 'ربط بعميل'),
      !c.cust && h('button', { class: 'btn ghost sm', onclick: () => customerForm(null, async (id) => { await linkTo(c.cid, id); }, { name: c.name !== c.phone ? c.name : '', phone: c.phone ? '+' + String(c.phone).replace(/^\+/, '') : '' }) }, '+ عميل جديد'),
      c.cust?.how === 'link' && h('button', { class: 'btn ghost sm', onclick: () => linkTo(c.cid, null) }, 'إلغاء الربط'));
    rc(sideBox,
      h('h3', { class: 'ct' }, 'العميل'),
      c.cust ? h('div', { class: 'pcard', style: 'margin-top:0' },
        h('b', {}, c.cust.name), h('div', { class: 'small muted' }, c.cust.id, c.cust.how === 'phone' ? ' · مطابق برقم الهاتف' : ' · مربوط يدوياً'),
        d.trx.length ? h('div', { style: 'margin-top:8px' }, h('div', { class: 'small muted' }, 'آخر الحوالات'),
          d.trx.map((t) => h('div', { class: 'row small', style: 'gap:6px;margin-top:4px;flex-wrap:nowrap', title: fmtTime(t.at) }, h('span', { class: 'muted' }, t.id), h('span', { class: 'spacer' }),
            t.st === 'cancelled' ? h('span', { class: 'tag bad' }, 'ملغاة') : null, ltr(`${fcf(t.fc)} ${t.cur}`)))) : h('div', { class: 'small muted', style: 'margin-top:6px' }, 'لا توجد حوالات'),
        can('trx.create') && h('button', { class: 'btn sm', style: 'margin-top:10px', onclick: () => { location.hash = '#send'; setTimeout(() => pickInSend(c.cust.id), 300); } }, 'إرسال حوالة'))
        : h('div', { class: 'muted small' }, 'غير مربوطة بعميل مسجل'),
      linkBtns,
      h('h3', { class: 'ct', style: 'margin-top:18px' }, 'تفاصيل'),
      h('div', { class: 'kv2' }, h('span', {}, 'القناة'), h('span', {}, c.chName), h('span', {}, 'الاسم في الحساب'), h('span', {}, c.wname || '—'),
        h('span', {}, 'آخر رسالة'), h('span', {}, fmtTime(c.last_at)), h('span', {}, 'الحالة'), h('span', {}, c.done ? 'منتهية' : 'مفتوحة')));
  }
  async function linkTo(cid, cust) {
    try { await api(`/api/ibx/convs/${encodeURIComponent(cid)}/link`, { method: 'PUT', body: { cust } }); toast('تم'); await loadList(true); openConv(cid, true); } catch (e) { toast(e.message, true); }
  }
  function pickCustomer(c) {
    let close;
    const box = h('div', {}, h('p', { class: 'small muted' }, 'ابحث عن العميل واختره لربطه بهذه المحادثة'), custSearch(async (id) => { close(); await linkTo(c.cid, id); }));
    close = modal('ربط المحادثة بعميل', box, (cl) => [h('button', { class: 'btn ghost', onclick: cl }, 'إلغاء')]);
  }

  let timer;
  const q = h('input', { placeholder: 'بحث بالاسم أو الرقم أو النص', oninput: () => { clearTimeout(timer); timer = setTimeout(() => { st.q = q.value.trim(); loadList(); }, 300); } });
  const chS = sel('ch', Object.fromEntries([['', 'كل القنوات'], ...Object.entries(meta.channels)]), '', { style: 'width:auto', onchange: (e) => { st.ch = e.target.value; loadList(); } });
  main.append(topBar('صندوق الرسائل', menuBtn),
    !meta.writable && h('div', { class: 'banner warn' }, 'وضع القراءة فقط: المحادثات مشتركة مع النظام الحالي، والتعديل (الملاحظات والتعيين والإنهاء) مقفل في هذه النسخة (IBX_WRITE). ربط المحادثة بعميل متاح.') || '',
    h('div', { class: 'ibx' },
      h('div', { class: 'ibx-left' }, h('div', { class: 'row', style: 'gap:6px;padding:8px' }, q, chS), tabsBox, listBox),
      convBox, sideBox));
  rc(convBox, h('div', { class: 'muted', style: 'margin:auto;padding:40px;text-align:center' }, 'اختر محادثة'));
  await loadList();
  // light auto-refresh while the screen is open
  const poll = setInterval(async () => {
    if (!main.isConnected) return clearInterval(poll);
    if (document.hidden) return;
    try { await loadList(true); } catch {}
  }, 20000);
}
