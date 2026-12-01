/* خزانة الأخصائي — كل البيانات تُحفظ في متصفح هذا الجهاز (IndexedDB) ولا تُرسل لأي مكان. */
'use strict';

const APP_VERSION = '1.5.0';
const $ = (s, el = document) => el.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d) => { if (!d) return ''; try { return new Date(d + 'T00:00').toLocaleDateString('ar-OM', { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return d; } };
const fmtSize = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + ' م.ب' : Math.max(1, Math.round(n / 1024)) + ' ك.ب';
const drawerById = Object.fromEntries(DRAWERS.map((d) => [d.id, d]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));

/* ---------- قاعدة البيانات ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('akhsaai', 1);
      r.onupgradeneeded = () => {
        const db = r.result;
        const rec = db.createObjectStore('records', { keyPath: 'id' });
        rec.createIndex('drawer', 'drawer');
        rec.createIndex('studentId', 'studentId');
        const f = db.createObjectStore('files', { keyPath: 'id' });
        f.createIndex('recordId', 'recordId');
        db.createObjectStore('meta', { keyPath: 'key' });
      };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  tx(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode);
      const out = fn(t.objectStore(store));
      t.oncomplete = () => res(out && 'result' in out ? out.result : out);
      t.onerror = () => rej(t.error);
    });
  },
  all(store) { return this.tx(store, 'readonly', (s) => s.getAll()); },
  get(store, key) { return this.tx(store, 'readonly', (s) => s.get(key)); },
  put(store, v) { return this.tx(store, 'readwrite', (s) => s.put(v)); },
  del(store, key) { return this.tx(store, 'readwrite', (s) => s.delete(key)); },
  byIndex(store, idx, v) { return this.tx(store, 'readonly', (s) => s.index(idx).getAll(v)); },
  clear(store) { return this.tx(store, 'readwrite', (s) => s.clear()); },
};

/* ---------- الحالة ---------- */
let records = [];          // كل السجلات في الذاكرة (خفيفة؛ الملفات منفصلة)
let fileCounts = {};       // recordId -> عدد المرفقات
let settings = { school: '', specialist: '', year: '', lastBackup: null, theme: 'auto' };
let route = { view: 'home' };
let editing = null;        // { drawer, record, pendingFiles: [], removedFiles: [] }

const students = () => records.filter((r) => r.drawer === 'students').sort(byClassName);
function byClassName(a, b) {
  return gradeRank(a.data.grade) - gradeRank(b.data.grade)
    || String(a.data.section || '').localeCompare(String(b.data.section || ''), 'ar', { numeric: true })
    || (a.data.name || '').localeCompare(b.data.name || '', 'ar');
}
const studentName = (id) => records.find((r) => r.id === id)?.data.name || 'طالب محذوف';
const gradeRank = (g) => { const i = GRADES.indexOf(g); return i < 0 ? 99 : i; };
const classOf = (s) => {
  if (!s) return '';
  const r = gradeRank(s.data.grade);
  if (r < 12 && s.data.section) return `${r + 1}/${s.data.section}`;
  return [s.data.grade, s.data.section].filter(Boolean).join(' / ');
};
const studentClass = (id) => classOf(records.find((r) => r.id === id));
const studentLabel = (s) => s.data.name + (classOf(s) ? ' — ' + classOf(s) : '') + (s.data.studentNo ? ' — ' + s.data.studentNo : '');

async function load() {
  records = await DB.all('records');
  const files = await DB.all('files');
  fileCounts = {};
  files.forEach((f) => { fileCounts[f.recordId] = (fileCounts[f.recordId] || 0) + 1; });
  const s = await DB.get('meta', 'settings');
  if (s) settings = { ...settings, ...s.value };
  applyTheme();
}
const saveSettings = () => DB.put('meta', { key: 'settings', value: settings });

/* ---------- أدوات العرض ---------- */
function displayValue(field, v) {
  if (v === undefined || v === null || v === '') return '';
  if (field.type === 'student') return studentName(v);
  if (field.type === 'date') return fmtDate(v);
  if (Array.isArray(v)) return field.type === 'rows' ? v.map((r) => r.filter(Boolean).join(' – ')).join('؛ ') : v.join('، ');
  if (typeof v === 'object') return '';
  return String(v);
}
const LAYOUT = new Set(['section', 'sub']);
const dataFields = (d) => d.fields.filter((f) => !LAYOUT.has(f.type));
function recordTitle(r) {
  const d = drawerById[r.drawer];
  const f = d.fields.find((x) => x.key === d.title);
  const main = displayValue(f, r.data[d.title]) || 'بدون عنوان';
  if (f.type === 'student') {
    const second = d.fields.find((x) => x.type === 'select' && x.key !== d.statusKey);
    const extra = second && r.data[second.key];
    return extra ? `${main} · ${extra}` : main;
  }
  return main;
}
function isClosed(r) {
  const d = drawerById[r.drawer];
  return d.statusKey && (d.closedValues || []).includes(r.data[d.statusKey]);
}
function recordDate(r) {
  return r.data.date || r.data.interviewDate || r.data.start || r.createdAt?.slice(0, 10) || '';
}
function cardHTML(r, { showDrawer = false } = {}) {
  const d = drawerById[r.drawer];
  const metas = d.meta.filter((k) => k !== d.title).map((k) => {
    const f = d.fields.find((x) => x.key === k);
    const v = displayValue(f, r.data[k]);
    if (!v) return '';
    if (k === d.statusKey) return `<span class="chip ${isClosed(r) ? 'done' : 'open'}">${esc(v)}</span>`;
    if (f.followup) {
      const late = r.data[k] < today() && !isClosed(r);
      return `<span class="${late ? 'due-late' : ''}">${esc(f.label)}: ${esc(v)}</span>`;
    }
    if (f.type === 'date') return `<span>${esc(v)}</span>`;
    return `<span>${esc(f.label)}: ${esc(v)}</span>`;
  }).join('');
  const files = fileCounts[r.id] ? `<span class="clip">📎 ${fileCounts[r.id]}</span>` : '';
  const cls = r.studentId && studentClass(r.studentId) ? `<span class="chip">${esc(studentClass(r.studentId))}</span>` : '';
  return `<li class="card" tabindex="0" data-open="${r.id}">
    <span class="t">${esc(recordTitle(r))}</span>
    <span class="d">${showDrawer ? esc(d.name) : esc(fmtDate(r.updatedAt?.slice(0, 10)))}</span>
    <span class="m">${cls}${metas}${files}</span>
  </li>`;
}

/* ---------- الخزانة ---------- */
function renderCabinet() {
  $('#schoolName').textContent = settings.school || 'سجلات الأخصائي الاجتماعي';
  const counts = {};
  records.forEach((r) => { counts[r.drawer] = (counts[r.drawer] || 0) + 1; });
  let html = '', group = '';
  for (const d of DRAWERS) {
    if (d.group !== group) { group = d.group; html += `<p class="drawer-group">${esc(group)}</p>`; }
    const active = route.view === 'drawer' && route.drawer === d.id;
    html += `<button class="drawer${active ? ' active' : ''}" data-drawer="${d.id}" ${active ? 'aria-current="page"' : ''}>
      <span class="plate">${esc(d.name)}</span><span class="count">${counts[d.id] || 0}</span></button>`;
  }
  $('#drawerNav').innerHTML = html;
}

/* ---------- الصفحات ---------- */
function upcoming() {
  const list = [];
  const limit = new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10);
  for (const r of records) {
    if (isClosed(r)) continue;
    for (const f of drawerById[r.drawer].fields) {
      const v = r.data[f.key];
      if (f.followup && v && v <= limit) list.push({ r, f, v });
    }
  }
  return list.sort((a, b) => a.v.localeCompare(b.v));
}

function viewHome() {
  const open = records.filter((r) => r.drawer === 'cases' && !isClosed(r)).length;
  const month = today().slice(0, 7);
  const thisMonth = records.filter((r) => (r.createdAt || '').startsWith(month)).length;
  const ups = upcoming();
  const recent = [...records].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || '')).slice(0, 8);
  const days = settings.lastBackup ? Math.floor((Date.now() - new Date(settings.lastBackup)) / 864e5) : null;
  const backupNote = records.length && (days === null || days >= 7)
    ? `<div class="notice"><span>${days === null ? 'لم تأخذ نسخة احتياطية بعد.' : `آخر نسخة احتياطية قبل ${days} يومًا.`} بياناتك محفوظة في هذا الجهاز فقط، فاحفظ نسخة في Google Drive أو فلاش.</span><button class="btn small" data-action="backup">تنزيل نسخة احتياطية</button></div>` : '';

  const hello = settings.specialist ? `مرحبًا ${esc(settings.specialist)}` : 'خزانة الأخصائي';
  return `
    <h1>${hello}</h1>
    <p class="lead">${settings.year ? `العام الدراسي ${esc(settings.year)}. ` : ''}اختر درجًا من الخزانة، أو ابحث عن طالب لترى ملفه كاملًا.</p>
    ${backupNote}
    <div class="stat-row">
      <div class="stat"><b>${students().length}</b><span>طالب مسجّل</span></div>
      <div class="stat"><b>${open}</b><span>حالة مفتوحة</span></div>
      <div class="stat"><b>${ups.length}</b><span>متابعة خلال أسبوعين</span></div>
      <div class="stat"><b>${thisMonth}</b><span>سجل أضيف هذا الشهر</span></div>
    </div>
    <div class="home-grid">
      <section class="panel"><h2>المتابعات القادمة والمتأخرة</h2>
        ${ups.length ? `<ul class="cards">${ups.map(({ r, f, v }) => `
          <li class="card" tabindex="0" data-open="${r.id}">
            <span class="t">${esc(recordTitle(r))}</span>
            <span class="d ${v < today() ? 'due-late' : ''}">${esc(fmtDate(v))}</span>
            <span class="m"><span>${esc(drawerById[r.drawer].name)}</span><span>${esc(f.label)}</span></span>
          </li>`).join('')}</ul>` : '<p class="empty">لا توجد متابعات خلال الأسبوعين القادمين.</p>'}
      </section>
      <section class="panel"><h2>آخر ما عدّلته</h2>
        ${recent.length ? `<ul class="cards">${recent.map((r) => cardHTML(r, { showDrawer: true })).join('')}</ul>`
          : '<p class="empty">الخزانة فارغة. ابدأ باستيراد قائمة طلاب المدرسة من ملف Excel في درج «سجل طلاب المدرسة»، ثم اربط بهم بقية السجلات.</p><button class="btn primary" data-drawer="students">فتح سجل طلاب المدرسة</button>'}
      </section>
    </div>`;
}

function filteredList(id) {
  const q = (route.q || '').trim();
  const filt = route.filter || {};
  let list = records.filter((r) => r.drawer === id);
  for (const [k, v] of Object.entries(filt)) if (v) list = list.filter((r) => r.data[k] === v);
  if (route.student) list = list.filter((r) => r.studentId === route.student);
  if (q) list = list.filter((r) => searchText(r).includes(q));
  return list;
}
const currentList = () => filteredList(route.drawer).sort((a, b) => recordDate(a).localeCompare(recordDate(b)));
function viewDrawer(id) {
  const d = drawerById[id];
  const q = (route.q || '').trim();
  const filt = route.filter || {};
  let list = records.filter((r) => r.drawer === id);
  const selects = d.fields.filter((f) => f.type === 'select').slice(0, 3);
  for (const [k, v] of Object.entries(filt)) if (v) list = list.filter((r) => r.data[k] === v);
  if (route.student) list = list.filter((r) => r.studentId === route.student);
  if (q) list = list.filter((r) => searchText(r).includes(q));
  if (id === 'students') list.sort(byClassName);
  else list.sort((a, b) => recordDate(b).localeCompare(recordDate(a)) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const shown = list.length > 400 && !q && !Object.values(filt).some(Boolean) ? list.slice(0, 400) : list;
  const hasStudent = d.fields.some((f) => f.type === 'student');

  return `
    <div class="view-head">
      <div class="grow"><h1>${esc(d.name)}</h1><p class="lead" style="margin:0">${esc(d.desc)}</p></div>
      <div class="tools">
        ${d.importable ? '<label class="btn">استيراد من Excel<input type="file" accept=".xlsx,.xls,.csv" data-action-file="import" hidden></label>' : ''}
        <button class="btn" data-action="csv">تصدير إلى Excel</button>
        ${d.form ? '<button class="btn" data-action="printForm">طباعة بنموذج السجل</button>' : d.caseForm ? '<button class="btn" data-action="printSummary">طباعة ملخص الحالات</button>' : '<button class="btn" data-action="printList">طباعة السجل</button>'}
        <button class="btn primary" data-new="${id}">إضافة إلى ${esc(d.name)}</button>
      </div>
    </div>
    <div class="filters">
      <input type="search" data-filter-q placeholder="بحث داخل هذا الدرج" value="${esc(q)}">
      ${hasStudent ? `<select data-filter-student><option value="">كل الطلاب</option>${students().map((s) => `<option value="${s.id}" ${route.student === s.id ? 'selected' : ''}>${esc(studentLabel(s))}</option>`).join('')}</select>` : ''}
      ${selects.map((f) => `<select data-filter="${f.key}"><option value="">${esc(f.label)}: الكل</option>${f.options.map((o) => `<option ${filt[f.key] === o ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`).join('')}
    </div>
    ${list.length ? `<p class="hint" style="margin:0 0 8px">${list.length} سجل${shown.length < list.length ? ' (يُعرض أول 400، استخدم البحث أو التصفية)' : ''}</p><ul class="cards">${shown.map((r) => cardHTML(r)).join('')}</ul>`
      : `<p class="empty">${records.some((r) => r.drawer === id) ? 'لا نتائج مطابقة للبحث أو التصفية.' : 'الدرج فارغ.'}</p>`}`;
}

function viewStudent(id) {
  const s = records.find((r) => r.id === id);
  if (!s) return '<p class="empty">لم يُعثر على الطالب.</p>';
  const d = drawerById.students;
  const facts = d.fields.filter((f) => f.key !== 'name' && s.data[f.key]).map((f) => `<div><span>${esc(f.label)}</span>${esc(displayValue(f, s.data[f.key]))}</div>`).join('');
  const linked = records.filter((r) => r.studentId === id);
  const groups = DRAWERS.filter((x) => x.id !== 'students').map((x) => {
    const items = linked.filter((r) => r.drawer === x.id).sort((a, b) => recordDate(b).localeCompare(recordDate(a)));
    if (!items.length) return '';
    return `<section class="timeline-group"><h3>${esc(x.name)} <span class="chip">${items.length}</span></h3><ul class="cards">${items.map((r) => cardHTML(r)).join('')}</ul></section>`;
  }).join('');
  const addable = DRAWERS.filter((x) => x.fields.some((f) => f.type === 'student'));
  return `
    <div class="view-head">
      <div class="grow"><h1>${esc(s.data.name)}</h1><p class="lead" style="margin:0">الملف الشامل: كل ما سُجِّل لهذا الطالب في جميع الأدراج.</p></div>
      <div class="tools">
        <button class="btn" data-open="${s.id}">تعديل البطاقة</button>
        <button class="btn" data-action="printStudent" data-id="${s.id}">طباعة الملف الشامل</button>
        <select class="btn" data-add-for="${s.id}" aria-label="إضافة سجل لهذا الطالب">
          <option value="">+ إضافة سجل له</option>${addable.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}
        </select>
      </div>
    </div>
    <div class="facts">${facts || '<p class="empty">لم تُستكمل بيانات البطاقة.</p>'}</div>
    ${groups || '<p class="empty">لا توجد سجلات مرتبطة بهذا الطالب بعد.</p>'}`;
}

function viewSearch(q) {
  const res = records.filter((r) => searchText(r).includes(q));
  const studs = res.filter((r) => r.drawer === 'students');
  const rest = res.filter((r) => r.drawer !== 'students');
  return `<h1>نتائج «${esc(q)}»</h1><p class="lead">${res.length} نتيجة</p>
    ${studs.length ? `<h2 style="margin-bottom:8px">الطلاب</h2><ul class="cards" style="margin-bottom:20px">${studs.map((s) => `<li class="card" tabindex="0" data-student="${s.id}"><span class="t">${esc(s.data.name)}</span><span class="d">الملف الشامل</span><span class="m">${esc([s.data.grade, s.data.section].filter(Boolean).join(' / '))}</span></li>`).join('')}</ul>` : ''}
    ${rest.length ? `<h2 style="margin-bottom:8px">السجلات</h2><ul class="cards">${rest.map((r) => cardHTML(r, { showDrawer: true })).join('')}</ul>` : ''}
    ${!res.length ? '<p class="empty">لا شيء يطابق البحث.</p>' : ''}`;
}

function viewSettings() {
  return `<h1>الإعدادات والنسخ الاحتياطي</h1>
  <p class="lead">بياناتك محفوظة داخل متصفح كروم في هذا الحاسوب فقط. إذا مُسحت بيانات المتصفح أو تغيّر الجهاز تضيع، لذلك نزّل نسخة احتياطية بانتظام واحفظها في Google Drive أو فلاش.</p>
  <div class="settings-grid">
    <section class="panel"><h2>بيانات الترويسة</h2><p class="hint" style="margin:0 0 12px">تظهر في رأس الصفحات المطبوعة.</p>
      <div class="row">
        <div class="field"><label for="sSchool">اسم المدرسة</label><input id="sSchool" value="${esc(settings.school)}"></div>
        <div class="field"><label for="sSpec">اسم الأخصائي</label><input id="sSpec" value="${esc(settings.specialist)}"></div>
        <div class="field"><label for="sYear">العام الدراسي</label><input id="sYear" value="${esc(settings.year)}" placeholder="2026 / 2027"></div>
        <div class="field"><label for="sTheme">المظهر</label><select id="sTheme">
          <option value="auto" ${settings.theme === 'auto' ? 'selected' : ''}>حسب الجهاز</option>
          <option value="light" ${settings.theme === 'light' ? 'selected' : ''}>فاتح</option>
          <option value="dark" ${settings.theme === 'dark' ? 'selected' : ''}>داكن</option></select></div>
      </div>
      <p style="margin:14px 0 0"><button class="btn primary" data-action="saveSettings">حفظ الإعدادات</button></p>
    </section>
    <section class="panel"><h2>مساعد الصياغة (الذكاء الاصطناعي)</h2>
      <p class="hint" style="margin:0 0 12px">زر «✦ صياغة» بجانب كل خانة نصية: يعيد صياغة ما كتبته بفصحى مهنية، أو يقترح نصًا من بيانات الاستمارة إذا كانت الخانة فارغة. قبل الإرسال يحذف التطبيق اسم الطالب وأسماء الأسرة وأرقام الهواتف والأرقام المدنية.</p>
      ${AI.key() ? `<p style="margin:0 0 10px">المفتاح محفوظ في هذا الجهاز: <code dir="ltr">${esc(AI.key().slice(0, 10))}…${esc(AI.key().slice(-4))}</code></p>
        <div class="tools"><button class="btn" data-action="aiTest">اختبار الاتصال</button><button class="btn ghost danger" data-action="aiRemove">حذف المفتاح</button></div>`
      : `<div class="field" style="margin-bottom:10px"><label for="sAiKey">مفتاح Claude API</label><input id="sAiKey" type="password" dir="ltr" autocomplete="off" placeholder="sk-ant-..."></div>
        <div class="tools"><button class="btn primary" data-action="aiSave">حفظ المفتاح</button></div>
        <p class="hint" style="margin:10px 0 0">بدون مفتاح يعمل الزر أيضًا: ينسخ لك طلبًا جاهزًا تلصقه في تطبيق Claude. المفتاح تنشئه من console.anthropic.com، ويُحفظ في هذا الجهاز فقط ولا يدخل في النسخة الاحتياطية ولا المزامنة.</p>`}
    </section>
    <section class="panel"><h2>شعارات الترويسة</h2>
      <p class="hint" style="margin:0 0 12px">تظهر في رأس «ملخص الحالات». الشعار الأيمن عادةً شعار الوزارة والمديرية، والأيسر شعار الإرشاد والتوعية.</p>
      <div class="logos">
        ${['logoRight', 'logoLeft'].map((k) => `<div class="logo-slot">${settings[k] ? `<img src="${settings[k]}" alt="">` : '<span class="hint">لا يوجد</span>'}
          <label class="btn small">${k === 'logoRight' ? 'الشعار الأيمن' : 'الشعار الأيسر'}<input type="file" accept="image/*" data-logo="${k}" hidden></label>
          ${settings[k] ? `<button class="btn small ghost danger" data-action="rmLogo" data-k="${k}">إزالة</button>` : ''}</div>`).join('')}
      </div>
    </section>
    <section class="panel"><h2>المزامنة بين الأجهزة (Google Drive)</h2>
      ${settings.syncEnabled ? `
        <p class="hint" style="margin:0 0 12px">مربوط بحساب ${esc(settings.syncEmail || 'جوجل')}. كل تعديل يُرفع إلى Drive تلقائيًا، وأي جهاز آخر مربوط بنفس الحساب يستلمه عند فتح التطبيق.${settings.lastSync ? '<br>آخر مزامنة: ' + esc(new Date(settings.lastSync).toLocaleString('ar-OM')) : ''}</p>
        <div class="tools"><button class="btn primary" data-action="syncNow">مزامنة الآن</button><button class="btn ghost danger" data-action="syncOff">إيقاف المزامنة في هذا الجهاز</button></div>`
      : `
        <p class="hint" style="margin:0 0 12px">اربط التطبيق بحسابك في جوجل ليظهر ما تكتبه في الهاتف على الحاسوب والعكس. تُحفظ البيانات في مجلد مخفي خاص بالتطبيق داخل Drive حسابك.</p>
        ${GOOGLE_CLIENT_ID ? '' : `<div class="field" style="margin-bottom:12px"><label for="sClient">معرّف عميل جوجل (Client ID)</label><input id="sClient" dir="ltr" value="${esc(settings.googleClientId || '')}" placeholder="xxxx.apps.googleusercontent.com"></div>`}
        <button class="btn primary" data-action="syncOn">تسجيل الدخول بجوجل وتفعيل المزامنة</button>`}
    </section>
    <section class="panel"><h2>النسخ الاحتياطي</h2>
      <p class="hint" style="margin:0 0 12px">${settings.lastBackup ? 'آخر نسخة: ' + esc(new Date(settings.lastBackup).toLocaleString('ar-OM')) : 'لم تُؤخذ نسخة بعد.'} النسخة ملف واحد يضم كل السجلات والمرفقات.</p>
      <div class="tools">
        <button class="btn primary" data-action="backup">تنزيل نسخة احتياطية</button>
        <label class="btn">استرجاع من نسخة<input type="file" accept=".json,application/json" data-action-file="restore" hidden></label>
      </div>
    </section>
    <section class="panel"><h2>عن التطبيق</h2>
      <p class="hint" style="margin:0">الإصدار ${APP_VERSION}. يتحدّث التطبيق تلقائيًا عند فتحه وهو متصل بالإنترنت، ويعمل دون إنترنت أيضًا.<br>
      ${navigator.storage && navigator.storage.persist ? '<span id="persistState"></span>' : ''}</p>
    </section>
  </div>`;
}

function searchText(r) {
  const d = drawerById[r.drawer];
  return dataFields(d).map((f) => displayValue(f, r.data[f.key])).join(' ') + ' ' + d.name;
}

function render() {
  renderCabinet();
  Sync.paint();
  const v = $('#view');
  if (route.view === 'drawer') v.innerHTML = viewDrawer(route.drawer);
  else if (route.view === 'student') v.innerHTML = viewStudent(route.id);
  else if (route.view === 'search') v.innerHTML = viewSearch(route.q);
  else if (route.view === 'settings') { v.innerHTML = viewSettings(); showPersist(); }
  else v.innerHTML = viewHome();
}
function go(r) {
  route = r;
  if (r.view !== 'search') $('#globalSearch').value = '';
  render();
  $('#main').focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

/* ---------- المحرّر ---------- */
function fieldHTML(f, v, data = {}) {
  if (f.type === 'section') return `<h3 class="ed-section">${esc(f.label)}</h3>`;
  if (f.type === 'sub') return `<h4 class="ed-sub">${esc(f.label)}</h4>`;
  const id = 'f_' + f.key;
  const req = f.required ? ' <span class="req">*</span>' : '';
  const wide = (f.type === 'textarea' || f.wide || ['radio', 'checks', 'rows', 'scale', 'yesnoTable'].includes(f.type) && (f.type !== 'radio' || f.options.length > 3 || f.detail)) ? ' wide' : '';
  let input;
  if (f.type === 'radio' || f.type === 'checks') {
    const sel = f.type === 'checks' ? (Array.isArray(v) ? v : []) : [v];
    const det = f.detail ? `<input class="detail" name="${f.key}_d" value="${esc(data[f.key + '_d'] || '')}" placeholder="${f.type === 'radio' && f.options.includes('نعم') ? 'في حالة الإجابة بنعم، تذكر' : 'يذكر'}">` : '';
    input = `<div class="choices" role="${f.type === 'radio' ? 'radiogroup' : 'group'}" aria-label="${esc(f.label)}">${f.options.map((o) => `<label class="choice"><input type="${f.type === 'radio' ? 'radio' : 'checkbox'}" name="${f.key}" value="${esc(o)}" ${sel.includes(o) ? 'checked' : ''}><span>${esc(o)}</span></label>`).join('')}${det}</div>`;
    return `<div class="field${wide}"><span class="lbl">${esc(f.label)}${req}</span>${input}</div>`;
  }
  if (f.type === 'yesnoTable') {
    const val = v && typeof v === 'object' ? v : {};
    input = `<table class="ftable"><thead><tr><th>م</th><th>${esc(f.head || '')}</th><th>نعم</th><th>لا</th><th>في حالة الإجابة بنعم، تذكر</th></tr></thead><tbody>${f.items.map((it, i) => {
      const c = val[i] || {};
      return `<tr><td>${i + 1}</td><td>${esc(it)}</td><td><input type="radio" name="${f.key}__${i}" value="نعم" ${c.v === 'نعم' ? 'checked' : ''} aria-label="نعم"></td><td><input type="radio" name="${f.key}__${i}" value="لا" ${c.v === 'لا' ? 'checked' : ''} aria-label="لا"></td><td><input name="${f.key}__${i}_d" value="${esc(c.d || '')}"></td></tr>`;
    }).join('')}</tbody></table>`;
    return `<div class="field wide"><span class="lbl">${esc(f.label)}</span>${input}</div>`;
  }
  if (f.type === 'scale') {
    const val = v && typeof v === 'object' ? v : {};
    const nums = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    input = `<p class="hint" style="margin:0 0 6px">${esc(f.hint || '')}</p><div class="scroll-x"><table class="ftable scale" data-warn="${f.warn}"><thead><tr><th>م</th><th>${esc(f.head || '')}</th><th colspan="10">${esc(f.low)} ← → ${esc(f.high)}</th></tr><tr><th></th><th></th>${nums.map((n) => `<th>${n}</th>`).join('')}</tr></thead><tbody>${f.items.map((it, i) => `<tr><td>${i + 1}</td><td>${esc(it)}</td>${nums.map((n) => `<td><input type="radio" name="${f.key}__${i}" value="${n}" ${Number(val[i]) === n ? 'checked' : ''} aria-label="${esc(it)}: ${n}"></td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
    return `<div class="field wide"><span class="lbl">${esc(f.label)}</span>${input}</div>`;
  }
  if (f.type === 'rows') {
    const rows = Array.isArray(v) ? v : [];
    const n = Math.max(f.count || 1, rows.length + (f.fixed ? 0 : 1));
    const dl = f.suggest0 ? `<datalist id="dl_${f.key}_0">${f.suggest0.map((o) => `<option value="${esc(o)}"></option>`).join('')}</datalist>` : '';
    input = `<div class="scroll-x"><table class="ftable rows" data-rows="${f.key}"><thead><tr><th>م</th>${f.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${Array.from({ length: n }, (_, i) => rowHTML(f, i, rows[i] || [])).join('')}</tbody></table></div>${f.fixed ? '' : `<button type="button" class="btn small" data-add-row="${f.key}">+ صف</button>`}${dl}`;
    return `<div class="field wide"><span class="lbl">${esc(f.label)}</span>${input}</div>`;
  }
  const sugg = f.suggest ? `<datalist id="dl_${f.key}">${f.suggest.map((o) => `<option value="${esc(o)}"></option>`).join('')}</datalist>` : '';
  if (f.type === 'textarea') input = `<textarea id="${id}" name="${f.key}" rows="${f.rows || 3}" placeholder="${esc(f.placeholder || '')}">${esc(v)}</textarea>${f.suggest ? `<select class="suggest" data-suggest-for="${id}"><option value="">اختر صيغة جاهزة…</option>${f.suggest.map((o) => `<option>${esc(o)}</option>`).join('')}</select>` : ''}`;
  else if (f.type === 'select') {
    const opts = [...f.options];
    if (v && !opts.includes(v)) opts.push(v);
    input = `<select id="${id}" name="${f.key}"><option value="">—</option>${opts.map((o) => `<option ${o === v ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
  } else if (f.type === 'student') {
    const cur = v ? records.find((r) => r.id === v) : null;
    input = `<div class="student-pick"><input id="${id}" name="${f.key}" list="studentList" autocomplete="off" placeholder="اكتب اسم الطالب أو رقمه" value="${esc(cur ? studentLabel(cur) : '')}" data-student-input>
      <button type="button" class="btn small" data-quick-student>طالب جديد</button></div>
      <datalist id="studentList">${students().map((s) => `<option value="${esc(studentLabel(s))}"></option>`).join('')}</datalist>`;
  } else {
    input = `<input id="${id}" name="${f.key}" type="${f.type}" value="${esc(v)}" placeholder="${esc(f.placeholder || '')}" ${f.suggest ? `list="dl_${f.key}" autocomplete="off"` : ''} ${f.type === 'number' ? 'min="0" inputmode="numeric"' : ''}>${sugg}`;
  }
  if (f.type === 'textarea') return `<div class="field${wide}"><div class="lbl-row"><label for="${id}">${esc(f.label)}${req}</label>${aiButton(f)}</div>${input}</div>`;
  return `<div class="field${wide}"><label for="${id}">${esc(f.label)}${req}</label>${input}</div>`;
}

function rowHTML(f, i, row) {
  return `<tr><td>${i + 1}</td>${f.cols.map((c, j) => `<td><input data-col="${j}" value="${esc(row[j] || '')}" aria-label="${esc(c)} ${i + 1}" ${j === 0 && f.suggest0 ? `list="dl_${f.key}_0"` : ''} ${/تاريخ/.test(c) ? 'type="date"' : ''}></td>`).join('')}</tr>`;
}

async function openEditor(drawerId, record = null, preset = {}) {
  const d = drawerById[drawerId];
  const data = record ? { ...record.data } : {};
  if (!record) d.fields.forEach((f) => { if (f.default === 'today') data[f.key] = today(); else if (f.default) data[f.key] = f.default; });
  Object.assign(data, preset);
  editing = { drawer: drawerId, record, pendingFiles: [], removedFiles: [] };
  $('#edDrawer').textContent = d.name;
  $('#edTitle').textContent = record ? recordTitle(record) : 'سجل جديد';
  $('#edBody').innerHTML = d.fields.map((f) => fieldHTML(f, data[f.key] ?? '', data)).join('');
  $('#edSummary').hidden = !d.caseForm || !record;
  $('#edDelete').hidden = !record;
  $('#edPrint').hidden = !record;
  await renderFiles();
  const dlg = $('#editor');
  if (!dlg.open) dlg.showModal();
  const first = $('#edBody input, #edBody select, #edBody textarea');
  if (first) first.focus();
}

async function renderFiles() {
  const saved = editing.record ? await DB.byIndex('files', 'recordId', editing.record.id) : [];
  const list = [
    ...saved.filter((f) => !editing.removedFiles.includes(f.id)).map((f) => ({ ...f, saved: true })),
    ...editing.pendingFiles,
  ];
  $('#fileList').innerHTML = list.map((f) => {
    const url = URL.createObjectURL(f.blob);
    return `<li><a href="${url}" target="_blank" rel="noopener" download="${esc(f.name)}">${esc(f.name)}</a><small>${fmtSize(f.size)}</small>
      <button type="button" class="icon-btn" data-remove-file="${f.id}" aria-label="إزالة ${esc(f.name)}">✕</button></li>`;
  }).join('');
}

function addFiles(fileList) {
  for (const file of fileList) {
    editing.pendingFiles.push({ id: uid(), name: file.name, type: file.type, size: file.size, blob: file });
  }
  renderFiles();
}

function readForm() {
  const d = drawerById[editing.drawer];
  const data = {};
  const body = $('#edBody');
  const radio = (name) => $(`input[name="${CSS.escape(name)}"]:checked`, body)?.value || '';
  const text = (name) => ($(`[name="${CSS.escape(name)}"]`, body)?.value || '').trim();
  for (const f of d.fields) {
    if (LAYOUT.has(f.type)) continue;
    if (f.type === 'radio') {
      const v = radio(f.key); if (v) data[f.key] = v;
      if (f.detail && text(f.key + '_d')) data[f.key + '_d'] = text(f.key + '_d');
      continue;
    }
    if (f.type === 'checks') {
      const v = [...body.querySelectorAll(`input[name="${CSS.escape(f.key)}"]:checked`)].map((x) => x.value);
      if (v.length) data[f.key] = v; continue;
    }
    if (f.type === 'yesnoTable' || f.type === 'scale') {
      const o = {};
      f.items.forEach((_, i) => {
        const v = radio(`${f.key}__${i}`);
        if (f.type === 'scale') { if (v) o[i] = Number(v); }
        else { const det = text(`${f.key}__${i}_d`); if (v || det) o[i] = { v, d: det }; }
      });
      if (Object.keys(o).length) data[f.key] = o; continue;
    }
    if (f.type === 'rows') {
      const rows = [...body.querySelectorAll(`[data-rows="${f.key}"] tbody tr`)].map((tr) => [...tr.querySelectorAll('input')].map((x) => x.value.trim()));
      while (rows.length && rows[rows.length - 1].every((c) => !c)) rows.pop();
      if (rows.length) data[f.key] = rows; continue;
    }
    const el = $(`[name="${f.key}"]`, body);
    let v = el ? el.value.trim() : '';
    if (f.type === 'student' && v) {
      const s = students().find((x) => studentLabel(x) === v) || (students().filter((x) => x.data.name === v).length === 1 ? students().find((x) => x.data.name === v) : null);
      if (!s) throw new Error(`اختر الطالب من القائمة المقترحة في حقل «${f.label}»`);
      v = s.id;
    }
    if (v !== '') data[f.key] = f.type === 'number' ? Number(v) : v;
  }
  return data;
}

async function saveEditor() {
  const d = drawerById[editing.drawer];
  let data;
  try { data = readForm(); } catch (e) { toast(e.message); return; }
  const missing = d.fields.find((f) => f.required && !data[f.key]);
  if (missing) { toast(`حقل «${missing.label}» مطلوب`); $('#f_' + missing.key).focus(); return; }
  const now = new Date().toISOString();
  const sf = d.fields.find((f) => f.type === 'student');
  const rec = editing.record
    ? { ...editing.record, data, updatedAt: now }
    : { id: uid(), drawer: d.id, data, createdAt: now, updatedAt: now };
  rec.studentId = sf ? data[sf.key] || null : null;
  await DB.put('records', rec);
  for (const id of editing.removedFiles) await DB.del('files', id);
  await Sync.markDeleted('files', editing.removedFiles);
  for (const f of editing.pendingFiles) await DB.put('files', { id: f.id, recordId: rec.id, name: f.name, type: f.type, size: f.size, blob: f.blob, addedAt: now });
  await load();
  const wasNew = !editing.record;
  closeEditor();
  toast(wasNew ? 'تم الحفظ في ' + d.name : 'تم حفظ التعديل');
  render();
  if (Sync.enabled()) Sync.run(Sync.state === 'needs-login');
}

async function deleteRecord() {
  const r = editing.record;
  const linked = r.drawer === 'students' ? records.filter((x) => x.studentId === r.id).length : 0;
  const msg = linked ? `سيُحذف هذا الطالب، ويبقى ${linked} سجلًا مرتبطًا به بلا اسم. هل تريد المتابعة؟` : 'حذف هذا السجل ومرفقاته نهائيًا؟';
  if (!confirm(msg)) return;
  const files = await DB.byIndex('files', 'recordId', r.id);
  for (const f of files) await DB.del('files', f.id);
  await DB.del('records', r.id);
  await Sync.markDeleted('records', [r.id]);
  await Sync.markDeleted('files', files.map((f) => f.id));
  await load();
  if (Sync.enabled()) Sync.run(Sync.state === 'needs-login');
  closeEditor();
  toast('تم الحذف');
  if (route.view === 'student' && route.id === r.id) go({ view: 'drawer', drawer: 'students' }); else render();
}

function closeEditor() { $('#editor').close(); editing = null; }

/* ---------- الطباعة والتصدير ---------- */
function printHead(title) {
  return `<div class="p-head"><span>${esc(settings.school || '')}</span><span>${esc(settings.year ? 'العام الدراسي ' + settings.year : '')}</span></div><h1>${esc(title)}</h1>`;
}
function printSign() {
  return `<div class="sign"><span>الأخصائي الاجتماعي: ${esc(settings.specialist || '................')}</span><span>التوقيع: ................</span></div>`;
}
function doPrint(html) {
  $('#printArea').innerHTML = html;
  window.print();
}
function recordDL(r) {
  const d = drawerById[r.drawer];
  return `<dl>${dataFields(d).filter((f) => r.data[f.key] !== undefined && r.data[f.key] !== '').map((f) => `<dt>${esc(f.label)}</dt><dd>${esc(displayValue(f, r.data[f.key]))}</dd>`).join('')}</dl>`;
}
function printRecord(r) { doPrint(printHead(drawerById[r.drawer].name) + recordDL(r) + printSign()); }
const CLASS_COL = { key: '__class', label: 'الصف / الشعبة', type: 'class' };
function withClass(fields) {
  const i = fields.findIndex((f) => f.type === 'student');
  return i < 0 ? fields : [...fields.slice(0, i + 1), CLASS_COL, ...fields.slice(i + 1)];
}
function cellValue(f, r) { return f.type === 'class' ? studentClass(r.studentId) : displayValue(f, r.data[f.key]); }
function printList(drawerId) {
  const d = drawerById[drawerId];
  const list = records.filter((r) => r.drawer === drawerId).sort((a, b) => recordDate(a).localeCompare(recordDate(b)));
  if (drawerId === 'students') list.sort(byClassName);
  const cols = withClass(dataFields(d).filter((f) => !['textarea', 'rows', 'scale', 'yesnoTable'].includes(f.type))).slice(0, 8);
  doPrint(printHead('سجل ' + d.name) + `<table><thead><tr><th>م</th>${cols.map((f) => `<th>${esc(f.label)}</th>`).join('')}</tr></thead><tbody>${list.map((r, i) => `<tr><td>${i + 1}</td>${cols.map((f) => `<td>${esc(cellValue(f, r))}</td>`).join('')}</tr>`).join('')}</tbody></table>` + printSign());
}
const box = (on) => on ? '☑' : '☐';
const dots = (v) => v ? `<span class="pv">${esc(v)}</span>` : '<span class="pv empty"></span>';
function caseStudentInfo(r) {
  const s = records.find((x) => x.id === r.studentId);
  return { name: s ? s.data.name : '', cls: s ? classOf(s) : '', no: s ? s.data.studentNo || '' : '', sd: s ? s.data : {} };
}
function printCase(r) {
  const d = drawerById.cases, v = r.data, info = caseStudentInfo(r);
  const pick = (k) => v[k] ?? (d.fields.find((f) => f.key === k)?.from ? info.sd[d.fields.find((f) => f.key === k).from] : '');
  let html = `<style>@page { size: A4 portrait; margin: 12mm; }</style>
    <div class="cs-head"><div class="cs-title">استمارة دراسة حالة طالب للصفوف (5-12)</div><div class="cs-secret">سري</div></div>`;
  const line = (label, val) => `<div class="pl"><b>${esc(label)}:</b> ${dots(val)}</div>`;
  for (const f of d.fields) {
    if (['status', 'nextFollow', 'closing', 'summaryDesc', 'summaryServices'].includes(f.key)) continue;
    if (f.type === 'section') { if (/ملخص|متابعة الملف/.test(f.label)) continue; html += `<div class="cs-sec">${esc(f.label)}</div>`; continue; }
    if (f.type === 'sub') { html += `<div class="cs-sub">${esc(f.label)}</div>`; continue; }
    const val = pick(f.key);
    if (f.key === 'student') { html += line('اسم الطالب', info.name) + line('الصف / الفصل', info.cls); continue; }
    if (f.key === 'brothers') { html += `<div class="pl"><b>عدد الإخوة:</b> ذكور ( ${esc(v.brothers ?? '')} ) إناث ( ${esc(v.sisters ?? '')} )</div>`; continue; }
    if (f.key === 'sisters') continue;
    if (f.type === 'radio' || f.type === 'checks') {
      const sel = f.type === 'checks' ? (val || []) : [val];
      html += `<div class="pl"><b>${esc(f.label)}:</b> <span class="opts">${f.options.map((o) => `<span>${box(sel.includes(o))} ${esc(o)}</span>`).join('')}</span>${f.detail && v[f.key + '_d'] ? ` (${esc(v[f.key + '_d'])})` : ''}</div>`;
      continue;
    }
    if (f.type === 'yesnoTable') {
      const o = val || {};
      html += `<div class="pl"><b>${esc(f.label)}:</b></div><table class="pt"><thead><tr><th>م</th><th>${esc(f.head)}</th><th>نعم</th><th>لا</th><th>في حالة الإجابة بنعم، تذكر</th></tr></thead><tbody>${f.items.map((it, i) => `<tr><td>${i + 1}</td><td class="tl">${esc(it)}</td><td>${o[i]?.v === 'نعم' ? '✓' : ''}</td><td>${o[i]?.v === 'لا' ? '✓' : ''}</td><td class="tl">${esc(o[i]?.d || '')}</td></tr>`).join('')}</tbody></table>`;
      continue;
    }
    if (f.type === 'scale') {
      const o = val || {};
      html += `<div class="pl"><b>${esc(f.label)}:</b> <small>(${esc(f.low)} 1 ← 10 ${esc(f.high)})</small></div><table class="pt"><thead><tr><th>م</th><th>${esc(f.head)}</th><th>الدرجة</th></tr></thead><tbody>${f.items.map((it, i) => `<tr><td>${i + 1}</td><td class="tl">${esc(it)}</td><td>${esc(o[i] ?? '')}</td></tr>`).join('')}</tbody></table>`;
      continue;
    }
    if (f.type === 'rows') {
      const rows = val || [];
      const n = Math.max(f.count || 1, rows.length);
      html += `<div class="pl"><b>${esc(f.label)}:</b></div><table class="pt"><thead><tr><th>م</th>${f.cols.map((c) => `<th>${esc(c)}</th>`).join('')}</tr></thead><tbody>${Array.from({ length: n }, (_, i) => `<tr><td>${i + 1}</td>${f.cols.map((c, j) => `<td class="tl">${esc(/تاريخ/.test(c) && rows[i]?.[j] ? fmtDate(rows[i][j]) : rows[i]?.[j] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
      continue;
    }
    if (f.type === 'textarea') { html += `<div class="pl"><b>${esc(f.label)}:</b></div><div class="pbox">${esc(val || '')}</div>`; continue; }
    html += line(f.label, displayValue(f, val));
  }
  html += `<div class="sign"><span>اسم الأخصائي الاجتماعي: ${esc(settings.specialist || '................')}</span><span>التوقيع: ................</span></div>`;
  doPrint(`<div class="case-print">${html}</div>`);
}
function caseSummaryRow(r, i) {
  const v = r.data, info = caseStudentInfo(r);
  const services = v.summaryServices || [ (v.programs || []).join('، '), v.recommendations ].filter(Boolean).join(' — ');
  const code = info.no ? `<span class="digits">${[...info.no].map((c) => `<i>${esc(c)}</i>`).join('')}</span>` : '';
  return `<tr><td>${i + 1}</td><td>${code}</td><td>${esc(info.cls)}</td><td class="tl">${esc(v.summaryDesc || v.description || '')}</td><td>${esc((v.classification || []).join('، '))}</td><td class="tl">${esc(services)}</td></tr>`;
}
function printSummary(list) {
  const logo = (k) => settings[k] ? `<img src="${settings[k]}" alt="">` : '';
  doPrint(`<style>@page { size: A4 landscape; margin: 12mm; }</style>
    <div class="sum-head"><div>${logo('logoRight')}</div><div class="sum-title"><mark>نموذج ملخص للحالات الفردية بين الأخصائي الاجتماعي والمشرف فقط</mark></div><div>${logo('logoLeft')}</div></div>
    <div class="sum-meta"><b>اسم المدرسة:</b> ${esc(settings.school || '..............................')}<br><b>اسم الأخصائي:</b> ${esc(settings.specialist || '..............................')}</div>
    <table class="pt sum"><thead><tr><th style="width:3%">م</th><th style="width:20%">رمز الحالة</th><th style="width:6%">الصف</th><th style="width:27%">وصف الحالة</th><th style="width:12%">تصنيف الحالة</th><th>الخدمات المقدمة / ملاحظات</th></tr></thead>
    <tbody>${list.map(caseSummaryRow).join('')}</tbody></table>`);
}
function printForm(drawerId) {
  const d = drawerById[drawerId];
  const list = records.filter((r) => r.drawer === drawerId).sort((a, b) => {
    const sa = records.find((x) => x.id === a.studentId), sb = records.find((x) => x.id === b.studentId);
    return (sa && sb) ? byClassName(sa, sb) : 0;
  });
  const year = settings.year ? `للعام الدراسي ${esc(settings.year)}م` : '';
  doPrint(`<style>@page { size: A4 landscape; margin: 14mm; }</style>
    <div class="form-head"><div class="fh-school">${esc(settings.school || '')}</div>
      <div class="fh-title"><b>سجل الرعاية الطلابية</b><b>الرعاية ${esc(d.form)}</b><b>${year}</b></div><div></div></div>
    <table class="form-table"><thead><tr><th style="width:4%">م</th><th style="width:26%">اسم الطالب</th><th style="width:15%">الحالة</th><th style="width:9%">الصف</th><th>الرعاية المقدمة له</th></tr></thead>
    <tbody>${list.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(studentName(r.studentId))}</td><td>${esc(r.data.condition || '')}</td><td>${esc(studentClass(r.studentId))}</td><td>${esc(r.data.care || '')}</td></tr>`).join('')}</tbody></table>
    <div class="form-sign"><div><b>يعتمد الأخصائي الاجتماعي</b><br><b>يعتمد المشرف</b></div><div><b>يعتمد مدير المدرسة</b></div></div>`);
}
function printStudent(id) {
  const s = records.find((r) => r.id === id);
  const linked = records.filter((r) => r.studentId === id).sort((a, b) => recordDate(a).localeCompare(recordDate(b)));
  doPrint(printHead('الملف الشامل للطالب: ' + s.data.name) + recordDL(s) +
    linked.map((r) => `<h2 style="margin-top:22px;border-top:1px solid #999;padding-top:8px">${esc(drawerById[r.drawer].name)} — ${esc(fmtDate(recordDate(r)))}</h2>${recordDL(r)}`).join('') + printSign());
}
function download(name, content, type) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
function exportCSV(drawerId) {
  const d = drawerById[drawerId];
  const list = records.filter((r) => r.drawer === drawerId);
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const cols = withClass(dataFields(d).filter((f) => !['scale', 'yesnoTable'].includes(f.type)));
  const rows = [cols.map((f) => cell(f.label)).join(',')]
    .concat(list.map((r) => cols.map((f) => cell(cellValue(f, r))).join(',')));
  download(`${d.name} - ${today()}.csv`, '﻿' + rows.join('\r\n'), 'text/csv;charset=utf-8');
}

/* ---------- النسخ الاحتياطي ---------- */
const blobToB64 = (b) => new Promise((res) => { const r = new FileReader(); r.onload = () => res(r.result.split(',')[1]); r.readAsDataURL(b); });
async function backup() {
  toast('جارٍ تجهيز النسخة…');
  const files = await DB.all('files');
  const packed = [];
  for (const f of files) packed.push({ id: f.id, recordId: f.recordId, name: f.name, type: f.type, size: f.size, addedAt: f.addedAt, data: await blobToB64(f.blob) });
  const out = { app: 'akhsaai', version: APP_VERSION, exportedAt: new Date().toISOString(), settings: { ...settings, lastBackup: null }, records, files: packed };
  download(`نسخة خزانة الأخصائي ${today()}.json`, JSON.stringify(out), 'application/json');
  settings.lastBackup = new Date().toISOString();
  await saveSettings();
  toast('نُزّلت النسخة. احفظها في Google Drive أو فلاش.');
  render();
}
async function restore(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { toast('الملف غير صالح'); return; }
  if (data.app !== 'akhsaai' || !Array.isArray(data.records)) { toast('هذا الملف ليس نسخة من خزانة الأخصائي'); return; }
  const replace = data.mode === 'merge' ? false : confirm(`النسخة تحتوي ${data.records.length} سجلًا.\n\nموافق = استبدال كل البيانات الحالية بالنسخة\nإلغاء = دمج النسخة مع البيانات الحالية`);
  if (replace) { await DB.clear('records'); await DB.clear('files'); }
  toast('جارٍ الإدخال…');
  const remap = {};
  if (!replace) {
    const byNo = new Map(students().filter((s) => s.data.studentNo).map((s) => [s.data.studentNo, s]));
    for (const r of data.records) {
      if (r.drawer !== 'students' || !r.data.studentNo) continue;
      const cur = byNo.get(r.data.studentNo);
      if (cur && cur.id !== r.id) remap[r.id] = cur.id;
    }
  }
  for (const r of data.records) {
    if (remap[r.id]) continue;
    if (r.studentId && remap[r.studentId]) {
      const old = r.studentId; r.studentId = remap[old];
      for (const k of Object.keys(r.data)) if (r.data[k] === old) r.data[k] = remap[old];
    }
    await DB.put('records', r);
  }
  if (!replace && data.settings) {
    for (const k of ['school', 'year']) if (!settings[k] && data.settings[k]) settings[k] = data.settings[k];
    await saveSettings();
  }
  for (const f of data.files || []) {
    const bin = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
    await DB.put('files', { id: f.id, recordId: f.recordId, name: f.name, type: f.type, size: f.size, addedAt: f.addedAt, blob: new Blob([bin], { type: f.type }) });
  }
  if (replace && data.settings) { settings = { ...settings, ...data.settings, lastBackup: settings.lastBackup }; await saveSettings(); }
  await load();
  toast('تم الاسترجاع');
  go({ view: 'home' });
  Sync.schedule();
}

/* ---------- متفرقات ---------- */
function shrinkImage(url, max = 500) {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      res(c.toDataURL('image/png'));
    };
    img.onerror = () => res(url);
    img.src = url;
  });
}
// الضغط على خيار محدد مسبقًا يلغي تحديده
let radioWas = null;
document.addEventListener('pointerdown', (e) => { const r = e.target.closest('label.choice')?.querySelector('input[type=radio]') || (e.target.matches?.('input[type=radio]') ? e.target : null); radioWas = r && r.checked ? r : null; });
document.addEventListener('click', (e) => {
  const r = e.target.matches?.('input[type=radio]') ? e.target : null;
  if (r && radioWas === r) { r.checked = false; radioWas = null; }
});
let toastTimer;
function toast(msg, action) {
  const t = $('#toast');
  t.innerHTML = esc(msg) + (action ? ` <button>${esc(action.label)}</button>` : '');
  if (action) t.querySelector('button').onclick = action.run;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), action ? 15000 : 3200);
}
function applyTheme() {
  if (settings.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', settings.theme);
}
async function showPersist() {
  const el = $('#persistState');
  if (!el) return;
  const p = await navigator.storage.persisted();
  el.textContent = p ? 'التخزين محمي من المسح التلقائي.' : 'تنبيه: كروم قد يمسح البيانات عند امتلاء القرص. ثبّت التطبيق على الجهاز لحمايتها.';
}
function pickDrawer() {
  $('#pickerList').innerHTML = DRAWERS.map((d) => `<button class="btn" data-new="${d.id}">${esc(d.name)}</button>`).join('');
  $('#picker').showModal();
}

/* ---------- الأحداث ---------- */
document.addEventListener('click', async (e) => {
  const addRow = e.target.closest('[data-add-row]');
  if (addRow) { const f = drawerById[editing.drawer].fields.find((x) => x.key === addRow.dataset.addRow); const tb = $(`[data-rows="${f.key}"] tbody`); tb.insertAdjacentHTML('beforeend', rowHTML(f, tb.children.length, [])); return; }
  const t = e.target.closest('[data-go],[data-drawer],[data-open],[data-new],[data-student],[data-action],[data-close],[data-remove-file],[data-quick-student]');
  if (!t) return;
  if (t.dataset.go) go({ view: t.dataset.go });
  else if (t.dataset.drawer) go({ view: 'drawer', drawer: t.dataset.drawer });
  else if (t.dataset.student) go({ view: 'student', id: t.dataset.student });
  else if (t.dataset.open) {
    const r = records.find((x) => x.id === t.dataset.open);
    if (!r) return;
    if (r.drawer === 'students' && route.view !== 'student' && !t.matches('.btn')) go({ view: 'student', id: r.id });
    else openEditor(r.drawer, r);
  } else if (t.dataset.new) {
    if ($('#picker').open) $('#picker').close();
    const preset = route.view === 'student' ? studentPreset(t.dataset.new) : {};
    openEditor(t.dataset.new, null, preset);
  } else if (t.dataset.removeFile) {
    const id = t.dataset.removeFile;
    const p = editing.pendingFiles.findIndex((f) => f.id === id);
    if (p > -1) editing.pendingFiles.splice(p, 1); else editing.removedFiles.push(id);
    renderFiles();
  } else if (t.hasAttribute('data-quick-student')) {
    const name = prompt('اسم الطالب الجديد:');
    if (!name || !name.trim()) return;
    const now = new Date().toISOString();
    const s = { id: uid(), drawer: 'students', data: { name: name.trim() }, studentId: null, createdAt: now, updatedAt: now };
    await DB.put('records', s);
    records.push(s);
    const inp = t.previousElementSibling;
    $('#studentList').insertAdjacentHTML('beforeend', `<option value="${esc(studentLabel(s))}"></option>`);
    inp.value = studentLabel(s);
    renderCabinet();
    Sync.schedule();
    toast('أُضيف الطالب. أكمل بياناته لاحقًا من «سجل طلاب المدرسة».');
  } else if (t.hasAttribute('data-close')) t.closest('dialog').close();
  else if (t.dataset.action) {
    const a = t.dataset.action;
    if (a === 'backup') backup();
    else if (a === 'csv') exportCSV(route.drawer);
    else if (a === 'printList') printList(route.drawer);
    else if (a === 'printForm') printForm(route.drawer);
    else if (a === 'printSummary') printSummary(currentList());
    else if (a === 'printStudent') printStudent(t.dataset.id);
    else if (a === 'saveSettings') {
      settings.school = $('#sSchool').value.trim();
      settings.specialist = $('#sSpec').value.trim();
      settings.year = $('#sYear').value.trim();
      settings.theme = $('#sTheme').value;
      settings.profileUpdatedAt = new Date().toISOString();
      await saveSettings(); applyTheme(); toast('حُفظت الإعدادات'); render(); Sync.schedule();
    }
    else if (a === 'syncNow') Sync.run(true);
    else if (a === 'syncOn') {
      const cid = $('#sClient');
      if (cid) { settings.googleClientId = cid.value.trim(); await saveSettings(); }
      await Sync.enable(); render(); Sync.init();
    }
    else if (a === 'syncOff') Sync.disable();
    else if (a === 'aiSave') { const k = $('#sAiKey').value.trim(); if (!/^sk-ant-/.test(k)) { toast('المفتاح يبدأ عادةً بـ sk-ant-'); return; } AI.setKey(k); render(); toast('حُفظ المفتاح في هذا الجهاز'); }
    else if (a === 'aiRemove') { if (confirm('حذف مفتاح Claude من هذا الجهاز؟')) { AI.setKey(''); AI.client = null; render(); } }
    else if (a === 'aiTest') { t.disabled = true; try { const r = await AI.test(); toast('الاتصال يعمل: ' + r); } catch (err) { toast(AI.explain(err)); } finally { t.disabled = false; } }
    else if (a === 'rmLogo') { delete settings[t.dataset.k]; await saveSettings(); render(); }
  }
});
function studentPreset(drawerId) {
  const sf = drawerById[drawerId].fields.find((f) => f.type === 'student');
  return sf ? { [sf.key]: route.id } : {};
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.target.matches('.card')) e.target.click();
  if ((e.ctrlKey || e.metaKey) && e.key === 's' && $('#editor').open) { e.preventDefault(); saveEditor(); }
});
document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.matches('[data-filter]')) { route.filter = { ...(route.filter || {}), [t.dataset.filter]: t.value }; render(); }
  else if (t.matches('[data-filter-student]')) { route.student = t.value || null; render(); }
  else if (t.matches('[data-add-for]') && t.value) { openEditor(t.value, null, studentPreset(t.value)); t.value = ''; }
  else if (t.matches('[data-action-file="restore"]') && t.files[0]) restore(t.files[0]);
  else if (t.matches('[data-action-file="import"]') && t.files[0]) { Importer.open(t.files[0]); t.value = ''; }
  else if (t.id === 'fileInput') { addFiles(t.files); t.value = ''; }
  else if (t.matches('[data-student-input]') && editing) {
    const s = students().find((x) => studentLabel(x) === t.value.trim());
    if (s) for (const f of drawerById[editing.drawer].fields) {
      if (!f.from || !s.data[f.from]) continue;
      const el = $(`[name="${f.key}"]`, $('#edBody'));
      if (el && !el.value) el.value = s.data[f.from];
    }
  }
  else if (t.matches('[data-logo]') && t.files[0]) {
    const fr = new FileReader();
    fr.onload = async () => { settings[t.dataset.logo] = await shrinkImage(fr.result); await saveSettings(); render(); toast('حُفظ الشعار'); };
    fr.readAsDataURL(t.files[0]);
  }
  else if (t.matches('[data-suggest-for]') && t.value) { $('#' + t.dataset.suggestFor).value = t.value; t.value = ''; }
});
let qTimer;
document.addEventListener('input', (e) => {
  if (e.target.matches('[data-filter-q]')) {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { route.q = e.target.value; const pos = e.target.selectionStart; render(); const el = $('[data-filter-q]'); el.focus(); el.setSelectionRange(pos, pos); }, 250);
  } else if (e.target.id === 'globalSearch') {
    clearTimeout(qTimer);
    const q = e.target.value.trim();
    qTimer = setTimeout(() => { if (q) { route = { view: 'search', q }; render(); } else go({ view: 'home' }); }, 250);
  }
});
$('#impGo').addEventListener('click', () => Importer.run());
$('#editorForm').addEventListener('submit', (e) => { e.preventDefault(); saveEditor(); });
$('#edDelete').addEventListener('click', deleteRecord);
$('#edPrint').addEventListener('click', () => {
  try {
    const rec = { ...editing.record, data: readForm() };
    if (drawerById[editing.drawer].caseForm) printCase(rec); else printRecord(rec);
  } catch (e) { toast(e.message); }
});
$('#edSummary').addEventListener('click', () => { try { printSummary([{ ...editing.record, data: readForm() }]); } catch (e) { toast(e.message); } });
$('#quickAdd').addEventListener('click', () => {
  if (route.view === 'drawer') openEditor(route.drawer, null);
  else pickDrawer();
});
$('#editor').addEventListener('close', () => { editing = null; });
const attachZone = $('.attach');
['dragenter', 'dragover'].forEach((ev) => attachZone.addEventListener(ev, (e) => { e.preventDefault(); attachZone.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => attachZone.addEventListener(ev, (e) => { e.preventDefault(); attachZone.classList.remove('drag'); }));
attachZone.addEventListener('drop', (e) => { if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });

/* ---------- التحديث التلقائي والتثبيت ---------- */
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    reg.update();
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) {
          toast('وصل تحديث جديد للتطبيق', { label: 'تحديث الآن', run: () => location.reload() });
        }
      });
    });
  }).catch(() => {});
}

(async function start() {
  try {
    await DB.open();
    await load();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    render();
    Sync.init();
  } catch (err) {
    $('#view').innerHTML = `<p class="notice">تعذّر فتح قاعدة البيانات في هذا المتصفح: ${esc(err.message)}</p>`;
  }
})();
