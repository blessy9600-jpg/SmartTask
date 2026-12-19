/* ==========================================================================
   SmartTask - Calendar page
   --------------------------------------------------------------------------
   Month / Week / Day views. Click a date to see its tasks, use the + buttons
   to add a task on that date. Everything is built with plain JavaScript.
   ========================================================================== */
(function () {
  'use strict';
  const ST = window.ST;
  const { $, $$, esc, api, toast, parseISO, toISO, addDays, fmtTime, pad2 } = ST;

  const VIEW_KEY = 'smarttask-cal-view';
  const state = { view: 'month', cursor: null, selected: null, tasks: new Map() };

  const weekStart = () => (ST.prefs.week_start === 'sunday' ? 0 : 1);
  const startOfWeek = (d) => addDays(d, -((d.getDay() - weekStart() + 7) % 7));
  const shortTime = (t) => fmtTime(t).replace(':00', '');
  const longDate = (d) => d.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });

  function range() {
    const c = state.cursor;
    if (state.view === 'month') {
      const start = startOfWeek(new Date(c.getFullYear(), c.getMonth(), 1));
      return [start, addDays(start, 41)];
    }
    if (state.view === 'week') { const s = startOfWeek(c); return [s, addDays(s, 6)]; }
    return [c, c];
  }
  const inRange = (iso) => { const [a, b] = range(); return iso >= toISO(a) && iso <= toISO(b); };

  function title() {
    const c = state.cursor;
    if (state.view === 'month') return c.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (state.view === 'day') return longDate(c);
    const [a, b] = range();
    const sameMonth = a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear();
    if (sameMonth) return `${a.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${b.getDate()}, ${b.getFullYear()}`;
    const full = { month: 'short', day: 'numeric' };
    return `${a.toLocaleDateString(undefined, full)} – ${b.toLocaleDateString(undefined, full)}, ${b.getFullYear()}`;
  }

  /* ----------------------------------------------------------------- data */
  async function load() {
    const [a, b] = range();
    try {
      const r = await api('GET', `/api/tasks?from=${toISO(a)}&to=${toISO(b)}&sort=due_asc`);
      state.tasks = new Map();
      r.tasks.forEach((t) => {
        ST.cache.set(t.id, t);
        if (!state.tasks.has(t.due_date)) state.tasks.set(t.due_date, []);
        state.tasks.get(t.due_date).push(t);
      });
      render();
    } catch (err) {
      $('#calGrid').innerHTML = ST.errorState(err.message);
    }
  }

  /* --------------------------------------------------------------- render */
  const chip = (t) =>
    `<button type="button" class="cal-chip p-${esc(t.priority)}${t.status === 'completed' ? ' done' : ''}" data-task="${t.id}" title="${esc(t.title)}">` +
    `${t.due_time ? esc(shortTime(t.due_time)) + ' ' : ''}${esc(t.title)}</button>`;

  function renderMonth() {
    const [start] = range();
    const month = state.cursor.getMonth();
    let h = '<div class="cal-month" role="grid">';
    for (let i = 0; i < 7; i += 1) h += `<div class="cal-dow" role="columnheader">${addDays(start, i).toLocaleDateString(undefined, { weekday: 'short' })}</div>`;
    for (let i = 0; i < 42; i += 1) {
      const d = addDays(start, i), iso = toISO(d);
      const list = state.tasks.get(iso) || [];
      const shown = list.slice(0, 3), more = list.length - shown.length;
      const cls = ['cal-cell', d.getMonth() !== month ? 'other' : '', iso === ST.today ? 'today' : '', iso === state.selected ? 'selected' : ''].join(' ').replace(/\s+/g, ' ');
      h += `<div class="${cls}" data-date="${iso}" role="gridcell" tabindex="0" aria-label="${esc(longDate(d))}, ${list.length} tasks">` +
        `<span class="cal-daynum">${d.getDate()}</span>` +
        `<button type="button" class="cal-add" data-add="${iso}" aria-label="Add task on ${esc(longDate(d))}"><i class="fa-solid fa-plus"></i></button>` +
        `<div class="cal-chip-wrap">${shown.map(chip).join('')}</div>` +
        (more > 0 ? `<span class="cal-more">+${more} more</span>` : '') + '</div>';
    }
    return h + '</div>';
  }

  function renderWeek() {
    const [start] = range();
    let h = '<div class="cal-week">';
    for (let i = 0; i < 7; i += 1) {
      const d = addDays(start, i), iso = toISO(d);
      const list = state.tasks.get(iso) || [];
      h += `<div class="cal-col${iso === ST.today ? ' today' : ''}${iso === state.selected ? ' selected' : ''}" data-date="${iso}">` +
        `<div class="cal-col-head"><div><small>${d.toLocaleDateString(undefined, { weekday: 'short' })}</small><b>${d.getDate()}</b></div>` +
        `<span class="muted small">${list.length ? list.length + (list.length === 1 ? ' task' : ' tasks') : ''}</span></div>` +
        list.map((t) =>
          `<button type="button" class="cal-chip p-${esc(t.priority)}${t.status === 'completed' ? ' done' : ''}" data-task="${t.id}">${esc(t.title)}` +
          `<small>${t.due_time ? esc(shortTime(t.due_time)) : 'All day'}${t.category_name ? ' · ' + esc(t.category_name) : ''}</small></button>`).join('') +
        `<button type="button" class="cal-add-inline" data-add="${iso}"><i class="fa-solid fa-plus"></i> Add</button></div>`;
    }
    return h + '</div>';
  }

  function renderDay() {
    const iso = toISO(state.cursor);
    const list = state.tasks.get(iso) || [];
    const done = list.filter((t) => t.status === 'completed').length;
    return `<div class="cal-day-head"><div><h3>${esc(longDate(state.cursor))}</h3><p class="muted small">${list.length} ${list.length === 1 ? 'task' : 'tasks'}${list.length ? ` · ${done} completed` : ''}</p></div>` +
      `<button type="button" class="btn btn-soft btn-sm" data-add="${iso}"><i class="fa-solid fa-plus"></i> Add task on this day</button></div>` +
      '<div class="task-list" id="calDayList"></div>';
  }

  function renderPanel() {
    const d = parseISO(state.selected);
    const list = state.tasks.get(state.selected) || [];
    const done = list.filter((t) => t.status === 'completed').length;
    $('#calPanelTitle').textContent = d.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' });
    $('#calPanelSub').textContent = list.length ? `${list.length} ${list.length === 1 ? 'task' : 'tasks'} · ${done} completed` : 'Nothing scheduled';
    ST.renderTaskList($('#calPanelList'), list, {
      compact: true,
      empty: { icon: 'fa-calendar-plus', title: 'No tasks on this day', text: 'Use the Add button to schedule something.' },
    });
  }

  function render() {
    $('#calTitle').textContent = title();
    $$('#calViews button').forEach((b) => b.classList.toggle('active', b.dataset.view === state.view));
    $('#calLayout').classList.toggle('no-panel', state.view === 'day');
    const grid = $('#calGrid');
    if (state.view === 'month') grid.innerHTML = renderMonth();
    else if (state.view === 'week') grid.innerHTML = renderWeek();
    else {
      grid.innerHTML = renderDay();
      ST.renderTaskList($('#calDayList'), state.tasks.get(toISO(state.cursor)) || [], {
        empty: { icon: 'fa-calendar-plus', title: 'A free day', text: 'No tasks are scheduled for this day.' },
      });
    }
    if (state.view !== 'day') renderPanel();
  }

  /* ----------------------------------------------------------- navigation */
  function ensureSelection() {
    if (state.view === 'day') { state.selected = toISO(state.cursor); return; }
    if (state.view === 'month') {
      const c = state.cursor;
      const sel = parseISO(state.selected);
      if (sel.getMonth() === c.getMonth() && sel.getFullYear() === c.getFullYear()) return;
      const t = parseISO(ST.today);
      state.selected = (t.getMonth() === c.getMonth() && t.getFullYear() === c.getFullYear()) ? ST.today : toISO(new Date(c.getFullYear(), c.getMonth(), 1));
      return;
    }
    if (!inRange(state.selected)) state.selected = inRange(ST.today) ? ST.today : toISO(range()[0]);
  }
  function move(dir) {
    const c = state.cursor;
    if (state.view === 'month') state.cursor = new Date(c.getFullYear(), c.getMonth() + dir, 1);
    else if (state.view === 'week') state.cursor = addDays(c, 7 * dir);
    else state.cursor = addDays(c, dir);
    ensureSelection();
    load();
  }
  function setView(view) {
    state.view = view;
    try { localStorage.setItem(VIEW_KEY, view); } catch (e) { /* ignore */ }
    if (view === 'day') state.cursor = parseISO(state.selected);
    else if (view === 'month') { const s = parseISO(state.selected); state.cursor = new Date(s.getFullYear(), s.getMonth(), 1); }
    else state.cursor = parseISO(state.selected);
    ensureSelection();
    load();
  }
  function select(iso) {
    state.selected = iso;
    if (state.view === 'day') { state.cursor = parseISO(iso); load(); return; }
    if (state.view === 'month') {
      const d = parseISO(iso);
      if (d.getMonth() !== state.cursor.getMonth()) { state.cursor = new Date(d.getFullYear(), d.getMonth(), 1); load(); return; }
    }
    render();
  }
  const addOn = (iso) => ST.openTaskModal({ defaults: { due_date: iso } });

  /* ----------------------------------------------------------------- init */
  function init() {
    let saved = null;
    try { saved = localStorage.getItem(VIEW_KEY); } catch (e) { /* ignore */ }
    state.view = ['month', 'week', 'day'].includes(saved) ? saved : 'month';
    const today = parseISO(ST.today);
    state.selected = ST.today;
    state.cursor = state.view === 'month' ? new Date(today.getFullYear(), today.getMonth(), 1) : today;
    ST.pageDefaults = () => ({ due_date: state.selected });

    $('#calPrev').addEventListener('click', () => move(-1));
    $('#calNext').addEventListener('click', () => move(1));
    $('#calToday').addEventListener('click', () => {
      state.selected = ST.today;
      const t = parseISO(ST.today);
      state.cursor = state.view === 'month' ? new Date(t.getFullYear(), t.getMonth(), 1) : t;
      load();
    });
    $('#calViews').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-view]');
      if (b && b.dataset.view !== state.view) setView(b.dataset.view);
    });
    $('#calAddMain').addEventListener('click', () => addOn(state.selected));
    $('#calPanelAdd').addEventListener('click', () => addOn(state.selected));

    $('#calGrid').addEventListener('click', (e) => {
      const add = e.target.closest('[data-add]');
      if (add) { e.stopPropagation(); addOn(add.dataset.add); return; }
      const chipEl = e.target.closest('[data-task]');
      if (chipEl) {
        e.stopPropagation();
        const t = ST.cache.get(Number(chipEl.dataset.task));
        if (t) ST.openTaskModal({ task: t });
        return;
      }
      const cell = e.target.closest('[data-date]');
      if (cell) select(cell.dataset.date);
    });
    $('#calGrid').addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('cal-cell')) { e.preventDefault(); select(e.target.dataset.date); }
    });

    ST.onChange(load);
    load();
  }

  ST.pages.calendar = { init };
})();
