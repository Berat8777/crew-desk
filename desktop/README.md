# CrewDesk Desktop

Electron shell around the `web/` SPA. It adds a tray icon (closing or
minimizing hides to the tray), native notifications that open the related
screen, an unread badge on the Windows taskbar icon, opt-in launch at login,
and window position/size persistence.

The renderer talks to the main process through a small `contextBridge` API,
`window.crewDesk` (`src/preload.ts`). `web/src/lib/electronBridge.ts` is the
only desktop-aware code in `web/` and does nothing in a plain browser.

## Development

Start the web dev server, then Electron in a second terminal:

```bash
cd web && npm run dev
```

```bash
cd desktop && npm install && npm run dev
```

An unpackaged app loads `VITE_DEV_SERVER_URL` (default
`http://localhost:5173`; copy `.env.example` to `.env` to change it). Changes in
`web/` hot-reload; changes in `desktop/src/` need a restart.

## Packaging

```bash
cd web && npm run build
cd ../desktop && npm run package
```

The packaged app serves `web/dist` through a custom `app://` protocol with an
`index.html` fallback, because the router's path-based URLs do not work under
`file://`. The API's `CORS_ORIGIN` must include `app://crew-desk` for the
packaged app to reach it.

`VITE_API_BASE_URL` and `VITE_SOCKET_URL` are baked in when `web/` is built.

## Source

- `src/main.ts` — app lifecycle, window, `app://` protocol, tray, IPC, launch at login
- `src/preload.ts` — the bridge; `nodeIntegration` is off, `contextIsolation` and `sandbox` are on
- `src/notifications.ts` — native notifications; a click sends a navigation target to the renderer
- `src/windowState.ts` — saves window state and keeps a restored window on a connected display

## Known limitations

- `npm run package` has not been tested: no installer has been built or signed.
- `assets/icon.png` is a placeholder. macOS and Windows installers need real `.icns`/`.ico` artwork.
- Launch at login has not been checked across a real reboot.
- The taskbar badge is a dot without a number.
