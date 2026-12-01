const crypto = require('crypto');

// Clés d'API (comptes API) : format lisible `iah_<32 caractères base64url>`. La clé en
// clair n'est JAMAIS stockée : seule son empreinte SHA-256 est en base, comme pour les
// refresh tokens. Le préfixe (`iah_xxxxxxxx`) permet d'identifier une clé dans l'UI et
// dans les logs sans jamais révéler le secret.
const API_KEY_PREFIX = 'iah_';
const API_KEY_PATTERN = /^iah_[A-Za-z0-9_-]{16,}$/;

function hashApiKey(key) {
  return crypto.createHash('sha256').update(String(key || ''), 'utf8').digest('hex');
}

function generateApiKey() {
  const key = `${API_KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
  return { key, keyHash: hashApiKey(key), keyPrefix: key.slice(0, 12) };
}

function looksLikeApiKey(value) {
  return API_KEY_PATTERN.test(String(value || '').trim());
}

module.exports = { API_KEY_PREFIX, generateApiKey, hashApiKey, looksLikeApiKey };
