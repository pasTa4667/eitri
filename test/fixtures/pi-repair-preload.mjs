import assert from 'node:assert/strict';
import { zstdDecompressSync } from 'node:zlib';

// Synthetic provider transport only; never retain or call the real fetch.
const scenario = new URL(import.meta.url).searchParams.get('scenario') ?? 'success';
let requests = 0;
globalThis.fetch = async (url, options) => {
  assert.equal(url, 'https://chatgpt.com/backend-api/codex/responses');
  assert.equal(++requests, 1);
  const body = JSON.parse(
    new Headers(options.headers).get('content-encoding') === 'zstd'
      ? zstdDecompressSync(options.body).toString()
      : options.body,
  );
  assert.equal(body.model, 'gpt-6.1-sol');
  assert.equal(body.store, false);
  const prompt = [
    body.instructions,
    ...body.input
      .filter((i) => ['developer', 'system'].includes(i.role) && typeof i.content === 'string')
      .map((i) => i.content),
  ].join('\n');
  const match = prompt.match(
    /Return exactly one tool call with this name and arguments: (.+?)\. The checkpoint/s,
  );
  const required = match ? JSON.parse(match[1]) : undefined;
  const tools = body.input.filter((i) => i.type === 'additional_tools').flatMap((i) => i.tools);
  assert.deepEqual([...new Set(tools.map((t) => t.name))], required ? [required.name] : []);
  if (required?.name === 'run_check')
    assert.deepEqual(tools.at(-1).parameters.properties.kind.enum, [required.arguments.kind]);
  const outputs = body.input.filter((i) => i.type === 'function_call_output');
  const n = outputs.length;
  const item = required
    ? {
        type: 'function_call',
        id: `fc_repair_${n}`,
        call_id: `call_repair_${n}`,
        name: scenario === 'bad-tool' ? 'bash' : required.name,
        arguments: JSON.stringify(
          scenario === 'bad-arguments' ? { command: 'private-command' } : required.arguments,
        ),
      }
    : {
        type: 'message',
        id: 'msg_repair',
        role: 'assistant',
        content: [
          {
            type: 'output_text',
            text:
              scenario === 'bad-ack' ? 'private-wrong-ack' : JSON.parse(outputs.at(-1).output).id,
          },
        ],
      };
  const tool = Boolean(required);
  const events = [
    { type: 'response.created', response: { id: 'synthetic-repair-response' } },
    {
      type: 'response.output_item.added',
      output_index: 0,
      item: tool ? { ...item, arguments: '' } : { ...item, content: [] },
    },
    tool
      ? { type: 'response.function_call_arguments.delta', output_index: 0, delta: item.arguments }
      : { type: 'response.output_text.delta', output_index: 0, delta: item.content[0].text },
    { type: 'response.output_item.done', output_index: 0, item },
    {
      type: 'response.completed',
      response: { id: 'synthetic-repair-response', status: 'completed', output: [item] },
    },
  ];
  return new Response(events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
};
