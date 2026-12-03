// Planner logic with no screen or storage code, so it can be tested on its own.
// Dates are stored as "YYYY-MM-DD" strings (a "date key") and times as "HH:MM",
// which avoids time-zone surprises and sorts correctly as plain text.

const PlannerModel = (() => {
  const WEEKDAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function pad(number) {
    return String(number).padStart(2, '0');
  }

  function toDateKey(date) {
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function parseDateKey(dateKey) {
    const [year, month, day] = dateKey.split('-').map(Number);
    return new Date(year, month - 1, day);
  }

  function addDays(dateKey, days) {
    const date = parseDateKey(dateKey);
    date.setDate(date.getDate() + days);
    return toDateKey(date);
  }

  // Whole days from one date key to another (negative if "to" is earlier).
  function daysBetween(from, to) {
    return Math.round((parseDateKey(to) - parseDateKey(from)) / (24 * 60 * 60 * 1000));
  }

  function isValidDateKey(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateKey(parseDateKey(value)) === value;
  }

  function isValidTime(value) {
    return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  }

  function isValidLink(value) {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' || url.protocol === 'http:';
    } catch {
      return false;
    }
  }

  // ---------- Colors ----------

  // Classes (and their assignments) use pastels; RSOs and events use earthy, muted colors,
  // so school and RSOs are easy to tell apart.
  const CLASS_COLORS = [
    { name: 'Rose', value: '#f4a6a6' },
    { name: 'Peach', value: '#f8c4a0' },
    { name: 'Butter', value: '#f3dd8c' },
    { name: 'Mint', value: '#a8dfbf' },
    { name: 'Aqua', value: '#9fdcd6' },
    { name: 'Baby blue', value: '#a9c6f5' },
    { name: 'Lavender', value: '#c9b3ec' },
    { name: 'Blush', value: '#f2b3d6' },
  ];
  const RSO_COLORS = [
    { name: 'Terracotta', value: '#b5654a' },
    { name: 'Clay', value: '#c08a5b' },
    { name: 'Mustard', value: '#b8962e' },
    { name: 'Olive', value: '#7d8445' },
    { name: 'Sage', value: '#8a9f7e' },
    { name: 'Slate', value: '#5f7891' },
    { name: 'Plum', value: '#7d5a73' },
    { name: 'Dusty rose', value: '#b07f86' },
  ];
  // The bold colors used before 2026-10-22, in the same order as the lists above.
  const OLD_BOLD_COLORS = ['#e5484d', '#f76b15', '#c99a06', '#30a46c', '#12a594', '#3e63dd', '#8e4ec6', '#d6409f'];

  // The color for a new class: the first one no class uses yet, or once all are taken,
  // the one used least, so classes stay as easy to tell apart as they can.
  function suggestClassColor(classes) {
    const uses = (color) => classes.filter((plannerClass) => plannerClass.color === color.value).length;
    const fewestUses = Math.min(...CLASS_COLORS.map(uses));
    return CLASS_COLORS.find((color) => uses(color) === fewestUses).value;
  }

  // Switches anything saved with an old bold color to its match in the new palettes.
  function updateOldColors(state) {
    const swap = (item, palette) => {
      const index = OLD_BOLD_COLORS.indexOf(item.color);
      if (index !== -1) {
        item.color = palette[index].value;
      }
    };
    state.classes.forEach((plannerClass) => swap(plannerClass, CLASS_COLORS));
    (state.rsos || []).forEach((rso) => swap(rso, RSO_COLORS));
    (state.events || []).forEach((standalone) => swap(standalone, RSO_COLORS));
    return state;
  }

  // ---------- Semesters ----------

  // A guess at the semester after this one: Spring after Fall, Fall after Spring (or Summer).
  function nextSemesterGuess(semester) {
    const year = Number(semester.startDate.slice(0, 4));
    const startsInFall = semester.startDate.slice(5, 7) >= '08';
    return startsInFall ? defaultSemester(new Date(year + 1, 0, 1)) : defaultSemester(new Date(year, 8, 1));
  }

  function validateSemester(semester) {
    const errors = [];
    if (!semester.name.trim()) {
      errors.push('Give the semester a name, like Spring 2027.');
    }
    if (!isValidDateKey(semester.startDate) || !isValidDateKey(semester.endDate)) {
      errors.push('Pick a start and end date.');
    } else if (semester.startDate > semester.endDate) {
      errors.push('The end date must be after the start date.');
    }
    // The finals dates are optional; without them, classes run until the semester ends.
    const { lastClassDate, finalsStartDate } = semester;
    if (errors.length === 0 && lastClassDate) {
      if (!isValidDateKey(lastClassDate) || lastClassDate < semester.startDate || lastClassDate > semester.endDate) {
        errors.push('The last day of classes must be during the semester.');
      }
    }
    if (errors.length === 0 && finalsStartDate) {
      if (!lastClassDate) {
        errors.push('Add the last day of classes too, so finals know when to start.');
      } else if (!isValidDateKey(finalsStartDate) || finalsStartDate <= lastClassDate || finalsStartDate > semester.endDate) {
        errors.push('Finals must start after the last day of classes and by the day the semester ends.');
      }
    }
    return errors;
  }

  // Adds a semester and switches to it. Everything from the old semester stays saved but
  // hidden. The RSOs in keepRsoIds carry over; the rest end with the old semester.
  // Spring keeps the old semester's school year end; a semester starting after it gets its own.
  function startNewSemester(state, fields, keepRsoIds, newSemesterId) {
    const previous = state.semesters.find((semester) => semester.id === state.currentSemesterId);
    const previousYearEnd = schoolYearEnd(previous);
    const semester = { id: newSemesterId, ...fields };
    semester.schoolYearEndDate = fields.startDate <= previousYearEnd ? previousYearEnd : schoolYearEnd(semester);
    state.semesters.push(semester);
    for (const rso of currentRsos(state)) {
      if (keepRsoIds.includes(rso.id)) {
        rso.semesterIds = [...rsoSemesterIds(rso), newSemesterId];
      } else {
        rso.lasts = 'semester';
      }
    }
    state.currentSemesterId = newSemesterId;
    return state;
  }

  // A sensible starting semester based on today's date; the user can edit it.
  function defaultSemester(today) {
    const year = today.getFullYear();
    const month = today.getMonth() + 1;
    if (month >= 8) {
      return { name: `Fall ${year}`, startDate: `${year}-08-24`, endDate: `${year}-12-18` };
    }
    if (month <= 5) {
      return { name: `Spring ${year}`, startDate: `${year}-01-20`, endDate: `${year}-05-15` };
    }
    return { name: `Summer ${year}`, startDate: `${year}-06-01`, endDate: `${year}-08-01` };
  }

  // Every date an assignment is due, skipping dates the user removed.
  function occurrenceDates(assignment) {
    if (assignment.kind === 'once') {
      return [assignment.dueDate];
    }
    const skipped = new Set(assignment.skippedDates);
    const dates = [];
    for (let date = assignment.startDate; date <= assignment.endDate; date = addDays(date, 1)) {
      if (assignment.days.includes(parseDateKey(date).getDay()) && !skipped.has(date)) {
        dates.push(date);
      }
    }
    return dates;
  }

  // ---------- Finals ----------

  function currentSemesterOf(state) {
    return state.semesters.find((semester) => semester.id === state.currentSemesterId);
  }

  // After the last day of classes, classes stop meeting and repeating homework stops being due.
  function classesOverOn(state, date) {
    const { lastClassDate } = currentSemesterOf(state);
    return Boolean(lastClassDate) && date > lastClassDate;
  }

  // 'reading' for the days between the last class and the first day of finals, 'finals'
  // from then until the semester ends, or null.
  function finalsDayKind(state, date) {
    const semester = currentSemesterOf(state);
    if (!semester.finalsStartDate || date > semester.endDate) {
      return null;
    }
    if (date >= semester.finalsStartDate) {
      return 'finals';
    }
    return classesOverOn(state, date) ? 'reading' : null;
  }

  // ---------- Breaks ----------

  const BREAK_THEMES = ['fall', 'winter', 'spring', 'summer', 'party'];

  // Data saved before breaks existed has no breaks list.
  function breaksOf(state) {
    return (state.breaks || []).filter((schoolBreak) => schoolBreak.semesterId === state.currentSemesterId);
  }

  function breakOn(state, date) {
    return breaksOf(state).find((schoolBreak) => schoolBreak.startDate <= date && date <= schoolBreak.endDate) || null;
  }

  // Breaks that cover any of the given dates, in date order.
  function breaksDuring(state, dates) {
    return breaksOf(state)
      .filter((schoolBreak) => dates.some((date) => schoolBreak.startDate <= date && date <= schoolBreak.endDate))
      .sort((a, b) => a.startDate.localeCompare(b.startDate));
  }

  // Whether a break covers Monday through Friday of the week starting on weekStart.
  function coversSchoolWeek(schoolBreak, weekStart) {
    return schoolBreak.startDate <= weekStart && addDays(weekStart, 4) <= schoolBreak.endDate;
  }

  // Whether a break covers at least one whole school week anywhere.
  function hasFullSchoolWeek(schoolBreak) {
    const start = startOfWeek(schoolBreak.startDate);
    const firstMonday = start === schoolBreak.startDate ? start : addDays(start, 7);
    return coversSchoolWeek(schoolBreak, firstMonday);
  }

  // The breaks whose banner shows on the week starting weekStart. A break long enough to have a
  // whole school week shows its banner only on those weeks, so a break that starts on a Friday
  // doesn't put a banner on the week before (that Friday still counts as a break day). A short
  // break with no whole week shows on the week it falls in.
  function bannerBreaks(state, weekStart) {
    const week = Array.from({ length: 7 }, (_, offset) => addDays(weekStart, offset));
    return breaksDuring(state, week).filter((schoolBreak) => !hasFullSchoolWeek(schoolBreak) || coversSchoolWeek(schoolBreak, weekStart));
  }

  // The next breaks, soonest first: one happening now is { ongoing: true, daysLeft }, one still
  // coming is { ongoing: false, daysUntil }, however far away. Empty when there are none left.
  function upcomingBreaks(state, todayKey, count = 2) {
    return breaksOf(state)
      .filter((candidate) => candidate.endDate >= todayKey)
      .sort((a, b) => a.startDate.localeCompare(b.startDate))
      .slice(0, count)
      .map((schoolBreak) =>
        schoolBreak.startDate <= todayKey
          ? { schoolBreak, ongoing: true, daysLeft: daysBetween(todayKey, schoolBreak.endDate) }
          : { schoolBreak, ongoing: false, daysUntil: daysBetween(todayKey, schoolBreak.startDate) },
      );
  }

  // A starting theme from the month a break begins: Sep–Nov fall, Dec–Feb winter,
  // Mar–May spring, Jun–Aug summer. (Party is only picked by hand.)
  function guessBreakTheme(startDate) {
    const month = parseDateKey(startDate).getMonth() + 1;
    if (month >= 9 && month <= 11) {
      return 'fall';
    }
    if (month === 12 || month <= 2) {
      return 'winter';
    }
    return month <= 5 ? 'spring' : 'summer';
  }

  function validateBreak(schoolBreak) {
    const errors = [];
    if (!schoolBreak.name.trim()) {
      errors.push('Give the break a name, like Thanksgiving break.');
    }
    if (!isValidDateKey(schoolBreak.startDate) || !isValidDateKey(schoolBreak.endDate)) {
      errors.push('Pick the first and last day of the break.');
    } else if (schoolBreak.endDate < schoolBreak.startDate) {
      errors.push('The last day must be on or after the first day.');
    }
    if (!BREAK_THEMES.includes(schoolBreak.theme)) {
      errors.push('Pick a theme.');
    }
    return errors;
  }

  function isOccurrenceDone(assignment, date) {
    return assignment.kind === 'once' ? assignment.done : assignment.doneDates.includes(date);
  }

  // A class with dates (like an 8-week class) only runs between them; without dates it runs all semester.
  function classRunsOn(plannerClass, date) {
    return !plannerClass.startDate || (date >= plannerClass.startDate && date <= plannerClass.endDate);
  }

  function validateClassDates({ startDate, endDate }, semester) {
    if (!isValidDateKey(startDate) || !isValidDateKey(endDate)) {
      return ['Pick a start and end date for the class.'];
    }
    if (startDate > endDate) {
      return ['The class must end after it starts.'];
    }
    if (startDate < semester.startDate || endDate > semester.endDate) {
      return ['The class dates must be during the semester.'];
    }
    return [];
  }

  // One entry per due date for the current semester, sorted soonest first.
  function buildDueList(state) {
    const classesById = new Map(state.classes.map((plannerClass) => [plannerClass.id, plannerClass]));
    const items = [];
    for (const assignment of state.assignments) {
      if (assignment.semesterId !== state.currentSemesterId) {
        continue;
      }
      for (const date of occurrenceDates(assignment)) {
        // Repeating assignments take break days and finals off and stop outside their class's
        // dates; one-time ones were entered on purpose.
        const plannerClass = classesById.get(assignment.classId);
        if (assignment.kind === 'weekly' && (breakOn(state, date) || classesOverOn(state, date) || (plannerClass && !classRunsOn(plannerClass, date)))) {
          continue;
        }
        items.push({
          assignment,
          plannerClass: plannerClass || null,
          date,
          time: assignment.dueTime,
          done: isOccurrenceDone(assignment, date),
          note: noteFor(assignment, date),
          minutes: estimateFor(assignment, date),
        });
      }
    }
    items.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) || a.assignment.title.localeCompare(b.assignment.title));
    return items;
  }

  // Assignments made before the "late work allowed" setting existed count as allowing it.
  function allowsLateWork(assignment) {
    return assignment.lateAllowed !== false;
  }

  // Where an item stands right now: 'done', 'upcoming', 'overdue' (past due, late work
  // allowed), or 'missed' (past due, no late work). nowTime is "HH:MM".
  function itemStatus(item, todayKey, nowTime) {
    if (item.done) {
      return 'done';
    }
    const isPastDue = item.date < todayKey || (item.date === todayKey && item.time < nowTime);
    if (!isPastDue) {
      return 'upcoming';
    }
    return allowsLateWork(item.assignment) ? 'overdue' : 'missed';
  }

  // The Monday of the week containing dateKey.
  function startOfWeek(dateKey) {
    const weekday = parseDateKey(dateKey).getDay();
    return addDays(dateKey, -((weekday + 6) % 7));
  }

  // A list with the unchecked items first and the checked ones after, each part still in due order,
  // so what's left to do sits at the top. Checking an item off sinks it; unchecking brings it back.
  function unfinishedFirst(items) {
    return [...items.filter((item) => !item.done), ...items.filter((item) => item.done)];
  }

  // Planner columns for one week: Mon–Fri, then Saturday and Sunday together.
  // When viewing the current week, overdue items from earlier weeks go in overdue
  // (missed ones don't, since they can't be turned in). progress counts the week's items.
  function buildWeek(items, weekStart, todayKey, nowTime = '00:00') {
    const columns = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((label, index) => ({
      label,
      dates: [addDays(weekStart, index)],
      items: [],
    }));
    columns.push({ label: 'Weekend', dates: [addDays(weekStart, 5), addDays(weekStart, 6)], items: [] });
    const weekEnd = addDays(weekStart, 6);
    const isCurrentWeek = todayKey >= weekStart && todayKey <= weekEnd;
    const overdue = [];
    for (const item of items) {
      if (item.date >= weekStart && item.date <= weekEnd) {
        columns.find((column) => column.dates.includes(item.date)).items.push(item);
      } else if (isCurrentWeek && item.date < weekStart && itemStatus(item, todayKey, nowTime) === 'overdue') {
        overdue.push(item);
      }
    }
    for (const column of columns) {
      column.items = unfinishedFirst(column.items);
    }
    const weekItems = columns.flatMap((column) => column.items);
    const progress = { done: weekItems.filter((item) => item.done).length, total: weekItems.length };
    return { overdue, columns, progress };
  }

  // One day's assignments for the Day view, done ones included so progress adds up.
  // When the day is today, unfinished late-allowed items from earlier days go in overdue.
  // completed is everything checked off this semester, most recent first.
  function buildDay(items, date, todayKey, nowTime = '00:00') {
    const dayItems = unfinishedFirst(items.filter((item) => item.date === date));
    const overdue =
      date === todayKey ? items.filter((item) => item.date < date && itemStatus(item, todayKey, nowTime) === 'overdue') : [];
    const progress = { done: dayItems.filter((item) => item.done).length, total: dayItems.length };
    const completed = items.filter((item) => item.done).reverse();
    return { overdue, items: dayItems, progress, completed };
  }

  // One week as Buddy's Path: its assignment dates in due order as stones, and which stone the
  // buddy stands on: the first still to do. Missed work can't be finished in time, so the buddy
  // doesn't wait on it. buddyStone equals stones.length once none are left, which puts it at the chest.
  function buildPathWeek(items, weekStart, todayKey, nowTime = '00:00') {
    const weekEnd = addDays(weekStart, 6);
    const stones = items
      .filter((item) => item.date >= weekStart && item.date <= weekEnd)
      .map((item) => ({ item, status: itemStatus(item, todayKey, nowTime) }));
    const next = stones.findIndex((stone) => stone.status !== 'done' && stone.status !== 'missed');
    return { stones, buddyStone: next === -1 ? stones.length : next };
  }

  // Pulls one date out of a repeating assignment into its own one-time assignment,
  // keeping whether it was done. This is how "edit only this date" works.
  // ---------- Quick notes ----------
  // A short note for one date of an assignment ("problems 1–12 only"), shown under its title.
  // Notes are kept by date in assignment.notes, so a repeating assignment's dates each have
  // their own. A one-time assignment's note is kept under "once", so it survives a new due date.

  const NOTE_MAX_LENGTH = 200;

  function noteKey(assignment, date) {
    return assignment.kind === 'once' ? 'once' : date;
  }

  function noteFor(assignment, date) {
    return (assignment.notes || {})[noteKey(assignment, date)] || '';
  }

  // Saves the note (trimmed and shortened), or removes it when it's blank.
  function setNote(assignment, date, text) {
    const note = String(text).trim().slice(0, NOTE_MAX_LENGTH);
    const notes = { ...(assignment.notes || {}) };
    if (note) {
      notes[noteKey(assignment, date)] = note;
    } else {
      delete notes[noteKey(assignment, date)];
    }
    assignment.notes = notes;
  }

  // ---------- Time estimates ----------
  // About how many minutes an assignment takes. assignment.minutes is set in the form (for a
  // repeating one, every date's usual estimate); a repeating assignment's dates can each have
  // their own in assignment.dateMinutes, set from the ⋯ menu. null means no estimate.

  const MAX_ESTIMATE_MINUTES = 720;

  function isValidEstimate(minutes) {
    return Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_ESTIMATE_MINUTES;
  }

  function estimateFor(assignment, date) {
    const dateMinutes = assignment.kind === 'weekly' ? (assignment.dateMinutes || {})[date] : undefined;
    const minutes = dateMinutes !== undefined ? dateMinutes : assignment.minutes;
    return isValidEstimate(minutes) ? minutes : null;
  }

  // Sets one date's estimate. For a one-time assignment that's its only estimate; for a
  // repeating one, null goes back to the usual estimate.
  function setEstimate(assignment, date, minutes) {
    const value = isValidEstimate(minutes) ? minutes : null;
    if (assignment.kind === 'once') {
      assignment.minutes = value;
      return;
    }
    const dateMinutes = { ...(assignment.dateMinutes || {}) };
    if (value === null) {
      delete dateMinutes[date];
    } else {
      dateMinutes[date] = value;
    }
    assignment.dateMinutes = dateMinutes;
  }

  // The estimated minutes of items that aren't checked off, and how many of those have no estimate.
  function workLeft(items) {
    const unfinished = items.filter((item) => !item.done);
    return {
      minutes: unfinished.reduce((sum, item) => sum + (item.minutes || 0), 0),
      unestimated: unfinished.filter((item) => item.minutes === null).length,
    };
  }

  function detachOccurrence(series, date, newAssignmentId) {
    const wasDone = series.doneDates.includes(date);
    const note = noteFor(series, date);
    const minutes = estimateFor(series, date);
    setNote(series, date, '');
    setEstimate(series, date, null);
    series.skippedDates.push(date);
    series.doneDates = series.doneDates.filter((doneDate) => doneDate !== date);
    return {
      id: newAssignmentId,
      semesterId: series.semesterId,
      classId: series.classId,
      title: series.title,
      link: series.link,
      kind: 'once',
      dueDate: date,
      dueTime: series.dueTime,
      lateAllowed: allowsLateWork(series),
      done: wasDone,
      notes: note ? { once: note } : {},
      minutes,
    };
  }

  // A repeating assignment made from the class form. It runs from today to the end of
  // the semester; fields are the form's title, days, dueTime, link, and lateAllowed.
  function newRecurringAssignment(fields, { id, semesterId, classId, todayKey, semesterEndDate }) {
    return {
      id,
      semesterId,
      classId,
      kind: 'weekly',
      title: fields.title,
      days: fields.days,
      dueTime: fields.dueTime,
      link: fields.link,
      lateAllowed: fields.lateAllowed,
      startDate: todayKey,
      endDate: semesterEndDate,
      skippedDates: [],
      doneDates: [],
    };
  }

  // ---------- Calendar ----------

  // The hours the calendar shows unless a class starts earlier or ends later.
  const DEFAULT_CALENDAR_HOURS = { start: 8, end: 18 };

  function timeToMinutes(time) {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  }

  function minutesToTime(totalMinutes) {
    return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
  }

  // ---------- Plan my evening ----------
  // Assignments placed on the Calendar as blocks of time to work on them, kept in
  // state.plannedWork as { assignmentId, dueDate (which date of it), date, startTime, endTime }.
  // A block is as long as the assignment's time estimate, or an hour without one.

  const DEFAULT_PLAN_MINUTES = 60;

  function plannedWorkOf(state) {
    return (state.plannedWork || []).filter((plan) => plan.semesterId === state.currentSemesterId);
  }

  // The due date a plan is working toward now, or null when that date is gone. A one-time
  // assignment's plan follows its due date if it changes; a repeating one's date may have been
  // skipped (or split off to be edited on its own) since it was placed.
  function plannedDueDate(assignment, plan) {
    if (assignment.kind === 'once') {
      return assignment.dueDate;
    }
    return occurrenceDates(assignment).includes(plan.dueDate) ? plan.dueDate : null;
  }

  function isPlanned(state, assignmentId, dueDate) {
    const assignment = state.assignments.find((candidate) => candidate.id === assignmentId);
    return Boolean(assignment) && plannedWorkOf(state).some((plan) => plan.assignmentId === assignmentId && plannedDueDate(assignment, plan) === dueDate);
  }

  // What's left to place: work not checked off or missed, due by tomorrow, and not on the Calendar yet.
  function workToPlan(state, todayKey, nowTime) {
    const tomorrow = addDays(todayKey, 1);
    return buildDueList(state).filter(
      (item) => !item.done && item.date <= tomorrow && itemStatus(item, todayKey, nowTime) !== 'missed' && !isPlanned(state, item.assignment.id, item.date),
    );
  }

  // Places an item from the due list on a date, starting at startMinutes (staying within the day).
  function planWork(state, item, date, startMinutes, id) {
    const length = item.minutes || DEFAULT_PLAN_MINUTES;
    const plan = {
      id,
      semesterId: state.currentSemesterId,
      assignmentId: item.assignment.id,
      dueDate: item.date,
      date,
      ...shiftedTimes('00:00', minutesToTime(length), startMinutes),
    };
    state.plannedWork = [...(state.plannedWork || []), plan];
    return plan;
  }

  function plannedWorkOn(state, date) {
    const classesById = new Map(state.classes.map((plannerClass) => [plannerClass.id, plannerClass]));
    return plannedWorkOf(state)
      .filter((plan) => plan.date === date)
      .map((plan) => {
        const assignment = state.assignments.find((candidate) => candidate.id === plan.assignmentId);
        const dueDate = assignment && plannedDueDate(assignment, plan);
        if (!dueDate) {
          return null;
        }
        return {
          kind: 'plan',
          plan: { ...plan, dueDate },
          assignment,
          plannerClass: classesById.get(assignment.classId) || null,
          date,
          startTime: plan.startTime,
          endTime: plan.endTime,
          done: isOccurrenceDone(assignment, dueDate),
          cancelled: false,
        };
      })
      .filter(Boolean);
  }

  // ---------- Moving one-time things on the Calendar ----------

  // The one-time thing behind a calendar block that can be moved: an exam, quiz, one-date work
  // session, or event (standalone or an RSO's). null for anything else, including repeating
  // things, where "move this one" and "move them all" would be different questions.
  function findMovableItem(state, kind, id, rsoId) {
    const lists = {
      exam: state.exams,
      quiz: state.quizzes,
      work: state.workSessions,
      event: state.events,
      plan: state.plannedWork,
      'rso-event': ((state.rsos || []).find((rso) => rso.id === rsoId) || {}).events,
    };
    const item = (lists[kind] || []).find((candidate) => candidate.id === id) || null;
    return item && kind === 'work' && item.repeats ? null : item;
  }

  // New times for something moved to start at newStartMinutes, keeping its length and staying
  // within the day.
  function shiftedTimes(startTime, endTime, newStartMinutes) {
    const length = timeToMinutes(endTime) - timeToMinutes(startTime);
    const start = Math.min(Math.max(newStartMinutes, 0), 24 * 60 - 1 - length);
    return { startTime: minutesToTime(start), endTime: minutesToTime(start + length) };
  }

  // Returns a list of problems with new start and end times; empty means they're fine.
  function validateTimes(startTime, endTime) {
    if (!startTime || !endTime) {
      return ['Pick a start and an end time.'];
    }
    return endTime <= startTime ? ['The end time has to be after the start time.'] : [];
  }

  // Whether a weekly meeting happens on a date's weekday. An every-other-week meeting
  // (every: 2) also needs the date to be its first meeting or an even number of weeks after.
  function meetsOn(meeting, date) {
    if (!meeting.days.includes(parseDateKey(date).getDay())) {
      return false;
    }
    if (meeting.every !== 2) {
      return true;
    }
    const daysApart = daysBetween(startOfWeek(meeting.firstDate), startOfWeek(date));
    return date >= meeting.firstDate && (daysApart / 7) % 2 === 0;
  }

  // Returns a list of problems with a meeting time; empty means it is valid.
  function validateMeeting(meeting) {
    const errors = [];
    if (meeting.days.length === 0) {
      errors.push('Pick at least one day.');
    }
    if (meeting.every === 2 && !isValidDateKey(meeting.firstDate)) {
      errors.push('Pick the date of the first meeting.');
    } else if (meeting.every === 2 && !meeting.days.includes(parseDateKey(meeting.firstDate).getDay())) {
      errors.push(`The first meeting is on a ${WEEKDAY_NAMES[parseDateKey(meeting.firstDate).getDay()]}, so pick that day too.`);
    }
    if (!isValidTime(meeting.startTime) || !isValidTime(meeting.endTime)) {
      errors.push('Pick a start and end time.');
    } else if (meeting.endTime <= meeting.startTime) {
      errors.push('The end time must be after the start time.');
    }
    return errors;
  }

  // Places one day's blocks so overlapping ones sit side by side. Each block gets a
  // lane (0, 1, ...) and laneCount, the number of lanes in its group of overlapping blocks.
  function assignLanes(blocks) {
    blocks.sort((a, b) => a.startTime.localeCompare(b.startTime) || a.endTime.localeCompare(b.endTime));
    let group = [];
    let laneEnds = [];
    let groupEnd = '';
    const closeGroup = () => {
      for (const block of group) {
        block.laneCount = laneEnds.length;
      }
    };
    for (const block of blocks) {
      if (group.length > 0 && block.startTime >= groupEnd) {
        closeGroup();
        group = [];
        laneEnds = [];
      }
      let lane = laneEnds.findIndex((end) => end <= block.startTime);
      if (lane === -1) {
        lane = laneEnds.length;
        laneEnds.push(block.endTime);
      } else {
        laneEnds[lane] = block.endTime;
      }
      block.lane = lane;
      groupEnd = group.length === 0 || block.endTime > groupEnd ? block.endTime : groupEnd;
      group.push(block);
    }
    closeGroup();
    return blocks;
  }

  function isMeetingCancelled(meeting, date) {
    return (meeting.cancelledDates || []).includes(date);
  }

  // Every class meeting on one date (only inside the current semester and not on a break),
  // including cancelled ones, which are marked so the calendar can show them faded.
  function classMeetingsOn(state, date) {
    const semester = currentSemesterOf(state);
    if (date < semester.startDate || date > semester.endDate || breakOn(state, date) || classesOverOn(state, date)) {
      return [];
    }
    const weekday = parseDateKey(date).getDay();
    const meetings = [];
    for (const plannerClass of state.classes) {
      if (plannerClass.semesterId !== state.currentSemesterId || !classRunsOn(plannerClass, date)) {
        continue;
      }
      for (const meeting of plannerClass.meetings || []) {
        if (meeting.days.includes(weekday)) {
          meetings.push({
            plannerClass,
            meeting,
            date,
            startTime: meeting.startTime,
            endTime: meeting.endTime,
            cancelled: isMeetingCancelled(meeting, date),
          });
        }
      }
    }
    return meetings.sort((a, b) => a.startTime.localeCompare(b.startTime));
  }

  // Data saved before exams existed has no exams list.
  function examsOf(state) {
    return (state.exams || []).filter((exam) => exam.semesterId === state.currentSemesterId);
  }

  // Quizzes are booked times (like a CBTF slot). Unlike exams, they can be on a weekend,
  // don't replace a class meeting, and aren't in the exam countdown.
  function quizzesOf(state) {
    return (state.quizzes || []).filter((quiz) => quiz.semesterId === state.currentSemesterId);
  }

  // Returns a list of problems with an exam (or, with kind 'quiz', a quiz); empty means it is valid.
  function validateExam(exam, kind = 'exam') {
    const errors = [];
    if (!exam.title.trim()) {
      errors.push(kind === 'quiz' ? 'Give the quiz a name, like Quiz 5.' : 'Give the exam a name, like Midterm 1.');
    }
    if (!exam.classId) {
      errors.push(`Pick the class this ${kind} is for.`);
    }
    if (!isValidDateKey(exam.date)) {
      errors.push(`Pick the ${kind} date.`);
    } else if (kind === 'exam' && [0, 6].includes(parseDateKey(exam.date).getDay())) {
      errors.push('The calendar shows Monday to Friday, so pick a weekday.');
    }
    if (!isValidTime(exam.startTime) || !isValidTime(exam.endTime)) {
      errors.push('Pick a start and end time.');
    } else if (exam.endTime <= exam.startTime) {
      errors.push('The end time must be after the start time.');
    }
    return errors;
  }

  // ---------- RSOs ----------

  // The last day of the school year (fall + spring). Semesters saved before this setting
  // existed use May 15 after a fall semester, or the semester's own end otherwise.
  function schoolYearEnd(semester) {
    if (semester.schoolYearEndDate) {
      return semester.schoolYearEndDate;
    }
    const startYear = Number(semester.startDate.slice(0, 4));
    return semester.startDate.slice(5, 7) >= '08' ? `${startYear + 1}-05-15` : semester.endDate;
  }

  // The semesters an RSO belongs to: the one it was added in, plus any it was carried
  // into. RSOs saved before carrying over existed only have semesterId.
  function rsoSemesterIds(rso) {
    return rso.semesterIds || [rso.semesterId];
  }

  // Whether an RSO meets around a date: during any of its semesters, and if it lasts all
  // year, on through the end of its latest semester's school year.
  function rsoActiveOn(state, rso, date) {
    const semesters = rsoSemesterIds(rso)
      .map((id) => state.semesters.find((semester) => semester.id === id))
      .filter(Boolean)
      .sort((a, b) => a.startDate.localeCompare(b.startDate));
    return semesters.some((semester, index) => {
      const isLatest = index === semesters.length - 1;
      const endDate = isLatest && rso.lasts === 'year' ? schoolYearEnd(semester) : semester.endDate;
      return semester.startDate <= date && date <= endDate;
    });
  }

  // Data saved before RSOs existed has no RSO lists.
  function rsosOf(state) {
    return state.rsos || [];
  }

  // The RSOs that belong to the semester being viewed, for lists and forms.
  function currentRsos(state) {
    return rsosOf(state).filter((rso) => rsoSemesterIds(rso).includes(state.currentSemesterId));
  }

  // Every RSO meeting on one date (not on a break), including cancelled ones.
  // RSOs take breaks and finals days off (reading days still meet). Their one-time events
  // still show, since those were added for that day.
  function rsoMeetingsOn(state, date) {
    if (breakOn(state, date) || finalsDayKind(state, date) === 'finals') {
      return [];
    }
    const meetings = [];
    for (const rso of rsosOf(state)) {
      if (!rsoActiveOn(state, rso, date)) {
        continue;
      }
      for (const meeting of rso.meetings) {
        if (meetsOn(meeting, date)) {
          meetings.push({ kind: 'rso-meeting', rso, meeting, date, startTime: meeting.startTime, endTime: meeting.endTime, cancelled: isMeetingCancelled(meeting, date) });
        }
      }
    }
    return meetings;
  }

  // One-time events on one date: each RSO's own events, then events that stand on their own
  // (a concert, a career fair). They show even on break days, since they were added for that day.
  function eventsOn(state, date) {
    const blocks = [];
    for (const rso of rsosOf(state)) {
      for (const rsoEvent of rso.events || []) {
        if (rsoEvent.date === date) {
          blocks.push({ kind: 'rso-event', rso, event: rsoEvent, date, startTime: rsoEvent.startTime, endTime: rsoEvent.endTime, cancelled: false });
        }
      }
    }
    for (const standalone of state.events || []) {
      if (standalone.date === date) {
        blocks.push({ kind: 'event', event: standalone, date, startTime: standalone.startTime, endTime: standalone.endTime, cancelled: false });
      }
    }
    return blocks;
  }

  // Returns a list of problems with a one-time event (an RSO's or a standalone one); empty means it is valid.
  function validateEvent(event) {
    const errors = [];
    if (!event.title.trim()) {
      errors.push('Give the event a name, like Fall social.');
    }
    if (!isValidDateKey(event.date)) {
      errors.push('Pick the event date.');
    }
    if (!isValidTime(event.startTime) || !isValidTime(event.endTime)) {
      errors.push('Pick a start and end time.');
    } else if (event.endTime <= event.startTime) {
      errors.push('The end time must be after the start time.');
    }
    return errors;
  }

  // ---------- Search ----------
  // Finds assignments by name, class name, or note, and exams by name or class name. Every word
  // typed has to appear somewhere (in any order, ignoring capitals), so "phys lab" finds PHYS 211's
  // labs. Upcoming work comes first, soonest first; past work after, most recent first.

  function searchWords(query) {
    return String(query).toLowerCase().split(/\s+/).filter(Boolean);
  }

  function matchesAll(words, ...texts) {
    const haystack = texts.filter(Boolean).join(' ').toLowerCase();
    return words.every((word) => haystack.includes(word));
  }

  function searchPlanner(state, query, todayKey, nowTime) {
    const words = searchWords(query);
    if (words.length === 0) {
      return { upcoming: [], past: [], exams: [] };
    }
    const items = buildDueList(state).filter((item) => matchesAll(words, item.assignment.title, item.plannerClass && item.plannerClass.name, item.note));
    const isPast = (item) => item.date < todayKey || (item.date === todayKey && item.time < nowTime);
    const classesById = new Map(state.classes.map((plannerClass) => [plannerClass.id, plannerClass]));
    const exams = examsOf(state)
      .map((exam) => ({ exam, plannerClass: classesById.get(exam.classId) }))
      .filter(({ exam, plannerClass }) => plannerClass && matchesAll(words, exam.title, plannerClass.name))
      .sort((a, b) => (a.exam.date + a.exam.startTime).localeCompare(b.exam.date + b.exam.startTime));
    return {
      upcoming: items.filter((item) => !isPast(item)),
      past: items.filter(isPast).reverse(),
      exams,
    };
  }

  // ---------- Exam study plans ----------
  // A study plan adds "Study for Midterm 2" checklist items on days before an exam, each with a
  // time estimate. They're ordinary one-time assignments, marked with studyFor (the exam's id)
  // so a second plan for the same exam doesn't add a day twice.

  const STUDY_PLAN_DAYS = 4;
  const STUDY_PLAN_MAX_DAYS = 7;
  const STUDY_PLAN_MINUTES = 45;

  // The days before the exam that could get a session, earliest first, leaving out days already
  // past. planned marks days that already have a session for this exam.
  function studyPlanDays(state, exam, daysBefore, todayKey) {
    const planned = new Set(state.assignments.filter((assignment) => assignment.studyFor === exam.id).map((assignment) => assignment.dueDate));
    const days = [];
    for (let back = daysBefore; back >= 1; back -= 1) {
      const date = addDays(exam.date, -back);
      if (date >= todayKey) {
        days.push({ date, planned: planned.has(date) });
      }
    }
    return days;
  }

  function makeStudySessions(exam, dates, minutes, newId) {
    return [...dates].sort().map((date) => ({
      id: newId(),
      semesterId: exam.semesterId,
      classId: exam.classId,
      title: `Study for ${exam.title}`,
      link: '',
      kind: 'once',
      dueDate: date,
      dueTime: '23:59',
      lateAllowed: true,
      done: false,
      notes: {},
      minutes,
      studyFor: exam.id,
    }));
  }

  // ---------- Work sessions ----------

  // Time set aside to work on a class outside of class. Each is one date, or with repeats on,
  // the chosen weekdays from that date on. Nothing about them counts for the Study Buddy.
  function workSessionsOf(state) {
    return (state.workSessions || []).filter((session) => session.semesterId === state.currentSemesterId);
  }

  // A repeating session keeps going through finals but takes breaks off, and stops with its
  // class and its semester. A one-time session shows on its date, since it was added for that day.
  function workSessionFallsOn(state, session, plannerClass, date) {
    if (!session.repeats) {
      return session.date === date;
    }
    return (
      date >= session.date &&
      date <= currentSemesterOf(state).endDate &&
      session.days.includes(parseDateKey(date).getDay()) &&
      classRunsOn(plannerClass, date) &&
      !breakOn(state, date)
    );
  }

  // Returns a list of problems with a work session; empty means it is valid.
  function validateWorkSession(session) {
    const errors = [];
    if (!session.classId) {
      errors.push('Pick the class this work session is for.');
    }
    if (!isValidDateKey(session.date)) {
      errors.push(session.repeats ? 'Pick the date the work session starts repeating.' : 'Pick the date.');
    }
    if (session.repeats && session.days.length === 0) {
      errors.push('Pick at least one day to repeat on.');
    }
    if (!isValidTime(session.startTime) || !isValidTime(session.endTime)) {
      errors.push('Pick a start and end time.');
    } else if (session.endTime <= session.startTime) {
      errors.push('The end time must be after the start time.');
    }
    return errors;
  }

  // Everything on the calendar for one date: class meetings, exams, quizzes, work sessions, RSO
  // meetings, and events. An exam replaces its own class's meeting when they overlap (an in-class exam).
  function calendarBlocksOn(state, date) {
    const classesById = new Map(state.classes.map((plannerClass) => [plannerClass.id, plannerClass]));
    const exams = examsOf(state)
      .filter((exam) => exam.date === date && classesById.has(exam.classId))
      .map((exam) => ({ kind: 'exam', exam, plannerClass: classesById.get(exam.classId), date, startTime: exam.startTime, endTime: exam.endTime, cancelled: false }));
    const meetings = classMeetingsOn(state, date)
      .filter((meeting) => !exams.some((exam) => exam.plannerClass.id === meeting.plannerClass.id && exam.startTime < meeting.endTime && meeting.startTime < exam.endTime))
      .map((meeting) => ({ kind: 'meeting', ...meeting }));
    const quizzes = quizzesOf(state)
      .filter((quiz) => quiz.date === date && classesById.has(quiz.classId))
      .map((quiz) => ({ kind: 'quiz', quiz, plannerClass: classesById.get(quiz.classId), date, startTime: quiz.startTime, endTime: quiz.endTime, cancelled: false }));
    const workSessions = workSessionsOf(state)
      .filter((session) => classesById.has(session.classId) && workSessionFallsOn(state, session, classesById.get(session.classId), date))
      .map((session) => ({
        kind: 'work',
        session,
        plannerClass: classesById.get(session.classId),
        date,
        startTime: session.startTime,
        endTime: session.endTime,
        cancelled: isMeetingCancelled(session, date),
      }));
    return [...meetings, ...exams, ...quizzes, ...workSessions, ...rsoMeetingsOn(state, date), ...eventsOn(state, date), ...plannedWorkOn(state, date)].sort((a, b) =>
      a.startTime.localeCompare(b.startTime),
    );
  }

  // How far ahead the exam countdown looks.
  const EXAM_COUNTDOWN_DAYS = 30;

  // Exams from now through the next 30 days, soonest first, with how many days away each is.
  function upcomingExams(state, todayKey, nowTime) {
    const lastDay = addDays(todayKey, EXAM_COUNTDOWN_DAYS);
    return examsOf(state)
      .filter((exam) => exam.date <= lastDay && (exam.date > todayKey || (exam.date === todayKey && exam.endTime > nowTime)))
      .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime))
      .map((exam) => ({
        exam,
        plannerClass: state.classes.find((plannerClass) => plannerClass.id === exam.classId),
        daysUntil: daysBetween(todayKey, exam.date),
      }))
      .filter((upcoming) => upcoming.plannerClass);
  }

  // One week's schedule: Mon–Fri, plus Saturday and Sunday only when something is on them.
  // startHour and endHour cover 8 AM–6 PM, stretched to fit anything earlier or later.
  // evening stretches the hours to midnight, for planning the evening.
  function buildCalendarWeek(state, weekStart, evening = false) {
    const semester = state.semesters.find((candidate) => candidate.id === state.currentSemesterId);
    const classes = state.classes.filter((plannerClass) => plannerClass.semesterId === state.currentSemesterId);
    let startMinutes = DEFAULT_CALENDAR_HOURS.start * 60;
    let endMinutes = evening ? 24 * 60 : DEFAULT_CALENDAR_HOURS.end * 60;
    const days = [0, 1, 2, 3, 4, 5, 6]
      .map((offset) => {
        const date = addDays(weekStart, offset);
        return { date, label: WEEKDAY_NAMES[parseDateKey(date).getDay()], blocks: calendarBlocksOn(state, date) };
      })
      .filter((day, offset) => offset < 5 || day.blocks.length > 0);
    for (const day of days) {
      for (const block of day.blocks) {
        startMinutes = Math.min(startMinutes, timeToMinutes(block.startTime));
        endMinutes = Math.max(endMinutes, timeToMinutes(block.endTime));
      }
      assignLanes(day.blocks);
    }
    return {
      days,
      startHour: Math.floor(startMinutes / 60),
      endHour: Math.ceil(endMinutes / 60),
      hasMeetings:
        classes.some((plannerClass) => (plannerClass.meetings || []).length > 0) ||
        quizzesOf(state).length > 0 ||
        workSessionsOf(state).length > 0 ||
        rsosOf(state).some((rso) => rso.meetings.length > 0 || (rso.events || []).length > 0) ||
        (state.events || []).length > 0,
      outsideSemester: addDays(weekStart, 4) < semester.startDate || weekStart > semester.endDate,
    };
  }

  // The class, exam, or quiz happening now ({ status: 'now', ... }), or else the next one that
  // isn't cancelled ({ status: 'next', ... }), looking up to two weeks ahead. null if none.
  // RSOs aren't classes, so they don't count. With classId, only that class's.
  function nextClass(state, todayKey, nowTime, classId = null) {
    for (let offset = 0; offset < 14; offset += 1) {
      const date = addDays(todayKey, offset);
      const meetings = calendarBlocksOn(state, date).filter(
        (meeting) =>
          !meeting.cancelled && ['meeting', 'exam', 'quiz'].includes(meeting.kind) && (!classId || (meeting.plannerClass && meeting.plannerClass.id === classId)),
      );
      if (offset === 0) {
        const happeningNow = meetings.find((meeting) => meeting.startTime <= nowTime && nowTime < meeting.endTime);
        if (happeningNow) {
          return { status: 'now', ...happeningNow };
        }
        const laterToday = meetings.find((meeting) => meeting.startTime > nowTime);
        if (laterToday) {
          return { status: 'next', ...laterToday };
        }
      } else if (meetings.length > 0) {
        return { status: 'next', ...meetings[0] };
      }
    }
    return null;
  }

  // ---------- Reminders ----------
  // Each unfinished assignment reminds you the evening before (8 PM) and again 2 hours before
  // it's due; each exam reminds you the evening before. Moments are "YYYY-MM-DDTHH:MM" strings,
  // which sort in time order.

  const REMINDER_EVENING_TIME = '20:00';
  const REMINDER_MINUTES_BEFORE = 120;
  const HEADS_UP_MINUTES = 24 * 60;
  const CLASS_SOON_MINUTES = 15;

  function momentOf(date, time) {
    return `${date}T${time}`;
  }

  // The moment some minutes after (or, if negative, before) a date and time, across midnight.
  function shiftedMoment(date, time, minutes) {
    const total = timeToMinutes(time) + minutes;
    const days = Math.floor(total / (24 * 60));
    return momentOf(addDays(date, days), minutesToTime(total - days * 24 * 60));
  }

  // Every reminder that goes off after fromMoment and up to toMoment, soonest first.
  // Each is { id, at, which: 'evening' | 'soon', kind: 'assignment' | 'exam', plannerClass, ... }
  // with the due item (kind 'assignment') or the exam (kind 'exam').
  function remindersBetween(state, fromMoment, toMoment) {
    const reminders = [];
    const add = (reminder, dueMoment) => {
      if (reminder.at > fromMoment && reminder.at <= toMoment && reminder.at < dueMoment) {
        reminders.push(reminder);
      }
    };
    for (const item of buildDueList(state)) {
      if (item.done) {
        continue;
      }
      const due = momentOf(item.date, item.time);
      const base = { kind: 'assignment', item, plannerClass: item.plannerClass };
      const id = `${item.assignment.id}:${item.date}`;
      add({ ...base, id: `${id}:evening`, which: 'evening', at: momentOf(addDays(item.date, -1), REMINDER_EVENING_TIME) }, due);
      add({ ...base, id: `${id}:soon`, which: 'soon', at: shiftedMoment(item.date, item.time, -REMINDER_MINUTES_BEFORE) }, due);
    }
    for (const exam of examsOf(state)) {
      const plannerClass = state.classes.find((candidate) => candidate.id === exam.classId);
      if (plannerClass) {
        const at = momentOf(addDays(exam.date, -1), REMINDER_EVENING_TIME);
        add({ kind: 'exam', exam, plannerClass, id: `exam:${exam.id}:evening`, which: 'evening', at }, momentOf(exam.date, exam.startTime));
      }
    }
    return reminders.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
  }

  // What Home's "Heads up" card shows: unfinished assignments due and exams starting in the
  // next 24 hours, and a class starting within 15 minutes (or null).
  function headsUp(state, todayKey, nowTime) {
    const now = momentOf(todayKey, nowTime);
    const until = shiftedMoment(todayKey, nowTime, HEADS_UP_MINUTES);
    const isSoon = (moment) => moment > now && moment <= until;
    const assignments = buildDueList(state).filter((item) => !item.done && isSoon(momentOf(item.date, item.time)));
    const exams = upcomingExams(state, todayKey, nowTime).filter(({ exam }) => isSoon(momentOf(exam.date, exam.startTime)));
    const upcoming = nextClass(state, todayKey, nowTime);
    const classSoon =
      upcoming && upcoming.kind === 'meeting' && upcoming.status === 'next' && upcoming.date === todayKey &&
      timeToMinutes(upcoming.startTime) - timeToMinutes(nowTime) <= CLASS_SOON_MINUTES
        ? upcoming
        : null;
    return { assignments, exams, classSoon };
  }

  // ---------- Importing a calendar file ----------
  // Canvas's calendar feed and Google Calendar's export are .ics files: plain text with one
  // BEGIN:VEVENT ... END:VEVENT block per item. Long lines are folded onto the next line
  // with a leading space, and commas, semicolons, and new lines in text are escaped.

  const ICS_ESCAPES = { n: '\n', N: '\n', ',': ',', ';': ';', '\\': '\\' };

  function unescapeIcsText(text) {
    return text.replace(/\\([nN,;\\])/g, (_, character) => ICS_ESCAPES[character]).trim();
  }

  // "20261130T235900Z" (UTC, shown in this computer's time zone), "20261130T235900" (local),
  // or "20261130" (all day, which Canvas uses for 11:59 PM) → { date, time }. null if unreadable.
  function readIcsMoment(value, isAllDay) {
    const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z?))?$/.exec(value.trim());
    if (!match) {
      return null;
    }
    const [, year, month, day, hours, minutes, utc] = match;
    if (isAllDay || hours === undefined) {
      return { date: `${year}-${month}-${day}`, time: '23:59' };
    }
    if (utc) {
      const local = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hours), Number(minutes)));
      return { date: toDateKey(local), time: `${pad(local.getHours())}:${pad(local.getMinutes())}` };
    }
    return { date: `${year}-${month}-${day}`, time: `${hours}:${minutes}` };
  }

  // Every item in an .ics file as { uid, title, date, time, link, repeats }, in file order.
  // Items without a name or a readable start are left out.
  function readCalendarFile(text) {
    const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
    const items = [];
    let current = null;
    for (const line of lines) {
      if (line === 'BEGIN:VEVENT') {
        current = {};
      } else if (line === 'END:VEVENT' && current) {
        if (current.title && current.start) {
          items.push({
            uid: current.uid || '',
            title: current.title,
            date: current.start.date,
            time: current.start.time,
            link: current.link && isValidLink(current.link) ? current.link : '',
            repeats: Boolean(current.repeats),
          });
        }
        current = null;
      } else if (current) {
        const colon = line.indexOf(':');
        if (colon === -1) {
          continue;
        }
        const [name, ...parameters] = line.slice(0, colon).split(';');
        const value = line.slice(colon + 1);
        if (name === 'SUMMARY') {
          current.title = unescapeIcsText(value);
        } else if (name === 'UID') {
          current.uid = value.trim();
        } else if (name === 'URL') {
          current.link = value.trim();
        } else if (name === 'RRULE') {
          current.repeats = true;
        } else if (name === 'DTSTART') {
          current.start = readIcsMoment(value, parameters.includes('VALUE=DATE'));
        }
      }
    }
    return items;
  }

  // Letters and digits only, lowercased: "MATH 241" and "[math241 AL1]" compare alike.
  function squash(text) {
    return text.toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  // Canvas ends each title with its course in brackets: "HW 5 [MATH 241 AL1 Fall 2026]".
  // Returns the title without that, and the class whose name the brackets contain (or null).
  function guessImportClass(title, classes) {
    const match = /^(.*?)\s*\[([^\]]+)\]\s*$/.exec(title);
    const courseText = squash(match ? match[2] : title);
    const plannerClass = classes.find((candidate) => squash(candidate.name) && courseText.includes(squash(candidate.name)));
    return { title: match && match[1] ? match[1] : title, classId: plannerClass ? plannerClass.id : null };
  }

  // Sorts a calendar file's items for the import preview: `fresh` (each with a guessed class)
  // can be added; the rest are counted. Already in the planner means imported before (same
  // uid) or an assignment with the same name and due date.
  function sortCalendarItems(state, items) {
    const semester = currentSemesterOf(state);
    const classes = state.classes.filter((plannerClass) => plannerClass.semesterId === state.currentSemesterId);
    const assignments = state.assignments.filter((assignment) => assignment.semesterId === state.currentSemesterId);
    const importedUids = new Set(assignments.map((assignment) => assignment.importUid).filter(Boolean));
    const existing = new Set(
      assignments.filter((assignment) => assignment.kind === 'once').map((assignment) => `${squash(assignment.title)}|${assignment.dueDate}`),
    );
    const result = { fresh: [], alreadyAdded: 0, outsideSemester: 0, repeating: 0 };
    const seenInFile = new Set();
    for (const item of items) {
      const guess = guessImportClass(item.title, classes);
      const key = `${squash(guess.title)}|${item.date}`;
      if (item.repeats) {
        result.repeating += 1;
      } else if (item.date < semester.startDate || item.date > semester.endDate) {
        result.outsideSemester += 1;
      } else if ((item.uid && importedUids.has(item.uid)) || existing.has(key) || seenInFile.has(key)) {
        result.alreadyAdded += 1;
      } else {
        seenInFile.add(key);
        result.fresh.push({ ...item, title: guess.title.slice(0, 100), classId: guess.classId });
      }
    }
    result.fresh.sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));
    return result;
  }

  // ---------- Today's fun day ----------
  // Home's "Today is…" card: your own days for the date first (each repeats every year), then the
  // built-in day from NATIONAL_DAYS (national-days.js). Own days are { id, monthDay: "MM-DD", name, emoji }.

  function funDaysOn(state, dateKey) {
    const monthDay = dateKey.slice(5);
    const own = (state.customDays || []).filter((day) => day.monthDay === monthDay);
    const entry = typeof NATIONAL_DAYS === 'undefined' ? null : NATIONAL_DAYS[monthDay];
    return { own, national: entry ? { emoji: entry[0], name: entry[1], idea: entry[2] } : null };
  }

  // The card's look for an emoji ('food', 'animals', ... from FUN_DAY_LOOK_EMOJIS), or 'party'.
  function funDayLook(emoji) {
    const looks = typeof FUN_DAY_LOOK_EMOJIS === 'undefined' ? {} : FUN_DAY_LOOK_EMOJIS;
    const match = Object.entries(looks).find(([, emojis]) => emojis.split(' ').includes(emoji));
    return match ? match[0] : 'party';
  }

  // ---------- Home layout ----------
  // Home's panels below the greeting, in their default order and size. Sizes are columns of a
  // three-column grid: 'small' (1), 'wide' (2), or 'full' (3). state.homeLayout saves your own
  // order, sizes, and hidden panels as [{ id, size, hidden }].
  const HOME_PANELS = [
    { id: 'break', name: 'Break countdown', size: 'full' },
    { id: 'today-is', name: 'Today is…', size: 'small' },
    { id: 'quote', name: 'Quote of the day', size: 'small' },
    { id: 'goal', name: 'Mini-goal', size: 'small' },
    { id: 'journal', name: 'Journal', size: 'wide' },
    { id: 'countdowns', name: 'Countdowns', size: 'small' },
    { id: 'buddy', name: 'Your buddy', size: 'full' },
    { id: 'due-today', name: 'Due today', size: 'wide' },
    { id: 'schedule', name: 'Today’s schedule', size: 'small' },
  ];
  const HOME_PANEL_SIZES = ['small', 'wide', 'full'];

  // The saved layout, cleaned up: unknown or repeated panels dropped, bad sizes fixed, and any
  // panel missing from it (like one added in a later version) put at the end with its default.
  function homeLayout(state) {
    const defaults = new Map(HOME_PANELS.map((panel) => [panel.id, panel]));
    const seen = new Set();
    const layout = [];
    for (const entry of Array.isArray(state.homeLayout) ? state.homeLayout : []) {
      if (entry && defaults.has(entry.id) && !seen.has(entry.id)) {
        seen.add(entry.id);
        const size = HOME_PANEL_SIZES.includes(entry.size) ? entry.size : defaults.get(entry.id).size;
        layout.push({ id: entry.id, size, hidden: Boolean(entry.hidden) });
      }
    }
    for (const panel of HOME_PANELS) {
      if (!seen.has(panel.id)) {
        layout.push({ id: panel.id, size: panel.size, hidden: false });
      }
    }
    return layout;
  }

  // A copy of the layout with one panel moved to where another one is.
  function movePanelTo(layout, id, targetId) {
    const from = layout.findIndex((entry) => entry.id === id);
    const to = layout.findIndex((entry) => entry.id === targetId);
    if (from === -1 || to === -1 || from === to) {
      return layout;
    }
    const moved = [...layout];
    const [entry] = moved.splice(from, 1);
    moved.splice(to, 0, entry);
    return moved;
  }

  // A copy of the layout with one panel moved up (-1) or down (+1), skipping over hidden ones
  // so every press visibly moves it.
  function movePanelBy(layout, id, step) {
    const visible = layout.filter((entry) => !entry.hidden || entry.id === id);
    const index = visible.findIndex((entry) => entry.id === id);
    const target = visible[index + step];
    return target ? movePanelTo(layout, id, target.id) : layout;
  }

  // ---------- Custom countdowns ----------
  // state.countdowns: { id, name, emoji, date: "YYYY-MM-DD", yearly }. A yearly one (like a
  // birthday) comes around again each year; a one-time one is over the day after its date.

  // The next time a countdown happens, today or later, or null if it's over.
  function nextCountdownDate(countdown, todayKey) {
    if (!countdown.yearly) {
      return countdown.date >= todayKey ? countdown.date : null;
    }
    const monthDay = countdown.date.slice(5);
    for (let year = Number(todayKey.slice(0, 4)); ; year += 1) {
      // Feb 29 falls on Feb 28 in other years.
      const date = isValidDateKey(`${year}-${monthDay}`) ? `${year}-${monthDay}` : `${year}-02-28`;
      if (date >= todayKey) {
        return date;
      }
    }
  }

  // Countdowns still to come (today counts), soonest first: { countdown, date, daysUntil }.
  function upcomingCountdowns(state, todayKey) {
    return (state.countdowns || [])
      .map((countdown) => ({ countdown, date: nextCountdownDate(countdown, todayKey) }))
      .filter((upcoming) => upcoming.date)
      .map((upcoming) => ({ ...upcoming, daysUntil: daysBetween(todayKey, upcoming.date) }))
      .sort((a, b) => a.date.localeCompare(b.date) || a.countdown.name.localeCompare(b.countdown.name));
  }

  // Returns a list of problems with a new countdown; empty means it's fine. A yearly one may
  // start in the past (like a birthday).
  function validateCountdown({ name, date, yearly }, todayKey) {
    const errors = [];
    if (!name.trim()) {
      errors.push('Give your countdown a name, like “Trip to Chicago.”');
    }
    if (!isValidDateKey(date)) {
      errors.push('Pick a date.');
    } else if (date < todayKey && !yearly) {
      errors.push('Pick today or a day after.');
    }
    return errors;
  }

  // ---------- Quote of the day ----------
  // Each day steps QUOTE_STEP places through QUOTES (quotes.js). The step shares no factor with
  // the list's length, so every quote comes up once before any repeats, and back-to-back days
  // land far apart in the list (so usually on a different kind).
  const QUOTE_STEP = 37;

  function quoteOfTheDay(dateKey) {
    if (typeof QUOTES === 'undefined' || QUOTES.length === 0) {
      return null;
    }
    // Days since 1970; rounding absorbs daylight-saving hours.
    const day = Math.round(parseDateKey(dateKey).getTime() / (24 * 60 * 60 * 1000));
    const index = (((day * QUOTE_STEP) % QUOTES.length) + QUOTES.length) % QUOTES.length;
    const [text, author, kind] = QUOTES[index];
    return { text, author, kind };
  }

  // Returns a list of problems with an own day; empty means it's fine. 2028 is a leap year, so Feb 29 counts.
  function validateCustomDay({ monthDay, name }) {
    const errors = [];
    if (!name.trim()) {
      errors.push('Give your day a name, like “Maya’s birthday.”');
    }
    if (!/^\d{2}-\d{2}$/.test(monthDay || '') || !isValidDateKey(`2028-${monthDay}`)) {
      errors.push('Pick a date.');
    }
    return errors;
  }

  // ---------- Class pages ----------

  // Everything about one class for its page: its work this semester (overdue, upcoming, and how
  // much is done), what's left this week, and its exams from today on (each with days to go).
  function classOverview(state, classId, todayKey, nowTime) {
    const items = buildDueList(state).filter((item) => item.plannerClass && item.plannerClass.id === classId);
    const byDue = (a, b) => (a.date + a.time).localeCompare(b.date + b.time);
    const status = (item) => itemStatus(item, todayKey, nowTime);
    const weekStart = startOfWeek(todayKey);
    const weekEnd = addDays(weekStart, 6);
    const exams = examsOf(state)
      .filter((exam) => exam.classId === classId && (exam.date > todayKey || (exam.date === todayKey && exam.endTime > nowTime)))
      .sort((a, b) => (a.date + a.startTime).localeCompare(b.date + b.startTime))
      .map((exam) => ({ exam, daysUntil: daysBetween(todayKey, exam.date) }));
    return {
      overdue: items.filter((item) => status(item) === 'overdue').sort(byDue),
      upcoming: items.filter((item) => status(item) === 'upcoming').sort(byDue),
      done: items.filter((item) => item.done).length,
      total: items.length,
      leftThisWeek: items.filter((item) => !item.done && item.date >= weekStart && item.date <= weekEnd).length,
      exams,
    };
  }

  // ---------- Weather ----------

  // Open-Meteo reports conditions as WMO weather codes. Each range gets an icon and words;
  // clear skies show a moon at night.
  const WEATHER_CODES = [
    { codes: [0], day: '☀️', night: '🌙', label: 'Clear' },
    { codes: [1], day: '🌤️', night: '🌙', label: 'Mostly clear' },
    { codes: [2], day: '⛅', night: '☁️', label: 'Partly cloudy' },
    { codes: [3], day: '☁️', night: '☁️', label: 'Cloudy' },
    { codes: [45, 48], day: '🌫️', night: '🌫️', label: 'Foggy' },
    { codes: [51, 53, 55, 56, 57], day: '🌦️', night: '🌧️', label: 'Drizzle' },
    { codes: [61, 63, 65, 66, 67, 80, 81, 82], day: '🌧️', night: '🌧️', label: 'Rain' },
    { codes: [71, 73, 75, 77, 85, 86], day: '🌨️', night: '🌨️', label: 'Snow' },
    { codes: [95, 96, 99], day: '⛈️', night: '⛈️', label: 'Thunderstorms' },
  ];

  function describeWeather(code, isDay) {
    const match = WEATHER_CODES.find((entry) => entry.codes.includes(code));
    if (!match) {
      return { icon: '🌡️', label: 'Weather' };
    }
    return { icon: isDay ? match.day : match.night, label: match.label };
  }

  // Locations are rounded to 2 decimal places (about a kilometer) before being sent,
  // which is plenty for weather and doesn't share an exact address.
  function weatherUrl(latitude, longitude) {
    const round = (value) => (Math.round(value * 100) / 100).toFixed(2);
    return (
      `https://api.open-meteo.com/v1/forecast?latitude=${round(latitude)}&longitude=${round(longitude)}` +
      '&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min' +
      '&temperature_unit=fahrenheit&timezone=auto&forecast_days=1'
    );
  }

  // Turns Open-Meteo's answer into { temperature, high, low, icon, label }, or null if
  // it's missing anything.
  function readWeather(response) {
    const current = response && response.current;
    const daily = response && response.daily;
    const numbers = [current?.temperature_2m, daily?.temperature_2m_max?.[0], daily?.temperature_2m_min?.[0]];
    if (!current || !numbers.every((value) => typeof value === 'number')) {
      return null;
    }
    const [temperature, high, low] = numbers.map(Math.round);
    return { temperature, high, low, ...describeWeather(current.weather_code, current.is_day === 1) };
  }

  function formatTime(time) {
    const [hours, minutes] = time.split(':').map(Number);
    const suffix = hours < 12 ? 'AM' : 'PM';
    const displayHours = hours % 12 === 0 ? 12 : hours % 12;
    return `${displayHours}:${pad(minutes)} ${suffix}`;
  }

  // "10:00–10:50 AM" when both are in the morning (or afternoon), else "11:30 AM–12:20 PM".
  function formatTimeRange(startTime, endTime) {
    const start = formatTime(startTime);
    const end = formatTime(endTime);
    const sameHalfOfDay = start.slice(-2) === end.slice(-2);
    return `${sameHalfOfDay ? start.slice(0, -3) : start}–${end}`;
  }

  function formatDate(dateKey) {
    const date = parseDateKey(dateKey);
    return `${WEEKDAY_NAMES[date.getDay()]}, ${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`;
  }

  function formatMonthDay(dateKey) {
    const date = parseDateKey(dateKey);
    return `${MONTH_NAMES[date.getMonth()]} ${date.getDate()}`;
  }

  function formatDays(days) {
    // Monday first, Sunday last, matching how class schedules are usually written.
    const mondayFirst = (day) => (day + 6) % 7;
    return [...days].sort((a, b) => mondayFirst(a) - mondayFirst(b)).map((day) => WEEKDAY_NAMES[day]).join('/');
  }

  // ---------- Quick add by typing ----------
  // Reads "calc hw fri 11am" into a title ("calc hw"), a class, a due date, and a time. Day and
  // time words are taken out of the title; class words stay in it. A class is found by its name
  // ("math", "241", "phys") or, failing that, by a word only one class's assignments use (so
  // "calc" finds the class of "Calc 3 HW").

  const DAY_WORDS = { sun: 0, sunday: 0, mon: 1, monday: 1, tue: 2, tues: 2, tuesday: 2, wed: 3, weds: 3, wednesday: 3, thu: 4, thur: 4, thurs: 4, thursday: 4, fri: 5, friday: 5, sat: 6, saturday: 6 };
  const MONTH_WORDS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  // Words that go with a day or time ("due fri at 5pm") and leave the title along with it.
  const LINK_WORDS = new Set(['due', 'at', 'by', 'on', 'next']);
  // Everyday words that never pick a class, so "read the chapter" doesn't find Music Theory
  // ("the" starts "theory") and "to" doesn't find Intro to Psychology.
  const COMMON_WORDS = new Set(['a', 'an', 'and', 'the', 'to', 'of', 'in', 'on', 'for', 'at', 'by', 'or', 'with', 'from', 'into', 'my', 'is', 'it', 'up', 'do', 'due', 'all', 'one', 'two', 'per', 'out', 'not', 'are', 'part']);
  // A typed date this many days past is a late add for this year; further back, it means next year.
  const RECENT_PAST_DAYS = 30;

  // "11am", "11:30 pm" (as two words), "noon", "midnight", or "23:59" → "HH:MM", else null.
  function readTime(word, nextWord) {
    if (word === 'noon') {
      return { time: '12:00', used: 1 };
    }
    if (word === 'midnight') {
      return { time: '23:59', used: 1 };
    }
    let match = /^(\d{1,2})(?::(\d{2}))?(am|pm|a|p)$/.exec(word);
    let used = 1;
    if (!match && /^\d{1,2}(:\d{2})?$/.test(word) && /^(am|pm|a|p)$/.test(nextWord || '')) {
      match = /^(\d{1,2})(?::(\d{2}))?$/.exec(word);
      match[3] = nextWord;
      used = 2;
    }
    if (match) {
      const hour = Number(match[1]);
      const minutes = Number(match[2] || 0);
      if (hour < 1 || hour > 12 || minutes > 59) {
        return null;
      }
      const afternoon = match[3].startsWith('p');
      return { time: `${pad((hour % 12) + (afternoon ? 12 : 0))}:${pad(minutes)}`, used };
    }
    const clock = /^(\d{1,2}):(\d{2})$/.exec(word);
    if (clock && Number(clock[1]) < 24 && Number(clock[2]) < 60) {
      return { time: `${pad(Number(clock[1]))}:${clock[2]}`, used: 1 };
    }
    return null;
  }

  // The date for "today", "tomorrow", a weekday (the next one, today included; "next fri" a week
  // later), "12/4", or "dec 4" (this year, or next year once it's past) → { date, used }, else null.
  function readDate(words, index, todayKey) {
    const word = words[index];
    if (word === 'today' || word === 'tonight') {
      return { date: todayKey, used: 1 };
    }
    if (['tomorrow', 'tmrw', 'tmr', 'tmw'].includes(word)) {
      return { date: addDays(todayKey, 1), used: 1 };
    }
    if (word in DAY_WORDS) {
      const ahead = (DAY_WORDS[word] - parseDateKey(todayKey).getDay() + 7) % 7;
      return { date: addDays(todayKey, ahead + (words[index - 1] === 'next' ? 7 : 0)), used: 1 };
    }
    const year = Number(todayKey.slice(0, 4));
    const datedThisYear = (month, day) => {
      const candidate = `${year}-${pad(month)}-${pad(day)}`;
      if (!isValidDateKey(candidate)) {
        return null;
      }
      return candidate < addDays(todayKey, -RECENT_PAST_DAYS) ? `${year + 1}-${pad(month)}-${pad(day)}` : candidate;
    };
    const slash = /^(\d{1,2})\/(\d{1,2})$/.exec(word);
    if (slash) {
      const date = datedThisYear(Number(slash[1]), Number(slash[2]));
      return date ? { date, used: 1 } : null;
    }
    const month = MONTH_WORDS.indexOf(word.slice(0, 3));
    if (month !== -1 && word.length >= 3 && /^\d{1,2}$/.test(words[index + 1] || '')) {
      const date = datedThisYear(month + 1, Number(words[index + 1]));
      return date ? { date, used: 2 } : null;
    }
    return null;
  }

  function findClassByWords(state, typedWords) {
    const words = typedWords.filter((word) => !COMMON_WORDS.has(word));
    const classes = state.classes.filter((plannerClass) => plannerClass.semesterId === state.currentSemesterId);
    const byName = classes.find((plannerClass) => {
      const nameWords = plannerClass.name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
      return words.some((word) => word.length >= 2 && nameWords.some((nameWord) => nameWord === word || (word.length >= 3 && nameWord.startsWith(word))));
    });
    if (byName) {
      return byName.id;
    }
    // A word (3+ letters, not a number) from past assignment titles that only one class uses.
    const classesByWord = new Map();
    for (const assignment of state.assignments) {
      if (assignment.semesterId !== state.currentSemesterId || !assignment.classId) {
        continue;
      }
      for (const word of assignment.title.toLowerCase().split(/[^a-z0-9]+/)) {
        if (word.length >= 3 && !/^\d+$/.test(word)) {
          classesByWord.set(word, (classesByWord.get(word) || new Set()).add(assignment.classId));
        }
      }
    }
    for (const word of words) {
      const owners = classesByWord.get(word);
      if (owners && owners.size === 1) {
        return [...owners][0];
      }
    }
    return null;
  }

  // { title, classId, date, time }; any of the last three is null when nothing named it.
  function readQuickAdd(state, text, todayKey) {
    const original = String(text).trim().split(/\s+/).filter(Boolean);
    const words = original.map((word) => word.toLowerCase().replace(/[,.!?]+$/, ''));
    const used = new Array(words.length).fill(false);
    let date = null;
    let time = null;
    for (let index = 0; index < words.length; index += 1) {
      const foundDate = date ? null : readDate(words, index, todayKey);
      const foundTime = time || foundDate ? null : readTime(words[index], words[index + 1]);
      const found = foundDate || foundTime;
      if (!found) {
        continue;
      }
      if (foundDate) {
        date = foundDate.date;
      } else {
        time = foundTime.time;
      }
      used.fill(true, index, index + found.used);
      // "due", "at", "by", "on", or "next" just before goes too.
      for (let before = index - 1; before >= 0 && !used[before] && LINK_WORDS.has(words[before]); before -= 1) {
        used[before] = true;
      }
      index += found.used - 1;
    }
    const titleWords = original.filter((_, index) => !used[index]);
    return {
      title: titleWords.join(' '),
      classId: findClassByWords(state, words.filter((_, index) => !used[index])),
      date,
      time,
    };
  }

  // Quick add's day buttons: Today, Tomorrow, then the next five days by weekday name.
  function quickAddDays(today) {
    return Array.from({ length: 7 }, (_, offset) => {
      const date = addDays(today, offset);
      const label = offset === 0 ? 'Today' : offset === 1 ? 'Tomorrow' : WEEKDAY_NAMES[parseDateKey(date).getDay()];
      return { date, label };
    });
  }

  // The time a class's homework is usually due: the due time of its newest repeating
  // assignment this semester, or 11:59 PM if it has none.
  function usualDueTime(state, classId) {
    const repeating = state.assignments.filter(
      (assignment) => assignment.semesterId === state.currentSemesterId && assignment.classId === classId && assignment.kind === 'weekly',
    );
    return repeating.length > 0 ? repeating[repeating.length - 1].dueTime : '23:59';
  }

  // The Getting started steps on Home, in order: add a class, add an assignment, then
  // check one off so the Study Buddy earns its first points.
  function gettingStartedSteps(state, buddyPoints) {
    const inSemester = (item) => item.semesterId === state.currentSemesterId;
    return [
      { id: 'class', done: state.classes.some(inSemester) },
      { id: 'assignment', done: state.assignments.some(inSemester) },
      { id: 'check-off', done: buddyPoints > 0 },
    ];
  }

  // Returns a list of problems with a new assignment; empty means it is valid.
  // semester, when given, is the one the assignment belongs to: its dates have to fall in it, so a
  // wrong-year typo is caught instead of hiding the assignment until that year. A repeating one may
  // start before the semester (they start on the day they're added), but not after it or past its end.
  function validateAssignment(assignment, semester = null) {
    const errors = [];
    const semesterRange = semester
      ? `${semester.name} (${formatMonthDay(semester.startDate)} – ${formatMonthDay(semester.endDate)})`
      : '';
    if (!assignment.title.trim()) {
      errors.push('Give the assignment a name.');
    }
    if (assignment.link && !isValidLink(assignment.link)) {
      errors.push('The link should start with https:// or http://');
    }
    if (!isValidTime(assignment.dueTime)) {
      errors.push('Pick a due time.');
    }
    if (assignment.minutes != null && !isValidEstimate(assignment.minutes)) {
      errors.push(`The time estimate should be a whole number of minutes, from 1 to ${MAX_ESTIMATE_MINUTES}.`);
    }
    if (assignment.kind === 'once') {
      if (!isValidDateKey(assignment.dueDate)) {
        errors.push('Pick a due date.');
      } else if (semester && (assignment.dueDate < semester.startDate || assignment.dueDate > semester.endDate)) {
        errors.push(`That due date is outside ${semesterRange}. Check the year.`);
      }
    } else {
      if (assignment.days.length === 0) {
        errors.push('Pick at least one day of the week.');
      }
      if (!isValidDateKey(assignment.startDate) || !isValidDateKey(assignment.endDate)) {
        errors.push('Pick when the repeating assignment starts and ends.');
      } else if (assignment.startDate > assignment.endDate) {
        errors.push('The end date must be after the start date.');
      } else if (semester && (assignment.startDate > semester.endDate || assignment.endDate > semester.endDate || assignment.endDate < semester.startDate)) {
        errors.push(`The repeating dates should be within ${semesterRange}. Check the year.`);
      } else if (assignment.days.length > 0 && occurrenceDates({ ...assignment, skippedDates: [] }).length === 0) {
        // Without a single due date it would never show anywhere, so it couldn't be found to fix.
        errors.push(
          `None of the days you picked fall between ${formatMonthDay(assignment.startDate)} and ${formatMonthDay(assignment.endDate)}. Pick another day or widen the dates.`,
        );
      }
    }
    return errors;
  }

  return {
    WEEKDAY_NAMES,
    CLASS_COLORS,
    suggestClassColor,
    validateClassDates,
    RSO_COLORS,
    updateOldColors,
    toDateKey,
    parseDateKey,
    addDays,
    daysBetween,
    isValidDateKey,
    NOTE_MAX_LENGTH,
    readQuickAdd,
    DEFAULT_PLAN_MINUTES,
    workToPlan,
    planWork,
    searchPlanner,
    STUDY_PLAN_DAYS,
    STUDY_PLAN_MAX_DAYS,
    STUDY_PLAN_MINUTES,
    studyPlanDays,
    makeStudySessions,
    MAX_ESTIMATE_MINUTES,
    isValidEstimate,
    estimateFor,
    setEstimate,
    workLeft,
    noteFor,
    setNote,
    isValidLink,
    defaultSemester,
    occurrenceDates,
    buildDueList,
    allowsLateWork,
    itemStatus,
    BREAK_THEMES,
    breakOn,
    finalsDayKind,
    breaksDuring,
    bannerBreaks,
    upcomingBreaks,
    guessBreakTheme,
    validateBreak,
    startOfWeek,
    classOverview,
    buildWeek,
    buildDay,
    unfinishedFirst,
    buildPathWeek,
    detachOccurrence,
    newRecurringAssignment,
    quickAddDays,
    usualDueTime,
    gettingStartedSteps,
    timeToMinutes,
    minutesToTime,
    findMovableItem,
    shiftedTimes,
    validateTimes,
    validateMeeting,
    buildCalendarWeek,
    validateExam,
    schoolYearEnd,
    validateEvent,
    validateWorkSession,
    currentRsos,
    nextSemesterGuess,
    validateSemester,
    startNewSemester,
    calendarBlocksOn,
    upcomingExams,
    nextClass,
    shiftedMoment,
    remindersBetween,
    headsUp,
    funDaysOn,
    funDayLook,
    quoteOfTheDay,
    upcomingCountdowns,
    HOME_PANELS,
    HOME_PANEL_SIZES,
    homeLayout,
    movePanelTo,
    movePanelBy,
    validateCountdown,
    validateCustomDay,
    readCalendarFile,
    guessImportClass,
    sortCalendarItems,
    formatTimeRange,
    describeWeather,
    weatherUrl,
    readWeather,
    formatTime,
    formatDate,
    formatMonthDay,
    formatDays,
    validateAssignment,
  };
})();
