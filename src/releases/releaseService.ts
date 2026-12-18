import {
  type AppReleasesManifest,
  type WebsiteReleasesManifest,
  compareSemver,
  validateAppReleasesManifest,
  validateWebsiteReleasesManifest,
} from './releaseTypes';

export interface ReleaseBundle {
  appManifest: AppReleasesManifest | null;
  websiteManifest: WebsiteReleasesManifest | null;
  validationErrors: string[];
}

async function fetchJsonNoCache<T>(url: string): Promise<T> {
  const separator = url.includes('?') ? '&' : '?';
  const res = await fetch(`${url}${separator}t=${Date.now()}`, {
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to load ${url} (HTTP ${res.status})`);
  }
  const contentType = res.headers.get('content-type') || '';
  if (!contentType.includes('application/json') && !contentType.includes('text/plain')) {
    throw new Error(`Unexpected response format from ${url}`);
  }
  return (await res.json()) as T;
}

export async function loadReleaseCatalog(): Promise<ReleaseBundle> {
  const validationErrors: string[] = [];

  const [appRes, webRes] = await Promise.allSettled([
    fetchJsonNoCache<AppReleasesManifest>('/releases/app-releases.json'),
    fetchJsonNoCache<WebsiteReleasesManifest>('/releases/website-releases.json'),
  ]);

  let appManifest: AppReleasesManifest | null = null;
  if (appRes.status === 'fulfilled') {
    const check = validateAppReleasesManifest(appRes.value);
    if (check.valid) {
      appManifest = {
        ...appRes.value,
        releases: [...appRes.value.releases].sort((a, b) => compareSemver(b.version, a.version)),
      };
    } else {
      validationErrors.push(...check.errors.map((e) => `App manifest: ${e}`));
    }
  } else {
    validationErrors.push(
      appRes.reason instanceof Error ? appRes.reason.message : 'Unable to load Android release manifest'
    );
  }

  let websiteManifest: WebsiteReleasesManifest | null = null;
  if (webRes.status === 'fulfilled') {
    const check = validateWebsiteReleasesManifest(webRes.value);
    if (check.valid) {
      websiteManifest = {
        ...webRes.value,
        releases: [...webRes.value.releases].sort((a, b) => compareSemver(b.version, a.version)),
      };
    } else {
      validationErrors.push(...check.errors.map((e) => `Website manifest: ${e}`));
    }
  } else {
    validationErrors.push(
      webRes.reason instanceof Error ? webRes.reason.message : 'Unable to load Website version manifest'
    );
  }

  return { appManifest, websiteManifest, validationErrors };
}
