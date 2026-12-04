// Probefahrt 04.12.2026 (Nachtschicht-Gegenprobe zu „Rolle Werkleiter“):
// Scheitert beim „Neuer Mitarbeiter“-Dialog das nachträgliche Setzen einer eigenen Rolle (z. B. Werkleiter),
// muss die Warnung „Rolle nicht gesetzt“ sichtbar bleiben. Vorher ersetzte die Erfolgsmeldung sie sofort
// (TOAST_LIMIT = 1) und das Konto blieb unbemerkt auf „Mitarbeiter“.
// Anlage-Funktion und Rollen-Update werden im Browser abgefangen → es entsteht kein Konto.
// Läuft NUR gegen die Testumgebung (siehe .claude/rules/roboter-tests.md).
import { expect, test } from "@playwright/test";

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

test.afterAll(async () => {
  for (const id of angelegt) await fetch(`${API}/auth/v1/admin/users/${id}`, { method: "DELETE", headers: kopf }).catch(() => {});
});

test("Neuer Mitarbeiter: scheitert die eigene Rolle, bleibt „Rolle nicht gesetzt“ sichtbar", async ({ page }) => {
  test.setTimeout(90_000);
  const stamp = `${Date.now()}${Math.random().toString(36).slice(2, 6)}`;
  const email = `rollewarn-${stamp}@test.local`;
  const u = await rest("/auth/v1/admin/users", "POST", { email, password: PW, email_confirm: true });
  angelegt.push(u.id);
  await rest(`/rest/v1/profiles?id=eq.${u.id}`, "PATCH", { vorname: "Gf", nachname: `Rw${stamp}`, is_active: true, je_freigeschaltet: true });
  await rest(`/rest/v1/user_roles?user_id=eq.${u.id}`, "DELETE");
  await rest("/rest/v1/user_roles", "POST", { user_id: u.id, role: "geschaeftsfuehrung" });
  const sitzung = await fetch(`${API}/auth/v1/token?grant_type=password`, {
    method: "POST", headers: { apikey: ANON, "Content-Type": "application/json" }, body: JSON.stringify({ email, password: PW }),
  }).then((r) => r.json());
  const schluessel = `sb-${new URL(API).hostname.split(".")[0]}-auth-token`;
  await page.addInitScript(([k, v]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, v); }, [schluessel, JSON.stringify(sitzung)]);

  // Anlage vortäuschen (kein echtes Konto), Rollen-Update „trifft keine Zeile“
  const fremdeId = "00000000-0000-4000-8000-" + stamp.replace(/\D/g, "").slice(-12).padStart(12, "0");
  await page.route("**/functions/v1/admin-create-employee", (r) =>
    r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user_id: fremdeId, email: null, initial_password: "willroider0000", sms_status: "skipped", mail_status: "skipped" }) }));
  let rollenUpdate = 0;
  await page.route("**/rest/v1/user_roles?**", (r) => {
    if (r.request().method() === "PATCH") { rollenUpdate++; return r.fulfill({ status: 200, contentType: "application/json", body: "[]" }); }
    return r.continue();
  });

  const fehler: string[] = [];
  page.on("pageerror", (e) => fehler.push(e.message));
  await page.goto(`${APP}/admin?tab=mitarbeiter`);
  await page.getByRole("button", { name: "Neuer Mitarbeiter" }).click();
  await page.locator("#nm-vorname").fill("Neu");
  await page.locator("#nm-nachname").fill(`Rw${stamp}`);
  await page.getByRole("button", { name: "Keine", exact: true }).click();
  await page.locator("#nm-email").fill(`neu-${stamp}@test.local`);
  await expect(page.locator("#nm-rolle option", { hasText: /^Werkleiter$/ })).toBeAttached({ timeout: 15_000 });
  await page.locator("#nm-rolle").selectOption({ label: "Werkleiter" });
  await page.getByRole("button", { name: "Anlegen", exact: true }).click();

  // nur die sichtbare Meldungsliste – Radix legt kurz eine unsichtbare Vorlese-Kopie (aria-live) mit gleichem Text an
  const meldungen = page.getByLabel("Notifications (F8)");
  await expect(meldungen.getByText(`Neu Rw${stamp} angelegt – Rolle nicht gesetzt`)).toBeVisible({ timeout: 15_000 });
  await expect(meldungen.getByText(/Konto ist angelegt, aber als Mitarbeiter/)).toBeVisible();
  // nach 3 s noch da (wird nicht von einer anderen Meldung verdrängt)
  await page.waitForTimeout(3000);
  await expect(meldungen.getByText(`Neu Rw${stamp} angelegt – Rolle nicht gesetzt`)).toBeVisible();
  expect(rollenUpdate).toBe(1);
  expect(fehler).toEqual([]);
});
