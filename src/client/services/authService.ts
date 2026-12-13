import type {
  AccountRole,
  LicenseKeyRecord,
  PersonalApiServerStatus,
  UserAccount,
} from '../../shared/types.ts';

export interface AuthSessionResponse {
  account: UserAccount;
  token: string;
  personalApi: PersonalApiServerStatus;
}

const DEFAULT_HEADERS = {
  'Content-Type': 'application/json',
  'X-Requested-With': 'XMLHttpRequest',
};

async function readErrorMessage(
  res: Response,
  fallback: string
): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string };
    return body?.error || fallback;
  } catch {
    return fallback;
  }
}

export async function fetchCurrentSession(): Promise<AuthSessionResponse | null> {
  const res = await fetch('/api/auth/me', {
    method: 'GET',
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  });
  if (res.status === 401) {
    return null;
  }
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed loading session.'));
  }
  return (await res.json()) as AuthSessionResponse;
}

export async function loginWithPassword(params: {
  identifier: string;
  password: string;
}): Promise<AuthSessionResponse> {
  const res = await fetch('/api/auth/login', {
    method: 'POST',
    credentials: 'include',
    headers: DEFAULT_HEADERS,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Invalid username or password.'));
  }
  return (await res.json()) as AuthSessionResponse;
}

export async function signupWithPassword(params: {
  username: string;
  email: string;
  password: string;
  displayName: string;
  phoneNumber?: string;
}): Promise<AuthSessionResponse> {
  const res = await fetch('/api/auth/signup', {
    method: 'POST',
    credentials: 'include',
    headers: DEFAULT_HEADERS,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed creating account.'));
  }
  return (await res.json()) as AuthSessionResponse;
}

export async function logoutSession(): Promise<void> {
  await fetch('/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-Requested-With': 'XMLHttpRequest' },
  }).catch(() => {});
}

export async function updateMyProfile(
  token: string | null,
  updates: {
    displayName: string;
    phoneNumber: string;
    currentPassword?: string;
    newPassword?: string;
  }
): Promise<{ account: UserAccount; token: string }> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch('/api/auth/profile', {
    method: 'PATCH',
    credentials: 'include',
    headers,
    body: JSON.stringify(updates),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed updating profile.'));
  }
  return (await res.json()) as { account: UserAccount; token: string };
}

export async function redeemLicenseKey(
  token: string | null,
  code: string
): Promise<{ license: LicenseKeyRecord; account: UserAccount }> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch('/api/licenses/redeem', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({ code }),
  });
  if (!res.ok) {
    throw new Error(
      await readErrorMessage(res, 'Failed to activate license key.')
    );
  }
  return (await res.json()) as {
    license: LicenseKeyRecord;
    account: UserAccount;
  };
}

export async function adminFetchUsers(
  token: string | null
): Promise<UserAccount[]> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch('/api/admin/users', {
    method: 'GET',
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed loading users.'));
  }
  const data = (await res.json()) as { users: UserAccount[] };
  return data.users || [];
}

export async function adminFetchLicenses(
  token: string | null
): Promise<LicenseKeyRecord[]> {
  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch('/api/admin/licenses', {
    method: 'GET',
    credentials: 'include',
    headers,
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed loading licenses.'));
  }
  const data = (await res.json()) as { licenses: LicenseKeyRecord[] };
  return data.licenses || [];
}

export async function adminGenerateLicense(
  token: string | null,
  params: {
    planName: string;
    durationDays: number;
    grantsPersonalApi: boolean;
  }
): Promise<LicenseKeyRecord> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch('/api/admin/licenses', {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify(params),
  });
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed generating license.'));
  }
  const data = (await res.json()) as { license: LicenseKeyRecord };
  return data.license;
}

export async function adminRevokeLicense(
  token: string | null,
  code: string
): Promise<LicenseKeyRecord> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(
    `/api/admin/licenses/${encodeURIComponent(code)}/revoke`,
    {
      method: 'POST',
      credentials: 'include',
      headers,
    }
  );
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed revoking license.'));
  }
  const data = (await res.json()) as { license: LicenseKeyRecord };
  return data.license;
}

export async function adminUpdateUserAccess(
  token: string | null,
  targetUid: string,
  updates: {
    allowPersonalApi?: boolean;
    role?: AccountRole;
    extendDays?: number;
    newPassword?: string;
  }
): Promise<UserAccount> {
  const headers: Record<string, string> = { ...DEFAULT_HEADERS };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(
    `/api/admin/users/${encodeURIComponent(targetUid)}`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers,
      body: JSON.stringify(updates),
    }
  );
  if (!res.ok) {
    throw new Error(await readErrorMessage(res, 'Failed updating user.'));
  }
  const data = (await res.json()) as { user: UserAccount };
  return data.user;
}
