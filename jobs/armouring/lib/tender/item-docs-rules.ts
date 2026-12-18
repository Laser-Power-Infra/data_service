// Which item-line documents are required (Puja, 15-Dec-26). No imports: the table defs use it too.
export type DocKind = 'GTP' | 'CSD' | 'DD';
export const DOC_KINDS: DocKind[] = ['GTP', 'CSD', 'DD'];
export const COLS: Record<DocKind, { line: string; docket: string; label: string }> = {
  GTP: { line: 'gtp_required', docket: 'gtp_requirement', label: 'GTP' },
  CSD: { line: 'csd_required', docket: 'csd_requirement', label: 'CSD' },
  DD: { line: 'dd_required', docket: 'dd_requirement', label: 'drum drawing' },
};

/** Line value wins; blank line = docket's requirement text ("Required", "Required as per Client" = yes; blank, "No", "Not required", "NA" = no). */
export function isRequired(line: string | null | undefined, docket: string | null | undefined): boolean {
  const t = (line ?? '').trim() || (docket ?? '').trim();
  if (!t) return false;
  return !/^(no\b|not\b|n\/?a$|nil$|false$)/i.test(t);
}

/** A GTP brings its CSD and drum drawing with it (Puja, 16-Dec-26: "if GTP is required, CSD and drum drawings are also to be provided"). */
export function isRequiredKind(kind: DocKind, own: { line?: string | null; docket?: string | null }, gtp: { line?: string | null; docket?: string | null }): boolean {
  return isRequired(own.line, own.docket) || (kind !== 'GTP' && isRequired(gtp.line, gtp.docket));
}

/** The same rule in SQL, for the table views. */
export const requiredSql = (kind: DocKind, i = 'i', e = 'e'): string => {
  const t = `coalesce(nullif(btrim(${i}.${COLS[kind].line}), ''), nullif(btrim(${e}.${COLS[kind].docket}), ''))`;
  const own = `(${t} IS NOT NULL AND ${t} !~* '^(no([^a-z]|$)|not([^a-z]|$)|n/?a$|nil$|false$)')`;
  return kind === 'GTP' ? own : `(${own} OR ${requiredSql('GTP', i, e)})`;
};

