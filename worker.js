/**
 * Redwan's Method Exam Bot — Cloudflare Workers (with Access Control, KV Sync, Clean Titles & 4 Export Formats)
 * Environment Variables / Secrets required:
 *   - BOT_TOKEN (Secret): Your Telegram Bot Token from @BotFather
 *   - BOT_KV (KV Namespace Binding): Your Cloudflare KV namespace
 * Optional Variable:
 *   - ADMIN_ID (Text/Secret): Your Telegram numeric User ID (if not set, the first /claim_admin sets it)
 */

const SITE_ORIGIN = "https://www.redwansmethod.com";
const ADMIN_USERNAME = "jacksparrow995";
const EXAMS_PER_PAGE = 8;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // 1. Webhook Setup Endpoint: https://<your-worker>.workers.dev/setup
    if (url.pathname === "/setup") {
      if (!env.BOT_TOKEN) return new Response("BOT_TOKEN missing!", { status: 500 });
      const webhookUrl = `${url.origin}/webhook`;
      const res = await tgApi(env.BOT_TOKEN, "setWebhook", { url: webhookUrl });
      return new Response(JSON.stringify(res, null, 2), {
        headers: { "content-type": "application/json; charset=utf-8" },
      });
    }

    // 2. Telegram Webhook Endpoint
    if (url.pathname === "/webhook" && request.method === "POST") {
      try {
        const update = await request.json();
        ctx.waitUntil(handleUpdate(update, env));
        return new Response("OK", { status: 200 });
      } catch (err) {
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
  if (update.message) {
    await handleMessage(update.message, env);
  } else if (update.callback_query) {
    await handleCallback(update.callback_query, env);
  }
}

/* ===========================
   ACCESS CONTROL HELPERS
=========================== */
async function getAdminId(env) {
  if (env.ADMIN_ID) return String(env.ADMIN_ID).trim();
  const saved = await env.BOT_KV.get("admin_id");
  return saved ? String(saved).trim() : null;
}

async function isAdmin(userId, env) {
  const adminId = await getAdminId(env);
  return adminId && String(userId) === adminId;
}

async function getApprovedUsers(env) {
  const raw = await env.BOT_KV.get("approved_users");
  if (!raw) return [];
  try {
    return JSON.parse(raw);
  } catch {
    return [];
  }
}

async function saveApprovedUsers(list, env) {
  await env.BOT_KV.put("approved_users", JSON.stringify([...new Set(list.map(String))]));
}

async function isApproved(userId, env) {
  if (await isAdmin(userId, env)) return true;
  const list = await getApprovedUsers(env);
  return list.includes(String(userId));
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

  // Owner Claim (only works once if ADMIN_ID env var is not set)
  if (text === "/claim_admin") {
    const existing = await getAdminId(env);
    if (existing) {
      return sendMessage(env.BOT_TOKEN, chatId, "⚠️ অ্যাডমিন ইতিমধ্যেই সেট করা আছে।");
    }
    await env.BOT_KV.put("admin_id", userId);
    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `✅ অভিনন্দন! তুমি (${userId}) এখন এই বটের স্থায়ী Owner/Admin।`
    );
  }

  const admin = await isAdmin(userId, env);
  const allowed = await isApproved(userId, env);

  // If NOT approved -> Lock & notify Admin
  if (!allowed) {
    if (text.startsWith("/start")) {
      const adminId = await getAdminId(env);
      if (adminId) {
        await sendMessage(
          env.BOT_TOKEN,
          adminId,
          `🔔 <b>নতুন এক্সেস রিকোয়েস্ট!</b>\n\n` +
            `👤 নাম: ${escapeHtml(firstName)}\n` +
            `🔗 ইউজারনেম: ${escapeHtml(username)}\n` +
            `🆔 User ID: <code>${userId}</code>`,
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
      `🔒 <b>এই বটটি ব্যবহার করতে এক্সেস লাগবে!</b>\n\n` +
        `বটে ঢুকতে হলে <b>@${ADMIN_USERNAME}</b>-কে মেসেজ দাও।\n` +
        `তোমার User ID: <code>${userId}</code>`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: `📩 Message @${ADMIN_USERNAME}`, url: `https://t.me/${ADMIN_USERNAME}` }],
          ],
        },
      }
    );
  }

  /* ---- ADMIN-ONLY COMMANDS ---- */
  if (text.startsWith("/cookie") && admin) {
    const cookieVal = text.replace(/^\/cookie\s*/i, "").trim();
    // Delete user's cookie message for security
    await tgApi(env.BOT_TOKEN, "deleteMessage", { chat_id: chatId, message_id: msg.message_id });

    if (!cookieVal || cookieVal.length < 30) {
      return sendMessage(
        env.BOT_TOKEN,
        chatId,
        "❌ সঠিক <code>__Secure-next-auth.session-token</code> কপি করে দাও:\n<code>/cookie eyJhbGci...</code>"
      );
    }

    const ok = await testCookie(cookieVal);
    if (!ok) {
      return sendMessage(
        env.BOT_TOKEN,
        chatId,
        "❌ কুকিটি কাজ করছে না বা মেয়াদ শেষ!\nLemur Browser থেকে নতুন <code>__Secure-next-auth.session-token</code> কপি করে আবার দাও।"
      );
    }

    await env.BOT_KV.put("admin_cookie", cookieVal);
    await sendMessage(
      env.BOT_TOKEN,
      chatId,
      "✅ <b>অ্যাকাউন্ট যুক্ত হয়েছে! (ACTIVE)</b>\nএখন নিচের <b>🔄 Sync Exams</b> বাটনে চাপ দিয়ে সব কোর্স ও এক্সাম KV-তে সেভ করে রাখো।",
      { reply_markup: mainMenuKeyboard(true) }
    );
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
    await sendMessage(env.BOT_TOKEN, targetId, "🎉 তোমাকে এই বট ব্যবহারের এক্সেস দেওয়া হয়েছে! এখন <b>/start</b> দাও।");
    return sendMessage(env.BOT_TOKEN, chatId, `✅ User <code>${targetId}</code>-কে এক্সেস দেওয়া হয়েছে।`);
  }

  if (text.startsWith("/remove ") && admin) {
    const targetId = text.split(/\s+/)[1]?.trim();
    if (!targetId) return sendMessage(env.BOT_TOKEN, chatId, "ব্যবহার: <code>/remove USER_ID</code>");
    const list = (await getApprovedUsers(env)).filter((id) => id !== targetId);
    await saveApprovedUsers(list, env);
    return sendMessage(env.BOT_TOKEN, chatId, `🗑️ User <code>${targetId}</code>-এর এক্সেস বাতিল করা হয়েছে।`);
  }

  if (text === "/users" && admin) {
    const list = await getApprovedUsers(env);
    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `👥 <b>মোট অনুমোদিত ইউজার: ${list.length} জন</b>\n\n` +
        (list.length ? list.map((id) => `• <code>${id}</code>`).join("\n") : "এখনো কেউ নেই।")
    );
  }

  if (text.startsWith("/broadcast ") && admin) {
    const bMsg = text.replace(/^\/broadcast\s+/i, "").trim();
    const list = await getApprovedUsers(env);
    let sent = 0;
    for (const id of list) {
      const r = await sendMessage(env.BOT_TOKEN, id, `📢 <b>নোটিশ:</b>\n\n${bMsg}`);
      if (r && r.ok) sent++;
    }
    return sendMessage(env.BOT_TOKEN, chatId, `✅ ${sent}/${list.length} জন ইউজারকে মেসেজ পাঠানো হয়েছে।`);
  }

  /* ---- USER COMMANDS ---- */
  if (text === "/start" || text === "/menu") {
    const cache = await getExamCache(env);
    const totalExams = cache ? cache.exams.length : 0;
    const totalCourses = cache ? cache.courses.length : 0;
    const liveCount = cache ? cache.exams.filter((e) => e.status === "live").length : 0;

    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `📚 <b>Redwan's Method Exam Bot</b>\n\n` +
        `• মোট কোর্স: <b>${totalCourses}টি</b>\n` +
        `• মোট এক্সাম: <b>${totalExams}টি</b> (🟢 Live: ${liveCount}টি)\n\n` +
        `যেকোনো এক্সাম সিলেক্ট করে <b>PDF (Solve / Question Only)</b>, <b>JSON</b> অথবা <b>TXT</b> ফরম্যাটে ডাউনলোড করো।\n` +
        `সার্চ করতে লিখো: <code>/search পদার্থের গঠন</code>`,
      { reply_markup: mainMenuKeyboard(admin) }
    );
  }

  if (text.startsWith("/search ")) {
    const query = text.replace(/^\/search\s+/i, "").trim().toLowerCase();
    const cache = await getExamCache(env);
    if (!cache || !cache.exams.length) {
      return sendMessage(env.BOT_TOKEN, chatId, "⚠️ এখনো কোনো এক্সাম সিঙ্ক করা হয়নি। অ্যাডমিনকে Sync করতে বলো।");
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
      {
        text: formatExamButtonText(e),
        callback_data: `ex:${e.id}`,
      },
    ]);
    kb.push([{ text: "🏠 মেইন মেনু", callback_data: "home" }]);
    return sendMessage(
      env.BOT_TOKEN,
      chatId,
      `🔍 "<b>${escapeHtml(query)}</b>" — পাওয়া গেছে <b>${matches.length}টি</b> এক্সাম (শীর্ষ ১২টি):`,
      { reply_markup: { inline_keyboard: kb } }
    );
  }
}

/* ===========================
   CALLBACK QUERY HANDLER
=========================== */
async function handleCallback(cq, env) {
  const data = cq.data || "";
  const chatId = cq.message.chat.id;
  const msgId = cq.message.message_id;
  const userId = String(cq.from.id);
  const admin = await isAdmin(userId, env);

  // Admin Approval Buttons
  if (data.startsWith("approve:") || data.startsWith("reject:")) {
    if (!admin) return answerCallback(env.BOT_TOKEN, cq.id, "শুধু অ্যাডমিন এটি করতে পারবে!", true);
    const targetId = data.split(":")[1];
    if (data.startsWith("approve:")) {
      const list = await getApprovedUsers(env);
      if (!list.includes(targetId)) {
        list.push(targetId);
        await saveApprovedUsers(list, env);
      }
      await sendMessage(env.BOT_TOKEN, targetId, "🎉 তোমাকে এই বট ব্যবহারের এক্সেস দেওয়া হয়েছে! এখন <b>/start</b> দাও।");
      await editMessage(env.BOT_TOKEN, chatId, msgId, `✅ User <code>${targetId}</code> অনুমোদিত হয়েছে!`);
    } else {
      await sendMessage(env.BOT_TOKEN, targetId, "❌ তোমার এক্সেস রিকোয়েস্ট বাতিল করা হয়েছে।");
      await editMessage(env.BOT_TOKEN, chatId, msgId, `❌ User <code>${targetId}</code> বাতিল করা হয়েছে।`);
    }
    return answerCallback(env.BOT_TOKEN, cq.id, "সম্পন্ন!");
  }

  // Block unauthorized callbacks
  if (!(await isApproved(userId, env))) {
    return answerCallback(env.BOT_TOKEN, cq.id, `এক্সেস নিতে @${ADMIN_USERNAME}-কে মেসেজ দাও!`, true);
  }

  // Home Menu
  if (data === "home") {
    const cache = await getExamCache(env);
    const totalExams = cache ? cache.exams.length : 0;
    const totalCourses = cache ? cache.courses.length : 0;
    const liveCount = cache ? cache.exams.filter((e) => e.status === "live").length : 0;

    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `📚 <b>Redwan's Method Exam Bot</b>\n\n` +
        `• মোট কোর্স: <b>${totalCourses}টি</b>\n` +
        `• মোট এক্সাম: <b>${totalExams}টি</b> (🟢 Live: ${liveCount}টি)\n\n` +
        `নিচের মেনু থেকে সিলেক্ট করো:`,
      { reply_markup: mainMenuKeyboard(admin) }
    );
  }

  // Admin: Sync Exams from Redwan's Method to KV
  if (data === "admin_sync") {
    if (!admin) return answerCallback(env.BOT_TOKEN, cq.id, "শুধু অ্যাডমিন Sync করতে পারবে!", true);
    await answerCallback(env.BOT_TOKEN, cq.id, "সিঙ্ক শুরু হচ্ছে...");
    await editMessage(env.BOT_TOKEN, chatId, msgId, "⏳ Redwan's Method থেকে সব কোর্স ও এক্সাম লোড হচ্ছে...");

    const cookie = await env.BOT_KV.get("admin_cookie");
    if (!cookie) {
      return editMessage(
        env.BOT_TOKEN,
        chatId,
        msgId,
        "❌ কুকি সেট করা নেই! আগে <code>/cookie &lt;session-token&gt;</code> দাও।",
        { reply_markup: mainMenuKeyboard(true) }
      );
    }

    try {
      const synced = await fetchAndCacheExams(cookie, env);
      return editMessage(
        env.BOT_TOKEN,
        chatId,
        msgId,
        `✅ <b>সফলভাবে সিঙ্ক হয়েছে!</b>\n\n` +
          `• মোট কোর্স: <b>${synced.courses.length}টি</b>\n` +
          `• মোট এক্সাম: <b>${synced.exams.length}টি</b>\n` +
          `• 🟢 Live এক্সাম: <b>${synced.exams.filter((e) => e.status === "live").length}টি</b>\n\n` +
          `সব ডেটা এখন <code>BOT_KV</code>-তে সেভ আছে। কুকি এক্সপায়ার হলেও ইউজাররা এক্সামগুলো দেখতে পারবে!`,
        { reply_markup: mainMenuKeyboard(true) }
      );
    } catch (e) {
      return editMessage(
        env.BOT_TOKEN,
        chatId,
        msgId,
        `❌ সিঙ্ক ব্যর্থ হয়েছে: ${escapeHtml(e.message)}\nকুকির মেয়াদ শেষ হলে নতুন <code>/cookie</code> দাও।`,
        { reply_markup: mainMenuKeyboard(true) }
      );
    }
  }

  // Admin Panel
  if (data === "admin_panel") {
    if (!admin) return answerCallback(env.BOT_TOKEN, cq.id, "শুধু অ্যাডমিনের জন্য!", true);
    const list = await getApprovedUsers(env);
    const hasCookie = !!(await env.BOT_KV.get("admin_cookie"));
    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `⚙️ <b>Admin Panel (@${ADMIN_USERNAME})</b>\n\n` +
        `• অনুমোদিত ইউজার: <b>${list.length} জন</b>\n` +
        `• অ্যাডমিন কুকি: <b>${hasCookie ? "✅ Saved" : "❌ Missing"}</b>\n\n` +
        `কমান্ডসমূহ:\n` +
        `• <code>/cookie &lt;token&gt;</code> — কুকি আপডেট\n` +
        `• <code>/add USER_ID</code> — এক্সেস দেওয়া\n` +
        `• <code>/remove USER_ID</code> — এক্সেস কাটা\n` +
        `• <code>/users</code> — ইউজার লিস্ট\n` +
        `• <code>/broadcast মেসেজ</code> — সবাইকে নোটিশ`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "🔄 Sync Exams Now", callback_data: "admin_sync" }],
            [{ text: "🔙 মেইন মেনু", callback_data: "home" }],
          ],
        },
      }
    );
  }

  // Show Courses List
  if (data === "courses") {
    const cache = await getExamCache(env);
    if (!cache || !cache.courses.length) {
      return answerCallback(env.BOT_TOKEN, cq.id, "এখনো ডেটা সিঙ্ক করা হয়নি!", true);
    }
    const kb = cache.courses.map((c, idx) => [
      {
        text: `📘 ${cleanText(c.name, 34)} (${c.examCount || "?"})`,
        callback_data: `crs:${idx}:0`,
      },
    ]);
    kb.push([{ text: "📚 সব এক্সাম একসাথে", callback_data: "all:0" }]);
    kb.push([{ text: "🔙 মেইন মেনু", callback_data: "home" }]);

    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(env.BOT_TOKEN, chatId, msgId, "📚 <b>কোর্স সিলেক্ট করো:</b>", {
      reply_markup: { inline_keyboard: kb },
    });
  }

  // Show Live Exams Only
  if (data === "live") {
    const cache = await getExamCache(env);
    if (!cache) return answerCallback(env.BOT_TOKEN, cq.id, "ডেটা সিঙ্ক করা হয়নি!", true);
    const liveExams = cache.exams.filter((e) => e.status === "live");
    await answerCallback(env.BOT_TOKEN, cq.id);
    if (!liveExams.length) {
      return editMessage(env.BOT_TOKEN, chatId, msgId, "ℹ️ এই মুহূর্তে কোনো লাইভ এক্সাম নেই।", {
        reply_markup: { inline_keyboard: [[{ text: "🔙 মেইন মেনু", callback_data: "home" }]] },
      });
    }
    const kb = liveExams.map((e) => [{ text: formatExamButtonText(e), callback_data: `ex:${e.id}` }]);
    kb.push([{ text: "🔙 মেইন মেনু", callback_data: "home" }]);
    return editMessage(env.BOT_TOKEN, chatId, msgId, `🟢 <b>চলমান লাইভ এক্সাম (${liveExams.length}টি):</b>`, {
      reply_markup: { inline_keyboard: kb },
    });
  }

  // Show Exams in a Course (Paginated)
  if (data.startsWith("crs:") || data.startsWith("all:")) {
    const cache = await getExamCache(env);
    if (!cache) return answerCallback(env.BOT_TOKEN, cq.id, "ডেটা সিঙ্ক করা হয়নি!", true);

    let list = cache.exams;
    let header = "📚 সব এক্সাম";
    let prefix = "all";
    let page = 0;

    if (data.startsWith("crs:")) {
      const [, cIdxStr, pStr] = data.split(":");
      const cIdx = parseInt(cIdxStr, 10);
      page = parseInt(pStr || "0", 10);
      const course = cache.courses[cIdx];
      if (course) {
        header = `📘 ${cleanText(course.name, 40)}`;
        list = cache.exams.filter((e) => e.series === course.name);
        prefix = `crs:${cIdx}`;
      }
    } else {
      page = parseInt(data.split(":")[1] || "0", 10);
    }

    const totalPages = Math.max(1, Math.ceil(list.length / EXAMS_PER_PAGE));
    page = Math.max(0, Math.min(page, totalPages - 1));
    const slice = list.slice(page * EXAMS_PER_PAGE, (page + 1) * EXAMS_PER_PAGE);

    const kb = slice.map((e) => [
      {
        text: formatExamButtonText(e),
        callback_data: `ex:${e.id}`,
      },
    ]);

    const nav = [];
    if (page > 0) nav.push({ text: "⬅️ আগের পেজ", callback_data: `${prefix}:${page - 1}` });
    if (page < totalPages - 1) nav.push({ text: "পরের পেজ ➡️", callback_data: `${prefix}:${page + 1}` });
    if (nav.length) kb.push(nav);

    kb.push([{ text: "📚 কোর্স তালিকা", callback_data: "courses" }]);

    await answerCallback(env.BOT_TOKEN, cq.id);
    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `<b>${escapeHtml(header)}</b>\nমোট এক্সাম: <b>${list.length}টি</b> | পেজ: <b>${page + 1}/${totalPages}</b>\n\nযে এক্সামটি ডাউনলোড করতে চাও সেটি সিলেক্ট করো:`,
      { reply_markup: { inline_keyboard: kb } }
    );
  }

  // Show Format Selection Menu for a Selected Exam
  if (data.startsWith("ex:")) {
    const examId = data.slice(3);
    const cache = await getExamCache(env);
    const exam = cache?.exams.find((e) => e.id === examId);
    if (!exam) return answerCallback(env.BOT_TOKEN, cq.id, "এক্সামটি পাওয়া যায়নি!", true);

    await answerCallback(env.BOT_TOKEN, cq.id);
    const statusText = exam.status === "live" ? "🟢 Live" : "✅ Closed / Practice";

    return editMessage(
      env.BOT_TOKEN,
      chatId,
      msgId,
      `📝 <b>${escapeHtml(cleanTitle(exam.title))}</b>\n\n` +
        `• কোর্স: ${escapeHtml(exam.series || "Redwan's Method")}\n` +
        `• প্রশ্ন: <b>${exam.questions || 25}টি</b> | সময়: <b>${exam.minutes || 20} মিনিট</b> | পূর্ণমান: <b>${exam.marks || 25}</b>\n` +
        `• স্ট্যাটাস: ${statusText}\n\n` +
        `👇 <b>কোন ফরম্যাটে ডাউনলোড করতে চাও?</b>`,
      {
        reply_markup: {
          inline_keyboard: [
            [{ text: "📄 Solve Sheet (PDF/HTML)", callback_data: `dl:solve:${exam.id}` }],
            [{ text: "📝 Question Only (PDF/HTML)", callback_data: `dl:ques:${exam.id}` }],
            [
              { text: "📦 JSON", callback_data: `dl:json:${exam.id}` },
              { text: "📃 TXT", callback_data: `dl:txt:${exam.id}` },
            ],
            [{ text: "🔙 কোর্স তালিকা", callback_data: "courses" }],
          ],
        },
      }
    );
  }

  // Download Handler
  if (data.startsWith("dl:")) {
    const [, format, examId] = data.split(":");
    const cache = await getExamCache(env);
    const exam = cache?.exams.find((e) => e.id === examId);
    if (!exam) return answerCallback(env.BOT_TOKEN, cq.id, "এক্সামটি পাওয়া যায়নি!", true);

    await answerCallback(env.BOT_TOKEN, cq.id, "ফাইল তৈরি হচ্ছে...");
    const cookie = await env.BOT_KV.get("admin_cookie");

    try {
      // Load questions (from KV cache first, otherwise fetch live using admin cookie)
      let questions = await getExamQuestions(exam, cookie, env);
      const safeName = safeFilename(cleanTitle(exam.title));

      if (format === "solve" || format === "ques") {
        const isSolve = format === "solve";
        const html = buildRedwanPrintHtml(exam, questions, isSolve);
        const filename = `${safeName}_${isSolve ? "solve" : "questions"}.html`;
        await sendDocument(
          env.BOT_TOKEN,
          chatId,
          filename,
          html,
          "text/html; charset=utf-8",
          `📄 <b>${escapeHtml(cleanTitle(exam.title))}</b>\n` +
            `ফরম্যাট: ${isSolve ? "Solve Sheet (লাল বৃত্ত ও ব্যাখ্যাসহ)" : "Question Paper Only"}\n\n` +
            `💡 <i>মোবাইলে Chrome দিয়ে খুলে Share → Print → Save as PDF দিলেই হুবহু ঝকঝকে PDF হয়ে যাবে!</i>`
        );
      } else if (format === "json") {
        const payload = JSON.stringify({ exam, questions }, null, 2);
        await sendDocument(
          env.BOT_TOKEN,
          chatId,
          `${safeName}.json`,
          payload,
          "application/json; charset=utf-8",
          `📦 <b>${escapeHtml(cleanTitle(exam.title))}</b> — JSON ফরম্যাট`
        );
      } else if (format === "txt") {
        const txt = buildPlainTxt(exam, questions);
        await sendDocument(
          env.BOT_TOKEN,
          chatId,
          `${safeName}.txt`,
          txt,
          "text/plain; charset=utf-8",
          `📃 <b>${escapeHtml(cleanTitle(exam.title))}</b> — TXT ফরম্যাট`
        );
      }
    } catch (err) {
      await sendMessage(
        env.BOT_TOKEN,
        chatId,
        `❌ প্রশ্ন লোড করা যায়নি: ${escapeHtml(err.message)}\n\n` +
          (admin ? "কুকির মেয়াদ শেষ হলে নতুন <code>/cookie</code> দাও।" : `@${ADMIN_USERNAME}-কে কুকি আপডেট করতে বলো।`)
      );
    }
  }
}

/* ===========================
   REDWAN'S METHOD SCRAPERS
=========================== */
async function testCookie(cookie) {
  try {
    const res = await fetch(`${SITE_ORIGIN}/exams`, {
      headers: {
        Cookie: `__Secure-next-auth.session-token=${cookie}`,
        "User-Agent": "Mozilla/5.0",
        RSC: "1",
      },
    });
    if (!res.ok) return false;
    const text = await res.text();
    return text.includes("privateList") || text.includes("publicList");
  } catch {
    return false;
  }
}

async function fetchAndCacheExams(cookie, env) {
  const res = await fetch(`${SITE_ORIGIN}/exams`, {
    headers: {
      Cookie: `__Secure-next-auth.session-token=${cookie}`,
      "User-Agent": "Mozilla/5.0",
      RSC: "1",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const rscText = await res.text();

  const publicCards = extractCardsArray(rscText, '"publicList":');
  const privateCards = extractCardsArray(rscText, '"privateList":');
  const courses = extractCoursesArray(rscText);

  const map = new Map();
  for (const c of [...privateCards, ...publicCards]) {
    if (!c || !c.id) continue;
    // Always prioritize REAL title over slug/ID
    const title = cleanTitle(c.title || c.name || `Exam ${c.id.slice(-4)}`);
    map.set(c.id, {
      id: c.id,
      slug: c.slug || c.id,
      title,
      series: c.series || "General",
      questions: c.questions || 25,
      minutes: c.minutes || 20,
      marks: c.marks || 25,
      status: c.status || "closed",
      primaryHref: c.primary?.href || `/exams/${c.slug || c.id}`,
      resultHref: c.result?.href || `/exams/${c.slug || c.id}/result`,
    });
  }

  const cache = {
    updatedAt: Date.now(),
    courses: courses.length ? courses : [{ id: "all", name: "All Exams", examCount: map.size }],
    exams: Array.from(map.values()),
  };

  await env.BOT_KV.put("exam_cache", JSON.stringify(cache));
  return cache;
}

async function getExamCache(env) {
  const raw = await env.BOT_KV.get("exam_cache");
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function getExamQuestions(exam, cookie, env) {
  // 1. Check KV cache first
  const cached = await env.BOT_KV.get(`q:${exam.id}`);
  if (cached) {
    try {
      const parsed = JSON.parse(cached);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    } catch {}
  }

  if (!cookie) throw new Error("অ্যাডমিনের কুকি সেট করা নেই");

  // 2. Fetch live exam result/solve page
  const targetUrl = `${SITE_ORIGIN}${exam.resultHref || exam.primaryHref}`;
  const res = await fetch(targetUrl, {
    headers: {
      Cookie: `__Secure-next-auth.session-token=${cookie}`,
      "User-Agent": "Mozilla/5.0",
      RSC: "1",
    },
  });
  if (!res.ok) throw new Error(`এক্সাম পেজ লোড হয়নি (HTTP ${res.status})`);
  const text = await res.text();

  const questions = extractQuestionsFromRsc(text);
  if (!questions.length) {
    throw new Error("প্রশ্নগুলো পাওয়া যায়নি (সম্ভবত এক্সামটি এখনো সাবমিট করা হয়নি বা সেশন শেষ)।");
  }

  // Save in KV for future instant downloads (even after cookie expires!)
  await env.BOT_KV.put(`q:${exam.id}`, JSON.stringify(questions));
  return questions;
}

/* ===========================
   HTML / PDF GENERATOR
   (Matches exam_with_answers.pdf design!)
=========================== */
function buildRedwanPrintHtml(exam, questions, isSolve) {
  const bnDigits = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
  const toBn = (n) => String(n).replace(/\d/g, (d) => bnDigits[d]);
  const labels = ["ক", "খ", "গ", "ঘ"];

  const qHtml = questions
    .map((q, idx) => {
      const ansIdx = typeof q.answerIndex === "number" ? q.answerIndex : -1;
      const opts = (q.options || [])
        .map((opt, i) => {
          const isCorrect = isSolve && i === ansIdx;
          return `<div class="opt ${isCorrect ? "correct" : ""}">
            <span class="circle">${labels[i] || i + 1}</span>
            <span class="opt-text">${escapeHtml(opt)}</span>
          </div>`;
        })
        .join("");

      const exp =
        isSolve && q.explanation
          ? `<div class="exp"><b>ব্যাখ্যা:</b> ${escapeHtml(q.explanation)}</div>`
          : "";

      return `<div class="q-card">
        <div class="q-title"><span class="q-num">${toBn(idx + 1)}।</span> ${escapeHtml(q.question)}</div>
        <div class="opts">${opts}</div>
        ${exp}
      </div>`;
    })
    .join("");

  const ansKeyHtml = isSolve
    ? `<div class="ans-key">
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
      </div>`
    : "";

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
  .brand { font-size: 22px; font-weight: 700; color: #991b1b; letter-spacing: 0.5px; }
  .tagline { font-size: 11px; color: #555; margin-bottom: 4px; }
  .exam-title { font-size: 17px; font-weight: 700; margin: 4px 0; }
  .subtitle { font-size: 13px; font-weight: 600; color: #b91c1c; }
  .meta { display: flex; flex-wrap: wrap; justify-content: center; gap: 12px; font-size: 11.5px; margin-top: 6px; color: #222; }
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
    <div class="subtitle">${isSolve ? "বহুনির্বাচনী উত্তরপত্র ও ব্যাখ্যা" : "বহুনির্বাচনী প্রশ্নপত্র"}</div>
    <div class="meta">
      <span><b>কোর্স:</b> ${escapeHtml(exam.series || "FRPB")}</span>
      <span><b>মোট প্রশ্ন:</b> ${toBn(questions.length)}টি</span>
      <span><b>পূর্ণমান:</b> ${toBn(exam.marks || questions.length)}</span>
      <span><b>সময়:</b> ${toBn(exam.minutes || 20)} মিনিট</span>
      <span><b>নেগেটিভ:</b> ০</span>
    </div>
    ${isSolve ? `<div class="note">[বিশেষ দ্রষ্টব্য: সঠিক উত্তরগুলো লাল বৃত্ত দ্বারা ভরাট করা হয়েছে এবং নিচে সংক্ষিপ্ত ব্যাখ্যা দেওয়া হয়েছে।]</div>` : ""}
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

function buildPlainTxt(exam, questions) {
  const labels = ["ক", "খ", "গ", "ঘ"];
  let out = `REDWAN'S METHOD\n${cleanTitle(exam.title)}\nকোর্স: ${exam.series}\nমোট প্রশ্ন: ${questions.length}\n${"=".repeat(35)}\n\n`;
  questions.forEach((q, i) => {
    out += `${i + 1}. ${q.question}\n`;
    (q.options || []).forEach((o, j) => {
      out += `   ${labels[j] || j + 1}) ${o}\n`;
    });
    if (typeof q.answerIndex === "number" && labels[q.answerIndex]) {
      out += `   সঠিক উত্তর: ${labels[q.answerIndex]}\n`;
    }
    if (q.explanation) out += `   ব্যাখ্যা: ${q.explanation}\n`;
    out += `\n`;
  });
  return out;
}

/* ===========================
   PARSERS & UTILS
=========================== */
function extractCardsArray(text, marker) {
  const idx = text.indexOf(marker);
  if (idx === -1) return [];
  const arrStart = text.indexOf('"cards":[', idx);
  if (arrStart === -1) return [];
  const start = arrStart + '"cards":'.length;
  const jsonStr = extractBalancedJson(text, start);
  if (!jsonStr) return [];
  try {
    return JSON.parse(jsonStr);
  } catch {
    return [];
  }
}

function extractCoursesArray(text) {
  const idx = text.indexOf('"courses":[');
  if (idx === -1) return [];
  const start = idx + '"courses":'.length;
  const jsonStr = extractBalancedJson(text, start);
  if (!jsonStr) return [];
  try {
    return JSON.parse(jsonStr);
  } catch {
    return [];
  }
}

function extractQuestionsFromRsc(text) {
  const results = [];
  const regex = /"question"\s*:\s*"((?:\\.|[^"\\])*)"/g;
  let m;
  while ((m = regex.exec(text)) !== null) {
    // Attempt to pull enclosing object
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
            typeof obj.correctAnswer === "number"
              ? obj.correctAnswer
              : typeof obj.answerIndex === "number"
              ? obj.answerIndex
              : typeof obj.correctOption === "number"
              ? obj.correctOption
              : -1,
          explanation: obj.explanation || obj.solve || "",
        });
      }
    } catch {}
  }
  return results;
}

function extractBalancedJson(str, startIndex) {
  const openChar = str[startIndex];
  const closeChar = openChar === "[" ? "]" : openChar === "{" ? "}" : null;
  if (!closeChar) return null;
  let depth = 0;
  let inStr = false;
  let escape = false;
  for (let i = startIndex; i < str.length; i++) {
    const ch = str[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === "\\") {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inStr = !inStr;
      continue;
    }
    if (inStr) continue;
    if (ch === openChar) depth++;
    else if (ch === closeChar) {
      depth--;
      if (depth === 0) return str.slice(startIndex, i + 1);
    }
  }
  return null;
}

function cleanTitle(t) {
  return String(t || "")
    .replace(/\s*\|\|\s*/g, " — ")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanText(t, max = 38) {
  const s = cleanTitle(t);
  return s.length > max ? s.slice(0, max - 1) + "…" : s;
}

function formatExamButtonText(exam) {
  const icon = exam.status === "live" ? "🟢" : "📝";
  return `${icon} ${cleanText(exam.title, 36)}`;
}

function safeFilename(name) {
  return String(name || "exam")
    .replace(/[^\w\u0980-\u09FF-]+/g, "_")
    .replace(/_+/g, "_")
    .slice(0, 48);
}

function escapeHtml(s) {
  return String(s || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function mainMenuKeyboard(isAdminUser) {
  const kb = [
    [
      { text: "📚 Courses", callback_data: "courses" },
      { text: "🟢 Live Exams", callback_data: "live" },
    ],
    [{ text: "📋 All Exams", callback_data: "all:0" }],
  ];
  if (isAdminUser) {
    kb.push([
      { text: "🔄 Sync Exams", callback_data: "admin_sync" },
      { text: "⚙️ Admin Panel", callback_data: "admin_panel" },
    ]);
  }
  return { inline_keyboard: kb };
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
  return tgApi(token, "sendMessage", {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...extra,
  });
}

function editMessage(token, chatId, messageId, text, extra = {}) {
  return tgApi(token, "editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
    ...extra,
  });
}

function answerCallback(token, callbackQueryId, text = "", showAlert = false) {
  return tgApi(token, "answerCallbackQuery", {
    callback_query_id: callbackQueryId,
    text,
    show_alert: showAlert,
  });
}

async function sendDocument(token, chatId, filename, content, mimeType, caption) {
  const fd = new FormData();
  fd.append("chat_id", String(chatId));
  fd.append("document", new Blob([content], { type: mimeType }), filename);
  if (caption) {
    fd.append("caption", caption);
    fd.append("parse_mode", "HTML");
  }
  const res = await fetch(`https://api.telegram.org/bot${token}/sendDocument`, {
    method: "POST",
    body: fd,
  });
  return res.json();
}
