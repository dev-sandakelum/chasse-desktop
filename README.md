# Chassé Studio Desktop

One Maven project contains the Java desktop app, the editor in `studio/`, the slide compiler and the phone remote. The packaged app runs without a website, cloud account, Node.js installation or separate development server.

## Run on Windows

Open `ChasseStudio.exe` inside the packaged ChasseStudio directory. Keep the adjacent `app` and `runtime` directories with it. The first launch extracts Chromium from the packaged native JAR into `~/.chasse-studio/jcef-bundle`. Subsequent launches reuse that installation.

Choose a local decks folder in the library. A project contains `deck.json`, TSX slides, a theme and assets. Existing Java deck folders and the catalog in `~/.chasse-studio` continue to work. Removing a deck from the library leaves the project files on disk.

### Moving from the hosted editor

The offline editor has its own browser origin. Projects stored only in the old site's browser storage cannot appear automatically. Export them as `.smdeck` files using the previous editor, then load the archives from the File menu. Keep the previous profile until you have checked your projects. Store images, fonts and videos in the project if they must work offline. External links and embeds still depend on those services.

## Build from source

Use JDK 17, Maven 3.6+ and Node.js 22 with npm. Building for the first time requires access to the Maven and npm dependencies. Run from the repository root.

```powershell
./scripts/package-windows.ps1
```

This builds the UI, runs the Java tests and creates a complete Windows app image in `target/installer/ChasseStudio`. If an image exists, the script uses a timestamped subdirectory. The optional `-Destination` argument selects another output directory. Linux and macOS use the corresponding scripts under `scripts/`.

For local development on Windows, start with a fresh build directory to avoid mixing versions of desktop JARs.

```powershell
mvn -Pwindows package
npm --prefix studio run typecheck
npm --prefix studio test
java -cp "target/classes;target/package/*" com.chasse.desktop.Main
```

The editor smoke test needs Chrome (set `CHROME_BIN` to override its path). It starts a temporary Java server, blocks external browser requests and exercises a mock native bridge backed by temporary files. Set `STUDIO_BUILD` and `STUDIO_JAR` to test another build directory and JAR.

## Runtime and configuration

- Maven runs `studio/scripts/package.mjs` in the generate-resources phase. Vite builds the React editor, local fonts, sandbox runtime and esbuild WebAssembly worker. Maven embeds them under `/studio` in the application JAR.
- Java serves these read-only resources on `127.0.0.1:47823`. This stable loopback origin keeps local preferences across launches. The app ignores the legacy `app.url` setting and `--app-url` flag. If another process already uses this port, close it before launching.
- The native bridge accepts calls from the local main frame. Java manages the chosen folders, history, asset streams, downloads and optional Git publishing. The slide compiler works in a dedicated worker with in-memory project files.
- Phone control is optional. Open the QR panel, start the LAN server, and scan the QR code on a phone connected to the same Wi-Fi. Stop the server when finished. The phone page and QR generation are bundled. Git publishing requires access to the selected repository's remote.
- LAN settings in `~/.chasse-studio/app.properties` include `server.port` (default 8765), `network.preferred-prefix` and `remote.page-title`. The command-line `--port` option overrides the file.

| Flag | Description |
|---|---|
| `--port=9000` | Override the sync server port |
| `--headless` | Server-only mode, no GUI |
| `--room=<id>` | Create a diagnostic demo room and print the join link |
| `--devtools=9222` | Enable Chromium DevTools on `http://127.0.0.1:9222` |
| `--cef-arg=<switch>` | Pass extra Chromium flags (repeatable) |
| `--osr` | Off-screen rendering mode (for headless Linux / CI) |

---

## Keyboard Shortcuts

| Shortcut | Action |
|---|---|
| `Ctrl+F11` | Toggle fullscreen |
| `Esc` / `F11` (in fullscreen) | Leave fullscreen |

The phone remote also responds to swipe gestures (left = next, right = prev).

---

## License

Copyright (c) 2026 Hasitha Sandakelum. All rights reserved.

This software is **proprietary and confidential**. No part of this software — including its source code, compiled binaries, or documentation — may be copied, modified, distributed, sublicensed, or reverse-engineered without the prior written permission of the author.

The compiled binary may be used for personal, non-commercial purposes only.

See [LICENSE](LICENSE) for the full terms.
