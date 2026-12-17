import { useEffect, useRef, useState } from 'react';
import { Camera, CheckCircle2, FileUp, ShieldCheck, Smartphone } from 'lucide-react';
import Modal from '../common/Modal.jsx';
import PinInput from '../wallet/PinInput.jsx';
import { ITEM_LABEL, SOURCE_LABEL, uploadPrivateDoc, useGroupFinance } from '../../store/groupFinance.js';
import { formatKes, useWallet, withdrawalFee } from '../../store/wallet.js';
import { toast, useUI } from '../../store/ui.js';

// The forms behind group payments. Each checks the obvious on the phone; the server checks
// everything again and has the last word (spec 12: "validate on the client and again on the server").

const toInt = (v) => Math.floor(Number(String(v).replace(/[^\d]/g, '')) || 0);
const gf = () => useGroupFinance.getState();

export function useAction(onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true);
    setError('');
    try {
      const r = await fn();
      onDone?.(r);
      return r;
    } catch (e) {
      setError(e.message);
      return null;
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, setError, run };
}

export function Field({ label, children, hint }) {
  return (
    <label className="admin-field">
      <span>{label}</span>
      {children}
      {hint && <small className="hint">{hint}</small>}
    </label>
  );
}

/** Pick a member from the group (radio list). */
export function MemberPick({ members, value, onChange, multiple = false, disabled = () => false, note = () => '' }) {
  const on = (id) => (multiple ? value.includes(id) : value === id);
  return (
    <div className="gm-picklist">
      {members.map((m) => (
        <label key={m.id} className={`admin-option ${on(m.id) ? 'active' : ''} ${disabled(m) ? 'disabled' : ''}`}>
          <input
            type={multiple ? 'checkbox' : 'radio'}
            checked={on(m.id)}
            disabled={!!disabled(m)}
            onChange={() => onChange(multiple ? (on(m.id) ? value.filter((x) => x !== m.id) : [...value, m.id]) : m.id)}
          />
          <span>
            <strong>{m.name}</strong>
            {(note(m) || disabled(m)) && <small>{disabled(m) || note(m)}</small>}
          </span>
        </label>
      ))}
    </div>
  );
}

/** A private file (ID photo, selfie, document). Uploaded encrypted; never a public link. */
export function DocPicker({ label, purpose, value, onChange, capture, accept = 'image/jpeg,image/png,image/webp,application/pdf' }) {
  const input = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="gm-doc">
      <button type="button" className={`gm-doc-btn ${value ? 'done' : ''}`} onClick={() => input.current?.click()} disabled={busy}>
        {value ? <CheckCircle2 size={18} /> : capture ? <Camera size={18} /> : <FileUp size={18} />}
        <span>
          <strong>{label}</strong>
          <small>{busy ? 'Uploading…' : value ? value.name || 'Added · tap to replace' : capture ? 'Take a photo or choose one' : 'JPG, PNG or PDF'}</small>
        </span>
      </button>
      <input
        ref={input}
        type="file"
        hidden
        accept={accept}
        {...(capture && { capture })}
        onChange={async (e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (!file) return;
          setBusy(true);
          setError('');
          try {
            onChange(await uploadPrivateDoc(file, purpose));
          } catch (err) {
            setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      />
      {error && <p className="form-error">{error}</p>}
    </div>
  );
}

// ---------------------------------------------------------------- ID verification (12.2)

/**
 * ID verification for money roles (officiating admin, treasurer, signatory). Saved details can be
 * edited; a change goes back to the ChatApp team.
 */
export function VerificationForm({ onClose }) {
  const { verification: v, options } = useGroupFinance();
  const wallet = useWallet((s) => s.wallet);
  const [form, setForm] = useState(null);
  const [docs, setDocs] = useState({});
  const [typedName, setTypedName] = useState('');
  const [consent, setConsent] = useState(false);
  const { busy, error, run } = useAction(() => {
    toast('Sent to the ChatApp team for review');
    onClose();
  });

  useEffect(() => {
    gf().loadOptions().catch(() => {});
    gf().loadVerification().catch(() => {});
    if (!wallet) useWallet.getState().load().catch(() => {});
  }, [wallet]);
  useEffect(() => {
    if (form || !v || !wallet) return;
    const has = v.status !== 'none';
    setForm({
      fullName: has ? v.fullName : wallet.fullName || '',
      idType: has ? v.idType : 'national_id',
      idNumber: '',
      permitNumber: has ? v.permitNumber : '',
      dateOfBirth: (has ? v.dateOfBirth : wallet.dateOfBirth || '')?.slice?.(0, 10) || '',
      county: has ? v.county : '',
      town: has ? v.town : '',
      kraPin: has ? v.kraPin : '',
      pep: has ? v.pep : null,
      pepDetails: has ? v.pepDetails : '',
    });
  }, [v, wallet, form]);

  if (wallet && !wallet.optedIn) {
    return (
      <Modal title="Verify your ID" onClose={onClose}>
        <div className="money-result">
          <p>Turn on payments first. ID verification is only for money roles in groups.</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              onClose();
              useUI.getState().openPanel('wallet');
            }}
          >
            Turn on payments
          </button>
        </div>
      </Modal>
    );
  }
  if (!form || !options) {
    return (
      <Modal title="Verify your ID" onClose={onClose}>
        <p className="panel-empty">Loading…</p>
      </Modal>
    );
  }
  const has = v.status !== 'none';
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e }));
  const docMissing = (k) => !docs[k] && !v.documents?.[k];

  function submit() {
    run(() =>
      gf().saveVerification({
        ...form,
        idNumber: form.idNumber || undefined, // blank: keep the saved one
        documents: Object.fromEntries(Object.entries(docs).map(([k, d]) => [k, d.id])),
        consent,
        typedName,
      })
    );
  }

  return (
    <Modal title={has ? 'Your ID verification' : 'Verify your ID'} onClose={onClose} className="gm-modal">
      <div className="money-form">
        {has && (
          <p className={`gm-status ${v.status}`}>
            {
              {
                submitted: 'Waiting for the ChatApp team to review it.',
                approved: 'Verified. You can hold money roles in groups. Changing anything sends it for review again (your money roles pause until it’s approved).',
                rejected: `Not approved: ${v.reviewNote}. Fix it and send again.`,
                needs_info: `The ChatApp team needs more: ${v.reviewNote}`,
              }[v.status]
            }
          </p>
        )}
        <p className="hint">
          <ShieldCheck size={14} /> Needed only to be an officiating admin, treasurer or signatory. Members who just contribute don’t need it. Photos are stored encrypted and seen only by
          the ChatApp team.
        </p>
        <Field label="Full legal name (as on your ID)">
          <input value={form.fullName} maxLength={80} onChange={set('fullName')} autoComplete="name" />
        </Field>
        <div className="segmented">
          {[
            ['national_id', 'National ID'],
            ['passport', 'Passport'],
          ].map(([val, l]) => (
            <button key={val} type="button" className={form.idType === val ? 'active' : ''} onClick={() => set('idType')(val)}>
              {l}
            </button>
          ))}
        </div>
        <Field label={form.idType === 'national_id' ? 'ID number' : 'Passport number'} hint={has && v.idLast ? `Saved: •••${v.idLast}. Leave blank to keep it.` : ''}>
          <input value={form.idNumber} maxLength={12} inputMode={form.idType === 'national_id' ? 'numeric' : 'text'} onChange={(e) => set('idNumber')(e.target.value.replace(/[^A-Za-z0-9]/g, ''))} />
        </Field>
        {form.idType === 'passport' && (
          <Field label="Residence or work permit number">
            <input value={form.permitNumber} maxLength={30} onChange={set('permitNumber')} />
          </Field>
        )}
        <Field label="Date of birth">
          <input type="date" value={form.dateOfBirth} onChange={set('dateOfBirth')} max={new Date().toISOString().slice(0, 10)} />
        </Field>
        <Field label="County">
          <select value={form.county} onChange={set('county')}>
            <option value="">Choose…</option>
            {options.counties.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Town">
          <input value={form.town} maxLength={60} onChange={set('town')} />
        </Field>
        <Field label="KRA PIN (optional)">
          <input value={form.kraPin} maxLength={11} placeholder="A000000000A" onChange={(e) => set('kraPin')(e.target.value.toUpperCase())} />
        </Field>
        <p className="gm-q">Are you a politically exposed person (a senior public official, or their close family)?</p>
        <div className="segmented">
          {[
            [false, 'No'],
            [true, 'Yes'],
          ].map(([val, l]) => (
            <button key={l} type="button" className={form.pep === val ? 'active' : ''} onClick={() => set('pep')(val)}>
              {l}
            </button>
          ))}
        </div>
        {form.pep && (
          <Field label="Your public role">
            <input value={form.pepDetails} maxLength={300} onChange={set('pepDetails')} />
          </Field>
        )}
        <DocPicker label="Front of your ID" purpose="id_front" capture="environment" value={docs.idFront || (v.documents?.idFront && { name: 'Saved · tap to replace' })} onChange={(d) => setDocs((x) => ({ ...x, idFront: d }))} />
        <DocPicker label="Back of your ID" purpose="id_back" capture="environment" value={docs.idBack || (v.documents?.idBack && { name: 'Saved · tap to replace' })} onChange={(d) => setDocs((x) => ({ ...x, idBack: d }))} />
        <DocPicker label="A selfie" purpose="selfie" capture="user" accept="image/jpeg,image/png,image/webp" value={docs.selfie || (v.documents?.selfie && { name: 'Saved · tap to replace' })} onChange={(d) => setDocs((x) => ({ ...x, selfie: d }))} />
        <label className="optin-consent">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>I agree to have my identity verified and accept the admin agreement: I’ll handle group money honestly and follow the group’s approval rules.</span>
        </label>
        <Field label="Type your full name to sign">
          <input value={typedName} onChange={(e) => setTypedName(e.target.value)} placeholder={form.fullName} />
        </Field>
        {error && <p className="form-error">{error}</p>}
        <button
          className="btn btn-primary"
          disabled={busy || !consent || !typedName.trim() || form.pep === null || !form.county || docMissing('idFront') || docMissing('idBack') || docMissing('selfie') || (!has && !form.idNumber)}
          onClick={submit}
        >
          {busy ? 'Sending…' : has ? 'Save and send for review' : 'Send for verification'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- turn on group payments (12.3)

export function FinanceRequestForm({ finance, onClose }) {
  const { options } = useGroupFinance();
  const wallet = useWallet((s) => s.wallet);
  const [f, setF] = useState({ groupType: '', purpose: '', sourceOfFunds: '', registered: false, signatories: 2, threshold: 60, statement: '' });
  const [dests, setDests] = useState([{ phone: wallet?.phone || '', accountName: wallet?.fullName || '', label: 'Main' }]);
  const [regDoc, setRegDoc] = useState(null);
  const [agree, setAgree] = useState(false);
  const [typedName, setTypedName] = useState('');
  const { busy, error, run } = useAction(() => {
    toast('Members can now vote');
    onClose();
  });
  useEffect(() => {
    gf().loadOptions().catch(() => {});
  }, []);
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const maxSig = Math.max(2, Math.min(5, finance.memberCount - 1));

  return (
    <Modal title="Turn on group payments" onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">Members vote on this (more than 25% must allow, within 72 hours), then the ChatApp team reviews it. A treasurer and signatories are chosen later.</p>
        <Field label="Type of group">
          <select value={f.groupType} onChange={set('groupType')}>
            <option value="">Choose…</option>
            {(options?.groupTypes || []).map((t) => (
              <option key={t} value={t}>
                {t[0].toUpperCase() + t.slice(1)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="What the group’s money is for" hint={`${f.purpose.trim().length}/500 · at least 20`}>
          <textarea rows={3} maxLength={500} value={f.purpose} onChange={set('purpose')} />
        </Field>
        <Field label="Where the money comes from" hint="e.g. members’ salaries or business income · at least 20 characters">
          <textarea rows={2} maxLength={300} value={f.sourceOfFunds} onChange={set('sourceOfFunds')} />
        </Field>
        <label className="optin-consent">
          <input type="checkbox" checked={f.registered} onChange={(e) => set('registered')(e.target.checked)} />
          <span>The group is a registered entity (society, company, SACCO, church)</span>
        </label>
        {f.registered && <DocPicker label="Registration document" purpose="registration" accept="application/pdf,image/jpeg,image/png" value={regDoc} onChange={setRegDoc} />}
        <Field label={`Signatories, including you: ${f.signatories}`} hint="Every withdrawal needs all of them to approve">
          <input type="range" min={2} max={maxSig} value={Math.min(f.signatories, maxSig)} onChange={(e) => set('signatories')(Number(e.target.value))} />
        </Field>
        <Field label={`Role vote threshold: more than ${f.threshold}%`} hint="Members vote the treasurer and signatories in at this threshold">
          <input type="range" min={51} max={90} value={f.threshold} onChange={(e) => set('threshold')(Number(e.target.value))} />
        </Field>
        <p className="gm-q">Withdrawal numbers (M-Pesa). Money can only leave to these; a new number later waits 24 hours.</p>
        {dests.map((d, i) => (
          <div key={i} className="gm-dest">
            <input inputMode="tel" placeholder="07…" value={d.phone} onChange={(e) => setDests((l) => l.map((x, j) => (j === i ? { ...x, phone: e.target.value } : x)))} />
            <input placeholder="Registered name" value={d.accountName} onChange={(e) => setDests((l) => l.map((x, j) => (j === i ? { ...x, accountName: e.target.value } : x)))} />
            <input placeholder="Label (e.g. Hospital)" value={d.label} onChange={(e) => setDests((l) => l.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))} />
            {dests.length > 1 && (
              <button type="button" className="link-btn" onClick={() => setDests((l) => l.filter((_, j) => j !== i))}>
                Remove
              </button>
            )}
          </div>
        ))}
        {dests.length < 5 && (
          <button type="button" className="link-btn" onClick={() => setDests((l) => [...l, { phone: '', accountName: '', label: '' }])}>
            + Add another number
          </button>
        )}
        <Field label="Message to members (optional, shown in the vote)">
          <textarea rows={2} maxLength={500} value={f.statement} onChange={set('statement')} />
        </Field>
        <label className="optin-consent">
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} />
          <span>I sign the group agreement: group money sits in the group pot, withdrawals need the treasurer, me and every signatory, and stop while a vote or dispute is open.</span>
        </label>
        <Field label="Type your name to sign">
          <input value={typedName} onChange={(e) => setTypedName(e.target.value)} placeholder={wallet?.fullName} />
        </Field>
        {error && <p className="form-error">{error}</p>}
        <button
          className="btn btn-primary"
          disabled={busy || !agree || !f.groupType || f.purpose.trim().length < 20 || f.sourceOfFunds.trim().length < 20 || (f.registered && !regDoc)}
          onClick={() => run(() => gf().requestFinance(finance.conversationId, { ...f, signatories: Math.min(f.signatories, maxSig), registrationDoc: regDoc?.id, destinations: dests, agree, typedName }))}
        >
          {busy ? 'Sending…' : 'Ask members to vote'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- treasurer and signatories (12.4)

export function RolesForm({ finance, onClose }) {
  const [treasurer, setTreasurer] = useState('');
  const [signatories, setSignatories] = useState([]);
  const [reason, setReason] = useState('');
  // Only the empty places: the first time all of them; later whoever stepped down or was removed.
  const needTreasurer = !finance.treasurer;
  const need = Math.max(0, (finance.request?.signatories || 2) - 1 - finance.signatories.length);
  const holds = (m) => m.id === finance.treasurer?.id || finance.signatories.some((x) => x.id === m.id);
  const { busy, error, run } = useAction(() => {
    toast('Members can now vote on each one');
    onClose();
  });
  const others = finance.members.filter((m) => m.id !== finance.officiatingAdmin?.id);
  // The treasurer needs a verified ID; signatories only payments on (until they verify, payouts stay within the limit).
  const ready = (m, role) => (!m.optedIn ? 'Payments not on yet' : role === 'treasurer' && !m.verified ? 'ID not verified yet' : '');

  return (
    <Modal title="Treasurer and signatories" onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">
          Everyone you choose must have payments on. The treasurer also needs a verified ID; signatories can verify later (until they do, the group holds and pays out at most {formatKes(finance.unverifiedCap)} at a time). Members vote on each one; more than{' '}
          {Math.round((finance.request?.threshold || 0.51) * 100)}% must allow, and nobody votes for themselves.
        </p>
        {needTreasurer && (
          <>
            <p className="gm-q">Treasurer (starts withdrawals; can’t be an admin or a signatory)</p>
            <MemberPick members={others} value={treasurer} onChange={setTreasurer} disabled={(m) => (m.admin ? 'Admins can’t be treasurer' : signatories.includes(m.id) || holds(m) ? 'Already has a money role' : ready(m, 'treasurer'))} />
          </>
        )}
        {need > 0 && <p className="gm-q">
          {need} {finance.signatories.length ? 'more ' : ''}signator{need === 1 ? 'y' : 'ies'} (you’re one already, as the admin in charge)
        </p>}
        {need > 0 && (
          <MemberPick
            members={others}
            multiple
            value={signatories}
            onChange={(v) => setSignatories(v.slice(0, need))}
            disabled={(m) => (m.id === treasurer ? 'Chosen as treasurer' : holds(m) ? 'Already has a money role' : ready(m, 'signatory'))}
          />
        )}
        <Field label="Reason (optional)">
          <input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || (needTreasurer && !treasurer) || signatories.length !== need} onClick={() => run(() => gf().proposeRoles(finance.conversationId, { ...(needTreasurer && { treasurer }), signatories, reason }))}>
          {busy ? 'Sending…' : 'Start the votes'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- harambee, chama, bill split (12.5)

/** Where a harambee's or bill's money goes (members see it before they pay), and whether it moves there automatically. */
function PayToPicker({ finance, kind, onKind, auto, onAuto, f, set, bill = false }) {
  const choices = [
    ['wallet', 'Group wallet'],
    ['member', 'A member'],
    ...(finance.destinations.length ? [['destination', 'An M-Pesa number']] : []),
  ];
  return (
    <>
      <p className="gm-q">Where the money goes{bill ? ' once every share is paid' : ''}</p>
      <div className="segmented">
        {choices.map(([k, l]) => (
          <button key={k} type="button" className={kind === k ? 'active' : ''} onClick={() => onKind(k)}>
            {l}
          </button>
        ))}
      </div>
      {kind === 'member' && <MemberPick members={finance.members.filter((m) => m.optedIn)} value={f.beneficiary} onChange={set('beneficiary')} />}
      {kind === 'destination' && (
        <select value={f.destination} onChange={set('destination')}>
          {finance.destinations.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label ? `${d.label} · ` : ''}
              {d.accountName} ({d.phone})
            </option>
          ))}
        </select>
      )}
      {kind === 'destination' ? (
        <p className="hint">Money leaving ChatApp is always paid by the treasurer, with your and the signatories’ approval.</p>
      ) : (
        <label className="gm-check">
          <input type="checkbox" checked={auto} onChange={(e) => onAuto(e.target.checked)} />
          <span>
            Move it there automatically once complete
            <small>
              {auto
                ? kind === 'wallet'
                  ? 'Nobody needs to approve: the money stays in the group.'
                  : 'Paid to their ChatApp wallet when it completes (it waits while a dispute or vote is open).'
                : kind === 'wallet'
                ? 'The treasurer moves it, and you agree.'
                : 'The treasurer pays it, and you and the signatories approve.'}
            </small>
          </span>
        </label>
      )}
    </>
  );
}

export function ItemForm({ finance, type: initial, onClose }) {
  const [type, setType] = useState(initial || 'harambee');
  const [f, setF] = useState({ title: '', purpose: '', target: '', days: 14, mode: 'keep', beneficiaryKind: 'wallet', beneficiary: '', auto: true, billTo: 'wallet', billAuto: true, destination: finance.destinations[0]?.id || '', amount: '', frequency: 'monthly', orderMethod: 'fixed', total: '' });
  const [people, setPeople] = useState(() => finance.members.map((m) => m.id));
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e?.target ? e.target.value : e }));
  const { busy, error, run } = useAction(() => {
    toast(`${ITEM_LABEL[type]} started`);
    onClose();
  });
  const total = toInt(f.total);
  const share = people.length ? Math.ceil(total / people.length) : 0;

  function submit() {
    const body = { type, title: f.title };
    const to = (kind, auto) => ({ beneficiary: kind === 'member' ? { kind: 'member', user: f.beneficiary } : kind === 'destination' ? { kind: 'destination', destination: f.destination } : { kind: 'wallet' }, autoTransfer: kind !== 'destination' && auto });
    if (type === 'harambee') Object.assign(body, { purpose: f.purpose, target: toInt(f.target), days: Number(f.days), mode: f.mode, ...to(f.beneficiaryKind, f.auto) });
    if (type === 'chama') Object.assign(body, { amount: toInt(f.amount), frequency: f.frequency, orderMethod: f.orderMethod, members: people });
    if (type === 'bill') Object.assign(body, { total, participants: people, ...to(f.billTo, f.billAuto) });
    run(() => gf().createItem(finance.conversationId, body));
  }

  return (
    <Modal title={`Start a ${ITEM_LABEL[type].toLowerCase()}`} onClose={onClose} className="gm-modal">
      <div className="money-form">
        <div className="segmented">
          {Object.entries(ITEM_LABEL).map(([k, l]) => (
            <button key={k} type="button" className={type === k ? 'active' : ''} onClick={() => setType(k)}>
              {l}
            </button>
          ))}
        </div>
        <Field label={type === 'chama' ? 'Name' : 'Title'} hint="3 to 50 characters">
          <input value={f.title} maxLength={50} onChange={set('title')} />
        </Field>
        {type === 'harambee' && (
          <>
            <Field label="Purpose">
              <textarea rows={2} maxLength={300} value={f.purpose} onChange={set('purpose')} />
            </Field>
            <Field label="Target (KES)" hint="KES 1,000 to 10,000,000">
              <input inputMode="numeric" value={f.target} onChange={(e) => set('target')(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <Field label={`Deadline: in ${f.days} day${f.days == 1 ? '' : 's'}`}>
              <input type="range" min={1} max={90} value={f.days} onChange={set('days')} />
            </Field>
            <div className="segmented">
              {[
                ['keep', 'Keep what’s raised'],
                ['all_or_nothing', 'All or nothing'],
              ].map(([k, l]) => (
                <button key={k} type="button" className={f.mode === k ? 'active' : ''} onClick={() => set('mode')(k)}>
                  {l}
                </button>
              ))}
            </div>
            <p className="hint">{f.mode === 'keep' ? 'Whatever is raised goes where you choose below.' : 'If the target is missed, everyone is refunded.'}</p>
            <PayToPicker finance={finance} kind={f.beneficiaryKind} onKind={set('beneficiaryKind')} auto={f.auto} onAuto={set('auto')} f={f} set={set} />
          </>
        )}
        {type === 'chama' && (
          <>
            <Field label="Each member pays (KES)" hint="At least KES 100 a round">
              <input inputMode="numeric" value={f.amount} onChange={(e) => set('amount')(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <div className="segmented">
              {['weekly', 'monthly'].map((k) => (
                <button key={k} type="button" className={f.frequency === k ? 'active' : ''} onClick={() => set('frequency')(k)}>
                  {k[0].toUpperCase() + k.slice(1)}
                </button>
              ))}
            </div>
            <div className="segmented">
              {[
                ['fixed', 'Fixed order'],
                ['random', 'Random draw'],
              ].map(([k, l]) => (
                <button key={k} type="button" className={f.orderMethod === k ? 'active' : ''} onClick={() => set('orderMethod')(k)}>
                  {l}
                </button>
              ))}
            </div>
            <p className="gm-q">Members ({people.length}; at least 3; each must accept){f.orderMethod === 'fixed' ? ' · payout order is the order you tick them' : ''}</p>
          </>
        )}
        {type === 'bill' && (
          <>
            <Field label="Total (KES)">
              <input inputMode="numeric" value={f.total} onChange={(e) => set('total')(e.target.value.replace(/\D/g, ''))} />
            </Field>
            <PayToPicker finance={finance} kind={f.billTo} onKind={set('billTo')} auto={f.billAuto} onAuto={set('billAuto')} f={f} set={set} bill />
            <p className="gm-q">Who shares it{total && people.length ? ` · ${formatKes(share)} each${share * people.length !== total ? ` (rounded up)` : ''}` : ''}</p>
          </>
        )}
        {type !== 'harambee' && <MemberPick members={finance.members} multiple value={people} onChange={setPeople} />}
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || f.title.trim().length < 3 || (type !== 'chama' && (type === 'harambee' ? f.beneficiaryKind : f.billTo) === 'member' && !f.beneficiary)} onClick={submit}>
          {busy ? 'Starting…' : `Start ${ITEM_LABEL[type].toLowerCase()}`}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- contribute (8)

export function ContributeDialog({ finance, item, onClose }) {
  const wallet = useWallet((s) => s.wallet);
  // (sharedMode: paying towards a bill's shared balance, any amount up to it)
  const fixed = item.type === 'chama' ? item.amount : item.type === 'bill' && !item.sharedMode ? item.share : null;
  const [amount, setAmount] = useState(fixed ? String(fixed) : '');
  const [source, setSource] = useState('wallet');
  const [phone, setPhone] = useState(wallet?.phone || '');
  const [visibility, setVisibility] = useState('public');
  const [pin, setPin] = useState('');
  const [sent, setSent] = useState(null);
  const key = useRef(gf().newKey());
  const { busy, error, run } = useAction();
  const amt = toInt(amount);
  useEffect(() => {
    if (!wallet) useWallet.getState().load().catch(() => {});
  }, [wallet]);

  if (wallet && !wallet.optedIn) {
    return (
      <Modal title="Contribute" onClose={onClose}>
        <div className="money-result">
          <p>Turn on payments to contribute. You don’t need anything else.</p>
          <button
            className="btn btn-primary"
            onClick={() => {
              onClose();
              useUI.getState().openPanel('wallet');
            }}
          >
            Turn on payments
          </button>
        </div>
      </Modal>
    );
  }

  async function pay(proof) {
    const r = await run(() => gf().contribute(item.id, { amount: amt, source, phone, visibility, pin: proof || pin, ...(item.sharedMode && { toShared: true }) }, key.current));
    if (!r) {
      setPin('');
      return;
    }
    useWallet.getState().refresh();
    if (r.status === 'pending') setSent(r.message || 'Check your phone and enter your M-Pesa PIN');
    else {
      toast(`Paid ${formatKes(amt)} to ${item.type === 'wallet' ? 'the group wallet' : item.title}`);
      gf().load(finance.conversationId).catch(() => {});
      onClose();
    }
  }

  const verb = item.type === 'chama' ? `Pay round ${item.round}` : item.sharedMode ? 'Pay towards the shared balance' : item.type === 'bill' ? 'Pay your share' : 'Contribute';
  const goesTo = item.type === 'wallet' ? 'the group wallet' : item.type === 'chama' ? `this round’s receiver (${item.recipient?.name || 'in the payout order'}), paid by the treasurer with approvals` : item.payTo;
  return (
    <Modal title={item.type === 'wallet' ? 'Send to the group wallet' : `${verb}: ${item.title}`} onClose={onClose}>
      {sent ? (
        <div className="money-result">
          <Smartphone size={40} />
          <p>{sent}</p>
          <p className="hint">It shows in the group as soon as M-Pesa confirms.</p>
          <button className="btn btn-primary" onClick={onClose}>
            Done
          </button>
        </div>
      ) : (
        <div className="money-form">
          {fixed ? (
            <div className="money-confirm">
              <strong className="money-big">{formatKes(fixed)}</strong>
              <span className="hint">free</span>
            </div>
          ) : (
            <Field label="Amount (KES)">
              <input className="money-amount" inputMode="numeric" value={amount} placeholder="0" autoFocus onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
            </Field>
          )}
          {goesTo && (
            <p className="gm-payto">
              Goes to {goesTo}
            </p>
          )}
          {finance.limit?.limited && (
            <p className={amt > finance.limit.room ? 'form-error' : 'hint'}>
              {finance.limit.room > 0
                ? `This group can take ${formatKes(finance.limit.room)} more for now (up to ${formatKes(finance.limit.cap)} until its money roles are ID-verified).`
                : `This group is full for now: up to ${formatKes(finance.limit.cap)} until its money roles are ID-verified.`}
            </p>
          )}
          <div className="segmented">
            {[
              ['wallet', `Wallet (${formatKes(wallet?.balance)})`],
              ['mpesa', 'M-Pesa'],
            ].map(([k, l]) => (
              <button key={k} type="button" className={source === k ? 'active' : ''} onClick={() => setSource(k)}>
                {l}
              </button>
            ))}
          </div>
          {source === 'mpesa' && (
            <Field label="M-Pesa number to pay from">
              <input inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} />
            </Field>
          )}
          {(item.type === 'harambee' || item.type === 'wallet') && (
            <>
              <p className="gm-q">Your name is shown in the chat. Optionally:</p>
              <div className="gm-vis">
                {[
                  ['admin_only', 'Only admin knows', 'Only the admin in charge sees your name'],
                  ['anonymous', 'Anonymous', 'Nobody in the group sees your name'],
                ].map(([k, l, sub]) => (
                  <button key={k} type="button" className={`chip ${visibility === k ? 'active' : ''}`} title={sub} onClick={() => setVisibility((v) => (v === k ? 'public' : k))}>
                    {l}
                  </button>
                ))}
              </div>
              {visibility !== 'public' && <p className="hint">Members see “Someone has contributed”. ChatApp still keeps your identity on record, as the law requires.</p>}
            </>
          )}
          {source === 'wallet' && <PinInput value={pin} onChange={setPin} onEnter={() => pay()} onFingerprint={amt > 0 ? pay : undefined} fingerprintTitle={`Pay ${formatKes(amt)} to ${item.title}`} />}
          {source === 'wallet' && wallet && amt > wallet.balance && <p className="form-error">That’s more than your wallet balance. Top up, or pay with M-Pesa.</p>}
          {error && <p className="form-error">{error}</p>}
          <button className="btn btn-primary" disabled={busy || !amt || (finance.limit?.limited && amt > finance.limit.room) || (source === 'wallet' && pin.length !== 6)} onClick={() => pay()}>
            {busy ? 'Paying…' : source === 'mpesa' ? `Send M-Pesa prompt for ${formatKes(amt)}` : `Pay ${formatKes(amt)}`}
          </button>
        </div>
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- terminate (7.3)

export function TerminateDialog({ finance, item, onClose }) {
  const { options } = useGroupFinance();
  const [reason, setReason] = useState('');
  const [explanation, setExplanation] = useState('');
  const [pin, setPin] = useState('');
  const { busy, error, run } = useAction(() => {
    toast(`${item.title} terminated`);
    onClose();
  });
  useEffect(() => {
    gf().loadOptions().catch(() => {});
  }, []);
  const reasons = Object.entries(options?.terminationReasons || {}).filter(([k]) => k !== 'target_missed');
  return (
    <Modal title={`Terminate ${item.title}`} onClose={onClose}>
      <div className="money-form">
        <p className="hint">
          New contributions stop at once and every member sees the reason.{' '}
          {item.balance ? (reason === 'goal_achieved' ? `${formatKes(item.balance)} stays in the pot for the beneficiary.` : `${formatKes(item.balance)} is refunded to the people who paid after 24 hours (a dispute stops it).`) : ''}
        </p>
        {reasons.map(([k, l]) => (
          <label key={k} className={`admin-option ${reason === k ? 'active' : ''}`}>
            <input type="radio" checked={reason === k} onChange={() => setReason(k)} />
            <span>
              <strong>{l}</strong>
            </span>
          </label>
        ))}
        <Field label={reason === 'other' ? 'Explanation (at least 10 characters)' : 'Explanation (optional)'}>
          <textarea rows={2} maxLength={300} value={explanation} onChange={(e) => setExplanation(e.target.value)} />
        </Field>
        <PinInput value={pin} onChange={setPin} onFingerprint={reason && (reason !== 'other' || explanation.trim().length >= 10) ? (proof) => run(() => gf().terminate(item.id, { reason, explanation, pin: proof })) : undefined} fingerprintTitle={`Terminate ${item.title}`} />
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-danger" disabled={busy || !reason || pin.length !== 6 || (reason === 'other' && explanation.trim().length < 10)} onClick={() => run(() => gf().terminate(item.id, { reason, explanation, pin }))}>
          {busy ? 'Terminating…' : 'Terminate'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- withdrawal request (9.2, 12.6)

export function WithdrawalForm({ finance, onClose }) {
  const wallet = useWallet((s) => s.wallet);
  const withMoney = [...(finance.wallet?.balance > 0 ? [finance.wallet] : []), ...finance.items.filter((i) => i.balance > 0)];
  const [item, setItem] = useState(withMoney[0]?.id || '');
  const [kind, setKind] = useState('member');
  const [member, setMember] = useState('');
  const [dest, setDest] = useState(finance.destinations[0]?.id || 'new');
  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [doc, setDoc] = useState(null);
  const key = useRef(gf().newKey());
  const { busy, error, run } = useAction(() => {
    toast('Sent for approval');
    onClose();
  });
  const amt = toInt(amount);
  const sel = withMoney.find((i) => i.id === item);
  const fee = kind === 'mpesa' ? withdrawalFee(amt, wallet?.fees) : 0;
  useEffect(() => {
    if (!wallet) useWallet.getState().load().catch(() => {});
  }, [wallet]);

  function submit() {
    const destination = kind === 'member' ? { kind, user: member } : dest === 'new' ? { kind, phone: newPhone, name: newName } : { kind, id: dest };
    run(() => gf().requestWithdrawal(finance.conversationId, { item, amount: amt, reason, destination, document: doc?.id }, key.current));
  }

  return (
    <Modal title="Request a withdrawal" onClose={onClose} className="gm-modal">
      <div className="money-form">
        {finance.withdrawalBlockers.length > 0 && <p className="form-error">{finance.withdrawalBlockers.join(' · ')}</p>}
        <Field label="From">
          <select value={item} onChange={(e) => setItem(e.target.value)}>
            {withMoney.map((i) => (
              <option key={i.id} value={i.id}>
                {i.type === 'wallet' ? 'Group wallet' : `${SOURCE_LABEL[i.type]}: ${i.title}`} · {formatKes(i.balance)}
              </option>
            ))}
          </select>
        </Field>
        <div className="segmented">
          {[
            ['member', 'To a member’s wallet (free)'],
            ['mpesa', 'To M-Pesa'],
          ].map(([k, l]) => (
            <button key={k} type="button" className={kind === k ? 'active' : ''} onClick={() => setKind(k)}>
              {l}
            </button>
          ))}
        </div>
        {kind === 'member' ? (
          <MemberPick members={finance.members} value={member} onChange={setMember} />
        ) : (
          <>
            <select value={dest} onChange={(e) => setDest(e.target.value)}>
              {finance.destinations.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.label ? `${d.label} · ` : ''}
                  {d.accountName} ({d.phone})
                </option>
              ))}
              <option value="new">A new number (waits 24 hours after approval)</option>
            </select>
            {dest === 'new' && (
              <div className="gm-dest">
                <input inputMode="tel" placeholder="07…" value={newPhone} onChange={(e) => setNewPhone(e.target.value)} />
                <input placeholder="Registered name" value={newName} onChange={(e) => setNewName(e.target.value)} />
              </div>
            )}
          </>
        )}
        <Field label="Amount (KES)" hint={fee ? `ChatApp fee ${formatKes(fee)} (money leaving ChatApp) · ${formatKes(amt + fee)} leaves the pot` : kind === 'mpesa' && amt ? 'No fee below KES 100' : ''}>
          <input className="money-amount" inputMode="numeric" value={amount} placeholder="0" onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Reason (shown to members)" hint={`${reason.trim().length}/200 · at least 10`}>
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {amt > finance.limits.documentAbove && <DocPicker label="Supporting document (invoice, receipt or letter)" purpose="withdrawal" value={doc} onChange={setDoc} />}
        {sel && amt + fee > sel.balance && <p className="form-error">That’s more than {sel.title} holds.</p>}
        {finance.payoutsLimited && (
          <p className={amt + fee > finance.unverifiedCap ? 'form-error' : 'hint'}>
            Not every approver is ID-verified yet, so one payout can be at most {formatKes(finance.unverifiedCap)} (including any fee).
          </p>
        )}
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || !item || !amt || reason.trim().length < 10 || (kind === 'member' && !member) || (sel && amt + fee > sel.balance) || (finance.payoutsLimited && amt + fee > finance.unverifiedCap)} onClick={submit}>
          {busy ? 'Sending…' : 'Send for approval'}
        </button>
        <p className="hint">The {finance.leadTitle} admin and every signatory are asked at the same time and can approve in any order. It’s paid as soon as the last one approves.</p>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- move to the group wallet

/** The treasurer or the admin in charge asks to move a harambee's or bill's money into the group wallet; the other agrees. */
export function MoveDialog({ finance, item, onClose }) {
  const [amount, setAmount] = useState(String(item.balance));
  const [reason, setReason] = useState('');
  const { busy, error, run } = useAction(() => {
    toast(`Asked ${other} to agree`);
    onClose();
  });
  const amt = toInt(amount);
  const iAmTreasurer = finance.me.role === 'treasurer';
  const other = iAmTreasurer ? `the ${finance.leadTitle} admin (${finance.officiatingAdmin?.name})` : `the treasurer (${finance.treasurer?.name})`;
  return (
    <Modal title={`Move ${item.title} to the group wallet`} onClose={onClose}>
      <div className="money-form">
        <p className="hint">
          {item.beneficiary && item.beneficiary.kind !== 'wallet' ? `It was set to go to ${item.beneficiary.name}. ` : ''}
          The money stays in the group, so only you and {other} decide: signatories aren’t needed and there’s no fee.
          {item.status === 'active' ? ' Anything paid to it afterwards goes to the group wallet too.' : ''}
        </p>
        <Field label="Amount (KES)" hint={`${item.title} holds ${formatKes(item.balance)}`}>
          <input className="money-amount" inputMode="numeric" value={amount} onChange={(e) => setAmount(e.target.value.replace(/\D/g, ''))} />
        </Field>
        <Field label="Why (optional, shown to members)">
          <input value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {amt > item.balance && <p className="form-error">That’s more than {item.title} holds.</p>}
        {error && <p className="form-error">{error}</p>}
        <button className="btn btn-primary" disabled={busy || !amt || amt > item.balance} onClick={() => run(() => gf().moveToWallet(finance.conversationId, { item: item.id, amount: amt, reason }))}>
          {busy ? 'Sending…' : `Ask ${iAmTreasurer ? 'the admin' : 'the treasurer'} to agree`}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- approve or reject (MNY-09)

export function DecideDialog({ withdrawal: w, decision, onClose }) {
  const [pin, setPin] = useState('');
  const { busy, error, run } = useAction(() => {
    toast(decision === 'approve' ? 'Approved' : 'Rejected');
    onClose();
  });
  return (
    <Modal title={w.move ? (decision === 'approve' ? 'Agree to the move' : 'Don’t agree to the move') : decision === 'approve' ? 'Approve withdrawal' : 'Reject withdrawal'} onClose={onClose}>
      <div className="money-form">
        <div className="money-confirm">
          <strong className="money-big">{formatKes(w.amount)}</strong>
          <span className="hint">to</span>
          <strong>
            {w.destination.name}
            {w.destination.phone ? ` (${w.destination.phone})` : ''}
          </strong>
          <span className="money-note">“{w.reason}”</span>
          <span className="hint">Requested by {w.requestedBy.name}</span>
        </div>
        <PinInput value={pin} onChange={setPin} autoFocus autoPrompt onEnter={() => run(() => gf().decideWithdrawal(w.id, decision, pin))} onFingerprint={(proof) => run(() => gf().decideWithdrawal(w.id, decision, proof))} fingerprintTitle={decision === 'approve' ? `Approve ${formatKes(w.amount)}` : 'Reject withdrawal'} />
        {error && <p className="form-error">{error}</p>}
        <button className={`btn ${decision === 'approve' ? 'btn-primary' : 'btn-danger'}`} disabled={busy || pin.length !== 6} onClick={() => run(() => gf().decideWithdrawal(w.id, decision, pin))}>
          {busy ? '…' : decision === 'approve' ? 'Approve' : 'Reject'}
        </button>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------- dispute (11, 12.8)

export function DisputeForm({ finance, onClose }) {
  const { options } = useGroupFinance();
  const [type, setType] = useState('');
  const [item, setItem] = useState('');
  const [description, setDescription] = useState('');
  const [outcome, setOutcome] = useState('');
  const [docs, setDocs] = useState([]);
  const [declaration, setDeclaration] = useState(false);
  const { busy, error, run } = useAction(() => {
    toast('Dispute sent to the ChatApp team');
    onClose();
  });
  useEffect(() => {
    gf().loadOptions().catch(() => {});
  }, []);
  return (
    <Modal title="Raise a dispute" onClose={onClose} className="gm-modal">
      <div className="money-form">
        <p className="hint">Withdrawals stop for the whole group until the ChatApp team decides (they aim to answer within 48 hours). Contributions still work.</p>
        <Field label="What is it about?">
          <select value={type} onChange={(e) => setType(e.target.value)}>
            <option value="">Choose…</option>
            {Object.entries(options?.disputeTypes || {}).map(([k, l]) => (
              <option key={k} value={k}>
                {l}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Related item (optional)">
          <select value={item} onChange={(e) => setItem(e.target.value)}>
            <option value="">None</option>
            {finance.items.map((i) => (
              <option key={i.id} value={i.id}>
                {ITEM_LABEL[i.type]}: {i.title}
              </option>
            ))}
          </select>
        </Field>
        <Field label="What happened, when, and who was involved" hint={`${description.trim().length}/1000 · at least 20`}>
          <textarea rows={4} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <Field label="What you’d like to happen (optional)">
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            <option value="">—</option>
            {['Freeze', 'Refund', 'Change officiating admin', 'Change treasurer', 'Other'].map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        </Field>
        {docs.map((d) => (
          <p key={d.id} className="hint">
            <CheckCircle2 size={14} /> {d.name}
          </p>
        ))}
        {docs.length < 5 && <DocPicker label="Add evidence (optional)" purpose="dispute" value={null} onChange={(d) => setDocs((l) => [...l, d])} />}
        <label className="optin-consent">
          <input type="checkbox" checked={declaration} onChange={(e) => setDeclaration(e.target.checked)} />
          <span>I confirm this information is true to the best of my knowledge.</span>
        </label>
        {error && <p className="form-error">{error}</p>}
        <button
          className="btn btn-primary"
          disabled={busy || !type || description.trim().length < 20 || !declaration}
          onClick={() => run(() => gf().raiseDispute(finance.conversationId, { type, item: item || undefined, description, requestedOutcome: outcome, documents: docs.map((d) => d.id), declaration }))}
        >
          {busy ? 'Sending…' : 'Raise dispute'}
        </button>
      </div>
    </Modal>
  );
}
