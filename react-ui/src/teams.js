// Team / member registry helpers.
// Adds a lightweight, additive "members" node (name -> { team }) to Firebase so we can
// detect duplicate names and group/filter the app by team, without changing how
// "statuses"/"activityLogs" already work. Older app versions simply never read/write
// this node, so nothing breaks while the team rolls out the update gradually.
import { database } from "./firebase";
import { ref, set, remove, onValue, get, runTransaction } from "firebase/database";
import { getCurrentUser, waitForAuth } from "./auth";
import { formatLocalDateKey } from "./utils/dateUtils";
export { isTeamIncluded } from './domainLogic';

const normalize = (value) => (value || '').trim().toLowerCase();

// Subscribe to the members registry. Returns an unsubscribe function.
export const subscribeMembers = (callback) => {
  let unsubscribe = null;
  let cancelled = false;
  waitForAuth().then(() => {
    if (cancelled) return;
    unsubscribe = onValue(ref(database, 'members'), (snapshot) => {
      callback(snapshot.val() || {});
    }, (error) => {
      console.error('Could not subscribe to members:', error);
      callback({});
    });
  }).catch((error) => {
    console.error('Could not authenticate for member subscription:', error);
    callback({});
  });

  return () => {
    cancelled = true;
    if (unsubscribe) unsubscribe();
  };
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
export const renameMember = async (
  oldName,
  newName,
  team,
  ownerUid = null,
  identity = {}
) => {
  if (!newName || !team) return;
  await waitForAuth();
  const resolvedOwnerUid = ownerUid || getCurrentUser()?.uid;
  if (!resolvedOwnerUid) throw new Error('Cannot save member without an authenticated owner.');

  if (oldName && oldName !== newName) {
    const oldRef = ref(database, `members/${oldName}`);
    await remove(oldRef);

    for (const node of ['plannerDefaults', 'plannerDays']) {
      const oldPlannerRef = ref(database, `${node}/${oldName}`);
      const plannerSnapshot = await get(oldPlannerRef);
      if (plannerSnapshot.exists()) {
        await set(ref(database, `${node}/${newName}`), plannerSnapshot.val());
        await remove(oldPlannerRef);
      }
    }
  }

  const newRef = ref(database, `members/${newName}`);
  await set(newRef, {
    team: team.trim(),
    givenName: identity.givenName?.trim() || newName,
    familyName: identity.familyName?.trim() || '',
    displayName: newName,
    identityKey: identity.identityKey || null,
    ownerUid: resolvedOwnerUid,
    updatedAt: new Date().toISOString()
  });
};

export const getOwnedMemberName = (members, ownerUid) => {
  if (!ownerUid) return null;
  return Object.keys(members || {}).find((name) => members[name]?.ownerUid === ownerUid) || null;
};

export const getIdentityProfile = async (identityKey) => {
  if (!identityKey) return null;
  await waitForAuth();
  const snapshot = await get(ref(database, `profilesByIdentity/${identityKey}`));
  return snapshot.exists() ? snapshot.val() : null;
};

export const claimIdentityProfile = async ({
  identityKey,
  givenName,
  familyName,
  team,
  ownerUid = null
}) => {
  if (!identityKey || !givenName || !familyName || !team) {
    throw new Error('Given Name, Family Name, and Team are required.');
  }
  await waitForAuth();
  const profileRef = ref(database, `profilesByIdentity/${identityKey}`);
  const record = {
    identityKey,
    givenName: givenName.trim(),
    familyName: familyName.trim(),
    userName: givenName.trim(),
    team: team.trim(),
    ownerUid: ownerUid || getCurrentUser()?.uid || null,
    updatedAt: new Date().toISOString()
  };

  let profileAlreadyExisted = false;
  const result = await runTransaction(profileRef, (current) => {
    if (current) {
      profileAlreadyExisted = true;
      return;
    }
    return record;
  });
  return {
    committed: result.committed,
    profile: result.snapshot.val(),
    collision: profileAlreadyExisted
  };
};

export const updateIdentityProfile = async (oldIdentityKey, profile) => {
  if (oldIdentityKey && oldIdentityKey !== profile.identityKey) {
    await remove(ref(database, `profilesByIdentity/${oldIdentityKey}`));
  }
  await waitForAuth();
  const normalized = {
    ...profile,
    givenName: profile.givenName.trim(),
    familyName: profile.familyName.trim(),
    userName: profile.givenName.trim(),
    team: profile.team.trim(),
    ownerUid: profile.ownerUid || getCurrentUser()?.uid || null,
    updatedAt: new Date().toISOString()
  };
  await set(ref(database, `profilesByIdentity/${profile.identityKey}`), normalized);
  return { committed: true, profile: normalized, collision: false };
};

// Remove a member's registry entry and their current live status (Teams Management cleanup).
// Historical activity log entries are left untouched and age out naturally within ~7 days.
export const deleteMember = async (name) => {
  if (!name) return;
  await waitForAuth();
  const memberSnapshot = await get(ref(database, `members/${name}`));
  const identityKey = memberSnapshot.val()?.identityKey;
  await remove(ref(database, `members/${name}`));
  if (identityKey) await remove(ref(database, `profilesByIdentity/${identityKey}`));
  await remove(ref(database, `statuses/${name}`));
  await remove(ref(database, `plannerDefaults/${name}`));
  await remove(ref(database, `plannerDays/${name}`));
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
  const cutoffDate = formatLocalDateKey(sevenDaysAgo);

  let removedCount = 0;
  for (const [userName, userData] of Object.entries(allStatuses)) {
    if (userData?.date && userData.date < cutoffDate) {
      await remove(ref(database, `statuses/${userName}`));
      removedCount++;
    }
  }
  return removedCount;
};
