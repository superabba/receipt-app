/*
 * 영수증 해석 규칙: 글자 인식 결과(줄 목록)를 상호·날짜·품목·가격으로 바꾼다.
 * 브라우저(window.ReceiptParse)와 Node 테스트(module.exports)에서 같이 쓴다.
 */
(function (root) {
  "use strict";

  const pad = n => String(n).padStart(2, "0");

  /* ---------- 상품 이름·규격 비교용 키 ---------- */
  // 이름은 띄어쓰기·기호를 무시하고, 규격은 1000ml와 1L처럼 같은 양을 같은 값으로 본다.
  const normName = s => String(s || "").toLowerCase().replace(/[\s()[\]{}·•.,:;'"`~!@#$%^&*_+=|\\/<>?-]+/g, "");
  function normSpec(s) {
    let t = String(s || "").toLowerCase().replace(/\s+/g, "")
      .replace(/㎖/g, "ml").replace(/ℓ|리터/g, "l").replace(/킬로그램|킬로|㎏/g, "kg").replace(/그램/g, "g");
    const m = t.match(/^(\d+(?:\.\d+)?)(ml|g)$/);
    if (m) {
      const n = parseFloat(m[1]);
      if (n >= 1000) t = String(+(n / 1000).toFixed(3)) + (m[2] === "ml" ? "l" : "kg");
    }
    return t;
  }
  const pkey = (name, spec) => normName(name) + "|" + normSpec(spec);

  // 두 글자씩 겹쳐 비교하는 유사도(0~1). 글자 몇 개가 잘못 읽혀도 비슷한 이름을 찾는다.
  function dice(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const m = new Map();
    for (let i = 0; i < a.length - 1; i++) { const g = a.slice(i, i + 2); m.set(g, (m.get(g) || 0) + 1); }
    let hit = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const g = b.slice(i, i + 2), c = m.get(g);
      if (c) { hit++; m.set(g, c - 1); }
    }
    return (2 * hit) / (a.length - 1 + b.length - 1);
  }

  // 이름 속 두 글자 이상 단어(규격 숫자는 뗀다): "서울우유 흰우유 1L" -> ["서울우유", "흰우유"]
  const words = s => String(s || "").toLowerCase().split(/[\s()[\]{}·•.,:;'"`~!@#$%^&*_+=|\\/<>?-]+/)
    .map(w => w.replace(/\d+(?:\.\d+)?(kg|ml|l|g|개입|입|개|구|매|봉|팩|캔|병)?$/i, "")).filter(w => w.length >= 2);

  // 상품 하나(item: raw·name·spec)가 기존 상품 p와 얼마나 비슷한지 0~1
  function similarity(item, p) {
    const raw = normName(item.raw), nm = normName(item.name), pn = normName(p.name);
    if (!pn) return 0;
    let s = Math.max(dice(nm, pn), dice(raw, pn + normSpec(p.spec)), dice(raw, pn));
    for (const a of p.aliases || []) { const v = dice(raw, a); if (v > s) s = v; }
    // 같은 단어가 들어 있거나 한쪽 이름이 다른 쪽을 품고 있으면 비슷한 상품으로 본다.
    const mine = nm + "|" + raw;
    const shared = words(p.name).filter(w => mine.includes(normName(w))).length;
    if (shared) s = Math.max(s, Math.min(0.9, 0.5 + 0.1 * shared));
    if (nm.length >= 2 && (nm.includes(pn) || pn.includes(nm))) s = Math.max(s, 0.7);
    return s;
  }
  function suggestProducts(item, products, limit) {
    const sp = normSpec(item.spec), out = [];
    for (const p of products) {
      let s = similarity(item, p);
      if (sp && p.spec && normSpec(p.spec) !== sp) s *= 0.85;
      if (s >= 0.45) out.push({ p, score: s });
    }
    return out.sort((x, y) => y.score - x.score).slice(0, limit || 3);
  }

  /* ---------- 숫자 ---------- */
  // 숫자 사이에 섞인 O·l·S 같은 글자는 글자 인식이 숫자를 잘못 읽은 경우가 많다.
  function fixNumToken(t) {
    if (!/\d/.test(t) || !/^[\dOoDQlI|!SsBZz,.\-−–()원₩\\]+$/.test(t)) return t;
    return t.replace(/[OoDQ]/g, "0").replace(/[lI|!]/g, "1").replace(/[Ss]/g, "5").replace(/B/g, "8")
      .replace(/[Zz]/g, "2").replace(/[−–]/g, "-").replace(/[원₩\\]/g, "");
  }
  const isNumTok = t => /^-?\(?\d[\d,.]*\)?$/.test(fixNumToken(t));
  function parseMoney(t) {
    const s0 = fixNumToken(t), neg = /^-/.test(s0) || /^\(.*\)$/.test(s0);
    const s = s0.replace(/[^\d]/g, "");
    if (!s) return null;
    const v = parseInt(s, 10);
    return isFinite(v) ? (neg ? -v : v) : null;
  }
  function parseQty(t) {
    const s = fixNumToken(t).replace(/[^\d.,]/g, "");
    if (!s) return null;
    let v;
    if (s.includes(",")) v = parseInt(s.replace(/[,.]/g, ""), 10);
    else if (/^\d*\.\d+$/.test(s)) v = parseFloat(s);
    else v = parseInt(s.replace(/\./g, ""), 10);
    return isFinite(v) ? v : null;
  }
  const lastMoney = line => {
    const toks = line.split(/\s+/).filter(Boolean);
    for (let i = toks.length - 1; i >= 0; i--) if (isNumTok(toks[i])) { const v = parseMoney(toks[i]); if (v != null && Math.abs(v) >= 10) return v; }
    return null;
  };

  /* ---------- 줄 종류 ---------- */
  // 띄어쓰기를 지운 줄(c)에 대고 검사한다. "합 계"처럼 벌어져 읽혀도 걸린다.
  const RE = {
    sep: /^[-=_*~.·•]{3,}$/,
    headerWord: /상품명|품명|품목|단가|수량|금액/g,
    totalStrong: /받을금액|결제금액|결제대상|청구금액|승인금액|총결제|카드결제|결제합계|신용카드/,
    totalWeak: /합계|총액|총금액|판매금액|구매금액|총구매/,
    tax: /과세|면세|부가세|물품가액|공급가/,
    discount: /할인|에누리|DC|쿠폰|행사|증정|제휴/i,
    receiptDiscount: /포인트사용|상품권|쿠폰할인|결제할인|즉시할인|청구할인/,
    notReceiptDiscount: /합계|총|적립|잔액|가능|예정/,
    exclude: /사업자|대표|전화|TEL|주소|계산원|포스번호|POS|영수증|교환|환불|감사|회원|가맹|매출|일시|단말|승인|카드|할부|거스름|받은|현금|포인트|적립|잔액|봉사료|면세|과세|부가|공급|합계|총액/i,
    headerInfo: /사업자|대표|전화|TEL|주소|일시|POS|포스/i,
  };
  const DATE_RE = /(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/;
  const DATE2_RE = /(?:^|[^\d])(\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?!\d)/;
  const TIME_RE = /(?:^|[^\d])([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?!\d)/;

  function findDate(text) {
    let y, mo, d;
    let m = text.match(DATE_RE);
    if (m) { y = +m[1]; mo = +m[2]; d = +m[3]; }
    else { m = text.match(DATE2_RE); if (m) { y = 2000 + +m[1]; mo = +m[2]; d = +m[3]; } }
    if (!m || mo < 1 || mo > 12 || d < 1 || d > 31) return "";
    return `${y}-${pad(mo)}-${pad(d)}`;
  }
  function findTime(text) {
    const m = text.match(TIME_RE);
    return m ? `${pad(+m[1])}:${m[2]}` : "";
  }

  /* ---------- 상호 ---------- */
  const CHAINS = ["이마트트레이더스", "트레이더스", "이마트에브리데이", "이마트24", "emart24", "이마트", "홈플러스익스프레스", "홈플러스",
    "롯데마트", "롯데슈퍼", "코스트코", "하나로마트", "GS더프레시", "GS25", "세븐일레븐", "미니스톱", "노브랜드", "다이소",
    "킴스클럽", "메가마트", "탑마트", "식자재마트", "올리브영", "하이마트", "CU"];
  function findBranch(lines, chain) {
    for (const l of lines) {
      const m = l.replace(/\s+/g, " ").match(/([가-힣A-Za-z0-9]{1,14}점)(?![가-힣])/);
      if (!m || /가맹점|판매점|본점|매점/.test(m[1])) continue;
      let b = m[1];
      if (chain && b.toLowerCase().startsWith(chain.toLowerCase())) b = b.slice(chain.length);
      if (b.length >= 2) return b;
    }
    return "";
  }
  function findStore(lines) {
    const top = lines.slice(0, Math.min(10, lines.length));
    for (const l of top) {
      const c = l.replace(/\s+/g, "").toLowerCase();
      for (const ch of CHAINS) {
        if (c.includes(ch.toLowerCase())) return { store: ch === "emart24" ? "이마트24" : ch, branch: findBranch([l, ...top], ch) };
      }
    }
    for (const l of top) {
      const c = l.replace(/\s+/g, "");
      const digits = c.replace(/\D/g, "").length;
      if (/[가-힣]{2,}/.test(c) && !RE.exclude.test(c) && !DATE_RE.test(l) && digits < c.length / 3) {
        const s = l.replace(/\(주\)|㈜|주식회사/g, "").replace(/\s+/g, " ").trim();
        const m = s.match(/^(.*?)\s*([가-힣A-Za-z0-9]+점)$/);
        if (m && m[1]) return { store: m[1].trim(), branch: m[2] };
        return { store: s, branch: "" };
      }
    }
    return { store: "", branch: "" };
  }

  /* ---------- 상품 줄 ---------- */
  const SPEC_RE = /(\d+(?:\.\d+)?)\s*(kg|ml|l|g|개입|입|개|구|매|봉|팩|캔|병|롤|장|ea|p)(?![a-z가-힣])(?:\s*[*xX×]\s*(\d+))?/gi;
  function splitSpec(name) {
    let last = null, m;
    SPEC_RE.lastIndex = 0;
    while ((m = SPEC_RE.exec(name))) last = m;
    // 숫자가 지워지고 단위만 남은 경우("서울우유 L")는 단위를 뗀다
    if (!last) return { name: name.replace(/\s+(?:l|g|ml|kg)$/i, "").trim() || name.trim(), spec: "" };
    let unit = last[2];
    unit = /^l$/i.test(unit) ? "L" : /^(kg|ml|g|ea|p)$/i.test(unit) ? unit.toLowerCase() : unit;
    const spec = last[1] + unit + (last[3] ? "×" + last[3] : "");
    const rest = (name.slice(0, last.index) + " " + name.slice(last.index + last[0].length)).replace(/\s+/g, " ").trim();
    return { name: rest || name.trim(), spec };
  }
  function cleanName(s) {
    return s.replace(/^\s*(\d{1,3}[).]?|[*#@※★▶◆P]\s)\s*/, "").replace(/^[*#@※★]+|[*#@※★]+$/g, "")
      .replace(/\s+/g, " ").trim();
  }
  // 줄 끝의 숫자들(단가·수량·금액)을 해석한다.
  function deriveNumbers(toks) {
    const n = toks.length, money = toks.map(parseMoney), qtys = toks.map(parseQty);
    const close = (u, q, a) => u > 0 && q > 0 && a > 0 && Math.abs(u * q - a) <= Math.max(2, a * 0.01);
    if (n >= 3) {
      const a = money[n - 1];
      if (close(money[n - 3], qtys[n - 2], a)) return { unit: money[n - 3], qty: qtys[n - 2], amount: a, ok: true };
      if (close(money[n - 2], qtys[n - 3], a)) return { unit: money[n - 2], qty: qtys[n - 3], amount: a, ok: true };
      const q = qtys[n - 2];
      return { unit: money[n - 3], qty: q > 0 && q < 1000 ? q : 1, amount: a, ok: false };
    }
    if (n === 2) {
      const a = money[1], q0 = qtys[0], m0 = money[0];
      if (q0 > 0 && q0 < 100 && Number.isInteger(q0) && a >= q0 * 10 && !toks[0].includes(",")) return { unit: a / q0, qty: q0, amount: a, ok: true };
      if (q0 > 0 && q0 < 50 && !Number.isInteger(q0)) return { unit: null, qty: q0, amount: a, ok: true };
      if (m0 > 0 && a > 0 && a % m0 === 0 && a / m0 < 100) return { unit: m0, qty: a / m0, amount: a, ok: true };
      return { unit: null, qty: 1, amount: a, ok: false };
    }
    return { unit: null, qty: 1, amount: money[0], ok: money[0] != null };
  }

  /* ---------- 전체 해석 ---------- */
  function parseReceipt(input) {
    const lines = (input || []).map(l => typeof l === "string" ? { text: l, conf: 100 } : { text: String(l.text || ""), conf: l.conf == null ? 100 : l.conf })
      // 전각 문자(Ｌ, １)를 보통 글자로
      .map(l => ({ text: l.text.normalize("NFKC").replace(/[​\r]/g, "").replace(/\s+$/g, ""), conf: l.conf }))
      .filter(l => l.text.trim());
    const texts = lines.map(l => l.text), compact = texts.map(t => t.replace(/\s+/g, ""));
    const all = texts.join("\n");

    const { store, branch } = findStore(texts);
    const date = findDate(all), time = findTime(all);

    // 결제 합계: "받을금액·결제금액"을 "합계·총액"보다 먼저 믿는다.
    let total = null, totalIdx = -1;
    for (const kind of ["totalStrong", "totalWeak"]) {
      for (let i = 0; i < compact.length && total == null; i++) {
        if (RE[kind].test(compact[i]) && !(kind === "totalWeak" && RE.tax.test(compact[i]))) {
          const v = lastMoney(texts[i]);
          if (v != null && v > 0) { total = v; totalIdx = i; }
        }
      }
      if (total != null) break;
    }

    // 상품 구간: 머리글(상품명·단가·수량·금액) 다음부터 첫 합계·과세 줄 앞까지
    let start = -1;
    for (let i = 0; i < compact.length; i++) {
      const hits = new Set(compact[i].match(RE.headerWord) || []);
      if (hits.size >= 2) { start = i + 1; break; }
    }
    if (start < 0) {
      start = 0;
      const half = Math.ceil(compact.length / 2);
      for (let i = 0; i < half; i++) if (RE.headerInfo.test(compact[i]) || DATE_RE.test(texts[i]) || TIME_RE.test(texts[i])) start = i + 1;
    }
    let end = compact.length;
    for (let i = start; i < compact.length; i++) {
      if (RE.totalStrong.test(compact[i]) || RE.totalWeak.test(compact[i]) || RE.tax.test(compact[i])) { end = i; break; }
    }

    const items = [];
    let pending = null, receiptDiscount = 0;
    const tokensOf = line => line.split(/\s+/).filter(Boolean).filter(t => !/^\d{8,14}$/.test(fixNumToken(t)));
    // 다음 줄이 (바코드 빼고) 숫자만 2개 이상인가: 이마트처럼 이름 줄 아래에 가격 줄이 오는 형식
    const nextIsNumbers = i => {
      for (let j = i + 1; j < end; j++) {
        if (RE.sep.test(compact[j])) continue;
        const t = tokensOf(texts[j]);
        return t.length >= 2 && t.every(isNumTok);
      }
      return false;
    };
    for (let i = start; i < end; i++) {
      const line = texts[i], c = compact[i];
      if (RE.sep.test(c)) continue;
      // 포인트·상품권 사용은 특정 상품이 아니라 영수증 전체 할인
      if (/포인트사용|상품권/.test(c) && !RE.notReceiptDiscount.test(c)) {
        const v = lastMoney(line);
        if (v) receiptDiscount += Math.abs(v);
        continue;
      }
      let toks = line.split(/\s+/).filter(Boolean);
      let barcode = "";
      toks = toks.filter(t => { const d = fixNumToken(t); if (!barcode && /^\d{8,14}$/.test(d)) { barcode = d; return false; } return true; });
      let k = toks.length;
      while (k > 0 && isNumTok(toks[k - 1])) k--;
      const numToks = toks.slice(k);
      let name = cleanName(toks.slice(0, k).join(" "));
      let hasName = /[가-힣A-Za-z]{2,}/.test(name);
      const nums = deriveNumbers(numToks.length ? numToks : ["0"]);

      // 할인 줄은 바로 앞 상품에 붙인다.
      if (numToks.length && items.length && (RE.discount.test(c) || (nums.amount < 0 && !hasName))) {
        const v = parseMoney(numToks[numToks.length - 1]);
        if (v) items[items.length - 1].discount += Math.abs(v);
        continue;
      }
      if (RE.exclude.test(c)) { pending = null; continue; }
      if (hasName && numToks.length === 1 && nextIsNumbers(i)) {
        // 이름 줄 끝의 숫자 하나는 가격이 아니라 규격이다. 300g의 g는 9로 잘못 읽히기 쉽다.
        const t = fixNumToken(numToks[0]), spec = /^\d{2,4}9$/.test(t) ? t.slice(0, -1) + "g" : t;
        pending = { name: cleanName(name + " " + spec), barcode, conf: lines[i].conf };
        continue;
      }
      if (hasName && !numToks.length) { pending = { name, barcode, conf: lines[i].conf }; continue; }
      if (!hasName && numToks.length && pending) { name = pending.name; barcode = barcode || pending.barcode; hasName = true; }
      const conf = pending && !/[가-힣A-Za-z]{2,}/.test(cleanName(toks.slice(0, k).join(" "))) ? Math.min(pending.conf, lines[i].conf) : lines[i].conf;
      pending = null;
      if (!hasName || !numToks.length) continue;
      if (nums.amount == null || nums.amount < 10 || nums.amount > 10000000) continue;

      const sp = splitSpec(name);
      let qty = nums.qty > 0 ? nums.qty : 1, spec = sp.spec;
      // 소수 수량은 무게(kg)로 판 상품: 100g 단위로 바꿔 g당 가격을 비교할 수 있게 한다.
      if (!Number.isInteger(qty) && qty < 50) { qty = +(qty * 10).toFixed(3); spec = "100g"; }
      items.push({
        raw: name, name: sp.name, spec, qty, unitPrice: nums.unit, amount: nums.amount, discount: 0, barcode,
        uncertain: !nums.ok || conf < 70,
      });
    }

    // 합계 아래쪽의 영수증 전체 할인(포인트 사용 등)
    for (let i = end; i < compact.length; i++) {
      if (RE.receiptDiscount.test(compact[i]) && !RE.notReceiptDiscount.test(compact[i])) {
        const v = lastMoney(texts[i]);
        if (v) receiptDiscount += Math.abs(v);
      }
    }
    return { store, branch, date, time, total, totalIdx, receiptDiscount, items, lineCount: lines.length };
  }

  const api = { normName, normSpec, pkey, dice, words, similarity, suggestProducts, parseReceipt, splitSpec, parseMoney, parseQty, findDate, findTime, findStore };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ReceiptParse = api;
})(typeof window !== "undefined" ? window : this);
