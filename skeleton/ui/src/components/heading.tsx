import type { ReactNode } from 'react';

/** A heading whose level the caller picks (2 to 6), so nested screens keep a sound outline. */
export function Heading({
  level,
  id,
  className,
  children,
}: {
  level: number;
  id?: string | undefined;
  className?: string | undefined;
  children: ReactNode;
}) {
  const Tag = `h${Math.min(Math.max(level, 2), 6)}` as 'h2';
  return (
    <Tag id={id} className={className}>
      {children}
    </Tag>
  );
}
