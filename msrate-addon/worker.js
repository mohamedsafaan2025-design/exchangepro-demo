import { ocrFile } from './ocrlib.js';
/* ms-rate add-on — adds the "Staff list" screen (Team menu) to ms-rate without touching its code.
   Every request goes on, unchanged, to the ms-rate deployment that is live today (UPSTREAM), so the system keeps
   working exactly as before; this worker only:
     1) adds one menu entry to /ms.js (Team → Staff list); if ms.js changed and the patch no longer fits, ms.js is served untouched
     2) serves /staffinfo.html and /api/x/staffinfo (name, ID, branch, nationality, gender) to users ms-rate itself
        says are signed in as Admin or with the HR right.
   Roll back = redeploy/rollback ms-rate to the UPSTREAM deployment in Cloudflare. */
import PAGE from './staffinfo.html';
import SCHED_PAGE from './schedule.html';
import VIEW_PAGE from './schedview.html';
import TEAM_PAGE from './team.html';
import REPORT_PAGE from './staffreport.html';
import LP_PAGE from './leaveplan.html';
import DESK_PAGE from './admindesk.html';
import WA_AUTO from './wa-auto.userscript';
import LINK_PAGE from './sched-link.html';
import MY_PAGE from './myschedule.html';
import ME_CARD from './mecard.js';
import { rlOffApi, patchRatelist } from './ratelist.js';
import { deskMorning, addDesk, patchSw, pushAdmins } from './push.js';
import { ratesApi, ccApi, healthApi, healthTick, healthAlert } from './site.js';
import { todayApi, backupApi, backupTick } from './today.js';
import RATES_PAGE from './ratehist.html';
import CC_PAGE from './ccperf.html';
import CCTEAM_PAGE from './ccteam.html';
import { ccTeamApi, ccTick, canTeam } from './cc.js';
import { callsApi, callsHook, callsTick, callAlert, canCalls } from './calls.js';
import CALLS_PAGE from './calls.html';
import CALLBOARD_PAGE from './callboard.html';
import CCFOLLOW_PAGE from './ccfollow.html';
import { ccxApi, ccxTick, canCcx } from './ccx.js';
import CCDESK_PAGE from './ccdesk.html';
import { cc2Api, cc2Tick, canDesk } from './cc2.js';
import HEALTH_PAGE from './health.html';
import CORP_COST from './corpcost.html';
import CORP_LIST from './corplist.html';
import CORP_POSTS from './corpposts.html';
import CORP_REG from './corpreg.html';
import CORP_RATE from './corprate.html';
import CORP_DESK from './corpdesk.html';
import REMIT_PAGE from './remit.html';
import { remitApi, remitTick } from './remit.js';
import FINPDF_PAGE from './finpdf.html';
import RECON_PAGE from './recon.html';
import BONUS_PAGE from './bonus.html';
import { bonusApi } from './bonus.js';
import { reconApi } from './recon.js';
import { finpdfApi } from './finpdf.js';
import PDFJS from './pdfjs.userscript';
import PDFJSW from './pdfjsw.userscript';
import SOCIAL_PAGE from './social.html';
import { socialApi, socialTick, socialMedia, canSocial, socialBio } from './social.js';
import { postcurApi, postcurTick } from './postcur.js';
import { corpDeskApi, corpDeskTick, corpRatePage, corpRateApi } from './corpdesk.js';
import LIB_PDF from './vendor/pdf-lib.min.userscript';
import LIB_H2C from './vendor/html2canvas.min.userscript';
import { corpRegApi, cregApi, cregPage, cregLogo, brandOf, corpExpiring } from './corpreg.js';
import { corpPubPage, corpPubApi, corpApi, canCost as corpCost, canSee as corpSee, canPost as corpPost, corpRights, corpPages , corpTick, corpAlert } from './corp.js';
import CORP_ROLES_JS from './corp-roles.userscript';
import CORP_PIC_JS from './corp-pic.userscript';
import CC_CORP_JS from './cc-corp.userscript';
import HR_COMPACT_JS from './hr-compact.userscript';
import WORLD_COMPACT_JS from './world-compact.userscript';
import SYS_JS from './sys.userscript';
import SYSLOG_PAGE from './syslog.html';
import TOOLS_PAGE from './tools.html';
import GROW_PAGE from './grow.html';
import KUWAIT_PAGE from './kuwait.html';
import GROWPUB_PAGE from './growpub.html';
import QRLIB from './qrlib.userscript';
import { growApi, growPublic, growPages, growHas } from './grow.js';
import { kwmktApi } from './kwmkt.js';
import { grow3Tick, SW_JS as BP_SW } from './grow3.js';
import { toolsApi, toolsTick } from './tools.js';
import { sysApi, sysLog, sysTick, sysLogin, loginGate, loginAfter, noteDownload, noteAdmins, dayCount as secDayCount, setPush, PUBLIC, pubGate, pubMiss } from './sys.js';
import { wacApi, wacHook, wacTakes, wacSend } from './wac.js';
import { feedIn, feedSetup, feedStatus, compRates, patchCompetitors, patchPosts, tryRead, feedNeed, feedLog } from './feed.js';
import { publicApi, adminApi, personalApi, myApi, meBranch, meBranchApi, linkBrand, linkPage, linkLogo, linkCard, runBal, moveInfo, moveDone, empHist, audit, recentMoves } from './sched.js';

let UPSTREAM = 'edf44739.ms-rate.pages.dev';
const CC_SEEN = new Map();
let UP_ORIGIN = 'https://' + UPSTREAM;  // the ms-rate deployment live on 2026-12-20 (env UPSTREAM overrides it for local tests)

// put a script before the page's LAST </body>: the page's own code can hold "</body>" in a string (e.g. a print window)
const atEnd = (html, tag) => { const i = html.lastIndexOf('</body>'); return i < 0 ? html + tag : html.slice(0, i) + tag + html.slice(i); };
const PATCHES = [
  // 📂 one menu group open at a time: opening a group closes the others; on load only this page's group is open
  ["if (t.dataset.sd === 'grp') { e.preventDefault(); const g = t.parentElement, box = g.querySelector('.sd-gi'), open = box.hidden;",
    "if (t.dataset.sd === 'grp') { e.preventDefault(); const g = t.parentElement, box = g.querySelector('.sd-gi'), open = box.hidden; if (open) g.parentElement.querySelectorAll('.sd-g').forEach((o) => { if (o === g) return; const ob = o.querySelector('.sd-gi'), oh = o.querySelector('.sd-gh'); if (ob) ob.hidden = true; o.classList.remove('open'); if (oh) { oh.classList.remove('open'); oh.setAttribute('aria-expanded', false); } });"],
  ["let opn = []; try { opn = JSON.parse(localStorage.getItem('msr-side-open') || '[]'); } catch (e) {}",
    "let opn = []; try { localStorage.setItem('msr-side-open', '[]'); } catch (e) {}"],
  ["{ id: 'reports', href: 'reports.html'",
    "{ id: 'team', href: 'team.html', also: ['schedule.html', 'schedview.html', 'staffreport.html', 'admindesk.html'], en: 'Team today', short: 'Today', ic: '<circle cx=\"9\" cy=\"8\" r=\"3\"/><path d=\"M3 19c.5-3 2.8-5 6-5s5.5 2 6 5\"/><circle cx=\"17.5\" cy=\"7.5\" r=\"2.5\"/><path d=\"M16.5 13.2c2.4.2 4 1.8 4.5 4.3\"/>' },\n    { id: 'staffinfo', href: 'staffinfo.html', also: ['leaveplan.html', 'incentive.html', 'bonus.html'], en: 'Staff', short: 'Staff', ic: '<circle cx=\"8\" cy=\"8\" r=\"3\"/><path d=\"M2.5 19c.5-3 2.7-4.8 5.5-4.8s5 1.8 5.5 4.8\"/><path d=\"M15 7h6M15 11h6M15 15h4\"/>' },\n    { id: 'admindesk', href: 'admindesk.html', en: 'Admin desk', short: 'Admin', ic: '<path d=\"M12 3l8 3v5c0 5-3.5 8.5-8 10-4.5-1.5-8-5-8-10V6z\"/><path d=\"M8.5 12l2.5 2.5 4.5-5\"/>' },\n    { id: 'leaveplan', href: 'leaveplan.html', en: 'Leave plan 2027', short: 'Leave plan', ic: '<path d=\"M12 21V11\"/><path d=\"M12 11c-1-3.5-4-5-7.5-4.5 1.5-3 5.5-4 7.5-1.5 2-2.5 6-1.5 7.5 1.5C16 6 13 7.5 12 11z\"/><path d=\"M7 21h10\"/>' },\n    { id: 'schedule', href: 'schedule.html', en: 'Daily schedule', short: 'Schedule', ic: '<rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 10h18M8 3v4M16 3v4\"/><path d=\"M12 13v3l2 1.5\"/>' },\n    { id: 'schedview', href: 'schedview.html', en: 'View schedule', short: 'View', ic: '<rect x=\"3\" y=\"5\" width=\"18\" height=\"16\" rx=\"2\"/><path d=\"M3 10h18M8 3v4M16 3v4\"/><circle cx=\"12\" cy=\"15.5\" r=\"2\"/><path d=\"M7 15.5c1.3-2 3-3 5-3s3.7 1 5 3c-1.3 2-3 3-5 3s-3.7-1-5-3z\"/>' },\n    { id: 'staffreport', href: 'staffreport.html', en: 'Staff report', short: 'Report', ic: '<path d=\"M6 3h9l4 4v14H6z\"/><path d=\"M15 3v4h4\"/><path d=\"M9 17v-3M12 17v-6M15 17v-4\"/>' },\n    { id: 'reports', href: 'reports.html'"],
  ["incentive: 'staff', hr: 'staff',", "incentive: 'staff', hr: 'staff', team: 'staff', admindesk: 'staff', staffinfo: 'staff', leaveplan: 'staff', schedule: 'staff', schedview: 'staff', staffreport: 'staff',"],
  ["p.id === 'dash' || p.id === 'customers' || p.id === 'staff'", "(p.id === 'team' || p.id === 'admindesk' || p.id === 'staffinfo' || p.id === 'leaveplan' || p.id === 'schedule' || p.id === 'schedview' || p.id === 'staffreport') ? (m.perms || []).includes('hr') : p.id === 'dash' || p.id === 'customers' || p.id === 'staff'"],
  ["['Team', ['staff', 'hr', 'incentive']]", "['Team', ['team', 'staffinfo', 'hr', 'chat']]"],
  // Daily schedule, View schedule and Staff report open from the tabs on Team today: Team today stays lit while one of them is open
  ["return item(p.href, p.ic, p.en, p.short || p.en, p.href === page); })])", "return item(p.href, p.ic, p.en, p.short || p.en, p.href === page || (p.also || []).includes(page)); })])"],
  // the old "Staff schedule" (staff.html) is hidden from the menus and search; the page itself still works
  ["const links = PAGES.filter(p => mayOpen(m, p))", "const links = PAGES.filter(p => !['staff', 'schedule', 'schedview', 'staffreport'].includes(p.id) && mayOpen(m, p))"],
  ["PAGES.filter(p => mayOpen(m, p)).forEach(p => out.push(", "PAGES.filter(p => p.id !== 'staff' && mayOpen(m, p)).forEach(p => out.push("],
  // 🌐 23 Dec: Rate history (Market), Customer care performance (Customers), System health (Overview, admins only)
  ["{ id: 'world', href: 'world.html'", "{ id: 'ratehist', href: 'ratehist.html', en: 'Rate history', short: 'Rate history', need: 'competitors', ic: '<path d=\"M3 3v18h18\"/><path d=\"M7 15l4-4 3 3 5-6\"/>' },\n    { id: 'world', href: 'world.html'"],
  ["{ id: 'ccsetup', href: 'ccsetup.html'", "{ id: 'ccdesk', href: 'ccdesk.html', also: ['ccfollow.html', 'calls.html', 'callboard.html', 'ccsetup.html'], en: 'Desk', short: 'Desk', ic: '<rect x=\"3\" y=\"7\" width=\"18\" height=\"13\" rx=\"2\"/><path d=\"M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2\"/><path d=\"M3 13h18\"/>' },\n    { id: 'ccfollow', href: 'ccfollow.html', en: 'Customer follow-up', short: 'Follow-up', ic: '<path d=\"M4 12a8 8 0 0 1 14-5.3L20 9\"/><path d=\"M20 4v5h-5\"/><path d=\"M20 12a8 8 0 0 1-14 5.3L4 15\"/><path d=\"M4 20v-5h5\"/>' },\n    { id: 'calls', href: 'calls.html', en: 'Calls', short: 'Calls', need: 'customers', ic: '<path d=\"M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2\"/>' },\n    { id: 'ccteam', href: 'ccteam.html', en: 'Customer care team', short: 'CC team', ic: '<circle cx=\"9\" cy=\"8\" r=\"3.2\"/><path d=\"M3 20c.6-3.4 3-5 6-5s5.4 1.6 6 5\"/><circle cx=\"17\" cy=\"9\" r=\"2.6\"/><path d=\"M16 14.2c2.6.1 4.4 1.6 5 4.8\"/>' },\n    { id: 'ccperf', href: 'ccperf.html', also: ['ccdash.html', 'ccteam.html'], en: 'Performance', short: 'Performance', ic: '<path d=\"M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z\"/><path d=\"M8 12.5l2.5 2.5L16 9.5\"/>' },\n    { id: 'ccsetup', href: 'ccsetup.html'"],
  ["{ id: 'rcalc', href: 'rcalc.html'", "{ id: 'health', href: 'health.html', en: 'System health', short: 'Health', ic: '<path d=\"M3 12h4l3-8 4 16 3-8h4\"/>' },\n    { id: 'rcalc', href: 'rcalc.html'"],
  ["competitors: 'comps', cbk: 'cbk',", "competitors: 'comps', ratehist: 'comps', ccperf: 'inbox', ccteam: 'inbox', calls: 'inbox', ccfollow: 'inbox', ccdesk: 'inbox', cbk: 'cbk',"],
  ["p.id === 'ccdash' ? (m.perms || []).includes('customers.dash')", "(p.id === 'ccdash' || p.id === 'ccperf' || p.id === 'ccteam') ? (m.perms || []).includes('customers.dash') : p.id === 'health' ? false"],
  [", ['Reports', ['reports']]];", "];"],
  ["{ id: 'reports', href: 'reports.html', en: 'Reports', short: 'Reports'", "{ id: 'reports', href: 'reports.html', en: 'Monthly report', short: 'Monthly'"],
  ["{ id: 'dash', href: 'dash.html', en: 'Dashboard', short: 'Dashboard'", "{ id: 'dash', href: 'dash.html', also: ['health.html', 'syslog.html', 'tools.html'], en: 'Dashboard', short: 'Dashboard'"],
  ["['Market', ['competitors', 'cbk', 'world', 'egypt', 'posts']]", "['Market', ['competitors', 'world', 'posts', 'social', 'van']], ['Corporate', ['corplist', 'corpreg']], ['Finance', ['remit']]"],
  // 🏢 23 Dec: Corporate — rate cost and rate list (Pricing), posts (Market)
  ["{ id: 'smart', href: 'smart.html'", "{ id: 'corpreg', href: 'corpreg.html', en: 'Companies', short: 'Companies', ic: '<path d=\"M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z\"/><path d=\"M14 3v6h6M8 13h8M8 17h5\"/>' },\n    { id: 'corpcost', href: 'corpcost.html', en: 'Corporate Cost Rate', short: 'Corp. cost', ic: '<rect x=\"4\" y=\"3\" width=\"16\" height=\"18\" rx=\"2\"/><path d=\"M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2\"/>' },\n    { id: 'corplist', href: 'corplist.html', also: ['corpcost.html', 'corpposts.html', 'corpdesk.html'], en: 'Prices', short: 'Prices', ic: '<path d=\"M3 21h18M5 21V7l7-4 7 4v14\"/><path d=\"M9 21v-6h6v6\"/>' },\n    { id: 'corpposts', href: 'corpposts.html', en: 'Corporate Rate Post', short: 'Corp. posts', ic: '<rect x=\"3\" y=\"4\" width=\"18\" height=\"16\" rx=\"3\"/><path d=\"M7 9h10M7 13h6\"/>' },\n    { id: 'smart', href: 'smart.html'"],
  ["    Reports: '<path d=\"M4 20V10M10 20V4M16 20v-7M21 20H3\"/>',", "    Corporate: '<rect x=\"4\" y=\"3\" width=\"16\" height=\"18\" rx=\"2\"/><path d=\"M9 7h2M13 7h2M9 11h2M13 11h2M10 21v-4h4v4\"/>',\n    Reports: '<path d=\"M4 20V10M10 20V4M16 20v-7M21 20H3\"/>',"],
  ["['Pricing', ['cost', 'costrate', 'ratelist', 'smart']]", "['Pricing', ['costrate', 'ratelist']]"],
  ["{ id: 'costrate', href: 'costrate.html', en: 'Cost rate', short: 'Cost rate'", "{ id: 'costrate', href: 'costrate.html', also: ['cost.html'], en: 'Cost', short: 'Cost'"],
  ["{ id: 'ratelist', href: 'ratelist.html', en: 'Internal rate list', short: 'Rate list'", "{ id: 'ratelist', href: 'ratelist.html', also: ['smart.html'], en: 'Rate list', short: 'Rate list'"],
  ["{ id: 'competitors', href: 'competitors.html', en: 'Competitors rate', short: 'Competitors'", "{ id: 'competitors', href: 'competitors.html', also: ['ratehist.html'], en: 'Competitors', short: 'Competitors'"],
  ["{ id: 'world', href: 'world.html', en: 'World Markets', short: 'World'", "{ id: 'world', href: 'world.html', also: ['kuwait.html', 'cbk.html', 'egypt.html'], en: 'Markets', short: 'Markets'"],
  ["{ id: 'customers', href: 'customers.html', en: 'Customer Care', short: 'Customers'", "{ id: 'customers', href: 'customers.html', en: 'Chats', short: 'Chats'"],
  ["['Customers', ['customers', 'ccdash', 'ccsetup']]", "['Customers', ['customers', 'ccdesk', 'ccperf', 'ratings', 'queue']]"],
  ["'Competitors rate': 'أسعار المنافسين',", "'Competitors rate': 'أسعار المنافسين', 'Customer Care desk': 'مكتب خدمة العملاء', 'Desk': 'المكتب', 'Corporate': 'الشركات', 'Corporate Cost Rate': 'تكلفة أسعار الشركات', 'Corp. cost': 'تكلفة الشركات', 'Corporate Internal List': 'قائمة أسعار الشركات', 'Corp. list': 'قائمة الشركات', 'Corporate Rate Post': 'صور أسعار الشركات', 'Corp. posts': 'صور الشركات', 'Corporate Registration': 'تسجيل الشركات', 'Corp. register': 'تسجيل الشركات', 'Rate history': 'سجل الأسعار', 'Customer care performance': 'أداء خدمة العملاء', 'Customer care team': 'فريق خدمة العملاء', 'Calls': 'المكالمات', 'Customer follow-up': 'متابعة العملاء', 'Follow-up': 'المتابعة', 'CC team': 'فريق العملاء', 'CC performance': 'أداء خدمة العملاء', 'System health': 'صحة السيستم', 'Health': 'صحة السيستم',"],
  ["'Staff incentive': 'حوافز الموظفين',", "'Staff incentive': 'حوافز الموظفين', 'Staff list': 'قائمة الموظفين', 'Staff': 'الموظفين', 'Chats': 'المحادثات', 'Markets': 'الأسواق', 'Cost': 'التكلفة', 'Prices': 'الأسعار', 'Companies': 'الشركات', 'Rate list': 'قائمة الأسعار', 'Desk': 'المكتب', 'Performance': 'الأداء', 'Team today': 'الفريق اليوم', 'Daily schedule': 'جدول الدوام', 'View schedule': 'عرض الجدول', 'Staff report': 'تقرير الموظفين', 'Leave plan 2027': 'خطة الإجازات 2027',"],
  // 💹 Finance › Remittance results (admins only: nobody has the page 'remit' in their list)
  ["{ id: 'corpreg', href: 'corpreg.html'", "{ id: 'social', href: 'social.html', en: 'Social', short: 'Social', ic: '<path d=\"M4 11a8 8 0 0 1 8-8\"/><path d=\"M4 4l16 7-7 2-2 7z\"/>' },\n    { id: 'remit', href: 'remit.html', also: ['finpdf.html', 'recon.html'], en: 'Daily results', short: 'Daily', ic: '<path d=\"M3 3v18h18\"/><path d=\"M7 15l4-4 3 3 5-6\"/>' },\n    { id: 'corpreg', href: 'corpreg.html'"],
  ["    Corporate: '<rect", "    Finance: '<circle cx=\"12\" cy=\"12\" r=\"9\"/><path d=\"M15 9.5c-.5-1-1.6-1.5-3-1.5-1.7 0-3 .9-3 2s1.3 1.7 3 2 3 .9 3 2-1.3 2-3 2c-1.4 0-2.5-.5-3-1.5M12 6v12\"/>',\n    Corporate: '<rect"],
  ["{ id: 'rcalc', href: 'rcalc.html'", "{ id: 'chat', href: 'chat.html', also: ['score.html', 'kb.html', 'requests.html', 'visits.html', 'ideas.html', 'openclose.html'], en: 'Team space', short: 'Team space', ic: '<path d=\"M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z\"/>' },\n    { id: 'ratings', href: 'ratings.html', en: 'Ratings', short: 'Ratings', ic: '<path d=\"M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z\"/>' },\n    { id: 'queue', href: 'queue.html', en: 'Queue tickets', short: 'Queue', ic: '<path d=\"M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z\"/><path d=\"M10 5v12\"/>' },\n    { id: 'van', href: 'van.html', en: 'Van visits', short: 'Van', ic: '<path d=\"M3 6h11v10H3zM14 9h4l3 3v4h-7\"/><circle cx=\"7\" cy=\"17.5\" r=\"1.8\"/><circle cx=\"17\" cy=\"17.5\" r=\"1.8\"/>' },\n    { id: 'rcalc', href: 'rcalc.html'"],
  ["'Corporate': 'الشركات',", "'Corporate': 'الشركات', 'Social': 'السوشيال', 'Finance': 'التحليل المالي', 'Daily results': 'النتائج اليومية', 'Team space': 'مساحة الفريق', 'Scorecard': 'بطاقة الأداء', 'Score': 'الأداء', 'Handbook': 'دليل الموظفين', 'Ratings': 'تقييم العملاء', 'Van visits': 'زيارات الفان', 'Queue tickets': 'تذاكر الانتظار', 'Queue': 'الطابور', 'Van': 'الفان', 'Daily': 'اليومي', 'Monthly report': 'التقرير الشهري', 'Monthly': 'الشهري',"],
];
// 🔢 small numbers next to Team today (approvals), Staff (documents ending) and HR (requests) in the menu — admins only
const MENU_BADGE_JS = `
;(()=>{if(window.__kxmb)return;window.__kxmb=1;let J=null,q=0;
const L=[['team.html','team','r',''],['staffinfo.html','staff','y','⚠ '],['hr.html','hr','r',''],['ccdesk.html','desk','r',''],['corpreg.html','corp','y','⚠ '],['dash.html','health','r',''],['chat.html','tspace','r',''],['van.html','van','r',''],['ratings.html','rate','r','']];
const put=()=>{q=0;if(!J)return;for(const [h,k,c,p] of L){const n=+J[k]||0;document.querySelectorAll('.sd-i[href="'+h+'"]').forEach((a)=>{let b=a.querySelector('.kxmb');if(!n){if(b)b.remove();return;}if(!b){b=document.createElement('b');b.className='kxmb';b.dataset.c=c;a.appendChild(b);}const s=p+n;if(b.textContent!==s)b.textContent=s;});}};
const go=()=>{const css=document.createElement('style');css.textContent='.sd-i .kxmb{margin-inline-start:auto;border-radius:999px;font:900 10.5px Cairo,Tahoma,sans-serif;padding:0 7px;line-height:18px;background:#dc2626;color:#fff;flex:none}.sd-i .kxmb[data-c=y]{background:#f59e0b;color:#1a1a1a}.sd-i.on .kxmb{background:#0c1d55;color:#ffd84d}html.kx-sl .kxmb{display:none}';document.head.appendChild(css);
fetch('/api/x/menubadge',{credentials:'same-origin'}).then((r)=>(r.ok?r.json():null)).then((j)=>{if(!j)return;J=j;put();new MutationObserver(()=>{if(!q){q=1;requestAnimationFrame(put);}}).observe(document.body,{childList:true,subtree:true});}).catch(()=>{});};
if(document.body)go();else addEventListener('DOMContentLoaded',go);})();
`;
async function corpBadge(env, co) {
  try { const exp = await corpExpiring(env, co, 30), r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`x:corp:regs:${co}`).first(); const L = r ? JSON.parse(r.v) : [];
    return new Set(exp.map((x) => x.id || x.name)).size + L.filter((x) => x.st === 'submitted').length; } catch (e) { return 0; }
}
function patchMs(src) {
  let out = src;
  for (const [a, b] of PATCHES) {
    if (out.split(a).length !== 2) return src;          // ms.js changed: serve it as it is
    out = out.replace(a, b);
  }
  return out;
}

// 👥 the Team pages share one row of tabs: Today · Daily schedule · View schedule · Staff report
const TEAM_TABS = [['team', 'team.html', '📍', 'Today', 'اليوم', 'Today', 'اليوم'], ['schedule', 'schedule.html', '📅', 'Daily schedule', 'جدول الدوام', 'Schedule', 'الجدول'], ['schedview', 'schedview.html', '👁', 'View schedule', 'عرض الجدول', 'View', 'العرض'], ['staffreport', 'staffreport.html', '📊', 'Staff report', 'تقرير الموظفين', 'Report', 'التقرير']];
const TABS_CSS = `<style>
  .kx-tabs{display:flex;gap:6px;width:fit-content;max-width:100%;margin:0 0 16px;padding:5px;border-radius:14px;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.14);overflow-x:auto;scrollbar-width:none}
  .kx-tabs::-webkit-scrollbar{display:none}
  .kx-tabs a{display:inline-flex;align-items:center;gap:7px;height:38px;padding:0 16px;border-radius:10px;color:#dbe6ff;font:800 13.5px Cairo,Tahoma,sans-serif;text-decoration:none;white-space:nowrap;transition:background .15s,color .15s}
  .kx-tabs a:hover{background:rgba(255,255,255,.12);color:#fff}
  .kx-tabs a.on{background:linear-gradient(135deg,#ffe066,#f7c21e);color:#0c1d55;box-shadow:0 4px 14px rgba(247,194,30,.35)}
  .kx-tabs i{font-style:normal;font-size:15px;line-height:1}
  .kx-tabs span{line-height:1.2} .kx-tabs .sh{display:none}
  .kx-tabs .sep{width:1px;align-self:stretch;margin:6px 2px;background:rgba(255,255,255,.18)}
  .kx-tabs a.cfg{color:#ffe7a3}
  @media (max-width:700px){ .kx-tabs{width:100%;display:grid;grid-template-columns:repeat(var(--n,4),minmax(0,1fr));gap:4px;margin-bottom:12px} .kx-tabs .sep{display:none}
    .kx-tabs a{flex-direction:column;justify-content:center;height:54px;gap:3px;padding:4px 2px;font-size:11.5px} .kx-tabs span{max-width:100%;overflow:hidden;text-overflow:ellipsis}
    .kx-tabs .ln{display:none} .kx-tabs .sh{display:block} }
  @media print{ .kx-tabs{display:none!important} }
</style>`;
// 🏪 Branch hours sits in the tabs row for whoever can edit the schedule (opens Branch settings in Daily schedule)
const STAFF_TABS = [['staffinfo', 'staffinfo.html', '📋', 'Staff list', 'قائمة الموظفين', 'Staff', 'الموظفين'], ['leaveplan', 'leaveplan.html', '🌴', 'Leave plan 2027', 'خطة الإجازات 2027', 'Leave', 'الإجازات'], ['moves', 'staffinfo.html#moves', '🔁', 'Transfers', 'التنقلات', 'Moves', 'التنقلات'], ['incentive', 'incentive.html', '💲', 'Staff incentive', 'حوافز الموظفين', 'Incentive', 'الحوافز'], ['bonus', 'bonus.html', '🎁', 'Bonus', 'البونص', 'Bonus', 'البونص']];
const CCDESK_TABS = [['ccdesk', 'ccdesk.html', '🧰', 'Desk', 'المكتب', 'Desk', 'المكتب'], ['ccfollow', 'ccfollow.html', '🔁', 'Follow-up', 'المتابعة', 'Follow-up', 'المتابعة'], ['calls', 'calls.html', '📞', 'Calls', 'المكالمات', 'Calls', 'المكالمات']];
const CCSET_TAB = ['ccsetup', 'ccsetup.html', '⚙', 'Setup', 'الإعداد', 'Setup', 'الإعداد'];
const CCPERF_TABS = [['ccdash', 'ccdash.html', '📊', 'Dashboard', 'لوحة الأرقام', 'Dashboard', 'الأرقام'], ['ccperf', 'ccperf.html', '📈', 'Performance', 'الأداء', 'Performance', 'الأداء'], ['ccteam', 'ccteam.html', '👥', 'Team', 'الفريق', 'Team', 'الفريق']];
const MKT_COMP_TABS = [['competitors', 'competitors.html', '🏷', "Today's rates", 'أسعار اليوم', 'Today', 'اليوم', 'competitors'], ['ratehist', 'ratehist.html', '🕘', 'Rate history', 'سجل الأسعار', 'History', 'السجل', 'competitors']];
const MKT_TABS = [['world', 'world.html', '🌍', 'World', 'العالم', 'World', 'العالم', 'competitors'], ['kuwait', 'kuwait.html', '🇰🇼', 'Kuwait', 'الكويت', 'Kuwait', 'الكويت', 'competitors'], ['cbk', 'cbk.html', '🏛', 'Central Bank', 'البنك المركزي', 'CBK', 'المركزي', 'cbk'], ['egypt', 'egypt.html', '🇪🇬', 'Egypt', 'مصر', 'Egypt', 'مصر', 'competitors']];
const COST_TABS = [['costrate', 'costrate.html', '💰', 'Cost rate', 'سعر التكلفة', 'Cost', 'التكلفة', 'costrate'], ['cost', 'cost.html', '🧮', 'Calculator', 'الحاسبة', 'Calculator', 'الحاسبة', 'cost']];
const RL_TABS = [['ratelist', 'ratelist.html', '📋', 'Rate list', 'قائمة الأسعار', 'Rate list', 'الأسعار', 'ratelist'], ['smart', 'smart.html', '✨', 'Smart Pricing', 'التسعير الذكي', 'Smart', 'الذكي', 'ratelist']];
const CORP_TABS = [['corpcost', 'corpcost.html', '💰', 'Cost rate', 'سعر التكلفة', 'Cost', 'التكلفة', 'cost'], ['corplist', 'corplist.html', '📋', 'Internal list', 'القائمة الداخلية', 'List', 'القائمة', 'see'], ['corpposts', 'corpposts.html', '🖼', 'Rate post & quotes', 'المنشور وعروض الأسعار', 'Post', 'المنشور', 'post'], ['corpdesk', 'corpdesk.html', '📊', 'Desk', 'المكتب', 'Desk', 'المكتب', 'see']];
const OV_TABS = [['dash', 'dash.html', '🏠', 'Dashboard', 'لوحة التحكم', 'Dashboard', 'اللوحة'], ['health', 'health.html', '🩺', 'System health', 'صحة النظام', 'Health', 'الصحة', 'admin'], ['syslog', 'syslog.html', '🛡', 'Security & activity', 'الحماية والنشاط', 'Security', 'الحماية', 'admin'], ['tools', 'tools.html', '🗑', 'Bin, problems & day report', 'السلة والمشاكل وتقرير اليوم', 'Bin & reports', 'السلة والتقارير', 'admin']];
const FIN_TABS = [['remit', 'remit.html', '💹', 'Daily results', 'النتائج اليومية', 'Daily', 'اليومي'], ['finpdf', 'finpdf.html', '📄', 'PDF to Excel', 'PDF إلى Excel', 'PDF', 'PDF'], ['recon', 'recon.html', '🔁', 'Reconciliation', 'المطابقة', 'Recon', 'المطابقة']];
const DESK_TAB = ['admindesk', 'admindesk.html', '🛡', 'Admin desk', 'لوحة الأدمن', 'Admin', 'الأدمن'];
const TSPACE_TABS = [['chat', 'chat.html', '💬', 'Team chat', 'محادثة الفريق', 'Chat', 'المحادثة', 'chat'], ['score', 'score.html', '🏆', 'Scorecard', 'بطاقة الأداء', 'Score', 'الأداء', 'score'], ['kb', 'kb.html', '📚', 'Handbook', 'دليل الموظفين', 'Handbook', 'الدليل', 'kb'], ['requests', 'requests.html', '🛠', 'Requests', 'طلبات الفروع', 'Requests', 'الطلبات', 'requests'], ['visits', 'visits.html', '📋', 'Branch visits', 'زيارات الفروع', 'Visits', 'الزيارات', 'visits'], ['ideas', 'ideas.html', '💡', 'Ideas box', 'صندوق الاقتراحات', 'Ideas', 'الاقتراحات', 'ideas'], ['openclose', 'openclose.html', '🔑', 'Open & close', 'فتح وقفل الفرع', 'Open/close', 'الفتح والقفل', 'openclose']];
function withTabs(html, on, me, staff) {
  const may = (x) => !x[7] || (me && (me.admin || (me.pages || []).includes(x[7])));
  const TT = staff === 'tspace' ? TSPACE_TABS.filter(may) : staff === 'ov' ? OV_TABS.filter((x) => !x[7] || (me && me.admin)) : staff === 'corp' ? CORP_TABS.filter((x) => me && (me.admin || (me.kxc && me.kxc[x[7]]))) : staff === 'cost' ? COST_TABS.filter(may) : staff === 'rl' ? RL_TABS.filter(may) : staff === 'comp' ? MKT_COMP_TABS.filter(may) : staff === 'mkt' ? MKT_TABS.filter(may) : staff === 'fin' ? (me && me.admin ? FIN_TABS : []) : staff === 'desk' ? (me && me.admin ? [...CCDESK_TABS, CCSET_TAB] : CCDESK_TABS) : staff === 'perf' ? CCPERF_TABS : staff ? STAFF_TABS.filter((x) => x[0] !== 'bonus' || (me && me.admin)) : me && me.admin ? [...TEAM_TABS, DESK_TAB] : TEAM_TABS;
  const cfg = !staff && me && me.edit ? `<span class="sep"></span><a href="schedule.html?cfg=1" class="cfg" data-cfg data-ar="ساعات الفروع" data-sa="الساعات"><i>🏪</i><span class="ln">Branch hours</span><span class="sh">Hours</span></a>` : '';
  const nav = `<nav class="kx-tabs" style="--n:${TT.length + (cfg ? 1 : 0)}">${TT.map(([id, href, ic, en, ar, se, sa]) => `<a href="${href}"${id === on ? ' class="on" aria-current="page"' : ''} data-ar="${ar}" data-sa="${sa}"><i>${ic}</i><span class="ln">${en}</span><span class="sh">${se}</span></a>`).join('')}${cfg}</nav>`
    + `<script>(()=>{if((localStorage.getItem('msr-lang')||'')==='ar')document.querySelectorAll('.kx-tabs a').forEach((a)=>{a.querySelector('.ln').textContent=a.dataset.ar;a.querySelector('.sh').textContent=a.dataset.sa;});`
    + `const c=document.querySelector('.kx-tabs [data-cfg]');if(c)c.addEventListener('click',(e)=>{const b=document.getElementById('bCfg');if(b&&!b.hidden){e.preventDefault();b.click();}});})();</script>`;
  const mt = html.match(/<main\b[^>]*>/g); if (!mt || mt.length !== 1 || TT.length < 2) return html;
  return html.replace('</head>', TABS_CSS + '</head>').replace(mt[0], mt[0] + nav);
}

async function pass(req, url) {
  const up = new URL(url.pathname + url.search, UP_ORIGIN);
  const h = new Headers(req.headers);
  h.set('X-Forwarded-Host', url.host);
  const ip = req.headers.get('CF-Connecting-IP');
  if (ip) { h.set('X-Forwarded-For', ip); h.set('X-Real-IP', ip); }
  const r = await fetch(up, { method: req.method, headers: h, body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body, redirect: 'manual' });
  const rh = new Headers(r.headers);
  const loc = rh.get('Location');
  if (loc && loc.includes(UPSTREAM)) rh.set('Location', loc.split(UP_ORIGIN).join('https://' + url.host));
  const cookies = r.headers.getSetCookie ? r.headers.getSetCookie() : [];
  if (cookies.length) { rh.delete('Set-Cookie'); for (const c of cookies) rh.append('Set-Cookie', c.replace(/;\s*Domain=[^;]*/i, '')); }
  return { r, rh };
}

async function whoAmI(req) {
  const r = await fetch(UP_ORIGIN + '/api/me', { headers: { Cookie: req.headers.get('Cookie') || '', Accept: 'application/json' } });
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  if (!j || !j.me) return null;
  const perms = j.me.perms || [], admin = j.me.role === 'admin';
  return { ok: admin || perms.includes('hr'), edit: admin || perms.includes('hr.edit'), admin, perms, pages: Array.isArray(j.me.pages) ? j.me.pages : [], co: String(j.co || '1001'), u: j.me.u, name: j.me.name || j.me.u, role: String(j.me.role || '') };
}

// ⚡ same bytes as last time → "304 Not Modified" (the browser reuses its copy; still checked on every open, so changes show at once)
async function withEtag(req, body, headers) {
  const buf = new TextEncoder().encode(body);
  const h = new Uint8Array(await crypto.subtle.digest('SHA-1', buf)), tag = 'W/"kx' + [...h.slice(0, 10)].map((b) => b.toString(16).padStart(2, '0')).join('') + '"';
  const H = new Headers(headers); H.delete('Content-Length'); H.delete('Content-Encoding'); H.set('ETag', tag); H.set('Cache-Control', 'no-cache');
  if ((req.headers.get('If-None-Match') || '').split(',').map((s) => s.trim().replace(/^W\//, '')).includes(tag.replace(/^W\//, ''))) return new Response(null, { status: 304, headers: H });
  return new Response(buf, { status: 200, headers: H });
}
const PAGE_H = { 'Content-Type': 'text/html; charset=utf-8', 'X-Frame-Options': 'SAMEORIGIN', 'Referrer-Policy': 'same-origin' };
// 📅 DD/MM/YY date boxes on every add-on page (the same code as the Finance page, taken from it)
const DDMM_JS = (() => { const a = REMIT_PAGE.indexOf('  // 📅 every date box is DD/MM/YY'), b = a > 0 ? REMIT_PAGE.indexOf('\n  })();', a) : -1; return b > a ? REMIT_PAGE.slice(a, b + 8) : ''; })();
const ddmm = (html) => (DDMM_JS && typeof html === 'string' && html.includes('type="date"') && !html.includes('every date box is DD/MM/YY') && !html.includes('::-webkit-datetime-edit{opacity:0}') ? atEnd(html, `<script>${DDMM_JS.replace(/<\/script/gi, '<\\/script')}</script>`) : html);
const htmlPage = (req, html) => withEtag(req, ddmm(html), PAGE_H);
const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' } });

async function staffData(env, co) {
  const today = kwDay();
  const [emps, br, lv] = await Promise.all([
    env.DB.prepare(`SELECT e.id, e.code, e.name, e.br, e.job, e.phone, e.act, e.ord, e.wo, e.hrs, p.v prof FROM stf_emp e LEFT JOIN stf_prof p ON p.co=e.co AND p.e=e.id WHERE e.co=? ORDER BY e.ord, e.name`).bind(co).all(),
    env.DB.prepare(`SELECT v FROM kv WHERE k=?`).bind(`co:${co}:branches`).first(),
    env.DB.prepare(`SELECT id, e, k, d1, d2, days, n FROM hr_leave WHERE co=? AND st='ok' AND d2 >= ? ORDER BY d1`).bind(co, today).all(),
  ]);
  const cur = {}, next = {};
  for (const l of lv.results) { if (l.d1 <= today) { if (!cur[l.e]) cur[l.e] = l; } else if (!next[l.e]) next[l.e] = l; }
  let branches = [];
  try { branches = JSON.parse(br?.v || '[]').filter((b) => b && b.id).map((b) => ({ id: b.id, name: b.name })); } catch (e) {}
  // 🧮 the current balance: what the branch manager entered + what the schedule added since (same as the staff report)
  let RB = {}; try { RB = await runBal(env, co, emps.results.filter((e) => e.act), today); } catch (x) {}
  const all = emps.results.map((e) => {
    let p = {}; try { p = JSON.parse(e.prof || '{}') || {}; } catch (x) {}
    return { id: e.id, code: e.code || '', name: e.name || '', br: e.br || '', job: e.job || '', phone: e.phone || '', act: e.act ? 1 : 0, nat: String(p.nat || '').toUpperCase(), gender: p.gender || '', docs: { civilExp: isDay(p.civilExp) ? p.civilExp : '', resExp: isDay(p.resExp) ? p.resExp : '', passportExp: isDay(p.passportExp) ? p.passportExp : '', contractExp: isDay(p.contractExp) ? p.contractExp : '' },
      leave: cur[e.id] || (isDay(p.away) ? { id: 'away', away: 1, k: 'annual', d1: p.away, d2: '' } : null), nextLeave: next[e.id] || null, wo: RB[e.id] ? RB[e.id].wo : +e.wo || 0, hrs: RB[e.id] ? RB[e.id].hrs : +e.hrs || 0, mo: RB[e.id] && RB[e.id].mo != null ? RB[e.id].mo : null };
  });
  return { today, branches, items: all.filter((e) => e.act), inactive: all.filter((e) => !e.act) };
}

// Kuwait date (UTC+3) as YYYY-MM-DD, the way hr_leave keeps its days
const kwDay = (ms = Date.now()) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
const isDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z'));
const dayCount = (a, b) => Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5) + 1;
const LEAVE_K = ['annual', 'sick', 'emergency', 'unpaid', 'mat'];
const str = (v, n) => String(v ?? '').replace(/[\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);
const rid = () => [...crypto.getRandomValues(new Uint8Array(7))].map((b) => b.toString(16).padStart(2, '0')).join('');

// ✏️ edit one employee (name, ID, job, nationality, gender, branch) and 🔁 transfer (branch only); a branch change is written to stf_hist
async function saveEmp(env, me, b, onlyBranch) {
  const id = str(b.id, 20);
  const emp = await env.DB.prepare('SELECT id, code, name, br, job, phone FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, id).first();
  if (!emp) return json({ error: 'Employee not found' }, 404);
  const brRow = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`co:${me.co}:branches`).first();
  let branches = []; try { branches = JSON.parse(brRow?.v || '[]'); } catch (e) {}
  const br = str(b.br, 20);
  if (!branches.some((x) => x && x.id === br)) return json({ error: 'Choose a branch' }, 400);
  const now = Date.now(), st = [];
  let next = { name: emp.name, code: emp.code, job: emp.job, phone: emp.phone };
  if (!onlyBranch) {
    next = { name: str(b.name, 80), code: str(b.code, 20).replace(/[^\w-]/g, ''), job: str(b.job, 40), phone: str(b.phone, 30).replace(/[^\d+]/g, '') };
    if (!next.name) return json({ error: 'Name is required' }, 400);
    if (next.code) {
      const dup = await env.DB.prepare('SELECT name FROM stf_emp WHERE co=? AND code=? AND id<>? AND act=1').bind(me.co, next.code, id).first();
      if (dup) return json({ error: `ID ${next.code} is already used by ${dup.name}` }, 409);
    }
    const nat = str(b.nat, 40).toUpperCase(), gender = b.gender === 'Male' || b.gender === 'Female' ? b.gender : '';
    // 🪪 document end dates (YYYY-MM-DD, or empty to clear); only those sent are changed
    const DK = ['civilExp', 'resExp', 'passportExp', 'contractExp'].filter((k) => k in b), dv = DK.map((k) => (isDay(String(b[k] || '')) ? String(b[k]) : ''));
    if (DK.some((k) => b[k] && !isDay(String(b[k])))) return json({ error: 'Check the document dates (DD/MM/YY)' }, 400);
    st.push(env.DB.prepare(`INSERT INTO stf_prof (co, e, v, "by", at) VALUES (?, ?, json_object('nat', ?, 'gender', ?), ?, ?)
      ON CONFLICT (co, e) DO UPDATE SET v = json_set(CASE WHEN json_valid(stf_prof.v) THEN stf_prof.v ELSE '{}' END, '$.nat', json_extract(excluded.v, '$.nat'), '$.gender', json_extract(excluded.v, '$.gender')), "by" = excluded."by", at = excluded.at`)
      .bind(me.co, id, nat, gender, me.name, now));
    if (DK.length) st.push(env.DB.prepare(`UPDATE stf_prof SET v = json_set(CASE WHEN json_valid(v) THEN v ELSE '{}' END, ${DK.map((k) => `'$.${k}', ?`).join(', ')}) WHERE co=? AND e=?`).bind(...dv, me.co, id));
  }
  const moved = br !== emp.br, histId = rid(), info = moved ? await moveInfo(env, me.co, id).catch(() => null) : null;
  st.push(env.DB.prepare(`UPDATE stf_emp SET name=?, code=?, job=?, phone=?, br=?, ord=CASE WHEN ? THEN coalesce((SELECT MAX(ord) + 1 FROM stf_emp WHERE co=? AND br=?), 0) ELSE ord END, at=? WHERE co=? AND id=?`)
    .bind(next.name, next.code, next.job, next.phone, br, moved ? 1 : 0, me.co, br, now, me.co, id));
  if (moved) st.push(env.DB.prepare('INSERT INTO stf_hist (co, id, e, at, k, a, b, "by") VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(me.co, histId, id, now, 'transfer', emp.br || '', br, me.name));
  await env.DB.batch(st);
  { const ch = [['name', 'Name'], ['code', 'ID'], ['job', 'Job'], ['phone', 'Phone']].filter(([k]) => String(emp[k] || '') !== String(next[k] || '')).map(([k, l]) => `${l}: ${emp[k] || '—'} → ${next[k] || '—'}`);
    if (ch.length) await audit(env, me.co, me.name, 'staff', id, `${emp.name}: ${ch.join(' · ')}`); }
  if (moved) await moveDone(env, me.co, id, emp.br || '', br, histId, info, str(b.note, 120)).catch(() => {});
  return json({ ok: true, moved });
}

async function branchesOf(env, co) {
  const r = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(`co:${co}:branches`).first();
  try { return JSON.parse(r?.v || '[]').filter((x) => x && x.id); } catch (e) { return []; }
}
async function codeFree(env, co, code, id) {
  if (!code) return null;
  const dup = await env.DB.prepare('SELECT name FROM stf_emp WHERE co=? AND code=? AND id<>? AND act=1').bind(co, code, id || '').first();
  return dup ? `ID ${code} is already used by ${dup.name}` : null;
}
// ➕ new employee in a branch (same shape ms-rate uses: 10-hex id, a "join" line in stf_hist)
async function addEmp(env, me, b) {
  const br = str(b.br, 20), name = str(b.name, 80), code = str(b.code, 20).replace(/[^\w-]/g, '');
  if (!name) return json({ error: 'Name is required' }, 400);
  if (!(await branchesOf(env, me.co)).some((x) => x.id === br)) return json({ error: 'Choose a branch' }, 400);
  const dup = await codeFree(env, me.co, code); if (dup) return json({ error: dup }, 409);
  const id = rid().slice(0, 10), now = Date.now();
  const nat = str(b.nat, 40).toUpperCase(), gender = b.gender === 'Male' || b.gender === 'Female' ? b.gender : '';
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO stf_emp (co, id, code, name, br, job, phone, act, ord, at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, coalesce((SELECT MAX(ord) + 1 FROM stf_emp WHERE co=? AND br=?), 0), ?)`)
      .bind(me.co, id, code, name, br, str(b.job, 40), str(b.phone, 30).replace(/[^\d+]/g, ''), me.co, br, now),
    env.DB.prepare(`INSERT INTO stf_prof (co, e, v, "by", at) VALUES (?, ?, json_object('nat', ?, 'gender', ?), ?, ?)`).bind(me.co, id, nat, gender, me.name, now),
    env.DB.prepare('INSERT INTO stf_hist (co, id, e, at, k, a, b, "by") VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(me.co, rid(), id, now, 'join', '', br, me.name),
  ]);
  return json({ ok: true, id });
}
// ⛔ stop (leaves the branch, kept with all history) / ✅ back to work in a branch
async function setStatus(env, me, b) {
  const id = str(b.id, 20), act = b.act ? 1 : 0, now = Date.now();
  const emp = await env.DB.prepare('SELECT id, br, act, code FROM stf_emp WHERE co=? AND id=?').bind(me.co, id).first();
  if (!emp) return json({ error: 'Employee not found' }, 404);
  if (act) {
    const br = str(b.br, 20);
    if (!(await branchesOf(env, me.co)).some((x) => x.id === br)) return json({ error: 'Choose a branch' }, 400);
    const dup = await codeFree(env, me.co, emp.code, id); if (dup) return json({ error: dup }, 409);
    await env.DB.batch([
      env.DB.prepare('UPDATE stf_emp SET act=1, br=?, ord=coalesce((SELECT MAX(ord) + 1 FROM stf_emp WHERE co=? AND br=?), 0), at=? WHERE co=? AND id=?').bind(br, me.co, br, now, me.co, id),
      env.DB.prepare('INSERT INTO stf_hist (co, id, e, at, k, a, b, "by") VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(me.co, rid(), id, now, 'join', '', br, me.name),
    ]);
  } else {
    if (!emp.act) return json({ ok: true });
    await env.DB.batch([
      env.DB.prepare('UPDATE stf_emp SET act=0, br=NULL, at=? WHERE co=? AND id=?').bind(now, me.co, id),
      env.DB.prepare('INSERT INTO stf_hist (co, id, e, at, k, a, b, "by") VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(me.co, rid(), id, now, 'leave', emp.br || '', '', me.name),
    ]);
  }
  return json({ ok: true });
}
// 🌴 one press: on leave now / back now (kept on the employee's profile, no dates needed)
async function setAway(env, me, b) {
  const id = str(b.id, 20), on = !!b.on, now = Date.now(), today = kwDay();
  const since = isDay(b.d1) && b.d1 <= today && b.d1 >= '2020-01-01' ? b.d1 : today;
  const emp = await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, id).first();
  if (!emp) return json({ error: 'Employee not found' }, 404);
  if (on) await env.DB.prepare(`INSERT INTO stf_prof (co, e, v, "by", at) VALUES (?, ?, json_object('away', ?), ?, ?)
      ON CONFLICT (co, e) DO UPDATE SET v = json_set(CASE WHEN json_valid(stf_prof.v) THEN stf_prof.v ELSE '{}' END, '$.away', ?), "by" = excluded."by", at = excluded.at`).bind(me.co, id, since, me.name, now, since).run();
  else await env.DB.prepare(`UPDATE stf_prof SET v = json_remove(v, '$.away'), "by" = ?, at = ? WHERE co=? AND e=? AND json_valid(v)`).bind(me.name, now, me.co, id).run();
  return json({ ok: true });
}
// 🌴 leave: written to hr_leave as an approved leave (it shows in HR too); ending it early shortens it, or cancels one not started yet
async function addLeave(env, me, b) {
  const id = str(b.id, 20), k = LEAVE_K.includes(b.k) ? b.k : 'annual', d1 = str(b.d1, 10), d2 = str(b.d2, 10);
  if (!isDay(d1) || !isDay(d2) || d2 < d1) return json({ error: 'Check the dates' }, 400);
  if (dayCount(d1, d2) > 366) return json({ error: 'Leave is too long' }, 400);
  const emp = await env.DB.prepare('SELECT id FROM stf_emp WHERE co=? AND id=? AND act=1').bind(me.co, id).first();
  if (!emp) return json({ error: 'Employee not found' }, 404);
  const clash = await env.DB.prepare(`SELECT d1, d2 FROM hr_leave WHERE co=? AND e=? AND st='ok' AND d1 <= ? AND d2 >= ?`).bind(me.co, id, d2, d1).first();
  if (clash) return json({ error: `Already on leave ${clash.d1} → ${clash.d2}` }, 409);
  const now = Date.now();
  await env.DB.prepare(`INSERT INTO hr_leave (co, id, e, k, d1, d2, days, st, n, src, "by", at, dby, dat, dn) VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, 'hr', ?, ?, ?, ?, '')`)
    .bind(me.co, rid() + rid().slice(0, 2), id, k, d1, d2, dayCount(d1, d2), str(b.n, 200), me.name, now, me.name, now).run();
  return json({ ok: true });
}
async function endLeave(env, me, b) {
  const lid = str(b.lid, 24), today = kwDay();
  const l = await env.DB.prepare(`SELECT id, d1, d2 FROM hr_leave WHERE co=? AND id=? AND st='ok'`).bind(me.co, lid).first();
  if (!l) return json({ error: 'Leave not found' }, 404);
  const now = Date.now();
  if (l.d1 >= today) await env.DB.prepare(`UPDATE hr_leave SET st='no', dby=?, dat=?, dn=? WHERE co=? AND id=?`).bind(me.name, now, 'Cancelled from Staff list', me.co, lid).run();
  else {
    const y = kwDay(Date.parse(today + 'T00:00:00Z') - 864e5 - 3 * 3600e3 + 12 * 3600e3);
    await env.DB.prepare(`UPDATE hr_leave SET d2=?, days=?, dby=?, dat=?, dn=? WHERE co=? AND id=?`).bind(y, dayCount(l.d1, y), me.name, now, 'Back early (Staff list)', me.co, lid).run();
  }
  return json({ ok: true });
}
// ⇅ order of the staff inside one branch (the order the schedule shows them)
async function setOrder(env, me, b) {
  const br = str(b.br, 20), ids = Array.isArray(b.ids) ? b.ids.map((x) => str(x, 20)).slice(0, 200) : [];
  if (!ids.length) return json({ error: 'Nothing to order' }, 400);
  const now = Date.now();
  await env.DB.batch(ids.map((id, i) => env.DB.prepare('UPDATE stf_emp SET ord=?, at=? WHERE co=? AND id=? AND br=? AND act=1').bind(i, now, me.co, id, br)));
  return json({ ok: true });
}

const MAIN = {
  async fetch(req, env, ctx) {
    if (env.UPSTREAM) { UP_ORIGIN = env.UPSTREAM.includes('://') ? env.UPSTREAM : 'https://' + env.UPSTREAM; UPSTREAM = new URL(UP_ORIGIN).host; }
    const url = new URL(req.url);
    const path = url.pathname.toLowerCase();
    try {
      if (path === '/staffinfo' || path === '/staffinfo.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=staffinfo.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(PAGE, 'staffinfo', me, true));
      }
      // 📋 Rate list: Active / Inactive per currency
      if (path === '/api/x/rl-off') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); return await rlOffApi(req, env, me); }
      // 🏢 Al Muzaini rates from the office computer in Kuwait
      if (path === '/api/x/feed/muzaini') {
        if (req.method === 'POST') { if (req.headers.get('X-Feed-Key')) return await feedIn(req, env, null); const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); return await feedIn(req, env, me); }
        const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!me.admin) return json({ error: 'Admins only' }, 403);
        return await feedStatus(env);
      }
      if (path === '/api/x/feed/muzaini-need' || path === '/api/x/feed/muzaini-log') {
        const me = await whoAmI(req); if (!me) return json({ need: false }, 401);
        return path.endsWith('need') ? await feedNeed(env) : await feedLog(req, env, me);
      }
      if (path === '/api/x/feed/muzaini-setup') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=' + encodeURIComponent('api/x/feed/muzaini-setup'), 302);
        if (!me.admin) return json({ error: 'Admins only' }, 403);
        return await feedSetup(env, url.origin);
      }
      if (path === '/api/x/staffinfo') {
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok) return json({ error: 'No permission' }, 403);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return json({ ...(await staffData(env, me.co)), canEdit: me.edit, canStop: !!me.admin });
      }
      // ⚡ the free Chrome add-on (Tampermonkey) that presses Send in WhatsApp Web for "Send to all"
      if (path === '/kx-corp-pic.js') return new Response(CORP_PIC_JS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
      if (path === '/wa-auto.user.js') return new Response(WA_AUTO, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-store' } });
      // 📅 daily schedule: the screen inside the system, its API, and the one link for the branches
      if (path === '/leaveplan' || path === '/leaveplan.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=leaveplan.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(LP_PAGE, 'leaveplan', me, true));
      }
      // 🌐 site-wide pages (23 Dec): Rate history (Market), Customer care performance (Customers), System health (admin)
      const sitePg = /^\/(ratehist|ccperf|ccteam|calls|callboard|ccfollow|ccdesk|health|syslog|tools)(\.html)?$/.exec(path);
      if (sitePg) {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=' + sitePg[1] + '.html', 302);
        const may = sitePg[1] === 'health' || sitePg[1] === 'syslog' || sitePg[1] === 'tools' ? me.admin : sitePg[1] === 'calls' || sitePg[1] === 'callboard' ? canCalls(me) : sitePg[1] === 'ccfollow' ? canCcx(me) : sitePg[1] === 'ccdesk' ? canDesk(me) : sitePg[1] === 'ccperf' || sitePg[1] === 'ccteam' ? me.admin || me.perms.includes('customers.dash') : me.admin || me.pages.includes('competitors');
        if (!may) return Response.redirect(url.origin + '/', 302);
        const pg0 = sitePg[1] === 'ratehist' ? RATES_PAGE : sitePg[1] === 'ccperf' ? CC_PAGE : sitePg[1] === 'ccteam' ? CCTEAM_PAGE : sitePg[1] === 'calls' ? CALLS_PAGE : sitePg[1] === 'callboard' ? CALLBOARD_PAGE : sitePg[1] === 'ccfollow' ? CCFOLLOW_PAGE : sitePg[1] === 'ccdesk' ? CCDESK_PAGE : sitePg[1] === 'syslog' ? SYSLOG_PAGE : sitePg[1] === 'tools' ? TOOLS_PAGE : HEALTH_PAGE;
        const set = sitePg[1] === 'health' || sitePg[1] === 'syslog' || sitePg[1] === 'tools' ? 'ov' : /^(ccdesk|ccfollow|calls|callboard)$/.test(sitePg[1]) ? 'desk' : /^(ccperf|ccteam)$/.test(sitePg[1]) ? 'perf' : sitePg[1] === 'ratehist' ? 'comp' : '';
        return await htmlPage(req, set ? withTabs(pg0, sitePg[1] === 'callboard' ? 'calls' : sitePg[1], me, set) : pg0);
      }
      // 🏢 Corporate pages and their API
      const corpPg = /^\/(corpcost|corplist|corpposts|corpdesk)(\.html)?$/.exec(path);
      if (corpPg) {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=' + corpPg[1] + '.html', 302);
        if (env.DB) me.kxc = await corpRights(env, me);
        if (!(corpPg[1] === 'corpcost' ? corpCost(me) : corpPg[1] === 'corpposts' ? corpPost(me) : corpSee(me))) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(corpPg[1] === 'corpcost' ? CORP_COST : corpPg[1] === 'corplist' ? CORP_LIST : corpPg[1] === 'corpdesk' ? CORP_DESK : CORP_POSTS, corpPg[1], me, 'corp'));
      }
      // 🏢 Corporate Registration (staff) and the customer's own link (/c/<token>, no sign-in)
      // 📦 the two libraries the Corporate full file (PDF) is made with, served from here (MIT licensed)
      if (path === '/kx-lib/pdf-lib.js' || path === '/kx-lib/html2canvas.js') return new Response(path.endsWith('pdf-lib.js') ? LIB_PDF : LIB_H2C, { headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800', 'X-Content-Type-Options': 'nosniff' } });
      if (path === '/corpreg' || path === '/corpreg.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=corpreg.html', 302);
        const c = env.DB ? await corpRights(env, me) : {}; if (!c.reg && !c.auth) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, CORP_REG);
      }
      if (path === '/api/x/corpreg') {
        const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return await corpRegApi(req, env, me, url);
      }
      // 🌱 ratings, team chat, scorecard, handbook, van visits (admin + the staff the admin picks)
      if (path.startsWith('/ocrlib/') && req.method === 'GET') { const me = await whoAmI(req); if (!me) return new Response('Sign in again', { status: 401 }); return await ocrFile(env, path.slice(8)); }
      if ((path === '/pdfjs/pdf.min.js' || path === '/pdfjs/pdf.worker.min.js') && req.method === 'GET') return new Response(path.endsWith('worker.min.js') ? PDFJSW : PDFJS, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=604800' } });   // pdf.js 3.11.174 (Mozilla, Apache-2.0) for Finance › PDF to Excel
      if (path === '/qrlib.js' && req.method === 'GET') return new Response(QRLIB, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' } });
      { if (path === '/b/sw.js') return new Response(BP_SW, { headers: { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' } });
      const gp = path.match(/^\/(r|van|t|qs|k|b)\/([a-z2-9]{16})$/); if (gp && req.method === 'GET') return new Response(GROWPUB_PAGE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'", 'Referrer-Policy': 'no-referrer' } }); }
      { const ga = path.match(/^\/api\/x\/gpub\/(rate|van|qt|qs|qk|bp)\/([a-z2-9]{16})$/); if (ga && env.DB) { if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); } return await growPublic(req, env, ga[1], ga[2], noteAdmins, (e2, co) => pushAdmins(env, co, 'high')); } }
      { const gpg = path.match(/^\/(ratings|chat|score|kb|van|queue|requests|visits|ideas|openclose)(\.html)?$/); if (gpg && req.method === 'GET') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=' + gpg[1] + '.html', 302);
        if (!env.DB) return Response.redirect(url.origin + '/', 302); const gme = { role: me.admin ? 'admin' : me.role, u: me.u }, gall = []; for (const x of ['ratings', 'chat', 'score', 'kb', 'van', 'queue', 'requests', 'visits', 'ideas', 'openclose']) if (await growHas(env, me.co, gme, x)) gall.push(x);
        if (!gall.includes(gpg[1])) { const TSP = ['chat', 'score', 'kb', 'requests', 'visits', 'ideas', 'openclose'], alt = TSP.includes(gpg[1]) && TSP.find((x) => gall.includes(x)); return Response.redirect(url.origin + '/' + (alt ? alt + '.html' : ''), 302); }
        return await htmlPage(req, ['chat', 'score', 'kb', 'requests', 'visits', 'ideas', 'openclose'].includes(gpg[1]) ? withTabs(GROW_PAGE, gpg[1], { ...me, pages: [...(me.pages || []), ...gall] }, 'tspace') : GROW_PAGE); } }
      // 🇰🇼 Markets › Kuwait: interbank rate of every currency against the dinar (same people who see the World page)
      if (/^\/kuwait(\.html)?$/.test(path) && req.method === 'GET') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=kuwait.html', 302);
        if (!me.admin && !(me.pages || []).includes('competitors')) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(KUWAIT_PAGE, 'kuwait', me, 'mkt')); }
      if (path === '/api/x/kwmkt') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500);
        if (!me.admin && !(me.pages || []).includes('competitors')) return json({ error: 'Not allowed' }, 403);
        return await kwmktApi(req, env, me, () => fetch(UP_ORIGIN + '/api/world', { headers: { Cookie: req.headers.get('Cookie') || '', Accept: 'application/json' } })); }
      if (path === '/api/x/grow') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500);
        if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); }
        return await growApi(req, env, me, noteAdmins, (co) => pushAdmins(env, co, 'high')); }
      if (path === '/api/x/tools') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500);
        if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); }
        return await toolsApi(req, env, me, noteAdmins, (co) => pushAdmins(env, co, 'high')); }
      if (path.startsWith('/api/x/sys/')) { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500);
        me.kxc = await corpRights(env, me).catch(() => ({})); return await sysApi(req, env, me, url, me.admin || !!(me.kxc && me.kxc.see)); }
      // 💹 Finance › Remittance results (admins only)
      if (path === '/remit' || path === '/remit.html') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=remit.html', 302); if (!me.admin) return Response.redirect(url.origin + '/', 302); return await htmlPage(req, withTabs(REMIT_PAGE, 'remit', me, 'fin')); }
      if (path === '/finpdf' || path === '/finpdf.html') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=finpdf.html', 302); if (!me.admin) return Response.redirect(url.origin + '/', 302); return await htmlPage(req, withTabs(FINPDF_PAGE, 'finpdf', me, 'fin')); }
      if (path === '/bonus' || path === '/bonus.html') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=bonus.html', 302); if (!me.admin) return Response.redirect(url.origin + '/', 302); return await htmlPage(req, withTabs(BONUS_PAGE, 'bonus', me, true)); }
      if (path === '/api/x/bonus') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500); return await bonusApi(req, env, me); }
      if (path === '/recon' || path === '/recon.html') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=recon.html', 302); if (!me.admin) return Response.redirect(url.origin + '/', 302); return await htmlPage(req, withTabs(RECON_PAGE, 'recon', me, 'fin')); }
      if (path === '/api/x/recon') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500); return await reconApi(req, env, me, url); }
      if (path === '/api/x/finpdf') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500); return await finpdfApi(req, env, me, url); }
      if ((path === '/reports' || path === '/reports.html') && req.method === 'GET') { const me = await whoAmI(req).catch(() => null); if (me && me.admin) return await htmlPage(req, REMIT_PAGE); }   // 📄 Monthly report = the Remittance Summary by period (others keep the system page)
      if (path === '/social' || path === '/social.html') { const me = await whoAmI(req); if (!me) return Response.redirect(url.origin + '/?next=social.html', 302); if (!env.DB || !(await canSocial(env, me))) return Response.redirect(url.origin + '/', 302); return await htmlPage(req, SOCIAL_PAGE); }
      if (path === '/api/x/postcur') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500); if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); } return await postcurApi(req, env, me, url); }
      if (path === '/api/x/social') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500); if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); } return await socialApi(req, env, me, url, { note: noteAdmins, push: (co) => pushAdmins(env, co, 'high') }); }
      if (path === '/api/x/remit') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500); return await remitApi(req, env, me, url, { note: noteAdmins, push: (co) => pushAdmins(env, co, 'high') }); }
      if (path === '/api/x/corpdesk') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'No database' }, 500);
        me.kxc = await corpRights(env, me); return await corpDeskApi(req, env, me, url, (co) => pushAdmins(env, co)); }
      if (path === '/api/x/corp') {
        const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return await corpApi(req, env, me, url, (co) => pushAdmins(env, co, 'high'));
      }
      // 🟢 WhatsApp official (Meta): Meta posts customer messages here (signed); staff replies to WhatsApp chats go out from here
      const wh = url.pathname.match(/^\/api\/x\/wac\/hook\/(\d{1,10})$/);
      if (wh) return env.DB ? await wacHook(req, env, url, wh[1], ctx) : new Response('', { status: 500 });
      if (path === '/api/x/wac') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'Database not linked' }, 500); return await wacApi(req, env, me, url); }
      if ((path === '/api/inbox/send' || path === '/api/inbox/retry') && req.method === 'POST' && env.DB && await env.DB.prepare(`SELECT 1 FROM kv WHERE k LIKE 'x:wac:%' AND k NOT LIKE 'x:wac:%:%' AND v LIKE '%"on":true%' LIMIT 1`).first().catch(() => null)) {
        const me = await whoAmI(req), b = await req.clone().json().catch(() => null);
        if (me && b && await wacTakes(env, me.co, path, b)) return await wacSend(env, me, path, b, (req.headers.get('Accept-Language') || '').startsWith('ar') || /msr-lang=ar/.test(req.headers.get('Cookie') || ''));
      }
      if (path === '/api/x/cc2') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'Database not linked' }, 500); return await cc2Api(req, env, me, url); }
      if (path === '/api/x/ccx') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'Database not linked' }, 500); return await ccxApi(req, env, me, url); }
      if (path === '/api/x/calls') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'Database not linked' }, 500); return await callsApi(req, env, me, url); }
      if (path === '/api/x/ccteam') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'Database not linked' }, 500); return await ccTeamApi(req, env, me, url); }
      if (path === '/api/x/menubadge') { const me = await whoAmI(req); if (!me || !env.DB) return json({}, me ? 200 : 401);
        const gb = await growApi(new Request(url.origin + '/api/x/grow?v=badge'), env, me).then((r3) => r3.json()).catch(() => ({}));
        if (!me.admin) return json(gb);
        const k = `x:mb:${me.co}`, c = await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind(k).first().catch(() => null); let o = null; try { o = c && JSON.parse(c.v); } catch (e) {}
        if (!o || Date.now() - o.at > 5 * 60e3) { try { const r2 = await adminApi(env, req, new URL(url.origin + '/api/x/sched-admin/desk?v=overview'), me, 'desk'); const j = await r2.json(); const q1 = async (s) => { try { const x = await env.DB.prepare(s).bind(me.co).first(); return (x && x.n) || 0; } catch (e) { return 0; } };
          o = { at: Date.now(), team: (j.approvals && j.approvals.n) || 0, staff: j.docsN || 0, hr: (j.approvals && j.approvals.hr) || 0, desk: (await q1("SELECT COUNT(*) n FROM cc_case WHERE co=? AND st<>'done'")) + (await q1("SELECT COUNT(*) n FROM cc_calls WHERE co=? AND st='new' AND IFNULL(test,0)=0")), corp: await corpBadge(env, me.co), health: await healthApi(req, env, me).then((x) => x.json()).then((h) => (Array.isArray(h.list) ? h.list.filter((x) => x.st === 'bad' || x.st === 'warn' || x.ok === false).length : 0)).catch(() => 0) }; await env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v').bind(k, JSON.stringify(o)).run(); } catch (e) { o = o || { team: 0, staff: 0, hr: 0 }; } }
        return json({ team: o.team, staff: o.staff, hr: o.hr, desk: o.desk || 0, corp: o.corp || 0, health: o.health || 0, ...gb }); }
      if (path === '/api/x/today' || path === '/api/x/backup') { const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401); if (!env.DB) return json({ error: 'Database not linked' }, 500); return path === '/api/x/today' ? await todayApi(req, env, me) : await backupApi(req, env, me); }
      if (path === '/api/x/rates' || path === '/api/x/cc' || path === '/api/x/health') {
        const me = await whoAmI(req); if (!me) return json({ error: 'Sign in again' }, 401);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        if (req.method === 'POST' && path === '/api/x/health') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); }
        return path === '/api/x/rates' ? await ratesApi(req, env, me, url) : path === '/api/x/cc' ? await ccApi(req, env, me, url) : await healthApi(req, env, me);
      }
      if (path === '/admindesk' || path === '/admindesk.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=admindesk.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(DESK_PAGE, 'admindesk', me));
      }
      if (path === '/staffreport' || path === '/staffreport.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=staffreport.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(REPORT_PAGE, 'staffreport', me));
      }
      if (path === '/team' || path === '/team.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=team.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(TEAM_PAGE, 'team', me));
      }
      if (path === '/schedview' || path === '/schedview.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=schedview.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(VIEW_PAGE, 'schedview', me));
      }
      if (path === '/schedule' || path === '/schedule.html') {
        const me = await whoAmI(req);
        if (!me) return Response.redirect(url.origin + '/?next=schedule.html', 302);
        if (!me.ok) return Response.redirect(url.origin + '/', 302);
        return await htmlPage(req, withTabs(SCHED_PAGE, 'schedule', me));
      }
      const sa = path.match(/^\/api\/x\/sched-admin(?:\/(save|link|pin|plink|unbind|week|card|range|report|wod|brcfg|log|holidays|lend|elinks|otok|bal|balopen|adj|team|lp|conv|close|req|trend|ann|att|docs|estat|phones|desk|draftwk))?$/);
      if (sa) {
        if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); }
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok) return json({ error: 'No permission' }, 403);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return await adminApi(env, req, url, me, sa[1] || '');
      }
      // 📞 the phone system's notice for each call (no sign-in; a secret key in the address)
      const ch = url.pathname.match(/^\/api\/x\/calls\/hook\/(\d{1,8})\/([A-Za-z0-9]{28})$/);
      if (ch) return env.DB ? await callsHook(req, env, url, ch[1], ch[2], (co) => pushAdmins(env, co, 'high')) : json({ error: 'Database not linked' }, 500);
      const cg = url.pathname.match(/^\/c\/([A-Za-z0-9]{24})\/?$/), cga = url.pathname.match(/^\/api\/x\/creg\/([A-Za-z0-9]{24})$/);
      if (cg) return new Response(env.DB ? await cregPage(env, cg[1], CORP_REG, url.origin) : CORP_REG, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } });
      // 📣 Social: the uploaded file, public so Facebook / Instagram can fetch it (random name, gone two days after publishing)
      if ((url.pathname === '/bio' || url.pathname === '/bio/rates.jpg') && req.method === 'GET' && env.DB) return await socialBio(env, url);
      { const sm = url.pathname.match(/^\/sm\/([a-z2-9]{24})\.(jpg|mp4|mov)$/); if (sm && req.method === 'GET') return await socialMedia(env, sm[1]); }
      // 🔗 a company's own rate page (/q/<token>, no sign-in): today's rates at its price, ask for a quote, answer a quote
      const crg = url.pathname.match(/^\/cr\/([A-Za-z0-9]{16,40})\/?$/);
      if (crg && env.DB) { let br = null; try { const r0 = JSON.parse((await env.DB.prepare('SELECT v FROM kv WHERE k=?').bind('x:corp:rt:' + crg[1]).first() || {}).v || 'null'); if (r0) br = await brandOf(env, r0.co); } catch (e) {}
        return new Response(await corpRatePage(env, crg[1], br), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' } }); }
      if (path === '/api/corprating' && req.method === 'POST' && env.DB) return await corpRateApi(req, env);
      const qg = url.pathname.match(/^\/q\/([A-Za-z0-9]{24})\/?$/), qga = url.pathname.match(/^\/api\/x\/crate\/([A-Za-z0-9]{24})$/);
      if (qg) return new Response(env.DB ? await corpPubPage(env, qg[1], CORP_RATE, url.origin, brandOf) : CORP_RATE, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } });
      if (qga) return env.DB ? await corpPubApi(req, env, url, qga[1], (co) => pushAdmins(env, co, 'high')) : json({ error: 'Database not linked' }, 500);
      const cgl = url.pathname.match(/^\/api\/x\/creg-logo\/([A-Za-z0-9]{24})$/); if (cgl) return env.DB ? await cregLogo(env, cgl[1]) : new Response('', { status: 404 });
      if (cga) return env.DB ? await cregApi(req, env, url, cga[1]) : json({ error: 'Database not linked' }, 500);
      const sl = url.pathname.match(/^\/(?:sched|s)\/([A-Za-z0-9]{18}|[A-Za-z0-9]{20})\/?$/);
      const lg = url.pathname.match(/^\/api\/x\/sched-logo\/([A-Za-z0-9]{18}|[A-Za-z0-9]{20})$/);
      const cd = url.pathname.match(/^\/api\/x\/sched-card\/([A-Za-z0-9]{20})$/);
      if (cd) return env.DB ? await linkCard(env, cd[1]) : new Response('', { status: 404 });
      if (lg) return env.DB ? await linkLogo(env, lg[1]) : new Response('', { status: 404 });
      if (sl) return new Response(env.DB ? await linkPage(env, sl[1], ddmm(LINK_PAGE), url.origin) : ddmm(LINK_PAGE), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } });
      const sp = url.pathname.match(/^\/api\/x\/sched\/([A-Za-z0-9]{18})$/);
      if (sp) {
        if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); }
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return await publicApi(env, req, url, sp[1]);
      }
      const pb = url.pathname.match(/^\/api\/x\/sched-brand\/([A-Za-z0-9]{18}|[A-Za-z0-9]{20})$/);
      if (pb) { if (!env.DB) return json({}, 500); return await linkBrand(env, pb[1]); }
      // 👤 an employee's own schedule (read-only)
      const mp = url.pathname.match(/^\/me\/([A-Za-z0-9]{22})\/?$/);
      { const mb = url.pathname.match(/^\/me\/([A-Za-z0-9]{22})\/branch\/?$/); if (mb) return new Response(ddmm(LINK_PAGE), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } }); }
      { const mba = url.pathname.match(/^\/api\/x\/sched-mb\/([A-Za-z0-9]{22})$/);
        if (mba) { if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); } if (!env.DB) return json({ error: 'Database not linked' }, 500); return await meBranchApi(env, req, url, mba[1]); } }
      if (url.pathname === '/me-card.jpg') { const b = atob(ME_CARD), u8 = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) u8[i] = b.charCodeAt(i); return new Response(u8, { headers: { 'Content-Type': 'image/jpeg', 'Cache-Control': 'public, max-age=86400' } }); }
      if (mp) { const bn = env.DB ? await meBranch(env, mp[1]) : '', eh = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
        return new Response(MY_PAGE.replace('<title>My schedule</title>', `<title>My schedule</title>
<meta property="og:type" content="website"><meta property="og:title" content="👉 Open your schedule${bn ? ' · ' + eh(bn) + ' branch' : ''}"><meta property="og:description" content="Shifts, extra hours, off days and approved leave">
<meta property="og:image" content="${url.origin}/me-card.jpg?v=1"><meta property="og:image:width" content="1200"><meta property="og:image:height" content="630"><meta name="twitter:card" content="summary_large_image">`), { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' } }); }
      const ma = url.pathname.match(/^\/api\/x\/sched-me\/([A-Za-z0-9]{22})$/);
      if (ma) { if (!env.DB) return json({ error: 'Database not linked' }, 500); return await myApi(env, req, url, ma[1]); }
      const pp = url.pathname.match(/^\/api\/x\/sched-p\/([A-Za-z0-9]{20})$/);
      if (pp) {
        if (req.method === 'POST') { const o = req.headers.get('Origin'); if (o && o !== url.origin) return json({ error: 'Bad origin' }, 403); }
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        return await personalApi(env, req, url, pp[1]);
      }
      // 🔁 before a transfer: this month at the branch, the balance that moves, schedule days ahead
      if (path === '/api/x/staffinfo/move' && req.method === 'GET') {
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok || !me.edit) return json({ error: 'No permission to edit staff' }, 403);
        const o = await moveInfo(env, me.co, str(url.searchParams.get('id'), 20));
        return o ? json(o) : json({ error: 'Employee not found' }, 404);
      }
      if (path === '/api/x/staffinfo/moves' && req.method === 'GET') {
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok) return json({ error: 'No permission' }, 403);
        return json({ moves: await recentMoves(env, me.co, url.searchParams.get('days')) });
      }
      if (path === '/api/x/staffinfo/hist' && req.method === 'GET') {
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok) return json({ error: 'No permission' }, 403);
        const o = await empHist(env, me.co, str(url.searchParams.get('id'), 20));
        return o ? json(o) : json({ error: 'Employee not found' }, 404);
      }
      if (/^\/api\/x\/staffinfo\/(save|transfer|add|status|order|leave|leaveend|away)$/.test(path) && req.method === 'POST') {
        const origin = req.headers.get('Origin');
        if (origin && origin !== url.origin) return json({ error: 'Bad origin' }, 403);
        const me = await whoAmI(req);
        if (!me) return json({ error: 'Sign in again' }, 401);
        if (!me.ok || !me.edit) return json({ error: 'No permission to edit staff' }, 403);
        if (!env.DB) return json({ error: 'Database not linked' }, 500);
        const b = await req.json().catch(() => ({}));
        const act = path.split('/').pop();
        if (act === 'add') return await addEmp(env, me, b);
        // ⛔ only the admin takes an employee out (stop) or brings one back; a branch manager may not remove staff
        if (act === 'status') { if (!me.admin) return json({ error: 'Only the admin can stop or return an employee' }, 403); return await setStatus(env, me, b); }
        if (act === 'order') return await setOrder(env, me, b);
        if (act === 'away') return await setAway(env, me, b);
        if (act === 'leave') return await addLeave(env, me, b);
        if (act === 'leaveend') return await endLeave(env, me, b);
        return await saveEmp(env, me, b, act === 'transfer');
      }
    } catch (e) {
      return json({ error: 'Staff list error' }, 500);
    }
    const { r, rh } = await pass(req, url);
    // 🏢 the Corporate pages each role may open (Settings → Corporate) join the user's page list, so the menu shows them
    if (path === '/api/me' && req.method === 'GET' && r.status === 200 && env.DB && /json/.test(r.headers.get('Content-Type') || '')) {
      const j = await r.clone().json().catch(() => null);
      if (j && j.me) {
        const add = await corpPages(env, String(j.co || '1001'), String(j.me.role || ''), j.me.pages || [], j.me.perms || []).catch(() => []);
        const gadd = await growPages(env, String(j.co || '1001'), { role: String(j.me.role || ''), u: j.me.u }).catch(() => []);
        j.me.pages = [...new Set([...(Array.isArray(j.me.pages) ? j.me.pages : []).filter((p) => !/^corp(cost|list|posts|reg)$/.test(p) && !/^(ratings|chat|score|kb|van|queue|requests|visits|ideas|openclose)$/.test(p)), ...add, ...gadd])];
        rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store');
        return new Response(JSON.stringify(j), { status: 200, headers: rh });
      }
    }
    // 💬 CC Dashboard / CC Setup (system pages): the Customers tabs on top
    const tabPg = /^\/(ccdash|ccsetup|world|cbk|egypt|cost|costrate|smart|dash)(\.html)?$/.exec(path);
    if (tabPg && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const me = await whoAmI(req).catch(() => null); const html = await r.text(), m = /\snonce="([^"]+)"/.exec(html), id = tabPg[1];
      const out = withTabs(html, id, me, id === 'dash' ? 'ov' : id === 'ccdash' ? 'perf' : id === 'ccsetup' ? 'desk' : id === 'cost' || id === 'costrate' ? 'cost' : id === 'smart' ? 'rl' : 'mkt');
      rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store');
      let out2 = m ? out.replace('<script>(()=>{if((localStorage', `<script nonce="${m[1]}">(()=>{if((localStorage`) : out;
      if (id === 'world') { const tag = `<script${m ? ` nonce="${m[1]}"` : ''}>${WORLD_COMPACT_JS.replace(/<\/script/gi, '<\\/script')}</script>`; out2 = atEnd(out2, tag); }
      return new Response(out2, { status: 200, headers: rh });
    }
    // 🧩 HR (system page): a tidier, smaller home
    if (/^\/hr(\.html)?$/.test(path) && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      let html = await r.text(); const m = /\snonce="([^"]+)"/.exec(html), tag = `<script${m ? ` nonce="${m[1]}"` : ''}>${HR_COMPACT_JS.replace(/<\/script/gi, '<\\/script')}</script>`;
      html = atEnd(html, tag);
      rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store');
      return new Response(html, { status: 200, headers: rh });
    }
    // 👥 Staff incentive (system page): the Staff tabs on top
    if (/^\/incentive(\.html)?$/.test(path) && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const me = await whoAmI(req).catch(() => null); const html = await r.text(), m = /\snonce="([^"]+)"/.exec(html), out = withTabs(html, 'incentive', me, true);
      rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store');
      return new Response(m ? out.replace('<script>(()=>{if((localStorage', `<script nonce="${m[1]}">(()=>{if((localStorage`) : out, { status: 200, headers: rh });
    }
    // 🏢 Customer Care: a company card when the open chat's number belongs to an authorized company
    if (/^\/customers(\.html)?$/.test(path) && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const me = await whoAmI(req).catch(() => null);
      if (me && env.DB) me.kxc = await corpRights(env, me).catch(() => null);
      if (me && (me.admin || canCcx(me) || corpSee(me) || (me.kxc && me.kxc.reg))) {
        let html = await r.text(); const m = /<script\b[^>]*\snonce="([^"]+)"/.exec(html) || /\snonce="([^"]+)"/.exec(html), nonce = m ? ` nonce="${m[1]}"` : '';
        const tag = `<script${nonce}>${CC_CORP_JS.replace(/<\/script/gi, '<\\/script')}</script>`;
        html = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (h) => h + tag) : tag + html;   // first, so it sees the chat list the page loads
        rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store');
        return new Response(html, { status: 200, headers: rh });
      }
    }
    // 🏢 Settings: the admin gets a "Corporate" card (rights of each role)
    // also on Users & roles, next to the system's own role editor
    if (/^\/(settings|users)(\.html)?$/.test(path) && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const me = await whoAmI(req).catch(() => null);
      if (me && me.admin) {
        let html = await r.text(); const m = /<script\b[^>]*\snonce="([^"]+)"/.exec(html) || /\snonce="([^"]+)"/.exec(html), nonce = m ? ` nonce="${m[1]}"` : '';
        const tag = `<script${nonce}>${CORP_ROLES_JS.replace(/<\/script/gi, '<\\/script')}</script>`;
        html = atEnd(html, tag);
        rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store');
        return new Response(html, { status: 200, headers: rh });
      }
    }
    // 🏢 Al Muzaini: read it from here on the minute timer and whenever the rates are opened (at most once a minute)
    if (ctx && path === '/api/tick' && req.method === 'POST') { ctx.waitUntil(deskMorning(env).catch(() => {})); ctx.waitUntil(grow3Tick(env, noteAdmins, (e2, co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(ccTick(env).catch(() => {})); ctx.waitUntil(callsTick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(cc2Tick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(ccxTick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(healthTick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(toolsTick(env, noteAdmins, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(corpTick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(sysTick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(corpDeskTick(env, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(remitTick(env, noteAdmins, (co) => pushAdmins(env, co, 'high')).catch(() => {})); ctx.waitUntil(socialTick(env, { note: noteAdmins, push: (co) => pushAdmins(env, co, 'high') }).catch(() => {})); ctx.waitUntil(postcurTick(env, { note: noteAdmins, push: (co) => pushAdmins(env, co, 'high') }).catch(() => {})); ctx.waitUntil(backupTick(env, '1001', (co) => pushAdmins(env, co, 'high')).catch(() => {})); }
    if (ctx && ((path === '/api/tick' && req.method === 'POST') || (path === '/api/comp-rates' && req.method === 'GET'))) ctx.waitUntil(tryRead(env, req.cf && req.cf.colo, path === '/api/tick' ? 'timer' : 'page').catch(() => {}));
    // 🔎 until 24 Dec: keep a copy of the Competitor Rates page code and of the answers it reads (rates only, no sign-in data),
    //    to see where each company's rates come from (Al Muzaini fails since its servers stopped answering from abroad)
    if (r.status === 200 && ctx && Date.now() < Date.parse('2026-12-24T00:00:00Z') && (/^\/(competitors|ratelist)(\.html)?$/.test(path) || (/^\/api\/(comp-rates|ratelist|comps|market|base)$/.test(path) && /\/(competitors|ratelist)(\.html)?/.test(req.headers.get('Referer') || '')))) {
      const pg = /ratelist/.test(path + (req.headers.get('Referer') || '')) ? 'rl' : 'comp';
      const copy = r.clone(), key = path.startsWith('/api/') ? `x:dbg:${pg}:api:${req.method} ${path}` : `x:dbg:${pg}:html`;
      ctx.waitUntil(copy.text().then((s) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v')
        .bind(key, JSON.stringify({ at: new Date().toISOString(), q: [...url.searchParams.keys()], ct: r.headers.get('Content-Type') || '', body: s.slice(0, key.endsWith('html') ? 600000 : 6000) })).run()).catch(() => {}));
    }
    // 🔎 until 27 Dec: the Customer Care pages' code (signed-in copy only) and the SHAPE of the answers they read
    //    (key names and types only — no chat text, names or numbers), to add quick replies without breaking the page
    if (r.status === 200 && ctx && Date.now() < Date.parse('2026-12-27T00:00:00Z')) {
      const ccPg = /^\/(customers|ccdash|ccsetup)(\.html)?$/.exec(path), ref0 = /\/(customers|ccdash|ccsetup)(\.html)?/.exec(req.headers.get('Referer') || '');
      const ck = (ccPg ? 'h' : 'a') + req.method + path, seen = CC_SEEN.get(ck) || 0, ref = ref0 && Date.now() - seen > 30 * 60e3 ? ref0 : null;   // the page polls: one copy per answer per half hour is plenty
      if (ccPg || ref) CC_SEEN.set(ck, Date.now());
      if (ccPg && /text\/html/.test(r.headers.get('Content-Type') || '')) {
        const copy = r.clone();
        ctx.waitUntil(copy.text().then((s) => s.includes('· Sign in</title>') ? null : env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v')
          .bind('x:dbg:cc:html:' + ccPg[1], JSON.stringify({ at: new Date().toISOString(), body: s.slice(0, 900000) })).run()).catch(() => {}));
      } else if (ref && path.startsWith('/api/') && /json/.test(r.headers.get('Content-Type') || '')) {
        const shape = (v, d) => d > 4 ? typeof v : Array.isArray(v) ? (v.length ? [shape(v[0], d + 1), v.length] : []) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).slice(0, 40).map((k) => [/^[a-z_][a-z0-9_]{0,20}$/i.test(k) ? k : '#', shape(v[k], d + 1)])) : typeof v;
        const copy = r.clone();
        ctx.waitUntil(copy.json().then((j) => env.DB.prepare('INSERT INTO kv (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v=excluded.v')
          .bind(`x:dbg:cc:api:${ref[1]}:${req.method} ${path}`, JSON.stringify({ at: new Date().toISOString(), q: [...url.searchParams.keys()], shape: shape(j, 0) }).slice(0, 8000)).run()).catch(() => {}));
      }
    }
    if ((path === '/ratelist' || path === '/ratelist.html') && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const me = await whoAmI(req).catch(() => null);
      if (me) { const src = await r.text(), nm = /\snonce="([^"]+)"/.exec(src), h0 = withTabs(await patchRatelist(src, env, me.co), 'ratelist', me, 'rl'), html = nm ? h0.replace('<script>(()=>{if((localStorage', `<script nonce="${nm[1]}">(()=>{if((localStorage`) : h0; rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store'); return new Response(html, { status: 200, headers: rh }); }
    }
    if ((path === '/posts' || path === '/posts.html') && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const html = patchPosts(await r.text()); rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store'); return new Response(html, { status: 200, headers: rh });
    }
    if ((path === '/competitors' || path === '/competitors.html') && req.method === 'GET' && r.status === 200 && /text\/html/.test(r.headers.get('Content-Type') || '')) {
      const src = await r.text(), me = await whoAmI(req).catch(() => null), nm = /\snonce="([^"]+)"/.exec(src), h0 = withTabs(patchCompetitors(src), 'competitors', me, 'comp');
      const html = nm ? h0.replace('<script>(()=>{if((localStorage', `<script nonce="${nm[1]}">(()=>{if((localStorage`) : h0; rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store'); return new Response(html, { status: 200, headers: rh });
    }
    if (path === '/api/comp-rates' && (req.method === 'GET' || req.method === 'POST') && r.status === 200) {
      const j = await compRates(env, r).catch(() => null);
      if (j) { rh.delete('Content-Length'); rh.delete('ETag'); rh.delete('Content-Encoding'); rh.set('Cache-Control', 'no-store'); return new Response(JSON.stringify(j), { status: 200, headers: rh }); }
    }
    if (path === '/sw.js' && r.status === 200) {
      const src = await r.text();
      return await withEtag(req, patchSw(src), rh);
    }
    if (path === '/api/changes' && r.status === 200 && req.method === 'GET') {
      const me = await whoAmI(req).catch(() => null);
      if (me && me.admin) { const h0 = await healthAlert(env, me.co).catch(() => null), hc0 = await corpAlert(env, me.co).catch(() => null), hk = await callAlert(env, me.co).catch(() => null), hc = hc0 && hk ? (hc0.at > hk.at ? hc0 : hk) : hc0 || hk, h = h0 && hc ? (h0.at > hc.at ? h0 : hc) : h0 || hc; const x = await addDesk(env, me, r, rh, h).catch(() => null); if (x) return x; }
    }
    if (path === '/ms.js' && r.status === 200) {
      const src = await r.text();
      return await withEtag(req, patchMs(src) + MENU_BADGE_JS + SYS_JS, rh);
    }
    // 🔄 once per device: an installed app / browser that kept the old ms.js in its HTTP cache drops that cache
    //    (Clear-Site-Data "cache" only: sign-in, cookies and saved settings stay)
    const isPage = req.method === 'GET' && (req.headers.get('Sec-Fetch-Mode') === 'navigate' || (req.headers.get('Accept') || '').includes('text/html'));
    if (isPage && r.status === 200 && (rh.get('Content-Type') || '').includes('text/html') && !/(?:^|;\s*)kx_v=4(?:;|$)/.test(req.headers.get('Cookie') || '')) {
      rh.set('Clear-Site-Data', '"cache"');
      rh.append('Set-Cookie', 'kx_v=4; Path=/; Max-Age=31536000; Secure; SameSite=Lax');
    }
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: rh });
  },
};

// 🛡 around every request: frame protection on pages, a note when a file is downloaded, sign-in lock-out and rules,
// and every write that went through is noted in the activity log (who, which part, the action and ids — never the values)
const guard = (res) => { const ct = res.headers.get('Content-Type') || ''; if (!/text\/html/.test(ct)) return res; const r2 = new Response(res.body, res);
  r2.headers.set('X-Frame-Options', 'SAMEORIGIN'); r2.headers.append('Content-Security-Policy', "frame-ancestors 'self'"); r2.headers.set('Strict-Transport-Security', 'max-age=15552000'); return r2; };
export default {
  ...MAIN,
  async fetch(req, env, ctx) {
    const m = req.method, lp = new URL(req.url).pathname.toLowerCase();
    if (env.DB) setPush((co) => pushAdmins(env, co, 'high'));
    // 🔗 public company / schedule links: an address that guessed too many wrong ones waits an hour
    if (env.DB && ctx && PUBLIC.test(lp)) { const stop = await pubGate(env, req).catch(() => null); if (stop) return stop;
      const res = guard(await MAIN.fetch(req, env, ctx)); if (res.status === 404 || res.status === 401 || res.status === 403) ctx.waitUntil(pubMiss(env, req, lp).catch(() => {})); return res; }
    if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS' || !env.DB || !ctx) {
      const res = guard(await MAIN.fetch(req, env, ctx));
      if (env.DB && ctx && m === 'GET' && res.status === 200 && /attachment/i.test(res.headers.get('Content-Disposition') || '') && req.headers.get('Cookie'))
        ctx.waitUntil((async () => { const me = await whoAmI(new Request(req.url, { headers: { Cookie: req.headers.get('Cookie') } })).catch(() => null); await noteDownload(env, me, lp, res); })());
      return res;
    }
    const small = /json/.test(req.headers.get('Content-Type') || '') && +(req.headers.get('Content-Length') || 65536) < 65536;
    const body = small ? await req.clone().text().catch(() => '') : '', cookie = req.headers.get('Cookie') || '';
    const isLogin = lp === '/api/login';
    if (isLogin) { const stop = await loginGate(env, req, body).catch(() => null); if (stop) return stop; }
    let res = await MAIN.fetch(req, env, ctx);
    if (isLogin || lp === '/api/pk-login') { const out = await loginAfter(env, req, body, res, (co) => pushAdmins(env, co, 'high')).catch(() => res);
      if (out && out.resp) { // signed in outside the allowed country / hours: end that session now
        ctx.waitUntil((async () => { if (out.cookie) await fetch(UP_ORIGIN + '/api/logout', { method: 'POST', headers: { Cookie: out.cookie } }).catch(() => {});
          await secDayCount(env, out.me.co, 'refused');
          await noteAdmins(env, out.me.co, { t: '⛔ Sign-in refused', b: `${out.me.name || out.me.u} · ${out.why.startsWith('geo:') ? 'from ' + out.why.slice(4) : out.why.startsWith('hours:') ? 'outside hours ' + out.why.slice(6) : { panic: 'emergency lock is on', frozen: 'account frozen', ip: 'not from an approved network' }[out.why] || out.why}`, k: 'lock', href: 'syslog.html' }); })());
        return out.resp; }
    }
    // 🔐 a sign-in that worked: who is it, and is this device new for them?
    if ((lp === '/api/login' || lp === '/api/pk-login') && res.status < 400) {
      const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('Set-Cookie') || ''];
      const ck = sc.map((x) => String(x).split(';')[0]).filter((x) => x.includes('=')).join('; ');
      if (ck) ctx.waitUntil((async () => { const me = await whoAmI(new Request(req.url, { headers: { Cookie: ck } })).catch(() => null); await sysLogin(env, me, req, (co) => pushAdmins(env, co, 'high')); })());
    }
    if (cookie && res.status < 400 && lp.startsWith('/api/')) ctx.waitUntil((async () => { const me = await whoAmI(new Request(req.url, { headers: { Cookie: cookie } })).catch(() => null); await sysLog(env, me, req, body, res.status); })());
    return res;
  },
};
