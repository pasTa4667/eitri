import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { FrozenBrowserValidator } from '../src/frozen-browser.ts';
import { forbiddenWorkspace } from './controller-worker-association-fixture.ts';
import { dockerTranscript } from './containment/support/docker-transcript.ts';

const [encoded, point] = process.argv.slice(2);
// The parent's engine, rebuilt from the state file it shares beside the journal.
const parsed = JSON.parse(encoded);
const docker = dockerTranscript(join(parsed.directory, '..', 'transcript.json'));
const options = { ...parsed, workspace: forbiddenWorkspace, docker };
const checkpoint = () => {
  process.send?.('cleanup-checkpoint');
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
};
const originalExec = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  if (sql === 'COMMIT') {
    const run = JSON.parse(String(this.prepare('SELECT body FROM runs WHERE id=1').get()?.body))
      .execution.run;
    const match =
      point === 'normalized'
        ? run.result.kind === 'recorded' && run.ledger.container.kind === 'intent'
        : point === 'acquired'
          ? run.result.kind === 'recorded' && run.ledger.container.kind === 'acquired'
          : point === 'settlement-before' || point === 'settlement-after'
            ? run.result.kind === 'settled'
            : false;
    if (match) {
      if (point !== 'settlement-before') Reflect.apply(originalExec, this, [sql]);
      checkpoint();
    }
  }
  return Reflect.apply(originalExec, this, [sql]);
};
if (point === 'removed')
  docker.intercept(async (request, next) => {
    const result = await next(request);
    if (request.args[0] === 'container' && request.args[1] === 'rm') checkpoint();
    return result;
  });
await FrozenBrowserValidator.reconcileConsumed(options);
throw Error('missed-cleanup-checkpoint');
