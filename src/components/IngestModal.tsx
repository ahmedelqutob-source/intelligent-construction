import { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import type { InputCategoryCode, PlatformState } from '../types/pmo.ts';

interface IngestModalProps {
  open: boolean;
  initialCategory?: InputCategoryCode;
  state: PlatformState;
  onClose: () => void;
  onSubmit: (payload: {
    title: string;
    sourceSystem: string;
    inputCategory: InputCategoryCode;
    contractor: string;
    area: string;
    discipline: string;
    payload: string;
  }) => Promise<void>;
}

export function IngestModal({ open, initialCategory = 'I', state, onClose, onSubmit }: IngestModalProps) {
  const [title, setTitle] = useState('');
  const [sourceSystem, setSourceSystem] = useState('Email Forwarding Gateway');
  const [inputCategory, setInputCategory] = useState<InputCategoryCode>(initialCategory);
  const [contractor, setContractor] = useState('Vanguard MEP Systems');
  const [area, setArea] = useState('Central Utility Plant — Sector B');
  const [discipline, setDiscipline] = useState('Mechanical / MEP');
  const [payload, setPayload] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setInputCategory(initialCategory);
      setErrorMsg(null);
    }
  }, [open, initialCategory]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onSubmit({ title, sourceSystem, inputCategory, contractor, area, discipline, payload });
      setTitle('');
      setPayload('');
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Ingestion failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-xl shadow-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Ingest New Project Input</h2>
            <p className="text-xs text-slate-500">
              Automatically classifies into Knowledge Base, evaluates across AI PMO agents, and updates registers.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close modal"
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-md"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Input Title / Subject</label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="e.g. Substation Transformer MV Switchgear Customs Hold Notice"
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Input Category (A–I)</label>
              <select
                value={inputCategory}
                onChange={(e) => setInputCategory(e.target.value as InputCategoryCode)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                {state.inputCategories.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code}. {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Source System</label>
              <select
                value={sourceSystem}
                onChange={(e) => setSourceSystem(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              >
                {state.connectors.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Contractor</label>
              <input
                type="text"
                value={contractor}
                onChange={(e) => setContractor(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Discipline</label>
              <input
                type="text"
                value={discipline}
                onChange={(e) => setDiscipline(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Site Area</label>
              <input
                type="text"
                value={area}
                onChange={(e) => setArea(e.target.value)}
                className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">
              Payload Content (Email, WhatsApp, Transcript, Inspection Note, or Schedule Update)
            </label>
            <textarea
              rows={4}
              required
              value={payload}
              onChange={(e) => setPayload(e.target.value)}
              placeholder="Paste incoming communication, field observation, or system update..."
              className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
            />
          </div>

          {errorMsg && (
            <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-800">{errorMsg}</div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
            >
              {submitting ? 'Running Multi-Agent Pipeline...' : 'Ingest & Run AI PMO Agents'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
