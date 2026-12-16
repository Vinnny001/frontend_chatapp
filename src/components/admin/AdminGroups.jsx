import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, FileText, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { api, getApiToken } from '../../lib/api.js';
import { API_URL } from '../../lib/config.js';
import { formatListTime } from '../../lib/format.js';
import { toast } from '../../store/ui.js';
import Modal from '../common/Modal.jsx';

// Admin page → Groups: the platform team's queue for group payments (spec 20.2 "Platform console").
// ID verifications for money roles, groups waiting for approval after their member vote, and
// disputes. Every document or ID opened here is logged.

const kes = (n) => `KES ${Number(n || 0).toLocaleString('en-KE')}`;
const STATE = { off: 'Off', member_vote: 'Member vote', platform_review: 'Waiting for review', active_locked: 'On · withdrawals locked', active: 'On' };
const date = (d) => (d ? new Date(d).toLocaleDateString('en-KE', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

/** A private document, fetched with the admin's token (never a public link). */
function SecureDoc({ id, label }) {
  const [url, setUrl] = useState(null);
  const [mime, setMime] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!id) return undefined;
    let u;
    fetch(`${API_URL}/api/admin/groups/documents/${id}?why=review`, { headers: { Authorization: `Bearer ${getApiToken()}` } })
      .then(async (r) => {
        if (!r.ok) throw new Error((await r.json().catch(() => ({}))).message || 'Could not open');
        const b = await r.blob();
        setMime(b.type);
        setUrl((u = URL.createObjectURL(b)));
      })
      .catch((e) => setError(e.message));
    return () => u && URL.revokeObjectURL(u);
  }, [id]);
  if (!id) return <div className="ag-doc empty">{label}: none</div>;
  return (
    <figure className="ag-doc">
      <figcaption>{label}</figcaption>
      {error ? (
        <span className="form-error">{error}</span>
      ) : !url ? (
        <span className="admin-muted">Loading…</span>
      ) : mime === 'application/pdf' ? (
        <a className="link-btn" href={url} target="_blank" rel="noreferrer">
          <FileText size={14} /> Open PDF
        </a>
      ) : (
        <a href={url} target="_blank" rel="noreferrer">
          <img src={url} alt={label} />
        </a>
      )}
    </figure>
  );
}

function Decision({ onDecide, choices, needNote = (c) => c !== 'approve', busy }) {
  const [note, setNote] = useState('');
  return (
    <div className="ag-decision">
      <label className="admin-field">
        <span>Note to the person or group (required to reject or ask for more)</span>
        <textarea rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="admin-actions">
        {choices.map(([c, label, cls]) => (
          <button key={c} className={`btn ${cls || 'btn-ghost'}`} disabled={busy || (needNote(c) && note.trim().length < 5)} onClick={() => onDecide(c, note.trim())}>
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

function VerificationReview({ userId, onClose }) {
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api(`/api/admin/groups/verifications/${userId}`).then((r) => setV(r.verification), (e) => toast(e.message, 'error'));
  }, [userId]);
  async function decide(decision, note) {
    setBusy(true);
    try {
      await api(`/api/admin/groups/verifications/${userId}/review`, { method: 'POST', body: { decision, note } });
      toast({ approve: 'Approved', reject: 'Rejected', more_info: 'Asked for more information' }[decision]);
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="ID verification" onClose={() => onClose(false)} className="gm-modal">
      {!v ? (
        <p className="panel-empty">Loading…</p>
      ) : (
        <div className="ag-detail">
          <dl className="ag-dl">
            <dt>Name on ID</dt>
            <dd>{v.fullName}</dd>
            <dt>Wallet name</dt>
            <dd>
              {v.walletName || '—'}
              {v.walletName && v.walletName.toLowerCase() !== v.fullName.toLowerCase() && <span className="admin-warn"> · different</span>}
            </dd>
            <dt>{v.idType === 'passport' ? 'Passport' : 'National ID'}</dt>
            <dd>{v.idNumber}</dd>
            {v.permitNumber && (
              <>
                <dt>Permit</dt>
                <dd>{v.permitNumber}</dd>
              </>
            )}
            <dt>Date of birth</dt>
            <dd>{date(v.dateOfBirth)}</dd>
            <dt>Phone</dt>
            <dd>{v.walletPhone || v.user?.phone}</dd>
            <dt>Lives in</dt>
            <dd>
              {v.town}, {v.county}
            </dd>
            <dt>KRA PIN</dt>
            <dd>{v.kraPin || '—'}</dd>
            <dt>Politically exposed</dt>
            <dd className={v.pep ? 'admin-warn' : ''}>{v.pep ? `Yes: ${v.pepDetails} (enhanced review)` : 'No'}</dd>
            <dt>Signed</dt>
            <dd>
              “{v.consent?.typedName}” · {formatListTime(v.consent?.at)}
            </dd>
            <dt>Status</dt>
            <dd>
              {v.status}
              {v.reviewNote ? ` · ${v.reviewNote}` : ''}
            </dd>
          </dl>
          <div className="ag-docs">
            <SecureDoc id={v.documents.idFront} label="ID front" />
            <SecureDoc id={v.documents.idBack} label="ID back" />
            <SecureDoc id={v.documents.selfie} label="Selfie" />
          </div>
          <p className="admin-muted">
            <ShieldCheck size={13} /> Opening these is recorded in the activity log.
          </p>
          {v.status === 'submitted' && (
            <Decision
              busy={busy}
              onDecide={decide}
              choices={[
                ['more_info', 'Ask for more'],
                ['reject', 'Reject', 'btn-danger'],
                ['approve', 'Approve', 'btn-primary'],
              ]}
            />
          )}
        </div>
      )}
    </Modal>
  );
}

function GroupReview({ groupId, onClose, openUser }) {
  const [d, setD] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dispute, setDispute] = useState(null);
  const [sending, setSending] = useState(null); // send as ChatApp
  const load = useCallback(() => api(`/api/admin/groups/finance/${groupId}`).then(setD, (e) => toast(e.message, 'error')), [groupId]);
  /** The ChatApp account joins (or leaves) the group of a dispute. */
  const chatapp = async (x, leave) => {
    try {
      const r = await api(`/api/admin/groups/disputes/${x.id}/chatapp`, { method: 'POST', body: { leave } });
      toast(r.joined ? 'ChatApp is in the group. Sign in as ChatApp to talk there, or use Send as ChatApp.' : 'ChatApp left the group');
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  useEffect(() => {
    load();
  }, [load]);
  async function review(decision, note) {
    setBusy(true);
    try {
      await api(`/api/admin/groups/finance/${groupId}/review`, { method: 'POST', body: { decision, note } });
      toast(decision === 'approve' ? 'Group payments approved' : 'Rejected');
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  if (!d) {
    return (
      <Modal title="Group payments" onClose={() => onClose(false)} className="gm-modal">
        <p className="panel-empty">Loading…</p>
      </Modal>
    );
  }
  const f = d.finance;
  const r = f.request || {};
  return (
    <Modal title={d.group.name} onClose={() => onClose(false)} className="gm-modal ag-wide">
      <div className="ag-detail">
        <p>
          <strong>{STATE[f.state]}</strong> · {d.group.members.length} members · officiating admin{' '}
          <button className="link-btn" onClick={() => openUser(f.officiatingAdmin?.id)}>
            {f.officiatingAdmin?.name}
          </button>
          {f.treasurer && ` · treasurer ${f.treasurer.name}`}
          {f.signatories.length > 0 && ` · signatories ${f.signatories.map((s) => s.name).join(', ')}`}
        </p>
        {f.limit?.limited && (
          <p className="admin-warn">
            Limited group: it can hold up to KES {f.limit.cap.toLocaleString()} (now {f.limit.pot != null ? `KES ${f.limit.pot.toLocaleString()}` : '…'}) until its money roles are all ID-verified. Still needed: {f.limit.missing.join('; ')}.
          </p>
        )}
        {f.request && (
          <dl className="ag-dl">
            <dt>Group type</dt>
            <dd>{r.groupType}</dd>
            <dt>Purpose</dt>
            <dd>{r.purpose}</dd>
            <dt>Source of funds</dt>
            <dd>{r.sourceOfFunds}</dd>
            <dt>Signatories</dt>
            <dd>{r.signatories} (incl. admin)</dd>
            <dt>Role threshold</dt>
            <dd>more than {Math.round((r.threshold || 0) * 100)}%</dd>
            <dt>Withdrawal numbers</dt>
            <dd>{f.destinations.map((x) => `${x.accountName} ${x.phone}${x.label ? ` (${x.label})` : ''}`).join(' · ')}</dd>
            <dt>Agreement</dt>
            <dd>
              “{r.agreement?.typedName}” · {formatListTime(r.agreement?.at)}
            </dd>
            {r.statement && (
              <>
                <dt>To members</dt>
                <dd>{r.statement}</dd>
              </>
            )}
          </dl>
        )}
        {r.registrationDoc && (
          <div className="ag-docs">
            <SecureDoc id={r.registrationDoc} label="Registration document" />
          </div>
        )}
        <h4>Members</h4>
        <div className="ag-members">
          {d.group.members.map((m) => (
            <button key={m.id} className="chip" onClick={() => openUser(m.id)}>
              {m.name}
              {m.admin ? ' · admin' : ''}
              {m.verified ? ' ✓' : ''}
            </button>
          ))}
        </div>
        {d.votes.length > 0 && (
          <>
            <h4>Votes</h4>
            {d.votes.map((v) => (
              <p key={v.id} className="admin-muted">
                {v.title}: {v.allow} allow / {v.disallow} disallow of {v.eligible} (needs &gt; {Math.round(v.threshold * 100)}%) · {v.status}
              </p>
            ))}
          </>
        )}
        {f.state === 'platform_review' && (
          <Decision
            busy={busy}
            onDecide={review}
            choices={[
              ['reject', 'Reject', 'btn-danger'],
              ['approve', 'Approve group payments', 'btn-primary'],
            ]}
          />
        )}
        {d.items.length > 0 && (
          <>
            <h4>Items</h4>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <tbody>
                  {d.items.map((i) => (
                    <tr key={i.id}>
                      <td>{i.type}</td>
                      <td>{i.title}</td>
                      <td>{i.status}</td>
                      <td>raised {kes(i.raised)}</td>
                      <td>holds {kes(i.balance)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {d.contributions.length > 0 && (
          <>
            <h4>Contributions (identities behind private gifts shown to staff only)</h4>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <tbody>
                  {d.contributions.slice(0, 50).map((c) => (
                    <tr key={c.id}>
                      <td>{formatListTime(c.at)}</td>
                      <td>{c.user?.name}</td>
                      <td>{kes(c.amount)}</td>
                      <td>{c.source}</td>
                      <td>{c.visibility === 'public' ? '' : c.visibility === 'anonymous' ? 'anonymous' : 'only admin knows'}</td>
                      <td>{c.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {d.withdrawals.length > 0 && (
          <>
            <h4>Withdrawals</h4>
            <div className="admin-table-wrap">
              <table className="admin-table">
                <tbody>
                  {d.withdrawals.map((w) => (
                    <tr key={w.id}>
                      <td>{formatListTime(w.createdAt)}</td>
                      <td>{kes(w.amount)}</td>
                      <td>
                        {w.destination.kind === 'member' ? w.destination.user?.name : `${w.destination.name} ${w.destination.phone}`}
                        {w.destination.registered === false ? ' (new number)' : ''}
                      </td>
                      <td>{w.reason}</td>
                      <td>{w.approvals.map((a) => `${a.user?.name} ${a.decision}`).join(', ')}</td>
                      <td>{w.status}</td>
                      <td>{w.document && <SecureDoc id={w.document} label="Document" />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {d.disputes.length > 0 && (
          <>
            <h4>Disputes</h4>
            {d.disputes.map((x) => (
              <div key={x.id} className="ag-dispute">
                <p>
                  <strong>{x.typeLabel}</strong> · {x.status} · by {x.raisedBy?.name} · {formatListTime(x.createdAt)}
                </p>
                <p>{x.description}</p>
                {x.requestedOutcome && <p className="admin-muted">Wants: {x.requestedOutcome}</p>}
                {x.documents.length > 0 && (
                  <div className="ag-docs">
                    {x.documents.map((id, n) => (
                      <SecureDoc key={id} id={id} label={`Evidence ${n + 1}`} />
                    ))}
                  </div>
                )}
                {x.about && (
                  <p className="admin-muted">
                    About: {x.about.name}
                    {x.about.role ? ` (${x.about.role === 'lead' ? 'admin in charge' : x.about.role})` : ''}
                    {x.about.leaveGroup ? ' · would leave the group' : ''}
                  </p>
                )}
                {x.dueAt && ['open', 'needs_info'].includes(x.status) && <p className="admin-warn">Decide by {formatListTime(x.dueAt)} or it’s dropped (the removal stands).</p>}
                {x.responses?.map((rsp, n) => (
                  <div key={n} className="ag-response">
                    <p>
                      <strong>{rsp.user?.name}</strong> · {formatListTime(rsp.at)}: {rsp.text}
                    </p>
                    {rsp.documents.length > 0 && (
                      <div className="ag-docs">
                        {rsp.documents.map((id, k) => (
                          <SecureDoc key={id} id={id} label={`${rsp.user?.name}: document ${k + 1}`} />
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                {x.resolution && <p className="admin-muted">Decision: {x.resolution.outcome} · {x.resolution.note}</p>}
                {['open', 'needs_info', 'member_vote'].includes(x.status) && (
                  <div className="admin-user-actions">
                    {['open', 'needs_info'].includes(x.status) && (
                      <button className="btn btn-primary" onClick={() => setDispute(x)}>
                        Decide
                      </button>
                    )}
                    <button className="btn btn-ghost" onClick={() => chatapp(x, false)}>
                      Bring ChatApp into the group
                    </button>
                    <button className="btn btn-ghost" onClick={() => setSending({ dispute: x })}>
                      Send as ChatApp…
                    </button>
                  </div>
                )}
              </div>
            ))}
          </>
        )}
      </div>
      {sending && (
        <SendAsChatApp
          groupId={d.group.id}
          groupName={d.group.name}
          people={[...d.group.members, ...(sending.dispute?.about && !d.group.members.some((m) => m.id === sending.dispute.about.id) ? [{ ...sending.dispute.about, left: true }] : [])]}
          onClose={() => setSending(null)}
        />
      )}
      {dispute && (
        <DisputeDecision
          dispute={dispute}
          members={d.group.members}
          onClose={(changed) => {
            setDispute(null);
            if (changed) load();
          }}
        />
      )}
    </Modal>
  );
}

function DisputeDecision({ dispute, members, onClose }) {
  const [outcome, setOutcome] = useState('');
  const [action, setAction] = useState('');
  const [user, setUser] = useState('');
  const [threshold, setThreshold] = useState(50);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  async function submit() {
    setBusy(true);
    try {
      await api(`/api/admin/groups/disputes/${dispute.id}/resolve`, { method: 'POST', body: { outcome, note, threshold, action: action ? { type: action, user: user || undefined } : undefined } });
      toast('Decision posted to the group');
      onClose(true);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const system = ['role_exit', 'role_removal', 'admin_exit', 'member_removal'].includes(dispute.type);
  const resolveMeans = {
    role_exit: 'Approve: they stop being ' + (dispute.about?.role || 'in the role') + (dispute.about?.leaveGroup ? ' and leave the group' : ''),
    role_removal: 'Approve: they stop being ' + (dispute.about?.role || 'in the role') + (dispute.about?.leaveGroup ? ' and are removed from the group' : ''),
    admin_exit: 'Approve: they leave the group (the acting admin stays in charge)',
    member_removal: 'Uphold the removal, or add them back with the action below',
  }[dispute.type];
  return (
    <Modal title={`Dispute: ${dispute.typeLabel}`} onClose={() => onClose(false)}>
      <div className="money-form">
        {[
          ['dismiss', system ? 'Dismiss (refuse)' : 'Dismiss', system ? (dispute.type === 'member_removal' ? 'The removal stands' : 'Nothing changes: they keep their role (or stay in the group)') : 'Nothing changes; the freeze lifts'],
          ['resolve', system ? 'Resolve (approve)' : 'Resolve', system ? resolveMeans : 'Optionally with an action below'],
          ['vote', 'Ask members to vote', 'On the action below (75% for a new officiating admin, the group threshold for roles)'],
          ['more_info', 'Ask for more information', 'The freeze stays'],
        ].map(([k, l, sub]) => (
          <label key={k} className={`admin-option ${outcome === k ? 'active' : ''}`}>
            <input type="radio" checked={outcome === k} onChange={() => setOutcome(k)} />
            <span>
              <strong>{l}</strong>
              <small>{sub}</small>
            </span>
          </label>
        ))}
        {(outcome === 'resolve' || outcome === 'vote') && (
          <>
            <label className="admin-field">
              <span>Action</span>
              <select value={action} onChange={(e) => setAction(e.target.value)}>
                <option value="">None</option>
                {dispute.type === 'member_removal' ? (
                  <option value="reinstate">Add {dispute.about?.name || 'them'} back to the group</option>
                ) : (
                  !system && (
                    <>
                      <option value="change_admin">Hand the officiating role to…</option>
                      <option value="remove_roles">Remove the treasurer and signatories</option>
                    </>
                  )
                )}
              </select>
            </label>
            {action === 'change_admin' && (
              <label className="admin-field">
                <span>New officiating admin (must have a verified ID)</span>
                <select value={user} onChange={(e) => setUser(e.target.value)}>
                  <option value="">Choose…</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id} disabled={!m.verified}>
                      {m.name}
                      {m.verified ? '' : ' (not verified)'}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {outcome === 'vote' && !['change_admin', 'change_roles'].includes(dispute.type) && (
              <label className="admin-field">
                <span>Threshold: more than {threshold}%</span>
                <input type="range" min={50} max={90} value={threshold} onChange={(e) => setThreshold(Number(e.target.value))} />
              </label>
            )}
          </>
        )}
        <label className="admin-field">
          <span>Note the group will see</span>
          <textarea rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        <button className="btn btn-primary" disabled={busy || !outcome || note.trim().length < 5 || (action === 'change_admin' && !user)} onClick={submit}>
          Post decision
        </button>
      </div>
    </Modal>
  );
}

/**
 * A message or a poll from ChatApp, to the group or to one person (members, or the person a
 * dispute is about even after they left). People see it comes from the official ChatApp account.
 */
export function SendAsChatApp({ groupId, groupName, people = [], onClose }) {
  const [to, setTo] = useState(groupId ? 'group' : people[0]?.id || '');
  const [kind, setKind] = useState('text');
  const [words, setWords] = useState('');
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState(['', '']);
  const [multiple, setMultiple] = useState(false);
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try {
      await api('/api/admin/groups/chatapp/send', {
        method: 'POST',
        body: { ...(to === 'group' ? { group: groupId } : { user: to }), ...(kind === 'poll' ? { poll: { question, options: options.filter((o) => o.trim()), multiple } } : { text: words }) },
      });
      toast(kind === 'poll' ? 'Poll posted as ChatApp' : 'Sent as ChatApp');
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  }
  const ready = kind === 'poll' ? question.trim().length >= 3 && options.filter((o) => o.trim()).length >= 2 && to === 'group' : words.trim().length > 0;
  return (
    <Modal title="Send as ChatApp" onClose={onClose}>
      <div className="money-form">
        <p className="hint">It comes from the official ChatApp account (with its badge). In a group, the ChatApp account joins first if it isn’t there. These messages aren’t end-to-end encrypted, like group payment cards.</p>
        <label className="admin-field">
          <span>To</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {groupId && <option value="group">The group: {groupName}</option>}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.left ? ' (no longer in the group)' : ''}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented">
          {[
            ['text', 'Message'],
            ['poll', 'Poll (group only)'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
        </div>
        {kind === 'text' ? (
          <label className="admin-field">
            <span>Message</span>
            <textarea rows={5} maxLength={4000} value={words} onChange={(e) => setWords(e.target.value)} />
          </label>
        ) : (
          <>
            <label className="admin-field">
              <span>Question</span>
              <input maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} />
            </label>
            {options.map((o, i) => (
              <input key={i} maxLength={100} placeholder={`Option ${i + 1}`} value={o} onChange={(e) => setOptions((l) => l.map((x, k) => (k === i ? e.target.value : x)))} />
            ))}
            {options.length < 12 && (
              <button type="button" className="link-btn" onClick={() => setOptions((l) => [...l, ''])}>
                Add an option
              </button>
            )}
            <label className="optin-consent">
              <input type="checkbox" checked={multiple} onChange={(e) => setMultiple(e.target.checked)} />
              <span>Allow more than one answer</span>
            </label>
            {to !== 'group' && <p className="form-error">Polls go to the group.</p>}
          </>
        )}
        <button className="btn btn-primary" disabled={busy || !ready} onClick={send}>
          {busy ? 'Sending…' : 'Send as ChatApp'}
        </button>
      </div>
    </Modal>
  );
}

/** Any group: who's in it, its settings and activity, and (if it has payments) its money record. */
function GroupInfo({ groupId, onClose, openUser, openFinance }) {
  const [d, setD] = useState(null);
  const [sending, setSending] = useState(false);
  useEffect(() => {
    api(`/api/admin/groups/info/${groupId}`).then(setD, (e) => toast(e.message, 'error'));
  }, [groupId]);
  if (!d) {
    return (
      <Modal title="Group" onClose={onClose} className="gm-modal">
        <p className="panel-empty">Loading…</p>
      </Modal>
    );
  }
  const g = d.group;
  const st = g.settings;
  return (
    <Modal title={g.name} onClose={onClose} className="gm-modal ag-wide">
      <div className="ag-detail">
        <div className="admin-user-actions">
          <button className="btn btn-ghost" onClick={() => setSending(true)}>
            Send as ChatApp…
          </button>
        </div>
        {sending && <SendAsChatApp groupId={g.id} groupName={g.name} people={g.members} onClose={() => setSending(false)} />}
        {g.description && <p>{g.description}</p>}
        <dl className="ag-dl">
          <dt>Created</dt>
          <dd>
            {date(g.createdAt)} by{' '}
            {g.createdBy ? (
              <button className="link-btn" onClick={() => openUser(g.createdBy.id)}>
                {g.createdBy.name}
              </button>
            ) : (
              '—'
            )}
          </dd>
          <dt>Members</dt>
          <dd>
            {g.members.length} ({g.members.filter((m) => m.role === 'admin').length} admin{g.members.filter((m) => m.role === 'admin').length === 1 ? '' : 's'})
            {g.joinRequests ? ` · ${g.joinRequests} waiting to join` : ''}
          </dd>
          <dt>Activity</dt>
          <dd>
            {g.messages.toLocaleString()} messages · {g.messagesLast30.toLocaleString()} in the last 30 days · last {formatListTime(g.lastMessageAt)}
          </dd>
          <dt>Settings</dt>
          <dd>
            {[
              st.onlyAdminsCanSend ? 'only admins can send' : 'everyone can send',
              `info edited by ${st.editInfo}`,
              `members added by ${st.addMembers}`,
              st.inviteLink ? `invite link on${st.approveJoins ? ' (admin approval)' : ''}` : 'no invite link',
              st.disappearingSeconds ? 'disappearing messages' : null,
              st.encrypted ? 'end-to-end encrypted' : null,
            ]
              .filter(Boolean)
              .join(' · ')}
          </dd>
          <dt>Payments</dt>
          <dd>
            <span className={`ag-state ${d.finance.state}`}>{STATE[d.finance.state]}</span>{' '}
            {d.finance.state !== 'off' && (
              <button className="link-btn" onClick={openFinance}>
                Open money record (items, contributions, withdrawals, disputes)
              </button>
            )}
          </dd>
        </dl>
        <h4>Members</h4>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Phone</th>
                <th>Role</th>
                <th>Joined</th>
                <th>Payments</th>
              </tr>
            </thead>
            <tbody>
              {g.members.map((m) => (
                <tr key={m.id} className="clickable" onClick={() => openUser(m.id)}>
                  <td>
                    {m.name}
                    {m.username ? <span className="admin-muted"> @{m.username}</span> : null}
                  </td>
                  <td className="admin-muted">{m.phone}</td>
                  <td>
                    <span className="ag-roles">
                      {m.role === 'admin' && <span className="admin-badge">admin</span>}
                      {m.officiating && <span className="admin-badge">officiating</span>}
                      {m.treasurer && <span className="admin-badge">treasurer</span>}
                      {m.signatory && <span className="admin-badge">signatory</span>}
                    </span>
                  </td>
                  <td>{date(m.joinedAt)}</td>
                  <td>{m.payments ? (m.verified ? 'on · ID verified' : 'on') : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Modal>
  );
}

/** Every group on ChatApp: search, sort, page. */
function GroupDirectory({ open }) {
  const [q, setQ] = useState('');
  const [sort, setSort] = useState('active');
  const [financeOnly, setFinanceOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [d, setD] = useState(null);
  useEffect(() => {
    const t = setTimeout(() => {
      const p = new URLSearchParams({ q, sort, page: String(page), ...(financeOnly && { finance: 'on' }) });
      api(`/api/admin/groups/all?${p}`).then(setD, (e) => toast(e.message, 'error'));
    }, 250);
    return () => clearTimeout(t);
  }, [q, sort, page, financeOnly]);
  return (
    <section className="ag-queue">
      {d && (
        <div className="admin-stats">
          <div className="admin-stat">
            <span className="admin-stat-label">Groups</span>
            <strong className="admin-stat-value">{d.stats.groups.toLocaleString()}</strong>
          </div>
          <div className="admin-stat">
            <span className="admin-stat-label">With payments on</span>
            <strong className="admin-stat-value">{d.stats.withPayments.toLocaleString()}</strong>
          </div>
          <div className="admin-stat">
            <span className="admin-stat-label">Held in group pots</span>
            <strong className="admin-stat-value">{kes(d.stats.inPots)}</strong>
          </div>
        </div>
      )}
      <div className="admin-toolbar">
        <div className="panel-search shared-search">
          <Search size={16} />
          <input value={q} onChange={(e) => (setQ(e.target.value), setPage(0))} placeholder="Search group names" />
        </div>
        <select className="admin-select" value={sort} onChange={(e) => (setSort(e.target.value), setPage(0))} aria-label="Sort">
          <option value="active">Recently active</option>
          <option value="new">Newest</option>
          <option value="members">Most members</option>
          <option value="pot">Biggest pot</option>
        </select>
        <label className="admin-check">
          <input type="checkbox" checked={financeOnly} onChange={(e) => (setFinanceOnly(e.target.checked), setPage(0))} /> With payments only
        </label>
      </div>
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Group</th>
              <th>Members</th>
              <th>Created by</th>
              <th>Created</th>
              <th>Last active</th>
              <th>Payments</th>
              <th>Pot</th>
            </tr>
          </thead>
          <tbody>
            {d?.groups.map((g) => (
              <tr key={g.id} className="clickable" onClick={() => open(g.id)}>
                <td>
                  <strong>{g.name}</strong>
                </td>
                <td>
                  {g.members} <span className="admin-muted">({g.admins} admin{g.admins === 1 ? '' : 's'})</span>
                </td>
                <td>{g.createdBy?.name || '—'}</td>
                <td>{date(g.createdAt)}</td>
                <td>{formatListTime(g.lastMessageAt)}</td>
                <td>
                  <span className={`ag-state ${g.finance}`}>{STATE[g.finance]}</span>
                  {g.activeItems ? <span className="admin-muted"> · {g.activeItems} active</span> : null}
                </td>
                <td>{g.pot ? kes(g.pot) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {d?.groups.length === 0 && <p className="panel-empty">No groups found.</p>}
      </div>
      {d && d.total > d.pageSize && (
        <div className="ag-pager">
          <button className="btn btn-ghost" disabled={page === 0} onClick={() => setPage((x) => x - 1)}>
            Previous
          </button>
          <span className="admin-muted">
            {page * d.pageSize + 1}–{Math.min(d.total, (page + 1) * d.pageSize)} of {d.total}
          </span>
          <button className="btn btn-ghost" disabled={(page + 1) * d.pageSize >= d.total} onClick={() => setPage((x) => x + 1)}>
            Next
          </button>
        </div>
      )}
    </section>
  );
}

export default function AdminGroups({ openUser }) {
  const [view, setView] = useState('review'); // review | all
  const [q, setQ] = useState(null);
  const [groups, setGroups] = useState(null);
  const [open, setOpen] = useState(null); // { verification: userId } | { group: id }
  const load = useCallback(() => {
    api('/api/admin/groups/queue').then(setQ, (e) => toast(e.message, 'error'));
    api('/api/admin/groups/groups').then((r) => setGroups(r.groups), () => {});
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  const done = (changed) => {
    setOpen(null);
    if (changed) load();
  };
  if (!q) return <p className="panel-empty">Loading…</p>;
  const empty = !q.verifications.length && !q.financeRequests.length && !q.disputes.length;
  const waiting = q.verifications.length + q.financeRequests.length + q.disputes.length;
  return (
    <div className="admin-money">
      <div className="admin-user-actions ag-tabs">
        <button className={`chip ${view === 'review' ? 'active' : ''}`} onClick={() => setView('review')}>
          Needs review{waiting ? ` (${waiting})` : ''}
        </button>
        <button className={`chip ${view === 'all' ? 'active' : ''}`} onClick={() => setView('all')}>
          All groups
        </button>
        <button className="btn btn-ghost" onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
      {view === 'all' && <GroupDirectory open={(id) => setOpen({ info: id })} />}
      {view === 'review' && (
        <>
      {empty && <p className="hint">Nothing waiting. ID verifications, group payment requests and disputes show here.</p>}
      {q.verifications.length > 0 && (
        <section className="ag-queue">
          <h3>ID verifications ({q.verifications.length})</h3>
          {q.verifications.map((v) => (
            <button key={v.user.id} className="admin-todo-item ag-row" onClick={() => setOpen({ verification: v.user.id })}>
              <strong>{v.fullName}</strong>
              <span className="admin-muted">
                {v.user.name} · {v.user.phone} · sent {formatListTime(v.submittedAt)}
                {v.pep ? ' · politically exposed' : ''}
              </span>
            </button>
          ))}
        </section>
      )}
      {q.financeRequests.length > 0 && (
        <section className="ag-queue">
          <h3>Group payment requests ({q.financeRequests.length})</h3>
          {q.financeRequests.map((r) => (
            <button key={r.group.id} className="admin-todo-item ag-row" onClick={() => setOpen({ group: r.group.id })}>
              <strong>{r.group.name}</strong>
              <span className="admin-muted">
                {r.group.members} members · {r.groupType} · admin {r.admin?.name} · members voted yes
              </span>
            </button>
          ))}
        </section>
      )}
      {q.disputes.length > 0 && (
        <section className="ag-queue">
          <h3>Disputes ({q.disputes.length})</h3>
          {q.disputes.map((d) => (
            <button key={d.id} className="admin-todo-item ag-row" onClick={() => setOpen({ group: d.group.id })}>
              <strong>
                {d.overdue && <AlertTriangle size={14} />} {d.typeLabel} · {d.group.name}
              </strong>
              <span className="admin-muted">
                {d.status} · by {d.raisedBy?.name} · {formatListTime(d.createdAt)}
                {d.overdue ? ' · over 48 hours' : ''}
              </span>
            </button>
          ))}
        </section>
      )}
        </>
      )}
      {view === 'review' && groups?.length > 0 && (
        <section className="ag-queue">
          <h3>Groups with payments</h3>
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>Group</th>
                  <th>Members</th>
                  <th>State</th>
                  <th>Pot</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.id} className="clickable" onClick={() => setOpen({ group: g.id })}>
                    <td>{g.name}</td>
                    <td>{g.members}</td>
                    <td>{STATE[g.state]}</td>
                    <td>{kes(g.pot)}</td>
                    <td>{formatListTime(g.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {open?.verification && <VerificationReview userId={open.verification} onClose={done} />}
      {open?.info && <GroupInfo groupId={open.info} onClose={() => setOpen(null)} openUser={(id) => (setOpen(null), openUser(id))} openFinance={() => setOpen({ group: open.info })} />}
      {open?.group && <GroupReview groupId={open.group} onClose={done} openUser={(id) => (setOpen(null), openUser(id))} />}
    </div>
  );
}
