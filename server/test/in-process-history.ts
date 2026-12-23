import { beforeEach } from 'vitest';
import { readFixturesInProcess } from '../src/__tests__/fixtures/in-process-reader.js';

/*
 * A test that syncs reads T3's history dozens of times. Started as a process, each read costs a node
 * start, so on a slow or busy computer the time limit of a test measured how fast node starts there.
 */
beforeEach(() => readFixturesInProcess());
