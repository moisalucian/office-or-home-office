const { app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeTheme, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { exec } = require('child_process');
const https = require('https');
const os = require('os');

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (win && !win.isDestroyed()) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
  });
}

// Helper function to safely send IPC messages to window
function safeWindowSend(window, channel, data) {
  if (window && !window.isDestroyed() && window.webContents && !window.webContents.isDestroyed()) {
    try {
      window.webContents.send(channel, data);
    } catch (error) {
      console.error(`Error sending IPC message to ${channel}:`, error);
    }
  }
}

// Update install timeout constant (10 minutes)
const UPDATE_INSTALL_TIMEOUT = 10 * 60 * 1000; // 10 minutes

// Global download tracking for cancellation
let currentDownload = null;

const isHiddenLaunch = process.argv.includes('--hidden');
const isShowAfterUpdate = process.argv.includes('--show-after-update');

let popupWindowRef = null;
let sidebarWindowRef = null;
let plannerWindowRef = null;
let teamPlannerWindowRef = null;
let tray = null;
let win;
let windowState = { maximized: false, sidebarWasOpen: false, plannerWasOpen: false }; // Track window state for tray double-click

const DEV_RENDERER_URL = 'http://localhost:5173';
const ALLOWED_EXTERNAL_HOSTS = new Set(['github.com']);

function isAllowedAppUrl(url) {
  try {
    const parsed = new URL(url);
    if (process.env.NODE_ENV === 'development') {
      return parsed.origin === DEV_RENDERER_URL;
    }
    if (parsed.protocol !== 'file:') return false;
    const resolved = path.resolve(decodeURIComponent(parsed.pathname).replace(/^\/([A-Za-z]:)/, '$1'));
    const electronRoot = path.resolve(__dirname);
    return resolved === path.join(electronRoot, 'dist', 'index.html')
      || resolved === path.join(electronRoot, 'popup.html');
  } catch {
    return false;
  }
}

function isAllowedExternalUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || !ALLOWED_EXTERNAL_HOSTS.has(parsed.hostname)) {
      return false;
    }
    return parsed.pathname === '/moisalucian/office-or-home-office/releases/latest'
      || /^\/moisalucian\/office-or-home-office\/releases\/download\/v[^/]+\/[^/]+$/.test(parsed.pathname);
  } catch {
    return false;
  }
}

function secureBrowserWindow(browserWindow) {
  browserWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      shell.openExternal(url).catch((error) => {
        console.error('Could not open external URL:', error);
      });
    }
    return { action: 'deny' };
  });
  browserWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAllowedAppUrl(url)) event.preventDefault();
  });
}

// Simple settings storage using JSON file
const settingsPath = path.join(app.getPath('userData'), 'settings.json');

function getSettings() {
  try {
    if (fs.existsSync(settingsPath)) {
      return JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    }
  } catch (error) {
    // Silently handle errors and return empty settings
  }
  return {}; // Return empty object if file doesn't exist or error
}

function saveSetting(key, value) {
  try {
    const settings = getSettings();
    settings[key] = value;
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch (error) {
    // Silently handle errors
  }
}

// Auto-update functionality (CUSTOM SYSTEM)


async function downloadFile(url, dest, win, expectedSha256 = null) {
  return new Promise((resolve, reject) => {
    const requestUrl = new URL(url);
    if (requestUrl.protocol !== 'https:') {
      reject(new Error('Update downloads must use HTTPS'));
      return;
    }
    // Clean up any previous file
    try { if (fs.existsSync(dest)) fs.unlinkSync(dest); } catch (e) {}

    const tempDest = dest + '.download';
    try { if (fs.existsSync(tempDest)) fs.unlinkSync(tempDest); } catch (e) {}

    let downloadError = null;
    let total = 0;
    let downloaded = 0;
    let cancelled = false;

    const request = https.get(url, (response) => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        // Handle redirect
        response.resume();
        const redirectUrl = new URL(response.headers.location, url).toString();
        return downloadFile(redirectUrl, dest, win, expectedSha256).then(resolve).catch(reject);
      }
      if (response.statusCode !== 200) {
        reject(new Error(`Failed to download: HTTP Status ${response.statusCode}`));
        return;
      }

      const file = fs.createWriteStream(tempDest);
      total = parseInt(response.headers['content-length'], 10) || 0;

      // Store download context for cancellation
      currentDownload = {
        request,
        response,
        file,
        tempDest,
        cancel: () => {
          cancelled = true;
          request.destroy();
          response.destroy();
          file.destroy();
          try { fs.unlinkSync(tempDest); } catch (e) {}
          reject(new Error('Download cancelled by user'));
        }
      };

      response.on('data', (chunk) => {
        if (cancelled) return;
        
        downloaded += chunk.length;
        if (win && win.webContents) {
          const downloadedMB = (downloaded / 1024 / 1024).toFixed(1);
          const totalMB = total ? (total / 1024 / 1024).toFixed(1) : '?';
          safeWindowSend(win, 'update-download-progress', {
            percent: total ? Math.round((downloaded / total) * 100) : 0,
            downloaded: downloadedMB,
            total: totalMB
          });
        }
      });

      response.pipe(file);

      file.on('error', (err) => {
        downloadError = err;
        currentDownload = null;
        try { fs.unlinkSync(tempDest); } catch (e) {}
        reject(err);
      });

      file.on('finish', () => {
        file.close((closeErr) => {
          if (closeErr) {
            try { fs.unlinkSync(tempDest); } catch (e) {}
            reject(closeErr);
            return;
          }
          fs.stat(tempDest, (statErr, stats) => {
            if (statErr) {
              try { fs.unlinkSync(tempDest); } catch (e) {}
              reject(statErr);
              return;
            }
            if (total && stats.size !== total) {
              try { fs.unlinkSync(tempDest); } catch (e) {}
              reject(new Error(`Downloaded file size mismatch. Expected ${total}, got ${stats.size}.`));
              return;
            }
            try {
              if (path.extname(dest).toLowerCase() === '.zip') {
                const AdmZip = require('adm-zip');
                const entries = new AdmZip(tempDest).getEntries();
                if (entries.length === 0) throw new Error('Downloaded ZIP is empty.');
              }
              if (expectedSha256) {
                const crypto = require('crypto');
                const actualSha256 = crypto.createHash('sha256')
                  .update(fs.readFileSync(tempDest))
                  .digest('hex');
                if (actualSha256 !== expectedSha256.toLowerCase()) {
                  throw new Error(`Downloaded file checksum mismatch. Expected ${expectedSha256}, got ${actualSha256}.`);
                }
              }
              fs.renameSync(tempDest, dest);
              currentDownload = null;
              resolve();
            } catch (zipVerifyError) {
              currentDownload = null;
              try { fs.unlinkSync(tempDest); } catch (e) {}
              reject(new Error(`Downloaded file verification failed: ${zipVerifyError.message}`));
            }
          });
        });
      });
    });

    request.on('error', (err) => {
      downloadError = err;
      currentDownload = null; // Clear download tracking
      try { fs.unlinkSync(tempDest); } catch (e) {}
      reject(err);
    });

  });
}

async function extractAndInstallUpdate(filePath, winRef, version) {
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [ExtractInstall] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  writeLog(`Starting extractAndInstallUpdate with filePath: ${filePath}, version: ${version}`);
  
  return new Promise((resolve, reject) => {
    const extractPath = path.join(os.tmpdir(), 'office-home-office-update');
    writeLog(`Extract path: ${extractPath}`);
    
    // Clean up previous extraction
    try { 
      if (fs.existsSync(extractPath)) {
        writeLog('Cleaning up previous extraction directory');
        fs.rmSync(extractPath, { recursive: true, force: true }); 
      }
    } catch (e) {
      writeLog('Error cleaning up extraction directory: ' + e);
    }

    if (path.extname(filePath) === '.exe') {
      writeLog('Detected .exe installer file');
      if (winRef && winRef.webContents) {
        safeWindowSend(winRef, 'update-install-progress', { phase: 'installing', percent: 10, message: 'Running installer...' });
      }
      writeLog(`Executing installer: "${filePath}" /S`);
      exec(`"${filePath}" /S`, (error) => {
        if (error) {
          writeLog('Installer failed: ' + error.message);
          if (winRef && winRef.webContents) {
            winRef.webContents.send('update-install-progress', { phase: 'error', percent: 100, message: `Installer failed: ${error.message}` });
          }
          reject(error);
        } else {
          writeLog('Installer completed successfully');
          if (winRef && winRef.webContents) {
            winRef.webContents.send('update-install-progress', { phase: 'installing', percent: 100, message: 'Install complete.' });
          }
          resolve();
        }
      });
    } else if (path.extname(filePath) === '.zip') {
      writeLog('Detected .zip update file');
      if (winRef && winRef.webContents) {
        winRef.webContents.send('update-install-progress', { phase: 'installing', percent: 10, message: 'Extracting update...' });
      }
      
      // Set up timeout
      let extractionTimeout = setTimeout(() => {
        writeLog(`Extraction timed out after ${UPDATE_INSTALL_TIMEOUT / 1000} seconds`);
        if (winRef && winRef.webContents) {
          winRef.webContents.send('update-install-progress', { phase: 'error', percent: 20, message: `Extraction timed out after ${UPDATE_INSTALL_TIMEOUT / 1000} seconds.` });
        }
        reject(new Error(`Extraction timed out after ${UPDATE_INSTALL_TIMEOUT / 1000} seconds`));
      }, UPDATE_INSTALL_TIMEOUT);

      (async () => {
        try {
          writeLog('Starting zip extraction');
          if (winRef && winRef.webContents) {
            winRef.webContents.send('update-install-progress', { phase: 'installing', percent: 15, message: 'Extracting files...' });
          }
          
          // Use AdmZip for better app.asar handling
          const AdmZip = require('adm-zip');
          const zip = new AdmZip(filePath);
          
          // Manual extraction to handle app.asar file properly
          const entries = zip.getEntries();
          writeLog(`Extracting ${entries.length} files`);
          let extractedCount = 0;
          
          for (const entry of entries) {
            const normalizedEntryName = path.normalize(entry.entryName);
            const resolvedEntryPath = path.resolve(extractPath, normalizedEntryName);
            if (
              path.isAbsolute(normalizedEntryName)
              || resolvedEntryPath !== extractPath
              && !resolvedEntryPath.startsWith(`${extractPath}${path.sep}`)
            ) {
              throw new Error(`Unsafe update archive path: ${entry.entryName}`);
            }
            if (!entry.isDirectory) {
              const entryPath = resolvedEntryPath;
              const entryDir = path.dirname(entryPath);
              
              // Create directory if it doesn't exist
              if (!fs.existsSync(entryDir)) {
                fs.mkdirSync(entryDir, { recursive: true });
              }
              
              const fileData = entry.getData();
              
              // Special handling for app.asar - use alternative filename to avoid "Invalid package" error
              if (entry.entryName.includes('app.asar')) {
                // For app.asar files, extract to a completely different extension to avoid Node.js package validation
                const alternativeAsarPath = entryPath.replace('app.asar', 'app.package');
                fs.writeFileSync(alternativeAsarPath, fileData, { encoding: null });
              } else {
                // Normal file extraction
                fs.writeFileSync(entryPath, fileData, { encoding: null });
              }
              
              extractedCount++;
              
              // Update progress every 1000 files to reduce log spam
              if (extractedCount % 1000 === 0) {
                const percent = 15 + Math.floor((extractedCount / entries.length) * 25);
                if (winRef && winRef.webContents) {
                  winRef.webContents.send('update-install-progress', { 
                    phase: 'installing', 
                    percent, 
                    message: `Extracted ${extractedCount}/${entries.length} files...` 
                  });
                }
              }
            } else {
              // Create directory
              const dirPath = resolvedEntryPath;
              if (!fs.existsSync(dirPath)) {
                fs.mkdirSync(dirPath, { recursive: true });
              }
            }
          }
          
          clearTimeout(extractionTimeout);
          writeLog('Extraction completed');
          if (winRef && winRef.webContents) {
            winRef.webContents.send('update-install-progress', { phase: 'installing', percent: 40, message: 'Extraction completed' });
          }
          // Debug: Check if app.asar exists after extraction
          const appAsarPath = path.join(extractPath, 'resources', 'app.asar');
          const appPackagePath = path.join(extractPath, 'resources', 'app.package');
          
          writeLog(`Checking for app.package at: ${appPackagePath}`);
          if (!fs.existsSync(appPackagePath)) {
            writeLog('ERROR: app.package missing after extraction');
            if (winRef && winRef.webContents) {
              winRef.webContents.send('update-install-progress', { phase: 'error', percent: 100, message: `app.package missing after extraction: ${appPackagePath}` });
            }
            reject(new Error(`app.package missing after extraction: ${appPackagePath}`));
            return;
          } else {
            writeLog('app.package found after extraction successfully');
            // For staging, we'll leave it as app.package and rename during startup
            writeLog('Keeping app.package filename for staged update');
          }

          // Instead of copying immediately (which fails during runtime),
          // stage the update for next restart
          writeLog('Staging update for next restart');
          if (winRef && winRef.webContents) {
            winRef.webContents.send('update-install-progress', { 
              phase: 'restart_required', 
              percent: 100, 
              message: 'Update ready - restart to apply' 
            });
          }
          
          // Store the staged update path for startup application
          const stagedUpdateInfo = {
            extractPath: extractPath,
            timestamp: Date.now(),
            version: version || 'unknown'
          };
          
          // Save staged update info to a file
          const stagedUpdateFile = path.join(app.getPath('userData'), 'staged-update.json');
          writeLog(`Saving staged update info to: ${stagedUpdateFile}`);
          fs.writeFileSync(stagedUpdateFile, JSON.stringify(stagedUpdateInfo, null, 2));
          writeLog('Staged update info saved successfully');
          
          resolve('Update staged successfully');
          return;
        } catch (err) {
          clearTimeout(extractionTimeout);
          writeLog('Extraction failed: ' + err.message);
          if (winRef && winRef.webContents) {
            winRef.webContents.send('update-install-progress', { phase: 'error', percent: 20, message: `Extraction failed: ${err.message}` });
          }
          reject(err);
        }
      })();
    } else {
      writeLog('Unsupported file format: ' + path.extname(filePath));
      if (winRef && winRef.webContents) {
        winRef.webContents.send('update-install-progress', { phase: 'error', percent: 100, message: 'Unsupported file format' });
      }
      reject(new Error('Unsupported file format'));
    }
  });
}

function copyRecursiveSync(src, dest) {
  const exists = fs.existsSync(src);
  const stats = exists && fs.statSync(src);
  const isDirectory = exists && stats.isDirectory();
  
  if (isDirectory) {
    if (!fs.existsSync(dest)) {
      fs.mkdirSync(dest);
    }
    fs.readdirSync(src).forEach((childItemName) => {
      copyRecursiveSync(path.join(src, childItemName), path.join(dest, childItemName));
    });
  } else {
    fs.copyFileSync(src, dest);
  }
}

let updateSidebarPosition; // Store reference to the listener function
let isUpdatingSidebarPosition = false; // Flag to prevent circular updates
let lastMainBounds = null; // Store last main window bounds to prevent unnecessary updates
const PANEL_GAP = 5;
const DEFAULT_NORMAL_MAIN_WIDTH = 650;
const DEFAULT_NORMAL_PANEL_WIDTH = 350;
const MIN_NORMAL_PANEL_WIDTH = 280;
let isTransitioningPanelMode = false;
let sidebarPositioningTimer = null;
let plannerPositioningTimer = null;

function getProfileLayoutKey() {
  const profile = getSettings().profile;
  if (!profile) return 'default';
  return profile.identityKey || `${profile.name || ''}__${profile.team || ''}` || 'default';
}

function getNormalWindowLayout() {
  const settings = getSettings();
  const profileLayouts = settings.windowLayouts || {};
  return profileLayouts[getProfileLayoutKey()] || {};
}

function saveNormalWindowLayout(layout) {
  const settings = getSettings();
  const profileLayouts = { ...(settings.windowLayouts || {}) };
  const key = getProfileLayoutKey();
  profileLayouts[key] = { ...(profileLayouts[key] || {}), ...layout };
  saveSetting('windowLayouts', profileLayouts);
}

function getNormalPanelWidths() {
  const layout = getNormalWindowLayout();
  return {
    sidebar: Number(layout.sidebarWidth) || DEFAULT_NORMAL_PANEL_WIDTH,
    planner: Number(layout.plannerWidth) || DEFAULT_NORMAL_PANEL_WIDTH
  };
}

function getFittedNormalBounds() {
  const display = screen.getDisplayMatching(win.getBounds());
  const workArea = display.workArea;
  const widths = getNormalPanelWidths();
  const openPanelCount = Number(windowState.sidebarWasOpen) + Number(windowState.plannerWasOpen);
  let mainWidth = openPanelCount === 2 ? DEFAULT_NORMAL_MAIN_WIDTH : Math.min(940, DEFAULT_NORMAL_MAIN_WIDTH + 290);
  let totalWidth = mainWidth + (windowState.sidebarWasOpen ? widths.sidebar : 0)
    + (windowState.plannerWasOpen ? widths.planner : 0) + (openPanelCount * PANEL_GAP);

  if (totalWidth > workArea.width) {
    const availablePanelWidth = Math.max(
      MIN_NORMAL_PANEL_WIDTH * openPanelCount,
      workArea.width - mainWidth - (openPanelCount * PANEL_GAP)
    );
    const requestedPanelWidth = widths.sidebar + widths.planner;
    if (openPanelCount === 2) {
      const scale = availablePanelWidth / requestedPanelWidth;
      widths.sidebar = Math.max(MIN_NORMAL_PANEL_WIDTH, Math.floor(widths.sidebar * scale));
      widths.planner = Math.max(MIN_NORMAL_PANEL_WIDTH, Math.floor(widths.planner * scale));
    } else if (openPanelCount === 1) {
      const panelWidth = Math.max(MIN_NORMAL_PANEL_WIDTH, availablePanelWidth);
      if (windowState.sidebarWasOpen) widths.sidebar = panelWidth;
      if (windowState.plannerWasOpen) widths.planner = panelWidth;
    }
    totalWidth = mainWidth + (windowState.sidebarWasOpen ? widths.sidebar : 0)
      + (windowState.plannerWasOpen ? widths.planner : 0) + (openPanelCount * PANEL_GAP);
    if (totalWidth > workArea.width) mainWidth -= totalWidth - workArea.width;
  }

  const height = Math.min(win.getBounds().height, workArea.height);
  return {
    main: {
      x: workArea.x + Math.max(0, Math.round(
        (workArea.width - mainWidth - (windowState.sidebarWasOpen ? widths.sidebar : 0)
          - (windowState.plannerWasOpen ? widths.planner : 0) - (openPanelCount * PANEL_GAP)) / 2
      )) + (windowState.sidebarWasOpen ? widths.sidebar + PANEL_GAP : 0),
      y: workArea.y + Math.max(0, Math.round((workArea.height - height) / 2)),
      width: mainWidth,
      height
    },
    widths
  };
}

function applyNormalWindowLayout() {
  if (!win || win.isDestroyed() || win.isMaximized()) return null;
  const layout = getFittedNormalBounds();
  win.setBounds(layout.main);
  positionSatellitePanels(layout.widths);
  return layout.widths;
}

function finishSatellitePositioningAfterEvents(sidebar, planner) {
  if (sidebar) {
    isUpdatingSidebarPosition = true;
    clearTimeout(sidebarPositioningTimer);
    sidebarPositioningTimer = setTimeout(() => {
      isUpdatingSidebarPosition = false;
    }, 100);
  }
  if (planner) {
    isUpdatingPlannerPosition = true;
    clearTimeout(plannerPositioningTimer);
    plannerPositioningTimer = setTimeout(() => {
      isUpdatingPlannerPosition = false;
    }, 100);
  }
}

function positionSatellitePanels(widthsOverride = null) {
  if (!win || win.isDestroyed() || win.isMaximized()) return;
  const bounds = win.getBounds();
  const widths = widthsOverride || getNormalPanelWidths();
  lastMainBounds = { ...bounds };
  lastMainBoundsForPlanner = { ...bounds };
  const hasSidebar = Boolean(sidebarWindowRef && !sidebarWindowRef.isDestroyed());
  const hasPlanner = Boolean(plannerWindowRef && !plannerWindowRef.isDestroyed());
  finishSatellitePositioningAfterEvents(hasSidebar, hasPlanner);

  if (hasSidebar) {
    sidebarWindowRef.setBounds({
      x: bounds.x - widths.sidebar - PANEL_GAP,
      y: bounds.y,
      width: widths.sidebar,
      height: bounds.height
    });
  }
  if (hasPlanner) {
    plannerWindowRef.setBounds({
      x: bounds.x + bounds.width + PANEL_GAP,
      y: bounds.y,
      width: widths.planner,
      height: bounds.height
    });
  }
}

function restoreVisibleSatellitePanels() {
  if (!win || win.isDestroyed() || win.isMaximized() || !win.isVisible()) return;
  applyPanelState({
    sidebar: windowState.sidebarWasOpen,
    planner: windowState.plannerWasOpen
  });
}

function createSidebarWindow(shouldShow = false) {
  if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) {
    return; // Already exists
  }

  // Don't create sidebar if main window is being destroyed
  if (!win || win.isDestroyed()) {
    return;
  }

  const mainBounds = win.getBounds();
  const panelWidths = getNormalPanelWidths();
  
  sidebarWindowRef = new BrowserWindow({
    width: panelWidths.sidebar,
    height: mainBounds.height,
    x: mainBounds.x - panelWidths.sidebar - PANEL_GAP,
    y: mainBounds.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    minWidth: MIN_NORMAL_PANEL_WIDTH,
    maxWidth: 650,
    alwaysOnTop: false,
    skipTaskbar: true,
    parent: win, // Make it a child of main window
    show: false, // Start hidden, show when ready
    backgroundColor: '#00000000', // Fully transparent background
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  secureBrowserWindow(sidebarWindowRef);
  sidebarWindowRef.on('resized', () => {
    if (!sidebarWindowRef || sidebarWindowRef.isDestroyed() || isUpdatingSidebarPosition) return;
    const bounds = sidebarWindowRef.getBounds();
    const width = Math.max(MIN_NORMAL_PANEL_WIDTH, Math.min(650, bounds.width));
    saveNormalWindowLayout({ sidebarWidth: width });
    if (win && !win.isDestroyed() && !win.isMaximized()) {
      positionSatellitePanels();
    }
  });

  // Load the sidebar content and show when ready
  if (process.env.NODE_ENV === 'development') {
    sidebarWindowRef.loadURL('http://localhost:5173#sidebar');
    // Show immediately after DOM is ready to reduce perceived loading time
    sidebarWindowRef.webContents.once('dom-ready', () => {
      if (
        shouldShow
        && sidebarWindowRef
        && !sidebarWindowRef.isDestroyed()
        && win
        && win.isVisible()
        && !win.isMaximized()
      ) {
        sidebarWindowRef.show();
      }
    });
  } else {
    // For production builds - React files are in electron/dist (committed)
    const indexPath = path.join(__dirname, 'dist', 'index.html');
    
    if (fs.existsSync(indexPath)) {
      sidebarWindowRef.loadFile(indexPath, { hash: 'sidebar' });
      // Show when ready in production too
      sidebarWindowRef.webContents.once('dom-ready', () => {
        if (
          shouldShow
          && sidebarWindowRef
          && !sidebarWindowRef.isDestroyed()
          && win
          && win.isVisible()
          && !win.isMaximized()
        ) {
          sidebarWindowRef.show();
        }
      });
    } else {
      console.error('Index.html not found for sidebar at:', indexPath);
    }
  }

  // Remove previous listeners if they exist
  if (updateSidebarPosition) {
    win.removeListener('move', updateSidebarPosition);
    win.removeListener('resize', updateSidebarPosition);
  }

  // Track main window position changes
  updateSidebarPosition = () => {
    if (isUpdatingSidebarPosition) return; // Prevent circular updates
    
    if (sidebarWindowRef && !sidebarWindowRef.isDestroyed() && win && !win.isDestroyed()) {
      const mainBounds = win.getBounds();
      
      // Only update if bounds actually changed significantly AND we're not in a positioning operation
      if (lastMainBounds && 
          Math.abs(mainBounds.x - lastMainBounds.x) < 3 &&
          Math.abs(mainBounds.y - lastMainBounds.y) < 3 &&
          Math.abs(mainBounds.width - lastMainBounds.width) < 3 &&
          Math.abs(mainBounds.height - lastMainBounds.height) < 3) {
        return; // No significant change, skip update
      }
      
      // Prevent any updates during positioning
      isUpdatingSidebarPosition = true;
      
      // Double-check bounds didn't change during the flag set
      const currentBounds = win.getBounds();
      if (Math.abs(mainBounds.width - currentBounds.width) > 1 || 
          Math.abs(mainBounds.height - currentBounds.height) > 1) {
        isUpdatingSidebarPosition = false;
        return; // Window size changed during our check, abort
      }
      
      lastMainBounds = { ...mainBounds }; // Store current bounds
      
      sidebarWindowRef.setBounds({
        x: mainBounds.x - getNormalPanelWidths().sidebar - PANEL_GAP,
        y: mainBounds.y,
        width: getNormalPanelWidths().sidebar,
        height: mainBounds.height
      });
      
      finishSatellitePositioningAfterEvents(true, false);
    }
  };

  win.on('move', updateSidebarPosition);
  win.on('resize', updateSidebarPosition);

  // Make sidebar window dragging move the main window instead
  // This allows them to move together as a unit
  sidebarWindowRef.on('move', () => {
    if (isUpdatingSidebarPosition) return; // Prevent circular updates from updateSidebarPosition
    
    if (sidebarWindowRef && !sidebarWindowRef.isDestroyed() && win && !win.isDestroyed()) {
      const sidebarBounds = sidebarWindowRef.getBounds();
      const expectedMainX = sidebarBounds.x + sidebarBounds.width + PANEL_GAP;
      const mainBounds = win.getBounds();
      
      // Only move main window if the sidebar was actually dragged by user
      // (not moved programmatically by updateSidebarPosition)
      if (Math.abs(mainBounds.x - expectedMainX) > 5) {
        isUpdatingSidebarPosition = true; // Prevent the move from triggering updateSidebarPosition
        win.setBounds({
          x: expectedMainX,
          y: sidebarBounds.y,
          width: mainBounds.width,
          height: mainBounds.height
        });
        finishSatellitePositioningAfterEvents(true, false);
      }
    }
  });

  sidebarWindowRef.on('closed', () => {
    // Clean up listeners when sidebar window is closed
    if (updateSidebarPosition) {
      win.removeListener('move', updateSidebarPosition);
      win.removeListener('resize', updateSidebarPosition);
      updateSidebarPosition = null;
    }
    
    sidebarWindowRef = null;
    // Notify main window that sidebar was closed ONLY if main window still exists and is not being destroyed
    if (win && !win.isDestroyed() && win.webContents && !win.webContents.isDestroyed()) {
      win.webContents.send('sidebar-window-closed');
    }
  });
}

let updatePlannerPosition;
let isUpdatingPlannerPosition = false;
let lastMainBoundsForPlanner = null;

function createPlannerWindow(shouldShow = false) {
  if (plannerWindowRef && !plannerWindowRef.isDestroyed()) {
    return;
  }

  if (!win || win.isDestroyed()) {
    return;
  }

  const mainBounds = win.getBounds();
  const panelWidths = getNormalPanelWidths();
  plannerWindowRef = new BrowserWindow({
    width: panelWidths.planner,
    height: mainBounds.height,
    x: mainBounds.x + mainBounds.width + PANEL_GAP,
    y: mainBounds.y,
    frame: false,
    transparent: true,
    hasShadow: false,
    resizable: true,
    minWidth: MIN_NORMAL_PANEL_WIDTH,
    maxWidth: 650,
    alwaysOnTop: false,
    skipTaskbar: true,
    parent: win,
    show: false,
    backgroundColor: '#00000000',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  secureBrowserWindow(plannerWindowRef);
  plannerWindowRef.on('resized', () => {
    if (!plannerWindowRef || plannerWindowRef.isDestroyed() || isUpdatingPlannerPosition) return;
    const bounds = plannerWindowRef.getBounds();
    const width = Math.max(MIN_NORMAL_PANEL_WIDTH, Math.min(650, bounds.width));
    saveNormalWindowLayout({ plannerWidth: width });
    if (win && !win.isDestroyed() && !win.isMaximized()) {
      positionSatellitePanels();
    }
  });

  const showWhenReady = () => {
    if (
      shouldShow
      && plannerWindowRef
      && !plannerWindowRef.isDestroyed()
      && win
      && win.isVisible()
      && !win.isMaximized()
    ) {
      plannerWindowRef.show();
    }
  };

  if (process.env.NODE_ENV === 'development') {
    plannerWindowRef.loadURL('http://localhost:5173#planner');
    plannerWindowRef.webContents.once('dom-ready', showWhenReady);
  } else {
    const indexPath = path.join(__dirname, 'dist', 'index.html');
    if (fs.existsSync(indexPath)) {
      plannerWindowRef.loadFile(indexPath, { hash: 'planner' });
      plannerWindowRef.webContents.once('dom-ready', showWhenReady);
    } else {
      console.error('Index.html not found for planner at:', indexPath);
    }
  }

  if (updatePlannerPosition) {
    win.removeListener('move', updatePlannerPosition);
    win.removeListener('resize', updatePlannerPosition);
  }

  updatePlannerPosition = () => {
    if (
      isUpdatingPlannerPosition ||
      !plannerWindowRef ||
      plannerWindowRef.isDestroyed() ||
      !win ||
      win.isDestroyed()
    ) {
      return;
    }

    const bounds = win.getBounds();
    if (
      lastMainBoundsForPlanner &&
      Math.abs(bounds.x - lastMainBoundsForPlanner.x) < 3 &&
      Math.abs(bounds.y - lastMainBoundsForPlanner.y) < 3 &&
      Math.abs(bounds.width - lastMainBoundsForPlanner.width) < 3 &&
      Math.abs(bounds.height - lastMainBoundsForPlanner.height) < 3
    ) {
      return;
    }

    isUpdatingPlannerPosition = true;
    lastMainBoundsForPlanner = { ...bounds };
    plannerWindowRef.setBounds({
      x: bounds.x + bounds.width + PANEL_GAP,
      y: bounds.y,
      width: getNormalPanelWidths().planner,
      height: bounds.height,
    });
    finishSatellitePositioningAfterEvents(false, true);
  };

  win.on('move', updatePlannerPosition);
  win.on('resize', updatePlannerPosition);

  plannerWindowRef.on('move', () => {
    if (isUpdatingPlannerPosition || !plannerWindowRef || plannerWindowRef.isDestroyed() || !win || win.isDestroyed()) {
      return;
    }

    const plannerBounds = plannerWindowRef.getBounds();
    const mainBounds = win.getBounds();
    const expectedMainX = plannerBounds.x - mainBounds.width - PANEL_GAP;
    if (Math.abs(mainBounds.x - expectedMainX) > 5) {
      isUpdatingPlannerPosition = true;
      win.setBounds({
        x: expectedMainX,
        y: plannerBounds.y,
        width: mainBounds.width,
        height: mainBounds.height,
      });
      finishSatellitePositioningAfterEvents(false, true);
    }
  });

  plannerWindowRef.on('closed', () => {
    if (updatePlannerPosition && win && !win.isDestroyed()) {
      win.removeListener('move', updatePlannerPosition);
      win.removeListener('resize', updatePlannerPosition);
    }
    updatePlannerPosition = null;
    plannerWindowRef = null;
    safeWindowSend(win, 'planner-window-closed');
  });
}

function createTeamPlannerWindow(shouldShow = true) {
  if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed()) {
    if (shouldShow && win && win.isVisible()) {
      teamPlannerWindowRef.show();
      teamPlannerWindowRef.focus();
    }
    return;
  }

  if (!win || win.isDestroyed()) {
    return;
  }

  teamPlannerWindowRef = new BrowserWindow({
    parent: win,
    fullscreen: true,
    frame: false,
    autoHideMenuBar: true,
    alwaysOnTop: false,
    show: false,
    backgroundColor: '#1f1f1f',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  secureBrowserWindow(teamPlannerWindowRef);

  const loadFinished = () => {
    if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed()) {
      if (shouldShow && win && win.isVisible()) {
        teamPlannerWindowRef.show();
        teamPlannerWindowRef.focus();
      }
    }
  };

  if (process.env.NODE_ENV === 'development') {
    teamPlannerWindowRef.loadURL('http://localhost:5173#team-planner');
    teamPlannerWindowRef.webContents.once('did-finish-load', loadFinished);
  } else {
    const indexPath = path.join(__dirname, 'dist', 'index.html');
    if (fs.existsSync(indexPath)) {
      teamPlannerWindowRef.loadFile(indexPath, { hash: 'team-planner' });
      teamPlannerWindowRef.webContents.once('did-finish-load', loadFinished);
    } else {
      console.error('Index.html not found for team planner at:', indexPath);
    }
  }

  teamPlannerWindowRef.on('closed', () => {
    teamPlannerWindowRef = null;
  });
}

function createWindow(shouldShow = true, shouldMaximize = false) {
  const { bounds: displayBounds, workArea } = screen.getPrimaryDisplay();
  const screenWidth = workArea.width;
  const screenHeight = workArea.height;
  const maxHeight = Math.floor(screenHeight * 0.9);
  const initialWidth = 940;
  const initialHeight = 650;
  const initialX = workArea.x + Math.max(0, Math.round((displayBounds.width - initialWidth) / 2));
  const initialY = workArea.y + Math.max(0, Math.round((displayBounds.height - initialHeight) / 2));

  win = new BrowserWindow({
    x: initialX,
    y: initialY,
    width: initialWidth,
    height: initialHeight,
    show: false, // Always start hidden, then show explicitly
    frame: false, // Restore frameless window
    transparent: true, // Restore transparency
    resizable: true,
    autoHideMenuBar: true,
    hasShadow: false,
    backgroundColor: '#00000000', // Fully transparent background
    icon: path.join(__dirname, 'icon-white.ico'), // Set window icon (white icon for better visibility)
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  secureBrowserWindow(win);

  // Enable DevTools with F12 only when maximized
  win.webContents.on('before-input-event', (event, input) => {
    if (
      input.type === 'keyDown' &&
      input.key === 'F12' &&
      win.isMaximized()
    ) {
      win.webContents.openDevTools({ mode: 'detach' });
      event.preventDefault();
    }
  });

  if (process.env.NODE_ENV === 'development') {
    win.loadURL('http://localhost:5173');
  } else {
    // For production builds - React files are in electron/dist (committed)
    const indexPath = path.join(__dirname, 'dist', 'index.html');
    console.log('Loading from:', indexPath);
    console.log('File exists:', fs.existsSync(indexPath));
    
    if (fs.existsSync(indexPath)) {
      win.loadFile(indexPath).catch(error => {
        console.error('Failed to load file:', error);
        dialog.showErrorBox(
          'Application Load Error',
          `Cannot load application file: ${error.message}`
        );
      });
    } else {
      console.error('Index.html not found at:', indexPath);
      dialog.showErrorBox(
        'Application Load Error',
        `Cannot find application files at: ${indexPath}`
      );
    }
  }

  // Add event listeners
  win.webContents.on('dom-ready', () => {
    // DOM is ready
  });

  // Wait for content to load, then show the window
  win.webContents.once('did-finish-load', () => {
    console.log('Window content finished loading');

    if (shouldShow) {
      win.show();
      win.focus();
    }

    setTimeout(() => {
      if (shouldMaximize && win && !win.isDestroyed()) {
        win.maximize();
        windowState.maximized = true;
      }
      safeWindowSend(win, 'window-state-changed', {
        maximized: Boolean(shouldMaximize || win.isMaximized())
      });
    }, 50);
  });

  // Add error handling
  win.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('Failed to load window content:', errorCode, errorDescription);
    
    // Try to show a basic error dialog if the window fails to load
    dialog.showErrorBox(
      'Application Load Error',
      `Failed to load application content.\nError: ${errorDescription}\nCode: ${errorCode}`
    );
  });

  win.on('close', (event) => {
    if (!app.isQuiting) {
      event.preventDefault();
      
      // Save sidebar state before hiding
      windowState.sidebarWasOpen = sidebarWindowRef && !sidebarWindowRef.isDestroyed() && sidebarWindowRef.isVisible();
      windowState.plannerWasOpen = plannerWindowRef && !plannerWindowRef.isDestroyed() && plannerWindowRef.isVisible();
      
      // Hide satellite windows when main window is hidden
      if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) {
        sidebarWindowRef.hide();
      }
      if (plannerWindowRef && !plannerWindowRef.isDestroyed()) {
        plannerWindowRef.hide();
      }
      if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed()) {
        teamPlannerWindowRef.close();
      }
      
      win.hide(); // 🔒 hide instead of closing
    } else {
      // If app is actually quitting, clean up sidebar first
      if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) {
        sidebarWindowRef.destroy(); // Force destroy sidebar without trying to communicate back
        sidebarWindowRef = null;
      }
      if (plannerWindowRef && !plannerWindowRef.isDestroyed()) {
        plannerWindowRef.destroy();
        plannerWindowRef = null;
      }
      if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed()) {
        teamPlannerWindowRef.destroy();
        teamPlannerWindowRef = null;
      }
    }
  });

  const hideSatellitePanels = () => {
    if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) sidebarWindowRef.hide();
    if (plannerWindowRef && !plannerWindowRef.isDestroyed()) plannerWindowRef.hide();
  };

  // Handle window maximize/unmaximize events
  win.on('maximize', () => {
    isTransitioningPanelMode = true;
    windowState.maximized = true;
    hideSatellitePanels();
    setTimeout(() => {
      isTransitioningPanelMode = false;
    }, 120);
    
    win.setResizable(false);
    
    // Ensure window properties are maintained during maximize
    setTimeout(() => {
      if (win && !win.isDestroyed()) {
        // Refresh window properties to maintain transparency
        win.setBackgroundColor('#00000000'); // Ensure transparent background
      }
    }, 100); // Small delay to ensure window transition is complete
    
    if (win && !win.isDestroyed() && win.webContents) {
      win.webContents.send('window-state-changed', { maximized: true });
    }
  });

  win.on('unmaximize', () => {
    isTransitioningPanelMode = true;
    windowState.maximized = false;
    win.setResizable(true);
    
    // Don't do any background manipulation to avoid visual artifacts
    // The transparency should be maintained automatically
    
    if (win && !win.isDestroyed() && win.webContents) {
      win.webContents.send('window-state-changed', { maximized: false });
      setTimeout(() => {
        isTransitioningPanelMode = false;
        positionSatellitePanels();
        restoreVisibleSatellitePanels();
      }, 220);
      setTimeout(positionSatellitePanels, 420);
    }
  });

  // Listen for manual window resizing
  win.on('resize', () => {
    // Only notify if window is not maximized (we want to detect manual resizing)
    if (!win.isMaximized() && win && !win.isDestroyed() && win.webContents) {
      win.webContents.send('window-resized');
    }
  });

  win.on('minimize', () => {
    if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed()) {
      teamPlannerWindowRef.close();
    }
  });
}

function createTray() {
  tray = new Tray(path.join(__dirname, 'tray-icon.png'));

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Show',
      click: () => {
        if (win && !win.isDestroyed()) {
          win.show();
          win.focus();
          if (win.isMinimized()) win.restore();
          
          // Restore sidebar window if it was open before hiding
          setTimeout(restoreVisibleSatellitePanels, 80);
        }
      }
    },
    {
      label: 'Exit',
      click: () => {
        app.isQuiting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip('Office Or Home Office');
  tray.setContextMenu(contextMenu);

  tray.on('double-click', () => {
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
      if (win.isMinimized()) win.restore();
      
      // Restore sidebar window if it was open before hiding
      setTimeout(restoreVisibleSatellitePanels, 80);
      
      // Only send IPC message if webContents is ready
      if (win.webContents && !win.webContents.isDestroyed()) {
        win.webContents.send('get-settings-for-tray-launch');
      }
    }
  });
}

app.whenReady().then(async () => {
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [MainStartup] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  writeLog('App startup initiated');
  
  // Initialize periodic cleanup for temporary and update files
  try {
    const { schedulePeriodicCleanup } = require('../clear-update-files.js');
    
    // Schedule safe periodic cleanup every 6 hours
    // This runs in the background and won't interfere with updates
    schedulePeriodicCleanup();
    writeLog('Safe periodic cleanup scheduled successfully');
  } catch (e) {
    writeLog('Failed to initialize cleanup: ' + e.message);
  }
  
  // Clean up any old development electron entries from startup if this is a packaged app
  if (app.isPackaged) {
    writeLog('Packaged app detected, cleaning up old development startup entries...');
    try {
      // This will clean up any previous development entries
      app.setLoginItemSettings({
        openAtLogin: false,
        path: process.execPath
      });
    } catch (e) {
      writeLog('Error cleaning startup entries: ' + e.message);
    }
  }
  
  // Only apply staged updates in packaged builds (production), not in development
  let updateJustApplied = false;
  if (app.isPackaged) {
    writeLog('App is packaged, checking for staged updates...');
    updateJustApplied = await applyStagedUpdate();
    writeLog(`Staged update applied: ${updateJustApplied}`);

    
  } else {
    writeLog('App is in development mode, skipping staged update check');
  }
  
  // Get launch settings from storage to determine how to open the app
  const settings = getSettings();
  const launchInTray = settings.launchInTray || false;
  const defaultLaunchOption = settings.defaultLaunchOption || 'window';
  
  // Set default startup setting if not already configured
  const startupSetting = settings.startup !== undefined ? settings.startup : true;
  if (settings.startup === undefined) {
    saveSetting('startup', true);
  }
  
  // Apply startup setting to system (only for packaged app)
  if (app.isPackaged) {
    app.setLoginItemSettings({
      openAtLogin: startupSetting,
      path: process.execPath,
      args: ['--hidden']
    });
  }
  
  // Determine how to create the window based on settings
  // If launched with --hidden flag (from startup), respect the launchInTray setting
  // If launchInTray is false, show the window even when launched with --hidden
  // If --show-after-update flag is present, always show the window (after updates)
  const shouldShow = isShowAfterUpdate ? true : (isHiddenLaunch ? !launchInTray : true);
  const shouldMaximize = defaultLaunchOption === 'maximized';
  
  createWindow(shouldShow, shouldMaximize);
  createTray();
  
  // Pre-create satellite window for instant showing
  // Wait a bit for main window to be ready
  setTimeout(() => {
    createSidebarWindow(false);
    createPlannerWindow(false);
    createTeamPlannerWindow(false);
  }, 500);

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      const shouldShow = !launchInTray;
      const shouldMaximize = defaultLaunchOption === 'maximized';
      createWindow(shouldShow, shouldMaximize);
    }
  });
});

// 🔔 Deschidere popup
ipcMain.on('show-notification-popup', () => {
  // Play notification sound if enabled
  const settings = getSettings();
  const notificationSound = settings.notificationSound || 'none';
  
  console.log('[Popup] Settings loaded:', JSON.stringify(settings, null, 2));
  console.log('[Popup] Settings file path:', settingsPath);
  console.log('[Popup] Settings file exists:', fs.existsSync(settingsPath));
  console.log('[Popup] Notification sound setting:', notificationSound);
  
  if (notificationSound !== 'none') {
    let soundPath;
    
    if (app.isPackaged) {
      // In packaged app, sounds are in extraResources
      soundPath = path.join(process.resourcesPath, 'sounds', `${notificationSound}.wav`);
    } else {
      // In development, sounds are in electron/sounds
      soundPath = path.join(__dirname, 'sounds', `${notificationSound}.wav`);
    }
    
    console.log('[Popup] Sound path:', soundPath);
    console.log('[Popup] Sound file exists:', fs.existsSync(soundPath));
    
    if (fs.existsSync(soundPath)) {
      const command = `powershell -c "(New-Object Media.SoundPlayer '${soundPath}').PlaySync();"`;
      
      console.log('[Popup] Executing sound command:', command);
      exec(command, (error, stdout, stderr) => {
        if (error) {
          console.error('[Popup] Sound playback error:', error);
          console.error('[Popup] Sound stderr:', stderr);
          // Fallback to default player
          const altCommand = `start "" "${soundPath}"`;
          console.log('[Popup] Trying fallback command:', altCommand);
          exec(altCommand, (altError) => {
            if (altError) {
              console.error('[Popup] Fallback sound error:', altError);
            } else {
              console.log('[Popup] Fallback sound played successfully');
            }
          });
        } else {
          console.log('[Popup] Sound played successfully via PowerShell');
        }
      });
    } else {
      console.error('[Popup] Sound file not found:', soundPath);
    }
  } else {
    console.log('[Popup] No notification sound configured');
  }

  popupWindowRef = new BrowserWindow({
    width: 550,
    height: 275,
    resizable: false,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'popup-preload.js'),
    },
  });
  secureBrowserWindow(popupWindowRef);

  popupWindowRef.loadFile(path.join(__dirname, 'popup.html'));
});

// ✅ Receive response from popup
ipcMain.on('submit-status', (_, status) => {
  safeWindowSend(win, 'popup-status', status);

  if (popupWindowRef && !popupWindowRef.isDestroyed()) {
    try {
      popupWindowRef.close();
    } catch (error) {
      console.error('Error closing popup window:', error);
    }
    popupWindowRef = null;
  }
});

// ✅ Window control
ipcMain.on('minimize-window', () => {
  if (win && !win.isDestroyed() && !win.isMinimized()) {
    win.minimize();
  }
});
ipcMain.on('maximize-window', () => {
  if (win) {
    if (win.isMaximized()) {
      win.unmaximize();
      // Re-enable resizing when unmaximized
      win.setResizable(true);
      // Send event to remove fullscreen styling
      if (win && !win.isDestroyed() && win.webContents) {
        win.webContents.send('window-state-changed', { maximized: false });
      }
    } else {
      // Close sidebar window before maximizing to prevent conflicts
      if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) {
        sidebarWindowRef.hide();
      }
      if (plannerWindowRef && !plannerWindowRef.isDestroyed()) {
        plannerWindowRef.hide();
      }
      
      win.maximize();
      // Disable resizing when maximized
      win.setResizable(false);
      // Send event to apply fullscreen styling
      if (win && !win.isDestroyed() && win.webContents) {
        win.webContents.send('window-state-changed', { maximized: true });
      }
    }
  }
});
ipcMain.on('close-window', () => {
  if (win) win.close(); // will be intercepted and just hidden
});

ipcMain.on('resize-window', (_, width, height) => {
  if (win && !win.isMaximized()) {
    if (windowState.sidebarWasOpen && windowState.plannerWasOpen) {
      applyNormalWindowLayout();
      positionSatellitePanels();
      return;
    }
    win.setSize(width, height);
    // Removed win.center() to preserve user's window position
  }
});

ipcMain.on('refresh-window-background', () => {
  if (win && !win.isDestroyed()) {
    // Force refresh the window background to transparent
    win.setBackgroundColor('#00000000');
  }
});

// Get settings from main process
ipcMain.handle('get-setting', (_, key, defaultValue) => {
  const settings = getSettings();
  return settings[key] !== undefined ? settings[key] : defaultValue;
});

// ✅ Setare startup
ipcMain.on('set-startup', (_, shouldLaunchAtStartup) => {
  // Save to settings file for persistence
  saveSetting('startup', shouldLaunchAtStartup);
  
  // Apply to system startup
  if (app.isPackaged) {
    // Only set startup for packaged (built) app, not development
    app.setLoginItemSettings({
      openAtLogin: shouldLaunchAtStartup,
      path: process.execPath,
      args: ['--hidden']
    });
  } else {
    // In development, just save the setting but don't add to startup
    console.log('Development mode: startup setting saved but not applied to system');
  }
});

// Settings management with electron-store
// Handle tray launch settings
ipcMain.on('set-launch-in-tray', (_, shouldLaunchInTray) => {
  saveSetting('launchInTray', shouldLaunchInTray);
});

// Handle default launch option
ipcMain.on('set-default-launch-option', (_, option) => {
  saveSetting('defaultLaunchOption', option);
});

// Handle theme setting
ipcMain.on('set-theme', (_, theme) => {
  saveSetting('theme', theme);
  applyTheme(theme);
});

// Handle notification sound setting
ipcMain.on('set-notification-sound', (_, sound) => {
  console.log('[Settings] Received set-notification-sound:', sound);
  saveSetting('notificationSound', sound);
  console.log('[Settings] Notification sound setting saved');
  
  // Verify it was saved by reading it back
  const settings = getSettings();
  console.log('[Settings] Current notificationSound setting:', settings.notificationSound);
});

// Preview notification sound
ipcMain.on('preview-notification-sound', (_, sound) => {
  if (sound !== 'none') {
    let soundPath;
    
    if (app.isPackaged) {
      // In packaged app, sounds are in extraResources
      soundPath = path.join(process.resourcesPath, 'sounds', `${sound}.wav`);
    } else {
      // In development, sounds are in electron/sounds
      soundPath = path.join(__dirname, 'sounds', `${sound}.wav`);
    }
    
    console.log('Preview sound path:', soundPath);
    console.log('Preview sound file exists:', fs.existsSync(soundPath));
    
    if (fs.existsSync(soundPath)) {
      // Use PowerShell to play the sound
      const command = `powershell -c "(New-Object Media.SoundPlayer '${soundPath}').PlaySync();"`;
      
      exec(command, (error, stdout, stderr) => {
        if (error) {
          console.error('Preview sound error:', error);
          // Fallback to default player
          const altCommand = `start "" "${soundPath}"`;
          exec(altCommand, (altError) => {
            if (altError) {
              console.error('Alternative sound playback failed:', altError);
              // Final fallback to web audio in main window
              if (win && !win.isDestroyed()) {
                win.webContents.executeJavaScript(`
                  (function() {
                    try {
                      const existingAudio = document.getElementById('preview-audio');
                      if (existingAudio) {
                        existingAudio.remove();
                      }
                      
                      const audio = document.createElement('audio');
                      audio.id = 'preview-audio';
                      audio.volume = 1.0;
                      audio.src = 'file:///${soundPath.replace(/\\/g, '/')}';
                      document.body.appendChild(audio);
                      
                      audio.play().catch(() => {});
                      
                      audio.onended = () => {
                        audio.remove();
                      };
                      
                      setTimeout(() => {
                        if (document.getElementById('preview-audio')) {
                          document.getElementById('preview-audio').remove();
                        }
                      }, 10000);
                    } catch (err) {}
                  })();
                `).catch(() => {});
              }
            }
          });
        }
      });
    } else {
      console.error('Preview sound file not found:', soundPath);
      // Send error message to renderer only if file not found
      if (win && !win.isDestroyed() && win.webContents) {
        win.webContents.send('sound-error', `Sound file not found: ${sound}.wav`);
      }
    }
  }
});

// Get current system theme preference
ipcMain.handle('get-system-theme', () => {
  return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
});

// Get app version
ipcMain.handle('get-app-version', () => {
  return app.getVersion();
});

// Firebase configuration management
const firebaseConfigPath = path.join(app.getPath('userData'), 'firebase-config.json');

ipcMain.handle('get-firebase-config', () => {
  try {
    if (fs.existsSync(firebaseConfigPath)) {
      const configData = fs.readFileSync(firebaseConfigPath, 'utf8');
      return JSON.parse(configData);
    }
  } catch (error) {
    console.error('Error reading Firebase config:', error);
  }
  return null;
});

ipcMain.handle('save-firebase-config', (_, config) => {
  try {
    fs.writeFileSync(firebaseConfigPath, JSON.stringify(config, null, 2));
    return { success: true };
  } catch (error) {
    console.error('Error saving Firebase config:', error);
    return { success: false, error: error.message };
  }
});

ipcMain.handle('open-external-url', async (_, url) => {
  if (!isAllowedExternalUrl(url)) {
    throw new Error('External URL is not allowed');
  }
  await shell.openExternal(url);
  return true;
});

ipcMain.handle('get-local-profile', () => {
  const profile = getSettings().profile;
  return profile && profile.name && profile.team ? profile : null;
});

ipcMain.handle('save-local-profile', (_, profile) => {
  if (!profile || typeof profile.name !== 'string' || typeof profile.team !== 'string') {
    return { success: false, error: 'Invalid local profile' };
  }
  saveSetting('profile', {
    name: profile.name.trim(),
    familyName: typeof profile.familyName === 'string' ? profile.familyName.trim() : '',
    identityKey: typeof profile.identityKey === 'string' ? profile.identityKey : '',
    team: profile.team.trim()
  });
  return { success: true };
});

ipcMain.on('clear-local-profile', () => {
  saveSetting('profile', null);
});

ipcMain.on('reset-planner-width', () => {
  if (plannerWindowRef && !plannerWindowRef.isDestroyed() && win && !win.isDestroyed()) {
    positionSatellitePanels();
  }
});

// Download and install update
ipcMain.handle('download-and-install-update', async (_, downloadUrl, expectedSha256) => {
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [Download] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  try {
    writeLog(`Starting download from: ${downloadUrl}`);
    const fileName = path.basename(downloadUrl);
    const tempPath = path.join(os.tmpdir(), fileName);
    writeLog(`Download destination: ${tempPath}`);
    
    // Download the update file and send progress to renderer
    await downloadFile(downloadUrl, tempPath, win, expectedSha256);
    writeLog('Download completed successfully');
    
    // Return success without showing dialog - let the UI handle the restart prompt
    return { success: true, filePath: tempPath };
  } catch (error) {
    writeLog('Update download failed: ' + error);
    throw error;
  }
});

// Extract and install update (called from renderer after download)
ipcMain.handle('extract-and-install-update', async (_, filePath, version) => {
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [Extract] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  writeLog(`extract-and-install-update called with filePath: ${filePath}, version: ${version}`);
  try {
    await extractAndInstallUpdate(filePath, win, version);
    writeLog('Extract and install completed successfully');
    return { success: true };
  } catch (error) {
    if (win && win.webContents) {
      win.webContents.send('update-install-progress', { phase: 'error', percent: 100, message: error.message });
    }
    writeLog('Update install failed: ' + error);
    throw error;
  }
});

// Cancel update download
ipcMain.handle('cancel-update', () => {
  console.log('[Electron] Update cancellation requested');
  
  if (currentDownload) {
    console.log('[Electron] Cancelling active download...');
    currentDownload.cancel();
    return { success: true, message: 'Download cancelled' };
  } else {
    console.log('[Electron] No active download to cancel');
    return { success: false, message: 'No active download' };
  }
});

// Restart the application
ipcMain.handle('restart-app', () => {
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [Restart] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  writeLog('restart-app called');
  
  // Check if there's a staged update - if so, trigger the external updater immediately
  const stagedUpdateFile = path.join(app.getPath('userData'), 'staged-update.json');
  if (fs.existsSync(stagedUpdateFile)) {
    writeLog('Staged update detected - triggering external updater system immediately');
    
    // Ensure all windows are closed
    writeLog('Closing all windows...');
    BrowserWindow.getAllWindows().forEach(window => {
      if (!window.isDestroyed()) {
        window.close();
      }
    });
    
    // Launch external updater immediately instead of waiting for next app startup
    setTimeout(() => {
      applyStagedUpdate().then(() => {
        writeLog('External updater system initiated');
      }).catch((error) => {
        writeLog('Failed to initiate external updater: ' + error);
        // Fallback: just restart normally
        app.relaunch();
        app.exit(0);
      });
    }, 100);
  } else {
    writeLog('No staged update - performing normal restart');
    // Normal restart without updates
    setTimeout(() => {
      writeLog('Executing normal app.relaunch()');
      app.relaunch();
      writeLog('app.exit(0) called');
      app.exit(0);
    }, 100);
  }
});

// Handle update completion state
ipcMain.handle('mark-update-completed', (event, version) => {
  // Store update completion in app data
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [MarkCompleted] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  writeLog(`mark-update-completed called with version: ${version}`);
  
  const userDataPath = app.getPath('userData');
  const updateStateFile = path.join(userDataPath, 'update-state.json');
  
  writeLog(`Writing update state to: ${updateStateFile}`);
  
  const updateState = {
    completed: true,
    version: version,
    timestamp: Date.now()
  };
  
  try {
    fs.writeFileSync(updateStateFile, JSON.stringify(updateState, null, 2));
    writeLog('Update state saved successfully');
  } catch (error) {
    writeLog('Failed to save update state: ' + error);
  }
});

// Apply staged update on startup
async function applyStagedUpdate() {
  const stagedUpdateFile = path.join(app.getPath('userData'), 'staged-update.json');
  const updateStateFile = path.join(app.getPath('userData'), 'update-state.json');
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [MainProcess] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  try {
    writeLog('applyStagedUpdate called');
    if (!fs.existsSync(stagedUpdateFile)) {
      writeLog('No staged update file found.');
      return false;
    }
    
    let stagedUpdateInfo;
    try {
      stagedUpdateInfo = JSON.parse(fs.readFileSync(stagedUpdateFile, 'utf8'));
    } catch (error) {
      writeLog('Failed to parse staged update file: ' + error);
      // Remove corrupted file
      try {
        fs.unlinkSync(stagedUpdateFile);
        writeLog('Removed corrupted staged update file');
      } catch (e) {
        writeLog('Failed to remove corrupted staged update file: ' + e);
      }
      return false;
    }
    
    // Prevent infinite loops by checking attempt count
    const maxAttempts = 3;
    const attemptCount = stagedUpdateInfo.attemptCount || 0;
    
    if (attemptCount >= maxAttempts) {
      writeLog(`Update attempt limit reached (${attemptCount}), cleaning up to prevent infinite loop`);
      try {
        fs.unlinkSync(stagedUpdateFile);
        writeLog('Successfully removed staged update file after max attempts');
      } catch (e) {
        writeLog('Failed to remove staged update file after max attempts: ' + e);
      }
      return false;
    }
    
    // Increment attempt count and save back
    stagedUpdateInfo.attemptCount = attemptCount + 1;
    try {
      fs.writeFileSync(stagedUpdateFile, JSON.stringify(stagedUpdateInfo, null, 2));
      writeLog(`Incremented attempt count to ${stagedUpdateInfo.attemptCount}`);
    } catch (e) {
      writeLog('Failed to update attempt count: ' + e);
    }
    
    const extractPath = stagedUpdateInfo.extractPath;
    writeLog(`Found staged update for version ${stagedUpdateInfo.version}, extractPath: ${extractPath}`);
    
    if (!fs.existsSync(extractPath)) {
      writeLog('Extract path missing, cleaning up staged update file.');
      try {
        fs.unlinkSync(stagedUpdateFile);
        writeLog('Successfully removed stale staged update file');
      } catch (e) {
        writeLog('Failed to remove stale staged update file: ' + e);
      }
      return false;
    }
    
    // Don't try to copy files while app is running - let the external updater handle it
    writeLog('Staged update found, creating restart script');
    
    // Launch restart script that will use updater.js to apply the update
    writeLog('Starting restart script creation and execution...');
    
    // Create the updater.js script info for the batch script to use
    const updaterInfo = {
      extractPath: extractPath,
      version: stagedUpdateInfo.version,
      appPath: app.isPackaged ? path.dirname(process.execPath) : app.getAppPath()
    };
    
    // Save updater info for the external script
    const updaterInfoFile = path.join(app.getPath('userData'), 'updater-info.json');
    fs.writeFileSync(updaterInfoFile, JSON.stringify(updaterInfo, null, 2));
    writeLog(`Updater info saved to: ${updaterInfoFile}`);
    
    // Instead of relaunching here, launch a batch script that waits for this process to exit, applies the update, and then relaunches the app
    setTimeout(() => {
      writeLog('Closing all windows before update...');
      BrowserWindow.getAllWindows().forEach(win => win.destroy());
      const { exec } = require('child_process');
      
      // Use the updater.js from the extracted update instead of the packaged one
      let updaterScriptPath = path.join(extractPath, 'resources', 'app.package', 'electron', 'updater.js');
      writeLog(`Using updater script from: ${updaterScriptPath}`);
      
      // Verify the updater script exists
      if (!fs.existsSync(updaterScriptPath)) {
        writeLog('ERROR: updater.js not found in extracted update, falling back to current version');
        const fallbackUpdaterPath = path.join(__dirname, 'updater.js');
        if (fs.existsSync(fallbackUpdaterPath)) {
          writeLog(`Using fallback updater: ${fallbackUpdaterPath}`);
          // Copy the current updater.js to temp location
          const tempUpdaterPath = path.join(os.tmpdir(), 'updater.js');
          fs.copyFileSync(fallbackUpdaterPath, tempUpdaterPath);
          writeLog(`Copied updater to temp location: ${tempUpdaterPath}`);
          updaterScriptPath = tempUpdaterPath;
        } else {
          writeLog('ERROR: No updater script found anywhere, cleaning up and aborting');
          try { 
            if (fs.existsSync(stagedUpdateFile)) fs.unlinkSync(stagedUpdateFile); 
            writeLog('Cleaned up staged update file due to missing updater script');
          } catch (e) { 
            writeLog('Failed to clean up staged update file due to missing updater script: ' + e); 
          }
          return false;
        }
      }
      
      const tempScriptPath = path.join(os.tmpdir(), 'update-and-restart.bat');
      const exeName = path.basename(process.execPath);
      const exePath = process.execPath;
      const updaterScript = updaterScriptPath;
      
      const batchScript = `@echo off
setlocal enabledelayedexpansion
set "LOGFILE=%TEMP%\\update-log.txt"
if not exist "%TEMP%" mkdir "%TEMP%"
echo [%date% %time%] Batch script started. >> "%LOGFILE%"

set "EXE_NAME=${exeName}"
set "EXE_PATH=${exePath}"
set "UPDATER=${updaterScript}"

echo [%date% %time%] Waiting for process to exit... >> "%LOGFILE%"

:waitloop
tasklist /FI "IMAGENAME eq !EXE_NAME!" | find /I "!EXE_NAME!" >nul 2>&1
if not errorlevel 1 (
  timeout /t 1 >nul 2>&1
  goto waitloop
)

echo [%date% %time%] Process exited. Waiting extra 2 seconds for file locks... >> "%LOGFILE%"
timeout /t 2 >nul 2>&1

echo [%date% %time%] Running updater.js... >> "%LOGFILE%"
set "ELECTRON_RUN_AS_NODE=1"
"!EXE_PATH!" "!UPDATER!" >> "%LOGFILE%" 2>&1
if errorlevel 1 (
  echo [%date% %time%] ERROR running updater.js >> "%LOGFILE%"
  start "" "!EXE_PATH!" --show-after-update
  exit /b 1
)
set "ELECTRON_RUN_AS_NODE="

echo [%date% %time%] Relaunching app detached... >> "%LOGFILE%"
start "" "!EXE_PATH!" --show-after-update

echo [%date% %time%] Batch script finished. >> "%LOGFILE%"
timeout /t 1 >nul 2>&1
endlocal
del "%~f0" 2>nul
exit`;
      try {
        writeLog(`Writing batch script to: ${tempScriptPath}`);
        fs.writeFileSync(tempScriptPath, batchScript);
        writeLog('Created update-and-restart script, executing...');
        exec(`cmd /c start /b "" "${tempScriptPath}"`, (error) => {
          if (error) {
            writeLog('Failed to execute update-and-restart script: ' + error);
            // Clean up staged update to prevent infinite loop
            try { 
              if (fs.existsSync(stagedUpdateFile)) fs.unlinkSync(stagedUpdateFile); 
              writeLog('Cleaned up staged update file due to batch script failure');
            } catch (e) { 
              writeLog('Failed to clean up staged update file: ' + e); 
            }
            if (tray && tray.displayBalloon) {
              tray.displayBalloon({
                title: 'Update Complete',
                content: 'Please restart the app manually to load the new version.'
              });
            }
          } else {
            writeLog('Batch script launched successfully');
          }
          setTimeout(() => {
            writeLog('Main process exiting now...');
            process.exit(0);
          }, 1000);
        });
      } catch (error) {
        writeLog('Failed to create update-and-restart script: ' + error);
        // Clean up staged update to prevent infinite loop
        try { 
          if (fs.existsSync(stagedUpdateFile)) fs.unlinkSync(stagedUpdateFile); 
          writeLog('Cleaned up staged update file due to script creation failure');
        } catch (e) { 
          writeLog('Failed to clean up staged update file: ' + e); 
        }
        if (tray && tray.displayBalloon) {
          tray.displayBalloon({
            title: 'Update Complete',
            content: 'Please restart the app manually to load the new version.'
          });
        }
        setTimeout(() => {
          writeLog('Main process exiting after error...');
          process.exit(0);
        }, 2000);
      }
    }, 3000);
    return true;
  } catch (error) {
    writeLog('Failed to apply staged update: ' + error);
    try { fs.unlinkSync(stagedUpdateFile); } catch (e) { writeLog('Failed to remove stagedUpdateFile after error: ' + e); }
    try { fs.unlinkSync(updateStateFile); } catch (e) { writeLog('Failed to remove updateStateFile after error: ' + e); }
    return false;
  }
}

// Check if app was restarted after update
ipcMain.handle('check-update-state', () => {
  const fs = require('fs');
  const path = require('path');
  const os = require('os');
  
  const logFile = path.join(os.tmpdir(), 'update-log.txt');
  
  function writeLog(msg) {
    const line = `[${new Date().toISOString()}] [CheckState] ${msg}`;
    try {
      fs.appendFileSync(logFile, line + '\n');
    } catch (e) {
      console.error('Failed to write to update-log.txt:', e);
    }
    console.log(line);
  }

  const userDataPath = app.getPath('userData');
  const updateStateFile = path.join(userDataPath, 'update-state.json');
  
  try {
    if (fs.existsSync(updateStateFile)) {
      const updateState = JSON.parse(fs.readFileSync(updateStateFile, 'utf8'));
      writeLog(`Found update state: ${JSON.stringify(updateState, null, 2)}`);
      // Clear the state file after reading
      fs.unlinkSync(updateStateFile);
      return updateState;
    } else {
      // No log needed for normal case when no update state exists
    }
  } catch (error) {
    writeLog('Failed to read update state: ' + error);
  }
  
  return null;
});

// Clear update progress on app restart
ipcMain.handle('clear-update-progress', () => {
  // This will be called on app startup to ensure clean state
  return true;
});

// Apply theme based on setting
function applyTheme(themeSetting) {
  switch (themeSetting) {
    case 'dark':
      nativeTheme.themeSource = 'dark';
      break;
    case 'light':
      nativeTheme.themeSource = 'light';
      break;
    case 'system':
    default:
      nativeTheme.themeSource = 'system';
      break;
  }
  
  // Send theme update to main window
  if (win && !win.isDestroyed() && win.webContents) {
    const currentTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    win.webContents.send('theme-changed', currentTheme);
  }
  
  // Send theme update to sidebar window
  if (sidebarWindowRef && !sidebarWindowRef.isDestroyed() && sidebarWindowRef.webContents) {
    const currentTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    sidebarWindowRef.webContents.send('theme-changed', currentTheme);
  }
  if (plannerWindowRef && !plannerWindowRef.isDestroyed() && plannerWindowRef.webContents) {
    const currentTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    plannerWindowRef.webContents.send('theme-changed', currentTheme);
  }
  if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed() && teamPlannerWindowRef.webContents) {
    const currentTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    teamPlannerWindowRef.webContents.send('theme-changed', currentTheme);
  }
}

nativeTheme.on('updated', () => {
  if (getSettings().theme !== 'system') return;
  const currentTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
  [win, sidebarWindowRef, plannerWindowRef, teamPlannerWindowRef].forEach((target) => {
    safeWindowSend(target, 'theme-changed', currentTheme);
  });
});

// Handle tray double-click with proper settings
ipcMain.on('tray-launch-settings', (_, settings) => {
  const { defaultLaunchOption } = settings;
  
  if (win) {
    win.show();
    
    // Preserve current window state when restoring from tray
    if (windowState.maximized) {
      // Window was maximized before going to tray - restore as maximized
      if (!win.isMaximized()) {
        win.maximize();
      }
    } else {
      // Window was in window mode before going to tray - restore as windowed
      if (win.isMaximized()) {
        win.unmaximize();
      }
    }
  }
});

// Sidebar window management
ipcMain.on('toggle-sidebar-window', (_, show) => {
  windowState.sidebarWasOpen = Boolean(show);
  if (show) {
    // Create if doesn't exist, otherwise just show
    if (!sidebarWindowRef || sidebarWindowRef.isDestroyed()) {
      createSidebarWindow(true);
    }
    
    if (
      sidebarWindowRef
      && !sidebarWindowRef.isDestroyed()
      && win
      && win.isVisible()
      && !win.isMaximized()
    ) {
      // Update position before showing
      positionSatellitePanels();
      sidebarWindowRef.show();
    }
  } else {
    if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) {
      sidebarWindowRef.hide(); // Hide instead of closing
    }
  }
});

// Refresh activity logs in sidebar window
ipcMain.on('refresh-sidebar-activity-logs', () => {
  if (sidebarWindowRef && !sidebarWindowRef.isDestroyed() && sidebarWindowRef.webContents) {
    sidebarWindowRef.webContents.send('refresh-activity-logs');
  }
});

ipcMain.on('toggle-planner-window', (_, show) => {
  windowState.plannerWasOpen = Boolean(show);
  if (show) {
    if (!plannerWindowRef || plannerWindowRef.isDestroyed()) {
      createPlannerWindow(true);
    }

    if (
      plannerWindowRef
      && !plannerWindowRef.isDestroyed()
      && win
      && win.isVisible()
      && !win.isMaximized()
    ) {
      positionSatellitePanels();
      plannerWindowRef.show();
    }
  } else if (plannerWindowRef && !plannerWindowRef.isDestroyed()) {
    plannerWindowRef.hide();
  }
});

function applyPanelState(state) {
  windowState.sidebarWasOpen = Boolean(state?.sidebar);
  windowState.plannerWasOpen = Boolean(state?.planner);
  if (!win || win.isDestroyed() || !win.isVisible()) return;

  if (win.isMaximized()) {
    if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) sidebarWindowRef.hide();
    if (plannerWindowRef && !plannerWindowRef.isDestroyed()) plannerWindowRef.hide();
    return;
  }

  if (windowState.sidebarWasOpen && windowState.plannerWasOpen) {
    applyNormalWindowLayout();
  }
  positionSatellitePanels();
  if (windowState.sidebarWasOpen) {
    if (!sidebarWindowRef || sidebarWindowRef.isDestroyed()) createSidebarWindow(false);
    positionSatellitePanels();
    sidebarWindowRef?.show();
  } else if (sidebarWindowRef && !sidebarWindowRef.isDestroyed()) {
    sidebarWindowRef.hide();
  }

  if (windowState.plannerWasOpen) {
    if (!plannerWindowRef || plannerWindowRef.isDestroyed()) createPlannerWindow(false);
    positionSatellitePanels();
    plannerWindowRef?.show();
  } else if (plannerWindowRef && !plannerWindowRef.isDestroyed()) {
    plannerWindowRef.hide();
  }
}

ipcMain.on('sync-panel-state', (_, state) => {
  if (isTransitioningPanelMode) {
    setTimeout(() => applyPanelState(state), 260);
    return;
  }
  applyPanelState(state);
});

ipcMain.on('open-team-planner-window', () => {
  createTeamPlannerWindow(true);
});

ipcMain.on('close-team-planner-window', () => {
  if (teamPlannerWindowRef && !teamPlannerWindowRef.isDestroyed()) {
    teamPlannerWindowRef.close();
  }
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Handle application shutdown events
app.on('before-quit', (event) => {
  app.isQuiting = true;
  
  // Clean up Firebase connections and listeners
  if (win && !win.isDestroyed() && win.webContents) {
    win.webContents.send('app-shutting-down');
  }
});

// Handle system shutdown/restart
app.on('session-end', () => {
  console.log('System shutdown detected, quitting app immediately');
  app.isQuiting = true;
  app.quit();
});

// Handle Windows session end
if (process.platform === 'win32') {
  process.on('message', (data) => {
    if (data === 'graceful-exit') {
      app.isQuiting = true;
      app.quit();
    }
  });
}

// Handle system shutdown properly
app.on('before-quit', () => {
  // Set the quitting flag so windows can actually close
  app.isQuiting = true;
});

// Handle session end (Windows shutdown/restart)
app.on('session-end', () => {
  app.isQuiting = true;
  app.quit();
});
