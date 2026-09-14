import { pathToFileURL } from 'node:url';
export const APPROVED_PRICE_PROJECT = 'sodgzkablshladvbtnes';
export function renderPriceSeed({ projectRef, price, comparePrice, capabilitySha256, observedAt, now = new Date() }) {
  if (projectRef !== APPROVED_PRICE_PROJECT) throw new Error('The approved price store is the catalog project. Do not apply this seed to the VITE/POS project.');
  if (![price, comparePrice].every(n => Number.isInteger(n) && n >= 1 && n <= 100000) || comparePrice < price) throw new Error('Use valid current integer prices and reference >= price.');
  if (!/^[a-f0-9]{64}$/.test(capabilitySha256 || '')) throw new Error('Supply only the SHA-256 of the private random capability, never the capability itself.');
  const observation = Date.parse(observedAt);
  const age = now.getTime() - observation;
  if (!Number.isFinite(observation) || age < -60000 || age > 15 * 60 * 1000) throw new Error('Re-read and review the current public price within fifteen minutes before rendering a seed.');
  const reviewedAt = new Date(observation).toISOString();
  return `-- Approved Supabase project: ${projectRef}\n-- Current price reviewed at ${reviewedAt}; rendered SQL does not verify the SQL Editor project.\n-- Execute only after migration 001 and explicit administrator approval.\n-- No private capability or human admin credential is included here.\nBEGIN;\nSET LOCAL lock_timeout = '5s';\nSET LOCAL statement_timeout = '15s';\nLOCK TABLE pda_web2_private.price_config, pda_web2_private.credentials IN EXCLUSIVE MODE;\nDO $web2_seed$\nDECLARE\n  current_price pda_web2_private.price_config%ROWTYPE;\n  current_credential pda_web2_private.credentials%ROWTYPE;\n  has_price boolean;\n  has_credential boolean;\nBEGIN\n  SELECT * INTO current_price FROM pda_web2_private.price_config WHERE singleton_key = 'main';\n  has_price := FOUND;\n  SELECT * INTO current_credential FROM pda_web2_private.credentials WHERE singleton_key = 'main';\n  has_credential := FOUND;\n  IF has_price OR has_credential THEN\n    IF has_price AND has_credential AND current_price.price = ${price}\n       AND current_price.compare_price = ${comparePrice} AND current_price.revision = 1\n       AND current_credential.capability_sha256 = '${capabilitySha256}'\n       AND NOT EXISTS (SELECT 1 FROM pda_web2_private.price_operations) THEN\n      RAISE NOTICE 'Identical seed already exists; no changes made.';\n      RETURN;\n    END IF;\n    RAISE EXCEPTION 'Price store already initialized or partially configured; refusing overwrite.';\n  END IF;\n  IF EXISTS (SELECT 1 FROM pda_web2_private.price_operations) THEN\n    RAISE EXCEPTION 'Existing audit history requires manual review; refusing initialization.';\n  END IF;\n  INSERT INTO pda_web2_private.credentials (singleton_key, capability_sha256)\n    VALUES ('main', '${capabilitySha256}');\n  INSERT INTO pda_web2_private.price_config (singleton_key, price, compare_price, revision)\n    VALUES ('main', ${price}, ${comparePrice}, 1);\nEND;\n$web2_seed$;\nCOMMIT;\n`;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2), options = {};
  const names = { '--project': 'projectRef', '--price': 'price', '--compare-price': 'comparePrice', '--capability-sha256': 'capabilitySha256', '--observed-at': 'observedAt' };
  for (let i = 0; i < args.length; i += 2) {
    if (!names[args[i]] || args[i + 1] === undefined || Object.hasOwn(options, names[args[i]])) throw new Error('Required: --project --price --compare-price --capability-sha256 --observed-at. No network calls are performed.');
    options[names[args[i]]] = args[i + 1];
  }
  options.price = Number(options.price); options.comparePrice = Number(options.comparePrice);
  try { process.stdout.write(renderPriceSeed(options)); }
  catch (error) { console.error(error.message); process.exitCode = 2; }
}
