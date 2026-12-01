# FieldLog architecture & data-integrity design

## 1. Architectural risks (and what we did about each)

| # | Risk | Mitigation |
|---|---|---|
| R1 | **iOS deletes website data.** Safari can evict script-writable storage (including IndexedDB) after ~7 days without use for sites in a browser tab. Home-screen web apps are treated differently, but there is no contractual guarantee, and users can clear website data or delete the home-screen app (which deletes its storage). | Treat IndexedDB as a working copy only. Backup Center, reminders, per-project "not backed up" badges, and verified exports are first-class. The app never claims local data is safe. |
| R2 | **`navigator.storage.persist()` is advisory.** Safari may grant it silently, never, or only for installed apps. | Requested on user gestures (new project, capture). The result is shown honestly, with an explanation that it is not a backup. |
| R3 | **iOS kills PWAs without `pagehide`/`beforeunload`.** | Every write is committed when it happens. Text uses a 300 ms debounce plus save-on-blur and save-on-unmount. Lifecycle events are only a bonus flush. |
| R4 | **WebKit Blob-in-IndexedDB bugs.** File/Blob objects stored in IDB have historically become unreadable ("WebKitBlobResource error") after the source `<input>` goes away or after relaunch. | Originals are stored as **ArrayBuffer** copies, not as File/Blob references. Every original also gets a SHA-256 at capture so later corruption is detectable. |
| R5 | **Partial writes** (crash between saving the image and saving its record). | The original bytes, the photo record and the project change counter are written in **one IndexedDB transaction**. Thumbnails are written after that and are regenerable. Tested by forcing failures. |
| R6 | **Quota exhaustion** mid-session. | A preflight runs `estimate()` before every photo, and a real `QuotaExceededError` at commit becomes `StorageFullError`. Capture is disabled and a red banner points to backup. A batch import stops at the first storage-full error. Nothing is ever auto-deleted. |
| R7 | **"Backup" that never landed.** Share sheets and downloads give no confirmation of where (or whether) a file was saved. | Backups have four levels: local only → generated → handed off (*not verified*) → **verified**. Verified means the user re-selected the saved file and every SHA-256 matched. On desktop Chromium the File System Access API writes, then reads back and verifies automatically. |
| R8 | **Large exports on phones** (hundreds of 3–6 MB photos). JSZip holds a part in memory. | Exports are split into parts by original size (default 400 MB, configurable down to 100 MB). Each part is a self-contained valid package with a full manifest. Restore requires all parts and refuses partial sets. ZIP entries use STORE (JPEG/HEIC don't compress). |
| R9 | **Service worker update mid-edit.** | `registerType: 'prompt'`, no `skipWaiting`. The update button is disabled while writes are pending or text is dirty. |
| R10 | **HEIC.** Only Safari decodes HEIC. | The original HEIC is always preserved and exported. A JPEG rendering is produced where the browser can decode it. Otherwise a manifest warning says the rendered JPEG is missing. iOS camera capture via `<input capture>` normally delivers JPEG already. |
| R11 | **Schema evolution** on devices that hold the only copy. | Dexie versions are append-only with in-place `upgrade()` functions and a migration test per version. |
| R12 | **Multi-tab** schema upgrades. | `versionchange` closes the old connection and asks for a reload rather than blocking or corrupting. |
| R13 | **OPFS.** | **Not used (decision).** OPFS lives in the same origin storage bucket as IndexedDB, so it is evicted together and is *not* redundancy. It would add a second store that has to be kept consistent with the DB, and its iOS story (sync access handles only in workers, iOS 15.2+/16.4+ quirks) adds risk without solving R1. Revisit only if IndexedDB ArrayBuffer storage proves unreliable on real devices. Real redundancy = an exported file outside the origin. |
| R14 | **GPS correctness.** | Only camera captures get the device position (requested at the tap). Library imports never get "current" GPS. Accuracy is stored and labelled; >50 m is flagged as poor. Capture never waits for GPS. |
| R15 | **Restore overwriting newer field data.** | Duplicate detection by UUID and by `restoredFrom`. The default for duplicates is *Skip*. "Replace" restores with new UUIDs, then moves the old project to Trash (not deleted). The preview warns when the device copy is newer than the backup. |

## 2. IndexedDB schema (Dexie, `fieldlog-db`, version 2)

| Store | Key | Indexes | Contents |
|---|---|---|---|
| `projects` | `id` | `status, updatedAt, lastOpenedAt` | metadata, frozen template snapshot, custom field values, `changeSeq`, backup state |
| `areas` | `id` | `projectId, [projectId+order]` | inspection areas |
| `photos` | `id` | `projectId, areaId, originalBlobId, thumbnailBlobId, [projectId+order]` | photo metadata, GPS, sha256, integrity, soft-delete |
| `blobs` | `id` | `kind` | ArrayBuffer bytes: `original` (never modified) / `thumbnail` (derived) |
| `annotations` | `id` | `photoId, projectId` | normalised vector shapes + revision |
| `templates` | `id` | `name` | field-template library |
| `operations` | `id` | `status, type` | journal for import/export/restore (crash detection) |
| `backups` | `id` | `exportId, createdAt, status` | every generated package and its handoff/verification state |
| `settings` | `key` | — | app settings, last route, snoozes, last integrity report |

Key rules:
- **Original bytes are immutable.** Annotations are separate vector records. Duplicate photos share the original by reference, and deletion is reference-counted.
- **`changeSeq`** increments in the *same transaction* as every change. A project needs backup when `changeSeq > changeSeqAtHandOff`, and it stays "verified" only while `changeSeq == changeSeqAtVerified`.
- **Deletion is two-step**: soft delete or Trash first. Permanent purge requires typed confirmation.
- **Templates**: each project stores a frozen `TemplateSnapshot`, so editing a library template never changes existing records.

## 3. Startup sequence

1. Open the DB (runs migrations). If that fails, show a blocking screen. Nothing is written.
2. Render the UI. `RouteMemory` reopens the last project/photo route.
3. Run the integrity check (non-destructive): mark pending journal rows `interrupted`, flag photos whose original is missing, clear dangling area/annotation refs, regenerate missing thumbnails, remove only orphaned *thumbnails*, and **report** orphaned originals and incomplete restores for the user to act on.

## 4. What "saved" means in the UI

| Indicator | Meaning |
|---|---|
| Saving… | an IndexedDB transaction is in flight |
| Unsaved changes | text typed within the 300 ms debounce window |
| All changes saved locally | every transaction has committed |
| Save failed | a transaction rejected; the field stays dirty and retries on the next edit or blur |

"Saved locally" never means "backed up". The backup badges are separate.
