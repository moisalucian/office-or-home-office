import { useEffect, useMemo, useState } from 'react';
import {
  PLANNER_STATUSES,
  PLANNER_WEEKDAYS,
  createInitialPlannerDefaults,
  getMonthWorkdayMatrix,
  getPlannerFirstEditableDate,
  getWorkingWeekDates,
  isPlannerDateEditable,
  resolvePlannerDay,
  savePlannerDay,
  savePlannerDefaults,
  subscribePlannerDays,
  subscribePlannerDefaults,
  toDateKey
} from '../planner';
import './PlanningPanel.css';

const STATUS_OPTIONS = [
  { value: PLANNER_STATUSES.OFFICE, label: 'Office', icon: '🏢' },
  { value: PLANNER_STATUSES.HOME, label: 'Home Office', icon: '🏠' },
  { value: PLANNER_STATUSES.NOT_SURE, label: 'Not Sure', icon: '❓' }
];

const statusMeta = (status) => (
  STATUS_OPTIONS.find((option) => option.value === status)
  || { value: PLANNER_STATUSES.EMPTY, label: 'No plan', icon: '−' }
);

const PlanningPanel = ({
  user,
  plans: suppliedPlans,
  defaults: suppliedDefaults,
  onOpenTeamOverview,
  onTeamOverview,
  onError,
  className = ''
}) => {
  const firstEditable = useMemo(() => getPlannerFirstEditableDate(), []);
  const todayKey = toDateKey(new Date());
  const firstWeekDates = useMemo(() => getWorkingWeekDates(firstEditable), [firstEditable]);
  const lastWeekStart = useMemo(() => {
    const date = new Date(firstWeekDates[0]);
    date.setDate(date.getDate() + 7);
    return date;
  }, [firstWeekDates]);
  const lastMonthStart = useMemo(() => (
    new Date(firstEditable.getFullYear(), firstEditable.getMonth() + 1, 1, 12)
  ), [firstEditable]);
  const [view, setView] = useState(() => localStorage.getItem('plannerView') || 'week');
  const [visibleDate, setVisibleDate] = useState(() => {
    const stored = localStorage.getItem('plannerVisibleDate');
    const parsed = stored ? fromKey(stored) : firstEditable;
    return Number.isNaN(parsed.getTime()) || parsed < firstEditable ? firstEditable : parsed;
  });
  const [selectedDate, setSelectedDate] = useState(null);
  const [recurringOpen, setRecurringOpen] = useState(
    () => localStorage.getItem('plannerRecurringOpen') === 'true'
  );
  const [remotePlans, setRemotePlans] = useState({});
  const [remoteDefaults, setRemoteDefaults] = useState(() => createInitialPlannerDefaults());
  const [savingDates, setSavingDates] = useState(() => new Set());
  const [isSavingDefaults, setIsSavingDefaults] = useState(false);

  const plans = suppliedPlans === undefined ? remotePlans : suppliedPlans;
  const defaults = suppliedDefaults === undefined
    ? remoteDefaults
    : (suppliedDefaults || createInitialPlannerDefaults());

  useEffect(() => {
    if (!user || suppliedPlans !== undefined) return undefined;
    return subscribePlannerDays(user, (value, error) => {
      if (error) {
        onError?.(error);
        return;
      }
      setRemotePlans(value || {});
    });
  }, [user, suppliedPlans, onError]);

  useEffect(() => {
    if (!user || suppliedDefaults !== undefined) return undefined;
    return subscribePlannerDefaults(user, (value, error) => {
      if (error) {
        onError?.(error);
        return;
      }
      setRemoteDefaults(value || createInitialPlannerDefaults());
    });
  }, [user, suppliedDefaults, onError]);

  const updateRemotePlan = (dateKey, status) => {
    if (suppliedPlans === undefined) {
      setRemotePlans((current) => ({
        ...current,
        [dateKey]: {
          status,
          source: 'explicit',
          updatedAt: new Date().toISOString()
        }
      }));
    }
  };

  const chooseStatus = async (dateKey, status) => {
    if (!user || !isPlannerDateEditable(dateKey)) return;
    const previous = plans?.[dateKey];
    updateRemotePlan(dateKey, status);
    setSavingDates((current) => new Set(current).add(dateKey));
    try {
      await savePlannerDay(user, dateKey, status);
    } catch (error) {
      if (suppliedPlans === undefined) {
        setRemotePlans((current) => {
          const next = { ...current };
          if (previous) next[dateKey] = previous;
          else delete next[dateKey];
          return next;
        });
      }
      onError?.(error);
    } finally {
      setSavingDates((current) => {
        const next = new Set(current);
        next.delete(dateKey);
        return next;
      });
    }
  };

  const updateDefaults = async (nextDefaults) => {
    if (!user) return;
    const previous = defaults;
    if (suppliedDefaults === undefined) setRemoteDefaults(nextDefaults);
    setIsSavingDefaults(true);
    try {
      const saved = await savePlannerDefaults(user, nextDefaults);
      if (suppliedDefaults === undefined) setRemoteDefaults(saved);
    } catch (error) {
      if (suppliedDefaults === undefined) setRemoteDefaults(previous);
      onError?.(error);
    } finally {
      setIsSavingDefaults(false);
    }
  };

  const changeViewDate = (amount) => {
    const next = new Date(visibleDate);
    if (view === 'week') next.setDate(next.getDate() + amount * 7);
    else next.setMonth(next.getMonth() + amount, 1);

    const minimumMonth = new Date(firstEditable.getFullYear(), firstEditable.getMonth(), 1, 12);
    if (view === 'month' && (next < minimumMonth || next > lastMonthStart)) return;
    if (view === 'week') {
      const proposedDates = getWorkingWeekDates(next);
      if (proposedDates.length === 0 || proposedDates[4] < firstEditable) return;
      if (proposedDates[0] > lastWeekStart) return;
      setSelectedDate(null);
    } else {
      setSelectedDate(null);
    }
    setVisibleDate(next);
    localStorage.setItem('plannerVisibleDate', toDateKey(next));
  };

  const weekDates = getWorkingWeekDates(visibleDate);
  const monthWeeks = getMonthWorkdayMatrix(visibleDate);
  const previousDisabled = view === 'week'
    ? weekDates[0]?.getTime() <= firstWeekDates[0]?.getTime()
    : visibleDate.getFullYear() === firstEditable.getFullYear()
      && visibleDate.getMonth() === firstEditable.getMonth();
  const nextDisabled = view === 'week'
    ? weekDates[0]?.getTime() >= lastWeekStart.getTime()
    : visibleDate.getFullYear() === lastMonthStart.getFullYear()
      && visibleDate.getMonth() === lastMonthStart.getMonth();
  const openTeamOverview = onOpenTeamOverview || onTeamOverview;
  const showTeamOverview = () => {
    localStorage.setItem('teamPlannerView', view);
    localStorage.setItem('teamPlannerDate', toDateKey(visibleDate));
    openTeamOverview?.();
  };

  const renderCell = (date, compact = false) => {
    const dateKey = toDateKey(date);
    const editable = isPlannerDateEditable(dateKey);
    const resolution = editable
      ? resolvePlannerDay(plans, defaults, dateKey)
      : { status: PLANNER_STATUSES.EMPTY, source: 'empty' };
    const meta = statusMeta(resolution.status);
    const isSelected = selectedDate === dateKey;
    const inMonth = date.getMonth() === visibleDate.getMonth();
    return (
      <div className={`planner-date-slot ${isSelected ? 'has-popover' : ''}`} key={dateKey}>
        <button
          type="button"
          className={[
            'planner-date-cell',
            `planner-status-${resolution.status}`,
            editable ? 'is-editable' : 'is-locked',
            isSelected ? 'is-selected' : '',
            dateKey === todayKey ? 'is-current-day' : '',
            compact ? 'is-compact' : '',
            inMonth ? '' : 'is-outside-month'
          ].join(' ')}
          disabled={!editable}
          onClick={() => setSelectedDate((current) => current === dateKey ? null : dateKey)}
          onContextMenu={(event) => {
            event.preventDefault();
            if (editable) {
              chooseStatus(dateKey, PLANNER_STATUSES.EMPTY);
              setSelectedDate(null);
            }
          }}
          title={`${date.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}: ${meta.label}${resolution.source === 'default' ? ' (recurring default)' : ''}${editable ? '. Right-click to clear.' : ' — locked.'}`}
          aria-label={`${dateKey}, ${meta.label}${editable ? '' : ', locked'}`}
          aria-expanded={isSelected}
        >
          <span className="planner-cell-day">
            {date.getDate()}
          </span>
          <span className="planner-cell-icon" aria-hidden="true">{meta.icon}</span>
          {resolution.source === 'default' && (
            <span className="planner-recurring-mark" title="Recurring weekday default">↻</span>
          )}
          {savingDates.has(dateKey) && <span className="planner-saving-dot" title="Saving" />}
        </button>
        {isSelected && (
          <div className="planner-cell-actions" role="group" aria-label={`Choose status for ${dateKey}`}>
            {STATUS_OPTIONS.map((option) => (
              <button
                key={option.value}
                type="button"
                className={`planner-cell-action planner-status-${option.value}`}
                title={option.label}
                aria-label={option.label}
                disabled={savingDates.has(dateKey)}
                onClick={() => {
                  chooseStatus(dateKey, option.value);
                  setSelectedDate(null);
                }}
              >
                {option.icon}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const switchView = (nextView) => {
    const nextVisibleDate = firstEditable;
    setView(nextView);
    setVisibleDate(nextVisibleDate);
    setSelectedDate(null);
    localStorage.setItem('plannerView', nextView);
    localStorage.setItem('plannerVisibleDate', toDateKey(nextVisibleDate));
  };

  return (
    <section className={`planning-panel ${className}`}>
      <div className="planning-panel-header">
        <div>
          <h2>Plan ahead</h2>
          <p className="planning-subtitle">
            Today and tomorrow stay in the daily workflow. Planning begins {firstEditable.toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}.
          </p>
        </div>
      </div>

      <div className="planner-toolbar">
        <div className="planner-view-switch" role="group" aria-label="Planner view">
          <button type="button" className={view === 'week' ? 'active' : ''} onClick={() => switchView('week')}>Week</button>
          <button type="button" className={view === 'month' ? 'active' : ''} onClick={() => switchView('month')}>Month</button>
        </div>
        <div className="planner-period-controls">
          <button type="button" disabled={previousDisabled} onClick={() => changeViewDate(-1)} aria-label={`Previous ${view}`}>‹</button>
          <strong>
            {view === 'week'
              ? `${weekDates[0]?.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${weekDates[4]?.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`
              : visibleDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
          </strong>
          <button type="button" disabled={nextDisabled} onClick={() => changeViewDate(1)} aria-label={`Next ${view}`}>›</button>
          <button type="button" className="planner-today-button" onClick={() => {
            setVisibleDate(firstEditable);
            setSelectedDate(null);
            localStorage.setItem('plannerVisibleDate', toDateKey(firstEditable));
          }}>First available</button>
        </div>
      </div>

      {view === 'week' ? (
        <div className="planner-week-grid">
          {weekDates.map((date) => renderCell(date, true))}
        </div>
      ) : (
        <div className="planner-month-calendar">
          <div className="planner-month-weekdays">
            {PLANNER_WEEKDAYS.map(({ short }) => <span key={short}>{short}</span>)}
          </div>
          <div className="planner-month-grid">
            {monthWeeks.flat().map((date) => renderCell(date))}
          </div>
        </div>
      )}

      <p className="planner-hint">Tap a date, choose a symbol, and it saves automatically. Right-click to clear.</p>

      <details
        className="planner-recurring-section"
        open={recurringOpen}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          setRecurringOpen(open);
          localStorage.setItem('plannerRecurringOpen', String(open));
        }}
      >
        <summary>
          <span>↻ Recurring weekday defaults</span>
          <span className={`planner-enabled-pill ${defaults.enabled ? 'enabled' : ''}`}>
            {defaults.enabled ? 'On' : 'Off'}
          </span>
        </summary>
        <div className="planner-recurring-content">
          <label className="planner-default-toggle">
            <input
              type="checkbox"
              checked={Boolean(defaults.enabled)}
              disabled={!user || isSavingDefaults}
              onChange={(event) => updateDefaults({ ...defaults, enabled: event.target.checked })}
            />
            <span className="planner-toggle-track"><span /></span>
            <span>Use recurring defaults when a day has no explicit plan</span>
          </label>
          <div className="planner-default-days">
            {PLANNER_WEEKDAYS.map(({ day, short, label }) => (
              <label key={day}>
                <span>{short}</span>
                <select
                  aria-label={`Default for ${label}`}
                  value={defaults.weekdays?.[day] || PLANNER_STATUSES.EMPTY}
                  disabled={!defaults.enabled || !user || isSavingDefaults}
                  onChange={(event) => updateDefaults({
                    ...defaults,
                    weekdays: {
                      ...defaults.weekdays,
                      [day]: event.target.value
                    }
                  })}
                >
                  <option value={PLANNER_STATUSES.EMPTY}>— No default</option>
                  {STATUS_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.icon} {option.label}</option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        </div>
      </details>

      {openTeamOverview && (
        <div className="planner-overview-footer">
          <button type="button" className="planner-overview-trigger" onClick={showTeamOverview}>
            <span aria-hidden="true">👥</span> Team overview
          </button>
        </div>
      )}
    </section>
  );
};

const fromKey = (dateKey) => {
  const [year, month, day] = dateKey.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
};

export { PlanningPanel };
export default PlanningPanel;
