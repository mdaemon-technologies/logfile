'use strict';
// The CommonJS entry, resolved through package.json's "exports" -> "require".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { exercise } = require('./exercise.cjs');

test('require() returns the LogFile class from dist/logfile.cjs', () => {
  assert.equal(
    require.resolve('@mdaemon/logfile'),
    path.resolve(__dirname, '..', 'dist', 'logfile.cjs')
  );
  exercise(require('@mdaemon/logfile'));
});
