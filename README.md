# SmartTask – Personal Productivity Manager

SmartTask is a complete task-management web app that runs on **your own computer**.
It looks like a modern productivity SaaS product, but all your data stays in a small
file on your machine – no account, no internet connection and no cloud needed.

> Built with Python Flask + SQLite on the back end and plain HTML, CSS and JavaScript on the front end.

---

## Table of contents

1. [Features](#features)
2. [Technology stack](#technology-stack)
3. [Project folder structure](#project-folder-structure)
4. [Installation (step by step)](#installation-step-by-step)
5. [Running the app](#running-the-app)
6. [Database setup](#database-setup)
7. [Usage guide](#usage-guide)
8. [Keyboard shortcuts](#keyboard-shortcuts)
9. [Configuration](#configuration)
10. [Screenshots](#screenshots)
11. [Troubleshooting](#troubleshooting)
12. [How the code is organised](#how-the-code-is-organised)

---

## Features

**Dashboard**
- Total, completed, pending, overdue and due-today counters plus an overall completion percentage
- Daily goal ring, streak counter and minutes focused today
- Weekly productivity chart (tasks completed + focus minutes)
- Today's tasks, recently added tasks and "up next" deadlines
- Built-in Pomodoro timer card

**Task management**
- Create, edit, delete and complete tasks
- Title, description, **due date and time**, **priority** (High / Medium / Low)
- **Categories**, **tags**, **subtasks** (checklists) and **notes**
- **Recurring tasks** (daily, weekdays, weekly, monthly) – finishing one creates the next automatically
- Search (titles, descriptions, notes, tags and subtasks), filter by status / priority / category / date, sort by due date, priority, newest, A–Z
- Click any task to expand it and see its details; tick subtasks without opening the editor
- Duplicate protection and full form validation with friendly error messages

**Pages (all in the sidebar)**
Dashboard · My Tasks · My Day · Upcoming · Calendar · Important · Completed · Analytics · Recently Deleted · Settings

**Categories** – six defaults (Personal, College, Projects, Shopping, Health, Other) and unlimited custom ones with your own colour and icon. Deleting a custom category moves its tasks to *Other*.

**Calendar** – Month, Week and Day views. Tasks appear on their due dates, click a date to see its tasks, and add a task directly on any date with the **+** button.

**Smart reminders**
- Reminder before a task is due (you choose how long before)
- Overdue alerts and a once-a-day summary at a time you choose
- Optional **browser notifications** (the browser asks for your permission)
- A bell menu in the top bar showing overdue / due-soon / due-today tasks

> Reminders are checked every minute while SmartTask is open in a browser tab.

**Productivity**
- **Pomodoro timer** (25-min focus, 5-min short break, 15-min long break – all adjustable)
- **Focus mode**: a full-screen, distraction-free timer where you pick the task you are working on and tick off its subtasks
- Daily goal tracker, streak counter, productivity statistics
- **Weekly and monthly reports** with charts, insights, a day-by-day table, CSV download and print

**Extras** – Quick add with natural language, starred (important) tasks, My Day planner with suggestions, Recently Deleted with restore (kept 30 days), CSV export, full backup & restore, profile settings, light / dark / system theme and six colour themes.

---

## Technology stack

| Part | Technology |
|------|-----------|
| Back end | Python 3.9+ and **Flask** |
| Database | **SQLite** (built into Python – nothing to install) |
| Front end | HTML, CSS, JavaScript (no build step) |
| Charts | **Chart.js** (included in `static/vendor`) |
| Icons | **Font Awesome** (included in `static/vendor`) |

Chart.js and Font Awesome are bundled inside the project, so the app works even without an internet connection. The only optional online resource is the *Inter* font from Google Fonts – if you are offline, your system font is used instead.

---

## Project folder structure

```
SmartTask/
├── app.py                 # Flask app: web pages + JSON API + validation
├── database.py            # All SQLite code: tables, queries, stats, backup, sample data
├── config.py              # Settings (port, database location ...)
├── requirements.txt       # Python packages needed (just Flask)
├── README.md              # This file
│
├── database/
│   └── smarttask.db       # Your data. Created automatically on first run
│
├── templates/             # HTML pages (Jinja2)
│   ├── base.html          # Shared layout: sidebar, top bar, task form, focus mode
│   ├── dashboard.html
│   ├── tasks.html
│   ├── myday.html
│   ├── upcoming.html
│   ├── calendar.html
│   ├── important.html
│   ├── completed.html
│   ├── analytics.html
│   ├── settings.html
│   ├── trash.html         # Recently Deleted
│   └── error.html         # Friendly 404 / 500 page
│
└── static/
    ├── css/style.css      # All styling, light + dark themes, responsive rules
    ├── js/
    │   ├── main.js        # Shared code: API calls, task rows, task form, quick add, theme
    │   ├── pages.js       # One controller per page (lists, dashboard, analytics, settings, trash)
    │   ├── calendar.js    # Calendar page
    │   ├── charts.js      # Chart.js charts
    │   ├── focus.js       # Pomodoro timer + focus mode
    │   └── reminders.js   # Reminders, notifications, bell menu
    ├── vendor/            # Chart.js and Font Awesome (bundled)
    └── images/
```

---

## Installation (step by step)

You need **Python 3.9 or newer**. Check by opening a terminal and typing:

```bash
python --version
```
(On macOS/Linux you may need `python3 --version`.) If Python is missing, download it from <https://www.python.org/downloads/> and tick **"Add Python to PATH"** while installing.

### 1. Open the project in VS Code
1. Get the project onto your computer, for example with `git clone <repository-url>`, then go into the project folder.
2. In VS Code choose **File → Open Folder…** and select the project folder.
3. Open the built-in terminal: **Terminal → New Terminal**.

### 2. (Recommended) Create a virtual environment
A virtual environment keeps this project's packages separate from the rest of your computer.

**Windows**
```bash
python -m venv venv
venv\Scripts\activate
```

**macOS / Linux**
```bash
python3 -m venv venv
source venv/bin/activate
```
You will see `(venv)` at the start of the terminal line when it is active.

> If VS Code asks "We noticed a new environment…", click **Yes**.
> On Windows PowerShell, if activation is blocked, run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once.

### 3. Install the dependencies
```bash
pip install -r requirements.txt
```
This installs Flask – the only package required.

---

## Running the app

```bash
python app.py
```

Your browser should open automatically at **<http://127.0.0.1:5000>**. If it does not, copy that address into your browser.

To stop the app, click the terminal and press **Ctrl + C**.

---

## Database setup

**There is nothing to set up.** The first time you run `python app.py` SmartTask:

1. creates `database/smarttask.db`,
2. creates all the tables,
3. adds the six default categories and default settings,
4. adds **sample tasks and four weeks of sample productivity history**, so the dashboard and charts are not empty.

Your data is saved in that file, so **everything is still there after you restart the app**.

Tables: `categories`, `tasks`, `subtasks`, `tags`, `task_tags` (links tasks to tags), `preferences`, `reminder_settings`, `productivity_history`.

Useful database actions (all in **Settings → Data & backup**):

| Want to… | Do this |
|----------|---------|
| Remove the sample tasks | *Delete all tasks* |
| Add the samples back | *Add sample tasks* |
| Back up everything | *Backup* (downloads a `.json` file) |
| Restore a backup | *Restore → Choose file* |
| Start completely fresh | Stop the app, delete `database/smarttask.db`, start again |

---

## Usage guide

**Add a task** – click **New Task** (top right) or press **N**. Fill in the form and click *Create Task*. Only the title is required.

**Quick add** – type a sentence into the quick-add bar and press Enter. SmartTask understands:

| You type | Meaning |
|----------|---------|
| `tomorrow`, `today`, `in 3 days`, `friday`, `2026-12-31` | due date |
| `5pm`, `at 17:30` | due time |
| `!high` `!medium` `!low` | priority |
| `#work` | tag |
| `@Health` | category (must match an existing category) |
| `daily`, `weekly`, `monthly`, `weekdays` | repeat |

Example: `Submit report tomorrow 5pm !high #work @College`

**Complete a task** – click the circle on the left. An **Undo** button appears for a few seconds.

**See details** – click the task title to expand notes, description, tags and subtasks. Use the row buttons for ⭐ important, ☀ My Day, ✏ edit and 🗑 delete.

**My Day** – a list for *today*. Tasks due today appear automatically; add others with the ☀ button. Suggestions below the list show overdue or urgent tasks you may want to add.

**Calendar** – switch between Month / Week / Day. Click a date to see its tasks in the side panel, click a task to edit it, and use **+** to add one on that date.

**Focus timer** – start it on the dashboard, or click the stopwatch icon (or press **F**) for full-screen focus mode. The timer keeps running while you move between pages, and every finished focus session is saved to your statistics.

**Reminders** – open **Settings → Reminders** to choose how early to be reminded, turn the daily summary on/off, and enable browser notifications. Use *Send test notification* to check it works.

**Recently deleted** – deleted tasks wait here for 30 days. Restore them, delete them forever, or empty the trash.

**Export & backup** – *Settings → Data & backup*. CSV opens in Excel / Google Sheets. The JSON backup contains everything and can be restored later (restoring replaces all current data).

---

## Keyboard shortcuts

| Key | Action |
|-----|--------|
| `N` | New task |
| `F` | Open focus mode |
| `/` | Jump to search |
| `Esc` | Close a window / focus mode / the menu |

---

## Configuration

Defaults live in `config.py`. You can also change them without editing code by setting environment variables before running:

| Variable | Default | Meaning |
|----------|---------|---------|
| `SMARTTASK_PORT` | `5000` | Port number |
| `SMARTTASK_HOST` | `127.0.0.1` | Address (keep this to stay private to your computer) |
| `SMARTTASK_DB` | `database/smarttask.db` | Database file location |
| `SMARTTASK_DEBUG` | `1` | Auto-reload on code changes. Set to `0` for normal use |
| `SMARTTASK_OPEN_BROWSER` | `1` | Open the browser on start |

Example (Windows PowerShell): `$env:SMARTTASK_PORT=5050; python app.py`
Example (macOS/Linux): `SMARTTASK_PORT=5050 python app.py`

---

## Screenshots

Add your own screenshots to `static/images/` and they will show up below.

| Page | Preview |
|------|---------|
| Dashboard | `![Dashboard](static/images/dashboard.png)` |
| My Tasks | `![My Tasks](static/images/tasks.png)` |
| Calendar | `![Calendar](static/images/calendar.png)` |
| Analytics | `![Analytics](static/images/analytics.png)` |
| Dark mode | `![Dark mode](static/images/dark.png)` |

*(Tip: copy a line, remove the backticks and VS Code's Markdown preview will display the image.)*

---

## Troubleshooting

| Problem | Fix |
|---------|-----|
| `'python' is not recognized` | Reinstall Python and tick *Add Python to PATH*, or try `py app.py` (Windows) / `python3 app.py` |
| `No module named flask` | Run `pip install -r requirements.txt` (with your virtual environment activated) |
| `Address already in use` | Another program uses port 5000 (on macOS, *AirPlay Receiver*). Use another port: `SMARTTASK_PORT=5050 python app.py` |
| Browser did not open | Go to <http://127.0.0.1:5000> manually |
| Notifications do not appear | Allow notifications for the site in your browser settings, then use *Send test notification* |
| Everything looks unstyled | Make sure you started the app from inside the `SmartTask` folder |
| I want a clean start | Stop the app, delete `database/smarttask.db`, run again |

---

## How the code is organised

- **`database.py`** holds *all* SQL. Every query is parameterised, so user input can never alter the SQL.
- **`app.py`** turns requests into database calls and validates every form field on the server (the browser also validates, but the server is the final judge). Errors come back as readable messages.
- Every change (create, edit, delete…) is wrapped in a database transaction, so a failure can never leave half-saved data.
- The JavaScript talks to the server through a small `api()` helper and re-renders only what changed. Write requests carry a custom header so other websites cannot modify your local data.
- Deleting is "soft": a task is only marked deleted, which is what makes *Undo* and *Recently Deleted* possible.

Enjoy getting things done! ✅
