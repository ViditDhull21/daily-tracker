export const schedules = { everyday: "Every day", weekdays: "Weekdays", weekends: "Weekends" };
export const icons = ["target", "exercise", "study", "food", "book", "water", "work", "sun", "heart", "moon"];
const backupFormat = "daily-tracker-v2";
const correctionDays = 7;

export function localDay() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

// Use UTC only for arithmetic on calendar dates, so DST cannot move a check-in.
export function shift(iso, offset, months = false) {
  const d = new Date(iso);
  if (months) d.setUTCMonth(d.getUTCMonth() + offset);
  else d.setUTCDate(d.getUTCDate() + offset);
  if (d.getUTCFullYear() < 1 || d.getUTCFullYear() > 9999) return null;
  return d.toISOString().slice(0, 10);
}

function requireValue(valid, message) {
  if (!valid) throw new Error(message);
}

function validDay(day) {
  return typeof day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day) && day >= "0001-01-01"
    && Number.isFinite(Date.parse(day)) && shift(day, 0) === day;
}

function validName(name) {
  return typeof name === "string" && name.trim().length > 0 && [...name.trim()].length <= 100;
}

export function emptyTracker() {
  return { format: backupFormat, tasks: [], rules: [], checkins: [], holidays: [], rest_days: [] };
}

function loadTasks(data) {
  const tasks = new Map(data.tasks.map(row => [row.id, { row, rules: [], checks: new Map() }]));
  for (const rule of data.rules) {
    requireValue(tasks.has(rule.task_id), "The backup contains a rule for a missing task.");
    tasks.get(rule.task_id).rules.push(rule);
  }
  for (const task of tasks.values()) task.rules.sort((a, b) => a.since.localeCompare(b.since));
  for (const check of data.checkins) {
    requireValue(tasks.has(check.task_id), "The backup contains progress for a missing task.");
    tasks.get(check.task_id).checks.set(check.day, check.percent);
  }
  return tasks;
}

function ruleOn(task, day) {
  return task.rules.findLast(rule => rule.since <= day);
}

export function readBackup(input, today) {
  const legacy = input?.format === "daily-tracker-v1";
  requireValue(legacy || input?.format === backupFormat, "Choose a Daily Tracker JSON backup.");
  const data = emptyTracker();
  const tables = {
    tasks: ["id", "name", "icon", "start"],
    rules: ["task_id", "since", "schedule", "active", "allow_partial"],
    checkins: ["task_id", "day", "percent"],
    holidays: ["day"],
    rest_days: ["day"],
  };
  for (const [table, columns] of Object.entries(tables)) {
    if (legacy && table === "rest_days") continue;
    const history = table === "rules" || table === "checkins";
    const fields = legacy && history ? columns.slice(0, -1) : columns;
    const error = `Invalid ${table} entry in the backup.`;
    requireValue(Array.isArray(input[table]), `The backup is missing its ${table} list.`);
    const seen = new Set();
    for (const entry of input[table]) {
      requireValue(entry && typeof entry === "object" && Object.keys(entry).length === fields.length
        && fields.every(field => Object.hasOwn(entry, field)), error);
      const row = { ...entry };
      if (legacy && table === "rules") row.allow_partial = 0;
      if (legacy && table === "checkins") row.percent = 100;
      const day = row.start ?? row.since ?? row.day;
      requireValue(validDay(day) && day >= "1900-01-01" && (!history || day <= today),
        "The backup contains an invalid history date.");
      if (table === "tasks" || history) {
        const id = row.id ?? row.task_id;
        requireValue(Number.isSafeInteger(id) && id > 0, error);
      }
      if (table === "tasks") {
        requireValue(validName(row.name) && icons.includes(row.icon), error);
      } else if (table === "rules") {
        requireValue(typeof row.schedule === "string" && Object.hasOwn(schedules, row.schedule)
          && [0, 1].includes(row.active) && [0, 1].includes(row.allow_partial), error);
      } else if (table === "checkins") {
        requireValue(Number.isInteger(row.percent) && row.percent > 0 && row.percent <= 100, error);
      }
      const key = row.id ?? `${row.task_id ?? ""}:${day}`;
      requireValue(!seen.has(key), `Duplicate ${table} entry in the backup.`);
      seen.add(key);
      data[table].push(row);
    }
  }
  data.tasks.sort((a, b) => a.id - b.id);
  for (const task of loadTasks(data).values()) {
    requireValue(task.rules[0]?.since <= task.row.start, "The backup has incomplete task history.");
    for (const [day, percent] of task.checks) {
      requireValue(day >= task.row.start, "The backup has progress before a task started.");
      requireValue(percent === 100 || ruleOn(task, day).allow_partial,
        "The backup contains partial progress for a checkmark-only task.");
    }
  }
  return data;
}

function calendar(data) {
  return {
    holidays: new Set(data.holidays.map(row => row.day)),
    rest: new Set(data.rest_days.map(row => row.day)),
  };
}

function dueRule(task, day, dates) {
  if (day < task.row.start || dates.rest.has(day)) return;
  const rule = ruleOn(task, day);
  if (!rule?.active) return;
  const weekend = dates.holidays.has(day) || [0, 6].includes(new Date(day).getUTCDay());
  if (rule.schedule === "everyday" || rule.schedule === (weekend ? "weekends" : "weekdays")) return rule;
}

function summary(task, rule = task.rules.at(-1)) {
  return { ...task.row, schedule: rule.schedule, active: !!rule.active, allow_partial: !!rule.allow_partial };
}

export function dayView(data, day, today) {
  requireValue(validDay(day), "Use a valid calendar date.");
  const dates = calendar(data);
  const tasks = [...loadTasks(data).values()];
  const due = [];
  for (const task of tasks) {
    const rule = dueRule(task, day, dates);
    if (!rule) continue;
    const percent = task.checks.get(day) ?? 0;
    due.push({ ...summary(task, rule), percent, done: percent === 100 });
  }
  const earliest = shift(today, -correctionDays);
  return {
    today, day, correction_start: earliest, editable: earliest <= day && day <= today && !dates.rest.has(day),
    tasks: tasks.map(task => summary(task)), due,
    holidays: [...dates.holidays].sort(), rest_days: [...dates.rest].sort(),
  };
}

function setRule(data, id, today, schedule, active, partial) {
  const rule = { task_id: id, since: today, schedule, active: Number(active), allow_partial: Number(partial) };
  const existing = data.rules.find(row => row.task_id === id && row.since === today);
  if (existing) Object.assign(existing, rule);
  else data.rules.push(rule);
}

function saveTask(data, fields, today, task) {
  const { name, icon, start, schedule } = fields;
  const current = task?.rules.at(-1);
  const partial = fields.allow_partial === undefined ? !!current?.allow_partial : fields.allow_partial;
  requireValue(validName(name), "Enter a task name between 1 and 100 characters.");
  requireValue(icons.includes(icon) && Object.hasOwn(schedules, schedule), "Choose a task icon and schedule.");
  requireValue(typeof partial === "boolean", "Choose whether to allow partial progress.");
  requireValue(validDay(start), "Use a valid calendar date.");
  if (task && task.row.start <= today) {
    requireValue(start === task.row.start, "A task that has started cannot change its start date.");
  } else {
    requireValue(start >= today, "New tasks must start today or later.");
  }
  const values = { name: name.trim(), icon, start };
  if (!task) {
    const id = (data.tasks.at(-1)?.id ?? 0) + 1;
    requireValue(Number.isSafeInteger(id), "Cannot allocate another task ID.");
    data.tasks.push({ id, ...values });
    setRule(data, id, today, schedule, true, partial);
    return;
  }
  const percent = task.checks.get(today) ?? 0;
  requireValue(partial || percent === 0 || percent === 100,
    "Set today's progress to 0% or 100% before turning off partial progress.");
  Object.assign(task.row, values);
  if (schedule !== current.schedule || partial !== !!current.allow_partial) {
    setRule(data, task.row.id, today, schedule, current.active, partial);
  }
}

export function change(data, path, input, today) {
  if (path === "tasks") {
    requireValue(Array.isArray(input.tasks) && input.tasks.length, "Choose at least one task to add.");
    for (const task of input.tasks) saveTask(data, task, today);
    return;
  }
  const { day } = input;
  if (path === "holidays" || path === "rest-days") {
    const rest = path === "rest-days";
    const marked = rest ? input.rest : input.holiday;
    requireValue(validDay(day) && typeof marked === "boolean", "Choose a valid calendar entry.");
    requireValue(day >= (rest ? shift(today, -correctionDays) : today),
      rest ? "Rest days more than seven days ago cannot be changed." : "Past bank holidays cannot be changed.");
    const rows = rest ? data.rest_days : data.holidays;
    const index = rows.findIndex(row => row.day === day);
    if (marked && index < 0) rows.push({ day });
    if (!marked && index >= 0) rows.splice(index, 1);
    return;
  }
  const match = /^tasks\/(\d+)(?:\/(active|check))?$/.exec(path);
  requireValue(match, "Unknown tracker action.");
  const id = Number(match[1]);
  const task = loadTasks(data).get(id);
  requireValue(task, "This task no longer exists. Refresh the page.");
  if (!match[2]) return saveTask(data, input, today, task);
  if (match[2] === "active") {
    requireValue(typeof input.active === "boolean", "Choose whether to activate this task.");
    const current = task.rules.at(-1);
    return setRule(data, id, today, current.schedule, input.active, current.allow_partial);
  }
  requireValue(validDay(day) && day >= shift(today, -correctionDays) && day <= today,
    "Only today and the previous seven days can be updated.");
  const rule = dueRule(task, day, calendar(data));
  requireValue(rule, "This task is not assigned on that date.");
  requireValue(!("percent" in input && "done" in input), "Send either a percentage or a checkmark, not both.");
  const percent = typeof input.done === "boolean" ? Number(input.done) * 100 : input.percent;
  requireValue(Number.isInteger(percent) && percent >= 0 && percent <= 100, "Enter a whole percentage from 0 to 100.");
  requireValue(rule.allow_partial || percent === 0 || percent === 100,
    "This task does not allow partial progress on that date.");
  const index = data.checkins.findIndex(row => row.task_id === id && row.day === day);
  if (index < 0) {
    if (percent) data.checkins.push({ task_id: id, day, percent });
  } else if (percent) {
    data.checkins[index].percent = percent;
  } else {
    data.checkins.splice(index, 1);
  }
}

export function progress(data, period, today) {
  const dates = calendar(data);
  let first = data.tasks.reduce((start, task) => task.start < start ? task.start : start, today);
  if (period !== "all") {
    requireValue(["7", "30", "90", "month"].includes(period), "Choose an available progress period.");
    const cutoff = period === "month" ? `${today.slice(0, 7)}-01` : shift(today, 1 - Number(period));
    if (cutoff > first) first = cutoff;
  }
  const days = new Map();
  for (let day = first; day && day <= today; day = shift(day, 1)) {
    days.set(day, { day, assigned: 0, done: 0, percent_sum: 0, rest: dates.rest.has(day) });
  }
  const result = { tasks: [], days: [...days.values()], assigned: 0, done: 0, percent_sum: 0, tracked: 0, perfect: 0 };
  for (const task of loadTasks(data).values()) {
    const stats = { ...summary(task), assigned: 0, done: 0, percent_sum: 0, streak: 0, longest: 0, points: [] };
    // Streaks cover all assigned days, even when the chart is filtered.
    for (let day = task.row.start; day && day <= today; day = shift(day, 1)) {
      if (!dueRule(task, day, dates)) continue;
      const percent = task.checks.get(day) ?? 0;
      if (percent) stats.longest = Math.max(stats.longest, ++stats.streak);
      else if (day < today) stats.streak = 0;
      if (day < first) continue;
      for (const counts of [stats, days.get(day), result]) {
        counts.assigned++;
        if (percent === 100) counts.done++;
        counts.percent_sum += percent;
      }
      stats.points.push({ day, assigned: stats.assigned, done: stats.done, percent_sum: stats.percent_sum });
    }
    if (stats.assigned || stats.active) result.tasks.push(stats);
  }
  for (const day of days.values()) {
    if (!day.assigned) continue;
    result.tracked++;
    if (day.assigned === day.done) result.perfect++;
  }
  return result;
}
