// Scripted checks of the Settings window (settings.html?test, development only).
import { expect, run, sleep, test, until } from "./selftest";
import type { Settings } from "./settings";

const w = window as unknown as { __settings: { S: Settings; showPage(p: string): void } };
const S = () => w.__settings.S;
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const click = (sel: string) => $(sel).click();
const visible = (sel: string) => !!$(sel)?.offsetParent;

test("Dock y mascotas: no se pueden apagar los dos a la vez", async () => {
  w.__settings.showPage("dock");
  if (S().view !== "dock") {
    // Start from the default: only the dock.
    if (!$<HTMLInputElement>("#dockOn").checked) click("#dockOn");
    if ($<HTMLInputElement>("#petsOn").checked) click("#petsOn");
  }
  await sleep(50);
  expect(S().view === "dock", `empieza en solo dock (view ${S().view})`);
  expect($<HTMLInputElement>("#dockOn").disabled, "el dock, único visible, no se puede apagar");
  click("#petsOn");
  expect(S().view === "both", `con mascotas: ambos (view ${S().view})`);
  expect(!$<HTMLInputElement>("#dockOn").disabled, "ahora sí se puede apagar el dock");
  click("#dockOn");
  expect(S().view === "pets", `sin dock: solo mascotas (view ${S().view})`);
  expect($<HTMLInputElement>("#petsOn").disabled, "y las mascotas quedan fijas");
  expect($('[data-state-of="dock"]').classList.contains("on") === false, "el punto del menú del dock se apaga");
  click("#dockOn");
  click("#petsOn");
  expect(S().view === "dock", "vuelta a solo dock");
});

test("El personaje del modo travieso se elige con las tarjetas de splash", async () => {
  w.__settings.showPage("mischief");
  await until(() => visible("#mischiefTheme canvas"), 1000, "ver las tarjetas");
  expect(document.querySelectorAll("#mischiefTheme .option").length === 7, "«El de siempre» y los seis personajes");
  click('#mischiefTheme [data-v="cat"]');
  expect(S().mischiefTheme === "cat", `elegido el gatete (${S().mischiefTheme})`);
  expect($('#mischiefTheme [data-v="cat"]').getAttribute("aria-checked") === "true", "marcado como elegido");
  click('#mischiefTheme [data-v="auto"]');
  expect($('#mischiefTheme [data-v="auto"] .option-text span').textContent!.startsWith("El de Personajes"), "«El de siempre» dice cuál es");
});

test("Con el modo travieso apagado se puede dejar configurado", async () => {
  w.__settings.showPage("mischief");
  if ($<HTMLInputElement>("#mischief").checked) click("#mischief");
  expect($('[data-body="mischief"]').classList.contains("off"), "la página se atenúa");
  click('#mischiefLevel [data-v="chaos"]');
  expect(S().mischiefLevel === "chaos", "pero el nivel se cambia igual");
  expect($("#mischiefLevel-help").textContent!.includes("enfada"), "con su explicación");
  click('#mischiefLevel [data-v="normal"]');
});

test("Un guardado antiguo que vuelve no deshace «Mostrar también las dormidas»", async () => {
  w.__settings.showPage("conversations");
  const before = S().showAllOpen;
  const old = { ...S() };
  click("#showAllOpen");
  expect(S().showAllOpen === !before, "cambia al hacer clic");
  // The echo of a save made before the click arrives late.
  window.dispatchEvent(new CustomEvent("pet-settings", { detail: old }));
  await sleep(20);
  expect(S().showAllOpen === !before, "el eco viejo no lo pisa");
  expect($<HTMLInputElement>("#showAllOpen").checked === !before, "y el interruptor sigue igual");
  await sleep(300);
  click("#showAllOpen");
  expect(S().showAllOpen === before, "y se deshace al volver a pulsarlo");
});

test("Cada página enseña su vista previa", async () => {
  for (const [p, pv] of [["mischief", "#pv-mischief"], ["pets", "#pv-pets"], ["characters", "#pv-dock"], ["general", "#pv-dock"]]) {
    w.__settings.showPage(p);
    expect(visible(pv), `${p} → ${pv}`);
  }
});

await sleep(300);
await run("Ajustes");
