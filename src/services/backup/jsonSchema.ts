import { zodToJsonSchema } from 'zod-to-json-schema';
import { ManifestSchema, SCHEMA_VERSION } from './manifest';

export function buildJsonSchema() {
  const s = zodToJsonSchema(ManifestSchema, { target: 'jsonSchema2019-09', $refStrategy: 'none' }) as Record<string, unknown>;
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    $id: `https://fieldlog.app/schema/photolog-manifest-${SCHEMA_VERSION}.json`,
    title: `.photolog manifest ${SCHEMA_VERSION}`,
    description: 'manifest.json at the root of a .photolog ZIP package. See docs/PHOTOLOG_FORMAT.md.',
    ...Object.fromEntries(Object.entries(s).filter(([k]) => k !== '$schema')),
  };
}
