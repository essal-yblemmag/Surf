import { avatarColor, initials } from '../lib/colors';

export function Avatar({ name }: { name: string }) {
  return (
    <div className="avatar" style={{ background: avatarColor(name) }}>
      {initials(name)}
    </div>
  );
}
