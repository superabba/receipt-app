
/* 영수증 최저가 장부 (GitHub 버전): 화면, 기기 안 저장(IndexedDB), 글자 인식(PP-OCRv5), 백업 */
(() => {
  "use strict";
  const P = window.ReceiptParse;
  const { normName, normSpec, pkey } = P;

  /* ---------- helpers ---------- */
  const byId = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const LS = {
    get(k, d) { try { const v = localStorage.getItem("rl:" + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem("rl:" + k, JSON.stringify(v)); } catch {} },
  };
  const pad = n => String(n).padStart(2, "0");
  const WD = "일월화수목금토";
  const localDay = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const today = () => localDay(new Date());
  const nowIso = () => new Date().toISOString();
  const uid = () => (window.crypto && crypto.randomUUID) ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);
  const won = n => (n == null || !isFinite(n)) ? "–" : Math.round(n).toLocaleString("ko-KR") + "원";
  const mb = b => b < 100000 ? "0.1MB 미만" : (b / 1048576).toFixed(1) + "MB";
  const str = v => (v == null ? "" : String(v)).trim();
  function num(v) {
    if (v == null || v === "") return null;
    if (typeof v === "number") return isFinite(v) ? v : null;
    const s = String(v).replace(/[^\d.\-]/g, "");
    if (!s || s === "-" || s === ".") return null;
    const n = parseFloat(s);
    return isFinite(n) ? n : null;
  }
  const int = v => { const n = num(v); return n == null ? null : Math.round(n); };
  const fmtQty = q => (q == null || !isFinite(q)) ? "" : (Number.isInteger(q) ? String(q) : String(+q.toFixed(3)));
  function validDate(v) {
    const s = str(v);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return "";
    const [y, m, d] = s.split("-").map(Number);
    return y > 2000 && y < 2100 && m >= 1 && m <= 12 && d >= 1 && d <= 31 ? s : "";
  }
  function fmtDate(s, long) {
    if (!s) return "날짜 없음";
    const [y, m, d] = s.split("-").map(Number);
    if (!y || !m || !d) return s;
    const w = WD[new Date(y, m - 1, d).getDay()];
    if (long) return `${y}.${pad(m)}.${pad(d)} (${w})`;
    return y === new Date().getFullYear() ? `${m}월 ${d}일` : `${y}.${pad(m)}.${pad(d)}`;
  }
  const daysSince = iso => iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86400000)) : null;
  const unitLabel = spec => normSpec(spec) === "100g" ? "100g당" : "개당";
  const storeName = x => [x.store, x.branch].filter(Boolean).join(" ") || "상호 없음";
  const where = b => `${storeName(b)} · ${fmtDate(b.date)}`;
  const unitOf = it => {
    const paid = it.paid != null ? it.paid : (it.amount || 0) - (it.discount || 0);
    return paid / (it.qty > 0 ? it.qty : 1);
  };
  const stamp = x => (x && (x.updatedAt || x.createdAt)) || "";
  const uni = (a, b) => [...new Set([...(a || []), ...(b || [])])];
  const addTo = (arr, v) => { if (v && !arr.includes(v)) { arr.push(v); return true; } return false; };

  /* ---------- storage: IndexedDB in this browser ---------- */
  const DB = {
    db: null,
    open() {
      return new Promise((res, rej) => {
        if (!("indexedDB" in window)) { rej(new Error("no indexedDB")); return; }
        const r = indexedDB.open("receipt-ledger", 1);
        r.onupgradeneeded = () => {
          const d = r.result;
          for (const s of ["receipts", "products", "photos"]) if (!d.objectStoreNames.contains(s)) d.createObjectStore(s, { keyPath: "id" });
        };
        r.onsuccess = () => { this.db = r.result; res(); };
        r.onerror = () => rej(r.error);
        r.onblocked = () => rej(new Error("blocked"));
      });
    },
    req(store, fn) {
      return new Promise((res, rej) => {
        const q = fn(this.db.transaction(store, "readonly").objectStore(store));
        q.onsuccess = () => res(q.result);
        q.onerror = () => rej(q.error);
      });
    },
    all(store) { return this.req(store, s => s.getAll()); },
    keys(store) { return this.req(store, s => s.getAllKeys()); },
    get(store, key) { return this.req(store, s => s.get(key)); },
    // one transaction across stores: either everything is written or nothing is
    write(stores, fn) {
      return new Promise((res, rej) => {
        const t = this.db.transaction(stores, "readwrite"), o = {};
        for (const s of stores) o[s] = t.objectStore(s);
        fn(o);
        t.oncomplete = () => res();
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error || new Error("abort"));
      });
    },
  };

  const dbErrMsg = e => e && e.name === "QuotaExceededError"
    ? "폰 저장 공간이 부족해 저장하지 못했어요. 오래된 영수증을 지우거나 백업한 뒤 정리해 주세요."
    : "저장하지 못했어요. 다시 눌러 주세요.";

  /* ---------- state ---------- */
  const S = {
    dbState: "loading", receipts: [], products: [],
    pById: new Map(), byKey: new Map(), byAlias: new Map(), byBarcode: new Map(),
    stats: new Map(), draftStats: new Map(), similar: new Map(),
    pages: [], draft: null, reading: null,
    photoUrls: new Map(),
    tab: "scan", openP: null, openR: null, confirm: null, installEvt: null, cat: "",
  };

  let toastT;
  function toast(msg) {
    const el = byId("toast");
    el.textContent = msg; el.hidden = false;
    clearTimeout(toastT); toastT = setTimeout(() => { el.hidden = true; }, 3000);
  }

  /* ---------- derived data ---------- */
  function rebuildProducts() {
    S.pById = new Map(); S.byKey = new Map(); S.byAlias = new Map(); S.byBarcode = new Map();
    for (const p of S.products) {
      S.pById.set(p.id, p);
      S.byKey.set(pkey(p.name, p.spec), p.id);
      for (const a of p.aliases || []) if (a && !S.byAlias.has(a)) S.byAlias.set(a, p.id);
      for (const b of p.barcodes || []) if (b) S.byBarcode.set(String(b), p.id);
    }
  }
  function computeStats(excludeId) {
    const m = new Map();
    for (const r of S.receipts) {
      if (r.id === excludeId) continue;
      for (const it of r.items || []) {
        if (!it.productId) continue;
        let s = m.get(it.productId);
        if (!s) { s = { buys: [] }; m.set(it.productId, s); }
        s.buys.push({ unit: unitOf(it), qty: it.qty, date: r.date || "", time: r.time || "", store: r.store || "", branch: r.branch || "", rid: r.id });
      }
    }
    for (const s of m.values()) {
      s.buys.sort((a, b) => (b.date + b.time).localeCompare(a.date + a.time));
      s.last = s.buys[0];
      // newest first, strict "<" keeps the most recent purchase when prices tie;
      // a free or unread (0원) line never counts as the lowest price
      s.min = s.buys.filter(b => b.unit > 0).reduce((best, b) => (!best || b.unit < best.unit - 1e-9) ? b : best, null);
    }
    return m;
  }
  // Products saved separately that look alike, so they can be checked and merged later.
  function computeSimilar() {
    S.similar = new Map();
    const live = S.products.filter(p => S.stats.has(p.id));
    if (live.length > 600) return;
    for (let i = 0; i < live.length; i++) {
      for (let j = i + 1; j < live.length; j++) {
        const a = live[i], b = live[j];
        if (a.spec && b.spec && normSpec(a.spec) !== normSpec(b.spec)) continue;
        if ((a.notSame || []).includes(b.id) || (b.notSame || []).includes(a.id)) continue;
        const s = P.similarity({ raw: a.name + (a.spec || ""), name: a.name, spec: a.spec }, b);
        if (s < 0.6) continue;
        if (!S.similar.has(a.id)) S.similar.set(a.id, []);
        if (!S.similar.has(b.id)) S.similar.set(b.id, []);
        S.similar.get(a.id).push(b.id); S.similar.get(b.id).push(a.id);
      }
    }
  }
  function storeNames() {
    const m = new Map();
    for (const r of S.receipts) if (r.store) m.set(r.store, (m.get(r.store) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  }
  function branchNames(store) {
    const ns = normName(store), m = new Map();
    for (const r of S.receipts) if (r.branch) m.set(r.branch, (m.get(r.branch) || 0) + (normName(r.store) === ns ? 100 : 1));
    return [...m.entries()].sort((a, b) => b[1] - a[1]).map(x => x[0]);
  }
  const lastUsed = id => { const s = S.stats.get(id); return s ? s.last.date + s.last.time : ""; };
  const minOf = id => { const s = S.stats.get(id); return s && s.min ? `최저 ${won(s.min.unit)}` : ""; };

  async function reload() {
    const [r, p] = await Promise.all([DB.all("receipts"), DB.all("products")]);
    S.receipts = r.sort((a, b) => ((b.date || "") + (b.time || "")).localeCompare((a.date || "") + (a.time || "")));
    S.products = p;
    rebuildProducts();
    S.stats = computeStats();
    computeSimilar();
  }

  /* ---------- startup ---------- */
  const TABS = ["scan", "items", "receipts", "backup"];
  async function init() {
    const h = location.hash.slice(1);
    S.tab = TABS.includes(h) ? h : LS.get("tab", "scan");
    if (!TABS.includes(S.tab)) S.tab = "scan";
    const sort = LS.get("sort", "recent");
    if (["recent", "name", "count", "cat"].includes(sort)) byId("sort").value = sort;
    S.cat = String(LS.get("cat", "") || "");
    renderTabs(); renderPages();
    try { await DB.open(); await reload(); S.dbState = "ready"; }
    catch { S.dbState = "none"; }
    renderAll();
    byId("clipBtn").hidden = !(navigator.clipboard && navigator.clipboard.readText);
    // Text shared from another app (갤러리 텍스트 추출 → 공유 → 최저가 장부) arrives as ?text=…
    const qs = new URLSearchParams(location.search);
    const shared = [qs.get("title"), qs.get("text"), qs.get("url")].filter(Boolean).join("\n").trim();
    if (shared) {
      try { history.replaceState(null, "", location.pathname + "#scan"); } catch {}
      setTab("scan");
      byId("pasteText").value = shared;
      if (S.dbState === "ready") parseText(shared);
    }
    const local = location.hostname === "localhost" || location.hostname === "127.0.0.1";
    if ("serviceWorker" in navigator && (location.protocol === "https:" || local)) navigator.serviceWorker.register("sw.js").catch(() => {});
  }
  function renderAll() {
    renderStats(); renderScanAvail(); renderReminder();
    if (S.tab === "items") renderItems();
    if (S.tab === "receipts") renderReceipts();
    if (S.tab === "backup") renderBackup();
  }

  /* ---------- tabs & header ---------- */
  function renderTabs() {
    for (const t of TABS) {
      byId("tab-" + t).setAttribute("aria-selected", String(S.tab === t));
      byId("view-" + t).hidden = S.tab !== t;
    }
  }
  function setTab(t) {
    if (!TABS.includes(t)) return;
    const changed = S.tab !== t;
    S.tab = t; LS.set("tab", t);
    try { history.replaceState(null, "", "#" + t); } catch {}
    renderTabs();
    if (t === "items") renderItems();
    if (t === "receipts") renderReceipts();
    if (t === "backup") renderBackup();
    if (changed) window.scrollTo(0, 0);
  }
  function renderStats() {
    const el = byId("stats");
    if (S.dbState === "loading") el.textContent = "기록 불러오는 중…";
    else if (S.dbState === "none") el.textContent = "저장할 수 없는 브라우저";
    else {
      const np = [...S.stats.keys()].filter(id => S.pById.has(id)).length;
      el.textContent = S.receipts.length ? `상품 ${np.toLocaleString("ko-KR")}개 · 영수증 ${S.receipts.length.toLocaleString("ko-KR")}장` : "아직 기록이 없어요";
    }
  }

  /* ---------- scan: photos ---------- */
  function writeBlocker() {
    if (S.dbState === "loading") return { msg: "기록 불러오는 중…", soft: true };
    if (S.dbState === "none") return { msg: "이 브라우저에서는 기록을 저장할 수 없어요. 사생활 보호(시크릿) 모드라면 일반 창에서 열어 주세요." };
    return null;
  }
  function renderScanAvail() {
    const wb = writeBlocker(), el = byId("scanAvail");
    el.hidden = !wb;
    if (wb) { el.textContent = wb.msg; el.className = wb.soft ? "hint" : "warn"; }
    byId("manualBtn").disabled = !!wb;
    updateReadBtn();
  }
  function updateReadBtn() {
    const n = S.pages.length, apart = n > 1 && !byId("oneReceiptChk").checked;
    byId("readBtn").textContent = apart ? `영수증 ${n}장 따로 읽기` : "영수증 읽기";
    byId("readBtn").disabled = !!writeBlocker() || !n || !!S.reading || !!S.batch;
  }
  function renderReminder() {
    const el = byId("bkRemind"), last = LS.get("lastBackup", null), d = daysSince(last);
    const show = S.dbState === "ready" && S.receipts.length >= 3 && (last == null || d >= 14);
    el.hidden = !show;
    if (show) el.innerHTML = `${last ? `마지막 백업이 ${d}일 전이에요.` : "아직 백업한 적이 없어요."} 폰을 바꾸거나 브라우저 데이터를 지우면 기록이 사라져요. <button type="button" class="link" data-act="tab" data-tab="backup">백업하러 가기</button>`;
  }
  const loadImg = url => new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = url; });
  async function addFiles(list) {
    hideReadErr();
    for (const f of list) {
      if (f.type && !f.type.startsWith("image/")) continue;
      const url = URL.createObjectURL(f);
      try {
        const img = await loadImg(url);
        S.pages.push({ url, img, w: img.naturalWidth, h: img.naturalHeight, rot: 0 });
      } catch {
        URL.revokeObjectURL(url);
        showReadErr(`'${f.name}' 사진을 열 수 없어요. JPEG나 PNG 사진으로 다시 골라 주세요.`);
      }
    }
    renderPages();
  }
  const rotStyle = rot => `transform:rotate(${rot}deg)${rot % 180 ? " scale(.78)" : ""}`;
  function renderPages() {
    const el = byId("pages"), n = S.pages.length;
    // while photos are being read one by one, the strip is locked
    el.hidden = !n || !!S.batch; byId("pagesHint").hidden = !n || !!S.batch;
    byId("oneReceiptRow").hidden = n < 2 || !!S.batch;
    el.innerHTML = S.pages.map((p, i) => `<li>
      <div class="pg-img"><img src="${p.url}" alt="${i + 1}번째 사진" style="${rotStyle(p.rot)}"><button type="button" class="icon-btn" data-act="pg-del" data-i="${i}" aria-label="${i + 1}번째 사진 빼기">✕</button></div>
      <div class="pg-ctl">
        <button type="button" class="icon-btn" data-act="pg-left" data-i="${i}" aria-label="앞으로 옮기기" ${i === 0 ? "disabled" : ""}>‹</button>
        <span>${i + 1}/${n}</span>
        <button type="button" class="icon-btn" data-act="pg-right" data-i="${i}" aria-label="뒤로 옮기기" ${i === n - 1 ? "disabled" : ""}>›</button>
        <button type="button" class="icon-btn" data-act="pg-rot" data-i="${i}" aria-label="오른쪽으로 돌리기">↻</button>
      </div></li>`).join("");
    updateReadBtn();
  }
  function clearPages() { for (const p of S.pages) URL.revokeObjectURL(p.url); S.pages = []; renderPages(); }
  function showReadErr(m) { const el = byId("readErr"); el.textContent = m; el.hidden = false; }
  function hideReadErr() { byId("readErr").hidden = true; }
  function setReading(on, msg) {
    byId("readStatus").hidden = !on;
    if (on && msg) byId("readMsg").textContent = msg;
    updateReadBtn();
  }

  // Draws a photo upright (with the page's rotation), scaled to at most maxPx pixels.
  function drawPage(p, maxPx) {
    const rot = ((p.rot || 0) % 360 + 360) % 360, swap = rot === 90 || rot === 270;
    const w0 = swap ? p.h : p.w, h0 = swap ? p.w : p.h;
    const sc = Math.min(1, Math.sqrt(maxPx / (w0 * h0)));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(w0 * sc)); c.height = Math.max(1, Math.round(h0 * sc));
    const g = c.getContext("2d");
    g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height);
    g.translate(c.width / 2, c.height / 2); g.rotate(rot * Math.PI / 180);
    g.drawImage(p.img, -p.w * sc / 2, -p.h * sc / 2, p.w * sc, p.h * sc);
    return c;
  }
  const canvasBlob = (c, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error("toBlob")), "image/jpeg", q));
  /* ---------- scan: reading the photo on this phone with PP-OCRv5 ---------- */
  // PaddleOCR's PP-OCRv5 (the official ONNX exports on Hugging Face): PP-OCRv5_mobile_det finds the text,
  // korean_PP-OCRv5_mobile_rec reads it. ONNX Runtime Web runs both in a worker, so the page stays usable and
  // the photo never leaves the phone. Runtime and models sit in ocr/ beside this page; the models are kept in
  // the browser cache after the first read. The text then goes through the same rules as Galaxy text (ReceiptParse).
  const ORT_BASE = new URL("ocr/", document.baseURI).href;
  // The same file names as the claude.ai page, which cannot serve .onnx; they are read as plain bytes.
  const OCR_FILES = [["det", "ocr/det.onnx.wasm", 4826518], ["rec", "ocr/rec.onnx.wasm", 13418787], ["wasm", "ocr/ort-wasm-simd-threaded.wasm", 11246032], ["dict", "ocr/korean_dict.txt", 47451]];
  const OCR = { worker: null, ready: null, seq: 0, waits: new Map(), tells: new Set(), queue: Promise.resolve() };

  // Runs inside the worker (sent as its source text), so it may only use what it defines itself.
  function ocrWorkerMain() {
    let ort, det, rec, chars;
    const stopped = new Set();
    const post = (m, t) => self.postMessage(m, t || []);
    self.onmessage = async e => {
      const m = e.data;
      try {
        if (m.type === "init") {
          importScripts(m.ortBase + "ort.wasm.min.js");
          ort = self.ort;
          // one thread, no extra worker: both the runtime's module and the wasm binary come from this site
          Object.assign(ort.env.wasm, { wasmPaths: m.ortBase, wasmBinary: m.wasm, numThreads: 1, proxy: false });
          ort.env.logLevel = "error";
          const opt = { executionProviders: ["wasm"], graphOptimizationLevel: "all", logSeverityLevel: 3 };
          det = await ort.InferenceSession.create(new Uint8Array(m.det), opt);
          rec = await ort.InferenceSession.create(new Uint8Array(m.rec), opt);
          chars = m.dict;
          post({ id: m.id, ok: true });
        } else if (m.type === "stop") {
          stopped.add(m.target);
        } else if (m.type === "read") {
          // a short pause lets a "stop" message in between two steps
          const check = async () => { await new Promise(r => setTimeout(r, 0)); if (stopped.delete(m.id)) throw new Error("stopped"); };
          const lines = await readImage({ w: m.w, h: m.h, px: new Uint8ClampedArray(m.data) }, msg => post({ id: m.id, progress: msg }), check);
          post({ id: m.id, ok: true, lines });
        }
      } catch (err) {
        post({ id: m.id, ok: false, error: String((err && err.message) || err) });
      }
    };

    // bilinear sample of channel ch (0 R, 1 G, 2 B) at (x, y), clamped to the edges
    function sample(img, x, y, ch) {
      const { w, h, px } = img;
      x = x < 0 ? 0 : x > w - 1 ? w - 1 : x; y = y < 0 ? 0 : y > h - 1 ? h - 1 : y;
      const x0 = x | 0, y0 = y | 0, x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0, ax = x - x0, ay = y - y0;
      const a = px[(y0 * w + x0) * 4 + ch], b = px[(y0 * w + x1) * 4 + ch], c = px[(y1 * w + x0) * 4 + ch], d = px[(y1 * w + x1) * 4 + ch];
      return (a * (1 - ax) + b * ax) * (1 - ay) + (c * (1 - ax) + d * ax) * ay;
    }
    const median = a => { if (!a.length) return 0; const s = a.slice().sort((x, y) => x - y); return s[s.length >> 1]; };

    async function readImage(img, progress, check) {
      progress("글자 위치 찾는 중…");
      await check();
      const boxes = await detect(img);
      // similar widths go into one batch, as PaddleOCR does
      const order = boxes.map((b, i) => i).sort((a, b) => boxes[a].hl / boxes[a].ht - boxes[b].hl / boxes[b].ht);
      for (let s = 0; s < order.length; s += 8) {
        await check();
        progress(`글자 읽는 중… ${Math.round(s / order.length * 100)}%`);
        const idx = order.slice(s, s + 8), res = await recognize(img, idx.map(i => boxes[i]));
        idx.forEach((i, k) => Object.assign(boxes[i], res[k]));
      }
      return toLines(boxes.filter(b => b.text.trim()));
    }

    // PP-OCRv5_mobile_det: probability map → text boxes (DB post-processing, thresh 0.3, box 0.6, unclip 1.5).
    // Each connected region gets an oriented box from its own principal axis, so a tilted photo still crops cleanly.
    async function detect(img) {
      const { w, h } = img;
      const sc = Math.min(1, Math.sqrt(2.2e6 / (w * h)), 4000 / Math.max(w, h));
      const dw = Math.max(32, Math.round(w * sc / 32) * 32), dh = Math.max(32, Math.round(h * sc / 32) * 32);
      const plane = dw * dh, x = new Float32Array(3 * plane), fx = w / dw, fy = h / dh;
      const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
      for (let y = 0; y < dh; y++) {
        const sy = (y + 0.5) * fy - 0.5;
        for (let xx = 0; xx < dw; xx++) {
          const sx = (xx + 0.5) * fx - 0.5, o = y * dw + xx;
          // channel order B, G, R like PaddleOCR's OpenCV input
          for (let c = 0; c < 3; c++) x[c * plane + o] = (sample(img, sx, sy, 2 - c) / 255 - mean[c]) / std[c];
        }
      }
      const out = await det.run({ [det.inputNames[0]]: new ort.Tensor("float32", x, [1, 3, dh, dw]) });
      const prob = out[det.outputNames[0]].data;

      const lab = new Int32Array(plane), stack = new Int32Array(plane), comps = [];
      for (let i = 0; i < plane; i++) {
        if (lab[i] || prob[i] <= 0.3) continue;
        const id = comps.length + 1;
        let top = 0, n = 0, sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0, sp = 0;
        stack[top++] = i; lab[i] = id;
        while (top) {
          const k = stack[--top], yy = (k / dw) | 0, xx = k - yy * dw;
          n++; sx += xx; sy += yy; sxx += xx * xx; syy += yy * yy; sxy += xx * yy; sp += prob[k];
          if (xx > 0 && !lab[k - 1] && prob[k - 1] > 0.3) { lab[k - 1] = id; stack[top++] = k - 1; }
          if (xx < dw - 1 && !lab[k + 1] && prob[k + 1] > 0.3) { lab[k + 1] = id; stack[top++] = k + 1; }
          if (yy > 0 && !lab[k - dw] && prob[k - dw] > 0.3) { lab[k - dw] = id; stack[top++] = k - dw; }
          if (yy < dh - 1 && !lab[k + dw] && prob[k + dw] > 0.3) { lab[k + dw] = id; stack[top++] = k + dw; }
        }
        const cx = sx / n, cy = sy / n, vxx = sxx / n - cx * cx, vyy = syy / n - cy * cy, vxy = sxy / n - cx * cy;
        const tr = vxx + vyy, det2 = Math.sqrt(Math.max(0, (vxx - vyy) * (vxx - vyy) / 4 + vxy * vxy));
        const l1 = tr / 2 + det2, l2 = Math.max(1e-6, tr / 2 - det2);
        comps.push({ n, cx, cy, score: sp / n, ang: 0.5 * Math.atan2(2 * vxy, vxx - vyy), elong: Math.sqrt(l1 / l2), ok: n >= 6 && sp / n >= 0.6 });
      }
      // short, square regions and a lone upright "1" (longest across the line) take the direction of the text lines
      const textAng = median(comps.filter(c => c.ok && c.elong >= 3).map(c => c.ang));
      for (const c of comps) {
        if (c.elong < 2 || Math.abs(Math.sin(c.ang - textAng)) > 0.57) c.ang = textAng;
        c.cs = Math.cos(c.ang); c.sn = Math.sin(c.ang);
        c.u0 = c.v0 = Infinity; c.u1 = c.v1 = -Infinity;
      }
      for (let i = 0; i < plane; i++) {
        const L = lab[i];
        if (!L) continue;
        const c = comps[L - 1];
        if (!c.ok) continue;
        const yy = (i / dw) | 0, xx = i - yy * dw, ex = xx - c.cx, ey = yy - c.cy;
        const u = ex * c.cs + ey * c.sn, v = -ex * c.sn + ey * c.cs;
        if (u < c.u0) c.u0 = u; if (u > c.u1) c.u1 = u; if (v < c.v0) c.v0 = v; if (v > c.v1) c.v1 = v;
      }
      const boxes = [];
      for (const c of comps) {
        if (!c.ok) continue;
        const len = c.u1 - c.u0 + 1, thick = c.v1 - c.v0 + 1;
        if (Math.min(len, thick) < 3) continue;
        const d = len * thick * 1.5 / (2 * (len + thick));
        if (Math.min(len, thick) + 2 * d < 5) continue;
        // centre of the oriented box (the region's mean point need not be its middle)
        const mu = (c.u0 + c.u1) / 2, mv = (c.v0 + c.v1) / 2;
        const bx = c.cx + mu * c.cs - mv * c.sn, by = c.cy + mu * c.sn + mv * c.cs;
        // back to photo pixels: the two axes were rounded to multiples of 32 separately
        boxes.push({ cx: (bx + 0.5) * fx - 0.5, cy: (by + 0.5) * fy - 0.5, ang: Math.atan2(c.sn * fy, c.cs * fx),
          hl: (len / 2 + d) * Math.hypot(c.cs * fx, c.sn * fy), ht: (thick / 2 + d) * Math.hypot(c.sn * fx, c.cs * fy), n: c.n });
      }
      return boxes.sort((a, b) => b.n - a.n).slice(0, 1000);
    }

    // korean_PP-OCRv5_mobile_rec: each box straightened to 48 px high, CTC greedy decoding with the model's dictionary
    async function recognize(img, list) {
      const H = 48, ws = list.map(b => Math.max(8, Math.min(3200, Math.ceil(H * b.hl / b.ht))));
      const W = Math.max(320, ...ws), N = list.length, plane = H * W, x = new Float32Array(N * 3 * plane);
      list.forEach((b, n) => {
        const tw = ws[n], cs = Math.cos(b.ang), sn = Math.sin(b.ang), L = 2 * b.hl, T = 2 * b.ht, base = n * 3 * plane;
        for (let v = 0; v < H; v++) {
          const pv = ((v + 0.5) / H - 0.5) * T;
          for (let u = 0; u < tw; u++) {
            const pu = ((u + 0.5) / tw - 0.5) * L, sx = b.cx + pu * cs - pv * sn, sy = b.cy + pu * sn + pv * cs, o = v * W + u;
            for (let c = 0; c < 3; c++) x[base + c * plane + o] = sample(img, sx, sy, 2 - c) / 127.5 - 1;
          }
        }
      });
      const out = await rec.run({ [rec.inputNames[0]]: new ort.Tensor("float32", x, [N, 3, H, W]) });
      const o = out[rec.outputNames[0]], [, T, C] = o.dims, p = o.data;
      const res = [];
      for (let n = 0; n < N; n++) {
        let prev = 0, text = "", ss = 0, cnt = 0;
        for (let t = 0; t < T; t++) {
          const off = (n * T + t) * C;
          let best = 0, bv = p[off];
          for (let k = 1; k < C; k++) if (p[off + k] > bv) { bv = p[off + k]; best = k; }
          // index 0 is the CTC blank; the class after the dictionary is a space
          if (best && best !== prev) { text += best <= chars.length ? chars[best - 1] : " "; ss += bv; cnt++; }
          prev = best;
        }
        res.push({ text, score: cnt ? ss / cnt : 0 });
      }
      return res;
    }

    // Boxes on the same row become one line, left to right. Paper curls, so a row is followed from box to box:
    // each box joins the row whose last box lies closest in height, not the row's average height.
    function toLines(bs) {
      const ang = median(bs.filter(b => b.hl > 2 * b.ht).map(b => b.ang)), cs = Math.cos(ang), sn = Math.sin(ang);
      for (const b of bs) {
        b.u = b.cx * cs + b.cy * sn; b.v = -b.cx * sn + b.cy * cs;
        b.k = b.hl > 4 * b.ht ? Math.tan(b.ang - ang) : 0;   // how this box itself climbs or falls
      }
      bs.sort((a, b) => (a.u - a.hl) - (b.u - b.hl));
      const rows = [];
      for (const b of bs) {
        // The smaller of the two distances decides. When two rows fit about equally well (a single tilted box can
        // point at the row above while it stands level with its own), the row at the box's own height wins.
        let row = null, best = 1.1, level = 0;
        for (const r of rows) {
          const a = r.items[r.items.length - 1];
          if (a.u + a.hl > b.u - b.hl + 1.5 * b.ht) continue;   // side by side only
          // half of the way by the left box's slope, half by the right one's
          const mid = (a.u + b.u) / 2, gap = Math.abs((b.v - b.k * (b.u - mid)) - (a.v + a.k * (mid - a.u)));
          const h = Math.min(a.ht, b.ht), lv = Math.abs(b.v - a.v) / h, off = Math.min(gap / h, lv);
          if (off >= 1.1) continue;
          if (!row || off < best - 0.2 || (off < best + 0.2 && lv < level)) { best = off; level = lv; row = r; }
        }
        if (row) row.items.push(b); else rows.push({ items: [b] });
      }
      for (const r of rows) r.v = r.items.reduce((t, b) => t + b.v, 0) / r.items.length;
      rows.sort((a, b) => a.v - b.v);
      return rows.map(r => {
        r.items.sort((a, b) => a.u - b.u);
        return { text: r.items.map(b => b.text.trim()).join(" "), conf: Math.round(100 * Math.min(...r.items.map(b => b.score))) };
      });
    }
  }

  // A model file from this page, kept in the browser's cache so it downloads once.
  const OCR_CACHE = "ppocrv5-1";
  async function ocrFile(path, size, tick) {
    let cache = null;
    try {
      cache = await caches.open(OCR_CACHE);
      const hit = await cache.match(path);
      if (hit) {
        const b = await hit.arrayBuffer();
        if (b.byteLength === size) { tick(size); return b; }
        await cache.delete(path);
      }
    } catch { cache = null; }
    // a download that stands still for a minute counts as failed, so the next try starts anew
    const ctl = new AbortController();
    let timer;
    const alive = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(), 60000); };
    alive();
    let buf;
    try {
      const res = await fetch(path, { signal: ctl.signal });
      if (!res.ok) throw new Error(path + " " + res.status);
      if (res.body && res.body.getReader) {
        const rd = res.body.getReader(), parts = [];
        let n = 0;
        for (;;) { const { done, value } = await rd.read(); if (done) break; alive(); parts.push(value); n += value.length; tick(value.length); }
        const all = new Uint8Array(n);
        let o = 0;
        for (const v of parts) { all.set(v, o); o += v.length; }
        buf = all.buffer;
      } else { buf = await res.arrayBuffer(); tick(buf.byteLength); }
    } finally { clearTimeout(timer); }
    if (buf.byteLength !== size) throw new Error(`${path} ${buf.byteLength}/${size}`);
    if (cache) try { await cache.put(path, new Response(buf.slice(0))); } catch {}
    return buf;
  }
  // Ends the worker and fails whatever waits on it; the next read starts a fresh one.
  function ocrReset(why) {
    const waits = [...OCR.waits.values()];
    OCR.waits.clear();
    if (OCR.worker) OCR.worker.terminate();
    OCR.worker = null; OCR.ready = null;
    for (const wt of waits) wt.rej(new Error(why));
  }
  // A worker the phone killed for memory sends nothing at all, so silence this long counts as a crash.
  const OCR_SILENCE = 120000;
  function ocrCall(msg, transfer, progress, signal) {
    return new Promise((res, rej) => {
      const id = ++OCR.seq;
      let timer;
      const alive = () => { clearTimeout(timer); timer = setTimeout(() => ocrReset("no answer"), OCR_SILENCE); };
      const end = fn => v => { clearTimeout(timer); fn(v); };
      OCR.waits.set(id, { res: end(res), rej: end(rej), progress: m => { alive(); if (progress) progress(m); } });
      alive();
      if (signal) signal.addEventListener("abort", () => { if (OCR.waits.has(id) && OCR.worker) OCR.worker.postMessage({ type: "stop", target: id }); }, { once: true });
      OCR.worker.postMessage({ ...msg, id }, transfer || []);
    });
  }
  // Loads the models once per visit (the first visit also downloads them, about 30MB).
  function ocrBoot() {
    if (OCR.ready) return OCR.ready;
    const tell = msg => { for (const f of OCR.tells) f(msg); };
    const boot = (async () => {
      const total = OCR_FILES.reduce((a, f) => a + f[2], 0);
      let got = 0, shown = -1;
      const tick = n => {
        got += n;
        const pct = Math.min(99, Math.round(got / total * 100));
        if (pct !== shown) { shown = pct; tell(`글자 인식 모델 준비 중… ${pct}%`); }
      };
      const bufs = await Promise.all(OCR_FILES.map(f => ocrFile(f[1], f[2], tick)));
      const [det, rec, wasm] = bufs, dict = new TextDecoder().decode(bufs[3]).split("\n");
      if (dict[dict.length - 1] === "") dict.pop();
      tell("글자 인식 모델 여는 중…");
      const url = URL.createObjectURL(new Blob([`(${ocrWorkerMain.toString()})();`], { type: "text/javascript" }));
      const wk = new Worker(url);
      OCR.worker = wk;
      wk.onmessage = e => {
        const m = e.data, wt = OCR.waits.get(m.id);
        if (!wt) return;
        if (m.progress) { wt.progress(m.progress); return; }
        OCR.waits.delete(m.id);
        if (m.ok) wt.res(m); else wt.rej(new Error(m.error));
      };
      wk.onerror = e => { if (OCR.worker === wk) ocrReset((e && e.message) || "worker"); };
      try { await ocrCall({ type: "init", ortBase: ORT_BASE, det, rec, wasm, dict }, [det, rec, wasm]); }
      finally { URL.revokeObjectURL(url); }
    })();
    OCR.ready = boot;
    boot.catch(() => { if (OCR.ready === boot || !OCR.ready) ocrReset("boot"); });
    return boot;
  }
  // one read at a time: the models answer one request after another
  function ocrQueue(fn) { const run = OCR.queue.then(fn, fn); OCR.queue = run.catch(() => {}); return run; }
  // One photo → its text lines top to bottom, each with the reader's confidence (0–100).
  async function ocrPage(p, progress, signal) {
    const c = drawPage(p, 4000000), data = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
    const m = await ocrCall({ type: "read", w: c.width, h: c.height, data: data.buffer }, [data.buffer], progress, signal);
    return m.lines;
  }
  // A long receipt shot in parts: when the first photo's last lines come again, in the same order, at the top of
  // the next photo, they are kept once. The same line is rarely read twice exactly alike, so in a run of lines some
  // letters may differ. One line alone must be the same: two flavours of one product can differ in one word.
  // Where the two photos disagree about a price or a name, one copy is kept with a low score, so its item is marked
  // for checking; a copy that lost its name or its price gives way to the whole one.
  const plain = t => t.replace(/(\d)\s*원/g, "$1").replace(/(\d)\s*[,.]\s*(?=\d{3}(?!\d))/g, "$1");
  const lettersOf = t => plain(t).replace(/[^\p{L}]/gu, "");
  const numbersOf = t => (plain(t).match(/\d+/g) || []).join(" ");
  function edits(a, b) {
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      const next = [i];
      for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      row = next;
    }
    return row[b.length];
  }
  const closeName = (p, q) => { const n = Math.min(p.length, q.length); return n > 1 && edits(p, q) <= Math.max(1, Math.floor(n / 3)); };
  // 3: read alike, 2: the same line, 1: probably (counts only among lines that surely match), 0: another line
  function lineMatch(a, b) {
    const p = lettersOf(a), q = lettersOf(b), x = numbersOf(a), y = numbersOf(b), n = Math.min(p.length, q.length);
    if (!p && !q && !x && !y) return a.replace(/\s/g, "") === b.replace(/\s/g, "") ? 3 : 0;
    if (p === q && x === y) return 3;
    const near = p === q || (n >= 4 && edits(p, q) <= Math.max(1, Math.floor(n / 6)));
    const dx = x.replace(/ /g, ""), dy = y.replace(/ /g, "");
    if (x === y) return near ? 2 : P.dice(p, q) >= 0.5 || closeName(p, q) || (n < 2 && dx.length >= 4) ? 1 : 0;
    if (p === q && n > 1 && (!x || !y)) return 1;
    return near && Math.min(dx.length, dy.length) >= 3 && edits(dx, dy) <= 1 ? 1 : 0;
  }
  // Is a line at a photo's edge a damaged copy of the line the other photo has in that place?
  function copyOf(line, twin) {
    const p = lettersOf(line), q = lettersOf(twin || "");
    if (p.length > 1 && q.length > 1) return q.includes(p) || P.dice(p, q) >= 0.5 || (numbersOf(line) === numbersOf(twin) && closeName(p, q));
    const x = numbersOf(line).replace(/ /g, "");
    return x.length > 1 && numbersOf(twin || "").replace(/ /g, "").includes(x);
  }
  const hasPrice = t => /\d[\d,.]{2,}\D{0,3}$/.test(t);
  function joinParts(prev, next) {
    const doubt = new Set(), whole = new Map(), both = [...prev, ...next];
    // Do these lines add up to the receipt's total? When the total is in, it has the last word: the same thing bought
    // twice looks just like one line in both photos.
    const fits = lines => { const r = P.parseReceipt(lines); return r.total != null && r.items.reduce((a, i) => a + i.amount - i.discount, 0) - r.receiptDiscount === r.total; };
    const named = l => lettersOf(l.text).length > 1, priced = l => numbersOf(l.text) !== "";
    const better = (l, o) => named(l) !== named(o) ? (named(l) ? l : o) : priced(l) !== priced(o) ? (priced(l) ? l : o) : (o.conf || 0) > (l.conf || 0) ? o : l;
    // Lines outside the shared run: a damaged copy or a line without a price goes, a line with its own price stays.
    // After three shared lines the place is certain, so a poorly read line there is the other photo's line, cut in two.
    const extra = (list, twins, k) => list.filter((l, j) => {
      const twin = twins[j];
      if (!hasPrice(l.text)) return false;
      if (twin && k > 2 && l.conf < 90 && hasPrice(twin.text)) return false;
      if (!twin || !copyOf(l.text, twin.text)) return true;
      const same = numbersOf(l.text) === numbersOf(twin.text), p = lettersOf(l.text), q = lettersOf(twin.text);
      if (same && named(l) && !named(twin)) whole.set(twin, l);        // the other photo lost the name of this line
      else if (hasPrice(twin.text) && (!same || !q.includes(p))) doubt.add(twin);
      return false;
    });
    for (let k = Math.min(20, prev.length, next.length); k > 0; k--) {
      for (const [cutA, cutB] of k < 2 ? [[0, 0]] : [[0, 0], [1, 0], [0, 1], [1, 1], [2, 0], [0, 2], [2, 1], [1, 2], [2, 2]]) {
        const from = prev.length - cutA - k;
        if (from < 0 || cutB + k > next.length) continue;
        const run = [];
        let maybe = 0;
        for (let i = 0; i < k; i++) {
          const l = prev[from + i], o = next[cutB + i], m = lineMatch(l.text, o.text), keep = better(l, o);
          if (!m || (k === 1 && m < 3) || (m === 1 && ++maybe > Math.max(1, k / 3))) break;
          if (m < 3) doubt.add(keep);
          run.push(keep);
        }
        if (run.length < k || (k === 2 && maybe && !run.some(l => !doubt.has(l)))) { doubt.clear(); continue; }
        const twinsB = next.slice(0, cutB).map((_, j) => prev[from - cutB + j]);
        const joined = [
          ...prev.slice(0, from), ...extra(next.slice(0, cutB), twinsB, k), ...run,
          ...extra(prev.slice(from + k), next.slice(cutB + k), k), ...next.slice(cutB + k),
        ].map(l => whole.get(l) || l).map(l => doubt.has(l) ? { ...l, conf: Math.min(l.conf == null ? 100 : l.conf, 50) } : l);
        if (fits(joined) || !fits(both)) return joined;
        return both.map((l, i) => i >= prev.length + cutB && i < prev.length + cutB + k ? { ...l, conf: 50 } : l);
      }
    }
    // A few lines in common, each read a little differently: the same lines, or other flavours at the same price?
    // The receipt's total decides.
    for (let k = Math.min(3, prev.length, next.length); k > 0; k--) {
      const ends = prev.slice(-k), heads = next.slice(0, k);
      if (!ends.every((l, i) => lineMatch(l.text, heads[i].text))) continue;
      for (const pick of [better, l => l, (l, o) => o]) {
        const once = [...prev.slice(0, -k), ...ends.map((l, i) => ({ ...pick(l, heads[i]), conf: 50 })), ...next.slice(k)];
        if (fits(once) && !fits(both)) return once;
      }
    }
    return both;
  }
  // Reads the given photos as ONE receipt with PP-OCRv5. Resolves { r, rawText }; rejects { code }.
  async function readWithOcr(pages, signal, progress) {
    OCR.tells.add(progress);
    const work = ocrQueue(async () => {
      if (signal.aborted) throw { code: "cancelled" };
      try { await ocrBoot(); } catch (e) { throw { code: "x_ocr_load", detail: String((e && e.message) || e) }; }
      let lines = [];
      for (let i = 0; i < pages.length; i++) {
        if (signal.aborted) throw { code: "cancelled" };
        const tag = pages.length > 1 ? `사진 ${i + 1}/${pages.length} · ` : "";
        let got;
        try { got = await ocrPage(pages[i], msg => progress(tag + msg), signal); }
        catch (e) {
          if (signal.aborted) throw { code: "cancelled" };
          ocrReset("read failed");   // out of memory leaves the models unusable, so the next read starts fresh
          throw { code: "x_ocr_run", detail: String((e && e.message) || e) };
        }
        lines = joinParts(lines, got);
      }
      return lines;
    });
    const stop = new Promise((_, rej) => signal.addEventListener("abort", () => rej({ code: "cancelled" }), { once: true }));
    let lines;
    try { lines = await Promise.race([work, stop]); } finally { OCR.tells.delete(progress); }
    if (!lines.length) throw { code: "x_ocr_empty" };
    progress("읽은 글자를 정리하는 중…");
    return {
      r: P.parseReceipt(lines), rawText: lines.map(l => l.text).join("\n"),
      readBy: "PP-OCRv5로 이 폰에서 읽었어요. 읽을 때 사진을 어디로도 보내지 않았어요.",
    };
  }

  /* ---------- scan: from a photo to a draft ---------- */
  function photoDraft(res, pages, label) {
    const d = draftFromParsed(res.r, res.rawText || "");
    d.source = "ocr"; d.readBy = res.readBy; d.pages = pages; d.batchLabel = label || "";
    if (!res.r.items.length) d.note = "품목을 찾지 못했어요. 아래 ‘인식된 글자 보기’를 참고해 품목을 직접 넣어 주세요. 옆으로 누운 사진이면 취소한 뒤 ↻로 돌려 다시 읽어 주세요.";
    return d;
  }
  function readErrMsg(e) {
    switch (e && e.code) {
      case "x_ocr_load": return "글자 인식 모델(PP-OCRv5)을 불러오지 못했어요. 인터넷 연결을 확인하고 다시 읽어 주세요. 계속 안 되면 갤럭시 텍스트 추출로 넣어 주세요.";
      case "x_ocr_run": return "사진에서 글자를 읽다가 멈췄어요. 다시 읽거나, 계속 안 되면 갤럭시 텍스트 추출로 넣어 주세요.";
      case "x_ocr_empty": return "사진에서 글자를 찾지 못했어요. 영수증이 화면에 크고 반듯하게 나오게 다시 찍거나, 옆으로 누운 사진은 ↻로 돌려 주세요.";
      default: return "일시적인 오류로 읽지 못했어요. 다시 눌러 주세요.";
    }
  }
  // Reading and a batch own the scan tab until they end; starting another draft would overwrite one of the two.
  function busyReading() {
    if (!S.reading && !S.batch) return false;
    toast("읽던 사진을 먼저 마치거나 그만한 뒤에 해 주세요.");
    return true;
  }
  // One photo, or several photos of one long receipt
  async function readReceipt() {
    if (writeBlocker() || !S.pages.length || S.reading || S.batch) return;
    hideReadErr();
    const ctl = new AbortController(), pages = S.pages.slice();
    S.reading = ctl; setReading(true, "준비하는 중…");
    try {
      const res = await readWithOcr(pages, ctl.signal, msg => { if (S.reading === ctl) setReading(true, msg); });
      S.reading = null; setReading(false);
      openDraft(photoDraft(res, pages, ""));
    } catch (e) {
      S.reading = null; setReading(false);
      if (!e || e.code !== "cancelled") showReadErr(readErrMsg(e));
    }
  }
  function stopReading() { if (S.batch) endBatch(false); else if (S.reading) S.reading.abort(); }

  /* ---------- several photos = several receipts, one after another ---------- */
  // The receipt on screen and the next one are read at the same time, so the next is usually ready.
  function startBatch() {
    if (writeBlocker() || S.pages.length < 2 || S.reading || S.batch) return;
    hideReadErr();
    S.batch = { cur: 0, jobs: S.pages.map((page, i) => ({ page, i, state: "wait", ctl: null, res: null, err: null })) };
    renderPages(); pumpBatch(); showBatchCurrent();
  }
  const batchLabel = () => `영수증 ${S.batch.cur + 1}/${S.batch.jobs.length}`;
  function pumpBatch() {
    const b = S.batch;
    if (!b) return;
    for (let i = b.cur; i < b.jobs.length && i <= b.cur + 1; i++) if (b.jobs[i].state === "wait") runJob(b.jobs[i]);
  }
  async function runJob(j) {
    const b = S.batch;
    const ctl = new AbortController();
    j.state = "reading"; j.ctl = ctl; j.err = null;
    const onScreen = () => S.batch === b && b.jobs[b.cur] === j && j.ctl === ctl && !S.draft;
    const stale = () => j.ctl !== ctl || ctl.signal.aborted;   // stopped, or read again since: this result is not wanted
    try {
      const res = await readWithOcr([j.page], ctl.signal, msg => { if (onScreen()) setReading(true, `${batchLabel()} · ${msg}`); });
      if (stale()) return;
      j.res = res; j.state = "done";
    } catch (e) {
      if (stale() || (e && e.code === "cancelled")) return;
      j.state = "error"; j.err = e;
    }
    if (onScreen()) showBatchCurrent();
  }
  function showBatchCurrent() {
    const b = S.batch;
    if (!b) return;
    const j = b.jobs[b.cur];
    byId("batchActs").hidden = true; hideReadErr();
    if (j.state === "done") { setReading(false); openDraft(photoDraft(j.res, [j.page], batchLabel())); }
    else if (j.state === "error") { setReading(false); showReadErr(`${batchLabel()}: ${readErrMsg(j.err)}`); byId("batchActs").hidden = false; }
    else setReading(true, `${batchLabel()} 읽는 중이에요…`);
    updateReadBtn();
  }
  // after the receipt on screen was saved or skipped
  function nextInBatch() {
    const b = S.batch;
    if (!b) return;
    b.cur++;
    byId("saved").hidden = true; byId("scan-pick").hidden = false;
    if (b.cur >= b.jobs.length) { endBatch(true); return; }
    pumpBatch(); showBatchCurrent();
  }
  // finished: clear the photos; stopped early: keep only the photos not handled yet
  function endBatch(finished) {
    const b = S.batch;
    S.batch = null;
    if (b) {
      for (const j of b.jobs) if (j.state === "reading" && j.ctl) j.ctl.abort();
      const keep = finished ? [] : b.jobs.slice(b.cur).map(j => j.page);
      for (const p of S.pages) if (!keep.includes(p)) URL.revokeObjectURL(p.url);
      S.pages = keep;
    }
    setReading(false); byId("batchActs").hidden = true;
    renderPages();
  }

  /* ---------- review: drafts ---------- */
  const blankItem = () => ({ raw: "", name: "", spec: "", ocrName: "", ocrSpec: "", qty: 1, amount: 0, discount: 0, barcode: "", uncertain: false, productId: null, how: "", dismissed: false, notSameIds: [], category: "", memo: "" });
  const itemsSum = d => d.items.reduce((a, it) => a + (it.amount || 0) - (it.discount || 0), 0);
  const itemsTotal = d => d.items.some(it => it.amount) ? Math.max(0, itemsSum(d) - (d.receiptDiscount || 0)) : null;
  const manualDraft = () => ({
    manual: true, store: "", branch: "", date: today(), dateMissing: false, time: "", total: null, totalAuto: true, receiptDiscount: 0,
    items: [blankItem()], photoIds: null, editingId: null, createdAt: null, example: false, rawText: "", note: "",
  });
  function exampleDraft() {
    const it = (raw, name, spec, qty, amount, discount, uncertain) => ({ ...blankItem(), raw, name, spec, ocrName: name, ocrSpec: spec, qty, amount, discount, uncertain: !!uncertain });
    return {
      example: true, manual: false, store: "예시마트", branch: "성수점", date: today(), dateMissing: false, time: "18:42",
      total: 21640, receiptDiscount: 0, editingId: null, createdAt: null, photoIds: null, rawText: "", note: "",
      items: [
        it("흰우유1000ml", "흰우유", "1L", 1, 2980, 500),
        it("라면 5입", "라면", "5입", 1, 4580, 0),
        it("대란30구", "계란 대란", "30구", 1, 7990, 0),
        it("양파(망)", "양파", "1.5kg", 1, 3990, 0, true),
        it("국산콩두부", "국산콩 두부", "300g", 2, 2600, 0),
      ],
    };
  }
  // Only links an item automatically when it is clearly the same product: same barcode,
  // a receipt name the user already matched before, or the same name and size.
  function exactMatch(it) {
    if (it.barcode && S.byBarcode.has(it.barcode) && S.pById.has(S.byBarcode.get(it.barcode))) return { id: S.byBarcode.get(it.barcode), how: "barcode" };
    const a = S.byAlias.get(normName(it.raw));
    if (a && S.pById.has(a)) return { id: a, how: "alias" };
    const k = S.byKey.get(pkey(it.name, it.spec));
    if (k) return { id: k, how: "same" };
    return null;
  }
  function draftFromParsed(r, rawText) {
    const items = r.items.map(x => {
      const it = { ...blankItem(), raw: x.raw, name: x.name, spec: x.spec, ocrName: x.name, ocrSpec: x.spec, qty: x.qty, amount: x.amount ?? 0, discount: x.discount || 0, barcode: x.barcode || "", uncertain: !!x.uncertain };
      const m = exactMatch(it);
      if (m) { const p = S.pById.get(m.id); it.productId = p.id; it.name = p.name; it.spec = p.spec || ""; it.how = m.how; it.category = p.category || it.category; it.memo = p.memo || ""; }
      return it;
    });
    let store = r.store, branch = r.branch;
    if (store) {
      const best = storeNames().map(s => ({ s, v: P.dice(normName(s), normName(store)) })).sort((a, b) => b.v - a.v)[0];
      if (best && best.v >= 0.6) store = best.s;
    }
    if (branch) {
      const best = branchNames(store).map(s => ({ s, v: P.dice(normName(s), normName(branch)) })).sort((a, b) => b.v - a.v)[0];
      if (best && best.v >= 0.6) branch = best.s;
    }
    return {
      manual: false, example: false, store, branch, date: r.date || today(), dateMissing: !r.date, time: r.time || "",
      total: r.total ?? null, receiptDiscount: r.receiptDiscount || 0,
      items: items.length ? items : [blankItem()],
      note: items.length ? "" : "품목 줄을 찾지 못했어요. 아래 ‘인식된 글자 보기’를 참고해 품목을 직접 넣어 주세요.",
      rawText, photoIds: null, editingId: null, createdAt: null,
    };
  }
  // Receipt text from Galaxy text extraction (pasted or shared), read with the same rules as the in-app reader.
  function parseText(text) {
    const errEl = byId("pasteErr");
    errEl.hidden = true;
    const parsed = P.parseReceipt(String(text || "").split(/\r?\n/));
    if (!parsed.lineCount) { errEl.textContent = "붙여 넣은 글자가 없어요. 갤러리 텍스트 추출에서 전체 선택 → 복사한 뒤 다시 붙여 넣어 주세요."; errEl.hidden = false; return; }
    const d = draftFromParsed(parsed, text);
    d.source = "text";
    if (!parsed.items.length) d.note = "품목을 찾지 못했어요. 아래 ‘붙여 넣은 글자 보기’를 참고해 품목을 직접 넣어 주세요.";
    openDraft(d);
  }
  function openDraft(d) {
    S.draft = d;
    S.draftStats = computeStats(d.editingId);
    byId("saved").hidden = true;
    setTab("scan");
    renderReview();
    window.scrollTo(0, 0);
  }
  function closeDraft() {
    const wasEdit = S.draft && S.draft.editingId;
    S.draft = null; renderReview();
    if (wasEdit) setTab("receipts");
  }

  /* ---------- review: rendering ---------- */
  function cmpHtml(it, u) {
    if (!it.productId) return it.name.trim() ? "처음 기록하는 상품" : "";
    const s = S.draftStats.get(it.productId);
    if (!s) return "처음 기록하는 상품";
    const m = s.min;
    if (!m) return "가격이 적힌 기록이 아직 없는 상품";
    if (!(u > 0)) return `최저 ${won(m.unit)} · ${esc(where(m))}`;   // a free line is not a new lowest price
    const diff = Math.round(u - m.unit);
    if (diff < 0) return `<b class="good">최저가 갱신</b> 이전 최저 ${won(m.unit)} · ${esc(where(m))}`;
    if (diff === 0) return `최저가와 같아요 · ${esc(where(m))}`;
    return `<b class="bad">+${won(diff)}</b> 최저 ${won(m.unit)} · ${esc(where(m))}`;
  }
  function itemHtml(it, i, manual) {
    const top = manual
      ? `<span class="it-no">품목 ${i + 1}</span>`
      : `<input data-f="raw" autocorrect="off" value="${esc(it.raw)}" aria-label="영수증에 찍힌 이름" placeholder="영수증에 찍힌 이름">`;
    return `<div class="it${it.uncertain ? " unsure" : ""}" data-i="${i}">
      <div class="it-top">${top}<button type="button" class="icon-btn" data-act="del-item" aria-label="이 품목 빼기">✕</button></div>
      <div class="it-prod">
        <label class="mini"><span>상품명</span><input data-f="name" autocorrect="off" value="${esc(it.name)}" placeholder="예: 서울우유 흰우유" enterkeyhint="next"></label>
        <label class="mini"><span>규격</span><input data-f="spec" autocorrect="off" value="${esc(it.spec)}" placeholder="1L, 500g" enterkeyhint="next"></label>
      </div>
      <div class="ac-slot" data-k="ac"></div>
      <label class="mini"><span>분류 <small>같은 종류끼리 묶어 찾을 때 (예: 간약, 유산균)</small></span><span class="cat-field"><input data-f="category" autocorrect="off" value="${esc(it.category || "")}" placeholder="안 넣어도 돼요" enterkeyhint="next"><button type="button" class="icon-btn cat-open" data-act="cat-all" aria-label="등록된 분류 모두 보기">▾</button></span></label>
      <div class="ac-slot" data-k="acCat"></div>
      <label class="mini"><span>메모 <small>이 상품에 남겨 둘 내용 (예: 하루 2번 식후, 약사 추천)</small></span><textarea data-f="memo" autocorrect="off" rows="2" placeholder="안 넣어도 돼요">${esc(it.memo || "")}</textarea></label>
      <div class="it-nums">
        <label class="mini"><span>수량</span><input data-f="qty" inputmode="decimal" value="${esc(fmtQty(it.qty))}" autocomplete="off"></label>
        <label class="mini"><span>금액</span><input data-f="amount" inputmode="numeric" value="${it.amount ? esc(it.amount) : ""}" placeholder="0" autocomplete="off"></label>
        <label class="mini"><span>할인</span><input data-f="discount" inputmode="numeric" value="${it.discount ? esc(it.discount) : ""}" placeholder="0" autocomplete="off"></label>
        <div class="it-unit"><span data-k="ulabel"></span><b data-k="unit"></b></div>
      </div>
      <div class="it-foot"><span data-k="badge"></span><span data-k="cmp"></span></div>
      <div data-k="alt"></div>
      ${it.uncertain ? `<p class="unsure-note">흐릿하게 읽혔어요. 사진과 비교해 확인해 주세요.</p>` : ""}
    </div>`;
  }
  function updateItemDerived(card, it) {
    const u = ((it.amount || 0) - (it.discount || 0)) / (it.qty > 0 ? it.qty : 1);
    card.querySelector('[data-k="ulabel"]').textContent = unitLabel(it.spec);
    card.querySelector('[data-k="unit"]').textContent = won(u);
    const p = it.productId && S.pById.get(it.productId);
    const why = { barcode: "바코드가 같아요", alias: "전에 저장한 영수증과 같은 이름이에요" }[it.how];
    card.querySelector('[data-k="badge"]').innerHTML = p
      ? `<span class="badge known">기존 상품</span>${why ? ` <small>${why}</small> <button type="button" class="chip plain" data-act="unlink">다른 상품이에요</button>` : ""}`
      : it.name.trim() ? `<span class="badge new">새 상품으로 저장</span>` : `<span class="badge need">상품명 필요</span>`;
    card.querySelector('[data-k="cmp"]').innerHTML = cmpHtml(it, u);

    // "!" check: a similar product already exists. Nothing is linked unless the user picks one.
    const nameEl = card.querySelector('[data-f="name"]');
    const typing = S.draft && S.draft.manual && document.activeElement === nameEl;
    let html = "";
    if (!p && it.name.trim() && !it.dismissed && !typing) {
      const sug = P.suggestProducts(it, S.products, 3);
      it.lastSug = sug.map(x => x.p.id);
      if (sug.length) {
        html = `<div class="same-q" role="group" aria-label="같은 상품인지 확인">
          <span class="bang" aria-hidden="true">!</span>
          <div class="same-body">
            <p>비슷한 상품이 이미 있어요. 같은 상품인가요?</p>
            <div class="same-opts">${sug.map(x => `<button type="button" class="chip" data-act="use-product" data-id="${esc(x.p.id)}">같은 상품: ${esc(x.p.name)}${x.p.spec ? " " + esc(x.p.spec) : ""}${minOf(x.p.id) ? " · " + minOf(x.p.id) : ""}</button>`).join("")}<button type="button" class="chip plain" data-act="not-same">다른 상품이에요</button></div>
            <p class="note">고르지 않고 저장하면 새 상품으로 따로 저장돼요. 나중에 품목 탭에서 합칠 수 있어요.</p>
          </div></div>`;
      }
    }
    card.querySelector('[data-k="alt"]').innerHTML = html;
    card.classList.toggle("ask", !!html);
  }
  function updateTotals() {
    const d = S.draft, sumEl = byId("tsum"), chk = byId("tcheck");
    if (!d || !sumEl) return;
    const sum = itemsSum(d);
    sumEl.textContent = won(sum);
    // Typed in by hand: the total follows the items until the user writes a total of their own. Emptying the field turns it on again.
    if (d.totalAuto) {
      const el = byId("review").querySelector('[data-f="total"]');
      d.total = itemsTotal(d);
      if (el && el !== document.activeElement) el.value = d.total ?? "";
    }
    if (d.manual && (d.receiptDiscount || 0) > sum) { chk.className = "tcheck warn"; chk.textContent = "영수증 전체 할인이 품목 합계보다 커요. 할인 칸을 확인해 주세요."; return; }
    if (d.totalAuto) {
      chk.className = "tcheck";
      chk.textContent = d.total == null ? "품목에 금액을 넣으면 영수증 합계가 자동으로 들어가요." : "품목 금액을 더해 자동으로 넣었어요. 실제 낸 돈과 다르면 고쳐 주세요.";
      return;
    }
    if (d.total == null) { chk.className = "tcheck"; chk.textContent = "영수증 합계를 넣으면 품목 합계와 맞는지 확인해 드려요."; return; }
    const diff = d.total - (sum - (d.receiptDiscount || 0));
    const tip = d.source === "ocr" ? " 아래 ‘인식된 글자 보기’와 사진을 비교해 보세요." : "";
    if (Math.abs(diff) < 1) { chk.className = "tcheck ok"; chk.textContent = "✓ 품목 합계가 영수증 합계와 맞아요."; }
    else if (diff > 0) { chk.className = "tcheck warn"; chk.textContent = `품목 합계가 ${won(diff)} 적어요. 빠진 품목이나 잘못 읽은 금액이 있는지 확인해 주세요.${tip}`; }
    else { chk.className = "tcheck warn"; chk.textContent = `품목 합계가 ${won(-diff)} 많아요. 할인이 빠졌거나 금액을 잘못 읽었는지 확인해 주세요.${tip}`; }
  }
  function updateDup() {
    const d = S.draft, el = byId("dupWarn");
    if (!d || !el) return;
    const dup = d.example || d.total == null ? null : S.receipts.find(r => r.id !== d.editingId
      && normName(r.store) === normName(d.store) && r.date === d.date && r.total === d.total
      && (!r.time || !d.time || r.time === d.time));
    el.hidden = !dup;
    if (dup) el.textContent = `같은 영수증이 이미 저장돼 있는 것 같아요 (${storeName(dup)} · ${fmtDate(dup.date, true)} · ${won(dup.total)}). 두 번 저장하지 않도록 확인해 주세요.`;
  }
  function renderReview() {
    const d = S.draft, el = byId("review");
    if (!d) { el.hidden = true; el.innerHTML = ""; byId("scan-pick").hidden = false; return; }
    byId("scan-pick").hidden = true; byId("saved").hidden = true; el.hidden = false;
    const canSave = !d.example && S.dbState === "ready";
    const fromText = d.source === "text";
    const inBatch = !!(S.batch && d.batchLabel);
    const eyebrow = (inBatch ? d.batchLabel + " · " : "") + (d.example ? "예시 · 저장되지 않아요" : d.editingId ? "저장된 영수증 고치기" : d.manual ? "직접 입력" : fromText ? "붙여 넣은 글자 확인" : "읽은 내용 확인");
    const hint = d.example
      ? "영수증을 읽으면 이런 화면이 나와요. 틀린 곳을 고치고 저장하면 상품마다 최저가가 갱신돼요."
      : d.manual
      ? "상호와 날짜, 품목을 넣고 저장하세요. 상품명이나 상호를 치면 전에 쓴 이름이 아래에 떠요. 눌러서 고르면 같은 상품으로 묶여 최저가를 비교해요."
      : fromText
      ? "갤럭시가 뽑아 준 글자를 상호·날짜·품목으로 정리했어요. 틀린 곳을 고친 뒤 저장하세요. ! 표시가 뜬 품목은 기존 상품과 같은지 골라 주세요."
      : "글자 인식은 틀릴 수 있어요. 사진과 비교해 고친 뒤 저장하세요. ! 표시가 뜬 품목은 기존 상품과 같은지 골라 주세요.";
    const photos = d.editingId ? (d.photoIds || []).map(id => `<img data-photo="${esc(id)}" alt="영수증 사진" loading="lazy">`)
      : d.example || d.manual || fromText ? [] : (d.pages || S.pages).map(p => `<img src="${p.url}" alt="영수증 사진" style="${rotStyle(p.rot)}">`);
    el.innerHTML = `
    <div class="slip">
      <div class="slip-head"><span class="eyebrow">${eyebrow}</span><p class="hint">${hint}</p>${d.readBy ? `<p class="hint">${esc(d.readBy)}</p>` : ""}</div>
      ${d.note ? `<p class="warn">${esc(d.note)}</p>` : ""}
      <div class="fields">
        <label class="field"><span>상호</span><input data-f="store" autocorrect="off" value="${esc(d.store)}" placeholder="예: 이마트"></label>
        <label class="field"><span>지점</span><input data-f="branch" autocorrect="off" value="${esc(d.branch)}" placeholder="예: 성수점"></label>
        <label class="field"><span>날짜${d.dateMissing ? ' <b class="bad">· 못 읽어서 오늘로 넣었어요</b>' : ""}</span><input type="date" data-f="date" value="${esc(d.date)}"></label>
        <label class="field"><span>시각</span><input type="time" data-f="time" value="${esc(d.time)}"></label>
      </div>
      <div class="ac-slot" id="acHead"></div>
      <hr class="dash">
      <h2>품목 ${d.items.length}개</h2>
      <div class="items">${d.items.map((it, i) => itemHtml(it, i, d.manual)).join("")}</div>
      <div><button type="button" class="btn ghost small" data-act="add-item">+ 품목 추가</button></div>
      <hr class="dash">
      <div class="totals">
        <div class="tline"><span>품목 합계 <small class="hint">품목 할인 반영</small></span><b id="tsum"></b></div>
        <label class="tline"><span>영수증 전체 할인 <small class="hint">포인트·쿠폰 등</small></span><input data-f="receiptDiscount" inputmode="numeric" value="${d.receiptDiscount ? esc(d.receiptDiscount) : ""}" placeholder="0" autocomplete="off"></label>
        <label class="tline"><span>영수증 합계 <small class="hint">결제 금액</small></span><input data-f="total" inputmode="numeric" value="${esc(d.total ?? "")}" placeholder="합계" autocomplete="off"></label>
        <p class="tcheck" id="tcheck"></p>
      </div>
      <p class="warn" id="dupWarn" hidden></p>
      <p class="err" id="saveErr" role="alert" hidden></p>
      <div class="actions">
        <button type="button" class="btn primary" data-act="save" ${canSave ? "" : "disabled"}>${d.editingId ? "고친 내용 저장" : "저장"}</button>
        <button type="button" class="btn ghost" data-act="cancel">${d.example ? "닫기" : inBatch ? "이 영수증 건너뛰기" : "취소"}</button>
        ${inBatch ? `<button type="button" class="btn ghost" data-act="batch-end">나머지 그만하기</button>` : ""}
      </div>
    </div>
    ${photos.length ? `<details class="card"><summary>사진 보기 (${photos.length}장)</summary><div class="photo-col">${photos.join("")}</div></details>` : ""}
    ${d.rawText ? `<details class="card"><summary>${fromText ? "붙여 넣은 글자 보기" : "인식된 글자 보기"}</summary><pre class="rawtext">${esc(d.rawText)}</pre></details>` : ""}`;
    el.querySelectorAll(".it").forEach(card => updateItemDerived(card, d.items[+card.dataset.i]));
    updateTotals(); updateDup();
    hydratePhotos(el);
  }

  /* ---------- review: suggestions under the fields ---------- */
  function acProducts(q, exceptId) {
    const nq = normName(q);
    if (!nq) return [];
    const out = [];
    for (const p of S.products) {
      if (p.id === exceptId) continue;
      const pn = normName(p.name);
      if (!pn) continue;
      let s = pn.startsWith(nq) ? 1 : pn.includes(nq) ? 0.85 : 0;
      if (!s) {
        s = P.dice(nq, pn);
        if (nq.length >= 2 && P.words(p.name).some(w => nq.includes(normName(w)) || normName(w).includes(nq))) s = Math.max(s, 0.6);
        for (const a of p.aliases || []) if (nq.length >= 2 && a.includes(nq)) s = Math.max(s, 0.7);
      }
      if (s >= 0.4) out.push({ p, s });
    }
    return out.sort((a, b) => b.s - a.s || lastUsed(b.p.id).localeCompare(lastUsed(a.p.id))).slice(0, 6);
  }
  function acNames(q, names) {
    const nq = normName(q);
    const list = names.filter(n => normName(n) !== nq).map(n => {
      const nn = normName(n);
      return { n, s: !nq ? 0.5 : nn.startsWith(nq) ? 1 : nn.includes(nq) ? 0.85 : P.dice(nq, nn) };
    }).filter(x => x.s >= 0.4);
    return list.sort((a, b) => b.s - a.s).slice(0, nq ? 6 : 5).map(x => x.n);
  }
  const acHtml = opts => opts.length
    ? `<ul class="ac" role="listbox" aria-label="전에 쓴 이름">${opts.map(o => `<li><button type="button" class="ac-opt" data-act="ac-pick" data-kind="${o.kind}" data-val="${esc(o.val)}">${o.html}</button></li>`).join("")}</ul>`
    : "";
  function showProductAc(card, it) {
    const opts = acProducts(it.name.trim(), it.productId).map(x => ({
      kind: "product", val: x.p.id,
      html: `<b>${esc(x.p.name)}</b>${x.p.spec ? ` <span>${esc(x.p.spec)}</span>` : ""}${minOf(x.p.id) ? `<small>${minOf(x.p.id)}</small>` : ""}`,
    }));
    card.querySelector('[data-k="ac"]').innerHTML = acHtml(opts);
  }
  function showHeadAc(field) {
    const d = S.draft, slot = byId("acHead");
    if (!d || !slot) return;
    const names = field === "store" ? acNames(d.store, storeNames()) : acNames(d.branch, branchNames(d.store));
    slot.innerHTML = acHtml(names.map(n => ({ kind: field, val: n, html: `<b>${esc(n)}</b>` })));
  }
  // Categories the user has given products, most used first
  function allCategories() {
    const m = new Map();
    for (const p of S.products) {
      const c = (p.category || "").trim();
      if (!c) continue;
      const e = m.get(normName(c));
      if (e) e.n++; else m.set(normName(c), { c, n: 1 });
    }
    return [...m.values()].sort((a, b) => b.n - a.n || a.c.localeCompare(b.c, "ko")).map(x => x.c);
  }
  // all: every registered category (the ▾ button); otherwise the ones matching what is typed
  const catOpts = (names, kind) => acHtml(names.map(n => ({ kind, val: n, html: `<b>${esc(n)}</b>` })));
  function showCatAc(card, it, all) {
    const slot = card.querySelector('[data-k="acCat"]');
    slot.innerHTML = catOpts(all ? allCategories() : acNames(it.category || "", allCategories()), "category");
    slot.dataset.all = all ? "1" : "0";
  }
  // the category box in a product's details (품목 탭) works the same way
  const pcatSlot = inp => inp.closest(".pedit").querySelector(".ac-slot");
  function showPcatAc(inp, all) {
    const slot = pcatSlot(inp);
    slot.innerHTML = catOpts(all ? allCategories() : acNames(inp.value, allCategories()), "pcat");
    slot.dataset.all = all ? "1" : "0";
  }
  // shows the product's category and memo in a card after it is linked to a product
  function setCategoryField(card, it) {
    const ce = card.querySelector('[data-f="category"]'), me = card.querySelector('[data-f="memo"]');
    if (ce) ce.value = it.category || "";
    if (me) me.value = it.memo || "";
  }
  function linkProduct(card, it, p) {
    it.productId = p.id; it.name = p.name; it.spec = p.spec || ""; it.how = "pick"; it.dismissed = false;
    if (p.category) it.category = p.category;
    if (p.memo) it.memo = p.memo;
    card.querySelector('[data-f="name"]').value = it.name;
    card.querySelector('[data-f="spec"]').value = it.spec;
    setCategoryField(card, it);
    card.querySelector('[data-k="ac"]').innerHTML = "";
    updateItemDerived(card, it);
    updateTotals();
  }

  const review = byId("review");
  review.addEventListener("input", e => {
    const t = e.target, d = S.draft, f = t.dataset && t.dataset.f;
    if (!d || !f) return;
    const card = t.closest(".it");
    if (card) {
      const it = d.items[+card.dataset.i];
      if (!it) return;
      if (f === "raw") it.raw = t.value;
      else if (f === "name" || f === "spec") {
        it[f] = t.value;
        const k = S.byKey.get(pkey(it.name, it.spec));
        it.productId = k || null; it.how = k ? "same" : ""; it.dismissed = false;
        if (k && !it.category && S.pById.get(k).category) { it.category = S.pById.get(k).category; setCategoryField(card, it); }
        if (k && !it.memo && S.pById.get(k).memo) { it.memo = S.pById.get(k).memo; setCategoryField(card, it); }
        if (f === "name") showProductAc(card, it);
      }
      else if (f === "category") { it.category = t.value; showCatAc(card, it); }
      else if (f === "memo") it.memo = t.value;
      else if (f === "qty") it.qty = num(t.value) ?? 0;
      else if (f === "amount") it.amount = int(t.value) ?? 0;
      else if (f === "discount") it.discount = Math.abs(int(t.value) ?? 0);
      updateItemDerived(card, it);
    } else if (f === "total") { d.total = int(t.value); if (d.manual) d.totalAuto = !t.value.trim(); }
    else if (f === "receiptDiscount") d.receiptDiscount = Math.abs(int(t.value) ?? 0);
    else if (f === "date") { d.date = t.value; d.dateMissing = false; }
    else { d[f] = t.value; if (f === "store" || f === "branch") showHeadAc(f); }
    updateTotals(); updateDup();
  });
  review.addEventListener("focusin", e => {
    const t = e.target, d = S.draft, f = t.dataset && t.dataset.f;
    if (!d || !f) return;
    if (f === "name") { const card = t.closest(".it"); const it = d.items[+card.dataset.i]; if (it) showProductAc(card, it); }
    else if (f === "category") { const card = t.closest(".it"); const it = d.items[+card.dataset.i]; if (it) showCatAc(card, it); }
    else if (f === "store" || f === "branch") showHeadAc(f);
  });
  review.addEventListener("focusout", e => {
    const t = e.target, f = t.dataset && t.dataset.f;
    if (!f) return;
    if (f === "total") setTimeout(updateTotals);
    setTimeout(() => {
      const a = document.activeElement;
      if (a && a.closest && a.closest(".ac")) return;
      if (f === "name") {
        const card = t.closest(".it");
        if (!card || !card.isConnected || !S.draft) return;
        card.querySelector('[data-k="ac"]').innerHTML = "";
        const it = S.draft.items[+card.dataset.i];
        if (it) updateItemDerived(card, it);
      } else if (f === "category") {
        const card = t.closest(".it");
        if (card && card.isConnected) card.querySelector('[data-k="acCat"]').innerHTML = "";
      } else if (f === "store" || f === "branch") {
        const slot = byId("acHead");
        if (slot && !(a && (a.dataset.f === "store" || a.dataset.f === "branch"))) slot.innerHTML = "";
      }
    }, 180);
  });
  // keep the field focused while a suggestion is tapped
  const keepFocus = e => { if (e.target.closest && e.target.closest(".ac-opt, .cat-open")) e.preventDefault(); };
  review.addEventListener("pointerdown", keepFocus);
  review.addEventListener("mousedown", keepFocus);
  const itemList = byId("itemList");
  const isPcat = el => el && el.id && el.id.startsWith("pe-cat-");
  itemList.addEventListener("input", e => { if (isPcat(e.target)) showPcatAc(e.target, false); });
  itemList.addEventListener("focusin", e => { if (isPcat(e.target)) showPcatAc(e.target, false); });
  itemList.addEventListener("focusout", e => {
    const t = e.target;
    if (!isPcat(t)) return;
    setTimeout(() => {
      const a = document.activeElement;
      if ((a && a.closest && a.closest(".ac")) || !t.isConnected) return;
      pcatSlot(t).innerHTML = "";
    }, 180);
  });
  itemList.addEventListener("pointerdown", keepFocus);
  itemList.addEventListener("mousedown", keepFocus);
  review.addEventListener("keydown", e => {
    if (e.key === "Escape") {
      const card = e.target.closest && e.target.closest(".it");
      if (card) { card.querySelector('[data-k="ac"]').innerHTML = ""; card.querySelector('[data-k="acCat"]').innerHTML = ""; }
      const head = byId("acHead");
      if (head) head.innerHTML = "";
    }
  });

  /* ---------- 한글 지우기: 글자 하나가 아니라 마지막 자음·모음 하나씩 ---------- */
  // While a letter is being composed the keyboard already does this. A finished letter is deleted whole, so what is left
  // of it is put back here: 값 → 갑 → 가 → ㄱ. The keyboard does not know that letter is open again, so a consonant or
  // vowel typed next to it is joined to it here too, but never while the keyboard is still composing.
  const hangul = (() => {
    const CHO = [..."ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ"], JUNG = [..."ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ"], JONG = ["", ..."ㄱㄲㄳㄴㄵㄶㄷㄹㄺㄻㄼㄽㄾㄿㅀㅁㅂㅄㅅㅆㅇㅈㅊㅋㅌㅍㅎ"];
    const PAIR = { "ㄳ": "ㄱㅅ", "ㄵ": "ㄴㅈ", "ㄶ": "ㄴㅎ", "ㄺ": "ㄹㄱ", "ㄻ": "ㄹㅁ", "ㄼ": "ㄹㅂ", "ㄽ": "ㄹㅅ", "ㄾ": "ㄹㅌ", "ㄿ": "ㄹㅍ", "ㅀ": "ㄹㅎ", "ㅄ": "ㅂㅅ", "ㅘ": "ㅗㅏ", "ㅙ": "ㅗㅐ", "ㅚ": "ㅗㅣ", "ㅝ": "ㅜㅓ", "ㅞ": "ㅜㅔ", "ㅟ": "ㅜㅣ", "ㅢ": "ㅡㅣ" };
    const ONE = Object.fromEntries(Object.entries(PAIR).map(([k, v]) => [v, k]));
    const isLetter = c => c >= "가" && c <= "힣", isJamo = c => c >= "ㄱ" && c <= "ㅣ";
    const make = (c, v, f) => String.fromCharCode(0xAC00 + (CHO.indexOf(c) * 21 + JUNG.indexOf(v)) * 28 + JONG.indexOf(f || ""));
    const split = ch => { const n = ch.charCodeAt(0) - 0xAC00; return [CHO[Math.floor(n / 588)], JUNG[Math.floor(n / 28) % 21], JONG[n % 28]]; };
    const keys = ch => (isLetter(ch) ? split(ch).filter(Boolean) : [ch]).flatMap(j => [...(PAIR[j] || j)]);
    function dropLast(ch) {
      const [c, v, f] = split(ch);
      if (f) return make(c, v, PAIR[f] ? PAIR[f][0] : "");
      return PAIR[v] ? make(c, PAIR[v][0]) : c;
    }
    // types the text again, key by key, the way a two-set keyboard puts letters together
    function join(text) {
      let out = "", c = "", v = "", f = "";
      const flush = () => { out += c && v ? make(c, v, f) : c + v; c = v = f = ""; };
      for (const k of [...text].flatMap(keys)) {
        if (JUNG.includes(k)) {
          if (f) { const last = PAIR[f] ? PAIR[f][1] : f; f = PAIR[f] ? PAIR[f][0] : ""; flush(); c = last; v = k; }
          else if (!v) v = k;
          else if (ONE[v + k]) v = ONE[v + k];
          else { flush(); v = k; }
        } else if (c && v && !f && JONG.includes(k)) f = k;
        else if (f && ONE[f + k]) f = ONE[f + k];
        else { flush(); c = k; }
      }
      flush();
      return out;
    }
    return { isLetter, isJamo, dropLast, join };
  })();
  (() => {
    const isText = el => el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(text|search)$/.test(el.type)));
    let snap = null, keySel = null, sel = null, open = null, pend = null, composing = false, lastDel = 0, quick = 0, own = false;
    const put = (el, value, caret) => { el.value = value; el.setSelectionRange(caret, caret); };
    const note = e => { snap = isText(e.target) ? { el: e.target, v: e.target.value } : null; };   // the text as it was before the next change
    const tell = el => { own = true; try { el.dispatchEvent(new Event("input", { bubbles: true })); } finally { own = false; } };
    // Joins what was typed right after the letter that deleting left open. head and tail are the text around that place when
    // the letter was opened; they are never touched, and if they are no longer there the letter counts as finished.
    function mend(el) {
      const o = open;
      if (!o || o.el !== el) return false;
      const v = el.value, at = el.selectionStart, from = o.head.length, zone = v.slice(from, v.length - o.tail.length);
      if (v.length <= from + o.tail.length || !v.startsWith(o.head) || !v.endsWith(o.tail)) { open = null; return false; }
      let n = 0;
      while (n < zone.length && (hangul.isLetter(zone[n]) || hangul.isJamo(zone[n]))) n++;
      const part = zone.slice(0, n), whole = n > 1 && [...part].some(hangul.isJamo) ? hangul.join(part) : part;
      if (whole !== part) put(el, o.head + whole + zone.slice(n) + o.tail, at >= from + n ? at - n + whole.length : Math.min(at, from + whole.length));
      // the last letter can still take a consonant; once something else follows, it is finished
      open = n < zone.length ? null : { el, head: o.head + whole.slice(0, -1), tail: o.tail };
      return whole !== part;
    }
    document.addEventListener("selectionchange", () => { const el = document.activeElement; sel = isText(el) ? { el, a: el.selectionStart, b: el.selectionEnd } : null;
      // the caret was moved away (a tap, an arrow key): the open letter is finished
      if (open && !composing && !(sel && open.el === el && sel.a === sel.b && sel.a === el.value.length - open.tail.length)) open = null;
    });
    document.addEventListener("keydown", e => { keySel = isText(e.target) ? { el: e.target, a: e.target.selectionStart, b: e.target.selectionEnd, code: e.code, repeat: e.repeat } : null; note(e); }, true);
    document.addEventListener("focusin", note, true);
    document.addEventListener("beforeinput", note, true);
    document.addEventListener("input", e => {
      const el = e.target;
      if (own || !isText(el)) return;
      if (pend) { clearTimeout(pend.timer); pend = null; }
      const old = snap && snap.el === el ? snap.v : null, was = [keySel, sel].find(x => x && x.el === el), type = e.inputType || "";
      const otherKey = keySel && keySel.code && keySel.code !== "Backspace", repeat = !!(keySel && keySel.repeat);   // phones do not say which key it was
      note(e); keySel = null;
      const at = el.selectionStart, v = el.value;
      const oneGone = old != null && old.length === v.length + 1 && hangul.isLetter(old[at] || "") && old.slice(0, at) + old.slice(at + 1) === v;
      if (oneGone && /^(deleteContentBackward|deleteCompositionText|insertCompositionText)$/.test(type) && !otherKey && !(was && was.a !== was.b)) {
        const now = performance.now();
        quick = now - lastDel < 90 ? quick + 1 : 0;
        lastDel = now; open = null;
        if (repeat || quick > 2) return;   // the key is held down: whole letters, or clearing a field takes forever
        // Some keyboards write the rest of the letter themselves right after deleting it, so wait and see if this one does.
        // Until then the page is not told: 사과즙 must not count as 사과 for a moment and take over its category and memo.
        e.stopImmediatePropagation();
        const run = leaving => {
          pend = null;
          if (el.value !== v) return;
          const rest = v.slice(0, at) + hangul.dropLast(old[at]) + v.slice(at);
          if (leaving) el.value = rest;
          else if (document.activeElement === el && el.selectionStart === at && el.selectionEnd === at) {
            open = { el, head: v.slice(0, at), tail: v.slice(at) };
            put(el, rest, at + 1);
            snap = { el, v: rest };
          }
          tell(el);
        };
        pend = { run, timer: setTimeout(run, 30, false) };
        return;
      }
      if (/^delete/.test(type)) lastDel = performance.now();
      if (!e.isComposing && mend(el)) note(e);
    }, true);
    document.addEventListener("compositionstart", () => { composing = true; }, true);
    document.addEventListener("compositionend", e => { composing = false; if (isText(e.target) && mend(e.target)) tell(e.target); }, true);
    document.addEventListener("focusout", e => {
      composing = false;
      if (pend) { clearTimeout(pend.timer); pend.run(true); }
      if (isText(e.target) && mend(e.target)) tell(e.target);
      open = null;
    }, true);
  })();

  /* ---------- save ---------- */
  async function saveDraft(btn) {
    const d = S.draft;
    if (!d || d.example || S.dbState !== "ready") return;
    const errEl = byId("saveErr");
    // what is saved is what was on screen when 저장 was pressed: a copy, checked once
    const items = d.items.filter(it => it.name.trim() || it.raw.trim() || it.amount || it.discount).map(it => ({ ...it }));
    const top = { store: d.store.trim(), branch: d.branch.trim(), date: d.date, time: d.time || "", total: d.total ?? null, receiptDiscount: d.receiptDiscount || 0 };
    const problems = [];
    if (!d.store.trim()) problems.push("상호를 넣어 주세요.");
    if (!validDate(d.date)) problems.push("날짜를 넣어 주세요.");
    if (!items.length) problems.push("품목이 하나도 없어요.");
    if (items.some(it => !it.name.trim())) problems.push("상품명이 빈 품목이 있어요.");
    if (items.some(it => !(it.qty > 0))) problems.push("수량이 0인 품목이 있어요.");
    if (items.some(it => (it.discount || 0) > (it.amount || 0))) problems.push("할인이 금액보다 큰 품목이 있어요. 할인 칸을 확인해 주세요.");
    if (d.manual && top.receiptDiscount > itemsSum({ items })) problems.push("영수증 전체 할인이 품목 합계보다 커요. 할인 칸을 확인해 주세요.");
    if (problems.length) { errEl.textContent = problems.join(" "); errEl.hidden = false; return; }
    errEl.hidden = true;
    const label = btn.textContent;
    btn.disabled = true; S.saving = true; byId("review").inert = true;
    let lost = 0;
    try {
      const prevStats = computeStats(d.editingId), now = nowIso();
      const photos = [];
      const ownPages = d.pages || S.pages;
      if (!d.editingId && !d.manual && d.source !== "text" && ownPages.length) {
        btn.textContent = "사진 줄이는 중…";
        for (const p of ownPages) {
          try { photos.push({ id: uid(), blob: await canvasBlob(drawPage(p, 1500000), 0.8), type: "image/jpeg", createdAt: now }); }
          catch { lost++; /* the receipt still saves without this photo */ }
        }
      }
      const fresh = new Map(), touched = new Map(), outItems = [];
      const touch = pid => {
        let t = touched.get(pid);
        if (!t) {
          const p = S.pById.get(pid);
          t = { rec: { ...p, aliases: [...(p.aliases || [])], barcodes: [...(p.barcodes || [])], notSame: [...(p.notSame || [])] }, changed: false };
          touched.set(pid, t);
        }
        return t;
      };
      for (const it of items) {
        const name = it.name.trim(), spec = it.spec.trim(), key = pkey(name, spec), alias = normName(it.raw);
        const cat = (it.category || "").trim(), memo = (it.memo || "").trim();
        let pid = (it.productId && S.pById.has(it.productId)) ? it.productId : S.byKey.get(key);
        if (!pid) {
          let np = fresh.get(key);
          if (!np) { np = { id: uid(), name, spec, category: cat, memo, aliases: [], barcodes: [], notSame: [], createdAt: now, updatedAt: now }; fresh.set(key, np); }
          if (cat && !np.category) np.category = cat;
          if (memo && !np.memo) np.memo = memo;
          addTo(np.aliases, alias); addTo(np.barcodes, it.barcode);
          // "다른 상품이에요": remember the pair so it is not flagged as similar again
          for (const o of it.dismissed ? (it.notSameIds || []) : []) {
            if (!S.pById.has(o)) continue;
            addTo(np.notSame, o);
            const t = touch(o);
            if (addTo(t.rec.notSame, np.id)) t.changed = true;
          }
          pid = np.id;
        } else {
          const t = touch(pid);
          if (addTo(t.rec.aliases, alias)) t.changed = true;
          if (addTo(t.rec.barcodes, it.barcode)) t.changed = true;
          // a category typed here is the product's category from now on (an empty box changes nothing)
          const was = S.pById.get(pid);
          if (cat && cat !== (was.category || "")) { t.rec.category = cat; t.changed = true; }
          if (memo && memo !== (was.memo || "")) { t.rec.memo = memo; t.changed = true; }
        }
        const amount = it.amount || 0, discount = it.discount || 0;
        outItems.push({ raw: it.raw.trim(), productId: pid, name, spec, qty: it.qty, amount, discount, paid: amount - discount, barcode: it.barcode || "" });
      }
      const body = {
        id: d.editingId || uid(), ...top, manual: !!d.manual, totalAuto: !!(d.manual && d.totalAuto), items: outItems,
        photoIds: d.editingId ? (d.photoIds || []) : photos.map(p => p.id),
        createdAt: d.createdAt || now, updatedAt: now,
      };
      btn.textContent = "저장 중…";
      await DB.write(["receipts", "products", "photos"], o => {
        for (const np of fresh.values()) o.products.put(np);
        for (const t of touched.values()) if (t.changed) o.products.put({ ...t.rec, updatedAt: now });
        for (const ph of photos) o.photos.put(ph);
        o.receipts.put(body);
      });
      requestPersist();
      await reload();
      renderStats(); renderReminder();
      showSaved(body, prevStats, !!d.editingId, [...fresh.values()].map(p => p.id));
      if (lost) toast(`영수증은 저장했지만 사진 ${lost}장은 저장하지 못했어요.`);
    } catch (e) {
      btn.disabled = false; btn.textContent = label;
      errEl.textContent = dbErrMsg(e);
      errEl.hidden = false;
    } finally { S.saving = false; byId("review").inert = false; }
  }
  function requestPersist() {
    if (LS.get("persistAsked", false) || !(navigator.storage && navigator.storage.persist)) return;
    LS.set("persistAsked", true);
    navigator.storage.persist().catch(() => {});
  }
  function showSaved(rc, prev, wasEdit, newIds) {
    const better = [], worse = [], first = [];
    let free = 0;
    for (const it of rc.items) {
      const s = prev.get(it.productId), u = unitOf(it);
      if (!s) first.push(it);
      else if (!s.min || !(u > 0)) free++;
      else if (u < s.min.unit - 0.5) better.push({ it, u, m: s.min });
      else if (u > s.min.unit + 0.5) worse.push({ it, u, m: s.min });
    }
    const similarNew = newIds.filter(id => (S.similar.get(id) || []).length).length;
    const fromText = S.draft && S.draft.source === "text";
    const label = S.draft && S.draft.batchLabel, inBatch = !!(S.batch && label && !wasEdit);
    const more = inBatch && S.batch.cur + 1 < S.batch.jobs.length, nextNo = inBatch ? `${S.batch.cur + 2}/${S.batch.jobs.length}` : "";
    S.draft = null;
    review.hidden = true; review.innerHTML = "";
    if (!wasEdit) { if (fromText) byId("pasteText").value = ""; else if (!inBatch) clearPages(); }
    if (inBatch && !more) endBatch(true);
    byId("scan-pick").hidden = true;
    const li = (x, extra) => `<li><b>${esc(x.it.name)}</b> ${esc(x.it.spec)} ${won(x.u)} <span class="hint">${extra}</span></li>`;
    const el = byId("saved");
    el.hidden = false;
    el.innerHTML = `<div class="card saved">
      <div><span class="eyebrow">${inBatch ? label + " · " : ""}${wasEdit ? "고친 내용을 저장했어요" : "저장했어요"}</span>
      <h2>${esc(storeName(rc))} · ${fmtDate(rc.date)} · 품목 ${rc.items.length}개</h2></div>
      ${better.length ? `<div><h3 class="good">최저가 갱신 ${better.length}개</h3><ul>${better.map(x => li(x, `이전 최저 ${won(x.m.unit)} · ${esc(where(x.m))}`)).join("")}</ul></div>` : ""}
      ${worse.length ? `<div><h3 class="bad">전에 더 싸게 산 품목 ${worse.length}개</h3><ul>${worse.map(x => li(x, `최저 ${won(x.m.unit)} · ${esc(where(x.m))} (+${won(x.u - x.m.unit)})`)).join("")}</ul></div>` : ""}
      ${first.length ? `<p class="hint">처음 기록한 상품 ${first.length}개</p>` : ""}
      ${similarNew ? `<p class="warn">새로 저장한 상품 중 ${similarNew}개는 비슷한 상품이 이미 있어요. 품목 탭에서 <span class="bang-sm" aria-hidden="true">!</span> 표시를 눌러 같은 상품이면 합칠 수 있어요.</p>` : ""}
      ${free ? `<p class="hint">0원이거나 전에 산 가격이 없어서 비교하지 못한 품목 ${free}개</p>` : ""}
      ${!better.length && !worse.length && !first.length && !free ? `<p class="hint">모든 품목이 지금까지의 최저가와 같아요.</p>` : ""}
      <div class="actions">${more
        ? `<button type="button" class="btn primary" data-act="batch-next">다음 영수증 보기 (${nextNo})</button><button type="button" class="btn ghost" data-act="batch-end">나머지 그만하기</button>`
        : `<button type="button" class="btn primary" data-act="next">${wasEdit ? "스캔으로" : "다음 영수증"}</button><button type="button" class="btn" data-act="goto-items">품목 보기</button>`}</div>
    </div>`;
    window.scrollTo(0, 0);
  }

  /* ---------- items tab ---------- */
  function stateHtml() {
    if (S.dbState === "none") return `<div class="empty"><h2>기록을 저장할 수 없어요</h2><p class="hint">이 브라우저는 기기 안 저장소를 쓸 수 없어요. 사생활 보호(시크릿) 모드라면 일반 창에서 열어 주세요.</p></div>`;
    return `<div class="empty"><p class="hint">기록을 불러오는 중…</p></div>`;
  }
  function emptyItemsHtml() {
    return `<div class="empty">
      <h2>아직 기록된 품목이 없어요</h2>
      <p class="hint">영수증을 저장하면 상품마다 가장 싸게 산 가격, 날짜, 매장이 여기에 쌓이고, 새 영수증을 넣을 때마다 바로 바뀌어요.</p>
      <div class="plist"><div class="prow static">
        <span class="pname">흰우유<small>1L</small></span>
        <span class="pmin"><span class="lbl">최저</span> <em>2,480원</em></span>
        <span class="pmeta"><span>${fmtDate("2026-09-03", true)} · 예시마트 성수점</span><span>최근 2,980원 <b class="bad">+500원</b></span><span>4회 구매</span></span>
      </div></div>
      <p class="ex-label">위 줄은 화면 예시예요</p>
      <div><button type="button" class="btn primary" data-act="tab" data-tab="scan">첫 영수증 넣기</button></div>
    </div>`;
  }
  function productDetailHtml(p, s) {
    const rows = s.buys.map(b => `<tr><td>${fmtDate(b.date)}</td><td>${esc(storeName(b))}</td><td class="n">${b === s.min ? `<em class="price-tag">${won(b.unit)}</em>` : won(b.unit)}</td><td class="n">${esc(fmtQty(b.qty))}</td><td class="act"><button type="button" class="mini-link" data-act="edit-r" data-id="${esc(b.rid)}">영수증 고치기</button></td></tr>`).join("");
    const sims = (S.similar.get(p.id) || []).map(id => S.pById.get(id)).filter(Boolean);
    const others = S.products.filter(x => x.id !== p.id && S.stats.has(x.id))
      .sort((a, b) => (a.name || "").localeCompare(b.name || "", "ko"))
      .map(x => `<option value="${esc(x.id)}">${esc(x.name)}${x.spec ? " " + esc(x.spec) : ""}</option>`).join("");
    return `<div class="pdetail">
      ${sims.length ? `<div class="sim">
        <p><span class="bang-sm" aria-hidden="true">!</span> 비슷한 상품이 따로 저장돼 있어요. 같은 상품이면 합치세요.</p>
        ${sims.map(o => `<div class="sim-row"><span>${esc(o.name)}${o.spec ? " " + esc(o.spec) : ""}${minOf(o.id) ? " · " + minOf(o.id) : ""}</span>
          <span class="actions"><button type="button" class="chip" data-act="merge" data-src="${esc(o.id)}" data-dst="${esc(p.id)}">이 상품으로 합치기</button><button type="button" class="chip plain" data-act="not-same-p" data-a="${esc(p.id)}" data-b="${esc(o.id)}">다른 상품</button></span></div>`).join("")}
      </div>` : ""}
      <div class="tablewrap"><table class="hist">
        <thead><tr><th>날짜</th><th>매장</th><th class="n">${unitLabel(p.spec)}</th><th class="n">수량</th><th class="act"><span class="sr-only">고치기</span></th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
      ${(p.aliases || []).length ? `<div class="aliases"><span class="hint">영수증에 찍힌 이름</span>${p.aliases.map(a => `<code>${esc(a)}</code>`).join("")}</div>` : ""}
      <div class="pedit">
        <div class="it-prod">
          <label class="mini"><span>상품명</span><input autocorrect="off" id="pe-name-${esc(p.id)}" value="${esc(p.name)}"></label>
          <label class="mini"><span>규격</span><input autocorrect="off" id="pe-spec-${esc(p.id)}" value="${esc(p.spec || "")}"></label>
        </div>
        <label class="mini"><span>분류 (예: 간약, 유산균)</span><span class="cat-field"><input autocorrect="off" id="pe-cat-${esc(p.id)}" value="${esc(p.category || "")}" placeholder="분류 없음"><button type="button" class="icon-btn cat-open" data-act="pcat-all" aria-label="등록된 분류 모두 보기">▾</button></span></label>
        <div class="ac-slot"></div>
        <label class="mini"><span>메모</span><textarea autocorrect="off" id="pe-memo-${esc(p.id)}" rows="2" placeholder="메모 없음">${esc(p.memo || "")}</textarea></label>
        <div class="actions"><button type="button" class="btn small" data-act="save-p" data-id="${esc(p.id)}">이름·분류·메모 저장</button></div>
        ${others ? `<div class="merge">
          <label class="mini"><span>다른 상품과 합치기 (이 상품 기록이 고른 상품으로 옮겨가요)</span><select id="pm-${esc(p.id)}" data-merge="${esc(p.id)}"><option value="">합칠 상품 고르기</option>${others}</select></label>
          <button type="button" class="btn small" data-act="merge-sel" data-id="${esc(p.id)}">합치기</button>
        </div>` : ""}
        <p class="err" id="pe-err-${esc(p.id)}" hidden></p>
      </div>
    </div>`;
  }
  function renderItems() {
    const el = byId("itemList");
    S.confirm = null;
    if (S.dbState !== "ready") { el.innerHTML = stateHtml(); return; }
    let list = [];
    for (const p of S.products) { const s = S.stats.get(p.id); if (s) list.push({ p, s }); }
    if (!list.length) { el.innerHTML = emptyItemsHtml(); return; }
    const qRaw = byId("q").value.trim(), q = normName(qRaw);
    // category buttons: 전체 · each category with its product count · 분류 없음
    const cats = new Map();
    let none = 0;
    for (const { p } of list) {
      const c = (p.category || "").trim();
      if (!c) { none++; continue; }
      const e = cats.get(normName(c));
      if (e) e.n++; else cats.set(normName(c), { c, n: 1 });
    }
    const catList = [...cats.entries()].sort((a, b) => a[1].c.localeCompare(b[1].c, "ko"));
    if (S.cat && S.cat !== NO_CAT && !cats.has(S.cat)) S.cat = "";
    const chips = byId("catChips");
    chips.hidden = !cats.size;
    chips.innerHTML = [["", "전체", list.length], ...catList.map(([k, v]) => [k, v.c, v.n]), ...(none && cats.size ? [[NO_CAT, "분류 없음", none]] : [])]
      .map(([k, label, n]) => `<button type="button" class="cat-chip" data-act="cat" data-cat="${esc(k)}" aria-pressed="${S.cat === k}">${esc(label)} <span>${n}</span></button>`).join("");
    if (S.cat === NO_CAT) list = list.filter(({ p }) => !(p.category || "").trim());
    else if (S.cat) list = list.filter(({ p }) => normName(p.category) === S.cat);
    if (q) list = list.filter(({ p }) => normName((p.name || "") + (p.spec || "")).includes(q) || normName(p.category).includes(q) || normName(p.memo).includes(q) || (p.aliases || []).some(a => a.includes(q)));
    const sort = byId("sort").value, lastKey = x => x.s.last.date + x.s.last.time;
    const byRecent = (a, b) => lastKey(b).localeCompare(lastKey(a));
    list.sort(sort === "name" ? (a, b) => (a.p.name || "").localeCompare(b.p.name || "", "ko")
      : sort === "count" ? (a, b) => b.s.buys.length - a.s.buys.length || byRecent(a, b)
      : byRecent);
    if (!list.length) { el.innerHTML = `<div class="empty"><p>${qRaw ? `‘${esc(qRaw)}’와 맞는 상품이 없어요.` : "이 분류에 해당하는 상품이 없어요."}</p></div>`; return; }
    const row = ({ p, s }) => {
      const open = S.openP === p.id, m = s.min || s.last, l = s.last, up = l.unit - m.unit;
      const per = unitLabel(p.spec) === "100g당" ? `<span class="per">100g당</span>` : "";
      const sim = (S.similar.get(p.id) || []).length;
      return `<div class="pitem${open ? " open" : ""}">
        <button type="button" class="prow" data-act="toggle-p" data-id="${esc(p.id)}" aria-expanded="${open}">
          <span class="pname">${esc(p.name)}${p.spec ? `<small>${esc(p.spec)}</small>` : ""}${sim ? `<span class="bang-sm" title="비슷한 상품이 따로 있어요">!</span>` : ""}</span>
          <span class="pmin"><span class="lbl">최저</span> <em>${s.min ? won(m.unit) : "–"}</em>${per}</span>
          <span class="pmeta">${p.category ? `<span class="cat-tag">${esc(p.category)}</span>` : ""}<span>${fmtDate(m.date, true)} · ${esc(storeName(m))}</span><span>최근 ${won(l.unit)}${up > 0.5 ? ` <b class="bad">+${won(up)}</b>` : ""}</span><span>${s.buys.length}회 구매</span>${sim ? `<span class="bad">비슷한 상품 ${sim}개 확인</span>` : ""}</span>
          ${p.memo ? `<span class="memo-line">메모 · ${esc(p.memo)}</span>` : ""}
        </button>
        ${open ? productDetailHtml(p, s) : ""}
      </div>`;
    };
    if (sort === "cat") {
      // 분류별: one block per category, 분류 없음 last
      const groups = new Map();
      for (const x of list) {
        const c = (x.p.category || "").trim(), k = c ? normName(c) : NO_CAT;
        if (!groups.has(k)) groups.set(k, { c: c || "분류 없음", items: [] });
        groups.get(k).items.push(x);
      }
      const keys = [...groups.keys()].sort((a, b) => a === NO_CAT ? 1 : b === NO_CAT ? -1 : groups.get(a).c.localeCompare(groups.get(b).c, "ko"));
      el.innerHTML = keys.map(k => { const g = groups.get(k); return `<h3 class="group-head">${esc(g.c)} <span>${g.items.length}개</span></h3><div class="plist">${g.items.map(row).join("")}</div>`; }).join("");
    } else el.innerHTML = `<div class="plist">${list.map(row).join("")}</div>`;
  }
  const NO_CAT = "__none__";
  async function saveProduct(id, btn) {
    const p = S.pById.get(id);
    if (!p) return;
    const name = byId("pe-name-" + id).value.trim(), spec = byId("pe-spec-" + id).value.trim(), err = byId("pe-err-" + id);
    const category = byId("pe-cat-" + id).value.trim(), memo = byId("pe-memo-" + id).value.trim();
    if (!name) { err.textContent = "상품명을 넣어 주세요."; err.hidden = false; return; }
    const other = S.byKey.get(pkey(name, spec));
    if (other && other !== id) { err.textContent = "같은 이름과 규격의 상품이 이미 있어요. ‘다른 상품과 합치기’로 하나로 묶어 주세요."; err.hidden = false; return; }
    btn.disabled = true;
    try {
      await DB.write(["products"], o => o.products.put({ ...p, name, spec, category, memo, updatedAt: nowIso() }));
      await reload(); renderAll(); toast("상품 이름·분류·메모를 저장했어요.");
    } catch { btn.disabled = false; err.textContent = "바꾸지 못했어요. 다시 눌러 주세요."; err.hidden = false; }
  }
  // Moves every purchase of src onto dst and removes src.
  async function mergeProducts(srcId, dstId, btn) {
    const src = S.pById.get(srcId), dst = S.pById.get(dstId);
    if (!src || !dst || srcId === dstId) return;
    const key = `merge:${srcId}:${dstId}`;
    if (S.confirm !== key) { S.confirm = key; btn.textContent = `한 번 더 누르면 ‘${src.name}’ 기록이 이 상품으로 합쳐져요`; return; }
    S.confirm = null; btn.disabled = true;
    const now = nowIso();
    try {
      await DB.write(["receipts", "products"], o => {
        for (const r of S.receipts) {
          if (!(r.items || []).some(it => it.productId === srcId)) continue;
          o.receipts.put({ ...r, items: r.items.map(it => it.productId === srcId ? { ...it, productId: dstId } : it), updatedAt: now });
        }
        o.products.put({ ...dst, category: dst.category || src.category || "", memo: [dst.memo, src.memo].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join(" / "), aliases: uni(dst.aliases, src.aliases), barcodes: uni(dst.barcodes, src.barcodes), notSame: uni(dst.notSame, src.notSame).filter(x => x !== srcId && x !== dstId), updatedAt: now });
        o.products.delete(srcId);
      });
      S.openP = dstId;
      await reload(); renderAll();
      toast(`‘${dst.name}’에 합쳤어요.`);
    } catch { btn.disabled = false; toast("합치지 못했어요. 다시 눌러 주세요."); }
  }
  async function markNotSame(aId, bId) {
    const a = S.pById.get(aId), b = S.pById.get(bId);
    if (!a || !b) return;
    const now = nowIso();
    await DB.write(["products"], o => {
      o.products.put({ ...a, notSame: uni(a.notSame, [bId]), updatedAt: now });
      o.products.put({ ...b, notSame: uni(b.notSame, [aId]), updatedAt: now });
    });
    await reload(); renderAll();
    toast("다른 상품으로 표시했어요.");
  }

  /* ---------- receipts tab ---------- */
  async function photoUrl(id) {
    if (S.photoUrls.has(id)) return S.photoUrls.get(id);
    const rec = await DB.get("photos", id);
    if (!rec || !rec.blob) return null;
    const u = URL.createObjectURL(rec.blob);
    S.photoUrls.set(id, u);
    return u;
  }
  function hydratePhotos(root) {
    if (S.dbState !== "ready") return;
    root.querySelectorAll("img[data-photo]:not([src])").forEach(img => {
      img.onerror = () => { img.classList.add("missing"); img.alt = "사진 없음"; };
      photoUrl(img.dataset.photo).then(u => { if (u) img.src = u; else { img.classList.add("missing"); img.alt = "사진 없음"; } }).catch(() => img.classList.add("missing"));
    });
  }
  function receiptDetailHtml(r) {
    const lines = (r.items || []).map(it => {
      const p = S.pById.get(it.productId);
      const nm = p ? (p.name || "") + (p.spec ? " " + p.spec : "") : (it.name || "") + (it.spec ? " " + it.spec : "");
      return `<div class="rline"><span class="rl-name">${esc(nm)}${it.raw ? `<small>${esc(it.raw)}</small>` : ""}</span><span class="rl-q">×${esc(fmtQty(it.qty))}</span><span class="rl-p">${won(it.paid)}${it.discount ? `<small>할인 ${won(it.discount)}</small>` : ""}</span></div>`;
    }).join("");
    const imgs = r.photoIds || [];
    return `<div class="pdetail">
      <div class="ritems">${lines}
        ${r.receiptDiscount ? `<div class="rline"><span class="rl-name">영수증 전체 할인</span><span></span><span class="rl-p">−${won(r.receiptDiscount)}</span></div>` : ""}
      </div>
      ${imgs.length ? `<div class="thumbs">${imgs.map(id => `<button type="button" class="thumb" data-act="zoom" data-photo-id="${esc(id)}" aria-label="사진 크게 보기"><img data-photo="${esc(id)}" alt="영수증 사진"></button>`).join("")}</div><div class="zoom" hidden></div>` : ""}
      <div class="actions"><button type="button" class="btn small" data-act="edit-r" data-id="${esc(r.id)}">고치기</button><button type="button" class="btn small danger" data-act="del-r" data-id="${esc(r.id)}">삭제</button></div>
    </div>`;
  }
  function renderReceipts() {
    const el = byId("rcList");
    S.confirm = null;
    byId("rcCount").textContent = S.dbState === "ready" && S.receipts.length ? `영수증 ${S.receipts.length.toLocaleString("ko-KR")}장` : "";
    if (S.dbState !== "ready") { el.innerHTML = stateHtml(); return; }
    if (!S.receipts.length) {
      el.innerHTML = `<div class="empty"><h2>아직 저장한 영수증이 없어요</h2><p class="hint">영수증을 찍거나 직접 입력해 저장하면 날짜순으로 여기에 모여요. 찍은 사진도 같이 남아서 나중에 다시 확인하고 고칠 수 있어요.</p><div><button type="button" class="btn primary" data-act="tab" data-tab="scan">첫 영수증 넣기</button></div></div>`;
      return;
    }
    el.innerHTML = `<div class="plist">${S.receipts.map(r => {
      const open = S.openR === r.id, n = (r.items || []).length, ni = (r.photoIds || []).length;
      const total = r.total ?? (r.items || []).reduce((a, it) => a + (it.paid || 0), 0) - (r.receiptDiscount || 0);
      return `<div class="pitem${open ? " open" : ""}">
        <button type="button" class="prow" data-act="toggle-r" data-id="${esc(r.id)}" aria-expanded="${open}">
          <span class="pname">${esc(storeName(r))}</span>
          <span class="rtotal">${won(total)}</span>
          <span class="pmeta"><span>${fmtDate(r.date, true)}${r.time ? " " + esc(r.time) : ""}</span><span>품목 ${n}개</span>${ni ? `<span>사진 ${ni}장</span>` : ""}</span>
        </button>
        ${open ? receiptDetailHtml(r) : ""}
      </div>`;
    }).join("")}</div>`;
    hydratePhotos(el);
  }
  function editReceipt(id) {
    const r = S.receipts.find(x => x.id === id);
    if (!r) return;
    const items = (r.items || []).map(it => {
      const p = S.pById.get(it.productId);
      return {
        ...blankItem(), raw: it.raw || "", name: p ? (p.name || "") : (it.name || ""), spec: p ? (p.spec || "") : (it.spec || ""),
        ocrName: it.name || "", ocrSpec: it.spec || "", qty: it.qty || 1, amount: it.amount || 0, discount: it.discount || 0,
        barcode: it.barcode || "", productId: p ? p.id : null, how: p ? "same" : "", category: p ? (p.category || "") : "", memo: p ? (p.memo || "") : "",
      };
    });
    const manual = r.manual ?? (!(r.photoIds || []).length && !items.some(it => it.raw));   // receipts saved before this was kept: worked out
    openDraft({
      manual, totalAuto: manual && (r.total == null || (r.totalAuto ?? r.total === itemsTotal({ items, receiptDiscount: r.receiptDiscount }))), example: false,
      store: r.store || "", branch: r.branch || "", date: validDate(r.date) || today(), dateMissing: false, time: r.time || "",
      total: r.total ?? null, receiptDiscount: r.receiptDiscount || 0, items: items.length ? items : [blankItem()],
      photoIds: [...(r.photoIds || [])], editingId: r.id, createdAt: r.createdAt || null, rawText: "", note: "",
    });
  }
  async function deleteReceipt(id, btn) {
    const key = "del:" + id;
    if (S.confirm !== key) { S.confirm = key; btn.textContent = "한 번 더 누르면 삭제돼요"; return; }
    S.confirm = null; btn.disabled = true;
    const r = S.receipts.find(x => x.id === id);
    try {
      await DB.write(["receipts", "photos"], o => {
        o.receipts.delete(id);
        for (const ph of (r && r.photoIds) || []) o.photos.delete(ph);
      });
      for (const ph of (r && r.photoIds) || []) { const u = S.photoUrls.get(ph); if (u) { URL.revokeObjectURL(u); S.photoUrls.delete(ph); } }
      S.openR = null;
      await reload(); renderAll();
      toast("영수증을 삭제했어요.");
    } catch { btn.disabled = false; btn.textContent = "삭제"; toast("삭제하지 못했어요. 다시 눌러 주세요."); }
  }

  /* ---------- backup tab ---------- */
  function downloadBlob(blob, name) {
    const url = URL.createObjectURL(blob), a = document.createElement("a");
    a.href = url; a.download = name; a.rel = "noopener";
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
  const blobToB64 = blob => new Promise((res, rej) => {
    const fr = new FileReader();
    fr.onload = () => res(String(fr.result).split(",")[1] || "");
    fr.onerror = () => rej(fr.error);
    fr.readAsDataURL(blob);
  });
  function b64ToBlob(b64, type) {
    const bin = atob(b64), arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type });
  }
  function canShareJson() {
    try { return !!(navigator.canShare && navigator.canShare({ files: [new File(["{}"], "backup.json", { type: "application/json" })] })); }
    catch { return false; }
  }
  async function renderBackup() {
    const last = LS.get("lastBackup", null);
    if (last) {
      const d = daysSince(last);
      byId("bkLast").textContent = `마지막 백업: ${fmtDate(localDay(new Date(last)), true)} (${d === 0 ? "오늘" : d + "일 전"})`;
    } else byId("bkLast").textContent = "아직 백업한 적이 없어요.";
    byId("bkShareBtn").hidden = !canShareJson();
    renderInstall();
    if (S.dbState !== "ready") { byId("storageInfo").innerHTML = ""; return; }
    try {
      const ph = await DB.all("photos");
      const bytes = ph.reduce((a, p) => a + ((p.blob && p.blob.size) || 0), 0);
      byId("bkPhotoSize").textContent = ph.length ? `사진 ${ph.length}장이라 파일이 약 ${mb(bytes * 1.37)} 커져요` : "저장된 사진이 없어요";
    } catch {}
    renderStorage();
  }
  async function makeBackup(withPhotos) {
    const [receipts, products] = await Promise.all([DB.all("receipts"), DB.all("products")]);
    const photos = [];
    if (withPhotos) {
      for (const p of await DB.all("photos")) {
        if (p.blob) photos.push({ id: p.id, type: p.type || "image/jpeg", createdAt: p.createdAt || "", data: await blobToB64(p.blob) });
      }
    }
    return new Blob([JSON.stringify({ app: "receipt-ledger", version: 1, exportedAt: nowIso(), receipts, products, photos })], { type: "application/json" });
  }
  function markBackup() { LS.set("lastBackup", nowIso()); renderReminder(); }
  async function doBackup(mode, btn) {
    if (S.dbState !== "ready") return;
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = "만드는 중…";
    try {
      const blob = await makeBackup(byId("bkPhotos").checked);
      const name = `영수증장부_백업_${today().replace(/-/g, "")}.json`;
      if (mode === "share") {
        const file = new File([blob], name, { type: "application/json" });
        try { await navigator.share({ files: [file], title: "영수증 최저가 장부 백업" }); markBackup(); toast("백업 파일을 보냈어요."); }
        catch (e) { if (!e || e.name !== "AbortError") toast("공유하지 못했어요. ‘백업 파일 저장’을 써 주세요."); }
      } else {
        downloadBlob(blob, name); markBackup();
        toast("백업 파일을 저장했어요. 다운로드 폴더를 확인해 주세요.");
      }
    } catch { toast("백업 파일을 만들지 못했어요."); }
    finally { btn.disabled = false; btn.textContent = label; renderBackup(); }
  }
  // Merges a backup into what is here: nothing is deleted; the newer copy of a receipt wins;
  // a product that already exists under the same name and size is joined instead of duplicated.
  async function importBackup(file) {
    const out = byId("bkResult");
    out.hidden = false; out.className = "hint"; out.textContent = "불러오는 중…";
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { out.className = "err"; out.textContent = "파일을 읽을 수 없어요. 이 앱에서 만든 백업 파일(.json)인지 확인해 주세요."; return; }
    if (!data || data.app !== "receipt-ledger" || !Array.isArray(data.receipts) || !Array.isArray(data.products)) {
      out.className = "err"; out.textContent = "이 앱에서 만든 백업 파일이 아니에요."; return;
    }
    try {
      const exR = new Map(S.receipts.map(r => [r.id, r])), exP = new Map(S.products.map(p => [p.id, p]));
      const keyNow = new Map(S.byKey), remap = new Map(), putP = new Map();
      let addP = 0;
      for (const p of data.products) {
        if (!p || typeof p.id !== "string" || typeof p.name !== "string") continue;
        const ex = putP.get(p.id) || exP.get(p.id);
        if (ex) {
          const newer = stamp(p) > stamp(ex) ? { ...p, category: p.category || ex.category || "", memo: p.memo || ex.memo || "" } : ex;
          putP.set(p.id, { ...newer, aliases: uni(ex.aliases, p.aliases), barcodes: uni(ex.barcodes, p.barcodes), notSame: uni(ex.notSame, p.notSame) });
          continue;
        }
        const same = keyNow.get(pkey(p.name, p.spec));
        if (same && same !== p.id) {
          remap.set(p.id, same);
          const base = putP.get(same) || exP.get(same);
          putP.set(same, { ...base, category: base.category || p.category || "", memo: base.memo || p.memo || "", aliases: uni(base.aliases, p.aliases), barcodes: uni(base.barcodes, p.barcodes) });
          continue;
        }
        putP.set(p.id, { aliases: [], barcodes: [], notSame: [], ...p });
        keyNow.set(pkey(p.name, p.spec), p.id);
        addP++;
      }
      let addR = 0, updR = 0, keepR = 0;
      const putR = [];
      for (const r0 of data.receipts) {
        if (!r0 || typeof r0.id !== "string" || !Array.isArray(r0.items)) continue;
        const r = { ...r0, items: r0.items.map(it => remap.has(it.productId) ? { ...it, productId: remap.get(it.productId) } : it) };
        const ex = exR.get(r.id);
        if (!ex) { putR.push(r); addR++; }
        else if (stamp(r) > stamp(ex)) { putR.push(r); updR++; }
        else keepR++;
      }
      const have = new Set(await DB.keys("photos")), putPh = [];
      for (const ph of Array.isArray(data.photos) ? data.photos : []) {
        if (!ph || typeof ph.id !== "string" || typeof ph.data !== "string" || have.has(ph.id)) continue;
        try { putPh.push({ id: ph.id, blob: b64ToBlob(ph.data, ph.type || "image/jpeg"), type: ph.type || "image/jpeg", createdAt: ph.createdAt || "" }); } catch {}
      }
      await DB.write(["receipts", "products", "photos"], o => {
        for (const p of putP.values()) o.products.put(p);
        for (const r of putR) o.receipts.put(r);
        for (const ph of putPh) o.photos.put(ph);
      });
      await reload(); renderAll();
      out.className = "hint";
      out.textContent = `불러왔어요. 영수증 ${addR}장을 새로 넣었어요${updR ? `, ${updR}장은 백업 쪽이 더 최근이라 바꿨어요` : ""}${keepR ? `, ${keepR}장은 이미 있어서 그대로 뒀어요` : ""}. 새 상품 ${addP}개${putPh.length ? `, 사진 ${putPh.length}장` : ""}.`;
    } catch {
      out.className = "err"; out.textContent = "불러오지 못했어요. 폰 저장 공간이 충분한지 확인해 주세요.";
    }
  }
  function exportCsv() {
    if (S.dbState !== "ready") return;
    if (!S.receipts.length) { toast("내보낼 영수증이 아직 없어요."); return; }
    const cell = v => { const s = v == null ? "" : String(v); return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const rows = [["날짜", "시각", "상호", "지점", "영수증 품목명", "상품명", "규격", "분류", "수량", "금액", "할인", "실결제", "개당 가격", "메모"]];
    const list = [...S.receipts].sort((a, b) => ((a.date || "") + (a.time || "")).localeCompare((b.date || "") + (b.time || "")));
    for (const r of list) for (const it of r.items || []) {
      const p = S.pById.get(it.productId);
      rows.push([r.date, r.time, r.store, r.branch, it.raw, p ? p.name : it.name, p ? p.spec : it.spec, p ? (p.category || "") : "", fmtQty(it.qty), it.amount, it.discount, it.paid, Math.round(unitOf(it)), p ? (p.memo || "") : ""]);
    }
    downloadBlob(new Blob(["﻿" + rows.map(r => r.map(cell).join(",")).join("\r\n")], { type: "text/csv" }), `영수증품목_${today().replace(/-/g, "")}.csv`);
    toast("CSV 파일을 저장했어요.");
  }
  function renderInstall() {
    const standalone = (window.matchMedia && matchMedia("(display-mode: standalone)").matches) || navigator.standalone === true;
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    byId("installBtn").hidden = !S.installEvt || standalone;
    byId("installHint").textContent = standalone
      ? "지금 홈 화면 앱으로 쓰고 있어요."
      : ios
      ? "Safari 아래쪽 공유 버튼을 누른 뒤 ‘홈 화면에 추가’를 고르세요. 아이폰에서는 홈 화면 앱과 Safari가 기록을 따로 보관하고, 홈 화면에 추가하지 않으면 오래 안 쓸 때 기록이 지워질 수 있어요. 처음부터 홈 화면 앱으로 쓰는 게 안전해요."
      : S.installEvt
      ? "버튼을 누르면 홈 화면에 앱 아이콘이 생기고, 주소창 없이 앱처럼 열려요."
      : "브라우저 메뉴(⋮)에서 ‘홈 화면에 추가’나 ‘앱 설치’를 고르세요. 앱 아이콘이 생기고 앱처럼 열려요.";
  }
  async function renderStorage() {
    const el = byId("storageInfo"), btn = byId("persistBtn");
    const rows = [["영수증", `${S.receipts.length.toLocaleString("ko-KR")}장`], ["상품", `${[...S.stats.keys()].filter(id => S.pById.has(id)).length.toLocaleString("ko-KR")}개`]];
    let persisted = null;
    try { if (navigator.storage && navigator.storage.estimate) { const e = await navigator.storage.estimate(); rows.push(["사용 중", `${mb(e.usage || 0)} (글자 인식 모델 포함)`]); } } catch {}
    try { if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted(); } catch {}
    if (persisted != null) rows.push(["보관", persisted ? "계속 보관 (공간이 부족해도 브라우저가 지우지 않아요)" : "보통 (공간이 부족하면 브라우저가 지울 수 있어요)"]);
    el.innerHTML = rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("");
    btn.hidden = persisted !== false || !(navigator.storage && navigator.storage.persist);
  }
  window.addEventListener("beforeinstallprompt", e => { e.preventDefault(); S.installEvt = e; if (S.tab === "backup") renderInstall(); });
  window.addEventListener("appinstalled", () => { S.installEvt = null; toast("홈 화면에 설치했어요."); renderInstall(); });

  /* ---------- events ---------- */
  document.addEventListener("click", e => {
    const t = e.target.closest("[data-act]");
    if (!t || t.disabled) return;
    const act = t.dataset.act, id = t.dataset.id, i = +t.dataset.i, d = S.draft;
    if (S.saving && act !== "tab") return;   // the receipt being saved must stay as it is until that ends
    if (["demo", "manual", "paste-parse", "paste-clip", "edit-r"].includes(act) && busyReading()) return;
    const card = t.closest(".it"), it = card && d ? d.items[+card.dataset.i] : null;
    switch (act) {
      case "tab": setTab(t.dataset.tab); break;
      case "pg-left": if (i > 0) { [S.pages[i - 1], S.pages[i]] = [S.pages[i], S.pages[i - 1]]; renderPages(); } break;
      case "pg-right": if (i < S.pages.length - 1) { [S.pages[i + 1], S.pages[i]] = [S.pages[i], S.pages[i + 1]]; renderPages(); } break;
      case "pg-rot": if (S.pages[i]) { S.pages[i].rot = (S.pages[i].rot + 90) % 360; renderPages(); } break;
      case "pg-del": if (S.pages[i]) { URL.revokeObjectURL(S.pages[i].url); S.pages.splice(i, 1); renderPages(); } break;
      case "read":
        if (S.pages.length > 1 && !byId("oneReceiptChk").checked) startBatch();
        else readReceipt();
        break;
      case "batch-retry": { const j = S.batch && S.batch.jobs[S.batch.cur]; if (j) { j.state = "wait"; pumpBatch(); showBatchCurrent(); } break; }
      case "batch-skip": nextInBatch(); break;
      case "batch-next": nextInBatch(); break;
      case "batch-end":
        // from the "saved" card the receipt on screen is already done, so it is not kept
        if (S.batch && !byId("saved").hidden) S.batch.cur++;
        if (S.draft) { S.draft = null; renderReview(); }
        byId("saved").hidden = true; byId("scan-pick").hidden = false;
        endBatch(false);
        break;
      case "stop": stopReading(); break;
      case "demo": openDraft(exampleDraft()); break;
      case "paste-parse": {
        const tx = byId("pasteText").value;
        if (!tx.trim()) { const er = byId("pasteErr"); er.textContent = "붙여 넣은 글자가 없어요. 갤러리 텍스트 추출에서 전체 선택 → 복사한 뒤 칸에 붙여 넣어 주세요."; er.hidden = false; break; }
        parseText(tx);
        break;
      }
      case "paste-clip":
        navigator.clipboard.readText().then(tx => {
          byId("pasteText").value = tx;
          if (tx.trim()) parseText(tx);
          else { const er = byId("pasteErr"); er.textContent = "복사된 글자가 없어요. 갤러리 텍스트 추출에서 전체 선택 → 복사를 먼저 해 주세요."; er.hidden = false; }
        }).catch(() => {
          const er = byId("pasteErr");
          er.textContent = "브라우저가 복사한 글자를 읽지 못하게 막았어요. 칸을 길게 눌러 붙여넣기를 해 주세요.";
          er.hidden = false;
        });
        break;
      case "manual": {
        if (S.dbState !== "ready") break;
        openDraft(manualDraft());
        const s = review.querySelector('[data-f="store"]');
        if (s) s.focus();
        break;
      }
      case "del-item": if (d && card) { d.items.splice(+card.dataset.i, 1); if (!d.items.length) d.items.push(blankItem()); renderReview(); } break;
      case "add-item": {
        if (!d) break;
        d.items.push(blankItem()); renderReview();
        const cards = review.querySelectorAll(".it"), last = cards[cards.length - 1];
        if (last) last.querySelector('[data-f="name"]').focus();
        break;
      }
      case "cat-all": if (card && it) {
        const slot = card.querySelector('[data-k="acCat"]');
        if (slot.dataset.all === "1" && slot.innerHTML) { slot.innerHTML = ""; slot.dataset.all = "0"; break; }
        if (!allCategories().length) { toast("아직 등록된 분류가 없어요. 칸에 새로 써 넣으세요."); break; }
        showCatAc(card, it, true);
      } break;
      case "pcat-all": {
        const pe = t.closest(".pedit"), inp = pe && pe.querySelector('input[id^="pe-cat-"]');
        if (!inp) break;
        const slot = pcatSlot(inp);
        if (slot.dataset.all === "1" && slot.innerHTML) { slot.innerHTML = ""; slot.dataset.all = "0"; break; }
        if (!allCategories().length) { toast("아직 등록된 분류가 없어요. 칸에 새로 써 넣으세요."); break; }
        showPcatAc(inp, true);
        break;
      }
      case "ac-pick": {
        const kind = t.dataset.kind, val = t.dataset.val;
        if (kind === "pcat") {
          const pe = t.closest(".pedit"), inp = pe && pe.querySelector('input[id^="pe-cat-"]');
          if (inp) { inp.value = val; pcatSlot(inp).innerHTML = ""; }
          break;
        }
        if (!d) break;
        if (kind === "product" && card && it) {
          const p = S.pById.get(val);
          if (!p) break;
          linkProduct(card, it, p);
          const next = card.querySelector('[data-f="amount"]');
          if (next) next.focus();
        } else if (kind === "category" && card && it) {
          it.category = val; setCategoryField(card, it);
          card.querySelector('[data-k="acCat"]').innerHTML = "";
          const next = card.querySelector('[data-f="qty"]');
          if (next) next.focus();
        } else if (kind === "store" || kind === "branch") {
          d[kind] = val;
          const inp = review.querySelector(`[data-f="${kind}"]`);
          if (inp) inp.value = val;
          byId("acHead").innerHTML = "";
          updateDup();
          const next = review.querySelector(kind === "store" ? '[data-f="branch"]' : '.it [data-f="name"]');
          if (next) next.focus();
        }
        break;
      }
      case "use-product": if (card && it) { const p = S.pById.get(id); if (p) linkProduct(card, it, p); } break;
      case "not-same": if (card && it) { it.dismissed = true; it.notSameIds = [...(it.lastSug || [])]; updateItemDerived(card, it); } break;
      case "unlink": if (card && it) {
        it.productId = null; it.how = ""; it.dismissed = true; it.notSameIds = [];
        it.name = it.ocrName || it.raw; it.spec = it.ocrSpec || "";
        card.querySelector('[data-f="name"]').value = it.name; card.querySelector('[data-f="spec"]').value = it.spec;
        updateItemDerived(card, it);
      } break;
      case "save": saveDraft(t); break;
      case "cancel":
        if (S.batch && S.draft && S.draft.batchLabel) { S.draft = null; renderReview(); nextInBatch(); }
        else closeDraft();
        break;
      case "next": byId("saved").hidden = true; byId("scan-pick").hidden = false; break;
      case "goto-items": byId("saved").hidden = true; byId("scan-pick").hidden = false; setTab("items"); break;
      case "toggle-p": S.openP = S.openP === id ? null : id; renderItems(); break;
      case "cat": S.cat = S.cat === t.dataset.cat ? "" : t.dataset.cat; LS.set("cat", S.cat); S.openP = null; renderItems(); break;
      case "save-p": saveProduct(id, t); break;
      case "merge": mergeProducts(t.dataset.src, t.dataset.dst, t); break;
      case "merge-sel": {
        const dst = byId("pm-" + id) && byId("pm-" + id).value, err = byId("pe-err-" + id);
        if (!dst) { err.textContent = "합칠 상품을 골라 주세요."; err.hidden = false; break; }
        err.hidden = true;
        mergeProducts(id, dst, t);
        break;
      }
      case "not-same-p": markNotSame(t.dataset.a, t.dataset.b); break;
      case "toggle-r": S.openR = S.openR === id ? null : id; renderReceipts(); break;
      case "edit-r": editReceipt(id); break;
      case "del-r": deleteReceipt(id, t); break;
      case "zoom": {
        const z = t.closest(".pdetail").querySelector(".zoom"), pid = t.dataset.photoId;
        if (!z.hidden && z.dataset.pid === pid) { z.hidden = true; break; }
        z.dataset.pid = pid; z.innerHTML = `<img data-photo="${esc(pid)}" alt="영수증 사진 크게 보기">`; z.hidden = false;
        hydratePhotos(z);
        break;
      }
      case "bk-save": doBackup("download", t); break;
      case "bk-share": doBackup("share", t); break;
      case "csv": exportCsv(); break;
      case "install": if (S.installEvt) { S.installEvt.prompt(); S.installEvt.userChoice.finally(() => { S.installEvt = null; renderInstall(); }); } break;
      case "persist":
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist().then(ok => {
          toast(ok ? "계속 보관하도록 설정했어요." : "브라우저가 허락하지 않았어요. 홈 화면에 추가하면 허락되는 경우가 많아요.");
          renderStorage();
        });
        break;
    }
  });
  document.addEventListener("change", e => {
    const t = e.target;
    if (t.id === "camIn" || t.id === "fileIn") { const fs = [...t.files]; t.value = ""; if (fs.length) addFiles(fs); }
    else if (t.id === "bkFile") { const f = t.files[0]; t.value = ""; if (f) importBackup(f); }
    else if (t.id === "oneReceiptChk") updateReadBtn();
    else if (t.id === "sort") { LS.set("sort", t.value); renderItems(); }
    else if (t.dataset && t.dataset.merge) {
      S.confirm = null;
      const b = t.closest(".merge").querySelector('[data-act="merge-sel"]');
      if (b) b.textContent = "합치기";
    }
  });
  byId("q").addEventListener("input", () => { S.openP = null; renderItems(); });
  const pick = byId("pickCard");
  pick.addEventListener("dragover", e => { e.preventDefault(); pick.classList.add("drop"); });
  pick.addEventListener("dragleave", () => pick.classList.remove("drop"));
  pick.addEventListener("drop", e => {
    e.preventDefault(); pick.classList.remove("drop");
    const fs = [...((e.dataTransfer && e.dataTransfer.files) || [])].filter(f => f.type.startsWith("image/"));
    if (fs.length) addFiles(fs);
  });
  document.addEventListener("paste", e => {
    if (S.tab !== "scan" || S.draft) return;
    const fs = [...((e.clipboardData && e.clipboardData.files) || [])].filter(f => f.type.startsWith("image/"));
    if (fs.length) { e.preventDefault(); addFiles(fs); }
  });

  init();
})();
