export interface XerParseResult {
  isValidXer: boolean;
  projectCode?: string;
  projectTitle?: string;
  dataDate?: string;
  planStart?: string;
  forecastFinish?: string;
  mustFinishBy?: string;
  overallProgressPct?: number;
  totalActivities: number;
  completedCount: number;
  inProgressCount: number;
  notStartedCount: number;
  milestoneCount: number;
  criticalCount: number;
  negativeFloatCount: number;
  relationshipCount: number;
  totalPlannedCost?: number;
  totalActualCost?: number;
  totalRemainingCost?: number;
  summaryExcerpt: string;
  metadataSummary: string;
  formattedReport: string;
}

export interface XerWbsNode {
  wbsId: string;
  parentWbsId: string;
  shortName: string;
  name: string;
  seqNum: number;
  level: number;
  isRoot: boolean;
  totalActivities: number;
  completedCount: number;
  inProgressCount: number;
  notStartedCount: number;
  criticalCount: number;
  milestoneCount: number;
  minFloatDays: number | null;
  startDate: string;
  finishDate: string;
  progressPct: number;
}

export interface XerActivityItem {
  id: string;
  code: string;
  name: string;
  wbsId: string;
  wbsName: string;
  status: 'Complete' | 'Active' | 'Not Started';
  taskType: 'Activity' | 'Start Milestone' | 'Finish Milestone' | 'LOE' | 'WBS Summary';
  isMilestone: boolean;
  isCritical: boolean;
  drivingPath: boolean;
  totalFloatDays: number | null;
  freeFloatDays: number | null;
  origDurationDays: number;
  remainDurationDays: number;
  pct: number;
  startDate: string;
  finishDate: string;
  baselineStart: string;
  baselineFinish: string;
  predCount: number;
  succCount: number;
  constraintType: string;
}

export interface XerDetailedSchedule {
  summary: XerParseResult;
  wbsNodes: XerWbsNode[];
  activities: XerActivityItem[];
  timelineBounds: {
    minDate: string;
    maxDate: string;
  };
}

type XerRow = Record<string, string>;

const NEEDED_TABLES = new Set([
  'PROJECT',
  'PROJWBS',
  'CALENDAR',
  'TASK',
  'TASKPRED',
  'RSRC',
  'TASKRSRC',
]);

function cleanDate(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  // P6 dates look like "2026-11-24 08:00" or "2026-11-24"
  return trimmed.slice(0, 10);
}

function toNum(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const s = raw.trim();
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

function formatDaysFromHours(hours: number | null, dayHours: number): string {
  if (hours === null) return 'n/a';
  const days = hours / (dayHours > 0 ? dayHours : 8);
  return `${round1(days)}d`;
}

function formatMoney(val: number): string {
  if (!Number.isFinite(val)) return '0';
  if (Math.abs(val) >= 1_000_000) return `$${(val / 1_000_000).toFixed(2)}M`;
  if (Math.abs(val) >= 1_000) return `$${(val / 1_000).toFixed(1)}k`;
  return `$${val.toFixed(0)}`;
}

function mapTaskType(raw: string | undefined): XerActivityItem['taskType'] {
  switch ((raw || '').trim()) {
    case 'TT_Mile':
      return 'Start Milestone';
    case 'TT_FinMile':
      return 'Finish Milestone';
    case 'TT_LOE':
      return 'LOE';
    case 'TT_WBS':
      return 'WBS Summary';
    default:
      return 'Activity';
  }
}

export function isXerBufferOrFile(fileName: string, buffer?: Buffer): boolean {
  if (/\.xer$/i.test(fileName.trim())) return true;
  if (buffer && buffer.length >= 6) {
    const head = buffer.subarray(0, 64).toString('utf8');
    if (head.startsWith('ERMHDR\t')) return true;
  }
  return false;
}

function extractXerTables(buffer: Buffer): { hasErmhdr: boolean; tables: Record<string, XerRow[]> } {
  const rawText = buffer.toString('utf8').replace(/\0/g, '');
  const lines = rawText.split(/\r?\n/);

  const headerLine = lines.find((l) => l.trim().length > 0) || '';
  const hasErmhdr = headerLine.startsWith('ERMHDR');

  const tables: Record<string, XerRow[]> = {};
  let currentTable = '';
  let currentFields: string[] = [];
  let skipCurrentTable = true;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;

    if (line.startsWith('%T\t')) {
      currentTable = line.slice(3).trim().toUpperCase();
      currentFields = [];
      skipCurrentTable = !NEEDED_TABLES.has(currentTable);
      if (!skipCurrentTable && !tables[currentTable]) {
        tables[currentTable] = [];
      }
      continue;
    }

    if (skipCurrentTable) continue;

    if (line.startsWith('%F\t')) {
      currentFields = line.slice(3).split('\t').map((f) => f.trim());
      continue;
    }

    if (line.startsWith('%R\t') && currentFields.length > 0) {
      const vals = line.slice(3).split('\t');
      const row: XerRow = {};
      for (let c = 0; c < currentFields.length; c++) {
        row[currentFields[c]] = vals[c] ?? '';
      }
      if (tables[currentTable].length < 150000) {
        tables[currentTable].push(row);
      }
      continue;
    }

    if (line === '%E') {
      break;
    }
  }

  return { hasErmhdr, tables };
}

export function parsePrimaveraXerDetailed(buffer: Buffer, fileName: string): XerDetailedSchedule {
  const { hasErmhdr, tables } = extractXerTables(buffer);

  const projects = tables.PROJECT || [];
  const wbsRows = tables.PROJWBS || [];
  const calRows = tables.CALENDAR || [];
  const taskRows = tables.TASK || [];
  const predRows = tables.TASKPRED || [];
  const rsrcRows = tables.RSRC || [];
  const taskRsrcRows = tables.TASKRSRC || [];

  const isValidXer = hasErmhdr || projects.length > 0 || taskRows.length > 0;
  if (!isValidXer) {
    return {
      summary: {
        isValidXer: false,
        totalActivities: 0,
        completedCount: 0,
        inProgressCount: 0,
        notStartedCount: 0,
        milestoneCount: 0,
        criticalCount: 0,
        negativeFloatCount: 0,
        relationshipCount: 0,
        summaryExcerpt: `Uploaded file "${fileName}" did not contain valid Primavera P6 .xer table markers (ERMHDR / %T TASK).`,
        metadataSummary: `Unrecognized .xer structure (${(buffer.length / 1024).toFixed(1)} KB)`,
        formattedReport: `Uploaded file "${fileName}" could not be parsed as a standard Primavera P6 .xer export.`,
      },
      wbsNodes: [],
      activities: [],
      timelineBounds: { minDate: '', maxDate: '' },
    };
  }

  const primaryProject = projects.find((p) => p.export_flag === 'Y') || projects[0];
  const primaryProjId = primaryProject?.proj_id || taskRows[0]?.proj_id || '';

  const scopedWbsRows = primaryProjId ? wbsRows.filter((w) => w.proj_id === primaryProjId) : wbsRows;
  const activeWbsRows = scopedWbsRows.length > 0 ? scopedWbsRows : wbsRows;

  const wbsMap = new Map<string, XerRow>();
  let rootProjectTitle = '';
  for (const w of activeWbsRows) {
    if (w.wbs_id) wbsMap.set(w.wbs_id, w);
    if (!rootProjectTitle && w.proj_node_flag === 'Y') {
      rootProjectTitle = (w.wbs_name || w.wbs_short_name || '').trim();
    }
  }

  const calDayHours = new Map<string, number>();
  for (const cal of calRows) {
    const hrs = toNum(cal.day_hr_cnt);
    if (cal.clndr_id && hrs && hrs > 0 && hrs <= 24) {
      calDayHours.set(cal.clndr_id, hrs);
    }
  }

  const scopedPreds = predRows.filter((p) => !primaryProjId || p.proj_id === primaryProjId);
  const relCounts: Record<string, number> = { FS: 0, SS: 0, FF: 0, SF: 0 };
  const tasksWithPredCount = new Map<string, number>();
  const tasksWithSuccCount = new Map<string, number>();
  for (const rel of scopedPreds) {
    if (rel.task_id) tasksWithPredCount.set(rel.task_id, (tasksWithPredCount.get(rel.task_id) || 0) + 1);
    if (rel.pred_task_id) tasksWithSuccCount.set(rel.pred_task_id, (tasksWithSuccCount.get(rel.pred_task_id) || 0) + 1);
    const pt = (rel.pred_type || '').replace('PR_', '').toUpperCase();
    if (pt in relCounts) relCounts[pt] += 1;
  }

  const activeTasks = primaryProjId ? taskRows.filter((t) => t.proj_id === primaryProjId) : taskRows;
  const scopedTasks = activeTasks.length > 0 ? activeTasks : taskRows;

  let completedCount = 0;
  let inProgressCount = 0;
  let notStartedCount = 0;
  let milestoneCount = 0;
  let criticalCount = 0;
  let negativeFloatCount = 0;
  let totalTargetHours = 0;
  let earnedHours = 0;

  interface InternalTask extends XerActivityItem {
    floatHours: number | null;
    dayHours: number;
    targetHours: number;
    earnedHours: number;
  }

  const parsedTasks: InternalTask[] = [];
  const directWbsStats = new Map<
    string,
    {
      total: number;
      complete: number;
      inProgress: number;
      notStarted: number;
      critical: number;
      milestone: number;
      minFloatDays: number | null;
      startDate: string;
      finishDate: string;
      targetHrs: number;
      earnedHrs: number;
    }
  >();

  for (const t of scopedTasks) {
    const dayHours = calDayHours.get(t.clndr_id) ?? 8;
    const statusRaw = (t.status_code || '').trim();
    const status: XerActivityItem['status'] =
      statusRaw === 'TK_Complete' ? 'Complete' : statusRaw === 'TK_Active' ? 'Active' : 'Not Started';

    if (status === 'Complete') completedCount++;
    else if (status === 'Active') inProgressCount++;
    else notStartedCount++;

    const isMilestone = t.task_type === 'TT_Mile' || t.task_type === 'TT_FinMile';
    if (isMilestone) milestoneCount++;

    const floatHours = toNum(t.total_float_hr_cnt);
    const freeFloatHours = toNum(t.free_float_hr_cnt);
    const drivingPath = t.driving_path_flag === 'Y';
    const isCritical = status !== 'Complete' && (drivingPath || (floatHours !== null && floatHours <= 0));
    if (isCritical) criticalCount++;
    if (status !== 'Complete' && floatHours !== null && floatHours < 0) negativeFloatCount++;

    const targetHrs = toNum(t.target_drtn_hr_cnt) ?? 0;
    const remainHrs = toNum(t.remain_drtn_hr_cnt) ?? targetHrs;
    const physPct = toNum(t.phys_complete_pct);
    const pct =
      status === 'Complete'
        ? 100
        : physPct !== null
          ? Math.min(100, Math.max(0, physPct))
          : targetHrs > 0
            ? Math.min(100, Math.max(0, ((targetHrs - remainHrs) / targetHrs) * 100))
            : 0;

    const itemEarnedHrs = (targetHrs * pct) / 100;
    if (targetHrs > 0) {
      totalTargetHours += targetHrs;
      earnedHours += itemEarnedHrs;
    }

    const wbsNode = wbsMap.get(t.wbs_id);
    const wbsName = (wbsNode?.wbs_name || wbsNode?.wbs_short_name || 'Unassigned WBS').trim();

    const startDate =
      cleanDate(t.act_start_date) ||
      cleanDate(t.early_start_date) ||
      cleanDate(t.restart_date) ||
      cleanDate(t.target_start_date);
    const finishDate =
      cleanDate(t.act_end_date) ||
      cleanDate(t.early_end_date) ||
      cleanDate(t.reend_date) ||
      cleanDate(t.target_end_date);
    const baselineStart = cleanDate(t.target_start_date);
    const baselineFinish = cleanDate(t.target_end_date);

    const totalFloatDays = floatHours !== null ? round1(floatHours / dayHours) : null;
    const freeFloatDays = freeFloatHours !== null ? round1(freeFloatHours / dayHours) : null;

    const item: InternalTask = {
      id: t.task_id,
      code: (t.task_code || t.task_id || '').trim(),
      name: (t.task_name || 'Unnamed Activity').trim(),
      wbsId: t.wbs_id || '',
      wbsName,
      status,
      taskType: mapTaskType(t.task_type),
      isMilestone,
      isCritical,
      drivingPath,
      totalFloatDays,
      freeFloatDays,
      origDurationDays: round1(targetHrs / dayHours),
      remainDurationDays: round1(remainHrs / dayHours),
      pct: round1(pct),
      startDate,
      finishDate,
      baselineStart,
      baselineFinish,
      predCount: tasksWithPredCount.get(t.task_id) || 0,
      succCount: tasksWithSuccCount.get(t.task_id) || 0,
      constraintType: (t.cstr_type || '').replace('CS_', '').trim(),
      floatHours,
      dayHours,
      targetHours: targetHrs,
      earnedHours: itemEarnedHrs,
    };
    parsedTasks.push(item);

    const wKey = t.wbs_id || '__unassigned__';
    const existing = directWbsStats.get(wKey) || {
      total: 0,
      complete: 0,
      inProgress: 0,
      notStarted: 0,
      critical: 0,
      milestone: 0,
      minFloatDays: null,
      startDate: '',
      finishDate: '',
      targetHrs: 0,
      earnedHrs: 0,
    };
    existing.total += 1;
    if (status === 'Complete') existing.complete += 1;
    else if (status === 'Active') existing.inProgress += 1;
    else existing.notStarted += 1;
    if (isCritical) existing.critical += 1;
    if (isMilestone) existing.milestone += 1;
    if (status !== 'Complete' && totalFloatDays !== null) {
      existing.minFloatDays = existing.minFloatDays === null ? totalFloatDays : Math.min(existing.minFloatDays, totalFloatDays);
    }
    if (startDate && (!existing.startDate || startDate < existing.startDate)) existing.startDate = startDate;
    if (finishDate && (!existing.finishDate || finishDate > existing.finishDate)) existing.finishDate = finishDate;
    existing.targetHrs += targetHrs;
    existing.earnedHrs += itemEarnedHrs;
    directWbsStats.set(wKey, existing);
  }

  // Build hierarchical WBS tree with subtree rollups
  const childrenByParent = new Map<string, XerRow[]>();
  const rootWbsRows: XerRow[] = [];
  for (const w of activeWbsRows) {
    const parentId = (w.parent_wbs_id || '').trim();
    if (w.proj_node_flag === 'Y' || !parentId || !wbsMap.has(parentId)) {
      rootWbsRows.push(w);
    } else {
      const list = childrenByParent.get(parentId) || [];
      list.push(w);
      childrenByParent.set(parentId, list);
    }
  }

  const sortBySeq = (a: XerRow, b: XerRow) => (toNum(a.seq_num) ?? 0) - (toNum(b.seq_num) ?? 0);
  rootWbsRows.sort(sortBySeq);
  for (const list of childrenByParent.values()) list.sort(sortBySeq);

  const wbsNodes: XerWbsNode[] = [];
  const visitedWbs = new Set<string>();

  const computeAndPushWbs = (row: XerRow, level: number) => {
    const wbsId = row.wbs_id;
    if (!wbsId || visitedWbs.has(wbsId)) return null;
    visitedWbs.add(wbsId);

    const direct = directWbsStats.get(wbsId) || {
      total: 0,
      complete: 0,
      inProgress: 0,
      notStarted: 0,
      critical: 0,
      milestone: 0,
      minFloatDays: null as number | null,
      startDate: cleanDate(row.anticip_start_date),
      finishDate: cleanDate(row.anticip_end_date),
      targetHrs: 0,
      earnedHrs: 0,
    };

    const node: XerWbsNode = {
      wbsId,
      parentWbsId: (row.parent_wbs_id || '').trim(),
      shortName: (row.wbs_short_name || wbsId).trim(),
      name: (row.wbs_name || row.wbs_short_name || 'WBS Node').trim(),
      seqNum: toNum(row.seq_num) ?? 0,
      level,
      isRoot: row.proj_node_flag === 'Y',
      totalActivities: direct.total,
      completedCount: direct.complete,
      inProgressCount: direct.inProgress,
      notStartedCount: direct.notStarted,
      criticalCount: direct.critical,
      milestoneCount: direct.milestone,
      minFloatDays: direct.minFloatDays,
      startDate: direct.startDate,
      finishDate: direct.finishDate,
      progressPct: 0,
    };
    const insertIdx = wbsNodes.length;
    wbsNodes.push(node);

    let rollupTargetHrs = direct.targetHrs;
    let rollupEarnedHrs = direct.earnedHrs;

    const children = childrenByParent.get(wbsId) || [];
    for (const child of children) {
      const childRollup = computeAndPushWbs(child, level + 1);
      if (childRollup) {
        node.totalActivities += childRollup.node.totalActivities;
        node.completedCount += childRollup.node.completedCount;
        node.inProgressCount += childRollup.node.inProgressCount;
        node.notStartedCount += childRollup.node.notStartedCount;
        node.criticalCount += childRollup.node.criticalCount;
        node.milestoneCount += childRollup.node.milestoneCount;
        if (childRollup.node.minFloatDays !== null) {
          node.minFloatDays =
            node.minFloatDays === null ? childRollup.node.minFloatDays : Math.min(node.minFloatDays, childRollup.node.minFloatDays);
        }
        if (childRollup.node.startDate && (!node.startDate || childRollup.node.startDate < node.startDate)) {
          node.startDate = childRollup.node.startDate;
        }
        if (childRollup.node.finishDate && (!node.finishDate || childRollup.node.finishDate > node.finishDate)) {
          node.finishDate = childRollup.node.finishDate;
        }
        rollupTargetHrs += childRollup.targetHrs;
        rollupEarnedHrs += childRollup.earnedHrs;
      }
    }

    node.progressPct =
      rollupTargetHrs > 0
        ? round1((rollupEarnedHrs / rollupTargetHrs) * 100)
        : node.totalActivities > 0
          ? round1((node.completedCount / node.totalActivities) * 100)
          : 0;
    wbsNodes[insertIdx] = node;
    return { node, targetHrs: rollupTargetHrs, earnedHrs: rollupEarnedHrs };
  };

  for (const root of rootWbsRows) {
    computeAndPushWbs(root, 0);
  }

  // Open start / open finish counts
  const openStartCount = parsedTasks.filter((t) => t.status !== 'Complete' && t.predCount === 0).length;
  const openFinishCount = parsedTasks.filter((t) => t.status !== 'Complete' && t.succCount === 0).length;

  // Resource & Cost Totals (TASKRSRC)
  const scopedRsrcs = taskRsrcRows.filter((r) => !primaryProjId || r.proj_id === primaryProjId);
  let totalPlannedCost = 0;
  let totalActualCost = 0;
  let totalRemainingCost = 0;
  for (const tr of scopedRsrcs) {
    totalPlannedCost += toNum(tr.target_cost) ?? 0;
    totalActualCost += (toNum(tr.act_reg_cost) ?? 0) + (toNum(tr.act_ot_cost) ?? 0);
    totalRemainingCost += toNum(tr.remain_cost) ?? 0;
  }
  const hasCostData = scopedRsrcs.length > 0 && (totalPlannedCost > 0 || totalActualCost > 0 || totalRemainingCost > 0);

  // Critical & Lowest Float tasks for text report
  const criticalTasks = parsedTasks
    .filter((t) => t.status !== 'Complete' && (t.isCritical || (t.floatHours !== null && t.floatHours <= 40)))
    .sort((a, b) => (a.floatHours ?? 999999) - (b.floatHours ?? 999999) || a.startDate.localeCompare(b.startDate))
    .slice(0, 30);

  const milestones = parsedTasks
    .filter((t) => t.isMilestone)
    .sort((a, b) => (a.finishDate || a.startDate).localeCompare(b.finishDate || b.startDate))
    .slice(0, 25);

  const startDates = parsedTasks.map((t) => t.startDate).filter(Boolean).sort();
  const finishDates = parsedTasks.map((t) => t.finishDate).filter(Boolean).sort();

  const projectCode = (primaryProject?.proj_short_name || fileName.replace(/\.xer$/i, '')).trim();
  const projectTitle = rootProjectTitle || projectCode;
  const dataDate = cleanDate(primaryProject?.last_recalc_date) || 'Not specified';
  const planStart = cleanDate(primaryProject?.plan_start_date) || startDates[0] || 'n/a';
  const forecastFinish =
    cleanDate(primaryProject?.scd_end_date) ||
    cleanDate(primaryProject?.plan_end_date) ||
    finishDates[finishDates.length - 1] ||
    'n/a';
  const mustFinishBy = cleanDate(primaryProject?.must_fin_by_date) || 'n/a';
  const overallProgressPct =
    totalTargetHours > 0
      ? round1((earnedHours / totalTargetHours) * 100)
      : parsedTasks.length > 0
        ? round1((completedCount / parsedTasks.length) * 100)
        : 0;

  const wbsReportList = wbsNodes
    .filter((w) => !w.isRoot && w.totalActivities > 0)
    .sort((a, b) => b.criticalCount - a.criticalCount || b.totalActivities - a.totalActivities)
    .slice(0, 18);

  const reportLines: string[] = [
    `PRIMAVERA P6 SCHEDULE (.XER) — ${projectTitle} (${projectCode})`,
    `Source File: ${fileName} (${(buffer.length / 1024).toFixed(1)} KB)`,
    `Data Date: ${dataDate} | Planned Start: ${planStart} | Forecast Finish: ${forecastFinish}${mustFinishBy !== 'n/a' ? ` | Must Finish By: ${mustFinishBy}` : ''}`,
    `Activities: ${parsedTasks.length} total (${completedCount} Complete, ${inProgressCount} In Progress, ${notStartedCount} Not Started) | Duration-Weighted Progress: ${overallProgressPct}%`,
    `Milestones: ${milestoneCount} | Critical / <=0d Float Active Tasks: ${criticalCount} (${negativeFloatCount} Negative Float)`,
    `Logic Links (TASKPRED): ${scopedPreds.length} (FS: ${relCounts.FS}, SS: ${relCounts.SS}, FF: ${relCounts.FF}, SF: ${relCounts.SF}) | Open Starts: ${openStartCount}, Open Finishes: ${openFinishCount}`,
  ];

  if (hasCostData) {
    reportLines.push(
      `Resource Cost Summary (${rsrcRows.length} resources, ${scopedRsrcs.length} assignments): Planned ${formatMoney(totalPlannedCost)} | Actual ${formatMoney(totalActualCost)} | Remaining ${formatMoney(totalRemainingCost)}`
    );
  }

  if (criticalTasks.length > 0) {
    reportLines.push('', 'CRITICAL & NEAR-CRITICAL ACTIVITIES (Lowest Total Float):');
    for (const t of criticalTasks) {
      const floatStr = formatDaysFromHours(t.floatHours, t.dayHours);
      reportLines.push(
        `- [${t.code}] ${t.name} | Float: ${floatStr} | ${t.startDate || '?'} -> ${t.finishDate || '?'} | ${t.status} (${t.pct}%) | WBS: ${t.wbsName}`
      );
    }
  }

  if (milestones.length > 0) {
    reportLines.push('', 'KEY SCHEDULE MILESTONES:');
    for (const m of milestones) {
      const floatStr = formatDaysFromHours(m.floatHours, m.dayHours);
      reportLines.push(
        `- [${m.code}] ${m.name} | Date: ${m.finishDate || m.startDate || '?'} | Float: ${floatStr} | ${m.status}`
      );
    }
  }

  if (wbsReportList.length > 0) {
    reportLines.push('', 'WBS BREAKDOWN:');
    for (const w of wbsReportList) {
      reportLines.push(
        `- ${w.name}: ${w.totalActivities} activities (${w.completedCount} complete, ${w.criticalCount} critical${w.minFloatDays !== null ? `, min float ${w.minFloatDays}d` : ''})`
      );
    }
  }

  const formattedReport = reportLines.join('\n').slice(0, 16000);
  const summaryExcerpt = `P6 Schedule ${projectCode} (Data Date ${dataDate}): ${parsedTasks.length} activities (${overallProgressPct}% progress), ${milestoneCount} milestones, ${criticalCount} critical (${negativeFloatCount} negative float), Forecast Finish ${forecastFinish}.`.slice(
    0,
    220
  );
  const metadataSummary = `Primavera P6 .xer · ${projectCode} · ${parsedTasks.length} tasks · ${criticalCount} critical · Data Date ${dataDate} · ${(buffer.length / 1024).toFixed(1)} KB`;

  const activities: XerActivityItem[] = parsedTasks.map(({ floatHours: _fh, dayHours: _dh, targetHours: _th, earnedHours: _eh, ...rest }) => rest);

  return {
    summary: {
      isValidXer: true,
      projectCode,
      projectTitle,
      dataDate,
      planStart,
      forecastFinish,
      mustFinishBy,
      overallProgressPct,
      totalActivities: parsedTasks.length,
      completedCount,
      inProgressCount,
      notStartedCount,
      milestoneCount,
      criticalCount,
      negativeFloatCount,
      relationshipCount: scopedPreds.length,
      totalPlannedCost: hasCostData ? totalPlannedCost : undefined,
      totalActualCost: hasCostData ? totalActualCost : undefined,
      totalRemainingCost: hasCostData ? totalRemainingCost : undefined,
      summaryExcerpt,
      metadataSummary,
      formattedReport,
    },
    wbsNodes,
    activities,
    timelineBounds: {
      minDate: startDates[0] || (planStart !== 'n/a' ? planStart : ''),
      maxDate: finishDates[finishDates.length - 1] || (forecastFinish !== 'n/a' ? forecastFinish : ''),
    },
  };
}

export function parsePrimaveraXerBuffer(buffer: Buffer, fileName: string): XerParseResult {
  return parsePrimaveraXerDetailed(buffer, fileName).summary;
}
