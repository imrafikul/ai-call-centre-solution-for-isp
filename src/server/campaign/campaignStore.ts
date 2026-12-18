import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import type { CampaignMode, CampaignState } from '../../shared/types.ts';
import { getTenantDir } from '../config/store.ts';
import {
  DEFAULT_CAMPAIGN_SCHEDULE,
  sanitizeCampaignSchedule,
} from './scheduleHelper.ts';

export const CAMPAIGN_MODE_TEMPLATES: Record<CampaignMode, string> = {
  billing_reminder:
    'Politely greet the customer in Bengali (or English if they speak English) in 1-2 short sentences, mention their username and expiry/bill status, kindly remind them to pay, and immediately say a brief goodbye once they respond so the entire call finishes within 1 minute without dragging on.',
  package_upgrade:
    'Politely greet the customer in Bengali (or English), thank them for being a valued internet customer, briefly share our faster speed upgrade offer at a small extra monthly cost, ask if they would like our sales team to upgrade their line, and wrap up politely within 1 minute.',
  winback:
    'Warmly greet the previous customer in Bengali (or English), let them know we miss having them on our network, mention we have a special reconnection discount with free line checkup, ask if they want to reconnect, and finish politely within 1 minute.',
  feedback_survey:
    'Politely greet the customer in Bengali (or English), ask in 1 short sentence if their internet speed and connection quality have been good lately, thank them for their feedback (log a complaint if they report any issue), and say a brief goodbye within 1 minute.',
  left_exit_review:
    'Warmly greet the former customer in Bengali (or English if they speak English), introduce yourself from our ISP team, politely ask why they left/discontinued our internet service, ask for an honest 1 to 5 rating/review of our speed & support, and ask if they would consider reconnecting with a special return offer. Capture leftReason, reviewScore, reviewFeedback, and reconnectInterest via record_billing_outcome, then say a brief thank-you goodbye within 1 minute.',
};

export const DEFAULT_REMINDER_TEMPLATE = CAMPAIGN_MODE_TEMPLATES.billing_reminder;

const VALID_MODES = new Set<CampaignMode>([
  'billing_reminder',
  'package_upgrade',
  'winback',
  'feedback_survey',
  'left_exit_review',
]);

export function sanitizeCampaignMode(
  raw: unknown,
  fallback: CampaignMode = 'billing_reminder'
): CampaignMode {
  return typeof raw === 'string' && VALID_MODES.has(raw as CampaignMode)
    ? (raw as CampaignMode)
    : fallback;
}

function getCampaignPath(uid: string): string {
  return path.join(getTenantDir(uid), 'campaign.json');
}

export function getDefaultCampaign(): CampaignState {
  return {
    id: crypto.randomBytes(6).toString('hex'),
    name: 'Bill Payment Reminder Campaign',
    campaignMode: 'billing_reminder',
    status: 'idle',
    delayBetweenCallsSec: 5,
    ringTimeoutSec: 28,
    maxRetries: 2,
    retryDelayMin: 30,
    reminderTemplate: DEFAULT_REMINDER_TEMPLATE,
    schedule: { ...DEFAULT_CAMPAIGN_SCHEDULE },
    googleSheetUrl: null,
    lastSheetSyncAt: null,
    uploadedSheetName: null,
    uploadedAt: null,
    holdReason: null,
    currentContactId: null,
    contacts: [],
    updatedAt: new Date().toISOString(),
  };
}

export function loadCampaign(uid: string): CampaignState {
  const fallback = getDefaultCampaign();
  const campaignPath = getCampaignPath(uid);
  if (!fs.existsSync(campaignPath)) {
    return fallback;
  }
  try {
    const raw = fs.readFileSync(campaignPath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<CampaignState>;
    const contacts = Array.isArray(parsed.contacts)
      ? parsed.contacts.map((c) => ({
          ...c,
          status:
            c.status === 'dialing' ||
            c.status === 'ringing' ||
            c.status === 'answered'
              ? ('pending' as const)
              : c.status,
        }))
      : [];

    const schedule = sanitizeCampaignSchedule(
      parsed.schedule,
      DEFAULT_CAMPAIGN_SCHEDULE
    );

    let restoredStatus: CampaignState['status'] = parsed.status || 'idle';
    if (restoredStatus === 'running') {
      restoredStatus = schedule.enabled ? 'scheduled_hold' : 'paused';
    }

    return {
      ...fallback,
      ...parsed,
      campaignMode: sanitizeCampaignMode(parsed.campaignMode, 'billing_reminder'),
      status: restoredStatus,
      schedule,
      maxRetries: Math.max(0, Math.min(5, Math.round(Number(parsed.maxRetries ?? 2)))),
      retryDelayMin: Math.max(
        5,
        Math.min(240, Math.round(Number(parsed.retryDelayMin ?? 30)))
      ),
      googleSheetUrl:
        typeof parsed.googleSheetUrl === 'string' &&
        parsed.googleSheetUrl.trim()
          ? parsed.googleSheetUrl.trim()
          : null,
      lastSheetSyncAt:
        typeof parsed.lastSheetSyncAt === 'string' &&
        parsed.lastSheetSyncAt.trim()
          ? parsed.lastSheetSyncAt.trim()
          : null,
      uploadedSheetName:
        typeof parsed.uploadedSheetName === 'string' &&
        parsed.uploadedSheetName.trim()
          ? parsed.uploadedSheetName.trim()
          : null,
      uploadedAt:
        typeof parsed.uploadedAt === 'string' && parsed.uploadedAt.trim()
          ? parsed.uploadedAt.trim()
          : null,
      holdReason:
        restoredStatus === 'scheduled_hold' &&
        typeof parsed.holdReason === 'string'
          ? parsed.holdReason
          : null,
      currentContactId: null,
      delayBetweenCallsSec: Math.max(
        2,
        Math.min(120, Number(parsed.delayBetweenCallsSec || 5))
      ),
      ringTimeoutSec: Math.max(
        10,
        Math.min(60, Number(parsed.ringTimeoutSec || 28))
      ),
      reminderTemplate:
        typeof parsed.reminderTemplate === 'string' &&
        parsed.reminderTemplate.trim()
          ? parsed.reminderTemplate
          : DEFAULT_REMINDER_TEMPLATE,
      contacts,
    };
  } catch {
    return fallback;
  }
}

export function saveCampaign(
  uid: string,
  campaign: CampaignState
): CampaignState {
  const campaignPath = getCampaignPath(uid);
  const next: CampaignState = {
    ...campaign,
    campaignMode: sanitizeCampaignMode(campaign.campaignMode, 'billing_reminder'),
    maxRetries: Math.max(0, Math.min(5, Math.round(Number(campaign.maxRetries ?? 2)))),
    retryDelayMin: Math.max(
      5,
      Math.min(240, Math.round(Number(campaign.retryDelayMin ?? 30)))
    ),
    schedule: sanitizeCampaignSchedule(
      campaign.schedule,
      DEFAULT_CAMPAIGN_SCHEDULE
    ),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(campaignPath, JSON.stringify(next, null, 2), {
    mode: 0o600,
  });
  return next;
}
