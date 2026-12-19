// 함께 떠나요 · 여행 플래너
// 데이터: Supabase(설정 시) 또는 이 브라우저(데모 모드)
// 지도: Leaflet + OpenStreetMap, 장소 검색: Nominatim
(() => {
'use strict';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() :
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => { const r = crypto.getRandomValues(new Uint8Array(1))[0] & 15; return (c === 'x' ? r : (r & 3) | 8).toString(16); }));
const isUuid = s => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s || '');
// 날짜별 색: 핀(파스텔)과 지도 선(조금 진하게)
const PIN = ['#8ecae6', '#f7b9a1', '#c3b5f0', '#a8dcd1', '#f5d58a', '#f4b6c8', '#a9c4f5'];
const LINE = ['#4fa3cc', '#e98a66', '#8f7ee0', '#5fb8a5', '#d9a93a', '#e07f9c', '#6f95e0'];
const THEMES = ['sky', 'peach', 'lav', 'mint', 'lemon'];
const CUR = { KRW: '원', JPY: '엔', USD: '$', EUR: '€', CNY: '위안', THB: '바트', VND: '동', TWD: 'TWD' };
const WD = '일월화수목금토';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
};
const devId = (() => { let d = store.get('devId', ''); if (!d) { d = uuid(); store.set('devId', d); } return d; })();
const WCATS = ['전체', '맛집', '카페', '관광', '쇼핑', '숙소', '기타'];
const mobile = () => matchMedia('(max-width:900px)').matches;

/* ================= 데이터 계층 ================= */
const cfg = window.TRIP_CONFIG || {};
const DEMO = !(cfg.SUPABASE_URL && cfg.SUPABASE_KEY && window.supabase);

function supaApi() {
  const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
  const call = async (fn, args) => { const { data, error } = await sb.rpc(fn, args); if (error) throw error; return data; };
  let chan = null;
  return {
    create: data => call('create_trip', { p_data: data }),
    load: id => call('get_trip', { p_trip: id }),
    updateTrip: (id, data) => call('update_trip', { p_trip: id, p_data: data }),
    deleteTrip: id => call('delete_trip', { p_trip: id }),
    put: (id, e) => call('put_entry', { p_trip: id, p_id: e.id, p_kind: e.kind, p_data: e.data }),
    del: (id, eid) => call('delete_entry', { p_trip: id, p_id: eid }),
    subscribe(id, onChange) {
      try {
        chan = sb.channel('trip-' + id, { config: { broadcast: { self: false } } })
          .on('broadcast', { event: 'changed' }, () => onChange())
          .subscribe();
      } catch (_) { chan = null; }
      return () => { if (chan) sb.removeChannel(chan); chan = null; };
    },
    ping() { try { chan?.send({ type: 'broadcast', event: 'changed', payload: {} }); } catch (_) {} }
  };
}
function localApi() {
  const K = 'demo-db';
  const db = () => store.get(K, {});
  const save = d => store.set(K, d);
  return {
    async create(data) { const d = db(), id = uuid(); d[id] = { data, entries: {} }; save(d); return id; },
    async load(id) { const t = db()[id]; if (!t) return null; return { trip: { ...t.data, id }, entries: Object.entries(t.entries).map(([eid, e]) => ({ id: eid, ...e })) }; },
    async updateTrip(id, data) { const d = db(); if (d[id]) { d[id].data = data; save(d); } },
    async deleteTrip(id) { const d = db(); delete d[id]; save(d); },
    async put(id, e) { const d = db(); if (!d[id]) throw new Error('trip not found'); d[id].entries[e.id] = { kind: e.kind, data: e.data }; save(d); },
    async del(id, eid) { const d = db(); if (d[id]) { delete d[id].entries[eid]; save(d); } },
    subscribe(id, onChange) { const f = ev => { if (ev.key === K) onChange(); }; addEventListener('storage', f); return () => removeEventListener('storage', f); },
    ping() {}
  };
}
const api = DEMO ? localApi() : supaApi();

/* ================= 상태 ================= */
const S = { tripId: null, trip: null, entries: [], day: 0, editId: null, pick: false, tab: 'plan', view: 'plan', wcat: '전체', showWish: store.get('showWish', true), mode: 'item', fromWish: null };
let myName = store.get('myName', '');
let unsub = null, pollTimer = null;

const items = () => S.entries.filter(e => e.kind === 'item').map(e => ({ id: e.id, ...e.data }));
const checks = () => S.entries.filter(e => e.kind === 'check').map(e => ({ id: e.id, ...e.data }));
const costs = () => S.entries.filter(e => e.kind === 'cost').map(e => ({ id: e.id, ...e.data }));
const wishes = () => S.entries.filter(e => e.kind === 'wish').map(e => ({ id: e.id, ...e.data }));
const votes = () => S.entries.filter(e => e.kind === 'vote').map(e => ({ id: e.id, ...e.data }));
const sorted = () => items().sort((a, b) => (a.day - b.day) || ((a.order ?? 0) - (b.order ?? 0)));
const visible = () => S.day === -1 ? sorted() : sorted().filter(i => i.day === S.day);

/* ================= 날짜 ================= */
const pd = s => { const [y, m, d] = (s || '').split('-').map(Number); return y ? new Date(y, m - 1, d) : null; };
const fmt = d => `${d.getMonth() + 1}/${d.getDate()} (${WD[d.getDay()]})`;
const fmtDot = d => `${d.getMonth() + 1}.${d.getDate()} (${WD[d.getDay()]})`;
const today = () => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); };
const nDays = t => { const a = pd(t?.start), b = pd(t?.end); if (!a || !b) return 1; return Math.min(30, Math.max(1, Math.round((b - a) / 864e5) + 1)); };
const dayDate = (t, i) => { const a = pd(t?.start); if (!a) return null; const d = new Date(a); d.setDate(d.getDate() + i); return d; };
const dayLabel = i => { const d = dayDate(S.trip, i); return `Day ${i + 1}${d ? ' · ' + fmt(d) : ''}`; };
function ddayOf(t) {
  const a = pd(t?.start), b = pd(t?.end); if (!a) return { txt: '', sub: '', past: false };
  const dd = Math.round((a - today()) / 864e5);
  if (dd > 0) return { txt: 'D-' + dd, sub: '출발까지', past: false };
  if (dd === 0) return { txt: 'D-DAY', sub: '오늘 출발', past: false };
  if (b && today() <= b) return { txt: `Day ${1 - dd}`, sub: '여행 중', past: false };
  return { txt: '다녀옴', sub: '추억 정리 중', past: true };
}

/* ================= 위치 ================= */
function parseLoc(s) {
  s = (s || '').trim(); if (!s) return null;
  const m = s.match(/!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/) || s.match(/@(-?\d+\.\d+),(-?\d+\.\d+)/) ||
    s.match(/[?&](?:q|query|ll|center)=(-?\d+\.\d+)(?:,|%2C)\s*(-?\d+\.\d+)/i) || s.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = +m[1], lng = +m[2];
  return Math.abs(lat) <= 90 && Math.abs(lng) <= 180 ? { lat, lng } : null;
}
const hasLL = i => Number.isFinite(i.lat) && Number.isFinite(i.lng);
function km(a, b) {
  const R = 6371, r = x => x * Math.PI / 180, dLat = r(b.lat - a.lat), dLng = r(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
const kmTxt = d => d < 1 ? Math.round(d * 1000 / 10) * 10 + 'm' : (d < 10 ? d.toFixed(1) : Math.round(d)) + 'km';
// Google 지도 링크: 붙여 넣은 공유 링크가 있으면 그대로, 없으면 "장소 이름 + 좌표 근처" 검색으로 열어 이름이 보이게 함
const GMAP_RE = /^https:\/\/((www\.)?google\.[a-z.]+\/maps|maps\.google\.[a-z.]+|maps\.app\.goo\.gl|goo\.gl\/maps)/i;
const gUrl = i => (i.gmap && GMAP_RE.test(i.gmap)) ? i.gmap
  : hasLL(i) ? `https://www.google.com/maps/search/${encodeURIComponent(i.name)}/@${i.lat},${i.lng},17z`
  : 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(i.name + ' ' + (S.trip?.dest || ''));
const kUrl = i => hasLL(i) ? `https://map.kakao.com/link/map/${encodeURIComponent(i.name)},${i.lat},${i.lng}` : 'https://map.kakao.com/link/search/' + encodeURIComponent(i.name);
let lastGeo = 0;
async function searchPlaces(q, near) {
  const wait = 1100 - (Date.now() - lastGeo); if (wait > 0) await new Promise(r => setTimeout(r, wait)); // Nominatim: 초당 1회
  lastGeo = Date.now();
  const p = new URLSearchParams({ format: 'jsonv2', q, limit: '6', 'accept-language': 'ko' });
  if (near) p.set('viewbox', [near.lng - .6, near.lat + .6, near.lng + .6, near.lat - .6].join(','));
  const r = await fetch('https://nominatim.openstreetmap.org/search?' + p);
  if (!r.ok) throw new Error('search failed');
  return (await r.json()).map(x => ({ name: x.name || x.display_name.split(',')[0], addr: x.display_name, lat: +x.lat, lng: +x.lon }));
}

/* ================= 공통 UI ================= */
function note(t) { const n = $('#note'); n.textContent = t || ''; n.classList.toggle('hide', !t); }
function toast(t) { document.querySelectorAll('.toast').forEach(x => x.remove()); const d = document.createElement('div'); d.className = 'toast'; d.setAttribute('role', 'status'); d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), 2400); }
function fail(e) { console.error(e); toast('저장하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.'); refresh(); }
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) {
    const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (_) {} ta.remove(); return ok;
  }
}
const tripUrl = id => location.origin + location.pathname + '?trip=' + id;
const themeOf = t => THEMES.includes(t?.theme) ? t.theme : 'sky';
function openModal(id) { $(id).classList.remove('hide'); }
function closeModal(id) { $(id).classList.add('hide'); }
const closeModals = () => document.querySelectorAll('.modal').forEach(m => m.classList.add('hide'));

/* ================= 내 여행 목록 (이 기기) ================= */
const myTrips = () => store.get('myTrips', []);
function rememberTrip(t) {
  const l = myTrips().filter(x => x.id !== t.id);
  l.unshift({ id: t.id, title: t.title, dest: t.dest, start: t.start, end: t.end, theme: themeOf(t), places: items().length });
  store.set('myTrips', l.slice(0, 30));
}
function forgetTrip(id) { store.set('myTrips', myTrips().filter(x => x.id !== id)); try { localStorage.removeItem('tripcache:' + id); } catch (_) {} }

/* ================= 화면 전환 ================= */
function route() {
  const id = new URLSearchParams(location.search).get('trip');
  if (isUuid(id)) openTrip(id); else showHome();
}
function tripCard(t) {
  const d = ddayOf(t), a = pd(t.start), b = pd(t.end);
  return `<a class="tripcard th-${esc(themeOf(t))}" href="?trip=${esc(t.id)}">
   <div class="strip"><b>${esc(t.title)}</b>${d.txt ? `<span class="chip">${esc(d.txt)}</span>` : ''}</div>
   <div class="info">${esc(t.dest)}${a ? ` · ${esc(fmtDot(a))}${b ? ' – ' + esc(fmtDot(b)) : ''}` : ''}${t.places ? ` · 장소 ${esc(t.places)}곳` : ''}</div></a>`;
}
function showHome() {
  stopSync(); S.tripId = null; S.trip = null;
  document.body.classList.remove('intrip');
  $('#homeView').classList.remove('hide'); $('#tripView').classList.add('hide'); $('#shareBtn').classList.add('hide');
  document.title = '함께 떠나요 · 여행 플래너'; note(DEMO ? '데모 모드예요. 이 브라우저에만 저장되고 일행과 공유되지 않아요. (config.js 설정 전)' : '');
  const l = myTrips(), up = l.filter(t => !ddayOf(t).past).sort((a, b) => String(a.start).localeCompare(String(b.start))), past = l.filter(t => ddayOf(t).past);
  $('#upTrips').innerHTML = up.length ? up.map(tripCard).join('') : '<p class="muted">아직 없어요. 새 여행을 만들거나 일행에게 받은 링크를 열면 여기에 모여요.</p>';
  $('#pastWrap').classList.toggle('hide', !past.length);
  $('#pastTrips').innerHTML = past.map(tripCard).join('');
}
async function openTrip(id) {
  document.body.classList.add('intrip');
  $('#homeView').classList.add('hide'); $('#tripView').classList.remove('hide'); $('#shareBtn').classList.remove('hide');
  if (S.tripId !== id) { stopSync(); S.tripId = id; S.trip = null; S.entries = []; S.day = 0; S.editId = null; setTab('plan'); }
  initMap();
  const ok = await refresh(true);
  if (!ok) return;
  startSync();
  if (!myName && !store.get('nameAsked', false)) { store.set('nameAsked', true); openModal('#nameModal'); $('#nmName').focus(); }
}
async function refresh(first) {
  const id = S.tripId; if (!id) return false;
  try {
    const r = await api.load(id);
    if (id !== S.tripId) return false;
    const plan = $('#tripView .plan'), ex = $('#tripView .extras');
    if (!r) {
      forgetTrip(id);
      $('#heroIn').innerHTML = '<div><h1>여행을 찾을 수 없어요</h1><p class="meta">링크가 잘못되었거나 삭제된 여행이에요.</p><a class="edit" href="./">처음으로</a></div>';
      plan.classList.add('hide'); ex.classList.add('hide');
      return false;
    }
    plan.classList.remove('hide'); ex.classList.remove('hide');
    S.trip = r.trip; S.entries = r.entries || []; S.offline = false;
    store.set('tripcache:' + id, r);
    rememberTrip(S.trip); document.title = S.trip.title + ' · 함께 떠나요';
    note(!DEMO ? '' : (cfg.SUPABASE_URL && !window.supabase) ? 'Supabase 연결 도구를 불러오지 못해 데모 모드로 열었어요. 새로고침해 주세요. 지금 입력한 내용은 일행에게 보이지 않아요.' : '데모 모드예요. 이 브라우저에만 저장되고 일행과 공유되지 않아요. (config.js 설정 전)');
    renderAll(first);
    return true;
  } catch (e) {
    console.error(e);
    const cached = store.get('tripcache:' + id, null);
    if (cached && id === S.tripId) {
      if (!S.trip || first) { S.trip = cached.trip; S.entries = cached.entries || []; renderAll(first); }
      S.offline = true;
      note('인터넷에 연결되지 않아 마지막으로 저장된 일정을 보여 드려요. 연결되면 자동으로 새로 불러와요. 지금은 수정해도 저장되지 않아요.');
      $('#tripView .plan').classList.remove('hide'); $('#tripView .extras').classList.remove('hide');
      return true;
    }
    note('여행을 불러오지 못했어요. 인터넷 연결을 확인해 주세요. 계속 안 되면 Supabase 프로젝트가 일시 정지됐는지 확인해 주세요.');
    if (first) $('#heroIn').innerHTML = '<div><h1>불러오지 못했어요</h1></div>';
    return false;
  }
}
function startSync() {
  stopSync();
  unsub = api.subscribe(S.tripId, () => refresh());
  pollTimer = setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, 30000);
}
function stopSync() { unsub?.(); unsub = null; clearInterval(pollTimer); pollTimer = null; }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.tripId) refresh(); });

/* 휴대폰 하단 탭 */
function setView(v) {
  S.view = v; document.body.dataset.view = v;
  document.querySelectorAll('.seg button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.view === v)));
  if (S.trip && !mobile()) renderMap(true);
}
$('.seg').addEventListener('click', e => { const b = e.target.closest('button[data-view]'); if (b) setView(b.dataset.view); });
function setTab(tab) {
  S.tab = tab; document.body.dataset.tab = tab;
  if (tab === 'plan' || tab === 'wish') setView(tab);
  document.querySelectorAll('.bnav button').forEach(b => b.setAttribute('aria-current', String(b.dataset.tab === tab)));
  if (tab === 'map' && map) setTimeout(() => { map.invalidateSize(); renderMap(true); }, 30);
  if (mobile()) scrollTo(0, 0);
}
$('.bnav').addEventListener('click', e => { const b = e.target.closest('button[data-tab]'); if (b) setTab(b.dataset.tab); });

/* 쓰기: 화면 먼저 바꾸고 저장, 끝나면 다른 사람에게 알림 */
async function putEntry(kind, id, data) {
  const i = S.entries.findIndex(e => e.id === id);
  if (i >= 0) S.entries[i] = { id, kind, data }; else S.entries.push({ id, kind, data });
  renderAll();
  try { await api.put(S.tripId, { id, kind, data }); api.ping(); } catch (e) { fail(e); }
}
async function delEntry(id) {
  S.entries = S.entries.filter(e => e.id !== id); renderAll();
  try { await api.del(S.tripId, id); api.ping(); } catch (e) { fail(e); }
}
const dataOf = id => { const e = S.entries.find(x => x.id === id); return e ? { ...e.data } : null; };

/* ================= 렌더 ================= */
function renderHero() {
  const t = S.trip, h = $('#heroIn'); if (!t) return;
  $('#hero').className = 'hero th-' + themeOf(t);
  const a = pd(t.start), b = pd(t.end), n = nDays(t), d = ddayOf(t);
  const names = [...new Set([t.by, ...S.entries.map(e => e.data?.by)].filter(Boolean))];
  const av = names.map((nm, k) => `<span class="av" title="${esc(nm)}" style="background:${PIN[k % PIN.length]}">${esc(nm.slice(0, 1))}</span>`).join('');
  h.innerHTML = `<div><div class="dest">${esc(t.dest)}</div><h1>${esc(t.title)}</h1>
   <div class="meta">${n > 1 ? (n - 1) + '박 ' + n + '일' : '당일'} · ${esc(t.people || 1)}명${items().length ? ` · 장소 ${items().length}곳` : ''}</div>
   <div class="members">${av}${names.length ? `<span class="muted">${esc(names.join(', '))}</span>` : ''}</div>
   <button class="edit" type="button" id="heroEdit">여행 정보 수정</button></div>
   ${a ? `<div class="pass" aria-label="${esc(d.sub + ' ' + d.txt)}">
     <div class="p1"><small>${esc(d.sub)}</small><div class="dd">${esc(d.txt)}</div></div>
     <div class="cut"></div>
     <div class="p2"><b>${esc(fmtDot(a))}</b><svg class="plane" width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M21 15.5v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V8.5l-8 5v2l8-2.5V18l-2 1.5V21l3.5-1 3.5 1v-1.5L13 18v-5z" transform="rotate(90 12 12)"/></svg><b>${b ? esc(fmtDot(b)) : ''}</b></div>
   </div>` : ''}`;
  $('#heroEdit').addEventListener('click', () => openTripModal(true));
}
function renderDays() {
  const n = nDays(S.trip); if (S.day >= n) S.day = 0;
  let b = `<button type="button" data-d="-1" aria-pressed="${S.day === -1}">전체<small>${items().length}곳</small></button>`;
  for (let i = 0; i < n; i++) { const d = dayDate(S.trip, i); b += `<button type="button" data-d="${i}" aria-pressed="${S.day === i}">Day ${i + 1}<small>${d ? esc(fmt(d)) : ''}</small></button>`; }
  $('#days').innerHTML = b;
  $('#days [aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const sel = $('#itDay'), cur = sel.value;
  sel.innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i}">${esc(dayLabel(i))}</option>`).join('');
  sel.value = cur || String(Math.max(0, S.day)); if (!sel.value) sel.value = '0';
}
function renderItems() {
  const list = visible();
  $('#dayTitle').textContent = S.day === -1 ? '전체 일정' : dayLabel(S.day);
  $('#dayCount').textContent = list.length ? list.length + '곳' : '';
  if (!list.length) { $('#items').innerHTML = `<li style="display:block"><div class="blank">${S.day === -1 ? '아직 일정이 없어요.' : '이 날은 아직 비어 있어요.'}<br>아래 버튼으로 가고 싶은 곳을 추가해 보세요.</div></li>`; return; }
  const cnt = {}; let prev = null, out = '';
  list.forEach(i => {
    if (S.day === -1 && i.day !== prev) { out += `<li class="sep"><div></div><div class="rail"></div><div>${esc(dayLabel(i.day))}</div></li>`; }
    else if (prev !== null && i.day === prev) {
      const p = list[list.indexOf(i) - 1];
      out += `<li><div></div><div class="rail"></div><div class="leg">${hasLL(p) && hasLL(i) ? '↓ 약 ' + kmTxt(km(p, i)) : ''}</div></li>`;
    }
    prev = i.day; cnt[i.day] = (cnt[i.day] || 0) + 1;
    const col = PIN[(S.day === -1 ? i.day : 0) % PIN.length];
    out += `<li data-id="${esc(i.id)}"><div class="tm">${esc(i.time || '')}</div>
     <div class="rail"><button type="button" class="dot${hasLL(i) ? '' : ' nocoord'}" data-a="focus" ${hasLL(i) ? `style="background:${col}"` : ''} aria-label="${esc(i.name)} 지도에서 보기">${cnt[i.day]}</button></div>
     <div class="stcard${S.editId === i.id ? ' editing' : ''}"><button type="button" class="open" data-a="edit" aria-label="${esc(i.name)} 수정"><span class="n">${esc(i.name)}</span>${i.memo ? `<span class="m">${esc(i.memo)}</span>` : ''}${i.by ? `<span class="by">${esc(i.by)} 추가</span>` : ''}</button>
     <div class="links"><a href="${esc(gUrl(i))}" target="_blank" rel="noopener">Google 지도</a><a href="${esc(kUrl(i))}" target="_blank" rel="noopener">카카오맵</a>${hasLL(i) ? '' : '<span>위치 없음</span>'}</div></div></li>`;
  });
  $('#items').innerHTML = out;
}

/* ----- 위시리스트 ----- */
function wishStats(w) {
  const vs = votes().filter(v => v.wish === w.id);
  return { want: vs.filter(v => v.v === 'want'), meh: vs.filter(v => v.v === 'meh'), mine: vs.find(v => v.dev === devId) };
}
const inPlanOf = w => w.itemId ? items().find(i => i.id === w.itemId) : null;
function renderWish() {
  const all = wishes();
  $('#wishCount').textContent = all.length ? all.length : '';
  $('#wishSum').textContent = all.length ? all.length + '곳' : '';
  const cats = WCATS.filter(c => c === '전체' || all.some(w => w.cat === c));
  if (!cats.includes(S.wcat)) S.wcat = '전체';
  $('#wishCats').innerHTML = cats.length > 2 ? cats.map(c => `<button type="button" data-c="${esc(c)}" aria-pressed="${S.wcat === c}">${esc(c)}<small>${c === '전체' ? all.length : all.filter(w => w.cat === c).length}곳</small></button>`).join('') : '';
  const list = all.filter(w => S.wcat === '전체' || w.cat === S.wcat).map(w => ({ w, st: wishStats(w) }))
    .sort((a, b) => (b.st.want.length - a.st.want.length) || (a.st.meh.length - b.st.meh.length) || ((b.w.createdAt || 0) - (a.w.createdAt || 0)));
  if (!list.length) { $('#wishes').innerHTML = '<li class="blank">아직 담긴 곳이 없어요.<br>블로그나 SNS에서 본 곳, 친구가 추천한 곳을 모아 보세요.</li>'; return; }
  const names = a => a.map(v => v.by || '익명').join(', ');
  $('#wishes').innerHTML = list.map(({ w, st }) => {
    const it = inPlanOf(w), url = /^https?:\/\//i.test(w.url || '') ? w.url : '';
    return `<li class="wcard" data-id="${esc(w.id)}">
     <div class="wtop"><button type="button" class="open" data-a="wedit" aria-label="${esc(w.name)} 수정"><span><span class="tag">${esc(w.cat || '기타')}</span>${it ? ` <span class="tag done">일정에 있음 · Day ${it.day + 1}</span>` : ''}</span><span class="n">${esc(w.name)}</span>${w.memo ? `<span class="m">${esc(w.memo)}</span>` : ''}${w.by ? `<span class="by" style="font-size:12px;color:var(--mute)">${esc(w.by)} 담음</span>` : ''}</button></div>
     <div class="links">${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">참고 링크</a>` : ''}<a href="${esc(gUrl(w))}" target="_blank" rel="noopener">Google 지도</a><a href="${esc(kUrl(w))}" target="_blank" rel="noopener">카카오맵</a>${hasLL(w) ? '' : '<span>위치 없음</span>'}</div>
     <div class="votes"><button type="button" data-a="want" aria-pressed="${st.mine?.v === 'want'}">가고 싶어요 ${st.want.length}</button><button type="button" class="meh" data-a="meh" aria-pressed="${st.mine?.v === 'meh'}">글쎄요 ${st.meh.length}</button>${it ? '' : '<button type="button" class="toplan" data-a="toplan">일정에 넣기</button>'}</div>
     ${st.want.length || st.meh.length ? `<div class="voters">${st.want.length ? '가고 싶어요: ' + esc(names(st.want)) : ''}${st.want.length && st.meh.length ? ' · ' : ''}${st.meh.length ? '글쎄요: ' + esc(names(st.meh)) : ''}</div>` : ''}
    </li>`;
  }).join('');
}
let pendingVote = null;
async function vote(wid, v) {
  if (!myName && !store.get('voteNameAsked', false)) {
    store.set('voteNameAsked', true); pendingVote = [wid, v];
    openModal('#nameModal'); $('#nmName').focus(); return;
  }
  const mine = votes().find(x => x.wish === wid && x.dev === devId);
  if (mine && mine.v === v) { await delEntry(mine.id); return; }
  await putEntry('vote', mine ? mine.id : uuid(), { wish: wid, v, by: myName || '', dev: devId, at: Date.now() });
}
function runPendingVote() { if (pendingVote) { const [w, v] = pendingVote; pendingVote = null; vote(w, v); } }
$('#wishes').addEventListener('click', e => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id, w = wishes().find(x => x.id === id); if (!w) return;
  const a = b.dataset.a;
  if (a === 'wedit') openForm('wish', id);
  else if (a === 'want' || a === 'meh') vote(id, a);
  else if (a === 'toplan') openForm('item', null, { ...w, day: Math.max(0, S.day), fromWish: id });
});
$('#wishCats').addEventListener('click', e => { const b = e.target.closest('button[data-c]'); if (b) { S.wcat = b.dataset.c; renderWish(); } });
$('#addWish').addEventListener('click', () => openForm('wish'));
$('#wishToggle').addEventListener('click', () => { S.showWish = !S.showWish; store.set('showWish', S.showWish); renderMap(false); });

/* ----- 지도 ----- */
let map = null, layer = null, markers = {};
function initMap() {
  if (map || !window.L) { if (!window.L) $('#map').innerHTML = '<p class="muted" style="padding:20px">지도를 불러오지 못했어요. 인터넷 연결을 확인해 주세요.</p>'; return; }
  map = L.map('map', { zoomControl: true, scrollWheelZoom: true }).setView([37.5665, 126.978], 11);
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>' }).addTo(map);
  layer = L.layerGroup().addTo(map);
  map.on('click', e => {
    if (!S.pick) return;
    $('#itLoc').value = e.latlng.lat.toFixed(6) + ', ' + e.latlng.lng.toFixed(6);
    setPick(false); $('#itStatus').textContent = '지도에서 위치를 지정했어요.';
    L.popup().setLatLng(e.latlng).setContent('여기로 지정했어요').openOn(map);
    setTimeout(() => { if (mobile()) setTab('plan'); openModal('#itemModal'); }, mobile() ? 250 : 0);
  });
  new ResizeObserver(() => map.invalidateSize()).observe($('#map'));
}
function setPick(on) {
  S.pick = on; $('#map')?.classList.toggle('picking', on); $('#pickHint').classList.toggle('hide', !on);
  if (on) { closeModal('#itemModal'); if (mobile()) setTab('map'); else $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}
function renderMap(fit) {
  if (!map) return;
  layer.clearLayers(); markers = {};
  const vis = visible().filter(hasLL), all = sorted(), byDay = {};
  vis.forEach(i => (byDay[i.day] = byDay[i.day] || []).push(i));
  for (const d in byDay) {
    const k = (S.day === -1 ? +d : 0) % PIN.length;
    const pts = byDay[d].map(i => [i.lat, i.lng]);
    if (pts.length > 1) L.polyline(pts, { color: LINE[k], weight: 4, dashArray: '8 8', opacity: .85 }).addTo(layer);
    const dayAll = all.filter(i => i.day === +d);
    byDay[d].forEach(i => {
      const no = dayAll.indexOf(i) + 1;
      markers[i.id] = L.marker([i.lat, i.lng], { icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${PIN[k]}"><span>${no}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] }) })
        .bindPopup(`<b>${esc(i.name)}</b>${i.time ? '<br>' + esc(i.time) : ''}<br><a href="${esc(gUrl(i))}" target="_blank" rel="noopener">Google 지도</a> · <a href="${esc(kUrl(i))}" target="_blank" rel="noopener">카카오맵</a>`)
        .addTo(layer);
    });
  }
  $('#wishToggle').setAttribute('aria-pressed', String(S.showWish));
  const wpts = [];
  if (S.showWish) {
    wishes().filter(hasLL).filter(w => !inPlanOf(w)).forEach(w => {
      const st = wishStats(w); wpts.push(w);
      L.marker([w.lat, w.lng], { zIndexOffset: -100, icon: L.divIcon({ className: '', html: '<div class="star">★</div>', iconSize: [26, 26], iconAnchor: [13, 13], popupAnchor: [0, -12] }) })
        .bindPopup(`<b>${esc(w.name)}</b> <small>${esc(w.cat || '')}</small><br>가고 싶어요 ${st.want.length} · 글쎄요 ${st.meh.length}<br><a href="${esc(gUrl(w))}" target="_blank" rel="noopener">Google 지도</a>`)
        .addTo(layer);
    });
  }
  const fitPts = vis.concat(S.view === 'wish' || !vis.length ? wpts : []);
  if (fit !== false) {
    if (S.view === 'wish' && wpts.length) map.fitBounds(L.latLngBounds(fitPts.map(i => [i.lat, i.lng])), { padding: [40, 40], maxZoom: 16 });
    else if (!vis.length && wpts.length) map.fitBounds(L.latLngBounds(wpts.map(i => [i.lat, i.lng])), { padding: [40, 40], maxZoom: 16 });
    else if (vis.length > 1) map.fitBounds(L.latLngBounds(vis.map(i => [i.lat, i.lng])), { padding: [40, 40], maxZoom: 16 });
    else if (vis.length === 1) map.setView([vis[0].lat, vis[0].lng], 15);
    else if (S.trip?.center) map.setView([S.trip.center.lat, S.trip.center.lng], 12);
  }
  const links = [];
  for (const d in byDay) {
    const a = byDay[d]; if (a.length < 2) continue;
    const ll = i => i.lat + ',' + i.lng, w = a.slice(1, -1).slice(0, 9).map(ll).join('|');
    links.push(`<a href="https://www.google.com/maps/dir/?api=1&origin=${ll(a[0])}&destination=${ll(a[a.length - 1])}${w ? '&waypoints=' + encodeURIComponent(w) : ''}&travelmode=transit" target="_blank" rel="noopener">Day ${+d + 1} 길찾기 (Google)</a>`);
  }
  if (!links.length) links.push(`<a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(S.trip?.dest || '')}" target="_blank" rel="noopener">Google 지도에서 ${esc(S.trip?.dest || '')} 보기</a>`);
  $('#mapLinks').innerHTML = links.join('');
}

/* ----- 체크리스트·경비 ----- */
function renderChecks() {
  const c = checks().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)), done = c.filter(x => x.done).length;
  $('#ckSum').textContent = c.length ? `${c.length}개 중 ${done}개 준비 완료` : '챙길 것을 적어 두면 일행 모두 볼 수 있어요.';
  $('#ckBar').style.width = c.length ? done / c.length * 100 + '%' : '0';
  $('#ckList').innerHTML = c.map(x => `<li class="${x.done ? 'done' : ''}" data-id="${esc(x.id)}"><input type="checkbox" ${x.done ? 'checked' : ''} aria-label="${esc(x.text)} 준비 완료"><span>${esc(x.text)}</span><button class="x" type="button" aria-label="삭제">✕</button></li>`).join('');
}
function money(v) { const c = S.trip?.cur || 'KRW', s = (Math.round(v * 100) / 100).toLocaleString('ko-KR'); return c === 'USD' || c === 'EUR' ? CUR[c] + s : s + ' ' + (CUR[c] || c); }
function renderCosts() {
  const c = costs().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)), tot = c.reduce((s, x) => s + (+x.amount || 0), 0), ppl = +S.trip.people || 1;
  $('#coTotal').textContent = money(tot);
  $('#coPer').textContent = c.length ? `1인당 약 ${money(tot / ppl)} · ${ppl}명 기준` : '숙소, 항공, 식비 등을 적으면 합계와 1인당 금액이 계산돼요.';
  const cats = {}; c.forEach(x => cats[x.cat] = (cats[x.cat] || 0) + (+x.amount || 0)); const mx = Math.max(1, ...Object.values(cats));
  $('#coCats').innerHTML = Object.entries(cats).sort((a, b) => b[1] - a[1]).map(([k, v]) => `<div class="cat"><span>${esc(k)}</span><span class="b"><i style="width:${v / mx * 100}%"></i></span><span>${esc(money(v))}</span></div>`).join('');
  $('#coList').innerHTML = c.map(x => `<li data-id="${esc(x.id)}"><span>${esc(x.label)} <span class="muted">· ${esc(x.cat)}${x.by ? ' · ' + esc(x.by) : ''}</span></span><b>${esc(money(+x.amount || 0))}</b><button class="x" type="button" aria-label="삭제">✕</button></li>`).join('');
}
let lastFitKey = '';
function renderAll(first) {
  if (!S.trip) return;
  renderHero(); renderDays(); renderItems(); renderWish(); renderChecks(); renderCosts();
  const key = S.day + '|' + S.view + '|' + visible().filter(hasLL).map(i => i.id + i.lat + i.lng).join() + '|' + wishes().filter(hasLL).length;
  renderMap(first || key !== lastFitKey); lastFitKey = key;
}

/* ================= 장소·일정 입력 창 ================= */
let delArm = false;
function openForm(mode, id, pre) {
  S.mode = mode; S.editId = id || null; S.fromWish = (!id && pre?.fromWish) || null; delArm = false;
  $('#itemForm').reset(); $('#results').classList.add('hide'); $('#itStatus').textContent = '';
  renderDays();
  const src = id ? (mode === 'wish' ? wishes() : items()).find(x => x.id === id) : pre;
  $('#rowDay').classList.toggle('hide', mode === 'wish'); $('#rowWish').classList.toggle('hide', mode !== 'wish');
  $('#itDay').value = String(src && Number.isFinite(src.day) ? src.day : Math.max(0, S.day));
  if (src) {
    $('#itName').value = src.name || ''; $('#itMemo').value = src.memo || ''; $('#itLoc').value = hasLL(src) ? src.lat + ', ' + src.lng : ''; $('#itGmap').value = src.gmap || '';
    if (mode === 'item') $('#itTime').value = src.time || '';
    else { $('#itCat').value = src.cat || '맛집'; $('#itUrl').value = src.url || ''; }
  } else if (mode === 'wish') $('#itCat').value = S.wcat !== '전체' ? S.wcat : '맛집';
  $('#formTitle').textContent = mode === 'wish' ? (id ? '위시 수정' : '가고 싶은 곳 담기') : (id ? '일정 수정' : S.fromWish ? '일정에 넣기' : '장소·일정 추가');
  $('#itSubmit').textContent = id ? '수정 저장' : mode === 'wish' ? '위시에 담기' : '일정 추가';
  $('#editActs').classList.toggle('hide', !id); $('#mvBtns').classList.toggle('hide', mode === 'wish');
  $('#itDelete').textContent = '삭제'; $('#itDelete').classList.remove('warn');
  renderItems();
  openModal('#itemModal');
  if (!mobile() || !src) $('#itName').focus();
}
function closeItem() { closeModal('#itemModal'); if (S.pick) setPick(false); S.editId = null; renderItems(); }
$('#addBtn').addEventListener('click', () => openForm('item'));
$('#itClose').addEventListener('click', closeItem);
$('#pickBtn').addEventListener('click', () => setPick(true));
$('#itGmap').addEventListener('change', () => {
  const g = $('#itGmap').value.trim(), ll = parseLoc(g), st = $('#itStatus');
  if (!g) return;
  if (!GMAP_RE.test(g)) { st.textContent = 'Google 지도 링크가 아닌 것 같아요. 앱에서 "공유 → 링크 복사"로 받은 주소를 넣어 주세요.'; return; }
  if (ll && !$('#itLoc').value.trim()) { $('#itLoc').value = ll.lat + ', ' + ll.lng; st.textContent = '링크에서 지도 위치도 찾았어요.'; }
  else if (!ll && !$('#itLoc').value.trim()) st.textContent = '링크를 저장할게요. 이 앱 지도에 핀을 표시하려면 아래 "장소 검색"이나 "지도에서 찍기"로 위치도 넣어 주세요.';
});
$('#findBtn').addEventListener('click', async () => {
  const q = $('#itName').value.trim(), st = $('#itStatus'), box = $('#results');
  if (!q) { st.textContent = '장소 이름을 먼저 적어 주세요.'; $('#itName').focus(); return; }
  st.textContent = '검색 중…'; box.classList.add('hide');
  try {
    let r = await searchPlaces(q, S.trip?.center);
    if (!r.length && S.trip?.dest) r = await searchPlaces(q + ' ' + S.trip.dest);
    if (!r.length) { st.textContent = '검색 결과가 없어요. 현지어·영어 이름으로 찾거나, "지도에서 찍기" 또는 Google 지도 링크를 써 보세요.'; return; }
    st.textContent = '맞는 장소를 골라 주세요.';
    box.innerHTML = r.map((x, k) => `<li><button type="button" data-k="${k}"><b>${esc(x.name)}</b><small>${esc(x.addr)}</small></button></li>`).join('') +
      '<li><button type="button" data-k="-1"><small>목록에 없어요 · 닫기</small></button></li>';
    box.classList.remove('hide');
    box.onclick = e => {
      const b = e.target.closest('button[data-k]'); if (!b) return;
      const x = r[+b.dataset.k]; box.classList.add('hide');
      if (!x) { st.textContent = '"지도에서 찍기"나 Google 지도 링크로 위치를 넣을 수 있어요.'; return; }
      $('#itLoc').value = x.lat.toFixed(6) + ', ' + x.lng.toFixed(6); st.textContent = `위치: ${x.name}`;
      map?.setView([x.lat, x.lng], 16);
    };
  } catch (e) { st.textContent = '장소 검색에 실패했어요. 잠시 후 다시 시도하거나 Google 지도 링크를 붙여 넣어 주세요.'; }
});
$('#itemForm').addEventListener('submit', async e => {
  e.preventDefault(); if (!S.trip) return;
  const st = $('#itStatus'), name = $('#itName').value.trim(); if (!name) return;
  let raw = $('#itLoc').value.trim(), gmap = $('#itGmap').value.trim();
  if (GMAP_RE.test(raw)) { if (!gmap) gmap = raw; raw = ''; }          // 위치 칸에 구글 링크를 넣은 경우
  if (gmap && !GMAP_RE.test(gmap)) { st.textContent = 'Google 지도 링크는 Google 지도 앱의 "공유 → 링크 복사"로 받은 주소를 넣어 주세요.'; return; }
  const ll = parseLoc(raw) || parseLoc(gmap);
  if (raw && !parseLoc(raw)) { st.textContent = '위치를 읽지 못했어요. "장소 검색"이나 "지도에서 찍기"를 써 보세요.'; return; }
  if (S.mode === 'wish') {
    const url = $('#itUrl').value.trim();
    if (url && !/^https?:\/\//i.test(url)) { st.textContent = '참고 링크는 https:// 로 시작하는 주소로 넣어 주세요.'; return; }
    const wb = { name, cat: $('#itCat').value, memo: $('#itMemo').value.trim(), url, gmap, lat: ll ? ll.lat : null, lng: ll ? ll.lng : null };
    const wid = S.editId || uuid(), wd = S.editId ? { ...(dataOf(S.editId) || {}), ...wb } : { ...wb, by: myName || '', dev: devId, createdAt: Date.now() };
    const wasEditW = !!S.editId; closeModal('#itemModal'); S.editId = null;
    await putEntry('wish', wid, wd);
    toast(wasEditW ? '수정했어요.' : ll ? `위시에 담았어요: ${name}` : `위시에 담았어요: ${name} (지도 위치가 없어 ★ 핀은 안 보여요)`);
    return;
  }
  const day = +$('#itDay').value || 0;
  const base = { day, time: $('#itTime').value, name, memo: $('#itMemo').value.trim(), gmap, lat: ll ? ll.lat : null, lng: ll ? ll.lng : null };
  const nextOrder = () => Math.max(0, ...items().filter(i => i.day === day).map(i => i.order || 0)) + 1;
  let id, data;
  if (S.editId) { id = S.editId; const old = dataOf(id) || {}; data = { ...old, ...base }; if (old.day !== day) data.order = nextOrder(); }
  else { id = uuid(); data = { ...base, order: nextOrder(), by: myName || '', createdAt: Date.now() }; }
  if (S.day !== -1) S.day = day;
  const wasEdit = !!S.editId, fromWish = S.fromWish;
  closeModal('#itemModal'); S.editId = null; S.fromWish = null;
  await putEntry('item', id, data);
  if (fromWish && dataOf(fromWish)) { await putEntry('wish', fromWish, { ...dataOf(fromWish), itemId: id }); toast(`Day ${day + 1} 일정에 넣었어요: ${name}`); return; }
  toast(wasEdit ? '수정했어요.' : ll ? `추가했어요: ${name}` : `추가했어요: ${name} (위치가 없어 지도에는 안 보여요)`);
});
async function move(dir) {
  const it = items().find(i => i.id === S.editId); if (!it) return;
  const same = sorted().filter(i => i.day === it.day), k = same.findIndex(i => i.id === it.id), o = same[dir === 'up' ? k - 1 : k + 1];
  if (!o) { toast(dir === 'up' ? '이미 첫 번째예요.' : '이미 마지막이에요.'); return; }
  const oa = it.order ?? k, ob = o.order ?? (dir === 'up' ? k - 1 : k + 1);
  await putEntry('item', it.id, { ...dataOf(it.id), order: ob === oa ? ob + (dir === 'up' ? -.5 : .5) : ob });
  await putEntry('item', o.id, { ...dataOf(o.id), order: oa });
}
$('#editActs').addEventListener('click', e => { const b = e.target.closest('button[data-mv]'); if (b) move(b.dataset.mv); });
$('#itDelete').addEventListener('click', async () => {
  const b = $('#itDelete');
  if (!delArm) { delArm = true; b.textContent = '정말 삭제할까요?'; b.classList.add('warn'); return; }
  const id = S.editId; closeModal('#itemModal'); S.editId = null;
  if (S.mode === 'wish') for (const v of votes().filter(x => x.wish === id)) await delEntry(v.id);
  await delEntry(id); toast('삭제했어요.');
});
$('#items').addEventListener('click', e => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id, it = items().find(i => i.id === id); if (!it) return;
  if (b.dataset.a === 'edit') { openForm('item', id); return; }
  if (b.dataset.a === 'focus' && hasLL(it) && map) {
    if (mobile()) setTab('map'); else $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' });
    setTimeout(() => { map.setView([it.lat, it.lng], 16); markers[id]?.openPopup(); }, 60);
  }
});
$('#days').addEventListener('click', e => {
  const b = e.target.closest('button[data-d]'); if (!b) return;
  S.day = +b.dataset.d; renderAll();
});

/* ================= 체크리스트·경비 ================= */
$('#ckForm').addEventListener('submit', async e => {
  e.preventDefault(); const v = $('#ckText').value.trim(); if (!v) return; $('#ckText').value = '';
  await putEntry('check', uuid(), { text: v, done: false, by: myName || '', createdAt: Date.now() });
});
$('#ckList').addEventListener('click', async e => {
  const li = e.target.closest('[data-id]'); if (!li) return; const id = li.dataset.id;
  if (e.target.matches('input')) await putEntry('check', id, { ...dataOf(id), done: e.target.checked });
  else if (e.target.closest('.x')) await delEntry(id);
});
$('#coForm').addEventListener('submit', async e => {
  e.preventDefault(); const l = $('#coLabel').value.trim(), a = parseFloat($('#coAmt').value); if (!l || !(a >= 0)) return;
  const cat = $('#coCat').value; $('#coLabel').value = ''; $('#coAmt').value = '';
  await putEntry('cost', uuid(), { label: l, amount: a, cat, by: myName || '', createdAt: Date.now() });
  $('#coLabel').focus();
});
$('#coList').addEventListener('click', async e => { const li = e.target.closest('[data-id]'); if (li && e.target.closest('.x')) await delEntry(li.dataset.id); });

/* ================= 여행 만들기·수정 ================= */
let tripEdit = false, tripDelArm = false;
function openTripModal(edit) {
  tripEdit = edit; tripDelArm = false; const t = S.trip;
  $('#tripFormTitle').textContent = edit ? '여행 정보 수정' : '새 여행 만들기';
  $('#trDelete').classList.toggle('hide', !edit); $('#trDelete').textContent = '여행 삭제'; $('#trStatus').textContent = '';
  if (edit && t) { $('#trTitle').value = t.title; $('#trDest').value = t.dest || ''; $('#trStart').value = t.start || ''; $('#trEnd').value = t.end || ''; $('#trPeople').value = t.people || 2; $('#trCur').value = t.cur || 'KRW'; }
  else { $('#tripForm').reset(); $('#trPeople').value = 2; }
  const th = edit && t ? themeOf(t) : 'sky';
  document.querySelector(`#swatches input[value="${th}"]`).checked = true;
  openModal('#tripModal'); $('#trTitle').focus();
}
$('#newTrip').addEventListener('click', () => openTripModal(false));
$('#homeNew').addEventListener('click', () => openTripModal(false));
$('#trClose').addEventListener('click', () => closeModal('#tripModal'));
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) { if (m.id === 'itemModal') closeItem(); else m.classList.add('hide'); } }));
addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('#itemModal').classList.contains('hide')) closeItem(); closeModals(); if (S.pick) setPick(false); } });
$('#tripForm').addEventListener('submit', async e => {
  e.preventDefault();
  const s = $('#trStart').value, en = $('#trEnd').value;
  if (en < s) { $('#trStatus').textContent = '도착일이 출발일보다 빨라요.'; return; }
  const dest = $('#trDest').value.trim();
  const body = { title: $('#trTitle').value.trim(), dest, start: s, end: en, people: Math.max(1, +$('#trPeople').value || 1), cur: $('#trCur').value, theme: document.querySelector('#swatches input:checked')?.value || 'sky' };
  const btn = $('#trSave'); btn.disabled = true; $('#trStatus').textContent = '저장 중…';
  try {
    const old = tripEdit ? S.trip : null;
    body.center = old && old.dest === dest ? old.center || null : null;
    if (!body.center) { try { const r = await searchPlaces(dest); if (r[0]) body.center = { lat: r[0].lat, lng: r[0].lng }; } catch (_) {} }
    if (tripEdit && old) {
      body.by = old.by || ''; body.createdAt = old.createdAt || Date.now();
      await api.updateTrip(S.tripId, body); api.ping(); closeModal('#tripModal'); await refresh(true);
    } else {
      body.by = myName || ''; body.createdAt = Date.now();
      const id = await api.create(body); closeModal('#tripModal');
      history.pushState(null, '', '?trip=' + id); await openTrip(id);
      toast('여행을 만들었어요. "공유하기"로 일행에게 링크를 보내세요.');
    }
  } catch (x) { console.error(x); $('#trStatus').textContent = '저장하지 못했어요. 인터넷 연결이나 설정(config.js)을 확인해 주세요.'; }
  finally { btn.disabled = false; }
});
$('#trDelete').addEventListener('click', async () => {
  if (!tripDelArm) { tripDelArm = true; $('#trDelete').textContent = '일정·준비물·경비까지 모두 지워져요. 한 번 더 누르면 삭제'; return; }
  try { await api.deleteTrip(S.tripId); api.ping(); forgetTrip(S.tripId); closeModals(); history.pushState(null, '', './'); showHome(); toast('여행을 삭제했어요.'); }
  catch (x) { fail(x); }
});

/* ================= 이름 ================= */
$('#nameForm').addEventListener('submit', e => { e.preventDefault(); myName = $('#nmName').value.trim(); store.set('myName', myName); closeModal('#nameModal'); runPendingVote(); });
$('#nmSkip').addEventListener('click', () => { closeModal('#nameModal'); runPendingVote(); });

/* ================= 공유 ================= */
function itineraryText() {
  const t = S.trip, out = [`[${t.title}] ${t.dest}`, `${t.start} ~ ${t.end}`, ''];
  const n = nDays(t), all = sorted();
  for (let d = 0; d < n; d++) {
    const a = all.filter(i => i.day === d); if (!a.length) continue;
    out.push('■ ' + dayLabel(d));
    a.forEach((i, k) => {
      out.push(`${k + 1}. ${i.time ? i.time + ' ' : ''}${i.name}${i.memo ? ' – ' + i.memo.replace(/\s+/g, ' ') : ''}`);
      if (hasLL(i)) out.push('   ' + gUrl(i));
    });
    out.push('');
  }
  const cand = wishes().filter(w => !inPlanOf(w)).map(w => ({ w, n: wishStats(w).want.length })).sort((a, b) => b.n - a.n);
  if (cand.length) { out.push('★ 가고 싶은 곳 후보'); cand.forEach(({ w, n }) => out.push(`- ${w.name}${w.cat ? ' (' + w.cat + ')' : ''}${n ? ' · 가고 싶어요 ' + n : ''}`)); out.push(''); }
  const c = checks().filter(x => !x.done);
  if (c.length) out.push('□ 아직 못 챙긴 것: ' + c.map(x => x.text).join(', '), '');
  out.push('함께 수정하기: ' + tripUrl(t.id));
  return out.join('\n');
}
$('#shareBtn').addEventListener('click', () => {
  $('#shareUrl').value = tripUrl(S.tripId);
  $('#nativeShare').classList.toggle('hide', !navigator.share);
  openModal('#shareModal');
});
$('#copyLink').addEventListener('click', async () => toast(await copy(tripUrl(S.tripId)) ? '링크를 복사했어요.' : '복사하지 못했어요. 위 칸을 길게 눌러 복사해 주세요.'));
$('#copyText').addEventListener('click', async () => toast(await copy(itineraryText()) ? '일정을 복사했어요. 카톡에 붙여 넣으세요.' : '복사하지 못했어요.'));
$('#nativeShare').addEventListener('click', async () => { try { await navigator.share({ title: S.trip.title, text: S.trip.title + ' 일정을 같이 짜요!', url: tripUrl(S.tripId) }); } catch (_) {} });
$('#shareClose').addEventListener('click', () => closeModal('#shareModal'));
$('#shareUrl').addEventListener('focus', e => e.target.select());

/* ================= 홈: 링크 열기 ================= */
$('#openForm').addEventListener('submit', e => {
  e.preventDefault();
  const m = $('#openLink').value.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (!m) { toast('여행 링크를 읽지 못했어요.'); return; }
  history.pushState(null, '', '?trip=' + m[0]); route();
});
addEventListener('popstate', route);
addEventListener('online', () => { if (S.tripId) refresh(); });

/* ================= 앱 설치 (PWA) ================= */
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
let deferredPrompt = null;
if ('serviceWorker' in navigator && location.protocol === 'https:' || location.hostname === 'localhost') {
  navigator.serviceWorker?.register('sw.js').catch(() => {});
}
addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredPrompt = e; if (!standalone()) $('#installBtn').classList.remove('hide'); });
addEventListener('appinstalled', () => { deferredPrompt = null; $('#installBtn').classList.add('hide'); toast('앱을 설치했어요. 홈 화면에서 열어 보세요.'); });
if (isIOS && !standalone()) $('#installBtn').classList.remove('hide');
$('#installBtn').addEventListener('click', async () => {
  if (deferredPrompt) { deferredPrompt.prompt(); try { await deferredPrompt.userChoice; } catch (_) {} deferredPrompt = null; $('#installBtn').classList.add('hide'); }
  else openModal('#installModal');
});
$('#installClose').addEventListener('click', () => closeModal('#installModal'));
document.addEventListener('click', e => {
  const a = e.target.closest('a.tripcard, a.logo'); if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault(); history.pushState(null, '', a.getAttribute('href')); route();
});

route();
})();
