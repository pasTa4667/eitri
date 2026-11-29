import { spawn } from 'node:child_process';

/** One bounded Docker CLI invocation. Limits are the caller's; the client only enforces them. */
export type DockerRequest = Readonly<{
  args: readonly string[];
  deadline: number;
  signal?: AbortSignal;
  input?: Buffer;
  stdoutLimit: number;
  stderrLimit: number;
}>;
export type DockerResult =
  | { kind: 'exited'; status: number; stdout: Buffer; stderr: Buffer }
  | {
      kind: 'lost';
      code: 'client-error' | 'client-aborted' | 'client-timeout' | 'client-overflow';
    };
/** Trusted transport to the Docker engine. Supplied only by trusted code (tests, never config or model input). */
export type DockerClient = (request: DockerRequest) => Promise<DockerResult>;

/** Production adapter: fixed OrbStack context, no shell, environment limited to PATH/HOME, bounded and reaped.
 * `executable` exists for the adapter's own tests; production uses the default `docker` on PATH.
 */
export function dockerCli(executable = 'docker'): DockerClient {
  return ({ args, deadline, signal, input, stdoutLimit, stderrLimit }) => {
    if (signal?.aborted) return Promise.resolve({ kind: 'lost', code: 'client-aborted' });
    if (deadline <= Date.now()) return Promise.resolve({ kind: 'lost', code: 'client-timeout' });
    return new Promise((resolveResult) => {
      const child = spawn(executable, ['--context', 'orbstack', ...args], {
        env: { PATH: process.env.PATH, HOME: process.env.HOME },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let lost: Extract<DockerResult, { kind: 'lost' }>['code'] | null = null;
      const stdout: Buffer[] = [],
        stderr: Buffer[] = [];
      let outBytes = 0,
        errBytes = 0;
      const stop = (code: NonNullable<typeof lost>) => {
        lost ??= code;
        child.kill('SIGKILL');
      };
      const remaining = deadline - Date.now();
      const timer = remaining > 0 ? setTimeout(() => stop('client-timeout'), remaining) : undefined;
      if (remaining <= 0) stop('client-timeout');
      const abort = () => stop('client-aborted');
      signal?.addEventListener('abort', abort, { once: true });
      child.stdout.on('data', (bytes: Buffer) => {
        outBytes += bytes.length;
        if (outBytes > stdoutLimit) stop('client-overflow');
        else stdout.push(bytes);
      });
      child.stderr.on('data', (bytes: Buffer) => {
        errBytes += bytes.length;
        if (errBytes > stderrLimit) stop('client-overflow');
        else stderr.push(bytes);
      });
      child.on('error', () => {
        lost ??= 'client-error';
      });
      child.stdin.on('error', () => {
        lost ??= 'client-error';
        child.kill('SIGKILL');
      });
      child.on('close', (status, killed) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (lost) resolveResult({ kind: 'lost', code: lost });
        else if (killed || status === null) resolveResult({ kind: 'lost', code: 'client-error' });
        else
          resolveResult({
            kind: 'exited',
            status,
            stdout: Buffer.concat(stdout),
            stderr: Buffer.concat(stderr),
          });
      });
      if (signal?.aborted) abort();
      child.stdin.end(input);
    });
  };
}
