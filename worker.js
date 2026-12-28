/**
 * Redwan's Method Exam Bot — Direct /login (Gmail + Pass) with Detailed Error Debug,
 * Multi-Account Vault, All-Pages Sync, Debug & Exact Solve Sheet Exporter
 * Environment Variables / Secrets required:
 *   - BOT_TOKEN (Secret): Telegram Bot Token from @BotFather
 *   - BOT_KV (KV Namespace Binding): Cloudflare KV namespace
 * Optional Variable:
 *   - ADMIN_ID (Text/Secret): Owner Telegram numeric User ID (or use /claim_admin once)
 */

const SITE_ORIGIN = "https://www.redwansmethod.com";
const ADMIN_USERNAME = "jacksparrow995";
const EXAMS_PER_PAGE = 8;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Webhook Setup: https://<your-worker>.workers.dev/setup
    if (url.pathname === "/setup") {
      if (!env.BOT_TOKEN) return new Response("BOT_TOKEN missing!", { status: 500 });
      const res = await tgApi(env.BOT_TOKEN, "setWebhook", { url: `${url.origin}/webhook` });
      return new Response(JSON.stringify(res, null, 2), {
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    // 2. Debug Endpoint: https://<your-worker>.workers.dev/debug
    if (url.pathname === "/debug") {
      const acc = await getActiveAccount(env);
      if (!acc) return new Response("No active account saved in KV!");
      const res = await fetch(`${SITE_ORIGIN}/exams`, {
        headers: {
          Cookie: `__Secure-next-auth.session-token=${acc.cookie}`,
          "User-Agent": "Mozilla/5.0",
          RSC: "1",
        },
      });
      const text = await res.text();
      return new Response(
        `Account: ${acc.name} (${acc.id})\nStatus: ${res.status}\nLength: ${text.length}\n\n` +
          text.slice(0, 2500),
        { headers: { "content-type": "text/plain; charset=utf-8" } }
      );
    }

    // 3. Telegram Webhook
    if (url.pathname === "/webhook" && request.method === "POST") {
      try {
        const update = await request.json();
        ctx.waitUntil(handleUpdate(update, env));
        return new Response("OK", { status: 200 });
      } catch {
        return new Response("Bad Request", { status: 400 });
      }
    }

    return new Response("Redwan's Method Exam Bot is running!", { status: 200 });
  },
};

/* ===========================
   MAIN UPDATE HANDLER
=========================== */
async function handleUpdate(update, env) {
  if (update.message) await handleMessage(update.message, env);
  else if (update.callback_query) await handleCallback(update.callback_query, env);
}

/* ===========================
   ACCESS CONTROL
=========================== */
async function getAdminId(env) {
  if (env.ADMIN_ID) return String(env.ADMIN_ID).trim();
  const saved = await env.BOT_KV.get("admin_id");
  return saved ? String(saved).trim() : null;
}

async function isAdmin(userId, env) {
  const adminId = await getAdminId(env);
  return !!(adminId && String(userId) === adminId);
}

async function getApprovedUsers(env) {
  try {
    return JSON.parse((await env.BOT_KV.get("approved_users")) || "[]");
  } catch {
    return [];
  }
}

async function saveApprovedUsers(list, env) {
  await env.BOT_KV.put("approved_users", JSON.stringify([...new Set(list.map(String))]));
}

async function isApproved(userId, env) {
  if (await isAdmin(userId, env)) return true;
  return (await getApprovedUsers(env)).includes(String(userId));
}

/* ===========================
   MULTI-ACCOUNT VAULT (KV)
=========================== */
async function getAccounts(env) {
  try {
    return JSON.parse((await env.BOT_KV.get("rm_accounts")) || "[]");
  } catch {
    return [];
  }
}

async function saveAccounts(accounts, env) {
  await env.BOT_KV.put("rm_accounts", JSON.stringify(accounts));
}

async function getActiveAccountId(env) {
  return (await env.BOT_KV.get("rm_active_acc")) || null;
}

async function getActiveAccount(env) {
  const accounts = await getAccounts(env);
  if (!accounts.length) return null;
  const activeId = await getActiveAccountId(env);
  return accounts.find((a) => a.id === activeId) || accounts[0];
}

/* ===========================
   MESSAGE HANDLER
=========================== */
async function handleMessage(msg, env) {
  const chatId = msg.chat.id;
  const userId = String(msg.from.id);
  const text = (msg.text || "").trim();
  const firstName = msg.from.first_name || "User";
  const username = msg.from.username ? `@${msg.from.username}` : "No Username";

  if (text === "/claim_admin") {
    const existing = await getAdminId(env);
    if (existing) return sendMessage(env.BOT_TOKEN, chatId, "⚠️ অ্যাডমিন ইতিমধ্যেই সেট করা আছে।");
    await env.BOT_KV.put("admin_id", userId);
    return sendMessage(env.BOT_TOKEN, chatId, `✅ তুমি (${userId}) এখন এই বটের স্থায়ী Owner/Admin।`);
  }

  const admin = await isAdmin(userId, env);
  if (!(await isApproved(userId, env))) {
    if (text.startsWith("/start")) {
      const adminId = await getAdminId(env);
      if (adminId) {
        await sendMessage(
          env.BOT_TOKEN,
          adminId,
          `🔔 <b>নতুন এক্সেস রিকোয়েস্ট!</b>\n<blockquote>👤 নাম: ${escapeHtml(firstName)}\n🔗 ইউজারনেম: ${escapeHtml(username)}\n🆔 User ID: <code>${userId}</code></blockquote>`,
          {
            reply_markup: {
              inline_keyboard: [
                [
                  { text: "✅ Approve", callback_data: `approve:${userId}` },
                  { text: "❌ Reject", callback_data: `reject:${userId}` },
                ],
              ],
            },
          }
        );
      }
    }
    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `🔒 <b>এই বটটি ব্যবহার করতে এক্সেস লাগবে!</b>\n\nএক্সেস নিতে <b>@${ADMIN_USERNAME}</b>-কে মেসেজ দাও।\nতোমার ID: <code>${userId}</code>`,
      {
        reply_markup: {
          inline_keyboard: [[{ text: `📩 Message @${ADMIN_USERNAME}`, url: `https://t.me/${ADMIN_USERNAME}` }]],
        },
      }
    );
  }

  /* ---- ADMIN: DIRECT GMAIL + PASSWORD LOGIN ---- */
  if (text.startsWith("/login") && admin) {
    const raw = text.replace(/^\/login\s*/i, "").trim();
    await tgApi(env.BOT_TOKEN, "deleteMessage", { chat_id: chatId, message_id: msg.message_id });

    // Format: /login email | password  OR  /login email password
    let email = "";
    let password = "";
    if (raw.includes("|")) {
      const parts = raw.split("|");
      email = parts[0].trim();
      password = parts.slice(1).join("|").trim();
    } else {
      const parts = raw.split(/\s+/);
      email = parts[0]?.trim() || "";
      password = parts.slice(1).join(" ").trim();
    }

    if (!email || !password) {
      return sendMessage(
        env.BOT_TOKEN,
        chatId,
        "❌ সঠিক ফরম্যাটে দাও:\n<code>/login your@gmail.com | yourpassword</code>"
      );
    }

    const statusMsg = await sendMessage(env.BOT_TOKEN, chatId, "⏳ লগইন করা হচ্ছে... একটু অপেক্ষা করো।");

    try {
      const sessionCookie = await loginWithCredentials(email, password);
      const test = await fetchProfileAndTest(sessionCookie);

      const accounts = await getAccounts(env);
      const accId = "acc_" + Date.now().toString(36);
      const newAcc = {
        id: accId,
        name: test.name && test.name !== "Student" ? test.name : email.split("@")[0],
        email,
        cookie: sessionCookie,
        status: "ACTIVE",
        addedAt: Date.now(),
      };
      accounts.push(newAcc);
      await saveAccounts(accounts, env);
      await env.BOT_KV.put("rm_active_acc", accId);

      await editMessage(env.BOT_TOKEN, chatId, statusMsg.result.message_id, "✅ লগইন সফল! সব কোর্স ও এক্সাম (সব পেজ) লোড হচ্ছে...");
      const cache = await fetchAndCacheExams(newAcc, env);
      return editMessage(
        env.BOT_TOKEN,
        chatId,
        statusMsg.result.message_id,
        buildPortalText(newAcc, cache),
        { reply_markup: buildPortalKeyboard(cache, true) }
      );
    } catch (e) {
      return editMessage(
        env.BOT_TOKEN,
        chatId,
        statusMsg.result.message_id,
        `❌ লগইন ব্যর্থ হয়েছে:\n<code>${escapeHtml(e.message)}</code>`
      );
    }
  }

  /* ---- ADMIN: ADD / SAVE ACCOUNT COOKIE (BACKUP) ---- */
  if (text.startsWith("/cookie") && admin) {
    const raw = text.replace(/^\/cookie\s*/i, "").trim();
    await tgApi(env.BOT_TOKEN, "deleteMessage", { chat_id: chatId, message_id: msg.message_id });

    let label = "";
    let cookieVal = raw;
    if (raw.includes("|")) {
      const parts = raw.split("|");
      label = parts[0].trim();
      cookieVal = parts.slice(1).join("|").trim();
    }

    if (!cookieVal || cookieVal.length < 30) {
      return sendMessage(
        env.BOT_TOKEN,
        chatId,
        "❌ সঠিক কুকি দাও:\n<code>/cookie eyJhbGci...</code>\nঅথবা নামসহ:\n<code>/cookie AccountName | eyJhbGci...</code>"
      );
    }

    const test = await fetchProfileAndTest(cookieVal);
    if (!test.ok) {
      return sendMessage(env.BOT_TOKEN, chatId, "❌ কুকিটি কাজ করছে না বা মেয়াদ শেষ! নতুন কুকি দাও।");
    }

    const accounts = await getAccounts(env);
    const accId = "acc_" + Date.now().toString(36);
    const newAcc = {
      id: accId,
      name: label || test.name || `Account ${accounts.length + 1}`,
      cookie: cookieVal,
      status: "ACTIVE",
      addedAt: Date.now(),
    };
    accounts.push(newAcc);
    await saveAccounts(accounts, env);
    await env.BOT_KV.put("rm_active_acc", accId);

    const statusMsg = await sendMessage(env.BOT_TOKEN, chatId, "⏳ নতুন অ্যাকাউন্ট সেভ হয়েছে! সব কোর্স ও এক্সাম সিঙ্ক হচ্ছে...");
    try {
      const cache = await fetchAndCacheExams(newAcc, env);
      await editMessage(
        env.BOT_TOKEN,
        chatId,
        statusMsg.result.message_id,
        buildPortalText(newAcc, cache),
        { reply_markup: buildPortalKeyboard(cache, true) }
      );
    } catch (e) {
      await editMessage(
        env.BOT_TOKEN,
        chatId,
        statusMsg.result.message_id,
        `✅ অ্যাকাউন্ট সেভ হয়েছে, কিন্তু সিঙ্ক করতে এরর: ${escapeHtml(e.message)}`
      );
    }
    return;
  }

  if (text.startsWith("/add ") && admin) {
    const targetId = text.split(/\s+/)[1]?.trim();
    if (!targetId) return sendMessage(env.BOT_TOKEN, chatId, "ব্যবহার: <code>/add USER_ID</code>");
    const list = await getApprovedUsers(env);
    if (!list.includes(targetId)) {
      list.push(targetId);
      await saveApprovedUsers(list, env);
    }
    await sendMessage(env.BOT_TOKEN, targetId, "🎉 তোমাকে এক্সেস দেওয়া হয়েছে! এখন <b>/start</b> দাও।");
    return sendMessage(env.BOT_TOKEN, chatId, `✅ User <code>${targetId}</code> অনুমোদিত।`);
  }

  if (text.startsWith("/remove ") && admin) {
    const targetId = text.split(/\s+/)[1]?.trim();
    if (!targetId) return sendMessage(env.BOT_TOKEN, chatId, "ব্যবহার: <code>/remove USER_ID</code>");
    await saveApprovedUsers((await getApprovedUsers(env)).filter((id) => id !== targetId), env);
    return sendMessage(env.BOT_TOKEN, chatId, `🗑️ User <code>${targetId}</code>-এর এক্সেস বাতিল।`);
  }

  if (text === "/users" && admin) {
    const list = await getApprovedUsers(env);
    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `👥 <b>মোট ইউজার: ${list.length} জন</b>\n\n` + (list.map((id) => `• <code>${id}</code>`).join("\n") || "কেউ নেই।")
    );
  }

  /* ---- MAIN PORTAL (/start) ---- */
  if (text === "/start" || text === "/menu") {
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    if (!acc) {
      return sendMessage(
        env.BOT_TOKEN,
        chatId,
        admin
          ? `🎓 <b>Redwan's Method Exam Portal</b>\n\nকোনো অ্যাকাউন্ট সেভ করা নেই।\nলগইন করতে লিখো:\n<code>/login your@gmail.com | yourpassword</code>`
          : `⚠️ এখনো কোনো অ্যাকাউন্ট যুক্ত করা হয়নি। @${ADMIN_USERNAME}-কে জানাও।`
      );
    }
    return sendMessage(env.BOT_TOKEN, chatId, buildPortalText(acc, cache), {
      reply_markup: buildPortalKeyboard(cache, admin),
    });
  }

  /* ---- SEARCH ---- */
  if (text.startsWith("/search ")) {
    const query = text.replace(/^\/search\s+/i, "").trim().toLowerCase();
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    if (!cache || !cache.exams.length) {
      return sendMessage(env.BOT_TOKEN, chatId, "⚠️ আগে Refresh করে এক্সামগুলো সিঙ্ক করো।");
    }
    const matches = cache.exams.filter(
      (e) =>
        (e.title && e.title.toLowerCase().includes(query)) ||
        (e.series && e.series.toLowerCase().includes(query))
    );
    if (!matches.length) {
      return sendMessage(env.BOT_TOKEN, chatId, `🔍 "<b>${escapeHtml(query)}</b>" নামে কোনো এক্সাম পাওয়া যায়নি।`);
    }
    const kb = matches.slice(0, 12).map((e) => [
      { text: `${e.status === "live" ? "🟢" : "📝"} ${cleanText(e.title, 36)}`, callback_data: `ex:${e.id}` },
    ]);
    kb.push([{ text: "« Back", callback_data: "home" }]);
    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `🔍 "<b>${escapeHtml(query)}</b>" — পাওয়া গেছে <b>${matches.length}টি</b> এক্সাম:`,
      { reply_markup: { inline_keyboard: kb } }
    );
  }
}

/* ===========================
   CALLBACK HANDLER
=========================== */
async function handleCallback(cq, env) {
  const data = cq.data || "";
  const chatId = cq.message.chat.id;
  const msgId = cq.message.message_id;
  const userId = String(cq.from.id);
  const admin = await isAdmin(userId, env);

  if (data.startsWith("approve:") || data.startsWith("reject:")) {
    if (!admin) return answerCallback(env.BOT_TOKEN, cq.id, "শুধু অ্যাডমিন এটি করতে পারবে!", true);
    const targetId = data.split(":")[1];
    if (data.startsWith("approve:")) {
      const list = await getApprovedUsers(env);
      if (!list.includes(targetId)) {
        list.push(targetId);
        await saveApprovedUsers(list, env);
      }
      await sendMessage(env.BOT_TOKEN, targetId, "🎉 তোমাকে এক্সেস দেওয়া হয়েছে! এখন <b>/start</b> দাও।");
      await editMessage(env.BOT_TOKEN, chatId, msgId, `✅ User <code>${targetId}</code> অনুমোদিত!`);
    } else {
      await editMessage(env.BOT_TOKEN, chatId, msgId, `❌ User <code>${targetId}</code> বাতিল!`);
    }
    return answerCallback(env.BOT_TOKEN, cq.id);
  }

  if (!(await isApproved(userId, env))) {
    return answerCallback(env.BOT_TOKEN, cq.id, `এক্সেস নিতে @${ADMIN_USERNAME}-কে মেসেজ দাও!`, true);
  }

  if (data === "home") {
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    await answerCallback(env.BOT_TOKEN, cq.id);
    if (!acc) return editMessage(env.BOT_TOKEN, chatId, msgId, "⚠️ কোনো অ্যাকাউন্ট সেভ নেই।");
    return editMessage(env.BOT_TOKEN, chatId, msgId, buildPortalText(acc, cache), {
      reply_markup: buildPortalKeyboard(cache, admin),
    });
  }

  if (data === "profile") {
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    await answerCallback(env.BOT_TOKEN, cq.id);
    if (!acc) return;
    const totalCourses = cache ? cache.courses.length : 0;
    const totalExams = cache ? cache.exams.length : 0;
    const liveExams = cache ? cache.exams.filter((e) => e.status === "live").length : 0;

    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `👤 <b>Student Profile</b>\n\n` +
        `<blockquote><b>Name:</b> ${escapeHtml(acc.name)}\n` +
        `<b>Account ID:</b> ${acc.id}\n` +
        `<b>Courses:</b> ${String(totalCourses).padStart(2, "0")}\n` +
        `<b>Total Exams:</b> ${totalExams} (Live: ${liveExams})\n` +
        `<b>Status:</b> 🟢 ${acc.status || "ACTIVE"}</blockquote>`,
      { reply_markup: { inline_keyboard: [[{ text: "« Back", callback_data: "home" }]] } }
    );
  }

  if (data === "refresh") {
    const acc = await getActiveAccount(env);
    if (!acc) return answerCallback(env.BOT_TOKEN, cq.id, "অ্যাকাউন্ট নেই!", true);
    await answerCallback(env.BOT_TOKEN, cq.id, "সব পেজ সিঙ্ক হচ্ছে...");
    await editMessage(env.BOT_TOKEN, chatId, msgId, "⏳ Redwan's Method থেকে সব কোর্স ও এক্সাম (সব পেজ) লোড হচ্ছে...");
    try {
      const cache = await fetchAndCacheExams(acc, env);
      return editMessage(env.BOT_TOKEN, chatId, msgId, buildPortalText(acc, cache), {
        reply_markup: buildPortalKeyboard(cache, admin),
      });
    } catch (e) {
      return editMessage(
        env.BOT_TOKEN,
        chatId,
        msgId,
        `❌ সিঙ্ক ব্যর্থ হয়েছে: ${escapeHtml(e.message)}\nসেশনের মেয়াদ শেষ হলে আবার <code>/login</code> দাও।`,
        { reply_markup: { inline_keyboard: [[{ text: "« Back", callback_data: "home" }]] } }
      );
    }
  }

  if (data === "accounts") {
    if (!admin) return answerCallback(env.BOT_TOKEN, cq.id, "শুধু অ্যাডমিন অ্যাকাউন্ট সুইচ করতে পারবে!", true);
    const accounts = await getAccounts(env);
    const activeId = await getActiveAccountId(env);
    await answerCallback(env.BOT_TOKEN, cq.id);

    const kb = accounts.map((a) => [
      { text: `${a.id === activeId ? "🟢" : "⚪"} ${cleanText(a.name, 26)}`, callback_data: `sw:${a.id}` },
      { text: "🗑️", callback_data: `delacc:${a.id}` },
    ]);
    kb.push([{ text: "« Back", callback_data: "home" }]);

    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `👥 <b>Accounts / Switch</b>\n\nমোট সেভ করা অ্যাকাউন্ট: <b>${accounts.length}টি</b>\nনতুন অ্যাকাউন্ট যোগ করতে লিখো:\n<code>/login your@gmail.com | yourpassword</code>`,
      { reply_markup: { inline_keyboard: kb } }
    );
  }

  if (data.startsWith("sw:") && admin) {
    const targetId = data.slice(3);
    await env.BOT_KV.put("rm_active_acc", targetId);
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    await answerCallback(env.BOT_TOKEN, cq.id, `সুইচ হয়েছে: ${acc?.name || ""}`);
    return editMessage(env.BOT_TOKEN, chatId, msgId, buildPortalText(acc, cache), {
      reply_markup: buildPortalKeyboard(cache, true),
    });
  }

  if (data.startsWith("delacc:") && admin) {
    const targetId = data.slice(7);
    const left = (await getAccounts(env)).filter((a) => a.id !== targetId);
    await saveAccounts(left, env);
    if ((await getActiveAccountId(env)) === targetId) {
      await env.BOT_KV.put("rm_active_acc", left[0]?.id || "");
    }
    await answerCallback(env.BOT_TOKEN, cq.id, "অ্যাকাউন্ট মুছে ফেলা হয়েছে!");
    return editMessage(env.BOT_TOKEN, chatId, msgId, "🗑️ অ্যাকাউন্ট মুছে ফেলা হয়েছে।", {
      reply_markup: { inline_keyboard: [[{ text: "« Back to Portal", callback_data: "home" }]] },
    });
  }

  if (data.startsWith("crs:")) {
    const [, cIdxStr, pStr] = data.split(":");
    const cIdx = parseInt(cIdxStr, 10);
    let page = parseInt(pStr || "0", 10);
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    if (!cache) return answerCallback(env.BOT_TOKEN, cq.id, "আগে Refresh দাও!", true);

    const course = cache.courses[cIdx];
    const list = course ? cache.exams.filter((e) => e.series === course.name) : cache.exams;
    const totalPages = Math.max(1, Math.ceil(list.length / EXAMS_PER_PAGE));
    page = Math.max(0, Math.min(page, totalPages - 1));
    const slice = list.slice(page * EXAMS_PER_PAGE, (page + 1) * EXAMS_PER_PAGE);

    const kb = slice.map((e, idx) => [
      {
        text: `${String(page * EXAMS_PER_PAGE + idx + 1).padStart(2, "0")} · ${e.status === "live" ? "🟢 " : ""}${cleanText(e.title, 34)}`,
        callback_data: `ex:${e.id}`,
      },
    ]);

    const nav = [];
    if (page > 0) nav.push({ text: "⬅️ Prev", callback_data: `crs:${cIdx}:${page - 1}` });
    if (page < totalPages - 1) nav.push({ text: "Next ➡️", callback_data: `crs:${cIdx}:${page + 1}` });
    if (nav.length) kb.push(nav);
    kb.push([{ text: "« Back", callback_data: "home" }]);

    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `📘 <b>${escapeHtml(cleanTitle(course?.name || "Exams"))}</b>\n\n` +
        `<blockquote>মোট এক্সাম: ${list.length}টি · পেজ: ${page + 1}/${totalPages}</blockquote>\n` +
        `সরাসরি উত্তর ও ব্যাখ্যাসহ <b>Solve Sheet</b> ডাউনলোড করতে যেকোনো এক্সামে চাপ দাও:`,
      { reply_markup: { inline_keyboard: kb } }
    );
  }

  if (data.startsWith("ex:")) {
    const examId = data.slice(3);
    const acc = await getActiveAccount(env);
    const cache = acc ? await getExamCache(acc.id, env) : null;
    const exam = cache?.exams.find((e) => e.id === examId);
    if (!exam || !acc) return answerCallback(env.BOT_TOKEN, cq.id, "এক্সামটি পাওয়া যায়নি!", true);

    await answerCallback(env.BOT_TOKEN, cq.id, "Solve Sheet তৈরি হচ্ছে...");
    try {
      const questions = await getExamQuestions(exam, acc.cookie, env);
      const html = buildRedwanSolveHtml(exam, questions);
      const filename = `${safeFilename(cleanTitle(exam.title))}_solve.html`;

      await sendDocument(
        env.BOT_TOKEN,
        chatId,
        filename,
        html,
        "text/html; charset=utf-8",
        `📄 <b>${escapeHtml(cleanTitle(exam.title))}</b>\n` +
          `<blockquote>কোর্স: ${escapeHtml(exam.series || "FRPB")}\n` +
          `মোট প্রশ্ন: ${questions.length}টি · সময়: ${exam.minutes || 20} মিনিট</blockquote>\n` +
          `💡 <i>মোবাইলে Chrome-এ খুলে Share → Print → Save as PDF দিলেই হুবহু লাল বৃত্ত ও ব্যাখ্যাসহ PDF হয়ে যাবে!</i>`
      );
    } catch (err) {
      await sendMessage(
        env.BOT_TOKEN,
        chatId,
        `❌ ডাউনলোড করা যায়নি: ${escapeHtml(err.message)}\n` +
          (admin ? "সেশন শেষ হলে আবার <code>/login</code> দাও।" : `@${ADMIN_USERNAME}-কে জানাও।`)
      );
    }
  }
}

/* ===========================
   PORTAL UI BUILDERS
=========================== */
function buildPortalText(acc, cache) {
  const totalCourses = cache ? cache.courses.length : 0;
  const totalExams = cache ? cache.exams.length : 0;
  return (
    `🎓 <b>Redwan's Method Portal</b>\n\n` +
    `<blockquote>👤 <b>Student:</b> ${escapeHtml(acc.name)}\n` +
    `🆔 <b>ID:</b> ${acc.id.replace("acc_", "")} · 📚 <b>Courses:</b> ${String(totalCourses).padStart(2, "0")}\n` +
    `📝 <b>Exams:</b> ${totalExams} · 🟢 <b>Status:</b> ${acc.status || "ACTIVE"}</blockquote>\n\n` +
    `একটি কোর্স সিলেক্ট করুন:`
  );
}

function buildPortalKeyboard(cache, isAdminUser) {
  const kb = [];
  if (cache && cache.courses.length) {
    cache.courses.forEach((c, idx) => {
      kb.push([
        {
          text: `${String(idx + 1).padStart(2, "0")} · ${cleanText(c.name, 34)} (${c.examCount || "?"})`,
          callback_data: `crs:${idx}:0`,
        },
      ]);
    });
  }
  kb.push([
    { text: "👤 Profile", callback_data: "profile" },
    { text: "🔄 Refresh", callback_data: "refresh" },
  ]);
  if (isAdminUser) {
    kb.push([{ text: "👥 Accounts / Switch", callback_data: "accounts" }]);
  }
  return { inline_keyboard: kb };
}

/* ===========================
   LOGIN & SCRAPERS
=========================== */
async function loginWithCredentials(email, password) {
  // 1. Get CSRF token & cookie from NextAuth
  const csrfRes = await fetch(`${SITE_ORIGIN}/api/auth/csrf`, {
    headers: { "User-Agent": "Mozilla/5.0" },
  });
  if (!csrfRes.ok) throw new Error(`CSRF HTTP ${csrfRes.status}`);

  const csrfCookies = getSetCookies(csrfRes);
  const csrfData = await csrfRes.json().catch(() => ({}));
  const csrfToken = csrfData.csrfToken;
  if (!csrfToken) throw new Error("সাইট থেকে CSRF Token পাওয়া যায়নি।");

  const cookieHeader = csrfCookies.map((c) => c.split(";")[0]).join("; ");

  // 2. Submit credentials
  const form = new URLSearchParams();
  form.set("csrfToken", csrfToken);
  form.set("email", email);
  form.set("identifier", email);
  form.set("username", email);
  form.set("password", password);
  form.set("callbackUrl", `${SITE_ORIGIN}/exams`);
  form.set("json", "true");

  const loginRes = await fetch(`${SITE_ORIGIN}/api/auth/callback/credentials`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Cookie: cookieHeader,
      "User-Agent": "Mozilla/5.0",
    },
    body: form.toString(),
  });

  const setCookies = getSetCookies(loginRes);
  const allCookies = [...csrfCookies, ...setCookies];

  for (const c of allCookies) {
    const m =
      c.match(/__Secure-next-auth\.session-token=([^;]+)/) ||
      c.match(/next-auth\.session-token=([^;]+)/);
    if (m && m[1]) return m[1];
  }

  const bodyText = await loginRes.text().catch(() => "");
  const loc = loginRes.headers.get("location") || "";
  if (loc.includes("error=") || bodyText.includes("error")) {
    throw new Error(
      `HTTP ${loginRes.status}\nLoc: ${loc}\nBody: ${bodyText.slice(0, 300)}`
    );
  }
  throw new Error(`লগইন কুকি পাওয়া যায়নি (HTTP ${loginRes.status})\nLoc: ${loc}\nBody: ${bodyText.slice(0, 200)}`);
}

function getSetCookies(res) {
  if (typeof res.headers.getSetCookie === "function") {
    return res.headers.getSetCookie();
  }
  const single = res.headers.get("set-cookie");
  return single ? [single] : [];
}

async function fetchProfileAndTest(cookie) {
  try {
    const res = await fetch(`${SITE_ORIGIN}/exams`, {
      headers: {
        Cookie: `__Secure-next-auth.session-token=${cookie}`,
        "User-Agent": "Mozilla/5.0",
        RSC: "1",
      },
    });
    if (!res.ok) return { ok: false };
    const text = await res.text();
    if (!text.includes("privateList") && !text.includes("publicList")) return { ok: false };
    const nameMatch = text.match(/"user":\{"name":"([^"]+)"/);
    return { ok: true, name: nameMatch ? nameMatch[1] : "Student" };
  } catch {
    return { ok: false };
  }
}

async function fetchAndCacheExams(acc, env) {
  const map = new Map();
  let courses = [];
  let page = 1;
  let hasMore = true;

  while (hasMore && page <= 30) {
    const url = page === 1 ? `${SITE_ORIGIN}/exams` : `${SITE_ORIGIN}/exams?page=${page}`;
    const res = await fetch(url, {
      headers: {
        Cookie: `__Secure-next-auth.session-token=${acc.cookie}`,
        "User-Agent": "Mozilla/5.0",
        RSC: "1",
      },
    });
    if (!res.ok) {
      if (page === 1) throw new Error(`HTTP ${res.status}`);
      break;
    }
    const rscText = await res.text();

    if (page === 1) {
      courses = extractCoursesArray(rscText);
      const publicCards = extractCardsArray(rscText, '"publicList":');
      for (const c of publicCards) {
        if (!c || !c.id) continue;
        map.set(c.id, formatExamItem(c));
      }
    }

    const privateCards = extractCardsArray(rscText, '"privateList":');
    if (!privateCards.length) break;

    let added = 0;
    for (const c of privateCards) {
      if (!c || !c.id) continue;
      if (!map.has(c.id)) added++;
      map.set(c.id, formatExamItem(c));
    }

    hasMore = rscText.includes('"hasMore":true') && added > 0;
    page++;
  }

  const cache = {
    updatedAt: Date.now(),
    courses: courses.length ? courses : [{ id: "all", name: "All Exams", examCount: map.size }],
    exams: Array.from(map.values()),
  };
  await env.BOT_KV.put(`cache:${acc.id}`, JSON.stringify(cache));
  return cache;
}

function formatExamItem(c) {
  return {
    id: c.id,
    slug: c.slug || c.id,
    title: cleanTitle(c.title || c.name || `Exam ${c.id.slice(-4)}`),
    series: c.series || "General",
    questions: c.questions || 25,
    minutes: c.minutes || 20,
    marks: c.marks || 25,
    status: c.status || "closed",
    primaryHref: c.primary?.href || `/exams/${c.slug || c.id}`,
    resultHref: c.result?.href || `/exams/${c.slug || c.id}/result`,
  };
}

async function getExamCache(accId, env) {
  try {
    const raw = await env.BOT_KV.get(`cache:${accId}`);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

async function getExamQuestions(exam, cookie, env) {
  const cached = await env.BOT_KV.get(`q:${exam.id}`);
  if (cached) {
    try {
      const p = JSON.parse(cached);
      if (Array.isArray(p) && p.length) return p;
    } catch {}
  }

  const res = await fetch(`${SITE_ORIGIN}${exam.resultHref || exam.primaryHref}`, {
    headers: {
      Cookie: `__Secure-next-auth.session-token=${cookie}`,
      "User-Agent": "Mozilla/5.0",
      RSC: "1",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const questions = extractQuestionsFromRsc(await res.text());
  if (!questions.length) {
    throw new Error("প্রশ্নগুলো পাওয়া যায়নি (সম্ভবত এক্সামটি এখনো সাবমিট করা হয়নি বা সেশন শেষ)।");
  }
  await env.BOT_KV.put(`q:${exam.id}`, JSON.stringify(questions));
  return questions;
}

/* ===========================
   EXACT exam_with_answers.pdf HTML
=========================== */
function buildRedwanSolveHtml(exam, questions) {
  const bnDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  const toBn = (n) => String(n).replace(/\d/g, (d) => bnDigits[d]);
  const labels = ["ক", "খ", "গ", "ঘ"];

  const qHtml = questions
    .map((q, idx) => {
      const ansIdx = typeof q.answerIndex === "number" ? q.answerIndex : -1;
      const opts = (q.options || [])
        .map((opt, i) => {
          const isCorrect = i === ansIdx;
          return `<div class="opt ${isCorrect ? "correct" : ""}">
            <span class="circle">${labels[i] || i + 1}</span>
            <span class="opt-text">${escapeHtml(opt)}</span>
          </div>`;
        })
        .join("");
      const exp = q.explanation
        ? `<div class="exp"><b>ব্যাখ্যা:</b> ${escapeHtml(q.explanation)}</div>`
        : "";
      return `<div class="q-card">
        <div class="q-title"><span class="q-num">${toBn(idx + 1)}।</span> ${escapeHtml(q.question)}</div>
        <div class="opts">${opts}</div>
        ${exp}
      </div>`;
    })
    .join("");

  const ansKeyHtml = `<div class="ans-key">
    <div class="ans-key-title">একনজরে উত্তরমালা (Quick Answer Key)</div>
    <div class="ans-grid">
      ${questions
        .map(
          (q, i) =>
            `<div class="ans-item"><b>${toBn(i + 1)}.</b> ${
              typeof q.answerIndex === "number" && labels[q.answerIndex]
                ? `<span class="ans-badge">${labels[q.answerIndex]}</span>`
                : "-"
            }</div>`
        )
        .join("")}
    </div>
  </div>`;

  return `<!DOCTYPE html>
<html lang="bn">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${escapeHtml(cleanTitle(exam.title))} — Redwan's Method</title>
<link href="https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;500;600;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.css">
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/katex.min.js"></script>
<script defer src="https://cdn.jsdelivr.net/npm/katex@0.16.9/dist/contrib/auto-render.min.js"
  onload="renderMathInElement(document.body,{delimiters:[{left:'$$',right:'$$',display:true},{left:'$',right:'$',display:false}]});"></script>
<style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Hind Siliguri', sans-serif; background: #fff; color: #111; font-size: 13px; line-height: 1.45; }
  .page { max-width: 900px; margin: 0 auto; padding: 16px 20px; }
  .header { text-align: center; border-bottom: 2px solid #b91c1c; padding-bottom: 10px; margin-bottom: 12px; }
  .brand { font-size: 22px; font-weight: 700; color: #991b1b; }
  .tagline { font-size: 11px; color: #555; margin-bottom: 4px; }
  .exam-title { font-size: 17px; font-weight: 700; margin: 4px 0; }
  .subtitle { font-size: 13px; font-weight: 600; color: #b91c1c; }
  .meta { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; font-size: 11.5px; margin-top: 6px; }
  .note { font-size: 11px; color: #444; background: #fef2f2; border: 1px solid #fecaca; padding: 4px 8px; border-radius: 6px; margin-top: 6px; display: inline-block; }
  .grid { column-count: 2; column-gap: 20px; }
  .q-card { break-inside: avoid; margin-bottom: 12px; padding-bottom: 8px; border-bottom: 1px dashed #ddd; }
  .q-title { font-weight: 600; margin-bottom: 5px; font-size: 12.5px; }
  .q-num { color: #991b1b; font-weight: 700; }
  .opts { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 8px; margin-bottom: 4px; }
  .opt { display: flex; align-items: center; gap: 5px; font-size: 12px; }
  .circle { width: 18px; height: 18px; border: 1.5px solid #444; border-radius: 50%; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; flex-shrink: 0; }
  .opt.correct .circle { background: #dc2626; border-color: #dc2626; color: #fff; }
  .opt.correct .opt-text { font-weight: 700; color: #991b1b; }
  .exp { font-size: 11.2px; color: #333; background: #f8fafc; border-left: 3px solid #dc2626; padding: 4px 7px; margin-top: 5px; border-radius: 0 4px 4px 0; }
  .ans-key { margin-top: 18px; border: 1.5px solid #991b1b; border-radius: 8px; padding: 10px; break-inside: avoid; }
  .ans-key-title { text-align: center; font-weight: 700; color: #991b1b; margin-bottom: 8px; font-size: 13.5px; }
  .ans-grid { display: grid; grid-template-columns: repeat(8, 1fr); gap: 6px; text-align: center; font-size: 11.5px; }
  .ans-badge { display: inline-block; background: #dc2626; color: #fff; border-radius: 50%; width: 17px; height: 17px; line-height: 17px; font-size: 10.5px; font-weight: 700; }
  .footer { margin-top: 16px; border-top: 1px solid #ccc; padding-top: 6px; display: flex; justify-content: space-between; font-size: 10.5px; color: #555; }
  @media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } }
</style>
</head>
<body>
<div class="page">
  <div class="header">
    <div class="brand">REDWAN'S METHOD</div>
    <div class="tagline">শিক্ষা ও সাফল্যের বিশ্বস্ত ঠিকানা</div>
    <div class="exam-title">${escapeHtml(cleanTitle(exam.title))}</div>
    <div class="subtitle">বহুনির্বাচনী উত্তরপত্র ও ব্যাখ্যা</div>
    <div class="meta">
      <span><b>কোর্স:</b> ${escapeHtml(exam.series || "FRPB")}</span>
      <span><b>মোট প্রশ্ন:</b> ${toBn(questions.length)}টি</span>
      <span><b>পূর্ণমান:</b> ${toBn(exam.marks || questions.length)}</span>
      <span><b>সময়:</b> ${toBn(exam.minutes || 20)} মিনিট</span>
      <span><b>নেগেটিভ:</b> ০</span>
    </div>
    <div class="note">[বিশেষ দ্রষ্টব্য: সঠিক উত্তরগুলো লাল বৃত্ত দ্বারা ভরাট করা হয়েছে এবং নিচে সংক্ষিপ্ত ব্যাখ্যা দেওয়া হয়েছে।]</div>
  </div>
  <div class="grid">${qHtml}</div>
  ${ansKeyHtml}
  <div class="footer">
    <span>REDWAN'S METHOD — একাডেমিক এন্ড অ্যাডমিশন</span>
    <span>সাফল্যের প্রত্যয়ে নিরন্তর পথচলা...</span>
  </div>
</div>
</body>
</html>`;
}

/* ===========================
   PARSERS & UTILS
=========================== */
function extractCardsArray(text, marker) {
  const idx = text.indexOf(marker);
  if (idx === -1) return [];
  const arrStart = text.indexOf('"cards":[', idx);
  if (arrStart === -1) return [];
  const jsonStr = extractBalancedJson(text, arrStart + '"cards":'.length);
  if (!jsonStr) return [];
  try { return JSON.parse(jsonStr); } catch { return []; }
}

function extractCoursesArray(text) {
  const idx = text.indexOf('"courses":[');
  if (idx === -1) return [];
  const jsonStr = extractBalancedJson(text, idx + '"courses":'.length);
  if (!jsonStr) return [];
  try { return JSON.parse(jsonStr); } catch { return []; }
}

function extractQuestionsFromRsc(text) {
  const results = [];
  const regex = /"question"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const objStart = text.lastIndexOf("{", m.index);
    if (objStart === -1) continue;
    const rawObj = extractBalancedJson(text, objStart);
    if (!rawObj) continue;
    try {
      const obj = JSON.parse(rawObj);
      if (obj.question && Array.isArray(obj.options)) {
        results.push({
          question: obj.question,
          options: obj.options.map((o) => (typeof o === "string" ? o : o.text || o.label || String(o))),
          answerIndex:
            typeof obj.correctAnswer === "number" ? obj.correctAnswer
            : typeof obj.answerIndex === "number" ? obj.answerIndex
            : typeof obj.correctOption === "number" ? obj.correctOption : -1,
          explanation: obj.explanation || obj.solve || "",
        });
      }
    } catch {}
  }
  return results;
}

function extractBalancedJson(str, startIndex) {
  const open = str[startIndex];
  const close = open === "[" ? "]" : open === "{" ? "}" : null;
  if (!close) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = startIndex; i < str.length; i++) {
    const ch = str[i];
    if (esc) { esc = false; continue; }
    if (ch === "\\") { esc = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === open) depth++;
    else if (ch === close && --depth === 0) return str.slice(startIndex, i + 1);
  }
  return null;
}

function cleanTitle(t) {
  return String(t || "").replace(/\s*\|\|\s*/g, " — ").replace(/\s+/g, " ").trim();
}

function cleanText(t, max = 38) {
  const s = cleanTitle(t);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function safeFilename(name) {
  return String(name || "exam").replace(/[^\w\u0980-\u09FF-]+/g, "_").replace(/_+/g, "_").slice(0, 48);
}

function escapeHtml(s) {
  return String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/* ===========================
   TELEGRAM API HELPERS
=========================== */
async function tgApi(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
}

function sendMessage(token, chatId, text, extra = {}) {
  return tgApi(token, "sendMessage", { chat_id: chatId, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });
}

function editMessage(token, chatId, messageId, text, extra = {}) {
  return tgApi(token, "editMessageText", { chat_id: chatId, message_id: messageId, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });
}

function answerCallback(token, callbackQueryId, text = "", showAlert = false) {
  return tgApi(token, "answerCallbackQuery", { callback_query_id: callbackQueryId, text, show_alert: showAlert });
}

async function sendDocument(token, chatId, filename, content, mimeType, caption) {
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("document", new Blob([content], { type: mimeType }), filename);
  if (caption) {
    fd.append("caption", caption);
    fd.append("parse_mode", "HTML");
  }
  return (await fetch(`https://api.telegram.org/bot${token}/sendDocument`, { method: "POST", body: fd })).json();
}
