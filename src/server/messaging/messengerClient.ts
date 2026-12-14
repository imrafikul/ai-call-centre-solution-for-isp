import crypto from 'crypto';

const META_GRAPH_BASE = 'https://graph.facebook.com/v21.0';

export function verifyMessengerVerifyToken(
  provided: string,
  expected: string
): boolean {
  const a = String(provided || '').trim();
  const b = String(expected || '').trim();
  if (!a || !b) return false;
  const hashA = crypto.createHash('sha256').update(a).digest();
  const hashB = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyMessengerSignature(
  rawBody: Buffer,
  signatureHeader: string,
  appSecret: string
): boolean {
  const cleanSecret = String(appSecret || '').trim();
  const cleanHeader = String(signatureHeader || '').trim();
  if (!cleanSecret || !cleanHeader.startsWith('sha256=')) {
    return false;
  }
  const providedHex = cleanHeader.slice(7).trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(providedHex)) {
    return false;
  }
  const expectedHex = crypto
    .createHmac('sha256', cleanSecret)
    .update(rawBody)
    .digest('hex');

  const providedBuf = Buffer.from(providedHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(providedBuf, expectedBuf);
}

function splitMessengerText(text: string, maxLen = 1900): string[] {
  const clean = String(text || '').trim();
  if (!clean) return [];
  if (clean.length <= maxLen) return [clean];
  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < maxLen * 0.4) {
      splitIdx = remaining.lastIndexOf(' ', maxLen);
    }
    if (splitIdx < maxLen * 0.4) {
      splitIdx = maxLen;
    }
    chunks.push(remaining.slice(0, splitIdx).trim());
    remaining = remaining.slice(splitIdx).trim();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

export async function sendMessengerTextMessage(
  pageAccessToken: string,
  recipientPsid: string,
  text: string
): Promise<{ messageId?: string }> {
  const token = String(pageAccessToken || '').trim();
  const psid = String(recipientPsid || '').trim();
  if (!token) {
    throw new Error('Facebook Messenger Page Access Token is not configured.');
  }
  if (!/^[0-9]{4,40}$/.test(psid)) {
    throw new Error('Invalid Messenger recipient PSID.');
  }

  const chunks = splitMessengerText(text, 1900);
  if (chunks.length === 0) {
    throw new Error('Message text is empty.');
  }

  let lastMessageId: string | undefined;
  for (const chunk of chunks) {
    const res = await fetch(`${META_GRAPH_BASE}/me/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        messaging_type: 'RESPONSE',
        recipient: { id: psid },
        message: { text: chunk },
      }),
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Messenger Send API returned HTTP ${res.status}${
          errText ? `: ${errText.slice(0, 180)}` : ''
        }`
      );
    }
    const data = (await res.json().catch(() => ({}))) as {
      message_id?: string;
    };
    if (data.message_id) {
      lastMessageId = data.message_id;
    }
  }

  return { messageId: lastMessageId };
}

export async function fetchMessengerSenderProfile(
  pageAccessToken: string,
  psid: string
): Promise<string | null> {
  const token = String(pageAccessToken || '').trim();
  const cleanPsid = String(psid || '').trim();
  if (!token || !/^[0-9]{4,40}$/.test(cleanPsid)) {
    return null;
  }
  try {
    const res = await fetch(
      `${META_GRAPH_BASE}/${encodeURIComponent(cleanPsid)}?fields=name,first_name,last_name`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
        signal: AbortSignal.timeout(5000),
      }
    );
    if (!res.ok) return null;
    const data = (await res.json().catch(() => ({}))) as {
      name?: string;
      first_name?: string;
      last_name?: string;
    };
    const full =
      (typeof data.name === 'string' && data.name.trim()) ||
      [data.first_name, data.last_name].filter(Boolean).join(' ').trim();
    return full ? full.slice(0, 80) : null;
  } catch {
    return null;
  }
}
