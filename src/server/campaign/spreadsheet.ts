import crypto from 'crypto';
import ExcelJS from 'exceljs';
import type { CampaignContact } from '../../shared/types.ts';
import type { CandidateGeminiKey } from '../ai/GeminiKeyPool.ts';
import {
  parsePdfBufferForCampaign,
  type PdfExtractedContact,
} from './pdfParser.ts';

const MAX_ROWS = 5000;

export interface ParsedSpreadsheetResult {
  contacts: CampaignContact[];
  skippedRows: number;
  filteredOutRows: number;
  detectedColumns: string[];
}

export async function parseCampaignSpreadsheet(params: {
  fileName: string;
  buffer: Buffer;
  maxRemainingDays?: number | null;
  overrideApiKey?: string | null;
  keyPool?: CandidateGeminiKey[];
}): Promise<ParsedSpreadsheetResult> {
  const ext = params.fileName.toLowerCase().split('.').pop() || '';
  const maxDaysFilter =
    typeof params.maxRemainingDays === 'number' &&
    Number.isFinite(params.maxRemainingDays)
      ? params.maxRemainingDays
      : null;

  let rawRows: string[][] = [];
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
    rawRows = parseCsvText(params.buffer.toString('utf8'));
  } else if (ext === 'xlsx') {
    rawRows = await parseXlsxBuffer(params.buffer);
  } else if (ext === 'pdf') {
    const pdfRes = await parsePdfBufferForCampaign({
      buffer: params.buffer,
      detectColumns: detectColumnMapping,
      overrideApiKey: params.overrideApiKey,
      keyPool: params.keyPool,
    });
    if (pdfRes.rawContacts) {
      return normalizeExtractedPdfContacts({
        rawContacts: pdfRes.rawContacts,
        maxDaysFilter,
        detectedColumns: pdfRes.detectedColumns || ['Name', 'Phone Number'],
      });
    }
    rawRows = pdfRes.rows || [];
  } else {
    throw new Error(
      'Unsupported file type. Please upload an .xlsx, .csv, or .pdf file.'
    );
  }

  const nonEmptyRows = rawRows.filter((row) =>
    row.some((cell) => cell.trim().length > 0)
  );

  if (nonEmptyRows.length < 2) {
    throw new Error(
      'The uploaded sheet must include a header row and at least 1 customer row.'
    );
  }

  const headerRow = nonEmptyRows[0].map((h) => h.trim());
  const mapping = detectColumnMapping(headerRow);

  if (mapping.phoneIdx === -1) {
    throw new Error(
      `Could not find a Phone/Mobile column. Detected headers: ${headerRow.filter(Boolean).join(', ') || '(none)'}`
    );
  }

  const contacts: CampaignContact[] = [];
  let skippedRows = 0;
  let filteredOutRows = 0;

  for (
    let i = 1;
    i < nonEmptyRows.length && contacts.length < MAX_ROWS;
    i++
  ) {
    const row = nonEmptyRows[i];
    const rawPhone = (row[mapping.phoneIdx] || '').trim();
    const phoneNumber = normalizePhoneNumber(rawPhone);
    if (!phoneNumber) {
      skippedRows++;
      continue;
    }

    const rawExpired =
      mapping.expiredIdx >= 0 ? (row[mapping.expiredIdx] || '').trim() : '';
    const rawRemainingDays =
      mapping.remainingDaysIdx >= 0
        ? (row[mapping.remainingDaysIdx] || '').trim()
        : '';

    const remainingInfo = rawRemainingDays
      ? formatRemainingDays(rawRemainingDays)
      : null;

    if (maxDaysFilter !== null && remainingInfo) {
      if (
        remainingInfo.numericDays === null ||
        remainingInfo.numericDays === Infinity ||
        remainingInfo.numericDays > maxDaysFilter
      ) {
        filteredOutRows++;
        continue;
      }
    }

    const name =
      mapping.nameIdx >= 0
        ? (row[mapping.nameIdx] || '').trim().slice(0, 120)
        : '';
    const username =
      mapping.usernameIdx >= 0
        ? (row[mapping.usernameIdx] || '').trim().slice(0, 80)
        : '';
    const expiredDate = (
      rawExpired ||
      remainingInfo?.label ||
      'Expired'
    ).slice(0, 60);

    const billAmount =
      mapping.amountIdx >= 0
        ? (row[mapping.amountIdx] || '').trim().slice(0, 40)
        : '';

    let notes =
      mapping.notesIdx >= 0
        ? (row[mapping.notesIdx] || '').trim().slice(0, 200)
        : '';
    if (!notes && mapping.lastOfflineIdx >= 0) {
      const lastOffline = (row[mapping.lastOfflineIdx] || '').trim();
      if (lastOffline && lastOffline !== '-') {
        notes = `Last Offline: ${lastOffline}`.slice(0, 200);
      }
    }

    contacts.push({
      id: crypto.randomBytes(5).toString('hex'),
      name: name || username || phoneNumber,
      username: username || '-',
      phoneNumber,
      expiredDate,
      ...(billAmount ? { billAmount } : {}),
      ...(notes ? { notes } : {}),
      status: 'pending',
      attempts: 0,
    });
  }

  if (contacts.length === 0) {
    if (filteredOutRows > 0) {
      throw new Error(
        `No contacts matched your R.Days <= ${maxDaysFilter} filter (${filteredOutRows} rows had more remaining days). Try increasing the filter or selecting "All customers".`
      );
    }
    throw new Error(
      'No valid phone numbers were found in the uploaded spreadsheet.'
    );
  }

  return {
    contacts,
    skippedRows,
    filteredOutRows,
    detectedColumns: headerRow.filter(Boolean),
  };
}

function normalizeExtractedPdfContacts(params: {
  rawContacts: PdfExtractedContact[];
  maxDaysFilter: number | null;
  detectedColumns: string[];
}): ParsedSpreadsheetResult {
  const contacts: CampaignContact[] = [];
  let skippedRows = 0;
  let filteredOutRows = 0;

  for (const item of params.rawContacts) {
    if (contacts.length >= MAX_ROWS) break;

    const phoneNumber = normalizePhoneNumber(String(item.phoneNumber || ''));
    if (!phoneNumber) {
      skippedRows++;
      continue;
    }

    const rawRemainingDays = (item.remainingDays || '').trim();
    const remainingInfo = rawRemainingDays
      ? formatRemainingDays(rawRemainingDays)
      : null;

    if (params.maxDaysFilter !== null && remainingInfo) {
      if (
        remainingInfo.numericDays === null ||
        remainingInfo.numericDays === Infinity ||
        remainingInfo.numericDays > params.maxDaysFilter
      ) {
        filteredOutRows++;
        continue;
      }
    }

    const name = (item.name || '').trim().slice(0, 120);
    const username = (item.username || '').trim().slice(0, 80);
    const rawExpired = (item.expiredDate || '').trim();
    const expiredDate = (
      rawExpired ||
      remainingInfo?.label ||
      'Expired'
    ).slice(0, 60);
    const billAmount = (item.billAmount || '').trim().slice(0, 40);
    const notes = (item.notes || '').trim().slice(0, 200);

    contacts.push({
      id: crypto.randomBytes(5).toString('hex'),
      name: name || username || phoneNumber,
      username: username || '-',
      phoneNumber,
      expiredDate,
      ...(billAmount ? { billAmount } : {}),
      ...(notes ? { notes } : {}),
      status: 'pending',
      attempts: 0,
    });
  }

  if (contacts.length === 0) {
    if (filteredOutRows > 0) {
      throw new Error(
        `No contacts matched your R.Days <= ${params.maxDaysFilter} filter (${filteredOutRows} rows had more remaining days).`
      );
    }
    throw new Error(
      'No valid phone numbers were found in the uploaded PDF.'
    );
  }

  return {
    contacts,
    skippedRows,
    filteredOutRows,
    detectedColumns: params.detectedColumns,
  };
}

function formatRemainingDays(rawDays: string): {
  label: string;
  numericDays: number | null;
} {
  const trimmed = rawDays.trim();
  if (!trimmed) {
    return { label: 'Expired', numericDays: null };
  }
  if (
    trimmed === '∞' ||
    /^(infinity|unlimited|inf)$/i.test(trimmed)
  ) {
    return { label: 'Unlimited (∞)', numericDays: Infinity };
  }

  const cleaned = trimmed.replace(/[^0-9.-]/g, '');
  if (!cleaned || !/^-?\d+(\.\d+)?$/.test(cleaned)) {
    return { label: trimmed.slice(0, 60), numericDays: null };
  }

  const days = Math.round(Number(cleaned));
  const target = new Date();
  target.setDate(target.getDate() + days);
  const isoDate = target.toISOString().slice(0, 10);

  if (days <= 0) {
    return {
      label: `Expired (${days} days left · ${isoDate})`,
      numericDays: days,
    };
  }
  return {
    label: `${isoDate} (${days} days left)`,
    numericDays: days,
  };
}

async function parseXlsxBuffer(buffer: Buffer): Promise<string[][]> {
  const workbook = new ExcelJS.Workbook();
  // @ts-expect-error ExcelJS load accepts Node Buffer at runtime
  await workbook.xlsx.load(buffer);
  const sheet = workbook.worksheets[0];
  if (!sheet) {
    throw new Error('The Excel workbook has no worksheets.');
  }

  const rows: string[][] = [];
  sheet.eachRow({ includeEmpty: false }, (row) => {
    const values: string[] = [];
    const maxCol = row.cellCount;
    for (let c = 1; c <= maxCol; c++) {
      values.push(formatExcelCellValue(row.getCell(c).value));
    }
    rows.push(values);
  });
  return rows;
}

function formatExcelCellValue(val: ExcelJS.CellValue): string {
  if (val === null || val === undefined) return '';
  if (val instanceof Date) {
    if (Number.isNaN(val.getTime())) return '';
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
    return String(val).trim();
  }
  if (typeof val === 'object') {
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((part) => part.text).join('').trim();
    }
    if ('result' in val && val.result !== undefined) {
      return formatExcelCellValue(val.result as ExcelJS.CellValue);
    }
    if ('text' in val && typeof val.text === 'string') {
      return val.text.trim();
    }
  }
  return String(val).trim();
}

function parseCsvText(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const delimiter =
    firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    const next = clean[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
      i++;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }

  return rows;
}

export function detectColumnMapping(headers: string[]): {
  nameIdx: number;
  usernameIdx: number;
  phoneIdx: number;
  expiredIdx: number;
  remainingDaysIdx: number;
  amountIdx: number;
  notesIdx: number;
  lastOfflineIdx: number;
} {
  const norm = headers.map((h) =>
    h.toLowerCase().replace(/[._-]+/g, ' ').replace(/\s+/g, ' ').trim()
  );

  const findIdx = (patterns: RegExp[]): number => {
    for (const pat of patterns) {
      const idx = norm.findIndex((h) => pat.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  return {
    phoneIdx: findIdx([
      /^(phone|phone number|mobile|mobile number|cell|contact|number|msisdn|tel|ফোন|মোবাইল)$/,
      /(phone|mobile|contact|number|ফোন|মোবাইল)/,
    ]),
    usernameIdx: findIdx([
      /^(c id|cid|client id|customer id|pppoe|pppoe id|username|user name|user id|userid|account|login|ইউজারনেম)$/,
      /(c id|client id|customer id|pppoe|username|user name|account|ইউজারনেম)/,
    ]),
    nameIdx: findIdx([
      /^(name|full name|customer name|client name|subscriber|নাম)$/,
      /^(?!.*username)(?!.*c id).*(name|customer|client|নাম)/,
    ]),
    expiredIdx: findIdx([
      /^(expired date|expire date|expiry date|expiry|expired|expire|due date|মেয়াদ)$/,
      /(expir|due date|valid till|মেয়াদ)/,
    ]),
    remainingDaysIdx: findIdx([
      /^(r days|rdays|remaining days|rem days|days left|days remaining|validity days)$/,
      /(r days|remaining days|days left)/,
    ]),
    amountIdx: findIdx([
      /^(amount|bill amount|bill|due amount|due|package|fee|price|টাকা)$/,
      /(amount|bill|due|package|fee|টাকা)/,
    ]),
    notesIdx: findIdx([/^(notes|note|remark|remarks|comment)$/]),
    lastOfflineIdx: findIdx([/^(last offline|last seen|offline)$/]),
  };
}

export function normalizePhoneNumber(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/[^0-9]/g, '');
  if (digits.length < 3 || digits.length > 20) {
    return null;
  }
  // Skip obvious placeholder/dummy numbers commonly exported by ISP billing panels
  if (/^0{4,}/.test(digits) || /^(88)?010{7,}$/.test(digits)) {
    return null;
  }
  return hasPlus ? `+${digits}` : digits;
}
