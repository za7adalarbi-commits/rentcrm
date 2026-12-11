import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ManifestAssetEntry {
  size: number;
  sha256: string;
}

export interface AppVersionManifest {
  version: string;
  buildId: string;
  builtAt: string;
  env: string;
  currentVersion: string;
  latestVersion: string;
  minSupportedVersion: string;
  releaseDate: string;
  changelog: string[];
  packageUrl: string;
  bundleSizeBytes: number;
  integrityHash: string;
  assets: Record<string, ManifestAssetEntry>;
}

const SERVER_BOOT_AT = new Date().toISOString();
const DEFAULT_MIN_SUPPORTED_VERSION = '2026.01.0';
const DEFAULT_CHANGELOG = [
  'Silent background asset prefetching with SHA-256 verification and safe update activation guard',
  'Zero-work-loss snapshot & automatic state recovery across safe client upgrades',
  'Transactional PostgreSQL change_events stream with OCC row_version conflict resolution and 13-module delta sync'
];

const CORE_DEV_ASSET_PATHS = [
  'assets/js/config.js',
  'assets/js/core.js',
  'assets/js/api.js',
  'assets/js/app.js',
  'assets/js/employees.js',
  'assets/js/settings.js',
  'assets/js/devControlCenter.js',
  'assets/css/styles.css'
];

function computeAssetsDigest(rootDir: string, relPaths: string[]): {
  assets: Record<string, ManifestAssetEntry>;
  bundleSizeBytes: number;
  integrityHash: string;
} {
  const assets: Record<string, ManifestAssetEntry> = {};
  let bundleSizeBytes = 0;
  const manifestHash = crypto.createHash('sha256');
  const sorted = [...relPaths].sort();

  for (const rel of sorted) {
    const cleanRel = rel.replace(/^\/+/, '');
    const fullPath = path.resolve(rootDir, cleanRel);
    try {
      if (!fs.existsSync(fullPath)) continue;
      const stat = fs.statSync(fullPath);
      if (!stat.isFile()) continue;
      const buf = fs.readFileSync(fullPath);
      const sha256 = crypto.createHash('sha256').update(buf).digest('hex');
      assets[`/${cleanRel}`] = { size: buf.length, sha256 };
      bundleSizeBytes += buf.length;
      manifestHash.update(`${cleanRel}:${buf.length}:${sha256}\n`);
    } catch {
      // Skip unreadable file
    }
  }

  return {
    assets,
    bundleSizeBytes,
    integrityHash: manifestHash.digest('hex')
  };
}

let cachedDevAssetsDigest: {
  computedAt: number;
  assets: Record<string, ManifestAssetEntry>;
  bundleSizeBytes: number;
  integrityHash: string;
} | null = null;

function readDevAssetsDigest(rootDir: string) {
  const now = Date.now();
  if (cachedDevAssetsDigest && now - cachedDevAssetsDigest.computedAt < 10_000) {
    return cachedDevAssetsDigest;
  }
  const computed = computeAssetsDigest(rootDir, CORE_DEV_ASSET_PATHS);
  cachedDevAssetsDigest = { computedAt: now, ...computed };
  return cachedDevAssetsDigest;
}

export function normalizeManifestPayload(raw: any, envLabel: string, fallbackVersion: string, fallbackDigest: {
  assets: Record<string, ManifestAssetEntry>;
  bundleSizeBytes: number;
  integrityHash: string;
}): AppVersionManifest {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const version = String(obj.version || fallbackVersion || 'dev').trim() || 'dev';
  const buildId = String(obj.buildId || version).trim() || version;
  const builtAt = String(obj.builtAt || obj.releaseDate || SERVER_BOOT_AT).trim();
  const currentVersion = String(obj.currentVersion || version).trim() || version;
  const latestVersion = String(obj.latestVersion || version).trim() || version;
  const minSupportedVersion = String(
    obj.minSupportedVersion || process.env.RG_MIN_SUPPORTED_VERSION || DEFAULT_MIN_SUPPORTED_VERSION
  ).trim();
  const releaseDate = String(obj.releaseDate || builtAt).trim();
  const changelog = Array.isArray(obj.changelog) && obj.changelog.length > 0
    ? obj.changelog.map((item: any) => String(item || '').trim()).filter(Boolean)
    : DEFAULT_CHANGELOG;
  const packageUrl = String(obj.packageUrl || '/version.json').trim() || '/version.json';

  const rawAssets = obj.assets && typeof obj.assets === 'object' ? obj.assets : null;
  const assets: Record<string, ManifestAssetEntry> = rawAssets
    ? Object.fromEntries(
        Object.entries(rawAssets)
          .filter(([, entry]) => entry && typeof entry === 'object' && typeof (entry as any).sha256 === 'string')
          .map(([k, entry]) => [
            k.startsWith('/') ? k : `/${k}`,
            {
              size: Math.max(0, Number((entry as any).size) || 0),
              sha256: String((entry as any).sha256).trim()
            }
          ])
      )
    : fallbackDigest.assets;

  const bundleSizeBytes = Math.max(
    0,
    Number(obj.bundleSizeBytes) ||
      Object.values(assets).reduce((acc, entry) => acc + (Number(entry.size) || 0), 0) ||
      fallbackDigest.bundleSizeBytes
  );

  const integrityHash = String(obj.integrityHash || fallbackDigest.integrityHash || '').trim() ||
    crypto.createHash('sha256').update(`${version}:${buildId}:${builtAt}`).digest('hex');

  return {
    version,
    buildId,
    builtAt,
    env: envLabel,
    currentVersion,
    latestVersion,
    minSupportedVersion,
    releaseDate,
    changelog,
    packageUrl,
    bundleSizeBytes,
    integrityHash,
    assets
  };
}

export function readServerVersionManifest(): AppVersionManifest {
  const isProd = process.env.NODE_ENV === 'production';
  const envLabel = isProd ? 'production' : 'development';
  const rootDir = process.cwd();
  const moduleDir = typeof import.meta !== 'undefined' && (import.meta as any).dirname
    ? (import.meta as any).dirname
    : rootDir;
  const candidates = [
    path.resolve(rootDir, 'dist', 'version.json'),
    path.resolve(moduleDir, '..', 'dist', 'version.json'),
    path.resolve(rootDir, 'version.json')
  ];

  const sha = String(
    process.env.VITE_BUILD_VERSION ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    process.env.GITHUB_SHA ||
    process.env.VERCEL_DEPLOYMENT_ID ||
    ''
  ).trim();
  const resolvedVer = isProd ? (sha ? sha.slice(0, 14) : SERVER_BOOT_AT) : 'dev';
  const devDigest = readDevAssetsDigest(rootDir);

  if (isProd) {
    for (const filePath of candidates) {
      try {
        if (fs.existsSync(filePath)) {
          const raw = fs.readFileSync(filePath, 'utf8');
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object' && parsed.version) {
            return normalizeManifestPayload(parsed, envLabel, resolvedVer, devDigest);
          }
        }
      } catch {
        // fallback below
      }
    }
  }

  return normalizeManifestPayload(
    {
      version: resolvedVer,
      buildId: resolvedVer,
      builtAt: SERVER_BOOT_AT,
      releaseDate: SERVER_BOOT_AT,
      packageUrl: '/version.json'
    },
    envLabel,
    resolvedVer,
    devDigest
  );
}

export function attachAppVersionHeaders(res: any): AppVersionManifest {
  const manifest = readServerVersionManifest();
  if (res && typeof res.setHeader === 'function') {
    try {
      res.setHeader('X-App-Version', manifest.version);
      res.setHeader('X-App-Integrity', manifest.integrityHash.slice(0, 16));
      const existingExpose = typeof res.getHeader === 'function' ? String(res.getHeader('Access-Control-Expose-Headers') || '') : '';
      const needed = ['X-App-Version', 'X-App-Integrity'];
      const parts = existingExpose
        ? existingExpose.split(',').map((s) => s.trim()).filter(Boolean)
        : [];
      for (const h of needed) {
        if (!parts.some((p) => p.toLowerCase() === h.toLowerCase())) {
          parts.push(h);
        }
      }
      res.setHeader('Access-Control-Expose-Headers', parts.join(', '));
    } catch {
      // Ignore if headers already sent
    }
  }
  return manifest;
}
