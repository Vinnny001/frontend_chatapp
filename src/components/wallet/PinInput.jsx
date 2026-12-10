import { useEffect, useRef } from 'react';

/** The 6-digit transaction PIN: digits only, shown as dots. */
export default function PinInput({ value, onChange, label = 'PIN', autoFocus, onEnter, id }) {
  const ref = useRef(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  return (
    <label className="pin-field">
      <span>{label}</span>
      <input
        ref={ref}
        id={id}
        className="pin-input"
        type="password"
        inputMode="numeric"
        autoComplete="off"
        maxLength={6}
        value={value}
        placeholder="••••••"
        aria-label={label}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 6))}
        onKeyDown={(e) => e.key === 'Enter' && value.length === 6 && onEnter?.()}
      />
    </label>
  );
}
