/* ==========================================================================
   SmartTask - core JavaScript
   --------------------------------------------------------------------------
   Everything shared by all pages lives here:
     * helpers (dates, escaping, API calls)
     * toasts, confirm dialog, modals
     * task rendering + task actions (complete, star, edit, delete ...)
     * the New / Edit Task modal
     * quick-add (natural language) bar
     * theme, sidebar, keyboard shortcuts
   Other files:  focus.js (Pomodoro)  reminders.js  charts.js  calendar.js  pages.js
   ========================================================================== */
(function () {
  'use strict';

  const boot = window.SMARTTASK || {};
  const ST = (window.ST = window.SmartTask = {
    today: boot.today,
    prefs: boot.prefs || {},
    categories: boot.categories || [],
    reminders: boot.reminders || {},
    counts: boot.counts || {},
    cache: new Map(),          // id -> task (filled whenever lists are rendered)
    expanded: new Set(),       // ids of task rows whose details are open
    pageDefaults: () => ({}),  // pages can change what "New Task" pre-fills
    pages: {},                 // page controllers (see pages.js)
    ready: [],                 // init callbacks from other files
  });

  /* ---------------------------------------------------------------- helpers */
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ESC[c]);
  const cap = (s) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : '');
  const pad2 = (n) => String(n).padStart(2, '0');

  function parseISO(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
  function toISO(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function dayDiff(a, b) { return Math.round((parseISO(b) - parseISO(a)) / 86400000); }
  function fmtTime(t) {
    if (!t) return '';
    let [h, m] = t.split(':').map(Number);
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    return `${h}:${pad2(m)} ${ap}`;
  }
  function fmtDateShort(iso) {
    const d = parseISO(iso);
    const opts = { weekday: 'short', month: 'short', day: 'numeric' };
    if (d.getFullYear() !== parseISO(ST.today).getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts);
  }
  function relDay(iso) {
    const n = dayDiff(ST.today, iso);
    if (n === 0) return 'Today';
    if (n === 1) return 'Tomorrow';
    if (n === -1) return 'Yesterday';
    return fmtDateShort(iso);
  }
  function fmtMinutes(min) {
    min = Math.round(min || 0);
    if (min < 60) return `${min} min`;
    const h = Math.floor(min / 60), m = min % 60;
    return m ? `${h}h ${m}m` : `${h}h`;
  }

  /* -------------------------------------------------------------------- API */
  class ApiError extends Error {
    constructor(message, status, errors) { super(message); this.status = status; this.errors = errors || {}; }
  }
  async function api(method, url, body) {
    const init = { method, headers: { 'X-Requested-With': 'SmartTask' } };
    if (body instanceof FormData) {
      init.body = body;
    } else if (body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    let res;
    try { res = await fetch(url, init); }
    catch (e) { throw new ApiError('Cannot reach the server. Is SmartTask still running?', 0); }
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || (data && data.ok === false)) {
      throw new ApiError((data && data.error) || `Request failed (${res.status})`, res.status, data && data.errors);
    }
    return data || {};
  }

  /* ----------------------------------------------------------------- toasts */
  function toast(message, type = 'success', opts = {}) {
    const box = $('#toasts');
    if (!box) return { dismiss() {} };
    const icons = { success: 'fa-circle-check', error: 'fa-circle-exclamation', info: 'fa-circle-info', warning: 'fa-triangle-exclamation' };
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.setAttribute('role', type === 'error' ? 'alert' : 'status');
    el.innerHTML = `<i class="fa-solid ${icons[type] || icons.info} t-ico"></i>` +
      `<div class="t-msg">${esc(message)}${opts.detail ? `<small>${esc(opts.detail)}</small>` : ''}</div>`;
    let timer;
    const dismiss = () => {
      clearTimeout(timer);
      if (!el.isConnected) return;
      el.classList.add('out');
      setTimeout(() => el.remove(), 250);
    };
    if (opts.action) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 't-action'; b.textContent = opts.action.label;
      b.addEventListener('click', () => { dismiss(); opts.action.onClick(); });
      el.appendChild(b);
    }
    const close = document.createElement('button');
    close.type = 'button'; close.className = 't-close'; close.setAttribute('aria-label', 'Dismiss');
    close.innerHTML = '<i class="fa-solid fa-xmark"></i>';
    close.addEventListener('click', dismiss);
    el.appendChild(close);
    box.appendChild(el);
    while (box.children.length > 4) box.firstElementChild.remove();
    timer = setTimeout(dismiss, opts.duration || (opts.action ? 7000 : type === 'error' ? 6500 : 3800));
    return { dismiss };
  }

  /* ----------------------------------------------------------------- modals */
  const modalStack = [];
  function syncBodyLock() {
    const lock = modalStack.length > 0 || !$('#focusOverlay').hidden;
    document.body.classList.toggle('modal-open', lock);
  }
  function openModal(el) {
    if (!el.hidden) return;
    el.hidden = false;
    modalStack.push(el);
    syncBodyLock();
  }
  function closeModal(el) {
    if (el.hidden) return;
    el.hidden = true;
    const i = modalStack.indexOf(el);
    if (i >= 0) modalStack.splice(i, 1);
    syncBodyLock();
    if (typeof el._onClose === 'function') { const f = el._onClose; el._onClose = null; f(); }
  }
  document.addEventListener('click', (e) => {
    const closer = e.target.closest('[data-close]');
    if (closer) { const m = closer.closest('.modal'); if (m) closeModal(m); }
  });

  function confirmDialog({ title = 'Are you sure?', message = '', confirmText = 'Confirm', danger = true, icon = 'fa-triangle-exclamation' } = {}) {
    return new Promise((resolve) => {
      const m = $('#confirmModal'), ok = $('#confirmOk'), cancel = $('#confirmCancel');
      $('#confirmTitle').textContent = title;
      $('#confirmMessage').textContent = message;
      ok.textContent = confirmText;
      ok.className = `btn ${danger ? 'btn-danger' : 'btn-primary'}`;
      const ico = $('#confirmIcon');
      ico.className = `confirm-icon${danger ? '' : ' info'}`;
      ico.innerHTML = `<i class="fa-solid ${icon}"></i>`;
      let settled = false;
      const finish = (v) => { if (settled) return; settled = true; m._onClose = null; closeModal(m); resolve(v); };
      m._onClose = () => { if (!settled) { settled = true; resolve(false); } };
      ok.onclick = () => finish(true);
      cancel.onclick = () => finish(false);
      openModal(m);
      setTimeout(() => cancel.focus(), 30);
    });
  }

  /* ------------------------------------------------------------ field errors */
  function clearErrors(form) {
    $$('.field-error', form).forEach((el) => { el.textContent = ''; });
    $$('.field.invalid', form).forEach((el) => el.classList.remove('invalid'));
    const banner = $('.form-error', form);
    if (banner) banner.hidden = true;
  }
  function showErrors(form, errors) {
    let first = null;
    Object.entries(errors || {}).forEach(([name, msg]) => {
      const slot = $(`.field-error[data-error="${name}"]`, form);
      if (!slot) return;
      slot.textContent = msg;
      const field = slot.closest('.field');
      if (field) field.classList.add('invalid');
      if (!first && field) first = field;
    });
    if (first) {
      const input = $('input, select, textarea', first);
      if (input) input.focus();
    }
    return !!first;
  }
  function showBanner(form, message) {
    const banner = $('.form-error', form);
    if (!banner) return;
    banner.textContent = message;
    banner.hidden = false;
  }
  document.addEventListener('input', (e) => {
    const field = e.target.closest && e.target.closest('.field.invalid');
    if (field) {
      field.classList.remove('invalid');
      const slot = $('.field-error', field);
      if (slot) slot.textContent = '';
    }
  });

  /* ------------------------------------------------------------ task render */
  function dueInfo(t) {
    if (!t.due_date) return null;
    const diff = dayDiff(ST.today, t.due_date);
    let label = relDay(t.due_date);
    if (t.due_time) label += `, ${fmtTime(t.due_time)}`;
    let cls = '';
    if (t.is_overdue) { cls = 'overdue'; label = `Overdue · ${label}`; }
    else if (diff === 0 && t.status === 'pending') cls = 'today';
    return { label, cls };
  }
  const RECUR = { daily: 'Daily', weekdays: 'Weekdays', weekly: 'Weekly', monthly: 'Monthly' };

  function renderDetails(t) {
    let h = '<div class="task-details">';
    if (t.description) h += `<div class="desc">${esc(t.description)}</div>`;
    if (t.notes) h += `<div class="notes"><b>Notes</b>${esc(t.notes)}</div>`;
    if (t.subtasks.length) {
      h += '<div class="sub-items">' + t.subtasks.map((s) =>
        `<div class="sub-item${s.is_done ? ' done' : ''}" data-sub="${s.id}">` +
        `<input type="checkbox" data-action="sub-toggle" ${s.is_done ? 'checked' : ''} aria-label="Mark subtask done">` +
        `<span>${esc(s.title)}</span>` +
        `<button type="button" data-action="sub-delete" aria-label="Delete subtask"><i class="fa-solid fa-xmark"></i></button></div>`
      ).join('') + '</div>';
    }
    if (t.tags.length) h += `<div class="task-meta" style="margin:0 0 10px">${t.tags.map((g) => `<span class="tag">#${esc(g)}</span>`).join('')}</div>`;
    if (!t.description && !t.notes && !t.subtasks.length) h += '<p class="muted small" style="margin-bottom:8px">No extra details yet. Add a subtask below or edit the task to add notes.</p>';
    h += '<form class="sub-quick" data-action="sub-add"><input type="text" maxlength="120" placeholder="Add a subtask…" aria-label="New subtask">' +
         '<button class="btn btn-soft btn-sm" type="submit" aria-label="Add subtask"><i class="fa-solid fa-plus"></i></button></form></div>';
    return h;
  }

  function renderTask(t, o = {}) {
    const compact = !!o.compact;
    const done = t.status === 'completed';
    const expanded = !compact && ST.expanded.has(t.id);
    const due = dueInfo(t);
    const meta = [];
    if (due) meta.push(`<span class="meta ${due.cls}"><i class="fa-regular fa-calendar"></i>${esc(due.label)}</span>`);
    meta.push(`<span class="badge prio-${esc(t.priority)}">${cap(esc(t.priority))}</span>`);
    if (!compact && t.category_name) {
      meta.push(`<span class="chip" style="--c:${esc(t.category_color)}"><i class="fa-solid ${esc(t.category_icon)}"></i>${esc(t.category_name)}</span>`);
    }
    if (t.subtasks_total) meta.push(`<span class="meta" title="Subtasks done"><i class="fa-solid fa-list-check"></i>${t.subtasks_done}/${t.subtasks_total}</span>`);
    if (t.recurrence !== 'none') meta.push(`<span class="meta" title="Repeats"><i class="fa-solid fa-repeat"></i>${RECUR[t.recurrence] || ''}</span>`);
    if (t.notes) meta.push('<span class="meta" title="Has notes"><i class="fa-regular fa-note-sticky"></i></span>');
    if (!compact) {
      t.tags.slice(0, 3).forEach((g) => meta.push(`<span class="tag">#${esc(g)}</span>`));
      if (t.tags.length > 3) meta.push(`<span class="tag">+${t.tags.length - 3}</span>`);
    }
    const actions = compact ? '' :
      `<div class="task-actions">` +
      `<button type="button" class="icon-btn sm${t.is_starred ? ' on' : ''}" data-action="star" title="${t.is_starred ? 'Remove from important' : 'Mark as important'}" aria-label="Toggle important" aria-pressed="${t.is_starred}"><i class="${t.is_starred ? 'fa-solid' : 'fa-regular'} fa-star"></i></button>` +
      `<button type="button" class="icon-btn sm${t.in_my_day ? ' on-day' : ''}" data-action="myday" title="${t.in_my_day ? 'Remove from My Day' : 'Add to My Day'}" aria-label="Toggle My Day" aria-pressed="${t.in_my_day}"><i class="fa-solid fa-sun"></i></button>` +
      `<button type="button" class="icon-btn sm" data-action="edit" title="Edit task" aria-label="Edit task"><i class="fa-solid fa-pen"></i></button>` +
      `<button type="button" class="icon-btn sm danger" data-action="delete" title="Delete task" aria-label="Delete task"><i class="fa-regular fa-trash-can"></i></button>` +
      `</div>`;
    return `<div class="task${done ? ' done' : ''}${t.is_overdue ? ' overdue' : ''}${expanded ? ' expanded' : ''}${o.animate ? ' enter' : ''}" ` +
      `data-id="${t.id}" data-priority="${esc(t.priority)}" style="--i:${Math.min(o.index || 0, 12)}">` +
      `<button type="button" class="check-btn" data-action="toggle" aria-label="${done ? 'Mark as not completed' : 'Mark as completed'}" aria-pressed="${done}"><i class="fa-solid fa-check"></i></button>` +
      `<div class="task-main" data-action="${compact ? 'edit' : 'expand'}" tabindex="0" role="button"${compact ? '' : ` aria-expanded="${expanded}"`}>` +
      `<div class="task-title-row"><span class="task-title">${esc(t.title)}</span>${t.is_starred && compact ? '<i class="fa-solid fa-star task-star" title="Important"></i>' : ''}</div>` +
      `<div class="task-meta">${meta.join('')}</div></div>` +
      actions + (expanded ? renderDetails(t) : '') + `</div>`;
  }

  function emptyState({ icon = 'fa-clipboard-list', title = 'Nothing here yet', text = '', action = '' } = {}) {
    return `<div class="empty-state"><div class="empty-icon"><i class="fa-solid ${esc(icon)}"></i></div><h3>${esc(title)}</h3>` +
      `${text ? `<p class="muted">${esc(text)}</p>` : ''}${action}</div>`;
  }
  function errorState(message) {
    return `<div class="empty-state error-state"><div class="empty-icon"><i class="fa-solid fa-plug-circle-exclamation"></i></div>` +
      `<h3>Something went wrong</h3><p class="muted">${esc(message)}</p>` +
      `<button type="button" class="btn btn-soft" data-action="retry"><i class="fa-solid fa-rotate"></i> Try again</button></div>`;
  }
  function groupLabel(kind, key) {
    if (key === 'none') return { text: 'No due date', cls: '' };
    const n = dayDiff(ST.today, key);
    let text = relDay(key);
    if (kind === 'due' && (n === 1 || n > 1)) text = n === 1 ? `Tomorrow · ${fmtDateShort(key)}` : fmtDateShort(key);
    if (kind === 'completed' && n === -1) text = `Yesterday · ${fmtDateShort(key)}`;
    return { text, cls: n === 0 ? 'today' : '' };
  }

  function renderTaskList(container, tasks, o = {}) {
    tasks.forEach((t) => ST.cache.set(t.id, t));
    if (!tasks.length) { container.innerHTML = emptyState(o.empty || {}); return; }
    let html = '';
    if (o.groupBy) {
      const groups = new Map();
      tasks.forEach((t) => {
        const key = o.groupBy === 'completed' ? (t.completed_at || '').slice(0, 10) || 'none' : t.due_date || 'none';
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(t);
      });
      let i = 0;
      groups.forEach((list, key) => {
        const g = groupLabel(o.groupBy, key);
        html += `<div class="group-head ${g.cls}">${esc(g.text)}<span class="count">${list.length}</span></div>`;
        html += list.map((t) => renderTask(t, { ...o, index: i++ })).join('');
      });
    } else {
      html = tasks.map((t, i) => renderTask(t, { ...o, index: i })).join('');
    }
    container.innerHTML = html;
  }

  function refreshRow(task) {
    ST.cache.set(task.id, task);
    $$(`.task[data-id="${task.id}"]`).forEach((row) => {
      const compact = !!row.closest('.task-list.compact');
      row.outerHTML = renderTask(task, { compact });
    });
  }

  /* ----------------------------------------------------------- task actions */
  function changed() {
    refreshCounts();
    window.dispatchEvent(new CustomEvent('tasks:changed'));
  }
  ST.onChange = (fn) => window.addEventListener('tasks:changed', fn);

  async function refreshCounts() {
    try {
      const r = await api('GET', '/api/counts');
      ST.counts = r.counts;
      ST.categories = r.categories;
      $$('[data-count]').forEach((el) => {
        const v = r.counts[el.dataset.count] || 0;
        el.textContent = v;
        el.hidden = !v;
      });
      const box = $('#sidebarCategories');
      if (box) {
        const activeCat = new URLSearchParams(location.search).get('category');
        box.innerHTML = r.categories.map((c) =>
          `<a class="nav-item cat-link${document.body.dataset.page === 'tasks' && activeCat === String(c.id) ? ' active' : ''}" href="/tasks?category=${c.id}">` +
          `<span class="cat-dot" style="--c:${esc(c.color)}"></span><span>${esc(c.name)}</span>` +
          `<span class="nav-count muted-count" data-cat-count="${c.id}"${c.pending_count ? '' : ' hidden'}>${c.pending_count}</span></a>`).join('');
      }
    } catch (e) { /* counters are cosmetic */ }
  }

  async function toggleTask(id, row) {
    if (row) row.classList.add('completing');
    try {
      const r = await api('POST', `/api/tasks/${id}/toggle`);
      if (r.task.status === 'completed') {
        toast('Task completed — nice work!', 'success', {
          detail: r.next_task ? `Next one is scheduled for ${relDay(r.next_task.due_date)}` : '',
          action: { label: 'Undo', onClick: () => toggleTask(id) },
        });
      } else {
        toast('Task moved back to pending', 'info');
      }
      changed();
    } catch (err) {
      if (row) row.classList.remove('completing');
      toast(err.message, 'error');
    }
  }

  async function deleteTask(id) {
    try {
      await api('DELETE', `/api/tasks/${id}`);
      toast('Task moved to Recently Deleted', 'info', {
        action: {
          label: 'Undo',
          onClick: async () => {
            try { await api('POST', `/api/tasks/${id}/restore`); toast('Task restored'); changed(); }
            catch (e) { toast(e.message, 'error'); }
          },
        },
      });
      changed();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function simplePost(url, okMsg) {
    try {
      const r = await api('POST', url);
      if (okMsg) toast(okMsg(r.task), 'info');
      changed();
    } catch (err) { toast(err.message, 'error'); }
  }

  async function subtaskCall(method, url, body, rowEl) {
    try {
      const r = await api(method, url, body);
      refreshRow(r.task);
      return r.task;
    } catch (err) {
      toast(err.message, 'error');
      if (rowEl) { const t = ST.cache.get(+rowEl.dataset.id); if (t) refreshRow(t); }
    }
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === 'new-task') { openTaskModal({ defaults: ST.pageDefaults() }); return; }
    if (action === 'retry') { window.dispatchEvent(new CustomEvent('tasks:changed')); return; }
    const row = btn.closest('.task');
    if (!row) return;
    const id = +row.dataset.id;
    switch (action) {
      case 'toggle': toggleTask(id, row); break;
      case 'star': simplePost(`/api/tasks/${id}/star`, (t) => (t.is_starred ? 'Marked as important' : 'Removed from important')); break;
      case 'myday': simplePost(`/api/tasks/${id}/myday`, (t) => (t.in_my_day ? 'Added to My Day' : 'Removed from My Day')); break;
      case 'edit': {
        let t = ST.cache.get(id);
        if (!t) { try { t = (await api('GET', `/api/tasks/${id}`)).task; } catch (err) { toast(err.message, 'error'); return; } }
        openTaskModal({ task: t });
        break;
      }
      case 'delete': deleteTask(id); break;
      case 'expand': {
        if (ST.expanded.has(id)) ST.expanded.delete(id); else ST.expanded.add(id);
        const t = ST.cache.get(id);
        if (t) refreshRow(t);
        break;
      }
      case 'sub-delete': {
        const subId = btn.closest('.sub-item').dataset.sub;
        subtaskCall('DELETE', `/api/subtasks/${subId}`, undefined, row);
        break;
      }
      default: break;
    }
  });

  document.addEventListener('change', (e) => {
    const box = e.target.closest('[data-action="sub-toggle"]');
    if (!box) return;
    const row = box.closest('.task');
    const subId = box.closest('.sub-item').dataset.sub;
    subtaskCall('PUT', `/api/subtasks/${subId}`, { is_done: box.checked }, row);
  });

  document.addEventListener('submit', async (e) => {
    const form = e.target.closest('[data-action="sub-add"]');
    if (!form) return;
    e.preventDefault();
    const input = $('input', form);
    const title = input.value.trim();
    const row = form.closest('.task');
    if (!title) { input.focus(); return; }
    input.disabled = true;
    const t = await subtaskCall('POST', `/api/tasks/${row.dataset.id}/subtasks`, { title }, row);
    if (!t) input.disabled = false;
  });

  document.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList && e.target.classList.contains('task-main')) {
      e.preventDefault();
      e.target.click();
    }
  });

  /* ------------------------------------------------------------- task modal */
  const TM = { modal: null, form: null, task: null, tags: [], subs: [] };

  function renderTagChips() {
    $('#tfTags .chips').innerHTML = TM.tags.map((g, i) =>
      `<span class="tag-chip">#${esc(g)}<button type="button" data-i="${i}" aria-label="Remove tag ${esc(g)}"><i class="fa-solid fa-xmark"></i></button></span>`).join('');
  }
  function addTag(raw) {
    const name = raw.trim().replace(/^#+/, '').trim().toLowerCase().replace(/\s+/g, '-').replace(/,/g, '');
    if (!name) return;
    if (name.length > 30) { showErrors(TM.form, { tags: 'Each tag can have at most 30 characters.' }); return; }
    if (TM.tags.includes(name)) return;
    if (TM.tags.length >= 10) { showErrors(TM.form, { tags: 'You can add at most 10 tags.' }); return; }
    TM.tags.push(name);
    renderTagChips();
  }
  function renderSubEditor() {
    $('#tfSubtasks .sub-list').innerHTML = TM.subs.map((s, i) =>
      `<li data-i="${i}"><input type="checkbox" ${s.is_done ? 'checked' : ''} aria-label="Subtask done">` +
      `<input type="text" value="${esc(s.title)}" maxlength="120" aria-label="Subtask title">` +
      `<button type="button" aria-label="Remove subtask"><i class="fa-solid fa-xmark"></i></button></li>`).join('');
  }
  function addSubtask() {
    const input = $('#tfSubInput');
    const title = input.value.trim();
    if (!title) return;
    if (TM.subs.length >= 30) { showErrors(TM.form, { subtasks: 'You can add at most 30 subtasks.' }); return; }
    TM.subs.push({ id: null, title, is_done: false });
    input.value = '';
    renderSubEditor();
    input.focus();
  }

  function initTaskModal() {
    TM.modal = $('#taskModal');
    TM.form = $('#taskForm');

    $('#tfTags').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-i]');
      if (b) { TM.tags.splice(+b.dataset.i, 1); renderTagChips(); }
      else $('#tfTagInput').focus();
    });
    const tagInput = $('#tfTagInput');
    tagInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); addTag(tagInput.value); tagInput.value = ''; }
      else if (e.key === 'Backspace' && !tagInput.value && TM.tags.length) { TM.tags.pop(); renderTagChips(); }
    });
    tagInput.addEventListener('blur', () => { addTag(tagInput.value); tagInput.value = ''; });
    tagInput.addEventListener('change', () => { addTag(tagInput.value); tagInput.value = ''; });

    const subList = $('#tfSubtasks .sub-list');
    subList.addEventListener('change', (e) => {
      const li = e.target.closest('li');
      if (li && e.target.type === 'checkbox') TM.subs[+li.dataset.i].is_done = e.target.checked;
    });
    subList.addEventListener('input', (e) => {
      const li = e.target.closest('li');
      if (li && e.target.type === 'text') TM.subs[+li.dataset.i].title = e.target.value;
    });
    subList.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) { TM.subs.splice(+b.closest('li').dataset.i, 1); renderSubEditor(); }
    });
    subList.addEventListener('keydown', (e) => { if (e.key === 'Enter') e.preventDefault(); });
    $('#tfSubAdd').addEventListener('click', addSubtask);
    $('#tfSubInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addSubtask(); } });

    $('#taskDeleteBtn').addEventListener('click', () => {
      if (!TM.task) return;
      const id = TM.task.id;
      closeModal(TM.modal);
      deleteTask(id);
    });
    TM.form.addEventListener('submit', submitTaskForm);
  }

  function openTaskModal({ task = null, defaults = {} } = {}) {
    TM.task = task;
    const f = TM.form;
    clearErrors(f);
    f.reset();
    const src = task || defaults;
    $('#taskModalTitle').textContent = task ? 'Edit Task' : 'New Task';
    $('#taskSaveBtn span').textContent = task ? 'Save Changes' : 'Create Task';
    $('#taskDeleteBtn').hidden = !task;

    const sel = $('#tfCategory');
    sel.innerHTML = ST.categories.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('');
    const personal = ST.categories.find((c) => c.name === 'Personal');
    sel.value = String(src.category_id || (personal ? personal.id : (ST.categories[0] || {}).id || ''));

    f.elements.title.value = (task && task.title) || defaults.title || '';
    f.elements.description.value = (task && task.description) || '';
    f.elements.notes.value = (task && task.notes) || '';
    f.elements.due_date.value = src.due_date || '';
    f.elements.due_time.value = src.due_time || '';
    f.elements.recurrence.value = src.recurrence || 'none';
    const prio = src.priority || 'medium';
    $$('input[name="priority"]', f).forEach((r) => { r.checked = r.value === prio; });
    f.elements.is_starred.checked = !!src.is_starred;
    f.elements.in_my_day.checked = !!src.in_my_day;
    TM.tags = [...(src.tags || [])];
    TM.subs = (task ? task.subtasks : []).map((s) => ({ id: s.id, title: s.title, is_done: s.is_done }));
    renderTagChips();
    renderSubEditor();
    $('#tfSubInput').value = '';
    $('#tfTagInput').value = '';

    api('GET', '/api/tags').then((r) => {
      $('#tagSuggestions').innerHTML = r.tags.map((g) => `<option value="${esc(g.name)}"></option>`).join('');
    }).catch(() => {});

    openModal(TM.modal);
    setTimeout(() => f.elements.title.focus(), 40);
  }

  function readTaskForm() {
    const f = TM.form;
    return {
      title: f.elements.title.value.trim(),
      description: f.elements.description.value.trim(),
      notes: f.elements.notes.value.trim(),
      due_date: f.elements.due_date.value || null,
      due_time: f.elements.due_time.value || null,
      priority: ($('input[name="priority"]:checked', f) || {}).value || 'medium',
      category_id: f.elements.category_id.value ? Number(f.elements.category_id.value) : null,
      recurrence: f.elements.recurrence.value,
      tags: TM.tags,
      subtasks: TM.subs.filter((s) => s.title.trim()).map((s) => ({ id: s.id, title: s.title.trim(), is_done: s.is_done })),
      is_starred: f.elements.is_starred.checked,
      in_my_day: f.elements.in_my_day.checked,
    };
  }

  function validateTaskClient(d) {
    const errs = {};
    if (!d.title) errs.title = 'Please enter a task title.';
    else if (d.title.length > 120) errs.title = 'The title can have at most 120 characters.';
    if (d.due_time && !d.due_date) errs.due_time = 'Choose a due date before setting a time.';
    if (d.recurrence !== 'none' && !d.due_date) errs.recurrence = 'Recurring tasks need a due date.';
    return errs;
  }

  async function submitTaskForm(e) {
    e.preventDefault();
    const f = TM.form;
    addTag($('#tfTagInput').value); $('#tfTagInput').value = '';
    clearErrors(f);
    const data = readTaskForm();
    const errs = validateTaskClient(data);
    if (Object.keys(errs).length) { showErrors(f, errs); return; }
    const btn = $('#taskSaveBtn');
    btn.disabled = true;
    try {
      const r = TM.task
        ? await api('PUT', `/api/tasks/${TM.task.id}`, data)
        : await api('POST', '/api/tasks', data);
      closeModal(TM.modal);
      toast(r.message || 'Saved');
      changed();
    } catch (err) {
      const had = err.errors && Object.keys(err.errors).length && showErrors(f, err.errors);
      showBanner(f, had && err.status !== 409 ? 'Please fix the highlighted fields.' : err.message);
    } finally {
      btn.disabled = false;
    }
  }

  /* --------------------------------------------------------------- quick add */
  const WEEKDAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

  function parseQuickAdd(input) {
    const original = input.trim();
    let text = ` ${original} `;
    const out = { priority: null, tags: [], category_id: null, due_date: null, due_time: null, recurrence: 'none' };
    // replace a token with a space (return false from fn to keep the text unchanged)
    const take = (re, fn) => { text = text.replace(re, (...m) => (fn(...m) === false ? m[0] : ' ')); };

    take(/\s!(high|medium|med|low|h|m|l)(?=\s)/i, (m, p) => {
      p = p.toLowerCase();
      out.priority = p[0] === 'h' ? 'high' : p[0] === 'l' ? 'low' : 'medium';
    });
    take(/\s#([\w-]+)(?=\s)/g, (m, t) => { const g = t.toLowerCase(); if (!out.tags.includes(g)) out.tags.push(g); });
    take(/\s@([\w-]+)(?=\s)/, (m, name) => {
      const c = ST.categories.find((x) => x.name.toLowerCase() === name.toLowerCase());
      if (!c) return false;
      out.category_id = c.id;
    });
    take(/\s(?:every\s+day|daily)(?=\s)/i, () => { out.recurrence = 'daily'; });
    take(/\s(?:every\s+week|weekly)(?=\s)/i, () => { out.recurrence = 'weekly'; });
    take(/\s(?:every\s+month|monthly)(?=\s)/i, () => { out.recurrence = 'monthly'; });
    take(/\s(?:every\s+weekday|weekdays)(?=\s)/i, () => { out.recurrence = 'weekdays'; });

    take(/\s(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s?(am|pm)(?=\s)/i, (m, h, mi, ap) => {
      let hh = Number(h) % 12;
      if (/pm/i.test(ap)) hh += 12;
      if (Number(h) >= 1 && Number(h) <= 12 && (!mi || Number(mi) < 60)) out.due_time = `${pad2(hh)}:${mi || '00'}`;
    });
    if (!out.due_time) {
      take(/\s(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s)/, (m, h, mi) => { out.due_time = `${pad2(Number(h))}:${mi}`; });
    }

    const base = parseISO(ST.today);
    take(/\s(\d{4}-\d{2}-\d{2})(?=\s)/, (m, iso) => { if (!isNaN(parseISO(iso))) out.due_date = iso; });
    if (!out.due_date) {
      take(/\s(?:today|tod)(?=\s)/i, () => { out.due_date = ST.today; });
    }
    if (!out.due_date) take(/\s(?:tomorrow|tmrw|tmr)(?=\s)/i, () => { out.due_date = toISO(addDays(base, 1)); });
    if (!out.due_date) take(/\sin\s+(\d{1,3})\s+days?(?=\s)/i, (m, n) => { out.due_date = toISO(addDays(base, Number(n))); });
    if (!out.due_date) {
      take(/\s(?:on\s+|next\s+)?(monday|mon|tuesday|tues|tue|wednesday|wed|thursday|thurs|thur|thu|friday|fri|saturday|sat|sunday|sun)(?=\s)/i, (m, d) => {
        const target = WEEKDAYS[d.toLowerCase().slice(0, 3)];
        const delta = ((target - base.getDay() + 7) % 7) || 7;
        out.due_date = toISO(addDays(base, delta));
      });
    }
    if ((out.due_time || out.recurrence !== 'none') && !out.due_date) out.due_date = ST.today;

    let title = text.replace(/\s+/g, ' ').trim();
    if (!title) {
      // The text was only tokens (e.g. "tomorrow") - treat it all as the title instead.
      return { title: original, priority: null, tags: [], category_id: null, due_date: null, due_time: null, recurrence: 'none' };
    }
    return { title, ...out };
  }

  function quickPreviewHtml(p) {
    const bits = [];
    if (p.due_date) bits.push(`<span class="chip"><i class="fa-regular fa-calendar"></i>${esc(relDay(p.due_date))}${p.due_time ? ', ' + esc(fmtTime(p.due_time)) : ''}</span>`);
    if (p.priority) bits.push(`<span class="badge prio-${p.priority}">${cap(p.priority)}</span>`);
    if (p.category_id) { const c = ST.categories.find((x) => x.id === p.category_id); if (c) bits.push(`<span class="chip" style="--c:${esc(c.color)}">${esc(c.name)}</span>`); }
    if (p.recurrence !== 'none') bits.push(`<span class="chip"><i class="fa-solid fa-repeat"></i>${RECUR[p.recurrence]}</span>`);
    p.tags.forEach((g) => bits.push(`<span class="tag">#${esc(g)}</span>`));
    if (!bits.length) return '';
    return `<span class="muted">Adding</span> <b>${esc(p.title)}</b> ${bits.join('')}`;
  }

  function initQuickAdd(form) {
    if (form._qa) return;
    form._qa = true;
    const input = $('input', form);
    const preview = $('.quick-preview', form);
    let defaults = {};
    try { defaults = JSON.parse(form.dataset.defaults || '{}'); } catch (e) { defaults = {}; }

    const updatePreview = () => {
      const html = input.value.trim() ? quickPreviewHtml(parseQuickAdd(input.value)) : '';
      preview.innerHTML = html;
      preview.hidden = !html;
    };
    input.addEventListener('input', updatePreview);
    input.addEventListener('blur', () => setTimeout(() => { preview.hidden = true; }, 150));
    input.addEventListener('focus', updatePreview);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape') { input.value = ''; updatePreview(); input.blur(); } });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const raw = input.value.trim();
      if (!raw) { input.focus(); toast('Type a task first, e.g. "Call mom tomorrow 6pm !high"', 'warning'); return; }
      const p = parseQuickAdd(raw);
      if (p.title.length > 120) { toast('The title can have at most 120 characters.', 'error'); return; }
      const payload = {
        title: p.title,
        priority: p.priority || 'medium',
        category_id: p.category_id || (ST.categories.find((c) => c.name === 'Personal') || ST.categories[0] || {}).id,
        due_date: p.due_date || defaults.due_date || null,
        due_time: p.due_time,
        recurrence: p.recurrence,
        tags: p.tags,
        is_starred: !!defaults.is_starred,
        in_my_day: !!defaults.in_my_day,
      };
      const submit = $('button[type="submit"]', form);
      submit.disabled = true;
      try {
        await api('POST', '/api/tasks', payload);
        input.value = '';
        preview.hidden = true;
        toast('Task added', 'success', { detail: payload.due_date ? `Due ${relDay(payload.due_date)}${payload.due_time ? ', ' + fmtTime(payload.due_time) : ''}` : '' });
        changed();
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        submit.disabled = false;
        input.focus();
      }
    });
  }

  /* ------------------------------------------------------- theme & chrome */
  function resolveTheme(pref) {
    return pref === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : pref;
  }
  function updateThemeIcon() {
    const dark = document.documentElement.getAttribute('data-theme') === 'dark';
    const btn = $('#themeBtn');
    if (btn) {
      btn.innerHTML = `<i class="fa-solid ${dark ? 'fa-sun' : 'fa-moon'}"></i>`;
      btn.title = dark ? 'Switch to light mode' : 'Switch to dark mode';
    }
  }
  function applyTheme(pref) {
    document.documentElement.setAttribute('data-theme', resolveTheme(pref));
    updateThemeIcon();
    window.dispatchEvent(new CustomEvent('theme:changed'));
  }
  function applyAccent(accent) {
    document.documentElement.setAttribute('data-accent', accent);
    window.dispatchEvent(new CustomEvent('theme:changed'));
  }
  async function savePrefs(patch) {
    const r = await api('PUT', '/api/preferences', patch);
    ST.prefs = r.preferences;
    return r;
  }

  function initChrome() {
    updateThemeIcon();
    $('#themeBtn').addEventListener('click', async () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      applyTheme(next);
      try { await savePrefs({ theme: next }); } catch (err) { toast(err.message, 'error'); }
    });
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
      if (ST.prefs.theme === 'system') applyTheme('system');
    });

    const sidebar = $('#sidebar'), backdrop = $('#sidebarBackdrop');
    const setSidebar = (open) => { sidebar.classList.toggle('open', open); backdrop.classList.toggle('show', open); };
    $('#menuBtn').addEventListener('click', () => setSidebar(!sidebar.classList.contains('open')));
    backdrop.addEventListener('click', () => setSidebar(false));
    sidebar.addEventListener('click', (e) => { if (e.target.closest('a')) setSidebar(false); });
    ST.closeSidebar = () => setSidebar(false);

    $('#globalSearch').addEventListener('submit', (e) => {
      e.preventDefault();
      const q = $('#globalSearchInput').value.trim();
      location.href = q ? `/tasks?search=${encodeURIComponent(q)}` : '/tasks';
    });
    const sp = new URLSearchParams(location.search).get('search');
    if (sp && document.body.dataset.page === 'tasks') $('#globalSearchInput').value = sp;

    $$('[data-quick-add]').forEach(initQuickAdd);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const top = modalStack[modalStack.length - 1];
        if (top) { closeModal(top); return; }
        if (!$('#focusOverlay').hidden && ST.closeFocus) { ST.closeFocus(); return; }
        if (!$('#bellPanel').hidden && ST.closeBell) { ST.closeBell(); return; }
        ST.closeSidebar();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const t = e.target;
      const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (typing || modalStack.length || !$('#focusOverlay').hidden) return;
      if (e.key === 'n' || e.key === 'N') { e.preventDefault(); openTaskModal({ defaults: ST.pageDefaults() }); }
      else if (e.key === 'f' || e.key === 'F') { e.preventDefault(); if (ST.openFocus) ST.openFocus(); }
      else if (e.key === '/') { e.preventDefault(); const s = $('#globalSearchInput'); if (s && s.offsetParent) s.focus(); }
    });
  }

  /* ------------------------------------------------------------------ export */
  Object.assign(ST, {
    $, $$, esc, cap, pad2, parseISO, toISO, addDays, dayDiff, fmtTime, fmtDateShort, relDay, fmtMinutes,
    api, ApiError, toast, openModal, closeModal, confirm: confirmDialog,
    clearErrors, showErrors, showBanner,
    renderTask, renderTaskList, renderDetails, refreshRow, emptyState, errorState,
    openTaskModal, parseQuickAdd, initQuickAdd, toggleTask, deleteTask,
    changed, refreshCounts, applyTheme, applyAccent, savePrefs, resolveTheme, dueInfo,
  });

  ST.start = function start() {
    initChrome();
    initTaskModal();
    ST.ready.forEach((fn) => { try { fn(); } catch (err) { console.error(err); } });
    const page = document.body.dataset.page;
    const controller = ST.pages[page];
    if (controller && controller.init) {
      try { controller.init(); } catch (err) { console.error(err); toast('This page hit an error while loading.', 'error'); }
    }
  };
})();
