/* ==========================================================================
   SmartTask - Smart reminders
   --------------------------------------------------------------------------
   * Polls /api/reminders every minute while a SmartTask tab is open
   * Upcoming-task reminders, overdue alerts and a daily summary
   * In-app toasts + (optional) browser notifications after permission
   * The bell menu in the top bar
   ========================================================================== */
(function () {
  'use strict';
  const ST = window.ST;
  const { $, esc, api, toast, fmtTime, relDay, pad2 } = ST;

  const NOTIFIED_KEY = 'smarttask-notified';
  const SUMMARY_KEY = 'smarttask-summary-date';
  let data = null;
  let notified = loadNotified();

  function loadNotified() {
    try {
      const o = JSON.parse(localStorage.getItem(NOTIFIED_KEY) || '{}');
      Object.keys(o).forEach((k) => { if (o[k] !== ST.today) delete o[k]; });   // forget yesterday
      return o;
    } catch (e) { return {}; }
  }
  const saveNotified = () => { try { localStorage.setItem(NOTIFIED_KEY, JSON.stringify(notified)); } catch (e) { /* ignore */ } };

  /* A toast, plus a system notification when the user enabled them. */
  function notify(title, body, opts = {}) {
    toast(title, opts.type || 'info', { detail: body, duration: 9000 });
    const s = ST.reminders || {};
    if (s.browser_notifications && 'Notification' in window && Notification.permission === 'granted') {
      try {
        const n = new Notification(title, { body, tag: opts.tag });
        n.onclick = () => { window.focus(); if (opts.url) location.href = opts.url; n.close(); };
      } catch (e) { /* some browsers only allow notifications from service workers */ }
    }
  }

  async function enableBrowserNotifications() {
    if (!('Notification' in window)) { toast('Your browser does not support notifications.', 'error'); return false; }
    let perm = Notification.permission;
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      toast('Notifications are blocked. Allow them in your browser\'s site settings and try again.', 'warning');
      return false;
    }
    try {
      const r = await api('PUT', '/api/reminder-settings', { browser_notifications: true });
      ST.reminders = r.settings;
      toast('Browser notifications enabled');
      renderBell();
      return true;
    } catch (err) { toast(err.message, 'error'); return false; }
  }

  function showSummary(summary) {
    const name = (ST.prefs.user_name || '').trim();
    const parts = [`${summary.due_today} due today`];
    if (summary.overdue) parts.push(`${summary.overdue} overdue`);
    parts.push(`${summary.completed_today}/${summary.goal} of today's goal done`);
    const top = summary.top_tasks.slice(0, 3).map((t) => t.title).join(' · ');
    notify(`Daily summary${name ? ' for ' + name : ''}`, parts.join(' · ') + (top ? `\n${top}` : ''), { type: 'info', tag: 'daily-summary', url: '/my-day' });
  }

  async function poll() {
    try { data = await api('GET', '/api/reminders'); } catch (e) { return; }
    ST.reminders = data.settings;
    [...data.upcoming, ...data.overdue, ...data.due_today].forEach((t) => ST.cache.set(t.id, t));
    renderBell();
    const s = data.settings;
    if (!s.enabled) return;

    data.upcoming.forEach((t) => {
      const key = `up:${t.id}:${t.due_date}:${t.due_time}`;
      if (notified[key]) return;
      notified[key] = ST.today;
      const when = t.minutes_left <= 1 ? 'now' : `in ${t.minutes_left} min`;
      notify(`Due ${when}: ${t.title}`, `${relDay(t.due_date)} at ${fmtTime(t.due_time)}`, { type: 'warning', tag: key, url: '/my-day' });
    });

    if (s.overdue_alerts) {
      const fresh = data.overdue.filter((t) => !notified[`od:${t.id}:${t.due_date}:${t.due_time}`]);
      if (fresh.length) {
        fresh.forEach((t) => { notified[`od:${t.id}:${t.due_date}:${t.due_time}`] = ST.today; });
        const title = fresh.length === 1 ? `Overdue: ${fresh[0].title}` : `${fresh.length} tasks are overdue`;
        const body = fresh.length === 1
          ? `This was due ${relDay(fresh[0].due_date)}${fresh[0].due_time ? ' at ' + fmtTime(fresh[0].due_time) : ''}`
          : fresh.slice(0, 3).map((t) => t.title).join(', ') + (fresh.length > 3 ? ` and ${fresh.length - 3} more` : '');
        notify(title, body, { type: 'error', tag: 'overdue', url: '/tasks?date=overdue&status=pending' });
      }
    }

    if (s.daily_summary) {
      const now = new Date();
      const hhmm = `${pad2(now.getHours())}:${pad2(now.getMinutes())}`;
      let last = null;
      try { last = localStorage.getItem(SUMMARY_KEY); } catch (e) { /* ignore */ }
      if (hhmm >= s.summary_time && last !== ST.today) {
        try { localStorage.setItem(SUMMARY_KEY, ST.today); } catch (e) { /* ignore */ }
        showSummary(data.summary);
      }
    }
    saveNotified();
  }

  /* -------------------------------------------------------------- bell menu */
  function renderBell() {
    if (!data) return;
    const seen = new Set();
    const groups = [];
    const add = (title, list, cls) => {
      const items = list.filter((t) => !seen.has(t.id));
      items.forEach((t) => seen.add(t.id));
      if (items.length) groups.push({ title, items, cls });
    };
    add('Overdue', data.overdue, 'overdue');
    add('Due soon', data.upcoming, '');
    add('Due today', data.due_today, '');

    const badge = $('#bellBadge');
    badge.textContent = seen.size > 99 ? '99+' : seen.size;
    badge.hidden = seen.size === 0;

    const list = $('#bellList');
    if (!groups.length) {
      list.innerHTML = '<div class="empty-state" style="padding:30px 16px"><div class="empty-icon" style="width:52px;height:52px;font-size:1.3rem"><i class="fa-solid fa-check"></i></div><h3>All caught up</h3><p class="muted small">Nothing is overdue or due today.</p></div>';
    } else {
      list.innerHTML = groups.map((g) =>
        `<div class="bell-group"><h5>${g.title}</h5>` + g.items.map((t) => {
          const due = t.due_date ? `${relDay(t.due_date)}${t.due_time ? ', ' + fmtTime(t.due_time) : ''}` : '';
          const pc = { high: 'var(--danger)', medium: 'var(--warning)', low: 'var(--success)' }[t.priority];
          return `<button type="button" class="bell-item ${g.cls}" data-id="${t.id}" style="--pc:${pc}"><span class="dot"></span><span><b>${esc(t.title)}</b><small>${esc(due)}</small></span></button>`;
        }).join('') + '</div>').join('');
    }

    const foot = $('#bellFoot');
    const nativeOn = ST.reminders.browser_notifications && 'Notification' in window && Notification.permission === 'granted';
    if (!nativeOn && 'Notification' in window) {
      foot.hidden = false;
      foot.innerHTML = '<button type="button" class="btn btn-soft btn-sm" id="bellEnable" style="width:100%"><i class="fa-regular fa-bell"></i> Enable browser notifications</button>';
    } else {
      foot.hidden = true;
    }
  }

  function closeBell() {
    $('#bellPanel').hidden = true;
    $('#bellBtn').setAttribute('aria-expanded', 'false');
  }

  function init() {
    const btn = $('#bellBtn'), panel = $('#bellPanel');
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = panel.hidden;
      panel.hidden = !open;
      btn.setAttribute('aria-expanded', String(open));
      if (open) poll();
    });
    document.addEventListener('click', (e) => { if (!panel.hidden && !e.target.closest('#bellWrap')) closeBell(); });
    panel.addEventListener('click', (e) => {
      if (e.target.closest('#bellEnable')) { enableBrowserNotifications(); return; }
      const item = e.target.closest('.bell-item');
      if (!item) return;
      const t = ST.cache.get(Number(item.dataset.id));
      closeBell();
      if (t) ST.openTaskModal({ task: t });
    });

    setTimeout(poll, 1200);
    setInterval(poll, 60000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
    ST.onChange(() => setTimeout(poll, 300));
  }

  ST.ready.push(init);
  ST.notify = notify;
  ST.closeBell = closeBell;
  ST.enableBrowserNotifications = enableBrowserNotifications;
  ST.pollReminders = poll;
})();
