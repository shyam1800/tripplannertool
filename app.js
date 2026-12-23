/* Trip Budget Planner – screens, local storage and Google Drive sync. */
(function () {
  'use strict';
  var Core = window.TripCore;
  var CFG = window.TRIP_CONFIG || {};
  var K = { data: 'trip.v1.data', meta: 'trip.v1.meta', token: 'trip.v1.token', ui: 'trip.v1.ui', auth: 'trip.v1.auth' };
  var $ = function (id) { return document.getElementById(id); };

  /* ───────────── storage ───────────── */
  function readJSON(key, fallback) {
    try { var s = localStorage.getItem(key); return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { toast('This device is out of storage space – the last change is not saved'); return false; }
  }

  var data = Core.normalise(readJSON(K.data, null));
  var meta = readJSON(K.meta, { dirty: false, fileId: null, sig: null, lastSync: 0, email: '', connected: false });
  var ui = Object.assign({ tripId: null, showArchived: false, expCat: '', last: {}, repDay: false, chkWho: '', chkShow: 'all', chkGrp: '' }, readJSON(K.ui, {}));
  var route = 'trips', editingId = null, changeSeq = 0, pendingRender = false, pendingImport = null;

  function saveData() { writeJSON(K.data, data); }
  function saveMeta() { writeJSON(K.meta, meta); }
  function saveUi() { writeJSON(K.ui, ui); }

  /* Every edit goes through here: save on the device, redraw, then queue a Drive sync. */
  function commit(redraw) {
    changeSeq++;
    meta.dirty = true;
    saveData(); saveMeta();
    if (redraw !== false) render();
    scheduleSync(2500);
  }
  function now() { return Date.now(); }
  function touch(r) { r.t = now(); return r; }

  /* ───────────── formatting ───────────── */
  var fmts = {};
  function fmtFor(code, dec) {
    var key = code + dec;
    if (!fmts[key]) {
      try {
        fmts[key] = new Intl.NumberFormat(code === 'INR' ? 'en-IN' : undefined, { style: 'currency', currency: code, minimumFractionDigits: dec, maximumFractionDigits: dec });
      } catch (e) {
        var nf = new Intl.NumberFormat(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });
        fmts[key] = { format: function (n) { return (n < 0 ? '-' : '') + code + ' ' + nf.format(Math.abs(n)); } };
      }
    }
    return fmts[key];
  }
  /* Rounds for display only; stored amounts are never rounded. */
  function money(n, code) {
    n = +n || 0;
    if (Math.abs(n) < 0.005) n = 0;
    var whole = Math.abs(n - Math.round(n)) < 0.005;
    return fmtFor(code || 'INR', whole ? 0 : 2).format(n);
  }
  var nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 4 });
  function pct(v) { return v == null ? '–' : Math.round(v * 100) + '%'; }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function fmtDate(iso, withDow, withYear) {
    if (!Core.isIso(iso)) return '';
    var p = iso.split('-').map(Number), d = new Date(Date.UTC(p[0], p[1] - 1, p[2]));
    return (withDow ? DOW[d.getUTCDay()] + ' ' : '') + p[2] + ' ' + MON[p[1] - 1] + (withYear ? ' ' + p[0] : '');
  }
  function fmtRange(t) {
    if (!t.start) return 'Dates not set';
    var y = t.start.slice(0, 4) !== (t.end || '').slice(0, 4);
    return fmtDate(t.start, false, y) + ' – ' + fmtDate(t.end, false, true);
  }
  function today() { return Core.isoToday(); }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('show'); }, 2800);
  }
  function statusLabel(s) { return s === 'ongoing' ? 'Ongoing' : s === 'done' ? 'Done' : 'Planning'; }
  function bar(p, over, label) {
    var w = Math.max(0, Math.min(1, p || 0)) * 100;
    return '<div class="bar' + (over ? ' over' : '') + '" role="img" aria-label="' + esc(label) + '"><i style="width:' + w.toFixed(1) + '%"></i></div>';
  }
  function overTag(text) { return '<span class="tag over">' + esc(text || 'Over budget') + '</span>'; }

  /* ───────────── current trip ───────────── */
  function trip() {
    var t = ui.tripId && Core.getTrip(data, ui.tripId);
    if (t) return t;
    var list = Core.liveTrips(data, false);
    if (list.length) { ui.tripId = list[0].id; saveUi(); return list[0]; }
    return null;
  }
  function home() { var t = trip(); return t ? t.cur : (data.settings.home || 'INR'); }

  /* ───────────── routing and rendering ───────────── */
  var TITLES = { trips: 'Trips', dash: 'Overview', plan: 'Plan', exp: 'Spending', chk: 'Checklist', reports: 'Reports', settings: 'Settings' };
  var TRIP_ROUTES = { dash: 1, plan: 1, exp: 1, chk: 1, reports: 1 };
  function setRoute() {
    var r = location.hash.replace(/^#/, '').split('/')[0];
    route = TITLES[r] ? r : (trip() ? 'dash' : 'trips');
    render();
    window.scrollTo(0, 0);
  }
  function busyEditing() {
    var a = document.activeElement;
    if ($('exp-dialog').open || $('menu-dialog').open) return true;
    return !!(a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName) && $('view').contains(a));
  }
  function requestRender() { if (busyEditing()) pendingRender = true; else render(); }
  function render() {
    pendingRender = false;
    var t = trip();
    var r = TRIP_ROUTES[route] && !t ? 'trips' : route;
    $('title').textContent = TITLES[r];
    var sw = $('trip-switch');
    if (TRIP_ROUTES[r] && t) { sw.hidden = false; sw.innerHTML = '<span>' + esc(t.name) + '</span> <span aria-hidden="true">▾</span>'; sw.setAttribute('aria-label', 'Trip: ' + t.name + '. Switch trip'); }
    else sw.hidden = true;
    $('fab').hidden = !t || r === 'settings';
    Array.prototype.forEach.call(document.querySelectorAll('#nav a'), function (a) {
      if (a.dataset.route === r) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
      a.classList.toggle('off', !!TRIP_ROUTES[a.dataset.route] && !t);
    });
    var html = { trips: viewTrips, dash: viewDash, plan: viewPlan, exp: viewExp, chk: viewChk, reports: viewReports, settings: viewSettings }[r]();
    $('view').innerHTML = html;
    document.title = TITLES[r] + (t && TRIP_ROUTES[r] ? ' · ' + t.name : '') + ' – Trip Budget';
  }

  /* ───────────── 1. trips list ───────────── */
  function viewTrips() {
    var all = Core.liveTrips(data, true), list = all.filter(function (t) { return ui.showArchived || !t.arch; });
    var arch = all.filter(function (t) { return t.arch; }).length;
    if (!all.length) {
      return '<div class="card empty"><h2>Plan your first trip</h2><p>Set a budget for each category, record spending as it happens and see what is left at a glance.</p>' +
        '<div class="actions" style="justify-content:center"><button type="button" class="btn sea" data-action="trip-new">New trip</button>' +
        '<button type="button" class="btn" data-action="sample">Load sample trip</button></div></div>';
    }
    var cur = trip();
    var out = '<div class="section-head"><h2 class="sr">Your trips</h2><span class="spacer"></span>' +
      (arch ? '<label class="check" style="margin:0"><input type="checkbox" data-change="show-arch"' + (ui.showArchived ? ' checked' : '') + '><span>Show archived (' + arch + ')</span></label>' : '') +
      '<button type="button" class="btn sea" data-action="trip-new">New trip</button></div><div class="trip-grid">';
    list.forEach(function (t) {
      var s = Core.summary(data, t.id, today()), c = t.cur;
      var label = s.budget ? (s.over ? 'Over budget by ' + money(-s.remaining, c) : pct(s.pctUsed) + ' of budget used') : 'No budget planned yet';
      out += '<button type="button" class="trip-card' + (cur && cur.id === t.id ? ' current' : '') + '" data-action="open-trip" data-id="' + esc(t.id) + '">' +
        '<div class="stub"><div><h2>' + esc(t.name) + '</h2><p class="muted small">' + esc(t.dest ? t.dest + ' · ' : '') + esc(fmtRange(t)) + '</p></div>' +
        '<span class="tag st-' + esc(t.status) + '">' + (t.arch ? 'Archived' : statusLabel(t.status)) + '</span></div>' +
        '<div class="body"><div class="figs"><div><small>Budget</small><b>' + money(s.budget, c) + '</b></div>' +
        '<div><small>Spent</small><b>' + money(s.actual, c) + '</b></div>' +
        '<div><small>' + (s.over ? 'Over by' : 'Remaining') + '</small><b class="' + (s.over ? 'neg' : '') + '">' + money(Math.abs(s.remaining), c) + '</b></div></div>' +
        '<div class="bar-row">' + bar(s.pctUsed, s.over, label) + (s.over ? overTag('Over') : '<span class="small muted num">' + pct(s.pctUsed) + '</span>') + '</div>' +
        '<p class="small muted" style="margin-top:6px">' + esc(label) + '</p></div></button>';
    });
    return out + '</div>';
  }

  /* ───────────── 2. overview / dashboard ───────────── */
  function tripHead(t, s) {
    var day = t.status === 'ongoing' && s.elapsed ? ' · day ' + s.elapsed + ' of ' + s.days : ' · ' + s.days + (s.days === 1 ? ' day' : ' days');
    return '<div class="trip-head"><div class="meta"><span class="tag st-' + esc(t.status) + '">' + statusLabel(t.status) + '</span> ' +
      esc(t.dest ? t.dest + ' · ' : '') + esc(fmtRange(t)) + esc(day) + ' · ' + Core.travellers(t) + (Core.travellers(t) === 1 ? ' traveller' : ' travellers') +
      (t.tcur ? ' · 1 ' + esc(t.tcur) + ' = ' + esc(nf.format(t.rate || 0)) + ' ' + esc(t.cur) : '') + '</div>' +
      '<div class="actions">' + (t.folder && t.folder.id ? '<a class="btn small" href="' + esc(folderUrl(t.folder.id)) + '" target="_blank" rel="noopener">Drive folder</a>' : '') +
      '<button type="button" class="btn small" data-action="trip-edit">Edit trip</button>' +
      '<button type="button" class="btn small" data-action="trip-menu" aria-label="More trip actions">More…</button></div></div>';
  }
  function viewDash() {
    var t = trip(), s = Core.summary(data, t.id, today()), c = t.cur, td = today();
    var out = '<div class="stack">' + tripHead(t, s);
    if (t.status === 'planning' && t.start && td >= t.start && td <= t.end) out += '<p class="notice">The trip has started. <button type="button" class="btn small" data-action="set-status" data-s="ongoing">Mark as ongoing</button></p>';
    if (t.status === 'ongoing' && t.end && td > t.end) out += '<p class="notice">The trip has ended. <button type="button" class="btn small" data-action="set-status" data-s="done">Mark as done</button></p>';
    if (!s.budget && !s.actual) out += '<p class="notice">Start by planning amounts per category. <a class="btn small" href="#plan">Open the plan</a></p>';
    out += '<div class="kpis">' +
      kpi('Planned', money(s.budget, c), s.cap != null ? 'Cap ' + money(s.cap, c) + (s.planOverCap ? ' – plan is above the cap' : '') : 'No cap set', s.planOverCap) +
      kpi('Spent', money(s.actual, c), s.fixed ? money(s.fixed, c) + ' prepaid or before the trip' : 'Nothing prepaid') +
      kpi(s.over ? 'Over budget by' : 'Remaining', '<span class="' + (s.over ? 'neg' : '') + '">' + money(Math.abs(s.remaining), c) + '</span>',
        s.cap != null ? (s.capLeft < 0 ? 'Over the cap by ' + money(-s.capLeft, c) : money(s.capLeft, c) + ' left under the cap') : '', s.over) +
      kpi('Budget used', pct(s.pctUsed), bar(s.pctUsed, s.over, pct(s.pctUsed) + ' used') + (s.over ? ' ' + overTag() : ''), s.over) + '</div>';
    if (s.projected != null) {
      out += s.projectedOver > 0.005
        ? '<p class="notice over">At this pace the trip will cost about ' + money(s.projected, c) + ' – projected overspend ' + money(s.projectedOver, c) + '.</p>'
        : '<p class="notice ok">On track: at this pace the trip will cost about ' + money(s.projected, c) + ', within the plan.</p>';
      out += '<p class="small muted">Projection: prepaid items and anything before the start count once; the rest is scaled from ' + s.elapsed + ' of ' + s.days + ' days.</p>';
    }
    if (s.unconverted) out += '<p class="notice over">' + s.unconverted + ' item(s) use a currency without a rate and are left out of the totals. Edit them or set the trip rate.</p>';
    out += '<section class="card"><div class="section-head"><h2>By category</h2><a class="btn small" href="#plan">Edit plan</a></div>' + catTable(s, c) + '</section>';
    out += chkDashCard(t) + '</div>';
    return out;
  }
  function kpi(label, value, sub, over) {
    return '<div class="kpi' + (over ? ' over' : '') + '"><small>' + esc(label) + '</small><b>' + value + '</b>' + (sub ? '<div class="sub">' + sub + '</div>' : '') + '</div>';
  }
  function catTable(s, c) {
    var rows = s.rows.filter(function (r) { return r.budget || r.actual; });
    if (!rows.length) return '<p class="muted">No amounts yet.</p>';
    var body = rows.map(function (r) {
      return '<tr class="' + (r.over ? 'is-over' : '') + '"><th scope="row">' + esc(r.name) + (r.over ? ' ' + overTag('Over') : '') + '</th>' +
        '<td class="num" data-l="Budget">' + money(r.budget, c) + '</td><td class="num" data-l="Actual">' + money(r.actual, c) + '</td>' +
        '<td class="num var" data-l="Variance">' + (r.over ? '−' : '') + money(Math.abs(r.variance), c) + '</td>' +
        '<td class="num pc" data-l="% used">' + (r.budget ? pct(r.pct) : 'Unplanned') + '<span class="mini hide-s">' + bar(r.pct || (r.actual ? 1 : 0), r.over || (!r.budget && r.actual > 0), r.name + ' ' + pct(r.pct)) + '</span></td></tr>';
    }).join('');
    return '<div class="table-wrap"><table class="grid cats"><caption class="sr">Budget against actual by category, in ' + esc(c) + '</caption>' +
      '<thead><tr><th scope="col">Category</th><th scope="col">Budget</th><th scope="col">Actual</th><th scope="col">Variance</th><th scope="col">% used</th></tr></thead><tbody>' + body +
      '<tr class="total' + (s.over ? ' is-over' : '') + '"><th scope="row">Total</th><td class="num" data-l="Budget">' + money(s.budget, c) + '</td><td class="num" data-l="Actual">' + money(s.actual, c) + '</td>' +
      '<td class="num var" data-l="Variance">' + (s.over ? '−' : '') + money(Math.abs(s.remaining), c) + '</td><td class="num pc" data-l="% used">' + pct(s.pctUsed) + '</td></tr></tbody></table></div>' +
      '<p class="small muted" style="margin-top:8px">Variance = budget − actual. A minus sign and “Over” mark a category that is over budget.</p>';
  }

  /* ───────────── 3. plan ───────────── */
  function curOptions(t, sel) {
    var codes = [t.cur]; if (t.tcur && t.tcur !== t.cur) codes.push(t.tcur);
    if (sel && codes.indexOf(sel) < 0) codes.push(sel);
    return codes.map(function (c) { return '<option' + (c === (sel || t.cur) ? ' selected' : '') + '>' + esc(c) + '</option>'; }).join('');
  }
  function lineCalc(l, t) {
    var lc = l.cur || t.cur, tot = Core.lineTotal(l, t), h = Core.lineHome(l, t), parts = [money(+l.amt || 0, lc)];
    if (l.basis === 'day' || l.basis === 'pday') parts.push(Core.tripDays(t) + ' days');
    if (l.basis === 'person' || l.basis === 'pday') parts.push(Core.travellers(t) + ' people');
    var txt = (parts.length > 1 ? parts.join(' × ') + ' = ' : '') + '<b>' + money(tot, lc) + '</b>';
    if (lc !== t.cur) txt += h == null ? ' <span class="neg">– no rate for ' + esc(lc) + '</span>' : ' ≈ <b>' + money(h, t.cur) + '</b>';
    return txt;
  }
  function viewPlan() {
    var t = trip(), s = Core.summary(data, t.id, today()), c = t.cur;
    var rowOf = {}; s.rows.forEach(function (r) { rowOf[r.id] = r; });
    var lines = Core.tripLines(data, t.id);
    var out = '<div class="stack">' + tripHead(t, s) +
      '<div class="card"><div class="plan-total"><h2 style="flex:1">Planned total <span class="num" id="plan-total">' + money(s.budget, c) + '</span></h2>' +
      '<span id="plan-cap">' + capText(s, c) + '</span></div>' +
      '<p class="small muted" style="margin-top:6px">Amounts accept sums like 1200+800. Per-day and per-person lines use the trip length (' + s.days + ' days) and travellers (' + Core.travellers(t) + ').</p></div>';
    Core.tripCats(data, t.id).forEach(function (cat) {
      var mine = lines.filter(function (l) { return l.cat === cat.id; }), r = rowOf[cat.id] || { budget: 0, actual: 0 };
      out += '<section class="card plan-cat" aria-labelledby="pc-' + esc(cat.id) + '"><header><h3 id="pc-' + esc(cat.id) + '">' + esc(cat.name) + '</h3>' +
        '<span class="num" id="ct-' + esc(cat.id) + '">' + money(r.budget, c) + '</span></header>' +
        mine.map(function (l) { return lineRow(l, t, cat.name); }).join('') +
        '<div class="actions" style="margin-top:6px"><button type="button" class="btn small" data-action="line-add" data-cat="' + esc(cat.id) + '">＋ Add ' + (mine.length ? 'another line' : 'amount') + '</button>' +
        '<span class="spacer"></span><span class="small muted">Spent ' + money(r.actual, c) + '</span></div></section>';
    });
    var orphan = lines.filter(function (l) { return !Core.tripCats(data, t.id).some(function (k) { return k.id === l.cat; }); });
    if (orphan.length) out += '<section class="card plan-cat"><header><h3>Uncategorised</h3></header>' + orphan.map(function (l) { return lineRow(l, t, 'Uncategorised'); }).join('') + '</section>';
    out += '<div class="actions"><button type="button" class="btn" data-action="cats">Add, rename or reorder categories</button></div></div>';
    return out;
  }
  function capText(s, c) {
    if (s.cap == null) return '<span class="small muted">No total cap</span>';
    return s.planOverCap ? overTag('Plan is ' + money(s.budget - s.cap, c) + ' above the cap of ' + money(s.cap, c)) : '<span class="tag ok">Within the cap of ' + money(s.cap, c) + '</span>';
  }
  function lineRow(l, t, catName) {
    var id = esc(l.id);
    return '<div class="line" id="line-' + id + '">' +
      '<label class="mini-field"><span>Amount</span><input type="text" inputmode="decimal" autocomplete="off" data-change="line-amt" data-id="' + id + '" value="' + esc(l.amt ? l.amt : '') + '" placeholder="0" aria-label="' + esc(catName) + ' amount"></label>' +
      '<label class="mini-field"><span>Basis</span><select data-change="line-basis" data-id="' + id + '">' + Object.keys(Core.BASES).map(function (b) {
        return '<option value="' + b + '"' + (b === (l.basis || 'total') ? ' selected' : '') + '>' + Core.BASES[b] + '</option>';
      }).join('') + '</select></label>' +
      '<label class="mini-field"><span>Currency</span><select data-change="line-cur" data-id="' + id + '">' + curOptions(t, l.cur) + '</select></label>' +
      '<label class="mini-field l-note"><span>Note</span><input type="text" autocomplete="off" data-change="line-note" data-id="' + id + '" value="' + esc(l.note) + '" placeholder="Optional"></label>' +
      '<button type="button" class="btn icon l-del danger-text" data-action="line-del" data-id="' + id + '" aria-label="Delete this ' + esc(catName) + ' line"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/></svg></button>' +
      '<p class="calc" id="calc-' + id + '">' + lineCalc(l, t) + '</p></div>';
  }
  function patchPlan(lineId) {
    var t = trip(), s = Core.summary(data, t.id, today()), l = Core.byId(data.lines, lineId);
    if (l && $('calc-' + lineId)) $('calc-' + lineId).innerHTML = lineCalc(l, t);
    if ($('plan-total')) $('plan-total').textContent = money(s.budget, t.cur);
    if ($('plan-cap')) $('plan-cap').innerHTML = capText(s, t.cur);
    s.rows.forEach(function (r) { var el = r.id && $('ct-' + r.id); if (el) el.textContent = money(r.budget, t.cur); });
  }

  /* ───────────── 4. spending ───────────── */
  function viewExp() {
    var t = trip(), c = t.cur, cats = Core.tripCats(data, t.id), catName = {};
    data.cats.forEach(function (k) { if (k.trip === t.id) catName[k.id] = k.del ? k.name + ' (deleted)' : k.name; });
    if (ui.expCat && !catName[ui.expCat] && ui.expCat !== '-') ui.expCat = '';
    var all = Core.tripExp(data, t.id), list = all.filter(function (e) {
      return !ui.expCat || (ui.expCat === '-' ? !catName[e.cat] : e.cat === ui.expCat);
    }).sort(function (a, b) { return a.d < b.d ? 1 : a.d > b.d ? -1 : (b.t || 0) - (a.t || 0); });
    var total = 0; list.forEach(function (e) { total += Core.expHome(e, t) || 0; });
    var out = '<div class="filters"><label class="sr" for="exp-filter">Filter by category</label><select id="exp-filter" data-change="exp-cat"><option value="">All categories</option>' +
      cats.map(function (k) { return '<option value="' + esc(k.id) + '"' + (ui.expCat === k.id ? ' selected' : '') + '>' + esc(k.name) + '</option>'; }).join('') + '</select>' +
      '<span class="spacer"></span><span><span class="muted small">' + list.length + (list.length === 1 ? ' expense' : ' expenses') + ' · </span><b class="num">' + money(total, c) + '</b></span>' +
      '<button type="button" class="btn sea" data-action="add-exp">Add expense</button></div>';
    out += recurringBox(t, catName);
    if (!list.length) {
      out += '<div class="card empty"><h2>' + (all.length ? 'Nothing in this category yet' : 'No spending recorded yet') + '</h2><p>Tap “Add expense” – the amount accepts sums like 450+120, and the category and date remember what you used last.</p></div>';
      return out;
    }
    var groups = [], cur = null;
    list.forEach(function (e) { if (!cur || cur.d !== e.d) { cur = { d: e.d, items: [], sum: 0 }; groups.push(cur); } cur.items.push(e); cur.sum += Core.expHome(e, t) || 0; });
    groups.forEach(function (g) {
      var dayNo = t.start && g.d >= t.start && g.d <= t.end ? 'Day ' + (Core.daysBetween(t.start, g.d) + 1) + ' · ' : (t.start && g.d < t.start ? 'Before the trip · ' : t.end && g.d > t.end ? 'After the trip · ' : '');
      out += '<section class="day-group" aria-label="' + esc(fmtDate(g.d, true, true)) + '"><h3 class="day-head"><span>' + esc(dayNo + fmtDate(g.d, true, true)) + '</span><span class="num">' + money(g.sum, c) + '</span></h3><ul class="exp-list">' +
        g.items.map(function (e) {
          var ec = e.cur || c, h = Core.expHome(e, t), bits = [e.by ? 'Paid by ' + e.by : '', Core.forKind(e, t) === 'some' ? forLabel(e, t) : '', e.mode, e.note].filter(Boolean).join(' · ');
          return '<li><button type="button" class="exp-row" data-action="edit-exp" data-id="' + esc(e.id) + '"><span class="what"><b>' + esc(catName[e.cat] || 'Uncategorised') +
            (e.pre ? ' <span class="tag">Prepaid</span>' : '') + (e.rc ? ' <span class="tag">Standard</span>' : '') + forTag(e, t) + '</b><small>' + esc(bits || 'No details') + '</small></span>' +
            '<span class="amt num">' + money(e.a, ec) + (ec !== c ? '<small>' + (h == null ? 'no rate' : '≈ ' + money(h, c) + ' @ ' + esc(nf.format(e.rate))) + '</small>' : '') + '</span></button></li>';
        }).join('') + '</ul></section>';
    });
    return out;
  }
  function recurringBox(t, catName) {
    var items = Core.tripRec(data, t.id);
    return '<details class="box"' + (ui.recOpen ? ' open' : '') + ' data-toggle="rec"><summary>Standard daily expenses' + (items.length ? ' (' + items.length + ')' : '') + '</summary>' +
      '<p class="small muted" style="margin-bottom:8px">Things that repeat every day, such as a metro pass or hotel breakfast. “Apply now” adds each one for the date you pick – never twice for the same day.</p>' +
      (items.length ? '<ul class="rec-list">' + items.map(function (r) {
        return '<li><span><b>' + esc(catName[r.cat] || 'Uncategorised') + '</b> <span class="num">' + money(r.a, r.cur || t.cur) + '</span><br><span class="small muted">' + esc([r.note, r.by && 'Paid by ' + r.by, forLabel(r, t), r.mode].filter(Boolean).join(' · ')) + '</span></span>' +
          '<button type="button" class="btn small" data-action="rec-edit" data-id="' + esc(r.id) + '">Edit</button></li>';
      }).join('') + '</ul>' : '') +
      '<div class="actions"><button type="button" class="btn small" data-action="rec-new">＋ Standard expense</button>' +
      (items.length ? '<button type="button" class="btn small sea" data-action="rec-apply">Apply now…</button>' : '') + '</div></details>';
  }

  /* ───────────── 4b. checklist ───────────── */
  function hasNames(t) { return (t.people || []).some(function (p) { return String(p).trim(); }); }
  function progRow(label, done, total, late, filterName) {
    var p = total ? done / total : 0;
    var name = filterName != null
      ? '<button type="button" class="linkbtn" data-action="chk-who" data-who="' + esc(filterName) + '" aria-label="Show only ' + esc(label) + '’s items">' + esc(label) + '</button>'
      : '<span>' + esc(label) + '</span>';
    return '<div class="share-row prog">' + name + bar(p, false, label + ' ' + pct(p) + ' done') +
      '<span class="num small">' + done + ' of ' + total + ' · ' + (total ? pct(p) : '–') + (late ? ' ' + overTag(late + ' overdue') : '') + '</span></div>';
  }
  function overdueFor(s, name) { return s.overdue.filter(function (o) { return o.left.indexOf(name) >= 0; }).length; }
  /* Compact card on the Overview screen. */
  function chkDashCard(t) {
    var s = Core.chkSummary(data, t.id, today());
    if (!s.items) return '<section class="card"><div class="section-head"><h2>Checklist</h2><a class="btn small" href="#chk">Open checklist</a></div><p class="muted small">No checklist yet – add documents, bookings and packing items, for one person or for everyone.</p></section>';
    return '<section class="card"><div class="section-head"><h2>Checklist <span class="num muted">' + pct(s.pct) + '</span></h2><a class="btn small" href="#chk">Open checklist</a></div>' +
      '<p class="small muted" style="margin-bottom:6px">' + s.done + ' of ' + s.total + ' tasks done · ' + s.complete + ' of ' + s.items + ' items complete' + (s.overdue.length ? ' · <span class="neg">' + s.overdue.length + ' overdue</span>' : '') + '</p>' +
      s.persons.filter(function (r) { return r.total; }).map(function (r) { return progRow(r.name, r.done, r.total, overdueFor(s, r.name), null); }).join('') + '</section>';
  }
  function chkDashboard(s) {
    var out = '<div class="kpis">' +
      kpi('Overall done', pct(s.pct), bar(s.pct, false, pct(s.pct) + ' done') + ' ' + s.done + ' of ' + s.total + ' tasks') +
      kpi('Items complete', s.complete + ' / ' + s.items, 'Complete when everyone assigned has ticked it') +
      kpi('Open tasks', String(s.open), s.dueSoon.length ? s.dueSoon.length + ' due in the next 7 days' : 'Nothing due in the next 7 days') +
      kpi('Overdue', '<span class="' + (s.overdue.length ? 'neg' : '') + '">' + s.overdue.length + '</span>', s.overdue.length ? overTag('Past due date') : 'All on time', s.overdue.length > 0) + '</div>';
    out += '<div class="report-grid">';
    out += '<section class="card"><div class="section-head"><h2>By person</h2>' + (ui.chkWho ? '<button type="button" class="btn small" data-action="chk-who" data-who="">Show everyone</button>' : '') + '</div>' +
      s.persons.filter(function (r) { return r.total || !r.extra; }).map(function (r) { return progRow(r.name + (r.extra ? ' (not in traveller list)' : ''), r.done, r.total, overdueFor(s, r.name), r.name); }).join('') +
      '<p class="small muted" style="margin-top:6px">Tap a name to see only that person’s items.</p></section>';
    out += '<section class="card"><div class="section-head"><h2>By section</h2></div>' +
      s.groups.map(function (g) { return progRow(g.name, g.done, g.total, 0, null); }).join('') + '</section>';
    var alerts = s.overdue.map(function (o) { return { o: o, late: true }; }).concat(s.dueSoon.map(function (o) { return { o: o, late: false }; }));
    if (alerts.length) {
      out += '<section class="card full"><div class="section-head"><h2>Overdue and due soon</h2></div><ul class="chk-alerts">' + alerts.map(function (a) {
        var c = a.o.item;
        return '<li><span><b>' + esc(c.text) + '</b><br><span class="small muted">' + esc(c.grp || 'Other') + ' · waiting on ' + esc(a.o.left.join(', ')) + '</span></span>' +
          (a.late ? overTag('Overdue · ' + fmtDate(c.due, true)) : '<span class="tag">Due ' + esc(fmtDate(c.due, true)) + '</span>') + '</li>';
      }).join('') + '</ul></section>';
    }
    return out + '</div>';
  }
  function chkRow(c, t, idx, td) {
    var who = Core.chkAssignees(c, t);
    if (ui.chkWho && who.indexOf(ui.chkWho) < 0) return '';
    var shown = ui.chkWho ? [ui.chkWho] : who;
    var isDone = function (p) { return Core.chkIsDone(idx, c.id, p); };
    var full = shown.every(isDone), allDone = who.every(isDone);
    if (ui.chkShow === 'open' && full) return '';
    if (ui.chkShow === 'done' && !full) return '';
    var bits = [(c.who && c.who.length ? 'For ' + who.join(', ') : 'For everyone') + (who.length > 1 ? ' · ' + who.filter(isDone).length + '/' + who.length + ' done' : '')];
    if (c.note) bits.push(c.note);
    var att = (c.files || []).length ? '<small class="att">Attached: ' + c.files.map(function (f) {
      return '<a href="' + esc(f.url || ('https://drive.google.com/file/d/' + f.id + '/view')) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>';
    }).join(', ') + '</small>' : '';
    var due = '';
    if (c.due) due = !allDone && c.due < td ? ' ' + overTag('Overdue · ' + fmtDate(c.due, true)) : ' <span class="tag">' + (allDone ? 'Was due ' : 'Due ') + esc(fmtDate(c.due, true)) + '</span>';
    return '<li class="' + (full ? 'is-done' : '') + '"><div class="chk-main"><b>' + esc(c.text) + due + '</b><small>' + esc(bits.join(' · ')) + '</small>' + att + '</div>' +
      '<div class="chk-ticks">' + shown.map(function (p) {
        return '<label class="tick"><input type="checkbox" data-change="chk-tick" data-id="' + esc(c.id) + '" data-who="' + esc(p) + '"' + (isDone(p) ? ' checked' : '') +
          ' aria-label="' + esc(c.text) + ' – done by ' + esc(p) + '"><span aria-hidden="true">' + esc(p) + '</span></label>';
      }).join('') +
      (shown.length > 1 ? '<button type="button" class="btn small" data-action="chk-all" data-id="' + esc(c.id) + '">' + (full ? 'Clear all' : 'All done') + '</button>' : '') +
      (t.folder && t.folder.id ? '<button type="button" class="btn icon" data-action="doc-attach" data-id="' + esc(c.id) + '" aria-label="Attach a file to “' + esc(c.text) + '”" title="Attach a file (saved in the trip’s Drive folder)"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 11l-8.5 8.5a5 5 0 01-7-7L13 4a3.5 3.5 0 015 5l-8.5 8.5a2 2 0 01-3-3L14 7"/></svg></button>' : '') +
      '<button type="button" class="btn icon" data-action="chk-edit" data-id="' + esc(c.id) + '" aria-label="Edit “' + esc(c.text) + '”"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16zM14 6l4 4"/></svg></button></div></li>';
  }
  function viewChk() {
    var t = trip(), td = today(), s = Core.chkSummary(data, t.id, td);
    var out = '<div class="stack">' + tripHead(t, Core.summary(data, t.id, td));
    if (!hasNames(t)) out += '<p class="notice">Add traveller names (Edit trip → Traveller names) to assign items to each person. Until then everything is under “Me”. <button type="button" class="btn small" data-action="trip-edit">Edit trip</button></p>';
    out += docsCard(t);
    if (!s.items) {
      return out + '<div class="card empty"><h2>No checklist yet</h2><p>Track passports, visas, bookings and packing. Give each item to everyone or to specific people – each person ticks their own.</p>' +
        '<div class="actions" style="justify-content:center"><button type="button" class="btn sea" data-action="chk-starter">Add starter checklist</button><button type="button" class="btn" data-action="chk-new">Add an item</button></div></div></div>';
    }
    var known = s.persons.filter(function (r) { return r.total || !r.extra; }).map(function (r) { return r.name; });
    if (ui.chkWho && known.indexOf(ui.chkWho) < 0) ui.chkWho = '';
    var groups = s.groups.map(function (g) { return g.name; });
    if (ui.chkGrp && groups.indexOf(ui.chkGrp) < 0) ui.chkGrp = '';
    out += chkDashboard(s);
    out += '<div class="filters" style="margin-bottom:0"><label class="sr" for="chk-who">Person</label><select id="chk-who" data-change="chk-who"><option value="">All people</option>' +
      known.map(function (n) { return '<option value="' + esc(n) + '"' + (ui.chkWho === n ? ' selected' : '') + '>' + esc(n) + '</option>'; }).join('') + '</select>' +
      '<label class="sr" for="chk-grp">Section</label><select id="chk-grp" data-change="chk-grp"><option value="">All sections</option>' +
      groups.map(function (g) { return '<option value="' + esc(g) + '"' + (ui.chkGrp === g ? ' selected' : '') + '>' + esc(g) + '</option>'; }).join('') + '</select>' +
      '<div class="seg" role="radiogroup" aria-label="Show">' + [['all', 'All'], ['open', 'To do'], ['done', 'Done']].map(function (o) {
        return '<label><input type="radio" name="chk-show" data-change="chk-show" value="' + o[0] + '"' + (ui.chkShow === o[0] ? ' checked' : '') + '><span>' + o[1] + '</span></label>';
      }).join('') + '</div>' +
      '<button type="button" class="btn sea" data-action="chk-new">Add item</button></div>';
    var shownAny = false, items = Core.tripChk(data, t.id);
    s.groups.forEach(function (g) {
      if (ui.chkGrp && ui.chkGrp !== g.name) return;
      var rows = items.filter(function (c) { return (c.grp || 'Other') === g.name; }).map(function (c) { return chkRow(c, t, s.index, td); }).join('');
      if (!rows) return;
      shownAny = true;
      out += '<section class="card chk-group" aria-label="' + esc(g.name) + '"><header><h3>' + esc(g.name) + '</h3><span class="small muted num">' + g.done + ' / ' + g.total + '</span>' +
        '<button type="button" class="btn small" data-action="chk-new" data-grp="' + esc(g.name) + '" aria-label="Add an item to ' + esc(g.name) + '">＋ Add</button></header><ul class="chk-list">' + rows + '</ul></section>';
    });
    if (!shownAny) out += '<div class="card empty"><h2>Nothing to show</h2><p>No items match these filters' + (ui.chkShow === 'open' ? ' – everything here is done' : '') + '.</p></div>';
    out += '<div class="actions"><button type="button" class="btn" data-action="chk-starter">Add starter items</button><span class="small muted">Adds a standard list; items you already have are skipped.</span></div>';
    return out + '</div>';
  }
  function chkForm(c, preset) {
    var t = trip(), people = Core.chkPeople(t), isNew = !c;
    c = c || { text: '', grp: (preset && preset.grp) || ui.chkLastGrp || 'Documents', who: ui.chkWho ? [ui.chkWho] : [], due: '', note: '' };
    (c.who || []).forEach(function (p) { if (people.indexOf(p) < 0) people.push(p); });
    var some = (c.who || []).length > 0;
    openMenu('<form id="chk-form" novalidate><h2>' + (isNew ? 'New checklist item' : 'Edit checklist item') + '</h2>' +
      '<label class="field"><span>Item</span><input id="cf-text" type="text" required autocomplete="off" value="' + esc(c.text) + '" placeholder="e.g. Passport, visa, travel insurance"></label>' +
      '<div class="row2"><label class="field grow"><span>Section</span><input id="cf-grp" type="text" list="chk-grp-list" autocomplete="off" value="' + esc(c.grp) + '"></label>' +
      '<label class="field grow"><span>Due date (optional)</span><input id="cf-due" type="date" value="' + esc(c.due) + '"></label></div>' +
      '<datalist id="chk-grp-list">' + Core.chkGroups(data, t.id).map(function (g) { return '<option value="' + esc(g) + '">'; }).join('') + '</datalist>' +
      '<div class="field"><span id="cf-mode-l">Who has to do it</span><div class="seg" role="radiogroup" aria-labelledby="cf-mode-l">' +
      '<label><input type="radio" name="cf-mode" value="all"' + (some ? '' : ' checked') + '><span>All travellers</span></label>' +
      '<label><input type="radio" name="cf-mode" value="some"' + (some ? ' checked' : '') + '><span>Specific people</span></label></div></div>' +
      '<fieldset id="cf-people" class="people-pick"' + (some ? '' : ' hidden') + '><legend class="sr">People</legend>' + people.map(function (p) {
        return '<label class="check"><input type="checkbox" name="cf-who" value="' + esc(p) + '"' + ((c.who || []).indexOf(p) >= 0 ? ' checked' : '') + '><span>' + esc(p) + '</span></label>';
      }).join('') + '</fieldset>' +
      '<p class="small muted" style="margin:-4px 0 12px">“All travellers” follows the trip’s traveller names' + (hasNames(t) ? ' (' + esc(Core.chkPeople(t).join(', ')) + ')' : ' – none set yet, so it shows as “Me”') + ', including people added later. Each person ticks the item for themselves.</p>' +
      '<label class="field"><span>Note</span><input id="cf-note" type="text" autocomplete="off" value="' + esc(c.note) + '" placeholder="Optional"></label>' +
      ((c.files || []).length ? '<div class="field"><span>Attached files</span><ul class="att-list">' + c.files.map(function (f) {
        return '<li><a href="' + esc(f.url || ('https://drive.google.com/file/d/' + f.id + '/view')) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>' +
          '<button type="button" class="btn small" data-action="chk-unattach" data-id="' + esc(c.id) + '" data-file="' + esc(f.id) + '">Unlink</button></li>';
      }).join('') + '</ul><small class="hint">Unlink only removes it from this item – the file stays in the Drive folder.</small></div>' : '') +
      '<p id="cf-error" class="error" role="alert" hidden></p>' +
      '<div class="dialog-actions">' + (isNew ? '' : '<button type="button" class="btn danger-text" data-action="chk-del" data-id="' + esc(c.id) + '">Delete</button>') +
      '<span class="spacer"></span><button type="button" class="btn" data-action="close-dialog">Cancel</button>' +
      (isNew ? '<button type="button" class="btn" data-action="chk-save-more">Save + another</button>' : '') +
      '<button type="submit" class="btn primary" data-id="' + esc(c.id || '') + '">Save</button></div></form>');
  }
  function saveChk(id, another) {
    var t = trip(), err = function (m) { $('cf-error').textContent = m; $('cf-error').hidden = false; };
    var text = $('cf-text').value.trim(), grp = $('cf-grp').value.trim() || 'Other', due = $('cf-due').value, note = $('cf-note').value.trim();
    var mode = (document.querySelector('input[name=cf-mode]:checked') || {}).value || 'all';
    var who = mode === 'some' ? Array.prototype.map.call(document.querySelectorAll('input[name=cf-who]:checked'), function (x) { return x.value; }) : [];
    if (!text) { $('cf-text').focus(); return err('Write what needs to be done.'); }
    if (mode === 'some' && !who.length) return err('Pick at least one person, or choose “All travellers”.');
    if (id) {
      var c = Core.byId(data.chk, id); if (!c) return;
      c.text = text; c.grp = grp; c.who = who; c.due = Core.isIso(due) ? due : ''; c.note = note; touch(c);
    } else Core.addChkItem(data, t.id, { text: text, grp: grp, who: who, due: due, note: note }, now());
    ui.chkLastGrp = grp; saveUi();
    commit(false);
    if (another) { chkForm(null, { grp: grp }); $('cf-text').focus(); pendingRender = true; toast('Saved – add the next one'); return; }
    closeMenu(); render(); toast(id ? 'Item saved' : 'Item added');
  }

  /* ───────────── 5. reports ───────────── */
  function viewReports() {
    var t = trip(), c = t.cur, s = Core.summary(data, t.id, today());
    if (!s.actual && !s.budget) return '<div class="card empty"><h2>Nothing to report yet</h2><p>Plan a budget or record some spending to see charts here.</p></div>';
    var days = Core.perDay(data, t.id), sh = Core.shares(data, t.id), cum = Core.cumulative(data, t.id);
    var inTrip = days.filter(function (d) { return d.inTrip; }), tripSpent = inTrip.reduce(function (a, d) { return a + d.v; }, 0);
    var el = s.elapsed || 0, avg = el ? inTrip.filter(function (d) { return d.d <= today(); }).reduce(function (a, d) { return a + d.v; }, 0) / el : null;
    var out = '<div class="report-grid">';
    out += '<section class="card"><div class="section-head"><h2>Spending per day</h2></div>' + dayChart(days, c) +
      '<p class="small muted" style="margin-top:6px">' + money(tripSpent, c) + ' during the trip' + (avg != null ? ' · ' + money(avg, c) + ' a day so far' : '') + '. Grey bars are before or after the trip dates.</p>' +
      '<details style="margin-top:8px"><summary class="small">Show as a table</summary><div class="table-wrap"><table class="grid"><thead><tr><th scope="col">Date</th><th scope="col">Spent</th></tr></thead><tbody>' +
      days.filter(function (d) { return d.v; }).map(function (d) { return '<tr><td>' + esc(fmtDate(d.d, true, true)) + '</td><td class="num">' + money(d.v, c) + '</td></tr>'; }).join('') + '</tbody></table></div></details></section>';
    out += '<section class="card"><div class="section-head"><h2>Share by category</h2></div>' + (sh.length ? sh.map(function (r) {
      return '<div class="share-row"><span>' + esc(r.name) + '</span>' + bar(r.share, false, r.name + ' ' + pct(r.share)) + '<span class="num small">' + money(r.v, c) + ' · ' + pct(r.share) + '</span></div>';
    }).join('') : '<p class="muted">No spending yet.</p>') + '</section>';
    out += '<section class="card full"><div class="section-head"><h2>Cumulative: actual against plan</h2></div>' + cumChart(cum, c) +
      '<div class="legend"><span><i style="background:var(--sea-bar)"></i>Actual</span><span><i style="background:var(--plan-bar)"></i>Planned, spread evenly over the days</span></div></section>';
    out += splitSection(t);
    return out + '</div>';
  }
  function niceMax(v) {
    if (v <= 0) return 1;
    var p = Math.pow(10, Math.floor(Math.log10(v))), n = v / p;
    return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
  }
  function shortMoney(v, c) {
    try { return new Intl.NumberFormat(c === 'INR' ? 'en-IN' : undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v); } catch (e) { return String(Math.round(v)); }
  }
  /* Chart width follows the screen so the 11px labels stay readable on a phone. */
  function chartW(half) {
    var w = ($('view').clientWidth || 640) - 34;
    if (half && window.innerWidth >= 1100) w = w / 2 - 8;
    return Math.round(Math.max(300, Math.min(900, w)));
  }
  function dayChart(days, c) {
    if (!days.length) return '<p class="muted">No days to show.</p>';
    var W = chartW(true), H = 220, L = 44, B = 26, T = 8, n = days.length, max = niceMax(Math.max.apply(null, days.map(function (d) { return d.v; })));
    var bw = (W - L - 4) / n, step = Math.ceil(n / Math.max(3, Math.floor(W / 64))), g = '';
    for (var k = 0; k <= 4; k++) {
      var y = T + (H - T - B) * (1 - k / 4);
      g += '<line class="axis" x1="' + L + '" x2="' + W + '" y1="' + y + '" y2="' + y + '"/><text x="' + (L - 6) + '" y="' + (y + 4) + '" text-anchor="end">' + esc(shortMoney(max * k / 4, c)) + '</text>';
    }
    days.forEach(function (d, i) {
      var h = (H - T - B) * d.v / max, x = L + i * bw + bw * 0.15;
      g += '<rect class="' + (d.inTrip ? 'b-act' : 'b-out') + '" x="' + x.toFixed(1) + '" y="' + (H - B - h).toFixed(1) + '" width="' + (bw * 0.7).toFixed(1) + '" height="' + Math.max(0, h).toFixed(1) + '" rx="2"><title>' + esc(fmtDate(d.d, true) + ': ' + money(d.v, c)) + '</title></rect>';
      if (i % step === 0) g += '<text x="' + (L + i * bw + bw / 2).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + esc(fmtDate(d.d)) + '</text>';
    });
    var top = days.slice().sort(function (a, b) { return b.v - a.v; })[0];
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc('Spending per day over ' + n + ' days. Highest: ' + money(top.v, c) + ' on ' + fmtDate(top.d, true)) + '">' + g + '</svg>';
  }
  function cumChart(pts, c) {
    var W = chartW(false), H = 240, L = 50, B = 26, T = 10, n = pts.length;
    var max = niceMax(Math.max.apply(null, pts.map(function (p) { return Math.max(p.actual, p.planned); })));
    var x = function (i) { return L + (n > 1 ? i * (W - L - 10) / (n - 1) : 0); }, y = function (v) { return T + (H - T - B) * (1 - v / max); };
    var g = '', step = Math.ceil(n / Math.max(3, Math.floor(W / 56)));
    for (var k = 0; k <= 4; k++) g += '<line class="axis" x1="' + L + '" x2="' + W + '" y1="' + y(max * k / 4) + '" y2="' + y(max * k / 4) + '"/><text x="' + (L - 6) + '" y="' + (y(max * k / 4) + 4) + '" text-anchor="end">' + esc(shortMoney(max * k / 4, c)) + '</text>';
    var pa = pts.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.actual).toFixed(1); }).join(' ');
    var pp = pts.map(function (p, i) { return (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(p.planned).toFixed(1); }).join(' ');
    pts.forEach(function (p, i) { if (i % step === 0 || i === n - 1) g += '<text x="' + x(i).toFixed(1) + '" y="' + (H - 8) + '" text-anchor="middle">' + esc(p.label.replace('Day ', 'D')) + '</text>'; });
    var last = pts[pts.length - 1];
    return '<svg class="chart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc('Cumulative spending ' + money(last.actual, c) + ' against a plan of ' + money(last.planned, c)) + '">' + g +
      '<path class="l-plan" d="' + pp + '"/><path class="l-act" d="' + pa + '"/></svg>';
  }
  function splitSection(t) {
    var st = Core.settle(data, t.id), c = t.cur, mode = (t.split && t.split.mode) || 'equal';
    var out = '<section class="card full"><div class="section-head"><h2>Per-person split</h2>' +
      '<div class="seg" role="radiogroup" aria-label="How to split">' + ['equal', 'custom'].map(function (m) {
        return '<label><input type="radio" name="split-mode" data-change="split-mode" value="' + m + '"' + (m === mode ? ' checked' : '') + '><span>' + (m === 'equal' ? 'Equal' : 'Custom shares') + '</span></label>';
      }).join('') + '</div></div>';
    if (!(t.people || []).length) out += '<p class="small muted">Add traveller names under Edit trip to split costs. Until then, “Paid by” names are used.</p>';
    if (mode === 'custom') {
      out += '<p class="small muted">Shares are weights: 2 and 1 means two-thirds and one-third.</p><div class="people-w">' + st.people.map(function (p) {
        var w = ((t.split || {}).w || {})[p.name];
        return '<label class="mini-field"><span>' + esc(p.name) + '</span><input type="text" inputmode="decimal" data-change="split-w" data-name="' + esc(p.name) + '" value="' + esc(w == null ? '' : w) + '" placeholder="0"></label>';
      }).join('') + '</div>';
    }
    if (!st.people.length) return out + '<p class="muted">No spending yet.</p></section>';
    if (st.direct > 0.005) out += '<p class="small muted split-note">Shared spending <b class="num">' + money(st.shared, c) + '</b> is split by the shares below. ' +
      '<b class="num">' + money(st.direct, c) + '</b> was spent for specific people: it is charged only to them, and spending for yourself is never split.</p>';
    out += '<div class="table-wrap"><table class="grid split"><thead><tr><th scope="col">Person</th><th scope="col">Paid</th><th scope="col">Share</th><th scope="col">Balance</th></tr></thead><tbody>' +
      st.people.map(function (p) {
        var parts = [];
        if (p.direct > 0.005) parts.push('incl. ' + money(p.direct, c) + ' just for them');
        return '<tr><th scope="row">' + esc(p.name) + '</th><td class="num">' + money(p.paid, c) + '</td><td class="num">' + money(p.share, c) + ' <span class="muted small wt">(' + pct(p.weight) + ')</span>' +
          (parts.length ? '<span class="muted small sub">' + esc(parts.join(' ')) + '</span>' : '') + '</td>' +
          '<td class="num bal ' + (p.net < -0.005 ? 'neg' : p.net > 0.005 ? 'pos' : '') + '">' + (p.net < -0.005 ? 'owes ' + money(-p.net, c) : p.net > 0.005 ? 'gets back ' + money(p.net, c) : 'settled') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
    out += st.transfers.length ? '<h3 style="margin-top:14px">Who owes whom</h3><ul class="transfers">' + st.transfers.map(function (x) {
      return '<li><b>' + esc(x.from) + '</b> pays <b>' + esc(x.to) + '</b> <span class="num">' + money(x.amount, c) + '</span></li>';
    }).join('') + '</ul>' : '<p class="notice ok" style="margin-top:10px">Everyone is settled.</p>';
    return out + '</section>';
  }

  /* ───────────── 6. settings ───────────── */
  function viewSettings() {
    var t = trip();
    var out = '<div class="settings-grid">' + syncSettings();
    out += '<section class="card"><h2>Currency and rates</h2>' +
      '<label class="field" style="margin-top:12px"><span>Home currency for new trips (3-letter code)</span><input type="text" maxlength="3" autocapitalize="characters" data-change="set-home" value="' + esc(data.settings.home || 'INR') + '"></label>' +
      (t ? '<h3 style="margin-top:6px">' + esc(t.name) + '</h3><div class="row2" style="margin-top:8px">' +
        '<label class="field"><span>Home</span><input type="text" maxlength="3" autocapitalize="characters" data-change="trip-cur" value="' + esc(t.cur) + '"></label>' +
        '<label class="field"><span>Trip currency</span><input type="text" maxlength="3" autocapitalize="characters" data-change="trip-tcur" value="' + esc(t.tcur) + '" placeholder="None"></label>' +
        '<label class="field grow"><span>Rate: 1 ' + esc(t.tcur || 'trip unit') + ' = ? ' + esc(t.cur) + '</span><input type="text" inputmode="decimal" data-change="trip-rate" value="' + esc(t.rate || '') + '"' + (t.tcur ? '' : ' disabled') + '></label></div>' +
        '<p class="small muted">Rates are typed in by you – there is no live rate feed. A new rate applies to budget lines and to new expenses; expenses already entered keep the rate they were saved with.</p>' : '<p class="muted">Create a trip to set its currencies.</p>') + '</section>';
    out += '<section class="card"><h2>Excel</h2><p class="small muted" style="margin:6px 0 12px">Add or edit ' + (t ? 'expenses of “' + esc(t.name) + '”' : 'expenses') + ' in a spreadsheet. Rows with an ID update that expense, rows without one are added, “yes” in Delete removes it. Re-importing the same file never adds duplicates. You see a summary before anything is saved.</p>' +
      '<div class="actions"><button type="button" class="btn" data-action="xl-template">Download template</button>' +
      '<button type="button" class="btn" data-action="xl-export"' + (t ? '' : ' disabled') + '>Download expenses</button>' +
      '<button type="button" class="btn sea" data-action="xl-import"' + (t ? '' : ' disabled') + '>Import from Excel…</button></div>' +
      '<p class="small muted" style="margin-top:8px">The Excel library loads from cdnjs.cloudflare.com the first time, so that first use needs internet.</p></section>';
    out += '<section class="card"><h2>Backup</h2><p class="small muted" style="margin:6px 0 12px">A JSON backup holds every trip. Restoring merges the backup with what is here; for any item changed in both, the later change wins.</p>' +
      '<div class="actions"><button type="button" class="btn" data-action="json-export">Download backup</button><button type="button" class="btn" data-action="json-import">Restore backup…</button>' +
      '<button type="button" class="btn" data-action="sample">Load sample trip</button></div>' +
      '<details style="margin-top:14px"><summary class="small">Erase this device’s copy</summary><p class="small muted" style="margin:8px 0">Removes the data stored in this browser only. The file in Google Drive is not touched.</p>' +
      '<button type="button" class="btn danger-text" data-action="erase">Erase local copy</button></details></section>';
    return out + '</div>';
  }
  function syncSettings() {
    var ready = driveReady(), tgt = driveTarget();
    var state = { local: 'Not set up', offline: 'Offline – changes are kept and sent later', signin: 'Sign-in needed', syncing: 'Syncing…', ok: 'Synced', error: 'Problem: ' + syncMsg }[syncState];
    var folderToggle = '<label class="check" style="margin-top:8px"><input type="checkbox" data-change="set-folders"' + (data.settings.tripFolders === 0 ? '' : ' checked') + '><span>Make a Drive folder for each new trip, for tickets, visas and forms</span></label>' +
      '<p class="small muted">Trip folders go inside ' + (driveTarget() && driveTarget().root ? 'My Drive' : 'the Drive folder from config.js') + ', named like “Japan in spring (2026-03-01)”.</p>';
    return '<section class="card"><h2>Google Drive sync</h2>' + folderToggle +
      (ready ? '<dl class="kv"><dt>Status</dt><dd>' + esc(state) + '</dd>' +
        (meta.email ? '<dt>Account</dt><dd>' + esc(meta.email) + '</dd>' : '') +
        '<dt>File</dt><dd>' + esc(fileName()) + (tgt && tgt.root ? ' (in My Drive)' : ' (in the folder from config.js)') + '</dd>' +
        '<dt>Last sync</dt><dd>' + (meta.lastSync ? esc(new Date(meta.lastSync).toLocaleString()) : 'Never') + '</dd>' +
        '<dt>Redirect URI</dt><dd><code>' + esc(redirectUri()) + '</code></dd></dl>' +
        '<div class="actions">' + (meta.connected
          ? '<button type="button" class="btn sea" data-action="sync-now">Sync now</button><button type="button" class="btn" data-action="disconnect">Disconnect</button>'
          : '<button type="button" class="btn sea" data-action="connect">Connect Google Drive</button>') + '</div>'
        : '<p class="small muted" style="margin:6px 0 10px">Sync is not set up yet. The app works fully on this device; to share data between your Mac, iPhone and iPad, fill in the two placeholders in <code>config.js</code> (see README). Use this redirect URI in Google Cloud:</p><p><code>' + esc(redirectUri()) + '</code></p>') +
      '</section>';
  }

  /* ───────────── trip dialog ───────────── */
  function openMenu(html) { $('menu-body').innerHTML = html; if (!$('menu-dialog').open) $('menu-dialog').showModal(); var f = $('menu-body').querySelector('input:not([type=hidden]),select,button'); if (f && f.tagName !== 'BUTTON') f.focus(); }
  function closeMenu() { if ($('menu-dialog').open) $('menu-dialog').close(); }
  function tripForm(t) {
    var isNew = !t;
    t = t || { name: '', dest: '', start: '', end: '', n: 1, cur: data.settings.home || 'INR', tcur: '', rate: '', status: 'planning', cap: null, people: [] };
    openMenu('<form id="trip-form" novalidate><h2>' + (isNew ? 'New trip' : 'Edit trip') + '</h2>' +
      '<label class="field"><span>Trip name</span><input id="tf-name" type="text" required value="' + esc(t.name) + '" placeholder="e.g. Japan in spring"></label>' +
      '<label class="field"><span>Destination</span><input id="tf-dest" type="text" value="' + esc(t.dest) + '" placeholder="Optional"></label>' +
      '<div class="row2"><label class="field grow"><span>Start date</span><input id="tf-start" type="date" value="' + esc(t.start) + '"></label>' +
      '<label class="field grow"><span>End date</span><input id="tf-end" type="date" value="' + esc(t.end) + '"></label></div>' +
      '<div class="row2"><label class="field"><span>Travellers</span><input id="tf-n" type="number" min="1" max="99" inputmode="numeric" value="' + esc(t.n) + '"></label>' +
      '<label class="field grow"><span>Traveller names (comma separated, optional)</span><input id="tf-people" type="text" value="' + esc((t.people || []).join(', ')) + '" placeholder="For the per-person split"></label></div>' +
      '<div class="row2"><label class="field"><span>Home currency</span><input id="tf-cur" type="text" maxlength="3" autocapitalize="characters" value="' + esc(t.cur) + '"></label>' +
      '<label class="field"><span>Trip currency</span><input id="tf-tcur" type="text" maxlength="3" autocapitalize="characters" value="' + esc(t.tcur) + '" placeholder="Optional"></label>' +
      '<label class="field grow"><span id="tf-rate-l">Rate: 1 trip unit = ? home</span><input id="tf-rate" type="text" inputmode="decimal" value="' + esc(t.rate || '') + '"></label></div>' +
      '<label class="field"><span>Total budget cap (optional, in home currency)</span><input id="tf-cap" type="text" inputmode="decimal" value="' + esc(t.cap || '') + '" placeholder="No cap"></label>' +
      '<div class="field"><span id="tf-st-l">Status</span><div class="seg" role="radiogroup" aria-labelledby="tf-st-l">' + Core.STATUSES.map(function (s) {
        return '<label><input type="radio" name="tf-status" value="' + s + '"' + (s === t.status ? ' checked' : '') + '><span>' + statusLabel(s) + '</span></label>';
      }).join('') + '</div></div>' +
      '<p id="tf-error" class="error" role="alert" hidden></p>' +
      '<div class="dialog-actions"><span class="spacer"></span><button type="button" class="btn" data-action="close-dialog">Cancel</button>' +
      '<button type="submit" class="btn primary" data-id="' + esc(t.id || '') + '">' + (isNew ? 'Create trip' : 'Save') + '</button></div></form>');
    rateLabel();
  }
  function rateLabel() {
    var l = $('tf-rate-l'); if (!l) return;
    var tc = $('tf-tcur').value.trim().toUpperCase(), hc = $('tf-cur').value.trim().toUpperCase();
    l.textContent = 'Rate: 1 ' + (tc || 'trip unit') + ' = ? ' + (hc || 'home');
    $('tf-rate').disabled = !tc;
  }
  function saveTripForm(id) {
    var err = function (m) { $('tf-error').textContent = m; $('tf-error').hidden = false; };
    var f = {
      name: $('tf-name').value.trim(), dest: $('tf-dest').value.trim(), start: $('tf-start').value, end: $('tf-end').value,
      n: parseInt($('tf-n').value, 10), cur: $('tf-cur').value.trim().toUpperCase(), tcur: $('tf-tcur').value.trim().toUpperCase(),
      people: $('tf-people').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      status: (document.querySelector('input[name=tf-status]:checked') || {}).value || 'planning'
    };
    var rawRate = $('tf-rate').value.trim(), rawCap = $('tf-cap').value.trim();
    f.rate = rawRate ? Core.parseAmount(rawRate) : 0;
    f.cap = rawCap ? Core.parseAmount(rawCap) : null;
    if (!f.name) return err('Give the trip a name.');
    if ((f.start && !f.end) || (!f.start && f.end)) return err('Set both dates, or neither.');
    if (f.start && f.end < f.start) return err('The end date is before the start date.');
    if (!(f.n >= 1 && f.n <= 99)) return err('Travellers should be between 1 and 99.');
    if (!/^[A-Z]{3}$/.test(f.cur)) return err('Home currency should be a 3-letter code such as INR.');
    if (f.tcur && !/^[A-Z]{3}$/.test(f.tcur)) return err('Trip currency should be a 3-letter code such as THB, or empty.');
    if (f.tcur === f.cur) f.tcur = '';
    if (f.tcur && !(f.rate > 0)) return err('Enter the rate: how many ' + f.cur + ' one ' + f.tcur + ' costs.');
    if (rawCap && !(f.cap > 0)) return err('The cap should be a positive number, or empty.');
    var t;
    if (id) {
      t = Core.getTrip(data, id);
      var oldP = (t.people || []).slice();       // a renamed traveller keeps their checklist ticks
      if (oldP.length === f.people.length) oldP.forEach(function (p, i) { if (p && f.people[i] && p !== f.people[i]) Core.renameChkPerson(data, t.id, p, f.people[i], now()); });
      Object.keys(f).forEach(function (k) { t[k] = f[k]; });
      if (!f.tcur) t.rate = 0;
      touch(t);
    } else {
      f.wantFolder = data.settings.tripFolders === 0 ? 0 : 1;
      t = Core.newTrip(data, f, now());
      ui.tripId = t.id; saveUi();
    }
    closeMenu();
    commit(false);
    if (!id) location.hash = '#plan'; else render();
    toast(id ? 'Trip saved' : 'Trip created with ' + Core.DEFAULT_CATS.length + ' categories' + (t.wantFolder ? (driveCanUse() ? ' – making its Drive folder' : ' – its Drive folder is made at the next sync') : ''));
    ensureTripFolders();       // new trip: make its folder; renamed trip: rename its folder
  }
  function tripMenu() {
    var t = trip();
    openMenu('<h2>' + esc(t.name) + '</h2><div class="stack">' +
      '<button type="button" class="btn" style="width:100%" data-action="trip-dup">Duplicate as template<span class="sr"> (copies plan, not expenses)</span></button>' +
      '<p class="small muted">Copies the categories, budget lines and standard expenses – not the spending.</p>' +
      '<button type="button" class="btn" style="width:100%" data-action="trip-arch">' + (t.arch ? 'Unarchive trip' : 'Archive trip') + '</button>' +
      '<button type="button" class="btn danger-text" style="width:100%" data-action="trip-del">Delete trip…</button>' +
      '<button type="button" class="btn" style="width:100%" data-action="close-dialog">Close</button></div>');
  }

  /* ───────────── category dialog ───────────── */
  function catDialog() {
    var t = trip(), cats = Core.tripCats(data, t.id);
    openMenu('<h2>Categories – ' + esc(t.name) + '</h2>' + cats.map(function (c, i) {
      return '<div class="cat-edit"><label class="sr" for="cn-' + esc(c.id) + '">Name</label><input id="cn-' + esc(c.id) + '" type="text" data-change="cat-name" data-id="' + esc(c.id) + '" value="' + esc(c.name) + '">' +
        '<button type="button" class="btn icon" data-action="cat-up" data-id="' + esc(c.id) + '" aria-label="Move ' + esc(c.name) + ' up"' + (i ? '' : ' disabled') + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 15l6-6 6 6"/></svg></button>' +
        '<button type="button" class="btn icon" data-action="cat-down" data-id="' + esc(c.id) + '" aria-label="Move ' + esc(c.name) + ' down"' + (i < cats.length - 1 ? '' : ' disabled') + '><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button>' +
        '<button type="button" class="btn icon danger-text" data-action="cat-del" data-id="' + esc(c.id) + '" aria-label="Delete ' + esc(c.name) + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div>';
    }).join('') +
      '<div class="cat-edit" style="margin-top:12px"><label class="sr" for="cat-new">New category</label><input id="cat-new" type="text" placeholder="New category name" data-enter="cat-add"><button type="button" class="btn" data-action="cat-add">Add</button></div>' +
      '<div class="dialog-actions"><span class="spacer"></span><button type="button" class="btn primary" data-action="close-dialog">Done</button></div>');
  }
  function addCat() {
    var t = trip(), inp = $('cat-new'), name = inp.value.trim();
    if (!name) { inp.focus(); return; }
    if (Core.tripCats(data, t.id).some(function (c) { return c.name.toLowerCase() === name.toLowerCase(); })) { toast('“' + name + '” is already there'); return; }
    var o = Core.tripCats(data, t.id).reduce(function (m, c) { return Math.max(m, c.o || 0); }, -1) + 1;
    data.cats.push({ id: Core.newId(), trip: t.id, name: name, o: o, t: now() });
    commit(false); pendingRender = true; catDialog(); $('cat-new').focus();
  }
  function moveCat(id, dir) {
    var live = Core.tripCats(data, trip().id), i = live.findIndex(function (c) { return c.id === id; }), j = i + dir;
    if (i < 0 || j < 0 || j >= live.length) return;
    var tmp = live[i]; live[i] = live[j]; live[j] = tmp;
    var n = now(); live.forEach(function (c, k) { if (c.o !== k) { c.o = k; c.t = n; } });
    commit(false); pendingRender = true; catDialog();
    var b = document.querySelector('[data-action="cat-' + (dir < 0 ? 'up' : 'down') + '"][data-id="' + id + '"]'); if (b && !b.disabled) b.focus();
  }
  function delCat(id) {
    var t = trip(), c = Core.byId(data.cats, id); if (!c) return;
    var used = Core.tripExp(data, t.id).filter(function (e) { return e.cat === id; }).length;
    var lines = Core.tripLines(data, t.id).filter(function (l) { return l.cat === id; });
    if (!confirm('Delete the category “' + c.name + '”?' + (lines.length ? '\n\nIts ' + lines.length + ' budget line(s) are deleted too.' : '') + (used ? '\n\n' + used + ' expense(s) stay and show as “Uncategorised” until you change them.' : ''))) return;
    var n = now(); c.del = 1; c.t = n; lines.forEach(function (l) { l.del = 1; l.t = n; });
    commit(false); pendingRender = true; catDialog();
  }

  /* ───────────── expense dialog ───────────── */
  function fillPeople(t) {
    var names = (t.people || []).slice();
    Core.tripExp(data, t.id).forEach(function (e) { if (e.by && names.indexOf(e.by) < 0) names.push(e.by); });
    $('people-list').innerHTML = names.map(function (n) { return '<option value="' + esc(n) + '">'; }).join('');
  }
  /* ───────────── "spent for whom" ───────────── */
  function knownNames(t) {
    var names = (t.people || []).map(function (p) { return String(p).trim(); }).filter(Boolean);
    function add(n) { n = String(n || '').trim(); if (n && names.indexOf(n) < 0) names.push(n); }
    Core.tripExp(data, t.id).forEach(function (e) { add(e.by); Core.expFor(e).forEach(add); });
    Core.tripRec(data, t.id).forEach(function (r) { add(r.by); Core.expFor(r).forEach(add); });
    return names;
  }
  function forLabel(e, t) {
    var f = Core.expFor(e); if (!f.length) return '';
    var k = Core.forKind(e, t);
    return k === 'self' ? 'For ' + f[0] + ' only (not split)' : 'For ' + f.join(', ');
  }
  function forTag(e, t) {
    var k = Core.forKind(e, t);
    if (k === 'shared') return '';
    return ' <span class="tag for-tag">' + (k === 'self' ? 'Personal' : k === 'other' ? 'For ' + esc(Core.expFor(e).join(', ')) : 'For ' + Core.expFor(e).length + ' people') + '</span>';
  }
  /* Renders the "Spent for" picker into box. prefix keeps two pickers apart (exp / rf). */
  function forPicker(box, prefix, t, sel, payer) {
    sel = Core.cleanNames(sel);
    var names = knownNames(t), mode = !sel.length ? 'shared' : (sel.length === 1 && sel[0] === payer ? 'self' : 'some');
    sel.forEach(function (n) { if (names.indexOf(n) < 0) names.push(n); });
    box.innerHTML = '<span id="' + prefix + '-for-l" class="lbl">Spent for</span>' +
      '<div class="seg" role="radiogroup" aria-labelledby="' + prefix + '-for-l">' +
      [['shared', 'Everyone (split)'], ['self', 'Only the payer'], ['some', 'Specific people']].map(function (o) {
        return '<label><input type="radio" name="' + prefix + '-for-mode" data-for="' + prefix + '" value="' + o[0] + '"' + (o[0] === mode ? ' checked' : '') + '><span>' + o[1] + '</span></label>';
      }).join('') + '</div>' +
      '<fieldset id="' + prefix + '-for-people" class="people-pick"' + (mode === 'some' ? '' : ' hidden') + '><legend class="sr">Spent for these people</legend>' +
      names.map(function (n) {
        return '<label class="check"><input type="checkbox" name="' + prefix + '-for-who" data-for="' + prefix + '" value="' + esc(n) + '"' + (mode === 'some' && sel.indexOf(n) >= 0 ? ' checked' : '') + '><span>' + esc(n) + '</span></label>';
      }).join('') +
      '<label class="field for-other"><span>Someone else (names, comma separated)</span><input id="' + prefix + '-for-other" data-for="' + prefix + '" type="text" autocomplete="off" placeholder="Optional"></label></fieldset>' +
      '<small id="' + prefix + '-for-hint" class="hint" aria-live="polite"></small>';
  }
  function forPayer(prefix, t) { return ($(prefix + '-by').value.trim()) || (t.people || []).filter(Boolean)[0] || 'Me'; }
  function readFor(prefix, t) {
    var mode = (document.querySelector('input[name=' + prefix + '-for-mode]:checked') || {}).value || 'shared';
    if (mode === 'shared') return [];
    if (mode === 'self') return [forPayer(prefix, t)];
    var picked = Array.prototype.map.call(document.querySelectorAll('input[name=' + prefix + '-for-who]:checked'), function (x) { return x.value; });
    return Core.cleanNames(picked.concat(Core.cleanNames(($(prefix + '-for-other') || {}).value || '')));
  }
  function forHint(prefix) {
    var t = trip(), h = $(prefix + '-for-hint'); if (!t || !h) return;
    var mode = (document.querySelector('input[name=' + prefix + '-for-mode]:checked') || {}).value || 'shared';
    $(prefix + '-for-people').hidden = mode !== 'some';
    var payer = forPayer(prefix, t), f = readFor(prefix, t), msg;
    if (mode === 'shared') msg = 'Shared: split between everyone using the trip’s split.';
    else if (!f.length) msg = 'Tick at least one person.';
    else if (f.length === 1 && f[0] === payer) msg = 'Only for ' + payer + ': not split, nobody owes anything for it.';
    else if (f.indexOf(payer) < 0) msg = (f.length === 1 ? f[0] + ' owes ' : f.join(', ') + ' together owe ') + payer + ' the full amount' + (f.length > 1 ? ' (equal parts).' : '.');
    else msg = 'Split equally between ' + f.join(', ') + ' only; the rest of the group pays nothing for it.';
    h.textContent = msg;
  }
  function openExp(id, preset) {
    var t = trip(); if (!t) { toast('Create a trip first'); location.hash = '#trips'; return; }
    var e = id ? Core.byId(data.exp, id) : null, last = (ui.last || {})[t.id] || {};
    editingId = e ? e.id : null;
    var cats = Core.tripCats(data, t.id);
    var catSel = e ? e.cat : (ui.expCat && ui.expCat !== '-' ? ui.expCat : last.cat);
    var opts = cats.map(function (c) { return '<option value="' + esc(c.id) + '">' + esc(c.name) + '</option>'; });
    if (e && !cats.some(function (c) { return c.id === e.cat; })) opts.unshift('<option value="' + esc(e.cat) + '">Uncategorised</option>');
    $('exp-cat').innerHTML = opts.join('');
    if (catSel && cats.concat(e ? [{ id: e.cat }] : []).some(function (c) { return c.id === catSel; })) $('exp-cat').value = catSel;
    $('exp-cur').innerHTML = curOptions(t, e ? e.cur || t.cur : last.cur && (last.cur === t.cur || last.cur === t.tcur) ? last.cur : (t.status === 'ongoing' && t.tcur ? t.tcur : t.cur));
    $('exp-cur-wrap').hidden = !t.tcur && !(e && e.cur && e.cur !== t.cur);
    $('exp-amount').value = e ? e.a : (preset && preset.a) || '';
    $('exp-rate').value = e && e.cur !== t.cur ? e.rate : (t.rate || '');
    // Date: the one used last if it was within the last half hour (back-filling), otherwise today.
    $('exp-date').value = e ? e.d : (last.d && now() - (last.at || 0) < 30 * 60000 ? last.d : today());
    $('exp-by').value = e ? e.by || '' : last.by || (t.people || [])[0] || '';
    $('exp-mode').value = e ? e.mode || '' : last.mode || '';
    $('exp-note').value = e ? e.note || '' : '';
    $('exp-pre').checked = e ? !!e.pre : false;
    forPicker($('exp-for'), 'exp', t, e ? Core.expFor(e) : (preset && preset['for']) || [], e ? Core.expPayer(e, t) : forPayer('exp', t));
    forHint('exp');
    $('exp-title').textContent = e ? 'Edit expense' : 'Add expense';
    $('exp-delete').hidden = !e; $('exp-save-more').hidden = !!e;
    $('exp-error').hidden = true; $('exp-amount').classList.remove('bad');
    fillPeople(t); expHints();
    if (!$('exp-dialog').open) $('exp-dialog').showModal();
    if (!e) $('exp-amount').focus();
  }
  function expHints() {
    var t = trip(); if (!t) return;
    var code = $('exp-cur').value || t.cur, a = Core.parseAmount($('exp-amount').value), foreign = code !== t.cur;
    $('exp-rate-wrap').hidden = !foreign;
    $('exp-rate-label').textContent = 'Rate: 1 ' + code + ' = ? ' + t.cur;
    var r = Core.parseAmount($('exp-rate').value);
    $('exp-amount-hint').textContent = a != null && /[+\-*/x×(]/.test($('exp-amount').value.replace(/^\s*-/, '')) ? '= ' + money(a, code) : '';
    $('exp-rate-hint').textContent = foreign && a != null && r > 0 ? '≈ ' + money(a * r, t.cur) : '';
  }
  function saveExp(another) {
    var t = trip(), err = function (m, el) { $('exp-error').textContent = m; $('exp-error').hidden = false; if (el) { el.classList.add('bad'); el.focus(); } };
    var a = Core.parseAmount($('exp-amount').value), cat = $('exp-cat').value, d = $('exp-date').value, code = $('exp-cur').value || t.cur;
    var rate = code === t.cur ? 1 : Core.parseAmount($('exp-rate').value);
    if (a == null || a === 0) return err('Enter an amount, for example 450 or 450+120.', $('exp-amount'));
    if (!cat) return err('Pick a category.');
    if (!Core.isIso(d)) return err('Pick a date.', $('exp-date'));
    if (!(rate > 0)) return err('Enter the rate for ' + code + '.', $('exp-rate'));
    var forWho = readFor('exp', t), forMode = (document.querySelector('input[name=exp-for-mode]:checked') || {}).value;
    if (forMode === 'some' && !forWho.length) return err('Tick who this was spent for, or choose “Everyone”.');
    var rec = editingId ? Core.byId(data.exp, editingId) : { id: Core.newId(), trip: t.id };
    if (forWho.length) rec['for'] = forWho; else delete rec['for'];
    Object.assign(rec, { d: d, cat: cat, a: a, cur: code, rate: rate, by: $('exp-by').value.trim(), mode: $('exp-mode').value.trim(),
      note: $('exp-note').value.trim(), pre: $('exp-pre').checked ? 1 : 0, t: now() });
    if (!editingId) data.exp.push(rec);
    ui.last = ui.last || {};
    ui.last[t.id] = { cat: cat, d: d, at: now(), cur: code, by: rec.by, mode: rec.mode };
    saveUi();
    commit(!another);
    toast((editingId ? 'Saved ' : 'Added ') + money(a, code));
    if (another) { pendingRender = true; openExp(null); }
    else $('exp-dialog').close();
  }
  function deleteExp() {
    var e = Core.byId(data.exp, editingId); if (!e) return;
    if (!confirm('Delete this expense?')) return;
    e.del = 1; touch(e);
    $('exp-dialog').close(); commit(); toast('Expense deleted');
  }

  /* ───────────── standard (recurring) expenses ───────────── */
  function recForm(r) {
    var t = trip(), cats = Core.tripCats(data, t.id);
    r = r || { a: '', cur: t.tcur || t.cur, cat: cats[0] && cats[0].id, by: (t.people || [])[0] || '', mode: '', note: '' };
    openMenu('<form id="rec-form" novalidate><h2>' + (r.id ? 'Edit standard expense' : 'New standard expense') + '</h2>' +
      '<div class="row2"><label class="field grow"><span>Amount per day</span><input id="rf-a" type="text" inputmode="decimal" value="' + esc(r.a) + '"></label>' +
      '<label class="field"><span>Currency</span><select id="rf-cur">' + curOptions(t, r.cur) + '</select></label></div>' +
      '<label class="field"><span>Category</span><select id="rf-cat">' + cats.map(function (c) { return '<option value="' + esc(c.id) + '"' + (c.id === r.cat ? ' selected' : '') + '>' + esc(c.name) + '</option>'; }).join('') + '</select></label>' +
      '<div class="row2"><label class="field grow"><span>Paid by</span><input id="rf-by" type="text" list="people-list" value="' + esc(r.by) + '"></label>' +
      '<label class="field grow"><span>Payment mode</span><input id="rf-mode" type="text" list="mode-list" value="' + esc(r.mode) + '"></label></div>' +
      '<div id="rf-for" class="field for-box"></div>' +
      '<label class="field"><span>Note</span><input id="rf-note" type="text" value="' + esc(r.note) + '" placeholder="e.g. Metro pass"></label>' +
      '<p id="rf-error" class="error" role="alert" hidden></p>' +
      '<div class="dialog-actions">' + (r.id ? '<button type="button" class="btn danger-text" data-action="rec-del" data-id="' + esc(r.id) + '">Delete</button>' : '') +
      '<span class="spacer"></span><button type="button" class="btn" data-action="close-dialog">Cancel</button><button type="submit" class="btn primary" data-id="' + esc(r.id || '') + '">Save</button></div></form>');
    fillPeople(t);
    forPicker($('rf-for'), 'rf', t, Core.expFor(r), r.by || forPayer('rf', t)); forHint('rf');
  }
  function saveRec(id) {
    var t = trip(), a = Core.parseAmount($('rf-a').value);
    if (a == null || a === 0) { $('rf-error').textContent = 'Enter an amount.'; $('rf-error').hidden = false; return; }
    var forWho = readFor('rf', t), forMode = (document.querySelector('input[name=rf-for-mode]:checked') || {}).value;
    if (forMode === 'some' && !forWho.length) { $('rf-error').textContent = 'Tick who this is for, or choose “Everyone”.'; $('rf-error').hidden = false; return; }
    var r = id ? Core.byId(data.rec, id) : { id: Core.newId(), trip: t.id };
    if (forWho.length) r['for'] = forWho; else delete r['for'];
    Object.assign(r, { a: a, cur: $('rf-cur').value, cat: $('rf-cat').value, by: $('rf-by').value.trim(), mode: $('rf-mode').value.trim(), note: $('rf-note').value.trim(), t: now() });
    if (!id) data.rec.push(r);
    ui.recOpen = true; saveUi();
    closeMenu(); commit(); toast('Standard expense saved');
  }
  function applyDialog(d) {
    var t = trip(); d = d || (today() >= (t.start || '') && today() <= (t.end || '9') ? today() : t.start || today());
    var props = Core.recForDate(data, t.id, d), add = props.filter(function (p) { return p.status === 'add'; }).length;
    var catName = {}; data.cats.forEach(function (c) { catName[c.id] = c.name; });
    openMenu('<h2>Apply standard expenses</h2><label class="field"><span>Date</span><input type="date" id="ap-date" data-change="ap-date" value="' + esc(d) + '"></label>' +
      '<ul class="preview-list">' + props.map(function (p) {
        return '<li>' + esc(catName[p.item.cat] || 'Uncategorised') + ' – ' + money(p.item.a, p.item.cur || t.cur) + (p.item.note ? ' (' + esc(p.item.note) + ')' : '') + (p.status === 'exists' ? ' <span class="tag">Already added</span>' : '') + '</li>';
      }).join('') + '</ul>' +
      '<div class="dialog-actions"><span class="spacer"></span><button type="button" class="btn" data-action="close-dialog">Cancel</button>' +
      '<button type="button" class="btn primary" data-action="ap-confirm" data-d="' + esc(d) + '"' + (add ? '' : ' disabled') + '>' + (add ? 'Add ' + add : 'Nothing to add') + '</button></div>');
  }

  /* ───────────── downloads, JSON backup ───────────── */
  function download(name, blob) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }
  function safeName(s) { return String(s).replace(/[^A-Za-z0-9 ._-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 40) || 'trip'; }
  function restoreJson(file) {
    var r = new FileReader();
    r.onload = function () {
      var d; try { d = JSON.parse(r.result); } catch (e) { toast('That file is not valid JSON'); return; }
      if (!Core.isTripData(d)) { toast('That file is not a Trip Budget backup'); return; }
      var m = Core.merge(data, d);
      data = m.data; commit(); toast(m.remoteWins ? 'Backup restored – ' + m.remoteWins + ' item(s) added or updated' : 'Nothing new in that backup');
    };
    r.readAsText(file);
  }

  /* ───────────── Excel (SheetJS, loaded only when needed) ───────────── */
  var XLSX_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
  function loadXlsx() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (loadXlsx._p) return loadXlsx._p;
    loadXlsx._p = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = XLSX_URL; s.async = true; s.crossOrigin = 'anonymous';
      s.onload = function () { window.XLSX ? resolve(window.XLSX) : reject(new Error('load')); };
      s.onerror = function () { loadXlsx._p = null; reject(new Error('load')); };
      document.head.appendChild(s);
    });
    return loadXlsx._p;
  }
  function withXlsx(fn) {
    loadXlsx().then(fn).catch(function (e) {
      if (e && e.message === 'load') toast('Excel support needs an internet connection the first time. Try again when online.');
      else { console.error(e); toast('Something went wrong with the Excel file'); }
    });
  }
  function expSheet(X, rows) {
    var ws = X.utils.aoa_to_sheet(rows);
    for (var i = 1; i < rows.length; i++) {
      if (Core.isIso(rows[i][0])) ws[X.utils.encode_cell({ r: i, c: 0 })] = { t: 'n', v: Core.isoToSerial(rows[i][0]), z: 'dd-mmm-yyyy' };
    }
    ws['!cols'] = [14, 22, 12, 10, 9, 14, 16, 12, 30, 9, 20, 8].map(function (w) { return { wch: w }; });
    return ws;
  }
  function helpSheets(X, wb, t) {
    var cats = t ? Core.tripCats(data, t.id).map(function (c) { return [c.name]; }) : Core.DEFAULT_CATS.map(function (n) { return [n]; });
    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet([['Category']].concat(cats)), 'Categories');
    var help = [['How to use this file'], [''],
      ['1. One row per expense on the Expenses sheet. Keep the header row.'],
      ['2. Date: an Excel date, or text like 07/02/2026 or 7 Feb 2026 (day first).'],
      ['3. Category: a name from the Categories sheet. New names can be added during import.'],
      ['4. Amount: a number in the currency of the Currency column. Sums like 450+120 work.'],
      ['5. Currency: 3-letter code. Empty means the trip\'s home currency' + (t ? ' (' + t.cur + ')' : '') + '.'],
      ['6. Rate: how much 1 unit of that currency is in home currency. Empty uses the trip rate.'],
      ['7. Paid by, Mode, Note: optional. Prepaid: yes for things booked in advance.'],
      ['   For: who it was spent for. Empty = shared by everyone. Your own name (same as Paid by) = only yours, not split. Other names, comma separated = only they pay, they owe the payer.'],
      ['8. ID: leave empty for new rows. Exported rows have one – keep it so your edits update that expense.'],
      ['9. Delete: yes removes the expense with that ID.'], [''],
      ['Then in the app: Settings → Import from Excel. You see a summary before anything is saved.']];
    X.utils.book_append_sheet(wb, X.utils.aoa_to_sheet(help), 'How to use');
  }
  function writeBook(X, wb, name) {
    var out = X.write(wb, { bookType: 'xlsx', type: 'array' });
    download(name, new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  }
  function readExcel(file) {
    var t = trip();
    withXlsx(function (X) {
      var r = new FileReader();
      r.onload = function () {
        var wb;
        try { wb = X.read(new Uint8Array(r.result), { type: 'array' }); } catch (e) { toast('That file could not be opened. Use an .xlsx or .csv file.'); return; }
        var names = wb.SheetNames.slice().sort(function (a, b) { return (b.toLowerCase() === 'expenses') - (a.toLowerCase() === 'expenses'); }), plan = null;
        for (var i = 0; i < names.length; i++) {
          plan = Core.planImport(data, t.id, X.utils.sheet_to_json(wb.Sheets[names[i]], { header: 1, raw: true, defval: '' }));
          if (!plan.error) break;
        }
        if (!plan || plan.error) { toast((plan && plan.error) || 'No expenses found'); return; }
        plan.fileName = file.name; plan.tripId = t.id; pendingImport = plan;
        showImportPreview();
      };
      r.readAsArrayBuffer(file);
    });
  }
  function showImportPreview() {
    var p = pendingImport, c = p.counts, miss = Object.keys(p.missing).map(function (k) { return p.missing[k]; });
    var li = function (n, text) { return n ? '<li><b class="num">' + n + '</b> ' + text + '</li>' : ''; };
    var changes = c.add + c.upd + c.del;
    openMenu('<h2>Import “' + esc(p.fileName) + '”</h2><p class="small muted">Into the trip “' + esc(trip().name) + '”. Nothing is saved until you confirm.</p><ul class="preview-list">' +
      li(c.add, 'new expenses') + li(c.upd, 'expenses updated') + li(c.del, 'expenses deleted') + li(c.same, 'rows already up to date (skipped)') +
      li(c.empty, 'empty rows ignored') + li(c.bad, 'rows with problems (skipped)') + '</ul>' +
      (miss.length ? '<p>New categories in the file: ' + miss.map(esc).join(', ') + '</p><label class="check"><input type="checkbox" id="imp-add" checked><span>Add these categories to the trip</span></label>' : '') +
      (p.errors.length ? '<details><summary>Problems</summary><ul class="errors">' + p.errors.slice(0, 60).map(function (e) { return '<li>' + esc(e) + '</li>'; }).join('') + '</ul></details>' : '') +
      '<div class="dialog-actions"><span class="spacer"></span><button type="button" class="btn" data-action="close-dialog">Cancel</button>' +
      '<button type="button" class="btn primary" data-action="confirm-import"' + (changes ? '' : ' disabled') + '>' + (changes ? 'Import ' + changes + ' change' + (changes === 1 ? '' : 's') : 'Nothing to import') + '</button></div>');
  }
  function confirmImport() {
    var p = pendingImport; if (!p) return;
    var res = Core.applyImport(data, p.tripId, p, $('imp-add') ? $('imp-add').checked : false, now());
    pendingImport = null; closeMenu(); commit();
    toast('Imported ' + res.done + ' change' + (res.done === 1 ? '' : 's') + (res.skipped ? ' – ' + res.skipped + ' skipped (unknown category)' : ''));
  }

  /* ───────────── Google Drive sync ─────────────
     Same approach as the reference app: Google's redirect sign-in (no pop-ups, so it also works
     from the iPhone/iPad Home Screen), one JSON file, item-by-item merge on every sync. */
  function placeholder(v) { return /PASTE_YOUR/.test(String(v || '')); }
  function driveTarget() {
    var link = String(CFG.GOOGLE_DRIVE_LINK || '').trim(), m;
    if (!link) return { root: true };
    if ((m = link.match(/\/folders\/([A-Za-z0-9_-]{10,})/))) return { folder: m[1] };
    if ((m = link.match(/\/file\/d\/([A-Za-z0-9_-]{10,})/))) return { file: m[1] };
    if ((m = link.match(/[?&]id=([A-Za-z0-9_-]{10,})/))) return { folder: m[1] };
    if (/^[A-Za-z0-9_-]{20,}$/.test(link)) return { folder: link };
    return null;
  }
  function driveReady() { return !!(CFG.GOOGLE_CLIENT_ID && !placeholder(CFG.GOOGLE_CLIENT_ID) && !placeholder(CFG.GOOGLE_DRIVE_LINK) && driveTarget()); }
  function fileName() { return CFG.DATA_FILE_NAME || 'trip-budget-data.json'; }
  function redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function getToken() { var t = readJSON(K.token, null); return t && t.exp > Date.now() + 30000 ? t.access_token : null; }
  function signIn(silent) {
    var state = Core.newId() + Core.newId();
    // Remember where we were; the app comes back to this screen and trip after Google sends us back.
    writeJSON(K.auth, { state: state, hash: location.hash || '#' + route, silent: !!silent, at: Date.now() });
    saveUi();
    var p = new URLSearchParams({
      client_id: CFG.GOOGLE_CLIENT_ID, redirect_uri: redirectUri(), response_type: 'token',
      scope: CFG.GOOGLE_SCOPE || 'https://www.googleapis.com/auth/drive', include_granted_scopes: 'true', state: state
    });
    if (silent) p.set('prompt', 'none');
    if (meta.email) p.set('login_hint', meta.email);
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p.toString());
  }
  /* Runs once at start-up: picks the access token out of the address Google sent us back to. */
  function handleAuthReturn() {
    var h = location.hash.replace(/^#/, '');
    if (!/(^|&)(access_token|error)=/.test(h)) return null;
    var p = new URLSearchParams(h), pending = readJSON(K.auth, null);
    localStorage.removeItem(K.auth);
    history.replaceState(null, '', location.pathname + location.search + ((pending && pending.hash) || '#dash'));
    if (!pending || p.get('state') !== pending.state) return { error: 'Sign-in could not be verified. Try connecting again.' };
    if (p.get('error')) return pending.silent ? { quiet: true } : { error: 'Google sign-in was cancelled or refused (' + p.get('error') + ').' };
    writeJSON(K.token, { access_token: p.get('access_token'), exp: Date.now() + (+p.get('expires_in') || 3600) * 1000 });
    meta.connected = true; saveMeta();
    return { ok: true };
  }
  function maybeSilentSignIn() {
    if (!driveReady() || !meta.connected || getToken() || !navigator.onLine || busyEditing()) return false;
    var last = +sessionStorage.getItem('trip.silentAt') || 0;
    if (Date.now() - last < 5 * 60000) return false;
    sessionStorage.setItem('trip.silentAt', String(Date.now()));
    signIn(true);
    return true;
  }
  function api(url, opts) {
    var tok = getToken();
    if (!tok) return Promise.reject(Object.assign(new Error('Sign in to Google again'), { status: 401 }));
    opts = opts || {};
    opts.headers = Object.assign({ Authorization: 'Bearer ' + tok }, opts.headers || {});
    return fetch(url, opts).then(function (res) {
      if (res.ok) return res;
      return res.text().then(function (body) {
        var msg = 'Google Drive answered ' + res.status;
        try { msg = JSON.parse(body).error.message || msg; } catch (e) { /* keep default */ }
        throw Object.assign(new Error(msg), { status: res.status });
      });
    });
  }
  var DRIVE = 'https://www.googleapis.com/drive/v3/files', UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
  var FIELDS = 'id,name,md5Checksum,modifiedTime';
  function driveFind(target) {
    var q = "name = '" + fileName().replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "' and trashed = false" + (target.folder ? " and '" + target.folder + "' in parents" : '');
    return api(DRIVE + '?q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('files(' + FIELDS + ')') + '&orderBy=modifiedTime%20desc&supportsAllDrives=true&includeItemsFromAllDrives=true')
      .then(function (r) { return r.json(); }).then(function (j) { return (j.files || [])[0] || null; });
  }
  function driveInfo(id) { return api(DRIVE + '/' + id + '?fields=' + FIELDS + '&supportsAllDrives=true').then(function (r) { return r.json(); }); }
  function driveRead(id) { return api(DRIVE + '/' + id + '?alt=media&supportsAllDrives=true').then(function (r) { return r.text(); }); }
  function driveCreate(target, text) {
    var boundary = 'trip' + Core.newId(), metaBody = { name: fileName(), mimeType: 'application/json' };
    if (target.folder) metaBody.parents = [target.folder];
    var body = '--' + boundary + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metaBody) +
      '\r\n--' + boundary + '\r\nContent-Type: application/json\r\n\r\n' + text + '\r\n--' + boundary + '--';
    return api(UPLOAD + '?uploadType=multipart&supportsAllDrives=true&fields=' + FIELDS, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + boundary }, body: body })
      .then(function (r) { return r.json(); });
  }
  function driveWrite(id, text) {
    return api(UPLOAD + '/' + id + '?uploadType=media&supportsAllDrives=true&fields=' + FIELDS, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: text })
      .then(function (r) { return r.json(); });
  }

  var syncing = false, syncAgain = false, syncTimer = null, syncState = 'local', syncMsg = '';
  function setSync(state, msg) {
    syncState = state; syncMsg = msg || '';
    var chip = $('sync-chip'), text = {
      local: 'Saved on this device', offline: 'Offline', signin: 'Sign-in needed', syncing: 'Syncing…', ok: 'Synced', error: 'Sync problem'
    }[state];
    chip.dataset.state = state;
    chip.title = msg || text;
    chip.setAttribute('aria-label', 'Sync status: ' + text + (state === 'signin' ? '. Tap to sign in' : ''));
    $('sync-text').textContent = text;
    if (route === 'settings' && !busyEditing()) render();
  }
  function scheduleSync(ms) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(function () { sync(); }, ms == null ? 0 : ms);
  }
  function sync() {
    if (!driveReady()) { setSync('local'); return Promise.resolve(); }
    if (!navigator.onLine) { setSync('offline'); return Promise.resolve(); }
    if (!meta.connected || !getToken()) { setSync('signin'); return Promise.resolve(); }
    if (syncing) { syncAgain = true; return Promise.resolve(); }
    syncing = true; setSync('syncing');
    var target = driveTarget(), seq = changeSeq;
    var findFile = meta.fileId ? Promise.resolve(meta.fileId)
      : target.file ? Promise.resolve(target.file)
        : driveFind(target).then(function (f) { return f ? f.id : null; });
    return findFile.then(function (id) {
      if (!id) return driveCreate(target, JSON.stringify(data)).then(function (f) { meta.fileId = f.id; meta.sig = f.md5Checksum || f.modifiedTime; });
      meta.fileId = id;
      return driveInfo(id).then(function (info) {
        var sig = info.md5Checksum || info.modifiedTime;
        if (sig === meta.sig) return meta.dirty;                         // nothing new in Drive
        return driveRead(id).then(function (text) {
          var remote = null;
          if (text.trim()) {
            try { remote = JSON.parse(text); } catch (e) { throw new Error('The Drive file is not valid JSON'); }
            if (!Core.isTripData(remote)) throw new Error('The Drive file “' + fileName() + '” is not a Trip Budget file');
          }
          var m = Core.merge(data, remote);
          if (m.remoteWins) { data = m.data; saveData(); requestRender(); }
          meta.sig = sig;
          return m.localWins > 0 || !remote;
        });
      }).then(function (push) {
        if (!push) return;
        return driveWrite(id, JSON.stringify(data)).then(function (f) { meta.sig = f.md5Checksum || f.modifiedTime; });
      });
    }).then(function () {
      if (changeSeq === seq) meta.dirty = false; else syncAgain = true;
      meta.lastSync = Date.now();
      if (!meta.email) {
        api('https://www.googleapis.com/drive/v3/about?fields=user(emailAddress)').then(function (r) { return r.json(); })
          .then(function (j) { meta.email = (j.user && j.user.emailAddress) || ''; saveMeta(); }).catch(function () { });
      }
      setSync('ok');
    }).catch(function (e) {
      if (e.status === 401) { localStorage.removeItem(K.token); setSync('signin'); }
      else if (e.status === 404) { meta.fileId = null; meta.sig = null; setSync('error', 'The Drive file or folder was not found. Check the link in config.js and that this Google account can open it.'); }
      else if (!navigator.onLine || e instanceof TypeError) setSync('offline');
      else setSync('error', e.message);
    }).then(function () {
      syncing = false; saveMeta();
      if (syncAgain) { syncAgain = false; scheduleSync(1500); }
      else if (syncState === 'ok') ensureTripFolders();
    });
  }
  /* ───────────── trip folders and documents in Drive ─────────────
     Each trip can have its own folder inside the app's Drive folder (or My Drive). The folder is tagged
     with appProperties.tripBudgetTrip = trip id, so a second device finds it instead of making another. */
  var FOLDER_MIME = 'application/vnd.google-apps.folder', DOC_FIELDS = 'id,name,mimeType,size,modifiedTime,webViewLink';
  var docs = {}, folderBusy = false;                         // docs: tripId → { files, at, loading, error }
  function folderUrl(id) { return 'https://drive.google.com/drive/folders/' + id; }
  function driveCanUse() { return driveReady() && meta.connected && !!getToken() && navigator.onLine; }
  function qv(v) { return String(v).replace(/\\/g, '\\\\').replace(/'/g, "\\'"); }
  function jsonApi(url, method, body) {
    return api(url, { method: method, headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(body) }).then(function (r) { return r.json(); });
  }
  function parentFolder() {
    var tg = driveTarget();
    if (tg.folder) return Promise.resolve(tg.folder);
    if (tg.file) {                                            // config points at the data file: use the folder it sits in
      if (meta.parentId) return Promise.resolve(meta.parentId);
      return api(DRIVE + '/' + tg.file + '?fields=parents&supportsAllDrives=true').then(function (r) { return r.json(); })
        .then(function (j) { meta.parentId = (j.parents || [])[0] || null; saveMeta(); return meta.parentId; });
    }
    return Promise.resolve(null);                             // drive.file mode: My Drive
  }
  function findTripFolder(t) {
    var q = "mimeType = '" + FOLDER_MIME + "' and trashed = false and appProperties has { key='tripBudgetTrip' and value='" + qv(t.id) + "' }";
    return api(DRIVE + '?q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('files(id,name)') + '&supportsAllDrives=true&includeItemsFromAllDrives=true')
      .then(function (r) { return r.json(); }).then(function (j) { return (j.files || [])[0] || null; });
  }
  function createTripFolder(t, parent) {
    var body = { name: Core.tripFolderName(t), mimeType: FOLDER_MIME, appProperties: { tripBudgetTrip: t.id } };
    if (parent) body.parents = [parent];
    return jsonApi(DRIVE + '?fields=id,name&supportsAllDrives=true', 'POST', body);
  }
  /* Makes missing trip folders and renames folders whose trip was renamed. Runs after each good sync. */
  function ensureTripFolders() {
    if (folderBusy || !driveCanUse()) return Promise.resolve(0);
    var need = Core.tripsNeedingFolder(data), ren = Core.tripsToRename(data).map(function (t) { return t.id; }), changed = 0;
    if (!need.length && !ren.length) return Promise.resolve(0);
    folderBusy = true;
    var chain = Promise.resolve();
    if (need.length) chain = parentFolder().then(function (parent) {
      return need.reduce(function (p, t) {
        return p.then(function () {
          return findTripFolder(t).then(function (f) { return f || createTripFolder(t, parent); }).then(function (f) {
            var cur = Core.getTrip(data, t.id); if (!cur) return;
            cur.folder = { id: f.id, name: f.name }; delete cur.wantFolder; touch(cur); changed++;
            if (f.name !== Core.tripFolderName(cur) && ren.indexOf(cur.id) < 0) ren.push(cur.id);
          });
        });
      }, Promise.resolve());
    });
    return chain.then(function () {
      return ren.reduce(function (p, id) {
        return p.then(function () {
          var t = Core.getTrip(data, id); if (!t || !t.folder) return;
          var name = Core.tripFolderName(t);
          return jsonApi(DRIVE + '/' + t.folder.id + '?fields=id,name&supportsAllDrives=true', 'PATCH', { name: name }).then(function () {
            var cur = Core.getTrip(data, id); if (!cur || !cur.folder) return;
            cur.folder = { id: cur.folder.id, name: name }; touch(cur); changed++;
          }).catch(function (e) { if (e.status !== 404) throw e; });
        });
      }, Promise.resolve());
    }).catch(function (e) {
      if (e.status === 401) { localStorage.removeItem(K.token); setSync('signin'); }
      else toast('Could not set up the trip folder in Drive: ' + e.message);
    }).then(function () {
      folderBusy = false;
      if (changed) { commit(false); requestRender(); }
      return changed;
    });
  }
  function loadDocs(t, force) {
    if (!t || !t.folder || !t.folder.id || !driveCanUse()) return;
    var d = docs[t.id];
    if (d && (d.loading || (!force && Date.now() - d.at < 60000))) return;
    docs[t.id] = { files: (d && d.files) || [], at: (d && d.at) || 0, loading: true, error: '' };
    var q = "'" + qv(t.folder.id) + "' in parents and trashed = false";
    api(DRIVE + '?q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('files(' + DOC_FIELDS + ')') + '&orderBy=name&pageSize=200&supportsAllDrives=true&includeItemsFromAllDrives=true')
      .then(function (r) { return r.json(); })
      .then(function (j) { docs[t.id] = { files: j.files || [], at: Date.now(), loading: false, error: '' }; })
      .catch(function (e) { docs[t.id] = { files: [], at: Date.now(), loading: false, error: e.status === 404 ? 'gone' : e.message }; })
      .then(function () { if (route === 'chk') requestRender(); });
  }
  function uploadOne(folderId, file) {
    var metaBody = { name: file.name, parents: [folderId] }, type = file.type || 'application/octet-stream';
    if (file.size <= 4.5 * 1024 * 1024) {                    // small files: one request
      var b = 'trip' + Core.newId();
      var body = new Blob(['--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(metaBody) +
        '\r\n--' + b + '\r\nContent-Type: ' + type + '\r\n\r\n', file, '\r\n--' + b + '--']);
      return api(UPLOAD + '?uploadType=multipart&supportsAllDrives=true&fields=' + DOC_FIELDS, { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=' + b }, body: body })
        .then(function (r) { return r.json(); });
    }
    return api(UPLOAD + '?uploadType=resumable&supportsAllDrives=true&fields=' + DOC_FIELDS, {      // large files: resumable upload
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': type }, body: JSON.stringify(metaBody)
    }).then(function (r) {
      var loc = r.headers.get('Location'); if (!loc) throw new Error('Drive did not accept the upload');
      return fetch(loc, { method: 'PUT', headers: { 'Content-Type': type }, body: file });
    }).then(function (r) { if (!r.ok) throw new Error('upload failed (' + r.status + ')'); return r.json(); });
  }
  function uploadDocs(files, itemId) {
    var t = trip();
    if (!t.folder || !t.folder.id) { toast('This trip has no Drive folder yet'); return; }
    if (!driveCanUse()) { toast('Connect to Google Drive and go online to upload'); return; }
    var folderId = t.folder.id, done = [], i = 0;
    var next = function () {
      if (i >= files.length) return Promise.resolve();
      var f = files[i++];
      toast('Uploading ' + (files.length > 1 ? i + ' of ' + files.length + ': ' : '') + f.name + '…');
      return uploadOne(folderId, f).then(function (res) { done.push(res); return next(); });
    };
    next().catch(function (e) {
      if (e.status === 401) { localStorage.removeItem(K.token); setSync('signin'); }
      toast('Upload stopped: ' + e.message + (done.length ? ' (' + done.length + ' file(s) uploaded)' : ''));
    }).then(function () {
      if (!done.length) return;
      var c = itemId && Core.byId(data.chk, itemId);
      if (c) {
        c.files = (c.files || []).concat(done.map(function (r) { return { id: r.id, name: r.name, url: r.webViewLink || '' }; }));
        touch(c); commit(false);
      }
      docs[t.id] = docs[t.id] || { files: [] };
      docs[t.id].files = docs[t.id].files.concat(done).sort(function (a, b) { return a.name.localeCompare(b.name); });
      docs[t.id].at = Date.now();
      requestRender();
      toast((done.length === 1 ? '“' + done[0].name + '” saved' : done.length + ' files saved') + ' in the trip’s Drive folder' + (c ? ' and attached to “' + c.text + '”' : ''));
    });
  }
  function fileSize(n) {
    n = +n || 0;
    return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n ? n + ' B' : '';
  }
  function extOf(f) {
    var m = /\.([A-Za-z0-9]{1,5})$/.exec(f.name || ''), e = m ? m[1].toLowerCase() : '';
    if ((f.mimeType || '').indexOf('image/') === 0) return { t: e || 'img', c: 'img' };
    if (f.mimeType === 'application/pdf' || e === 'pdf') return { t: 'pdf', c: 'pdf' };
    if (f.mimeType === FOLDER_MIME) return { t: 'dir', c: '' };
    return { t: e || 'file', c: '' };
  }
  /* The Documents card on the Checklist screen. */
  function docsCard(t) {
    var head = '<section class="card docs"><div class="section-head"><h2>Documents</h2>';
    if (!driveReady()) return head + '</div><p class="small muted">Set up Google Drive sync (see Settings and the README) and each trip gets its own Drive folder for flight tickets, visas, forms and hotel vouchers.</p></section>';
    if (!meta.connected || !getToken()) return head + '</div><p class="small muted" style="margin-bottom:10px">Connect Google Drive to see and add this trip’s documents.</p><button type="button" class="btn sea" data-action="connect">Connect Google Drive</button></section>';
    if (!t.folder || !t.folder.id) {
      if (t.wantFolder) return head + '</div><p class="small muted">' + (navigator.onLine ? 'Making the trip’s Drive folder…' : 'The trip’s Drive folder is made when you are back online.') + '</p></section>';
      return head + '</div><p class="small muted" style="margin-bottom:10px">Keep flight tickets, visas, forms and vouchers in a Drive folder for this trip.</p><button type="button" class="btn sea" data-action="doc-mkfolder">Create Drive folder</button></section>';
    }
    loadDocs(t, false);
    var d = docs[t.id] || { files: [], loading: true }, online = driveCanUse();
    var used = Object.create(null);
    Core.tripChk(data, t.id).forEach(function (c) { (c.files || []).forEach(function (f) { (used[f.id] = used[f.id] || []).push(c.text); }); });
    var out = head.replace('<h2>Documents</h2>', '<h2>Documents <span class="small muted num">' + (d.loading && !d.files.length ? 'loading…' : d.files.length + (d.files.length === 1 ? ' file' : ' files')) + '</span></h2>') +
      '<a class="btn small" href="' + esc(folderUrl(t.folder.id)) + '" target="_blank" rel="noopener">Open in Drive</a>' +
      '<button type="button" class="btn small" data-action="doc-refresh" aria-label="Refresh the file list">Refresh</button>' +
      '<button type="button" class="btn small sea" data-action="doc-upload"' + (online ? '' : ' disabled') + '>Upload files</button></div>';
    if (d.error === 'gone') return out + '<p class="notice over">The trip’s Drive folder was not found – it may have been deleted or moved to the bin. <button type="button" class="btn small" data-action="doc-mkfolder">Make a new folder</button></p></section>';
    if (d.error) out += '<p class="notice over">Could not list the folder: ' + esc(d.error) + '</p>';
    out += '<p class="small muted">Folder “' + esc(t.folder.name || '') + '” in Drive. Files you put there yourself show up here too. Use the paperclip on a checklist item to attach a file to it.</p>';
    if (d.files.length) out += '<ul class="doc-list">' + d.files.map(function (f) {
      var x = extOf(f), when = f.modifiedTime ? fmtDate(f.modifiedTime.slice(0, 10), false, true) : '';
      return '<li><span class="doc-ext ' + x.c + '" aria-hidden="true">' + esc(x.t.slice(0, 4)) + '</span><span><a href="' + esc(f.webViewLink || ('https://drive.google.com/file/d/' + f.id + '/view')) + '" target="_blank" rel="noopener">' + esc(f.name) + '</a>' +
        '<small>' + esc([fileSize(f.size), when, used[f.id] ? 'for ' + used[f.id].join(', ') : ''].filter(Boolean).join(' · ')) + '</small></span></li>';
    }).join('') + '</ul>';
    else if (!d.loading) out += '<p class="small muted" style="margin-top:8px">No files yet. Upload PDFs or photos of tickets, visas and forms.</p>';
    if (!online) out += '<p class="small muted" style="margin-top:8px">Offline – uploads are available when you are back online.</p>';
    return out + '</section>';
  }

  function syncChip() {
    if (syncState === 'signin') { signIn(false); return; }
    if (syncState === 'error') { toast(syncMsg || 'Sync problem'); scheduleSync(0); return; }
    if (syncState === 'local') { location.hash = '#settings'; return; }
    if (syncState === 'offline') { toast('Offline – changes are saved here and sent when you are back online'); return; }
    scheduleSync(0);
    toast('Checking Drive for changes…');
  }

  /* ───────────── events ───────────── */
  var ACTIONS = {
    'add-exp': function () { openExp(null); },
    'edit-exp': function (el) { openExp(el.dataset.id); },
    'delete-exp': deleteExp,
    'save-exp-more': function () { saveExp(true); },
    'close-dialog': function (el) { el.closest('dialog').close(); },
    'goto-trips': function () { location.hash = '#trips'; },
    'open-trip': function (el) { ui.tripId = el.dataset.id; ui.expCat = ''; saveUi(); if (location.hash === '#dash') render(); else location.hash = '#dash'; },
    'trip-new': function () { tripForm(null); },
    'trip-edit': function () { tripForm(trip()); },
    'trip-menu': tripMenu,
    'trip-dup': function () {
      var c = Core.duplicateTrip(data, trip().id, now()); ui.tripId = c.id; saveUi(); closeMenu(); commit(false);
      tripForm(c); toast('Copied the plan – set the new name and dates');
    },
    'trip-arch': function () { var t = trip(); t.arch = t.arch ? 0 : 1; touch(t); closeMenu(); commit(false); if (t.arch) { ui.tripId = null; location.hash = '#trips'; } render(); toast(t.arch ? 'Trip archived' : 'Trip restored'); },
    'trip-del': function () {
      var t = trip(), n = Core.tripExp(data, t.id).length;
      if (!confirm('Delete “' + t.name + '” and its plan' + (n ? ' and ' + n + ' expense(s)' : '') + '?\n\nThis also removes it from your other devices after they sync.' + (t.folder ? '\n\nIts Drive folder and the documents in it are NOT deleted.' : ''))) return;
      Core.deleteTrip(data, t.id, now()); ui.tripId = null; saveUi(); closeMenu(); commit(false); location.hash = '#trips'; render(); toast('Trip deleted');
    },
    'set-status': function (el) { var t = trip(); t.status = el.dataset.s; touch(t); commit(); },
    'sample': function () { var t = Core.sampleTrip(data, today(), now()); ui.tripId = t.id; saveUi(); commit(false); location.hash = '#dash'; render(); toast('Sample trip loaded – all figures are made up'); },
    'line-add': function (el) {
      var t = trip(), l = { id: Core.newId(), trip: t.id, cat: el.dataset.cat, amt: 0, basis: 'total', cur: t.cur, note: '', t: now() };
      data.lines.push(l); commit();
      var inp = document.querySelector('#line-' + l.id + ' input'); if (inp) inp.focus();
    },
    'line-del': function (el) { var l = Core.byId(data.lines, el.dataset.id); if (!l) return; l.del = 1; touch(l); commit(); toast('Line removed'); },
    'cats': catDialog,
    'cat-add': addCat,
    'cat-up': function (el) { moveCat(el.dataset.id, -1); },
    'cat-down': function (el) { moveCat(el.dataset.id, 1); },
    'cat-del': function (el) { delCat(el.dataset.id); },
    'rec-new': function () { recForm(null); },
    'rec-edit': function (el) { recForm(Core.byId(data.rec, el.dataset.id)); },
    'rec-del': function (el) { var r = Core.byId(data.rec, el.dataset.id); if (!r || !confirm('Delete this standard expense?\n\nExpenses it already added stay.')) return; r.del = 1; touch(r); closeMenu(); commit(); },
    'rec-apply': function () { applyDialog(null); },
    'ap-confirm': function (el) { var n = Core.applyRecurring(data, trip().id, el.dataset.d, now()); closeMenu(); commit(); toast('Added ' + n + ' expense' + (n === 1 ? '' : 's') + ' for ' + fmtDate(el.dataset.d, true)); },
    'xl-template': function () {
      withXlsx(function (X) { var wb = X.utils.book_new(); X.utils.book_append_sheet(wb, expSheet(X, [Core.EXP_COLS]), 'Expenses'); helpSheets(X, wb, trip()); writeBook(X, wb, 'trip-expenses-template.xlsx'); toast('Template downloaded'); });
    },
    'xl-export': function () {
      var t = trip(); withXlsx(function (X) { var rows = Core.exportRows(data, t.id), wb = X.utils.book_new(); X.utils.book_append_sheet(wb, expSheet(X, rows), 'Expenses'); helpSheets(X, wb, t); writeBook(X, wb, safeName(t.name) + '-expenses-' + today() + '.xlsx'); toast((rows.length - 1) + ' expenses downloaded'); });
    },
    'xl-import': function () { loadXlsx().catch(function () { }); $('excel-file').value = ''; $('excel-file').click(); },
    'confirm-import': confirmImport,
    'json-export': function () { download('trip-budget-backup-' + today() + '.json', new Blob([JSON.stringify(data)], { type: 'application/json' })); },
    'json-import': function () { $('json-file').value = ''; $('json-file').click(); },
    'erase': function () {
      if (!confirm('Erase the copy stored in this browser?\n\nThe file in Google Drive is not touched. Anything not yet synced is lost.')) return;
      [K.data, K.meta, K.token, K.ui].forEach(function (k) { localStorage.removeItem(k); });
      location.hash = ''; location.reload();
    },
    'connect': function () { signIn(false); },
    'disconnect': function () { docs = {}; localStorage.removeItem(K.token); meta.connected = false; meta.email = ''; meta.fileId = null; meta.sig = null; saveMeta(); setSync('signin'); render(); },
    'sync-now': function () { sync().then(function () { if (syncState === 'ok') toast('Synced with Drive'); }); },
    'sync-chip': syncChip,
    'doc-upload': function () { $('doc-file').dataset.item = ''; $('doc-file').value = ''; $('doc-file').click(); },
    'doc-attach': function (el) {
      if (!driveCanUse()) { toast(navigator.onLine ? 'Connect Google Drive first (Settings)' : 'You are offline – files can be added when you are back online'); return; }
      $('doc-file').dataset.item = el.dataset.id; $('doc-file').value = ''; $('doc-file').click();
    },
    'doc-refresh': function () { var t = trip(); loadDocs(t, true); render(); },
    'doc-mkfolder': function () {
      var t = trip(); if (t.folder && t.folder.id) delete t.folder;
      t.wantFolder = 1; touch(t); commit(false); docs[t.id] = null; render();
      if (!driveCanUse()) toast('The folder is made the next time this device syncs with Drive'); else ensureTripFolders();
    },
    'chk-unattach': function (el) {
      var c = Core.byId(data.chk, el.dataset.id); if (!c) return;
      c.files = (c.files || []).filter(function (f) { return f.id !== el.dataset.file; }); touch(c); commit(false); pendingRender = true;
      chkForm(c); toast('Unlinked – the file is still in the Drive folder');
    },
    'chk-new': function (el) { chkForm(null, { grp: el.dataset.grp }); },
    'chk-edit': function (el) { chkForm(Core.byId(data.chk, el.dataset.id)); },
    'chk-save-more': function () { saveChk(null, true); },
    'chk-del': function (el) {
      var c = Core.byId(data.chk, el.dataset.id); if (!c || !confirm('Delete “' + c.text + '” from the checklist?')) return;
      c.del = 1; touch(c); closeMenu(); commit(); toast('Item deleted');
    },
    'chk-starter': function () { var n = Core.addStarterChecklist(data, trip().id, now()); commit(); toast(n ? 'Added ' + n + ' starter item' + (n === 1 ? '' : 's') : 'You already have all the starter items'); },
    'chk-who': function (el) { ui.chkWho = el.dataset.who || ''; saveUi(); render(); var f = $('chk-who'); if (f) f.scrollIntoView({ block: 'center' }); },
    'chk-all': function (el) {
      var t = trip(), c = Core.byId(data.chk, el.dataset.id); if (!c) return;
      var who = ui.chkWho ? [ui.chkWho] : Core.chkAssignees(c, t), idx = Core.chkIndex(data, t.id), n = now();
      var full = who.every(function (p) { return Core.chkIsDone(idx, c.id, p); });
      who.forEach(function (p) { Core.setChkDone(data, t.id, c.id, p, !full, n); });
      commit(); var b = document.querySelector('[data-action="chk-all"][data-id="' + c.id + '"]'); if (b) b.focus();
    }
  };
  function lineSet(el, fn) {
    var l = Core.byId(data.lines, el.dataset.id); if (!l) return;
    if (fn(l) === false) return;
    touch(l); commit(false); patchPlan(l.id);
  }
  function tripSet(fn) { var t = trip(); if (!t || fn(t) === false) return; touch(t); commit(false); pendingRender = true; }
  var CHANGES = {
    'show-arch': function (el) { ui.showArchived = el.checked; saveUi(); render(); },
    'exp-cat': function (el) { ui.expCat = el.value; saveUi(); render(); $('exp-filter').focus(); },
    'line-amt': function (el) {
      var raw = el.value.trim(), v = raw === '' ? 0 : Core.parseAmount(raw);
      if (v == null) { el.classList.add('bad'); toast('“' + raw + '” is not a number'); return; }
      el.classList.remove('bad'); el.value = v ? v : '';
      lineSet(el, function (l) { if (l.amt === v) return false; l.amt = v; });
    },
    'line-basis': function (el) { lineSet(el, function (l) { l.basis = el.value; }); },
    'line-cur': function (el) { lineSet(el, function (l) { l.cur = el.value; }); },
    'line-note': function (el) { lineSet(el, function (l) { l.note = el.value.trim(); }); },
    'cat-name': function (el) {
      var c = Core.byId(data.cats, el.dataset.id), name = el.value.trim(); if (!c) return;
      if (!name) { el.value = c.name; return; }
      if (name !== c.name) { c.name = name; touch(c); commit(false); pendingRender = true; toast('Renamed'); }
    },
    'split-mode': function (el) { tripSet(function (t) { t.split = Object.assign({ w: {} }, t.split || {}, { mode: el.value }); }); render(); },
    'split-w': function (el) {
      var v = el.value.trim() === '' ? 0 : Core.parseAmount(el.value);
      if (v == null || v < 0) { el.classList.add('bad'); return; }
      tripSet(function (t) { t.split = t.split || { mode: 'custom', w: {} }; t.split.w = Object.assign({}, t.split.w); t.split.w[el.dataset.name] = v; });
    },
    'set-home': function (el) {
      var v = el.value.trim().toUpperCase(); if (!/^[A-Z]{3}$/.test(v)) { el.classList.add('bad'); toast('Use a 3-letter code such as INR'); return; }
      el.classList.remove('bad'); data.settings.home = v; touch(data.settings); commit(false);
    },
    'trip-cur': function (el) {
      var v = el.value.trim().toUpperCase(); if (!/^[A-Z]{3}$/.test(v)) { el.classList.add('bad'); toast('Use a 3-letter code'); return; }
      el.classList.remove('bad'); tripSet(function (t) { t.cur = v; });
    },
    'trip-tcur': function (el) {
      var v = el.value.trim().toUpperCase(); if (v && !/^[A-Z]{3}$/.test(v)) { el.classList.add('bad'); toast('Use a 3-letter code, or leave it empty'); return; }
      el.classList.remove('bad'); tripSet(function (t) { t.tcur = v === t.cur ? '' : v; });
    },
    'trip-rate': function (el) {
      var v = Core.parseAmount(el.value); if (!(v > 0)) { el.classList.add('bad'); toast('The rate should be a positive number'); return; }
      el.classList.remove('bad'); tripSet(function (t) { t.rate = v; }); toast('Rate saved – existing expenses keep their own rate');
    },
    'ap-date': function (el) { if (Core.isIso(el.value)) applyDialog(el.value); },
    'set-folders': function (el) { data.settings.tripFolders = el.checked ? 1 : 0; touch(data.settings); commit(false); toast(el.checked ? 'New trips get a Drive folder' : 'New trips will not get a Drive folder'); },
    'chk-tick': function (el) {
      var t = trip(), id = el.dataset.id, who = el.dataset.who;
      Core.setChkDone(data, t.id, id, who, el.checked, now()); commit(false); render();
      var again = document.querySelector('[data-change="chk-tick"][data-id="' + id + '"][data-who="' + (window.CSS && CSS.escape ? CSS.escape(who) : who) + '"]');
      if (again) again.focus();
    },
    'chk-who': function (el) { ui.chkWho = el.value; saveUi(); render(); $('chk-who').focus(); },
    'chk-grp': function (el) { ui.chkGrp = el.value; saveUi(); render(); $('chk-grp').focus(); },
    'chk-show': function (el) { ui.chkShow = el.value; saveUi(); render(); var r = document.querySelector('input[name=chk-show]:checked'); if (r) r.focus(); }
  };

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-action]');
    if (el && !el.disabled && ACTIONS[el.dataset.action]) { e.preventDefault(); ACTIONS[el.dataset.action](el); }
  });
  document.addEventListener('change', function (e) {
    var el = e.target;
    if (el.dataset && CHANGES[el.dataset.change]) CHANGES[el.dataset.change](el);
    if (el.id === 'exp-cur') { $('exp-rate').value = el.value === trip().tcur ? trip().rate || '' : ''; expHints(); }
    if (el.id === 'json-file' && el.files[0]) restoreJson(el.files[0]);
    if (el.id === 'excel-file' && el.files[0]) readExcel(el.files[0]);
    if (el.id === 'doc-file' && el.files.length) uploadDocs(Array.prototype.slice.call(el.files), el.dataset.item || '');
    if (el.dataset && el.dataset.for) {
      if (el.type === 'radio' && el.value === 'some' && !document.querySelector('input[name=' + el.dataset.for + '-for-who]:checked')) {
        var t0 = trip(), payer = forPayer(el.dataset.for, t0), boxes = document.querySelectorAll('input[name=' + el.dataset.for + '-for-who]');
        Array.prototype.forEach.call(boxes, function (b) { if (b.value !== payer && !document.querySelector('input[name=' + el.dataset.for + '-for-who]:checked')) b.checked = true; });
      }
      forHint(el.dataset.for);
    }
    if (el.name === 'cf-mode') {
      $('cf-people').hidden = el.value !== 'some';
      if (el.value === 'some' && !document.querySelector('input[name=cf-who]:checked')) { var first = document.querySelector('input[name=cf-who]'); if (first) first.checked = true; }
    }
  });
  document.addEventListener('input', function (e) {
    var el = e.target;
    if (el.id === 'exp-amount' || el.id === 'exp-rate') { el.classList.remove('bad'); expHints(); }
    if (el.id === 'tf-cur' || el.id === 'tf-tcur') rateLabel();
    if (el.id === 'exp-by' || el.id === 'exp-for-other') forHint('exp');
    if (el.id === 'rf-by' || el.id === 'rf-for-other') forHint('rf');
  });
  document.addEventListener('toggle', function (e) {
    if (e.target.dataset && e.target.dataset.toggle === 'rec') { ui.recOpen = e.target.open; saveUi(); }
  }, true);
  document.addEventListener('submit', function (e) {
    var f = e.target;
    if (f.id === 'exp-form') { e.preventDefault(); saveExp(false); }
    if (f.id === 'trip-form') { e.preventDefault(); saveTripForm((f.querySelector('[type=submit]') || {}).dataset.id || null); }
    if (f.id === 'rec-form') { e.preventDefault(); saveRec((f.querySelector('[type=submit]') || {}).dataset.id || null); }
    if (f.id === 'chk-form') { e.preventDefault(); saveChk((f.querySelector('[type=submit]') || {}).dataset.id || null, false); }
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    var el = e.target;
    if (el.dataset && el.dataset.enter === 'cat-add') { e.preventDefault(); addCat(); }
    else if (el.dataset && el.dataset.change === 'line-amt') { e.preventDefault(); el.blur(); }
  });
  document.addEventListener('focusin', function (e) { if (e.target.dataset && e.target.dataset.change === 'line-amt') e.target.select(); });
  document.addEventListener('focusout', function () { setTimeout(function () { if (pendingRender && !busyEditing()) render(); }, 0); });
  ['exp-dialog', 'menu-dialog'].forEach(function (id) {
    $(id).addEventListener('click', function (e) { if (e.target === $(id)) $(id).close(); });      // tap outside closes
    $(id).addEventListener('close', function () { setTimeout(function () { if (pendingRender && !busyEditing()) render(); }, 0); });
  });
  window.addEventListener('hashchange', setRoute);
  var resizeT; window.addEventListener('resize', function () { clearTimeout(resizeT); resizeT = setTimeout(function () { if (route === 'reports') requestRender(); }, 200); });
  window.addEventListener('online', function () { scheduleSync(500); });
  window.addEventListener('offline', function () { setSync(driveReady() ? 'offline' : 'local'); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState !== 'visible') return;
    if (!maybeSilentSignIn()) scheduleSync(300);
  });
  // Another tab of the app on the same device changed something.
  window.addEventListener('storage', function (e) {
    if (e.key === K.data && e.newValue) { data = Core.normalise(readJSON(K.data, null)); meta = readJSON(K.meta, meta); requestRender(); }
  });
  setInterval(function () { if (document.visibilityState === 'visible') sync(); }, 60000);

  /* ───────────── start ───────────── */
  var auth = handleAuthReturn();
  setRoute();
  if (auth && auth.error) toast(auth.error);
  if (auth && auth.ok) toast('Connected to Google Drive');
  if (!driveReady()) setSync('local');
  else if (!maybeSilentSignIn()) sync();
  if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
    var hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register('sw.js').catch(function () { /* offline support is optional */ });
    navigator.serviceWorker.addEventListener('controllerchange', function () { if (hadController) toast('App updated – close and reopen it to use the new version'); });
  }
  window.__tripApp = { get data() { return data; }, sync: sync, commit: commit };     // for tests and debugging in the console
})();
