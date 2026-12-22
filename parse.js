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
      .replace(/㎖/g, "ml").replace(/ℓ|리터/g, "l").replace(/킬로그램|킬로|㎏/g, "kg").replace(/그램/g, "g")
      .replace(/(\d|[a-z가-힣])[×*x](?=\d)/g, "$1x");             // 100ml*10병 = 100ml×10병 = 100ml x 10병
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
    .replace(/(\d{1,3})(?:\s+[,.]\s*|,\s+)(\d{3})(?!\d)/g, "$1,$2")   // "2, 500", "2 ,500" -> "2,500"
    .replace(/(\d{1,3}(?:,\d{3})+)(\d{1,2})(?=\s|$)/g, "$1 $2")   // "4,0001" -> "4,000 1" (금액에 수량이 붙음)
    .replace(/(\d)\s*m[I|](?![A-Za-z])/g, "$1ml")                           // "30mI" -> "30ml" (l을 I로 읽음)
    .replace(/(\d{2,3})m[1I|l](?=(?:10|20|30)\s*(?:병|포|관|입|팩|캔))/g, "$1ml ")   // "100m110병" -> "100ml 10병"
    .replace(/(\d)m1(?![\dA-WYZa-wyz]|\s*(?:개|롤|입))/g, "$1ml")            // "30m1" -> "30ml", "75m1x10병" -> "75mlx10병"
    .replace(/^\s*계\s*[:：]\s*(?=[\d₩\\])/, "합계: ")                      // "합"이 안 읽힌 "계: 9,500"
    .replace(/^\s*[알말]인(?=\s*금\s*액)/, "할인")
    .replace(/(할인|쿠폰|에누리)(-\s?\d[\d,]*\s*원?)$/, "$1 $2")          // "행사할인-1,000" -> "행사할인 -1,000"
    .replace(/(^|\s)[합함항힙]\s*[계게](?=\s*(?:금\s*액)?\s*[:：]?\s*(?:-?[\d₩\\]|$))/g, "$1합계")   // "함계 3,000" -> "합계 3,000"
    .replace(/\s+$/g, "");

  /* ---------- 줄 종류 ---------- */
  // 띄어쓰기를 지운 줄(c)에 대고 검사한다. "합 계"처럼 벌어져 읽혀도 걸린다.
  const RE = {
    sep: /^[-=_*~.·•]{3,}$/,
    headerWord: /상품명|품명|품목|단가|수량|금액|가격/g,
    totalStrong: /받을금액|결제금액|결제대상|청구금액|승인금액|총결제|카드결제|결제합계|신용카드/,
    totalWeak: /합계|총액|총금액|총상품금액|판매금액|구매금액|총구매/,
    totalSub: /소계/,
    tax: /과세|면세|부가세|물품가액|공급가/,
    discount: /할인|에누리|쿠폰|증정(?!품)|(^|[^A-Za-z])D\.?C\.?$|^((제휴|회원|카드|특별|기간|[12]\+1)?행사|제휴)$/i,
    // 단가·수량·금액이 모두 맞는 줄이 할인이려면 이름이 이렇게 끝나야 한다
    discountEnd: /(할인|에누리|쿠폰|(?<![A-Za-z])D\.?C\.?)(금액|액)?$/i,
    discountIfMinus: /행사|제휴|DC/i,
    // 상품 하나가 아니라 결제 전체에서 빠지는 할인
    receiptDiscount: /포인트(사용|할인|차감)|상품권|결제할인|청구할인|카드할인|통신사할인|제휴할인/,
    // 합계 아래에 나오는 할인 줄
    afterDiscount: /할인|에누리|쿠폰|포인트사용|포인트차감/,
    notReceiptDiscount: /합계|총|적립|잔액|가능|예정/,
    discountSum: /할인합계|총할인|할인총액|할인계/,
    // 이름에 '합계'가 들어 있어도 낸 돈의 합계가 아닌 것
    otherSum: /(할인|에누리|쿠폰|적립|포인트|수량)(합계|총액)/,
    exclude: /사업자|대표|전화|TEL|주소|계산원|포스번호|POS|영수증|교환|환불|감사|회원|가맹|매출|일시|단말|승인|카드|할부|거스름|받은|현금|포인트|적립|잔액|봉사료|면세|과세|부가|공급|합계|총액|소계/i,
    // 약국 영수증에서 품목이 끝나고 나오는 요약: "조제의약품 0원", "일반의약품 118,182원"
    partSum: /^\s*(조제|일반)\s*의약품\s*[:：]?\s*[\d.,]+\s*원\s*$/,
    // "할인 금액 : (일반의약품비 -2,000원 할인됨)"
    discountNote: /^할인금액.*?-([\d.,]+)원/,
    // 카드로 냈다고 적힌 줄이 아니라 적립·잔액 안내
    notPay: /예정|적립|잔액|잔여|가능|한도/,
    address: /\(\d{5}\)|광역시|특별시|번길/,
    // "서울 성동구 뚝섬로 379": 379원짜리 상품이 되지 않게 한다. "펩시 제로 1,500"도 걸리므로, 빼야 합계가 맞을 때만 뺀다
    street: /[가-힣]+(시|군|구)\s+[가-힣]+\d*(로|길|읍|면|동)\s*\d/,
    headerInfo: /사업자|대표|전화|TEL|주소|일시|POS|포스/i,
    // 수량 뒤에 붙는 단위 칸 (EA, BOX(10) …): 상품 이름이 아니다.
    unitTok: /^(EA|B[O0]X|PCS|PC|SET|PK|BT|CAN|개|팩|봉|병|박스|세트|통)(\(\d+\))?$/i,
  };
  // 합계 후보를 찾는 낱말: 앞쪽일수록 믿을 만하다.
  // 0: 최종 결제금액, 1: 합계, 2: 결제수단별 금액(나눠 냈으면 일부일 수 있다), 3: 할인 전 소계,
  // 4: 받은 금액(현금이면 거스름돈이 들어 있다. 품목과 맞을 때만 쓴다)
  const TOTAL_WORDS = [
    ["받을금액", "결제금액", "청구금액", "결제합계", "결제대상금액", "결제대상", "총결제금액"],
    ["합계금액", "합계", "총상품금액", "총금액", "총액", "판매금액", "구매금액", "총구매액"],
    ["카드결제금액", "현금결제금액", "승인금액", "신용카드"],
    ["소계"],
    ["받은금액"],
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
  const SHOP_END = /(약국|마트|슈퍼|편의점|상회|정육점|식당|카페|베이커리|서점|문구)(\([^()]*점\))?$/;
  function findStore(input) {
    const lines = input.map(l => l.replace(/악국/g, "약국"));
    const top = lines.slice(0, Math.min(10, lines.length));
    for (const l of top) {
      const c = l.replace(/\s+/g, "").toLowerCase();
      for (const ch of CHAINS) {
        if (c.includes(ch.toLowerCase())) return { store: ch === "emart24" ? "이마트24" : ch, branch: findBranch([l, ...top], ch) };
      }
    }
    // "가나다약국/홍길동" 바로 아래에 사업자번호가 오는 영수증(위쪽은 안내문이다)
    for (let i = 0; i + 1 < top.length; i++) {
      const m = /^\s*\d{3}-\d{2}-\d{5}(?!\d)/.test(top[i + 1]) && top[i].match(/^\s*([가-힣A-Za-z0-9 ]*[가-힣]{2,}[가-힣A-Za-z0-9 ]*?)\s*\/\s*[가-힣]{2,4}(?![가-힣])/);
      if (m) return { store: m[1].trim(), branch: "" };
    }
    const usable = l => { const c = l.replace(/\s+/g, ""); return /[가-힣]{2,}/.test(c) && !RE.exclude.test(c) && !RE.address.test(c) && !/^(상품명|품명)/.test(c) && !DATE_RE.test(l); };
    // 가게 이름답게 끝나는 줄이 있으면 그 줄, 없으면 숫자가 적은 첫 줄
    let at = top.findIndex(l => usable(l) && SHOP_END.test(l.replace(/\s+/g, "")));
    if (at < 0) at = top.findIndex(l => { const c = l.replace(/\s+/g, ""); return usable(l) && c.replace(/\D/g, "").length < c.length / 3; });
    if (at < 0) return { store: "", branch: "" };
    const s = top[at].replace(/\(주\)|㈜|주식회사/g, "").replace(/\s+/g, " ").trim();
    let m = s.match(/^(.*?)\s*\(([^()]*점)\)$/);            // "메가스토어 약국(광주점)"
    if (m && m[1]) return { store: m[1].trim(), branch: m[2].trim() };
    m = s.match(/^(.*?)\s*([가-힣A-Za-z0-9]+점)$/);           // "가나다마트 성수점"
    if (m && m[1]) return { store: m[1].trim(), branch: m[2] };
    // the branch alone on the next line: "광주점" or "(광주점)"
    m = (top[at + 1] || "").replace(/\s+/g, "").match(/^\(?([가-힣A-Za-z0-9]{1,14}점)\)?$/);
    return { store: s, branch: m && !/가맹점|판매점|매점/.test(m[1]) ? m[1] : "" };
  }

  /* ---------- 상품 이름 ---------- */
  const SPEC_RE = /(\d+(?:\.\d+)?)\s*(kg|ml|mg|l|g|개입|입|개|구|매|봉|팩|캔|병|롤|장|정|포|관|ea|c|t|p)(?:\s*[*xX×]\s*(\d+)\s*(p|ea|개|입|포|팩|봉|병|관|정|캔)?|\s+(\d+)\s*(개입|입|포|팩|봉|병|관|캔))?(?![a-z가-힣])/i;
  const UNIT_SHOW = { l: "L", c: "C", t: "T", p: "P", kg: "kg", ml: "ml", mg: "mg", g: "g", ea: "EA" };
  function splitSpec(name) {
    const m = name.match(SPEC_RE);
    // 숫자가 지워지고 단위만 남은 경우("서울우유 L")는 단위를 뗀다
    if (!m) return { name: name.replace(/\s+(?:l|g|ml|kg)$/i, "").trim() || name.trim(), spec: "" };
    const show = u => (u ? UNIT_SHOW[u.toLowerCase()] || u : "");
    const spec = m[1] + show(m[2]) + (m[3] ? "×" + m[3] + show(m[4]) : m[5] ? "×" + m[5] + m[6] : "");
    const rest = (name.slice(0, m.index) + " " + name.slice(m.index + m[0].length)).replace(/\(\s*\)/g, "").replace(/\s+/g, " ").replace(/[\s,.;:(]+$/, "").trim();
    return { name: rest || name.trim(), spec };
  }
  function cleanName(s) {
    return s.replace(/^\s*(상품명|품명)\s*[:：]?\s+(?=[가-힣A-Za-z\d([])/, "").replace(/^\s*(\d{1,3}[).]\s*|\d{1,2},\s*(?=[가-힣A-Za-z])|\d{1,3}\s+|[*#@※★▶◆P]\s)/, "").replace(/^[*#@※★]+|[*#@※★]+$/g, "")
      .replace(/\s+/g, " ").trim();
  }
  // 자주 잘못 읽히는 낱말. 비교용으로 남기는 '찍힌 이름(raw)'은 읽은 그대로 둔다.
  const fixName = s => s.replace(/캡[슬술숼]/g, "캡슐").replace(/추어[블불]|츄어불/g, "츄어블");
  const hasLetters = s => /[가-힣A-Za-z]{2,}/.test(s);
  // "쌀 5,000 1 5,000"처럼 한 글자 상품: 뒤의 숫자가 단가·수량·금액으로 맞을 때만 상품으로 본다.
  const oneLetter = s => /^[가-힣]$/.test(s.replace(/[^가-힣A-Za-z]/g, "")) && !/[총외계원개명점건]/.test(s);

  /* ---------- 할인 줄인가 ---------- */
  // "item": 바로 앞 상품의 할인, "receipt": 영수증 전체 할인, "": 할인이 아님.
  // rowOk: 단가×수량=금액이 맞는 상품 줄. 이름에 '행사'나 '할인'이 들어가도 상품이다("행사라면 3,000 1 3,000").
  // dcItem: "젤리DC 3,000 1 3,000"처럼 DC로 끝나는 상품으로 볼 것인가. 보통은 할인("자동DC")이라, 그래야 합계가 맞을 때만 켠다.
  function discountKind(name, amount, rowOk, dcItem) {
    const c = name.replace(/\s+/g, "");
    if (amount == null || !amount) return "";
    if (amount > 0 && rowOk && (!RE.discountEnd.test(c) || (dcItem && /D\.?C\.?$/i.test(c)))) return "";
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
    // 수량이 1,000을 넘으면 수량이 아니다: "2,980 0.6 17,880"의 0.6은 무게(kg)지 6원이 아니다
    if (qtys[i + 1] < 1000 && close(money[i], qtys[i + 1], a)) opts.push({ unit: money[i], qty: qtys[i + 1], amount: a, ok: true });
    if (qtys[i] < 1000 && close(money[i + 1], qtys[i], a)) opts.push({ unit: money[i + 1], qty: qtys[i], amount: a, ok: true });
    return opts.sort((x, y) => x.qty - y.qty)[0] || null;
  }
  // 한 줄 끝의 숫자들(단가·수량·금액)
  function deriveNumbers(toks) {
    const n = toks.length, money = toks.map(parseMoney), qtys = toks.map(parseQty);
    if (n >= 3) {
      const t = pickTriple(money, qtys, n - 3);
      if (t) return t;
      const q = qtys[n - 2];
      return { unit: money[n - 3], qty: q > 0 && q < 1000 ? q : 1, amount: money[n - 1],
        ok: q > 0 && !Number.isInteger(q) && close(money[n - 3], q * 10, money[n - 1]) };   // 100g 단가 × kg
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
    const sp = splitSpec(fixName(name).replace(/[\s,(]+$/, ""));
    let qty = nums.qty > 0 ? nums.qty : 1, spec = sp.spec;
    // 소수 수량은 무게(kg)로 판 상품: 100g 단위로 바꿔 g당 가격을 비교할 수 있게 한다.
    if (!Number.isInteger(qty) && qty < 50) { qty = +(qty * 10).toFixed(3); spec = "100g"; }
    return { raw: name, name: sp.name, spec, qty, unitPrice: nums.unit, amount: nums.amount, discount: 0, barcode: barcode && barcode.length <= 14 ? barcode : "", uncertain: !nums.ok || conf < 70 };
  }

  /* ---------- 방법 1: 줄 단위 (영수증 한 줄 = 글자 한 줄) ---------- */
  // 상품코드(4~7자리)·바코드·단위 칸을 뺀 낱말들
  function tokensOf(line) {
    let toks = line.split(/\s+/).filter(Boolean), barcode = "";
    toks = toks.filter(t => { const d = fixNumToken(t); if (!barcode && /^\d{8,16}$/.test(d)) { barcode = d; return false; } return true; });
    toks = toks.filter(t => !RE.unitTok.test(t));
    // 이름 뒤의 숫자들 사이에 낀 얼룩("2,000 {}$ 2,000")은 버리고, 홀로 선 l은 1로 본다
    let last = toks.length - 1;
    while (last >= 0 && !(/[가-힣A-Za-z]/.test(toks[last]) && !isNumTok(toks[last]) && !/^[lI]$/.test(toks[last]))) last--;
    toks = toks.filter((t, i) => i <= last || t === "-" || /[\dlI|!]/.test(t))
      .map((t, i, a) => i > last && /^[lI|!]$/.test(t) && isNumTok(a[i - 1] || "") && isNumTok(a[i + 1] || "") ? "1" : t);
    if (toks.length >= 3 && /^\d{4,7}$/.test(toks[0]) && toks.slice(1).filter(isNumTok).length >= 2) toks = toks.slice(1);
    return { toks, barcode };
  }
  // how: { maker: "이름 / 제조사 단가 수량 금액" 두 줄로 찍는 영수증 }
  function itemsByLines(texts, compact, confs, start, end, how) {
    const items = [], rows = [];
    for (let i = start; i < end; i++) {
      if (RE.sep.test(compact[i])) continue;
      const { toks, barcode } = tokensOf(texts[i]);
      let k = toks.length;
      while (k > 0 && isNumTok(toks[k - 1])) k--;
      const numToks = toks.slice(k), head = toks.slice(0, k).join(" "), name = cleanName(head);
      rows.push({ i, c: compact[i], conf: confs[i], barcode, numToks, head, name, hasName: hasLetters(name), nums: deriveNumbers(numToks.length ? numToks : ["0"]), skip: false });
      // "카드지갑 5,000 1 5,000"처럼 단가×수량=금액이 맞는 줄은 '카드'가 들어 있어도 상품이다
      const whole = numToks.length >= 3 && rows[rows.length - 1].nums.ok && hasLetters(name);
      rows[rows.length - 1].skip = !whole && (RE.exclude.test(compact[i]) || (!!how.noStreet && numToks.length === 1 && RE.street.test(texts[i])));
      const r = rows[rows.length - 1], v = numToks.length ? parseMoney(numToks[numToks.length - 1]) : null;
      r.disc = discountKind(name, v, numToks.length >= 3 && r.nums.ok, how.dcItem);
    }
    // 바코드·가격 줄이 먼저이고 이름이 그 아래 줄에 오는 영수증인가
    const priceRow = r => r && r.barcode && !r.hasName && r.numToks.length >= 2;
    const nameRow = r => r && !r.skip && !r.disc && r.hasName && r.numToks.length <= 1;
    let above = 0, below = 0;
    rows.forEach((r, j) => { if (priceRow(r)) { above += nameRow(rows[j - 1]) ? 1 : 0; below += nameRow(rows[j + 1]) ? 1 : 0; } });
    // 둘이 같으면 이름 하나가 안 읽힌 것이라 어느 쪽인지 알 수 없다: 이름이 위에 있다고 보고 확인하라고 표시한다
    const nameBelow = below > above, unsure = above > 0 && below === above;
    // 1. 2. 3. 번호를 붙여 찍는 영수증인가 (점이 안 읽힌 "12페다나정"도 번호를 뗀다)
    const dotted = rows.filter(r => /^\d{1,2}[.,)]\s*[^\d\s]/.test(r.head)).length >= 3, numbered = how.maker || dotted;
    let no = 0;
    for (const r of rows) {
      const m = numbered && r.hasName && r.head.match(/^(\d{1,2})\s*[.,)]?\s*(?=[^\d\s.,)])/);
      // 점이나 빈칸 없이 붙은 숫자는 이름일 수 있다("3M 밴드", "1회용밴드"): "04콜대원"처럼 두 자리 번호일 때만 뗀다
      const glued = m && !dotted && m[0].length === m[1].length && !(m[1].length === 2 && (m[1][0] === "0" || +m[1] === no + 1));
      if (m && !glued && +m[1] > no && +m[1] <= no + 3) { no = +m[1]; r.no = no; r.name = cleanName(r.head.slice(m[0].length)); }
    }

    const sums = [];
    let pending = null, rd = 0, single = null;
    for (let j = 0; j < rows.length; j++) {
      const r = rows[j], next = rows[j + 1], { numToks, nums } = r, wasSingle = single;
      let { name, hasName, barcode, conf } = r;
      single = null;
      if (!hasName && numToks.length >= 3 && nums.ok && oneLetter(splitSpec(name).name)) hasName = true;

      // 할인 줄: 결제 전체의 할인(포인트 사용, 결제할인 등)은 따로 모으고, 나머지는 바로 앞 상품에 붙인다.
      const note = r.c.match(RE.discountNote);
      if (note) { rd += parseMoney(note[1]) || 0; continue; }
      if (r.disc) {
        const v = Math.abs(parseMoney(numToks[numToks.length - 1]));
        if (RE.discountSum.test(r.c)) sums.push(v);   // 앞의 할인을 다시 더해 적은 줄: 금액이 맞을 때만 쓴다
        else if (r.disc === "receipt") rd += v;
        else if (items.length) items[items.length - 1].discount += v;
        continue;
      }
      if (r.skip) { pending = null; continue; }

      if (how.maker) {
        // "01 이름" 다음 줄에 "제조사 단가 수량 금액"
        const after1 = next && !next.no && !next.numToks.length ? rows[j + 2] : next;   // 제조사와 숫자가 두 줄로 나뉘기도 한다
        const row2 = after1 && after1.numToks.length >= 2 && !after1.no;
        if (hasName && (!numToks.length || (numToks.length === 1 && row2))) { if (r.no || !pending) pending = { name: name + (numToks.length ? " " + numToks[0] : ""), barcode, conf }; continue; }
        if (pending && !r.no) { name = pending.name; hasName = true; conf = Math.min(conf, pending.conf); }
      } else if (nameBelow && priceRow(r)) {
        name = "";
        if (nameRow(next)) {
          // 기울어진 사진에서는 단가나 금액 하나가 이름 줄로 내려와 있기도 하다
          const v = next.numToks.length ? parseMoney(next.numToks[0]) : null, mine = numToks.map(parseMoney);
          name = next.name + (v == null || mine.includes(v) || v >= 1000 ? "" : " " + next.numToks[0]);
          conf = Math.min(conf, next.conf); j++;
        }
        hasName = true;
      } else {
        if (hasName && numToks.length === 1 && next && !next.hasName && !next.head && next.numToks.length >= 2) {
          // 이름 줄 끝의 숫자 하나는 가격이 아니라 규격이다. 300g의 g는 9로 잘못 읽히기 쉽다.
          const t = fixNumToken(numToks[0]), spec = /^\d{2,4}9$/.test(t) ? t.slice(0, -1) + "g" : t;
          pending = { name: cleanName(name + " " + spec), barcode, conf };
          continue;
        }
        if (hasName && !numToks.length) { pending = { name, barcode, conf }; continue; }
        if (!hasName && numToks.length && pending) { name = pending.name; barcode = barcode || pending.barcode; hasName = true; conf = Math.min(conf, pending.conf); }
        // "이름 7,000" 아래에 "3,500"만 읽혔으면 단가다: 수량은 금액 ÷ 단가
        else if (!hasName && !r.head && numToks.length === 1 && wasSingle) {
          const u = parseMoney(numToks[0]), q = wasSingle.amount / u;
          if (u >= 10 && Number.isInteger(q) && q > 1 && q < 100) { wasSingle.qty = q; wasSingle.unitPrice = u; wasSingle.uncertain = true; }
        }
        // 바코드와 가격은 읽혔는데 이름만 없는 줄: 빼 버리지 않고 이름을 비워 둔다
        else if (!hasName && barcode && numToks.length >= 2 && nums.ok) { name = ""; hasName = true; }
      }
      pending = null;
      if (!hasName || !numToks.length) continue;
      const it = makeItem(name, nums, barcode, name ? conf : 0);
      if (!it) continue;
      if (unsure && priceRow(r)) it.uncertain = true;
      items.push(it);
      if (numToks.length === 1) single = it;
    }
    return { items, rd, sums };
  }

  /* ---------- 방법 2: 이어진 글자 (갤럭시 텍스트 추출처럼 표 전체가 한 줄로 오는 경우) ---------- */
  const STOP_WORDS = ["소계", "합계", "총액", "총상품금액", "총금액", "부가세", "과세", "면세", "물품가액", "공급가액", "받을금액", "결제금액", "청구금액", "카드결제", "받은금액", "거스름돈"];
  const HEAD_TOK = /^(상품명?|품명|품목|단가|수량|금액|가격|단위|코드|바코드|제약사|제조사|상품명\/제약사)$/;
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
      if (!hasLetters(name) && !(nums && oneLetter(splitSpec(name).name))) continue;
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
          if (/^(합계|총액)/.test(w) && RE.otherSum.test(c)) continue;
          if (tier === 2 && RE.notPay.test(c)) continue;              // "신용카드 10,000원 적립예정"
          const re = new RegExp(spaced(w) + "\\s*[:：]?\\s*(-?\\d[\\d,.]*)?", "g");
          let m;
          while ((m = re.exec(line))) {
            let v = m[1] ? parseMoney(m[1]) : null;
            // "소 계:" 다음 줄에 금액만 있는 경우
            if (v == null && line.slice(m.index + m[0].length).trim() === "" && /^\s*-?\d[\d,.]*\s*$/.test(texts[i + 1] || "")) v = parseMoney(texts[i + 1]);
            if (v != null && v >= 10) out.push({ v, tier, kind: tier !== 2 ? "" : w === "현금결제금액" ? "cash" : "card" });
            if (m[0].length === 0) re.lastIndex++;
          }
        }
      }
    });
    return out;
  }

  /* ---------- 온라인 결제의 카드영수증 (항목 이름과 값이 한 줄씩) ---------- */
  const CARD_KEY = /^(상품주문번호|주문번호|판매자|사업[자장]|대표자|전화|주소|가맹점|금액|승인|공급가|부가세|합계|봉사료|거래|결제|카드|할부)/;
  function cardSlip(texts, compact) {
    const i = compact.findIndex(c => /^상품명:?[^:]{2,}/.test(c));
    const table = texts.some(t => { const n = t.split(/\s+/).filter(isNumTok); return n.length >= 3 && deriveNumbers(n.slice(-3)).ok; });
    if (i < 0 || table || !compact.some(c => /^승인금액/.test(c)) || !compact.some(c => /^(판매자상호|가맹점명)/.test(c))) return null;
    let name = texts[i].replace(/^\s*상\s*품\s*명\s*[:：]?\s*/, "");
    for (let j = i + 1; j < Math.min(i + 4, texts.length) && !CARD_KEY.test(compact[j]); j++) name += " " + texts[j].trim();
    const valueOf = re => { const l = texts.find(t => re.test(t)); return l ? l.replace(re, "").replace(/\(주\)|㈜|주식회사/g, "").trim() : ""; };
    return { name: name.replace(/\s+/g, " ").trim(), store: valueOf(/^\s*판매자\s*상호\s*[:：]?\s*/) || valueOf(/^\s*가맹점명\s*[:：]?\s*/) };
  }

  /* ---------- 전체 해석 ---------- */
  function parseReceipt(input) {
    const lines = (input || []).map(l => typeof l === "string" ? { text: l, conf: 100 } : { text: String(l.text || ""), conf: l.conf == null ? 100 : l.conf })
      .map(l => ({ text: normalizeLine(l.text), conf: l.conf }))
      .filter(l => l.text.trim());
    const texts = lines.map(l => l.text), compact = texts.map(t => t.replace(/\s+/g, "")), confs = lines.map(l => l.conf);
    const all = texts.join("\n");

    const date = findDate(all), time = findTime(all);

    // 상품 구간: 머리글(상품명·단가·수량·금액) 다음부터 첫 합계·과세 줄 앞까지
    let head = -1;
    for (let i = 0; i < compact.length; i++) {
      const hits = new Set(compact[i].match(RE.headerWord) || []);
      if (hits.size >= 2) { head = i; break; }
    }
    const { store, branch } = findStore(head > 0 ? texts.slice(0, head) : texts);   // 품목 이름을 상호로 보지 않게 표 위에서만 찾는다
    let start = head + 1;
    if (head < 0) {
      start = 0;
      const half = Math.ceil(compact.length / 2);
      for (let i = 0; i < half; i++) if (RE.headerInfo.test(compact[i]) || DATE_RE.test(texts[i]) || TIME_RE.test(texts[i])) start = i + 1;
    }
    let end = compact.length;
    for (let i = start; i < compact.length; i++) {
      if (RE.otherSum.test(compact[i])) continue;
      if (RE.totalStrong.test(compact[i]) || RE.totalWeak.test(compact[i]) || RE.totalSub.test(compact[i]) || RE.tax.test(compact[i]) || RE.partSum.test(texts[i])) { end = i; break; }
    }

    // 합계 아래쪽의 할인 줄과 결제수단 줄
    const after = [], afterSum = [], pays = { card: [], cash: [], gift: [] };
    for (let i = end; i < compact.length; i++) {
      const c = compact[i], v = Math.abs(lastMoney(texts[i]) || 0);
      if (!v) continue;
      if (RE.discountSum.test(c)) afterSum.push(v);
      else if (RE.afterDiscount.test(c) && !RE.notReceiptDiscount.test(c)) after.push(v);
      if (!RE.notPay.test(c) && !/할인|에누리|쿠폰/.test(c)) {
        const kind = /상품권/.test(c) ? "gift" : /현금/.test(c) ? "cash" : /카드|승인금액/.test(c) ? "card" : "";
        if (kind) pays[kind].push(v);
      }
    }
    const add = a => a.reduce((x, y) => x + y, 0), same = (x, y) => Math.abs(x - y) < 1;

    // 품목을 더한 값을 영수증의 최종 금액과 맞춰 본다. 결제금액이 있으면 결제금액, 없으면 합계가 기준이고
    // 소계는 다른 것이 없을 때만 쓴다. 소계와 맞는다고 '맞음'으로 하면 빠진 할인을 놓친다.
    // 합계 아래의 할인은 품목에서 이미 뺀 할인을 다시 적은 것일 수 있어서, 금액이 맞을 때만 전체 할인으로 뺀다.
    const cands = totalCandidates(texts);
    const has = (v, ...tiers) => cands.some(c => tiers.includes(c.tier) && same(c.v, v));
    function settle(r) {
      const used = add(r.items.map(it => it.discount || 0));
      const sum = add(r.items.map(it => (it.amount || 0) - (it.discount || 0))) - r.rd;
      const top = [0, 1, 2, 3, 4].find(t => cands.some(c => c.tier === t)), finals = cands.filter(c => c.tier === top).map(c => c.v);
      const fits = v => finals.some(f => same(f, v)), offs = [add(after), ...after, ...afterSum, ...(r.sums || [])].filter(Boolean);
      // 결제수단이 다른 금액들(카드·현금·상품권)을 더하면 v가 되는가. 같은 카드 금액이 '신용카드'와 '승인금액'으로 두 번
      // 적힌 것을 두 번 낸 것으로 보지 않도록, 수단이 다른 것끼리만 더한다. '결제금액'은 나눠 낸 것의 한쪽일 수 있다.
      const paidWith = v => {
        const { card, cash, gift } = pays, sum2 = (x, y) => x.flatMap(a => y.map(b => a + b)), cc = sum2(card, cash);
        const mixes = [...cc, ...sum2(card, gift), ...sum2(cash, gift), ...sum2(cc, gift)];
        // 결제금액이 아래 결제수단들의 합이면 낸 돈 전부다: 나눠 낸 것의 한쪽으로 보고 또 더하지 않는다
        const f = top === 0 ? finals.filter(a => !mixes.some(t => same(t, a))) : [];
        return [...mixes, ...sum2(f, gift),
          ...f.flatMap(a => [...card, ...cash].filter(b => !same(a, b)).map(b => a + b))].some(t => same(t, v));
      };
      if (r.items.length) {
        const again = off => [used, r.rd, used + r.rd].some(v => same(v, off));   // 품목에서 이미 뺀 할인을 아래에 다시 적은 것
        // 적힌 할인을 빼면 결제금액과 꼭 맞는다
        if (top === 0) for (const off of offs) if (!again(off) && fits(sum - off)) return { ok: true, total: sum - off, rd: r.rd + off };
        if (paidWith(sum) && finals.every(f => f <= sum)) return { ok: true, total: sum, rd: r.rd };
        for (const off of offs) if (fits(sum - off) && !(again(off) && has(sum, 0, 1))) return { ok: true, total: sum - off, rd: r.rd + off };
        // 할인 전 합계 아래에 할인과 승인금액이 있으면 승인금액(나눠 냈으면 그 합)이 낸 돈이다
        for (const off of offs) {
          const before = has(sum, 0, 1) && finals.every(f => same(f, sum));
          if (!again(off) && ((before && has(sum - off, 2)) || ((before || top === 2) && paidWith(sum - off)))) return { ok: true, total: sum - off, rd: r.rd + off };
        }
        if (fits(sum)) return { ok: true, total: sum, rd: r.rd };
        // 합계와 카드 금액이 모두 품목과 맞으면, 혼자 더 큰 결제금액은 잘못 읽은 것이다
        if (top === 0 && has(sum, 1) && has(sum, 2) && finals.every(f => f > sum)) return { ok: true, total: sum, rd: r.rd };
        // 카드 두 장으로 나눠 낸 경우
        const cards = [...new Set(cands.filter(c => c.tier === 2 && c.kind === "card").map(c => c.v))];
        if (top === 2 && cards.length > 1 && same(add(cards), sum)) return { ok: true, total: sum, rd: r.rd };
      }
      return { ok: false, total: finals.length && top < 4 ? finals[0] : null, rd: r.rd + add(after.filter(v => !same(v, used))) };
    }

    // 두 가지 방법으로 품목을 뽑고, 합계와 맞는 쪽을 쓴다.
    const how = { maker: head >= 0 && /제[약조]사/.test(compact[head]) };
    let byLine = itemsByLines(texts, compact, confs, start, end, how);
    const flow = texts.slice(head >= 0 ? head : start), street = flow.some(t => RE.street.test(t));
    let byStream = itemsByStream(flow.join(" "));
    let sl = settle(byLine);
    let ss = settle(byStream);
    // 합계가 안 맞을 때만 다르게 읽어 보고, 그래서 맞으면 그쪽을 쓴다
    const retry = more => { if (sl.ok) return; const alt = itemsByLines(texts, compact, confs, start, end, { ...how, ...more }), sa = settle(alt); if (sa.ok) { byLine = alt; sl = sa; } };
    const dc = compact.slice(start, end).some(c => /D\.?C\.?\d/i.test(c));
    if (dc) retry({ dcItem: true });
    if (street) {
      retry({ noStreet: true });
      if (dc) retry({ dcItem: true, noStreet: true });
      if (!ss.ok) { const alt = itemsByStream(flow.filter(t => !RE.street.test(t)).join(" ")), sa = settle(alt); if (sa.ok) { byStream = alt; ss = sa; } }
    }
    // 이름이 깨진 합계 줄("산품 l 액 138,100")이 마지막 품목으로 들어왔으면 뺀다: 금액 하나뿐인 줄이고, 이름에 합계의
    // 글자가 남아 있고, 그 금액이 나머지 품목의 합이면서 영수증 합계와도 같을 때만
    if (!sl.ok && byLine.items.length >= 3) {
      const last = byLine.items[byLine.items.length - 1], rest = { ...byLine, items: byLine.items.slice(0, -1) }, sr = settle(rest);
      if (sr.ok && last.unitPrice == null && !last.discount && /[합계총액]/.test(last.raw) && same(last.amount, sr.total) && has(sr.total, 0, 1)) { byLine.items = rest.items; sl = sr; }
    }
    // "원"이 안 읽힌 요약 줄("일반의약품 5,000")이 끝에 품목으로 들어왔으면, 빼야 합계가 맞을 때만 뺀다
    if (!sl.ok) {
      const med = it => it.unitPrice == null && !it.discount && /^(조제|일반)의약품:?$/.test(it.raw.replace(/\s+/g, ""));
      let k = byLine.items.length;
      while (k > 1 && med(byLine.items[k - 1])) k--;
      const rest = { ...byLine, items: byLine.items.slice(0, k) }, sr = k < byLine.items.length && settle(rest);
      if (sr && sr.ok) { byLine = rest; sl = sr; }
    }
    let use = byLine, res = sl;
    if (!sl.ok && (ss.ok || (byLine.items.length <= 1 && byStream.items.length >= 2))) { use = byStream; res = ss; }
    const total = res.total;
    // 온라인 결제의 카드영수증: 표가 없고 "상품명 …"과 승인금액만 있다
    const card = head < 0 && !sl.ok && cardSlip(texts, compact);
    const paidCard = card && (cands.find(c => c.tier === 0) || cands.find(c => c.tier === 2) || {}).v;   // 할인 전 합계가 아니라 낸 돈
    if (paidCard) {
      const it = { ...makeItem(card.name, { unit: paidCard, qty: 1, amount: paidCard, ok: true }, "", 100), name: card.name, spec: "" };
      return { store: card.store || store, branch: "", date, time, total: paidCard, receiptDiscount: 0, items: [it], lineCount: lines.length, method: "card" };
    }

    return { store, branch, date, time, total, receiptDiscount: res.rd, items: use.items, lineCount: lines.length, method: use === byStream ? "stream" : "line" };
  }

  const api = { normName, normSpec, pkey, dice, words, similarity, suggestProducts, parseReceipt, splitSpec, parseMoney, parseQty, findDate, findTime, findStore };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.ReceiptParse = api;
})(typeof window !== "undefined" ? window : this);
