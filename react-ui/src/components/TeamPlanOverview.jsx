import { useEffect, useMemo, useState } from 'react';
import {
  PLANNER_STATUSES,
  fromDateKey,
  getMonthWorkdayMatrix,
  getPlannerFirstEditableDate,
  getWorkingWeekDates,
  isPlannerDateEditable,
  resolvePlannerDay,
  toDateKey
} from '../planner';
import './TeamPlanOverview.css';

const STATUS_DETAILS = {
  [PLANNER_STATUSES.OFFICE]: { icon: '🏢', label: 'Office' },
  [PLANNER_STATUSES.HOME]: { icon: '🏠', label: 'Home Office' },
  [PLANNER_STATUSES.NOT_SURE]: { icon: '❓', label: 'Not Sure' },
  [PLANNER_STATUSES.EMPTY]: { icon: '', label: 'No plan' }
};

const getUsers = (users, members, plans, defaults) => {
  const provided = Array.isArray(users)
    ? users.map((entry) => typeof entry === 'string' ? entry : entry?.name).filter(Boolean)
    : Object.keys(users || {});
  return [...new Set([
    ...provided,
    ...Object.keys(members || {}),
    ...Object.keys(plans || {}),
    ...Object.keys(defaults || {})
  ])];
};

const TeamPlanOverview = ({
  users = [],
  members = {},
  plans = {},
  defaults = {},
  filters = {},
  selectedTeam,
  selectedTeamsMulti,
  weekStart,
  month,
  onClose,
  onEscape,
  className = ''
}) => {
  const firstEditable = useMemo(() => getPlannerFirstEditableDate(), []);
  const storedDate = useMemo(() => fromDateKey(localStorage.getItem('teamPlannerDate')), []);
  const [visibleWeek, setVisibleWeek] = useState(weekStart || storedDate || firstEditable);
  const [visibleMonth, setVisibleMonth] = useState(month || storedDate || firstEditable);
  const [view, setView] = useState(() => localStorage.getItem('teamPlannerView') || 'week');
  const [activeTeamFilter, setActiveTeamFilter] = useState(
    () => selectedTeam || filters.selectedTeam || filters.team || 'ALL'
  );

  const firstWeek = useMemo(() => getWorkingWeekDates(firstEditable), [firstEditable]);
  const lastWeekStart = useMemo(() => {
    const value = new Date(firstWeek[0]);
    value.setDate(value.getDate() + 7);
    return value;
  }, [firstWeek]);
  const lastMonthStart = useMemo(
    () => new Date(firstEditable.getFullYear(), firstEditable.getMonth() + 1, 1, 12),
    [firstEditable]
  );
  const selectedTeams = useMemo(() => (
    selectedTeamsMulti?.length
      ? selectedTeamsMulti
      : (filters.selectedTeamsMulti || filters.teams || [])
  ), [selectedTeamsMulti, filters.selectedTeamsMulti, filters.teams]);

  const weekDates = useMemo(
    () => getWorkingWeekDates(visibleWeek),
    [visibleWeek]
  );
  const monthWeeks = useMemo(
    () => getMonthWorkdayMatrix(visibleMonth).map((week) => (
      week.filter((date) => date.getMonth() === visibleMonth.getMonth())
    )),
    [visibleMonth]
  );
  const monthDates = monthWeeks.flat();
  const visibleDates = view === 'week' ? weekDates : monthDates;

  const teams = useMemo(() => (
    [...new Set(Object.values(members || {}).map((member) => member?.team).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b))
  ), [members]);

  const includedUsers = useMemo(() => (
    getUsers(users, members, plans, defaults)
      .filter((name) => {
        const team = members?.[name]?.team;
        if (activeTeamFilter === 'ALL') return true;
        if (activeTeamFilter === 'MULTIPLE') return selectedTeams.includes(team);
        return team === activeTeamFilter;
      })
      .filter((name) => {
        const userPlans = plans?.[name] || {};
        const userDefaults = defaults?.[name];
        return visibleDates.some((date) => {
          if (!isPlannerDateEditable(date)) return false;
          const resolved = resolvePlannerDay(userPlans, userDefaults, date);
          return resolved.status !== PLANNER_STATUSES.EMPTY;
        });
      })
      .sort((a, b) => a.localeCompare(b))
  ), [users, members, plans, defaults, activeTeamFilter, selectedTeams, visibleDates]);

  useEffect(() => {
    setActiveTeamFilter(selectedTeam || filters.selectedTeam || filters.team || 'ALL');
  }, [selectedTeam, filters.selectedTeam, filters.team]);

  useEffect(() => {
    if (!onClose && !onEscape) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        (onEscape || onClose)();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, onEscape]);

  const changeView = (nextView) => {
    setView(nextView);
    localStorage.setItem('teamPlannerView', nextView);
  };

  const changeWeek = (amount) => {
    const next = new Date(visibleWeek);
    next.setDate(next.getDate() + amount * 7);
    const dates = getWorkingWeekDates(next);
    if (dates[0] < firstWeek[0] || dates[0] > lastWeekStart) return;
    setVisibleWeek(next);
  };

  const changeMonth = (amount) => {
    const next = new Date(visibleMonth);
    next.setMonth(next.getMonth() + amount, 1);
    if (next < new Date(firstEditable.getFullYear(), firstEditable.getMonth(), 1, 12)) return;
    if (next > lastMonthStart) return;
    setVisibleMonth(next);
  };

  const renderStatus = (user, date) => {
    const editable = isPlannerDateEditable(date);
    const resolved = editable
      ? resolvePlannerDay(plans?.[user], defaults?.[user], date)
      : { status: PLANNER_STATUSES.EMPTY, source: 'locked' };
    const meta = STATUS_DETAILS[resolved.status] || STATUS_DETAILS[PLANNER_STATUSES.EMPTY];
    return (
      <div
        className={`overview-status overview-status-${resolved.status} overview-source-${resolved.source}`}
        title={`${user}: ${meta.label}${resolved.source === 'default' ? ' (recurring default)' : ''}`}
        aria-label={`${user}, ${toDateKey(date)}, ${meta.label}`}
      >
        {resolved.status !== PLANNER_STATUSES.EMPTY && (
          <span className="overview-status-icon" aria-hidden="true">{meta.icon}</span>
        )}
        {resolved.source === 'default' && (
          <span className="overview-status-recurring" aria-hidden="true">↻</span>
        )}
      </div>
    );
  };
  const todayKey = toDateKey(new Date());

  const currentMonth = firstEditable.getFullYear() === visibleMonth.getFullYear()
    && firstEditable.getMonth() === visibleMonth.getMonth();
  const nextDisabled = view === 'week'
    ? getWorkingWeekDates(visibleWeek)[0].getTime() >= lastWeekStart.getTime()
    : !currentMonth;
  const previousDisabled = view === 'week'
    ? getWorkingWeekDates(visibleWeek)[0].getTime() <= firstWeek[0].getTime()
    : currentMonth;
  const gridStyle = {
    '--overview-date-count': visibleDates.length,
    '--overview-date-width': view === 'week' ? '108px' : '58px'
  };

  return (
    <div className={`team-plan-overview ${className}`} role="dialog" aria-modal="true" aria-labelledby="team-plan-title">
      <header className="team-plan-header">
        <div className="team-plan-title-block">
          <p>Read-only shared view</p>
          <h2 id="team-plan-title">Team plan overview</h2>
          <span>{includedUsers.length} planned {includedUsers.length === 1 ? 'person' : 'people'}</span>
        </div>
        <div className="team-plan-view-switch" role="group" aria-label="Overview view">
          <button type="button" className={view === 'week' ? 'active' : ''} onClick={() => changeView('week')}>Week</button>
          <button type="button" className={view === 'month' ? 'active' : ''} onClick={() => changeView('month')}>Month</button>
        </div>
        <label className="team-plan-filter">
          <span>Team</span>
          <select
            value={activeTeamFilter}
            onChange={(event) => {
              setActiveTeamFilter(event.target.value);
              localStorage.setItem('selectedTeamFilter', event.target.value);
            }}
          >
            <option value="ALL">All Teams</option>
            <option value="MULTIPLE">Multiple Teams</option>
            {teams.map((team) => <option key={team} value={team}>{team}</option>)}
          </select>
        </label>
      </header>

      <section className="team-plan-content">
        <div className="team-plan-range-bar">
          <div>
            <span>{view === 'week' ? 'Week overview' : 'Month overview'}</span>
            <h3>
              {view === 'week'
                ? `${visibleDates[0]?.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })} – ${visibleDates.at(-1)?.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' })}`
                : visibleMonth.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
            </h3>
          </div>
          <div className="team-plan-nav">
            <button
              type="button"
              disabled={previousDisabled}
              onClick={() => view === 'week' ? changeWeek(-1) : changeMonth(-1)}
              aria-label={`Previous ${view}`}
            >‹</button>
            <button
              type="button"
              disabled={nextDisabled}
              onClick={() => view === 'week' ? changeWeek(1) : changeMonth(1)}
              aria-label={`Next ${view}`}
            >›</button>
          </div>
        </div>

        {includedUsers.length === 0 ? (
          <div className="team-plan-empty">No matching people have plans in this {view}.</div>
        ) : view === 'month' ? (
          <div className={`overview-month-cards cards-${Math.min(includedUsers.length, 3)}`}>
            {includedUsers.map((user) => (
              <article className="overview-month-card" key={user}>
                <div className="overview-month-person">
                  <span className="overview-avatar" aria-hidden="true">{user.slice(0, 1).toUpperCase()}</span>
                  <span>
                    <strong>{user}</strong>
                    <small>{members?.[user]?.team || 'Unassigned'}</small>
                  </span>
                </div>
                <div className="overview-month-calendar">
                  {['Mon', 'Tue', 'Wed', 'Thu', 'Fri'].map((day) => (
                    <div className="overview-month-weekday" key={day}>{day.slice(0, 1)}</div>
                  ))}
                  {monthWeeks.flatMap((week, weekIndex) => {
                    const row = ['1', '2', '3', '4', '5'].map((day, dayIndex) => {
                      const date = week.find((value) => value.getDay() === dayIndex + 1);
                      if (!date || date.getMonth() !== visibleMonth.getMonth()) {
                        return <div className="overview-month-cell is-blank" key={`${weekIndex}-${day}`} />;
                      }
                      const editable = isPlannerDateEditable(date);
                      return (
                        <div
                          className={`overview-month-cell ${editable ? '' : 'is-locked'} ${toDateKey(date) === todayKey ? 'is-current-day' : ''}`}
                          key={toDateKey(date)}
                        >
                                  <span className="overview-month-day-number">{date.getDate()}</span>
                          {renderStatus(user, date)}
                        </div>
                      );
                    });
                    return row;
                  })}
                </div>
              </article>
            ))}
          </div>
        ) : (
          <div className={`overview-matrix-scroll overview-${view}`}>
            <div className="overview-matrix" style={gridStyle}>
              <div className="overview-member-header">Member</div>
              {visibleDates.map((date) => (
                <div
                  className={`overview-date-header ${toDateKey(date) === todayKey ? 'is-current-day' : ''}`}
                  key={toDateKey(date)}
                >
                  <strong>{date.toLocaleDateString('en-US', { weekday: 'short' })}</strong>
                  <span>{date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>
                </div>
              ))}
              {includedUsers.map((user) => (
                <div className="overview-member-row" key={user}>
                  <div className="overview-member">
                    <span className="overview-avatar" aria-hidden="true">{user.slice(0, 1).toUpperCase()}</span>
                    <span>
                      <strong>{user}</strong>
                      <small>{members?.[user]?.team || 'Unassigned'}</small>
                    </span>
                  </div>
                  {visibleDates.map((date) => (
                    <div className="overview-date-cell" key={toDateKey(date)}>
                      {renderStatus(user, date)}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </section>
    </div>
  );
};

export { TeamPlanOverview };
export default TeamPlanOverview;
