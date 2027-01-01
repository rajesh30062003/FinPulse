import 'dotenv/config';
import path from 'path';
import {
  findUserByEmail,
  getDb,
  initDatabase,
  isAuthoritativeMongoMode,
  isAuthoritativeMongoReady,
  provisionVerifiedAdminRole,
  UserModel,
  BankAccountModel,
  CashWalletModel,
  CreditCardModel,
  InvestmentModel,
  TransactionModel,
} from '../db.js';
import {
  createEncryptedBackup,
  restoreBackupToIsolatedTarget,
  verifyBackupIntegrity,
} from '../services/backupService.js';

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

async function getCollectionCounts() {
  if (isAuthoritativeMongoMode()) {
    const [users, bankAccounts, cashWallets, creditCards, investments, transactions] = await Promise.all([
      UserModel.countDocuments({}),
      BankAccountModel.countDocuments({}),
      CashWalletModel.countDocuments({}),
      CreditCardModel.countDocuments({}),
      InvestmentModel.countDocuments({}),
      TransactionModel.countDocuments({}),
    ]);
    return { users, bankAccounts, cashWallets, creditCards, investments, transactions };
  }
  const db = getDb();
  return {
    users: db.users.length,
    bankAccounts: db.bankAccounts.length,
    cashWallets: db.cashWallets.length,
    creditCards: db.creditCards.length,
    investments: db.investments.length,
    transactions: db.transactions.length,
  };
}

async function main() {
  const email = (getArg('--email') || 'finalsemprojectmail@gmail.com').trim().toLowerCase();
  const backupDirArg = getArg('--backup-dir') || process.env.BACKUP_DIR;
  const confirmed = process.argv.includes('--confirm-admin-promotion');
  const allowLocal = process.argv.includes('--allow-local');

  if (!confirmed) {
    throw new Error(
      'Refusing database mutation without explicit --confirm-admin-promotion flag.'
    );
  }
  if (!backupDirArg) {
    throw new Error(
      'Mandatory --backup-dir <outside-git-path> is required so an encrypted backup is created and verified before admin role assignment.'
    );
  }

  const resolvedDir = path.resolve(backupDirArg);
  const repoRoot = path.resolve(process.cwd());
  if (
    resolvedDir.toLowerCase() === repoRoot.toLowerCase() ||
    resolvedDir.toLowerCase().startsWith(`${repoRoot.toLowerCase()}${path.sep}`)
  ) {
    throw new Error(`Backup directory must be outside Git repository (${repoRoot}).`);
  }

  await initDatabase();

  if (!allowLocal && (!isAuthoritativeMongoMode() || !isAuthoritativeMongoReady())) {
    throw new Error(
      'Production safeguard: Authoritative MongoDB connection is not ready. Pass real production MONGODB_URI or pass --allow-local explicitly for non-production stores.'
    );
  }

  const existingAccount = await findUserByEmail(email);
  if (!existingAccount) {
    throw new Error(`Target account ${email} was not found in the database.`);
  }
  if (!existingAccount.isVerified || existingAccount.accountStatus === 'deleted') {
    throw new Error(`Target account ${email} is not verified or is deleted; refusing admin promotion.`);
  }

  const beforeCounts = await getCollectionCounts();
  const { filePath, artifact } = await createEncryptedBackup({
    backupDir: resolvedDir,
    label: `pre-admin-provision-${email.replace(/[^a-z0-9]/g, '_')}`,
  });
  const verified = verifyBackupIntegrity(filePath, { includeCollections: false });
  const restored = await restoreBackupToIsolatedTarget(filePath, {
    databaseName: `finpulse_restore_verify_${Date.now()}`,
    sourceDatabaseName: artifact.databaseName,
    applyCollections: () => {},
  });
  if (!verified.valid || !restored.valid) {
    throw new Error('Encrypted backup verification or isolated restoration failed; aborting.');
  }

  const updatedUser = await provisionVerifiedAdminRole(email, {
    operatorContext: 'cli:provision-admin',
  });
  const afterCounts = await getCollectionCounts();

  console.log(
    JSON.stringify(
      {
        status: 'PROMOTED',
        email: updatedUser.email,
        role: updatedUser.role,
        backupId: artifact.backupId,
        backupVerified: verified.valid,
        restoreVerified: restored.valid,
        beforeCounts,
        afterCounts,
      },
      null,
      2
    )
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('Admin provisioning failed:', err?.message || err);
  process.exit(1);
});
