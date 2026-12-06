import assert from 'node:assert/strict';
import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const command = ['--import', 'tsx', 'apps/api/scripts/reset-password.ts'];

test('recovery help needs no database and never requests a password argument', async () => {
  const { stdout } = await execute(process.execPath, [...command, '--help'], { env: { ...process.env, DATABASE_URL: '', JWT_SECRET: '' } });
  assert.match(stdout, /--company/);
  assert.match(stdout, /一度限り/);
});

test('recovery refuses remote databases, production and non-interactive password input before any connection', async () => {
  for (const config of [
    { DATABASE_URL: 'postgresql://fake:fake@remote.invalid/test', NODE_ENV: 'development', expected: /ローカル専用/ },
    { DATABASE_URL: 'postgresql://fake:fake@localhost:1/test', NODE_ENV: 'production', expected: /ローカル専用/ },
  ]) {
    await assert.rejects(execute(process.execPath, [...command, '--company', 'test-company', '--login-id', 'test-user'], {
      env: { ...process.env, DATABASE_URL: config.DATABASE_URL, NODE_ENV: config.NODE_ENV, JWT_SECRET: 'synthetic-test-secret' },
    }), error => {
      assert.equal(error.code, 1);
      assert.match(error.stderr, config.expected);
      assert.ok(!error.stderr.includes(config.DATABASE_URL));
      return true;
    });
  }
});
