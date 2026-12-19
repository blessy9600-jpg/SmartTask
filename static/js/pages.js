/* ==========================================================================
   SmartTask - page controllers
   --------------------------------------------------------------------------
   One controller per page, registered in ST.pages (see ST.start in main.js):
     tasks / myday / upcoming / important / completed   -> list pages
     dashboard   analytics   settings   trash
   (The calendar controller lives in calendar.js.)
   ========================================================================== */
(function () {
  'use strict';
  const ST = window.ST;
  const { $, $$, esc, api, toast, fmtTime, relDay, fmtMinutes, parseISO, pad2 } = ST;

  const skeleton = '<div class="skeleton-list"><div class="skeleton"></div><div class="skeleton"></div><div class="skeleton"></div></div>';
  const opt = (value, label, current) => `<option value="${esc(value)}"${String(current) === String(value) ? ' selected' : ''}>${esc(label)}</option>`;

  /* ====================================================== list pages ===== */
  const SORT_OPTIONS = [
    ['due_asc', 'Due date (soonest first)'], ['due_desc', 'Due date (latest first)'],
    ['priority_high', 'Priority (high → low)'], ['priority_low', 'Priority (low → high)'],
    ['created_new', 'Newest first'], ['created_old', 'Oldest first'], ['title_az', 'Title (A–Z)'],
  ];
  const DATE_OPTIONS = [
    ['', 'Any date'], ['overdue', 'Overdue'], ['today', 'Today'], ['tomorrow', 'Tomorrow'],
    ['week', 'Next 7 days'], ['month', 'Next 30 days'], ['nodate', 'No due date'],
  ];

  function initTaskListPage() {
    const root = $('#taskPage');
    if (!root) return;
    const d = root.dataset;
    const cfg = {
      view: d.view,
      filters: (d.filters || '').split(',').filter(Boolean),
      group: d.group || '',
      defaultStatus: d.defaultStatus || '',
      defaultSort: d.defaultSort || (d.view === 'completed' ? 'completed_new' : 'due_asc'),
      quick: d.quick,
      empty: { icon: d.emptyIcon, title: d.emptyTitle, text: d.emptyText },
    };
    const params = new URLSearchParams(location.search);
    const f = {
      search: params.get('search') || '',
      status: params.has('status') ? params.get('status') : cfg.defaultStatus,
      priority: params.get('priority') || '',
      category: params.get('category') || '',
      date: params.get('date') || '',
      sort: params.get('sort') || cfg.defaultSort,
    };
    const has = (name) => cfg.filters.includes(name);

    // ---- build the page: quick add + toolbar + list ----
    let html = '';
    if (cfg.quick !== undefined) {
      html += `<div class="quick-add-bar"><form class="quick-add" data-quick-add data-defaults="${esc(cfg.quick || '{}')}" autocomplete="off">` +
        '<i class="fa-solid fa-bolt"></i><input type="text" maxlength="200" placeholder=\'Quick add: "Submit report tomorrow 5pm !high #work"\' aria-label="Quick add task">' +
        '<button class="btn btn-primary btn-sm" type="submit">Add</button><div class="quick-preview" hidden></div></form></div>';
    }
    const sortOpts = (cfg.view === 'completed' ? [['completed_new', 'Recently completed'], ...SORT_OPTIONS] : SORT_OPTIONS);
    html += '<div class="card toolbar">';
    if (has('search')) html += `<div class="search-box"><i class="fa-solid fa-magnifying-glass"></i><input type="search" id="fSearch" placeholder="Search titles, notes, tags, subtasks…" maxlength="100" value="${esc(f.search)}" aria-label="Search tasks"></div>`;
    if (has('status')) html += `<select id="fStatus" aria-label="Filter by status">${[['', 'All statuses'], ['pending', 'Pending'], ['completed', 'Completed']].map((o) => opt(o[0], o[1], f.status)).join('')}</select>`;
    if (has('priority')) html += `<select id="fPriority" aria-label="Filter by priority">${[['', 'Any priority'], ['high', 'High'], ['medium', 'Medium'], ['low', 'Low']].map((o) => opt(o[0], o[1], f.priority)).join('')}</select>`;
    if (has('category')) html += `<select id="fCategory" aria-label="Filter by category">${opt('', 'All categories', f.category)}${ST.categories.map((c) => opt(c.id, c.name, f.category)).join('')}</select>`;
    if (has('date')) html += `<select id="fDate" aria-label="Filter by date">${DATE_OPTIONS.map((o) => opt(o[0], o[1], f.date)).join('')}</select>`;
    if (has('sort')) html += `<select id="fSort" aria-label="Sort tasks">${sortOpts.map((o) => opt(o[0], o[1], f.sort)).join('')}</select>`;
    html += '<button type="button" class="btn btn-ghost btn-sm" id="fReset" hidden><i class="fa-solid fa-rotate-left"></i> Reset</button></div>';
    html += '<div class="list-summary"><span id="listCount"></span><span id="listExtra"></span></div><div class="task-list" id="taskList"></div>';
    root.innerHTML = html;

    const list = $('#taskList');
    $$('[data-quick-add]', root).forEach(ST.initQuickAdd);

    const isDefault = () => !f.search && f.status === cfg.defaultStatus && !f.priority && !f.category && !f.date && f.sort === cfg.defaultSort;
    const syncUrl = () => {
      const q = new URLSearchParams();
      if (f.search) q.set('search', f.search);
      if (f.status !== cfg.defaultStatus) q.set('status', f.status);
      if (f.priority) q.set('priority', f.priority);
      if (f.category) q.set('category', f.category);
      if (f.date) q.set('date', f.date);
      if (f.sort !== cfg.defaultSort) q.set('sort', f.sort);
      history.replaceState(null, '', location.pathname + (q.toString() ? `?${q}` : ''));
      $('#fReset').hidden = isDefault();
    };

    let first = true, seq = 0;
    async function load() {
      const mine = ++seq;
      const q = new URLSearchParams({ view: cfg.view });
      if (f.search) q.set('search', f.search);
      if (f.status) q.set('status', f.status);
      if (f.priority) q.set('priority', f.priority);
      if (f.category) q.set('category_id', f.category);
      if (f.date) q.set('date_filter', f.date);
      q.set('sort', f.sort);
      if (first) list.innerHTML = skeleton;
      try {
        const r = await api('GET', `/api/tasks?${q}`);
        if (mine !== seq) return;
        const filtered = !isDefault();
        ST.renderTaskList(list, r.tasks, {
          groupBy: cfg.group, animate: first,
          empty: filtered ? { icon: 'fa-filter-circle-xmark', title: 'No matching tasks', text: 'Nothing fits these filters. Try changing or resetting them.' } : cfg.empty,
        });
        first = false;
        const n = r.tasks.length;
        const done = r.tasks.filter((t) => t.status === 'completed').length;
        $('#listCount').textContent = `${n} ${n === 1 ? 'task' : 'tasks'}`;
        $('#listExtra').textContent = n && cfg.view !== 'completed' && done ? `${done} completed` : '';
        if (cfg.onLoaded) cfg.onLoaded(r.tasks);
      } catch (err) {
        if (mine === seq) list.innerHTML = ST.errorState(err.message);
      }
    }

    // ---- wire up the filters ----
    let timer;
    const on = (id, key, delay) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener(delay ? 'input' : 'change', () => {
        f[key] = el.value.trim();
        clearTimeout(timer);
        timer = setTimeout(() => { syncUrl(); first = false; load(); }, delay || 0);
      });
    };
    on('#fSearch', 'search', 250); on('#fStatus', 'status'); on('#fPriority', 'priority');
    on('#fCategory', 'category'); on('#fDate', 'date'); on('#fSort', 'sort');
    $('#fReset').addEventListener('click', () => {
      Object.assign(f, { search: '', status: cfg.defaultStatus, priority: '', category: '', date: '', sort: cfg.defaultSort });
      if ($('#fSearch')) $('#fSearch').value = '';
      if ($('#fStatus')) $('#fStatus').value = f.status;
      if ($('#fPriority')) $('#fPriority').value = '';
      if ($('#fCategory')) $('#fCategory').value = '';
      if ($('#fDate')) $('#fDate').value = '';
      if ($('#fSort')) $('#fSort').value = f.sort;
      syncUrl(); load();
    });

    syncUrl();
    ST.onChange(load);
    load();
    return { cfg, load };
  }

  /* ------------------------------------------------- page-specific tweaks */
  ST.pages.tasks = { init() { initTaskListPage(); } };
  ST.pages.upcoming = { init() { initTaskListPage(); } };
  ST.pages.important = {
    init() { ST.pageDefaults = () => ({ is_starred: true }); initTaskListPage(); },
  };
  ST.pages.completed = {
    init() {
      initTaskListPage();
      $('#clearCompletedBtn').addEventListener('click', async () => {
        const ok = await ST.confirm({
          title: 'Clear all completed tasks?',
          message: 'They will be moved to Recently Deleted, where you can restore them for 30 days.',
          confirmText: 'Clear completed',
        });
        if (!ok) return;
        try { const r = await api('POST', '/api/tasks/clear-completed'); toast(r.message, 'info'); ST.changed(); }
        catch (err) { toast(err.message, 'error'); }
      });
    },
  };
  ST.pages.myday = {
    init() {
      ST.pageDefaults = () => ({ in_my_day: true });
      const today = parseISO(ST.today);
      $('#myDayHeading').textContent = `My Day · ${today.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}`;
      initTaskListPage();

      const updateProgress = (tasks) => {
        const total = tasks.length, done = tasks.filter((t) => t.status === 'completed').length;
        $('#dayProgressLabel').textContent = `${done} of ${total} done`;
        $('#dayProgressSub').textContent = total === 0 ? 'No tasks planned yet' : done === total ? 'Everything is done. Great work!' : `${total - done} left for today`;
        $('#dayProgressBar').style.width = total ? `${Math.round((done * 100) / total)}%` : '0%';
      };
      const loadSuggestions = async () => {
        try {
          const r = await api('GET', '/api/tasks?view=suggested&status=pending&sort=priority_high&limit=8');
          $('#suggestCard').hidden = r.tasks.length === 0;
          ST.renderTaskList($('#suggestList'), r.tasks, { empty: {} });
        } catch (e) { $('#suggestCard').hidden = true; }
      };
      const refresh = async () => {
        try {
          const r = await api('GET', '/api/tasks?view=myday&sort=due_asc');
          updateProgress(r.tasks);
        } catch (e) { /* the list itself shows the error */ }
        loadSuggestions();
      };
      ST.onChange(refresh);
      refresh();
    },
  };

  /* ====================================================== dashboard ===== */
  ST.pages.dashboard = {
    init() {
      ST.pageDefaults = () => ({});
      const greet = () => {
        const h = new Date().getHours();
        return h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
      };
      $('#heroDate').textContent = parseISO(ST.today).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' });

      const statCard = (i, { label, value, icon, tone, sub, extra = '' }) =>
        `<div class="stat-card" style="--tone:${tone};--i:${i}"><div class="stat-ico"><i class="fa-solid ${icon}"></i></div>` +
        `<div class="grow"><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-sub">${sub}</div>${extra}</div></div>`;

      function render(s) {
        $('#heroGreeting').textContent = `${greet()}, ${ST.prefs.user_name || 'there'}`;
        const bits = [];
        bits.push(s.due_today ? `You have ${s.due_today} ${s.due_today === 1 ? 'task' : 'tasks'} due today` : 'Nothing is due today');
        if (s.overdue) bits.push(`${s.overdue} ${s.overdue === 1 ? 'is' : 'are'} overdue`);
        $('#heroSub').textContent = bits.join(' and ') + '.';

        $('#statGrid').innerHTML = [
          { label: 'Total tasks', value: s.total, icon: 'fa-layer-group', tone: 'var(--accent)', sub: `${s.pending} still active` },
          { label: 'Completed', value: s.completed, icon: 'fa-circle-check', tone: 'var(--success)', sub: 'Tasks finished' },
          { label: 'Pending', value: s.pending, icon: 'fa-hourglass-half', tone: 'var(--info)', sub: 'Waiting to be done' },
          { label: 'Overdue', value: s.overdue, icon: 'fa-triangle-exclamation', tone: 'var(--danger)', sub: s.overdue ? 'Needs attention' : 'All on track' },
          { label: 'Due today', value: s.due_today, icon: 'fa-calendar-day', tone: 'var(--warning)', sub: s.due_today ? 'Let\'s get them done' : 'A free day' },
          { label: 'Completion', value: `${s.completion_pct}%`, icon: 'fa-chart-pie', tone: 'var(--accent-2)', sub: 'Overall progress',
            extra: `<div class="progress thin" style="margin-top:8px"><span style="width:${s.completion_pct}%"></span></div>` },
        ].map((c, i) => statCard(i, c)).join('');

        const t = s.today;
        $('#goalRing').style.setProperty('--p', t.goal_pct);
        $('#goalDone').textContent = t.completed;
        $('#goalOf').textContent = `of ${t.goal} tasks`;
        $('#streakNow').textContent = s.streak.current;
        $('#streakBest').textContent = s.streak.longest;
        $('#focusToday').textContent = t.focus_minutes;
        $('#goalInput').value = t.goal;
        $('#goalHint').textContent = t.completed >= t.goal ? 'Daily goal reached. Fantastic work!'
          : s.streak.current > 0 && !s.streak.done_today ? 'Complete a task today to keep your streak alive.'
          : `${t.goal - t.completed} more ${t.goal - t.completed === 1 ? 'task' : 'tasks'} to hit today's goal.`;

        ST.renderTaskList($('#todayList'), s.today_tasks, { compact: true, empty: { icon: 'fa-sun', title: 'Nothing planned for today', text: 'Add a task to My Day or set a due date for today.' } });
        ST.renderTaskList($('#recentList'), s.recent, { compact: true, empty: { icon: 'fa-clipboard-list', title: 'No tasks yet', text: 'Create your first task with the New Task button.' } });
        ST.renderTaskList($('#upNextList'), s.up_next, { compact: true, empty: { icon: 'fa-calendar-check', title: 'No deadlines ahead', text: 'Tasks with a due date will appear here.' } });
        if (window.SmartCharts) SmartCharts.weekly(s.week);
      }

      async function load() {
        try { render((await api('GET', '/api/stats/dashboard')).stats); }
        catch (err) { $('#statGrid').innerHTML = `<div class="card" style="grid-column:1/-1">${ST.errorState(err.message)}</div>`; }
      }

      $('#goalEditBtn').addEventListener('click', () => { const f = $('#goalForm'); f.hidden = !f.hidden; if (!f.hidden) $('#goalInput').focus(); });
      $('#goalForm').addEventListener('submit', async (e) => {
        e.preventDefault();
        const v = parseInt($('#goalInput').value, 10);
        if (!(v >= 1 && v <= 50)) { toast('Enter a goal between 1 and 50 tasks.', 'error'); return; }
        try { await ST.savePrefs({ daily_goal: v }); $('#goalForm').hidden = true; toast('Daily goal updated'); load(); }
        catch (err) { toast(err.message, 'error'); }
      });

      ST.onChange(load);
      window.addEventListener('focus:logged', load);
      load();
    },
  };

  /* ===================================================== analytics ===== */
  ST.pages.analytics = {
    init() {
      let range = 'week';
      let current = null;
      const unit = () => (range === 'week' ? 'week' : 'month');
      const delta = (cur, prev) => {
        if (!prev) return cur ? '<span class="stat-delta up">New activity</span>' : 'No data yet';
        const pct = Math.round(((cur - prev) / prev) * 100);
        const cls = pct > 0 ? 'up' : pct < 0 ? 'down' : '';
        return `<span class="stat-delta ${cls}">${pct > 0 ? '▲' : pct < 0 ? '▼' : '•'} ${Math.abs(pct)}%</span> vs previous ${unit()}`;
      };

      function insights(a) {
        const s = a.summary, out = [];
        const diff = s.completed - s.previous_completed;
        out.push(['fa-circle-check', `You completed <b>${s.completed}</b> ${s.completed === 1 ? 'task' : 'tasks'} in the last ${a.days} days` +
          (diff === 0 ? ', the same as the previous period.' : `, <b>${Math.abs(diff)}</b> ${diff > 0 ? 'more' : 'fewer'} than the previous period.`)]);
        if (s.best_day.count > 0) {
          const d = parseISO(s.best_day.date).toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
          out.push(['fa-trophy', `Your best day was <b>${esc(d)}</b> with <b>${s.best_day.count}</b> ${s.best_day.count === 1 ? 'task' : 'tasks'} completed.`]);
        }
        out.push(s.focus_minutes
          ? ['fa-stopwatch', `You focused for <b>${esc(fmtMinutes(s.focus_minutes))}</b> across <b>${s.pomodoros}</b> Pomodoro ${s.pomodoros === 1 ? 'session' : 'sessions'}.`]
          : ['fa-stopwatch', 'No focus sessions yet. Try the Pomodoro timer to build a deep-work habit.']);
        if (s.on_time_rate !== null) out.push(['fa-bullseye', `<b>${s.on_time_rate}%</b> of your completed tasks with a due date were finished on time.`]);
        out.push(a.streak.current > 0
          ? ['fa-fire', `You are on a <b>${a.streak.current}-day</b> streak (your best is ${a.streak.longest} days).`]
          : ['fa-fire', 'Complete a task today to start a new streak.']);
        if (a.status.overdue) out.push(['fa-triangle-exclamation', `<b>${a.status.overdue}</b> ${a.status.overdue === 1 ? 'task is' : 'tasks are'} overdue. Finish or reschedule them to stay on track.`]);
        const names = ['Mondays', 'Tuesdays', 'Wednesdays', 'Thursdays', 'Fridays', 'Saturdays', 'Sundays'];
        const max = Math.max(...a.weekday_totals);
        if (max > 0) out.push(['fa-calendar-week', `You are most productive on <b>${names[a.weekday_totals.indexOf(max)]}</b> overall.`]);
        return out.map(([icon, text]) => `<li><i class="fa-solid ${icon}"></i><span>${text}</span></li>`).join('');
      }

      function render(a) {
        current = a;
        const s = a.summary;
        const cards = [
          { label: `Completed (${unit()})`, value: s.completed, icon: 'fa-circle-check', tone: 'var(--success)', sub: delta(s.completed, s.previous_completed) },
          { label: 'Focus time', value: esc(fmtMinutes(s.focus_minutes)), icon: 'fa-stopwatch', tone: 'var(--warning)', sub: delta(s.focus_minutes, s.previous_focus_minutes) },
          { label: 'Average per day', value: s.avg_per_day, icon: 'fa-gauge-high', tone: 'var(--accent)', sub: 'Tasks completed' },
          { label: 'On-time rate', value: s.on_time_rate === null ? '—' : `${s.on_time_rate}%`, icon: 'fa-bullseye', tone: 'var(--info)', sub: 'Finished by the due time' },
          { label: 'Current streak', value: `${a.streak.current}<small style="font-size:.9rem;font-weight:600"> days</small>`, icon: 'fa-fire', tone: '#f97316', sub: `Best: ${a.streak.longest} days` },
          { label: 'Pomodoro sessions', value: s.pomodoros, icon: 'fa-hourglass-half', tone: 'var(--accent-2)', sub: `${s.created} tasks created` },
        ];
        $('#anStats').innerHTML = cards.map((c, i) =>
          `<div class="stat-card" style="--tone:${c.tone};--i:${i}"><div class="stat-ico"><i class="fa-solid ${c.icon}"></i></div>` +
          `<div class="grow"><div class="stat-label">${c.label}</div><div class="stat-value">${c.value}</div><div class="stat-sub">${c.sub}</div></div></div>`).join('');

        const fmtD = (iso) => parseISO(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
        const period = `${fmtD(a.period_start)} – ${fmtD(a.period_end)}`;
        $('#anPeriod').textContent = period;
        $('#anDailyTitle').textContent = range === 'week' ? 'Tasks completed per day (last 7 days)' : 'Tasks completed per day (last 30 days)';
        $('#reportTitle').textContent = range === 'week' ? 'Weekly report' : 'Monthly report';
        $('#reportPeriod').textContent = period;
        $('#reportInsights').innerHTML = insights(a);
        $('#reportTable tbody').innerHTML = a.series.slice().reverse().map((d) => {
          const day = parseISO(d.date).toLocaleDateString(undefined, { weekday: 'long' });
          return `<tr class="${d.date === ST.today ? 'today' : ''}"><td>${esc(fmtD(d.date))}</td><td>${day}</td><td class="num">${d.completed}</td><td class="num">${d.focus}</td><td class="num">${d.pomodoros}</td></tr>`;
        }).join('');
        if (window.SmartCharts) SmartCharts.analytics(a);
      }

      async function load() {
        try { render((await api('GET', `/api/stats/analytics?range=${range}`)).analytics); }
        catch (err) { $('#anStats').innerHTML = `<div class="card" style="grid-column:1/-1">${ST.errorState(err.message)}</div>`; }
      }

      $('#rangeTabs').addEventListener('click', (e) => {
        const b = e.target.closest('button[data-range]');
        if (!b || b.dataset.range === range) return;
        range = b.dataset.range;
        $$('#rangeTabs button').forEach((x) => x.classList.toggle('active', x === b));
        load();
      });
      $('#reportPrintBtn').addEventListener('click', () => window.print());
      $('#reportCsvBtn').addEventListener('click', () => {
        if (!current) return;
        const rows = [['Date', 'Day', 'Tasks completed', 'Focus minutes', 'Pomodoro sessions']];
        current.series.forEach((d) => rows.push([d.date, parseISO(d.date).toLocaleDateString('en-US', { weekday: 'long' }), d.completed, d.focus, d.pomodoros]));
        const blob = new Blob(['\ufeff' + rows.map((r) => r.join(',')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `smarttask-${range}ly-report-${ST.today}.csv`;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 1000);
        toast('Report downloaded');
      });
      ST.onChange(load);
      window.addEventListener('focus:logged', load);
      load();
    },
  };

  /* ====================================================== settings ===== */
  const CAT_ICONS = ['fa-folder', 'fa-star', 'fa-briefcase', 'fa-book', 'fa-house', 'fa-plane', 'fa-music', 'fa-dumbbell', 'fa-utensils',
    'fa-wallet', 'fa-code', 'fa-gamepad', 'fa-paw', 'fa-lightbulb', 'fa-car', 'fa-gift', 'fa-camera', 'fa-pen-nib', 'fa-laptop',
    'fa-seedling', 'fa-mug-hot', 'fa-heart'];
  const CAT_COLORS = ['#6366f1', '#8b5cf6', '#ec4899', '#ef4444', '#f97316', '#f59e0b', '#10b981', '#14b8a6', '#3b82f6', '#64748b'];

  ST.pages.settings = {
    init() {
      const P = ST.prefs;

      /* ---- profile ---- */
      const pf = $('#profileForm');
      pf.elements.user_name.value = P.user_name || '';
      pf.elements.user_email.value = P.user_email || '';
      pf.addEventListener('submit', async (e) => {
        e.preventDefault();
        ST.clearErrors(pf);
        const name = pf.elements.user_name.value.trim();
        if (!name) { ST.showErrors(pf, { user_name: 'Please enter your name.' }); return; }
        try {
          await ST.savePrefs({ user_name: name, user_email: pf.elements.user_email.value.trim() });
          $('#userName').textContent = ST.prefs.user_name;
          $('#userAvatar').textContent = ST.prefs.user_name.charAt(0).toUpperCase();
          const small = $('.user-meta small'); if (small) small.textContent = ST.prefs.user_email || 'Edit your profile';
          toast('Profile saved');
        } catch (err) {
          if (!ST.showErrors(pf, err.errors)) toast(err.message, 'error');
        }
      });

      /* ---- appearance ---- */
      $$('#themeSeg input').forEach((r) => {
        r.checked = r.value === P.theme;
        r.addEventListener('change', async () => {
          ST.applyTheme(r.value);
          try { await ST.savePrefs({ theme: r.value }); toast('Theme saved'); } catch (err) { toast(err.message, 'error'); }
        });
      });
      const markAccent = (a) => $$('#accentSwatches .swatch').forEach((b) => { b.classList.toggle('active', b.dataset.accent === a); b.setAttribute('aria-pressed', String(b.dataset.accent === a)); });
      markAccent(P.accent);
      $('#accentSwatches').addEventListener('click', async (e) => {
        const b = e.target.closest('.swatch');
        if (!b) return;
        ST.applyAccent(b.dataset.accent);
        markAccent(b.dataset.accent);
        try { await ST.savePrefs({ accent: b.dataset.accent }); toast('Colour theme saved'); } catch (err) { toast(err.message, 'error'); }
      });
      $('#apWeek').value = P.week_start;
      $('#apWeek').addEventListener('change', async (e) => {
        try { await ST.savePrefs({ week_start: e.target.value }); toast('Week start saved'); } catch (err) { toast(err.message, 'error'); }
      });

      /* ---- productivity ---- */
      const pr = $('#prodForm');
      ['daily_goal', 'focus_minutes', 'short_break_minutes', 'long_break_minutes', 'long_break_every'].forEach((k) => { pr.elements[k].value = P[k]; });
      pr.elements.auto_start_breaks.checked = P.auto_start_breaks === '1';
      pr.elements.sound_enabled.checked = P.sound_enabled !== '0';
      pr.addEventListener('submit', async (e) => {
        e.preventDefault();
        ST.clearErrors(pr);
        const body = {};
        const errs = {};
        const limits = { daily_goal: [1, 50], focus_minutes: [1, 180], short_break_minutes: [1, 60], long_break_minutes: [1, 90], long_break_every: [2, 10] };
        Object.entries(limits).forEach(([k, [lo, hi]]) => {
          const v = parseInt(pr.elements[k].value, 10);
          if (!(v >= lo && v <= hi)) errs[k] = `Enter a number between ${lo} and ${hi}.`; else body[k] = v;
        });
        if (Object.keys(errs).length) { ST.showErrors(pr, errs); return; }
        body.auto_start_breaks = pr.elements.auto_start_breaks.checked;
        body.sound_enabled = pr.elements.sound_enabled.checked;
        try {
          await ST.savePrefs(body);
          if (ST.refreshTimer) ST.refreshTimer();
          toast('Productivity settings saved');
        } catch (err) { if (!ST.showErrors(pr, err.errors)) toast(err.message, 'error'); }
      });

      /* ---- reminders ---- */
      const rm = $('#remForm');
      const R = ST.reminders;
      rm.elements.enabled.checked = !!R.enabled;
      rm.elements.overdue_alerts.checked = !!R.overdue_alerts;
      rm.elements.daily_summary.checked = !!R.daily_summary;
      rm.elements.browser_notifications.checked = !!R.browser_notifications;
      rm.elements.remind_before.value = String(R.remind_before);
      if (!rm.elements.remind_before.value) {
        rm.elements.remind_before.insertAdjacentHTML('beforeend', `<option value="${R.remind_before}">${R.remind_before} minutes</option>`);
        rm.elements.remind_before.value = String(R.remind_before);
      }
      rm.elements.summary_time.value = R.summary_time;
      const permText = () => {
        const el = $('#notifStatus');
        if (!('Notification' in window)) { el.textContent = 'Your browser does not support notifications.'; return; }
        const p = Notification.permission;
        el.textContent = p === 'granted' ? 'Permission granted. System notifications are allowed.'
          : p === 'denied' ? 'Blocked in your browser. Allow notifications for this site in the browser settings.'
          : 'Show system notifications (your browser will ask for permission).';
      };
      permText();
      rm.elements.browser_notifications.addEventListener('change', async (e) => {
        if (!e.target.checked) return;
        if (!('Notification' in window)) { e.target.checked = false; toast('Your browser does not support notifications.', 'error'); return; }
        let perm = Notification.permission;
        if (perm === 'default') perm = await Notification.requestPermission();
        permText();
        if (perm !== 'granted') { e.target.checked = false; toast('Notification permission was not granted.', 'warning'); }
      });
      rm.addEventListener('submit', async (e) => {
        e.preventDefault();
        ST.clearErrors(rm);
        try {
          const r = await api('PUT', '/api/reminder-settings', {
            enabled: rm.elements.enabled.checked, overdue_alerts: rm.elements.overdue_alerts.checked,
            daily_summary: rm.elements.daily_summary.checked, browser_notifications: rm.elements.browser_notifications.checked,
            remind_before: Number(rm.elements.remind_before.value), summary_time: rm.elements.summary_time.value,
          });
          ST.reminders = r.settings;
          try { localStorage.removeItem('smarttask-summary-date'); } catch (x) { /* ignore */ }
          toast('Reminder settings saved');
          if (ST.pollReminders) ST.pollReminders();
        } catch (err) { if (!ST.showErrors(rm, err.errors)) toast(err.message, 'error'); }
      });
      $('#testNotifBtn').addEventListener('click', () => {
        ST.notify('Test notification', 'Reminders are working. You will be notified before tasks are due.', { type: 'success', tag: 'test' });
      });

      /* ---- categories ---- */
      const catList = $('#catList');
      const catModal = $('#catModal'), catForm = $('#catForm');
      let editing = null, chosenIcon = 'fa-folder';

      function renderCats() {
        catList.innerHTML = ST.categories.map((c) =>
          `<div class="cat-row" data-id="${c.id}" style="--c:${esc(c.color)}"><div class="cat-ico"><i class="fa-solid ${esc(c.icon)}"></i></div>` +
          `<div class="grow"><b>${esc(c.name)}${c.is_default ? '<i class="fa-solid fa-lock lock" title="Default category"></i>' : ''}</b>` +
          `<span class="muted small">${c.pending_count} pending · ${c.completed_count} completed</span></div>` +
          (c.is_default ? '' : `<div class="actions"><button type="button" class="icon-btn sm" data-edit="${c.id}" aria-label="Edit ${esc(c.name)}" title="Edit"><i class="fa-solid fa-pen"></i></button>` +
            `<button type="button" class="icon-btn sm danger" data-del="${c.id}" aria-label="Delete ${esc(c.name)}" title="Delete"><i class="fa-regular fa-trash-can"></i></button></div>`) +
          '</div>').join('');
      }
      renderCats();
      ST.api('GET', '/api/categories').then((r) => { ST.categories = r.categories; renderCats(); }).catch(() => {});

      const markIcon = () => $$('#catIcons .icon-opt').forEach((b) => b.classList.toggle('active', b.dataset.icon === chosenIcon));
      $('#catIcons').innerHTML = CAT_ICONS.map((i) => `<button type="button" class="icon-opt" data-icon="${i}" aria-label="${i.replace('fa-', '')}"><i class="fa-solid ${i}"></i></button>`).join('');
      $('#catPresets').innerHTML = CAT_COLORS.map((c) => `<button type="button" class="swatch small" data-color="${c}" style="background:${c}" aria-label="Colour ${c}"><i class="fa-solid fa-check"></i></button>`).join('');
      const markColor = () => $$('#catPresets .swatch').forEach((b) => b.classList.toggle('active', b.dataset.color === $('#catColor').value.toLowerCase()));
      $('#catIcons').addEventListener('click', (e) => { const b = e.target.closest('.icon-opt'); if (b) { chosenIcon = b.dataset.icon; markIcon(); } });
      $('#catPresets').addEventListener('click', (e) => { const b = e.target.closest('.swatch'); if (b) { $('#catColor').value = b.dataset.color; markColor(); } });
      $('#catColor').addEventListener('input', markColor);

      function openCat(cat) {
        editing = cat || null;
        ST.clearErrors(catForm);
        $('#catModalTitle').textContent = cat ? 'Edit category' : 'New category';
        $('#catSaveText').textContent = cat ? 'Save changes' : 'Create';
        catForm.elements.name.value = cat ? cat.name : '';
        $('#catColor').value = cat ? cat.color : CAT_COLORS[Math.floor(Math.random() * CAT_COLORS.length)];
        chosenIcon = cat ? cat.icon : 'fa-folder';
        markIcon(); markColor();
        ST.openModal(catModal);
        setTimeout(() => catForm.elements.name.focus(), 40);
      }
      $('#catAddBtn').addEventListener('click', () => openCat(null));
      catList.addEventListener('click', async (e) => {
        const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
        if (ed) { openCat(ST.categories.find((c) => c.id === Number(ed.dataset.edit))); return; }
        if (!del) return;
        const cat = ST.categories.find((c) => c.id === Number(del.dataset.del));
        if (!cat) return;
        const ok = await ST.confirm({ title: `Delete "${cat.name}"?`, message: 'Tasks in this category will be moved to "Other". This cannot be undone.', confirmText: 'Delete category' });
        if (!ok) return;
        try {
          const r = await api('DELETE', `/api/categories/${cat.id}`);
          ST.categories = r.categories; renderCats(); ST.changed(); toast(r.message, 'info');
        } catch (err) { toast(err.message, 'error'); }
      });
      catForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        ST.clearErrors(catForm);
        const body = { name: catForm.elements.name.value.trim(), color: $('#catColor').value, icon: chosenIcon };
        if (!body.name) { ST.showErrors(catForm, { name: 'Please enter a category name.' }); return; }
        try {
          const r = editing ? await api('PUT', `/api/categories/${editing.id}`, body) : await api('POST', '/api/categories', body);
          ST.categories = r.categories; renderCats(); ST.closeModal(catModal); ST.changed(); toast(r.message);
        } catch (err) {
          if (!ST.showErrors(catForm, err.errors)) ST.showBanner(catForm, err.message);
        }
      });

      /* ---- data & backup ---- */
      $('#exportCsvBtn').addEventListener('click', () => toast('Exporting your tasks…', 'info'));
      $('#backupBtn').addEventListener('click', () => toast('Preparing your backup…', 'info'));
      const file = $('#restoreFile');
      $('#restoreBtn').addEventListener('click', () => file.click());
      file.addEventListener('change', async () => {
        const f = file.files[0];
        if (!f) return;
        $('#restoreName').textContent = f.name;
        const ok = await ST.confirm({
          title: 'Restore this backup?', message: 'All current tasks, categories, settings and history will be replaced by the contents of the backup file.',
          confirmText: 'Restore backup', danger: true, icon: 'fa-box-archive',
        });
        if (!ok) { file.value = ''; $('#restoreName').textContent = ''; return; }
        const fd = new FormData();
        fd.append('file', f);
        try {
          const r = await api('POST', '/api/restore', fd);
          toast(r.message, 'success');
          setTimeout(() => location.reload(), 1000);
        } catch (err) { toast(err.message, 'error'); }
        file.value = ''; $('#restoreName').textContent = '';
      });
      $('#sampleBtn').addEventListener('click', async () => {
        const ok = await ST.confirm({ title: 'Add sample tasks?', message: 'A set of example tasks will be added next to your own.', confirmText: 'Add samples', danger: false, icon: 'fa-wand-magic-sparkles' });
        if (!ok) return;
        try { const r = await api('POST', '/api/data/sample'); toast(r.message); ST.changed(); renderCatsFresh(); } catch (err) { toast(err.message, 'error'); }
      });
      $('#clearAllBtn').addEventListener('click', async () => {
        const ok = await ST.confirm({ title: 'Delete ALL tasks?', message: 'Every task, tag and productivity record will be permanently deleted. Consider downloading a backup first.', confirmText: 'Delete everything' });
        if (!ok) return;
        try { const r = await api('POST', '/api/data/clear'); toast(r.message, 'info'); ST.changed(); renderCatsFresh(); } catch (err) { toast(err.message, 'error'); }
      });
      function renderCatsFresh() {
        api('GET', '/api/categories').then((r) => { ST.categories = r.categories; renderCats(); }).catch(() => {});
      }

      /* ---- section highlight in the settings menu ---- */
      const links = $$('#settingsNav a');
      const sections = links.map((a) => $(a.getAttribute('href')));
      links.forEach((a) => a.addEventListener('click', () => { links.forEach((x) => x.classList.toggle('active', x === a)); }));
      if ('IntersectionObserver' in window) {
        const io = new IntersectionObserver((entries) => {
          entries.forEach((en) => {
            if (en.isIntersecting) links.forEach((a) => a.classList.toggle('active', a.getAttribute('href') === `#${en.target.id}`));
          });
        }, { rootMargin: '-20% 0px -65% 0px' });
        sections.forEach((s) => s && io.observe(s));
      }
      ST.onChange(renderCatsFresh);
    },
  };

  /* ======================================================== trash ===== */
  ST.pages.trash = {
    init() {
      const box = $('#trashList');
      async function load() {
        try {
          const r = await api('GET', '/api/trash');
          if (!r.tasks.length) {
            box.innerHTML = ST.emptyState({ icon: 'fa-trash-can', title: 'Recently Deleted is empty', text: 'Tasks you delete will stay here for 30 days so you can restore them.' });
            $('#emptyTrashBtn').hidden = true;
            return;
          }
          $('#emptyTrashBtn').hidden = false;
          box.innerHTML = r.tasks.map((t) => {
            const when = `${relDay(t.deleted_at.slice(0, 10))} at ${fmtTime(t.deleted_at.slice(11, 16))}`;
            const cat = t.category_name ? `<span class="chip" style="--c:${esc(t.category_color)}"><i class="fa-solid ${esc(t.category_icon)}"></i>${esc(t.category_name)}</span>` : '';
            return `<div class="trash-row" data-id="${t.id}"><div class="grow"><div class="task-title">${esc(t.title)}</div>` +
              `<div class="task-meta">${cat}<span class="meta"><i class="fa-regular fa-clock"></i>Deleted ${esc(when)}</span>` +
              `<span class="meta">${t.days_left} ${t.days_left === 1 ? 'day' : 'days'} left</span></div></div>` +
              `<button type="button" class="btn btn-soft btn-sm" data-restore="${t.id}"><i class="fa-solid fa-rotate-left"></i> Restore</button>` +
              `<button type="button" class="btn btn-danger-soft btn-sm" data-purge="${t.id}"><i class="fa-solid fa-xmark"></i> Delete forever</button></div>`;
          }).join('');
        } catch (err) { box.innerHTML = ST.errorState(err.message); }
      }
      box.addEventListener('click', async (e) => {
        const rs = e.target.closest('[data-restore]'), pg = e.target.closest('[data-purge]');
        try {
          if (rs) {
            await api('POST', `/api/tasks/${rs.dataset.restore}/restore`);
            toast('Task restored');
            ST.changed();
          } else if (pg) {
            const ok = await ST.confirm({ title: 'Delete this task forever?', message: 'This cannot be undone.', confirmText: 'Delete forever' });
            if (!ok) return;
            await api('DELETE', `/api/tasks/${pg.dataset.purge}/purge`);
            toast('Task permanently deleted', 'info');
            ST.changed();
          }
        } catch (err) { toast(err.message, 'error'); }
      });
      $('#emptyTrashBtn').addEventListener('click', async () => {
        const ok = await ST.confirm({ title: 'Empty Recently Deleted?', message: 'All tasks in the trash will be permanently deleted. This cannot be undone.', confirmText: 'Empty trash' });
        if (!ok) return;
        try { const r = await api('DELETE', '/api/trash'); toast(r.message, 'info'); ST.changed(); } catch (err) { toast(err.message, 'error'); }
      });
      ST.onChange(load);
      load();
    },
  };
})();
