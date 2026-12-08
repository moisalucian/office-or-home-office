# Office or Home Office React UI

This folder contains the React 19 renderer used by the Electron application.

## Development

From the repository root:

```powershell
npm ci --prefix react-ui
npm start
```

`npm start` launches Vite on `http://localhost:5173` and Electron together.

## Commands

```powershell
npm run dev --prefix react-ui
npm run lint --prefix react-ui
npm run build --prefix react-ui
```

## Structure

- `src/App.jsx`: application orchestration and main-window composition
- `src/planner.js`: future planning data and date helpers
- `src/teams.js`: member registry and team filtering
- `src/activityLogger.js`: seven-working-day history
- `src/components/`: UI components, including Plan Ahead and Team Overview
- `src/hooks/`: theme, sound, and window-state integration
- `src/styles/`: shared layout and theme variables

The renderer communicates with Electron only through `window.electronAPI`, exposed by `electron/preload.js`.
