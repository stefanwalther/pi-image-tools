<div align="center">

# pi-image-tools

[![npm version](https://img.shields.io/npm/v/pi-image-tools?style=for-the-badge)](https://www.npmjs.com/package/pi-image-tools)
[![License](https://img.shields.io/github/license/MasuRii/pi-image-tools?style=for-the-badge)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Linux%20%7C%20Windows-blue?style=for-the-badge)]()

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/Y8Y01PSSVR)

Image attachment and preview extension for the **Pi coding agent**.
`pi-image-tools` lets you inspect clipboard images or recent screenshots in a UI-only confirmation before attaching them to a draft, then renders submitted images inline in the TUI.
<img width="1360" height="752" alt="image" src="https://github.com/user-attachments/assets/c7b462c4-6316-495e-a3fa-5a7e22edd91f" />

</div>

## Start here: recommended macOS workflow

For a predictable everyday workflow in WezTerm, with or without tmux, let `pi-image-tools` own **Ctrl+V** instead of relying on **Alt+V**.

### One-time setup

1. Add or merge this entry in Pi's `~/.pi/agent/keybindings.json` to disable Pi's built-in image-paste action:

   ```json
   {
     "app.clipboard.pasteImage": []
   }
   ```

2. Leave `shortcuts.pasteImage` unset so the extension automatically claims the now-free `Ctrl+V`, or explicitly set it to `"ctrl+v"` in the extension's `config.json`.
3. Restart Pi or reload extensions.

`Alt+V` may appear to do nothing when macOS Option/Alt is configured as a compose key: the terminal turns the keystroke into text instead of sending a Meta key to Pi. You do not need to change that terminal behavior; use `Ctrl+V` for this extension.

### Daily flow

```text
Copy an actual image → Ctrl+V → inspect the NOT SENT preview
                       → Enter attaches it to the draft
                       → Enter again sends the draft
```

- Press **Escape** at the preview to cancel without attaching anything.
- After the first Enter, you can add text or delete the image marker before sending.
- Use `/paste-image` as the always-available fallback if a shortcut does not reach Pi.
- Inside tmux on macOS, confirmation uses Sixel only when tmux advertises Sixel support and ImageMagick has a Sixel writer; otherwise it refuses the attachment rather than showing a blank preview.

## Features

- **Clipboard image attach** with `/paste-image` and keyboard shortcuts
- **Recent image picker** for screenshots and cached clipboard images
- **UI-only pre-send confirmation** that keeps preview bytes out of session history and LLM context
- **Inline preview rendering** for submitted images in the TUI chat
- **Cross-platform recent image discovery** for Windows, Linux, and macOS
- **Multiple clipboard backends** with platform-specific fallbacks
- **Private, expiring recent-cache persistence** after a clipboard image is actually submitted
- **Terminal image safety** that preserves inline image protocol rows during width fitting

## Platform support

| Platform | Clipboard paste | Recent image picker | Notes |
|----------|-----------------|---------------------|-------|
| Windows | Yes | Yes | Uses native clipboard module first, then PowerShell fallback |
| Linux | Yes | Yes | Requires a graphical session; uses `wl-paste` or `xclip`, then native module fallback |
| WSL2 (WSLg) | Yes | Yes | Linux providers see Windows clipboard images as `image/bmp`; install ImageMagick (`magick`/`convert`) so they can be transcoded to PNG before attaching |
| macOS | Yes | Yes | Uses `pngpaste` first, then `osascript` and native module fallbacks; inside tmux, visual confirmation requires tmux Sixel support and ImageMagick with a Sixel writer |
| Termux / headless Linux | No | Limited | Clipboard image paste is disabled without a graphical session |

## Installation

### Extension folder

Place this folder in one of these locations:

| Scope | Path |
|-------|------|
| Global default | `~/.pi/agent/extensions/pi-image-tools` (respects `PI_CODING_AGENT_DIR`) |
| Project | `.pi/extensions/pi-image-tools` |

Pi auto-discovers extensions in those paths.

### Via npm

```bash
pi install npm:pi-image-tools
```

### Via Git

```bash
pi install git:github.com/MasuRii/pi-image-tools
```

## Usage

### Commands

#### Paste from clipboard

```text
/paste-image clipboard
```

or simply:

```text
/paste-image
```

This reads and validates the clipboard image, then opens a visual confirmation marked **NOT SENT**. Press **Enter** to attach the verified image to the draft or **Escape** to cancel. Only after confirmation is a uniquely identified marker (for example, `[󰈟 Image Attached #a1b2c3d4e5f6]`) inserted into the editor.

When you submit the draft, each remaining marker is removed and its exact corresponding image payload is attached. Unique IDs ensure that deleting one of several markers cannot accidentally attach a different image. Remove a marker before submitting to discard that pending image; discarded clipboard images are not added to the recent cache.

#### Paste from recent images

```text
/paste-image recent
```

This opens an interactive picker showing recent screenshots and cached clipboard images.

Example entry:

```text
01. Screenshot 2026-03-02 142233.png • 2m ago • 412 KB • C:\Users\...\Pictures\Screenshots\...
```

Selecting an entry opens the same UI-only **NOT SENT** confirmation. The image is queued only after you press **Enter**; press **Escape** to cancel.

### Keyboard shortcuts

| Platform | Shortcuts |
|----------|-----------|
| Windows | `Ctrl+Alt+V`; `Alt+V` when Pi's built-in `app.clipboard.pasteImage` shortcut is disabled or rebound |
| Linux / macOS | `Alt+V`, `Ctrl+Alt+V`; `Ctrl+V` when Pi's built-in `app.clipboard.pasteImage` shortcut is disabled or rebound |

Pi's built-in image paste shortcut is not overridden by default. Images added through that built-in path still receive the UI-only confirmation when the draft is submitted. For the stronger immediate-preview flow on the primary shortcut, disable the built-in binding so `pi-image-tools` can register it in `~/.pi/agent/keybindings.json`:

```json
{
  "app.clipboard.pasteImage": []
}
```

## Configuration

### Environment variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PI_IMAGE_TOOLS_RECENT_DIRS` | Semicolon-separated directories to search for recent images | Platform defaults listed below |
| `PI_IMAGE_TOOLS_RECENT_CACHE_DIR` | Custom cache directory for submitted clipboard images | OS temp dir + `pi-image-tools/recent-cache` |
| `PI_IMAGE_TOOLS_RECENT_CACHE_ENABLED` | Set to `0`, `false`, `no`, or `off` to disable clipboard-image caching | Enabled |
| `PI_IMAGE_TOOLS_RECENT_CACHE_MAX_AGE_HOURS` | Maximum age for extension-owned cached images | `24` |
| `PI_IMAGE_TOOLS_MAX_IMAGE_BYTES` | Maximum accepted image payload size before attachment, recent-cache writes, or external conversion | `20971520` (20 MB) |
| `PI_IMAGE_TOOLS_DISABLE_THUMBNAIL` | Set to `1`, `true`, `yes`, or `on` to skip transcript thumbnails and show a text line instead | Enabled |

Example:

```powershell
$env:PI_IMAGE_TOOLS_RECENT_DIRS = "C:\Users\me\Pictures\Screenshots;D:\Shares\Screens"
```

### Runtime config

A config file can be placed at the `pi-image-tools` package/install root next to `index.ts`. For npm-installed extensions this is the package directory under Pi's npm install area, for example:

```text
~/.pi/agent/npm/node_modules/pi-image-tools/config.json
$PI_CODING_AGENT_DIR/npm/node_modules/pi-image-tools/config.json when PI_CODING_AGENT_DIR is set
```

For a local checkout or extension path, place `config.json` in that `pi-image-tools` directory.

Starter template:

```json
{
  "debug": false,
  "shortcuts": {
    "pasteImage": ["ctrl+alt+v"],
    "avoidBuiltinConflicts": true,
    "suppressBuiltinConflictWarnings": true
  }
}
```

See `config/config.example.json` for the same template.

#### Debug logging

Debug logging is disabled by default. Set `debug` to `true` to append debug events to `debug/debug.log` inside the extension directory:

```json
{
  "debug": true,
  "shortcuts": {
    "pasteImage": ["ctrl+alt+v"],
    "avoidBuiltinConflicts": true,
    "suppressBuiltinConflictWarnings": true
  }
}
```

When `debug` is `false` or omitted, no debug log file is opened or written. When enabled, the debug directory uses mode `0700`, the log uses `0600`, and secret-like fields are redacted.

#### Custom shortcuts

Set `shortcuts.pasteImage` to choose the exact shortcuts registered by `pi-image-tools`. The value can be a single shortcut string or an array of shortcut strings. Add multiple entries when you want several key combinations to run the same paste-image action:

```json
{
  "debug": false,
  "shortcuts": {
    "pasteImage": ["ctrl+alt+v", "alt+v", "ctrl+shift+v"],
    "avoidBuiltinConflicts": true,
    "suppressBuiltinConflictWarnings": true
  }
}
```

A single shortcut is also valid:

```json
{
  "debug": false,
  "shortcuts": {
    "pasteImage": "ctrl+alt+v",
    "avoidBuiltinConflicts": true,
    "suppressBuiltinConflictWarnings": true
  }
}
```

Config changes are applied the next time the extension loads, so restart Pi or reload extensions after editing `config.json`.

Not every terminal can transmit every key combination to Pi. Triple-modifier shortcuts such as `ctrl+shift+alt+v` may be intercepted by the OS, terminal, shell, SSH, or tmux before Pi can see them. If a configured shortcut does not work, try a simpler shortcut such as `ctrl+alt+v`, `ctrl+shift+v`, `alt+p`, `f8`, or another function key.

Keep `shortcuts.avoidBuiltinConflicts` set to `true` to skip configured paste-image shortcuts that overlap any effective Pi built-in shortcut. Keep `shortcuts.suppressBuiltinConflictWarnings` set to `true` when your goal is specifically to remove Pi's startup conflict warning noise. Both options use the same safe mechanism: `pi-image-tools` does not register the overlapping shortcut, so Pi has nothing to warn about. For example, `ctrl+p` is skipped because Pi uses it for built-in model/session actions.

If both options are `false`, Pi handles conflicts itself. Non-reserved built-in conflicts may be taken over by `pi-image-tools`, but Pi can still print a startup warning. Reserved built-in shortcuts cannot be stolen through the extension shortcut API; Pi skips those registrations before `pi-image-tools` can handle them. To use a reserved Pi shortcut, rebind or disable the relevant built-in action in `~/.pi/agent/keybindings.json`, then restart Pi or reload extensions.

Use an empty array to disable the extension's paste-image shortcuts while keeping `/paste-image` available:

```json
{
  "debug": false,
  "shortcuts": {
    "pasteImage": [],
    "avoidBuiltinConflicts": true,
    "suppressBuiltinConflictWarnings": true
  }
}
```

If `shortcuts.pasteImage` is omitted, `pi-image-tools` uses non-conflicting defaults and automatically restores the previous primary shortcut when Pi's built-in `app.clipboard.pasteImage` binding is disabled or rebound.

## Default recent-image search locations

### Windows

1. Cache directory for clipboard-pasted images
2. `~/Pictures/Screenshots`
3. `~/OneDrive/Pictures/Screenshots`
4. `~/Desktop` filtered to screenshot-like names

### Linux

1. Cache directory for clipboard-pasted images
2. `~/Pictures/Screenshots`
3. `~/Pictures` filtered to screenshot-like names
4. `~/Downloads` filtered to screenshot-like names
5. `~/Desktop` filtered to screenshot-like names

### macOS

1. Cache directory for clipboard-pasted images
2. `~/Desktop` filtered to screenshot-like names
3. `~/Downloads` filtered to screenshot-like names
4. `~/Pictures/Screenshots`
5. `~/Pictures` filtered to screenshot-like names

Supported image formats:
- `.png`
- `.jpg`
- `.jpeg`
- `.webp`
- `.gif`
- `.bmp`

## Rendering details

### Pre-send confirmation and submitted-image preview

Clipboard and recent-image actions first open a temporary confirmation component. Its preview bytes remain in process memory only: the component does not create a Pi message, session entry, or LLM-context item. If the terminal cannot render a visual preview, the attachment fails closed.

After submission, the extension renders previews inside the user-message area.

The two previews deliberately use different renderers. The pre-send confirmation is transient and uses the full-resolution image protocol. The transcript preview is permanent and sits in a region the TUI repaints continuously, so on terminals without direct image-protocol support it uses a **half-block text thumbnail** instead of Sixel: a resident Sixel image is re-transmitted by terminal multiplexers on every repaint, which makes the image flicker at the TUI's render rate. Text cells cost nothing to keep on screen and are diffed away while unchanged.

Preview behavior:
- visual confirmation accepts at most **3 images** per submission and fails closed unless every image can render
- up to **3 submitted images** are previewed per message
- native TUI image rendering is used when Pi reports direct image-protocol support
- the transcript preview never renders Sixel; it uses a truecolor half-block thumbnail, and falls back to a text line when ImageMagick or truecolor is unavailable
- transcript thumbnails preserve layout and colour but not fine detail; the pre-send confirmation remains the full-resolution view
- inside tmux on macOS, Sixel is used only when the attached tmux client advertises `sixel` and `magick` or `convert` reports Sixel write support
- unverified WezTerm/iTerm2 tmux passthrough is not used: if neither native rendering nor the verified Sixel path is available, confirmation fails closed
- Sixel rendering is attempted on Windows when the PowerShell `Sixel` module is already installed and on Linux when `img2sixel` is available on `PATH`
- no PowerShell modules, Linux packages, or ImageMagick builds are installed automatically at runtime
- image payloads over `PI_IMAGE_TOOLS_MAX_IMAGE_BYTES` are rejected before external conversion, attachment, or cache writes
- inline width fitting preserves Sixel, Kitty, and iTerm image protocol rows instead of truncating them like plain text

### Clipboard readers

`pi-image-tools` uses the first available clipboard backend for the current platform:

- **Windows**
  - `@mariozechner/clipboard`
  - PowerShell `System.Windows.Forms.Clipboard`
- **Linux**
  - `wl-paste` (`wl-clipboard`) in Wayland sessions
  - `xclip` in X11 sessions
  - `@mariozechner/clipboard` fallback
- **macOS**
  - `pngpaste`
  - `osascript` PNG clipboard readers
  - `@mariozechner/clipboard` fallback

If a platform-specific reader exists but no image is currently on the clipboard, the command returns a normal “No image found in clipboard” message. If no usable reader exists at all, the extension surfaces a setup-oriented error.

## Security and privacy model

- The extension performs no network requests. Images leave the machine only when Pi submits the resulting user message to the selected model provider.
- Interactive images attached through Pi's built-in paste path are also intercepted for visual confirmation before the agent turn starts.
- Clipboard reads happen only after an explicit command or registered shortcut.
- Encoded input length is bounded before base64 normalization; base64 structure, decoded image size, and raster signatures are then validated before attachment or preview, including user images replayed from session data.
- External preview conversion uses allowlisted executables without a shell, fixed arguments, time/output/resource limits, and a mode-`0600` input file in a private temporary directory that is removed after conversion.
- Converter output must normalize to exactly one printable 7-bit Sixel DCS payload; embedded terminal controls are rejected.
- Terminal-facing filenames, paths, and error messages have control characters replaced before rendering.
- Terminal image sequences are generated only in the current process; the extension does not register a serialized custom-message renderer that could replay terminal control data from session files.
- Clipboard images enter the recent cache only when their draft marker is submitted, not when they are merely previewed.
- Cache directories use mode `0700`, cache files use `0600`, and extension-owned files older than 24 hours are pruned on the next cache read or write by default.
- The package has no install lifecycle hook. Runtime dependencies are installed through normal package-manager resolution.

## Project structure

```text
pi-image-tools/
├── index.ts                    # Root entrypoint for Pi auto-discovery
├── src/
│   ├── index.ts                # Extension bootstrap and message flow
│   ├── commands.ts             # /paste-image command registration
│   ├── draft-image-confirmation.ts # UI-only pre-send image confirmation
│   ├── clipboard.ts            # Cross-platform clipboard image reading
│   ├── config.ts               # Runtime config loading and validation
│   ├── debug-logger.ts         # File-based debug logging
│   ├── errors.ts               # Shared error normalization
│   ├── image-mime.ts           # Shared image MIME and extension mapping
│   ├── imagemagick-limits.ts   # Shared external-converter resource limits
│   ├── image-size.ts           # Shared image byte-size limits
│   ├── recent-images.ts        # Recent image discovery and cache management
│   ├── half-block-thumbnail.ts # Text-cell thumbnail rendering for the transcript
│   ├── image-preview.ts        # Preview building and Sixel/native rendering
│   ├── inline-user-preview.ts  # Inline preview patching for user messages
│   ├── keybindings.ts          # Keyboard shortcut registration
│   ├── pending-images.ts       # Unique marker IDs and draft-to-payload resolution
│   ├── powershell.ts           # Shared PowerShell command runner
│   ├── sixel-protocol.ts       # Sixel protocol normalization and render lines
│   ├── terminal-image-width.ts # Terminal image width settings resolution
│   └── types.ts                # Shared TypeScript types
└── config/
    └── config.example.json     # Starter runtime config
```

## Troubleshooting

| Issue | Solution |
|-------|----------|
| `No image found in clipboard` | Confirm you copied an actual image, not text or a file path |
| Linux clipboard paste fails | Make sure you are in a graphical session and install `wl-clipboard` or `xclip` |
| Recent picker is empty | Add directories via `PI_IMAGE_TOOLS_RECENT_DIRS` or paste images from clipboard first so they enter the recent cache |
| `/paste-image recent` says it requires interactive mode | Run Pi in interactive TUI mode |
| `Alt+V` does nothing on macOS | Option/Alt is probably acting as a compose key. Use the recommended `Ctrl+V` setup near the top of this README; `/paste-image` is the fallback. |
| `Ctrl+V` uses Pi's built-in paste instead of this extension | Disable `app.clipboard.pasteImage` in Pi's `keybindings.json`, then restart Pi or reload extensions. |
| Sixel preview warning appears | On macOS/tmux, verify tmux advertises Sixel and ImageMagick can write Sixel; on Linux, install `img2sixel`; on Windows, install the PowerShell `Sixel` module. |
| Preview is rejected inside tmux | The extension could not prove that a visual preview would render. Do not rely on passthrough alone; satisfy the Sixel checks below or run Pi directly in an image-capable terminal. |

Sixel checks and installation examples:

```bash
# macOS/tmux: both commands must report Sixel support
tmux display-message -p '#{client_termfeatures}'
magick -list format | grep -i SIXEL

# Install ImageMagick on macOS when needed
brew install imagemagick

# Debian/Ubuntu
sudo apt install libsixel-bin
```

```powershell
Install-Module -Name Sixel -Scope CurrentUser -Force -AllowClobber
```

## Development

```bash
# Type-check
npm run build

# Run tests
npm run test

# Full verification
npm run check
```

### Dependency audit scope

Pi is a peer dependency for extension consumers and a development dependency here for compatibility tests. Pi 0.83's published npm shrinkwrap pins `brace-expansion@5.0.7`, which is covered by [GHSA-mh99-v99m-4gvg](https://github.com/advisories/GHSA-mh99-v99m-4gvg). npm intentionally does not let a consuming project override a dependency's shrinkwrap, so a full development-tree `npm audit` reports that Pi-owned advisory.

The extension does not package Pi or its development dependencies. Until Pi publishes a corrected shrinkwrap, use `npm audit --omit=dev` as the production-package gate and report the full-audit exception explicitly in reviews. Do not add an install lifecycle hook or rewrite generated lock data to conceal the upstream finding.

## Related Pi Extensions

- [pi-tool-display](https://github.com/MasuRii/pi-tool-display) — Compact tool rendering and diff visualization
- [pi-hide-messages](https://github.com/MasuRii/pi-hide-messages) — Hide older chat messages without losing context
- [pi-startup-redraw-fix](https://github.com/MasuRii/pi-startup-redraw-fix) — Fix terminal redraw glitches on startup
- [pi-smart-voice-notify](https://github.com/MasuRii/pi-smart-voice-notify) — Multi-channel TTS and sound notifications

## License

[MIT](LICENSE)
