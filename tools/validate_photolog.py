#!/usr/bin/env python3
"""
validate_photolog.py - inspect and validate .photolog packages (schema 1.x).

Standard library only (Python 3.9+). If the `jsonschema` package is installed,
the manifest is additionally validated against docs/schema/photolog-manifest.schema.json.

Usage:
    python validate_photolog.py PACKAGE.photolog [PACKAGE2.photolog ...]
    python validate_photolog.py --json PACKAGE.photolog      # machine-readable report
    python validate_photolog.py --extract OUTDIR PACKAGE.photolog

Exit codes: 0 = all packages valid, 1 = at least one invalid, 2 = usage error.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import zipfile
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path, PurePosixPath

FORMAT_ID = "photolog"
SUPPORTED_MAJOR = 1
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$", re.I)
SCHEMA_PATH = Path(__file__).resolve().parent.parent / "docs" / "schema" / "photolog-manifest.schema.json"


@dataclass
class Report:
    package: str
    ok: bool = False
    errors: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    export_id: str | None = None
    exported_at: str | None = None
    part: str | None = None
    projects: list[dict] = field(default_factory=list)
    files_verified: int = 0
    bytes_verified: int = 0


def is_iso(s) -> bool:
    if not isinstance(s, str):
        return False
    try:
        datetime.fromisoformat(s.replace("Z", "+00:00"))
        return True
    except ValueError:
        return False


def safe_relpath(p) -> bool:
    if not isinstance(p, str) or not p or p.startswith("/") or "\\" in p or re.match(r"^[A-Za-z]:", p):
        return False
    return ".." not in PurePosixPath(p).parts


def validate(path: str) -> tuple[Report, dict | None, zipfile.ZipFile | None]:
    r = Report(package=path)
    try:
        zf = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as e:
        r.errors.append(f"Not a readable ZIP archive: {e}")
        return r, None, None

    bad = zf.testzip()
    if bad:
        r.errors.append(f"ZIP CRC check failed for {bad}")

    try:
        manifest = json.loads(zf.read("manifest.json").decode("utf-8"))
    except KeyError:
        r.errors.append("manifest.json is missing")
        return r, None, zf
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        r.errors.append(f"manifest.json is not valid JSON: {e}")
        return r, None, zf

    if manifest.get("format") != FORMAT_ID:
        r.errors.append(f"format is {manifest.get('format')!r}, expected {FORMAT_ID!r}")
        return r, manifest, zf
    ver = str(manifest.get("schemaVersion", ""))
    try:
        major = int(ver.split(".")[0])
    except ValueError:
        major = -1
    if major < 1 or major > SUPPORTED_MAJOR:
        r.errors.append(f"Unsupported schemaVersion {ver!r} (this validator supports {SUPPORTED_MAJOR}.x)")
        return r, manifest, zf

    # Optional strict JSON Schema validation
    try:
        import jsonschema  # type: ignore

        if SCHEMA_PATH.exists():
            schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
            for err in sorted(jsonschema.Draft202012Validator(schema).iter_errors(manifest), key=lambda e: list(e.path))[:20]:
                r.errors.append(f"schema: {'/'.join(map(str, err.path)) or '(root)'}: {err.message}")
    except ImportError:
        pass

    missing_keys = [k for k in ("exportId", "exportedAt", "generator", "part", "projects", "templates", "files", "warnings") if k not in manifest]
    for key in missing_keys:
        r.errors.append(f"manifest.{key} is missing")
    if missing_keys:
        return r, manifest, zf

    r.export_id = manifest["exportId"]
    r.exported_at = manifest["exportedAt"]
    r.part = f"{manifest['part'].get('index')}/{manifest['part'].get('count')}"
    r.warnings.extend(manifest.get("warnings", []))
    if not UUID_RE.match(str(r.export_id)):
        r.errors.append("exportId is not a UUID")
    if not is_iso(r.exported_at):
        r.errors.append("exportedAt is not ISO 8601")

    names = set(zf.namelist())
    listed: dict[str, dict] = {}
    for f in manifest["files"]:
        p = f.get("path")
        if not safe_relpath(p):
            r.errors.append(f"Unsafe or non-relative path: {p!r}")
            continue
        if p in listed:
            r.errors.append(f"Duplicate file entry: {p}")
        listed[p] = f
        if not SHA_RE.match(str(f.get("sha256", ""))):
            r.errors.append(f"Bad sha256 for {p}")
            continue
        if p not in names:
            r.errors.append(f"Missing file: {p}")
            continue
        h = hashlib.sha256()
        size = 0
        try:
            with zf.open(p) as fh:
                for chunk in iter(lambda: fh.read(1 << 20), b""):
                    h.update(chunk)
                    size += len(chunk)
        except (zipfile.BadZipFile, OSError) as e:
            r.errors.append(f"Unreadable entry {p}: {e}")
            continue
        if size != f.get("bytes"):
            r.errors.append(f"Size mismatch: {p} ({size} != {f.get('bytes')})")
        elif h.hexdigest() != f["sha256"]:
            r.errors.append(f"Hash mismatch (corrupted): {p}")
        else:
            r.files_verified += 1
            r.bytes_verified += size

    single_part = manifest["part"].get("count") == 1
    seen_ids: set[str] = set()
    for proj in manifest["projects"]:
        pid = proj.get("id")
        if pid in seen_ids:
            r.errors.append(f"Duplicate project id {pid}")
        seen_ids.add(pid)
        area_ids = {a.get("id") for a in proj.get("areas", [])}
        photos = proj.get("photos", [])
        orders = [ph.get("order") for ph in photos]
        if orders != sorted(orders):
            r.warnings.append(f"Project {proj.get('name')!r}: photos are not listed in display order")
        gps_count = 0
        for ph in photos:
            phid = ph.get("id")
            if phid in seen_ids:
                r.errors.append(f"Duplicate photo id {phid}")
            seen_ids.add(phid)
            files = ph.get("files", {})
            for role, p in files.items():
                if p is not None and p not in listed:
                    r.errors.append(f"Photo {phid}: {role} file {p} not listed in manifest.files")
            orig = files.get("original")
            if orig is None:
                r.warnings.append(f"Photo {phid}: no original image (metadata only)")
            elif orig in listed and listed[orig]["sha256"] != ph.get("sha256"):
                r.errors.append(f"Photo {phid}: original hash differs from photo record")
            if ph.get("areaId") and ph["areaId"] not in area_ids:
                r.warnings.append(f"Photo {phid}: unknown areaId")
            for k in ("capturedAt", "importedAt"):
                if ph.get(k) is not None and not is_iso(ph[k]):
                    r.errors.append(f"Photo {phid}: {k} is not ISO 8601")
            gps = ph.get("gps")
            if gps:
                gps_count += 1
                if not (-90 <= gps.get("latitude", 999) <= 90 and -180 <= gps.get("longitude", 999) <= 180):
                    r.errors.append(f"Photo {phid}: GPS out of range")
                if gps.get("accuracy", 0) > 50:
                    r.warnings.append(f"Photo {phid}: GPS accuracy is poor (±{gps['accuracy']:.0f} m)")
            if (ph.get("mimeType") != "image/jpeg" or files.get("annotations")) and not files.get("rendered"):
                r.warnings.append(f"Photo {phid}: no rendered JPEG (non-JPEG or annotated original)")
        if single_part and len(photos) != proj.get("photoCountTotal"):
            r.errors.append(f"Project {proj.get('name')!r}: expected {proj.get('photoCountTotal')} photos, found {len(photos)}")
        r.projects.append(
            {
                "id": pid,
                "name": proj.get("name"),
                "projectNumber": proj.get("projectNumber"),
                "photosInPart": len(photos),
                "photoCountTotal": proj.get("photoCountTotal"),
                "areas": len(area_ids),
                "withGps": gps_count,
                "annotated": sum(1 for ph in photos if ph.get("files", {}).get("annotations")),
            }
        )

    unlisted = [n for n in names if not n.endswith("/") and n != "manifest.json" and n not in listed]
    if unlisted:
        r.warnings.append(f"{len(unlisted)} unlisted file(s) in archive")

    r.ok = not r.errors
    return r, manifest, zf


def extract(zf: zipfile.ZipFile, manifest: dict, outdir: str) -> None:
    out = Path(outdir).resolve()
    for f in manifest["files"] + [{"path": "manifest.json"}]:
        target = (out / f["path"]).resolve()
        if out not in target.parents and target != out:
            raise ValueError(f"Refusing to extract outside {out}: {f['path']}")
        target.parent.mkdir(parents=True, exist_ok=True)
        with zf.open(f["path"]) as src, open(target, "wb") as dst:
            dst.write(src.read())


def print_report(r: Report) -> None:
    status = "VALID" if r.ok else "INVALID"
    print(f"\n=== {os.path.basename(r.package)}: {status} ===")
    if r.export_id:
        print(f"export {r.export_id}  part {r.part}  exported {r.exported_at}")
    for p in r.projects:
        print(
            f"  project {p['name']!r} ({p['projectNumber'] or '-'}): {p['photosInPart']}/{p['photoCountTotal']} photos, "
            f"{p['areas']} areas, {p['withGps']} with GPS, {p['annotated']} annotated"
        )
    print(f"  {r.files_verified} files hash-verified ({r.bytes_verified:,} bytes)")
    for e in r.errors:
        print(f"  ERROR   {e}")
    for w in r.warnings:
        print(f"  warning {w}")


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description="Validate .photolog packages")
    ap.add_argument("packages", nargs="+")
    ap.add_argument("--json", action="store_true", help="print a JSON report")
    ap.add_argument("--extract", metavar="OUTDIR", help="extract valid packages into OUTDIR/<exportId>-part<N>")
    args = ap.parse_args(argv)

    reports = []
    all_ok = True
    for pkg in args.packages:
        r, manifest, zf = validate(pkg)
        reports.append(r)
        all_ok &= r.ok
        if args.extract and r.ok and manifest and zf:
            extract(zf, manifest, os.path.join(args.extract, f"{r.export_id}-part{manifest['part']['index']}"))
        if not args.json:
            print_report(r)
    if args.json:
        print(json.dumps([r.__dict__ for r in reports], indent=2))
    return 0 if all_ok else 1


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
