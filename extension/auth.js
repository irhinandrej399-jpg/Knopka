(() => {
  const documentId = `document:${crypto.randomUUID()}`;
  const RESEND = "отправить код повторно";
  const EMAIL = "отправить код на email";
  const SHORT_EMAIL = "e-mail";
  const EMAIL_SENT = /введите код(?: подтверждения)?,?\s+отправленный\s+на\s+\S+@\S+/iu;
  const CONFIRM = "подтвердить";
  const CODE_LABEL = /^(?:введите )?(?:код|код подтверждения|код из письма|одноразовый код)[\s*:]*$/iu;
  const TEXT_INPUT = "input:not([type]), input[type=text], input[type=tel], input[type=number], input[type=password]";
  const CONTROL_SELECTOR = "button, a[href], [role=button], [role=menuitem], input[type=submit], input[type=button]";
  const STATUS = {
    setup: "Knopka: откройте расширение в панели Safari и укажите параметры письма.",
    resend: "Knopka: ждём, когда ЕЛК разрешит запросить код повторно.",
    email: "Knopka: ждём вариант отправки кода на email.",
    "mail-sign-in": "Knopka: войдите в открывшейся вкладке Mail. После входа Knopka продолжит.",
    mail: "Knopka: ждём письмо с кодом в университетской почте.",
    submitted: "Knopka: код передан в ЕЛК на проверку.",
    manual: "Knopka: продолжите вход вручную.",
    busy: "Knopka: вход уже выполняется в другой вкладке. Здесь введите код вручную.",
    "challenge-changed": "Knopka: страница подтверждения изменилась. Введите код вручную.",
    "resend-timeout": "Knopka: кнопка повторной отправки недоступна. Продолжите вручную.",
    "email-timeout": "Knopka: вариант отправки на email не найден. Продолжите вручную.",
    "form-timeout": "Knopka: не удалось определить поле кода в ЕЛК. Продолжите вручную.",
    "mail-unavailable": "Knopka: не удалось открыть или распознать входящие. Проверьте вход в Mail и продолжите вручную.",
    "mail-login": "Knopka: войдите в открывшейся вкладке Mail и начните новый вход в ЕЛК.",
    "mail-timeout": "Knopka: подходящее письмо не найдено за две минуты. Введите код вручную.",
    "mail-ambiguous": "Knopka: письмо или код нельзя определить однозначно. Введите код вручную.",
    "mail-closed": "Knopka: вкладка с почтой закрыта. Введите код вручную.",
    error: "Knopka: автоматизация остановилась. Продолжите вручную."
  };

  let running = false;
  let tracking = false;
  let terminalScope;
  let manualScope;
  let automaticSubmitter;
  let statusElement;

  function show(status) {
    if (!statusElement) {
      statusElement = document.createElement("div");
      statusElement.id = "knopka-status";
      statusElement.setAttribute("role", "status");
      document.body.append(statusElement);
    }
    const text = STATUS[status] ?? "";
    if (statusElement.textContent !== text) statusElement.textContent = text;
  }

  function label(value) {
    return String(value ?? "").trim().replace(/\s+/gu, " ").toLowerCase();
  }

  function shown(element) {
    return element.getClientRects().length > 0 && getComputedStyle(element).visibility === "visible";
  }

  function enabled(element) {
    return element && !element.matches(":disabled") && !element.closest("[aria-disabled=true], [inert]");
  }

  function controlLabel(element) {
    return label(element.getAttribute("aria-label") || element.innerText || element.value);
  }

  function uniqueControl(text) {
    const matches = [...document.querySelectorAll(CONTROL_SELECTOR)]
      .filter(element => shown(element) && controlLabel(element) === text);
    return matches.length === 1 ? matches[0] : null;
  }

  function accessibleLabel(element) {
    const ids = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/u).filter(Boolean);
    return label(element.getAttribute("aria-label") || ids.map(id => document.getElementById(id)?.textContent).join(" "));
  }

  function inputLabels(input) {
    return [accessibleLabel(input), input.placeholder, input.title, ...[...(input.labels ?? [])].map(item => item.innerText)].map(label);
  }

  function codeInput(input) {
    if (!input.matches(TEXT_INPUT)) return false;
    const codeIdentifier = /^(?:otp|code|totp|(?:email|verification|confirmation|otp)[-_]?code|email[-_]?otp)$/iu;
    if (input.autocomplete === "one-time-code" || codeIdentifier.test(input.name) || codeIdentifier.test(input.id)) return true;
    return inputLabels(input).some(text => CODE_LABEL.test(text));
  }

  function segmentedCode(candidates, confirm) {
    const numbered = candidates.flatMap(input => {
      const position = inputLabels(input).find(text => /^(?:[1-9]|10)$/u.test(text));
      return position ? [{ input, position: Number(position) }] : [];
    }).sort((left, right) => left.position - right.position);
    if (numbered.length < 4 || numbered.some(({ position }, index) => position !== index + 1)) return [];
    const inputs = numbered.map(({ input }) => input);
    for (let group = inputs[0].parentElement; group && group !== document.body; group = group.parentElement) {
      if (CODE_LABEL.test(accessibleLabel(group)) && inputs.every(input => group.contains(input))) {
        return group.parentElement?.contains(confirm) ? inputs : [];
      }
    }
    const form = inputs[0].form;
    const titled = [...document.querySelectorAll("h1, h2, h3, [role=heading], legend")]
      .some(element => shown(element) && CODE_LABEL.test(label(element.innerText)));
    return form && titled && (confirm.form ?? confirm.closest("form")) === form &&
      inputs.every(input => input.form === form) ? inputs : [];
  }

  function controls() {
    const resend = uniqueControl(RESEND);
    const confirm = uniqueControl(CONFIRM);
    const candidates = [...document.querySelectorAll(TEXT_INPUT)].filter(shown);
    let inputs = confirm ? segmentedCode(candidates, confirm) : [];
    if (confirm && !inputs.length) {
      const standalone = candidates.filter(codeInput);
      if (standalone.length === 1 && standalone[0].form &&
          (confirm.form ?? confirm.closest("form")) === standalone[0].form) inputs = standalone;
    }
    const email = uniqueControl(EMAIL) ?? (inputs.length ? uniqueControl(SHORT_EMAIL) : null);
    const ready = inputs.length > 0 && inputs.every(input => enabled(input) && !input.readOnly && !input.value);
    return { resend, email, confirm, inputs, ready, detected: Boolean(resend || email || inputs.length) };
  }

  function scopeFor(page) {
    const url = new URL(location.href);
    const values = [url.searchParams.get("tab_id")];
    const form = page.inputs[0]?.form ?? page.confirm?.closest("form") ?? page.resend?.closest("form") ?? page.email?.closest("form");
    if (form) {
      const action = new URL(form.action, location.href);
      if (action.origin === url.origin) values.push(action.searchParams.get("tab_id"));
    }
    const identifiers = new Set(values.filter(Boolean));
    const [identifier] = identifiers;
    return identifiers.size === 1 && /^[\w-]{4,128}$/u.test(identifier) ? `site:${identifier}` : documentId;
  }

  function send(action, scope, details = {}) {
    return browser.runtime.sendMessage({ type: "knopka:auth", action, scope, ...details });
  }

  function sameChallenge(scope, page) {
    return manualScope !== scope && scopeFor(page) === scope;
  }

  async function clickOnce(scope, page, field, action, authorized) {
    if (!enabled(page[field])) return;
    const response = await send(action, scope);
    if (response?.status !== authorized) return;
    const current = controls();
    if (sameChallenge(scope, current) && enabled(current[field])) {
      automaticSubmitter = current[field];
      try {
        automaticSubmitter.click();
      } finally {
        automaticSubmitter = undefined;
      }
    } else {
      await send("cancel", scope);
    }
  }

  async function submitCode(scope, code) {
    const page = controls();
    if (!page.ready || !sameChallenge(scope, page) || !/^[0-9]{4,10}$/u.test(code)) return false;
    const { inputs } = page;
    const values = inputs.length === 1 ? [code] : [...code];
    if (inputs.length !== values.length || inputs.some((input, index) =>
      values[index].length < input.minLength || (input.maxLength >= 0 && values[index].length > input.maxLength))) return false;
    const { set } = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    for (const [index, input] of inputs.entries()) {
      if (input.isConnected === false || input.value) return false;
      set.call(input, values[index]);
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await new Promise(resolve => setTimeout(resolve, 0));
    const current = controls();
    if (!sameChallenge(scope, current) || !enabled(current.confirm) || current.inputs.length !== inputs.length ||
        inputs.some((input, index) => current.inputs[index] !== input || input.value !== values[index] || !input.validity.valid)) return false;
    current.confirm.click();
    return true;
  }

  async function tick() {
    if (running) return;
    const page = controls();
    if (!tracking && !page.detected) return;
    const scope = scopeFor(page);
    if (terminalScope === scope || manualScope === scope) return;
    running = true;
    try {
      const emailChallenge = page.ready && EMAIL_SENT.test(document.body.innerText);
      const response = await send("step", scope, { detected: page.detected, emailChallenge });
      if (!response || !sameChallenge(scope, controls())) return;
      const { status } = response;
      tracking = ["resend", "email", "mail-sign-in", "mail"].includes(status);
      if (status === "code") {
        terminalScope = scope;
        show(await submitCode(scope, response.code) ? "submitted" : "manual");
        return;
      }
      show(status);
      if (status === "resend" && !enabled(page.email)) {
        await clickOnce(scope, page, "resend", "resend", "click-resend");
      } else if ((status === "resend" || status === "email") && enabled(page.email)) {
        await clickOnce(scope, page, "email", "request", "click-email");
      } else if (!tracking && status !== "setup" && status !== "idle") {
        terminalScope = scope;
      }
    } catch {
      terminalScope = scope;
      show("error");
    } finally {
      running = false;
    }
  }

  function goManual(competingRequest = false) {
    const scope = scopeFor(controls());
    manualScope = scope;
    tracking = false;
    void send("cancel", scope, { competingRequest }).catch(() => {});
    show("manual");
  }

  document.addEventListener("input", event => {
    if (event.isTrusted && event.target instanceof HTMLInputElement && controls().inputs.includes(event.target)) goManual();
  }, true);

  document.addEventListener("click", event => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const control = event.target.closest(CONTROL_SELECTOR);
    if (!control) return;
    const page = controls();
    if (page.detected && [page.resend, page.email, page.confirm].includes(control)) goManual(control === page.email);
  }, true);

  document.addEventListener("submit", event => {
    if (!event.isTrusted || !(event.target instanceof HTMLFormElement)) return;
    // Safari dispatches a trusted submit event even when Knopka clicks the request button.
    if (automaticSubmitter && event.submitter === automaticSubmitter) return;
    const page = controls();
    if ([...event.target.querySelectorAll("input[type=password]")].some(input => !codeInput(input) && !page.inputs.includes(input))) {
      terminalScope = undefined;
      manualScope = undefined;
      tracking = false;
      void send("reset", scopeFor(page)).catch(() => {});
      return;
    }
    if (page.inputs.some(input => event.target.contains(input)) && !terminalScope) goManual();
  }, true);

  void tick();
  setInterval(tick, 800);
})();
