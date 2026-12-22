/*
 * 영수증 해석 규칙: 글자 인식 결과(줄 목록)를 상호·날짜·품목·가격으로 바꾼다.
 * 앱 안 글자 인식 결과와 갤럭시 '텍스트 추출'로 붙여 넣은 글자를 모두 받는다.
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
    .map(w => w.replace(/\d+(?:\.\d+)?(kg|ml|l|g|개입|입|개|구|매|봉|팩|캔|병|정|포|c|t|p)?$/i, "")).filter(w => w.length >= 2);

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
  // 글자 추출에서 흔히 깨지는 숫자 모양을 바로잡는다.
  const normalizeLine = t => t.normalize("NFKC").replace(/[​\r]/g, "")
    .replace(/\.{3,}|…/g, " ")                                   // 잘린 이름 표시 "점안액 1..."
    .replace(/(\d{1,3}),\s+(\d{3})(?!\d)/g, "$1,$2")              // "2, 500" -> "2,500"
    .replace(/(\d{1,3}(?:,\d{3})+)(\d{1,2})(?=\s|$)/g, "$1 $2")   // "4,0001" -> "4,000 1" (금액에 수량이 붙음)
    .replace(/(\d)\s*m[I|](?![A-Za-z])/g, "$1ml")                           // "30mI" -> "30ml" (l을 I로 읽음)
    .replace(/(^|\s)[합함항힙]\s*[계게](?=\s*(?:금\s*액)?\s*[:：]?\s*(?:-?[\d₩\\]|$))/g, "$1합계")   // "함계 3,000" -> "합계 3,000"
    .replace(/\s+$/g, "");

  /* ---------- 줄 종류 ---------- */
  // 띄어쓰기를 지운 줄(c)에 대고 검사한다. "합 계"처럼 벌어져 읽혀도 걸린다.
  const RE = {
    sep: /^[-=_*~.·•]{3,}$/,
    headerWord: /상품명|품명|품목|단가|수량|금액/g,
    totalStrong: /받을금액|결제금액|결제대상|청구금액|승인금액|총결제|카드결제|결제합계|신용카드/,
    totalWeak: /합계|총액|총금액|총상품금액|판매금액|구매금액|총구매/,
    totalSub: /소계/,
    tax: /과세|면세|부가세|물품가액|공급가/,
    discount: /할인|에누리|쿠폰|증정(?!품)|(^|[^A-Za-z])D\.?C\.?$|^(행사|제휴)$/i,
    discountIfMinus: /행사|제휴|DC/i,
    // 상품 하나가 아니라 결제 전체에서 빠지는 할인
    receiptDiscount: /포인트(사용|할인|차감)|상품권|결제할인|청구할인|카드할인|통신사할인|제휴할인/,
    // 합계 아래에 나오는 할인 줄
    afterDiscount: /할인|에누리|쿠폰|포인트사용|포인트차감|상품권/,
    notReceiptDiscount: /합계|총|적립|잔액|가능|예정/,
    discountSum: /할인합계|총할인|할인총액|할인계/,
    exclude: /사업자|대표|전화|TEL|주소|계산원|포스번호|POS|영수증|교환|환불|감사|회원|가맹|매출|일시|단말|승인|카드|할부|거스름|받은|현금|포인트|적립|잔액|봉사료|면세|과세|부가|공급|합계|총액|소계/i,
    headerInfo: /사업자|대표|전화|TEL|주소|일시|POS|포스/i,
    // 수량 뒤에 붙는 단위 칸 (EA, BOX(10) …): 상품 이름이 아니다.
    unitTok: /^(EA|BOX|PCS|PC|SET|PK|BT|CAN|개|팩|봉|병|박스|세트|통)(\(\d+\))?$/i,
  };
  // 합계 후보를 찾는 낱말: 앞쪽일수록 믿을 만하다.
  // 0: 최종 결제금액, 1: 합계, 2: 결제수단별 금액(나눠 냈으면 일부일 수 있다), 3: 할인 전 소계
  const TOTAL_WORDS = [
    ["받을금액", "결제금액", "청구금액", "결제합계", "결제대상", "총결제금액"],
    ["합계금액", "합계", "총상품금액", "총금액", "총액", "판매금액", "구매금액", "총구매액"],
    ["카드결제금액", "승인금액", "신용카드"],
    ["소계"],
  ];
  const spaced = w => w.split("").join("\\s*");
  const DATE_RE = /(20\d{2})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/;
  const DATE2_RE = /(?:^|[^\d])(\d{2})[.\-/](\d{1,2})[.\-/](\d{1,2})(?!\d)/;
  const TIME_RE = /(?:(오전|오후|AM|PM)\s*|(?:^|[^\d]))([01]?\d|2[0-3])\s*:\s*([0-5]\d)(?!\d)/i;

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
    if (!m) return "";
    let h = +m[2];
    if (m[1] && /오후|pm/i.test(m[1]) && h < 12) h += 12;
    if (m[1] && /오전|am/i.test(m[1]) && h === 12) h = 0;
    return `${pad(h)}:${m[3]}`;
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
    for (let i = 0; i < top.length; i++) {
      const l = top[i], c = l.replace(/\s+/g, "");
      const digits = c.replace(/\D/g, "").length;
      if (/[가-힣]{2,}/.test(c) && !RE.exclude.test(c) && !DATE_RE.test(l) && digits < c.length / 3) {
        const s = l.replace(/\(주\)|㈜|주식회사/g, "").replace(/\s+/g, " ").trim();
        let m = s.match(/^(.*?)\s*\(([^()]*점)\)$/);            // "메가스토어 약국(광주점)"
        if (m && m[1]) return { store: m[1].trim(), branch: m[2].trim() };
        m = s.match(/^(.*?)\s*([가-힣A-Za-z0-9]+점)$/);           // "가나다마트 성수점"
        if (m && m[1]) return { store: m[1].trim(), branch: m[2] };
        // the branch alone on the next line: "광주점" or "(광주점)"
        m = (top[i + 1] || "").replace(/\s+/g, "").match(/^\(?([가-힣A-Za-z0-9]{1,14}점)\)?$/);
        return { store: s, branch: m && !/가맹점|판매점|매점/.test(m[1]) ? m[1] : "" };
      }
    }
    return { store: "", branch: "" };
  }

  /* ---------- 상품 이름 ---------- */
  const SPEC_RE = /(\d+(?:\.\d+)?)\s*(kg|ml|mg|l|g|개입|입|개|구|매|봉|팩|캔|병|롤|장|정|포|관|ea|c|t|p)(?:\s*[*xX×]\s*(\d+)\s*(p|ea|개|입|포|팩|봉)?)?(?![a-z가-힣])/i;
  const UNIT_SHOW = { l: "L", c: "C", t: "T", p: "P", kg: "kg", ml: "ml", mg: "mg", g: "g", ea: "EA" };
  function splitSpec(name) {
    const m = name.match(SPEC_RE);
    // 숫자가 지워지고 단위만 남은 경우("서울우유 L")는 단위를 뗀다
    if (!m) return { name: name.replace(/\s+(?:l|g|ml|kg)$/i, "").trim() || name.trim(), spec: "" };
    const show = u => (u ? UNIT_SHOW[u.toLowerCase()] || u : "");
    const spec = m[1] + show(m[2]) + (m[3] ? "×" + m[3] + show(m[4]) : "");
    const rest = (name.slice(0, m.index) + " " + name.slice(m.index + m[0].length)).replace(/\(\s*\)/g, "").replace(/\s+/g, " ").trim();
    return { name: rest || name.trim(), spec };
  }
  function cleanName(s) {
    return s.replace(/^\s*(\d{1,3}[).]\s*|\d{1,3}\s+|[*#@※★▶◆P]\s)/, "").replace(/^[*#@※★]+|[*#@※★]+$/g, "")
      .replace(/\s+/g, " ").trim();
  }
  const hasLetters = s => /[가-힣A-Za-z]{2,}/.test(s);
  // "쌀 5,000 1 5,000"처럼 한 글자 상품: 뒤의 숫자가 단가·수량·금액으로 맞을 때만 상품으로 본다.
  const oneLetter = s => /^[가-힣]$/.test(s.replace(/[^가-힣A-Za-z]/g, "")) && !/[총외계원개명점건]/.test(s);

  /* ---------- 할인 줄인가 ---------- */
  // "item": 바로 앞 상품의 할인, "receipt": 영수증 전체 할인, "": 할인이 아님.
  // rowOk: 단가×수량=금액이 맞는 상품 줄. 이름에 '행사'나 '할인'이 들어가도 상품이다("행사라면 3,000 1 3,000").
  function discountKind(name, amount, rowOk) {
    const c = name.replace(/\s+/g, "");
    if (amount == null || !amount) return "";
    if (amount > 0 && rowOk && !/(할인|에누리|쿠폰|D\.?C\.?)$/i.test(c)) return "";
    if (amount > 0 && /^할인\)[가-힣A-Za-z]/.test(c)) return "";
    if (RE.receiptDiscount.test(c)) return RE.notReceiptDiscount.test(c) ? "" : "receipt";
    if (RE.discount.test(c) || (amount < 0 && (RE.discountIfMinus.test(c) || !hasLetters(name)))) return "item";
    return "";
  }

  /* ---------- 숫자 묶음 해석 ---------- */
  const close = (u, q, a) => u > 0 && q > 0 && a > 0 && Math.abs(u * q - a) <= Math.max(2, a * 0.01);
  // 단가·수량·금액 순서가 둘 다 말이 되면(2,500 2 5,000) 수량이 작은 쪽을 믿는다.
  function pickTriple(money, qtys, i) {
    const a = money[i + 2], opts = [];
    if (close(money[i], qtys[i + 1], a)) opts.push({ unit: money[i], qty: qtys[i + 1], amount: a, ok: true });
    if (close(money[i + 1], qtys[i], a)) opts.push({ unit: money[i + 1], qty: qtys[i], amount: a, ok: true });
    return opts.sort((x, y) => x.qty - y.qty)[0] || null;
  }
  // 한 줄 끝의 숫자들(단가·수량·금액)
  function deriveNumbers(toks) {
    const n = toks.length, money = toks.map(parseMoney), qtys = toks.map(parseQty);
    if (n >= 3) {
      const t = pickTriple(money, qtys, n - 3);
      if (t) return t;
      const q = qtys[n - 2];
      return { unit: money[n - 3], qty: q > 0 && q < 1000 ? q : 1, amount: money[n - 1], ok: false };
    }
    if (n === 2) {
      const a = money[1], q0 = qtys[0], m0 = money[0];
      if (m0 === a) return { unit: a, qty: 1, amount: a, ok: true };
      if (q0 > 0 && q0 < 100 && Number.isInteger(q0) && a >= q0 * 10 && !toks[0].includes(",")) return { unit: a / q0, qty: q0, amount: a, ok: true };
      if (q0 > 0 && q0 < 50 && !Number.isInteger(q0)) return { unit: null, qty: q0, amount: a, ok: true };
      if (m0 > 0 && a > 0 && a % m0 === 0 && a / m0 < 100) return { unit: m0, qty: a / m0, amount: a, ok: true };
      return { unit: null, qty: 1, amount: a, ok: false };
    }
    return { unit: null, qty: 1, amount: money[0], ok: money[0] != null };
  }
  function makeItem(name, nums, barcode, conf) {
    if (nums.amount == null || nums.amount < 10 || nums.amount > 10000000) return null;
    const sp = splitSpec(name);
    let qty = nums.qty > 0 ? nums.qty : 1, spec = sp.spec;
    // 소수 수량은 무게(kg)로 판 상품: 100g 단위로 바꿔 g당 가격을 비교할 수 있게 한다.
    if (!Number.isInteger(qty) && qty < 50) { qty = +(qty * 10).toFixed(3); spec = "100g"; }
    return { raw: name, name: sp.name, spec, qty, unitPrice: nums.unit, amount: nums.amount, discount: 0, barcode: barcode || "", uncertain: !nums.ok || conf < 70 };
  }

  /* ---------- 방법 1: 줄 단위 (영수증 한 줄 = 글자 한 줄) ---------- */
  function itemsByLines(texts, compact, confs, start, end) {
    const items = [];
    let pending = null, rd = 0;
    // 상품코드(4~7자리)·바코드·단위 칸을 뺀 낱말들
    const tokensOf = line => {
      let toks = line.split(/\s+/).filter(Boolean), barcode = "";
      toks = toks.filter(t => { const d = fixNumToken(t); if (!barcode && /^\d{8,14}$/.test(d)) { barcode = d; return false; } return true; });
      toks = toks.filter(t => !RE.unitTok.test(t));
      if (toks.length >= 3 && /^\d{4,7}$/.test(toks[0]) && toks.slice(1).filter(isNumTok).length >= 2) toks = toks.slice(1);
      return { toks, barcode };
    };
    // 다음 줄이 숫자만 2개 이상인가: 이름 줄 아래에 가격 줄이 오는 형식
    const nextIsNumbers = i => {
      for (let j = i + 1; j < end; j++) {
        if (RE.sep.test(compact[j])) continue;
        const t = tokensOf(texts[j]).toks;
        return t.length >= 2 && t.every(isNumTok);
      }
      return false;
    };
    for (let i = start; i < end; i++) {
      const line = texts[i], c = compact[i];
      if (RE.sep.test(c)) continue;
      const { toks, barcode: bc } = tokensOf(line);
      let barcode = bc;
      let k = toks.length;
      while (k > 0 && isNumTok(toks[k - 1])) k--;
      const numToks = toks.slice(k);
      let name = cleanName(toks.slice(0, k).join(" "));
      let hasName = hasLetters(name);
      const nums = deriveNumbers(numToks.length ? numToks : ["0"]);
      if (!hasName && numToks.length >= 3 && nums.ok && oneLetter(name)) hasName = true;

      // 할인 줄: 결제 전체의 할인(포인트 사용, 결제할인 등)은 따로 모으고, 나머지는 바로 앞 상품에 붙인다.
      if (numToks.length) {
        const v = parseMoney(numToks[numToks.length - 1]), kind = discountKind(name, v, numToks.length >= 3 && nums.ok);
        if (kind === "receipt") { rd += Math.abs(v); continue; }
        if (kind === "item") { if (items.length) items[items.length - 1].discount += Math.abs(v); continue; }
      }
      if (RE.exclude.test(c)) { pending = null; continue; }
      if (hasName && numToks.length === 1 && nextIsNumbers(i)) {
        // 이름 줄 끝의 숫자 하나는 가격이 아니라 규격이다. 300g의 g는 9로 잘못 읽히기 쉽다.
        const t = fixNumToken(numToks[0]), spec = /^\d{2,4}9$/.test(t) ? t.slice(0, -1) + "g" : t;
        pending = { name: cleanName(name + " " + spec), barcode, conf: confs[i] };
        continue;
      }
      if (hasName && !numToks.length) { pending = { name, barcode, conf: confs[i] }; continue; }
      let conf = confs[i];
      if (!hasName && numToks.length && pending) { name = pending.name; barcode = barcode || pending.barcode; hasName = true; conf = Math.min(conf, pending.conf); }
      pending = null;
      if (!hasName || !numToks.length) continue;
      const it = makeItem(name, nums, barcode, conf);
      if (it) items.push(it);
    }
    return { items, rd };
  }

  /* ---------- 방법 2: 이어진 글자 (갤럭시 텍스트 추출처럼 표 전체가 한 줄로 오는 경우) ---------- */
  const STOP_WORDS = ["소계", "합계", "총액", "총상품금액", "총금액", "부가세", "과세", "면세", "물품가액", "공급가액", "받을금액", "결제금액", "청구금액", "카드결제"];
  const HEAD_TOK = /^(상품명?|품명|품목|단가|수량|금액|단위|코드|바코드)$/;
  function itemsByStream(text) {
    let t = text;
    for (const w of STOP_WORDS) t = t.replace(new RegExp(spaced(w), "g"), w);
    const toks = t.split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < toks.length && HEAD_TOK.test(toks[i].replace(/[[\]():：]/g, ""))) i++;

    // 낱말(이름)과 그 뒤 숫자 묶음으로 나눈다.
    const groups = [];
    let g = null;
    const fresh = () => ({ name: [], nums: [], barcode: "" });
    for (; i < toks.length; i++) {
      const tok = toks[i], bare = tok.replace(/[[\]():：]/g, "");
      if (STOP_WORDS.some(w => bare.startsWith(w) || bare.includes(w))) break;
      const d = fixNumToken(tok);
      if (/^\d{8,14}$/.test(d)) { if (!g) g = fresh(); g.barcode = g.barcode || d; continue; }   // 바코드
      if (RE.unitTok.test(tok)) continue;                                                         // EA, BOX(10)
      if (/^0\d{1,3}$/.test(tok) || /^\d{1,3}[.)]$/.test(tok)) continue;                         // 줄 번호 001, 1.
      if (/^\d{4,7}$/.test(tok) && isNumTok(toks[i + 1] || "") && RE.unitTok.test(toks[i + 2] || "")) continue; // 상품코드
      if (isNumTok(tok)) {
        if (!g) g = fresh();
        g.nums.push(tok);
        continue;
      }
      if (g && g.nums.length) { groups.push(g); g = null; }
      if (!g) g = fresh();
      g.name.push(tok);
    }
    if (g) groups.push(g);

    const items = [];
    let prev = null, rd = 0;
    for (const gr of groups) {
      let money = gr.nums.map(parseMoney), qtys = gr.nums.map(parseQty);
      // 앞 품목의 금액이 다음 이름 뒤로 밀려 나온 경우 (나프록센 1,500 2 / 윤폐탕 … 3,000 …)
      if (prev && prev.pending && money.length && close(prev.unitPrice, prev.qty, money[0])) {
        prev.amount = money[0]; prev.pending = false; prev.uncertain = false;
        money = money.slice(1); qtys = qtys.slice(1);
      }
      const name = cleanName(gr.name.join(" "));
      if (!money.length) continue;
      let nums = null;
      for (let k = 0; k + 2 < money.length && !nums; k++) nums = pickTriple(money, qtys, k);
      const last = money[money.length - 1], kind = discountKind(name, last, !!nums);
      if (kind === "receipt") { rd += Math.abs(last); continue; }
      if (kind === "item") { if (items.length) items[items.length - 1].discount += Math.abs(last); continue; }
      if (!hasLetters(name) && !(nums && oneLetter(name))) continue;
      if (!nums && money.length >= 2 && money[0] === money[1]) nums = { unit: money[0], qty: 1, amount: money[1], ok: true };
      if (!nums && money.length === 2 && Number.isInteger(qtys[1]) && qtys[1] > 0 && qtys[1] < 100 && money[0] >= 100) {
        // 단가·수량만 있고 금액은 다음에 나올 수 있다
        nums = { unit: money[0], qty: qtys[1], amount: money[0] * qtys[1], ok: false, pending: true };
      }
      if (!nums) nums = deriveNumbers(gr.nums.slice(-Math.min(3, gr.nums.length)));
      const it = makeItem(name, nums, gr.barcode, 100);
      if (!it) continue;
      if (nums.pending) it.pending = true;
      items.push(it);
      prev = it;
    }
    for (const it of items) delete it.pending;
    return { items, rd };
  }

  /* ---------- 합계 후보 ---------- */
  function totalCandidates(texts) {
    const out = [];
    TOTAL_WORDS.forEach((list, tier) => {
      for (let i = 0; i < texts.length; i++) {
        const line = texts[i], c = line.replace(/\s+/g, "");
        for (const w of list) {
          if (!c.includes(w)) continue;
          if (w === "결제금액" && /(카드|현금)결제금액/.test(c)) continue;   // 결제수단별 금액
          if (tier > 0 && w === "합계" && RE.tax.test(c) && !/합계금액/.test(c)) continue;
          const re = new RegExp(spaced(w) + "\\s*[:：]?\\s*(-?\\d[\\d,.]*)?", "g");
          let m;
          while ((m = re.exec(line))) {
            let v = m[1] ? parseMoney(m[1]) : null;
            // "소 계:" 다음 줄에 금액만 있는 경우
            if (v == null && line.slice(m.index + m[0].length).trim() === "" && /^\s*-?\d[\d,.]*\s*$/.test(texts[i + 1] || "")) v = parseMoney(texts[i + 1]);
            if (v != null && v >= 10) out.push({ v, tier });
            if (m[0].length === 0) re.lastIndex++;
          }
        }
      }
    });
    return out;
  }

  /* ---------- 전체 해석 ---------- */
  function parseReceipt(input) {
    const lines = (input || []).map(l => typeof l === "string" ? { text: l, conf: 100 } : { text: String(l.text || ""), conf: l.conf == null ? 100 : l.conf })
      .map(l => ({ text: normalizeLine(l.text), conf: l.conf }))
      .filter(l => l.text.trim());
    const texts = lines.map(l => l.text), compact = texts.map(t => t.replace(/\s+/g, "")), confs = lines.map(l => l.conf);
    const all = texts.join("\n");

    const { store, branch } = findStore(texts);
    const date = findDate(all), time = findTime(all);

    // 상품 구간: 머리글(상품명·단가·수량·금액) 다음부터 첫 합계·과세 줄 앞까지
    let head = -1;
    for (let i = 0; i < compact.length; i++) {
      const hits = new Set(compact[i].match(RE.headerWord) || []);
      if (hits.size >= 2) { head = i; break; }
    }
    let start = head + 1;
    if (head < 0) {
      start = 0;
      const half = Math.ceil(compact.length / 2);
      for (let i = 0; i < half; i++) if (RE.headerInfo.test(compact[i]) || DATE_RE.test(texts[i]) || TIME_RE.test(texts[i])) start = i + 1;
    }
    let end = compact.length;
    for (let i = start; i < compact.length; i++) {
      if (RE.totalStrong.test(compact[i]) || RE.totalWeak.test(compact[i]) || RE.totalSub.test(compact[i]) || RE.tax.test(compact[i])) { end = i; break; }
    }

    // 합계 아래쪽의 할인 줄과 결제수단 줄
    const after = [], afterSum = [], pays = [];
    for (let i = end; i < compact.length; i++) {
      const c = compact[i], v = Math.abs(lastMoney(texts[i]) || 0);
      if (!v) continue;
      if (RE.discountSum.test(c)) afterSum.push(v);
      else if (RE.afterDiscount.test(c) && !RE.notReceiptDiscount.test(c)) after.push(v);
      if (/현금|상품권|카드/.test(c)) pays.push(v);
    }
    const add = a => a.reduce((x, y) => x + y, 0), same = (x, y) => Math.abs(x - y) < 1;

    // 품목을 더한 값을 영수증의 최종 금액과 맞춰 본다. 결제금액이 있으면 결제금액, 없으면 합계가 기준이고
    // 소계는 다른 것이 없을 때만 쓴다. 소계와 맞는다고 '맞음'으로 하면 빠진 할인을 놓친다.
    // 합계 아래의 할인은 품목에서 이미 뺀 할인을 다시 적은 것일 수 있어서, 금액이 맞을 때만 전체 할인으로 뺀다.
    const cands = totalCandidates(texts);
    function settle(r) {
      const sum = add(r.items.map(it => (it.amount || 0) - (it.discount || 0))) - r.rd;
      const top = [0, 1, 2, 3].find(t => cands.some(c => c.tier === t)), finals = cands.filter(c => c.tier === top).map(c => c.v);
      if (r.items.length) {
        for (const off of [add(after), ...after, ...afterSum, 0]) {
          const v = finals.find(v => same(v, sum - off));
          if (v != null) return { ok: true, total: v, rd: r.rd + off };
        }
        // 카드와 현금으로 나눠 내면 '결제금액'이 일부일 수 있고, 결제금액이 합계보다 크면 잘못 읽은 것이다
        const whole = top === 0 && cands.find(c => c.tier === 1 && same(c.v, sum));
        if (whole && finals.every(f => f > whole.v || pays.some(p => same(p + f, whole.v)))) return { ok: true, total: whole.v, rd: r.rd };
      }
      const used = add(r.items.map(it => it.discount || 0));
      return { ok: false, total: finals.length ? finals[0] : null, rd: r.rd + add(after.filter(v => !same(v, used))) };
    }

    // 두 가지 방법으로 품목을 뽑고, 합계와 맞는 쪽을 쓴다.
    const byLine = itemsByLines(texts, compact, confs, start, end);
    const byStream = itemsByStream(texts.slice(head >= 0 ? head : start).join(" "));
    const sl = settle(byLine), ss = settle(byStream);
    let use = byLine, res = sl;
    if (!sl.ok && (ss.ok || (byLine.items.length <= 1 && byStream.items.length >= 2))) { use = byStream; res = ss; }
    const total = res.total;

    return { store, branch, date, time, total, receiptDiscount: res.rd, items: use.items, lineCount: lines.length, method: use === byStream ? "stream" : "line" };
  }

  const api = { normName, normSpec, pkey, dice, words, similarity, suggestProducts, parseReceipt, splitSpec, parseMoney, parseQty, findDate, findTime, findStore };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ReceiptParse = api;
})(typeof window !== "undefined" ? window : this);
