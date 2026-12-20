"""Exercise the real dyld launch path without running application entry points."""

from pathlib import Path
import subprocess
import sys
import tempfile
import time

from macos_signing import CORE, FLUTTER, MAIN, SERVICE, verify


# Defense in depth if a future dyld stops honoring the closure diagnostic.
PROFILE = """(version 1)(allow default)
(deny file-write*)(deny network*)(deny process-fork)(deny mach-lookup)
(deny signal)(deny mach-register)"""
CANARY = """#include <unistd.h>
__attribute__((constructor)) static void init(void) { _exit(91); }
int main(void) { return 92; }
"""


def launch(binary, home, expected):
    # Set diagnostics *after* the platform executables (SIP strips DYLD_*).
    result = subprocess.run([
        "/usr/bin/sandbox-exec", "-p", PROFILE, "/usr/bin/env", "-i",
        f"HOME={home}", f"CFFIXED_USER_HOME={home}", f"TMPDIR={home}",
        "DYLD_JUST_BUILD_CLOSURE=1", "DYLD_PRINT_LIBRARIES=1", binary,
    ], cwd=home, env={}, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=20)
    if result.returncode != 0 or result.stdout or any(message in result.stderr for message in (
            "Library not loaded", "different Team IDs", "Symbol not found", "code signature invalid")):
        raise RuntimeError(f"{binary.name}: dyld exit={result.returncode}, {result.stderr[-1500:]}")
    lines = result.stderr.splitlines()
    for image in expected:
        if not any(line.startswith("dyld[") and line.endswith(" " + str(image)) for line in lines):
            raise RuntimeError(f"Missing dyld load evidence for {image.name}")
    evidence = f"mapped={[p.name for p in expected]}" if expected else "Hardened Runtime (trace filtered)"
    print(f"{binary.name}: dyld closure exit=0, {evidence}", flush=True)


def smoke(app, mode):
    verify(app, mode)
    with tempfile.TemporaryDirectory() as temp:
        home = Path(temp).resolve()
        # Fail closed before touching either executable if dyld would reach user
        # code. Hardened Runtime filters library tracing, so test that mode too.
        canary = home / "canary"
        subprocess.run(["/usr/bin/clang", "-x", "c", "-", "-o", canary],
                       input=CANARY, text=True, check=True)
        if mode == "developer":
            subprocess.run(["codesign", "--force", "--sign", "-", "--options", "runtime", canary], check=True)
        launch(canary, home, [canary] if mode == "adhoc" else [])
        for target in (MAIN, SERVICE):
            expected = [app / target] if mode == "adhoc" else []
            if target == MAIN and mode == "adhoc":
                expected.extend([app / FLUTTER, app / CORE])
            launch(app / target, home, expected)


def detach(mount):
    # Indexing can keep a newly mounted image busy for a few seconds.
    for attempt in range(7):
        force = attempt == 6
        command = ["hdiutil", "detach", mount]
        if force:
            command.append("-force")
        try:
            subprocess.run(command, stdin=subprocess.DEVNULL, check=True, timeout=20)
            return
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
            if force:
                raise
            time.sleep(min(2 ** attempt, 4))


def smoke_dmg(image, mode):
    mount = Path(tempfile.mkdtemp()).resolve()
    passed = False
    try:
        subprocess.run(["hdiutil", "attach", "-readonly", "-nobrowse", "-noautoopen",
                        "-mountpoint", mount, image], stdin=subprocess.DEVNULL, check=True)
        try:
            app = mount / "RustDesk.app"
            if app.is_symlink() or not app.is_dir():
                raise ValueError("DMG must contain RustDesk.app")
            smoke(app, mode)
            passed = True
        finally:
            try:
                detach(mount)
            except (OSError, subprocess.SubprocessError) as error:
                if passed:
                    raise
                print(f"DMG detach also failed: {error}", file=sys.stderr)
    finally:
        # Never recursively remove a mount point, even on a failed detach.
        try:
            if mount.exists() and not mount.is_mount():
                mount.rmdir()
        except OSError as error:
            print(f"Could not remove mount directory: {error}", file=sys.stderr)


if __name__ == "__main__":
    source, signing_mode = sys.argv[1:]
    path = Path(source).resolve(strict=True)
    if path.suffix == ".dmg":
        smoke_dmg(path, signing_mode)
    elif path.suffix == ".app":
        smoke(path, signing_mode)
    else:
        raise SystemExit("Expected .app or .dmg")
