/**
 * Založení prvního administrátora platformy (SUPERADMIN).
 * Použití: npm run create-superadmin -w server -- --email admin@firma.cz --name "Jan Novák"
 * Heslo se zadává interaktivně (nezůstane v historii shellu).
 */
import readline from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { config } from '../config.js';
import { closeDb, col, connectDb } from '../db.js';
import { audit } from '../lib/audit.js';
import { hashPassword } from '../lib/crypto.js';
import { zEmail, zPassword } from '../lib/validate.js';

function arg(name: string) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const email = zEmail.parse(arg('email'));
  const name = arg('name') ?? email;
  const rl = readline.createInterface({ input: stdin, output: stdout });
  const password = process.env.SUPERADMIN_PASSWORD ?? (await rl.question('Heslo (min. 10 znaků, písmena + číslice): '));
  rl.close();
  zPassword.parse(password);
  await connectDb(config.databaseUrl, config.dbSchema);
  if (await col.admins().findOne({ email })) throw new Error('Administrátor s tímto e-mailem již existuje');
  const { insertedId } = await col.admins().insertOne({
    email,
    name,
    role: 'superadmin',
    passwordHash: await hashPassword(password),
    totpEnabled: false,
    failedLogins: 0,
    active: true,
    createdAt: new Date(),
  });
  await audit({ kind: 'system', id: 'system' }, 'admin.created_cli', { target: insertedId.toHexString(), detail: { email } });
  console.log(`Superadmin ${email} vytvořen. Při prvním přihlášení bude vyžadováno nastavení 2FA.`);
  await closeDb();
}

main().catch(async (e) => {
  console.error(e instanceof Error ? e.message : e);
  await closeDb();
  process.exit(1);
});
