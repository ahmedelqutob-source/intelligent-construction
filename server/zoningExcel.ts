import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import type { ProposedZoneLocation, SiteLocation } from '../src/types/pmo.ts';

const MAX_SPREADSHEET_BYTES = 5 * 1024 * 1024; // 5 MB
const MAX_IMPORT_ROWS = 500;
const MAX_ZIP_ENTRIES = 250;
const MAX_XML_ENTRY_BYTES = 20 * 1024 * 1024; // 20 MB uncompressed safety cap

export interface ParsedZoningSpreadsheetResult {
  zones: ProposedZoneLocation[];
  warnings: string[];
  totalRowsRead: number;
  sheetName: string;
}

const TEMPLATE_COLUMNS = [
  { key: 'zoneCode', header: 'Zone Code', width: 14 },
  { key: 'name', header: 'Location / Zone Name *', width: 34 },
  { key: 'sector', header: 'Sector / Building', width: 22 },
  { key: 'level', header: 'Level / Floor', width: 18 },
  { key: 'defaultDiscipline', header: 'Default Discipline', width: 22 },
  { key: 'defaultContractor', header: 'Default Contractor', width: 24 },
  { key: 'viewpointHint', header: 'Visual Landmarks / Viewpoint Hint', width: 34 },
  { key: 'linkedDesignDocIds', header: 'Linked Drawing IDs (comma-separated)', width: 26 },
  { key: 'linkedScheduleWbsIds', header: 'Linked Schedule WBS IDs (comma-separated)', width: 28 },
  { key: 'linkedScheduleActivityCodes', header: 'Linked Activity Codes (comma-separated)', width: 28 },
  { key: 'rationale', header: 'Notes / Rationale', width: 32 },
] as const;

const SAMPLE_ROWS = [
  {
    zoneCode: 'Z-01',
    name: 'Zone A - Tower 1 Foundation & Raft',
    sector: 'North Sector / Tower 1',
    level: 'Basement B2',
    defaultDiscipline: 'Civil & Structural',
    defaultContractor: 'Apex Civil Works',
    viewpointHint: 'Grid A1-D4 facing east tower crane mast',
    linkedDesignDocIds: '',
    linkedScheduleWbsIds: '',
    linkedScheduleActivityCodes: '',
    rationale: 'Primary structural raft & waterproofing zone',
  },
  {
    zoneCode: 'Z-02',
    name: 'Zone B - Podium Slab & Transfer Deck',
    sector: 'Central Podium',
    level: 'Level 01',
    defaultDiscipline: 'Civil & Structural',
    defaultContractor: 'Apex Civil Works',
    viewpointHint: 'Main atrium opening looking toward Grid E6',
    linkedDesignDocIds: '',
    linkedScheduleWbsIds: '',
    linkedScheduleActivityCodes: '',
    rationale: 'Post-tensioned transfer slab and ramp interface',
  },
  {
    zoneCode: 'Z-03',
    name: 'Zone C - Main MEP Plantroom & Risers',
    sector: 'Service Core',
    level: 'Basement B1',
    defaultDiscipline: 'MEP',
    defaultContractor: 'ElectroMech JV',
    viewpointHint: 'Chiller yard entry corridor and main duct risers',
    linkedDesignDocIds: '',
    linkedScheduleWbsIds: '',
    linkedScheduleActivityCodes: '',
    rationale: 'HVAC chillers, electrical switchgear, and fire pumps',
  },
  {
    zoneCode: 'Z-04',
    name: 'Zone D - Curtain Wall & South Facade',
    sector: 'South Elevation',
    level: 'Levels 02-08',
    defaultDiscipline: 'Architectural & Facade',
    defaultContractor: 'Skyline Facades',
    viewpointHint: 'South boulevard view showing unitized glazing bays',
    linkedDesignDocIds: '',
    linkedScheduleWbsIds: '',
    linkedScheduleActivityCodes: '',
    rationale: 'Exterior unitized curtain wall and weatherproofing',
  },
];

function neutralizeExcelFormula(val: string | undefined): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (/^[=+\-@\t\r]/.test(s)) {
    return `'${s}`;
  }
  return s;
}

export async function buildZoningExcelTemplateBuffer(params: {
  projectName: string;
  projectCode: string;
  existingLocations?: SiteLocation[];
  includeCurrent?: boolean;
}): Promise<{ buffer: Buffer; fileName: string }> {
  const { projectName, projectCode, existingLocations = [], includeCurrent = false } = params;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'PMO-Digital Twin';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Site Zones & Locations', {
    views: [{ state: 'frozen', ySplit: 1 }],
  });

  sheet.columns = TEMPLATE_COLUMNS.map((c) => ({
    header: c.header,
    key: c.key,
    width: c.width,
  }));

  const headerRow = sheet.getRow(1);
  headerRow.height = 26;
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10, name: 'Calibri' };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      bottom: { style: 'thin', color: { argb: 'FF334155' } },
      right: { style: 'thin', color: { argb: 'FF334155' } },
    };
  });

  const rowsToWrite =
    includeCurrent && existingLocations.length > 0
      ? existingLocations.map((loc, idx) => ({
          zoneCode: neutralizeExcelFormula(loc.zoneCode || `Z-${String(idx + 1).padStart(2, '0')}`),
          name: neutralizeExcelFormula(loc.name),
          sector: neutralizeExcelFormula(loc.sector),
          level: neutralizeExcelFormula(loc.level),
          defaultDiscipline: neutralizeExcelFormula(loc.defaultDiscipline),
          defaultContractor: neutralizeExcelFormula(loc.defaultContractor),
          viewpointHint: neutralizeExcelFormula(loc.viewpointHint || ''),
          linkedDesignDocIds: neutralizeExcelFormula((loc.linkedDesignDocIds || []).join(', ')),
          linkedScheduleWbsIds: neutralizeExcelFormula((loc.linkedScheduleWbsIds || []).join(', ')),
          linkedScheduleActivityCodes: neutralizeExcelFormula((loc.linkedScheduleActivityCodes || []).join(', ')),
          rationale: neutralizeExcelFormula(loc.rationale || ''),
        }))
      : SAMPLE_ROWS;

  for (const rowObj of rowsToWrite) {
    const r = sheet.addRow(rowObj);
    r.height = 22;
    r.eachCell({ includeEmpty: true }, (cell) => {
      cell.font = { size: 10, name: 'Calibri', color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      cell.border = {
        bottom: { style: 'hair', color: { argb: 'FFCBD5E1' } },
        right: { style: 'hair', color: { argb: 'FFE2E8F0' } },
      };
    });
  }

  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: TEMPLATE_COLUMNS.length },
  };

  // Second sheet: clear plain-English instructions
  const guide = workbook.addWorksheet('Instructions');
  guide.columns = [
    { header: 'Field / Step', key: 'field', width: 34 },
    { header: 'Required?', key: 'required', width: 14 },
    { header: 'How to Fill In', key: 'desc', width: 72 },
  ];
  const gHeader = guide.getRow(1);
  gHeader.height = 24;
  gHeader.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10, name: 'Calibri' };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  const guideRows = [
    {
      field: 'Project',
      required: 'Info',
      desc: `${projectName} (${projectCode}) — Edit the "Site Zones & Locations" tab and upload this file back into the app.`,
    },
    {
      field: 'Zone Code',
      required: 'Optional',
      desc: 'Short identifier such as Z-01, Z-02, BLDG-A, or AREA-3. Auto-generated if left blank.',
    },
    {
      field: 'Location / Zone Name *',
      required: 'Required',
      desc: 'Unique name of the construction zone or site location (e.g., "Zone A - Tower 1 Foundation"). Duplicate names are skipped.',
    },
    {
      field: 'Sector / Building',
      required: 'Optional',
      desc: 'Building, sector, or sub-zone grouping (defaults to "General Sector" if empty).',
    },
    {
      field: 'Level / Floor',
      required: 'Optional',
      desc: 'Floor, elevation, or level (defaults to "All Levels" if empty).',
    },
    {
      field: 'Default Discipline',
      required: 'Optional',
      desc: 'Primary engineering trade (e.g., Civil & Structural, MEP, Architectural, Facade, HSE).',
    },
    {
      field: 'Default Contractor',
      required: 'Optional',
      desc: 'Assigned contractor or package name for this location.',
    },
    {
      field: 'Visual Landmarks / Viewpoint Hint',
      required: 'Optional',
      desc: 'Gridlines or visual landmarks to help Site Capture AI match photos to this location automatically.',
    },
    {
      field: 'Linked Drawing / WBS / Activity Codes',
      required: 'Optional',
      desc: 'Comma-separated IDs (e.g., "A1010, A1020") to link this zone to drawings or Primavera P6 schedule items.',
    },
    {
      field: 'Accepted File Formats',
      required: 'Info',
      desc: 'Upload .xlsx, .xlsm, or .csv files up to 5 MB (up to 500 zones per upload). Keep row 1 as the header row.',
    },
  ];
  for (const gr of guideRows) {
    const row = guide.addRow(gr);
    row.height = 24;
    row.eachCell((cell) => {
      cell.font = { size: 10, name: 'Calibri', color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    });
  }

  const rawArrayBuffer = await workbook.xlsx.writeBuffer();
  const buffer = Buffer.from(rawArrayBuffer);
  const safeCode = (projectCode || 'PMO').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 32);
  const suffix = includeCurrent && existingLocations.length > 0 ? 'Current_Zones' : 'Zoning_Template';
  return {
    buffer,
    fileName: `${safeCode}_Site_${suffix}.xlsx`,
  };
}

function normalizeHeaderKey(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/\*+/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

type CanonicalColumnKey =
  | 'zoneCode'
  | 'name'
  | 'sector'
  | 'level'
  | 'defaultDiscipline'
  | 'defaultContractor'
  | 'viewpointHint'
  | 'linkedDesignDocIds'
  | 'linkedScheduleWbsIds'
  | 'linkedScheduleActivityCodes'
  | 'rationale';

function mapHeaderToCanonicalKey(rawHeader: string): CanonicalColumnKey | null {
  const h = normalizeHeaderKey(rawHeader);
  if (!h) return null;

  if (
    h === 'zone code' ||
    h === 'code' ||
    h === 'zone id' ||
    h === 'location code' ||
    h === 'location id' ||
    h === 'zone no' ||
    h === 'zone number' ||
    h === 'area code' ||
    h === 'area id' ||
    h === 'ref' ||
    h === 'ref code' ||
    h === 'id'
  ) {
    return 'zoneCode';
  }
  if (
    h === 'location zone name' ||
    h === 'zone location name' ||
    h === 'location name' ||
    h === 'zone name' ||
    h === 'location' ||
    h === 'zone' ||
    h === 'name' ||
    h === 'area name' ||
    h === 'site location' ||
    h === 'site zone' ||
    h === 'zone title' ||
    h === 'location title' ||
    h === 'zone description' ||
    h === 'location description' ||
    h === 'area description' ||
    h === 'space name' ||
    h === 'room name'
  ) {
    return 'name';
  }
  if (
    h === 'sector building' ||
    h === 'sector' ||
    h === 'building' ||
    h === 'block' ||
    h === 'tower' ||
    h === 'wing' ||
    h === 'sub zone' ||
    h === 'subzone' ||
    h === 'area sector' ||
    h === 'area' ||
    h === 'plot' ||
    h === 'parcel' ||
    h === 'precinct'
  ) {
    return 'sector';
  }
  if (
    h === 'level floor' ||
    h === 'level' ||
    h === 'floor' ||
    h === 'elevation' ||
    h === 'storey' ||
    h === 'story' ||
    h === 'tier' ||
    h === 'deck' ||
    h === 'basement'
  ) {
    return 'level';
  }
  if (
    h === 'default discipline' ||
    h === 'discipline' ||
    h === 'trade' ||
    h === 'package discipline' ||
    h === 'engineering discipline' ||
    h === 'scope' ||
    h === 'work package'
  ) {
    return 'defaultDiscipline';
  }
  if (
    h === 'default contractor' ||
    h === 'contractor' ||
    h === 'subcontractor' ||
    h === 'vendor' ||
    h === 'package' ||
    h === 'contractor name' ||
    h === 'assigned contractor'
  ) {
    return 'defaultContractor';
  }
  if (
    h === 'visual landmarks viewpoint hint' ||
    h === 'viewpoint hint' ||
    h === 'visual landmarks' ||
    h === 'landmarks' ||
    h === 'viewpoint' ||
    h === 'hint' ||
    h === 'gridline' ||
    h === 'gridlines' ||
    h === 'grid' ||
    h === 'coordinates'
  ) {
    return 'viewpointHint';
  }
  if (h.includes('drawing') || h.includes('design doc')) {
    return 'linkedDesignDocIds';
  }
  if (h.includes('wbs')) {
    return 'linkedScheduleWbsIds';
  }
  if (h.includes('activity') || h.includes('activities')) {
    return 'linkedScheduleActivityCodes';
  }
  if (
    h === 'notes rationale' ||
    h === 'notes' ||
    h === 'rationale' ||
    h === 'description' ||
    h === 'remarks' ||
    h === 'comment' ||
    h === 'comments'
  ) {
    return 'rationale';
  }
  return null;
}

function extractExcelCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value).trim();
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return value.richText.map((part) => part.text || '').join('').trim();
    }
    if ('text' in value && typeof value.text === 'string') {
      return value.text.trim();
    }
    if ('result' in value && value.result !== undefined && value.result !== null) {
      return extractExcelCellText(value.result as ExcelJS.CellValue);
    }
  }
  return '';
}

function detectCsvDelimiter(sample: string): ',' | ';' | '\t' {
  const firstLine = sample.split(/\r?\n/).find((l) => l.trim().length > 0) || '';
  const countOutsideQuotes = (delim: string) => {
    let inQuotes = false;
    let count = 0;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i];
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === delim) count += 1;
    }
    return count;
  };
  const tabs = countOutsideQuotes('\t');
  const semis = countOutsideQuotes(';');
  const commas = countOutsideQuotes(',');
  if (tabs > commas && tabs >= semis && tabs > 0) return '\t';
  if (semis > commas && semis > 0) return ';';
  return ',';
}

function parseCsvTextToMatrix(csvText: string): string[][] {
  const cleaned = csvText.replace(/^\uFEFF/, '');
  const delimiter = detectCsvDelimiter(cleaned);
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          currentCell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentCell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentCell.trim());
      currentCell = '';
    } else if (ch === '\r') {
      if (cleaned[i + 1] === '\n') i += 1;
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else if (ch === '\n') {
      currentRow.push(currentCell.trim());
      rows.push(currentRow);
      currentRow = [];
      currentCell = '';
    } else {
      currentCell += ch;
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim());
    rows.push(currentRow);
  }

  return rows.filter((row) => row.some((c) => c.trim().length > 0));
}

function decodeXmlEntities(raw: string): string {
  return raw
    .replace(/_x([0-9A-Fa-f]{4})_/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCharCode(code) : '';
    })
    .replace(/&#x([0-9A-Fa-f]+);/g, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([A-Za-z0-9_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRe.exec(attrSource)) !== null) {
    attrs[match[1]] = decodeXmlEntities(match[2] ?? match[3] ?? '');
  }
  return attrs;
}

function colRefToZeroBasedIndex(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!letters) return -1;
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function normalizeZipPath(p: string): string {
  const parts = p.replace(/\\/g, '/').replace(/^\/+/, '').split('/');
  const resolved: string[] = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') {
      resolved.pop();
    } else {
      resolved.push(part);
    }
  }
  return resolved.join('/').toLowerCase();
}

function extractTextFromXmlFragment(xml: string): string {
  // Remove phonetic run tags (<rPh>...</rPh>) so they don't duplicate text
  const withoutPhonetic = xml.replace(/<(?:[A-Za-z0-9_-]+:)?rPh\b[^>]*>[\s\S]*?<\/(?:[A-Za-z0-9_-]+:)?rPh>/gi, '');
  const parts: string[] = [];
  const tRe = /<(?:[A-Za-z0-9_-]+:)?t(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?t>/gi;
  let match: RegExpExecArray | null;
  while ((match = tRe.exec(withoutPhonetic)) !== null) {
    parts.push(decodeXmlEntities(match[1]));
  }
  return parts.join('').trim();
}

function parseSharedStringsXml(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<(?:[A-Za-z0-9_-]+:)?si(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?si>/gi;
  let match: RegExpExecArray | null;
  while ((match = siRe.exec(xml)) !== null) {
    strings.push(extractTextFromXmlFragment(match[1]));
  }
  return strings;
}

function parseWorksheetXmlToMatrix(xml: string, sharedStrings: string[]): string[][] {
  const matrix: string[][] = [];
  const rowRe = /<(?:[A-Za-z0-9_-]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?row>/gi;
  const cellRe = /<(?:[A-Za-z0-9_-]+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?c>)/gi;

  let rowMatch: RegExpExecArray | null;
  while ((rowMatch = rowRe.exec(xml)) !== null) {
    if (matrix.length > MAX_IMPORT_ROWS + 50) break;
    const rowBody = rowMatch[1];
    const rowValues: string[] = [];
    let fallbackCol = 0;

    cellRe.lastIndex = 0;
    let cellMatch: RegExpExecArray | null;
    while ((cellMatch = cellRe.exec(rowBody)) !== null) {
      const attrs = parseXmlAttributes(cellMatch[1] || '');
      const cellBody = cellMatch[2] || '';
      const explicitCol = attrs.r ? colRefToZeroBasedIndex(attrs.r) : -1;
      const colIdx = explicitCol >= 0 ? explicitCol : fallbackCol;
      fallbackCol = colIdx + 1;

      if (colIdx < 0 || colIdx >= 40) continue;

      let cellText = '';
      const cellType = (attrs.t || '').toLowerCase();

      if (cellType === 'inlinestr') {
        cellText = extractTextFromXmlFragment(cellBody);
      } else {
        const vMatch = /<(?:[A-Za-z0-9_-]+:)?v(?:\s[^>]*)?>([\s\S]*?)<\/(?:[A-Za-z0-9_-]+:)?v>/i.exec(cellBody);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]).trim() : '';

        if (cellType === 's') {
          const idx = Number.parseInt(rawV, 10);
          cellText = Number.isFinite(idx) && idx >= 0 && idx < sharedStrings.length ? sharedStrings[idx] : '';
        } else if (cellType === 'b') {
          cellText = rawV === '1' ? 'TRUE' : rawV === '0' ? 'FALSE' : rawV;
        } else if (cellType === 'e') {
          cellText = '';
        } else if (rawV) {
          cellText = rawV;
        } else if (cellBody.includes('<is') || cellBody.includes(':is')) {
          cellText = extractTextFromXmlFragment(cellBody);
        }
      }

      while (rowValues.length <= colIdx) rowValues.push('');
      rowValues[colIdx] = cellText.trim();
    }

    if (rowValues.some((v) => v.length > 0)) {
      matrix.push(rowValues);
    }
  }

  return matrix;
}

interface ExtractedSheetMatrix {
  name: string;
  matrix: string[][];
}

function readZipEntryUtf8(entry: AdmZip.IZipEntry): string {
  const headerSize = entry.header?.size || 0;
  if (headerSize > MAX_XML_ENTRY_BYTES) {
    throw new Error('Spreadsheet XML entry exceeds safe size limit.');
  }
  const data = entry.getData();
  if (data.length > MAX_XML_ENTRY_BYTES) {
    throw new Error('Spreadsheet XML entry exceeds safe size limit.');
  }
  return data.toString('utf8');
}

/**
 * Hardened direct OOXML ZIP+XML reader that ignores styles, themes, calcChain, metadata,
 * drawings, comments, and Excel 365 extensions that frequently cause ExcelJS 4.x to throw.
 */
function parseXlsxViaAdmZip(buffer: Buffer): ExtractedSheetMatrix[] {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (entries.length === 0) {
    throw new Error('Archive has no entries.');
  }
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error('Workbook contains too many embedded files.');
  }

  const entryMap = new Map<string, AdmZip.IZipEntry>();
  for (const e of entries) {
    if (!e.isDirectory) {
      entryMap.set(normalizeZipPath(e.entryName), e);
    }
  }

  // Load shared strings if present
  const sharedStringsEntry = entryMap.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsEntry ? parseSharedStringsXml(readZipEntryUtf8(sharedStringsEntry)) : [];

  // Map relationship IDs from xl/_rels/workbook.xml.rels
  const relIdToPath = new Map<string, string>();
  const relsEntry = entryMap.get('xl/_rels/workbook.xml.rels');
  if (relsEntry) {
    const relsXml = readZipEntryUtf8(relsEntry);
    const relRe = /<(?:[A-Za-z0-9_-]+:)?Relationship\b([^>]*)\/?>/gi;
    let m: RegExpExecArray | null;
    while ((m = relRe.exec(relsXml)) !== null) {
      const attrs = parseXmlAttributes(m[1] || '');
      const id = attrs.Id || attrs.id;
      const target = attrs.Target || attrs.target;
      if (id && target) {
        const normalized = target.startsWith('/')
          ? normalizeZipPath(target)
          : normalizeZipPath(target.startsWith('xl/') ? target : `xl/${target}`);
        relIdToPath.set(id, normalized);
      }
    }
  }

  // Enumerate ordered sheets from xl/workbook.xml
  const orderedSheets: { name: string; path: string }[] = [];
  const wbEntry = entryMap.get('xl/workbook.xml');
  if (wbEntry) {
    const wbXml = readZipEntryUtf8(wbEntry);
    const sheetRe = /<(?:[A-Za-z0-9_-]+:)?sheet\b([^>]*)\/?>/gi;
    let m: RegExpExecArray | null;
    let idx = 1;
    while ((m = sheetRe.exec(wbXml)) !== null) {
      const attrs = parseXmlAttributes(m[1] || '');
      const name = attrs.name || `Sheet ${idx}`;
      const rId = attrs['r:id'] || attrs['ns:id'] || attrs.id || '';
      const resolvedPath = (rId && relIdToPath.get(rId)) || `xl/worksheets/sheet${idx}.xml`;
      orderedSheets.push({ name, path: resolvedPath });
      idx += 1;
    }
  }

  // Fallback discovery if workbook.xml didn't map worksheet entries
  if (orderedSheets.length === 0) {
    const discovered = Array.from(entryMap.keys())
      .filter((p) => p.startsWith('xl/worksheets/sheet') && p.endsWith('.xml'))
      .sort();
    discovered.forEach((p, idx) => {
      orderedSheets.push({ name: `Sheet ${idx + 1}`, path: p });
    });
  }

  const results: ExtractedSheetMatrix[] = [];
  for (const s of orderedSheets) {
    const wsEntry = entryMap.get(s.path);
    if (!wsEntry) continue;
    const wsXml = readZipEntryUtf8(wsEntry);
    const matrix = parseWorksheetXmlToMatrix(wsXml, sharedStrings);
    if (matrix.length > 0) {
      results.push({ name: s.name, matrix });
    }
  }

  return results;
}

async function parseXlsxViaExcelJs(buffer: Buffer): Promise<ExtractedSheetMatrix[]> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);

  const results: ExtractedSheetMatrix[] = [];
  for (const sheet of workbook.worksheets) {
    const matrix: string[][] = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      if (matrix.length > MAX_IMPORT_ROWS + 50) return;
      const values: string[] = [];
      const colCount = Math.min(40, Math.max(row.cellCount, TEMPLATE_COLUMNS.length));
      for (let c = 1; c <= colCount; c++) {
        values.push(extractExcelCellText(row.getCell(c).value));
      }
      if (values.some((v) => v.length > 0)) {
        matrix.push(values);
      }
    });
    if (matrix.length > 0) {
      results.push({ name: sheet.name, matrix });
    }
  }
  return results;
}

function locateHeaderRow(matrix: string[][]): { headerRowIdx: number; colMap: Map<number, CanonicalColumnKey> } {
  for (let r = 0; r < Math.min(20, matrix.length); r++) {
    const candidateMap = new Map<number, CanonicalColumnKey>();
    matrix[r].forEach((cellText, colIdx) => {
      const mapped = mapHeaderToCanonicalKey(cellText);
      if (mapped && !Array.from(candidateMap.values()).includes(mapped)) {
        candidateMap.set(colIdx, mapped);
      }
    });
    if (Array.from(candidateMap.values()).includes('name')) {
      return { headerRowIdx: r, colMap: candidateMap };
    }
  }
  return { headerRowIdx: -1, colMap: new Map() };
}

function selectBestWorksheet(sheets: ExtractedSheetMatrix[]): {
  sheetName: string;
  matrix: string[][];
  headerRowIdx: number;
  colMap: Map<number, CanonicalColumnKey>;
} | null {
  if (sheets.length === 0) return null;

  // Rank sheets: prefer sheets named with zone/location, then non-Instructions sheets, then others
  const ranked = [...sheets].sort((a, b) => {
    const score = (name: string) => {
      const n = name.toLowerCase();
      if (n.includes('instruction') || n.includes('readme') || n.includes('guide')) return 0;
      if (n.includes('zone') || n.includes('location')) return 3;
      return 2;
    };
    return score(b.name) - score(a.name);
  });

  // Return the highest-ranked sheet that contains a recognizable header row
  for (const sheet of ranked) {
    const found = locateHeaderRow(sheet.matrix);
    if (found.headerRowIdx !== -1) {
      return {
        sheetName: sheet.name,
        matrix: sheet.matrix,
        headerRowIdx: found.headerRowIdx,
        colMap: found.colMap,
      };
    }
  }

  // Fallback to top-ranked sheet so caller returns a helpful header error
  const first = ranked[0];
  return {
    sheetName: first.name,
    matrix: first.matrix,
    headerRowIdx: -1,
    colMap: new Map(),
  };
}

function inspectFileSignatureError(buffer: Buffer): { error?: string; treatAsTextCsv?: boolean } {
  const headAscii = buffer.subarray(0, Math.min(buffer.length, 512)).toString('utf8').trimStart().toLowerCase();

  // Check if someone uploaded an HTML file (e.g., downloaded before the binary download fix)
  if (
    headAscii.startsWith('<!doctype html') ||
    headAscii.startsWith('<html') ||
    headAscii.startsWith('<head') ||
    headAscii.startsWith('<body') ||
    headAscii.includes('<html ')
  ) {
    return {
      error:
        'This file contains an HTML web page instead of an Excel spreadsheet. Click "Download Excel Template (.xlsx)" to download a fresh template, fill it in, and upload it again.',
    };
  }

  // Check OLE2 Compound Document header (D0 CF 11 E0 A1 B1 1A E1): password-protected .xlsx OR legacy .xls
  const isOle2 =
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1;

  if (isOle2) {
    const utf16Sample = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('utf16le');
    const latinSample = buffer.subarray(0, Math.min(buffer.length, 4096)).toString('latin1');
    if (utf16Sample.includes('EncryptedPackage') || latinSample.includes('EncryptedPackage')) {
      return {
        error:
          'This Excel workbook is password-protected or encrypted. Remove the password in Excel (File → Info → Protect Workbook), save it, and upload again.',
      };
    }
    return {
      error:
        'This appears to be a legacy Excel 97-2003 (.xls) workbook. Open it in Excel, select Save As → Excel Workbook (.xlsx) or CSV (.csv), and upload again.',
    };
  }

  // ZIP / OOXML magic bytes: PK (0x50 0x4B)
  const isZip = buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  if (!isZip) {
    // Check if it's actually plain text / CSV / TSV saved with an .xlsx filename
    const sampleLen = Math.min(buffer.length, 2048);
    let controlCount = 0;
    for (let i = 0; i < sampleLen; i++) {
      const b = buffer[i];
      if (b === 0 || (b < 9) || (b > 13 && b < 32)) {
        controlCount += 1;
      }
    }
    const isLikelyText = sampleLen > 0 && controlCount / sampleLen < 0.02 && (headAscii.includes(',') || headAscii.includes(';') || headAscii.includes('\t'));
    if (isLikelyText) {
      return { treatAsTextCsv: true };
    }
    return {
      error:
        'This file is not a valid .xlsx Excel workbook. Open it in Excel, select Save As → Excel Workbook (.xlsx) or CSV (.csv), and upload it again.',
    };
  }

  return {};
}

function splitCommaCodes(raw: string, maxItems: number): string[] {
  return String(raw || '')
    .split(/[;,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, maxItems);
}

function cleanText(raw: string, maxLen: number): string {
  return String(raw || '')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .trim()
    .slice(0, maxLen);
}

export async function parseZoningSpreadsheetBuffer(params: {
  fileName: string;
  buffer: Buffer;
}): Promise<ParsedZoningSpreadsheetResult> {
  const { fileName, buffer } = params;

  if (!buffer || buffer.length === 0) {
    throw new Error('The uploaded spreadsheet file is empty.');
  }
  if (buffer.length > MAX_SPREADSHEET_BYTES) {
    throw new Error('Spreadsheet exceeds the 5 MB file size limit.');
  }

  const ext = (fileName.split('.').pop() || '').toLowerCase();
  if (ext === 'xls') {
    throw new Error('Legacy .xls format is not supported directly. Open the file in Excel, choose Save As → Excel Workbook (.xlsx) or CSV (.csv), and upload again.');
  }
  if (ext !== 'xlsx' && ext !== 'xlsm' && ext !== 'csv') {
    throw new Error('Unsupported file format. Please upload an Excel (.xlsx / .xlsm) or CSV (.csv) file using the provided template.');
  }

  let sheets: ExtractedSheetMatrix[] = [];

  if (ext === 'csv') {
    const csvMatrix = parseCsvTextToMatrix(buffer.toString('utf8'));
    sheets = [{ name: 'CSV', matrix: csvMatrix }];
  } else {
    const sig = inspectFileSignatureError(buffer);
    if (sig.error) {
      throw new Error(sig.error);
    }

    if (sig.treatAsTextCsv) {
      const csvMatrix = parseCsvTextToMatrix(buffer.toString('utf8'));
      sheets = [{ name: 'CSV', matrix: csvMatrix }];
    } else {
      // Tier 1: Try ExcelJS first; Tier 2: Automatically fall back to hardened direct OOXML ZIP+XML reader
      let excelJsErr: unknown = null;
      try {
        sheets = await parseXlsxViaExcelJs(buffer);
      } catch (err) {
        excelJsErr = err;
        sheets = [];
      }

      if (sheets.length === 0) {
        try {
          sheets = parseXlsxViaAdmZip(buffer);
          if (excelJsErr) {
            console.warn(
              '[zoningExcel] ExcelJS could not load workbook; recovered cleanly via OOXML ZIP reader:',
              excelJsErr instanceof Error ? excelJsErr.message : String(excelJsErr)
            );
          }
        } catch (zipErr) {
          console.error('[zoningExcel] Failed to parse workbook with both ExcelJS and OOXML ZIP reader:', {
            fileName,
            byteLength: buffer.length,
            excelJsError: excelJsErr instanceof Error ? excelJsErr.message : String(excelJsErr),
            zipError: zipErr instanceof Error ? zipErr.message : String(zipErr),
          });
          throw new Error(
            'Could not read this Excel file. Make sure it is a valid .xlsx workbook (not password-protected or corrupted), or save it as CSV (.csv) and upload again.'
          );
        }
      }
    }
  }

  const selected = selectBestWorksheet(sheets);
  if (!selected || selected.matrix.length < 2) {
    throw new Error('The spreadsheet must contain a header row and at least one zone/location row.');
  }

  const { sheetName, matrix, headerRowIdx, colMap } = selected;

  if (headerRowIdx === -1) {
    throw new Error(
      'Could not find a "Location / Zone Name" column header. Download the provided Excel template and keep row 1 as the column headers.'
    );
  }

  const zones: ProposedZoneLocation[] = [];
  const warnings: string[] = [];
  const seenNames = new Set<string>();
  const dataRows = matrix.slice(headerRowIdx + 1);
  let totalRowsRead = 0;

  for (let i = 0; i < dataRows.length; i++) {
    const row = dataRows[i];
    if (!row || !row.some((cell) => cell.trim().length > 0)) continue;

    if (zones.length >= MAX_IMPORT_ROWS) {
      warnings.push(`Reached the ${MAX_IMPORT_ROWS}-row limit. Remaining rows were skipped.`);
      break;
    }

    totalRowsRead += 1;
    const rowNum = headerRowIdx + i + 2;
    const record: Record<CanonicalColumnKey, string> = {
      zoneCode: '',
      name: '',
      sector: '',
      level: '',
      defaultDiscipline: '',
      defaultContractor: '',
      viewpointHint: '',
      linkedDesignDocIds: '',
      linkedScheduleWbsIds: '',
      linkedScheduleActivityCodes: '',
      rationale: '',
    };

    for (const [colIdx, key] of colMap.entries()) {
      record[key] = row[colIdx] ?? '';
    }

    const name = cleanText(record.name, 120);
    if (!name) {
      warnings.push(`Row ${rowNum} skipped: missing Location / Zone Name.`);
      continue;
    }

    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) {
      warnings.push(`Row ${rowNum} skipped: duplicate location name "${name}".`);
      continue;
    }
    seenNames.add(nameKey);

    const autoCode = `Z-${String(zones.length + 1).padStart(2, '0')}`;
    zones.push({
      tempId: `excel-row-${rowNum}-${zones.length + 1}`,
      zoneCode: cleanText(record.zoneCode, 32) || autoCode,
      name,
      sector: cleanText(record.sector, 80) || 'General Sector',
      level: cleanText(record.level, 80) || 'All Levels',
      defaultDiscipline: cleanText(record.defaultDiscipline, 80) || 'Multi-Discipline',
      defaultContractor: cleanText(record.defaultContractor, 100) || 'Project Team',
      viewpointHint: cleanText(record.viewpointHint, 120) || undefined,
      linkedDesignDocIds: splitCommaCodes(record.linkedDesignDocIds, 40),
      linkedScheduleWbsIds: splitCommaCodes(record.linkedScheduleWbsIds, 40),
      linkedScheduleActivityCodes: splitCommaCodes(record.linkedScheduleActivityCodes, 60),
      rationale: cleanText(record.rationale, 300) || `Imported from Excel (${fileName})`,
      confidence: 'High',
    });
  }

  if (zones.length === 0) {
    throw new Error('No valid zones or locations were found in the uploaded sheet. Make sure the "Location / Zone Name *" column is filled in.');
  }

  return {
    zones,
    warnings,
    totalRowsRead,
    sheetName,
  };
}
