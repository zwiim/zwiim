//! Zwiim-owned: the Agent UI surfaces agents showed in chats (Agent UI
//! design §6.3). One row per surface, its components and data as the
//! agent last set them, updated in place; `version` counts its changes so
//! a client knows when it missed one. Rows go with their conversation
//! (explicitly: conversations are soft-deleted).

use sea_orm_migration::prelude::*;

#[derive(DeriveMigrationName)]
pub struct Migration;

#[async_trait::async_trait]
impl MigrationTrait for Migration {
    async fn up(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .create_table(
                Table::create()
                    .table(AgentUiSurfaces::Table)
                    .col(
                        ColumnDef::new(AgentUiSurfaces::Id)
                            .string()
                            .not_null()
                            .primary_key(),
                    )
                    .col(
                        ColumnDef::new(AgentUiSurfaces::ConversationId)
                            .integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(AgentUiSurfaces::SurfaceId)
                            .string()
                            .not_null(),
                    )
                    .col(ColumnDef::new(AgentUiSurfaces::Title).string().not_null())
                    .col(
                        ColumnDef::new(AgentUiSurfaces::ComponentsJson)
                            .text()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(AgentUiSurfaces::DataModelJson)
                            .text()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(AgentUiSurfaces::Version)
                            .big_integer()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(AgentUiSurfaces::CreatedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .col(
                        ColumnDef::new(AgentUiSurfaces::UpdatedAt)
                            .timestamp_with_time_zone()
                            .not_null(),
                    )
                    .foreign_key(
                        ForeignKey::create()
                            .name("fk_agent_ui_surfaces_conversation_id")
                            .from(AgentUiSurfaces::Table, AgentUiSurfaces::ConversationId)
                            .to(Conversation::Table, Conversation::Id)
                            .on_delete(ForeignKeyAction::Cascade),
                    )
                    .to_owned(),
            )
            .await?;
        // A surface id is the agent's, unique within its chat.
        manager
            .create_index(
                Index::create()
                    .name("idx_agent_ui_surfaces_conversation_surface")
                    .table(AgentUiSurfaces::Table)
                    .col(AgentUiSurfaces::ConversationId)
                    .col(AgentUiSurfaces::SurfaceId)
                    .unique()
                    .to_owned(),
            )
            .await
    }

    async fn down(&self, manager: &SchemaManager) -> Result<(), DbErr> {
        manager
            .drop_table(Table::drop().table(AgentUiSurfaces::Table).to_owned())
            .await
    }
}

#[derive(DeriveIden)]
enum AgentUiSurfaces {
    Table,
    Id,
    ConversationId,
    SurfaceId,
    Title,
    ComponentsJson,
    DataModelJson,
    Version,
    CreatedAt,
    UpdatedAt,
}

#[derive(DeriveIden)]
enum Conversation {
    Table,
    Id,
}
