import { AlertTriangle, CheckCircle2, Layers, Package, ShieldAlert } from 'lucide-react';
import type { MaterialTakeoffAssessment, ProjectControlVerdict } from '../types/pmo.ts';

interface MaterialTakeoffPanelProps {
  materialTakeoff?: MaterialTakeoffAssessment;
  controlStatus?: ProjectControlVerdict;
  controlRationale?: string;
  kbEvidenceRefs?: string[];
  compact?: boolean;
}

export function MaterialTakeoffPanel({
  materialTakeoff,
  controlStatus,
  controlRationale,
  kbEvidenceRefs,
  compact = false,
}: MaterialTakeoffPanelProps) {
  if (!materialTakeoff && !controlStatus) return null;

  const controlColorClass =
    controlStatus === 'Out of Control'
      ? 'text-red-700'
      : controlStatus === 'Watch / Minor Variance'
        ? 'text-amber-700'
        : 'text-emerald-700';

  const controlBoxClass =
    controlStatus === 'Out of Control'
      ? 'border-red-200 bg-red-50/50'
      : controlStatus === 'Watch / Minor Variance'
        ? 'border-amber-200 bg-amber-50/50'
        : 'border-emerald-200 bg-emerald-50/40';

  return (
    <div className="space-y-3">
      {controlStatus && (
        <div className={`rounded-md border px-3.5 py-2.5 text-xs space-y-1.5 ${controlBoxClass}`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold">
              {controlStatus === 'Out of Control' ? (
                <ShieldAlert className="w-4 h-4 text-red-600 shrink-0" />
              ) : controlStatus === 'Watch / Minor Variance' ? (
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              )}
              <span className="text-slate-600 font-normal">Project Control Verdict:</span>
              <span className={controlColorClass}>{controlStatus}</span>
            </div>
            {kbEvidenceRefs && kbEvidenceRefs.length > 0 && (
              <span className="font-mono text-[11px] text-slate-500">
                KB Refs: {kbEvidenceRefs.slice(0, 6).join(', ')}
              </span>
            )}
          </div>
          {controlRationale && <p className="text-slate-700 leading-relaxed">{controlRationale}</p>}
        </div>
      )}

      {materialTakeoff && (
        <div className="rounded-md border border-slate-200 bg-white overflow-hidden">
          <div className="px-3.5 py-2.5 border-b border-slate-200 bg-slate-50/70 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-900">
              <Package className="w-3.5 h-3.5 text-blue-700 shrink-0" />
              <span>Material Recognition &amp; BOQ Quantity Takeoff</span>
            </div>
            <div className="text-[11px] font-mono tabular-nums text-slate-500">
              {materialTakeoff.evaluatedAt}
            </div>
          </div>

          <div className="p-3.5 space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-2.5 border-b border-slate-100">
              <div>
                <div className="text-[11px] text-slate-500">BOQ Comparison (Folder 07)</div>
                <div
                  className={`font-semibold mt-0.5 ${
                    materialTakeoff.boqComparisonStatus === 'Variance / Exceeds BOQ'
                      ? 'text-red-700'
                      : materialTakeoff.boqComparisonStatus === 'Within BOQ Quantities'
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                  }`}
                >
                  {materialTakeoff.boqComparisonStatus}
                </div>
                {materialTakeoff.boqDocRefs.length > 0 && (
                  <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                    Ref: {materialTakeoff.boqDocRefs.join(', ')}
                  </div>
                )}
              </div>

              <div>
                <div className="text-[11px] text-slate-500">Approved Material Compliance (Folder 16 / 05)</div>
                <div
                  className={`font-semibold mt-0.5 ${
                    materialTakeoff.materialComplianceStatus === 'Unapproved / Deviation'
                      ? 'text-red-700'
                      : materialTakeoff.materialComplianceStatus === 'Approved Material'
                        ? 'text-emerald-700'
                        : 'text-amber-700'
                  }`}
                >
                  {materialTakeoff.materialComplianceStatus}
                </div>
                {materialTakeoff.approvedMaterialDocRefs.length > 0 && (
                  <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                    Ref: {materialTakeoff.approvedMaterialDocRefs.join(', ')}
                  </div>
                )}
              </div>
            </div>

            {materialTakeoff.missingDataNotice && (
              <div className="p-2.5 rounded border border-amber-200 bg-amber-50/80 text-amber-900 flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-semibold">Comparison Not Applicable (Missing Baseline Data)</div>
                  <p className="mt-0.5 leading-relaxed">{materialTakeoff.missingDataNotice}</p>
                </div>
              </div>
            )}

            {materialTakeoff.summary && (
              <p className="text-slate-700 leading-relaxed">{materialTakeoff.summary}</p>
            )}

            {materialTakeoff.recognizedMaterials.length > 0 ? (
              <div className="overflow-x-auto border border-slate-200 rounded-md">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-medium text-slate-500">
                      <th className="py-2 px-3">Identified Material</th>
                      {!compact && <th className="py-2 px-3">Category</th>}
                      <th className="py-2 px-3">Est. Qty</th>
                      <th className="py-2 px-3">BOQ Baseline / Variance</th>
                      <th className="py-2 px-3">Spec Compliance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 text-xs">
                    {materialTakeoff.recognizedMaterials.map((item, idx) => (
                      <tr key={`${item.materialName}-${idx}`} className="hover:bg-slate-50/70">
                        <td className="py-2 px-3 align-top">
                          <div className="font-medium text-slate-900">{item.materialName}</div>
                          {compact && <div className="text-[11px] text-slate-500">{item.category}</div>}
                          {item.notes && <div className="text-[11px] text-slate-500 mt-0.5">{item.notes}</div>}
                        </td>
                        {!compact && (
                          <td className="py-2 px-3 align-top text-slate-600 whitespace-nowrap">{item.category}</td>
                        )}
                        <td className="py-2 px-3 align-top font-mono tabular-nums text-slate-900 whitespace-nowrap">
                          {item.estimatedQuantity} {item.unit}
                        </td>
                        <td className="py-2 px-3 align-top text-slate-600">
                          {materialTakeoff.boqAvailable ? (
                            <div className="space-y-0.5">
                              {item.boqItemRef && (
                                <div className="font-mono text-[11px] text-blue-700">
                                  {item.boqItemRef}
                                  {item.boqAuthorizedQty ? ` · Auth: ${item.boqAuthorizedQty}` : ''}
                                </div>
                              )}
                              <div>{item.boqVarianceSummary || 'Checked against BOQ'}</div>
                            </div>
                          ) : (
                            <span className="text-amber-700 font-medium">N/A (Missing Project BOQ)</span>
                          )}
                        </td>
                        <td className="py-2 px-3 align-top">
                          <span
                            className={`font-medium ${
                              item.complianceStatus === 'Unapproved / Deviation'
                                ? 'text-red-700'
                                : item.complianceStatus === 'Approved Material'
                                  ? 'text-emerald-700'
                                  : 'text-amber-700'
                            }`}
                          >
                            {item.complianceStatus === 'Comparison Not Applicable (Missing Approved Material List)'
                              ? 'N/A (Missing Approved List)'
                              : item.complianceStatus}
                          </span>
                          {item.approvedSpecRef && (
                            <div className="font-mono text-[11px] text-slate-500 mt-0.5">{item.approvedSpecRef}</div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="p-3 rounded border border-slate-200 bg-slate-50 text-slate-500 flex items-center gap-2">
                <Layers className="w-4 h-4 text-slate-400 shrink-0" />
                <span>No discrete construction materials quantified for this capture yet.</span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
