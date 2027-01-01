import cron from 'node-cron';
import {
  assertAuthoritativeDatabaseReady,
  DatabaseUnavailableError,
  generateSecureId,
  persistFixedDeposit,
  persistInvestment,
  persistMoneyObligation,
  persistNotification,
  queryAllUsersForScheduler,
  queryBankAccounts,
  queryCreditCards,
  queryFixedDeposits,
  queryInvestments,
  queryNotifications,
  queryObligationsForUser,
} from '../db.js';
import { EmailService } from './emailService.js';
import { getBudgetReport } from './analyticsService.js';
import { getCurrentMonthYear } from '../utils/dateUtils.js';
import { buildInvestmentSchedule } from '../utils/investmentSipUtils.js';
import { INotification } from '../types.js';
import { runScheduledEncryptedBackup } from './backupService.js';
import { sanitizeApplicationLog } from './cryptoService.js';

export class SchedulerService {
  private static cronTasks: any[] = [];
  private static activeGlobalRun: Promise<void> | null = null;
  private static activeUserRuns = new Map<string, Promise<void>>();

  static startScheduledJobs() {
    if (
      process.env.NODE_ENV === 'test' ||
      Boolean(process.env.NODE_TEST_CONTEXT) ||
      process.env.FINPULSE_DISABLE_SCHEDULER === 'true'
    ) {
      return;
    }

    // 1. Run daily at 09:00 AM for CC bills, FD maturities, and budget thresholds
    const dailyJob = cron.schedule('0 9 * * *', async () => {
      console.log('Running daily financial reminder checks...');
      try {
        await this.runChecks();
      } catch (err: any) {
        console.warn('[Scheduler] Daily reminder check skipped:', sanitizeApplicationLog(err?.message || err));
      }
    });

    this.cronTasks.push(dailyJob);

    if (process.env.ENABLE_AUTOMATED_BACKUPS === 'true') {
      const dailyBackupJob = cron.schedule('0 2 * * *', async () => {
        console.log('Running daily encrypted backup and SHA-256 verification...');
        await runScheduledEncryptedBackup({ sendAlertEmail: true });
      });
      this.cronTasks.push(dailyBackupJob);
    }

    console.log('Automated financial scheduler initialized with Node Cron.');
  }

  static stopAllJobs() {
    for (const task of this.cronTasks) {
      try {
        task?.stop?.();
        task?.destroy?.();
      } catch {
        // Ignore task stop errors
      }
    }
    this.cronTasks = [];
  }

  static async runChecks(specificUserId?: string): Promise<void> {
    assertAuthoritativeDatabaseReady('SchedulerService.runChecks');

    if (!specificUserId) {
      if (this.activeGlobalRun) {
        return this.activeGlobalRun;
      }
      const p = this.executeRunChecks().finally(() => {
        if (this.activeGlobalRun === p) this.activeGlobalRun = null;
      });
      this.activeGlobalRun = p;
      return p;
    }

    const existingUserRun = this.activeUserRuns.get(specificUserId);
    if (existingUserRun) {
      return existingUserRun;
    }
    const p = this.executeRunChecks(specificUserId).finally(() => {
      if (this.activeUserRuns.get(specificUserId) === p) {
        this.activeUserRuns.delete(specificUserId);
      }
    });
    this.activeUserRuns.set(specificUserId, p);
    return p;
  }

  private static async executeRunChecks(specificUserId?: string): Promise<void> {
    assertAuthoritativeDatabaseReady('SchedulerService.runChecks');
    const users = await queryAllUsersForScheduler(specificUserId);

    const now = new Date();
    const todayDay = now.getDate();
    const todayIso = now.toISOString();
    const currentMonthYear = getCurrentMonthYear(now);

    for (const user of users) {
      if ((user as any).accountStatus === 'deleted' || (user as any).accountStatus === 'suspended') continue;
      const [userCards, userFDs, accounts, userInvestments, userObligations, existingNotifs] = await Promise.all([
        queryCreditCards(user.id, { activeOnly: true }),
        queryFixedDeposits(user.id, { activeOnly: true }),
        queryBankAccounts(user.id, { activeOnly: true }),
        queryInvestments(user.id),
        queryObligationsForUser(user.id),
        queryNotifications(user.id),
      ]);

      // 1. Check Credit Card Bills
      for (const card of userCards) {
        if (card.outstandingBalanceInPaise > 0) {
          const isReminderDay = todayDay === (user.reminderDayOfMonth || 25);
          const daysToDue = card.dueDay >= todayDay ? card.dueDay - todayDay : 30 - (todayDay - card.dueDay);

          if (isReminderDay || daysToDue <= 3) {
            const recentNotif = existingNotifs.find(
              n => n.type === 'bill_reminder' && n.metadata?.cardId === card.id &&
              new Date(n.createdAt).getTime() > Date.now() - 24 * 3600000
            );

            if (!recentNotif) {
              const formattedAmt = (card.outstandingBalanceInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
              const notif: INotification = {
                id: generateSecureId('notif-bill'),
                userId: user.id,
                title: `Credit Card Bill Reminder: ${card.cardName}`,
                message: `Outstanding balance of ${formattedAmt} is due on the ${card.dueDay}th. Settle to avoid interest.`,
                type: 'bill_reminder',
                isRead: false,
                metadata: { cardId: card.id, amountInPaise: card.outstandingBalanceInPaise },
                createdAt: todayIso
              };
              await persistNotification(notif);
              existingNotifs.unshift(notif);

              if (user.emailNotificationsEnabled) {
                try {
                  await EmailService.sendCreditCardBillReminder(user, {
                    cardName: card.cardName,
                    lastFourDigits: card.lastFourDigits,
                    outstandingPaise: card.outstandingBalanceInPaise,
                    dueDay: card.dueDay
                  });
                } catch (err: any) {
                  if (err instanceof DatabaseUnavailableError) throw err;
                  console.warn('[Scheduler] CC reminder email skipped:', sanitizeApplicationLog(err?.message));
                }
              }
            }
          }
        }
      }

      // 2. Check Fixed Deposit Maturities
      for (const fd of userFDs) {
        const matDate = new Date(fd.maturityDate);
        const diffMs = matDate.getTime() - now.getTime();
        const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));

        if (diffDays <= 30 && diffDays >= 0) {
          const reminderTag = diffDays <= 1 ? 'due' : diffDays <= 7 ? '7d' : '30d';

          if (!fd.remindersSent.includes(reminderTag)) {
            const nextReminders = [...fd.remindersSent, reminderTag];
            const updatedFd = { ...fd, remindersSent: nextReminders };
            await persistFixedDeposit(updatedFd);
            fd.remindersSent = nextReminders;

            const notif: INotification = {
              id: generateSecureId('notif-fd'),
              userId: user.id,
              title: `FD Maturity Alert: ${fd.fdName}`,
              message: `Your FD with ${fd.bankName} matures in ${diffDays} day(s) on ${matDate.toLocaleDateString()}. Expected payout: ${(fd.maturityAmountInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}.`,
              type: 'fd_maturity',
              isRead: false,
              metadata: { fdId: fd.id, daysRemaining: diffDays },
              createdAt: todayIso
            };
            await persistNotification(notif);
            existingNotifs.unshift(notif);

            if (user.emailNotificationsEnabled) {
              try {
                await EmailService.sendFDMaturityAlert(user, {
                  fdName: fd.fdName,
                  bankName: fd.bankName,
                  principalPaise: fd.principalInPaise,
                  maturityAmountPaise: fd.maturityAmountInPaise,
                  maturityDate: fd.maturityDate,
                  daysRemaining: diffDays
                });
              } catch (err: any) {
                if (err instanceof DatabaseUnavailableError) throw err;
                console.warn('[Scheduler] FD maturity email skipped:', sanitizeApplicationLog(err?.message));
              }
            }
          }
        }
      }

      // 3. Low Bank Balance Warnings
      for (const acc of accounts) {
        if (acc.balanceInPaise < 200000) {
          const exists = existingNotifs.find(
            n => n.type === 'low_balance' && n.metadata?.accountId === acc.id &&
            new Date(n.createdAt).getTime() > Date.now() - 48 * 3600000
          );
          if (!exists) {
            const notif: INotification = {
              id: generateSecureId('notif-bal'),
              userId: user.id,
              title: `Low Balance Alert: ${acc.bankName}`,
              message: `${acc.accountNickname} balance is currently ${(acc.balanceInPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}.`,
              type: 'low_balance',
              isRead: false,
              metadata: { accountId: acc.id },
              createdAt: todayIso
            };
            await persistNotification(notif);
            existingNotifs.unshift(notif);
          }
        }
      }

      // 4. Budget Threshold Warning (>= 85% or >= 100%)
      try {
        const budgetReport = await getBudgetReport(user.id, currentMonthYear);
        const pct = budgetReport.budgetUtilizationPercent;
        if (pct >= 85) {
          const level = pct >= 100 ? 'exceeded' : 'warning';
          const exists = existingNotifs.find(
            n =>
              n.type === 'budget_exceeded' &&
              n.metadata?.monthYear === currentMonthYear &&
              n.metadata?.level === level &&
              new Date(n.createdAt).getTime() > Date.now() - 24 * 3600000
          );
          if (!exists) {
            const spentStr = (budgetReport.eligibleExpensesPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
            const limitStr = (budgetReport.totalBudgetPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
            const notif: INotification = {
              id: generateSecureId('notif-budget'),
              userId: user.id,
              title: pct >= 100 ? 'Monthly Budget Exceeded' : 'Budget Threshold Warning',
              message: `You have spent ${spentStr} (${pct}%) of your ${limitStr} budget for ${currentMonthYear}.`,
              type: 'budget_exceeded',
              isRead: false,
              metadata: { monthYear: currentMonthYear, level, utilizationPercent: pct },
              createdAt: todayIso
            };
            await persistNotification(notif);
            existingNotifs.unshift(notif);
          }
        }
      } catch (err: any) {
        if ((err as any)?.name === 'DatabaseUnavailableError') throw err;
        console.warn('[Scheduler] Budget check skipped:', sanitizeApplicationLog(err?.message));
      }

      // 5. Recurring Investment SIP Reminders (never marks contributions paid)
      const todayCal = todayIso.slice(0, 10);
      for (const inv of userInvestments) {
        if (!inv.isRecurring || inv.notificationsEnabled === false) continue;
        const { summary } = buildInvestmentSchedule(inv, todayCal);
        if (!summary.isReminderDueNow || !summary.reminderPeriodKey) continue;

        const periodKey = summary.reminderPeriodKey;
        if (inv.lastReminderSentForPeriod === periodKey) continue;

        const alreadyNotified = existingNotifs.some(
          (n) =>
            n.type === 'investment_sip' &&
            n.metadata?.investmentId === inv.id &&
            n.metadata?.periodKey === periodKey
        );
        if (alreadyNotified) continue;

        const amtPaise = inv.contributionAmountInPaise || inv.investedAmountInPaise || 0;
        const formattedAmt = (amtPaise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });
        const statusWord = summary.nextPaymentStatus === 'Overdue' ? 'Overdue' : 'Due';
        const notif: INotification = {
          id: generateSecureId('notif-sip'),
          userId: user.id,
          title: `SIP Reminder (${statusWord}): ${inv.name}`,
          message: `Recurring ${summary.frequency} contribution of ${formattedAmt} for ${periodKey} is ${statusWord.toLowerCase()} (due ${summary.nextDueDate || 'this month'}).`,
          type: 'investment_sip',
          isRead: false,
          metadata: {
            investmentId: inv.id,
            periodKey,
            dueDate: summary.nextDueDate,
            amountInPaise: amtPaise,
            status: summary.nextPaymentStatus,
          },
          createdAt: todayIso,
        };
        await persistNotification(notif);
        existingNotifs.unshift(notif);

        await persistInvestment({
          ...inv,
          lastReminderSentForPeriod: periodKey,
        });
      }

      // 6. Borrow, Lend & Refundable Deposit Upcoming / Pending / Overdue Reminders (owner-only, deduplicated)
      for (const ob of userObligations) {
        if (!ob.reminderEnabled || ob.outstandingAmountInPaise <= 0 || ob.status === 'Fully settled') {
          continue;
        }
        if (ob.lastReminderSentDateKey === todayCal) continue;

        let shouldNotify = false;
        if (ob.dueDate) {
          const dueCal = String(ob.dueDate).slice(0, 10);
          const diffDays = Math.ceil(
            (new Date(dueCal).getTime() - new Date(todayCal).getTime()) / (1000 * 60 * 60 * 24)
          );
          const daysBefore = Number.isFinite(Number(ob.reminderDaysBefore)) ? Number(ob.reminderDaysBefore) : 3;
          if (diffDays <= daysBefore) {
            shouldNotify = true;
          }
        } else if (ob.status === 'Overdue') {
          shouldNotify = true;
        }
        if (!shouldNotify) continue;

        const alreadyInApp = existingNotifs.some(
          (n) =>
            n.metadata?.obligationId === ob.id &&
            String(n.createdAt).slice(0, 10) === todayCal
        );
        if (!alreadyInApp) {
          const formattedOut = (ob.outstandingAmountInPaise / 100).toLocaleString('en-IN', {
            style: 'currency',
            currency: 'INR',
          });
          const typeLabel =
            ob.type === 'borrow'
              ? 'Borrowed Loan Repayment'
              : ob.type === 'lend'
              ? 'Lent Money Recovery'
              : 'Refundable Deposit';
          const notif: INotification = {
            id: generateSecureId('notif-obl'),
            userId: user.id,
            title: `${ob.status === 'Overdue' ? 'Overdue' : 'Upcoming'} Reminder: ${typeLabel}`,
            message: `${ob.counterpartyName} · Outstanding ${formattedOut}${ob.dueDate ? ` (due ${ob.dueDate.slice(0, 10)})` : ''}.`,
            type: 'bill_reminder',
            isRead: false,
            metadata: {
              obligationId: ob.id,
              obligationType: ob.type,
              amountInPaise: ob.outstandingAmountInPaise,
              dueDate: ob.dueDate,
              status: ob.status,
            },
            createdAt: todayIso,
          };
          await persistNotification(notif);
          existingNotifs.unshift(notif);
        }

        if (user.isVerified && user.emailNotificationsEnabled) {
          try {
            await EmailService.sendObligationReminderEmail(user, {
              id: ob.id,
              type: ob.type,
              counterpartyName: ob.counterpartyName,
              outstandingAmountInPaise: ob.outstandingAmountInPaise,
              dueDate: ob.dueDate,
              status: ob.status,
              dateKey: todayCal,
            });
          } catch (err: any) {
            if (err instanceof DatabaseUnavailableError) throw err;
            console.warn('[Scheduler] Obligation reminder email skipped:', sanitizeApplicationLog(err?.message));
          }
        }

        await persistMoneyObligation({
          ...ob,
          lastReminderSentDateKey: todayCal,
        });
      }
    }
  }
}
