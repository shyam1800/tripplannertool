/* Trip Budget Planner – pure logic (no DOM). Shared by the UI and by the Node tests. */
(function (root) {
  'use strict';

  var SCHEMA = 2;
  var DEFAULT_CATS = ['Flights', 'Stay', 'Local transport', 'Food', 'Activities', 'Shopping',
    'Visa and insurance', 'Forex and fees', 'Miscellaneous'];
  var BASES = { total: 'Total', day: 'Per day', person: 'Per person', pday: 'Per person/day' };
  var STATUSES = ['planning', 'ongoing', 'done'];
  var COLLECTIONS = ['trips', 'cats', 'lines', 'exp', 'rec', 'chk', 'chkd'];
  var CHK_GROUPS = ['Documents', 'Bookings', 'Money', 'Health', 'Packing', 'Before leaving'];
  var CHK_STARTER = [
    ['Documents', 'Passport valid for 6+ months'], ['Documents', 'Visa / e-visa approved'], ['Documents', 'Travel insurance'],
    ['Documents', 'ID card and copies (print + phone)'], ['Bookings', 'Flight tickets'], ['Bookings', 'Hotel bookings'],
    ['Bookings', 'Airport transfer'], ['Money', 'Forex / travel card loaded'], ['Money', 'Bank told about travel'],
    ['Health', 'Personal medicines'], ['Packing', 'Phone charger and power bank'], ['Packing', 'Travel adapter'],
    ['Packing', 'Clothes for the weather'], ['Before leaving', 'Web check-in done'], ['Before leaving', 'International roaming / SIM']
  ];

  function emptyData() {
    return { schema: SCHEMA, kind: 'trip-budget', settings: { home: 'INR', t: 0 }, trips: [], cats: [], lines: [], exp: [], rec: [], chk: [], chkd: [] };
  }
  /* Accept anything (old copy, Drive file, backup) and return a well-formed data object. */
  function normalise(d) {
    var out = emptyData();
    if (!d || typeof d !== 'object') return out;
    if (d.settings && typeof d.settings === 'object') out.settings = Object.assign(out.settings, d.settings);
    COLLECTIONS.forEach(function (k) { out[k] = Array.isArray(d[k]) ? d[k].filter(function (r) { return r && r.id; }) : []; });
    return out;
  }
  function isTripData(d) { return !!(d && typeof d === 'object' && (d.kind === 'trip-budget' || Array.isArray(d.trips))); }

  var idSeq = 0;
  function newId() {
    idSeq = (idSeq + 1) % 1296;
    return Date.now().toString(36) + idSeq.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 7);
  }
  function hashId(prefix, str) {
    var h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
      h2 = (Math.imul(h2, 33) + c) >>> 0;
    }
    return prefix + h1.toString(36) + h2.toString(36);
  }

  /* ---------- amount input: plain numbers or sums like "450+120" ---------- */
  function parseAmount(input) {
    if (typeof input === 'number') return isFinite(input) ? input : null;
    var s = String(input == null ? '' : input).replace(/[,\s=₹$€£¥฿₩₫₱₽₺]/g, '').replace(/[×x]/g, '*').replace(/÷/g, '/');
    if (!s) return null;
    if (!/^[0-9.+\-*/()]+$/.test(s)) return null;
    var i = 0;
    function peek() { return s[i]; }
    function number() {
      var start = i;
      while (i < s.length && /[0-9.]/.test(s[i])) i++;
      if (start === i) throw new Error('number');
      var n = Number(s.slice(start, i));
      if (isNaN(n)) throw new Error('number');
      return n;
    }
    function factor() {
      if (peek() === '-') { i++; return -factor(); }
      if (peek() === '+') { i++; return factor(); }
      if (peek() === '(') {
        i++;
        var v = expr();
        if (peek() !== ')') throw new Error('paren');
        i++;
        return v;
      }
      return number();
    }
    function term() {
      var v = factor();
      while (peek() === '*' || peek() === '/') {
        var op = s[i++], r = factor();
        v = op === '*' ? v * r : v / r;
      }
      return v;
    }
    function expr() {
      var v = term();
      while (peek() === '+' || peek() === '-') {
        var op = s[i++], r = term();
        v = op === '+' ? v + r : v - r;
      }
      return v;
    }
    try {
      var out = expr();
      if (i !== s.length || !isFinite(out)) return null;
      return Math.round(out * 1e6) / 1e6;     // removes float noise like 0.1+0.2; not a display rounding
    } catch (e) { return null; }
  }

  /* ---------- merge two copies (item by item, newest wins) ---------- */
  function stable(r) { return JSON.stringify(r, Object.keys(r).sort()); }
  function pick(a, b) {                         // which of two versions of the same record wins
    var ta = a.t || 0, tb = b.t || 0;
    if (ta !== tb) return ta > tb ? a : b;
    return stable(a) >= stable(b) ? a : b;      // exact tie: deterministic, same answer on every device
  }
  function mergeList(a, b) {
    var map = Object.create(null), order = [];
    (b || []).forEach(function (r) { if (!map[r.id]) order.push(r.id); map[r.id] = map[r.id] ? pick(map[r.id], r) : r; });
    (a || []).forEach(function (r) { if (!map[r.id]) { order.push(r.id); map[r.id] = r; } else map[r.id] = pick(map[r.id], r); });
    return order.map(function (id) { return map[id]; });
  }
  function countDiff(merged, other) {
    var idx = Object.create(null), n = 0;
    (other || []).forEach(function (r) { idx[r.id] = r; });
    merged.forEach(function (r) { var o = idx[r.id]; if (!o || (o !== r && stable(o) !== stable(r))) n++; });
    return n;
  }
  /* merge(local, remote) → { data, localWins, remoteWins }
     localWins  > 0: the result has something the remote copy lacks (upload needed)
     remoteWins > 0: the result has something the local copy lacks (redraw needed) */
  function merge(local, remote) {
    local = normalise(local); remote = normalise(remote);
    var out = emptyData(), lw = 0, rw = 0;
    out.settings = pick(local.settings, remote.settings);
    if (stable(out.settings) !== stable(remote.settings)) lw++;
    if (stable(out.settings) !== stable(local.settings)) rw++;
    COLLECTIONS.forEach(function (k) {
      out[k] = mergeList(local[k], remote[k]);
      lw += countDiff(out[k], remote[k]);
      rw += countDiff(out[k], local[k]);
    });
    return { data: out, localWins: lw, remoteWins: rw };
  }

  /* ---------- dates ---------- */
  function isoToday(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function isIso(s) { return typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s); }
  function utc(iso) { var p = iso.split('-').map(Number); return Date.UTC(p[0], p[1] - 1, p[2]); }
  function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / 86400000); }
  function addDays(iso, n) {
    var d = new Date(utc(iso) + n * 86400000);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  var EXCEL_EPOCH = Date.UTC(1899, 11, 30);
  function isoToSerial(iso) { return (utc(iso) - EXCEL_EPOCH) / 86400000; }
  function serialToIso(n) {
    var d = new Date(EXCEL_EPOCH + Math.round(n) * 86400000);
    return d.getUTCFullYear() + '-' + String(d.getUTCMonth() + 1).padStart(2, '0') + '-' + String(d.getUTCDate()).padStart(2, '0');
  }
  var MON = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
  function validIso(y, m, d) {
    if (y < 100) y += 2000;
    if (!(m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate() && y >= 1990 && y <= 2100)) return null;
    return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
  }
  /* Excel serial numbers, 2026-02-07, 07/02/2026, 7-2-26, 7 Feb 2026 (day first). */
  function parseDate(v) {
    if (v instanceof Date && !isNaN(v)) return isoToday(v);
    if (typeof v === 'number' && v > 20000 && v < 80000) return serialToIso(v);
    var s = String(v == null ? '' : v).trim(), m;
    if (!s) return null;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return validIso(+m[1], +m[2], +m[3]);
    if ((m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/))) return validIso(+m[3], +m[2], +m[1]);
    if ((m = s.match(/^(\d{1,2})[\s\-/.]+([A-Za-z]{3,9})[\s\-/.,]+(\d{2}|\d{4})$/))) {
      var mo = MON[m[2].slice(0, 4).toLowerCase()] || MON[m[2].slice(0, 3).toLowerCase()];
      if (mo) return validIso(+m[3], mo, +m[1]);
    }
    return null;
  }

  /* ---------- lookups ---------- */
  function live(list) { return (list || []).filter(function (r) { return !r.del; }); }
  function byId(list, id) { for (var i = 0; i < (list || []).length; i++) if (list[i].id === id) return list[i]; return null; }
  function getTrip(data, id) { var t = byId(data.trips, id); return t && !t.del ? t : null; }
  function liveTrips(data, withArchived) {
    return live(data.trips).filter(function (t) { return withArchived || !t.arch; })
      .sort(function (a, b) { return (a.start || '9') < (b.start || '9') ? 1 : (a.start || '9') > (b.start || '9') ? -1 : (b.t || 0) - (a.t || 0); });
  }
  function tripCats(data, tripId) {
    return live(data.cats).filter(function (c) { return c.trip === tripId; }).sort(function (a, b) { return (a.o || 0) - (b.o || 0); });
  }
  function tripLines(data, tripId) { return live(data.lines).filter(function (l) { return l.trip === tripId; }); }
  function tripExp(data, tripId) { return live(data.exp).filter(function (e) { return e.trip === tripId; }); }
  function tripRec(data, tripId) { return live(data.rec).filter(function (r) { return r.trip === tripId; }); }

  /* ---------- Drive folder per trip ----------
     trip.folder = { id, name } once the folder exists in Drive; trip.wantFolder = 1 while it still has to be made. */
  function tripFolderName(trip) {
    var n = String(trip.name || 'Trip').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Trip';
    return n + (isIso(trip.start) ? ' (' + trip.start + ')' : '');
  }
  function tripsNeedingFolder(data) {
    return live(data.trips).filter(function (t) { return t.wantFolder && !(t.folder && t.folder.id); });
  }
  function tripsToRename(data) {
    return live(data.trips).filter(function (t) { return t.folder && t.folder.id && t.folder.name !== tripFolderName(t); });
  }

  /* ---------- checklist ----------
     chk  [ { id, trip, text, grp, who: [names] (empty = every traveller), due, note, o, t, del } ]
     chkd [ { id, trip, item, who, done 0|1, t } ]  one record per item and person, so two people ticking
     the same item on different devices never overwrite each other. */
  function chkPeople(trip) {
    var p = ((trip && trip.people) || []).map(function (x) { return String(x).trim(); }).filter(Boolean);
    return p.length ? p.filter(function (x, i) { return p.indexOf(x) === i; }) : ['Me'];
  }
  function chkGroups(data, tripId) {
    var g = CHK_GROUPS.slice();
    live(data.chk).forEach(function (c) { if (c.trip === tripId && c.grp && g.indexOf(c.grp) < 0) g.push(c.grp); });
    return g;
  }
  function tripChk(data, tripId) {
    var g = chkGroups(data, tripId);
    return live(data.chk).filter(function (c) { return c.trip === tripId; }).sort(function (a, b) {
      var ga = g.indexOf(a.grp || 'Other'), gb = g.indexOf(b.grp || 'Other');
      if (ga < 0) ga = 999;
      if (gb < 0) gb = 999;
      return ga - gb || (a.o || 0) - (b.o || 0) || (a.t || 0) - (b.t || 0);
    });
  }
  function chkAssignees(item, trip) {
    var w = (item.who || []).map(function (x) { return String(x).trim(); }).filter(Boolean);
    return w.length ? w : chkPeople(trip);
  }
  function chkDoneId(itemId, who) { return hashId('cd', itemId + '|' + who); }
  function chkIndex(data, tripId) {
    var idx = Object.create(null);
    (data.chkd || []).forEach(function (r) { if (r.trip === tripId && !r.del) idx[r.item + '|' + r.who] = r; });
    return idx;
  }
  function chkIsDone(idx, itemId, who) { var r = idx[itemId + '|' + who]; return !!(r && r.done); }
  function setChkDone(data, tripId, itemId, who, done, now) {
    now = now || Date.now();
    var id = chkDoneId(itemId, who), r = byId(data.chkd, id);
    if (r) { r.done = done ? 1 : 0; r.t = now; delete r.del; }
    else data.chkd.push({ id: id, trip: tripId, item: itemId, who: who, done: done ? 1 : 0, t: now });
  }
  /* A traveller was renamed in the trip form: move their assignments and ticks to the new name. */
  function renameChkPerson(data, tripId, from, to, now) {
    now = now || Date.now();
    live(data.chk).forEach(function (c) {
      if (c.trip !== tripId || !(c.who || []).length) return;
      var i = c.who.indexOf(from); if (i < 0) return;
      c.who = c.who.slice(); c.who[i] = to; c.t = now;
    });
    live(data.chkd).filter(function (r) { return r.trip === tripId && r.who === from; }).forEach(function (r) {
      setChkDone(data, tripId, r.item, to, r.done, now);
      r.del = 1; r.t = now;
    });
  }
  function addChkItem(data, tripId, f, now) {
    now = now || Date.now();
    var o = live(data.chk).filter(function (c) { return c.trip === tripId; }).reduce(function (m, c) { return Math.max(m, c.o || 0); }, -1) + 1;
    var item = { id: newId(), trip: tripId, text: String(f.text || '').trim(), grp: String(f.grp || 'Other').trim() || 'Other',
      who: (f.who || []).filter(Boolean), due: isIso(f.due) ? f.due : '', note: String(f.note || '').trim(), o: o, t: now };
    data.chk.push(item);
    return item;
  }
  /* Adds the starter list, skipping any item whose text is already on the trip. */
  function addStarterChecklist(data, tripId, now) {
    now = now || Date.now();
    var have = Object.create(null), n = 0;
    tripChk(data, tripId).forEach(function (c) { have[c.text.toLowerCase()] = 1; });
    CHK_STARTER.forEach(function (s) {
      if (have[s[1].toLowerCase()]) return;
      addChkItem(data, tripId, { grp: s[0], text: s[1] }, now); n++;
    });
    return n;
  }
  /* Everything the checklist dashboard shows. A "task" is one item for one person. */
  function chkSummary(data, tripId, todayIso) {
    var trip = getTrip(data, tripId); if (!trip) return null;
    todayIso = todayIso || isoToday();
    var people = chkPeople(trip), idx = chkIndex(data, tripId), items = tripChk(data, tripId);
    var per = Object.create(null), grp = Object.create(null), groups = [], total = 0, done = 0, complete = 0, overdue = [], dueSoon = [];
    people.forEach(function (p) { per[p] = { name: p, total: 0, done: 0 }; });
    items.forEach(function (c) {
      var who = chkAssignees(c, trip), d = 0, g = c.grp || 'Other';
      if (!grp[g]) { grp[g] = { name: g, total: 0, done: 0, items: 0 }; groups.push(grp[g]); }
      grp[g].items++;
      who.forEach(function (p) {
        if (!per[p]) per[p] = { name: p, total: 0, done: 0, extra: 1 };
        var ok = chkIsDone(idx, c.id, p);
        per[p].total++; grp[g].total++; total++;
        if (ok) { per[p].done++; grp[g].done++; done++; d++; }
      });
      var full = who.length > 0 && d === who.length;
      if (full) complete++;
      else if (isIso(c.due)) {
        var left = who.filter(function (p) { return !chkIsDone(idx, c.id, p); });
        if (c.due < todayIso) overdue.push({ item: c, left: left });
        else if (daysBetween(todayIso, c.due) <= 7) dueSoon.push({ item: c, left: left });
      }
    });
    var persons = Object.keys(per).map(function (k) { var r = per[k]; r.open = r.total - r.done; r.pct = r.total ? r.done / r.total : null; return r; });
    groups.forEach(function (g) { g.pct = g.total ? g.done / g.total : null; });
    var byDue = function (a, b) { return a.item.due < b.item.due ? -1 : a.item.due > b.item.due ? 1 : 0; };
    return { people: people, items: items.length, complete: complete, total: total, done: done, open: total - done,
      pct: total ? done / total : null, persons: persons, groups: groups, overdue: overdue.sort(byDue), dueSoon: dueSoon.sort(byDue), index: idx };
  }

  function tripDays(trip) {
    if (!trip || !isIso(trip.start) || !isIso(trip.end)) return 1;
    return Math.max(1, daysBetween(trip.start, trip.end) + 1);
  }
  function travellers(trip) { return Math.max(1, Math.floor(+trip.n || 1)); }
  function multiplier(basis, trip) {
    if (basis === 'day') return tripDays(trip);
    if (basis === 'person') return travellers(trip);
    if (basis === 'pday') return tripDays(trip) * travellers(trip);
    return 1;
  }

  /* ---------- money: never add two currencies without converting ---------- */
  /* Rate to convert `cur` into the trip's home currency, or null when unknown. */
  function rateOf(trip, cur, storedRate) {
    if (!cur || cur === trip.cur) return 1;
    if (storedRate > 0) return storedRate;
    if (cur === trip.tcur && trip.rate > 0) return trip.rate;
    return null;
  }
  function lineTotal(line, trip) { return (+line.amt || 0) * multiplier(line.basis, trip); }     // in the line's own currency
  function lineHome(line, trip) {
    var r = rateOf(trip, line.cur, null);                                // budget lines follow the trip's current rate
    return r == null ? null : lineTotal(line, trip) * r;
  }
  function expHome(e, trip) {
    var r = rateOf(trip, e.cur, e.rate);                                 // expenses keep the rate they were entered with
    return r == null ? null : (+e.a || 0) * r;
  }

  /* ---------- trip summary (dashboard) ---------- */
  function elapsedDays(trip, todayIso) {
    if (!isIso(trip.start)) return 0;
    var e = daysBetween(trip.start, todayIso) + 1;
    return Math.max(0, Math.min(tripDays(trip), e));
  }
  function summary(data, tripId, todayIso) {
    var trip = getTrip(data, tripId);
    if (!trip) return null;
    todayIso = todayIso || isoToday();
    var cats = tripCats(data, tripId), catIds = Object.create(null);
    cats.forEach(function (c) { catIds[c.id] = 1; });
    var rows = cats.map(function (c) { return { id: c.id, name: c.name, budget: 0, actual: 0 }; });
    var rowOf = Object.create(null); rows.forEach(function (r) { rowOf[r.id] = r; });
    var other = { id: '', name: 'Uncategorised', budget: 0, actual: 0 };
    var unconverted = 0, budget = 0, actual = 0, fixed = 0, flexible = 0;

    tripLines(data, tripId).forEach(function (l) {
      var v = lineHome(l, trip);
      if (v == null) { unconverted++; return; }
      budget += v;
      (rowOf[l.cat] || other).budget += v;
    });
    tripExp(data, tripId).forEach(function (e) {
      var v = expHome(e, trip);
      if (v == null) { unconverted++; return; }
      actual += v;
      (rowOf[e.cat] || other).actual += v;
      if (e.pre || (isIso(trip.start) && e.d < trip.start)) fixed += v; else flexible += v;
    });
    if (other.budget || other.actual) rows.push(other);
    rows.forEach(function (r) {
      r.variance = r.budget - r.actual;
      r.pct = r.budget ? r.actual / r.budget : null;
      r.over = r.actual - r.budget > 0.005;
    });

    var days = tripDays(trip), elapsed = elapsedDays(trip, todayIso), projected = null;
    if (trip.status === 'ongoing' && elapsed > 0) projected = fixed + flexible / elapsed * days;
    var cap = trip.cap > 0 ? +trip.cap : null;
    return {
      trip: trip, days: days, elapsed: elapsed, budget: budget, actual: actual,
      remaining: budget - actual, pctUsed: budget ? actual / budget : null, over: actual - budget > 0.005,
      cap: cap, capLeft: cap != null ? cap - actual : null, planOverCap: cap != null && budget - cap > 0.005,
      projected: projected, projectedOver: projected != null ? Math.max(0, projected - (budget > 0 ? budget : (cap || 0))) : null,
      fixed: fixed, flexible: flexible, rows: rows, unconverted: unconverted
    };
  }

  /* ---------- reports ---------- */
  function perDay(data, tripId) {
    var trip = getTrip(data, tripId), by = Object.create(null);
    tripExp(data, tripId).forEach(function (e) { var v = expHome(e, trip); if (v != null) by[e.d] = (by[e.d] || 0) + v; });
    var dates = Object.keys(by);
    if (isIso(trip.start) && isIso(trip.end)) for (var i = 0; i < tripDays(trip); i++) dates.push(addDays(trip.start, i));
    dates = dates.filter(function (d, i, a) { return a.indexOf(d) === i; }).sort();
    return dates.map(function (d) { return { d: d, v: by[d] || 0, inTrip: isIso(trip.start) && d >= trip.start && d <= trip.end }; });
  }
  function shares(data, tripId) {
    var s = summary(data, tripId);
    var rows = s.rows.filter(function (r) { return r.actual > 0; }).map(function (r) { return { name: r.name, v: r.actual, share: s.actual ? r.actual / s.actual : 0 }; });
    return rows.sort(function (a, b) { return b.v - a.v; });
  }
  /* Cumulative actual against the plan spread evenly over the trip days. "Before" holds pre-trip spending. */
  function cumulative(data, tripId) {
    var trip = getTrip(data, tripId), s = summary(data, tripId), days = tripDays(trip);
    var pts = [], run = 0, before = 0, after = Object.create(null), by = Object.create(null);
    tripExp(data, tripId).forEach(function (e) {
      var v = expHome(e, trip); if (v == null) return;
      if (!isIso(trip.start) || e.d < trip.start) before += v;
      else if (e.d > trip.end) after[e.d] = (after[e.d] || 0) + v;
      else by[e.d] = (by[e.d] || 0) + v;
    });
    run = before;
    pts.push({ label: 'Before', d: null, actual: run, planned: 0 });
    if (isIso(trip.start)) {
      for (var i = 0; i < days; i++) {
        var d = addDays(trip.start, i);
        run += by[d] || 0;
        pts.push({ label: 'Day ' + (i + 1), d: d, actual: run, planned: s.budget * (i + 1) / days });
      }
      Object.keys(after).sort().forEach(function (d) { run += after[d]; pts.push({ label: 'After', d: d, actual: run, planned: s.budget }); });
    }
    return pts;
  }

  /* ---------- who paid, who owes ---------- */
  /* Who an expense was spent for. Empty list = shared by the whole group (uses the trip's split).
     ['Asha'] when Asha paid = her own spend, not split. ['Ravi'] when Asha paid = Ravi owes Asha all of it.
     Several names = split equally between just those people. */
  function cleanNames(v) {
    var list = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,;]/);
    var out = [];
    list.forEach(function (x) { x = String(x == null ? '' : x).trim(); if (x && out.indexOf(x) < 0) out.push(x); });
    return out;
  }
  function expFor(e) { return cleanNames(e && e['for']); }
  function expPayer(e, trip) { return (e.by || '').trim() || ((trip && trip.people) || []).filter(Boolean)[0] || 'Me'; }
  /* 'shared' | 'self' (only for the payer) | 'other' (only for people other than the payer) | 'some' (a group that includes the payer) */
  function forKind(e, trip) {
    var f = expFor(e), payer = expPayer(e, trip);
    if (!f.length) return 'shared';
    if (f.length === 1 && f[0] === payer) return 'self';
    return f.indexOf(payer) < 0 ? 'other' : 'some';
  }
  function settle(data, tripId) {
    var trip = getTrip(data, tripId);
    var people = (trip.people || []).filter(Boolean).slice();
    var paid = Object.create(null), direct = Object.create(null), own = Object.create(null);
    var total = 0, pool = 0, directTotal = 0, unconverted = 0;
    function addPerson(p) { if (people.indexOf(p) < 0) people.push(p); }
    tripExp(data, tripId).forEach(function (e) {
      var v = expHome(e, trip); if (v == null) { unconverted++; return; }
      var who = expPayer(e, trip), f = expFor(e);
      addPerson(who);
      paid[who] = (paid[who] || 0) + v; total += v;
      if (!f.length) { pool += v; return; }
      // Spent for specific people: only they carry it, equally. Never goes into the shared pool.
      directTotal += v;
      f.forEach(function (p) { addPerson(p); direct[p] = (direct[p] || 0) + v / f.length; });
      if (f.length === 1 && f[0] === who) own[who] = (own[who] || 0) + v;
    });
    var split = trip.split || { mode: 'equal' }, w = Object.create(null), wSum = 0;
    var members = (trip.people || []).filter(Boolean);
    if (!members.length) members = people.slice();
    people.forEach(function (p) {
      var x = split.mode === 'custom' ? Math.max(0, +((split.w || {})[p]) || 0) : (members.indexOf(p) >= 0 ? 1 : 0);
      w[p] = x; wSum += x;
    });
    if (!wSum) { people.forEach(function (p) { w[p] = 1; }); wSum = people.length || 1; }
    var rows = people.map(function (p) {
      var pooled = pool * w[p] / wSum, dir = direct[p] || 0, share = pooled + dir, pd = paid[p] || 0;
      return { name: p, paid: pd, share: share, pooled: pooled, direct: dir, own: own[p] || 0, weight: w[p] / wSum, net: pd - share };
    });
    // Greedy settlement: biggest debtor pays biggest creditor.
    var debt = rows.filter(function (r) { return r.net < -0.005; }).map(function (r) { return { name: r.name, v: -r.net }; });
    var cred = rows.filter(function (r) { return r.net > 0.005; }).map(function (r) { return { name: r.name, v: r.net }; });
    var transfers = [];
    debt.sort(function (a, b) { return b.v - a.v; }); cred.sort(function (a, b) { return b.v - a.v; });
    var i = 0, j = 0;
    while (i < debt.length && j < cred.length) {
      var x = Math.min(debt[i].v, cred[j].v);
      if (x > 0.005) transfers.push({ from: debt[i].name, to: cred[j].name, amount: x });
      debt[i].v -= x; cred[j].v -= x;
      if (debt[i].v <= 0.005) i++;
      if (cred[j].v <= 0.005) j++;
    }
    return { total: total, shared: pool, direct: directTotal, people: rows, transfers: transfers, unconverted: unconverted };
  }

  /* ---------- trips ---------- */
  function seedCats(data, tripId, names, now) {
    var map = {};
    names.forEach(function (n, i) { var id = newId(); map[n] = id; data.cats.push({ id: id, trip: tripId, name: n, o: i, t: now }); });
    return map;
  }
  function newTrip(data, f, now) {
    now = now || Date.now();
    var trip = {
      id: newId(), name: f.name || 'New trip', dest: f.dest || '', start: f.start || '', end: f.end || '',
      n: Math.max(1, +f.n || 1), cur: f.cur || data.settings.home || 'INR', tcur: f.tcur || '', rate: +f.rate || 0,
      status: f.status || 'planning', cap: f.cap > 0 ? +f.cap : null, arch: 0, people: f.people || [],
      split: f.split || { mode: 'equal', w: {} }, wantFolder: f.wantFolder ? 1 : 0, t: now
    };
    data.trips.push(trip);
    seedCats(data, trip.id, DEFAULT_CATS, now);
    return trip;
  }
  /* Copy a trip as a template: settings, categories and budget lines – never expenses. */
  function duplicateTrip(data, tripId, now) {
    now = now || Date.now();
    var src = getTrip(data, tripId); if (!src) return null;
    var copy = JSON.parse(JSON.stringify(src));
    copy.id = newId(); copy.name = src.name + ' (copy)'; copy.status = 'planning'; copy.arch = 0; copy.t = now;
    delete copy.folder; copy.wantFolder = data.settings.tripFolders === 0 ? 0 : 1;   // the copy gets its own Drive folder
    data.trips.push(copy);
    var map = Object.create(null);
    tripCats(data, tripId).forEach(function (c) { var id = newId(); map[c.id] = id; data.cats.push({ id: id, trip: copy.id, name: c.name, o: c.o, t: now }); });
    tripLines(data, tripId).forEach(function (l) {
      var nl = JSON.parse(JSON.stringify(l)); nl.id = newId(); nl.trip = copy.id; nl.cat = map[l.cat] || l.cat; nl.t = now;
      data.lines.push(nl);
    });
    tripRec(data, tripId).forEach(function (r) {
      var nr = JSON.parse(JSON.stringify(r)); nr.id = newId(); nr.trip = copy.id; nr.cat = map[r.cat] || r.cat; nr.t = now;
      data.rec.push(nr);
    });
    tripChk(data, tripId).forEach(function (c) {                          // checklist items are copied, ticks are not
      var nc = JSON.parse(JSON.stringify(c)); nc.id = newId(); nc.trip = copy.id; nc.t = now; delete nc.files;
      data.chk.push(nc);
    });
    return copy;
  }
  function deleteTrip(data, tripId, now) {
    now = now || Date.now();
    COLLECTIONS.forEach(function (k) {
      data[k].forEach(function (r) { if ((k === 'trips' ? r.id : r.trip) === tripId && !r.del) { r.del = 1; r.t = now; } });
    });
  }

  /* ---------- recurring ("standard") expenses ---------- */
  function recId(item, d) { return 'rc-' + item.id + '-' + d; }
  /* What "Apply now" would add on dateIso: one entry per active recurring item, skipping ones already there. */
  function recForDate(data, tripId, dateIso) {
    var have = Object.create(null);
    data.exp.forEach(function (e) { if (!e.del) have[e.id] = 1; });
    return tripRec(data, tripId).map(function (r) { return { item: r, d: dateIso, status: have[recId(r, dateIso)] ? 'exists' : 'add' }; });
  }
  function recRecord(item, dateIso, trip, now) {
    var rec = { id: recId(item, dateIso), trip: item.trip, d: dateIso, cat: item.cat, a: item.a, cur: item.cur || trip.cur,
      rate: rateOf(trip, item.cur || trip.cur, null) || 0, by: item.by || '', mode: item.mode || '', note: item.note || '', pre: 0, rc: item.id, t: now };
    if (expFor(item).length) rec['for'] = expFor(item);
    return rec;
  }
  function applyRecurring(data, tripId, dateIso, now) {
    var trip = getTrip(data, tripId), n = 0;
    now = now || Date.now();
    recForDate(data, tripId, dateIso).forEach(function (p) {
      if (p.status !== 'add') return;
      var rec = recRecord(p.item, dateIso, trip, now), old = byId(data.exp, rec.id);
      if (old) Object.keys(rec).forEach(function (k) { old[k] = rec[k]; }), delete old.del;   // re-add a deleted one
      else data.exp.push(rec);
      n++;
    });
    return n;
  }

  /* ---------- Excel rows (the app turns these into a sheet with SheetJS) ---------- */
  var EXP_COLS = ['Date', 'Category', 'Amount', 'Currency', 'Rate', 'Paid by', 'For', 'Mode', 'Note', 'Prepaid', 'ID', 'Delete'];
  function exportRows(data, tripId) {
    var trip = getTrip(data, tripId), cats = Object.create(null);
    data.cats.forEach(function (c) { if (c.trip === tripId) cats[c.id] = c.name; });
    var rows = tripExp(data, tripId).slice().sort(function (a, b) { return a.d < b.d ? -1 : a.d > b.d ? 1 : 0; }).map(function (e) {
      return [e.d, cats[e.cat] || '', e.a, e.cur || trip.cur, (e.cur && e.cur !== trip.cur) ? e.rate || '' : 1, e.by || '', expFor(e).join(', '), e.mode || '', e.note || '', e.pre ? 'yes' : '', e.id, ''];
    });
    return [EXP_COLS.slice()].concat(rows);
  }
  function yes(v) { return /^(y|yes|true|x|1)$/i.test(String(v == null ? '' : v).trim()); }
  function findHeader(rows) {
    for (var h = 0; h < Math.min(rows.length, 10); h++) {
      var head = (rows[h] || []).map(function (v) { return String(v).trim().toLowerCase(); }), col = {};
      EXP_COLS.forEach(function (c) { col[c] = head.indexOf(c.toLowerCase()); });
      if (col.Date >= 0 && col.Amount >= 0 && col.Category >= 0) return { head: h, col: col };
    }
    return null;
  }
  /* Work out what an import would do, without changing anything. rows: array of arrays (header first). */
  function planImport(data, tripId, rows) {
    var trip = getTrip(data, tripId);
    var t = findHeader(rows || []);
    if (!t) return { error: 'No sheet with the columns Date, Category and Amount was found.' };
    var catBy = Object.create(null);
    tripCats(data, tripId).forEach(function (c) { catBy[c.name.trim().toLowerCase()] = c.id; });
    var exp = Object.create(null); data.exp.forEach(function (e) { exp[e.id] = e; });
    var plan = { rows: [], missing: {}, errors: [], counts: { add: 0, upd: 0, del: 0, same: 0, empty: 0, bad: 0 } };
    var seen = Object.create(null);
    function cell(r, k) { var i = t.col[k]; return i >= 0 && r[i] != null ? r[i] : ''; }
    for (var i = t.head + 1; i < rows.length; i++) {
      var r = rows[i] || [], line = i + 1;
      if (!r.some(function (v) { return String(v == null ? '' : v).trim() !== ''; })) { plan.counts.empty++; continue; }
      var id = String(cell(r, 'ID')).trim(), cur = exp[id];
      if (id && cur && cur.trip !== tripId) { plan.errors.push('Row ' + line + ': this ID belongs to another trip.'); plan.counts.bad++; continue; }
      if (yes(cell(r, 'Delete'))) {
        if (cur && !cur.del) { plan.rows.push({ op: 'del', id: id }); plan.counts.del++; }
        else plan.counts.same++;
        continue;
      }
      var d = parseDate(cell(r, 'Date')), a = parseAmount(cell(r, 'Amount'));
      var cname = String(cell(r, 'Category')).trim();
      var code = String(cell(r, 'Currency')).trim().toUpperCase() || trip.cur;
      var rate = code === trip.cur ? 1 : parseAmount(cell(r, 'Rate'));
      if (code !== trip.cur && !(rate > 0)) rate = code === trip.tcur && trip.rate > 0 ? trip.rate : null;
      var probs = [];
      if (!d) probs.push('date not understood');
      if (a == null) probs.push('amount is not a number');
      if (!cname) probs.push('category is empty');
      if (!/^[A-Z]{3}$/.test(code)) probs.push('currency should be a 3-letter code');
      else if (rate == null) probs.push('no rate for ' + code);
      if (probs.length) { plan.errors.push('Row ' + line + ': ' + probs.join(', ') + '.'); plan.counts.bad++; continue; }
      var key = cname.toLowerCase(), cat = catBy[key] || null;
      if (!cat) plan.missing[key] = cname;
      var rec = { trip: tripId, d: d, cat: cat, catName: cname, a: a, cur: code, rate: rate,
        by: String(cell(r, 'Paid by')).trim(), 'for': cleanNames(cell(r, 'For')), mode: String(cell(r, 'Mode')).trim(), note: String(cell(r, 'Note')).trim(), pre: yes(cell(r, 'Prepaid')) ? 1 : 0 };
      if (!id) id = hashId('xl', [tripId, d, key, a, code, rec.by, rec.note].concat(rec['for'].length ? [rec['for'].join(',')] : []).join('|'));
      if (seen[id]) { plan.counts.same++; continue; }       // the same row twice in one file
      seen[id] = 1;
      cur = exp[id];
      if (cur && !cur.del && same(cur, rec, trip.cur)) { plan.counts.same++; continue; }
      plan.rows.push({ op: cur && !cur.del ? 'upd' : 'add', id: id, rec: rec });
      plan.counts[cur && !cur.del ? 'upd' : 'add']++;
    }
    return plan;
  }
  function same(e, r, homeCur) {
    var ec = e.cur || homeCur;
    return e.d === r.d && e.cat === r.cat && +e.a === +r.a && ec === r.cur && (ec === homeCur || +e.rate === +r.rate) &&
      (e.by || '') === r.by && expFor(e).join('|') === r['for'].join('|') && (e.mode || '') === r.mode && (e.note || '') === r.note && (e.pre ? 1 : 0) === r.pre;
  }
  /* Apply a plan. Unknown categories are added to the trip when addMissing is true, otherwise those rows are skipped. */
  function applyImport(data, tripId, plan, addMissing, now) {
    now = now || Date.now();
    var catBy = Object.create(null), done = 0, skipped = 0;
    tripCats(data, tripId).forEach(function (c) { catBy[c.name.trim().toLowerCase()] = c.id; });
    if (addMissing) {
      var o = tripCats(data, tripId).reduce(function (m, c) { return Math.max(m, c.o || 0); }, -1);
      Object.keys(plan.missing).forEach(function (k) {
        if (catBy[k]) return;
        var id = newId(); catBy[k] = id; data.cats.push({ id: id, trip: tripId, name: plan.missing[k], o: ++o, t: now });
      });
    }
    var exp = Object.create(null); data.exp.forEach(function (e) { exp[e.id] = e; });
    plan.rows.forEach(function (p) {
      if (p.op === 'del') { var x = exp[p.id]; if (x) { x.del = 1; x.t = now; done++; } return; }
      var cat = p.rec.cat || catBy[p.rec.catName.toLowerCase()];
      if (!cat) { skipped++; return; }
      var rec = { id: p.id, trip: tripId, d: p.rec.d, cat: cat, a: p.rec.a, cur: p.rec.cur, rate: p.rec.rate, by: p.rec.by, mode: p.rec.mode, note: p.rec.note, pre: p.rec.pre, t: now };
      if (p.rec['for'] && p.rec['for'].length) rec['for'] = p.rec['for'].slice();
      var old = exp[p.id];
      if (old) { Object.keys(old).forEach(function (k) { if (!(k in rec) && k !== 'rc') delete old[k]; }); Object.assign(old, rec); }
      else data.exp.push(rec);
      done++;
    });
    return { done: done, skipped: skipped };
  }

  /* ---------- sample trip with obviously fake figures ---------- */
  function sampleTrip(data, todayIso, now) {
    now = now || Date.now();
    todayIso = todayIso || isoToday();
    var start = addDays(todayIso, -2), end = addDays(todayIso, 3);
    var trip = newTrip(data, { name: 'Sample trip – Bangkok', dest: 'Bangkok, Thailand', start: start, end: end, n: 2, cur: 'INR', tcur: 'THB', rate: 2.5,
      status: 'ongoing', cap: 100000, people: ['Alex', 'Sam'], split: { mode: 'equal', w: {} } }, now);
    var c = {}; tripCats(data, trip.id).forEach(function (x) { c[x.name] = x.id; });
    function line(cat, amt, basis, cur, note) { data.lines.push({ id: newId(), trip: trip.id, cat: c[cat], amt: amt, basis: basis, cur: cur, note: note || '', t: now }); }
    line('Flights', 30000, 'person', 'INR', 'Return, booked early');
    line('Stay', 2000, 'day', 'THB', 'Hotel, one room');
    line('Food', 500, 'pday', 'THB', 'Sample figure');
    line('Local transport', 3000, 'total', 'THB');
    line('Activities', 5000, 'total', 'THB');
    line('Shopping', 10000, 'total', 'INR');
    line('Visa and insurance', 1000, 'person', 'INR');
    function ex(dOff, cat, a, cur, by, mode, note, pre) {
      data.exp.push({ id: newId(), trip: trip.id, d: addDays(todayIso, dOff), cat: c[cat], a: a, cur: cur, rate: cur === 'THB' ? 2.5 : 1, by: by, mode: mode, note: note, pre: pre ? 1 : 0, t: now });
    }
    ex(-30, 'Flights', 60000, 'INR', 'Alex', 'Card', 'Sample flights for two', true);
    ex(-20, 'Visa and insurance', 2000, 'INR', 'Sam', 'UPI', 'Sample insurance', true);
    ex(-20, 'Stay', 12000, 'THB', 'Alex', 'Card', 'Sample hotel, paid ahead', true);
    ex(-2, 'Local transport', 400, 'THB', 'Sam', 'Cash', 'Airport taxi');
    ex(-2, 'Food', 1000, 'THB', 'Alex', 'Cash', 'Dinner');
    ex(-1, 'Food', 1200, 'THB', 'Sam', 'Card', 'Lunch and dinner');
    ex(-1, 'Activities', 3000, 'THB', 'Alex', 'Card', 'Sample day tour');
    ex(0, 'Shopping', 4000, 'INR', 'Sam', 'Card', 'Sample souvenirs');
    ex(0, 'Food', 800, 'THB', 'Alex', 'Cash', 'Street food');
    data.exp.push({ id: newId(), trip: trip.id, d: todayIso, cat: c.Shopping, a: 1500, cur: 'THB', rate: 2.5, by: 'Alex', 'for': ['Alex'], mode: 'Card', note: 'Sample: Alex\'s own shirt (not split)', pre: 0, t: now });
    data.exp.push({ id: newId(), trip: trip.id, d: todayIso, cat: c.Shopping, a: 600, cur: 'THB', rate: 2.5, by: 'Alex', 'for': ['Sam'], mode: 'Cash', note: 'Sample: bought for Sam (Sam pays it back)', pre: 0, t: now });
    data.rec.push({ id: newId(), trip: trip.id, cat: c['Local transport'], a: 150, cur: 'THB', by: 'Sam', mode: 'Cash', note: 'Daily metro', t: now });
    var pass = addChkItem(data, trip.id, { grp: 'Documents', text: 'Passport valid for 6+ months' }, now);
    var visa = addChkItem(data, trip.id, { grp: 'Documents', text: 'Visa on arrival form filled' }, now);
    var hotel = addChkItem(data, trip.id, { grp: 'Bookings', text: 'Hotel booking confirmation', who: ['Alex'] }, now);
    addChkItem(data, trip.id, { grp: 'Money', text: 'Forex card loaded', who: ['Sam'], due: addDays(todayIso, -3) }, now);
    addChkItem(data, trip.id, { grp: 'Packing', text: 'Travel adapter' }, now);
    addChkItem(data, trip.id, { grp: 'Before leaving', text: 'Book a tuk-tuk tour', who: ['Alex'], due: addDays(todayIso, 2) }, now);
    setChkDone(data, trip.id, pass.id, 'Alex', 1, now); setChkDone(data, trip.id, pass.id, 'Sam', 1, now);
    setChkDone(data, trip.id, visa.id, 'Alex', 1, now); setChkDone(data, trip.id, hotel.id, 'Alex', 1, now);
    return trip;
  }

  var api = {
    SCHEMA: SCHEMA, DEFAULT_CATS: DEFAULT_CATS, BASES: BASES, STATUSES: STATUSES, COLLECTIONS: COLLECTIONS, EXP_COLS: EXP_COLS,
    emptyData: emptyData, normalise: normalise, isTripData: isTripData, newId: newId, hashId: hashId,
    parseAmount: parseAmount, merge: merge, isoToday: isoToday, isIso: isIso, daysBetween: daysBetween, addDays: addDays,
    isoToSerial: isoToSerial, serialToIso: serialToIso, parseDate: parseDate,
    live: live, byId: byId, getTrip: getTrip, liveTrips: liveTrips, tripCats: tripCats, tripLines: tripLines, tripExp: tripExp, tripRec: tripRec,
    tripDays: tripDays, travellers: travellers, multiplier: multiplier, rateOf: rateOf, lineTotal: lineTotal, lineHome: lineHome, expHome: expHome,
    elapsedDays: elapsedDays, summary: summary, perDay: perDay, shares: shares, cumulative: cumulative, settle: settle,
    cleanNames: cleanNames, expFor: expFor, expPayer: expPayer, forKind: forKind,
    newTrip: newTrip, duplicateTrip: duplicateTrip, deleteTrip: deleteTrip,
    recId: recId, recForDate: recForDate, recRecord: recRecord, applyRecurring: applyRecurring,
    exportRows: exportRows, planImport: planImport, applyImport: applyImport, sampleTrip: sampleTrip,
    CHK_GROUPS: CHK_GROUPS, CHK_STARTER: CHK_STARTER, chkPeople: chkPeople, chkGroups: chkGroups, tripChk: tripChk, chkAssignees: chkAssignees,
    chkDoneId: chkDoneId, chkIndex: chkIndex, chkIsDone: chkIsDone, setChkDone: setChkDone, addChkItem: addChkItem,
    addStarterChecklist: addStarterChecklist, chkSummary: chkSummary, renameChkPerson: renameChkPerson,
    tripFolderName: tripFolderName, tripsNeedingFolder: tripsNeedingFolder, tripsToRename: tripsToRename
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.TripCore = api;
})(typeof self !== 'undefined' ? self : this);
