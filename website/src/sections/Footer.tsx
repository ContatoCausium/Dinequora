import { appRoutes, DEMO_ANCHOR, INSTAGRAM_URL, WHATSAPP, whatsappGreeting, whatsappUrl } from "../config/site";
import { InstagramIcon } from "../components/social";
import { Logo } from "../components/ui";
import { UnavailableAction } from "../components/appAccess";
import { WhatsAppIcon } from "../components/whatsapp";
import { pick, useLocale, type Locale } from "../i18n/locale";
import { pagePath, type PageId } from "../i18n/meta";
import { COMPANY } from "../config/company";

/** Links to the legal pages, shown in the bottom bar of every page. */
export function getLegalLinks(locale: Locale) {
  return [
    { label: pick(locale, "Privacy policy", "Política de privacidade"), href: pagePath("privacy", locale) },
    { label: pick(locale, "Terms of use", "Termos de uso"), href: pagePath("terms", locale) },
  ];
}

function getColumns(locale: Locale, page: PageId) {
  const t = <T,>(en: T, pt: T) => pick(locale, en, pt);
  // On a legal page the sections live on the home page, so in-page anchors point there.
  const home = page === "home" ? "" : pagePath("home", locale);
  const columns = [
    {
      title: t("Product", "Produto"),
      links: [
        { label: t("Platform", "Plataforma"), href: "#platform" },
        { label: t("Features", "Recursos"), href: "#features" },
        { label: t("Pricing", "Preços"), href: "#pricing" },
        { label: t("Implementation", "Implantação"), href: "#implementation" },
      ],
    },
    {
      title: t("Company", "Empresa"),
      links: [
        { label: t("About", "Sobre"), href: "#about" },
        { label: t("FAQ", "Perguntas frequentes"), href: "#faq" },
        { label: t("Book a Demo", "Agendar demonstração"), href: DEMO_ANCHOR },
      ],
    },
    {
      title: t("Account", "Conta"),
      // While the app is not published (appRoutes is null) both entries render as "Coming soon".
      links: [
        { label: t("Login", "Entrar"), href: appRoutes?.login ?? null },
        { label: t("Create account", "Criar conta"), href: appRoutes?.signup ?? null },
      ],
    },
  ] satisfies Array<{ title: string; links: Array<{ label: string; href: string | null }> }>;
  return columns.map((col) => ({
    ...col,
    links: col.links.map((l) => ({ ...l, href: l.href?.startsWith("#") ? `${home}${l.href}` : l.href })),
  }));
}

export function Footer() {
  const { locale, page } = useLocale();
  const t = <T,>(en: T, pt: T) => pick(locale, en, pt);
  const columns = getColumns(locale, page);
  const legalLinks = getLegalLinks(locale);
  const year = new Date().getFullYear();
  return (
    <footer className="border-t border-line-dark bg-navy">
      <div className="container-page py-16 sm:py-20">
        <div className="grid gap-12 md:grid-cols-[1.4fr_repeat(3,1fr)]">
          <div>
            <Logo variant="full-dark" className="-ml-3 h-16 w-auto" />
            <p className="mt-4 max-w-xs text-sm leading-relaxed text-mist">
              {t(
                "Restaurant management for independent restaurants and multi-location groups in the United States.",
                "Gestão para restaurantes independentes e grupos com várias unidades nos Estados Unidos.",
              )}
            </p>
            <a
              href={whatsappUrl(whatsappGreeting[locale])}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-6 inline-flex items-center gap-3 rounded-full py-1.5 pr-4 pl-1.5 text-sm text-offwhite ring-1 ring-inset ring-line-dark transition-colors hover:ring-emerald/50"
            >
              <span className="grid size-8 place-items-center rounded-full bg-emerald text-navy">
                <WhatsAppIcon className="size-4" />
              </span>
              <span>
                <span className="block text-[0.68rem] font-semibold tracking-[0.14em] text-mist/70 uppercase">
                  {t("Sales · WhatsApp", "Comercial · WhatsApp")}
                </span>
                <span className="font-medium tabular-nums">{WHATSAPP.display}</span>
              </span>
            </a>
            <div className="mt-4">
              <a
                href={INSTAGRAM_URL}
                target="_blank"
                rel="noopener noreferrer"
                aria-label={t("Dinequora on Instagram", "Dinequora no Instagram")}
                title="Instagram"
                className="inline-grid size-11 place-items-center rounded-full text-offwhite ring-1 ring-inset ring-line-dark transition-[color,background-color,box-shadow] duration-300 hover:bg-white/[0.06] hover:text-emerald hover:ring-emerald/50"
              >
                <InstagramIcon className="size-5" />
              </a>
            </div>
          </div>
          {columns.map((col) => (
            <nav key={col.title} aria-label={col.title}>
              <h3 className="text-xs font-semibold tracking-[0.16em] text-mist/70 uppercase">{col.title}</h3>
              <ul className="mt-5 space-y-3">
                {col.links.map((l) => (
                  <li key={l.label}>
                    {l.href !== null ? (
                      <a href={l.href} className="text-sm text-mist transition-colors hover:text-offwhite">
                        {l.label}
                      </a>
                    ) : (
                      <UnavailableAction label={l.label} className="inline-flex text-sm text-mist/70" />
                    )}
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        <div className="mt-16 flex flex-col gap-3 border-t border-line-dark pt-8 text-xs text-mist/80 sm:flex-row sm:justify-between">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-6">
            <p>
              © {year} Dinequora, {t("a product of", "um produto da")} {COMPANY.tradeName} · CNPJ {COMPANY.cnpj}.{" "}
              {t("All rights reserved.", "Todos os direitos reservados.")}
            </p>
            <nav aria-label={t("Legal", "Jurídico")}>
              <ul className="flex flex-wrap gap-x-5 gap-y-2">
                {legalLinks.map((l) => (
                  <li key={l.href}>
                    <a href={l.href} className="text-mist underline-offset-4 transition-colors hover:text-offwhite hover:underline">
                      {l.label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          </div>
          <p>
            {t(
              "Product images show illustrative sample data. Photography via Unsplash.",
              "As imagens do produto mostram dados ilustrativos de exemplo. Fotos via Unsplash.",
            )}
          </p>
        </div>
      </div>
    </footer>
  );
}
