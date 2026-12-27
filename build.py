"""Build unpacked Chromium and Firefox extensions and unsigned ZIP archives."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parent
DIST = ROOT / "dist"
SOURCES = ["content", "downloader", "icons", "lib", "player", "popup", "settings", "vendor"]


def build(target):
    manifest = json.loads((ROOT / "manifest.json").read_text())
    if target == "firefox":
        manifest.pop("minimum_chrome_version")
        background = manifest["background"]
        background["scripts"] = [background.pop("service_worker")]
        manifest["browser_specific_settings"] = {"gecko": {
            # Keep the original add-on ID so existing Firefox profiles retain their settings.
            "id": "media-grabber@personal.invalid",
            "strict_min_version": "140.0",
            "data_collection_permissions": {"required": ["none"]},
        }, "gecko_android": {"strict_min_version": "142.0"}}

    output = DIST / target
    output.mkdir(parents=True, exist_ok=True)
    files = {"manifest.json": (json.dumps(manifest, indent=2) + "\n").encode(),
             "background.js": (ROOT / "background.js").read_bytes(),
             "LICENSE": (ROOT / "LICENSE").read_bytes()}
    for folder in SOURCES:
        for source in sorted((ROOT / folder).iterdir()):
            if source.is_file() and (source.suffix in {".js", ".mjs", ".html", ".css", ".png"}
                                     or source.name.endswith("-LICENSE")):
                files[source.relative_to(ROOT).as_posix()] = source.read_bytes()
    with ZipFile(DIST / f"streamtote-{target}.zip", "w", ZIP_DEFLATED) as archive:
        for name, data in files.items():
            dest = output / name
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(data)
            archive.writestr(name, data)
    print(f"{target} {manifest['version']} · {len(files)} files · {output}")


if __name__ == "__main__":
    for browser in ("chromium", "firefox"):
        build(browser)
