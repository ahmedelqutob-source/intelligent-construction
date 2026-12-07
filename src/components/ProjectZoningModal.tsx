import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Layers,
  MapPin,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type {
  ActiveScheduleActivity,
  ActiveScheduleResponse,
  ActiveScheduleWbsNode,
  PlatformState,
  ProposedZoneLocation,
  SiteLocation,
} from '../types/pmo.ts';
import { trackedFetch as fetch } from '../utils/operationProgress.ts';
import { downloadApiBinaryFile } from '../utils/fileDownload.ts';
import { InlineProgressBar } from './OperationProgressBar.tsx';

export type ZoningModalMode = 'suggest' | 'manual' | 'excel';

interface ProjectZoningModalProps {
  isOpen: boolean;
  initialMode?: ZoningModalMode;
  editingLocation?: SiteLocation | null;
  operatorName?: string;
  state: PlatformState;
  onClose: () => void;
  onStateUpdate: (state: PlatformState) => void;
}

function readSpreadsheetAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error(`Failed to read "${file.name}".`));
    reader.readAsDataURL(file);
  });
}

export function ProjectZoningModal({
  isOpen,
  initialMode = 'suggest',
  editingLocation = null,
  operatorName = 'PMO Reviewer',
  state,
  onClose,
  onStateUpdate,
}: ProjectZoningModalProps) {
  const [tab, setTab] = useState<ZoningModalMode>(editingLocation ? 'manual' : initialMode);

  // Schedule context (WBS + Activity search) loaded from /api/schedule/active
  const [wbsNodes, setWbsNodes] = useState<ActiveScheduleWbsNode[]>([]);
  const [scheduleTitle, setScheduleTitle] = useState<string>('');
  const [activitySearch, setActivitySearch] = useState('');
  const [activityResults, setActivityResults] = useState<ActiveScheduleActivity[]>([]);
  const [searchingActs, setSearchingActs] = useState(false);

  // AI Proposal state
  const [proposing, setProposing] = useState(false);
  const [proposeError, setProposeError] = useState<string | null>(null);
  const [analysisSummary, setAnalysisSummary] = useState<string>('');
  const [proposedZones, setProposedZones] = useState<(ProposedZoneLocation & { selected: boolean })[]>([]);
  const [expandedProposalId, setExpandedProposalId] = useState<string | null>(null);
  const [replaceExisting, setReplaceExisting] = useState<boolean>(true);
  const [applying, setApplying] = useState(false);

  // Manual / Edit state
  const [zoneCode, setZoneCode] = useState('');
  const [locName, setLocName] = useState('');
  const [sector, setSector] = useState('');
  const [level, setLevel] = useState('');
  const [discipline, setDiscipline] = useState('Multi-Discipline');
  const [contractor, setContractor] = useState('Project Team');
  const [viewpointHint, setViewpointHint] = useState('');
  const [linkedDesignIds, setLinkedDesignIds] = useState<string[]>([]);
  const [linkedWbsIds, setLinkedWbsIds] = useState<string[]>([]);
  const [linkedActivityCodes, setLinkedActivityCodes] = useState<string[]>([]);
  const [manualActCodeInput, setManualActCodeInput] = useState('');
  const [savingManual, setSavingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  // Excel Import state
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [excelDragOver, setExcelDragOver] = useState(false);
  const [parsingExcel, setParsingExcel] = useState(false);
  const [excelError, setExcelError] = useState<string | null>(null);
  const [excelFileName, setExcelFileName] = useState<string | null>(null);
  const [excelSheetName, setExcelSheetName] = useState<string | null>(null);
  const [excelWarnings, setExcelWarnings] = useState<string[]>([]);
  const [excelZones, setExcelZones] = useState<(ProposedZoneLocation & { selected: boolean })[]>([]);
  const [excelReplaceExisting, setExcelReplaceExisting] = useState<boolean>(false);
  const [applyingExcel, setApplyingExcel] = useState(false);
  const [downloadingTemplate, setDownloadingTemplate] = useState<'blank' | 'current' | null>(null);

  const designDocs = useMemo(
    () =>
      state.kbDocuments.filter(
        (d) =>
          d.folderNumber === '02' ||
          d.folderNumber === '03' ||
          Boolean(d.fileName && /\.(dwg|dxf|rvt|ifc)$/i.test(d.fileName))
      ),
    [state.kbDocuments]
  );

  const wbsById = useMemo(() => {
    const map = new Map<string, ActiveScheduleWbsNode>();
    for (const w of wbsNodes) map.set(w.wbsId, w);
    return map;
  }, [wbsNodes]);

  const designById = useMemo(() => {
    const map = new Map<string, { title: string; fileName?: string }>();
    for (const d of designDocs) map.set(d.id, { title: d.title, fileName: d.fileName });
    return map;
  }, [designDocs]);

  useEffect(() => {
    if (!isOpen) return;
    setTab(editingLocation ? 'manual' : initialMode);
    if (editingLocation) {
      setZoneCode(editingLocation.zoneCode || '');
      setLocName(editingLocation.name);
      setSector(editingLocation.sector);
      setLevel(editingLocation.level);
      setDiscipline(editingLocation.defaultDiscipline);
      setContractor(editingLocation.defaultContractor);
      setViewpointHint(editingLocation.viewpointHint || '');
      setLinkedDesignIds(editingLocation.linkedDesignDocIds || []);
      setLinkedWbsIds(editingLocation.linkedScheduleWbsIds || []);
      setLinkedActivityCodes(editingLocation.linkedScheduleActivityCodes || []);
    } else {
      setZoneCode('');
      setLocName('');
      setSector('');
      setLevel('');
      setDiscipline('Multi-Discipline');
      setContractor('Project Team');
      setViewpointHint('');
      setLinkedDesignIds([]);
      setLinkedWbsIds([]);
      setLinkedActivityCodes([]);
    }
    setManualError(null);
    setExcelError(null);
  }, [isOpen, initialMode, editingLocation]);

  // Load WBS nodes once modal opens
  useEffect(() => {
    if (!isOpen) return;
    fetch('/api/schedule/active?limit=25')
      .then((r) => r.json())
      .then((json: ActiveScheduleResponse) => {
        setWbsNodes(json.wbsNodes || []);
        setScheduleTitle(json.summary?.projectTitle || json.activeDoc?.title || '');
        setActivityResults(json.activities?.items || []);
      })
      .catch(() => undefined);
  }, [isOpen]);

  // Live search schedule activities
  useEffect(() => {
    if (!isOpen) return;
    const t = setTimeout(() => {
      setSearchingActs(true);
      const qs = new URLSearchParams({ limit: '20' });
      if (activitySearch.trim()) qs.set('search', activitySearch.trim());
      fetch(`/api/schedule/active?${qs.toString()}`)
        .then((r) => r.json())
        .then((json: ActiveScheduleResponse) => {
          setActivityResults(json.activities?.items || []);
        })
        .catch(() => undefined)
        .finally(() => setSearchingActs(false));
    }, 200);
    return () => clearTimeout(t);
  }, [isOpen, activitySearch]);

  const runProposeZoning = useCallback(async () => {
    setProposing(true);
    setProposeError(null);
    try {
      const res = await fetch('/api/locations/propose-zoning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const json = (await res.json()) as {
        analysisSummary?: string;
        zones?: ProposedZoneLocation[];
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || 'Failed to synthesize project zoning.');
      }
      setAnalysisSummary(json.analysisSummary || '');
      setProposedZones((json.zones || []).map((z) => ({ ...z, selected: true })));
      if ((json.zones || []).length > 0) {
        setExpandedProposalId(json.zones![0].tempId);
      }
    } catch (err) {
      setProposeError(err instanceof Error ? err.message : 'Unable to generate zoning proposal.');
    } finally {
      setProposing(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen && tab === 'suggest' && proposedZones.length === 0 && !proposing && !proposeError) {
      runProposeZoning();
    }
  }, [isOpen, tab, proposedZones.length, proposing, proposeError, runProposeZoning]);

  if (!isOpen) return null;

  const handleApplyProposed = async () => {
    const selected = proposedZones.filter((z) => z.selected && z.name.trim());
    if (selected.length === 0) {
      setProposeError('Select at least one zone to apply.');
      return;
    }
    setApplying(true);
    setProposeError(null);
    try {
      const res = await fetch('/api/locations/apply-zoning', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-pmo-actor': operatorName.trim() || 'PMO Reviewer',
        },
        body: JSON.stringify({
          zones: selected,
          replaceExisting,
          actor: operatorName.trim() || 'PMO Reviewer',
        }),
      });
      const json = (await res.json()) as { state?: PlatformState; error?: string };
      if (!res.ok || !json.state) {
        throw new Error(json.error || 'Failed to apply project zoning.');
      }
      onStateUpdate(json.state);
      onClose();
    } catch (err) {
      setProposeError(err instanceof Error ? err.message : 'Failed to save zoning.');
    } finally {
      setApplying(false);
    }
  };

  const handleSaveManual = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!locName.trim()) {
      setManualError('Location name is required.');
      return;
    }
    setSavingManual(true);
    setManualError(null);
    try {
      const payload = {
        zoneCode: zoneCode.trim(),
        name: locName.trim(),
        sector: sector.trim() || 'General Sector',
        level: level.trim() || 'All Levels',
        defaultDiscipline: discipline.trim() || 'Multi-Discipline',
        defaultContractor: contractor.trim() || 'Project Team',
        viewpointHint: viewpointHint.trim(),
        linkedDesignDocIds: linkedDesignIds,
        linkedScheduleWbsIds: linkedWbsIds,
        linkedScheduleActivityCodes: linkedActivityCodes,
        source: 'Manual' as const,
        actor: operatorName.trim() || 'PMO Reviewer',
      };
      const url = editingLocation ? `/api/locations/${editingLocation.id}` : '/api/locations';
      const method = editingLocation ? 'PATCH' : 'POST';
      const res = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'x-pmo-actor': operatorName.trim() || 'PMO Reviewer',
        },
        body: JSON.stringify(payload),
      });
      const json = (await res.json()) as { state?: PlatformState; error?: string };
      if (!res.ok || !json.state) {
        throw new Error(json.error || 'Unable to save site location.');
      }
      onStateUpdate(json.state);
      onClose();
    } catch (err) {
      setManualError(err instanceof Error ? err.message : 'Unable to save location.');
    } finally {
      setSavingManual(false);
    }
  };

  const updateProposal = (tempId: string, updater: (prev: ProposedZoneLocation & { selected: boolean }) => ProposedZoneLocation & { selected: boolean }) => {
    setProposedZones((prev) => prev.map((z) => (z.tempId === tempId ? updater(z) : z)));
  };

  const updateExcelZone = (tempId: string, updater: (prev: ProposedZoneLocation & { selected: boolean }) => ProposedZoneLocation & { selected: boolean }) => {
    setExcelZones((prev) => prev.map((z) => (z.tempId === tempId ? updater(z) : z)));
  };

  const handleDownloadExcelTemplate = async (includeCurrent: boolean) => {
    const mode = includeCurrent ? 'current' : 'blank';
    setDownloadingTemplate(mode);
    setExcelError(null);
    try {
      const code = (state.projectCode || 'PMO').replace(/[^a-zA-Z0-9._-]+/g, '-');
      const url = includeCurrent
        ? '/api/locations/excel-template?includeCurrent=1&encoding=base64'
        : '/api/locations/excel-template?encoding=base64';
      await downloadApiBinaryFile({
        url,
        fallbackFileName: includeCurrent
          ? `${code}_Site_Zones_Export.xlsx`
          : `${code}_Site_Zoning_Template.xlsx`,
        expectedMimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        requireZipSignature: true,
      });
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : 'Unable to download the Excel template.');
    } finally {
      setDownloadingTemplate(null);
    }
  };

  const handleExcelFileSelected = async (file: File | null | undefined) => {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) {
      setExcelError('Spreadsheet exceeds the 5 MB limit.');
      return;
    }
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'xls') {
      setExcelError('Legacy .xls files are not supported directly. Open the file in Excel, choose Save As → Excel Workbook (.xlsx) or CSV (.csv), and upload it again.');
      return;
    }
    if (ext !== 'xlsx' && ext !== 'xlsm' && ext !== 'csv') {
      setExcelError('Please upload an Excel (.xlsx / .xlsm) or CSV (.csv) spreadsheet using the downloadable template.');
      return;
    }

    setParsingExcel(true);
    setExcelError(null);
    setExcelWarnings([]);
    try {
      const dataUrl = await readSpreadsheetAsDataUrl(file);
      const res = await fetch('/api/locations/parse-excel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: file.name, dataUrl }),
      });
      const json = (await res.json()) as {
        zones?: ProposedZoneLocation[];
        warnings?: string[];
        sheetName?: string;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || 'Could not read the uploaded spreadsheet.');
      }
      setExcelFileName(file.name);
      setExcelSheetName(json.sheetName || null);
      setExcelWarnings(Array.isArray(json.warnings) ? json.warnings : []);
      setExcelZones((json.zones || []).map((z) => ({ ...z, selected: true })));
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : 'Unable to parse spreadsheet.');
      setExcelZones([]);
    } finally {
      setParsingExcel(false);
      if (excelInputRef.current) excelInputRef.current.value = '';
    }
  };

  const handleApplyExcelZones = async () => {
    const selected = excelZones.filter((z) => z.selected && z.name.trim());
    if (selected.length === 0) {
      setExcelError('Select at least one zone from the preview table to import.');
      return;
    }
    setApplyingExcel(true);
    setExcelError(null);
    try {
      const res = await fetch('/api/locations/apply-zoning', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-pmo-actor': operatorName.trim() || 'PMO Reviewer',
        },
        body: JSON.stringify({
          zones: selected,
          replaceExisting: excelReplaceExisting,
          source: 'Excel Import',
          actor: operatorName.trim() || 'PMO Reviewer',
        }),
      });
      const json = (await res.json()) as { state?: PlatformState; error?: string };
      if (!res.ok || !json.state) {
        throw new Error(json.error || 'Failed to import Excel zones.');
      }
      onStateUpdate(json.state);
      onClose();
    } catch (err) {
      setExcelError(err instanceof Error ? err.message : 'Failed to save imported zones.');
    } finally {
      setApplyingExcel(false);
    }
  };

  const toggleItem = (list: string[], id: string) =>
    list.includes(id) ? list.filter((x) => x !== id) : [...list, id];

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-5xl max-h-[90vh] flex flex-col overflow-hidden shadow-xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div>
            <div className="text-xs font-mono text-blue-700">
              Project Zoning & Site Location Distribution
            </div>
            <h2 className="text-base font-semibold text-slate-900 mt-0.5">
              {editingLocation
                ? `Edit Zone & Links: ${editingLocation.name}`
                : 'Define Project Zones Linked to Design Drawings & Schedule Activities'}
            </h2>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            {!editingLocation && (
              <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
                <button
                  type="button"
                  onClick={() => setTab('suggest')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                    tab === 'suggest' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5 text-blue-700" />
                  AI Suggested
                </button>
                <button
                  type="button"
                  onClick={() => setTab('excel')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                    tab === 'excel' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Import Excel
                </button>
                <button
                  type="button"
                  onClick={() => setTab('manual')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md whitespace-nowrap ${
                    tab === 'manual' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Plus className="w-3.5 h-3.5" />
                  Manual Entry
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label="Close Project Zoning modal"
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-5">
          {/* Context summary bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-200 text-xs text-slate-600">
            <div className="flex flex-wrap items-center gap-2 font-mono">
              <span>{designDocs.length} Design / Drawing Docs (Folders 02 & 03)</span>
              <span aria-hidden="true">·</span>
              <span>{wbsNodes.length > 0 ? `${wbsNodes.length} P6 WBS Nodes (${scheduleTitle})` : 'No parsed .xer WBS loaded'}</span>
            </div>
            {tab === 'suggest' && (
              <button
                type="button"
                disabled={proposing}
                onClick={runProposeZoning}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100/70 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${proposing ? 'animate-spin' : ''}`} />
                {proposing ? 'Analyzing Drawings & .XER...' : 'Re-generate Zoning Proposal'}
              </button>
            )}
          </div>

          {tab === 'suggest' ? (
            <div className="space-y-4">
              {proposeError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-md text-xs text-red-700 flex items-center justify-between gap-3">
                  <span>{proposeError}</span>
                  <button
                    type="button"
                    onClick={() => setTab('manual')}
                    className="px-2.5 py-1 bg-white border border-red-300 rounded text-red-800 font-medium whitespace-nowrap shrink-0"
                  >
                    Switch to Manual Entry
                  </button>
                </div>
              )}

              {proposing && (
                <div className="p-8 border border-slate-200 rounded-lg bg-slate-50/70 text-center space-y-2">
                  <Sparkles className="w-5 h-5 text-blue-700 mx-auto animate-pulse" />
                  <div className="text-sm font-medium text-slate-900">
                    Synthesizing Project Zoning & Site Locations from Drawings and .XER Schedule...
                  </div>
                  <p className="text-xs text-slate-500">
                    Mapping facility zones, sectors, levels, design drawing IDs, and Primavera P6 WBS / activity links.
                  </p>
                </div>
              )}

              {!proposing && analysisSummary && (
                <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-md text-xs text-slate-700">
                  <span className="font-semibold text-slate-900">Zoning Synthesis: </span>
                  {analysisSummary}
                </div>
              )}

              {!proposing && proposedZones.length > 0 && (
                <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                  {proposedZones.map((zone) => {
                    const isExpanded = expandedProposalId === zone.tempId;
                    return (
                      <div key={zone.tempId} className={`p-4 space-y-3 ${zone.selected ? 'bg-white' : 'bg-slate-50 opacity-65'}`}>
                        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                          <div className="flex items-start gap-3 flex-1 min-w-0">
                            <input
                              type="checkbox"
                              checked={zone.selected}
                              onChange={(e) =>
                                updateProposal(zone.tempId, (prev) => ({ ...prev, selected: e.target.checked }))
                              }
                              className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-700"
                            />
                            <div className="flex-1 min-w-0 space-y-2">
                              <div className="grid grid-cols-1 sm:grid-cols-6 gap-2">
                                <input
                                  type="text"
                                  value={zone.zoneCode}
                                  onChange={(e) =>
                                    updateProposal(zone.tempId, (prev) => ({ ...prev, zoneCode: e.target.value }))
                                  }
                                  placeholder="Code"
                                  className="px-2.5 py-1 text-xs font-mono border border-slate-300 rounded"
                                />
                                <input
                                  type="text"
                                  value={zone.name}
                                  onChange={(e) =>
                                    updateProposal(zone.tempId, (prev) => ({ ...prev, name: e.target.value }))
                                  }
                                  placeholder="Zone / Location Name"
                                  className="sm:col-span-2 px-2.5 py-1 text-xs font-medium border border-slate-300 rounded"
                                />
                                <input
                                  type="text"
                                  value={zone.sector}
                                  onChange={(e) =>
                                    updateProposal(zone.tempId, (prev) => ({ ...prev, sector: e.target.value }))
                                  }
                                  placeholder="Sector"
                                  className="px-2.5 py-1 text-xs border border-slate-300 rounded"
                                />
                                <input
                                  type="text"
                                  value={zone.level}
                                  onChange={(e) =>
                                    updateProposal(zone.tempId, (prev) => ({ ...prev, level: e.target.value }))
                                  }
                                  placeholder="Level"
                                  className="px-2.5 py-1 text-xs border border-slate-300 rounded"
                                />
                                <input
                                  type="text"
                                  value={zone.defaultDiscipline}
                                  onChange={(e) =>
                                    updateProposal(zone.tempId, (prev) => ({
                                      ...prev,
                                      defaultDiscipline: e.target.value,
                                    }))
                                  }
                                  placeholder="Discipline"
                                  className="px-2.5 py-1 text-xs border border-slate-300 rounded"
                                />
                              </div>

                              <div className="flex flex-wrap items-center gap-3 text-xs text-slate-600">
                                <span>{zone.rationale}</span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono text-slate-700">
                                  {zone.linkedDesignDocIds.length} Drawings · {zone.linkedScheduleWbsIds.length} WBS ·{' '}
                                  {zone.linkedScheduleActivityCodes.length} Activities
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => setExpandedProposalId(isExpanded ? null : zone.tempId)}
                              className="px-2.5 py-1 text-xs font-medium text-blue-700 border border-blue-200 rounded hover:bg-blue-50 whitespace-nowrap"
                            >
                              {isExpanded ? 'Hide Links' : 'Edit Design & Schedule Links'}
                            </button>
                            <button
                              type="button"
                              aria-label={`Remove ${zone.name}`}
                              onClick={() =>
                                setProposedZones((prev) => prev.filter((z) => z.tempId !== zone.tempId))
                              }
                              className="p-1 text-slate-400 hover:text-red-700"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isExpanded && (
                          <div className="pt-3 border-t border-slate-100 grid grid-cols-1 lg:grid-cols-2 gap-4">
                            <div>
                              <div className="text-xs font-medium text-slate-700 mb-1.5 flex items-center gap-1.5">
                                <FileText className="w-3.5 h-3.5 text-blue-700" />
                                Linked Design Drawings (Folders 02 & 03)
                              </div>
                              {designDocs.length === 0 ? (
                                <div className="text-xs text-slate-500">No design documents uploaded yet.</div>
                              ) : (
                                <div className="max-h-36 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100">
                                  {designDocs.map((doc) => {
                                    const checked = zone.linkedDesignDocIds.includes(doc.id);
                                    return (
                                      <label key={doc.id} className="flex items-center gap-2 px-2.5 py-1.5 text-xs hover:bg-slate-50 cursor-pointer">
                                        <input
                                          type="checkbox"
                                          checked={checked}
                                          onChange={() =>
                                            updateProposal(zone.tempId, (prev) => ({
                                              ...prev,
                                              linkedDesignDocIds: toggleItem(prev.linkedDesignDocIds, doc.id),
                                            }))
                                          }
                                        />
                                        <span className="font-mono text-[11px] text-slate-500 shrink-0">{doc.id}</span>
                                        <span className="truncate text-slate-800">{doc.title}</span>
                                      </label>
                                    );
                                  })}
                                </div>
                              )}
                            </div>

                            <div>
                              <div className="text-xs font-medium text-slate-700 mb-1.5 flex items-center gap-1.5">
                                <Layers className="w-3.5 h-3.5 text-blue-700" />
                                Linked P6 Schedule WBS & Activity Codes
                              </div>
                              <div className="space-y-2">
                                {zone.linkedScheduleWbsIds.length > 0 && (
                                  <div className="text-[11px] text-slate-600 font-mono">
                                    WBS:{' '}
                                    {zone.linkedScheduleWbsIds
                                      .map((id) => wbsById.get(id)?.name || id)
                                      .join(' · ')}
                                  </div>
                                )}
                                <div className="flex flex-wrap gap-1.5">
                                  {zone.linkedScheduleActivityCodes.map((code) => (
                                    <button
                                      key={code}
                                      type="button"
                                      onClick={() =>
                                        updateProposal(zone.tempId, (prev) => ({
                                          ...prev,
                                          linkedScheduleActivityCodes: prev.linkedScheduleActivityCodes.filter(
                                            (c) => c !== code
                                          ),
                                        }))
                                      }
                                      title="Click to unlink activity"
                                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono bg-slate-100 text-slate-800 rounded hover:bg-red-50 hover:text-red-700"
                                    >
                                      {code}
                                      <X className="w-3 h-3" />
                                    </button>
                                  ))}
                                </div>
                                <div className="relative">
                                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                                  <input
                                    type="text"
                                    value={activitySearch}
                                    onChange={(e) => setActivitySearch(e.target.value)}
                                    placeholder="Search P6 activities to link..."
                                    className="w-full pl-8 pr-3 py-1 text-xs border border-slate-300 rounded"
                                  />
                                </div>
                                {activityResults.length > 0 && (
                                  <div className="max-h-28 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100">
                                    {activityResults.slice(0, 12).map((act) => {
                                      const linked = zone.linkedScheduleActivityCodes.includes(act.code);
                                      return (
                                        <button
                                          key={act.id}
                                          type="button"
                                          onClick={() =>
                                            updateProposal(zone.tempId, (prev) => ({
                                              ...prev,
                                              linkedScheduleActivityCodes: toggleItem(
                                                prev.linkedScheduleActivityCodes,
                                                act.code
                                              ),
                                              linkedScheduleWbsIds: prev.linkedScheduleWbsIds.includes(act.wbsId)
                                                ? prev.linkedScheduleWbsIds
                                                : [...prev.linkedScheduleWbsIds, act.wbsId],
                                            }))
                                          }
                                          className={`w-full px-2.5 py-1 text-left text-[11px] flex items-center justify-between gap-2 hover:bg-slate-50 ${
                                            linked ? 'bg-blue-50/70 text-blue-800 font-medium' : 'text-slate-700'
                                          }`}
                                        >
                                          <span className="truncate">
                                            <span className="font-mono">{act.code}</span> — {act.name}
                                          </span>
                                          {linked && <Check className="w-3 h-3 shrink-0 text-blue-700" />}
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ) : tab === 'excel' ? (
            /* Predefined Excel / CSV Upload & Template Download */
            <div className="space-y-5">
              {/* Step 1: Downloadable Excel Template */}
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                    <FileSpreadsheet className="w-4 h-4 text-emerald-700 shrink-0" />
                    <span>Step 1 · Download the Predefined Excel Template</span>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed">
                    Includes ready-to-fill columns for Zone Code, Location Name, Sector/Building, Level/Floor, Discipline, Contractor, Visual Landmarks, and optional Drawing/Schedule links — plus an Instructions tab.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={downloadingTemplate !== null}
                    onClick={() => void handleDownloadExcelTemplate(false)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50 transition-colors whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {downloadingTemplate === 'blank' ? 'Preparing Template...' : 'Download Excel Template (.xlsx)'}
                  </button>
                  {state.siteLocations.length > 0 && (
                    <button
                      type="button"
                      disabled={downloadingTemplate !== null}
                      onClick={() => void handleDownloadExcelTemplate(true)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-700" />
                      {downloadingTemplate === 'current'
                        ? 'Preparing Export...'
                        : `Export Current ${state.siteLocations.length} Zones (.xlsx)`}
                    </button>
                  )}
                </div>
              </div>

              {/* Step 2: Upload Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setExcelDragOver(true);
                }}
                onDragLeave={() => setExcelDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setExcelDragOver(false);
                  const dropped = e.dataTransfer.files?.[0];
                  void handleExcelFileSelected(dropped);
                }}
                className={`border-2 border-dashed rounded-lg p-6 text-center transition-colors ${
                  excelDragOver
                    ? 'border-blue-600 bg-blue-50/70'
                    : 'border-slate-300 bg-white hover:border-slate-400'
                }`}
              >
                <input
                  ref={excelInputRef}
                  type="file"
                  accept=".xlsx,.xlsm,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-excel.sheet.macroEnabled.12,text/csv"
                  onChange={(e) => void handleExcelFileSelected(e.target.files?.[0])}
                  className="sr-only"
                />
                <div className="flex flex-col items-center gap-2">
                  <div className="w-10 h-10 rounded-lg bg-slate-100 border border-slate-200 flex items-center justify-center">
                    <Upload className="w-4 h-4 text-blue-700" />
                  </div>
                  <div className="text-xs font-semibold text-slate-900">
                    Step 2 · Drop your filled Excel (.xlsx) or CSV (.csv) sheet here
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Up to 500 zones per sheet · Max 5 MB · No AI quota required
                  </div>
                  <button
                    type="button"
                    disabled={parsingExcel}
                    onClick={() => excelInputRef.current?.click()}
                    className="mt-1 inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    {parsingExcel ? 'Reading Spreadsheet...' : excelZones.length > 0 ? 'Upload Different Sheet' : 'Select Excel / CSV File'}
                  </button>
                </div>
              </div>

              {parsingExcel && (
                <InlineProgressBar label="Reading zones & locations from spreadsheet..." />
              )}

              {excelError && (
                <div className="flex items-start gap-2 p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
                  <span>{excelError}</span>
                </div>
              )}

              {excelWarnings.length > 0 && (
                <div className="p-3 rounded-md bg-amber-50 border border-amber-200 text-xs text-amber-900 space-y-1">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                    <span>Import Notes ({excelWarnings.length})</span>
                  </div>
                  <ul className="list-disc pl-5 space-y-0.5 text-[11px] text-amber-800">
                    {excelWarnings.slice(0, 6).map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                    {excelWarnings.length > 6 && (
                      <li>...and {excelWarnings.length - 6} more note(s).</li>
                    )}
                  </ul>
                </div>
              )}

              {/* Step 3: Live Editable Preview Table */}
              {excelZones.length > 0 && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs text-slate-800">
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      <span className="font-semibold">
                        Preview &amp; Confirm ({excelZones.filter((z) => z.selected).length} of {excelZones.length} selected)
                      </span>
                      {excelFileName && (
                        <span className="text-slate-500 font-mono text-[11px]">
                          · {excelFileName}{excelSheetName ? ` (${excelSheetName})` : ''}
                        </span>
                      )}
                    </div>
                    <div className="flex items-center gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setExcelZones((prev) => prev.map((z) => ({ ...z, selected: true })))}
                        className="text-blue-700 hover:underline font-medium"
                      >
                        Select All
                      </button>
                      <span className="text-slate-300">·</span>
                      <button
                        type="button"
                        onClick={() => setExcelZones((prev) => prev.map((z) => ({ ...z, selected: false })))}
                        className="text-slate-600 hover:underline"
                      >
                        Clear
                      </button>
                    </div>
                  </div>

                  <div className="border border-slate-200 rounded-lg overflow-x-auto max-h-[340px] overflow-y-auto">
                    <table className="w-full text-left border-collapse text-xs">
                      <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10 text-[11px] text-slate-600">
                        <tr>
                          <th className="py-2 px-2.5 w-8"></th>
                          <th className="py-2 px-2 font-medium w-24">Zone Code</th>
                          <th className="py-2 px-2 font-medium min-w-[180px]">Location / Zone Name</th>
                          <th className="py-2 px-2 font-medium min-w-[120px]">Sector / Building</th>
                          <th className="py-2 px-2 font-medium min-w-[100px]">Level</th>
                          <th className="py-2 px-2 font-medium min-w-[120px]">Discipline</th>
                          <th className="py-2 px-2 font-medium min-w-[120px]">Contractor</th>
                          <th className="py-2 px-2 font-medium w-10"></th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {excelZones.map((zone) => (
                          <tr key={zone.tempId} className={zone.selected ? 'bg-white' : 'bg-slate-50/70 opacity-60'}>
                            <td className="py-1.5 px-2.5">
                              <input
                                type="checkbox"
                                checked={zone.selected}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, selected: e.target.checked }))
                                }
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={zone.zoneCode}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, zoneCode: e.target.value }))
                                }
                                className="w-full px-1.5 py-1 text-xs font-mono border border-slate-200 rounded"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={zone.name}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, name: e.target.value }))
                                }
                                className="w-full px-1.5 py-1 text-xs font-medium border border-slate-200 rounded"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={zone.sector}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, sector: e.target.value }))
                                }
                                className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={zone.level}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, level: e.target.value }))
                                }
                                className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={zone.defaultDiscipline}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, defaultDiscipline: e.target.value }))
                                }
                                className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="py-1.5 px-2">
                              <input
                                type="text"
                                value={zone.defaultContractor}
                                onChange={(e) =>
                                  updateExcelZone(zone.tempId, (prev) => ({ ...prev, defaultContractor: e.target.value }))
                                }
                                className="w-full px-1.5 py-1 text-xs border border-slate-200 rounded"
                              />
                            </td>
                            <td className="py-1.5 px-2 text-right">
                              <button
                                type="button"
                                onClick={() => setExcelZones((prev) => prev.filter((z) => z.tempId !== zone.tempId))}
                                aria-label={`Remove ${zone.name}`}
                                className="p-1 text-slate-400 hover:text-red-600 rounded"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* Manual Zone / Location Form with Design & Schedule Linkers */
            <form id="manual-zone-form" onSubmit={handleSaveManual} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Zone Code</label>
                  <input
                    type="text"
                    value={zoneCode}
                    onChange={(e) => setZoneCode(e.target.value)}
                    placeholder="e.g. Z-01"
                    className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Site Location / Zone Name</label>
                  <input
                    type="text"
                    required
                    value={locName}
                    onChange={(e) => setLocName(e.target.value)}
                    placeholder="e.g. Pumping Station No. 1 — Substructure"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Sector</label>
                  <input
                    type="text"
                    value={sector}
                    onChange={(e) => setSector(e.target.value)}
                    placeholder="e.g. Onshore Plant"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Level / Elevation</label>
                  <input
                    type="text"
                    value={level}
                    onChange={(e) => setLevel(e.target.value)}
                    placeholder="e.g. Grade / Level 01"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Discipline</label>
                  <input
                    type="text"
                    value={discipline}
                    onChange={(e) => setDiscipline(e.target.value)}
                    placeholder="e.g. Civil & MEP"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Default Contractor</label>
                  <input
                    type="text"
                    value={contractor}
                    onChange={(e) => setContractor(e.target.value)}
                    placeholder="Responsible contractor"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Viewpoint / Grid Reference</label>
                  <input
                    type="text"
                    value={viewpointHint}
                    onChange={(e) => setViewpointHint(e.target.value)}
                    placeholder="e.g. Grid A–F / North Elevation"
                    className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
                {/* Link Design Drawings */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-900 flex items-center justify-between">
                    <span>Link Design & Drawing Documents</span>
                    <span className="font-mono text-slate-500">{linkedDesignIds.length} selected</span>
                  </div>
                  {designDocs.length === 0 ? (
                    <div className="p-3 border border-slate-200 rounded text-xs text-slate-500">
                      No drawings uploaded into Knowledge Base Folders 02 or 03 yet.
                    </div>
                  ) : (
                    <div className="max-h-48 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100">
                      {designDocs.map((doc) => {
                        const checked = linkedDesignIds.includes(doc.id);
                        return (
                          <label key={doc.id} className="flex items-start gap-2.5 px-3 py-2 text-xs hover:bg-slate-50 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => setLinkedDesignIds((prev) => toggleItem(prev, doc.id))}
                              className="mt-0.5"
                            />
                            <div className="min-w-0">
                              <div className="font-medium text-slate-900 truncate">{doc.title}</div>
                              <div className="text-[11px] font-mono text-slate-500 truncate">
                                {doc.id} · {doc.discipline} · {doc.area}
                              </div>
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  )}
                </div>

                {/* Link Schedule WBS & Activities */}
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-900 flex items-center justify-between">
                    <span>Link Primavera P6 WBS & Schedule Activities</span>
                    <span className="font-mono text-slate-500">
                      {linkedWbsIds.length} WBS · {linkedActivityCodes.length} Activities
                    </span>
                  </div>

                  {wbsNodes.length > 0 && (
                    <select
                      aria-label="Add Schedule WBS Node"
                      value=""
                      onChange={(e) => {
                        if (e.target.value) setLinkedWbsIds((prev) => toggleItem(prev, e.target.value));
                      }}
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                    >
                      <option value="">+ Toggle P6 WBS Branch...</option>
                      {wbsNodes.slice(0, 200).map((w) => (
                        <option key={w.wbsId} value={w.wbsId}>
                          {linkedWbsIds.includes(w.wbsId) ? '✓ ' : ''}
                          {'\u00A0\u00A0'.repeat(Math.min(w.level, 4))}
                          {w.shortName} — {w.name} ({w.totalActivities})
                        </option>
                      ))}
                    </select>
                  )}

                  {linkedWbsIds.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {linkedWbsIds.map((id) => (
                        <button
                          key={id}
                          type="button"
                          onClick={() => setLinkedWbsIds((prev) => prev.filter((x) => x !== id))}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono bg-blue-50 text-blue-800 border border-blue-200 rounded"
                        >
                          WBS: {wbsById.get(id)?.name || id}
                          <X className="w-3 h-3" />
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex gap-2">
                    <div className="relative flex-1">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={activitySearch}
                        onChange={(e) => setActivitySearch(e.target.value)}
                        placeholder={searchingActs ? 'Searching .xer...' : 'Search .xer activities by ID or name...'}
                        className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
                      />
                    </div>
                    <input
                      type="text"
                      value={manualActCodeInput}
                      onChange={(e) => setManualActCodeInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && manualActCodeInput.trim()) {
                          e.preventDefault();
                          const code = manualActCodeInput.trim();
                          if (!linkedActivityCodes.includes(code)) {
                            setLinkedActivityCodes((prev) => [...prev, code]);
                          }
                          setManualActCodeInput('');
                        }
                      }}
                      placeholder="Or type ID + Enter"
                      className="w-36 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md"
                    />
                  </div>

                  {linkedActivityCodes.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {linkedActivityCodes.map((code) => (
                        <button
                          key={code}
                          type="button"
                          onClick={() => setLinkedActivityCodes((prev) => prev.filter((c) => c !== code))}
                          className="inline-flex items-center gap-1 px-2 py-0.5 text-[11px] font-mono bg-slate-100 text-slate-800 rounded hover:bg-red-50 hover:text-red-700"
                        >
                          {code}
                          <X className="w-3 h-3" />
                        </button>
                      ))}
                    </div>
                  )}

                  {activityResults.length > 0 && (
                    <div className="max-h-32 overflow-y-auto border border-slate-200 rounded divide-y divide-slate-100">
                      {activityResults.map((act) => {
                        const checked = linkedActivityCodes.includes(act.code);
                        return (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => {
                              setLinkedActivityCodes((prev) => toggleItem(prev, act.code));
                              if (!linkedWbsIds.includes(act.wbsId)) {
                                setLinkedWbsIds((prev) => [...prev, act.wbsId]);
                              }
                            }}
                            className={`w-full px-2.5 py-1.5 text-left text-[11px] flex items-center justify-between gap-2 hover:bg-slate-50 ${
                              checked ? 'bg-blue-50 text-blue-800 font-medium' : 'text-slate-700'
                            }`}
                          >
                            <span className="truncate">
                              <span className="font-mono">{act.code}</span> — {act.name}
                            </span>
                            {checked && <Check className="w-3.5 h-3.5 shrink-0 text-blue-700" />}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>

              {linkedDesignIds.length > 0 && (
                <div className="text-[11px] text-slate-500">
                  Selected Drawings:{' '}
                  {linkedDesignIds.map((id) => designById.get(id)?.title || id).join(' · ')}
                </div>
              )}

              {manualError && <div className="text-xs text-red-700 font-medium">{manualError}</div>}
            </form>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {tab === 'suggest' ? (
            <>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={replaceExisting}
                  onChange={(e) => setReplaceExisting(e.target.checked)}
                />
                <span>Replace starter template locations with these project zones</span>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={applying || proposing || proposedZones.filter((z) => z.selected).length === 0}
                  onClick={handleApplyProposed}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  {applying
                    ? 'Saving Zones...'
                    : `Apply ${proposedZones.filter((z) => z.selected).length} Project Zones`}
                </button>
              </div>
            </>
          ) : tab === 'excel' ? (
            <>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={excelReplaceExisting}
                  onChange={(e) => setExcelReplaceExisting(e.target.checked)}
                />
                <span>Replace all existing project zones (leave unchecked to merge &amp; add)</span>
              </label>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={applyingExcel || parsingExcel || excelZones.filter((z) => z.selected).length === 0}
                  onClick={() => void handleApplyExcelZones()}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-emerald-700 rounded-md hover:bg-emerald-800 disabled:opacity-50"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                  {applyingExcel
                    ? 'Importing Zones...'
                    : `Import ${excelZones.filter((z) => z.selected).length} Zones from Excel`}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="text-xs text-slate-500">
                Saved zones appear immediately in Site Capture location dropdowns, QR links, and agent workspaces.
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="px-4 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  form="manual-zone-form"
                  disabled={savingManual}
                  className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
                >
                  <MapPin className="w-3.5 h-3.5" />
                  {savingManual
                    ? 'Saving...'
                    : editingLocation
                      ? 'Save Location & Links'
                      : 'Add Zone to Project'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
