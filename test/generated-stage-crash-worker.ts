import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { GeneratedStageJournal } from '../src/generated-stage-journal.ts';

const [path, selected, point] = process.argv.slice(2);
if (
  !path ||
  !['build', 'observer'].includes(selected) ||
  !['image-intent', 'container-intent', 'container-acquired'].includes(point)
)
  throw Error('fixed crash fixture required');
const admittedAt = Date.now();
const binding = {
  ownerId: randomUUID(),
  runId: randomUUID(),
  caseId: randomUUID(),
  actionId: randomUUID(),
  epoch: 3,
  revision: 'a'.repeat(40),
  manifestDigest: 'b'.repeat(64),
  configurationDigest: 'c'.repeat(64),
  admittedAt,
  deadline: admittedAt + 55000,
};
const db = new DatabaseSync(path);
const journal = GeneratedStageJournal.create(db, binding);
for (const stage of ['build', 'observer'] as const) {
  const image = `sha256:${(stage === 'build' ? 'd' : 'e').repeat(64)}`;
  const container = (stage === 'build' ? 'f' : '0').repeat(64);
  journal.begin(stage, () => 55000);
  journal.intent(stage, 'image', () => 55000);
  if (stage === selected && point === 'image-intent') break;
  journal.acquired(stage, 'image', image);
  journal.intent(stage, 'container', () => 55000);
  if (stage === selected && point === 'container-intent') break;
  journal.acquired(stage, 'container', container);
  if (stage === selected) break;
  journal.exited(stage, { exitCode: 0, oomKilled: false });
  journal.removed(stage, 'container', container);
  journal.removed(stage, 'image', image);
  journal.drained(stage);
}
process.stdout.write(JSON.stringify({ binding, snapshot: journal.snapshot() }) + '\n');
setInterval(() => {}, 1000);
