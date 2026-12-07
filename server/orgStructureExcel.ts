import AdmZip from 'adm-zip';
import ExcelJS from 'exceljs';
import type {
  OrgEntityGroup,
  OrgMemberStatus,
  ProjectOrgMember,
  ProposedOrgMember,
} from '../src/types/pmo.ts';

const MAX_SPREADSHEET_BYTES = 5 * 1024 * 1024;
const MAX_IMPORT_ROWS = 500;
const MAX_ZIP_ENTRIES = 250;
const MAX_XML_ENTRY_BYTES = 20 * 1024 * 1024;

export interface ParsedOrgSpreadsheetResult {
  members: ProposedOrgMember[];
  warnings: string[];
  totalRowsRead: number;
  sheetName: string;
}

export const ORG_ENTITY_GROUPS: OrgEntityGroup[] = [
  'Owner / Client',
  'PMO / PMC',
  'Design Consultant',
  'Supervision Consultant',
  'Main Contractor',
  'Subcontractor / Specialist',
  'Authority / Third Party',
];

export function normalizeOrgEntityGroup(raw: string | undefined): OrgEntityGroup {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return 'PMO / PMC';
  if (/owner|client|employer|developer|sponsor|investor/.test(v)) return 'Owner / Client';
  if (/pmo|pmc|program\s*manage|project\s*manage|management\s*consultant/.test(v)) return 'PMO / PMC';
  if (/design|architect|bim|engineering\s*studio|aor/.test(v)) return 'Design Consultant';
  if (/supervision|resident|engineer|inspector|qa\/?qc\s*consultant|independent/.test(v)) return 'Supervision Consultant';
  if (/subcontract|specialist|vendor|supplier|package|mep\s*sub|facade\s*sub|steel\s*sub/.test(v)) return 'Subcontractor / Specialist';
  if (/main\s*contract|general\s*contract|contractor|epc|builder|construction\s*co/.test(v)) return 'Main Contractor';
  if (/authority|municipality|utility|regulator|civil\s*defense|third\s*party|government/.test(v)) return 'Authority / Third Party';
  return 'PMO / PMC';
}

export function normalizeOrgMemberStatus(raw: string | undefined): OrgMemberStatus {
  const v = String(raw ?? '').trim().toLowerCase();
  if (/vacant|tbd|open|unfilled|hiring/.test(v)) return 'Vacant';
  if (/mobiliz|onboarding|pending|joining/.test(v)) return 'Mobilizing';
  return 'Active';
}

const TEMPLATE_COLUMNS = [
  { key: 'positionCode', header: 'Position Code', width: 15 },
  { key: 'roleTitle', header: 'Role / Position Title *', width: 32 },
  { key: 'fullName', header: 'Full Name *', width: 26 },
  { key: 'reportsToRef', header: 'Reports To (Position Code, Role, or Name)', width: 32 },
  { key: 'entityGroup', header: 'Entity Group', width: 24 },
  { key: 'companyName', header: 'Company / Organization', width: 26 },
  { key: 'department', header: 'Department / Discipline', width: 24 },
  { key: 'email', header: 'Email Address', width: 28 },
  { key: 'phone', header: 'Phone Number', width: 18 },
  { key: 'employmentNumber', header: 'Employment Number (Optional)', width: 22 },
  { key: 'idNumber', header: 'ID Number (Optional)', width: 22 },
  { key: 'locationOrZone', header: 'Site Zone / Office Location', width: 24 },
  { key: 'approvalAuthority', header: 'Approval Authority', width: 24 },
  { key: 'responsibilities', header: 'Key Responsibilities / Scope', width: 36 },
  { key: 'status', header: 'Status (Active / Vacant / Mobilizing)', width: 20 },
] as const;

const SAMPLE_ROWS = [
  {
    positionCode: 'EXEC-01',
    roleTitle: 'Employer Representative / Sponsor',
    fullName: 'Eng. Khalid Al-Mansoor',
    reportsToRef: '',
    entityGroup: 'Owner / Client',
    companyName: 'Client Development Co.',
    department: 'Executive Board',
    email: 'k.almansoor@client-dev.com',
    phone: '+966 50 111 2200',
    employmentNumber: 'EMP-1001',
    idNumber: 'ID-7841001920',
    locationOrZone: 'Head Office',
    approvalAuthority: 'Final Executive Sign-off',
    responsibilities: 'Budget governance, major VO approval, strategic sign-off',
    status: 'Active',
  },
  {
    positionCode: 'PMO-01',
    roleTitle: 'Project Director (PMC)',
    fullName: 'Eng. Sarah Al-Qahtani',
    reportsToRef: 'EXEC-01',
    entityGroup: 'PMO / PMC',
    companyName: 'Apex PMC Consultants',
    department: 'Project Management Office',
    email: 's.alqahtani@apex-pmc.com',
    phone: '+966 50 222 3300',
    employmentNumber: 'EMP-2014',
    idNumber: 'ID-7842014881',
    locationOrZone: 'Site PMO Office',
    approvalAuthority: 'PMO Governance Approval',
    responsibilities: 'Program delivery, stakeholder alignment, monthly reporting',
    status: 'Active',
  },
  {
    positionCode: 'PMO-02',
    roleTitle: 'Planning & Controls Manager',
    fullName: 'David Park',
    reportsToRef: 'PMO-01',
    entityGroup: 'PMO / PMC',
    companyName: 'Apex PMC Consultants',
    department: 'Project Controls',
    email: 'd.park@apex-pmc.com',
    phone: '+966 50 222 3310',
    employmentNumber: 'EMP-2048',
    idNumber: '',
    locationOrZone: 'Site PMO Office',
    approvalAuthority: 'Schedule Verification',
    responsibilities: 'P6 schedule reviews, critical path & earned value analysis',
    status: 'Active',
  },
  {
    positionCode: 'CTR-01',
    roleTitle: 'Main Contractor Project Manager',
    fullName: 'Eng. Omar Al-Farsi',
    reportsToRef: 'PMO-01',
    entityGroup: 'Main Contractor',
    companyName: 'BuildCore Contracting',
    department: 'Construction Operations',
    email: 'o.alfarsi@buildcore.com',
    phone: '+966 55 444 5500',
    employmentNumber: 'CTR-8821',
    idNumber: '',
    locationOrZone: 'Main Site Compound',
    approvalAuthority: 'Contractor Execution Lead',
    responsibilities: 'Site construction delivery, manpower, HSE & subcontractor coordination',
    status: 'Active',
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

export async function buildOrgStructureExcelTemplateBuffer(params: {
  projectName: string;
  projectCode: string;
  existingMembers?: ProjectOrgMember[];
  includeCurrent?: boolean;
}): Promise<{ buffer: Buffer; fileName: string }> {
  const { projectName, projectCode, existingMembers = [], includeCurrent = false } = params;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'PMO-Digital Twin';
  workbook.created = new Date();

  const sheet = workbook.addWorksheet('Organization Structure', {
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
      fgColor: { argb: 'FF0F172A' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
    cell.border = {
      bottom: { style: 'medium', color: { argb: 'FF1D4ED8' } },
    };
  });

  const idToRef = new Map<string, string>();
  for (const m of existingMembers) {
    idToRef.set(m.id, m.positionCode || m.roleTitle || m.fullName);
  }

  const rowsToWrite =
    includeCurrent && existingMembers.length > 0
      ? existingMembers.map((m) => ({
          positionCode: neutralizeExcelFormula(m.positionCode),
          roleTitle: neutralizeExcelFormula(m.roleTitle),
          fullName: neutralizeExcelFormula(m.fullName),
          reportsToRef: neutralizeExcelFormula(m.parentId ? idToRef.get(m.parentId) || '' : ''),
          entityGroup: m.entityGroup,
          companyName: neutralizeExcelFormula(m.companyName),
          department: neutralizeExcelFormula(m.department),
          email: neutralizeExcelFormula(m.email),
          phone: neutralizeExcelFormula(m.phone),
          employmentNumber: neutralizeExcelFormula(m.employmentNumber),
          idNumber: neutralizeExcelFormula(m.idNumber),
          locationOrZone: neutralizeExcelFormula(m.locationOrZone),
          approvalAuthority: neutralizeExcelFormula(m.approvalAuthority),
          responsibilities: neutralizeExcelFormula(m.responsibilities),
          status: m.status,
        }))
      : SAMPLE_ROWS;

  rowsToWrite.forEach((row, idx) => {
    const r = sheet.addRow(row);
    r.height = 22;
    r.eachCell((cell) => {
      cell.font = { size: 10, name: 'Calibri', color: { argb: 'FF0F172A' } };
      cell.alignment = { vertical: 'middle', horizontal: 'left', wrapText: true };
      if (idx % 2 === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } };
      }
      cell.border = {
        bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } },
      };
    });
  });

  const infoSheet = workbook.addWorksheet('Instructions');
  infoSheet.columns = [
    { header: 'Field', key: 'field', width: 28 },
    { header: 'Guidance', key: 'guidance', width: 76 },
  ];
  const infoHeader = infoSheet.getRow(1);
  infoHeader.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  infoHeader.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1D4ED8' } };

  const instructions = [
    ['Project', `${projectName} (${projectCode})`],
    ['Required Columns', 'At least "Role / Position Title *" or "Full Name *" must be filled for each row.'],
    ['Reports To', 'Enter the manager\'s Position Code (e.g. PMO-01), Role Title, or Full Name. Leave blank for top-level executives.'],
    ['Valid Entity Groups', ORG_ENTITY_GROUPS.join(' | ')],
    ['Valid Status Values', 'Active | Vacant | Mobilizing'],
    ['Tip', 'You can also upload existing PDF/PNG/JPG org chart diagrams — the AI extractor will map the hierarchy automatically.'],
  ];
  for (const [field, guidance] of instructions) {
    infoSheet.addRow({ field, guidance });
  }

  const arrayBuffer = await workbook.xlsx.writeBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const safeCode = projectCode.replace(/[^a-zA-Z0-9_-]+/g, '_') || 'Project';
  const suffix = includeCurrent && existingMembers.length > 0 ? 'Organization_Export' : 'Organization_Template';
  return {
    buffer,
    fileName: `${safeCode}_${suffix}.xlsx`,
  };
}

// --- Hardened 2-tier Spreadsheet Parser (ExcelJS + OOXML ZIP fallback + CSV) ---

function normalizeHeaderKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[*()[\]{}:/\\-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

type FieldKey =
  | 'positionCode'
  | 'roleTitle'
  | 'fullName'
  | 'reportsToRef'
  | 'entityGroup'
  | 'companyName'
  | 'department'
  | 'email'
  | 'phone'
  | 'employmentNumber'
  | 'idNumber'
  | 'locationOrZone'
  | 'approvalAuthority'
  | 'responsibilities'
  | 'status';

function mapHeaderToField(header: string): FieldKey | null {
  const h = normalizeHeaderKey(header);
  if (!h) return null;
  if (/employment\s*(no|num|number|id|code|#)|employee\s*(no|num|number|id|code|#)|emp\s*(no|num|number|id|#)|staff\s*(no|num|number|id)|badge\s*(no|num|number|id)|payroll/.test(h)) {
    return 'employmentNumber';
  }
  if (/^(national\s*|civil\s*|emirates\s*|gov\s*|government\s*|iqama\s*|passport\s*|resident\s*)?id\s*(no|num|number|#)|^(national id|civil id|emirates id|iqama|passport no|passport number|id number)$/.test(h)) {
    return 'idNumber';
  }
  if (/^(pos|position|role|node|org)?\s*(code|id|no|ref|#)$/.test(h) || h === 'position code' || h === 'id') {
    return 'positionCode';
  }
  if (/report|manager|supervisor|parent|superior|line manager|reports to/.test(h)) {
    return 'reportsToRef';
  }
  if (/role|position|title|designation|job/.test(h)) {
    return 'roleTitle';
  }
  if (/full name|name|person|personnel|member|incumbent|staff|employee name/.test(h)) {
    return 'fullName';
  }
  if (/entity|party|stakeholder|organization type|org type|group|tier|side/.test(h)) {
    return 'entityGroup';
  }
  if (/company|organization|organisation|firm|employer|contractor|consultant/.test(h)) {
    return 'companyName';
  }
  if (/department|dept|division|discipline|unit|section|function|team/.test(h)) {
    return 'department';
  }
  if (/email|e mail|mail/.test(h)) {
    return 'email';
  }
  if (/phone|mobile|tel|contact number|whatsapp/.test(h)) {
    return 'phone';
  }
  if (/zone|location|site|office|area|workplace/.test(h)) {
    return 'locationOrZone';
  }
  if (/authority|approval|sign off|signoff|delegation|doa|raci/.test(h)) {
    return 'approvalAuthority';
  }
  if (/responsibilit|scope|duties|description|notes|remarks/.test(h)) {
    return 'responsibilities';
  }
  if (/status|mobilization|state|availability/.test(h)) {
    return 'status';
  }
  return null;
}

function cellValueToString(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val).trim();
  if (val instanceof Date) return val.toISOString().slice(0, 10);
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((rt: { text?: string }) => rt.text ?? '').join('').trim();
    }
    if (obj.result !== undefined && obj.result !== null) return cellValueToString(obj.result);
    if (typeof obj.hyperlink === 'string') return String(obj.text || obj.hyperlink).trim();
  }
  return String(val).trim();
}

function parseCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/, 1)[0] || '';
  const delimiter = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i += 1) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((c) => c.length > 0)) rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c.length > 0)) rows.push(row);
  return rows;
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)));
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i += 1) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function extractSheetsViaAdmZip(buffer: Buffer): Array<{ name: string; rows: string[][] }> {
  const zip = new AdmZip(buffer);
  const entries = zip.getEntries();
  if (entries.length > MAX_ZIP_ENTRIES) {
    throw new Error('Spreadsheet archive contains too many entries.');
  }

  const readEntryUtf8 = (entryName: string): string | null => {
    const entry = zip.getEntry(entryName);
    if (!entry) return null;
    if (entry.header.size > MAX_XML_ENTRY_BYTES) {
      throw new Error('Spreadsheet XML entry exceeds safety limit.');
    }
    return entry.getData().toString('utf8');
  };

  const sharedStrings: string[] = [];
  const ssXml = readEntryUtf8('xl/sharedStrings.xml');
  if (ssXml) {
    const siMatches = ssXml.match(/<si\b[^>]*>[\s\S]*?<\/si>/g) || [];
    for (const si of siMatches) {
      const tMatches = si.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
      const joined = tMatches
        .map((t) => decodeXmlEntities(t.replace(/^<t\b[^>]*>|<\/t>$/g, '')))
        .join('');
      sharedStrings.push(joined.trim());
    }
  }

  const sheetEntries = entries
    .filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(e.entryName))
    .sort((a, b) => a.entryName.localeCompare(b.entryName));

  const sheets: Array<{ name: string; rows: string[][] }> = [];
  for (const se of sheetEntries) {
    if (se.header.size > MAX_XML_ENTRY_BYTES) continue;
    const xml = se.getData().toString('utf8');
    const rowMatches = xml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || [];
    const rows: string[][] = [];

    for (const rm of rowMatches.slice(0, MAX_IMPORT_ROWS + 30)) {
      const cells: string[] = [];
      const cellMatches = rm.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
      for (const cm of cellMatches) {
        const refMatch = cm.match(/\br="([A-Z]+)\d+"/i);
        const typeMatch = cm.match(/\bt="([^"]+)"/i);
        const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : cells.length;
        const cType = typeMatch ? typeMatch[1] : '';

        let val = '';
        if (cType === 'inlineStr') {
          const tMatches = cm.match(/<t\b[^>]*>([\s\S]*?)<\/t>/g) || [];
          val = tMatches.map((t) => decodeXmlEntities(t.replace(/^<t\b[^>]*>|<\/t>$/g, ''))).join('').trim();
        } else {
          const vMatch = cm.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
          if (vMatch) {
            const raw = decodeXmlEntities(vMatch[1]).trim();
            if (cType === 's') {
              const sIdx = Number(raw);
              val = Number.isInteger(sIdx) && sharedStrings[sIdx] !== undefined ? sharedStrings[sIdx] : '';
            } else {
              val = raw;
            }
          }
        }
        while (cells.length <= colIdx) cells.push('');
        cells[colIdx] = val;
      }
      if (cells.some((c) => c.length > 0)) {
        rows.push(cells);
      }
    }
    sheets.push({ name: se.entryName.replace(/^xl\/worksheets\/|\.xml$/gi, ''), rows });
  }
  return sheets;
}

function parseRowsMatrixToOrgMembers(
  rows: string[][],
  sheetName: string
): ParsedOrgSpreadsheetResult | null {
  if (rows.length < 2) return null;

  let headerRowIdx = -1;
  let colMap = new Map<number, FieldKey>();
  let bestScore = 0;

  const scanLimit = Math.min(rows.length, 20);
  for (let r = 0; r < scanLimit; r += 1) {
    const candidateMap = new Map<number, FieldKey>();
    const row = rows[r];
    for (let c = 0; c < row.length; c += 1) {
      const mapped = mapHeaderToField(row[c] || '');
      if (mapped && !Array.from(candidateMap.values()).includes(mapped)) {
        candidateMap.set(c, mapped);
      }
    }
    const hasCore = candidateMap.size >= 2 && (Array.from(candidateMap.values()).includes('roleTitle') || Array.from(candidateMap.values()).includes('fullName'));
    if (hasCore && candidateMap.size > bestScore) {
      bestScore = candidateMap.size;
      headerRowIdx = r;
      colMap = candidateMap;
    }
  }

  if (headerRowIdx < 0) return null;

  const warnings: string[] = [];
  const members: ProposedOrgMember[] = [];
  let totalRowsRead = 0;

  for (let r = headerRowIdx + 1; r < rows.length && members.length < MAX_IMPORT_ROWS; r += 1) {
    const row = rows[r];
    if (!row || !row.some((c) => (c || '').trim().length > 0)) continue;
    totalRowsRead += 1;

    const rec: Partial<Record<FieldKey, string>> = {};
    for (const [colIdx, key] of colMap.entries()) {
      rec[key] = String(row[colIdx] ?? '').trim();
    }

    const roleTitle = (rec.roleTitle || '').slice(0, 120);
    const fullName = (rec.fullName || '').slice(0, 120);

    if (!roleTitle && !fullName) {
      warnings.push(`Row ${r + 1}: Skipped because both Role Title and Full Name are blank.`);
      continue;
    }

    members.push({
      positionCode: (rec.positionCode || '').slice(0, 32) || undefined,
      roleTitle: roleTitle || 'Project Team Member',
      fullName: fullName || `TBD — ${roleTitle || 'Open Position'}`,
      reportsToRef: (rec.reportsToRef || '').slice(0, 120) || undefined,
      entityGroup: normalizeOrgEntityGroup(rec.entityGroup || rec.companyName),
      companyName: (rec.companyName || '').slice(0, 120) || 'Project Organization',
      department: (rec.department || '').slice(0, 100) || 'General PMO',
      email: (rec.email || '').slice(0, 160) || undefined,
      phone: (rec.phone || '').slice(0, 60) || undefined,
      employmentNumber: (rec.employmentNumber || '').slice(0, 60) || undefined,
      idNumber: (rec.idNumber || '').slice(0, 60) || undefined,
      locationOrZone: (rec.locationOrZone || '').slice(0, 120) || undefined,
      approvalAuthority: (rec.approvalAuthority || '').slice(0, 120) || undefined,
      responsibilities: (rec.responsibilities || '').slice(0, 400) || undefined,
      status: normalizeOrgMemberStatus(rec.status || (!fullName ? 'Vacant' : 'Active')),
    });
  }

  return {
    members,
    warnings,
    totalRowsRead,
    sheetName,
  };
}

export async function parseOrgStructureSpreadsheetBuffer(
  buffer: Buffer,
  fileName: string
): Promise<ParsedOrgSpreadsheetResult> {
  if (buffer.length === 0) {
    throw new Error('The uploaded spreadsheet is empty.');
  }
  if (buffer.length > MAX_SPREADSHEET_BYTES) {
    throw new Error('Spreadsheet exceeds the 5 MB limit.');
  }

  const headText = buffer.subarray(0, 256).toString('utf8').trimStart();
  if (/^<!doctype\s+html|^<html\b/i.test(headText)) {
    throw new Error('This file appears to be an HTML web page rather than an Excel or CSV spreadsheet.');
  }
  if (buffer.length >= 8 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    throw new Error('Legacy .xls or password-protected workbooks are not supported. Please save as .xlsx or .csv.');
  }

  const lowerName = fileName.toLowerCase();
  const isZip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;

  if (lowerName.endsWith('.csv') || (!isZip && (lowerName.endsWith('.tsv') || lowerName.endsWith('.txt')))) {
    const rows = parseCsvRows(buffer.toString('utf8'));
    const parsed = parseRowsMatrixToOrgMembers(rows, fileName);
    if (!parsed || parsed.members.length === 0) {
      throw new Error('Could not find organization columns (Role Title / Full Name) in this CSV file.');
    }
    return parsed;
  }

  // Tier 1: ExcelJS
  const candidateSheets: Array<{ name: string; rows: string[][] }> = [];
  try {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    workbook.eachSheet((ws) => {
      const rows: string[][] = [];
      ws.eachRow({ includeEmpty: false }, (row) => {
        if (rows.length >= MAX_IMPORT_ROWS + 30) return;
        const vals: string[] = [];
        const maxCol = Math.min(row.cellCount + 4, 40);
        for (let c = 1; c <= maxCol; c += 1) {
          vals.push(cellValueToString(row.getCell(c).value));
        }
        if (vals.some((v) => v.length > 0)) rows.push(vals);
      });
      candidateSheets.push({ name: ws.name, rows });
    });
  } catch {
    // Fall through to Tier 2 OOXML ZIP parser
  }

  for (const sheet of candidateSheets) {
    const parsed = parseRowsMatrixToOrgMembers(sheet.rows, sheet.name);
    if (parsed && parsed.members.length > 0) return parsed;
  }

  // Tier 2: Hardened OOXML AdmZip XML fallback
  if (isZip) {
    const zipSheets = extractSheetsViaAdmZip(buffer);
    for (const sheet of zipSheets) {
      const parsed = parseRowsMatrixToOrgMembers(sheet.rows, sheet.name);
      if (parsed && parsed.members.length > 0) return parsed;
    }
  }

  throw new Error(
    'Could not detect an Organization Structure table in this workbook. Ensure a header row includes columns like "Role / Position Title" and "Full Name" (or download our Excel template).'
  );
}
