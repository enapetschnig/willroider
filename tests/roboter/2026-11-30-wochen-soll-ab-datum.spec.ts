// Wunsch J. Maurer 30.11.2026: „Bei Frau Köstenberger ist ab 1.12.2026 der Tätigkeitsbericht zu ändern
// 20 Std pro Woche Mo 5 Di 5 Mi 5 Do 5 bei Sollstunden“.
// Eigenes Wochen-Soll bekommt Änderungen mit Stichtag: vor dem Stichtag gilt das alte Muster, ab dann das neue —
// in Verwaltung → Arbeitszeit → Mitarbeiter-Einstellungen („Gilt ab“), im Tätigkeitsbericht und in SQL tages_soll.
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
  const email = `wsab.${stamp}${Math.random().toString(36).slice(2, 7)}@test.local`;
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
const zahlAus = (t: string) => Number(t.replace(/\./g, "").replace(",", ".").trim()) || 0;

test("Wochen-Soll ab Stichtag: Verwaltung legt fest, Tätigkeitsbericht und tages_soll rechnen davor alt, danach neu", async ({ browser }) => {
  const chef = await konto("Chef", `Soll${stamp}`, "geschaeftsfuehrung");
  const ma = await konto("Teilzeit", `Ab${stamp}`, "mitarbeiter", "angestellter");
  await rest("/rest/v1/profile_konten_settings", "POST", {
    profile_id: ma.id, arbeitszeitmodell: "angestellter", soll_woche: { woche: [2, 2, 2, 1.5, 0, 0, 0] },
  });

  // Aktuelle TB-Periode (21. – 20.) und ein Montag mitten drin als Stichtag
  const h = new Date();
  const start = h.getDate() <= 20 ? new Date(h.getFullYear(), h.getMonth() - 1, 21) : new Date(h.getFullYear(), h.getMonth(), 21);
  const ende = new Date(start.getFullYear(), start.getMonth() + 1, 20);
  let stichtag = plus(start, 7);
  while (stichtag.getDay() !== 1) stichtag = plus(stichtag, 1);
  const stichIso = iso(stichtag);

  // 1) Verwaltung: neues Muster mit „Gilt ab“
  const cPage = await browser.newPage();
  const fehler: string[] = [];
  cPage.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(cPage, chef.email);
  await cPage.goto(`${APP}/admin?tab=arbeitszeit`);
  await cPage.getByRole("button", { name: "Mitarbeiter-Einstellungen" }).click();
  const zeile = cPage.locator("tr", { hasText: `Ab${stamp}` });
  await expect(zeile).toHaveCount(1, { timeout: 20_000 });
  await zeile.getByTitle("Sollstunden je Wochentag (z. B. geringfügig)").click();
  const dlg = cPage.getByRole("dialog");
  await dlg.getByLabel("Gilt ab").fill(stichIso);
  const felder = dlg.locator('input[inputmode="decimal"]');
  for (let i = 0; i < 4; i++) await felder.nth(i).fill("5");
  await dlg.getByRole("button", { name: "Speichern" }).click();
  await expect(dlg).toHaveCount(0);

  const [pks] = await rest(`/rest/v1/profile_konten_settings?profile_id=eq.${ma.id}&select=soll_woche`, "GET");
  expect(pks.soll_woche.woche).toEqual([2, 2, 2, 1.5, 0, 0, 0]);
  expect(pks.soll_woche.ab).toEqual([{ datum: stichIso, woche: [5, 5, 5, 5, 0, 0, 0] }]);

  // 2) SQL tages_soll (Urlaub/Konten): Montag davor 2 h, Stichtag-Montag 5 h, Donnerstag davor 1,5 h
  const soll = (d: Date) => rest("/rest/v1/rpc/tages_soll", "POST", { p_uid: ma.id, p_datum: iso(d) });
  expect(Number(await soll(plus(stichtag, -7)))).toBe(2);
  expect(Number(await soll(plus(stichtag, -4)))).toBe(1.5);
  expect(Number(await soll(stichtag))).toBe(5);
  expect(Number(await soll(plus(stichtag, 3)))).toBe(5);
  expect(Number(await soll(plus(stichtag, 4)))).toBe(0);

  // 3) Tätigkeitsbericht der Person: Soll-Summe der Periode = alt bis Stichtag, neu ab Stichtag
  const alt = [2, 2, 2, 1.5, 0, 0, 0];
  const neu = [5, 5, 5, 5, 0, 0, 0];
  let erwartet = 0;
  for (let d = start; d <= ende; d = plus(d, 1)) erwartet += (iso(d) < stichIso ? alt : neu)[(d.getDay() + 6) % 7];
  const mPage = await browser.newPage();
  mPage.on("pageerror", (e) => fehler.push(e.message));
  await anmelden(mPage, ma.email);
  await mPage.goto(`${APP}/taetigkeitsbericht`);
  const sollZeile = mPage.locator("tr", { hasText: "Sollstunden/Tag" });
  await expect(sollZeile).toHaveCount(1, { timeout: 20_000 });
  await expect.poll(async () => zahlAus(await sollZeile.locator("td").last().innerText()), { timeout: 15_000 }).toBe(erwartet);

  // 4) Wieder öffnen: Änderung steht in der Liste, Grundmuster bleibt beim Speichern erhalten
  await zeile.getByTitle("Sollstunden je Wochentag (z. B. geringfügig)").click();
  await expect(dlg.getByText(`ab ${stichIso.slice(8, 10)}.${stichIso.slice(5, 7)}.${stichIso.slice(0, 4)}`)).toBeVisible();
  await dlg.getByRole("button", { name: "Speichern" }).click();
  await expect(dlg).toHaveCount(0);
  const [pks2] = await rest(`/rest/v1/profile_konten_settings?profile_id=eq.${ma.id}&select=soll_woche`, "GET");
  expect(pks2.soll_woche).toEqual(pks.soll_woche);
  expect(fehler).toEqual([]);
});
