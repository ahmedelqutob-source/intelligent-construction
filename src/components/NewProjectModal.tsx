import { useState } from 'react';
import { FolderPlus, Trash2, X, CheckCircle2 } from 'lucide-react';
import type { ProjectSummary } from '../types/pmo.ts';

interface NewProjectModalProps {
  open: boolean;
  projects: ProjectSummary[];
  activeProjectId: string;
  onClose: () => void;
  onCreateProject: (payload: {
    projectName: string;
    projectCode?: string;
    startEmpty: boolean;
    copyEmailContacts: boolean;
  }) => Promise<void>;
  onSwitchProject: (projectId: string) => Promise<void>;
  onDeleteProject: (projectId: string) => Promise<void>;
}

export function NewProjectModal({
  open,
  projects,
  activeProjectId,
  onClose,
  onCreateProject,
  onSwitchProject,
  onDeleteProject,
}: NewProjectModalProps) {
  const [projectName, setProjectName] = useState('');
  const [projectCode, setProjectCode] = useState('');
  const [startEmpty, setStartEmpty] = useState(true);
  const [copyEmailContacts, setCopyEmailContacts] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = projectName.trim();
    if (!trimmed) {
      setErrorMsg('Enter a project name to create the workspace.');
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onCreateProject({
        projectName: trimmed,
        projectCode: projectCode.trim() || undefined,
        startEmpty,
        copyEmailContacts,
      });
      setProjectName('');
      setProjectCode('');
      setStartEmpty(true);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to create project workspace.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSwitch = async (id: string) => {
    setSwitchingId(id);
    setErrorMsg(null);
    try {
      await onSwitchProject(id);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to switch project workspace.');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    setErrorMsg(null);
    try {
      await onDeleteProject(id);
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to delete project workspace.');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-project-modal-title"
        className="w-full max-w-2xl bg-white border border-slate-200 rounded-lg overflow-hidden max-h-[90vh] flex flex-col"
      >
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <FolderPlus className="w-4 h-4 text-blue-700 shrink-0" />
            <div>
              <h2 id="new-project-modal-title" className="text-base font-semibold text-slate-900">
                Create New Project Workspace
              </h2>
              <p className="text-xs text-slate-500">
                Initialize an independent PMO Digital Twin with its own 22-folder Knowledge Base, zoning, and schedule.
              </p>
            </div>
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

        <div className="p-6 overflow-y-auto space-y-6">
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Project Name <span className="text-red-600">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={projectName}
                  onChange={(e) => setProjectName(e.target.value)}
                  placeholder="e.g. Zuluf AM Water Supply Development"
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Project Code
                </label>
                <input
                  type="text"
                  value={projectCode}
                  onChange={(e) => setProjectCode(e.target.value)}
                  placeholder="Auto-generated if blank"
                  className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
                />
              </div>
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-700">Initial Knowledge Base &amp; Workspace Data</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setStartEmpty(true)}
                  className={`p-3.5 text-left rounded-md border transition-colors ${
                    startEmpty
                      ? 'border-blue-700 bg-blue-50/50'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900">
                    Clean Empty Project (Recommended)
                  </div>
                  <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                    22 empty Knowledge Base folders, 18 ready AI PMO agents, and 0 sample records — ready to ingest your
                    own drawings, .xer schedule, standards, budget, and contracts.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setStartEmpty(false)}
                  className={`p-3.5 text-left rounded-md border transition-colors ${
                    !startEmpty
                      ? 'border-blue-700 bg-blue-50/50'
                      : 'border-slate-200 bg-white hover:bg-slate-50'
                  }`}
                >
                  <div className="text-xs font-semibold text-slate-900">
                    Reference Sample Template
                  </div>
                  <p className="text-[11px] text-slate-600 mt-1 leading-relaxed">
                    Pre-populated with sample baselines, demo drawings, site captures, and autonomous alerts for sandbox
                    testing.
                  </p>
                </button>
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={copyEmailContacts}
                onChange={(e) => setCopyEmailContacts(e.target.checked)}
              />
              <span>Keep authorized Email Contacts &amp; Gateway settings in the new project</span>
            </label>

            {errorMsg && (
              <div className="p-3 rounded-md bg-red-50 border border-red-200 text-xs text-red-700">{errorMsg}</div>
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
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50"
              >
                <FolderPlus className="w-3.5 h-3.5" />
                {submitting ? 'Creating Project...' : 'Create Project'}
              </button>
            </div>
          </form>

          {projects.length > 0 && (
            <div className="pt-5 border-t border-slate-200 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-semibold text-slate-900">
                  Saved Project Workspaces ({projects.length})
                </h3>
                <span className="text-[11px] text-slate-500">Each workspace preserves its own files and logs</span>
              </div>
              <div className="divide-y divide-slate-200 border border-slate-200 rounded-md max-h-56 overflow-y-auto">
                {projects.map((p) => {
                  const isActive = p.id === activeProjectId;
                  return (
                    <div key={p.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-xs">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-900 truncate">{p.projectName}</span>
                          {isActive && (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-700 shrink-0">
                              <CheckCircle2 className="w-3 h-3" />
                              Active
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] font-mono tabular-nums text-slate-500 mt-0.5">
                          {p.projectCode} · {p.kbDocCount} KB files · {p.locationCount} zones
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {!isActive && (
                          <button
                            type="button"
                            disabled={switchingId === p.id}
                            onClick={() => handleSwitch(p.id)}
                            className="px-2.5 py-1 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100/70 disabled:opacity-50 whitespace-nowrap"
                          >
                            {switchingId === p.id ? 'Opening...' : 'Switch'}
                          </button>
                        )}
                        {projects.length > 1 && (
                          confirmDeleteId === p.id ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={deletingId === p.id}
                                onClick={() => handleDelete(p.id)}
                                className="px-2 py-1 text-[11px] font-medium text-white bg-red-600 rounded hover:bg-red-700 disabled:opacity-50"
                              >
                                {deletingId === p.id ? 'Deleting...' : 'Confirm'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="px-2 py-1 text-[11px] text-slate-600 hover:text-slate-900"
                              >
                                Cancel
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(p.id)}
                              title={`Delete ${p.projectName}`}
                              aria-label={`Delete ${p.projectName}`}
                              className="p-1 text-slate-400 hover:text-red-700 rounded"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
