import { Type } from '@google/genai';
import {
  getCachedStandardAiClient,
  hashApiKey,
  maskApiKey,
  orderCandidateKeys,
  reportKeyFailure,
  reportKeySuccess,
  resolveServerEnvGeminiKeys,
  type CandidateGeminiKey,
} from '../ai/GeminiKeyPool.ts';

export interface ColumnMappingIndices {
  nameIdx: number;
  usernameIdx: number;
  phoneIdx: number;
  expiredIdx: number;
  remainingDaysIdx: number;
  amountIdx: number;
  notesIdx: number;
  lastOfflineIdx: number;
}

export interface PdfExtractedContact {
  name?: string;
  username?: string;
  phoneNumber?: string;
  expiredDate?: string;
  remainingDays?: string;
  billAmount?: string;
  notes?: string;
}

export interface PdfParseOutput {
  rows?: string[][];
  rawContacts?: PdfExtractedContact[];
  detectedColumns?: string[];
}

interface PositionedCell {
  text: string;
  x: number;
  endX: number;
  centerX: number;
}

interface PositionedRow {
  y: number;
  page: number;
  cells: PositionedCell[];
}

export async function parsePdfBufferForCampaign(params: {
  buffer: Buffer;
  detectColumns: (headers: string[]) => ColumnMappingIndices;
  overrideApiKey?: string | null;
  keyPool?: CandidateGeminiKey[];
}): Promise<PdfParseOutput> {
  let positionedRows: PositionedRow[] = [];
  let plainTextLines: string[] = [];

  try {
    const extracted = await extractPositionedRowsFromPdf(params.buffer);
    positionedRows = extracted.rows;
    plainTextLines = extracted.plainLines;
  } catch {
    // Corrupted or non-standard PDF structure — allow Gemini multimodal fallback below
  }

  // Stage 1: Deterministic coordinate-based table extraction (fast, unlimited rows)
  const tableResult = alignPdfTableRows(positionedRows, params.detectColumns);
  if (tableResult && tableResult.rows.length >= 2) {
    return {
      rows: tableResult.rows,
      detectedColumns: tableResult.detectedColumns,
    };
  }

  // Stage 2: Gemini multimodal PDF extraction (handles scanned PDFs & irregular layouts)
  const pool: CandidateGeminiKey[] = [];
  if (params.keyPool && params.keyPool.length > 0) {
    pool.push(...params.keyPool);
  } else if (params.overrideApiKey && params.overrideApiKey.trim()) {
    const trimmed = params.overrideApiKey.trim();
    pool.push({
      id: 'pdf-override',
      label: 'Custom Key',
      maskedPreview: maskApiKey(trimmed),
      apiKey: trimmed,
      keyHash: hashApiKey(trimmed),
      source: 'personal',
    });
  }
  pool.push(...resolveServerEnvGeminiKeys());

  const ordered = orderCandidateKeys(pool);
  for (const candidate of ordered) {
    try {
      const aiContacts = await extractContactsWithGeminiPdf(
        params.buffer,
        candidate.apiKey
      );
      reportKeySuccess(candidate.keyHash);
      if (aiContacts.length > 0) {
        return {
          rawContacts: aiContacts,
          detectedColumns: [
            'Name',
            'Username',
            'Phone Number',
            'Expired Date / R.Days',
            'Bill Amount',
          ],
        };
      }
      break;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      reportKeyFailure(candidate.keyHash, msg);
    }
  }

  // Stage 3: Heuristic line-by-line fallback if selectable text had phone numbers without table headers
  const heuristicContacts = extractContactsFromPlainLines(plainTextLines);
  if (heuristicContacts.length > 0) {
    return {
      rawContacts: heuristicContacts,
      detectedColumns: ['Name', 'Phone Number', 'Details'],
    };
  }

  throw new Error(
    'Could not extract customer phone rows from this PDF. Make sure the PDF contains a readable customer list with Mobile/Phone numbers (or configure GEMINI_API_KEY for scanned PDFs).'
  );
}

async function extractPositionedRowsFromPdf(buffer: Buffer): Promise<{
  rows: PositionedRow[];
  plainLines: string[];
}> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const loadingTask = pdfjsLib.getDocument({
    data: new Uint8Array(buffer),
    verbosity: 0,
    useSystemFonts: true,
  });

  const doc = await loadingTask.promise;
  const allRows: PositionedRow[] = [];
  const plainLines: string[] = [];

  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();

      interface RawToken {
        str: string;
        x: number;
        y: number;
        w: number;
      }

      const tokens: RawToken[] = [];
      for (const item of content.items) {
        if (!('str' in item) || typeof item.str !== 'string') continue;
        if (!item.str.trim()) continue;
        const transform = Array.isArray(item.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
        const x = Number(transform[4] || 0);
        const y = Number(transform[5] || 0);
        const w = typeof item.width === 'number' ? item.width : item.str.length * 5;
        tokens.push({ str: item.str, x, y, w });
      }

      // Group tokens into visual lines by Y baseline (tolerance 3.5 pt)
      tokens.sort((a, b) => b.y - a.y || a.x - b.x);

      const lineGroups: Array<{ y: number; items: RawToken[] }> = [];
      for (const tok of tokens) {
        const existing = lineGroups.find((g) => Math.abs(g.y - tok.y) <= 3.5);
        if (existing) {
          existing.items.push(tok);
        } else {
          lineGroups.push({ y: tok.y, items: [tok] });
        }
      }

      for (const group of lineGroups) {
        group.items.sort((a, b) => a.x - b.x);
        const cells: PositionedCell[] = [];

        for (const tok of group.items) {
          const text = tok.str.trim();
          if (!text) continue;

          const prev = cells[cells.length - 1];
          const gap = prev ? tok.x - prev.endX : Infinity;

          if (prev && gap <= 4.5) {
            // Merge adjacent fragments belonging to the same table cell
            prev.text = gap <= 1.2 ? `${prev.text}${text}` : `${prev.text} ${text}`;
            prev.endX = Math.max(prev.endX, tok.x + tok.w);
            prev.centerX = (prev.x + prev.endX) / 2;
          } else {
            cells.push({
              text,
              x: tok.x,
              endX: tok.x + tok.w,
              centerX: tok.x + tok.w / 2,
            });
          }
        }

        if (cells.length > 0) {
          allRows.push({ y: group.y, page: pageNum, cells });
          plainLines.push(cells.map((c) => c.text).join(' | '));
        }
      }
    }
  } finally {
    await doc.cleanup();
    await loadingTask.destroy();
  }

  return { rows: allRows, plainLines };
}

function alignPdfTableRows(
  rows: PositionedRow[],
  detectColumns: (headers: string[]) => ColumnMappingIndices
): { rows: string[][]; detectedColumns: string[] } | null {
  if (rows.length < 2) return null;

  let headerRowIdx = -1;
  let headerCells: PositionedCell[] = [];

  for (let i = 0; i < Math.min(rows.length, 40); i++) {
    const texts = rows[i].cells.map((c) => c.text);
    const mapping = detectColumns(texts);
    const recognizedCount = [
      mapping.phoneIdx,
      mapping.nameIdx,
      mapping.usernameIdx,
      mapping.remainingDaysIdx,
      mapping.expiredIdx,
      mapping.amountIdx,
    ].filter((idx) => idx >= 0).length;

    if (mapping.phoneIdx >= 0 && recognizedCount >= 2) {
      headerRowIdx = i;
      headerCells = [...rows[i].cells].sort((a, b) => a.centerX - b.centerX);
      break;
    }
  }

  if (headerRowIdx === -1 || headerCells.length < 2) {
    return null;
  }

  const headerTexts = headerCells.map((c) => c.text);
  const headerNormalizedSignature = headerTexts
    .map((t) => t.toLowerCase().trim())
    .join('|');

  // Column boundaries computed from midpoints between adjacent header centers
  const boundaries: number[] = [];
  for (let c = 0; c < headerCells.length - 1; c++) {
    boundaries.push((headerCells[c].centerX + headerCells[c + 1].centerX) / 2);
  }

  const findBucket = (centerX: number): number => {
    for (let b = 0; b < boundaries.length; b++) {
      if (centerX < boundaries[b]) return b;
    }
    return headerCells.length - 1;
  };

  const tableRows: string[][] = [headerTexts];

  for (let i = headerRowIdx + 1; i < rows.length; i++) {
    const row = rows[i];
    const joined = row.cells.map((c) => c.text).join(' ').trim();

    // Skip obvious PDF page footers/banners & repeated multi-page table headers
    if (
      /^page\s+\d+(\s*(of|\/)\s*\d+)?$/i.test(joined) ||
      /^\d+\s*\/\s*\d+$/.test(joined)
    ) {
      continue;
    }

    const rowSignature = row.cells
      .map((c) => c.text.toLowerCase().trim())
      .join('|');
    if (rowSignature === headerNormalizedSignature) {
      continue;
    }

    const aligned = new Array<string>(headerCells.length).fill('');
    for (const cell of row.cells) {
      const colIdx = findBucket(cell.centerX);
      aligned[colIdx] = aligned[colIdx]
        ? `${aligned[colIdx]} ${cell.text}`
        : cell.text;
    }

    if (aligned.some((val) => val.trim().length > 0)) {
      tableRows.push(aligned);
    }
  }

  return {
    rows: tableRows,
    detectedColumns: headerTexts.filter(Boolean),
  };
}

async function extractContactsWithGeminiPdf(
  buffer: Buffer,
  apiKey: string
): Promise<PdfExtractedContact[]> {
  const ai = getCachedStandardAiClient(apiKey);

  const response = await ai.models.generateContent({
    model: 'gemini-4-hydrogen',
    contents: [
      {
        inlineData: {
          mimeType: 'application/pdf',
          data: buffer.toString('base64'),
        },
      },
      {
        text: [
          'Extract every customer/client billing row from this PDF document.',
          'For each customer row, extract:',
          '- name: Customer full name',
          '- username: Account ID / C.ID / PPPoE username (if present)',
          '- phoneNumber: Mobile/phone number (keep digits cleanly)',
          '- expiredDate: Expiry date text if explicitly shown',
          '- remainingDays: Remaining days (e.g. R.Days like "0", "10", "∞") if shown as a number of days',
          '- billAmount: Package or due amount (e.g. "BRASS+ 500" or "800 BDT")',
          '- notes: Any relevant remark or Last Offline timestamp',
          'Skip header rows, totals, and rows with no phone number.',
        ].join('\n'),
      },
    ],
    config: {
      responseMimeType: 'application/json',
      responseSchema: {
        type: Type.OBJECT,
        properties: {
          contacts: {
            type: Type.ARRAY,
            items: {
              type: Type.OBJECT,
              properties: {
                name: { type: Type.STRING },
                username: { type: Type.STRING },
                phoneNumber: { type: Type.STRING },
                expiredDate: { type: Type.STRING },
                remainingDays: { type: Type.STRING },
                billAmount: { type: Type.STRING },
                notes: { type: Type.STRING },
              },
              required: ['phoneNumber'],
            },
          },
        },
        required: ['contacts'],
      },
    },
  });

  const rawText = response.text?.trim();
  if (!rawText) return [];

  try {
    const parsed = JSON.parse(rawText) as { contacts?: PdfExtractedContact[] };
    return Array.isArray(parsed.contacts) ? parsed.contacts : [];
  } catch {
    return [];
  }
}

function extractContactsFromPlainLines(lines: string[]): PdfExtractedContact[] {
  const results: PdfExtractedContact[] = [];
  const phonePattern = /(?:\+?\d[\d.\-\s]{6,18}\d)/;

  for (const line of lines) {
    const match = phonePattern.exec(line);
    if (!match) continue;

    const rawPhone = match[0].trim();
    const parts = line
      .split(/\s*\|\s*/)
      .map((p) => p.trim())
      .filter(Boolean);

    const otherParts = parts.filter((p) => !p.includes(rawPhone));
    const name = otherParts[0] || '';
    const username =
      otherParts.find((p) => /^[a-zA-Z0-9_.-]{3,32}$/.test(p) && p !== name) ||
      '';
    const remaining = otherParts.find((p) => /^\d{1,3}$/.test(p));

    results.push({
      name: name || username || rawPhone,
      username: username || '-',
      phoneNumber: rawPhone,
      ...(remaining ? { remainingDays: remaining } : {}),
    });
  }

  return results;
}
