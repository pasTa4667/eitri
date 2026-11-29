import { Controller } from '../src/controller.ts';
import { openRunningController } from './helpers/running-controller.ts';
import { join } from 'node:path';
import {
  dockerTranscript,
  injectDocker,
  interceptEvery,
} from './containment/support/docker-transcript.ts';
import {
  offline,
  policy,
  providerFor,
  investigate,
} from './controller-worker-association-fixture.ts';

const [directory, binding, point] = process.argv.slice(2);
// The parent's engine, rebuilt from the state file it shares beside the controller directory.
injectDocker(dockerTranscript(join(directory, '..', 'transcript.json')));
let identity: { id: string; actionId: string };
const stop = () => {
  process.send?.(identity);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
const controller: Controller = await openRunningController({
  directory,
  policy,
  offlineWorkspace: offline(),
  offlineWorkerJournal: JSON.parse(binding),
  offlineWorkerAcceptance: true,
  offlineWorkerConsumption: true,
  providerForCase: providerFor(() => controller, 'baseline'),
  check: async (request, source) => {
    identity = { id: request.caseId, actionId: request.actionId };
    await source!.workerAcceptance!.accept();
    await source!.workerConsumption!.consume();
    throw Error('missed-admission-checkpoint');
  },
});
const workers = Reflect.get(controller, 'validation').workers;
const retain = workers.retainFacts;
Reflect.set(workers, 'retainFacts', (...args: unknown[]) => {
  if (point === 'before-facts') stop();
  const result = Reflect.apply(retain, workers, args);
  if (point === 'after-facts') stop();
  return result;
});
// Execution's first Docker command: the run is admitted and nothing after admission is journaled yet.
if (point === 'execution')
  interceptEvery((request, next) => {
    stop();
    return next(request);
  });
setInterval(() => {}, 1000);
await controller.command(investigate());
