const { AUTH_ORIGIN, UNIVERSITY_MAIL_URL, loadMailFilter, urlFrom, isMailOrigin, letterUrl } = globalThis.knopkaSettings;
const ATTEMPT_ALARM = "knopka-attempt-";
const MAIL_DELAY_MS = 1000;
const PHASE_LIMITS = {
  resend: 70_000,
  email: 25_000,
  "mail-sign-in": 120_000,
  mail: 120_000
};
let pending = Promise.resolve();

function serialize(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}

async function loadAttempts() {
  const { attempts, serializedAttempts } = await browser.storage.session.get(["attempts", "serializedAttempts"]);
  if (serializedAttempts !== undefined) return JSON.parse(serializedAttempts);
  if (attempts === undefined) return {};

  await saveAttempts(attempts);
  await browser.storage.session.remove("attempts");
  return attempts;
}

async function saveAttempts(attempts) {
  // Safari's quota calculation uses different lengths for stored and replaced non-ASCII values.
  const serializedAttempts = JSON.stringify(attempts).replace(/[^\x00-\x7f]/g, character =>
    `\\u${character.charCodeAt(0).toString(16).padStart(4, "0")}`);
  await browser.storage.session.set({ serializedAttempts });
}

async function setPhase(attempts, tabId, attempt, phase) {
  attempt.phase = phase;
  attempt.deadline = Date.now() + PHASE_LIMITS[phase];
  attempts[tabId] = attempt;
  await saveAttempts(attempts);
  await browser.alarms.create(`${ATTEMPT_ALARM}${tabId}`, { when: attempt.deadline });
}

async function closeMail(tabId) {
  if (tabId === undefined) return;
  try {
    const tab = await browser.tabs.get(tabId);
    if (isMailOrigin(tab.url ?? tab.pendingUrl)) await browser.tabs.remove(tabId);
  } catch {
    // The tab may already have been closed.
  }
}

async function finish(attempts, tabId, scope, status) {
  const mailTabId = attempts[tabId]?.mailTabId;
  attempts[tabId] = { scope, status };
  await saveAttempts(attempts);
  await browser.alarms.clear(`${ATTEMPT_ALARM}${tabId}`);
  if (status !== "mail-login") await closeMail(mailTabId);
  return { status };
}

function timeoutStatus(attempt) {
  if (attempt.phase === "resend") return "resend-timeout";
  if (attempt.phase === "email") return "email-timeout";
  if (attempt.phase === "mail-sign-in") return "mail-login";
  if (attempt.mailOpenAt === undefined) return "form-timeout";
  if (attempt.mailTabId === undefined) return "mail-unavailable";
  return attempt.sawInbox || attempt.letterUrl ? "mail-timeout" : "mail-unavailable";
}

async function pollMail(attempts, tab, attempt) {
  if (attempt.mailTabId === undefined) {
    if (Date.now() < attempt.mailOpenAt) return { status: attempt.phase };
    const mailTab = await browser.tabs.create({
      url: UNIVERSITY_MAIL_URL, active: false, windowId: tab.windowId
    });
    attempt.mailTabId = mailTab.id;
    attempt.mailOpenedAt = Date.now();
    await saveAttempts(attempts);
    return { status: attempt.phase };
  }
  if (Date.now() - attempt.mailOpenedAt < MAIL_DELAY_MS) return { status: attempt.phase };

  let result;
  try {
    result = await browser.tabs.sendMessage(attempt.mailTabId, {
      type: "knopka:inspect-mail",
      filter: attempt.filter,
      url: attempt.letterUrl
    }, { frameId: 0 });
  } catch {
    return { status: attempt.phase };
  }
  if (Date.now() >= attempt.deadline) {
    return finish(attempts, tab.id, attempt.scope, timeoutStatus(attempt));
  }

  if (attempt.phase === "mail-sign-in" && ["inbox", "letter"].includes(result?.status)) {
    await setPhase(attempts, tab.id, attempt, "mail");
    if ((await browser.tabs.get(attempt.mailTabId)).active) {
      await browser.tabs.update(tab.id, { active: true });
    }
  }

  switch (result?.status) {
    case "login":
      if (attempt.phase === "mail-sign-in" || Date.now() - attempt.mailOpenedAt < 8_000) break;
      await browser.tabs.update(attempt.mailTabId, { active: true });
      await setPhase(attempts, tab.id, attempt, "mail-sign-in");
      return { status: "mail-sign-in" };
    case "inbox":
      if (!attempt.sawInbox || Date.now() - attempt.lastInboxRefreshAt >= 15_000) {
        const reload = attempt.sawInbox;
        attempt.sawInbox = true;
        attempt.lastInboxRefreshAt = Date.now();
        await saveAttempts(attempts);
        if (reload) await browser.tabs.reload(attempt.mailTabId);
      }
      break;
    case "letter": {
      const url = letterUrl(result.url);
      if (attempt.letterUrl || !url) break;
      attempt.letterUrl = url;
      await saveAttempts(attempts);
      const { origin, pathname, search } = new URL(result.url);
      await browser.tabs.update(attempt.mailTabId, { url: origin + pathname + search });
      break;
    }
    case "ambiguous":
      return finish(attempts, tab.id, attempt.scope, "mail-ambiguous");
    case "code":
      if (attempt.letterUrl && typeof result.code === "string" &&
          new RegExp(`^[0-9]{${attempt.filter.digits}}$`, "u").test(result.code)) {
        await finish(attempts, tab.id, attempt.scope, "manual");
        return { status: "code", code: result.code };
      }
      break;
  }
  return { status: attempt.phase };
}

async function handleAuth(message, tab) {
  const attempts = await loadAttempts();
  const { scope } = message;
  let attempt = attempts[tab.id];

  if (message.action === "reset") {
    if (attempt) {
      await finish(attempts, tab.id, attempt.scope, "manual");
      delete attempts[tab.id];
      await saveAttempts(attempts);
    }
    return { status: "idle" };
  }
  if (message.action === "cancel") {
    if (message.competingRequest) {
      for (const [otherId, other] of Object.entries(attempts)) {
        if (Number(otherId) !== tab.id && other.phase) {
          await finish(attempts, Number(otherId), other.scope, "mail-ambiguous");
        }
      }
    }
    return finish(attempts, tab.id, scope, "manual");
  }

  if (attempt?.phase && !Object.hasOwn(PHASE_LIMITS, attempt.phase)) {
    return finish(attempts, tab.id, scope, "challenge-changed");
  }
  if (attempt?.phase && Date.now() >= attempt.deadline) {
    return finish(attempts, tab.id, attempt.scope, timeoutStatus(attempt));
  }
  if (attempt && attempt.scope !== scope) {
    // A site-issued tab identifier can confirm a new challenge. A document ID cannot.
    if (attempt.phase || !attempt.scope.startsWith("site:") || !scope.startsWith("site:")) {
      return finish(attempts, tab.id, scope, "challenge-changed");
    }
    attempt = undefined;
  }

  if (!attempt) {
    if (message.action !== "step" || !message.detected) return { status: "idle" };
    for (const [otherId, other] of Object.entries(attempts)) {
      if (!other.phase) continue;
      if (Date.now() < other.deadline) return finish(attempts, tab.id, scope, "busy");
      await finish(attempts, Number(otherId), other.scope, timeoutStatus(other));
    }
    const filter = await loadMailFilter();
    if (!filter) return { status: "setup" };
    attempt = { scope, filter };
    await setPhase(attempts, tab.id, attempt, "resend");
  }

  if (message.action === "resend" && attempt.phase === "resend") {
    await setPhase(attempts, tab.id, attempt, "email");
    return { status: "click-resend" };
  }
  if (message.action === "request" && ["resend", "email"].includes(attempt.phase)) {
    await setPhase(attempts, tab.id, attempt, "mail");
    return { status: "click-email" };
  }
  if (message.action === "step" && message.emailChallenge && ["mail", "mail-sign-in"].includes(attempt.phase)) {
    if (attempt.mailOpenAt === undefined) {
      attempt.mailOpenAt = Date.now() + MAIL_DELAY_MS;
      await saveAttempts(attempts);
    }
    return pollMail(attempts, tab, attempt);
  }
  return { status: attempt.phase ?? attempt.status };
}

browser.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== "knopka:auth" || (sender.frameId ?? 0) !== 0 ||
      urlFrom(sender.url ?? sender.tab?.url)?.origin !== AUTH_ORIGIN ||
      !Number.isInteger(sender.tab?.id) || typeof message.scope !== "string") return false;

  serialize(async () => {
    try {
      return await handleAuth(message, sender.tab);
    } catch {
      const attempts = await loadAttempts();
      return finish(attempts, sender.tab.id, message.scope, "error");
    }
  }).then(respond, () => respond({ status: "error" }));
  return true;
});

browser.alarms.onAlarm.addListener(({ name }) => {
  if (!name.startsWith(ATTEMPT_ALARM)) return;
  const tabId = Number(name.slice(ATTEMPT_ALARM.length));
  void serialize(async () => {
    const attempts = await loadAttempts();
    const attempt = attempts[tabId];
    if (attempt?.phase && Date.now() >= attempt.deadline) {
      await finish(attempts, tabId, attempt.scope, timeoutStatus(attempt));
    }
  });
});

function forgetTab(tabId, closed) {
  void serialize(async () => {
    const attempts = await loadAttempts();
    const attempt = attempts[tabId];
    if (attempt) {
      await finish(attempts, tabId, attempt.scope, "manual");
      delete attempts[tabId];
      await saveAttempts(attempts);
    }
    if (!closed) return;
    const origin = Object.entries(attempts).find(([, active]) => active.mailTabId === tabId);
    if (origin) await finish(attempts, Number(origin[0]), origin[1].scope, "mail-closed");
  });
}

browser.tabs.onRemoved.addListener(tabId => forgetTab(tabId, true));
browser.tabs.onUpdated.addListener((tabId, change) => {
  if (change.url && urlFrom(change.url)?.origin !== AUTH_ORIGIN) forgetTab(tabId, false);
});
