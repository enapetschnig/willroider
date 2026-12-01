// Gegenprobe 01.12.2026 zum Wochen-Soll mit Stichtag (Köstenberger ab 01.12.2026 5/5/5/5):
// Ist der Stichtag schon erreicht, zeigt der Dialog das HEUTE gültige Muster mit seinem „Gilt ab“ –
// nicht das alte Grundmuster. Speichern ohne Änderung lässt alles gleich; „Gilt ab“ leeren lädt das Grundmuster.
// Läuft NUR gegen die Testumgebung (testumgebung.mjs start).
import { expect, test } from "@playwright/test";

const API = process.env.TEST_API_URL ?? "";
const ANON = process.env.TEST_ANON_KEY ?? "";
const SR = process.env.TEST_SERVICE_ROLE_KEY ?? "";
const APP = process.env.TEST_APP_URL ?? "http://localhost:55310";

test.skip(!API || !SR || !ANON, "nur mit Testumgebung");

const kopf = { apikey: SR, Authorization: `Bearer ${SR}`, "Content-Type": "application/json" };
async function rest(pfad: string, methode: string, daten?: unknown) {
  const r = await fetch(`${API}${pfad}`, { method: methode, headers: { ...kopf, Prefer: "return=representation" }, body: daten ? JSON.stringify(daten) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error(`${methode} ${pfad}: ${r.status} ${t}`);
  return t ? JSON.parse(t) : null;
}
const PW = "Test1234!x";
const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const plus = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

async function konto(vorname: string, nachname: string, rolle: string, typ?: string) {
  const email = `wsdlg.${stamp}${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname, nachname, is_active: true, ...(typ ? { zeiterfassung_typ: typ } : {}) });
  await rest(`/rest/v1/user_roles?user_id=eq.${u.id}`, "DELETE");
  await rest("/rest/v1/user_roles", "POST", { user_id: u.id, role: rolle });
  return { id: u.id as string, email };
}
async function anmelden(page: import("@playwright/test").Page, email: string) {
  const sitzung = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW }),
  }).then((r) => r.json());
  const schluessel = `sb-${new URL(API).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [schluessel, JSON.stringify(sitzung)]);
}

test("Wochen-Soll-Dialog: nach dem Stichtag steht das heute gültige Muster drin", async ({ browser }) => {
  const chef = await konto("Chef", `Dlg${stamp}`, "geschaeftsfuehrung");
  const ma = await konto("Teilzeit", `Heute${stamp}`, "mitarbeiter", "angestellter");
  const stichIso = iso(plus(new Date(), -3));
  const ws = { woche: [2, 2, 2, 1.5, 0, 0, 0], ab: [{ datum: stichIso, woche: [5, 5, 5, 5, 0, 0, 0] }] };
  await rest("/rest/v1/profile_konten_settings", "POST", { profile_id: ma.id, arbeitszeitmodell: "angestellter", soll_woche: ws });

  const page = await browser.newPage();
  const fehler: string[] = [];
  page.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(page, chef.email);
  await page.goto(`${APP}/admin?tab=arbeitszeit`);
  await page.getByRole("button", { name: "Mitarbeiter-Einstellungen" }).click();
  const zeile = page.locator("tr", { hasText: `Heute${stamp}` });
  await expect(zeile).toHaveCount(1, { timeout: 20_000 });
  const dlg = page.getByRole("dialog");
  const felder = dlg.locator('input[inputmode="decimal"]');
  const werte = async () => Promise.all([0, 1, 2, 3].map((i) => felder.nth(i).inputValue()));

  // 1) Öffnen: heute gültiges Muster 5/5/5/5 mit „Gilt ab“ = Stichtag
  await zeile.getByTitle("Sollstunden je Wochentag (z. B. geringfügig)").click();
  await expect(dlg.getByLabel("Gilt ab")).toHaveValue(stichIso);
  expect(await werte()).toEqual(["5", "5", "5", "5"]);

  // 2) Ändern ohne Datum-Anfassen trifft das heute gültige Muster, nicht das Grundmuster
  await felder.nth(4).fill("2");
  await dlg.getByRole("button", { name: "Speichern" }).click();
  await expect(dlg).toHaveCount(0);
  let [pks] = await rest(`/rest/v1/profile_konten_settings?profile_id=eq.${ma.id}&select=soll_woche`, "GET");
  expect(pks.soll_woche.woche).toEqual([2, 2, 2, 1.5, 0, 0, 0]);
  expect(pks.soll_woche.ab).toEqual([{ datum: stichIso, woche: [5, 5, 5, 5, 2, 0, 0] }]);

  // 3) „Gilt ab“ leeren lädt das Grundmuster; Speichern lässt alles gleich
  await zeile.getByTitle("Sollstunden je Wochentag (z. B. geringfügig)").click();
  await dlg.getByLabel("Gilt ab").fill("");
  expect(await werte()).toEqual(["2", "2", "2", "1,5"]);
  await dlg.getByRole("button", { name: "Speichern" }).click();
  await expect(dlg).toHaveCount(0);
  const vorher = pks.soll_woche;
  [pks] = await rest(`/rest/v1/profile_konten_settings?profile_id=eq.${ma.id}&select=soll_woche`, "GET");
  expect(pks.soll_woche).toEqual(vorher);
  expect(fehler).toEqual([]);
});
