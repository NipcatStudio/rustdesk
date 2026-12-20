# RustDesk desktop distribution

The Windows and macOS builds keep the RustDesk name and preferences. Both disable the stock update feed, including manual checks in the app. Install future builds from this project's Releases after checking the available signatures and SHA-256 sums. The existing installation and its services are outside the build workflow.

## Build and publish

Run **Nipcat RustDesk** on a reviewed branch with a tag such as `v1.5.5-nipcat.1`. Manual and reusable runs default to `dry_run=true`. An unused tag builds the selected commit without creating a tag or release. A published tag selects its original source commit. Choose both platforms or one of `windows` and `macos`. The default Mac runner is `macos-26`, with `macos-15` available for retries.

For publication, the release tag must already point to a commit on main with the matching upstream stable version as an ancestor. A tag push starts publication. To backfill a platform, select the existing tag, choose that platform and turn off dry run. Uploads preserve the release text and refuse to overwrite files with different digests. Use a new serial for changed binaries.

For `vX.Y.Z-nipcat.N` the MSI version is `X.Y.Z.N`. Windows Installer compares the first three fields and the package allows same-version upgrades. The Mac short version is `X.Y.Z` and the build number is `100 + N`. Use canonical decimal integers, with X and Y at most 255, Z at most 65535 and N from 0 through 9899. Each platform publishes a separate SHA256SUMS manifest.

## Apple signing

Without a certificate the workflow signs the app ad hoc. Gatekeeper may require separate approval. For Developer ID signing provide `MACOS_P12_BASE64`, `MACOS_P12_PASSWORD` and the unquoted `MACOS_CODESIGN_IDENTITY`. For notarization also provide `APPLE_ID`, `APPLE_TEAM_ID` and `APPLE_APP_PASSWORD`. Keep signing values in Actions secrets.

Dry runs always use ad-hoc signing and skip certificate import, timestamping and notarization. The [macOS signing and load checks](nipcat-macos-signing.md) run before packaging and on the final mounted image. Use a new release serial for the macOS fix. The original `v1.5.5-nipcat.1` image fails to launch.

## Review upstream changes

The weekly or manual check replays linear custom commits onto the upstream stable tag in a detached tree. It requires the reviewed workflow definitions to be unchanged. A clean run proposes a draft candidate. Resolve conflicts and nonlinear histories manually. The bot never updates main. Review the candidate and run both builds before adopting a new baseline. A merge commit in the customization range will stop the next automatic replay.

The repository must allow Actions to open pull requests for candidate review. When Issues are enabled a failed replay opens a blocker there. Otherwise it uses a draft pull request. No release credentials are required in the build jobs.
