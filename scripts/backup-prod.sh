#!/usr/bin/env bash
# نسخة احتياطية منطقية لقاعدة الإنتاج قبل أي تغيير. لا تضع كلمة المرور في الملف.
# الاستخدام:
#   export SUPABASE_DB_URL='postgresql://postgres:<password>@db.<ref>.supabase.co:5432/postgres'
#   ./scripts/backup-prod.sh
set -euo pipefail
: "${SUPABASE_DB_URL:?اضبط SUPABASE_DB_URL أولاً}"
out="backup-$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$out"
pg_dump "$SUPABASE_DB_URL" --format=custom --no-owner --schema=public --schema=private --file "$out/db.dump"
pg_dump "$SUPABASE_DB_URL" --schema-only --no-owner --file "$out/schema.sql"
( cd "$out" && sha256sum db.dump schema.sql > SHA256SUMS )
# قائمة الترحيلات المطبقة، للمقارنة مع supabase/migrations
psql "$SUPABASE_DB_URL" -At -c "select version from supabase_migrations.schema_migrations order by 1" > "$out/applied_migrations.txt"
ls -l "$out"
echo "احفظ المجلد $out خارج Supabase وخارج المستودع."
