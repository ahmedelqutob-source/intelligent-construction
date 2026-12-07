import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  MapPin,
  Search,
  Upload,
} from 'lucide-react';
import type {
  ActiveScheduleActivity,
  ActiveScheduleResponse,
  KBDocument,
  KBFolderNumber,
  PlatformState,
  SiteLocation,
} from '../types/pmo.ts';
import { trackedFetch as fetch } from '../utils/operationProgress.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';

interface ScheduleWorkspacePanelProps {
  kbDocuments: KBDocument[];
  onUploadKBFile?: (payload: {
    fileName: string;
    mimeType: string;
    dataUrl: string;
    relativePath?: string;
    folderNumber?: KBFolderNumber | '';
    discipline?: string;
    contractor?: string;
    area?: string;
  }) => Promise<KBDocument>;
  onStateUpdate?: (state: PlatformState) => void;
  onOpenZoningModal?: (mode: 'suggest' | 'manual' | 'excel', editingLocation?: SiteLocation | null) => void;
}

type ScheduleTabView = 'all' | 'critical' | 'milestones' | 'wbs';
type ScheduleSortKey = 'start' | 'float' | 'code' | 'duration';

function dateToEpochMs(dateStr: string | undefined): number | null {
  if (!dateStr || dateStr === 'n/a' || dateStr === 'Not specified') return null;
  const ms = Date.parse(dateStr.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(ms) ? ms : null;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Unable to read ${file.name}`));
    reader.readAsDataURL(file);
  });
}

export function ScheduleWorkspacePanel({
  kbDocuments,
  onUploadKBFile,
  onStateUpdate,
  onOpenZoningModal,
}: ScheduleWorkspacePanelProps) {
  const [selectedDocId, setSelectedDocId] = useState<string>('');
  const [viewTab, setViewTab] = useState<ScheduleTabView>('all');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'Not Started' | 'Active' | 'Complete'>('ALL');
  const [wbsIdFilter, setWbsIdFilter] = useState<string>('');
  const [searchInput, setSearchInput] = useState<string>('');
  const [debouncedSearch, setDebouncedSearch] = useState<string>('');
  const [sortKey, setSortKey] = useState<ScheduleSortKey>('start');
  const [page, setPage] = useState<number>(1);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);

  const [data, setData] = useState<ActiveScheduleResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [settingActive, setSettingActive] = useState<boolean>(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 180);
    return () => clearTimeout(t);
  }, [searchInput]);

  const scheduleDocCountSignature = useMemo(
    () =>
      kbDocuments
        .filter((d) => d.folderNumber === '08' || /\.xer$/i.test(d.fileName || ''))
        .map((d) => `${d.id}:${d.baseCaseStatus || ''}:${d.fileUrl || ''}`)
        .join('|'),
    [kbDocuments]
  );

  const fetchSchedule = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (selectedDocId) qs.set('kbDocId', selectedDocId);
      qs.set('view', viewTab === 'wbs' ? 'all' : viewTab);
      if (wbsIdFilter) qs.set('wbsId', wbsIdFilter);
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (debouncedSearch) qs.set('search', debouncedSearch);
      qs.set('sort', sortKey);
      qs.set('page', String(page));
      qs.set('limit', '100');

      const res = await fetch(`/api/schedule/active?${qs.toString()}`);
      const json = (await res.json()) as ActiveScheduleResponse & { error?: string };
      if (!res.ok) {
        throw new Error(json.error || 'Failed to load active project schedule');
      }
      setData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load active schedule.');
    } finally {
      setLoading(false);
    }
  }, [selectedDocId, viewTab, wbsIdFilter, statusFilter, debouncedSearch, sortKey, page, scheduleDocCountSignature]);

  useEffect(() => {
    fetchSchedule();
  }, [fetchSchedule]);

  const handleUploadXerFile = async (file: File | undefined) => {
    if (!file || !onUploadKBFile) return;
    setUploading(true);
    setError(null);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      const uploaded = await onUploadKBFile({
        fileName: file.name,
        mimeType: file.type || 'application/octet-stream',
        dataUrl,
        folderNumber: '08',
        discipline: 'Planning & Project Controls',
      });
      setSelectedDocId(uploaded.id);
      setWbsIdFilter('');
      setPage(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload .xer schedule.');
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleSetActiveSchedule = async () => {
    if (!data?.activeDoc?.id) return;
    setSettingActive(true);
    setError(null);
    try {
      const res = await fetch('/api/schedule/set-active', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kbDocId: data.activeDoc.id }),
      });
      const json = (await res.json()) as { state?: PlatformState; error?: string };
      if (!res.ok) throw new Error(json.error || 'Unable to set active schedule.');
      if (json.state && onStateUpdate) onStateUpdate(json.state);
      await fetchSchedule();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to set active schedule.');
    } finally {
      setSettingActive(false);
    }
  };

  const timelineMetrics = useMemo(() => {
    const minMs = dateToEpochMs(data?.timelineBounds.minDate);
    const maxMs = dateToEpochMs(data?.timelineBounds.maxDate);
    const dataDateMs = dateToEpochMs(data?.summary?.dataDate);
    if (minMs === null || maxMs === null || maxMs <= minMs) {
      return null;
    }
    const spanMs = maxMs - minMs;
    const dataDatePct =
      dataDateMs !== null
        ? Math.min(100, Math.max(0, ((dataDateMs - minMs) / spanMs) * 100))
        : null;
    return { minMs, maxMs, spanMs, dataDatePct };
  }, [data?.timelineBounds.minDate, data?.timelineBounds.maxDate, data?.summary?.dataDate]);

  const computeBarGeometry = (act: ActiveScheduleActivity) => {
    if (!timelineMetrics) return null;
    const sMs = dateToEpochMs(act.startDate);
    const fMs = dateToEpochMs(act.finishDate) ?? sMs;
    if (sMs === null || fMs === null) return null;
    const leftPct = Math.min(98, Math.max(0, ((sMs - timelineMetrics.minMs) / timelineMetrics.spanMs) * 100));
    const rawWidth = ((Math.max(fMs, sMs) - sMs) / timelineMetrics.spanMs) * 100;
    const widthPct = act.isMilestone ? 0 : Math.min(100 - leftPct, Math.max(1.5, rawWidth));
    return { leftPct, widthPct };
  };

  const summary = data?.summary ?? null;
  const activeDoc = data?.activeDoc ?? null;
  const availableDocs = data?.availableScheduleDocs ?? [];

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Header & Controls */}
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono">
            <span>Active Project Schedule</span>
            {activeDoc && (
              <>
                <span aria-hidden="true">·</span>
                <span>{activeDoc.id}</span>
                {activeDoc.baseCaseStatus === 'Active Base Case' && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="text-emerald-700 font-medium">Active Base Case</span>
                  </>
                )}
              </>
            )}
            {summary?.dataDate && (
              <>
                <span aria-hidden="true">·</span>
                <span>Data Date {summary.dataDate}</span>
              </>
            )}
          </div>
          <h2 className="text-base font-semibold text-slate-900 truncate">
            {summary?.projectTitle || activeDoc?.title || 'No Primavera P6 Schedule Loaded'}
          </h2>
          {activeDoc?.fileName && (
            <div className="text-xs text-slate-500 truncate">
              {activeDoc.fileName}
              {summary?.projectCode ? ` · Code ${summary.projectCode}` : ''}
              {activeDoc.revision ? ` · ${activeDoc.revision}` : ''}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {availableDocs.length > 0 && (
            <select
              aria-label="Select Schedule Document"
              value={selectedDocId || activeDoc?.id || ''}
              onChange={(e) => {
                setSelectedDocId(e.target.value);
                setWbsIdFilter('');
                setPage(1);
                setExpandedTaskId(null);
              }}
              className="px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md max-w-[260px] truncate"
            >
              {availableDocs.map((doc) => (
                <option key={doc.id} value={doc.id}>
                  {doc.id} — {doc.fileName || doc.title}
                  {doc.baseCaseStatus === 'Active Base Case' ? ' (Active)' : ''}
                </option>
              ))}
            </select>
          )}

          {activeDoc && activeDoc.baseCaseStatus !== 'Active Base Case' && (
            <button
              type="button"
              disabled={settingActive}
              onClick={handleSetActiveSchedule}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0 disabled:opacity-50"
            >
              {settingActive ? 'Setting...' : 'Set as Active'}
            </button>
          )}

          {activeDoc?.fileUrl && (
            <button
              type="button"
              onClick={() => {
                if (!activeDoc.fileUrl) return;
                const sep = activeDoc.fileUrl.includes('?') ? '&' : '?';
                void downloadApiBinaryFile({
                  url: `${activeDoc.fileUrl}${sep}download=1`,
                  fallbackFileName: activeDoc.fileName || `${activeDoc.id}.xer`,
                  expectedMimeType: 'application/octet-stream',
                }).catch(() => undefined);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Download .XER
            </button>
          )}

          {onOpenZoningModal && (
            <button
              type="button"
              onClick={() => onOpenZoningModal('suggest')}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 whitespace-nowrap shrink-0"
            >
              <MapPin className="w-3.5 h-3.5" />
              Suggest Project Zoning
            </button>
          )}

          {onUploadKBFile && (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xer"
                className="hidden"
                onChange={(e) => handleUploadXerFile(e.target.files?.[0])}
              />
              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0 disabled:opacity-50"
              >
                <Upload className="w-3.5 h-3.5" />
                {uploading ? 'Parsing .XER...' : 'Upload .XER'}
              </button>
            </>
          )}
        </div>
      </div>

      {error && (
        <div className="px-6 py-3 bg-red-50 border-b border-red-200 text-xs text-red-700 font-medium">
          {error}
        </div>
      )}

      {/* Loading skeleton */}
      {loading && !data && (
        <div className="p-6 space-y-3">
          <div className="h-16 bg-slate-100 rounded animate-pulse" />
          <div className="h-48 bg-slate-100 rounded animate-pulse" />
        </div>
      )}

      {/* Parsed P6 XER Schedule View */}
      {data?.hasParsedXer && summary && (
        <>
          {/* 4-column Key Metrics Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
            <div className="px-6 py-4">
              <div className="text-xs text-slate-500">Project Schedule Window</div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 mt-1">
                {summary.planStart} → {summary.forecastFinish}
              </div>
              <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                Data Date: {summary.dataDate || 'n/a'}
                {summary.mustFinishBy && summary.mustFinishBy !== 'n/a' ? ` · Must Finish ${summary.mustFinishBy}` : ''}
              </div>
            </div>

            <div className="px-6 py-4">
              <div className="text-xs text-slate-500">Activities & Weighted Progress</div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 mt-1">
                {summary.totalActivities.toLocaleString()} Tasks · {summary.overallProgressPct ?? 0}%
              </div>
              <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                {summary.completedCount.toLocaleString()} Done · {summary.inProgressCount.toLocaleString()} Active ·{' '}
                {summary.notStartedCount.toLocaleString()} Pending
              </div>
            </div>

            <div className="px-6 py-4">
              <div className="text-xs text-slate-500">Critical Path & Negative Float</div>
              <div
                className={`text-sm font-semibold font-mono tabular-nums mt-1 ${
                  summary.negativeFloatCount > 0 || summary.criticalCount > 0 ? 'text-red-700' : 'text-slate-900'
                }`}
              >
                {summary.criticalCount.toLocaleString()} Critical ({summary.negativeFloatCount.toLocaleString()} Negative Float)
              </div>
              <div className="text-xs text-slate-500 mt-0.5">
                Driving path or total float ≤ 0d
              </div>
            </div>

            <div className="px-6 py-4">
              <div className="text-xs text-slate-500">Milestones & Logic Network</div>
              <div className="text-sm font-semibold font-mono tabular-nums text-slate-900 mt-1">
                {summary.milestoneCount.toLocaleString()} Milestones · {summary.relationshipCount.toLocaleString()} Links
              </div>
              <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
                {data.wbsNodes.length.toLocaleString()} WBS Elements
                {typeof summary.totalPlannedCost === 'number'
                  ? ` · Planned $${(summary.totalPlannedCost / 1_000_000).toFixed(2)}M`
                  : ''}
              </div>
            </div>
          </div>

          {/* Filter & Segmented Controls Toolbar */}
          <div className="px-6 py-3.5 border-b border-slate-200 flex flex-col xl:flex-row xl:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit overflow-x-auto max-w-full">
              {(
                [
                  { id: 'all', label: `All Activities (${summary.totalActivities.toLocaleString()})` },
                  { id: 'critical', label: `Critical Path (${summary.criticalCount.toLocaleString()})` },
                  { id: 'milestones', label: `Milestones (${summary.milestoneCount.toLocaleString()})` },
                  { id: 'wbs', label: `WBS Breakdown (${data.wbsNodes.length.toLocaleString()})` },
                ] as { id: ScheduleTabView; label: string }[]
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => {
                    setViewTab(tab.id);
                    setPage(1);
                    setExpandedTaskId(null);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                    viewTab === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {viewTab !== 'wbs' && (
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    type="text"
                    value={searchInput}
                    onChange={(e) => setSearchInput(e.target.value)}
                    placeholder="Search ID, activity, WBS..."
                    className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-52 focus:outline-none focus:ring-1 focus:ring-blue-700"
                  />
                </div>

                <select
                  aria-label="Filter by WBS"
                  value={wbsIdFilter}
                  onChange={(e) => {
                    setWbsIdFilter(e.target.value);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md max-w-[220px] truncate"
                >
                  <option value="">All WBS Nodes</option>
                  {data.wbsNodes.map((w) => (
                    <option key={w.wbsId} value={w.wbsId}>
                      {'\u00A0\u00A0'.repeat(Math.min(w.level, 5))}
                      {w.shortName} — {w.name} ({w.totalActivities})
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by Status"
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as typeof statusFilter);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="ALL">All States</option>
                  <option value="Active">In Progress</option>
                  <option value="Not Started">Not Started</option>
                  <option value="Complete">Complete</option>
                </select>

                <select
                  aria-label="Sort Activities"
                  value={sortKey}
                  onChange={(e) => {
                    setSortKey(e.target.value as ScheduleSortKey);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="start">Sort: Start Date</option>
                  <option value="float">Sort: Lowest Float</option>
                  <option value="duration">Sort: Longest Duration</option>
                  <option value="code">Sort: Activity ID</option>
                </select>

                {(wbsIdFilter || statusFilter !== 'ALL' || debouncedSearch) && (
                  <button
                    type="button"
                    onClick={() => {
                      setWbsIdFilter('');
                      setStatusFilter('ALL');
                      setSearchInput('');
                      setDebouncedSearch('');
                      setPage(1);
                    }}
                    className="px-2.5 py-1.5 text-xs text-blue-700 hover:underline whitespace-nowrap shrink-0"
                  >
                    Clear Filters
                  </button>
                )}
              </div>
            )}
          </div>

          {/* WBS Hierarchy Breakdown Table */}
          {viewTab === 'wbs' ? (
            <div className="overflow-x-auto max-h-[540px] overflow-y-auto">
              <table className="w-full text-left border-collapse">
                <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 z-10">
                  <tr className="text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-6">WBS Structure</th>
                    <th className="py-2.5 px-3 text-right">Tasks</th>
                    <th className="py-2.5 px-3 text-right">Critical</th>
                    <th className="py-2.5 px-3 text-right">Milestones</th>
                    <th className="py-2.5 px-3 text-right">Min Float</th>
                    <th className="py-2.5 px-3">Start → Finish</th>
                    <th className="py-2.5 px-3 text-right">Progress</th>
                    <th className="py-2.5 px-6 text-right">Drill Down</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200 text-xs">
                  {data.wbsNodes.map((w) => (
                    <tr key={w.wbsId} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2.5 px-6">
                        <div
                          className="flex items-center gap-2"
                          style={{ paddingLeft: `${Math.min(w.level, 6) * 16}px` }}
                        >
                          <span className="font-mono text-[11px] text-slate-500 shrink-0">{w.shortName}</span>
                          <span className={`${w.level <= 1 ? 'font-semibold text-slate-900' : 'text-slate-800'}`}>
                            {w.name}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                        {w.totalActivities.toLocaleString()}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                          w.criticalCount > 0 ? 'text-red-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        {w.criticalCount.toLocaleString()}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-600">
                        {w.milestoneCount.toLocaleString()}
                      </td>
                      <td
                        className={`py-2.5 px-3 text-right font-mono tabular-nums ${
                          w.minFloatDays !== null && w.minFloatDays <= 0
                            ? 'text-red-700 font-medium'
                            : w.minFloatDays !== null && w.minFloatDays <= 10
                              ? 'text-amber-700'
                              : 'text-slate-600'
                        }`}
                      >
                        {w.minFloatDays !== null ? `${w.minFloatDays}d` : 'n/a'}
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {w.startDate || '?'} → {w.finishDate || '?'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-800">
                        {w.progressPct}%
                      </td>
                      <td className="py-2.5 px-6 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            setWbsIdFilter(w.wbsId);
                            setViewTab('all');
                            setPage(1);
                          }}
                          className="text-blue-700 hover:underline font-medium whitespace-nowrap"
                        >
                          View Activities
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <>
              {/* Activity & Timeline Grid */}
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                      <th className="py-2.5 px-6 whitespace-nowrap">Activity ID</th>
                      <th className="py-2.5 px-3">Activity Name & WBS</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">State</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Dur</th>
                      <th className="py-2.5 px-3 text-right whitespace-nowrap">Total Float</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Start</th>
                      <th className="py-2.5 px-3 whitespace-nowrap">Finish</th>
                      <th className="py-2.5 px-6 min-w-[180px]">
                        <div className="flex items-center justify-between">
                          <span>Timeline Bar</span>
                          <span className="font-mono text-[10px] text-slate-400">
                            {data.timelineBounds.minDate.slice(0, 7)} – {data.timelineBounds.maxDate.slice(0, 7)}
                          </span>
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {data.activities.items.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-10 px-6 text-center text-slate-500">
                          No schedule activities match the active filters.
                        </td>
                      </tr>
                    ) : (
                      data.activities.items.map((act) => {
                        const geom = computeBarGeometry(act);
                        const isExpanded = expandedTaskId === act.id;
                        const floatClass =
                          act.totalFloatDays === null
                            ? 'text-slate-500'
                            : act.totalFloatDays <= 0
                              ? 'text-red-700 font-semibold'
                              : act.totalFloatDays <= 10
                                ? 'text-amber-700 font-medium'
                                : 'text-slate-700';

                        return (
                          <tr
                            key={act.id}
                            onClick={() => setExpandedTaskId(isExpanded ? null : act.id)}
                            className={`cursor-pointer transition-colors ${
                              isExpanded ? 'bg-blue-50/50' : 'hover:bg-slate-50/80'
                            }`}
                          >
                            <td className="py-2.5 px-6 font-mono text-blue-700 whitespace-nowrap align-top">
                              <div>{act.code}</div>
                              {act.isMilestone && (
                                <div className="text-[10px] text-slate-500">{act.taskType}</div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 align-top max-w-md">
                              <div className="font-medium text-slate-900">
                                {act.name}
                              </div>
                              <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                                {act.wbsName}
                                {act.isCritical ? ' · Critical Path' : ''}
                              </div>
                              {isExpanded && (
                                <div className="mt-2 pt-2 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-slate-600 font-mono tabular-nums">
                                  <div>Pct: {act.pct}%</div>
                                  <div>Rem Dur: {act.remainDurationDays}d</div>
                                  <div>Free Float: {act.freeFloatDays !== null ? `${act.freeFloatDays}d` : 'n/a'}</div>
                                  <div>Logic: {act.predCount} Pred / {act.succCount} Succ</div>
                                  {act.baselineStart && (
                                    <div className="col-span-2">
                                      BL: {act.baselineStart} → {act.baselineFinish || '?'}
                                    </div>
                                  )}
                                  {act.constraintType && (
                                    <div className="col-span-2">Constraint: {act.constraintType}</div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap align-top">
                              <span
                                className={`font-medium ${
                                  act.status === 'Complete'
                                    ? 'text-emerald-700'
                                    : act.status === 'Active'
                                      ? 'text-blue-700'
                                      : 'text-slate-600'
                                }`}
                              >
                                {act.status}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap align-top">
                              {act.origDurationDays}d
                            </td>
                            <td className={`py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap align-top ${floatClass}`}>
                              {act.totalFloatDays !== null ? `${act.totalFloatDays}d` : 'n/a'}
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap align-top">
                              {act.startDate || '—'}
                            </td>
                            <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap align-top">
                              {act.finishDate || '—'}
                            </td>
                            <td className="py-2.5 px-6 align-middle">
                              {geom ? (
                                <div className="relative h-4 bg-slate-100 rounded-xs overflow-hidden">
                                  {timelineMetrics?.dataDatePct !== null && timelineMetrics?.dataDatePct !== undefined && (
                                    <div
                                      aria-hidden="true"
                                      className="absolute top-0 bottom-0 w-px bg-amber-500/70 z-10"
                                      style={{ left: `${timelineMetrics.dataDatePct}%` }}
                                    />
                                  )}
                                  {act.isMilestone ? (
                                    <div
                                      aria-hidden="true"
                                      className={`absolute top-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 ${
                                        act.status === 'Complete'
                                          ? 'bg-emerald-600'
                                          : act.isCritical
                                            ? 'bg-red-600'
                                            : 'bg-slate-800'
                                      }`}
                                      style={{ left: `calc(${geom.leftPct}% - 4px)` }}
                                    />
                                  ) : (
                                    <div
                                      aria-hidden="true"
                                      className={`absolute top-1 bottom-1 rounded-xs ${
                                        act.status === 'Complete'
                                          ? 'bg-emerald-600'
                                          : act.isCritical
                                            ? 'bg-red-600'
                                            : 'bg-blue-700'
                                      }`}
                                      style={{
                                        left: `${geom.leftPct}%`,
                                        width: `${geom.widthPct}%`,
                                      }}
                                    />
                                  )}
                                </div>
                              ) : (
                                <span className="text-[11px] text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination Footer */}
              <div className="px-6 py-3 border-t border-slate-200 bg-slate-50/50 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-slate-600">
                <div className="font-mono tabular-nums">
                  {data.activities.totalMatched === 0
                    ? '0 matching activities'
                    : `Showing ${((data.activities.page - 1) * data.activities.limit + 1).toLocaleString()}–${Math.min(
                        data.activities.page * data.activities.limit,
                        data.activities.totalMatched
                      ).toLocaleString()} of ${data.activities.totalMatched.toLocaleString()} matching activities`}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={data.activities.page <= 1 || loading}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    <ChevronLeft className="w-3.5 h-3.5" />
                    Prev
                  </button>
                  <span className="font-mono tabular-nums">
                    Page {data.activities.page} / {data.activities.totalPages}
                  </span>
                  <button
                    type="button"
                    disabled={data.activities.page >= data.activities.totalPages || loading}
                    onClick={() => setPage((p) => Math.min(data.activities.totalPages, p + 1))}
                    className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-slate-300 rounded hover:bg-slate-50 disabled:opacity-40 whitespace-nowrap shrink-0"
                  >
                    Next
                    <ChevronRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* Fallback when no .xer binary is uploaded or selected */}
      {!loading && data && !data.hasParsedXer && (
        <div className="p-6 space-y-4">
          {data.scheduleBaseline && (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pb-4 border-b border-slate-200">
              <div>
                <div className="text-xs text-slate-500">Schedule Baseline Metric</div>
                <div className="text-sm font-semibold text-slate-900 mt-0.5">
                  {data.scheduleBaseline.baselineValue}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Current Actual</div>
                <div className="text-sm font-semibold text-red-700 mt-0.5">
                  {data.scheduleBaseline.currentActual}
                </div>
              </div>
              <div>
                <div className="text-xs text-slate-500">Baseline Variance</div>
                <div className="text-sm font-semibold text-slate-900 mt-0.5">
                  {data.scheduleBaseline.varianceText}
                </div>
              </div>
            </div>
          )}

          {activeDoc?.textPreview ? (
            <pre className="p-4 bg-slate-50 border border-slate-200 rounded text-xs font-mono text-slate-700 whitespace-pre-wrap max-h-72 overflow-y-auto">
              {activeDoc.textPreview}
            </pre>
          ) : (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 py-2">
              <div className="flex items-start gap-3">
                <div className="p-2 bg-slate-100 rounded-md text-slate-600 shrink-0">
                  {activeDoc ? <FileSpreadsheet className="w-4 h-4" /> : <Calendar className="w-4 h-4" />}
                </div>
                <div>
                  <div className="text-sm font-medium text-slate-900">
                    {activeDoc ? activeDoc.title : 'No Primavera P6 .xer schedule file uploaded yet'}
                  </div>
                  <p className="text-xs text-slate-600 mt-0.5 max-w-xl">
                    {activeDoc?.excerpt ||
                      'Upload a Primavera P6 .xer export to inspect full WBS hierarchy, activities, milestones, float, and timeline bars inside this workspace.'}
                  </p>
                </div>
              </div>
              {onUploadKBFile && (
                <button
                  type="button"
                  disabled={uploading}
                  onClick={() => fileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
                >
                  <Upload className="w-3.5 h-3.5" />
                  {uploading ? 'Parsing .XER...' : 'Upload .XER Schedule'}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
