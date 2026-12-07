import PDFDocument from 'pdfkit';
import type { ExecutiveReport, SiteVisualEvidence } from '../src/types/pmo.ts';

function sanitizePdfText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '')
    .trim();
}

function sanitizeFileSlug(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '') || 'report';
}

function statusAccentColor(status: ExecutiveReport['headlineStatus']): { bg: string; fg: string } {
  if (status === 'Action Required') return { bg: '#FEE2E2', fg: '#B91C1C' };
  if (status === 'Watch') return { bg: '#FEF3C7', fg: '#B45309' };
  return { bg: '#D1FAE5', fg: '#047857' };
}

function collectPdfBuffer(doc: PDFKit.PDFDocument): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer | Uint8Array) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (err) => reject(err));
    doc.end();
  });
}

function drawFooterOnAllPages(doc: PDFKit.PDFDocument, projectLabel: string, refCode: string): void {
  const range = doc.bufferedPageRange();
  const totalPages = range.count;
  for (let i = range.start; i < range.start + totalPages; i += 1) {
    doc.switchToPage(i);
    const pageWidth = doc.page.width;
    const pageHeight = doc.page.height;
    const margin = 44;
    doc
      .save()
      .strokeColor('#E2E8F0')
      .lineWidth(0.75)
      .moveTo(margin, pageHeight - 38)
      .lineTo(pageWidth - margin, pageHeight - 38)
      .stroke();
    doc
      .fillColor('#64748B')
      .font('Helvetica')
      .fontSize(8)
      .text(
        `${projectLabel}  ·  ${refCode}`,
        margin,
        pageHeight - 30,
        { width: pageWidth - margin * 2 - 80, align: 'left', lineBreak: false }
      );
    doc.text(
      `Page ${i - range.start + 1} of ${totalPages}`,
      pageWidth - margin - 80,
      pageHeight - 30,
      { width: 80, align: 'right', lineBreak: false }
    );
    doc.restore();
  }
}

export async function buildExecutiveReportPdfBuffer(params: {
  report: ExecutiveReport;
  projectName: string;
  projectCode: string;
  evidenceItems?: SiteVisualEvidence[];
  batchId?: string;
}): Promise<{ buffer: Buffer; fileName: string }> {
  const { report, projectName, projectCode, evidenceItems = [], batchId } = params;
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 44, bottom: 52, left: 44, right: 44 },
    bufferPages: true,
    info: {
      Title: sanitizePdfText(report.title),
      Author: sanitizePdfText(report.generatedBy || 'PMO-Digital Twin'),
      Subject: `${sanitizePdfText(projectName)} (${sanitizePdfText(projectCode)}) — ${sanitizePdfText(report.reportType)}`,
      Creator: 'PMO-Digital Twin Autonomous Control Platform',
    },
  });

  const margin = 44;
  const contentWidth = doc.page.width - margin * 2;
  const headerHeight = 104;

  // Top Header Banner
  doc.rect(0, 0, doc.page.width, headerHeight).fill('#0F172A');
  doc.rect(0, headerHeight - 4, doc.page.width, 4).fill('#1D4ED8');

  doc
    .fillColor('#93C5FD')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text(
      `${sanitizePdfText(projectName).toUpperCase()}  ·  ${sanitizePdfText(projectCode)}  ·  ${sanitizePdfText(report.cadence).toUpperCase()} PMO BRIEF`,
      margin,
      20,
      { width: contentWidth - 115 }
    );

  // Status badge top-right
  const badge = statusAccentColor(report.headlineStatus);
  const badgeWidth = 108;
  doc.roundedRect(doc.page.width - margin - badgeWidth, 18, badgeWidth, 20, 3).fill(badge.bg);
  doc
    .fillColor(badge.fg)
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text(sanitizePdfText(report.headlineStatus).toUpperCase(), doc.page.width - margin - badgeWidth, 24, {
      width: badgeWidth,
      align: 'center',
      lineBreak: false,
    });

  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(15)
    .text(sanitizePdfText(report.title), margin, 38, {
      width: contentWidth,
      height: 36,
      ellipsis: true,
    });

  const metaLine = [
    `Report ID: ${sanitizePdfText(report.id)}`,
    `Type: ${sanitizePdfText(report.reportType)}`,
    batchId ? `Batch: ${sanitizePdfText(batchId)}` : '',
    `Generated: ${sanitizePdfText(report.generatedAt)}`,
    `By: ${sanitizePdfText(report.generatedBy)}`,
  ]
    .filter(Boolean)
    .join('   ·   ');

  doc
    .fillColor('#CBD5E1')
    .font('Helvetica')
    .fontSize(8)
    .text(metaLine, margin, 80, { width: contentWidth, lineBreak: false, ellipsis: true });

  doc.y = headerHeight + 18;

  // Key Metrics Grid (up to 4 cards per row)
  const metrics = Array.isArray(report.metrics) ? report.metrics.slice(0, 8) : [];
  if (metrics.length > 0) {
    const perRow = Math.min(4, Math.max(1, metrics.length));
    const gap = 8;
    const cardW = (contentWidth - gap * (perRow - 1)) / perRow;
    const cardH = 54;

    for (let start = 0; start < metrics.length; start += perRow) {
      const rowSlice = metrics.slice(start, start + perRow);
      if (doc.y + cardH > doc.page.height - 60) {
        doc.addPage();
      }
      const rowY = doc.y;
      rowSlice.forEach((m, idx) => {
        const x = margin + idx * (cardW + gap);
        doc
          .roundedRect(x, rowY, cardW, cardH, 4)
          .fillAndStroke('#F8FAFC', '#CBD5E1');
        doc
          .fillColor('#64748B')
          .font('Helvetica')
          .fontSize(7.5)
          .text(sanitizePdfText(m.label), x + 8, rowY + 7, { width: cardW - 16, height: 12, ellipsis: true });
        doc
          .fillColor('#0F172A')
          .font('Helvetica-Bold')
          .fontSize(12.5)
          .text(sanitizePdfText(m.value), x + 8, rowY + 20, { width: cardW - 16, height: 16, ellipsis: true });
        doc
          .fillColor('#475569')
          .font('Helvetica')
          .fontSize(7.5)
          .text(sanitizePdfText(m.delta), x + 8, rowY + 38, { width: cardW - 16, height: 12, ellipsis: true });
      });
      doc.y = rowY + cardH + 10;
    }
    doc.moveDown(0.3);
  }

  const drawSectionHeading = (title: string) => {
    if (doc.y > doc.page.height - 100) {
      doc.addPage();
    }
    const y = doc.y;
    doc.rect(margin, y + 1, 3, 13).fill('#1D4ED8');
    doc
      .fillColor('#0F172A')
      .font('Helvetica-Bold')
      .fontSize(11)
      .text(title, margin + 9, y, { width: contentWidth - 9 });
    doc.y = Math.max(doc.y, y + 18);
  };

  // Executive Summary
  drawSectionHeading('Executive Summary');
  doc
    .fillColor('#1E293B')
    .font('Helvetica')
    .fontSize(9.8)
    .text(sanitizePdfText(report.summary) || 'No summary provided.', margin, doc.y, {
      width: contentWidth,
      lineGap: 3,
    });
  doc.moveDown(1);

  // Key Findings & Governance Directives
  const highlights = Array.isArray(report.highlights) ? report.highlights.filter(Boolean) : [];
  if (highlights.length > 0) {
    drawSectionHeading('Key Findings & Governance Directives');
    for (let i = 0; i < highlights.length; i += 1) {
      if (doc.y > doc.page.height - 76) {
        doc.addPage();
      }
      const itemY = doc.y;
      doc
        .fillColor('#1D4ED8')
        .font('Helvetica-Bold')
        .fontSize(9)
        .text(`${i + 1}.`, margin + 2, itemY, { width: 18 });
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(9.5)
        .text(sanitizePdfText(highlights[i]), margin + 20, itemY, {
          width: contentWidth - 20,
          lineGap: 2.5,
        });
      doc.moveDown(0.45);
    }
    doc.moveDown(0.5);
  }

  // Linked Site Captures & Cross-Check Summary (when included)
  if (evidenceItems.length > 0) {
    drawSectionHeading(`Ingested Site Captures (${evidenceItems.length})`);
    for (const ev of evidenceItems) {
      if (doc.y > doc.page.height - 115) {
        doc.addPage();
      }
      const boxStart = doc.y;
      const titleLine = `[${sanitizePdfText(ev.kbRef)}] ${sanitizePdfText(ev.title)}`;
      const subLine = [
        sanitizePdfText(ev.area),
        sanitizePdfText(ev.contractor),
        ev.discipline ? sanitizePdfText(ev.discipline) : '',
        ev.beforeKbRef ? `Compared vs Base Case ${sanitizePdfText(ev.beforeKbRef)}` : ev.baseCaseStatus || '',
      ]
        .filter(Boolean)
        .join('  ·  ');

      const summaryText = sanitizePdfText(ev.changeDetectionSummary || 'Evaluated by PMO agents.');
      const crossText = ev.crossCheck
        ? `Scope: ${sanitizePdfText(ev.crossCheck.scopeConformance)}  |  Schedule: ${sanitizePdfText(ev.crossCheck.scheduleAlignment)}${
            typeof ev.crossCheck.scheduleVarianceDays === 'number'
              ? ` (${ev.crossCheck.scheduleVarianceDays > 0 ? `+${ev.crossCheck.scheduleVarianceDays}` : ev.crossCheck.scheduleVarianceDays}d)`
              : ''
          }  |  Control: ${sanitizePdfText(ev.controlStatus || ev.crossCheck.controlStatus || 'Reviewed')}`
        : ev.controlStatus
          ? `Control Status: ${sanitizePdfText(ev.controlStatus)}`
          : '';

      doc
        .fillColor('#0F172A')
        .font('Helvetica-Bold')
        .fontSize(9.5)
        .text(titleLine, margin + 10, boxStart + 6, { width: contentWidth - 20 });
      doc
        .fillColor('#475569')
        .font('Helvetica')
        .fontSize(8)
        .text(subLine, margin + 10, doc.y + 1, { width: contentWidth - 20 });
      doc
        .fillColor('#1E293B')
        .font('Helvetica')
        .fontSize(9)
        .text(summaryText, margin + 10, doc.y + 3, { width: contentWidth - 20, lineGap: 2 });
      if (crossText) {
        doc
          .fillColor('#1D4ED8')
          .font('Helvetica-Bold')
          .fontSize(8)
          .text(crossText, margin + 10, doc.y + 3, { width: contentWidth - 20 });
      }
      const boxEnd = doc.y + 7;
      doc
        .save()
        .strokeColor('#CBD5E1')
        .lineWidth(0.75)
        .roundedRect(margin, boxStart, contentWidth, boxEnd - boxStart, 4)
        .stroke()
        .restore();
      doc.y = boxEnd + 8;
    }
  }

  drawFooterOnAllPages(doc, `${sanitizePdfText(projectName)} (${sanitizePdfText(projectCode)})`, sanitizePdfText(report.id));

  const buffer = await collectPdfBuffer(doc);
  return {
    buffer,
    fileName: `${sanitizeFileSlug(report.id.toLowerCase())}.pdf`,
  };
}

/**
 * Generates a clean executive PDF for text/markdown documents such as Minutes of Meeting (MoM)
 * or PMO Director email briefs so shared responses always arrive as polished PDFs instead of .md files.
 */
export async function buildTextDocumentPdfBuffer(params: {
  title: string;
  subtitle?: string;
  refCode: string;
  projectName: string;
  projectCode: string;
  bodyText: string;
  fileNameSlug?: string;
}): Promise<{ buffer: Buffer; fileName: string }> {
  const { title, subtitle, refCode, projectName, projectCode, bodyText, fileNameSlug } = params;
  const doc = new PDFDocument({
    size: 'A4',
    margins: { top: 44, bottom: 52, left: 44, right: 44 },
    bufferPages: true,
    info: {
      Title: sanitizePdfText(title),
      Author: 'PMO-Digital Twin',
      Subject: `${sanitizePdfText(projectName)} (${sanitizePdfText(projectCode)})`,
    },
  });

  const margin = 44;
  const contentWidth = doc.page.width - margin * 2;
  const headerHeight = 86;

  doc.rect(0, 0, doc.page.width, headerHeight).fill('#0F172A');
  doc.rect(0, headerHeight - 4, doc.page.width, 4).fill('#1D4ED8');

  doc
    .fillColor('#93C5FD')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text(`${sanitizePdfText(projectName).toUpperCase()}  ·  ${sanitizePdfText(projectCode)}`, margin, 18, {
      width: contentWidth,
    });
  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(14)
    .text(sanitizePdfText(title), margin, 34, { width: contentWidth, height: 28, ellipsis: true });
  doc
    .fillColor('#CBD5E1')
    .font('Helvetica')
    .fontSize(8.5)
    .text(sanitizePdfText(subtitle || refCode), margin, 64, { width: contentWidth, lineBreak: false, ellipsis: true });

  doc.y = headerHeight + 18;

  const lines = sanitizePdfText(bodyText).split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      doc.moveDown(0.45);
      continue;
    }
    if (doc.y > doc.page.height - 72) {
      doc.addPage();
    }
    const cleanBold = (s: string) => s.replace(/\*\*(.*?)\*\*/g, '$1');
    if (line.startsWith('### ')) {
      doc.fillColor('#1E293B').font('Helvetica-Bold').fontSize(10).text(cleanBold(line.slice(4)), margin, doc.y, {
        width: contentWidth,
      });
      doc.moveDown(0.25);
    } else if (line.startsWith('## ') || line.startsWith('# ')) {
      const headingText = cleanBold(line.replace(/^#+\s*/, ''));
      const y = doc.y + 2;
      doc.rect(margin, y + 1, 3, 12).fill('#1D4ED8');
      doc.fillColor('#0F172A').font('Helvetica-Bold').fontSize(11).text(headingText, margin + 9, y, {
        width: contentWidth - 9,
      });
      doc.moveDown(0.35);
    } else if (/^[-*•]\s+/.test(line)) {
      const y = doc.y;
      doc.fillColor('#1D4ED8').font('Helvetica-Bold').fontSize(9.5).text('•', margin + 4, y, { width: 12 });
      doc.fillColor('#1E293B').font('Helvetica').fontSize(9.5).text(cleanBold(line.replace(/^[-*•]\s+/, '')), margin + 16, y, {
        width: contentWidth - 16,
        lineGap: 2,
      });
      doc.moveDown(0.25);
    } else {
      doc.fillColor('#1E293B').font('Helvetica').fontSize(9.5).text(cleanBold(line), margin, doc.y, {
        width: contentWidth,
        lineGap: 2.5,
      });
      doc.moveDown(0.25);
    }
  }

  drawFooterOnAllPages(doc, `${sanitizePdfText(projectName)} (${sanitizePdfText(projectCode)})`, sanitizePdfText(refCode));

  const buffer = await collectPdfBuffer(doc);
  return {
    buffer,
    fileName: `${sanitizeFileSlug(fileNameSlug || refCode.toLowerCase())}.pdf`,
  };
}
