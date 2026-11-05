// The ES module entry, resolved through package.json's "exports" -> "import".
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import LogFile from '@mdaemon/logfile';
import smoke from './exercise.cjs';

test('import returns the LogFile class from dist/logfile.mjs', () => {
  // import.meta.resolve needs a flag before Node 20.6; the import above has
  // already resolved either way, so this only pins down which file it chose.
  if (typeof import.meta.resolve === 'function') {
    assert.equal(
      fileURLToPath(import.meta.resolve('@mdaemon/logfile')),
      fileURLToPath(new URL('../dist/logfile.mjs', import.meta.url))
    );
  }
  smoke.exercise(LogFile);
});
