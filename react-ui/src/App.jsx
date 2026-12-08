import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { database, initializeFirebase, isFirebaseInitialized } from "./firebase";
import { ref, set, onValue, remove, get } from "firebase/database";
import "./styles/theme.css";
import "./styles/layout.css";
import "./styles.css";
import "./components/Settings.css";
import UpdateNotification from "./UpdateNotification";
import PostUpdateNotification from "./PostUpdateNotification";
import FirebaseConfig from "./components/FirebaseConfig";
import ErrorBoundary from "./components/ErrorBoundary";
import { 
  checkForUpdates, 
  shouldCheckForUpdates, 
  dismissUpdate, 
  postponeUpdate,
  shouldShowUpdateNotification,
  downloadAndInstallUpdate,
  manualUpdateCheck as performManualUpdateCheck,
  setCurrentVersion
} from "./versionCheck";
import { logStatusChange, getActivityLogs, cleanupOldLogs } from "./activityLogger";
import { shouldSuppressNotificationPopup } from './domainLogic';
import { getCurrentUser, initializeAuth, waitForAuth } from "./auth";
import { cleanupExpiredPlannerDays } from "./planner";
import {
  getProfileIdentityKey,
  isPersonalDetailsFormVisible,
  validatePersonalDetails
} from "./domainLogic";
import {
  subscribeMembers,
  isNameTaken,
  getTeamsList,
  renameMember,
  getIdentityProfile,
  claimIdentityProfile,
  updateIdentityProfile,
  getOwnedMemberName,
  deleteMember,
  deleteStatusEntry,
  cleanupOldStatuses
} from "./teams";

// Components
import WindowControls from "./components/WindowControls";
import StatusGrid from "./components/StatusGrid";
import ActivityLog from "./components/ActivityLog";
import MembersManagement from "./components/MembersManagement";
import PlanningPanel from "./components/PlanningPanel";
import TeamPlanOverview from "./components/TeamPlanOverview";
// import Settings from "./components/Settings";

// Hooks
import { useTheme } from "./hooks/useTheme";
import { useThemeIcon } from "./hooks/useThemeIcon";
import { useWindowState } from "./hooks/useWindowState";
import { useNotificationSound } from "./hooks/useNotificationSound";

// Utils
import { 
  getHumanReadableTimestamp, 
  getTomorrowDate, 
  getNextWorkingDayName,
  getStatusTargetDate,
  getStatusTargetDayName,
  calculateOptimalHeight 
} from "./utils/dateUtils";
import { 
  saveNotificationSettings, 
  loadNotificationSettings, 
  updateNotificationSettingsName,
  loadSetting 
} from "./utils/storageUtils";
import { CACHE_DURATION } from "./utils/constants";

function App() {
  const [name, setName] = useState("");
  const [familyName, setFamilyName] = useState("");
  const [identityKey, setIdentityKey] = useState("");
  const [oldName, setOldName] = useState(null);
  const [oldIdentityKey, setOldIdentityKey] = useState("");
  const [identityCollision, setIdentityCollision] = useState(null);
  const profileEditSnapshotRef = useRef(null);
  const [team, setTeam] = useState("");
  const [members, setMembers] = useState({});
  const [teamSuggestionsOpen, setTeamSuggestionsOpen] = useState(false);
  const [showMembersManagement, setShowMembersManagement] = useState(false);
  const [selectedTeamFilter, setSelectedTeamFilter] = useState(() => {
    return localStorage.getItem('selectedTeamFilter') || 'ALL';
  });
  const [selectedTeamsMulti, setSelectedTeamsMulti] = useState(() => {
    try {
      return JSON.parse(localStorage.getItem('selectedTeamsMulti')) || [];
    } catch {
      return [];
    }
  });
  const [teamMultiPickerOpen, setTeamMultiPickerOpen] = useState(false);
  const [statuses, setStatuses] = useState({});
  const [isNameSaved, setIsNameSaved] = useState(false);
  const [isEditingProfile, setIsEditingProfile] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusColor, setStatusColor] = useState('');
  const statusMessageTimeoutRef = useRef(null);
  const [notifications, setNotifications] = useState([]);
  const [showNotifications, setShowNotifications] = useState(false);
  const [notificationSummary, setNotificationSummary] = useState('');
  const [updateInfo, setUpdateInfo] = useState(null);
  const [showUpdateNotification, setShowUpdateNotification] = useState(false);
  const [postUpdateState, setPostUpdateState] = useState(null);
  const [showPostUpdateNotification, setShowPostUpdateNotification] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(() => {
    return localStorage.getItem('sidebarOpen') === 'true';
  });
  const [plannerOpen, setPlannerOpen] = useState(() => {
    return localStorage.getItem('plannerOpen') === 'true';
  });
  const [plannerEnabled, setPlannerEnabled] = useState(() => {
    return loadSetting('planAheadEnabled', false);
  });
  const [plannerDefaults, setPlannerDefaults] = useState({});
  const [plannerDays, setPlannerDays] = useState({});
  const effectivePlannerDefaults = useMemo(() => {
    if (plannerEnabled) return plannerDefaults;
    return Object.fromEntries(
      Object.entries(plannerDefaults).map(([user, defaults]) => [
        user,
        { ...defaults, enabled: false }
      ])
    );
  }, [plannerEnabled, plannerDefaults]);
  const [userManuallyResized, setUserManuallyResized] = useState(false);

  // Helper function to set status message with automatic timeout (using useRef for stability)
  const setStatusMessageWithTimeout = useCallback((message, color, timeout = 5000) => {
    // Clear any existing timeout
    if (statusMessageTimeoutRef.current) {
      clearTimeout(statusMessageTimeoutRef.current);
      statusMessageTimeoutRef.current = null;
    }
    
    setStatusMessage(message);
    setStatusColor(color);
    
    // Set new timeout to clear the message
    statusMessageTimeoutRef.current = setTimeout(() => {
      setStatusMessage('');
      setStatusColor('');
      statusMessageTimeoutRef.current = null;
    }, timeout);
  }, []);
  const handlePlannerError = useCallback((error) => {
    console.error('Planner error:', error);
    setStatusMessageWithTimeout('An error occurred while updating your plan.', 'red');
  }, [setStatusMessageWithTimeout]);

  // Listen for download progress events from Electron
  useEffect(() => {
    if (window.electronAPI?.onUpdateDownloadProgress) {
      window.electronAPI.onUpdateDownloadProgress((progress) => {
        setUpdateProgress((prev) => ({
          ...prev,
          phase: 'downloading',
          percent: progress.percent,
          message: `Downloaded ${progress.downloaded}MB of ${progress.total}MB`
        }));
      });
    }
    if (window.electronAPI?.onUpdateInstallProgress) {
      window.electronAPI.onUpdateInstallProgress((progress) => {
        setUpdateProgress((prev) => ({
          ...prev,
          phase: progress.phase || 'installing',
          percent: progress.percent,
          message: progress.message
        }));
      });
    }
  }, []);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const saved = localStorage.getItem('sidebarWidth');
    return saved ? parseInt(saved) : 600; // Default to 600px for optimal 7-day table viewing
  });
  const [plannerWidth, setPlannerWidth] = useState(() => {
    const saved = localStorage.getItem('plannerWidth');
    return saved ? parseInt(saved) : 600;
  });
  const [activityLogs, setActivityLogs] = useState([]);
  const [activityLogsCache, setActivityLogsCache] = useState(null);
  const [lastCacheTime, setLastCacheTime] = useState(0);
  const [showSettings, setShowSettings] = useState(false);
  const [manualUpdateCheck, setManualUpdateCheck] = useState({
    isChecking: false,
    lastChecked: null,
    result: null
  });
  const [appVersion, setAppVersion] = useState('1.0.0');
  const [updateProgress, setUpdateProgress] = useState({
    phase: null, // 'downloading', 'installing', 'ready'
    percent: 0,
    message: ''
  });
  
  // Firebase configuration state
  const [showFirebaseConfig, setShowFirebaseConfig] = useState(false);
  const [firebaseConfigured, setFirebaseConfigured] = useState(false);
  const [firebaseError, setFirebaseError] = useState(null);
  const [firebaseLoading, setFirebaseLoading] = useState(true);
  const [currentFirebaseConfig, setCurrentFirebaseConfig] = useState({});
  
  // Use custom hooks
  const { theme, themeSetting, handleThemeChange } = useTheme();
  const iconPath = useThemeIcon(theme, themeSetting);
  const { notificationSound, handleNotificationSoundChange, previewNotificationSound } = useNotificationSound();
  const { 
    isMaximized, 
    launchAtStartup,
    launchInTray,
    defaultLaunchOption,
    handleStartupToggle,
    handleLaunchInTrayToggle,
    handleDefaultLaunchOptionChange
  } = useWindowState();

  useEffect(() => {
    if (!isMaximized || (!sidebarOpen && !plannerOpen)) return;
    const availablePerPanel = Math.max(460, (window.innerWidth - 480) / (sidebarOpen && plannerOpen ? 2 : 1));
    if (sidebarOpen && sidebarWidth > availablePerPanel) {
      const width = Math.floor(availablePerPanel);
      setSidebarWidth(width);
      localStorage.setItem('sidebarWidth', String(width));
    }
    if (plannerOpen && plannerWidth > availablePerPanel) {
      const width = Math.floor(availablePerPanel);
      setPlannerWidth(width);
      localStorage.setItem('plannerWidth', String(width));
    }
  }, [isMaximized, sidebarOpen, plannerOpen, sidebarWidth, plannerWidth]);

  // Track manual window resizing and reset when maximized state changes
  useEffect(() => {
    // Reset manual resize flag when toggling maximize/windowed mode
    setUserManuallyResized(false);
  }, [isMaximized]);

  // Detect manual window resizing
  useEffect(() => {
    if (!window.electronAPI?.onWindowResize) return;

    const handleResize = () => {
      // Only mark as manually resized if not maximized
      if (!isMaximized) {
        setUserManuallyResized(true);
      }
    };

    window.electronAPI.onWindowResize(handleResize);
    return () => window.electronAPI?.removeWindowResizeListeners();
  }, [isMaximized]);

  // Simple refresh trigger for midnight updates
  const [, setMidnightRefreshTrigger] = useState(0);
  
  // Calculate dates for StatusGrid display (legacy, kept for StatusGrid component)
  const tomorrow = getTomorrowDate();
  const nextWorkDay = getNextWorkingDayName();
  
  // Reset layout function to reset both horizontal and vertical dividers
  const resetLayout = useCallback(() => {
    // Reset sidebar width to default
    setSidebarWidth(600);
    localStorage.setItem('sidebarWidth', '600');
    
    // Reset ActivityLog horizontal divider to default
    localStorage.setItem('activityLogSplitPosition', '50');
    
    // Force re-render of ActivityLog by updating a dummy state
    // This ensures the ActivityLog component picks up the reset split position
    window.dispatchEvent(new CustomEvent('resetActivityLogLayout'));
  }, []);

  const resetPlannerLayout = useCallback(() => {
    setPlannerWidth(600);
    localStorage.setItem('plannerWidth', '600');
    window.electronAPI?.resetPlannerWidth();
  }, []);
  
  // Load activity logs when needed with caching
  const loadActivityLogs = useCallback(async () => {
    const now = Date.now();
    
    // Use cache if it's fresh
    if (activityLogsCache && (now - lastCacheTime) < CACHE_DURATION) {
      setActivityLogs(activityLogsCache);
      return;
    }
    
    const logs = await getActivityLogs();
    setActivityLogs(logs);
    setActivityLogsCache(logs);
    setLastCacheTime(now);
  }, [activityLogsCache, lastCacheTime]);

  // Initialize app version
  useEffect(() => {
    const getVersion = async () => {
      try {
        if (window.electronAPI?.getAppVersion) {
          const version = await window.electronAPI.getAppVersion();
          setAppVersion(version || '1.0.0');
        }
      } catch (error) {
        console.error('Error getting app version:', error);
        setAppVersion('1.0.0');
      }
    };
    getVersion();
  }, []);

  // Restore "Launch in tray" setting after app update (runs once on startup)
  useEffect(() => {
    const restoreLaunchInTrayAfterUpdate = () => {
      const shouldRestore = localStorage.getItem('restoreLaunchInTray');
      if (shouldRestore === 'true') {
        console.log('[App] Restoring "Launch in tray" setting after update');
        // Clear the flag first
        localStorage.removeItem('restoreLaunchInTray');
        // Restore the setting with a small delay to ensure the app is fully initialized
        setTimeout(() => {
          handleLaunchInTrayToggle({ target: { checked: true } });
        }, 1000);
      }
    };
    restoreLaunchInTrayAfterUpdate();
  }, [handleLaunchInTrayToggle]);

  // Update body class based on maximized state
  useEffect(() => {
    if (isMaximized) {
      document.body.classList.add('maximized');
      document.body.style.borderRadius = '0px';
      document.body.style.backgroundColor = 'transparent';
      document.documentElement.style.borderRadius = '0px'; // Also apply to html
      document.documentElement.style.backgroundColor = 'transparent';
    } else {
      document.body.classList.remove('maximized');
      
      // Force correct border radius and transparent background after unmaximize
      const applyWindowStyles = () => {
        document.body.style.borderRadius = '16px';
        document.body.style.backgroundColor = 'transparent';
        document.documentElement.style.borderRadius = '16px'; // Also apply to html
        document.documentElement.style.backgroundColor = 'transparent';
        
        // Ensure container also has the correct styling
        const container = document.querySelector('.container');
        if (container) {
          container.style.borderRadius = '16px';
          container.style.backgroundColor = 'var(--container-bg)';
        }
        
        // Force electron window to refresh background
        if (window.electronAPI?.refreshWindowBackground) {
          window.electronAPI.refreshWindowBackground();
        }
      };
      
      // Apply immediately and also after delays to ensure it sticks
      applyWindowStyles();
      setTimeout(applyWindowStyles, 50);
      setTimeout(applyWindowStyles, 150);
      setTimeout(applyWindowStyles, 300); // Extra insurance
    }
  }, [isMaximized]);

  // Initialize Firebase configuration
  useEffect(() => {
    const initFirebase = async () => {
      try {
        setFirebaseLoading(true);
        
        // Check if Firebase is already initialized (from env variables)
        if (isFirebaseInitialized()) {
          setFirebaseConfigured(true);
          setFirebaseLoading(false);
          console.log('Firebase already initialized');
          return;
        }

        // Try to initialize from stored config
        await initializeFirebase();
        setFirebaseConfigured(true);
        setFirebaseLoading(false);
        console.log('Firebase initialized from stored config');
      } catch (error) {
        console.error('Firebase initialization failed:', error);
        if (error.message === 'FIREBASE_CONFIG_MISSING') {
          setFirebaseError('Firebase configuration required');
          setShowFirebaseConfig(true);
        } else {
          setFirebaseError(error.message);
        }
        setFirebaseConfigured(false);
        setFirebaseLoading(false);
      }
    };

    initFirebase();
  }, []);

  // Load activity logs when sidebar opens or app starts
  useEffect(() => {
    if (sidebarOpen) {
      // Always load fresh data when sidebar opens to avoid empty state
      const loadFreshLogs = async () => {
        try {
          const logs = await getActivityLogs();
          setActivityLogs(logs);
          setActivityLogsCache(logs);
          setLastCacheTime(Date.now());
        } catch (error) {
          console.error('Error loading activity logs:', error);
        }
      };
      loadFreshLogs();
    }
  }, [sidebarOpen]);
  
  // Preload activity logs on app start for faster access
  useEffect(() => {
    const preloadLogs = async () => {
      try {
        await loadActivityLogs();
      } catch (error) {
        console.error('Error preloading activity logs:', error);
      }
    };
    preloadLogs();
  }, [loadActivityLogs]);

  // Refresh logs when switching between maximized/windowed modes
  useEffect(() => {
    if (sidebarOpen) {
      // Small delay to ensure window state has settled
      const refreshTimer = setTimeout(() => {
        loadActivityLogs();
      }, 100);
      
      return () => clearTimeout(refreshTimer);
    }
  }, [isMaximized, sidebarOpen, loadActivityLogs]);

  // Check if this is the sidebar window
  const isSidebarWindow = window.location.hash === '#sidebar';
  const isPlannerWindow = window.location.hash === '#planner';
  const isTeamPlannerWindow = window.location.hash === '#team-planner';
  const effectiveStatuses = useMemo(() => {
    const targetDate = getStatusTargetDate();
    const merged = { ...statuses };

    Object.entries(plannerDays).forEach(([user, plans]) => {
      const exactPlan = plans?.[targetDate];
      const alreadyConfirmed = merged[user]?.date === targetDate;
      if (
        plannerEnabled
        && !alreadyConfirmed
        && exactPlan?.source === 'explicit'
        && exactPlan.status
        && exactPlan.status !== 'empty'
      ) {
        merged[user] = {
          date: targetDate,
          status: exactPlan.status,
          updatedAt: exactPlan.updatedAt
        };
      }
    });

    return merged;
  }, [statuses, plannerDays, plannerEnabled]);
  
  // Use ref to always get current name value in popup handler
  const nameRef = useRef(name);
  
  useEffect(() => {
    nameRef.current = name;
  }, [name]);

  // Calculate optimal window height based on content
  const calculateOptimalHeightCallback = useCallback(() => {
    return calculateOptimalHeight(effectiveStatuses, tomorrow);
  }, [effectiveStatuses, tomorrow]);

  useEffect(() => {
    // Only auto-resize if user hasn't manually resized and window is not maximized
    if (
      !isSidebarWindow
      && !isPlannerWindow
      && !isTeamPlannerWindow
      && window.electronAPI?.resizeWindow
      && !isMaximized
      && !userManuallyResized
    ) {
      const optimalHeight = calculateOptimalHeightCallback();
      console.log('Auto-resizing window to:', 940, optimalHeight);
      window.electronAPI.resizeWindow(940, optimalHeight);
    }
  }, [
    statuses,
    isMaximized,
    calculateOptimalHeightCallback,
    userManuallyResized,
    isSidebarWindow,
    isPlannerWindow,
    isTeamPlannerWindow
  ]);

  useEffect(() => {
    let cancelled = false;
    const restoreProfile = async () => {
      let savedName = loadSetting("username");
      let savedFamilyName = loadSetting("familyName", "");
      let savedIdentityKey = loadSetting("identityKey", "");
      let savedTeam = loadSetting("userteam");
      if ((!savedName || !savedFamilyName || !savedTeam) && window.electronAPI?.getProfile) {
        const profile = await window.electronAPI.getProfile();
        savedName = savedName || profile?.name || '';
        savedFamilyName = savedFamilyName || profile?.familyName || '';
        savedIdentityKey = savedIdentityKey || profile?.identityKey || '';
        savedTeam = savedTeam || profile?.team || '';
      }
      if (cancelled) return;
      if (savedName) {
        setName(savedName);
        setFamilyName(savedFamilyName);
        setIdentityKey(savedIdentityKey);
        setOldName(savedName);
        setOldIdentityKey(savedIdentityKey);
        setTeam(savedTeam || "");
        setIsNameSaved(Boolean(savedFamilyName));
        setNotifications(loadNotificationSettings(savedName));
      }

      if (!localStorage.getItem('selectedTeamFilter') && savedTeam) {
        setSelectedTeamFilter(savedTeam);
        localStorage.setItem('selectedTeamFilter', savedTeam);
      }
    };
    restoreProfile();
    return () => {
      cancelled = true;
    };
  }, []);

  // Nudge existing users (saved before the team feature existed) to add a team once
  useEffect(() => {
    if (isNameSaved && !team) {
      const nudgeTimer = setTimeout(() => {
        setStatusMessageWithTimeout('You need to select or create a team tag. Click "Edit Personal Details" to add yours.', 'red', 6000);
      }, 1500);
      return () => clearTimeout(nudgeTimer);
    }
  }, [isNameSaved, team, setStatusMessageWithTimeout]);

  // Initialize anonymous authentication on app startup
  useEffect(() => {
    if (!firebaseConfigured) return;
    const authenticateUser = async () => {
      try {
        await initializeAuth();
        console.log('Authentication initialized successfully');
      } catch (error) {
        console.error('Authentication failed:', error);
        // App will still work, but database operations might fail
      }
    };

    authenticateUser();
  }, [firebaseConfigured]);

  useEffect(() => {
    if (!firebaseConfigured || !database || !name) return;
    let cancelled = false;
    const upgradeOwnedProfile = async () => {
      try {
        await waitForAuth();
        const member = members[name];
        const ownerUid = getCurrentUser()?.uid;
        if (!cancelled && ownerUid && member && isNameSaved) {
          const expectedTeam = member.team || team;
          const memberNeedsRepair = (
            member.ownerUid !== ownerUid
            || member.givenName !== name
            || member.familyName !== familyName
            || member.identityKey !== identityKey
            || member.displayName !== name
          );
          if (memberNeedsRepair) {
            await renameMember(
              name,
              name,
              expectedTeam,
              ownerUid,
              { givenName: name, familyName, identityKey }
            );
          }

          if (familyName && identityKey) {
            const profile = await getIdentityProfile(identityKey);
            const profileNeedsRepair = (
              profile?.ownerUid !== ownerUid
              || profile?.givenName !== name
              || profile?.familyName !== familyName
              || profile?.userName !== name
              || profile?.team !== expectedTeam
            );
            if (profileNeedsRepair) {
              await updateIdentityProfile(identityKey, {
                identityKey,
                givenName: name,
                familyName,
                team: expectedTeam,
                ownerUid
              });
            }
          }
        }
      } catch (error) {
        console.error('Could not upgrade profile ownership:', error);
      }
    };
    upgradeOwnedProfile();
    return () => {
      cancelled = true;
    };
  }, [firebaseConfigured, name, familyName, identityKey, team, members, isNameSaved]);

  useEffect(() => {
    if (
      !firebaseConfigured
      || isNameSaved
      || isEditingProfile
      || Object.keys(members).length === 0
    ) return;
    let cancelled = false;
    const recoverOwnedProfile = async () => {
      await waitForAuth();
      const ownerUid = getCurrentUser()?.uid;
      const ownedName = getOwnedMemberName(members, ownerUid);
      if (cancelled || !ownedName) return;

      const ownedTeam = members[ownedName]?.team || '';
      const ownedMember = members[ownedName] || {};
      setName(ownedName);
      setFamilyName(ownedMember.familyName || '');
      setIdentityKey(ownedMember.identityKey || '');
      setOldName(ownedName);
      setOldIdentityKey(ownedMember.identityKey || '');
      setTeam(ownedTeam);
      setIsNameSaved(Boolean(ownedMember.familyName));
      localStorage.setItem('username', ownedName);
      localStorage.setItem('familyName', ownedMember.familyName || '');
      localStorage.setItem('identityKey', ownedMember.identityKey || '');
      localStorage.setItem('userteam', ownedTeam);
      setNotifications(loadNotificationSettings(ownedName));
      await window.electronAPI?.saveProfile({
        name: ownedName,
        familyName: ownedMember.familyName || '',
        identityKey: ownedMember.identityKey || '',
        team: ownedTeam
      });
    };
    recoverOwnedProfile().catch((error) => {
      console.error('Could not recover owned profile:', error);
    });
    return () => {
      cancelled = true;
    };
  }, [firebaseConfigured, members, isNameSaved, isEditingProfile]);

  useEffect(() => {
    // Only set up Firebase listener if Firebase is configured
    if (!firebaseConfigured || !database) {
      return;
    }

    let unsubscribe = null;
    let cancelled = false;
    waitForAuth().then(() => {
      if (cancelled) return;
      const statusesRef = ref(database, "statuses");
      unsubscribe = onValue(statusesRef, (snapshot) => {
        setStatuses(snapshot.val() || {});
      }, (error) => {
        console.error('Could not subscribe to statuses:', error);
      });
    }).catch((error) => {
      console.error('Could not authenticate for status subscription:', error);
    });

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [firebaseConfigured]);

  useEffect(() => {
    if (!firebaseConfigured || !database) return undefined;
    let unsubscribe = null;
    let cancelled = false;
    waitForAuth().then(() => {
      if (cancelled) return;
      unsubscribe = onValue(ref(database, 'activityLogs'), async () => {
        if (!isSidebarWindow && !sidebarOpen) return;
        try {
          const logs = await getActivityLogs();
          setActivityLogs(logs);
          setActivityLogsCache(logs);
          setLastCacheTime(Date.now());
        } catch (error) {
          console.error('Error refreshing activity logs:', error);
        }
      }, (error) => {
        console.error('Could not subscribe to activity logs:', error);
      });
    }).catch((error) => {
      console.error('Could not authenticate for activity subscription:', error);
    });

    return () => {
      cancelled = true;
      if (unsubscribe) unsubscribe();
    };
  }, [firebaseConfigured, isSidebarWindow, sidebarOpen]);

  useEffect(() => {
    if (!firebaseConfigured || !database) {
      return;
    }

    let unsubscribeDefaults = null;
    let unsubscribeDays = null;
    let cancelled = false;
    waitForAuth().then(() => {
      if (cancelled) return;
      unsubscribeDefaults = onValue(ref(database, 'plannerDefaults'), (snapshot) => {
        setPlannerDefaults(snapshot.val() || {});
      }, (error) => {
        console.error('Could not subscribe to planner defaults:', error);
      });
      unsubscribeDays = onValue(ref(database, 'plannerDays'), (snapshot) => {
        setPlannerDays(snapshot.val() || {});
      }, (error) => {
        console.error('Could not subscribe to planner days:', error);
      });
    }).catch((error) => {
      console.error('Could not authenticate for planner subscriptions:', error);
    });

    return () => {
      cancelled = true;
      if (unsubscribeDefaults) unsubscribeDefaults();
      if (unsubscribeDays) unsubscribeDays();
    };
  }, [firebaseConfigured]);

  useEffect(() => {
    if (
      isSidebarWindow
      || isPlannerWindow
      || isTeamPlannerWindow
      || !firebaseConfigured
      || !database
      || !name
    ) {
      return;
    }

    const targetDate = getStatusTargetDate();
    if (!plannerEnabled) return;
    const exactPlan = plannerDays[name]?.[targetDate];
    if (
      !exactPlan
      || exactPlan.source !== 'explicit'
      || !exactPlan.status
      || exactPlan.status === 'empty'
    ) {
      return;
    }

    let cancelled = false;
    const promoteExplicitPlan = async () => {
      try {
        await waitForAuth();
        const userRef = ref(database, `statuses/${name}`);
        const current = await get(userRef);
        const currentData = current.val();
        if (cancelled || currentData?.date === targetDate) return;

        await set(userRef, {
          date: targetDate,
          status: exactPlan.status,
          updatedAt: getHumanReadableTimestamp(),
          source: 'planner'
        });
        await logStatusChange(name, exactPlan.status, targetDate);
        setActivityLogsCache(null);
      } catch (error) {
        console.error('Error promoting tomorrow planner status:', error);
      }
    };

    promoteExplicitPlan();
    return () => {
      cancelled = true;
    };
  }, [
    firebaseConfigured,
    name,
    plannerDays,
    plannerEnabled,
    isSidebarWindow,
    isPlannerWindow,
    isTeamPlannerWindow
  ]);

  // Listen for the team/member registry (used for duplicate-name checks and team filtering)
  useEffect(() => {
    if (!firebaseConfigured || !database) {
      return;
    }

    const unsubscribe = subscribeMembers((data) => setMembers(data));
    return () => unsubscribe();
  }, [firebaseConfigured]);

  // If a teammate removes this user via Members Management, send them back to first-time setup.
  // hadMembershipRef only flips true once we've actually seen a registry entry for this name,
  // so legacy users who never set a team yet are never mistaken for a "removed" member.
  const hadMembershipRef = useRef(false);
  useEffect(() => {
    if (isNameSaved && name && members[name]) {
      hadMembershipRef.current = true;
      return;
    }
    if (isNameSaved && name && hadMembershipRef.current && !members[name]) {
      hadMembershipRef.current = false;
      localStorage.removeItem('username');
      localStorage.removeItem('userteam');
      window.electronAPI?.clearProfile();
      setIsNameSaved(false);
      setIsEditingProfile(false);
      profileEditSnapshotRef.current = null;
      setName('');
      setTeam('');
      setOldName(null);
      setStatusMessageWithTimeout('Your profile was removed by a teammate. Please set up your name and team again.', 'red', 8000);
    }
  }, [members, isNameSaved, name, setStatusMessageWithTimeout]);

  const teamsList = useMemo(() => getTeamsList(members), [members]);

  const trimmedNameInput = name.trim();
  const isDuplicateName = !isNameSaved && !!trimmedNameInput && isNameTaken(trimmedNameInput, oldName, members, statuses);

  const teamSuggestions = useMemo(() => {
    const query = team.trim().toLowerCase();
    if (!query) return teamsList;
    return teamsList.filter((t) => t.toLowerCase().includes(query));
  }, [team, teamsList]);

  const handleSelectedTeamFilterChange = (e) => {
    const value = e.target.value;
    setSelectedTeamFilter(value);
    localStorage.setItem('selectedTeamFilter', value);
    // Open the picker right away so an empty "Multiple Teams" selection isn't a silent dead end
    setTeamMultiPickerOpen(value === 'MULTIPLE');
  };

  const toggleMultiTeamSelection = (teamName) => {
    setSelectedTeamsMulti((prev) => {
      const next = prev.includes(teamName)
        ? prev.filter((t) => t !== teamName)
        : [...prev, teamName];
      localStorage.setItem('selectedTeamsMulti', JSON.stringify(next));
      return next;
    });
  };

  useEffect(() => {
    const handleStorage = (event) => {
      if (event.key === 'planAheadEnabled') {
        setPlannerEnabled(event.newValue === 'true');
      }
      if (event.key === 'selectedTeamFilter') {
        setSelectedTeamFilter(event.newValue || 'ALL');
      }
      if (event.key === 'selectedTeamsMulti') {
        try {
          setSelectedTeamsMulti(event.newValue ? JSON.parse(event.newValue) : []);
        } catch {
          setSelectedTeamsMulti([]);
        }
      }
      if (event.key === 'sidebarOpen') {
        setSidebarOpen(event.newValue === 'true');
      }
      if (event.key === 'plannerOpen') {
        setPlannerOpen(event.newValue === 'true');
      }
      if (event.key === 'sidebarWidth' && event.newValue) {
        setSidebarWidth(parseInt(event.newValue));
      }
      if (event.key === 'plannerWidth' && event.newValue) {
        setPlannerWidth(parseInt(event.newValue));
      }
    };

    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  // Auto-refresh at midnight to handle day transitions
  useEffect(() => {
    const setupMidnightRefresh = () => {
      const now = new Date();
      const tomorrow = new Date(now);
      tomorrow.setDate(tomorrow.getDate() + 1);
      tomorrow.setHours(0, 0, 5, 0); // 5 seconds after midnight to ensure day has changed
      
      const msUntilMidnight = tomorrow.getTime() - now.getTime();
      
      console.log(`Setting up midnight refresh in ${Math.round(msUntilMidnight / 1000 / 60)} minutes`);
      
      const midnightTimer = setTimeout(async () => {
        console.log('Midnight refresh triggered - refreshing status data and cleaning up old data');
        
        // Clean up old Firebase data (older than 7 days)
        if (database) {
          try {
            const removedCount = await cleanupOldStatuses();
            const removedPlans = await cleanupExpiredPlannerDays();
            console.log(`Firebase cleanup complete: removed ${removedCount} old status entries and ${removedPlans} expired plans`);
          } catch (error) {
            console.error('Error during Firebase cleanup:', error);
          }
          
          // Force a data refresh after cleanup
          const statusesRef = ref(database, "statuses");
          onValue(statusesRef, (snapshot) => {
            const data = snapshot.val() || {};
            setStatuses(data);
          }, { onlyOnce: true });
        }
        
        // Trigger component refresh to recalculate dates for new day
        setMidnightRefreshTrigger(prev => prev + 1);
        
        // Set up the next midnight refresh
        setupMidnightRefresh();
      }, msUntilMidnight);
      
      return () => clearTimeout(midnightTimer);
    };
    
    // Only set up midnight refresh if Firebase is configured
    if (
      firebaseConfigured
      && !isSidebarWindow
      && !isPlannerWindow
      && !isTeamPlannerWindow
    ) {
      return setupMidnightRefresh();
    }
  }, [firebaseConfigured, isSidebarWindow, isPlannerWindow, isTeamPlannerWindow]);

  useEffect(() => {
    if (name) {
      const loaded = loadNotificationSettings(name);
      setNotifications(loaded);
    }
  }, [name]);

  useEffect(() => {
    if (name) {
      saveNotificationSettings(name, notifications);

      if (notifications.length > 0) {
        const descrieri = notifications.map((n) => {
          const zile = n.days.join(', ');
          return `🕘 ${n.time} on days: ${zile}`;
        }).join("\n");
        setNotificationSummary(`${name}, you have notifications set for:\n${descrieri}`);
      } else {
        setNotificationSummary('');
      }
    }
  }, [notifications, name]);

  useEffect(() => {
    if (isSidebarWindow || isPlannerWindow || isTeamPlannerWindow) {
      return;
    }

    let timeoutId;
    let intervalId;

    const checkNotifications = () => {
      const now = new Date();
      const currentDay = ["D", "L", "Ma", "Mi", "J", "V", "S"][now.getDay()];
      const currentTime = now.toTimeString().slice(0, 5);

      notifications.forEach((n) => {
        if (n.time === currentTime && n.days.includes(currentDay)) {
          const targetDate = getStatusTargetDate();
          const exactPlan = plannerDays[name]?.[targetDate];
          const planIsPromoted = statuses[name]?.date === targetDate;
          if (shouldSuppressNotificationPopup({
            plannerEnabled,
            targetDate,
            exactPlan,
            currentStatus: planIsPromoted ? statuses[name] : null
          })) {
            return;
          }

          if (window?.electronAPI?.sendNotificationPopup) {
            window.electronAPI.sendNotificationPopup();
          }
        }
      });
    };

    const scheduleNextCheck = () => {
      const now = new Date();
      // Calculate milliseconds until the next minute (when seconds = 0)
      const msUntilNextMinute = (60 - now.getSeconds()) * 1000 - now.getMilliseconds();
      
      // Schedule the first check at the exact start of the next minute
      timeoutId = setTimeout(() => {
        checkNotifications();
        // After the first precise check, set up regular interval checks every minute
        intervalId = setInterval(checkNotifications, 60000);
      }, msUntilNextMinute);
    };

    // Start the precise scheduling
    scheduleNextCheck();

    return () => {
      if (timeoutId) clearTimeout(timeoutId);
      if (intervalId) clearInterval(intervalId);
    };
  }, [
    notifications,
    name,
    plannerDays,
    statuses,
    plannerEnabled,
    isSidebarWindow,
    isPlannerWindow,
    isTeamPlannerWindow
  ]);

  useEffect(() => {
    if (!window.electronAPI?.onPopupStatus) return;

    const handlePopup = async (status) => {
      const currentName = nameRef.current; // Get current name from ref
      
      // Calculate target date fresh on each popup action to avoid stale data
      const freshStatusTargetDate = getStatusTargetDate();
      const freshStatusTargetDayName = getStatusTargetDayName();
      
      if (!currentName || !currentName.trim()) {
        return; // Ensure name exists and is not empty
      }
      
      // Check if Firebase is configured
      if (!firebaseConfigured || !database) {
        console.error('Firebase not configured, cannot save status');
        return;
      }
      
      // Convert boolean values to string for backward compatibility
      let normalizedStatus = status;
      if (typeof status === 'boolean') {
        normalizedStatus = status ? 'yes' : 'no';
      }
      
      console.log(`[Popup] Setting status for ${currentName}: ${normalizedStatus} on ${freshStatusTargetDate}`);
      
      // Use the current name for saving status
      const userRef = ref(database, `statuses/${currentName}`);
      
      try {
        await set(userRef, {
          date: freshStatusTargetDate,
          status: normalizedStatus,
          updatedAt: getHumanReadableTimestamp()
        });

        // Update UI with status message (same as main app)
        const dayText = freshStatusTargetDayName.toLowerCase() === 'monday' ? 'Monday' : 'Tomorrow';
        
        let message = '';
        let color = '';
        
        switch (normalizedStatus) {
          case 'yes':
            message = `${currentName}, you confirmed that you're working from the office ${dayText}.`;
            color = 'green';
            break;
          case 'no':
            message = `${currentName}, you confirmed that you're working from the home office ${dayText}.`;
            color = 'red';
            break;
          case 'undecided':
            message = `${currentName}, you marked that you're not sure yet where you'll work ${dayText}.`;
            color = 'orange';
            break;
          default:
            message = "Status saved.";
            color = 'gray';
        }
        
        setStatusMessageWithTimeout(message, color);

        // Log this change to activity log
        await logStatusChange(currentName, normalizedStatus, freshStatusTargetDate);
        
        // Clear cache and refresh activity logs if sidebar is open
        setActivityLogsCache(null);
        if (sidebarOpen) {
          await loadActivityLogs();
        }
        
        // Notify satellite window to refresh if it exists
        if (window.electronAPI?.refreshSidebarActivityLogs) {
          window.electronAPI.refreshSidebarActivityLogs();
        }
        
      } catch (error) {
        console.error("Error saving from popup:", error);
        setStatusMessageWithTimeout("An error occurred while saving status from notification.", 'red');
      }
    };

    console.log('Registering popup handler');
    window.electronAPI.onPopupStatus(handlePopup);
    
    return () => {
      if (window.electronAPI?.removeAllPopupStatusListeners) {
        window.electronAPI.removeAllPopupStatusListeners();
      }
    };
  }, [
    firebaseConfigured,
    loadActivityLogs,
    setStatusMessageWithTimeout,
    sidebarOpen
  ]);

  useEffect(() => {
    if (isSidebarWindow || isPlannerWindow || isTeamPlannerWindow) return;
    window.electronAPI?.syncPanelState({ sidebar: sidebarOpen, planner: plannerOpen });
  }, [sidebarOpen, plannerOpen, isSidebarWindow, isPlannerWindow, isTeamPlannerWindow]);

  useEffect(() => {
    if (isSidebarWindow || isPlannerWindow || isTeamPlannerWindow) return;
    if (!isMaximized) {
      const timer = setTimeout(() => {
        window.electronAPI?.syncPanelState({ sidebar: sidebarOpen, planner: plannerOpen });
      }, 260);
      return () => clearTimeout(timer);
    }
  }, [isMaximized, sidebarOpen, plannerOpen, isSidebarWindow, isPlannerWindow, isTeamPlannerWindow]);

  useEffect(() => {
    if (!window.electronAPI?.onRefreshActivityLogs) {
      return;
    }

    window.electronAPI.onRefreshActivityLogs(() => {
      setActivityLogsCache(null);
      loadActivityLogs();
    });
  }, [loadActivityLogs]);

  // Listen for sidebar window being closed externally
  useEffect(() => {
    if (!window.electronAPI?.onSidebarWindowClosed) return;

    const handleSidebarClosed = () => {
      setSidebarOpen(false);
      localStorage.setItem('sidebarOpen', 'false');
    };

    window.electronAPI.onSidebarWindowClosed(handleSidebarClosed);
  }, []);

  useEffect(() => {
    if (!window.electronAPI?.onPlannerWindowClosed) return;

    const handlePlannerClosed = () => {
      setPlannerOpen(false);
      localStorage.setItem('plannerOpen', 'false');
    };

    window.electronAPI.onPlannerWindowClosed(handlePlannerClosed);
  }, []);

  // Version checking effect
  useEffect(() => {
    if (isSidebarWindow || isPlannerWindow || isTeamPlannerWindow) {
      return;
    }

    const checkVersion = async () => {
      if (shouldCheckForUpdates()) {
        const result = await checkForUpdates();
        if (result.hasUpdate && shouldShowUpdateNotification(result)) {
          setUpdateInfo(result);
          setShowUpdateNotification(true);
        }
      }
    };

    const checkPostUpdateState = async () => {
      if (window.electronAPI?.checkUpdateState) {
        try {
          const updateState = await window.electronAPI.checkUpdateState();
          if (updateState) {
            console.log('Post-update state detected:', updateState);
            // Clear any existing update progress/notifications
            setUpdateProgress({ phase: null, percent: 0, message: '' });
            setShowUpdateNotification(false);
            
            // Refresh current version display after update
            if (window.electronAPI?.getAppVersion) {
              try {
                const newVersion = await window.electronAPI.getAppVersion();
                setCurrentVersion(newVersion);
              } catch (error) {
                console.error('Error refreshing version after update:', error);
              }
            }
            
            // Show post-update notification with the actual new version
            setPostUpdateState({
              success: updateState.success === true,
              version: updateState.version,
              timestamp: updateState.timestamp
            });
            setShowPostUpdateNotification(true);
          }
        } catch (error) {
          console.error('Error checking post-update state:', error);
        }
      }
    };

    // Check for post-update state first
    checkPostUpdateState();
    
    // Then check for updates when app starts
    checkVersion();
    
    // Check for updates every 2 hours while app is running
    const interval = setInterval(checkVersion, 2 * 60 * 60 * 1000);
    
    return () => clearInterval(interval);
  }, [isSidebarWindow, isPlannerWindow, isTeamPlannerWindow]);

  const saveStatus = async (status) => {
    if (!name) {
      alert("Please enter your name before confirming status.");
      return;
    }

    try {
      // Ensure user is authenticated before database operations
      await waitForAuth();
      
      // Calculate target date fresh on each button click to avoid stale data
      const freshStatusTargetDate = getStatusTargetDate();
      const freshStatusTargetDayName = getStatusTargetDayName();
      
      const userRef = ref(database, `statuses/${name}`);
      
      // Get current status for logging purposes (but don't prevent recording)
      const currentSnapshot = await get(userRef);
      const currentData = currentSnapshot.val();
      
      console.log(`[App] Setting status for ${name}: ${status} on ${freshStatusTargetDate}`);
      console.log(`[App] Previous status:`, currentData);
      
      await set(userRef, {
        date: freshStatusTargetDate,
        status,
        updatedAt: getHumanReadableTimestamp()
      });

      const dayText = freshStatusTargetDayName.toLowerCase() === 'monday' ? 'Monday' : 'Tomorrow';
      
      let message = '';
      let color = '';
      
      switch (status) {
        case 'yes':
          message = `${name}, you confirmed that you're working from the office ${dayText}.`;
          color = 'green';
          break;
        case 'no':
          message = `${name}, you confirmed that you're working from the home office ${dayText}.`;
          color = 'red';
          break;
        case 'undecided':
          message = `${name}, you marked that you're not sure yet where you'll work ${dayText}.`;
          color = 'orange';
          break;
        default:
          message = "Status saved.";
          color = 'gray';
      }
      
      setStatusMessageWithTimeout(message, color);
      
      // Log this change to activity log
      console.log(`Logging status change: ${name} -> ${status} for ${freshStatusTargetDate}`);
      await logStatusChange(name, status, freshStatusTargetDate);
      
      // Clear cache and refresh activity logs if sidebar is open
      setActivityLogsCache(null);
      if (sidebarOpen) {
        await loadActivityLogs();
      }
      
      // Notify satellite window to refresh if it exists
      if (window.electronAPI?.refreshSidebarActivityLogs) {
        window.electronAPI.refreshSidebarActivityLogs();
      }
      
    } catch (error) {
      console.error("Error saving:", error);
      setStatusMessageWithTimeout("An error occurred while saving status.", 'red');
    }
  };

  const handleSaveName = async (recoverIdentity = false) => {
    const trimmedName = name.trim();
    const trimmedFamilyName = familyName.trim();
    const trimmedTeam = team.trim();
    const nextIdentityKey = getProfileIdentityKey(trimmedName, trimmedFamilyName);

    const validationError = validatePersonalDetails({
      givenName: trimmedName,
      familyName: trimmedFamilyName,
      team: trimmedTeam
    });
    if (validationError) {
      setStatusMessageWithTimeout(validationError, 'red');
      return;
    }

    let existingIdentity = await getIdentityProfile(nextIdentityKey);
    if (existingIdentity && !recoverIdentity && existingIdentity.identityKey !== oldIdentityKey) {
      setIdentityCollision(existingIdentity);
      return;
    }

    if (existingIdentity && recoverIdentity) {
      if (existingIdentity.userName !== trimmedName && isNameTaken(existingIdentity.userName, oldName, members, statuses)) {
        setStatusMessageWithTimeout(
          `The profile for "${trimmedName} ${trimmedFamilyName}" is already registered. Use its original details or choose different Given/Family Names.`,
          'red'
        );
        return;
      }
      const restoredName = existingIdentity.userName || trimmedName;
      const restoredTeam = members[restoredName]?.team || existingIdentity.team || trimmedTeam;
      await renameMember(
        restoredName,
        restoredName,
        restoredTeam,
        getCurrentUser()?.uid,
        {
          givenName: restoredName,
          familyName: existingIdentity.familyName || trimmedFamilyName,
          identityKey: existingIdentity.identityKey || nextIdentityKey
        }
      );
      localStorage.setItem("username", restoredName);
      localStorage.setItem("familyName", existingIdentity.familyName || trimmedFamilyName);
      localStorage.setItem("identityKey", existingIdentity.identityKey || nextIdentityKey);
      localStorage.setItem("userteam", restoredTeam);
      await window.electronAPI?.saveProfile({
        name: restoredName,
        familyName: existingIdentity.familyName || trimmedFamilyName,
        identityKey: existingIdentity.identityKey || nextIdentityKey,
        team: restoredTeam
      });
      setName(restoredName);
      setFamilyName(existingIdentity.familyName || trimmedFamilyName);
      setIdentityKey(existingIdentity.identityKey || nextIdentityKey);
      setOldName(restoredName);
      setOldIdentityKey(existingIdentity.identityKey || nextIdentityKey);
      setTeam(restoredTeam);
      await updateIdentityProfile(
        existingIdentity.identityKey || nextIdentityKey,
        {
          identityKey: existingIdentity.identityKey || nextIdentityKey,
          givenName: restoredName,
          familyName: existingIdentity.familyName || trimmedFamilyName,
          team: restoredTeam,
          ownerUid: getCurrentUser()?.uid
        }
      );
      setIsNameSaved(true);
      setIsEditingProfile(false);
      profileEditSnapshotRef.current = null;
      setIdentityCollision(null);
      return;
    }

    if (isNameTaken(trimmedName, oldName, members, statuses)) {
      setStatusMessageWithTimeout(
        `Given Name "${trimmedName}" is already visible in the team. Please enter a distinguishable Given Name or recover the existing profile.`,
        'red'
      );
      return;
    }

    if (!existingIdentity) {
      const claimed = await claimIdentityProfile({
        identityKey: nextIdentityKey,
        givenName: trimmedName,
        familyName: trimmedFamilyName,
        team: trimmedTeam,
        ownerUid: getCurrentUser()?.uid
      });
      if (claimed.collision) {
        setIdentityCollision(claimed.profile);
        return;
      }
    }

    if (oldName && oldName !== trimmedName) {
      try {
        // Ensure user is authenticated before database operations
        await waitForAuth();
        
        const oldUserRef = ref(database, `statuses/${oldName}`);
        const snapshot = await get(oldUserRef);
        if (snapshot.exists()) {
          const oldData = snapshot.val();
          const newUserRef = ref(database, `statuses/${trimmedName}`);
          await set(newUserRef, oldData);
          await remove(oldUserRef);
          setStatusMessageWithTimeout(`${trimmedName} took over status from ${oldName}.`, 'blue');
        }
        updateNotificationSettingsName(oldName, trimmedName);
      } catch (err) {
        console.error("Error transferring status:", err);
        setStatusMessageWithTimeout("An error occurred while transferring the old status.", 'red');
      }
    }

    try {
      await renameMember(
        oldName,
        trimmedName,
        trimmedTeam,
        getCurrentUser()?.uid,
        { givenName: trimmedName, familyName: trimmedFamilyName, identityKey: nextIdentityKey }
      );
    } catch (err) {
      console.error("Error saving team/member info:", err);
      setStatusMessageWithTimeout("An error occurred while saving your team.", 'red');
      return;
    }

    if (existingIdentity || oldIdentityKey) {
      await updateIdentityProfile(oldIdentityKey, {
        identityKey: nextIdentityKey,
        givenName: trimmedName,
        familyName: trimmedFamilyName,
        team: trimmedTeam,
        ownerUid: getCurrentUser()?.uid
      });
    }

    localStorage.setItem("username", trimmedName);
    localStorage.setItem("familyName", trimmedFamilyName);
    localStorage.setItem("identityKey", nextIdentityKey);
    localStorage.setItem("userteam", trimmedTeam);
    const profileResult = await window.electronAPI?.saveProfile({
      name: trimmedName,
      familyName: trimmedFamilyName,
      identityKey: nextIdentityKey,
      team: trimmedTeam
    });
    if (profileResult && !profileResult.success) {
      console.error('Error saving local profile backup:', profileResult.error);
    }
    setName(trimmedName);
    setFamilyName(trimmedFamilyName);
    setIdentityKey(nextIdentityKey);
    setTeam(trimmedTeam);
    setIsNameSaved(true);
    setIsEditingProfile(false);
    setOldName(trimmedName);
    setOldIdentityKey(nextIdentityKey);
    setIdentityCollision(null);
    setTeamSuggestionsOpen(false);

    // Default the team dashboard filter to their own team the very first time only
    if (!localStorage.getItem('selectedTeamFilter')) {
      setSelectedTeamFilter(trimmedTeam);
      localStorage.setItem('selectedTeamFilter', trimmedTeam);
    }
  };

  const handleEditNameTeam = () => {
    profileEditSnapshotRef.current = {
      name,
      familyName,
      team,
      identityKey
    };
    setOldName(name);
    setOldIdentityKey(identityKey);
    setIsEditingProfile(true);
    setIsNameSaved(false);
  };

  const handleCancelPersonalDetails = () => {
    const snapshot = profileEditSnapshotRef.current;
    if (snapshot) {
      setName(snapshot.name);
      setFamilyName(snapshot.familyName);
      setTeam(snapshot.team);
      setIdentityKey(snapshot.identityKey);
      setOldName(snapshot.name);
      setOldIdentityKey(snapshot.identityKey);
    }
    profileEditSnapshotRef.current = null;
    setIdentityCollision(null);
    setTeamSuggestionsOpen(false);
    setIsEditingProfile(false);
    setIsNameSaved(Boolean(snapshot?.familyName));
  };

  const addNotification = () => {
    setNotifications([...notifications, { time: "", days: [] }]);
  };

  const deleteNotification = (index) => {
    const updated = [...notifications];
    updated.splice(index, 1);
    setNotifications(updated);
  };

  const handleUpdateDismiss = (version) => {
    dismissUpdate(version);
    setShowUpdateNotification(false);
    setUpdateInfo(null);
    setUpdateProgress({ phase: null, percent: 0, message: '' });
    // Clear update check result
    setManualUpdateCheck(prev => ({ ...prev, result: null }));
  };

  const handleUpdatePostpone = (version) => {
    postponeUpdate(version);
    setShowUpdateNotification(false);
    setUpdateInfo(null);
    setUpdateProgress({ phase: null, percent: 0, message: '' });
    // Clear update check result
    setManualUpdateCheck(prev => ({ ...prev, result: null }));
  };

  const handleCancelUpdate = () => {
    // Cancel download on electron side if available
    if (window.electronAPI?.cancelUpdate) {
      window.electronAPI.cancelUpdate();
    }
    
    // Reset the update progress and show error
    setUpdateProgress({ phase: null, percent: 0, message: '' });
    
    // Clear update check result
    setManualUpdateCheck(prev => ({ ...prev, result: null }));
  };

  const handleUpdateNow = async (updateInfo) => {
    console.log('[App] handleUpdateNow called with:', updateInfo);
    
    // Store the current "Launch in tray" setting to restore it after update
    if (launchInTray) {
      console.log('[App] Storing "Launch in tray" setting and temporarily disabling to prevent update conflicts');
      // Store the setting in localStorage to persist across app restarts
      localStorage.setItem('restoreLaunchInTray', 'true');
      handleLaunchInTrayToggle({ target: { checked: false } });
    }
    
    try {
      // Check if we have a download URL
      if (updateInfo.downloadUrl) {
        console.log('[App] Download URL found:', updateInfo.downloadUrl);
        // Reset progress
        setUpdateProgress({ phase: 'downloading', percent: 0, message: 'Starting download...' });
        // Call the actual download function
        await downloadAndInstallUpdate(
          updateInfo.downloadUrl,
          updateInfo.latestVersion,
          updateInfo.downloadSha256
        );
        // The app should restart after successful update
      } else {
        console.log('[App] No download URL, opening repository page.');
        if (window.electronAPI?.openExternalUrl) {
          await window.electronAPI.openExternalUrl(
            'https://github.com/moisalucian/office-or-home-office/releases/latest'
          );
        }
        throw new Error('Auto-update not available, opened download page');
      }
    } catch (error) {
      console.error('[App] Update failed:', error);
      setUpdateProgress({ phase: null, percent: 0, message: '' });
      throw error;
    }
  };

  const handleManualUpdateCheck = async () => {
    setManualUpdateCheck(prev => ({ ...prev, isChecking: true }));
    
    try {
      const result = await performManualUpdateCheck();
      setManualUpdateCheck({
        isChecking: false,
        lastChecked: new Date(),
        result
      });
      
      if (result.hasUpdate) {
        setUpdateInfo(result);
        setShowUpdateNotification(true);
      }
    } catch (error) {
      console.error('Manual update check failed:', error);
      setManualUpdateCheck({
        isChecking: false,
        lastChecked: new Date(),
        result: { hasUpdate: false, error: error.message }
      });
    }
  };

  // REMOVED: Test update notification function for production

  // Post-update notification handlers
  const handlePostUpdateDismiss = () => {
    setShowPostUpdateNotification(false);
    setPostUpdateState(null);
  };

  const handlePostUpdateRetry = () => {
    // Trigger a new update check and show the update notification
    setShowPostUpdateNotification(false);
    setPostUpdateState(null);
    handleManualUpdateCheck();
  };

  const handlePostUpdateManual = () => {
    const url = 'https://github.com/moisalucian/office-or-home-office/releases/latest';
    if (window.electronAPI?.openExternalUrl) {
      window.electronAPI.openExternalUrl(url);
    }
  };

  // Firebase configuration handlers
  const handleFirebaseConfigSave = async (config) => {
    console.log('=== handleFirebaseConfigSave START ===');
    console.log('Config received:', config);
    
    try {
      // Close dialog immediately to prevent re-renders
      console.log('Closing Firebase config dialog...');
      setShowFirebaseConfig(false);
      
      // Just save the config, don't try to reinitialize Firebase immediately
      console.log('Calling saveFirebaseConfig...');
      
      if (window.electronAPI && window.electronAPI.saveFirebaseConfig) {
        const result = await window.electronAPI.saveFirebaseConfig(config);
        console.log('saveFirebaseConfig result:', result);
        
        if (result.success) {
          console.log('Firebase config saved successfully');
          setFirebaseError('Configuration saved! Please restart the app to apply changes.');
          
          // Show a simple success message instead of complex reinitializatoin
          setTimeout(() => {
            if (window.confirm('Firebase configuration saved successfully! Would you like to restart the app now to apply the changes?')) {
              if (window.electronAPI?.restartApp) {
                window.electronAPI.restartApp();
              } else {
                window.location.reload();
              }
            }
          }, 500);
          
        } else {
          console.error('Failed to save Firebase configuration:', result.error);
          setFirebaseError(`Failed to save Firebase configuration: ${result.error || 'Unknown error'}`);
          setShowFirebaseConfig(true);
        }
      } else {
        console.error('electronAPI.saveFirebaseConfig not available');
        setFirebaseError('Cannot save configuration - Electron API not available');
        setShowFirebaseConfig(true);
      }
      
    } catch (error) {
      console.error('=== Error in handleFirebaseConfigSave ===');
      console.error('Error details:', error);
      console.error('Error message:', error.message);
      console.error('Error stack:', error.stack);
      
      setFirebaseError(`Failed to save Firebase configuration: ${error.message}`);
      setShowFirebaseConfig(true);
    }
    
    console.log('=== handleFirebaseConfigSave END ===');
  };

  const openFirebaseConfig = async () => {
    console.log('=== openFirebaseConfig START ===');
    
    // Load current config before showing dialog
    try {
      if (window.electronAPI?.getFirebaseConfig) {
        const currentConfig = await window.electronAPI.getFirebaseConfig();
        console.log('Current config loaded:', currentConfig);
        setCurrentFirebaseConfig(currentConfig || {});
      }
    } catch (error) {
      console.error('Error loading current config:', error);
      setCurrentFirebaseConfig({});
    }
    
    console.log('Before setting showFirebaseConfig...');
    setShowFirebaseConfig(true);
    console.log('After setting showFirebaseConfig...');
    console.log('=== openFirebaseConfig END ===');
  };

  const openMembersManagement = async () => {
    // Load fresh activity logs so the "logged in past 7 days?" column is accurate
    try {
      await loadActivityLogs();
    } catch (error) {
      console.error('Error loading activity logs for Members Management:', error);
    }
    setShowMembersManagement(true);
  };

  const handleDeleteMember = async (memberName) => {
    try {
      await deleteMember(memberName);
      setStatusMessageWithTimeout(`${memberName} was removed from the team registry.`, 'blue');
    } catch (error) {
      console.error('Error deleting member:', error);
      setStatusMessageWithTimeout(`An error occurred while removing ${memberName}.`, 'red');
    }
  };

  const handleDeleteStatusEntry = async (entryName) => {
    try {
      await deleteStatusEntry(entryName);
      setStatusMessageWithTimeout(`Removed the stray status entry for ${entryName}.`, 'blue');
    } catch (error) {
      console.error('Error deleting status entry:', error);
      setStatusMessageWithTimeout(`An error occurred while removing that status entry.`, 'red');
    }
  };

  const handleRunCleanupNow = async () => {
    const removedStatuses = await cleanupOldStatuses();
    const removedLogs = await cleanupOldLogs();
    const removedPlans = await cleanupExpiredPlannerDays();
    // Refresh in-memory data so the UI reflects what was just cleaned up
    setActivityLogsCache(null);
    await loadActivityLogs();
    return { removedStatuses, removedLogs: removedLogs || 0, removedPlans };
  };

  // Settings and theme integration useEffect
  useEffect(() => {
    if (window.electronAPI) {
      // Handle tray double-click launch settings request
      const handleTrayLaunchRequest = () => {
        const settings = {
          defaultLaunchOption: localStorage.getItem('defaultLaunchOption') || 'window'
        };
        window.electronAPI.sendTrayLaunchSettings(settings);
      };
      
      // Set up listeners
      window.electronAPI.onGetSettingsForTrayLaunch(handleTrayLaunchRequest);
    }
  }, []);

  const [isToggling, setIsToggling] = useState(false);

  const toggleSidebar = useCallback(async () => {
    if (isToggling) return; // Prevent multiple rapid clicks
    
    setIsToggling(true);
    try {
      const newState = !sidebarOpen;
      setSidebarOpen(newState);
      localStorage.setItem('sidebarOpen', String(newState));
    } catch (error) {
      console.error('Error toggling sidebar:', error);
    } finally {
      // Shorter delay to reduce flickering
      setTimeout(() => setIsToggling(false), 100);
    }
  }, [isToggling, sidebarOpen]);

  const togglePlanner = useCallback(() => {
    setPlannerOpen((open) => {
      const next = !open;
      localStorage.setItem('plannerOpen', String(next));
      return next;
    });
  }, []);

  // Cleanup effect for sidebar resize
  useEffect(() => {
    const cleanup = () => {
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
    };

    // Cleanup when sidebar closes
    if (!sidebarOpen) {
      cleanup();
    }

    // Cleanup on unmount
    return cleanup;
  }, [sidebarOpen]);

  // Special render for sidebar window
  if (isSidebarWindow) {
    return (
      <div className="sidebar-window">
        <div className="sidebar-content">
          {/* Reset layout button for window mode - matches Settings button */}
          <button 
            className="reset-layout-btn-window" 
            onClick={resetLayout}
            title="Reset layout to default (resets both horizontal and vertical dividers)"
          >
            ⟲
          </button>
          <ActivityLog 
            activityLogs={activityLogs} 
            statuses={effectiveStatuses}
            members={members}
            selectedTeam={selectedTeamFilter}
            selectedTeamsMulti={selectedTeamsMulti}
            isWindowMode={true}
            onResetLayout={resetLayout}
          />
        </div>
      </div>
    );
  }

  if (isPlannerWindow) {
    return (
      <div className="planner-window">
        {plannerEnabled ? (
          <>
            <button
              className="reset-layout-btn-window planner-reset-button"
              onClick={resetPlannerLayout}
              title="Reset planner width"
            >
              ⟲
            </button>
            <PlanningPanel
              user={name}
              defaults={plannerEnabled ? plannerDefaults[name] : {
                ...(plannerDefaults[name] || {}),
                enabled: false
              }}
              plans={plannerDays[name] || {}}
              onOpenTeamOverview={() => window.electronAPI?.openTeamPlannerWindow()}
              onError={handlePlannerError}
            />
          </>
        ) : (
          <div className="planner-disabled-message">
            <span aria-hidden="true">📅</span>
            <h2>Plan ahead is disabled</h2>
            <p>Open Settings and enable “Plan Ahead” to use future planning and Team Overview.</p>
          </div>
        )}
      </div>
    );
  }

  if (isTeamPlannerWindow) {
    return (
      <TeamPlanOverview
        members={members}
        defaults={effectivePlannerDefaults}
        plans={plannerDays}
        selectedTeam={selectedTeamFilter}
        selectedTeamsMulti={selectedTeamsMulti}
        onClose={() => window.electronAPI?.closeTeamPlannerWindow()}
      />
    );
  }

  // Show loading screen while Firebase is initializing
  if (firebaseLoading) {
    return (
      <div className={`container ${isMaximized ? 'maximized' : ''}`}>
        <WindowControls />
        <div style={{ 
          display: 'flex', 
          flexDirection: 'column', 
          alignItems: 'center', 
          justifyContent: 'center', 
          height: '100vh',
          padding: '20px',
          textAlign: 'center'
        }}>
          <h2>Loading...</h2>
          <p>Initializing Firebase connection...</p>
        </div>
      </div>
    );
  }

  // Show Firebase configuration dialog if not configured
  if (!firebaseConfigured) {
    return (
      <>
        <div className={`container ${isMaximized ? 'maximized' : ''}`}>
          <WindowControls />
          <div style={{ 
            display: 'flex', 
            flexDirection: 'column', 
            alignItems: 'center', 
            justifyContent: 'center', 
            height: '100vh',
            padding: '20px',
            textAlign: 'center'
          }}>
            <img src={iconPath} alt="Office or Home Office" className="app-icon welcome-icon" />
            <h2>Welcome to Office or Home Office</h2>
            <p>To get started, please configure your Firebase connection.</p>
            {firebaseError && (
              <p style={{ color: 'var(--text-error)', margin: '10px 0' }}>
                {firebaseError}
              </p>
            )}
            <button 
              className="primary" 
              onClick={openFirebaseConfig}
              style={{ marginTop: '20px' }}
            >
              Configure Firebase
            </button>
          </div>
        </div>
        
        {/* Firebase Configuration Dialog - Always available */}
        {showFirebaseConfig && (
          <FirebaseConfig
            onConfigSaved={handleFirebaseConfigSave}
            onClose={() => setShowFirebaseConfig(false)}
            currentConfig={currentFirebaseConfig}
          />
        )}
      </>
    );
  }

  return (
    <>
      <div className={`container ${isMaximized ? 'maximized' : ''}`}>
      <WindowControls />
      {/* Sidebar toggle arrow */}
      <button 
        className={`sidebar-toggle activity-toggle ${isMaximized ? 'maximized' : 'normal'} ${sidebarOpen && isMaximized ? 'open' : ''}`}
        onClick={toggleSidebar}
        title="Toggle Activity Log"
      >
        <span className="sidebar-toggle-label">Past days</span>
        <span className="sidebar-toggle-arrow">{sidebarOpen ? '▶' : '◀'}</span>
      </button>

      <button
        className={`sidebar-toggle planner-toggle ${isMaximized ? 'maximized' : 'normal'} ${plannerOpen && isMaximized ? 'open' : ''}`}
        onClick={togglePlanner}
        title="Toggle Plan Ahead"
      >
        <span className="sidebar-toggle-arrow">{plannerOpen ? '◀' : '▶'}</span>
        <span className="sidebar-toggle-label">Plan ahead</span>
      </button>

      {/* Settings icon */}
      <button 
        className="settings-icon"
        onClick={() => setShowSettings(!showSettings)}
        title="Settings"
      >
        ⚙️
      </button>

      {/* Sidebar for maximized mode */}
      {isMaximized && (
        <div 
          className="sidebar-maximized" 
          style={{ 
            width: sidebarOpen ? `${sidebarWidth}px` : '0px'
          }}
        >
          {sidebarOpen && (
            <>
              <div className="sidebar-content">
                {/* Reset layout button at sidebar level to match Settings button */}
                <button 
                  className="reset-layout-btn-sidebar" 
                  onClick={resetLayout}
                  title="Reset layout to default (resets both horizontal and vertical dividers)"
                >
                  ⟲
                </button>
                <ActivityLog 
                  activityLogs={activityLogs} 
                  statuses={effectiveStatuses}
                  members={members}
                  selectedTeam={selectedTeamFilter}
                  selectedTeamsMulti={selectedTeamsMulti}
                  isWindowMode={false}
                  onResetLayout={resetLayout}
                />
              </div>
              <div 
                className="sidebar-resize-handle" 
                onMouseDown={(e) => {
                  e.preventDefault();
                  document.body.style.userSelect = 'none';
                  
                  const startX = e.clientX;
                  const startWidth = sidebarWidth;

                  const onMouseMove = (e) => {
                    const newWidth = startWidth + (e.clientX - startX);
                    // Updated constraints per user request
                    // Minimum: 460px, Default: 600px, Maximum: keeps existing logic
                    const minWidth = 460;
                    const maxWidth = Math.max(700, window.innerWidth * 0.35);
                    const clampedWidth = Math.max(minWidth, Math.min(maxWidth, newWidth));
                    setSidebarWidth(clampedWidth);
                    localStorage.setItem('sidebarWidth', clampedWidth);
                  };

                  const onMouseUp = () => {
                    document.body.style.userSelect = '';
                    document.removeEventListener('mousemove', onMouseMove);
                    document.removeEventListener('mouseup', onMouseUp);
                  };

                  document.addEventListener('mousemove', onMouseMove);
                  document.addEventListener('mouseup', onMouseUp);
                }}
              ></div>
            </>
          )}
        </div>
      )}

      {isMaximized && (
        <div
          className={`planner-maximized ${plannerOpen ? 'open' : ''}`}
          style={{ width: plannerOpen ? `${plannerWidth}px` : '0px' }}
        >
          {plannerOpen && (
            <>
            <button
              className="reset-layout-btn-sidebar planner-reset-button"
              onClick={resetPlannerLayout}
              title="Reset planner width"
            >
              ⟲
            </button>
            {plannerEnabled ? (
              <>
                <PlanningPanel
                  user={name}
                  defaults={plannerEnabled ? plannerDefaults[name] : {
                    ...(plannerDefaults[name] || {}),
                    enabled: false
                  }}
                  plans={plannerDays[name] || {}}
                  onOpenTeamOverview={() => window.electronAPI?.openTeamPlannerWindow()}
                  onError={handlePlannerError}
                />
              </>
            ) : (
              <div className="planner-disabled-message">
                <span aria-hidden="true">📅</span>
                <h2>Plan ahead is disabled</h2>
                <p>Open Settings and enable “Plan Ahead” to use future planning and Team Overview.</p>
              </div>
            )}
            <div
              className="planner-resize-handle"
              role="separator"
              aria-label="Resize Plan Ahead panel"
              aria-orientation="vertical"
              onMouseDown={(event) => {
                event.preventDefault();
                document.body.style.userSelect = 'none';
                const startX = event.clientX;
                const startWidth = plannerWidth;
                const onMouseMove = (moveEvent) => {
                  const nextWidth = startWidth + (startX - moveEvent.clientX);
                  const clampedWidth = Math.max(480, Math.min(window.innerWidth * 0.45, nextWidth));
                  setPlannerWidth(clampedWidth);
                  localStorage.setItem('plannerWidth', String(clampedWidth));
                };
                const onMouseUp = () => {
                  document.body.style.userSelect = '';
                  document.removeEventListener('mousemove', onMouseMove);
                  document.removeEventListener('mouseup', onMouseUp);
                };
                document.addEventListener('mousemove', onMouseMove);
                document.addEventListener('mouseup', onMouseUp);
              }}
            />
            </>
          )}
        </div>
      )}

      {/* Update notification */}
      {showUpdateNotification && updateInfo && (
        <UpdateNotification 
          updateInfo={updateInfo} 
          onDismiss={handleUpdateDismiss}
          onPostpone={handleUpdatePostpone}
          onUpdateNow={handleUpdateNow}
          updateProgress={updateProgress}
          onCancelUpdate={handleCancelUpdate}
          onRestartNow={async () => {
            if (window.electronAPI?.restartApp) {
              try {
                window.electronAPI.restartApp();
              } catch (error) {
                console.error('Error during restart process:', error);
              }
            }
          }}
          onRestartLater={() => {
            // Hide the notification but keep the staged update
            setShowUpdateNotification(false);
            // Note: We don't clear updateInfo or updateProgress here
            // The staged update should still be applied on next restart
          }}
        />
      )}

      {/* Post-update notification */}
      {showPostUpdateNotification && postUpdateState && (
        <PostUpdateNotification 
          updateState={postUpdateState}
          onDismiss={handlePostUpdateDismiss}
          onRetryUpdate={handlePostUpdateRetry}
          onManualUpdate={handlePostUpdateManual}
        />
      )}

      {/* Settings popup */}
      {showSettings && (
        <div className="settings-overlay" onClick={() => setShowSettings(false)}>
          <div className="settings-popup" onClick={(e) => e.stopPropagation()}>
            <div className="settings-header">
              <h3>⚙️ Settings</h3>
              <button className="settings-close" onClick={() => setShowSettings(false)}>❌</button>
            </div>
            <div className="settings-content">
              <div className="setting-item">
                <div className="setting-label" title="Start the app when Windows starts">
                  <span className="setting-title">Launch at startup</span>
                  <label className="toggle-switch">
                    <input 
                      type="checkbox" 
                      checked={launchAtStartup} 
                      onChange={handleStartupToggle}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                </div>
              </div>

              <div className="setting-item">
                <div className="setting-label" title="Start minimized to system tray">
                  <span className="setting-title">Launch in tray directly</span>
                  <label className="toggle-switch">
                    <input 
                      type="checkbox" 
                      checked={launchInTray} 
                      onChange={handleLaunchInTrayToggle}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                </div>
              </div>

              <div className="setting-item">
                <div className="setting-label" title="How the app opens on startup">
                  <span className="setting-title">Default launch option</span>
                  <select 
                    className="setting-select"
                    value={defaultLaunchOption} 
                    onChange={handleDefaultLaunchOptionChange}
                    title="How the app opens on startup"
                  >
                    <option value="window">Window</option>
                    <option value="maximized">Full screen</option>
                  </select>
                </div>
              </div>

              <div className="setting-item">
                <div className="setting-label" title="Enable or disable the optional future planning panel">
                  <span className="setting-title">Plan Ahead</span>
                  <label className="toggle-switch">
                    <input
                      type="checkbox"
                      checked={plannerEnabled}
                      onChange={(event) => {
                        const enabled = event.target.checked;
                        setPlannerEnabled(enabled);
                        localStorage.setItem('planAheadEnabled', String(enabled));
                      }}
                    />
                    <span className="toggle-slider"></span>
                  </label>
                </div>
              </div>

              <div className="setting-item">
                <div className="setting-label" title="App appearance and colors">
                  <span className="setting-title">Theme</span>
                  <select 
                    className="setting-select"
                    value={themeSetting} 
                    onChange={handleThemeChange}
                    title="App appearance and colors"
                  >
                    <option value="dark">Dark</option>
                    <option value="light">Light</option>
                    <option value="system">System</option>
                  </select>
                </div>
              </div>

              <div className="setting-item">
                <div className="setting-label" title="Sound played when notification popup appears">
                  <span className="setting-title">Notification sound</span>
                  <div className="sound-setting-controls">
                    <select 
                      className="setting-select"
                      value={notificationSound} 
                      onChange={handleNotificationSoundChange}
                      title="Sound played when notification popup appears"
                    >
                      <option value="none">None</option>
                      <option value="alien-sound">Alien Sound</option>
                      <option value="bong-chime">Bong Chime</option>
                      <option value="cartoon-dash">Cartoon Dash</option>
                      <option value="drip-echo">Drip Echo</option>
                      <option value="glass-ding">Glass Ding</option>
                      <option value="light-min">Light Minimal</option>
                      <option value="notification-chime">Notification Chime</option>
                      <option value="notification-sound-soft">Soft Notification</option>
                      <option value="oh-yeah">Oh Yeah</option>
                      <option value="sci-fi-bubble">Sci-Fi Bubble</option>
                      <option value="thai-bird">Thai Bird</option>
                      <option value="three-note-doorbell">Three Note Doorbell</option>
                      <option value="woohoo">Woohoo</option>
                    </select>
                    {notificationSound !== 'none' && (
                      <button 
                        className="play-sound-button"
                        onClick={() => previewNotificationSound()}
                        title="Preview selected sound"
                      >
                        🔊
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Firebase Configuration */}
              <div className="setting-item">
                <div className="setting-label" title="Configure Firebase database connection">
                  <span className="setting-title">Firebase Configuration</span>
                  <button 
                    className="firebase-config-button"
                    onClick={openFirebaseConfig}
                    title="Edit Firebase database configuration"
                  >
                    🔧 Edit Config
                  </button>
                </div>
              </div>

              {/* Members Management - caution zone, styled to stand out from routine settings */}
              <div className="setting-item">
                <div className="setting-label" title="View registered members and remove people who left">
                  <span className="setting-title caution-label">⚠️ Members Management</span>
                  <button 
                    className="firebase-config-button caution-button"
                    onClick={openMembersManagement}
                    title="View and clean up registered members and teams"
                  >
                    🧑‍🤝‍🧑 Manage
                  </button>
                </div>
              </div>

              {/* App Updates - moved to last position */}
              <div className="setting-item">
                <div className="setting-label" title="Check for app updates">
                  <span className="setting-title">App Updates</span>
                  <div className="update-setting-controls">
                    <button 
                      className="update-check-button"
                      onClick={handleManualUpdateCheck}
                      disabled={manualUpdateCheck.isChecking}
                      title="Check for new app version"
                    >
                      {manualUpdateCheck.isChecking ? (
                        <>
                          <span className="loading-spinner">⏳</span>
                          Checking...
                        </>
                      ) : (
                        <>
                          🔄 Check for Updates
                        </>
                      )}
                    </button>
                    {manualUpdateCheck.result && (
                      <div className="update-check-result">
                        {manualUpdateCheck.result.hasUpdate ? (
                          <span className="update-available">✅ Update available!</span>
                        ) : manualUpdateCheck.result.error ? (
                          <span className="update-error">❌ Check failed</span>
                        ) : (
                          <span className="update-latest">✅ You have the latest version</span>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              </div>

              {/* Version display as last item in settings content */}
              <div className="settings-version-content">
                Current Version: v{appVersion}
              </div>
            </div>
          </div>
        </div>
      )}
      
      <div 
        className={`header-area ${isMaximized && sidebarOpen ? 'sidebar-active' : ''} ${isMaximized && plannerOpen ? 'planner-active' : ''}`}
        style={{
          '--header-margin-left': isMaximized ? (sidebarOpen ? `${sidebarWidth}px` : '0px') : '0px',
          '--header-margin-right': isMaximized && plannerOpen ? `${plannerWidth}px` : '0px',
          '--header-width': isMaximized
            ? `calc(100% - ${sidebarOpen ? sidebarWidth : 0}px - ${plannerOpen ? plannerWidth : 0}px)`
            : '100%'
        }}
      >
        <h1 className={`title-draggable ${showSettings ? 'settings-open' : ''}`}>
          <img src={iconPath} alt="Office or Home Office" className="app-icon" />
          <span className="brand-title-block">
            <span className="title-text">
              <span className="brand-office-text">Office</span>
              <span className="brand-title-or">or</span>
              <span className="brand-home-text">Home Office</span>
            </span>
          </span>
        </h1>
      </div>

      <div 
        className={`content-area ${isMaximized && sidebarOpen ? 'sidebar-active' : ''} ${isMaximized && plannerOpen ? 'planner-active' : ''}`}
        style={{
          '--content-margin-left': isMaximized ? (sidebarOpen ? `${sidebarWidth}px` : '0px') : '0px',
          '--content-margin-right': isMaximized && plannerOpen ? `${plannerWidth}px` : '0px',
          '--content-width': isMaximized
            ? `calc(100% - ${sidebarOpen ? sidebarWidth : 0}px - ${plannerOpen ? plannerWidth : 0}px)`
            : '100%'
        }}
      >
        <div className="main-dashboard-grid">
        <section className="dashboard-card dashboard-decision">
        <div className="dashboard-card-heading">
          <span>Personal details</span>
          <strong>Your team and profile</strong>
        </div>
        <div className="team-filter-container">
          <label className="team-filter-label" htmlFor="team-filter-select">Dashboard for Team(s):</label>
          <select
            id="team-filter-select"
            className="setting-select team-filter-select"
            value={selectedTeamFilter}
            onChange={handleSelectedTeamFilterChange}
          >
            <option value="ALL">[All Teams]</option>
            <option value="MULTIPLE">[Multiple Teams]</option>
            {teamsList.map((t) => (
              <option key={t} value={t}>[{t}]</option>
            ))}
          </select>
          {selectedTeamFilter === 'MULTIPLE' && (
            <div className="team-multi-picker-wrapper">
              <button
                type="button"
                className="setting-select team-multi-picker-toggle"
                onClick={() => setTeamMultiPickerOpen((open) => !open)}
              >
                {selectedTeamsMulti.length === 0
                  ? 'Choose teams…'
                  : `${selectedTeamsMulti.length} team${selectedTeamsMulti.length > 1 ? 's' : ''} selected`}
              </button>
              {teamMultiPickerOpen && (
                <div className="team-multi-picker-dropdown">
                  {teamsList.length === 0 ? (
                    <div className="team-multi-picker-empty">No teams registered yet</div>
                  ) : (
                    teamsList.map((t) => (
                      <label key={t} className="team-multi-picker-option">
                        <input
                          type="checkbox"
                          checked={selectedTeamsMulti.includes(t)}
                          onChange={() => toggleMultiTeamSelection(t)}
                        />
                        {t}
                      </label>
                    ))
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {selectedTeamFilter === 'MULTIPLE' && selectedTeamsMulti.length === 0 && (
          <div className="duplicate-name-warning" style={{ marginBottom: "1rem" }}>
            Select at least one team above — otherwise nothing will show anywhere in the app.
          </div>
        )}

        {isPersonalDetailsFormVisible({ isNameSaved, isEditingProfile }) ? (
          <div className="name-input-container" style={{ marginBottom: "1rem" }}>
            <div className="name-input-section">
              <input
                type="text"
                placeholder="Given Name, e.g. Alexandru"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <input
                type="text"
                placeholder="Family Name, e.g. Ionescu"
                value={familyName}
                onChange={(e) => {
                  setFamilyName(e.target.value);
                  setIdentityCollision(null);
                }}
              />
              <div className="team-input-wrapper">
                <input
                  type="text"
                  placeholder="Your team"
                  value={team}
                  onChange={(e) => setTeam(e.target.value)}
                  onFocus={() => setTeamSuggestionsOpen(true)}
                  onBlur={() => setTimeout(() => setTeamSuggestionsOpen(false), 150)}
                />
                {teamSuggestionsOpen && teamSuggestions.length > 0 && (
                  <div className="team-suggestions-dropdown">
                    {teamSuggestions.map((t) => (
                      <div
                        key={t}
                        className="team-suggestion-item"
                        onMouseDown={() => {
                          setTeam(t);
                          setTeamSuggestionsOpen(false);
                        }}
                      >
                        {t}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <button
                className="primary"
                onClick={() => handleSaveName(false)}
                disabled={isDuplicateName && !familyName.trim()}
              >
                Save details
              </button>
              {isEditingProfile && (
                <button
                  type="button"
                  className="secondary cancel-personal-details-button"
                  onClick={handleCancelPersonalDetails}
                >
                  Cancel
                </button>
              )}
            </div>
            {isDuplicateName && (
              <div className="duplicate-name-warning">
                This Given Name is already visible in the team. Complete Family Name to recover the matching profile,
                or use a distinguishable Given Name.
              </div>
            )}
            {identityCollision && (
              <div className="identity-collision">
                <p>
                  We found an existing profile for {familyName.trim()} ({name.trim()}).
                  Recover it or use different Given/Family Names.
                </p>
                <div className="identity-collision-actions">
                  <button
                    type="button"
                    className="primary"
                    onClick={() => handleSaveName(true)}
                  >
                    Recover profile
                  </button>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      setIdentityCollision(null);
                      setFamilyName('');
                    }}
                  >
                    Use different details
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          <div className="name-section-container" style={{ marginBottom: "1rem" }}>
            <div className="name-display-row">
              <p><strong>User:</strong> {name}</p>
              <p><strong>Team:</strong> {team || '—'}</p>
              <button
                className="secondary edit-personal-details-button"
                onClick={handleEditNameTeam}
              >
                Edit Details
              </button>
            </div>
          </div>
        )}


        </section>

        <section className="dashboard-card dashboard-notifications">
          <div className="dashboard-card-heading">
            <span>Reminders</span>
            <strong>Push-up notifications</strong>
          </div>
        {notificationSummary && (
          <div className="notification-summary" style={{ whiteSpace: "pre-line", color: "#2e7d32", textAlign: "center" }}>
            {notificationSummary}
          </div>
        )}

        <div className="notification-panel">
          <div 
            className="accordion-header" 
            onClick={() => setShowNotifications(!showNotifications)}
            style={{ userSelect: 'none' }}
          >
            Push-up Notifications {showNotifications ? "▲" : "▼"}
          </div>

          {showNotifications && (
            <div className="notifications-container">
              {notifications.map((n, index) => (
                <div key={index} className="notification-card">
                  <div className="notification-row">
                    <div className="notification-time-group">
                      <span className="notification-time-label">Time</span>
                      <div className="time-picker-container">
                      <select
                        value={n.time ? n.time.split(':')[0] : ''}
                        onChange={(e) => {
                          const newNotifications = [...notifications];
                          const currentMinutes = n.time ? n.time.split(':')[1] || '00' : '00';
                          newNotifications[index].time = `${e.target.value.padStart(2, '0')}:${currentMinutes}`;
                          setNotifications(newNotifications);
                        }}
                        className="notification-time-select"
                      >
                        <option value="" disabled>HH</option>
                        {Array.from({ length: 24 }, (_, i) => (
                          <option key={i} value={i.toString().padStart(2, '0')}>
                            {i.toString().padStart(2, '0')}
                          </option>
                        ))}
                      </select>
                      <span style={{ color: '#666' }}>:</span>
                      <select
                        value={n.time ? n.time.split(':')[1] : ''}
                        onChange={(e) => {
                          const newNotifications = [...notifications];
                          const currentHours = n.time ? n.time.split(':')[0] || '00' : '00';
                          newNotifications[index].time = `${currentHours}:${e.target.value.padStart(2, '0')}`;
                          setNotifications(newNotifications);
                        }}
                        className="notification-time-select"
                      >
                        <option value="" disabled>MM</option>
                        {Array.from({ length: 60 }, (_, i) => (
                          <option key={i} value={i.toString().padStart(2, '0')}>
                            {i.toString().padStart(2, '0')}
                          </option>
                        ))}
                      </select>
                      <span className="notification-clock-icon" aria-hidden="true">🕐</span>
                      </div>
                    </div>
                    <div className="notification-days-group">
                      <span className="notification-days-label">Days</span>
                      <div className="checkbox-group">
                        {["L", "Ma", "Mi", "J", "V"].map((day, i) => (
                          <label key={i}>
                            <input
                              type="checkbox"
                              checked={n.days.includes(day)}
                              onChange={(e) => {
                                const newNotifications = [...notifications];
                                if (e.target.checked) {
                                  newNotifications[index].days.push(day);
                                } else {
                                  newNotifications[index].days = newNotifications[index].days.filter(d => d !== day);
                                }
                                setNotifications(newNotifications);
                              }}
                            />
                            {day}
                          </label>
                        ))}
                      </div>
                    </div>
                    <button
                      className="danger"
                      onClick={() => deleteNotification(index)}
                      title="Delete notification"
                      aria-label="Delete notification"
                    >
                      ❌
                    </button>
                  </div>
                </div>
              ))}
              <div className="notification-add-row">
                <button className="primary" onClick={addNotification}>
                  + Add notification
                </button>
              </div>
            </div>
          )}
        </div>
        </section>

        <section className="dashboard-choice-bar">
          <div className="action-buttons">
            <div className="button-row-container">
              <button className="primary status-choice-button office-choice" onClick={() => saveStatus('yes')}>
                Office
              </button>
              <button className="primary status-choice-button home-choice" onClick={() => saveStatus('no')}>
                Home Office
              </button>
            </div>
            <button className="primary status-choice-button unsure-choice" onClick={() => saveStatus('undecided')}>
              Not Sure Yet
            </button>
          </div>
        </section>

        {statusMessage && (
          <div className="status-message" style={{ color: statusColor, marginTop: '10px', textAlign: 'center' }}>
            {statusMessage}
          </div>
        )}

        <section className="dashboard-card dashboard-status">
          <StatusGrid 
            statuses={effectiveStatuses}
            tomorrowDate={tomorrow}
            nextWorkingDayName={nextWorkDay}
            members={members}
            selectedTeam={selectedTeamFilter}
            selectedTeamsMulti={selectedTeamsMulti}
          />
        </section>
        </div>

        {/* Version display in bottom left corner of main app */}
        <div className="app-version">
          v{appVersion}
        </div>
      </div>
      
      {/* Firebase Configuration Dialog - OUTSIDE all conditionals for production builds */}
      {showFirebaseConfig && (
        <FirebaseConfig
          onConfigSaved={handleFirebaseConfigSave}
          onClose={() => setShowFirebaseConfig(false)}
          currentConfig={currentFirebaseConfig}
        />
      )}

      {showMembersManagement && (
        <MembersManagement
          members={members}
          statuses={statuses}
          activityLogs={activityLogs}
          onClose={() => setShowMembersManagement(false)}
          onDeleteMember={handleDeleteMember}
          onDeleteStatusEntry={handleDeleteStatusEntry}
          onRunCleanup={handleRunCleanupNow}
        />
      )}
      </div>
    </>
  );
}

export default App;
