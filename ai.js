/* مساعد الصياغة: يعيد صياغة ما يكتبه الأخصائي بفصحى مهنية، أو يقترح نصًّا من بيانات الاستمارة.
   - بمفتاح Claude API: يرسل الطلب من المتصفح مباشرة، والمفتاح محفوظ في هذا الجهاز فقط.
   - بدون مفتاح: ينسخ طلبًا جاهزًا للصقه في تطبيق Claude.
   قبل أي إرسال: يُحذف اسم الطالب والأرقام الطويلة، ولا تُرسل بيانات الاتصال والأسماء. */
'use strict';

const AI_MODEL = 'claude-opus-5-5';
const AI_KEY_STORE = 'akhsaai.aiKey';
// حقول لا تُرسل أبدًا لأنها تعريفية
const AI_PRIVATE = new Set(['student', 'birth', 'residence', 'guardian', 'mobile', 'homePhone', 'workPhone', 'emergency', 'motherName', 'fatherName', 'illnessPerson', 'guardianPhone', 'studentNo']);

const AI = {
  key() { try { return localStorage.getItem(AI_KEY_STORE) || ''; } catch { return ''; } },
  setKey(k) { try { if (k) localStorage.setItem(AI_KEY_STORE, k); else localStorage.removeItem(AI_KEY_STORE); } catch {} },
  client: null,

  async getClient() {
    await loadScript('vendor/anthropic-sdk.min.js');
    if (!this.client || this.client.apiKey !== this.key()) {
      this.client = new window.Anthropic({ apiKey: this.key(), dangerouslyAllowBrowser: true, maxRetries: 2 });
    }
    return this.client;
  },

  /* إخفاء ما يعرّف الطالب */
  scrub(text, names) {
    let t = String(text || '');
    for (const n of names) {
      if (!n) continue;
      const parts = n.split(/\s+/).filter((p) => p.length > 2 && p !== 'بن' && p !== 'بنت');
      t = t.split(n).join('الطالب');
      // الاسم الأول والأخير منفردين
      for (const p of [parts[0], parts[parts.length - 1]]) if (p) t = t.replace(new RegExp(`(^|[\\s،.:])${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[\\s،.:])`, 'g'), '$1الطالب');
    }
    return t.replace(/[0-9٠-٩]{7,}/g, '[رقم]');
  },

  /* سياق الاستمارة بلا بيانات تعريفية */
  context(drawerId, data, exceptKey) {
    const d = drawerById[drawerId];
    const s = data.student ? records.find((r) => r.id === data.student) : null;
    const names = [s?.data.name, data.guardian, data.motherName, data.fatherName].filter(Boolean);
    const lines = [];
    if (s) lines.push(`الصف: ${s.data.grade || ''}`);
    for (const f of d.fields) {
      if (LAYOUT.has(f.type) || AI_PRIVATE.has(f.key) || f.key === exceptKey) continue;
      const v = data[f.key];
      if (v === undefined || v === '' || v === null) continue;
      let txt = '';
      if (f.type === 'scale') {
        txt = f.items.map((it, i) => (v[i] ? `${it}: ${v[i]}/10` : '')).filter(Boolean).join('؛ ');
        if (txt) txt += ` (${f.warn === 'below' ? 'أقل من 5 يدل على صعوبة' : 'أكثر من 5 يدل على مشكلة'})`;
      } else if (f.type === 'yesnoTable') {
        txt = f.items.map((it, i) => (v[i]?.v === 'نعم' ? `${it}${v[i].d ? ` (${v[i].d})` : ''}` : '')).filter(Boolean).join('؛ ');
      } else if (f.type === 'rows') {
        txt = v.map((r) => r.filter(Boolean).join(' – ')).filter(Boolean).join('؛ ');
      } else txt = displayValue(f, v);
      if (f.detail && data[f.key + '_d']) txt += ` (${data[f.key + '_d']})`;
      if (txt) lines.push(`${f.label}: ${txt}`);
    }
    return { text: this.scrub(lines.join('\n'), names), names };
  },

  system() {
    return [
      'أنت مساعد صياغة لأخصائي اجتماعي مدرسي في سلطنة عُمان، يكتب في ملفات الطلاب الرسمية.',
      'اكتب بالعربية الفصحى بلغة مهنية واضحة موجزة تشبه لغة التقارير المدرسية، ولا تستعمل العامية.',
      'لا تضف أي معلومة أو واقعة أو رقم غير موجود في ما يُعطى لك. إذا احتاج النص معلومة ناقصة فاكتب مكانها [يُستكمل].',
      'الأخصائي المدرسي لا يصدر تشخيصًا طبيًا أو نفسيًا إكلينيكيًا؛ صغ الاستنتاجات بصيغة «تقدير مبدئي» أو «تشير المعطيات إلى».',
      'اشر إلى الطالب بلفظ «الطالب» فقط، ولا تخترع اسمًا.',
      'أعد النص النهائي للخانة فقط، دون مقدمة أو شرح أو عناوين أو علامات تنسيق (لا نجوم ولا #). استعمل ترقيمًا بسيطًا (1- 2- 3-) فقط إذا كانت الخانة تطلب بنودًا.',
      'إذا ظهر في المعطيات مؤشر على إيذاء أو إساءة أو خطر على سلامة الطالب، فأضف في آخر النص سطرًا يبدأ بـ «تنبيه:» يذكّر بوجوب رفع الأمر لإدارة المدرسة والجهة المختصة وفق لوائح الحماية.',
    ].join('\n');
  },

  prompt(drawerId, field, current, ctx) {
    const d = drawerById[drawerId];
    const task = current
      ? `أعد صياغة ما كتبه الأخصائي في خانة «${field.label}» صياغة مهنية، مع الحفاظ على معناه كاملًا.`
      : `اكتب مسودة لخانة «${field.label}» اعتمادًا على بيانات الاستمارة فقط.`;
    return `السجل: ${d.name}\n${task}\n\n${ctx.text ? `بيانات الاستمارة:\n${ctx.text}\n\n` : ''}${current ? `نص الأخصائي في الخانة:\n${this.scrub(current, ctx.names)}` : ''}`.trim();
  },

  async run(drawerId, field, current, data) {
    const ctx = this.context(drawerId, data, field.key);
    if (!current && !ctx.text) throw new Error('اكتب ملاحظاتك في الخانة أولًا، أو عبّئ بعض بيانات الاستمارة ليُقترح منها نص.');
    const user = this.prompt(drawerId, field, current, ctx);
    if (!this.key()) return { copy: `${this.system()}\n\n${user}` };
    const client = await this.getClient();
    const res = await client.beta.messages.create({
      model: AI_MODEL,
      max_tokens: 8000,
      output_config: { effort: 'medium' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: this.system(),
      messages: [{ role: 'user', content: user }],
    });
    if (res.stop_reason === 'refusal') throw new Error('اعتذر النموذج عن صياغة هذا النص. عدّل الصياغة وحاول مرة أخرى.');
    const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
    if (!text) throw new Error('لم يصل نص من المساعد. حاول مرة أخرى.');
    return { text: res.stop_reason === 'max_tokens' ? text + '…' : text };
  },

  explain(e) {
    const A = window.Anthropic;
    if (A && e instanceof A.AuthenticationError) return 'مفتاح Claude غير صحيح أو أُلغي. حدّثه من الإعدادات.';
    if (A && e instanceof A.PermissionDeniedError) return 'المفتاح لا يملك صلاحية لهذا الطلب. تحقق من حسابك في console.anthropic.com.';
    if (A && e instanceof A.RateLimitError) return 'تجاوزت حدّ الاستخدام مؤقتًا، أو نفد الرصيد. انتظر قليلًا أو راجع رصيدك.';
    if (A && e instanceof A.APIConnectionError) return 'تعذّر الاتصال بخدمة Claude. تأكد من الإنترنت.';
    if (A && e instanceof A.InternalServerError) return 'خدمة Claude مشغولة الآن. حاول بعد قليل.';
    if (A && e instanceof A.APIError) return 'رفضت خدمة Claude الطلب (' + (e.status || '') + ').';
    return e.message || 'حدث خطأ غير متوقع.';
  },

  async test() {
    const client = await this.getClient();
    const res = await client.beta.messages.create({
      model: AI_MODEL, max_tokens: 2000, output_config: { effort: 'low' },
      betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default',
      messages: [{ role: 'user', content: 'أجب بكلمة واحدة: جاهز' }],
    });
    return res.content.filter((b) => b.type === 'text').map((b) => b.text).join('').trim();
  },
};

/* ---------- الواجهة داخل المحرّر ---------- */
function aiButton(f) {
  return `<button type="button" class="ai-btn" data-ai="${f.key}" title="صياغة مهنية أو اقتراح من بيانات الاستمارة">✦ صياغة</button>`;
}

document.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-ai]');
  const act = e.target.closest('[data-ai-act]');
  if (act) {
    const box = act.closest('.ai-out');
    const ta = $('#f_' + box.dataset.for);
    const text = box.querySelector('.ai-text').value;
    if (act.dataset.aiAct === 'replace') ta.value = text;
    else if (act.dataset.aiAct === 'append') ta.value = (ta.value.trim() ? ta.value.trim() + '\n' : '') + text;
    box.remove();
    if (act.dataset.aiAct !== 'discard') { ta.focus(); toast('أُدخل النص. راجعه قبل الحفظ.'); }
    return;
  }
  if (!btn || !editing) return;
  const field = drawerById[editing.drawer].fields.find((x) => x.key === btn.dataset.ai);
  const ta = $('#f_' + field.key);
  let data;
  try { data = readForm(); } catch { data = {}; }
  if (!data.student) {
    const sel = $('[data-student-input]');
    const s = sel && students().find((x) => studentLabel(x) === sel.value.trim());
    if (s) data.student = s.id;
  }
  btn.disabled = true; const label = btn.textContent; btn.textContent = '… جارٍ الصياغة';
  try {
    const out = await AI.run(editing.drawer, field, ta.value.trim(), data);
    if (out.copy) {
      try { await navigator.clipboard.writeText(out.copy); } catch { prompt('انسخ هذا الطلب:', out.copy); }
      toast('نُسخ الطلب. الصقه في Claude، ثم انسخ الرد إلى الخانة.', { label: 'فتح Claude', run: () => window.open('https://claude.ai/new', '_blank', 'noopener') });
      return;
    }
    ta.closest('.field').querySelector('.ai-out')?.remove();
    ta.closest('.field').insertAdjacentHTML('beforeend', `<div class="ai-out" data-for="${field.key}">
      <p class="hint" style="margin:0 0 6px">اقتراح المساعد، راجعه وعدّل عليه قبل اعتماده:</p>
      <textarea class="ai-text" rows="${Math.min(10, Math.max(3, out.text.split('\n').length + 1))}">${esc(out.text)}</textarea>
      <div class="tools"><button type="button" class="btn small primary" data-ai-act="replace">استبدال النص</button>
      <button type="button" class="btn small" data-ai-act="append">إضافة بعده</button>
      <button type="button" class="btn small ghost" data-ai-act="discard">تجاهل</button></div></div>`);
  } catch (err) {
    toast(AI.explain(err));
  } finally { btn.disabled = false; btn.textContent = label; }
});
