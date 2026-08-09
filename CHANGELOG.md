# Changelog

## [Unreleased]

### Added
- Added a half-block text thumbnail for the persistent transcript preview, so submitted images no longer park a resident terminal image object in a region the TUI repaints continuously.
- Added `PI_IMAGE_TOOLS_DISABLE_THUMBNAIL` to opt out of transcript thumbnails.
- Added a UI-only **NOT SENT** confirmation before clipboard or recent images enter the draft.
- Added configurable 24-hour cache expiry and a cache-disable environment switch.
- Added raster-signature validation for clipboard and recent-file image payloads.
- Added unique attachment-marker IDs so deleting one of several images cannot attach the wrong pending payload.
- Added submit-time visual confirmation for images attached through Pi's built-in paste path.
- Added a macOS/tmux Sixel fallback that runs only after tmux advertises Sixel support and ImageMagick reports a Sixel writer.

### Changed
- Deferred clipboard-image cache writes until the attachment marker is actually submitted.
- Hardened cache and opt-in debug-log permissions to `0700` directories and `0600` files.
- Enforced image byte limits before and after external transcoding and applied bounded ImageMagick area, memory, map, and disk limits.
- Extended peer compatibility through Pi 0.83, smoke-tested the `Ctrl+V` flow on Pi 0.83, and pinned the development TypeScript toolchain.
- Documented the recommended macOS `Ctrl+V` workflow prominently, including the two-Enter send flow, `/paste-image` fallback, and the Option/Alt compose-key caveat.

### Fixed
- Fixed the submitted-image preview flickering several times per second inside tmux. The transcript no longer holds a Sixel image; multiplexers redraw resident images at the end of every synchronized-output frame, which re-transmitted the whole payload at the TUI's render rate.
- Fixed the Kitty transcript preview re-transmitting its payload on every frame: the `Image` instance is now reused per preview item instead of being reconstructed inside `render()`, which had minted a new Kitty image id each frame.
- Fixed the Sixel confirmation preview leaving an orphaned image behind. Reserved rows now render as a space so they change when the preview closes, releasing the multiplexer's copy.
- Required every image to render during visual confirmation and rejected submissions above the three-image preview limit.
- Bounded encoded input before base64 normalization, rejected malformed base64 before decoding, and validated session-replayed image payloads before native or Sixel preview rendering.
- Rejected Sixel converter output containing embedded terminal controls and sanitized control characters in terminal-facing filenames, paths, and errors.
- Removed unverified WezTerm/iTerm2 tmux passthrough after a real-terminal smoke test produced a blank preview; macOS/tmux now uses the verified Sixel fallback and otherwise fails closed.
- Increased the bounded macOS Sixel capability-probe timeout to avoid false negatives during cold Pi startup.

### Removed
- Removed the install lifecycle hook that delegated to an unpinned script outside this package.
- Removed the ineffective `brace-expansion` override because npm cannot supersede Pi's published shrinkwrap; production audit scope and the upstream development advisory are documented instead.
- Removed the legacy serialized preview-message renderer so session data cannot supply terminal control sequences.

## [1.4.0] - 2026-07-03

### Added
- Added an `enabled` config toggle to disable the extension without uninstalling. ([7c176b9](https://github.com/MasuRii/pi-image-tools/commit/7c176b9402e0681f23e91258fde4b5f8139aa14d))

### Changed
- Widened Pi peer dependency ranges to 0.80 and added security dependency overrides. ([04f6847](https://github.com/MasuRii/pi-image-tools/commit/04f6847f3d29f50c63d5b069293b2dbff2f7bc64))
- Extracted a shared provider base class and preview logging to reduce duplication. ([7c176b9](https://github.com/MasuRii/pi-image-tools/commit/7c176b9402e0681f23e91258fde4b5f8139aa14d))

### Fixed
- Restricted clipboard and transcode commands to an allowlist to prevent command injection. ([27c9a0b](https://github.com/MasuRii/pi-image-tools/commit/27c9a0b7f549bb248ff2544243c5f0dc7299b562))

## [1.3.1] - 2026-06-16

### Fixed
- Default paste-image shortcuts now avoid Pi built-in shortcut conflicts on all platforms, including macOS. Previously macOS defaulted to overriding Pi's built-in `ctrl+v` image paste binding and printed a startup conflict warning. (reported by @gaodes in [#8](https://github.com/MasuRii/pi-image-tools/issues/8))
- Transcode clipboard images that arrive in MIME types model providers reject (most notably `image/bmp` from WSLg's Wayland clipboard bridge for Windows clipboard images, and `image/tiff` from some macOS sources) into PNG via ImageMagick before attaching them. Previously, pasting a Windows screenshot inside WSL produced an `Unknown image type: image/bmp` error from the model provider that blocked the message from being sent. (contributed by @codeviking428 in [#9](https://github.com/MasuRii/pi-image-tools/pull/9))

## [1.3.0] - 2026-06-01

### Added
- Added a provider registry for platform-specific clipboard readers.
- Added macOS `pngpaste` and `osascript` clipboard fallbacks.
- Added an inline preview queue and chat component for user image previews.

### Changed
- Deferred preview, clipboard, and recent-image module loading from the extension entrypoint.
- Made shortcut conflict defaults platform-aware.
- Updated Pi peer dependency ranges and the optional clipboard dependency for 0.78-compatible runtimes.

### Fixed
- Improved shell and session handling for clipboard command providers.

## [1.2.1] - 2026-05-26

### Changed
- Widened `@earendil-works/pi-coding-agent` and `@earendil-works/pi-tui` peer dependency ranges to `^0.74.0 || ^0.75.0`.

## [1.2.0] - 2026-05-22

### Added
- Added Linux Sixel previews through `img2sixel` detection and conversion when the converter is available on `PATH`.
- Added asynchronous image preview conversion so user-message previews can fall back without blocking the TUI.

### Changed
- Updated Pi peer dependencies and runtime imports to the `@earendil-works` scope.
- Improved preview setup diagnostics so missing Sixel converters report actionable fallback warnings.

### Fixed
- Hardened debug logging with redaction and asynchronous file writes while keeping logging disabled by default.

## [1.1.0] - 2026-05-03

### Added
- Added centralized image MIME, image-size, PowerShell, and error utilities used by clipboard, preview, attachment, and recent-image flows.
- Added size-limit enforcement for image attachments, recent-cache writes, recent-image loads, and Sixel preview conversion through `PI_IMAGE_TOOLS_MAX_IMAGE_BYTES`.

### Changed
- Reworked recent-image caching to use an extension-owned cache directory with safe pruning that preserves user files.
- Reworked Sixel preview rendering to use an existing PowerShell `Sixel` module only, normalize converter output into complete terminal sequences, and fall back to native previews with actionable warnings.
- Reworked terminal image width resolution to honor Pi project/global `terminal.imageWidthCells` settings with a documented default fallback.

### Fixed
- Prevented extension debug logging from writing terminal output; debug events now remain file-based and disabled by default.
- Preserved Sixel, Kitty, and iTerm inline image protocol rows during preview width fitting.

## [1.0.11] - 2026-04-25

### Changed
- Avoid Pi's built-in image paste shortcut by default while preserving the previous primary shortcut when users disable or rebind `app.clipboard.pasteImage` (thanks to @danielcherubini for reporting this in PR #3).
- Replaced the placeholder `enabled` config with validated `debug`, explicit `shortcuts.pasteImage`, configurable built-in conflict avoidance, and built-in warning suppression settings.
- Removed obsolete packaged README image assets now that the README uses a GitHub-hosted image.

## [1.0.9] - 2026-04-01

### Changed
- Updated README image to use HTML tag for better npm display compatibility
- Added npm keywords for improved package discoverability
- Added Related Pi Extensions cross-linking section to README

## [1.0.8] - 2026-04-01

### Changed
- Updated `@mariozechner/pi-coding-agent` and `@mariozechner/pi-tui` peer dependencies to ^0.64.0

## [1.0.7] - 2026-03-23

### Changed
- Updated `@mariozechner/pi-coding-agent` and `@mariozechner/pi-tui` peer dependencies to ^0.62.0

## [1.0.6] - 2026-03-12

### Changed
- Updated AWS SDK client-bedrock-runtime to 3.1005.0

## [1.0.5] - 2026-03-12

### Changed
- Updated AWS SDK client-bedrock-runtime to 3.1005.0

## [1.0.4] - 2026-03-07

### Added
- Added Linux clipboard image support via `wl-paste` and `xclip` fallback readers.
- Added Linux and macOS default recent-image discovery locations so the recent picker works beyond Windows.
- Added non-Windows image paste shortcuts including `Ctrl+V` in addition to the existing alternate bindings.

### Changed
- Updated README documentation to reflect current cross-platform support, clipboard backends, recent-image discovery behavior, and inline preview details.

### Fixed
- Removed the Windows-only extension gate so supported non-Windows platforms can register commands and shortcuts.
- Preserved Kitty and iTerm inline image protocol rows during preview width fitting, alongside the existing Sixel-safe handling.
- Improved clipboard reader error handling so unsupported environments report missing backends more clearly.

## [1.0.3] - 2026-03-04

### Fixed
- Use absolute GitHub raw URL for README image to fix npm display

## [1.0.2] - 2026-03-04

### Changed
- Rewrote README.md with professional documentation standards
- Added comprehensive feature documentation, configuration reference, and usage examples

## 1.0.0

- Standardized repository layout to `src/` + root shim entrypoint.
- Added TypeScript/Bundler project config, package metadata, and publish whitelist.
- Added standard docs, license, and initial runtime config files.
