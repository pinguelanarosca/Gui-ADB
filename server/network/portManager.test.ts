import assert from 'node:assert/strict';
import net from 'node:net';
import test from 'node:test';
import { DEFAULT_LOCAL_PORT, findAvailablePort, isPortAvailable } from './portManager';

test('DEFAULT_LOCAL_PORT é 3040', () => {
  assert.equal(DEFAULT_LOCAL_PORT, 3040);
});

test('isPortAvailable e findAvailablePort detectam conflito real e escolhem porta alternativa livre', async (t) => {
  // Ocupa uma porta efêmera real para simular conflito de porta sem depender de portas fixas do sistema
  const blocker = net.createServer();
  await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>((resolve) => blocker.close(() => resolve())));

  const addr = blocker.address();
  assert.ok(addr && typeof addr !== 'string');
  const occupiedPort = addr.port;

  assert.equal(await isPortAvailable(occupiedPort, '127.0.0.1'), false);

  const selected = await findAvailablePort(occupiedPort, '127.0.0.1', 20);
  assert.equal(selected.conflicted, true);
  assert.ok(selected.port > occupiedPort);
  assert.equal(await isPortAvailable(selected.port, '127.0.0.1'), true);
});
