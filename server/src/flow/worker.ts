import { parentPort, workerData } from 'node:worker_threads';
import { checkFlow } from './check.js';

const { bytes, rev } = workerData as { bytes: Uint8Array; rev?: string };

function read() {
  let input: unknown;
  try {
    input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    // Syntax errors can quote private words from the file.
    return 'The file is incomplete or is not valid JSON.';
  }
  const reading = checkFlow(input);
  if (typeof reading === 'string') return reading;
  if (reading.rev === rev) return { made: reading.list.made };
  return { reading, body: JSON.stringify(reading) };
}

parentPort!.postMessage(read());
