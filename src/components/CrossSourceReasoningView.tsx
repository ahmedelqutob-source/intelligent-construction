import { useState } from 'react';
import { GitBranch, Play, AlertTriangle, ShieldAlert, CheckCircle2 } from 'lucide-react';
import type { InputCategoryCode, PlatformState } from '../types/pmo.ts';
import { MaterialTakeoffPanel } from './MaterialTakeoffPanel.tsx';

interface CrossSourceReasoningViewProps {
  state: PlatformState;
  onRunReasoning: (payload: {
    title: string;
    sourceSystem: string;
    inputCategory: InputCategoryCode;
    contractor: string;
    area: string;
    discipline: string;
    payload: string;
  }) => Promise<string>;
}

const SCENARIO_PRESETS: {
  label: string;
  title: string;
  sourceSystem: string;
  inputCategory: InputCategoryCode;
  contractor: string;
  area: string;
  discipline: string;
  payload: string;
}[] = [
  {
    label: 'WhatsApp: Concrete Pump Failure',
    title: 'WhatsApp Field Alert: Boom Pump #2 Hydraulic Failure During Core B-03 Pour',
    sourceSystem: 'WhatsApp Site Groups',
    inputCategory: 'I',
    contractor: 'Apex Civil & Structural',
    area: 'Core Tower B-03',
    discipline: 'Structural Concrete',
    payload:
      'Site Foreman (WhatsApp Voice/Text): "Concrete boom pump #2 blew main hydraulic hose mid-pour on Core B-03 wall lift 7. 42 m3 placed, 38 m3 transit mixers queued at East Gate. Backup pump ETA 2.5 hours. Need urgent cold-joint guidance and overtime permit."',
  },
  {
    label: 'BIM + Teams: Transfer Beam Clash',
    title: 'Teams & BIM Notice: Main Riser Smoke Duct Clashes with Transfer Beam TB-09',
    sourceSystem: 'Microsoft Teams Chat',
    inputCategory: 'B',
    contractor: 'Vanguard MEP Systems',
    area: 'Concourse Zone B2',
    discipline: 'MEP Coordination',
    payload:
      'MEP Lead on Teams: "BIM 360 clash detection run #49 shows 1200x600mm smoke extract duct intersects post-tensioned transfer beam TB-09. Duct fabrication starts in 4 days unless structural penetration or routing revision is issued."',
  },
  {
    label: 'Meeting Transcript: Scope Acceleration',
    title: 'Zoom Transcript: Client Requests Early Handover of Terminal Wing B Gate Lounge',
    sourceSystem: 'Meeting Recordings',
    inputCategory: 'I',
    contractor: 'Helios Façade & Steel',
    area: 'Terminal Wing B',
    discipline: 'Façade & Fit-Out',
    payload:
      'Client Sponsor during Review Call: "Airline tenant needs Terminal Wing B Gate Lounge 3 weeks earlier than Milestone M-09. Please evaluate weekend shift acceleration cost, glazing delivery readiness, and formal Variation Order pricing by Friday."',
  },
];

export function CrossSourceReasoningView({ state, onRunReasoning }: CrossSourceReasoningViewProps) {
  const [selectedChainId, setSelectedChainId] = useState<string>(state.reasoningChains[0]?.id ?? '');
  const [title, setTitle] = useState(SCENARIO_PRESETS[0].title);
  const [sourceSystem, setSourceSystem] = useState(SCENARIO_PRESETS[0].sourceSystem);
  const [inputCategory, setInputCategory] = useState<InputCategoryCode>(SCENARIO_PRESETS[0].inputCategory);
  const [contractor, setContractor] = useState(SCENARIO_PRESETS[0].contractor);
  const [area, setArea] = useState(SCENARIO_PRESETS[0].area);
  const [discipline, setDiscipline] = useState(SCENARIO_PRESETS[0].discipline);
  const [payload, setPayload] = useState(SCENARIO_PRESETS[0].payload);
  const [running, setRunning] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const selectedChain = state.reasoningChains.find((c) => c.id === selectedChainId) ?? state.reasoningChains[0];

  const loadPreset = (preset: (typeof SCENARIO_PRESETS)[number]) => {
    setTitle(preset.title);
    setSourceSystem(preset.sourceSystem);
    setInputCategory(preset.inputCategory);
    setContractor(preset.contractor);
    setArea(preset.area);
    setDiscipline(preset.discipline);
    setPayload(preset.payload);
    setErrorMsg(null);
  };

  const runReasoning = async () => {
    setRunning(true);
    setErrorMsg(null);
    try {
      const newChainId = await onRunReasoning({
        title,
        sourceSystem,
        inputCategory,
        contractor,
        area,
        discipline,
        payload,
      });
      setSelectedChainId(newChainId);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Cross-source reasoning run failed.');
    } finally {
      setRunning(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await runReasoning();
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="text-xs font-mono text-blue-700">Level 3 · Autonomous Multi-Agent Synthesis</div>
        <h1 className="text-xl font-semibold text-slate-900 mt-0.5">
          Cross-Source Reasoning Engine & Autonomous Execution Trace
        </h1>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Trigger Workbench & Chain History */}
        <div className="lg:col-span-5 space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Trigger Live Cross-Source Reasoning</h2>
              <span className="text-xs font-mono text-slate-500">Autonomous Action</span>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs text-slate-500">Load Field Scenario Preset:</div>
              <div className="flex flex-wrap gap-1.5">
                {SCENARIO_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => loadPreset(p)}
                    className="px-2.5 py-1 text-xs font-medium bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-md transition-colors whitespace-nowrap shrink-0"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Incoming Event Title</label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Source Channel</label>
                  <select
                    value={sourceSystem}
                    onChange={(e) => setSourceSystem(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    {state.connectors.map((c) => (
                      <option key={c.id} value={c.name}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Input Category</label>
                  <select
                    value={inputCategory}
                    onChange={(e) => setInputCategory(e.target.value as InputCategoryCode)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  >
                    {state.inputCategories.map((c) => (
                      <option key={c.code} value={c.code}>
                        {c.code}. {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Contractor</label>
                  <input
                    type="text"
                    value={contractor}
                    onChange={(e) => setContractor(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Zone / Area</label>
                  <input
                    type="text"
                    value={area}
                    onChange={(e) => setArea(e.target.value)}
                    className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Raw Message, Email, Transcript, or Telemetry Payload
                </label>
                <textarea
                  rows={4}
                  required
                  value={payload}
                  onChange={(e) => setPayload(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>

              {errorMsg && (
                <div className="p-3 rounded-md bg-red-50 border border-red-200 flex items-center justify-between gap-3 text-xs text-red-800">
                  <span>{errorMsg}</span>
                  <button
                    type="button"
                    disabled={running}
                    onClick={runReasoning}
                    className="px-2.5 py-1 text-xs font-medium text-red-800 bg-white border border-red-300 rounded hover:bg-red-100/60 disabled:opacity-50 shrink-0"
                  >
                    Retry
                  </button>
                </div>
              )}

              <button
                type="submit"
                disabled={running}
                className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors"
              >
                <Play className="w-3.5 h-3.5" />
                {running ? 'Running Multi-Agent Cross-Source Reasoning...' : 'Execute Multi-Agent Reasoning & Auto-Update Registers'}
              </button>
            </form>
          </section>

          {/* Reasoning History List */}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-900">Evaluated Reasoning Chains</span>
              <span className="text-xs font-mono tabular-nums text-slate-500">{state.reasoningChains.length} Total</span>
            </div>
            <div className="divide-y divide-slate-200 max-h-[340px] overflow-y-auto">
              {state.reasoningChains.map((chain) => (
                <button
                  key={chain.id}
                  type="button"
                  onClick={() => setSelectedChainId(chain.id)}
                  className={`w-full text-left px-5 py-3 transition-colors ${
                    selectedChain?.id === chain.id ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                    <span>
                      {chain.id} · Cat {chain.inputCategory}
                      {chain.isLiveAI ? ' · Live AI Run' : ''}
                    </span>
                    <span className="tabular-nums">{chain.timestamp}</span>
                  </div>
                  <div className="text-xs font-semibold text-slate-900 mt-0.5 line-clamp-1">{chain.eventTitle}</div>
                  <div className="text-[11px] text-slate-600 mt-0.5 flex flex-wrap items-center gap-1.5">
                    <span>
                      {chain.steps.length} agents · {chain.createdTaskIds.length} tasks · {chain.createdRegisterIds.length} register updates
                    </span>
                    {chain.controlStatus && (
                      <>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span
                          className={`font-semibold ${
                            chain.controlStatus === 'Out of Control'
                              ? 'text-red-700'
                              : chain.controlStatus === 'Watch / Minor Variance'
                                ? 'text-amber-700'
                                : 'text-emerald-700'
                          }`}
                        >
                          {chain.controlStatus}
                        </span>
                      </>
                    )}
                  </div>
                </button>
              ))}
            </div>
          </section>
        </div>

        {/* Selected Reasoning Trace Inspector */}
        <div className="lg:col-span-7">
          {running ? (
            <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
              <div className="h-5 w-2/3 bg-slate-200 rounded animate-pulse" />
              <div className="h-14 w-full bg-slate-100 rounded animate-pulse" />
              <div className="space-y-3 pt-2">
                {[1, 2, 3, 4].map((i) => (
                  <div key={i} className="h-20 w-full bg-slate-100 rounded animate-pulse" />
                ))}
              </div>
            </section>
          ) : selectedChain ? (
              <section className="bg-white border border-slate-200 rounded-lg p-6 space-y-6">
                <div className="pb-4 border-b border-slate-200 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-slate-500">
                    <span>
                      {selectedChain.id} · {selectedChain.incomingSource}
                    </span>
                    <span className="tabular-nums">{selectedChain.timestamp}</span>
                  </div>
                  <h2 className="text-lg font-semibold text-slate-900">{selectedChain.eventTitle}</h2>
                  <div className="text-xs text-slate-500">
                    Contractor: <span className="text-slate-800 font-medium">{selectedChain.contractor}</span>
                    <span aria-hidden="true" className="mx-2">·</span>
                    Area: <span className="text-slate-800 font-medium">{selectedChain.area}</span>
                  </div>
                </div>

                <div className="bg-slate-50 border border-slate-200 rounded-md p-4 space-y-1.5">
                  <div className="text-xs font-semibold text-slate-700">Ingested Signal Payload</div>
                  <p className="text-xs text-slate-700 font-mono leading-relaxed">{selectedChain.rawPayload}</p>
                </div>

                <div className="space-y-1.5">
                  <div className="text-xs font-semibold text-slate-900">PMO Director Executive Synthesis</div>
                  <p className="text-sm text-slate-700 leading-relaxed">{selectedChain.executiveSummary}</p>
                </div>

                {selectedChain.crossCheck && (
                  <div className="p-4 rounded-md border border-slate-200 bg-slate-50/70 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-slate-200">
                      <div className="text-xs font-semibold text-slate-900">
                        Scope &amp; Schedule Baseline Cross-Check
                      </div>
                      <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                        {selectedChain.crossCheck.locationName} · {selectedChain.crossCheck.evaluatedAt}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                      <div className="space-y-1.5">
                        <div className="text-[11px] text-slate-500">Scope Agent vs Drawings &amp; Scope</div>
                        <div className="flex items-center gap-1.5 font-semibold">
                          {selectedChain.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved' ? (
                            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          ) : selectedChain.crossCheck.scopeConformance === 'Partial / Deviation' ? (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                          ) : (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          )}
                          <span
                            className={
                              selectedChain.crossCheck.scopeConformance === 'Out-of-Scope / Unapproved'
                                ? 'text-red-700'
                                : selectedChain.crossCheck.scopeConformance === 'Partial / Deviation'
                                  ? 'text-amber-700'
                                  : selectedChain.crossCheck.scopeConformance === 'In Scope'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                            }
                          >
                            {selectedChain.crossCheck.scopeConformance}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{selectedChain.crossCheck.scopeSummary}</p>
                        {selectedChain.crossCheck.outOfScopeFindings && (
                          <p className="text-red-800 bg-red-50 border border-red-200 rounded px-2 py-1 text-[11px]">
                            <span className="font-semibold">Out-of-Scope Flag: </span>
                            {selectedChain.crossCheck.outOfScopeFindings}
                          </p>
                        )}
                        <div className="text-[11px] font-mono text-slate-500">
                          Drawings:{' '}
                          {selectedChain.crossCheck.matchedDrawingRefs.length > 0
                            ? selectedChain.crossCheck.matchedDrawingRefs.join(', ')
                            : 'None linked'}
                        </div>
                      </div>

                      <div className="space-y-1.5">
                        <div className="text-[11px] text-slate-500">Schedule Agent vs Planned Activities</div>
                        <div className="flex items-center gap-1.5 font-semibold tabular-nums">
                          {selectedChain.crossCheck.scheduleAlignment === 'Behind Schedule' ? (
                            <ShieldAlert className="w-3.5 h-3.5 text-red-600 shrink-0" />
                          ) : selectedChain.crossCheck.scheduleAlignment === 'Ahead of Schedule' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-blue-700 shrink-0" />
                          ) : selectedChain.crossCheck.scheduleAlignment === 'On Schedule' ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                          )}
                          <span
                            className={
                              selectedChain.crossCheck.scheduleAlignment === 'Behind Schedule'
                                ? 'text-red-700'
                                : selectedChain.crossCheck.scheduleAlignment === 'Ahead of Schedule'
                                  ? 'text-blue-700'
                                  : selectedChain.crossCheck.scheduleAlignment === 'On Schedule'
                                    ? 'text-emerald-700'
                                    : 'text-slate-600'
                            }
                          >
                            {selectedChain.crossCheck.scheduleAlignment}
                            {typeof selectedChain.crossCheck.scheduleVarianceDays === 'number' &&
                            selectedChain.crossCheck.scheduleVarianceDays !== 0
                              ? ` (${
                                  selectedChain.crossCheck.scheduleVarianceDays > 0
                                    ? `+${selectedChain.crossCheck.scheduleVarianceDays}`
                                    : selectedChain.crossCheck.scheduleVarianceDays
                                }d)`
                              : ''}
                          </span>
                        </div>
                        <p className="text-slate-700 leading-relaxed">{selectedChain.crossCheck.scheduleSummary}</p>
                        <div className="text-[11px] font-mono text-slate-500">
                          Activities:{' '}
                          {selectedChain.crossCheck.matchedActivityCodes.length > 0
                            ? selectedChain.crossCheck.matchedActivityCodes.join(', ')
                            : 'None linked'}
                        </div>
                      </div>
                    </div>

                    {selectedChain.crossCheck.recommendedAction && (
                      <div className="pt-2 border-t border-slate-200 text-[11px] text-slate-700">
                        <span className="font-semibold text-slate-900">Recommended Action: </span>
                        {selectedChain.crossCheck.recommendedAction}
                      </div>
                    )}
                  </div>
                )}

                {(selectedChain.materialTakeoff || selectedChain.controlStatus) && (
                  <MaterialTakeoffPanel
                    materialTakeoff={selectedChain.materialTakeoff}
                    controlStatus={selectedChain.controlStatus ?? selectedChain.crossCheck?.controlStatus}
                    controlRationale={selectedChain.controlRationale ?? selectedChain.crossCheck?.controlRationale}
                    kbEvidenceRefs={selectedChain.crossCheck?.kbEvidenceRefs}
                  />
                )}

                {/* Multi-Agent Sequential Reasoning Chain */}
                <div className="space-y-3">
                  <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
                    <GitBranch className="w-4 h-4 text-blue-700" />
                    <span>Sequential Cross-Source Agent Chain ({selectedChain.steps.length} Steps)</span>
                  </div>

                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
                    {selectedChain.steps.map((step) => (
                      <div key={step.stepOrder} className="p-4 space-y-2">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            <span className="font-mono font-semibold text-blue-700 tabular-nums">
                              Step {String(step.stepOrder).padStart(2, '0')}
                            </span>
                            <span className="font-semibold text-slate-900">{step.agentName}</span>
                            <span aria-hidden="true" className="text-slate-300">·</span>
                            <span className="text-slate-500">{step.layer}</span>
                          </div>
                          <div className="flex items-center gap-1.5 text-xs font-medium shrink-0">
                            {step.severity === 'Critical' ? (
                              <ShieldAlert className="w-3.5 h-3.5 text-red-600" />
                            ) : step.severity === 'Warning' ? (
                              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
                            ) : (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            )}
                            <span
                              className={
                                step.severity === 'Critical'
                                  ? 'text-red-700'
                                  : step.severity === 'Warning'
                                    ? 'text-amber-700'
                                    : 'text-emerald-700'
                              }
                            >
                              {step.severity}
                            </span>
                          </div>
                        </div>
                        <div className="text-xs text-slate-500">{step.triggerSignal}</div>
                        <p className="text-xs text-slate-800 leading-relaxed">{step.assessment}</p>
                        {step.crossSourceEvidence.length > 0 && (
                          <div className="text-[11px] font-mono text-slate-500 pt-1">
                            Cross-Checked: {step.crossSourceEvidence.join(' · ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>

                {/* Autonomous Actions Dispatched Summary */}
                <div className="pt-4 border-t border-slate-200 grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div>
                    <div className="text-slate-500">Tasks Created</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {selectedChain.createdTaskIds.length > 0 ? selectedChain.createdTaskIds.join(', ') : 'None'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Alerts Dispatched</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {selectedChain.createdNotificationIds.length > 0
                        ? selectedChain.createdNotificationIds.join(', ')
                        : 'None'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Clarifications Sent</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {selectedChain.createdClarificationIds.length > 0
                        ? selectedChain.createdClarificationIds.join(', ')
                        : 'None'}
                    </div>
                  </div>
                  <div>
                    <div className="text-slate-500">Registers Updated</div>
                    <div className="font-mono font-semibold text-slate-900 mt-0.5 tabular-nums">
                      {selectedChain.createdRegisterIds.length > 0
                        ? selectedChain.createdRegisterIds.join(', ')
                        : 'None'}
                    </div>
                  </div>
                </div>
              </section>
          ) : (
            <section className="bg-white border border-slate-200 rounded-lg p-8 text-center space-y-2">
              <div className="text-sm font-semibold text-slate-900">No Reasoning Chains Evaluated Yet</div>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                Use the Trigger Live Cross-Source Reasoning workbench on the left, ingest a project input, or upload
                records into the Knowledge Base to generate multi-agent reasoning traces.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
