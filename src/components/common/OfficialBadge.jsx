import { BadgeCheck } from 'lucide-react';

/** The ChatApp team's own account: a badge others can't copy (set on the server only). */
export default function OfficialBadge({ size = 15 }) {
  return (
    <span className="official-badge" title="Official ChatApp account" aria-label="Official ChatApp account">
      <BadgeCheck size={size} />
    </span>
  );
}
