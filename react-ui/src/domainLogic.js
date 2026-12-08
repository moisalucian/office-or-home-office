export const PLANNER_STATUSES = Object.freeze({
  OFFICE: 'yes',
  HOME: 'no',
  NOT_SURE: 'undecided',
  EMPTY: 'empty'
});

const VALID_STATUSES = new Set(Object.values(PLANNER_STATUSES));
const pad = (value) => String(value).padStart(2, '0');

export const toDateKey = (date) => {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

export const fromDateKey = (dateKey) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey || '');
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12);
  return toDateKey(date) === dateKey ? date : null;
};

export const addCalendarDays = (date, amount) => {
  const result = new Date(date);
  result.setHours(12, 0, 0, 0);
  result.setDate(result.getDate() + amount);
  return result;
};

export const isWorkingDay = (date) => {
  const weekday = date instanceof Date ? date.getDay() : fromDateKey(date)?.getDay();
  return weekday >= 1 && weekday <= 5;
};

export const getNextWorkingDayTarget = (now = new Date()) => {
  let target = addCalendarDays(now, 1);
  while (!isWorkingDay(target)) target = addCalendarDays(target, 1);
  return target;
};

export const getPlannerFirstEditableDate = (now = new Date()) => {
  let target = addCalendarDays(getNextWorkingDayTarget(now), 1);
  while (!isWorkingDay(target)) target = addCalendarDays(target, 1);
  return target;
};

export const isPlannerDateEditable = (dateOrKey, now = new Date()) => {
  const date = dateOrKey instanceof Date ? dateOrKey : fromDateKey(dateOrKey);
  if (!date || !isWorkingDay(date)) return false;
  return toDateKey(date) >= toDateKey(getPlannerFirstEditableDate(now));
};

export const getWorkingWeekDates = (weekStartOrDate = new Date()) => {
  const date = weekStartOrDate instanceof Date
    ? new Date(weekStartOrDate)
    : fromDateKey(weekStartOrDate);
  if (!date) return [];
  date.setHours(12, 0, 0, 0);
  const mondayOffset = (date.getDay() + 6) % 7;
  const monday = addCalendarDays(date, -mondayOffset);
  return Array.from({ length: 5 }, (_, index) => addCalendarDays(monday, index));
};

export const getMonthCalendarDates = (monthOrDate = new Date()) => {
  const date = monthOrDate instanceof Date
    ? new Date(monthOrDate)
    : fromDateKey(monthOrDate);
  if (!date) return [];
  const first = new Date(date.getFullYear(), date.getMonth(), 1, 12);
  const mondayOffset = (first.getDay() + 6) % 7;
  const gridStart = addCalendarDays(first, -mondayOffset);
  const last = new Date(date.getFullYear(), date.getMonth() + 1, 0, 12);
  const numberOfDays = mondayOffset + last.getDate();
  const cellCount = Math.ceil(numberOfDays / 7) * 7;
  return Array.from({ length: cellCount }, (_, index) => addCalendarDays(gridStart, index));
};

export const getMonthWorkdayMatrix = (monthOrDate = new Date()) => {
  const dates = getMonthCalendarDates(monthOrDate);
  const rows = [];
  for (let index = 0; index < dates.length; index += 7) {
    rows.push(dates.slice(index, index + 7).filter(isWorkingDay));
  }
  return rows;
};

export const validPlannerStatus = (status) => (
  VALID_STATUSES.has(status) ? status : PLANNER_STATUSES.EMPTY
);

export const resolvePlannerDay = (plans = {}, defaults = {}, dateOrKey) => {
  const date = dateOrKey instanceof Date ? dateOrKey : fromDateKey(dateOrKey);
  if (!date) return { status: PLANNER_STATUSES.EMPTY, source: 'empty' };

  const explicit = plans?.[toDateKey(date)];
  if (explicit && Object.prototype.hasOwnProperty.call(explicit, 'status')) {
    return {
      status: validPlannerStatus(explicit.status),
      source: 'explicit',
      updatedAt: explicit.updatedAt
    };
  }

  const recurring = defaults?.weekdays?.[date.getDay()];
  if (defaults?.enabled && recurring && recurring !== PLANNER_STATUSES.EMPTY) {
    return { status: validPlannerStatus(recurring), source: 'default' };
  }
  return { status: PLANNER_STATUSES.EMPTY, source: 'empty' };
};

export const isTeamIncluded = (team, selectedTeamFilter, selectedTeamsMulti = []) => {
  if (selectedTeamFilter === 'ALL') return true;
  if (selectedTeamFilter === 'MULTIPLE') return selectedTeamsMulti.includes(team);
  return team === selectedTeamFilter;
};

export const isNewerVersion = (latest, current) => {
  const parse = (version) => String(version || '')
    .replace(/[^\d.]/g, '')
    .split('.')
    .slice(0, 3)
    .map((part) => Number.parseInt(part, 10) || 0);
  const latestParts = parse(latest);
  const currentParts = parse(current);
  for (let index = 0; index < 3; index += 1) {
    const difference = (latestParts[index] || 0) - (currentParts[index] || 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
};

export const shouldSuppressNotificationPopup = ({
  plannerEnabled,
  targetDate,
  exactPlan,
  currentStatus
}) => (
  Boolean(
    plannerEnabled
    && exactPlan?.source === 'explicit'
    && exactPlan.status
    && exactPlan.status !== PLANNER_STATUSES.EMPTY
    && currentStatus?.date === targetDate
  )
);

export const normalizeIdentityPart = (value) => String(value || '')
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLocaleLowerCase()
  .replace(/[\s'’-]+/g, '')
  .replace(/[^a-z0-9]/g, '');

export const getProfileIdentityKey = (givenName, familyName) => {
  const given = normalizeIdentityPart(givenName);
  const family = normalizeIdentityPart(familyName);
  return given && family ? `${given}__${family}` : '';
};

export const isPersonalDetailsFormVisible = ({ isNameSaved, isEditingProfile }) => (
  isEditingProfile || !isNameSaved
);

export const validatePersonalDetails = ({ givenName, familyName, team }) => {
  if (!String(givenName || '').trim()) return 'Please enter a Given Name.';
  if (!String(familyName || '').trim()) return 'Please enter your Family Name.';
  if (!String(team || '').trim()) return 'You need to select or create a team tag.';
  return null;
};

