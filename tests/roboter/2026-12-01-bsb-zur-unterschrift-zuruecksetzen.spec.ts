// Probefahrt 01.12.2026 zu J. Maurer (Stundenbericht Granitzer Nov. II): „Kann ein Mitarbeiter nach unterschrift
// nochmal öffnen und etwas ändern … ich muss die möglichkeit haben ihn den Bericht zur nochmaligen unterschrift zurück
// zu setzen damit er falsche stunden selber ändern kann“
//  - Verwaltung: Knopf „Zur nochmaligen Unterschrift zurücksetzen“ im Stundenbericht → Status offen, Unterschrift weg.
//  - Mitarbeiter sieht ihn wieder zum Unterschreiben, kann ändern und neu unterschreiben; die Änderung ist danach
//    gegenüber der ersten Unterschrift markiert. Auch ein bestätigter Bericht lässt sich zurücksetzen (Abschluss weg).
//  - Mitarbeiter selbst darf nicht zurücksetzen.
// Läuft NUR gegen die Testumgebung (testumgebung.mjs start):
// TEST_API_URL=… TEST_ANON_KEY=… TEST_SERVICE_ROLE_KEY=… TEST_APP_URL=http://localhost:55410 npx playwright test -c tests/roboter/playwright.config.ts
import { expect, test, type Page } from "@playwright/test";

const API = process.env.TEST_API_URL ?? "";
const ANON = process.env.TEST_ANON_KEY ?? "";
const SR = process.env.TEST_SERVICE_ROLE_KEY ?? "";
const APP = process.env.TEST_APP_URL ?? "http://localhost:55410";

test.skip(!API || !SR || !ANON, "nur mit Testumgebung");

const kopf = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
async function rest(pfad: string, methode: string, daten?: unknown) {
  const r = await fetch(`${API}${pfad}`, {
    method: methode,
    headers: { ...kopf, Prefer: "return=representation" },
    body: daten ? JSON.stringify(daten) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error(`${methode} ${pfad}: ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}
const PW = "Test1234!x";
async function konto(vorname: string, rolle: string) {
  const email = `${vorname.toLowerCase()}.${Date.now()}${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname, nachname: "Reset", is_active: true });
  await rest(`/rest/v1/user_roles?user_id=eq.${u.id}`, "DELETE");
  await rest("/rest/v1/user_roles", "POST", { user_id: u.id, role: rolle });
  const sitzung = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: { apikey: ANON, "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PW }),
  }).then((r) => r.json());
  return { id: u.id as string, sitzung };
}
async function anmelden(page: Page, sitzung: unknown) {
  const schluessel = `sb-${new URL(API).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [schluessel, JSON.stringify(sitzung)]);
  await page.addInitScript(() => localStorage.setItem("willroider:install-dismissed", "true"));
}
async function alsNutzer(sitzung: any, pfad: string, methode: string, daten?: unknown) {
  return fetch(`${API}${pfad}`, {
    method: methode,
    headers: { apikey: ANON, Authorization: `Bearer ${sitzung.access_token}`, "Content-Type": "application/json", Prefer: "return=representation" },
    body: daten ? JSON.stringify(daten) : undefined,
  });
}
const UNTERSCHRIFT = "data:image/png;base64,iVBORw0KGgo=";

test("Stundenbericht zur nochmaligen Unterschrift zurücksetzen", async ({ browser }) => {
  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const ma = await konto(`Reset${stamp % 100000}`, "mitarbeiter");
  const chef = await konto(`Chef${stamp % 100000}`, "geschaeftsfuehrung");
  const [bst] = await rest("/rest/v1/baustellen", "POST", {
    bvh_name: `BSB Reset Probe ${stamp}`, status: "aktiv", kostenstelle: `6${String(stamp).slice(-6)}`,
  });
  const [t] = await rest("/rest/v1/stunden_tage", "POST", {
    mitarbeiter_id: ma.id, datum: "2026-10-20", tag_status: "baustelle", erfasst_von: ma.id,
  });
  await rest("/rest/v1/stunden_taetigkeiten", "POST", [
    { stunden_tag_id: t.id, position: 1, art: "baustelle", baustelle_id: bst.id, stunden: 8 },
  ]);
  const [bericht] = await rest("/rest/v1/stunden_berichte", "POST", {
    mitarbeiter_id: ma.id, jahr: 2026, monat: 10, teil: 2, von_datum: "2026-10-17", bis_datum: "2026-10-31", status: "offen",
  });
  const lies = async () =>
    (await rest(`/rest/v1/stunden_berichte?id=eq.${bericht.id}&select=*`, "GET"))[0];

  // Mitarbeiter unterschreibt.
  let r = await alsNutzer(ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();

  // Mitarbeiter darf nicht selbst zurücksetzen.
  r = await alsNutzer(ma.sitzung, "/rest/v1/rpc/stunden_bericht_zur_unterschrift", "POST", { p_id: bericht.id });
  expect(r.ok).toBeFalsy();
  expect((await lies()).status).toBe("unterschrieben");

  // Verwaltung: Knopf im Stundenbericht.
  const chefSeite = await (await browser.newContext()).newPage();
  const fehler: string[] = [];
  chefSeite.on("pageerror", (e) => fehler.push(e.message));
  chefSeite.on("dialog", (d) => d.accept());
  await anmelden(chefSeite, chef.sitzung);
  await chefSeite.setViewportSize({ width: 1400, height: 900 });
  await chefSeite.goto(`${APP}/stundenbericht/${bericht.id}`);
  const knopf = chefSeite.getByRole("button", { name: "Zur nochmaligen Unterschrift zurücksetzen" });
  await expect(knopf).toBeVisible({ timeout: 20_000 });
  await knopf.click();
  await expect(chefSeite.getByText("Zurückgesetzt", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  let b = await lies();
  expect(b.status).toBe("offen");
  expect(b.unterschrift_data).toBeNull();
  expect(b.unterschrieben_am).toBeNull();
  expect(b.zurueckgesetzt_am).not.toBeNull();
  await expect(chefSeite.getByRole("button", { name: "An Unterschrift erinnern" })).toBeVisible();
  await expect(knopf).toHaveCount(0);

  // Mitarbeiter sieht ihn wieder zum Unterschreiben (Stunden-Seite) und kann den Tag ändern.
  const maSeite = await (await browser.newContext()).newPage();
  maSeite.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(maSeite, ma.sitzung);
  await maSeite.goto(`${APP}/stunden`);
  await expect(maSeite.getByText("Dein 14-tägiger Stundenbericht wartet auf deine Unterschrift").first()).toBeVisible({ timeout: 20_000 });
  await maSeite.goto(`${APP}/stundenbericht/${bericht.id}`);
  await expect(maSeite.getByRole("button", { name: /Unterschreiben & abschicken/ }).first()).toBeVisible({ timeout: 20_000 });
  r = await alsNutzer(ma.sitzung, `/rest/v1/stunden_taetigkeiten?stunden_tag_id=eq.${t.id}`, "PATCH", { stunden: 7 });
  expect(r.ok).toBeTruthy();
  expect((await r.json()).length).toBe(1);

  // Neu unterschreiben → Änderung gegenüber der ersten Unterschrift bleibt sichtbar.
  r = await alsNutzer(ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  await chefSeite.reload();
  await expect(chefSeite.getByText("1 Tag wurde seit der ersten Unterschrift geändert")).toBeVisible({ timeout: 20_000 });

  // Bestätigt → zurücksetzen hebt den Abschluss auf, Mitarbeiter kann wieder ändern.
  r = await alsNutzer(chef.sitzung, "/rest/v1/rpc/stunden_bericht_bestaetigen", "POST", { p_id: bericht.id, p_unterschrift: UNTERSCHRIFT });
  expect(r.ok).toBeTruthy();
  const abschluss = () => rest(`/rest/v1/monatsabschluss?mitarbeiter_id=eq.${ma.id}&select=id`, "GET");
  expect((await abschluss()).length).toBe(1);
  r = await alsNutzer(ma.sitzung, `/rest/v1/stunden_taetigkeiten?stunden_tag_id=eq.${t.id}`, "PATCH", { stunden: 6 });
  expect((await r.json()).length).toBe(0); // gesperrt
  await chefSeite.reload();
  await chefSeite.getByRole("button", { name: "Zur nochmaligen Unterschrift zurücksetzen" }).click();
  await expect(chefSeite.getByText("Zurückgesetzt", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  b = await lies();
  expect(b.status).toBe("offen");
  expect(b.bestaetigt_am).toBeNull();
  expect(b.bestaetigt_unterschrift_data).toBeNull();
  expect((await abschluss()).length).toBe(0);
  r = await alsNutzer(ma.sitzung, `/rest/v1/stunden_taetigkeiten?stunden_tag_id=eq.${t.id}`, "PATCH", { stunden: 6 });
  expect((await r.json()).length).toBe(1);

  expect(fehler).toEqual([]);
});
