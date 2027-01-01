import 'dotenv/config';
import os from 'os';
import path from 'path';
import mongoose from 'mongoose';
import {
  AdminAuditLogModel,
  AdminDeletionQuotaModel,
  AuditBudgetSnapshotModel,
  BankAccountModel,
  BroadcastCampaignModel,
  BudgetAllocationModel,
  CashWalletModel,
  CreditCardModel,
  EmailLogModel,
  EmailOutboxModel,
  EmailVerificationModel,
  EmergencyFundModel,
  FixedDepositModel,
  ImprovementRequestModel,
  InvestmentModel,
  MigrationModel,
  MoneyObligationModel,
  NotificationModel,
  RefreshTokenModel,
  ReleaseDraftModel,
  SavingsGoalModel,
  SupportConversationModel,
  TransactionModel,
  UserModel,
  initDatabase,
  isAuthoritativeMongoMode,
  isAuthoritativeMongoReady,
} from '../db.js';
import {
  BackupCollectionsDump,
  computeCollectionCounts,
  createEncryptedBackup,
  REQUIRED_BACKUP_COLLECTION_KEYS,
  restoreBackupToIsolatedTarget,
  verifyBackupIntegrity,
} from '../services/backupService.js';

function getArg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  const eq = process.argv.find((a) => a.startsWith(`${name}=`));
  return eq ? eq.slice(name.length + 1) : undefined;
}

function isPathInside(candidatePath: string, parentDir: string): boolean {
  const resolvedCandidate = path.resolve(candidatePath).toLowerCase();
  const resolvedParent = path.resolve(parentDir).toLowerCase();
  return (
    resolvedCandidate === resolvedParent ||
    resolvedCandidate.startsWith(`${resolvedParent}${path.sep}`)
  );
}

function assertDurableBackupDirectory(backupDirArg: string, allowTempDir: boolean): string {
  const resolvedDir = path.resolve(backupDirArg);
  const repoRoot = path.resolve(process.cwd());
  if (isPathInside(resolvedDir, repoRoot)) {
    throw new Error(
      `Refusing backup directory "${resolvedDir}" inside Git repository "${repoRoot}". Choose a directory outside the repository.`
    );
  }

  if (!allowTempDir) {
    const tempRoots = [
      os.tmpdir(),
      process.env.TEMP,
      process.env.TMP,
      process.env.TMPDIR,
      '/tmp',
      '/var/tmp',
    ].filter((x): x is string => Boolean(x && x.trim()));
    for (const tmpRoot of tempRoots) {
      if (isPathInside(resolvedDir, tmpRoot)) {
        throw new Error(
          `Refusing backup directory "${resolvedDir}" inside temporary storage "${tmpRoot}". Choose durable off-host / persistent disk storage outside temp folders.`
        );
      }
    }
  }
  return resolvedDir;
}

const BACKUP_COLLECTION_MODELS: Record<keyof BackupCollectionsDump, mongoose.Model<any>> = {
  users: UserModel,
  bankAccounts: BankAccountModel,
  cashWallets: CashWalletModel,
  creditCards: CreditCardModel,
  transactions: TransactionModel,
  budgetAllocations: BudgetAllocationModel,
  investments: InvestmentModel,
  fixedDeposits: FixedDepositModel,
  emergencyFunds: EmergencyFundModel,
  savingsGoals: SavingsGoalModel,
  notifications: NotificationModel,
  emailLogs: EmailLogModel,
  improvementRequests: ImprovementRequestModel,
  supportConversations: SupportConversationModel,
  emailOutbox: EmailOutboxModel,
  migrations: MigrationModel,
  moneyObligations: MoneyObligationModel,
  adminAuditLogs: AdminAuditLogModel,
  auditBudgetSnapshots: AuditBudgetSnapshotModel,
  broadcastCampaigns: BroadcastCampaignModel,
  releaseDrafts: ReleaseDraftModel,
  adminDeletionQuotas: AdminDeletionQuotaModel,
  refreshTokens: RefreshTokenModel,
  emailVerifications: EmailVerificationModel,
};

async function performRealIsolatedMongoRestore(params: {
  backupFilePath: string;
  isolatedDbName: string;
  sourceDbName: string;
  targetMongoUri: string;
  cleanupAfterVerify: boolean;
}) {
  const conn = await mongoose
    .createConnection(params.targetMongoUri, {
      dbName: params.isolatedDbName,
      serverSelectionTimeoutMS: 10000,
    })
    .asPromise();

  try {
    const existingDatabaseNames: string[] = [];
    try {
      const adminList = await conn.db!.admin().listDatabases();
      for (const dbInfo of adminList.databases || []) {
        if (dbInfo?.name) existingDatabaseNames.push(String(dbInfo.name));
      }
    } catch {
      // Cluster user may have DB-scoped permissions without listDatabases; collection check below still enforces emptiness.
    }

    let restoredCounts: Record<keyof BackupCollectionsDump, number> | null = null;

    const restored = await restoreBackupToIsolatedTarget(params.backupFilePath, {
      databaseName: params.isolatedDbName,
      sourceDatabaseName: params.sourceDbName,
      existingDatabaseNames,
      isTargetEmpty: async () => {
        const existingCols = await conn.db!.listCollections().toArray();
        return existingCols.length === 0;
      },
      applyCollections: async (cols) => {
        const dbHandle = conn.db!;
        const liveCounts = {} as Record<keyof BackupCollectionsDump, number>;
        for (const key of REQUIRED_BACKUP_COLLECTION_KEYS) {
          const collectionName = BACKUP_COLLECTION_MODELS[key].collection.name;
          const docs = cols[key] || [];
          if (docs.length > 0) {
            await dbHandle.collection(collectionName).insertMany(
              docs.map((d) => ({ ...d })),
              { ordered: true }
            );
          } else {
            await dbHandle.createCollection(collectionName);
          }
          liveCounts[key] = await dbHandle.collection(collectionName).countDocuments({});
        }
        restoredCounts = liveCounts;
      },
    });

    if (params.cleanupAfterVerify) {
      await conn.dropDatabase();
    }

    return {
      restored,
      restoredCounts: restoredCounts!,
      restoreMode: 'isolated_mongodb_database' as const,
      isolatedDbRetained: !params.cleanupAfterVerify,
    };
  } finally {
    await conn.close();
  }
}

async function main() {
  const backupDirArg = getArg('--backup-dir') || process.env.BACKUP_DIR;
  const label = getArg('--label') || 'pre-v3.2.0-prod';
  const allowLocal = process.argv.includes('--allow-local');
  const allowTempDir = process.argv.includes('--allow-temp-dir');
  const cleanupIsolatedDb = process.argv.includes('--cleanup-isolated-db');
  const isolatedMongoUri =
    getArg('--isolated-mongo-uri') ||
    process.env.ISOLATED_RESTORE_MONGODB_URI ||
    process.env.MONGODB_URI;

  if (!backupDirArg) {
    throw new Error('Specify --backup-dir <durable-path-outside-git-public-and-temp> or set BACKUP_DIR.');
  }

  const resolvedDir = assertDurableBackupDirectory(backupDirArg, allowTempDir);

  await initDatabase();

  if (!allowLocal && (!isAuthoritativeMongoMode() || !isAuthoritativeMongoReady())) {
    throw new Error(
      'Production safeguard: live MongoDB Atlas connection is not ready. Ensure MONGODB_URI is set in session memory before running production backup (or pass --allow-local only for isolated non-production dry runs).'
    );
  }

  const { filePath, artifact } = await createEncryptedBackup({
    backupDir: resolvedDir,
    label,
  });

  if (!allowLocal && artifact.source !== 'mongodb_atlas') {
    throw new Error(`Expected mongodb_atlas backup source in production, got "${artifact.source}".`);
  }

  const verified = verifyBackupIntegrity(filePath, { includeCollections: false });

  const isolatedDbName = `finpulse_restore_test_${Date.now()}`;
  let restoredResult: Awaited<ReturnType<typeof restoreBackupToIsolatedTarget>>;
  let liveRestoredCounts: Record<keyof BackupCollectionsDump, number> | null = null;
  let restoreMode: 'isolated_mongodb_database' | 'isolated_memory_target' = 'isolated_memory_target';
  let isolatedDbRetained = false;

  if (artifact.source === 'mongodb_atlas') {
    if (!isolatedMongoUri) {
      throw new Error('MONGODB_URI (or --isolated-mongo-uri) is required to perform real isolated MongoDB restore verification.');
    }
    const realRes = await performRealIsolatedMongoRestore({
      backupFilePath: filePath,
      isolatedDbName,
      sourceDbName: artifact.databaseName,
      targetMongoUri: isolatedMongoUri,
      cleanupAfterVerify: cleanupIsolatedDb,
    });
    restoredResult = realRes.restored;
    liveRestoredCounts = realRes.restoredCounts;
    restoreMode = realRes.restoreMode;
    isolatedDbRetained = realRes.isolatedDbRetained;
  } else {
    const isolatedStores = new Map<string, Map<keyof BackupCollectionsDump, any[]>>();
    restoredResult = await restoreBackupToIsolatedTarget(filePath, {
      databaseName: isolatedDbName,
      sourceDatabaseName: artifact.databaseName,
      existingDatabaseNames: Array.from(isolatedStores.keys()),
      isTargetEmpty: () => !isolatedStores.has(isolatedDbName),
      applyCollections: (cols) => {
        const target = new Map<keyof BackupCollectionsDump, any[]>();
        for (const key of REQUIRED_BACKUP_COLLECTION_KEYS) {
          target.set(key, (cols[key] || []).map((d) => ({ ...d })));
        }
        isolatedStores.set(isolatedDbName, target);
        const dump = Object.fromEntries(
          REQUIRED_BACKUP_COLLECTION_KEYS.map((k) => [k, target.get(k) || []])
        ) as unknown as BackupCollectionsDump;
        liveRestoredCounts = computeCollectionCounts(dump);
      },
    });
  }

  const mismatches = REQUIRED_BACKUP_COLLECTION_KEYS.filter(
    (k) => !liveRestoredCounts || liveRestoredCounts[k] !== verified.collectionCounts[k]
  );
  if (!verified.valid || !restoredResult.valid || !restoredResult.countsMatch || mismatches.length > 0) {
    throw new Error(
      `Backup or 16-collection real isolated restore verification failed${mismatches.length ? ` (mismatches: ${mismatches.join(', ')})` : ''}.`
    );
  }

  console.log(
    JSON.stringify(
      {
        status: 'VERIFIED',
        filePath,
        backupId: artifact.backupId,
        createdAt: artifact.createdAt,
        source: artifact.source,
        databaseName: artifact.databaseName,
        isolatedRestoreTarget: isolatedDbName,
        restoreMode,
        isolatedDbRetained,
        keyId: artifact.keyId,
        sha256Plaintext: verified.sha256Plaintext,
        sha256Ciphertext: verified.sha256Ciphertext,
        collectionCounts: verified.collectionCounts,
        restoredCounts: liveRestoredCounts,
        countsMatched: true,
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
