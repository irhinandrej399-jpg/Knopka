globalThis.knopkaSettings ??= (() => {
  const AUTH_ORIGIN = "https://auth.fa.ru";
  const UNIVERSITY_MAIL_URL = "https://biz.mail.ru/login/edu.fa.ru";
  const MAIL_ORIGINS = ["https://e.mail.ru", "https://biz.mail.ru"];
  const DEFAULT_MAIL_FILTER = {
    sender: "elk-auth-noreply@fa.ru",
    subject: "Код подтверждения",
    digits: 6
  };

  function normalizedText(value) {
    return String(value ?? "").replace(/\s+/gu, " ").trim();
  }

  function settingsFrom(values) {
    const sender = normalizedText(values?.sender).toLowerCase();
    const subject = normalizedText(values?.subject);
    const digits = Number(values?.digits);
    if (!/^[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/iu.test(sender) || !subject ||
        !Number.isInteger(digits) || digits < 4 || digits > 10) {
      return null;
    }
    return { sender, subject, digits };
  }

  async function loadMailFilter() {
    const { mailFilter } = await browser.storage.local.get("mailFilter");
    return settingsFrom(mailFilter ?? DEFAULT_MAIL_FILTER);
  }

  function urlFrom(value) {
    try {
      return new URL(value);
    } catch {
      return null;
    }
  }

  function isMailOrigin(value) {
    return MAIL_ORIGINS.includes(urlFrom(value)?.origin);
  }

  function letterUrl(value) {
    const url = urlFrom(value);
    if (!url || !isMailOrigin(url.href) || !/^\/(?:inbox|message)\/[\w:%-]+\/?$/u.test(url.pathname)) {
      return null;
    }
    return `${url.origin}${url.pathname.replace(/\/$/u, "")}`;
  }

  return { AUTH_ORIGIN, UNIVERSITY_MAIL_URL, normalizedText, settingsFrom, loadMailFilter, urlFrom, isMailOrigin, letterUrl };
})();
