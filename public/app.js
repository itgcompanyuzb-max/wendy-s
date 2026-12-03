/* ============ helpers ============ */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NB = ' ';
const money = n => new Intl.NumberFormat('ru-RU').format(Math.round(n)).replace(/\s/g, NB) + NB + "so'm";
const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};
const plural = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
const VERSION = '1.0.0';

const St = {
  token: LS.get('token', null), user: null, menu: null, cart: LS.get('cart', []),
  mode: LS.get('mode', 'delivery'), addrId: LS.get('addrId', null), branchId: LS.get('branchId', null),
  addresses: [], cards: [], orders: [], promo: LS.get('promo', null),
  cat: null, q: '', searchOpen: false, promoOpen: false,
  pay: 'card', pickupTime: 'asap', pickupMethod: 'tray', map: null,
};

async function api(path, opts = {}) {
  const r = await fetch('/api' + path, {
    method: opts.method || (opts.body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(St.token ? { Authorization: 'Bearer ' + St.token } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && St.token && !opts.noLogout) { logoutLocal(); }
  if (!r.ok) { const e = new Error(j.error || 'Ошибка сети'); e.data = j; e.status = r.status; throw e; }
  return j;
}
// a request that gives up after ms (slow mobile network): then the saved copy is used
const apiQuick = (path, ms, opts) => Promise.race([api(path, opts), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);
function toast(msg) {
  const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg;
  $('#app').appendChild(t); swipeAway(t); setTimeout(() => t.remove(), 2800);
}
// a toast or notification follows the finger upwards and goes away, like on the iPhone
function swipeAway(el, onTap) {
  let y0 = null, dy = 0;
  el.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; dy = 0; el.classList.add('drag'); }, { passive: true });
  el.addEventListener('touchmove', e => { if (y0 === null) return; dy = e.touches[0].clientY - y0; el.style.transform = `translateY(${dy < 0 ? dy : dy / 4}px)`; }, { passive: true });
  const end = e => {
    if (y0 === null) return; y0 = null; el.classList.remove('drag');
    if (dy < -30) { haptic('light'); el.classList.add('gone'); setTimeout(() => el.remove(), 260); }
    else { el.style.transform = ''; if (Math.abs(dy) < 6 && onTap) { if (e.cancelable) e.preventDefault(); onTap(); } } // no late click on the screen below
  };
  el.addEventListener('touchend', end, { passive: false }); el.addEventListener('touchcancel', end);
  if (onTap) el.addEventListener('click', e => { if (!('ontouchstart' in window)) onTap(); });
}

/* Tashkent time */
function tashkentMinutes() {
  const p = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tashkent', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date());
  return (Number(p.find(x => x.type === 'hour').value) % 24) * 60 + Number(p.find(x => x.type === 'minute').value);
}
const toMin = t => { const [h, m] = String(t).split(':').map(Number); return h * 60 + (m || 0); };
function openAt(b, m) {
  const o = toMin(b.open_time); let c = toMin(b.close_time); if (c === 0) c = 1440;
  return c > o ? (m >= o && m < c) : (m >= o || m < c);
}
const isOpen = b => !!b.active && openAt(b, tashkentMinutes());
const fmtT = t => t.replace(/^0(\d:)/, '$1');
const hhmm = m => { m = ((m % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0'); };
function slots(b) {
  const out = []; const now = tashkentMinutes();
  let t = Math.ceil((now + 10) / 15) * 15;
  for (let i = 0; i < 56; i++, t += 15) {
    if (openAt(b, t % 1440)) out.push(hhmm(t)); else if (out.length) break;
  }
  return out;
}
const branches = () => St.menu?.branches || [];
const curBranch = () => branches().find(b => b.id === St.branchId);
const curAddr = () => St.addresses.find(a => a.id === St.addrId);
const anyOpen = () => branches().some(isOpen);

/* ============ cart ============ */
const prod = id => St.menu.products.find(p => p.id === id);
const qty = id => St.cart.find(c => c.id === id && !c.coin)?.qty || 0;
const coinsInCart = () => St.cart.reduce((n, c) => n + (c.coin ? (prod(c.id)?.coin_cost || 0) * c.qty : 0), 0);
const cartCount = () => St.cart.reduce((s, c) => s + c.qty, 0);
function saveCart() { LS.set('cart', St.cart); }
// the city the admin chose (Admin > Доставка); default: Tashkent and around
const mapBounds = () => { try { const b = JSON.parse(St.menu?.settings?.map_bounds || 'null'); if (b) return b; } catch { /* default */ } return [[41.12, 68.95], [41.52, 69.62]]; };
function lockMap(map) {
  const b = L.latLngBounds(mapBounds());
  map.setMaxBounds(b.pad(0.05)); map.options.maxBoundsViscosity = 1;
  const fit = () => { map.setMinZoom(Math.max(8, Math.floor(map.getBoundsZoom(b, true)))); };
  fit(); map.on('resize', fit);
}
// select / light / medium / success / warning
let lastHaptic = 0;
const haptic = k => {
  lastHaptic = Date.now();
  try {
    if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify({ haptic: k }));
    else if (navigator.vibrate) navigator.vibrate({ select: 6, light: 10, medium: 18, success: [14, 70, 14, 70, 28], warning: [30, 60, 30] }[k] || 8);
  } catch { /* no vibration here */ }
};
// inside the iPhone app every button answers with a light tick, like native buttons (unless it already gave its own)
document.addEventListener('click', e => {
  if (!window.ReactNativeWebView || !e.target.closest?.('button, a, [onclick], .pc, .list-it')) return;
  const t = Date.now();
  setTimeout(() => { if (lastHaptic < t) haptic('select'); }, 0);
}, true);
const inRing = (lat, lng, ring) => { let ins = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) { const [yi, xi] = ring[i], [yj, xj] = ring[j]; if ((yi > lat) !== (yj > lat) && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) ins = !ins; } return ins; };
const inPolys = (lat, lng, polys) => polys.some(([outer, ...holes]) => inRing(lat, lng, outer) && !holes.some(h => inRing(lat, lng, h)));
function totals() {
  let sub = 0, full = 0;
  for (const c of St.cart) { const p = prod(c.id); if (!p || c.coin) continue; sub += p.price * c.qty; full += (p.old_price || p.price) * c.qty; }
  let discount = 0;
  if (St.promo) discount = Math.min(sub, St.promo.percent ? Math.round(sub * St.promo.percent / 100) : St.promo.fixed);
  const fee = St.mode === 'delivery' ? (St.quote?.ok ? St.quote.fee : (St.menu.settings.delivery_fee || 0)) : 0;
  const total = sub - discount + fee;
  return { spent: coinsInCart(), sub, full: full + fee, discount, fee, total, coins: Math.round(total * (St.menu.settings.coin_percent || 10) / 100) };
}
const A = {};
A.add = id => { const c = St.cart.find(x => x.id === id && !x.coin); if (c) c.qty = Math.min(50, c.qty + 1); else St.cart.push({ id, qty: 1 }); haptic('light'); cartChanged(); };
A.dec = id => { const c = St.cart.find(x => x.id === id && !x.coin); if (!c) return; haptic('light'); c.qty--; if (c.qty <= 0) St.cart = St.cart.filter(x => x !== c); cartChanged(); };
A.del = id => { St.cart = St.cart.filter(x => x.id !== id || x.coin); cartChanged(); };
A.addCoin = id => {
  const p = prod(id);
  if (!St.user) return go('login');
  if (coinsInCart() + p.coin_cost > (St.user.coins || 0)) return toast('Недостаточно WendyCoin');
  const c = St.cart.find(x => x.id === id && x.coin);
  if (c) c.qty = Math.min(50, c.qty + 1); else St.cart.push({ id, qty: 1, coin: true });
  cartChanged();
};
A.decCoin = id => { const c = St.cart.find(x => x.id === id && x.coin); if (!c) return; c.qty--; if (c.qty <= 0) St.cart = St.cart.filter(x => x !== c); cartChanged(); };
A.clearCart = () => { St.cart = []; St.promo = null; LS.del('promo'); cartChanged(); Sh.close('cart'); };
function cartChanged() {
  St.cart = St.cart.filter(c => prod(c.id));
  saveCart();
  // the server keeps a copy for the "your cart is waiting" reminder
  clearTimeout(cartChanged.s);
  if (St.token) cartChanged.s = setTimeout(() => api('/cart', { method: 'PUT', body: { items: St.cart }, noLogout: true }).catch(() => { }), 1500);
  document.querySelectorAll('[data-pill]').forEach(el => { el.innerHTML = pillInner(prod(Number(el.dataset.pill))); });
  renderFab();
  if (St.promo && totals().sub === 0) { St.promo = null; LS.del('promo'); }
  Sh.refresh('cart'); Sh.refresh('coinshop');
  if (Sh.stack.checkout) Sh.refresh('checkout');
  if (St.mode === 'delivery' && St.addrId) { // the nearest branch (and so the delivery price) depends on the basket
    clearTimeout(cartChanged.t);
    cartChanged.t = setTimeout(() => refreshQuote().then(() => { Sh.refresh('cart'); Sh.refresh('checkout'); renderFab(); }), 350);
  }
}

/* ============ sheets ============ */
const Sh = {
  stack: {},
  open(name, render, cls = '', onclose) {
    this.close(name);
    const w = document.createElement('div'); w.className = 'shwrap'; w.dataset.sh = name;
    w.innerHTML = `<div class="back" onclick="Sh.close('${name}')"></div><div class="sheet ${cls}"></div>`;
    $('#app').appendChild(w);
    this.stack[name] = { render, el: w, onclose };
    this.refresh(name);
    this.swipe(w, name);
  },
  // pull a sheet down with the finger to close it (from the grab line, or anywhere while its content is scrolled to the top)
  swipe(w, name) {
    const sheet = w.querySelector('.sheet'), back = w.querySelector('.back');
    if (sheet.classList.contains('full') || sheet.classList.contains('act')) return;
    let y0 = null, dy = 0, t0 = 0, on = false;
    sheet.addEventListener('touchstart', e => {
      const body = sheet.querySelector('.body');
      if (e.touches.length > 1 || e.target.closest('input, textarea, select, .leaflet-container, .hscroll, .seg')) { y0 = null; return; }
      if (!e.target.closest('.grab') && body && body.contains(e.target) && body.scrollTop > 0) { y0 = null; return; }
      y0 = e.touches[0].clientY; dy = 0; t0 = Date.now(); on = false;
    }, { passive: true });
    sheet.addEventListener('touchmove', e => {
      if (y0 === null) return;
      dy = e.touches[0].clientY - y0;
      if (!on) {
        if (dy < -4) { y0 = null; return; } // moving up: let the content scroll
        if (dy < 8) return;
        on = true; sheet.style.animation = 'none'; sheet.style.transition = 'none';
      }
      e.preventDefault();
      sheet.style.transform = `translateY(${Math.max(0, dy)}px)`;
      back.style.opacity = String(Math.max(0, 1 - dy / 500));
    }, { passive: false });
    const end = () => {
      if (y0 === null) return; y0 = null;
      if (!on) return; on = false;
      const fast = dy / Math.max(1, Date.now() - t0) > 0.45; // px per ms: a flick
      if (dy > 90 || (fast && dy > 40)) {
        sheet.style.transition = 'transform .2s ease-in'; sheet.style.transform = 'translateY(105%)';
        back.style.transition = 'opacity .2s'; back.style.opacity = '0';
        haptic('light'); setTimeout(() => this.close(name), 190);
      } else {
        sheet.style.transition = 'transform .22s cubic-bezier(.2,.8,.2,1)'; sheet.style.transform = '';
        back.style.opacity = '';
      }
    };
    sheet.addEventListener('touchend', end);
    sheet.addEventListener('touchcancel', end);
  },
  refresh(name) {
    const s = this.stack[name]; if (!s) return;
    const sheet = s.el.querySelector('.sheet'); const old = sheet.querySelector('.body');
    const top = old ? old.scrollTop : 0;
    sheet.innerHTML = s.render();
    const nb = sheet.querySelector('.body'); if (nb) nb.scrollTop = top;
  },
  close(name) {
    const s = this.stack[name]; if (!s) return;
    s.el.remove(); delete this.stack[name]; if (s.onclose) s.onclose();
  },
  closeAll() { Object.keys(this.stack).forEach(n => this.close(n)); },
};

/* ============ glass switch: press and slide, the lens follows the finger ============ */
// Every .seg gets a lens behind its buttons. Tap works as before; press and drag moves the lens
// with the finger (it turns into clear glass while held) and the button under it is chosen on release.
function glassSeg(seg) {
  if (seg.classList.contains('glass')) return;
  seg.classList.add('glass');
  const lens = document.createElement('i'); lens.className = 'lens'; seg.prepend(lens);
  const btns = () => [...seg.querySelectorAll('button')];
  const place = (b, anim) => {
    if (!b) return;
    lens.style.transition = anim ? '' : 'none';
    lens.style.left = b.offsetLeft + 'px'; lens.style.width = b.offsetWidth + 'px'; lens.style.top = b.offsetTop + 'px'; lens.style.height = b.offsetHeight + 'px';
  };
  const sync = () => place(btns().find(b => b.classList.contains('on')), true);
  new MutationObserver(sync).observe(seg, { subtree: true, attributes: true, attributeFilter: ['class'] });
  new ResizeObserver(() => place(btns().find(b => b.classList.contains('on')), false)).observe(seg);
  requestAnimationFrame(() => place(btns().find(b => b.classList.contains('on')), false));
  let x0 = null, moved = false, over = null, blockClick = false;
  const under = x => { const bs = btns(); return bs.reduce((a, b) => Math.abs(b.offsetLeft + b.offsetWidth / 2 - x) < Math.abs(a.offsetLeft + a.offsetWidth / 2 - x) ? b : a, bs[0]); };
  seg.addEventListener('pointerdown', e => {
    if (e.button > 0) return;
    x0 = e.clientX; moved = false; over = null;
    try { seg.setPointerCapture(e.pointerId); } catch { /* old browser */ }
  });
  seg.addEventListener('pointermove', e => {
    if (x0 === null) return;
    if (!moved && Math.abs(e.clientX - x0) < 6) return;
    if (!moved) { moved = true; seg.classList.add('drag'); haptic('light'); }
    const r = seg.getBoundingClientRect(), x = e.clientX - r.left, w = lens.offsetWidth;
    lens.style.transition = 'none';
    lens.style.left = Math.max(-6, Math.min(r.width - w + 6, x - w / 2)) + 'px';
    const b = under(x);
    if (b !== over) { if (over) haptic('select'); over = b; btns().forEach(z => z.classList.toggle('hover', z === b)); }
  });
  const end = e => {
    if (x0 === null) return; x0 = null;
    seg.classList.remove('drag'); btns().forEach(z => z.classList.remove('hover'));
    if (!moved) return;
    const b = under(e.clientX - seg.getBoundingClientRect().left);
    place(b, true);
    blockClick = true; setTimeout(() => { blockClick = false; }, 60);
    if (b && !b.classList.contains('on')) { haptic('medium'); b.click(); } else sync();
  };
  seg.addEventListener('pointerup', end);
  seg.addEventListener('pointercancel', end);
  // the synthetic click after a drag must not pick the button the finger started on
  seg.addEventListener('click', e => { if (blockClick && e.isTrusted) { e.stopPropagation(); e.preventDefault(); } }, true);
}
new MutationObserver(() => document.querySelectorAll('.seg:not(.glass)').forEach(glassSeg))
  .observe(document.documentElement, { childList: true, subtree: true });

/* ============ swipe from the left edge = back ============ */
(() => {
  let x0 = null, y0 = 0;
  document.addEventListener('touchstart', e => { const t = e.touches[0]; x0 = t.clientX < 24 ? t.clientX : null; y0 = t.clientY; }, { passive: true });
  document.addEventListener('touchend', e => {
    if (x0 === null) return;
    const t = e.changedTouches[0], dx = t.clientX - x0, dy = Math.abs(t.clientY - y0); x0 = null;
    if (dx < 80 || dy > 70) return;
    const open = Object.keys(Sh.stack);
    if (open.length) { haptic('light'); Sh.close(open[open.length - 1]); }
    else if (St.map) { haptic('light'); go('home'); }
  }, { passive: true });
})();

/* ============ view routing ============ */
function go(name, arg) {
  Sh.closeAll();
  if (St.map) { St.map.remove(); St.map = null; }
  const v = $('#view'); v.innerHTML = '';
  ({ login: loginView, phone: phoneView, code: codeView, name: nameView, map: mapView, home: homeView })[name](arg);
}
function logoutLocal() { St.token = null; St.user = null; St.addresses = []; St.cards = []; LS.del('token'); LS.del('userCache'); LS.del('addrCache'); }

/* ============ login ============ */
function loginView() {
  $('#view').innerHTML = `
  <div class="view login">
    <div class="top-row"><button onclick="go('home')">${I.x()}</button><span></span><button class="link-or" onclick="A.support()">Поддержка</button></div>
    <div class="hero"></div>
    <h1>Войдите в профиль</h1>
    <button class="btn" onclick="go('phone')">Указать телефон</button>
    <div class="legal"><a href="#" onclick="A.legal();return false">Правовые документы</a><br>Версия ${VERSION}</div>
  </div>`;
}
A.support = () => Sh.open('support', () => `<div class="grab"></div><div class="body" style="padding:24px 20px">
  <h2 style="margin:0 0 10px;font-size:26px">Поддержка</h2>
  <p class="gray-t" style="font-size:17px;line-height:1.4">Позвоните нам или напишите — поможем с заказом.</p>
  <a class="btn" style="margin-top:14px;text-decoration:none" href="tel:${esc((branches()[0]?.phone || '').replace(/[^+\d]/g, ''))}">Позвонить ${esc(branches()[0]?.phone || '')}</a></div>`);
// A.legal (the legal documents) lives in orders.js

/* ============ phone ============ */
let PH_DIGITS = '';
// sign-up countries: Uzbekistan, Russia, Kazakhstan
const CCS = { uz: { code: '+998', n: 9, g: [2, 3, 2, 2] }, ru: { code: '+7', n: 10, g: [3, 3, 2, 2] }, kz: { code: '+7', n: 10, g: [3, 3, 2, 2] } };
let CC = CCS[LS.get('cc', 'uz')] ? LS.get('cc', 'uz') : 'uz';
const ccOf = () => CCS[CC];
const fmtPhone = (d, c = ccOf()) => { const out = []; let i = 0; for (const n of c.g) { if (i >= d.length) break; out.push(d.slice(i, i + n)); i += n; } return out.join(' '); };
const cleanDigits = v => { const c = ccOf(); let d = String(v).replace(/\D/g, ''); const cd = c.code.slice(1); if (d.startsWith(cd) && d.length > c.n) d = d.slice(cd.length); return d.slice(0, c.n); }; // a pasted full number keeps working
const ccBox = id => `<label class="cc"><select class="ccsel" id="${id}" aria-label="Страна">${Object.entries(CCS).map(([k, c]) => `<option value="${k}" ${k === CC ? 'selected' : ''}>${{ uz: '🇺🇿 Oʻzbekiston', ru: '🇷🇺 Россия', kz: '🇰🇿 Қазақстан' }[k]} ${c.code}</option>`).join('')}</select><span class="ccflag">${{ uz: '🇺🇿', ru: '🇷🇺', kz: '🇰🇿' }[CC]}</span>${ccOf().code} ${I.down(18, '#8e8e93')}</label>`;
const onCc = (id, after) => { const s = $('#' + id); if (s) s.onchange = () => { CC = s.value; LS.set('cc', CC); after(); }; };
function phoneView() {
  $('#view').innerHTML = `
  <div class="view form-view">
    <div class="top-row"><button onclick="go('login')">${I.x()}</button></div>
    <h2>Укажите телефон, чтобы войти в профиль</h2>
    <div class="phone-box">${ccBox('ccs')}<input id="ph" type="tel" inputmode="numeric" autocomplete="tel-national" placeholder="Номер телефона" maxlength="14" value="${fmtPhone(PH_DIGITS)}"></div>
    <div class="err" id="err"></div>
    <div class="spacer"></div>
    ${window.termsNote ? termsNote() : ''}
    <button class="btn" id="go" disabled>Продолжить</button>
  </div>`;
  const inp = $('#ph'), btn = $('#go'), btns = [btn], tc = $('#tc');
  const agreed = () => !tc || tc.checked;
  // the button works when the number is complete and the documents are accepted; a complete number with no tick lights the box up
  const upd = () => { const full = PH_DIGITS.length === ccOf().n; btns.forEach(b => { b.disabled = !full || !agreed(); }); $('#tcl')?.classList.toggle('need', full && !agreed()); };
  if (tc) tc.addEventListener('change', () => { haptic('select'); upd(); });
  onCc('ccs', () => { PH_DIGITS = PH_DIGITS.slice(0, ccOf().n); phoneView(); });
  inp.addEventListener('input', () => {
    PH_DIGITS = cleanDigits(inp.value);
    inp.value = fmtPhone(PH_DIGITS); $('#err').textContent = ''; upd();
  });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && PH_DIGITS.length === ccOf().n && agreed()) btn.click(); });
  btns.forEach(b => { b.onclick = async () => {
    if (PH_DIGITS.length !== ccOf().n) { $('#err').textContent = 'Введите номер полностью'; return; }
    btns.forEach(x => { x.disabled = true; });
    try { const r = await api('/auth/request', { body: { phone: ccOf().code + PH_DIGITS } }); go('code', { resend: r.resend_in }); }
    catch (e) { if (e.data?.resend_in) return go('code', { resend: e.data.resend_in }); $('#err').textContent = e.message; upd(); }
  }; });
  upd(); setTimeout(() => inp.focus(), 50);
}

/* ============ code ============ */
let codeTimer = null;
function codeView(o = {}) {
  clearInterval(codeTimer);
  let left = o.resend || 60;
  const phoneFull = ccOf().code + ' ' + fmtPhone(PH_DIGITS);
  $('#view').innerHTML = `
  <div class="view form-view">
    <div class="top-row"><button onclick="clearInterval(codeTimer);go('phone')">${I.back()}</button></div>
    <h2>Введите код</h2>
    <div class="code-sub">Код отправлен на номер ${esc(phoneFull)}</div>
    <div class="code-row" id="cr">${[0, 1, 2, 3].map(i => `<div class="code-cell" data-i="${i}"></div>`).join('')}
      <input class="code-input" id="ci" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="4"></div>
    <div class="err" id="err"></div>
    <div class="spacer"></div>
    <div class="resend-note" id="rn"></div>
    <button class="btn" id="rb" disabled>Получить новый код</button>
  </div>`;
  const ci = $('#ci'), cells = [...document.querySelectorAll('.code-cell')];
  const paint = () => { const v = ci.value; cells.forEach((c, i) => { c.textContent = v[i] || ''; c.classList.toggle('act', i === Math.min(v.length, 3)); }); };
  const tick = () => {
    $('#rn').innerHTML = left > 0 ? `Если код не пришел,<br>запросите новый через ${left} сек` : 'Если код не пришел,<br>запросите новый';
    $('#rb').disabled = left > 0;
  };
  tick(); paint();
  codeTimer = setInterval(() => { left = Math.max(0, left - 1); tick(); if (left <= 0) clearInterval(codeTimer); }, 1000);
  let busy = false;
  ci.addEventListener('input', async () => {
    ci.value = ci.value.replace(/\D/g, '').slice(0, 4); paint(); $('#cr').classList.remove('bad'); $('#err').textContent = '';
    if (ci.value.length === 4 && !busy) {
      busy = true;
      try {
        const r = await api('/auth/verify', { body: { phone: ccOf().code + PH_DIGITS, code: ci.value, accept_terms: window.TERMS_VER || TERMS_VER }, noLogout: true });
        clearInterval(codeTimer);
        St.token = r.token; LS.set('token', r.token); St.user = r.user;
        await loadUserData();
        if (!r.user.name) go('name'); else go(St.addrId || St.branchId ? 'home' : 'map', 'delivery');
      } catch (e) {
        $('#cr').classList.add('bad'); $('#err').textContent = e.message; ci.value = ''; paint();
      }
      busy = false;
    }
  });
  $('#rb').onclick = async () => {
    try { const r = await api('/auth/request', { body: { phone: ccOf().code + PH_DIGITS } }); left = r.resend_in; $('#err').textContent = ''; tick(); clearInterval(codeTimer); codeTimer = setInterval(() => { left = Math.max(0, left - 1); tick(); if (left <= 0) clearInterval(codeTimer); }, 1000); }
    catch (e) { $('#err').textContent = e.message; }
  };
  $('#cr').onclick = () => ci.focus();
  setTimeout(() => ci.focus(), 60);
}

/* ============ name (face follows the last typed letter) ============ */
function eyeOffset(ch) {
  const c = ch.toLowerCase(), code = c.charCodeAt(0);
  let t;
  if (code >= 97 && code <= 122) t = (code - 97) / 25;
  else if (code >= 1072 && code <= 1103) t = (code - 1072) / 31;
  else if (code >= 48 && code <= 57) t = (code - 48) / 9;
  else t = (code * 37 % 100) / 100;
  const vowel = 'aeiouyаеёиоуыэюя'.includes(c);
  return { dx: (t * 2 - 1) * 6, dy: vowel ? -3 : ((code % 3) - 1) * 2.4 };
}
const faceHTML = () => `<img class="face" id="face" src="/img/avatars/9.png" alt="">`;
function nameView() {
  let notify = true;
  $('#view').innerHTML = `
  <div class="view form-view">
    <div class="top-row" style="justify-content:flex-end"><button class="link-or" id="skip">Пропустить</button></div>
    ${faceHTML()}
    <h2 style="margin:6px 0 8px;font-size:25px">Придумайте имя</h2>
    <div class="code-sub" style="margin:0">Так будем обращаться к вам в ${esc(St.menu.settings.brand)}</div>
    <input class="name-input" id="nm" maxlength="30" autocomplete="given-name" placeholder="Ваше имя">
    <div class="spacer"></div>
    <button class="btn" id="ct">Продолжить</button>
  </div>`;
  const nm = $('#nm'), face = $('#face');
  nm.addEventListener('input', () => { // the head leans toward the side of the last typed letter
    const v = nm.value;
    if (!v) { face.style.transform = ''; return; }
    const { dx, dy } = eyeOffset(v[v.length - 1]);
    face.style.transform = `translate(${dx * 1.6}px,${dy * 1.2}px) rotate(${dx * 1.4}deg)`;
  });
  const done = async skip => {
    try { const r = await api('/me', { method: 'PUT', body: { name: skip ? '' : nm.value.trim(), notify } }); St.user = r.user; } catch (e) { toast(e.message); }
    go('map', 'delivery');
  };
  $('#skip').onclick = () => done(true);
  $('#ct').onclick = () => done(false);
  nm.addEventListener('keydown', e => { if (e.key === 'Enter') done(false); });
  setTimeout(() => nm.focus(), 60);
}

/* ============ map: delivery pin + pizzerias ============ */
const TASH = [41.3111, 69.2797];
const tile = () => {
  const key = St.menu.settings.yandex_key;
  if (key) return L.tileLayer(`https://tiles.api-maps.yandex.ru/v1/tiles/?lang=${window.LANG === 'uz' ? 'uz_UZ' : 'ru_RU'}&x={x}&y={y}&z={z}&l=map&apikey=${key}`, { maxZoom: 19 });
  return L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19 });
};
const flag = `<span style="font-size:20px">🇺🇿</span>`;
let M = null;

function mapView(mode = 'delivery') {
  M = { mode, lat: TASH[0], lng: TASH[1], address: '', step: 1, label: 'home', selBranch: null, q: '', onlyOpen: false, cluster: null, markers: {}, geoTimer: null, f: {} };
  $('#view').innerHTML = `
  <div class="view map-view" id="mv">
    <div id="mapbox" style="position:absolute;left:0;right:0;top:0;bottom:300px"><div id="map"></div><img class="center-pin" id="cpin" src="/img/pin.png" alt="" style="top:50%"></div>
    <button class="map-x" id="mx">${I.xw()}</button>
    <div class="seg with-x" id="seg"><button data-m="delivery">${I.walk(24, '#fff')} Доставка</button><button data-m="pickup">${I.fork(24)} В филиале</button></div>
    <div class="bubble up" id="b1" style="top:92px;left:56%">Выберите тип заказа</div>
    <button class="locate" id="loc">${I.locate()}</button>
    <div class="map-sheet" id="msheet"></div>
  </div>`;
  const map = St.map = L.map('map', { zoomControl: false, attributionControl: false, zoomSnap: .5, ...(St.menu.settings.yandex_key ? { crs: L.CRS.EPSG3395 } : {}) }).setView(TASH, 12);
  lockMap(map);
  tile().addTo(map);
  // delivery zones drawn by the admin (real district borders); customers see where we deliver
  (St.zones ? Promise.resolve() : api('/zones').then(r => { St.zones = r.zones; }).catch(() => { St.zones = []; }))
    .then(() => { if (St.map === map) St.zones.forEach(z => L.polygon(z.polys, { color: z.color || '#e2203d', weight: 2, fillOpacity: .08, interactive: false }).addTo(map)); });
  $('#mx').onclick = () => go('home');
  document.querySelectorAll('#seg button').forEach(b => b.onclick = () => setMapMode(b.dataset.m));
  $('#loc').onclick = () => locateMe();
  const ro = new ResizeObserver(() => {
    const sh = $('#msheet'); if (!sh) return;
    const h = sh.offsetHeight;
    $('#mapbox').style.bottom = Math.max(0, h - 28) + 'px'; $('#loc').style.bottom = (h + 14) + 'px';
    map.invalidateSize();
  });
  ro.observe($('#msheet'));
  map.on('movestart', () => { $('#cpin')?.classList.add('lift'); $('#b1')?.remove(); $('#b2')?.remove(); });
  map.on('moveend', () => {
    $('#cpin')?.classList.remove('lift');
    if (M.mode !== 'delivery') return;
    const c = map.getCenter(); M.lat = c.lat; M.lng = c.lng;
    clearTimeout(M.geoTimer); M.geoTimer = setTimeout(reverseGeo, 450);
    const co = $('#coord'); if (co) co.textContent = `${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`;
  });
  const sa = curAddr();
  setMapMode(mode, true);
  if (mode === 'delivery' && sa) map.setView([sa.lat, sa.lng], 17);
  else if (mode === 'delivery') locateMe(true); // first open: start where the person really is, not in the city centre
}
function setMapMode(mode, first) {
  M.mode = mode; M.selBranch = null; M.step = 1;
  document.querySelectorAll('#seg button').forEach(b => b.classList.toggle('on', b.dataset.m === mode));
  $('#cpin').style.display = mode === 'delivery' ? '' : 'none';
  if (M.cluster) { St.map.removeLayer(M.cluster); M.cluster = null; }
  $('#b2')?.remove();
  if (mode === 'delivery') {
    renderDeliverySheet();
    if (first && !LS.get('hintShown', false)) {
      LS.set('hintShown', true);
      const b = document.createElement('div'); b.className = 'bubble down'; b.id = 'b2'; b.textContent = 'Укажите адрес доставки';
      b.style.cssText = 'left:50%;top:calc(50% - 130px)'; $('#mv').appendChild(b);
      setTimeout(() => { $('#b1')?.remove(); b.remove(); }, 4500);
    } else $('#b1')?.remove();
    const c = St.map.getCenter(); M.lat = c.lat; M.lng = c.lng; reverseGeo();
  } else {
    $('#b1')?.remove(); renderPickupMarkers(); renderPickupSheet();
  }
}
// the street under the pin: from our server, and if it finds nothing, the phone asks the map service itself
async function reverseGeo() {
  if (M.mode !== 'delivery') return;
  const lat = M.lat, lng = M.lng, inp = $('#addr');
  if (inp && document.activeElement !== inp && !inp.value) inp.placeholder = 'Определяем адрес…';
  let address = '';
  try { address = (await api(`/reverse?lat=${lat}&lng=${lng}`)).address || ''; } catch { /* try the phone */ }
  if (!address) {
    try {
      const j = await (await fetch(`https://photon.komoot.io/reverse?lat=${lat}&lon=${lng}&limit=1`, { signal: AbortSignal.timeout(6000) })).json();
      const p = j.features?.[0]?.properties || {};
      address = [p.city || p.county || p.state, p.street || p.name, p.housenumber].filter(Boolean).join(', ');
    } catch { /* next */ }
  }
  if (!address) {
    try {
      const j = await (await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=ru&lat=${lat}&lon=${lng}`, { signal: AbortSignal.timeout(6000) })).json();
      const ad = j.address || {};
      address = [ad.city || ad.town || ad.village || ad.state, ad.road || ad.pedestrian || ad.neighbourhood || ad.suburb, ad.house_number].filter(Boolean).join(', ');
    } catch { /* give up */ }
  }
  if (M.lat !== lat || M.lng !== lng) return; // the map moved again meanwhile
  const el = $('#addr'); if (!el) return;
  el.placeholder = 'Город, улица и дом';
  if (document.activeElement !== el && address) { el.value = address; M.address = address; updDeliverBtn(); }
}
function locateMe(silent) {
  const b = $('#loc'); if (!navigator.geolocation) return silent || toast('Геолокация не поддерживается');
  if (b) b.classList.add('busy');
  navigator.geolocation.getCurrentPosition(p => {
    if (b) b.classList.remove('busy');
    // on the first (automatic) open, only jump to the person if he is inside some branch's delivery zone; otherwise stay in the city
    const la = p.coords.latitude, ln = p.coords.longitude;
    const inZone = St.zones?.length ? St.zones.some(z => inPolys(la, ln, z.polys)) : (St.menu.branches || []).some(br => br.active && km(la, ln, br.lat, br.lng) <= (br.delivery_radius || 7));
    if (silent && !inZone) return toast('Ваше местоположение вне зоны доставки — выберите адрес на карте');
    if (St.map) St.map.flyTo([p.coords.latitude, p.coords.longitude], 17, { duration: .8 });
  }, () => { if (b) b.classList.remove('busy'); if (!silent) toast('Разрешите доступ к геолокации в браузере'); }, { enableHighAccuracy: true, timeout: 10000 });
}
function renderDeliverySheet() {
  const sh = $('#msheet');
  const step2 = M.step === 2;
  sh.innerHTML = `
    <div class="chip-country">${flag} Узбекистан</div>
    <label class="field single ${M.f.bad ? 'bad' : ''}" style="height:62px"><label style="top:9px">Город, улица и дом</label>
      <input id="addr" value="${esc(M.address)}" placeholder="" autocomplete="off" style="padding:26px 18px 6px"></label>
    <div class="coord" id="coord">${M.lat.toFixed(6)}, ${M.lng.toFixed(6)}</div>
    ${step2 ? `
    <div class="labels">
      ${[['home', 'Дом', I.home(22)], ['work', 'Работа', I.work(22)], ['other', 'Другое', I.pinI(22)]].map(([k, t, ic]) => `<button class="lab ${M.label === k ? 'on' : ''}" onclick="M.label='${k}';renderDeliverySheet()">${ic}${t}</button>`).join('')}
    </div>
    <div class="row2"><label class="field"><label>Подъезд</label><input id="f_en" value="${esc(M.f.entrance || '')}" maxlength="10"></label>
      <label class="field"><label>Домофон</label><input id="f_ic" value="${esc(M.f.intercom || '')}" maxlength="20"></label>
      <label class="field"><label>Этаж</label><input id="f_fl" value="${esc(M.f.floor || '')}" maxlength="10" inputmode="numeric"></label>
      <label class="field"><label>Квартира</label><input id="f_ap" value="${esc(M.f.apartment || '')}" maxlength="10"></label></div>
    <label class="field"><label>Комментарий для курьера</label><input id="f_cm" value="${esc(M.f.comment || '')}" maxlength="100"></label>
    <button class="btn" id="dbtn" onclick="saveAddress()">Доставить сюда</button>`
      : `<button class="btn" id="dbtn" onclick="mapSaveStep()">Сохранить</button>`}`;
  const inp = $('#addr');
  inp.oninput = () => { M.address = inp.value; M.f.bad = false; updDeliverBtn(); };
  ['en:entrance', 'ic:intercom', 'fl:floor', 'ap:apartment', 'cm:comment'].forEach(s => { const [k, f] = s.split(':'); const e = $('#f_' + k); if (e) e.oninput = () => { M.f[f] = e.value; }; });
  updDeliverBtn();
}
function updDeliverBtn() { const b = $('#dbtn'); if (b) b.disabled = !M.address.trim(); }
function mapSaveStep() {
  if (!M.address.trim()) { M.f.bad = true; return renderDeliverySheet(); }
  M.step = 2; renderDeliverySheet();
}
async function saveAddress() {
  if (!M.address.trim()) return;
  if (!St.token) { toast('Войдите в профиль, чтобы сохранить адрес'); return go('login'); }
  const g = id => ($(id)?.value || '').trim();
  try {
    const r = await api('/addresses', { body: { label: M.label, address: M.address.trim(), lat: M.lat, lng: M.lng, entrance: g('#f_en'), intercom: g('#f_ic'), floor: g('#f_fl'), apartment: g('#f_ap'), comment: g('#f_cm') } });
    St.addresses.unshift(r.address); St.addrId = r.address.id; St.mode = 'delivery';
    LS.set('addrId', St.addrId); LS.set('mode', 'delivery');
    const after = St.afterMap; St.afterMap = null;
    go('home'); if (after) after();
  } catch (e) { toast(e.message); }
}

/* pickup */
function renderPickupMarkers() {
  const map = St.map;
  M.cluster = L.markerClusterGroup({
    showCoverageOnHover: false, maxClusterRadius: 70,
    iconCreateFunction: c => L.divIcon({ html: `<div class="cluster">${c.getChildCount()}</div>`, className: 'bm', iconSize: [48, 48] }),
  });
  M.markers = {};
  branches().forEach(b => {
    const open = isOpen(b);
    const m = L.marker([b.lat, b.lng], {
      icon: L.icon({ iconUrl: open ? '/img/branch.png' : '/img/branch_closed.png', iconSize: [48, 76], iconAnchor: [24, 72], className: open ? '' : 'closed' }),
    });
    m.on('click', () => selectBranch(b.id));
    M.cluster.addLayer(m); M.markers[b.id] = m;
  });
  map.addLayer(M.cluster);
  const pts = branches().map(b => [b.lat, b.lng]);
  if (pts.length) map.fitBounds(pts, { padding: [60, 60], maxZoom: 12 });
}
function renderPickupSheet() {
  const sh = $('#msheet'); const q = M.q.trim().toLowerCase();
  const list = branches().filter(b => (!M.onlyOpen || isOpen(b)) && (!q || (b.name + ' ' + b.address + ' ' + b.city).toLowerCase().includes(q)));
  sh.innerHTML = `
    <div class="chip-country">${flag} Узбекистан</div>
    <label class="field single" style="height:62px"><input id="bq" placeholder="Найти филиал" value="${esc(M.q)}" autocomplete="off"></label>
    <div class="filters"><button class="f ${M.onlyOpen ? 'on' : ''}" onclick="M.onlyOpen=!M.onlyOpen;renderPickupSheet()">Открыто</button></div>
    ${(q || M.onlyOpen) ? `<div class="search-list" style="margin-top:12px">${list.map(b => `<div class="it" onclick="selectBranch(${b.id},true)"><b>${esc(b.city)}, ${esc(b.address)}</b><span>${isOpen(b) ? 'Открыто до ' + fmtT(b.close_time) : 'Закрыто'}</span></div>`).join('') || '<div class="empty" style="padding:20px">Ничего не найдено</div>'}</div>` : ''}`;
  const bq = $('#bq'); bq.oninput = () => { const pos = bq.selectionStart; M.q = bq.value; renderPickupSheet(); const n = $('#bq'); n.focus(); n.setSelectionRange(pos, pos); };
}
function selectBranch(id, fly) {
  const b = branches().find(x => x.id === id); if (!b) return;
  M.selBranch = id;
  if (fly) St.map.flyTo([b.lat, b.lng], 16, { duration: .6 });
  else St.map.panTo([b.lat, b.lng]);
  const open = isOpen(b);
  $('#msheet').innerHTML = `
    <div class="br-top"><button class="pill" onclick="A.routes(${b.id})">${I.route(22)} Маршрут</button><button class="circle" style="width:44px;height:44px" onclick="renderPickupSheet();M.selBranch=null">${I.xw(20)}</button></div>
    <div class="br-city">${esc(b.city)}</div>
    <div class="br-addr">${esc(b.address)}</div>
    <div class="br-open">${open ? `<span class="g">Открыто</span> до ${fmtT(b.close_time)}` : `<span class="r">Закрыто</span> · откроется в ${fmtT(b.open_time)}`}</div>
    <div class="kv"><div class="k">Время работы</div><div>${fmtT(b.open_time)} - ${fmtT(b.close_time)} Пн, Вт, Ср, Чт, Пт, Сб, Вс</div>
      ${b.phone ? `<div class="k">Телефон</div><a class="orange" href="tel:${esc(b.phone.replace(/[^+\d]/g, ''))}" style="text-decoration:none">${esc(b.phone)}</a>` : ''}</div>
    <button class="btn" onclick="chooseBranch(${b.id})">Заказать здесь</button>`;
}
function chooseBranch(id) {
  St.branchId = id; St.mode = 'pickup'; LS.set('branchId', id); LS.set('mode', 'pickup');
  const after = St.afterMap; St.afterMap = null; go('home'); if (after) after();
}
A.routes = id => {
  const b = branches().find(x => x.id === id);
  const ll = `${b.lat},${b.lng}`;
  const links = {
    yandex: `https://yandex.com/maps/?rtext=~${ll}&rtt=auto`,
    google: `https://www.google.com/maps/dir/?api=1&destination=${ll}`,
    apple: `https://maps.apple.com/?daddr=${ll}&dirflg=d`,
  };
  const isApple = /iPhone|iPad|Macintosh/.test(navigator.userAgent);
  Sh.open('routes', () => `<div class="grab"></div><div class="body" style="padding:14px 16px 8px">
    <h2 style="text-align:center;font-size:27px;margin:20px 0 26px">Выберите карты</h2>
    <div style="display:flex;justify-content:center;gap:34px;margin-bottom:30px">
      <a href="${links.yandex}" target="_blank" rel="noopener" style="text-decoration:none;text-align:center;font-size:19px">${I.yandex(76)}<div style="margin-top:8px">Яндекс</div></a>
      <a href="${links.google}" target="_blank" rel="noopener" style="text-decoration:none;text-align:center;font-size:19px">${I.google(76)}<div style="margin-top:8px">Google</div></a>
      ${isApple ? `<a href="${links.apple}" target="_blank" rel="noopener" style="text-decoration:none;text-align:center;font-size:19px">${I.apple(76)}<div style="margin-top:8px">Apple</div></a>` : ''}
    </div>
    <div style="display:flex;justify-content:center"><button class="pill" style="height:58px;padding:0 28px" onclick="A.copyLink('${esc(links.google)}')">${I.copy(24)} Скопировать адрес</button></div></div><div style="height:24px"></div>`);
};
A.copyLink = async url => {
  try { await navigator.clipboard.writeText(url); } catch {
    const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch { /* ignore */ } t.remove();
  }
  toast('Ссылка скопирована'); Sh.close('routes');
};

/* ============ home / menu ============ */
const avatarColor = () => ['#ffc2d6', '#c9e7ff', '#d9f5c6', '#ffe3b0', '#e2d4ff'][(Number((St.user?.phone || '0').slice(-1)) || 0) % 5];
function ph(p) {
  const cat = St.menu.categories.find(c => c.id === p.category_id);
  return PH[cat?.icon] || PH.burger;
}
const imgOf = p => p.image ? `style="background-image:url('${esc(p.image)}')"` : '';
function pillInner(p) {
  const n = qty(p.id);
  if (St.mode === 'pickup' && St.branchId && (St.menu.stock_off?.[St.branchId] || []).includes(p.id)) return `<button class="price-pill" disabled style="opacity:.5">Нет в наличии</button>`;
  if (n > 0) return `<div class="stepper"><button onclick="A.dec(${p.id})">${I.minus()}</button><b>${n}</b><button onclick="A.add(${p.id})">${I.plus(22)}</button></div>`;
  return `<button class="price-pill" onclick="A.add(${p.id})">${p.old_price ? `<s>${money(p.old_price)}</s>` : ''}${money(p.price)}</button>`;
}
function productCard(p) {
  if (p.big) return `<div class="big" onclick="A.product(${p.id})">
    <div class="im" ${imgOf(p)}>${p.image ? '' : ph(p)}</div>
    <div class="bigb">${p.badge ? `<span class="badge">${esc(p.badge)}</span>` : ''}<h3>${esc(loc(p, 'name'))}</h3><p>${esc(loc(p, 'description'))}</p>
    <div class="prow" onclick="event.stopPropagation()">${p.old_price ? `<s>${money(p.old_price)}</s>` : ''}<div data-pill="${p.id}" style="min-width:180px">${pillInner(p)}</div></div></div></div>`;
  return `<div class="pc" onclick="A.product(${p.id})">${p.badge ? `<span class="badge">${esc(p.badge)}</span>` : ''}
    <div class="im" ${imgOf(p)}>${p.image ? '' : ph(p)}</div><h3>${esc(loc(p, 'name'))}</h3><p>${esc(loc(p, 'description'))}</p>
    <div data-pill="${p.id}" onclick="event.stopPropagation()">${pillInner(p)}</div></div>`;
}
function headerTitle() {
  if (St.mode === 'pickup') { const b = curBranch(); return b ? `${b.address}` : 'Выберите филиал'; }
  const a = curAddr(); return a ? a.address : 'Укажите адрес доставки';
}
function homeView() {
  const v = $('#view'); const m = St.menu;
  if (!St.cat) St.cat = m.categories[0]?.id;
  v.innerHTML = `
  <div class="view" style="background:#000">
    <div class="home-head">
      <button class="circle" style="width:52px;height:52px" onclick="A.addrSheet()">${St.mode === 'pickup' ? I.fork(26, '#e2203d') : I.walk(26, '#e2203d')}</button>
      <button class="addr" onclick="A.addrSheet()"><span>${esc(headerTitle())}</span>${I.down(20)}</button>
      <button class="avatar" onclick="A.profile()">${avatarInner()}</button>
    </div>
    <div class="home-body" id="hb">
      <div id="coinbar">${typeof coinBarHTML === 'function' ? coinBarHTML() : ''}</div>
      <div class="stories">${m.banners.map(b => `<div class="story" onclick="A.banner(${b.id})" style="cursor:pointer;background-color:${esc(b.color)};${b.image ? `background-image:url('${esc(b.image)}')` : ''}"><span>${esc(loc(b, 'title'))}</span></div>`).join('')}</div>
      <div class="catbar" id="catbar"><button class="sbtn" onclick="A.toggleSearch()">${I.search()}</button>
        ${m.categories.map(c => `<button class="ch ${c.id === St.cat ? 'on' : ''}" data-cat="${c.id}" onclick="A.gotoCat(${c.id})">${esc(loc(c, 'name'))}</button>`).join('')}</div>
      ${St.searchOpen ? `<div class="searchrow"><input id="sq" placeholder="Поиск по меню" value="${esc(St.q)}"></div>` : ''}
      <div id="sections"></div>
      <div style="height:110px"></div>
    </div>
    <div id="fab"></div>
  </div>`;
  renderSections(); renderFab();
  const hb = $('#hb');
  hb.addEventListener('scroll', () => {
    if (St.q || St.lock) return;
    const top = hb.getBoundingClientRect().top + 110; let cur = St.cat;
    document.querySelectorAll('[data-sec]').forEach(s => { if (s.getBoundingClientRect().top <= top) cur = Number(s.dataset.sec); });
    if (cur !== St.cat) {
      St.cat = cur; haptic('select'); // a soft tick for every category passed
      document.querySelectorAll('.catbar .ch').forEach(c => { const on = Number(c.dataset.cat) === cur; c.classList.toggle('on', on); if (on) centerChip(c); });
    }
  }, { passive: true });
  const sq = $('#sq'); if (sq) { sq.focus(); sq.oninput = () => { St.q = sq.value; renderSections(); }; }
}
function renderSections() {
  const m = St.menu, q = St.q.trim().toLowerCase();
  let html = '';
  for (const c of m.categories) {
    let items = m.products.filter(p => p.category_id === c.id);
    if (q) items = items.filter(p => (p.name + ' ' + p.description + ' ' + loc(p, 'name') + ' ' + loc(p, 'description')).toLowerCase().includes(q));
    if (!items.length) continue;
    const bigs = items.filter(p => p.big), smalls = items.filter(p => !p.big);
    html += `<section data-sec="${c.id}"><div class="sec-title">${esc(loc(c, 'name'))}</div>${bigs.map(productCard).join('')}${smalls.length ? `<div class="grid" style="margin-top:12px">${smalls.map(productCard).join('')}</div>` : ''}</section>`;
  }
  $('#sections').innerHTML = html || '<div class="empty">Ничего не найдено</div>';
}
const ACTIVE = ['new', 'cooking', 'ready', 'delivering'];
function renderFab() {
  const f = $('#fab'); if (!f) return;
  const n = cartCount();
  const act = (St.orders || []).find(o => ACTIVE.includes(o.status));
  f.innerHTML = n ? `<button class="cart-fab" onclick="A.cart()">${I.bag(30)}${money(totals().total)}</button>`
    : act ? `<button class="cart-fab" onclick="haptic('medium');A.myOrders()">${I.receipt(28)}Мои заказы</button>` : '';
}
// keep the "Мои заказы" button's status fresh while an order is active
function refreshOrders() {
  clearTimeout(refreshOrders.t);
  if (!St.token) return;
  api('/orders', { noLogout: true }).then(r => { St.orders = r.orders; renderFab(); }).catch(() => { });
  refreshOrders.t = setTimeout(() => { if ((St.orders || []).some(o => ACTIVE.includes(o.status))) refreshOrders(); }, 20000);
}
A.toggleSearch = () => { St.searchOpen = !St.searchOpen; if (!St.searchOpen) St.q = ''; homeView(); };
const centerChip = c => { const bar = c.parentElement; bar.scrollTo({ left: c.offsetLeft - (bar.clientWidth - c.offsetWidth) / 2, behavior: 'smooth' }); };
A.gotoCat = id => {
  St.q = ''; St.cat = id; St.lock = true; haptic('select');
  const s = document.querySelector(`[data-sec="${id}"]`); const hb = $('#hb');
  if (s) hb.scrollTo({ top: Math.max(0, s.offsetTop - 64), behavior: 'smooth' });
  document.querySelectorAll('.catbar .ch').forEach(c => { const on = Number(c.dataset.cat) === id; c.classList.toggle('on', on); if (on) centerChip(c); });
  clearTimeout(A.gotoCat.t); A.gotoCat.t = setTimeout(() => { St.lock = false; }, 1200);
};
A.product = id => {
  const p = prod(id);
  Sh.open('product', () => `<div class="grab"></div><div class="body" style="padding:0 0 8px">
    <div class="pc" style="background:none;min-height:0;cursor:default;padding:12px 16px">
      <div class="im" style="aspect-ratio:1.2;background-color:#1b1b1e;background-size:cover;background-position:center;${p.image ? `background-image:url('${esc(p.image)}')` : ''}">${p.image ? '' : ph(p)}</div>
      <h3 style="font-size:28px;margin:16px 0 8px">${esc(loc(p, 'name'))}</h3><p style="font-size:16px;-webkit-line-clamp:unset;margin:0 0 4px">${esc(loc(p, 'description'))}</p></div>${(p.addons || []).map(prod).filter(Boolean).length ? `<div style="padding:4px 16px 8px"><div class="h2" style="font-size:21px;margin:14px 0 12px">С этим берут</div><div class="hscroll">${p.addons.map(prod).filter(Boolean).map(a => `<div class="rec"><div class="im" ${imgOf(a)}>${a.image ? '' : ph(a)}</div><b>${esc(loc(a, 'name'))}</b><span></span><div data-pill="${a.id}">${pillInner(a)}</div></div>`).join('')}</div></div>` : ''}</div>
    <div class="foot"><button class="btn" onclick="A.add(${p.id});Sh.close('product')">${money(p.price)}</button></div>`);
};

/* address / mode sheet */
A.addrSheet = () => Sh.open('addr', () => `<div class="grab"></div><div class="body">
  <div class="seg" style="position:static;margin:8px 0 18px;padding:5px">
    <button class="${St.mode === 'delivery' ? 'on' : ''}" onclick="A.setMode('delivery')">${I.walk(22, '#fff')} Доставка</button>
    <button class="${St.mode === 'pickup' ? 'on' : ''}" onclick="A.setMode('pickup')">${I.fork(22)} В филиале</button></div>
  ${St.mode === 'delivery' ? `
    ${St.addresses.map(a => `<div class="list-it ${a.id === St.addrId ? 'on' : ''}" onclick="A.pickAddr(${a.id})"><div style="min-width:0"><b>${esc(a.address)}</b><small>${esc([a.entrance && 'подъезд ' + a.entrance, a.floor && 'этаж ' + a.floor, a.apartment && 'кв. ' + a.apartment].filter(Boolean).join(', ') || { home: 'Дом', work: 'Работа', other: 'Другое' }[a.label])}</small></div><button onclick="event.stopPropagation();A.delAddr(${a.id})">${I.trash(22, '#8e8e93')}</button></div>`).join('')}
    <button class="btn gray" style="margin-top:6px" onclick="A.openMap('delivery')">${I.plus(20)} Добавить адрес</button>`
    : `<div class="list-it" onclick="A.openMap('pickup')"><div><b>${esc(curBranch()?.address || 'Выберите филиал')}</b><small>${curBranch() ? esc(curBranch().city) + ' · ' + fmtT(curBranch().open_time) + ' - ' + fmtT(curBranch().close_time) : 'На карте'}</small></div>${I.right()}</div>`}
  </div>`);
A.setMode = m => {
  St.mode = m; LS.set('mode', m);
  if ((m === 'delivery' && !curAddr()) || (m === 'pickup' && !curBranch())) { Sh.close('addr'); return go('map', m); }
  Sh.close('addr'); homeView(); cartChanged();
};
A.pickAddr = id => { St.addrId = id; LS.set('addrId', id); St.mode = 'delivery'; LS.set('mode', 'delivery'); Sh.close('addr'); homeView(); if (Sh.stack.checkout) refreshQuote().then(() => Sh.refresh('checkout')); };
A.delAddr = async id => {
  try { await api('/addresses/' + id, { method: 'DELETE' }); St.addresses = St.addresses.filter(a => a.id !== id); if (St.addrId === id) { St.addrId = St.addresses[0]?.id || null; LS.set('addrId', St.addrId); } homeView(); A.addrSheet(); } catch (e) { toast(e.message); }
};
A.openMap = (m, after) => { St.afterMap = after || null; go('map', m); };

/* ============ cart sheet ============ */
A.cart = () => { haptic('medium'); Sh.open('cart', renderCart, 'tall'); };
function renderCart() {
  const t = totals(); const n = cartCount();
  if (!n) return `<div class="grab"></div><div class="empty">Корзина пуста</div>`;
  const rec = St.menu.products.filter(p => p.recommended && !qty(p.id));
  return `<div class="grab"></div>
  <div class="sh-head"><button class="link-or" onclick="Sh.close('cart')">Закрыть</button><button onclick="A.clearCart()">${I.trash()}</button></div>
  <div class="body">
    ${St.cart.map(c => { const p = prod(c.id); const coin = !!c.coin; return `<div class="ci"><div class="th" ${imgOf(p)}>${p.image ? '' : ph(p)}</div><div class="inf"><h4>${esc(loc(p, 'name'))}</h4>
      <div class="gray-t" style="font-size:15px;line-height:1.3">${coin ? 'Обмен на WendyCoin' : esc(loc(p, 'description').slice(0, 60))}</div>
      <div class="bot"><div class="st"><button onclick="${coin ? 'A.decCoin' : 'A.dec'}(${p.id})">${I.minus()}</button><b>${c.qty}</b><button onclick="${coin ? 'A.addCoin' : 'A.add'}(${p.id})">${I.plus(22)}</button></div>
      <div class="pr">${coin ? `<span class="coin-sm" style="font-size:19px">${p.coin_cost * c.qty} ${I.coin(20)}</span>` : `${p.old_price ? `<s>${money(p.old_price * c.qty)}</s>` : ''}${money(p.price * c.qty)}`}</div></div></div></div>`; }).join('')}
    ${rec.length ? `<div class="h2">Всегда кстати</div><div class="hscroll">${rec.map(p => `<div class="rec"><div class="im" ${imgOf(p)}>${p.image ? '' : ph(p)}</div><b>${esc(loc(p, 'name'))}</b><span></span><button class="price-pill" style="height:42px;font-size:15px" onclick="A.add(${p.id})">${money(p.price)}</button></div>`).join('')}</div>` : ''}
    ${St.promo ? `<div class="promo-ok"><div><b>${esc(St.promo.code)}</b><br><span>${St.promo.percent ? '−' + St.promo.percent + '%' : '−' + money(St.promo.fixed)} применён</span></div><button class="gray-t" onclick="A.removePromo()">${I.x('#8e8e93', 24)}</button></div>`
      : St.promoOpen ? `<div class="promo-box"><input id="pc" placeholder="Промокод" autocapitalize="characters" autocomplete="off" maxlength="30"><button onclick="A.applyPromo()">Применить</button></div><div class="err" id="perr" style="margin:6px 0 0"></div>`
        : `<button class="btn gray promo-btn" onclick="A.openPromo()">Ввести промокод</button>`}
    <div class="h2" style="margin-top:28px">Детали</div>
    <div class="det"><span>${n} ${plural(n, 'товар', 'товара', 'товаров')}</span><span>${money(t.sub)}</span></div>
    ${t.discount ? `<div class="det"><span>Скидка по промокоду</span><span style="color:var(--green)">−${money(t.discount)}</span></div>` : ''}
    <div class="det"><span>WendyCoin</span><span class="coin-sm">+${new Intl.NumberFormat('ru-RU').format(t.coins).replace(/\s/g, NB)} ${I.coin(20)}</span></div>
    ${t.spent ? `<div class="det"><span>Оплата WendyCoin</span><span class="coin-sm">−${t.spent} ${I.coin(20)}</span></div>` : ''}
    <div style="height:10px"></div>
  </div>
  <div class="foot"><button class="btn" onclick="A.checkout()"><span style="font-size:20px">${money(t.total)} ${t.full > t.total ? `<s style="opacity:.6;font-size:18px;margin-left:6px">${money(t.full)}</s>` : ''}</span><small>Оформить заказ</small></button></div>`;
}
A.openPromo = () => {
  St.promoOpen = true; Sh.refresh('cart');
  const i = $('#pc'); if (i) { i.focus(); i.oninput = () => { const p = i.selectionStart; i.value = i.value.toUpperCase(); i.setSelectionRange(p, p); }; i.onkeydown = e => { if (e.key === 'Enter') A.applyPromo(); }; }
};
A.applyPromo = async () => {
  const code = ($('#pc').value || '').trim().toUpperCase(); if (!code) return;
  try {
    const r = await api('/promo/check', { body: { code, subtotal: totals().sub } });
    St.promo = { code: r.code, percent: r.percent, fixed: r.fixed }; LS.set('promo', St.promo); St.promoOpen = false; cartChanged();
  } catch (e) { $('#perr').textContent = e.message; }
};
A.removePromo = () => { St.promo = null; LS.del('promo'); St.promoOpen = false; cartChanged(); };

/* ============ checkout ============ */
A.checkout = async () => {
  if (!St.token) { Sh.closeAll(); toast('Войдите, чтобы оформить заказ'); return go('login'); }
  St.pay = St.pay || 'card';
  if (St.mode === 'pickup' && curBranch()) { const b = curBranch(); const s = slots(b); if (St.pickupTime !== 'asap' && !s.includes(St.pickupTime)) St.pickupTime = isOpen(b) ? 'asap' : (s[0] || 'asap'); if (St.pickupTime === 'asap' && !isOpen(b)) St.pickupTime = s[0] || 'asap'; }
  St.quote = null;
  Sh.open('checkout', renderCheckout, 'full');
  await refreshQuote();
  Sh.refresh('checkout');
};
function payOpts() {
  return [
    { id: 'card', html: `${I.card(26)} Новой картой` },
    ...St.cards.map(c => ({ id: 'c' + c.id, html: `${I.card(26)} ${esc(c.brand)} •••• ${esc(c.last4)}` })),
    { id: 'click', html: I.click(30) },
    { id: 'payme', html: I.payme(30) },
    { id: 'cash', html: `${I.cash(26)} Наличными` },
    ...(St.user ? [{ id: 'coins', html: `${I.coin(26)} WendyCoin · ${new Intl.NumberFormat('ru-RU').format(St.user.coins || 0).replace(/\s/g, NB)}` }] : []),
  ];
}
function renderCheckout() {
  const t = totals(); const n = cartCount(); const del = St.mode === 'delivery';
  const a = curAddr(), b = curBranch();
  let btnHTML = '', disabled = false, btnAct = 'A.placeOrder()';
  if (del) {
    if (!a) { btnHTML = 'Добавить адрес доставки'; btnAct = "Sh.close('checkout');A.openMap('delivery',A.checkout)"; }
    else if (St.quote && !St.quote.ok) { btnHTML = St.quote.error === 'closed' ? 'Пока не принимаем заказы' : St.quote.error === 'radius' ? 'Доставка недоступна' : 'Нет в наличии'; disabled = true; }
    else btnHTML = 'Оформить заказ';
  } else {
    if (!b) { btnHTML = 'Выбрать филиал'; btnAct = "Sh.close('checkout');A.openMap('pickup',A.checkout)"; }
    else btnHTML = 'Оформить заказ';
  }
  const coinNeed = Math.ceil(t.total / (St.menu.settings.coin_value || 1)) + t.spent;
  if (del && St.quote?.ok && St.quote.min_order > t.sub && !disabled) { btnHTML = `Минимальный заказ ${money(St.quote.min_order)}`; disabled = true; }
  if (St.pay === 'coins' && !disabled) {
    if (coinNeed > (St.user?.coins || 0)) { btnHTML = `Не хватает ${coinNeed - (St.user?.coins || 0)} WendyCoin`; disabled = true; }
    else btnHTML = `Оплатить ${coinNeed} WendyCoin`;
  }
  if (St.pay === 'card' && t.total > 0 && !disabled && btnAct === 'A.placeOrder()') { btnHTML = `Добавить карту<small>И оплатить заказ</small>`; btnAct = 'A.cardForm(true)'; }
  const sl = b ? slots(b) : [];
  return `<div class="sh-head" style="padding:max(14px,env(safe-area-inset-top)) 16px 0"><button onclick="Sh.close('checkout')">${I.x()}</button></div>
  <div class="body" style="padding-top:0">
    <div class="co-title">${del ? 'Доставка' : 'В филиале'}</div>
    ${del ? `
      <button class="co-row" onclick="A.checkoutAddr()"><span>${a ? `<b style="font-weight:600">${esc(a.address)}</b><small>${esc([a.entrance && 'подъезд ' + a.entrance, a.floor && 'этаж ' + a.floor, a.apartment && 'кв. ' + a.apartment].filter(Boolean).join(', '))}</small>` : 'Добавить адрес'}</span>${a ? I.right() : I.plus(30)}</button>
      <div class="co-sec">Время доставки</div>
      ${St.quote && !St.quote.ok ? `<div class="co-note">${I.clock(34)}<div><b>${St.quote.error === 'closed' ? 'Пока не принимаем заказы' : 'Доставка недоступна'}</b><span>${esc(St.quote.message)}</span></div></div>`
        : `<div class="co-note">${I.clock(34)}<div><b>Как можно скорее</b><span class="gray-t">Обычно 40–60 минут</span></div></div>${St.quote?.ok ? `<div class="co-note" style="margin-top:10px">${I.pinI(30)}<div><b>Готовит: ${esc(St.quote.branch.name)}</b><span class="gray-t">≈ ${St.quote.distance_km} км от вас</span></div></div>` : ''}`}`
    : `
      <button class="co-row" onclick="Sh.close('checkout');A.openMap('pickup',A.checkout)"><span>${b ? `<b style="font-weight:600">${esc(b.city)}, ${esc(b.address)}</b><small>С ${fmtT(b.open_time)} до ${fmtT(b.close_time)}</small>` : 'Выбрать филиал'}</span>${I.right()}</button>
      <div class="co-sec">Время выдачи</div>
      <div class="opts">
        <button class="opt ${St.pickupTime === 'asap' ? 'on' : ''} ${b && isOpen(b) ? '' : 'dis'}" onclick="${b && isOpen(b) ? "A.setTime('asap')" : "toast('Сейчас закрыто, выберите время')"}">Побыстрее</button>
        ${sl.slice(0, 2).map(s => `<button class="opt ${St.pickupTime === s ? 'on' : ''}" onclick="A.setTime('${s}')">${s}</button>`).join('')}
        <button class="opt ${St.pickupTime !== 'asap' && !sl.slice(0, 2).includes(St.pickupTime) ? 'on' : ''}" onclick="A.otherTime()">${St.pickupTime !== 'asap' && !sl.slice(0, 2).includes(St.pickupTime) ? St.pickupTime : 'Другое'}</button></div>
      <div class="co-sec">Способ получения</div>
      <div class="opts">${[['tray', 'Выдать<br>на подносе'], ['takeaway', 'Самовывоз'], ['table', 'Принести<br>к столику']].map(([k, tx]) => `<button class="meth ${St.pickupMethod === k ? 'on' : ''}" onclick="St.pickupMethod='${k}';Sh.refresh('checkout')">${ILL[k]}${tx}</button>`).join('')}</div>`}
    <div class="co-sec">Оплата</div>
    <div class="opts">${payOpts().map(o => `<button class="opt ${St.pay === o.id ? 'on' : ''}" onclick="St.pay='${o.id}';Sh.refresh('checkout')">${o.html}</button>`).join('')}</div>
    <div class="co-sec">Детали</div>
    <div class="det"><span>${n} ${plural(n, 'товар', 'товара', 'товаров')}</span><span>${money(t.sub)}</span></div>
    ${t.discount ? `<div class="det"><span>Промокод ${esc(St.promo.code)}</span><span style="color:var(--green)">−${money(t.discount)}</span></div>` : ''}
    <div class="det"><span>WendyCoin</span><span class="coin-sm">+${new Intl.NumberFormat('ru-RU').format(t.coins).replace(/\s/g, NB)} ${I.coin(20)}</span></div>
    ${t.spent ? `<div class="det"><span>Оплата WendyCoin</span><span class="coin-sm">−${t.spent} ${I.coin(20)}</span></div>` : ''}
    ${del ? `<div class="det"><span>Доставка</span><span>${t.fee ? money(t.fee) : 'Бесплатно'}</span></div>${St.quote?.ok && St.quote.free_from > 0 && t.fee ? `<div class="hint" style="margin:0 0 6px">Бесплатная доставка от ${money(St.quote.free_from)}</div>` : ''}` : ''}
    <div style="height:30px"></div>
  </div>
  <div class="foot" style="background:#1a1a1d;border-radius:22px 22px 0 0"><div class="tot"><span>Итого</span><span>${money(t.total)}</span></div>
    <button class="btn ${disabled ? 'gray' : ''}" ${disabled ? 'disabled' : ''} onclick="${btnAct}">${btnHTML}</button></div>`;
}
A.checkoutAddr = () => { Sh.close('checkout'); A.addrSheet(); };
A.setTime = t => { St.pickupTime = t; Sh.refresh('checkout'); };
A.otherTime = () => {
  const b = curBranch(); const s = slots(b);
  Sh.open('time', () => `<div class="grab"></div><div class="body"><h2 style="margin:10px 0 16px;font-size:24px">Время выдачи</h2>
    ${s.length ? `<div style="display:grid;grid-template-columns:repeat(4,1fr);gap:10px">${s.map(x => `<button class="opt ${St.pickupTime === x ? 'on' : ''}" style="height:52px;padding:0;justify-content:center;font-size:17px" onclick="A.setTime('${x}');Sh.close('time')">${x}</button>`).join('')}</div>` : '<div class="empty">Сегодня филиал уже не работает</div>'}</div>`);
};

A.cardForm = (thenOrder) => Sh.open('card', () => `<div class="grab"></div><div class="body">
  <h2 style="margin:10px 0 6px;font-size:26px">Новая карта</h2>
  <div class="hint">Платёжная система пока не подключена: введите тестовую карту (например 4242 4242 4242 4242). Номер не сохраняется, хранятся только последние 4 цифры.</div>
  <label class="field"><label>Номер карты</label><input id="cn" inputmode="numeric" maxlength="19" autocomplete="cc-number" placeholder="0000 0000 0000 0000"></label>
  <label class="field"><label>Срок действия</label><input id="ce" inputmode="numeric" maxlength="5" autocomplete="cc-exp" placeholder="ММ/ГГ"></label>
  <div class="err" id="cerr"></div></div>
  <div class="foot"><button class="btn" onclick="A.saveCard(${thenOrder ? 'true' : 'false'})">${thenOrder ? 'Добавить и оплатить' : 'Добавить карту'}</button></div>`, '', null);
document.addEventListener('input', e => {
  if (e.target.id === 'cn') e.target.value = e.target.value.replace(/\D/g, '').slice(0, 16).replace(/(.{4})/g, '$1 ').trim();
  if (e.target.id === 'ce') { let v = e.target.value.replace(/\D/g, '').slice(0, 4); if (v.length > 2) v = v.slice(0, 2) + '/' + v.slice(2); e.target.value = v; }
});
A.saveCard = async thenOrder => {
  try {
    const r = await api('/cards', { body: { number: $('#cn').value, exp: $('#ce').value } });
    St.cards.push(r.card); St.pay = 'c' + r.card.id; Sh.close('card');
    if (thenOrder) A.placeOrder(); else { Sh.refresh('cards'); Sh.refresh('checkout'); }
  } catch (e) { $('#cerr').textContent = e.message; }
};

A.placeOrder = async () => {
  const del = St.mode === 'delivery';
  const pay = St.pay.startsWith('c') && !['cash', 'click', 'coins'].includes(St.pay) ? 'card' : St.pay;
  try {
    const body = { type: del ? 'delivery' : 'pickup', items: St.cart.map(c => ({ product_id: c.id, qty: c.qty, with_coins: !!c.coin })), promo: St.promo?.code || '', payment: pay === 'card' ? 'card' : pay };
    if (del) body.address_id = St.addrId; else { body.branch_id = St.branchId; body.pickup_time = St.pickupTime; body.pickup_method = St.pickupMethod; }
    const r = await api('/orders', { body });
    St.cart = []; St.promo = null; LS.del('promo'); saveCart();
    api('/me').then(m => { St.user = m.user; }).catch(() => { });
    Sh.closeAll(); renderFab(); homeView();
    St.orders = [{ ...r.order, items: [] }, ...(St.orders || [])]; renderFab(); refreshOrders();
    setTimeout(() => haptic('success'), 350);
    Sh.open('done', () => `<div class="body"><div class="success"><div class="ok anim"><svg viewBox="0 0 52 52" width="64" height="64"><path d="M14 27l8 8 16-17" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></svg></div><h2>Заказ №${r.order.id} оформлен</h2>
      <p>Готовит: ${esc(r.branch_name)}<br>${del ? 'Мы сообщим, когда ресторан примет заказ и курьер выедет к вам.' : `Заказ будет готов ${r.order.pickup_time === 'asap' ? 'как можно скорее' : 'к ' + esc(r.order.pickup_time)}.`}<br>Сумма: ${money(r.order.total)}${r.order.coins_spent ? ` + ${r.order.coins_spent} WendyCoin` : ''}</p></div></div>
      <div class="foot"><button class="btn" onclick="Sh.close('done')">Отлично</button></div>`);
  } catch (e) { toast(e.message); }
};

/* ============ profile ============ */
A.profile = async () => {
  if (!St.token) return go('login');
  api('/orders').then(r => { St.orders = r.orders; Sh.refresh('profile'); }).catch(() => { });
  Sh.open('profile', renderProfile, 'full');
};
const ST_NAMES = { new: 'Ожидает подтверждения', cooking: 'Готовится', ready: 'Готов', delivering: 'В пути', done: 'Выполнен', cancelled: 'Отменён' };
function renderProfile() {
  const u = St.user || {}; const promos = St.menu.promos || [];
  return `<div class="sh-head" style="padding:max(14px,env(safe-area-inset-top)) 16px 0"><button class="circle" style="width:50px;height:50px" onclick="Sh.close('profile')">${I.xw(22)}</button>
    <div style="display:flex;align-items:center;gap:8px"><button class="pill" style="height:50px" onclick="A.support()">${I.support(22)} Поддержка</button>
    <div style="display:flex;align-items:center"><div class="avatar" style="width:50px;height:50px">${avatarInner()}</div><button class="circle" style="width:50px;height:50px;margin-left:-8px;background:#1b1b1e;border:3px solid var(--bg)" onclick="A.settings()">${I.gear(22)}</button></div></div></div>
  <div class="body" style="padding-top:14px">
    <div style="font-size:30px;font-weight:700;margin:6px 4px 16px">${esc(u.name || 'Гость')}<div class="gray-t" style="font-size:16px;font-weight:600;margin-top:2px">${esc(u.phone || '')}</div></div>
    <div class="tiles">
      <button class="tile dash" onclick="Sh.close('profile');A.coins()"><div>${I.coin(54)}</div><div><div class="orange" style="font-size:24px">${new Intl.NumberFormat('ru-RU').format(u.coins || 0).replace(/\s/g, NB)} WendyCoin</div><span class="tag" style="margin-top:10px">Копите коины</span></div></button>
      <button class="tile" onclick="Sh.close('profile')"><span>${St.orders.length ? 'Закажите ещё' : 'Сделайте первый заказ'}</span><span class="tag">Смотреть меню</span></button>
      <button class="tile" onclick="A.cards()"><span>${I.card(40)}<br>Способы оплаты</span><span class="tag">Карты</span></button>
      <button class="tile" onclick="Sh.close('profile');A.addrSheet()"><span>${I.pinI(38)}<br>Мои адреса</span><span class="tag">Адреса</span></button>
    </div>
    ${promos.length ? `<div class="h2">Акции</div>${promos.map(p => `<div class="tk"><div class="tk-l"><div><div class="tk-eb">${esc(loc(p, 'info') || 'НА ЛЮБОЙ ТИП ЗАКАЗА')}</div><div class="tk-h">${esc(loc(p, 'title'))}</div>${p.valid_until ? `<div class="tk-d">до ${new Date(p.valid_until + 'T00:00:00').toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' })}</div>` : ''}</div>${St.promo?.code === p.code ? `<button class="tk-btn" onclick="A.removePromo();Sh.refresh('profile')">Отменить</button>` : `<button class="tk-btn" onclick="A.usePromo('${esc(p.code)}')">Применить</button>`}</div><div class="tk-r"><div class="tk-info">${I.info(11, '#bcbcc2')}</div><div class="tk-art"><img class="tk-gold" src="/img/coin.png" alt=""><div class="tk-pc">%</div><span class="tk-star s1">✦</span><span class="tk-star s2">✦</span></div></div></div>`).join('')}` : ''}
    ${St.orders.length ? `<div class="h2">Мои заказы</div>${St.orders.map(o => `<div class="ord"><div class="t"><span>Заказ №${o.id}</span><span>${money(o.total)}</span></div>
      <div class="s"><span class="st-tag st-${esc(o.status)}">${ST_NAMES[o.status] || o.status}</span> · ${o.type === 'delivery' ? 'Доставка' : 'В филиале'} · ${esc(String(o.created_at).slice(0, 16))}<br>${o.items.map(i => esc(prod(i.product_id) ? loc(prod(i.product_id), 'name') : i.name) + ' × ' + i.qty).join(', ')}</div>${orderActions(o)}</div>`).join('')}` : ''}
    <div style="height:20px"></div>
  </div>
  <a class="powered pf" href="https://t.me/anvarbek707" target="_blank" rel="noopener">Powered by <i></i> <b>ITG</b></a>`;
}
A.usePromo = async code => {
  try { const r = await api('/promo/check', { body: { code, subtotal: Math.max(totals().sub, 1) } }); St.promo = { code: r.code, percent: r.percent, fixed: r.fixed }; LS.set('promo', St.promo); toast('Промокод ' + code + ' применён'); Sh.refresh('profile'); } catch (e) { toast(e.message); }
};
A.cards = () => Sh.open('cards', () => `<div class="grab"></div><div class="body"><h2 style="margin:10px 0 16px;font-size:26px">Способы оплаты</h2>
  ${St.cards.map(c => `<div class="list-it"><div>${I.card(22)} <b>${esc(c.brand)} •••• ${esc(c.last4)}</b><small>до ${esc(c.exp)}</small></div><button onclick="A.delCard(${c.id})">${I.trash(22, '#8e8e93')}</button></div>`).join('') || '<div class="empty" style="padding:24px">Карт пока нет</div>'}
  <button class="btn" style="margin-top:8px" onclick="A.cardForm(false)">Добавить карту</button></div>`);
A.delCard = async id => { try { await api('/cards/' + id, { method: 'DELETE' }); St.cards = St.cards.filter(c => c.id !== id); if (St.pay === 'c' + id) St.pay = 'card'; Sh.refresh('cards'); } catch (e) { toast(e.message); } };
const avatarInner = () => `<img src="/img/avatars/${St.user?.avatar > 0 ? St.user.avatar : 9}.png" alt="">`;
A.settings = () => {
  if (!St.token) return go('login');
  St.draft = { name: St.user.name, notify: !!St.user.notify };
  Sh.open('settings', renderSettings, 'full');
};
const fmtFull = p => (String(p).startsWith('+998') ? '+998 ' + fmtPhone(p.slice(4), CCS.uz) : String(p).startsWith('+7') ? '+7 ' + fmtPhone(p.slice(2), CCS.ru) : p);
function renderSettings() {
  const u = St.user, d = St.draft;
  return `<div class="sh-head" style="padding:max(14px,env(safe-area-inset-top)) 18px 0;justify-content:flex-end"><button class="link-or" onclick="A.saveSettings()">Готово</button></div>
  <div class="body" style="padding:0">
    <div style="position:relative;width:184px;height:184px;margin:10px auto 36px"><div class="ava-big">${avatarInner()}</div>
      <button class="pill" style="position:absolute;left:50%;bottom:-22px;transform:translateX(-50%);white-space:nowrap;background:#2c2c30" onclick="A.avatarPicker()">Изменить аватар</button></div>
    <div class="set-f"><small>Ваше имя в ${esc(St.menu.settings.brand)}</small><input id="sn" value="${esc(d.name)}" maxlength="30" oninput="St.draft.name=this.value"></div>
    <button class="set-f" style="width:100%;text-align:left" onclick="A.changePhone()"><small>Телефон</small><div style="display:flex;justify-content:space-between;align-items:center"><span style="font-size:19px">${esc(fmtFull(u.phone))}</span><span class="link-or" style="font-size:15px">Изменить</span></div></button>
    <div class="set-f" style="display:flex;align-items:center;gap:14px;border:0"><div style="flex:1"><b style="font-size:19px">Разрешить уведомления</b><small style="margin:4px 0 0">О рекламных предложениях и новинках в пушах и СМС</small></div><div class="sw ${d.notify ? 'on' : ''}" onclick="St.draft.notify=!St.draft.notify;this.classList.toggle('on',St.draft.notify)"></div></div>
    <div style="height:14px;background:#000"></div>
    <button class="set-r" onclick="A.langSheet()"><span>Язык приложения</span><span style="display:flex;align-items:center;gap:8px"><span class="gray-t">${LANG === 'uz' ? 'O‘zbekcha' : 'Русский'}</span>${I.right()}</span></button>
    <button class="set-r" onclick="A.legal()">Правовые документы ${I.right()}</button>
    <div style="height:14px;background:#000"></div>
    <button class="set-r" onclick="A.logout()">Выйти из профиля</button>
    <button class="set-r" style="color:var(--red)" onclick="A.deleteAccount()">Удалить аккаунт</button>
    <div style="height:30px"></div>
  </div>`;
}
A.saveSettings = async () => {
  try {
    const r = await api('/me', { method: 'PUT', body: { name: St.draft.name, notify: St.draft.notify } });
    St.user = r.user; Sh.close('settings'); Sh.refresh('profile'); homeView();
  } catch (e) { toast(e.message); }
};
A.avatarPicker = () => {
  St.pickAva = St.user.avatar || 9;
  Sh.open('avatar', () => {
    const cur = St.user.avatar || 9, sel = St.pickAva;
    return `<div class="sh-head" style="padding:max(14px,env(safe-area-inset-top)) 16px 0"><button onclick="Sh.close('avatar')">${I.x()}</button><b style="font-size:18px">Аватар</b><span style="width:28px"></span></div>
    <div style="flex:none;display:grid;place-items:center;padding:16px 0 26px"><div class="ava-big" style="width:230px;height:230px"><img src="/img/avatars/${sel}.png" alt=""></div></div>
    <div class="body" style="background:var(--card);border-radius:28px 28px 0 0;padding:20px 12px 110px">
      <div class="gray-t" style="font-size:13px;font-weight:600;letter-spacing:.04em;margin:0 8px 14px">ВАШИ АВАТАРЫ</div>
      <div class="ava-grid">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => `<button class="ava-it ${n === sel ? 'on' : ''}" onclick="St.pickAva=${n};Sh.refresh('avatar')"><img src="/img/avatars/${n}.png" alt=""></button>`).join('')}</div></div>
    <div class="foot" style="position:absolute;left:0;right:0;bottom:0;background:linear-gradient(transparent,var(--card) 40%)"><button class="btn" ${sel === cur ? 'disabled' : ''} onclick="A.setAvatar()">${sel === cur ? 'Установлен' : 'Установить'}</button></div>`;
  }, 'full');
};
/* banner viewer: the whole picture; a button to the banner's link only when the admin set one */
A.banner = id => {
  const list = (St.menu.banners || []).filter(x => x.active !== 0);
  let i = Math.max(0, list.findIndex(x => x.id === id)), timer = null;
  const DUR = 6000;
  const show = () => {
    clearTimeout(timer);
    const b = list[i]; if (!b) return Sh.close('banner');
    const link = /^https?:\/\//i.test(b.link || '') ? b.link : '';
    const w = document.querySelector('[data-sh=banner] .stv');
    w.innerHTML = `<div class="st-bars">${list.map((_, k) => `<i><b class="${k < i ? 'done' : k === i ? 'run' : ''}" style="animation-duration:${DUR}ms"></b></i>`).join('')}</div>
      <button class="st-x" onclick="Sh.close('banner')">${I.xw(26)}</button>
      <div class="st-img">${b.image ? `<img src="${esc(b.image)}" alt="">` : `<div class="st-txt" style="background:${esc(b.color)}">${esc(loc(b, 'title'))}</div>`}</div>
      <div class="st-prev"></div><div class="st-next"></div>
      ${link ? `<a class="btn st-btn" href="${esc(link)}" target="_blank" rel="noopener noreferrer">Подробнее</a>` : ''}`;
    w.querySelector('.st-prev').onclick = () => { if (i > 0) { i--; haptic('select'); show(); } };
    w.querySelector('.st-next').onclick = () => { haptic('select'); i++; show(); };
    timer = setTimeout(() => { i++; show(); }, DUR);
  };
  Sh.open('banner', () => '<div class="stv"></div>', 'full story-sheet', () => clearTimeout(timer));
  const sheet = document.querySelector('[data-sh=banner] .sheet');
  let y0 = null;
  sheet.addEventListener('touchstart', e => { y0 = e.touches[0].clientY; }, { passive: true });
  sheet.addEventListener('touchend', e => { if (y0 !== null && e.changedTouches[0].clientY - y0 > 90) Sh.close('banner'); y0 = null; });
  show();
};
A.setAvatar = async () => {
  try { const r = await api('/me', { method: 'PUT', body: { avatar: St.pickAva } }); St.user = r.user; Sh.close('avatar'); Sh.refresh('settings'); Sh.refresh('profile'); homeView(); } catch (e) { toast(e.message); }
};

/* change phone: new number -> code sent to the NEW number -> confirm */
A.changePhone = () => {
  const S = { step: 1, digits: '', err: '', left: 0, t: null };
  const tickStart = left => {
    S.left = left; clearInterval(S.t);
    S.t = setInterval(() => {
      S.left = Math.max(0, S.left - 1);
      const n = $('#pcl'); if (n) n.textContent = S.left ? `Новый код через ${S.left} сек` : '';
      const b = $('#pcr'); if (b) b.disabled = S.left > 0;
      if (!S.left) clearInterval(S.t);
    }, 1000);
  };
  const render = () => {
    Sh.refresh('phonechg');
    const p = $('#pcp');
    if (p) {
      p.oninput = () => { S.digits = cleanDigits(p.value); p.value = fmtPhone(S.digits); $('#pcb').disabled = S.digits.length !== ccOf().n; $('#pce').textContent = ''; };
      onCc('pccs', () => { S.digits = S.digits.slice(0, ccOf().n); render(); });
      p.focus();
    }
    const c = $('#pcc');
    if (c) { c.oninput = () => { c.value = c.value.replace(/\D/g, '').slice(0, 4); if (c.value.length === 4) A.pcVerify(); }; c.focus(); }
  };
  A.pcSend = async () => {
    if (S.digits.length !== ccOf().n) return;
    try {
      const r = await api('/me/phone/request', { body: { phone: ccOf().code + S.digits } });
      S.step = 2; render(); tickStart(r.resend_in);
    } catch (e) {
      if (e.data?.resend_in) { S.step = 2; render(); tickStart(e.data.resend_in); }
      else { const n = $('#pce'); if (n) n.textContent = e.message; }
    }
  };
  A.pcVerify = async () => {
    try {
      const r = await api('/me/phone/verify', { body: { phone: ccOf().code + S.digits, code: $('#pcc').value } });
      St.user = r.user; Sh.close('phonechg'); Sh.refresh('settings'); toast('Номер обновлён');
    } catch (e) { $('#pce').textContent = e.message; $('#pcc').value = ''; }
  };
  Sh.open('phonechg', () => S.step === 1 ? `<div class="grab"></div><div class="body" style="padding:12px 16px 16px">
      <h2 style="margin:10px 4px 18px;font-size:25px">Новый номер телефона</h2>
      <div class="phone-box">${ccBox('pccs')}<input id="pcp" type="tel" inputmode="numeric" placeholder="Номер телефона" maxlength="14" value="${fmtPhone(S.digits)}"></div>
      <div class="err" id="pce"></div></div>
      <div class="foot"><button class="btn" id="pcb" ${S.digits.length === ccOf().n ? '' : 'disabled'} onclick="A.pcSend()">Получить код</button></div>`
    : `<div class="grab"></div><div class="body" style="padding:12px 16px 16px">
      <h2 style="margin:10px 4px 6px;font-size:25px">Введите код из <span style="color:var(--tg)">Telegram</span></h2>
      <div class="gray-t" style="margin:0 4px 18px">на номер ${ccOf().code} ${fmtPhone(S.digits)}</div>
      <input id="pcc" class="name-input" style="margin:0;letter-spacing:.6em;text-indent:.6em" inputmode="numeric" autocomplete="one-time-code" maxlength="4" placeholder="••••">
      <div class="err" id="pce"></div><div class="gray-t" id="pcl" style="text-align:center;margin-top:8px"></div></div>
      <div class="foot"><button class="btn gray" id="pcr" disabled onclick="A.pcSend()">Получить новый код</button></div>`,
  '', () => clearInterval(S.t));
  render();
};
A.deleteAccount = () => Sh.open('delacc', () => `<div class="grab"></div><div class="body" style="padding:18px 20px 8px">
  <h2 style="margin:6px 0 10px;font-size:25px">Удалить аккаунт?</h2>
  <p class="gray-t" style="font-size:16px;line-height:1.45;margin:0 0 6px">Будут безвозвратно удалены ваш профиль, адреса, карты, переписка с поддержкой и <b style="color:#fff">${new Intl.NumberFormat('ru-RU').format(St.user?.coins || 0).replace(/\s/g, NB)} WendyCoin</b>. Восстановить их будет нельзя.</p></div>
  <div class="foot"><button class="btn" style="background:var(--red)" onclick="A.deleteAccountGo()">Удалить навсегда</button><button class="btn gray" style="margin-top:10px" onclick="Sh.close('delacc')">Отмена</button></div>`);
A.deleteAccountGo = async () => {
  try {
    await api('/me', { method: 'DELETE' });
    logoutLocal(); St.addrId = null; St.branchId = null; St.orders = []; St.cart = []; St.promo = null; ['addrId', 'branchId', 'cart', 'promo'].forEach(k => LS.del(k)); PH_DIGITS = '';
    Sh.closeAll(); toast('Аккаунт удалён'); go('login');
  } catch (e) { toast(e.message); }
};
A.langSheet = () => Sh.open('lang', () => `<div class="grab"></div><div class="body" style="padding:14px 16px 6px">
  <h2 style="margin:6px 4px 16px;font-size:24px">Язык приложения</h2>
  ${[['ru', 'Русский'], ['uz', 'O‘zbekcha']].map(([k, t]) => `<button class="list-it ${LANG === k ? 'on' : ''}" onclick="setLang('${k}')"><b>${t}</b>${LANG === k ? I.check(22) : ''}</button>`).join('')}</div><div style="height:16px"></div>`);
A.logout = () => Sh.open('logoutask', () => `<div class="grab"></div><div class="body" style="padding:18px 20px 6px;text-align:center">
  <h2 style="margin:6px 0 8px;font-size:24px">Выйти из профиля?</h2><p class="gray-t" style="margin:0;font-size:16px">Корзина и адреса сохранятся в вашем аккаунте</p></div>
  <div class="foot" style="display:flex;gap:10px"><button class="btn gray" onclick="Sh.close('logoutask')">Отмена</button><button class="btn" onclick="Sh.close('logoutask');A.logoutGo()">Выйти</button></div>`);
A.logoutGo = async () => { try { await api('/logout', { method: 'POST', body: {} }); } catch { /* ignore */ } logoutLocal(); St.addrId = null; St.orders = []; PH_DIGITS = ''; go('login'); };

/* ============ boot ============ */
async function loadUserData() {
  const [a, c] = await Promise.all([api('/addresses'), api('/cards')]);
  St.addresses = a.addresses; St.cards = c.cards;
  LS.set('addrCache', St.addresses);
  if (!St.addresses.find(x => x.id === St.addrId)) St.addrId = St.addresses[0]?.id || null;
  LS.set('addrId', St.addrId);
}
// a newer menu from the server (prices, photos, hidden products): applied right away when the menu is on screen
async function freshMenu() {
  try {
    const m = await api('/menu');
    LS.set('menuCache', m);
    if (JSON.stringify(m) === JSON.stringify(St.menu)) return;
    St.menu = m; cartChanged();
    if (document.getElementById('hb') && !Object.keys(Sh.stack).length) { const y = $('#hb').scrollTop; homeView(); $('#hb').scrollTop = y; }
  } catch { setTimeout(freshMenu, 15000); } // the server is waking up: try again
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && St.menu) freshMenu(); });
(async function boot() {
  try {
    // the menu and the profile are saved on the phone: without the internet the app still opens with them
    const menuCache = LS.get('menuCache', null);
    try { St.menu = await apiQuick('/menu', 6000); LS.set('menuCache', St.menu); } catch (e) { if (!menuCache) throw e; St.menu = menuCache; setTimeout(freshMenu, 1500); }
    document.body.classList.toggle('img-circle', St.menu.settings.product_image_shape === 'circle'); // admin: round or square product photos
    if (St.token) {
      try { St.user = (await apiQuick('/me', 6000, { noLogout: true })).user; LS.set('userCache', St.user); await loadUserData(); refreshOrders(); } catch (e) {
        if (e.status === 401) logoutLocal(); // signed out on the server
        else { St.user = St.user || LS.get('userCache', null); St.addresses = St.addresses.length ? St.addresses : LS.get('addrCache', []); if (!St.user) logoutLocal(); } // no internet: keep the session
      }
    }
    if (St.branchId && !curBranch()) St.branchId = null;
    cartChanged();
    go(St.user ? 'home' : 'login');
  } catch (e) {
    $('#view').innerHTML = `<div class="empty">Не удалось загрузить меню.<br>${esc(e.message)}</div>`;
  }
})();
