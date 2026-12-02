// Probefahrt 02.12.2026 zu J. Maurer (/stundenberichte):
//  „Hier alle alten auf erfüllt setzen ab 1.12 für alle scharf schalten Erinnerungen …“
//   - Verwaltung markiert einen Bericht, der noch auf die Unterschrift wartet, „ohne Unterschrift als erledigt“
//     → Status bleibt offen, keine Bestätigung/kein Abschluss, verschwindet aus der Warteliste und beim
//       Mitarbeiter (keine gelbe Karte, kein Unterschreiben). Wieder aufheben geht. Mitarbeiter darf es nicht.
//  „… Stundenlisten 2027 darunter Monatlich einen Ordner anlegen“
//   - Ablagepfad: bis 2026 nur „Stundenlisten <Jahr>“, ab 2027 „Stundenlisten 2027/01 Jänner“ …
// Der UI-Teil läuft NUR gegen die Testumgebung (testumgebung.mjs start), der Pfad-Teil immer.
import { expect, test, type Page } from "@playwright/test";
import { ablageOrdnerPfad, monatsOrdnerName } from "../../supabase/functions/_shared/ablageOrdner";

const API = process.env.TEST_API_URL ?? "";
const ANON = process.env.TEST_ANON_KEY ?? "";
const SR = process.env.TEST_SERVICE_ROLE_KEY ?? "";
const APP = process.env.TEST_APP_URL ?? "http://localhost:55410";

test("SharePoint-Ablage: Monatsordner erst ab 2027", () => {
  const ziel = { unterordner: "Stundenlisten {jahr}", monatsordner_ab: 2027 };
  expect(ablageOrdnerPfad(ziel, 2026, 12)).toEqual(["Stundenlisten 2026"]);
  expect(ablageOrdnerPfad(ziel, 2027, 1)).toEqual(["Stundenlisten 2027", "01 Jänner"]);
  expect(ablageOrdnerPfad(ziel, 2027, 3)).toEqual(["Stundenlisten 2027", "03 März"]);
  expect(ablageOrdnerPfad(ziel, 2028, 12)).toEqual(["Stundenlisten 2028", "12 Dezember"]);
  // Ohne Einstellung (Tätigkeitsberichte) unverändert nur Jahresordner.
  expect(ablageOrdnerPfad({ unterordner: "{jahr}" }, 2027, 5)).toEqual(["2027"]);
  expect(monatsOrdnerName(10)).toBe("10 Oktober");
  expect(() => monatsOrdnerName(13)).toThrow();
});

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
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname, nachname, is_active: true, zeiterfassung_typ: "bauarbeiter" });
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

test("Alten Stundenbericht ohne Unterschrift als erledigt markieren und wieder öffnen", async ({ browser }) => {
  test.skip(!API || !SR || !ANON, "nur mit Testumgebung");
  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const nach = `Erl${stamp % 1000000}`;
  const ma = await konto("Alt", nach, "mitarbeiter");
  const chef = await konto("Chef", `C${nach}`, "geschaeftsfuehrung");
  const [bericht] = await rest("/rest/v1/stunden_berichte", "POST", {
    mitarbeiter_id: ma.id, jahr: 2026, monat: 9, teil: 1, von_datum: "2026-09-01", bis_datum: "2026-09-16", status: "offen",
  });
  const lies = async () => (await rest(`/rest/v1/stunden_berichte?id=eq.${bericht.id}&select=*`, "GET"))[0];

  // Mitarbeiter darf nicht selbst abhaken.
  let r = await alsNutzer(ma.sitzung, "/rest/v1/rpc/stunden_bericht_erledigt_setzen", "POST", { p_id: bericht.id, p_erledigt: true });
  expect(r.ok).toBeFalsy();
  expect((await lies()).erledigt_ohne_unterschrift_am).toBeNull();

  const fehler: string[] = [];
  const chefSeite = await (await browser.newContext()).newPage();
  chefSeite.on("pageerror", (e) => fehler.push(e.message));
  chefSeite.on("dialog", (d) => d.accept());
  await anmelden(chefSeite, chef.sitzung);
  await chefSeite.setViewportSize({ width: 1400, height: 900 });

  // Vorher in der Warteliste.
  await chefSeite.goto(`${APP}/stundenberichte`);
  await expect(chefSeite.getByText(`${nach} Alt`).first()).toBeVisible({ timeout: 20_000 });

  await chefSeite.goto(`${APP}/stundenbericht/${bericht.id}`);
  const knopf = chefSeite.getByRole("button", { name: "Ohne Unterschrift als erledigt markieren" });
  await expect(knopf).toBeVisible({ timeout: 20_000 });
  await knopf.click();
  await expect(chefSeite.getByText("Erledigt (ohne Unterschrift)", { exact: true }).first()).toBeVisible({ timeout: 15_000 });
  await expect(chefSeite.getByRole("button", { name: "An Unterschrift erinnern" })).toHaveCount(0);
  let b = await lies();
  expect(b.status).toBe("offen");
  expect(b.erledigt_ohne_unterschrift_am).not.toBeNull();
  expect(b.bestaetigt_am).toBeNull();
  expect((await rest(`/rest/v1/monatsabschluss?mitarbeiter_id=eq.${ma.id}&select=id`, "GET")).length).toBe(0);

  // Auch die Datenbank lehnt das Unterschreiben ab (nicht nur die Oberfläche).
  r = await alsNutzer(ma.sitzung, "/rest/v1/rpc/stunden_bericht_unterschreiben", "POST", { p_id: bericht.id, p_unterschrift: "data:image/png;base64,iVBORw0KGgo=" });
  expect(r.ok).toBeFalsy();
  expect((await lies()).status).toBe("offen");

  // Nicht mehr in der Warteliste.
  await chefSeite.goto(`${APP}/stundenberichte`);
  await expect(chefSeite.getByRole("heading", { name: "Baustellenstundenberichte" })).toBeVisible({ timeout: 20_000 });
  await chefSeite.waitForTimeout(1500);
  await expect(chefSeite.getByText(`${nach} Alt`)).toHaveCount(0);

  // Mitarbeiter: keine gelbe Karte, kein Unterschreiben, in der Liste „Erledigt“.
  const maSeite = await (await browser.newContext()).newPage();
  maSeite.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(maSeite, ma.sitzung);
  await maSeite.goto(`${APP}/stunden`);
  await expect(maSeite.getByText(/Meine 14-tägigen Stundenberichte/).first()).toBeVisible({ timeout: 20_000 });
  await expect(maSeite.getByText("Dein 14-tägiger Stundenbericht wartet auf deine Unterschrift")).toHaveCount(0);
  await maSeite.goto(`${APP}/stundenbericht/${bericht.id}`);
  await expect(maSeite.getByText("Erledigt (ohne Unterschrift)", { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  await expect(maSeite.getByRole("button", { name: /Unterschreiben & abschicken/ })).toHaveCount(0);

  // Wieder aufheben → wartet wieder.
  await chefSeite.goto(`${APP}/stundenbericht/${bericht.id}`);
  await chefSeite.getByRole("button", { name: "Wieder auf Unterschrift warten" }).first().click();
  await expect(chefSeite.getByRole("button", { name: "Ohne Unterschrift als erledigt markieren" })).toBeVisible({ timeout: 15_000 });
  b = await lies();
  expect(b.erledigt_ohne_unterschrift_am).toBeNull();
  expect(b.status).toBe("offen");
  await maSeite.goto(`${APP}/stunden`);
  await expect(maSeite.getByText("Dein 14-tägiger Stundenbericht wartet auf deine Unterschrift").first()).toBeVisible({ timeout: 20_000 });

  expect(fehler).toEqual([]);
});
