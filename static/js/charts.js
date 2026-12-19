/* ==========================================================================
   SmartTask - charts (Chart.js)
   --------------------------------------------------------------------------
   SmartCharts.weekly(series)        -> dashboard weekly productivity chart
   SmartCharts.analytics(data)       -> all charts on the Analytics page
   Charts are rebuilt automatically when the theme or colour theme changes.
   ========================================================================== */
(function () {
  'use strict';
  const ST = window.ST;

  const charts = {};     // canvas id -> Chart instance
  const builders = {};   // canvas id -> function that (re)builds the chart

  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  function colors() {
    return {
      accent: css('--accent') || '#6366f1', accent2: css('--accent-2') || '#8b5cf6',
      text: css('--text'), muted: css('--muted'), border: css('--border'), surface: css('--surface'),
      success: css('--success'), warning: css('--warning'), danger: css('--danger'), info: css('--info'),
    };
  }
  function alpha(hex, a) {
    const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  function setup() {
    const c = colors();
    Chart.defaults.font.family = '"Inter", system-ui, -apple-system, "Segoe UI", sans-serif';
    Chart.defaults.font.size = 12;
    Chart.defaults.color = c.muted;
    Chart.defaults.borderColor = c.border;
    return c;
  }
  function make(id, config) {
    const el = document.getElementById(id);
    if (!el || typeof Chart === 'undefined') return null;
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart(el.getContext('2d'), config);
    return charts[id];
  }
  function register(id, build) {
    builders[id] = build;
    build();
  }

  const tooltip = (c) => ({
    backgroundColor: c.text, titleColor: c.surface, bodyColor: c.surface, padding: 10, cornerRadius: 10,
    displayColors: true, boxPadding: 4,
  });
  const yInt = (c, extra = {}) => ({
    beginAtZero: true, grid: { color: alpha(c.border, 0.9) }, border: { display: false },
    ticks: { precision: 0, ...extra },
  });
  const xClean = () => ({ grid: { display: false }, border: { display: false } });
  const gradient = (chart, c1, c2) => {
    const { ctx, chartArea } = chart;
    if (!chartArea) return c1;
    const g = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom);
    g.addColorStop(0, c1); g.addColorStop(1, c2);
    return g;
  };

  /* Draws text in the hole of a doughnut chart. */
  const centerText = {
    id: 'centerText',
    afterDraw(chart, _args, opts) {
      if (!opts || !opts.text) return;
      const { ctx, chartArea: a } = chart;
      const x = (a.left + a.right) / 2, y = (a.top + a.bottom) / 2;
      ctx.save();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = opts.color; ctx.font = '800 28px "Inter", sans-serif';
      ctx.fillText(opts.text, x, y - 8);
      ctx.fillStyle = opts.subColor; ctx.font = '600 12px "Inter", sans-serif';
      ctx.fillText(opts.sub || '', x, y + 16);
      ctx.restore();
    },
  };

  function doughnut(id, labels, values, palette, centerLabel) {
    register(id, () => {
      const c = setup();
      const total = values.reduce((a, b) => a + b, 0);
      make(id, {
        type: 'doughnut',
        plugins: [centerText],
        data: { labels, datasets: [{ data: total ? values : [1], backgroundColor: total ? palette(c) : [alpha(c.muted, 0.2)], borderWidth: 3, borderColor: c.surface, hoverOffset: 6 }] },
        options: {
          responsive: true, maintainAspectRatio: false, cutout: '70%',
          plugins: {
            legend: { position: 'bottom', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8, padding: 14 } },
            tooltip: { ...tooltip(c), enabled: total > 0 },
            centerText: { text: total ? String(total) : '0', sub: centerLabel, color: c.text, subColor: c.muted },
          },
        },
      });
    });
  }

  /* ------------------------------------------------------------- dashboard */
  function weekly(series) {
    register('weeklyChart', () => {
      const c = setup();
      const last = series.length - 1;
      make('weeklyChart', {
        type: 'bar',
        data: {
          labels: series.map((s) => s.label),
          datasets: [
            {
              type: 'bar', label: 'Tasks completed', data: series.map((s) => s.completed), yAxisID: 'y',
              backgroundColor: (ctx) => (ctx.dataIndex === last ? gradient(ctx.chart, c.accent, c.accent2) : alpha(c.accent, 0.35)),
              hoverBackgroundColor: c.accent, borderRadius: 10, borderSkipped: false, maxBarThickness: 38, order: 2,
            },
            {
              type: 'line', label: 'Focus minutes', data: series.map((s) => s.focus), yAxisID: 'y1',
              borderColor: c.warning, backgroundColor: c.warning, tension: 0.4, borderWidth: 3, pointRadius: 4,
              pointBackgroundColor: c.surface, pointBorderColor: c.warning, pointBorderWidth: 2, order: 1,
            },
          ],
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: {
            legend: { position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8 } },
            tooltip: tooltip(c),
          },
          scales: {
            x: xClean(),
            y: yInt(c),
            y1: { position: 'right', beginAtZero: true, grid: { display: false }, border: { display: false }, ticks: { precision: 0 } },
          },
        },
      });
    });
  }

  /* ------------------------------------------------------------- analytics */
  function analytics(a) {
    const series = a.series;
    const isWeek = a.range === 'week';
    const label = (s) => (isWeek ? s.label : ST.parseISO(s.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }));

    register('anDaily', () => {
      const c = setup();
      make('anDaily', {
        type: isWeek ? 'bar' : 'line',
        data: {
          labels: series.map(label),
          datasets: [{
            label: 'Tasks completed', data: series.map((s) => s.completed),
            backgroundColor: isWeek ? ((ctx) => gradient(ctx.chart, c.accent, c.accent2)) : ((ctx) => gradient(ctx.chart, alpha(c.accent, 0.35), alpha(c.accent, 0.02))),
            borderColor: c.accent, borderWidth: isWeek ? 0 : 3, borderRadius: 10, borderSkipped: false, maxBarThickness: 44,
            fill: true, tension: 0.35, pointRadius: isWeek ? 0 : 2, pointHoverRadius: 5,
          }],
        },
        options: {
          responsive: true, maintainAspectRatio: false, interaction: { mode: 'index', intersect: false },
          plugins: { legend: { display: false }, tooltip: tooltip(c) },
          scales: { x: { ...xClean(), ticks: { maxTicksLimit: isWeek ? 7 : 10, autoSkip: true } }, y: yInt(c) },
        },
      });
    });

    doughnut('anStatus', ['Completed', 'Pending', 'Overdue'],
      [a.status.completed, a.status.pending, a.status.overdue],
      (c) => [c.success, c.info, c.danger], 'tasks');

    register('anFocus', () => {
      const c = setup();
      make('anFocus', {
        type: 'bar',
        data: { labels: series.map(label), datasets: [{ label: 'Focus minutes', data: series.map((s) => s.focus), backgroundColor: alpha(c.warning, 0.75), hoverBackgroundColor: c.warning, borderRadius: 8, borderSkipped: false, maxBarThickness: 34 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: tooltip(c) },
          scales: { x: { ...xClean(), ticks: { maxTicksLimit: isWeek ? 7 : 10 } }, y: yInt(c) },
        },
      });
    });

    register('anWeekday', () => {
      const c = setup();
      const names = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
      const order = ST.prefs.week_start === 'sunday' ? [6, 0, 1, 2, 3, 4, 5] : [0, 1, 2, 3, 4, 5, 6];
      const values = order.map((i) => a.weekday_totals[i]);
      const max = Math.max(...values);
      make('anWeekday', {
        type: 'bar',
        data: { labels: order.map((i) => names[i]), datasets: [{ label: 'Tasks completed', data: values, backgroundColor: values.map((v) => (v === max && max > 0 ? c.accent : alpha(c.accent, 0.35))), borderRadius: 8, borderSkipped: false, maxBarThickness: 40 }] },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: { legend: { display: false }, tooltip: tooltip(c) },
          scales: { x: xClean(), y: yInt(c) },
        },
      });
    });

    register('anCategory', () => {
      const c = setup();
      make('anCategory', {
        type: 'bar',
        data: {
          labels: a.by_category.map((x) => x.name),
          datasets: [
            { label: 'Completed', data: a.by_category.map((x) => x.completed), backgroundColor: c.success, borderRadius: 6, borderSkipped: false },
            { label: 'Pending', data: a.by_category.map((x) => x.pending), backgroundColor: alpha(c.accent, 0.75), borderRadius: 6, borderSkipped: false },
          ],
        },
        options: {
          indexAxis: 'y', responsive: true, maintainAspectRatio: false,
          plugins: { legend: { position: 'top', align: 'end', labels: { usePointStyle: true, pointStyle: 'circle', boxWidth: 8 } }, tooltip: tooltip(c) },
          scales: { x: { ...yInt(c), stacked: true }, y: { ...xClean(), stacked: true } },
        },
      });
    });

    doughnut('anPriority', ['High', 'Medium', 'Low'],
      [a.by_priority.high, a.by_priority.medium, a.by_priority.low],
      (c) => [c.danger, c.warning, c.success], 'pending');
  }

  function rebuildAll() { Object.values(builders).forEach((b) => b()); }
  window.addEventListener('theme:changed', () => setTimeout(rebuildAll, 30));

  window.SmartCharts = { weekly, analytics, rebuildAll };
})();
