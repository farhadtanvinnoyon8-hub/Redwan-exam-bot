// ==========================================
// Redwan Method Exam Bot (Cloudflare Worker)
// ==========================================

const DATA_URL = "https://raw.githubusercontent.com/farhadtanvinnoyon8-hub/Redwan-exam-bot/refs/heads/main/ALL_REDWAN_EXAMS.json";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    // ওয়েববুক সেটআপ করার রুট: https://your-worker.workers.dev/setup
    if (url.pathname === "/setup") {
      const botToken = env.BOT_TOKEN;
      if (!botToken) return new Response("❌ BOT_TOKEN সেট করা হয়নি! Cloudflare Settings → Variables and Secrets-এ BOT_TOKEN অ্যাড করো।");
      const webhookUrl = `${url.origin}/webhook`;
      const res = await fetch(`https://api.telegram.org/bot${botToken}/setWebhook?url=${webhookUrl}`);
      const data = await res.json();
      return new Response(JSON.stringify(data, null, 2), {
        headers: { "Content-Type": "application/json" }
      });
    }

    // টেলিগ্রাম থেকে আসা মেসেজ ও বাটন ক্লিক
    if (url.pathname === "/webhook" && request.method === "POST") {
      try {
        const update = await request.json();
        ctx.waitUntil(handleUpdate(update, env));
      } catch (e) {
        console.error("Webhook error:", e);
      }
      return new Response("OK");
    }

    return new Response("Redwan Exam Bot is running! ✅");
  }
};

let cachedExams = null;
async function getExams() {
  if (cachedExams) return cachedExams;
  const res = await fetch(DATA_URL);
  if (!res.ok) throw new Error("ALL_REDWAN_EXAMS.json লোড করা যায়নি!");
  cachedExams = await res.json();
  return cachedExams;
}

async function handleUpdate(update, env) {
  const token = env.BOT_TOKEN;

  if (update.message) {
    const chatId = update.message.chat.id;
    const text = (update.message.text || "").trim();

    if (text === "/start") {
      await sendMessage(
        token,
        chatId,
        "👋 <b>স্বাগতম! Redwan Exam Bot-এ।</b>\n\nনিচের বাটনে ক্লিক করে অথবা <code>/exams</code> লিখে সব এক্সামের লিস্ট দেখো:",
        {
          inline_keyboard: [
            [{ text: "📚 সব এক্সামের লিস্ট", callback_data: "list_0" }]
          ]
        }
      );
      return;
    }

    if (text === "/exams") {
      await sendExamList(token, chatId, 0);
      return;
    }
  }

  if (update.callback_query) {
    const cb = update.callback_query;
    const chatId = cb.message.chat.id;
    const messageId = cb.message.message_id;
    const data = cb.data;

    await answerCallback(token, cb.id);

    if (data.startsWith("list_")) {
      const page = parseInt(data.replace("list_", ""), 10) || 0;
      await sendExamList(token, chatId, page, messageId);
      return;
    }

    if (data.startsWith("q_")) {
      const [, examIdxStr, qIdxStr] = data.split("_");
      await sendQuestion(token, chatId, parseInt(examIdxStr, 10), parseInt(qIdxStr, 10));
      return;
    }
  }
}

async function sendExamList(token, chatId, page = 0, editMessageId = null) {
  let exams;
  try {
    exams = await getExams();
  } catch (e) {
    await sendMessage(token, chatId, "⚠️ ডেটা ফাইল (`ALL_REDWAN_EXAMS.json`) লোড হয়নি। GitHub-এর ফাইলটি পাবলিক আছে কি না এবং Raw লিংক ঠিক আছে কি না চেক করো।");
    return;
  }

  const perPage = 10;
  const start = page * perPage;
  const slice = exams.slice(start, start + perPage);
  const totalPages = Math.ceil(exams.length / perPage);

  const keyboard = slice.map((ex, idx) => {
    const realIndex = start + idx;
    const title = ex.slug.replace(/-/g, " ").slice(0, 45);
    return [{ text: `📝 ${title}`, callback_data: `q_${realIndex}_0` }];
  });

  const navRow = [];
  if (page > 0) navRow.push({ text: "⬅️ আগের পেজ", callback_data: `list_${page - 1}` });
  if (page + 1 < totalPages) navRow.push({ text: "পরের পেজ ➡️", callback_data: `list_${page + 1}` });
  if (navRow.length > 0) keyboard.push(navRow);

  const text = `📚 <b>মোট এক্সাম:</b> ${exams.length}টি\n📄 <b>পেজ:</b> ${page + 1}/${totalPages}\n\nযে এক্সামটি দেখতে চাও, সেটি সিলেক্ট করো:`;

  if (editMessageId) {
    await editMessage(token, chatId, editMessageId, text, { inline_keyboard: keyboard });
  } else {
    await sendMessage(token, chatId, text, { inline_keyboard: keyboard });
  }
}

async function sendQuestion(token, chatId, examIdx, qIdx) {
  const exams = await getExams();
  const exam = exams[examIdx];
  if (!exam || !exam.questions || !exam.questions[qIdx]) {
    await sendMessage(token, chatId, "❌ প্রশ্নটি পাওয়া যায়নি।");
    return;
  }

  const q = exam.questions[qIdx];
  const totalQ = exam.questions.length;

  let text = `<b>📌 প্রশ্ন ${qIdx + 1}/${totalQ}</b>\n`;
  text += `<i>(${exam.slug.replace(/-/g, " ").slice(0, 40)})</i>\n\n`;
  text += `${escapeHtml(q.title)}\n\n`;

  const labels = ["ক", "খ", "গ", "ঘ", "ঙ"];
  (q.options || []).forEach((opt, i) => {
    text += `<b>${labels[i] || i + 1}.</b> ${escapeHtml(opt)}\n`;
  });

  const navRow = [];
  if (qIdx > 0) navRow.push({ text: "⬅️ আগের প্রশ্ন", callback_data: `q_${examIdx}_${qIdx - 1}` });
  if (qIdx + 1 < totalQ) navRow.push({ text: "পরের প্রশ্ন ➡️", callback_data: `q_${examIdx}_${qIdx + 1}` });

  const replyMarkup = {
    inline_keyboard: [
      navRow,
      [{ text: "📚 এক্সাম লিস্টে ফিরে যাও", callback_data: "list_0" }]
    ].filter(r => r.length > 0)
  };

  if (q.image) {
    await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        photo: q.image,
        caption: text.slice(0, 1020),
        parse_mode: "HTML",
        reply_markup: replyMarkup
      })
    });
  } else {
    await sendMessage(token, chatId, text, replyMarkup);
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function sendMessage(token, chatId, text, replyMarkup = null) {
  const payload = { chat_id: chatId, text, parse_mode: "HTML" };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

async function editMessage(token, chatId, messageId, text, replyMarkup = null) {
  const payload = { chat_id: chatId, message_id: messageId, text, parse_mode: "HTML" };
  if (replyMarkup) payload.reply_markup = replyMarkup;
  await fetch(`https://api.telegram.org/bot${token}/editMessageText`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
}

async function answerCallback(token, callbackQueryId) {
  await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callback_query_id: callbackQueryId })
  });
}
