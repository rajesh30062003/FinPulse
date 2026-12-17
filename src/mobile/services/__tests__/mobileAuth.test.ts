import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMobileApiUrl,
  normalizeMobileApiBase,
  resolveMobileApiBase,
} from '../apiConfig';
import {
  createSecureRefreshTokenStore,
  NativeSecureStorageAdapter,
} from '../secureTokenStorage';
import {
  createMobileApiClient,
  isRecoverableNetworkOrServerError,
  MobileApiError,
} from '../mobileApi';
import {
  validateLoginForm,
  validateRegisterForm,
  validateResetPasswordForm,
} from '../authValidation';

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function createMockNativePlugin(): {
  plugin: NativeSecureStorageAdapter;
  backingMap: Map<string, string>;
} {
  const backingMap = new Map<string, string>();
  const plugin: NativeSecureStorageAdapter = {
    async get({ key }) {
      const val = backingMap.get(key);
      if (val === undefined) {
        throw new Error('Item with given key does not exist');
      }
      return { value: val };
    },
    async set({ key, value }) {
      backingMap.set(key, value);
      return { value: true };
    },
    async remove({ key }) {
      if (!backingMap.has(key)) {
        throw new Error('Item with given key does not exist');
      }
      backingMap.delete(key);
      return { value: true };
    },
  };
  return { plugin, backingMap };
}

test('API URL resolution appends /api once and rejects relative paths', () => {
  assert.equal(
    normalizeMobileApiBase('https://finpulse-6xl1.onrender.com'),
    'https://finpulse-6xl1.onrender.com/api'
  );
  assert.equal(
    normalizeMobileApiBase('https://finpulse-6xl1.onrender.com/'),
    'https://finpulse-6xl1.onrender.com/api'
  );
  assert.equal(
    normalizeMobileApiBase('https://finpulse-6xl1.onrender.com/api/'),
    'https://finpulse-6xl1.onrender.com/api'
  );
  assert.equal(
    buildMobileApiUrl('/auth/login', 'https://finpulse-6xl1.onrender.com'),
    'https://finpulse-6xl1.onrender.com/api/auth/login'
  );
  assert.equal(
    buildMobileApiUrl('/api/auth/login', 'https://finpulse-6xl1.onrender.com/api'),
    'https://finpulse-6xl1.onrender.com/api/auth/login'
  );
  assert.equal(
    resolveMobileApiBase('https://finpulse-6xl1.onrender.com'),
    'https://finpulse-6xl1.onrender.com/api'
  );
  assert.throws(() => normalizeMobileApiBase('/api'), /Relative "\/api" paths are prohibited/);
});

test('Secure refresh token store uses native adapter on Android and never touches localStorage', async () => {
  const { plugin, backingMap } = createMockNativePlugin();
  let localStorageTouched = false;
  (globalThis as any).localStorage = {
    setItem() {
      localStorageTouched = true;
    },
    getItem() {
      localStorageTouched = true;
      return null;
    },
    removeItem() {
      localStorageTouched = true;
    },
  };

  try {
    const nativeStore = createSecureRefreshTokenStore({
      isNative: () => true,
      nativePlugin: plugin,
    });

    assert.equal(nativeStore.isHardwareBackedPlatform(), true);
    assert.equal(await nativeStore.getRefreshToken(), null);

    await nativeStore.setRefreshToken('refresh-token-1');
    assert.equal(backingMap.get('finpulse_native_refresh_token'), 'refresh-token-1');
    assert.equal(await nativeStore.getRefreshToken(), 'refresh-token-1');

    await nativeStore.clearRefreshToken();
    assert.equal(await nativeStore.getRefreshToken(), null);
    // Clearing again when missing should not throw
    await nativeStore.clearRefreshToken();

    // Non-native preview must also never touch localStorage
    const webPreviewStore = createSecureRefreshTokenStore({
      isNative: () => false,
      nativePlugin: plugin,
    });
    await webPreviewStore.setRefreshToken('ephemeral-preview-token');
    assert.equal(await webPreviewStore.getRefreshToken(), 'ephemeral-preview-token');
    await webPreviewStore.clearRefreshToken();
    assert.equal(localStorageTouched, false);
  } finally {
    delete (globalThis as any).localStorage;
  }
});

test('Login, session restoration, refresh-token rotation, and logout lifecycle', async () => {
  const { plugin } = createMockNativePlugin();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: plugin,
  });

  const calls: Array<{ url: string; headers: Record<string, string>; body: any }> = [];
  const sampleUser = {
    id: 'user-1',
    name: 'Test User',
    email: 'test@example.com',
    isVerified: true,
    currency: 'INR',
    monthlyBudgetInPaise: 4000000,
    reminderDayOfMonth: 25,
    emailNotificationsEnabled: true,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers as Record<string, string>) || {};
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, headers, body });

    if (url.endsWith('/api/auth/login')) {
      return makeJsonResponse(200, {
        success: true,
        accessToken: 'access-1',
        refreshToken: 'refresh-1',
        user: sampleUser,
      });
    }
    if (url.endsWith('/api/auth/refresh')) {
      assert.equal(headers['x-refresh-token'], 'refresh-1');
      assert.equal(body.refreshToken, 'refresh-1');
      return makeJsonResponse(200, {
        success: true,
        accessToken: 'access-2',
        refreshToken: 'refresh-2',
        user: sampleUser,
      });
    }
    if (url.endsWith('/api/auth/me')) {
      if (headers.Authorization === 'Bearer access-1') {
        return makeJsonResponse(401, { error: 'Access token expired', code: 'TOKEN_EXPIRED' });
      }
      assert.equal(headers.Authorization, 'Bearer access-2');
      return makeJsonResponse(200, sampleUser);
    }
    if (url.endsWith('/api/auth/logout')) {
      assert.equal(headers['x-refresh-token'], 'refresh-2');
      return makeJsonResponse(200, { success: true });
    }
    return makeJsonResponse(404, { error: 'Not found' });
  };

  const client = createMobileApiClient({
    fetchImpl: mockFetch,
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
  });

  // 1. Login stores access token in memory & refresh token in secure store
  const loginRes = await client.login({ email: 'test@example.com', password: 'Password123' });
  assert.equal(loginRes.user.email, 'test@example.com');
  assert.equal(client.getAccessToken(), 'access-1');
  assert.equal(await tokenStore.getRefreshToken(), 'refresh-1');

  // 2. Expired access token triggers automatic refresh + rotation + retry
  const me = await client.getMe();
  assert.equal(me.id, 'user-1');
  assert.equal(client.getAccessToken(), 'access-2');
  assert.equal(await tokenStore.getRefreshToken(), 'refresh-2');

  // 3. Logout sends current rotated refresh token and clears both memory & secure store
  await client.logout();
  assert.equal(client.getAccessToken(), null);
  assert.equal(await tokenStore.getRefreshToken(), null);
});

test('Concurrent 401 responses share a single /auth/refresh request', async () => {
  const { plugin } = createMockNativePlugin();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: plugin,
  });
  await tokenStore.setRefreshToken('refresh-initial');

  let refreshCalls = 0;
  let accessTokenIssued = false;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    const headers = (init?.headers as Record<string, string>) || {};

    if (url.endsWith('/api/auth/refresh')) {
      refreshCalls += 1;
      await new Promise((r) => setTimeout(r, 15));
      accessTokenIssued = true;
      return makeJsonResponse(200, {
        success: true,
        accessToken: 'fresh-access',
        refreshToken: 'refresh-rotated',
        user: { id: 'u1', email: 'a@b.com', name: 'A' },
      });
    }

    if (url.endsWith('/api/auth/me')) {
      if (!accessTokenIssued || headers.Authorization !== 'Bearer fresh-access') {
        return makeJsonResponse(401, { error: 'Expired' });
      }
      return makeJsonResponse(200, { id: 'u1', email: 'a@b.com', name: 'A' });
    }

    return makeJsonResponse(404, {});
  };

  const client = createMobileApiClient({
    fetchImpl: mockFetch,
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
  });

  const [r1, r2] = await Promise.all([client.getMe(), client.getMe()]);
  assert.equal(r1.id, 'u1');
  assert.equal(r2.id, 'u1');
  assert.equal(refreshCalls, 1);
  assert.equal(await tokenStore.getRefreshToken(), 'refresh-rotated');
});

test('Network failure preserves stored refresh token; 401 revocation clears it; bad login does not trigger refresh', async () => {
  const { plugin } = createMockNativePlugin();
  const tokenStore = createSecureRefreshTokenStore({
    isNative: () => true,
    nativePlugin: plugin,
  });
  await tokenStore.setRefreshToken('keep-me-on-offline');

  let refreshAttemptedOnBadLogin = false;
  let mode: 'offline' | 'revoked' | 'bad_login' = 'offline';

  const mockFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.endsWith('/api/auth/login')) {
      return makeJsonResponse(401, { error: 'Invalid email or password', code: 'INVALID_CREDENTIALS' });
    }
    if (url.endsWith('/api/auth/refresh')) {
      if (mode === 'bad_login') {
        refreshAttemptedOnBadLogin = true;
      }
      if (mode === 'offline') {
        throw new TypeError('Failed to fetch');
      }
      return makeJsonResponse(401, { error: 'Refresh token revoked or invalid' });
    }
    return makeJsonResponse(404, {});
  };

  const client = createMobileApiClient({
    fetchImpl: mockFetch,
    tokenStore,
    getBaseUrl: () => 'https://finpulse-6xl1.onrender.com/api',
  });

  // 1. Bad login must not trigger /auth/refresh
  mode = 'bad_login';
  await assert.rejects(
    () => client.login({ email: 'a@b.com', password: 'wrong' }),
    (err: unknown) => err instanceof MobileApiError && err.status === 401
  );
  assert.equal(refreshAttemptedOnBadLogin, false);

  // 2. Network error during restoreSession preserves Keystore token
  mode = 'offline';
  await assert.rejects(
    () => client.restoreSession(),
    (err: unknown) => isRecoverableNetworkOrServerError(err)
  );
  assert.equal(await tokenStore.getRefreshToken(), 'keep-me-on-offline');

  // 3. Confirmed 401 revocation from /auth/refresh clears Keystore token
  mode = 'revoked';
  await assert.rejects(
    () => client.restoreSession(),
    (err: unknown) => err instanceof MobileApiError && err.code === 'SESSION_EXPIRED'
  );
  assert.equal(await tokenStore.getRefreshToken(), null);
});

test('Auth form validation enforces email, name, password length, and confirmation', () => {
  assert.ok(validateLoginForm('bad-email', '123456'));
  assert.ok(validateLoginForm('user@example.com', '123'));
  assert.equal(validateLoginForm('user@example.com', '123456'), null);

  assert.ok(validateRegisterForm('A', 'user@example.com', '123456', '123456'));
  assert.ok(validateRegisterForm('Alex', 'user@example.com', '123456', '654321'));
  assert.equal(validateRegisterForm('Alex', 'user@example.com', '123456', '123456'), null);

  assert.ok(validateResetPasswordForm('123', '123456', '123456'));
  assert.ok(validateResetPasswordForm('123456', '123456', '000000'));
  assert.equal(validateResetPasswordForm('123456', '123456', '123456'), null);
});
