import { useEffect, useState, useCallback, useRef, useMemo } from "react";
import { database, initializeFirebase, isFirebaseInitialized, saveFirebaseConfig, getFirebaseConfig } from "./firebase";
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
import { initializeAuth, waitForAuth } from "./auth";
import {
  subscribeMembers,
  isNameTaken,
  getTeamsList,
  renameMember,
  deleteMember,
  deleteStatusEntry,
  cleanupOldStatuses
} from "./teams";

// Components
import WindowControls from "./components/WindowControls";
import StatusGrid from "./components/StatusGrid";
import ActivityLog from "./components/ActivityLog";
import MembersManagement from "./components/MembersManagement";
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
import { STATUS_TYPES, CACHE_DURATION, UPDATE_CHECK_INTERVAL } from "./utils/constants";

function App() {
  const [name, setName] = useState("");
  const [oldName, setOldName] = useState(null);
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
  const [sidebarOpen, setSidebarOpen] = useState(false);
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
    
    return () => {
      if (window.electronAPI?.removeWindowResizeListener) {
        window.electronAPI.removeWindowResizeListener(handleResize);
      }
    };
  }, [isMaximized]);

  // Simple refresh trigger for midnight updates
  const [midnightRefreshTrigger, setMidnightRefreshTrigger] = useState(0);

  // Calculate dates for status submission (will recalculate on component re-render after midnight)
  const statusTargetDate = getStatusTargetDate();
  const statusTargetDayName = getStatusTargetDayName();
  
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
    // Reset sidebar state when switching modes to avoid inconsistency
    setSidebarOpen(false);
    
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
  
  // Use ref to always get current name value in popup handler
  const nameRef = useRef(name);
  
  useEffect(() => {
    nameRef.current = name;
  }, [name]);

  // Calculate optimal window height based on content
  const calculateOptimalHeightCallback = useCallback(() => {
    return calculateOptimalHeight(statuses, tomorrow);
  }, [statuses, tomorrow]);

  useEffect(() => {
    // Only auto-resize if user hasn't manually resized and window is not maximized
    if (window.electronAPI?.resizeWindow && !isMaximized && !userManuallyResized) {
      const optimalHeight = calculateOptimalHeightCallback();
      console.log('Auto-resizing window to:', 940, optimalHeight);
      window.electronAPI.resizeWindow(940, optimalHeight);
    }
  }, [statuses, isMaximized, calculateOptimalHeightCallback, userManuallyResized]);

  useEffect(() => {
    const savedName = loadSetting("username");
    const savedTeam = loadSetting("userteam");
    if (savedName) {
      setName(savedName);
      setOldName(savedName);
      setTeam(savedTeam || "");
      setIsNameSaved(true);
      // Load notifications for the saved user
      const loaded = loadNotificationSettings(savedName);
      setNotifications(loaded);
    }

    // Default "Dashboard for Team(s)" to the user's own team the very first time only -
    // once they've explicitly picked a filter (including "All Teams"), that choice is remembered instead.
    if (!localStorage.getItem('selectedTeamFilter') && savedTeam) {
      setSelectedTeamFilter(savedTeam);
      localStorage.setItem('selectedTeamFilter', savedTeam);
    }
  }, []);

  // Nudge existing users (saved before the team feature existed) to add a team once
  useEffect(() => {
    if (isNameSaved && !team) {
      const nudgeTimer = setTimeout(() => {
        setStatusMessageWithTimeout('You need to select or create a team tag. Click "Edit Name/Team" to add yours.', 'red', 6000);
      }, 1500);
      return () => clearTimeout(nudgeTimer);
    }
  }, [isNameSaved]);

  // Initialize anonymous authentication on app startup
  useEffect(() => {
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
  }, []);

  useEffect(() => {
    // Only set up Firebase listener if Firebase is configured
    if (!firebaseConfigured || !database) {
      return;
    }

    const statusesRef = ref(database, "statuses");
    const unsubscribe = onValue(statusesRef, (snapshot) => {
      const data = snapshot.val() || {};
      setStatuses(data);
      
      // Refresh activity logs if sidebar is open to show real-time updates
      if (sidebarOpen) {
        loadActivityLogs();
      }
    });
    
    // Cleanup function to unsubscribe from Firebase listener
    return () => unsubscribe();
  }, [firebaseConfigured]);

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
      setIsNameSaved(false);
      setName('');
      setTeam('');
      setOldName(null);
      setStatusMessageWithTimeout('Your profile was removed by a teammate. Please set up your name and team again.', 'red', 8000);
    }
  }, [members, isNameSaved, name]);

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
            console.log(`Firebase cleanup complete: removed ${removedCount} old status entries`);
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
    if (firebaseConfigured) {
      return setupMidnightRefresh();
    }
  }, [firebaseConfigured, database]);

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
    let timeoutId;
    let intervalId;

    const checkNotifications = () => {
      const now = new Date();
      const currentDay = ["D", "L", "Ma", "Mi", "J", "V", "S"][now.getDay()];
      const currentTime = now.toTimeString().slice(0, 5);

      notifications.forEach((n) => {
        if (n.time === currentTime && n.days.includes(currentDay)) {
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
  }, [notifications]);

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
  }, [firebaseConfigured, database]); // Add dependencies to ensure handler has access to Firebase

  // Close sidebar window when switching to maximized mode
  useEffect(() => {
    if (isMaximized && sidebarOpen) {
      if (window.electronAPI?.toggleSidebarWindow) {
        window.electronAPI.toggleSidebarWindow(false);
      }
    }
  }, [isMaximized, sidebarOpen]);

  // Listen for sidebar window being closed externally
  useEffect(() => {
    if (!window.electronAPI?.onSidebarWindowClosed) return;

    const handleSidebarClosed = () => {
      setSidebarOpen(false);
    };

    window.electronAPI.onSidebarWindowClosed(handleSidebarClosed);
  }, []);

  // Version checking effect
  useEffect(() => {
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
              success: true,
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
  }, []);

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

  const handleSaveName = async () => {
    const trimmedName = name.trim();
    const trimmedTeam = team.trim();

    if (!trimmedName) {
      alert("Please enter a name.");
      return;
    }

    if (isNameTaken(trimmedName, oldName, members, statuses)) {
      setStatusMessageWithTimeout(`The name "${trimmedName}" is already used by another team member. Please choose a different name.`, 'red');
      return;
    }

    if (!trimmedTeam) {
      setStatusMessageWithTimeout('You need to select or create a team tag.', 'red');
      return;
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
      await renameMember(oldName, trimmedName, trimmedTeam);
    } catch (err) {
      console.error("Error saving team/member info:", err);
      setStatusMessageWithTimeout("An error occurred while saving your team.", 'red');
    }

    localStorage.setItem("username", trimmedName);
    localStorage.setItem("userteam", trimmedTeam);
    setName(trimmedName);
    setTeam(trimmedTeam);
    setIsNameSaved(true);
    setOldName(trimmedName);
    setTeamSuggestionsOpen(false);

    // Default the team dashboard filter to their own team the very first time only
    if (!localStorage.getItem('selectedTeamFilter')) {
      setSelectedTeamFilter(trimmedTeam);
      localStorage.setItem('selectedTeamFilter', trimmedTeam);
    }
  };

  const handleEditNameTeam = () => {
    setOldName(name);
    setIsNameSaved(false);
  };

  // Listen for sound errors
  useEffect(() => {
    if (window.electronAPI?.onSoundError) {
      window.electronAPI.onSoundError((errorMessage) => {
        alert(`Sound Error: ${errorMessage}\n\nPlease add the sound files to the electron/sounds/ folder.`);
      });
    }
  }, []);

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
        await downloadAndInstallUpdate(updateInfo.downloadUrl, updateInfo.latestVersion);
        // The app should restart after successful update
      } else {
        console.log('[App] No download URL, opening repository page.');
        window.open('https://github.com/moisalucian/office-or-home-office/releases/latest', '_blank');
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
    window.open('https://github.com/moisalucian/office-or-home-office/releases/latest', '_blank');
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
    // Refresh in-memory data so the UI reflects what was just cleaned up
    setActivityLogsCache(null);
    await loadActivityLogs();
    return { removedStatuses, removedLogs: removedLogs || 0 };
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
      if (isMaximized) {
        setSidebarOpen(!sidebarOpen);
      } else {
        // For normal mode, toggle satellite window
        const newState = !sidebarOpen;
        setSidebarOpen(newState);
        if (window.electronAPI?.toggleSidebarWindow) {
          await window.electronAPI.toggleSidebarWindow(newState);
        }
      }
    } catch (error) {
      console.error('Error toggling sidebar:', error);
    } finally {
      // Shorter delay to reduce flickering
      setTimeout(() => setIsToggling(false), 100);
    }
  }, [isToggling, isMaximized, sidebarOpen]);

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
    const [isLoading, setIsLoading] = useState(true);
    
    // Initialize theme for sidebar window
    useEffect(() => {
      const initSidebarTheme = async () => {
        const savedTheme = localStorage.getItem('theme') || 'dark';
        
        if (savedTheme === 'system') {
          try {
            const systemTheme = await window.electronAPI.getSystemTheme();
            document.documentElement.setAttribute('data-theme', systemTheme);
          } catch (error) {
            console.log('Could not get system theme for sidebar, defaulting to dark');
            document.documentElement.setAttribute('data-theme', 'dark');
          }
        } else {
          document.documentElement.setAttribute('data-theme', savedTheme);
        }
      };
      
      // Listen for theme changes from main process
      const handleThemeChange = (newTheme) => {
        document.documentElement.setAttribute('data-theme', newTheme);
      };
      
      if (window.electronAPI?.onThemeChanged) {
        window.electronAPI.onThemeChanged(handleThemeChange);
      }
      
      initSidebarTheme();
    }, []);
    
    // Load activity logs when satellite window opens
    useEffect(() => {
      const loadData = async () => {
        try {
          // Show window immediately, load data in background
          setIsLoading(false);
          
          // Ensure Firebase is initialized first
          if (!isFirebaseInitialized()) {
            // Try to initialize Firebase for sidebar window
            const config = await getFirebaseConfig();
            if (config && Object.keys(config).length > 0) {
              await initializeFirebase(config);
            }
          }
          
          // Load activity logs with fresh data
          const logs = await getActivityLogs();
          setActivityLogs(logs);
          setActivityLogsCache(logs);
          setLastCacheTime(Date.now());
          
          // Set up Firebase listener for real-time status updates in sidebar
          if (database) {
            const statusesRef = ref(database, "statuses");
            const unsubscribe = onValue(statusesRef, (snapshot) => {
              const data = snapshot.val() || {};
              setStatuses(data);
              // Refresh activity logs when status data changes
              loadActivityLogs();
            });
            
            // Store the unsubscribe function for cleanup
            window.sidebarStatusUnsubscribe = unsubscribe;
          }
        } catch (error) {
          console.error('Error loading activity logs in sidebar window:', error);
        }
      };
      
      loadData();
      
      // Cleanup function
      return () => {
        if (window.sidebarStatusUnsubscribe) {
          window.sidebarStatusUnsubscribe();
        }
      };
      
      // Listen for refresh events from main window
      const handleRefresh = async () => {
        try {
          const logs = await getActivityLogs();
          setActivityLogs(logs);
          setActivityLogsCache(logs);
          setLastCacheTime(Date.now());
        } catch (error) {
          console.error('Error refreshing activity logs:', error);
        }
      };
      
      if (window.electronAPI?.onRefreshActivityLogs) {
        window.electronAPI.onRefreshActivityLogs(handleRefresh);
      }
    }, []);

    // Initialize theme for sidebar window
    useEffect(() => {
      const initSidebarTheme = async () => {
        const savedTheme = localStorage.getItem('theme') || 'dark';
        if (savedTheme === 'system') {
          try {
            const systemTheme = await window.electronAPI.getSystemTheme();
            document.documentElement.setAttribute('data-theme', systemTheme);
          } catch (error) {
            document.documentElement.setAttribute('data-theme', 'dark');
          }
        } else {
          document.documentElement.setAttribute('data-theme', savedTheme);
        }
      };
      
      initSidebarTheme();
      
      // Listen for theme changes
      if (window.electronAPI?.onThemeChanged) {
        window.electronAPI.onThemeChanged((newTheme) => {
          document.documentElement.setAttribute('data-theme', newTheme);
        });
      }
    }, []);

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
            statuses={statuses}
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
        className={`sidebar-toggle ${isMaximized ? 'maximized' : 'normal'} ${sidebarOpen && isMaximized ? 'open' : ''}`}
        onClick={toggleSidebar}
        title="Toggle Activity Log"
      >
        {sidebarOpen ? '▶' : '◀'}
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
                  statuses={statuses}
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
            if (window.electronAPI?.restartApp && window.electronAPI?.markUpdateCompleted) {
              try {
                // Mark that the update was completed before restarting
                const currentVersion = await window.electronAPI.getAppVersion();
                await window.electronAPI.markUpdateCompleted(currentVersion);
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
        className={`header-area ${isMaximized && sidebarOpen ? 'sidebar-active' : ''}`}
        style={{
          '--header-margin-left': isMaximized ? (sidebarOpen ? `${sidebarWidth}px` : '0px') : '0px',
          '--header-width': isMaximized ? (sidebarOpen ? `calc(100% - ${sidebarWidth}px)` : '100%') : '100%'
        }}
      >
        <h1 className={`title-draggable ${showSettings ? 'settings-open' : ''}`}>
          <img src={iconPath} alt="Office or Home Office" className="app-icon" />
          <span className="title-text">Office or Home Office</span>
        </h1>
      </div>

      <div 
        className={`content-area ${isMaximized && sidebarOpen ? 'sidebar-active' : ''}`}
        style={{
          '--content-margin-left': isMaximized ? (sidebarOpen ? `${sidebarWidth}px` : '0px') : '0px',
          '--content-width': isMaximized ? (sidebarOpen ? `calc(100% - ${sidebarWidth}px)` : '100%') : '100%'
        }}
      >
        <div className="team-filter-container" style={{ marginBottom: "1rem" }}>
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

        {!isNameSaved ? (
          <div className="name-input-container" style={{ marginBottom: "1rem" }}>
            <div className="name-input-section">
              <input
                type="text"
                placeholder="Your name"
                value={name}
                onChange={(e) => setName(e.target.value)}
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
              <button className="primary" onClick={handleSaveName} disabled={isDuplicateName}>
                Save name
              </button>
            </div>
            {isDuplicateName && (
              <div className="duplicate-name-warning">
                This name is already used by another team member. Please choose a different name.
              </div>
            )}
          </div>
        ) : (
          <div className="name-section-container" style={{ marginBottom: "1rem" }}>
            <div className="name-display-row">
              <p><strong>Name:</strong> {name}</p>
              <p><strong>Team:</strong> {team || '—'}</p>
              <button className="secondary" onClick={handleEditNameTeam}>Edit Name/Team</button>
            </div>
          </div>
        )}


        <div className="action-buttons" style={{ marginBottom: "2rem", display: "flex", flexDirection: "column", alignItems: "center", gap: "1rem" }}>
          <div className="button-row-container" style={{ display: "flex", gap: "1rem", alignItems: "center" }}>
            <button 
              className="primary" 
              style={{ 
                backgroundColor: "green", 
                minWidth: "140px", 
                height: "40px",
                padding: "0.6rem 1rem",
                whiteSpace: "nowrap"
              }} 
              onClick={() => saveStatus('yes')}
            >
              Office
            </button>
            <button 
              className="primary" 
              style={{ 
                backgroundColor: "red", 
                minWidth: "140px", 
                height: "40px",
                padding: "0.6rem 1rem",
                whiteSpace: "nowrap"
              }} 
              onClick={() => saveStatus('no')}
            >
              Home Office
            </button>
          </div>
          <div className="button-row-container" style={{ display: "flex", justifyContent: "center" }}>
            <button 
              className="primary" 
              style={{ 
                backgroundColor: "orange", 
                minWidth: "140px", 
                height: "40px",
                padding: "0.6rem 1rem"
              }} 
              onClick={() => saveStatus('undecided')}
            >
              Not Sure Yet
            </button>
          </div>
        </div>

        {notificationSummary && (
          <div className="notification-summary" style={{ whiteSpace: "pre-line", color: "#2e7d32", textAlign: "center" }}>
            {notificationSummary}
          </div>
        )}

        <div style={{ marginBottom: "2rem" }}>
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
                    <label style={{ fontSize: "0.85rem", minWidth: "60px", color: "#666" }}>
                      HH:MM
                    </label>
                    <div className="time-picker-container" style={{ display: 'flex', gap: '5px', alignItems: 'center' }}>
                      <select
                        value={n.time ? n.time.split(':')[0] : ''}
                        onChange={(e) => {
                          const newNotifications = [...notifications];
                          const currentMinutes = n.time ? n.time.split(':')[1] || '00' : '00';
                          newNotifications[index].time = `${e.target.value.padStart(2, '0')}:${currentMinutes}`;
                          setNotifications(newNotifications);
                        }}
                        style={{ 
                          fontFamily: 'monospace',
                          fontSize: '0.9rem',
                          padding: '4px 8px',
                          border: '1px solid #ccc',
                          borderRadius: '4px',
                          width: '60px'
                        }}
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
                        style={{ 
                          fontFamily: 'monospace',
                          fontSize: '0.9rem',
                          padding: '4px 8px',
                          border: '1px solid #ccc',
                          borderRadius: '4px',
                          width: '60px'
                        }}
                      >
                        <option value="" disabled>MM</option>
                        {Array.from({ length: 60 }, (_, i) => (
                          <option key={i} value={i.toString().padStart(2, '0')}>
                            {i.toString().padStart(2, '0')}
                          </option>
                        ))}
                      </select>
                      <span style={{ fontSize: '1.1rem', color: '#666', marginLeft: '5px' }}>🕐</span>
                    </div>
                    <span style={{ fontSize: "0.85rem", minWidth: "30px" }}>Zile:</span>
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
                    <button
                      className="danger"
                      onClick={() => deleteNotification(index)}
                      title="Delete notification"
                      style={{ fontSize: "1rem", minWidth: "30px" }}
                    >
                      ❌
                    </button>
                  </div>
                </div>
              ))}
              <div style={{ textAlign: "center", marginTop: "1rem" }}>
                <button className="primary" onClick={addNotification}>
                  + Add notification
                </button>
              </div>
            </div>
          )}
        </div>

        {statusMessage && (
          <div className="status-message" style={{ color: statusColor, marginTop: '10px', textAlign: 'center' }}>
            {statusMessage}
          </div>
        )}

        <StatusGrid 
          statuses={statuses}
          tomorrowDate={tomorrow}
          nextWorkingDayName={nextWorkDay}
          members={members}
          selectedTeam={selectedTeamFilter}
          selectedTeamsMulti={selectedTeamsMulti}
        />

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
