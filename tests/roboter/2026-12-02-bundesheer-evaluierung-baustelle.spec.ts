// Probefahrt 02.12.2026
//  1) C. Pließnig: „Bitte in diesen Reiter bei den Mitarbeiter noch einen button mit Bundesheer ergänzen“
//     → Jahresplanung, Abwesenheits-Fenster: Knopf „BH · Bundesheer“ schreibt tag_status 'bundesheer';
//       Datenbank zählt Bundesheer-Einträge wie Polierschule (stunden_tag_recompute) und führt sie als abwesend.
//  2) E. Egger: Die Baustellenevaluierung ist noch die alte; die eigentlich verwendete heißt fälschlich „Tagesbaustelle“.
//     → Neue Evaluierung: Standard ist „Evaluierung Baustelle (SiGe-Dokument)“, die alte wird nicht mehr angeboten,
//       nirgends steht mehr „Tagesbaustelle“. Alte Unterweisungen bleiben lesbar („Baustelle (alt)“).
// Läuft NUR gegen die Testumgebung (testumgebung.mjs start):
// TEST_API_URL=… TEST_ANON_KEY=… TEST_SERVICE_ROLE_KEY=… TEST_APP_URL=http://localhost:55310 npx playwright test -c tests/roboter/playwright.config.ts
import { expect, test, type Page } from "@playwright/test";

const API = process.env.TEST_API_URL ?? "";
const ANON = process.env.TEST_ANON_KEY ?? "";
const SR = process.env.TEST_SERVICE_ROLE_KEY ?? "";
const APP = process.env.TEST_APP_URL ?? "http://localhost:55310";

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
async function konto(vorname: string, nachname: string, rolle: string) {
  const email = `${vorname.toLowerCase()}.${Date.now()}${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname, nachname, is_active: true });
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

test("Jahresplanung: Abwesenheit Bundesheer eintragen", async ({ browser }) => {
  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const chef = await konto(`Chef${stamp % 100000}`, "Heer", "geschaeftsfuehrung");
  const nachname = `Bundesheer${stamp % 1000000}`;
  const ma = await konto("Rekrut", nachname, "mitarbeiter");

  // Handy-Ansicht: dort ist jeder Tag eine eigene Zelle (am PC rechnet die Zeile den Tag aus der Klickposition).
  const page = await (await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true })).newPage();
  const fehler: string[] = [];
  page.on("pageerror", (e) => fehler.push(String(e)));
  await anmelden(page, chef.sitzung);
  await page.goto(`${APP}/arbeitsplanung`);
  await page.getByRole("button", { name: "Mitarbeiter", exact: true }).click();

  // Ein Werktag (Mo–Do, kein Feiertag) in der Zeile des Test-Mitarbeiters.
  const zellen = page.locator(`[data-cell='1'][data-worker='${ma.id}']`);
  await expect(zellen.first()).toBeAttached({ timeout: 30_000 });
  const isos = await zellen.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.iso ?? ""));
  const feiertage = ["-12-08", "-12-24", "-12-25", "-12-26", "-01-01", "-01-06"];
  const iso = isos.find((d) => {
    const wt = new Date(d + "T12:00:00").getDay();
    return wt >= 1 && wt <= 4 && !feiertage.some((f) => d.endsWith(f)) && d > new Date().toISOString().slice(0, 10);
  });
  expect(iso, "Werktag in der Ansicht").toBeTruthy();
  const zelle = page.locator(`[data-cell='1'][data-worker='${ma.id}'][data-iso='${iso}']`);
  await zelle.scrollIntoViewIfNeeded();
  await zelle.click();

  const knopf = page.getByRole("button", { name: /BH\s*·\s*Bundesheer/ });
  await expect(knopf).toBeVisible();
  await knopf.click();

  await expect
    .poll(async () => (await rest(`/rest/v1/stunden_tage?mitarbeiter_id=eq.${ma.id}&datum=eq.${iso}&select=tag_status`, "GET"))[0]?.tag_status)
    .toBe("bundesheer");
  expect(fehler).toEqual([]);
});

test("Datenbank: Bundesheer-Eintrag setzt den Tag auf Bundesheer, kein Urlaubsabzug", async () => {
  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const ma = await konto("Rekrut", `Db${stamp % 1000000}`, "mitarbeiter");
  const [t] = await rest("/rest/v1/stunden_tage", "POST", {
    mitarbeiter_id: ma.id, datum: "2031-02-11", tag_status: "baustelle", erfasst_von: ma.id,
  });
  await rest("/rest/v1/stunden_taetigkeiten", "POST", [
    { stunden_tag_id: t.id, position: 1, art: "bundesheer", stunden: 8 },
  ]);
  const [tag] = await rest(`/rest/v1/stunden_tage?id=eq.${t.id}&select=tag_status`, "GET");
  expect(tag.tag_status).toBe("bundesheer");
  const urlaub = await rest(`/rest/v1/urlaubs_buchungen?mitarbeiter_id=eq.${ma.id}&select=id`, "GET");
  expect(urlaub).toEqual([]);
});

test("Neue Evaluierung: Standard ist „Baustelle (SiGe)“, alte nicht mehr wählbar, kein „Tagesbaustelle“", async ({ browser }) => {
  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const chef = await konto(`Chef${stamp % 100000}`, "Eval", "geschaeftsfuehrung");
  const [bst] = await rest("/rest/v1/baustellen", "POST", {
    bvh_name: `Eval Probe ${stamp}`, status: "aktiv", kostenstelle: `7${String(stamp).slice(-6)}`,
  });
  // Eine bestehende alte Unterweisung muss weiter angezeigt werden.
  await rest("/rest/v1/evaluierungen", "POST", {
    baustelle_id: bst.id, datum: "2026-10-01", typ: "baustelle", checkliste: {}, abgeschlossen: false,
  });

  const page = await (await browser.newContext()).newPage();
  const fehler: string[] = [];
  page.on("pageerror", (e) => fehler.push(String(e)));
  await anmelden(page, chef.sitzung);
  await page.goto(`${APP}/evaluierung`);
  await expect(page.getByText(`Eval Probe ${stamp}`).first()).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Baustelle (alt)").first()).toBeVisible();

  await page.getByRole("button", { name: /Neue Evaluierung/ }).click();
  const typ = page.locator("select[name='typ']");
  await expect(typ).toHaveValue("tagesbaustelle");
  const optionen = await typ.locator("option").allTextContents();
  expect(optionen).toContain("Evaluierung Baustelle (SiGe-Dokument)");
  expect(optionen.join("|")).not.toMatch(/Tagesbaustelle|alt, nicht mehr/);
  // Das SiGe-Formular (Angaben zur Baustelle) ist sofort da.
  await expect(page.getByText("Anschrift der Baustelle").first()).toBeVisible();
  await expect(page.getByText(/Tagesbaustelle/)).toHaveCount(0);
  expect(fehler).toEqual([]);
});
