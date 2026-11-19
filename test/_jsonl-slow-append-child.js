// A second process that appends one line slowly: it takes the append lock (unless told not to),
// opens the file, says it is ready, waits, writes the line and lets go. Used by jsonl-file.test.js.
import { closeSync, openSync, writeFileSync, writeSync } from 'node:fs';
import { acquireWaiting } from '../server/file-lock.js';
import { createJsonlFile } from '../server/jsonl-file.js';

const [file, line, holdMs, readyFile, mode] = process.argv.slice(2);
const sleeper = new Int32Array(new SharedArrayBuffer(4));
const jsonl = createJsonlFile(file);
const locked = mode !== 'no-lock' && acquireWaiting(jsonl.lock, { waitMs: 5000 });
const fd = openSync(file, 'a');
writeFileSync(readyFile, String(process.pid));
Atomics.wait(sleeper, 0, 0, Number(holdMs) || 300);
writeSync(fd, `${line}\n`);
closeSync(fd);
if (locked) jsonl.lock.release();
