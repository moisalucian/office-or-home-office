import { useState, useEffect } from 'react';
import { isTeamIncluded } from '../teams';
import { formatLocalDateKey } from '../utils/dateUtils';
import './ActivityLog.css';

const ActivityLog = ({ 
  activityLogs = [], 
  statuses = {}, 
  members = {},
  selectedTeam = 'ALL',
  selectedTeamsMulti = [],
  isWindowMode = false
}) => {
  const [splitPosition, setSplitPosition] = useState(() => {
    const saved = localStorage.getItem('activityLogSplitPosition');
    return saved ? parseFloat(saved) : 50; // Default to 50% (middle)
  });

  // Listen for external reset events
  useEffect(() => {
    const handleReset = () => {
      setSplitPosition(50);
    };
    
    window.addEventListener('resetActivityLogLayout', handleReset);
    const handleStorage = (event) => {
      if (event.key === 'activityLogSplitPosition') {
        setSplitPosition(Number(event.newValue) || 50);
      }
    };
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('resetActivityLogLayout', handleReset);
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  // Helper functions for status processing
  const getStatusIcon = (status) => {
    switch (status) {
      case 'yes': return '🏢'; // Office building
      case 'no': return '🏠'; // House
      case 'undecided': return '❓'; // Question mark
      default: return '−';
    }
  };

  const getStatusText = (status) => {
    switch (status) {
      case 'yes': return 'Office';
      case 'no': return 'Home';
      case 'undecided': return 'Undecided';
      default: return 'No status';
    }
  };

  // Generate 7-day data structure (oldest to newest, left to right)
  const generateDailyData = () => {
    const workingDays = [];
    const today = new Date();
    const todayIsWeekend = today.getDay() === 0 || today.getDay() === 6;
    
    // Start with previous working days (going backwards 5 days for historical data)
    let current = new Date(today);
    const historicalDays = [];
    
    // Collect 5 historical working days (excluding today)
    current.setDate(current.getDate() - 1); // Start from yesterday
    while (historicalDays.length < 5) {
      if (current.getDay() >= 1 && current.getDay() <= 5) {
        historicalDays.unshift({
          dateKey: formatLocalDateKey(current),
          dayName: current.toLocaleDateString('en-US', { weekday: 'short' }),
          fullDate: current.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
          isTomorrow: false,
          isToday: false,
          isHistorical: true // Mark as historical so status doesn't auto-populate
        });
      }
      current.setDate(current.getDate() - 1);
    }
    
    // Add historical days first (oldest to newest)
    workingDays.push(...historicalDays);
    
    // Add today (if it's a working day) - second to last column, highlighted
    if (!todayIsWeekend) {
      workingDays.push({
        dateKey: formatLocalDateKey(today),
        dayName: today.toLocaleDateString('en-US', { weekday: 'short' }),
        fullDate: today.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
        isTomorrow: false,
        isToday: true
      });
    }
    
    // Add tomorrow (last column) - next working day
    const tomorrow = new Date(today);
    tomorrow.setDate(tomorrow.getDate() + 1);
    
    // Skip weekends for tomorrow
    while (tomorrow.getDay() === 0 || tomorrow.getDay() === 6) {
      tomorrow.setDate(tomorrow.getDate() + 1);
    }
    
    workingDays.push({
      dateKey: formatLocalDateKey(tomorrow),
      dayName: tomorrow.toLocaleDateString('en-US', { weekday: 'short' }),
      fullDate: tomorrow.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }),
      isTomorrow: true,
      isToday: false
    });
    
    return workingDays;
  };

  // Process data for the overview table
  const generateStatusMatrix = () => {
    const days = generateDailyData();
    const allUsers = new Set();
    
    // Collect all users from statuses and activity logs
    Object.keys(statuses).forEach(user => allUsers.add(user));
    activityLogs.forEach(dayLog => {
      dayLog.entries.forEach(entry => allUsers.add(entry.user));
    });
    
    // Build status matrix
    const statusMatrix = {};
    Array.from(allUsers).forEach(user => {
      statusMatrix[user] = {};
    });
    
    // Get the valid date keys from our 7-day structure
    const validDateKeys = days.map(d => d.dateKey);
    
    // Fill from activity logs first - only for dates within our 7-day window
    activityLogs.forEach(dayLog => {
      const userEntries = {};
      dayLog.entries.forEach(entry => {
        if (!userEntries[entry.user]) userEntries[entry.user] = [];
        userEntries[entry.user].push(entry);
      });
      
      Object.keys(userEntries).forEach(user => {
        const latestEntry = userEntries[user][0];
        // Use the targetDate instead of dayLog.date to place the status in the correct column
        const targetColumn = latestEntry.targetDate || dayLog.date;
        
        // Only add if the target column is within our 7-day window
        if (validDateKeys.includes(targetColumn)) {
          statusMatrix[user][targetColumn] = {
            status: latestEntry.status,
            time: latestEntry.time,
            targetDate: latestEntry.targetDate
          };
        }
      });
    });
    
    // Add current live statuses - but only for dates within our 7-day window
    Object.entries(statuses).forEach(([user, userData]) => {
      const targetColumn = userData.date;
      
      // Only add live status if the target date is within our 7-day window
      if (validDateKeys.includes(targetColumn)) {
        statusMatrix[user][targetColumn] = {
          status: userData.status,
          time: new Date().toTimeString().slice(0, 5),
          targetDate: userData.date,
          isLive: true
        };
      }
    });
    
    // Filter users with actual data in the 7 days
    let usersWithData = Array.from(allUsers).filter(user => {
      return validDateKeys.some(dateKey => {
        const userStatus = statusMatrix[user][dateKey];
        return userStatus && userStatus.status;
      });
    });

    // Filter by the current team selection (ALL/MULTIPLE/specific team)
    usersWithData = usersWithData.filter(user => isTeamIncluded(members[user]?.team, selectedTeam, selectedTeamsMulti));
    
    return { days, statusMatrix, users: usersWithData.sort() };
  };

  // Group users by team for the overview table. Divider rows only render for "All Teams"
  // or "Multiple Teams" (and only when there's more than one group), so the table never
  // looks broken for a single-team view.
  const groupUsersByTeam = (usersList) => {
    const groupingEnabled = selectedTeam === 'ALL' || selectedTeam === 'MULTIPLE';
    if (!groupingEnabled) {
      return { groups: [{ team: null, users: usersList }], showDividers: false };
    }

    const buckets = new Map();
    usersList.forEach(user => {
      const userTeam = members[user]?.team || 'Unassigned';
      if (!buckets.has(userTeam)) buckets.set(userTeam, []);
      buckets.get(userTeam).push(user);
    });

    const teamNames = Array.from(buckets.keys())
      .filter(t => t !== 'Unassigned')
      .sort((a, b) => a.localeCompare(b));
    const orderedNames = buckets.has('Unassigned') ? [...teamNames, 'Unassigned'] : teamNames;
    const groups = orderedNames.map(teamName => ({ team: teamName, users: buckets.get(teamName) }));

    return { groups, showDividers: groups.length > 1 };
  };

  const { days, statusMatrix, users } = generateStatusMatrix();
  const { groups, showDividers } = groupUsersByTeam(users);

  return (
    <div className={`activity-log ${isWindowMode ? 'window-mode' : 'maximized-mode'}`}>
      {/* Header with centered title and top-right reset button */}
      <div className="activity-log-header">
        <h3><span className="selectable">Activity Log</span></h3>
      </div>

      {/* Split container */}
      <div className="activity-log-split-container">
        {/* Top Section - Daily Overview */}
        <div 
          className="activity-overview-section"
          style={{ height: `${splitPosition}%` }}
        >
          <h4><span className="selectable">Last Status - Daily Overview</span></h4>
          <div className="activity-overview-content">
            {users.length === 0 ? (
              <div className="no-data-message">
                {selectedTeam === 'ALL' ? 'No users have set status yet.' : 'No users have set status yet for this selection.'}
              </div>
            ) : (
              <div className="overview-table-container">
                {/* Fixed header */}
                <div className="overview-table-header">
                  <div className="overview-header-cell user-header selectable">User</div>
                  {days.map(day => (
                    <div 
                      key={day.dateKey} 
                      className={`overview-header-cell day-header selectable ${day.isToday ? 'today' : ''}`}
                    >
                      <div className="day-name">{day.dayName}</div>
                      <div className="day-date">{day.fullDate}</div>
                    </div>
                  ))}
                </div>
                
                {/* Scrollable content */}
                <div className="overview-table-body">
                  {groups.map(group => (
                    <div key={group.team || 'single-group'} className="overview-team-group">
                      {showDividers && (
                        <div className="overview-team-divider">
                          <span className="overview-team-divider-label selectable">{group.team}</span>
                        </div>
                      )}
                      {group.users.map(user => (
                        <div key={user} className="overview-table-row">
                          <div className="overview-cell user-cell selectable">{user}</div>
                          {days.map(day => {
                            const userStatus = statusMatrix[user][day.dateKey];
                            return (
                              <div 
                                key={day.dateKey}
                                className={`overview-cell status-cell selectable ${userStatus ? `status-${userStatus.status}` : 'status-empty'}`}
                                title={userStatus ? `${userStatus.time} - ${getStatusText(userStatus.status)}` : 'No status set'}
                              >
                                {userStatus ? getStatusIcon(userStatus.status) : '−'}
                              </div>
                            );
                          })}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Horizontal Divider */}
        <div 
          className="activity-horizontal-divider"
          onMouseDown={(e) => {
            e.preventDefault(); // Prevent text selection
            const startY = e.clientY;
            const startSplit = splitPosition;
            
            // Disable text selection during drag
            document.body.style.userSelect = 'none';
            document.body.style.webkitUserSelect = 'none';
            document.body.style.msUserSelect = 'none';
            
            const handleMouseMove = (e) => {
              e.preventDefault();
              const container = e.target.closest('.activity-log-split-container');
              if (!container) return;
              
              const containerRect = container.getBoundingClientRect();
              const deltaY = e.clientY - startY;
              const deltaPercent = (deltaY / containerRect.height) * 100;
              
              // Constrain between 20% and 80%
              const newSplit = Math.max(20, Math.min(80, startSplit + deltaPercent));
              setSplitPosition(newSplit);
              localStorage.setItem('activityLogSplitPosition', newSplit.toString());
            };
            
            const handleMouseUp = () => {
              // Re-enable text selection
              document.body.style.userSelect = '';
              document.body.style.webkitUserSelect = '';
              document.body.style.msUserSelect = '';
              
              document.removeEventListener('mousemove', handleMouseMove);
              document.removeEventListener('mouseup', handleMouseUp);
            };
            
            document.addEventListener('mousemove', handleMouseMove);
            document.addEventListener('mouseup', handleMouseUp);
          }}
        />

        {/* Bottom Section - Activity History */}
        <div 
          className="activity-history-section"
          style={{ height: `${100 - splitPosition}%` }}
        >
          <h4><span className="selectable">Past 7 Days Activity History</span></h4>
          <div className="activity-history-content">
            {(() => {
              const filteredLogs = selectedTeam === 'ALL'
                ? activityLogs
                : activityLogs
                    .map(dayLog => ({
                      ...dayLog,
                      entries: dayLog.entries.filter(entry => isTeamIncluded(members[entry.user]?.team, selectedTeam, selectedTeamsMulti))
                    }))
                    .filter(dayLog => dayLog.entries.length > 0);

              if (activityLogs.length === 0) {
                return <div className="no-data-message">No activity recorded yet. Status changes will appear here.</div>;
              }

              if (filteredLogs.length === 0) {
                return <div className="no-data-message">No activity recorded yet for this selection.</div>;
              }

              return (
                <div className="activity-history-scrollable scroll-no-drag">
                  {filteredLogs.map((dayLog) => (
                    <div key={dayLog.date} className="activity-day">
                      <h5 className="activity-day-header selectable">{dayLog.dayName}</h5>
                      {dayLog.entries.map((entry, entryIndex) => (
                        <div key={entryIndex} className="activity-entry">
                          <span className="activity-time selectable">{entry.time}</span>
                          <span className={`activity-message selectable ${entry.colorClass}`}>
                            {entry.message}
                          </span>
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              );
            })()}
          </div>
        </div>
      </div>
    </div>
  );
};

export default ActivityLog;
