const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const filter = { sender: "elk@example.test", subject: "Код входа в ЕЛК", digits: 6 };
const inbox = "https://e.mail.ru/inbox/";
const login = "https://biz.mail.ru/login/edu.fa.ru";
const extensionId = "knopka-test";

function run(context, ...files) {
  const isolate = vm.createContext({ URL, ...context });
  for (const file of files) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, "../extension", file), "utf8"), isolate, { filename: file });
  }
}

function event() {
  let listener;
  return {
    count: 0,
    addListener(callback) { this.count++; listener = callback; },
    fire: (...args) => listener(...args)
  };
}

function mailElement(attributes = {}, text = "", find = () => null) {
  return {
    textContent: text,
    innerText: text,
    getAttribute: name => attributes[name] ?? null,
    querySelector: find,
    querySelectorAll: () => []
  };
}

function mailDateLabel(timestamp, day = "Сегодня") {
  const date = new Date(timestamp);
  const time = [date.getHours(), date.getMinutes()].map(value => String(value).padStart(2, "0")).join(":");
  return `${day}, ${time}`;
}

function fixture({ savedSettings = { mailFilter: filter }, loggedIn = true } = {}) {
  let now = Date.parse("2026-01-15T12:00:00Z");
  const Clock = class extends Date { static now() { return now; } };
  const runtime = { id: extensionId, onMessage: event() };
  const mailDocuments = new Map();
  const mailTabs = new Map();
  const removed = [];
  const opened = [];
  const activated = [];
  const alarms = { create() {}, clear() {}, onAlarm: event() };
  const session = {
    value: {},
    async set(value) { this.value = structuredClone(value); },
    async get() { return structuredClone(this.value); }
  };
  let nextTabId = 50;
  let rows = [];

  function loadMail(id, url) {
    const location = new URL(url);
    const onMessage = event();
    const letter = rows.find(row => row.url === url);
    const messages = letter?.thread ?? (letter ? [letter] : []);
    const authors = messages.map(message => mailElement({ "data-letter-sender": message.headerSender ?? letter.headerSender }));
    const bodies = messages.map((message, index) => ({
      ...mailElement({}, message.body),
      closest: () => ({
        ...mailElement({ "data-message-id": message.messageId, "data-received-at": message.time }, "", selector =>
          selector.includes("letter__author") ? authors[index] : null),
        matches: () => Boolean(message.time)
      })
    }));
    const document = {
      querySelector(selector) {
        if (url === login) return selector === "input[type=password]" ? {} : null;
        if (url === inbox && !rows.length && selector.includes("data-folder-empty")) return {};
        if (!letter) return null;
        if (selector.includes("subject")) return mailElement({}, letter.subject);
        return null;
      },
      querySelectorAll(selector) {
        if (selector.includes("letter__author")) return authors;
        if (selector.includes("letter__body")) return bodies;
        if (selector !== "a[href]" || url !== inbox) return [];
        return rows.map(letter => ({
          ...mailElement({}, "", css => {
            if (css.includes("subject")) return mailElement({}, letter.subject);
            if (css.includes("author")) return mailElement({ "data-sender-email": letter.sender });
            if (css === ".llc__item_date[title]") return letter.dateLabel ? mailElement({ title: letter.dateLabel }) : null;
            return letter.time ? mailElement({ "data-received-at": letter.time }) : null;
          }),
          href: letter.url,
          matches: () => false
        }));
      }
    };
    run({ location, document, Date: Clock, browser: { runtime: { id: extensionId, onMessage } } }, "settings.js", "mail.js");
    mailDocuments.set(id, onMessage);
  }

  const tabs = {
    onUpdated: event(),
    onRemoved: event(),
    async create(options) {
      opened.push(options);
      const tab = { id: nextTabId++, url: loggedIn ? inbox : login };
      mailTabs.set(tab.id, tab);
      loadMail(tab.id, tab.url);
      return tab;
    },
    async update(id, { url, active }) {
      if (active) {
        activated.push(id);
        for (const [tabId, tab] of mailTabs) tab.active = tabId === id;
      }
      if (url) {
        mailTabs.get(id).url = url;
        loadMail(id, url);
      }
    },
    async reload(id) { loadMail(id, mailTabs.get(id).url); },
    async get(id) { return mailTabs.get(id); },
    async remove(id) { removed.push(id); mailTabs.delete(id); },
    async sendMessage(id, message) {
      return new Promise(resolve => mailDocuments.get(id).fire(message, { id: extensionId }, resolve));
    }
  };

  run({
    Date: Clock,
    browser: { runtime, tabs, alarms, storage: { local: { get: async () => savedSettings }, session } }
  }, "settings.js", "background.js");

  function send(id, scope, action = "step", extra = {}, from = "https://auth.fa.ru/confirm") {
    return new Promise(resolve => {
      const handled = runtime.onMessage.fire(
        { type: "knopka:auth", action, scope, detected: true, ready: true, ...extra },
        { url: from, tab: { id, windowId: 3 }, frameId: 0 },
        resolve
      );
      if (!handled) resolve(undefined);
    });
  }

  function newLetter(id, time, values = {}) {
    const row = {
      url: inbox + id,
      subject: filter.subject,
      sender: filter.sender,
      headerSender: filter.sender,
      time: time === null ? null : String(time),
      body: "Ваш код подтверждения: 004218",
      ...values
    };
    rows = rows.filter(existing => existing.url !== row.url);
    rows.push(row);
  }

  async function prepare(id = 1, scope = "site:auth1") {
    assert.equal((await send(id, scope)).status, "resend");
    assert.equal((await send(id, scope, "resend")).status, "click-resend");
    assert.equal((await send(id, scope, "resend")).status, "email");
    assert.equal((await send(id, scope, "request")).status, "email");
    assert.equal((await send(id, scope, "prepare")).status, "mail-check");
    assert.equal(opened.length, 1);
    assert.deepEqual(structuredClone(opened[0]), { url: login, active: false, windowId: 3 });
  }

  async function request(id = 1, scope = "site:auth1") {
    await prepare(id, scope);
    assert.equal((await send(id, scope)).status, "email-ready");
    assert.equal((await send(id, scope, "request")).status, "click-email");
    assert.equal((await send(id, scope, "request")).status, "mail");
    await send(id, scope, "sent", { requestedAt: now });
  }

  return {
    send, prepare, request, newLetter, opened, activated, removed, session, Clock,
    signIn: () => tabs.update(50, { url: inbox }),
    advance: ms => { now += ms; }
  };
}

test("старое письмо пропускается, код из нового выдаётся только исходной вкладке", async () => {
  const mail = fixture();
  mail.newLetter("old", mail.Clock.now() - 1);
  await mail.request();
  assert.equal((await mail.send(1, "site:auth1")).status, "mail");
  assert.equal((await mail.send(2, "site:auth2")).status, "busy");
  mail.advance(2000);
  mail.newLetter("fresh", mail.Clock.now(), { body: "Ваш код подтверждения: 004218\nДействует 5 минут" });
  assert.equal((await mail.send(1, "site:auth1")).status, "mail");
  assert.equal((await mail.send(1, "site:auth1")).code, "004218");
  assert.equal((await mail.send(1, "site:auth1")).status, "manual");
  assert.deepEqual(mail.removed, [50]);
  assert.equal(JSON.stringify(mail.session.value).includes("004218"), false);
});

test("два подходящих письма или письмо без подтверждённого времени не дают выбрать код", async () => {
  for (const timestampIsKnown of [true, false]) {
    const mail = fixture();
    await mail.request();
    mail.advance(2000);
    mail.newLetter("first", mail.Clock.now());
    mail.newLetter("second", timestampIsKnown ? mail.Clock.now() : null);
    assert.equal((await mail.send(1, "site:auth1")).status, "mail-ambiguous");
  }
});

test("новое письмо в секунду запроса открывается с исходными параметрами ссылки", async () => {
  const mail = fixture();
  const timestamp = Math.floor(mail.Clock.now() / 1000);
  mail.newLetter("old", timestamp, { body: "Ваш код подтверждения: 999999" });
  mail.advance(100);
  await mail.request();
  mail.advance(400);
  mail.newLetter("fresh", timestamp, { url: inbox + "fresh?folder=example" });
  assert.equal((await mail.send(1, "site:auth1")).status, "mail");
  assert.equal((await mail.send(1, "site:auth1")).code, "004218");
});

test("отправитель из списка сверяется с адресом в открытом письме", async () => {
  const mail = fixture();
  await mail.request();
  mail.advance(2000);
  mail.newLetter("wrong-header", mail.Clock.now(), { headerSender: "other@example.test" });
  assert.equal((await mail.send(1, "site:auth1")).status, "mail");
  assert.equal((await mail.send(1, "site:auth1")).status, "mail-ambiguous");
});

test("в цепочке читается только выбранное письмо с подтверждённым идентификатором", async () => {
  for (const hasMessageId of [true, false]) {
    const mail = fixture();
    await mail.request();
    mail.advance(2000);
    mail.newLetter("new", mail.Clock.now(), { thread: [
      { body: "Ваш код подтверждения: 999999" },
      { messageId: hasMessageId ? "new" : undefined, body: "Ваш код подтверждения: 004218" }
    ] });
    assert.equal((await mail.send(1, "site:auth1")).status, "mail");
    const result = await mail.send(1, "site:auth1");
    assert.equal(result.status, hasMessageId ? "code" : "mail-ambiguous");
    if (hasMessageId) assert.equal(result.code, "004218");
  }
});

test("новое письмо в существующей цепочке проходит проверку по времени самого письма", async () => {
  for (const hasFreshMessage of [true, false]) {
    const mail = fixture();
    const oldTime = mail.Clock.now() - 60_000;
    mail.newLetter("thread", oldTime);
    await mail.request();
    mail.advance(2000);
    const newTime = mail.Clock.now();
    mail.newLetter("thread", newTime, { thread: [
      { messageId: "thread", time: String(oldTime), body: "Ваш код подтверждения: 999999" },
      { time: String(hasFreshMessage ? newTime : oldTime), body: "Ваш код подтверждения: 004218" }
    ] });
    assert.equal((await mail.send(1, "site:auth1")).status, "mail");
    const result = await mail.send(1, "site:auth1");
    assert.equal(result.status, hasFreshMessage ? "code" : "mail-ambiguous");
    if (hasFreshMessage) assert.equal(result.code, "004218");
  }
});

test("когда Mail просит войти, запрос кода ждёт входа и выполняется один раз", async () => {
  const expired = fixture({ loggedIn: false });
  await expired.prepare();
  expired.advance(8000);
  assert.equal((await expired.send(1, "site:auth1")).status, "mail-sign-in");
  assert.equal((await expired.send(1, "site:auth1", "request")).status, "mail-sign-in");
  assert.deepEqual(expired.activated, [50]);
  assert.deepEqual(expired.removed, []);
  await expired.signIn();
  assert.equal((await expired.send(1, "site:auth1")).status, "email-ready");
  assert.deepEqual(expired.activated, [50, 1]);
  assert.equal((await expired.send(1, "site:auth1", "request")).status, "click-email");
  assert.equal((await expired.send(1, "site:auth1", "request")).status, "mail");
});

test("при задержке письма или смене страницы запрос не повторяется", async () => {
  const delayed = fixture();
  await delayed.request();
  assert.equal((await delayed.send(1, "site:auth1")).status, "mail");
  delayed.advance(120000);
  assert.equal((await delayed.send(1, "site:auth1")).status, "mail-timeout");
  assert.equal((await delayed.send(1, "site:auth1", "request")).status, "mail-timeout");

  const changed = fixture();
  await changed.request();
  assert.equal((await changed.send(1, "site:unrelated")).status, "challenge-changed");
  assert.equal((await changed.send(1, "site:unrelated", "request")).status, "challenge-changed");
});

test("встроенные параметры работают без настройки, сохранённые имеют приоритет", async () => {
  const mail = fixture({ savedSettings: {} });
  assert.equal(await mail.send(1, "site:auth1", "step", {}, inbox), undefined);
  assert.deepEqual(mail.opened, []);
  assert.equal((await mail.send(1, "site:auth1")).status, "resend");
  assert.deepEqual(JSON.parse(mail.session.value.serializedAttempts)[1].filter, {
    sender: "elk-auth-noreply@fa.ru", subject: "Код подтверждения", digits: 6
  });

  const customized = fixture();
  assert.equal((await customized.send(1, "site:auth1")).status, "resend");
  assert.deepEqual(JSON.parse(customized.session.value.serializedAttempts)[1].filter, filter);
});

async function exerciseAuthForm(segmented, {
  navigateAfterEmail = false,
  mailDateInTitle = false,
  emailSubmitsCodeForm = false
} = {}) {
  const mail = fixture();
  if (mailDateInTitle) {
    mail.newLetter("old-same-minute", null, { dateLabel: mailDateLabel(mail.Clock.now()), body: "Ваш код подтверждения: 999999" });
  }
  const location = new URL("https://auth.fa.ru/confirm?tab_id=auth1");
  class CodeForm {
    action = location.href;
    contains(input) { return inputs.includes(input); }
    querySelectorAll() { return []; }
  }
  const form = new CodeForm();
  const handlers = new Map();
  let stage = segmented ? "email" : "resend";
  let tick;
  let resendClicks = 0;
  let emailClicks = 0;
  const submitted = [];

  class CodeInput {
    constructor(position) {
      this.position = position;
      this.name = segmented ? "" : "otp";
      this.form = form;
      this.maxLength = segmented ? 1 : 6;
      this.parentElement = segmented ? group : null;
    }
    validity = { valid: true };
    #value = "";
    get value() { return this.#value; }
    set value(value) { this.#value = value; }
    getClientRects() { return [1]; }
    matches(selector) { return selector.startsWith("input"); }
    getAttribute(name) { return segmented && name === "aria-label" ? String(this.position) : null; }
    closest() { return null; }
    dispatchEvent() {}
  }

  const group = {
    getAttribute: name => name === "aria-label" ? "Код подтверждения" : null,
    contains: input => inputs.includes(input),
    parentElement: { contains: element => element === confirm }
  };
  const inputs = Array.from({ length: segmented ? 6 : 1 }, (_, index) => new CodeInput(index + 1));
  const value = () => inputs.map(input => input.value).join("");
  function control(label, visible, click) {
    const button = {
      innerText: label,
      form,
      getAttribute: () => null,
      getClientRects: () => visible() ? [1] : [],
      matches: () => label === "Подтвердить" && value().length !== 6,
      closest: () => null,
      click: () => click(button)
    };
    return button;
  }
  const visibleCode = () => stage === "confirm" || (segmented && stage === "email");
  const confirm = control("Подтвердить", visibleCode, () => { submitted.push(value()); });
  const buttons = [
    control("Отправить код повторно", () => stage === "resend", () => { resendClicks++; stage = "email"; }),
    control(segmented ? "E-mail" : "Отправить код на Email", () => stage === "email", submitter => {
      emailClicks++;
      if (emailSubmitsCodeForm) handlers.get("submit")({ target: form, submitter, isTrusted: true });
      stage = "confirm";
      mail.advance(2000);
      const now = mail.Clock.now();
      if (mailDateInTitle) {
        mail.newLetter("older-than-request", null, {
          dateLabel: mailDateLabel(now - 60_000),
          body: "Ваш код подтверждения: 888888"
        });
        mail.newLetter("current", null, { dateLabel: mailDateLabel(now) });
      } else {
        mail.newLetter("current", now);
      }
    }),
    confirm
  ];
  const document = {
    body: { append() {} },
    createElement: () => ({ setAttribute() {} }),
    addEventListener: (name, callback) => handlers.set(name, callback),
    querySelectorAll: selector => selector.startsWith("input:not") ? (visibleCode() ? inputs : []) : buttons
  };
  run({
    browser: { runtime: { async sendMessage({ scope, action, ...details }) {
      if (navigateAfterEmail && action === "sent") {
        await new Promise(setImmediate);
        if (stage === "confirm") return undefined;
      }
      return mail.send(1, scope, action, details);
    } } },
    Date: mail.Clock,
    location,
    document,
    Event,
    crypto,
    HTMLInputElement: CodeInput,
    HTMLFormElement: CodeForm,
    getComputedStyle: () => ({ visibility: "visible" }),
    setTimeout,
    setInterval: callback => { tick = callback; }
  }, "auth.js");

  await new Promise(setImmediate);
  assert.equal(resendClicks, segmented ? 0 : 1);
  if (!segmented) await tick();
  assert.equal(mail.opened.length, 1);
  assert.equal(emailClicks, 0);
  await tick();
  assert.equal(emailClicks, 1);
  await tick();
  await tick();
  assert.deepEqual(submitted, ["004218"]);
  await tick();
  assert.equal(resendClicks, segmented ? 0 : 1);
  assert.equal(emailClicks, 1);
  assert.deepEqual(submitted, ["004218"]);
}

test("форма ЕЛК запрашивает письмо один раз и подтверждает код после заполнения", () => exerciseAuthForm(false));
test("кнопка E-mail и шесть пронумерованных полей работают без отдельной кнопки повтора", () => exerciseAuthForm(true));
test("код заполняется, даже если нажатие E-mail прерывает сообщения со старой страницы", () =>
  exerciseAuthForm(false, { navigateAfterEmail: true }));
test("форма ЕЛК получает новый код, когда Mail указывает время письма только в подсказке", () =>
  exerciseAuthForm(true, { mailDateInTitle: true }));
test("автоматический запрос E-mail через форму с полями кода не отменяет попытку", () =>
  exerciseAuthForm(true, { emailSubmitsCodeForm: true }));

test("повторная инъекция скриптов Mail в один документ регистрирует один обработчик", () => {
  const onMessage = event();
  run({ browser: { runtime: { id: extensionId, onMessage } } }, "settings.js", "mail.js", "settings.js", "mail.js");
  assert.equal(onMessage.count, 1);
});
