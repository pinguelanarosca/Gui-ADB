import assert from 'node:assert/strict';
import test from 'node:test';
import { parseScrcpyCapabilities } from './manager';

test('parseScrcpyCapabilities detecta recursos do scrcpy v1.x vs v2.x/3.x e binário ausente', () => {
  const v1 = parseScrcpyCapabilities(
    'scrcpy 1.25\ndependencies...',
    'Usage: scrcpy [options]\n  --orientation=VALUE\n  --fullscreen\n  --always-on-top\n',
    true,
  );
  assert.equal(v1.available, true);
  assert.equal(v1.version, '1.25');
  assert.equal(v1.supportsFullscreen, true);
  assert.equal(v1.supportsNoAudio, false);
  assert.equal(v1.supportsNoControl, false);
  assert.equal(v1.supportsNoClipboardAutosync, false);
  assert.equal(v1.orientationFlag, 'orientation');

  const v3 = parseScrcpyCapabilities(
    'scrcpy 3.1 <https://github.com/Genymobile/scrcpy>',
    [
      'Options:',
      '  --fullscreen',
      '  --no-audio',
      '  --no-control',
      '  --no-clipboard-autosync',
      '  --lock-video-orientation=VALUE',
    ].join('\n'),
    true,
  );
  assert.equal(v3.available, true);
  assert.equal(v3.version, '3.1');
  assert.equal(v3.supportsFullscreen, true);
  assert.equal(v3.supportsNoAudio, true);
  assert.equal(v3.supportsNoControl, true);
  assert.equal(v3.supportsNoClipboardAutosync, true);
  assert.equal(v3.orientationFlag, 'lock-video-orientation');

  const missing = parseScrcpyCapabilities('', '', false);
  assert.equal(missing.available, false);
  assert.equal(missing.version, null);
});
