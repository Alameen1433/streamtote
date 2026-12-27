"""Check that both ZIPs match the unpacked extensions used in browser tests."""
import argparse
import hashlib
import json
import re
from zipfile import ZipFile

from build import DIST, ROOT


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def verify(target, version):
    folder = DIST / target
    path = DIST / f"streamtote-{target}.zip"
    with ZipFile(path) as archive:
        names = archive.namelist()
        expected = {file.relative_to(folder).as_posix()
                    for file in folder.rglob("*") if file.is_file()}
        require(len(names) == len(expected) and set(names) == expected,
                f"{target}: archive contents differ from unpacked build")
        for name in names:
            require(archive.read(name) == (folder / name).read_bytes(),
                    f"{target}: archive mismatch for {name}")
        manifest = json.loads(archive.read("manifest.json"))
        require(manifest["manifest_version"] == 3 and manifest["version"] == version,
                f"{target}: invalid manifest version")
        background = manifest["background"]
        require(background.get("type") == "module", f"{target}: expected a module")
        if target == "firefox":
            require(background.get("scripts") == ["background.js"] and
                    "service_worker" not in background and
                    manifest["browser_specific_settings"]["gecko"]["id"] and
                    manifest["browser_specific_settings"]["gecko_android"]["strict_min_version"],
                    "Invalid Firefox background or extension ID")
        else:
            require(background.get("service_worker") == "background.js" and
                    "scripts" not in background, "Invalid Chromium service worker")
        refs = {"background.js", manifest["action"]["default_popup"], manifest["options_page"],
                *manifest["icons"].values(), *manifest["action"]["default_icon"].values()}
        for script in manifest["content_scripts"]:
            refs.update(script["js"])
        require(refs <= expected, f"{target}: missing files {refs - expected}")
    print(f"Verified {path.name} ({len(names)} files)")
    return f"{hashlib.sha256(path.read_bytes()).hexdigest()}  {path.name}\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--tag", help="Require vX.Y.Z matching manifest.json")
    args = parser.parse_args()
    version = json.loads((ROOT / "manifest.json").read_text())["version"]
    require(re.fullmatch(r"(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}", version),
            "Expected an X.Y.Z extension version")
    if args.tag is not None:
        require(args.tag == f"v{version}", f"Expected tag v{version}, got {args.tag}")
    sums = "".join(verify(target, version) for target in ("chromium", "firefox"))
    (DIST / "SHA256SUMS").write_text(sums, encoding="ascii")
