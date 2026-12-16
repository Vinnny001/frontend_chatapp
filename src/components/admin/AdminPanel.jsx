import { useCallback, useEffect, useRef, useState } from "react";
import AdminSupport from "./AdminSupport.jsx";
import AdminMoney from "./AdminMoney.jsx";
import AdminGroups, { SendAsChatApp } from "./AdminGroups.jsx";
import { createPortal } from "react-dom";
import {
  ArrowLeft,
  Ban,
  CheckCircle2,
  ChevronRight,
  Clock,
  Download,
  Flag,
  LogOut,
  MailCheck,
  MessageSquareWarning,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  Shield,
  ShieldCheck,
  Smartphone,
  X,
} from "lucide-react";
import { api } from "../../lib/api.js";
import { API_URL } from "../../lib/config.js";
import { formatListTime } from "../../lib/format.js";
import { useAuth } from "../../store/auth.js";
import { onAdminUpdate, useAdmin } from "../../store/admin.js";
import { toast, useUI } from "../../store/ui.js";
import Avatar from "../common/Avatar.jsx";
import Modal from "../common/Modal.jsx";

const REASONS = {
  spam: "Spam",
  scam: "Scam or fraud",
  harassment: "Harassment",
  inappropriate: "Inappropriate",
  impersonation: "Impersonation",
  other: "Other",
};
const OUTCOME = {
  dismissed: "Dismissed",
  handled: "Handled",
  warned: "Warned",
  suspended: "Suspended",
  disabled: "Disabled",
};
const LOG_LABEL = {
  "report.dismissed": "dismissed a report about",
  "report.handled": "marked a report handled about",
  "report.warned": "warned",
  "report.suspended": "suspended (report)",
  "report.disabled": "disabled (report)",
  "report.actioned": "handled a report about",
  "report.reopened": "reopened a report about",
  "user.suspended": "suspended",
  "user.disabled": "disabled",
  "user.enabled": "enabled",
  "user.signedOut": "signed out everywhere",
  "user.emailConfirmed": "confirmed the email of",
  "user.messaged": "messaged",
  "money.commissionWithdrawn": "withdrew ChatApp commission",
  "money.settings": "changed fees and limits",
  "money.ledgerChecked": "checked the ledger",
  "money.payoutChecked": "asked M-Pesa about a payout for",
  "money.payoutConfirmed": "confirmed a payout as paid for",
  "money.payoutRefunded": "refunded a payout for",
};
const until = (d) =>
  new Date(d).toLocaleString(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  });

/** One number with a label (stat tile); tappable when it leads somewhere. */
function Stat({ label, value, sub, tone, onClick }) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      className={`admin-stat ${tone || ""} ${onClick ? "link" : ""}`}
      {...(onClick && { type: "button", onClick })}
    >
      <span className="admin-stat-label">{label}</span>
      <strong className="admin-stat-value">{value ?? "–"}</strong>
      {sub && <span className="admin-stat-sub">{sub}</span>}
    </Tag>
  );
}

/** Daily counts for the last 14 days: one series, thin bars, value on hover, latest labelled. */
function DailyBars({ title, series }) {
  const max = Math.max(1, ...series.map((d) => d.count));
  const total = series.reduce((n, d) => n + d.count, 0);
  const label = (d) =>
    new Date(d.day).toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
    });
  const last = series[series.length - 1];
  return (
    <figure className="admin-chart">
      <figcaption>
        <span>{title}</span>
        <span className="admin-chart-total">{total} in 14 days</span>
      </figcaption>
      <div
        className="admin-bars"
        role="img"
        aria-label={`${title}: ${series
          .map((d) => `${label(d)} ${d.count}`)
          .join(", ")}`}
      >
        {series.map((d) => (
          <div
            key={d.day}
            className="admin-bar-slot"
            data-tip={`${label(d)}: ${d.count}`}
          >
            <div
              className="admin-bar"
              style={{ height: `${(d.count / max) * 100}%` }}
            />
          </div>
        ))}
      </div>
      <div className="admin-axis">
        <span>{label(series[0])}</span>
        <span>
          Today: <strong>{last.count}</strong>
        </span>
      </div>
    </figure>
  );
}

function Overview({ go }) {
  const [s, setS] = useState(null);
  const load = () =>
    api("/api/admin/stats").then(setS, (e) => toast(e.message, "error"));
  useEffect(() => {
    load();
    return onAdminUpdate(load);
  }, []);
  if (!s) return <p className="panel-empty">Loading…</p>;
  return (
    <div className="admin-overview">
      {(s.reports.open > 0 || s.support.open > 0) && (
        <div className="admin-todo">
          <strong>Needs your attention</strong>
          {s.reports.open > 0 && (
            <button className="admin-todo-item" onClick={() => go("reports")}>
              <Flag size={18} /> {s.reports.open} open report
              {s.reports.open === 1 ? "" : "s"} <ChevronRight size={16} />
            </button>
          )}
          {s.support.open > 0 && (
            <button className="admin-todo-item" onClick={() => go("support")}>
              <MessageSquareWarning size={18} /> {s.support.open} support
              request{s.support.open === 1 ? "" : "s"} waiting{" "}
              <ChevronRight size={16} />
            </button>
          )}
        </div>
      )}
      <div className="admin-stats">
        <Stat
          label="Users"
          value={s.users.total}
          sub={`+${s.users.newWeek} this week · +${s.users.newToday} today`}
          onClick={() => go("users")}
        />
        <Stat
          label="Active today"
          value={s.users.activeToday}
          sub={`${s.users.activeWeek} this week · ${s.users.activeMonth} this month`}
          onClick={() => go("users", { filter: "active" })}
        />
        <Stat
          label="Messages today"
          value={s.messages.today}
          sub={`${s.messages.week} this week`}
        />
        <Stat label="Calls this week" value={s.calls.week} />
        <Stat
          label="Chats"
          value={s.chats.direct + s.chats.groups}
          sub={`${s.chats.groups} group${s.chats.groups === 1 ? "" : "s"}`}
        />
        <Stat
          label="Open reports"
          value={s.reports.open}
          sub={`${s.reports.week} reported this week`}
          tone={s.reports.open ? "alert" : ""}
          onClick={() => go("reports")}
        />
        <Stat
          label="Support waiting"
          value={s.support.open}
          tone={s.support.open ? "alert" : ""}
          onClick={() => go("support")}
        />
        <Stat
          label="Suspended"
          value={s.users.suspended}
          onClick={() => go("users", { filter: "suspended" })}
        />
        <Stat
          label="Disabled"
          value={s.users.disabled}
          onClick={() => go("users", { filter: "disabled" })}
        />
        <Stat
          label="Email not confirmed"
          value={s.users.unverified}
          onClick={() => go("users", { filter: "unverified" })}
        />
        <Stat
          label="Media storage"
          value={s.storage ? `${s.storage.storageMb} MB` : "–"}
          sub={
            s.storage?.creditsUsedPercent != null
              ? `${Math.round(s.storage.creditsUsedPercent)}% of free plan used`
              : undefined
          }
        />
      </div>
      <DailyBars title="New sign-ups per day" series={s.series.signups} />
      <DailyBars title="Messages per day" series={s.series.messages} />
      <DailyBars title="Calls per day" series={s.series.calls} />
      <DailyBars title="Reports per day" series={s.series.reports} />
      <button className="btn btn-ghost" onClick={load}>
        <RefreshCw size={16} /> Refresh
      </button>
    </div>
  );
}

async function downloadCsv() {
  try {
    const res = await fetch(`${API_URL}/api/admin/export/users.csv`, {
      headers: { Authorization: `Bearer ${useAuth.getState().token}` },
    });
    if (!res.ok) throw new Error("Export failed");
    const url = URL.createObjectURL(await res.blob());
    const a = Object.assign(document.createElement("a"), {
      href: url,
      download: `chatapp-users-${new Date().toISOString().slice(0, 10)}.csv`,
    });
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (e) {
    toast(e.message, "error");
  }
}

/** Active / suspended (until when) / disabled, and the other marks. */
function StatusBadges({ u }) {
  return (
    <>
      {u.admin && <span className="admin-badge">admin</span>}
      {u.status === "suspended" && (
        <span
          className="admin-badge alert"
          title={`Until ${until(u.disabledUntil)}`}
        >
          suspended
        </span>
      )}
      {u.status === "disabled" && (
        <span className="admin-badge danger">disabled</span>
      )}
      {u.emailVerified === false && (
        <span className="admin-badge">unconfirmed</span>
      )}
    </>
  );
}

const USER_FILTERS = [
  ["all", "All"],
  ["active", "Active this week"],
  ["reported", "Reported"],
  ["suspended", "Suspended"],
  ["disabled", "Disabled"],
  ["unverified", "Email not confirmed"],
];

function Users({ initialFilter, openUser }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState(initialFilter || "all");
  const [sort, setSort] = useState("createdAt");
  const [data, setData] = useState(null);
  const seq = useRef(0);
  const load = useCallback(
    async (page = 0) => {
      const params = new URLSearchParams({
        q: q.trim(),
        filter,
        sort,
        page: String(page),
      });
      const n = ++seq.current;
      try {
        const d = await api(`/api/admin/users?${params}`);
        if (n !== seq.current) return; // (a newer search/filter answered meanwhile)
        setData((prev) =>
          page && prev ? { ...d, users: [...prev.users, ...d.users] } : d
        );
      } catch (e) {
        toast(e.message, "error");
      }
    },
    [q, filter, sort]
  );
  useEffect(() => {
    const t = setTimeout(() => load(0), 300);
    return () => clearTimeout(t);
  }, [load]);
  useEffect(() => onAdminUpdate(() => load(0)), [load]);

  return (
    <div className="admin-users">
      <div className="admin-toolbar">
        <div className="panel-search shared-search">
          <Search size={16} />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name, @username, email or phone"
          />
        </div>
        <select
          className="admin-select"
          value={sort}
          onChange={(e) => setSort(e.target.value)}
          aria-label="Sort"
        >
          <option value="createdAt">Newest first</option>
          <option value="lastSeen">Recently active</option>
          <option value="name">Name</option>
        </select>
        <button className="btn btn-ghost" onClick={downloadCsv}>
          <Download size={16} /> Export CSV
        </button>
      </div>
      <div className="shared-tabs admin-filter-tabs">
        {USER_FILTERS.map(([id, label]) => (
          <button
            key={id}
            className={filter === id ? "active" : ""}
            onClick={() => setFilter(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {!data && <p className="panel-empty">Loading…</p>}
      {data && (
        <p className="hint">
          {data.total} account{data.total === 1 ? "" : "s"} · tap one for
          details and actions
        </p>
      )}
      <div className="admin-table-wrap">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Email</th>
              <th>Phone</th>
              <th>Joined</th>
              <th>Last seen</th>
              <th>Messages</th>
              <th>Reports</th>
            </tr>
          </thead>
          <tbody>
            {data?.users.map((u) => (
              <tr
                key={u.id}
                className={`clickable ${u.disabled ? "is-disabled" : ""}`}
                onClick={() => openUser(u.id)}
                tabIndex={0}
                onKeyDown={(e) => e.key === "Enter" && openUser(u.id)}
              >
                <td>
                  <strong>{u.name}</strong>
                  {u.username && (
                    <span className="admin-muted"> @{u.username}</span>
                  )}
                  <StatusBadges u={u} />
                </td>
                <td>{u.email}</td>
                <td>{u.phone}</td>
                <td>{formatListTime(u.createdAt)}</td>
                <td>{u.lastSeen ? formatListTime(u.lastSeen) : "–"}</td>
                <td>{u.messages}</td>
                <td>
                  {u.reports ? (
                    <span className="admin-badge alert">{u.reports}</span>
                  ) : (
                    "–"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data?.hasMore && (
        <button className="btn btn-ghost" onClick={() => load(data.page + 1)}>
          Load more
        </button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- reports

/** Ready-made texts (editable) for what the reported person receives. */
function messageFor(action, reason, days) {
  const what =
    {
      spam: "sending spam",
      scam: "scams or fraud",
      harassment: "harassing other people",
      inappropriate: "sharing inappropriate content",
      impersonation: "pretending to be someone else",
      other: "breaking our rules",
    }[reason] || "breaking our rules";
  if (action === "warned")
    return `We received a report about your account for ${what}. Please follow ChatApp’s rules: if it happens again, your account may be suspended.`;
  if (action === "suspended")
    return `Your account has been suspended for ${days} day${
      days === 1 ? "" : "s"
    } after a report for ${what}. You can use ChatApp again when the suspension ends. Reply here if you think this is a mistake.`;
  if (action === "disabled")
    return `Your account has been disabled after a report for ${what}. Reply here if you think this is a mistake.`;
  return "";
}

const DECISIONS = [
  {
    id: "dismissed",
    label: "Dismiss",
    hint: "Nothing against the rules. No action.",
  },
  {
    id: "handled",
    label: "Mark handled",
    hint: "Dealt with another way (e.g. it stopped). No action on the account.",
  },
  {
    id: "warned",
    label: "Warn",
    hint: "They get a warning from ChatApp Support.",
  },
  {
    id: "suspended",
    label: "Suspend",
    hint: "Signed out and blocked for a few days, then it works again.",
  },
  {
    id: "disabled",
    label: "Disable",
    hint: "Signed out and blocked until an admin enables the account.",
  },
];

/** The decision on an open report. */
function DecisionForm({ report, othersOpen, onDone }) {
  const [action, setAction] = useState("dismissed");
  const [days, setDays] = useState(7);
  const [message, setMessage] = useState("");
  const [edited, setEdited] = useState(false);
  const [note, setNote] = useState("");
  const [notifyReporter, setNotifyReporter] = useState(true);
  const [includeOthers, setIncludeOthers] = useState(othersOpen > 0);
  const [busy, setBusy] = useState(false);
  const sendsMessage = ["warned", "suspended", "disabled"].includes(action);
  const deleted = !report.reported; // (the account was deleted: nothing to do to it)

  useEffect(() => {
    if (!edited) setMessage(messageFor(action, report.reason, days));
  }, [action, days, edited, report.reason]);

  async function submit() {
    if (
      action === "disabled" &&
      !window.confirm(
        `Disable ${report.reported?.name}'s account? They are signed out everywhere and can’t sign in until you enable it.`
      )
    )
      return;
    setBusy(true);
    try {
      const { closed } = await api(`/api/admin/reports/${report.id}/resolve`, {
        method: "POST",
        body: {
          action,
          ...(action === "suspended" && { days }),
          ...(sendsMessage && message.trim() && { message: message.trim() }),
          note: note.trim() || undefined,
          notifyReporter,
          includeOthers,
        },
      });
      toast(
        `${OUTCOME[action]}${closed > 1 ? ` · ${closed} reports closed` : ""}${
          notifyReporter ? " · reporter told" : ""
        }`
      );
      onDone();
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="admin-decision">
      <h3>Decision</h3>
      <div
        className="admin-decision-options"
        role="radiogroup"
        aria-label="Decision"
      >
        {DECISIONS.map((d) => (
          <label
            key={d.id}
            className={`admin-option ${action === d.id ? "active" : ""} ${
              d.id === "disabled" || d.id === "suspended" ? "danger" : ""
            }`}
          >
            <input
              type="radio"
              name="decision"
              value={d.id}
              checked={action === d.id}
              onChange={() => setAction(d.id)}
              disabled={deleted && d.id !== "dismissed" && d.id !== "handled"}
            />
            <span>
              <strong>{d.label}</strong>
              <small>{d.hint}</small>
            </span>
          </label>
        ))}
      </div>
      {action === "suspended" && (
        <label className="admin-field">
          <span>For how long</span>
          <select
            className="admin-select"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {[1, 3, 7, 14, 30, 90].map((d) => (
              <option key={d} value={d}>
                {d} day{d === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
      )}
      {sendsMessage && (
        <label className="admin-field">
          <span>
            Message to {report.reported?.name || "them"} (arrives in their Help
            → Support)
          </span>
          <textarea
            rows={4}
            value={message}
            maxLength={2000}
            onChange={(e) => {
              setEdited(true);
              setMessage(e.target.value);
            }}
          />
        </label>
      )}
      <label className="admin-field">
        <span>Note for admins (optional, only admins see it)</span>
        <input
          value={note}
          maxLength={1000}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Why you decided this"
        />
      </label>
      <label className="toggle-row">
        <span>
          Tell the reporter it was reviewed
          <small>
            They get a short “We reviewed your report” message (never what you
            decided about the account).
          </small>
        </span>
        <input
          type="checkbox"
          className="switch"
          checked={notifyReporter}
          onChange={(e) => setNotifyReporter(e.target.checked)}
        />
      </label>
      {othersOpen > 0 && (
        <label className="toggle-row">
          <span>
            Also close the {othersOpen} other open report
            {othersOpen === 1 ? "" : "s"} about this person
            <small>The same decision is recorded on each.</small>
          </span>
          <input
            type="checkbox"
            className="switch"
            checked={includeOthers}
            onChange={(e) => setIncludeOthers(e.target.checked)}
          />
        </label>
      )}
      <div className="admin-actions">
        <button
          className={`btn ${
            action === "disabled" || action === "suspended"
              ? "btn-danger"
              : "btn-primary"
          }`}
          onClick={submit}
          disabled={busy || (action === "warned" && !message.trim())}
        >
          {busy
            ? "Saving…"
            : {
                dismissed: "Dismiss report",
                handled: "Mark handled",
                warned: "Send warning",
                suspended: `Suspend for ${days} day${days === 1 ? "" : "s"}`,
                disabled: "Disable account",
              }[action]}
        </button>
      </div>
    </section>
  );
}

function Evidence({ messages }) {
  if (!messages.length)
    return (
      <p className="admin-muted">
        No messages attached (reported from their profile, or nothing sent in
        that chat).
      </p>
    );
  return (
    <div className="admin-evidence">
      <span className="admin-muted">Their last messages in that chat:</span>
      {messages.map((m, i) => (
        <div key={i} className="admin-evidence-msg">
          {m.text ||
            (m.mediaUrl || m.fromReporter
              ? `[${m.type}]`
              : m.type === "encrypted"
              ? "[encrypted: the reporter’s app couldn’t share it]"
              : "")}
          {m.fromReporter && (
            <span className="admin-badge">
              as shown on the reporter’s phone
            </span>
          )}
          <span className="admin-muted"> · {formatListTime(m.at)}</span>
        </div>
      ))}
    </div>
  );
}

function ReportDetail({ report, onBack, onChanged, openUser }) {
  const [others, setOthers] = useState([]);
  useEffect(() => {
    if (!report.reported?.id) return;
    api(`/api/admin/reports?status=all&user=${report.reported.id}`).then(
      (d) => setOthers(d.reports.filter((r) => r.id !== report.id)),
      () => {}
    );
  }, [report.id, report.reported?.id]);
  const othersOpen = others.filter((r) => r.status === "open").length;

  async function reopen() {
    try {
      await api(`/api/admin/reports/${report.id}/reopen`, { method: "POST" });
      toast("Report reopened");
      onChanged();
    } catch (e) {
      toast(e.message, "error");
    }
  }

  const r = report;
  return (
    <div className="admin-report-detail">
      <button className="btn btn-ghost" onClick={onBack}>
        <ArrowLeft size={16} /> All reports
      </button>
      <article className="admin-report">
        <header>
          <button
            className="admin-person"
            onClick={() => r.reported && openUser(r.reported.id)}
            disabled={!r.reported}
          >
            <Avatar
              name={r.reported?.name || "?"}
              url={r.reported?.avatarUrl}
              size={44}
            />
            <span>
              <strong>{r.reported?.name || "Deleted account"}</strong>
              {r.reported?.username && (
                <span className="admin-muted"> @{r.reported.username}</span>
              )}
              {r.reported && <StatusBadges u={r.reported} />}
              <span className="admin-muted admin-block">
                {[r.reported?.email, r.reported?.phone]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </span>
            {r.reported && <ChevronRight size={18} />}
          </button>
          <span className="admin-badge alert">
            {REASONS[r.reason] || r.reason}
          </span>
        </header>
        <dl className="admin-facts">
          <dt>Reported by</dt>
          <dd>
            {r.reporter ? (
              <button
                className="link-btn"
                onClick={() => openUser(r.reporter.id)}
              >
                {r.reporter.name}
              </button>
            ) : (
              "Deleted account"
            )}
          </dd>
          <dt>When</dt>
          <dd>{until(r.createdAt)}</dd>
          <dt>From</dt>
          <dd>
            {r.chat
              ? r.chat.type === "group"
                ? `the group “${r.chat.name}”`
                : "their one-to-one chat"
              : "their profile"}
          </dd>
          <dt>Times reported</dt>
          <dd>
            {r.timesReported > 1 ? (
              <strong>{r.timesReported} reports about this person</strong>
            ) : (
              "First report"
            )}
          </dd>
        </dl>
        {r.details && <p className="admin-details">“{r.details}”</p>}
        <Evidence messages={r.messages} />
      </article>

      {r.status === "open" ? (
        <DecisionForm report={r} othersOpen={othersOpen} onDone={onChanged} />
      ) : (
        <section className="admin-decision closed">
          <h3>
            <CheckCircle2 size={18} />{" "}
            {OUTCOME[r.resolution?.action] ||
              (r.status === "dismissed" ? "Dismissed" : "Handled")}
            {r.resolution?.days ? ` for ${r.resolution.days} days` : ""}
          </h3>
          <p className="admin-muted">
            {r.reviewedBy ? `By ${r.reviewedBy}` : ""}
            {r.reviewedAt ? ` · ${until(r.reviewedAt)}` : ""}
            {r.resolution?.reporterTold ? " · the reporter was told" : ""}
          </p>
          {r.resolution?.note && (
            <p className="admin-details">Note: {r.resolution.note}</p>
          )}
          <div className="admin-actions">
            <button className="btn btn-ghost" onClick={reopen}>
              <RotateCcw size={16} /> Reopen
            </button>
          </div>
        </section>
      )}

      {others.length > 0 && (
        <section className="admin-history">
          <h3>Other reports about {r.reported?.name}</h3>
          {others.map((o) => (
            <div key={o.id} className="admin-history-row">
              <span className="admin-badge alert">
                {REASONS[o.reason] || o.reason}
              </span>
              <span>{formatListTime(o.createdAt)}</span>
              <span className="admin-muted">
                {o.status === "open"
                  ? "open"
                  : OUTCOME[o.resolution?.action] || o.status}
              </span>
              <span className="admin-muted">
                by {o.reporter?.name || "deleted account"}
              </span>
            </div>
          ))}
        </section>
      )}
    </div>
  );
}

function Reports({ openUser, focusId }) {
  const [status, setStatus] = useState(focusId ? "all" : "open");
  const [reason, setReason] = useState("");
  const [data, setData] = useState(null);
  const [currentId, setCurrentId] = useState(focusId || null);
  const seq = useRef(0);
  const load = useCallback(() => {
    const n = ++seq.current;
    return api(
      `/api/admin/reports?status=${status}${reason ? `&reason=${reason}` : ""}`
    ).then(
      (d) => {
        if (n !== seq.current) return; // (an older list arriving late: e.g. the tab changed)
        setData(d);
        useAdmin.getState().refresh();
      },
      (e) => toast(e.message, "error")
    );
  }, [status, reason]);
  useEffect(() => {
    setData(null);
    load();
    return onAdminUpdate(load);
  }, [load]);

  const current = currentId && data?.reports.find((r) => r.id === currentId);
  if (current) {
    return (
      <ReportDetail
        report={current}
        openUser={openUser}
        onBack={() => setCurrentId(null)}
        onChanged={() => {
          load();
          if (status === "open") setCurrentId(null);
        }}
      />
    );
  }

  const reports = data?.reports;
  return (
    <div className="admin-reports">
      <div className="admin-toolbar">
        <div className="shared-tabs">
          {[
            ["open", `Open${data ? ` (${data.counts.open})` : ""}`],
            ["closed", `Closed${data ? ` (${data.counts.closed})` : ""}`],
            ["all", "All"],
          ].map(([id, label]) => (
            <button
              key={id}
              className={status === id ? "active" : ""}
              onClick={() => setStatus(id)}
            >
              {label}
            </button>
          ))}
        </div>
        <select
          className="admin-select"
          value={reason}
          onChange={(e) => setReason(e.target.value)}
          aria-label="Reason"
        >
          <option value="">Any reason</option>
          {Object.entries(REASONS).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </div>
      {reports === undefined && <p className="panel-empty">Loading…</p>}
      {reports?.length === 0 && (
        <div className="panel-empty big">
          <ShieldCheck size={40} />
          <p>
            {status === "open"
              ? "All caught up: no open reports."
              : "No reports here."}
          </p>
        </div>
      )}
      {reports?.map((r) => (
        <button
          key={r.id}
          className="admin-report-row"
          onClick={() => setCurrentId(r.id)}
        >
          <Avatar
            name={r.reported?.name || "?"}
            url={r.reported?.avatarUrl}
            size={40}
          />
          <span className="admin-report-row-main">
            <span>
              <strong>{r.reported?.name || "Deleted account"}</strong>
              <span className="admin-badge alert">
                {REASONS[r.reason] || r.reason}
              </span>
              {r.timesReported > 1 && (
                <span className="admin-badge danger">{r.timesReported}×</span>
              )}
              {r.reported && <StatusBadges u={r.reported} />}
            </span>
            <span className="admin-muted">
              by {r.reporter?.name || "someone"} · {formatListTime(r.createdAt)}
              {r.details ? ` · “${r.details.slice(0, 80)}”` : ""}
            </span>
          </span>
          <span className="admin-report-row-state">
            {r.status === "open" ? (
              <span className="admin-badge alert">
                <Clock size={12} /> to review
              </span>
            ) : (
              <span className="admin-badge">
                {OUTCOME[r.resolution?.action] || r.status}
              </span>
            )}
            <ChevronRight size={18} />
          </span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- one account

function MessageDialog({ user, onClose }) {
  const [subject, setSubject] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function send() {
    setBusy(true);
    try {
      await api(`/api/admin/users/${user.id}/message`, {
        method: "POST",
        body: { subject, text },
      });
      toast(`Sent to ${user.name} (in their Help → Support)`);
      onClose(true);
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={`Message ${user.name}`}
      onClose={() => onClose(false)}
      footer={
        <button
          className="btn btn-primary"
          onClick={send}
          disabled={busy || subject.trim().length < 3 || !text.trim()}
        >
          <Send size={16} /> Send
        </button>
      }
    >
      <p className="hint">
        It arrives as a message from ChatApp Support in their Help → Support,
        and they can reply.
      </p>
      <label className="admin-field">
        <span>Subject</span>
        <input
          value={subject}
          maxLength={120}
          onChange={(e) => setSubject(e.target.value)}
          autoFocus
        />
      </label>
      <label className="admin-field">
        <span>Message</span>
        <textarea
          rows={5}
          value={text}
          maxLength={4000}
          onChange={(e) => setText(e.target.value)}
        />
      </label>
    </Modal>
  );
}

function AccessDialog({ user, mode, onClose }) {
  const [days, setDays] = useState(7);
  const [reason, setReason] = useState("");
  const [tell, setTell] = useState(true);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setMessage(
      mode === "suspend"
        ? `Your account has been suspended for ${days} day${
            days === 1 ? "" : "s"
          } for breaking ChatApp’s rules. You can use ChatApp again when the suspension ends. Reply here if you think this is a mistake.`
        : mode === "disable"
        ? "Your account has been disabled for breaking ChatApp’s rules. Reply here if you think this is a mistake."
        : "Your account is active again. Please follow ChatApp’s rules."
    );
  }, [mode, days]);
  async function save() {
    setBusy(true);
    try {
      await api(`/api/admin/users/${user.id}/disable`, {
        method: "POST",
        body: {
          disabled: mode !== "enable",
          ...(mode === "suspend" && { days }),
          reason: reason.trim() || undefined,
          ...(tell && message.trim() && { message: message.trim() }),
        },
      });
      toast(
        mode === "enable"
          ? `${user.name} enabled`
          : mode === "suspend"
          ? `${user.name} suspended for ${days} days`
          : `${user.name} disabled`
      );
      onClose(true);
    } catch (e) {
      toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  }
  const title = {
    suspend: `Suspend ${user.name}`,
    disable: `Disable ${user.name}`,
    enable: `Enable ${user.name}`,
  }[mode];
  return (
    <Modal
      title={title}
      onClose={() => onClose(false)}
      footer={
        <button
          className={`btn ${mode === "enable" ? "btn-primary" : "btn-danger"}`}
          onClick={save}
          disabled={busy}
        >
          {mode === "enable"
            ? "Enable account"
            : mode === "suspend"
            ? `Suspend for ${days} day${days === 1 ? "" : "s"}`
            : "Disable account"}
        </button>
      }
    >
      {mode !== "enable" && (
        <p className="hint">
          They are signed out on every device at once and can’t sign in
          {mode === "suspend"
            ? " until the suspension ends"
            : " until an admin enables the account"}
          .
        </p>
      )}
      {mode === "suspend" && (
        <label className="admin-field">
          <span>For how long</span>
          <select
            className="admin-select"
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
          >
            {[1, 3, 7, 14, 30, 90].map((d) => (
              <option key={d} value={d}>
                {d} day{d === 1 ? "" : "s"}
              </option>
            ))}
          </select>
        </label>
      )}
      <label className="admin-field">
        <span>Reason (for the activity log)</span>
        <input
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <label className="toggle-row">
        <span>Tell them (Help → Support message)</span>
        <input
          type="checkbox"
          className="switch"
          checked={tell}
          onChange={(e) => setTell(e.target.checked)}
        />
      </label>
      {tell && (
        <label className="admin-field">
          <span>Message</span>
          <textarea
            rows={4}
            value={message}
            maxLength={2000}
            onChange={(e) => setMessage(e.target.value)}
          />
        </label>
      )}
    </Modal>
  );
}

function UserDetail({ userId, onClose, openReport }) {
  const [u, setU] = useState(null);
  const [dialog, setDialog] = useState(null); // message | suspend | disable | enable
  const load = useCallback(
    () =>
      api(`/api/admin/users/${userId}`).then(
        (d) => setU(d.user),
        (e) => toast(e.message, "error")
      ),
    [userId]
  );
  useEffect(() => {
    load();
  }, [load]);

  async function simple(path, done, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    try {
      await api(`/api/admin/users/${userId}/${path}`, { method: "POST" });
      toast(done);
      load();
    } catch (e) {
      toast(e.message, "error");
    }
  }

  return (
    <Modal title="Account" onClose={onClose} className="admin-user-modal">
      {!u && <p className="panel-empty">Loading…</p>}
      {u && (
        <div className="admin-user">
          <div className="admin-user-head">
            <Avatar name={u.name} url={u.avatarUrl} size={64} />
            <div>
              <h3>
                {u.name}
                <StatusBadges u={u} />
              </h3>
              <div className="admin-muted">
                {[u.username && `@${u.username}`, u.email, u.phone]
                  .filter(Boolean)
                  .join(" · ")}
              </div>
              {u.about && <div className="admin-muted">“{u.about}”</div>}
              {u.status === "suspended" && (
                <div className="admin-warn">
                  Suspended until {until(u.disabledUntil)}
                </div>
              )}
            </div>
          </div>

          {!u.admin && (
            <div className="admin-user-actions">
              <button
                className="btn btn-ghost"
                onClick={() => setDialog("message")}
              >
                <Send size={16} /> Message
              </button>
              <button className="btn btn-ghost" onClick={() => setDialog("chatapp")} title="A chat message from the official ChatApp account">
                <Send size={16} /> Chat as ChatApp
              </button>
              {u.status === "active" ? (
                <>
                  <button
                    className="btn btn-ghost"
                    onClick={() => setDialog("suspend")}
                  >
                    <Clock size={16} /> Suspend
                  </button>
                  <button
                    className="btn btn-ghost danger"
                    onClick={() => setDialog("disable")}
                  >
                    <Ban size={16} /> Disable
                  </button>
                </>
              ) : (
                <button
                  className="btn btn-primary"
                  onClick={() => setDialog("enable")}
                >
                  <ShieldCheck size={16} /> Enable
                </button>
              )}
              <button
                className="btn btn-ghost"
                onClick={() =>
                  simple(
                    "signout",
                    `${u.name} signed out everywhere`,
                    `Sign ${u.name} out on every device? They can sign in again.`
                  )
                }
              >
                <LogOut size={16} /> Sign out everywhere
              </button>
              {!u.emailVerified && (
                <button
                  className="btn btn-ghost"
                  onClick={() => simple("verify-email", "Email confirmed")}
                >
                  <MailCheck size={16} /> Confirm email
                </button>
              )}
            </div>
          )}

          <div className="admin-stats compact">
            <Stat label="Joined" value={formatListTime(u.createdAt)} />
            <Stat
              label="Last seen"
              value={u.lastSeen ? formatListTime(u.lastSeen) : "–"}
            />
            <Stat
              label="Messages"
              value={u.messages}
              sub={`${u.messagesWeek} this week`}
            />
            <Stat
              label="Chats"
              value={u.directs + u.groups}
              sub={`${u.groups} group${u.groups === 1 ? "" : "s"}`}
            />
            <Stat
              label="Blocked by"
              value={u.blockedBy}
              sub={`blocks ${u.blocks}`}
              tone={u.blockedBy > 2 ? "alert" : ""}
            />
            <Stat
              label="Reported"
              value={u.reportsAbout.length}
              tone={
                u.reportsAbout.some((r) => r.status === "open") ? "alert" : ""
              }
            />
          </div>

          <section className="admin-history">
            <h3>Wallet</h3>
            {!u.wallet ? (
              <p className="admin-muted">Payments are off (chat only).</p>
            ) : (
              <>
                <div className="admin-history-row">
                  <span>
                    <strong>KES {Number(u.wallet.balance).toLocaleString("en-KE")}</strong> · {u.wallet.fullName}
                  </span>
                  <span className="admin-muted">
                    {u.wallet.idType === "passport" ? "Passport" : "ID"} …{u.wallet.idLast}
                  </span>
                </div>
                <div className="admin-history-row">
                  <span className="admin-muted">
                    Withdrawals to {u.wallet.destination || "not set"} · confirmed numbers:{" "}
                    {u.wallet.confirmedNumbers.join(", ") || "none"}
                  </span>
                  <span className="admin-muted">since {formatListTime(u.wallet.since)}</span>
                </div>
              </>
            )}
          </section>

          <section className="admin-history">
            <h3>
              <Flag size={16} /> Reports about them
            </h3>
            {u.reportsAbout.length === 0 && (
              <p className="admin-muted">None.</p>
            )}
            {u.reportsAbout.map((r) => (
              <button
                key={r.id}
                className="admin-history-row link"
                onClick={() => openReport(r)}
              >
                <span className="admin-badge alert">
                  {REASONS[r.reason] || r.reason}
                </span>
                <span>{formatListTime(r.createdAt)}</span>
                <span className="admin-muted">
                  {r.status === "open" ? "open" : OUTCOME[r.action] || r.status}
                </span>
                <ChevronRight size={16} />
              </button>
            ))}
            {u.reportsBy.length > 0 && (
              <p className="admin-muted">
                They reported {u.reportsBy.length} other account
                {u.reportsBy.length === 1 ? "" : "s"}.
              </p>
            )}
          </section>

          <section className="admin-history">
            <h3>
              <Smartphone size={16} /> Devices
            </h3>
            {u.devices.length === 0 && (
              <p className="admin-muted">No signed-in devices.</p>
            )}
            {u.devices.map((d, i) => (
              <div key={i} className="admin-history-row">
                <span>{d.name}</span>
                <span className="admin-muted">{d.platform}</span>
                <span className="admin-muted">
                  {d.signedOut
                    ? "logged out"
                    : `active ${formatListTime(d.lastActiveAt)}`}
                </span>
              </div>
            ))}
          </section>

          <section className="admin-history">
            <h3>
              <Shield size={16} /> Admin history
            </h3>
            {u.log.length === 0 && <p className="admin-muted">Nothing yet.</p>}
            {u.log.map((l) => (
              <div key={l.id} className="admin-history-row">
                <span>
                  <strong>{l.admin}</strong> {LOG_LABEL[l.action] || l.action}
                  {l.details ? (
                    <span className="admin-muted"> · {l.details}</span>
                  ) : null}
                </span>
                <span className="admin-muted">{formatListTime(l.at)}</span>
              </div>
            ))}
            {u.supportRequests > 0 && (
              <p className="admin-muted">
                {u.supportRequests} support request
                {u.supportRequests === 1 ? "" : "s"} (see Support).
              </p>
            )}
          </section>
        </div>
      )}
      {dialog === "chatapp" && <SendAsChatApp people={[{ id: u.id, name: u.name }]} onClose={() => setDialog(null)} />}
      {dialog === "message" && (
        <MessageDialog
          user={u}
          onClose={(ok) => (setDialog(null), ok && load())}
        />
      )}
      {["suspend", "disable", "enable"].includes(dialog) && (
        <AccessDialog
          user={u}
          mode={dialog}
          onClose={(ok) => (setDialog(null), ok && load())}
        />
      )}
    </Modal>
  );
}

// ---------------------------------------------------------------- activity log

function Activity({ openUser }) {
  const [log, setLog] = useState(null);
  const [hasMore, setHasMore] = useState(false);
  const load = useCallback(async (before) => {
    try {
      const d = await api(
        `/api/admin/log${before ? `?before=${encodeURIComponent(before)}` : ""}`
      );
      setLog((prev) => (before && prev ? [...prev, ...d.log] : d.log));
      setHasMore(d.hasMore);
    } catch (e) {
      toast(e.message, "error");
    }
  }, []);
  useEffect(() => {
    load();
    return onAdminUpdate(() => load());
  }, [load]);
  return (
    <div className="admin-activity">
      <p className="hint">
        What admins did: decisions on reports and changes to accounts.
      </p>
      {!log && <p className="panel-empty">Loading…</p>}
      {log?.length === 0 && <p className="panel-empty">Nothing yet.</p>}
      {log?.map((l) => (
        <div key={l.id} className="admin-history-row">
          <span>
            <strong>{l.admin}</strong> {LOG_LABEL[l.action] || l.action}{" "}
            {l.user && (
              <button className="link-btn" onClick={() => openUser(l.user.id)}>
                {l.user.name}
              </button>
            )}
            {l.details ? (
              <span className="admin-muted"> · {l.details}</span>
            ) : null}
          </span>
          <span className="admin-muted">{formatListTime(l.at)}</span>
        </div>
      ))}
      {hasMore && (
        <button
          className="btn btn-ghost"
          onClick={() => load(log[log.length - 1].at)}
        >
          Load more
        </button>
      )}
    </div>
  );
}

/** The admin page (accounts listed in ADMIN_EMAILS on the server). */
export default function AdminPanel() {
  const open = useUI((s) => s.adminOpen);
  const [tab, setTab] = useState("overview");
  const [usersFilter, setUsersFilter] = useState("all");
  const [userId, setUserId] = useState(null);
  const [reportId, setReportId] = useState(null); // a report opened from an account
  const pending = useAdmin((s) => s.pending);
  useEffect(() => {
    if (open) useAdmin.getState().refresh();
  }, [open]);
  if (!open) return null;
  const close = () => useUI.getState().setAdminOpen(false);
  const go = (next, opts = {}) => {
    if (next === "users") setUsersFilter(opts.filter || "all");
    if (next === "reports") setReportId(opts.reportId || null);
    setTab(next);
  };
  return createPortal(
    <div className="admin-page" role="dialog" aria-label="Admin">
      <header className="admin-header">
        <Shield size={20} />
        <h2>Admin</h2>
        <nav className="admin-tabs">
          {[
            ["overview", "Overview"],
            ["reports", "Reports", pending.reports],
            ["users", "Users"],
            ["support", "Support", pending.support],
            ["money", "Money"],
            ["groups", "Groups"],
            ["activity", "Activity"],
          ].map(([id, label, count]) => (
            <button
              key={id}
              className={tab === id ? "active" : ""}
              onClick={() => go(id)}
            >
              {label}
              {count > 0 && <span className="admin-tab-count">{count}</span>}
            </button>
          ))}
        </nav>
        <button className="icon-btn" onClick={close} aria-label="Close admin">
          <X size={22} />
        </button>
      </header>
      <main className="admin-body">
        {tab === "overview" && <Overview go={go} />}
        {tab === "users" && (
          <Users
            key={usersFilter}
            initialFilter={usersFilter}
            openUser={setUserId}
          />
        )}
        {tab === "reports" && (
          <Reports
            key={reportId || "list"}
            focusId={reportId}
            openUser={setUserId}
          />
        )}
        {tab === "support" && (
          <AdminSupport onCount={() => useAdmin.getState().refresh()} />
        )}
        {tab === "money" && <AdminMoney openUser={setUserId} />}
        {tab === "groups" && <AdminGroups openUser={setUserId} />}
        {tab === "activity" && <Activity openUser={setUserId} />}
      </main>
      {userId && (
        <UserDetail
          userId={userId}
          onClose={() => setUserId(null)}
          openReport={(r) => {
            setUserId(null);
            go("reports", { reportId: r.id });
          }}
        />
      )}
    </div>,
    document.body
  );
}
