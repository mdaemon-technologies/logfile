import { appendFileSync, existsSync, mkdirSync, statSync } from "fs";
// src/util.ts
/** Two-digit zero padding, for the parts of a timestamp that are padded. */
var pad2 = (value) => value < 10 ? `0${value}` : `${value}`;
/**
* The calendar parts of an instant, read in the requested zone.
*
* Kept in one place because the padded and unpadded renderings below must
* agree on which day it is; reading them separately in each is how the two
* could drift apart.
*
* @param {Date} now - The instant to read
* @param {boolean} useServerTime - Use server local time or UTC
* @returns The year, 1-based month, and day of the month
*/
var calendarParts = (now, useServerTime) => ({
	year: useServerTime ? now.getFullYear() : now.getUTCFullYear(),
	month: (useServerTime ? now.getMonth() : now.getUTCMonth()) + 1,
	day: useServerTime ? now.getDate() : now.getUTCDate()
});
/**
* The date part of an instant, in YYYY-MM-DD format.
* @param {Date} now - The instant to render
* @param {boolean} useServerTime - Use server local time or UTC
* @returns {string} The formatted date string
*/
var datePart = (now, useServerTime) => {
	const { year, month, day } = calendarParts(now, useServerTime);
	return `${year}-${pad2(month)}-${pad2(day)}`;
};
/**
* The time part of an instant, in HH:MM:SS format.
* @param {Date} now - The instant to render
* @param {boolean} useServerTime - Use server local time or UTC
* @returns {string} The formatted time string
*/
var timePart = (now, useServerTime) => useServerTime ? now.toTimeString().substring(0, 8) : now.toISOString().substring(11, 19);
/**
* The date and time of an instant, in YYYY-M-D HH:MM:SS format.
*
* The date part is deliberately not zero-padded here, unlike datePart, because
* that is the format this macro has always produced.
*
* @param {Date} now - The instant to render
* @param {boolean} useServerTime - Use server local time or UTC
* @returns {string} The formatted date and time string
*/
var dateTimePart = (now, useServerTime) => {
	const { year, month, day } = calendarParts(now, useServerTime);
	return `${year}-${month}-${day} ${timePart(now, useServerTime)}`;
};
/**
* Renders every timestamp macro of a log entry from ONE reading of the clock.
*
* Calling getDate, getTime and getDateTime separately reads the clock three
* times, so an entry written across a second or midnight boundary can carry
* parts that disagree with each other. Callers that need more than one part of
* the same instant must use this rather than combining the helpers below.
*
* @param {boolean} useServerTime - Use server local time (default) or UTC
* @param {Date} now - The instant to render, defaulting to the current time
* @returns {Timestamps} The date, time and date-time renderings of that instant
*/
var formatTimestamps = (useServerTime = true, now = /* @__PURE__ */ new Date()) => ({
	date: datePart(now, useServerTime),
	time: timePart(now, useServerTime),
	dateTime: dateTimePart(now, useServerTime)
});
/**
* Returns the current date in YYYY-MM-DD format.
* @param {boolean} useServerTime - Use server local time (default) or UTC
* @returns {string} The formatted date string
*/
var getDate = (useServerTime = true) => datePart(/* @__PURE__ */ new Date(), useServerTime);
/**
* Ensures a string ends with a newline character.
* @param {string} str - The input string to check
* @returns {string} The input string with a guaranteed trailing newline
*/
var endWithNewLine = (str) => str.endsWith("\n") ? str : str + "\n";
/**
* Characters removed from log messages before they are written.
*
* The ANSI escape-sequence alternative must come first: ESC (\x1B) is itself
* inside the \x00-\x1F range, so a leading control-character class would
* consume the ESC on its own and leave the rest of the sequence as visible
* text. Covers, in order:
* - ANSI/CSI escape sequences
* - C0/C1 control characters, including the newlines that allow log forging
* - bidirectional overrides, line/paragraph separators, and the BOM, which
*   can visually reorder or hide log text in editors and terminals
*/
var UNSAFE_CHARS = /\x1B\[[0-?]*[ -/]*[@-~]|[\x00-\x1F\x7F\x9B]|[\u200E\u200F\u2028\u2029\u202A-\u202E\u2066-\u2069\uFEFF]/g;
/**
* Characters replaced in log file name formats.
*
* Path separators and null bytes prevent directory traversal. The rest are
* illegal in a Windows file name and quietly destructive: ":" opens an NTFS
* alternate data stream, so "app.log:hidden" writes to a stream that ordinary
* directory listings never show. They are replaced on every platform so a
* format behaves the same everywhere.
*/
var UNSAFE_FILENAME_CHARS = /[\\/:*?"<>|\x00]/g;
/**
* Windows device names, which cannot be used as a file name even with an
* extension: writing to "CON" or "NUL.log" addresses the device, not a file.
*/
var RESERVED_FILENAMES = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
/** Fallback used when a file name format sanitizes down to nothing usable. */
var DEFAULT_FILE_FORMAT = "log-%DATE%.log";
/**
* Reduces a log file name format to a single, safe path component.
*
* The file format names a file, never a path. Applications that derive it
* from external input (a tenant or account name, for example) would otherwise
* allow "../" segments to redirect writes outside the log directory.
*
* @param {string} fileFormat - The requested file name format
* @returns {string} The format reduced to a usable file name
*/
var sanitizeFileFormat = (fileFormat) => {
	const sanitized = fileFormat.replace(UNSAFE_FILENAME_CHARS, "-").trim().replace(/[. ]+$/, "");
	if (!sanitized) return DEFAULT_FILE_FORMAT;
	const extIndex = sanitized.indexOf(".");
	const base = extIndex > 0 ? sanitized.substring(0, extIndex) : sanitized;
	if (RESERVED_FILENAMES.test(base)) return DEFAULT_FILE_FORMAT;
	return sanitized;
};
/**
* Replaces every occurrence of a macro in a template string.
*
* Uses split/join rather than String.replace because replace() interprets
* "$&", "$`", "$'" and "$$" in the replacement value. Log messages are
* untrusted input, so those patterns must be inserted literally.
*
* @param {string} str - The template string
* @param {string} macro - The macro to replace, e.g. "%MESSAGE%"
* @param {string} value - The literal value to insert
* @returns {string} The template with every occurrence of the macro replaced
*/
var replaceMacro = (str, macro, value) => str.split(macro).join(value);
/**
* Serializes a value to JSON without throwing.
*
* JSON.stringify throws on circular references, BigInt values, and any
* throwing getter or toJSON method. Logging must never crash the caller,
* so every failure mode degrades to a placeholder instead.
*
* Only a genuine cycle is reported as "[Circular]". Tracking every object ever
* visited would also flag a value that merely appears twice, so { a: x, b: x }
* would lose its second branch even though nothing about it is circular.
* `path` therefore holds the ancestors of the value being visited, and is
* unwound as the walk leaves each branch.
*
* @param {unknown} value - The value to serialize
* @returns {string} The JSON representation, or a placeholder if it cannot be produced
*/
var safeStringify = (value) => {
	const path = [];
	try {
		const json = JSON.stringify(value, function(_key, val) {
			if (typeof val === "bigint") return `${val}n`;
			if (typeof val === "object" && val !== null) {
				while (path.length > 0 && path[path.length - 1] !== this) path.pop();
				if (path.includes(val)) return "[Circular]";
				path.push(val);
			}
			return val;
		});
		return json === void 0 ? Object.prototype.toString.call(value) : json;
	} catch {
		return "[Unserializable]";
	}
};
/**
* Converts an argument to the string that will appear in the log entry.
*
* Always returns a string. Returning the value unchanged made the declared
* type a lie and, worse, lost the argument: entries are joined with
* Array.join, which renders null and undefined as "", so info("a", null, "b")
* wrote "a  b" and the null vanished from the log.
*
* @param {unknown} arg - The argument to stringify
* @returns {string} The string representation of the argument
*                   - For Error objects, the stack trace
*                   - For objects and functions, a JSON string
*                   - For everything else, the value as a string
*/
var stringifyArgs = (arg) => {
	if (arg === null) return "null";
	if (arg === void 0) return "undefined";
	if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`;
	if (typeof arg === "object" || typeof arg === "function") return safeStringify(arg);
	return String(arg);
};
/**
* Coerces a caught value into an Error.
*
* A `catch` binding can hold anything a `throw` was given, so every error path
* needs this before reporting. String() is guarded because it throws on a
* value with no primitive conversion, such as one made with
* Object.create(null), and a logger reporting a failure must not fail itself.
*
* @param {unknown} value - The caught value
* @returns {Error} The value if it is already an Error, otherwise a new Error describing it
*/
var toError = (value) => {
	if (value instanceof Error) return value;
	try {
		return new Error(String(value));
	} catch {
		return /* @__PURE__ */ new Error("[Unstringifiable thrown value]");
	}
};
// src/filesystem.ts
/**
* The real filesystem.
*
* Wrapped rather than passed as the `fs` module itself, so the port stays the
* four calls above and cannot quietly grow to depend on the rest of `fs`.
*/
var nodeFileSystem = {
	appendFileSync: (path, data) => appendFileSync(path, data),
	existsSync: (path) => existsSync(path),
	mkdirSync: (path, options) => {
		mkdirSync(path, options);
	},
	statSync: (path) => statSync(path)
};
// src/formatter.ts
/**
* Every macro, with what it expands to.
*
* Typed by LogMacro, so adding a macro to the type without documenting it here
* fails to compile. LogFile.getHelp() renders this rather than restating it.
*
* A format is just a string. An earlier LogFormat alias tried to require a
* macro but included `| string` in the union, which collapsed the whole thing
* back to string and checked nothing. Formats without macros are legitimate
* anyway: a startLog of "Log Started" has none.
*/
var MACRO_DOCS = [
	{
		macro: "%DATETIME%",
		summary: "Date and Time"
	},
	{
		macro: "%DATE%",
		summary: "Date"
	},
	{
		macro: "%TIME%",
		summary: "Time"
	},
	{
		macro: "%LEVEL%",
		summary: "Log Level"
	},
	{
		macro: "%MESSAGE%",
		summary: "Message"
	}
];
/**
* Matches any macro, longest first.
*
* Order matters: "%DATE%" is a prefix of "%DATETIME%", and regex alternation
* takes the first branch that matches at a position. Shortest-first would turn
* "%DATETIME%" into the date followed by a stray "TIME%".
*/
var MACRO_PATTERN = new RegExp([...MACRO_DOCS].map((m) => m.macro).sort((a, b) => b.length - a.length).join("|"), "g");
/**
* Renders log entries from a template.
*
* The template is compiled once, into alternating literal and macro segments,
* and rendering walks those segments. Entries were previously produced by five
* successive split/join passes over the whole template string, allocating a
* new copy of it per macro per entry.
*
* Compiling also removes the need to substitute %MESSAGE% last. The message is
* untrusted, and the old code relied on ordering so that macros inside it were
* not expanded by a later pass. Here the message is placed as a value at its
* own segment and is never rescanned, which is the same guarantee without
* depending on the order of operations.
*/
var LogEntryFormatter = class LogEntryFormatter {
	constructor(template) {
		this.segments = [];
		this.template = template;
		this.segments = LogEntryFormatter.compile(template);
	}
	/** Splits a template into literal and macro segments. */
	static compile(template) {
		const segments = [];
		let index = 0;
		MACRO_PATTERN.lastIndex = 0;
		let match = MACRO_PATTERN.exec(template);
		while (match !== null) {
			if (match.index > index) segments.push({ literal: template.substring(index, match.index) });
			segments.push({ macro: match[0] });
			index = match.index + match[0].length;
			match = MACRO_PATTERN.exec(template);
		}
		if (index < template.length) segments.push({ literal: template.substring(index) });
		return segments;
	}
	/**
	* Replaces the template, recompiling it.
	*
	* @param template - The new entry format
	*/
	setTemplate(template) {
		this.template = template;
		this.segments = LogEntryFormatter.compile(template);
	}
	/**
	* The template as given.
	*
	* @returns The current entry format
	*/
	getTemplate() {
		return this.template;
	}
	/**
	* Renders one entry.
	*
	* Only the message is sanitized. The template comes from the application and
	* a newline in it is deliberate; the message may come from anywhere, and its
	* control characters would let a caller forge log lines.
	*
	* @param values - The values to substitute
	* @returns The rendered entry, as a single line
	*/
	render(values) {
		const message = values.message.replace(UNSAFE_CHARS, "");
		let rendered = "";
		for (const segment of this.segments) {
			if ("literal" in segment) {
				rendered += segment.literal;
				continue;
			}
			switch (segment.macro) {
				case "%DATETIME%":
					rendered += values.dateTime;
					break;
				case "%DATE%":
					rendered += values.date;
					break;
				case "%TIME%":
					rendered += values.time;
					break;
				case "%LEVEL%":
					rendered += values.level;
					break;
				case "%MESSAGE%": rendered += message;
			}
		}
		return rendered;
	}
};
// src/buffer.ts
/** Retained-entry cap used when none is configured, or a non-positive one is. */
var DEFAULT_MAX_ENTRIES = 1e4;
/**
* Buffered log entries, with their encoded size and a cap on how many are kept.
*
* Owns three things that were previously tangled into the logger: the pending
* entries, the running byte total, and the discard policy that keeps a failing
* disk from exhausting memory.
*
* Sizes are UTF-8 bytes, not string length. A log line of non-ASCII text takes
* up to four bytes per character, so measuring length let the buffer grow well
* past the limit it was compared against.
*/
var LogBuffer = class {
	/**
	* @param maxEntries - Entries to retain before discarding the oldest. A
	*                     non-positive or missing value uses the default.
	*/
	constructor(maxEntries) {
		this.entries = [];
		this.byteCount = 0;
		this.dropped = 0;
		this.maxEntries = maxEntries > 0 ? maxEntries : DEFAULT_MAX_ENTRIES;
	}
	/** @returns The retained-entry cap in force. */
	getLimit() {
		return this.maxEntries;
	}
	/** @returns The number of buffered entries. */
	count() {
		return this.entries.length;
	}
	/** @returns The encoded size of the buffered entries, in bytes. */
	bytes() {
		return this.byteCount;
	}
	/** @returns True when nothing is buffered. */
	isEmpty() {
		return this.entries.length === 0;
	}
	/** @returns Entries discarded so far because the cap was reached. */
	getDropped() {
		return this.dropped;
	}
	/**
	* Buffers one entry.
	*
	* @param entry - The rendered log entry
	*/
	add(entry) {
		this.entries.push(entry);
		this.byteCount += Buffer.byteLength(entry, "utf8");
	}
	/**
	* Empties the buffer, handing back everything it held.
	*
	* Named to match the logger's flush, which is the only operation that calls
	* it: LogFile.flush() empties the buffer and writes what it got.
	*
	* @returns The entries, oldest first
	*/
	flush() {
		const taken = this.entries;
		this.entries = [];
		this.byteCount = 0;
		return taken;
	}
	/**
	* Puts flushed entries back after a failed write.
	*
	* They go in front of anything buffered since, because entries logged during
	* the write attempt happened later and must stay later.
	*
	* @param entries - The entries handed back by a previous flush
	*/
	restore(entries) {
		this.entries = entries.concat(this.entries);
		this.byteCount = entries.reduce((total, entry) => total + Buffer.byteLength(entry, "utf8"), this.byteCount);
	}
	/**
	* Discards the oldest entries if the buffer is over its cap.
	*
	* Trims in batches rather than one entry at a time: removing from the front
	* of an array re-indexes everything after it, so a per-entry trim would make
	* every log O(buffer size) once the cap is reached. The count therefore dips
	* somewhat below the cap rather than sitting exactly on it.
	*
	* @returns How many entries were discarded by this call
	*/
	enforceLimit() {
		if (this.entries.length <= this.maxEntries) return 0;
		const overflow = this.entries.length - this.maxEntries + Math.floor(this.maxEntries / 10);
		const discarded = this.entries.splice(0, Math.min(overflow, this.entries.length));
		for (const entry of discarded) this.byteCount -= Buffer.byteLength(entry, "utf8");
		this.dropped += discarded.length;
		return discarded.length;
	}
};
// src/target.ts
/**
* How many suffixed names to step over when looking for a file with room.
*
* The search normally stops at the first name that does not exist yet, because
* a missing file reads as size zero. The bound only matters if every candidate
* exists and is full, and stopping early is harmless: the next write checks
* the size again.
*/
var MAX_SUFFIX_PROBES = 1e3;
/**
* The file the logger is currently writing to, and when to switch.
*
* Owns everything about *which* file: naming, the directory, date rollover,
* size rollover, and the banners that open and close each file. The logger
* keeps what it means to log - levels, formatting, buffering, lifecycle.
*
* Failures are reported rather than thrown, except for write(): the buffer has
* to know an entry write failed so it can put the entries back. Rotation
* failures advance the state anyway, because leaving it behind is what wedged
* the logger on a file it could no longer close.
*/
var RotatingFileTarget = class {
	constructor(options) {
		this.currentFile = "";
		this.currentFileDate = "";
		this.previousFile = "";
		this.fileSuffix = 0;
		this.fs = options.fs;
		this.dir = options.dir;
		this.fileFormat = sanitizeFileFormat(options.fileFormat);
		this.maxFileSize = options.maxFileSize;
		this.banner = options.banner;
		this.onError = options.onError;
	}
	/**
	* @returns The path being written to, or "" when no file is open.
	*/
	path() {
		return this.currentFile ? `${this.dir}/${this.currentFile}` : "";
	}
	/**
	* @returns The path written to before the last rotation, or "".
	*/
	previousPath() {
		return this.previousFile ? `${this.dir}/${this.previousFile}` : "";
	}
	/** @returns The directory in use. */
	getDir() {
		return this.dir;
	}
	/** @returns The file name format in use. */
	getFormat() {
		return this.fileFormat;
	}
	/** @returns The date the open file is named for. */
	getFileDate() {
		return this.currentFileDate;
	}
	/** @returns True when a file is open. */
	isOpen() {
		return this.currentFile !== "";
	}
	/**
	* Creates the directory if it is missing.
	*
	* @returns True if the directory exists afterwards
	*/
	ensureDir() {
		if (this.fs.existsSync(this.dir)) return true;
		try {
			this.fs.mkdirSync(this.dir, { recursive: true });
			return true;
		} catch (error) {
			this.onError(toError(error), "Failed to create log directory:");
			return false;
		}
	}
	/**
	* Opens the file for a date, writing a start banner.
	*
	* @param date - The date to name the file for
	*/
	open(date) {
		this.ensureDir();
		this.fileSuffix = 0;
		this.currentFileDate = date;
		this.currentFile = this.nameFor(date, 0);
		this.openCurrent("Failed to open the log file:");
	}
	/**
	* Writes an end banner and forgets the file.
	*
	* A later open() starts the logger again rather than writing with nothing
	* set up.
	*/
	close() {
		if (!this.currentFile) return true;
		let closed = true;
		try {
			this.fs.appendFileSync(this.path(), this.banner("end"));
		} catch (error) {
			this.onError(toError(error), "Failed to close the log file:");
			closed = false;
		}
		this.currentFile = "";
		this.currentFileDate = "";
		return closed;
	}
	/**
	* Forgets the open file without writing anything.
	*
	* For shutdown when the file has gone from under us: close() would append a
	* banner, and appendFileSync would recreate a file that something else
	* deliberately removed. Idempotent, so it is safe after close().
	*/
	release() {
		this.currentFile = "";
		this.currentFileDate = "";
	}
	/**
	* Whether the open file is present on disk.
	*
	* It can vanish underneath a running logger, to logrotate or to a hand.
	*
	* @returns True when a file is open and exists
	*/
	exists() {
		return this.currentFile !== "" && this.fs.existsSync(this.path());
	}
	/** @returns True when the log directory exists. */
	dirExists() {
		return this.fs.existsSync(this.dir);
	}
	/**
	* Appends data to the open file.
	*
	* Unlike the rest of this class, a failure propagates: the caller holds the
	* entries and has to know they were not written.
	*
	* @param data - The text to append
	*/
	write(data) {
		this.fs.appendFileSync(this.path(), data);
	}
	/**
	* Switches to the file for a new date.
	*
	* @param date - The date to roll to
	*/
	rollToDate(date) {
		this.fileSuffix = 0;
		this.rotateTo(this.nameFor(date, 0), date, "Failed to roll over the log file:");
	}
	/**
	* Switches to the next suffixed file if the open one has reached the limit.
	*/
	rollIfOversized() {
		if (this.maxFileSize <= 0 || !this.currentFile) return;
		if (this.sizeOf(this.path()) < this.maxFileSize) return;
		this.fileSuffix++;
		this.rotateTo(this.nameFor(this.currentFileDate, this.fileSuffix), this.currentFileDate, "Failed to roll the log file over on size:");
	}
	/**
	* Changes the directory. The open file keeps its name.
	*
	* @param dir - The new directory
	*/
	setDir(dir) {
		this.dir = dir;
	}
	/**
	* Changes the file name format, switching files if one is open.
	*
	* @param fileFormat - The new format, sanitized here
	* @param date - The date to name the new file for
	*/
	setFormat(fileFormat, date) {
		const sanitized = sanitizeFileFormat(fileFormat);
		if (sanitized === this.fileFormat) return;
		this.fileFormat = sanitized;
		if (!this.currentFile) return;
		this.fileSuffix = 0;
		this.rotateTo(this.nameFor(date, 0), date, "Failed to change the log file format:");
	}
	/**
	* Builds a log file name for a date and rollover suffix.
	*
	* @param date - The date, substituted for %DATE%
	* @param suffix - The size-rollover suffix; zero means the unsuffixed name
	* @returns The file name, without a directory
	*/
	nameFor(date, suffix) {
		const base = replaceMacro(this.fileFormat, "%DATE%", date);
		if (suffix <= 0) return base;
		const extIndex = base.lastIndexOf(".");
		return extIndex > 0 ? `${base.substring(0, extIndex)}-${suffix}${base.substring(extIndex)}` : `${base}-${suffix}`;
	}
	/**
	* The size of a file, or zero when it cannot be read.
	*
	* A missing file is the normal case for a name about to be created, and it
	* reads as empty. One statSync in a try/catch rather than existsSync then
	* statSync: two syscalls where one answers the question, and the file can
	* still be removed between them.
	*
	* @param path - The file to measure
	* @returns The size in bytes, or 0 if it does not exist or cannot be read
	*/
	sizeOf(path) {
		try {
			return this.fs.statSync(path).size;
		} catch {
			return 0;
		}
	}
	/** Steps the suffix past any file already at the size limit. */
	skipOversized() {
		if (this.maxFileSize <= 0) return;
		for (let probe = 0; probe < MAX_SUFFIX_PROBES; probe++) {
			if (this.sizeOf(this.path()) < this.maxFileSize) return;
			this.fileSuffix++;
			this.currentFile = this.nameFor(this.currentFileDate, this.fileSuffix);
		}
	}
	/**
	* Opens whatever currentFile points at, skipping full files first.
	*
	* Appends rather than truncating: a rollover can land on an existing file
	* when the format has no %DATE%, or when a suffixed name is left from an
	* earlier run. appendFileSync creates the file when missing, so there is no
	* check-then-write window for another writer to lose data in.
	*
	* @param context - Prefix used when reporting a failure
	*/
	openCurrent(context) {
		this.skipOversized();
		try {
			this.fs.appendFileSync(this.path(), this.banner("start"));
		} catch (error) {
			this.onError(toError(error), context);
		}
	}
	/**
	* Closes the current file and opens another in its place.
	*
	* State advances even when a step fails. Leaving it behind was how a failed
	* end banner wedged the logger: the file stayed over the size limit, so
	* every later flush retried the identical failing append and never moved on.
	*
	* Buffered entries are not flushed here. Callers that need them in the
	* outgoing file flush first, while it is still current.
	*
	* @param nextFile - The file name to switch to
	* @param nextFileDate - The date that name was built from
	* @param context - Prefix used when reporting a failure
	*/
	rotateTo(nextFile, nextFileDate, context) {
		try {
			this.fs.appendFileSync(this.path(), this.banner("end"));
		} catch (error) {
			this.onError(toError(error), context);
		}
		this.previousFile = this.currentFile;
		this.currentFile = nextFile;
		this.currentFileDate = nextFileDate;
		this.openCurrent(context);
	}
};
// src/index.ts
/**
* Every log level, in order, with the name written into log entries.
*
* The single source for the level map, the help text and the level names in
* entries. The static constants on LogFile alias the enum directly, so they
* cannot drift from it either.
*/
var LEVELS = [
	{
		level: 0,
		name: "DEBUG"
	},
	{
		level: 1,
		name: "INFO"
	},
	{
		level: 2,
		name: "WARNING"
	},
	{
		level: 3,
		name: "ERROR"
	},
	{
		level: 4,
		name: "CRITICAL"
	}
];
var levelMap = Object.fromEntries(LEVELS.map(({ level, name }) => [level, name]));
/** Directory used when none is configured, or when one is cleared at runtime. */
var DEFAULT_LOG_DIR = "./logs";
/** Size at which a log file rolls over, when none is configured. */
var DEFAULT_MAX_FILE_SIZE = 104857600;
/**
* Every constructor option, with the default shown in the help text.
*
* Rendered by getHelp() rather than restated there. The README's Constructor
* Options list and the @property docs on LogFileOptions are checked against
* this table by contract.test.ts, so the three cannot drift apart.
*/
var OPTION_DOCS = [
	{
		name: "logLevel",
		default: "1/INFO",
		summary: "minimum level recorded"
	},
	{
		name: "dir",
		default: `"${DEFAULT_LOG_DIR}"`,
		summary: "directory for log files"
	},
	{
		name: "fileFormat",
		default: "\"log-%DATE%.log\"",
		summary: "log file name format"
	},
	{
		name: "logStr",
		default: "\"%DATE% %TIME% | %LEVEL% | %MESSAGE%\"",
		summary: "log entry format"
	},
	{
		name: "startLog",
		default: "banner",
		summary: "written when a log file opens"
	},
	{
		name: "endLog",
		default: "banner",
		summary: "written when a log file closes"
	},
	{
		name: "rollover",
		default: "true",
		summary: "new file when the date changes"
	},
	{
		name: "maxFileSize",
		default: `${DEFAULT_MAX_FILE_SIZE}`,
		summary: "size rollover in bytes; 0 disables it"
	},
	{
		name: "maxBufferEntries",
		default: `${DEFAULT_MAX_ENTRIES}`,
		summary: "entries retained after a failed write"
	},
	{
		name: "logToConsole",
		default: "false",
		summary: "also write entries to the console"
	},
	{
		name: "registerProcessHandlers",
		default: "false",
		summary: "flush on exit/SIGINT/SIGTERM/uncaught"
	},
	{
		name: "keepProcessAlive",
		default: "true",
		summary: "timers hold the process open"
	},
	{
		name: "suppressPathWarnings",
		default: "false",
		summary: "silence the \"..\" log directory notice"
	},
	{
		name: "onError",
		default: "undefined",
		summary: "callback invoked on I/O failures"
	},
	{
		name: "fileSystem",
		default: "node:fs",
		summary: "filesystem to write through; a seam for tests"
	}
];
/**
* Loggers that opted into process handlers, and the handlers themselves.
*
* One handler per signal for the whole process, not one per logger. Each
* logger used to install its own, and every one of them called process.exit,
* so the first to run ended the process and every other logger lost whatever
* it still had buffered.
*/
var activeLoggers = /* @__PURE__ */ new Set();
var processHandlers = null;
/** Flushes every registered logger, then stops them and ends the process. */
var shutdownAllLoggers = (code) => {
	for (const logger of [...activeLoggers]) {
		logger.flushSync();
		logger.stop();
	}
	process.exit(code);
};
/** Installs the shared handlers, once per process. */
var installProcessHandlers = () => {
	if (processHandlers) return;
	processHandlers = {
		exit: () => {
			for (const logger of activeLoggers) logger.flushSync();
		},
		SIGINT: () => shutdownAllLoggers(0),
		SIGTERM: () => shutdownAllLoggers(0),
		uncaughtException: (error) => {
			for (const logger of activeLoggers) logger.critical("Uncaught Exception:", error);
			shutdownAllLoggers(1);
		}
	};
	process.on("exit", processHandlers.exit);
	process.on("SIGINT", processHandlers.SIGINT);
	process.on("SIGTERM", processHandlers.SIGTERM);
	process.on("uncaughtException", processHandlers.uncaughtException);
};
/** Removes the shared handlers once the last logger using them has stopped. */
var removeProcessHandlers = () => {
	if (!processHandlers || activeLoggers.size > 0) return;
	process.removeListener("exit", processHandlers.exit);
	process.removeListener("SIGINT", processHandlers.SIGINT);
	process.removeListener("SIGTERM", processHandlers.SIGTERM);
	process.removeListener("uncaughtException", processHandlers.uncaughtException);
	processHandlers = null;
};
/**
* LogFile class to handle writing log messages to file.
*
* @param options - Options for configuring the log file. See LogFileOptions
*                  for each option and its default.
*
* @returns LogFile instance.
*/
var LogFile = class {
	static {
		this.DEBUG = 0;
	}
	static {
		this.INFO = 1;
	}
	static {
		this.WARNING = 2;
	}
	static {
		this.ERROR = 3;
	}
	static {
		this.CRITICAL = 4;
	}
	constructor(options) {
		this.date = "";
		this.logToConsole = false;
		this.logLevel = 1;
		this.useServerTime = true;
		this.registerProcessHandlers = false;
		this.keepProcessAlive = true;
		this.suppressPathWarnings = false;
		this.warnedAboutPath = false;
		this.FLUSH_AT_ENTRIES = 1e3;
		this.FLUSH_AT_BYTES = 16384;
		this.BUFFER_TIMEOUT = 1e3;
		this.FLUSH_RETRY_INTERVAL = 1e3;
		this.ROLLOVER_INTERVAL = 5e3;
		this.lastFlushTime = Date.now();
		this.lastFlushError = 0;
		this.reportingError = false;
		this.pushInterval = null;
		this.rolloverInterval = null;
		this.isStarted = false;
		this.onExitFlush = null;
		this.logLevel = options.logLevel ?? 1;
		this.logToConsole = options.logToConsole || false;
		this.rolloverEnabled = typeof options.rollover !== "undefined" ? options.rollover : true;
		this.buffer = new LogBuffer(options.maxBufferEntries ?? 0);
		this.registerProcessHandlers = options.registerProcessHandlers ?? false;
		this.keepProcessAlive = options.keepProcessAlive ?? true;
		this.suppressPathWarnings = options.suppressPathWarnings ?? false;
		this.onError = options.onError;
		this.fs = options.fileSystem ?? nodeFileSystem;
		this.formatter = new LogEntryFormatter(options.logStr || "%DATE% %TIME% | %LEVEL% | %MESSAGE%");
		this.target = new RotatingFileTarget({
			fs: this.fs,
			dir: options.dir || DEFAULT_LOG_DIR,
			fileFormat: options.fileFormat || "log-%DATE%.log",
			maxFileSize: options.maxFileSize ?? DEFAULT_MAX_FILE_SIZE,
			banner: (kind) => this.renderBanner(kind === "start" ? this.startLog : this.endLog),
			onError: (error, context) => this.reportError(error, context)
		});
		this.warnOnTraversalPath(this.target.getDir());
		this.startLog = options.startLog || "-----------------------------------------\n------- Log Started: %DATETIME%\n-----------------------------------------\n";
		this.endLog = options.endLog || "-----------------------------------------\n------- Log Ended: %DATETIME%\n-----------------------------------------\n";
	}
	/**
	* Warns once when the log directory contains a ".." segment.
	*
	* A relative path that climbs out of its starting directory is a legitimate
	* configuration and is not blocked. The risk is not the path itself, it is
	* where the path came from: if any part of it is derived from user input,
	* request data, or anything else an attacker can influence, the attacker
	* chooses where this process writes files. Consumers are expected to keep the
	* directory hard-coded; this notice exists so that an accidental ".." is
	* visible during development instead of shipping unnoticed.
	*
	* Only "." and ".." path segments count. A directory named "..data" or
	* "archive..old" is an ordinary name and is not reported.
	*
	* @param dir - The directory about to be used
	*/
	warnOnTraversalPath(dir) {
		if (this.suppressPathWarnings || this.warnedAboutPath) return;
		if (!dir.split(/[\\/]/).some((segment) => segment === "..")) return;
		this.warnedAboutPath = true;
		console.warn(`[logfile] Log directory "${dir}" contains a ".." segment, so it resolves outside the directory it starts from. That is supported and is safe when the value is hard-coded. If any part of it comes from user input, request data, or other untrusted configuration, this is a path traversal risk: an attacker could direct log writes to any location this process can write to. Pass suppressPathWarnings: true to silence this notice.`);
	}
	/**
	* Releases a timer's hold on the event loop when keepProcessAlive is false.
	*
	* An unref'd interval still fires for as long as the process is running; it
	* simply stops being a reason for the process to stay running.
	*
	* @param interval - The interval to release, if any
	*/
	/**
	* Runs a timer callback, reporting anything it throws instead of letting it
	* escape.
	*
	* Interval callbacks have no try/catch above them, so an exception from one
	* surfaces as an uncaught exception in the host application. The callbacks
	* below handle their own failures; this is the structural guarantee that they
	* cannot take the process down if one ever stops doing so.
	*
	* @param action - The callback to run
	* @param context - Prefix used when reporting a failure
	*/
	safely(action, context) {
		try {
			action();
		} catch (error) {
			this.reportError(toError(error), context);
		}
	}
	/**
	* Releases a timer's hold on the event loop when keepProcessAlive is false.
	*
	* An unref'd interval still fires for as long as the process is running; it
	* simply stops being a reason for the process to stay running.
	*
	* @param interval - The interval to release, if any
	*/
	releaseInterval(interval) {
		if (!this.keepProcessAlive && interval && typeof interval.unref === "function") interval.unref();
	}
	/**
	* Reports a failure through the onError callback, or to the console when no
	* callback is configured.
	*
	* The callback is application code, so it is isolated in two ways:
	* - Reentrancy is blocked. A callback that logs (a very natural thing to
	*   write) would otherwise re-enter the logger, and if that nested call also
	*   fails or drops an entry it reports again, amplifying without bound.
	* - Throwing is contained. The callback is invoked from timer-driven flushes
	*   with no try/catch above them, so an exception would surface as an
	*   uncaught exception rather than as a logging failure.
	*
	* @param error - The failure to report
	* @param fallback - Console prefix used when no callback is configured
	*/
	reportError(error, fallback) {
		if (this.reportingError) return;
		this.reportingError = true;
		try {
			if (this.onError) this.onError(error);
			else console.error(fallback, error);
		} catch {} finally {
			this.reportingError = false;
		}
	}
	/**
	* The current timestamp, honouring the useServerTime setting.
	*/
	timestamp() {
		return this.useServerTime ? (/* @__PURE__ */ new Date()).toString() : (/* @__PURE__ */ new Date()).toUTCString();
	}
	/**
	* The current date string used for file naming and rollover comparisons.
	*
	* start() and rollOver() must agree on this, otherwise a logger configured
	* with useServerTime false triggers a spurious rollover on the first timer
	* tick whenever the local and UTC dates differ.
	*/
	today() {
		return getDate(this.useServerTime);
	}
	/**
	* Renders a start or end banner, expanding %DATETIME% and guaranteeing a trailing newline.
	*/
	renderBanner(template) {
		return endWithNewLine(replaceMacro(template, "%DATETIME%", this.timestamp()));
	}
	/**
	* Rollover to a new log file if the date has changed.
	* 
	* Check if the current date is different than the stored date.
	* If so, update the stored date.
	* 
	* If rollover is enabled:
	* - Append the end log message to the current log file.
	* - Generate the new log file name with the updated date.
	* - Write the start log message to the new file.
	* - Push any buffered logs to the new file.
	*/
	rollOver(next = this.today()) {
		if (next === this.date) return;
		if (!this.rolloverEnabled) {
			this.date = next;
			return;
		}
		this.flushSync();
		this.date = next;
		this.target.rollToDate(next);
	}
	/**
	* Trims the buffer to its cap and reports anything discarded.
	*
	* The discard policy lives in LogBuffer; reporting has to reach the
	* application, so that part stays with the logger.
	*/
	enforceBufferLimit() {
		const discarded = this.buffer.enforceLimit();
		if (discarded === 0) return;
		this.reportError(/* @__PURE__ */ new Error(`Log buffer limit of ${this.buffer.getLimit()} entries reached; discarded ${discarded} buffered ${discarded === 1 ? "entry" : "entries"} (${this.buffer.getDropped()} total).`), "Log buffer limit reached:");
	}
	/**
	* Writes anything buffered in memory to the current log file, immediately.
	*
	* Synchronous, so it blocks the event loop: call it sparingly. The logger
	* flushes on its own as the buffer fills and on a timer, so an explicit call
	* is only needed to guarantee an entry is on disk before something else
	* happens - shutting down, or crashing on purpose.
	*
	* When the write fails the entries are put back so a transient failure does
	* not lose them, but the buffer is capped at maxBufferEntries so a persistent
	* failure (full disk, revoked permissions, deleted directory) cannot grow
	* without bound.
	*/
	flushSync() {
		if (this.buffer.isEmpty() || !this.target.isOpen()) return;
		const pending = this.buffer.flush();
		const logsToWrite = `${pending.join("\n")}\n`;
		let written = false;
		try {
			this.target.write(logsToWrite);
			written = true;
			this.lastFlushTime = Date.now();
			this.lastFlushError = 0;
		} catch (error) {
			this.lastFlushTime = Date.now();
			this.lastFlushError = this.lastFlushTime;
			this.buffer.restore(pending);
			this.enforceBufferLimit();
			this.reportError(toError(error), "Failed to flush logs:");
		}
		if (written) this.target.rollIfOversized();
	}
	/**
	* Converts a numeric log level to a string representation.
	* 
	* @param level The numeric log level to convert.
	* @returns The string representation of the log level.
	*/
	logLevelToString(level) {
		return Object.prototype.hasOwnProperty.call(levelMap, level) ? levelMap[level] : "UNKNOWN";
	}
	/**
	* Sets the log level.
	*
	* @param level - The numeric log level to set.
	*/
	setLogLevel(level) {
		this.logLevel = level;
	}
	/**
	* Gets the current log level.
	* 
	* @returns The current numeric log level.
	*/
	getLogLevel() {
		return this.logLevel;
	}
	/**
	* Sets the log directory.
	*
	* When the logger is already running the directory is created immediately,
	* otherwise every subsequent write would fail against a path that does not
	* exist yet.
	*
	* Note: the directory is used as given, so any path the process can write to
	* is allowed. Applications that build it from external input are responsible
	* for validating it first; a ".." segment triggers a one-time console warning
	* to make an accidental one visible.
	*
	* @param dir - The path to the log directory.
	*/
	setLogDir(dir) {
		if (this.isStarted) this.flushSync();
		this.target.setDir(dir || DEFAULT_LOG_DIR);
		this.warnOnTraversalPath(this.target.getDir());
		this.lastFlushError = 0;
		if (this.isStarted) this.target.ensureDir();
	}
	/**
	* Gets the current log directory.
	* 
	* @returns The path to the current log directory.
	*/
	getLogDir() {
		return this.target.getDir();
	}
	/**
	* Sets the file name format to use for log files.
	*
	* A running logger switches to the new name immediately, closing the old file
	* with an end banner first. Without that the format changed but the open file
	* did not, so getFileFormat() reported the new value while file() kept
	* returning the old one until the date next changed.
	*
	* @param fileFormat - The file name format
	*/
	setFileFormat(fileFormat) {
		if (this.isStarted) this.flushSync();
		this.target.setFormat(fileFormat, this.date);
	}
	/**
	* Gets the current file name format for log files.
	* 
	* @returns The current file name format
	*/
	getFileFormat() {
		return this.target.getFormat();
	}
	/**
	* Sets whether to log to the console.
	*
	* @param logToConsole - Whether logging should be enabled on the console.
	*/
	setLogToConsole(logToConsole) {
		this.logToConsole = logToConsole;
	}
	/**
	* Gets whether logging to console is enabled.
	* 
	* @returns True if logging to console is enabled, false otherwise.
	*/
	getLogToConsole() {
		return this.logToConsole;
	}
	/**
	* Sets the log string template to use for logging.
	* 
	* @param logStr The log string template.
	*/
	setLogStr(logStr) {
		this.formatter.setTemplate(logStr);
	}
	/**
	* Gets the log string template used for logging.
	* 
	* @returns The log string template.
	*/
	getLogStr() {
		return this.formatter.getTemplate();
	}
	/**
	* Sets the start log message to use when logging starts.
	* 
	* @param startLog The start log message. 
	*/
	setStartLog(startLog) {
		this.startLog = startLog;
	}
	/**
	* Gets the start log message used when logging starts.
	* 
	* @returns The start log message.
	*/
	getStartLog() {
		return this.startLog;
	}
	/**
	* Sets the end log message to use when logging ends.
	* 
	* @param endLog The end log message.
	*/
	setEndLog(endLog) {
		this.endLog = endLog;
	}
	/**
	* Gets the end log message used when logging ends.
	*
	* @returns The end log message.
	*/
	getEndLog() {
		return this.endLog;
	}
	/**
	* Sets whether to roll over to a new log file when the date changes.
	*
	* Starts or stops the rollover timer to match. Without this, enabling rollover
	* on a running logger left it unarmed, so an idle process would not roll over
	* until something was logged; disabling it left the timer running.
	*
	* @param rollover Whether to enable log rollover.
	*/
	setRollover(rollover) {
		this.rolloverEnabled = rollover;
		if (!this.isStarted) return;
		if (rollover && !this.rolloverInterval) {
			this.rolloverInterval = setInterval(() => this.safely(() => this.rollOver(), "Failed to roll over the log file:"), this.ROLLOVER_INTERVAL);
			this.releaseInterval(this.rolloverInterval);
		} else if (!rollover && this.rolloverInterval) {
			clearInterval(this.rolloverInterval);
			this.rolloverInterval = null;
		}
	}
	/**
	* Gets whether log rollover is enabled when the maximum log size is reached.
	* 
	* @returns True if log rollover is enabled, false otherwise.
	*/
	getRollover() {
		return this.rolloverEnabled;
	}
	/**
	* Sets whether timestamps use server local time or UTC.
	*
	* Applies to every timestamp the logger produces: the %DATE%, %TIME% and
	* %DATETIME% macros in log entries, the %DATETIME% in start and end banners,
	* and the date used for file naming and rollover.
	*
	* @param useServerTime True for server local time (default), false for UTC.
	*/
	setUseServerTime(useServerTime) {
		this.useServerTime = useServerTime;
	}
	/**
	* Gets whether timestamps use server local time or UTC.
	*
	* @returns True when using server local time (the default), false for UTC.
	*/
	getUseServerTime() {
		return this.useServerTime;
	}
	/**
	* Logs help information to the console: log levels, the macros available in
	* the entry format and the file name format, and the constructor options with
	* their defaults.
	*/
	getHelp() {
		const levels = LEVELS.map(({ level, name }) => `      ${level}: ${name.charAt(0)}${name.slice(1).toLowerCase()}`).join("\n");
		const macroWidth = Math.max(...MACRO_DOCS.map((m) => m.macro.length));
		const macros = MACRO_DOCS.map((m) => `      ${`${m.macro}:`.padEnd(macroWidth + 1)} ${m.summary}`).join("\n");
		const width = Math.max(...OPTION_DOCS.map((o) => `${o.name} (${o.default})`.length));
		const help = `
      Log Levels:
${levels}
      Messages below the configured logLevel are not written.

      Log String Macros (logStr, startLog, endLog):
${macros}
      %MESSAGE% is substituted last, so macros inside a message are not expanded.
      startLog and endLog support %DATETIME% only.

      File Name Format Macro (fileFormat):
      %DATE%:     Date
      Path separators are stripped: the format names a file, never a path.

      Options, with defaults:
${OPTION_DOCS.map((o) => `      ${`${o.name} (${o.default})`.padEnd(width)}  ${o.summary}`).join("\n")}

      Timestamps use server local time unless setUseServerTime(false) is called.`;
		console.log(help);
		return help;
	}
	/**
	* Gets the path to the current log file.
	* 
	* @returns The path to the current log file.
	*/
	file() {
		return this.target.path();
	}
	/**
	* Gets the path to the log file from the previous date.
	*
	* @returns The path to the previous log file, or "" if there has not been one.
	*/
	lastFile() {
		return this.target.previousPath();
	}
	/**
	* Starts the logger by initializing the log directory and files.
	*
	* Configuration comes from the constructor options and the setters, not from
	* arguments. Calling this on an already-started logger is a no-op.
	*
	* @returns True if the log file was initialized successfully, false otherwise.
	*          Failures are reported through onError rather than thrown.
	*/
	start() {
		if (this.isStarted) return this.target.exists();
		this.date = this.today();
		this.target.open(this.date);
		if (!this.target.exists()) {
			this.target.release();
			return false;
		}
		this.pushInterval = setInterval(() => this.safely(() => this.flushSync(), "Failed to flush logs:"), this.BUFFER_TIMEOUT);
		this.releaseInterval(this.pushInterval);
		if (this.rolloverEnabled) {
			this.rolloverInterval = setInterval(() => this.safely(() => this.rollOver(), "Failed to roll over the log file:"), this.ROLLOVER_INTERVAL);
			this.releaseInterval(this.rolloverInterval);
		}
		if (!this.keepProcessAlive && !this.registerProcessHandlers) {
			this.onExitFlush = () => this.flushSync();
			process.on("exit", this.onExitFlush);
		}
		if (this.registerProcessHandlers) {
			activeLoggers.add(this);
			installProcessHandlers();
		}
		this.isStarted = true;
		return true;
	}
	/**
	* Stops the logger by clearing intervals, closing the log file, and resetting state.
	* 
	* @returns True if the logger was stopped successfully, false otherwise.
	*/
	stop() {
		if (!this.isStarted) return true;
		if (this.pushInterval) {
			clearInterval(this.pushInterval);
			this.pushInterval = null;
		}
		if (this.rolloverInterval) {
			clearInterval(this.rolloverInterval);
			this.rolloverInterval = null;
		}
		if (this.onExitFlush) {
			process.removeListener("exit", this.onExitFlush);
			this.onExitFlush = null;
		}
		if (activeLoggers.delete(this)) removeProcessHandlers();
		this.isStarted = false;
		this.flushSync();
		const stopped = this.target.dirExists() && this.target.exists() ? this.target.close() : true;
		this.target.release();
		return stopped;
	}
	addToLogs(log) {
		this.buffer.add(log);
		if (!this.target.isOpen()) {
			this.enforceBufferLimit();
			return;
		}
		if (this.lastFlushError && Date.now() - this.lastFlushError < this.FLUSH_RETRY_INTERVAL) {
			this.enforceBufferLimit();
			return;
		}
		if (this.buffer.bytes() >= this.FLUSH_AT_BYTES || this.buffer.count() >= this.FLUSH_AT_ENTRIES || Date.now() - this.lastFlushTime >= this.BUFFER_TIMEOUT) this.flushSync();
	}
	/**
	* Gets the number of buffered entries discarded because the buffer limit
	* was reached while writes were failing.
	*
	* @returns The total count of discarded log entries.
	*/
	getDroppedLogs() {
		return this.buffer.getDropped();
	}
	/**
	* Logs a message to the log file with the given log level.
	*
	* The return value reports whether the entry was accepted, NOT whether it
	* reached disk. Writes are buffered and flushed later, so a full disk or a
	* revoked permission is discovered after this has already returned true.
	* Use the onError callback to observe write failures.
	*
	* @param message - The message to log.
	* @param level - The log level, defaults to LogLevel.DEBUG (0).
	* @returns True if the entry was accepted or filtered out by the log level,
	*          false if it could not be formatted or buffered.
	*/
	log(message, level = 0) {
		try {
			const stamps = formatTimestamps(this.useServerTime);
			if (!this.target.isOpen()) this.start();
			this.rollOver(stamps.date);
			if (level < this.logLevel) return true;
			const logThis = this.formatter.render({
				date: stamps.date,
				time: stamps.time,
				dateTime: stamps.dateTime,
				level: this.logLevelToString(level),
				message: String(message)
			});
			this.addToLogs(logThis);
			if (this.logToConsole) console.log(logThis);
		} catch (ex) {
			this.reportError(toError(ex), "Failed to log message:");
			return false;
		}
		return true;
	}
	/**
	* Serializes the arguments and logs them at the given level.
	*
	* The level is checked BEFORE the arguments are serialized. stringifyArgs
	* walks objects and runs their getters, so doing it first meant a logger at
	* ERROR still paid the full cost of every debug(bigObject) call and could
	* run application code for an entry it was about to discard.
	*
	* @param level - The level to log at
	* @param args - The arguments to be logged
	* @returns True if the message was accepted, false if it could not be logged.
	*/
	logAt(level, args) {
		if (level < this.logLevel) return true;
		return this.log(args.map(stringifyArgs).join(" "), level);
	}
	/**
	* Logs a debug message.
	* @param {...any} args - The arguments to be logged.
	* @returns {boolean} True if the log was accepted, false otherwise.
	*/
	debug(...args) {
		return this.logAt(0, args);
	}
	/**
	* Logs an info message.
	* @param {...any} args - The arguments to be logged.
	* @returns {boolean} True if the log was accepted, false otherwise.
	*/
	info(...args) {
		return this.logAt(1, args);
	}
	/**
	* Logs a warning message.
	* @param {...any} args - The arguments to be logged.
	* @returns {boolean} True if the log was accepted, false otherwise.
	*/
	warning(...args) {
		return this.logAt(2, args);
	}
	/**
	* Alias for warning method.
	* @param {...any} args - The arguments to be logged.
	* @returns {boolean} True if the log was accepted, false otherwise.
	*/
	warn(...args) {
		return this.warning(...args);
	}
	/**
	* Logs an error message.
	* @param {...any} args - The arguments to be logged.
	* @returns {boolean} True if the log was accepted, false otherwise.
	*/
	error(...args) {
		return this.logAt(3, args);
	}
	/**
	* Logs a critical message and flushes it to disk immediately.
	* @param {...any} args - The arguments to be logged.
	* @returns {boolean} True if the log was accepted, false otherwise.
	*/
	critical(...args) {
		const result = this.logAt(4, args);
		this.flushSync();
		return result;
	}
};
export { LogFile as default };
