//! Zwiim-owned: a connector tool's MCP App (`_meta.ui`: resource URI and
//! who may call it), as JSON. NULL for a tool without one, which is every row
//! before this migration (Connector UI design §5.1).

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(ConnectorTools::Table)
                    .add_column(ColumnDef::new(ConnectorTools::UiJson).text().null())
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .alter_table(
                Table::alter()
                    .table(ConnectorTools::Table)
                    .drop_column(ConnectorTools::UiJson)
                    .to_owned(),
            )
            .await
    }
}

#[derive(DeriveIden)]
enum ConnectorTools {
    Table,
    UiJson,
}
