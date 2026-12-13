import type { MessagingConfig } from './types.ts';

export function normalizeBdWhatsAppDigits(phoneRaw: string): string {
  const digits = String(phoneRaw || '').replace(/\D/g, '');
  if (!digits || digits.length < 6) return '';
  if (digits.startsWith('880') && digits.length >= 13) return digits;
  if (digits.startsWith('01') && digits.length === 11) return `88${digits}`;
  if (digits.startsWith('1') && digits.length === 10) return `880${digits}`;
  return digits;
}

export function normalizeBdSmsTarget(phoneRaw: string): string {
  const digits = String(phoneRaw || '').replace(/[^\d+]/g, '');
  if (!digits || digits.replace(/\D/g, '').length < 6) return '';
  if (digits.startsWith('+')) return digits;
  if (digits.startsWith('880') && digits.length >= 13) return `+${digits}`;
  if (digits.startsWith('01') && digits.length === 11) return digits;
  return digits;
}

export function buildWhatsAppLink(phoneRaw: string, text: string): string {
  const digits = normalizeBdWhatsAppDigits(phoneRaw);
  if (!digits) return '';
  const encoded = encodeURIComponent(text || '');
  return `https://wa.me/${digits}${encoded ? `?text=${encoded}` : ''}`;
}

export function buildSmsLink(phoneRaw: string, text: string): string {
  const target = normalizeBdSmsTarget(phoneRaw);
  if (!target) return '';
  const encoded = encodeURIComponent(text || '');
  return `sms:${target}${encoded ? `?body=${encoded}` : ''}`;
}

export interface TemplateContext {
  name?: string;
  username?: string;
  phone?: string;
  packageName?: string;
  bill?: string;
  due?: string;
  expiredDate?: string;
  bkash?: string;
  nagad?: string;
  ticketId?: string;
}

export function renderCustomerTemplate(
  template: string,
  ctx: TemplateContext
): string {
  const map: Record<string, string> = {
    name: ctx.name?.trim() || 'Customer',
    username: ctx.username?.trim() || '-',
    phone: ctx.phone?.trim() || '-',
    package: ctx.packageName?.trim() || '-',
    bill: ctx.bill?.trim() || '-',
    due: ctx.due?.trim() || ctx.bill?.trim() || '-',
    expiredDate: ctx.expiredDate?.trim() || '-',
    bkash: ctx.bkash?.trim() || '-',
    nagad: ctx.nagad?.trim() || '-',
    ticketId: ctx.ticketId?.trim() || '-',
  };

  return String(template || '').replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key) => {
    return key in map ? map[key] : '';
  });
}

export function getDefaultPaymentTemplate(): string {
  return (
    'আসসালামু আলাইকুম {name}, আপনার ইন্টারনেট ইউজার: {username}। ' +
    'মাসিক বিল/বকেয়া: {due} (মেয়াদ: {expiredDate})। ' +
    'পেমেন্ট করতে bKash: {bkash} / Nagad: {nagad} (রেফারেন্সে ইউজারনেম দিন)। ধন্যবাদ!'
  );
}

export function getDefaultTicketTemplate(): string {
  return (
    'হ্যালো {name} (ইউজার: {username}), আপনার সাপোর্ট টিকিট #{ticketId} আমাদের টেকনিশিয়ান টিমের কাছে পাঠানো হয়েছে। ' +
    'শীঘ্রই যোগাযোগ করা হবে। ধন্যবাদ!'
  );
}

export function buildCustomerQuickLinks(params: {
  phoneNumber: string;
  customerName?: string;
  username?: string;
  billAmount?: string;
  dueAmount?: string;
  expiredDate?: string;
  packageName?: string;
  ticketId?: string;
  messaging?: Pick<
    MessagingConfig,
    'bkashMerchantNumber' | 'nagadNumber' | 'paymentMessageTemplate' | 'ticketMessageTemplate'
  > | null;
  kind?: 'payment' | 'ticket';
  customText?: string;
}): { text: string; waUrl: string; smsUrl: string } {
  const kind = params.kind || 'payment';
  const tpl =
    params.customText?.trim() ||
    (kind === 'ticket'
      ? params.messaging?.ticketMessageTemplate || getDefaultTicketTemplate()
      : params.messaging?.paymentMessageTemplate || getDefaultPaymentTemplate());

  const text = params.customText?.trim()
    ? params.customText.trim()
    : renderCustomerTemplate(tpl, {
        name: params.customerName,
        username: params.username,
        phone: params.phoneNumber,
        packageName: params.packageName,
        bill: params.billAmount,
        due: params.dueAmount || params.billAmount,
        expiredDate: params.expiredDate,
        bkash: params.messaging?.bkashMerchantNumber || '-',
        nagad: params.messaging?.nagadNumber || '-',
        ticketId: params.ticketId,
      });

  return {
    text,
    waUrl: buildWhatsAppLink(params.phoneNumber, text),
    smsUrl: buildSmsLink(params.phoneNumber, text),
  };
}
