export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // ১. ওয়েব হুক সেটআপ করার সহজ রাউট (/setup)
    if (url.pathname === "/setup") {
      if (!env.BOT_TOKEN) return new Response("BOT_TOKEN missing in Secrets", { status: 400 });
      const webhookUrl = `${url.origin}/webhook`;
      const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/setWebhook?url=${encodeURIComponent(webhookUrl)}`);
      const data = await res.json();
      return new Response(JSON.stringify(data, null, 2), { headers: { "Content-Type": "application/json" } });
    }

    // ২. টেলিগ্রাম ওয়েব হুক হ্যান্ডলার
    if (url.pathname === "/webhook" && request.method === "POST") {
      const update = await request.json();
      try {
        await handleUpdate(update, env);
      } catch (err) {
        console.error("Error:", err);
      }
      return new Response("OK", { status: 200 });
    }

    return new Response("Redwan Exam Bot is running! Visit /setup to connect Telegram webhook.", { status: 200 });
  }
};

// ===== Telegram API Helpers =====
async function tg(env, method, payload) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  return res.json();
}

async function sendDocument(env, chatId, filename, content, caption = "") {
  const form = new FormData();
  form.append("chat_id", String(chatId));
  form.append("caption", caption);
  form.append("parse_mode", "HTML");
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  form.append("document", blob, filename);

  await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, {
    method: "POST",
    body: form
  });
}

// ===== Account Vault (BOT_KV) =====
async function getUserVault(env, userId) {
  const raw = await env.BOT_KV.get(`vault:${userId}`);
  return raw ? JSON.parse(raw) : { active: null, accounts: {} };
}

async function saveUserVault(env, userId, vault) {
  await env.BOT_KV.put(`vault:${userId}`, JSON.stringify(vault));
}

function normalizeCookie(raw) {
  const clean = raw.trim();
  if (clean.includes("session-token=")) return clean;
  return `__Secure-next-auth.session-token=${clean}`;
}

// ===== Redwan's Method Live Fetchers =====
async function fetchSession(cookie) {
  const res = await fetch("https://www.redwansmethod.com/api/auth/session", {
    headers: {
      "Cookie": cookie,
      "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36"
    }
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data && data.user ? data : null;
}

async function fetchRedwanPage(path, cookie) {
  const res = await fetch(`https://www.redwansmethod.com${path}`, {
    headers: {
      "Cookie": cookie,
      "RSC": "1",
      "User-Agent": "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36"
    }
  });
  if (!res.ok) return null;
  return res.text();
}

// ===== Main Update Handler =====
async function handleUpdate(update, env) {
  // ---- Message Handling ----
  if (update.message) {
    const chatId = update.message.chat.id;
    const userId = update.message.from.id;
    const text = (update.message.text || "").trim();

    if (text === "/start") {
      await showMainMenu(env, chatId, userId);
      return;
    }

    if (text.startsWith("/cookie")) {
      const rawCookie = text.replace("/cookie", "").trim();
      if (!rawCookie) {
        return tg(env, "sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text: "🍪 <b>কুকি সেভ করার নিয়ম:</b>\n\n<code>/cookie তোমার_session_token_value</code>\n\n<i>Cookie-Editor থেকে __Secure-next-auth.session-token কপি করে এখানে দাও।</i>"
        });
      }

      await tg(env, "sendMessage", { chat_id: chatId, text: "⏳ অ্যাকাউন্ট ভেরিফাই করা হচ্ছে..." });
      const cookie = normalizeCookie(rawCookie);
      const session = await fetchSession(cookie);

      if (!session) {
        return tg(env, "sendMessage", {
          chat_id: chatId,
          parse_mode: "HTML",
          text: "❌ <b>কুকিটি কাজ করছে না বা মেয়াদ শেষ!</b>\nআবার নতুন <code>__Secure-next-auth.session-token</code> কপি করে দাও।"
        });
      }

      const accId = session.user.email || session.user.id || `acc_${Date.now()}`;
      const vault = await getUserVault(env, userId);
      vault.accounts[accId] = {
        name: session.user.name || "Student",
        email: session.user.email || "N/A",
        cookie,
        expires: session.expires || "Unknown",
        addedAt: new Date().toISOString()
      };
      vault.active = accId;
      await saveUserVault(env, userId, vault);

      // নিরাপত্তা: মেসেজটি ডিলিট করার চেষ্টা (যাতে চ্যাটে কুকি না থাকে)
      await tg(env, "deleteMessage", { chat_id: chatId, message_id: update.message.message_id });

      await tg(env, "sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text: `✅ <b>অ্যাকাউন্ট যুক্ত হয়েছে!</b>\n\n👤 <b>নাম:</b> ${session.user.name || "N/A"}\n📧 <b>ইমেইল:</b> ${session.user.email || "N/A"}\n🟢 <b>স্ট্যাটাস:</b> ACTIVE\n\n<i>(নিরাপত্তার জন্য তোমার কুকি মেসেজটি ডিলিট করে দেওয়া হয়েছে।)</i>`
      });
      await showMainMenu(env, chatId, userId);
      return;
    }

    if (text === "/logout") {
      const vault = await getUserVault(env, userId);
      if (vault.active) {
        delete vault.accounts[vault.active];
        vault.active = Object.keys(vault.accounts)[0] || null;
        await saveUserVault(env, userId, vault);
      }
      return tg(env, "sendMessage", { chat_id: chatId, text: "✅ অ্যাক্টিভ অ্যাকাউন্ট রিমুভ করা হয়েছে।" });
    }
  }

  // ---- Callback Query (Buttons) ----
  if (update.callback_query) {
    const cq = update.callback_query;
    const chatId = cq.message.chat.id;
    const userId = cq.from.id;
    const data = cq.data;

    await tg(env, "answerCallbackQuery", { callback_query_id: cq.id });

    if (data === "menu_home") {
      return showMainMenu(env, chatId, userId);
    }

    if (data === "menu_profile") {
      const vault = await getUserVault(env, userId);
      if (!vault.active) {
        return tg(env, "sendMessage", { chat_id: chatId, text: "⚠️ কোনো অ্যাকাউন্ট যুক্ত নেই। আগে /cookie দিয়ে অ্যাকাউন্ট অ্যাড করো।" });
      }
      const acc = vault.accounts[vault.active];
      const session = await fetchSession(acc.cookie);
      const status = session ? "🟢 ACTIVE" : "🔴 EXPIRED (আবার /cookie দাও)";
      return tg(env, "sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text: `👤 <b>অ্যাকাউন্ট প্রোফাইল</b>\n\n<b>নাম:</b> ${acc.name}\n<b>ইমেইল:</b> ${acc.email}\n<b>স্ট্যাটাস:</b> ${status}\n<b>মোট সেভ করা অ্যাকাউন্ট:</b> ${Object.keys(vault.accounts).length}`,
        reply_markup: {
          inline_keyboard: [[{ text: "🔙 মেইন মেনু", callback_data: "menu_home" }]]
        }
      });
    }

    if (data === "sync_courses") {
      const vault = await getUserVault(env, userId);
      if (!vault.active) {
        return tg(env, "sendMessage", { chat_id: chatId, text: "⚠️ আগে /cookie দিয়ে অ্যাকাউন্ট যুক্ত করো।" });
      }
      const acc = vault.accounts[vault.active];
      await tg(env, "sendMessage", { chat_id: chatId, text: "🔄 redwansmethod.com থেকে কোর্স ও এক্সাম চেক করা হচ্ছে..." });
      const raw = await fetchRedwanPage("/courses", acc.cookie);
      if (!raw) {
        return tg(env, "sendMessage", { chat_id: chatId, text: "❌ কোর্স পেজ লোড করা যায়নি। কুকিটি এক্সপায়ার হতে পারে।" });
      }
      await sendDocument(env, chatId, "redwan_courses_raw.txt", raw, "📚 লাইভ কোর্স পেজ ডেটা (RSC Snapshot)");
      return;
    }

    if (data === "sync_exams") {
      const vault = await getUserVault(env, userId);
      if (!vault.active) {
        return tg(env, "sendMessage", { chat_id: chatId, text: "⚠️ আগে /cookie দিয়ে অ্যাকাউন্ট যুক্ত করো।" });
      }
      const acc = vault.accounts[vault.active];
      await tg(env, "sendMessage", { chat_id: chatId, text: "🔄 লাইভ এক্সাম লিস্ট চেক করা হচ্ছে..." });
      const raw = await fetchRedwanPage("/exams", acc.cookie);
      if (!raw) {
        return tg(env, "sendMessage", { chat_id: chatId, text: "❌ এক্সাম পেজ লোড করা যায়নি। কুকিটি এক্সপায়ার হতে পারে।" });
      }
      await sendDocument(env, chatId, "redwan_exams_raw.txt", raw, "📝 লাইভ এক্সাম পেজ ডেটা (RSC Snapshot)");
      return;
    }

    if (data === "menu_add_cookie") {
      return tg(env, "sendMessage", {
        chat_id: chatId,
        parse_mode: "HTML",
        text: "🍪 <b>নতুন অ্যাকাউন্ট অ্যাড করতে নিচের মতো লিখে পাঠাও:</b>\n\n<code>/cookie তোমার_session_token_value</code>"
      });
    }
  }
}

async function showMainMenu(env, chatId, userId) {
  const vault = await getUserVault(env, userId);
  const acc = vault.active ? vault.accounts[vault.active] : null;
  const header = acc
    ? `🟢 <b>অ্যাক্টিভ অ্যাকাউন্ট:</b> ${acc.name} (${acc.email})`
    : `⚪ <b>কোনো অ্যাকাউন্ট যুক্ত নেই</b>\nশুরু করতে <code>/cookie</code> দিয়ে সেশন টোকেন অ্যাড করো।`;

  await tg(env, "sendMessage", {
    chat_id: chatId,
    parse_mode: "HTML",
    text: `🎓 <b>Redwan's Method Bot — Account Vault</b>\n\n${header}`,
    reply_markup: {
      inline_keyboard: [
        [
          { text: "📚 Live Courses", callback_data: "sync_courses" },
          { text: "📝 Live Exams", callback_data: "sync_exams" }
        ],
        [
          { text: "👤 Profile & Status", callback_data: "menu_profile" },
          { text: "➕ Add / Switch Cookie", callback_data: "menu_add_cookie" }
        ]
      ]
    }
  });
}
