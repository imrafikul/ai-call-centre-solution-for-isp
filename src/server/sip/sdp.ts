export interface ParsedSdp {
  remoteIp: string;
  remotePort: number;
  codec: 'PCMU' | 'PCMA';
  payloadType: number;
  ptime: number;
  telephoneEventPt: number | null;
  mediaDirection?: 'sendrecv' | 'sendonly' | 'recvonly' | 'inactive';
}

export function parseSdp(sdpBody: string): ParsedSdp | null {
  const lines = sdpBody
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let sessionIp = '';
  let mediaIp = '';
  let mediaPort = 0;
  let formats: number[] = [];
  let ptime = 20;
  let mediaDirection: ParsedSdp['mediaDirection'];
  const rtpmap = new Map<number, string>();

  let inAudioSection = false;

  for (const line of lines) {
    const lower = line.toLowerCase();
    if (lower.startsWith('c=in ip4 ')) {
      const ip = line.slice('c=IN IP4 '.length).split('/')[0].trim();
      if (inAudioSection) {
        mediaIp = ip;
      } else {
        sessionIp = ip;
      }
    } else if (lower.startsWith('m=')) {
      if (lower.startsWith('m=audio ')) {
        inAudioSection = true;
        const parts = line.split(/\s+/);
        mediaPort = Number(parts[1]) || 0;
        formats = parts
          .slice(3)
          .map((p) => Number(p))
          .filter((n) => Number.isFinite(n));
      } else {
        inAudioSection = false;
      }
    } else if (inAudioSection && lower.startsWith('a=rtpmap:')) {
      const rest = line.slice('a=rtpmap:'.length);
      const spaceIdx = rest.indexOf(' ');
      if (spaceIdx > 0) {
        const pt = Number(rest.slice(0, spaceIdx));
        const codecInfo = rest.slice(spaceIdx + 1).toUpperCase();
        if (Number.isFinite(pt)) {
          rtpmap.set(pt, codecInfo);
        }
      }
    } else if (inAudioSection && lower.startsWith('a=ptime:')) {
      const parsedPtime = Number(line.slice('a=ptime:'.length));
      if (Number.isFinite(parsedPtime) && parsedPtime > 0) {
        ptime = parsedPtime;
      }
    } else if (
      lower === 'a=sendonly' ||
      lower === 'a=inactive' ||
      lower === 'a=recvonly' ||
      lower === 'a=sendrecv'
    ) {
      if (inAudioSection || !mediaDirection) {
        mediaDirection = lower.slice(2) as ParsedSdp['mediaDirection'];
      }
    }
  }

  const remoteIp = mediaIp || sessionIp;
  if (!remoteIp || (mediaPort === 0 && mediaDirection !== 'inactive')) {
    return null;
  }

  // Prefer PCMU (0) then PCMA (8), or match dynamic rtpmap
  let codec: 'PCMU' | 'PCMA' = 'PCMU';
  let payloadType = 0;
  let foundCodec = false;

  for (const pt of formats) {
    const desc = rtpmap.get(pt) || '';
    if (pt === 0 || desc.startsWith('PCMU/8000')) {
      codec = 'PCMU';
      payloadType = pt;
      foundCodec = true;
      break;
    }
    if (pt === 8 || desc.startsWith('PCMA/8000')) {
      codec = 'PCMA';
      payloadType = pt;
      foundCodec = true;
      break;
    }
  }

  if (!foundCodec && formats.includes(8)) {
    codec = 'PCMA';
    payloadType = 8;
  }

  let telephoneEventPt: number | null = null;
  for (const [pt, desc] of rtpmap.entries()) {
    if (desc.startsWith('TELEPHONE-EVENT/8000')) {
      telephoneEventPt = pt;
      break;
    }
  }

  return {
    remoteIp,
    remotePort: mediaPort,
    codec,
    payloadType,
    ptime,
    telephoneEventPt,
    ...(mediaDirection ? { mediaDirection } : {}),
  };
}

export function buildSdpAnswer(params: {
  advertisedIp: string;
  rtpPort: number;
  codec: 'PCMU' | 'PCMA';
  payloadType: number;
  telephoneEventPt: number | null;
  sessionId: string;
}): string {
  const {
    advertisedIp,
    rtpPort,
    codec,
    payloadType,
    telephoneEventPt,
    sessionId,
  } = params;

  const formats = telephoneEventPt !== null ? `${payloadType} ${telephoneEventPt}` : `${payloadType}`;
  const codecLine =
    codec === 'PCMU'
      ? `a=rtpmap:${payloadType} PCMU/8000`
      : `a=rtpmap:${payloadType} PCMA/8000`;

  const lines = [
    'v=0',
    `o=aisipagent ${sessionId} ${sessionId} IN IP4 ${advertisedIp}`,
    's=AI SIP Voice Agent',
    `c=IN IP4 ${advertisedIp}`,
    't=0 0',
    `m=audio ${rtpPort} RTP/AVP ${formats}`,
    codecLine,
  ];

  if (telephoneEventPt !== null) {
    lines.push(`a=rtpmap:${telephoneEventPt} telephone-event/8000`);
    lines.push(`a=fmtp:${telephoneEventPt} 0-16`);
  }

  lines.push('a=ptime:20');
  lines.push('a=sendrecv');

  return lines.join('\r\n') + '\r\n';
}

export function buildSdpOffer(params: {
  advertisedIp: string;
  rtpPort: number;
  sessionId: string;
}): string {
  const { advertisedIp, rtpPort, sessionId } = params;
  const lines = [
    'v=0',
    `o=aisipagent ${sessionId} ${sessionId} IN IP4 ${advertisedIp}`,
    's=AI SIP Voice Agent',
    `c=IN IP4 ${advertisedIp}`,
    't=0 0',
    `m=audio ${rtpPort} RTP/AVP 0 8 101`,
    'a=rtpmap:0 PCMU/8000',
    'a=rtpmap:8 PCMA/8000',
    'a=rtpmap:101 telephone-event/8000',
    'a=fmtp:101 0-16',
    'a=ptime:20',
    'a=sendrecv',
  ];
  return lines.join('\r\n') + '\r\n';
}

