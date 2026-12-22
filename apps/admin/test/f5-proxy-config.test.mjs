import assert from 'node:assert/strict';
import test from 'node:test';
import configure from '../vite.config.ts';

test('F5 API-09 Admin retains same-origin API and allows HTTP only for explicit loopback localTest', () => {
  const previous = { target: process.env.HELPY_BACKEND_URL, local: process.env.HELPY_LOCAL_TEST };
  const config = () => configure({ mode: 'test', command: 'serve' });
  try {
    delete process.env.HELPY_BACKEND_URL; delete process.env.HELPY_LOCAL_TEST;
    assert.deepEqual(config().server.proxy, {});
    for (const target of ['http://127.0.0.1:3000','http://remote.invalid','https://user:secret@remote.invalid','https://remote.invalid/path','https://remote.invalid/?token=secret']) {
      process.env.HELPY_BACKEND_URL = target; assert.throws(config, /Invalid HELPY_BACKEND_URL/);
    }
    process.env.HELPY_BACKEND_URL = 'http://127.0.0.1:3000'; process.env.HELPY_LOCAL_TEST = 'true';
    assert.equal(config().preview.proxy['/api'].target, process.env.HELPY_BACKEND_URL);
    process.env.HELPY_BACKEND_URL = 'http://remote.invalid'; assert.throws(config, /Invalid HELPY_BACKEND_URL/);
    process.env.HELPY_BACKEND_URL = 'https://api.example.invalid'; delete process.env.HELPY_LOCAL_TEST;
    assert.equal(config().preview.proxy['/api'].secure, true);
  } finally {
    if (previous.target === undefined) delete process.env.HELPY_BACKEND_URL; else process.env.HELPY_BACKEND_URL = previous.target;
    if (previous.local === undefined) delete process.env.HELPY_LOCAL_TEST; else process.env.HELPY_LOCAL_TEST = previous.local;
  }
});
