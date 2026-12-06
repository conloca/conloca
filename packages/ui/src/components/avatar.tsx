import { cn } from './cn.js';

/** Up to two initials: the first letters of the first two words; "?" for a blank name. */
function initials(name: string): string {
  return (
    name
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((word) => word[0].toUpperCase())
      .join('') || '?'
  );
}

const circle =
  'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full text-xs leading-4 font-semibold';
const sizes = { 28: 'size-7', 24: 'size-6' } as const;

/** A person: their image when there is one, else their initials, named by `name`. */
export function Avatar({
  name,
  src,
  size = 28,
  className,
}: {
  name: string;
  src?: string;
  size?: keyof typeof sizes;
  className?: string;
}) {
  return (
    <span
      role="img"
      aria-label={name}
      title={name}
      data-slot="avatar"
      className={cn(circle, sizes[size], 'bg-primary text-on-primary', className)}
    >
      {src ? (
        <img src={src} alt="" className="size-full object-cover" />
      ) : (
        <span aria-hidden="true">{initials(name)}</span>
      )}
    </span>
  );
}

/** Overlapping avatars, keyed by `id` (else name); past `max` the rest collapse into "+N". `label` names the list. */
export function AvatarStack({
  people,
  max = 4,
  label,
}: {
  people: { id?: string; name: string; src?: string }[];
  max?: number;
  label?: string;
}) {
  const hidden = people.length - max;
  const ring = 'ring-2 ring-[var(--conloca-ds-role-panel)]';
  return (
    <ul aria-label={label} className="flex items-center -space-x-[6px]">
      {people.slice(0, max).map((person) => (
        <li key={person.id ?? person.name} className="flex">
          <Avatar name={person.name} src={person.src} className={ring} />
        </li>
      ))}
      {hidden > 0 && (
        <li className="flex">
          <span
            role="img"
            aria-label={`${hidden} more`}
            className={cn(circle, sizes[28], 'bg-subtle text-muted', ring)}
          >
            <span aria-hidden="true">+{hidden}</span>
          </span>
        </li>
      )}
    </ul>
  );
}
