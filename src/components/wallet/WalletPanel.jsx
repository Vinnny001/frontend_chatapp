import { useEffect, useState } from 'react';
import { ArrowDownLeft, ArrowUpRight, ChevronRight, Eye, EyeOff, FileSpreadsheet, FileText, Fingerprint, KeyRound, Lock, Phone, Plus, Send, ShieldCheck, Wallet as WalletIcon } from 'lucide-react';
import { VerificationForm } from '../groups/GroupForms.jsx';
import { useGroupFinance } from '../../store/groupFinance.js';
import SidePanel from '../sidebar/SidePanel.jsx';
import OptInFlow from './OptInFlow.jsx';
import LegalPage, { LEGAL_TITLES } from './LegalPage.jsx';
import StatementDialog from './StatementDialog.jsx';
import LeftGroups from '../groups/LeftGroups.jsx';
import { ChangePinDialog, DestinationDialog, FingerprintDialog, TopUpDialog, WithdrawDialog } from './MoneyDialogs.jsx';
import { biometricStatus, disableBiometric, localKeyId } from '../../lib/biometric.js';
import { useAuth } from '../../store/auth.js';
import { toast } from '../../store/ui.js';
import { formatKes, useWallet } from '../../store/wallet.js';
import { useUI } from '../../store/ui.js';
import { useChat } from '../../store/chat.js';
import { formatListTime } from '../../lib/format.js';

const KIND = { topup: 'Top-up', send: 'Sent', withdrawal: 'Withdrawal', contribution: 'Group contribution', group_send: 'From a group', group_refund: 'Group refund' };
const ACTIVITY_PREVIEW = 5;
const STATUS = { pending: 'Waiting for M-Pesa', processing: 'On its way', failed: 'Failed', review: 'Being checked' };

function TxnRow({ t, hide }) {
  const incoming = t.direction === 'in';
  const title =
    t.kind === 'send' ? (incoming ? `From ${t.counterparty?.name || 'someone'}` : `To ${t.counterparty?.name || 'someone'}`) : t.kind === 'topup' ? `Top-up from ${t.phone || 'M-Pesa'}` : t.kind === 'contribution' ? `To a group${t.phone ? ' (M-Pesa)' : ''}` : t.kind === 'group_send' ? 'Paid from a group pot' : t.kind === 'group_refund' ? t.note || 'Group refund' : `Withdrawal to ${t.phone}`;
  return (
    <button
      type="button"
      className={`txn-row ${t.status}`}
      onClick={() => {
        if (t.conversationId || t.groupId) {
          useChat.getState().openConversation(t.conversationId || t.groupId);
          useUI.getState().closePanel();
        }
      }}
    >
      <span className={`txn-icon ${incoming ? 'in' : 'out'}`}>{incoming ? <ArrowDownLeft size={18} /> : <ArrowUpRight size={18} />}</span>
      <span className="txn-main">
        <strong>{title}</strong>
        <small>
          {KIND[t.kind]} · {formatListTime(t.createdAt)}
          {t.note ? ` · ${t.note}` : ''}
          {t.fee ? ` · fee ${formatKes(t.fee)}` : ''}
          {STATUS[t.status] ? ` · ${STATUS[t.status]}` : ''}
          {t.status === 'failed' && t.resultDesc ? `: ${t.resultDesc}` : ''}
        </small>
      </span>
      <span className={`txn-amount ${incoming ? 'in' : ''} ${t.status === 'failed' ? 'failed' : ''} ${hide ? 'money-hidden' : ''}`} aria-label={hide ? 'Amount hidden' : undefined}>
        {incoming ? '+' : '−'}
        {formatKes(t.total ?? t.amount)}
      </span>
    </button>
  );
}

/** Menu → Wallet: turn on payments, the balance, top up / withdraw, history and settings. */
export default function WalletPanel() {
  const { wallet, transactions, hasMore, hideAmounts } = useWallet();
  const [view, setView] = useState('main'); // main | optin | legal:<type>
  const [dialog, setDialog] = useState(null); // topup | withdraw | pin | number
  const [error, setError] = useState('');
  const [allActivity, setAllActivity] = useState(false); // Activity shows the last 5 until “View more”
  const verification = useGroupFinance((s) => s.verification);
  const userId = useAuth((s) => s.user?.id);
  const [bio, setBio] = useState(null); // { available, reason }
  useEffect(() => {
    biometricStatus().then(setBio);
  }, []);

  useEffect(() => {
    useWallet
      .getState()
      .load()
      .then((w) => w.optedIn && (useGroupFinance.getState().loadVerification().catch(() => {}), useWallet.getState().loadTransactions()))
      .catch((e) => setError(e.message));
  }, []);

  if (view.startsWith('legal:')) {
    return (
      <SidePanel title="Wallet" onBack={() => setView('main')}>
        <LegalPage type={view.slice(6)} onBack={() => setView('main')} />
      </SidePanel>
    );
  }

  if (!wallet) {
    return (
      <SidePanel title="Wallet">
        {error ? <p className="form-error">{error}</p> : <p className="panel-empty">Loading…</p>}
      </SidePanel>
    );
  }

  // (The flow stays on screen through its last step, "Payments are on", after the wallet exists.)
  if (!wallet.optedIn || view === 'optin') {
    return (
      <SidePanel title="Wallet">
        {view === 'optin' ? (
          <OptInFlow wallet={wallet} onCancel={() => setView('main')} onDone={() => setView('main')} />
        ) : (
          <div className="wallet-off">
            <WalletIcon size={48} className="optin-icon" />
            <h3>Payments are off</h3>
            <p className="hint">Turn on payments to top up with M-Pesa, send money to anyone on ChatApp for free, and withdraw to M-Pesa.</p>
            <button className="btn btn-primary" onClick={() => setView('optin')}>
              Turn on payments
            </button>
            <LeftGroups />
          </div>
        )}
      </SidePanel>
    );
  }

  const d = wallet.destination;
  const numberState = !d ? 'Not set yet · tap to set' : d.holdUntil ? `${d.phone} · usable from ${new Date(d.holdUntil).toLocaleString()}` : d.phone;
  return (
    <SidePanel title="Wallet">
      <div className="wallet">
        <section className="wallet-card">
          <span className="wallet-card-label">
            Balance
            <button className="wallet-eye" onClick={() => useWallet.getState().toggleHideAmounts()} aria-label={hideAmounts ? 'Show amounts' : 'Hide amounts'} title={hideAmounts ? 'Show amounts' : 'Hide amounts'}>
              {hideAmounts ? <EyeOff size={18} /> : <Eye size={18} />}
            </button>
          </span>
          <strong className={`wallet-balance ${hideAmounts ? 'money-hidden' : ''}`} aria-label={hideAmounts ? 'Balance hidden' : undefined}>
            {formatKes(wallet.balance)}
          </strong>
          <span className="wallet-card-name">{wallet.fullName}</span>
          <div className="wallet-actions">
            <button className="wallet-action" onClick={() => setDialog('topup')}>
              <Plus size={20} />
              Top up
            </button>
            <button className="wallet-action" onClick={() => useUI.getState().closePanel()} title="Open a chat and tap KES to send">
              <Send size={20} />
              Send
            </button>
            <button className="wallet-action" onClick={() => setDialog('withdraw')}>
              <ArrowUpRight size={20} />
              Withdraw
            </button>
          </div>
        </section>
        <p className="hint wallet-tip">To send money, open a chat and tap the gold KES button. Sending to anyone on ChatApp is free.</p>
        {wallet.pinLockedUntil && <p className="form-error">Too many wrong PINs: money actions are locked until {new Date(wallet.pinLockedUntil).toLocaleTimeString()}.</p>}

        <h3 className="section-label">Activity</h3>
        <div className="txn-list">
          {transactions === null && <p className="panel-empty">Loading…</p>}
          {transactions?.length === 0 && <p className="panel-empty">No transactions yet. Top up to get started.</p>}
          {(allActivity ? transactions : transactions?.slice(0, ACTIVITY_PREVIEW))?.map((t) => (
            <TxnRow key={t.id} t={t} hide={hideAmounts} />
          ))}
          {!allActivity && (transactions?.length > ACTIVITY_PREVIEW || (transactions?.length === ACTIVITY_PREVIEW && hasMore)) && (
            <button className="btn btn-ghost txn-more" onClick={() => setAllActivity(true)}>
              View more
            </button>
          )}
          {allActivity && hasMore && (
            <button className="btn btn-ghost txn-more" onClick={() => useWallet.getState().loadTransactions({ more: true })}>
              Load older
            </button>
          )}
          {allActivity && transactions?.length > ACTIVITY_PREVIEW && (
            <button className="btn btn-ghost txn-more" onClick={() => setAllActivity(false)}>
              Show less
            </button>
          )}
        </div>

        <button className="wallet-row statement-row" onClick={() => setDialog('statement')}>
          <FileSpreadsheet size={18} />
          <span>
            Statement
            <small>A PDF of your transactions, up to {wallet.limits?.statementMonths || 6} months back: to your chat or email</small>
          </span>
          <ChevronRight size={18} />
        </button>

        <LeftGroups />

        <h3 className="section-label">Security and settings</h3>
        <div className="settings-group wallet-settings">
          <button className="wallet-row" onClick={() => setDialog('number')}>
            <Phone size={18} />
            <span>
              Withdrawal number
              <small>{numberState}</small>
            </span>
            <ChevronRight size={18} />
          </button>
          {(() => {
            const on = !!localKeyId(userId, wallet);
            const state = !bio ? '…' : !bio.available ? (bio.reason === 'none_enrolled' ? 'Add a fingerprint in your phone’s settings first' : 'Not available on this device') : on ? 'On · tap to turn off' : 'Off · tap to turn on';
            return (
              <button
                className="wallet-row"
                disabled={!bio?.available && !on}
                onClick={async () => {
                  if (!on) return setDialog('fingerprint');
                  await disableBiometric(userId);
                  await useWallet.getState().load();
                  toast('Fingerprint is off');
                }}
              >
                <Fingerprint size={18} />
                <span>
                  Fingerprint
                  <small>{state}</small>
                </span>
                <span className={`wallet-switch ${on ? 'on' : ''}`} aria-hidden="true" />
              </button>
            );
          })()}
          <button className="wallet-row" onClick={() => setDialog('pin')}>
            <KeyRound size={18} />
            <span>Change PIN</span>
            <ChevronRight size={18} />
          </button>
          <button className="wallet-row" onClick={() => setDialog('verify')}>
            <ShieldCheck size={18} />
            <span>
              ID verification for group roles
              <small>{{ none: 'Only for officiating admins, treasurers and signatories', submitted: 'Under review', approved: 'Verified · tap to view or edit', rejected: 'Not approved · tap to fix', needs_info: 'More information needed' }[verification?.status || 'none']}</small>
            </span>
            <ChevronRight size={18} />
          </button>
          {Object.entries(LEGAL_TITLES).map(([type, title]) => (
            <button key={type} className="wallet-row" onClick={() => setView(`legal:${type}`)}>
              <FileText size={18} />
              <span>
                {title}
                <small>Accepted version {wallet.consents.find((c) => c.type === type)?.version}</small>
              </span>
              <ChevronRight size={18} />
            </button>
          ))}
          <p className="hint wallet-privacy">
            <Lock size={14} /> Chats are end-to-end encrypted. Payment records are not, so money can be accounted for and disputes resolved.
          </p>
        </div>
      </div>
      {dialog === 'topup' && <TopUpDialog onClose={() => setDialog(null)} />}
      {dialog === 'withdraw' && <WithdrawDialog onClose={() => setDialog(null)} onTopUp={() => setDialog('topup')} onSetNumber={() => setDialog('number')} />}
      {dialog === 'pin' && <ChangePinDialog onClose={() => setDialog(null)} />}
      {dialog === 'number' && <DestinationDialog onClose={() => setDialog(null)} />}
      {dialog === 'verify' && <VerificationForm onClose={() => setDialog(null)} />}
      {dialog === 'statement' && <StatementDialog onClose={() => setDialog(null)} />}
      {dialog === 'fingerprint' && <FingerprintDialog userId={userId} onClose={() => setDialog(null)} />}
    </SidePanel>
  );
}
