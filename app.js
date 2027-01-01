const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = n => ((n || 0) / 100).toLocaleString('zh-TW', { maximumFractionDigits: 2 });
const signed = n => `<span class="${n < 0 ? 'neg' : 'pos'}">${n > 0 ? '+' : ''}${money(n)}</span>`;
const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const KINDS = { expense: '支出', income: '收入', transfer: '轉帳/繳卡費', buy: '買進', sell: '賣出', open: '開帳餘額' };

let S = { records: defaults(), dirty: {}, seq: 0, url: '', token: '', rate: '' };
Object.keys(S.records).forEach(k => S.dirty[k] = 1);
let tab = 'add', form = { kind: 'expense', date: today() }, editing = null, fromInbox = null;
let month = today().slice(0, 7), query = '', syncMsg = '', syncing = false, db;

// ---- 本機儲存 (IndexedDB) ----
const openDB = () => new Promise((ok, no) => {
  const r = indexedDB.open('ledger', 1);
  r.onupgradeneeded = () => r.result.createObjectStore('kv');
  r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
});
const load = () => new Promise(ok => { const r = db.transaction('kv').objectStore('kv').get('S'); r.onsuccess = () => ok(r.result); r.onerror = () => ok(); });
const save = () => new Promise((ok, no) => {
  const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(S, 'S');
  t.oncomplete = ok; t.onerror = t.onabort = () => { alert('本機儲存失敗'); no(t.error); };
});
async function put(...recs) {
  for (const r of recs) {
    r.updated = Math.max(Date.now(), (S.records[r.id]?.updated || 0) + 1);
    S.records[r.id] = r; S.dirty[r.id] = 1;
  }
  await save(); sync();
}

// ---- 同步 ----
async function api(body) {
  const res = await fetch(S.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify({ token: S.token, ...body }) });
  const j = await res.json();
  if (!j.ok) throw new Error(j.error);
  return j;
}
async function sync() {
  if (syncing || !S.url || !S.token) return status();
  if (!navigator.onLine) return status();
  syncing = true; syncMsg = '同步中…'; status();
  let again = false;
  try {
    const changes = Object.keys(S.dirty).map(id => S.records[id]);
    const sent = Object.fromEntries(changes.map(r => [r.id, r.updated]));
    const j = await api({ action: 'sync', changes, since: S.seq });
    for (const id in sent) if (S.records[id].updated === sent[id]) delete S.dirty[id];
    for (const r of j.records) if (!S.dirty[r.id] || r.updated > S.records[r.id].updated) { S.records[r.id] = r; delete S.dirty[r.id]; }
    S.seq = j.seq; await save();
    syncMsg = '已同步 ' + new Date().toLocaleTimeString('zh-TW', { hour: '2-digit', minute: '2-digit' });
    again = Object.keys(S.dirty).length > 0;
    // 輸入中不重畫，避免打到一半被清掉
    if (!['INPUT', 'SELECT'].includes(document.activeElement?.tagName)) { keep(); render(); }
  } catch (e) { syncMsg = '同步失敗：' + e.message; }
  syncing = false; status();
  if (again) sync();
}
function status() {
  const n = Object.keys(S.dirty).length;
  $('#status').textContent = !S.url ? '尚未連接 Google（資料只在這支手機）'
    : !navigator.onLine ? `離線中・待上傳 ${n} 筆` : (n ? `待上傳 ${n} 筆・` : '') + syncMsg;
}
async function quotes() {
  const syms = accts(a => a.kind === 'invest' && a.sym).map(a => a.sym);
  const j = await api({ action: 'quotes', symbols: syms });
  const recs = [];
  for (const a of accts(a => a.kind === 'invest' && a.sym))
    if (j.prices[a.sym] > 0) recs.push({ id: 'p_' + a.id, type: 'price', price: j.prices[a.sym], at: today() });
  if (j.rate > 0) S.rate = String(j.rate);
  await put(...recs); await save(); render();
  const miss = syms.filter(s => !(j.prices[s] > 0));
  if (miss.length) alert('查不到：' + miss.join('、') + '\n請手動輸入價格');
}

// ---- 共用 ----
const ORDER = ['cash', 'bank', 'ecard', 'invest', 'card', 'cat', 'sys'];
const accts = fn => Object.values(S.records).filter(r => r.type === 'acct' && !r.deleted && fn(r))
  .sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind) || a.id.localeCompare(b.id, 'en', { numeric: true }));
const txs = () => Object.values(S.records).filter(r => r.type === 'tx' && !r.deleted).sort((a, b) => b.date.localeCompare(a.date) || b.created - a.created);
const inbox = () => Object.values(S.records).filter(r => r.type === 'inbox' && !r.deleted && r.status !== 'done');
const name = id => S.records[id]?.name || '?';
const money_ = a => a.kind !== 'invest' && a.atype !== 'expense' && a.atype !== 'income' && a.atype !== 'equity';

function field(key, label, attrs = 'inputmode="decimal"') {
  return `<label>${label}</label><input data-f="${key}" value="${esc(form[key])}" ${attrs}>`;
}
function pick(key, label, list) {
  if (!list.some(a => a.id === form[key])) form[key] = list[0]?.id || '';
  return `<label>${label}</label><select data-f="${key}" data-re>${list.length ? '' : '<option value="">（請先到「帳戶」新增）</option>'}` +
    list.map(a => `<option value="${a.id}" ${a.id === form[key] ? 'selected' : ''}>${esc(a.name)}${a.cur === 'USD' ? ' (USD)' : ''}</option>`).join('') + '</select>';
}
const keep = () => document.querySelectorAll('[data-f]').forEach(e => form[e.dataset.f] = e.value);

// ---- 畫面 ----
const views = {
  add() {
    const k = form.kind, cash = accts(money_), funds = cash.filter(a => a.kind !== 'card'), stocks = accts(a => a.kind === 'invest');
    const usd = id => S.records[id]?.cur === 'USD';
    const rateBox = () => { form.rate ||= S.rate; return field('rate', '美元匯率'); };
    let h = '';
    if (k === 'expense') {
      h = pick('cat', '分類（借）', accts(a => a.atype === 'expense')) + pick('from', '付款帳戶（貸）', cash);
      h += field('amount', usd(form.from) ? '金額 USD' : '金額');
    } else if (k === 'income') {
      h = pick('to', '存入帳戶（借）', funds) + pick('cat', '收入分類（貸）', accts(a => a.atype === 'income' && a.kind === 'cat'));
      h += field('amount', usd(form.to) ? '金額 USD' : '金額') + (usd(form.to) ? rateBox() : '');
    } else if (k === 'transfer') {
      h = pick('from', '轉出（貸）', cash) + pick('to', '轉入（借）／繳卡費選信用卡', cash);
      h += field('amount', usd(form.from) ? '轉出金額 USD' : '金額');
      if (usd(form.from) !== usd(form.to)) h += field('amount2', usd(form.to) ? '實際換得 USD' : '實際換得台幣');
    } else if (k === 'buy') {
      h = pick('stock', '股票／基金', stocks) + pick('from', '付款帳戶', funds) + field('qty', '股數／單位數');
      h += field('amount', usd(form.from) ? '付款總額 USD（含手續費）' : '付款總額 台幣（含手續費）');
      if (usd(form.stock) && !usd(form.from)) { h += field('amount2', '成交美元金額（可空白，依匯率換算）') + rateBox(); }
    } else if (k === 'sell') {
      h = pick('stock', '股票／基金', stocks) + pick('to', '收款帳戶', funds);
      h += `<small>持有 ${balances(S.records, editing)[form.stock]?.qty || 0}</small>` + field('qty', '賣出股數／單位數');
      h += field('amount', usd(form.to) ? '實收 USD（扣除費稅）' : '實收台幣（扣除費稅）') + (usd(form.to) ? rateBox() : '');
    } else {
      h = pick('acct', '帳戶', accts(a => a.atype === 'asset' || a.atype === 'liability'));
      const a = S.records[form.acct];
      if (a?.kind === 'invest') h += field('qty', '股數／單位數');
      if (a?.cur === 'USD') h += field('amount2', a.kind === 'invest' ? '成本 USD' : '餘額 USD');
      h += field('amount', a?.kind === 'invest' || a?.cur === 'USD' ? '台幣成本' : a?.atype === 'liability' ? '目前欠款' : '目前餘額');
    }
    return `<div class="card"><div class="seg">${Object.entries(KINDS).map(([x, n]) => `<button data-act="kind" data-id="${x}" class="${x === k ? 'on' : ''}">${n}</button>`).join('')}</div>
      ${fromInbox ? `<small>通知原文：${esc(S.records[fromInbox].text)}</small>` : ''}
      ${field('date', '日期', 'type="date"')}${h}${field('memo', '備註', '')}
      <button class="pri" data-act="save">${editing ? '儲存修改' : '記一筆'}</button>
      ${editing || fromInbox ? '<button class="pri" style="background:var(--mute)" data-act="cancel">取消</button>' : ''}</div>`;
  },
  inbox() {
    const list = inbox().sort((a, b) => b.at.localeCompare(a.at));
    return `<div class="card"><h2>待確認的刷卡通知</h2>${list.map(r => `<div class="row"><span>${esc(r.text)}<small>${esc(new Date(r.at).toLocaleString('zh-TW'))} ${esc(r.app)}</small></span>
      <span><button data-act="take" data-id="${r.id}">入帳</button> <button data-act="drop" data-id="${r.id}">略過</button></span></div>`).join('') || '<small>目前沒有</small>'}</div>`;
  },
  list() {
    return `<div class="card"><input id="q" placeholder="搜尋備註、帳戶、日期、金額" value="${esc(query)}"><div id="rows">${rows()}</div></div>`;
  },
  acct() {
    const b = balances(S.records), at = id => b[id] || { amt: 0, fx: 0, qty: 0 }, rate = Number(S.rate);
    let assets = 0, debts = 0, cost = 0, value = 0;
    const cashRows = [], stockRows = [], debtRows = [];
    for (const a of accts(a => a.atype === 'asset' || a.atype === 'liability')) {
      const x = at(a.id), edit = `data-act="editAcct" data-id="${a.id}"`;
      if (a.atype === 'liability') {
        debts -= x.amt; debtRows.push(`<div class="row" ${edit}><span>${esc(a.name)}</span><span>${money(-x.amt)}</span></div>`);
      } else if (a.kind === 'invest') {
        const p = S.records['p_' + a.id], ok = p && (a.cur !== 'USD' || rate > 0);
        const mv = x.qty === 0 ? 0 : ok ? Math.round(x.qty * p.price * (a.cur === 'USD' ? rate : 1) * 100) : x.amt;
        assets += mv; cost += x.amt; value += mv;
        const pl = mv - x.amt;
        stockRows.push(`<div class="row"><span ${edit}>${esc(a.name)}<small>${x.qty} 股/單位・成本 ${money(x.amt)}${a.cur === 'USD' ? `（US$${money(x.fx)}）` : ''}<br>${p ? `價格 ${p.price} ${a.cur}（${p.at}）` : '尚無價格，暫以成本計'}</small></span>
          <span>${money(mv)}<small>${signed(pl)}${x.amt ? ` (${(pl / x.amt * 100).toFixed(1)}%)` : ''}</small><button data-act="price" data-id="${a.id}">改價</button></span></div>`);
      } else {
        const mv = a.cur === 'USD' && rate > 0 ? Math.round(x.fx * rate) : x.amt;
        assets += mv;
        cashRows.push(`<div class="row" ${edit}><span>${esc(a.name)}${a.cur === 'USD' ? `<small>US$${money(x.fx)}・成本 ${money(x.amt)}</small>` : ''}</span><span>${money(mv)}${a.cur === 'USD' && rate > 0 ? `<small>${signed(mv - x.amt)}</small>` : ''}</span></div>`);
      }
    }
    return `<div class="card"><div class="row"><span>總資產（市值）</span><span>${money(assets)}</span></div><div class="row"><span>總負債</span><span>${money(debts)}</span></div><div class="row"><b>淨值</b><b>${money(assets - debts)}</b></div></div>
      <div class="card"><h2>現金・銀行・悠遊卡</h2>${cashRows.join('')}</div>
      <div class="card"><h2>股票・基金　未實現損益 ${signed(value - cost)}</h2>${stockRows.join('') || '<small>尚未新增</small>'}
        <label>美元匯率</label><input id="rate" inputmode="decimal" value="${esc(S.rate)}">
        ${S.url ? '<button class="pri" data-act="quotes">更新股價與匯率</button>' : ''}</div>
      <div class="card"><h2>信用卡（欠款）</h2>${debtRows.join('') || '<small>尚未新增</small>'}</div>
      <div class="card"><h2>新增帳戶／分類</h2><label>類型</label><select id="nk"><option value="bank">銀行帳戶</option><option value="card">信用卡</option><option value="stock">股票</option><option value="fund">基金</option><option value="cash">現金</option><option value="ecard">電子票證</option><option value="expense">支出分類</option><option value="income">收入分類</option></select>
        <label>名稱</label><input id="nn"><label>幣別（股票/銀行/現金）</label><select id="nc"><option>TWD</option><option>USD</option></select>
        <label>股票代號（台股 TPE:2330、美股 NASDAQ:AAPL，基金留空）</label><input id="ns" autocapitalize="characters">
        <label>通知辨識字（信用卡用，例如末四碼或銀行名）</label><input id="ny">
        <button class="pri" data-act="newAcct">新增</button><small>點上面的帳戶可改名稱、代號、辨識字</small></div>`;
  },
  report() {
    const sum = {};
    for (const t of txs()) if (t.date.startsWith(month)) for (const l of t.lines) {
      const a = S.records[l.acct]; if (a.atype === 'expense' || a.atype === 'income') sum[l.acct] = (sum[l.acct] || 0) + l.amt;
    }
    const part = type => Object.entries(sum).filter(([id, v]) => S.records[id].atype === type && v).map(([id, v]) => [id, type === 'income' ? -v : v]).sort((a, b) => b[1] - a[1]);
    const ex = part('expense'), inc = part('income'), tot = l => l.reduce((s, x) => s + x[1], 0);
    const color = i => `hsl(${(i * 67 + 160) % 360} 60% 50%)`;
    let acc = 0;
    const te = tot(ex), pie = ex.filter(x => x[1] > 0).map((x, i) => `${color(i)} ${acc / te * 360}deg ${(acc += x[1]) / te * 360}deg`).join(',');
    const line = (x, i) => `<div class="row"><span>${i == null ? '' : `<span style="color:${color(i)}">●</span> `}${esc(name(x[0]))}</span><span>${money(x[1])}</span></div>`;
    return `<div class="card"><input type="month" id="month" value="${month}"><div class="row"><span>收入</span><span>${money(tot(inc))}</span></div><div class="row"><span>支出</span><span>${money(te)}</span></div><div class="row"><b>結餘</b><b>${signed(tot(inc) - te)}</b></div></div>
      <div class="card"><h2>支出分類</h2>${te > 0 ? `<div class="pie" style="background:conic-gradient(${pie})"></div>` : ''}${ex.map((x, i) => line(x, i)).join('') || '<small>本月沒有支出</small>'}</div>
      <div class="card"><h2>收入分類</h2>${inc.map(x => line(x)).join('') || '<small>本月沒有收入</small>'}</div>`;
  },
  set() {
    return `<div class="card"><h2>Google 連線</h2><label>Apps Script 網址（/exec 結尾）</label><input id="url" value="${esc(S.url)}" autocapitalize="off"><label>密鑰</label><input id="token" type="password" value="${esc(S.token)}">
      <button class="pri" data-act="connect">儲存並同步</button></div>
      <div class="card"><h2>備份</h2><button class="pri" data-act="csv">匯出 CSV（全部分錄）</button></div>`;
  },
};
function rows() {
  const q = query.trim().toLowerCase();
  return txs().map(t => {
    const dr = t.lines.filter(l => l.amt > 0), cr = t.lines.filter(l => l.amt < 0);
    const total = dr.reduce((s, l) => s + l.amt, 0);
    const text = `${t.date} ${t.memo} ${t.lines.map(l => name(l.acct)).join(' ')} ${total / 100}`.toLowerCase();
    if (q && !text.includes(q)) return '';
    return `<div class="row" data-act="edit" data-id="${t.id}"><span>${esc(t.memo || KINDS[t.kind])}<small>${t.date}<br>借 ${esc(dr.map(l => name(l.acct)).join('、'))}／貸 ${esc(cr.map(l => name(l.acct)).join('、'))}</small></span><span>${money(total)}<small><button data-act="del" data-id="${t.id}">刪除</button></small></span></div>`;
  }).join('') || '<small>沒有資料</small>';
}
function render() {
  const n = inbox().length;
  $('#view').innerHTML = views[tab]();
  $('#nav').innerHTML = Object.entries({ add: '記帳', inbox: '待確認' + (n ? `(${n})` : ''), list: '明細', acct: '帳戶', report: '報表', set: '設定' })
    .map(([k, v]) => `<button data-act="tab" data-id="${k}" class="${k === tab ? 'on' : ''}">${v}</button>`).join('');
  status();
}
const reset = kind => { form = { kind: kind || 'expense', date: today() }; editing = fromInbox = null; };

const actions = {
  tab(id) { tab = id; },
  kind(id) { keep(); form = { kind: id, date: form.date, memo: form.memo, amount: form.amount, from: form.from }; },
  cancel() { reset(); },
  async save() {
    keep();
    if (!form.date) throw new Error('請選日期');
    const lines = buildLines(form.kind, form, S.records, S.rate, editing);
    const old = editing && S.records[editing];
    const recs = [{ id: editing || uid('t'), type: 'tx', kind: form.kind, date: form.date, memo: form.memo || '', created: old ? old.created : Date.now(), f: { ...form }, lines }];
    if (fromInbox) recs.push({ ...S.records[fromInbox], status: 'done' });
    const kind = form.kind, wasEdit = editing || fromInbox;
    await put(...recs); reset(kind);
    if (wasEdit) tab = 'list'; else alert('已記帳');
  },
  edit(id) { const t = S.records[id]; reset(); form = { ...t.f }; editing = id; tab = 'add'; },
  async del(id) { if (confirm('刪除這筆？')) await put({ ...S.records[id], deleted: true }); },
  take(id) {
    const r = S.records[id], p = parseNotice(r.text, accts(a => a.kind === 'card'));
    reset(); fromInbox = id; tab = 'add';
    Object.assign(form, { date: today(new Date(r.at)), amount: p.amount, from: p.from || accts(a => a.kind === 'card')[0]?.id, memo: '' });
    if (p.foreign) alert('這筆含外幣，請填入帳單的台幣金額');
  },
  async drop(id) { if (confirm('略過這則通知？')) await put({ ...S.records[id], status: 'done' }); },
  async newAcct() {
    const k = $('#nk').value, n = $('#nn').value.trim();
    if (!n) throw new Error('請輸入名稱');
    const cat = k === 'expense' || k === 'income', invest = k === 'stock' || k === 'fund';
    await put({ id: uid('a_'), type: 'acct', name: n, atype: cat ? k : k === 'card' ? 'liability' : 'asset', kind: cat ? 'cat' : invest ? 'invest' : k,
      cur: cat || k === 'card' || k === 'ecard' ? 'TWD' : $('#nc').value, sym: invest ? $('#ns').value.trim().toUpperCase() : '', key: $('#ny').value.trim() });
  },
  async editAcct(id) {
    const a = S.records[id], n = prompt('名稱', a.name); if (!n) return;
    const r = { ...a, name: n };
    if (a.kind === 'invest') r.sym = (prompt('股票代號（基金留空）', a.sym) ?? a.sym).trim().toUpperCase();
    if (a.kind === 'card') r.key = prompt('通知辨識字', a.key || '') ?? a.key;
    await put(r);
  },
  async price(id) {
    const a = S.records[id], v = Number(prompt(`目前價格／淨值（${a.cur}）`));
    if (v > 0) await put({ id: 'p_' + id, type: 'price', price: v, at: today() });
  },
  quotes,
  async connect() { S.url = $('#url').value.trim(); S.token = $('#token').value.trim(); S.seq = 0; Object.keys(S.records).forEach(k => S.dirty[k] = 1); await save(); await sync(); },
  csv() {
    const cell = v => { v = String(v); if (/^[=+\-@]/.test(v) && isNaN(v)) v = "'" + v; return `"${v.replace(/"/g, '""')}"`; };
    const out = [['日期', '備註', '帳戶', '借方', '貸方', '美元', '股數']];
    for (const t of txs()) for (const l of t.lines) out.push([t.date, t.memo, name(l.acct), l.amt > 0 ? l.amt / 100 : '', l.amt < 0 ? -l.amt / 100 : '', l.fx ? l.fx / 100 : '', l.qty || '']);
    const url = URL.createObjectURL(new Blob(['\ufeff' + out.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: `ledger-${today()}.csv` }); a.click();
  },
};
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]'); if (!el) return;
  try { await actions[el.dataset.act](el.dataset.id); render(); } catch (err) { alert(err.message); }
});
document.addEventListener('change', async e => {
  if (e.target.hasAttribute('data-re')) { keep(); render(); }
  if (e.target.id === 'month') { month = e.target.value || month; render(); }
  if (e.target.id === 'rate') { S.rate = e.target.value.trim(); await save(); render(); }
});
document.addEventListener('input', e => { if (e.target.id === 'q') { query = e.target.value; $('#rows').innerHTML = rows(); } });
addEventListener('online', sync);
addEventListener('offline', status);
document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
setInterval(() => { if (!document.hidden && Object.keys(S.dirty).length) sync(); }, 30000);

(async () => {
  db = await openDB();
  const old = await load(); if (old) S = old; else await save();
  navigator.storage?.persist?.();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
  render(); sync();
})();
