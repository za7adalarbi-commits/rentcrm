/**
 * Legacy Google Apps Script / Google Sheets Mirror Guard.
 * Disabled by default in the Supabase PostgreSQL architecture.
 * Can only be re-enabled explicitly by setting ENABLE_LEGACY_GAS_MIRROR=true.
 */
export function isLegacyGasMirrorEnabled(): boolean {
  const raw = String(process.env.ENABLE_LEGACY_GAS_MIRROR || '').trim().toLowerCase();
  return raw === 'true' || raw === '1';
}
