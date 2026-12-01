# Testing

## Automated (run on every change)

`npm test`: 37 tests on fake-indexeddb, covering:

- IndexedDB transactions: original + record + counter are atomic, and a failure leaves no orphaned bytes
- Photo blob persistence across a simulated restart, byte-for-byte with SHA-256
- Validation: non-images, empty files, HEIC sniffing without a MIME type
- Insufficient storage: preflight refusal, a real `QuotaExceededError` at commit, batch stop
- Project restoration (last route/project), text persistence, the save-status contract
- Annotation and custom-field persistence; originals untouched
- Reorder, soft delete, purge, reference-counted shared originals
- Export integrity; generated ≠ backed up; handoff vs verified; tampered file never verifies
- Corrupted packages: flipped byte, missing file, missing manifest, bad JSON, truncation, path traversal, future schema
- Import integrity on a fresh device (ids, hashes, GPS, fields, annotations)
- Duplicate detection: skip default, no silent overwrite, copy, replace → Trash
- Multi-part export and restore, including refusal of incomplete sets
- Interrupted operations, missing originals, orphan recovery, thumbnail repair, incomplete restore, deep hash check
- v1 → v2 database migration
- Backup reminder rules
- JSON Schema in sync with the Zod schema

A Chrome (Playwright) smoke test was also run against the production build: create project →
import 2 JPEGs → edit description → close page and reopen (route and text restored) → backup →
download → verify by reading the file back → Python validator on the browser-made package →
restore into a fresh browser profile → offline reload via the service worker.
**That is desktop Chromium, not iOS Safari.**

## Manual iPhone / iPad checklist (release-blocking, NOT yet performed)

Record device model, iOS version, and pass/fail with notes for each step.

1. Install from Safari → Add to Home Screen. Open online once and wait for "Ready to work offline".
2. Create a project.
3. Capture 100 photographs (mix of camera and library, include HEIC from the library).
4. Add descriptions to at least 20.
5. Swipe the PWA away in the app switcher (force quit).
6. Reopen. It should land on the last project/photo.
7. Verify all photos (count, thumbnails, full-size) and descriptions.
8. Restart the iPhone.
9. Reopen and verify everything again.
10. Enable airplane mode.
11. Capture 10 more photos and edit descriptions.
12. Restart the device (still in airplane mode).
13. Verify the offline photos and text remain.
14. Back up the project → **Save to Files** → On My iPhone. Then **Verify saved backup** and pick that file. It should show "Backup verified".
15. Repeat 14 to iCloud Drive (online) and check the iCloud copy verifies.
16. Copy the file to Windows and run `python tools/validate_photolog.py <file>`. It should be VALID, with hashes matching and metadata correct.
17. Move the project to Trash → Backup Center → Restore → pick the file.
18. Confirm photos, order, areas, GPS, annotations and custom fields are intact.

### Termination tests
- **During photo save:** import 30 photos and force-quit on photo ~10. On reopen, every photo that showed in the gallery must be intact. Settings → Storage health should show one *interrupted import*. No partial photo record may exist.
- **During text editing:** type continuously, then force-quit within about 0.2 s of the last keystroke, and again after 1 s. Record which characters survived (see below).
- **Low storage:** fill the device until Safari's quota is near the limit. Capture must stop with the red banner, and existing photos must still open.
- **Service worker update while editing:** deploy a new build, keep typing, and check the update button waits until "All changes saved locally".

### Maximum unsaved text-edit window

Design value: **300 ms debounce + one IndexedDB commit** after the last keystroke. Blur and leaving the
screen also flush. Power loss or OS termination inside that window can lose the most recent keystrokes.
No web app can guarantee an edit that was never committed. **Measure the commit time on the slowest
target iPhone** (Settings → diagnostics log shows write events) and record it here:

| Device | iOS | Median commit | p95 commit | Worst-case window |
|---|---|---|---|---|
| _to measure_ | | | | ≈ 300 ms + p95 |

## Known platform limits to confirm on device
- iOS standalone PWAs can't reliably trigger `<a download>`. **Save to Files** (share sheet) is the iPhone path.
- Chrome on Android doesn't allow sharing `.zip` files through Web Share. Download is offered there instead.
- Reminders only fire while the app is open. iOS doesn't run PWA code in the background.
