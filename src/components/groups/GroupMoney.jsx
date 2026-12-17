import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowRightLeft, BadgeCheck, ChevronRight, Clock, FileSpreadsheet, HandCoins, LockOpen, PauseCircle, ShieldCheck, Users, Vote, Wallet } from 'lucide-react';
import Modal from '../common/Modal.jsx';
import { ITEM_LABEL, STATE_LABEL, useGroupFinance } from '../../store/groupFinance.js';
import { formatKes, useWallet } from '../../store/wallet.js';
import { toast, useUI } from '../../store/ui.js';
import StatementDialog from '../wallet/StatementDialog.jsx';
import { useChat } from '../../store/chat.js';
import { ContributeDialog, DecideDialog, DisputeForm, FinanceRequestForm, ItemForm, MoveDialog, RolesForm, TerminateDialog, VerificationForm, WithdrawalForm } from './GroupForms.jsx';
import { HandoverDialog, LeadExitDialog, RespondDisputeDialog, RoleRemovalDialog, StepDownDialog } from './RoleForms.jsx';

// Group payments in a group chat (spec 6 to 13): the sheet behind the gold KES button, the vote
// popup, the bar at the top of the chat, and the Changa cards in the message list.

const gf = () => useGroupFinance.getState();
const pct = (n) => `${Math.round(n * 100)}%`;
const when = (d) => new Date(d).toLocaleString('en-KE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Progress({ value, max }) {
  const p = max ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="gm-progress" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${p}%` }} />
    </div>
  );
}

function itemLine(i) {
  if (i.type === 'harambee') return `${formatKes(i.raised)} of ${formatKes(i.target)} · ${i.contributors} contributor${i.contributors === 1 ? '' : 's'}`;
  if (i.type === 'chama') return i.status === 'pending' ? `Waiting for members to accept (${i.members.filter((m) => m.accepted).length}/${i.members.length})` : `Round ${i.round} of ${i.rounds} · ${formatKes(i.amount)} each · ${i.recipient?.name} receives`;
  return `${i.participants.filter((p) => p.paid).length} of ${i.participants.length} paid · ${formatKes(i.share)} each`;
}

/** What the person can do with an item right now (spec 7.1 action buttons). */
function itemAction(i) {
  if (i.status === 'pending' && i.iAmMember && !i.iAccepted) return { label: 'Accept', run: 'accept' };
  if (i.status !== 'active') return null;
  if (i.type === 'harambee') return { label: 'Contribute', run: 'pay' };
  if (i.type === 'chama' && i.iAmMember && !i.iPaidThisRound) return { label: 'Pay', run: 'pay' };
  if (i.type === 'bill' && i.iOwe) return { label: 'Pay your share', run: 'pay' };
  // Unpaid shares of people who left: anyone in the group can pay towards them.
  if (i.type === 'bill' && i.openBalance > 0) return { label: 'Pay towards the shared balance', run: 'payShared' };
  return null;
}

/** Can this harambee or bill have its money moved into the group wallet now? */
const canMoveItem = (finance, i) =>
  finance.me.canMove &&
  ['harambee', 'bill'].includes(i.type) &&
  i.balance > 0 &&
  !(i.type === 'harambee' && i.mode === 'all_or_nothing' && i.status === 'active') &&
  !(i.refund && i.refund.status !== 'done') &&
  !finance.withdrawals.some((w) => w.item === i.id && ['requested', 'waiting', 'executing'].includes(w.status));

function ItemCard({ finance, item: i, onAction, open, onToggle }) {
  const action = itemAction(i);
  const canEnd = finance.me.isOfficiating && ['pending', 'active'].includes(i.status);
  const canMove = canMoveItem(finance, i);
  return (
    <div className={`gm-item ${i.status}`}>
      <button type="button" className="gm-item-head" onClick={onToggle}>
        <span className="gm-tag">{ITEM_LABEL[i.type]}</span>
        <strong>{i.title}</strong>
        <small>{i.status === 'terminated' ? `Terminated · ${i.termination?.reason}` : i.status === 'completed' ? 'Completed' : itemLine(i)}</small>
        {i.type === 'harambee' && i.status === 'active' && <Progress value={i.raised} max={i.target} />}
        {i.type === 'bill' && i.status === 'active' && <Progress value={i.participants.filter((p) => p.paid).length} max={i.participants.length} />}
        <span className="gm-item-bal">Holds now: {formatKes(i.balance)}</span>
      </button>
      {i.payTo && (
        <p className="gm-payto">
          <ArrowRightLeft size={13} /> Goes to {i.payTo}
        </p>
      )}
      {i.transfer?.status === 'done' && i.transfer.amount > 0 && <p className="hint">Moved {formatKes(i.transfer.amount)} on {when(i.transfer.at)}.</p>}
      {i.transfer?.status === 'waiting' && <p className="hint">Moves automatically as soon as nothing blocks it (an open vote, dispute or payout).</p>}
      {i.transfer?.status === 'failed' && <p className="form-error">Couldn’t move automatically: {i.transfer.note}</p>}
      {i.myContributions.length > 0 && (
        <p className="gm-mine">
          You paid {formatKes(i.myPaid)}
          {i.myContributions.some((c) => c.visibility === 'anonymous') ? ' · anonymously (nobody in the group sees your name)' : i.myContributions.some((c) => c.visibility === 'admin_only') ? ' · privately (only the officiating admin sees your name)' : ''}
          {i.myContributions.some((c) => c.status === 'refunded') ? ' · refunded' : ''}
        </p>
      )}
      {open && (
        <div className="gm-item-body">
          {i.purpose && <p>{i.purpose}</p>}
          {i.type === 'harambee' && (
            <p className="hint">
              For {i.beneficiary?.name} · by {when(i.deadline)} · {i.mode === 'all_or_nothing' ? 'all or nothing' : 'keep what’s raised'}
            </p>
          )}
          {i.termination?.explanation && <p className="hint">“{i.termination.explanation}”</p>}
          {i.refund && <p className="hint">Refund: {{ notice: `starts ${when(i.refund.after)}`, held: 'stopped by a dispute', processing: 'in progress', done: 'done' }[i.refund.status]}</p>}
          {i.type === 'harambee' && i.contributorList?.length > 0 && (
            <ul className="gm-people">
              {i.contributorList.map((c, n) => (
                <li key={n}>
                  <span>{c.self ? `You${c.visibility !== 'public' ? ` (${c.visibility === 'anonymous' ? 'anonymous' : 'only admin knows'})` : ''}` : c.name}</span>
                  <span>{c.amount != null ? formatKes(c.amount) : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {i.type === 'chama' && (
            <ul className="gm-people">
              {i.members.map((m) => (
                <li key={m.id}>
                  <span>
                    {m.receivesRound}. {m.name}
                    {i.status === 'pending' ? (m.accepted ? ' · accepted' : ' · not yet') : ''}
                  </span>
                  <span>{i.status === 'active' ? (m.paid ? 'Paid' : 'Not yet') : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {i.type === 'bill' && (
            <ul className="gm-people">
              {i.participants.map((p) => (
                <li key={p.id}>
                  <span>{p.name}</span>
                  <span>{p.paid ? 'Paid' : 'Not yet'}</span>
                </li>
              ))}
            </ul>
          )}
          {i.rounding > 0 && <p className="hint">Shares were rounded up: {formatKes(i.rounding)} extra in total.</p>}
          {i.openBalance > 0 && <p className="hint">Shared balance: {formatKes(i.openBalance)}, unpaid shares of people who left. Anyone in the group can pay towards it.</p>}
        </div>
      )}
      {(action || canEnd || canMove) && (
        <div className="gm-item-actions">
          {canMove && (
            <button className="btn btn-ghost" onClick={() => onAction('move', i)}>
              Move to group wallet
            </button>
          )}
          {canEnd && (
            <button className="btn btn-ghost" onClick={() => onAction('terminate', i)}>
              Terminate
            </button>
          )}
          {action && (
            <button className="btn btn-primary" onClick={() => onAction(action.run, i)}>
              {action.label}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function VoteRow({ vote: v, onVote }) {
  return (
    <div className="gm-vote">
      <div>
        <strong>{v.title}</strong>
        <small>
          {v.allow} of {v.eligibleCount} allowed · needs more than {pct(v.threshold)} · {v.status === 'open' ? `closes ${when(v.closesAt)}` : v.status}
        </small>
      </div>
      {v.canVote && (
        <div className="gm-vote-btns">
          <button className={`chip ${v.myResponse === 'allow' ? 'active' : ''}`} onClick={() => onVote(v, 'allow')}>
            Allow
          </button>
          <button className={`chip ${v.myResponse === 'disallow' ? 'active' : ''}`} onClick={() => onVote(v, 'disallow')}>
            Disallow
          </button>
          {v.myResponse && (
            <button className="chip" onClick={() => onVote(v, 'cancel')}>
              Take back
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const vote = async (v, response, conversationId) => {
  if (response !== 'cancel') gf().dismissVote(v.id); // (the popup closes at once)
  try {
    await gf().respondVote(v.id, response);
    if (conversationId) gf().load(conversationId).catch(() => {});
    toast(response === 'cancel' ? 'Vote taken back' : response === 'allow' ? 'You allowed it' : 'You disallowed it');
  } catch (e) {
    useGroupFinance.setState((s) => ({ dismissedVotes: { ...s.dismissedVotes, [v.id]: false } }));
    toast(e.message, 'error');
  }
};

/** The group wallet: anyone in the group sends to it once payments are on; it leaves only by approved withdrawals. */
function WalletCard({ f, onSend }) {
  const [open, setOpen] = useState(false);
  const w = f.wallet;
  const senders = w.contributorList || [];
  return (
    <div className="gm-wallet">
      <div className="gm-wallet-head">
        <Wallet size={20} />
        <span>
          <small>Group wallet</small>
          <strong>{formatKes(w.balance)}</strong>
        </span>
        <button className="btn btn-primary" onClick={onSend}>
          Send money
        </button>
      </div>
      <p className="hint">
        Anyone in the group can send to it. Money leaves it only when the treasurer asks and the {f.leadTitle} admin and signatories approve.
        {w.myPaid > 0 ? ` You’ve sent ${formatKes(w.myPaid)}.` : ''}
      </p>
      {senders.length > 0 && (
        <button className="link-btn" onClick={() => setOpen((x) => !x)}>
          {open ? 'Hide' : 'Show'} who sent money ({senders.length}
          {senders.length >= 30 ? '+' : ''})
        </button>
      )}
      {open && (
        <ul className="gm-people">
          {senders.map((c, n) => (
            <li key={n}>
              <span>{c.self ? `You${c.visibility !== 'public' ? ` (${c.visibility === 'anonymous' ? 'anonymous' : 'only admin knows'})` : ''}` : c.name}</span>
              <span>{c.amount != null ? formatKes(c.amount) : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** ⋮ → Votes and decisions: every open vote, what waits for me, open requests and recent results. */
function DecisionsView({ f, conversationId, onClose, onDialog, act, dialogs }) {
  const me = f.me;
  const open = f.votes.filter((v) => v.status === 'open');
  const closed = f.votes.filter((v) => v.status !== 'open');
  const mine = f.withdrawals.filter((w) => w.canDecide);
  const pending = f.withdrawals.filter((w) => w.status === 'requested' && !w.canDecide);
  const disputes = f.disputes.filter((d) => ['open', 'needs_info', 'member_vote'].includes(d.status));
  const nothing = !open.length && !closed.length && !mine.length && !pending.length && !f.handover && !disputes.length;
  const RESULT = { passed: 'Passed', failed: 'Didn’t pass', expired: 'Closed', cancelled: 'Cancelled' };
  return (
    <Modal title="Votes and decisions" onClose={onClose} className="gm-sheet">
      <div className="gm">
        {nothing && <p className="panel-empty">Nothing to decide in this group right now. Votes on payments, money roles and disputes show here.</p>}
        {f.handover && (
          <section>
            <h4>Handing over the admin role</h4>
            <div className="gm-limit gm-handover">
              <p>
                {f.handover.by.name} proposed {f.handover.to.name}. Every other admin must accept: {f.handover.needed.map((n) => `${n.name} ${n.accepted ? '✓' : '…'}`).join(', ')}.
              </p>
              {f.handover.canAccept && (
                <div className="gm-vote-btns">
                  <button className="btn btn-ghost" onClick={() => act(() => gf().respondHandover(conversationId, false), 'Declined')}>
                    Decline
                  </button>
                  <button className="btn btn-primary" onClick={() => act(() => gf().respondHandover(conversationId, true), 'Accepted')}>
                    Accept
                  </button>
                </div>
              )}
            </div>
          </section>
        )}
        {open.length > 0 && (
          <section>
            <h4>Open votes ({open.length})</h4>
            {open.map((v) => (
              <VoteRow key={v.id} vote={v} onVote={(x, resp) => vote(x, resp, conversationId)} />
            ))}
            {open.some((v) => !v.canVote) && <p className="hint">You can’t vote on a question about yourself, or on one you raised.</p>}
          </section>
        )}
        {mine.length > 0 && (
          <section>
            <h4>Waiting for you</h4>
            {mine.map((w) => (
              <div key={w.id} className="gm-approval">
                <div>
                  <strong>
                    {w.move ? 'Move ' : ''}
                    {formatKes(w.amount)} → {w.destination.name}
                  </strong>
                  <small>
                    “{w.reason}” · by {w.requestedBy.name}
                  </small>
                </div>
                <div className="gm-vote-btns">
                  <button className="btn btn-ghost" onClick={() => onDialog({ kind: 'decide', withdrawal: w, decision: 'reject' })}>
                    Reject
                  </button>
                  <button className="btn btn-primary" onClick={() => onDialog({ kind: 'decide', withdrawal: w, decision: 'approve' })}>
                    {w.move ? 'Agree' : 'Approve'}
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}
        {pending.length > 0 && (
          <section>
            <h4>Waiting for others</h4>
            {pending.map((w) => (
              <div key={w.id} className="gm-wd requested">
                <div>
                  <strong>
                    {w.move ? 'Move ' : ''}
                    {formatKes(w.amount)} → {w.destination.name}
                  </strong>
                  <small>
                    “{w.reason}” · {w.approvers.map((a) => `${a.name} ${a.decision === 'approve' ? '✓' : a.decision === 'reject' ? '✗' : '…'}`).join(', ')}
                  </small>
                </div>
              </div>
            ))}
          </section>
        )}
        {disputes.length > 0 && (
          <section>
            <h4>Open disputes ({disputes.length})</h4>
            {disputes.map((d) => (
              <div key={d.id} className="gm-wd">
                <div>
                  <strong>{d.typeLabel}</strong>
                  <small>
                    {d.about ? `About ${d.about.name} · ` : ''}
                    {d.raisedBy ? `raised by ${d.mine ? 'you' : d.raisedBy.name}` : ''} · the ChatApp team decides
                  </small>
                  {d.canRespond && (
                    <button className="link-btn" onClick={() => onDialog({ kind: 'respond', dispute: d })}>
                      Add your side
                    </button>
                  )}
                </div>
              </div>
            ))}
          </section>
        )}
        {closed.length > 0 && (
          <section>
            <h4>Recent results</h4>
            {closed.map((v) => (
              <div key={v.id} className="gm-vote">
                <div>
                  <strong>{v.title}</strong>
                  <small>
                    {RESULT[v.status] || v.status} · {v.result ? `${v.result.allow} allowed, ${v.result.disallow} disallowed of ${v.result.eligible}` : `${v.allow} of ${v.eligibleCount} allowed`}
                    {v.myResponse ? ` · you ${v.myResponse === 'allow' ? 'allowed' : 'disallowed'}` : ''}
                  </small>
                </div>
              </div>
            ))}
          </section>
        )}
        {me && f.state !== 'off' && (
          <button className="link-btn" onClick={() => gf().openSheet(conversationId)}>
            Open group payments
          </button>
        )}
      </div>
      {dialogs}
    </Modal>
  );
}

/** The group payments sheet (gold KES button in a group chat). */
export function GroupMoneySheet({ conversationId, onClose }) {
  const finance = useGroupFinance((s) => s.byConv[conversationId]);
  const verification = useGroupFinance((s) => s.verification);
  const view = useGroupFinance((s) => s.sheet?.view); // 'decisions': votes, approvals and handovers only
  const [dialog, setDialog] = useState(null); // { kind, item?, withdrawal?, decision? }
  const [openItem, setOpenItem] = useState(null);
  const [error, setError] = useState('');
  const [showDone, setShowDone] = useState(false);

  useEffect(() => {
    gf().load(conversationId).catch((e) => setError(e.message));
    gf().loadVerification().catch(() => {});
    if (!useWallet.getState().wallet) useWallet.getState().load().catch(() => {});
  }, [conversationId]);

  if (!finance) {
    return (
      <Modal title="Group payments" onClose={onClose} className="gm-sheet">
        {error ? <p className="form-error">{error}</p> : <p className="panel-empty">Loading…</p>}
      </Modal>
    );
  }
  const f = finance;
  const me = f.me;
  const close = () => {
    setDialog(null);
    gf().load(conversationId).catch(() => {});
  };
  /** A one-tap action (step down, accept a handover...): run it, say so, reload. */
  const act = async (fn, done) => {
    try {
      await fn();
      if (done) toast(done);
    } catch (e) {
      toast(e.message, 'error');
    }
    gf().load(conversationId).catch(() => {});
  };
  const onItemAction = async (run, item) => {
    if (run === 'accept') {
      try {
        await gf().acceptChama(item.id);
        toast(`You accepted ${item.title}`);
      } catch (e) {
        toast(e.message, 'error');
      }
      return;
    }
    if (run === 'move') return setDialog({ kind: 'move', item });
    setDialog({ kind: run === 'pay' || run === 'payShared' ? 'contribute' : 'terminate', item: run === 'payShared' ? { ...item, sharedMode: true } : item });
  };
  const live = f.items.filter((i) => ['pending', 'active'].includes(i.status));
  const past = f.items.filter((i) => !['pending', 'active'].includes(i.status));
  const myApprovals = f.withdrawals.filter((w) => w.canDecide);
  const vStatus = verification?.status || 'none';
  const verifyLabel = { none: 'Verify my ID', submitted: 'ID verification: under review', approved: 'ID verified · edit my details', rejected: 'ID not approved · fix and resend', needs_info: 'ID: more information needed' }[vStatus];

  const dialogs = (
    <>
      {dialog?.kind === 'verify' && <VerificationForm onClose={close} />}
      {dialog?.kind === 'request' && <FinanceRequestForm finance={f} onClose={close} />}
      {dialog?.kind === 'roles' && <RolesForm finance={f} onClose={close} />}
      {dialog?.kind === 'item' && <ItemForm finance={f} type={dialog.type} onClose={close} />}
      {dialog?.kind === 'contribute' && <ContributeDialog finance={f} item={dialog.item} onClose={close} />}
      {dialog?.kind === 'terminate' && <TerminateDialog finance={f} item={dialog.item} onClose={close} />}
      {dialog?.kind === 'withdraw' && <WithdrawalForm finance={f} onClose={close} />}
      {dialog?.kind === 'decide' && <DecideDialog withdrawal={dialog.withdrawal} decision={dialog.decision} onClose={close} />}
      {dialog?.kind === 'dispute' && <DisputeForm finance={f} onClose={close} />}
      {dialog?.kind === 'stepDown' && <StepDownDialog finance={f} onClose={close} />}
      {dialog?.kind === 'removeRole' && <RoleRemovalDialog finance={f} onClose={close} />}
      {dialog?.kind === 'handover' && <HandoverDialog finance={f} onClose={close} />}
      {dialog?.kind === 'leadExit' && <LeadExitDialog finance={f} onClose={close} />}
      {dialog?.kind === 'respond' && <RespondDisputeDialog dispute={dialog.dispute} conversationId={conversationId} onClose={close} />}
      {dialog?.kind === 'statement' && <StatementDialog group={{ id: conversationId, name: useChat.getState().conversations[conversationId]?.name }} onClose={close} />}
      {dialog?.kind === 'move' && <MoveDialog finance={f} item={dialog.item} onClose={close} />}
    </>
  );

  if (view === 'decisions') return <DecisionsView f={f} conversationId={conversationId} onClose={onClose} onDialog={setDialog} act={act} dialogs={dialogs} />;

  return (
    <Modal title="Group payments" onClose={onClose} className="gm-sheet">
      <div className="gm">
        <div className={`gm-state ${f.state}`}>
          <span>{STATE_LABEL[f.state]}</span>
          {f.state !== 'off' && <strong>{formatKes(f.pot)}</strong>}
        </div>
        {f.paused && f.state !== 'off' && (
          <p className="gm-alert">
            <PauseCircle size={16} /> Payments paused: a group needs at least 3 members. Withdrawals and new items stop; contributions to existing items continue.
          </p>
        )}
        {f.frozen && (
          <p className="gm-alert">
            <AlertTriangle size={16} /> Withdrawals are paused while {f.openDisputes ? 'a dispute is under review' : 'a vote is open'}. Contributions still work.
          </p>
        )}
        {f.review && (
          <p className="gm-alert">
            <AlertTriangle size={16} /> The ChatApp team didn’t approve the last request: {f.review.note}
          </p>
        )}

        <div className="gm-roles">
          <span>
            <BadgeCheck size={15} /> {f.leadTitle === 'acting' ? 'Acting admin' : 'Officiating admin'}: <strong>{f.officiatingAdmin?.name || 'none'}</strong>
          </span>
          {f.treasurer && (
            <span>
              Treasurer: <strong>{f.treasurer.name}</strong>
            </span>
          )}
          {f.signatories.length > 0 && (
            <span>
              Signatories: <strong>{[f.officiatingAdmin?.name, ...f.signatories.map((s) => s.name)].join(', ')}</strong>
            </span>
          )}
          {f.proposal && (
            <span className="hint">
              Proposed: {[f.proposal.treasurer && `${f.proposal.treasurer.name} (treasurer)`, f.proposal.signatories.length && `${f.proposal.signatories.map((s) => s.name).join(', ')} (signatory)`].filter(Boolean).join(', ')} · voting
            </span>
          )}
        </div>

        {f.handover && (
          <div className="gm-limit gm-handover">
            <p>
              <Users size={16} /> {f.handover.by.name} proposed {f.handover.to.name} to take over as the admin in charge. Every other admin must accept:{' '}
              {f.handover.needed.map((n) => `${n.name} ${n.accepted ? '✓' : '…'}`).join(', ')}.
            </p>
            {f.handover.canAccept && (
              <div className="gm-vote-btns">
                <button className="btn btn-ghost" onClick={() => act(() => gf().respondHandover(conversationId, false), 'Declined')}>
                  Decline
                </button>
                <button className="btn btn-primary" onClick={() => act(() => gf().respondHandover(conversationId, true), 'Accepted')}>
                  Accept
                </button>
              </div>
            )}
            {f.handover.by.id === me.id && (
              <button className="btn btn-ghost" onClick={() => act(() => gf().respondHandover(conversationId, false), 'Handover cancelled')}>
                Cancel the handover
              </button>
            )}
          </div>
        )}
        {f.state !== 'off' && (me.isOfficiating || me.role) && (
          <div className="gm-myrole">
            {me.exitPending && <p className="hint">Your request is with the ChatApp team. You’ll see their decision here.</p>}
            {me.isOfficiating && f.leadTitle === 'officiating' && (
              <button className="link-btn" onClick={() => window.confirm('Step down to acting admin? You stay in charge until another admin takes over (they must all accept).') && act(() => gf().stepDownToActing(conversationId), 'You’re now the acting admin')}>
                Step down to acting admin
              </button>
            )}
            {me.isOfficiating && f.leadTitle === 'acting' && !f.handover && (
              <button className="link-btn" onClick={() => setDialog({ kind: 'handover' })}>
                Hand over to another admin
              </button>
            )}
            {me.isOfficiating && (f.treasurer || f.signatories.length > 0) && (
              <button className="link-btn" onClick={() => setDialog({ kind: 'removeRole' })}>
                Remove a treasurer or signatory
              </button>
            )}
            {me.isOfficiating && (
              <button className="link-btn danger" onClick={() => setDialog({ kind: 'leadExit' })}>
                Ask to leave the group
              </button>
            )}
            {(me.role === 'treasurer' || me.role === 'signatory') && !me.exitPending && (
              <button className="link-btn danger" onClick={() => setDialog({ kind: 'stepDown' })}>
                Step down as {me.role}
              </button>
            )}
          </div>
        )}

        {f.limit?.limited && (
          <div className="gm-limit">
            <p>
              <ShieldCheck size={16} /> {f.limit.text} {f.limit.room > 0 ? `It can take ${formatKes(f.limit.room)} more.` : 'It’s full for now.'}
            </p>
            <div className="gm-limit-bar" aria-hidden="true">
              <span style={{ width: `${Math.min(100, Math.round(((f.limit.cap - f.limit.room) / Math.max(1, f.limit.cap)) * 100))}%` }} />
            </div>
            <ul>
              {f.limit.missing.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
            {me.isOfficiating && !me.verified && (
              <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'verify' })}>
                <ShieldCheck size={15} /> Verify my ID
              </button>
            )}
          </div>
        )}

        {f.wallet && <WalletCard f={f} onSend={() => setDialog({ kind: 'contribute', item: f.wallet })} />}

        {/* Setting up: only the admin in charge acts; everyone else sees where it stands. */}
        {f.state === 'off' && (
          <div className="gm-steps">
            <p className="hint">
              <LockOpen size={14} /> Without payments this group works as a normal chat. To handle money, the officiating admin asks, members vote, and the ChatApp team approves. Until the officiating admin, treasurer and signatories are all ID-verified, the group can hold up to {formatKes(f.unverifiedCap)}.
            </p>
            {me.isOfficiating ? (
              <>
                <button className="gm-step" disabled={f.memberCount < 3} onClick={() => setDialog({ kind: 'request' })}>
                  <Vote size={18} />
                  <span>
                    <strong>Enable group payments</strong>
                    <small>{f.memberCount < 3 ? 'A group needs at least 3 members' : 'Members vote, then ChatApp reviews'}</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
                <button className={`gm-step ${me.verified ? 'done' : ''}`} onClick={() => setDialog({ kind: 'verify' })}>
                  <ShieldCheck size={18} />
                  <span>
                    <strong>Verify your ID</strong>
                    <small>{me.verified ? 'Done: you become the officiating admin once payments are on' : `${verifyLabel} · you’re the acting admin until it’s verified, and it’s needed to hold or pay out more than ${formatKes(f.unverifiedCap)}`}</small>
                  </span>
                  <ChevronRight size={16} />
                </button>
              </>
            ) : (
              <p className="hint">Only the {f.leadTitle === 'acting' ? 'acting' : 'officiating'} admin ({f.officiatingAdmin?.name || 'none yet'}) can turn on payments for this group. Once they’re on, everyone can send money to the group wallet.</p>
            )}
          </div>
        )}

        {f.votes.filter((v) => v.status === 'open').length > 0 && (
          <section>
            <h4>Open votes</h4>
            {f.votes
              .filter((v) => v.status === 'open')
              .map((v) => (
                <VoteRow key={v.id} vote={v} onVote={(x, resp) => vote(x, resp, conversationId)} />
              ))}
          </section>
        )}

        {myApprovals.length > 0 && (
          <section>
            <h4>Waiting for your approval</h4>
            {myApprovals.map((w) => (
              <div key={w.id} className="gm-approval">
                <div>
                  <strong>
                    {formatKes(w.amount)} → {w.destination.name}
                  </strong>
                  <small>
                    “{w.reason}” · by {w.requestedBy.name}
                    {w.destination.registered ? '' : ' · new number (24-hour wait)'}
                    {w.move ? ' · the money stays in the group, so only you two decide' : ''}
                  </small>
                </div>
                <div className="gm-vote-btns">
                  <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'decide', withdrawal: w, decision: 'reject' })}>
                    Reject
                  </button>
                  <button className="btn btn-primary" onClick={() => setDialog({ kind: 'decide', withdrawal: w, decision: 'approve' })}>
                    Approve
                  </button>
                </div>
              </div>
            ))}
          </section>
        )}

        {/* Actions by role */}
        {(f.state === 'active_locked' || f.state === 'active') && (
          <div className="gm-actions">
            {me.isOfficiating && !f.paused && (
              <>
                <button className="btn btn-primary" onClick={() => setDialog({ kind: 'item', type: 'harambee' })}>
                  Start harambee
                </button>
                <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'item', type: 'chama' })}>
                  Start chama
                </button>
                <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'item', type: 'bill' })}>
                  Split a bill
                </button>
              </>
            )}
            {me.isOfficiating && f.rolesState !== 'voting' && (!f.treasurer || f.signatories.length < (f.request?.signatories || 2) - 1) && (
              <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'roles' })}>
                <Users size={15} /> {f.treasurer || f.signatories.length ? 'Fill the empty roles' : 'Appoint treasurer and signatories'}
              </button>
            )}
            {me.role === 'treasurer' && (
              <button className="btn btn-primary" disabled={f.withdrawalBlockers.length > 0} title={f.withdrawalBlockers.join(' · ')} onClick={() => setDialog({ kind: 'withdraw' })}>
                <HandCoins size={15} /> Request withdrawal
              </button>
            )}
            {me.role === 'treasurer' && (
              <button className="btn btn-ghost" onClick={() => setDialog({ kind: 'statement' })} title="Make the group’s statement and share it with members">
                <FileSpreadsheet size={15} /> Statement
              </button>
            )}
          </div>
        )}
        {me.role === 'treasurer' && f.withdrawalBlockers.length > 0 && <p className="hint">{f.withdrawalBlockers.join(' · ')}</p>}
        {f.state === 'active_locked' && <p className="hint">Money can come in. Withdrawals unlock when members approve a treasurer and every signatory.</p>}

        {(f.state === 'active_locked' || f.state === 'active') && (
          <section>
            <h4>Active ({live.length})</h4>
            {!live.length && <p className="hint">Nothing active. {me.isOfficiating ? 'Start a harambee, chama or bill split.' : 'The admin in charge starts harambees, chamas and bill splits. You can send to the group wallet any time.'}</p>}
            {!me.optedIn && live.length > 0 && (
              <p className="gm-alert">
                Turn on payments to contribute. That’s all you need.{' '}
                <button
                  className="link-btn"
                  onClick={() => {
                    onClose();
                    useUI.getState().openPanel('wallet');
                  }}
                >
                  Turn on
                </button>
              </p>
            )}
            {live.map((i) => (
              <ItemCard key={i.id} finance={f} item={i} onAction={onItemAction} open={openItem === i.id} onToggle={() => setOpenItem(openItem === i.id ? null : i.id)} />
            ))}
            {past.length > 0 && (
              <button className="link-btn" onClick={() => setShowDone((x) => !x)}>
                {showDone ? 'Hide' : 'Show'} finished ({past.length})
              </button>
            )}
            {showDone && past.map((i) => <ItemCard key={i.id} finance={f} item={i} onAction={onItemAction} open={openItem === i.id} onToggle={() => setOpenItem(openItem === i.id ? null : i.id)} />)}
          </section>
        )}

        {f.withdrawals.length > 0 && (
          <section>
            <h4>Withdrawals</h4>
            {f.withdrawals.map((w) => (
              <div key={w.id} className={`gm-wd ${w.status}`}>
                <div>
                  <strong>
                    {w.move ? 'Move ' : ''}
                    {formatKes(w.amount)} → {w.destination.name}
                  </strong>
                  <small>
                    “{w.reason}” · {when(w.createdAt)} ·{' '}
                    {{ requested: 'waiting for approval', waiting: w.executeAfter ? `approved · pays ${when(w.executeAfter)}` : 'approved', executing: 'paying…', done: 'paid', rejected: 'rejected', expired: 'expired', failed: `failed${w.resultNote ? `: ${w.resultNote}` : ''}` }[w.status]}
                  </small>
                  {w.status === 'requested' && (
                    <small>
                      {w.move ? 'Agreement' : 'Approvals, any order'}: {w.approvers.filter((a) => a.decision === 'approve').length} of {w.approvers.length} ·{' '}
                      {w.approvers.map((a) => `${a.name} ${a.decision === 'approve' ? '✓' : a.decision === 'reject' ? '✗' : '…'}`).join(', ')}
                    </small>
                  )}
                </div>
              </div>
            ))}
          </section>
        )}

        {f.historyRequests.length > 0 && (
          <section>
            <h4>History requests</h4>
            {f.historyRequests.map((h) => (
              <div key={h.id} className="gm-approval">
                <div>
                  <strong>{h.user.name}</strong>
                  <small>wants to see money history from before they joined{h.reason ? `: “${h.reason}”` : ''}</small>
                </div>
                <div className="gm-vote-btns">
                  {[false, true].map((ok) => (
                    <button
                      key={String(ok)}
                      className={`btn ${ok ? 'btn-primary' : 'btn-ghost'}`}
                      onClick={() =>
                        gf()
                          .decideHistory(h.id, ok)
                          .then(() => gf().load(conversationId))
                          .catch((e) => toast(e.message, 'error'))
                      }
                    >
                      {ok ? 'Allow' : 'Deny'}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </section>
        )}

        {f.history.limitedFrom && (
          <p className="hint">
            <Clock size={13} /> You see this group’s money history from when you joined.{' '}
            {f.history.request?.status === 'pending' ? (
              'Your request to see more is waiting for the officiating admin.'
            ) : f.history.request?.status === 'denied' ? (
              'Your request to see more was declined.'
            ) : (
              <button
                className="link-btn"
                onClick={() =>
                  gf()
                    .requestHistory(conversationId, '')
                    .then(() => {
                      toast('Asked the officiating admin');
                      gf().load(conversationId);
                    })
                    .catch((e) => toast(e.message, 'error'))
                }
              >
                Ask to see earlier history
              </button>
            )}
          </p>
        )}

        {f.disputes.length > 0 && (
          <section>
            <h4>Disputes</h4>
            {f.disputes.map((d) => (
              <div key={d.id} className="gm-wd">
                <div>
                  <strong>{d.typeLabel}</strong>
                  <small>
                    {{ open: 'Under review', needs_info: 'More information requested', member_vote: 'Members are voting', resolved: 'Resolved', dismissed: 'Dismissed' }[d.status]} · {when(d.createdAt)}
                    {d.mine ? ' · raised by you' : d.raisedBy ? ` · by ${d.raisedBy.name}` : ''}
                    {d.about ? ` · about ${d.about.name}` : ''}
                    {d.dueAt && ['open', 'needs_info'].includes(d.status) ? ` · decided by ${new Date(d.dueAt).toLocaleDateString()} or dropped` : ''}
                    {d.resolution?.note ? ` · ${d.resolution.note}` : ''}
                  </small>
                  {d.description && <small>“{d.description}”</small>}
                  {d.responses.map((x, i) => (
                    <small key={i}>
                      {x.user?.name}: “{x.text}”{x.documents ? ` · ${x.documents} document${x.documents === 1 ? '' : 's'}` : ''}
                    </small>
                  ))}
                  {d.canRespond && (
                    <button className="link-btn" onClick={() => setDialog({ kind: 'respond', dispute: d })}>
                      Add your side
                    </button>
                  )}
                </div>
              </div>
            ))}
          </section>
        )}

        <div className="gm-foot">
          {me.optedIn && f.state !== 'off' && !me.isOfficiating && (
            <button className="link-btn" onClick={() => setDialog({ kind: 'verify' })}>
              {vStatus === 'none' ? 'Verify my ID (needed to be treasurer or signatory)' : verifyLabel}
            </button>
          )}
          {me.isOfficiating && f.state !== 'off' && (
            <button className="link-btn" onClick={() => setDialog({ kind: 'verify' })}>
              {verifyLabel}
            </button>
          )}
          {f.state !== 'off' && (
            <button className="link-btn danger" onClick={() => setDialog({ kind: 'dispute' })}>
              Raise a dispute
            </button>
          )}
        </div>
        <p className="hint gm-privacy">
          <LockOpen size={13} /> Chats stay end-to-end encrypted. Group money records (votes, contributions, withdrawals, disputes) aren’t, so money can be accounted for.
        </p>
      </div>

      {dialogs}
    </Modal>
  );
}

/**
 * The group's money in the chat: the vote popup (GRP-09: shown on each visit until answered or the
 * vote closes; Cancel dismisses it) and the bar at the top for active items (spec 7.1).
 */
export function GroupMoneyBar({ conv }) {
  const finance = useGroupFinance((s) => s.byConv[conv.id]);
  const dismissed = useGroupFinance((s) => s.dismissedVotes);
  const [listOpen, setListOpen] = useState(false);
  const [paying, setPaying] = useState(null);

  useEffect(() => {
    gf().load(conv.id).catch(() => {});
  }, [conv.id]);
  if (!finance) return null;
  const pending = finance.votes.find((v) => v.status === 'open' && v.canVote && !v.myResponse && !dismissed[v.id]);
  const live = finance.items.filter((i) => ['pending', 'active'].includes(i.status));

  return (
    <>
      {live.length === 1 && (
        <div className="gm-banner">
          <button type="button" className="gm-banner-main" onClick={() => gf().openSheet(conv.id)}>
            <span className="gm-tag">{ITEM_LABEL[live[0].type]}</span>
            <strong>{live[0].title}</strong>
            <small>{itemLine(live[0])}</small>
            {live[0].type === 'harambee' && <Progress value={live[0].raised} max={live[0].target} />}
          </button>
          {itemAction(live[0]) && (
            <button
              className="btn btn-primary gm-banner-btn"
              onClick={async () => {
                const a = itemAction(live[0]);
                if (a.run === 'accept') {
                  await gf().acceptChama(live[0].id).catch((e) => toast(e.message, 'error'));
                } else setPaying(live[0]);
              }}
            >
              {itemAction(live[0]).label}
            </button>
          )}
        </div>
      )}
      {live.length > 1 && (
        <button type="button" className="gm-banner gm-summary" onClick={() => setListOpen(true)}>
          <strong>{live.length} active in this chat</strong>
          <small>
            {Object.entries(live.reduce((m, i) => ({ ...m, [i.type]: (m[i.type] || 0) + 1 }), {}))
              .map(([t, n]) => `${n} ${t === 'bill' ? `bill${n > 1 ? 's' : ''}` : `${t}${n > 1 ? 's' : ''}`}`)
              .join(', ')}
          </small>
          <ChevronRight size={16} />
        </button>
      )}
      {listOpen && (
        <Modal title={`${live.length} active in this chat`} onClose={() => setListOpen(false)}>
          <div className="gm">
            {live.map((i) => (
              <div key={i.id} className="gm-item">
                <div className="gm-item-head">
                  <span className="gm-tag">{ITEM_LABEL[i.type]}</span>
                  <strong>{i.title}</strong>
                  <small>{itemLine(i)}</small>
                  {i.type === 'harambee' && <Progress value={i.raised} max={i.target} />}
                </div>
                {itemAction(i) && (
                  <div className="gm-item-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() => {
                        const a = itemAction(i);
                        if (a.run === 'accept') gf().acceptChama(i.id).catch((e) => toast(e.message, 'error'));
                        else {
                          setListOpen(false);
                          setPaying(i);
                        }
                      }}
                    >
                      {itemAction(i).label}
                    </button>
                  </div>
                )}
              </div>
            ))}
            <button
              className="link-btn"
              onClick={() => {
                setListOpen(false);
                gf().openSheet(conv.id);
              }}
            >
              Open group payments
            </button>
          </div>
        </Modal>
      )}
      {paying && <ContributeDialog finance={finance} item={paying} onClose={() => (setPaying(null), gf().load(conv.id).catch(() => {}))} />}
      {pending && (
        <Modal title={pending.type === 'activation' ? 'Turn on group payments?' : pending.type === 'role' ? 'Approve a money role?' : 'Dispute vote'} onClose={() => gf().dismissVote(pending.id)}>
          <div className="money-form">
            <p>
              <strong>{pending.title}</strong>
            </p>
            {pending.type === 'activation' && finance.request && (
              <div className="gm-vote-details">
                <p>
                  {finance.officiatingAdmin?.name} ({finance.leadTitle === 'acting' ? 'acting' : 'officiating'} admin) wants this group to handle money: a group wallet anyone can send to, harambees, chamas and bill splits, with a treasurer and{' '}
                  {finance.request.signatories} signatories approving every withdrawal.
                </p>
                <p className="hint">Purpose: {finance.request.purpose}</p>
                {finance.request.statement && <p className="hint">“{finance.request.statement}”</p>}
                <p className="hint">Withdrawal numbers: {finance.destinations.map((d) => `${d.accountName}${d.label ? ` (${d.label})` : ''}`).join(', ')}</p>
              </div>
            )}
            {pending.type === 'role' && <p className="hint">{pending.subject?.user?.name} would be {pending.subject?.role === 'treasurer' ? 'the treasurer (starts withdrawals, which the admin and signatories must approve)' : 'a signatory (must approve every withdrawal)'}.</p>}
            <p className="hint">
              Needs more than {pct(pending.threshold)} of {pending.eligibleCount} members to allow · closes {when(pending.closesAt)}. Not voting counts as not allowing.
            </p>
            <div className="admin-actions">
              <button className="btn btn-ghost" onClick={() => gf().dismissVote(pending.id)}>
                Cancel
              </button>
              <button className="btn btn-ghost" onClick={() => vote(pending, 'disallow', conv.id)}>
                Disallow
              </button>
              <button className="btn btn-primary" onClick={() => vote(pending, 'allow', conv.id)}>
                Allow
              </button>
            </div>
          </div>
        </Modal>
      )}
    </>
  );
}

/** A Changa card in the chat: made by the server, the same for everyone, not editable (PRV-03). */
export function GroupFinanceCard({ msg, conversationId }) {
  return (
    <div className="gm-card" data-mid={msg.id}>
      <button type="button" onClick={() => conversationId && gf().openSheet(conversationId)}>
        <span className="gm-card-head">
          <HandCoins size={14} /> ChatApp payments
        </span>
        <span className="gm-card-text">{msg.payment.text}</span>
        <span className="gm-card-time">{new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
      </button>
    </div>
  );
}
