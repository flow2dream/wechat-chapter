# Electron Desktop Implementation Plan

## Goal

Wrap the existing React/Vite and Express/SQLite app in Electron, add an isolated logged-in WeChat backend view, and store only validated visible-page snapshots in a separate local content table.

## Workstreams

1. Electron shell
   - Add Electron main and preload entry points with context isolation, renderer sandboxing, and no Node integration.
   - Spawn the local API on loopback with a random per-process bridge token and userData database directory.
   - Wait for API health before loading the renderer; terminate the child on app quit.
   - Keep current web development and production scripts unchanged.

2. WeChat backend view
   - Add a `WebContentsView` using a dedicated persistent Electron session.
   - Allow only the documented WeChat admin origins in the embedded view; send other links to the system browser.
   - Add narrow preload APIs to open/close the view, inspect login state, read the current supported page, and sign out.
   - Use a versioned, read-only DOM extractor; return a clear unsupported-page result instead of guessing.

3. Local content sync
   - Add isolated SQLite tables for synced WeChat content and sync runs.
   - Add authenticated loopback endpoints for upsert and listing.
   - Validate source URL, payload size, identifiers, metrics, and timestamps; never accept cookies, tokens, or raw HTML.
   - Add explicit CSV import only if the supported export format can be identified and tested in this workstream.

4. Renderer UI
   - Add a WeChat content page with login state, embedded view controls, sync action, last sync result, captured source/time, and imported/API content distinction.
   - Render metrics as observed values with source and capture time; unknown values remain absent rather than zero.
   - Preserve current topics, article, task, plugin, and settings workflows.

5. Verification
   - Unit-test payload validation, idempotent upsert, navigation policy, and page extraction against representative DOM fixtures.
   - Run `npm test`, `npm run build`, and Electron launch smoke tests.
   - Verify a packaged-app build does not include `.env`, `data/`, or user session files.

## Dependencies and Order

Implement the Electron shell and backend sync contract in parallel. Integrate renderer controls after both contracts are known, then run end-to-end launch and sync checks. The current machine is macOS; validate macOS development launch and packaging first.

## Acceptance

- Existing web mode remains functional.
- Electron launches the local workspace without exposing Node APIs to renderer code.
- A user can manually scan the official WeChat login QR in an isolated persistent session.
- Sync only reads a recognized visible page and sends validated structured fields through the local authenticated API.
- Repeating a sync is idempotent and records a separate sync-run result.
- Unsupported pages, expired login, missing metrics, and API errors are presented accurately without fabricated values.
