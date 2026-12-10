// Signs tax-tables.json so Alder Wealth can tell the file really came from here.
// The private key is the repository secret TABLES_SIGNING_KEY (base64 of a 32-byte Ed25519 seed); it is never committed.
// Writes tax-tables.json.sig: the base64 Ed25519 signature over the exact bytes of tax-tables.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';

// The public half, the same one built into the app. A wrong secret fails here instead of publishing a bad signature.
const PUBLIC = 'DXx0Z8uYTJeLWrVJivLvzObqclsYaPhlvBmkFH9y5JI=';
const file = process.argv[2] ?? 'tax-tables.json';
const out = process.argv[3] ?? 'tax-tables.json.sig';
const seed = Buffer.from((process.env.TABLES_SIGNING_KEY ?? '').trim(), 'base64');
if (seed.length !== 32) { console.error('TABLES_SIGNING_KEY is missing or not 32 bytes.'); process.exit(1); }
const key = createPrivateKey({ key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), seed]), format: 'der', type: 'pkcs8' });
const pub = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), Buffer.from(PUBLIC, 'base64')]), format: 'der', type: 'spki' });
const bytes = readFileSync(file);
const sig = sign(null, bytes, key);
if (!verify(null, bytes, pub, sig)) { console.error('The signing key does not match the public key built into the app.'); process.exit(1); }
writeFileSync(out, sig.toString('base64') + '\n');
console.log(`Signed ${file} (${bytes.length} bytes).`);
