// Protege rejeições assíncronas sem transformar um envio que falhou em sucesso.
const API_METHODS = [
  'sendMessage', 'sendPhoto', 'sendAudio', 'copyMessage', 'forwardMessage',
  'editMessageText', 'deleteMessage', 'answerCallbackQuery', 'answerInlineQuery',
  'setMyCommands', 'getMe', 'getChatAdministrators', 'getChatMember', 'leaveChat',
];

function errorDetails(error) {
  const body = error?.response?.body;
  const code = body?.error_code ?? error?.response?.status ?? error?.code ?? 'UNKNOWN';
  const description = String(body?.description ?? error?.message ?? 'Erro desconhecido')
    .replace(/\b\d{5,}:[\w-]{15,}\b/g, '[TOKEN REDACTED]')
    .replace(/[\r\n]+/g, ' ')
    .slice(0, 400);
  return `${code}: ${description}`;
}

function protectTelegramCalls(bot, logger = console) {
  for (const method of API_METHODS) {
    if (typeof bot[method] !== 'function') continue;
    const original = bot[method];
    bot[method] = function (...args) {
      // Mantém o retorno original: await/catch continuam detectando falhas.
      const result = original.apply(this, args);
      if (result && typeof result.then === 'function') {
        // Um observador trata chamadas legadas sem await, sem consumir o erro
        // da Promise original nem fabricar um resultado de envio.
        Promise.resolve(result).catch(error => {
          const target = ['sendMessage', 'sendPhoto', 'sendAudio', 'copyMessage', 'forwardMessage'].includes(method)
            ? ` chat=${String(args[0])}` : '';
          logger.warn(`[Telegram] ${method}${target}: ${errorDetails(error)}`);
        });
      }
      return result;
    };
  }
  return bot;
}

function guardCallback(label, callback, logger = console) {
  return function (...args) {
    try {
      return Promise.resolve(callback.apply(this, args)).catch(error => {
        logger.error(`[Telegram] handler ${label}: ${errorDetails(error)}`);
      });
    } catch (error) {
      logger.error(`[Telegram] handler ${label}: ${errorDetails(error)}`);
      return undefined;
    }
  };
}

function safeRegistrations(bot, logger = console) {
  return {
    onSafe: (event, callback) => bot.on(event, guardCallback(event, callback, logger)),
    onceSafe: (event, callback) => bot.once(event, guardCallback(event, callback, logger)),
    onTextSafe: (regex, callback) => bot.onText(regex, guardCallback(String(regex), callback, logger)),
  };
}

// Notificações administrativas são opcionais para o funcionamento do bot.
// Não redirecionar para o tópico geral: pode conter dados de cadastro.
async function sendLogNotification(bot, chatId, text, options = {}, replyId, logger = console) {
  const numericId = Number(replyId);
  const destination = Number.isSafeInteger(numericId) && numericId > 0
    ? { ...options, reply_to_message_id: numericId }
    : { ...options };
  try {
    return await bot.sendMessage(chatId, text, destination);
  } catch (error) {
    logger.warn(`[Telegram] Notificação administrativa não entregue: chat=${chatId}, reply=${destination.reply_to_message_id ?? 'nenhum'}: ${errorDetails(error)}`);
    return null;
  }
}

module.exports = { protectTelegramCalls, guardCallback, safeRegistrations, sendLogNotification, errorDetails };
