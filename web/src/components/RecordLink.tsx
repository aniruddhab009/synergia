/** Every sentence links to the record behind it (plan §7.6). In the static mock the link is inert. */
export function RecordLink({ seq }: { seq: number }) {
  return (
    <a
      href={`?seq=${seq}`}
      onClick={(e) => e.preventDefault()}
      className="ml-1 whitespace-nowrap text-xs text-faint underline decoration-rule underline-offset-2 hover:text-ink tnum"
      aria-label={`Open record ${seq}`}
    >
      record {seq}
    </a>
  );
}
