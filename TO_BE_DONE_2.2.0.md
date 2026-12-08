# To Be Done After 2.2.0

This file contains only remaining follow-up work. Completed plan-ahead functionality and implementation notes were intentionally removed.

## Packaged Update Verification

The custom updater flow is hardened, the exact portable package builds, contains the
renderer/updater files, and starts successfully. One real installed-package update
still remains:

- Publish or prepare a signed/testable portable build on one version below the latest.
- Confirm the in-app update popup appears.
- Download and checksum the released ZIP.
- Click Restart Now and verify the updater runs without system Node.js.
- Confirm the app relaunches with the expected version.
- Confirm the post-update notification reports the real result.
- Test update failure, cancellation, corrupted ZIP, and relaunch fallback paths.
- Decide whether the portable-ZIP-only model is the permanent distribution strategy.

## Tests

Add automated coverage for:

- Midnight and timezone boundaries.
- Profile restore, rename, ownership, and legacy recovery.
- Duplicate-name claims.
- Multi-team selection UI behavior.
- Activity deduplication and seven-day retention.
- Update notification dismissal/postpone behavior.
- Side-panel state transitions.

Completed in the Node test suite: date/working-day boundaries, planner resolution,
team filtering, popup suppression, semantic version comparison, and identity
normalization. Remaining test items still need coverage.

## Security

- Define and deploy production-oriented Firebase Realtime Database rules.
- Decide how anonymous identities are secured against accidental overwrite or profile impersonation.
- Make duplicate-name claiming atomic; a client-side check alone is not sufficient.
- Validate IPC arguments at settings, resize, Firebase config, and update boundaries.
- Explicitly harden popup window web preferences.
- Expose the minimum IPC surface needed by each window.
- Validate Firebase record shape before rendering it.

## Firebase and Local Persistence

- Confirm the Given Name + Family Name collision policy with the team and provide an
  admin recovery path for exact duplicate full names.
- Test mixed-version behavior with an older v2.2.0 client changing team/profile fields.

## Architecture and Maintainability

- Split `react-ui/src/App.jsx` into cohesive feature/container modules.
- Keep Electron window lifecycle logic centralized rather than duplicated by individual features.
- Decide which duplicate or legacy files should remain:
  - `src/App.minimal.jsx`
  - Firebase configuration debug/simple variants
  - Duplicate root/component update notification files
  - Unused `components/Settings.jsx`
- Add stronger typing or runtime validation before further feature growth.
- Code-split the renderer to reduce the large initial JavaScript bundle.

## Build and Release

- The tag-driven package version strategy is implemented; keep package/lock updates
  and release tag validation synchronized.
- Add a CI verification step that confirms the packaged renderer hash and version.
- Automated test gates are now included with lint and React build in CI.
- Review whether generated `electron/dist` history should remain committed.
- Decide whether `resources/app.asar` belongs in Git.
- Perform the real v2.2.0 → release-candidate update once from the exact portable ZIP.

## Documentation

- Document Windows user/system requirements after packaged-device testing.

## Cleanup

- Remove obsolete debugging CSS and unused source variants after confirming they are not needed.
- Standardize error reporting instead of silently swallowing failures.
- Review whether all current popup status values map consistently to planner and historical display values.

## Constraints to Preserve

- Do not disrupt the existing tomorrow popup or current status workflow.
- Do not mix future planner changes into the historical activity log.
- Preserve user Firebase configuration, profile, planner data, and notification settings during migrations.
- Preserve tray-first behavior.
- Keep Vite asset paths relative for Electron filesystem loading.
- Keep renderer IPC calls synchronized with preload exposure and main-process handlers.
- Verify any updater change through the complete installed-update path, not only download/extraction unit logic.
