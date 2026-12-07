import { useMemo, useState } from 'react';
import { History, Search } from 'lucide-react';
import type { TransactionAuditEntry, TransactionCategory } from '../types/pmo.ts';

interface TransactionAuditLedgerProps {
  transactions: TransactionAuditEntry[];
  title?: string;
  subtitle?: string;
}

const CATEGORIES: ('ALL' | TransactionCategory)[] = [
  'ALL',
  'Approval',
  'Rejection',
  'Document Upload',
  'Progress Collection',
  'AI Evaluation',
  'Governance Action',
  'Project Config',
  'Email Dispatch',
  'Meeting Action',
];

export function TransactionAuditLedger({
  transactions,
  title = 'Configuration & Immutable Transaction Audit Ledger',
  subtitle = 'Complete attribution trail of approvals, rejections, uploads, site progress collection, and AI governance actions.',
}: TransactionAuditLedgerProps) {
  const [categoryFilter, setCategoryFilter] = useState<'ALL' | TransactionCategory>('ALL');
  const [searchQuery, setSearchQuery] = useState('');

  const summary = useMemo(() => {
    let approvals = 0;
    let rejections = 0;
    let uploads = 0;
    let progress = 0;
    for (const t of transactions) {
      if (t.category === 'Approval') approvals++;
      else if (t.category === 'Rejection') rejections++;
      else if (t.category === 'Document Upload') uploads++;
      else if (t.category === 'Progress Collection') progress++;
    }
    return { total: transactions.length, approvals, rejections, uploads, progress };
  }, [transactions]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return transactions.filter((t) => {
      if (categoryFilter !== 'ALL' && t.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        t.id.toLowerCase().includes(q) ||
        t.actor.toLowerCase().includes(q) ||
        t.action.toLowerCase().includes(q) ||
        t.targetId.toLowerCase().includes(q) ||
        t.targetTitle.toLowerCase().includes(q) ||
        t.details.toLowerCase().includes(q) ||
        (t.decision ?? '').toLowerCase().includes(q)
      );
    });
  }, [transactions, categoryFilter, searchQuery]);

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-6 py-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="flex items-start gap-2.5">
          <History className="w-4 h-4 text-blue-700 mt-0.5 shrink-0" />
          <div>
            <h2 className="text-base font-semibold text-slate-900">{title}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-4 text-xs font-mono tabular-nums text-slate-600 shrink-0">
          <span>Total: <strong className="text-slate-900">{summary.total}</strong></span>
          <span>Approvals: <strong className="text-emerald-700">{summary.approvals}</strong></span>
          <span>Rejections: <strong className="text-red-700">{summary.rejections}</strong></span>
          <span>Uploads: <strong className="text-blue-700">{summary.uploads}</strong></span>
          <span>Progress: <strong className="text-slate-900">{summary.progress}</strong></span>
        </div>
      </div>

      <div className="px-6 py-3 border-b border-slate-200 bg-slate-50/70 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="relative flex-1 max-w-md">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Filter by actor name, TXN ID, document ID, decision, or action..."
            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-700/20 focus:border-blue-700"
          />
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <label htmlFor="txn-category-select" className="text-xs font-medium text-slate-600">
            Category
          </label>
          <select
            id="txn-category-select"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value as 'ALL' | TransactionCategory)}
            className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
          >
            {CATEGORIES.map((cat) => (
              <option key={cat} value={cat}>
                {cat === 'ALL' ? `All Categories (${transactions.length})` : cat}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="p-8 text-center text-xs text-slate-500">
          No audit transactions match the current filter.
        </div>
      ) : (
        <div className="overflow-x-auto max-h-[520px] overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
              <tr>
                <th className="py-2.5 px-6">TXN ID</th>
                <th className="py-2.5 px-4">Timestamp</th>
                <th className="py-2.5 px-4">Actor</th>
                <th className="py-2.5 px-4">Category</th>
                <th className="py-2.5 px-4">Action &amp; Target</th>
                <th className="py-2.5 px-6">Decision &amp; Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-xs">
              {filtered.map((txn) => (
                <tr key={txn.id} className="hover:bg-slate-50/70 transition-colors">
                  <td className="py-2.5 px-6 font-mono text-blue-700 whitespace-nowrap align-top tabular-nums">
                    {txn.id}
                  </td>
                  <td className="py-2.5 px-4 font-mono text-slate-500 whitespace-nowrap align-top tabular-nums">
                    {txn.timestamp}
                  </td>
                  <td className="py-2.5 px-4 align-top whitespace-nowrap">
                    <div className="font-medium text-slate-900">{txn.actor}</div>
                    <div className="text-[11px] text-slate-500">{txn.actorType}</div>
                  </td>
                  <td className="py-2.5 px-4 align-top whitespace-nowrap">
                    <span
                      className={`font-medium ${
                        txn.category === 'Rejection'
                          ? 'text-red-700'
                          : txn.category === 'Approval'
                            ? 'text-emerald-700'
                            : txn.category === 'Document Upload' || txn.category === 'Progress Collection'
                              ? 'text-blue-700'
                              : 'text-slate-700'
                      }`}
                    >
                      {txn.category}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 align-top max-w-xs">
                    <div className="font-medium text-slate-900">{txn.action}</div>
                    <div className="text-[11px] text-slate-600 mt-0.5 truncate">
                      <span className="font-mono text-slate-500">{txn.targetId}</span>
                      <span aria-hidden="true" className="mx-1 text-slate-300">·</span>
                      <span>{txn.targetTitle}</span>
                    </div>
                  </td>
                  <td className="py-2.5 px-6 align-top max-w-md">
                    {txn.decision && (
                      <span
                        className={`font-semibold mr-2 ${
                          txn.decision.toLowerCase().includes('reject')
                            ? 'text-red-700'
                            : txn.decision.toLowerCase().includes('approv') || txn.decision.toLowerCase().includes('verif')
                              ? 'text-emerald-700'
                              : 'text-slate-900'
                        }`}
                      >
                        [{txn.decision}]
                      </span>
                    )}
                    <span className="text-slate-700 leading-relaxed">{txn.details}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
