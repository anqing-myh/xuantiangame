const { randomBytes, createHash, scrypt, timingSafeEqual } = require('node:crypto');
const { promisify } = require('node:util');

const deriveKey = promisify(scrypt);
const SCRYPT_OPTIONS = { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };
let activeDerivations = 0;

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function token() { return randomBytes(32).toString('base64url'); }
function digest(value) { return createHash('sha256').update(value).digest('hex'); }

function equal(left, right) {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

function username(value) {
  if (typeof value !== 'string') fail(400, '请输入用户名。');
  const name = value.normalize('NFKC').trim();
  if (!/^[\p{Script=Han}a-zA-Z0-9_-]{2,24}$/u.test(name)) {
    fail(400, '用户名需为 2–24 个中文、英文字母、数字、下划线或短横线。');
  }
  return { name, key: name.toLowerCase() };
}

function password(value) {
  if (typeof value !== 'string' || [...value].length < 8 || [...value].length > 128) {
    fail(400, '密码需为 8–128 个字符。');
  }
  return value;
}

async function keyFor(value, salt) {
  if (activeDerivations >= 4) fail(429, '当前请求较多，请稍后再试。');
  activeDerivations += 1;
  try {
    return await deriveKey(value, salt, 32, SCRYPT_OPTIONS);
  } finally {
    activeDerivations -= 1;
  }
}

async function hashPassword(value) {
  const salt = randomBytes(16).toString('hex');
  const key = await keyFor(value, salt);
  return `scrypt-v1$${salt}$${key.toString('hex')}`;
}

async function verifyPassword(value, encoded) {
  const [, salt, expected] = encoded.split('$');
  const actual = await keyFor(value, salt);
  return equal(actual.toString('hex'), expected);
}

function recoveryCode() {
  return randomBytes(20).toString('hex').match(/.{1,8}/g).join('-');
}

function recoveryHash(value) {
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{8}-){4}[a-f0-9]{8}$/i.test(value.trim())) {
    fail(400, '请输入完整恢复码。');
  }
  return digest(value.trim().toLowerCase());
}

module.exports = { fail, token, digest, equal, username, password, hashPassword, verifyPassword, recoveryCode, recoveryHash };
