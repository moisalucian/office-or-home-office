import StatusCard from './StatusCard';
import { isTeamIncluded } from '../teams';
import './StatusGrid.css';

function StatusGrid({ statuses, tomorrowDate, nextWorkingDayName, members = {}, selectedTeam = 'ALL', selectedTeamsMulti = [] }) {
  const tomorrowStatuses = Object.entries(statuses)
    .filter(([, value]) => value.date === tomorrowDate)
    .filter(([user]) => isTeamIncluded(members[user]?.team, selectedTeam, selectedTeamsMulti));

  return (
    <div className="status-section">
      <h2 className="status-title-draggable">
        <span className="status-title-text">Status for {nextWorkingDayName} ({tomorrowDate})</span>
      </h2>
      <div className="status-grid">
        {tomorrowStatuses.map(([user, data]) => (
          <StatusCard 
            key={user} 
            user={user} 
            status={data.status} 
          />
        ))}
      </div>
    </div>
  );
}

export default StatusGrid;
