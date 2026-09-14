import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inspectDeploymentConfiguration } from './deployment-config.mjs';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const purpose = process.argv.includes('--promotion') ? 'promotion' : 'staged';
const unknown = process.argv.slice(2).filter(value => !['--promotion'].includes(value));
if (unknown.length) throw new Error('Use preflight.mjs [--promotion]. This command never deploys or migrates.');
let build = {};
try { build = JSON.parse(await fs.readFile(path.join(root, 'server/build-info.json'), 'utf8')); } catch { /* Report missing build metadata without guessing. */ }
const report = { checkedAt: new Date().toISOString(), ...inspectDeploymentConfiguration(process.env, build, { purpose }) };
console.log(JSON.stringify(report, null, 2));
process.exitCode = report.configurationReady ? 0 : 2;
