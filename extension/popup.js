const { settingsFrom, loadMailFilter } = globalThis.knopkaSettings;
const form = document.querySelector("form");
const output = document.querySelector("output");

loadMailFilter().then(settings => {
  if (!settings) return;
  for (const [name, value] of Object.entries(settings)) {
    form.elements.namedItem(name).value = value;
  }
}).catch(() => {
  output.textContent = "Не удалось прочитать настройки расширения.";
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  const mailFilter = settingsFrom(Object.fromEntries(new FormData(form)));
  if (!mailFilter) {
    output.textContent = "Проверьте адрес отправителя, тему и длину кода.";
    return;
  }
  try {
    await browser.storage.local.set({ mailFilter });
    output.textContent = "Сохранено. Можно начать новый вход в ЕЛК.";
  } catch {
    output.textContent = "Не удалось сохранить настройки расширения.";
  }
});
