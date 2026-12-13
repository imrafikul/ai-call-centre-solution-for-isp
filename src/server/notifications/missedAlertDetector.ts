import { ThinkingLevel, Type } from '@google/genai';
import type { TranscriptEntry } from '../../shared/types.ts';
import {
  getCachedStandardAiClient,
  orderCandidateKeys,
  reportKeyFailure,
  reportKeySuccess,
  type CandidateGeminiKey,
} from '../ai/GeminiKeyPool.ts';
import type { ReportedComplaintPayload } from '../ai/GeminiLiveBridge.ts';

const AGENT_PROMISE_REGEX =
  /সেলস\s*টিম|সাপোর্ট\s*টিম|টিমের\s*কাছে|টিমকে\s*জান|কল\s*করবে|যোগাযোগ\s*করবে|কলব্যাক|টেকনিশিয়ান|পাঠিয়ে\s*দিচ্ছি|পাঠাচ্ছি|জানিয়ে\s*দিচ্ছি|নম্বর.{0,24}দিচ্ছি|নাম্বার.{0,24}দিচ্ছি|sales\s*team|support\s*team|call\s*(you\s*)?back|callback|will\s*contact\s*you|forward(ing|ed)?\s*(your\s*)?(number|details|info)|notify\s*(our\s*)?team|technician/i;

const CALLER_ACTION_REGEX =
  /নতুন\s*লাইন|নতুন\s*সংযোগ|কানেকশন\s*নি|ম্যাক\s*রিসেলার|রিসেলার|কমপ্লেইন|অভিযোগ|লাল\s*বাতি|নেট\s*চলছে\s*না|নেট\s*নাই|ইন্টারনেট\s*নাই|স্লো|ব্যান্ডউইথ|কল\s*দিতে\s*বলেন|কল\s*করতে\s*বলেন|new\s*connection|reseller|complaint|red\s*light|no\s*internet|slow\s*internet|call\s*me\s*back/i;

function mergeSpokenTurns(
  transcript: TranscriptEntry[]
): Array<{ speaker: 'caller' | 'agent'; text: string }> {
  const merged: Array<{ speaker: 'caller' | 'agent'; text: string }> = [];
  for (const entry of transcript) {
    if (entry.speaker !== 'caller' && entry.speaker !== 'agent') continue;
    const text = entry.text.trim();
    if (!text) continue;
    const prev = merged[merged.length - 1];
    if (prev && prev.speaker === entry.speaker) {
      prev.text = `${prev.text} ${text}`.trim();
    } else {
      merged.push({ speaker: entry.speaker, text });
    }
  }
  return merged;
}

function inferFallbackCategory(combinedText: string): string {
  if (/ম্যাক\s*রিসেলার|রিসেলার|reseller/i.test(combinedText)) {
    return 'reseller_inquiry';
  }
  if (/সেলস|নতুন\s*লাইন|নতুন\s*সংযোগ|কানেকশন|sales|new\s*connection/i.test(combinedText)) {
    return 'sales_lead';
  }
  if (/কমপ্লেইন|অভিযোগ|লাল\s*বাতি|নেট\s*চলছে\s*না|নেট\s*নাই|টেকনিশিয়ান|complaint|red\s*light|outage/i.test(combinedText)) {
    return 'technical_support';
  }
  return 'callback_request';
}

function extractPhoneFromText(text: string): string | undefined {
  const match = text.match(/(?:\+?88)?01[3-9]\d{8}/);
  return match ? match[0] : undefined;
}

/**
 * Post-call safety net: if the live voice session ended without invoking
 * `notify_team_telegram` or `report_customer_complaint`, inspect the transcript
 * for missed sales leads, callback promises, or complaints and extract a clean
 * Telegram alert so no customer lead or complaint is ever dropped.
 */
export async function detectMissedTelegramAlert(params: {
  callerNumber: string;
  transcript: TranscriptEntry[];
  keyPool: CandidateGeminiKey[];
}): Promise<ReportedComplaintPayload | null> {
  const turns = mergeSpokenTurns(params.transcript);
  const callerTurns = turns.filter((t) => t.speaker === 'caller');
  const agentTurns = turns.filter((t) => t.speaker === 'agent');

  // Skip silent/unanswered/greeting-only calls
  if (callerTurns.length === 0 || turns.length < 2) {
    return null;
  }

  const agentText = agentTurns.map((t) => t.text).join(' ');
  const callerText = callerTurns.map((t) => t.text).join(' ');
  const agentPromisedTeamFollowUp = AGENT_PROMISE_REGEX.test(agentText);
  const callerRequestedAction = CALLER_ACTION_REGEX.test(callerText);

  if (!agentPromisedTeamFollowUp && !callerRequestedAction) {
    return null;
  }

  const dialogue = turns
    .slice(-16)
    .map((t) => `${t.speaker === 'caller' ? 'Caller' : 'Agent'}: ${t.text}`)
    .join('\n')
    .slice(0, 3500);

  const candidates = orderCandidateKeys(params.keyPool, undefined, {
    rotateHealthy: true,
  }).slice(0, 2);

  for (const candidate of candidates) {
    try {
      const ai = getCachedStandardAiClient(candidate.apiKey);
      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: `Caller ID: ${params.callerNumber}\n\nCall Transcript:\n${dialogue}`,
        config: {
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          systemInstruction:
            'Analyze this phone call transcript. Set shouldNotify=true if: (1) the Agent promised to forward the caller number/details to the sales/support/technical team or promised a callback, OR (2) the Caller requested a new connection, sales lead, reseller/corporate inquiry, callback, or reported an unresolved internet/billing complaint. Set shouldNotify=false ONLY if it was a routine answered question with no follow-up or lead needed. Write summary concisely in clear Bengali or English including key customer details.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              shouldNotify: { type: Type.BOOLEAN },
              category: {
                type: Type.STRING,
                description:
                  'One of: sales_lead, new_connection, reseller_inquiry, callback_request, technical_support, billing_followup, service_outage, complaint',
              },
              severity: {
                type: Type.STRING,
                description: 'One of: low, medium, high, urgent',
              },
              customerName: { type: Type.STRING },
              phoneNumber: { type: Type.STRING },
              address: { type: Type.STRING },
              summary: { type: Type.STRING },
            },
            required: ['shouldNotify', 'category', 'severity', 'summary'],
          },
        },
      });

      reportKeySuccess(candidate.keyHash);
      const rawText = (response.text || '').trim();
      if (!rawText) continue;

      const parsed = JSON.parse(rawText) as {
        shouldNotify?: boolean;
        category?: string;
        severity?: string;
        customerName?: string;
        phoneNumber?: string;
        address?: string;
        summary?: string;
      };

      if (!parsed.shouldNotify && !agentPromisedTeamFollowUp) {
        return null;
      }

      const rawSev = (parsed.severity || 'high').toLowerCase().trim();
      const severity: 'low' | 'medium' | 'high' | 'urgent' =
        rawSev === 'low' ||
        rawSev === 'medium' ||
        rawSev === 'urgent'
          ? rawSev
          : 'high';

      return {
        category:
          (parsed.category && parsed.category.trim()) ||
          inferFallbackCategory(`${callerText} ${agentText}`),
        severity,
        customerName: parsed.customerName?.trim() || undefined,
        phoneNumber:
          parsed.phoneNumber?.trim() || extractPhoneFromText(callerText),
        address: parsed.address?.trim() || undefined,
        summary:
          parsed.summary?.trim() ||
          `Auto-captured follow-up needed: ${callerTurns.map((t) => t.text).join(' / ').slice(0, 320)}`,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reportKeyFailure(candidate.keyHash, msg);
    }
  }

  // Deterministic fallback if the AI explicitly promised a team callback/handoff
  if (agentPromisedTeamFollowUp) {
    const combined = `${callerText} ${agentText}`;
    const lastCaller = callerTurns
      .slice(-3)
      .map((t) => t.text)
      .join(' | ')
      .slice(0, 350);
    return {
      category: inferFallbackCategory(combined),
      severity: 'high',
      phoneNumber: extractPhoneFromText(callerText),
      summary: `AI promised team follow-up / callback. Caller said: "${lastCaller}"`,
    };
  }

  return null;
}
