'use strict';

const { extractRequestMeta, diagnoseExtractionFailure } = require('./providers/http-utils');
const { normalizeAccount } = require('./store');
const { usagePreview } = require('./usage-data');

function resolveDraftCredentials(provider, draft, getSecret) {
  const authMode = draft.authMode || provider.authModes[0]?.id || 'auto';
  const modeMeta = provider.authModes.find((m) => m.id === authMode) || provider.authModes[0];
  const rawInput = String(draft.secretInput || '').trim();

  if (authMode === 'local' || authMode === 'auto') {
    return { ok: true, secretObj: null, hasNewSecret: false };
  }

  if (!rawInput && draft.id) {
    const existing = getSecret(draft.id);
    if (existing && existing.secret) {
      return { ok: true, secretObj: existing, hasNewSecret: false };
    }
  }

  if (authMode === 'cookie') {
    const meta = extractRequestMeta(rawInput);
    if (!meta.cookie) {
      return { ok: false, error: diagnoseExtractionFailure(rawInput) };
    }
    if (typeof modeMeta?.validateCookie === 'function' && !modeMeta.validateCookie(meta.cookie)) {
      return { ok: false, error: modeMeta.missingCookieMsg || 'Cookie 中缺少必需的登录字段' };
    }
    return {
      ok: true,
      secretObj: { secret: meta.cookie, userAgent: meta.userAgent || '' },
      hasNewSecret: true,
    };
  }

  if (!rawInput) {
    return { ok: false, error: '请填写 API Key / Token' };
  }
  return {
    ok: true,
    secretObj: { secret: rawInput, userAgent: '' },
    hasNewSecret: true,
  };
}

// Only explicitly selected fields cross the IPC boundary. Avoid echoing
// submitted values even when a provider includes them in diagnostics.
async function testConnection(provider, draft, creds, { fetch, config }) {
  const account = normalizeAccount({
    ...draft,
    id: draft.id || `test-${provider.id}`,
    providerId: provider.id,
    authMode: draft.authMode || provider.authModes[0]?.id || 'auto',
    label: draft.label || provider.name,
    enabled: true,
  });
  const secret = creds.secretObj?.secret;
  const sensitive = [draft.secretInput, secret, creds.secretObj?.userAgent];
  if (account.authMode === 'cookie' && secret) {
    for (const pair of secret.split(';')) {
      const value = pair.slice(pair.indexOf('=') + 1).trim();
      if (value.length >= 6) sensitive.push(value);
    }
  }
  try {
    const result = await provider.fetch({ fetch, config, account, secret: creds.secretObj });
    const response = result.ok
      ? { ok: true, ...usagePreview(result) }
      : { ok: false, error: String(result.error || '验证未通过'), hint: String(result.hint || '') };
    // Compare display strings only, so a short value cannot match a field name or numeric quota.
    function echoesSecret(field) {
      if (typeof field === 'string') {
        return sensitive.some(value => value && field.includes(value));
      }
      return field && typeof field === 'object' && Object.values(field).some(echoesSecret);
    }
    if (echoesSecret(response)) {
      return { ok: false, error: '服务返回了敏感内容，已隐藏。' };
    }
    return response;
  } catch {
    return { ok: false, error: '连接失败，请检查网络、站点或凭据。' };
  }
}

module.exports = { resolveDraftCredentials, testConnection };
