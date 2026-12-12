import { logEvent } from '@/lib/observability'
import { migrateLegacyAliyunBindings, migrateLegacyTencentBindings } from '@/models'

// One-time backfills, no-ops once none remain: drop pre-OIDC Aliyun bindings
// (no roleArn) and pre-CAM-role Tencent ones, which would surface as
// permanently-broken accounts after the migration to role-based OIDC.
export async function runLegacyBindingMigrations() {
  const removedAliyun = await migrateLegacyAliyunBindings()

  if (removedAliyun > 0) {
    logEvent('info', 'backend.migration.aliyun_legacy_bindings_removed', { teams: removedAliyun })
  }

  const removedTencent = await migrateLegacyTencentBindings()

  if (removedTencent > 0) {
    logEvent('info', 'backend.migration.tencent_legacy_bindings_removed', { teams: removedTencent })
  }
}
