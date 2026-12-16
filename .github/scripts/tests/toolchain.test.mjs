import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const load = createRequire(import.meta.url);

// Exercise the packages via their actual consumers. npm's peer checks cannot
// detect runtime API changes introduced by dependency overrides.
test('the worker image pipeline can encode and decode a pixel', async () => {
  const fromWorker = createRequire(load.resolve('miniflare'));
  const sharp = fromWorker('sharp');
  const sample = Buffer.from([12, 34, 56]);
  const image = await sharp(sample, { raw: { width: 1, height: 1, channels: 3 } }).png().toBuffer();
  assert.deepEqual(await sharp(image).raw().toBuffer(), sample);
});

test('the stylesheet and database tools can still parse their inputs', () => {
  const fromTypography = createRequire(load.resolve('@tailwindcss/typography'));
  const selector = fromTypography('postcss-selector-parser');
  const ast = selector().astSync('a[href^="https"] > .title');
  assert.equal(ast.first.last.value, 'title');
  const { transformSync } = load('@esbuild-kit/core-utils');
  const result = transformSync('const item: number = 42; console.log(item);', 'input.ts');
  assert.match(result.code, /42/);
  assert.doesNotMatch(result.code, /: number/);
});

test('Jest discovers a TypeScript test and reports coverage on its module', () => {
  const dir = mkdtempSync(join(tmpdir(), 'netmesh-jest-'));
  try {
    const config = {
      rootDir: dir,
      testMatch: ['<rootDir>/**/*.test.ts'],
      transform: { '^.+\\.tsx?$': [load.resolve('ts-jest'), {
        tsconfig: { target: 'ES2022', module: 'CommonJS', isolatedModules: true }
      }] },
      collectCoverage: true,
      collectCoverageFrom: ['**/total.ts'],
      coverageReporters: ['text'],
      coverageThreshold: { global: { lines: 100 } },
    };
    writeFileSync(join(dir, 'total.ts'), 'export function total(a: number, b: number) { return a + b; }');
    writeFileSync(join(dir, 'total.test.ts'),
      "import { total } from './total'; test('sum', () => expect(total(2, 3)).toBe(5));");
    const result = execFileSync(process.execPath, [
      load.resolve('jest/bin/jest'), '--runInBand', '--no-cache', '--config', JSON.stringify(config),
    ], { cwd: dir, encoding: 'utf8', stdio: 'pipe' });
    assert.match(result, /total\.ts\s+\|\s+100/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
