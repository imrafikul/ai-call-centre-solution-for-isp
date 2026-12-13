export type TicketCallbackAction = 'in_progress' | 'resolved';

export type TelegramTicketActionHandler = (
  action: TicketCallbackAction,
  ticketId: string,
  actorName: string
) => boolean | Promise<boolean>;

interface TokenPollerEntry {
  botToken: string;
  offset: number;
  timer: NodeJS.Timeout | null;
  inFlight: boolean;
  handlers: Map<string, TelegramTicketActionHandler>;
}

const pollersByToken = new Map<string, TokenPollerEntry>();

async function callTelegramApi(
  botToken: string,
  method: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; result?: unknown; description?: string; error_code?: number }> {
  const endpoint = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/${method}`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  return (await res.json().catch(() => ({ ok: false }))) as {
    ok: boolean;
    result?: unknown;
    description?: string;
    error_code?: number;
  };
}

async function pollTokenOnce(entry: TokenPollerEntry): Promise<void> {
  if (entry.inFlight || entry.handlers.size === 0) return;
  entry.inFlight = true;
  try {
    const res = await callTelegramApi(entry.botToken, 'getUpdates', {
      offset: entry.offset,
      limit: 30,
      timeout: 0,
      allowed_updates: ['callback_query'],
    });

    if (!res.ok) {
      // Stop cleanly if token is invalid or revoked
      if (res.error_code === 401 || res.error_code === 404) {
        if (entry.timer) {
          clearInterval(entry.timer);
          entry.timer = null;
        }
      }
      return;
    }

    const updates = Array.isArray(res.result)
      ? (res.result as Array<{
          update_id?: number;
          callback_query?: {
            id?: string;
            data?: string;
            from?: { first_name?: string; last_name?: string; username?: string };
            message?: { chat?: { id?: number | string }; message_id?: number };
          };
        }>)
      : [];

    for (const upd of updates) {
      if (typeof upd.update_id === 'number' && upd.update_id >= entry.offset) {
        entry.offset = upd.update_id + 1;
      }
      const cb = upd.callback_query;
      if (!cb?.id || !cb.data) continue;

      const match = cb.data.match(/^tk:(in_progress|resolved):([a-zA-Z0-9_-]{3,64})$/);
      if (!match) {
        void callTelegramApi(entry.botToken, 'answerCallbackQuery', {
          callback_query_id: cb.id,
        }).catch(() => {});
        continue;
      }

      const action = match[1] as TicketCallbackAction;
      const ticketId = match[2];
      const actorName =
        [cb.from?.first_name, cb.from?.last_name].filter(Boolean).join(' ').trim() ||
        (cb.from?.username ? `@${cb.from.username}` : 'Technician');

      let handled = false;
      for (const handler of entry.handlers.values()) {
        try {
          const ok = await handler(action, ticketId, actorName);
          if (ok) {
            handled = true;
            break;
          }
        } catch {
          // continue checking other registered handlers sharing token
        }
      }

      const statusText = handled
        ? action === 'resolved'
          ? `Resolved by ${actorName}`
          : `In Progress (${actorName})`
        : 'Ticket not found or already closed';

      void callTelegramApi(entry.botToken, 'answerCallbackQuery', {
        callback_query_id: cb.id,
        text: statusText,
        show_alert: false,
      }).catch(() => {});

      if (handled && cb.message?.chat?.id !== undefined && cb.message?.message_id) {
        const nextKeyboard =
          action === 'in_progress'
            ? {
                inline_keyboard: [
                  [
                    {
                      text: `In Progress (${actorName})`,
                      callback_data: `tk:in_progress:${ticketId}`,
                    },
                    {
                      text: 'Mark Resolved',
                      callback_data: `tk:resolved:${ticketId}`,
                    },
                  ],
                ],
              }
            : { inline_keyboard: [] };

        void callTelegramApi(entry.botToken, 'editMessageReplyMarkup', {
          chat_id: cb.message.chat.id,
          message_id: cb.message.message_id,
          reply_markup: nextKeyboard,
        }).catch(() => {});
      }
    }
  } catch {
    // ignore transient network failures; next interval retries safely
  } finally {
    entry.inFlight = false;
  }
}

export function syncTelegramTicketPoller(
  tenantUid: string,
  botToken: string | null,
  handler: TelegramTicketActionHandler | null
): void {
  // Remove previous registration for this tenant from any token entry
  for (const [tok, entry] of pollersByToken.entries()) {
    if (entry.handlers.has(tenantUid)) {
      entry.handlers.delete(tenantUid);
      if (entry.handlers.size === 0) {
        if (entry.timer) clearInterval(entry.timer);
        pollersByToken.delete(tok);
      }
    }
  }

  const cleanToken = (botToken || '').trim();
  if (
    !cleanToken ||
    !handler ||
    !/^[0-9]{5,16}:[A-Za-z0-9_\-]{20,80}$/.test(cleanToken)
  ) {
    return;
  }

  let entry = pollersByToken.get(cleanToken);
  if (!entry) {
    entry = {
      botToken: cleanToken,
      offset: 0,
      timer: null,
      inFlight: false,
      handlers: new Map(),
    };
    pollersByToken.set(cleanToken, entry);
  }
  entry.handlers.set(tenantUid, handler);

  if (!entry.timer) {
    entry.timer = setInterval(() => {
      void pollTokenOnce(entry!);
    }, 4500);
    entry.timer.unref?.();
    // Initial check shortly after registration
    setTimeout(() => void pollTokenOnce(entry!), 1500).unref?.();
  }
}
