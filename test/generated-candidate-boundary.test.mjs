import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import installed from '../scripts/profile-reconciliation/installed-inputs.json' with { type: 'json' };
import {
  applicationVariant,
  admitApplicationResult,
} from '../scripts/profile-reconciliation/application.mjs';
import { applicationResult } from './fixture-application-check-fixture.mjs';

const descriptor = (path, source) => ({
  path,
  size: Buffer.byteLength(source),
  sha256: createHash('sha256').update(source).digest('hex'),
});
const replace = (file) => installed.map((entry) => (entry.path === file.path ? file : entry));

for (const scenario of ['fixture-profile-v1', 'fixture-cart-v1']) {
  test(`${scenario}: generated source and tests stay denied even with complete forged success`, () => {
    // Data only: never execute candidate source or a demonstration-project test on the host.
    const source = descriptor(
      'src/lib/errors.js',
      'export function getUserDisplayName(user) { return user?.profile?.name?.trim() || "Anonymous"; }',
    );
    const regression = descriptor(
      'src/regression/generated.test.js',
      'import { test, expect } from "vitest"; test("generated", () => expect(true).toBe(true));',
    );
    const forged = applicationResult(
      scenario === 'fixture-profile-v1' ? 'scripted-candidate' : 'cart-scripted-candidate',
    );
    for (const manifest of [
      replace(source),
      [...installed, regression],
      [...replace(source), regression],
    ]) {
      assert.throws(() => applicationVariant(scenario, manifest));
      assert.throws(() => admitApplicationResult(scenario, manifest, forged));
    }
  });

  test(`${scenario}: protected inputs cannot be changed, removed or shadowed`, () => {
    for (const path of [
      'package.json',
      'package-lock.json',
      'vite.config.js',
      'playwright.config.js',
      'src/setupTests.js',
      'src/instrument.js',
      'src/scenario-metadata.js',
      'src/scenario-reporting.js',
      ...installed
        .filter((file) => /\.(test|spec)\.[jt]sx?$/.test(file.path))
        .map((file) => file.path),
    ]) {
      assert.throws(() => applicationVariant(scenario, replace(descriptor(path, 'forged'))), path);
      assert.throws(
        () =>
          applicationVariant(
            scenario,
            installed.filter((file) => file.path !== path),
          ),
        path,
      );
      assert.throws(
        () => applicationVariant(scenario, [...installed, descriptor(path, 'shadow')]),
        path,
      );
    }
    for (const path of [
      '../package.json',
      '/tmp/unit.json',
      'src/../package.json',
      'SRC/lib/errors.js',
      'src/regression/../setupTests.js',
      '.env',
      '.git/config',
      'node_modules/forged.js',
      'verification.config.mjs',
      'e2e/built-assets.spec.js',
    ]) {
      const manifest = [...installed, descriptor(path, 'forged')];
      assert.throws(() => applicationVariant(scenario, manifest), path);
    }
  });
}

test('result shape validation is not authentication for generated execution', () => {
  const reviewed = installed.map((entry) =>
    entry.path === 'src/lib/errors.js'
      ? {
          path: entry.path,
          size: 536,
          sha256: '53b49f629b4d6eededda418a888a5f3004815adbf7bd003ed8e5729f0f76c791',
        }
      : entry,
  );
  // This is entirely invented by a fixture: no unit/build/browser command ran.
  // The parser relies on reviewed executable bytes and trusted worker provenance.
  const forged = applicationResult('scripted-candidate');
  assert.deepEqual(admitApplicationResult('fixture-profile-v1', reviewed, forged), {
    red: false,
    unit: 35,
    browser: 9,
  });
  const generated = replace(descriptor('src/lib/errors.js', 'export const forged = true;'));
  assert.throws(() => admitApplicationResult('fixture-profile-v1', generated, forged));
});
