import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildJsonSchema } from '../src/services/backup/jsonSchema';

it('docs/schema/photolog-manifest.schema.json is in sync with the Zod schema', () => {
  const committed = JSON.parse(readFileSync('docs/schema/photolog-manifest.schema.json', 'utf8'));
  expect(committed).toEqual(JSON.parse(JSON.stringify(buildJsonSchema())));
});
