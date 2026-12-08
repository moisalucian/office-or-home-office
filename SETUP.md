# Office or Home Office - Setup Instructions

## For End Users (Quick Setup)

### 1. Download and Extract
1. Download the latest `Office-or-Home-Office-v[version].zip` from the [Releases page](https://github.com/moisalucian/office-or-home-office/releases)
2. Extract the ZIP file to any folder on your computer
3. Navigate to the extracted folder and run `Office or Home Office.exe`

### 2. Firebase Configuration
The app requires a Firebase Realtime Database to sync status between team members.

#### Option A: Team Member Setup (Recommended)
If your team already has a Firebase project set up:
1. Get the Firebase configuration from your team admin (see format below)
2. Run the app - it will automatically show a Firebase configuration dialog on first startup
3. Enter the configuration details provided by your team admin
4. Click "Save Configuration"

**Firebase Configuration Details Your Team Admin Should Provide:**
```
VITE_FIREBASE_API_KEY=your_api_key_here
VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com  
VITE_FIREBASE_DATABASE_URL=https://your-project-default-rtdb.firebaseio.com
VITE_FIREBASE_PROJECT_ID=your-project-id
VITE_FIREBASE_STORAGE_BUCKET=your-project.appspot.com
VITE_FIREBASE_MESSAGING_SENDER_ID=123456789
VITE_FIREBASE_APP_ID=1:123456789:web:abcdefghijklmnop
```

#### Option B: Create New Firebase Project (Team Admin)
1. Go to [Firebase Console](https://console.firebase.google.com/)
2. Click "Create a project" or "Add project"
3. Enter project name (e.g., "your-company-status")
4. Disable Google Analytics (not needed)
5. Create project

**Setting up Firebase Database:**
1. In Firebase Console, go to "Realtime Database"
2. Click "Create Database"
3. Choose your location (closest to your team)
4. Start in **test mode** for now

**Getting Firebase Configuration:**
1. In Firebase Console, go to Project Settings (gear icon)
2. Scroll down to "Your apps" section
3. Click "Add app" → Web app (</>) 
4. Give it a name (e.g., "Office Status App")
5. Copy the config values and share them with your team in this format:
   ```
   VITE_FIREBASE_API_KEY=your_api_key_here
   VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com  
   VITE_FIREBASE_DATABASE_URL=https://your-project-default-rtdb.firebaseio.com
   VITE_FIREBASE_PROJECT_ID=your-project-id
   VITE_FIREBASE_STORAGE_BUCKET=your-project.appspot.com
   VITE_FIREBASE_MESSAGING_SENDER_ID=123456789
   VITE_FIREBASE_APP_ID=1:123456789:web:abcdefghijklmnop
   ```

### 3. Security Rules (Important for Team Admins!)
The rules below are for an isolated development/test database only. Do not use them
as the permanent rules for a production team database.

```json
{
  "rules": {
    ".read": true,
    ".write": true
  }
}
```

If you'd rather scope rules per-node instead of opening the whole database, cover all six nodes used by the app:

```json
{
  "rules": {
    "statuses": {
      ".read": true,
      ".write": true
    },
    "activityLogs": {
      ".read": true,
      ".write": true
    },
    "members": {
      ".read": true,
      ".write": true
    },
    "profilesByIdentity": {
      ".read": true,
      ".write": true
    },
    "plannerDefaults": {
      ".read": true,
      ".write": true
    },
    "plannerDays": {
      ".read": true,
      ".write": true
    }
  }
}
```

**Warning:** These examples allow anyone with the database URL to read/write. Before
sharing the app broadly, replace them with Anonymous-Authentication-aware rules that
restrict each user to allowed profile/member/planner records and team data.

### 4. Changing Configuration Later
- Open the app and go to Settings (gear icon)
- Click "Edit Firebase Configuration" 
- Update your configuration as needed
- Click "Save Configuration" (only enabled when changes are detected)

---

## For Developers

### Prerequisites
- Node.js 22.12+ (Vite 7 requires a supported modern Node release)
- Git
- Firebase account

### 1. Clone and Install
```bash
git clone https://github.com/moisalucian/office-or-home-office.git
cd office-or-home-office
npm ci
npm ci --prefix react-ui
```

### 2. Firebase Setup
1. Create a Firebase project (see user instructions above)
2. The app will prompt you to configure Firebase on first launch
3. Enter your Firebase configuration details in the dialog
> **Note**: The app no longer uses `.env` files. Firebase configuration is handled through the UI and stored as local JSON in Electron's user-data directory. It is not encrypted.

### 3. Development
```bash
# Start development server (both React and Electron)
npm start

# Build for production
npm run build-react    # Build React UI
npm run copy-react     # Copy to electron folder  
npm run build          # Build Electron app
```

### 4. Building Releases
```bash
# Build everything
npm run build-react && npm run copy-react && npx electron-builder

# The output will be in the dist/ folder
```

---

## Firebase Database Structure

The app uses this simple structure:
```json
{
  "statuses": {
    "UserName": {
      "status": "yes|no|undecided",
      "date": "2026-11-27",
      "updatedAt": "Thursday, November 26, 2026 at 10:00:00 PM"
    }
  },
  "members": {
    "UserName": {
      "team": "TeamName",
      "givenName": "Alexandru",
      "familyName": "Ionescu",
      "identityKey": "alexandru__ionescu",
      "ownerUid": "firebase-anonymous-auth-uid",
      "updatedAt": "2026-11-26T20:00:00.000Z"
    }
  },
  "profilesByIdentity": {
    "alexandru__ionescu": {
      "givenName": "Alexandru",
      "familyName": "Ionescu",
      "userName": "Alexandru",
      "team": "TeamName",
      "ownerUid": "firebase-anonymous-auth-uid",
      "updatedAt": "2026-11-26T20:00:00.000Z"
    }
  },
  "plannerDefaults": {
    "UserName": {
      "enabled": true,
      "weekdays": {
        "1": "yes",
        "2": "no",
        "3": "empty",
        "4": "yes",
        "5": "no"
      },
      "updatedAt": "2026-11-26T20:00:00.000Z"
    }
  },
  "plannerDays": {
    "UserName": {
      "2026-12-01": {
        "status": "yes",
        "source": "explicit",
        "updatedAt": "2026-11-26T20:00:00.000Z"
      }
    }
  },
  "activityLogs": {
    "2026-11-26": {
      "lastUpdated": "2026-11-26T20:00:00.000Z",
      "entries": [
        {
          "time": "22:00",
          "user": "UserName",
          "status": "yes",
          "targetDate": "2026-11-27",
          "timestamp": "2026-11-26T20:00:00.000Z"
        }
      ]
    }
  }
}
```

`plannerDefaults` is a recurring Monday-Friday forecast. `plannerDays` contains only
explicit date decisions, including explicit empty exceptions. Planner writes do not
create `activityLogs` entries. When an explicit plan becomes tomorrow, the app promotes
that one date into the existing current status flow.

Firebase Anonymous Authentication establishes a Firebase user identity, but it does
not by itself authorize every read/write operation. Database rules must still define
which team/member records that identity is allowed to access.

Given Name + Family Name is a recovery convenience for a trusted internal team, not
secure authentication. The UI displays Given Name as `User`; Family Name is used only
for explicit profile recovery and collision checks.

---

## Troubleshooting

### App won't start / Firebase errors
- Check your Firebase configuration by going to Settings → "Edit Firebase Configuration"
- Verify your Firebase project has Realtime Database enabled
- Make sure your database rules allow read/write access
- If the app shows a Firebase configuration dialog on startup, your configuration needs to be set up

### Build issues
- Make sure you have Node.js 22.12+ installed
- Delete `node_modules` and `react-ui/node_modules`, then run `npm ci` and `npm ci --prefix react-ui`

### Performance issues
- The app runs in the system tray - check your tray area
- If Windows takes long to restart, try closing the app manually before restarting

---

## Support

For issues, questions, or feature requests, please create an issue on the [GitHub repository](https://github.com/moisalucian/office-or-home-office/issues).
