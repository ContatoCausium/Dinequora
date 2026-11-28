/**
 * Company facts used by the legal pages. Nothing here is guessed: a fact that the owner has not
 * given yet stays `null`, and the pages show a visible "[preencher: …]" marker in its place so a
 * missing fact can never pass for a real one. Fill these in (and remove the markers) before the
 * legal pages are published.
 *
 * Dinequora is sold by the owner's Brazilian company (decided 2026-11-27); the facts below were
 * given by the owner on 2026-11-28 (all of them now). The trade name is the one shown to customers.
 */
export type CompanyFacts = {
  /** Name shown to customers (nome fantasia). */
  tradeName: string | null;
  /** Registered legal name (razão social): the party to the Terms. */
  legalName: string | null;
  /** Brazilian company registration number (CNPJ). */
  cnpj: string | null;
  /** Address that receives privacy requests and general contact. */
  contactEmail: string | null;
  /** Mailing address of the company (country name in each language). */
  mailingAddress: { en: string; pt: string } | null;
  /** Date the current version of the legal pages takes effect, e.g. "December 1, 2026". */
  effectiveDate: { en: string; pt: string } | null;
};

export const COMPANY: CompanyFacts = {
  tradeName: "FW AI Solutions",
  legalName: "Filipi Wanderley de Moraes Silva - ME",
  cnpj: "60.568.308/0001-60",
  contactEmail: "support@dinequora.com",
  mailingAddress: {
    en: "Rua Quimera, 8, Cxpst 25, Ouro Preto, Olinda - PE, CEP 53370-290, Brazil",
    pt: "Rua Quimera, 8, Cxpst 25, Ouro Preto, Olinda - PE, CEP 53370-290, Brasil",
  },
  effectiveDate: { en: "November 28, 2026", pt: "28 de novembro de 2026" },
};

/** The facts still missing, in the words of the visible markers (also listed in the PR). */
export const MISSING_FACT_LABELS: Record<keyof CompanyFacts, string> = {
  tradeName: "nome fantasia da empresa",
  legalName: "razão social da empresa",
  cnpj: "CNPJ da empresa",
  contactEmail: "e-mail de contato e de privacidade",
  mailingAddress: "endereço postal da empresa",
  effectiveDate: "data de vigência das páginas legais",
};

export function missingFacts(facts: CompanyFacts = COMPANY): Array<keyof CompanyFacts> {
  return (Object.keys(MISSING_FACT_LABELS) as Array<keyof CompanyFacts>).filter((key) => facts[key] === null);
}
