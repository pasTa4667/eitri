import type { TestContext } from 'node:test';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Controller } from '../src/controller.ts';
import { fixture } from './controller-worker-association-fixture.ts';
import { dockerTranscript } from './containment/support/docker-transcript.ts';

export async function consumptionController(
  t: TestContext,
  extra: Partial<Parameters<typeof Controller.open>[0]> = {},
  kind: 'baseline' | 'browser' = 'baseline',
) {
  const f = await fixture(
    t,
    {
      offlineWorkerAcceptance: true,
      offlineWorkerConsumption: true,
      ...extra,
    },
    kind,
  );
  const statePath = join(f.root, 'transcript.json');
  await writeFile(statePath, JSON.stringify({ mode: 'normal', calls: [] }));
  const docker = dockerTranscript(statePath);
  f.engine.docker = docker;
  return {
    ...f,
    docker,
    get controller() {
      return f.controller;
    },
    async state(): Promise<{ calls: string[][]; image?: boolean; container?: unknown }> {
      return JSON.parse(await readFile(statePath, 'utf8'));
    },
  };
}

export { gateCommand as gateClient } from './containment/support/docker-transcript.ts';
