import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  BillingHandoverRecord,
  BillingInvoice,
  BillingLedgerEntry,
  BillingOverviewStats,
  BillingPackage,
  BillingSettings,
  BillingSubscriber,
  IspPackageItem,
  ResellerWalletConfig,
  ResellerWalletTransaction,
  SmartIspCustomerRecord,
} from '../../shared/types.ts';
import { getTenantDir } from '../config/store.ts';
import { lookupMacVendor } from './macVendor.ts';

function writeJsonAtomic(filePath: string, data: unknown): void {
  const dir = path.dirname(filePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const tmp = `${filePath}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), {
    encoding: 'utf-8',
    mode: 0o600,
  });
  fs.renameSync(tmp, filePath);
}

function readJsonArray<T>(filePath: string): T[] {
  if (!fs.existsSync(filePath)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function getBstDateIso(date = new Date()): string {
  const shifted = new Date(date.getTime() + 6 * 3600 * 1000);
  return shifted.toISOString().slice(0, 10);
}

export function getBstMonthKey(date = new Date()): string {
  return getBstDateIso(date).slice(0, 7);
}

export function addMonthsToDateIso(baseIso: string, months: number, fixedDay?: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(baseIso || '').trim());
  const now = new Date(getBstDateIso() + 'T00:00:00Z');
  const start = m
    ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
    : now;
  if (Number.isNaN(start.getTime())) {
    start.setTime(now.getTime());
  }
  const targetYear = start.getUTCFullYear();
  const targetMonth = start.getUTCMonth() + months;
  const desiredDay =
    typeof fixedDay === 'number' && fixedDay >= 1 && fixedDay <= 28
      ? fixedDay
      : start.getUTCDate();
  const lastDayOfTargetMonth = new Date(
    Date.UTC(targetYear, targetMonth + 1, 0)
  ).getUTCDate();
  const clampedDay = Math.min(desiredDay, lastDayOfTargetMonth);
  const result = new Date(Date.UTC(targetYear, targetMonth, clampedDay));
  return result.toISOString().slice(0, 10);
}

export function computeDaysUntilExpiry(expiryIso: string): number | null {
  const clean = String(expiryIso || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return null;
  const expMs = Date.parse(`${clean}T00:00:00Z`);
  const todayMs = Date.parse(`${getBstDateIso()}T00:00:00Z`);
  if (!Number.isFinite(expMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((expMs - todayMs) / (24 * 3600 * 1000));
}

export function getDefaultBillingSettings(businessName = 'Fiber Internet ISP'): BillingSettings {
  return {
    companyName: businessName || 'Fiber Internet ISP',
    companyAddress: 'Dhaka, Bangladesh',
    companyPhone: '',
    invoicePrefix: 'INV',
    defaultBillingCycle: 'monthly_fixed',
    defaultBillingDay: 10,
    defaultGraceDays: 3,
    autoGenerateMonthlyBills: true,
    autoApplyAdvanceBalance: true,
    autoSendInvoiceWhatsApp: true,
    autoSendInvoiceSms: false,
    autoSuspendExpired: false,
    expiredMikrotikProfile: '',
    autoReconnectOnInvoicePay: true,
    referralBonusAmount: 100,
    updatedAt: new Date().toISOString(),
  };
}

export function loadBillingSettings(
  uid: string,
  fallbackBusinessName?: string
): BillingSettings {
  const filePath = path.join(getTenantDir(uid), 'billing_settings.json');
  const defaults = getDefaultBillingSettings(fallbackBusinessName);
  if (!fs.existsSync(filePath)) return defaults;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as Partial<BillingSettings>;
    return {
      ...defaults,
      ...parsed,
      invoicePrefix: String(parsed?.invoicePrefix || defaults.invoicePrefix)
        .replace(/[^A-Za-z0-9-]/g, '')
        .toUpperCase()
        .slice(0, 10) || 'INV',
      defaultBillingDay: Math.min(
        28,
        Math.max(1, Math.round(Number(parsed?.defaultBillingDay || defaults.defaultBillingDay)))
      ),
      defaultGraceDays: Math.min(
        30,
        Math.max(0, Math.round(Number(parsed?.defaultGraceDays ?? defaults.defaultGraceDays)))
      ),
    };
  } catch {
    return defaults;
  }
}

export function saveBillingSettings(
  uid: string,
  settings: BillingSettings
): BillingSettings {
  const filePath = path.join(getTenantDir(uid), 'billing_settings.json');
  const next = { ...settings, updatedAt: new Date().toISOString() };
  writeJsonAtomic(filePath, next);
  return next;
}

export function loadBillingPackages(
  uid: string,
  seedFromIspPackages?: IspPackageItem[]
): BillingPackage[] {
  const filePath = path.join(getTenantDir(uid), 'billing_packages.json');
  const existing = readJsonArray<BillingPackage>(filePath);
  if (existing.length > 0) return existing;

  if (Array.isArray(seedFromIspPackages) && seedFromIspPackages.length > 0) {
    const now = new Date().toISOString();
    const seeded: BillingPackage[] = seedFromIspPackages.map((p) => {
      const priceMatch = String(p.monthlyPrice || '').match(/\d+(?:\.\d+)?/);
      const monthlyPrice = priceMatch ? Math.max(0, Number(priceMatch[0])) : 500;
      const setupMatch = String(p.setupFee || '').match(/\d+(?:\.\d+)?/);
      const setupFee = setupMatch ? Math.max(0, Number(setupMatch[0])) : 0;
      return {
        id: p.id || crypto.randomBytes(4).toString('hex'),
        name: p.name,
        speedMbps: p.speedMbps || '10 Mbps',
        monthlyPrice,
        resellerPrice: Math.round(monthlyPrice * 0.8),
        setupFee,
        mikrotikProfile: p.name,
        graceDays: 3,
        vatPercent: 0,
        features: p.features || '',
        active: p.active !== false,
        createdAt: now,
        updatedAt: now,
      };
    });
    saveBillingPackages(uid, seeded);
    return seeded;
  }

  return [];
}

export function saveBillingPackages(
  uid: string,
  packages: BillingPackage[]
): BillingPackage[] {
  const filePath = path.join(getTenantDir(uid), 'billing_packages.json');
  const trimmed = packages.slice(0, 200);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function loadBillingSubscribers(uid: string): BillingSubscriber[] {
  return readJsonArray<BillingSubscriber>(
    path.join(getTenantDir(uid), 'billing_subscribers.json')
  );
}

export function saveBillingSubscribers(
  uid: string,
  subscribers: BillingSubscriber[]
): BillingSubscriber[] {
  const filePath = path.join(getTenantDir(uid), 'billing_subscribers.json');
  const trimmed = subscribers.slice(0, 15000);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function loadBillingInvoices(uid: string): BillingInvoice[] {
  return readJsonArray<BillingInvoice>(
    path.join(getTenantDir(uid), 'billing_invoices.json')
  );
}

export function saveBillingInvoices(
  uid: string,
  invoices: BillingInvoice[]
): BillingInvoice[] {
  const filePath = path.join(getTenantDir(uid), 'billing_invoices.json');
  const trimmed = invoices.slice(0, 30000);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function loadBillingLedger(uid: string): BillingLedgerEntry[] {
  return readJsonArray<BillingLedgerEntry>(
    path.join(getTenantDir(uid), 'billing_ledger.json')
  );
}

export function saveBillingLedger(
  uid: string,
  entries: BillingLedgerEntry[]
): BillingLedgerEntry[] {
  const filePath = path.join(getTenantDir(uid), 'billing_ledger.json');
  const trimmed = entries.slice(0, 15000);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function loadResellerWallets(uid: string): ResellerWalletConfig[] {
  return readJsonArray<ResellerWalletConfig>(
    path.join(getTenantDir(uid), 'reseller_wallets.json')
  );
}

export function saveResellerWallets(
  uid: string,
  wallets: ResellerWalletConfig[]
): ResellerWalletConfig[] {
  const filePath = path.join(getTenantDir(uid), 'reseller_wallets.json');
  const trimmed = wallets.slice(0, 500);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function loadResellerTransactions(uid: string): ResellerWalletTransaction[] {
  return readJsonArray<ResellerWalletTransaction>(
    path.join(getTenantDir(uid), 'reseller_transactions.json')
  );
}

export function saveResellerTransactions(
  uid: string,
  txs: ResellerWalletTransaction[]
): ResellerWalletTransaction[] {
  const filePath = path.join(getTenantDir(uid), 'reseller_transactions.json');
  const trimmed = txs.slice(0, 10000);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function loadBillingHandovers(uid: string): BillingHandoverRecord[] {
  return readJsonArray<BillingHandoverRecord>(
    path.join(getTenantDir(uid), 'billing_handovers.json')
  );
}

export function saveBillingHandovers(
  uid: string,
  handovers: BillingHandoverRecord[]
): BillingHandoverRecord[] {
  const filePath = path.join(getTenantDir(uid), 'billing_handovers.json');
  const trimmed = handovers.slice(0, 5000);
  writeJsonAtomic(filePath, trimmed);
  return trimmed;
}

export function generateNextCustomerCode(existing: BillingSubscriber[]): string {
  let maxNum = 1000;
  for (const s of existing) {
    const m = /(\d+)$/.exec(s.customerCode || '');
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n > maxNum) maxNum = n;
    }
  }
  return `CUS-${maxNum + 1}`;
}

export function generateNextInvoiceNo(
  prefix: string,
  monthKey: string,
  existing: BillingInvoice[]
): string {
  const cleanPrefix = (prefix || 'INV').toUpperCase().replace(/[^A-Z0-9-]/g, '') || 'INV';
  const ym = monthKey.replace('-', '');
  const base = `${cleanPrefix}-${ym}-`;
  let maxSeq = 0;
  for (const inv of existing) {
    if (inv.invoiceNo.startsWith(base)) {
      const seq = Number(inv.invoiceNo.slice(base.length));
      if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return `${base}${String(maxSeq + 1).padStart(4, '0')}`;
}

export function convertSubscriberToSmartIsp(
  sub: BillingSubscriber,
  prevMatch?: SmartIspCustomerRecord
): SmartIspCustomerRecord {
  const remainingDays = computeDaysUntilExpiry(sub.expiryDate);
  const mappedStatus: SmartIspCustomerRecord['status'] =
    sub.status === 'suspended' || sub.status === 'left'
      ? 'disabled'
      : sub.status === 'expired' || (typeof remainingDays === 'number' && remainingDays < 0)
        ? 'expired'
        : 'active';

  return {
    id: sub.id,
    name: sub.name,
    username: sub.username,
    phoneNumber: sub.phoneNumber,
    packageName: sub.packageName,
    billAmount: `${Math.max(0, Math.round(sub.monthlyFee - sub.discount))} BDT`,
    dueAmount: `${Math.max(0, Math.round(sub.dueAmount))} BDT`,
    expiredDate: sub.expiryDate,
    remainingDays,
    status: mappedStatus,
    onlineStatus: sub.onlineStatus || prevMatch?.onlineStatus || 'unknown',
    onuStatus: prevMatch?.onuStatus || 'unknown',
    ...(prevMatch?.onuPower ? { onuPower: prevMatch.onuPower } : {}),
    uptime: sub.uptime || prevMatch?.uptime || undefined,
    ...(prevMatch?.lastLogout ? { lastLogout: prevMatch.lastLogout } : {}),
    ...(sub.ipAddress || prevMatch?.ipAddress
      ? { ipAddress: sub.ipAddress || prevMatch?.ipAddress }
      : {}),
    ...(sub.routerBrand || lookupMacVendor(sub.macAddress) || prevMatch?.routerVendor
      ? {
          routerVendor:
            sub.routerBrand || lookupMacVendor(sub.macAddress) || prevMatch?.routerVendor,
        }
      : {}),
    zone: sub.zone || prevMatch?.zone || 'General',
    syncedAt: sub.updatedAt || new Date().toISOString(),
  };
}

export function mergeSubscribersWithSmartIsp(
  subscribers: BillingSubscriber[],
  existingSmartIsp: SmartIspCustomerRecord[]
): SmartIspCustomerRecord[] {
  const byUsername = new Map<string, SmartIspCustomerRecord>();
  for (const c of existingSmartIsp) {
    if (c.username) byUsername.set(c.username.trim().toLowerCase(), c);
  }
  const merged = new Map<string, SmartIspCustomerRecord>();
  for (const c of existingSmartIsp) {
    const key = (c.username || c.id).trim().toLowerCase();
    merged.set(key, c);
  }
  for (const sub of subscribers) {
    const key = (sub.username || sub.id).trim().toLowerCase();
    const prev = byUsername.get(key);
    merged.set(key, convertSubscriberToSmartIsp(sub, prev));
  }
  return Array.from(merged.values());
}

export function computeBillingOverviewStats(params: {
  subscribers: BillingSubscriber[];
  invoices: BillingInvoice[];
  ledger: BillingLedgerEntry[];
}): BillingOverviewStats {
  const { subscribers, invoices, ledger } = params;
  const todayIso = getBstDateIso();
  const monthKey = todayIso.slice(0, 7);

  let activeSubscribers = 0;
  let expiredSubscribers = 0;
  let suspendedSubscribers = 0;
  let leftSubscribers = 0;
  let onlinePppoeCount = 0;
  let monthlyRecurringRevenue = 0;
  let totalReceivableDue = 0;
  let totalAdvanceCredit = 0;

  for (const s of subscribers) {
    if (s.status === 'active') {
      activeSubscribers++;
      monthlyRecurringRevenue += Math.max(0, (s.monthlyFee || 0) - (s.discount || 0));
    } else if (s.status === 'expired') {
      expiredSubscribers++;
    } else if (s.status === 'suspended') {
      suspendedSubscribers++;
    } else if (s.status === 'left') {
      leftSubscribers++;
    }
    if (s.onlineStatus === 'online') onlinePppoeCount++;
    totalReceivableDue += Math.max(0, Number(s.dueAmount || 0));
    totalAdvanceCredit += Math.max(0, Number(s.advanceBalance || 0));
  }

  let collectedToday = 0;
  let collectedThisMonth = 0;
  let unpaidInvoicesCount = 0;
  const cashbookByMethod = {
    cash: 0,
    bkash: 0,
    nagad: 0,
    rocket: 0,
    bank: 0,
  };

  for (const inv of invoices) {
    if (inv.status === 'unpaid' || inv.status === 'partial') {
      unpaidInvoicesCount++;
    }
    if (inv.paidAmount > 0 && inv.paidAt) {
      const paidDate = inv.paidAt.slice(0, 10);
      if (paidDate === todayIso) collectedToday += inv.paidAmount;
      if (paidDate.startsWith(monthKey)) {
        collectedThisMonth += inv.paidAmount;
        const m = inv.paymentMethod || 'cash';
        if (m in cashbookByMethod) {
          cashbookByMethod[m as keyof typeof cashbookByMethod] += inv.paidAmount;
        }
      }
    }
  }

  let expensesThisMonth = 0;
  let otherIncomeThisMonth = 0;
  for (const entry of ledger) {
    if (entry.date.startsWith(monthKey)) {
      if (entry.kind === 'expense') {
        expensesThisMonth += Math.max(0, entry.amount || 0);
        if (entry.method in cashbookByMethod) {
          cashbookByMethod[entry.method] -= Math.max(0, entry.amount || 0);
        }
      } else if (entry.kind === 'income') {
        otherIncomeThisMonth += Math.max(0, entry.amount || 0);
        if (entry.date === todayIso) collectedToday += Math.max(0, entry.amount || 0);
        if (entry.method in cashbookByMethod) {
          cashbookByMethod[entry.method] += Math.max(0, entry.amount || 0);
        }
      }
    }
  }

  return {
    totalSubscribers: subscribers.length,
    activeSubscribers,
    expiredSubscribers,
    suspendedSubscribers,
    leftSubscribers,
    onlinePppoeCount,
    monthlyRecurringRevenue: Math.round(monthlyRecurringRevenue),
    totalReceivableDue: Math.round(totalReceivableDue),
    totalAdvanceCredit: Math.round(totalAdvanceCredit),
    collectedToday: Math.round(collectedToday),
    collectedThisMonth: Math.round(collectedThisMonth),
    expensesThisMonth: Math.round(expensesThisMonth),
    otherIncomeThisMonth: Math.round(otherIncomeThisMonth),
    netProfitThisMonth: Math.round(
      collectedThisMonth + otherIncomeThisMonth - expensesThisMonth
    ),
    unpaidInvoicesCount,
    cashbookByMethod: {
      cash: Math.round(cashbookByMethod.cash),
      bkash: Math.round(cashbookByMethod.bkash),
      nagad: Math.round(cashbookByMethod.nagad),
      rocket: Math.round(cashbookByMethod.rocket),
      bank: Math.round(cashbookByMethod.bank),
    },
  };
}
