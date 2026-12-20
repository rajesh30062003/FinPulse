import 'dotenv/config';
import path from 'path';
import { initDatabase } from '../db.js';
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

async function main() {
  const backupDirArg = getArg('--backup-dir') || process.env.BACKUP_DIR;
  const label = getArg('--label') || 'pre-sip-enhancement';

  if (!backupDirArg) {
    throw new Error('Specify --backup-dir <path-outside-git-and-public> or set BACKUP_DIR.');
  }

  const resolvedDir = path.resolve(backupDirArg);
  const repoRoot = path.resolve(process.cwd());
  if (
    resolvedDir.toLowerCase() === repoRoot.toLowerCase() ||
    resolvedDir.toLowerCase().startsWith(`${repoRoot.toLowerCase()}${path.sep}`)
  ) {
    throw new Error(
      `Refusing backup directory "${resolvedDir}" inside Git repository "${repoRoot}". Choose a directory outside public and Git directories.`
    );
  }

  await initDatabase();

  const { filePath, artifact } = await createEncryptedBackup({
    backupDir: resolvedDir,
    label,
  });

  const verified = verifyBackupIntegrity(filePath, { includeCollections: false });

  let restoredCounts: Record<string, number> = {};
  const restored = await restoreBackupToIsolatedTarget(filePath, {
    databaseName: `finpulse_restore_test_${Date.now()}`,
    applyCollections: (cols) => {
      restoredCounts = {
        users: cols.users.length,
        bankAccounts: cols.bankAccounts.length,
        cashWallets: cols.cashWallets.length,
        creditCards: cols.creditCards.length,
        transactions: cols.transactions.length,
        budgetAllocations: cols.budgetAllocations.length,
        investments: cols.investments.length,
        fixedDeposits: cols.fixedDeposits.length,
        emergencyFunds: cols.emergencyFunds.length,
        savingsGoals: cols.savingsGoals.length,
        notifications: cols.notifications.length,
      };
    },
  });

  console.log(
    JSON.stringify(
      {
        status: verified.valid && restored.valid ? 'VERIFIED' : 'FAILED',
        filePath,
        backupId: artifact.backupId,
        createdAt: artifact.createdAt,
        source: artifact.source,
        databaseName: artifact.databaseName,
        keyId: artifact.keyId,
        sha256Plaintext: verified.sha256Plaintext,
        sha256Ciphertext: verified.sha256Ciphertext,
        collectionCounts: verified.collectionCounts,
        restoredCounts,
      },
      null,
      2
    )
  );
  process.exit(0);
}

main().catch((err) => {
  console.error('Backup verification failed:', err?.message || err);
  process.exit(1);
});
