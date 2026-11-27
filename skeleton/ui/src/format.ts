// Small text helpers shared by the screens.

/** Replaces `{name}` placeholders in a label template. */
export function fill(template: string, values: Readonly<Record<string, string | number>>): string {
  return template.replace(/\{(\w+)\}/g, (whole, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : whole,
  );
}

/** "HH:MM:SS" in the browser's locale, 24-hour clock. */
export function formatClock(date: Date): string {
  return date.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
}

/** Date and time of an ISO timestamp in the browser's locale; the raw text if it is not a date. */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
}

/**
 * Generated ids (such as 36-character UUIDs) shortened to their first 8
 * characters for display. Readable ids up to 24 characters stay whole.
 */
export function shortId(id: string): string {
  return id.length > 24 ? id.slice(0, 8) : id;
}

/**
 * Looks up an app label for a data name, such as a spec field, check or
 * evidence kind: `labels["field.dueDate"]`, falling back to the name itself.
 */
export function labelFor(
  labels: Readonly<Record<string, string>>,
  prefix: 'field' | 'check' | 'evidenceKind',
  name: string,
): string {
  const key = `${prefix}.${name}`;
  return Object.hasOwn(labels, key) ? (labels[key] ?? name) : name;
}

/** The element id of a claim on the job detail screen, for links to it. */
export function claimAnchorId(claimId: string): string {
  return `marrow-claim-${claimId}`;
}

/** The element id of a criterion on the job detail screen, for links to it. */
export function criterionAnchorId(criterionId: string): string {
  return `marrow-criterion-${criterionId}`;
}

/** Default link to a job's detail screen: `/jobs/<id>`. Apps with a router pass their own. */
export function defaultJobHref(jobId: string): string {
  return `/jobs/${encodeURIComponent(jobId)}`;
}

/** Default link to one claim on a job's detail screen: `/jobs/<id>#<claim anchor>`. */
export function defaultClaimHref(jobId: string, claimId: string): string {
  return `${defaultJobHref(jobId)}#${encodeURIComponent(claimAnchorId(claimId))}`;
}
