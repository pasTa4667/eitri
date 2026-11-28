// Worker run limits and the pinned base image. Both feed the validator's configuration digest.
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
