//! Zwiim-owned: the domains an MCP App's page declared when it was shown
//! (`_meta.ui.csp`), as JSON. NULL for an app shown before this migration,
//! which then reaches no domain (ADR 0002).

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(ConnectorUiInstances::Table)
                    .add_column(ColumnDef::new(ConnectorUiInstances::CspJson).text().null())
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(ConnectorUiInstances::Table)
                    .drop_column(ConnectorUiInstances::CspJson)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum ConnectorUiInstances {
    Table,
    CspJson,
}
