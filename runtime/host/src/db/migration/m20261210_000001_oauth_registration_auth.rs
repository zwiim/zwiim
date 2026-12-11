//! Zwiim-owned: the `token_endpoint_auth_method` an authorization server
//! registered a client with (RFC 7591 §3.2.1), so a client used again proves
//! itself the same way. NULL when the server named none, or for a client
//! registered before this migration.

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(OauthRegistrations::Table)
                    .add_column(
                        ColumnDef::new(OauthRegistrations::TokenEndpointAuthMethod)
                            .text()
                            .null(),
                    )
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(OauthRegistrations::Table)
                    .drop_column(OauthRegistrations::TokenEndpointAuthMethod)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum OauthRegistrations {
    Table,
    TokenEndpointAuthMethod,
}
