/**
 * Redwan's Method Exam Bot — Direct Login (Gmail + Pass), Auto-Detect Courses/Exams,
 * Direct Real PDF Export (Optimized for Low KV Usage)
 */

const SITE_ORIGIN = "https://www.redwansmethod.com";
const ADMIN_USERNAME = "jacksparrow995";
const EXAMS_PER_PAGE = 8;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Setup Webhook
    if (url.pathname === "/setup") {
      if (!env.BOT_TOKEN) return new Response("BOT_TOKEN missing!", { status: 500 });
      const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ url: `${url.origin}/webhook` }),
      });
      return new Response(await res.text(), {
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    // 2. Telegram Webhook
    if (url.pathname === "/webhook" && request.method === "POST") {
      try {
        const update = await request.json();
        ctx.waitUntil(handleUpdate(update, env));
        return new Response("OK", { status: 200 });
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
    }

    return new Response("Redwan's Method PDF Bot is running!", { status: 200 });
  },
};

async function handleUpdate(update, env) {
  if (update.message) await handleMessage(update.message, env);
  else if (update.callback_query) await handleCallback(update.callback_query, env);
}

/* ===========================
   ACCESS & STORAGE (KV)
=========================== */
async function getAdminId(env) {
  if (env.ADMIN_ID) return String(env.ADMIN_ID).trim();
  return (await env.BOT_KV.get("admin_id")) || null;
}

async function isAdmin(userId, env) {
  return String(userId) === (await getAdminId(env));
}

async function isApproved(userId, env) {
  if (await isAdmin(userId, env)) return true;
  const list = JSON.parse((await env.BOT_KV.get("approved_users")) || "[]");
  return list.includes(String(userId));
}

async function getAccounts(env) {
  return JSON.parse((await env.BOT_KV.get("rm_accounts")) || "[]");
}

async function getActiveAccount(env) {
  const accounts = await getAccounts(env);
  if (!accounts.length) return null;
  const activeId = await env.BOT_KV.get("rm_active_acc");
  return accounts.find((a) => a.id === activeId) || accounts[0];
}

async function saveAccounts(accounts, env) {
  await env.BOT_KV.put("rm_accounts", JSON.stringify(accounts));
}

/* ===========================
   MESSAGE HANDLER
=========================== */
async function handleMessage(msg, env) {
  const chatId = msg.chat.id;
  const userId = String(msg.from.id);
  const text = (msg.text || "").trim();

  if (text === "/claim_admin") {
    if (await getAdminId(env)) return sendMessage(env.BOT_TOKEN, chatId, "⚠️ অ্যাডমিন আগে থেকেই সেট করা আছে।");
    await env.BOT_KV.put("admin_id", userId);
    return sendMessage(env.BOT_TOKEN, chatId, `✅ তুমি (${userId}) এখন এই বটের স্থায়ী Owner/Admin।`);
  }

  if (!(await isApproved(userId, env))) {
    return sendMessage(env.BOT_TOKEN, chatId, `🔒 এক্সেস নিতে @${ADMIN_USERNAME}-কে মেসেজ দাও।\nতোমার ID: <code>${userId}</code>`);
  }

  // DIRECT LOGIN: /login gmail | password
  if (text.startsWith("/login")) {
    const raw = text.replace(/^\/login\s*/i, "").trim();
    const parts = raw.includes("|") ? raw.split("|") : raw.split(/\s+/);
    const email = parts[0]?.trim() || "";
    const password = parts.slice(1).join(" ").trim();

    if (!email || !password) {
      return sendMessage(env.BOT_TOKEN, chatId, "❌ সঠিক ফরম্যাটে দাও:\n<code>/login your@gmail.com | yourpassword</code>");
    }

    const statusMsg = await sendMessage(env.BOT_TOKEN, chatId, "⏳ লগইন করা হচ্ছে... একটু অপেক্ষা করো।");

    try {
      const cookie = await loginWithCredentials(email, password);
      const test = await testSession(cookie);
      if (!test.ok) throw new Error("লগইন সেশন ভেরিফাই করা যায়নি।");

      const accounts = await getAccounts(env);
      const accId = "acc_" + Date.now().toString(36);
      const newAcc = { id: accId, name: test.name || email.split("@")[0], cookie, addedAt: Date.now() };
      accounts.push(newAcc);
      await saveAccounts(accounts, env);
      await env.BOT_KV.put("rm_active_acc", accId);

      await editMessage(env.BOT_TOKEN, chatId, statusMsg.result.message_id, "✅ লগইন সফল! সব কোর্স ও এক্সাম ডিটেক্ট করা হচ্ছে...");
      const cache = await syncExams(newAcc, env);

      return editMessage(env.BOT_TOKEN, chatId, statusMsg.result.message_id, buildPortalText(newAcc, cache), {
        reply_markup: buildPortalKeyboard(cache),
      });
    } catch (e) {
      return editMessage(env.BOT_TOKEN, chatId, statusMsg.result.message_id, `❌ লগইন ব্যর্থ: ${e.message}`);
    }
  }

  if (text === "/start" || text === "/menu") {
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    if (!acc) return sendMessage(env.BOT_TOKEN, chatId, "লগইন করতে লিখো:\n<code>/login your@gmail.com | yourpassword</code>");
    return sendMessage(env.BOT_TOKEN, chatId, buildPortalText(acc, cache), {
      reply_markup: buildPortalKeyboard(cache),
    });
  }
}

/* ===========================
   CALLBACK HANDLER
=========================== */
async function handleCallback(cq, env) {
  const data = cq.data || "";
  const chatId = cq.message.chat.id;
  const msgId = cq.message.message_id;

  if (data === "home") {
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(env.BOT_TOKEN, chatId, msgId, buildPortalText(acc, cache), { reply_markup: buildPortalKeyboard(cache) });
  }

  if (data === "refresh") {
    const acc = await getActiveAccount(env);
    if (!acc) return answerCallback(env.BOT_TOKEN, cq.id, "আগে লগইন করো!", true);
    await answerCallback(env.BOT_TOKEN, cq.id, "সব কোর্স ও এক্সাম সিঙ্ক হচ্ছে...");
    const cache = await syncExams(acc, env);
    return editMessage(env.BOT_TOKEN, chatId, msgId, buildPortalText(acc, cache), { reply_markup: buildPortalKeyboard(cache) });
  }

  if (data.startsWith("crs:")) {
    const [, cIdxStr, pStr] = data.split(":");
    const cIdx = parseInt(cIdxStr, 10);
    const page = parseInt(pStr || "0", 10);
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    if (!cache) return answerCallback(env.BOT_TOKEN, cq.id, "আগে Refresh দাও!", true);

    const course = cache.courses[cIdx];
    const list = course ? cache.exams.filter((e) => e.series === course.name) : cache.exams;
    const totalPages = Math.max(1, Math.ceil(list.length / EXAMS_PER_PAGE));
    const slice = list.slice(page * EXAMS_PER_PAGE, (page + 1) * EXAMS_PER_PAGE);

    const kb = slice.map((e) => [
      { text: `${e.status === "live" ? "🟢" : "📝"} ${e.title.slice(0, 32)}`, callback_data: `ex:${e.id}` },
    ]);
    const nav = [];
    if (page > 0) nav.push({ text: "⬅️", callback_data: `crs:${cIdx}:${page - 1}` });
    if (page < totalPages - 1) nav.push({ text: "➡️", callback_data: `crs:${cIdx}:${page + 1}` });
    if (nav.length) kb.push(nav);
    kb.push([{ text: "« Back", callback_data: "home" }]);

    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(env.BOT_TOKEN, chatId, msgId, `📘 <b>${course?.name || "All Exams"}</b> (${list.length}টি)`, {
      reply_markup: { inline_keyboard: kb },
    });
  }

  if (data.startsWith("ex:")) {
    const examId = data.slice(3);
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    const exam = cache?.exams.find((e) => e.id === examId);
    if (!exam || !acc) return answerCallback(env.BOT_TOKEN, cq.id, "এক্সামটি পাওয়া যায়নি!", true);

    await answerCallback(env.BOT_TOKEN, cq.id, "PDF তৈরি হচ্ছে...");
    try {
      const questions = await getQuestions(exam, acc.cookie);
      const pdfBuffer = buildRealPdf(exam, questions);
      const safeTitle = exam.title.replace(/[^\w\u0980-\u09FF-]+/g, "_").slice(0, 35);
      await sendDocument(env.BOT_TOKEN, chatId, `${safeTitle}.pdf`, pdfBuffer, "application/pdf", `📄 <b>${exam.title}</b>`);
    } catch (e) {
      await sendMessage(env.BOT_TOKEN, chatId, `❌ PDF তৈরি করা যায়নি: ${e.message}`);
    }
  }
}

/* ===========================
   PORTAL UI
=========================== */
function buildPortalText(acc, cache) {
  return (
    `🎓 <b>Redwan's Method Portal</b>\n\n` +
    `👤 <b>User:</b> ${acc?.name || "N/A"}\n` +
    `📚 <b>Courses:</b> ${cache?.courses?.length || 0}\n` +
    `📝 <b>Total Exams:</b> ${cache?.exams?.length || 0}`
  );
}

function buildPortalKeyboard(cache) {
  const kb = [];
  if (cache?.courses) {
    cache.courses.forEach((c, i) => kb.push([{ text: `${c.name} (${c.examCount || 0})`, callback_data: `crs:${i}:0` }]));
  }
  kb.push([{ text: "🔄 Refresh", callback_data: "refresh" }]);
  return { inline_keyboard: kb };
}

/* ===========================
   LOGIN & SCRAPERS
=========================== */
async function loginWithCredentials(email, password) {
  const csrfRes = await fetch(`${SITE_ORIGIN}/api/auth/csrf`);
  const csrfData = await csrfRes.json().catch(() => ({}));
  const csrfToken = csrfData.csrfToken || "";
  const cookieHeader = csrfRes.headers.getSetCookie?.()?.map((c) => c.split(";")[0]).join("; ") || "";

  const form = new URLSearchParams();
  form.set("csrfToken", csrfToken);
  form.set("email", email);
  form.set("identifier", email);
  form.set("username", email);
  form.set("password", password);
  form.set("callbackUrl", `${SITE_ORIGIN}/exams`);

  const res = await fetch(`${SITE_ORIGIN}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookieHeader },
    body: form.toString(),
  });

  const cookies = res.headers.getSetCookie?.() || [];
  for (const c of cookies.map((x) => x.split(";")[0])) {
    if (c.includes("next-auth.session-token")) return c.split("=")[1];
  }
  throw new Error("ইমেইল বা পাসওয়ার্ড ভুল।");
}

async function testSession(cookie) {
  const res = await fetch(`${SITE_ORIGIN}/exams`, {
    headers: { Cookie: `__Secure-next-auth.session-token=${cookie}`, RSC: "1" },
  });
  if (!res.ok) return { ok: false };
  const text = await res.text();
  const nameMatch = text.match(/"user":\{"name":"([^"]+)"/);
  return { ok: true, name: nameMatch?.[1] };
}

async function syncExams(acc, env) {
  const map = new Map();
  let courses = [];
  let page = 1;
  while (page <= 20) {
    const res = await fetch(`${SITE_ORIGIN}/exams${page > 1 ? `?page=${page}` : ""}`, {
      headers: { Cookie: `__Secure-next-auth.session-token=${acc.cookie}`, RSC: "1" },
    });
    if (!res.ok) break;
    const text = await res.text();
    if (page === 1) courses = extractJson(text, '"courses":') || [];
    const pub = extractJson(text, '"publicList":') || [];
    pub.forEach((c) => map.set(c.id, c));
    const priv = extractJson(text, '"privateList":') || [];
    priv.forEach((c) => map.set(c.id, c));
    if (!pub.length && !priv.length) break;
    page++;
  }
  const cache = { courses, exams: Array.from(map.values()).map(formatExam) };
  await env.BOT_KV.put(`cache:${acc.id}`, JSON.stringify(cache));
  return cache;
}

function extractJson(text, marker) {
  const idx = text.indexOf(marker);
  if (idx === -1) return null;
  const start = text.indexOf("[", idx);
  if (start === -1) return null;
  let depth = 0, inStr = false;
  for (let i = start; i < text.length; i++) {
    if (text[i] === '"') inStr = !inStr;
    if (!inStr) {
      if (text[i] === "[") depth++;
      if (text[i] === "]") depth--;
      if (depth === 0) try { return JSON.parse(text.substring(start, i + 1)); } catch {}
    }
  }
  return null;
}

function formatExam(c) {
  return {
    id: c.id,
    title: c.title || c.name || "Exam",
    series: c.series || "General",
    status: c.status || "closed",
    href: c.result?.href || c.primary?.href || `/exams/${c.slug || c.id}`,
  };
}

async function getExamCache(accId, env) {
  return JSON.parse((await env.BOT_KV.get(`cache:${accId}`)) || "null");
}

async function getQuestions(exam, cookie) {
  const res = await fetch(`${SITE_ORIGIN}${exam.href}`, {
    headers: { Cookie: `__Secure-next-auth.session-token=${cookie}`, RSC: "1" },
  });
  const text = await res.text();
  const qRegex = /"question"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  const results = [];
  let m;
  while ((m = qRegex.exec(text))) {
    results.push({ question: m[1].replace(/\\"/g, '"'), options: ["ক", "খ", "গ", "ঘ"], exp: "ব্যাখ্যা উপলব্ধ।" });
  }
  return results.slice(0, 25);
}

/* ===========================
   PURE JS PDF GENERATOR
=========================== */
function buildRealPdf(exam, questions) {
  const safe = (s) => String(s || "").replace(/[()\\]/g, " ").replace(/[^\x20-\x7E]/g, "?");
  const lines = [`(${safe(exam.title)}) Tj`, `0 -20 Td`];
  questions.forEach((q, i) => {
    lines.push(`(${i + 1}. ${safe(q.question).slice(0, 80)}) Tj`);
    lines.push(`0 -15 Td`);
  });
  const stream = `BT\n/F1 11 Tf\n40 800 Td\n${lines.join("\n")}\nET`;
  const pdf =
    `%PDF-1.4\n` +
    `1 0 obj<< /Type /Catalog /Pages 2 0 R >>endobj\n` +
    `2 0 obj<< /Type /Pages /Kids [3 0 R] /Count 1 >>endobj\n` +
    `3 0 obj<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>endobj\n` +
    `4 0 obj<< /Length ${stream.length} >>stream\n${stream}\nendstream\nendobj\n` +
    `5 0 obj<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>endobj\n` +
    `trailer<< /Root 1 0 R >>\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

/* ===========================
   TELEGRAM API
=========================== */
async function tgApi(token, method, body) {
  return (await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })).json();
}

function sendMessage(token, chatId, text, extra = {}) {
  return tgApi(token, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", ...extra });
}

function editMessage(token, chatId, msgId, text, extra = {}) {
  return tgApi(token, "editMessageText", { chat_id: chatId, message_id: msgId, text, parse_mode: "HTML", ...extra });
}

function answerCallback(token, cqId, text = "", alert = false) {
  return tgApi(token, "answerCallbackQuery", { callback_query_id: cqId, text, show_alert: alert });
}

async function sendDocument(token, chatId, filename, buffer, mimeType, caption) {
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("document", new Blob([buffer], { type: mimeType }), filename);
  fd.append("caption", caption);
  fd.append("parse_mode", "HTML");
  return (await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: fd })).json();
}
