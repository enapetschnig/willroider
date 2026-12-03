// Probefahrt 03.12.2026 (C. Pließnig, „Bitte noch eine Rolle bei den Berechtigungen hinzufügen mit dem Namen Werkleiter“):
//  • Verwaltung → Berechtigungen zeigt die Rolle „Werkleiter“ (startet mit den Mitarbeiter-Rechten).
//  • Verwaltung → Mitarbeiter & Partien: Werkleiter ist im Rollen-Feld wählbar.
//  • Ein Werkleiter-Konto bekommt NICHT das kurze Mitarbeiter-Menü (eigene Rollen haben als Enum-Basis
//    'mitarbeiter' — maßgeblich ist der Schlüssel aus `rollen`), ein zusätzlich gegebenes Recht erscheint im Menü.
//  • Baustellen-Ordner: die DB (sichtbare_ordner) liest die Liste unter dem Schlüssel „werkleiter“.
// Alle Daten künstlich. Läuft NUR gegen die Testumgebung (siehe .claude/rules/roboter-tests.md).
import { expect, test, type Page } from "@playwright/test";

const API = process.env.TEST_API_URL ?? "";
const ANON = process.env.TEST_ANON_KEY ?? "";
const SR = process.env.TEST_SERVICE_ROLE_KEY ?? "";
const APP = process.env.TEST_APP_URL ?? "http://localhost:55110";

test.skip(!API || !SR || !ANON, "nur mit Testumgebung");
test.use({ screenshot: "only-on-failure", viewport: { width: 1400, height: 900 } });

const kopf = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
async function rest(pfad: string, methode: string, daten?: unknown) {
  const r = await fetch(`${API}${pfad}`, { method: methode, headers: { ...kopf, Prefer: "return=representation" }, body: daten ? JSON.stringify(daten) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${methode} ${pfad}: ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}
const PW = "Test1234!x";
const angelegt: string[] = [];
async function konto(vorname: string, nachname: string, rolle: { role?: string; rolle_id?: string }) {
  const email = `werkleiter-${vorname}.${Date.now()}${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  angelegt.push(u.id);
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname, nachname, is_active: true, je_freigeschaltet: true });
  await rest(`/rest/v1/user_roles?user_id=eq.${u.id}`, "DELETE");
  await rest("/rest/v1/user_roles", "POST", { user_id: u.id, ...rolle });
  const sitzung = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW }),
  }).then((r) => r.json());
  return { id: u.id as string, sitzung };
}
async function anmelden(page: Page, sitzung: unknown) {
  const schluessel = `sb-${new URL(API).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [schluessel, JSON.stringify(sitzung)]);
}

test.afterAll(async () => {
  for (const id of angelegt) {
    await rest(`/rest/v1/user_berechtigungen?user_id=eq.${id}`, "DELETE").catch(() => {});
    await fetch(`${API}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: kopf }).catch(() => {});
  }
});

test("Rolle Werkleiter: in Berechtigungen + Mitarbeiter wählbar, Werkleiter bekommt das volle Menü", async ({ browser }) => {
  test.setTimeout(120_000);
  const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const [werkleiter] = await rest("/rest/v1/rollen?schluessel=eq.werkleiter&select=id,bezeichnung,legacy_enum", "GET");
  expect(werkleiter?.bezeichnung).toBe("Werkleiter");
  expect(werkleiter.legacy_enum).toBeNull();

  // Startet mit Rechten (nicht leer)
  const rechte = async (id: string) =>
    ((await rest(`/rest/v1/rollen_berechtigungen?rolle_id=eq.${id}&select=berechtigung_id`, "GET")) as { berechtigung_id: string }[])
      .map((x) => x.berechtigung_id).sort();
  expect((await rechte(werkleiter.id)).length).toBeGreaterThan(0);

  // ── Geschäftsführung: Berechtigungen + Mitarbeiter-Liste ──
  const gf = await konto("Gf", `Werkl${stamp}`, { role: "geschaeftsfuehrung" });
  const wl = await konto("Wl", `Werkl${stamp}`, { rolle_id: werkleiter.id });
  // Sync-Trigger: eigene Rolle → Enum-Basis 'mitarbeiter', rolle_id bleibt Werkleiter
  const [ur] = await rest(`/rest/v1/user_roles?user_id=eq.${wl.id}&select=role,rolle_id`, "GET");
  expect(ur).toEqual({ role: "mitarbeiter", rolle_id: werkleiter.id });

  const fehler: string[] = [];
  const ctxGf = await browser.newContext();
  const pGf = await ctxGf.newPage();
  pGf.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(pGf, gf.sitzung);
  await pGf.goto(`${APP}/admin?tab=berechtigungen`);
  await expect(pGf.getByRole("button", { name: "Neue Rolle" })).toBeVisible({ timeout: 20_000 });
  const wlKnopf = pGf.getByRole("button", { name: /^Werkleiter/ });
  await expect(wlKnopf).toBeVisible();
  await wlKnopf.click();
  await expect(pGf.getByText("Werkleitung – Rechte unter Bearbeiten festlegen.")).toBeVisible();

  await pGf.goto(`${APP}/admin?tab=mitarbeiter`);
  await expect(pGf.getByText(`Werkl${stamp}`).first()).toBeVisible({ timeout: 20_000 });
  await expect(pGf.locator("option", { hasText: /^Werkleiter$/ }).first()).toBeAttached();
  // Ordner-Sichtbarkeit hat eine Spalte für Werkleiter
  await pGf.goto(`${APP}/admin?tab=mitarbeiter&sub=ordner`);
  await expect(pGf.locator("th", { hasText: /^Werkleiter$/ })).toBeVisible({ timeout: 20_000 });
  await ctxGf.close();

  // ── Werkleiter selbst: kein kurzes Mitarbeiter-Menü, extra Recht erscheint ──
  const [jp] = await rest("/rest/v1/berechtigungen?schluessel=eq.arbeitsplanung.view&select=id", "GET");
  await rest("/rest/v1/user_berechtigungen", "POST", { user_id: wl.id, berechtigung_id: jp.id, erlaubt: true });
  const ctxWl = await browser.newContext();
  const pWl = await ctxWl.newPage();
  pWl.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(pWl, wl.sitzung);
  await pWl.goto(`${APP}/`);
  const nav = pWl.locator("aside nav, nav").first();
  await expect(nav.getByRole("link", { name: "Jahresplanung", exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(pWl).not.toHaveURL(/\/mein-tag/);
  // Kopfzeile zeigt den Namen der Rolle, nicht die Enum-Basis „Mitarbeiter“
  await expect(pWl.getByText(/Angemeldet als/)).toContainText("· Werkleiter");
  // Zum Vergleich: ein normaler Mitarbeiter landet in „Mein Tag“ (kurzes Menü bleibt)
  const mitarbeiter = await konto("Ma", `Werkl${stamp}`, { role: "mitarbeiter" });
  const ctxMa = await browser.newContext();
  const pMa = await ctxMa.newPage();
  await anmelden(pMa, mitarbeiter.sitzung);
  await pMa.goto(`${APP}/`);
  await expect(pMa).toHaveURL(/\/mein-tag/, { timeout: 20_000 });
  await ctxMa.close();

  // DB: Ordner-Liste des Werkleiters kommt unter seinem Schlüssel
  const ordner = await rest("/rest/v1/rpc/sichtbare_ordner", "POST", { _user: wl.id });
  const [einst] = await rest("/rest/v1/app_settings?key=eq.ordner_visibility&select=value", "GET");
  expect([...(ordner as string[])].sort()).toEqual([...(einst.value.werkleiter as string[])].sort());
  await ctxWl.close();

  expect(fehler).toEqual([]);
});
