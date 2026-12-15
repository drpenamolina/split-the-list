// My Beds without Google: the same server functions as Code.gs, run in the browser and saved
// in this browser's localStorage only. Nothing is sent anywhere. build.py inlines this file
// into mybeds.html before the My Beds script, so `google.script.run.fn()` calls land here.
// The rows keep Code.gs's column order, so the logic below follows Code.gs line by line.
(function () {
  "use strict";
  var KEY = "mybeds.local.v1";
  var TABS = {
    Active:    ['ID', 'Room', 'Admitted', 'Prechart', 'Note', 'Sign', 'Orders', 'Triage', 'Status', 'Highlight', 'D/C pending', 'Times'],
    Reminders: ['ID', 'Bed ID', 'Room', 'Reminder', 'Due', 'Done'],
    Archive:   ['Room', 'Admitted', 'Discharged', 'Triage', 'Status', 'Highlight', 'Bed ID', 'Checks', 'Deleted', 'Type'],
    History:   ['Date', 'Bed ID', 'Room', 'Prechart', 'Note', 'Sign', 'Orders'],
    Timers:    ['Date', 'Timer', 'Start', 'End', 'Minutes', 'Paused min', 'Patients', 'Laps'],
  };
  var TIMER_KEYS = { prechart: 'Prechart', note: 'Notes' }, TIMER_DAYS = 30;
  var HISTORY_DAYS = 7, PACE_DAYS = 7, PACE_GAP_MIN = 45, TIMES_COL = 12;
  var BED_KEYS = ['id', 'room', 'admitted', 'prechart', 'note', 'sign', 'orders', 'triage', 'status', 'highlight', 'dcPending', 'times'];
  var CHECK_KEYS = ['prechart', 'note', 'sign', 'orders'];
  var TRIAGE = ['OK', 'Medium', 'Red'];
  var TYPES = ['Discharged', 'Signed off'];
  var MODES = ['floor', 'consult'];

  // ---------- storage ----------
  function blank() { return { v: 1, Active: [], Reminders: [], Archive: [], History: [], Timers: [], props: {} }; }
  // Saves and backups from before the Timers tab get an empty one.
  function valid(db) {
    if (db && typeof db === 'object' && !db.Timers) db.Timers = [];
    return db && typeof db === 'object' && Object.keys(TABS).every(function (k) { return Array.isArray(db[k]); });
  }
  function load() {
    try { var db = JSON.parse(localStorage.getItem(KEY) || 'null'); if (valid(db)) { db.props = db.props || {}; return db; } } catch (e) {}
    return blank();
  }
  var db = load();
  function save() { localStorage.setItem(KEY, JSON.stringify(db)); }

  // Rows carry their "sheet row" (index + 2) in .row, like rows_() in Code.gs.
  function rows_(name) {
    return db[name].map(function (r, i) { var c = r.slice(); c.row = i + 2; return c; });
  }
  function append_(name, values) {
    var r = values.slice();
    while (r.length < TABS[name].length) r.push('');
    db[name].push(r);
  }
  function deleteRow_(name, row) { db[name].splice(row - 2, 1); }
  function findRow_(name, id) {
    var i = db[name].findIndex(function (x) { return String(x[0]) === id; });
    if (i < 0) throw new Error('Bed not found. Reload the page.');
    return i + 2;
  }
  function cell_(name, row, col) { return db[name][row - 2][col - 1]; }
  function set_(name, row, col, v) { db[name][row - 2][col - 1] = v; }
  function today_() {
    var d = new Date();
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function str_(v) { return String(v || ''); }
  function uid_() {
    var b = new Uint8Array(4); crypto.getRandomValues(b);
    return 'id' + Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  }
  function withLock_(fn) { fn(); save(); return getState(); }

  // ---------- reads ----------
  function getState() {
    var beds = rows_('Active').map(function (r) {
      var bed = {};
      BED_KEYS.forEach(function (k, i) { bed[k] = r[i]; });
      bed.id = String(bed.id);
      bed.room = String(bed.room);
      bed.admitted = str_(bed.admitted);
      CHECK_KEYS.forEach(function (k) { bed[k] = bed[k] === true; });
      bed.dcPending = bed.dcPending === true;
      bed.triage = TRIAGE.indexOf(bed.triage) >= 0 ? bed.triage : 'OK';
      bed.times = times_(bed.times);
      return bed;
    });
    var reminders = rows_('Reminders')
      .filter(function (r) { return r[5] !== true; })
      .map(function (r) { return { id: String(r[0]), bedId: String(r[1]), room: String(r[2]), text: r[3], due: str_(r[4]) }; });
    var day = db.props.day || today_();
    var mode = MODES.indexOf(db.props.mode) >= 0 ? db.props.mode : 'floor';
    return { today: today_(), day: day, mode: mode, beds: beds, reminders: reminders, history: history_(beds), pace: paceDays_(),
      timers: { run: timers_(), log: timerLog_(), now: Date.now() } };
  }
  function history_(beds) {
    var ids = {}; beds.forEach(function (b) { ids[b.id] = 1; });
    var out = {};
    rows_('History').forEach(function (r) {
      var id = String(r[1]);
      if (!ids[id]) return;
      var h = { date: str_(r[0]) };
      CHECK_KEYS.forEach(function (k, i) { h[k] = r[3 + i] === true; });
      (out[id] = out[id] || []).push(h);
    });
    Object.keys(out).forEach(function (id) {
      var list = out[id];
      list.sort(function (a, b) { return b.date.localeCompare(a.date); });
      list.length = Math.min(list.length, HISTORY_DAYS);
    });
    return out;
  }

  // ---------- writes (each returns fresh state) ----------
  function addBed(bed) {
    return withLock_(function () {
      var triage = TRIAGE.indexOf(bed.triage) >= 0 ? bed.triage : 'OK';
      append_('Active', [uid_(), String(bed.room).trim(), today_(), false, false, false, false,
        triage, bed.status || '', bed.highlight || '', false, '']);
    });
  }
  function setField(id, key, value) {
    if (CHECK_KEYS.indexOf(key) < 0) throw new Error('Unknown field: ' + key);
    return withLock_(function () {
      var row = findRow_('Active', id);
      set_('Active', row, BED_KEYS.indexOf(key) + 1, value === true);
      var t = times_(cell_('Active', row, TIMES_COL));
      if (value === true) t[key] = Date.now(); else delete t[key];
      set_('Active', row, TIMES_COL, JSON.stringify(t));
      var all = timers_(), col = BED_KEYS.indexOf(key);
      if (value === true && all[key] && db.Active.every(function (r) { return r[col] === true; })) {
        finishTimer_(all, key, Date.now());
        saveTimers_(all);
      }
    });
  }

  // ---------- timers (same as Code.gs) ----------
  function timers_() {
    try { var t = JSON.parse(db.props.timers || '{}'); return t && typeof t === 'object' ? t : {}; } catch (e) { return {}; }
  }
  function saveTimers_(all) { db.props.timers = JSON.stringify(all); }
  function timerOn_(t) { return !t.pauses.length || t.pauses[t.pauses.length - 1][1] != null; }
  function activeMs_(t, a, b) {
    var ms = b - a;
    t.pauses.forEach(function (pq) {
      var x = Math.max(pq[0], a), y = Math.min(pq[1] == null ? b : pq[1], b);
      if (y > x) ms -= y - x;
    });
    return Math.max(0, ms);
  }
  function timerLaps_(key, t, end) {
    var col = BED_KEYS.indexOf(key), marks = [];
    db.Active.forEach(function (r) {
      var m = Number(times_(r[TIMES_COL - 1])[key]);
      if (r[col] === true && m >= t.start && m <= end) marks.push({ room: String(r[1]), t: m });
    });
    marks.sort(function (a, b) { return a.t - b.t; });
    var prev = t.start;
    return marks.map(function (m) { var s = Math.round(activeMs_(t, prev, m.t) / 1000); prev = m.t; return [m.room, s]; });
  }
  function ymd_(ms) {
    var d = new Date(ms);
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function hm_(ms) { var d = new Date(ms); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function finishTimer_(all, key, end) {
    var t = all[key];
    if (!t) return;
    delete all[key];
    var laps = timerLaps_(key, t, end);
    if (!laps.length) return;
    var act = activeMs_(t, t.start, end);
    append_('Timers', [ymd_(t.start), TIMER_KEYS[key], hm_(t.start), hm_(end),
      Math.round(act / 6000) / 10, Math.round((end - t.start - act) / 6000) / 10, laps.length, JSON.stringify(laps)]);
  }
  function timerLog_() {
    var from = ymd_(Date.now() - TIMER_DAYS * 864e5), keyOf = { Prechart: 'prechart', Notes: 'note' };
    return db.Timers.map(function (r) {
      var laps = []; try { laps = JSON.parse(r[7] || '[]'); } catch (e) {}
      return { date: str_(r[0]), key: keyOf[r[1]] || 'prechart', min: Number(r[4]) || 0, pts: Number(r[6]) || 0, laps: laps };
    }).filter(function (x) { return x.date >= from && x.pts > 0; });
  }
  function timerStart(key) {
    if (!TIMER_KEYS[key]) throw new Error('Unknown timer: ' + key);
    return withLock_(function () {
      var all = timers_(), now = Date.now();
      Object.keys(all).forEach(function (k) { if (k !== key && timerOn_(all[k])) all[k].pauses.push([now, null]); });
      if (!all[key]) all[key] = { start: now, pauses: [] };
      else if (!timerOn_(all[key])) all[key].pauses[all[key].pauses.length - 1][1] = now;
      saveTimers_(all);
    });
  }
  function timerPause(key) {
    return withLock_(function () {
      var all = timers_();
      if (all[key] && timerOn_(all[key])) all[key].pauses.push([Date.now(), null]);
      saveTimers_(all);
    });
  }
  function timerStop(key) {
    return withLock_(function () { var all = timers_(); finishTimer_(all, key, Date.now()); saveTimers_(all); });
  }
  function times_(v) {
    try { var t = JSON.parse(v || '{}'); return t && typeof t === 'object' ? t : {}; } catch (e) { return {}; }
  }
  function paceOf_(marks) {
    marks.sort(function (a, b) { return a.t - b.t; });
    var out = {};
    for (var i = 1; i < marks.length; i++) {
      var g = (marks[i].t - marks[i - 1].t) / 60000;
      if (g <= 0 || g > PACE_GAP_MIN) continue;
      var s = out[marks[i].k] = out[marks[i].k] || [0, 0];
      s[0] += g; s[1]++;
    }
    return out;
  }
  function paceDays_() {
    try { return JSON.parse(db.props.pace || '[]'); } catch (e) { return []; }
  }
  function updateBed(id, f) {
    return withLock_(function () {
      var row = findRow_('Active', id);
      var triage = TRIAGE.indexOf(f.triage) >= 0 ? f.triage : 'OK';
      set_('Active', row, 2, String(f.room).trim());
      set_('Active', row, 8, triage);
      set_('Active', row, 9, f.status || '');
      set_('Active', row, 10, f.highlight || '');
    });
  }
  function setDcPending(id, value) {
    return withLock_(function () {
      set_('Active', findRow_('Active', id), BED_KEYS.indexOf('dcPending') + 1, value === true);
    });
  }
  function setMode(mode) {
    if (MODES.indexOf(mode) < 0) throw new Error('Unknown mode: ' + mode);
    return withLock_(function () { db.props.mode = mode; });
  }
  function discharge(id, type) {
    return withLock_(function () { archive_(id, false, TYPES.indexOf(type) >= 0 ? type : 'Discharged'); });
  }
  function archive_(id, deleted, type) {
    var row = findRow_('Active', id);
    var r = db.Active[row - 2];
    var checks = CHECK_KEYS.filter(function (k, i) { return r[3 + i] === true; }).join(',');
    append_('Archive', [String(r[1]), str_(r[2]), today_(), r[7], r[8], r[9], String(r[0]), checks, deleted, deleted ? '' : type]);
    deleteRow_('Active', row);
    dropReminders_(id);
  }
  function restoreBed(row, room, discharged, dcPending) {
    return withLock_(function () {
      var r = rows_('Archive').find(function (x) { return x.row === row; });
      if (!r || String(r[0]) !== room || str_(r[2]) !== discharged) {
        throw new Error('The Discharged list changed. Close it and try again.');
      }
      var checks = String(r[7] || '').split(',');
      append_('Active', [String(r[6] || '') || uid_(), String(r[0]), str_(r[1])]
        .concat(CHECK_KEYS.map(function (k) { return checks.indexOf(k) >= 0; }))
        .concat([TRIAGE.indexOf(r[3]) >= 0 ? r[3] : 'OK', String(r[4] || ''), String(r[5] || ''), dcPending === true, '']));
      deleteRow_('Archive', row);
    });
  }
  function deleteBed(id) { return withLock_(function () { archive_(id, true); }); }
  function getArchive() {
    return rows_('Archive').map(function (r) {
      return {
        room: String(r[0]), admitted: str_(r[1]), discharged: str_(r[2]),
        triage: String(r[3] || 'OK'), status: String(r[4] || ''), highlight: String(r[5] || ''),
        deleted: r[8] === true, type: TYPES.indexOf(r[9]) >= 0 ? r[9] : 'Discharged', row: r.row,
      };
    }).reverse();
  }
  function getCalendar() {
    var archive = rows_('Archive');
    var deleted = {}; archive.filter(function (r) { return r[8] === true; }).forEach(function (r) { deleted[String(r[6])] = 1; });
    var out = {};
    var add = function (date, id, room, done, dc) {
      var day = out[date] = out[date] || {};
      var prev = day[id] || {};
      day[id] = { room: room, done: done || prev.done === true, dc: dc || prev.dc || false };
    };
    var allDone = function (r) { return CHECK_KEYS.every(function (k, i) { return r[3 + i] === true; }); };
    rows_('History').forEach(function (r) {
      if (!deleted[String(r[1])]) add(str_(r[0]), String(r[1]), String(r[2]), allDone(r), false);
    });
    archive.filter(function (r) { return r[8] !== true; })
      .forEach(function (r) { add(str_(r[2]), String(r[6] || 'row' + r.row), String(r[0]), true, TYPES.indexOf(r[9]) >= 0 ? r[9] : 'Discharged'); });
    var day = db.props.day || today_();
    rows_('Active').forEach(function (r) { add(day, String(r[0]), String(r[1]), allDone(r), false); });
    return out;
  }
  function dropReminders_(id) {
    db.Reminders = db.Reminders.filter(function (x) { return !(String(x[1]) === id && x[5] !== true); });
  }
  function newDay() {
    return withLock_(function () {
      var day = db.props.day || today_();
      db.History = db.History.filter(function (x) { return str_(x[0]) !== day; });
      db.Active.forEach(function (r) {
        db.History.push([day, String(r[0]), String(r[1])].concat(CHECK_KEYS.map(function (k, i) { return r[3 + i] === true; })));
      });
      // History is only read for the last few days (checks) and the calendar: keep about a year.
      if (db.History.length > 20000) db.History = db.History.slice(-20000);
      var all = timers_();
      Object.keys(all).forEach(function (k) {
        var t = all[k];
        if (ymd_(t.start) === today_()) return;
        var last = Math.max.apply(null, [0].concat(db.Active.map(function (r) { return Number(times_(r[TIMES_COL - 1])[k]) || 0; })
          .filter(function (m) { return m >= t.start; })));
        if (last) finishTimer_(all, k, last); else delete all[k];
      });
      saveTimers_(all);
      var marks = [];
      db.Active.forEach(function (r) {
        var t = times_(r[TIMES_COL - 1]);
        Object.keys(t).forEach(function (k) { if (CHECK_KEYS.indexOf(k) >= 0) marks.push({ k: k, t: Number(t[k]) }); });
      });
      var pace = paceOf_(marks);
      if (Object.keys(pace).length) {
        var days = paceDays_().filter(function (x) { return x.d !== day; });
        days.push({ d: day, s: pace });
        db.props.pace = JSON.stringify(days.slice(-PACE_DAYS));
      }
      db.Active.forEach(function (r) { for (var i = 3; i < 7; i++) r[i] = false; r[TIMES_COL - 1] = ''; });
      db.props.day = today_();
    });
  }
  function addReminder(bedId, text, due) {
    return withLock_(function () {
      var row = findRow_('Active', bedId);
      append_('Reminders', [uid_(), bedId, String(cell_('Active', row, 2)), String(text).trim(), due, false]);
    });
  }
  function completeReminder(id) {
    return withLock_(function () {
      var r = db.Reminders.find(function (x) { return String(x[0]) === id; });
      if (r) r[5] = true;
    });
  }

  var API = { getState: getState, addBed: addBed, setField: setField, updateBed: updateBed, setDcPending: setDcPending,
    discharge: discharge, setMode: setMode, restoreBed: restoreBed, deleteBed: deleteBed, getArchive: getArchive, getCalendar: getCalendar,
    newDay: newDay, addReminder: addReminder, completeReminder: completeReminder,
    timerStart: timerStart, timerPause: timerPause, timerStop: timerStop };

  // google.script.run.withSuccessHandler(ok).withFailureHandler(fail).fn(args): answered a moment
  // later, like the real thing, so the page code runs unchanged.
  function runner() {
    var ok = null, fail = null, r = {
      withSuccessHandler: function (f) { ok = f; return r; },
      withFailureHandler: function (f) { fail = f; return r; },
    };
    Object.keys(API).forEach(function (name) {
      r[name] = function () {
        var args = arguments;
        setTimeout(function () {
          var out;
          try { out = API[name].apply(null, args); }
          catch (e) { if (fail) fail(e); return; }
          if (ok) ok(out);
        }, 0);
      };
    });
    return r;
  }
  window.google = { script: {} };
  Object.defineProperty(window.google.script, 'run', { get: runner });

  // ---------- backup file + notice ----------
  function backup() {
    var d = new Date(), fn = 'my-beds-backup-' + today_() + '.json';
    var url = URL.createObjectURL(new Blob([JSON.stringify(db)], { type: 'application/json' }));
    var a = document.createElement('a'); a.href = url; a.download = fn;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    db.props.backup = d.getTime(); save();
    note();
  }
  function restore(file) {
    file.text().then(function (t) {
      var x = null; try { x = JSON.parse(t); } catch (e) {}
      if (!valid(x)) { alert('That file is not a My Beds backup.'); return; }
      if (!confirm('Replace the beds on this browser with the ones in ' + file.name + '?')) return;
      x.props = x.props || {}; db = x; save(); location.reload();
    });
  }
  function note() {
    var el = document.getElementById('local-note');
    if (!el) return;
    var b = db.props.backup, s = b ? 'Last backup ' + new Date(b).toLocaleDateString() + '.' : 'No backup yet.';
    el.querySelector('.ln-b').textContent = s;
  }
  document.addEventListener('DOMContentLoaded', function () {
    var st = document.createElement('style');
    st.textContent = '#local-note{display:flex;flex-wrap:wrap;gap:6px 12px;align-items:center;font-size:12.5px;line-height:1.35;' +
      'background:#fff7e0;color:#5a4300;border:1px solid #e8d48a;border-radius:10px;padding:8px 12px;margin:0 0 12px}' +
      '#local-note span{flex:1;min-width:220px}#local-note button{font-size:12.5px;padding:5px 10px}' +
      '@media (prefers-color-scheme: dark){#local-note{background:#2d2610;color:#f0dc9a;border-color:#5a4a1a}}';
    document.head.appendChild(st);
    var bar = document.createElement('div');
    bar.id = 'local-note';
    bar.innerHTML = '<span>🔒 Saved only in this browser, on this device. Nothing is sent anywhere. ' +
      'Use room numbers and short notes: <b>no names, MRNs or dates of birth</b>. Use a device with a passcode. ' +
      '<i class="ln-b"></i></span>' +
      '<button type="button" id="ln-save">💾 Save backup</button><button type="button" id="ln-load">📂 Load backup</button>' +
      '<input type="file" id="ln-file" accept=".json,application/json" hidden>';
    var hdr = document.querySelector('header');
    hdr.parentNode.insertBefore(bar, hdr.nextSibling);
    document.getElementById('ln-save').onclick = backup;
    document.getElementById('ln-load').onclick = function () { document.getElementById('ln-file').click(); };
    document.getElementById('ln-file').onchange = function (e) { var f = e.target.files[0]; e.target.value = ''; if (f) restore(f); };
    note();
  });
})();
