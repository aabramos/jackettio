import test from 'node:test';
import assert from 'node:assert/strict';

const capture = async (envLevel) => {
  process.env.LOG_LEVEL = envLevel;
  // A new instance of the module for each level
  const {default: log, level} = await import(`../src/lib/log.js?level=${envLevel}`);
  const lines = [];
  const original = {log: console.log, warn: console.warn, error: console.error};
  console.log = console.warn = console.error = (...args) => lines.push(args.join(' '));
  try {
    log.debug('debug line');
    log.info('info line');
    log.warn('warn line');
    log.error('error line');
  }finally{
    Object.assign(console, original);
  }
  return {level, lines};
};

test('LOG_LEVEL hides the less important lines', async () => {
  assert.deepEqual(await capture('warn'), {level: 'warn', lines: ['warn line', 'error line']});
  assert.deepEqual(await capture('ERROR'), {level: 'error', lines: ['error line']});
  assert.deepEqual(await capture('debug'), {level: 'debug', lines: ['debug line', 'info line', 'warn line', 'error line']});
  // Unknown value: default level
  assert.deepEqual(await capture('verbose'), {level: 'info', lines: ['info line', 'warn line', 'error line']});
});
