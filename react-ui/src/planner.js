import { database } from './firebase';
import { ref, set, get, onValue, remove } from 'firebase/database';
import { waitForAuth } from './auth';
import {
  PLANNER_STATUSES,
  addCalendarDays,
  fromDateKey,
  getMonthCalendarDates,
  getMonthWorkdayMatrix,
  getNextWorkingDayTarget,
  getPlannerFirstEditableDate,
  getWorkingWeekDates,
  isPlannerDateEditable,
  isWorkingDay,
  resolvePlannerDay,
  toDateKey,
  validPlannerStatus
} from './domainLogic';

export {
  PLANNER_STATUSES,
  addCalendarDays,
  fromDateKey,
  getMonthCalendarDates,
  getMonthWorkdayMatrix,
  getNextWorkingDayTarget,
  getPlannerFirstEditableDate,
  getWorkingWeekDates,
  isPlannerDateEditable,
  isWorkingDay,
  resolvePlannerDay,
  toDateKey
};

export const PLANNER_WEEKDAYS = Object.freeze([
  { day: 1, short: 'Mon', label: 'Monday' },
  { day: 2, short: 'Tue', label: 'Tuesday' },
  { day: 3, short: 'Wed', label: 'Wednesday' },
  { day: 4, short: 'Thu', label: 'Thursday' },
  { day: 5, short: 'Fri', label: 'Friday' }
]);

const VALID_STATUSES = new Set(Object.values(PLANNER_STATUSES));

export const createInitialPlannerDefaults = () => ({
  enabled: false,
  weekdays: {
    1: PLANNER_STATUSES.EMPTY,
    2: PLANNER_STATUSES.EMPTY,
    3: PLANNER_STATUSES.EMPTY,
    4: PLANNER_STATUSES.EMPTY,
    5: PLANNER_STATUSES.EMPTY
  }
});

export const buildPlannerDefaultsRecord = (defaults = {}) => {
  const weekdays = {};
  PLANNER_WEEKDAYS.forEach(({ day }) => {
    const status = validPlannerStatus(defaults?.weekdays?.[day]);
    weekdays[day] = status;
  });
  return {
    enabled: Boolean(defaults.enabled),
    weekdays,
    updatedAt: new Date().toISOString()
  };
};

const assertUser = (user) => {
  if (!user || typeof user !== 'string') throw new Error('A planner user name is required.');
};

export const loadPlannerDefaults = async (user) => {
  assertUser(user);
  await waitForAuth();
  const snapshot = await get(ref(database, `plannerDefaults/${user}`));
  return snapshot.exists() ? snapshot.val() : null;
};

export const loadPlannerDays = async (user) => {
  assertUser(user);
  await waitForAuth();
  const snapshot = await get(ref(database, `plannerDays/${user}`));
  return snapshot.exists() ? snapshot.val() : {};
};

export const savePlannerDay = async (user, dateOrKey, status) => {
  assertUser(user);
  if (!VALID_STATUSES.has(status)) throw new Error(`Invalid planner status: ${status}`);
  const dateKey = dateOrKey instanceof Date ? toDateKey(dateOrKey) : dateOrKey;
  if (!fromDateKey(dateKey)) throw new Error(`Invalid planner date: ${dateKey}`);
  const record = {
    status,
    source: 'explicit',
    updatedAt: new Date().toISOString()
  };
  await waitForAuth();
  await set(ref(database, `plannerDays/${user}/${dateKey}`), record);
  return record;
};

export const clearPlannerDay = (user, dateOrKey) => (
  savePlannerDay(user, dateOrKey, PLANNER_STATUSES.EMPTY)
);

export const savePlannerDefaults = async (user, defaults) => {
  assertUser(user);
  const record = buildPlannerDefaultsRecord(defaults);
  await waitForAuth();
  await set(ref(database, `plannerDefaults/${user}`), record);
  return record;
};

export const cleanupExpiredPlannerDays = async (now = new Date()) => {
  await waitForAuth();
  const snapshot = await get(ref(database, 'plannerDays'));
  if (!snapshot.exists()) return 0;

  const cutoff = toDateKey(now);
  let removed = 0;
  for (const [user, plans] of Object.entries(snapshot.val() || {})) {
    for (const dateKey of Object.keys(plans || {})) {
      if (dateKey < cutoff) {
        await remove(ref(database, `plannerDays/${user}/${dateKey}`));
        removed += 1;
      }
    }
  }
  return removed;
};

const subscribeAfterAuth = (path, callback, fallback) => {
  let unsubscribe = null;
  let cancelled = false;

  waitForAuth()
    .then(() => {
      if (cancelled) return;
      unsubscribe = onValue(ref(database, path), (snapshot) => {
        callback(snapshot.exists() ? snapshot.val() : fallback);
      });
    })
    .catch((error) => callback(fallback, error));

  return () => {
    cancelled = true;
    if (unsubscribe) unsubscribe();
  };
};

export const subscribePlannerDefaults = (user, callback) => {
  assertUser(user);
  return subscribeAfterAuth(`plannerDefaults/${user}`, callback, null);
};

export const subscribePlannerDays = (user, callback) => {
  assertUser(user);
  return subscribeAfterAuth(`plannerDays/${user}`, callback, {});
};

export const subscribeAllPlannerDefaults = (callback) => (
  subscribeAfterAuth('plannerDefaults', callback, {})
);

export const subscribeAllPlannerDays = (callback) => (
  subscribeAfterAuth('plannerDays', callback, {})
);
