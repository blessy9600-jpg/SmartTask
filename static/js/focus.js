/* ==========================================================================
   SmartTask - Pomodoro timer & Focus mode
   --------------------------------------------------------------------------
   * One shared timer (focus / short break / long break)
   * State is saved in localStorage so it keeps running while you navigate
   * Finished focus sessions are saved to the database (productivity history)
   * The same timer is shown in: the focus-mode overlay, the top bar pill,
     and the Dashboard card.
   ========================================================================== */
(function () {
  'use strict';
  const ST = window.ST;
  const { $, $$, api, toast, esc } = ST;

  const KEY = 'smarttask-pomodoro';
  const CIRC = 2 * Math.PI * 106;           // length of the progress ring
  const baseTitle = document.title;
  const MODE_LABEL = { focus: 'Focus', short: 'Short break', long: 'Long break' };

  const num = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : d; };
  const defaults = () => ({ mode: 'focus', status: 'idle', endsAt: 0, remaining: 0, total: 0, taskId: null, cycle: 0 });
  function load() {
    try { return Object.assign(defaults(), JSON.parse(localStorage.getItem(KEY) || '{}')); }
    catch (e) { return defaults(); }
  }
  let state = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { /* private mode */ } };

  const modeSeconds = (mode) => ({
    focus: num(ST.prefs.focus_minutes, 25) * 60,
    short: num(ST.prefs.short_break_minutes, 5) * 60,
    long: num(ST.prefs.long_break_minutes, 15) * 60,
  }[mode]);

  function remainingNow() {
    if (state.status === 'running') return Math.max(0, Math.round((state.endsAt - Date.now()) / 1000));
    if (state.status === 'paused') return state.remaining;
    return modeSeconds(state.mode);
  }
  const totalNow = () => (state.status === 'idle' ? modeSeconds(state.mode) : state.total || modeSeconds(state.mode));
  const fmt = (s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;

  /* ------------------------------------------------------------- controls */
  function start() {
    if (state.status === 'running') return;
    if (state.status === 'idle') { state.total = modeSeconds(state.mode); state.remaining = state.total; }
    state.endsAt = Date.now() + state.remaining * 1000;
    state.status = 'running';
    save(); render();
  }
  function pause() {
    if (state.status !== 'running') return;
    state.remaining = remainingNow();
    state.status = 'paused';
    save(); render();
  }
  function toggle() { if (state.status === 'running') pause(); else start(); }
  function reset() { state.status = 'idle'; state.remaining = 0; save(); render(); }
  function setMode(mode) {
    if (!MODE_LABEL[mode]) return;
    state.mode = mode; state.status = 'idle'; state.remaining = 0;
    save(); render();
  }
  function skip() { setMode(state.mode === 'focus' ? 'short' : 'focus'); }

  function chime() {
    if (ST.prefs.sound_enabled === '0') return;
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      [880, 1109, 1319].forEach((freq, i) => {
        const osc = ctx.createOscillator(), gain = ctx.createGain();
        osc.type = 'sine'; osc.frequency.value = freq;
        osc.connect(gain); gain.connect(ctx.destination);
        const t = ctx.currentTime + i * 0.18;
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.25, t + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
        osc.start(t); osc.stop(t + 0.5);
      });
    } catch (e) { /* audio not available */ }
  }

  async function complete() {
    const wasFocus = state.mode === 'focus';
    const minutes = Math.max(1, Math.round((state.total || modeSeconds('focus')) / 60));
    state.status = 'idle'; state.remaining = 0;
    if (wasFocus) {
      state.cycle += 1;
      const every = num(ST.prefs.long_break_every, 4);
      state.mode = state.cycle % every === 0 ? 'long' : 'short';
    } else {
      state.mode = 'focus';
    }
    save(); render(); chime();

    if (wasFocus) {
      try {
        await api('POST', '/api/focus', { minutes });
        ST.notify(`Focus session complete (${minutes} min)`, `Great job! Time for a ${state.mode === 'long' ? 'long' : 'short'} break.`, { type: 'success', tag: 'pomodoro' });
        loadToday();
        window.dispatchEvent(new CustomEvent('focus:logged'));
      } catch (err) {
        toast(`Could not save the focus session: ${err.message}`, 'error');
      }
    } else {
      ST.notify('Break is over', 'Ready for the next focus session?', { type: 'info', tag: 'pomodoro' });
    }
    if (state.mode !== 'focus' && ST.prefs.auto_start_breaks === '1') start();
  }

  /* --------------------------------------------------------------- render */
  function render() {
    const rem = remainingNow();
    const total = totalNow();
    const timeText = fmt(rem);
    const elapsedPct = state.status === 'idle' ? 0 : Math.min(100, Math.max(0, ((total - rem) / total) * 100));
    const running = state.status === 'running';
    const paused = state.status === 'paused';
    const isFocus = state.mode === 'focus';

    const set = (sel, text) => { const el = $(sel); if (el && el.textContent !== text) el.textContent = text; };
    set('#focusTime', timeText);
    set('#focusLabel', running ? (isFocus ? 'Stay focused…' : 'Take a breather…') : paused ? 'Paused' : (isFocus ? 'Ready to focus' : 'Ready for a break'));
    const ring = $('#focusRing');
    if (ring) {
      ring.style.strokeDasharray = CIRC.toFixed(1);
      ring.style.strokeDashoffset = (CIRC * (state.status === 'idle' ? 0 : elapsedPct / 100)).toFixed(1);
    }
    $$('#focusTabs button').forEach((b) => b.classList.toggle('active', b.dataset.mode === state.mode));
    const label = running ? 'Pause' : paused ? 'Resume' : 'Start';
    const icon = running ? 'fa-pause' : 'fa-play';
    const tbtn = $('#focusToggle');
    if (tbtn) tbtn.innerHTML = `<i class="fa-solid ${icon}"></i> <span>${label}</span>`;

    // top bar pill
    const pill = $('#timerPill');
    if (pill) {
      pill.hidden = state.status === 'idle';
      pill.classList.toggle('paused', paused);
      set('#timerPillText', timeText);
    }
    // dashboard card
    if ($('#dashTime')) {
      set('#dashTime', timeText);
      set('#dashModeLabel', MODE_LABEL[state.mode]);
      const bar = $('#dashBar'); if (bar) bar.style.width = `${elapsedPct}%`;
      const dbtn = $('#dashToggle');
      if (dbtn) dbtn.innerHTML = `<i class="fa-solid ${icon}"></i> <span>${label}</span>`;
    }
    document.title = state.status === 'idle' ? baseTitle : `(${timeText}) ${MODE_LABEL[state.mode]} · SmartTask`;
  }

  setInterval(() => {
    if (state.status === 'running') {
      if (remainingNow() <= 0) complete(); else render();
    }
  }, 250);
  window.addEventListener('storage', (e) => { if (e.key === KEY) { state = load(); render(); } });

  /* ---------------------------------------------------- focus mode overlay */
  let tasks = [];
  let current = null;

  async function loadToday() {
    try {
      const r = await api('GET', '/api/focus');
      $('#focusPomos').textContent = r.today.pomodoros;
      $('#focusMins').textContent = r.today.focus_minutes;
    } catch (e) { /* not critical */ }
  }

  function renderCurrent() {
    const box = $('#focusCurrent');
    if (!current) { box.hidden = true; box.innerHTML = ''; return; }
    box.hidden = false;
    box.innerHTML = `<h4>${esc(current.title)}</h4>` +
      (current.subtasks.length ? '<div class="sub-items">' + current.subtasks.map((s) =>
        `<label class="sub-item${s.is_done ? ' done' : ''}"><input type="checkbox" data-fsub="${s.id}" ${s.is_done ? 'checked' : ''}><span>${esc(s.title)}</span></label>`).join('') + '</div>' : '') +
      '<button type="button" class="btn btn-sm" id="focusDone"><i class="fa-solid fa-check"></i> Mark task as done</button>';
  }

  async function loadFocusTasks() {
    const sel = $('#focusTaskSelect');
    try {
      const r = await api('GET', '/api/tasks?status=pending&sort=due_asc&limit=200');
      tasks = r.tasks;
      tasks.forEach((t) => ST.cache.set(t.id, t));
      const mine = tasks.filter((t) => t.in_my_day || t.due_date === ST.today);
      const rest = tasks.filter((t) => !(t.in_my_day || t.due_date === ST.today));
      const opts = (list) => list.map((t) => `<option value="${t.id}">${esc(t.title)}</option>`).join('');
      sel.innerHTML = '<option value="">No task selected</option>' +
        (mine.length ? `<optgroup label="My Day">${opts(mine)}</optgroup>` : '') +
        (rest.length ? `<optgroup label="Other tasks">${opts(rest)}</optgroup>` : '');
      const found = tasks.find((t) => t.id === state.taskId);
      current = found || null;
      sel.value = found ? String(found.id) : '';
      if (!found) { state.taskId = null; save(); }
      renderCurrent();
    } catch (e) { /* leave the list empty */ }
  }

  function openFocus() {
    $('#focusOverlay').hidden = false;
    document.body.classList.add('focus-open');
    render(); loadToday(); loadFocusTasks();
    setTimeout(() => $('#focusToggle').focus(), 40);
  }
  function closeFocus() {
    $('#focusOverlay').hidden = true;
    document.body.classList.remove('focus-open');
  }

  function init() {
    $('#focusBtn').addEventListener('click', openFocus);
    $('#timerPill').addEventListener('click', openFocus);
    $('#focusClose').addEventListener('click', closeFocus);
    $('#focusToggle').addEventListener('click', toggle);
    $('#focusReset').addEventListener('click', reset);
    $('#focusSkip').addEventListener('click', skip);
    $('#focusTabs').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-mode]');
      if (b) setMode(b.dataset.mode);
    });
    $('#focusTaskSelect').addEventListener('change', (e) => {
      const id = Number(e.target.value) || null;
      state.taskId = id; save();
      current = tasks.find((t) => t.id === id) || null;
      renderCurrent();
    });
    $('#focusCurrent').addEventListener('change', async (e) => {
      const box = e.target.closest('input[data-fsub]');
      if (!box || !current) return;
      try {
        const r = await api('PUT', `/api/subtasks/${box.dataset.fsub}`, { is_done: box.checked });
        current = r.task;
        tasks = tasks.map((t) => (t.id === current.id ? current : t));
        ST.cache.set(current.id, current);
      } catch (err) { toast(err.message, 'error'); }
      renderCurrent();
    });
    $('#focusCurrent').addEventListener('click', async (e) => {
      if (!e.target.closest('#focusDone') || !current) return;
      try {
        await api('POST', `/api/tasks/${current.id}/toggle`);
        toast(`Done: ${current.title}`, 'success');
        state.taskId = null; save();
        ST.changed();
        loadFocusTasks();
      } catch (err) { toast(err.message, 'error'); }
    });

    // dashboard card + My Day shortcut (only exist on some pages)
    const bind = (sel, fn) => { const el = $(sel); if (el) el.addEventListener('click', fn); };
    bind('#dashToggle', toggle);
    bind('#dashReset', reset);
    bind('#dashOpenFocus', openFocus);
    bind('#myDayFocusBtn', openFocus);

    // A timer that finished while the page was closed
    if (state.status === 'running' && remainingNow() <= 0) complete(); else render();
  }

  ST.ready.push(init);
  ST.openFocus = openFocus;
  ST.closeFocus = closeFocus;
  ST.chime = chime;
  ST.refreshTimer = render;
  ST.pomodoro = { toggle, reset, start, pause, setMode, skip, getState: () => ({ ...state }) };
})();
