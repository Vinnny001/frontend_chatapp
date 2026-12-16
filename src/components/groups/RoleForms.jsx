import { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import Modal from '../common/Modal.jsx';
import { api } from '../../lib/api.js';
import { useGroupFinance } from '../../store/groupFinance.js';
import { toast } from '../../store/ui.js';
import { DocPicker, Field, MemberPick, useAction } from './GroupForms.jsx';

// Money roles changing hands and leaving a group with payments (server: groups/membership.js):
// stepping down, handing over, asking to leave or to remove someone (with a reason and optional
// documents: the ChatApp team decides), adding your side to a dispute, and leaving or removing a
// member from the group info screen.

const gf = () => useGroupFinance.getState();
const reload = (id) => gf().load(id).catch(() => {});

function Docs({ docs, setDocs, label = 'Add a document (optional)' }) {
  return (
    <>
      {docs.map((d) => (
        <p key={d.id} className="hint">
          <CheckCircle2 size={14} /> {d.name}
        </p>
      ))}
      {docs.length < 5 && <DocPicker label={label} purpose="dispute" value={null} onChange={(d) => setDocs((l) => [...l, d])} />}
    </>
  );
}

/** Treasurer or signatory: step down (and optionally leave the group). Goes to the ChatApp team. */
export function StepDownDialog({ finance, onClose }) {
  const role = finance.me.role;
  const [reason, setReason] = useState('');
  const [leaveGroup, setLeaveGroup] = useState(false);
  const [docs, setDocs] = useState([]);
  const { busy, error, run } = useAction(() => {
    toast('Sent to the ChatApp team');
    reload(finance.conversationId);
    onClose();
  });
  return (
    <Modal title={`Step down as ${role}`} onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">
          A {role} can’t just leave: the group would be left without someone who approves its money. Give your reason; it becomes a dispute the ChatApp team decides. Withdrawals pause until then, and afterwards members vote in someone new.
        </p>
        <Field label="Why you’re stepping down" hint={`${reason.trim().length}/1000 · at least 10`}>
          <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Docs docs={docs} setDocs={setDocs} />
        <label className="optin-consent">
          <input type="checkbox" checked={leaveGroup} onChange={(e) => setLeaveGroup(e.target.checked)} />
          <span>Also leave the group once it’s approved</span>
        </label>
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || reason.trim().length < 10} onClick={() => run(() => gf().requestRoleExit(finance.conversationId, { reason, documents: docs.map((d) => d.id), leaveGroup }))}>
          {busy ? 'Sending…' : 'Send to the ChatApp team'}
        </button>
      </div>
    </Modal>
  );
}

/** The admin in charge asks to remove the treasurer or a signatory. */
export function RoleRemovalDialog({ finance, onClose }) {
  const holders = [...(finance.treasurer ? [{ ...finance.treasurer, role: 'treasurer' }] : []), ...finance.signatories.map((s) => ({ ...s, role: 'signatory' }))];
  const [user, setUser] = useState('');
  const [reason, setReason] = useState('');
  const [leaveGroup, setLeaveGroup] = useState(false);
  const [docs, setDocs] = useState([]);
  const { busy, error, run } = useAction(() => {
    toast('Sent to the ChatApp team');
    reload(finance.conversationId);
    onClose();
  });
  return (
    <Modal title="Remove a treasurer or signatory" onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">This becomes a dispute: they can add their side, and the ChatApp team decides. Withdrawals pause until then; afterwards members vote in someone new.</p>
        <MemberPick members={holders.map((h) => ({ ...h, name: `${h.name} (${h.role})` }))} value={user} onChange={setUser} />
        <Field label="Reason" hint={`${reason.trim().length}/1000 · at least 10`}>
          <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Docs docs={docs} setDocs={setDocs} label="Add evidence (optional)" />
        <label className="optin-consent">
          <input type="checkbox" checked={leaveGroup} onChange={(e) => setLeaveGroup(e.target.checked)} />
          <span>Also remove them from the group</span>
        </label>
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || !user || reason.trim().length < 10} onClick={() => run(() => gf().requestRoleRemoval(finance.conversationId, { user, reason, documents: docs.map((d) => d.id), leaveGroup }))}>
          {busy ? 'Sending…' : 'Send to the ChatApp team'}
        </button>
      </div>
    </Modal>
  );
}

/** The admin in charge hands the role to another group admin: every other admin must accept. */
export function HandoverDialog({ finance, onClose }) {
  const admins = finance.members.filter((m) => m.admin && m.id !== finance.me.id);
  const [to, setTo] = useState('');
  const { busy, error, run } = useAction(() => {
    toast('Sent to the other admins');
    reload(finance.conversationId);
    onClose();
  });
  return (
    <Modal title="Hand over to another admin" onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">Every other group admin, the one you choose included, must accept within 72 hours. Until then you stay in charge. Only group admins can take over (make someone an admin first in the group info).</p>
        {admins.length ? <MemberPick members={admins} value={to} onChange={setTo} disabled={(m) => (m.id === finance.treasurer?.id ? 'The treasurer can’t' : '')} /> : <p className="form-error">There’s no other admin yet.</p>}
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || !to} onClick={() => run(() => gf().proposeHandover(finance.conversationId, to))}>
          {busy ? 'Sending…' : 'Propose'}
        </button>
      </div>
    </Modal>
  );
}

/** The admin in charge asks to leave: the longest-serving other admin becomes acting admin at once. */
export function LeadExitDialog({ finance, onClose }) {
  const [reason, setReason] = useState('');
  const [docs, setDocs] = useState([]);
  const { busy, error, run } = useAction(() => {
    toast('Sent to the ChatApp team');
    reload(finance.conversationId);
    onClose();
  });
  return (
    <Modal title="Ask to leave the group" onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">
          The admin in charge can’t simply leave. If you send this, the longest-serving other admin becomes the acting admin straight away and adds their side; the ChatApp team decides, and then you leave the group. The easier way is to hand over to another admin
          (they all accept) and then leave normally.
        </p>
        <Field label="Why you’re leaving" hint={`${reason.trim().length}/1000 · at least 10`}>
          <textarea rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Docs docs={docs} setDocs={setDocs} />
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || reason.trim().length < 10} onClick={() => run(() => gf().requestLeadExit(finance.conversationId, { reason, documents: docs.map((d) => d.id) }))}>
          {busy ? 'Sending…' : 'Send to the ChatApp team'}
        </button>
      </div>
    </Modal>
  );
}

/** Add your side (and documents) to a dispute you're involved in. */
export function RespondDisputeDialog({ dispute, conversationId, onClose }) {
  const [words, setWords] = useState('');
  const [docs, setDocs] = useState([]);
  const { busy, error, run } = useAction(() => {
    toast('Added to the dispute');
    if (conversationId) reload(conversationId);
    onClose(true);
  });
  return (
    <Modal title="Add your side" onClose={() => onClose(false)} className="gm-modal">
      <div className="money-form">
        <p className="hint">{dispute.typeLabel || dispute.label}: the ChatApp team reads every side before deciding.</p>
        <Field label="Your statement" hint={`${words.trim().length}/1000`}>
          <textarea rows={4} maxLength={1000} value={words} onChange={(e) => setWords(e.target.value)} />
        </Field>
        <Docs docs={docs} setDocs={setDocs} />
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || words.trim().length < 5} onClick={() => run(() => gf().respondToDispute(dispute.id, { text: words, documents: docs.map((d) => d.id) }))}>
          {busy ? 'Sending…' : 'Send'}
        </button>
      </div>
    </Modal>
  );
}

/** Leaving a group with payments: the checkbox and an optional note. */
export function LeaveGroupDialog({ conv, me, onClose, onLeft }) {
  const [agree, setAgree] = useState(false);
  const [note, setNote] = useState('');
  const { busy, error, run } = useAction(() => onLeft());
  return (
    <Modal title={`Leave “${conv.name}”?`} onClose={onClose}>
      <div className="money-form">
        <p className="hint">This group handles money. Before you go:</p>
        <ul className="hint gm-list">
          <li>Money you paid in stays with the group (refunds of ended items still go to your wallet).</li>
          <li>You can’t send messages or money to the group after leaving.</li>
          <li>For 72 hours you can still raise a dispute about the group’s money (Wallet → Groups you left).</li>
        </ul>
        <Field label="Why you’re leaving (optional)">
          <input maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
        </Field>
        <label className="optin-consent">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>I understand and want to leave</span>
        </label>
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-danger" disabled={busy || !agree} onClick={() => run(() => api(`/api/conversations/${conv.id}/members/${me}`, { method: 'DELETE', body: { agree: true, note } }))}>
          {busy ? 'Leaving…' : 'Leave group'}
        </button>
      </div>
    </Modal>
  );
}

/** Removing a member of a group with payments: a reason (and optional documents) → a 5-day dispute. */
export function RemoveMemberDialog({ conv, member, onClose }) {
  const [reason, setReason] = useState('');
  const [docs, setDocs] = useState([]);
  const { busy, error, run } = useAction(() => {
    toast(`${member.name} was removed. The ChatApp team reviews it within 5 days.`);
    onClose();
  });
  return (
    <Modal title={`Remove ${member.name}?`} onClose={onClose}>
      <div className="money-form">
        <p className="hint">
          This group handles money, so a removal opens a dispute: the ChatApp team checks it within 5 days (weekends count), and {member.name} can add their side. Until then withdrawals pause and nobody else can leave or be removed. Any bill share they hadn’t
          paid moves to the bill’s shared balance.
        </p>
        <Field label="Reason" hint={`${reason.trim().length}/300 · at least 10`}>
          <textarea rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        <Docs docs={docs} setDocs={setDocs} label="Add evidence (optional)" />
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-danger" disabled={busy || reason.trim().length < 10} onClick={() => run(() => api(`/api/conversations/${conv.id}/members/${member.id}`, { method: 'DELETE', body: { reason, documents: docs.map((d) => d.id) } }))}>
          {busy ? 'Removing…' : 'Remove'}
        </button>
      </div>
    </Modal>
  );
}
