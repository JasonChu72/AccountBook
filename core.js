// 帳務核心：金額一律以「分」的整數儲存；分錄 amt>0 為借方、amt<0 為貸方
const C = s => Math.round(Number(String(s ?? '').replace(/,/g, '') || 0) * 100);
const Q = n => Math.round(n * 1e6) / 1e6;

function balances(records, skipId) {
  const b = {};
  for (const r of Object.values(records)) {
    if (r.type !== 'tx' || r.deleted || r.id === skipId) continue;
    for (const l of r.lines) {
      const x = b[l.acct] ||= { amt: 0, fx: 0, qty: 0 };
      x.amt += l.amt; x.fx += l.fx || 0; x.qty = Q(x.qty + (l.qty || 0));
    }
  }
  return b;
}

// 由表單產生分錄。f 的金額都是使用者輸入的原始字串
function buildLines(kind, f, records, rate, skipId) {
  const bal = balances(records, skipId);
  const get = id => { const a = records[id]; if (!a || a.type !== 'acct') throw new Error('請選擇帳戶'); return a; };
  const of = id => bal[id] || { amt: 0, fx: 0, qty: 0 };
  const need = (v, name) => { const n = C(v); if (!(n > 0)) throw new Error('請輸入' + name); return n; };
  const usd = a => a.cur === 'USD';
  const rt = () => { const n = Number(f.rate || rate); if (!(n > 0)) throw new Error('請輸入美元匯率'); return n; };
  // 從美元帳戶付出：用該帳戶的平均帳面匯率
  const out = (a, fx) => {
    const x = of(a.id);
    if (x.fx <= 0 || fx > x.fx) throw new Error(a.name + ' 美元餘額不足');
    return fx === x.fx ? x.amt : Math.round(x.amt * fx / x.fx);
  };
  const L = (acct, amt, extra) => ({ acct, amt, ...extra });
  let lines;

  if (kind === 'expense') {
    const p = get(f.from), c = get(f.cat);
    const v = need(f.amount, '金額'), twd = usd(p) ? out(p, v) : v;
    lines = [L(c.id, twd), L(p.id, -twd, usd(p) ? { fx: -v } : {})];
  } else if (kind === 'income') {
    const p = get(f.to), c = get(f.cat);
    const v = need(f.amount, '金額'), twd = usd(p) ? Math.round(v * rt()) : v;
    lines = [L(p.id, twd, usd(p) ? { fx: v } : {}), L(c.id, -twd)];
  } else if (kind === 'transfer') {
    const a = get(f.from), b = get(f.to);
    if (a.id === b.id) throw new Error('轉出與轉入不可相同');
    const v = need(f.amount, '轉出金額');
    if (usd(a) && usd(b)) {
      const twd = out(a, v);
      lines = [L(b.id, twd, { fx: v }), L(a.id, -twd, { fx: -v })];
    } else if (usd(a)) {
      const got = need(f.amount2, '轉入台幣金額'), cost = out(a, v);
      lines = [L(b.id, got), L(a.id, -cost, { fx: -v })];
      if (got !== cost) lines.push(L('i_fx', cost - got));
    } else if (usd(b)) {
      lines = [L(b.id, v, { fx: need(f.amount2, '轉入美元金額') }), L(a.id, -v)];
    } else lines = [L(b.id, v), L(a.id, -v)];
  } else if (kind === 'buy') {
    const s = get(f.stock), p = get(f.from), q = Q(Number(f.qty));
    if (!(q > 0)) throw new Error('請輸入股數/單位數');
    const v = need(f.amount, '付款總額');
    if (usd(p) && !usd(s)) throw new Error('台幣標的請用台幣帳戶付款');
    let twd = v, fx;
    if (usd(p)) { twd = out(p, v); fx = v; }
    else if (usd(s)) fx = C(f.amount2) || Math.round(v / rt());
    lines = [L(s.id, twd, { qty: q, ...(usd(s) ? { fx } : {}) }), L(p.id, -twd, usd(p) ? { fx: -v } : {})];
  } else if (kind === 'sell') {
    const s = get(f.stock), p = get(f.to), q = Q(Number(f.qty)), h = of(s.id);
    if (!(q > 0) || q > h.qty) throw new Error('賣出數量需大於 0 且不超過持有 ' + h.qty);
    const v = need(f.amount, '實收金額');
    if (usd(p) && !usd(s)) throw new Error('台幣標的請用台幣帳戶收款');
    const all = q === h.qty, cost = all ? h.amt : Math.round(h.amt * q / h.qty);
    const costFx = all ? h.fx : Math.round(h.fx * q / h.qty);
    const got = usd(p) ? Math.round(v * rt()) : v;
    lines = [L(p.id, got, usd(p) ? { fx: v } : {}), L(s.id, -cost, { qty: -q, ...(usd(s) ? { fx: -costFx } : {}) })];
    if (got !== cost) lines.push(L('i_gain', cost - got));
  } else if (kind === 'open') {
    const a = get(f.acct);
    let twd = need(f.amount, a.kind === 'invest' || usd(a) ? '台幣成本' : '金額'), extra = {};
    if (a.kind === 'invest') {
      extra.qty = Q(Number(f.qty)); if (!(extra.qty > 0)) throw new Error('請輸入股數/單位數');
    }
    if (usd(a)) extra.fx = need(f.amount2, '美元金額');
    if (a.type === 'liability') twd = -twd;
    lines = [L(a.id, twd, extra), L('q_open', -twd)];
  } else throw new Error('未知類型');

  if (lines.reduce((s, l) => s + l.amt, 0) !== 0) throw new Error('借貸不平衡');
  return lines;
}

// 從通知文字猜金額與帳戶（之後依實際範例調整）
function parseNotice(text, accounts) {
  const t = String(text || '');
  const foreign = /USD|US\$|美元|JPY|日圓|EUR|歐元/i.test(t);
  const m = t.match(/(?:NT\$|NTD|TWD|新[臺台]幣|消費金額|刷卡金額|金額)\s*[:：]?\s*(?:NT)?\$?\s*([\d,]+(?:\.\d{1,2})?)/i)
        || t.match(/([\d,]+(?:\.\d{1,2})?)\s*元/);
  const card = accounts.find(a => a.key && a.key.split(/[,，\s]+/).some(k => k && t.includes(k)));
  return { amount: m && !foreign ? m[1].replace(/,/g, '') : '', from: card ? card.id : '', foreign };
}

function defaults() {
  const out = {};
  const add = (id, name, type, kind) => out[id] = { id, type: 'acct', name, atype: type, kind, cur: 'TWD', updated: 0 };
  add('a_cash', '現金', 'asset', 'cash');
  add('a_easy', '悠遊卡', 'asset', 'ecard');
  add('q_open', '期初淨值', 'equity', 'sys');
  ['餐飲', '交通', '日用品', '居住水電', '通訊', '娛樂', '醫療', '服飾', '教育', '保險稅費', '利息手續費', '其他支出']
    .forEach((n, i) => add('e_' + i, n, 'expense', 'cat'));
  ['薪資', '獎金', '利息股利', '其他收入'].forEach((n, i) => add('i_' + i, n, 'income', 'cat'));
  add('i_gain', '投資損益', 'income', 'sys');
  add('i_fx', '匯兌損益', 'income', 'sys');
  return out;
}
if (typeof module !== 'undefined') module.exports = { C, balances, buildLines, parseNotice, defaults };
