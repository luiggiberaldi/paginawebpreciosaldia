import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const supplied = process.argv[2];
if (!supplied) throw new Error('Provide a new empty staging directory as the sole argument. No deployment is performed.');
const target = path.resolve(supplied);
const relativeTarget = path.relative(root, target);
if (!relativeTarget || !relativeTarget.startsWith('..' + path.sep)) throw new Error('Staging must be a separate sibling/output directory, not inside the source.');
if (await fs.stat(target).catch(()=>null)) throw new Error('Staging target already exists; refusing to overwrite.');
const entries = [];
async function add(relative) {
  const absolute = path.join(root, relative);
  const stat = await fs.lstat(absolute);
  if (stat.isSymbolicLink()) throw new Error('Symbolic links are not allowed in the upload manifest.');
  if (stat.isDirectory()) { for (const item of await fs.readdir(absolute)) await add(path.join(relative,item)); return; }
  if (!stat.isFile()) throw new Error('Only files are allowed in the upload manifest.');
  const normalized=relative.replaceAll('\\','/');
  if (/(^|\/)(\.env[^/]*|\.vercel|\.git|node_modules|data|tests|supabase|evidence|reference)(\/|$)/.test(normalized)) throw new Error('Private/unapproved file in upload scope');
  const content=await fs.readFile(absolute);
  if (/\.(js|mjs|json|html|txt)$/.test(relative) && /\bgsk_[A-Za-z0-9]{16,}|-----BEGIN (?:RSA )?PRIVATE KEY-----/.test(content.toString('utf8'))) throw new Error('Potential credential literal found in upload scope.');
  entries.push({file:normalized,bytes:content.length,sha256:createHash('sha256').update(content).digest('hex')});
}
// Only artifacts required by the build/runtime are copied. No tests, migration or docs.
for (const entry of ['api','server','public','site','scripts/build.mjs','package.json','package-lock.json','vercel.json','.vercelignore']) await add(entry);
await fs.mkdir(target,{recursive:true});
for(const entry of entries){const destination=path.join(target,entry.file);await fs.mkdir(path.dirname(destination),{recursive:true});await fs.copyFile(path.join(root,entry.file),destination,fs.constants.COPYFILE_EXCL);}
entries.sort((a,b)=>a.file.localeCompare(b.file));
console.log(JSON.stringify({staging:target,fileCount:entries.length,entries,deployed:false,secretsCopied:false,notes:'Reviewed upload candidate. Applying migrations, binding credentials, linking a Vercel project and deploying require separate approval.'},null,2));
