# macOS signing and load checks

## First release audit

The Apple Silicon DMG for `v1.5.5-nipcat.1` at `0f77e3f9` had SHA-256 `4852b4e288c1ebfdb39bb9060b46d8a7b5102a28ade2b39e38fe070c84b9f0ac`. The launch report identified a Library Validation failure while mapping `FlutterMacOS.framework/Versions/A/FlutterMacOS`.

Read-only inspection of the app, 19 framework bundles and all 22 physical Mach-O files found **zero different Team IDs**. All were arm64, `Signature=adhoc`, `TeamIdentifier=not set`, `flags=0x10002(adhoc,runtime)`. All 22 had the unsafe combination. The framework aliases resolve to `Versions/A` and count once. There were no app extensions, other executables or `.so` files.

| Runtime version | Mach-O count | Contents |
| --- | ---: | --- |
| 26.5.0 | 3 | `Contents/MacOS/RustDesk`, `Contents/MacOS/service`, `Contents/Frameworks/liblibrustdesk.dylib` |
| 26.5.0 | 17 | Frameworks named `FMDB`, `desktop_drop`, `desktop_multi_window`, `device_info_plus`, `file_selector_macos`, `flutter_custom_cursor`, `package_info_plus`, `path_provider_foundation`, `screen_retriever`, `sqflite`, `texture_rgba_renderer`, `uni_links_desktop`, `url_launcher_macos`, `video_player_avfoundation`, `wakelock_plus`, `window_manager`, `window_size` |
| 26.2.0 | 1 | `FlutterMacOS.framework` |
| 10.15.0 | 1 | `App.framework` |

Only the app executable had entitlements. Under `com.apple.security`, `app-sandbox` was false and `cs.allow-jit`, `device.audio-input`, `device.camera` and `network.client` were true. The nested binaries had none. The original app passed deep strict verification. A separate minimal executable and library signed ad hoc with runtime reproduced the same dyld error. Clearing runtime allowed the pair to load. Two absent teams cannot establish same-team ownership under Library Validation.

## Release checks

- Run `bash .github/scripts/sign-macos-app.sh "$app" - flutter/macos/Runner/Release.entitlements` on a disposable build. The script signs physical Mach-O files and nested bundles from deepest to shallowest, then applies the release entitlements to the outer app. Ad-hoc code uses flags `0x2`. Developer ID code requires a single team, runtime flags and timestamped signing. No Library Validation exception is added.
- Use `python3 -B .github/scripts/macos_signing.py verify "$app" adhoc` for a standalone signature audit. The gate verifies the entire bundle and every Mach-O, including all architecture slices. It rejects missing code, mixed teams and unexpected flags.
- Run `python3 -B .github/scripts/macos_load_smoke.py "$app" adhoc` before packaging and repeat with the final DMG path. Use `developer` for a Developer ID build. DMGs mount read-only and detach on failures too. A failed gate prevents the Mac manifest and upload.
- The probe executes each binary under `sandbox-exec` with an isolated home, blocked network, writes, forks and Mach lookup, and a 20-second timeout. `DYLD_JUST_BUILD_CLOSURE=1` asks dyld to load dependencies and stop before constructors and main. A compiled control returns 91 or 92 if either runs. The gate stops before launching RustDesk if the control fails. Ad-hoc runs also require dyld image traces. Hardened Runtime filters tracing, so that path checks the runtime control and process results. Treat unsupported runner diagnostics as a release failure.

## Local regression evidence

The temporary copy of the first release passed `codesign --verify --deep --strict --all-architectures` after re-signing. All 22 files passed the ad-hoc audit. An independently constructed temporary UDZO image containing that copy passed the same checks after read-only mounting.

| Target | Before packaging | Mounted test DMG | Required mapped images |
| --- | ---: | ---: | --- |
| Control | 0 | 0 | `canary` |
| Client | 0 | 0 | `RustDesk`, `FlutterMacOS`, `liblibrustdesk.dylib` |
| Service | 0 | 0 | `service` |

Both runs stopped at dyld without SIGABRT. This covers initial loading only. GUI behavior, service registration, later dynamic loading, Gatekeeper, real Developer ID signing, notarization and hosted runner behavior still need separate validation. The local test used `hdiutil create` for the disposable image. It did not install an application or change the original release.
