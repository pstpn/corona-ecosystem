"""Verify the download set and the content of each archive. Write SHA-256 sums."""

import argparse
import hashlib
import json
import plistlib
import stat
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
GUIDE = "corona-guide.html"
SPEC = "openapi.json"
MAC = "corona-mac.zip"
SUMS = "sha256sums.txt"


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify_archive(path, version, build):
    mac = path.name == MAC
    if mac:
        folder = "Corona.app/Contents/"
        binary = "MacOS/Corona"
        expected = {
            binary,
            "Info.plist",
            "MacOS/corona-server",
            "Resources/Corona.icns",
            "Resources/license",
            "Resources/notice.txt",
            "Resources/ru.lproj/Localizable.strings",
            "_CodeSignature/CodeResources",
        }
    else:
        folder = path.stem + "/"
        windows = "-windows-" in path.name
        binary = "corona.exe" if windows else "corona"
        expected = {
            binary,
            "license",
            "notice.txt",
            GUIDE,
            SPEC,
            "start.bat" if windows else "start.sh",
        }
        if "-linux-" in path.name:
            expected.update({"deploy/corona.service", "deploy/install.sh"})
    with ZipFile(path) as archive:
        files = [info for info in archive.infolist() if not info.is_dir()]
        require(
            len(files) == len(expected)
            and {info.filename for info in files} == {folder + name for name in expected},
            f"Unexpected files in {path.name}",
        )
        require(archive.testzip() is None, f"Corrupt archive: {path.name}")
        for info in files:
            name = info.filename.removeprefix(folder)
            mode = info.external_attr >> 16
            require(not stat.S_ISLNK(mode), f"Symlink: {info.filename}")
            if name in {"corona", "MacOS/Corona", "MacOS/corona-server"} or name.endswith(".sh"):
                require(mode & 0o111, f"Not executable: {info.filename}")
            if name in {SPEC, GUIDE}:
                require(
                    archive.read(info) == (path.parent / name).read_bytes(),
                    f"Stale {info.filename}",
                )
        if mac:
            bundle = plistlib.loads(archive.read(folder + "Info.plist"))
            require(bundle["CFBundleShortVersionString"] == version, "Wrong Mac version")
            require(bundle["CFBundleVersion"] == build, "Wrong Mac build number")
    print(f"{path.name} passed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument(
        "--mac", action="store_true", help="Also require the universal Mac app archive"
    )
    parser.add_argument("--android", action="store_true", help="Include the verified Android APK")
    args = parser.parse_args()
    fields = dict(
        line.split(" = ", 1)
        for line in (ROOT / "release" / "version.properties").read_text().splitlines()
    )
    version = fields["CORONA_VERSION"]
    files = {GUIDE, SPEC}
    if args.android:
        files.add("corona-android.apk")
    for system in ("darwin", "linux", "windows"):
        files.update(f"corona-{system}-{arch}.zip" for arch in ("amd64", "arm64"))
    if args.mac:
        files.add(MAC)
    # Never include unrelated files from a previous build in the checksum list.
    for name in sorted(files):
        path = args.folder / name
        require(path.is_file() and not path.is_symlink(), f"Missing or linked package: {name}")
        if name.endswith(".zip"):
            verify_archive(path, version, fields["CORONA_BUILD"])
    require(
        json.loads((args.folder / SPEC).read_text())["info"]["version"] == version,
        "Wrong API version",
    )
    require((args.folder / SPEC).read_bytes() == (ROOT / "manual" / SPEC).read_bytes(), "Stale API")
    require(version in (args.folder / GUIDE).read_text(), "Wrong guide version")
    sums = "".join(
        f"{hashlib.sha256((args.folder / file).read_bytes()).hexdigest()}  {file}\n"
        for file in sorted(files)
    )
    (args.folder / SUMS).write_text(sums, encoding="utf-8")
    print(f"Corona {version} · {len(files)} verified files")


if __name__ == "__main__":
    main()
