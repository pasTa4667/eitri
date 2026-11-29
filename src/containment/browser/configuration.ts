// The reviewed worker configuration: run limits, the pinned base and dependency images, the worker
// entrypoint and the reviewed seccomp policies with their Docker engines. The values feed the
// validator's configuration digest; the policy baselines resolve relative to this file.
import { checksum } from '../../artifacts.ts';
import { fail } from '../../domain.ts';
import {
  namespaceChrootPolicy,
  engineCommit as legacyEngineCommit,
  baselineSha256 as legacyBaselineSha256,
} from '../../../prototypes/chromium/policy.mjs';

// Re-exported so the journal reaches the chromium policy only through this module.
export { namespaceChrootPolicy };
export const limits = Object.freeze({
  attempts: 16,
  context: 40 * 1024 ** 2,
  contribution: 640 * 1024 ** 2,
  control: 256 * 1024,
  stdout: 6 * 1024 ** 2,
  stderr: 64 * 1024,
  evidence: 8 * 1024 ** 2,
  cleanupMs: 10000,
  journal: 160 * 1024 ** 2,
});
export const baseTag = 'eitri-chromium-probe:1.64.1-node26.5.0';
export const baseId = 'sha256:57911b2d47725e1d19e25203b82d7c90a3160da1815f78a9c66b42a89dd1ddff';
export const reviewedPolicies = [
  {
    version: '29.4.0',
    engineCommit: legacyEngineCommit,
    shortCommit: 'daa0cb7f',
    baselineSha256: legacyBaselineSha256,
    sha256: 'c85c2b40abc8ca15cace108b94f91e337b73313c8288b03c41d1ca51fe239bd7',
    baseline: '../../../prototypes/chromium/seccomp/docker-29.4.0.json',
  },
  {
    version: '29.8.2',
    engineCommit: '8af9fe3a36bab3e039862a2ab1cef1880c9b4d03',
    shortCommit: '8af9fe3',
    baselineSha256: '536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74',
    sha256: '1ccf001ef888765cf5e09948c6060646e88391517f8261bbb2781096a5e1bfce',
    baseline: '../../../scripts/profile-reconciliation/seccomp/docker-29.8.2.json',
  },
] as const;
export function reviewedPolicy(bytes: Buffer) {
  return (
    reviewedPolicies.find((policy) => policy.sha256 === checksum(bytes)) ??
    fail('validator-policy-changed')
  );
}
export function matchesEngine(
  version: unknown,
  arch: unknown,
  commit: unknown,
  policy: (typeof reviewedPolicies)[number],
) {
  return (
    version === policy.version &&
    arch === 'arm64' &&
    (commit === policy.engineCommit || commit === policy.shortCommit)
  );
}
export const applicationDependencies = Object.freeze({
  tag: 'eitri-application-dependencies:v1',
  id: 'sha256:cde9827f782cbcd81a74ccefa4c5fef521546724c83ca7da2da8dcdc5c408a5f',
});
export const entrypoint = ['/usr/local/bin/node', '/opt/eitri/frozen-browser/watchdog.mjs'];
export const labelOwner = 'eitri.frozen-browser.owner';
export const labelRun = 'eitri.frozen-browser.run';
