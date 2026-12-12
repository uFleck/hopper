# Hopper

Hopper is a desktop HTTP client built with Tauri 2 and React. Open a workspace to browse saved requests. Press **Ctrl+K** to search names, routes and notes. Select a request to preview its latest response, then double-click or press **Enter** to edit. Drag the divider to resize the panes. The clock menu contains Recent and History.

While you work in another window, a temporary edge widget groups agent sends and newly saved requests. Hover to keep it visible or click to open the latest item. Approvals appear in the main window. Closing the window keeps Hopper and its MCP server running in the tray. Use **Ctrl+Alt+H** to toggle the window or choose **Quit** in the tray to exit.

Use **Agent access → Grants** to search saved requests and see why a grant is paused. Auto is remembered separately for each environment. Even “any edit” stays bound to the same allowed host and inherited settings. Revoking or blocking a request clears its Auto grants across environments. Local loopback sends keep their automatic access. Inline sends do not inherit saved request grants.

Agents should start with a short keyword in `hopper_list_requests` and a limit of 3. The search includes notes. Reuse the matching request ID and pass one-off changes as overrides. When saving a new request, include notes about the problem it solves.

Hopper serves Streamable HTTP on `127.0.0.1` (port from 38517) with a per-install bearer token; the Agent sheet installs Hopper into each installed agent (Claude Code, OpenCode) with that agent's own CLI, and shows the exact command and JSON for any other client. An operator can allow extra authorities for containers via the comma-separated `HOPPER_MCP_ALLOWED_HOSTS` variable (`host` or `host:port`), which still requires the bearer token and still refuses browser origins.

## Development

Requires Node 24.4.1 (see `.node-version`), pnpm 10, and the Rust toolchain.

```sh
pnpm install
pnpm tauri dev      # the desktop app
pnpm dev            # the web front end alone, against the mock backend in src/ipc/dev
pnpm typecheck
pnpm test
cargo test -p hopper-core   # fast Rust test loop, no Tauri compile
```

## Releases

Releases are built by `.github/workflows/release.yml` when a `vX.Y.Z` tag is pushed: it sets the version from the tag, builds the NSIS installer, signs it, and uploads it with `latest.json` to the GitHub release. The signing key is the `TAURI_SIGNING_PRIVATE_KEY` secret of the `Production` environment; its public half is in `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`. The private key lives at `~/.tauri/hopper.key`: keep a backup, because without it installed copies can't be updated.

The in-app updater is `src/updater.ts` (checks 2 s after launch and every 30 min in a packaged build), shown in `src/sheets/UpdatesSection.tsx` (Settings) and `src/views/UpdateButton.tsx` (header, only while an update needs attention). The tray's "Check for updates" opens Settings and runs a check.

The installer isn't Authenticode-signed, so Windows SmartScreen warns on the first install ("More info" > "Run anyway"). Updates after that are verified by the updater signature.
