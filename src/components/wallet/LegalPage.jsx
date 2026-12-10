import { useEffect, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { api } from '../../lib/api.js';

export const LEGAL_TITLES = { tos: 'Terms of Service', agreement: 'Wallet and Payments Agreement', privacy: 'Privacy notice' };

/** A legal page, served by the server with its version (LEG-03). Back returns where you were. */
export default function LegalPage({ type, onBack }) {
  const [doc, setDoc] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    api(`/api/legal/${type}`).then((d) => setDoc(d.document), (e) => setError(e.message));
  }, [type]);
  return (
    <div className="legal-page">
      <button className="btn btn-ghost legal-back" onClick={onBack}>
        <ArrowLeft size={16} /> Back
      </button>
      <h3>{doc?.title || LEGAL_TITLES[type]}</h3>
      {doc && (
        <p className="hint">
          Version {doc.version} · Last updated {new Date(doc.effectiveAt).toLocaleDateString(undefined, { dateStyle: 'long' })}
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
      {!doc && !error && <p className="panel-empty">Loading…</p>}
      {doc?.sections.map(([heading, body]) => (
        <section key={heading} className="legal-section">
          <h4>{heading}</h4>
          <p>{body}</p>
        </section>
      ))}
      {doc && <p className="hint legal-draft">Draft: to be reviewed by a lawyer before launch.</p>}
    </div>
  );
}
