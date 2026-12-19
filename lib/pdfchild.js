// Child process entry: node pdfchild.js <in.pdf> <out.json>
import fs from 'fs';
import { pdfPages } from './pdftext.js';
const [inp, out] = process.argv.slice(2);
fs.writeFileSync(out, JSON.stringify(await pdfPages(fs.readFileSync(inp))));
