import { randomUUID } from 'node:crypto';
import { Controller } from '../../src/controller.ts';

// Existing offline scenarios explicitly opt in; raw Controller.open always stays off.
export async function openRunningController(options: Parameters<typeof Controller.open>[0]) {
  const controller = await Controller.open(options);
  try {
    await controller.command({
      requestId: randomUUID(),
      expectedControlVersion: (await controller.snapshot()).workflow.version,
      intent: { type: 'start-workflow' },
    });
    return controller;
  } catch (error) {
    await controller.close();
    throw error;
  }
}
