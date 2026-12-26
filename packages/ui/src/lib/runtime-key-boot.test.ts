import { expect, test } from 'bun:test';
import { getRuntimeApiBaseUrl, getRuntimeKey, initializeRuntimeEndpoint } from './runtime-switch';

test('initializes a main-owned runtime key before a relay API is available', () => {
  initializeRuntimeEndpoint({ runtimeKey: 'host:relay' });

  expect(getRuntimeKey()).toBe('host:relay');
  expect(getRuntimeApiBaseUrl()).toBe('');
});
