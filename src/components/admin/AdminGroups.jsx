import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, FileText, RefreshCw, ShieldCheck } from 'lucide-react';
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
  const load = useCallback(() => api(`/api/admin/groups/finance/${groupId}`).then(setD, (e) => toast(e.message, 'error')), [groupId]);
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
                {x.resolution && <p className="admin-muted">Decision: {x.resolution.outcome} · {x.resolution.note}</p>}
                {['open', 'needs_info'].includes(x.status) && (
                  <button className="btn btn-primary" onClick={() => setDispute(x)}>
                    Decide
                  </button>
                )}
              </div>
            ))}
          </>
        )}
      </div>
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
  return (
    <Modal title={`Dispute: ${dispute.typeLabel}`} onClose={() => onClose(false)}>
      <div className="money-form">
        {[
          ['dismiss', 'Dismiss', 'Nothing changes; the freeze lifts'],
          ['resolve', 'Resolve', 'Optionally with an action below'],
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
                <option value="change_admin">Hand the officiating role to…</option>
                <option value="remove_roles">Remove the treasurer and signatories</option>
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

export default function AdminGroups({ openUser }) {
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
  return (
    <div className="admin-money">
      <div className="admin-user-actions">
        <button className="btn btn-ghost" onClick={load}>
          <RefreshCw size={15} /> Refresh
        </button>
      </div>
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
      {groups?.length > 0 && (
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
      {open?.group && <GroupReview groupId={open.group} onClose={done} openUser={(id) => (setOpen(null), openUser(id))} />}
    </div>
  );
}
