import type {
  BillingInvoice,
  BillingSettings,
  PaymentTransactionRecord,
  SmartIspCustomerRecord,
} from '../../shared/types.ts';

function toPdfAscii(value: unknown, fallback = '-'): string {
  const raw = String(value ?? '').trim();
  if (!raw) return fallback;
  // Normalize common currency/punctuation and strip non-Latin1 glyphs so PDF Type1 Helvetica renders cleanly
  const cleaned = raw
    .replace(/৳/g, 'BDT ')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function pdfEscape(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function formatDateIsoReadable(iso?: string): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return toPdfAscii(iso);
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

export function generatePaymentReceiptPdf(params: {
  businessName: string;
  payment: PaymentTransactionRecord;
  customer?: Partial<SmartIspCustomerRecord> | null;
  bkashNumber?: string;
  nagadNumber?: string;
}): Buffer {
  const { businessName, payment, customer, bkashNumber, nagadNumber } = params;

  const biz = toPdfAscii(businessName || 'Fiber Internet ISP', 'ISP Support');
  const receiptNo = toPdfAscii(
    `RCP-${payment.id.toUpperCase().slice(0, 10)}`
  );
  const statusLabel =
    payment.status === 'reconnected'
      ? 'PAID & RECONNECTED'
      : payment.status === 'verified'
        ? 'PAID & VERIFIED'
        : payment.status === 'rejected'
          ? 'REJECTED'
          : 'PENDING VERIFICATION';

  const custName = toPdfAscii(
    payment.customerName || customer?.name || payment.username || 'Valued Subscriber'
  );
  const custUsername = toPdfAscii(
    payment.username || customer?.username || '-'
  );
  const custPhone = toPdfAscii(
    payment.customerPhone || customer?.phoneNumber || payment.senderPhone || '-'
  );
  const custPkg = toPdfAscii(customer?.packageName || 'Broadband Internet');
  const custZone = toPdfAscii(customer?.zone || '-');
  const expiryDate = toPdfAscii(customer?.expiredDate || '-');
  const provider = toPdfAscii(payment.provider.toUpperCase());
  const trxId = toPdfAscii(payment.trxId || payment.id.toUpperCase());
  const amountStr =
    typeof payment.amount === 'number' && payment.amount > 0
      ? `BDT ${payment.amount.toLocaleString('en-US')}`
      : customer?.billAmount
        ? toPdfAscii(customer.billAmount)
        : 'BDT -';
  const issuedAt = formatDateIsoReadable(
    payment.reconnectedAt || payment.verifiedAt || payment.createdAt
  );

  const ops: string[] = [];
  const textLine = (
    x: number,
    y: number,
    font: 'F1' | 'F2',
    size: number,
    str: string,
    rgb: [number, number, number] = [0.06, 0.09, 0.16]
  ) => {
    ops.push(
      `BT /${font} ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 1 0 0 1 ${x} ${y} Tm (${pdfEscape(str)}) Tj ET`
    );
  };

  // Top Header Band
  ops.push('0.06 0.09 0.16 rg 45 705 505 58 re f');
  textLine(62, 740, 'F2', 17, biz, [1, 1, 1]);
  textLine(62, 720, 'F1', 10, 'OFFICIAL MONEY RECEIPT & BROADBAND INVOICE', [
    0.8, 0.84, 0.9,
  ]);
  textLine(418, 740, 'F2', 11, receiptNo, [1, 1, 1]);
  textLine(418, 722, 'F1', 9, `Issued: ${issuedAt}`, [0.8, 0.84, 0.9]);

  // Status Box
  const statusRgb: [number, number, number] =
    payment.status === 'reconnected' || payment.status === 'verified'
      ? [0.02, 0.59, 0.41]
      : payment.status === 'rejected'
        ? [0.86, 0.15, 0.15]
        : [0.85, 0.47, 0.02];
  ops.push('0.97 0.98 0.99 rg 45 645 505 46 re f');
  ops.push('0.88 0.91 0.94 RG 0.8 w 45 645 505 46 re S');
  textLine(62, 672, 'F1', 9, 'PAYMENT STATUS', [0.39, 0.45, 0.55]);
  textLine(62, 655, 'F2', 13, statusLabel, statusRgb);
  textLine(390, 672, 'F1', 9, 'AMOUNT PAID', [0.39, 0.45, 0.55]);
  textLine(390, 655, 'F2', 14, amountStr, [0.06, 0.09, 0.16]);

  // Subscriber Details Section
  textLine(45, 618, 'F2', 11, 'SUBSCRIBER DETAILS', [0.06, 0.09, 0.16]);
  ops.push('0.88 0.91 0.94 RG 0.8 w 45 611 m 550 611 l S');

  const details: Array<[string, string]> = [
    ['Subscriber Name:', custName],
    ['PPPoE / User ID:', custUsername],
    ['Phone Number:', custPhone],
    ['Package Plan:', custPkg],
    ['Area / Zone:', custZone],
    ['Current Expiry Date:', expiryDate],
  ];

  let y = 590;
  for (const [k, v] of details) {
    textLine(52, y, 'F1', 10, k, [0.39, 0.45, 0.55]);
    textLine(190, y, 'F2', 10, v, [0.06, 0.09, 0.16]);
    y -= 20;
  }

  // Transaction Details Box
  y -= 10;
  textLine(45, y, 'F2', 11, 'PAYMENT & RECONNECT DETAILS', [0.06, 0.09, 0.16]);
  ops.push(`0.88 0.91 0.94 RG 0.8 w 45 ${y - 7} m 550 ${y - 7} l S`);

  const txRows: Array<[string, string]> = [
    ['Payment Gateway:', provider],
    ['Transaction ID (TrxID):', trxId],
    ['Submitted Channel:', toPdfAscii(payment.source.toUpperCase())],
    ['Verified Timestamp:', formatDateIsoReadable(payment.verifiedAt || payment.createdAt)],
    ['MikroTik / Panel Sync:', toPdfAscii(payment.mikrotikMessage || (payment.status === 'reconnected' ? 'Connection Active' : 'Recorded'))],
  ];

  y -= 28;
  for (const [k, v] of txRows) {
    textLine(52, y, 'F1', 10, k, [0.39, 0.45, 0.55]);
    textLine(190, y, 'F2', 10, v.slice(0, 62), [0.06, 0.09, 0.16]);
    y -= 20;
  }

  // Summary Table
  y -= 14;
  ops.push(`0.95 0.96 0.98 rg 45 ${y - 2} 505 24 re f`);
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 2} 505 24 re S`);
  textLine(55, y + 6, 'F2', 10, 'Description', [0.06, 0.09, 0.16]);
  textLine(395, y + 6, 'F2', 10, 'Amount', [0.06, 0.09, 0.16]);

  y -= 28;
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 4} 505 28 re S`);
  textLine(
    55,
    y + 6,
    'F1',
    10,
    `Broadband Subscription Renewal (${custPkg.slice(0, 32)})`,
    [0.06, 0.09, 0.16]
  );
  textLine(395, y + 6, 'F2', 10, amountStr, [0.06, 0.09, 0.16]);

  y -= 28;
  ops.push(`0.97 0.98 0.99 rg 45 ${y - 4} 505 28 re f`);
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 4} 505 28 re S`);
  textLine(290, y + 6, 'F2', 11, 'TOTAL PAID:', [0.06, 0.09, 0.16]);
  textLine(395, y + 6, 'F2', 11, amountStr, statusRgb);

  // Footer payment numbers
  const payChannels: string[] = [];
  if (bkashNumber) payChannels.push(`bKash: ${toPdfAscii(bkashNumber)}`);
  if (nagadNumber) payChannels.push(`Nagad: ${toPdfAscii(nagadNumber)}`);
  const footerLine = payChannels.length
    ? `Accepted Payment Numbers: ${payChannels.join('  |  ')}`
    : 'Computer-generated receipt. Thank you for staying connected with us.';

  ops.push('0.88 0.91 0.94 RG 0.6 w 45 92 m 550 92 l S');
  textLine(45, 74, 'F1', 9, footerLine, [0.39, 0.45, 0.55]);
  textLine(
    45,
    58,
    'F1',
    8,
    `Receipt ID ${receiptNo} | Generated by ${biz} Automated Billing System`,
    [0.52, 0.56, 0.64]
  );

  const streamContent = ops.join('\n');
  const streamLen = Buffer.byteLength(streamContent, 'utf8');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n%\xFF\xFF\xFF\xFF\n';
  const parts: Buffer[] = [Buffer.from(header, 'binary')];
  const offsets: number[] = [0];
  let currentOffset = parts[0].length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(obj, 'utf8');
    parts.push(buf);
    currentOffset += buf.length;
  }

  const xrefOffset = currentOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  parts.push(Buffer.from(xrefLines.join(''), 'utf8'));
  return Buffer.concat(parts);
}

export function generateBillingInvoicePdf(params: {
  businessName: string;
  invoice: BillingInvoice;
  settings?: Partial<BillingSettings>;
  bkashNumber?: string;
  nagadNumber?: string;
}): Buffer {
  const { businessName, invoice, settings, bkashNumber, nagadNumber } = params;
  const biz = toPdfAscii(settings?.companyName || businessName || 'Fiber Internet ISP', 'ISP Billing');
  const addr = toPdfAscii(settings?.companyAddress || '', '');
  const phone = toPdfAscii(settings?.companyPhone || '', '');
  const invNo = toPdfAscii(invoice.invoiceNo);
  const statusLabel =
    invoice.status === 'paid'
      ? 'PAID'
      : invoice.status === 'partial'
        ? 'PARTIALLY PAID'
        : invoice.status === 'void'
          ? 'VOID'
          : 'UNPAID / DUE';

  const ops: string[] = [];
  const textLine = (
    x: number,
    y: number,
    font: 'F1' | 'F2',
    size: number,
    str: string,
    rgb: [number, number, number] = [0.06, 0.09, 0.16]
  ) => {
    ops.push(
      `BT /${font} ${size} Tf ${rgb[0]} ${rgb[1]} ${rgb[2]} rg 1 0 0 1 ${x} ${y} Tm (${pdfEscape(str)}) Tj ET`
    );
  };

  // Top Header
  ops.push('0.06 0.09 0.16 rg 45 700 505 64 re f');
  textLine(62, 742, 'F2', 17, biz, [1, 1, 1]);
  const subHeader = [addr, phone].filter(Boolean).join(' | ') || 'MONTHLY BROADBAND INVOICE';
  textLine(62, 722, 'F1', 9, subHeader.slice(0, 62), [0.8, 0.84, 0.9]);
  textLine(412, 742, 'F2', 11, invNo, [1, 1, 1]);
  textLine(412, 724, 'F1', 9, `Month: ${toPdfAscii(invoice.billingMonth)}`, [0.8, 0.84, 0.9]);

  // Status Summary Box
  const statusRgb: [number, number, number] =
    invoice.status === 'paid'
      ? [0.02, 0.59, 0.41]
      : invoice.status === 'partial'
        ? [0.85, 0.47, 0.02]
        : [0.86, 0.15, 0.15];
  ops.push('0.97 0.98 0.99 rg 45 640 505 46 re f');
  ops.push('0.88 0.91 0.94 RG 0.8 w 45 640 505 46 re S');
  textLine(62, 667, 'F1', 9, 'INVOICE STATUS', [0.39, 0.45, 0.55]);
  textLine(62, 650, 'F2', 13, statusLabel, statusRgb);
  textLine(250, 667, 'F1', 9, 'DUE DATE', [0.39, 0.45, 0.55]);
  textLine(250, 650, 'F2', 11, toPdfAscii(invoice.dueDate), [0.06, 0.09, 0.16]);
  textLine(400, 667, 'F1', 9, 'BALANCE DUE', [0.39, 0.45, 0.55]);
  textLine(
    400,
    650,
    'F2',
    14,
    `BDT ${Math.max(0, Math.round(invoice.balanceDue)).toLocaleString('en-US')}`,
    statusRgb
  );

  // Subscriber Details
  textLine(45, 612, 'F2', 11, 'BILLED TO SUBSCRIBER', [0.06, 0.09, 0.16]);
  ops.push('0.88 0.91 0.94 RG 0.8 w 45 605 m 550 605 l S');

  const details: Array<[string, string]> = [
    ['Subscriber Name:', toPdfAscii(invoice.customerName)],
    ['Customer Code:', toPdfAscii(invoice.customerCode)],
    ['PPPoE Username:', toPdfAscii(invoice.username)],
    ['Mobile Number:', toPdfAscii(invoice.phoneNumber)],
    ['Area / Zone:', toPdfAscii(invoice.zone)],
    ['Package Plan:', toPdfAscii(invoice.packageName)],
  ];
  let y = 584;
  for (const [k, v] of details) {
    textLine(52, y, 'F1', 10, k, [0.39, 0.45, 0.55]);
    textLine(190, y, 'F2', 10, v.slice(0, 56), [0.06, 0.09, 0.16]);
    y -= 20;
  }

  // Charges Table
  y -= 12;
  ops.push(`0.95 0.96 0.98 rg 45 ${y - 2} 505 24 re f`);
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 2} 505 24 re S`);
  textLine(55, y + 6, 'F2', 10, 'Billing Particulars', [0.06, 0.09, 0.16]);
  textLine(420, y + 6, 'F2', 10, 'Amount (BDT)', [0.06, 0.09, 0.16]);

  const rows: Array<[string, string]> = [
    [
      `Monthly Broadband Subscription (${toPdfAscii(invoice.packageName)} - ${toPdfAscii(invoice.billingMonth)})`,
      `BDT ${Math.round(invoice.packageFee).toLocaleString('en-US')}`,
    ],
  ];
  if (invoice.previousDue > 0) {
    rows.push([
      'Previous Unpaid Balance Carried Forward',
      `BDT ${Math.round(invoice.previousDue).toLocaleString('en-US')}`,
    ]);
  }
  if (invoice.discount > 0) {
    rows.push([
      'Monthly Discount / Adjustment',
      `- BDT ${Math.round(invoice.discount).toLocaleString('en-US')}`,
    ]);
  }
  if (invoice.vatAmount > 0) {
    rows.push([
      'VAT / Tax',
      `BDT ${Math.round(invoice.vatAmount).toLocaleString('en-US')}`,
    ]);
  }

  y -= 24;
  for (const [label, amt] of rows) {
    ops.push(`0.85 0.88 0.92 RG 0.6 w 45 ${y - 4} 505 24 re S`);
    textLine(55, y + 5, 'F1', 9.5, label.slice(0, 56), [0.06, 0.09, 0.16]);
    textLine(420, y + 5, 'F2', 9.5, amt, [0.06, 0.09, 0.16]);
    y -= 24;
  }

  // Totals
  ops.push(`0.97 0.98 0.99 rg 45 ${y - 4} 505 24 re f`);
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 4} 505 24 re S`);
  textLine(290, y + 5, 'F2', 10, 'TOTAL INVOICE:', [0.06, 0.09, 0.16]);
  textLine(
    420,
    y + 5,
    'F2',
    10,
    `BDT ${Math.round(invoice.totalAmount).toLocaleString('en-US')}`,
    [0.06, 0.09, 0.16]
  );

  y -= 24;
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 4} 505 24 re S`);
  textLine(290, y + 5, 'F1', 10, 'PAID AMOUNT:', [0.39, 0.45, 0.55]);
  textLine(
    420,
    y + 5,
    'F2',
    10,
    `BDT ${Math.round(invoice.paidAmount).toLocaleString('en-US')}`,
    [0.02, 0.59, 0.41]
  );

  y -= 24;
  ops.push(`0.97 0.98 0.99 rg 45 ${y - 4} 505 24 re f`);
  ops.push(`0.85 0.88 0.92 RG 0.8 w 45 ${y - 4} 505 24 re S`);
  textLine(290, y + 5, 'F2', 10.5, 'NET BALANCE DUE:', [0.06, 0.09, 0.16]);
  textLine(
    420,
    y + 5,
    'F2',
    10.5,
    `BDT ${Math.max(0, Math.round(invoice.balanceDue)).toLocaleString('en-US')}`,
    statusRgb
  );

  if (invoice.paidAt) {
    y -= 28;
    textLine(
      52,
      y,
      'F1',
      9,
      `Paid on ${formatDateIsoReadable(invoice.paidAt)} via ${toPdfAscii((invoice.paymentMethod || 'CASH').toUpperCase())}${invoice.trxId ? ` (TrxID: ${toPdfAscii(invoice.trxId)})` : ''}${invoice.collectorName ? ` · Collector: ${toPdfAscii(invoice.collectorName)}` : ''}`,
      [0.39, 0.45, 0.55]
    );
  }

  const payChannels: string[] = [];
  if (bkashNumber) payChannels.push(`bKash: ${toPdfAscii(bkashNumber)}`);
  if (nagadNumber) payChannels.push(`Nagad: ${toPdfAscii(nagadNumber)}`);
  const footerLine = payChannels.length
    ? `Pay Online Using Reference "${toPdfAscii(invoice.username)}": ${payChannels.join('  |  ')}`
    : 'Please pay before the due date to avoid uninterrupted broadband disconnection.';

  ops.push('0.88 0.91 0.94 RG 0.6 w 45 92 m 550 92 l S');
  textLine(45, 74, 'F1', 9, footerLine.slice(0, 92), [0.39, 0.45, 0.55]);
  textLine(
    45,
    58,
    'F1',
    8,
    `Invoice ${invNo} | Generated by ${biz} Automated ISP Billing System`,
    [0.52, 0.56, 0.64]
  );

  const streamContent = ops.join('\n');
  const streamLen = Buffer.byteLength(streamContent, 'utf8');

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n',
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>\nendobj\n',
    `6 0 obj\n<< /Length ${streamLen} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n%\xFF\xFF\xFF\xFF\n';
  const parts: Buffer[] = [Buffer.from(header, 'binary')];
  const offsets: number[] = [0];
  let currentOffset = parts[0].length;

  for (const obj of objects) {
    offsets.push(currentOffset);
    const buf = Buffer.from(obj, 'utf8');
    parts.push(buf);
    currentOffset += buf.length;
  }

  const xrefOffset = currentOffset;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i < offsets.length; i++) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  parts.push(Buffer.from(xrefLines.join(''), 'utf8'));
  return Buffer.concat(parts);
}

