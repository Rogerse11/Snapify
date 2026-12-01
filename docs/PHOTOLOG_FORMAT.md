# `.photolog` package format — schema 1.0.0

A `.photolog` file is a standard ZIP archive. Machine-readable schema:
`docs/schema/photolog-manifest.schema.json` (generated from `src/services/backup/manifest.ts`;
a test fails if they drift apart). Reference validator: `tools/validate_photolog.py`.

```
<name>.photolog
├── manifest.json
├── photos/
│   ├── <photoId>-original.<jpg|heic|png|webp>   exact captured bytes, never re-encoded
│   └── <photoId>-rendered.jpg                    only if annotated or non-JPEG; annotations burned in
├── thumbnails/<photoId>.jpg
├── annotations/<photoId>.json
└── templates/fields.json
```

## Rules

- All timestamps are ISO 8601 UTC. All paths are relative, use forward slashes, and never contain `..`.
- `manifest.files[]` lists **every** asset with `sha256` (lowercase hex), `bytes`, `mimeType`, and `role`.
  A consumer MUST verify size and hash before trusting an asset.
- `photos[].sha256` is the hash recorded **at capture time**. It must equal the hash of `files.original`.
  This proves the image was not altered between the field and the desktop.
- `photos[].files.original` is `null` only if the original was already missing on the exporting device
  (a warning is included).
- Custom field values are exported as `{fieldId, key, label, type, value}` so consumers don't need the template to read them.
  `templates/fields.json` holds each project's frozen template snapshot, keyed by project id.
- Photos are listed in display order (`order` ascending). `areaId` refers to `projects[].areas[]`.

## Annotation JSON

```json
{ "photoId": "…", "revision": 3, "coordinateSpace": "normalized-oriented",
  "shapes": [ { "id": "…", "type": "arrow", "from": {"x":0.1,"y":0.2}, "to": {"x":0.4,"y":0.5},
                "color": "#ff3b30", "width": 0.006 } ] }
```

Coordinates are 0–1 relative to the **EXIF-orientation-corrected** image. `width` and `size` are a
fraction of the image's shorter side. Types: `arrow`, `line`, `rect`, `ellipse` (from/to),
`freehand` (points[]), `text` (at, text, size).

## Multi-part exports

Large exports are split into `…-part1of3.photolog` etc. Every part:
- shares one `exportId` and has `part: {index, count}`;
- carries the full project metadata and areas, but only its own photos;
- carries `photoCountTotal` per project so a consumer can check completeness;
- is independently valid (its own files and hashes).

**Reassembly:** group by `exportId`. Require indexes `1..count`. Concatenate `projects[i].photos` across
parts and sort by `order`. Check the total equals `photoCountTotal`.

## Versioning

`schemaVersion` is semver. Consumers MUST reject a greater MAJOR and MUST ignore unknown fields
(MINOR additions are backward compatible).
