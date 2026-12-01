/* استيراد قائمة طلاب المدرسة من ملف Excel أو CSV — يجري كله داخل جهاز المستخدم. */
'use strict';

const IMPORT_FIELDS = [
  { key: 'name', label: 'اسم الطالب', required: true, hints: ['اسم الطالب', 'الاسم', 'اسم', 'name'] },
  { key: 'guardianPhone', label: 'هاتف ولي الأمر', hints: ['هاتف', 'جوال', 'نقال', 'تلفون', 'phone', 'mobile'] },
  { key: 'studentNo', label: 'رقم الطالب / الرقم المدني', hints: ['الرقم المدني', 'رقم الطالب', 'رقم مدني', 'الرقم', 'رقم', 'civil', 'id'] },
  { key: 'grade', label: 'الصف', hints: ['الصف', 'صف', 'grade', 'class'] },
  { key: 'section', label: 'الشعبة', hints: ['الشعبة', 'شعبة', 'الفصل', 'section'] },
  { key: 'guardian', label: 'اسم ولي الأمر', hints: ['ولي الأمر', 'ولي الامر', 'ولي امر', 'guardian'] },
  { key: 'birth', label: 'تاريخ الميلاد', hints: ['الميلاد', 'birth'] },
];
const AR_DIGITS = '٠١٢٣٤٥٦٧٨٩';
const toLatin = (s) => String(s ?? '').replace(/[٠-٩]/g, (d) => AR_DIGITS.indexOf(d)).trim();

const Importer = {
  rows: [], header: [], map: {}, file: null, sheets: null,

  async open(file) {
    this.file = file;
    try {
      if (/\.csv$/i.test(file.name)) this.setTable(parseCSV(await file.text()));
      else {
        toast('جارٍ قراءة الملف…');
        await loadScript('vendor/xlsx.full.min.js');
        const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
        this.sheets = wb;
        const score = (n) => { const rows = XLSX.utils.sheet_to_json(wb.Sheets[n], { header: 1, defval: '' }); return rows.slice(0, 15).some((r) => r.some((c) => /اسم|name/i.test(String(c)))) ? rows.length : 0; };
        this.sheetName = [...wb.SheetNames].sort((a, b) => score(b) - score(a))[0];
        this.setTable(XLSX.utils.sheet_to_json(wb.Sheets[this.sheetName], { header: 1, defval: '', raw: true }));
      }
    } catch (e) {
      toast('تعذّرت قراءة الملف' + (navigator.onLine ? '' : '، قراءة ملفات Excel تحتاج اتصالًا بالإنترنت أول مرة'));
      return;
    }
    this.render();
    $('#importer').showModal();
  },

  setTable(table) {
    table = table.filter((r) => r.some((c) => String(c).trim() !== ''));
    let h = table.findIndex((r) => r.slice(0, 30).some((c) => /اسم|name/i.test(String(c))));
    if (h < 0 || h > 15) h = 0;
    this.header = table[h].map((c, i) => String(c).trim() || `العمود ${i + 1}`);
    this.rows = table.slice(h + 1);
    this.guess();
  },

  guess() {
    this.map = {};
    const used = new Set();
    for (const f of IMPORT_FIELDS) {
      let best = -1;
      for (const hint of f.hints) {
        best = this.header.findIndex((c, i) => !used.has(i) && c.toLowerCase().includes(hint.toLowerCase())
          && !(f.key === 'studentNo' && /هاتف|جوال|نقال|تلفون|phone/i.test(c))
          && !(f.key === 'guardian' && /هاتف|جوال|نقال|تلفون|phone/i.test(c)));
        if (best > -1) break;
      }
      if (best > -1) { this.map[f.key] = best; used.add(best); }
    }
  },

  build() {
    const out = [];
    for (const row of this.rows) {
      const get = (k) => (this.map[k] === undefined || this.map[k] === '' ? '' : row[this.map[k]]);
      const name = String(get('name')).replace(/\s+/g, ' ').trim();
      if (!name) continue;
      const data = { name };
      let { grade, section } = normGrade(get('grade'));
      let sec = toLatin(get('section'));
      const sm = sec.match(/^(\d+)\s*[\/\-]\s*(\w+)$/);
      if (sm) { if (!grade) grade = GRADES[Number(sm[1]) - 1]; sec = sm[2]; }
      if (sec) section = sec;
      if (grade) data.grade = grade;
      if (section) data.section = section;
      const no = toLatin(get('studentNo')); if (no) data.studentNo = no;
      const ph = toLatin(get('guardianPhone')).replace(/\.0$/, ''); if (ph) data.guardianPhone = ph;
      const g = String(get('guardian')).trim(); if (g) data.guardian = g;
      const b = normDate(get('birth')); if (b) data.birth = b;
      out.push(data);
    }
    return out;
  },

  render() {
    const opts = (sel) => `<option value="">— لا يوجد —</option>` + this.header.map((c, i) => `<option value="${i}" ${sel === i ? 'selected' : ''}>${esc(c)}</option>`).join('');
    const sheetSel = this.sheets && this.sheets.SheetNames.length > 1
      ? `<div class="field"><label for="impSheet">الورقة</label><select id="impSheet">${this.sheets.SheetNames.map((n) => `<option ${n === this.sheetName ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select></div>` : '';
    const built = this.build();
    const existing = students();
    const keyOf = (d) => d.studentNo ? 'n:' + d.studentNo : 'm:' + d.name + '|' + (d.grade || '');
    const have = new Set(existing.map((s) => keyOf(s.data)));
    const dup = built.filter((d) => have.has(keyOf(d))).length;
    $('#impBody').innerHTML = `
      <p class="hint" style="margin:0 0 12px">الملف: ${esc(this.file.name)}. طابق كل حقل بالعمود المقابل له في ملفك؛ حاولت أخمّنها، فراجعها.</p>
      <div class="ed-body" style="padding:0">${sheetSel}${IMPORT_FIELDS.map((f) => `<div class="field"><label for="imp_${f.key}">${esc(f.label)}${f.required ? ' <span class="req">*</span>' : ''}</label><select id="imp_${f.key}" data-imp="${f.key}">${opts(this.map[f.key])}</select></div>`).join('')}</div>
      <h3 style="font-size:1rem;margin:18px 0 6px">معاينة (${built.length} طالبًا${dup ? `، منهم ${dup} موجودون مسبقًا` : ''})</h3>
      <div class="imp-preview"><table><thead><tr><th>الاسم</th><th>الصف</th><th>الشعبة</th><th>الرقم</th><th>هاتف ولي الأمر</th></tr></thead>
      <tbody>${built.slice(0, 6).map((d) => `<tr><td>${esc(d.name)}</td><td>${esc(d.grade || '')}</td><td>${esc(d.section || '')}</td><td>${esc(d.studentNo || '')}</td><td>${esc(d.guardianPhone || '')}</td></tr>`).join('')}</tbody></table></div>
      ${dup ? `<div class="field" style="margin-top:14px"><label for="impDup">الطلاب الموجودون مسبقًا</label><select id="impDup"><option value="update">حدّث بياناتهم من الملف</option><option value="skip">اتركهم كما هم</option></select></div>` : ''}`;
    $('#impGo').textContent = `استيراد ${built.length - (dup && $('#impDup')?.value === 'skip' ? dup : 0)} طالب`;
    $('#impGo').disabled = !built.length;
  },

  async run() {
    const built = this.build();
    const mode = $('#impDup')?.value || 'update';
    const existing = students();
    const byNo = new Map(existing.filter((s) => s.data.studentNo).map((s) => [s.data.studentNo, s]));
    const byName = new Map(existing.map((s) => [s.data.name + '|' + (s.data.grade || ''), s]));
    const now = new Date().toISOString();
    let added = 0, updated = 0;
    for (const d of built) {
      const cur = (d.studentNo && byNo.get(d.studentNo)) || byName.get(d.name + '|' + (d.grade || ''));
      if (cur) {
        if (mode === 'skip') continue;
        await DB.put('records', { ...cur, data: { ...cur.data, ...d }, updatedAt: now });
        updated++;
      } else {
        await DB.put('records', { id: d.studentNo ? 'stu-' + d.studentNo : uid(), drawer: 'students', data: d, studentId: null, createdAt: now, updatedAt: now });
        added++;
      }
    }
    $('#importer').close();
    await load();
    go({ view: 'drawer', drawer: 'students' });
    toast(`أُضيف ${added} طالبًا${updated ? ` وحُدّثت بيانات ${updated}` : ''}`);
    if (Sync.enabled()) Sync.run(Sync.state === 'needs-login');
  },
};

function normGrade(v) {
  let s = toLatin(v).replace(/الصف|صف/g, '').trim();
  let section = '';
  const m = s.match(/^(.+?)\s*[\/\-\\]\s*(.+)$/);
  if (m) { s = m[1].trim(); section = m[2].trim(); }
  if (/^\d+$/.test(s)) { const n = Number(s); return { grade: GRADES[n - 1] || s, section }; }
  const hit = [...GRADES].sort((a, b) => b.length - a.length).find((g) => s.includes(g) || s.includes(g.replace(/^ال/, '')));
  return { grade: hit || s, section };
}
function normDate(v) {
  if (!v) return '';
  if (v instanceof Date && !isNaN(v)) return new Date(v.getTime() - v.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const s = toLatin(v);
  let m = s.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
  if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return '';
}
function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/)[0];
  const delim = [',', ';', '\t'].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows = []; let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === delim) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}
function loadScript(src) {
  return new Promise((res, rej) => {
    if (document.querySelector(`script[src="${src}"]`)) return res();
    const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s);
  });
}

document.addEventListener('change', (e) => {
  if (e.target.matches('[data-imp]')) { Importer.map[e.target.dataset.imp] = e.target.value === '' ? '' : Number(e.target.value); Importer.render(); }
  else if (e.target.id === 'impSheet') {
    Importer.sheetName = e.target.value;
    Importer.setTable(XLSX.utils.sheet_to_json(Importer.sheets.Sheets[e.target.value], { header: 1, defval: '', raw: true }));
    Importer.render();
  } else if (e.target.id === 'impDup') Importer.render();
});
