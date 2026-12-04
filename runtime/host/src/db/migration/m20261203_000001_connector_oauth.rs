//! Zwiim-owned: OAuth for connectors (connector design r3 §5.7, §9). One
//! client registration per authorization server and redirect kind, and the
//! issuer a connector signed in with. Tokens are never here; they live in
//! the OS keychain, keyed by connector.

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(OauthRegistrations::Table)
                    .col(
                        ColumnDef::new(OauthRegistrations::Issuer)
                            .string()
                            .not_null(),
                    )
                    // `loopback`: the only redirect kind so far.
                    .col(
                        ColumnDef::new(OauthRegistrations::RedirectKind)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(OauthRegistrations::ClientId)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(OauthRegistrations::Registration)
                            .string()
                            .not_null()
                            .check(Expr::col(OauthRegistrations::Registration).is_in([
                                "pre_registered",
                                "cimd",
                                "dcr",
                                "manual",
                            ])),
                    )
                    // Exact, with the port a DCR client was registered for.
                    .col(
                        ColumnDef::new(OauthRegistrations::RedirectUri)
                            .string()
                            .not_null(),
                    )
                    // The keychain name of a manual client's secret.
                    .col(
                        ColumnDef::new(OauthRegistrations::SecretRef)
                            .string()
                            .null(),
                    )
                    .col(
                        ColumnDef::new(OauthRegistrations::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .primary_key(
                        Index::create()
                            .col(OauthRegistrations::Issuer)
                            .col(OauthRegistrations::RedirectKind),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .alter_table(
                Table::alter()
                    .table(Connectors::Table)
                    // The issuer its tokens belong to; null until it signs in.
                    .add_column(ColumnDef::new(Connectors::OauthIssuer).string().null())
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(Connectors::Table)
                    .drop_column(Connectors::OauthIssuer)
                    .to_owned(),
            )
            .await?;
        manager
            .drop_table(Table::drop().table(OauthRegistrations::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum OauthRegistrations {
    Table,
    Issuer,
    RedirectKind,
    ClientId,
    Registration,
    RedirectUri,
    SecretRef,
    CreatedAt,
}

#[derive(DeriveIden)]
enum Connectors {
    Table,
    OauthIssuer,
}

#[cfg(test)]
mod tests {
    use super::*;
    use sea_orm_migration::sea_orm::{ConnectionTrait, Database};

    const AT: &str = "'2026-12-03T00:00:00Z'";

    fn registration(issuer: &str, kind: &str, registration: &str) -> String {
        format!(
            "INSERT INTO oauth_registrations (issuer, redirect_kind, client_id, registration, \
             redirect_uri, created_at) VALUES ('{issuer}', '{kind}', 'c', '{registration}', \
             'http://127.0.0.1:1/oauth/callback', {AT})"
        )
    }

    #[tokio::test]
    async fn a_registration_is_one_per_issuer_and_kind_and_connectors_gain_an_issuer() {
        let conn = Database::connect("sqlite::memory:")
            .await
            .expect("open in-memory sqlite");
        let manager = SchemaManager::new(&conn);
        conn.execute_unprepared("CREATE TABLE connectors (id TEXT PRIMARY KEY)")
            .await
            .unwrap();
        Migration.up(&manager).await.expect("run migration up");

        conn.execute_unprepared(&registration("https://a.example", "loopback", "dcr"))
            .await
            .expect("first registration");
        // The same issuer and kind again, or a way nobody registers by: refused.
        assert!(conn
            .execute_unprepared(&registration("https://a.example", "loopback", "manual"))
            .await
            .is_err());
        assert!(conn
            .execute_unprepared(&registration("https://b.example", "loopback", "guess"))
            .await
            .is_err());
        conn.execute_unprepared(&registration("https://b.example", "loopback", "cimd"))
            .await
            .expect("another issuer");

        assert!(manager
            .has_column("connectors", "oauth_issuer")
            .await
            .unwrap());
        Migration.down(&manager).await.expect("run migration down");
        assert!(!manager.has_table("oauth_registrations").await.unwrap());
        assert!(!manager
            .has_column("connectors", "oauth_issuer")
            .await
            .unwrap());
    }
}
