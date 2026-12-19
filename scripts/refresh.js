// One-off full refresh from the command line: npm run refresh [-- --force]
import { fullRefresh, refreshDocuments } from '../lib/refresh.js';
await fullRefresh();
if (process.argv.includes('--force')) await refreshDocuments({ force: true });
console.log('done');
