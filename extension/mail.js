(() => {
  if (globalThis.knopkaMailListenerInstalled) return;

  const { letterUrl, normalizedText, settingsFrom } = globalThis.knopkaSettings;
  const ROW_SUBJECT = ".llc__subject, [data-subject]";
  const ROW_AUTHOR = ".llc__author, [data-sender-email]";
  const HEADER_SUBJECT = ".thread-subject, .letter__subject, h1[data-subject], [data-letter-subject]";
  const HEADER_AUTHOR = ".letter__author, .letter__contact-item, [data-letter-sender]";
  const BODY = ".letter-body__content, .letter__body, [data-letter-body]";
  const MESSAGE = ".letter, [data-message-id], [data-letter-id]";
  const ADDRESS = /^[\w.+-]+@[a-z\d-]+(?:\.[a-z\d-]+)+$/iu;

  function subjectOf(element) {
    return normalizedText(element?.getAttribute("data-subject") ||
      element?.getAttribute("data-letter-subject") || element?.textContent);
  }

  function senderOf(element) {
    if (!element) return null;
    const addresses = new Set();
    const record = value => {
      const text = normalizedText(value);
      const address = text.match(/<([^<>]+)>\s*$/u)?.[1] ?? text;
      if (ADDRESS.test(address)) addresses.add(address.toLowerCase());
    };
    const items = [element, ...element.querySelectorAll(".letter-contact[data-qa-title], [data-email], [title], a[href^='mailto:']")];
    for (const item of items) {
      record(item.getAttribute("data-sender-email"));
      record(item.getAttribute("data-letter-sender"));
      record(item.getAttribute("data-email"));
      record(item.getAttribute("title"));
      if (item.classList?.contains("letter-contact")) record(item.getAttribute("data-qa-title"));
      const href = item.getAttribute("href");
      if (href?.startsWith("mailto:")) record(href.slice(7).split("?")[0]);
    }
    if (!addresses.size) record(element.textContent);
    return addresses.size === 1 ? [...addresses][0] : null;
  }

  function inboxResult(filter) {
    for (const row of document.querySelectorAll("a[href]")) {
      const url = letterUrl(row.href);
      if (!url || new URL(url).origin !== location.origin) continue;
      if (subjectOf(row.querySelector(ROW_SUBJECT)) !== filter.subject) continue;
      const sender = senderOf(row.querySelector(ROW_AUTHOR));
      if (sender && sender !== filter.sender) continue;
      return { status: "letter", url: row.href };
    }
    return { status: "inbox" };
  }

  function codeFrom(text, digits) {
    const candidate = `(?<![\\p{L}\\p{N}])[0-9]{${digits}}(?![\\p{L}\\p{N}])`;
    const standalone = new RegExp(`^\\s*${candidate}\\s*$`, "u");
    const codeLabel = /(?:^|[^\p{L}])(?:код(?:ом)?|otp)(?=$|[^\p{L}])/iu;
    const codes = new Set();
    for (const line of text.split(/\r?\n/u)) {
      if (!codeLabel.test(line) && !standalone.test(line)) continue;
      for (const [code] of line.matchAll(new RegExp(candidate, "gu"))) codes.add(code);
    }
    return codes.size === 1 ? [...codes][0] : null;
  }

  function letterResult(filter) {
    const subject = subjectOf(document.querySelector(HEADER_SUBJECT));
    const message = document.querySelector(".thread__letter_first") ?? document.querySelector(MESSAGE) ?? document;
    const sender = senderOf(message.querySelector(HEADER_AUTHOR));
    const bodies = [...message.querySelectorAll(BODY)].filter(element => !element.querySelector(BODY));
    if (!subject || !sender || !bodies.length) return { status: "loading" };
    if (subject !== filter.subject || sender !== filter.sender || bodies.length !== 1) return { status: "ambiguous" };

    const [body] = bodies;
    const frame = body.querySelector("iframe");
    const text = frame ? frame.contentDocument?.body?.innerText : body.innerText;
    if (!text) return { status: "loading" };

    const code = codeFrom(text, filter.digits);
    return code ? { status: "code", code } : { status: "ambiguous" };
  }

  function inspect({ filter, url }) {
    if (!settingsFrom(filter)) return { status: "loading" };
    if (location.pathname.startsWith("/login/") && document.querySelector("input[type=password]")) return { status: "login" };
    if (url && letterUrl(location.href) === url) return letterResult(filter);
    if (!url && /^\/inbox\/?$/u.test(location.pathname)) return inboxResult(filter);
    return { status: "loading" };
  }

  browser.runtime.onMessage.addListener((message, sender, respond) => {
    if (message?.type !== "knopka:inspect-mail" || sender.id !== browser.runtime.id) return false;
    respond(inspect(message));
    return false;
  });
  globalThis.knopkaMailListenerInstalled = true;
})();
