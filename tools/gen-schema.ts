// Generates docs/schema/photolog-manifest.schema.json from the Zod manifest schema.
// Run: npx vite-node tools/gen-schema.ts   (tests/schema.test.ts fails if it is stale)
import { writeFileSync } from 'node:fs';
import { buildJsonSchema } from '../src/services/backup/jsonSchema';
writeFileSync('docs/schema/photolog-manifest.schema.json', JSON.stringify(buildJsonSchema(), null, 2) + '\n');
console.log('wrote docs/schema/photolog-manifest.schema.json');
