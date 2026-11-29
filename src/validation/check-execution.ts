import { artifactLimits, validateOutput } from '../artifacts.ts';
import { fail } from '../domain.ts';
import type { ArtifactOutput, Check, CheckCallbackResult } from '../domain.ts';

export function parseCheckExecution(value: unknown, kind: Check['kind']): CheckCallbackResult {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail('invalid-check-execution');
  const record = value as Record<string, unknown>;
  const type = record.type;
  const keys = Reflect.ownKeys(record);
  if (type === 'workspace-checkpoint') {
    if (
      kind !== 'checkpoint' ||
      keys.length !== 2 ||
      !keys.includes('type') ||
      !keys.includes('configuration') ||
      typeof record.configuration !== 'string' ||
      !/^[0-9a-f]{64}$/.test(record.configuration)
    )
      return fail('invalid-check-execution');
    return { type, configuration: record.configuration };
  }
  if (type !== 'completed') {
    if (keys.length !== 1 || keys[0] !== 'type') return fail('invalid-check-execution');
    switch (type) {
      case 'consumed-browser':
        if (kind !== 'baseline' && kind !== 'browser') return fail('invalid-check-execution');
        return { type };
      case 'infrastructure':
      case 'unrelated-failure':
      case 'cancelled':
      case 'uncertain':
      case 'cleanup-incomplete':
        return { type };
      default:
        return fail('invalid-check-execution');
    }
  }
  if (keys.length !== 2 || !keys.includes('check') || !keys.includes('type'))
    return fail('invalid-check-execution');
  const receipt = record.check;
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
    return fail('invalid-check-execution');
  const check = { ...receipt } as Record<string, unknown>;
  const receiptKeys = Reflect.ownKeys(receipt);
  if (
    receiptKeys.length !== 6 ||
    !['candidate', 'configuration', 'kind', 'outputs', 'passed', 'simulated'].every((key) =>
      receiptKeys.includes(key),
    ) ||
    check.kind !== kind ||
    typeof check.candidate !== 'string' ||
    !/^[0-9a-f]{40,64}$/.test(check.candidate) ||
    typeof check.configuration !== 'string' ||
    !/^[0-9a-f]{64}$/.test(check.configuration) ||
    typeof check.passed !== 'boolean' ||
    check.simulated !== true ||
    !Array.isArray(check.outputs) ||
    check.outputs.length > artifactLimits.checkCount
  )
    return fail('invalid-check-execution');
  const outputs: ArtifactOutput[] = [];
  for (const value of check.outputs) {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return fail('invalid-check-execution');
    const output = { ...value } as Record<string, unknown>;
    const outputKeys = Reflect.ownKeys(value);
    if (
      outputKeys.length !== 3 ||
      !['bytes', 'label', 'mime'].every((key) => outputKeys.includes(key)) ||
      typeof output.label !== 'string' ||
      (output.mime !== 'text/plain' && output.mime !== 'image/png') ||
      !(output.bytes instanceof Uint8Array)
    )
      return fail('invalid-check-execution');
    const copied: ArtifactOutput = { label: output.label, mime: output.mime, bytes: output.bytes };
    outputs.push({ ...copied, bytes: validateOutput(copied) });
  }
  if (outputs.reduce((sum, output) => sum + output.bytes.byteLength, 0) > artifactLimits.checkBytes)
    return fail('invalid-check-execution');
  return {
    type: 'completed',
    check: {
      kind,
      candidate: check.candidate,
      configuration: check.configuration,
      passed: check.passed,
      simulated: true,
      outputs,
    },
  };
}
