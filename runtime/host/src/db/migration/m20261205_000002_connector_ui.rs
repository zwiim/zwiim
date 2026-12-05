//! Zwiim-owned: the MCP Apps shown in chats (Connector UI design §5.1,
//! §5.2). `connector_ui_resources` caches each app's HTML by (connector,
//! uri, hash), so an app reopens after a restart with its server offline.
//! `connector_ui_instances` keeps one row per agent call of a tool with an
//! app: what the app was shown (tool input and result), never updated.
//!
//! Unlike `connector_executions`, an instance keeps the call's arguments:
//! the app draws from them. Rows go with their connector (cascade) and
//! their conversation (explicitly: conversations are soft-deleted).

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(ConnectorUiResources::Table)
                    .col(
                        ColumnDef::new(ConnectorUiResources::ConnectorId)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiResources::ResourceUri)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiResources::HtmlHash)
                            .string()
                            .not_null(),
                    )
                    .col(ColumnDef::new(ConnectorUiResources::Html).text().not_null())
                    .col(
                        ColumnDef::new(ConnectorUiResources::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .primary_key(
                        Index::create()
                            .col(ConnectorUiResources::ConnectorId)
                            .col(ConnectorUiResources::ResourceUri)
                            .col(ConnectorUiResources::HtmlHash),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_ui_resources_connector_id")
                            .from(
                                ConnectorUiResources::Table,
                                ConnectorUiResources::ConnectorId,
                            )
                            .to(Connectors::Table, Connectors::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        manager
            .create_table(
                Table::create()
                    .table(ConnectorUiInstances::Table)
                    .col(
                        ColumnDef::new(ConnectorUiInstances::Id)
                            .string()
                            .not_null()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::ConversationId)
                            .integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::ConnectorId)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::ExecutionId)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::ToolName)
                            .string()
                            .not_null(),
                    )
                    .col(ColumnDef::new(ConnectorUiInstances::Title).string().null())
                    .col(
                        ColumnDef::new(ConnectorUiInstances::ResourceUri)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::HtmlHash)
                            .string()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::InputJson)
                            .text()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::ResultJson)
                            .text()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(ConnectorUiInstances::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_ui_instances_connector_id")
                            .from(
                                ConnectorUiInstances::Table,
                                ConnectorUiInstances::ConnectorId,
                            )
                            .to(Connectors::Table, Connectors::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_ui_instances_conversation_id")
                            .from(
                                ConnectorUiInstances::Table,
                                ConnectorUiInstances::ConversationId,
                            )
                            .to(Conversation::Table, Conversation::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_connector_ui_instances_resource")
                            .from_col(ConnectorUiInstances::ConnectorId)
                            .from_col(ConnectorUiInstances::ResourceUri)
                            .from_col(ConnectorUiInstances::HtmlHash)
                            .to_tbl(ConnectorUiResources::Table)
                            .to_col(ConnectorUiResources::ConnectorId)
                            .to_col(ConnectorUiResources::ResourceUri)
                            .to_col(ConnectorUiResources::HtmlHash),
                    )
                    .to_owned(),
            )
            .await?;
        // A conversation's apps are read in the order they were shown.
        manager
            .create_index(
                Index::create()
                    .name("idx_connector_ui_instances_conversation")
                    .table(ConnectorUiInstances::Table)
                    .col(ConnectorUiInstances::ConversationId)
                    .col(ConnectorUiInstances::CreatedAt)
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(ConnectorUiInstances::Table).to_owned())
            .await?;
        manager
            .drop_table(Table::drop().table(ConnectorUiResources::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum ConnectorUiResources {
    Table,
    ConnectorId,
    ResourceUri,
    HtmlHash,
    Html,
    CreatedAt,
}

#[derive(DeriveIden)]
enum ConnectorUiInstances {
    Table,
    Id,
    ConversationId,
    ConnectorId,
    ExecutionId,
    ToolName,
    Title,
    ResourceUri,
    HtmlHash,
    InputJson,
    ResultJson,
    CreatedAt,
}

#[derive(DeriveIden)]
enum Connectors {
    Table,
    Id,
}

#[derive(DeriveIden)]
enum Conversation {
    Table,
    Id,
}
