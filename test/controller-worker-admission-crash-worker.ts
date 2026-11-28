import { Controller } from '../src/controller.ts';
import { openRunningController } from './helpers/running-controller.ts';
import { join } from 'node:path';
import { FrozenBrowserValidator } from '../src/frozen-browser.ts';
import { dockerTranscript, injectDocker } from './containment/support/docker-transcript.ts';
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
if (point === 'execution') Reflect.set(FrozenBrowserValidator.prototype, 'executeAdmitted', stop);
setInterval(() => {}, 1000);
await controller.command(investigate());
