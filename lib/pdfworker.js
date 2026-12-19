// Runs PDF text extraction in a separate Node process so a 600-page DRHP never blocks the web server.
// (pdf.js is unstable inside worker_threads on some Node versions; a child process is isolated.)
import { execFile } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';

const CHILD = path.join(path.dirname(fileURLToPath(import.meta.url)), 'pdfchild.js');

export async function pdfPagesInWorker(buffer) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ipodesk-'));
  const inp = path.join(dir, 'in.pdf'), out = path.join(dir, 'out.json');
  fs.writeFileSync(inp, buffer);
  try {
    await new Promise((resolve, reject) => execFile(process.execPath, [CHILD, inp, out], { timeout: 10 * 60e3, maxBuffer: 1 << 20 },
      (err, _so, se) => (err ? reject(new Error(`pdf extraction failed: ${(se || err.message).toString().slice(0, 300)}`)) : resolve())));
    return JSON.parse(fs.readFileSync(out, 'utf8'));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
