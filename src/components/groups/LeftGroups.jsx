import { useEffect, useState } from 'react';
import { DoorOpen } from 'lucide-react';
import { useGroupFinance } from '../../store/groupFinance.js';
import { DisputeForm } from './GroupForms.jsx';
import { RespondDisputeDialog } from './RoleForms.jsx';

// Wallet → Groups you left: for 72 hours after leaving a group with payments you can still raise a
// dispute about its money; if you were removed, a dispute is already open and you can add your side.

export default function LeftGroups() {
  const [list, setList] = useState([]);
  const [dialog, setDialog] = useState(null);
  const load = () =>
    useGroupFinance
      .getState()
      .loadDepartures()
      .then((r) => setList(r.departures || []))
      .catch(() => {});
  useEffect(() => {
    load();
  }, []);
  if (!list.length) return null;
  return (
    <>
      <h3 className="section-label">Groups you left</h3>
      <div className="settings-group wallet-settings">
        {list.map((d) => (
          <div key={d.id} className="wallet-row left-group">
            <DoorOpen size={18} />
            <span>
              {d.group}
              <small>
                {d.kind === 'removed' ? 'You were removed' : 'You left'} · {new Date(d.at).toLocaleDateString()}
                {d.dispute ? ` · dispute open${d.dispute.dueAt ? ` until ${new Date(d.dispute.dueAt).toLocaleDateString()}` : ''}` : d.canDispute ? ` · you can raise a dispute until ${new Date(d.disputeUntil).toLocaleString()}` : ''}
              </small>
            </span>
            {d.dispute ? (
              <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'respond', dispute: { id: d.dispute.id, label: d.dispute.label } })}>
                Add your side
              </button>
            ) : (
              d.canDispute && (
                <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'dispute', conversationId: d.conversationId })}>
                  Raise a dispute
                </button>
              )
            )}
          </div>
        ))}
      </div>
      {dialog?.kind === 'dispute' && <DisputeForm finance={{ conversationId: dialog.conversationId, items: [] }} onClose={() => (setDialog(null), load())} />}
      {dialog?.kind === 'respond' && <RespondDisputeDialog dispute={dialog.dispute} onClose={() => (setDialog(null), load())} />}
    </>
  );
}
