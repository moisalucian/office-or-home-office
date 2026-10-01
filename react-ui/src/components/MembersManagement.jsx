import { useMemo, useState } from 'react';
import { isMemberActiveRecently, getOrphanedStatusNames } from '../teams';
import './MembersManagement.css';

const MembersManagement = ({
  members = {},
  statuses = {},
  activityLogs = [],
  onClose,
  onDeleteMember,
  onDeleteStatusEntry,
  onRunCleanup
}) => {
  const [pendingDeleteName, setPendingDeleteName] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isCleaning, setIsCleaning] = useState(false);
  const [cleanupResult, setCleanupResult] = useState('');

  const rows = useMemo(() => {
    return Object.entries(members)
      .map(([name, data]) => ({
        name,
        team: data?.team || '—',
        active: isMemberActiveRecently(name, statuses, activityLogs)
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [members, statuses, activityLogs]);

  const orphanedStatusNames = useMemo(
    () => getOrphanedStatusNames(statuses, members).sort((a, b) => a.localeCompare(b)),
    [statuses, members]
  );

  const pendingRow = rows.find(r => r.name === pendingDeleteName);
  const teammatesRemaining = pendingRow
    ? rows.filter(r => r.name !== pendingRow.name && r.team === pendingRow.team).map(r => r.name)
    : [];

  const handleConfirmDelete = async () => {
    if (!pendingDeleteName) return;
    setIsDeleting(true);
    try {
      await onDeleteMember(pendingDeleteName);
    } finally {
      setIsDeleting(false);
      setPendingDeleteName(null);
    }
  };

  const handleRunCleanup = async () => {
    setIsCleaning(true);
    setCleanupResult('');
    try {
      const result = await onRunCleanup();
      const { removedStatuses = 0, removedLogs = 0 } = result || {};
      setCleanupResult(`Removed ${removedStatuses} old status ${removedStatuses === 1 ? 'entry' : 'entries'} and ${removedLogs} old activity ${removedLogs === 1 ? 'day' : 'days'}.`);
    } catch (error) {
      console.error('Manual cleanup failed:', error);
      setCleanupResult('Cleanup failed - check the console for details.');
    } finally {
      setIsCleaning(false);
    }
  };

  return (
    <div className="firebase-config-overlay">
      <div className="firebase-config-modal members-management-modal">
        <div className="firebase-config-header">
          <h3>🧑‍🤝‍🧑 Members Management</h3>
          {onClose && (
            <button className="firebase-config-close" onClick={onClose}>❌</button>
          )}
        </div>

        <div className="firebase-config-content">
          {rows.length === 0 ? (
            <p className="members-management-empty">No members registered yet.</p>
          ) : (
            <div className="members-management-table">
              <div className="members-management-row members-management-header-row">
                <div className="mm-cell mm-name">Name</div>
                <div className="mm-cell mm-team">Team</div>
                <div className="mm-cell mm-active">Logged in past 7 days?</div>
                <div className="mm-cell mm-action"></div>
              </div>
              <div className="members-management-body">
                {rows.map(row => (
                  <div key={row.name} className="members-management-row">
                    <div className="mm-cell mm-name">{row.name}</div>
                    <div className="mm-cell mm-team">{row.team}</div>
                    <div className="mm-cell mm-active">
                      {row.active ? (
                        <span className="mm-active-yes" title="Active in the past 7 days">✅</span>
                      ) : (
                        <span className="mm-active-no" title="No activity in the past 7 days">❌</span>
                      )}
                    </div>
                    <div className="mm-cell mm-action">
                      <button
                        className="mm-delete-btn"
                        title={`Remove ${row.name}`}
                        onClick={() => setPendingDeleteName(row.name)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="mm-cleanup-section">
            <h4 className="mm-cleanup-title">⚠️ Advanced Cleanup</h4>
            <p className="mm-cleanup-hint">
              These actions touch the shared Firebase data directly. Only use them if you know what you're removing.
            </p>

            {orphanedStatusNames.length > 0 && (
              <div className="mm-orphan-list">
                <p className="mm-orphan-label">
                  Status entries with no matching member (leftover names, e.g. from before teams existed):
                </p>
                {orphanedStatusNames.map(name => (
                  <div key={name} className="members-management-row mm-orphan-row">
                    <div className="mm-cell mm-name">{name}</div>
                    <div className="mm-cell mm-team">{statuses[name]?.date || '—'}</div>
                    <div className="mm-cell mm-active"></div>
                    <div className="mm-cell mm-action">
                      <button
                        className="mm-delete-btn"
                        title={`Remove status entry for ${name}`}
                        onClick={() => onDeleteStatusEntry(name)}
                      >
                        🗑️
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="mm-cleanup-actions">
              <button className="mm-cleanup-btn" disabled={isCleaning} onClick={handleRunCleanup}>
                {isCleaning ? 'Cleaning…' : '🧹 Run 7-day cleanup now'}
              </button>
              {cleanupResult && <span className="mm-cleanup-result">{cleanupResult}</span>}
            </div>
          </div>
        </div>

        {pendingRow && (
          <div className="mm-confirm-overlay">
            <div className="mm-confirm-box">
              <p>Are you sure you want to delete this member? <strong>{pendingRow.name}</strong></p>
              {teammatesRemaining.length > 0 && (
                <p className="mm-confirm-note">
                  {teammatesRemaining.join(', ')} {teammatesRemaining.length === 1 ? 'is' : 'are'} still part of team {pendingRow.team}.
                </p>
              )}
              <div className="mm-confirm-actions">
                <button className="primary" disabled={isDeleting} onClick={handleConfirmDelete}>
                  {isDeleting ? 'Removing…' : 'Yes'}
                </button>
                <button className="secondary" disabled={isDeleting} onClick={() => setPendingDeleteName(null)}>
                  No
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default MembersManagement;

