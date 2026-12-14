import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { z as legacyZod } from 'zod/v3';
import { zodResponseFormat } from 'openai/helpers/zod.mjs';

describe('structured output SDK compatibility', () => {
  it('runs inside the Worker runtime', () => {
    expect(typeof WebSocketPair).toBe('function');
  });

  it.each([
    ['legacy schemas', legacyZod.object({
      message: legacyZod.string(),
      files: legacyZod.array(legacyZod.object({ path: legacyZod.string(), contents: legacyZod.string() })),
    })],
    ['Zod 4 schemas', z.object({
      message: z.string(),
      files: z.array(z.object({ path: z.string(), contents: z.string() })),
    })],
  ] as const)('converts %s into strict OpenAI response formats', (_label, schema) => {

    // This is the same helper and schema package used by inferutils/core.ts.
    // Retain compatibility with legacy schema introspection and newer schemas.
    const format = zodResponseFormat(schema, 'generated_files');
    const serialized = JSON.parse(JSON.stringify(format));

    expect(serialized).toMatchObject({
      type: 'json_schema',
      json_schema: {
        name: 'generated_files',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          required: ['message', 'files'],
          properties: {
            message: { type: 'string' },
            files: {
              type: 'array',
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['path', 'contents'],
              },
            },
          },
        },
      },
    });
  });
});
