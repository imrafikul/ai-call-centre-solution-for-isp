import crypto from 'crypto';
import ExcelJS from 'exceljs';
import type {
  BillingConnectionType,
  BillingCycleMode,
  BillingInvoice,
  BillingLedgerEntry,
  BillingOverviewStats,
  BillingPackage,
  BillingPaymentMethod,
  BillingSettings,
  BillingSubscriber,
  BillingSubscriberStatus,
  IspPackageItem,
  MikrotikActiveSessionSummary,
  MikrotikConfig,
  ResellerWalletConfig,
  ResellerWalletTransaction,
  SmartIspCustomerRecord,
  UserAccount,
} from '../../shared/types.ts';
import { listTeamResellers } from '../auth/authStore.ts';
import { normalizePhoneKey } from '../campaign/campaignTools.ts';
import {
  addMonthsToDateIso,
  computeBillingOverviewStats,
  computeDaysUntilExpiry,
  generateNextCustomerCode,
  generateNextInvoiceNo,
  getBstDateIso,
  getBstMonthKey,
  loadBillingInvoices,
  loadBillingLedger,
  loadBillingPackages,
  loadBillingSettings,
  loadBillingSubscribers,
  loadResellerTransactions,
  loadResellerWallets,
  mergeSubscribersWithSmartIsp,
  saveBillingInvoices,
  saveBillingLedger,
  saveBillingPackages,
  saveBillingSettings,
  saveBillingSubscribers,
  saveResellerTransactions,
  saveResellerWallets,
} from './billingStore.ts';
import {
  changeMikrotikPppoeProfile,
  deleteMikrotikSecret,
  fetchMikrotikActiveSessions,
  fetchMikrotikProfileDetails,
  fetchMikrotikSecrets,
  setMikrotikSecretDisabled,
  upsertMikrotikSecret,
} from './mikrotikClient.ts';

export interface BillingEngineCallbacks {
  getBusinessName: () => string;
  getMikrotikConfig: (routerId?: string, zone?: string) => MikrotikConfig;
  getIspPackages: () => IspPackageItem[];
  getSmartIspCustomers: () => SmartIspCustomerRecord[];
  syncSmartIspRecords: (merged: SmartIspCustomerRecord[]) => void;
  sendNotification: (params: {
    channel: 'whatsapp' | 'sms';
    phoneNumber: string;
    customerName: string;
    username: string;
    text: string;
  }) => Promise<void>;
  log: (level: 'info' | 'warn' | 'error', message: string) => void;
  onChanged: () => void;
}

export class IspBillingEngine {
  private tenantUid: string;
  private cb: BillingEngineCallbacks;
  private settings: BillingSettings;
  private packages: BillingPackage[];
  private subscribers: BillingSubscriber[];
  private invoices: BillingInvoice[];
  private ledger: BillingLedgerEntry[];
  private wallets: ResellerWalletConfig[];
  private resellerTxs: ResellerWalletTransaction[];
  private lastCycleCheckMs = 0;
  private lastAutoMonthGenerated = '';

  constructor(tenantUid: string, cb: BillingEngineCallbacks) {
    this.tenantUid = tenantUid;
    this.cb = cb;
    this.settings = loadBillingSettings(tenantUid, cb.getBusinessName());
    this.packages = loadBillingPackages(tenantUid, cb.getIspPackages());
    this.subscribers = loadBillingSubscribers(tenantUid);
    this.invoices = loadBillingInvoices(tenantUid);
    this.ledger = loadBillingLedger(tenantUid);
    this.wallets = loadResellerWallets(tenantUid);
    this.resellerTxs = loadResellerTransactions(tenantUid);
  }

  private persistAndNotify(syncSmartIsp = true): void {
    if (syncSmartIsp && this.subscribers.length > 0) {
      const merged = mergeSubscribersWithSmartIsp(
        this.subscribers,
        this.cb.getSmartIspCustomers()
      );
      this.cb.syncSmartIspRecords(merged);
    }
    this.cb.onChanged();
  }

  private getScopedSubscribers(zoneFilter?: string): BillingSubscriber[] {
    if (!zoneFilter) return this.subscribers;
    const z = zoneFilter.trim().toLowerCase();
    return this.subscribers.filter((s) =>
      (s.zone || '').toLowerCase().includes(z)
    );
  }

  private getScopedInvoices(zoneFilter?: string): BillingInvoice[] {
    if (!zoneFilter) return this.invoices;
    const z = zoneFilter.trim().toLowerCase();
    return this.invoices.filter((inv) =>
      (inv.zone || '').toLowerCase().includes(z)
    );
  }

  getOverview(zoneFilter?: string): {
    stats: BillingOverviewStats;
    settings: BillingSettings;
    packages: BillingPackage[];
    recentInvoices: BillingInvoice[];
  } {
    const subs = this.getScopedSubscribers(zoneFilter);
    const invs = this.getScopedInvoices(zoneFilter);
    const ledger = zoneFilter ? [] : this.ledger;
    const stats = computeBillingOverviewStats({
      subscribers: subs,
      invoices: invs,
      ledger,
    });
    return {
      stats,
      settings: this.settings,
      packages: this.packages,
      recentInvoices: invs.slice(0, 15),
    };
  }

  getSettings(): BillingSettings {
    return this.settings;
  }

  updateSettings(patch: Partial<BillingSettings>): BillingSettings {
    const next: BillingSettings = {
      ...this.settings,
      ...(typeof patch.companyName === 'string'
        ? { companyName: patch.companyName.trim().slice(0, 120) || this.settings.companyName }
        : {}),
      ...(typeof patch.companyAddress === 'string'
        ? { companyAddress: patch.companyAddress.trim().slice(0, 200) }
        : {}),
      ...(typeof patch.companyPhone === 'string'
        ? { companyPhone: patch.companyPhone.trim().slice(0, 40) }
        : {}),
      ...(typeof patch.invoicePrefix === 'string'
        ? {
            invoicePrefix:
              patch.invoicePrefix
                .trim()
                .replace(/[^A-Za-z0-9-]/g, '')
                .toUpperCase()
                .slice(0, 10) || 'INV',
          }
        : {}),
      ...(patch.defaultBillingCycle === 'monthly_fixed' ||
      patch.defaultBillingCycle === 'rolling_30d'
        ? { defaultBillingCycle: patch.defaultBillingCycle }
        : {}),
      ...(patch.defaultBillingDay !== undefined
        ? {
            defaultBillingDay: Math.min(
              28,
              Math.max(1, Math.round(Number(patch.defaultBillingDay) || 10))
            ),
          }
        : {}),
      ...(patch.defaultGraceDays !== undefined
        ? {
            defaultGraceDays: Math.min(
              30,
              Math.max(0, Math.round(Number(patch.defaultGraceDays) || 0))
            ),
          }
        : {}),
      ...(typeof patch.autoGenerateMonthlyBills === 'boolean'
        ? { autoGenerateMonthlyBills: patch.autoGenerateMonthlyBills }
        : {}),
      ...(typeof patch.autoApplyAdvanceBalance === 'boolean'
        ? { autoApplyAdvanceBalance: patch.autoApplyAdvanceBalance }
        : {}),
      ...(typeof patch.autoSendInvoiceWhatsApp === 'boolean'
        ? { autoSendInvoiceWhatsApp: patch.autoSendInvoiceWhatsApp }
        : {}),
      ...(typeof patch.autoSendInvoiceSms === 'boolean'
        ? { autoSendInvoiceSms: patch.autoSendInvoiceSms }
        : {}),
      ...(typeof patch.autoSuspendExpired === 'boolean'
        ? { autoSuspendExpired: patch.autoSuspendExpired }
        : {}),
      ...(typeof patch.expiredMikrotikProfile === 'string'
        ? { expiredMikrotikProfile: patch.expiredMikrotikProfile.trim().slice(0, 80) }
        : {}),
      ...(typeof patch.autoReconnectOnInvoicePay === 'boolean'
        ? { autoReconnectOnInvoicePay: patch.autoReconnectOnInvoicePay }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    this.settings = saveBillingSettings(this.tenantUid, next);
    this.cb.onChanged();
    return this.settings;
  }

  // ==========================================
  // Packages
  // ==========================================
  listPackages(): BillingPackage[] {
    return this.packages;
  }

  upsertPackage(input: {
    id?: string;
    name: string;
    speedMbps: string;
    monthlyPrice: number;
    resellerPrice?: number;
    setupFee?: number;
    mikrotikProfile?: string;
    graceDays?: number;
    vatPercent?: number;
    features?: string;
    active?: boolean;
  }): BillingPackage[] {
    const cleanName = String(input.name || '').trim().slice(0, 80);
    if (!cleanName) throw new Error('Package name is required.');
    const monthlyPrice = Math.max(0, Number(input.monthlyPrice) || 0);
    const resellerPrice =
      input.resellerPrice !== undefined && Number.isFinite(Number(input.resellerPrice))
        ? Math.max(0, Number(input.resellerPrice))
        : Math.round(monthlyPrice * 0.8);
    const now = new Date().toISOString();
    const existing = input.id
      ? this.packages.find((p) => p.id === input.id)
      : undefined;

    const record: BillingPackage = {
      id: existing?.id || crypto.randomBytes(4).toString('hex'),
      name: cleanName,
      speedMbps: String(input.speedMbps || '10 Mbps').trim().slice(0, 40),
      monthlyPrice,
      resellerPrice,
      setupFee: Math.max(0, Number(input.setupFee || 0)),
      mikrotikProfile:
        String(input.mikrotikProfile || cleanName).trim().slice(0, 80) || cleanName,
      graceDays: Math.min(
        30,
        Math.max(0, Math.round(Number(input.graceDays ?? this.settings.defaultGraceDays)))
      ),
      vatPercent: Math.min(
        50,
        Math.max(0, Number(input.vatPercent || 0))
      ),
      features: String(input.features || '').trim().slice(0, 200),
      active: input.active !== false,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };

    const next = existing
      ? this.packages.map((p) => (p.id === existing.id ? record : p))
      : [...this.packages, record];
    this.packages = saveBillingPackages(this.tenantUid, next);
    this.cb.onChanged();
    return this.packages;
  }

  deletePackage(id: string): BillingPackage[] {
    this.packages = saveBillingPackages(
      this.tenantUid,
      this.packages.filter((p) => p.id !== id)
    );
    this.cb.onChanged();
    return this.packages;
  }

  // ==========================================
  // Subscribers
  // ==========================================
  listSubscribers(params?: {
    q?: string;
    status?: string;
    zone?: string;
    packageId?: string;
    resellerZone?: string;
  }): BillingSubscriber[] {
    let list = this.getScopedSubscribers(params?.resellerZone);
    if (params?.status && params.status !== 'all') {
      if (params.status === 'due') {
        list = list.filter((s) => s.dueAmount > 0);
      } else {
        list = list.filter((s) => s.status === params.status);
      }
    }
    if (params?.zone && params.zone !== 'all') {
      const z = params.zone.trim().toLowerCase();
      list = list.filter((s) => (s.zone || '').toLowerCase() === z);
    }
    if (params?.packageId && params.packageId !== 'all') {
      list = list.filter(
        (s) => s.packageId === params.packageId || s.packageName === params.packageId
      );
    }
    if (params?.q && params.q.trim()) {
      const q = params.q.trim().toLowerCase();
      const qDigits = normalizePhoneKey(q);
      list = list.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.username.toLowerCase().includes(q) ||
          s.customerCode.toLowerCase().includes(q) ||
          s.phoneNumber.toLowerCase().includes(q) ||
          (qDigits.length >= 6 &&
            normalizePhoneKey(s.phoneNumber).includes(qDigits)) ||
          (s.zone || '').toLowerCase().includes(q) ||
          (s.ipAddress || '').toLowerCase().includes(q) ||
          (s.onuSerial || '').toLowerCase().includes(q)
      );
    }
    return list;
  }

  getSubscriberById(id: string): BillingSubscriber | undefined {
    return this.subscribers.find((s) => s.id === id);
  }

  findSubscriberByHint(hint: string): BillingSubscriber | undefined {
    const clean = String(hint || '').trim().toLowerCase();
    if (!clean) return undefined;
    const digits = normalizePhoneKey(clean);
    return this.subscribers.find(
      (s) =>
        s.id === clean ||
        s.username.trim().toLowerCase() === clean ||
        s.customerCode.trim().toLowerCase() === clean ||
        (digits.length >= 8 && normalizePhoneKey(s.phoneNumber) === digits)
    );
  }

  async upsertSubscriber(
    input: Partial<BillingSubscriber> & {
      syncMikrotik?: boolean;
      recordSetupIncome?: boolean;
    },
    actorName = 'Admin'
  ): Promise<{ subscriber: BillingSubscriber; mikrotikMessage?: string }> {
    const existing = input.id
      ? this.subscribers.find((s) => s.id === input.id)
      : undefined;

    const cleanName = String(input.name ?? existing?.name ?? '').trim().slice(0, 120);
    const cleanUser = String(input.username ?? existing?.username ?? '')
      .trim()
      .replace(/\s+/g, '_')
      .slice(0, 80);
    const cleanPhone = String(input.phoneNumber ?? existing?.phoneNumber ?? '')
      .trim()
      .slice(0, 32);

    if (!cleanName || !cleanUser || !cleanPhone) {
      throw new Error('Name, PPPoE username, and phone number are required.');
    }

    const dup = this.subscribers.find(
      (s) =>
        s.id !== existing?.id &&
        s.username.trim().toLowerCase() === cleanUser.toLowerCase()
    );
    if (dup) {
      throw new Error(`PPPoE username "${cleanUser}" already exists.`);
    }

    const pkg =
      (input.packageId
        ? this.packages.find((p) => p.id === input.packageId)
        : undefined) ||
      (input.packageName
        ? this.packages.find(
            (p) => p.name.toLowerCase() === String(input.packageName).trim().toLowerCase()
          )
        : undefined) ||
      (existing?.packageId
        ? this.packages.find((p) => p.id === existing.packageId)
        : undefined);

    const nowIso = new Date().toISOString();
    const todayIso = getBstDateIso();
    const billingCycle: BillingCycleMode =
      input.billingCycle === 'rolling_30d' || input.billingCycle === 'monthly_fixed'
        ? input.billingCycle
        : existing?.billingCycle || this.settings.defaultBillingCycle;
    const billingDay = Math.min(
      28,
      Math.max(
        1,
        Math.round(
          Number(input.billingDay ?? existing?.billingDay ?? this.settings.defaultBillingDay)
        )
      )
    );
    const expiryDate =
      String(input.expiryDate ?? existing?.expiryDate ?? '').trim().slice(0, 10) ||
      addMonthsToDateIso(todayIso, 1, billingCycle === 'monthly_fixed' ? billingDay : undefined);

    const status: BillingSubscriberStatus =
      input.status === 'active' ||
      input.status === 'expired' ||
      input.status === 'suspended' ||
      input.status === 'left'
        ? input.status
        : existing?.status || 'active';

    const monthlyFee = Math.max(
      0,
      Number(input.monthlyFee ?? pkg?.monthlyPrice ?? existing?.monthlyFee ?? 500)
    );
    const setupFee = Math.max(
      0,
      Number(input.setupFee ?? existing?.setupFee ?? pkg?.setupFee ?? 0)
    );

    const record: BillingSubscriber = {
      id: existing?.id || crypto.randomBytes(5).toString('hex'),
      customerCode:
        existing?.customerCode || generateNextCustomerCode(this.subscribers),
      name: cleanName,
      username: cleanUser,
      pppoePassword:
        String(input.pppoePassword ?? existing?.pppoePassword ?? cleanUser).trim().slice(0, 80),
      connectionType:
        (input.connectionType as BillingConnectionType) ||
        existing?.connectionType ||
        'pppoe',
      packageId: pkg?.id || input.packageId || existing?.packageId,
      packageName: pkg?.name || String(input.packageName || existing?.packageName || 'Standard'),
      monthlyFee,
      discount: Math.max(0, Number(input.discount ?? existing?.discount ?? 0)),
      setupFee,
      phoneNumber: cleanPhone,
      altPhone: String(input.altPhone ?? existing?.altPhone ?? '').trim().slice(0, 32),
      nid: String(input.nid ?? existing?.nid ?? '').trim().slice(0, 40),
      address: String(input.address ?? existing?.address ?? '').trim().slice(0, 240),
      zone: String(input.zone ?? existing?.zone ?? 'General').trim().slice(0, 80) || 'General',
      popName: String(input.popName ?? existing?.popName ?? '').trim().slice(0, 80),
      ipAddress: String(input.ipAddress ?? existing?.ipAddress ?? '').trim().slice(0, 64),
      macAddress: String(input.macAddress ?? existing?.macAddress ?? '').trim().slice(0, 64),
      onuSerial: String(input.onuSerial ?? existing?.onuSerial ?? '').trim().slice(0, 64),
      oltPort: String(input.oltPort ?? existing?.oltPort ?? '').trim().slice(0, 64),
      billingCycle,
      billingDay,
      expiryDate,
      status,
      dueAmount: Math.max(0, Number(input.dueAmount ?? existing?.dueAmount ?? 0)),
      advanceBalance: Math.max(
        0,
        Number(input.advanceBalance ?? existing?.advanceBalance ?? 0)
      ),
      assignedResellerUid:
        input.assignedResellerUid !== undefined
          ? input.assignedResellerUid
          : existing?.assignedResellerUid,
      assignedResellerName:
        input.assignedResellerName !== undefined
          ? input.assignedResellerName
          : existing?.assignedResellerName,
      routerId:
        input.routerId !== undefined
          ? String(input.routerId || '').trim().slice(0, 64) || undefined
          : existing?.routerId,
      mikrotikProfile:
        String(
          input.mikrotikProfile ||
            pkg?.mikrotikProfile ||
            existing?.mikrotikProfile ||
            pkg?.name ||
            'default'
        ).trim(),
      onlineStatus: existing?.onlineStatus || 'unknown',
      uptime: existing?.uptime,
      lastPaidAt: existing?.lastPaidAt,
      notes: String(input.notes ?? existing?.notes ?? '').trim().slice(0, 500),
      createdAt: existing?.createdAt || nowIso,
      updatedAt: nowIso,
    };

    const next = existing
      ? this.subscribers.map((s) => (s.id === existing.id ? record : s))
      : [record, ...this.subscribers];
    this.subscribers = saveBillingSubscribers(this.tenantUid, next);

    if (!existing && input.recordSetupIncome && record.setupFee > 0) {
      this.addLedgerEntry({
        kind: 'income',
        category: 'connection_fee',
        title: `New Connection Setup Fee - ${record.name} (${record.username})`,
        amount: record.setupFee,
        method: 'cash',
        date: todayIso,
        subscriberId: record.id,
        recordedBy: actorName,
      });
    }

    let mikrotikMessage: string | undefined;
    const mk = this.cb.getMikrotikConfig(record.routerId, record.zone);
    if (input.syncMikrotik && mk.enabled && record.connectionType === 'pppoe') {
      try {
        const res = await upsertMikrotikSecret(mk, {
          username: record.username,
          ...(existing && existing.username !== record.username
            ? { previousUsername: existing.username }
            : {}),
          password: record.pppoePassword || record.username,
          profile:
            record.status === 'suspended' && this.settings.expiredMikrotikProfile
              ? this.settings.expiredMikrotikProfile
              : record.mikrotikProfile,
          service: 'pppoe',
          disabled: record.status === 'suspended' || record.status === 'left',
          comment: `${record.customerCode} | ${record.name} | ${record.phoneNumber} | ${record.zone}`,
          callerId: existing ? record.macAddress || '' : record.macAddress || undefined,
          remoteAddress: existing ? record.ipAddress || '' : record.ipAddress || undefined,
        });
        mikrotikMessage = res.message;
      } catch (err) {
        mikrotikMessage = `Saved locally, but MikroTik sync failed: ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    }

    this.persistAndNotify(true);
    return { subscriber: record, ...(mikrotikMessage ? { mikrotikMessage } : {}) };
  }

  async deleteSubscriber(
    id: string,
    removeFromMikrotik = false
  ): Promise<{ deleted: boolean; mikrotikMessage?: string }> {
    const target = this.subscribers.find((s) => s.id === id);
    if (!target) throw new Error('Subscriber not found.');

    this.subscribers = saveBillingSubscribers(
      this.tenantUid,
      this.subscribers.filter((s) => s.id !== id)
    );

    let mikrotikMessage: string | undefined;
    const mk = this.cb.getMikrotikConfig(target.routerId, target.zone);
    if (removeFromMikrotik && mk.enabled && target.username) {
      try {
        const res = await deleteMikrotikSecret(mk, target.username);
        mikrotikMessage = res.message;
      } catch (err) {
        mikrotikMessage = err instanceof Error ? err.message : String(err);
      }
    }

    this.persistAndNotify(true);
    return { deleted: true, ...(mikrotikMessage ? { mikrotikMessage } : {}) };
  }

  async toggleSubscriberStatus(
    id: string,
    targetStatus: BillingSubscriberStatus,
    syncMikrotik = true
  ): Promise<{ subscriber: BillingSubscriber; mikrotikMessage?: string }> {
    const sub = this.subscribers.find((s) => s.id === id);
    if (!sub) throw new Error('Subscriber not found.');

    const updated: BillingSubscriber = {
      ...sub,
      status: targetStatus,
      updatedAt: new Date().toISOString(),
    };
    this.subscribers = saveBillingSubscribers(
      this.tenantUid,
      this.subscribers.map((s) => (s.id === id ? updated : s))
    );

    let mikrotikMessage: string | undefined;
    const mk = this.cb.getMikrotikConfig(sub.routerId, sub.zone);
    if (syncMikrotik && mk.enabled && sub.connectionType === 'pppoe') {
      try {
        if (targetStatus === 'active') {
          if (sub.mikrotikProfile) {
            await changeMikrotikPppoeProfile(mk, sub.username, sub.mikrotikProfile).catch(
              () => null
            );
          }
          const res = await setMikrotikSecretDisabled(mk, sub.username, false);
          mikrotikMessage = res.message;
        } else if (targetStatus === 'suspended' || targetStatus === 'left') {
          if (targetStatus === 'suspended' && this.settings.expiredMikrotikProfile) {
            const res = await changeMikrotikPppoeProfile(
              mk,
              sub.username,
              this.settings.expiredMikrotikProfile
            );
            mikrotikMessage = res.message;
          } else {
            const res = await setMikrotikSecretDisabled(mk, sub.username, true);
            mikrotikMessage = res.message;
          }
        }
      } catch (err) {
        mikrotikMessage = `Status updated in billing, MikroTik sync note: ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    }

    this.persistAndNotify(true);
    return { subscriber: updated, ...(mikrotikMessage ? { mikrotikMessage } : {}) };
  }

  async syncSubscriberToMikrotik(id: string): Promise<string> {
    const sub = this.subscribers.find((s) => s.id === id);
    if (!sub) throw new Error('Subscriber not found.');
    const mk = this.cb.getMikrotikConfig(sub.routerId, sub.zone);
    if (!mk.enabled) {
      throw new Error('Enable MikroTik RouterOS integration in Configuration first.');
    }
    const res = await upsertMikrotikSecret(mk, {
      username: sub.username,
      password: sub.pppoePassword || sub.username,
      profile:
        sub.status === 'suspended' && this.settings.expiredMikrotikProfile
          ? this.settings.expiredMikrotikProfile
          : sub.mikrotikProfile,
      service: 'pppoe',
      disabled: sub.status === 'suspended' || sub.status === 'left',
      comment: `${sub.customerCode} | ${sub.name} | ${sub.phoneNumber} | ${sub.zone}`,
      callerId: sub.macAddress || undefined,
      remoteAddress: sub.ipAddress || undefined,
    });
    return res.message;
  }

  async refreshMikrotikSessions(routerId?: string): Promise<{
    onlineCount: number;
    sessions: MikrotikActiveSessionSummary[];
  }> {
    const mk = this.cb.getMikrotikConfig(routerId);
    if (!mk.enabled) {
      throw new Error('MikroTik RouterOS integration is not enabled.');
    }
    const sessions = await fetchMikrotikActiveSessions(mk);
    const byName = new Map<string, MikrotikActiveSessionSummary>();
    for (const s of sessions) {
      byName.set(s.name.trim().toLowerCase(), s);
    }

    let changed = false;
    const updatedSubs = this.subscribers.map((sub) => {
      const match = byName.get(sub.username.trim().toLowerCase());
      const nextOnline: 'online' | 'offline' = match ? 'online' : 'offline';
      const nextIp = match?.address || sub.ipAddress;
      const nextUptime = match?.uptime || undefined;
      if (
        sub.onlineStatus !== nextOnline ||
        sub.uptime !== nextUptime ||
        (match?.address && sub.ipAddress !== match.address)
      ) {
        changed = true;
      }
      return {
        ...sub,
        onlineStatus: nextOnline,
        ...(nextIp ? { ipAddress: nextIp } : {}),
        uptime: nextUptime,
      };
    });

    if (changed) {
      this.subscribers = saveBillingSubscribers(this.tenantUid, updatedSubs);
      this.persistAndNotify(true);
    }

    return { onlineCount: sessions.length, sessions };
  }

  async importFromMikrotik(
    optionsOrDefaultPackageId?:
      | string
      | {
          defaultPackageId?: string;
          updateExisting?: boolean;
          importProfilesAsPackages?: boolean;
          routerId?: string;
        }
  ): Promise<{
    imported: number;
    updated: number;
    skipped: number;
    packagesCreated: number;
    totalMikrotikSecrets: number;
  }> {
    const opts =
      typeof optionsOrDefaultPackageId === 'string'
        ? { defaultPackageId: optionsOrDefaultPackageId }
        : optionsOrDefaultPackageId || {};
    const mk = this.cb.getMikrotikConfig(opts.routerId);
    if (!mk.enabled) {
      throw new Error('Enable MikroTik RouterOS integration in Configuration first.');
    }
    const [secrets, activeSessions, mkProfiles] = await Promise.all([
      fetchMikrotikSecrets(mk),
      fetchMikrotikActiveSessions(mk).catch(() => []),
      opts.importProfilesAsPackages !== false
        ? fetchMikrotikProfileDetails(mk).catch(() => [])
        : Promise.resolve([]),
    ]);

    let packagesCreated = 0;
    if (opts.importProfilesAsPackages !== false && mkProfiles.length > 0) {
      const nextPackages = [...this.packages];
      const nowIsoPkg = new Date().toISOString();
      for (const prof of mkProfiles) {
        const pName = prof.name.trim();
        if (
          !pName ||
          pName === 'default' ||
          pName === 'default-encryption' ||
          (this.settings.expiredMikrotikProfile &&
            pName.toLowerCase() ===
              this.settings.expiredMikrotikProfile.trim().toLowerCase())
        ) {
          continue;
        }
        const existsPkg = nextPackages.some(
          (p) =>
            p.mikrotikProfile.trim().toLowerCase() === pName.toLowerCase() ||
            p.name.trim().toLowerCase() === pName.toLowerCase()
        );
        if (!existsPkg) {
          const mbpsMatch =
            pName.match(/(\d+)\s*m/i) ||
            (prof.rateLimit || '').match(/(\d+)\s*m/i);
          const speedVal = mbpsMatch ? `${mbpsMatch[1]} Mbps` : '10 Mbps';
          const estPrice = mbpsMatch
            ? Math.max(400, Math.min(5000, Number(mbpsMatch[1]) * 50))
            : 500;
          nextPackages.push({
            id: crypto.randomBytes(4).toString('hex'),
            name: pName,
            speedMbps: speedVal,
            monthlyPrice: estPrice,
            resellerPrice: Math.round(estPrice * 0.8),
            setupFee: 0,
            mikrotikProfile: pName,
            graceDays: this.settings.defaultGraceDays ?? 3,
            vatPercent: 0,
            features: prof.rateLimit ? `Rate: ${prof.rateLimit}` : 'Auto-imported from MikroTik',
            active: true,
            createdAt: nowIsoPkg,
            updatedAt: nowIsoPkg,
          });
          packagesCreated++;
        }
      }
      if (packagesCreated > 0) {
        this.packages = saveBillingPackages(this.tenantUid, nextPackages);
      }
    }

    const activeByName = new Map<string, MikrotikActiveSessionSummary>();
    for (const a of activeSessions) activeByName.set(a.name.trim().toLowerCase(), a);

    const existingByUser = new Map<string, number>();
    this.subscribers.forEach((s, idx) => {
      existingByUser.set(s.username.trim().toLowerCase(), idx);
    });

    const fallbackPkg =
      (opts.defaultPackageId
        ? this.packages.find((p) => p.id === opts.defaultPackageId)
        : undefined) || this.packages[0];

    const todayIso = getBstDateIso();
    const defaultExpiry = addMonthsToDateIso(
      todayIso,
      1,
      this.settings.defaultBillingDay
    );
    const nowIso = new Date().toISOString();
    let imported = 0;
    let updated = 0;
    let skipped = 0;
    const currentList = [...this.subscribers];

    for (const sec of secrets) {
      const userLower = sec.name.trim().toLowerCase();
      if (!userLower) {
        skipped++;
        continue;
      }

      const active = activeByName.get(userLower);
      const pkgMatch =
        this.packages.find(
          (p) =>
            p.mikrotikProfile.trim().toLowerCase() === sec.profile.toLowerCase() ||
            p.name.trim().toLowerCase() === sec.profile.toLowerCase()
        ) || fallbackPkg;

      const existingIdx = existingByUser.get(userLower);
      if (existingIdx !== undefined) {
        if (opts.updateExisting) {
          const prevSub = currentList[existingIdx];
          const nextOnline: 'online' | 'offline' = active ? 'online' : 'offline';
          const nextIp = active?.address || sec.remoteAddress || prevSub.ipAddress || '';
          const nextMac = active?.callerId || sec.callerId || prevSub.macAddress || '';
          const isExpiredProfile =
            Boolean(this.settings.expiredMikrotikProfile) &&
            sec.profile.trim().toLowerCase() ===
              this.settings.expiredMikrotikProfile.trim().toLowerCase();
          const nextStatus: BillingSubscriberStatus = sec.disabled || isExpiredProfile
            ? 'suspended'
            : prevSub.status === 'suspended'
              ? 'active'
              : prevSub.status;
          const nextProfile = isExpiredProfile
            ? prevSub.mikrotikProfile
            : sec.profile || prevSub.mikrotikProfile;

          const hasChanges =
            prevSub.onlineStatus !== nextOnline ||
            prevSub.uptime !== active?.uptime ||
            (nextIp && prevSub.ipAddress !== nextIp) ||
            (nextMac && prevSub.macAddress !== nextMac) ||
            (sec.password && prevSub.pppoePassword !== sec.password) ||
            (nextProfile && prevSub.mikrotikProfile !== nextProfile) ||
            prevSub.status !== nextStatus;

          if (hasChanges) {
            currentList[existingIdx] = {
              ...prevSub,
              ...(sec.password ? { pppoePassword: sec.password } : {}),
              ...(nextProfile ? { mikrotikProfile: nextProfile } : {}),
              ...(pkgMatch && !isExpiredProfile && pkgMatch.id !== prevSub.packageId
                ? {
                    packageId: pkgMatch.id,
                    packageName: pkgMatch.name,
                    monthlyFee: pkgMatch.monthlyPrice,
                  }
                : {}),
              ipAddress: nextIp,
              macAddress: nextMac,
              status: nextStatus,
              onlineStatus: nextOnline,
              uptime: active?.uptime,
              updatedAt: nowIso,
            };
            updated++;
          } else {
            skipped++;
          }
        } else {
          skipped++;
        }
        continue;
      }
      existingByUser.set(userLower, 0);

      const phoneMatch = (sec.comment || '').match(/(?:\+?88)?(01[3-9]\d{8})/);
      const phone = phoneMatch ? phoneMatch[1] : '01700000000';

      const sub: BillingSubscriber = {
        id: crypto.randomBytes(5).toString('hex'),
        customerCode: generateNextCustomerCode(currentList),
        name:
          sec.comment && !/^01\d+$/.test(sec.comment)
            ? sec.comment.split('|')[1]?.trim() || sec.comment.slice(0, 60)
            : sec.name,
        username: sec.name,
        pppoePassword: sec.password || sec.name,
        connectionType: 'pppoe',
        packageId: pkgMatch?.id,
        packageName: pkgMatch?.name || sec.profile || 'Standard',
        monthlyFee: pkgMatch?.monthlyPrice || 500,
        discount: 0,
        setupFee: 0,
        phoneNumber: phone,
        zone: 'General',
        ipAddress: active?.address || sec.remoteAddress || '',
        macAddress: active?.callerId || sec.callerId || '',
        billingCycle: this.settings.defaultBillingCycle,
        billingDay: this.settings.defaultBillingDay,
        expiryDate: defaultExpiry,
        status: sec.disabled ? 'suspended' : 'active',
        dueAmount: 0,
        advanceBalance: 0,
        ...(opts.routerId && opts.routerId !== 'primary'
          ? { routerId: opts.routerId }
          : {}),
        mikrotikProfile: sec.profile || pkgMatch?.mikrotikProfile || 'default',
        onlineStatus: active ? 'online' : 'offline',
        uptime: active?.uptime,
        notes: sec.comment
          ? `Imported from MikroTik: ${sec.comment}`
          : 'Imported from MikroTik',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      currentList.unshift(sub);
      imported++;
    }

    if (imported > 0 || updated > 0 || packagesCreated > 0) {
      this.subscribers = saveBillingSubscribers(this.tenantUid, currentList);
      this.persistAndNotify(true);
    }

    return {
      imported,
      updated,
      skipped,
      packagesCreated,
      totalMikrotikSecrets: secrets.length,
    };
  }

  syncDirectMikrotikSecretEdit(params: {
    previousUsername?: string;
    username: string;
    password?: string;
    profile?: string;
    disabled?: boolean;
    callerId?: string;
    remoteAddress?: string;
  }): BillingSubscriber | null {
    const targetKey = (params.previousUsername || params.username).trim().toLowerCase();
    const idx = this.subscribers.findIndex(
      (s) => s.username.trim().toLowerCase() === targetKey
    );
    if (idx === -1) return null;
    const prev = this.subscribers[idx];
    const pkgMatch = params.profile
      ? this.packages.find(
          (p) =>
            p.mikrotikProfile.trim().toLowerCase() === params.profile!.trim().toLowerCase() ||
            p.name.trim().toLowerCase() === params.profile!.trim().toLowerCase()
        )
      : undefined;
    const updatedSub: BillingSubscriber = {
      ...prev,
      username: params.username.trim(),
      ...(params.password !== undefined && params.password.trim()
        ? { pppoePassword: params.password.trim() }
        : {}),
      ...(params.profile ? { mikrotikProfile: params.profile.trim() } : {}),
      ...(pkgMatch
        ? {
            packageId: pkgMatch.id,
            packageName: pkgMatch.name,
            monthlyFee: pkgMatch.monthlyPrice,
          }
        : {}),
      ...(typeof params.disabled === 'boolean'
        ? { status: params.disabled ? 'suspended' : 'active' }
        : {}),
      ...(params.callerId !== undefined ? { macAddress: params.callerId.trim() } : {}),
      ...(params.remoteAddress !== undefined
        ? { ipAddress: params.remoteAddress.trim() }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    const next = this.subscribers.map((s, i) => (i === idx ? updatedSub : s));
    this.subscribers = saveBillingSubscribers(this.tenantUid, next);
    this.persistAndNotify(true);
    return updatedSub;
  }

  importFromSmartIspDirectory(): { imported: number; skipped: number } {
    const source = this.cb.getSmartIspCustomers();
    if (!source || source.length === 0) {
      throw new Error('No SmartISP/synced customers found to import.');
    }

    const existingUsers = new Set(
      this.subscribers.map((s) => s.username.trim().toLowerCase())
    );
    const todayIso = getBstDateIso();
    const nowIso = new Date().toISOString();
    const list = [...this.subscribers];
    let imported = 0;
    let skipped = 0;

    for (const c of source) {
      const uname = (c.username || c.phoneNumber || c.id).trim();
      if (!uname || uname === '-' || existingUsers.has(uname.toLowerCase())) {
        skipped++;
        continue;
      }
      existingUsers.add(uname.toLowerCase());

      const billMatch = String(c.billAmount || '').match(/\d+(?:\.\d+)?/);
      const dueMatch = String(c.dueAmount || '').match(/\d+(?:\.\d+)?/);
      const pkg = this.packages.find(
        (p) =>
          c.packageName &&
          p.name.trim().toLowerCase() === c.packageName.trim().toLowerCase()
      );
      const monthlyFee = billMatch
        ? Number(billMatch[0])
        : pkg?.monthlyPrice || 500;
      const dueAmount = dueMatch ? Number(dueMatch[0]) : 0;

      const parsedExp = /^\d{4}-\d{2}-\d{2}/.test(c.expiredDate || '')
        ? c.expiredDate.slice(0, 10)
        : addMonthsToDateIso(todayIso, 1, this.settings.defaultBillingDay);

      const status: BillingSubscriberStatus =
        c.status === 'disabled'
          ? 'suspended'
          : c.status === 'expired'
            ? 'expired'
            : 'active';

      list.unshift({
        id: c.id || crypto.randomBytes(5).toString('hex'),
        customerCode: generateNextCustomerCode(list),
        name: c.name || uname,
        username: uname,
        pppoePassword: uname,
        connectionType: 'pppoe',
        packageId: pkg?.id,
        packageName: pkg?.name || c.packageName || 'Standard',
        monthlyFee,
        discount: 0,
        setupFee: 0,
        phoneNumber: c.phoneNumber || '01700000000',
        zone: c.zone || 'General',
        ipAddress: c.ipAddress || '',
        billingCycle: this.settings.defaultBillingCycle,
        billingDay: this.settings.defaultBillingDay,
        expiryDate: parsedExp,
        status,
        dueAmount,
        advanceBalance: 0,
        mikrotikProfile: pkg?.mikrotikProfile || c.packageName || 'default',
        onlineStatus: c.onlineStatus || 'unknown',
        uptime: c.uptime,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
      imported++;
    }

    if (imported > 0) {
      this.subscribers = saveBillingSubscribers(this.tenantUid, list);
      this.persistAndNotify(true);
    }

    return { imported, skipped };
  }

  private parseCsvRows(csvText: string): string[][] {
    const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentVal = '';
    let inQuotes = false;

    for (let i = 0; i < cleanText.length; i++) {
      const ch = cleanText[i];
      const next = cleanText[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          currentVal += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          currentVal += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentVal.trim());
        currentVal = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentVal.trim());
        if (currentRow.some((c) => c !== '')) rows.push(currentRow);
        currentRow = [];
        currentVal = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        currentRow.push(currentVal.trim());
        if (currentRow.some((c) => c !== '')) rows.push(currentRow);
        currentRow = [];
        currentVal = '';
      } else {
        currentVal += ch;
      }
    }
    if (currentVal.length > 0 || currentRow.length > 0) {
      currentRow.push(currentVal.trim());
      if (currentRow.some((c) => c !== '')) rows.push(currentRow);
    }
    return rows;
  }

  private normalizeImportedExpiryDate(
    rawExpiry: string,
    rawRemDays: string,
    todayIso: string
  ): string {
    const expClean = String(rawExpiry || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(expClean)) {
      return expClean.slice(0, 10);
    }
    const dmy = expClean.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
    if (dmy) {
      const day = dmy[1].padStart(2, '0');
      const mon = dmy[2].padStart(2, '0');
      const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      return `${yr}-${mon}-${day}`;
    }
    const remMatch = String(rawRemDays || '').trim().match(/^-?\d+/);
    if (remMatch) {
      const days = Math.max(-365, Math.min(3650, Number(remMatch[0])));
      const baseMs = Date.parse(`${todayIso}T00:00:00Z`);
      if (Number.isFinite(baseMs)) {
        return new Date(baseMs + days * 86_400_000).toISOString().slice(0, 10);
      }
    }
    return addMonthsToDateIso(todayIso, 1, this.settings.defaultBillingDay);
  }

  async importSubscribersFromCsv(params: {
    csvText: string;
    defaultPackageId?: string;
    updateExisting?: boolean;
    importMissingPackages?: boolean;
    syncMikrotik?: boolean;
    zoneOverride?: string;
    routerId?: string;
  }): Promise<{
    totalRows: number;
    imported: number;
    updated: number;
    skipped: number;
    packagesCreated: number;
    mikrotikSynced: number;
    errors: string[];
  }> {
    const rawCsv = String(params.csvText || '');
    if (!rawCsv.trim()) {
      throw new Error('CSV content is empty.');
    }
    if (rawCsv.length > 2 * 1024 * 1024) {
      throw new Error('CSV file is too large (max 2 MB per import).');
    }

    const matrix = this.parseCsvRows(rawCsv);
    if (matrix.length < 2) {
      throw new Error('CSV must include a header row and at least one subscriber row.');
    }

    const headers = matrix[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const dataRows = matrix.slice(1, 2001);

    const findCol = (aliases: string[]): number => {
      for (const alias of aliases) {
        const idx = headers.indexOf(alias);
        if (idx !== -1) return idx;
      }
      for (const alias of aliases) {
        const idx = headers.findIndex((h) => h.includes(alias));
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const colUser = findCol(['cid', 'username', 'pppoe', 'pppoeusername', 'userid', 'clientid']);
    const colName = findCol(['name', 'customername', 'subscribername', 'clientname', 'fullname']);
    const colPhone = findCol(['mobile', 'phone', 'phonenumber', 'contact', 'cell']);
    const colPkg = findCol(['package', 'packagename', 'plan', 'profile', 'speed']);
    const colFee = findCol(['monthlyfee', 'fee', 'price', 'bill', 'amount', 'monthlyprice']);
    const colExpiry = findCol(['expirydate', 'expiry', 'expiredate', 'expired', 'validuntil']);
    const colRemDays = findCol(['rdays', 'remainingdays', 'remdays', 'days']);
    const colZone = findCol(['zone', 'area', 'sector', 'pop']);
    const colAddr = findCol(['address', 'location', 'road', 'house']);
    const colIp = findCol(['ip', 'ipaddress', 'remoteaddress']);
    const colMac = findCol(['macaddress', 'mac', 'callerid']);
    const colOnu = findCol(['onuserial', 'onu', 'onumac']);
    const colOlt = findCol(['oltport', 'olt', 'pon']);
    const colStatus = findCol(['status', 'state']);
    const colDue = findCol(['due', 'dueamount', 'balance']);
    const colPass = findCol(['password', 'pppoepassword', 'pass']);
    const colNid = findCol(['nid', 'nationalid']);

    if (colName === -1 && colUser === -1) {
      throw new Error(
        'Could not detect Name or Username/C.ID column in CSV header.'
      );
    }

    const todayIso = getBstDateIso();
    const nowIso = new Date().toISOString();
    const list = [...this.subscribers];
    const nextPackages = [...this.packages];
    const fallbackPkg =
      (params.defaultPackageId
        ? nextPackages.find((p) => p.id === params.defaultPackageId)
        : undefined) || nextPackages[0];

    const indexByUser = new Map<string, number>();
    list.forEach((s, i) => {
      if (s.username) indexByUser.set(s.username.trim().toLowerCase(), i);
    });

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    let packagesCreated = 0;
    const errors: string[] = [];
    const importedForMk: BillingSubscriber[] = [];

    for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
      const row = dataRows[rIdx];
      const getVal = (colIdx: number) =>
        colIdx >= 0 && colIdx < row.length ? String(row[colIdx] || '').trim() : '';

      const rawName = getVal(colName);
      const rawUser = getVal(colUser);
      const rawPhone = getVal(colPhone);
      const cleanPhone = rawPhone.replace(/[^\d+]/g, '').slice(0, 24) || '01700000000';
      const fallbackUser =
        rawUser ||
        (cleanPhone !== '01700000000'
          ? `user_${cleanPhone.slice(-8)}`
          : rawName.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
      const username = fallbackUser.replace(/\s+/g, '_').slice(0, 80);
      const name = (rawName || username).slice(0, 120);

      if (!username || username === '-') {
        skipped++;
        continue;
      }

      const rawPkg = getVal(colPkg);
      const rawFee = getVal(colFee);
      const parsedFeeNum = Number(rawFee.replace(/[^\d.]/g, ''));
      const pkgNumFromName = rawPkg.match(/(\d{3,4})\b/);
      const derivedFee =
        Number.isFinite(parsedFeeNum) && parsedFeeNum > 0
          ? Math.round(parsedFeeNum)
          : pkgNumFromName
            ? Math.round(Number(pkgNumFromName[1]))
            : undefined;

      let matchedPkg = rawPkg
        ? nextPackages.find(
            (p) =>
              p.name.trim().toLowerCase() === rawPkg.toLowerCase() ||
              p.mikrotikProfile.trim().toLowerCase() === rawPkg.toLowerCase()
          )
        : undefined;

      if (
        !matchedPkg &&
        rawPkg &&
        params.importMissingPackages !== false
      ) {
        const feeToUse = derivedFee || 500;
        const speedMatch = rawPkg.match(/(\d+)\s*m/i);
        const createdPkg: BillingPackage = {
          id: crypto.randomBytes(4).toString('hex'),
          name: rawPkg.slice(0, 80),
          speedMbps: speedMatch ? `${speedMatch[1]} Mbps` : '10 Mbps',
          monthlyPrice: feeToUse,
          resellerPrice: Math.round(feeToUse * 0.8),
          setupFee: 0,
          mikrotikProfile: rawPkg.slice(0, 80),
          graceDays: this.settings.defaultGraceDays ?? 3,
          vatPercent: 0,
          features: 'Imported from CSV',
          active: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextPackages.push(createdPkg);
        matchedPkg = createdPkg;
        packagesCreated++;
      }

      const pkg = matchedPkg || fallbackPkg;
      const monthlyFee = derivedFee || pkg?.monthlyPrice || 500;
      const expiryDate = this.normalizeImportedExpiryDate(
        getVal(colExpiry),
        getVal(colRemDays),
        todayIso
      );
      const rawStatus = getVal(colStatus).toLowerCase();
      const status: BillingSubscriberStatus =
        rawStatus.includes('susp') || rawStatus.includes('disab') || rawStatus === 'off'
          ? 'suspended'
          : rawStatus.includes('exp')
            ? 'expired'
            : rawStatus.includes('left')
              ? 'left'
              : colRemDays >= 0 &&
                  getVal(colRemDays) === '0' &&
                  !rawStatus.includes('act')
                ? 'expired'
                : 'active';

      const rawDue = Number(getVal(colDue).replace(/[^\d.]/g, ''));
      const dueAmount = Number.isFinite(rawDue) && rawDue > 0 ? Math.round(rawDue) : 0;
      const zone =
        (params.zoneOverride?.trim() || getVal(colZone) || 'General').slice(0, 80);
      const address = getVal(colAddr).slice(0, 240);
      const ipAddress = getVal(colIp).slice(0, 64);
      const macAddress = getVal(colMac).slice(0, 64);
      const onuSerial = getVal(colOnu).slice(0, 64);
      const oltPort = getVal(colOlt).slice(0, 64);
      const pppoePassword = (getVal(colPass) || username).slice(0, 80);
      const nid = getVal(colNid).slice(0, 40);

      const userKey = username.toLowerCase();
      const existingIdx = indexByUser.get(userKey);

      if (existingIdx !== undefined) {
        if (!params.updateExisting) {
          skipped++;
          continue;
        }
        const prev = list[existingIdx];
        if (
          params.zoneOverride &&
          (prev.zone || '').trim().toLowerCase() !== params.zoneOverride.trim().toLowerCase()
        ) {
          errors.push(`Row ${rIdx + 2} (${username}): skipped outside reseller zone.`);
          skipped++;
          continue;
        }
        const updatedRecord: BillingSubscriber = {
          ...prev,
          name: name || prev.name,
          phoneNumber: cleanPhone !== '01700000000' ? cleanPhone : prev.phoneNumber,
          zone: zone || prev.zone,
          ...(address ? { address } : {}),
          ...(nid ? { nid } : {}),
          ...(pkg ? { packageId: pkg.id, packageName: pkg.name } : {}),
          monthlyFee,
          ...(ipAddress ? { ipAddress } : {}),
          ...(macAddress ? { macAddress } : {}),
          ...(onuSerial ? { onuSerial } : {}),
          ...(oltPort ? { oltPort } : {}),
          ...(params.routerId ? { routerId: params.routerId } : {}),
          mikrotikProfile: pkg?.mikrotikProfile || prev.mikrotikProfile,
          expiryDate,
          status,
          ...(dueAmount > 0 ? { dueAmount } : {}),
          updatedAt: nowIso,
        };
        list[existingIdx] = updatedRecord;
        updated++;
        if (params.syncMikrotik) importedForMk.push(updatedRecord);
        continue;
      }

      const created: BillingSubscriber = {
        id: crypto.randomBytes(5).toString('hex'),
        customerCode: generateNextCustomerCode(list),
        name,
        username,
        pppoePassword,
        connectionType: 'pppoe',
        packageId: pkg?.id,
        packageName: pkg?.name || rawPkg || 'Standard',
        monthlyFee,
        discount: 0,
        setupFee: 0,
        phoneNumber: cleanPhone,
        nid,
        address,
        zone,
        ipAddress,
        macAddress,
        onuSerial,
        oltPort,
        billingCycle: this.settings.defaultBillingCycle,
        billingDay: this.settings.defaultBillingDay,
        expiryDate,
        status,
        dueAmount,
        advanceBalance: 0,
        ...(params.routerId ? { routerId: params.routerId } : {}),
        mikrotikProfile: pkg?.mikrotikProfile || rawPkg || 'default',
        onlineStatus: 'unknown',
        notes: 'Imported via CSV',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      list.unshift(created);
      indexByUser.set(userKey, 0);
      // Re-index existing positions shifted by unshift is unnecessary since we only check presence unless duplicate in same CSV; update map cleanly:
      for (const [k, idxVal] of indexByUser.entries()) {
        if (k !== userKey) indexByUser.set(k, idxVal + 1);
      }
      imported++;
      if (params.syncMikrotik) importedForMk.push(created);
    }

    if (packagesCreated > 0) {
      this.packages = saveBillingPackages(this.tenantUid, nextPackages);
    }
    if (imported > 0 || updated > 0) {
      this.subscribers = saveBillingSubscribers(this.tenantUid, list);
      this.persistAndNotify(true);
    }

    let mikrotikSynced = 0;
    if (params.syncMikrotik && importedForMk.length > 0) {
      for (const sub of importedForMk.slice(0, 50)) {
        try {
          await this.syncSubscriberToMikrotik(sub.id);
          mikrotikSynced++;
        } catch (err) {
          errors.push(
            `MikroTik push (${sub.username}): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }

    return {
      totalRows: dataRows.length,
      imported,
      updated,
      skipped,
      packagesCreated,
      mikrotikSynced,
      errors: errors.slice(0, 20),
    };
  }

  async bulkActionSubscribers(
    params: {
      ids: string[];
      action:
        | 'suspend'
        | 'activate'
        | 'sync_mikrotik'
        | 'change_package'
        | 'assign_router';
      packageId?: string;
      routerId?: string;
    },
    resellerZone?: string
  ): Promise<{
    totalRequested: number;
    succeeded: number;
    failed: number;
    errors: string[];
  }> {
    const cleanIds = Array.from(
      new Set((params.ids || []).map((id) => String(id || '').trim()).filter(Boolean))
    ).slice(0, 250);
    if (cleanIds.length === 0) {
      throw new Error('Select at least one subscriber.');
    }

    let pkgTarget: BillingPackage | undefined;
    if (params.action === 'change_package') {
      pkgTarget = this.packages.find((p) => p.id === params.packageId);
      if (!pkgTarget) {
        throw new Error('Select a valid target package.');
      }
    }

    let succeeded = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const id of cleanIds) {
      const sub = this.getSubscriberById(id);
      if (!sub) {
        failed++;
        errors.push(`ID ${id}: not found`);
        continue;
      }
      if (
        resellerZone &&
        (sub.zone || '').trim().toLowerCase() !== resellerZone.trim().toLowerCase()
      ) {
        failed++;
        errors.push(`${sub.username}: outside reseller zone`);
        continue;
      }

      try {
        if (params.action === 'suspend') {
          await this.toggleSubscriberStatus(sub.id, 'suspended', true);
        } else if (params.action === 'activate') {
          await this.toggleSubscriberStatus(sub.id, 'active', true);
        } else if (params.action === 'sync_mikrotik') {
          await this.syncSubscriberToMikrotik(sub.id);
        } else if (params.action === 'change_package' && pkgTarget) {
          await this.upsertSubscriber(
            {
              id: sub.id,
              packageId: pkgTarget.id,
              packageName: pkgTarget.name,
              monthlyFee: pkgTarget.monthlyPrice,
              mikrotikProfile: pkgTarget.mikrotikProfile,
              syncMikrotik: true,
            },
            'Bulk Action'
          );
        } else if (params.action === 'assign_router') {
          await this.upsertSubscriber(
            {
              id: sub.id,
              routerId:
                params.routerId && params.routerId !== 'primary'
                  ? params.routerId
                  : undefined,
            },
            'Bulk Action'
          );
        } else {
          throw new Error('Unsupported bulk action.');
        }
        succeeded++;
      } catch (err) {
        failed++;
        errors.push(
          `${sub.username}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return {
      totalRequested: cleanIds.length,
      succeeded,
      failed,
      errors: errors.slice(0, 20),
    };
  }

  private parseCsvRows(csvText: string): string[][] {
    const cleanText = String(csvText || '').replace(/^\uFEFF/, '');
    const rows: string[][] = [];
    let currentRow: string[] = [];
    let currentVal = '';
    let inQuotes = false;

    for (let i = 0; i < cleanText.length; i++) {
      const ch = cleanText[i];
      const next = cleanText[i + 1];
      if (inQuotes) {
        if (ch === '"' && next === '"') {
          currentVal += '"';
          i++;
        } else if (ch === '"') {
          inQuotes = false;
        } else {
          currentVal += ch;
        }
      } else if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentVal.trim());
        currentVal = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentVal.trim());
        if (currentRow.some((c) => c !== '')) rows.push(currentRow);
        currentRow = [];
        currentVal = '';
        i++;
      } else if (ch === '\n' || ch === '\r') {
        currentRow.push(currentVal.trim());
        if (currentRow.some((c) => c !== '')) rows.push(currentRow);
        currentRow = [];
        currentVal = '';
      } else {
        currentVal += ch;
      }
    }
    if (currentVal.length > 0 || currentRow.length > 0) {
      currentRow.push(currentVal.trim());
      if (currentRow.some((c) => c !== '')) rows.push(currentRow);
    }
    return rows;
  }

  private normalizeImportedExpiryDate(
    rawExpiry: string,
    rawRemDays: string,
    todayIso: string
  ): string {
    const expClean = String(rawExpiry || '').trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(expClean)) {
      return expClean.slice(0, 10);
    }
    const dmy = expClean.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
    if (dmy) {
      const day = dmy[1].padStart(2, '0');
      const mon = dmy[2].padStart(2, '0');
      const yr = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      return `${yr}-${mon}-${day}`;
    }
    const remMatch = String(rawRemDays || '').trim().match(/^-?\d+/);
    if (remMatch) {
      const days = Math.max(-365, Math.min(3650, Number(remMatch[0])));
      const baseMs = Date.parse(`${todayIso}T00:00:00Z`);
      if (Number.isFinite(baseMs)) {
        return new Date(baseMs + days * 86_400_000).toISOString().slice(0, 10);
      }
    }
    return addMonthsToDateIso(todayIso, 1, this.settings.defaultBillingDay);
  }

  async importSubscribersFromCsv(params: {
    csvText: string;
    defaultPackageId?: string;
    updateExisting?: boolean;
    importMissingPackages?: boolean;
    syncMikrotik?: boolean;
    zoneOverride?: string;
    routerId?: string;
  }): Promise<{
    totalRows: number;
    imported: number;
    updated: number;
    skipped: number;
    packagesCreated: number;
    mikrotikSynced: number;
    errors: string[];
  }> {
    const rawCsv = String(params.csvText || '');
    if (!rawCsv.trim()) {
      throw new Error('CSV content is empty.');
    }
    if (rawCsv.length > 2 * 1024 * 1024) {
      throw new Error('CSV file is too large (max 2 MB per import).');
    }

    const matrix = this.parseCsvRows(rawCsv);
    if (matrix.length < 2) {
      throw new Error('CSV must include a header row and at least one subscriber row.');
    }

    const headers = matrix[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]/g, ''));
    const dataRows = matrix.slice(1, 2001);

    const findCol = (aliases: string[]): number => {
      for (const alias of aliases) {
        const idx = headers.indexOf(alias);
        if (idx !== -1) return idx;
      }
      for (const alias of aliases) {
        const idx = headers.findIndex((h) => h.includes(alias));
        if (idx !== -1) return idx;
      }
      return -1;
    };

    const colUser = findCol(['cid', 'username', 'pppoe', 'pppoeusername', 'userid', 'clientid']);
    const colName = findCol(['name', 'customername', 'subscribername', 'clientname', 'fullname']);
    const colPhone = findCol(['mobile', 'phone', 'phonenumber', 'contact', 'cell']);
    const colPkg = findCol(['package', 'packagename', 'plan', 'profile', 'speed']);
    const colFee = findCol(['monthlyfee', 'fee', 'price', 'bill', 'amount', 'monthlyprice']);
    const colExpiry = findCol(['expirydate', 'expiry', 'expiredate', 'expired', 'validuntil']);
    const colRemDays = findCol(['rdays', 'remainingdays', 'remdays', 'days']);
    const colZone = findCol(['zone', 'area', 'sector', 'pop']);
    const colAddr = findCol(['address', 'location', 'road', 'house']);
    const colIp = findCol(['ip', 'ipaddress', 'remoteaddress']);
    const colMac = findCol(['macaddress', 'mac', 'callerid']);
    const colOnu = findCol(['onuserial', 'onu', 'onumac']);
    const colOlt = findCol(['oltport', 'olt', 'pon']);
    const colStatus = findCol(['status', 'state']);
    const colDue = findCol(['due', 'dueamount', 'balance']);
    const colPass = findCol(['password', 'pppoepassword', 'pass']);
    const colNid = findCol(['nid', 'nationalid']);

    if (colName === -1 && colUser === -1) {
      throw new Error(
        'Could not detect Name or Username/C.ID column in CSV header.'
      );
    }

    const todayIso = getBstDateIso();
    const nowIso = new Date().toISOString();
    const list = [...this.subscribers];
    const nextPackages = [...this.packages];
    const fallbackPkg =
      (params.defaultPackageId
        ? nextPackages.find((p) => p.id === params.defaultPackageId)
        : undefined) || nextPackages[0];

    const indexByUser = new Map<string, number>();
    list.forEach((s, i) => {
      if (s.username) indexByUser.set(s.username.trim().toLowerCase(), i);
    });

    let imported = 0;
    let updated = 0;
    let skipped = 0;
    let packagesCreated = 0;
    const errors: string[] = [];
    const importedForMk: BillingSubscriber[] = [];

    for (let rIdx = 0; rIdx < dataRows.length; rIdx++) {
      const row = dataRows[rIdx];
      const getVal = (colIdx: number) =>
        colIdx >= 0 && colIdx < row.length ? String(row[colIdx] || '').trim() : '';

      const rawName = getVal(colName);
      const rawUser = getVal(colUser);
      const rawPhone = getVal(colPhone);
      const cleanPhone = rawPhone.replace(/[^\d+]/g, '').slice(0, 24) || '01700000000';
      const fallbackUser =
        rawUser ||
        (cleanPhone !== '01700000000'
          ? `user_${cleanPhone.slice(-8)}`
          : rawName.toLowerCase().replace(/[^a-z0-9]+/g, '_'));
      const username = fallbackUser.replace(/\s+/g, '_').slice(0, 80);
      const name = (rawName || username).slice(0, 120);

      if (!username || username === '-') {
        skipped++;
        continue;
      }

      const rawPkg = getVal(colPkg);
      const rawFee = getVal(colFee);
      const parsedFeeNum = Number(rawFee.replace(/[^\d.]/g, ''));
      const pkgNumFromName = rawPkg.match(/(\d{3,4})\b/);
      const derivedFee =
        Number.isFinite(parsedFeeNum) && parsedFeeNum > 0
          ? Math.round(parsedFeeNum)
          : pkgNumFromName
            ? Math.round(Number(pkgNumFromName[1]))
            : undefined;

      let matchedPkg = rawPkg
        ? nextPackages.find(
            (p) =>
              p.name.trim().toLowerCase() === rawPkg.toLowerCase() ||
              p.mikrotikProfile.trim().toLowerCase() === rawPkg.toLowerCase()
          )
        : undefined;

      if (
        !matchedPkg &&
        rawPkg &&
        params.importMissingPackages !== false
      ) {
        const feeToUse = derivedFee || 500;
        const speedMatch = rawPkg.match(/(\d+)\s*m/i);
        const createdPkg: BillingPackage = {
          id: crypto.randomBytes(4).toString('hex'),
          name: rawPkg.slice(0, 80),
          speedMbps: speedMatch ? `${speedMatch[1]} Mbps` : '10 Mbps',
          monthlyPrice: feeToUse,
          resellerPrice: Math.round(feeToUse * 0.8),
          setupFee: 0,
          mikrotikProfile: rawPkg.slice(0, 80),
          graceDays: this.settings.defaultGraceDays ?? 3,
          vatPercent: 0,
          features: 'Imported from CSV',
          active: true,
          createdAt: nowIso,
          updatedAt: nowIso,
        };
        nextPackages.push(createdPkg);
        matchedPkg = createdPkg;
        packagesCreated++;
      }

      const pkg = matchedPkg || fallbackPkg;
      const monthlyFee = derivedFee || pkg?.monthlyPrice || 500;
      const expiryDate = this.normalizeImportedExpiryDate(
        getVal(colExpiry),
        getVal(colRemDays),
        todayIso
      );
      const rawStatus = getVal(colStatus).toLowerCase();
      const status: BillingSubscriberStatus =
        rawStatus.includes('susp') || rawStatus.includes('disab') || rawStatus === 'off'
          ? 'suspended'
          : rawStatus.includes('exp')
            ? 'expired'
            : rawStatus.includes('left')
              ? 'left'
              : colRemDays >= 0 &&
                  getVal(colRemDays) === '0' &&
                  !rawStatus.includes('act')
                ? 'expired'
                : 'active';

      const rawDue = Number(getVal(colDue).replace(/[^\d.]/g, ''));
      const dueAmount = Number.isFinite(rawDue) && rawDue > 0 ? Math.round(rawDue) : 0;
      const zone =
        (params.zoneOverride?.trim() || getVal(colZone) || 'General').slice(0, 80);
      const address = getVal(colAddr).slice(0, 240);
      const ipAddress = getVal(colIp).slice(0, 64);
      const macAddress = getVal(colMac).slice(0, 64);
      const onuSerial = getVal(colOnu).slice(0, 64);
      const oltPort = getVal(colOlt).slice(0, 64);
      const pppoePassword = (getVal(colPass) || username).slice(0, 80);
      const nid = getVal(colNid).slice(0, 40);

      const userKey = username.toLowerCase();
      const existingIdx = indexByUser.get(userKey);

      if (existingIdx !== undefined) {
        if (!params.updateExisting) {
          skipped++;
          continue;
        }
        const prev = list[existingIdx];
        if (
          params.zoneOverride &&
          (prev.zone || '').trim().toLowerCase() !== params.zoneOverride.trim().toLowerCase()
        ) {
          errors.push(`Row ${rIdx + 2} (${username}): skipped outside reseller zone.`);
          skipped++;
          continue;
        }
        const updatedRecord: BillingSubscriber = {
          ...prev,
          name: name || prev.name,
          phoneNumber: cleanPhone !== '01700000000' ? cleanPhone : prev.phoneNumber,
          zone: zone || prev.zone,
          ...(address ? { address } : {}),
          ...(nid ? { nid } : {}),
          ...(pkg ? { packageId: pkg.id, packageName: pkg.name } : {}),
          monthlyFee,
          ...(ipAddress ? { ipAddress } : {}),
          ...(macAddress ? { macAddress } : {}),
          ...(onuSerial ? { onuSerial } : {}),
          ...(oltPort ? { oltPort } : {}),
          ...(params.routerId ? { routerId: params.routerId } : {}),
          mikrotikProfile: pkg?.mikrotikProfile || prev.mikrotikProfile,
          expiryDate,
          status,
          ...(dueAmount > 0 ? { dueAmount } : {}),
          updatedAt: nowIso,
        };
        list[existingIdx] = updatedRecord;
        updated++;
        if (params.syncMikrotik) importedForMk.push(updatedRecord);
        continue;
      }

      const created: BillingSubscriber = {
        id: crypto.randomBytes(5).toString('hex'),
        customerCode: generateNextCustomerCode(list),
        name,
        username,
        pppoePassword,
        connectionType: 'pppoe',
        packageId: pkg?.id,
        packageName: pkg?.name || rawPkg || 'Standard',
        monthlyFee,
        discount: 0,
        setupFee: 0,
        phoneNumber: cleanPhone,
        nid,
        address,
        zone,
        ipAddress,
        macAddress,
        onuSerial,
        oltPort,
        billingCycle: this.settings.defaultBillingCycle,
        billingDay: this.settings.defaultBillingDay,
        expiryDate,
        status,
        dueAmount,
        advanceBalance: 0,
        ...(params.routerId ? { routerId: params.routerId } : {}),
        mikrotikProfile: pkg?.mikrotikProfile || rawPkg || 'default',
        onlineStatus: 'unknown',
        notes: 'Imported via CSV',
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      list.unshift(created);
      indexByUser.set(userKey, 0);
      // Re-index existing positions shifted by unshift is unnecessary since we only check presence unless duplicate in same CSV; update map cleanly:
      for (const [k, idxVal] of indexByUser.entries()) {
        if (k !== userKey) indexByUser.set(k, idxVal + 1);
      }
      imported++;
      if (params.syncMikrotik) importedForMk.push(created);
    }

    if (packagesCreated > 0) {
      this.packages = saveBillingPackages(this.tenantUid, nextPackages);
    }
    if (imported > 0 || updated > 0) {
      this.subscribers = saveBillingSubscribers(this.tenantUid, list);
      this.persistAndNotify(true);
    }

    let mikrotikSynced = 0;
    if (params.syncMikrotik && importedForMk.length > 0) {
      for (const sub of importedForMk.slice(0, 50)) {
        try {
          await this.syncSubscriberToMikrotik(sub.id);
          mikrotikSynced++;
        } catch (err) {
          errors.push(
            `MikroTik push (${sub.username}): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }

    return {
      totalRows: dataRows.length,
      imported,
      updated,
      skipped,
      packagesCreated,
      mikrotikSynced,
      errors: errors.slice(0, 20),
    };
  }

  async bulkActionSubscribers(
    params: {
      ids: string[];
      action:
        | 'suspend'
        | 'activate'
        | 'sync_mikrotik'
        | 'change_package'
        | 'assign_router';
      packageId?: string;
      routerId?: string;
    },
    resellerZone?: string
  ): Promise<{
    totalRequested: number;
    succeeded: number;
    failed: number;
    errors: string[];
  }> {
    const cleanIds = Array.from(
      new Set((params.ids || []).map((id) => String(id || '').trim()).filter(Boolean))
    ).slice(0, 250);
    if (cleanIds.length === 0) {
      throw new Error('Select at least one subscriber.');
    }

    let pkgTarget: BillingPackage | undefined;
    if (params.action === 'change_package') {
      pkgTarget = this.packages.find((p) => p.id === params.packageId);
      if (!pkgTarget) {
        throw new Error('Select a valid target package.');
      }
    }

    let succeeded = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const id of cleanIds) {
      const sub = this.getSubscriberById(id);
      if (!sub) {
        failed++;
        errors.push(`ID ${id}: not found`);
        continue;
      }
      if (
        resellerZone &&
        (sub.zone || '').trim().toLowerCase() !== resellerZone.trim().toLowerCase()
      ) {
        failed++;
        errors.push(`${sub.username}: outside reseller zone`);
        continue;
      }

      try {
        if (params.action === 'suspend') {
          await this.toggleSubscriberStatus(sub.id, 'suspended', true);
        } else if (params.action === 'activate') {
          await this.toggleSubscriberStatus(sub.id, 'active', true);
        } else if (params.action === 'sync_mikrotik') {
          await this.syncSubscriberToMikrotik(sub.id);
        } else if (params.action === 'change_package' && pkgTarget) {
          await this.upsertSubscriber(
            {
              id: sub.id,
              packageId: pkgTarget.id,
              packageName: pkgTarget.name,
              monthlyFee: pkgTarget.monthlyPrice,
              mikrotikProfile: pkgTarget.mikrotikProfile,
              syncMikrotik: true,
            },
            'Bulk Action'
          );
        } else if (params.action === 'assign_router') {
          await this.upsertSubscriber(
            {
              id: sub.id,
              routerId:
                params.routerId && params.routerId !== 'primary'
                  ? params.routerId
                  : undefined,
            },
            'Bulk Action'
          );
        } else {
          throw new Error('Unsupported bulk action.');
        }
        succeeded++;
      } catch (err) {
        failed++;
        errors.push(
          `${sub.username}: ${err instanceof Error ? err.message : String(err)}`
        );
      }
    }

    return {
      totalRequested: cleanIds.length,
      succeeded,
      failed,
      errors: errors.slice(0, 20),
    };
  }

  // ==========================================
  // Reseller Wallets & Commission Calculation
  // ==========================================
  listResellerWallets(): ResellerWalletConfig[] {
    const team = listTeamResellers(this.tenantUid);
    const byUid = new Map<string, ResellerWalletConfig>();
    for (const w of this.wallets) {
      byUid.set(w.resellerUid, w);
    }

    const merged: ResellerWalletConfig[] = team.map((member: UserAccount) => {
      const existing = byUid.get(member.uid);
      return {
        resellerUid: member.uid,
        resellerName: member.displayName || member.username,
        resellerUsername: member.username,
        assignedZone: member.assignedZone || existing?.assignedZone || 'General',
        balance: existing?.balance ?? 0,
        creditLimit: existing?.creditLimit ?? 0,
        commissionPercent: existing?.commissionPercent ?? 20,
        wholesaleMode: existing?.wholesaleMode || 'percent',
        totalRecharged: existing?.totalRecharged ?? 0,
        totalSpent: existing?.totalSpent ?? 0,
        updatedAt: existing?.updatedAt || member.updatedAt,
      };
    });

    return merged;
  }

  listResellerTransactions(resellerUid?: string): ResellerWalletTransaction[] {
    if (!resellerUid) return this.resellerTxs;
    return this.resellerTxs.filter((t) => t.resellerUid === resellerUid);
  }

  updateResellerWalletConfig(params: {
    resellerUid: string;
    creditLimit?: number;
    commissionPercent?: number;
    wholesaleMode?: 'percent' | 'package_price';
  }): ResellerWalletConfig[] {
    const all = this.listResellerWallets();
    const target = all.find((w) => w.resellerUid === params.resellerUid);
    if (!target) throw new Error('Reseller account not found.');

    const updated: ResellerWalletConfig = {
      ...target,
      ...(params.creditLimit !== undefined
        ? { creditLimit: Math.max(0, Number(params.creditLimit) || 0) }
        : {}),
      ...(params.commissionPercent !== undefined
        ? {
            commissionPercent: Math.min(
              90,
              Math.max(0, Number(params.commissionPercent) || 0)
            ),
          }
        : {}),
      ...(params.wholesaleMode === 'percent' ||
      params.wholesaleMode === 'package_price'
        ? { wholesaleMode: params.wholesaleMode }
        : {}),
      updatedAt: new Date().toISOString(),
    };

    const next = all.map((w) =>
      w.resellerUid === params.resellerUid ? updated : w
    );
    this.wallets = saveResellerWallets(this.tenantUid, next);
    this.cb.onChanged();
    return this.wallets;
  }

  adjustResellerWallet(params: {
    resellerUid: string;
    type: 'topup' | 'deduct' | 'refund';
    amount: number;
    description: string;
    performedBy: string;
  }): {
    wallets: ResellerWalletConfig[];
    transaction: ResellerWalletTransaction;
  } {
    const amt = Math.round(Number(params.amount) || 0);
    if (amt <= 0) throw new Error('Amount must be greater than 0.');
    const all = this.listResellerWallets();
    const target = all.find((w) => w.resellerUid === params.resellerUid);
    if (!target) throw new Error('Reseller account not found.');

    const delta = params.type === 'deduct' ? -amt : amt;
    const newBalance = target.balance + delta;
    if (params.type === 'deduct' && newBalance < -target.creditLimit) {
      throw new Error('Deduction exceeds reseller balance and credit limit.');
    }

    const nowIso = new Date().toISOString();
    const updatedWallet: ResellerWalletConfig = {
      ...target,
      balance: newBalance,
      totalRecharged:
        params.type === 'topup' ? target.totalRecharged + amt : target.totalRecharged,
      totalSpent: params.type === 'deduct' ? target.totalSpent + amt : target.totalSpent,
      updatedAt: nowIso,
    };

    const tx: ResellerWalletTransaction = {
      id: crypto.randomBytes(5).toString('hex'),
      resellerUid: target.resellerUid,
      resellerName: target.resellerName,
      type: params.type,
      amount: amt,
      balanceAfter: newBalance,
      description:
        params.description.trim() ||
        (params.type === 'topup' ? 'Wallet Top-up' : 'Wallet Adjustment'),
      performedBy: params.performedBy,
      createdAt: nowIso,
    };

    this.wallets = saveResellerWallets(
      this.tenantUid,
      all.map((w) => (w.resellerUid === target.resellerUid ? updatedWallet : w))
    );
    this.resellerTxs = saveResellerTransactions(this.tenantUid, [
      tx,
      ...this.resellerTxs,
    ]);
    this.cb.onChanged();
    return { wallets: this.wallets, transaction: tx };
  }

  private chargeResellerForRenewal(params: {
    resellerUid: string;
    subscriber: BillingSubscriber;
    retailAmount: number;
    months: number;
    invoiceNo?: string;
    performedBy: string;
  }): ResellerWalletTransaction {
    const all = this.listResellerWallets();
    const wallet = all.find((w) => w.resellerUid === params.resellerUid);
    if (!wallet) {
      throw new Error('Reseller wallet not initialized.');
    }

    const pkg = params.subscriber.packageId
      ? this.packages.find((p) => p.id === params.subscriber.packageId)
      : this.packages.find(
          (p) =>
            p.name.toLowerCase() === params.subscriber.packageName.toLowerCase()
        );

    let wholesaleCost = params.retailAmount;
    if (wallet.wholesaleMode === 'package_price' && pkg && pkg.resellerPrice > 0) {
      wholesaleCost = Math.round(pkg.resellerPrice * Math.max(1, params.months));
    } else {
      wholesaleCost = Math.round(
        params.retailAmount * (1 - (wallet.commissionPercent || 0) / 100)
      );
    }
    wholesaleCost = Math.max(0, wholesaleCost);

    if (wallet.balance + wallet.creditLimit < wholesaleCost) {
      throw new Error(
        `Insufficient reseller wallet balance (Need ৳${wholesaleCost}, Available ৳${wallet.balance + wallet.creditLimit}). Ask ISP Admin to recharge.`
      );
    }

    const nowIso = new Date().toISOString();
    const newBalance = wallet.balance - wholesaleCost;
    const updatedWallet: ResellerWalletConfig = {
      ...wallet,
      balance: newBalance,
      totalSpent: wallet.totalSpent + wholesaleCost,
      updatedAt: nowIso,
    };

    const tx: ResellerWalletTransaction = {
      id: crypto.randomBytes(5).toString('hex'),
      resellerUid: wallet.resellerUid,
      resellerName: wallet.resellerName,
      type: 'renew_charge',
      amount: wholesaleCost,
      balanceAfter: newBalance,
      description: `Renewed ${params.subscriber.username} (${params.months} mo · Retail ৳${params.retailAmount})`,
      subscriberUsername: params.subscriber.username,
      invoiceNo: params.invoiceNo,
      performedBy: params.performedBy,
      createdAt: nowIso,
    };

    this.wallets = saveResellerWallets(
      this.tenantUid,
      all.map((w) => (w.resellerUid === wallet.resellerUid ? updatedWallet : w))
    );
    this.resellerTxs = saveResellerTransactions(this.tenantUid, [
      tx,
      ...this.resellerTxs,
    ]);
    return tx;
  }

  // ==========================================
  // Invoices & Collection
  // ==========================================
  listInvoices(params?: {
    month?: string;
    status?: string;
    zone?: string;
    q?: string;
    resellerZone?: string;
  }): BillingInvoice[] {
    let list = this.getScopedInvoices(params?.resellerZone);
    if (params?.month && params.month !== 'all') {
      list = list.filter((i) => i.billingMonth === params.month);
    }
    if (params?.status && params.status !== 'all') {
      list = list.filter((i) => i.status === params.status);
    }
    if (params?.zone && params.zone !== 'all') {
      const z = params.zone.trim().toLowerCase();
      list = list.filter((i) => (i.zone || '').toLowerCase() === z);
    }
    if (params?.q && params.q.trim()) {
      const q = params.q.trim().toLowerCase();
      list = list.filter(
        (i) =>
          i.invoiceNo.toLowerCase().includes(q) ||
          i.customerName.toLowerCase().includes(q) ||
          i.username.toLowerCase().includes(q) ||
          i.phoneNumber.toLowerCase().includes(q)
      );
    }
    return list;
  }

  getInvoiceById(id: string): BillingInvoice | undefined {
    return this.invoices.find((i) => i.id === id);
  }

  async generateMonthlyInvoices(params?: {
    billingMonth?: string;
    sendNotifications?: boolean;
  }): Promise<{
    billingMonth: string;
    createdCount: number;
    skippedCount: number;
    autoSettledFromAdvance: number;
    notifiedCount: number;
  }> {
    const billingMonth =
      params?.billingMonth && /^\d{4}-\d{2}$/.test(params.billingMonth)
        ? params.billingMonth
        : getBstMonthKey();
    const existingSet = new Set(
      this.invoices
        .filter((i) => i.billingMonth === billingMonth && i.status !== 'void')
        .map((i) => i.subscriberId)
    );

    const nowIso = new Date().toISOString();
    const newInvoices: BillingInvoice[] = [];
    const updatedSubs: BillingSubscriber[] = [...this.subscribers];
    let skippedCount = 0;
    let autoSettledFromAdvance = 0;
    let notifiedCount = 0;

    for (let idx = 0; idx < updatedSubs.length; idx++) {
      const sub = updatedSubs[idx];
      if (sub.status === 'left' || existingSet.has(sub.id)) {
        skippedCount++;
        continue;
      }

      const pkg = sub.packageId
        ? this.packages.find((p) => p.id === sub.packageId)
        : undefined;
      const vatPct = pkg?.vatPercent || 0;
      const baseNet = Math.max(0, (sub.monthlyFee || 0) - (sub.discount || 0));
      const vatAmount = Math.round((baseNet * vatPct) / 100);
      const previousDue = Math.max(0, sub.dueAmount || 0);
      const totalAmount = Math.round(baseNet + vatAmount);

      let paidAmount = 0;
      let status: BillingInvoice['status'] = 'unpaid';
      let nextAdvance = Math.max(0, sub.advanceBalance || 0);
      let paymentMethod: BillingPaymentMethod | undefined;
      let paidAt: string | undefined;

      if (this.settings.autoApplyAdvanceBalance && nextAdvance > 0 && totalAmount > 0) {
        const applied = Math.min(nextAdvance, totalAmount);
        paidAmount = applied;
        nextAdvance -= applied;
        if (paidAmount >= totalAmount) {
          status = 'paid';
          paymentMethod = 'advance';
          paidAt = nowIso;
          autoSettledFromAdvance++;
        } else {
          status = 'partial';
        }
      }

      const balanceDue = Math.max(0, totalAmount - paidAmount);
      const dueDay = String(Math.min(28, Math.max(1, sub.billingDay || 10))).padStart(
        2,
        '0'
      );
      const dueDate = `${billingMonth}-${dueDay}`;
      const invoiceNo = generateNextInvoiceNo(
        this.settings.invoicePrefix,
        billingMonth,
        [...newInvoices, ...this.invoices]
      );

      const inv: BillingInvoice = {
        id: crypto.randomBytes(5).toString('hex'),
        invoiceNo,
        subscriberId: sub.id,
        customerCode: sub.customerCode,
        customerName: sub.name,
        username: sub.username,
        phoneNumber: sub.phoneNumber,
        zone: sub.zone,
        packageName: sub.packageName,
        billingMonth,
        packageFee: sub.monthlyFee,
        previousDue,
        discount: sub.discount,
        vatAmount,
        totalAmount,
        paidAmount,
        balanceDue,
        status,
        dueDate,
        ...(paidAt ? { paidAt } : {}),
        ...(paymentMethod ? { paymentMethod } : {}),
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      newInvoices.push(inv);

      const nextExpiry =
        status === 'paid'
          ? addMonthsToDateIso(
              sub.expiryDate,
              1,
              sub.billingCycle === 'monthly_fixed' ? sub.billingDay : undefined
            )
          : sub.expiryDate;

      updatedSubs[idx] = {
        ...sub,
        advanceBalance: nextAdvance,
        dueAmount: Math.max(0, previousDue + balanceDue),
        expiryDate: nextExpiry,
        ...(status === 'paid' ? { status: 'active', lastPaidAt: nowIso } : {}),
        updatedAt: nowIso,
      };

      if (
        params?.sendNotifications &&
        balanceDue > 0 &&
        sub.phoneNumber &&
        (this.settings.autoSendInvoiceWhatsApp || this.settings.autoSendInvoiceSms)
      ) {
        const msgText = `প্রিয় ${sub.name} (${sub.username}), আপনার ${billingMonth} মাসের ইন্টারনেট বিল ${invoiceNo} তৈরি হয়েছে। মোট বকেয়া: ৳${updatedSubs[idx].dueAmount} (শেষ তারিখ: ${dueDate})। — ${this.cb.getBusinessName()}`;
        if (this.settings.autoSendInvoiceWhatsApp) {
          void this.cb
            .sendNotification({
              channel: 'whatsapp',
              phoneNumber: sub.phoneNumber,
              customerName: sub.name,
              username: sub.username,
              text: msgText,
            })
            .catch(() => {});
          notifiedCount++;
        } else if (this.settings.autoSendInvoiceSms) {
          void this.cb
            .sendNotification({
              channel: 'sms',
              phoneNumber: sub.phoneNumber,
              customerName: sub.name,
              username: sub.username,
              text: msgText,
            })
            .catch(() => {});
          notifiedCount++;
        }
      }
    }

    if (newInvoices.length > 0) {
      this.invoices = saveBillingInvoices(this.tenantUid, [
        ...newInvoices,
        ...this.invoices,
      ]);
      this.subscribers = saveBillingSubscribers(this.tenantUid, updatedSubs);
      this.persistAndNotify(true);
    }

    return {
      billingMonth,
      createdCount: newInvoices.length,
      skippedCount,
      autoSettledFromAdvance,
      notifiedCount,
    };
  }

  async renewSubscriber(
    subscriberId: string,
    params: {
      months?: number;
      amountPaid?: number;
      method?: BillingPaymentMethod;
      collectorName?: string;
      resellerUid?: string;
      trxId?: string;
      notes?: string;
    }
  ): Promise<{
    subscriber: BillingSubscriber;
    invoice: BillingInvoice;
    mikrotikMessage?: string;
    resellerTx?: ResellerWalletTransaction;
  }> {
    const sub = this.subscribers.find((s) => s.id === subscriberId);
    if (!sub) throw new Error('Subscriber not found.');

    const months = Math.min(24, Math.max(1, Math.round(Number(params.months) || 1)));
    const monthlyNet = Math.max(0, (sub.monthlyFee || 0) - (sub.discount || 0));
    const totalPackageBill = Math.round(monthlyNet * months);
    const amountPaid =
      params.amountPaid !== undefined && Number.isFinite(Number(params.amountPaid))
        ? Math.max(0, Math.round(Number(params.amountPaid)))
        : totalPackageBill;
    const method: BillingPaymentMethod =
      params.method || (params.resellerUid ? 'reseller_wallet' : 'cash');
    const collectorName = params.collectorName?.trim() || 'Billing Desk';
    const nowIso = new Date().toISOString();
    const billingMonth = getBstMonthKey();
    const invoiceNo = generateNextInvoiceNo(
      this.settings.invoicePrefix,
      billingMonth,
      this.invoices
    );

    let resellerTx: ResellerWalletTransaction | undefined;
    if (params.resellerUid) {
      resellerTx = this.chargeResellerForRenewal({
        resellerUid: params.resellerUid,
        subscriber: sub,
        retailAmount: amountPaid > 0 ? amountPaid : totalPackageBill,
        months,
        invoiceNo,
        performedBy: collectorName,
      });
    }

    const totalNeedWithOldDue = totalPackageBill + Math.max(0, sub.dueAmount || 0);
    let nextDue = Math.max(0, totalNeedWithOldDue - amountPaid);
    let nextAdvance = Math.max(0, sub.advanceBalance || 0);
    if (amountPaid > totalNeedWithOldDue) {
      nextAdvance += amountPaid - totalNeedWithOldDue;
      nextDue = 0;
    }

    const todayIso = getBstDateIso();
    const baseExpiry =
      sub.expiryDate && sub.expiryDate >= todayIso ? sub.expiryDate : todayIso;
    const nextExpiry = addMonthsToDateIso(
      baseExpiry,
      months,
      sub.billingCycle === 'monthly_fixed' ? sub.billingDay : undefined
    );

    const invStatus: BillingInvoice['status'] =
      amountPaid >= totalPackageBill
        ? 'paid'
        : amountPaid > 0
          ? 'partial'
          : 'unpaid';

    const invoice: BillingInvoice = {
      id: crypto.randomBytes(5).toString('hex'),
      invoiceNo,
      subscriberId: sub.id,
      customerCode: sub.customerCode,
      customerName: sub.name,
      username: sub.username,
      phoneNumber: sub.phoneNumber,
      zone: sub.zone,
      packageName: sub.packageName,
      billingMonth,
      packageFee: totalPackageBill,
      previousDue: Math.max(0, sub.dueAmount || 0),
      discount: sub.discount * months,
      vatAmount: 0,
      totalAmount: totalPackageBill,
      paidAmount: Math.min(amountPaid, totalNeedWithOldDue),
      balanceDue: Math.max(0, totalPackageBill - amountPaid),
      status: invStatus,
      dueDate: todayIso,
      paidAt: nowIso,
      paymentMethod: method,
      collectorName,
      ...(params.trxId?.trim() ? { trxId: params.trxId.trim() } : {}),
      ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    // Also mark any older unpaid/partial invoices settled if payment covered old due
    let remainingToSettleOld = Math.max(0, amountPaid - totalPackageBill);
    const updatedInvoices = this.invoices.map((oldInv) => {
      if (
        remainingToSettleOld <= 0 ||
        oldInv.subscriberId !== sub.id ||
        oldInv.status === 'paid' ||
        oldInv.status === 'void'
      ) {
        return oldInv;
      }
      const applyAmt = Math.min(remainingToSettleOld, oldInv.balanceDue);
      remainingToSettleOld -= applyAmt;
      const newBal = Math.max(0, oldInv.balanceDue - applyAmt);
      return {
        ...oldInv,
        paidAmount: oldInv.paidAmount + applyAmt,
        balanceDue: newBal,
        status: newBal === 0 ? ('paid' as const) : ('partial' as const),
        paidAt: nowIso,
        paymentMethod: method,
        collectorName,
        updatedAt: nowIso,
      };
    });

    const updatedSub: BillingSubscriber = {
      ...sub,
      expiryDate: nextExpiry,
      status: 'active',
      dueAmount: nextDue,
      advanceBalance: nextAdvance,
      lastPaidAt: nowIso,
      updatedAt: nowIso,
    };

    this.invoices = saveBillingInvoices(this.tenantUid, [
      invoice,
      ...updatedInvoices,
    ]);
    this.subscribers = saveBillingSubscribers(
      this.tenantUid,
      this.subscribers.map((s) => (s.id === sub.id ? updatedSub : s))
    );

    let mikrotikMessage: string | undefined;
    const mk = this.cb.getMikrotikConfig(sub.routerId, sub.zone);
    if (mk.enabled && sub.connectionType === 'pppoe') {
      try {
        if (sub.mikrotikProfile) {
          await changeMikrotikPppoeProfile(mk, sub.username, sub.mikrotikProfile).catch(
            () => null
          );
        }
        const res = await setMikrotikSecretDisabled(mk, sub.username, false);
        mikrotikMessage = res.message;
      } catch (err) {
        mikrotikMessage = `Renewed in billing, MikroTik note: ${
          err instanceof Error ? err.message : String(err)
        }`;
      }
    }

    this.persistAndNotify(true);
    return {
      subscriber: updatedSub,
      invoice,
      ...(mikrotikMessage ? { mikrotikMessage } : {}),
      ...(resellerTx ? { resellerTx } : {}),
    };
  }

  async collectInvoicePayment(
    invoiceId: string,
    params: {
      amount: number;
      method: BillingPaymentMethod;
      collectorName: string;
      resellerUid?: string;
      trxId?: string;
      notes?: string;
    }
  ): Promise<{
    invoice: BillingInvoice;
    subscriber?: BillingSubscriber;
    mikrotikMessage?: string;
  }> {
    const inv = this.invoices.find((i) => i.id === invoiceId);
    if (!inv) throw new Error('Invoice not found.');
    if (inv.status === 'void') throw new Error('Cannot collect payment for a void invoice.');

    const payAmount = Math.round(Number(params.amount) || 0);
    if (payAmount <= 0) throw new Error('Payment amount must be greater than 0.');

    const sub = this.subscribers.find((s) => s.id === inv.subscriberId);
    if (params.resellerUid && sub) {
      this.chargeResellerForRenewal({
        resellerUid: params.resellerUid,
        subscriber: sub,
        retailAmount: payAmount,
        months: 1,
        invoiceNo: inv.invoiceNo,
        performedBy: params.collectorName,
      });
    }

    const nowIso = new Date().toISOString();
    const newPaid = inv.paidAmount + payAmount;
    const newBal = Math.max(0, inv.totalAmount - newPaid);
    const newStatus: BillingInvoice['status'] = newBal === 0 ? 'paid' : 'partial';

    const updatedInv: BillingInvoice = {
      ...inv,
      paidAmount: newPaid,
      balanceDue: newBal,
      status: newStatus,
      paidAt: nowIso,
      paymentMethod: params.method,
      collectorName: params.collectorName,
      ...(params.trxId?.trim() ? { trxId: params.trxId.trim() } : {}),
      ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
      updatedAt: nowIso,
    };

    this.invoices = saveBillingInvoices(
      this.tenantUid,
      this.invoices.map((i) => (i.id === invoiceId ? updatedInv : i))
    );

    let updatedSub: BillingSubscriber | undefined;
    let mikrotikMessage: string | undefined;

    if (sub) {
      const todayIso = getBstDateIso();
      const nextDue = Math.max(0, (sub.dueAmount || 0) - payAmount);
      const excessAdvance =
        payAmount > (sub.dueAmount || 0) ? payAmount - (sub.dueAmount || 0) : 0;
      const shouldExtendExpiry =
        newStatus === 'paid' && (!sub.expiryDate || sub.expiryDate <= todayIso);
      const nextExpiry = shouldExtendExpiry
        ? addMonthsToDateIso(
            todayIso,
            1,
            sub.billingCycle === 'monthly_fixed' ? sub.billingDay : undefined
          )
        : sub.expiryDate;

      updatedSub = {
        ...sub,
        dueAmount: nextDue,
        advanceBalance: (sub.advanceBalance || 0) + excessAdvance,
        expiryDate: nextExpiry,
        status: newStatus === 'paid' ? 'active' : sub.status,
        lastPaidAt: nowIso,
        updatedAt: nowIso,
      };
      this.subscribers = saveBillingSubscribers(
        this.tenantUid,
        this.subscribers.map((s) => (s.id === sub.id ? updatedSub! : s))
      );

      const mk = this.cb.getMikrotikConfig(sub.routerId, sub.zone);
      if (
        newStatus === 'paid' &&
        this.settings.autoReconnectOnInvoicePay &&
        mk.enabled &&
        sub.connectionType === 'pppoe'
      ) {
        try {
          if (sub.mikrotikProfile) {
            await changeMikrotikPppoeProfile(mk, sub.username, sub.mikrotikProfile).catch(
              () => null
            );
          }
          const res = await setMikrotikSecretDisabled(mk, sub.username, false);
          mikrotikMessage = res.message;
        } catch (err) {
          mikrotikMessage = err instanceof Error ? err.message : String(err);
        }
      }
    }

    this.persistAndNotify(true);
    return {
      invoice: updatedInv,
      ...(updatedSub ? { subscriber: updatedSub } : {}),
      ...(mikrotikMessage ? { mikrotikMessage } : {}),
    };
  }

  voidInvoice(invoiceId: string): BillingInvoice[] {
    const target = this.invoices.find((i) => i.id === invoiceId);
    if (!target) throw new Error('Invoice not found.');
    if (target.status === 'paid') {
      throw new Error('Cannot void a paid invoice.');
    }
    this.invoices = saveBillingInvoices(
      this.tenantUid,
      this.invoices.map((i) =>
        i.id === invoiceId
          ? { ...i, status: 'void', balanceDue: 0, updatedAt: new Date().toISOString() }
          : i
      )
    );
    if (target.balanceDue > 0) {
      this.subscribers = saveBillingSubscribers(
        this.tenantUid,
        this.subscribers.map((s) =>
          s.id === target.subscriberId
            ? { ...s, dueAmount: Math.max(0, s.dueAmount - target.balanceDue) }
            : s
        )
      );
    }
    this.persistAndNotify(true);
    return this.invoices;
  }

  /**
   * Called automatically when bKash/Nagad/Rocket payment is verified by SMS matcher or admin.
   */
  async reconcileVerifiedMobilePayment(params: {
    username?: string;
    phoneNumber?: string;
    amount?: number | null;
    provider: string;
    trxId: string;
    invoiceId?: string;
  }): Promise<void> {
    const sub =
      (params.username ? this.findSubscriberByHint(params.username) : undefined) ||
      (params.phoneNumber ? this.findSubscriberByHint(params.phoneNumber) : undefined);
    if (!sub) return;

    const method: BillingPaymentMethod =
      params.provider === 'nagad'
        ? 'nagad'
        : params.provider === 'rocket'
          ? 'rocket'
          : 'bkash';

    const openInv =
      (params.invoiceId
        ? this.invoices.find(
            (i) =>
              i.id === params.invoiceId &&
              (i.status === 'unpaid' || i.status === 'partial')
          )
        : undefined) ||
      this.invoices.find(
        (i) =>
          i.subscriberId === sub.id &&
          (i.status === 'unpaid' || i.status === 'partial')
      );

    const paidAmt =
      typeof params.amount === 'number' && params.amount > 0
        ? Math.round(params.amount)
        : openInv?.balanceDue || Math.max(0, sub.monthlyFee - sub.discount);

    if (openInv) {
      await this.collectInvoicePayment(openInv.id, {
        amount: paidAmt,
        method,
        collectorName: 'Auto MFS Verify',
        trxId: params.trxId,
      });
    } else {
      await this.renewSubscriber(sub.id, {
        months: 1,
        amountPaid: paidAmt,
        method,
        collectorName: 'Auto MFS Verify',
        trxId: params.trxId,
      });
    }
  }

  // ==========================================
  // Accounting Ledger (Expenses & Other Income)
  // ==========================================
  listLedger(monthKey?: string): BillingLedgerEntry[] {
    if (!monthKey || monthKey === 'all') return this.ledger;
    return this.ledger.filter((e) => e.date.startsWith(monthKey));
  }

  addLedgerEntry(input: {
    kind: 'income' | 'expense';
    category: string;
    title: string;
    amount: number;
    method: 'cash' | 'bkash' | 'nagad' | 'rocket' | 'bank';
    date?: string;
    referenceNo?: string;
    subscriberId?: string;
    invoiceId?: string;
    recordedBy: string;
    notes?: string;
  }): BillingLedgerEntry[] {
    const cleanTitle = String(input.title || '').trim().slice(0, 140);
    const amount = Math.round(Number(input.amount) || 0);
    if (!cleanTitle || amount <= 0) {
      throw new Error('Title and positive amount are required.');
    }
    const entry: BillingLedgerEntry = {
      id: crypto.randomBytes(5).toString('hex'),
      kind: input.kind === 'income' ? 'income' : 'expense',
      category: String(input.category || 'other').trim().slice(0, 40),
      title: cleanTitle,
      amount,
      method: input.method || 'cash',
      date:
        input.date && /^\d{4}-\d{2}-\d{2}$/.test(input.date)
          ? input.date
          : getBstDateIso(),
      ...(input.referenceNo?.trim()
        ? { referenceNo: input.referenceNo.trim().slice(0, 60) }
        : {}),
      ...(input.subscriberId ? { subscriberId: input.subscriberId } : {}),
      ...(input.invoiceId ? { invoiceId: input.invoiceId } : {}),
      recordedBy: input.recordedBy || 'Staff',
      ...(input.notes?.trim() ? { notes: input.notes.trim().slice(0, 240) } : {}),
      createdAt: new Date().toISOString(),
    };
    this.ledger = saveBillingLedger(this.tenantUid, [entry, ...this.ledger]);
    this.cb.onChanged();
    return this.ledger;
  }

  deleteLedgerEntry(id: string): BillingLedgerEntry[] {
    this.ledger = saveBillingLedger(
      this.tenantUid,
      this.ledger.filter((e) => e.id !== id)
    );
    this.cb.onChanged();
    return this.ledger;
  }

  // ==========================================
  // Automated Daily Cycle Scheduler
  // ==========================================
  async runCycleSchedulerTick(force = false): Promise<{
    suspendedCount: number;
    expiredMarkedCount: number;
    invoicesGenerated: number;
  }> {
    const nowMs = Date.now();
    if (!force && nowMs - this.lastCycleCheckMs < 15 * 60_000) {
      return { suspendedCount: 0, expiredMarkedCount: 0, invoicesGenerated: 0 };
    }
    this.lastCycleCheckMs = nowMs;
    if (this.subscribers.length === 0) {
      return { suspendedCount: 0, expiredMarkedCount: 0, invoicesGenerated: 0 };
    }

    const todayIso = getBstDateIso();
    const monthKey = todayIso.slice(0, 7);
    const dayOfMonth = Number(todayIso.slice(8, 10));

    // 1. Mark overdue active subscribers as expired or auto-suspend past grace period
    let changed = false;
    let suspendedCount = 0;
    let expiredMarkedCount = 0;

    const nextSubs: BillingSubscriber[] = [];
    for (const sub of this.subscribers) {
      if (
        (sub.status === 'active' || (force && sub.status === 'expired')) &&
        sub.expiryDate &&
        sub.expiryDate < todayIso
      ) {
        const daysPast = -(computeDaysUntilExpiry(sub.expiryDate) ?? 0);
        const pkg = sub.packageId
          ? this.packages.find((p) => p.id === sub.packageId)
          : undefined;
        const grace = pkg?.graceDays ?? this.settings.defaultGraceDays;

        if (this.settings.autoSuspendExpired && daysPast > grace) {
          changed = true;
          suspendedCount++;
          nextSubs.push({
            ...sub,
            status: 'suspended',
            updatedAt: new Date().toISOString(),
          });
          const mk = this.cb.getMikrotikConfig(sub.routerId, sub.zone);
          if (mk.enabled && sub.connectionType === 'pppoe') {
            if (this.settings.expiredMikrotikProfile) {
              void changeMikrotikPppoeProfile(
                mk,
                sub.username,
                this.settings.expiredMikrotikProfile
              ).catch(() => {});
            } else {
              void setMikrotikSecretDisabled(mk, sub.username, true).catch(() => {});
            }
          }
          this.cb.log(
            'warn',
            `Auto-suspended ${sub.username} (${daysPast} days past expiry ${sub.expiryDate})`
          );
          continue;
        }

        if (sub.status === 'active') {
          changed = true;
          expiredMarkedCount++;
          nextSubs.push({
            ...sub,
            status: 'expired',
            updatedAt: new Date().toISOString(),
          });
          continue;
        }
      }
      nextSubs.push(sub);
    }

    if (changed) {
      this.subscribers = saveBillingSubscribers(this.tenantUid, nextSubs);
      this.persistAndNotify(true);
    }

    let invoicesGenerated = 0;
    // 2. Auto-generate monthly bills on configured billing day (or when forced if auto-gen enabled)
    if (
      this.settings.autoGenerateMonthlyBills &&
      dayOfMonth >= this.settings.defaultBillingDay &&
      (force || this.lastAutoMonthGenerated !== monthKey)
    ) {
      this.lastAutoMonthGenerated = monthKey;
      const result = await this.generateMonthlyInvoices({
        billingMonth: monthKey,
        sendNotifications: true,
      });
      invoicesGenerated = result.createdCount;
      if (result.createdCount > 0) {
        this.cb.log(
          'info',
          `Auto-generated ${result.createdCount} monthly invoice(s) for ${monthKey} (${result.autoSettledFromAdvance} settled from advance balance).`
        );
      }
    }

    return { suspendedCount, expiredMarkedCount, invoicesGenerated };
  }

  // ==========================================
  // Excel Exports (Subscribers / BTRC / Collection)
  // ==========================================
  async exportSubscribersWorkbook(zoneFilter?: string): Promise<Buffer> {
    const subs = this.getScopedSubscribers(zoneFilter);
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('ISP Subscribers');
    sheet.columns = [
      { header: 'Customer Code', key: 'customerCode', width: 15 },
      { header: 'Subscriber Name', key: 'name', width: 24 },
      { header: 'PPPoE Username', key: 'username', width: 18 },
      { header: 'Mobile Phone', key: 'phoneNumber', width: 16 },
      { header: 'Zone / Area', key: 'zone', width: 16 },
      { header: 'Address', key: 'address', width: 28 },
      { header: 'NID', key: 'nid', width: 18 },
      { header: 'Package', key: 'packageName', width: 18 },
      { header: 'Monthly Fee (BDT)', key: 'monthlyFee', width: 16 },
      { header: 'Discount (BDT)', key: 'discount', width: 14 },
      { header: 'Due Balance (BDT)', key: 'dueAmount', width: 16 },
      { header: 'Advance (BDT)', key: 'advanceBalance', width: 14 },
      { header: 'Expiry Date', key: 'expiryDate', width: 14 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'IP Address', key: 'ipAddress', width: 16 },
      { header: 'MAC Address', key: 'macAddress', width: 18 },
      { header: 'ONU Serial', key: 'onuSerial', width: 18 },
      { header: 'OLT Port', key: 'oltPort', width: 14 },
    ];
    for (const s of subs) {
      sheet.addRow(s);
    }
    sheet.getRow(1).font = { bold: true };
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }

  async exportCollectionWorkbook(
    monthKey?: string,
    zoneFilter?: string
  ): Promise<Buffer> {
    const invs = this.listInvoices({ month: monthKey, resellerZone: zoneFilter });
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Invoices & Collection');
    sheet.columns = [
      { header: 'Invoice No', key: 'invoiceNo', width: 18 },
      { header: 'Month', key: 'billingMonth', width: 12 },
      { header: 'Customer Code', key: 'customerCode', width: 14 },
      { header: 'Subscriber Name', key: 'customerName', width: 24 },
      { header: 'Username', key: 'username', width: 16 },
      { header: 'Phone', key: 'phoneNumber', width: 15 },
      { header: 'Zone', key: 'zone', width: 14 },
      { header: 'Package', key: 'packageName', width: 16 },
      { header: 'Total (BDT)', key: 'totalAmount', width: 13 },
      { header: 'Paid (BDT)', key: 'paidAmount', width: 13 },
      { header: 'Balance Due (BDT)', key: 'balanceDue', width: 16 },
      { header: 'Status', key: 'status', width: 12 },
      { header: 'Method', key: 'paymentMethod', width: 14 },
      { header: 'Collector', key: 'collectorName', width: 18 },
      { header: 'TrxID', key: 'trxId', width: 18 },
      { header: 'Paid At', key: 'paidAt', width: 22 },
    ];
    for (const inv of invs) {
      sheet.addRow(inv);
    }
    sheet.getRow(1).font = { bold: true };
    const buf = await wb.xlsx.writeBuffer();
    return Buffer.from(buf);
  }
}
