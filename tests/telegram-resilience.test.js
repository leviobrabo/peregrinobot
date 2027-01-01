const assert = require('node:assert/strict');
const test = globalThis.test || require('node:test');
const { EventEmitter } = require('node:events');
const {
  protectTelegramCalls, guardCallback, safeRegistrations, sendLogNotification, errorDetails,
} = require('../src/utils/telegram-resilience');

const telegramError = (code, description) => Object.assign(new Error(description), {
  code: 'ETELEGRAM', response: { status: code, body: { error_code: code, description } },
});
const logger = () => {
  const entries = [];
  return { entries, warn: msg => entries.push(msg), error: msg => entries.push(msg) };
};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('TOPIC_CLOSED sem await não produz rejeição não tratada; o próximo envio funciona', async () => {
  const log = logger();
  const closed = telegramError(400, 'Bad Request: TOPIC_CLOSED');
  const delivered = { message_id: 5 };
  let calls = 0;
  const bot = protectTelegramCalls({
    sendMessage() { calls++; return calls === 1 ? Promise.reject(closed) : Promise.resolve(delivered); },
  }, log);
  bot.sendMessage(-100, 'log sem await');
  await tick();
  assert.match(log.entries[0], /TOPIC_CLOSED/);
  assert.equal(await bot.sendMessage(-200, 'normal'), delivered);
  assert.equal(calls, 2);
});

test('await continua rejeitando em erros 400, 502 e 504; não mascara envio nem repete', async () => {
  for (const [code, description] of [[400, 'TOPIC_CLOSED'], [502, 'Bad Gateway'], [504, 'Gateway Timeout']]) {
    const log = logger();
    const err = telegramError(code, description);
    const promise = Promise.reject(err);
    let calls = 0;
    const bot = protectTelegramCalls({ sendPhoto() { calls++; return promise; } }, log);
    assert.equal(bot.sendPhoto(-100, 'image'), promise);
    await assert.rejects(promise, e => e === err);
    assert.equal(calls, 1);
    assert.match(log.entries[0], new RegExp(String(code)));
  }
});

test('notificação administrativa em tópico fechado não é reenviada para outro tópico', async () => {
  const log = logger();
  const calls = [];
  const bot = { sendMessage(...args) { calls.push(args); return Promise.reject(telegramError(400, 'TOPIC_CLOSED')); } };
  assert.equal(await sendLogNotification(bot, -100, 'cadastro', { parse_mode: 'HTML' }, '42', log), null);
  assert.deepEqual(calls, [[-100, 'cadastro', { parse_mode: 'HTML', reply_to_message_id: 42 }]]);
  assert.match(log.entries[0], /reply=42/);
});

test('notificação entregue mantém o resultado e valida referência', async () => {
  const message = { message_id: 22 };
  const bot = { sendMessage(...args) { assert.deepEqual(args, [-100, 'status', { parse_mode: 'HTML' }]); return Promise.resolve(message); } };
  assert.equal(await sendLogNotification(bot, -100, 'status', { parse_mode: 'HTML' }, 'abc', logger()), message);
});

test('handlers de evento, comando e once tratam falhas síncronas e assíncronas', async () => {
  const log = logger();
  const bot = new EventEmitter();
  bot.onText = (regex, callback) => { bot.command = callback; };
  const { onSafe, onceSafe, onTextSafe } = safeRegistrations(bot, log);
  onSafe('message', async () => { throw telegramError(400, 'TOPIC_CLOSED'); });
  onceSafe('message', () => { throw new Error('teste síncrono'); });
  onTextSafe(/ping/, async () => { throw telegramError(502, 'Bad Gateway'); });
  bot.emit('message');
  bot.emit('message');
  await bot.command({}, []);
  await tick();
  assert.equal(log.entries.filter(e => e.includes('TOPIC_CLOSED')).length, 2);
  assert.equal(log.entries.filter(e => e.includes('síncrono')).length, 1);
  assert.equal(log.entries.filter(e => e.includes('502')).length, 1);
});

test('callback mantém contexto, argumentos e resultado quando não há erro', async () => {
  const context = { value: 10 };
  const wrapped = guardCallback('ok', function (one, two) { return this.value + one + two; }, logger());
  assert.equal(await wrapped.call(context, 2, 3), 15);
});

test('credenciais não são incluídas no erro formatado', () => {
  const fake = '123456789:abcdefghijklmnopqrstuvwxyz';
  assert.ok(!errorDetails(new Error('fetch failed ' + fake)).includes(fake));
});
