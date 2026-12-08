import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PLANNER_STATUSES,
  fromDateKey,
  getNextWorkingDayTarget,
  getPlannerFirstEditableDate,
  isPlannerDateEditable,
  isTeamIncluded,
  getProfileIdentityKey,
  isPersonalDetailsFormVisible,
  normalizeIdentityPart,
  validatePersonalDetails,
  isNewerVersion,
  resolvePlannerDay,
  shouldSuppressNotificationPopup,
  toDateKey
} from '../src/domainLogic.js';

test('working-day targets skip weekends and cross month/year boundaries', () => {
  assert.equal(toDateKey(getNextWorkingDayTarget(fromDateKey('2026-12-31'))), '2027-01-01');
  assert.equal(toDateKey(getNextWorkingDayTarget(fromDateKey('2026-01-02'))), '2026-01-05');
  assert.equal(toDateKey(getNextWorkingDayTarget(fromDateKey('2026-01-03'))), '2026-01-05');
  assert.equal(toDateKey(getNextWorkingDayTarget(fromDateKey('2026-01-04'))), '2026-01-05');
  assert.equal(toDateKey(getPlannerFirstEditableDate(fromDateKey('2026-11-30'))), '2026-12-02');
});

test('planner excludes today, tomorrow, weekends, and invalid dates', () => {
  const now = fromDateKey('2026-11-30');
  assert.equal(isPlannerDateEditable('2026-11-30', now), false);
  assert.equal(isPlannerDateEditable('2026-12-01', now), false);
  assert.equal(isPlannerDateEditable('2026-12-02', now), true);
  assert.equal(isPlannerDateEditable('2026-12-05', now), false);
  assert.equal(isPlannerDateEditable('not-a-date', now), false);
});

test('planner resolution prioritizes explicit values, then defaults, then empty', () => {
  const plans = {
    '2026-12-02': { status: PLANNER_STATUSES.HOME, source: 'explicit' },
    '2026-12-03': { status: PLANNER_STATUSES.EMPTY, source: 'explicit' }
  };
  const defaults = {
    enabled: true,
    weekdays: {
      2: PLANNER_STATUSES.OFFICE,
      3: PLANNER_STATUSES.OFFICE,
      4: PLANNER_STATUSES.NOT_SURE
    }
  };

  assert.deepEqual(
    resolvePlannerDay(plans, defaults, '2026-12-02'),
    { status: 'no', source: 'explicit', updatedAt: undefined }
  );
  assert.deepEqual(
    resolvePlannerDay(plans, defaults, '2026-12-01'),
    { status: 'yes', source: 'default' }
  );
  assert.deepEqual(
    resolvePlannerDay(plans, defaults, '2026-12-03'),
    { status: 'empty', source: 'explicit', updatedAt: undefined }
  );
  assert.deepEqual(
    resolvePlannerDay(plans, { ...defaults, enabled: false }, '2026-12-01'),
    { status: 'empty', source: 'empty' }
  );
});

test('team filtering supports all, one, and multiple teams', () => {
  assert.equal(isTeamIncluded('DCP', 'ALL', []), true);
  assert.equal(isTeamIncluded('DCP', 'DCP', []), true);
  assert.equal(isTeamIncluded('Racheta', 'DCP', []), false);
  assert.equal(isTeamIncluded('DCP', 'MULTIPLE', ['DCP', 'Residuals']), true);
  assert.equal(isTeamIncluded('Racheta', 'MULTIPLE', ['DCP', 'Residuals']), false);
  assert.equal(isTeamIncluded(undefined, 'ALL', []), true);
});

test('popup suppression requires enabled planner, explicit plan, and promoted status', () => {
  const targetDate = '2026-12-01';
  const exactPlan = { status: 'yes', source: 'explicit' };
  assert.equal(shouldSuppressNotificationPopup({
    plannerEnabled: true,
    targetDate,
    exactPlan,
    currentStatus: { date: targetDate, status: 'yes' }
  }), true);
  assert.equal(shouldSuppressNotificationPopup({
    plannerEnabled: false,
    targetDate,
    exactPlan,
    currentStatus: { date: targetDate, status: 'yes' }
  }), false);
  assert.equal(shouldSuppressNotificationPopup({
    plannerEnabled: true,
    targetDate,
    exactPlan: { status: 'yes', source: 'default' },
    currentStatus: { date: targetDate, status: 'yes' }
  }), false);
  assert.equal(shouldSuppressNotificationPopup({
    plannerEnabled: true,
    targetDate,
    exactPlan,
    currentStatus: { date: '2026-11-30', status: 'yes' }
  }), false);
});

test('semantic version comparison recognizes only newer releases', () => {
  assert.equal(isNewerVersion('2.3.0', '2.2.0'), true);
  assert.equal(isNewerVersion('v2.2.1', '2.2.0'), true);
  assert.equal(isNewerVersion('2.2.0', '2.2.0'), false);
  assert.equal(isNewerVersion('2.1.99', '2.2.0'), false);
  assert.equal(isNewerVersion('3.0.0-beta', '2.99.99'), true);
  assert.equal(isNewerVersion('2.2', '2.2.0'), false);
});

test('personal identities normalize spaces, hyphens, case, and diacritics', () => {
  assert.equal(normalizeIdentityPart(' Ionel-Alexandru '), 'ionelalexandru');
  assert.equal(normalizeIdentityPart('IONEL ALEXANDRU'), 'ionelalexandru');
  assert.equal(normalizeIdentityPart('Șerban Ionescu'), 'serbanionescu');
  assert.equal(
    getProfileIdentityKey('Ionel-Alexandru', 'Ionescu'),
    getProfileIdentityKey('IONEL ALEXANDRU', 'IONESCU')
  );
  assert.equal(getProfileIdentityKey('', 'Ionescu'), '');
});

test('personal details form stays visible while editing despite background recovery', () => {
  assert.equal(isPersonalDetailsFormVisible({
    isNameSaved: true,
    isEditingProfile: true
  }), true);
  assert.equal(isPersonalDetailsFormVisible({
    isNameSaved: false,
    isEditingProfile: false
  }), true);
  assert.equal(isPersonalDetailsFormVisible({
    isNameSaved: true,
    isEditingProfile: false
  }), false);
});

test('personal details validation covers the complete form', () => {
  assert.equal(
    validatePersonalDetails({ givenName: '', familyName: 'Ionescu', team: 'DCP' }),
    'Please enter a Given Name.'
  );
  assert.equal(
    validatePersonalDetails({ givenName: 'Alexandru', familyName: '', team: 'DCP' }),
    'Please enter your Family Name.'
  );
  assert.equal(
    validatePersonalDetails({ givenName: 'Alexandru', familyName: 'Ionescu', team: '' }),
    'You need to select or create a team tag.'
  );
  assert.equal(
    validatePersonalDetails({ givenName: 'Alexandru', familyName: 'Ionescu', team: 'DCP' }),
    null
  );
});
