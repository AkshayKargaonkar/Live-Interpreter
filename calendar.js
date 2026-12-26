// Minimal iCalendar (.ics) reader for the "secret address in iCal format" feed that
// Google Calendar (and Outlook "publish calendar") provide. No sign-in needed.
// Handles time zones (TZID), all-day events, recurring events (RRULE with
// DAILY/WEEKLY/MONTHLY/YEARLY, INTERVAL, COUNT, UNTIL, BYDAY, BYMONTHDAY),
// EXDATE exclusions, moved/edited occurrences (RECURRENCE-ID) and cancellations.
'use strict';

const ICal = (() => {
  const DAY = 86400000;
  const WD = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

  function unfold(text) {
    return text.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  }

  function unescape(v) {
    return v.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');
  }

  function parseLine(line) {
    const i = line.indexOf(':');
    if (i < 0) return null;
    const head = line.slice(0, i), value = line.slice(i + 1);
    const [name, ...ps] = head.split(';');
    const params = {};
    ps.forEach((p) => { const j = p.indexOf('='); if (j > 0) params[p.slice(0, j).toUpperCase()] = p.slice(j + 1).replace(/^"|"$/g, ''); });
    return { name: name.toUpperCase(), params, value };
  }

  // ---- time zones ----
  const fmtCache = new Map();
  function tzFormatter(tz) {
    if (!fmtCache.has(tz)) {
      let f = null;
      try {
        f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
      } catch { f = null; }   // unknown zone name (e.g. Windows names) -> treat as local time
      fmtCache.set(tz, f);
    }
    return fmtCache.get(tz);
  }
  // Wall-clock parts of instant `ms` in zone `tz` (or local time if tz unknown).
  function partsIn(ms, tz) {
    const f = tz && tzFormatter(tz);
    if (!f) { const d = new Date(ms); return { y: d.getFullYear(), m: d.getMonth() + 1, d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() }; }
    const o = {};
    f.formatToParts(new Date(ms)).forEach((p) => { o[p.type] = +p.value; });
    return { y: o.year, m: o.month, d: o.day, h: o.hour % 24, mi: o.minute, s: o.second };
  }
  // Instant for wall-clock time `p` in zone `tz` (null tz = floating/local, 'UTC' = UTC).
  function toInstant(p, tz) {
    const naive = Date.UTC(p.y, p.m - 1, p.d, p.h || 0, p.mi || 0, p.s || 0);
    if (tz === 'UTC') return naive;
    if (!tz || !tzFormatter(tz)) return new Date(p.y, p.m - 1, p.d, p.h || 0, p.mi || 0, p.s || 0).getTime();
    let guess = naive;
    for (let i = 0; i < 3; i++) {
      const q = partsIn(guess, tz);
      const diff = Date.UTC(q.y, q.m - 1, q.d, q.h, q.mi, q.s) - naive;
      if (!diff) break;
      guess -= diff;
    }
    return guess;
  }

  function parseDate(prop) {
    if (!prop) return null;
    const v = prop.value.trim();
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?$/.exec(v);
    if (!m) return null;
    const p = { y: +m[1], m: +m[2], d: +m[3], h: +(m[4] || 0), mi: +(m[5] || 0), s: +(m[6] || 0) };
    const allDay = prop.params.VALUE === 'DATE' || !m[4];
    const tz = m[7] ? 'UTC' : (prop.params.TZID || null);
    return { p, tz: allDay ? null : tz, allDay, ms: toInstant(p, allDay ? null : tz) };
  }

  function parseDuration(v) {
    const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v || '');
    if (!m) return 0;
    const ms = ((+m[2] || 0) * 7 * DAY) + ((+m[3] || 0) * DAY) + ((+m[4] || 0) * 3600000) + ((+m[5] || 0) * 60000) + ((+m[6] || 0) * 1000);
    return m[1] === '-' ? -ms : ms;
  }

  function parseRRule(v) {
    const r = {};
    v.split(';').forEach((kv) => { const [k, val] = kv.split('='); if (k && val != null) r[k.toUpperCase()] = val; });
    return {
      freq: r.FREQ,
      interval: Math.max(1, +r.INTERVAL || 1),
      count: r.COUNT ? +r.COUNT : null,
      until: r.UNTIL ? parseDate({ value: r.UNTIL, params: {} }) : null,
      byday: r.BYDAY ? r.BYDAY.split(',').map((s) => { const m = /^([+-]?\d+)?(SU|MO|TU|WE|TH|FR|SA)$/.exec(s.trim()); return m ? { n: m[1] ? +m[1] : 0, wd: WD[m[2]] } : null; }).filter(Boolean) : null,
      bymonthday: r.BYMONTHDAY ? r.BYMONTHDAY.split(',').map(Number) : null,
      bymonth: r.BYMONTH ? r.BYMONTH.split(',').map(Number) : null,
    };
  }

  // ---- parse VEVENTs ----
  function parse(text) {
    const events = [];
    let ev = null;
    for (const raw of unfold(text)) {
      if (raw === 'BEGIN:VEVENT') { ev = { props: {}, exdates: [] }; continue; }
      if (raw === 'END:VEVENT') { if (ev) events.push(finish(ev)); ev = null; continue; }
      if (!ev) continue;
      const pl = parseLine(raw);
      if (!pl) continue;
      if (pl.name === 'EXDATE') {
        pl.value.split(',').forEach((v) => { const d = parseDate({ value: v, params: pl.params }); if (d) ev.exdates.push(d.ms); });
      } else if (!(pl.name in ev.props)) {
        ev.props[pl.name] = pl;
      }
    }
    return events.filter((e) => e && e.start);
  }

  function finish(ev) {
    const P = ev.props;
    const start = parseDate(P.DTSTART);
    if (!start) return null;
    let end = parseDate(P.DTEND);
    let durMs = end ? end.ms - start.ms : (P.DURATION ? parseDuration(P.DURATION.value) : (start.allDay ? DAY : 0));
    return {
      uid: P.UID ? P.UID.value : Math.random().toString(36).slice(2),
      title: P.SUMMARY ? unescape(P.SUMMARY.value) : '(No title)',
      description: P.DESCRIPTION ? unescape(P.DESCRIPTION.value) : '',
      location: P.LOCATION ? unescape(P.LOCATION.value) : '',
      status: P.STATUS ? P.STATUS.value.toUpperCase() : '',
      start, durMs,
      rrule: P.RRULE ? parseRRule(P.RRULE.value) : null,
      exdates: ev.exdates,
      recurrenceId: P['RECURRENCE-ID'] ? parseDate(P['RECURRENCE-ID']).ms : null,
    };
  }

  // ---- recurrence ----
  // Calendar math on wall-clock dates (kept in the event's own zone so a 10:00
  // weekly meeting stays at 10:00 across DST changes).
  const ymd = (y, m, d) => { const t = new Date(Date.UTC(y, m - 1, d)); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
  const weekday = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();

  function nthWeekdayOfMonth(y, m, wd, n) {
    const dim = daysInMonth(y, m);
    const all = [];
    for (let d = 1; d <= dim; d++) if (weekday(y, m, d) === wd) all.push(d);
    if (n > 0) return all[n - 1] || null;
    if (n < 0) return all[all.length + n] || null;
    return null;
  }

  // Candidate dates (wall-clock y/m/d) for one period starting at `base`.
  function periodDates(rule, base, startP) {
    const out = [];
    if (rule.freq === 'DAILY') {
      out.push(base);
    } else if (rule.freq === 'WEEKLY') {
      const days = rule.byday && rule.byday.length ? rule.byday.map((b) => b.wd) : [weekday(startP.y, startP.m, startP.d)];
      const wd0 = weekday(base.y, base.m, base.d);
      const monday = ymd(base.y, base.m, base.d - ((wd0 + 6) % 7));   // weeks start Monday (WKST default)
      days.forEach((wd) => out.push(ymd(monday.y, monday.m, monday.d + ((wd + 6) % 7))));
    } else if (rule.freq === 'MONTHLY') {
      if (rule.byday && rule.byday.length) {
        rule.byday.forEach((b) => {
          if (b.n) { const d = nthWeekdayOfMonth(base.y, base.m, b.wd, b.n); if (d) out.push({ y: base.y, m: base.m, d }); }
          else for (let d = 1; d <= daysInMonth(base.y, base.m); d++) if (weekday(base.y, base.m, d) === b.wd) out.push({ y: base.y, m: base.m, d });
        });
      } else {
        const mdays = rule.bymonthday || [startP.d];
        mdays.forEach((md) => { const dim = daysInMonth(base.y, base.m); const d = md < 0 ? dim + md + 1 : md; if (d >= 1 && d <= dim) out.push({ y: base.y, m: base.m, d }); });
      }
    } else if (rule.freq === 'YEARLY') {
      const months = rule.bymonth || [startP.m];
      months.forEach((m) => { if (startP.d <= daysInMonth(base.y, m)) out.push({ y: base.y, m, d: startP.d }); });
    }
    return out.sort((a, b) => Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d));
  }

  function nextPeriod(rule, base) {
    const n = rule.interval;
    if (rule.freq === 'DAILY') return ymd(base.y, base.m, base.d + n);
    if (rule.freq === 'WEEKLY') return ymd(base.y, base.m, base.d + 7 * n);
    if (rule.freq === 'MONTHLY') return { y: base.y + Math.floor((base.m - 1 + n) / 12), m: ((base.m - 1 + n) % 12) + 1, d: 1 };
    if (rule.freq === 'YEARLY') return { y: base.y + n, m: 1, d: 1 };
    return null;
  }

  function occurrences(ev, fromMs, toMs) {
    const out = [];
    const r = ev.rrule;
    if (!r || !['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'].includes(r.freq)) {
      if (ev.start.ms < toMs && ev.start.ms + ev.durMs > fromMs) out.push(ev.start.ms);
      return out;
    }
    const tz = ev.start.allDay ? null : ev.start.tz;
    const sp = ev.start.allDay ? ev.start.p : partsIn(ev.start.ms, tz && tz !== 'UTC' ? tz : (tz === 'UTC' ? 'UTC' : null));
    let base = r.freq === 'MONTHLY' ? { y: sp.y, m: sp.m, d: 1 } : r.freq === 'YEARLY' ? { y: sp.y, m: 1, d: 1 } : { y: sp.y, m: sp.m, d: sp.d };
    let count = 0;
    for (let guard = 0; guard < 4000; guard++) {
      for (const d of periodDates(r, base, sp)) {
        const ms = toInstant({ y: d.y, m: d.m, d: d.d, h: sp.h, mi: sp.mi, s: sp.s }, ev.start.allDay ? null : tz);
        if (ms < ev.start.ms) continue;
        if (r.until && ms > r.until.ms + (r.until.allDay ? DAY - 1 : 0)) return out;
        count++;
        if (r.count && count > r.count) return out;
        if (ms >= toMs) return out;
        if (ms + ev.durMs > fromMs && !ev.exdates.includes(ms)) out.push(ms);
      }
      base = nextPeriod(r, base);
      if (!base) break;
    }
    return out;
  }

  // Event instances overlapping [fromMs, toMs), sorted by start.
  function expand(events, fromMs, toMs) {
    const overrides = new Map();   // uid -> Set(original start ms)
    events.forEach((e) => { if (e.recurrenceId != null) { if (!overrides.has(e.uid)) overrides.set(e.uid, new Set()); overrides.get(e.uid).add(e.recurrenceId); } });
    const out = [];
    for (const e of events) {
      if (e.recurrenceId != null) {
        if (e.status !== 'CANCELLED' && e.start.ms < toMs && e.start.ms + e.durMs > fromMs) out.push(inst(e, e.start.ms));
        continue;
      }
      if (e.status === 'CANCELLED') continue;
      const moved = overrides.get(e.uid);
      for (const ms of occurrences(e, fromMs, toMs)) {
        if (moved && moved.has(ms)) continue;
        out.push(inst(e, ms));
      }
    }
    return out.sort((a, b) => a.start - b.start);
  }

  function inst(e, ms) {
    return { uid: e.uid, key: e.uid + '|' + ms, title: e.title, description: e.description, location: e.location, start: ms, end: ms + e.durMs, allDay: e.start.allDay };
  }

  // The event a meeting starting at `now` most likely belongs to.
  function match(instances, now) {
    const timed = instances.filter((i) => !i.allDay);
    const during = timed.filter((i) => i.start <= now && i.end > now).sort((a, b) => b.start - a.start);
    if (during.length) return during[0];
    const soon = timed.filter((i) => i.start > now && i.start - now <= 15 * 60000).sort((a, b) => a.start - b.start);
    if (soon.length) return soon[0];
    const just = timed.filter((i) => i.end <= now && now - i.end <= 10 * 60000).sort((a, b) => b.end - a.end);
    return just[0] || null;
  }

  return { parse, expand, match };
})();

if (typeof module !== 'undefined') module.exports = ICal;
