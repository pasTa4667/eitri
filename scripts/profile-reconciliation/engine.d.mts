export function readFixturePolicy(server: {
  Version: string;
  Arch: string;
  GitCommit: string;
}): Promise<{
  policy: string;
  reviewed: { version: string; commit: string; baselineSha256: string; policySha256: string };
}>;
