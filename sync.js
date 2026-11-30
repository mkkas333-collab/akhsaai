/* مزامنة خزانة الأخصائي مع Google Drive الخاص بالمستخدم.
   تُحفظ البيانات في مجلد التطبيق المخفي (appDataFolder) في Drive المستخدم نفسه، ولا يراها غيره.
   - السجلات وبيانات المرفقات في ملف واحد: akhsaai-data.json
   - كل مرفق ملف مستقل باسم f_<id>
   الدمج: لكل سجل يُعتمد الأحدث تعديلًا، والحذف يُسجَّل «شاهدًا» حتى لا يعود السجل المحذوف من جهاز آخر. */
'use strict';

const GOOGLE_CLIENT_ID = '421550632391-k59lbq4ekv38bjv61j34ru6untqeohcu.apps.googleusercontent.com';
const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.appdata';
const DATA_NAME = 'akhsaai-data.json';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

const Sync = {
  state: 'off',        // off | needs-login | syncing | ok | error
  message: '',
  token: null,
  tokenExp: 0,
  timer: null,
  running: null,
  gisLoaded: null,

  clientId() { return (settings.googleClientId || GOOGLE_CLIENT_ID || '').trim(); },
  enabled() { return !!settings.syncEnabled && !!this.clientId(); },

  /* ---------- شواهد الحذف ---------- */
  async tombstones() {
    const t = await DB.get('meta', 'tombstones');
    return t ? t.value : { records: {}, files: {} };
  },
  async markDeleted(kind, ids) {
    if (!ids.length) return;
    const t = await this.tombstones();
    const now = new Date().toISOString();
    ids.forEach((id) => { t[kind][id] = now; });
    await DB.put('meta', { key: 'tombstones', value: t });
  },

  /* ---------- تسجيل الدخول ---------- */
  loadGIS() {
    if (this.gisLoaded) return this.gisLoaded;
    this.gisLoaded = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.onload = res; s.onerror = () => { this.gisLoaded = null; rej(new Error('تعذّر الاتصال بجوجل')); };
      document.head.appendChild(s);
    });
    return this.gisLoaded;
  },
  cachedToken() {
    try {
      const t = JSON.parse(localStorage.getItem('akhsaai.token') || 'null');
      if (t && t.exp > Date.now() + 60000) { this.token = t.token; this.tokenExp = t.exp; return true; }
    } catch {}
    return false;
  },
  async getToken(interactive) {
    if (this.token && this.tokenExp > Date.now() + 60000) return this.token;
    if (this.cachedToken()) return this.token;
    if (!interactive) throw Object.assign(new Error('needs-login'), { needsLogin: true });
    await this.loadGIS();
    return new Promise((res, rej) => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: this.clientId(),
        scope: DRIVE_SCOPE,
        hint: settings.syncEmail || undefined,
        callback: (r) => {
          if (r.error) return rej(new Error(r.error_description || r.error));
          this.token = r.access_token;
          this.tokenExp = Date.now() + (Number(r.expires_in) || 3600) * 1000;
          try { localStorage.setItem('akhsaai.token', JSON.stringify({ token: this.token, exp: this.tokenExp })); } catch {}
          res(this.token);
        },
        error_callback: (e) => rej(Object.assign(new Error(e.type === 'popup_closed' ? 'أُغلقت نافذة جوجل قبل إكمال الدخول' : 'تعذّر فتح نافذة جوجل؛ اسمح بالنوافذ المنبثقة'), { needsLogin: true })),
      });
      client.requestAccessToken({ prompt: settings.syncEnabled ? '' : 'consent' });
    });
  },
  forgetToken() {
    this.token = null; this.tokenExp = 0;
    try { localStorage.removeItem('akhsaai.token'); } catch {}
  },

  /* ---------- Drive ---------- */
  async api(url, opts = {}) {
    const res = await fetch(url, { ...opts, headers: { Authorization: 'Bearer ' + this.token, ...(opts.headers || {}) } });
    if (res.status === 401) { this.forgetToken(); throw Object.assign(new Error('انتهت جلسة جوجل'), { needsLogin: true }); }
    if (!res.ok) throw new Error('خطأ من Google Drive (' + res.status + ')');
    return res;
  },
  async listFiles() {
    const out = [];
    let page = '';
    do {
      const r = await this.api(`${API}?spaces=appDataFolder&pageSize=1000&fields=nextPageToken,files(id,name)${page ? '&pageToken=' + page : ''}`);
      const j = await r.json();
      out.push(...j.files); page = j.nextPageToken || '';
    } while (page);
    return out;
  },
  async upload(name, blob, driveId) {
    if (driveId) {
      return this.api(`${UPLOAD}/${driveId}?uploadType=media`, { method: 'PATCH', body: blob });
    }
    const meta = new Blob([JSON.stringify({ name, parents: ['appDataFolder'] })], { type: 'application/json' });
    const form = new FormData();
    form.append('metadata', meta);
    form.append('file', blob);
    return this.api(`${UPLOAD}?uploadType=multipart&fields=id`, { method: 'POST', body: form });
  },

  /* ---------- الدمج ---------- */
  async run(interactive = false) {
    if (!this.enabled()) return;
    if (this.running) return this.running;
    this.running = this._run(interactive).finally(() => { this.running = null; });
    return this.running;
  },
  async _run(interactive) {
    try {
      await this.getToken(interactive);
    } catch (e) {
      this.set(e.needsLogin ? 'needs-login' : 'error', e.needsLogin ? '' : e.message);
      if (interactive && !e.needsLogin) toast(e.message);
      return;
    }
    this.set('syncing');
    try {
      const driveFiles = await this.listFiles();
      const byName = Object.fromEntries(driveFiles.map((f) => [f.name, f.id]));
      const dataId = byName[DATA_NAME];
      const remote = dataId ? await (await this.api(`${API}/${dataId}?alt=media`)).json()
        : { records: [], files: [], tombstones: { records: {}, files: {} }, profile: null };

      // الشواهد
      const local = await this.tombstones();
      const tomb = { records: { ...remote.tombstones?.records }, files: { ...remote.tombstones?.files } };
      for (const k of ['records', 'files']) for (const [id, t] of Object.entries(local[k])) if (!tomb[k][id] || tomb[k][id] < t) tomb[k][id] = t;
      await DB.put('meta', { key: 'tombstones', value: tomb });

      // السجلات
      const localRecs = await DB.all('records');
      const map = new Map();
      for (const r of [...(remote.records || []), ...localRecs]) {
        const cur = map.get(r.id);
        if (!cur || (r.updatedAt || '') > (cur.updatedAt || '')) map.set(r.id, r);
      }
      for (const [id, r] of map) if (tomb.records[id] && tomb.records[id] >= (r.updatedAt || '')) map.delete(id);
      const localById = new Map(localRecs.map((r) => [r.id, r]));
      for (const r of map.values()) {
        const l = localById.get(r.id);
        if (!l || l.updatedAt !== r.updatedAt) await DB.put('records', r);
      }
      for (const l of localRecs) if (!map.has(l.id)) await DB.del('records', l.id);

      // بيانات المرفقات
      const localFiles = await DB.all('files');
      const fmeta = new Map();
      for (const f of [...(remote.files || []), ...localFiles.map(({ blob, ...m }) => m)]) if (!fmeta.has(f.id)) fmeta.set(f.id, f);
      for (const [id, f] of fmeta) if (tomb.files[id] || !map.has(f.recordId)) fmeta.delete(id);
      const localFileIds = new Set(localFiles.map((f) => f.id));
      for (const f of localFiles) if (!fmeta.has(f.id)) await DB.del('files', f.id);
      for (const f of localFiles) if (fmeta.has(f.id) && !byName['f_' + f.id]) await this.upload('f_' + f.id, f.blob);
      for (const f of fmeta.values()) {
        if (!localFileIds.has(f.id) && byName['f_' + f.id]) {
          const blob = await (await this.api(`${API}/${byName['f_' + f.id]}?alt=media`)).blob();
          await DB.put('files', { ...f, blob: new Blob([blob], { type: f.type }) });
        }
      }
      for (const df of driveFiles) {
        if (df.name.startsWith('f_') && !fmeta.has(df.name.slice(2))) await this.api(`${API}/${df.id}`, { method: 'DELETE' }).catch(() => {});
      }

      // ترويسة المدرسة
      const lp = { school: settings.school, specialist: settings.specialist, year: settings.year, updatedAt: settings.profileUpdatedAt || '' };
      const profile = remote.profile && remote.profile.updatedAt > lp.updatedAt ? remote.profile : lp;
      if (profile !== lp) Object.assign(settings, { school: profile.school, specialist: profile.specialist, year: profile.year, profileUpdatedAt: profile.updatedAt });

      // رفع الملف الموحّد
      const out = { app: 'akhsaai', version: APP_VERSION, syncedAt: new Date().toISOString(), records: [...map.values()], files: [...fmeta.values()], tombstones: tomb, profile };
      await this.upload(DATA_NAME, new Blob([JSON.stringify(out)], { type: 'application/json' }), dataId);

      settings.lastSync = out.syncedAt;
      await saveSettings();
      await load();
      this.set('ok');
      render();
    } catch (e) {
      this.set(e.needsLogin ? 'needs-login' : 'error', e.message);
      if (interactive) toast(e.message);
    }
  },
  schedule() {
    if (!this.enabled()) return;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.run(false), 2500);
  },

  /* ---------- الواجهة ---------- */
  set(state, message = '') { this.state = state; this.message = message; this.paint(); },
  label() {
    if (!this.enabled()) return '';
    return {
      'needs-login': 'اضغط للمزامنة',
      syncing: 'جارٍ المزامنة…',
      ok: 'متزامن' + (settings.lastSync ? ' ' + new Date(settings.lastSync).toLocaleTimeString('ar-OM', { hour: 'numeric', minute: '2-digit' }) : ''),
      error: 'تعذّرت المزامنة',
      off: 'مزامنة',
    }[this.state];
  },
  paint() {
    const b = document.getElementById('syncBtn');
    if (!b) return;
    b.hidden = !this.enabled();
    b.textContent = this.label();
    b.dataset.state = this.state;
    b.title = this.message || 'مزامنة مع Google Drive';
  },
  async enable() {
    if (!this.clientId()) { toast('أدخل معرّف عميل جوجل أولًا'); return; }
    try {
      await this.getToken(true);
      const r = await fetch('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)', { headers: { Authorization: 'Bearer ' + this.token } });
      if (r.ok) settings.syncEmail = (await r.json()).user.emailAddress;
    } catch (e) { toast(e.message); return; }
    settings.syncEnabled = true;
    await saveSettings();
    toast('تم ربط Google Drive، جارٍ المزامنة الأولى…');
    await this.run(true);
  },
  async disable() {
    if (!confirm('إيقاف المزامنة في هذا الجهاز؟ تبقى بياناتك هنا وفي Drive كما هي.')) return;
    if (this.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(this.token, () => {});
    this.forgetToken();
    settings.syncEnabled = false;
    await saveSettings();
    this.set('off');
    render();
  },
  init() {
    this.paint();
    if (!this.enabled()) return;
    if (this.cachedToken()) this.run(false); else this.set('needs-login');
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && this.enabled()) this.run(false); });
    window.addEventListener('online', () => this.run(false));
  },
};
