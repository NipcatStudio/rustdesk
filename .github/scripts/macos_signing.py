"""Sign nested macOS code inside out and verify every architecture independently."""

from pathlib import Path
import plistlib
import re
import subprocess
import sys


MAGICS = {bytes.fromhex(m) for m in (
    "feedface", "cefaedfe", "feedfacf", "cffaedfe",
    "cafebabe", "bebafeca", "cafebabf", "bfbafeca",
)}
MAIN = Path("Contents/MacOS/RustDesk")
SERVICE = Path("Contents/MacOS/service")
FLUTTER = Path("Contents/Frameworks/FlutterMacOS.framework/Versions/A/FlutterMacOS")
CORE = Path("Contents/Frameworks/liblibrustdesk.dylib")


def inventory(app):
    binaries, bundles = [], []

    def scan(folder):
        for path in sorted(folder.iterdir()):
            if path.is_symlink():
                # Framework aliases point back into the bundle. Never sign through a link.
                path.resolve(strict=True).relative_to(app)
            elif path.is_dir():
                before = len(binaries)
                scan(path)
                if path.suffix in (".framework", ".app", ".appex", ".xpc") or (
                        path.suffix in (".bundle", ".plugin") and len(binaries) > before):
                    bundles.append(path)
            elif path.is_file():
                with path.open("rb") as stream:
                    if stream.read(4) in MAGICS:
                        binaries.append(path)
                    elif path.suffix in (".so", ".dylib"):
                        raise ValueError(f"Invalid native library: {path}")
            else:
                raise ValueError(f"Unexpected file type: {path}")

    scan(app)
    for required in (MAIN, SERVICE, FLUTTER, CORE):
        if app / required not in binaries:
            raise ValueError(f"Missing Mach-O: {required}")
    return binaries, bundles


def sign(app, identity, entitlements):
    binaries, bundles = inventory(app)
    # Explicitly clear Hardened Runtime for ad-hoc code. Two missing Team IDs
    # do not satisfy Library Validation, even if deep signature verification passes.
    options = ["--options", "0"] if identity == "-" else ["--options", "runtime", "--timestamp"]
    command = ["codesign", "--force", "--sign", identity, *options]
    for path in sorted(binaries + bundles, key=lambda p: len(p.parts), reverse=True):
        if path != app / MAIN:
            subprocess.run([*command, path], check=True)
    subprocess.run([*command, "--generate-entitlement-der", "--entitlements", entitlements, app], check=True)


def signature(info, mode):
    team = re.search(r"^TeamIdentifier=(.+)$", info, re.M)
    flags = re.search(r"^CodeDirectory .*? flags=(0x[0-9a-fA-F]+)\(", info, re.M)
    if not team or not flags:
        raise ValueError("Missing signing metadata")
    team = team[1]
    flags = int(flags[1], 16)
    if mode == "adhoc":
        if team != "not set" or flags != 0x2 or "Signature=adhoc" not in info.splitlines():
            raise ValueError("Expected only ad-hoc flags and no team")
    elif mode == "developer":
        if not re.fullmatch(r"[A-Z0-9]{10}", team) or flags != 0x10000 or not re.search(
                r"^Authority=Developer ID Application:", info, re.M):
            raise ValueError("Expected Developer ID Application with Hardened Runtime")
        if not re.search(r"^Timestamp=[ \t]*\S", info, re.M):
            raise ValueError("Developer ID requires a secure timestamp")
    else:
        raise ValueError("Unknown signing mode")
    return team


def verify(app, mode):
    binaries, _ = inventory(app)
    check = ["codesign", "--verify", "--strict", "--all-architectures"]
    subprocess.run([*check, "--deep", app], check=True)
    teams = set()
    for path in binaries:
        subprocess.run([*check, path], check=True)
        archs = subprocess.check_output(["lipo", "-archs", path], text=True).split()
        if not archs:
            raise ValueError(f"Missing architecture: {path}")
        for arch in archs:
            info = subprocess.check_output(["codesign", "-dvvv", "--arch", arch, path],
                                           text=True, stderr=subprocess.STDOUT)
            try:
                teams.add(signature(info, mode))
            except ValueError as error:
                raise ValueError(f"{path.relative_to(app)} ({arch}): {error}") from error
            if len(teams) != 1:
                raise ValueError(f"Inconsistent TeamIdentifier at {path.relative_to(app)} ({arch})")
    data = subprocess.check_output(["codesign", "-d", "--entitlements", ":-", app], stderr=subprocess.DEVNULL)
    entitlements = plistlib.loads(data)
    if entitlements.get("com.apple.security.device.audio-input") is not True:
        raise ValueError("Missing audio-input entitlement")
    if entitlements.get("com.apple.security.cs.disable-library-validation"):
        raise ValueError("Unexpected Library Validation exception")
    print(f"Verified {len(binaries)} Mach-O files, all architectures, uniform team and {mode} flags", flush=True)


if __name__ == "__main__":
    action, root, value, *extra = sys.argv[1:]
    app = Path(root).resolve(strict=True)
    if action == "sign":
        sign(app, value, *extra)
        verify(app, "adhoc" if value == "-" else "developer")
    elif action == "verify":
        verify(app, value)
    else:
        raise SystemExit("Expected sign or verify")
