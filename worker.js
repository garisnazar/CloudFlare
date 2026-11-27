// Бот-помощник по учёбе. Cloudflare Workers + Workers AI + оплата Telegram Stars

const MODEL_FREE = "@cf/meta/llama-3.1-8b-instruct-fp8"; // дешёвая модель для Free
const MODEL_PRO = "@cf/meta/llama-3.3-70b-instruct-fp8-fast"; // умная модель для Pro
const FREE_PER_DAY = 3;
const PRO_PER_DAY = 30;
const PRO_PRICE_STARS = 199;
const PRO_DAYS = 30;
const REF_BONUS = 5;
const DAY_MS = 86400000;

const PROMPTS = {
  solve:
    "Ты репетитор. Решай задачу по шагам, коротко объясняй каждый шаг, в конце дай чёткий ответ. Пиши на русском.",
  essay:
    "Ты помогаешь писать сочинения, рефераты и эссе. Дай чёткую структуру: вступление, основная часть, вывод. Пиши на русском, без воды.",
  summary:
    "Сделай краткий конспект текста: главные мысли списком, затем вывод в 1-2 предложениях. Пиши на русском.",
  explain:
    "Объясни тему простыми словами, как для школьника, и приведи пример из жизни. Пиши на русском.",
};

const NAMES = {
  solve: "🧮 Решить задачу",
  essay: "📝 Сочинение / реферат",
  summary: "📄 Конспект",
  explain: "💡 Объясни просто",
};

const WELCOME =
  "Привет! Я помогаю с учёбой: решаю задачи, пишу сочинения и рефераты, делаю конспекты и объясняю сложные темы.\n\n" +
  "Выбери режим и пришли текст 👇\n\n" +
  `Бесплатно: ${FREE_PER_DAY} запроса в день. Больше — в Pro или за приглашённых друзей.`;

const menu = () => ({
  inline_keyboard: [
    [
      { text: NAMES.solve, callback_data: "m:solve" },
      { text: NAMES.essay, callback_data: "m:essay" },
    ],
    [
      { text: NAMES.summary, callback_data: "m:summary" },
      { text: NAMES.explain, callback_data: "m:explain" },
    ],
    [
      { text: "⭐ Pro", callback_data: "buy" },
      { text: "👤 Профиль", callback_data: "me" },
    ],
  ],
});

const buyMenu = () => ({
  inline_keyboard: [[{ text: `⭐ Pro за ${PRO_PRICE_STARS} Stars`, callback_data: "buy" }]],
});

// ---------- Telegram ----------
async function tg(env, method, body) {
  try {
    const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return await r.json();
  } catch (e) {
    console.log("tg error", method, String(e));
    return { ok: false };
  }
}

const send = (env, chat, text, markup) =>
  tg(env, "sendMessage", { chat_id: chat, text, ...(markup ? { reply_markup: markup } : {}) });

const sendInvoice = (env, chat) =>
  tg(env, "sendInvoice", {
    chat_id: chat,
    title: `Pro на ${PRO_DAYS} дней`,
    description: `${PRO_PER_DAY} запросов в день, умная модель, длинные ответы`,
    payload: "pro_30",
    provider_token: "",
    currency: "XTR",
    prices: [{ label: `Pro ${PRO_DAYS} дней`, amount: PRO_PRICE_STARS }],
  });

// ---------- Пользователи ----------
const fmtDate = (ms) => new Date(ms + 3 * 3600000).toISOString().slice(0, 10);

async function getUser(env, id) {
  const u = await env.KV.get(`u:${id}`, "json");
  return u || { mode: "solve", day: "", used: 0, bonus: 0, proUntil: 0 };
}

const saveUser = (env, id, u) => env.KV.put(`u:${id}`, JSON.stringify(u));

function rollDay(u) {
  const d = fmtDate(Date.now());
  if (u.day !== d) {
    u.day = d;
    u.used = 0;
  }
}

function chunks(s, n = 4000) {
  const a = [];
  for (let i = 0; i < s.length; i += n) a.push(s.slice(i, i + n));
  return a;
}

function profileText(env, id, u) {
  rollDay(u);
  const pro = u.proUntil > Date.now();
  const cap = pro ? PRO_PER_DAY : FREE_PER_DAY;
  return (
    `👤 Профиль\n` +
    `Статус: ${pro ? "Pro до " + fmtDate(u.proUntil) : "Free"}\n` +
    `Сегодня: ${u.used}/${cap}\n` +
    `Бонусных запросов: ${u.bonus || 0}\n\n` +
    `👥 Твоя ссылка (+${REF_BONUS} запросов за каждого друга):\n` +
    `https://t.me/${env.BOT_USERNAME}?start=ref_${id}`
  );
}

// ---------- Обработка ----------
async function handle(u, env) {
  if (u.pre_checkout_query) {
    return tg(env, "answerPreCheckoutQuery", {
      pre_checkout_query_id: u.pre_checkout_query.id,
      ok: true,
    });
  }
  if (u.callback_query) return onCallback(u.callback_query, env);
  if (u.message) return onMessage(u.message, env);
}

async function onCallback(q, env) {
  const id = q.from.id;
  const chat = q.message && q.message.chat.id;
  await tg(env, "answerCallbackQuery", { callback_query_id: q.id });
  if (!chat) return;
  const d = q.data || "";

  if (d.startsWith("m:")) {
    const mode = d.slice(2);
    if (!PROMPTS[mode]) return;
    const user = await getUser(env, id);
    user.mode = mode;
    await saveUser(env, id, user);
    return send(env, chat, `Режим: ${NAMES[mode]}\nПришли текст или задачу сообщением.`);
  }
  if (d === "buy") return sendInvoice(env, chat);
  if (d === "me") {
    const user = await getUser(env, id);
    return send(env, chat, profileText(env, id, user), menu());
  }
}

async function onMessage(m, env) {
  if (m.chat.type !== "private") return;
  const id = m.from.id;
  const chat = m.chat.id;

  // Успешная оплата Stars
  if (m.successful_payment) {
    const p = m.successful_payment;
    const key = `pay:${p.telegram_payment_charge_id}`;
    if (await env.KV.get(key)) return; // защита от двойного начисления
    await env.KV.put(key, "1");
    const user = await getUser(env, id);
    user.proUntil = Math.max(user.proUntil || 0, Date.now()) + PRO_DAYS * DAY_MS;
    await saveUser(env, id, user);
    const total = Number((await env.KV.get("stat:stars")) || 0) + p.total_amount;
    await env.KV.put("stat:stars", String(total));
    return send(env, chat, `✅ Pro активен до ${fmtDate(user.proUntil)}. Спасибо!`, menu());
  }

  const text = (m.text || "").trim();
  if (!text) return send(env, chat, "Пришли текст сообщением 🙂", menu());

  // Команды
  if (text.startsWith("/start")) {
    const exists = await env.KV.get(`u:${id}`);
    const user = await getUser(env, id);
    const ref = text.split(" ")[1] || "";
    if (!exists && ref.startsWith("ref_")) {
      const inv = Number(ref.slice(4));
      if (inv && inv !== id) {
        const iu = await env.KV.get(`u:${inv}`, "json");
        if (iu) {
          iu.bonus = (iu.bonus || 0) + REF_BONUS;
          await saveUser(env, inv, iu);
          await send(env, inv, `🎉 По твоей ссылке пришёл друг: +${REF_BONUS} запросов`);
        }
      }
    }
    await saveUser(env, id, user);
    return send(env, chat, WELCOME, menu());
  }
  if (text === "/menu" || text === "/help") return send(env, chat, "Выбери режим 👇", menu());
  if (text === "/buy") return sendInvoice(env, chat);
  if (text === "/profile") {
    const user = await getUser(env, id);
    return send(env, chat, profileText(env, id, user), menu());
  }
  if (text === "/stats" && String(id) === String(env.ADMIN_ID)) {
    const l = await env.KV.list({ prefix: "u:" });
    const stars = (await env.KV.get("stat:stars")) || "0";
    return send(
      env,
      chat,
      `Пользователей: ${l.keys.length}${l.list_complete ? "" : "+"}\nStars всего: ${stars}`
    );
  }
  if (text.startsWith("/")) return send(env, chat, "Выбери режим 👇", menu());

  // Запрос к ИИ
  const user = await getUser(env, id);
  rollDay(user);
  const pro = user.proUntil > Date.now();
  const cap = pro ? PRO_PER_DAY : FREE_PER_DAY;
  let useBonus = false;

  if (user.used >= cap) {
    if ((user.bonus || 0) > 0) {
      useBonus = true;
    } else {
      return send(
        env,
        chat,
        `Лимит на сегодня закончился (${cap}). Завтра он обновится.\n\n` +
          `⭐ Pro: ${PRO_PER_DAY} запросов в день и умная модель\n` +
          `👥 Позови друга по ссылке из /profile: +${REF_BONUS} запросов`,
        buyMenu()
      );
    }
  }

  await tg(env, "sendChatAction", { chat_id: chat, action: "typing" });

  let answer = "";
  try {
    const out = await env.AI.run(pro ? MODEL_PRO : MODEL_FREE, {
      messages: [
        { role: "system", content: PROMPTS[user.mode] || PROMPTS.solve },
        { role: "user", content: text.slice(0, 3500) },
      ],
      max_tokens: pro ? 1000 : 700,
    });
    answer = ((out && out.response) || "").trim();
  } catch (e) {
    console.log("ai error", String(e));
  }

  if (!answer) {
    return send(env, chat, "Не получилось ответить, попробуй ещё раз через минуту. Запрос не списан.");
  }

  if (useBonus) user.bonus -= 1;
  else user.used += 1;
  await saveUser(env, id, user);

  for (const part of chunks(answer)) await send(env, chat, part);

  if (!pro && user.used >= FREE_PER_DAY && !(user.bonus > 0)) {
    await send(env, chat, "Это был последний бесплатный запрос на сегодня.", buyMenu());
  }
}

// ---------- Вход ----------
export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (url.pathname === "/setup") {
      if (url.searchParams.get("key") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const r = await tg(env, "setWebhook", {
        url: `${url.origin}/webhook`,
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ["message", "callback_query", "pre_checkout_query"],
      });
      return new Response(JSON.stringify(r));
    }

    if (url.pathname === "/webhook" && req.method === "POST") {
      if (req.headers.get("X-Telegram-Bot-Api-Secret-Token") !== env.WEBHOOK_SECRET) {
        return new Response("forbidden", { status: 403 });
      }
      const update = await req.json();
      ctx.waitUntil(handle(update, env).catch((e) => console.log("handle error", String(e))));
      return new Response("ok");
    }

    return new Response("ok");
  },
};
