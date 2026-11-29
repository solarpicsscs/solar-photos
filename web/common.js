/* Shared helpers for cleaner.html and admin.html */
(function () {
  'use strict';
  const RETRYABLE = ['BUSY', 'RETRY', 'NET'];

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  /** POST to Apps Script. text/plain body = no CORS preflight. */
  async function api(action, payload, auth, opts) {
    const url = (window.APP_CONFIG && window.APP_CONFIG.API_URL) || '';
    if (!/^https:\/\/script\.google\.com\/.+\/exec$/.test(url)) {
      const e = new Error('App not configured: put the Web App URL in config.js'); e.code = 'CONFIG'; e.server = true; throw e;
    }
    const retries = (opts && opts.retries !== undefined) ? opts.retries : 2;
    const body = JSON.stringify(Object.assign({ action: action }, auth || {}, payload || {}));
    let lastErr;
    for (let attempt = 0; attempt <= retries; attempt++) {
      let res, j;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), (opts && opts.timeout) || 90000);
        res = await fetch(url, { method: 'POST', body: body, redirect: 'follow', signal: ctrl.signal });
        clearTimeout(timer);
        const txt = await res.text();
        try { j = JSON.parse(txt); } catch (x) {
          const e = new Error(/<html/i.test(txt) ? 'Server not reachable. Check the Web App deployment (access must be "Anyone").' : 'Unexpected server reply');
          e.code = 'NET'; throw e;
        }
      } catch (err) {
        lastErr = err;
        if (!err.code) { err.code = 'NET'; err.message = navigator.onLine ? 'Network problem. Retrying…' : 'No internet'; }
        if (attempt < retries) { await sleep(1500 * (attempt + 1)); continue; }
        throw err;
      }
      if (j.ok) return j.data;
      const e = new Error(j.error || 'Error'); e.code = j.code || ''; e.server = true;
      if (RETRYABLE.indexOf(e.code) >= 0 && attempt < retries) { lastErr = e; await sleep(2000 * (attempt + 1)); continue; }
      throw e;
    }
    throw lastErr;
  }

  function uuid() {
    if (crypto && crypto.randomUUID) return crypto.randomUUID();
    const a = new Uint8Array(16); crypto.getRandomValues(a);
    return Array.from(a, b => b.toString(16).padStart(2, '0')).join('').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5');
  }

  function blobToB64(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(String(r.result).split(',')[1] || '');
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  }
  function b64ToBlob(b64, type) {
    const bin = atob(b64), n = bin.length, u = new Uint8Array(n);
    for (let i = 0; i < n; i++) u[i] = bin.charCodeAt(i);
    return new Blob([u], { type: type || 'image/jpeg' });
  }

  function loadImage(file) {
    return new Promise((res, rej) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => { res({ img, url }); };
      img.onerror = () => { URL.revokeObjectURL(url); rej(new Error('IMG')); };
      img.src = url;
    });
  }
  function canvasBlob(c, q) {
    return new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('ENCODE')), 'image/jpeg', q));
  }

  /** Resize to max 1600px, stamp a bar with lines, return {full, thumb} JPEG blobs. */
  async function processPhoto(file, leftText, rightText) {
    const { img, url } = await loadImage(file);
    try {
      const w0 = img.naturalWidth, h0 = img.naturalHeight;
      if (!w0 || !h0) throw new Error('IMG');
      const max = 1600, sc = Math.min(1, max / Math.max(w0, h0));
      const w = Math.round(w0 * sc), h = Math.round(h0 * sc);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d');
      x.drawImage(img, 0, 0, w, h);
      const bar = Math.max(34, Math.round(Math.min(w, h) * 0.075));
      x.fillStyle = 'rgba(0,0,0,0.55)'; x.fillRect(0, h - bar, w, bar);
      const fs = Math.round(bar * 0.42);
      x.font = '600 ' + fs + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
      x.textBaseline = 'middle'; x.fillStyle = '#fff';
      const pad = Math.round(bar * 0.35);
      const rw = x.measureText(rightText).width;
      x.textAlign = 'right'; x.fillText(rightText, w - pad, h - bar / 2);
      x.textAlign = 'left';
      let lt = leftText; const maxL = w - rw - pad * 3;
      while (lt.length > 4 && x.measureText(lt).width > maxL) lt = lt.slice(0, -2);
      if (lt !== leftText) lt = lt.slice(0, -1) + '…';
      x.fillText(lt, pad, h - bar / 2);
      const full = await canvasBlob(c, 0.82);
      const ts = Math.min(1, 360 / Math.max(w, h));
      const t = document.createElement('canvas'); t.width = Math.round(w * ts); t.height = Math.round(h * ts);
      t.getContext('2d').drawImage(c, 0, 0, t.width, t.height);
      const thumb = await canvasBlob(t, 0.7);
      c.width = c.height = 0; t.width = t.height = 0; // free memory on low-end phones
      return { full, thumb };
    } finally { URL.revokeObjectURL(url); }
  }

  /* -------- tiny IndexedDB key-value store (photo upload queue) -------- */
  function makeStore(dbName) {
    let dbp = null, mem = new Map(), useMem = false;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise((res) => {
        try {
          const r = indexedDB.open(dbName, 1);
          r.onupgradeneeded = () => r.result.createObjectStore('q', { keyPath: 'id' });
          r.onsuccess = () => res(r.result);
          r.onerror = () => { useMem = true; res(null); };
          r.onblocked = () => { useMem = true; res(null); };
        } catch (e) { useMem = true; res(null); }
      });
      return dbp;
    }
    async function tx(mode, fn) {
      const db = await open();
      if (!db || useMem) return fn(null);
      return new Promise((res, rej) => {
        const t = db.transaction('q', mode), s = t.objectStore('q');
        let out; const r = fn(s);
        if (r) r.onsuccess = () => { out = r.result; };
        t.oncomplete = () => res(out);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    }
    return {
      put: (o) => tx('readwrite', s => s ? s.put(o) : (mem.set(o.id, o), null)),
      del: (id) => tx('readwrite', s => s ? s.delete(id) : (mem.delete(id), null)),
      get: (id) => tx('readonly', s => s ? s.get(id) : null).then(r => r === undefined || r === null ? (mem.get(id) || null) : r),
      all: async () => { const r = await tx('readonly', s => s ? s.getAll() : null); return r || Array.from(mem.values()); },
      persistent: async () => { await open(); return !useMem; }
    };
  }

  function esc(s) {
    return String(s === undefined || s === null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function ymdLocal(d) {
    // India time regardless of phone setting
    const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
    return f.format(d || new Date());
  }
  function addDays(ymd, n) {
    const p = ymd.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12));
    d.setUTCDate(d.getUTCDate() + n);
    return d.toISOString().slice(0, 10);
  }
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function pretty(ymd) { const p = ymd.split('-'); return (+p[2]) + ' ' + MON[+p[1] - 1] + ' ' + p[0]; }
  function weekday(ymd, locale) {
    const p = ymd.split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)).toLocaleDateString(locale || 'en-IN', { weekday: 'short', timeZone: 'UTC' });
  }
  function timeNow() {
    return new Intl.DateTimeFormat('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date());
  }

  function toast(msg, opts) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
    el.innerHTML = '<span>' + esc(msg) + '</span>' + (opts && opts.action ? '<button>' + esc(opts.action) + '</button>' : '');
    el.className = 'show ' + ((opts && opts.type) || '');
    if (opts && opts.action) el.querySelector('button').onclick = () => { el.className = ''; opts.onAction && opts.onAction(); };
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = ''; }, (opts && opts.ms) || 3200);
  }

  window.SC = { api, uuid, sleep, blobToB64, b64ToBlob, processPhoto, makeStore, esc, ymdLocal, addDays, pretty, weekday, timeNow, toast, RETRYABLE };
})();
