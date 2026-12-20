import { test } from "node:test"
import assert from "node:assert/strict"
import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"

const workflow = readFileSync(".github/workflows/nipcat-release.yml", "utf8")
const mac = workflow.split("\n  build-macos:\n")[1].split("\n  publish-release:\n")[0]

test("offline signing, inventory, dyld and mount regressions", () => {
  execFileSync("python3", ["-B", "scripts/nipcat-release/tests/test_macos_signing.py"], { stdio: "inherit" })
})

test("dispatch and call default to ad-hoc even with credentials and tag pushes retain signing", () => {
  assert.equal(workflow.match(/dry_run:\s+type: boolean\s+default: true/g)?.length, 2)
  const secretLines = mac.split("\n").filter(line => line.includes("secrets."))
  assert.equal(secretLines.length, 7)
  for (const line of secretLines) assert.match(line, /\$\{\{ inputs\.dry_run != true && .*secrets\./)
  assert.match(mac, /Import optional Developer ID\s+if: inputs\.dry_run != true && env\.HAS_CERT == 'true'/)
  assert.match(mac, /SIGNER: .*env\.HAS_CERT == 'true' && secrets\.MACOS_CODESIGN_IDENTITY \|\| '-'/)
  assert.match(mac, /Notarize when credentials are available\s+if: inputs\.dry_run != true && env\.SIGNING_MODE == 'developer'/)
  assert.match(mac, /if \[\[ "\$SIGNER" != - \]\]; then\s+test "\$DRY_RUN" = false\s+mode=developer/)
  assert.match(mac, /if \[\[ "\$mode" == developer \]\]; then codesign --timestamp/)
  const result = spawnSync("bash", [".github/scripts/sign-macos-app.sh", "missing.app", "Example", "rights"],
    { env: { DRY_RUN: "true", PATH: process.env.PATH }, encoding: "utf8" })
  assert.equal(result.status, 1)
  assert.match(result.stderr, /Dry runs must use ad-hoc signing/)
})

test("both macOS load gates block manifest generation and upload", () => {
  const steps = ["sign-macos-app.sh", "macos_load_smoke.py \"$app\" \"$mode\"", "create-dmg --icon",
    "xcrun stapler staple", "macos_load_smoke.py \"artifacts/rustdesk-$TAG-aarch64.dmg\" \"$SIGNING_MODE\"",
    "nipcat-release-notes.mjs package", "uses: actions/upload-artifact"]
  let previous = -1
  for (const step of steps) {
    const index = mac.indexOf(step)
    assert.ok(index > previous, `missing or out of order: ${step}`)
    previous = index
  }
  assert.doesNotMatch(mac.slice(mac.indexOf("Sign and package")), /continue-on-error|\|\| true/)
})
