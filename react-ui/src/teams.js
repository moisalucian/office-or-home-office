// Team / member registry helpers.
// Adds a lightweight, additive "members" node (name -> { team }) to Firebase so we can
// detect duplicate names and group/filter the app by team, without changing how
// "statuses"/"activityLogs" already work. Older app versions simply never read/write
// this node, so nothing breaks while the team rolls out the update gradually.
import { database } from "./firebase";
import { ref, set, remove, onValue, get } from "firebase/database";
import { waitForAuth } from "./auth";

const normalize = (value) => (value || '').trim().toLowerCase();

// Subscribe to the members registry. Returns an unsubscribe function.
export const subscribeMembers = (callback) => {
  const membersRef = ref(database, 'members');
  return onValue(membersRef, (snapshot) => {
    callback(snapshot.val() || {});
  });
};

// Case-insensitive check whether candidateName is already used by someone else.
// currentName (the user's own previous name, if any) is excluded from the check.
export const isNameTaken = (candidateName, currentName, members = {}, statuses = {}) => {
  const candidate = normalize(candidateName);
  if (!candidate) return false;

  const current = normalize(currentName);
  if (candidate === current) return false;

  const registeredNames = new Set([
    ...Object.keys(members || {}).map(normalize),
    ...Object.keys(statuses || {}).map(normalize)
  ]);

  return registeredNames.has(candidate);
};

// Whether a member's team should be visible under the current "Dashboard for Team(s)" filter.
// selectedTeamFilter is 'ALL', 'MULTIPLE', or a specific team name.
export const isTeamIncluded = (team, selectedTeamFilter, selectedTeamsMulti = []) => {
  if (selectedTeamFilter === 'ALL') return true;
  if (selectedTeamFilter === 'MULTIPLE') return selectedTeamsMulti.includes(team);
  return team === selectedTeamFilter;
};

// Distinct, sorted list of team names currently registered by any member.
export const getTeamsList = (members = {}) => {
  const seen = new Map(); // normalized team -> original casing (first one wins)
  Object.values(members || {}).forEach((data) => {
    const team = data?.team;
    if (!team) return;
    const key = normalize(team);
    if (!seen.has(key)) seen.set(key, team.trim());
  });
  return Array.from(seen.values()).sort((a, b) => a.localeCompare(b));
};

// Save/update a member's team assignment, optionally moving from an old name.
export const renameMember = async (oldName, newName, team) => {
  if (!newName || !team) return;
  await waitForAuth();

  if (oldName && oldName !== newName) {
    const oldRef = ref(database, `members/${oldName}`);
    await remove(oldRef);
  }

  const newRef = ref(database, `members/${newName}`);
  await set(newRef, { team: team.trim(), updatedAt: new Date().toISOString() });
};

// Remove a member's registry entry and their current live status (Teams Management cleanup).
// Historical activity log entries are left untouched and age out naturally within ~7 days.
export const deleteMember = async (name) => {
  if (!name) return;
  await waitForAuth();
  await remove(ref(database, `members/${name}`));
  await remove(ref(database, `statuses/${name}`));
};

// Whether a name shows up anywhere in the currently retained 7-day window of data.
// Both "statuses" and "activityLogs" are already pruned to ~7 days elsewhere, so presence
// in either is sufficient evidence of recent activity without recomputing a date window here.
export const isMemberActiveRecently = (name, statuses = {}, activityLogs = []) => {
  if (statuses?.[name]) return true;
  return activityLogs.some(dayLog => dayLog.entries?.some(entry => entry.user === name));
};

// Names with a live "statuses" entry but no matching "members" registration - usually left
// over from before the team feature existed, or a status re-created by an old app version
// after someone was removed via Members Management.
export const getOrphanedStatusNames = (statuses = {}, members = {}) => {
  return Object.keys(statuses).filter(name => !members[name]);
};

// Remove a single stray "statuses" entry without touching the members registry.
export const deleteStatusEntry = async (name) => {
  if (!name) return;
  await waitForAuth();
  await remove(ref(database, `statuses/${name}`));
};

// Remove statuses older than 7 days. Shared by the automatic midnight refresh and the
// manual "Run cleanup now" button in Members Management. Returns the number removed.
export const cleanupOldStatuses = async () => {
  await waitForAuth();
  const statusesRef = ref(database, 'statuses');
  const snapshot = await get(statusesRef);
  if (!snapshot.exists()) return 0;

  const allStatuses = snapshot.val();
  const sevenDaysAgo = new Date();
  sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
  const cutoffDate = sevenDaysAgo.toISOString().split('T')[0];

  let removedCount = 0;
  for (const [userName, userData] of Object.entries(allStatuses)) {
    if (userData?.date && userData.date < cutoffDate) {
      await remove(ref(database, `statuses/${userName}`));
      removedCount++;
    }
  }
  return removedCount;
};
