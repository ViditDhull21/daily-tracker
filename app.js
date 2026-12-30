import { api, browserStorage } from "./backend.js";
import { clearCharts, drawConsistency, drawDaily, percentage } from "./charts.js";
import { icons, schedules, shift } from "./tracker.js";

const $ = id => document.getElementById(id);
const starters = [
  { name: "Exercise for 30 minutes", icon: "exercise", schedule: "everyday" },
  { name: "Study for 1 hour", icon: "study", schedule: "weekdays" },
  { name: "Follow my diet plan", icon: "food", schedule: "everyday" },
  { name: "Read 10 pages", icon: "book", schedule: "everyday" },
];
const format = options => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
const fullDay = format({ dateStyle: "full" });
const shortDay = format({ dateStyle: "medium" });
const monthName = format({ month: "long", year: "numeric" });
const holidayName = format({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
const percentDrafts = new Map();

let model;
let stats;
let chosenDay = null;
let calendarMonth;
let filter = "all";
let editing;
let confirmAction;
let loadVersion = 0;
let toastTimeout;
let stopped = false;
let offlineReady = false;

const icon = name => `<svg class="icon" aria-hidden="true"><use href="./icons.svg#${name}"></use></svg>`;
const badge = name => `<span class="task-icon ${name}">${icon(name)}</span>`;
const escapeText = text => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const button = (label, symbol, attributes) =>
  `<button class="icon-button" aria-label="${label}" title="${label}" ${attributes}>${icon(symbol)}</button>`;

document.querySelectorAll("[data-icon]").forEach(el => el.outerHTML = icon(el.dataset.icon));
$("icon-choices").innerHTML = icons.map(name => `
  <label title="${name}"><input type="radio" name="icon" value="${name}" aria-label="${name}" required>${badge(name)}</label>
`).join("");

function route() {
  const name = location.hash.slice(1);
  return ["progress", "manage", "holidays", "rest-days", "backups"].includes(name) ? name : "today";
}

function status(text, state) {
  $("status").textContent = text;
  $("status").className = state;
}

function localStatus() {
  if (percentDrafts.size) status("Unsaved edits", "error");
  else status(offlineReady ? "Ready offline" : "Saved locally", "saved");
}

function toast(message) {
  clearTimeout(toastTimeout);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimeout = setTimeout(() => $("toast").hidden = true, 2300);
}

function report(error) {
  console.error(error);
  const message = error.message || String(error);
  const dialogError = document.querySelector("dialog[open] .dialog-error");
  if (dialogError) {
    dialogError.textContent = message;
    dialogError.hidden = false;
  } else {
    $("notice").querySelector("span").textContent = message;
    $("notice").hidden = false;
    $("notice").scrollIntoView({ block: "nearest" });
  }
}

async function prepareOffline() {
  if (!isSecureContext || !("serviceWorker" in navigator)) {
    throw new Error("Offline use requires HTTPS or localhost and a browser that allows service workers.");
  }
  const registration = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
  const worker = registration.installing;
  if (!registration.active && worker) {
    worker.addEventListener("statechange", () => {
      if (worker.state === "redundant") report(new Error("Offline setup failed. Reconnect and refresh the page."));
    });
  }
  await navigator.serviceWorker.ready;
  offlineReady = true;
  if ($("status").classList.contains("saved")) localStatus();
}

async function refresh() {
  const version = ++loadVersion;
  const view = route();
  const path = view === "today" && chosenDay ? `day?day=${chosenDay}` : "day";
  const [day, progress, copies] = await Promise.all([
    api(path), view === "progress" ? api(`progress?period=${$("period").value}`) : null,
    browserStorage && view === "backups" ? api("backups") : null,
  ]).catch(error => {
    status(browserStorage ? "Storage error" : "Disconnected", "error");
    throw error;
  });
  if (version !== loadVersion || stopped) return;
  // Saving one task redraws the list. Keep other edits only for this day's assignments.
  for (const id of percentDrafts.keys()) {
    if (view !== "today" || day.day !== model.day || !day.editable || !day.due.some(t => t.id === id && t.allow_partial)) {
      percentDrafts.delete(id);
    }
  }
  model = day;
  stats = progress;
  const page = ["today", "progress"].includes(view) ? view : "manage";
  document.querySelectorAll("main > section").forEach(el => el.hidden = el.id !== page);
  document.querySelectorAll("nav a").forEach(link => {
    const name = link.closest(".primary-nav") ? page : view;
    if (link.hash === `#${name}`) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  });

  const focusId = document.activeElement.id;
  if (globalThis.Chart) clearCharts();
  if (page === "today") renderDay();
  if (page === "progress") renderProgress();
  if (page === "manage") renderManage(view);
  if (copies) {
    const select = $("recovery-copy");
    const previous = select.value;
    select.replaceChildren(...copies.map(key => {
      const label = key === "before-restore" ? "Before last restore" : shortDay.format(new Date(key));
      return new Option(label, key, false, key === previous);
    }));
    $("recovery-actions").hidden = !copies.length;
  }
  if (focusId && document.activeElement === document.body) $(focusId)?.focus({ preventScroll: true });
  localStatus();
}

async function save(path, data, message, method) {
  const dialog = document.querySelector("dialog[open]");
  const submit = dialog?.querySelector('[type="submit"]');
  if (submit) submit.disabled = true;
  $("notice").hidden = true;
  status("Saving…", "");
  try {
    await api(path, data, method);
  } catch (error) {
    status("Not saved", "error");
    throw error;
  } finally {
    if (submit) submit.disabled = false;
  }
  dialog?.close();
  try {
    await refresh();
    if (message) toast(message);
  } catch (error) {
    status("Refresh needed", "error");
    report(new Error(`Saved, but the view could not refresh. ${error.message}`, { cause: error }));
  }
}

function showDay(iso) {
  chosenDay = iso === model.today ? null : iso;
  filter = "all";
  refresh().catch(report);
}

function scheduleLabel(task) {
  return `<span class="schedule">${icon("repeat")}${schedules[task.schedule]}</span>`;
}

function dayTask(task) {
  const { day, today, editable } = model;
  const name = escapeText(task.name);
  const id = `check-${task.id}`;
  const draft = percentDrafts.get(task.id);
  const disabled = editable ? "" : "disabled";
  const check = task.allow_partial
    ? `<span class="task-check progress-dial" style="--progress: ${task.percent}%" aria-hidden="true"></span>`
    : `<span class="task-check">
        <input type="checkbox" id="${id}" data-check="${task.id}" ${task.done ? "checked" : ""} ${disabled}>
        <span class="check-mark">${icon("check")}</span>
      </span>`;
  const entry = task.allow_partial ? `
    <form class="percent-entry" data-task="${task.id}" data-saved="${task.percent}">
      <label class="percent-box">
        <input type="number" id="${id}" name="percent" min="0" max="100" step="1" inputmode="numeric" required
          value="${day > today ? "" : escapeText(draft ?? String(task.percent))}" placeholder="—" aria-label="Percentage completed for ${name}" ${disabled}>%
      </label>
      <button type="submit" class="text-button" ${draft === undefined ? "hidden" : ""}>Save</button>
      ${editable ? `<button type="submit" class="button" name="quick" value="${task.done ? 0 : 100}" formnovalidate
        aria-label="${task.done ? `Reset ${name} to 0%` : `Mark ${name} 100% complete`}">
        ${task.done ? `${icon("restore")}Reset` : `${icon("check")}100%`}
      </button>` : ""}
    </form>` : "";
  return `
    <div class="task-row ${task.allow_partial ? "percent-row" : ""} ${task.done ? "is-done" : ""}">
      <label class="task-info" for="${id}">
        ${check}${badge(task.icon)}<span class="task-name">${name}</span>
      </label>
      ${entry}
      ${scheduleLabel(task)}
      ${day >= today ? button(`Edit ${name}`, "edit", `data-edit="${task.id}"`) : ""}
    </div>`;
}

function renderDay() {
  const { day, today, holidays, due, tasks, editable } = model;
  const holiday = holidays.includes(day);
  const rest = model.rest_days.includes(day);
  const future = day > today;
  const firstUse = !tasks.length && day === today;
  const done = due.filter(task => task.done).length;
  const partial = due.filter(task => task.percent > 0 && !task.done).length;
  const percentSum = due.reduce((total, task) => total + task.percent, 0);
  const assigned = due.length;
  const title = day === today ? "Today" : day === shift(today, -1) ? "Yesterday"
    : day === shift(today, 1) ? "Tomorrow" : "Day view";
  $("day-title").textContent = title;
  $("day-label").textContent = fullDay.format(new Date(day));
  $("day-picker").value = day;
  $("prev-day").disabled = !shift(day, -1);
  $("next-day").disabled = !shift(day, 1);
  $("back-today").hidden = day === today;
  $("day-actions").hidden = day < model.correction_start;
  $("day-add").hidden = day < today || rest;
  $("holiday-quick").hidden = day < today || rest;
  $("holiday-badge").hidden = !holiday;
  $("holiday-quick").querySelector("span").textContent = holiday ? "Remove holiday" : "Mark as holiday";
  $("rest-quick").querySelector("span").textContent = rest ? "Remove rest day" : "Mark rest day";
  $("day-ring").hidden = rest;
  $("rest-icon").hidden = !rest;
  $("day-progress-title").textContent = rest ? "Rest day" : "Daily progress";
  $("day-note").hidden = rest || day === today;
  $("list-heading").hidden = rest;
  $("day-list").hidden = rest;
  if (rest) {
    $("day-summary").textContent = "No tasks due. This day won’t affect your streaks or progress.";
    $("day-list").replaceChildren();
    return;
  }

  const rate = assigned && !future ? percentSum / assigned : 0;
  $("percent").textContent = future ? "—" : percentage({ percent_sum: percentSum, assigned });
  $("percent").parentElement.classList.toggle("vacant", !assigned || future);
  $("ring-value").style.strokeDashoffset = 100 - rate;
  $("ring-value").style.opacity = rate ? 1 : 0;
  if (future) $("day-summary").textContent = `${assigned} ${assigned === 1 ? "task" : "tasks"} scheduled`;
  else if (partial) $("day-summary").innerHTML = `<strong>${done} of ${assigned}</strong> done · ${partial} partial`;
  else if (assigned) $("day-summary").innerHTML = `<strong>${done} of ${assigned}</strong> ${assigned === 1 ? "task" : "tasks"} completed`;
  else $("day-summary").textContent = firstUse ? "Add your first task to get started." : "No tasks assigned";
  $("day-note").textContent = future ? "Preview only. You can check off these tasks on the day."
    : editable ? "You can correct check-ins for the previous seven days." : "This date is outside the seven-day correction window.";

  $("list-title").textContent = firstUse ? "Suggested tasks" : "My tasks";
  $("list-count").textContent = assigned;
  $("list-count").hidden = firstUse;
  $("task-filter").hidden = !assigned || future;
  $("add-starters").hidden = !firstUse;
  if (firstUse) {
    $("day-list").innerHTML = starters.map((task, index) => `
      <div class="task-row">
        <div class="task-info">${badge(task.icon)}<span class="task-name">${task.name}</span></div>
        ${scheduleLabel(task)}
        <button class="icon-button starter-add" data-starter="${index}" aria-label="Add ${task.name}" title="Add ${task.name}">${icon("plus")}</button>
      </div>`).join("");
    return;
  }

  document.querySelectorAll("[data-filter]").forEach(el => el.setAttribute("aria-pressed", el.dataset.filter === filter));
  const visible = due.filter(task => filter === "all" || task.done === (filter === "done"));
  if (!visible.length) {
    const text = !assigned ? "No tasks scheduled for this date." : filter === "done" ? "No completed tasks yet." : "All tasks completed.";
    $("day-list").innerHTML = `<div class="empty">${text}</div>`;
    return;
  }
  $("day-list").innerHTML = visible.map(dayTask).join("");
}

function renderManage(view) {
  $("manage-add").hidden = view !== "manage";
  $("manage-tasks").hidden = view !== "manage";
  $("calendar").hidden = view !== "holidays" && view !== "rest-days";
  $("backups").hidden = view !== "backups";
  if (!$("calendar").hidden) renderCalendar();
  if (view !== "manage") return;
  for (const kind of ["active", "archive"]) {
    const items = model.tasks.filter(t => t.active === (kind === "active"));
    $(`${kind}-count`).textContent = items.length;
    $(`${kind}-list`).innerHTML = items.map(task => {
      const name = escapeText(task.name);
      const details = [];
      if (task.allow_partial) details.push("Partial progress");
      if (task.start > model.today) details.push(`Starts ${shortDay.format(new Date(task.start))}`);
      return `<div class="task-row">
        <div class="task-info">${badge(task.icon)}<span class="task-name">${name}${details.length ? `<small>${details.join(" · ")}</small>` : ""}</span></div>
        ${scheduleLabel(task)}
        <div class="row-actions">${task.active
          ? button(`Edit ${name}`, "edit", `data-edit="${task.id}"`) + button(`Archive ${name}`, "archive", `data-archive="${task.id}"`)
          : `<button class="text-button" data-reactivate="${task.id}">${icon("restore")}Reactivate</button>`}
        </div>
      </div>`;
    }).join("");
    if (kind === "archive") $("archive-section").hidden = !items.length;
    else if (!items.length) $("active-list").innerHTML = '<div class="empty">No active tasks. Add a task to start tracking.</div>';
  }
}

function renderCalendar() {
  const rest = route() === "rest-days";
  const marked = rest ? model.rest_days : model.holidays;
  const earliest = rest ? model.correction_start : model.today;
  const attribute = rest ? "data-rest" : "data-holiday";
  $("calendar").classList.toggle("rest-calendar", rest);
  $("calendar-title").textContent = rest ? "Rest days" : "Bank holidays";
  $("calendar-info").textContent = rest
    ? "Pause all tasks without affecting streaks or progress, even on bank holidays. Select today, a future date or any of the previous seven days."
    : "Select today or a future date to use weekend tasks instead of weekday tasks. Everyday tasks stay the same.";
  $("calendar-key").textContent = rest ? "Rest day" : "Bank holiday";
  $("calendar-grid").setAttribute("aria-label", rest ? "Toggle rest days" : "Toggle bank holidays");
  $("dates-title").textContent = rest ? "Recent & upcoming" : "Today & upcoming";
  calendarMonth ??= `${model.today.slice(0, 7)}-01`;
  $("month-label").textContent = monthName.format(new Date(calendarMonth));
  document.querySelectorAll("[data-month]").forEach(el => {
    el.disabled = !shift(calendarMonth, Number(el.dataset.month), true);
  });
  const blanks = (new Date(calendarMonth).getUTCDay() + 6) % 7;
  let cells = "<span></span>".repeat(blanks);
  for (let day = calendarMonth; day && day.slice(0, 7) === calendarMonth.slice(0, 7); day = shift(day, 1)) {
    const d = new Date(day);
    const weekend = [0, 6].includes(d.getUTCDay());
    cells += `<button class="${weekend ? "weekend" : ""}" id="date-${day}" ${attribute}="${day}"
      aria-label="${fullDay.format(d)}" aria-pressed="${marked.includes(day)}"
      ${day === model.today ? 'aria-current="date"' : ""} ${day < earliest ? "disabled" : ""}>${d.getUTCDate()}</button>`;
  }
  $("calendar-grid").innerHTML = cells;
  const upcoming = marked.filter(iso => iso >= earliest);
  $("holiday-count").textContent = upcoming.length;
  $("upcoming").innerHTML = upcoming.length ? upcoming.map(iso => {
    const label = holidayName.format(new Date(iso));
    return `<div class="holiday-item">${icon(rest ? "moon" : "flag")}${label}${button(`Remove ${label}`, "close", `${attribute}="${iso}"`)}</div>`;
  }).join("") : `<p class="muted">${rest ? "No recent or upcoming rest days." : "No upcoming bank holidays."}</p>`;
}

function toggleHoliday(day) {
  const holiday = !model.holidays.includes(day);
  const apply = () => save("holidays", { day, holiday }, holiday ? "Bank holiday added" : "Bank holiday removed");
  const changesChecks = model.due.some(t => t.percent > 0 && t.schedule !== "everyday");
  if (day === model.today && changesChecks && ![0, 6].includes(new Date(day).getUTCDay())) {
    confirmChange("Change today’s schedule?", "Some tasks with progress will no longer count today. Switch back today to restore their progress.", "Change schedule", apply);
    return;
  }
  return apply();
}

async function toggleRest(day) {
  const rest = !model.rest_days.includes(day);
  const apply = () => save("rest-days", { day, rest }, rest ? "Rest day added" : "Rest day removed");
  if (rest && day <= model.today) {
    const view = day === model.day ? model : await api(`day?day=${day}`);
    if (view.due.some(task => task.percent > 0)) {
      confirmChange("Mark as a rest day?", `Progress for ${shortDay.format(new Date(day))} will be hidden and excluded from totals and streaks. Remove the rest day within the seven-day correction window to bring it back.`, "Mark rest day", apply);
      return;
    }
  }
  return apply();
}

function metric(title, value, symbol, tint = "") {
  return `<section class="panel metric">
    <h2><span class="metric-icon ${tint}">${icon(symbol)}</span>${title}</h2><p>${value}</p>
  </section>`;
}

function renderProgress() {
  const { days, tasks, done, assigned, tracked, perfect } = stats;
  const first = shortDay.format(new Date(days[0].day));
  const last = shortDay.format(new Date(days.at(-1).day));
  $("range-label").textContent = first === last ? last : `${first} – ${last}`;
  $("metrics").innerHTML = [
    metric("Completion", percentage(stats), "target"),
    metric("Tasks completed", `${done} <span>/ ${assigned}</span>`, "tasks", "blue"),
    metric("Perfect days", perfect, "spark", "peach"),
    metric("Days tracked", tracked, "calendar", "lilac"),
  ].join("");
  $("progress-empty").hidden = !!assigned;
  $("analytics").hidden = !assigned;
  if (!assigned) return;
  $("task-stats").innerHTML = tasks.map(task => `
    <tr>
      <td><div class="task-info">${badge(task.icon)}
        <span class="task-name">${escapeText(task.name)}${task.active ? "" : "<small>Archived</small>"}</span>
      </div></td>
      <td>${task.done} / ${task.assigned}</td>
      <td class="rate">${percentage(task)}</td>
      <td>${task.streak}</td><td>${task.longest}</td>
    </tr>`).join("");
  const selector = $("graph-task");
  const previous = Number(selector.value);
  selector.replaceChildren();
  for (const task of tasks.filter(t => t.assigned)) {
    const option = new Option(`${task.name} · ${percentage(task)}`, task.id);
    selector.add(option);
    if (task.id === previous) option.selected = true;
  }
  drawDaily(days);
  showSelectedChart();
}

function showSelectedChart() {
  const task = stats.tasks.find(t => t.id === Number($("graph-task").value));
  drawConsistency(task.points);
}

function openTask(task = {}) {
  editing = task.id;
  $("form-title").textContent = editing ? "Edit task" : "Add task";
  $("save-task").textContent = editing ? "Save changes" : "Add task";
  $("task-name").value = task.name ?? "";
  $("task-form").elements.icon.value = task.icon ?? "target";
  $("task-form").elements.schedule.value = task.schedule ?? "everyday";
  $("task-partial").checked = task.allow_partial ?? false;
  const start = $("task-start");
  start.value = task.start ?? (model.day > model.today ? model.day : model.today);
  start.disabled = !!editing && task.start <= model.today;
  start.min = start.disabled ? task.start : model.today;
  $("edit-hint").hidden = !editing;
  $("task-dialog").querySelector(".dialog-error").hidden = true;
  $("task-dialog").showModal();
  $("task-name").focus();
}

function confirmChange(title, detail, action, callback) {
  $("confirm-title").textContent = title;
  $("confirm-detail").textContent = detail;
  $("confirm-action").textContent = action;
  confirmAction = callback;
  $("confirm-dialog").querySelector(".dialog-error").hidden = true;
  $("confirm-dialog").showModal();
}

function addTasks(tasks) {
  filter = "all";
  return save("tasks", { tasks }, tasks.length === 1 ? "Task added" : "Tasks added", "POST");
}

$("task-form").addEventListener("submit", event => {
  event.preventDefault();
  const fields = $("task-form").elements;
  const task = {
    name: $("task-name").value.trim(), icon: fields.icon.value,
    schedule: fields.schedule.value, start: $("task-start").value,
    allow_partial: $("task-partial").checked,
  };
  const request = editing ? save(`tasks/${editing}`, task, "Task updated") : addTasks([task]);
  request.catch(report);
});

$("confirm-form").addEventListener("submit", event => {
  event.preventDefault();
  confirmAction().catch(report);
});

$("day-list").addEventListener("change", async event => {
  const input = event.target;
  if (!input.dataset.check) return;
  input.disabled = true;
  try {
    await save(`tasks/${input.dataset.check}/check`, { day: model.day, done: input.checked });
  } catch (error) {
    input.checked = !input.checked;
    report(error);
  } finally {
    input.disabled = false;
  }
});

$("day-list").addEventListener("input", event => {
  const input = event.target;
  if (input.name === "percent") {
    const id = Number(input.form.dataset.task);
    const changed = input.value !== input.form.dataset.saved;
    if (changed) percentDrafts.set(id, input.value);
    else percentDrafts.delete(id);
    input.form.querySelector(".text-button").hidden = !changed;
    localStatus();
  }
});

$("day-list").addEventListener("submit", async event => {
  event.preventDefault();
  const form = event.target;
  const id = Number(form.dataset.task);
  const draft = percentDrafts.get(id);
  const percent = event.submitter?.name === "quick" ? Number(event.submitter.value) : form.elements.percent.valueAsNumber;
  percentDrafts.delete(id);
  form.inert = true;
  try {
    await save(`tasks/${id}/check`, { day: model.day, percent });
  } catch (error) {
    if (draft !== undefined && form.isConnected) percentDrafts.set(id, draft);
    report(error);
  } finally {
    form.inert = false;
  }
});

document.addEventListener("click", async event => {
  const control = event.target.closest("button");
  if (!control) return;
  const data = control.dataset;
  try {
    if ("add" in data) openTask();
    if ("starter" in data) openTask(starters[data.starter]);
    if ("cancel" in data) control.closest("dialog").close();
    if (data.edit) openTask(model.tasks.find(t => t.id === Number(data.edit)));
    if (data.filter) {
      filter = data.filter;
      renderDay();
    }
    if (data.month) {
      calendarMonth = shift(calendarMonth, Number(data.month), true);
      renderCalendar();
    }
    if (data.holiday) await toggleHoliday(data.holiday);
    if (data.rest) await toggleRest(data.rest);
    if (data.archive) {
      const task = model.tasks.find(t => t.id === Number(data.archive));
      confirmChange("Archive task?", `“${task.name}” will stop appearing from today. Earlier dates are kept, and you can reactivate it later.`,
        "Archive", () => save(`tasks/${task.id}/active`, { active: false }, "Task archived"));
    }
    if (data.reactivate) await save(`tasks/${data.reactivate}/active`, { active: true }, "Task reactivated");
  } catch (error) {
    report(error);
  }
});

$("add-starters").onclick = async event => {
  const control = event.currentTarget;
  control.disabled = true;
  try {
    await addTasks(starters.map(task => ({ ...task, start: model.today })));
  } catch (error) {
    report(error);
  } finally {
    control.disabled = false;
  }
};
$("prev-day").onclick = () => showDay(shift(model.day, -1));
$("next-day").onclick = () => showDay(shift(model.day, 1));
$("day-picker").onchange = event => showDay(event.target.value || null);
$("back-today").onclick = () => showDay(null);
document.querySelectorAll('a[href="#today"]').forEach(link => {
  link.onclick = () => {
    if (location.hash === "#today" && chosenDay && !stopped) showDay(null);
  };
});
$("holiday-quick").onclick = () => Promise.resolve(toggleHoliday(model.day)).catch(report);
$("rest-quick").onclick = () => toggleRest(model.day).catch(report);
$("current-month").onclick = () => {
  calendarMonth = null;
  renderCalendar();
};
$("period").onchange = () => refresh().catch(report);
$("graph-task").onchange = showSelectedChart;
$("dismiss").onclick = () => $("notice").hidden = true;

$("export").onclick = async () => {
  try {
    const data = await api("export");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    link.download = `daily-tracker-${model.today}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  } catch (error) {
    report(error);
  }
};
$("restore").onclick = () => $("backup-file").click();
function confirmRestore(name, data) {
  const detail = browserStorage ? "You can recover the current data from Recovery copies in this browser."
    : "A copy of your current data will be saved as before-restore.json.";
  confirmChange("Restore backup?", `Replace your data with “${name}”? ${detail}`,
    "Restore", () => save("restore", data, "Backup restored", "POST"));
}

$("backup-file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  try {
    confirmRestore(file.name, JSON.parse(await file.text()));
  } catch (error) {
    report(error instanceof SyntaxError ? new Error("Choose a valid Daily Tracker JSON backup.") : error);
  }
};
$("recover").onclick = async () => {
  const option = $("recovery-copy").selectedOptions[0];
  try {
    confirmRestore(option.text, await api(`backups/${option.value}`));
  } catch (error) {
    report(error);
  }
};
$("quit").onclick = () => {
  confirmChange("Quit Daily Tracker?", "The local server will stop. Your data will stay on this computer.", "Quit tracker", async () => {
    await api("quit", {}, "POST");
    stopped = true;
    $("confirm-dialog").close();
    $("manage").hidden = true;
    $("stopped").hidden = false;
    document.querySelector(".primary-nav").hidden = true;
    status("Stopped", "");
  });
};

window.addEventListener("hashchange", () => {
  if (stopped) return;
  chosenDay = null;
  calendarMonth = null;
  filter = "all";
  window.scrollTo(0, 0);
  refresh().catch(report);
});
function sync() {
  if (!stopped && !document.hidden && !document.querySelector("dialog[open]")) refresh().catch(report);
}
document.addEventListener("visibilitychange", sync);
function midnight() {
  const tomorrow = new Date();
  tomorrow.setHours(24, 0, 1, 0);
  setTimeout(() => {
    sync();
    midnight();
  }, tomorrow.getTime() - Date.now());
}
if (browserStorage) {
  $("storage-detail").textContent = "Saved only in this browser, not synced to other devices. Download a JSON backup and keep a copy outside this device.";
  $("backup-detail").textContent = "Choose a Daily Tracker JSON backup from this device or Windows. Restoring replaces your data; it does not merge changes.";
  $("server-controls").hidden = true;
  $("recovery").hidden = false;
  prepareOffline().catch(report);
}
midnight();
refresh().catch(report);
