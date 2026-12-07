use sea_orm::entity::prelude::*;

/// Zwiim-owned: one Agent UI surface shown in a chat. See `crate::agent_ui::store`.
#[derive(Clone, Debug, PartialEq, DeriveEntityModel)]
#[sea_orm(table_name = "agent_ui_surfaces")]
pub struct Model {
    #[sea_orm(primary_key, auto_increment = false)]
    pub id: String,
    pub conversation_id: i32,
    /// The agent's id for it, unique within the chat.
    pub surface_id: String,
    pub title: String,
    #[sea_orm(column_type = "Text")]
    pub components_json: String,
    #[sea_orm(column_type = "Text")]
    pub data_model_json: String,
    pub version: i64,
    pub created_at: DateTimeUtc,
    pub updated_at: DateTimeUtc,
}

#[derive(Copy, Clone, Debug, EnumIter, DeriveRelation)]
pub enum Relation {}

impl ActiveModelBehavior for ActiveModel {}
