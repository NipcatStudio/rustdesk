"""Offline tests with synthetic code and mocked macOS commands."""

from io import StringIO
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[3] / ".github/scripts"))
import macos_signing as signing
import macos_load_smoke as smoke


ADHOC = "CodeDirectory v=20500 flags=0x2(adhoc)\nTeamIdentifier=not set\nSignature=adhoc"
DEVELOPER = ("CodeDirectory v=20500 flags=0x10000(runtime)\nTeamIdentifier=ABCDEFGHIJ\n"
             "Authority=Developer ID Application: Example\nTimestamp=Dec 20, 2026 at 12:00:00 PM")


class SigningTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.app = Path(temp.name).resolve() / "RustDesk.app"
        self.helper = Path("Contents/PlugIns/Example.appex/Contents/MacOS/helper")
        self.plugin = Path("Contents/PlugIns/Example.appex/Contents/Frameworks/P.framework/Versions/A/P")
        for name in [signing.MAIN, signing.SERVICE, signing.CORE, signing.FLUTTER,
                     self.helper, self.plugin, Path("Contents/Resources/deep/native.so")]:
            path = self.app / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(bytes.fromhex("cffaedfe"))
        (self.app / "alias").symlink_to(self.helper)

    def test_inside_out_both_modes(self):
        for identity in ("-", "Example"):
            with patch("subprocess.run") as run:
                signing.sign(self.app, identity, "rights.plist")
            commands = [call.args[0] for call in run.call_args_list]
            targets = [cmd[-1] for cmd in commands]
            self.assertEqual(len(targets), 10)
            self.assertEqual(targets[-1], self.app)
            self.assertNotIn(self.app / "alias", targets)
            self.assertNotIn(self.app / signing.MAIN, targets)
            self.assertIn(self.app / signing.SERVICE, targets)
            self.assertIn(self.app / "Contents/Resources/deep/native.so", targets)
            for nested in (self.plugin, self.helper, signing.FLUTTER):
                position = targets.index(self.app / nested)
                for parent in nested.parents:
                    if parent.suffix in (".framework", ".appex"):
                        self.assertLess(position, targets.index(self.app / parent))
                        position = targets.index(self.app / parent)
            for cmd in commands:
                self.assertEqual("--timestamp" in cmd, identity != "-")
                self.assertEqual(cmd[cmd.index("--options") + 1], "0" if identity == "-" else "runtime")
                self.assertEqual("--entitlements" in cmd, cmd[-1] == self.app)
                self.assertNotIn("--deep", cmd)

    def test_missing_service_and_external_symlink(self):
        (self.app / "outside").symlink_to(self.app.parent)
        with self.assertRaises(ValueError):
            signing.inventory(self.app)
        (self.app / "outside").unlink()
        (self.app / signing.SERVICE).unlink()
        with self.assertRaisesRegex(ValueError, "Missing Mach-O"):
            signing.inventory(self.app)

    def test_first_release_flags_rejected_even_when_team_matches(self):
        self.assertEqual(signing.signature(ADHOC, "adhoc"), "not set")
        self.assertEqual(signing.signature(DEVELOPER, "developer"), "ABCDEFGHIJ")
        for invalid in (ADHOC.replace("0x2(adhoc)", "0x10002(adhoc,runtime)"),
                        ADHOC.replace("not set", "ABCDEFGHIJ"), DEVELOPER, ""):
            with self.assertRaises(ValueError):
                signing.signature(invalid, "adhoc")
        for invalid in (ADHOC, DEVELOPER.replace("0x10000", "0x0"), DEVELOPER.replace("Authority", "Other")):
            with self.assertRaises(ValueError):
                signing.signature(invalid, "developer")

    def test_developer_requires_secure_timestamp(self):
        self.assertEqual(signing.signature(DEVELOPER, "developer"), "ABCDEFGHIJ")
        missing = DEVELOPER.split("\nTimestamp=")[0]
        for invalid in (missing, missing + "\nTimestamp=  ", DEVELOPER.replace("Timestamp=", "Signed Time="),
                        DEVELOPER.replace("Timestamp=", "OtherTimestamp=")):
            with self.assertRaisesRegex(ValueError, "timestamp"):
                signing.signature(invalid, "developer")

    def test_team_mismatch_on_second_slice_fails_despite_deep_verify(self):
        def output(cmd, **kwargs):
            if cmd[0] == "lipo":
                return "arm64 x86_64"
            if cmd[-1] == self.app / self.helper and "x86_64" in cmd:
                return DEVELOPER.replace("ABCDEFGHIJ", "1234567890")
            return DEVELOPER
        with patch("subprocess.run") as run, patch("subprocess.check_output", side_effect=output):
            with self.assertRaisesRegex(ValueError, "Inconsistent TeamIdentifier.*helper.*x86_64"):
                signing.verify(self.app, "developer")
        self.assertIn("--deep", run.call_args_list[0].args[0])
        self.assertIn("--strict", run.call_args_list[0].args[0])

    def test_dyld_crash_or_missing_trace_aborts(self):
        binary = self.app / signing.MAIN
        trace = f"dyld[9]: <uuid> {binary}\n"
        for code, log in ((-6, trace), (91, ""), (0, ""), (0, trace + "different Team IDs")):
            with patch("subprocess.run", return_value=subprocess.CompletedProcess([], code, "", log)):
                with self.assertRaises(RuntimeError):
                    smoke.launch(binary, self.app.parent, [binary])
        with patch("subprocess.run", return_value=subprocess.CompletedProcess([], 0, "", trace)) as run:
            with self.assertRaisesRegex(RuntimeError, "FlutterMacOS"):
                smoke.launch(binary, self.app.parent, [binary, self.app / signing.FLUTTER])
            cmd = run.call_args.args[0]
            self.assertIn("DYLD_JUST_BUILD_CLOSURE=1", cmd)
            self.assertIn("/usr/bin/sandbox-exec", cmd)
            self.assertIn(f"HOME={self.app.parent}", cmd)
            self.assertEqual(run.call_args.kwargs["env"], {})
            self.assertEqual(run.call_args.kwargs["timeout"], 20)

    def test_canary_failure_prevents_launch(self):
        with patch.object(smoke, "verify"), patch("subprocess.run"), \
                patch.object(smoke, "launch", side_effect=RuntimeError) as launch:
            with self.assertRaises(RuntimeError):
                smoke.smoke(self.app, "developer")
            self.assertEqual(launch.call_count, 1)
            self.assertEqual(launch.call_args.args[0].name, "canary")

    def test_dmg_detaches_after_failure(self):
        with patch("subprocess.run") as run:
            with self.assertRaisesRegex(ValueError, "must contain"):
                smoke.smoke_dmg("test.dmg", "adhoc")
        attach, detach = [call.args[0] for call in run.call_args_list]
        self.assertIn("-readonly", attach)
        self.assertEqual(run.call_args_list[0].kwargs["stdin"], subprocess.DEVNULL)
        self.assertEqual(detach, ["hdiutil", "detach", attach[-2]])
        self.assertFalse(attach[-2].exists())

    def run_mounted(self, failures, primary=None):
        # Simulate the mount without launching any code or touching real disks.
        busy = subprocess.CalledProcessError(1, "hdiutil detach", stderr="Resource busy")
        with patch("subprocess.run", side_effect=[None] + [busy] * failures + [None]) as run, \
                patch("time.sleep") as sleep, patch("tempfile.mkdtemp", return_value=str(self.app.parent)), \
                patch.object(smoke, "smoke", side_effect=primary), patch.object(Path, "is_mount", return_value=True):
            self.run_calls = run
            self.sleep_calls = sleep
            smoke.smoke_dmg("test.dmg", "adhoc")

    def test_transient_detach_failure_retries_without_force(self):
        self.run_mounted(2)
        self.assertEqual(self.run_calls.call_count, 4)
        self.assertEqual([call.args[0] for call in self.sleep_calls.call_args_list], [1, 2])
        for call in self.run_calls.call_args_list[1:]:
            self.assertEqual(call.args[0], ["hdiutil", "detach", self.app.parent])

    def test_force_is_last_resort_and_final_failure_blocks_success(self):
        self.run_mounted(6)
        self.assertEqual(self.run_calls.call_count, 8)
        for call in self.run_calls.call_args_list[1:-1]:
            self.assertNotIn("-force", call.args[0])
        self.assertIn("-force", self.run_calls.call_args.args[0])
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_mounted(7)
        self.assertEqual(self.run_calls.call_count, 8)
        self.assertEqual(self.sleep_calls.call_count, 6)

    def test_detach_failure_logs_and_preserves_primary_exception(self):
        failure = RuntimeError("dyld failed")
        with patch("sys.stderr", new_callable=StringIO) as log, self.assertRaises(RuntimeError) as caught:
            self.run_mounted(7, failure)
        self.assertIs(caught.exception, failure)
        self.assertIn("detach", log.getvalue())
        self.assertEqual(self.run_calls.call_count, 8)


if __name__ == "__main__":
    unittest.main()
