// Wunsch J. Mainhard 01.12.2026: „Die Projekte vom Vormonat sind bei mir und Horvath automatisch da und gehen
// nicht zu löschen.“ Ursache: der Mistkübel blendete die übernommene Zeile nur im Browser aus — nach Neuladen
// oder Periodenwechsel stand sie wieder da. Jetzt wird das Entfernen je Person und Periode gespeichert.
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
const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

test("Mit dem Mistkübel entfernte Vormonats-Zeile bleibt nach Neuladen und Periodenwechsel weg", async ({ page }) => {
  const email = `tbweg.${Date.now()}${Math.random().toString(36).slice(2, 7)}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname: "Weg", nachname: "Zeile", is_active: true, zeiterfassung_typ: "angestellter" });
  await rest(`/rest/v1/user_roles?user_id=eq.${u.id}`, "DELETE");
  await rest("/rest/v1/user_roles", "POST", { user_id: u.id, role: "mitarbeiter" });

  const stamp = Date.now() * 1000 + Math.floor(Math.random() * 1000);
  const neueBaustelle = async (n: number, name: string) => {
    const [b] = await rest("/rest/v1/baustellen", "POST", { bvh_name: `${name} ${stamp}`, status: "geplant", kostenstelle: `8${n}${String(stamp).slice(-6)}` });
    return b.id as string;
  };
  const a = await neueBaustelle(1, "Weg Alpha");
  const b = await neueBaustelle(2, "Weg Beta");
  const c = await neueBaustelle(3, "Weg Gamma");
  const h = new Date();
  const start = h.getDate() <= 20 ? new Date(h.getFullYear(), h.getMonth() - 1, 21) : new Date(h.getFullYear(), h.getMonth(), 21);
  const vorTag = iso(new Date(start.getFullYear(), start.getMonth() - 1, 25));
  const [tag] = await rest("/rest/v1/stunden_tage", "POST", { mitarbeiter_id: u.id, datum: vorTag, tag_status: "baustelle", status: "erfasst" });
  await rest("/rest/v1/stunden_taetigkeiten", "POST", [a, b, c].map((id, i) => ({ stunden_tag_id: tag.id, position: i + 1, art: "baustelle", baustelle_id: id, stunden: 2 })));

  const sitzung = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW }),
  }).then((r) => r.json());
  const fehler: string[] = [];
  page.on("pageerror", (e) => fehler.push(e.message));
  const schluessel = `sb-${new URL(API).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([k, v]) => localStorage.setItem(k, v), [schluessel, JSON.stringify(sitzung)]);

  const zeile = (name: string) => page.locator("tr", { hasText: `${name} ${stamp}` });
  await page.goto(`${APP}/taetigkeitsbericht`);
  await expect(zeile("Weg Alpha")).toHaveCount(1, { timeout: 20_000 });
  await expect(zeile("Weg Beta")).toHaveCount(1);
  await expect(zeile("Weg Gamma")).toHaveCount(1);

  // Eine Zeile mit dem Mistkübel entfernen → auch nach Neuladen weg, die anderen bleiben
  await zeile("Weg Alpha").getByTitle("Zeile entfernen").click();
  await expect(zeile("Weg Alpha")).toHaveCount(0);
  await expect.poll(async () => (await rest(`/rest/v1/taetigkeitsbericht_zeilen_entfernt?mitarbeiter_id=eq.${u.id}`, "GET")).length).toBe(1);
  await page.reload();
  await expect(zeile("Weg Beta")).toHaveCount(1, { timeout: 20_000 });
  await expect(zeile("Weg Alpha")).toHaveCount(0);

  // Periode vor und zurück → bleibt weg
  await page.getByRole("button").filter({ has: page.locator("svg.lucide-chevron-left") }).first().click();
  await expect(zeile("Weg Alpha")).toHaveCount(1, { timeout: 20_000 }); // in der Vorperiode mit Stunden
  await page.getByRole("button").filter({ has: page.locator("svg.lucide-chevron-right") }).first().click();
  await expect(zeile("Weg Beta")).toHaveCount(1, { timeout: 20_000 });
  await expect(zeile("Weg Alpha")).toHaveCount(0);

  // „leere entfernen“ räumt die restlichen auf, auch nach Neuladen
  await page.getByRole("button", { name: "leere entfernen" }).click();
  await expect(zeile("Weg Beta")).toHaveCount(0);
  await expect(zeile("Weg Gamma")).toHaveCount(0);
  await expect.poll(async () => (await rest(`/rest/v1/taetigkeitsbericht_zeilen_entfernt?mitarbeiter_id=eq.${u.id}`, "GET")).length).toBe(3);
  await page.reload();
  await expect(page.getByText("Kostenstelle hinzufügen")).toBeVisible({ timeout: 20_000 });
  await page.waitForTimeout(1500);
  await expect(zeile("Weg Beta")).toHaveCount(0);

  // Über „Kostenstelle hinzufügen“ wieder aufnehmen → Merker weg, nach Neuladen wieder da
  await page.getByText("Kostenstelle hinzufügen").click();
  await page.getByPlaceholder("Kostenstelle oder Baustelle suchen…").fill(`Weg Gamma ${stamp}`);
  await page.getByRole("option", { name: new RegExp(`Weg Gamma ${stamp}`) }).click();
  await expect(zeile("Weg Gamma")).toHaveCount(1);
  await expect.poll(async () => (await rest(`/rest/v1/taetigkeitsbericht_zeilen_entfernt?mitarbeiter_id=eq.${u.id}`, "GET")).length).toBe(2);
  await page.reload();
  await expect(zeile("Weg Gamma")).toHaveCount(1, { timeout: 20_000 });
  await expect(zeile("Weg Alpha")).toHaveCount(0);
  expect(fehler).toEqual([]);
});
