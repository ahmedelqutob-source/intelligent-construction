import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  Edit3,
  FileSpreadsheet,
  FileText,
  GitFork,
  LayoutGrid,
  MapPin,
  Plus,
  Search,
  Sparkles,
} from 'lucide-react';
import type { SiteLocation, ZoningGraphDataResponse } from '../types/pmo.ts';
import { trackedFetch as fetch } from '../utils/operationProgress.ts';

interface ProjectZoningDashboardProps {
  locations: SiteLocation[];
  kbDocsSignature: string;
  onOpenZoningModal?: (mode: 'suggest' | 'manual' | 'excel', editingLocation?: SiteLocation | null) => void;
  onSelectDrawingDoc?: (docId: string) => void;
}

interface GraphEdge {
  id: string;
  fromKey: string;
  toKey: string;
  kind: 'drawing-to-zone' | 'zone-to-schedule';
  dashed?: boolean;
  critical?: boolean;
}

interface MeasuredEdgePath {
  id: string;
  d: string;
  fromKey: string;
  toKey: string;
  kind: 'drawing-to-zone' | 'zone-to-schedule';
  dashed?: boolean;
  critical?: boolean;
}

export function ProjectZoningDashboard({
  locations,
  kbDocsSignature,
  onOpenZoningModal,
  onSelectDrawingDoc,
}: ProjectZoningDashboardProps) {
  const [viewMode, setViewMode] = useState<'graph' | 'grid'>('graph');
  const [searchQuery, setSearchQuery] = useState('');
  const [showUnlinked, setShowUnlinked] = useState(true);
  const [graphData, setGraphData] = useState<ZoningGraphDataResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeNodeKey, setActiveNodeKey] = useState<string | null>(null);
  const [edgePaths, setEdgePaths] = useState<MeasuredEdgePath[]>([]);
  const [svgSize, setSvgSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const nodeRefs = useRef<Record<string, HTMLElement | null>>({});

  const locationSignature = useMemo(
    () =>
      locations
        .map(
          (l) =>
            `${l.id}:${l.name}:${(l.linkedDesignDocIds || []).join(',')}:${(l.linkedScheduleWbsIds || []).join(',')}:${(
              l.linkedScheduleActivityCodes || []
            ).join(',')}`
        )
        .join('|'),
    [locations]
  );

  const fetchGraphData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/zoning/graph-data');
      const json = (await res.json()) as ZoningGraphDataResponse & { error?: string };
      if (!res.ok) throw new Error(json.error || 'Failed to load zoning traceability data.');
      setGraphData(json);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load zoning dashboard.');
    } finally {
      setLoading(false);
    }
  }, [locationSignature, kbDocsSignature]);

  useEffect(() => {
    fetchGraphData();
  }, [fetchGraphData]);

  // Build normalized graph nodes & directed edges
  const graphModel = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const rawDrawings = graphData?.drawings || [];
    const rawLocations = graphData?.locations || locations;
    const wbsById = graphData?.wbsById || {};
    const activitiesByCode = graphData?.activitiesByCode || {};
    const unlinkedSampleActs = graphData?.unlinkedSampleActivities || [];

    // Filter locations by search query
    const filteredLocations = rawLocations.filter((loc) => {
      if (!q) return true;
      return (
        loc.name.toLowerCase().includes(q) ||
        (loc.zoneCode || '').toLowerCase().includes(q) ||
        loc.sector.toLowerCase().includes(q) ||
        loc.level.toLowerCase().includes(q) ||
        loc.defaultDiscipline.toLowerCase().includes(q) ||
        (loc.linkedScheduleActivityCodes || []).some((c) => c.toLowerCase().includes(q))
      );
    });

    const edges: GraphEdge[] = [];
    const linkedDrawingSet = new Set<string>();
    const linkedScheduleKeys = new Set<string>();

    // Determine drawing -> zone and zone -> schedule directed edges
    for (const loc of filteredLocations) {
      const locKey = `loc:${loc.id}`;
      const explicitDrawings = new Set(loc.linkedDesignDocIds || []);

      for (const drw of rawDrawings) {
        const isExplicit = explicitDrawings.has(drw.id);
        const areaMatches =
          !isExplicit &&
          drw.area &&
          loc.name &&
          (drw.area.toLowerCase().includes(loc.name.toLowerCase()) ||
            loc.name.toLowerCase().includes(drw.area.toLowerCase()));

        if (isExplicit || areaMatches) {
          const drwKey = `drw:${drw.id}`;
          edges.push({
            id: `${drwKey}->${locKey}`,
            fromKey: drwKey,
            toKey: locKey,
            kind: 'drawing-to-zone',
            dashed: !isExplicit,
          });
          linkedDrawingSet.add(drw.id);
        }
      }

      for (const actCode of loc.linkedScheduleActivityCodes || []) {
        const actKey = `act:${actCode}`;
        const actObj = activitiesByCode[actCode];
        edges.push({
          id: `${locKey}->${actKey}`,
          fromKey: locKey,
          toKey: actKey,
          kind: 'zone-to-schedule',
          critical: Boolean(actObj?.isCritical),
        });
        linkedScheduleKeys.add(actKey);
      }

      for (const wid of loc.linkedScheduleWbsIds || []) {
        const wbsKey = `wbs:${wid}`;
        const wbsObj = wbsById[wid];
        edges.push({
          id: `${locKey}->${wbsKey}`,
          fromKey: locKey,
          toKey: wbsKey,
          kind: 'zone-to-schedule',
          critical: Boolean(wbsObj && wbsObj.criticalCount > 0),
        });
        linkedScheduleKeys.add(wbsKey);
      }
    }

    const visibleDrawings = rawDrawings.filter((drw) => {
      if (q && !drw.title.toLowerCase().includes(q) && !drw.id.toLowerCase().includes(q) && !linkedDrawingSet.has(drw.id)) {
        return false;
      }
      if (!showUnlinked && !linkedDrawingSet.has(drw.id)) return false;
      return true;
    });

    type ScheduleDisplayNode = {
      nodeKey: string;
      kind: 'activity' | 'wbs';
      code: string;
      title: string;
      subtitle: string;
      status: string;
      isCritical: boolean;
      dates: string;
      floatText?: string;
      isLinked: boolean;
    };

    const scheduleNodes: ScheduleDisplayNode[] = [];
    const pushedScheduleKeys = new Set<string>();

    // Linked activities first
    for (const key of linkedScheduleKeys) {
      if (key.startsWith('act:')) {
        const code = key.slice(4);
        const act = activitiesByCode[code];
        scheduleNodes.push({
          nodeKey: key,
          kind: 'activity',
          code,
          title: act?.name || `Schedule Activity ${code}`,
          subtitle: act?.wbsName || 'Linked P6 Activity',
          status: act?.status || 'Linked',
          isCritical: Boolean(act?.isCritical),
          dates: act?.startDate ? `${act.startDate} → ${act.finishDate || '?'}` : 'Dates in .xer',
          floatText: act && act.totalFloatDays !== null ? `${act.totalFloatDays}d float` : undefined,
          isLinked: true,
        });
        pushedScheduleKeys.add(key);
      } else if (key.startsWith('wbs:')) {
        const wid = key.slice(4);
        const w = wbsById[wid];
        scheduleNodes.push({
          nodeKey: key,
          kind: 'wbs',
          code: w?.shortName || wid,
          title: w?.name || `WBS ${wid}`,
          subtitle: w ? `${w.totalActivities.toLocaleString()} Tasks · ${w.criticalCount} Critical` : 'Linked P6 WBS',
          status: w && w.criticalCount > 0 ? 'Critical WBS' : 'Active WBS',
          isCritical: Boolean(w && w.criticalCount > 0),
          dates: w?.startDate ? `${w.startDate} → ${w.finishDate || '?'}` : '',
          isLinked: true,
        });
        pushedScheduleKeys.add(key);
      }
    }

    // Optionally add unlinked sample critical activities / WBS nodes from .xer
    if (showUnlinked) {
      for (const act of unlinkedSampleActs) {
        const key = `act:${act.code}`;
        if (pushedScheduleKeys.has(key)) continue;
        if (q && !act.name.toLowerCase().includes(q) && !act.code.toLowerCase().includes(q)) continue;
        scheduleNodes.push({
          nodeKey: key,
          kind: 'activity',
          code: act.code,
          title: act.name,
          subtitle: `${act.wbsName} · Unlinked`,
          status: act.status,
          isCritical: act.isCritical,
          dates: act.startDate ? `${act.startDate} → ${act.finishDate || '?'}` : '',
          floatText: act.totalFloatDays !== null ? `${act.totalFloatDays}d float` : undefined,
          isLinked: false,
        });
        pushedScheduleKeys.add(key);
      }

      for (const w of Object.values(wbsById)) {
        const key = `wbs:${w.wbsId}`;
        if (pushedScheduleKeys.has(key)) continue;
        if (q && !w.name.toLowerCase().includes(q) && !w.shortName.toLowerCase().includes(q)) continue;
        if (scheduleNodes.length >= 18) break;
        scheduleNodes.push({
          nodeKey: key,
          kind: 'wbs',
          code: w.shortName,
          title: w.name,
          subtitle: `${w.totalActivities.toLocaleString()} Tasks · Unlinked`,
          status: w.criticalCount > 0 ? 'Critical WBS' : 'WBS Branch',
          isCritical: w.criticalCount > 0,
          dates: w.startDate ? `${w.startDate} → ${w.finishDate || '?'}` : '',
          isLinked: false,
        });
        pushedScheduleKeys.add(key);
      }
    }

    return {
      drawings: visibleDrawings,
      locations: filteredLocations,
      scheduleNodes,
      edges,
      linkedDrawingCount: linkedDrawingSet.size,
      totalDrawingsCount: rawDrawings.length,
      linkedScheduleCount: linkedScheduleKeys.size,
      mappedLocationsCount: rawLocations.filter(
        (l) =>
          (l.linkedDesignDocIds?.length || 0) > 0 ||
          (l.linkedScheduleWbsIds?.length || 0) > 0 ||
          (l.linkedScheduleActivityCodes?.length || 0) > 0
      ).length,
    };
  }, [graphData, locations, searchQuery, showUnlinked]);

  // Connected set for interactive focus highlighting
  const connectedSet = useMemo(() => {
    if (!activeNodeKey) return null;
    const nodes = new Set<string>([activeNodeKey]);
    const edgeIds = new Set<string>();
    for (const e of graphModel.edges) {
      if (e.fromKey === activeNodeKey || e.toKey === activeNodeKey) {
        nodes.add(e.fromKey);
        nodes.add(e.toKey);
        edgeIds.add(e.id);
      }
    }
    // Also traverse 2nd hop so clicking a Drawing highlights linked Zone AND its Schedule tasks!
    let changed = true;
    while (changed) {
      changed = false;
      for (const e of graphModel.edges) {
        if (nodes.has(e.fromKey) && !nodes.has(e.toKey) && e.fromKey.startsWith('loc:')) {
          nodes.add(e.toKey);
          edgeIds.add(e.id);
          changed = true;
        }
        if (nodes.has(e.toKey) && !nodes.has(e.fromKey) && e.toKey.startsWith('loc:')) {
          nodes.add(e.fromKey);
          edgeIds.add(e.id);
          changed = true;
        }
      }
    }
    return { nodes, edgeIds };
  }, [activeNodeKey, graphModel.edges]);

  // Measure DOM node positions to render crisp SVG Bezier arrows
  const recomputeEdgeGeometry = useCallback(() => {
    const container = containerRef.current;
    if (!container || viewMode !== 'graph') return;
    const cRect = container.getBoundingClientRect();
    if (cRect.width === 0) return;

    const nextPaths: MeasuredEdgePath[] = [];
    for (const edge of graphModel.edges) {
      const fromEl = nodeRefs.current[edge.fromKey];
      const toEl = nodeRefs.current[edge.toKey];
      if (!fromEl || !toEl) continue;

      const fRect = fromEl.getBoundingClientRect();
      const tRect = toEl.getBoundingClientRect();
      const x1 = fRect.right - cRect.left;
      const y1 = fRect.top + fRect.height / 2 - cRect.top;
      const x2 = tRect.left - cRect.left;
      const y2 = tRect.top + tRect.height / 2 - cRect.top;
      const dx = Math.max(24, Math.abs(x2 - x1) * 0.45);
      const d = `M ${x1.toFixed(1)} ${y1.toFixed(1)} C ${(x1 + dx).toFixed(1)} ${y1.toFixed(1)}, ${(
        x2 - dx
      ).toFixed(1)} ${y2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`;

      nextPaths.push({
        id: edge.id,
        d,
        fromKey: edge.fromKey,
        toKey: edge.toKey,
        kind: edge.kind,
        dashed: edge.dashed,
        critical: edge.critical,
      });
    }

    setSvgSize({ width: cRect.width, height: cRect.height });
    setEdgePaths(nextPaths);
  }, [graphModel.edges, viewMode]);

  useLayoutEffect(() => {
    recomputeEdgeGeometry();
  }, [recomputeEdgeGeometry, graphModel.drawings.length, graphModel.locations.length, graphModel.scheduleNodes.length]);

  useEffect(() => {
    if (viewMode !== 'graph') return;
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => recomputeEdgeGeometry());
    ro.observe(el);
    window.addEventListener('resize', recomputeEdgeGeometry);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', recomputeEdgeGeometry);
    };
  }, [viewMode, recomputeEdgeGeometry]);

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      {/* Header Bar */}
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2 text-xs font-mono text-blue-700">
            <span>Project Zoning Dashboard</span>
            {graphData?.scheduleTitle && (
              <>
                <span aria-hidden="true">·</span>
                <span className="text-slate-500">
                  {graphData.scheduleTitle}
                  {graphData.dataDate ? ` (${graphData.dataDate})` : ''}
                </span>
              </>
            )}
          </div>
          <h2 className="text-base font-semibold text-slate-900">
            Site Location, Engineering Drawing &amp; Schedule Activity Traceability
          </h2>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setViewMode('graph')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'graph' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <GitFork className="w-3.5 h-3.5" />
              Directed Graph
            </button>
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                viewMode === 'grid' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Relationship Grid
            </button>
          </div>

          {onOpenZoningModal && (
            <>
              <button
                type="button"
                onClick={() => onOpenZoningModal('suggest')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Suggest Zoning
              </button>
              <button
                type="button"
                onClick={() => onOpenZoningModal('excel')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md hover:bg-emerald-100 whitespace-nowrap shrink-0"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Import Excel
              </button>
              <button
                type="button"
                onClick={() => onOpenZoningModal('manual')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                <Plus className="w-3.5 h-3.5" />
                Manual Zone
              </button>
            </>
          )}
        </div>
      </div>

      {/* 4-Column Traceability Metrics Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/50">
        <div className="px-6 py-3.5">
          <div className="text-xs text-slate-500">Defined Site Locations</div>
          <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
            {locations.length} Zones
          </div>
          <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
            {graphModel.mappedLocationsCount} with explicit links
          </div>
        </div>
        <div className="px-6 py-3.5">
          <div className="text-xs text-slate-500">Engineering Drawings (02/03)</div>
          <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
            {graphModel.linkedDrawingCount} / {graphModel.totalDrawingsCount} Mapped
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            Linked to physical zones
          </div>
        </div>
        <div className="px-6 py-3.5">
          <div className="text-xs text-slate-500">Linked Schedule Nodes</div>
          <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
            {graphModel.linkedScheduleCount} WBS &amp; Tasks
          </div>
          <div className="text-xs text-slate-500 font-mono tabular-nums mt-0.5">
            {graphData?.totalScheduleActivities
              ? `From ${graphData.totalScheduleActivities.toLocaleString()} .xer activities`
              : 'From active schedule'}
          </div>
        </div>
        <div className="px-6 py-3.5">
          <div className="text-xs text-slate-500">Directed Relationships</div>
          <div className="text-base font-semibold font-mono tabular-nums text-slate-900 mt-0.5">
            {graphModel.edges.length} Active Links
          </div>
          <div className="text-xs text-slate-500 mt-0.5">
            Click any node to isolate lineage
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="px-6 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter zone, drawing, WBS or task..."
              className="pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md w-60"
            />
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={showUnlinked}
              onChange={(e) => setShowUnlinked(e.target.checked)}
            />
            <span>Show unlinked drawings &amp; sample critical tasks</span>
          </label>
        </div>

        {activeNodeKey && (
          <button
            type="button"
            onClick={() => setActiveNodeKey(null)}
            className="text-xs font-medium text-blue-700 hover:underline"
          >
            Clear Focus Selection
          </button>
        )}
      </div>

      {error && (
        <div className="px-6 py-3 bg-red-50 border-b border-red-200 text-xs text-red-700">{error}</div>
      )}

      {loading && !graphData ? (
        <div className="p-6 space-y-3">
          <div className="h-44 bg-slate-100 rounded animate-pulse" />
        </div>
      ) : viewMode === 'graph' ? (
        /* 3-Column Interactive Directed Graph */
        <div ref={containerRef} className="relative p-6 overflow-x-auto bg-slate-50/30">
          {/* Directed SVG Arrows Overlay */}
          {svgSize.width > 0 && (
            <svg
              aria-hidden="true"
              width={svgSize.width}
              height={svgSize.height}
              className="hidden lg:block absolute inset-0 pointer-events-none z-0"
            >
              <defs>
                <marker id="zoning-arrow-blue" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 8 5 L 0 9 z" fill="#1d4ed8" />
                </marker>
                <marker id="zoning-arrow-slate" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 8 5 L 0 9 z" fill="#94a3b8" />
                </marker>
                <marker id="zoning-arrow-red" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                  <path d="M 0 1 L 8 5 L 0 9 z" fill="#dc2626" />
                </marker>
              </defs>
              {edgePaths.map((edge) => {
                const isHighlighted = connectedSet ? connectedSet.edgeIds.has(edge.id) : true;
                const stroke = edge.critical
                  ? '#dc2626'
                  : edge.dashed
                    ? '#94a3b8'
                    : '#1d4ed8';
                const markerEnd = edge.critical
                  ? 'url(#zoning-arrow-red)'
                  : edge.dashed
                    ? 'url(#zoning-arrow-slate)'
                    : 'url(#zoning-arrow-blue)';

                return (
                  <path
                    key={edge.id}
                    d={edge.d}
                    fill="none"
                    stroke={stroke}
                    strokeWidth={connectedSet && isHighlighted ? 2.2 : 1.5}
                    strokeDasharray={edge.dashed ? '4 4' : undefined}
                    opacity={connectedSet ? (isHighlighted ? 0.95 : 0.12) : 0.65}
                    markerEnd={markerEnd}
                  />
                );
              })}
            </svg>
          )}

          <div className="relative z-10 grid grid-cols-1 lg:grid-cols-3 gap-12 items-start min-w-[780px]">
            {/* Column 1: Engineering Drawings */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 text-xs font-semibold text-slate-800">
                <span className="inline-flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-blue-700" />
                  Engineering Drawings (02/03)
                </span>
                <span className="font-mono tabular-nums text-slate-500">{graphModel.drawings.length}</span>
              </div>

              {graphModel.drawings.length === 0 ? (
                <div className="p-4 border border-dashed border-slate-300 rounded-md bg-white text-xs text-slate-500">
                  No matching design drawings found in Folders 02/03.
                </div>
              ) : (
                graphModel.drawings.map((drw) => {
                  const nodeKey = `drw:${drw.id}`;
                  const isFocused = activeNodeKey === nodeKey;
                  const dimmed = connectedSet ? !connectedSet.nodes.has(nodeKey) : false;
                  return (
                    <div
                      key={drw.id}
                      ref={(el) => {
                        nodeRefs.current[nodeKey] = el;
                      }}
                      onClick={() => setActiveNodeKey(isFocused ? null : nodeKey)}
                      className={`p-3 rounded-md border bg-white cursor-pointer transition-opacity ${
                        isFocused
                          ? 'border-blue-700 ring-1 ring-blue-700'
                          : 'border-slate-200 hover:border-slate-400'
                      } ${dimmed ? 'opacity-35' : 'opacity-100'}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-slate-500">
                        <span>{drw.id} · Folder {drw.folderNumber}</span>
                        <span>{drw.revision}</span>
                      </div>
                      <div className="text-xs font-medium text-slate-900 mt-1 line-clamp-2">{drw.title}</div>
                      <div className="text-[11px] text-slate-500 mt-1 flex items-center justify-between gap-2">
                        <span className="truncate">{drw.discipline} · {drw.area}</span>
                        {onSelectDrawingDoc && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onSelectDrawingDoc(drw.id);
                            }}
                            className="text-blue-700 hover:underline shrink-0"
                          >
                            Inspect
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Column 2: Project Site Locations / Zones */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 text-xs font-semibold text-slate-800">
                <span className="inline-flex items-center gap-1.5">
                  <MapPin className="w-3.5 h-3.5 text-blue-700" />
                  Site Locations &amp; Zones
                </span>
                <span className="font-mono tabular-nums text-slate-500">{graphModel.locations.length}</span>
              </div>

              {graphModel.locations.length === 0 ? (
                <div className="p-4 border border-dashed border-slate-300 rounded-md bg-white text-xs text-slate-500">
                  No site locations match the current filter.
                </div>
              ) : (
                graphModel.locations.map((loc) => {
                  const nodeKey = `loc:${loc.id}`;
                  const isFocused = activeNodeKey === nodeKey;
                  const dimmed = connectedSet ? !connectedSet.nodes.has(nodeKey) : false;
                  const drwLinks = graphModel.edges.filter((e) => e.toKey === nodeKey).length;
                  const schLinks = graphModel.edges.filter((e) => e.fromKey === nodeKey).length;
                  const captures = graphData?.evidenceCountByLocation[loc.id] || 0;

                  return (
                    <div
                      key={loc.id}
                      ref={(el) => {
                        nodeRefs.current[nodeKey] = el;
                      }}
                      onClick={() => setActiveNodeKey(isFocused ? null : nodeKey)}
                      className={`p-3 rounded-md border bg-white cursor-pointer transition-opacity ${
                        isFocused
                          ? 'border-blue-700 ring-1 ring-blue-700'
                          : 'border-slate-300 hover:border-blue-600'
                      } ${dimmed ? 'opacity-35' : 'opacity-100'}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <span className="text-blue-700 font-semibold">
                          {loc.zoneCode ? `${loc.zoneCode} · ` : ''}
                          {loc.sector}
                        </span>
                        <span className="text-slate-500">{loc.level}</span>
                      </div>
                      <div className="text-xs font-semibold text-slate-900 mt-1">{loc.name}</div>
                      <div className="text-[11px] text-slate-600 mt-1">
                        {loc.defaultDiscipline} · {loc.defaultContractor}
                      </div>
                      <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] font-mono text-slate-500">
                        <span>
                          {drwLinks} Drawings · {schLinks} Schedule · {captures} Captures
                        </span>
                        {onOpenZoningModal && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              onOpenZoningModal('manual', loc);
                            }}
                            className="inline-flex items-center gap-1 text-blue-700 hover:underline font-sans font-medium"
                          >
                            <Edit3 className="w-3 h-3" />
                            Edit
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            {/* Column 3: Active Schedule WBS & P6 Activities */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between pb-2 border-b border-slate-200 text-xs font-semibold text-slate-800">
                <span className="inline-flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-blue-700" />
                  Schedule WBS &amp; P6 Activities
                </span>
                <span className="font-mono tabular-nums text-slate-500">{graphModel.scheduleNodes.length}</span>
              </div>

              {graphModel.scheduleNodes.length === 0 ? (
                <div className="p-4 border border-dashed border-slate-300 rounded-md bg-white text-xs text-slate-500">
                  Link schedule WBS or P6 activity IDs to zones, or upload an .xer schedule in Folder 08.
                </div>
              ) : (
                graphModel.scheduleNodes.map((node) => {
                  const isFocused = activeNodeKey === node.nodeKey;
                  const dimmed = connectedSet ? !connectedSet.nodes.has(node.nodeKey) : false;
                  return (
                    <div
                      key={node.nodeKey}
                      ref={(el) => {
                        nodeRefs.current[node.nodeKey] = el;
                      }}
                      onClick={() => setActiveNodeKey(isFocused ? null : node.nodeKey)}
                      className={`p-3 rounded-md border bg-white cursor-pointer transition-opacity ${
                        isFocused
                          ? 'border-blue-700 ring-1 ring-blue-700'
                          : node.isCritical
                            ? 'border-red-200 hover:border-red-400'
                            : 'border-slate-200 hover:border-slate-400'
                      } ${dimmed ? 'opacity-35' : 'opacity-100'}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                        <span className={node.isCritical ? 'text-red-700 font-semibold' : 'text-blue-700'}>
                          {node.kind === 'wbs' ? 'WBS ' : ''}
                          {node.code}
                        </span>
                        <span className={node.isCritical ? 'text-red-700 font-medium' : 'text-slate-500'}>
                          {node.status}
                        </span>
                      </div>
                      <div className="text-xs font-medium text-slate-900 mt-1 line-clamp-2">{node.title}</div>
                      <div className="text-[11px] text-slate-500 mt-1 truncate">{node.subtitle}</div>
                      {(node.dates || node.floatText) && (
                        <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-1">
                          {node.dates}
                          {node.floatText ? ` · ${node.floatText}` : ''}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          <div className="mt-4 pt-3 border-t border-slate-200 flex flex-wrap items-center gap-5 text-[11px] text-slate-500">
            <span>Solid Blue Arrow: Explicit link</span>
            <span>Dashed Gray Arrow: Area-matched drawing</span>
            <span className="text-red-700">Crimson Arrow: Critical path / float ≤ 0d schedule link</span>
          </div>
        </div>
      ) : (
        /* Relationship Traceability Matrix Grid */
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-6">Zone &amp; Site Location</th>
                <th className="py-2.5 px-3">Sector / Level</th>
                <th className="py-2.5 px-3">Associated Drawings (02/03)</th>
                <th className="py-2.5 px-3">Linked Schedule WBS &amp; P6 Activities</th>
                <th className="py-2.5 px-3 text-right">Captures</th>
                <th className="py-2.5 px-6 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {graphModel.locations.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-10 px-6 text-center text-slate-500">
                    No zones or site locations match your filter.
                  </td>
                </tr>
              ) : (
                graphModel.locations.map((loc) => {
                  const explicitIds = new Set(loc.linkedDesignDocIds || []);
                  const matchedDrawings = (graphData?.drawings || []).filter(
                    (d) =>
                      explicitIds.has(d.id) ||
                      (d.area &&
                        (d.area.toLowerCase().includes(loc.name.toLowerCase()) ||
                          loc.name.toLowerCase().includes(d.area.toLowerCase())))
                  );
                  const linkedWbs = (loc.linkedScheduleWbsIds || []).map(
                    (wid) => graphData?.wbsById[wid]?.name || wid
                  );
                  const linkedActs = (loc.linkedScheduleActivityCodes || []).map((code) => ({
                    code,
                    detail: graphData?.activitiesByCode[code],
                  }));
                  const captures = graphData?.evidenceCountByLocation[loc.id] || 0;

                  return (
                    <tr key={loc.id} className="hover:bg-slate-50/80 align-top">
                      <td className="py-3 px-6">
                        <div className="font-semibold text-slate-900">
                          {loc.zoneCode ? `${loc.zoneCode} — ` : ''}
                          {loc.name}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {loc.defaultDiscipline} · {loc.defaultContractor}
                        </div>
                        {loc.rationale && (
                          <div className="text-[11px] text-slate-500 mt-1 max-w-xs">{loc.rationale}</div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-slate-600 whitespace-nowrap">
                        <div>{loc.sector}</div>
                        <div className="text-[11px] text-slate-500">{loc.level}</div>
                      </td>
                      <td className="py-3 px-3">
                        {matchedDrawings.length === 0 ? (
                          <span className="text-slate-400">No linked drawings</span>
                        ) : (
                          <ul className="space-y-1">
                            {matchedDrawings.map((d) => (
                              <li key={d.id} className="text-[11px]">
                                <span className="font-mono text-blue-700">{d.id}</span>{' '}
                                <span className="text-slate-800">{d.title}</span>
                                {!explicitIds.has(d.id) && (
                                  <span className="text-slate-400"> (area match)</span>
                                )}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        {linkedWbs.length === 0 && linkedActs.length === 0 ? (
                          <span className="text-slate-400">No linked schedule items</span>
                        ) : (
                          <div className="space-y-1.5">
                            {linkedWbs.length > 0 && (
                              <div className="text-[11px] font-mono text-slate-700">
                                WBS: {linkedWbs.join(' · ')}
                              </div>
                            )}
                            {linkedActs.map(({ code, detail }) => (
                              <div key={code} className="text-[11px]">
                                <span
                                  className={`font-mono font-medium ${
                                    detail?.isCritical ? 'text-red-700' : 'text-blue-700'
                                  }`}
                                >
                                  {code}
                                </span>{' '}
                                <span className="text-slate-800">{detail?.name || 'P6 Task'}</span>
                                {detail && (
                                  <span className="font-mono text-slate-500">
                                    {' '}
                                    · {detail.status}
                                    {detail.totalFloatDays !== null ? ` · ${detail.totalFloatDays}d float` : ''}
                                  </span>
                                )}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-3 text-right font-mono tabular-nums text-slate-900">
                        {captures}
                      </td>
                      <td className="py-3 px-6 text-right whitespace-nowrap">
                        {onOpenZoningModal && (
                          <button
                            type="button"
                            onClick={() => onOpenZoningModal('manual', loc)}
                            className="text-blue-700 hover:underline font-medium"
                          >
                            Edit Links
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
