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
const DAYCOL = ['#ff6b4a', '#2a9d8f', '#e9a03b', '#7b6cf6', '#d6457a', '#3a86c8', '#6a994e'];
const CUR = { KRW: '원', JPY: '엔', USD: '$', EUR: '€', CNY: '위안', THB: '바트', VND: '동', TWD: 'TWD' };
const WD = '일월화수목금토';
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (_) { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }
};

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
const S = { tripId: null, trip: null, entries: [], day: 0, editId: null, pick: false };
let myName = store.get('myName', '');
let unsub = null, pollTimer = null, delArm = null;

const items = () => S.entries.filter(e => e.kind === 'item').map(e => ({ id: e.id, ...e.data }));
const checks = () => S.entries.filter(e => e.kind === 'check').map(e => ({ id: e.id, ...e.data }));
const costs = () => S.entries.filter(e => e.kind === 'cost').map(e => ({ id: e.id, ...e.data }));
const sorted = () => items().sort((a, b) => (a.day - b.day) || ((a.order ?? 0) - (b.order ?? 0)));
const visible = () => S.day === -1 ? sorted() : sorted().filter(i => i.day === S.day);

/* ================= 날짜 ================= */
const pd = s => { const [y, m, d] = (s || '').split('-').map(Number); return y ? new Date(y, m - 1, d) : null; };
const fmt = d => `${d.getMonth() + 1}/${d.getDate()} (${WD[d.getDay()]})`;
const today = () => { const t = new Date(); return new Date(t.getFullYear(), t.getMonth(), t.getDate()); };
const nDays = t => { const a = pd(t?.start), b = pd(t?.end); if (!a || !b) return 1; return Math.min(30, Math.max(1, Math.round((b - a) / 864e5) + 1)); };
const dayDate = (t, i) => { const a = pd(t?.start); if (!a) return null; const d = new Date(a); d.setDate(d.getDate() + i); return d; };
const dayLabel = i => { const d = dayDate(S.trip, i); return `Day ${i + 1}${d ? ' · ' + fmt(d) : ''}`; };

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
const gUrl = i => 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent(hasLL(i) ? i.lat + ',' + i.lng : i.name + ' ' + (S.trip?.dest || ''));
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
function toast(t) { const d = document.createElement('div'); d.className = 'toast'; d.textContent = t; document.body.append(d); setTimeout(() => d.remove(), 2200); }
function fail(e) { console.error(e); toast('저장하지 못했어요. 인터넷 연결을 확인하고 다시 시도해 주세요.'); refresh(); }
async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) {
    const ta = document.createElement('textarea'); ta.value = text; document.body.append(ta); ta.select();
    let ok = false; try { ok = document.execCommand('copy'); } catch (_) {} ta.remove(); return ok;
  }
}
const tripUrl = id => location.origin + location.pathname + '?trip=' + id;

/* ================= 내 여행 목록 (이 기기) ================= */
const myTrips = () => store.get('myTrips', []);
function rememberTrip(t) { const l = myTrips().filter(x => x.id !== t.id); l.unshift({ id: t.id, title: t.title, dest: t.dest, start: t.start, end: t.end }); store.set('myTrips', l.slice(0, 30)); }
function forgetTrip(id) { store.set('myTrips', myTrips().filter(x => x.id !== id)); }

/* ================= 화면 전환 ================= */
function route() {
  const id = new URLSearchParams(location.search).get('trip');
  if (isUuid(id)) openTrip(id); else showHome();
}
function showHome() {
  stopSync(); S.tripId = null; S.trip = null;
  $('#homeView').classList.remove('hide'); $('#tripView').classList.add('hide'); $('#shareBtn').classList.add('hide');
  document.title = '함께 떠나요 · 여행 플래너';
  const l = myTrips();
  $('#myTrips').innerHTML = l.length ? l.map(t => `<a class="tripcard" href="?trip=${esc(t.id)}"><span class="muted">${esc(t.dest)}</span><b>${esc(t.title)}</b><span class="muted">${esc(t.start || '')}${t.end ? ' – ' + esc(t.end) : ''}</span></a>`).join('')
    : '<p class="muted">아직 없어요. 새 여행을 만들거나, 일행에게 받은 링크를 열면 여기에 모여요.</p>';
}
async function openTrip(id) {
  $('#homeView').classList.add('hide'); $('#tripView').classList.remove('hide'); $('#shareBtn').classList.remove('hide');
  if (S.tripId !== id) { stopSync(); S.tripId = id; S.trip = null; S.entries = []; S.day = 0; cancelEdit(); }
  initMap();
  const ok = await refresh(true);
  if (!ok) return;
  startSync();
  if (!myName && !store.get('nameAsked', false)) { store.set('nameAsked', true); $('#nameModal').classList.remove('hide'); $('#nmName').focus(); }
}
async function refresh(first) {
  const id = S.tripId; if (!id) return false;
  try {
    const r = await api.load(id);
    if (id !== S.tripId) return false;
    if (!r) {
      forgetTrip(id);
      $('#heroIn').innerHTML = '<div><h1>여행을 찾을 수 없어요</h1><p class="meta">링크가 잘못되었거나 삭제된 여행이에요.</p><a class="edit" href="./" style="color:#fff">처음으로</a></div>';
      $('#tripView').querySelector('.plan').classList.add('hide'); $('#tripView').querySelector('.extras').classList.add('hide');
      return false;
    }
    $('#tripView').querySelector('.plan').classList.remove('hide'); $('#tripView').querySelector('.extras').classList.remove('hide');
    S.trip = r.trip; S.entries = r.entries || [];
    rememberTrip(S.trip); document.title = S.trip.title + ' · 함께 떠나요';
    note(!DEMO ? '' : (cfg.SUPABASE_URL && !window.supabase) ? 'Supabase 연결 도구를 불러오지 못해 데모 모드로 열었어요. 새로고침해 주세요. 지금 입력한 내용은 일행에게 보이지 않아요.' : '데모 모드예요. 이 브라우저에만 저장되고 일행과 공유되지 않아요. (config.js 설정 전)');
    renderAll(first);
    return true;
  } catch (e) {
    console.error(e);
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
  const a = pd(t.start), b = pd(t.end), n = nDays(t), dd = a ? Math.round((a - today()) / 864e5) : null;
  let dtxt = '', dsub = '';
  if (dd !== null) { if (dd > 0) { dtxt = 'D-' + dd; dsub = '출발까지'; } else if (b && today() <= b) { dtxt = '여행 중'; dsub = `Day ${1 - dd}`; } else { dtxt = '다녀옴'; dsub = '추억 정리 중'; } }
  const names = [...new Set([t.by, ...S.entries.map(e => e.data?.by)].filter(Boolean))];
  const av = names.map((nm, k) => `<span class="av" title="${esc(nm)}" style="background:${DAYCOL[k % DAYCOL.length]}">${esc(nm.slice(0, 1))}</span>`).join('');
  h.innerHTML = `<div><div style="opacity:.8;font-size:15px">${esc(t.dest)}</div><h1>${esc(t.title)}</h1>
   <div class="meta">${a ? `${a.getFullYear()}.${a.getMonth() + 1}.${a.getDate()} – ${b ? (b.getMonth() + 1) + '.' + b.getDate() : ''} · ` : ''}${n > 1 ? (n - 1) + '박 ' + n + '일' : '당일'} · ${esc(t.people || 1)}명</div>
   <div class="members">${av}${names.length ? `<span style="font-size:13px;opacity:.75">${esc(names.join(', '))}</span>` : ''}</div>
   <button class="edit" type="button" id="heroEdit">여행 정보 수정</button></div>
   <div class="dday">${esc(dtxt)}<small>${esc(dsub)}</small></div>`;
  $('#heroEdit').addEventListener('click', () => openTripModal(true));
}
function renderDays() {
  const n = nDays(S.trip); if (S.day >= n) S.day = 0;
  let b = `<button type="button" data-d="-1" aria-pressed="${S.day === -1}">전체</button>`;
  for (let i = 0; i < n; i++) b += `<button type="button" data-d="${i}" aria-pressed="${S.day === i}">${esc(dayLabel(i))}</button>`;
  $('#days').innerHTML = b;
  const sel = $('#itDay'), cur = sel.value;
  sel.innerHTML = Array.from({ length: n }, (_, i) => `<option value="${i}">${esc(dayLabel(i))}</option>`).join('');
  sel.value = S.editId ? cur : String(Math.max(0, S.day)); if (!sel.value) sel.value = '0';
}
function renderItems() {
  const list = visible();
  $('#dayTitle').textContent = S.day === -1 ? '전체 일정' : dayLabel(S.day);
  $('#dayCount').textContent = list.length ? list.length + '곳' : '';
  if (!list.length) { $('#items').innerHTML = `<li class="blank">${S.day === -1 ? '아직 일정이 없어요.' : '이 날은 아직 비어 있어요.'} 아래에서 장소를 추가해 보세요.</li>`; return; }
  const cnt = {}; let prev = null;
  $('#items').innerHTML = list.map(i => {
    cnt[i.day] = (cnt[i.day] || 0) + 1;
    const head = S.day === -1 && i.day !== prev ? `<li class="daysep">${esc(dayLabel(i.day))}</li>` : ''; prev = i.day;
    const col = S.day === -1 ? DAYCOL[i.day % DAYCOL.length] : '';
    return head + `<li class="it${S.editId === i.id ? ' editing' : ''}" data-id="${esc(i.id)}">
     <button type="button" class="num${hasLL(i) ? '' : ' nocoord'}" data-a="focus" ${col && hasLL(i) ? `style="background:${col}"` : ''} aria-label="지도에서 보기">${cnt[i.day]}</button>
     <div><div class="t">${esc(i.time || '')}${i.time && i.by ? ' · ' : ''}${i.by ? '추가: ' + esc(i.by) : ''}</div><div class="n">${esc(i.name)}</div>${i.memo ? `<div class="m">${esc(i.memo)}</div>` : ''}
     <div class="links"><a href="${esc(gUrl(i))}" target="_blank" rel="noopener">Google 지도</a><a href="${esc(kUrl(i))}" target="_blank" rel="noopener">카카오맵</a>${hasLL(i) ? '' : '<span>위치 없음 · 지도에 안 보여요</span>'}</div></div>
     <div class="acts"><button type="button" data-a="up" aria-label="위로">↑</button><button type="button" data-a="down" aria-label="아래로">↓</button><button type="button" data-a="edit" aria-label="수정">✎</button><button type="button" data-a="del" aria-label="삭제">✕</button></div></li>`;
  }).join('');
}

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
    setPick(false); $('#itStatus').textContent = '위치를 지정했어요.';
    L.popup().setLatLng(e.latlng).setContent('여기로 지정했어요').openOn(map);
  });
  new ResizeObserver(() => map.invalidateSize()).observe($('#map'));
}
function setPick(on) { S.pick = on; $('#map').classList.toggle('picking', on); $('#pickHint').classList.toggle('hide', !on); $('#pickBtn').textContent = on ? '찍기 취소' : '지도에서 찍기'; }
function renderMap(fit) {
  if (!map) return;
  layer.clearLayers(); markers = {};
  const vis = visible().filter(hasLL), all = sorted(), byDay = {};
  vis.forEach(i => (byDay[i.day] = byDay[i.day] || []).push(i));
  for (const d in byDay) {
    const col = S.day === -1 ? DAYCOL[d % DAYCOL.length] : '#ff6b4a';
    const pts = byDay[d].map(i => [i.lat, i.lng]);
    if (pts.length > 1) L.polyline(pts, { color: col, weight: 4, dashArray: '8 8', opacity: .9 }).addTo(layer);
    const dayAll = all.filter(i => i.day === +d);
    byDay[d].forEach(i => {
      const no = dayAll.indexOf(i) + 1;
      const m = L.marker([i.lat, i.lng], { icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${col}"><span>${no}</span></div>`, iconSize: [30, 30], iconAnchor: [15, 30], popupAnchor: [0, -28] }) })
        .bindPopup(`<b>${esc(i.name)}</b>${i.time ? '<br>' + esc(i.time) : ''}<br><a href="${esc(gUrl(i))}" target="_blank" rel="noopener">Google 지도</a> · <a href="${esc(kUrl(i))}" target="_blank" rel="noopener">카카오맵</a>`)
        .addTo(layer);
      markers[i.id] = m;
    });
  }
  if (fit !== false) {
    if (vis.length > 1) map.fitBounds(L.latLngBounds(vis.map(i => [i.lat, i.lng])), { padding: [40, 40], maxZoom: 16 });
    else if (vis.length === 1) map.setView([vis[0].lat, vis[0].lng], 15);
    else if (S.trip?.center) map.setView([S.trip.center.lat, S.trip.center.lng], 12);
  }
  const links = [];
  for (const d in byDay) {
    const a = byDay[d]; if (a.length < 2) continue;
    const ll = i => i.lat + ',' + i.lng, w = a.slice(1, -1).slice(0, 9).map(ll).join('|');
    links.push(`<a href="https://www.google.com/maps/dir/?api=1&origin=${ll(a[0])}&destination=${ll(a[a.length - 1])}${w ? '&waypoints=' + encodeURIComponent(w) : ''}&travelmode=transit" target="_blank" rel="noopener">${esc(dayLabel(+d).split(' · ')[0])} 길찾기 (Google)</a>`);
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
  renderHero(); renderDays(); renderItems(); renderChecks(); renderCosts();
  const key = S.day + '|' + visible().filter(hasLL).map(i => i.id + i.lat + i.lng).join();
  renderMap(first || key !== lastFitKey); lastFitKey = key;
}

/* ================= 일정 폼 ================= */
function cancelEdit() {
  S.editId = null; $('#itemForm').reset(); $('#results').classList.add('hide');
  $('#formTitle').textContent = '장소·일정 추가'; $('#itSubmit').textContent = '일정 추가'; $('#itCancel').classList.add('hide'); $('#itStatus').textContent = '';
  if (S.trip) $('#itDay').value = String(Math.max(0, S.day));
  if (S.pick) setPick(false);
}
$('#itCancel').addEventListener('click', () => { cancelEdit(); renderItems(); });
$('#pickBtn').addEventListener('click', () => { setPick(!S.pick); if (S.pick) $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' }); });
$('#findBtn').addEventListener('click', async () => {
  const q = $('#itName').value.trim(), st = $('#itStatus'), box = $('#results');
  if (!q) { st.textContent = '장소 이름을 먼저 적어 주세요.'; $('#itName').focus(); return; }
  st.textContent = '검색 중…'; box.classList.add('hide');
  try {
    const near = S.trip?.center;
    let r = await searchPlaces(q, near);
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
  const raw = $('#itLoc').value.trim(), ll = parseLoc(raw);
  if (raw && !ll) { st.textContent = '위치를 읽지 못했어요. Google 지도 링크(주소에 @숫자가 있는 링크)나 "위도, 경도"로 넣어 주세요.'; return; }
  const day = +$('#itDay').value || 0;
  const base = { day, time: $('#itTime').value, name, memo: $('#itMemo').value.trim(), lat: ll ? ll.lat : null, lng: ll ? ll.lng : null };
  const nextOrder = () => Math.max(0, ...items().filter(i => i.day === day).map(i => i.order || 0)) + 1;
  let id, data;
  if (S.editId) { id = S.editId; const old = dataOf(id) || {}; data = { ...old, ...base }; if (old.day !== day) data.order = nextOrder(); }
  else { id = uuid(); data = { ...base, order: nextOrder(), by: myName || '', createdAt: Date.now() }; }
  if (S.day !== -1) S.day = day;
  cancelEdit();
  await putEntry('item', id, data);
  $('#itDay').value = String(day);
  st.textContent = ll ? '저장했어요.' : '저장했어요. 위치가 없어서 지도에는 표시되지 않아요.';
  $('#itName').focus();
});
$('#items').addEventListener('click', async e => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const id = b.closest('[data-id]').dataset.id, it = items().find(i => i.id === id); if (!it) return;
  const a = b.dataset.a;
  if (a === 'focus') { if (hasLL(it) && map) { map.setView([it.lat, it.lng], 16); markers[id]?.openPopup(); $('#map').scrollIntoView({ behavior: 'smooth', block: 'center' }); } return; }
  if (a === 'edit') {
    S.editId = id; $('#itDay').value = String(it.day); $('#itTime').value = it.time || ''; $('#itName').value = it.name; $('#itMemo').value = it.memo || ''; $('#itLoc').value = hasLL(it) ? it.lat + ', ' + it.lng : '';
    $('#formTitle').textContent = '일정 수정'; $('#itSubmit').textContent = '수정 저장'; $('#itCancel').classList.remove('hide');
    renderItems(); $('#itemForm').scrollIntoView({ behavior: 'smooth', block: 'center' }); $('#itName').focus(); return;
  }
  if (a === 'del') {
    if (delArm !== id) { delArm = id; b.textContent = '삭제할까요?'; b.classList.add('warn'); setTimeout(() => { if (delArm === id) { delArm = null; renderItems(); } }, 3500); return; }
    delArm = null; if (S.editId === id) cancelEdit(); await delEntry(id); return;
  }
  const same = sorted().filter(i => i.day === it.day), k = same.indexOf(it), o = same[a === 'up' ? k - 1 : k + 1]; if (!o) return;
  const oa = it.order ?? k, ob = o.order ?? (a === 'up' ? k - 1 : k + 1);
  await putEntry('item', it.id, { ...dataOf(it.id), order: ob === oa ? ob + (a === 'up' ? -.5 : .5) : ob });
  await putEntry('item', o.id, { ...dataOf(o.id), order: oa });
});
$('#days').addEventListener('click', e => {
  const b = e.target.closest('button[data-d]'); if (!b) return;
  S.day = +b.dataset.d; if (!S.editId && S.day >= 0) $('#itDay').value = String(S.day);
  renderAll();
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
  $('#tripModal').classList.remove('hide'); $('#trTitle').focus();
}
const closeModals = () => document.querySelectorAll('.modal').forEach(m => m.classList.add('hide'));
$('#newTrip').addEventListener('click', () => openTripModal(false));
$('#homeNew').addEventListener('click', () => openTripModal(false));
$('#trCancel').addEventListener('click', closeModals);
document.querySelectorAll('.modal').forEach(m => m.addEventListener('click', e => { if (e.target === m) m.classList.add('hide'); }));
addEventListener('keydown', e => { if (e.key === 'Escape') { closeModals(); if (S.pick) setPick(false); } });
$('#tripForm').addEventListener('submit', async e => {
  e.preventDefault();
  const s = $('#trStart').value, en = $('#trEnd').value;
  if (en < s) { $('#trStatus').textContent = '도착일이 출발일보다 빨라요.'; return; }
  const dest = $('#trDest').value.trim();
  const body = { title: $('#trTitle').value.trim(), dest, start: s, end: en, people: Math.max(1, +$('#trPeople').value || 1), cur: $('#trCur').value };
  const btn = $('#trSave'); btn.disabled = true; $('#trStatus').textContent = '저장 중…';
  try {
    const old = tripEdit ? S.trip : null;
    body.center = old && old.dest === dest ? old.center || null : null;
    if (!body.center) { try { const r = await searchPlaces(dest); if (r[0]) body.center = { lat: r[0].lat, lng: r[0].lng }; } catch (_) {} }
    if (tripEdit && old) {
      body.by = old.by || ''; body.createdAt = old.createdAt || Date.now();
      await api.updateTrip(S.tripId, body); api.ping(); closeModals(); await refresh(true);
    } else {
      body.by = myName || ''; body.createdAt = Date.now();
      const id = await api.create(body); closeModals();
      history.pushState(null, '', '?trip=' + id); await openTrip(id);
      toast('여행을 만들었어요. "공유하기"로 일행에게 링크를 보내세요.');
    }
  } catch (x) { console.error(x); $('#trStatus').textContent = '저장하지 못했어요. 인터넷 연결이나 설정(config.js)을 확인해 주세요.'; }
  finally { btn.disabled = false; }
});
$('#trDelete').addEventListener('click', async () => {
  if (!tripDelArm) { tripDelArm = true; $('#trDelete').textContent = '일정·체크리스트·경비까지 모두 지워져요. 한 번 더 누르면 삭제'; return; }
  try { await api.deleteTrip(S.tripId); api.ping(); forgetTrip(S.tripId); closeModals(); history.pushState(null, '', './'); showHome(); toast('여행을 삭제했어요.'); }
  catch (x) { fail(x); }
});

/* ================= 이름 ================= */
$('#nameForm').addEventListener('submit', e => { e.preventDefault(); myName = $('#nmName').value.trim(); store.set('myName', myName); closeModals(); });
$('#nmSkip').addEventListener('click', closeModals);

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
  const c = checks().filter(x => !x.done);
  if (c.length) out.push('□ 아직 못 챙긴 것: ' + c.map(x => x.text).join(', '), '');
  out.push('함께 수정하기: ' + tripUrl(t.id));
  return out.join('\n');
}
$('#shareBtn').addEventListener('click', () => {
  $('#shareUrl').value = tripUrl(S.tripId);
  $('#nativeShare').classList.toggle('hide', !navigator.share);
  $('#shareModal').classList.remove('hide');
});
$('#copyLink').addEventListener('click', async () => toast(await copy(tripUrl(S.tripId)) ? '링크를 복사했어요.' : '복사하지 못했어요. 위 칸을 길게 눌러 복사해 주세요.'));
$('#copyText').addEventListener('click', async () => toast(await copy(itineraryText()) ? '일정을 복사했어요. 카톡에 붙여 넣으세요.' : '복사하지 못했어요.'));
$('#nativeShare').addEventListener('click', async () => { try { await navigator.share({ title: S.trip.title, text: S.trip.title + ' 일정을 같이 짜요!', url: tripUrl(S.tripId) }); } catch (_) {} });
$('#shareClose').addEventListener('click', closeModals);
$('#shareUrl').addEventListener('focus', e => e.target.select());

/* ================= 홈: 링크 열기 ================= */
$('#openForm').addEventListener('submit', e => {
  e.preventDefault();
  const m = $('#openLink').value.match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
  if (!m) { toast('여행 링크를 읽지 못했어요.'); return; }
  history.pushState(null, '', '?trip=' + m[0]); route();
});
addEventListener('popstate', route);
document.addEventListener('click', e => {
  const a = e.target.closest('a.tripcard, a.logo'); if (!a || e.metaKey || e.ctrlKey) return;
  e.preventDefault(); history.pushState(null, '', a.getAttribute('href')); route();
});

route();
})();
