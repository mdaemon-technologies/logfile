// Runs before every test file.

// A logger with registerProcessHandlers calls process.exit from its signal
// and uncaughtException handlers. Tests drive those handlers directly, so
// exit is replaced for every test rather than ending the test worker.
vi.spyOn(process, "exit").mockImplementation(((code?: number | string | null) => {
  console.log(`[MOCK] process.exit called with code: ${code}`);
  return code;
}) as unknown as typeof process.exit);
