#!/usr/bin/env node
/* Decrypt an emailed backup (radma-backup-YYYY-MM-DD.xlsx.enc) without the server.
   Usage:  node scripts/decrypt-backup.js radma-backup-2026-12-02.xlsx.enc
   The passphrase (BACKUP_ENCRYPTION_KEY) is asked for on the keyboard, so it does
   not end up in the shell history. It writes the .xlsx next to the file. */
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const { decrypt } = require('../src/backup-crypto');

async function askPassphrase() {
    if (process.env.BACKUP_ENCRYPTION_KEY) return process.env.BACKUP_ENCRYPTION_KEY.trim();
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    // Hide what is typed
    rl._writeToOutput = (s) => { if (s.includes('BACKUP_ENCRYPTION_KEY')) rl.output.write(s); };
    const answer = await new Promise((resolve) => rl.question('BACKUP_ENCRYPTION_KEY: ', resolve));
    rl.close();
    process.stdout.write('\n');
    return answer.trim();
}

(async () => {
    const input = process.argv[2];
    if (!input) {
        console.error('Usage: node scripts/decrypt-backup.js <file.xlsx.enc>');
        process.exit(2);
    }
    const out = input.replace(/\.enc$/i, '') === input ? input + '.xlsx' : input.replace(/\.enc$/i, '');
    if (fs.existsSync(out)) {
        console.error(`Refusing to overwrite ${out}`);
        process.exit(1);
    }
    try {
        const plain = decrypt(fs.readFileSync(input), await askPassphrase());
        fs.writeFileSync(out, plain);
        console.log(`Written: ${path.resolve(out)}`);
    } catch (err) {
        console.error(err.message);
        process.exit(1);
    }
})();
