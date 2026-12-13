import type { ServerUserAccountState } from './auth/authStore.ts';
import {
  assertValidTenantUid,
  claimLegacyRootDataForTenant,
  listExistingTenantUids,
  loadConfig,
} from './config/store.ts';
import { VoiceAgentManager } from './VoiceAgentManager.ts';

export class TenantManagerPool {
  private readonly managers = new Map<string, VoiceAgentManager>();

  getOrCreate(
    uid: string,
    accountState?: ServerUserAccountState | null
  ): VoiceAgentManager {
    const cleanUid = assertValidTenantUid(uid);
    let mgr = this.managers.get(cleanUid);
    if (!mgr) {
      mgr = new VoiceAgentManager(cleanUid);
      this.managers.set(cleanUid, mgr);
      void mgr.init().catch((err) => {
        console.error(
          `VoiceAgentManager background init error (${cleanUid}):`,
          err
        );
      });
    }
    if (accountState && accountState.uid === cleanUid) {
      mgr.setActiveTenant(accountState);
    }
    return mgr;
  }

  claimLegacyForBootstrapAdmin(adminUid: string): void {
    const cleanUid = assertValidTenantUid(adminUid);
    if (this.managers.has(cleanUid)) {
      return;
    }
    claimLegacyRootDataForTenant(cleanUid);
  }

  initExistingTenantsOnStartup(): void {
    const uids = listExistingTenantUids();
    for (const uid of uids) {
      try {
        const cfg = loadConfig(uid);
        if (cfg.autoRegister && cfg.sipDomain && cfg.sipUsername) {
          this.getOrCreate(uid);
        }
      } catch (err) {
        console.error(`Failed initializing tenant ${uid} on startup:`, err);
      }
    }
  }

  getRuntimeSummary(): {
    totalTenants: number;
    registeredTenants: number;
    activeCalls: number;
    activeSipCalls: number;
    runningCampaigns: number;
  } {
    let registeredTenants = 0;
    let activeCalls = 0;
    let activeSipCalls = 0;
    let runningCampaigns = 0;

    for (const mgr of this.managers.values()) {
      const activity = mgr.getActivitySummary();
      if (activity.sipRegistered) registeredTenants++;
      if (activity.hasActiveCall) activeCalls++;
      if (activity.hasActiveSipCall) activeSipCalls++;
      if (activity.campaignRunning) runningCampaigns++;
    }

    return {
      totalTenants: this.managers.size,
      registeredTenants,
      activeCalls,
      activeSipCalls,
      runningCampaigns,
    };
  }
}
