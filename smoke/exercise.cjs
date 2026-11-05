'use strict';
/**
 * Smoke checks for the built bundles, shared by smoke.test.cjs and
 * smoke.test.mjs.
 *
 * The full suite runs under Vitest, which needs Node 22.12 or later, but the
 * package supports Node 18. These checks run on every supported Node version
 * with nothing but node:test and node:assert, so they need no install and no
 * TypeScript. They load the package by its own name, which also exercises the
 * "exports" map a consumer resolves through.
 *
 * Plain JavaScript on purpose: keep it to syntax and APIs Node 18 has.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/**
 * Runs the checks against one loaded LogFile class.
 *
 * @param {Function} LogFile - The default export, as a consumer receives it.
 */
function exercise(LogFile) {
  assert.equal(typeof LogFile, 'function', 'the default export is the LogFile class');
  assert.deepEqual(
    [LogFile.DEBUG, LogFile.INFO, LogFile.WARNING, LogFile.ERROR, LogFile.CRITICAL],
    [0, 1, 2, 3, 4]
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logfile-smoke-'));
  try {
    const logger = new LogFile({ dir, logLevel: LogFile.DEBUG, keepProcessAlive: false });
    assert.equal(logger.start(), true, 'start() succeeds');
    try {
      assert.ok(logger.file().startsWith(dir), 'the current file is in the configured directory');

      logger.info('smoke info', { n: 1 });
      logger.error('smoke error');
      logger.debug('smoke debug');
      logger.flushSync();

      const content = fs.readFileSync(logger.file(), 'utf8');
      assert.match(content, /smoke info \{"n":1\}/);
      assert.match(content, /smoke error/);
      assert.match(content, /smoke debug/);

      // Entries below the level are dropped.
      logger.setLogLevel(LogFile.ERROR);
      assert.equal(logger.getLogLevel(), LogFile.ERROR);
      logger.info('filtered out');
      logger.flushSync();
      assert.doesNotMatch(fs.readFileSync(logger.file(), 'utf8'), /filtered out/);

      // getHelp() prints as well as returning the text; keep the output quiet.
      const log = console.log;
      console.log = () => {};
      let help;
      try {
        help = logger.getHelp();
      } finally {
        console.log = log;
      }
      assert.equal(typeof help, 'string');
      assert.match(help, /%MESSAGE%/);
    } finally {
      logger.stop();
    }
    assert.equal(logger.file(), '', 'no current file once stopped');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { exercise };
